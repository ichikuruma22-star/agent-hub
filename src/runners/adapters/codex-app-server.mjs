// Codex app-server adapter: one long-lived `codex app-server --stdio` JSON-RPC v2 session.
import { estimateTurnCost, resolveContextWindow } from '../presets.mjs';
import { isInsideDir } from '../workspace.mjs';
import { StdioSession, codexMcpFlags, emitToolResult, emitUsageEvent, normalizePlanItems, toolDuration } from './shared.mjs';
import { summarizeToolInput } from './summaries.mjs';

export function codexApprovalPolicy(approvalMode) {
  return approvalMode === 'read-only' ? 'never' : approvalMode === 'auto-edits' ? 'on-request' : 'untrusted';
}

export function codexSandboxMode(approvalMode) {
  return approvalMode === 'read-only' || approvalMode === 'plan' ? 'read-only' : 'workspace-write';
}

export function codexSandboxPolicy(approvalMode, cwd, addDirs = [], readOnlyDirs = []) {
  if (approvalMode === 'read-only' || approvalMode === 'plan') return { type: 'readOnly', networkAccess: false };
  const ro = (readOnlyDirs || []).filter(Boolean);
  const writableRoots = [...new Set([cwd, ...(addDirs || [])].filter(Boolean))].filter((r) => !ro.some((d) => isInsideDir(r, d)));
  return writableRoots.length ? { type: 'workspaceWrite', writableRoots, networkAccess: false } : { type: 'readOnly', networkAccess: false };
}

export function buildCodexAppServerArgs(config, { disableMcp = [], hubMcp = null } = {}) {
  return [
    'app-server', '--stdio',
    ...(config.effort ? ['-c', `model_reasoning_effort="${config.effort}"`] : []),
    ...codexMcpFlags({ disableMcp, hubMcp }),
    '-c', `sandbox_mode="${codexSandboxMode(config.approvalMode)}"`,
    '-c', 'sandbox_workspace_write.network_access=false',
  ];
}

export class CodexAppServerSession extends StdioSession {
  constructor(opts) {
    super(opts, ['model', 'effort', 'approvalMode', 'planMode']);
    this.codexMcp = opts.codexMcp || {};
    this.readOnlyDirs = opts.readOnlyDirs || [];
    this.initialized = false;
    this.threadReady = false;
    this.activeTurnId = null;
    this.streamedItems = new Set();
    this.streamedOutputItems = new Set();
    this.itemFiles = new Map();
    this.lastTurnDiff = '';
    this.lastUsage = null;
    this.lastStepUsage = null;
    this.reportedContext = opts.resumeContext || null;
    this.earlyNotifications = null;
    this.turnReady = false;
    this.initInfo = null;
    this.lastError = '';
  }

  #request(method, params, timeoutMs = 30000) {
    return this.rpcRequest(method, params, { timeoutMs, jsonrpc: false, label: 'codex app-server' });
  }

  get modelContextWindow() {
    const report = this.reportedContext;
    return report && report.sessionId === this.sessionId && report.model === this.activeModel ? report.contextWindow : 0;
  }

  #buildTurnEnd(ok, error) {
    const model = this.activeModel || this.config.model || '';
    return {
      ok, resultText: this.turnText, costUsd: estimateTurnCost(model, this.lastUsage, { provider: 'codex' }),
      usage: this.lastUsage, lastStepUsage: this.lastStepUsage,
      ...resolveContextWindow(model, { provider: 'codex' }, this.modelContextWindow),
      model, sessionId: this.sessionId, diff: this.lastTurnDiff, error, denials: [],
    };
  }

  start() {
    if (this.alive) return;
    this.initialized = false;
    this.threadReady = false;
    this.spawnChild([...this.command.prefixArgs, ...buildCodexAppServerArgs(this.config, this.codexMcp)], {
      onLine: (line) => this.parseJsonLine(line, (msg) => this.#onMessage(msg)),
      onExit: (code, signal, errMsg) =>
        this.handleExit(code, signal, errMsg, {
          label: 'codex app-server',
          onCleanup: () => { this.initialized = false; this.threadReady = false; this.activeTurnId = null; },
          buildTurnEnd: (exitErr) => this.#buildTurnEnd(false, exitErr.message),
        }),
    });
  }

  async sendTurn(text, turnOpts = {}) {
    if (!this.alive) this.start();
    this.busy = true;
    this.resetTurnState();
    this.activeTurnId = null;
    this.streamedItems.clear();
    this.streamedOutputItems.clear();
    this.itemFiles.clear();
    this.lastTurnDiff = '';
    this.lastUsage = null;
    this.lastStepUsage = null;
    this.compactionItems = new Set();
    this.legacyCompacted = false;
    this.earlyNotifications = null;
    this.turnReady = false;
    this.lastError = '';

    const overrides = turnOpts?.overrides && typeof turnOpts.overrides === 'object' ? turnOpts.overrides : {};
    const effectiveMode = overrides.planMode === true ? 'plan' : overrides.approvalMode || this.config.approvalMode;
    const effectiveModel = overrides.model !== undefined ? overrides.model : this.config.model;
    const effectiveEffort = overrides.effort !== undefined ? overrides.effort : this.config.effort;
    const effectiveCwd = overrides.worktreeCwd || overrides.cwd || this.cwd;
    if (effectiveModel) this.activeModel = effectiveModel;

    try {
      await this.#ensureThread();
      const serviceTier = this.config.speed === 'fast' ? 'priority' : this.config.speed === 'ultrafast' ? 'ultrafast' : null;
      const input = [{ type: 'text', text }];
      for (const img of Array.isArray(turnOpts?.images) ? turnOpts.images : []) {
        if (img?.path) input.push({ type: 'localImage', path: img.path });
        else if (img?.base64 && img?.mime) input.push({ type: 'image', url: `data:${img.mime};base64,${img.base64}` });
      }
      // RPC replies and notifications can arrive in the same read. Wait for
      // the authoritative turn id before accepting early usage or completion.
      this.earlyNotifications = [];
      const turnRes = await this.#request('turn/start', {
        threadId: this.sessionId, input, cwd: effectiveCwd, model: effectiveModel || null, effort: effectiveEffort || null,
        ...(serviceTier ? { serviceTier } : {}),
        approvalPolicy: codexApprovalPolicy(effectiveMode),
        sandboxPolicy: codexSandboxPolicy(effectiveMode, effectiveCwd, this.config.addDirs, this.readOnlyDirs),
      });
      if (!this.busy) return;
      if (turnRes?.turn?.id) this.activeTurnId = turnRes.turn.id;
      const turnResModel = turnRes?.turn?.model || turnRes?.model || turnRes?.thread?.model || '';
      if (turnResModel) this.activeModel = turnResModel;
      const early = this.earlyNotifications;
      this.earlyNotifications = null;
      this.turnReady = true;
      for (const [method, params] of early) this.#onNotification(method, params);
      if (turnRes?.turn?.status && turnRes.turn.status !== 'inProgress') this.#finishTurn(turnRes.turn);
    } catch (err) {
      this.earlyNotifications = null;
      if (this.busy) { this.busy = false; this.emit('turn_end', this.#buildTurnEnd(false, err.message || 'codex app-server turn failed')); }
    }
  }

  async #ensureThread() {
    if (this.initialized && this.threadReady && this.sessionId) return;
    await this.runOnce(async () => {
      if (!this.initialized) {
        this.initInfo = await this.#request('initialize', { clientInfo: { name: 'agent-hub', title: 'Agent Hub', version: '1.0.0' }, capabilities: { experimentalApi: false } });
        this.writeJson({ method: 'initialized' });
        this.initialized = true;
      }
      if (!this.threadReady) {
        const approvalPolicy = codexApprovalPolicy(this.config.approvalMode);
        const baseParams = { cwd: this.cwd, model: this.config.model || null, approvalPolicy, sandbox: codexSandboxMode(this.config.approvalMode) };
        let res = null;
        if (this.sessionId) {
          try { res = await this.#request('thread/resume', { threadId: this.sessionId, ...baseParams }); } catch { this.sessionId = null; }
        }
        if (!res) res = await this.#request('thread/start', { ...baseParams, developerInstructions: this.systemPrompt || null });
        this.sessionId = res?.thread?.id || this.sessionId;
        const discoveredModel = res?.model || res?.thread?.model || '';
        if (discoveredModel) this.activeModel = discoveredModel;
        const model = this.activeModel || this.config.model || '';
        this.threadReady = true;
        this.emit('session', {
          sessionId: this.sessionId, model, reportedContext: this.reportedContext,
          inventory: {
            version: this.initInfo?.userAgent || res?.thread?.cliVersion || '', model, cwd: res?.cwd || this.cwd,
            permissionMode: typeof res?.approvalPolicy === 'string' ? res.approvalPolicy : approvalPolicy,
            transport: 'codex-app-server', at: new Date().toISOString(),
          },
        });
      }
    });
  }

  respondPermission(requestId, decision) {
    const key = String(requestId);
    const rec = this.pendingPermissions.get(key);
    if (!rec) return false;
    this.pendingPermissions.delete(key);
    let result;
    if (rec.kind === 'command' || rec.kind === 'file_change') {
      result = { decision: decision.behavior === 'allow' ? (decision.always ? 'acceptForSession' : 'accept') : decision.interrupt ? 'cancel' : 'decline' };
    } else if (rec.kind === 'permissions') {
      result = { permissions: decision.behavior === 'allow' ? rec.params?.permissions || {} : {}, scope: decision.always ? 'session' : 'turn' };
    } else if (rec.kind === 'user_input') {
      const given = decision.behavior === 'allow' ? decision.updatedInput?.answers ?? decision.updatedInput ?? {} : {};
      result = { answers: Object.fromEntries(Object.entries(given).map(([id, a]) => [id, { answers: [a?.answers ?? a ?? ''].flat().map(String).filter(Boolean) }])) };
    } else {
      result = { decision: decision.behavior === 'allow' ? 'accept' : 'decline' };
    }
    this.writeJson({ id: rec.id, result });
    return true;
  }

  interrupt() {
    if (!this.alive) return false;
    this.denyAllPending({ behavior: 'deny', message: 'Interrupted by the human.', interrupt: true });
    if (this.sessionId && this.activeTurnId) this.#request('turn/interrupt', { threadId: this.sessionId, turnId: this.activeTurnId }, 5000).catch(() => {});
    return true;
  }

  #onMessage(msg) {
    if (this.resolveRpcResponse(msg)) return;
    if (msg.id !== undefined && msg.method) return this.#onServerRequest(msg);
    if (msg.method) this.#onNotification(msg.method, msg.params || {});
  }

  #askPermission(msg, kind, toolName, input, { summary, reason = '', suggestions = [], toolUseId = null } = {}) {
    const key = String(msg.id);
    this.pendingPermissions.set(key, { id: msg.id, kind, params: msg.params || {} });
    this.emit('permission', { requestId: key, toolName, input, summary: summary ?? summarizeToolInput(toolName, input), reason, suggestions, toolUseId });
  }

  #onServerRequest(msg) {
    const p = msg.params || {};
    switch (msg.method) {
      case 'item/commandExecution/requestApproval':
      case 'execCommandApproval': {
        const command = Array.isArray(p.command) ? p.command.join(' ') : String(p.command || '');
        const input = { command, cwd: p.cwd || this.cwd, ...(p.commandActions ? { commandActions: p.commandActions } : {}) };
        return this.#askPermission(msg, 'command', 'exec_command', input, { reason: p.reason || '', suggestions: [{ type: 'acceptForSession' }], toolUseId: p.itemId || p.callId || null });
      }
      case 'item/fileChange/requestApproval':
      case 'applyPatchApproval': {
        const changes = this.itemFiles.get(p.itemId) || p.fileChanges || [];
        const paths = Array.isArray(changes) ? changes.map((c) => c.path).filter(Boolean) : Object.keys(changes || {});
        return this.#askPermission(msg, 'file_change', 'file_change', { grantRoot: p.grantRoot || '', itemId: p.itemId || '', paths }, { reason: p.reason || '', suggestions: [{ type: 'acceptForSession' }], toolUseId: p.itemId || null });
      }
      case 'item/permissions/requestApproval':
        return this.#askPermission(msg, 'permissions', 'permissions', p.permissions || {}, { summary: p.reason || 'Additional sandbox permissions', reason: p.reason || '', suggestions: [{ type: 'session' }], toolUseId: p.itemId || null });
      case 'item/tool/requestUserInput':
        return this.#askPermission(msg, 'user_input', 'AskUserQuestion', { questions: Array.isArray(p.questions) ? p.questions : [] }, { toolUseId: p.itemId || null });
      default:
        this.writeJson({ id: msg.id, error: { code: -32601, message: `Agent Hub does not handle '${msg.method}'` } });
    }
  }

  #onNotification(method, params) {
    if (method === 'thread/started') return; // The thread/start RPC identifies our thread.
    if ((params.threadId && params.threadId !== this.sessionId) || (params.thread?.id && params.thread.id !== this.sessionId)) return;
    if (!['warning', 'configWarning', 'error'].includes(method)) {
      if (!this.busy || !this.threadReady) return;
      if (this.earlyNotifications) {
        this.earlyNotifications.push([method, params]);
        return;
      }
      if (!this.turnReady) return;
    }
    if (method === 'turn/started' && !this.activeTurnId) this.activeTurnId = params.turn?.id || params.turnId;
    if ((params.turnId && params.turnId !== this.activeTurnId) || (params.turn?.id && params.turn.id !== this.activeTurnId)) return;
    switch (method) {
      case 'model/rerouted':
      case 'turn/started': {
        this.#setModel(params.toModel || params.turn?.model || params.model || params.thread?.model);
        return;
      }
      case 'thread/compacted':
        return this.#compacted();
      case 'item/agentMessage/delta':
        if (params.itemId) this.streamedItems.add(params.itemId);
        if (params.delta) this.emitText(params.delta, params.itemId || null);
        return;
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta':
      case 'item/reasoning/delta': {
        const delta = String(params.delta ?? params.text ?? '');
        if (delta) { this.turnThinking += delta; this.emit('thinking_delta', { delta }); }
        return;
      }
      case 'turn/plan/updated':
      case 'item/plan/updated': {
        const items = normalizePlanItems(params.plan ?? params.steps ?? params.items);
        if (items.length) this.emit('plan', { items });
        return;
      }
      case 'item/commandExecution/outputDelta': {
        const text = String(params.delta || '');
        if (text) {
          if (params.itemId) this.streamedOutputItems.add(params.itemId);
          this.emit('output', { id: params.itemId || '', tool: 'exec_command', stream: 'stdout', text });
        }
        return;
      }
      case 'item/started': {
        const item = params.item || {};
        if (item.id) this.toolStartedAt.set(item.id, Date.now());
        const emitTool = (name, input) => { this.lastEmittedTool = true; this.emit('tool', { id: item.id, name, input, summary: summarizeToolInput(name, input) }); };
        if (item.type === 'commandExecution') emitTool('exec_command', { command: item.command, cwd: item.cwd });
        else if (item.type === 'fileChange') {
          if (Array.isArray(item.changes)) this.itemFiles.set(item.id, item.changes);
          emitTool('file_change', { paths: (item.changes || []).map((c) => c.path).filter(Boolean) });
        } else if (item.type === 'mcpToolCall') emitTool(item.server ? `mcp__${item.server}__${item.tool}` : String(item.tool || 'mcp'), item.arguments || {});
        else if (item.type === 'webSearch') emitTool('WebSearch', { query: item.query || '' });
        return;
      }
      case 'item/completed': {
        const item = params.item || {};
        if (item.type === 'contextCompaction') return this.#compacted(item.id || 'compaction');
        const durationMs = toolDuration(this.toolStartedAt, item.id);
        if (item.type === 'agentMessage') {
          if (!this.streamedItems.has(item.id) && item.text) this.emitText(item.text, item.id || null);
        } else if (item.type === 'reasoning') {
          const text = Array.isArray(item.summary) ? item.summary.map((s) => (typeof s === 'string' ? s : s?.text || '')).join('\n') : String(item.summary || item.text || this.turnThinking || '');
          if (text.trim()) this.emit('thinking', { text: text.trim() });
        } else if (item.type === 'commandExecution') {
          const hasExitCode = typeof item.exitCode === 'number' && Number.isFinite(item.exitCode);
          const ok = hasExitCode ? item.exitCode === 0 : item.status === 'completed';
          const outText = String(item.aggregatedOutput || '');
          if (outText && !this.streamedOutputItems.has(item.id)) this.emit('output', { id: item.id || '', tool: 'exec_command', stream: ok ? 'stdout' : 'stderr', text: outText });
          emitToolResult(this, { id: item.id, ok, text: outText, durationMs, extra: { exitCode: hasExitCode ? item.exitCode : null } });
        } else if (item.type === 'fileChange') {
          if (Array.isArray(item.changes)) this.itemFiles.set(item.id, item.changes);
          const paths = (item.changes || []).map((c) => c.path).filter(Boolean);
          emitToolResult(this, { id: item.id, ok: item.status === 'completed', summary: paths.join(', '), text: paths.join('\n'), durationMs, extra: paths.length ? { fileEdit: { path: paths[0], paths } } : null });
        } else if (item.type === 'mcpToolCall') {
          const resText = String(item.error?.message || '') || (typeof item.result === 'string' ? item.result : item.result ? JSON.stringify(item.result) : '');
          emitToolResult(this, { id: item.id, ok: !item.error && item.status === 'completed', text: resText, durationMs });
        } else if (item.type === 'webSearch') {
          this.emit('tool_result', { id: item.id, ok: item.status === 'completed', summary: String(item.query || '').slice(0, 300), durationMs });
        }
        return;
      }
      case 'turn/diff/updated':
        this.lastTurnDiff = String(params.diff || '');
        if (this.lastTurnDiff) this.emit('diff', { diff: this.lastTurnDiff, source: 'codex-app-server' });
        return;
      case 'thread/tokenUsage/updated': {
        const usageModel = params.turn?.model || params.model || params.thread?.model || params.tokenUsage?.model || '';
        this.#setModel(usageModel);
        // tokenUsage.total is cumulative for the thread. It isn't the last input.
        const last = params.tokenUsage?.last;
        const input = last?.inputTokens ?? last?.input_tokens;
        if (Number.isSafeInteger(input) && input >= 0) this.lastUsage = this.lastStepUsage = last;
        const ctxWin = params.tokenUsage?.modelContextWindow ?? params.modelContextWindow;
        if (Number.isSafeInteger(ctxWin) && ctxWin > 0 && ctxWin !== this.modelContextWindow) {
          this.reportedContext = { sessionId: this.sessionId, model: this.activeModel, contextWindow: ctxWin };
          this.emit('session', { sessionId: this.sessionId, model: this.activeModel, reportedContext: this.reportedContext });
        }
        emitUsageEvent(this, { model: this.activeModel || this.config.model || '', usage: this.lastStepUsage, pricingOpts: { provider: 'codex' }, contextWindow: this.modelContextWindow, includeReasoning: true });
        return;
      }
      case 'turn/completed':
        return this.#finishTurn(params.turn || {});
      case 'warning':
      case 'configWarning':
      case 'error': {
        const text = String(params.message || params.error?.message || JSON.stringify(params)).slice(0, 1000);
        if (method === 'error' && text) this.lastError = text;
        this.emit('log', { stream: method === 'error' ? 'stderr' : 'warning', text });
        return;
      }
      default:
        return;
    }
  }

  #setModel(model) {
    if (!model || model === this.activeModel) return;
    this.activeModel = model;
    this.lastStepUsage = null;
  }

  #compacted(itemId = '') {
    // Older servers emit thread/compacted for the same completed item.
    if (itemId) {
      if (this.compactionItems.has(itemId)) return;
      this.compactionItems.add(itemId);
      if (this.legacyCompacted && this.compactionItems.size === 1) return;
    } else {
      if (this.legacyCompacted || this.compactionItems.size) return;
      this.legacyCompacted = true;
    }
    this.lastStepUsage = null;
    this.emit('context_compacted', { automatic: true });
  }

  #finishTurn(turn) {
    if (!this.busy) return;
    this.busy = false;
    this.activeTurnId = null;
    this.#setModel(turn?.model);
    const status = turn.status || 'completed';
    const ok = status === 'completed';
    const details = [];
    const addDetail = (val) => { const s = String(val || '').slice(0, 240); if (s && !details.some((d) => d.includes(s))) details.push(s); };
    if (turn.error?.message) details.push(String(turn.error.message));
    if (turn.error?.codexErrorInfo) addDetail(typeof turn.error.codexErrorInfo === 'string' ? turn.error.codexErrorInfo : JSON.stringify(turn.error.codexErrorInfo));
    if (turn.error?.additionalDetails) addDetail(turn.error.additionalDetails);
    if (!details.length && this.lastError) details.push(this.lastError);
    this.emit('turn_end', this.#buildTurnEnd(ok, ok ? null : details.join(' — ') || (status === 'interrupted' ? 'Interrupted by the human.' : `turn ${status}`)));
  }
}
