// Pure daily-driver UX helpers (draft persistence, window title badges, textarea sizing,
// ArrowUp last-message lookup, safe 2-step delete arming) — unit-testable under Node.
import { mentionPattern, mentionText } from './mentions.js';

export const DRAFTS_STORAGE_KEY = 'ahub_drafts_v1';
export const LAST_READ_STORAGE_KEY = 'ahub_last_read_v1';
export const UNREAD_SINCE_STORAGE_KEY = 'ahub_unread_since_v1';
export const SEEN_MENTIONS_STORAGE_KEY = 'ahub_seen_mentions_v1';
export const MUTED_STORAGE_KEY = 'ahub_muted_v1';
export const ACTIVE_WORKSPACE_STORAGE_KEY = 'ahub_workspace_v1';
export const WORKSPACE_MODE_STORAGE_KEY = 'ahub_workspace_mode_v1';
export const RIGHT_PANEL_WIDTH_STORAGE_KEY = 'ahub_right_panel_w_v1';
export const SPLIT_MODE_STORAGE_KEY = 'ahub_split_mode_v1';
export const DESKTOP_SHELL_SESSION_KEY = 'ahub_desktop_shell_v1';

const MAX_SAVED_CHANNELS = 80;
const MAX_DRAFT_LENGTH = 12000;
const MAX_TRACKED_READ_CHANNELS = 160;
const SPLIT_MODES = new Set(['off', 'diff', 'terminal', 'room']);
const NON_WAKEABLE = new Set(['system', 'all', 'everyone', 'team', '*']);
const LIVE_RUN_STATUSES = new Set(['running', 'queued', 'starting', 'awaiting_approval']);
const WAKE_ACTIVE_PHASES = new Set(['grace', 'waking', 'failed']);

const low = (v) => String(v || '').trim().toLowerCase();
const asArr = (v) => (Array.isArray(v) ? v : []);
const isObj = (v) => Boolean(v && typeof v === 'object');
const safe = (fn, fb = null) => { try { return fn(); } catch { return fb; } };
const readStore = (s, key) => (typeof s?.getItem === 'function' ? safe(() => s.getItem(key)) : null);
const writeStore = (s, key, val) => { if (typeof s?.setItem === 'function') safe(() => s.setItem(key, String(val))); };
const persist = (s, key, val) => { writeStore(s, key, val); return val; };
const readJson = (s, key, fb = null) => { const raw = readStore(s, key); return raw ? safe(() => JSON.parse(raw), fb) : fb; };
const readPlainObj = (s, key) => { const p = readJson(s, key); return isObj(p) && !Array.isArray(p) ? p : null; };
const writeJson = (s, key, val, empty = false) => {
  if (typeof s?.setItem !== 'function') return;
  safe(() => (empty && typeof s.removeItem === 'function' ? s.removeItem(key) : s.setItem(key, JSON.stringify(val))));
};
const putCapped = (obj, k, v, max) => {
  delete obj[k];
  obj[k] = v;
  const keys = Object.keys(obj);
  while (keys.length > max) delete obj[keys.shift()];
};
const hasEntry = (col, key) => (col instanceof Set ? col.has(key) : Array.isArray(col) ? col.includes(key) : false);
const handleOf = (item) => String((isObj(item) ? (item.id ?? item.agent_id ?? item.agent ?? '') : item) || '').trim().replace(/^@/, '').toLowerCase();
const normHandles = (arr) => (Array.isArray(arr) ? [...new Set(arr.map(handleOf).filter(Boolean))] : []);
const channelOf = (ch, roster, reach) => String(ch || roster?.channel || reach?.channel_roster?.channel || '').trim();
const pickRoster = (channelRoster, reachability, ch) => {
  const ok = (r) => r && (!ch || !r.channel || r.channel === ch);
  return ok(channelRoster) ? channelRoster : ok(reachability?.channel_roster) ? reachability.channel_roster : null;
};

export function loadWorkspaceMode(storage, { preset = 'general' } = {}) {
  const saved = low(readStore(storage, WORKSPACE_MODE_STORAGE_KEY));
  if (saved === 'simple' || saved === 'full') return saved;
  if (low(preset || 'general') === 'security') return 'full';
  return readStore(storage, 'ahub_claims_view') || readStore(storage, LAST_READ_STORAGE_KEY) ? 'full' : 'simple';
}
export const saveWorkspaceMode = (storage, mode) =>
  persist(storage, WORKSPACE_MODE_STORAGE_KEY, low(mode) === 'full' ? 'full' : 'simple');

export function scopeChannelKey(channel, workspaceId = 'default') {
  const ch = String(channel || '').trim();
  if (!ch) return '';
  const ws = low(workspaceId) || 'default';
  return ws === 'default' || ch.startsWith('ws:') || ch.startsWith(`${ws}__`) ? ch : `ws:${ws}:${ch}`;
}
export function loadActiveWorkspace(storage, fallback = 'default') {
  const raw = low(readStore(storage, ACTIVE_WORKSPACE_STORAGE_KEY));
  return raw && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(raw) ? raw : fallback;
}
export const saveActiveWorkspace = (storage, workspaceId) =>
  persist(storage, ACTIVE_WORKSPACE_STORAGE_KEY, low(workspaceId) || 'default');

export function getChannelDraft(drafts = {}, channel = '', workspaceId = 'default') {
  const key = scopeChannelKey(channel, workspaceId);
  const val = key && drafts?.[key];
  return typeof val === 'string' ? val : typeof val?.text === 'string' ? val.text : '';
}
export const isBlindDraft = (drafts, channel, workspaceId = 'default') =>
  drafts?.[scopeChannelKey(channel, workspaceId)]?.blind === true;
export function getLastRead(lastReadMap = {}, channel = '', workspaceId = 'default') {
  const key = scopeChannelKey(channel, workspaceId);
  return key ? Number(lastReadMap?.[key] || 0) : 0;
}
export function isChannelMuted(mutedSet, channel = '', workspaceId = 'default') {
  const key = scopeChannelKey(channel, workspaceId);
  return Boolean(key && hasEntry(mutedSet, key));
}

export function formatWindowTitle({ hubName = 'Agent Hub', approvals = 0, unread = 0 } = {}) {
  const base = String(hubName || 'Agent Hub').trim() || 'Agent Hub';
  const ap = Math.max(0, Number(approvals) || 0);
  const count = Math.max(0, Number(unread) || 0);
  if (ap > 0 && count > 0) return `(!${ap} · ${count}) ${base}`;
  if (ap > 0) return `(!${ap}) ${base}`;
  return count > 0 ? `(${count}) ${base}` : base;
}

export function loadDrafts(storage) {
  const out = {};
  for (const [k, v] of Object.entries(readPlainObj(storage, DRAFTS_STORAGE_KEY) || {})) {
    const blind = v?.blind === true;
    const text = blind ? v.text : v;
    if (!k || typeof text !== 'string' || !text.trim()) continue;
    const clipped = text.slice(0, MAX_DRAFT_LENGTH);
    out[k] = blind ? { text: clipped, blind: true } : clipped;
  }
  return out;
}
export function saveChannelDraft(storage, channel, text, workspaceId = 'default', { blind = false } = {}) {
  const ch = scopeChannelKey(channel, workspaceId);
  const drafts = loadDrafts(storage);
  if (!ch) return drafts;
  const val = String(text ?? '');
  if (val.trim()) {
    const clipped = val.slice(0, MAX_DRAFT_LENGTH);
    putCapped(drafts, ch, blind ? { text: clipped, blind: true } : clipped, MAX_SAVED_CHANNELS);
  } else {
    delete drafts[ch];
  }
  writeJson(storage, DRAFTS_STORAGE_KEY, drafts, Object.keys(drafts).length === 0);
  return drafts;
}

export function computeTextareaRows(text, { minRows = 2, maxRows = 8, charsPerLine = 72 } = {}) {
  const raw = String(text ?? '');
  if (!raw) return minRows;
  const rows = raw.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);
  return Math.min(maxRows, Math.max(minRows, rows));
}
export function findLastEditableSeq(messages = [], sender = '') {
  const who = low(sender);
  if (!who || !Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m && !m.deleted_at && String(m.sender || '').toLowerCase() === who) return Number(m.seq);
  }
  return null;
}
export function messageMentionsActor(msg, actor) {
  const who = low(actor);
  if (!msg || !who) return false;
  if (msg.meta?.mention_all) return true;
  return [...asArr(msg.mentions), ...asArr(msg.to)].some((id) => {
    const norm = String(id || '').toLowerCase();
    return norm === who || norm === '*' || norm === 'all';
  });
}
export function parseSeqJumpQuery(rawQuery) {
  const m = /^#\s*(\d{1,7})$/.exec(String(rawQuery || '').trim());
  return m ? Number(m[1]) : null;
}
export function isEditableTarget(el) {
  if (!el) return false;
  const tag = String(el.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
}

export function loadLastRead(storage) {
  const out = {};
  for (const [k, v] of Object.entries(readPlainObj(storage, LAST_READ_STORAGE_KEY) || {})) {
    const n = Number(v);
    if (k && Number.isFinite(n) && n > 0) out[k] = Math.floor(n);
  }
  return out;
}
export function saveLastRead(storage, channel, seq, workspaceId = 'default') {
  const rawCh = String(channel || '').trim();
  const ch = scopeChannelKey(rawCh, workspaceId);
  const n = Math.floor(Number(seq) || 0);
  const map = loadLastRead(storage);
  if (!ch || rawCh === 'all' || n <= 0 || (map[ch] || 0) >= n) return map;
  putCapped(map, ch, n, MAX_TRACKED_READ_CHANNELS);
  writeJson(storage, LAST_READ_STORAGE_KEY, map);
  return map;
}
/** Where unread counting starts in rooms this browser has never opened: the newest message on its first visit. */
export function loadUnreadSince(storage, latestSeq) {
  const saved = readStore(storage, UNREAD_SINCE_STORAGE_KEY);
  if (saved !== null) return Number(saved);
  return persist(storage, UNREAD_SINCE_STORAGE_KEY, Math.max(0, ...Object.values(loadLastRead(storage))) || latestSeq);
}
/** Mentions that were read while an older one in their room was not. The hub cannot tell them apart. */
export const loadSeenMentions = (storage) => asArr(readJson(storage, SEEN_MENTIONS_STORAGE_KEY)).filter(Number.isInteger);
export const saveSeenMentions = (storage, seqs) => writeJson(storage, SEEN_MENTIONS_STORAGE_KEY, [...seqs], seqs.size === 0);
export function findFirstUnreadSeq(messages = [], lastReadSeq = 0, currentActor = '') {
  const cursor = Math.floor(Number(lastReadSeq) || 0);
  if (cursor <= 0 || !Array.isArray(messages) || !messages.length) return null;
  const me = low(currentActor);
  const hit = messages.find(
    (m) => m && !m.deleted_at && Number(m.seq) > cursor && (!me || String(m.sender || '').toLowerCase() !== me),
  );
  return hit ? Number(hit.seq) : null;
}

export function loadMutedChannels(storage) {
  const parsed = readJson(storage, MUTED_STORAGE_KEY);
  return Array.isArray(parsed)
    ? new Set(parsed.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()))
    : new Set();
}
export function toggleMutedChannel(storage, channel, workspaceId = 'default') {
  const rawCh = String(channel || '').trim();
  const ch = scopeChannelKey(rawCh, workspaceId);
  const muted = loadMutedChannels(storage);
  if (!ch || rawCh === 'all') return muted;
  if (muted.has(ch)) muted.delete(ch);
  else muted.add(ch);
  writeJson(storage, MUTED_STORAGE_KEY, [...muted].sort(), muted.size === 0);
  return muted;
}
export function countUnmutedUnread(unreadByChannel = {}, mutedChannels = new Set()) {
  let total = 0;
  for (const [ch, count] of Object.entries(unreadByChannel || {})) {
    if (!hasEntry(mutedChannels, ch)) total += Math.max(0, Number(count) || 0);
  }
  return total;
}

export function loadRightPanelWidth(storage, fallback = 296) {
  const n = Number(readStore(storage, RIGHT_PANEL_WIDTH_STORAGE_KEY));
  return Number.isFinite(n) && n >= 260 && n <= 820 ? Math.round(n) : fallback;
}
export const saveRightPanelWidth = (storage, widthPx) =>
  persist(storage, RIGHT_PANEL_WIDTH_STORAGE_KEY, Math.max(260, Math.min(820, Math.round(Number(widthPx) || 296))));
export function loadSplitMode(storage) {
  const v = String(readStore(storage, SPLIT_MODE_STORAGE_KEY) || '').trim();
  return SPLIT_MODES.has(v) ? v : 'off';
}
export const saveSplitMode = (storage, mode) =>
  persist(storage, SPLIT_MODE_STORAGE_KEY, SPLIT_MODES.has(mode) ? mode : 'off');

export function isDesktopShell(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return false;
  let detected = Boolean(win.__TAURI_INTERNALS__ || win.__TAURI__)
    || safe(() => typeof win.navigator?.userAgent === 'string' && win.navigator.userAgent.includes('AgentHubDesktop'), false)
    || safe(() => typeof win.location?.search === 'string' && new URLSearchParams(win.location.search).get('desktop') === '1', false);
  safe(() => {
    if (detected) writeStore(win.sessionStorage, DESKTOP_SHELL_SESSION_KEY, '1');
    else detected = readStore(win.sessionStorage, DESKTOP_SHELL_SESSION_KEY) === '1';
  });
  return detected;
}

export function extractWakeableMentions(msg, { reachability = null, managed = {}, defaultHuman = 'human' } = {}) {
  if (!msg || msg.deleted_at) return [];
  const senderLow = low(msg.sender);
  const humanLow = low(defaultHuman || 'human');
  const reachById = new Map(asArr(reachability?.agents).filter((a) => a?.id).map((a) => [String(a.id).toLowerCase(), a]));
  const rawTargets = new Set(normHandles([...asArr(msg.mentions), ...asArr(msg.to)]));
  for (const m of mentionText(msg.body).matchAll(mentionPattern())) {
    if (!(m[2] && /[a-z]/i.test(m[2])) && m[1]) rawTargets.add(m[1].toLowerCase());
  }
  const out = [];
  for (const id of rawTargets) {
    if (!id || id === senderLow || id === humanLow || NON_WAKEABLE.has(id)) continue;
    const reach = reachById.get(id) || null;
    if (reach?.named_external && !reach.auto_wake) continue;
    const mEntry = isObj(managed) ? managed[id] : null;
    if (reach?.cli_id || reach?.managed_id || reach?.state === 'auto_wake' || (mEntry && mEntry.config?.enabled !== false)) {
      out.push(reach?.id || id);
    }
  }
  return out;
}

const WORD_BREAK = /[\s#/@:_.,()-]/;
function wordStartIndex(text, word) {
  let at = text.indexOf(word);
  while (at > 0 && !WORD_BREAK.test(text[at - 1])) at = text.indexOf(word, at + 1);
  return at;
}

/**
 * Command palette search. Each word has to appear in the name, start a keyword or start the slash command.
 * An entry with exactly that name comes first.
 * Only when nothing does are the letters matched in order, so "stngs" still finds Settings.
 */
export function rankPaletteItems(items, query) {
  const words = low(query).split(/\s+/).filter(Boolean);
  const name = words.join(' ');
  if (!words.length) return items.filter((it) => !it.searchOnly).map((it) => ({ ...it, matchIndices: [] }));
  const byScore = (a, b) => b.score - a.score;
  const found = [];
  for (const it of items) {
    const label = String(it.label || '').toLowerCase();
    const keywords = `${it.group || ''} ${it.meta || ''} ${it.keywords || ''}`.toLowerCase();
    const command = String(it.meta || '').startsWith('/') ? it.meta.toLowerCase() : '';
    const matchIndices = [];
    let score = label === name ? 50 : 0;
    const hit = words.every((w) => {
      const start = wordStartIndex(label, w);
      // Three letters turn up inside too many words to count there, like "pin" in "opinion".
      const at = start < 0 && w.length > 3 ? label.indexOf(w) : start;
      if (at < 0) {
        const isCommand = command.startsWith(w.startsWith('/') ? w : `/${w}`);
        score += isCommand ? 130 : 20;
        return isCommand || wordStartIndex(keywords, w) >= 0;
      }
      score += (start < 0 ? 100 : 130) - Math.min(at, 20);
      for (let i = at; i < at + w.length; i++) matchIndices.push(i);
      return true;
    });
    if (hit) found.push({ ...it, score, matchIndices });
  }
  if (found.length) return found.sort(byScore);

  const letters = words.join('');
  if (letters.length < 4) return [];
  for (const it of items) {
    const label = String(it.label || '').toLowerCase();
    const matchIndices = [];
    for (let at = -1, i = 0; i < letters.length; i++) {
      at = label.indexOf(letters[i], at + 1);
      if (at < 0) break;
      matchIndices.push(at);
    }
    if (matchIndices.length === letters.length) found.push({ ...it, score: matchIndices[0] - matchIndices.at(-1), matchIndices });
  }
  return found.sort(byScore);
}

export function findUnansweredWakeTargets(
  msg,
  {
    messages = [], liveRuns = [], wakeStatusForSeq = null, reachability = null,
    channelRoster = null, managed = {}, defaultHuman = 'human', currentSender = '',
    nowMs = Date.now(), nudgeDelayMs = 6000, maxAgeMs = 30 * 60 * 1000,
  } = {},
) {
  if (!msg || msg.deleted_at || !msg.seq) return [];
  const senderLow = low(msg.sender);
  const humanLow = low(defaultHuman || 'human');
  const actorLow = low(currentSender);
  const kind = String(msg.kind || '').toLowerCase();
  if (!senderLow || (senderLow !== humanLow && (!actorLow || senderLow !== actorLow)) || kind === 'status' || kind === 'alert') return [];

  const createdMs = Date.parse(msg.created_at || '');
  const ageMs = nowMs - createdMs;
  if (Number.isNaN(createdMs) || ageMs < nudgeDelayMs || ageMs > maxAgeMs) return [];

  const targets = extractWakeableMentions(msg, { reachability, managed, defaultHuman });
  if (!targets.length) return [];

  const seqNum = Number(msg.seq);
  const channel = String(msg.channel || '');
  const inCh = (item) => !channel || !item.channel || item.channel === channel;
  const replied = new Set(
    asArr(messages)
      .filter((o) => o && !o.deleted_at && inCh(o) && (Number(o.seq) > seqNum || Number(o.reply_to) === seqNum))
      .map((o) => low(o.sender)).filter(Boolean),
  );
  for (const id of getBlindRound(msg)?.submitted || []) replied.add(low(id));
  const running = new Set(
    asArr(liveRuns)
      .filter((r) => r?.agent && inCh(r) && LIVE_RUN_STATUSES.has(String(r.status || 'running').toLowerCase()))
      .map((r) => low(r.agent)),
  );
  const wakeEntries = wakeStatusForSeq instanceof Map
    ? [...wakeStatusForSeq.entries()] : isObj(wakeStatusForSeq) ? Object.entries(wakeStatusForSeq) : [];
  const activeWake = new Set(
    wakeEntries.filter(([, v]) => v && WAKE_ACTIVE_PHASES.has(String(v.phase || '').toLowerCase())).map(([k]) => String(k).toLowerCase()),
  );

  const effectiveRoster = pickRoster(channelRoster, reachability, channel);
  const restricted = Boolean(effectiveRoster?.restricted);
  return targets.filter((id) => {
    const idLow = String(id).toLowerCase();
    if (replied.has(idLow) || running.has(idLow) || activeWake.has(idLow)) return false;
    if (!effectiveRoster && !reachability) return true;
    const mEntry = isObj(managed) ? managed[id] || managed[idLow] : null;
    const mem = getAgentChannelMembership(id, {
      channelRoster: effectiveRoster, reachability, channel, role: mEntry?.config?.role || '',
    });
    return mem !== 'kicked' && (!restricted || mem === 'member');
  });
}

function extractAvailableDetails(avail, details, allowedIds) {
  const byId = {};
  if (Array.isArray(avail)) {
    for (const item of avail) {
      const id = isObj(item) ? handleOf(item) : '';
      if (!id || byId[id]) continue;
      byId[id] = {
        id, label: String(item.label || item.display_name || id), state: String(item.state || ''),
        membership: String(item.membership || 'default'), online: typeof item.online === 'boolean' ? item.online : null,
        status: String(item.status || ''), external_app: Boolean(item.external_app),
        managed: Boolean(item.managed), auth_paused: Boolean(item.auth_paused), last_seen: item.last_seen || null,
      };
    }
    if (Object.keys(byId).length) return byId;
  }
  if (!isObj(details)) return null;
  const allowed = allowedIds ? new Set(allowedIds) : null;
  for (const [k, v] of Object.entries(details)) {
    const id = isObj(v) ? handleOf(k) : '';
    if (id && (!allowed || allowed.has(id))) byId[id] = { ...v, id };
  }
  return Object.keys(byId).length ? byId : null;
}

export function normalizeChannelRoster(raw, fallbackChannel = '') {
  const available = Array.isArray(raw?.available) ? normHandles(raw.available) : null;
  const rawOffline = raw?.offline_count;
  return {
    channel: String(raw?.channel || fallbackChannel || '').trim(),
    workspace_id: String(raw?.workspace_id || '').trim() || 'default',
    restricted: Boolean(raw?.restricted),
    members: normHandles(raw?.members),
    kicked: normHandles(raw?.kicked),
    effective_all: Array.isArray(raw?.effective_all) ? normHandles(raw.effective_all) : null,
    available,
    available_details: extractAvailableDetails(raw?.available, raw?.available_details, available),
    offline_count: typeof rawOffline === 'number' && Number.isFinite(rawOffline) && rawOffline >= 0 ? Math.floor(rawOffline) : null,
  };
}

export function getAgentChannelMembership(
  agentId,
  { channelRoster = null, reachability = null, channel = '', agent = null, role = '' } = {},
) {
  const idLow = handleOf(agentId);
  if (!idLow) return 'default';
  const roleLow = low(role || agent?.metadata?.role);
  const ch = channelOf(channel, channelRoster, reachability);
  if (ch && Array.isArray(agent?.metadata?.excluded_channels) && agent.metadata.excluded_channels.includes(ch)) return 'kicked';
  const effectiveRaw = pickRoster(channelRoster, reachability, ch);
  if (effectiveRaw) {
    const roster = normalizeChannelRoster(effectiveRaw, ch);
    if (roster.kicked.includes(idLow)) return 'kicked';
    if (roster.members.includes(idLow)) return 'member';
    return roleLow && roleLow !== idLow && roster.kicked.includes(roleLow) ? 'kicked' : 'default';
  }
  const mem = asArr(reachability?.agents).find((r) => r?.id && String(r.id).toLowerCase() === idLow)?.membership;
  return mem === 'kicked' || mem === 'member' ? mem : 'default';
}

export function isAgentInChannelRoom(
  agentId,
  { channelRoster = null, reachability = null, channel = '', agent = null, role = '', isColdCli = false } = {},
) {
  const ch = channelOf(channel, channelRoster, reachability);
  const effectiveRaw = pickRoster(channelRoster, reachability, ch);
  const mem = getAgentChannelMembership(agentId, { channelRoster: effectiveRaw, reachability, channel: ch, agent, role });
  if (mem === 'kicked') return false;
  return effectiveRaw?.restricted || isColdCli ? mem === 'member' : true;
}

export { SLASH_COMMANDS, matchSlashCommands, parseSlashCommand } from './slash.js';

export function getBlindRound(msg) {
  const raw = msg?.meta?.blind_round;
  if (!isObj(raw)) return null;
  const id = String(raw.id || '').trim();
  const targets = normHandles(raw.targets);
  if (!id || targets.length < 2) return null;
  return {
    id, targets, submitted: normHandles(raw.submitted),
    status: String(raw.status || 'sealed').toLowerCase() === 'revealed' ? 'revealed' : 'sealed',
    created_at: raw.created_at || null, revealed_at: raw.revealed_at || null, revealed_by: raw.revealed_by || null,
  };
}
export const getCompareTargets = (msg) => getBlindRound(msg)?.targets || normHandles(msg?.meta?.compare?.agents);
export function buildBlindCrosscheckPrompt(targets = []) {
  const list = normHandles(Array.isArray(targets) ? targets : String(targets || '').split(','));
  const lead = list.length ? `${list.map((t) => `@${t}`).join(' ')} ` : '';
  return `${lead}Compare the blind answers above, call out where you disagree, and check which reasoning holds.`;
}

export function mergeBlindRoundIntoMessages(messages = [], payload = {}, { revealed = false } = {}) {
  const valid = (m) => Boolean(m && Number(m.seq) > 0);
  const prompt = valid(payload?.prompt) ? payload.prompt : null;
  const replyList = Array.isArray(payload?.replies) ? payload.replies.filter(valid) : valid(payload?.reply) ? [payload.reply] : [];
  const rawRound = payload?.round || prompt?.meta?.blind_round || null;
  const roundId = String(rawRound?.id || payload?.round_id || payload?.id || '').trim();
  const isRev = (r) => String(r?.status || '').toLowerCase() === 'revealed';
  const isRevealed = Boolean(revealed || payload?.revealed || isRev(rawRound) || isRev(prompt?.meta?.blind_round));
  const bySeq = new Map([...(prompt ? [[Number(prompt.seq), prompt]] : []), ...replyList.map((r) => [Number(r.seq), r])]);

  let changed = false;
  const next = asArr(messages).map((m) => {
    if (!m) return m;
    const seqNum = Number(m.seq);
    if (bySeq.has(seqNum)) {
      changed = true;
      const incoming = bySeq.get(seqNum);
      if (prompt && seqNum === Number(prompt.seq) && replyList.length > Number(incoming.reply_count || 0)) {
        return { ...incoming, reply_count: Math.max(Number(incoming.reply_count || 0), replyList.length) };
      }
      return incoming;
    }
    if (roundId && m.meta?.blind_round?.id === roundId) {
      changed = true;
      const nextRound = { ...m.meta.blind_round, ...(isObj(rawRound) ? rawRound : {}), ...(isRevealed ? { status: 'revealed' } : {}) };
      const replyCount = Math.max(Number(m.reply_count || 0), replyList.length, asArr(nextRound.submitted).length);
      return { ...m, reply_count: replyCount, meta: { ...m.meta, blind_round: nextRound } };
    }
    if (roundId && isRevealed && m.meta?.blind_round_id === roundId && m.meta?.blind_sealed === true) {
      changed = true;
      return { ...m, meta: { ...m.meta, blind_sealed: false } };
    }
    return m;
  });

  return { messages: next, changed, roundId, promptSeq: prompt ? Number(prompt.seq) : null };
}

export function formatLeaseExpiry(expiresAt, nowMs = Date.now()) {
  if (expiresAt === null || expiresAt === undefined || expiresAt === '') return { text: 'No expiry', tone: 'neutral' };
  const expMs = typeof expiresAt === 'number'
    ? expiresAt : expiresAt instanceof Date ? expiresAt.getTime() : Date.parse(String(expiresAt).trim());
  if (!Number.isFinite(expMs)) return { text: 'No expiry', tone: 'neutral' };
  const diffMs = expMs - (Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now());
  if (diffMs <= 0) return { text: 'Expired', tone: 'expired' };
  const mins = Math.floor(diffMs / 60000);
  if (diffMs < 15 * 60000) return { text: `Expires in ${Math.max(1, mins)}m`, tone: 'soon' };
  if (diffMs < 60 * 60000) return { text: `Expires in ${mins}m`, tone: 'ok' };
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  return { text: rem === 0 ? `Expires in ${hours}h` : `Expires in ${hours}h ${rem}m`, tone: 'ok' };
}
export const isActiveClaim = (claim) =>
  claim?.status === 'active' && !claim.expired && formatLeaseExpiry(claim.expires_at).tone !== 'expired';
