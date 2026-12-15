// Generic Agent Client Protocol (ACP v1) stdio adapter for Oh My Pi (`omp acp`),
// Antigravity (`agy acp`), and custom ACP stdio agents (Gemini CLI, OpenCode, Goose, ...).
import { estimateTurnCost, resolveContextWindow } from '../presets.mjs';
import { StdioSession, emitToolResult, emitUsageEvent, extractTextContent, normalizePlanItems, toolDuration, wrapSystemPrompt } from './shared.mjs';
import { summarizeToolInput } from './summaries.mjs';

export function buildAcpArgs(provider, config = {}) {
  return provider === 'omp' || provider === 'antigravity' ? ['acp', ...(config.addDirs || []).flatMap((d) => ['--add-dir', d])] : [];
}

/** Choose the best matching ACP PermissionOption for an Agent Hub allow/deny decision. */
export function pickAcpPermissionOption(options = [], decision = {}) {
  const list = Array.isArray(options) ? options : [];
  const byKind = (kind) => list.find((o) => o?.kind === kind) || null;
  if (decision.behavior === 'allow') {
    const [first, second] = decision.always ? ['allow_always', 'allow_once'] : ['allow_once', 'allow_always'];
    return byKind(first) || byKind(second) || list.find((o) => /allow/i.test(String(o?.kind || o?.optionId || ''))) || null;
  }
  return byKind('reject_once') || byKind('reject_always') || list.find((o) => /reject|deny/i.test(String(o?.kind || o?.optionId || ''))) || null;
}

function normalizeAcpToolCall(toolCall = {}) {
  const kind = String(toolCall.kind || '').toLowerCase();
  const title = String(toolCall.title || '').trim();
  const rawInput = toolCall.rawInput && typeof toolCall.rawInput === 'object' ? toolCall.rawInput : {};
  const cmd = rawInput.command ?? rawInput.cmd ?? '';
  if (kind === 'execute' || kind === 'shell' || kind === 'bash' || cmd) {
    const input = { ...rawInput, command: cmd || title };
    return { toolName: 'shell', input, summary: summarizeToolInput('shell', input) || title };
  }
  const paths = Array.isArray(toolCall.locations) ? toolCall.locations.map((l) => l.path).filter(Boolean) : [];
  if (kind === 'edit' || kind === 'write' || kind === 'delete') {
    const input = { ...rawInput, ...(paths.length ? { paths } : {}) };
    return { toolName: 'file_change', input, summary: summarizeToolInput('file_change', input) || title };
  }
  const name = title || kind || 'tool';
  return { toolName: name, input: rawInput, summary: summarizeToolInput(name, rawInput) || title };
}

function formatAcpDiffBlock(block) {
  const filePath = String(block.path || 'file');
  const oldLines = String(block.oldText ?? '').split(/\r?\n/);
  const newLines = String(block.newText ?? '').split(/\r?\n/);
  const out = [`--- a/${filePath}`, `+++ b/${filePath}`, `@@ -1,${oldLines.length} +1,${newLines.length} @@`];
  if (block.oldText != null) for (const l of oldLines) out.push(`-${l}`);
  if (block.newText != null) for (const l of newLines) out.push(`+${l}`);
  return out.join('\n');
}

export class AcpSession extends StdioSession {
  constructor(opts) {
    super(opts, ['model', 'effort', 'approvalMode', 'planMode']);
    this.provider = opts.provider || 'acp';
    this.hubMcp = opts.hubMcp || null;
    this.extraMcpServers = Array.isArray(opts.extraMcpServers) ? opts.extraMcpServers : [];
    this.initialized = false;
    this.sessionReady = false;
    this.sentInstructions = Boolean(opts.resumeSessionId);
    this.initResult = null;
    this.toolTitles = new Map();
    this.availableModes = [];
    this.configOptions = [];
    this.currentModeId = '';
    this.activeEffort = opts.config.effort || '';
    this.activeApprovalMode = opts.config.approvalMode || 'ask';
    this.lastUsage = null;
    this.windowSample = null;
    this.promptActive = false;
    this.turnDiffs = [];
  }

  #pricingOpts() { return { provider: this.provider, preset: this.config.preset }; }
  #request(method, params, timeoutMs = 30000) { return this.rpcRequest(method, params, { timeoutMs, jsonrpc: true, label: `ACP (${this.provider})` }); }

  #buildTurnEnd(ok, error, { includeCtx = true, usage = this.lastUsage } = {}) {
    const model = this.activeModel || this.config.model || '';
    const opts = this.#pricingOpts();
    return {
      ok, resultText: this.turnText, costUsd: estimateTurnCost(model, usage, opts), usage,
      lastStepUsage: this.lastUsage,
      ...(includeCtx ? {
        contextUsed: this.windowSample?.used, contextKind: this.windowSample ? 'window' : 'input',
        ...resolveContextWindow(model, opts, this.windowSample?.size || this.lastUsage?.contextWindow || usage?.contextWindow),
      } : {}),
      model, sessionId: this.sessionId, diff: this.turnDiffs.join('\n'), error, denials: [],
    };
  }

  start() {
    if (this.alive) return;
    this.initialized = false;
    this.sessionReady = false;
    this.spawnChild([...this.command.prefixArgs, ...buildAcpArgs(this.provider, this.config)], {
      onLine: (line) => this.parseJsonLine(line, (msg) => this.#onMessage(msg)),
      onExit: (code, signal, errMsg) =>
        this.handleExit(code, signal, errMsg, {
          label: `${this.provider} ACP`,
          onCleanup: () => { this.initialized = false; this.sessionReady = false; },
          buildTurnEnd: (exitErr) => this.#buildTurnEnd(false, exitErr.message),
        }),
    });
  }

  async #setModeIfMatched(approvalMode) {
    if (!approvalMode || !this.availableModes.length) return;
    const re = approvalMode === 'plan' || approvalMode === 'read-only' ? /plan|read[-_]?only/i : approvalMode === 'auto-edits' ? /accept[-_]?edits|auto[-_]?edits|edit/i : /ask|default|code|normal/i;
    const wanted = this.availableModes.map((m) => String(m.id || '')).find((id) => re.test(id)) || null;
    if (wanted && wanted !== this.currentModeId) {
      await this.#request('session/set_mode', { sessionId: this.sessionId, modeId: wanted }, 5000).then(() => { this.currentModeId = wanted; }).catch(() => {});
    }
  }

  async sendTurn(rawText, turnOpts = {}) {
    if (!this.alive) this.start();
    this.busy = true;
    this.resetTurnState();
    this.lastUsage = null;
    this.windowSample = null;
    this.promptActive = false;
    this.turnDiffs = [];
    this.toolTitles.clear();

    try {
      await this.#ensureSession();
      const overrides = turnOpts?.overrides && typeof turnOpts.overrides === 'object' ? turnOpts.overrides : null;
      this.activeApprovalMode = overrides?.planMode === true ? 'plan' : overrides?.approvalMode || this.config.approvalMode || 'ask';
      if (overrides) {
        await this.#setModeIfMatched(overrides.planMode === true ? 'plan' : overrides.approvalMode || null);
        if (overrides.model && overrides.model !== this.activeModel) await this.#applyModel(overrides.model);
        if (overrides.effort && overrides.effort !== this.activeEffort) await this.#applyEffort(overrides.effort);
      }
      const prompt = [
        { type: 'text', text: this.sentInstructions ? rawText : wrapSystemPrompt(this.systemPrompt, rawText) },
        ...(Array.isArray(turnOpts?.images) ? turnOpts.images : []).filter((i) => i?.base64 && i?.mime).map((i) => ({ type: 'image', mimeType: i.mime, data: i.base64 })),
      ];
      this.promptActive = true;
      const res = await this.#request('session/prompt', { sessionId: this.sessionId, prompt }, 0);
      if (!this.busy) return;
      this.busy = false;
      if (this.turnThinking.trim()) this.emit('thinking', { text: this.turnThinking.trim() });
      const stopReason = String(res?.stopReason || 'end_turn');
      const ok = !['cancelled', 'error', 'refusal'].includes(stopReason);
      if (ok) this.sentInstructions = true;
      const err = ok ? null : stopReason === 'cancelled' ? 'Interrupted by the human.' : `ACP stopReason: ${stopReason}`;
      this.emit('turn_end', this.#buildTurnEnd(ok, err, { usage: res?.usage || this.lastUsage || null }));
    } catch (err) {
      if (!this.busy) return;
      this.busy = false;
      this.emit('turn_end', this.#buildTurnEnd(false, err.message || 'ACP turn failed', { includeCtx: false }));
    }
  }

  async #ensureSession() {
    if (this.initialized && this.sessionReady && this.sessionId) return;
    await this.runOnce(async () => {
      if (!this.initialized) {
        this.initResult = await this.#request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'agent-hub', version: '2.1.0' } });
        this.initialized = true;
      }
      if (!this.sessionReady) {
        const mcpServers = [
          ...(this.hubMcp ? [{ name: 'agent-hub', command: this.hubMcp.command, args: this.hubMcp.args, env: [] }] : []),
          ...this.extraMcpServers.filter((e) => e?.name && e.name !== 'agent-hub'),
        ];
        const caps = this.initResult?.agentCapabilities || {};
        const sessCaps = caps.sessionCapabilities || caps.session_capabilities || {};
        let res = null;
        if (this.sessionId && (sessCaps.resume || caps.loadSession || caps.load_session)) {
          try {
            res = await this.#request(sessCaps.resume ? 'session/resume' : 'session/load', { sessionId: this.sessionId, cwd: this.cwd, mcpServers });
            if (!res?.sessionId) res = { ...(res || {}), sessionId: this.sessionId };
          } catch { this.sessionId = null; this.sentInstructions = false; }
        }
        if (!res) { this.sentInstructions = false; res = await this.#request('session/new', { cwd: this.cwd, mcpServers }); }
        this.sessionId = res?.sessionId || this.sessionId;
        this.sessionReady = true;
        this.availableModes = res?.modes?.availableModes || [];
        this.currentModeId = res?.modes?.currentModeId || '';
        await this.#setModeIfMatched(this.config.approvalMode);

        this.configOptions = Array.isArray(res?.configOptions) ? res.configOptions : [];
        const modelOpt = this.configOptions.find((o) => o?.category === 'model' || o?.id === 'model');
        const rawModels = Array.isArray(res?.models?.availableModels) ? res.models.availableModels : Array.isArray(modelOpt?.options) ? modelOpt.options : [];
        const availableModels = rawModels
          .map((m) => (typeof m === 'string' ? { id: m, label: m } : (() => { const id = String(m?.modelId || m?.id || m?.value || '').trim(); return id ? { id, label: String(m?.name || m?.label || id).trim() } : null; })()))
          .filter(Boolean);
        if (res?.models?.currentModelId && !this.config.model) this.activeModel = String(res.models.currentModelId);
        if (this.config.model) await this.#applyModel(this.config.model);
        if (this.config.effort) await this.#applyEffort(this.config.effort);

        const info = this.initResult?.agentInfo || {};
        const model = this.activeModel || this.config.model || '';
        this.emit('session', {
          sessionId: this.sessionId, model,
          inventory: {
            version: info.version || '', agent: info.name || this.provider, model, cwd: this.cwd,
            permissionMode: this.config.approvalMode, transport: 'acp',
            ...(availableModels.length ? { availableModels } : {}),
            ...(mcpServers.length ? { mcpServers: mcpServers.map((s) => ({ name: s.name, status: 'configured' })) } : {}),
            at: new Date().toISOString(),
          },
        });
      }
    });
  }

  async #setConfigOption(opt, value, kind) {
    try {
      await this.#request('session/set_config_option', { sessionId: this.sessionId, configId: opt.id, value }, 5000);
      return true;
    } catch (err) {
      this.emit('log', { stream: 'warning', text: `ACP set_config_option(${kind}=${value}) failed: ${err.message}` });
      return false;
    }
  }

  async #applyModel(modelId) {
    const clean = String(modelId || '').trim();
    if (!clean) return false;
    const modelOpt = this.configOptions.find((o) => o?.category === 'model' || o?.id === 'model');
    if (modelOpt && (await this.#setConfigOption(modelOpt, clean, 'model'))) {
      this.activeModel = clean;
      return true;
    }
    try {
      await this.#request('session/set_model', { sessionId: this.sessionId, modelId: clean }, 5000);
      this.activeModel = clean;
      return true;
    } catch (err) {
      this.emit('log', { stream: 'warning', text: `ACP set_model(${clean}) failed: ${err.message}` });
      return false;
    }
  }

  async #applyEffort(effort) {
    const clean = String(effort || '').trim();
    const opt = clean && this.configOptions.find((o) => o?.category === 'reasoning_effort' || o?.id === 'effort' || o?.id === 'reasoning_effort');
    if (!opt || !(await this.#setConfigOption(opt, clean, 'effort'))) return false;
    this.activeEffort = clean;
    return true;
  }

  respondPermission(requestId, decision) {
    const key = String(requestId);
    const rec = this.pendingPermissions.get(key);
    if (!rec) return false;
    this.pendingPermissions.delete(key);
    const chosen = decision.interrupt ? null : pickAcpPermissionOption(rec.options, decision);
    this.writeJson({ jsonrpc: '2.0', id: rec.id, result: { outcome: chosen ? { outcome: 'selected', optionId: chosen.optionId } : { outcome: 'cancelled' } } });
    return true;
  }

  interrupt() {
    if (!this.alive) return false;
    this.denyAllPending({ behavior: 'deny', interrupt: true });
    if (this.sessionId) this.writeJson({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.sessionId } });
    return true;
  }

  #onMessage(msg) {
    if (this.resolveRpcResponse(msg)) return;
    if (msg.id !== undefined && msg.method) return this.#onAgentRequest(msg);
    // session/load can replay old messages and usage before the next prompt.
    if (msg.method === 'session/update' && this.busy && this.promptActive && (!msg.params?.sessionId || msg.params.sessionId === this.sessionId)) {
      this.#onSessionUpdate(msg.params?.update || {});
    }
  }

  #onAgentRequest(msg) {
    const params = msg.params || {};
    if (msg.method !== 'session/request_permission') {
      return this.writeJson({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Agent Hub does not handle ACP client method '${msg.method}'` } });
    }
    const options = Array.isArray(params.options) ? params.options : [];
    if (this.activeApprovalMode === 'read-only') {
      const reject = pickAcpPermissionOption(options, { behavior: 'deny' });
      return this.writeJson({ jsonrpc: '2.0', id: msg.id, result: { outcome: reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' } } });
    }
    const key = String(msg.id);
    const norm = normalizeAcpToolCall(params.toolCall || {});
    const allowAlways = options.find((o) => o?.kind === 'allow_always');
    this.pendingPermissions.set(key, { id: msg.id, options, toolCall: params.toolCall || {} });
    this.emit('permission', {
      requestId: key, toolName: norm.toolName, input: norm.input, summary: norm.summary,
      reason: params.toolCall?.title || '', suggestions: allowAlways ? [{ optionId: allowAlways.optionId }] : [], toolUseId: params.toolCall?.toolCallId || null,
    });
  }

  #onSessionUpdate(update) {
    const kind = update.sessionUpdate || update.type || '';
    if (kind === 'agent_message_chunk') {
      const text = extractTextContent(update.content, { nested: true });
      if (text) this.emitText(text, null, { strictBoundary: false });
      return;
    }
    if (kind === 'agent_thought_chunk' || kind === 'thought_chunk' || kind === 'thinking') {
      const text = extractTextContent(update.content ?? update.text, { nested: true });
      if (text) { this.turnThinking += text; this.emit('thinking_delta', { delta: text }); }
      return;
    }
    if (kind === 'plan') return this.emit('plan', { items: normalizePlanItems(update.entries ?? update.plan ?? update.items) });
    if (kind === 'usage_update') {
      const { used, size } = update;
      if (!Number.isSafeInteger(used) || used < 0 || !Number.isSafeInteger(size) || size <= 0) return;
      this.windowSample = { used, size };
      emitUsageEvent(this, {
        model: this.activeModel || this.config.model || '', usage: this.lastUsage || {}, pricingOpts: this.#pricingOpts(),
        contextKind: 'window', contextUsed: used, contextWindow: size,
      });
      return;
    }
    if (kind === 'usage' || update.usage) {
      const u = update.usage || update;
      const input = u.inputTokens ?? u.input_tokens ?? u.prompt_tokens;
      if (Number.isSafeInteger(input) && input >= 0) {
        this.lastUsage = u;
        if (!this.windowSample) emitUsageEvent(this, {
          model: this.activeModel || this.config.model || '', usage: u, pricingOpts: this.#pricingOpts(), contextWindow: u.contextWindow,
        });
      }
      if (kind === 'usage') return;
    }
    if (kind === 'tool_call') {
      this.lastEmittedTool = true;
      const norm = normalizeAcpToolCall(update);
      const id = update.toolCallId || update.id || '';
      if (id) { this.toolTitles.set(id, norm.toolName); this.toolStartedAt.set(id, Date.now()); }
      return this.emit('tool', { id, name: norm.toolName, input: norm.input, summary: norm.summary });
    }
    if (kind === 'tool_call_update') {
      const textBlocks = [];
      let fileEdit = null;
      for (const block of Array.isArray(update.content) ? update.content : []) {
        if (block?.type === 'diff') {
          this.turnDiffs.push(formatAcpDiffBlock(block));
          this.emit('diff', { diff: this.turnDiffs.join('\n'), source: 'acp' });
          fileEdit = { path: String(block.path || ''), additions: block.newText != null ? String(block.newText).split(/\r?\n/).length : 0, deletions: block.oldText != null ? String(block.oldText).split(/\r?\n/).length : 0 };
        } else if (block) textBlocks.push(block);
      }
      const outText = extractTextContent(textBlocks, { nested: true });
      const id = update.toolCallId || update.id || '';
      if (outText) this.emit('output', { id, tool: this.toolTitles.get(id) || update.title || 'tool', stream: update.status === 'failed' ? 'stderr' : 'stdout', text: outText });
      if (update.status === 'completed' || update.status === 'failed') {
        emitToolResult(this, { id, ok: update.status === 'completed', text: outText, durationMs: toolDuration(this.toolStartedAt, id), extra: fileEdit ? { fileEdit } : null });
      }
    }
  }
}
