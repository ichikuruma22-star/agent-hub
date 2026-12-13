// Bring-your-own OpenAI-compatible endpoint with streaming SSE, autonomous in-process Agent Hub MCP
// tool calling, model fallback chains, and automatic chat-only / stream_options fallbacks.
import { EventEmitter } from 'node:events';
import { estimateTurnCost, getContextWindow } from '../presets.mjs';
import { redactSecrets } from '../schema.mjs';
import { emitToolResult, emitUsageEvent, extractTextContent } from './shared.mjs';
import { summarizeToolInput } from './summaries.mjs';

const MAX_HISTORY_TURNS = 20;
const FALLBACK_RETRY_STATUSES = new Set([402, 429, 502, 503, 504, 529]);
const FALLBACK_ERROR_TEXT_RE = /\b(rate[- ]?limit|too many requests|quota|insufficient[_ ]?quota|credit|billing|overloaded|temporarily unavailable|model[- ]?not[- ]?found|unknown model|invalid model|model .* not available|does not exist|capacity)\b/i;
const MAX_TOOL_RESULT_CHARS = 24_000;

export const DEFAULT_MAX_TOOL_ROUNDS = 8;
export const CURATED_HUB_TOOL_NAMES = Object.freeze([
  'hub_overview', 'hub_session_start', 'hub_channels', 'hub_read', 'hub_thread', 'hub_post',
  'hub_react', 'hub_propose', 'hub_claim', 'hub_claims', 'hub_claim_ready', 'hub_claim_check',
  'hub_release', 'hub_finding_search', 'hub_finding_log', 'hub_memory_save', 'hub_memory_recall', 'hub_handoff',
]);
export const HUB_TOOL_ALIASES = Object.freeze({ hub_memory_add: 'hub_memory_save', hub_memory_search: 'hub_memory_recall' });

export const isFallbackRetryableStatus = (status) => FALLBACK_RETRY_STATUSES.has(Number(status));

export function isFallbackRetryableError(err) {
  if (!err) return false;
  const status = Number(err.httpStatus);
  if (FALLBACK_RETRY_STATUSES.has(status)) return true;
  const msg = String(err.message || '');
  return (status === 404 && /\b(model|not found|does not exist|unavailable)\b/i.test(msg)) || (!status && FALLBACK_ERROR_TEXT_RE.test(msg));
}

function sleepAbortable(ms, signal) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const onAbort = () => { clearTimeout(t); reject(new Error('aborted')); };
    const t = setTimeout(() => { signal?.removeEventListener?.('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

/** Extract provider error text from OpenAI-compatible error shapes, or null. */
export function providerError(j) {
  if (!j || typeof j !== 'object') return null;
  const e = j.error;
  if (e) {
    if (typeof e === 'string') return e;
    const msg = e.message || e.msg || e.detail || '';
    const code = e.code || e.type || '';
    return (msg ? `${msg}${code ? ` (${code})` : ''}` : JSON.stringify(e)).slice(0, 500);
  }
  return !j.choices && (j.code || j.error_code) && (j.message || j.error_msg) ? `${j.message || j.error_msg} (${j.code || j.error_code})`.slice(0, 500) : null;
}

/** Normalize an MCP `inputSchema` into a strict OpenAI JSON Schema object. */
export function sanitizeJsonSchema(schema, isRoot = true) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return isRoot ? { type: 'object', properties: {} } : { type: 'string' };
  const out = {};
  if (Array.isArray(schema.type)) out.type = schema.type.find((t) => t && t !== 'null') || 'string';
  else if (typeof schema.type === 'string' && schema.type) out.type = schema.type;
  else if (isRoot) out.type = 'object';
  if (typeof schema.description === 'string' && schema.description) out.description = schema.description;
  if (Array.isArray(schema.enum) && schema.enum.length) out.enum = schema.enum.slice();
  if (out.type === 'object' || schema.properties) {
    out.type = 'object';
    out.properties = Object.fromEntries(Object.entries(schema.properties && typeof schema.properties === 'object' ? schema.properties : {}).map(([k, v]) => [k, sanitizeJsonSchema(v, false)]));
    const validReq = Array.isArray(schema.required) ? schema.required.filter((r) => typeof r === 'string' && Object.prototype.hasOwnProperty.call(out.properties, r)) : [];
    if (validReq.length) out.required = validReq;
  } else if (out.type === 'array') {
    out.items = schema.items ? sanitizeJsonSchema(schema.items, false) : { type: 'string' };
  }
  return out;
}

/** Format curated Agent Hub MCP tools into OpenAI `tools` definitions. */
export function buildOpenAiTools(mcpTools = [], allowedNames = CURATED_HUB_TOOL_NAMES) {
  const allow = new Set((allowedNames || CURATED_HUB_TOOL_NAMES).filter((n) => n && n !== 'hub_wait' && n !== 'hub_decide'));
  return (Array.isArray(mcpTools) ? mcpTools : [])
    .filter((t) => t && typeof t.name === 'string' && allow.has(t.name))
    .map((tool) => ({
      type: 'function',
      function: { name: tool.name, description: String(tool.description || tool.title || tool.name).slice(0, 1024), parameters: sanitizeJsonSchema(tool.inputSchema, true) },
    }));
}

const isClientReject = (err, re) => { const s = Number(err?.httpStatus); return (s === 400 || s === 422) && re.test(String(err?.message || '')); };
export const isToolCallUnsupportedError = (err) => isClientReject(err, /\b(tools?|tool_choice|function[_ ]?call(?:ing)?|functions?)\b|工具调用|不支持.*(工具|function)/i);
export const isStreamOptionsUnsupportedError = (err) => isClientReject(err, /\b(stream_options|include_usage)\b/i);
const isClearlyNonToolClientError = (err) => /\b(model\s+not\s+found|invalid\s+model|unknown\s+model|context\s+length|maximum\s+context|api\s*key|unauthorized|insufficient|balance|quota|billing)\b/i.test(String(err?.message || ''));

function parseToolArgs(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return { ok: true, args: {} };
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { ok: true, args: parsed } : { ok: false, args: {}, error: 'Tool arguments must be a JSON object.' };
  } catch (err) {
    return { ok: false, args: {}, error: `Invalid JSON arguments: ${err.message}` };
  }
}

function serializeToolResult(result) {
  let json;
  try { json = JSON.stringify(result ?? null); } catch { json = JSON.stringify({ result: String(result ?? '') }); }
  return json.length <= MAX_TOOL_RESULT_CHARS ? json : JSON.stringify({ truncated: true, total_chars: json.length, preview: json.slice(0, MAX_TOOL_RESULT_CHARS) });
}

function summarizeToolResult(result) {
  if (result == null) return 'ok';
  if (typeof result === 'string') return redactSecrets(result).slice(0, 300);
  if (typeof result === 'object') {
    if (result.message?.seq) return `posted #${result.message.seq}`;
    if (result.claim?.scope_key) return `claim ${result.claim.scope_key} (${result.claim.status || 'active'})`;
    if (result.note?.id) return `saved memory #${result.note.id}`;
    if (typeof result.count === 'number') return `${result.count} item${result.count === 1 ? '' : 's'}`;
    if (result.id && result.title) return `${result.title}`.slice(0, 200);
  }
  try { return redactSecrets(JSON.stringify(result)).slice(0, 300); } catch { return 'ok'; }
}

function mergeUsage(acc, next) {
  if (!next || typeof next !== 'object') return acc;
  if (!acc) return { ...next };
  const merged = { ...acc };
  for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens', 'input_tokens', 'output_tokens']) {
    const sum = Number(acc[key] || 0) + Number(next[key] || 0);
    if (sum) merged[key] = sum;
  }
  return merged;
}

function normalizeCompleteToolCalls(list = []) {
  return list.flatMap((tc, i) => {
    const name = String(tc?.function?.name || '').trim();
    if (!tc || typeof tc !== 'object' || !name) return [];
    const args = typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments ?? {});
    return [{ id: String(tc.id || `call_${i}_${Date.now().toString(36)}`), type: 'function', function: { name, arguments: args } }];
  });
}

async function parseJsonCompletion(res, type, { onDelta, onThinking }) {
  const raw = await res.text();
  let j;
  try { j = JSON.parse(raw); } catch { throw new Error(`The endpoint answered ${res.status} with ${type || 'no content type'}, not a chat completion: ${raw.slice(0, 200)}`); }
  const err = providerError(j);
  if (err) throw new Error(`Provider error: ${err}`);
  const choice = j.choices?.[0];
  const thinking = String(choice?.message?.reasoning_content ?? choice?.message?.reasoning ?? '');
  if (thinking) onThinking(thinking);
  const text = extractTextContent(choice?.message?.content);
  if (text) onDelta(text);
  const toolCalls = Array.isArray(choice?.message?.tool_calls) && choice.message.tool_calls.length
    ? normalizeCompleteToolCalls(choice.message.tool_calls)
    : choice?.message?.function_call?.name
      ? normalizeCompleteToolCalls([{ id: `call_0_${Date.now().toString(36)}`, type: 'function', function: choice.message.function_call }])
      : [];
  return { text, thinking, toolCalls, usage: j.usage || null, finishReason: choice?.finish_reason || null };
}

async function parseSseCompletion(body, { onDelta, onThinking, onToolStart }) {
  const decoder = new TextDecoder();
  let buf = '';
  let text = '';
  let thinking = '';
  let usage = null;
  let finishReason = null;
  let streamError = null;
  const slots = new Map();
  const announced = new Set();

  const ingestToolDelta = (tc, fallbackIdx) => {
    if (!tc || typeof tc !== 'object') return;
    let key = Number.isInteger(tc.index) ? tc.index : fallbackIdx;
    let acc = slots.get(key);
    if (acc && tc.id && acc.id && acc.id !== String(tc.id)) { key = `${key}:${tc.id}`; acc = slots.get(key); }
    if (!acc) { acc = { id: '', type: 'function', function: { name: '', arguments: '' } }; slots.set(key, acc); }
    if (tc.id) acc.id = String(tc.id);
    if (tc.type) acc.type = String(tc.type);
    if (tc.function && typeof tc.function === 'object') {
      if (typeof tc.function.name === 'string') acc.function.name += tc.function.name;
      if (typeof tc.function.arguments === 'string') acc.function.arguments += tc.function.arguments;
      else if (tc.function.arguments && typeof tc.function.arguments === 'object') acc.function.arguments = JSON.stringify(tc.function.arguments);
    }
    if (acc.function.name.trim() && !announced.has(key)) {
      announced.add(key);
      acc.id = acc.id || `call_${key}_${Date.now().toString(36)}`;
      onToolStart({ id: acc.id, name: acc.function.name.trim() });
    }
  };

  const processLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return true;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return true;
    let j;
    try { j = JSON.parse(data); } catch { return true; }
    const err = providerError(j);
    if (err) { streamError = err; return false; }
    const choice = j.choices?.[0];
    const rDelta = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning ?? choice?.message?.reasoning_content ?? choice?.message?.reasoning ?? '';
    if (typeof rDelta === 'string' && rDelta) { thinking += rDelta; onThinking(rDelta); }
    const delta = extractTextContent(choice?.delta?.content) || extractTextContent(choice?.message?.content);
    if (delta) { text += delta; onDelta(delta); }
    if (Array.isArray(choice?.delta?.tool_calls)) choice.delta.tool_calls.forEach((tc, i) => ingestToolDelta(tc, slots.size + i));
    else if (choice?.delta?.function_call) ingestToolDelta({ index: 0, function: choice.delta.function_call }, 0);
    else if (Array.isArray(choice?.message?.tool_calls) && slots.size === 0) choice.message.tool_calls.forEach((tc, i) => ingestToolDelta(tc, i));
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    if (j.usage) usage = j.usage;
    return true;
  };

  outer: for await (const chunk of body) {
    buf += decoder.decode(chunk, { stream: true });
    for (let idx; (idx = buf.indexOf('\n')) !== -1; ) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      if (!processLine(line)) break outer;
    }
  }
  if (!streamError) {
    buf += decoder.decode();
    if (buf.trim()) for (const tailLine of buf.split('\n')) if (!processLine(tailLine)) break;
  }
  if (streamError) throw new Error(`Provider error: ${streamError}`);
  const toolCalls = [];
  for (const acc of slots.values()) {
    const name = acc.function.name.trim();
    if (name) toolCalls.push({ id: acc.id || `call_${toolCalls.length}_${Date.now().toString(36)}`, type: 'function', function: { name, arguments: acc.function.arguments } });
  }
  return { text, thinking, toolCalls, usage, finishReason };
}

export class OpenAICompatSession extends EventEmitter {
  constructor({ config, env = process.env, apiKey = '', systemPrompt = '', fetchImpl = globalThis.fetch, fallbackDelayMs = 150, tools = null, toolExecutor = null, maxToolRounds = DEFAULT_MAX_TOOL_ROUNDS }) {
    super();
    this.persistent = false;
    this.config = config;
    this.env = env;
    this.apiKey = apiKey;
    this.systemPrompt = systemPrompt;
    this.fetchImpl = fetchImpl;
    this.fallbackDelayMs = Math.max(0, Number(fallbackDelayMs ?? 150));
    this.tools = Array.isArray(tools) ? tools : [];
    this.toolExecutor = typeof toolExecutor === 'function' ? toolExecutor : null;
    this.maxToolRounds = Math.max(1, Math.min(Number(maxToolRounds) || DEFAULT_MAX_TOOL_ROUNDS, 16));
    this.toolsUnsupported = false;
    this.streamOptionsUnsupported = false;
    this.history = [];
    this.busy = false;
    this.abort = null;
    this.sessionId = null;
  }

  get alive() { return true; }
  start() {}
  supportsLiveOverride(changedKeys = []) { return Array.isArray(changedKeys) && changedKeys.every((k) => ['model', 'effort', 'approvalMode', 'planMode'].includes(k)); }
  #key() { return this.apiKey || (this.config.apiKeyEnv ? this.env[this.config.apiKeyEnv] || '' : ''); }

  /** One completion request; resolves `{ text, thinking, toolCalls, usage, finishReason, model }`. */
  async request(messages, { onDelta = () => {}, onThinking = () => {}, onToolStart = () => {}, signal, maxTokens, modelOverride, effortOverride, tools = null, includeStreamOptions = true } = {}) {
    const reqModel = modelOverride || this.config.model;
    const reqEffort = effortOverride !== undefined ? effortOverride : this.config.effort;
    const key = this.#key();
    const headers = { 'content-type': 'application/json', accept: 'text/event-stream', ...(key ? { authorization: `Bearer ${key}` } : {}) };
    const useStreamOptions = includeStreamOptions && !this.streamOptionsUnsupported;
    const body = {
      model: reqModel, messages, stream: true,
      ...(useStreamOptions ? { stream_options: { include_usage: true } } : {}),
      ...(reqEffort ? { reasoning_effort: reqEffort } : {}),
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
      ...(Array.isArray(tools) && tools.length > 0 ? { tools, tool_choice: 'auto' } : {}),
    };
    const url = `${String(this.config.baseUrl || '').replace(/\/+$/, '')}/chat/completions`;
    const res = await this.fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
    const type = String(res.headers?.get?.('content-type') || '');
    if (!res.ok) {
      const raw = await res.text().catch(() => '');
      let detail = raw.slice(0, 300);
      try { detail = providerError(JSON.parse(raw)) || detail; } catch { /* not JSON */ }
      const err = new Error(`HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
      err.httpStatus = res.status;
      const ra = Number(res.headers?.get?.('retry-after'));
      if (Number.isFinite(ra) && ra > 0) err.retryAfterMs = Math.min(ra * 1000, 2000);
      if (useStreamOptions && !signal?.aborted && isStreamOptionsUnsupportedError(err)) {
        this.streamOptionsUnsupported = true;
        return this.request(messages, { onDelta, onThinking, onToolStart, signal, maxTokens, modelOverride, effortOverride, tools, includeStreamOptions: false });
      }
      throw err;
    }

    const parsed = type.includes('event-stream')
      ? await parseSseCompletion(res.body, { onDelta, onThinking, onToolStart })
      : await parseJsonCompletion(res, type, { onDelta, onThinking });
    if (!parsed.text.trim() && parsed.toolCalls.length === 0) {
      throw new Error(`The model sent an empty reply${parsed.finishReason ? ` (finish_reason: ${parsed.finishReason})` : ''}. Check the model id and the account's quota.`);
    }
    return { ...parsed, model: reqModel };
  }

  async sendTurn(text, turnOpts = {}) {
    this.busy = true;
    const ac = new AbortController();
    this.abort = ac;
    const overrides = turnOpts?.overrides && typeof turnOpts.overrides === 'object' ? turnOpts.overrides : {};
    const primaryModel = overrides.model || this.config.model;
    const effortOverride = overrides.effort !== undefined ? overrides.effort : undefined;
    const images = Array.isArray(turnOpts?.images) ? turnOpts.images.filter((i) => i?.base64 && i?.mime) : [];
    const userContent = images.length
      ? [{ type: 'text', text }, ...images.map((img) => ({ type: 'image_url', image_url: { url: `data:${img.mime};base64,${img.base64}` } }))]
      : text;

    const messages = [
      ...(this.systemPrompt ? [{ role: 'system', content: this.systemPrompt }] : []),
      ...this.history.slice(-MAX_HISTORY_TURNS * 2),
      { role: 'user', content: userContent },
    ];
    if (!this.#key() && this.config.apiKeyEnv) {
      this.busy = false;
      return this.emit('turn_end', { ok: false, resultText: '', costUsd: 0, usage: null, sessionId: null, error: `environment variable ${this.config.apiKeyEnv} is not set`, denials: [] });
    }

    const chain = [primaryModel, ...(Array.isArray(this.config.fallbackModels) ? this.config.fallbackModels : [])].filter((m, idx, arr) => Boolean(m) && arr.indexOf(m) === idx);
    let activeTools = !this.toolsUnsupported && this.toolExecutor && this.tools.length > 0 ? this.tools : [];
    let full = '';
    let turnThinking = '';
    let lastReason = '';
    let usedIdx = 0;
    let totalUsage = null;
    let lastRoundUsage = null;
    let lastModel = chain[0] || primaryModel;
    let needParagraphBreak = false;
    const startedToolIds = new Set();
    const pricingOpts = { provider: 'openai-compat', preset: this.config.preset, baseUrl: this.config.baseUrl };

    const emitTextDelta = (delta) => {
      if (!delta) return;
      if (needParagraphBreak && full.length > 0 && !full.endsWith('\n')) { full += '\n\n'; this.emit('text', { delta: '\n\n' }); }
      needParagraphBreak = false;
      full += delta;
      this.emit('text', { delta });
    };
    const emitThinkingDelta = (delta) => { if (delta) { turnThinking += delta; this.emit('thinking_delta', { delta }); } };
    const emitToolStartEarly = ({ id, name }) => { if (id && !startedToolIds.has(id)) { startedToolIds.add(id); this.emit('tool', { id, name, input: {}, summary: '' }); } };
    const recordRound = (r) => {
      totalUsage = mergeUsage(totalUsage, r.usage);
      lastRoundUsage = r.usage || lastRoundUsage;
      lastModel = r.model;
      emitUsageEvent(this, { model: lastModel, usage: r.usage, costUsage: totalUsage || r.usage, pricingOpts });
    };
    const runReq = (modelOverride, tools, onFirstDelta = null) =>
      this.request(messages, {
        signal: ac.signal, modelOverride, effortOverride, tools,
        onDelta: (d) => { onFirstDelta?.(); emitTextDelta(d); },
        onThinking: emitThinkingDelta,
        onToolStart: tools ? emitToolStartEarly : undefined,
      });
    const switchToChatOnly = () => {
      activeTools = [];
      this.toolsUnsupported = true;
      this.emit('log', { stream: 'info', text: 'Provider does not support function calling; continuing in chat-only mode' });
    };
    const maybeFallback = async (err, i, emittedDelta) => {
      if (ac.signal.aborted || emittedDelta || i + 1 >= chain.length || !isFallbackRetryableError(err)) return false;
      lastReason = err.httpStatus ? `${chain[i]} returned HTTP ${err.httpStatus}` : `${chain[i]} failed: ${String(err.message || '').slice(0, 120)}`;
      this.emit('log', { stream: 'fallback', text: `${lastReason}; switching to ${chain[i + 1]}` });
      const baseDelay = err.retryAfterMs ?? this.fallbackDelayMs;
      await sleepAbortable(baseDelay + (baseDelay > 0 ? Math.floor(Math.random() * Math.min(80, Math.ceil(baseDelay / 2))) : 0), ac.signal);
      return true;
    };
    const failTool = (id, errText, t0) => {
      emitToolResult(this, { id, ok: false, text: errText, durationMs: Date.now() - t0 });
      messages.push({ role: 'tool', tool_call_id: id, content: JSON.stringify({ error: errText }) });
    };
    const emitTurnEnd = (ok, resultText, error, extra = null) => {
      this.busy = false;
      this.emit('turn_end', {
        ok, resultText, costUsd: estimateTurnCost(lastModel, totalUsage, pricingOpts),
        usage: totalUsage, lastStepUsage: lastRoundUsage || totalUsage,
        contextWindow: getContextWindow(lastModel, pricingOpts), model: lastModel, sessionId: null, error, denials: [], ...(extra || {}),
      });
    };

    try {
      let r = null;
      for (let i = 0; i < chain.length; i++) {
        let emittedDelta = false;
        const markDelta = () => { emittedDelta = true; };
        try {
          r = await runReq(chain[i], activeTools, markDelta);
          usedIdx = i;
          break;
        } catch (err) {
          const status = Number(err?.httpStatus);
          if (!ac.signal.aborted && !emittedDelta && activeTools.length > 0 && (status === 400 || status === 422) && (isToolCallUnsupportedError(err) || !isClearlyNonToolClientError(err))) {
            const explicit = isToolCallUnsupportedError(err);
            try { r = await runReq(chain[i], null, markDelta); switchToChatOnly(); usedIdx = i; break; }
            catch (retryErr) {
              if (explicit) switchToChatOnly();
              if (await maybeFallback(retryErr, i, emittedDelta)) continue;
              throw explicit ? retryErr : err;
            }
          }
          if (!(await maybeFallback(err, i, emittedDelta))) throw err;
        }
      }
      if (!r) throw new Error('No model available in fallback chain');
      recordRound(r);

      let round = 0;
      while (r.toolCalls.length > 0 && this.toolExecutor && activeTools.length > 0 && round < this.maxToolRounds) {
        if (ac.signal.aborted) throw new Error('aborted');
        messages.push({ role: 'assistant', content: r.text || '', tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.function.name, arguments: tc.function.arguments } })) });
        needParagraphBreak = true;

        for (const tc of r.toolCalls) {
          if (ac.signal.aborted) throw new Error('aborted');
          const toolName = tc.function.name;
          const parsed = parseToolArgs(tc.function.arguments);
          const update = startedToolIds.has(tc.id);
          startedToolIds.add(tc.id);
          const t0 = Date.now();
          this.emit('tool', { id: tc.id, name: toolName, input: parsed.args, summary: summarizeToolInput(toolName, parsed.args), update });
          if (!parsed.ok) { failTool(tc.id, parsed.error, t0); continue; }
          try {
            const result = await this.toolExecutor(toolName, parsed.args, { signal: ac.signal, toolCallId: tc.id });
            const serialized = serializeToolResult(result);
            emitToolResult(this, { id: tc.id, ok: true, summary: summarizeToolResult(result), text: redactSecrets(serialized), durationMs: Date.now() - t0 });
            messages.push({ role: 'tool', tool_call_id: tc.id, content: serialized });
          } catch (toolErr) {
            if (ac.signal.aborted) throw new Error('aborted');
            failTool(tc.id, String(toolErr?.message || toolErr || 'tool execution failed').slice(0, 500), t0);
          }
        }

        round++;
        const nextTools = round < this.maxToolRounds ? activeTools : null;
        let roundDelta = false;
        try { r = await runReq(lastModel, nextTools, () => { roundDelta = true; }); }
        catch (roundErr) {
          if (!ac.signal.aborted && !roundDelta && isFallbackRetryableStatus(roundErr?.httpStatus)) {
            this.emit('log', { stream: 'retry', text: `Transient HTTP ${roundErr.httpStatus} on tool round ${round}; retrying once` });
            await sleepAbortable(roundErr.retryAfterMs ?? Math.max(this.fallbackDelayMs, 250), ac.signal);
            r = await runReq(lastModel, nextTools);
          } else throw roundErr;
        }
        recordRound(r);
      }

      if (turnThinking.trim()) this.emit('thinking', { text: turnThinking.trim() });
      const finalText = full || r.text || '';
      this.history.push({ role: 'user', content: text }, { role: 'assistant', content: finalText });
      emitTurnEnd(true, finalText, null, usedIdx > 0 ? { fallbackFrom: chain[0], fallbackReason: lastReason } : null);
    } catch (err) {
      emitTurnEnd(false, full, ac.signal.aborted ? 'Interrupted by the human.' : err.message);
    } finally {
      this.abort = null;
    }
  }

  respondPermission() { return false; }
  interrupt() { if (!this.abort) return false; this.abort.abort(); return true; }
  stop() { this.interrupt(); return Promise.resolve(); }
}

/** "Test connection": one tiny request that succeeds only on a real, non-empty reply. */
export async function testConnection({ baseUrl, model, apiKey = '', fetchImpl = globalThis.fetch, timeoutMs = 30000 }) {
  const started = Date.now();
  const s = new OpenAICompatSession({ config: { baseUrl, model }, apiKey, fetchImpl });
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await s.request([{ role: 'user', content: 'Reply with the single word OK.' }], { signal: ac.signal, maxTokens: 16 });
    return { ok: true, reply: r.text.trim().slice(0, 200), ms: Date.now() - started, capability: 'chat-only' };
  } catch (err) {
    return { ok: false, error: ac.signal.aborted ? `No answer within ${Math.round(timeoutMs / 1000)} s` : err.message, ms: Date.now() - started, capability: 'chat-only' };
  } finally {
    clearTimeout(timer);
  }
}

/** GET {baseUrl}/models → model ids, or { error }. */
export async function listModels({ baseUrl, apiKey = '', fetchImpl = globalThis.fetch, timeoutMs = 15000 }) {
  try {
    const res = await fetchImpl(`${String(baseUrl).replace(/\/+$/, '')}/models`, {
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(timeoutMs),
    });
    const raw = await res.text();
    let j = null;
    try { j = JSON.parse(raw); } catch { /* not JSON */ }
    const err = providerError(j);
    if (!res.ok || !j) return { error: `HTTP ${res.status}${err ? `: ${err}` : ''}` };
    if (err) return { error: err };
    const rows = Array.isArray(j.data) ? j.data : Array.isArray(j.models) ? j.models : [];
    return { models: rows.map((m) => (typeof m === 'string' ? m : m.id || m.name)).filter(Boolean).slice(0, 300) };
  } catch (err) {
    return { error: err.message };
  }
}
