// Fetch wrapper, toast notifications, clipboard utilities, and REST API helpers.

let onUnauthorizedCb = () => {};

export function setUnauthorizedHandler(fn) {
  onUnauthorizedCb = fn;
}

const toastHome = () => document.activeElement?.closest('dialog[open]') || [...document.querySelectorAll('dialog[open]')].at(-1) || document.body;

export function showToast(message, variant = 'info', durationMs = 3400) {
  const region = document.getElementById('toastRegion');
  if (!region) return;
  // An open dialog covers the rest of the page, so messages move into it until it closes.
  const home = toastHome();
  if (home !== region.parentElement) {
    home.append(region);
    home.addEventListener('close', () => toastHome().append(region), { once: true });
  }
  const el = document.createElement('div');
  el.className = `toast toast-${variant}`;
  el.textContent = message;
  region.appendChild(el);
  setTimeout(() => el.remove(), durationMs);
}

export async function copyToClipboard(text, label = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(text);
    showToast(label, 'success', 2200);
    return true;
  } catch {
    showToast('Clipboard access denied by browser', 'error');
    return false;
  }
}

export async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  if (res.status === 401) {
    onUnauthorizedCb();
    const err = new Error('Unauthorized');
    err.status = 401;
    throw err;
  }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json().catch(() => ({})) : await res.text();
  if (!res.ok) {
    if (res.status === 409 && opts.allowConflict) return { status: 409, data };
    const err = new Error((typeof data === 'object' && data?.error) || `Request failed (HTTP ${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return opts.allowConflict ? { status: res.status, data } : data;
}

function toQueryString(params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

const enc = (v) => encodeURIComponent(String(v));
const get = (path, params) => api(`${path}${params ? toQueryString(params) : ''}`);
const jsonReq = (method, path, body) => api(path, body === undefined ? { method } : { method, body: JSON.stringify(body) });
const post = (path, body = {}) => jsonReq('POST', path, body);
const patch = (path, body = {}) => jsonReq('PATCH', path, body);
const del = (path) => jsonReq('DELETE', path);
const cleanHandle = (v) => String(v || '').trim().replace(/^@/, '');
const trimOpt = (v) => (typeof v === 'string' ? v.trim() || undefined : undefined);

function buildObj(src, { copy = [], trim = [], truthy = [], bool = [] } = {}) {
  const out = {};
  for (const k of copy) if (src && src[k] !== undefined) out[k] = src[k];
  for (const k of trim) if (src?.[k] !== undefined && String(src[k]).trim() !== '') out[k] = String(src[k]).trim();
  for (const k of truthy) if (src?.[k]) out[k] = String(src[k]).trim();
  for (const k of bool) if (typeof src?.[k] === 'boolean') out[k] = src[k];
  return out;
}

// Relay gate, hop-ceiling & Needs You inbox
export const setChannelRelayMode = (channel, relayMode) =>
  patch(`/api/channels/${enc(channel || 'general')}/relay-mode`, { relay_mode: String(relayMode || '').toLowerCase() === 'review' ? 'review' : 'auto' });
export const getPendingRelays = (opts = {}) =>
  get('/api/relays', { status: opts.status || 'pending', channel: opts.channel, workspace_id: opts.workspace_id });
export const approveRelay = (id, editedBody) =>
  post(`/api/relays/${enc(id)}/approve`, editedBody !== undefined ? { edited_body: String(editedBody) } : {});
export const dropRelay = (id) => post(`/api/relays/${enc(id)}/drop`);
export const resumeHopCeiling = ({ channel, seq, agent } = {}) =>
  post('/api/runners/resume-hop', { channel: String(channel || 'general'), seq: Number(seq), agent: String(agent || '') });
export const getNeedsYou = (opts = {}) =>
  get('/api/needs-you', { workspace_id: opts.workspace_id, channel: opts.channel, refresh: opts.refresh || undefined });

// GitHub Issues / PRs & worktrees
const GH_LIST_KEYS = ['workspace', 'channel', 'repo', 'state', 'limit'];
export const getGitHubIssues = (opts = {}) => get('/api/git/issues', buildObj(opts, { copy: GH_LIST_KEYS }));
export const getGitHubPrs = (opts = {}) => get('/api/git/prs', buildObj(opts, { copy: GH_LIST_KEYS }));
export const getPrFeedback = (num, opts = {}) =>
  get(`/api/git/prs/${enc(num)}/feedback`, { ...buildObj(opts, { copy: ['workspace', 'channel', 'repo'] }), review: opts.review ? '1' : undefined });
export const startIssueWorktree = (num, payload = {}) => post(`/api/git/issues/${enc(num)}/worktree`, payload);
export const sendPrFeedback = (num, payload = {}) => post(`/api/git/prs/${enc(num)}/send-feedback`, payload);

// Multiplayer teammate invites & claim worktrees
export const listInvites = () => get('/api/invites');
export const revokeInvite = (id) => del(`/api/invites/${enc(id)}`);
export const runClaimInWorktree = (id, payload = {}) =>
  post(`/api/claims/${enc(id)}/worktree`, buildObj(payload, { truthy: ['agent', 'base_branch', 'channel', 'workspace_id'] }));

export function createInvite({ handle, display_name, ttl_hours } = {}) {
  const payload = { handle: String(handle || '').trim(), ...buildObj({ display_name }, { trim: ['display_name'] }) };
  if (ttl_hours === null || ttl_hours === '' || ttl_hours === 0 || ttl_hours === '0') {
    payload.ttl_hours = 0;
  } else if (ttl_hours !== undefined) {
    const hours = Number(ttl_hours);
    if (Number.isFinite(hours) && hours >= 0) payload.ttl_hours = hours;
  }
  return post('/api/invites', payload);
}

// Remote access, quick HTTPS tunnel, QR pairing & encrypted Web Push
export const getRemoteAccess = () => get('/api/remote-access');
export const updateRemoteOrigins = (payload = {}) =>
  post('/api/remote-access/origins', buildObj(payload, { bool: ['enableChatGPT'], trim: ['addOrigin', 'removeOrigin'] }));
export const startRemoteTunnel = (provider = 'cloudflared') => post('/api/remote-access/tunnel/start', { provider });
export const stopRemoteTunnel = () => post('/api/remote-access/tunnel/stop', {});
export const createRemotePairCode = (baseUrl = '') => post('/api/remote-access/pair-code', baseUrl ? { baseUrl } : {});
export const getWebPushStatus = () => get('/api/push/status');
export const subscribeWebPush = (subscription, label = '') => post('/api/push/subscribe', { subscription, label });
export const unsubscribeWebPush = (endpoint = '') => post('/api/push/unsubscribe', endpoint ? { endpoint } : {});
export const sendTestWebPush = () => post('/api/push/test', {});

// Headless CDP browser preview
export const getBrowserStatus = () => get('/api/browser/status');
export const getBrowserScreenshot = () => get('/api/browser/screenshot');
export const getBrowserConsole = () => get('/api/browser/console');
export const closeBrowserPreview = () => post('/api/browser/close');

export function openBrowserPreview({ url, viewport, allowRemote } = {}) {
  const body = { url: String(url || '').trim(), ...buildObj({ allowRemote }, { bool: ['allowRemote'] }) };
  if (viewport && typeof viewport === 'object') {
    const w = Number(viewport.width);
    const h = Number(viewport.height);
    if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) body.viewport = { width: Math.round(w), height: Math.round(h) };
  }
  return post('/api/browser/open', body);
}

export function inspectBrowserAt(xOrCoords, maybeY) {
  const isObj = typeof xOrCoords === 'object' && xOrCoords !== null;
  const x = Number(isObj ? xOrCoords.x : xOrCoords);
  const y = Number(isObj ? xOrCoords.y : maybeY);
  return post('/api/browser/inspect', { x: Number.isFinite(x) ? Math.round(x) : 0, y: Number.isFinite(y) ? Math.round(y) : 0 });
}

export function clickBrowserPreview({ selector, x, y } = {}) {
  const body = buildObj({ selector }, { trim: ['selector'] });
  if (x !== undefined && y !== undefined && Number.isFinite(Number(x)) && Number.isFinite(Number(y))) {
    body.x = Math.round(Number(x));
    body.y = Math.round(Number(y));
  }
  return post('/api/browser/click', body);
}

export const typeBrowserPreview = ({ selector, text, clear, submit } = {}) =>
  post('/api/browser/type', { selector: String(selector || '').trim(), text: String(text ?? ''), ...buildObj({ clear, submit }, { bool: ['clear', 'submit'] }) });

export function sendBrowserToChat(payload = {}) {
  const body = {
    channel: String(payload?.channel || 'general').trim() || 'general',
    ...buildObj(payload, { trim: ['note'], bool: ['includeScreenshot'] }),
  };
  if (payload?.to !== undefined && payload.to !== null && payload.to !== '') {
    if (Array.isArray(payload.to)) {
      const cleaned = payload.to.map(cleanHandle).filter(Boolean);
      if (cleaned.length) body.to = cleaned;
    } else {
      const cleaned = cleanHandle(payload.to);
      if (cleaned) body.to = cleaned;
    }
  }
  if (payload?.element && typeof payload.element === 'object') body.element = payload.element;
  if (Array.isArray(payload?.annotations)) body.annotations = payload.annotations;
  if (typeof payload?.annotatedImageDataUrl === 'string' && payload.annotatedImageDataUrl.trim() !== '') {
    body.annotatedImageDataUrl = payload.annotatedImageDataUrl;
  }
  return post('/api/browser/send-to-chat', body);
}

// Onboarding, usage windows & approval-gated Computer Use
export const getOnboardingStatus = () => get('/api/onboarding/status');
export const onboardingConnectAll = (payload = {}) => post('/api/onboarding/connect-all', buildObj(payload, { bool: ['includeLockGuards'] }));
export const dismissOnboarding = () => post('/api/onboarding/dismiss');
export const getUsageWindows = (opts = {}) => get('/api/usage/windows', { workspace_id: opts?.workspace_id });
export const getComputerUseStatus = () => get('/api/computer/status');
export const toggleComputerUse = ({ enabled, requireApprovalForRead } = {}) =>
  post('/api/computer/toggle', { enabled: Boolean(enabled), ...buildObj({ requireApprovalForRead }, { bool: ['requireApprovalForRead'] }) });
export const getComputerApprovals = () => get('/api/computer/approvals');
export const getComputerAudit = (opts = {}) => get('/api/computer/audit', { limit: opts?.limit });

export function decideComputerApproval(id, decisionOrOpts = {}, maybeNote) {
  const opts = typeof decisionOrOpts === 'string' ? { decision: decisionOrOpts, note: maybeNote } : decisionOrOpts && typeof decisionOrOpts === 'object' ? decisionOrOpts : {};
  const decision = String(opts.decision || '').trim().toLowerCase() === 'approve' ? 'approve' : 'deny';
  return post(`/api/computer/approvals/${enc(id)}`, { decision, ...buildObj(opts, { trim: ['note'] }) });
}

// Project config, multi-repo discovery, git status/diff & portable handoff
const WS_KEYS = ['workspace', 'workspace_id', 'cwd'];
export const getProjectConfig = (opts = {}) => get('/api/project-config', buildObj(opts, { copy: WS_KEYS }));
export const initProjectConfig = (payload = {}) =>
  post('/api/project-config/init', buildObj(payload, { bool: ['dryRun', 'overwrite'], trim: ['workspace', 'cwd'] }));
export const getWorkspaceRepos = (opts = {}) => get('/api/workspaces/repos', buildObj(opts, { copy: WS_KEYS }));
export const getGitStatus = (opts = {}) =>
  get('/api/git/status', { ...buildObj(opts, { copy: ['channel', ...WS_KEYS] }), repo: trimOpt(opts?.repo) });
export const getGitDiff = (opts = {}) =>
  get('/api/git/diff', {
    ...buildObj(opts, { copy: ['scope', 'file', 'base', 'channel', ...WS_KEYS] }),
    from: opts?.from ?? opts?.fromRef,
    to: opts?.to ?? opts?.toRef,
    repo: trimOpt(opts?.repo),
  });

export function handoffAgentRun(payload = {}, { preview = false } = {}) {
  const body = { to_agent: cleanHandle(payload?.to_agent), ...buildObj(payload, { trim: ['channel', 'prompt'] }) };
  if (payload?.from_agent !== undefined && String(payload.from_agent).trim() !== '') body.from_agent = cleanHandle(payload.from_agent);
  const maxChars = Number(payload?.max_chars);
  if (payload?.max_chars !== undefined && Number.isFinite(maxChars) && maxChars > 0) body.max_chars = Math.round(maxChars);
  for (const k of ['reply_to', 'context_id', 'compact', 'include_work']) if (payload[k] != null) body[k] = payload[k];
  return post(preview ? '/api/runner/handoff/preview' : '/api/runner/handoff', body);
}
