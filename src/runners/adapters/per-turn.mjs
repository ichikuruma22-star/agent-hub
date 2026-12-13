// Per-turn process adapters: Codex (`codex exec --json`), Antigravity (`agy -p`),
// and Chinese coding CLIs (Qwen Code, Kimi Code, CodeBuddy, Qoder).
import { EventEmitter } from 'node:events';
import { killTree } from '../env.mjs';
import { estimateTurnCost, getContextWindow } from '../presets.mjs';
import { codexMcpFlags, emitToolResult, extractTextContent, formatStderrTail, spawnLineChild, toolDuration, wrapSystemPrompt } from './shared.mjs';
import { summarizeToolInput } from './summaries.mjs';

const CODEX_SANDBOX = { 'read-only': 'read-only', 'auto-edits': 'workspace-write' };
const AGY_MODE = { plan: 'plan', 'auto-edits': 'accept-edits', auto: 'auto' };
const MAX_ARG_PROMPT = 24000;

export const CHINESE_CLI_PROVIDERS = Object.freeze(['qwen', 'kimi', 'codebuddy', 'qoder']);

function clipArgPrompt(prompt, maxChars = MAX_ARG_PROMPT) {
  const str = String(prompt || '');
  if (str.length <= maxChars) return str;
  const closeIdx = str.indexOf('</instructions>');
  if (str.startsWith('<instructions>') && closeIdx > 0) {
    const prefix = str.slice(0, closeIdx + '</instructions>'.length);
    const budget = maxChars - prefix.length - 4;
    if (budget > 200) return `${prefix}\n\n${str.slice(-budget)}`;
  }
  return str.slice(-maxChars);
}

/** List top-level `[mcp_servers.<name>]` table names from Codex's config.toml. */
export function codexUserMcpServers(tomlText) {
  const names = new Set();
  const re = /^\s*\[mcp_servers\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\]\s*$/gm;
  for (let m; (m = re.exec(String(tomlText || ''))) !== null; ) names.add(m[1] || m[2] || m[3]);
  return [...names];
}

export const codexUnisolatableServers = (names = []) => names.filter((n) => !/^[A-Za-z0-9_-]+$/.test(n));

export function buildCodexArgs(config, { resumeId = null, disableMcp = [], hubMcp = null, imagePaths = [] } = {}) {
  return [
    'exec', ...(resumeId ? ['resume'] : []), '--json', '--skip-git-repo-check',
    ...(config.model ? ['-m', config.model] : []),
    ...(config.effort ? ['-c', `model_reasoning_effort="${config.effort}"`] : []),
    ...codexMcpFlags({ disableMcp, hubMcp }),
    ...(Array.isArray(imagePaths) ? imagePaths : []).filter(Boolean).flatMap((p) => ['-i', String(p)]),
    '-c', `sandbox_mode="${CODEX_SANDBOX[config.approvalMode] || 'read-only'}"`,
    '-c', 'sandbox_workspace_write.network_access=false',
    ...(resumeId ? [resumeId] : []),
    '-',
  ];
}

export function buildAgyArgs(config, prompt, { resumeId = null, allowHubMcp = false, allowMcpServers = [] } = {}) {
  const allowRules = [
    ...(allowHubMcp ? ['mcp(agent-hub/*)'] : []),
    ...(Array.isArray(allowMcpServers) ? allowMcpServers : [])
      .map((s) => String(s || '').trim())
      .filter((s) => s && s !== 'agent-hub' && /^[A-Za-z0-9_.:-]+$/.test(s))
      .map((s) => `mcp(${s}/*)`),
  ];
  return [
    '-p', clipArgPrompt(prompt), '--output-format', 'stream-json',
    ...(resumeId ? ['--conversation', resumeId] : []),
    ...(allowRules.length ? ['--settings', JSON.stringify({ permissions: { allow: [...new Set(allowRules)] } })] : []),
    '--mode', AGY_MODE[config.approvalMode] || 'plan',
    ...(config.model ? ['--model', config.model] : []),
    ...(config.effort ? ['--effort', config.effort] : []),
    ...(config.addDirs || []).flatMap((d) => ['--add-dir', d]),
  ];
}

export const buildQwenArgs = (config, prompt, { resumeId = null } = {}) => [
  '-p', clipArgPrompt(prompt), '-o', 'stream-json',
  ...(resumeId ? ['--resume', resumeId] : []),
  '--approval-mode', config.approvalMode === 'auto-edits' ? 'auto-edit' : 'plan',
  ...(config.model ? ['--model', config.model] : []),
];

export const buildKimiArgs = (config, prompt) => ['-p', clipArgPrompt(prompt), '--output-format', 'stream-json', ...(config.model ? ['-m', config.model] : [])];

export const buildCodebuddyArgs = (config, prompt, { mcpConfigFile = null } = {}) => [
  '-p', clipArgPrompt(prompt), '--output-format', 'stream-json',
  ...(config.model ? ['--model', config.model] : []),
  ...(mcpConfigFile ? ['--mcp-config', mcpConfigFile, ...(!config.inheritUserMcp ? ['--strict-mcp-config'] : [])] : []),
];

export const buildQoderArgs = (config, prompt) => ['-p', clipArgPrompt(prompt), '--output-format', 'json', ...(config.model ? ['--model', config.model] : [])];

const ARG_BUILDERS = { codex: (cfg, _p, opts) => buildCodexArgs(cfg, opts), antigravity: buildAgyArgs, qwen: buildQwenArgs, kimi: buildKimiArgs, codebuddy: buildCodebuddyArgs, qoder: buildQoderArgs };

export function buildPerTurnArgs(kind, config, prompt, opts = {}) {
  return ARG_BUILDERS[kind] ? ARG_BUILDERS[kind](config, prompt, opts) : ['-p', clipArgPrompt(prompt)];
}

function parseCodex(ev, emit, state) {
  if (ev.type === 'thread.started') {
    state.sessionId = ev.thread_id || state.sessionId;
    emit('session', { sessionId: state.sessionId });
  } else if (ev.type === 'item.started' || ev.type === 'item.completed') {
    const item = ev.item || {};
    const done = ev.type === 'item.completed';
    if (item.type === 'agent_message' && done) {
      emit('text', { delta: (state.wroteText ? '\n\n' : '') + String(item.text || '') });
      state.wroteText = true;
    } else if (item.type === 'reasoning' && done) {
      const txt = String(item.text || item.summary || '').trim();
      if (txt) emit('thinking', { text: txt });
    } else if (item.type === 'command_execution') {
      if (!done) {
        if (item.id) state.toolStartedAt.set(item.id, Date.now());
        emit('tool', { id: item.id, name: 'shell', input: { command: item.command || '' }, summary: String(item.command || '').slice(0, 160) });
      } else {
        const hasExitCode = typeof item.exit_code === 'number' && Number.isFinite(item.exit_code);
        const ok = hasExitCode ? item.exit_code === 0 : item.status === 'completed';
        const outText = String(item.aggregated_output || '');
        if (outText) emit('output', { id: item.id || '', tool: 'shell', stream: ok ? 'stdout' : 'stderr', text: outText });
        emit('tool_result', { id: item.id, ok, exitCode: hasExitCode ? item.exit_code : null, summary: outText.slice(0, 300), output: outText.slice(0, 2000), durationMs: toolDuration(state.toolStartedAt, item.id) });
      }
    } else if (item.type === 'file_change' && done) {
      const paths = (item.changes || []).map((c) => c.path).filter(Boolean);
      const files = paths.join(', ');
      emit('tool', { id: item.id, name: 'file_change', input: { paths }, summary: files.slice(0, 160) });
      emit('tool_result', { id: item.id, ok: item.status !== 'failed', summary: files.slice(0, 300), ...(paths.length ? { fileEdit: { path: paths[0], paths } } : {}) });
    } else if (item.type === 'error' && done) {
      emit('log', { stream: 'warning', text: String(item.message || '').slice(0, 500) });
    }
  } else if (ev.type === 'turn.completed') { state.usage = ev.usage || null; state.ok = true; }
  else if (ev.type === 'turn.failed') state.error = ev.error?.message || 'turn failed';
  else if (ev.type === 'error') state.error = ev.message || 'error';
}

function parseAgy(ev, emit, state) {
  if (ev.event === 'init') {
    state.sessionId = ev.conversation_id || state.sessionId;
    emit('session', { sessionId: state.sessionId });
  } else if (ev.event === 'step_update') {
    const s = ev.step_update || {};
    if (s.step_type === 'agent_response' && s.text_delta) emit('text', { delta: s.text_delta });
    else if ((s.step_type === 'thinking' || s.step_type === 'reasoning') && (s.text_delta || s.text)) {
      const delta = String(s.text_delta || s.text || '');
      if (delta) { state.turnThinking += delta; emit('thinking_delta', { delta }); }
    } else if (s.step_type && !['user_input', 'agent_response', 'thinking', 'reasoning'].includes(s.step_type) && s.state === 'ACTIVE' && !state.seenSteps.has(s.step_index)) {
      state.seenSteps.add(s.step_index);
      const id = `step-${s.step_index}`;
      state.toolStartedAt.set(id, Date.now());
      emit('tool', { id, name: s.step_type, summary: String(s.tool_name || s.description || '').slice(0, 160) });
    }
  } else if (ev.event === 'result') {
    const r = ev.result || {};
    state.usage = r.usage || null;
    state.resultText = r.response || '';
    if (String(r.status).toUpperCase() === 'SUCCESS') state.ok = true;
    else state.error = r.error || `status ${r.status}`;
  }
}

/** Resilient parser for stream-json / JSON output emitted by Qwen, Kimi, CodeBuddy, and Qoder CLIs. */
function parseStreamJsonCli(ev, emit, state) {
  if (!ev || typeof ev !== 'object') return;
  const sid = ev.session_id || ev.sessionId || ev.conversation_id || ev.thread_id;
  if (sid && sid !== state.sessionId) { state.sessionId = String(sid); emit('session', { sessionId: state.sessionId }); }
  const emitDelta = (delta) => { if (delta) { emit('text', { delta }); state.wroteText = true; state.resultText += delta; } };
  const emitTool = (id, name, rawInput) => {
    const input = rawInput && typeof rawInput === 'object' ? rawInput : {};
    if (id) state.toolStartedAt.set(id, Date.now());
    emit('tool', { id: id || '', name, input, summary: summarizeToolInput(name, input) });
  };
  const applyFinalResult = (text, fallbackErr) => {
    if (text && !state.wroteText) { emit('text', { delta: text }); state.wroteText = true; }
    if (text) state.resultText = text;
    if (ev.is_error || ev.error || String(ev.status || '').toLowerCase() === 'error') {
      state.error = typeof ev.error === 'string' ? ev.error : ev.error?.message || ev.result?.error || fallbackErr;
    } else state.ok = true;
  };
  const type = String(ev.type || ev.event || '').toLowerCase();

  if (type === 'assistant' || type === 'message') {
    const msg = ev.message || ev;
    if (!Array.isArray(msg.content)) return emitDelta(extractTextContent(msg.content ?? msg.text));
    for (const b of msg.content) {
      if (!b || typeof b !== 'object') continue;
      if ((b.type === 'text' || b.type === 'output_text') && b.text) emitDelta(b.text);
      else if ((b.type === 'thinking' || b.type === 'reasoning') && (b.thinking || b.text)) {
        const txt = String(b.thinking || b.text || '').trim();
        if (txt) { state.turnThinking = (state.turnThinking ? `${state.turnThinking}\n` : '') + txt; emit('thinking', { text: txt }); }
      } else if (b.type === 'tool_use' || b.type === 'tool_call') emitTool(b.id, b.name || 'tool', b.input);
    }
    return;
  }
  if (type === 'thinking' || type === 'reasoning' || type === 'thinking_delta') {
    const delta = String(ev.delta?.thinking ?? ev.delta?.text ?? ev.thinking ?? ev.text ?? ev.content ?? '');
    if (delta) { state.turnThinking += delta; emit(type === 'thinking_delta' ? 'thinking_delta' : 'thinking', type === 'thinking_delta' ? { delta } : { text: delta }); }
    return;
  }
  if (type === 'content_block_delta' || type === 'text' || type === 'delta' || type === 'chunk') {
    if (ev.delta?.type === 'thinking_delta') {
      const tDelta = String(ev.delta.thinking ?? ev.delta.text ?? '');
      if (tDelta) { state.turnThinking += tDelta; emit('thinking_delta', { delta: tDelta }); }
      return;
    }
    return emitDelta([ev.delta, ev.delta?.text, ev.text, ev.content].find((v) => typeof v === 'string') || '');
  }
  if (type === 'tool_use' || type === 'tool_call') return emitTool(ev.id || ev.tool_use_id, ev.name || ev.tool_name || ev.tool || 'tool', ev.input);
  if (type === 'tool_result') {
    const id = ev.tool_use_id || ev.id || '';
    const text = typeof ev.content === 'string' ? ev.content : extractTextContent(ev.content) || String(ev.output || '');
    return emitToolResult({ emit }, { id, ok: ev.is_error !== true && ev.ok !== false && ev.status !== 'failed', text, durationMs: toolDuration(state.toolStartedAt, id) });
  }
  if (type === 'result' || type === 'done' || type === 'completed') {
    state.usage = ev.usage || ev.result?.usage || state.usage;
    const text = typeof ev.result === 'string' ? ev.result : extractTextContent(ev.result?.response ?? ev.result?.text ?? ev.response ?? ev.text ?? ev.output ?? ev.message?.content);
    return applyFinalResult(text, 'CLI returned an error');
  }
  if (type === 'error') { state.error = typeof ev.error === 'string' ? ev.error : ev.error?.message || ev.message || 'CLI error'; return; }
  const fallbackText = typeof ev.result === 'string' ? ev.result : extractTextContent(ev.response ?? ev.text ?? ev.output ?? ev.content ?? ev.message?.content);
  if (fallbackText) { state.usage = ev.usage || state.usage; applyFinalResult(fallbackText, 'CLI error'); }
}

export class PerTurnSession extends EventEmitter {
  constructor({ kind, config, command, cwd, env, resumeSessionId = null, codexMcp = {}, agyAllowHubMcp = false, agyAllowMcpServers = [], mcpConfigFile = null, systemPrompt = '' }) {
    super();
    this.persistent = false;
    this.kind = kind;
    this.config = config;
    this.command = command;
    this.cwd = cwd || process.cwd();
    this.env = env;
    this.sessionId = resumeSessionId;
    this.codexMcp = codexMcp;
    this.agyAllowHubMcp = agyAllowHubMcp;
    this.agyAllowMcpServers = Array.isArray(agyAllowMcpServers) ? agyAllowMcpServers : [];
    this.mcpConfigFile = mcpConfigFile;
    this.systemPrompt = systemPrompt;
    this.child = null;
    this.busy = false;
    this.interrupted = false;
  }

  get alive() { return true; }
  start() {}

  supportsLiveOverride(changedKeys = []) {
    return Array.isArray(changedKeys) && changedKeys.every((k) => ['model', 'effort', 'approvalMode', 'planMode', 'cwd', 'worktreeCwd'].includes(k));
  }

  sendTurn(rawText, turnOpts = {}) {
    this.busy = true;
    this.interrupted = false;
    const overrides = turnOpts?.overrides && typeof turnOpts.overrides === 'object' ? turnOpts.overrides : {};
    const effectiveConfig = {
      ...this.config,
      ...(overrides.model !== undefined ? { model: overrides.model } : {}),
      ...(overrides.effort !== undefined ? { effort: overrides.effort } : {}),
      ...(overrides.planMode === true ? { approvalMode: this.kind === 'codex' ? 'read-only' : 'plan' } : overrides.approvalMode ? { approvalMode: overrides.approvalMode } : {}),
    };
    const text = this.sessionId ? rawText : wrapSystemPrompt(this.systemPrompt, rawText);
    const state = { sessionId: this.sessionId, ok: false, error: null, usage: null, resultText: '', turnThinking: '', wroteText: false, seenSteps: new Set(), toolStartedAt: new Map(), parsedJson: false, rawStdout: '' };
    const args = buildPerTurnArgs(this.kind, effectiveConfig, text, {
      resumeId: this.sessionId, allowHubMcp: this.agyAllowHubMcp, allowMcpServers: this.agyAllowMcpServers, mcpConfigFile: this.mcpConfigFile,
      imagePaths: Array.isArray(turnOpts?.images) ? turnOpts.images.map((i) => i?.path).filter(Boolean) : [], ...this.codexMcp,
    });
    const emit = (name, payload) => this.emit(name, payload);
    const isChineseCli = CHINESE_CLI_PROVIDERS.includes(this.kind);
    let stderrTail = '';

    const finish = (code, errMsg = null) => {
      if (!this.busy) return;
      this.busy = false;
      this.child = null;
      if (this.kind === 'qoder' && !state.parsedJson && state.rawStdout.trim()) {
        try { parseStreamJsonCli(JSON.parse(state.rawStdout.trim()), emit, state); if (state.sessionId) this.sessionId = state.sessionId; }
        catch { if (code === 0 && !state.wroteText) { state.resultText = state.rawStdout.trim(); emit('text', { delta: state.resultText }); state.wroteText = true; } }
      }
      if (isChineseCli && code === 0 && !state.error && (state.wroteText || state.resultText.trim())) state.ok = true;
      if (state.turnThinking && this.kind === 'antigravity') emit('thinking', { text: state.turnThinking.trim() });

      const failed = this.interrupted || errMsg || (!state.ok && (state.error || code !== 0 || (!state.wroteText && !state.resultText.trim())));
      const model = effectiveConfig.model || '';
      const stderrSnippet = formatStderrTail(stderrTail);
      const exitReason = code !== 0 ? `${this.kind} exited with code ${code}` : `${this.kind} exited without a reply`;
      this.emit('turn_end', {
        ok: !failed, resultText: state.resultText, costUsd: estimateTurnCost(model, state.usage, { provider: this.kind }),
        usage: state.usage, lastStepUsage: state.usage, contextWindow: getContextWindow(model, { provider: this.kind }),
        model, sessionId: this.sessionId,
        error: failed ? (this.interrupted ? 'Interrupted by the human.' : errMsg || state.error || `${exitReason}${stderrSnippet ? `: ${stderrSnippet}` : ''}`) : null,
        denials: [],
      });
    };

    const { child } = spawnLineChild({
      file: this.command.file, args: [...this.command.prefixArgs, ...args], cwd: overrides.worktreeCwd || overrides.cwd || this.cwd, env: this.env,
      onLine: (line) => {
        const t = line.trim();
        if (!t) return;
        if (this.kind === 'qoder') state.rawStdout += `${line}\n`;
        let ev;
        try { ev = JSON.parse(t); } catch { return this.emit('log', { stream: 'stdout', text: t.slice(0, 1000) }); }
        state.parsedJson = true;
        if (this.kind === 'codex') parseCodex(ev, emit, state);
        else if (this.kind === 'antigravity') parseAgy(ev, emit, state);
        else parseStreamJsonCli(ev, emit, state);
        if (state.sessionId) this.sessionId = state.sessionId;
      },
      onStderr: (chunk) => { stderrTail = (stderrTail + chunk).slice(-2000); this.emit('log', { stream: 'stderr', text: chunk.slice(0, 2000) }); },
      onError: (err) => finish(null, err.message),
      onExit: (code) => finish(code),
    });
    this.child = child;
    if (this.kind === 'codex') child.stdin.end(text);
    else child.stdin.end();
  }

  respondPermission() { return false; }
  interrupt() { if (!this.child) return false; this.interrupted = true; killTree(this.child); return true; }
  stop() {
    const c = this.child;
    if (!c) return Promise.resolve();
    const exited = new Promise((resolve) => c.once('close', resolve));
    this.interrupt();
    return Promise.race([exited, new Promise((r) => setTimeout(r, 4000).unref?.())]);
  }
}
