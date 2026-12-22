// Managed agents UI: live run cards (streaming text, tool activity, inline approvals), the Agents
// setup dialog (per-agent model / effort / speed / context / approval mode), and memory notes.
import { contextReading } from './context-usage.js';
import { api, showToast } from './api.js';
import { iconSvg } from './icons.js';
import { escHtml as esc, renderMarkdown } from './markdown.js';
import { agentHueClass, APPROVAL_LABELS, approvalDeadline, avatar, CHAT_ONLY_TIP, formatRelativeTime, HUB_TOOLS_TIP, memoryAuthor, PROVIDER_NAMES, renderRoomStage, renderStructuredToolCards, rosterStatusLabel } from './views.js';
import { bindRecentFolders, refreshRecentFolders, rememberWorkingFolder } from './recent-folders.js';

const $ = (id) => document.getElementById(id);
const onEl = (id, ev, fn, opts) => $(id)?.addEventListener(ev, fn, opts);
const show = (id, vis) => $(id)?.classList.toggle('hidden', !vis);
const val = (id) => $(id)?.value ?? '';
const trimVal = (id) => val(id).trim();
const setVal = (id, v) => { const el = $(id); if (el) el.value = v; };
const setChk = (id, v) => { const el = $(id); if (el) el.checked = Boolean(v); };
const setVals = (pairs) => pairs.forEach(([id, v]) => setVal(id, v));
const setChks = (pairs) => pairs.forEach(([id, v]) => setChk(id, v));
const setVis = (pairs) => pairs.forEach(([id, v]) => show(id, v));
const bindEvents = (list) => list.forEach(([id, ev, fn, opts]) => onEl(id, ev, fn, opts));
const cleanHandle = (s) => String(s || '').trim().toLowerCase().replace(/^@/, '');
const splitList = (s, re = /,/, strip = null) =>
  String(s || '').split(re).map((x) => (strip ? x.trim().replace(strip, '') : x.trim())).filter(Boolean);
const agentUrl = (id, tail = '') => `/api/runner/agents/${encodeURIComponent(id)}${tail}`;
const jsonApi = (url, method, body) =>
  api(url, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const btnHtml = (cls, attrs, content) => `<button type="button" class="${cls}" ${attrs}>${content}</button>`;
const optHtml = (v, label = '', sel = false) => `<option value="${esc(v)}"${sel ? ' selected' : ''}>${esc(label)}</option>`;
const pill = (text, cls = '') => `<span class="tag-pill${cls ? ` ${cls}` : ''}">${esc(text)}</span>`;
const metaSpan = (text, cls = '') => `<span class="mono-meta${cls ? ` ${cls}` : ''}">${esc(text)}</span>`;
const detailsHtml = (cls, attrs, open, summary, body) =>
  `<details class="${cls}"${attrs ? ` ${attrs}` : ''}${open ? ' open' : ''}><summary>${summary}</summary>${body}</details>`;

const DISMISSED_KEY = 'ahub_recovery_dismissed';
const OPTION_LABELS = {
  '': "Tool's default", standard: 'Standard', fast: 'Fast', ultrafast: 'Ultrafast',
  default: "Model's default", '1m': 'Extended (1M tokens)', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra',
};
const ERROR_KIND_LABEL = {
  quota: 'Quota exhausted', rate_limit: 'Rate limited', auth: 'Login / auth error',
  model_unavailable: 'Model unavailable', timeout: 'Timed out', process_crash: 'Process exited', unknown: 'Run failed',
};
const STRUCTURAL_EVENTS = new Set([
  'run_started', 'run_finished', 'runners_updated', 'approval_requested', 'approval_resolved', 'runner_budget_exceeded',
]);
const LEGACY_PRESET_ALIASES = { moonshot: 'kimi', zhipu: 'glm' };
const PRESET_GROUPS = [
  ['frontier', 'Global'], ['china', 'China'],
  ['router', 'Routers'], ['local', 'Local'], ['other', 'Other'],
];
const TRANSPORT_OPTS = {
  codex: [['', 'App-server (interactive approvals)'], ['exec', 'Legacy exec (per-turn)']],
  antigravity: [['', 'Auto (ACP for Ask, per-turn otherwise)'], ['acp', 'ACP (interactive approvals)'], ['per-turn', 'Per-turn stream-json']],
};
const ADV_KEYS = ['channels', 'baseUrl', 'apiKeyEnv', 'autocompact', 'dailyBudgetUsd', 'transport', 'worktree', 'readOnlyDirs', 'inheritUserMcp', 'noChannels'];

const rs = {
  enabled: false, paused: false, info: null, liveModels: new Map(), modelLoadSeq: 0,
  agents: [], live: new Map(), failedRuns: new Map(), approvals: new Map(), queues: new Map(),
  editingId: null, dirty: new Set(), dirtyThinking: new Set(), frame: 0, ctx: null,
  recovery: [], openSteps: new Set(), openThinking: new Set(), openOutput: new Set(),
  eventVersion: 0, structuralVersion: 0, loadedStream: null, tick: 0, cards: new Map(), cardObserver: null,
};
let probeVersion = 0;
let handleTimer = 0;
const indicatorMarkup = new WeakMap();
const cardMeta = new WeakMap();
const parkedCards = new Map(); // run cards out of view, kept for what is typed and picked in them

const notifyRunnerChange = () => rs.ctx?.onRunnerStateChanged?.();
/** Teammates can watch runs. The hub lets only the owner answer, stop or retry them. */
const isTeammate = () => document.documentElement.dataset.actorRole === 'teammate';
const findAgent = (id) => rs.agents.find((a) => a.config.id === id) || null;
const provider = (id) => rs.info?.providers.find((p) => p.id === id) || null;
const defaultHuman = () => rs.ctx.state.publicConfig.defaultHuman;
const knownAgents = () => rs.ctx.state.agents.map((a) => a.id);
const sortedApprovals = () => [...rs.approvals.values()].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));

function upsertAgent(saved) {
  const idx = rs.agents.findIndex((a) => a.config.id === saved.config.id);
  if (idx >= 0) rs.agents[idx] = saved;
  else rs.agents.push(saved);
}
function clearFailedFor(agent, channel) {
  for (const [fid, f] of rs.failedRuns) if (f.agent === agent && f.channel === channel) rs.failedRuns.delete(fid);
}
function loadDismissed() {
  try { return new Set(JSON.parse(localStorage.getItem(DISMISSED_KEY) || '[]')); } catch { return new Set(); }
}
function saveDismissed(set) {
  try { localStorage.setItem(DISMISSED_KEY, JSON.stringify([...set].slice(-200))); } catch { /* viewer only */ }
}
function fmtElapsed(startIso) {
  const sec = Math.max(0, Math.floor((Date.now() - Date.parse(startIso)) / 1000));
  return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s`;
}
async function runBtnAction(btn, fn) {
  btn.disabled = true;
  try { return await fn(); } catch (err) {
    showToast(err.message, 'error');
    if (btn.isConnected) btn.disabled = false;
    return false;
  }
}
function refreshAgentsViews() {
  updateAgentsBadge();
  rs.ctx?.renderRoster?.();
  if ($('agentsDialog')?.open) renderManagedList();
  notifyRunnerChange();
}
async function mutateQueue(agentId, req, fallback) {
  const res = await req;
  if (Array.isArray(res?.queue)) rs.queues.set(agentId, res.queue);
  else if (fallback) rs.queues.set(agentId, fallback(rs.queues.get(agentId) || []));
  notifyRunnerChange();
  return res;
}

// ---------------- Exported runner state & API actions ----------------

export function managedAgentStates() {
  const runs = new Map([...rs.live.values()].map((r) => [r.agent, r]));
  return Object.assign(Object.create(null), Object.fromEntries(rs.agents.map((a) => [a.config.id, { ...a, run: runs.get(a.config.id) }])));
}

export function runnerSnapshot() {
  const live = [...rs.live.values()];
  return {
    enabled: rs.enabled, loaded: Boolean(rs.loadedStream), paused: rs.paused, info: rs.info, agents: rs.agents,
    live, liveRuns: live, failedRuns: [...rs.failedRuns.values()], approvals: [...rs.approvals.values()],
    queues: Object.assign(Object.create(null), Object.fromEntries(rs.queues)), recovery: rs.recovery,
  };
}
export async function retryFailedRun(runId, { model = '', effort = '', persistModel = true, confirm = false } = {}) {
  const res = await jsonApi(`/api/runner/runs/${encodeURIComponent(runId)}/retry`, 'POST', {
    confirm: Boolean(confirm), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(persistModel ? { persistModel: true } : {}),
  });
  dismissFailedRun(runId);
  return res;
}
export function dismissFailedRun(runId) { rs.failedRuns.delete(runId); renderLiveRuns(); notifyRunnerChange(); }
export async function fetchAgentQueue(agentId) {
  if (!agentId) return [];
  try {
    const res = await api(agentUrl(agentId, '/queue'));
    const list = Array.isArray(res?.queue) ? res.queue : [];
    rs.queues.set(agentId, list);
    notifyRunnerChange();
    return list;
  } catch { return rs.queues.get(agentId) || []; }
}
export const updateQueuedTurn = (agentId, itemId, patch) =>
  mutateQueue(agentId, jsonApi(agentUrl(agentId, `/queue/${encodeURIComponent(itemId)}`), 'PATCH', patch));
export const reorderAgentQueue = (agentId, orderedIds) =>
  mutateQueue(agentId, jsonApi(agentUrl(agentId, '/queue/reorder'), 'POST', { order: orderedIds, ids: orderedIds }));
export const removeQueuedTurn = (agentId, itemId) =>
  mutateQueue(agentId, jsonApi(agentUrl(agentId, `/queue/${encodeURIComponent(itemId)}`), 'DELETE'), (l) => l.filter((q) => String(q.id) !== String(itemId)));
export const setChannelOverrides = (agentId, channel, overrides) =>
  jsonApi(agentUrl(agentId, `/overrides${channel ? `?channel=${encodeURIComponent(channel)}` : ''}`), 'PUT', { channel, ...overrides });
// Cache only the current composer destination. Identity checks also discard
// delayed replies from a previous workspace, channel or SSE connection.
let contextCache = null;

async function fetchContexts(channel, workspace) {
  const query = new URLSearchParams({ channel, workspace_id: workspace });
  const data = await api(`/api/runner/context?${query}`, { cache: 'no-store' });
  if (data.channel !== channel || data.workspace_id !== workspace) return new Map();
  return new Map((data.contexts || []).map(row => [row.agent_id, row]));
}

function invalidateContexts(id) {
  if (!contextCache) return;
  contextCache.dirty = true;
  if (id) contextCache.rows.delete(id);
}

export function savedContext(id, channel, workspace) {
  const stream = rs.ctx?.state.es;
  if (!id || !channel || !stream || stream !== rs.loadedStream) return null;
  const old = contextCache;
  const same = old && old.channel === channel && old.workspace === workspace && old.stream === stream;
  if (!same || old.dirty) {
    const entry = { channel, workspace, stream, rows: same ? old.rows : new Map() };
    contextCache = entry;
    fetchContexts(channel, workspace).then(rows => {
      if (entry !== contextCache || entry.dirty || stream !== rs.ctx.state.es) return;
      entry.rows = rows;
      notifyRunnerChange();
    }).catch(err => {
      if (entry !== contextCache || entry.dirty) return;
      entry.rows.clear();
      notifyRunnerChange();
      if (!err.status || err.status >= 500) setTimeout(() => {
        if (entry !== contextCache || stream !== rs.ctx.state.es) return;
        entry.dirty = true;
        notifyRunnerChange();
      }, 5000);
    });
  }
  return contextCache.rows.get(id);
}

export async function compactAgentSession(id, channel, revision) {
  if (!revision) throw new Error('No matching session to restart. Reopen the context meter.');
  try {
    const result = await jsonApi(agentUrl(id, '/compact'), 'POST', { channel, expected_revision: revision });
    invalidateContexts(id);
    return result;
  } catch (err) {
    // A failed note write leaves the old session intact. Revalidate in place
    // so a transient empty cache cannot overwrite the error with a stale warning.
    invalidateContexts();
    throw err;
  } finally {
    notifyRunnerChange();
  }
}

export function getNextBlockedTarget(afterApprovalId = null) {
  const pending = sortedApprovals();
  if (pending.length) {
    const cur = afterApprovalId ? pending.findIndex((a) => a.id === afterApprovalId) : -1;
    const t = pending[cur >= 0 ? (cur + 1) % pending.length : 0];
    return { kind: 'approval', id: t.id, agentId: t.agent_id, channel: rs.live.get(t.run_id)?.channel || t.channel || '' };
  }
  const w = [...rs.live.values()].find((r) => r.status === 'awaiting_approval');
  return w ? { kind: 'run', id: w.run_id, agentId: w.agent, channel: w.channel || '' } : null;
}
export async function togglePauseRunners(pause, { interrupt = false } = {}) {
  const res = await jsonApi(pause ? '/api/runner/pause' : '/api/runner/resume', 'POST', pause ? { interrupt } : {});
  rs.paused = Boolean(res.paused);
  notifyRunnerChange();
  return res;
}
export const openAgentsModal = (agentId = null, quickProvider = null) => openAgentsDialog(agentId, quickProvider);
export async function patchManagedAgent(id, patch) {
  const { agent } = await jsonApi(agentUrl(id), 'PATCH', patch);
  upsertAgent(agent);
  invalidateContexts(id);
  updateAgentsBadge();
  rs.ctx?.renderRoster?.();
  notifyRunnerChange();
  rs.ctx?.afterAgentsChanged?.();
  return agent;
}
export async function resetManagedAgent(id, channel) {
  const saved = savedContext(id, channel, rs.ctx.state.workspaceId || 'default');
  await jsonApi(agentUrl(id, '/reset'), 'POST', { channel, expected_revision: saved?.revision || undefined });
  invalidateContexts(id);
  const fresh = await api(agentUrl(id)).catch(() => null);
  if (fresh?.agent) { const i = rs.agents.findIndex((a) => a.config.id === id); if (i >= 0) rs.agents[i] = fresh.agent; }
  notifyRunnerChange();
}
export async function interruptManagedAgent(id) { await jsonApi(agentUrl(id, '/interrupt'), 'POST'); notifyRunnerChange(); }
export async function jumpToApprovalById(approvalId) {
  const target = rs.approvals.get(approvalId) || sortedApprovals()[0];
  if (!target) return;
  const run = rs.live.get(target.run_id);
  if (run) await rs.ctx.openChannel(run.channel);
  requestAnimationFrame(() => {
    const el = document.querySelector(`[data-approval-id="${CSS.escape(target.id)}"]`);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el?.querySelector('button')?.focus();
  });
}

// ---------------- Init, snapshot & restart recovery ----------------

export function initRunners(ctx) {
  rs.ctx = ctx;
  bindDialog();
  const toggleSets = [['data-steps-run', 'stepsRun', rs.openSteps], ['data-thinking-run', 'thinkingRun', rs.openThinking], ['data-output-run', 'outputRun', rs.openOutput]];
  bindEvents([
    ['roomActivity', 'click', (e) => {
      const chip = e.target.closest('[data-view-run]');
      const card = chip && $('liveRuns').querySelector(`[data-run-id="${CSS.escape(chip.dataset.viewRun)}"]`);
      const target = card?.querySelector('.approval-card[data-approval-id]') || card;
      if (!target) return;
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'center', behavior: 'instant' });
    }],
    ['liveRuns', 'click', onLiveClick],
    ['liveRuns', 'keydown', (e) => {
      if (e.key !== 'Enter') return;
      const qaInp = e.target.closest?.('[data-qa-input]');
      const note = !qaInp && e.target.closest?.('[data-deny-note]');
      if (!qaInp && !note) return;
      e.preventDefault();
      const submitQa = (qaInp || note).closest('[data-approval-id]')?.querySelector('[data-submit-qa]');
      if (submitQa) submitQa.click();
      else if (note) decide(note.dataset.denyNote, 'deny', note.value.trim());
    }],
    ['liveRuns', 'toggle', (e) => {
      for (const [attr, key, set] of toggleSets) {
        const d = e.target.closest?.(`details[${attr}]`);
        if (d) { set[d.open ? 'add' : 'delete'](d.dataset[key]); return; }
      }
    }, true],
    ['recoveryBanner', 'click', onRecoveryClick],
    ['acStarters', 'click', (e) => {
      const chip = e.target.closest('[data-starter]');
      if (!chip) return;
      const box = $('acSystem');
      box.value = box.value.trim() ? `${box.value.trim()}\n${chip.dataset.starter}` : chip.dataset.starter;
      box.focus();
    }],
    ['agentsBtn', 'click', () => openAgentsDialog()],
  ]);
  rs.tick = setInterval(() => {
    document.querySelectorAll('.run-elapsed[data-started]').forEach((el) => { el.textContent = fmtElapsed(el.dataset.started); });
  }, 1000);
}

async function loadRunners(source) {
  if (source !== rs.ctx.state.es) return;
  rs.enabled = Boolean(rs.ctx.state.publicConfig.runnersEnabled);
  const showManagedUi = rs.enabled && !isTeammate();
  show('agentsBtn', showManagedUi);
  show('workflowsBtn', showManagedUi);
  if (!rs.enabled) return;
  const version = rs.structuralVersion;
  const [agents, live, approvals] = await Promise.all([api('/api/runner/agents'), api('/api/runner/live'), api('/api/runner/approvals?status=pending')]);
  if (source !== rs.ctx.state.es) return;
  if (version !== rs.structuralVersion) { setTimeout(() => refreshRunnerSnapshot(source), 600); return; }
  rs.agents = agents.agents || [];
  rs.paused = Boolean(agents.paused);
  rs.live = new Map((live.runs || []).map((r) => [r.run_id, r]));
  rs.approvals = new Map((approvals.approvals || []).map((a) => [a.id, a]));
  pruneStaleFailedRuns();
  rs.loadedStream = source;
  contextCache = null;
  for (const run of rs.live.values()) run.approvals = (run.approvals || []).map((a) => rs.approvals.get(a.id) || a);
  updateAgentsBadge();
  rs.ctx.renderRoster();
  renderLiveRuns();
  rs.ctx.updateDocumentTitle();
  await loadRecovery();
  if (!rs.info) loadProviders().then(() => notifyRunnerChange()).catch(() => {});
  notifyRunnerChange();
}

async function loadRecovery() {
  if (isTeammate()) return;
  try {
    const { runs } = await api('/api/runner/runs?limit=100');
    const dismissed = loadDismissed();
    // A run that a person stopped is 'interrupted' too. Only the hub writes these two reasons.
    const cutOff = (r) => r.status === 'interrupted' && /^hub (?:restarted|stopped)/.test(r.error || '');
    rs.recovery = (runs || []).filter((r) => (r.status === 'not_started' || cutOff(r)) && !dismissed.has(r.id));
  } catch { rs.recovery = []; }
  renderRecovery();
}

function renderRecovery() {
  const el = $('recoveryBanner');
  if (!rs.recovery.length) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  const n = rs.recovery.length;
  const items = rs.recovery.map((r) => {
    const id = esc(r.id);
    const where = r.trigger_seq ? btnHtml('tag-pill clickable', `data-recovery-jump="${r.trigger_seq}"`, `#${r.trigger_seq}`) : '';
    const fresh = r.status === 'not_started';
    const what = fresh ? `<span>never started${r.error ? `: ${esc(r.error)}` : ''}</span>` : '<span class="recovery-warn">stopped mid-run, so it may already have changed files</span>';
    const retry = btnHtml(`${fresh ? 'btn-primary' : 'btn-secondary'} btn-xs`, `data-recovery-retry="${id}"${fresh ? '' : ' data-confirm="1"'}`, fresh ? 'Retry now' : 'Retry anyway');
    return `<li><strong>@${esc(r.agent_id)}</strong> in #${esc(r.channel)} ${where} ${what} ${retry} ${btnHtml('ghost-icon-btn', `data-recovery-dismiss="${id}" aria-label="Dismiss"`, iconSvg('close'))}</li>`;
  }).join('');
  el.innerHTML = `<div class="recovery-head"><strong>${n} ${n === 1 ? 'request' : 'requests'} did not finish</strong> `
    + `${btnHtml('btn-secondary btn-xs', 'data-recovery-dismiss-all="1"', 'Dismiss all')}</div><ul>${items}</ul>`;
  el.classList.remove('hidden');
}

async function onRecoveryClick(e) {
  const jump = e.target.closest('[data-recovery-jump]');
  if (jump) return rs.ctx.jumpToMessage(Number(jump.dataset.recoveryJump));
  const dismissAll = e.target.closest('[data-recovery-dismiss-all]');
  const dismissOne = e.target.closest('[data-recovery-dismiss]');
  if (dismissAll || dismissOne) {
    const set = loadDismissed();
    for (const r of dismissAll ? rs.recovery : rs.recovery.filter((x) => x.id === dismissOne.dataset.recoveryDismiss)) set.add(r.id);
    saveDismissed(set);
    rs.recovery = rs.recovery.filter((r) => !set.has(r.id));
    return renderRecovery();
  }
  const retry = e.target.closest('[data-recovery-retry]');
  if (!retry) return;
  const confirmNeeded = retry.dataset.confirm === '1';
  if (confirmNeeded && !window.confirm('This request was stopped mid-run and may already have changed files. Check its work first. Retry anyway?')) return;
  await runBtnAction(retry, async () => {
    await jsonApi(`/api/runner/runs/${encodeURIComponent(retry.dataset.recoveryRetry)}/retry`, 'POST', { confirm: confirmNeeded });
    rs.recovery = rs.recovery.filter((r) => r.id !== retry.dataset.recoveryRetry);
    renderRecovery();
    showToast('Requeued', 'success', 1800);
  });
}

function refreshRunnerSnapshot(es) {
  loadRunners(es).catch(() => { if (es === rs.ctx.state.es && !$('authDialog').open) setTimeout(() => refreshRunnerSnapshot(es), 5000); });
}

// ---------------- SSE event stream ----------------

function mergeFileEdit(run, edit) {
  if (!edit?.path) return;
  const cur = run.diff_summary || { files: [], added: 0, deleted: 0 };
  const files = [...(cur.files || []).filter((f) => f.path !== edit.path), { path: edit.path, added: Number(edit.added || 0), deleted: Number(edit.deleted || 0) }];
  run.diff_summary = { ...cur, files, added: files.reduce((s, f) => s + Number(f.added || 0), 0), deleted: files.reduce((s, f) => s + Number(f.deleted || 0), 0) };
}

function upsertTimeline(run, findIdx, makePatch, makeFallback) {
  const list = (run.timeline = Array.isArray(run.timeline) ? [...run.timeline] : []);
  const idx = findIdx(list);
  const patch = makePatch(list);
  if (idx >= 0) list[idx] = { ...list[idx], ...patch };
  else list.push(makeFallback ? makeFallback(list, patch) : patch);
}

const RUN_EVENT_HANDLERS = {
  thinking_delta: (run, ev) => { run.thinking = (run.thinking || '') + String(ev.delta ?? ev.text ?? ''); scheduleFlush(rs.dirtyThinking, ev.run_id); return false; },
  thinking: (run, ev) => { run.thinking = String(ev.text || ev.summary || run.thinking || ''); },
  plan: (run, ev) => { run.plan = ev.plan || ev.steps || ev.text || ''; },
  checkpoint: (run, ev) => { run.checkpoint = ev.ref || ev.checkpoint || ''; },
  file_edit: (run, ev) => (ev.path ? (mergeFileEdit(run, ev), true) : false),
  tool_start(run, ev) {
    const idFor = (l) => ev.tool_id || ev.id || `${ev.name || 'tool'}_${ev.seq || l.length}`;
    upsertTimeline(run, (l) => l.findIndex((t) => t.id === idFor(l)), (l) => ({
      id: idFor(l), name: ev.name || ev.tool || 'tool', summary: ev.summary || ev.target || '',
      input: ev.input, status: 'running', startedAt: ev.at || new Date().toISOString(),
    }));
  },
  tool_end(run, ev) {
    const id = ev.tool_id || ev.id || '';
    upsertTimeline(
      run,
      (l) => (id ? l.findIndex((t) => t.id === id) : l.findLastIndex((t) => t.name === (ev.name || ev.tool) && t.status === 'running')),
      () => ({ status: ev.ok === false || ev.error ? 'error' : 'done', durationMs: ev.durationMs ?? ev.duration_ms ?? null, output: ev.output ?? ev.error ?? '' }),
      (l, patch) => ({ id: id || `t_${l.length}`, name: ev.name || ev.tool || 'tool', summary: ev.summary || '', ...patch }),
    );
    mergeFileEdit(run, ev.fileEdit);
  },
  usage_live(run, ev) {
    if (ev.autoCompactedAt && !run.usage_live?.autoCompactedAt && visibleRuns().includes(run)) {
      showToast(`@${run.agent} · #${run.channel} · Automatically compacted by provider`, 'info', 4500);
    }
    run.usage_live = { ...ev, costUsd: ev.costUsd ?? ev.cost_usd ?? 0 };
    patchCard(ev.run_id);
    notifyRunnerChange();
    return false;
  },
};

export function attachRunnerSSE(es) {
  es.addEventListener('ready', () => refreshRunnerSnapshot(es));
  const withLive = (runId, fn, alwaysNotify = false) => {
    const run = rs.live.get(runId);
    if (run && fn(run) !== false) { patchCard(runId); notifyRunnerChange(); }
    else if (alwaysNotify) notifyRunnerChange();
  };
  const syncApproval = (approval, added) => {
    if (added) rs.approvals.set(approval.id, approval);
    else rs.approvals.delete(approval.id);
    const run = rs.live.get(approval.run_id);
    if (run) {
      run.approvals = added ? [...(run.approvals || []).filter((a) => a.id !== approval.id), approval] : (run.approvals || []).map((a) => (a.id === approval.id ? approval : a));
      if (added) run.status = 'awaiting_approval';
      patchCard(approval.run_id);
    }
    rs.ctx.updateDocumentTitle();
    if (added && !isTeammate() && document.visibilityState === 'visible') showToast(`@${approval.agent_id} needs approval: ${approval.tool_name}`, 'info', 3200);
    notifyRunnerChange();
  };
  const handlers = {
    run_started({ run }) {
      invalidateContexts(run.agent);
      clearFailedFor(run.agent, run.channel);
      rs.live.set(run.run_id, { ...run, approvals: run.approvals || [], activity: run.activity || [] });
      renderLiveRuns();
      notifyRunnerChange();
    },
    run_delta({ run_id, delta }) {
      const run = rs.live.get(run_id);
      if (!run) return;
      const wasEmpty = !run.text;
      run.text = (run.text || '') + delta;
      if (wasEmpty && run.text) renderRoomIndicators();
      scheduleFlush(rs.dirty, run_id);
    },
    run_activity: ({ run_id, activity }) => withLive(run_id, (r) => { r.activity = activity; }),
    run_status: ({ run_id, status, approvalMode }) => withLive(run_id, (r) => { r.status = status; if (approvalMode) r.approvalMode = approvalMode; }),
    run_output: ({ run_id, chunk, truncated }) => withLive(run_id, (r) => {
      if (!chunk) return false;
      r.output_tail = [...(r.output_tail || []), chunk].slice(-120);
      r.output_truncated = Boolean(truncated);
    }),
    run_diff: ({ run_id, files, added, deleted, truncated, source }) => withLive(run_id, (r) => {
      r.diff_summary = { files: files || [], added: Number(added || 0), deleted: Number(deleted || 0), truncated: Boolean(truncated), source };
    }, true),
    run_event(ev) {
      const run = rs.live.get(ev.run_id);
      const fn = run && RUN_EVENT_HANDLERS[String(ev.type || '')];
      if (fn && fn(run, ev) !== false) patchCard(ev.run_id);
    },
    run_queue(ev) {
      const aid = ev?.agent_id || ev?.agent;
      if (aid) { rs.queues.set(aid, Array.isArray(ev.queue) ? ev.queue : []); notifyRunnerChange(); }
    },
    approval_requested: ({ approval }) => syncApproval(approval, true),
    approval_resolved: ({ approval }) => syncApproval(approval, false),
    run_finished(payload) {
      const { run_id } = payload || {};
      const prevRun = rs.live.get(run_id) || null;
      invalidateContexts(payload.agent || prevRun?.agent);
      for (const store of [rs.live, rs.openSteps, rs.openThinking, rs.openOutput]) store.delete(run_id);
      for (const [id, a] of rs.approvals) if (a.run_id === run_id) rs.approvals.delete(id);
      if (payload?.status === 'error' && !payload?.fallback_retrying) {
        const [agent, channel] = [payload.agent || prevRun?.agent || '', payload.channel || prevRun?.channel || ''];
        clearFailedFor(agent, channel);
        rs.failedRuns.set(run_id, {
          run_id, agent, channel, trigger_seq: payload.trigger_seq ?? prevRun?.trigger_seq ?? null,
          model: payload.model || prevRun?.model || '', error: payload.error || 'Run failed',
          error_kind: payload.error_kind || payload.recovery?.error_kind || 'unknown',
          recovery: payload.recovery || null, finished_at: new Date().toISOString(),
        });
        if (rs.failedRuns.size > 8) rs.failedRuns.delete(rs.failedRuns.keys().next().value);
      }
      renderLiveRuns();
      rs.ctx.updateDocumentTitle();
      notifyRunnerChange();
    },
    runners_updated({ agents, paused }) {
      invalidateContexts();
      rs.agents = agents || [];
      if (paused !== undefined) rs.paused = Boolean(paused);
      if (pruneStaleFailedRuns()) renderLiveRuns();
      refreshAgentsViews();
    },
    runner_budget_exceeded(payload) {
      const target = findAgent(payload?.agent_id || payload?.agent);
      if (target) target.state = { ...target.state, status: 'budget_paused', budget_paused: true };
      refreshAgentsViews();
      rs.ctx.onBudgetExceeded?.(payload);
    },
  };
  for (const [name, fn] of Object.entries(handlers)) {
    es.addEventListener(name, (ev) => {
      try { rs.eventVersion++; if (STRUCTURAL_EVENTS.has(name)) rs.structuralVersion++; fn(JSON.parse(ev.data)); } catch { /* ignore malformed */ }
    });
  }
}

// ---------------- Live run cards ----------------

function visibleRuns() {
  const { state } = rs.ctx;
  return state.view === 'chat'
    ? [...rs.live.values()].filter((r) => state.channel === 'all' || r.channel === state.channel).sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)))
    : [];
}
function visibleFailedRuns() {
  const { state } = rs.ctx;
  return state.view === 'chat' ? [...rs.failedRuns.values()].filter((r) => state.channel === 'all' || !r.channel || r.channel === state.channel) : [];
}
function updateIndicator(el, html, key) {
  if (indicatorMarkup.get(el) === html) return;
  const focused = el.contains(document.activeElement) ? document.activeElement.getAttribute(key) : null;
  el.innerHTML = html;
  el.classList.toggle('hidden', !html);
  indicatorMarkup.set(el, html);
  if (focused) el.querySelector(`[${key}="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

/** Follow each run's card (or its approval) so the chips above the composer only stand in for ones scrolled out of view. */
function watchRunCards(runs) {
  if (typeof IntersectionObserver !== 'function') return;
  rs.cardObserver ??= new IntersectionObserver((entries) => {
    let changed = false;
    for (const { target, isIntersecting } of entries) {
      const card = [...rs.cards.values()].find((c) => c.el === target);
      if (!card || card.inView === isIntersecting) continue;
      card.inView = isIntersecting;
      changed = true;
    }
    if (changed) renderRoomIndicators();
  }, { root: $('viewChat'), rootMargin: '-24px 0px' });
  const ids = new Set(runs.map((r) => r.run_id));
  for (const [id, card] of rs.cards) {
    if (!ids.has(id)) { rs.cardObserver.unobserve(card.el); rs.cards.delete(id); }
  }
  for (const { run_id } of runs) {
    const node = $('liveRuns').querySelector(`[data-run-id="${CSS.escape(run_id)}"]`);
    const el = node?.querySelector('.approval-card[data-approval-id]') || node;
    const known = rs.cards.get(run_id);
    if (!el || known?.el === el) continue;
    if (known) rs.cardObserver.unobserve(known.el);
    rs.cards.set(run_id, { el, inView: known?.inView ?? true });
    rs.cardObserver.observe(el);
  }
}

export function renderRoomIndicators() {
  const { state } = rs.ctx;
  const current = state.roomConnected && (!state.publicConfig.runnersEnabled || rs.loadedStream === state.es);
  const runs = current ? visibleRuns() : [];
  updateIndicator($('roomParticipants'), current && state.view === 'chat' ? renderRoomStage(state, managedAgentStates(), runs) : '', 'data-insert-mention');
  watchRunCards(runs);
  const chips = runs.filter((r) => !rs.cards.get(r.run_id)?.inView).map((r) => {
    const approval = r.approvals?.some((a) => a.status === 'pending');
    const step = r.activity?.findLast((a) => a.status === 'running');
    const label = approval ? 'Needs approval' : step ? step.name : r.text ? 'Writing a reply' : r.status === 'queued' ? 'Queued' : 'Working';
    const body = `${iconSvg(approval ? 'shield' : 'chat')}<strong>@${esc(r.agent)}</strong> <span>${esc(label)}</span><span class="run-elapsed" data-started="${esc(r.started_at)}"></span>`;
    return btnHtml(`activity-chip ${agentHueClass(r.agent)}${approval ? ' needs-approval' : ''}`, `data-view-run="${esc(r.run_id)}" title="${approval ? 'View pending approval' : 'View live activity'}"`, body);
  }).join('');
  updateIndicator($('roomActivity'), chips, 'data-view-run');
}

function pruneStaleFailedRuns() {
  if (!rs.failedRuns.size) return false;
  const activeIds = new Set(rs.agents.map((a) => a.config?.id).filter(Boolean));
  let pruned = false;
  for (const [fid, f] of rs.failedRuns) {
    if (f.agent && !activeIds.has(f.agent)) { rs.failedRuns.delete(fid); pruned = true; }
  }
  return pruned;
}

function failedCardHtml(f) {
  const agentObj = findAgent(f.agent);
  const provId = agentObj?.config?.provider || '';
  const presetKey = provId === 'acp' && agentObj?.config?.preset ? agentObj.config.preset : provId;
  const modelMap = new Map();
  for (const list of [f.recovery?.available_models, agentObj?.state?.available_models, getModelCatalogForProvider(presetKey), getModelCatalogForProvider(provId), agentObj?.config?.fallbackModels, f.model ? [f.model] : []]) {
    for (const m of list || []) {
      const id = String(typeof m === 'string' ? m : m?.id || '').trim();
      if (id && !modelMap.has(id)) modelMap.set(id, (typeof m === 'object' && m?.label) || id);
    }
  }
  const models = [...modelMap.entries()];
  const altModel = models.find(([id]) => id !== f.model)?.[0] || f.model || '';
  const runIdEsc = esc(f.run_id);
  const modelSelect = models.length
    ? `<select class="kitchen-select failed-model-select" data-failed-model-select="${runIdEsc}" aria-label="Switch model for @${esc(f.agent)}">${models.map(([id, label]) => optHtml(id, `${label}${id === f.model ? ' (failed)' : ''}`, id === altModel)).join('')}</select>`
    : '';
  const canRetry = f.recovery?.can_retry !== false && Boolean(f.trigger_seq);
  const retryLabel = models.length && altModel && altModel !== f.model ? 'Switch & Retry' : 'Retry';
  const actions = isTeammate() ? '' : `<div class="failed-run-actions">
        ${modelSelect}${canRetry ? btnHtml('btn-primary btn-xs', `data-failed-retry="${runIdEsc}"`, `${iconSvg('zap')}<span>${retryLabel}</span>`) : ''}
        ${btnHtml('btn-secondary btn-xs', `data-config-agent="${esc(f.agent)}"`, 'Edit Agent')}
      </div>`;
  return `<article class="run-card run-card-failed ${agentHueClass(f.agent)}" data-failed-run-id="${runIdEsc}" role="alert">
    <div class="msg-avatar-col">${avatar({ id: f.agent }, { provider: provId, preset: agentObj?.config?.preset }, 'error', defaultHuman())}</div>
    <div class="run-main">
      <div class="msg-head">
        <span class="msg-sender">@${esc(f.agent)}</span>${pill(ERROR_KIND_LABEL[f.error_kind] || 'Run failed', 'sev-high')}
        ${f.model ? metaSpan(f.model) : ''}${f.trigger_seq ? btnHtml('tag-pill clickable', `data-jump-seq="${Number(f.trigger_seq)}"`, `↳ #${Number(f.trigger_seq)}`) : ''}
        <span class="flex-1"></span>${btnHtml('ghost-icon-btn', `data-failed-dismiss="${runIdEsc}" title="Dismiss" aria-label="Dismiss failure card"`, iconSvg('close'))}
      </div>
      <div class="failed-run-error">${esc(String(f.error || '').slice(0, 420))}</div>
      ${f.recovery?.summary ? `<div class="mono-meta failed-run-hint">${esc(f.recovery.summary)}</div>` : ''}
      ${actions}
    </div>
  </article>`;
}

function parseSingleNode(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  return tpl.content.firstElementChild;
}

/** The parts of a run card that keep their state, by a name that still fits after the card is drawn again. */
function cardParts(card) {
  const parts = new Map();
  for (const n of card.querySelectorAll('button, input, details, summary, .approval-plan, .turn-thinking-body, pre')) {
    const name = `${n.tagName} ${n.classList[0]} ${n.closest('[data-approval-id]')?.dataset.approvalId} ${JSON.stringify(n.dataset)}`;
    let i = 0;
    while (parts.has(`${name} ${i}`)) i++;
    parts.set(`${name} ${i}`, n);
  }
  return parts;
}

function replaceCardNode(el, html) {
  const next = parseSingleNode(html);
  if (!next) return null;
  const was = [...cardParts(el)].map(([name, n]) => ({
    name, value: n.value, open: n.open, picked: n.matches('[data-qa-pick][aria-pressed="true"]'), top: n.scrollTop,
    focused: n === document.activeElement, range: n.matches('input') ? [n.selectionStart, n.selectionEnd] : null,
  }));
  el.replaceWith(next);
  const now = cardParts(next);
  for (const old of was) {
    const n = now.get(old.name);
    if (!n) continue;
    if (old.value) n.value = old.value;
    if (old.open) n.open = true;
    if (old.picked) { n.setAttribute('aria-pressed', 'true'); n.classList.add('active'); }
    if (old.top) n.scrollTop = old.top;
    if (!old.focused) continue;
    n.focus({ preventScroll: true });
    if (old.range) n.setSelectionRange(...old.range);
  }
  return next;
}

export function renderLiveRuns() {
  const el = $('liveRuns');
  if (!el) return;
  const [runs, failed, uiMode] = [visibleRuns(), visibleFailedRuns(), rs.ctx?.state?.uiMode || 'full'];
  for (const c of el.children) if (c.dataset.runId) parkedCards.set(`r:${c.dataset.runId}`, c);
  for (const k of parkedCards.keys()) if (!rs.live.has(k.slice(2))) parkedCards.delete(k);
  if (!runs.length && !failed.length) {
    el.replaceChildren();
  } else {
    const existing = new Map();
    for (const c of el.children) {
      const k = c.dataset.runId ? `r:${c.dataset.runId}` : c.dataset.failedRunId ? `f:${c.dataset.failedRunId}` : '';
      if (k) existing.set(k, c);
    }
    const desired = [];
    const mount = (k, isStale, getHtml, meta) => {
      let node = existing.get(k);
      const parked = node ? null : parkedCards.get(k);
      parkedCards.delete(k);
      if (parked) node = replaceCardNode(parked, getHtml());
      else if (!node) node = parseSingleNode(getHtml());
      else if (isStale(cardMeta.get(node))) node = replaceCardNode(node, getHtml());
      if (node) { cardMeta.set(node, meta); desired.push([k, node]); }
    };
    for (const r of runs) mount(`r:${r.run_id}`, (m) => !m || m.run !== r || m.uiMode !== uiMode, () => cardHtml(r), { run: r, uiMode });
    for (const f of failed) { const html = failedCardHtml(f); mount(`f:${f.run_id}`, (m) => m?.html !== html, () => html, { html }); }
    const keep = new Set(desired.map(([k]) => k));
    for (const [k, node] of existing) if (!keep.has(k)) node.remove();
    desired.forEach(([, node], idx) => { if (el.children[idx] !== node) el.insertBefore(node, el.children[idx] || null); });
  }
  renderRoomIndicators();
}

const statusPill = (status) =>
  `<span class="presence-pill ${status === 'awaiting_approval' ? 'presence-awaiting_approval' : 'presence-working'}"><span class="p-dot" aria-hidden="true"></span><span>${esc(rosterStatusLabel(status))}</span></span>`;

function activityHtml(activity = [], runId = '') {
  if (!activity.length) return '';
  const row = (a) => `<li class="run-act run-act-${esc(a.status)}"><span class="run-act-dot" aria-hidden="true"></span><span class="run-act-name">${esc(a.name)}</span><span class="run-act-sum">${esc(a.summary || '')}</span></li>`;
  const earlier = activity.slice(0, -1).slice(-30);
  const fold = earlier.length
    ? detailsHtml('run-steps', `data-steps-run="${esc(runId)}"`, rs.openSteps.has(runId), `${earlier.length} earlier ${earlier.length === 1 ? 'step' : 'steps'}`, `<ul class="run-activity">${earlier.map(row).join('')}</ul>`)
    : '';
  return `<div class="run-activity-wrap">${fold}<ul class="run-activity" aria-label="Current step">${row(activity[activity.length - 1])}</ul></div>`;
}

function qaQuestionHtml(idEsc, q, qi) {
  const question = `<div class="qa-question-text">${esc(String(q.question || q.prompt || q.header || `Question ${qi + 1}`))}</div>`;
  if (isTeammate()) return `<li class="qa-question-item">${question}</li>`;
  const opts = Array.isArray(q.options) ? q.options : [];
  const optBtns = opts.length
    ? `<div class="qa-options-row" data-qa-multi="${q.multiSelect ? '1' : '0'}">${opts.map((opt) => {
        const label = typeof opt === 'string' ? opt : opt.label || opt.value || '';
        const desc = typeof opt === 'object' && opt.description ? ` — ${opt.description}` : '';
        return btnHtml('qa-opt-chip', `data-qa-pick="${idEsc}" data-qa-qidx="${qi}" data-qa-val="${esc(label)}" aria-pressed="false" title="${esc(label + desc)}"`, esc(label));
      }).join('')}</div>`
    : '';
  return `<li class="qa-question-item" data-qa-item="${qi}">${question}${optBtns}`
    + `<input type="text" class="field-input compact qa-answer-input" data-qa-input="${idEsc}" data-qa-qidx="${qi}" data-qa-key="${esc(q.id || q.question || `q${qi}`)}" placeholder="Type answer or pick an option above…" maxlength="2000" /></li>`;
}

function approvalVerdict(a) {
  if (a.decided_by === 'timeout') return 'Denied · nobody answered in time';
  if (a.decided_by === 'system') return 'Cancelled';
  const verdict = a.status === 'allowed' ? 'Allowed' : a.status === 'denied' ? 'Denied' : 'Expired';
  return a.decided_by ? `${verdict} · @${a.decided_by}` : verdict;
}

function approvalHtml(a) {
  const idEsc = esc(a.id);
  if (a.status !== 'pending') {
    return `<div class="approval-card resolved approval-${esc(a.status)}"><span class="approval-tool">${esc(a.tool_name)}</span><span class="approval-sum">${esc(a.summary || '')}</span>${pill(approvalVerdict(a))}</div>`;
  }
  const isPlan = a.tool_name === 'ExitPlanMode';
  const isQuestion = a.tool_name === 'AskUserQuestion' || a.tool_name === 'requestUserInput';
  const questions = isQuestion && Array.isArray(a.input?.questions) ? a.input.questions : [];
  const detail = isPlan && a.input?.plan
    ? `<div class="approval-plan msg-body">${renderMarkdown(String(a.input.plan).slice(0, 12000), knownAgents())}</div>`
    : isQuestion
      ? (questions.length ? `<ul class="approval-questions qa-interactive-list">${questions.map((q, qi) => qaQuestionHtml(idEsc, q, qi)).join('')}</ul>` : isTeammate() ? '' : '<p class="approval-hint">Type your answer below and press Submit.</p>')
      : detailsHtml('approval-input', '', false, 'Full input', `<pre>${esc(JSON.stringify(a.input || {}, null, 2).slice(0, 6000))}</pre>`);
  const title = isPlan ? 'Approve this plan?' : isQuestion ? 'The agent has a question' : a.protected ? `Protected action: allow ${esc(a.tool_name)} once?` : `Allow ${esc(a.tool_name)}?`;
  const actionsHtml = isTeammate() ? '<p class="approval-hint">Only the owner can answer this.</p>' : isQuestion
    ? `<div class="approval-actions">
        ${!questions.length ? `<input type="text" class="field-input compact flex-1" data-deny-note="${idEsc}" placeholder="Your answer…" maxlength="2000" />` : metaSpan('Select options or type answers above', 'flex-1')}
        ${btnHtml('btn-primary btn-xs', `data-submit-qa="${idEsc}"`, 'Submit answer')}${btnHtml('btn-secondary btn-xs', `data-approve="${idEsc}" data-decision="deny"`, 'Dismiss')}
      </div>`
    : `<div class="approval-actions">
        ${btnHtml('btn-primary btn-xs', `data-approve="${idEsc}" data-decision="allow"`, isPlan ? 'Approve plan' : 'Allow once')}
        ${a.can_always && !a.protected && !isPlan ? btnHtml('btn-secondary btn-xs', `data-approve="${idEsc}" data-decision="allow_always" title="Allow this until the agent starts a new session"`, 'Allow this session') : ''}
        ${!a.protected && !isPlan ? btnHtml('btn-secondary btn-xs', `data-approve="${idEsc}" data-decision="allow" data-save-rule="1" title="Allow this exact command in this folder from now on. You can revoke it in Settings."`, 'Always allow') : ''}
        <input type="text" class="field-input compact flex-1" data-deny-note="${idEsc}" placeholder="Optional: tell the agent what to do instead…" maxlength="2000" />
        ${btnHtml('btn-danger btn-xs', `data-approve="${idEsc}" data-decision="deny"`, 'Deny')}
      </div>`;
  return `<div class="approval-card ${a.protected ? 'approval-protected' : ''}" data-approval-id="${idEsc}">
    <div class="approval-head">${iconSvg('shield')}<strong>${title}</strong>${isPlan || isQuestion ? '' : `<code class="approval-sum">${esc(a.summary || '')}</code>`}${approvalDeadline(a.expires_at)}</div>
    ${a.reason && !isPlan && !isQuestion ? `<p class="approval-reason">${esc(a.reason)}</p>` : ''}${detail}${actionsHtml}
  </div>`;
}

function liveDiffChipsHtml(diffSummary) {
  const chips = (Array.isArray(diffSummary?.files) ? diffSummary.files : []).slice(0, 12).map((f) => {
    const fp = typeof f === 'string' ? f : f.path || '';
    if (!fp) return '';
    const stat = f.untracked ? 'new' : `+${Number(f.added ?? f.additions ?? 0)} -${Number(f.deleted ?? f.deletions ?? 0)}`;
    return btnHtml('diff-file-pill', `data-open-diff-file="${esc(fp)}" title="Open ${esc(fp)} in Diff Drawer"`, `${iconSvg('gitDiff')}<span>${esc(fp)}</span>${metaSpan(stat)}`);
  }).join('');
  return chips ? `<div class="turn-diff-chips live-diff-chips" data-owner-only="1" data-dev-only="1">${chips}</div>` : '';
}

function liveOutputHtml(run) {
  const chunks = Array.isArray(run.output_tail) ? run.output_tail : [];
  return chunks.length
    ? detailsHtml('run-output-disclosure', `data-output-run="${esc(run.run_id)}" data-dev-only="1"`, rs.openOutput.has(run.run_id), `${iconSvg('terminal')}<span>Command output (${chunks.length}${run.output_truncated ? '+' : ''})</span>`, `<pre class="kitchen-term-code">${chunks.slice(-40).map((c) => esc(String(c.text || ''))).join('')}</pre>`)
    : '';
}

function cardHtml(run) {
  const [uiMode, runIdEsc] = [rs.ctx?.state?.uiMode || 'full', esc(run.run_id)];
  const fullAuto = run.approvalMode === 'yolo';
  const metaParts = [PROVIDER_NAMES[run.provider] || run.provider, run.model, fullAuto ? '' : APPROVAL_LABELS[run.approvalMode] || run.approvalMode];
  const context = contextReading(run.usage_live);
  if (context) metaParts.push(`${context.kind} ${context.label}`);
  if (run.usage_live?.autoCompactedAt) metaParts.push('Automatically compacted');
  if (run.usage_live?.costUsd >= 0.0001) metaParts.push(`$${Number(run.usage_live.costUsd).toFixed(run.usage_live.costUsd < 0.01 ? 4 : 2)}`);
  const text = run.text ? renderMarkdown(run.text, knownAgents()) : run.status === 'awaiting_approval' ? '' : '<span class="run-thinking">Thinking…</span>';
  const thinkingBlock = run.thinking
    ? detailsHtml('turn-thinking', `data-thinking-run="${runIdEsc}"`, rs.openThinking.has(run.run_id), `${iconSvg('brain')}<span>${uiMode === 'simple' ? 'Show thinking' : 'Thinking'}</span>`, `<div class="turn-thinking-body" data-thinking-body="${runIdEsc}">${esc(String(run.thinking).slice(0, 8000))}</div>`)
    : '';
  const toolsBlock = Array.isArray(run.timeline) && run.timeline.length ? renderStructuredToolCards(run.timeline, { uiMode, open: rs.openSteps.has(run.run_id) }) : activityHtml(run.activity, run.run_id);
  return `<article class="run-card ${agentHueClass(run.agent)} ${run.status === 'awaiting_approval' ? 'needs-approval' : ''}" data-run-id="${runIdEsc}">
    <div class="msg-avatar-col">${avatar({ id: run.agent }, { provider: run.provider, preset: findAgent(run.agent)?.config.preset }, run.status === 'running' ? 'working' : run.status, defaultHuman())}</div>
    <div class="run-main">
      <div class="msg-head">
        <span class="msg-sender">@${esc(run.agent)}</span>${statusPill(run.status)}
        <span class="run-elapsed mono-meta" data-started="${esc(run.started_at)}" title="Time since it started">${fmtElapsed(run.started_at)}</span>
        ${fullAuto ? pill(APPROVAL_LABELS.yolo, 'yolo-pill') : ''}${metaSpan(metaParts.filter(Boolean).join(' · '))}
        ${run.reply_to ? btnHtml('tag-pill clickable', `data-jump-seq="${run.reply_to}"`, `↳ #${run.reply_to}`) : ''}
        <span class="flex-1"></span>${isTeammate() ? '' : btnHtml('btn-secondary btn-xs', `data-stop-agent="${esc(run.agent)}" title="Interrupt this agent"`, `${iconSvg('stop')}<span>Stop</span>`)}
      </div>
      ${thinkingBlock}${toolsBlock}${liveDiffChipsHtml(run.diff_summary)}${liveOutputHtml(run)}
      <div class="msg-body run-text">${text}</div>
      <div class="run-approvals">${(run.approvals || []).map(approvalHtml).join('')}</div>
    </div>
  </article>`;
}

function patchCard(runId) {
  const [run, el] = [rs.live.get(runId), document.querySelector(`.run-card[data-run-id="${CSS.escape(runId)}"]`)];
  if (!run || !el) return renderLiveRuns();
  renderRoomIndicators();
  const next = replaceCardNode(el, cardHtml(run));
  if (next) cardMeta.set(next, { run, uiMode: rs.ctx?.state?.uiMode || 'full' });
}

function patchMarkdownBlocks(container, html) {
  if (!container) return;
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const [nextNodes, curNodes] = [[...tpl.content.childNodes], [...container.childNodes]];
  let i = 0;
  while (i < curNodes.length && i < nextNodes.length) {
    const [a, b] = [curNodes[i], nextNodes[i]];
    if (a.nodeType !== b.nodeType || (a.nodeType === 1 ? a.outerHTML !== b.outerHTML : a.textContent !== b.textContent)) break;
    i++;
  }
  while (container.childNodes.length > i) container.lastChild.remove();
  for (let j = i; j < nextNodes.length; j++) container.appendChild(nextNodes[j]);
}

function flushStreamFrame() {
  rs.frame = 0;
  for (const id of rs.dirty) {
    const [run, el] = [rs.live.get(id), document.querySelector(`.run-card[data-run-id="${CSS.escape(id)}"] .run-text`)];
    if (run && el) patchMarkdownBlocks(el, renderMarkdown(run.text || '', knownAgents()));
  }
  rs.dirty.clear();
  for (const id of rs.dirtyThinking) {
    const [run, body] = [rs.live.get(id), document.querySelector(`[data-thinking-body="${CSS.escape(id)}"]`)];
    if (run && body) body.textContent = String(run.thinking || '').slice(0, 8000);
    else if (run) patchCard(id);
  }
  rs.dirtyThinking.clear();
}

function scheduleFlush(set, runId) {
  set.add(runId);
  if (!rs.frame) rs.frame = requestAnimationFrame(flushStreamFrame);
}

async function decide(id, decision, message = '', { saveRule = false, updatedInput = null } = {}) {
  try {
    const res = await jsonApi(`/api/runner/approvals/${encodeURIComponent(id)}`, 'POST', {
      decision, message, by: rs.ctx.state.currentSender || defaultHuman(),
      ...(saveRule ? { save_rule: true } : {}), ...(updatedInput ? { updatedInput } : {}),
    });
    if (res?.saved_rule) showToast(`Allowed & saved hub rule (${res.saved_rule.pattern})`, 'success', 2600);
    return true;
  } catch (err) { showToast(err.message, 'error'); return false; }
}
async function decideBtn(btn, id, decision, message, opts) {
  btn.disabled = true;
  if (!(await decide(id, decision, message, opts)) && btn.isConnected) btn.disabled = false;
}

async function onLiveClick(e) {
  const el = e.target.closest(
    '[data-failed-dismiss],[data-failed-retry],[data-config-agent],[data-open-diff-file],[data-qa-pick],[data-submit-qa],[data-approve],[data-stop-agent],[data-jump-seq]',
  );
  if (!el) return;
  const d = el.dataset;
  if (d.failedDismiss) return dismissFailedRun(d.failedDismiss);
  if (d.configAgent) return openAgentsDialog(d.configAgent);
  if (d.openDiffFile) return rs.ctx?.openDiffDrawer?.({ scope: 'all', file: d.openDiffFile });
  if (d.jumpSeq) return rs.ctx.jumpToMessage(Number(d.jumpSeq));
  if (d.failedRetry) {
    const chosenModel = String(el.closest('[data-failed-run-id]')?.querySelector('[data-failed-model-select]')?.value || '').trim();
    return runBtnAction(el, async () => {
      const res = await retryFailedRun(d.failedRetry, { model: chosenModel, persistModel: Boolean(chosenModel) });
      showToast(chosenModel ? `Switched to ${chosenModel} & retried` : `Retried @${res.agent || 'agent'}`, 'success', 2400);
    });
  }
  if (d.qaPick) {
    const row = el.closest('.qa-options-row');
    if (row?.dataset.qaMulti !== '1') row?.querySelectorAll('[data-qa-pick]').forEach((b) => { b.setAttribute('aria-pressed', 'false'); b.classList.remove('active'); });
    const next = el.getAttribute('aria-pressed') !== 'true';
    el.setAttribute('aria-pressed', String(next));
    el.classList.toggle('active', next);
    const input = el.closest('.qa-question-item')?.querySelector('[data-qa-input]');
    if (input) input.value = [...(row?.querySelectorAll('[data-qa-pick][aria-pressed="true"]') || [])].map((b) => b.dataset.qaVal).join(', ');
    return;
  }
  if (d.submitQa) {
    const [id, card] = [d.submitQa, el.closest('[data-approval-id]')];
    const inputs = card ? [...card.querySelectorAll('[data-qa-input]')] : [];
    const answers = Object.fromEntries(inputs.map((inp) => [inp.dataset.qaKey || `q${inp.dataset.qaQidx}`, inp.value.trim()]));
    const fallbackNote = card?.querySelector(`[data-deny-note="${CSS.escape(id)}"]`)?.value.trim() || '';
    if (!inputs.length && fallbackNote) answers.answer = fallbackNote;
    return decideBtn(el, id, 'allow', Object.values(answers).filter(Boolean).join(' | ') || fallbackNote, {
      updatedInput: { ...(rs.approvals.get(id)?.input || {}), answers },
    });
  }
  if (d.approve) {
    const note = document.querySelector(`[data-deny-note="${CSS.escape(d.approve)}"]`)?.value.trim() || '';
    return decideBtn(el, d.approve, d.decision, d.decision === 'deny' ? note : '', { saveRule: d.saveRule === '1' });
  }
  if (d.stopAgent) {
    return runBtnAction(el, async () => {
      await jsonApi(agentUrl(d.stopAgent, '/interrupt'), 'POST');
      showToast(`Interrupting @${d.stopAgent}…`, 'info', 1800);
    });
  }
}

function updateAgentsBadge() {
  const working = rs.agents.filter((a) => a.state.status === 'running').length;
  $('agentsBtnStatus').textContent = `${working} working`;
  show('agentsBtnStatus', working > 0);
}

// ---------------- Agents dialog & BYO panel ----------------

async function loadProviders(refresh = false) {
  const qs = refresh ? '?refresh=true' : '';
  rs.info = await api(`/api/runner/providers${qs}`);
  rs.presets = await api(`/api/runner/presets${qs}`).catch(() => ({ presets: [], acpPresets: [], cliPresets: [], terms: {} }));
  return rs.info;
}

function renderTermsBox(pid) {
  const t = rs.presets?.terms?.[pid];
  if (!t) { $('acTermsBox').innerHTML = ''; return; }
  const lines = [`<span class="terms-ok">${esc(t.signIn)}</span>`];
  const block = findAgent(rs.editingId)?.state?.terms?.block || (pid === 'antigravity' && !['cloud-project', 'enterprise'].includes(val('acAgyAccount')) ? t.forbidden[0] : '');
  if (block) lines.push(`<span class="terms-block">Will not start: ${esc(block)}</span>`);
  for (const w of t.warnings || []) lines.push(`<span class="terms-warn">${esc(w)}</span>`);
  if (t.sources?.length) {
    const lbl = (u) => { const x = new URL(u); const tail = x.pathname.split('/').filter(Boolean).pop() || ''; return `${x.host}${tail ? `/…/${tail}` : ''}`; };
    lines.push(`<span>Terms: ${t.sources.map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(lbl(u))}</a>`).join(' · ')}</span>`);
  }
  $('acTermsBox').innerHTML = detailsHtml(`terms-disclosure${block ? ' has-block' : ''}`, '', Boolean(block), esc(block ? 'Action required: sign-in & terms' : 'Sign-in & plan terms'), `<div class="terms-disclosure-body">${lines.join('')}</div>`);
}

const presetFor = (id) => (rs.presets?.presets || []).find((p) => p.id === (LEGACY_PRESET_ALIASES[id] || id)) || null;
const presetGroupOf = (p) => { const g = String(p?.group || '').toLowerCase(); return g === 'frontier' || g === 'china' || g === 'router' || g === 'local' ? g : p?.isLocal === true ? 'local' : 'other'; };

function syncByoCapBadge() {
  const badge = $('acByoCapBadge');
  if (!badge) return;
  const on = Boolean($('acHubTools')?.checked);
  badge.textContent = on ? 'Hub tools' : 'Chat only';
  badge.className = `tag-pill ${on ? 'hub-tools-pill' : 'chat-only-pill'}`;
  badge.title = on
    ? HUB_TOOLS_TIP
    : `${CHAT_ONLY_TIP} Turn on Agent Hub tools below to change this.`;
}

function renderPresetTiles(selected) {
  const presets = rs.presets?.presets || [];
  const cleanSelected = LEGACY_PRESET_ALIASES[selected] || selected || '';
  const query = String(rs.presetFilter || '').trim().toLowerCase();
  const terms = query ? query.split(/\s+/).filter(Boolean) : [];
  const filtered = terms.length
    ? presets.filter((p) => terms.every((t) => `${p.id || ''} ${p.label || ''} ${p.group || ''} ${p.region || ''} ${p.note || ''} ${p.baseUrl || ''} ${(p.models || []).join(' ')} ${p.defaultModel || ''}`.toLowerCase().includes(t)))
    : presets;
  const tile = (p) => btnHtml('preset-tile', `data-preset="${esc(p.id)}" aria-pressed="${p.id === cleanSelected}" title="${esc(p.note || p.baseUrl || p.label)}"`, `<span>${esc(p.label)}</span>${p.region === 'china' ? '<span class="preset-region">CN</span>' : ''}`);
  const buckets = new Map(PRESET_GROUPS.map(([id]) => [id, []]));
  for (const p of filtered) (buckets.get(presetGroupOf(p)) || buckets.get('other')).push(p);
  const groupsHtml = PRESET_GROUPS.map(([id, label]) => {
    const items = buckets.get(id) || [];
    return items.length ? `<fieldset class="preset-group"><legend>${esc(label)} ${metaSpan(items.length)}</legend><div class="preset-group-grid">${items.map(tile).join('')}</div></fieldset>` : '';
  }).join('');
  const fallbackCustom = !presets.some((p) => p.id === 'custom') && !terms.length ? `<div class="preset-group-grid">${tile({ id: '', label: 'Custom endpoint' })}</div>` : '';
  const emptyHtml = terms.length && !filtered.length
    ? `<div class="preset-empty mono-meta"><span>No providers match "${esc(query)}".</span> ${btnHtml('btn-secondary btn-xs', 'data-clear-preset-filter="1"', 'Clear filter')}</div>`
    : '';
  const gallery = $('acPresetTiles');
  const restoreFocus = gallery.contains(document.activeElement);
  gallery.innerHTML = groupsHtml + fallbackCustom + emptyHtml;
  if (restoreFocus) gallery.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
}

function presetCommandLine(p) {
  if (!p) return '';
  if (typeof p.commandLine === 'string' && p.commandLine.trim()) return p.commandLine.trim();
  if (Array.isArray(p.fullCommand) && p.fullCommand.length) return p.fullCommand.join(' ');
  if (Array.isArray(p.command)) return p.command.join(' ');
  return [p.command || p.cmd, ...(Array.isArray(p.args) ? p.args.filter((a) => a && a !== '<prompt>') : [])].filter(Boolean).join(' ');
}

function isCliPresetDetected(p) {
  if (!p) return false;
  if (typeof p.detected === 'boolean') return p.detected;
  if (p.detected && typeof p.detected === 'object' && 'found' in p.detected) return Boolean(p.detected.found);
  if (typeof p.installed === 'boolean') return p.installed;
  const cmd = String(Array.isArray(p.command) ? p.command[0] : p.command || '').toLowerCase();
  const provId = p.provider && p.provider !== 'acp' ? p.provider : '';
  return Boolean(cmd) && (rs.info?.providers || []).some((prov) => prov.detected?.found && ((provId && prov.id === provId) || String(prov.command || '').toLowerCase() === cmd));
}

function renderAcpPresetChips() {
  const [box, chipsEl, noteEl] = [$('acAcpPresetBox'), $('acAcpPresetChips'), $('acAcpPresetNote')];
  if (!box || !chipsEl) return;
  const [acpList, cliList] = [Array.isArray(rs.presets?.acpPresets) ? rs.presets.acpPresets : [], Array.isArray(rs.presets?.cliPresets) ? rs.presets.cliPresets : []];
  if (!acpList.length && !cliList.length) { box.classList.add('hidden'); chipsEl.innerHTML = ''; if (noteEl) noteEl.textContent = ''; return; }
  const currentCmd = trimVal('acCommand');
  const groupHtml = (list, label, kind) => list.length
    ? `<div class="acp-preset-group"><span class="acp-preset-group-label">${label}</span><div class="acp-preset-row">${list.map((p) => {
        const [cmdLine, detected] = [presetCommandLine(p), isCliPresetDetected(p)];
        const tip = [p.vendor ? `${p.label} (${p.vendor})` : p.label, cmdLine, p.note, p.install ? `Install: ${p.install}` : ''].filter(Boolean).join(' · ');
        return btnHtml(`acp-preset-chip${detected ? ' is-detected' : ''}`, `data-acp-preset-kind="${esc(kind)}" data-acp-preset-id="${esc(p.id)}" aria-pressed="${Boolean(currentCmd && cmdLine && currentCmd === cmdLine)}" title="${esc(tip)}"`, `${detected ? '<span class="acp-preset-dot" aria-hidden="true"></span>' : ''}<span>${esc(p.label)}</span>`);
      }).join('')}</div></div>`
    : '';
  chipsEl.innerHTML = groupHtml(acpList, 'ACP v1 CLIs', 'acp') + groupHtml(cliList, 'Native Headless CLIs', 'cli');
  box.classList.remove('hidden');
  if (noteEl) {
    const matched = [...acpList, ...cliList].find((p) => presetCommandLine(p) === currentCmd);
    noteEl.textContent = matched
      ? [matched.note, matched.install ? `Install: ${matched.install}` : ''].filter(Boolean).join(' · ')
      : 'Click any preset to prefill its command & arguments (green dot = detected on this machine).';
  }
}

function resetProviderTest() { ++probeVersion; const r = $('acTestResult'); r.textContent = ''; r.className = 'test-result'; }

function applyPreset(id, cfg = {}) {
  resetProviderTest();
  const p = presetFor(id);
  const cleanId = p?.id || '';
  renderPresetTiles(cleanId);
  const urls = [...(p?.baseUrl ? [{ label: p.label, baseUrl: p.baseUrl }] : []), ...(p?.altBaseUrls || [])];
  const current = cfg.baseUrl || p?.baseUrl || (cleanId === 'custom' ? '' : val('acBaseUrl'));
  const opts = urls.map((u) => optHtml(u.baseUrl, `${u.label} · ${u.baseUrl}`));
  if (current && !urls.some((u) => u.baseUrl === current)) opts.push(optHtml(current, current));
  opts.push('<option value="__custom">Other URL…</option>');
  $('acBaseAlt').innerHTML = opts.join('');
  const isLocal = p?.group === 'local' || p?.isLocal === true;
  setVals([
    ['acKeyValue', ''], ['acKeyEnv', cfg.apiKeyEnv || ''], ['acBaseAlt', current || '__custom'], ['acBaseUrl', current || ''],
    ['acKeyMode', cfg.apiKeyRef ? 'keychain' : cfg.apiKeyEnv ? 'env' : isLocal ? 'none' : 'keychain'],
    ['acKeyName', cfg.apiKeyRef ? cfg.apiKeyRef.slice(9) : p?.id && p.id !== 'custom' ? p.id : ''],
  ]);
  show('acBaseUrlWrap', val('acBaseAlt') === '__custom' || !p?.baseUrl);
  const models = [...new Set([p?.defaultModel, ...(p?.models || [])].filter(Boolean))];
  $('acModelList').innerHTML = models.map((m) => optHtml(m)).join('');
  if (!cfg.model && models.length && !val('acModel')) setVal('acModel', p?.defaultModel || models[0]);
  $('acPresetNote').textContent = [p?.note, p?.baseUrl ? `Models checked ${rs.presets?.checked || 'recently'}; Detect models asks the server for its current list.` : "Any OpenAI-compatible endpoint: base URL ending in /v1 (or the provider's equivalent)."].filter(Boolean).join(' ');
  const keyEnv = p?.keyEnv || p?.envKey || '';
  if (!cfg.apiKeyEnv && keyEnv) $('acKeyEnv').placeholder = keyEnv;
  rs.preset = cleanId;
  syncKeyMode();
  syncByoCapBadge();
}

function syncKeyMode() {
  const mode = val('acKeyMode');
  setVis([['acKeychainRow', mode === 'keychain'], ['acKeyEnvWrap', mode === 'env']]);
  const keyName = trimVal('acKeyName');
  const known = (rs.keys || []).some((k) => k.name === keyName);
  $('acKeyHint').textContent = mode === 'keychain'
    ? known
      ? `Key "${keyName}" is saved in ${rs.presets?.keyStore || 'the keychain'}. Paste a new one to replace it.`
      : `Paste the key and press Save key. It goes to ${rs.presets?.keyStore || 'the OS keychain'} and is never shown again.`
    : mode === 'env' ? 'Name of an environment variable set before Agent Hub starts.' : 'Local servers usually need no key.';
}
const loadKeys = () => api('/api/runner/keys').then((r) => { rs.keys = r.keys || []; }).catch(() => { rs.keys = []; });
function byoKeyFields() {
  const mode = val('acKeyMode');
  return mode === 'keychain' ? { apiKeyRef: `keychain:${trimVal('acKeyName')}`, apiKeyEnv: '' }
    : mode === 'env' ? { apiKeyEnv: trimVal('acKeyEnv'), apiKeyRef: '' }
      : { apiKeyEnv: '', apiKeyRef: '' };
}

function bindByo() {
  const probe = async (kind) => {
    const version = ++probeVersion;
    const out = $('acTestResult');
    const setRes = (cls, msg) => { out.className = cls ? `test-result ${cls}` : 'test-result'; out.textContent = msg; };
    if (val('acKeyMode') === 'keychain' && val('acKeyValue')) return setRes('', 'Save the new key before testing this connection.');
    setRes('', kind === 'test' ? 'Testing…' : 'Asking for models…');
    try {
      const body = { baseUrl: trimVal('acBaseUrl'), model: trimVal('acModel'), ...byoKeyFields() };
      if (!body.apiKeyRef) delete body.apiKeyRef;
      if (!body.apiKeyEnv) delete body.apiKeyEnv;
      const r = await jsonApi(`/api/runner/providers/${kind}`, 'POST', body);
      if (version !== probeVersion) return;
      if (kind === 'models') {
        const ok = Boolean(r.models?.length);
        if (ok) $('acModelList').innerHTML = r.models.map((m) => optHtml(m)).join('');
        setRes(ok ? 'ok' : 'bad', ok ? `${r.models.length} models found: pick one in Model.` : `No model list: ${r.error || 'empty'}. Type the model id.`);
      } else {
        setRes(r.ok ? 'ok' : 'bad', r.ok ? `Connected: the model replied "${r.reply}" in ${r.ms} ms (${$('acHubTools')?.checked ? 'Hub tools enabled' : 'chat only'}).` : `${r.blocked ? 'Not allowed' : 'Failed'}: ${r.error}`);
      }
    } catch (err) { if (version === probeVersion) setRes('bad', err.message); }
  };

  for (const id of ['acBaseUrl', 'acModel', 'acKeyName', 'acKeyValue', 'acKeyEnv']) onEl(id, 'input', resetProviderTest);
  bindEvents([
    ['agentsDialog', 'close', () => { setVals([['acKeyValue', ''], ['acPresetSearch', '']]); rs.presetFilter = ''; resetProviderTest(); }],
    ['acPresetSearch', 'input', (e) => { rs.presetFilter = e.target.value || ''; renderPresetTiles(rs.preset || ''); }],
    ['acPresetTiles', 'click', (e) => {
      if (e.target.closest('[data-clear-preset-filter]')) {
        rs.presetFilter = ''; setVal('acPresetSearch', ''); $('acPresetSearch')?.focus(); return renderPresetTiles(rs.preset || '');
      }
      const t = e.target.closest('[data-preset]');
      if (!t || (t.dataset.preset === rs.preset && t.dataset.preset !== 'custom')) return;
      const [prev, next, prevModel] = [presetFor(rs.preset), presetFor(t.dataset.preset), trimVal('acModel')];
      const prevKnown = new Set([prev?.defaultModel, ...(prev?.models || [])].filter(Boolean));
      const nextModels = [...new Set([next?.defaultModel, ...(next?.models || [])].filter(Boolean))];
      const localOrCustom = next?.group === 'local' || next?.isLocal === true || next?.id === 'custom' || !nextModels.length;
      if (localOrCustom) { if ((!prevModel || prevKnown.has(prevModel)) && next?.defaultModel) setVal('acModel', next.defaultModel); }
      else if (!prevModel || prevKnown.has(prevModel)) setVal('acModel', '');
      applyPreset(t.dataset.preset, {});
    }],
    ['acHubTools', 'change', syncByoCapBadge],
    ['acCommand', 'input', () => { if (val('acProvider') === 'acp') renderAcpPresetChips(); }],
    ['acAcpPresetChips', 'click', (e) => {
      const chip = e.target.closest('[data-acp-preset-id]');
      if (!chip) return;
      const kind = chip.dataset.acpPresetKind;
      const p = (kind === 'cli' ? rs.presets?.cliPresets : rs.presets?.acpPresets)?.find((item) => item.id === chip.dataset.acpPresetId);
      if (!p) return;
      if (kind === 'cli' && p.provider && p.provider !== 'acp' && provider(p.provider) && !rs.editingId) {
        setVals([['acProvider', p.provider], ['acModel', '']]);
        applyProviderToForm(p.provider, {});
        return showToast(`Selected ${p.label} native CLI runner`, 'info', 2200);
      }
      const cmdLine = presetCommandLine(p);
      if (cmdLine) setVal('acCommand', cmdLine);
      if (p.envKey && !val('acKeyEnv')) $('acKeyEnv').placeholder = p.envKey;
      renderAcpPresetChips();
      $('acCommand').focus();
    }],
    ['acBaseAlt', 'change', () => {
      resetProviderTest();
      const v = val('acBaseAlt');
      show('acBaseUrlWrap', v === '__custom');
      if (v !== '__custom') setVal('acBaseUrl', v); else $('acBaseUrl').focus();
    }],
    ['acKeyMode', 'change', () => { resetProviderTest(); setVal('acKeyValue', ''); syncKeyMode(); }],
    ['acKeyName', 'input', syncKeyMode],
    ['acAgyAccount', 'change', () => renderTermsBox(val('acProvider'))],
    ['acSaveKey', 'click', async () => {
      resetProviderTest();
      const [preset, name, value] = [rs.preset, trimVal('acKeyName'), val('acKeyValue')];
      if (!name || !value) { $('acKeyHint').textContent = 'Give the key a name and paste the key.'; return; }
      try {
        await jsonApi(`/api/runner/keys/${encodeURIComponent(name)}`, 'PUT', { value, provider: rs.preset || 'custom' });
        if (rs.preset === preset && trimVal('acKeyName') === name && val('acKeyValue') === value) { setVal('acKeyValue', ''); resetProviderTest(); }
        await loadKeys();
        syncKeyMode();
        showToast(`Key "${name}" saved to ${rs.presets?.keyStore || 'the keychain'}`, 'success');
      } catch (err) { $('acKeyHint').textContent = err.message; }
    }],
    ['acTestConn', 'click', () => probe('test')],
    ['acDetectModels', 'click', () => probe('models')],
  ]);
}

async function openAgentsDialog(agentId = null, quickProvider = null) {
  if (!rs.enabled) return;
  $('newAgentBtn').disabled = true;
  $('agentConfigForm').inert = true;
  $('agentsDialog').showModal();
  try {
    rs.ctx?.refreshUsageTelemetry?.();
    if (!rs.info) { $('providerStrip').innerHTML = metaSpan('Detecting installed AI tools…'); await loadProviders(); }
    await loadKeys();
    renderProviderStrip();
    renderManagedList();
    fillForm(quickProvider ? null : (agentId ? findAgent(agentId) : rs.agents[0])?.config || null, quickProvider);
  } catch (err) { $('providerStrip').innerHTML = `<span class="form-error">${esc(err.message)}</span>`; }
  finally { $('newAgentBtn').disabled = false; $('agentConfigForm').inert = false; }
}

function renderProviderStrip() {
  const chips = rs.info.providers.filter((p) => !p.command || p.detected?.found).map((p) => {
    const d = p.detected || {};
    const state = !p.command ? 'byo' : d.found ? 'found' : 'missing';
    const tip = [p.label, d.version ? d.version.replace(/\(.*\)/, '').trim() : '', p.notes].filter(Boolean).join(' · ');
    return btnHtml(`provider-pill provider-${state}`, `data-quick-provider="${esc(p.id)}" title="${esc(tip)}"`, `<span class="provider-pill-dot" aria-hidden="true"></span><span>${esc(PROVIDER_NAMES[p.id] || p.label)}</span>`);
  }).join('');
  $('providerStrip').innerHTML = `${metaSpan('Quick add', 'provider-strip-label')}${chips}${btnHtml('ghost-icon-btn', 'data-refresh-providers="1" title="Detect installed tools again" aria-label="Detect installed tools again"', iconSvg('refresh'))}`;
}

const yoloLeft = (c) => (c.approvalMode === 'yolo' && c.yoloExpiresAt ? ` (${Math.max(0, Math.round((Date.parse(c.yoloExpiresAt) - Date.now()) / 60000))} min left)` : '');

function renderManagedList() {
  const list = $('managedAgentList');
  if (!rs.agents.length) { list.innerHTML = '<div class="empty-state compact"><p>No agents yet. Pick a detected tool above to add one in one click.</p></div>'; return; }
  const human = defaultHuman();
  list.innerHTML = rs.agents.map(({ config: c, state: s }) => {
    const isBudgetPaused = s.status === 'budget_paused' || Boolean(s.budget_paused);
    const statusBadge = isBudgetPaused ? pill('Budget paused', 'sev-medium budget-paused-pill') : s.status === 'idle' ? '' : pill(rosterStatusLabel(s.status));
    const capMeta = c.maxBudgetUsd > 0 ? ` · $${Number(c.maxBudgetUsd).toFixed(2)} cap` : '';
    const subMeta = `${c.model || 'default'}${c.effort ? ` · ${c.effort}` : ''} · ${APPROVAL_LABELS[c.approvalMode] || c.approvalMode}${yoloLeft(c)}${capMeta}${s.queue ? ` · ${s.queue} queued` : ''}`;
    return btnHtml(
      `managed-row ${agentHueClass(c.id)} ${c.id === rs.editingId ? 'active' : ''}`, `data-edit-agent="${esc(c.id)}"`,
      `${avatar({ id: c.id }, c, isBudgetPaused ? 'budget_paused' : s.status === 'running' ? 'working' : s.status, human)}`
      + `<span class="managed-row-main"><span class="managed-row-title">@${esc(c.id)}</span>`
      + `${metaSpan(`${provider(c.provider)?.label || c.provider}${c.role && c.role !== c.id ? ` · ${c.role}` : ''}`)}${metaSpan(subMeta)}`
      + `<span class="managed-row-status">${s.terms?.block ? '<span class="terms-flag" title="Blocked by the provider\'s terms; open to see why">Blocked</span>' : ''}${statusBadge}</span></span>`,
    );
  }).join('');
}

async function checkHandleField() {
  const hint = $('acIdHint');
  const handle = cleanHandle(val('acId'));
  if (rs.editingId || !handle) { hint.textContent = ''; hint.className = 'field-hint mono-meta'; return null; }
  try {
    const r = await api(`/api/runner/handles/${encodeURIComponent(handle)}?base=${encodeURIComponent(trimVal('acRole') || handle)}`);
    hint.textContent = r.free ? `@${r.handle} is free` : `${r.detail}. Try @${r.suggestion}`;
    hint.className = `field-hint mono-meta ${r.free ? 'hint-ok' : 'hint-bad'}`;
    show('acReclaimWrap', r.kind === 'retired');
    if (r.kind !== 'retired') setChk('acReclaim', false);
    return r;
  } catch { return null; }
}

function setOptions(select, values, current, wrapId = null) {
  select.disabled = values.length <= 1;
  select.replaceChildren(...values.map((v) => {
    const label = OPTION_LABELS[v] ?? v.charAt(0).toUpperCase() + v.slice(1);
    return new Option(select.disabled ? `${label} (fixed)` : label, v);
  }));
  select.value = values.includes(current) ? current : values[0];
  if (wrapId) show(wrapId, values.length > 1);
}

function getModelCatalogForProvider(pid) {
  const live = rs.liveModels.get(pid);
  return live?.models?.length ? live.models : (provider(pid)?.models || []).filter(Boolean).map((id) => ({ id, label: id }));
}

function syncModelOptionsUI(pid, currentModel, cfg = {}, { preserveCustom = false } = {}) {
  const p = provider(pid);
  if (!p) return;
  const [sel, inp, hint, isByo, live] = [$('acModelSelect'), $('acModel'), $('acModelHint'), pid === 'openai-compat', rs.liveModels.get(pid)];
  const catalog = isByo ? [] : getModelCatalogForProvider(pid);
  show('acRefreshCliModels', Boolean(p.supportsLiveModels));
  $('acModelList').innerHTML = catalog.map((m) => `<option value="${esc(m.id)}" label="${esc(m.label || m.id)}"></option>`).join('');

  const cur = String(currentModel ?? inp.value ?? '').trim();
  if (sel && !isByo && catalog.length > 0) {
    sel.replaceChildren(
      new Option("Tool's default", ''),
      ...catalog.map((m) => new Option(`${m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id}${m.isDefault ? ' · default' : ''}`, m.id)),
      new Option('Custom model ID…', '__custom'),
    );
    sel.classList.remove('hidden');
    const isCustom = preserveCustom || (Boolean(cur) && !catalog.some((m) => m.id === cur));
    sel.value = isCustom ? '__custom' : cur;
    inp.classList.toggle('hidden', !isCustom);
  } else if (sel) { sel.classList.add('hidden'); inp.classList.remove('hidden'); }

  const modelMeta = catalog.find((m) => m.id === cur) || null;
  setOptions($('acEffort'), modelMeta?.efforts?.length ? ['', ...modelMeta.efforts] : p.efforts, val('acEffort') || cfg.effort || '', 'acEffortWrap');
  setOptions($('acSpeed'), modelMeta?.speeds?.length ? modelMeta.speeds : p.speeds, val('acSpeed') || cfg.speed || 'standard', 'acSpeedWrap');
  if (hint) {
    hint.textContent = isByo ? ''
      : live?.source === 'cli' && catalog.length ? modelMeta?.description || `${catalog.length} models, listed by ${p.command || pid}`
        : p.supportsLiveModels && !live ? `Loading the model list from ${p.command || pid}…`
          : live?.error ? `Could not load the model list (${live.error}). Type a model ID, or leave it empty for the tool's default.`
            : `"Tool's default" uses the model that the tool itself is set to.`;
  }
}

async function fetchLiveCliModels(pid, { refresh = false, cfg = {} } = {}) {
  const p = provider(pid);
  if (!p?.supportsLiveModels) return;
  const seq = ++rs.modelLoadSeq;
  if ($('acModelHint') && refresh) $('acModelHint').textContent = `Loading the model list from ${p.command || pid}…`;
  try {
    const res = await api(`/api/runner/providers/${encodeURIComponent(pid)}/models${refresh ? '?refresh=true' : ''}`);
    if (seq !== rs.modelLoadSeq || val('acProvider') !== pid) return;
    rs.liveModels.set(pid, res);
  } catch (err) {
    if (seq !== rs.modelLoadSeq || val('acProvider') !== pid) return;
    rs.liveModels.set(pid, { ok: false, models: [], source: 'preset', error: err.message });
  }
  syncModelOptionsUI(pid, val('acModel'), cfg);
}

function applyProviderToForm(pid, cfg = {}) {
  const p = provider(pid);
  if (!p) return;
  resetProviderTest();
  setVals([['acKeyValue', ''], ['acKeyName', ''], ['acKeyMode', 'none'], ['acKeyEnv', cfg.apiKeyEnv || ''], ['acBaseUrl', cfg.baseUrl || '']]);
  setOptions($('acEffort'), p.efforts, cfg.effort ?? '', 'acEffortWrap');
  setOptions($('acSpeed'), p.speeds, cfg.speed ?? 'standard', 'acSpeedWrap');
  setOptions($('acContext'), p.contexts, cfg.context ?? 'default', 'acContextWrap');
  syncModelOptionsUI(pid, cfg.model ?? '', cfg);
  if (p.supportsLiveModels && !rs.liveModels.has(pid)) fetchLiveCliModels(pid, { refresh: false, cfg });

  const preferred = rs.ctx?.state?.publicConfig?.defaultApprovalMode;
  const mode = p.approvalModes.includes(cfg.approvalMode) ? cfg.approvalMode : (preferred && p.approvalModes.includes(preferred) ? preferred : p.approvalModes[0]);
  $('acApprovalModes').innerHTML = p.approvalModes.map((m) =>
    `<label class="mode-option ${m === 'yolo' ? 'mode-danger' : ''}"><input type="radio" name="acMode" value="${esc(m)}" ${m === mode ? 'checked' : ''} />`
    + `<span class="mode-title">${esc(APPROVAL_LABELS[m] || m)}</span><span class="mode-desc">${esc(rs.info.approvalModes[m] || '')}</span></label>`,
  ).join('');

  const [isClaude, isByo, isOmp, isAcp] = ['claude', 'openai-compat', 'omp', 'acp'].map((k) => pid === k);
  const userMcp = isClaude || pid === 'codex' || pid === 'antigravity' || isAcp || isOmp;
  const showEndpoint = isByo || isClaude || isOmp || isAcp;
  const transportOpts = TRANSPORT_OPTS[pid] || [];
  setVis([
    ['acAutocompactWrap', isClaude], ['acAutoPlanWrap', isClaude && p.approvalModes.includes('plan')],
    ['acHubToolsWrap', userMcp || isByo || Boolean(p.command)], ['acUserMcpWrap', userMcp],
    ['acWorktreeWrap', !isByo], ['acReadOnlyDirsWrap', !isByo], ['acCommandWrap', isAcp],
    ['acTransportWrap', Boolean(transportOpts.length)], ['acBaseUrlWrap', showEndpoint],
    ['acKeyEnvWrap', showEndpoint], ['acByoBox', isByo], ['acAgyAccountWrap', pid === 'antigravity'],
  ]);

  const [hubToolsWrap, byoActions, advCheckGrid] = [$('acHubToolsWrap'), $('acByoBox')?.querySelector('.byo-actions'), $('acAdvanced')?.querySelector('.check-grid')];
  if (hubToolsWrap && isByo && byoActions) byoActions.before(hubToolsWrap);
  else if (hubToolsWrap && advCheckGrid) advCheckGrid.prepend(hubToolsWrap);

  $('acCommand').required = isAcp;
  if (isAcp) renderAcpPresetChips(); else show('acAcpPresetBox', false);
  if (transportOpts.length) {
    $('acTransport').replaceChildren(...transportOpts.map(([v, l]) => new Option(l, v)));
    setVal('acTransport', transportOpts.some(([v]) => v === (cfg.transport || '')) ? cfg.transport || '' : '');
  }
  $('acBaseUrl').placeholder = isByo ? 'https://openrouter.ai/api/v1' : isOmp ? 'Optional: local Ollama/LM Studio URL' : 'Optional: custom gateway URL';
  $('acKeyEnv').placeholder = isByo ? 'OPENROUTER_API_KEY' : isOmp ? 'Required unless local base URL (e.g. OPENAI_API_KEY)' : 'Optional: env var holding the key';
  (isByo ? $('acByoFields') : $('acAdvancedGrid')).append($('acBaseUrlWrap'), $('acKeyEnvWrap'));
  if (isByo) applyPreset(cfg.preset ?? rs.preset ?? 'deepseek', cfg);
  syncByoCapBadge();
  if (pid === 'antigravity') setVal('acAgyAccount', cfg.agyAccount || '');
  renderTermsBox(pid);
  updateYoloVisibility(cfg.approvalMode);
}

function updateYoloVisibility(prevMode) {
  const needConfirm = document.querySelector('input[name="acMode"]:checked')?.value === 'yolo' && prevMode !== 'yolo';
  show('acYoloWrap', needConfirm);
  if (!needConfirm) setChk('acYoloConfirm', false);
}

function fillForm(cfg, quickProvider = null) {
  rs.editingId = cfg?.id || null;
  rs.presetFilter = '';
  const pid = cfg?.provider || quickProvider || 'claude';
  const role = cfg?.role || provider(pid)?.defaultRole || pid;
  $('acProvider').innerHTML = rs.info.providers.map((p) => optHtml(p.id, p.label)).join('');
  setVals([
    ['acPresetSearch', ''], ['acRole', role], ['acId', cfg?.id || `${role}-1`],
    ['acName', cfg?.display_name && cfg.display_name !== cfg.id ? cfg.display_name : ''], ['acProvider', pid],
    ['acModel', cfg?.model || ''], ['acFallbackModels', (cfg?.fallbackModels || []).join(', ')],
    ['acAutocompact', cfg?.autocompact || ''], ['acCommand', Array.isArray(cfg?.command) ? cfg.command.join(' ') : ''],
    ['acDailyBudget', cfg?.dailyBudgetUsd ?? ''], ['acMaxBudget', cfg?.maxBudgetUsd ?? ''], ['acCwd', cfg?.cwd || ''],
    ['acChannels', (cfg?.channels || []).join(', ')], ['acTrigger', cfg?.trigger || 'mention'],
    ['acBaseUrl', cfg?.baseUrl || ''], ['acKeyEnv', cfg?.apiKeyEnv || ''], ['acSystem', cfg?.systemPrompt || ''],
    ['acReadOnlyDirs', (cfg?.readOnlyDirs || []).join('\n')],
  ]);
  setChks([
    ['acNoChannels', cfg?.noChannels], ['acHubTools', cfg ? cfg.hubTools !== false : true], ['acUserMcp', cfg?.inheritUserMcp],
    ['acWorktree', cfg?.worktree], ['acEnabled', cfg ? cfg.enabled !== false : true], ['acAutoPlan', cfg?.autoAcceptPlan],
  ]);
  $('acId').disabled = $('acProvider').disabled = Boolean(cfg);
  if (!cfg) {
    checkHandleField().then((r) => { if (r && !r.free && r.kind !== 'retired' && r.suggestion) { setVal('acId', r.suggestion); checkHandleField(); } });
  } else { $('acIdHint').textContent = 'The handle and the tool cannot be changed later.'; $('acIdHint').className = 'field-hint'; }
  refreshRecentFolders();
  show('acNoChannelsWrap', Boolean(cfg?.noChannels));
  $('acChannels').placeholder = cfg?.noChannels ? 'No rooms' : 'All rooms';
  if ($('acPromptDrawer')) $('acPromptDrawer').open = Boolean(cfg?.systemPrompt?.trim());
  applyProviderToForm(pid, cfg || {});
  $('acAdvanced').open = Boolean(
    pid === 'omp' || (cfg && (cfg.trigger !== 'mention' || cfg.hubTools === false || (cfg.role && cfg.role !== provider(cfg.provider)?.defaultRole) || ADV_KEYS.some((k) => (Array.isArray(cfg[k]) ? cfg[k].length : cfg[k])))),
  );
  $('acSaveBtn').textContent = cfg ? 'Save changes' : 'Create agent';
  setVis([['acDeleteBtn', Boolean(cfg)], ['acResetBtn', Boolean(cfg)], ['acMemorySection', Boolean(cfg)]]);
  $('acError').textContent = '';
  renderManagedList();
  if (cfg) loadMemory(cfg.id);
}

function readForm() {
  const pid = val('acProvider');
  const isByo = pid === 'openai-compat';
  const body = {
    id: cleanHandle(val('acId')), role: cleanHandle(val('acRole')), display_name: trimVal('acName'),
    provider: pid, model: trimVal('acModel'), effort: val('acEffort'), speed: val('acSpeed'), context: val('acContext'),
    approvalMode: document.querySelector('input[name="acMode"]:checked')?.value, autoAcceptPlan: $('acAutoPlan').checked,
    cwd: trimVal('acCwd'), channels: splitList(val('acChannels'), /,/, /^#/),
    noChannels: !$('acNoChannelsWrap').classList.contains('hidden') && $('acNoChannels').checked,
    trigger: val('acTrigger'), systemPrompt: val('acSystem'), hubTools: $('acHubTools').checked, inheritUserMcp: $('acUserMcp').checked,
    worktree: !isByo && $('acWorktree').checked, readOnlyDirs: isByo ? [] : splitList(val('acReadOnlyDirs'), /\r?\n/),
    enabled: $('acEnabled').checked, baseUrl: trimVal('acBaseUrl'), apiKeyEnv: trimVal('acKeyEnv'),
    dailyBudgetUsd: val('acDailyBudget') ? Number(val('acDailyBudget')) : null,
  };
  if (isByo) Object.assign(body, byoKeyFields(), { preset: rs.preset || '', fallbackModels: splitList(val('acFallbackModels')) });
  else if (rs.agents.some((a) => a.config.id === rs.editingId && a.config.provider !== pid)) body.apiKeyRef = '';
  if (pid === 'antigravity') body.agyAccount = val('acAgyAccount');
  if (pid === 'claude') body.autocompact = val('acAutocompact') ? Number(val('acAutocompact')) : null;
  if (pid === 'acp') { const parts = splitList(val('acCommand'), /\s+/); if (parts.length) body.command = parts; }
  if (!$('acTransportWrap').classList.contains('hidden')) body.transport = val('acTransport');
  if ($('acMaxBudget')) body.maxBudgetUsd = val('acMaxBudget') ? Number(val('acMaxBudget')) : null;
  if (!rs.editingId && $('acReclaim').checked) body.reclaim = true;
  if ($('acYoloConfirm').checked) { body.confirmYolo = true; body.yoloMinutes = Number(val('acYoloMinutes')) || 60; }
  return body;
}

async function saveForm(e) {
  e.preventDefault();
  $('acError').textContent = '';
  const [body, editing] = [readForm(), rs.editingId];
  if (body.approvalMode === 'yolo' && !$('acYoloWrap').classList.contains('hidden') && !body.confirmYolo) {
    $('acError').textContent = 'Tick the box to confirm timed full auto.';
    return;
  }
  try {
    const { agent: saved } = editing ? await jsonApi(agentUrl(editing), 'PATCH', body) : await jsonApi('/api/runner/agents', 'POST', body);
    upsertAgent(saved);
    showToast(editing ? `Saved @${saved.config.id}` : `@${saved.config.id} is ready. Mention it in any room.`, 'success');
    if (saved.warning) showToast(saved.warning, 'info', 6000);
    fillForm(saved.config);
    rememberWorkingFolder(saved.config.cwd);
    rs.ctx.afterAgentsChanged();
  } catch (err) {
    $('acError').textContent = err.message;
    if (err.data?.suggestion && !editing) { setVal('acId', err.data.suggestion); checkHandleField(); }
  }
}

async function loadMemory(id) {
  try {
    const { memory } = await api(agentUrl(id, '/memory'));
    $('acMemoryList').innerHTML = memory.length
      ? memory.map((m) => `<li class="memory-item"><span class="memory-text">${m.scope === 'shared' ? `${pill('shared')} ` : ''}${esc(m.content)}</span>`
          + `${metaSpan(`${formatRelativeTime(m.created_at)}${m.source ? ` · ${memoryAuthor(m.source)}` : ''}`)}${btnHtml('ghost-icon-btn', `data-del-memory="${m.id}" aria-label="Delete note"`, iconSvg('trash'))}</li>`).join('')
      : '<li class="mono-meta">No notes yet. Agents with hub tools can also save their own.</li>';
  } catch (err) { $('acMemoryList').innerHTML = `<li class="form-error">${esc(err.message)}</li>`; }
}

const runFormAction = (fn) => Promise.resolve().then(fn).catch((err) => { $('acError').textContent = err.message; });

function bindDialog() {
  bindRecentFolders();
  bindByo();
  const debouncedCheck = () => { clearTimeout(handleTimer); handleTimer = setTimeout(checkHandleField, 250); };
  const onEditClick = (id, fn) => [id, 'click', (e) => { if (rs.editingId) runFormAction(() => fn(rs.editingId, e)); }];
  bindEvents([
    ['closeAgentsBtn', 'click', () => $('agentsDialog').close()],
    ['agentConfigForm', 'submit', saveForm],
    // The browser can only point at a wrong value in a section that is open.
    ['acAdvanced', 'invalid', () => { $('acAdvanced').open = true; }, true],
    ['acProvider', 'change', () => { setVal('acModel', ''); applyProviderToForm(val('acProvider'), {}); }],
    ['acModelSelect', 'change', () => {
      const selected = val('acModelSelect');
      const isCustom = selected === '__custom';
      if (!isCustom) setVal('acModel', selected);
      show('acModel', isCustom);
      syncModelOptionsUI(val('acProvider'), val('acModel'), {}, isCustom ? { preserveCustom: true } : {});
      if (isCustom) $('acModel').focus();
    }],
    ['acModel', 'input', () => { const pid = val('acProvider'); if (pid !== 'openai-compat') syncModelOptionsUI(pid, val('acModel'), {}, { preserveCustom: val('acModelSelect') === '__custom' }); }],
    ['acRefreshCliModels', 'click', () => fetchLiveCliModels(val('acProvider'), { refresh: true, cfg: {} })],
    ['acId', 'input', debouncedCheck],
    ['acRole', 'input', debouncedCheck],
    ['acApprovalModes', 'change', () => updateYoloVisibility(findAgent(rs.editingId)?.config?.approvalMode)],
    ['newAgentBtn', 'click', () => fillForm(null)],
    ['managedAgentList', 'click', (e) => { const f = findAgent(e.target.closest('[data-edit-agent]')?.dataset.editAgent); if (f) fillForm(f.config); }],
    ['providerStrip', 'click', async (e) => {
      if (e.target.closest('[data-refresh-providers]')) {
        $('providerStrip').innerHTML = metaSpan('Detecting…');
        await loadProviders(true);
        renderProviderStrip();
        if (val('acProvider') === 'acp') renderAcpPresetChips();
        return;
      }
      const qp = e.target.closest('[data-quick-provider]')?.dataset.quickProvider;
      if (!qp) return;
      fillForm(null, qp);
      $(qp === 'acp' ? 'acCommand' : qp === 'openai-compat' ? 'acPresetSearch' : 'acModel')?.focus();
    }],
    onEditClick('acDeleteBtn', async (id) => {
      if (!window.confirm(`Delete managed agent @${id}? Its messages stay in the room.`)) return;
      await jsonApi(agentUrl(id), 'DELETE');
      rs.agents = rs.agents.filter((a) => a.config.id !== id);
      fillForm(rs.agents[0]?.config || null);
      rs.ctx.afterAgentsChanged();
    }),
    onEditClick('acResetBtn', async (id) => {
      await jsonApi(agentUrl(id, '/reset'), 'POST');
      invalidateContexts(id);
      showToast(`@${id} will start a fresh conversation next time`, 'success');
    }),
    onEditClick('acMemoryAddBtn', async (id) => {
      const content = trimVal('acMemoryInput');
      if (!content) return;
      await jsonApi(agentUrl(id, '/memory'), 'POST', { content, scope: val('acMemoryScope') });
      setVal('acMemoryInput', '');
      loadMemory(id);
    }),
    ['acMemoryInput', 'keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('acMemoryAddBtn').click(); } }],
    onEditClick('acMemoryList', async (id, e) => {
      const del = e.target.closest('[data-del-memory]');
      if (del && rs.ctx.confirmFirst(del)) { await jsonApi(`/api/runner/memory/${del.dataset.delMemory}`, 'DELETE'); loadMemory(id); }
    }),
  ]);
}
