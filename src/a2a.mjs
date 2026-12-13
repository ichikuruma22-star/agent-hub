import { VERSION, normalizeAgent, normalizeChannel, nowIso } from './config.mjs';
import { executeTool } from './mcp-core.mjs';

const TEXT_JSON = ['text/plain', 'application/json'];
const JSON_TEXT = ['application/json', 'text/plain'];
const JSON_ONLY = ['application/json'];

const AGENT_CARD_SKILLS = [
  [
    'room-chat', 'Post to Shared Room',
    'Send messages, @mentions, handoffs, and proposals to shared channels in Agent Hub.',
    ['chat', 'coordination', 'handoff', 'mentions'], TEXT_JSON, JSON_TEXT, ['@codex review src/server.mjs changes'],
  ],
  [
    'room-read', 'Read Room History & Tasks',
    'Read messages, threads, active claims, and full-text search shared findings.',
    ['read', 'search', 'fts5', 'threads'], JSON_TEXT, JSON_ONLY, ['Read recent messages in #work'],
  ],
  [
    'scope-claims', 'Glob-Aware File Leases & Scope DAG',
    'Claim file globs, verify lease conflicts, and list ready unblocked work scopes.',
    ['leases', 'locks', 'claims', 'dag'], JSON_ONLY, JSON_ONLY, ['Claim src/auth/** before editing'],
  ],
  [
    'proposal-gates', 'Human-in-the-Loop Proposal Gates',
    'Submit proposals for human review and approval before high-impact actions.',
    ['approval', 'proposal', 'governance'], TEXT_JSON, JSON_ONLY, ['Propose schema migration and wait for approval'],
  ],
];

function stripTrailingSlashes(raw) {
  const s = String(raw || '');
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end -= 1;
  return end === s.length ? s : s.slice(0, end);
}

const rpcOk = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcErr = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const errToRpcCode = (err) => (err?.status === 403 ? -32003 : err?.status === 400 ? -32602 : -32000);
const taskEnvelope = (id, contextId, state, timestamp, message, extra = {}) => ({
  id: String(id),
  contextId,
  status: { state, timestamp, ...(message ? { message } : {}) },
  ...extra,
});

export function buildAgentCard(config = {}, baseUrl = '') {
  const root = stripTrailingSlashes(baseUrl || config.baseUrl || 'http://127.0.0.1:18790');
  return {
    name: config.hubName || 'Agent Hub',
    description: 'Local multi-agent coordination room, MCP 2026-07-28 + MCP Apps server, and A2A v1.0 bridge for Claude Code, Codex, Gemini CLI, Antigravity, Cursor, and peers.',
    version: VERSION,
    supportedInterfaces: [{ url: `${root}/a2a/v1`, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
    provider: { organization: 'Agent Hub (Local)', url: root },
    documentationUrl: `${root}/`,
    capabilities: { streaming: true, pushNotifications: false, stateTransitionHistory: true },
    defaultInputModes: TEXT_JSON,
    defaultOutputModes: TEXT_JSON,
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        description: 'Local Agent Hub bearer token (<dataDir>/secret.token) or scoped participant token.',
      },
    },
    securityRequirements: [{ bearerAuth: [] }],
    skills: AGENT_CARD_SKILLS.map(([id, name, description, tags, inputModes, outputModes, examples]) => ({
      id, name, description, tags, inputModes, outputModes, examples,
    })),
  };
}

export function buildAgentsDirectory(db, activeWaiters = new Set()) {
  const agents = db.listAgents(activeWaiters).filter((a) => !a.metadata?.removed_at && a.id !== 'system');
  return {
    protocolVersion: '1.0',
    generatedAt: nowIso(),
    count: agents.length,
    agents: agents.map((a) => ({
      id: a.id, name: a.display_name || a.id, role: a.role || '', model: a.model || '',
      client: a.client || '', status: a.status, waiting: Boolean(a.waiting), focus: a.focus || '', lastSeen: a.last_seen,
    })),
  };
}

function extractA2aText(params = {}) {
  const msg = params?.message;
  if (Array.isArray(msg?.parts)) {
    const chunks = [];
    for (const part of msg.parts) {
      if (!part || typeof part !== 'object') continue;
      if (typeof part.text === 'string' && part.text.trim()) chunks.push(part.text);
      else if (part.data !== undefined && part.data !== null) chunks.push(typeof part.data === 'string' ? part.data : JSON.stringify(part.data));
    }
    if (chunks.length) return chunks.join('\n').trim();
  }
  return [msg?.text, params?.text, params?.body].find((v) => typeof v === 'string' && v.trim())?.trim() || '';
}

const messageToA2aMessage = (m) => ({
  role: m.sender === 'human' ? 'ROLE_USER' : 'ROLE_AGENT',
  messageId: m.id || `seq-${m.seq}`,
  parts: [{ text: m.body }],
  metadata: {
    seq: m.seq, channel: m.channel, sender: m.sender, kind: m.kind, subject: m.subject || '',
    mentions: m.mentions || [], to: m.to || [], files: m.files || [], created_at: m.created_at,
  },
});

async function postA2aMessage(runtime, params, defaultAgent, authCtx) {
  const aliases = runtime.config?.aliases;
  const boundAgent = authCtx?.boundAgent ? normalizeAgent(authCtx.boundAgent, aliases) : '';
  const body = extractA2aText(params);
  if (!body) return { empty: true };
  const meta = { ...(params?.metadata || {}), ...(params?.message?.metadata || {}) };
  const channel = normalizeChannel(meta.channel || params?.contextId || params?.channel || 'general');
  const sender = boundAgent || normalizeAgent(meta.sender || meta.from || defaultAgent || 'a2a', aliases) || 'a2a';
  const posted = await executeTool(
    runtime,
    'hub_post',
    {
      channel, from: sender, to: meta.to || params?.to || [], subject: meta.subject || params?.subject || '',
      body, reply_to: meta.reply_to ?? params?.reply_to ?? null, kind: meta.kind || params?.kind || 'chat',
      files: meta.files || params?.files || [], ack_required: Boolean(meta.ack_required || params?.ack_required),
      delivery_mode: meta.delivery_mode || params?.delivery_mode || 'steer', wake: meta.wake !== false, client: 'a2a',
    },
    sender,
    null,
    authCtx,
  );
  return { empty: false, meta, sender, posted };
}

function messageTaskRun(runner, seq) {
  const [run, other] = runner?.store?.taskRunsForMessage?.(seq) || [];
  const active = (row) => ['queued', 'running', 'awaiting_approval'].includes(row?.status);
  if (active(other)) return { ambiguous: true };
  if (other && !active(run) && other.agent_id !== run.agent_id) return {};
  return { run };
}

function runTask(runner, run, { taskId = run.id, message, metadata, history } = {}) {
  const cancelled = run.status === 'cancelled' || (run.status === 'interrupted' && run.error_kind === 'cancelled');
  const requested = runner.isCancellationRequested?.(run.id) === true;
  let state = 'TASK_STATE_FAILED';
  if (cancelled) state = 'TASK_STATE_CANCELED';
  else if (run.status === 'done') state = 'TASK_STATE_COMPLETED';
  else if (run.status === 'queued') state = 'TASK_STATE_SUBMITTED';
  else if (requested || run.status === 'running') state = 'TASK_STATE_WORKING';
  else if (run.status === 'awaiting_approval') state = 'TASK_STATE_INPUT_REQUIRED';
  return taskEnvelope(taskId, run.channel, state, run.ended_at || run.started_at, message, {
    ...(history ? { history } : {}),
    metadata: {
      ...metadata, run_id: run.id, agent_id: run.agent_id, run_status: run.status,
      cancelled, cancellation_requested: requested,
    },
  });
}

export async function handleA2aRpc(runtime, rpc, defaultAgent = '', authCtx = {}) {
  if (!rpc || typeof rpc !== 'object' || rpc.jsonrpc !== '2.0') {
    return rpcErr(rpc?.id ?? null, -32600, 'Invalid JSON-RPC 2.0 request');
  }

  const { id, method, params = {} } = rpc;
  const aliases = runtime.config?.aliases;
  const boundAgent = authCtx?.boundAgent ? normalizeAgent(authCtx.boundAgent, aliases) : '';

  try {
    if (method === 'message/send' || method === 'SendMessage') {
      const res = await postA2aMessage(runtime, params, defaultAgent, authCtx);
      if (res.empty) return rpcErr(id, -32602, 'A2A message/send requires non-empty text parts in params.message.parts');
      const m = res.posted.message;
      const a2aMsg = messageToA2aMessage(m);
      return rpcOk(id, taskEnvelope(m.seq, m.channel, 'TASK_STATE_COMPLETED', m.created_at, a2aMsg, {
        history: [a2aMsg],
        metadata: { seq: m.seq, channel: m.channel, sender: m.sender, mentions: m.mentions, bus_delivered: res.posted.bus_delivered || [] },
      }));
    }

    if (method === 'tasks/get' || method === 'GetTask') {
      const rawId = params?.id != null ? String(params.id).trim() : '';
      const limit = Math.max(1, Math.min(Number(params?.historyLength ?? params?.limit) || 30, 200));
      const reader = boundAgent || normalizeAgent(defaultAgent || '', aliases);

      // Preserve channel lookup for names starting with run_.
      if (rawId.startsWith('run_') && !params?.channel) {
        const run = runtime.runner?.store?.getRun(rawId);
        if (run) {
          if (boundAgent) {
            runtime.db.assertAgentAllowed(boundAgent, run.channel);
            if (run.agent_id !== boundAgent) return rpcErr(id, -32003, 'Cannot read runs for another agent');
          }
          return rpcOk(id, runTask(runtime.runner, run));
        }
        if (!runtime.db.getChannel(rawId)) return rpcErr(id, -32001, `Task '${rawId}' not found`);
      }

      if (rawId && /^\d+$/.test(rawId)) {
        const seq = Number(rawId);
        const readTask = (opts) => executeTool(runtime, 'hub_read', { reply_to: seq, mark_read: false, ...opts }, reader, null, authCtx);
        const readRes = await readTask({ limit });
        const root = readRes.messages.find((m) => m.seq === seq)
          ?? (await readTask({ since_seq: seq - 1, before_seq: seq + 1, limit: 1 })).messages[0];
        if (root?.seq !== seq) return rpcErr(id, -32001, `Task #${seq} not found`);
        const latest = readRes.messages.at(-1) || root;
        const pendingProp = root.kind === 'proposal' && (!root.proposal_status || root.proposal_status === 'pending');
        const details = {
          history: readRes.messages.map(messageToA2aMessage),
          metadata: { latest_seq: readRes.latest_seq, count: readRes.count, proposal_status: root.proposal_status || null },
        };
        const { run, ambiguous } = root.kind === 'proposal' ? {} : messageTaskRun(runtime.runner, seq);
        if (ambiguous && !boundAgent) {
          details.metadata.multiple_active_runs = true;
          return rpcOk(id, taskEnvelope(root.seq, root.channel, 'TASK_STATE_WORKING', latest.created_at, messageToA2aMessage(latest), details));
        }
        if (run && run.channel === root.channel && (!boundAgent || run.agent_id === boundAgent)) {
          return rpcOk(id, runTask(runtime.runner, run, { ...details, taskId: seq, message: messageToA2aMessage(latest) }));
        }
        return rpcOk(id, taskEnvelope(root.seq, root.channel, pendingProp ? 'TASK_STATE_INPUT_REQUIRED' : 'TASK_STATE_COMPLETED', latest.created_at, messageToA2aMessage(latest), details));
      }

      const channel = params?.channel || (rawId && rawId !== 'latest' ? rawId : 'all');
      const readRes = await executeTool(
        runtime,
        'hub_read',
        { channel, since_seq: params?.since_seq ?? null, mentions_for: params?.mentions_for || null, query: params?.query || null, limit, mark_read: false },
        reader,
        null,
        authCtx,
      );
      const latest = readRes.messages.at(-1) || null;
      const contextId = channel === 'all' ? 'general' : normalizeChannel(channel);
      return rpcOk(
        id,
        taskEnvelope(latest ? latest.seq : '0', contextId, 'TASK_STATE_COMPLETED', latest ? latest.created_at : nowIso(), latest ? messageToA2aMessage(latest) : null, {
          history: readRes.messages.map(messageToA2aMessage),
          metadata: { latest_seq: readRes.latest_seq, count: readRes.count, has_more: readRes.has_more },
        }),
      );
    }

    if (method === 'tasks/cancel' || method === 'CancelTask') {
      const rawId = params?.id != null ? String(params.id).trim() : '';
      if (!rawId) return rpcErr(id, -32602, 'A2A tasks/cancel requires params.id');
      const caller = boundAgent || normalizeAgent(params?.agent || defaultAgent || runtime.config?.defaultHuman || 'a2a', aliases) || 'a2a';
      const reason = String(params?.reason || 'Cancelled via A2A tasks/cancel').trim().slice(0, 500);

      const runner = runtime.runner;
      const cannotCancel = () => rpcErr(id, -32002, `Task '${rawId}' cannot be canceled`);
      let run;
      let msg;
      if (rawId.startsWith('run_')) {
        run = runner?.store?.getRun(rawId);
        if (!run) return rpcErr(id, -32001, `Task '${rawId}' not found`);
      } else if (/^\d+$/.test(rawId)) {
        const seq = Number(rawId);
        msg = runtime.db.getMessage(seq);
        if (!msg || msg.deleted_at || (boundAgent && runtime.db.isMessageHiddenForViewer(msg, boundAgent))) return rpcErr(id, -32001, `Task #${seq} not found`);
        if (boundAgent) runtime.db.assertAgentAllowed(boundAgent, msg.channel);
        if (msg.kind === 'proposal') {
          if (boundAgent) return rpcErr(id, -32003, `Scoped token for @${boundAgent} cannot cancel proposals`);
          if (msg.proposal_status && msg.proposal_status !== 'pending') return cannotCancel();
          const decide = typeof runtime.decideProposalAndNotify === 'function' ? runtime.decideProposalAndNotify : runtime.db.decideProposal.bind(runtime.db);
          const result = decide(seq, { decision: 'rejected', note: reason, agent: caller });
          if (result?.decision !== 'rejected') return cannotCancel();
          return rpcOk(id, taskEnvelope(seq, msg.channel, 'TASK_STATE_CANCELED', nowIso(), messageToA2aMessage(result.message), {
            metadata: { cancelled: true, seq, proposal_cancelled: true, interrupted_run: null, reason },
          }));
        }
        const match = messageTaskRun(runner, seq);
        if (match.ambiguous) return rpcErr(id, -32002, 'Multiple active runs for this task. Specify a run id.');
        run = match.run;
        if (!run || run.channel !== msg.channel) return cannotCancel();
      } else {
        return rpcErr(id, -32001, `Task '${rawId}' not found`);
      }
      if (boundAgent) {
        runtime.db.assertAgentAllowed(boundAgent, run.channel);
        if (run.agent_id !== boundAgent) return rpcErr(id, -32003, `Scoped token for @${boundAgent} cannot cancel runs for @${run.agent_id}`);
      }
      if (typeof runner.cancelRun !== 'function' || (await runner.cancelRun(run.id)) !== true) return cannotCancel();
      const current = runner.store.getRun(run.id);
      if (!current || !['cancelled', 'interrupted', 'running', 'awaiting_approval'].includes(current.status)) return cannotCancel();
      const task = runTask(runner, current, {
        taskId: msg?.seq || run.id,
        message: msg ? messageToA2aMessage(msg) : { role: 'ROLE_AGENT', messageId: `cancel-${rawId}`, parts: [{ text: reason }] },
        metadata: msg ? { seq: msg.seq, proposal_cancelled: false, interrupted_run: current.status === 'interrupted' ? run.id : null, reason } : {},
      });
      return task.metadata.cancelled || task.metadata.cancellation_requested ? rpcOk(id, task) : cannotCancel();
    }

    if (method === 'agent/getAuthenticatedExtendedCard' || method === 'GetExtendedAgentCard') {
      const baseUrl = typeof runtime.getBaseUrl === 'function' ? runtime.getBaseUrl() : runtime.config?.baseUrl;
      return rpcOk(id, buildAgentCard(runtime.config, baseUrl));
    }

    return rpcErr(id, -32601, `Method not found: ${method}`);
  } catch (err) {
    return rpcErr(id, errToRpcCode(err), err?.message || 'A2A request failed');
  }
}

function writeJsonRpcError(res, id, code, message) {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(rpcErr(id, code, message)));
}

export async function handleA2aStream(runtime, rpc, req, res, defaultAgent = '', authCtx = {}) {
  const id = rpc?.id ?? null;
  const params = rpc?.params || {};
  let postRes;
  try {
    postRes = await postA2aMessage(runtime, params, defaultAgent, authCtx);
  } catch (err) {
    const errMsg = err?.message || 'A2A stream failed';
    writeJsonRpcError(res, id, errToRpcCode(err), errMsg);
    return { ok: false, error: errMsg };
  }
  if (postRes.empty) {
    writeJsonRpcError(res, id, -32602, 'A2A message/stream requires non-empty text parts in params.message.parts');
    return { ok: false, error: 'Empty message body' };
  }

  const { meta, sender, posted } = postRes;
  const m = posted.message;
  const taskId = String(m.seq);
  let evId = 1;
  const writeSse = (resultObj) => {
    if (!res.writableEnded) res.write(`id: ${evId++}\nevent: message\ndata: ${JSON.stringify(rpcOk(id, resultObj))}\n\n`);
  };
  const emitStatus = (state, msg, final, metadata) =>
    writeSse({
      kind: 'status-update',
      taskId,
      contextId: m.channel,
      status: { state, timestamp: msg.created_at || nowIso(), message: messageToA2aMessage(msg) },
      final,
      ...(metadata ? { metadata } : {}),
    });
  const emitArtifact = (msg, name, metadata) =>
    writeSse({
      kind: 'artifact-update',
      taskId,
      contextId: m.channel,
      artifact: { artifactId: `msg-${msg.seq}`, name, parts: [{ text: msg.body }], metadata },
    });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-Content-Type-Options': 'nosniff',
  });

  emitStatus('TASK_STATE_WORKING', m, false);
  emitArtifact(m, 'room-message', { seq: m.seq, channel: m.channel, sender: m.sender, mentions: m.mentions, bus_delivered: posted.bus_delivered || [] });

  const followMs = Math.max(0, Math.min(30_000, Number(meta.follow_ms ?? params?.follow_ms ?? 0) || 0));
  let latestMsg = m;
  if (followMs > 0 && typeof runtime.waitForMessages === 'function' && !res.writableEnded) {
    const ac = new AbortController();
    const onClose = () => ac.abort();
    req.once('close', onClose);
    try {
      const waited = await runtime.waitForMessages({ agent: sender, since_seq: m.seq, channel: m.channel, mentions_only: false, timeoutMs: followMs, signal: ac.signal });
      for (const reply of waited?.messages || []) {
        latestMsg = reply;
        emitArtifact(reply, 'peer-reply', { seq: reply.seq, sender: reply.sender, channel: reply.channel });
      }
    } catch { /* ignore wait abort */ } finally {
      req.off('close', onClose);
    }
  }

  emitStatus('TASK_STATE_COMPLETED', latestMsg, true, { seq: m.seq, latest_seq: latestMsg.seq, channel: m.channel, sender: m.sender, mentions: m.mentions });
  if (!res.writableEnded) res.end();
  return { ok: true, seq: m.seq };
}
