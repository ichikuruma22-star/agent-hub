// Shared stdio process lifecycle, JSON-RPC 2.0 framing, NDJSON buffering, usage/tool_result normalization,
// and TOML/prompt helpers used across all managed-agent runner adapters.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';
import { killTree } from '../env.mjs';
import { estimateTurnCost, resolveContextWindow } from '../presets.mjs';

export function tomlString(s) {
  const str = String(s);
  return str.includes("'") || /[\r\n]/.test(str) ? JSON.stringify(str) : `'${str}'`;
}

export function codexMcpFlags({ disableMcp = [], hubMcp = null } = {}) {
  const args = [];
  for (const name of disableMcp) if (/^[A-Za-z0-9_-]+$/.test(name)) args.push('-c', `mcp_servers.${name}.enabled=false`);
  if (hubMcp) {
    args.push('-c', `mcp_servers.agent_hub_runner.command=${tomlString(hubMcp.command)}`);
    args.push('-c', `mcp_servers.agent_hub_runner.args=[${hubMcp.args.map(tomlString).join(', ')}]`);
  }
  return args;
}

export const wrapSystemPrompt = (systemPrompt, rawText) => (systemPrompt ? `<instructions>\n${systemPrompt}\n</instructions>\n\n${rawText}` : rawText);

export const formatStderrTail = (stderrTail) =>
  String(stderrTail || '').trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-3).join(' | ').slice(0, 400);

export function formatRpcError(error) {
  const base = error?.message || JSON.stringify(error);
  const data = error?.data;
  const extra = data == null ? '' : typeof data === 'string' ? data : data?.message || data?.detail || JSON.stringify(data);
  return extra && !base.includes(extra) ? `${base}: ${String(extra).slice(0, 400)}` : base;
}

export function extractTextContent(content, { nested = false } = {}) {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((b) => extractTextContent(b, { nested })).join('');
  if ((content.type === 'text' || content.type === 'output_text' || (!nested && !content.type)) && typeof content.text === 'string') return content.text;
  return nested && content.content ? extractTextContent(content.content, { nested }) : '';
}

export function normalizePlanItems(raw) {
  return Array.isArray(raw)
    ? raw.map((it) => ({ content: String(it?.content || it?.step || it?.title || it || ''), status: String(it?.status || 'pending'), priority: String(it?.priority || '') }))
    : [];
}

export const toolDuration = (map, id) => {
  const startedAt = id ? map.get(id) : null;
  return startedAt ? Math.max(0, Date.now() - startedAt) : undefined;
};

export function emitToolResult(emitter, { id, ok, text = '', summary = text, durationMs, extra = null }) {
  emitter.emit('tool_result', {
    id, ok, summary: String(summary).slice(0, 300), output: String(text).slice(0, 2000),
    ...(durationMs !== undefined ? { durationMs } : {}), ...(extra || {}),
  });
}

export function emitUsageEvent(
  emitter,
  { model, usage, costUsage = usage, pricingOpts = {}, contextWindow = 0, contextUsed, contextKind = 'input', additiveCache = false, includeReasoning = false },
) {
  if (!usage || typeof usage !== 'object') return;
  const inputTokens = Number(usage.inputTokens ?? usage.input_tokens ?? usage.prompt_tokens ?? 0);
  const cachedTokens = additiveCache
    ? Number(usage.cache_read_input_tokens || 0) + Number(usage.cache_creation_input_tokens || 0)
    : Number(usage.prompt_tokens_details?.cached_tokens ?? usage.cachedTokens ?? usage.cached_tokens ?? usage.cachedInputTokens ?? 0);
  const outputTokens = Number(usage.outputTokens ?? usage.output_tokens ?? usage.completion_tokens ?? 0) + (includeReasoning ? Number(usage.reasoningOutputTokens ?? 0) : 0);
  emitter.emit('usage', {
    inputTokens, cachedTokens, outputTokens,
    contextKind, contextUsed: contextUsed ?? (additiveCache ? inputTokens + cachedTokens : inputTokens),
    ...resolveContextWindow(model, pricingOpts, contextWindow),
    costUsd: estimateTurnCost(model, costUsage, pricingOpts),
    model,
  });
}

/** Spawn a piped stdio child with NDJSON readline, stderr capture, error handling, and close/exit fallback. */
export function spawnLineChild({ file, args, cwd, env, onLine, onStderr, onError, onExit }) {
  const child = spawn(file, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
  child.stdin.on('error', () => {});
  readline.createInterface({ input: child.stdout }).on('line', onLine);
  child.stderr.on('data', (d) => onStderr(String(d)));
  let fallback = null;
  const clearFallback = () => { if (fallback) { clearTimeout(fallback); fallback = null; } };
  child.on('error', (err) => { clearFallback(); onError(err); });
  child.on('close', (code, signal) => { clearFallback(); onExit(code, signal); });
  child.on('exit', (code, signal) => { fallback = setTimeout(() => onExit(code, signal), 2000); fallback.unref?.(); });
  return { child, clearFallback };
}

/** Base class for persistent stdio sessions (`ClaudeSession`, `AcpSession`, `CodexAppServerSession`). */
export class StdioSession extends EventEmitter {
  constructor({ config, command, cwd, env, resumeSessionId = null, systemPrompt = '' }, liveOverrideKeys = []) {
    super();
    this.persistent = true;
    this.config = config;
    this.command = command;
    this.cwd = cwd || process.cwd();
    this.env = env;
    this.sessionId = resumeSessionId || null;
    this.systemPrompt = systemPrompt || '';
    this.liveOverrideKeys = liveOverrideKeys;
    this.child = null;
    this.exited = false;
    this.busy = false;
    this.nextId = 1;
    this.pendingRpc = new Map();
    this.pendingPermissions = new Map();
    this.toolStartedAt = new Map();
    this.activeModel = config.model || '';
    this.turnThinking = '';
    this.emittedText = false;
    this.lastEmittedTool = false;
    this.turnText = '';
    this.lastTextKey = null;
    this.stderrTail = '';
    this.startPromise = null;
    this._clearExitFallback = null;
  }

  get alive() { return Boolean(this.child) && !this.exited; }

  supportsLiveOverride(changedKeys = []) {
    return Array.isArray(changedKeys) && changedKeys.every((k) => this.liveOverrideKeys.includes(k));
  }

  resetTurnState() {
    this.emittedText = false;
    this.lastEmittedTool = false;
    this.turnText = '';
    this.lastTextKey = null;
    this.turnThinking = '';
    this.toolStartedAt.clear();
  }

  spawnChild(args, { onLine, onExit }) {
    this.exited = false;
    this.stderrTail = '';
    this._clearExitFallback?.();
    const { child, clearFallback } = spawnLineChild({
      file: this.command.file, args, cwd: this.cwd, env: this.env, onLine,
      onStderr: (chunk) => { this.stderrTail = (this.stderrTail + chunk).slice(-2048); this.emit('log', { stream: 'stderr', text: chunk.slice(0, 4000) }); },
      onError: (err) => { this.emit('log', { stream: 'spawn', text: err.message }); onExit(null, null, err.message); },
      onExit: (code, signal) => onExit(code, signal),
    });
    this.child = child;
    this._clearExitFallback = clearFallback;
  }

  writeJson(obj) {
    if (!this.child || this.exited) return;
    try { this.child.stdin.write(`${JSON.stringify(obj)}\n`); } catch (err) { this.emit('log', { stream: 'stdin', text: err.message }); }
  }

  parseJsonLine(line, onMsg) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try { msg = JSON.parse(trimmed); } catch { return this.emit('log', { stream: 'stdout', text: trimmed.slice(0, 2000) }); }
    onMsg(msg);
  }

  rpcRequest(method, params, { timeoutMs = 30000, jsonrpc = false, label = 'RPC' } = {}) {
    return new Promise((resolve, reject) => {
      if (!this.alive) return reject(new Error(`${label} is not running`));
      const id = this.nextId++;
      let timer = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => { if (this.pendingRpc.delete(id)) reject(new Error(`${label} '${method}' timed out`)); }, timeoutMs);
        timer.unref?.();
      }
      this.pendingRpc.set(id, { resolve, reject, timer });
      this.writeJson({ ...(jsonrpc ? { jsonrpc: '2.0' } : {}), id, method, ...(params === undefined ? {} : { params }) });
    });
  }

  resolveRpcResponse(msg) {
    if (msg.id === undefined || msg.method) return false;
    const pending = this.pendingRpc.get(msg.id);
    if (!pending) return true;
    if (pending.timer) clearTimeout(pending.timer);
    this.pendingRpc.delete(msg.id);
    if (msg.error) pending.reject(new Error(formatRpcError(msg.error)));
    else pending.resolve(msg.result);
    return true;
  }

  async runOnce(fn) {
    if (this.startPromise) return this.startPromise;
    this.startPromise = fn();
    try { await this.startPromise; } finally { this.startPromise = null; }
  }

  emitText(delta, key = null, { strictBoundary = true } = {}) {
    if (!delta) return;
    if (!strictBoundary) {
      if (this.lastEmittedTool && this.emittedText) { this.turnText += '\n\n'; this.emit('text', { delta: '\n\n' }); }
      this.lastEmittedTool = false;
    } else {
      const sameKey = Boolean(key && this.lastTextKey && key === this.lastTextKey);
      const newKey = Boolean(key && this.lastTextKey && key !== this.lastTextKey);
      const safeNoKey = (!key || !this.lastTextKey) && (!this.turnText || /[\s.!?:)\]"']$/.test(this.turnText));
      if (this.lastEmittedTool && this.emittedText && !this.turnText.endsWith('\n\n') && (newKey || safeNoKey)) {
        this.turnText += '\n\n';
        this.emit('text', { delta: '\n\n' });
        this.lastEmittedTool = false;
      } else if (!sameKey) this.lastEmittedTool = false;
      if (key) this.lastTextKey = key;
    }
    this.emittedText = true;
    this.turnText += delta;
    this.emit('text', { delta });
  }

  denyAllPending(decision) {
    for (const key of [...this.pendingPermissions.keys()]) this.respondPermission(key, decision);
  }

  stop() {
    if (!this.child || this.exited) return Promise.resolve();
    const c = this.child;
    const exited = new Promise((resolve) => c.once('close', resolve));
    try { c.stdin.end(); } catch { /* ignore */ }
    const t = setTimeout(() => { if (!this.exited) killTree(c); }, 1500);
    t.unref?.();
    return Promise.race([exited, new Promise((r) => setTimeout(r, 4000).unref?.())]).finally(() => clearTimeout(t));
  }

  handleExit(code, signal, errMessage, { label, onCleanup = null, buildTurnEnd }) {
    if (this.exited) return;
    this.exited = true;
    this._clearExitFallback?.();
    this._clearExitFallback = null;
    this.pendingPermissions.clear();
    onCleanup?.();
    const tail = formatStderrTail(this.stderrTail);
    const baseMsg = errMessage || `${label} exited (code ${code ?? 'null'}${signal ? `, ${signal}` : ''})`;
    const exitErr = new Error(tail && !baseMsg.includes(tail) ? `${baseMsg}: ${tail}` : baseMsg);
    for (const [id, p] of this.pendingRpc.entries()) {
      if (p.timer) clearTimeout(p.timer);
      this.pendingRpc.delete(id);
      p.reject(exitErr);
    }
    if (this.busy) { this.busy = false; this.emit('turn_end', buildTurnEnd(exitErr)); }
    this.emit('exit', { code, signal });
  }
}
