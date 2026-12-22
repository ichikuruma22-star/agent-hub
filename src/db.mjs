import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MAX_GALLERY_BYTES, MAX_SCREENSHOTS, MAX_SCREENSHOT_BYTES } from './public/assets/chat-images.js';
import { looksLikeSecret, redactSecrets } from './runners/schema.mjs';
import {
  DEFAULT_ALIASES,
  deterministicAgentColor,
  extractMentions,
  normalizeAgent,
  normalizeChannel,
  nowIso,
  timingSafeTokenEqual,
} from './config.mjs';

const GLOB_META_RE = /[*?[\]{}]/;
const PRIORITY_RANK = { urgent: 0, high: 1, medium: 2, low: 3 };
const VALID_PRIORITIES = new Set(['urgent', 'high', 'medium', 'low']);
const VALID_CLAIM_STATUSES = new Set(['active', 'done', 'released', 'blocked']);
export const USER_PROFILE_CHAR_CAP = 1500;
export const WORKSPACE_MEMORY_CHAR_CAP = 2500;
export const SOUL_PROFILE_CHAR_CAP = 4000;
const HUMAN_INVITE_HANDLE_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/i;
const HUMAN_INVITE_TOKEN_RE = /^ahinv_[a-f0-9]{20,120}$/i;
const RESERVED_HUMAN_INVITE_HANDLES = new Set(['human', 'owner', 'system', 'all', 'admin', 'everyone', 'here', 'bot']);
const RESERVED_ROSTER_IDS = new Set(['system', 'all', 'everyone', 'team']);
export const DEFAULT_FILE_LEASE_TTL_MINUTES = 60;
export const LEASE_RENEW_FLOOR_MINUTES = 30;
const LIVE_LEASE_AGENT_STATUSES = new Set(['online', 'working', 'busy', 'waiting', 'listening']);
const SCREENSHOT_MIME_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const PROPOSAL_DECISION_MAP = {
  approve: 'approved', approved: 'approved',
  changes: 'changes_requested', request_changes: 'changes_requested',
  'request-changes': 'changes_requested', changes_requested: 'changes_requested',
  reject: 'rejected', rejected: 'rejected', deny: 'rejected', denied: 'rejected',
};
const BACKUP_SQLITE_RE = /^[a-zA-Z0-9._-]+\.sqlite$/;
const AUTOMATION_TRIGGERS = ['cron', 'file_watch', 'hook', 'webhook', 'manual'];
const INVITE_COLS = 'id, handle, display_name, created_by, created_at, expires_at, revoked_at, last_used_at';
const HUB_SCHEMA_VERSION = 4303;
const SCHEMA_VER_META_KEY = `schema_ver_v${HUB_SCHEMA_VERSION}`;

const normWsFilter = (raw) => {
  const s = String(raw || '').trim().toLowerCase();
  return s && s !== 'all' ? s : null;
};
const normWsId = (raw, fallback = 'default') => String(raw || '').trim().toLowerCase() || fallback;
const clampLimit = (v, def, max, min = 1) => Math.max(min, Math.min(Number(v) || def, max));
const sha256Hex = (val) => crypto.createHash('sha256').update(val).digest('hex');
const isoAfterMin = (mins) => new Date(Date.now() + mins * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const toSet = (v) => (v instanceof Set ? v : new Set(v || []));
const sqlPlaceholders = (n) => Array(n).fill('?').join(',');
const pushMap = (map, key, val) => {
  let list = map.get(key);
  if (!list) { list = []; map.set(key, list); }
  list.push(val);
};
export const blindVisibleSql = (a) =>
  `(instr(${a}.meta_json, 'blind_sealed') = 0 OR NOT json_valid(${a}.meta_json) OR COALESCE(json_extract(${a}.meta_json, '$.blind_sealed'), 0) = 0)`;
const interruptedCaseSql = (a) =>
  `CASE WHEN instr(${a}.meta_json, '"managed"') > 0 AND json_valid(${a}.meta_json)
    AND json_extract(${a}.meta_json, '$.managed') = 1
    AND json_extract(${a}.meta_json, '$.status') IN ('error', 'interrupted')
    THEN 1 ELSE 0 END`;

function readRegularFileSafe(filePath, { maxBytes = 0, encoding = null, sliceChars = 0 } = {}) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const st = fs.fstatSync(fd);
    if (!st.isFile() || (maxBytes > 0 && st.size > maxBytes)) return null;
    const data = encoding ? fs.readFileSync(fd, encoding) : fs.readFileSync(fd);
    return encoding && sliceChars > 0 ? data.slice(0, sliceChars) : data;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function retryFsOp(fn, attempts = 3) {
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    try {
      return fn();
    } catch (err) {
      lastErr = err;
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(err?.code) || i + 1 >= attempts) throw lastErr;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (i + 1));
    }
  }
  throw lastErr;
}

function ftsTriggersSql(table, fts, rowidCol, cols, { tokenize = 'unicode61', prefix = fts, updateCols = null, includeUpdate = true } = {}) {
  const colList = cols.join(', ');
  const newVals = cols.map((c) => `new.${c}`).join(', ');
  const oldVals = cols.map((c) => `old.${c}`).join(', ');
  const au = includeUpdate
    ? `CREATE TRIGGER IF NOT EXISTS ${prefix}_au AFTER UPDATE${updateCols ? ` OF ${updateCols}` : ''} ON ${table} BEGIN
        INSERT INTO ${fts}(${fts}, rowid, ${colList}) VALUES ('delete', old.${rowidCol}, ${oldVals});
        INSERT INTO ${fts}(rowid, ${colList}) VALUES (new.${rowidCol}, ${newVals});
      END;`
    : '';
  return `
    CREATE VIRTUAL TABLE IF NOT EXISTS ${fts} USING fts5(
      ${colList}, content='${table}', content_rowid='${rowidCol}', tokenize='${tokenize}'
    );
    CREATE TRIGGER IF NOT EXISTS ${prefix}_ai AFTER INSERT ON ${table} BEGIN
      INSERT INTO ${fts}(rowid, ${colList}) VALUES (new.${rowidCol}, ${newVals});
    END;
    CREATE TRIGGER IF NOT EXISTS ${prefix}_ad AFTER DELETE ON ${table} BEGIN
      INSERT INTO ${fts}(${fts}, rowid, ${colList}) VALUES ('delete', old.${rowidCol}, ${oldVals});
    END;
    ${au}
  `;
}

function threadIndexInsertSql({ replace = false, scopeWhere = '' } = {}) {
  return `
    INSERT ${replace ? 'OR REPLACE ' : ''}INTO thread_index (root_seq, channel, latest_seq, replies, pending_seq, interrupted)
    SELECT a.root, a.channel, a.latest, a.replies, a.pending, ${interruptedCaseSql('lm')}
    FROM (
      SELECT COALESCE(m.reply_to, m.seq) AS root, m.channel, MAX(m.seq) AS latest,
             COUNT(m.reply_to) AS replies, MAX(CASE WHEN m.proposal_status = 'pending' THEN m.seq END) AS pending
      FROM messages m
      WHERE ${scopeWhere ? `${scopeWhere} AND ` : ''}m.deleted_at IS NULL AND ${blindVisibleSql('m')}
      GROUP BY COALESCE(m.reply_to, m.seq), m.channel
    ) a
    JOIN messages lm ON lm.seq = a.latest;
  `;
}

function threadIndexRebuildTriggerBody(ref) {
  const root = `COALESCE(${ref}.reply_to, ${ref}.seq)`;
  return `
    DELETE FROM thread_index WHERE root_seq = ${root} AND channel = ${ref}.channel;
    ${threadIndexInsertSql({
      scopeWhere: `(m.seq = ${root} OR m.reply_to = ${root}) AND COALESCE(m.reply_to, m.seq) = ${root} AND m.channel = ${ref}.channel`,
    })}
  `;
}

const BLIND_ROUND_PRED = `deleted_at IS NULL AND instr(meta_json, '"blind_round"') > 0 AND json_valid(meta_json)`;
const BLIND_REPLY_PRED = `deleted_at IS NULL AND instr(meta_json, '"blind_round_id"') > 0 AND json_valid(meta_json)`;
const T_STR = "TEXT NOT NULL DEFAULT ''";
const T_INT0 = 'INTEGER NOT NULL DEFAULT 0';
const T_ARR = "TEXT NOT NULL DEFAULT '[]'";
const T_WS = "TEXT NOT NULL DEFAULT 'default'";

const idxSql = (defs) => defs.map(([name, def]) => `CREATE INDEX IF NOT EXISTS ${name} ON ${def};`).join('\n');

function createWhere() {
  const conds = [];
  const params = [];
  return {
    conds,
    params,
    and(sql, ...vals) { conds.push(sql); params.push(...vals); },
    eq(col, val) { if (val != null) { conds.push(`${col} = ?`); params.push(val); } },
    sql(prefix = 'WHERE ') { return conds.length ? `${prefix}${conds.join(' AND ')}` : ''; },
  };
}

const CLAIMS_TABLE_COLS_SQL = `
  id INTEGER PRIMARY KEY AUTOINCREMENT, scope_key TEXT NOT NULL, contest ${T_STR},
  target TEXT NOT NULL, owner TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
  summary ${T_STR}, notes ${T_STR}, expires_at TEXT, file_path ${T_STR}, content_hash ${T_STR},
  workspace_id ${T_WS}, paths_json ${T_ARR}, mode TEXT NOT NULL DEFAULT 'exclusive',
  depends_on_json ${T_ARR}, priority TEXT NOT NULL DEFAULT 'medium', worktree ${T_STR},
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(workspace_id, scope_key)
`;

const FINDINGS_TABLE_COLS_SQL = `
  id INTEGER PRIMARY KEY AUTOINCREMENT, dedupe_key TEXT, contest TEXT NOT NULL,
  ext_id ${T_STR}, kind TEXT NOT NULL DEFAULT 'note', title TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info', status TEXT NOT NULL DEFAULT 'draft', owner ${T_STR},
  root_cause ${T_STR}, files_json ${T_ARR}, tags_json ${T_ARR}, prior_art_checked ${T_STR},
  notes ${T_STR}, workspace_id ${T_WS}, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(workspace_id, dedupe_key)
`;
const FINDING_UPDATE_SET = `
  contest = ?, ext_id = ?, kind = ?, title = ?, severity = ?, status = ?, owner = ?,
  root_cause = ?, files_json = ?, tags_json = ?, prior_art_checked = ?, notes = ?, updated_at = ?
`;
const AUTO_UPDATE_PROVIDERS = ['claude', 'codex', 'antigravity'];
const HUB_SETTINGS_DEFAULTS = {
  hubName: '', defaultHuman: '', defaultApprovalMode: 'ask', maxHops: null,
  autoUpdateClis: false, autoUpdateIntervalHours: 24, autoUpdateProviders: AUTO_UPDATE_PROVIDERS,
  lastCliUpdateCheckAt: null, cliUpdateLog: [], ramGuardMode: 'balanced', keepAwake: false,
};

const MIGRATION_COLUMNS = [
  ['agents', [['color', T_STR], ['client', T_STR]]],
  ['channels', [
    ['archived', T_INT0], ['workspace_id', T_WS], ['display_name', T_STR],
    ['members_restricted', T_INT0], ['auto_notify', T_INT0], ['relay_mode', "TEXT NOT NULL DEFAULT 'auto'"],
    ['kind', "TEXT NOT NULL DEFAULT 'main'"], ['parent_channel', T_STR],
    ['merged_into', T_STR], ['merged_seq', 'INTEGER'], ['merged_at', 'TEXT'],
  ]],
  ['messages', [
    ['pinned', T_INT0], ['edited_at', 'TEXT'], ['deleted_at', 'TEXT'], ['ack_required', T_INT0],
    ['delivery_mode', "TEXT NOT NULL DEFAULT 'steer'"], ['proposal_status', 'TEXT'],
    ['proposal_decided_by', 'TEXT'], ['proposal_decision_note', 'TEXT'], ['proposal_decided_at', 'TEXT'],
  ]],
  ['claims', [
    ['expires_at', 'TEXT'], ['file_path', T_STR], ['content_hash', T_STR], ['workspace_id', T_WS],
    ['paths_json', T_ARR], ['mode', "TEXT NOT NULL DEFAULT 'exclusive'"], ['depends_on_json', T_ARR],
    ['priority', "TEXT NOT NULL DEFAULT 'medium'"], ['worktree', T_STR],
  ]],
  ['findings', [['kind', "TEXT NOT NULL DEFAULT 'note'"], ['tags_json', T_ARR], ['workspace_id', T_WS]]],
];

const MEMORY_MIGRATION_COLUMNS = [
  ['owner_uid', T_STR], ['scope', "TEXT NOT NULL DEFAULT 'private'"], ['channel', T_STR],
  ['project_dir', T_STR], ['last_used_at', T_STR], ['archived_at', T_STR], ['supersedes_id', 'INTEGER'],
];

const FINDINGS_INDEX_DDLS = [
  ['idx_findings_contest_status', 'findings(contest, status)'],
  ['idx_findings_workspace_status', 'findings(workspace_id, status, updated_at DESC)'],
  ['idx_findings_contest', "findings(contest) WHERE contest != ''"],
];

const CLAIMS_INDEX_DDLS = [
  ['idx_claims_status_contest', 'claims(status, contest)'],
  ['idx_claims_workspace_scope', 'claims(workspace_id, scope_key)'],
];

const RUNNER_RUN_INDEX_DDLS = [
  ['idx_runner_runs_agent', 'runner_runs(agent_id, started_at)'],
  ['idx_runner_runs_channel_started', 'runner_runs(channel, started_at)'],
  ['idx_runner_runs_status_started', 'runner_runs(status, started_at DESC)'],
  ['idx_runner_runs_started', 'runner_runs(started_at, agent_id, channel)'],
];

const CORE_INDEX_DDLS = [
  ['idx_messages_channel_seq', 'messages(channel, seq)'],
  ['idx_messages_sender_seq', 'messages(sender, seq)'],
  ['idx_messages_reply_to', 'messages(reply_to)'],
  ['idx_messages_reply_to_seq', 'messages(reply_to, seq)'],
  ['idx_messages_channel_deleted_seq', 'messages(channel, deleted_at, seq)'],
  ['idx_messages_pinned', 'messages(channel, pinned, seq)'],
  ['idx_message_mentions_agent_seq', 'message_mentions(agent_id, seq)'],
  ['idx_message_reactions_seq', 'message_reactions(seq)'],
  CLAIMS_INDEX_DDLS[0],
  FINDINGS_INDEX_DDLS[0],
  ['idx_participant_tokens_agent', 'participant_tokens(agent_id, revoked_at)'],
  ['idx_participant_tokens_hash', 'participant_tokens(token_hash)'],
  ['idx_secret_access_name_at', 'secret_access_log(name, at DESC)'],
  ['idx_runner_usage_ws_agent', 'runner_usage(workspace_id, agent_id, created_at)'],
  ['idx_runner_usage_agent', 'runner_usage(agent_id, created_at)'],
  ['idx_runner_usage_created', 'runner_usage(created_at)'],
];

const POST_MIGRATION_INDEX_DDLS = [
  ['idx_channels_workspace', 'channels(workspace_id, name)'],
  ['idx_channels_parent', 'channels(workspace_id, parent_channel)'],
  ['idx_messages_proposal', 'messages(kind, proposal_status)'],
  ['idx_messages_ack', 'messages(ack_required)'],
  ['idx_message_reactions_seq_created', 'message_reactions(seq, created_at, agent_id, reaction)'],
  ['idx_message_acks_seq', 'message_acks(seq)'],
  ['idx_message_acks_seq_at', 'message_acks(seq, acked_at, agent_id)'],
  ['idx_claims_workspace_status', 'claims(workspace_id, status, updated_at DESC)'],
  ['idx_claims_contest', "claims(contest) WHERE contest != ''"],
  ...FINDINGS_INDEX_DDLS.slice(1),
  ['idx_messages_pending_proposals', "messages(seq DESC, channel) WHERE deleted_at IS NULL AND kind = 'proposal' AND (proposal_status IS NULL OR proposal_status = 'pending')"],
  ['idx_messages_ack_active', 'messages(seq DESC, channel) WHERE deleted_at IS NULL AND ack_required = 1'],
  ['idx_messages_blind_sealed_round', `messages(seq DESC, channel) WHERE ${BLIND_ROUND_PRED} AND json_extract(meta_json, '$.blind_round.status') = 'sealed'`],
  ['idx_messages_blind_sealed_ch', `messages(channel, seq DESC) WHERE ${BLIND_ROUND_PRED} AND json_extract(meta_json, '$.blind_round.status') = 'sealed'`],
  ['idx_messages_blind_round_id', `messages(json_extract(meta_json, '$.blind_round.id'), seq ASC) WHERE ${BLIND_ROUND_PRED} AND json_extract(meta_json, '$.blind_round.id') IS NOT NULL`],
  ['idx_messages_blind_reply_round_id', `messages(json_extract(meta_json, '$.blind_round_id'), seq ASC) WHERE ${BLIND_REPLY_PRED} AND json_extract(meta_json, '$.blind_round_id') IS NOT NULL`],
  ['idx_runner_usage_ws_agg', 'runner_usage(workspace_id, agent_id, model, provider, cost_usd, input_tokens, output_tokens)'],
  ['idx_runner_usage_agg', 'runner_usage(agent_id, model, provider, cost_usd, input_tokens, output_tokens)'],
];

const V3_INDEX_DDLS = [
  ['idx_automations_workspace', 'automations(workspace_id, enabled)'],
  ['idx_automation_runs_auto', 'automation_runs(automation_id, started_at DESC)'],
  ['idx_channel_members_ws_ch', 'channel_members(workspace_id, channel, state)'],
  ['idx_channel_members_agent', 'channel_members(agent_id, channel)'],
  ['idx_attachments_workspace', 'attachments(workspace_id, created_at DESC)'],
  ['idx_pending_relays_status_channel_created', 'pending_relays(status, channel, created_at)'],
  ['idx_human_invites_handle_revoked', 'human_invites(handle, revoked_at)'],
];

const CHANNEL_STATS_UPSERT_SQL = `
  ON CONFLICT(channel) DO UPDATE SET
    message_count = message_count + 1,
    pinned_count = pinned_count + (CASE WHEN NEW.pinned = 1 THEN 1 ELSE 0 END),
    last_seq = MAX(last_seq, excluded.last_seq),
    last_message_at = CASE
      WHEN last_message_at IS NULL OR excluded.last_message_at > last_message_at THEN excluded.last_message_at
      ELSE last_message_at
    END;
`;

export function normalizeLeasePath(raw) {
  let s = String(raw || '').trim().replace(/\\/g, '/');
  if (!s) return '';
  const drive = /^([A-Za-z]:)(\/.*)?$/.exec(s);
  if (drive) {
    const rest = path.posix.normalize(drive[2] || '/');
    const clean = rest.length > 1 && rest.endsWith('/') ? rest.slice(0, -1) : rest;
    return `${drive[1]}${clean.startsWith('/') ? clean : `/${clean}`}`;
  }
  s = path.posix.normalize(s);
  if (s === '.') return '';
  while (s.startsWith('./')) s = s.slice(2);
  if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

const hasGlobMeta = (p) => GLOB_META_RE.test(p);
const normDriveCase = (p) => (/^[A-Z]:\//.test(p) ? `${p[0].toLowerCase()}${p.slice(1)}` : p);

function staticDirPrefix(pattern) {
  const kept = [];
  for (const seg of pattern.split('/')) {
    if (hasGlobMeta(seg)) break;
    kept.push(seg);
  }
  return kept.join('/');
}

function literalFileExt(pattern) {
  const last = pattern.split('/').pop() || '';
  if (!last || last === '**') return '';
  const m = /\.([a-zA-Z0-9_-]+)$/.exec(last);
  return m ? `.${m[1].toLowerCase()}` : '';
}

export function pathMatchesLeasePattern(rawPath, rawPattern) {
  const target = normDriveCase(normalizeLeasePath(rawPath));
  const pattern = normDriveCase(normalizeLeasePath(rawPattern));
  if (!target || !pattern) return false;
  if (target === pattern) return true;
  if (!hasGlobMeta(pattern)) return target.startsWith(`${pattern}/`);
  if (pattern === '**' || pattern === '**/*') return true;
  if (pattern.endsWith('/**')) {
    const base = pattern.slice(0, -3);
    if (!base || target === base || target.startsWith(`${base}/`)) return true;
  }
  try {
    if (typeof path.posix.matchesGlob === 'function' && path.posix.matchesGlob(target, pattern)) return true;
    if (typeof path.matchesGlob === 'function' && path.matchesGlob(target, pattern)) return true;
  } catch { /* ignore malformed glob */ }
  return false;
}

export function leasePatternsOverlap(rawA, rawB) {
  const a = normDriveCase(normalizeLeasePath(rawA));
  const b = normDriveCase(normalizeLeasePath(rawB));
  if (!a || !b) return false;
  if (a === b) return true;
  const globA = hasGlobMeta(a);
  const globB = hasGlobMeta(b);
  if (!globA && !globB) return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

  if (globA !== globB) {
    const concrete = globA ? b : a;
    const glob = globA ? a : b;
    if (pathMatchesLeasePattern(concrete, glob) || glob === '**' || glob === '**/*') return true;
    const gPrefix = staticDirPrefix(glob);
    if (gPrefix && (gPrefix === concrete || gPrefix.startsWith(`${concrete}/`))) return true;
    const extC = literalFileExt(concrete);
    const extG = literalFileExt(glob);
    if (extC && extG && extC !== extG) return false;
    const cSegs = concrete.split('/');
    const gSegs = glob.split('/');
    const hasDeep = glob.includes('**');
    if (!hasDeep && cSegs.length >= gSegs.length) return false;
    const limit = hasDeep ? Math.min(cSegs.length, gSegs.indexOf('**')) : cSegs.length;
    for (let i = 0; i < limit; i++) {
      if (!pathMatchesLeasePattern(cSegs[i], gSegs[i])) return false;
    }
    return true;
  }

  if (pathMatchesLeasePattern(a, b) || pathMatchesLeasePattern(b, a)) return true;
  const prefA = staticDirPrefix(a);
  const prefB = staticDirPrefix(b);
  const aCoversB = !prefA || prefB === prefA || prefB.startsWith(`${prefA}/`);
  const bCoversA = !prefB || prefA === prefB || prefA.startsWith(`${prefB}/`);
  if (!aCoversB && !bCoversA) return false;
  if (!a.includes('**') && !b.includes('**') && a.split('/').length !== b.split('/').length) return false;
  const extA = literalFileExt(a);
  const extB = literalFileExt(b);
  return !(extA && extB && extA !== extB);
}

function parseStringList(val, max = 50) {
  const raw = Array.isArray(val) ? val : typeof val === 'string' && val.trim() ? val.split(',') : [];
  const out = [];
  for (const item of raw) {
    const s = String(item || '').trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out.slice(0, max);
}

const HTML_ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const JSON_ESC = { '<': '\\u003c', '>': '\\u003e', '&': '\\u0026', '\u2028': '\\u2028', '\u2029': '\\u2029' };
const escapeHtmlText = (str) => String(str ?? '').replace(/[&<>"']/g, (c) => HTML_ESC[c]);
const safeEmbedJson = (obj) => JSON.stringify(obj).replace(/[<>&\u2028\u2029]/g, (c) => JSON_ESC[c]);

function safeJsonParse(str, fallback) {
  if (!str) return fallback;
  if (str === '[]') return [];
  if (str === '{}') return {};
  try { return JSON.parse(str); } catch { return fallback; }
}

/**
 * Sanitize free-form user search text into a safe FTS5 MATCH expression.
 * Quotes every token so punctuation (e.g. C++, #191, E:\path, foo:bar) never throws FTS5 syntax errors.
 */
export function buildSafeFtsQuery(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  const tokens = raw.split(/\s+/).map((t) => t.replace(/"/g, '').trim()).filter(Boolean).slice(0, 12);
  return tokens.length ? tokens.map((t) => `"${t}"*`).join(' AND ') : '';
}

function automationEnabled(value, fallback) {
  if (value === undefined) return Number(fallback);
  if (value === true || value === 1) return 1;
  if (value === false || value === 0) return 0;
  throw statusError(400, 'enabled must be true or false');
}

/** An error the HTTP layer answers with this status (409 archived, 400 bad name…). */
export function statusError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

export class HubDB {
  constructor(dbPath, options = {}) {
    if (dbPath && dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.dbPath = dbPath;
    this.screenshotDir = options.screenshotDir || (dbPath && dbPath !== ':memory:' ? path.join(path.dirname(dbPath), 'screenshots') : '');
    this.aliases = options.aliases || DEFAULT_ALIASES;
    this.defaultHuman = options.defaultHuman || 'human';
    this.presenceConfig = {
      onlineMinutes: Number(options.presence?.onlineMinutes || 5),
      idleMinutes: Number(options.presence?.idleMinutes || 30),
    };
    this.db = new DatabaseSync(dbPath);
    // Always set busy_timeout BEFORE WAL mode so concurrent processes wait cleanly instead of throwing SQLITE_BUSY.
    this.db.exec('PRAGMA busy_timeout = 10000;');
    if (dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
      try { this.db.exec('PRAGMA mmap_size = 134217728;'); } catch { /* mmap may be unavailable */ }
    }
    this.db.exec('PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');
    this.ftsAvailable = false;
    this.trigramFtsAvailable = false;
    this.memoryFts = false;
    this._lastLeaseRenewAt = new Map();
    this._stmts = new Map();
    this._knownTables = new Set();
    this._tableColsCache = null;
    try {
      this.migrate();
    } catch (err) {
      try { this.db.close(); } catch { /* ignore close failure on init error */ }
      throw err;
    }
  }

  _stmt(sql) {
    let stmt = this._stmts.get(sql);
    if (!stmt) {
      if (this._stmts.size >= 512) this._stmts.clear();
      stmt = this.db.prepare(sql);
      this._stmts.set(sql, stmt);
    }
    return stmt;
  }

  #withTx(fn) {
    const ABORT = Symbol('abort');
    let aborted = false;
    let abortVal;
    const abort = (val) => { aborted = true; abortVal = val; return ABORT; };
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const res = fn(abort);
      if (aborted || res === ABORT) {
        this.db.exec('ROLLBACK');
        return abortVal;
      }
      this.db.exec('COMMIT');
      return res;
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
  }

  #getMeta(key) {
    return this._stmt('SELECT value FROM hub_meta WHERE key = ?').get(key)?.value ?? null;
  }

  #setMeta(key, value) {
    this._stmt(
      'INSERT INTO hub_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).run(key, String(value));
  }

  #getJsonMeta(key, fallback = null) {
    const raw = this.#getMeta(key);
    return raw ? safeJsonParse(raw, fallback) : fallback;
  }

  #syncSchemaVersionMeta() {
    const ver = Number(this.db.prepare('PRAGMA schema_version').get()?.schema_version || 0);
    this.db.prepare('INSERT INTO hub_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(SCHEMA_VER_META_KEY, String(ver));
  }

  #hasSingleColUniqueIndex(table, col) {
    for (const idx of this.db.prepare(`PRAGMA index_list(${table})`).all()) {
      if (!idx.unique) continue;
      const safeName = String(idx.name || '').replace(/"/g, '""');
      const cols = this.db.prepare(`PRAGMA index_info("${safeName}")`).all().map((c) => c.name);
      if (cols.length === 1 && cols[0] === col) return true;
    }
    return false;
  }

  shrinkMemory() {
    let walCheckpointed = false;
    try { this.db.exec('PRAGMA shrink_memory;'); } catch { /* ignore */ }
    if (this.dbPath && this.dbPath !== ':memory:') {
      try {
        this.db.exec('PRAGMA wal_checkpoint(PASSIVE);');
        walCheckpointed = true;
      } catch { /* ignore lock during active writes */ }
    }
    return { ok: true, wal_checkpointed: walCheckpointed };
  }

  close() {
    this._stmts.clear();
    if (this.dbPath && this.dbPath !== ':memory:') {
      try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* ignore lock during shutdown */ }
    }
    this.db.close();
  }

  hasColumn(table, col) {
    if (this._tableColsCache) {
      let set = this._tableColsCache.get(table);
      if (!set) {
        set = new Set(this.db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
        this._tableColsCache.set(table, set);
      }
      return set.has(col);
    }
    return this.db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
  }

  addColumnIfMissing(table, col, ddl) {
    if (!this.hasColumn(table, col)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl};`);
      this._tableColsCache?.get(table)?.add(col);
    }
  }

  migrate() {
    const curVer = Number(this.db.prepare('PRAGMA user_version').get()?.user_version || 0);
    if (curVer === HUB_SCHEMA_VERSION) {
      const schemaVer = Number(this.db.prepare('PRAGMA schema_version').get()?.schema_version || 0);
      let fastOk = false;
      try {
        const metaRows = this.db
          .prepare('SELECT key, value FROM hub_meta WHERE key IN (\'deliveries_v1\', \'mentions_text_v1\', ?)')
          .all(SCHEMA_VER_META_KEY);
        const metaMap = new Map(metaRows.map((r) => [r.key, r.value]));
        if (Number(metaMap.get(SCHEMA_VER_META_KEY)) === schemaVer) {
          const existingTables = this.db.prepare(
            `SELECT name FROM sqlite_master WHERE type = 'table'
             AND name IN ('messages_fts', 'messages_trigram_fts', 'agent_memory_fts', 'runner_runs',
               'channel_members', 'channel_worktrees', 'pending_relays', 'automations',
               'agent_memory', 'channel_stats', 'thread_index', 'runner_turn_events', 'runner_approvals')`,
          ).all();
          for (const r of existingTables) this._knownTables.add(r.name);
          this.ftsAvailable = this._knownTables.has('messages_fts');
          this.trigramFtsAvailable = this._knownTables.has('messages_trigram_fts');
          this.memoryFts = this._knownTables.has('agent_memory_fts');
          if (!metaMap.has('deliveries_v1')) this.migrateDeliveries();
          if (!metaMap.has('mentions_text_v1')) this.migrateMentionsText();
          if (this._knownTables.has('runner_runs')) {
            if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_runner_runs_started'").get()) {
              this.ensureRunnerRunIndexes();
            }
            if (this.db.prepare("SELECT 1 FROM runner_runs WHERE status NOT IN ('queued', 'running', 'awaiting_approval') LIMIT 1 OFFSET 100").get()) {
              this.pruneRunnerRuns();
            }
          }
          fastOk = true;
        }
      } catch {
        fastOk = false;
      }
      if (fastOk) return;
    }

    this._tableColsCache = new Map();
    try {
      this.#runFullMigrate();
      this.db.exec(`PRAGMA user_version = ${HUB_SCHEMA_VERSION};`);
      this.#syncSchemaVersionMeta();
    } finally {
      this._tableColsCache = null;
      this._stmts.clear();
    }
  }

  #runFullMigrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY, display_name TEXT NOT NULL, role ${T_STR}, model ${T_STR},
        status TEXT NOT NULL DEFAULT 'idle', focus ${T_STR}, color ${T_STR}, client ${T_STR},
        last_seen TEXT NOT NULL, metadata_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, cwd ${T_STR}, description ${T_STR},
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived ${T_INT0}
      );
      CREATE TABLE IF NOT EXISTS channels (
        name TEXT PRIMARY KEY, topic ${T_STR}, created_by TEXT NOT NULL DEFAULT 'system',
        created_at TEXT NOT NULL, archived ${T_INT0}, workspace_id ${T_WS},
        display_name ${T_STR}, members_restricted ${T_INT0}, auto_notify ${T_INT0}, relay_mode TEXT NOT NULL DEFAULT 'auto',
        kind TEXT NOT NULL DEFAULT 'main', parent_channel ${T_STR},
        merged_into ${T_STR}, merged_seq INTEGER, merged_at TEXT
      );
      CREATE TABLE IF NOT EXISTS messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, channel TEXT NOT NULL,
        sender TEXT NOT NULL, to_agents_json ${T_ARR}, mentions_json ${T_ARR}, reply_to INTEGER,
        kind TEXT NOT NULL DEFAULT 'chat', subject ${T_STR}, body TEXT NOT NULL,
        files_json ${T_ARR}, meta_json TEXT NOT NULL DEFAULT '{}', pinned ${T_INT0},
        edited_at TEXT, deleted_at TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS message_screenshots (
        seq INTEGER PRIMARY KEY REFERENCES messages(seq) ON DELETE CASCADE, mime TEXT NOT NULL, image BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS message_screenshot_items (
        seq INTEGER NOT NULL REFERENCES message_screenshots(seq) ON DELETE CASCADE,
        position INTEGER NOT NULL CHECK (position > 0), mime TEXT NOT NULL, image BLOB NOT NULL, PRIMARY KEY (seq, position)
      );
      CREATE VIEW IF NOT EXISTS all_message_screenshots AS
        SELECT seq, 0 AS position, mime, image FROM message_screenshots
        UNION ALL SELECT seq, position, mime, image FROM message_screenshot_items;
      CREATE TABLE IF NOT EXISTS message_mentions (seq INTEGER NOT NULL, agent_id TEXT NOT NULL, PRIMARY KEY (seq, agent_id));
      CREATE TABLE IF NOT EXISTS message_reactions (
        seq INTEGER NOT NULL, agent_id TEXT NOT NULL, reaction TEXT NOT NULL,
        created_at TEXT NOT NULL, PRIMARY KEY (seq, agent_id, reaction)
      );
      CREATE TABLE IF NOT EXISTS agent_cursors (
        agent_id TEXT PRIMARY KEY, last_read_seq ${T_INT0}, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS channel_cursors (
        agent_id TEXT NOT NULL, channel TEXT NOT NULL, last_read_seq ${T_INT0},
        updated_at TEXT NOT NULL, PRIMARY KEY (agent_id, channel)
      );
      CREATE TABLE IF NOT EXISTS claims (${CLAIMS_TABLE_COLS_SQL});
      CREATE TABLE IF NOT EXISTS findings (${FINDINGS_TABLE_COLS_SQL});
      CREATE TABLE IF NOT EXISTS bridge_files (
        filename TEXT PRIMARY KEY, direction TEXT NOT NULL, hub_seq INTEGER, imported_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS participant_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT NOT NULL, label ${T_STR}, token_prefix ${T_STR},
        token_hash TEXT NOT NULL UNIQUE, created_by TEXT NOT NULL DEFAULT 'human',
        created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT
      );
      CREATE TABLE IF NOT EXISTS shared_secrets (
        name TEXT PRIMARY KEY, description ${T_STR}, allowed_agents_json ${T_ARR},
        created_by TEXT NOT NULL DEFAULT 'human', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        read_count ${T_INT0}, last_read_by TEXT, last_read_at TEXT
      );
      CREATE TABLE IF NOT EXISTS secret_access_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, agent TEXT NOT NULL, action TEXT NOT NULL, at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runner_usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id ${T_WS}, agent_id TEXT NOT NULL,
        provider ${T_STR}, model ${T_STR}, input_tokens ${T_INT0}, output_tokens ${T_INT0},
        cost_usd REAL NOT NULL DEFAULT 0, turn_ok INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS message_acks (
        seq INTEGER NOT NULL, agent_id TEXT NOT NULL, acked_at TEXT NOT NULL, PRIMARY KEY (seq, agent_id)
      );
      ${idxSql(CORE_INDEX_DDLS)}
    `);

    for (const [table, cols] of MIGRATION_COLUMNS) {
      for (const [col, ddl] of cols) this.addColumnIfMissing(table, col, ddl);
    }
    this.db.exec(`
      ${idxSql(POST_MIGRATION_INDEX_DDLS)}
      CREATE TRIGGER IF NOT EXISTS remove_deleted_screenshot AFTER UPDATE OF deleted_at ON messages
        WHEN NEW.deleted_at IS NOT NULL BEGIN DELETE FROM message_screenshots WHERE seq = NEW.seq; END;
    `);
    this.migrateFindingsWorkspaceScope();

    const defaultTs = nowIso();
    this.db.prepare(
      `INSERT OR IGNORE INTO workspaces (id, name, cwd, description, created_at, updated_at, archived)
       VALUES ('default', 'Default', '', 'Primary local room', ?, ?, 0)`,
    ).run(defaultTs, defaultTs);

    const hasMessages = Boolean(this.db.prepare('SELECT 1 FROM messages LIMIT 1').get());
    if (hasMessages && !this.db.prepare('SELECT 1 FROM message_mentions LIMIT 1').get()) {
      const ins = this.db.prepare('INSERT OR IGNORE INTO message_mentions (seq, agent_id) VALUES (?, ?)');
      for (const r of this.db.prepare('SELECT seq, to_agents_json, mentions_json, meta_json FROM messages').all()) {
        const set = new Set([...safeJsonParse(r.mentions_json, []), ...safeJsonParse(r.to_agents_json, [])]);
        if (safeJsonParse(r.meta_json, {})?.mention_all) set.add('*');
        for (const a of set) ins.run(r.seq, a);
      }
    }

    const rebuildFtsIfEmpty = (fts, hasRows) => {
      if (hasRows && !this.db.prepare(`SELECT 1 FROM ${fts}_docsize LIMIT 1`).get()) {
        this.db.exec(`INSERT INTO ${fts}(${fts}) VALUES ('rebuild');`);
      }
    };
    try {
      this.db.exec(
        ftsTriggersSql('messages', 'messages_fts', 'seq', ['subject', 'body', 'files_json', 'sender', 'channel']) +
        ftsTriggersSql('findings', 'findings_fts', 'id', ['title', 'root_cause', 'notes', 'ext_id', 'contest', 'prior_art_checked', 'files_json', 'tags_json']),
      );
      rebuildFtsIfEmpty('messages_fts', hasMessages);
      rebuildFtsIfEmpty('findings_fts', Boolean(this.db.prepare('SELECT 1 FROM findings LIMIT 1').get()));
      this.ftsAvailable = true;
    } catch { this.ftsAvailable = false; }

    try {
      this.db.exec(
        ftsTriggersSql('messages', 'messages_trigram_fts', 'seq', ['subject', 'body', 'files_json', 'sender'], {
          tokenize: 'trigram', updateCols: 'subject, body, files_json, sender',
        }),
      );
      rebuildFtsIfEmpty('messages_trigram_fts', hasMessages);
      this.trigramFtsAvailable = true;
    } catch { this.trigramFtsAvailable = false; }

    const decStatsSql = (guard) => `
      UPDATE channel_stats SET
        message_count = MAX(0, message_count - ${guard ? '(CASE WHEN OLD.deleted_at IS NULL THEN 1 ELSE 0 END)' : '1'}),
        pinned_count = MAX(0, pinned_count - (CASE WHEN ${guard ? 'OLD.deleted_at IS NULL AND ' : ''}OLD.pinned = 1 THEN 1 ELSE 0 END)),
        last_seq = CASE
          WHEN ${guard ? 'OLD.deleted_at IS NULL AND ' : ''}last_seq = OLD.seq
            THEN COALESCE((SELECT MAX(seq) FROM messages WHERE channel = OLD.channel AND deleted_at IS NULL), 0)
          ELSE last_seq END,
        last_message_at = CASE
          WHEN ${guard ? 'OLD.deleted_at IS NULL AND ' : ''}last_message_at = OLD.created_at
            THEN (SELECT MAX(created_at) FROM messages WHERE channel = OLD.channel AND deleted_at IS NULL)
          ELSE last_message_at END
      WHERE channel = OLD.channel${guard ? ' AND OLD.deleted_at IS NULL' : ''};
    `;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS channel_stats (
        channel TEXT PRIMARY KEY, message_count ${T_INT0}, pinned_count ${T_INT0},
        last_seq ${T_INT0}, last_message_at TEXT
      );
      CREATE TRIGGER IF NOT EXISTS channel_stats_ai AFTER INSERT ON messages WHEN NEW.deleted_at IS NULL BEGIN
        INSERT INTO channel_stats (channel, message_count, pinned_count, last_seq, last_message_at)
        VALUES (NEW.channel, 1, CASE WHEN NEW.pinned = 1 THEN 1 ELSE 0 END, NEW.seq, NEW.created_at)
        ${CHANNEL_STATS_UPSERT_SQL}
      END;
      CREATE TRIGGER IF NOT EXISTS channel_stats_ad AFTER DELETE ON messages WHEN OLD.deleted_at IS NULL BEGIN
        ${decStatsSql(false)}
      END;
      CREATE TRIGGER IF NOT EXISTS channel_stats_au AFTER UPDATE OF channel, deleted_at, pinned, created_at ON messages BEGIN
        ${decStatsSql(true)}
        INSERT INTO channel_stats (channel, message_count, pinned_count, last_seq, last_message_at)
        SELECT NEW.channel, 1, CASE WHEN NEW.pinned = 1 THEN 1 ELSE 0 END, NEW.seq, NEW.created_at
        WHERE NEW.deleted_at IS NULL ${CHANNEL_STATS_UPSERT_SQL}
      END;
    `);
    if (hasMessages && !this.db.prepare('SELECT 1 FROM channel_stats LIMIT 1').get()) {
      this.db.exec(`
        INSERT OR REPLACE INTO channel_stats (channel, message_count, pinned_count, last_seq, last_message_at)
        SELECT channel, COUNT(*), SUM(CASE WHEN pinned = 1 THEN 1 ELSE 0 END), COALESCE(MAX(seq), 0), MAX(created_at)
        FROM messages WHERE deleted_at IS NULL GROUP BY channel;
      `);
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS thread_index (
        root_seq INTEGER NOT NULL, channel TEXT NOT NULL, latest_seq INTEGER NOT NULL,
        replies ${T_INT0}, pending_seq INTEGER, interrupted ${T_INT0}, PRIMARY KEY (root_seq, channel)
      );
      ${idxSql([
        ['idx_thread_index_channel_latest', 'thread_index(channel, latest_seq DESC)'],
        ['idx_thread_index_latest', 'thread_index(latest_seq DESC)'],
        ['idx_thread_index_review', 'thread_index(channel, latest_seq DESC) WHERE pending_seq IS NOT NULL OR interrupted = 1'],
      ])}
      CREATE TRIGGER IF NOT EXISTS thread_index_ai AFTER INSERT ON messages
      WHEN NEW.deleted_at IS NULL AND ${blindVisibleSql('NEW')} BEGIN
        INSERT INTO thread_index (root_seq, channel, latest_seq, replies, pending_seq, interrupted)
        VALUES (
          COALESCE(NEW.reply_to, NEW.seq), NEW.channel, NEW.seq,
          CASE WHEN NEW.reply_to IS NOT NULL THEN 1 ELSE 0 END,
          CASE WHEN NEW.proposal_status = 'pending' THEN NEW.seq ELSE NULL END,
          ${interruptedCaseSql('NEW')}
        )
        ON CONFLICT(root_seq, channel) DO UPDATE SET
          latest_seq = CASE WHEN excluded.latest_seq > thread_index.latest_seq THEN excluded.latest_seq ELSE thread_index.latest_seq END,
          replies = thread_index.replies + excluded.replies,
          pending_seq = CASE
            WHEN excluded.pending_seq IS NULL THEN thread_index.pending_seq
            WHEN thread_index.pending_seq IS NULL OR excluded.pending_seq > thread_index.pending_seq THEN excluded.pending_seq
            ELSE thread_index.pending_seq END,
          interrupted = CASE WHEN excluded.latest_seq >= thread_index.latest_seq THEN excluded.interrupted ELSE thread_index.interrupted END;
      END;
      CREATE TRIGGER IF NOT EXISTS thread_index_ad AFTER DELETE ON messages BEGIN
        ${threadIndexRebuildTriggerBody('OLD')}
      END;
      CREATE TRIGGER IF NOT EXISTS thread_index_au_old AFTER UPDATE OF channel, reply_to, deleted_at, proposal_status, meta_json ON messages
      WHEN OLD.channel != NEW.channel OR OLD.reply_to IS NOT NEW.reply_to
        OR OLD.deleted_at IS NOT NEW.deleted_at OR OLD.proposal_status IS NOT NEW.proposal_status
        OR instr(OLD.meta_json, 'blind_sealed') > 0 OR instr(NEW.meta_json, 'blind_sealed') > 0
        OR instr(OLD.meta_json, '"managed"') > 0 OR instr(NEW.meta_json, '"managed"') > 0
      BEGIN ${threadIndexRebuildTriggerBody('OLD')} END;
      CREATE TRIGGER IF NOT EXISTS thread_index_au_new AFTER UPDATE OF channel, reply_to ON messages
      WHEN OLD.channel != NEW.channel OR OLD.reply_to IS NOT NEW.reply_to
      BEGIN ${threadIndexRebuildTriggerBody('NEW')} END;
    `);
    if (hasMessages && !this.db.prepare('SELECT 1 FROM thread_index LIMIT 1').get()) {
      this.db.exec(threadIndexInsertSql({ replace: true }));
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS message_deliveries (
        seq INTEGER NOT NULL, agent_id TEXT NOT NULL, instance_uid ${T_STR},
        delivered_at TEXT NOT NULL, origin TEXT NOT NULL DEFAULT 'send', PRIMARY KEY (seq, agent_id)
      );
      ${idxSql([
        ['idx_message_deliveries_agent_seq', 'message_deliveries(agent_id, seq)'],
        ['idx_message_deliveries_agent_uid_seq', 'message_deliveries(agent_id, instance_uid, seq)'],
      ])}
      CREATE TABLE IF NOT EXISTS hub_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    this.ensureMemory();
    this.ensureV3Tables();
    this.migrateClaimsWorkspaceScope();
    this.migrateDeliveries();
    this.migrateMentionsText();
    this.ensureRunnerRunIndexes();
    this.ensureRunnerBudgets();
    this.pruneRunnerRuns();
  }

  #rebuildScopedTable(table, uniqueCol, colsSql, insertCols, selectExprs, indexDefs, metaKey = null) {
    if (!this.#hasSingleColUniqueIndex(table, uniqueCol)) return false;
    const tmp = `${table}_ws_migrated`;
    this.#withTx(() => {
      this.db.exec(`
        CREATE TABLE ${tmp} (${colsSql});
        INSERT INTO ${tmp} (${insertCols}) SELECT ${selectExprs} FROM ${table};
        DROP TABLE ${table};
        ALTER TABLE ${tmp} RENAME TO ${table};
        ${idxSql(indexDefs)}
      `);
      if (metaKey) this.db.prepare('INSERT OR REPLACE INTO hub_meta (key, value) VALUES (?, ?)').run(metaKey, nowIso());
    });
    return true;
  }

  migrateFindingsWorkspaceScope() {
    this.#rebuildScopedTable(
      'findings', 'dedupe_key', FINDINGS_TABLE_COLS_SQL,
      'id, dedupe_key, contest, ext_id, kind, title, severity, status, owner, root_cause, files_json, tags_json, prior_art_checked, notes, workspace_id, created_at, updated_at',
      `id, dedupe_key, contest, COALESCE(ext_id, ''), COALESCE(kind, 'note'), title, COALESCE(severity, 'info'),
       COALESCE(status, 'draft'), COALESCE(owner, ''), COALESCE(root_cause, ''), COALESCE(files_json, '[]'),
       COALESCE(tags_json, '[]'), COALESCE(prior_art_checked, ''), COALESCE(notes, ''),
       COALESCE(NULLIF(workspace_id, ''), 'default'), created_at, updated_at`,
      FINDINGS_INDEX_DDLS,
    );
  }

  // Seed each balance once, before startup retention. Legacy usage has no
  // run key and its completion time may be on a different UTC day. Never
  // combine the two sources or guess amounts for already removed history.
  ensureRunnerBudgets() {
    this.#withTx(() => {
      if (!this.hasTable('runner_budget_lifetime')) {
        this.db.exec(`
          CREATE TABLE runner_budget_receipts (run_id TEXT PRIMARY KEY) WITHOUT ROWID;
          CREATE TABLE runner_budget_lifetime (
            agent_id TEXT PRIMARY KEY, cost_usd REAL NOT NULL, input_tokens INTEGER NOT NULL,
            output_tokens INTEGER NOT NULL, turns INTEGER NOT NULL
          );
          INSERT INTO runner_budget_lifetime
            SELECT agent_id, SUM(cost_usd), SUM(input_tokens), SUM(output_tokens), COUNT(*)
            FROM runner_usage GROUP BY agent_id;
          CREATE TRIGGER runner_budget_usage_ai AFTER INSERT ON runner_usage BEGIN
            INSERT INTO runner_budget_lifetime VALUES (NEW.agent_id, NEW.cost_usd, NEW.input_tokens, NEW.output_tokens, 1)
            ON CONFLICT(agent_id) DO UPDATE SET cost_usd = cost_usd + excluded.cost_usd,
              input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens,
              turns = turns + 1;
          END;
        `);
      }
      // RunnerStore creates runner_runs lazily on a new hub.
      if (!this.hasTable('runner_runs') || this.hasTable('runner_budget_daily')) return;
      for (const col of ['input_tokens', 'output_tokens']) this.addColumnIfMissing('runner_runs', col, T_INT0);
      this.db.exec(`
        CREATE TABLE runner_budget_daily (
          day TEXT NOT NULL, agent_id TEXT NOT NULL, cost_usd REAL NOT NULL, runs INTEGER NOT NULL,
          input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, PRIMARY KEY (day, agent_id)
        ) WITHOUT ROWID;
        INSERT INTO runner_budget_daily
          SELECT substr(started_at, 1, 10), agent_id, COALESCE(SUM(cost_usd), 0), COUNT(*),
            COALESCE(SUM(input_tokens), 0), COALESCE(SUM(output_tokens), 0)
          FROM runner_runs GROUP BY substr(started_at, 1, 10), agent_id;
        CREATE TRIGGER runner_budget_runs_ai AFTER INSERT ON runner_runs BEGIN
          INSERT INTO runner_budget_daily VALUES (substr(NEW.started_at, 1, 10), NEW.agent_id,
            COALESCE(NEW.cost_usd, 0), 1, COALESCE(NEW.input_tokens, 0), COALESCE(NEW.output_tokens, 0))
          ON CONFLICT(day, agent_id) DO UPDATE SET cost_usd = cost_usd + excluded.cost_usd, runs = runs + 1,
            input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens;
        END;
        CREATE TRIGGER runner_budget_runs_au AFTER UPDATE OF cost_usd, input_tokens, output_tokens ON runner_runs BEGIN
          UPDATE runner_budget_daily SET
            cost_usd = cost_usd + (COALESCE(NEW.cost_usd, 0) - COALESCE(OLD.cost_usd, 0)),
            input_tokens = input_tokens + (COALESCE(NEW.input_tokens, 0) - COALESCE(OLD.input_tokens, 0)),
            output_tokens = output_tokens + (COALESCE(NEW.output_tokens, 0) - COALESCE(OLD.output_tokens, 0))
          WHERE day = substr(NEW.started_at, 1, 10) AND agent_id = NEW.agent_id;
        END;
      `);
    });
  }

  ensureRunnerRunIndexes() {
    if (!this.hasTable('runner_runs')) return false;
    this.db.exec(idxSql(RUNNER_RUN_INDEX_DDLS));
    try {
      if (Number(this.db.prepare('PRAGMA user_version').get()?.user_version || 0) === HUB_SCHEMA_VERSION) {
        this.#syncSchemaVersionMeta();
      }
    } catch { /* ignore if called before hub_meta exists */ }
    return true;
  }

  ensureSkillsTable() {
    const scoped = () => this.db.prepare('PRAGMA table_info(skills)').all().some((c) => c.name === 'workspace_id' && c.pk > 0);
    if (scoped()) return;
    this.#withTx(() => {
      if (scoped()) return;
      const legacy = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'skills'").get();
      if (legacy) this.db.exec('ALTER TABLE skills RENAME TO skills_global_ids');
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS skills (
          id TEXT NOT NULL, workspace_id TEXT, name TEXT NOT NULL, description TEXT, prompt TEXT NOT NULL,
          agent TEXT, mode TEXT, source TEXT, created_at TEXT, updated_at TEXT, PRIMARY KEY(workspace_id, id)
        );
      `);
      if (legacy) {
        const cols = 'id, workspace_id, name, description, prompt, agent, mode, source, created_at, updated_at';
        this.db.exec(`INSERT INTO skills (${cols}) SELECT ${cols} FROM skills_global_ids; DROP TABLE skills_global_ids;`);
      }
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_skills_workspace ON skills(workspace_id, name)');
    });
  }

  ensureV3Tables() {
    this.ensureSkillsTable();
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memory_profiles (scope TEXT PRIMARY KEY, content TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS automations (
        id TEXT PRIMARY KEY, workspace_id TEXT, name TEXT NOT NULL, trigger_type TEXT NOT NULL,
        cron_expr TEXT, watch_glob TEXT, hook_event TEXT, action_type TEXT NOT NULL, channel TEXT,
        agent_id TEXT, model TEXT, prompt TEXT, command TEXT, worktree INTEGER DEFAULT 0,
        max_retries INTEGER DEFAULT 0, enabled INTEGER DEFAULT 1, last_run_at TEXT, next_run_at TEXT,
        created_at TEXT, updated_at TEXT
      );
      CREATE TABLE IF NOT EXISTS automation_runs (
        id TEXT PRIMARY KEY, automation_id TEXT NOT NULL, status TEXT NOT NULL, trigger_source TEXT,
        output TEXT, error TEXT, message_seq INTEGER, started_at TEXT, finished_at TEXT
      );
      CREATE TABLE IF NOT EXISTS channel_worktrees (
        workspace_id TEXT NOT NULL, channel TEXT NOT NULL, worktree_id TEXT NOT NULL,
        worktree_path TEXT NOT NULL, branch TEXT, updated_at TEXT, PRIMARY KEY (workspace_id, channel)
      );
      CREATE TABLE IF NOT EXISTS channel_members (
        workspace_id TEXT NOT NULL, channel TEXT NOT NULL, agent_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('member','kicked')), added_by TEXT DEFAULT 'human',
        updated_at TEXT NOT NULL, PRIMARY KEY (workspace_id, channel, agent_id)
      );
      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY, workspace_id TEXT, filename TEXT NOT NULL, mime TEXT NOT NULL,
        size INTEGER NOT NULL, storage_path TEXT NOT NULL, text_preview TEXT, created_at TEXT
      );
      CREATE TABLE IF NOT EXISTS pending_relays (
        id TEXT PRIMARY KEY, channel TEXT NOT NULL, source_seq INTEGER NOT NULL, from_agent TEXT NOT NULL,
        target_agent TEXT NOT NULL, original_body TEXT NOT NULL, edited_body ${T_STR},
        status TEXT NOT NULL DEFAULT 'pending', hop ${T_INT0}, created_at INTEGER NOT NULL, resolved_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS human_invites (
        id TEXT PRIMARY KEY, handle TEXT NOT NULL, display_name ${T_STR}, token_hash TEXT NOT NULL UNIQUE,
        created_by TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER, revoked_at INTEGER, last_used_at INTEGER
      );
      ${idxSql(V3_INDEX_DDLS)}
    `);
    this.addColumnIfMissing('automations', 'schedule_confirmed', T_INT0);
  }

  migrateClaimsWorkspaceScope() {
    const rebuilt = this.#rebuildScopedTable(
      'claims', 'scope_key', CLAIMS_TABLE_COLS_SQL,
      'id, scope_key, contest, target, owner, status, summary, notes, expires_at, file_path, content_hash, workspace_id, paths_json, mode, depends_on_json, priority, worktree, created_at, updated_at',
      `id, scope_key, COALESCE(contest, ''), target, owner, COALESCE(status, 'active'), COALESCE(summary, ''),
       COALESCE(notes, ''), expires_at, COALESCE(file_path, ''), COALESCE(content_hash, ''),
       COALESCE(NULLIF(workspace_id, ''), 'default'), COALESCE(paths_json, '[]'), COALESCE(mode, 'exclusive'),
       COALESCE(depends_on_json, '[]'), COALESCE(priority, 'medium'), COALESCE(worktree, ''), created_at, updated_at`,
      CLAIMS_INDEX_DDLS, 'claims_ws_scope_v3',
    );
    if (!rebuilt) this.db.exec('CREATE INDEX IF NOT EXISTS idx_claims_workspace_scope ON claims(workspace_id, scope_key);');
  }

  pruneRunnerRuns({ keep = 500, keepBlobs = 100 } = {}) {
    if (!this.hasTable('runner_runs')) return { deleted: 0, trimmed: 0 };
    const maxKeep = clampLimit(keep, 500, 5000, 20);
    const maxBlobs = clampLimit(keepBlobs, 100, maxKeep, 10);
    let deleted = 0, trimmed = 0;
    const oldStmt = this.db.prepare(
      "SELECT id FROM runner_runs WHERE status NOT IN ('queued', 'running', 'awaiting_approval') ORDER BY started_at DESC, rowid DESC LIMIT -1 OFFSET ?",
    );
    try {
      const oldIds = oldStmt.all(maxKeep).map((r) => r.id);
      if (oldIds.length) {
        const ph = sqlPlaceholders(oldIds.length);
        this.#withTx(() => {
          if (this.hasTable('runner_turn_events')) this.db.prepare(`DELETE FROM runner_turn_events WHERE run_id IN (${ph})`).run(...oldIds);
          if (this.hasTable('runner_approvals')) this.db.prepare(`DELETE FROM runner_approvals WHERE run_id IN (${ph}) AND status != 'pending'`).run(...oldIds);
          deleted = Number(this.db.prepare(`DELETE FROM runner_runs WHERE id IN (${ph})`).run(...oldIds)?.changes || 0);
        });
      }
      const blobCols = ['diff_json', 'output_json', 'timeline_json'].filter((c) => this.hasColumn('runner_runs', c));
      const blobIds = blobCols.length ? oldStmt.all(maxBlobs).map((r) => r.id) : [];
      if (blobIds.length) {
        const sql = `UPDATE runner_runs SET ${blobCols.map((c) => `${c} = ''`).join(', ')}
          WHERE id IN (${sqlPlaceholders(blobIds.length)}) AND (${blobCols.map((c) => `${c} != ''`).join(' OR ')})`;
        trimmed = Number(this.db.prepare(sql).run(...blobIds)?.changes || 0);
      }
    } catch { /* non-fatal retention cleanup */ }
    return { deleted, trimmed };
  }

  migrateMentionsText() {
    if (this.db.prepare("SELECT 1 FROM hub_meta WHERE key = 'mentions_text_v1'").get()) return;
    this.#withTx(() => {
      const ctx = this.mentionParseContext();
      for (const row of this.db.prepare('SELECT * FROM messages WHERE deleted_at IS NULL').all()) {
        this.reindexCurrentMentions(row, ctx);
      }
      this.db.prepare("INSERT INTO hub_meta (key, value) VALUES ('mentions_text_v1', ?)").run(nowIso());
    });
  }

  migrateDeliveries() {
    if (this.db.prepare("SELECT 1 FROM hub_meta WHERE key = 'deliveries_v1'").get()) return;
    this.#withTx(() => {
      this.db.exec(`
        INSERT OR IGNORE INTO message_deliveries (seq, agent_id, instance_uid, delivered_at, origin)
        SELECT mm.seq, mm.agent_id, '', m.created_at, 'reconstructed'
        FROM message_mentions mm JOIN messages m ON m.seq = mm.seq
        WHERE mm.agent_id != m.sender
      `);
      for (const row of this.db.prepare('SELECT * FROM messages WHERE edited_at IS NOT NULL AND deleted_at IS NULL').all()) {
        this.reindexCurrentMentions(row);
      }
      this.db.prepare("INSERT INTO hub_meta (key, value) VALUES ('deliveries_v1', ?)").run(nowIso());
    });
  }

  currentInstanceUid(handle) {
    const raw = this._agentMetaRaw(handle);
    if (!raw || !raw.includes('instance_uid')) return '';
    const uid = safeJsonParse(raw, {})?.instance_uid;
    return uid ? String(uid) : '';
  }

  mentionParseContext() {
    return {
      aliases: this.aliases,
      knownAgents: this._stmt('SELECT id, status, last_seen, metadata_json FROM agents').all(),
      defaultHuman: this.defaultHuman,
    };
  }

  reindexCurrentMentions(row, ctx = null) {
    const to = safeJsonParse(row.to_agents_json, []);
    const { mentions, mentionAll, unresolved } = extractMentions(`${row.subject || ''}\n${row.body || ''}`, [], ctx || this.mentionParseContext());
    const current = mentions.filter((m) => m !== row.sender);
    const meta = safeJsonParse(row.meta_json, {});
    if (mentionAll) meta.mention_all = true; else delete meta.mention_all;
    if (unresolved?.length) meta.unresolved_mentions = unresolved; else delete meta.unresolved_mentions;
    this._stmt('UPDATE messages SET mentions_json = ?, meta_json = ? WHERE seq = ?').run(JSON.stringify(current), JSON.stringify(meta), row.seq);
    this._stmt('DELETE FROM message_mentions WHERE seq = ?').run(row.seq);
    const ins = this._stmt('INSERT OR IGNORE INTO message_mentions (seq, agent_id) VALUES (?, ?)');
    for (const target of new Set([...current, ...to])) if (target && target !== row.sender) ins.run(row.seq, target);
    if (mentionAll) ins.run(row.seq, '*');
  }

  seedWorkspace(config) {
    const defWs = this.getWorkspace('default');
    if (defWs) {
      const nextName = defWs.name === 'Default' && config.hubName ? String(config.hubName).slice(0, 64) : defWs.name;
      const nextCwd = !defWs.cwd && config.rootDir ? String(config.rootDir).slice(0, 500) : defWs.cwd;
      if (nextName !== defWs.name || nextCwd !== defWs.cwd) {
        this._stmt('UPDATE workspaces SET name = ?, cwd = ?, updated_at = ? WHERE id = ?')
          .run(nextName, nextCwd, nowIso(), 'default');
      }
    }
    for (const ch of config.channels || []) {
      if (typeof ch === 'string') this.ensureChannel(ch, '', 'system');
      else if (ch?.name) this.ensureChannel(ch.name, ch.topic || '', 'system');
    }
    for (const a of config.roster || []) {
      if (a?.id && !this.getAgent(a.id)) {
        const isHuman = normalizeAgent(a.id, this.aliases) === this.defaultHuman;
        this.upsertAgent({ ...a, metadata: { ...(a.metadata || {}), ...(isHuman ? {} : { placeholder: true }) } });
      }
    }
    if (config.welcomeMessage && this.getLatestSeq() === 0) this.postMessage(config.welcomeMessage);
  }

  // ---------------- Presence & Agents ----------------

  #isReservedAgent(agentId) {
    return !agentId || agentId === 'system' || agentId === this.defaultHuman;
  }

  #isReservedRosterId(id) {
    return !id || RESERVED_ROSTER_IDS.has(id) || id === this.defaultHuman;
  }

  #touchExistingAgent(rawRow, status = null, client = null) {
    const ts = nowIso();
    let nextMetaJson = rawRow.metadata_json || '';
    let clearPlaceholder = false;
    if (nextMetaJson.includes('placeholder')) {
      const meta = safeJsonParse(nextMetaJson, {});
      if (meta?.placeholder) {
        delete meta.placeholder;
        nextMetaJson = JSON.stringify(meta);
        clearPlaceholder = true;
      }
    }
    const nextStatus = status || rawRow.status;
    const nextClient = client || rawRow.client || '';
    if (clearPlaceholder) {
      this._stmt('UPDATE agents SET last_seen = ?, status = ?, client = ?, metadata_json = ? WHERE id = ?')
        .run(ts, nextStatus, nextClient, nextMetaJson, rawRow.id);
    } else {
      this._stmt('UPDATE agents SET last_seen = ?, status = ?, client = ? WHERE id = ?')
        .run(ts, nextStatus, nextClient, rawRow.id);
    }
    return { ...rawRow, last_seen: ts, status: nextStatus, client: nextClient, metadata_json: nextMetaJson };
  }

  computeEffectiveStatus(row, activeWaiters = new Set()) {
    if (activeWaiters.has(row.id)) return 'waiting';
    if (row.status === 'offline') return 'offline';
    const seenMs = Date.parse(row.last_seen);
    if (Number.isNaN(seenMs)) return row.status || 'idle';
    const ageMin = (Date.now() - seenMs) / 60000;
    if (ageMin <= this.presenceConfig.onlineMinutes) return row.status === 'working' ? 'working' : 'online';
    return ageMin <= this.presenceConfig.idleMinutes ? 'idle' : 'offline';
  }

  hydrateAgent(r, activeWaiters = new Set()) {
    if (!r) return null;
    return {
      id: r.id, display_name: r.display_name, role: r.role, model: r.model,
      status: this.computeEffectiveStatus(r, activeWaiters), declared_status: r.status,
      waiting: activeWaiters.has(r.id), focus: r.focus,
      color: r.color || deterministicAgentColor(r.id), client: r.client || '',
      last_seen: r.last_seen, metadata: safeJsonParse(r.metadata_json, {}),
    };
  }

  upsertAgent({ id, display_name, role, model, status, focus, color, client, metadata, allowRemoved = false }) {
    const agentId = normalizeAgent(id, this.aliases);
    if (!agentId) throw new Error('Invalid agent id');
    const existing = this.getAgent(agentId);
    if (!allowRemoved && existing?.metadata?.removed_at && !this.#isReservedAgent(agentId)) {
      throw statusError(403, `Agent @${agentId} was removed from this Hub by the owner. Ask the owner to restore it in Settings → Safety.`);
    }
    const rawMeta = metadata ?? existing?.metadata ?? {};
    const nextMeta = rawMeta && typeof rawMeta === 'object' ? { ...rawMeta } : {};
    if (metadata?.placeholder !== true && nextMeta.placeholder) delete nextMeta.placeholder;
    this._stmt(`
      INSERT INTO agents (id, display_name, role, model, status, focus, color, client, last_seen, metadata_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        display_name = excluded.display_name, role = excluded.role, model = excluded.model,
        status = excluded.status, focus = excluded.focus, color = excluded.color,
        client = excluded.client, last_seen = excluded.last_seen, metadata_json = excluded.metadata_json
    `).run(
      agentId, display_name ?? existing?.display_name ?? agentId, role ?? existing?.role ?? '',
      model ?? existing?.model ?? '', status ?? existing?.declared_status ?? 'online',
      focus ?? existing?.focus ?? '', color || existing?.color || deterministicAgentColor(agentId),
      client ?? existing?.client ?? '', nowIso(), JSON.stringify(nextMeta),
    );
    return this.getAgent(agentId);
  }

  registerAgent(params = {}) {
    return this.upsertAgent(params);
  }

  touchAgent(id, status = null, client = null) {
    const agentId = normalizeAgent(id, this.aliases);
    if (!agentId || agentId === 'system') return null;
    const rawRow = this._stmt('SELECT * FROM agents WHERE id = ?').get(agentId);
    let agent;
    if (rawRow) {
      const metaRaw = rawRow.metadata_json || '';
      if (agentId !== this.defaultHuman && metaRaw.includes('removed_at') && safeJsonParse(metaRaw, {})?.removed_at) {
        return this.hydrateAgent(rawRow);
      }
      agent = this.hydrateAgent(this.#touchExistingAgent(rawRow, status, client));
    } else {
      agent = this.upsertAgent({ id: agentId, status: status || 'online', client: client || '' });
    }
    if (LIVE_LEASE_AGENT_STATUSES.has(String(status || '').trim().toLowerCase())) {
      try { this.renewAgentLeases(agentId); } catch { /* never fail presence touch */ }
    }
    return agent;
  }

  _agentMetaRaw(agentId) {
    return this._stmt('SELECT metadata_json FROM agents WHERE id = ?').get(agentId)?.metadata_json || '';
  }

  isAgentRemoved(id) {
    const agentId = normalizeAgent(id, this.aliases);
    if (this.#isReservedAgent(agentId)) return false;
    const raw = this._agentMetaRaw(agentId);
    return Boolean(raw && raw.includes('removed_at') && safeJsonParse(raw, {})?.removed_at);
  }

  #getMetaExcludedChannels(agentId) {
    const raw = this._agentMetaRaw(agentId);
    if (!raw || !raw.includes('excluded_channels')) return new Set();
    const list = safeJsonParse(raw, {})?.excluded_channels;
    return new Set(Array.isArray(list) ? list.map((c) => normalizeChannel(c)).filter(Boolean) : []);
  }

  getAgentExcludedChannels(id) {
    const agentId = normalizeAgent(id, this.aliases);
    if (this.#isReservedAgent(agentId)) return new Set();
    const excluded = this.#getMetaExcludedChannels(agentId);
    if (this.hasTable('channel_members')) {
      const rosterId = this.normalizeRosterAgentId(id);
      const ids = rosterId && rosterId !== agentId ? [rosterId, agentId] : [rosterId || agentId];
      const rows = ids.length === 1
        ? this._stmt(`
            SELECT c.name
            FROM channels c
            LEFT JOIN channel_members cm
              ON cm.workspace_id = c.workspace_id AND cm.channel = c.name AND cm.agent_id = ?
            WHERE cm.state = 'kicked'
               OR (c.members_restricted = 1 AND COALESCE(cm.state, '') != 'member')
          `).all(ids[0])
        : this._stmt(`
            SELECT c.name
            FROM channels c
            LEFT JOIN channel_members cm
              ON cm.workspace_id = c.workspace_id AND cm.channel = c.name AND cm.agent_id IN (?, ?)
            GROUP BY c.name, c.members_restricted
            HAVING MAX(CASE WHEN cm.state = 'kicked' THEN 1 ELSE 0 END) = 1
                OR (c.members_restricted = 1 AND MAX(CASE WHEN cm.state = 'member' THEN 1 ELSE 0 END) = 0)
          `).all(ids[0], ids[1]);
      for (const r of rows) {
        if (r?.name) excluded.add(normalizeChannel(r.name));
      }
    }
    return excluded;
  }

  assertAgentAllowed(id, channel = null) {
    const agentId = normalizeAgent(id, this.aliases);
    if (this.#isReservedAgent(agentId)) return;
    const raw = this._agentMetaRaw(agentId);
    const checkRemoved = Boolean(raw && raw.includes('removed_at'));
    const checkChannel = Boolean(channel && channel !== 'all');
    if (checkRemoved || (checkChannel && raw && raw.includes('excluded_channels'))) {
      const meta = safeJsonParse(raw, {});
      if (meta?.removed_at) {
        throw statusError(403, `Agent @${agentId} was removed from this Hub by the owner. Ask the owner to restore it in Settings → Safety.`);
      }
      if (checkChannel) {
        const ch = normalizeChannel(channel);
        if (Array.isArray(meta?.excluded_channels) && meta.excluded_channels.some((c) => normalizeChannel(c) === ch)) {
          throw statusError(403, `Agent @${agentId} was removed from #${ch} by the owner.`);
        }
      }
    }
    if (checkChannel && this.hasTable('channel_members')) {
      const ch = normalizeChannel(channel);
      if (this.getChannel(ch) && !this.isAgentAllowedInChannel(ch, id)) {
        throw statusError(403, `Agent @${agentId} is not allowed in #${ch}.`);
      }
    }
  }

  removeAgent(id, { channel = null, removedBy = this.defaultHuman } = {}) {
    const agentId = normalizeAgent(id, this.aliases);
    if (this.#isReservedAgent(agentId)) throw statusError(409, `Cannot remove reserved handle @${agentId || id}`);
    let existing = this.getAgent(agentId);
    if (!existing) {
      if (!this._stmt('SELECT 1 FROM participant_tokens WHERE agent_id = ? AND revoked_at IS NULL LIMIT 1').get(agentId)) return null;
      existing = this.upsertAgent({ id: agentId, status: 'offline', allowRemoved: true });
    }
    const ts = nowIso();
    const meta = { ...(existing.metadata || {}) };
    const chFilter = channel && String(channel).trim().toLowerCase() !== 'all' ? normalizeChannel(channel) : '';
    if (chFilter) {
      const cur = (Array.isArray(meta.excluded_channels) ? meta.excluded_channels : []).map((c) => normalizeChannel(c)).filter(Boolean);
      meta.excluded_channels = [...new Set([...cur, chFilter])].sort();
      this._stmt('UPDATE agents SET metadata_json = ? WHERE id = ?').run(JSON.stringify(meta), agentId);
      return { agent: this.getAgent(agentId), mode: 'channel', channel: chFilter, revoked_tokens: 0 };
    }
    meta.removed_at = ts;
    meta.retired_at = ts;
    meta.removed_by = normalizeAgent(removedBy, this.aliases) || this.defaultHuman;
    const revInfo = this._stmt('UPDATE participant_tokens SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL').run(ts, agentId);
    this._stmt('UPDATE agents SET status = ?, metadata_json = ? WHERE id = ?').run('offline', JSON.stringify(meta), agentId);
    return { agent: this.getAgent(agentId), mode: 'hub', channel: null, revoked_tokens: Number(revInfo?.changes || 0) };
  }

  restoreAgent(id, { channel = null } = {}) {
    const agentId = normalizeAgent(id, this.aliases);
    const existing = agentId ? this.getAgent(agentId) : null;
    if (!existing) return null;
    const meta = { ...(existing.metadata || {}) };
    const chFilter = channel && String(channel).trim().toLowerCase() !== 'all' ? normalizeChannel(channel) : '';
    if (chFilter) {
      const next = (Array.isArray(meta.excluded_channels) ? meta.excluded_channels : [])
        .map((c) => normalizeChannel(c)).filter((c) => c && c !== chFilter);
      if (next.length) meta.excluded_channels = next; else delete meta.excluded_channels;
    } else {
      delete meta.removed_at; delete meta.retired_at; delete meta.removed_by; delete meta.excluded_channels;
    }
    this._stmt('UPDATE agents SET metadata_json = ? WHERE id = ?').run(JSON.stringify(meta), agentId);
    return this.getAgent(agentId);
  }

  getAgent(id, activeWaiters = new Set()) {
    const agentId = normalizeAgent(id, this.aliases);
    return agentId ? this.hydrateAgent(this._stmt('SELECT * FROM agents WHERE id = ?').get(agentId), activeWaiters) : null;
  }

  listAgents(activeWaiters = new Set()) {
    return this._stmt('SELECT * FROM agents ORDER BY id ASC').all().map((r) => this.hydrateAgent(r, activeWaiters));
  }

  // ---------------- Workspaces (Multi-Session Projects) ----------------

  normalizeWorkspaceId(raw) {
    const slug = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
    if (!slug || slug === 'all' || slug === '*' || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(slug)) {
      throw statusError(400, 'Session id must use lowercase letters, digits, - or _ (1-32 chars, not "all")');
    }
    return slug;
  }

  hydrateWorkspace(r) {
    if (!r) return null;
    return {
      id: r.id, name: r.name, cwd: r.cwd || '', description: r.description || '',
      created_at: r.created_at, updated_at: r.updated_at, archived: Boolean(r.archived),
      default_channel: r.id === 'default' ? 'general' : `${r.id}__general`,
      channel_count: Number(r.channel_count || 0), message_count: Number(r.message_count || 0),
    };
  }

  #workspaceSelectSql(innerWhere = '', outerWhere = '', orderBy = '') {
    return `
      SELECT w.*, COALESCE(ch.channel_count, 0) AS channel_count, COALESCE(ch.message_count, 0) AS message_count
      FROM workspaces w
      LEFT JOIN (
        SELECT c.workspace_id,
               SUM(CASE WHEN c.archived = 0 THEN 1 ELSE 0 END) AS channel_count,
               COALESCE(SUM(COALESCE(cs.message_count, 0)), 0) AS message_count
        FROM channels c LEFT JOIN channel_stats cs ON cs.channel = c.name
        ${innerWhere} GROUP BY c.workspace_id
      ) ch ON ch.workspace_id = w.id
      ${outerWhere} ${orderBy}
    `;
  }

  getWorkspace(id) {
    const key = String(id || '').trim().toLowerCase();
    if (!key) return null;
    return this.hydrateWorkspace(this._stmt(this.#workspaceSelectSql('WHERE c.workspace_id = ?', 'WHERE w.id = ?')).get(key, key));
  }

  listWorkspaces({ includeArchived = false } = {}) {
    const sql = this.#workspaceSelectSql(
      '',
      includeArchived ? '' : 'WHERE w.archived = 0',
      "ORDER BY CASE WHEN w.id = 'default' THEN 0 ELSE 1 END, w.created_at ASC, w.name ASC",
    );
    return this._stmt(sql).all().map((r) => this.hydrateWorkspace(r));
  }

  createWorkspace({ name, id = '', cwd = '', description = '', createdBy = 'human' } = {}) {
    const cleanName = String(name || '').trim().slice(0, 64);
    if (!cleanName) throw statusError(400, 'Session name is required');
    const slug = this.normalizeWorkspaceId(id || cleanName);
    if (this.getWorkspace(slug)) throw statusError(409, `Session '${slug}' already exists`);
    const cleanCwd = String(cwd || '').trim().slice(0, 500);
    const cleanDesc = String(description || '').trim().slice(0, 240);
    const ts = nowIso();
    const starterName = `${slug}__general`;
    this.#withTx(() => {
      this._stmt('INSERT INTO workspaces (id, name, cwd, description, created_at, updated_at, archived) VALUES (?, ?, ?, ?, ?, ?, 0)')
        .run(slug, cleanName, cleanCwd, cleanDesc, ts, ts);
      this._stmt("INSERT INTO channels (name, topic, created_by, created_at, archived, workspace_id, display_name) VALUES (?, ?, ?, ?, 0, ?, 'general')")
        .run(starterName, cleanDesc || `${cleanName} main conversation`, normalizeAgent(createdBy, this.aliases) || 'human', ts, slug);
    });
    return { workspace: this.getWorkspace(slug), starter_channel: this.getChannel(starterName) };
  }

  updateWorkspace(id, { name, cwd, description, archived } = {}) {
    const existing = this.getWorkspace(id);
    if (!existing) return null;
    if (existing.id === 'default' && archived === true) throw statusError(400, 'Cannot archive the default session');
    const nextName = name !== undefined ? String(name).trim().slice(0, 64) : existing.name;
    if (!nextName) throw statusError(400, 'Session name cannot be empty');
    const nextCwd = cwd !== undefined ? String(cwd).trim().slice(0, 500) : existing.cwd;
    const nextDesc = description !== undefined ? String(description).trim().slice(0, 240) : existing.description;
    const nextArchived = archived !== undefined ? (archived ? 1 : 0) : existing.archived ? 1 : 0;
    this._stmt('UPDATE workspaces SET name = ?, cwd = ?, description = ?, archived = ?, updated_at = ? WHERE id = ?')
      .run(nextName, nextCwd, nextDesc, nextArchived, nowIso(), existing.id);
    return this.getWorkspace(existing.id);
  }

  deleteWorkspace(id, { exportDir = null } = {}) {
    return this.#withDeletion((files) => {
      const existing = this.getWorkspace(id);
      if (!existing) return null;
      if (existing.id === 'default') throw statusError(400, 'Cannot delete the default session');
      const channels = this.listChannels({ includeArchived: true, workspace_id: existing.id });
      const totalMessages = this.#deleteChannelsInTx(channels, exportDir, files);
      for (const t of ['claims', 'findings', 'skills', 'runner_usage']) {
        this._stmt(`DELETE FROM ${t} WHERE workspace_id = ?`).run(existing.id);
      }
      if (this.hasTable('automation_runs') && this.hasTable('automations')) {
        this._stmt('DELETE FROM automation_runs WHERE automation_id IN (SELECT id FROM automations WHERE workspace_id = ?)').run(existing.id);
      }
      for (const t of ['automations', 'attachments', 'channel_worktrees', 'channel_members']) {
        if (this.hasTable(t)) this._stmt(`DELETE FROM ${t} WHERE workspace_id = ?`).run(existing.id);
      }
      if (this.hasTable('memory_profiles')) this._stmt('DELETE FROM memory_profiles WHERE scope = ?').run(`workspace:${existing.id}`);
      this._stmt('DELETE FROM workspaces WHERE id = ?').run(existing.id);
      return { ok: true, id: existing.id, deleted_channels: channels.length, deleted_messages: totalMessages, exports: files.exports };
    });
  }

  // ---------------- Channels ----------------

  #hydrateChannel(row, counts = null) {
    if (!row) return null;
    const wsId = row.workspace_id || 'default';
    const c = counts || this.getChannelMemberCounts(row.name, wsId);
    const isGeneral = this.isDefaultGeneralChannel(row);
    return {
      ...row,
      archived: Boolean(row.archived),
      workspace_id: wsId,
      display_name: row.display_name || row.name,
      members_restricted: Boolean(row.members_restricted),
      auto_notify: Boolean(row.auto_notify),
      relay_mode: row.relay_mode === 'review' ? 'review' : 'auto',
      kind: !isGeneral && row.kind === 'temp' ? 'temp' : 'main',
      parent_channel: isGeneral ? '' : String(row.parent_channel || ''),
      merged_into: String(row.merged_into || ''),
      merged_seq: row.merged_seq != null ? Number(row.merged_seq) : null,
      merged_at: row.merged_at || null,
      member_count: Number(c.member_count || 0),
      kicked_count: Number(c.kicked_count || 0),
    };
  }

  #resolveChannelWs(channel, workspaceId = null, { requireChannel = false, withRestricted = false } = {}) {
    const ch = normalizeChannel(channel);
    const cols = withRestricted ? 'name, workspace_id, members_restricted' : 'name, workspace_id';
    const chRow = this._stmt(`SELECT ${cols} FROM channels WHERE name = ?`).get(ch);
    if (requireChannel && !chRow) return null;
    const wsId = normWsFilter(workspaceId) || chRow?.workspace_id || 'default';
    return { ch, chRow, wsId };
  }

  #upsertChannelMember(wsId, ch, agentId, state, actor, ts) {
    this._stmt(
      `INSERT INTO channel_members (workspace_id, channel, agent_id, state, added_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(workspace_id, channel, agent_id) DO UPDATE SET
         state = excluded.state, added_by = excluded.added_by, updated_at = excluded.updated_at`,
    ).run(wsId, ch, agentId, state, actor, ts);
  }

  isDefaultGeneralChannel(chRow) {
    if (!chRow) return false;
    const ws = chRow.workspace_id || 'default';
    return chRow.name === 'general' || (ws !== 'default' && chRow.name === `${ws}__general`);
  }

  defaultGeneralChannelName(workspaceId = 'default') {
    const wsId = normWsFilter(workspaceId) || 'default';
    return wsId === 'default' ? 'general' : `${wsId}__general`;
  }

  normalizeChannelKind(raw, fallback = 'main') {
    if (raw === undefined || raw === null || raw === '') return fallback;
    const clean = String(raw).trim().toLowerCase();
    if (clean === 'main' || clean === 'temp') return clean;
    throw statusError(400, "Channel kind must be 'main' or 'temp'");
  }

  #resolveWorkspaceChannelRow(rawName, wsId) {
    const raw = String(rawName || '').trim();
    if (!raw) return null;
    const norm = normalizeChannel(raw);
    const candidates = wsId !== 'default' && !norm.startsWith(`${wsId}__`)
      ? [`${wsId}__${norm}`.slice(0, 64), norm]
      : [norm];
    for (const cand of candidates) {
      const row = this._stmt('SELECT * FROM channels WHERE name = ?').get(cand);
      if (row) return row;
    }
    return null;
  }

  #resolveParentChannel(rawParent, wsId, selfName = '') {
    const raw = String(rawParent ?? '').trim();
    if (!raw) return '';
    const parentRow = this.#resolveWorkspaceChannelRow(raw, wsId);
    if (!parentRow) throw statusError(404, `Parent channel '${raw}' not found`);
    if ((parentRow.workspace_id || 'default') !== wsId) {
      throw statusError(400, 'Parent channel must be in the same session');
    }
    if (selfName && parentRow.name === selfName) {
      throw statusError(400, 'A channel cannot be its own parent');
    }
    // Walk ancestor chain to guarantee an acyclic channel tree.
    let cursor = String(parentRow.parent_channel || '');
    const seen = new Set([parentRow.name]);
    while (cursor) {
      if (cursor === selfName || seen.has(cursor)) {
        throw statusError(400, 'Circular parent channel reference is not allowed');
      }
      seen.add(cursor);
      const ancestor = this._stmt('SELECT parent_channel, workspace_id FROM channels WHERE name = ?').get(cursor);
      if (!ancestor || ancestor.workspace_id !== wsId) {
        throw statusError(400, 'Parent chain must stay in the same session');
      }
      cursor = ancestor.parent_channel;
    }
    return parentRow.name;
  }

  ensureChannel(name, topic = '', createdBy = 'system', options = {}) {
    const wsId = normWsFilter(options?.workspace_id) || 'default';
    let ch = normalizeChannel(name);
    let displayName = options?.display_name ? String(options.display_name).trim().slice(0, 64) : '';
    if (wsId !== 'default') {
      if (!this.getWorkspace(wsId)) throw statusError(404, `Session '${wsId}' not found`);
      const prefix = `${wsId}__`;
      if (ch.startsWith(prefix)) {
        if (!displayName) displayName = ch.slice(prefix.length) || 'general';
      } else {
        if (!displayName) displayName = ch;
        ch = `${prefix}${ch}`.slice(0, 64);
      }
    }
    const isGeneral = ch === 'general' || (wsId !== 'default' && ch === `${wsId}__general`);
    const parentChannel = !isGeneral && options?.parent_channel
      ? this.#resolveParentChannel(options.parent_channel, wsId, ch)
      : '';
    const kind = isGeneral
      ? 'main'
      : options?.kind !== undefined && options.kind !== ''
        ? this.normalizeChannelKind(options.kind)
        : parentChannel ? 'temp' : 'main';
    const autoNotify = options?.auto_notify ? 1 : 0;
    this._stmt(`
      INSERT INTO channels (name, topic, created_by, created_at, archived, workspace_id, display_name, auto_notify, kind, parent_channel)
      VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET
        topic = CASE WHEN excluded.topic != '' AND channels.topic = '' THEN excluded.topic ELSE channels.topic END
    `).run(ch, String(topic || '').slice(0, 240), normalizeAgent(createdBy, this.aliases) || 'system', nowIso(), wsId, displayName, autoNotify, kind, parentChannel);
    return this.#hydrateChannel(this._stmt('SELECT * FROM channels WHERE name = ?').get(ch));
  }

  ensureMemory() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agent_memory (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_id TEXT NOT NULL,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        source TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_memory_agent ON agent_memory(agent_id, id);
    `);
    for (const [col, ddl] of MEMORY_MIGRATION_COLUMNS) this.addColumnIfMissing('agent_memory', col, ddl);
    this.db.exec(idxSql([
      ['idx_agent_memory_owner', 'agent_memory(owner_uid, id)'],
      ['idx_agent_memory_room', 'agent_memory(scope, channel, id)'],
      ['idx_agent_memory_project', 'agent_memory(scope, project_dir, id)'],
    ]));
    this.memoryFts = false;
    try {
      this.db.exec(ftsTriggersSql('agent_memory', 'agent_memory_fts', 'id', ['content', 'tags_json'], { prefix: 'agent_memory', includeUpdate: false }));
      this.memoryFts = true;
    } catch {
      this.memoryFts = false;
    }
  }

  #hydrateMemory(r) {
    return r ? { ...r, tags: safeJsonParse(r.tags_json, []), archived: Boolean(r.archived_at) } : null;
  }

  normalizeProjectDir(dir) {
    const raw = String(dir || '').trim();
    if (!raw) return '';
    const resolved = path.resolve(raw).replace(/[\\/]+$/, (m) => (m.length > 1 && !/^[A-Za-z]:\\$/.test(raw) ? '' : m));
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  saveMemory({
    agent_id = '', owner_uid = '', scope = 'private', channel = '', project_dir = '',
    content, tags = [], source = '', supersedes_id = null, enforceSupersedeOwner = false,
  }) {
    const text = String(content || '').trim();
    if (!text) throw statusError(400, 'memory content cannot be empty');
    if (!['private', 'room', 'project', 'shared'].includes(scope)) throw statusError(400, "scope must be 'private', 'room', 'project' or 'shared'");
    if (looksLikeSecret(text)) throw statusError(400, 'that note looks like it contains a key or token; memory never stores secrets');
    const ch = scope === 'room' ? normalizeChannel(channel) : '';
    if (scope === 'room' && !this.getChannel(ch)) throw statusError(400, `#${ch} does not exist`);
    if (scope === 'private' && !owner_uid) throw statusError(400, 'a private note needs an owner');
    const normProject = scope === 'project' ? this.normalizeProjectDir(project_dir) : '';
    if (scope === 'project' && !normProject) throw statusError(400, 'a project note needs project_dir');
    const supId = supersedes_id != null && supersedes_id !== '' ? Number(supersedes_id) : null;
    if (supId != null) {
      if (!Number.isInteger(supId) || supId <= 0) throw statusError(400, 'supersedes_id must be a positive note id');
      const prevNote = this.getMemoryNote(supId);
      if (!prevNote) throw statusError(404, `superseded memory note #${supId} not found`);
      if (enforceSupersedeOwner) {
        if (prevNote.scope === 'private' && prevNote.owner_uid !== owner_uid) {
          throw statusError(403, `Cannot supersede private memory note #${supId} owned by another participant`);
        }
        if (prevNote.source === 'owner' && source !== 'owner') {
          throw statusError(403, `Scoped agent cannot supersede owner memory note #${supId}`);
        }
        if (prevNote.scope === 'room' && prevNote.channel && agent_id) this.assertAgentAllowed(agent_id, prevNote.channel);
      }
    }
    const ts = nowIso();
    const info = this._stmt(
      'INSERT INTO agent_memory (agent_id, owner_uid, scope, channel, project_dir, content, tags_json, source, created_at, last_used_at, archived_at, supersedes_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      String(agent_id).slice(0, 64),
      scope === 'private' ? owner_uid : '',
      scope,
      ch,
      normProject.slice(0, 500),
      text.slice(0, 4000),
      JSON.stringify((tags || []).map(String).slice(0, 12)),
      String(source).slice(0, 120),
      ts, ts, '', supId,
    );
    if (supId != null) {
      this._stmt("UPDATE agent_memory SET archived_at = ? WHERE id = ? AND archived_at = ''").run(ts, supId);
    }
    return this.getMemoryNote(Number(info.lastInsertRowid));
  }

  getMemoryNote(id) {
    return this.#hydrateMemory(this._stmt('SELECT * FROM agent_memory WHERE id = ?').get(Number(id)));
  }

  archiveMemoryNote(id, archived = true) {
    if (!this.getMemoryNote(id)) return null;
    this._stmt('UPDATE agent_memory SET archived_at = ? WHERE id = ?').run(archived ? nowIso() : '', Number(id));
    return this.getMemoryNote(id);
  }

  touchMemoryNotes(ids = []) {
    const clean = [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!clean.length) return;
    this._stmt(`UPDATE agent_memory SET last_used_at = ? WHERE id IN (${sqlPlaceholders(clean.length)})`).run(nowIso(), ...clean);
  }

  deleteMemoryNote(id) {
    return this._stmt('DELETE FROM agent_memory WHERE id = ?').run(Number(id)).changes > 0;
  }

  recallMemory({
    owner_uid = '', channel = '', project_dir = '', query = '', limit = 20,
    all = false, scope = '', include_archived = false, touch = false,
  } = {}) {
    const lim = clampLimit(limit, 20, 200);
    const ch = channel ? normalizeChannel(channel) : '';
    const normProject = project_dir ? this.normalizeProjectDir(project_dir) : '';
    const w = createWhere();
    if (all) {
      w.conds.push('1 = 1');
    } else {
      w.and(
        "((m.scope = 'private' AND m.owner_uid = ? AND m.owner_uid != '') OR m.scope = 'shared' OR (m.scope = 'room' AND m.channel = ? AND m.channel != '') OR (m.scope = 'project' AND m.project_dir = ? AND m.project_dir != ''))",
        owner_uid, ch, normProject,
      );
    }
    if (!include_archived) w.conds.push("(m.archived_at IS NULL OR m.archived_at = '')");
    if (all && ch) w.and("(m.scope != 'room' OR m.channel = ?)", ch);
    if (all && normProject) w.and("(m.scope != 'project' OR m.project_dir = ?)", normProject);
    if (all && scope) w.eq('m.scope', scope);
    const where = w.conds.join(' AND ');
    const q = String(query || '').trim();
    let rows = null;
    if (q && this.memoryFts) {
      const terms = q.split(/\s+/).map((t) => t.replace(/["'*^:(){}[\]]/g, '')).filter((t) => t.length > 1).slice(0, 6);
      if (terms.length) {
        try {
          rows = this._stmt(
            `SELECT m.* FROM agent_memory m JOIN agent_memory_fts ON agent_memory_fts.rowid = m.id WHERE ${where} AND agent_memory_fts MATCH ? ORDER BY m.id DESC LIMIT ?`,
          ).all(...w.params, terms.map((t) => `"${t}"`).join(' OR '), lim);
        } catch { rows = null; }
      }
    }
    if (!rows) rows = this._stmt(`SELECT m.* FROM agent_memory m WHERE ${where} ORDER BY m.id DESC LIMIT ?`).all(...w.params, lim);
    if (touch && rows.length) {
      const ts = nowIso();
      this.touchMemoryNotes(rows.map((r) => r.id));
      for (const r of rows) r.last_used_at = ts;
    }
    return rows.map((r) => this.#hydrateMemory(r));
  }

  normalizeRosterAgentId(raw) {
    return String(raw || '').trim().toLowerCase().replace(/^@/, '').replace(/[^a-z0-9_-]/g, '');
  }

  #loadRosterSets(wsId, ch) {
    const members = [];
    const kicked = [];
    const memberSet = new Set();
    const kickedSet = new Set();
    if (this.hasTable('channel_members')) {
      for (const r of this._stmt('SELECT agent_id, state FROM channel_members WHERE workspace_id = ? AND channel = ? ORDER BY agent_id ASC').all(wsId, ch)) {
        const aid = this.normalizeRosterAgentId(r.agent_id);
        if (aid && r.state === 'member') { members.push(aid); memberSet.add(aid); }
        else if (aid && r.state === 'kicked') { kicked.push(aid); kickedSet.add(aid); }
      }
    }
    return { members, kicked, memberSet, kickedSet };
  }

  #isRoleKicked(meta, id, isExplicitMember, kickedSet) {
    if (!meta?.managed || !meta?.role || isExplicitMember) return false;
    const role = String(meta.role).toLowerCase();
    return Boolean(role && role !== id && kickedSet.has(role));
  }

  getChannelMemberCounts(channel, workspaceId = null) {
    const ch = normalizeChannel(channel);
    const wsId = normWsFilter(workspaceId) || 'default';
    if (!this.hasTable('channel_members')) return { member_count: 0, kicked_count: 0 };
    const row = this._stmt(
      `SELECT COALESCE(SUM(CASE WHEN state = 'member' THEN 1 ELSE 0 END), 0) AS member_count,
              COALESCE(SUM(CASE WHEN state = 'kicked' THEN 1 ELSE 0 END), 0) AS kicked_count
       FROM channel_members WHERE workspace_id = ? AND channel = ?`,
    ).get(wsId, ch);
    return { member_count: Number(row?.member_count || 0), kicked_count: Number(row?.kicked_count || 0) };
  }

  getChannelRoster(channel, workspaceId = null) {
    const { ch, chRow, wsId } = this.#resolveChannelWs(channel, workspaceId, { withRestricted: true });
    const { members, kicked } = this.#loadRosterSets(wsId, ch);
    return { channel: ch, workspace_id: wsId, restricted: Boolean(chRow?.members_restricted), members, kicked };
  }

  setChannelMember(channel, agentId, action, { workspaceId = null, actor = this.defaultHuman } = {}) {
    const cleanAgent = this.normalizeRosterAgentId(agentId);
    if (this.#isReservedRosterId(cleanAgent)) throw statusError(400, `Invalid channel member agent_id '${agentId || ''}'`);
    const act = String(action || '').trim().toLowerCase();
    if (act !== 'add' && act !== 'kick' && act !== 'reset') throw statusError(400, "action must be 'add', 'kick', or 'reset'");
    const { ch, wsId } = this.#resolveChannelWs(channel, workspaceId);
    if (act === 'reset') {
      this._stmt('DELETE FROM channel_members WHERE workspace_id = ? AND channel = ? AND agent_id = ?').run(wsId, ch, cleanAgent);
    } else {
      const cleanActor = normalizeAgent(actor || this.defaultHuman, this.aliases) || this.defaultHuman;
      this.#upsertChannelMember(wsId, ch, cleanAgent, act === 'add' ? 'member' : 'kicked', cleanActor, nowIso());
      if (act === 'add' && this.getAgent(cleanAgent)?.metadata?.excluded_channels?.includes?.(ch)) {
        this.restoreAgent(cleanAgent, { channel: ch });
      }
    }
    return this.getChannelRoster(ch, wsId);
  }

  setChannelMembersRestricted(channel, restricted, workspaceId = null) {
    const resolved = this.#resolveChannelWs(channel, workspaceId, { requireChannel: true });
    if (!resolved) return null;
    this._stmt('UPDATE channels SET members_restricted = ? WHERE name = ?').run(restricted ? 1 : 0, resolved.ch);
    return this.getChannelRoster(resolved.ch, resolved.wsId);
  }

  isAgentAllowedInChannel(channel, agentId, { workspaceId = null, isBroadcastAll = false, isAutoWakePool = false, roster = null } = {}) {
    const id = this.normalizeRosterAgentId(agentId);
    if (!id) return false;
    if (id === 'system' || id === this.defaultHuman) return true;
    const ch = normalizeChannel(channel);
    const normAgent = normalizeAgent(id, this.aliases);
    const rawMeta = !this.#isReservedAgent(normAgent) ? this._agentMetaRaw(normAgent) : '';
    if (rawMeta && (rawMeta.includes('removed_at') || rawMeta.includes('retired_at') || rawMeta.includes('excluded_channels'))) {
      const meta = safeJsonParse(rawMeta, {});
      if (meta?.removed_at || meta?.retired_at) return false;
      if (Array.isArray(meta?.excluded_channels) && meta.excluded_channels.some((c) => normalizeChannel(c) === ch)) return false;
    }
    const r = roster || this.getChannelRoster(ch, workspaceId);
    if (r.kicked.includes(id)) return false;
    const isExplicitMember = r.members.includes(id);
    if (r.restricted) return isExplicitMember;
    return !(isBroadcastAll && isAutoWakePool && !isExplicitMember);
  }

  #isAgentBlockedInChannel(meta, ch) {
    if (meta?.removed_at || meta?.retired_at) return true;
    return Array.isArray(meta?.excluded_channels) && meta.excluded_channels.some((c) => normalizeChannel(c) === ch);
  }

  getEffectiveChannelMembers(channel, { workspaceId = null, activeWaiters = new Set() } = {}) {
    const ch = normalizeChannel(channel);
    const roster = this.getChannelRoster(ch, workspaceId);
    const waiters = toSet(activeWaiters);
    const memberSet = new Set(roster.members);
    const kickedSet = new Set(roster.kicked);
    const rowById = new Map();
    const metaById = new Map();
    const blocked = new Set();
    for (const r of this._stmt('SELECT id, status, last_seen, metadata_json FROM agents ORDER BY id ASC').all()) {
      const ameta = safeJsonParse(r.metadata_json, {});
      rowById.set(r.id, r);
      metaById.set(r.id, ameta);
      if (this.#isAgentBlockedInChannel(ameta, ch)) blocked.add(r.id);
    }
    const effective = new Set();
    if (roster.restricted) {
      for (const id of memberSet) if (!this.#isReservedAgent(id) && !kickedSet.has(id) && !blocked.has(id)) effective.add(id);
      return [...effective].sort();
    }
    for (const id of new Set([...rowById.keys(), ...memberSet, ...waiters])) {
      if (this.#isReservedAgent(id) || kickedSet.has(id) || blocked.has(id)) continue;
      if (memberSet.has(id)) { effective.add(id); continue; }
      const row = rowById.get(id);
      const ameta = metaById.get(id) || {};
      if (ameta.placeholder) continue;
      if (ameta.managed) {
        if (this.#isRoleKicked(ameta, id, false, kickedSet) || ameta.budget_paused || ameta.auth_paused) continue;
        if ((row ? this.computeEffectiveStatus(row, waiters) : 'offline') === 'offline') continue;
      } else if (!waiters.has(id) && (!row || this.computeEffectiveStatus(row, waiters) === 'offline')) continue;
      if (this.isAgentAllowedInChannel(ch, id, { workspaceId: roster.workspace_id, isBroadcastAll: true, roster })) effective.add(id);
    }
    return [...effective].sort();
  }

  kickOfflineChannelMembers(channel, { workspaceId = null, actor = this.defaultHuman, activeWaiters = new Set(), offlineManagedIds = new Set() } = {}) {
    const { ch, wsId } = this.#resolveChannelWs(channel, workspaceId);
    const waiters = toSet(activeWaiters), offlineManaged = toSet(offlineManagedIds);
    const cleanActor = normalizeAgent(actor || this.defaultHuman, this.aliases) || this.defaultHuman;
    const ts = nowIso(), newlyKicked = [];
    this.#withTx(() => {
      const roster = this.getChannelRoster(ch, wsId);
      const skip = new Set([...roster.members, ...roster.kicked, ...waiters]);
      const seen = new Set();
      for (const r of this._stmt('SELECT * FROM agents ORDER BY id ASC').all()) {
        const id = this.normalizeRosterAgentId(r.id);
        if (this.#isReservedRosterId(id)) continue;
        seen.add(id);
        const meta = safeJsonParse(r.metadata_json, {});
        if (skip.has(id) || meta.placeholder || this.#isAgentBlockedInChannel(meta, ch)) continue;
        const effStatus = this.computeEffectiveStatus(r, waiters);
        const kickable = effStatus === 'offline' || (meta.managed && (meta.budget_paused || meta.auth_paused || offlineManaged.has(id)));
        if (kickable) { this.#upsertChannelMember(wsId, ch, id, 'kicked', cleanActor, ts); newlyKicked.push(id); }
      }
      for (const rawId of offlineManaged) {
        const id = this.normalizeRosterAgentId(rawId);
        if (this.#isReservedRosterId(id) || seen.has(id) || skip.has(id)) continue;
        this.#upsertChannelMember(wsId, ch, id, 'kicked', cleanActor, ts);
        newlyKicked.push(id);
      }
    });
    return { kicked: newlyKicked.sort(), roster: this.getChannelRoster(ch, wsId) };
  }

  setOnlyOnlineChannelMembers(
    channel,
    { workspaceId = null, actor = this.defaultHuman, activeWaiters = new Set(), extraOnlineIds = new Set(), disabledManagedIds = new Set() } = {},
  ) {
    const resolved = this.#resolveChannelWs(channel, workspaceId, { requireChannel: true });
    if (!resolved) return null;
    const { ch, wsId } = resolved;
    const waiters = toSet(activeWaiters), extraOnline = toSet(extraOnlineIds), disabledManaged = toSet(disabledManagedIds);
    const cleanActor = normalizeAgent(actor || this.defaultHuman, this.aliases) || this.defaultHuman;
    const ts = nowIso(), invited = new Set();
    this.#withTx(() => {
      const roster = this.getChannelRoster(ch, wsId);
      const kickedSet = new Set(roster.kicked), existingMemberSet = new Set(roster.members), seenIds = new Set();
      for (const r of this._stmt('SELECT * FROM agents ORDER BY id ASC').all()) {
        const id = this.normalizeRosterAgentId(r.id);
        if (this.#isReservedRosterId(id)) continue;
        seenIds.add(id);
        const meta = safeJsonParse(r.metadata_json, {});
        if (meta.placeholder || kickedSet.has(id) || this.#isAgentBlockedInChannel(meta, ch)) continue;
        const effStatus = this.computeEffectiveStatus(r, waiters);
        if (meta.managed) {
          if (this.#isRoleKicked(meta, id, existingMemberSet.has(id), kickedSet) || disabledManaged.has(id) || meta.budget_paused || meta.auth_paused) continue;
          if (effStatus !== 'offline' || extraOnline.has(id)) invited.add(id);
        } else if (['online', 'working', 'idle', 'waiting'].includes(effStatus) || extraOnline.has(id)) {
          invited.add(id);
        }
      }
      for (const rawId of [...waiters, ...extraOnline]) {
        const id = this.normalizeRosterAgentId(rawId);
        if (this.#isReservedRosterId(id) || seenIds.has(id) || kickedSet.has(id) || disabledManaged.has(id)) continue;
        if (this.isAgentRemoved(id) || this.#getMetaExcludedChannels(normalizeAgent(id, this.aliases)).has(ch)) continue;
        invited.add(id);
      }
      for (const id of [...invited].sort()) this.#upsertChannelMember(wsId, ch, id, 'member', cleanActor, ts);
      this._stmt('UPDATE channels SET members_restricted = 1 WHERE name = ?').run(ch);
    });
    return { invited: [...invited].sort(), roster: this.getChannelRoster(ch, wsId) };
  }

  getChannel(name) {
    return this.#hydrateChannel(this._stmt('SELECT * FROM channels WHERE name = ?').get(normalizeChannel(name)));
  }

  renameChannel(from, to) {
    const a = normalizeChannel(from);
    const cur = this.getChannel(a);
    if (!cur) return null;
    const raw = String(to || '').trim().replace(/^#/, '');
    if (!/^[a-z0-9_-]{1,64}$/.test(raw)) throw statusError(400, 'Channel names use a-z, 0-9, - and _ (up to 64)');
    if (this.isDefaultGeneralChannel(cur)) throw statusError(400, 'Cannot rename the default #general channel');
    const wsId = cur.workspace_id || 'default';
    const b = wsId !== 'default' && !raw.startsWith(`${wsId}__`) ? `${wsId}__${raw}`.slice(0, 64) : raw;
    const nextDisplay = wsId !== 'default' ? (raw.startsWith(`${wsId}__`) ? raw.slice(wsId.length + 2) : raw) : '';
    if (a === b) return cur;
    if (this.getChannel(b)) throw statusError(409, `#${nextDisplay || b} already exists`);
    this.#withTx(() => {
      this._stmt(
        'INSERT INTO channels (name, topic, created_by, created_at, archived, workspace_id, display_name, members_restricted, auto_notify, relay_mode, kind, parent_channel, merged_into, merged_seq, merged_at) SELECT ?, topic, created_by, created_at, archived, workspace_id, ?, members_restricted, auto_notify, relay_mode, kind, parent_channel, merged_into, merged_seq, merged_at FROM channels WHERE name = ?',
      ).run(b, nextDisplay, a);
      this._stmt('UPDATE channels SET parent_channel = ? WHERE parent_channel = ?').run(b, a);
      this._stmt('UPDATE channels SET merged_into = ? WHERE merged_into = ?').run(b, a);
      this._stmt('UPDATE messages SET channel = ? WHERE channel = ?').run(b, a);
      this._stmt('UPDATE channel_cursors SET channel = ? WHERE channel = ?').run(b, a);
      for (const t of ['channel_members', 'channel_worktrees', 'pending_relays', 'runner_runs', 'automations']) {
        if (this.hasTable(t)) this._stmt(`UPDATE ${t} SET channel = ? WHERE channel = ?`).run(b, a);
      }
      if (this.hasTable('agent_memory')) this._stmt("UPDATE agent_memory SET channel = ? WHERE scope = 'room' AND channel = ?").run(b, a);
      // Agents removed from the room are listed by its name, and stay out under the new one.
      for (const { id, metadata_json } of this._stmt("SELECT id, metadata_json FROM agents WHERE instr(metadata_json, '\"excluded_channels\"') > 0").all()) {
        const meta = safeJsonParse(metadata_json, {});
        if (!Array.isArray(meta?.excluded_channels) || !meta.excluded_channels.some((c) => normalizeChannel(c) === a)) continue;
        meta.excluded_channels = [...new Set(meta.excluded_channels.map((c) => (normalizeChannel(c) === a ? b : c)))].sort();
        this._stmt('UPDATE agents SET metadata_json = ? WHERE id = ?').run(JSON.stringify(meta), id);
      }
      this._stmt('DELETE FROM channels WHERE name = ?').run(a);
    });
    return this.getChannel(b);
  }

  exportChannel(name) {
    // Workspace IDs preserve repeated hyphens. Normalizing a stored name can select a sibling.
    const exact = typeof name === 'string' && name !== normalizeChannel(name)
      ? this._stmt('SELECT * FROM channels WHERE name = ?').get(name)
      : null;
    const channel = exact ? this.#hydrateChannel(exact) : this.getChannel(name);
    if (!channel) return null;
    const ch = channel.name;
    const seqs = 'SELECT seq FROM messages WHERE channel = ?';
    return {
      exported_at: nowIso(),
      channel,
      messages: this._stmt('SELECT * FROM messages WHERE channel = ? ORDER BY seq').all(ch),
      screenshots: this._stmt(`SELECT * FROM all_message_screenshots WHERE seq IN (${seqs}) ORDER BY seq, position`).all(ch)
        .map(({ seq, position, mime, image }) => ({ seq, ...(position ? { index: position } : {}), mime, base64: Buffer.from(image).toString('base64') })),
      reactions: this._stmt(`SELECT * FROM message_reactions WHERE seq IN (${seqs}) ORDER BY seq`).all(ch),
      mentions: this._stmt(`SELECT * FROM message_mentions WHERE seq IN (${seqs}) ORDER BY seq`).all(ch),
      deliveries: this._stmt(`SELECT * FROM message_deliveries WHERE seq IN (${seqs}) ORDER BY seq`).all(ch),
    };
  }

  hasTable(name) {
    if (this._knownTables.has(name)) return true;
    const exists = Boolean(this._stmt("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
    if (exists) this._knownTables.add(name);
    return exists;
  }

  updateChannel(name, { topic, archived, kind, parent_channel, auto_notify } = {}) {
    const ch = normalizeChannel(name);
    const existing = this._stmt('SELECT * FROM channels WHERE name = ?').get(ch);
    if (!existing) return null;
    const wsId = existing.workspace_id || 'default';
    const isGeneral = this.isDefaultGeneralChannel(existing);
    if (isGeneral && (kind === 'temp' || (parent_channel !== undefined && String(parent_channel || '').trim()))) {
      throw statusError(400, 'Cannot convert #general into a temp sub-thread');
    }
    const nextTopic = topic !== undefined ? String(topic).slice(0, 240) : existing.topic;
    const nextArchived = archived !== undefined ? (archived ? 1 : 0) : existing.archived;
    const nextAutoNotify = auto_notify !== undefined ? (auto_notify ? 1 : 0) : (existing.auto_notify ? 1 : 0);
    let nextParent = existing.parent_channel || '';
    if (parent_channel !== undefined) {
      nextParent = isGeneral ? '' : this.#resolveParentChannel(parent_channel, wsId, ch);
    } else if (kind === 'main') {
      nextParent = '';
    }
    let nextKind = existing.kind === 'temp' ? 'temp' : 'main';
    if (kind !== undefined) {
      nextKind = this.normalizeChannelKind(kind);
    } else if (parent_channel !== undefined && nextParent) {
      nextKind = 'temp';
    }
    if (isGeneral) {
      nextKind = 'main';
      nextParent = '';
    }
    this._stmt('UPDATE channels SET topic = ?, archived = ?, kind = ?, parent_channel = ?, auto_notify = ? WHERE name = ?')
      .run(nextTopic, nextArchived, nextKind, nextParent, nextAutoNotify, ch);
    return this.#hydrateChannel(this._stmt('SELECT * FROM channels WHERE name = ?').get(ch));
  }

  buildChannelDigest(channelName, { maxMessages = 8 } = {}) {
    const ch = this.getChannel(channelName);
    if (!ch) throw statusError(404, `Channel '${channelName}' not found`);
    const label = ch.display_name || ch.name;
    const rows = this._stmt(
      `SELECT seq, sender, kind, subject, body, meta_json
       FROM messages m
       WHERE m.channel = ? AND m.deleted_at IS NULL AND ${blindVisibleSql('m')}
       ORDER BY m.seq ASC`,
    ).all(ch.name);
    const visible = rows.filter((r) => {
      const meta = safeJsonParse(r.meta_json, {});
      return meta?.blind_sealed !== true && !meta?.managed_notice;
    });
    const lastSeq = visible.length ? Number(visible[visible.length - 1].seq) : 0;
    if (!visible.length) {
      return {
        summary: `Closed #${label} (no messages).`,
        message_count: 0,
        last_seq: 0,
        participants: [],
      };
    }
    const participants = [...new Set(visible.map((r) => r.sender).filter(Boolean))];
    const tail = visible.slice(-Math.max(1, Math.min(20, Number(maxMessages) || 8)));
    const lines = tail.map((r) => {
      const clean = redactSecrets(String(r.body || '').replace(/\s+/g, ' ').trim());
      const snippet = clean.length > 220 ? `${clean.slice(0, 217)}...` : clean;
      const prefix = r.subject ? `[${String(r.subject).trim().slice(0, 60)}] ` : '';
      return `- @${r.sender}: ${prefix}${snippet}`;
    });
    const who = participants.slice(0, 6).map((p) => `@${p}`).join(', ');
    const more = participants.length > 6 ? ` +${participants.length - 6}` : '';
    const header = `Pulled back from #${label} (${visible.length} ${visible.length === 1 ? 'message' : 'messages'}${who ? ` · ${who}${more}` : ''}):`;
    return {
      summary: `${header}\n${lines.join('\n')}`,
      message_count: visible.length,
      last_seq: lastSeq,
      participants,
    };
  }

  #activeParent(name, wsId, source = '') {
    const parent = this.#resolveParentChannel(name, wsId, source);
    const target = this.getChannel(parent);
    if (target.archived) throw statusError(409, `#${target.display_name || target.name} is archived; unarchive it first`);
    return target;
  }

  #mergeChannels(sourceName, targetChannel, workspaceId) {
    const src = this.getChannel(sourceName);
    if (!src) throw statusError(404, `Channel '${sourceName}' not found`);
    const wsId = src.workspace_id || 'default';
    if (workspaceId && workspaceId !== wsId) throw statusError(400, 'Source channel must be in the requested session');
    if (this.isDefaultGeneralChannel(src)) throw statusError(400, 'Cannot pull back the default #general channel');
    if (src.archived) throw statusError(409, 'Cannot pull back an archived channel');
    let name = String(targetChannel || '').trim();
    if (!name && src.parent_channel) {
      const parent = this.getChannel(src.parent_channel);
      if (parent && !parent.archived && parent.workspace_id === wsId) name = parent.name;
    }
    if (!name) {
      name = this.defaultGeneralChannelName(wsId);
      if (!this.getChannel(name)) this.ensureChannel('general', '', 'system', { workspace_id: wsId });
    }
    return { src, target: this.#activeParent(name, wsId, src.name) };
  }

  prepareChannelMergeBack(sourceName, { targetChannel = '', summary = '', workspaceId } = {}) {
    const { src, target } = this.#mergeChannels(sourceName, targetChannel, workspaceId);
    const digest = this.buildChannelDigest(src.name);
    const customSummary = typeof summary === 'string' ? redactSecrets(summary.trim()).slice(0, 4000) : '';
    return {
      source: src,
      target,
      summary: customSummary || digest.summary,
      message_count: digest.message_count,
      last_seq: digest.last_seq,
      participants: digest.participants,
    };
  }

  completeChannelMergeBack(sourceName, { targetChannel, mergedSeq = null, archive = true } = {}) {
    if (!String(targetChannel || '').trim()) throw statusError(400, 'A merge target is required');
    return this.#withTx(() => {
      const { src, target } = this.#mergeChannels(sourceName, targetChannel);
      return this.#applyChannelMerge(src, target, mergedSeq, archive);
    });
  }

  mergeChannelBack(sourceName, {
    targetChannel, workspaceId, summary, sender, archive = true, agent = '', meta = {}, activeWaiters,
  } = {}) {
    // Resolve the destination and check access under the same write lock as the recap.
    const result = this.#withTx(() => {
      const prep = this.prepareChannelMergeBack(sourceName, { targetChannel, workspaceId, summary });
      const { source, target } = prep;
      if (agent && agent !== 'system') {
        for (const channel of [source.name, target.name]) {
          this.assertAgentAllowed(agent, channel);
          if (!this.isAgentAllowedInChannel(channel, agent)) {
            throw statusError(403, `Agent @${agent} is not allowed in #${channel}`);
          }
        }
      }
      const label = source.display_name || source.name;
      const message = this.#postMessage({
        channel: target.name, sender, kind: 'handoff', subject: `Pulled back from #${label}`,
        body: prep.summary, activeWaiters,
        meta: {
          ...meta, merged_from_channel: source.name, merged_from_label: label,
          merged_message_count: prep.message_count, merged_source_last_seq: prep.last_seq,
        },
      }, { inTransaction: true });
      const updated = this.#applyChannelMerge(source, target, message.seq, archive);
      const committed = this.getMessage(message.seq);
      return { source: updated, target: target.name, message: committed, summary: prep.summary };
    });
    this.#renewPostLeases(result.message.sender);
    return result;
  }

  #applyChannelMerge(src, dest, mergedSeq, archive) {
    const ch = src.name;
    const target = dest.name;
    const ts = nowIso();
    if (archive) {
      this._stmt(
        'UPDATE channels SET merged_into = ?, merged_seq = ?, merged_at = ?, archived = 1 WHERE name = ?',
      ).run(target, mergedSeq != null ? Number(mergedSeq) : null, ts, ch);
      this._stmt(
        'UPDATE channels SET parent_channel = ? WHERE workspace_id = ? AND parent_channel = ? AND archived = 0',
      ).run(target, src.workspace_id, ch);
    } else {
      this._stmt(
        'UPDATE channels SET merged_into = ?, merged_seq = ?, merged_at = ? WHERE name = ?',
      ).run(target, mergedSeq != null ? Number(mergedSeq) : null, ts, ch);
    }
    return this.getChannel(ch);
  }

  tidyChannels({
    workspace_id = 'default', archive_empty = false, move_to_temp = [], archive_channels = [],
    merge_back_channels = [], parent_channel = '',
  } = {}, mergeBack = null) {
    const wsId = normWsId(workspace_id);
    if (wsId === 'all' || !this.getWorkspace(wsId)) throw statusError(404, `Session '${wsId}' not found`);
    const explicit = String(parent_channel || '').trim();
    const defaultGen = this.defaultGeneralChannelName(wsId);
    if (!explicit && !this.getChannel(defaultGen)) {
      this.ensureChannel('general', '', 'system', { workspace_id: wsId });
    }
    const targetParent = this.#activeParent(explicit || defaultGen, wsId).name;
    const archivedEmpty = [];
    const movedToTemp = [];
    const archivedList = [];
    const mergedBack = [];
    const skipped = [];

    const apply = (action, names, limit, run) => {
      if (!Array.isArray(names)) return;
      const seen = new Set();
      for (const raw of names.slice(0, limit)) {
        const name = typeof raw === 'string' ? raw.trim() : '';
        try {
          const row = this.#resolveWorkspaceChannelRow(name, wsId);
          if (!row || row.workspace_id !== wsId) throw statusError(404, 'Channel not found in this session');
          if (row.archived) throw statusError(409, 'Channel is archived');
          if (this.isDefaultGeneralChannel(row)) throw statusError(400, 'Cannot tidy the default #general channel');
          if (seen.has(row.name)) throw statusError(400, 'Duplicate channel');
          seen.add(row.name);
          run(row.name);
        } catch (err) {
          if (!(err.status >= 400 && err.status < 500)) throw err;
          skipped.push({ action, source: name, reason: err.message });
        }
      }
      if (names.length > limit) {
        skipped.push({ action, count: names.length - limit, reason: `Limit of ${limit} channels exceeded` });
      }
    };

    // Each merge has its own transaction. Validate the shared destination
    // before the first post, preserving implicit per-source parents for merges.
    apply('merge_back', merge_back_channels, 20, (name) => {
      if (!mergeBack) throw statusError(400, 'Merge-back handler is required');
      mergedBack.push(mergeBack(name, explicit ? targetParent : '', wsId));
    });

    this.#withTx(() => {
      if (archive_empty) {
        const rows = this._stmt(`
          SELECT c.name, c.workspace_id, COALESCE(cs.message_count, 0) AS message_count
          FROM channels c
          LEFT JOIN channel_stats cs ON cs.channel = c.name
          WHERE c.workspace_id = ? AND c.archived = 0
        `).all(wsId);
        const parentsWithActiveKids = new Set(
          this._stmt("SELECT DISTINCT parent_channel FROM channels WHERE workspace_id = ? AND archived = 0 AND parent_channel != ''")
            .all(wsId).map((r) => r.parent_channel),
        );
        for (const r of rows) {
          if (this.isDefaultGeneralChannel(r) || r.name === targetParent) continue;
          if (Number(r.message_count || 0) > 0) continue;
          if (parentsWithActiveKids.has(r.name)) continue;
          this._stmt('UPDATE channels SET archived = 1 WHERE name = ?').run(r.name);
          archivedEmpty.push(r.name);
        }
      }

      apply('move_to_temp', move_to_temp, 100, (name) => {
        this.#activeParent(targetParent, wsId, name);
        this._stmt("UPDATE channels SET kind = 'temp', parent_channel = ? WHERE name = ?").run(targetParent, name);
        movedToTemp.push(name);
      });

      apply('archive', archive_channels, 100, (name) => {
        this.#activeParent(targetParent, wsId, name);
        this._stmt('UPDATE channels SET archived = 1 WHERE name = ?').run(name);
        this._stmt('UPDATE channels SET parent_channel = ? WHERE workspace_id = ? AND parent_channel = ? AND archived = 0')
          .run(targetParent, wsId, name);
        archivedList.push(name);
      });
    });

    return { archived_empty: archivedEmpty, moved_to_temp: movedToTemp, archived: archivedList, merged_back: mergedBack, skipped };
  }

  deleteChannel(name, { exportDir = null, allowDefaultGeneral = false } = {}) {
    const ch = normalizeChannel(name);
    return this.#withDeletion((files) => {
      const cur = this.getChannel(ch);
      if (!allowDefaultGeneral && (ch === 'general' || this.isDefaultGeneralChannel(cur))) {
        throw statusError(400, 'Cannot delete the default #general channel');
      }
      if (!cur) return null;
      const messages = this.#deleteChannelsInTx([cur], exportDir, files);
      return { messages, exportPath: files.exports[0] || null };
    });
  }

  #withDeletion(fn) {
    const files = { exports: [], cachePaths: [] };
    let result;
    try {
      result = this.#withTx(() => fn(files));
    } catch (err) {
      for (const file of files.exports) {
        try { retryFsOp(() => fs.unlinkSync(file)); } catch { /* preserve the deletion error */ }
      }
      throw err;
    }
    if (result) this.removeScreenshotCache(files.cachePaths, { bestEffort: true });
    return result;
  }

  #deleteChannelsInTx(channels, exportDir, files) {
    // Snapshot every channel under the writer lock before deletion reparents its children.
    if (exportDir && channels.length) {
      fs.mkdirSync(exportDir, { recursive: true });
      for (const { name: ch } of channels) {
        const data = this.exportChannel(ch);
        if (data?.channel.name !== ch || !/^[a-z0-9_-]{1,64}$/.test(ch)) throw new Error(`Could not export channel #${ch}`);
        const exportPath = path.join(exportDir, `channel-${ch}-${nowIso().replace(/[:.]/g, '-')}-${crypto.randomUUID()}.json`);
        const fd = fs.openSync(exportPath, 'wx', 0o600);
        try {
          // Track partial writes too, but never unlink a file that failed exclusive creation.
          files.exports.push(exportPath);
          fs.writeFileSync(fd, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
        } finally {
          fs.closeSync(fd);
        }
      }
    }

    const seqs = 'SELECT seq FROM messages WHERE channel = ?';
    let totalMessages = 0;
    for (const cur of channels) {
      const ch = cur.name;
      try {
        const screenshots = this._stmt(
          'SELECT s.seq, s.position, s.mime FROM all_message_screenshots s JOIN messages m ON m.seq = s.seq WHERE m.channel = ?',
        ).all(ch);
        for (const row of screenshots) {
          const file = this.screenshotPath(Number(row.seq), Number(row.position), row.mime);
          if (file) files.cachePaths.push(file);
        }
      } catch { /* cache cleanup is best effort */ }
      for (const t of ['message_reactions', 'message_mentions', 'message_deliveries', 'message_acks']) {
        this._stmt(`DELETE FROM ${t} WHERE seq IN (${seqs})`).run(ch);
      }
      this._stmt(`DELETE FROM bridge_files WHERE hub_seq IN (${seqs})`).run(ch);
      if (this.hasTable('runner_runs')) {
        if (this.hasTable('runner_approvals')) {
          this._stmt('DELETE FROM runner_approvals WHERE run_id IN (SELECT id FROM runner_runs WHERE channel = ?)').run(ch);
        }
        this._stmt('DELETE FROM runner_runs WHERE channel = ?').run(ch);
      }
      for (const t of ['channel_cursors', 'channel_members', 'channel_worktrees', 'pending_relays']) {
        if (t === 'channel_cursors' || this.hasTable(t)) this._stmt(`DELETE FROM ${t} WHERE channel = ?`).run(ch);
      }
      // Keep the definition for retargeting, but never watch for a deleted destination.
      this._stmt("UPDATE automations SET enabled = 0, updated_at = ? WHERE channel = ? AND trigger_type = 'file_watch' AND enabled = 1").run(nowIso(), ch);
      const messages = this._stmt('DELETE FROM messages WHERE channel = ?').run(ch).changes;
      this._stmt('DELETE FROM channel_stats WHERE channel = ?').run(ch);
      this._stmt('DELETE FROM thread_index WHERE channel = ?').run(ch);
      this._stmt('UPDATE channels SET parent_channel = ? WHERE parent_channel = ?').run(cur.parent_channel || '', ch);
      this._stmt('DELETE FROM channels WHERE name = ?').run(ch);
      totalMessages += messages;
    }
    return totalMessages;
  }

  listChannels({ includeArchived = false, workspace_id = null } = {}) {
    const w = createWhere();
    if (!includeArchived) w.conds.push('c.archived = 0');
    w.eq('c.workspace_id', normWsFilter(workspace_id));
    const rows = this._stmt(`
      SELECT c.name, c.topic, c.created_by, c.created_at, c.archived, c.workspace_id, c.display_name, c.members_restricted, c.auto_notify, c.relay_mode,
             c.kind, c.parent_channel, c.merged_into, c.merged_seq, c.merged_at,
             COALESCE(cm.member_count, 0) AS member_count, COALESCE(cm.kicked_count, 0) AS kicked_count,
             COALESCE(cs.message_count, 0) AS message_count, COALESCE(cs.last_seq, 0) AS last_seq,
             cs.last_message_at AS last_message_at, COALESCE(cs.pinned_count, 0) AS pinned_count
      FROM channels c
      LEFT JOIN channel_stats cs ON cs.channel = c.name
      LEFT JOIN (
        SELECT workspace_id, channel,
               SUM(CASE WHEN state = 'member' THEN 1 ELSE 0 END) AS member_count,
               SUM(CASE WHEN state = 'kicked' THEN 1 ELSE 0 END) AS kicked_count
        FROM channel_members GROUP BY workspace_id, channel
      ) cm ON cm.workspace_id = c.workspace_id AND cm.channel = c.name
      ${w.sql()}
      ORDER BY CASE WHEN c.name = 'general' OR c.display_name = 'general' THEN 0 ELSE 1 END,
               COALESCE(NULLIF(c.display_name, ''), c.name) ASC
    `).all(...w.params);
    return rows.map((r) => ({
      ...this.#hydrateChannel(r, r),
      message_count: Number(r.message_count || 0), last_seq: Number(r.last_seq || 0), pinned_count: Number(r.pinned_count || 0),
    }));
  }

  // ---------------- Controlled Relay Gate (Channel Relay Mode & Pending Relays) ----------------

  getChannelRelayMode(channel) {
    const row = this._stmt('SELECT relay_mode FROM channels WHERE name = ?').get(normalizeChannel(channel));
    return row?.relay_mode === 'review' ? 'review' : 'auto';
  }

  setChannelRelayMode(channel, mode) {
    const cleanMode = String(mode ?? '').trim().toLowerCase();
    if (cleanMode !== 'auto' && cleanMode !== 'review') throw statusError(400, "relay_mode must be 'auto' or 'review'");
    const ch = normalizeChannel(channel);
    let existing = this.getChannel(ch);
    if (!existing && ch === 'general') existing = this.ensureChannel('general', '', 'system');
    if (!existing) throw statusError(404, `Channel '${channel}' not found`);
    this._stmt('UPDATE channels SET relay_mode = ? WHERE name = ?').run(cleanMode, ch);
    return this.getChannel(ch);
  }

  hydratePendingRelay(row) {
    if (!row) return null;
    return {
      id: row.id, channel: row.channel, source_seq: Number(row.source_seq),
      from_agent: row.from_agent, target_agent: row.target_agent,
      original_body: row.original_body, edited_body: row.edited_body || '',
      status: row.status, hop: Number(row.hop || 0),
      created_at: Number(row.created_at), resolved_at: row.resolved_at != null ? Number(row.resolved_at) : null,
    };
  }

  createPendingRelay({ channel, source_seq, from_agent, target_agent, original_body, hop = 0 } = {}) {
    const ch = normalizeChannel(channel || 'general');
    const seqNum = Number(source_seq);
    if (!Number.isInteger(seqNum) || seqNum <= 0) throw statusError(400, 'source_seq must be a positive integer');
    const fromClean = normalizeAgent(from_agent, this.aliases) || String(from_agent || '').trim().toLowerCase();
    const targetClean = normalizeAgent(target_agent, this.aliases) || String(target_agent || '').trim().toLowerCase();
    if (!fromClean || !targetClean) throw statusError(400, 'from_agent and target_agent are required');
    const hopNum = Number.isFinite(Number(hop)) && Number(hop) >= 0 ? Math.floor(Number(hop)) : 0;
    const id = `rly_${crypto.randomUUID().slice(0, 12)}`;
    this._stmt(
      `INSERT INTO pending_relays (id, channel, source_seq, from_agent, target_agent, original_body, edited_body, status, hop, created_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, '', 'pending', ?, ?, NULL)`,
    ).run(id, ch, seqNum, fromClean, targetClean, String(original_body ?? ''), hopNum, Date.now());
    return this.getPendingRelay(id);
  }

  listPendingRelays({ channel = null, status = 'pending', limit = 100 } = {}) {
    const w = createWhere();
    const cleanStatus = status != null ? String(status).trim().toLowerCase() : 'pending';
    if (cleanStatus && cleanStatus !== 'all') w.eq('status', cleanStatus);
    if (channel && channel !== 'all' && channel !== '*') w.eq('channel', normalizeChannel(channel));
    const safeLimit = Number.isFinite(Number(limit)) ? Math.max(1, Math.min(500, Math.floor(Number(limit)))) : 100;
    return this._stmt(`SELECT * FROM pending_relays ${w.sql()} ORDER BY created_at ASC, rowid ASC LIMIT ?`)
      .all(...w.params, safeLimit).map((r) => this.hydratePendingRelay(r));
  }

  getPendingRelay(id) {
    const cleanId = String(id || '').trim();
    return cleanId ? this.hydratePendingRelay(this._stmt('SELECT * FROM pending_relays WHERE id = ?').get(cleanId)) : null;
  }

  resolvePendingRelay(id, { status, edited_body = '' } = {}) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;
    const cleanStatus = String(status || '').trim().toLowerCase();
    if (cleanStatus !== 'approved' && cleanStatus !== 'dropped') throw statusError(400, "status must be 'approved' or 'dropped'");
    const res = this._stmt("UPDATE pending_relays SET status = ?, edited_body = ?, resolved_at = ? WHERE id = ? AND status = 'pending'")
      .run(cleanStatus, typeof edited_body === 'string' ? edited_body.trim() : '', Date.now(), cleanId);
    return res.changes ? this.getPendingRelay(cleanId) : null;
  }

  // ---------------- Messages, Mentions, Reactions & Threads ----------------

  #queryByIds(ids, beforeIn, afterIn = '') {
    const suffix = afterIn ? ` ${afterIn}` : '';
    const sql = ids.length === 1 ? `${beforeIn} = ?${suffix}` : `${beforeIn} IN (${sqlPlaceholders(ids.length)})${suffix}`;
    return this._stmt(sql).all(...ids);
  }

  #findBlindPromptByRoundId(roundId) {
    const cands = this._stmt(
      `SELECT * FROM messages INDEXED BY idx_messages_blind_round_id
       WHERE ${BLIND_ROUND_PRED} AND json_extract(meta_json, '$.blind_round.id') IS NOT NULL
         AND json_extract(meta_json, '$.blind_round.id') = ? ORDER BY seq ASC`,
    ).all(roundId);
    for (const r of cands) {
      const meta = safeJsonParse(r.meta_json, {});
      if (meta?.blind_round?.id === roundId) return { row: r, meta };
    }
    return null;
  }

  #findBlindRepliesByRoundId(roundId, cols = '*') {
    return this._stmt(
      `SELECT ${cols} FROM messages INDEXED BY idx_messages_blind_reply_round_id
       WHERE ${BLIND_REPLY_PRED} AND json_extract(meta_json, '$.blind_round_id') IS NOT NULL
         AND json_extract(meta_json, '$.blind_round_id') = ? ORDER BY seq ASC`,
    ).all(roundId).filter((r) => safeJsonParse(r.meta_json, {})?.blind_round_id === roundId);
  }

  #findSealedBlindPrompts(channel = null) {
    const hasCh = Boolean(channel && channel !== 'all' && channel !== '*');
    const idx = hasCh ? 'idx_messages_blind_sealed_ch' : 'idx_messages_blind_sealed_round';
    return this._stmt(
      `SELECT * FROM messages INDEXED BY ${idx}
       WHERE ${BLIND_ROUND_PRED} AND json_extract(meta_json, '$.blind_round.status') = 'sealed'${hasCh ? ' AND channel = ?' : ''}
       ORDER BY seq DESC`,
    ).all(...(hasCh ? [normalizeChannel(channel)] : []));
  }

  #matchBlindPromptForSender(ch, from, requestedBlindRoundId, replyToNum) {
    const isTarget = (row, meta) => {
      const br = meta?.blind_round;
      return Boolean(row && row.channel === ch && br?.status === 'sealed' && Array.isArray(br.targets) && br.targets.includes(from));
    };
    if (requestedBlindRoundId) {
      const hit = this.#findBlindPromptByRoundId(requestedBlindRoundId);
      if (hit && isTarget(hit.row, hit.meta)) return hit;
    }
    if (replyToNum != null) {
      const parentRow = this._stmt('SELECT * FROM messages WHERE seq = ? AND deleted_at IS NULL').get(replyToNum);
      if (parentRow && parentRow.channel === ch && parentRow.meta_json?.includes('blind_round')) {
        const pm = safeJsonParse(parentRow.meta_json, {});
        if (isTarget(parentRow, pm)) return { row: parentRow, meta: pm };
        if (typeof pm?.blind_round_id === 'string' && pm.blind_round_id) {
          const hit = this.#findBlindPromptByRoundId(pm.blind_round_id);
          if (hit && isTarget(hit.row, hit.meta)) return hit;
        }
      }
    }
    for (const r of this.#findSealedBlindPrompts(ch)) {
      const rm = safeJsonParse(r.meta_json, {});
      const br = rm?.blind_round;
      if (isTarget(r, rm) && typeof br.id === 'string' && !(Array.isArray(br.submitted) ? br.submitted : []).includes(from)) {
        return { row: r, meta: rm };
      }
    }
    return null;
  }

  getLatestSeq(workspaceId = null) {
    const cleanWs = normWsFilter(workspaceId);
    const r = cleanWs
      ? this._stmt('SELECT COALESCE(MAX(m.seq), 0) AS seq FROM messages m JOIN channels c ON c.name = m.channel WHERE c.workspace_id = ?').get(cleanWs)
      : this._stmt('SELECT COALESCE(MAX(seq), 0) AS seq FROM messages').get();
    return Number(r?.seq || 0);
  }

  getTotalMessageCount() {
    return Number(this._stmt('SELECT COALESCE(SUM(message_count), 0) AS cnt FROM channel_stats').get()?.cnt || 0);
  }

  getReactionsForSeqs(seqs) {
    const map = new Map();
    if (!seqs.length) return map;
    const rows = this.#queryByIds(seqs, 'SELECT seq, agent_id, reaction FROM message_reactions WHERE seq', 'ORDER BY seq, created_at ASC');
    for (const r of rows) {
      const s = Number(r.seq);
      let bag = map.get(s);
      if (!bag) { bag = {}; map.set(s, bag); }
      (bag[r.reaction] ??= []).push(r.agent_id);
    }
    return map;
  }

  getDeliveriesForSeqs(seqs) {
    const map = new Map();
    if (!seqs.length) return map;
    const rows = this.#queryByIds(
      seqs, 'SELECT seq, agent_id, instance_uid, delivered_at, origin FROM message_deliveries WHERE seq', 'ORDER BY seq, agent_id',
    );
    for (const r of rows) {
      pushMap(map, Number(r.seq), { agent: r.agent_id, at: r.delivered_at, origin: r.origin, ...(r.instance_uid ? { uid: r.instance_uid } : {}) });
    }
    return map;
  }

  getReplyCountsForSeqs(seqs) {
    const map = new Map();
    if (!seqs.length) return map;
    const rows = this.#queryByIds(seqs, 'SELECT reply_to AS seq, COUNT(*) AS cnt FROM messages WHERE deleted_at IS NULL AND reply_to', 'GROUP BY reply_to');
    for (const r of rows) map.set(Number(r.seq), Number(r.cnt));
    return map;
  }

  getReplyPreviewsForSeqs(replyTargets, viewer = null) {
    const map = new Map();
    const unique = [...new Set(replyTargets.filter((n) => Number.isFinite(n)))];
    if (!unique.length) return map;
    const rows = this.#queryByIds(unique, 'SELECT seq, channel, sender, subject, body, deleted_at, meta_json FROM messages WHERE seq');
    const restrictSealed = viewer != null && !this.isOwnerOrSystemViewer(viewer);
    const normViewer = restrictSealed ? normalizeAgent(viewer, this.aliases) : '';
    for (const r of rows) {
      const sealedHidden = restrictSealed && r.sender !== normViewer
        && r.meta_json?.includes('blind_sealed') && safeJsonParse(r.meta_json, {})?.blind_sealed === true;
      const preview = r.deleted_at ? '[deleted message]' : sealedHidden ? '[sealed message]' : (r.subject || r.body.split(/\r?\n/)[0] || '').slice(0, 90);
      map.set(Number(r.seq), { seq: Number(r.seq), channel: r.channel, sender: r.sender, preview });
    }
    return map;
  }

  getAcksForSeqs(seqs) {
    const map = new Map();
    if (!seqs.length) return map;
    for (const r of this.#queryByIds(seqs, 'SELECT seq, agent_id, acked_at FROM message_acks WHERE seq', 'ORDER BY seq, acked_at ASC')) {
      pushMap(map, Number(r.seq), { agent: r.agent_id, acked_at: r.acked_at });
    }
    return map;
  }

  #formatMessage({
    seq, id, channel, sender, to, mentions, reply_to, reply_count = 0, reply_preview = null,
    kind, subject, body, files, meta, pinned = false, reactions = {}, delivered_to = [],
    ack_required = false, delivery_mode = 'steer', acks = [], awaiting_ack = [],
    proposal_status = null, proposal_decided_by = null, proposal_decision_note = null,
    proposal_decided_at = null, edited_at = null, deleted_at = null, created_at,
  }) {
    return {
      seq, id, channel, sender, to, mentions, reply_to, reply_count, reply_preview,
      kind, subject, body, files, meta, pinned, reactions, delivered_to,
      ack_required, delivery_mode, acks, awaiting_ack,
      proposal_status: proposal_status || (kind === 'proposal' ? 'pending' : null),
      proposal_decided_by, proposal_decision_note, proposal_decided_at,
      edited_at, deleted_at, created_at,
    };
  }

  hydrateMessages(rows, { viewer = null } = {}) {
    if (!rows.length) return [];
    const seqs = [];
    const replyTargets = [];
    for (const r of rows) {
      seqs.push(Number(r.seq));
      if (r.reply_to != null) replyTargets.push(Number(r.reply_to));
    }
    const reactionsMap = this.getReactionsForSeqs(seqs);
    const replyCounts = this.getReplyCountsForSeqs(seqs);
    const replyPreviews = replyTargets.length ? this.getReplyPreviewsForSeqs(replyTargets, viewer) : new Map();
    const deliveries = this.getDeliveriesForSeqs(seqs);
    const acksMap = this.getAcksForSeqs(seqs);
    return rows.map((r) => {
      const seq = Number(r.seq);
      const replyTo = r.reply_to != null ? Number(r.reply_to) : null;
      const toList = safeJsonParse(r.to_agents_json, []);
      const mentionsList = safeJsonParse(r.mentions_json, []);
      const deliveredTo = deliveries.get(seq) || [];
      const acks = acksMap.get(seq) || [];
      const metaObj = safeJsonParse(r.meta_json, {});
      const ackRequired = Boolean(r.ack_required);
      let awaitingAck = [];
      if (ackRequired && !r.deleted_at) {
        const ackedSet = new Set(acks.map((a) => a.agent));
        const targets = new Set();
        for (const d of deliveredTo) if (d.agent && d.agent !== '*' && d.agent !== r.sender) targets.add(d.agent);
        if (targets.size === 0 && !metaObj?.delivery_checked) {
          for (const t of [...mentionsList, ...toList]) if (t && t !== '*' && t !== r.sender) targets.add(t);
        }
        awaitingAck = [...targets].filter((t) => !ackedSet.has(t));
      }
      return this.#formatMessage({
        seq, id: r.id, channel: r.channel, sender: r.sender, to: toList, mentions: mentionsList,
        reply_to: replyTo, reply_count: replyCounts.get(seq) || 0,
        reply_preview: replyTo ? replyPreviews.get(replyTo) || null : null,
        kind: r.kind, subject: r.subject, body: r.deleted_at ? '[deleted]' : r.body,
        files: safeJsonParse(r.files_json, []), meta: metaObj, pinned: Boolean(r.pinned),
        reactions: reactionsMap.get(seq) || {}, delivered_to: deliveredTo, ack_required: ackRequired,
        delivery_mode: r.delivery_mode || 'steer', acks, awaiting_ack: awaitingAck,
        proposal_status: r.proposal_status, proposal_decided_by: r.proposal_decided_by || null,
        proposal_decision_note: r.proposal_decision_note || null, proposal_decided_at: r.proposal_decided_at || null,
        edited_at: r.edited_at || null, deleted_at: r.deleted_at || null, created_at: r.created_at,
      });
    });
  }

  hydrateMessage(r, opts = undefined) {
    return r ? this.hydrateMessages([r], opts)[0] : null;
  }

  postMessage(params) {
    return this.#postMessage(params);
  }

  #renewPostLeases(from) {
    if (from === 'system') return;
    try { this.renewAgentLeases(from); } catch { /* never fail a committed post */ }
  }

  #postMessage({
    channel = 'general', sender = 'system', to = [], reply_to = null, kind = 'chat', subject = '', body = '',
    files = [], meta = {}, created_at = null, client = null, allowArchived = false,
    screenshot = null, screenshots = screenshot ? [screenshot] : [], ack_required = false,
    delivery_mode = 'steer', proposal_status = null, activeWaiters = new Set(), requireBlindRound = false,
  }, { inTransaction = false } = {}) {
    const ch = normalizeChannel(channel);
    const from = normalizeAgent(sender, this.aliases) || 'system';
    const text = String(body ?? '').trim();
    if (!text) throw new Error('Message body cannot be empty');
    if (!Array.isArray(screenshots) || screenshots.length > MAX_SCREENSHOTS) throw statusError(413, `Choose up to ${MAX_SCREENSHOTS} screenshots`);
    let screenshotBytes = 0;
    for (const item of screenshots) {
      if (!item || !SCREENSHOT_MIME_EXT[item.mime] || !(item.image instanceof Uint8Array)) throw statusError(400, 'Invalid screenshot');
      screenshotBytes += item.image.length;
      if (item.image.length > MAX_SCREENSHOT_BYTES || screenshotBytes > MAX_GALLERY_BYTES) throw statusError(413, 'Screenshots exceed size limit');
    }
    let chRow = this._stmt('SELECT name, archived, workspace_id, members_restricted, auto_notify FROM channels WHERE name = ?').get(ch);
    if (!allowArchived && chRow?.archived) throw statusError(409, `#${ch} is archived. Unarchive it to post there.`);
    this.assertAgentAllowed(from, ch);
    if (!chRow) {
      const c = this.ensureChannel(ch, '', from);
      chRow = {
        name: c?.name || ch, archived: c?.archived ? 1 : 0,
        workspace_id: c?.workspace_id || 'default', members_restricted: c?.members_restricted ? 1 : 0,
        auto_notify: c?.auto_notify ? 1 : 0,
      };
    }
    const wsId = chRow.workspace_id || 'default';
    let rawKnownAgents = this._stmt('SELECT id, status, last_seen, client, metadata_json FROM agents').all();
    let fromExistingRow = from !== 'system' ? rawKnownAgents.find((a) => a.id === from) || null : null;
    if (from !== 'system' && !fromExistingRow) {
      if (inTransaction) this.upsertAgent({ id: from, status: 'online', client });
      else this.touchAgent(from, 'online', client);
      rawKnownAgents = this._stmt('SELECT id, status, last_seen, client, metadata_json FROM agents').all();
      fromExistingRow = rawKnownAgents.find((a) => a.id === from) || null;
    }
    const knownMetaById = new Map(), knownRowById = new Map(), uids = new Map(), blockedRecipients = new Set();
    const parsedKnownAgents = rawKnownAgents.map((a) => {
      const ameta = safeJsonParse(a.metadata_json, {});
      knownMetaById.set(a.id, ameta);
      knownRowById.set(a.id, a);
      if (ameta?.instance_uid) uids.set(a.id, String(ameta.instance_uid));
      if (this.#isAgentBlockedInChannel(ameta, ch)) blockedRecipients.add(a.id);
      return { id: a.id, status: a.status, last_seen: a.last_seen, metadata: ameta };
    });
    const rawToList = Array.isArray(to) ? to : typeof to === 'string' && to ? to.split(/[,\s]+/) : [];
    const toHasAll = rawToList.some((t) => ['all', 'everyone', 'team'].includes(String(t || '').trim().toLowerCase().replace(/^@/, '')));
    const { mentions: rawTextMentions, mentionAll: textMentionAll, unresolved, unknown } = extractMentions(`${subject}\n${text}`, [], {
      aliases: this.aliases, knownAgents: parsedKnownAgents, defaultHuman: this.defaultHuman, expandAll: false,
    });
    const mentionAll = Boolean(textMentionAll || toHasAll);
    const uniqueExplicitTo = [
      ...new Set(rawToList.map((t) => normalizeAgent(t, this.aliases)).filter((t) => t && !['all', 'everyone', 'team'].includes(t))),
    ];
    const { memberSet, kickedSet } = this.#loadRosterSets(wsId, ch);
    const restricted = Boolean(chRow.members_restricted);
    const autoNotify = Boolean(chRow.auto_notify);
    const isAllowedInChannelFast = (agentId) => {
      const cleanId = this.normalizeRosterAgentId(agentId);
      if (!cleanId) return false;
      if (cleanId === 'system' || cleanId === this.defaultHuman) return true;
      const normId = normalizeAgent(cleanId, this.aliases);
      if (blockedRecipients.has(cleanId) || (normId && blockedRecipients.has(normId)) || kickedSet.has(cleanId)) return false;
      return restricted ? memberSet.has(cleanId) : true;
    };
    const waiters = toSet(activeWaiters);
    const resolveRoomAudience = () => {
      const targets = [];
      for (const id of new Set([...knownMetaById.keys(), ...memberSet, ...waiters])) {
        if (this.#isReservedAgent(id) || id === from || blockedRecipients.has(id)) continue;
        const ameta = knownMetaById.get(id), arow = knownRowById.get(id), isExplicitMember = memberSet.has(id);
        if (ameta?.placeholder && !isExplicitMember) continue;
        if (!isExplicitMember) {
          if (!ameta?.managed) {
            if ((waiters.has(id) ? 'waiting' : arow ? this.computeEffectiveStatus(arow, waiters) : 'offline') === 'offline') continue;
          } else if (ameta?.auth_paused) continue;
        }
        if (this.#isRoleKicked(ameta, id, isExplicitMember, kickedSet)) continue;
        if (isAllowedInChannelFast(id)) targets.push(id);
      }
      return targets;
    };
    const directMentionSet = new Set(rawTextMentions.filter((m) => m !== from));
    const expanded = new Set(directMentionSet);
    if (mentionAll) {
      for (const id of resolveRoomAudience()) expanded.add(id);
    }
    const finalMentions = [...expanded];
    const cleanFiles = (Array.isArray(files) ? files : []).map((f) => String(f).trim()).filter(Boolean);
    const id = crypto.randomUUID(), ts = created_at || nowIso();
    const cleanKind = String(kind || 'chat'), cleanSubject = String(subject || '').slice(0, 240);
    const cleanAckReq = ack_required ? 1 : 0;
    const cleanDeliveryMode = String(delivery_mode || 'steer').trim().toLowerCase() === 'queue' ? 'queue' : 'steer';
    const rawPropStatus = String(proposal_status || '').toLowerCase();
    const cleanProposalStatus = cleanKind === 'proposal'
      ? (['pending', 'approved', 'changes_requested', 'rejected'].includes(rawPropStatus) ? rawPropStatus : 'pending')
      : proposal_status ? rawPropStatus : null;
    let replyToNum = reply_to != null && Number.isFinite(Number(reply_to)) ? Number(reply_to) : null;

    const requestedBlindRoundId = typeof meta?.blind_round_id === 'string' ? meta.blind_round_id.trim() : '';
    const isBlindRequest = requireBlindRound || meta?.blind_compare === true || meta?.blind === true;
    const metaObj = { ...meta, delivery_checked: true };
    delete metaObj.blind_sealed; delete metaObj.blind_round; delete metaObj.blind_round_id;
    if (isBlindRequest) {
      const excludedTargets = new Set([from, 'human', this.defaultHuman, 'system', 'all', 'everyone', 'team', '*'].filter(Boolean));
      const blindTargets = [];
      for (const t of [...uniqueExplicitTo, ...finalMentions]) {
        const norm = normalizeAgent(t, this.aliases);
        if (norm && !excludedTargets.has(norm) && !blindTargets.includes(norm)) blindTargets.push(norm);
      }
      if (requireBlindRound && blindTargets.length < 2) {
        throw statusError(422, 'Blind comparison needs two different agents. Check their handles and try again.');
      }
      if (blindTargets.length >= 2) {
        metaObj.blind_round = {
          id: `bld_${crypto.randomUUID().slice(0, 12)}`, targets: blindTargets, submitted: [],
          status: 'sealed', created_at: ts, revealed_at: null,
        };
        metaObj.compare = true; metaObj.blind_compare = true;
      }
    }
    if (screenshots.length) metaObj.screenshot = true;
    if (screenshots.length > 1) metaObj.screenshot_count = screenshots.length;
    if (mentionAll) { metaObj.mention_all = true; metaObj.direct_mentions = [...directMentionSet]; }
    if (unresolved?.length) metaObj.unresolved_mentions = unresolved;
    if (unknown?.length) metaObj.unknown_mentions = unknown;

    // Channel auto_notify ("Reply without @mention"): route plain human posts to every eligible AI in the room.
    const isHumanSender = from === this.defaultHuman || from === 'human';
    const isSyntheticPost = Boolean(metaObj.managed_notice || metaObj.forked_from_channel || metaObj.merged_from_channel);
    if (
      autoNotify &&
      isHumanSender &&
      cleanKind !== 'status' &&
      !isBlindRequest &&
      !isSyntheticPost &&
      !mentionAll &&
      uniqueExplicitTo.length === 0 &&
      rawTextMentions.length === 0 &&
      !(unresolved?.length) &&
      !(unknown?.length)
    ) {
      const autoTargets = [...new Set(
        resolveRoomAudience()
          .map((aid) => normalizeAgent(aid, this.aliases))
          .filter((aid) => aid && aid !== from && !this.#isReservedAgent(aid)),
      )].sort();
      if (autoTargets.length > 0) {
        uniqueExplicitTo.push(...autoTargets);
        metaObj.auto_notify_targets = autoTargets;
      }
    }

    const deliveredTo = [];
    let autoRevealed = false;
    const insert = () => {
      if (from !== 'system' && fromExistingRow) this.#touchExistingAgent(fromExistingRow, 'online', client);
      const isAiSender =
        from !== this.defaultHuman && from !== 'human' && from !== 'system' &&
        cleanKind !== 'status' && !metaObj.managed_notice && !metaObj.blind_round;
      const matchedBlind = isAiSender ? this.#matchBlindPromptForSender(ch, from, requestedBlindRoundId, replyToNum) : null;
      if (matchedBlind) {
        metaObj.blind_round_id = matchedBlind.meta.blind_round.id;
        metaObj.blind_sealed = true;
        if (replyToNum == null) replyToNum = Number(matchedBlind.row.seq);
      }
      const info = this._stmt(`
        INSERT INTO messages (id, channel, sender, to_agents_json, mentions_json, reply_to, kind, subject, body, files_json, meta_json, ack_required, delivery_mode, proposal_status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, ch, from, JSON.stringify(uniqueExplicitTo), JSON.stringify(finalMentions),
        replyToNum, cleanKind, cleanSubject, text, JSON.stringify(cleanFiles),
        JSON.stringify(metaObj), cleanAckReq, cleanDeliveryMode, cleanProposalStatus, ts,
      );
      const newSeq = Number(info.lastInsertRowid);
      if (screenshots.length) {
        const [first, ...rest] = screenshots;
        this._stmt('INSERT INTO message_screenshots (seq, mime, image) VALUES (?, ?, ?)').run(newSeq, first.mime, first.image);
        if (rest.length) {
          const insImg = this._stmt('INSERT INTO message_screenshot_items (seq, position, mime, image) VALUES (?, ?, ?, ?)');
          rest.forEach((item, i) => insImg.run(newSeq, i + 1, item.mime, item.image));
        }
      }
      const mentionTargets = new Set([...finalMentions, ...uniqueExplicitTo]);
      if (mentionAll) mentionTargets.add('*');
      if (mentionTargets.size > 0) {
        const ins = this._stmt('INSERT OR IGNORE INTO message_mentions (seq, agent_id) VALUES (?, ?)');
        for (const target of mentionTargets) ins.run(newSeq, target);
      }
      if (replyToNum != null && from !== 'system') {
        if (this._stmt('SELECT ack_required FROM messages WHERE seq = ? AND deleted_at IS NULL').get(replyToNum)?.ack_required) {
          this._stmt('INSERT OR IGNORE INTO message_acks (seq, agent_id, acked_at) VALUES (?, ?, ?)').run(replyToNum, from, ts);
        }
      }
      const deliverTargets = new Set([...finalMentions, ...uniqueExplicitTo]);
      if (deliverTargets.size > 0) {
        const deliver = this._stmt("INSERT OR IGNORE INTO message_deliveries (seq, agent_id, instance_uid, delivered_at, origin) VALUES (?, ?, ?, ?, 'send')");
        for (const target of deliverTargets) {
          if (!target || target === from || target === '*' || blockedRecipients.has(target)) continue;
          if (this.#isRoleKicked(knownMetaById.get(target), target, memberSet.has(target), kickedSet)) continue;
          if (isAllowedInChannelFast(target)) {
            const uid = uids.get(target) || '';
            deliver.run(newSeq, target, uid, ts);
            deliveredTo.push({ agent: target, at: ts, origin: 'send', ...(uid ? { uid } : {}) });
          }
        }
      }
      if (matchedBlind) {
        const round = matchedBlind.meta.blind_round;
        const nextSubmitted = Array.isArray(round.submitted) ? [...round.submitted] : [];
        if (!nextSubmitted.includes(from)) nextSubmitted.push(from);
        matchedBlind.meta.blind_round = { ...round, submitted: nextSubmitted };
        this._stmt('UPDATE messages SET meta_json = ? WHERE seq = ?').run(JSON.stringify(matchedBlind.meta), Number(matchedBlind.row.seq));
        if (Array.isArray(round.targets) && round.targets.length > 0 && round.targets.every((t) => nextSubmitted.includes(t))) {
          this.revealBlindRound(round.id, { revealedBy: 'auto', inTransaction: true });
          autoRevealed = true;
        }
      }
      return newSeq;
    };
    const seq = inTransaction ? insert() : this.#withTx(insert);
    if (!inTransaction && fromExistingRow) this.#renewPostLeases(from);
    if (seq && screenshots.length) {
      screenshots.forEach((item, index) => {
        try { this.cacheScreenshot(seq, index, item.mime, item.image); } catch { /* BLOB committed in SQLite */ }
      });
    }
    if (autoRevealed) return this.hydrateMessage(this._stmt('SELECT * FROM messages WHERE seq = ?').get(seq));

    deliveredTo.sort((a, b) => (a.agent < b.agent ? -1 : a.agent > b.agent ? 1 : 0));
    const replyPreview = replyToNum != null ? this.getReplyPreviewsForSeqs([replyToNum]).get(replyToNum) || null : null;
    const ackRequiredBool = Boolean(cleanAckReq);
    const awaitingAck = ackRequiredBool
      ? [...new Set(deliveredTo.map((d) => d.agent).filter((a) => a && a !== '*' && a !== from))]
      : [];
    return this.#formatMessage({
      seq, id, channel: ch, sender: from, to: uniqueExplicitTo, mentions: finalMentions,
      reply_to: replyToNum, reply_preview: replyPreview, kind: cleanKind, subject: cleanSubject,
      body: text, files: cleanFiles, meta: metaObj, delivered_to: deliveredTo,
      ack_required: ackRequiredBool, delivery_mode: cleanDeliveryMode, awaiting_ack: awaitingAck,
      proposal_status: cleanProposalStatus, created_at: ts,
    });
  }

  getMessage(seq) {
    return this.hydrateMessage(this._stmt('SELECT * FROM messages WHERE seq = ?').get(Number(seq)));
  }

  // ---------------- Blind Compare Mode (Anti-Anchoring Sealed Rounds) ----------------

  isOwnerOrSystemViewer(viewerAgent, { defaultHuman = this.defaultHuman } = {}) {
    if (viewerAgent == null) return true;
    const trimmed = String(viewerAgent).trim();
    if (!trimmed) return true;
    const raw = trimmed.toLowerCase().replace(/^@/, '');
    if (!raw) return false;
    if (raw === 'human' || raw === 'system') return true;
    const norm = normalizeAgent(raw, this.aliases);
    if (!norm) return false;
    const human = normalizeAgent(defaultHuman || this.defaultHuman || 'human', this.aliases) || 'human';
    return norm === human || norm === 'human' || norm === 'system';
  }

  filterMessagesForViewer(messages, viewerAgent, { defaultHuman = this.defaultHuman } = {}) {
    if (!Array.isArray(messages)) return [];
    if (this.isOwnerOrSystemViewer(viewerAgent, { defaultHuman })) return messages;
    const viewer = normalizeAgent(viewerAgent, this.aliases);
    return messages.filter((m) => !(m?.meta?.blind_sealed === true && (!viewer || m.sender !== viewer)));
  }

  isMessageHiddenForViewer(message, viewerAgent, { defaultHuman = this.defaultHuman } = {}) {
    if (!message || message.meta?.blind_sealed !== true) return false;
    if (this.isOwnerOrSystemViewer(viewerAgent, { defaultHuman })) return false;
    const viewer = normalizeAgent(viewerAgent, this.aliases);
    return !viewer || message.sender !== viewer;
  }

  getActiveBlindRounds(channel = null) {
    return this.hydrateMessages(this.#findSealedBlindPrompts(channel)).filter(
      (m) => m.meta?.blind_round?.status === 'sealed' && typeof m.meta.blind_round.id === 'string',
    );
  }

  getBlindRoundById(roundId) {
    const cleanId = String(roundId || '').trim();
    if (!cleanId) return null;
    const hit = this.#findBlindPromptByRoundId(cleanId);
    if (!hit) return null;
    const prompt = this.hydrateMessage(hit.row);
    const replies = this.hydrateMessages(this.#findBlindRepliesByRoundId(cleanId));
    return { round: prompt.meta.blind_round, prompt, replies };
  }

  revealBlindRound(roundId, { revealedBy = 'human', inTransaction = false } = {}) {
    const cleanId = String(roundId || '').trim();
    if (!cleanId) return null;
    const revealer = revealedBy === 'auto' ? 'auto' : normalizeAgent(revealedBy || this.defaultHuman || 'human', this.aliases) || 'human';

    const doReveal = () => {
      const hit = this.#findBlindPromptByRoundId(cleanId);
      if (!hit) return null;
      const round = hit.meta.blind_round;
      const alreadyRevealed = round.status === 'revealed';
      if (!alreadyRevealed) {
        hit.meta.blind_round = { ...round, status: 'revealed', revealed_at: nowIso(), revealed_by: revealer };
        this._stmt('UPDATE messages SET meta_json = ? WHERE seq = ?').run(JSON.stringify(hit.meta), Number(hit.row.seq));
      }
      const upd = this._stmt('UPDATE messages SET meta_json = ? WHERE seq = ?');
      for (const r of this.#findBlindRepliesByRoundId(cleanId, 'seq, meta_json')) {
        const rm = safeJsonParse(r.meta_json, {});
        if (rm.blind_sealed !== false) {
          rm.blind_sealed = false;
          upd.run(JSON.stringify(rm), Number(r.seq));
        }
      }
      return alreadyRevealed;
    };

    const alreadyRevealed = inTransaction ? doReveal() : this.#withTx(doReveal);
    if (alreadyRevealed === null) return null;
    const data = this.getBlindRoundById(cleanId);
    if (!data) return null;
    return { ok: true, ...(alreadyRevealed ? { already_revealed: true } : {}), round: data.round, prompt: data.prompt, replies: data.replies };
  }

  getScreenshot(seq, position = 0) {
    return this._stmt(
      'SELECT s.mime, s.image FROM all_message_screenshots s JOIN messages m ON m.seq = s.seq WHERE s.seq = ? AND s.position = ? AND m.deleted_at IS NULL',
    ).get(seq, position);
  }

  screenshotPath(seq, index, mime) {
    if (!this.screenshotDir || !Number.isSafeInteger(seq) || seq <= 0 || !Number.isInteger(index) || index < 0 || index >= MAX_SCREENSHOTS) return null;
    const ext = SCREENSHOT_MIME_EXT[mime];
    return ext ? path.join(this.screenshotDir, `${seq}_${index}.${ext}`) : null;
  }

  getScreenshotMetadataForSeqs(seqs) {
    const validSeqs = [...new Set(seqs.map(Number).filter((s) => Number.isSafeInteger(s) && s > 0))];
    const result = new Map();
    if (!validSeqs.length) return result;
    const rows = this._stmt(
      `SELECT s.seq, s.position, s.mime, length(s.image) AS bytes
       FROM all_message_screenshots s JOIN messages m ON m.seq = s.seq
       WHERE s.seq IN (${sqlPlaceholders(validSeqs.length)}) AND m.deleted_at IS NULL ORDER BY s.seq, s.position`,
    ).all(...validSeqs);
    for (const row of rows) {
      const seq = Number(row.seq), index = Number(row.position), bytes = Number(row.bytes);
      const candidate = this.screenshotPath(seq, index, row.mime);
      let cached = false;
      if (candidate) {
        try { const st = fs.lstatSync(candidate); cached = st.isFile() && st.size === bytes; } catch { cached = false; }
      }
      pushMap(result, seq, { index, mime: row.mime, bytes, path: cached ? candidate : null });
    }
    return result;
  }

  getScreenshotItem(seq, index) {
    const num = Number(seq);
    const position = Number(index);
    if (!Number.isSafeInteger(num) || num <= 0 || !Number.isInteger(position) || position < 0 || position >= MAX_SCREENSHOTS) return null;
    const row = this.getScreenshot(num, position);
    if (!row) return null;
    const image = Buffer.from(row.image);
    let cachedPath = null;
    try { cachedPath = this.cacheScreenshot(num, position, row.mime, image)?.path || null; } catch { cachedPath = null; }
    return { index: position, mime: row.mime, bytes: image.length, path: cachedPath, image };
  }

  cacheScreenshot(seq, index, mime, bytes) {
    const image = Buffer.from(bytes);
    const filePath = this.screenshotPath(seq, index, mime);
    if (!filePath) return { index, mime, bytes: image.length, path: null, image };
    fs.mkdirSync(this.screenshotDir, { recursive: true, mode: 0o700 });
    try {
      if (fs.lstatSync(this.screenshotDir).isSymbolicLink()) return { index, mime, bytes: image.length, path: null, image };
    } catch { /* ignore */ }
    let needsWrite = true;
    let fd;
    try {
      fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      const st = fs.fstatSync(fd);
      if (st.isFile() && st.size === image.length && fs.readFileSync(fd).equals(image)) needsWrite = false;
    } catch (err) {
      if (err?.code === 'ELOOP') return { index, mime, bytes: image.length, path: null, image };
    } finally {
      if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    }
    if (needsWrite) {
      const tmpPath = `${filePath}.${crypto.randomUUID()}.partial`;
      try {
        fs.writeFileSync(tmpPath, image, { flag: 'wx', mode: 0o600 });
        retryFsOp(() => fs.renameSync(tmpPath, filePath), 4);
      } finally {
        try { fs.unlinkSync(tmpPath); } catch { /* already renamed */ }
      }
    }
    return { index, mime, bytes: image.length, path: filePath, image };
  }

  screenshotCachePaths(seq) {
    return this._stmt('SELECT position, mime FROM all_message_screenshots WHERE seq = ? ORDER BY position')
      .all(seq)
      .map((row) => this.screenshotPath(Number(seq), Number(row.position), row.mime))
      .filter(Boolean);
  }

  removeScreenshotCache(paths, { bestEffort = false } = {}) {
    for (const filePath of paths) {
      try {
        retryFsOp(() => {
          try { fs.unlinkSync(filePath); } catch (err) { if (err?.code !== 'ENOENT') throw err; }
        }, 3);
      } catch (err) {
        if (!bestEffort) throw err;
      }
    }
  }

  // A read-only index over room starters and their direct replies. Group before
  // paging so a long discussion occupies a single slot, even on older pages.
  listThreads({ workspace, query = '', review = false, saved = null, before = null, limit = 30 }) {
    const size = Math.max(1, Math.min(60, Math.trunc(Number(limit)) || 30));
    const search = String(query).trim().slice(0, 160);
    const activeChannels = this._stmt('SELECT name, display_name FROM channels WHERE workspace_id = ? AND archived = 0').all(workspace);
    const savedIds = Array.isArray(saved) ? saved : null;
    if (!activeChannels.length || (savedIds !== null && savedIds.length === 0)) return { threads: [], next: null };

    const want = size + 1;
    const reviewCond = review ? 'AND (t.pending_seq IS NOT NULL OR t.interrupted = 1)' : '';
    const beforeCond = before !== null ? 'AND t.latest_seq < ?' : '';
    const paginate = (rows) => ({ threads: rows.slice(0, size), next: rows.length > size ? rows[size - 1].latest : null });
    const answersSql = `CASE WHEN t.replies >= 2 AND (json_type(r.meta_json, '$.compare.agents') = 'array'
        OR json_extract(r.meta_json, '$.blind_round.status') = 'revealed') THEN (
          SELECT count(DISTINCT v.sender) FROM messages v
          WHERE v.reply_to = r.seq AND v.deleted_at IS NULL AND v.channel = r.channel
            AND coalesce(json_extract(v.meta_json, '$.blind_sealed'), 0) = 0 AND trim(v.body) <> ''
            AND v.sender IN (SELECT value FROM json_each(coalesce(
              json_extract(r.meta_json, '$.compare.agents'), json_extract(r.meta_json, '$.blind_round.targets'))))
      ) ELSE 0 END AS answers`;
    const rootVisibleCond = `r.deleted_at IS NULL AND r.reply_to IS NULL AND ${blindVisibleSql('r')}
      AND (t.replies > 0 OR r.sender <> 'system' OR t.pending_seq IS NOT NULL)`;
    const coreCols = `r.seq, r.id, r.channel, r.sender,
      substr(coalesce(nullif(json_extract(r.meta_json,'$.compare.prompt'),''), nullif(r.subject, ''), r.body), 1, 180) AS title,
      ${answersSql}, t.replies, t.latest_seq AS latest, t.pending_seq AS pending,
      last.sender AS last_sender, last.created_at AS updated, t.interrupted`;
    const latestMatchCols = 't.latest_seq AS matched, last.sender AS match_sender, substr(last.body, 1, 220) AS preview';
    const threadFrom = 'FROM thread_index t JOIN messages r ON r.seq = t.root_seq AND r.channel = t.channel JOIN messages last ON last.seq = t.latest_seq';

    // Fast path 1: no text query & no saved filter -> 2-phase lightweight index merge, hydrating only top (size + 1).
    if (!search && savedIds === null) {
      const fanOut = (stmt, perChLimit, sortKey) => {
        let out = [], newestTail = null;
        for (const c of activeChannels) {
          const rows = before !== null ? stmt.all(c.name, before, perChLimit) : stmt.all(c.name, perChLimit);
          if (rows.length === perChLimit) newestTail = Math.max(newestTail ?? 0, rows.at(-1)[sortKey]);
          if (rows.length) out = out.length ? (out.push(...rows), out) : rows;
        }
        if (activeChannels.length > 1 && out.length > 1) out.sort((a, b) => b[sortKey] - a[sortKey]);
        return { rows: out, newestTail };
      };
      const indexStmt = this._stmt(
        `SELECT t.root_seq, t.channel, t.latest_seq, t.replies, t.pending_seq, t.interrupted
         FROM thread_index t WHERE t.channel = ? ${beforeCond} ${reviewCond} ORDER BY t.latest_seq DESC LIMIT ?`,
      );
      const { rows: indexRows, newestTail } = fanOut(indexStmt, want + 10, 'latest_seq');
      const hydrateOneStmt = this._stmt(`SELECT ${coreCols}, ${latestMatchCols} ${threadFrom} WHERE t.root_seq = ? AND t.channel = ? AND ${rootVisibleCond}`);
      const collected = [];
      for (let i = 0; i < indexRows.length && collected.length < want; i++) {
        const row = hydrateOneStmt.get(indexRows[i].root_seq, indexRows[i].channel);
        if (row) collected.push(row);
      }
      // Each capped channel may still have unseen roots just below its last
      // candidate. Older rows from other channels cannot safely fill that gap.
      if (newestTail === null || (collected.length === want && collected.at(-1).latest >= newestTail)) return paginate(collected);
      const perChStmt = this._stmt(
        `SELECT ${coreCols}, ${latestMatchCols} ${threadFrom}
         WHERE t.channel = ? ${beforeCond} ${reviewCond} AND ${rootVisibleCond} ORDER BY t.latest_seq DESC LIMIT ?`,
      );
      return paginate(fanOut(perChStmt, want, 'latest').rows.slice(0, want));
    }

    // Fast path 2: saved list without text query -> drive directly from UNIQUE messages(id).
    if (!search && savedIds !== null) {
      const chSet = new Set(activeChannels.map((c) => c.name));
      const rows = this._stmt(`
        SELECT ${coreCols}, ${latestMatchCols}
        FROM messages r JOIN thread_index t ON t.root_seq = r.seq AND t.channel = r.channel
        JOIN messages last ON last.seq = t.latest_seq
        WHERE r.id IN (${sqlPlaceholders(savedIds.length)}) ${beforeCond} ${reviewCond} AND ${rootVisibleCond}
        ORDER BY t.latest_seq DESC
      `).all(...(before !== null ? [...savedIds, before] : savedIds)).filter((row) => chSet.has(row.channel));
      return paginate(rows.slice(0, want));
    }

    // Path 3: Text search (FTS5 trigram + thread_index, with exact instr(lower()) verification).
    const qLow = search.toLowerCase(), matchedChannels = [], otherChannels = [];
    for (const c of activeChannels) {
      (`#${c.display_name || c.name}`.toLowerCase().includes(qLow) ? matchedChannels : otherChannels).push(c.name);
    }
    const savedSet = savedIds !== null ? new Set(savedIds) : null;
    const candidatesByKey = new Map();
    const addCand = (root, channel, matched, latest) => candidatesByKey.set(`${root}\0${channel}`, { root, channel, matched, latest });

    if (matchedChannels.length > 0 && savedIds === null) {
      const chStmt = this._stmt(
        `SELECT t.root_seq, t.channel, t.latest_seq FROM thread_index t
         JOIN messages r ON r.seq = t.root_seq AND r.channel = t.channel
         WHERE t.channel = ? ${beforeCond} ${reviewCond} AND ${rootVisibleCond} ORDER BY t.latest_seq DESC LIMIT ?`,
      );
      for (const chName of matchedChannels) {
        for (const r of before !== null ? chStmt.all(chName, before, want) : chStmt.all(chName, want)) {
          addCand(r.root_seq, r.channel, r.latest_seq, r.latest_seq);
        }
      }
    } else if (matchedChannels.length > 0 && savedIds !== null) {
      const chSet = new Set(matchedChannels);
      const rows = this._stmt(
        `SELECT t.root_seq, t.channel, t.latest_seq FROM messages r JOIN thread_index t ON t.root_seq = r.seq AND t.channel = r.channel
         WHERE r.id IN (${sqlPlaceholders(savedIds.length)}) ${beforeCond} ${reviewCond}`,
      ).all(...(before !== null ? [...savedIds, before] : savedIds));
      for (const r of rows) if (chSet.has(r.channel)) addCand(r.root_seq, r.channel, r.latest_seq, r.latest_seq);
    }

    let searchTail = null;
    const searchLimit = savedIds === null ? want + 16 : 0;
    const runOtherChannelsSearch = (capLimit, visibleOnly = false) => {
      const chPh = sqlPlaceholders(otherChannels.length), charLen = [...search].length;
      const canUseTrigram = this.trigramFtsAvailable && charLen >= 3 && !(search.startsWith('@') && charLen < 4);
      const limitClause = capLimit > 0 ? 'LIMIT ?' : '';
      const extraArgs = [...(before !== null ? [before] : []), ...(capLimit > 0 ? [capLimit] : [])];
      const buildSql = (fromJoin, extraWhere) => `
        SELECT t.root_seq AS root, t.channel, t.latest_seq AS latest, max(m.seq) AS matched
        FROM ${fromJoin}
        JOIN thread_index t ON t.root_seq = coalesce(m.reply_to, m.seq) AND t.channel = m.channel
        ${visibleOnly ? 'JOIN messages r ON r.seq = t.root_seq AND r.channel = t.channel' : ''}
        WHERE ${extraWhere}m.channel IN (${chPh}) AND m.deleted_at IS NULL AND ${blindVisibleSql('m')}
          AND (instr(lower(m.subject), ?) OR instr(lower(m.body), ?) OR instr(lower('@' || m.sender), ?))
          ${beforeCond} ${reviewCond} ${visibleOnly ? `AND ${rootVisibleCond}` : ''}
        GROUP BY t.root_seq, t.channel ORDER BY t.latest_seq DESC ${limitClause}
      `;
      if (canUseTrigram) {
        const esc = search.replace(/"/g, '""');
        const triExpr = search.startsWith('@')
          ? `{subject body} : "${esc}" OR sender : "${search.slice(1).replace(/"/g, '""')}"`
          : `{subject body sender} : "${esc}"`;
        try {
          return this._stmt(
            buildSql('messages_trigram_fts JOIN messages m ON m.seq = messages_trigram_fts.rowid', 'messages_trigram_fts MATCH ? AND '),
          ).all(triExpr, ...otherChannels, qLow, qLow, qLow, ...extraArgs);
        } catch { /* fall back to direct scan */ }
      }
      return this._stmt(buildSql('messages m', '')).all(...otherChannels, qLow, qLow, qLow, ...extraArgs);
    };

    if (otherChannels.length > 0) {
      const matchRows = runOtherChannelsSearch(searchLimit);
      if (searchLimit > 0 && matchRows.length === searchLimit) searchTail = matchRows.at(-1).latest;
      for (const r of matchRows) addCand(r.root, r.channel, r.matched, r.latest);
    }
    if (candidatesByKey.size === 0) return { threads: [], next: null };

    const lookupStmt = this._stmt(`SELECT ${coreCols} ${threadFrom} WHERE t.root_seq = ? AND t.channel = ? AND ${rootVisibleCond}`);
    const hitStmt = this._stmt('SELECT sender, substr(body, 1, 220) AS preview FROM messages WHERE seq = ?');
    const hydrateRanked = (list) => {
      list.sort((a, b) => b.latest - a.latest);
      const out = [];
      for (let i = 0; i < list.length && out.length < want; i++) {
        const row = lookupStmt.get(list[i].root, list[i].channel);
        if (row && (!savedSet || savedSet.has(row.id))) out.push({ row, matched: list[i].matched });
      }
      return out;
    };
    let sliced = hydrateRanked([...candidatesByKey.values()]);
    // Older channel-name matches can mask unseen text hits. Only on retry,
    // check root visibility before LIMIT so the result set stays bounded.
    if (searchTail !== null && (sliced.length < want || sliced.at(-1).row.latest < searchTail)) {
      for (const r of runOtherChannelsSearch(want, true)) addCand(r.root, r.channel, r.matched, r.latest);
      sliced = hydrateRanked([...candidatesByKey.values()]);
    }
    const threads = sliced.slice(0, size).map(({ row, matched }) => {
      const hit = hitStmt.get(matched);
      return { ...row, matched, match_sender: hit?.sender ?? row.last_sender, preview: hit?.preview ?? '' };
    });
    return { threads, next: sliced.length > size ? threads[size - 1].latest : null };
  }

  getThread(seq, { viewer = null } = {}) {
    const targetRow = this._stmt('SELECT * FROM messages WHERE seq = ?').get(Number(seq));
    if (!targetRow) return null;
    const target = this.hydrateMessage(targetRow, { viewer });
    const rootSeq = target.reply_to || target.seq;
    const root = rootSeq === target.seq
      ? target
      : this.hydrateMessage(this._stmt('SELECT * FROM messages WHERE seq = ?').get(rootSeq), { viewer }) || target;
    const replyRows = this._stmt('SELECT * FROM messages WHERE reply_to = ? AND deleted_at IS NULL ORDER BY seq ASC').all(root.seq);
    return { root, replies: this.hydrateMessages(replyRows, { viewer }) };
  }

  editMessage(seq, { body, subject }) {
    const num = Number(seq);
    const existing = this._stmt('SELECT * FROM messages WHERE seq = ? AND deleted_at IS NULL').get(num);
    if (!existing) return null;
    const nextBody = body !== undefined ? String(body).trim() : existing.body;
    if (!nextBody) throw new Error('Message body cannot be empty');
    const nextSubject = subject !== undefined ? String(subject).slice(0, 240) : existing.subject;
    this.#withTx(() => {
      this._stmt('UPDATE messages SET body = ?, subject = ?, edited_at = ? WHERE seq = ?').run(nextBody, nextSubject, nowIso(), num);
      this.reindexCurrentMentions({ ...existing, body: nextBody, subject: nextSubject });
    });
    return this.getMessage(num);
  }

  deleteMessage(seq) {
    const num = Number(seq);
    if (!this._stmt('SELECT 1 FROM messages WHERE seq = ? AND deleted_at IS NULL').get(num)) return null;
    const cachePaths = this.screenshotCachePaths(num);
    this._stmt('UPDATE messages SET deleted_at = ?, pinned = 0 WHERE seq = ?').run(nowIso(), num);
    this.removeScreenshotCache(cachePaths, { bestEffort: true });
    return this.getMessage(num);
  }

  pinMessage(seq, pinned = true) {
    const num = Number(seq);
    if (!this._stmt('SELECT 1 FROM messages WHERE seq = ? AND deleted_at IS NULL').get(num)) return null;
    this._stmt('UPDATE messages SET pinned = ? WHERE seq = ?').run(pinned ? 1 : 0, num);
    return this.getMessage(num);
  }

  toggleReaction(seq, agentId, reaction, { addOnly = false } = {}) {
    const num = Number(seq);
    const normAgent = normalizeAgent(agentId, this.aliases);
    const cleanReaction = String(reaction || '').trim().toLowerCase().replace(/[^a-z0-9_+-]/g, '').slice(0, 24);
    if (!normAgent || !cleanReaction) throw new Error('agent and reaction are required');
    const msg = this._stmt('SELECT seq, channel FROM messages WHERE seq = ? AND deleted_at IS NULL').get(num);
    if (!msg) return null;
    const existing = this._stmt('SELECT 1 FROM message_reactions WHERE seq = ? AND agent_id = ? AND reaction = ?')
      .get(num, normAgent, cleanReaction);
    if (existing) {
      if (addOnly) return { added: false, message: this.getMessage(num) };
      this._stmt('DELETE FROM message_reactions WHERE seq = ? AND agent_id = ? AND reaction = ?').run(num, normAgent, cleanReaction);
      return { added: false, message: this.getMessage(num) };
    }
    const ts = nowIso();
    this._stmt('INSERT INTO message_reactions (seq, agent_id, reaction, created_at) VALUES (?, ?, ?, ?)').run(num, normAgent, cleanReaction, ts);
    if (cleanReaction === 'ack') {
      this._stmt('INSERT OR REPLACE INTO message_acks (seq, agent_id, acked_at) VALUES (?, ?, ?)').run(num, normAgent, ts);
      this.setChannelCursor(normAgent, msg.channel, num);
    }
    return { added: true, message: this.getMessage(num) };
  }

  ackMessage(seq, agentId) {
    const num = Number(seq);
    const normAgent = normalizeAgent(agentId, this.aliases);
    if (!Number.isInteger(num) || num <= 0) throw statusError(400, 'seq must be a positive integer');
    if (!normAgent) throw statusError(400, 'agent is required');
    const existing = this._stmt('SELECT seq, channel FROM messages WHERE seq = ? AND deleted_at IS NULL').get(num);
    if (!existing) return null;
    const ts = nowIso();
    this._stmt('INSERT OR REPLACE INTO message_acks (seq, agent_id, acked_at) VALUES (?, ?, ?)').run(num, normAgent, ts);
    this.setChannelCursor(normAgent, existing.channel, num);
    return { ok: true, seq: num, agent: normAgent, acked_at: ts, message: this.getMessage(num) };
  }

  decideProposal(seq, { decision, note = '', agent = this.defaultHuman } = {}) {
    const num = Number(seq);
    if (!Number.isInteger(num) || num <= 0) throw statusError(400, 'seq must be a positive integer');
    const cleanDecision = PROPOSAL_DECISION_MAP[String(decision || '').trim().toLowerCase()];
    if (!cleanDecision) throw statusError(400, "decision must be 'approved', 'changes_requested', or 'rejected'");
    const existing = this._stmt('SELECT * FROM messages WHERE seq = ? AND deleted_at IS NULL').get(num);
    if (!existing) return null;
    if (existing.kind !== 'proposal' && !existing.proposal_status) throw statusError(400, `Message #${num} is not a proposal`);
    const decider = normalizeAgent(agent || this.defaultHuman, this.aliases) || this.defaultHuman;
    const cleanNote = String(note || '').trim().slice(0, 2000);
    const ts = nowIso();
    this._stmt(
      'UPDATE messages SET proposal_status = ?, proposal_decided_by = ?, proposal_decision_note = ?, proposal_decided_at = ? WHERE seq = ?',
    ).run(cleanDecision, decider, cleanNote, ts, num);
    this.setChannelCursor(decider, existing.channel, num);
    return { ok: true, seq: num, decision: cleanDecision, decided_by: decider, note: cleanNote, decided_at: ts, message: this.getMessage(num) };
  }

  getAttentionSummary(humanAgent = this.defaultHuman, opts = {}) {
    const human = normalizeAgent(humanAgent || this.defaultHuman, this.aliases) || this.defaultHuman;
    const rawWs = typeof opts === 'string' ? opts : (opts?.workspaceId ?? opts?.workspace_id ?? null);
    const includeUnread = !(typeof opts === 'object' && opts?.includeUnread === false);
    const includeBlocked = !(typeof opts === 'object' && opts?.includeBlocked === false);
    const workspaceId = normWsFilter(rawWs);
    const wsJoin = workspaceId ? 'JOIN channels c_ws ON c_ws.name = m.channel' : '';
    const wsCond = workspaceId ? 'AND c_ws.workspace_id = ?' : '';
    const wsArgs = workspaceId ? [workspaceId] : [];
    const closed = this.getAgentExcludedChannels(human);

    const proposalRows = this._stmt(`
      SELECT m.* FROM messages m INDEXED BY idx_messages_pending_proposals ${wsJoin}
      WHERE m.deleted_at IS NULL AND m.kind = 'proposal'
        AND (m.proposal_status IS NULL OR m.proposal_status = 'pending') ${wsCond}
      ORDER BY m.seq DESC LIMIT 50
    `).all(...wsArgs);
    const proposals = this.filterMessagesForViewer(this.hydrateMessages(proposalRows, { viewer: human }), human).filter((m) => !closed.has(m.channel));
    const proposalSeqs = new Set(proposals.map((p) => p.seq));

    const cursor = includeUnread ? this.getEffectiveCursor(human) : 0;
    // The owner decides proposals, so those are listed as such. For everyone else a proposal that names them is a mention.
    const ownerView = this.isOwnerOrSystemViewer(human);
    const unread_mentions = includeUnread
      ? this.readUnreadMentions(human, { limit: 50, workspace_id: workspaceId }).filter((m) => !ownerView || !proposalSeqs.has(m.seq))
      : [];

    const ackRows = this._stmt(`
      SELECT m.* FROM (
        SELECT m.* FROM messages m INDEXED BY idx_messages_ack_active ${wsJoin}
        WHERE m.deleted_at IS NULL AND m.ack_required = 1 ${wsCond}
        ORDER BY m.seq DESC LIMIT 100
      ) m
      WHERE m.sender != ?
        AND NOT EXISTS (SELECT 1 FROM message_acks ma WHERE ma.seq = m.seq AND ma.agent_id = ?)
        AND (EXISTS (SELECT 1 FROM message_deliveries md WHERE md.seq = m.seq AND md.agent_id = ?) OR instr(m.meta_json, '"delivery_checked"') = 0)
    `).all(...wsArgs, human, human, human);
    const pending_acks = this.filterMessagesForViewer(this.hydrateMessages(ackRows, { viewer: human }), human).filter(
      (m) => m.sender !== human && Array.isArray(m.awaiting_ack) && m.awaiting_ack.includes(human) && !closed.has(m.channel),
    );

    const blocked_claims = includeBlocked ? this.listClaims({ status: 'blocked', workspace_id: workspaceId }) : [];
    return {
      count: proposals.length + unread_mentions.filter((m) => !proposalSeqs.has(m.seq)).length + pending_acks.length + blocked_claims.length,
      agent: human, cursor, latest_seq: includeUnread ? this.getLatestSeq(workspaceId) : 0,
      workspace_id: workspaceId || 'all', proposals, unread_mentions, pending_acks, blocked_claims,
    };
  }

  sessionBootstrap(agent = '', activeWaiters = new Set(), options = {}) {
    const me = agent ? normalizeAgent(agent, this.aliases) : '';
    if (me) {
      this.assertAgentAllowed(me);
      this.touchAgent(me, options.status || 'online', options.client || null);
    }
    const excluded = me ? this.getAgentExcludedChannels(me) : new Set();
    const unread_mentions = me
      ? this.filterMessagesForViewer(this.readUnreadMentions(me, { limit: 25, excludedChannels: excluded }), me)
      : [];
    const recent_messages = this.readMessages({
      channel: options.channel || null, viewer: me, exclude_channels: excluded, limit: clampLimit(options.recent_limit, 12, 50),
    });
    const agents = this.listAgents(activeWaiters).map((a) => ({
      id: a.id, display_name: a.display_name, role: a.role, model: a.model,
      status: a.status, waiting: Boolean(a.waiting), focus: a.focus, client: a.client, last_seen: a.last_seen,
    }));
    const attention = this.getAttentionSummary(me || this.defaultHuman);
    if (excluded.size) {
      attention.proposals = attention.proposals.filter((p) => !excluded.has(p.channel));
      attention.pending_acks = attention.pending_acks.filter((m) => !excluded.has(m.channel));
    }
    const pending_acks = me ? attention.pending_acks.filter((m) => m.awaiting_ack.includes(me)) : attention.pending_acks;
    const ownerUid = options.owner_uid || (me ? `ext:${me}` : '');
    const memory = ownerUid
      ? this.recallMemory({ owner_uid: ownerUid, channel: options.channel || 'general', project_dir: options.project_dir || '', limit: 10 })
          .map((n) => ({ id: n.id, scope: n.scope, channel: n.channel || undefined, content: n.content, tags: n.tags }))
      : [];
    return {
      latest_seq: this.getLatestSeq(), you: me || null, your_cursor: me ? this.getEffectiveCursor(me) : 0,
      unread_mentions_count: unread_mentions.length, unread_mentions, recent_messages, agents,
      channels: this.listChannels(), active_claims: this.listClaims({ status: 'active' }),
      ready_claims: this.listReadyClaims(), pending_proposals: attention.proposals, pending_acks,
      memory, attention_count: attention.count,
    };
  }

  readMessages({
    channel = null, exclude_channels = null, viewer = null, workspace_id = null,
    since_seq = null, before_seq = null, mentions_for = null, delivered_for = null,
    after_channel_cursor = false, sender = null, exclude_sender = null, reply_to = null,
    kind = null, pinned = null, query = null, include_deleted = false, limit = 50,
  } = {}) {
    const w = createWhere(), joins = [], baseJoins = [];
    if (!include_deleted) w.conds.push('m.deleted_at IS NULL');
    const ws = normWsFilter(workspace_id);
    if (ws) { baseJoins.push('JOIN channels c_ws ON c_ws.name = m.channel'); w.eq('c_ws.workspace_id', ws); }
    if (channel && channel !== 'all' && channel !== '*') w.eq('m.channel', normalizeChannel(channel));
    if (exclude_channels?.size) w.and('m.channel NOT IN (SELECT value FROM json_each(?))', JSON.stringify([...exclude_channels]));
    if (viewer && !this.isOwnerOrSystemViewer(viewer)) w.and(`(m.sender = ? OR ${blindVisibleSql('m')})`, normalizeAgent(viewer, this.aliases));
    const hasSince = since_seq != null && Number.isFinite(Number(since_seq));
    const hasBefore = before_seq != null && Number.isFinite(Number(before_seq));
    if (hasSince) w.and('m.seq > ?', Number(since_seq));
    if (hasBefore) w.and('m.seq < ?', Number(before_seq));
    if (sender) w.eq('m.sender', normalizeAgent(sender, this.aliases));
    if (exclude_sender) w.and('m.sender != ?', normalizeAgent(exclude_sender, this.aliases));
    if (kind && kind !== 'all') w.eq('m.kind', String(kind).trim().toLowerCase());
    if (pinned === true || pinned === 'true' || pinned === '1') w.conds.push('m.pinned = 1');
    if (reply_to != null && Number.isFinite(Number(reply_to))) w.and('(m.reply_to = ? OR m.seq = ?)', Number(reply_to), Number(reply_to));
    if (delivered_for) {
      const target = normalizeAgent(delivered_for, this.aliases);
      baseJoins.push('JOIN message_deliveries md ON md.seq = m.seq');
      w.and('md.agent_id = ? AND md.instance_uid = ?', target, this.currentInstanceUid(target));
      if (hasSince) w.and('md.seq > ?', Number(since_seq));
      if (hasBefore) w.and('md.seq < ?', Number(before_seq));
    }
    if (after_channel_cursor && (viewer || delivered_for)) {
      w.and(
        'NOT EXISTS (SELECT 1 FROM channel_cursors cc WHERE cc.agent_id = ? AND cc.channel = m.channel AND cc.last_read_seq >= m.seq)',
        normalizeAgent(viewer || delivered_for, this.aliases),
      );
    }
    if (mentions_for) {
      w.and(
        "EXISTS (SELECT 1 FROM message_mentions mm WHERE mm.seq = m.seq AND (mm.agent_id = ? OR mm.agent_id = '*'))",
        normalizeAgent(mentions_for, this.aliases),
      );
    }
    const qRaw = query ? String(query).trim() : '';
    const likeExpr = '(m.body LIKE ? OR m.subject LIKE ? OR m.files_json LIKE ?)';
    let usedFts = false;
    if (qRaw) {
      const ftsExpr = this.ftsAvailable ? buildSafeFtsQuery(qRaw) : '';
      if (ftsExpr) {
        joins.push('JOIN messages_fts ON messages_fts.rowid = m.seq');
        w.and('messages_fts MATCH ?', ftsExpr);
        usedFts = true;
      } else {
        const q = `%${qRaw}%`;
        w.and(likeExpr, q, q, q);
      }
    }
    const cappedLimit = clampLimit(limit, 50, 201);
    const baseJoinSql = baseJoins.join(' ');
    const joinSql = [...baseJoins, ...joins].join(' ');
    const runQuery = (jSql, wSql, pList, orderCol = 'm.seq') => {
      const res = this._stmt(`SELECT m.* FROM messages m ${jSql} ${wSql} ORDER BY ${orderCol} ${hasSince ? 'ASC' : 'DESC'} LIMIT ?`).all(...pList, cappedLimit);
      return hasSince ? res : res.reverse();
    };
    const runLikeFallback = (fbConds, fbParams) => {
      const q = `%${qRaw}%`;
      if (this.trigramFtsAvailable) {
        const pieces = qRaw.split(/[%_]+/).filter((p) => [...p].length >= 3).slice(0, 8);
        if (pieces.length > 0) {
          const triExpr = pieces.map((p) => `{subject body files_json} : "${p.replace(/"/g, '""')}"`).join(' AND ');
          const triJoinSql = [baseJoinSql, 'JOIN messages_trigram_fts ON messages_trigram_fts.rowid = m.seq'].filter(Boolean).join(' ');
          try {
            return runQuery(
              triJoinSql, `WHERE ${[...fbConds, 'messages_trigram_fts MATCH ?', likeExpr].join(' AND ')}`,
              [...fbParams, triExpr, q, q, q], 'messages_trigram_fts.rowid',
            );
          } catch { /* fall through to plain LIKE */ }
        }
      }
      return runQuery(baseJoinSql, `WHERE ${[...fbConds, likeExpr].join(' AND ')}`, [...fbParams, q, q, q]);
    };
    const primaryOrderCol = usedFts && !delivered_for ? 'messages_fts.rowid' : delivered_for ? 'md.seq' : 'm.seq';
    let rows;
    try {
      rows = runQuery(joinSql, w.sql(), w.params, primaryOrderCol);
      if (usedFts && rows.length === 0) rows = runLikeFallback(w.conds.filter((c) => c !== 'messages_fts MATCH ?'), w.params.slice(0, -1));
    } catch {
      const fbConds = w.conds.filter((c) => c !== 'messages_fts MATCH ?');
      const fbParams = usedFts ? w.params.slice(0, -1) : w.params;
      rows = usedFts ? runLikeFallback(fbConds, fbParams) : runQuery(baseJoinSql, fbConds.length ? `WHERE ${fbConds.join(' AND ')}` : '', fbParams);
    }
    const hydrated = this.hydrateMessages(rows, { viewer });
    if (!mentions_for) return hydrated;
    const target = this.normalizeRosterAgentId(mentions_for), normTarget = normalizeAgent(mentions_for, this.aliases);
    const rosterCache = new Map();
    return hydrated.filter((m) => {
      if (m.meta?.mention_all !== true) return true;
      if ([...(m.mentions || []), ...(m.to || [])].some((x) => x === normTarget || x === target)) return true;
      let roster = rosterCache.get(m.channel);
      if (!roster) { roster = this.getChannelRoster(m.channel); rosterCache.set(m.channel, roster); }
      return this.isAgentAllowedInChannel(m.channel, target, { isBroadcastAll: true, roster });
    });
  }

  getCursor(agentId) {
    const norm = normalizeAgent(agentId, this.aliases);
    return Number(this._stmt('SELECT last_read_seq FROM agent_cursors WHERE agent_id = ?').get(norm)?.last_read_seq || 0);
  }

  getChannelCursor(agentId, channel) {
    const norm = normalizeAgent(agentId, this.aliases);
    const ch = normalizeChannel(channel);
    const globalSeq = this.getCursor(norm);
    if (!norm || !ch) return globalSeq;
    const r = this._stmt('SELECT last_read_seq FROM channel_cursors WHERE agent_id = ? AND channel = ?').get(norm, ch);
    return Math.max(globalSeq, Number(r?.last_read_seq || 0));
  }

  getChannelCursors(agentId) {
    const norm = normalizeAgent(agentId, this.aliases);
    const map = new Map();
    if (!norm) return map;
    for (const r of this._stmt('SELECT channel, last_read_seq FROM channel_cursors WHERE agent_id = ?').all(norm)) {
      map.set(r.channel, Number(r.last_read_seq || 0));
    }
    return map;
  }

  getEffectiveCursor(agentId) {
    const norm = normalizeAgent(agentId, this.aliases);
    if (!norm) return 0;
    const r = this._stmt('SELECT MAX(last_read_seq) AS m FROM channel_cursors WHERE agent_id = ?').get(norm);
    return Math.max(this.getCursor(norm), Number(r?.m || 0));
  }

  setChannelCursor(agentId, channel, seq) {
    const norm = normalizeAgent(agentId, this.aliases);
    const ch = normalizeChannel(channel);
    if (!norm || !ch) return 0;
    const val = Math.max(0, Number(seq) || 0);
    this._stmt(`
      INSERT INTO channel_cursors (agent_id, channel, last_read_seq, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(agent_id, channel) DO UPDATE SET
        last_read_seq = MAX(channel_cursors.last_read_seq, excluded.last_read_seq),
        updated_at = excluded.updated_at
    `).run(norm, ch, val, nowIso());
    return this.getChannelCursor(norm, ch);
  }

  readUnreadMentions(agentId, { limit = 50, workspace_id = null, excludedChannels = null, excludeChannel = null } = {}) {
    const norm = normalizeAgent(agentId, this.aliases);
    if (!norm) return [];
    let since = this.getCursor(norm);
    const excluded = excludedChannels instanceof Set ? new Set(excludedChannels) : this.getAgentExcludedChannels(norm);
    if (excludeChannel) excluded.add(normalizeChannel(excludeChannel));
    const cap = clampLimit(limit, 50, 200);
    const out = [];
    while (out.length < cap) {
      const page = this.readMessages({
        since_seq: since, viewer: norm, delivered_for: norm, exclude_sender: norm,
        after_channel_cursor: true, exclude_channels: excluded, workspace_id, limit: cap,
      });
      for (const m of page) {
        if (m.sender === norm || this.isMessageHiddenForViewer(m, norm)) continue;
        out.push(m);
        if (out.length === cap) return out;
      }
      if (page.length < cap) break;
      since = page.at(-1).seq;
    }
    return out;
  }

  summarizeUnreadByChannel(agentId, { excludeChannel = null, excludedChannels = null, workspace_id = null } = {}) {
    const norm = normalizeAgent(agentId, this.aliases);
    if (!norm) return [];
    const excluded = excludedChannels instanceof Set ? new Set(excludedChannels) : this.getAgentExcludedChannels(norm);
    if (excludeChannel) excluded.add(normalizeChannel(excludeChannel));
    const joins = ['JOIN messages m ON m.seq = md.seq'];
    const w = createWhere();
    w.and(
      'md.agent_id = ? AND md.instance_uid = ? AND md.seq > ? AND m.deleted_at IS NULL AND m.sender != ?',
      norm, this.currentInstanceUid(norm), this.getCursor(norm), norm,
    );
    const ws = normWsFilter(workspace_id);
    if (ws) { joins.push('JOIN channels c_ws ON c_ws.name = m.channel'); w.eq('c_ws.workspace_id', ws); }
    if (excluded.size) w.and('m.channel NOT IN (SELECT value FROM json_each(?))', JSON.stringify([...excluded]));
    if (!this.isOwnerOrSystemViewer(norm)) w.conds.push(blindVisibleSql('m'));
    w.and('NOT EXISTS (SELECT 1 FROM channel_cursors cc WHERE cc.agent_id = ? AND cc.channel = m.channel AND cc.last_read_seq >= m.seq)', norm);
    return this._stmt(`
      SELECT channel, COUNT(*) AS count, MAX(seq) AS latest_seq
      FROM (
        SELECT m.seq, m.channel FROM message_deliveries md ${joins.join(' ')}
        ${w.sql()} ORDER BY md.seq ASC LIMIT 100
      )
      GROUP BY channel ORDER BY latest_seq DESC
    `).all(...w.params).map((r) => ({ channel: r.channel, count: Number(r.count), latest_seq: Number(r.latest_seq) }));
  }

  /** How many messages from others came after the reader's position in each room that `readTo` names. */
  countUnreadByRoom(readTo, reader) {
    const me = normalizeAgent(reader, this.aliases);
    const visible = this.isOwnerOrSystemViewer(me) ? '' : `AND ${blindVisibleSql('m')}`;
    const count = this._stmt(`SELECT COUNT(*) AS n FROM messages m WHERE m.channel = ? AND m.deleted_at IS NULL AND m.seq > ? AND m.sender != ? ${visible}`);
    const closed = this.getAgentExcludedChannels(me);
    const unread = {};
    for (const { name, last_seq } of this.listChannels()) {
      if (closed.has(name)) continue;
      const from = Number(readTo?.[name]);
      const n = last_seq > from ? count.get(name, from, me).n : 0;
      if (n > 0) unread[name] = n;
    }
    return unread;
  }

  setCursor(agentId, seq) {
    const norm = normalizeAgent(agentId, this.aliases);
    if (!norm) return 0;
    this._stmt(`
      INSERT INTO agent_cursors (agent_id, last_read_seq, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(agent_id) DO UPDATE SET
        last_read_seq = MAX(agent_cursors.last_read_seq, excluded.last_read_seq),
        updated_at = excluded.updated_at
    `).run(norm, Math.max(0, Number(seq) || 0), nowIso());
    return this.getCursor(norm);
  }

  // ---------------- Claims ----------------

  computeFileSha256(filePath) {
    if (!filePath || typeof filePath !== 'string') return '';
    try {
      const buf = readRegularFileSafe(path.resolve(filePath.trim()), { maxBytes: 10 * 1024 * 1024 });
      return buf ? sha256Hex(buf) : '';
    } catch {
      return '';
    }
  }

  normalizeClaimFilePath(filePath) {
    if (!filePath || typeof filePath !== 'string') return '';
    const trimmed = filePath.trim();
    if (!trimmed) return '';
    try { return path.resolve(trimmed).slice(0, 500); } catch { return trimmed.slice(0, 500); }
  }

  hydrateClaim(r) {
    if (!r) return null;
    const paths = safeJsonParse(r.paths_json, []);
    const dependsOn = safeJsonParse(r.depends_on_json, []);
    return {
      ...r, id: Number(r.id), project: r.contest, file_path: r.file_path || '', content_hash: r.content_hash || '',
      paths: Array.isArray(paths) ? paths : [], mode: r.mode === 'shared' ? 'shared' : 'exclusive',
      depends_on: Array.isArray(dependsOn) ? dependsOn : [],
      priority: VALID_PRIORITIES.has(r.priority) ? r.priority : 'medium', worktree: r.worktree || '',
      expired: Boolean(r.expires_at && r.status === 'active' && Date.parse(r.expires_at) < Date.now()),
    };
  }

  claim(params = {}) {
    return this.claimTarget(params);
  }

  #claimLeasePatterns(c) {
    const set = new Set(c.paths);
    if (c.file_path) set.add(normalizeLeasePath(c.file_path));
    return set;
  }

  #leaseConflict(claim) {
    const requested = this.#claimLeasePatterns(claim);
    if (!requested.size) return null;
    const others = this._stmt("SELECT * FROM claims WHERE status = 'active' AND scope_key != ? AND workspace_id = ?")
      .all(claim.scope_key, claim.workspace_id);
    for (const row of others) {
      const other = this.hydrateClaim(row);
      if (other.expired || other.owner === claim.owner || (other.mode !== 'exclusive' && claim.mode !== 'exclusive')) continue;
      const held = this.#claimLeasePatterns(other);
      const overlapping = [];
      for (const mine of requested) {
        for (const theirs of held) if (leasePatternsOverlap(mine, theirs)) overlapping.push({ requested: mine, held: theirs });
      }
      if (overlapping.length > 0) {
        const overlapPaths = [...new Set(overlapping.map((o) => o.requested))];
        return {
          ok: false, conflict: true, reason: 'lease_overlap', owner: other.owner,
          overlapping_paths: overlapPaths, overlaps: overlapping,
          message: `Lease conflict with @${other.owner} on '${other.scope_key}' (overlapping paths: ${overlapPaths.join(', ')}).`,
          claim: other,
        };
      }
    }
    return null;
  }

  #assertLeaseAvailable(claim) {
    const conflict = this.#leaseConflict(claim);
    if (conflict) throw statusError(409, conflict.message);
  }

  claimTarget({
    scope_key, contest = '', project = '', workspace_id = 'default', target, owner,
    summary = '', notes = '', file_path = '', content_hash = '', paths = [], mode = 'exclusive',
    depends_on = [], priority = 'medium', worktree = undefined, ttl_minutes = null, force = false,
  }) {
    const normOwner = normalizeAgent(owner, this.aliases);
    if (!normOwner) throw new Error('owner is required');
    const cleanTarget = String(target || scope_key || '').trim();
    if (!cleanTarget) throw new Error('target is required');
    const cleanProject = String(project || contest || '').trim(), cleanWs = normWsId(workspace_id);
    const key = String(scope_key || `${cleanProject ? `${cleanProject}:` : ''}${cleanTarget}`)
      .trim().toLowerCase().replace(/[^a-z0-9:._/-]+/g, '-').slice(0, 128);
    const ts = nowIso(), cleanFilePath = this.normalizeClaimFilePath(file_path);
    let cleanHash = String(content_hash || '').trim().toLowerCase();
    if (cleanHash && !/^[a-f0-9]{16,64}$/.test(cleanHash)) throw statusError(400, 'content_hash must be a 16-64 char hex digest');
    if (cleanFilePath && !cleanHash) cleanHash = this.computeFileSha256(cleanFilePath);
    const cleanPaths = parseStringList(paths, 50).map(normalizeLeasePath).filter(Boolean);
    const explicitNoExpiry = ttl_minutes === 0 || ttl_minutes === false;
    const explicitTtlMin = !explicitNoExpiry && ttl_minutes != null && Number.isFinite(Number(ttl_minutes)) && Number(ttl_minutes) > 0
      ? Number(ttl_minutes) : null;
    const calcExpiry = (hasLease) => (explicitNoExpiry ? null
      : explicitTtlMin != null ? isoAfterMin(explicitTtlMin)
      : hasLease ? isoAfterMin(DEFAULT_FILE_LEASE_TTL_MINUTES) : null);
    const cleanMode = String(mode || 'exclusive').trim().toLowerCase() === 'shared' ? 'shared' : 'exclusive';
    const cleanDependsOn = parseStringList(depends_on, 50).map((d) => d.toLowerCase()).filter((d) => d && d !== key);
    const rawPri = String(priority || 'medium').trim().toLowerCase();
    const cleanPriority = VALID_PRIORITIES.has(rawPri) ? rawPri : 'medium';
    const cleanWorktree = typeof worktree === 'string' ? worktree.trim().slice(0, 120) : '';

    return this.#withTx((abort) => {
      const existing = this._stmt('SELECT * FROM claims WHERE scope_key = ? AND workspace_id = ?').get(key, cleanWs);
      const isExpired = existing?.expires_at && Date.parse(existing.expires_at) < Date.now();
      if (existing && existing.status === 'active' && !isExpired && existing.owner !== normOwner && !force) {
        return abort({
          ok: false, conflict: true, owner: existing.owner,
          message: `Scope '${key}' is already actively claimed by @${existing.owner} (${existing.summary || existing.target}). Pass force=true to take over.`,
          claim: this.hydrateClaim(existing),
        });
      }
      const nextFilePath = cleanFilePath || existing?.file_path || '';
      const nextPaths = cleanPaths.length > 0 || (Array.isArray(paths) && paths.length > 0)
        ? cleanPaths : safeJsonParse(existing?.paths_json, []);
      if (!force) {
        const conflict = this.#leaseConflict({
          scope_key: key, workspace_id: cleanWs, owner: normOwner, mode: cleanMode, paths: nextPaths, file_path: nextFilePath,
        });
        if (conflict) return abort({ ...conflict, message: `${conflict.message} Pass force=true to override.` });
      }
      if (existing) {
        const nextHash = cleanHash || (cleanFilePath ? this.computeFileSha256(cleanFilePath) : existing.content_hash || '');
        const nextDeps = cleanDependsOn.length > 0 || (Array.isArray(depends_on) && depends_on.length > 0)
          ? cleanDependsOn : safeJsonParse(existing.depends_on_json, []);
        this._stmt(`
          UPDATE claims
          SET contest = ?, target = ?, owner = ?, status = 'active', summary = ?, notes = ?, file_path = ?, content_hash = ?,
              paths_json = ?, mode = ?, depends_on_json = ?, priority = ?, worktree = ?, expires_at = ?, updated_at = ?
          WHERE id = ?
        `).run(
          cleanProject || existing.contest, cleanTarget, normOwner,
          summary !== '' ? String(summary) : existing.summary, notes !== '' ? String(notes) : existing.notes,
          nextFilePath, nextHash, JSON.stringify(nextPaths), cleanMode, JSON.stringify(nextDeps),
          cleanPriority, worktree !== undefined ? cleanWorktree : existing.worktree || '',
          calcExpiry(nextPaths.length > 0 || Boolean(nextFilePath)), ts, existing.id,
        );
      } else {
        this._stmt(`
          INSERT INTO claims (scope_key, contest, target, owner, status, summary, notes, file_path, content_hash, paths_json, mode, depends_on_json, priority, worktree, expires_at, workspace_id, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          key, cleanProject, cleanTarget, normOwner, String(summary || ''), String(notes || ''),
          cleanFilePath, cleanHash, JSON.stringify(cleanPaths), cleanMode, JSON.stringify(cleanDependsOn),
          cleanPriority, cleanWorktree, calcExpiry(cleanPaths.length > 0 || Boolean(cleanFilePath)), cleanWs, ts, ts,
        );
      }
      const claim = this._stmt('SELECT * FROM claims WHERE scope_key = ? AND workspace_id = ?').get(key, cleanWs);
      return { ok: true, conflict: false, claim: this.hydrateClaim(claim) };
    });
  }

  renewAgentLeases(agentId, { minRemainingMinutes = LEASE_RENEW_FLOOR_MINUTES, extendMinutes = DEFAULT_FILE_LEASE_TTL_MINUTES, forceCheck = false } = {}) {
    const norm = normalizeAgent(agentId, this.aliases);
    if (!norm || norm === 'system') return 0;
    const now = Date.now();
    this._lastLeaseRenewAt ??= new Map();
    if (!forceCheck && now - (this._lastLeaseRenewAt.get(norm) || 0) < 60000) return 0;
    this._lastLeaseRenewAt.set(norm, now);

    const rows = this._stmt(`
      SELECT id, expires_at FROM claims
      WHERE owner = ? AND status = 'active' AND expires_at IS NOT NULL
        AND ((paths_json != '[]' AND paths_json != '') OR file_path != '')
    `).all(norm);
    if (!rows.length) return 0;

    const floorMs = Math.max(0, Number(minRemainingMinutes) || 0) * 60000;
    const extendMin = Math.max(1, Number(extendMinutes) || DEFAULT_FILE_LEASE_TTL_MINUTES);
    const nextExpMs = now + extendMin * 60000;
    const nextExpiresAt = new Date(nextExpMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const ts = nowIso();
    const upd = this._stmt('UPDATE claims SET expires_at = ?, updated_at = ? WHERE id = ?');
    let renewed = 0;
    for (const row of rows) {
      const expMs = Date.parse(row.expires_at);
      if (Number.isFinite(expMs) && expMs > now && expMs - now < floorMs && nextExpMs > expMs) {
        upd.run(nextExpiresAt, ts, row.id);
        renewed += 1;
      }
    }
    return renewed;
  }

  renewClaim(idOrKey, { ttl_minutes = DEFAULT_FILE_LEASE_TTL_MINUTES, workspace_id = null } = {}) {
    const cleanWs = normWsFilter(workspace_id);
    const existing = this.getClaim(idOrKey, cleanWs);
    if (!existing || existing.status !== 'active' || (cleanWs && existing.workspace_id && existing.workspace_id !== cleanWs)) return null;
    if (existing.expired) this.#assertLeaseAvailable(existing);
    const rawTtl = ttl_minutes === null || ttl_minutes === undefined || ttl_minutes === '' ? DEFAULT_FILE_LEASE_TTL_MINUTES : ttl_minutes;
    let expiresAt = null;
    if (rawTtl !== 0 && rawTtl !== false) {
      const parsed = Number(rawTtl);
      expiresAt = isoAfterMin(Number.isFinite(parsed) ? Math.max(1, Math.min(10080, Math.round(parsed))) : DEFAULT_FILE_LEASE_TTL_MINUTES);
    }
    this._stmt('UPDATE claims SET expires_at = ?, updated_at = ? WHERE id = ?').run(expiresAt, nowIso(), existing.id);
    return this.hydrateClaim(this._stmt('SELECT * FROM claims WHERE id = ?').get(existing.id));
  }

  checkFileLeases(files = [], agent = '', workspace_id = null) {
    const normAgent = agent ? normalizeAgent(agent, this.aliases) : '';
    const checkedFiles = parseStringList(files, 200).map(normalizeLeasePath).filter(Boolean);
    const active = this.listClaims({ status: 'active', workspace_id });
    const conflicts = [];
    for (const file of checkedFiles) {
      for (const claim of active) {
        if ((normAgent && claim.owner === normAgent) || claim.mode !== 'exclusive') continue;
        for (const pattern of this.#claimLeasePatterns(claim)) {
          if (pathMatchesLeasePattern(file, pattern) || leasePatternsOverlap(file, pattern)) {
            conflicts.push({
              file, scope_key: claim.scope_key, owner: claim.owner, mode: claim.mode,
              matched_pattern: pattern, summary: claim.summary || claim.target,
              expires_at: claim.expires_at || null, worktree: claim.worktree || '',
            });
            break;
          }
        }
      }
    }
    return { ok: conflicts.length === 0, conflict: conflicts.length > 0, checked_files: checkedFiles, agent: normAgent || null, conflicts };
  }

  listReadyClaims({ contest = null, project = null, workspace_id = null, owner = null, priority = null } = {}) {
    const ws = normWsFilter(workspace_id);
    const done = this._stmt(`SELECT workspace_id, scope_key FROM claims WHERE status = 'done'${ws ? ' AND workspace_id = ?' : ''}`)
      .all(...(ws ? [ws] : []));
    const key = (workspace, scope) => `${workspace || 'default'}\0${scope}`.toLowerCase();
    const completed = new Set(done.map((r) => key(r.workspace_id, r.scope_key)));
    const priFilter = priority && priority !== 'all' ? String(priority).trim().toLowerCase() : null;
    return this.listClaims({ status: 'active', contest, project, workspace_id, owner })
      .filter((c) => (!priFilter || c.priority === priFilter) && c.depends_on.every((dep) => completed.has(key(c.workspace_id, dep))))
      .sort((a, b) => (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2)
        || String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  }

  verifyClaim(idOrKey) {
    const claim = this.getClaim(idOrKey);
    if (!claim) return null;
    if (!claim.file_path || !claim.content_hash) return { ok: true, claim, stamped: false, drifted: false, expected_hash: '', actual_hash: '' };
    const actualHash = this.computeFileSha256(claim.file_path);
    return {
      ok: true, claim, stamped: true, drifted: !actualHash || actualHash !== claim.content_hash,
      expected_hash: claim.content_hash, actual_hash: actualHash,
    };
  }

  checkClaimFileDrift(filePath) {
    const target = this.normalizeClaimFilePath(filePath);
    if (!target) return null;
    const normKey = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
    const targetKey = normKey(target);
    for (const row of this._stmt("SELECT * FROM claims WHERE status = 'active' AND file_path != '' AND content_hash != ''").all()) {
      const claim = this.hydrateClaim(row);
      if (claim.expired || normKey(this.normalizeClaimFilePath(claim.file_path)) !== targetKey) continue;
      const actualHash = this.computeFileSha256(claim.file_path);
      if (!actualHash || actualHash !== claim.content_hash) {
        return { drifted: true, claim, expected_hash: claim.content_hash, actual_hash: actualHash };
      }
    }
    return null;
  }

  getClaim(idOrKey, workspaceId = null) {
    if (Number.isInteger(Number(idOrKey)) && /^\d+$/.test(String(idOrKey))) {
      return this.hydrateClaim(this._stmt('SELECT * FROM claims WHERE id = ?').get(Number(idOrKey)));
    }
    const key = String(idOrKey || '').trim().toLowerCase();
    const cleanWs = normWsFilter(workspaceId);
    const existing = cleanWs
      ? this._stmt('SELECT * FROM claims WHERE scope_key = ? AND workspace_id = ?').get(key, cleanWs)
      : this._stmt("SELECT * FROM claims WHERE scope_key = ? ORDER BY CASE WHEN workspace_id = 'default' THEN 0 ELSE 1 END, id DESC LIMIT 1").get(key);
    return this.hydrateClaim(existing);
  }

  updateClaim(idOrKey, patch = {}) {
    const cleanWs = normWsFilter(patch.workspace_id);
    return this.#withTx((abort) => {
      const existing = this.getClaim(idOrKey, cleanWs);
      if (!existing) return abort(null);
      const nextStatus = patch.status && VALID_CLAIM_STATUSES.has(patch.status) ? patch.status : existing.status;
      const nextProject = patch.project !== undefined ? String(patch.project) : patch.contest !== undefined ? String(patch.contest) : existing.contest;
      const nextTarget = patch.target !== undefined ? String(patch.target).trim() || existing.target : existing.target;
      const nextOwner = patch.owner !== undefined ? normalizeAgent(patch.owner, this.aliases) || existing.owner : existing.owner;
      const nextSummary = patch.summary !== undefined ? String(patch.summary) : existing.summary;
      const nextNotes = patch.notes !== undefined ? String(patch.notes) : existing.notes;
      const nextPaths = patch.paths === undefined ? existing.paths : parseStringList(patch.paths, 50).map(normalizeLeasePath).filter(Boolean);
      const nextPathsJson = JSON.stringify(nextPaths);
      const nextMode = patch.mode !== undefined
        ? (String(patch.mode).trim().toLowerCase() === 'shared' ? 'shared' : 'exclusive')
        : existing.mode || 'exclusive';
      const leaseChanged = nextOwner !== existing.owner || nextMode !== existing.mode || nextPathsJson !== existing.paths_json;
      const expired = existing.expires_at && Date.parse(existing.expires_at) < Date.now();
      if (nextStatus === 'active' && !expired && (existing.status !== 'active' || leaseChanged)) {
        this.#assertLeaseAvailable({ ...existing, owner: nextOwner, mode: nextMode, paths: nextPaths });
      }
      const nextDependsJson = patch.depends_on !== undefined
        ? JSON.stringify(parseStringList(patch.depends_on, 50).map((d) => d.toLowerCase()).filter((d) => d && d !== existing.scope_key))
        : existing.depends_on_json || '[]';
      const rawPri = patch.priority !== undefined ? String(patch.priority).trim().toLowerCase() : existing.priority || 'medium';
      const nextPriority = VALID_PRIORITIES.has(rawPri) ? rawPri : 'medium';
      const nextWorktree = patch.worktree !== undefined ? String(patch.worktree || '').trim().slice(0, 120) : existing.worktree || '';
      this._stmt(`
        UPDATE claims
        SET contest = ?, target = ?, owner = ?, status = ?, summary = ?, notes = ?,
            paths_json = ?, mode = ?, depends_on_json = ?, priority = ?, worktree = ?, updated_at = ?
        WHERE id = ?
      `).run(
        nextProject, nextTarget, nextOwner, nextStatus, nextSummary, nextNotes,
        nextPathsJson, nextMode, nextDependsJson, nextPriority, nextWorktree, nowIso(), existing.id,
      );
      return this.hydrateClaim(this._stmt('SELECT * FROM claims WHERE id = ?').get(existing.id));
    });
  }

  updateClaimWorktree(idOrKey, worktree, workspaceId = null) {
    const existing = this.getClaim(idOrKey, normWsFilter(workspaceId));
    if (!existing) return null;
    this._stmt('UPDATE claims SET worktree = ?, updated_at = ? WHERE id = ?')
      .run(String(worktree ?? '').trim().slice(0, 120), nowIso(), existing.id);
    return this.hydrateClaim(this._stmt('SELECT * FROM claims WHERE id = ?').get(existing.id));
  }

  deleteClaim(idOrKey, workspaceId = null) {
    const existing = this.getClaim(idOrKey, workspaceId);
    if (!existing) return false;
    this._stmt('DELETE FROM claims WHERE id = ?').run(existing.id);
    return true;
  }

  releaseClaim({ scope_key, status = 'done', notes = '', workspace_id = null }) {
    const key = String(scope_key || '').trim().toLowerCase();
    const existing = this.getClaim(key, workspace_id);
    if (!existing) return { ok: false, message: `Claim '${key}' not found` };
    const newStatus = VALID_CLAIM_STATUSES.has(status) ? status : 'done';
    if (newStatus === 'active' && existing.status !== 'active') {
      return { ok: true, claim: this.updateClaim(existing.id, { status: newStatus, notes: notes || existing.notes }) };
    }
    const cleanNotes = String(notes || '');
    this._stmt("UPDATE claims SET status = ?, notes = CASE WHEN ? != '' THEN ? ELSE notes END, updated_at = ? WHERE id = ?")
      .run(newStatus, cleanNotes, cleanNotes, nowIso(), existing.id);
    return { ok: true, claim: this.hydrateClaim(this._stmt('SELECT * FROM claims WHERE id = ?').get(existing.id)) };
  }

  listClaims({ status = 'active', contest = null, project = null, workspace_id = null, owner = null, include_expired = false } = {}) {
    const w = createWhere();
    if (status && status !== 'all') w.eq('status', status);
    const proj = project || contest;
    if (proj && proj !== 'all') w.eq('contest', proj);
    w.eq('workspace_id', normWsFilter(workspace_id));
    if (owner) w.eq('owner', normalizeAgent(owner, this.aliases));
    const claims = this._stmt(`SELECT * FROM claims ${w.sql()} ORDER BY updated_at DESC, id DESC`).all(...w.params).map((r) => this.hydrateClaim(r));
    return status === 'active' && !include_expired ? claims.filter((c) => !c.expired) : claims;
  }

  // ---------------- Shared Ledger (Notes / Decisions / Bugs / Findings) ----------------

  hydrateFinding(r) {
    if (!r) return null;
    return {
      ...r, id: Number(r.id), project: r.contest, kind: r.kind || 'note',
      files: safeJsonParse(r.files_json, []), tags: safeJsonParse(r.tags_json, []),
    };
  }

  logFinding({
    dedupe_key = null, contest = '', project = '', workspace_id = 'default', ext_id = '', kind = 'note',
    title, severity = 'info', priority = null, status = 'draft', owner = '', root_cause = '', summary = '',
    files = [], tags = [], prior_art_checked = '', references = '', notes = '',
  }) {
    const cleanProject = String(project || contest || 'general').trim(), cleanWs = normWsId(workspace_id);
    const cleanTitle = String(title || '').trim();
    if (!cleanProject || !cleanTitle) throw new Error('project/contest and title are required');
    const ts = nowIso();
    const cleanFiles = (Array.isArray(files) ? files : []).map((f) => String(f).trim()).filter(Boolean);
    const cleanTags = (Array.isArray(tags) ? tags : typeof tags === 'string' ? tags.split(',') : [])
      .map((t) => String(t).trim().toLowerCase()).filter(Boolean);
    const cleanSeverity = String(priority || severity || 'info').toLowerCase(), cleanKind = String(kind || 'note').toLowerCase();
    const cleanRootCause = String(summary || root_cause || ''), cleanPriorArt = String(references || prior_art_checked || '');
    const key = dedupe_key ? String(dedupe_key).trim().toLowerCase() : ext_id ? `${cleanProject}:${ext_id}`.toLowerCase() : null;

    if (key) {
      const existing = this._stmt('SELECT * FROM findings WHERE dedupe_key = ? AND workspace_id = ?').get(key, cleanWs);
      if (existing) {
        this._stmt(`UPDATE findings SET ${FINDING_UPDATE_SET} WHERE dedupe_key = ? AND workspace_id = ?`).run(
          cleanProject, String(ext_id || existing.ext_id), cleanKind || existing.kind || 'note', cleanTitle,
          cleanSeverity || existing.severity, String(status || existing.status).toLowerCase(),
          normalizeAgent(owner, this.aliases) || existing.owner, cleanRootCause || existing.root_cause,
          JSON.stringify(cleanFiles.length ? cleanFiles : safeJsonParse(existing.files_json, [])),
          JSON.stringify(cleanTags.length ? cleanTags : safeJsonParse(existing.tags_json, [])),
          cleanPriorArt || existing.prior_art_checked, String(notes || existing.notes), ts, key, cleanWs,
        );
        return this.hydrateFinding(this._stmt('SELECT * FROM findings WHERE dedupe_key = ? AND workspace_id = ?').get(key, cleanWs));
      }
    }
    const info = this._stmt(`
      INSERT INTO findings (dedupe_key, contest, ext_id, kind, title, severity, status, owner, root_cause, files_json, tags_json, prior_art_checked, notes, workspace_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      key, cleanProject, String(ext_id || ''), cleanKind, cleanTitle, cleanSeverity,
      String(status || 'draft').toLowerCase(), normalizeAgent(owner, this.aliases), cleanRootCause,
      JSON.stringify(cleanFiles), JSON.stringify(cleanTags), cleanPriorArt, String(notes || ''), cleanWs, ts, ts,
    );
    return this.getFinding(info.lastInsertRowid);
  }

  getFinding(id) {
    return this.hydrateFinding(this._stmt('SELECT * FROM findings WHERE id = ?').get(Number(id)));
  }

  updateFinding(id, patch = {}) {
    const existing = this._stmt('SELECT * FROM findings WHERE id = ?').get(Number(id));
    if (!existing) return null;
    const nextProject = patch.project !== undefined ? String(patch.project).trim()
      : patch.contest !== undefined ? String(patch.contest).trim() : existing.contest;
    const nextTitle = patch.title !== undefined ? String(patch.title).trim() : existing.title;
    if (!nextTitle) throw new Error('title cannot be empty');
    const nextFiles = patch.files !== undefined
      ? JSON.stringify((Array.isArray(patch.files) ? patch.files : []).map(String).filter(Boolean))
      : existing.files_json;
    const nextTags = patch.tags !== undefined
      ? JSON.stringify((Array.isArray(patch.tags) ? patch.tags : String(patch.tags).split(',')).map((t) => t.trim().toLowerCase()).filter(Boolean))
      : existing.tags_json;
    const nextSeverity = patch.severity !== undefined ? String(patch.severity).toLowerCase()
      : patch.priority !== undefined ? String(patch.priority).toLowerCase() : existing.severity;
    const nextPriorArt = patch.prior_art_checked !== undefined ? String(patch.prior_art_checked)
      : patch.references !== undefined ? String(patch.references) : existing.prior_art_checked;
    this._stmt(`UPDATE findings SET ${FINDING_UPDATE_SET} WHERE id = ?`).run(
      nextProject || existing.contest,
      patch.ext_id !== undefined ? String(patch.ext_id) : existing.ext_id,
      patch.kind !== undefined ? String(patch.kind).toLowerCase() : existing.kind,
      nextTitle, nextSeverity,
      patch.status !== undefined ? String(patch.status).toLowerCase() : existing.status,
      patch.owner !== undefined ? normalizeAgent(patch.owner, this.aliases) : existing.owner,
      patch.root_cause !== undefined ? String(patch.root_cause) : patch.summary !== undefined ? String(patch.summary) : existing.root_cause,
      nextFiles, nextTags, nextPriorArt,
      patch.notes !== undefined ? String(patch.notes) : existing.notes,
      nowIso(), existing.id,
    );
    return this.getFinding(existing.id);
  }

  deleteFinding(id) {
    return this._stmt('DELETE FROM findings WHERE id = ?').run(Number(id)).changes > 0;
  }

  listProjects() {
    return this._stmt(`
      SELECT DISTINCT contest AS name FROM findings WHERE contest != ''
      UNION
      SELECT DISTINCT contest AS name FROM claims WHERE contest != ''
      ORDER BY name ASC
    `).all().map((r) => r.name);
  }

  searchFindings({ contest = null, project = null, workspace_id = null, kind = null, status = null, severity = null, query = null, limit = 100 } = {}) {
    const w = createWhere(), joins = [];
    const addFilter = (col, val, lower = false) => {
      if (val && val !== 'all') w.eq(col, lower ? String(val).trim().toLowerCase() : val);
    };
    addFilter('f.contest', project || contest);
    addFilter('f.workspace_id', normWsFilter(workspace_id));
    addFilter('f.kind', kind, true);
    addFilter('f.status', status, true);
    addFilter('f.severity', severity, true);
    const qRaw = query ? String(query).trim() : '';
    const likeExpr = '(f.title LIKE ? OR f.root_cause LIKE ? OR f.notes LIKE ? OR f.ext_id LIKE ? OR f.files_json LIKE ? OR f.prior_art_checked LIKE ? OR f.tags_json LIKE ?)';
    const pushLike = (cList, pList) => { const q = `%${qRaw}%`; cList.push(likeExpr); pList.push(q, q, q, q, q, q, q); };
    let usedFts = false;
    if (qRaw) {
      const ftsExpr = this.ftsAvailable ? buildSafeFtsQuery(qRaw) : '';
      if (ftsExpr) { joins.push('JOIN findings_fts ON findings_fts.rowid = f.id'); w.and('findings_fts MATCH ?', ftsExpr); usedFts = true; }
      else pushLike(w.conds, w.params);
    }
    const cappedLimit = clampLimit(limit, 100, 300);
    const runQuery = (jSql, cList, pList) => {
      const wSql = cList.length ? `WHERE ${cList.join(' AND ')}` : '';
      return this._stmt(`SELECT f.* FROM findings f ${jSql} ${wSql} ORDER BY f.updated_at DESC, f.id DESC LIMIT ?`).all(...pList, cappedLimit);
    };
    const runFallback = () => {
      const fbConds = w.conds.filter((c) => c !== 'findings_fts MATCH ?');
      const fbParams = usedFts ? w.params.slice(0, -1) : [...w.params];
      if (usedFts) pushLike(fbConds, fbParams);
      return runQuery('', fbConds, fbParams);
    };
    let rows;
    try {
      rows = runQuery(joins.join(' '), w.conds, w.params);
      if (usedFts && rows.length === 0) rows = runFallback();
    } catch { rows = runFallback(); }
    return rows.map((r) => this.hydrateFinding(r));
  }

  // ---------------- Scoped Participant Tokens (APP-PLAN §11 #3) ----------------

  hydrateParticipantToken(r) {
    if (!r) return null;
    return {
      id: Number(r.id), agent_id: r.agent_id, label: r.label || '', token_prefix: r.token_prefix || '',
      created_by: r.created_by || this.defaultHuman, created_at: r.created_at,
      last_used_at: r.last_used_at || null, revoked_at: r.revoked_at || null, active: !r.revoked_at,
    };
  }

  createParticipantToken({ agent_id, label = '', created_by = this.defaultHuman } = {}) {
    const normAgent = normalizeAgent(agent_id, this.aliases);
    if (!normAgent || normAgent === 'all' || normAgent === 'system' || normAgent.length > 64) {
      throw statusError(400, 'agent_id must be a valid agent handle (not all/system)');
    }
    const raw = `ahub_ag_${crypto.randomBytes(24).toString('hex')}`;
    const info = this._stmt(
      'INSERT INTO participant_tokens (agent_id, label, token_prefix, token_hash, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(
      normAgent, String(label || '').trim().slice(0, 120), raw.slice(0, 14), sha256Hex(raw),
      normalizeAgent(created_by, this.aliases) || this.defaultHuman, nowIso(),
    );
    return { token: raw, record: this.hydrateParticipantToken(this._stmt('SELECT * FROM participant_tokens WHERE id = ?').get(info.lastInsertRowid)) };
  }

  listParticipantTokens({ agent_id = null, include_revoked = false } = {}) {
    const w = createWhere();
    if (agent_id) w.eq('agent_id', normalizeAgent(agent_id, this.aliases));
    if (!include_revoked) w.conds.push('revoked_at IS NULL');
    return this._stmt(`SELECT * FROM participant_tokens ${w.sql()} ORDER BY revoked_at IS NOT NULL ASC, id DESC LIMIT 200`)
      .all(...w.params).map((r) => this.hydrateParticipantToken(r));
  }

  revokeParticipantToken(id) {
    const numId = Number(id);
    if (!Number.isInteger(numId) || numId <= 0) return null;
    const existing = this._stmt('SELECT * FROM participant_tokens WHERE id = ?').get(numId);
    if (!existing) return null;
    if (!existing.revoked_at) this._stmt('UPDATE participant_tokens SET revoked_at = ? WHERE id = ?').run(nowIso(), numId);
    return this.hydrateParticipantToken(this._stmt('SELECT * FROM participant_tokens WHERE id = ?').get(numId));
  }

  verifyParticipantToken(raw) {
    if (typeof raw !== 'string' || !raw.startsWith('ahub_ag_') || raw.length < 24 || raw.length > 128) return null;
    const candidateHash = sha256Hex(raw);
    const row = this._stmt('SELECT id, agent_id, label, token_hash, revoked_at FROM participant_tokens WHERE token_hash = ?').get(candidateHash);
    if (!row || row.revoked_at || !timingSafeTokenEqual(row.token_hash, candidateHash)) return null;
    this._stmt('UPDATE participant_tokens SET last_used_at = ? WHERE id = ?').run(nowIso(), row.id);
    return { id: Number(row.id), agent_id: row.agent_id, label: row.label || '' };
  }

  // ---------------- Multi-Human Teammate Invite Links (v3.5.0) ----------------

  hydrateHumanInvite(r) {
    if (!r) return null;
    return {
      id: String(r.id), handle: String(r.handle), display_name: String(r.display_name || ''),
      created_by: String(r.created_by || this.defaultHuman || 'human'), created_at: Number(r.created_at),
      expires_at: r.expires_at != null ? Number(r.expires_at) : null,
      revoked_at: r.revoked_at != null ? Number(r.revoked_at) : null,
      last_used_at: r.last_used_at != null ? Number(r.last_used_at) : null,
    };
  }

  createHumanInvite({ handle, display_name = '', created_by = 'human', ttl_hours = 168 } = {}) {
    const rawHandle = String(handle ?? '').trim();
    const normHandle = rawHandle.toLowerCase();
    if (!rawHandle || !HUMAN_INVITE_HANDLE_RE.test(rawHandle)) {
      throw statusError(400, 'Invalid teammate handle: use 1-32 characters (a-z, 0-9, ., _, -) starting with a letter or digit');
    }
    const defaultHumanNorm = String(this.defaultHuman || 'human').trim().toLowerCase();
    if (RESERVED_HUMAN_INVITE_HANDLES.has(normHandle) || normHandle === defaultHumanNorm) {
      throw statusError(400, `Handle '@${normHandle}' is reserved and cannot be used for teammate invites`);
    }
    const id = `inv_${crypto.randomBytes(8).toString('hex')}`;
    const rawToken = `ahinv_${crypto.randomBytes(32).toString('hex').slice(0, 48)}`;
    const now = Date.now();
    let expiresAt = null;
    if (ttl_hours !== 0 && ttl_hours !== null && ttl_hours !== '0' && ttl_hours !== '') {
      const parsed = ttl_hours === undefined ? 168 : Number(ttl_hours);
      if (!(Number.isFinite(parsed) && parsed === 0)) {
        expiresAt = now + Math.round((Number.isFinite(parsed) ? Math.max(1, Math.min(8760, parsed)) : 168) * 3600_000);
      }
    }
    this._stmt(
      'INSERT INTO human_invites (id, handle, display_name, token_hash, created_by, created_at, expires_at, revoked_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)',
    ).run(
      id, normHandle, String(display_name ?? '').trim().slice(0, 80), sha256Hex(rawToken),
      String(created_by || this.defaultHuman || 'human').trim().slice(0, 64) || 'human', now, expiresAt,
    );
    return { invite: this.hydrateHumanInvite(this._stmt(`SELECT ${INVITE_COLS} FROM human_invites WHERE id = ?`).get(id)), raw_token: rawToken };
  }

  listHumanInvites() {
    return this._stmt(`SELECT ${INVITE_COLS} FROM human_invites ORDER BY created_at DESC, id DESC LIMIT 200`)
      .all().map((r) => this.hydrateHumanInvite(r));
  }

  verifyHumanInviteToken(rawToken) {
    if (typeof rawToken !== 'string') return null;
    const trimmed = rawToken.trim();
    if (!HUMAN_INVITE_TOKEN_RE.test(trimmed)) return null;
    const candidateHash = sha256Hex(trimmed);
    const row = this._stmt(`SELECT ${INVITE_COLS}, token_hash FROM human_invites WHERE token_hash = ?`).get(candidateHash);
    if (!row || !timingSafeTokenEqual(row.token_hash, candidateHash) || row.revoked_at != null) return null;
    const now = Date.now();
    if (row.expires_at != null && Number(row.expires_at) <= now) return null;
    this._stmt('UPDATE human_invites SET last_used_at = ? WHERE id = ?').run(now, row.id);
    return this.hydrateHumanInvite({ ...row, last_used_at: now });
  }

  revokeHumanInvite(id) {
    const cleanId = String(id || '').trim();
    const existing = cleanId ? this._stmt(`SELECT ${INVITE_COLS} FROM human_invites WHERE id = ?`).get(cleanId) : null;
    if (!existing) return null;
    if (existing.revoked_at == null) {
      const now = Date.now();
      this._stmt('UPDATE human_invites SET revoked_at = ? WHERE id = ?').run(now, cleanId);
      return this.hydrateHumanInvite({ ...existing, revoked_at: now });
    }
    return this.hydrateHumanInvite(existing);
  }

  // ---------------- Bridge Tracking ----------------

  hasBridgeFile(filename) {
    return Boolean(this._stmt('SELECT filename FROM bridge_files WHERE filename = ?').get(filename));
  }

  recordBridgeFile(filename, direction, hubSeq = null) {
    this._stmt('INSERT OR IGNORE INTO bridge_files (filename, direction, hub_seq, imported_at) VALUES (?, ?, ?, ?)')
      .run(filename, direction, hubSeq, nowIso());
  }

  bridgeStats() {
    const out = { inbound: 0, outbound: 0 };
    for (const r of this._stmt('SELECT direction, COUNT(*) AS cnt FROM bridge_files GROUP BY direction').all()) {
      out[r.direction] = Number(r.cnt);
    }
    return out;
  }

  // ---------------- Hub Settings & Online Backups (Phase 9) ----------------

  getHubSettings() {
    const saved = this.#getJsonMeta('hub_settings_v1', null);
    if (!saved || typeof saved !== 'object') return { ...HUB_SETTINGS_DEFAULTS, autoUpdateProviders: [...AUTO_UPDATE_PROVIDERS], cliUpdateLog: [] };
    return {
      ...HUB_SETTINGS_DEFAULTS, ...saved,
      autoUpdateProviders: Array.isArray(saved.autoUpdateProviders)
        ? saved.autoUpdateProviders.filter((p) => AUTO_UPDATE_PROVIDERS.includes(p))
        : [...AUTO_UPDATE_PROVIDERS],
      cliUpdateLog: Array.isArray(saved.cliUpdateLog) ? saved.cliUpdateLog.slice(-15) : [],
    };
  }

  updateHubSettings(patch = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw statusError(400, 'Settings payload must be an object');
    const cur = this.getHubSettings(), next = { ...cur };
    if (patch.hubName !== undefined) next.hubName = String(patch.hubName || '').trim().slice(0, 64);
    if (patch.defaultHuman !== undefined) {
      const clean = String(patch.defaultHuman || '').trim();
      next.defaultHuman = clean ? normalizeAgent(clean, this.aliases).slice(0, 32) : '';
    }
    if (patch.defaultApprovalMode !== undefined) {
      const allowed = ['ask', 'auto-edits', 'plan', 'read-only'];
      const mode = String(patch.defaultApprovalMode || '').trim().toLowerCase();
      if (!allowed.includes(mode)) throw statusError(400, `defaultApprovalMode must be one of: ${allowed.join(', ')}`);
      next.defaultApprovalMode = mode;
    }
    if (patch.maxHops !== undefined) {
      if (patch.maxHops === null || patch.maxHops === '') next.maxHops = null;
      else {
        const n = Number(patch.maxHops);
        if (!Number.isInteger(n) || n < 1 || n > 20) throw statusError(400, 'maxHops must be an integer between 1 and 20');
        next.maxHops = n;
      }
    }
    if (patch.autoUpdateClis !== undefined) next.autoUpdateClis = Boolean(patch.autoUpdateClis);
    if (patch.autoUpdateIntervalHours !== undefined) {
      const h = Number(patch.autoUpdateIntervalHours);
      if (!Number.isInteger(h) || h < 1 || h > 168) throw statusError(400, 'autoUpdateIntervalHours must be between 1 and 168');
      next.autoUpdateIntervalHours = h;
    }
    if (patch.autoUpdateProviders !== undefined) {
      if (!Array.isArray(patch.autoUpdateProviders)) throw statusError(400, 'autoUpdateProviders must be an array');
      const cleaned = patch.autoUpdateProviders
        .map((p) => String(p || '').trim().toLowerCase())
        .filter((p) => AUTO_UPDATE_PROVIDERS.includes(p));
      next.autoUpdateProviders = [...new Set(cleaned)];
    }
    if (patch.lastCliUpdateCheckAt !== undefined) {
      next.lastCliUpdateCheckAt = patch.lastCliUpdateCheckAt ? String(patch.lastCliUpdateCheckAt).slice(0, 40) : null;
    }
    if (patch.appendCliUpdateLog && typeof patch.appendCliUpdateLog === 'object') {
      const e = patch.appendCliUpdateLog;
      next.cliUpdateLog = [...(cur.cliUpdateLog || []), {
        at: String(e.at || nowIso()).slice(0, 40), provider: String(e.provider || '').slice(0, 32),
        ok: Boolean(e.ok), changed: Boolean(e.changed),
        before_version: e.before_version ? String(e.before_version).slice(0, 80) : null,
        after_version: e.after_version ? String(e.after_version).slice(0, 80) : null,
        summary: String(e.summary || '').slice(0, 240),
      }].slice(-15);
    }
    if (patch.ramGuardMode !== undefined) {
      const m = String(patch.ramGuardMode || '').trim().toLowerCase();
      if (!['balanced', 'eco', 'off'].includes(m)) throw statusError(400, 'ramGuardMode must be one of: balanced, eco, off');
      next.ramGuardMode = m;
    }
    if (patch.keepAwake !== undefined) {
      next.keepAwake = Boolean(patch.keepAwake);
    }
    this.#setMeta('hub_settings_v1', JSON.stringify(next));
    return next;
  }

  getDbStats() {
    const count = (sql) => Number(this._stmt(sql).get()?.c || 0);
    let sizeBytes = 0;
    try { sizeBytes = fs.statSync(this.dbPath).size; } catch { /* ignore */ }
    return {
      messages: count('SELECT COUNT(*) AS c FROM messages WHERE deleted_at IS NULL'),
      channels: count('SELECT COUNT(*) AS c FROM channels WHERE archived = 0'),
      workspaces: count('SELECT COUNT(*) AS c FROM workspaces WHERE archived = 0'),
      agents: count('SELECT COUNT(*) AS c FROM agents'),
      claims: count('SELECT COUNT(*) AS c FROM claims'),
      active_claims: count("SELECT COUNT(*) AS c FROM claims WHERE status = 'active' AND (julianday(expires_at) IS NULL OR julianday(expires_at) >= julianday('now'))"),
      findings: count('SELECT COUNT(*) AS c FROM findings'),
      memories: count("SELECT COUNT(*) AS c FROM agent_memory WHERE archived_at = ''"),
      secrets: count('SELECT COUNT(*) AS c FROM shared_secrets'),
      fts: Boolean(this.ftsAvailable),
      db_bytes: sizeBytes,
    };
  }

  createOnlineBackup(backupsRootDir, { maxSnapshots = 20 } = {}) {
    fs.mkdirSync(backupsRootDir, { recursive: true });
    const stem = `snapshot-${nowIso().replace(/[:.]/g, '-')}-${crypto.randomBytes(2).toString('hex')}`;
    const name = `${stem}.sqlite`;
    const outDbPath = path.join(backupsRootDir, name);
    this.db.prepare('VACUUM INTO ?').run(outDbPath);

    const probe = new DatabaseSync(outDbPath, { readOnly: true });
    let integrity = 'unknown';
    try { integrity = probe.prepare('PRAGMA integrity_check').get()?.integrity_check || 'unknown'; } finally { probe.close(); }
    if (integrity !== 'ok') {
      try { fs.unlinkSync(outDbPath); } catch { /* ignore */ }
      throw statusError(500, `Backup integrity check failed: ${integrity}`);
    }
    const buf = fs.readFileSync(outDbPath);
    const sha256 = sha256Hex(buf);
    const createdAt = nowIso();

    const compatDir = path.join(backupsRootDir, '.legacy', stem);
    fs.mkdirSync(compatDir, { recursive: true });
    const compatDbPath = path.join(compatDir, 'hub.sqlite');
    try { fs.linkSync(outDbPath, compatDbPath); } catch { fs.copyFileSync(outDbPath, compatDbPath); }

    const cap = clampLimit(maxSnapshots, 20, 100);
    try {
      const flatFiles = fs.readdirSync(backupsRootDir, { withFileTypes: true })
        .filter((d) => d.isFile() && BACKUP_SQLITE_RE.test(d.name))
        .map((d) => { const full = path.join(backupsRootDir, d.name); return { name: d.name, full, mtimeMs: fs.statSync(full).mtimeMs }; })
        .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
      for (const old of flatFiles.slice(cap)) {
        try { fs.unlinkSync(old.full); } catch { /* ignore */ }
        try { fs.rmSync(path.join(backupsRootDir, '.legacy', old.name.replace(/\.sqlite$/i, '')), { recursive: true, force: true }); } catch { /* ignore */ }
      }
    } catch { /* ignore prune error */ }

    return {
      ok: true, name, size_bytes: buf.length, bytes: buf.length, backup_dir: compatDir,
      db_path: outDbPath, sha256, integrity, counts: this.getDbStats(), created_at: createdAt,
    };
  }

  listBackups(backupsRootDir, limit = 20) {
    if (!backupsRootDir) return [];
    let dirents;
    try { dirents = fs.readdirSync(backupsRootDir, { withFileTypes: true }); } catch { return []; }
    const entries = [];
    for (const dirent of dirents) {
      if (dirent.name.startsWith('.')) continue;
      const dbFile = dirent.isFile() && BACKUP_SQLITE_RE.test(dirent.name)
        ? path.join(backupsRootDir, dirent.name)
        : dirent.isDirectory() ? path.join(backupsRootDir, dirent.name, 'hub.sqlite') : null;
      if (!dbFile) continue;
      try {
        const st = fs.statSync(dbFile);
        if (st.isFile()) entries.push({ name: dirent.name, size_bytes: st.size, bytes: st.size, created_at: st.mtime.toISOString() });
      } catch { /* ignore */ }
    }
    return entries.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.name.localeCompare(a.name)).slice(0, limit);
  }

  resolveBackupFile(backupsRootDir, rawName) {
    const name = String(rawName || '').trim();
    if (!BACKUP_SQLITE_RE.test(name) || name.includes('..')) throw statusError(400, 'Invalid backup filename');
    const rootResolved = path.resolve(backupsRootDir);
    const fullPath = path.resolve(rootResolved, name);
    if (path.dirname(fullPath) !== rootResolved) throw statusError(403, 'Forbidden backup path');
    let st;
    try { st = fs.lstatSync(fullPath); } catch { return null; }
    if (st.isSymbolicLink()) throw statusError(403, 'Forbidden backup symlink');
    if (!st.isFile()) return null;
    try {
      const realpathFn = fs.realpathSync.native || fs.realpathSync;
      const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
      if (norm(path.dirname(realpathFn(fullPath))) !== norm(realpathFn(rootResolved))) {
        throw statusError(403, 'Forbidden backup path');
      }
    } catch (err) {
      if (err?.status === 403) throw err;
      return null;
    }
    return { name, fullPath, size_bytes: st.size };
  }

  // ---------------- Export ----------------

  readExportMessages({ channel = null, workspace_id = null, limit = 200, viewer = null, exclude_channels = null } = {}) {
    const count = Number(limit);
    if (!Number.isInteger(count) || count < 1 || count > 1000) throw statusError(400, 'Export limit must be an integer from 1 to 1000');
    const pages = [];
    let before_seq = null;
    let remaining = count;
    let bytes = 0;
    while (remaining > 0) {
      const size = Math.min(remaining, 50);
      const page = this.readMessages({ channel, workspace_id, viewer, exclude_channels, before_seq, limit: size });
      for (const message of page) {
        bytes += Buffer.byteLength(JSON.stringify(message));
        if (bytes > 50 * 1024 * 1024) throw statusError(413, 'Export messages exceed 50 MiB. Request a smaller limit.');
      }
      pages.push(page);
      if (page.length < size) break;
      before_seq = page[0].seq;
      remaining -= page.length;
    }
    return pages.reverse().flat();
  }

  exportMarkdown({ channel = null, workspace_id = null, limit = 200, includeClaims = true, includeFindings = true } = {}) {
    const ws = workspace_id ? this.getWorkspace(workspace_id) : null;
    const messages = this.readExportMessages({ channel, workspace_id, limit });
    const chObj = channel && channel !== 'all' ? this.getChannel(channel) : null;
    const scopeLabel = channel && channel !== 'all'
      ? `#${chObj?.display_name || normalizeChannel(channel)}`
      : ws && ws.id !== 'default' ? `All rooms in ${ws.name}` : 'All rooms';
    const lines = [
      '# Agent Hub Transcript Export',
      `Exported: ${nowIso()}`,
      ...(ws && ws.id !== 'default' ? [`Session: ${ws.name} (${ws.id})`] : []),
      `Scope: ${scopeLabel} (${messages.length} messages)`,
      '',
    ];
    if (includeClaims) {
      const claims = this.listClaims({ status: 'active', workspace_id });
      if (claims.length) {
        lines.push('## Active Claims', '');
        for (const c of claims) {
          lines.push(`- **${c.scope_key}** (\`@${c.owner}\`, ${c.contest || 'general'}): ${c.target}${c.summary ? ` — ${c.summary}` : ''}`);
        }
        lines.push('');
      }
    }
    if (includeFindings) {
      const findings = this.searchFindings({ workspace_id, limit: 100 });
      if (findings.length) {
        lines.push('## Shared Ledger', '');
        for (const f of findings) {
          lines.push(`- **[${f.contest}] ${f.ext_id ? `${f.ext_id} ` : ''}${f.title}** (\`${f.severity}\` / \`${f.status}\` / \`@${f.owner || 'team'}\`)`);
          if (f.root_cause) lines.push(`  - Summary: ${f.root_cause}`);
          if (f.notes) lines.push(`  - Notes: ${f.notes}`);
        }
        lines.push('');
      }
    }
    lines.push('## Messages', '');
    for (const m of messages) {
      const metaParts = [`#${m.seq}`, m.created_at, `#${m.channel}`, `@${m.sender}`];
      if (m.kind && m.kind !== 'chat') metaParts.push(m.kind.toUpperCase());
      if (m.reply_to) metaParts.push(`reply_to:#${m.reply_to}`);
      lines.push(`### ${metaParts.join(' · ')}${m.subject ? ` — ${m.subject}` : ''}`, '', m.body);
      if (m.files?.length) lines.push('', `Files: ${m.files.map((f) => `\`${f}\``).join(', ')}`);
      lines.push('');
    }
    return lines.join('\n');
  }

  exportReplayHtml({ channel = null, workspace_id = null, limit = 200, hubName = 'Agent Hub', title = '' } = {}) {
    const messages = this.readExportMessages({ channel, workspace_id, limit });
    // People share this file, so it holds only what it shows: these messages and who took part in them.
    const present = new Set(messages.flatMap((m) => [m.sender, ...(m.to || []), ...(m.mentions || [])]));
    const agents = this.listAgents().filter((a) => present.has(a.id));
    const cleanHubName = redactSecrets(String(hubName || 'Agent Hub')).slice(0, 80);
    const scopeLabel = channel && channel !== 'all' ? `#${normalizeChannel(channel)}` : 'All rooms';
    const docTitle = redactSecrets(String(title || `${cleanHubName} Replay · ${scopeLabel}`)).slice(0, 120);

    const safePayload = {
      exported_at: nowIso(), hub_name: cleanHubName, scope: scopeLabel,
      agents: agents.filter((a) => !a.metadata?.removed_at).map((a) => ({
        id: a.id, display_name: redactSecrets(a.display_name || a.id), role: redactSecrets(a.role || ''),
        color: /^#[0-9a-fA-F]{6}$/.test(a.color || '') ? a.color : deterministicAgentColor(a.id), status: a.status,
      })),
      messages: messages.map((m) => ({
        seq: m.seq, channel: m.channel, sender: m.sender, to: m.to || [], mentions: m.mentions || [],
        reply_to: m.reply_to, kind: m.kind || 'chat',
        subject: redactSecrets(m.subject || ''), body: redactSecrets(m.body || ''),
        files: (m.files || []).map((f) => redactSecrets(f)),
        pinned: Boolean(m.pinned), reactions: m.reactions || {},
        ack_required: Boolean(m.ack_required), acks: m.acks || [],
        proposal_status: m.proposal_status || null, proposal_decided_by: m.proposal_decided_by || null,
        proposal_decision_note: m.proposal_decision_note ? redactSecrets(m.proposal_decision_note) : null,
        created_at: m.created_at,
      })),
    };

    const styleBody = [
      ':root{--bg:#0d0e11;--panel:#191c22;--border:#2f333b;--text:#f2f3f5;--muted:#a5acb8;--accent:#d9532f;--btn:#bd4322;--warn:#eab448;--chip:#21252d;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;--sans:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}',
      'html.light{--bg:#f5f7fa;--panel:#ffffff;--border:#d3d8df;--text:#16181d;--muted:#555d6b;--accent:#c14624;--warn:#805600;--chip:#e4e9f0}',
      '*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.55 var(--sans)}',
      '.wrap{max-width:1040px;margin:0 auto;padding:20px 16px 48px}',
      '.top{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;padding:14px 16px;background:var(--panel);border:1px solid var(--border);border-radius:12px;margin-bottom:14px}',
      '.brand-head{display:flex;align-items:center;gap:12px;min-width:0}.brand-mark{width:28px;height:28px;border-radius:6px;flex-shrink:0;display:block}',
      '.title{font-size:17px;font-weight:700;margin:0}.sub{font-size:12px;color:var(--muted);margin-top:2px}',
      '.badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;background:var(--chip);border:1px solid var(--border);color:var(--muted)}',
      '.controls{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:12px 16px;background:var(--panel);border:1px solid var(--border);border-radius:12px;margin-bottom:14px;position:sticky;top:10px;z-index:5}',
      '.btn{background:var(--chip);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:6px 11px;font:600 12px var(--sans);cursor:pointer}',
      '.btn:hover{border-color:var(--accent)}.btn.active{background:var(--btn);border-color:var(--btn);color:#fff}',
      '.scrubber{flex:1;min-width:160px;accent-color:var(--accent)}.counter{font:600 12px var(--mono);color:var(--muted);min-width:74px;text-align:right}',
      '.radar-box{background:var(--panel);border:1px solid var(--border);border-radius:12px;padding:10px;margin-bottom:14px}.radar-svg{width:100%;height:220px;display:block}',
      '.radar-spoke{stroke:var(--border);stroke-width:1;stroke-dasharray:3 4;opacity:.45}',
      '.radar-edge{fill:none;stroke:var(--accent);stroke-width:2.25;stroke-linecap:round;opacity:.9}.radar-edge-old{fill:none;stroke:var(--border);stroke-width:1.25;opacity:.45}',
      '.radar-hub{fill:var(--chip);stroke:var(--accent);stroke-width:2}.radar-hub-title{fill:var(--text);font:700 11px var(--mono);text-anchor:middle;dominant-baseline:central;letter-spacing:.08em}',
      '.radar-node{fill:var(--chip);stroke:var(--border);stroke-width:2}.radar-node-active{fill:var(--panel);stroke:var(--accent);stroke-width:3}',
      '.radar-glyph{fill:var(--text);font:700 11px var(--mono);text-anchor:middle;dominant-baseline:central}.radar-glyph-active{fill:var(--accent)}',
      '.radar-label{fill:var(--muted);font:600 11px var(--sans);text-anchor:middle}.radar-label-active{fill:var(--text)}',
      '.feed{display:flex;flex-direction:column;gap:10px}.msg{background:var(--panel);border:1px solid var(--border);border-radius:10px;padding:12px 14px}',
      '.msg-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:6px;font-size:12px;color:var(--muted)}',
      '.sender{font-weight:700;color:var(--text)}.seq{font-family:var(--mono);font-size:11px}.subj{font-weight:600;margin:0 0 4px;font-size:14px}',
      '.body{margin:0;white-space:pre-wrap;word-break:break-word;font-size:13.5px}',
      '.inline-code{font:12.5px var(--mono);padding:1px 5px;border-radius:5px;background:var(--chip);border:1px solid var(--border)}.inline-bold{font-weight:700;color:var(--text)}',
      '.chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.chip{font:11px var(--mono);padding:2px 7px;border-radius:6px;background:var(--chip);border:1px solid var(--border);color:var(--muted)}',
      '.proposal{margin-top:8px;padding:8px 10px;border-radius:8px;border:1px solid var(--warn);background:var(--chip);font-size:12px}',
      '.empty{text-align:center;color:var(--muted);padding:32px;background:var(--panel);border:1px dashed var(--border);border-radius:12px}',
    ].join('\n');

    const scriptBody = `(() => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text, parent) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    if (parent) parent.appendChild(n);
    return n;
  };
  const svgEl = (tag, attrs, text, parent) => {
    const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, String(v));
    if (text != null) n.textContent = text;
    if (parent) parent.appendChild(n);
    return n;
  };
  const data = $("replay-data") ? JSON.parse($("replay-data").textContent || "{}") : { messages: [], agents: [] };
  const when = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" }); };
  const exported = $("exportedAt");
  exported.textContent = when(exported.dateTime) || exported.textContent;
  const msgs = Array.isArray(data.messages) ? data.messages : [], agents = Array.isArray(data.agents) ? data.agents : [];
  const feed = $("feed"), radarSvg = $("radarSvg"), scrubber = $("scrubber"), counter = $("counter"), playBtn = $("playBtn");
  const speedBtns = Array.from(document.querySelectorAll("[data-speed]"));
  let idx = msgs.length, speed = 1, playing = false, timer = null;
  scrubber.max = String(msgs.length); scrubber.value = String(idx);
  const MONOGRAMS = {
    claude: "CL", codex: "CX", gemini: "GM", antigravity: "AG", agy: "AG", cursor: "CR", human: "HU", system: "SY",
    deepseek: "DS", qwen: "QW", kimi: "KM", grok: "GK", windsurf: "WS", copilot: "CP", opencode: "OC",
    mistral: "MV", vibe: "MV", cline: "CN", goose: "GS", kiro: "KR", droid: "DR", auggie: "AU",
    codebuddy: "CB", qoder: "QD", glm: "GL", minimax: "MM", doubao: "DB", ollama: "OL", omp: "OM"
  };
  function agentMonogram(agent) {
    const rawId = String((agent && agent.id) || "?").trim().toLowerCase();
    const hit = MONOGRAMS[rawId] || MONOGRAMS[rawId.replace(/[0-9]+$/, "")];
    if (hit) return hit;
    const parts = rawId.split(/[-_\\s]+/).filter(Boolean);
    return parts.length >= 2 ? (parts[0][0] + parts[1][0]).toUpperCase() : rawId.slice(0, 2).toUpperCase() || "?";
  }
  function appendInlineMarkdown(parent, rawText) {
    const text = String(rawText || ""), re = /\`([^\`\\r\\n]+)\`|\\*\\*([^*\\r\\n]+?)\\*\\*/g;
    let last = 0, m;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
      if (m[1] !== undefined) { const n = document.createElement("code"); n.className = "inline-code"; n.textContent = m[1]; parent.appendChild(n); }
      else if (m[2] !== undefined) { const n = document.createElement("strong"); n.className = "inline-bold"; n.textContent = m[2]; parent.appendChild(n); }
      last = re.lastIndex;
    }
    if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
  }
  const agentSet = new Map(agents.map((a) => [a.id, a]));
  for (const m of msgs) {
    for (const id of [m.sender, ...(m.mentions || []), ...(m.to || [])]) if (id && !agentSet.has(id)) agentSet.set(id, { id, display_name: id });
  }
  const nodeList = Array.from(agentSet.values()).slice(0, 12), pos = new Map();
  const cx = 440, cy = 104, rx = 316, ry = 72;
  nodeList.forEach((a, i) => {
    const ang = (Math.PI * 2 * i) / Math.max(1, nodeList.length) - Math.PI / 2;
    pos.set(a.id, { x: Math.round(cx + Math.cos(ang) * rx), y: Math.round(cy + Math.sin(ang) * ry) });
  });
  function renderRadar(visible) {
    while (radarSvg.firstChild) radarSvg.removeChild(radarSvg.firstChild);
    const latest = visible.length ? visible[visible.length - 1] : null;
    for (const a of nodeList) { const p = pos.get(a.id); svgEl("line", { x1: cx, y1: cy, x2: p.x, y2: p.y, class: "radar-spoke" }, null, radarSvg); }
    for (const m of visible.slice(-8)) {
      const from = pos.get(m.sender);
      if (!from) continue;
      for (const t of new Set([...(m.mentions || []), ...(m.to || [])])) {
        const to = pos.get(t);
        if (!to || t === m.sender) continue;
        const d = "M " + from.x + " " + from.y + " Q " + Math.round((from.x + to.x) / 2) + " " + Math.round((from.y + to.y) / 2 - 22) + " " + to.x + " " + to.y;
        svgEl("path", { d, class: m === latest ? "radar-edge" : "radar-edge-old" }, null, radarSvg);
      }
    }
    svgEl("circle", { cx, cy, r: 30, class: "radar-hub" }, null, radarSvg);
    svgEl("text", { x: cx, y: cy, class: "radar-hub-title" }, "HUB", radarSvg);
    for (const a of nodeList) {
      const p = pos.get(a.id), active = latest && (latest.sender === a.id || (latest.mentions || []).includes(a.id) || (latest.to || []).includes(a.id));
      const r = active ? 19 : 16;
      svgEl("circle", { cx: p.x, cy: p.y, r, class: active ? "radar-node radar-node-active" : "radar-node" }, null, radarSvg);
      svgEl("text", { x: p.x, y: p.y, class: active ? "radar-glyph radar-glyph-active" : "radar-glyph" }, agentMonogram(a), radarSvg);
      svgEl("text", { x: p.x, y: p.y + r + 13, class: active ? "radar-label radar-label-active" : "radar-label" }, "@" + a.id, radarSvg);
    }
  }
  function render() {
    scrubber.value = String(idx); counter.textContent = idx + " / " + msgs.length;
    const visible = msgs.slice(0, idx);
    renderRadar(visible);
    while (feed.firstChild) feed.removeChild(feed.firstChild);
    if (!visible.length) {
      el("div", "empty", msgs.length ? "Press Play, or drag the slider." : "No messages in this export.", feed);
      return;
    }
    for (const m of visible) {
      const card = el("article", "msg", null, feed), head = el("div", "msg-head", null, card);
      el("span", "sender", "@" + m.sender, head);
      el("span", "seq", "#" + m.seq + " · #" + m.channel + " · " + when(m.created_at), head);
      if (m.kind && m.kind !== "chat") el("span", "badge", m.kind.toUpperCase(), head);
      if (m.subject) el("div", "subj", m.subject, card);
      appendInlineMarkdown(el("p", "body", null, card), m.body || "");
      if (m.kind === "proposal" || m.proposal_status) {
        const txt = "Proposal status: " + (m.proposal_status || "pending")
          + (m.proposal_decided_by ? " by @" + m.proposal_decided_by : "")
          + (m.proposal_decision_note ? " — " + m.proposal_decision_note : "");
        el("div", "proposal", txt, card);
      }
      const chips = [...(m.files || []), ...(m.ack_required ? ["Needs an ack (" + (m.acks || []).length + " so far)"] : [])];
      if (chips.length) { const row = el("div", "chips", null, card); for (const c of chips) el("span", "chip", c, row); }
    }
  }
  function stopPlay() { playing = false; if (timer) { clearInterval(timer); timer = null; } playBtn.textContent = "Play"; }
  function startPlay() {
    if (!msgs.length) return;
    if (idx >= msgs.length) idx = 0;
    playing = true; playBtn.textContent = "Pause";
    if (timer) clearInterval(timer);
    timer = setInterval(() => { if (idx >= msgs.length) { stopPlay(); return; } idx += 1; render(); }, Math.max(180, Math.round(900 / speed)));
  }
  const on = (id, fn) => $(id).addEventListener("click", fn);
  const step = (fn) => () => { stopPlay(); fn(); render(); };
  on("playBtn", () => (playing ? stopPlay() : startPlay()));
  on("prevBtn", step(() => { idx = Math.max(0, idx - 1); }));
  on("nextBtn", step(() => { idx = Math.min(msgs.length, idx + 1); }));
  on("resetBtn", step(() => { idx = 0; }));
  scrubber.addEventListener("input", step(() => { idx = Number(scrubber.value) || 0; }));
  on("themeBtn", () => document.documentElement.classList.toggle("light"));
  speedBtns.forEach((b) => b.addEventListener("click", () => {
    speed = Number(b.getAttribute("data-speed")) || 1;
    speedBtns.forEach((x) => x.classList.toggle("active", x === b));
    if (playing) startPlay();
  }));
  render();
})();`;

    const styleHash = crypto.createHash('sha256').update(styleBody, 'utf8').digest('base64');
    const scriptHash = crypto.createHash('sha256').update(scriptBody, 'utf8').digest('base64');
    const csp = `default-src 'none'; style-src 'sha256-${styleHash}'; script-src 'sha256-${scriptHash}'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'`;
    const faviconHref = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32' fill='none'%3E%3Crect width='32' height='32' rx='7' fill='%23111214'/%3E%3Crect x='0.5' y='0.5' width='31' height='31' rx='6.5' stroke='%232a2d36' stroke-width='1'/%3E%3Cpath d='M6 10L10 6V26H6Z' fill='%23f3f2ee'/%3E%3Cpath d='M22 6H26V22L22 26Z' fill='%23f3f2ee'/%3E%3Crect x='12' y='14' width='8' height='4' fill='%23d9532f'/%3E%3C/svg%3E";
    const bridgeHMark = '<svg class="brand-mark" viewBox="0 0 32 32" width="28" height="28" fill="none" aria-hidden="true"><rect width="32" height="32" rx="7" fill="#111214"/><rect x="0.5" y="0.5" width="31" height="31" rx="6.5" stroke="#2a2d36" stroke-width="1"/><path d="M6 10L10 6V26H6Z" fill="#f3f2ee"/><path d="M22 6H26V22L22 26Z" fill="#f3f2ee"/><rect x="12" y="14" width="8" height="4" fill="#d9532f"/></svg>';

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="icon" type="image/svg+xml" href="${faviconHref}">
<title>${escapeHtmlText(docTitle)}</title>
<style>${styleBody}</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <div class="brand-head">${bridgeHMark}<div>
      <h1 class="title">${escapeHtmlText(docTitle)}</h1>
      <div class="sub">${messages.length} ${messages.length === 1 ? 'message' : 'messages'} · exported <time id="exportedAt" datetime="${safePayload.exported_at}">${safePayload.exported_at}</time> · known secret formats removed</div>
    </div></div>
    <button type="button" id="themeBtn" class="btn">Theme</button>
  </header>
  <section class="controls" aria-label="Replay playback controls">
    <button type="button" id="playBtn" class="btn">Play</button><button type="button" id="prevBtn" class="btn">Prev</button>
    <button type="button" id="nextBtn" class="btn">Next</button><button type="button" id="resetBtn" class="btn">Reset</button>
    <button type="button" class="btn active" data-speed="1">1x</button><button type="button" class="btn" data-speed="2">2x</button><button type="button" class="btn" data-speed="4">4x</button>
    <input type="range" id="scrubber" class="scrubber" min="0" max="0" value="0" aria-label="Position in the conversation">
    <span id="counter" class="counter">0 / 0</span>
  </section>
  <section class="radar-box" aria-label="Who talks to whom"><svg id="radarSvg" class="radar-svg" viewBox="0 0 880 220" role="img" aria-label="Agent interaction graph"></svg></section>
  <main id="feed" class="feed"></main>
</div>
<script id="replay-data" type="application/json">${safeEmbedJson(safePayload)}</script>
<script>${scriptBody}</script>
</body>
</html>`;
  }

  // ---------------- Shared Secrets Vault (Metadata + Access Audit Only — Values Live in OS Keychain) ----------------

  normalizeSecretName(raw) {
    const cleaned = String(raw || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_.-]{0,55}$/.test(cleaned)) {
      throw statusError(400, 'Secret name must use a-z, 0-9, _, ., - (1-56 chars, starting with letter or digit)');
    }
    return cleaned;
  }

  formatSecretRow(row) {
    if (!row) return null;
    const readCount = Number(row.read_count || 0), lastReadAt = row.last_read_at || null;
    return {
      name: row.name, description: row.description || '', allowed_agents: safeJsonParse(row.allowed_agents_json, []),
      created_by: row.created_by || 'human', created_at: row.created_at, updated_at: row.updated_at,
      read_count: readCount, access_count: readCount, last_read_by: row.last_read_by || null,
      last_read_at: lastReadAt, last_accessed_at: lastReadAt,
    };
  }

  canAgentAccessSecret(meta, agent) {
    if (!meta || !agent) return false;
    const me = normalizeAgent(agent, this.aliases);
    if (!me || me === 'system') return false;
    const list = Array.isArray(meta.allowed_agents) ? meta.allowed_agents : [];
    return list.length === 0 || list.includes('*') || list.includes(me);
  }

  upsertSecretMeta({ name, description = '', allowed_agents = [], created_by = 'human' }) {
    const normName = this.normalizeSecretName(name);
    const desc = String(description || '').trim().slice(0, 240);
    const creator = normalizeAgent(created_by || 'human', this.aliases) || 'human';
    const rawList = Array.isArray(allowed_agents)
      ? allowed_agents
      : typeof allowed_agents === 'string' && allowed_agents.trim() ? allowed_agents.split(',') : [];
    const normalizedSet = new Set();
    let wildcard = false;
    for (const item of rawList) {
      const s = String(item || '').trim().toLowerCase();
      if (!s) continue;
      if (s === '*' || s === 'all' || s === '@all') wildcard = true;
      else {
        const a = normalizeAgent(s.replace(/^@+/, ''), this.aliases);
        if (a && a !== 'system') normalizedSet.add(a);
      }
    }
    const allowedJson = JSON.stringify(wildcard ? [] : [...normalizedSet]);
    const ts = nowIso();
    const existing = this.getSecretMeta(normName);
    if (existing) {
      this._stmt('UPDATE shared_secrets SET description = ?, allowed_agents_json = ?, updated_at = ? WHERE name = ?').run(desc, allowedJson, ts, normName);
    } else {
      this._stmt(
        'INSERT INTO shared_secrets (name, description, allowed_agents_json, created_by, created_at, updated_at, read_count) VALUES (?, ?, ?, ?, ?, ?, 0)',
      ).run(normName, desc, allowedJson, creator, ts, ts);
    }
    this.recordSecretAccess(normName, creator, existing ? 'rotate' : 'set');
    return { secret: this.getSecretMeta(normName), rotated: Boolean(existing) };
  }

  getSecretMeta(name) {
    const cleaned = String(name || '').trim().toLowerCase();
    return cleaned ? this.formatSecretRow(this._stmt('SELECT * FROM shared_secrets WHERE name = ?').get(cleaned)) : null;
  }

  listSecrets({ agent = null } = {}) {
    const list = this._stmt('SELECT * FROM shared_secrets ORDER BY updated_at DESC, name ASC').all().map((r) => this.formatSecretRow(r));
    return agent ? list.filter((meta) => this.canAgentAccessSecret(meta, agent)) : list;
  }

  recordSecretAccess(name, agent, action = 'get') {
    const cleaned = String(name || '').trim().toLowerCase();
    const who = normalizeAgent(agent || 'system', this.aliases) || 'system';
    const ts = nowIso();
    this._stmt('INSERT INTO secret_access_log (name, agent, action, at) VALUES (?, ?, ?, ?)').run(cleaned, who, String(action || 'get'), ts);
    if (action === 'get' || action === 'reveal') {
      this._stmt('UPDATE shared_secrets SET read_count = read_count + 1, last_read_by = ?, last_read_at = ? WHERE name = ?').run(who, ts, cleaned);
    }
  }

  listSecretAccessLog(name, limit = 20) {
    return this._stmt('SELECT id, name, agent, action, at FROM secret_access_log WHERE name = ? ORDER BY id DESC LIMIT ?')
      .all(String(name || '').trim().toLowerCase(), Math.min(Number(limit) || 20, 100));
  }

  deleteSecretMeta(name, agent = 'human') {
    const cleaned = this.normalizeSecretName(name);
    if (!this.getSecretMeta(cleaned)) return false;
    this._stmt('DELETE FROM shared_secrets WHERE name = ?').run(cleaned);
    this.recordSecretAccess(cleaned, agent, 'delete');
    return true;
  }

  // ---------------- Runner Token Usage & Cost Telemetry ----------------

  recordRunnerUsage({
    run_id = null, workspace_id = 'default', agent_id, provider = '', model = '',
    input_tokens = 0, output_tokens = 0, cost_usd = 0, turn_ok = true, created_at = null,
  } = {}) {
    const ws = normWsId(workspace_id);
    const agent = normalizeAgent(agent_id || '', this.aliases);
    if (!agent) throw statusError(400, 'agent_id is required for runner usage');
    const inTok = Number.isFinite(Number(input_tokens)) && Number(input_tokens) > 0 ? Math.round(Number(input_tokens)) : 0;
    const outTok = Number.isFinite(Number(output_tokens)) && Number(output_tokens) > 0 ? Math.round(Number(output_tokens)) : 0;
    const cost = Number.isFinite(Number(cost_usd)) && Number(cost_usd) > 0 ? Number(cost_usd) : 0;
    const cleanProv = String(provider || '').slice(0, 40);
    const cleanModel = String(model || '').slice(0, 120);
    const ts = created_at || nowIso();
    const insert = () => this._stmt(
      'INSERT INTO runner_usage (workspace_id, agent_id, provider, model, input_tokens, output_tokens, cost_usd, turn_ok, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(ws, agent, cleanProv, cleanModel, inTok, outTok, cost, turn_ok ? 1 : 0, ts);
    // The receipt outlives both the run and its removable workspace detail.
    const info = run_id ? this.#withTx(() => {
      if (!this._stmt('INSERT OR IGNORE INTO runner_budget_receipts VALUES (?)').run(run_id).changes) return null;
      return insert();
    }) : insert();
    if (!info) return null;
    return {
      id: Number(info.lastInsertRowid), workspace_id: ws, agent_id: agent, provider: cleanProv, model: cleanModel,
      input_tokens: inTok, output_tokens: outTok, cost_usd: Number(cost.toFixed(6)), turn_ok: Boolean(turn_ok), created_at: ts,
    };
  }

  getAgentTotalSpend(agentId, { workspace_id = null } = {}) {
    const agent = normalizeAgent(agentId || '', this.aliases);
    if (!agent) return { cost_usd: 0, input_tokens: 0, output_tokens: 0, turns: 0 };
    const cleanWs = normWsFilter(workspace_id);
    const row = cleanWs ? this._stmt(`
      SELECT SUM(cost_usd) AS cost_usd, SUM(input_tokens) AS input_tokens,
             SUM(output_tokens) AS output_tokens, COUNT(*) AS turns
      FROM runner_usage WHERE agent_id = ? AND workspace_id = ?
    `).get(agent, cleanWs) : this._stmt('SELECT * FROM runner_budget_lifetime WHERE agent_id = ?').get(agent);
    return {
      cost_usd: Number(Number(row?.cost_usd || 0).toFixed(6)),
      input_tokens: Number(row?.input_tokens || 0),
      output_tokens: Number(row?.output_tokens || 0),
      turns: Number(row?.turns || 0),
    };
  }

  getUsageSummary({ workspace_id = null, runnerAgents = [] } = {}) {
    const cleanWs = normWsFilter(workspace_id);
    const groupedRows = this._stmt(`
      SELECT agent_id, model, provider, COALESCE(SUM(cost_usd), 0) AS cost_usd,
             COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens, COUNT(*) AS turns
      FROM runner_usage ${cleanWs ? 'WHERE workspace_id = ?' : ''}
      GROUP BY agent_id, model, provider
    `).all(...(cleanWs ? [cleanWs] : []));

    const runnerMetaById = new Map();
    for (const entry of runnerAgents || []) {
      const cfg = entry?.config || entry;
      if (cfg?.id) {
        runnerMetaById.set(cfg.id, {
          max_budget_usd: cfg.maxBudgetUsd ?? null,
          budget_paused: Boolean(entry?.state?.status === 'budget_paused' || entry?.state?.budget_paused),
        });
      }
    }

    let totalCost = 0, totalIn = 0, totalOut = 0, totalTurns = 0;
    const byAgentAcc = new Map(), byModelAcc = new Map();
    const bump = (map, k, init, cost, inTok, outTok, turns) => {
      let acc = map.get(k);
      if (!acc) { acc = { ...init, cost_usd: 0, input_tokens: 0, output_tokens: 0, turns: 0 }; map.set(k, acc); }
      acc.cost_usd += cost; acc.input_tokens += inTok; acc.output_tokens += outTok; acc.turns += turns;
    };
    for (const r of groupedRows) {
      const cost = Number(r.cost_usd || 0), inTok = Number(r.input_tokens || 0), outTok = Number(r.output_tokens || 0), turns = Number(r.turns || 0);
      totalCost += cost; totalIn += inTok; totalOut += outTok; totalTurns += turns;
      const meta = runnerMetaById.get(r.agent_id) || { max_budget_usd: null, budget_paused: false };
      bump(byAgentAcc, r.agent_id, { agent_id: r.agent_id, ...meta }, cost, inTok, outTok, turns);
      bump(byModelAcc, `${r.model || ''}\0${r.provider || ''}`, { model: r.model || '(default)', provider: r.provider || '' }, cost, inTok, outTok, turns);
    }
    for (const [id, meta] of runnerMetaById) {
      if (!byAgentAcc.has(id)) byAgentAcc.set(id, { agent_id: id, cost_usd: 0, input_tokens: 0, output_tokens: 0, turns: 0, ...meta });
    }
    const finish = (map, key) => [...map.values()]
      .map((x) => ({ ...x, cost_usd: Number(x.cost_usd.toFixed(6)) }))
      .sort((a, b) => b.cost_usd - a.cost_usd || b.turns - a.turns || a[key].localeCompare(b[key]));
    return {
      ok: true, workspace_id: cleanWs || 'all', total_cost_usd: Number(totalCost.toFixed(6)),
      total_input_tokens: totalIn, total_output_tokens: totalOut, turns: totalTurns,
      by_agent: finish(byAgentAcc, 'agent_id'), by_model: finish(byModelAcc, 'model'),
    };
  }

  // ---------------- Out-of-Band Push Webhooks Config (Strictly OFF by default) ----------------

  getWebhookConfig() {
    const defaults = { enabled: false, kind: 'ntfy', url: '', chat_id: '', events: ['proposal', 'blocked', 'budget', 'mention'] };
    const saved = this.#getJsonMeta('webhook_config', null);
    if (!saved || typeof saved !== 'object') return defaults;
    const allowedKinds = new Set(['ntfy', 'discord', 'slack', 'telegram', 'generic']);
    const allowedEvents = new Set(defaults.events);
    const savedKind = String(saved.kind || '').toLowerCase();
    return {
      enabled: Boolean(saved.enabled),
      kind: allowedKinds.has(savedKind) ? savedKind : defaults.kind,
      url: String(saved.url || '').trim(),
      chat_id: String(saved.chat_id || '').trim(),
      events: Array.isArray(saved.events)
        ? [...new Set(saved.events.map((e) => String(e || '').trim().toLowerCase()).filter((e) => allowedEvents.has(e)))]
        : defaults.events,
      has_token_hint: Boolean(saved.has_token_hint),
    };
  }

  saveWebhookConfig({
    enabled = false, kind = 'ntfy', url = '', chat_id = '',
    events = ['proposal', 'blocked', 'budget', 'mention'], has_token_hint = false,
  } = {}) {
    this.#setMeta('webhook_config', JSON.stringify({
      enabled: Boolean(enabled),
      kind: String(kind || 'ntfy').trim().toLowerCase(),
      url: String(url || '').trim().slice(0, 1000),
      chat_id: String(chat_id || '').trim().slice(0, 64),
      events: Array.isArray(events) ? events : [],
      has_token_hint: Boolean(has_token_hint),
    }));
    return this.getWebhookConfig();
  }

  // ---------------- v3.0 / v3.5 Memory Profiles (USER.md, MEMORY.md & SOUL.md) ----------------

  resolveProfileScope(rawScope, workspaceId = 'default') {
    const cleanWs = normWsId(workspaceId);
    const s = String(rawScope || '').trim().toLowerCase();
    if (s === 'user' || s === 'user.md' || s === 'global') return { dbScope: 'user', kind: 'user', workspaceId: null, limit: USER_PROFILE_CHAR_CAP };
    if (s === 'soul' || s === 'soul.md' || s === 'persona') return { dbScope: 'soul', kind: 'soul', workspaceId: null, limit: SOUL_PROFILE_CHAR_CAP };
    if (s === 'workspace' || s === 'memory' || s === 'memory.md') {
      return { dbScope: `workspace:${cleanWs}`, kind: 'workspace', workspaceId: cleanWs, limit: WORKSPACE_MEMORY_CHAR_CAP };
    }
    if (s.startsWith('workspace:')) {
      const ws = s.slice('workspace:'.length).trim() || cleanWs;
      return { dbScope: `workspace:${ws}`, kind: 'workspace', workspaceId: ws, limit: WORKSPACE_MEMORY_CHAR_CAP };
    }
    throw statusError(400, "Profile scope must be 'user', 'workspace' (or 'workspace:<id>'), or 'soul'");
  }

  #profileDiskPath(kind, workspaceId, dataDir, workspaceCwd) {
    if (kind === 'user' && dataDir) return path.join(dataDir, 'USER.md');
    if (kind === 'soul' && dataDir) return path.join(dataDir, 'SOUL.md');
    if (kind === 'workspace') {
      const cwd = workspaceCwd || this.getWorkspace(workspaceId)?.cwd || '';
      if (cwd) return path.join(cwd, '.agent-hub', 'MEMORY.md');
    }
    return '';
  }

  #formatProfile({ dbScope, kind, workspaceId, limit }, content, extra = {}) {
    return {
      scope: dbScope, kind, workspace_id: workspaceId, content,
      length: content.length, chars: content.length, limit, maxChars: limit, ...extra,
    };
  }

  getMemoryProfile(rawScope, { workspace_id = 'default', dataDir = '', workspaceCwd = '' } = {}) {
    const meta = this.resolveProfileScope(rawScope, workspace_id);
    const diskPath = this.#profileDiskPath(meta.kind, meta.workspaceId, dataDir, workspaceCwd);
    const row = this._stmt('SELECT scope, content, updated_at FROM memory_profiles WHERE scope = ?').get(meta.dbScope);
    if (row) {
      return this.#formatProfile(meta, String(row.content || ''), { updated_at: row.updated_at || null, source: 'db', disk_path: diskPath || null });
    }
    if (diskPath) {
      const raw = readRegularFileSafe(diskPath, { encoding: 'utf8', sliceChars: meta.limit });
      if (raw !== null) return this.#formatProfile(meta, raw, { updated_at: null, source: 'disk', disk_path: diskPath });
    }
    return this.#formatProfile(meta, '', { updated_at: null, source: 'empty', disk_path: diskPath || null });
  }

  getMemoryProfiles(workspaceId = 'default', { dataDir = '', workspaceCwd = '' } = {}) {
    const wsId = normWsId(workspaceId);
    const opts = { workspace_id: wsId, dataDir, workspaceCwd: workspaceCwd || this.getWorkspace(wsId)?.cwd || '' };
    const user = this.getMemoryProfile('user', opts);
    const workspace = this.getMemoryProfile('workspace', opts);
    const soul = this.getMemoryProfile('soul', opts);
    return { workspace_id: wsId, user, workspace, soul, user_profile: user.content, workspace_memory: workspace.content, soul_profile: soul.content };
  }

  saveMemoryProfile({ scope, workspace_id = 'default', content = '', syncDisk = false, dataDir = '', workspaceCwd = '' } = {}) {
    const meta = this.resolveProfileScope(scope, workspace_id);
    const text = String(content ?? '').replace(/\r\n/g, '\n');
    if (text.length > meta.limit) {
      const label = meta.kind === 'user' ? 'USER.md' : meta.kind === 'soul' ? 'SOUL.md' : 'MEMORY.md';
      throw statusError(400, `${label} exceeds the ${meta.limit.toLocaleString('en-US')}-character budget (${text.length}/${meta.limit})`);
    }
    if (text.trim() && looksLikeSecret(text)) {
      throw statusError(400, 'Profile looks like it contains an API key or secret token; store secrets in Settings → Secrets instead');
    }
    const ts = nowIso();
    this._stmt(
      'INSERT INTO memory_profiles (scope, content, updated_at) VALUES (?, ?, ?) ON CONFLICT(scope) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at',
    ).run(meta.dbScope, text, ts);

    const diskPath = this.#profileDiskPath(meta.kind, meta.workspaceId, dataDir, workspaceCwd) || null;
    let syncedPath = null;
    if (syncDisk && diskPath) {
      const cwdOk = meta.kind !== 'workspace' || fs.existsSync(path.dirname(path.dirname(diskPath)));
      if (cwdOk) {
        fs.mkdirSync(path.dirname(diskPath), { recursive: true });
        fs.writeFileSync(diskPath, text, 'utf8');
        syncedPath = diskPath;
      }
    }
    return this.#formatProfile(meta, text, { updated_at: ts, disk_path: syncedPath || diskPath, ...(syncedPath ? { synced_path: syncedPath } : {}) });
  }

  // ---------------- v3.0 Skills Registry (SQLite + Disk Merge) ----------------

  normalizeSkillSlug(raw) {
    const slug = String(raw || '').trim().toLowerCase().replace(/^\/+/, '').replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
    if (!slug || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(slug) || slug.includes('..')) {
      throw statusError(400, 'Skill id/name must produce a slug matching /^[a-z0-9][a-z0-9._-]{0,63}$/');
    }
    return slug;
  }

  hydrateSkill(r) {
    if (!r) return null;
    return {
      id: r.id, workspace_id: r.workspace_id || 'default', name: r.name, description: r.description || '',
      prompt: r.prompt, agent: r.agent || '', mode: r.mode || '', source: r.source || 'db',
      created_at: r.created_at || null, updated_at: r.updated_at || null,
    };
  }

  listSkills({ workspace_id = null } = {}) {
    const cleanWs = normWsFilter(workspace_id);
    const rows = cleanWs
      ? this._stmt(
          "SELECT * FROM skills WHERE workspace_id = ? OR workspace_id IS NULL OR workspace_id = '' ORDER BY (workspace_id = ?) DESC, updated_at DESC, name ASC",
        ).all(cleanWs, cleanWs)
      : this._stmt('SELECT * FROM skills ORDER BY updated_at DESC, name ASC').all();
    return rows.map((r) => this.hydrateSkill(r));
  }

  getSkill(id, workspaceId = 'default') {
    const key = String(id || '').trim().toLowerCase();
    return key ? this.hydrateSkill(this._stmt('SELECT * FROM skills WHERE workspace_id = ? AND id = ?').get(normWsId(workspaceId), key)) : null;
  }

  upsertSkill({ id = '', workspace_id = 'default', name = '', description = '', prompt = '', agent = '', mode = '', source = 'db' } = {}) {
    const slug = this.normalizeSkillSlug(id || name);
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt || cleanPrompt.length > 128 * 1024) throw statusError(400, 'Skill prompt is required (<= 128 KB)');
    const cleanDesc = String(description || '').trim().slice(0, 200) ||
      (cleanPrompt.split('\n').find((l) => l.trim()) || '').replace(/^#+\s*/, '').trim().slice(0, 160);
    const cleanWs = normWsId(workspace_id);
    const cleanAgent = agent ? normalizeAgent(agent, this.aliases) || String(agent).trim().slice(0, 48) : '';
    const ts = nowIso();
    this._stmt(`
      INSERT INTO skills (id, workspace_id, name, description, prompt, agent, mode, source, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(workspace_id, id) DO UPDATE SET
        name = excluded.name, description = excluded.description, prompt = excluded.prompt,
        agent = excluded.agent, mode = excluded.mode, source = excluded.source, updated_at = excluded.updated_at
    `).run(
      slug, cleanWs, String(name || slug).trim().slice(0, 80), cleanDesc, cleanPrompt,
      cleanAgent, String(mode || '').trim().slice(0, 32), String(source || 'db').trim().slice(0, 32), ts, ts,
    );
    return this.getSkill(slug, cleanWs);
  }

  deleteSkill(id, workspaceId = 'default') {
    const key = String(id || '').trim().toLowerCase();
    return key ? this._stmt('DELETE FROM skills WHERE workspace_id = ? AND id = ?').run(normWsId(workspaceId), key).changes > 0 : false;
  }

  // ---------------- v3.0 Automations & Runs ----------------

  hydrateAutomation(r) {
    if (!r) return null;
    const needsReview = r.trigger_type === 'cron' && Boolean(r.enabled) && !r.schedule_confirmed;
    const wsId = r.workspace_id || 'default';
    const cwd = r._workspace_cwd !== undefined ? r._workspace_cwd || '' : this.getWorkspace(wsId)?.cwd || '';
    return {
      id: r.id, workspace_id: wsId, name: r.name, trigger_type: r.trigger_type, trigger_kind: r.trigger_type,
      cron_expr: r.cron_expr || '', watch_glob: r.watch_glob || '', watch_cwd: cwd, cwd,
      hook_event: r.hook_event || '', action_type: r.action_type,
      action_kind: r.action_type === 'script' ? 'command' : r.action_type,
      channel: r.channel || (wsId === 'default' ? 'general' : `${wsId}__general`),
      agent_id: r.agent_id || '', agent: r.agent_id || '', model: r.model || '',
      prompt: r.prompt || '', command: r.command || '', worktree: Boolean(r.worktree),
      max_retries: Number(r.max_retries || 0), enabled: Boolean(r.enabled) && !needsReview,
      schedule_review_required: needsReview, last_run_at: r.last_run_at || null,
      next_run_at: r.next_run_at || null, created_at: r.created_at || null, updated_at: r.updated_at || null,
    };
  }

  #automationSelectSql(whereSql = '', orderBy = '') {
    return `
      SELECT a.*, COALESCE(w.cwd, '') AS _workspace_cwd
      FROM automations a LEFT JOIN workspaces w ON w.id = COALESCE(NULLIF(a.workspace_id, ''), 'default')
      ${whereSql} ${orderBy}
    `;
  }

  listAutomations({ workspace_id = null, enabledOnly = false } = {}) {
    const w = createWhere();
    w.eq('a.workspace_id', normWsFilter(workspace_id));
    if (enabledOnly) w.conds.push("a.enabled = 1 AND (a.trigger_type != 'cron' OR a.schedule_confirmed = 1)");
    return this._stmt(this.#automationSelectSql(w.sql(), 'ORDER BY a.created_at DESC, a.name ASC'))
      .all(...w.params).map((r) => this.hydrateAutomation(r));
  }

  getAutomation(id) {
    return this.hydrateAutomation(this._stmt(this.#automationSelectSql('WHERE a.id = ?')).get(String(id || '').trim()));
  }

  #normalizeAutomationFields(input, existing = null) {
    const name = input.name !== undefined || !existing ? String(input.name || '').trim().slice(0, 120) : existing.name;
    if (!name) throw statusError(400, existing ? 'Automation name cannot be empty' : 'Automation name is required');
    const hasTrig = input.trigger_type !== undefined || input.trigger_kind !== undefined;
    const rawTrigger = existing
      ? (hasTrig ? String(input.trigger_type ?? input.trigger_kind).trim().toLowerCase() : existing.trigger_type)
      : String(input.trigger_type || input.trigger_kind || input.type || 'cron').trim().toLowerCase();
    if (!AUTOMATION_TRIGGERS.includes(rawTrigger)) throw statusError(400, `trigger_type must be one of: ${AUTOMATION_TRIGGERS.join(', ')}`);
    const hasAct = input.action_type !== undefined || input.action_kind !== undefined;
    const rawAction = existing
      ? (hasAct ? String(input.action_type ?? input.action_kind).trim().toLowerCase() : existing.action_type)
      : String(input.action_type || input.action_kind || (input.command && !input.prompt ? 'command' : 'agent')).trim().toLowerCase();
    const actionType = rawAction === 'script' ? 'command' : rawAction;
    if (actionType !== 'agent' && actionType !== 'command') {
      throw statusError(400, existing ? "action_type must be 'agent' or 'command'" : "action_type must be 'agent' or 'command' (script)");
    }
    const wsId = input.workspace_id !== undefined || !existing ? normWsId(input.workspace_id) : existing.workspace_id;
    const strField = (keys, max, fallback) => {
      for (const k of keys) if (input[k] !== undefined) return String(input[k] ?? '').trim().slice(0, max);
      return fallback;
    };
    const prompt = strField(['prompt'], 32000, existing?.prompt ?? '');
    const command = strField(['command'], 4096, existing?.command ?? '');
    if (!existing && actionType === 'command' && !command) throw statusError(400, 'command is required for No-Agent script/command automations');
    if (!existing && actionType === 'agent' && !prompt) throw statusError(400, 'prompt is required for agent automations');
    const keepPending = Boolean(existing?.schedule_review_required && rawTrigger === 'cron' && input.enabled === undefined);
    return {
      wsId, name, triggerType: rawTrigger,
      cronExpr: strField(['cron_expr', 'cron', 'schedule'], 120, existing?.cron_expr ?? ''),
      watchGlob: strField(['watch_glob', 'glob'], 240, existing?.watch_glob ?? ''),
      hookEvent: strField(['hook_event', 'event'], 64, existing?.hook_event ?? ''),
      actionType,
      channel: input.channel !== undefined
        ? normalizeChannel(input.channel)
        : existing ? existing.channel : (wsId === 'default' ? 'general' : `${wsId}__general`),
      agentId: input.agent_id !== undefined || input.agent !== undefined
        ? normalizeAgent(input.agent_id ?? input.agent ?? '', this.aliases)
        : (existing?.agent_id ?? ''),
      model: strField(['model'], 120, existing?.model ?? ''),
      prompt, command,
      worktree: input.worktree !== undefined ? (input.worktree ? 1 : 0) : (existing?.worktree ? 1 : 0),
      maxRetries: input.max_retries !== undefined ? Math.max(0, Math.min(5, Number(input.max_retries) || 0)) : (existing?.max_retries ?? 0),
      enabled: automationEnabled(input.enabled, existing ? (existing.enabled || keepPending) : true),
      scheduleConfirmed: keepPending ? 0 : 1,
      lastRunAt: input.last_run_at !== undefined ? input.last_run_at : (existing?.last_run_at ?? null),
      nextRunAt: input.next_run_at !== undefined ? input.next_run_at : (existing?.next_run_at ?? null),
    };
  }

  createAutomation(input = {}) {
    const f = this.#normalizeAutomationFields(input);
    const id = input.id && /^[a-z0-9][a-z0-9._-]{1,63}$/i.test(String(input.id).trim())
      ? String(input.id).trim() : `auto_${crypto.randomBytes(6).toString('hex')}`;
    const ts = nowIso();
    this._stmt(`
      INSERT INTO automations (
        id, workspace_id, name, trigger_type, cron_expr, watch_glob, hook_event,
        action_type, channel, agent_id, model, prompt, command, worktree, max_retries,
        enabled, schedule_confirmed, last_run_at, next_run_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?, ?)
    `).run(
      id, f.wsId, f.name, f.triggerType, f.cronExpr, f.watchGlob, f.hookEvent,
      f.actionType, f.channel, f.agentId, f.model, f.prompt, f.command, f.worktree, f.maxRetries,
      f.enabled, f.nextRunAt, ts, ts,
    );
    return this.getAutomation(id);
  }

  updateAutomation(id, patch = {}) {
    const existing = this.getAutomation(id);
    if (!existing) return null;
    const f = this.#normalizeAutomationFields(patch, existing);
    this._stmt(`
      UPDATE automations
      SET workspace_id = ?, name = ?, trigger_type = ?, cron_expr = ?, watch_glob = ?, hook_event = ?,
          action_type = ?, channel = ?, agent_id = ?, model = ?, prompt = ?, command = ?,
          worktree = ?, max_retries = ?, enabled = ?, schedule_confirmed = ?, last_run_at = ?, next_run_at = ?, updated_at = ?
      WHERE id = ?
    `).run(
      f.wsId, f.name, f.triggerType, f.cronExpr, f.watchGlob, f.hookEvent,
      f.actionType, f.channel, f.agentId, f.model, f.prompt, f.command,
      f.worktree, f.maxRetries, f.enabled, f.scheduleConfirmed, f.lastRunAt, f.nextRunAt, nowIso(), existing.id,
    );
    return this.getAutomation(existing.id);
  }

  deleteAutomation(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return false;
    this._stmt('DELETE FROM automation_runs WHERE automation_id = ?').run(cleanId);
    return this._stmt('DELETE FROM automations WHERE id = ?').run(cleanId).changes > 0;
  }

  recordAutomationRun(entry = {}) {
    const automationId = String(entry.automation_id || entry.automationId || '').trim();
    if (!automationId) return null;
    const id = String(entry.id || `arun_${crypto.randomBytes(6).toString('hex')}`);
    const finishedAt = entry.finished_at || entry.finishedAt || nowIso();
    this._stmt(`
      INSERT INTO automation_runs (id, automation_id, status, trigger_source, output, error, message_seq, started_at, finished_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status, output = excluded.output, error = excluded.error,
        message_seq = excluded.message_seq, finished_at = excluded.finished_at
    `).run(
      id, automationId,
      String(entry.status || (entry.ok === false ? 'failed' : 'succeeded')).slice(0, 32),
      String(entry.trigger_source || entry.trigger || 'manual').slice(0, 64),
      String(entry.output || '').slice(0, 32000),
      String(entry.error || '').slice(0, 4000),
      entry.message_seq ?? entry.result?.message_seq ?? null,
      entry.started_at || entry.startedAt || nowIso(),
      finishedAt,
    );
    this._stmt('UPDATE automations SET last_run_at = ?, updated_at = ? WHERE id = ?').run(finishedAt, nowIso(), automationId);
    return this._stmt('SELECT * FROM automation_runs WHERE id = ?').get(id);
  }

  listAutomationRuns({ automation_id = null, workspace_id = null, limit = 50 } = {}) {
    const lim = Math.max(1, Math.min(Math.trunc(Number(limit) || 50), 200));
    const w = createWhere();
    const id = String(automation_id || '').trim();
    if (id) w.eq('r.automation_id', id);
    const ws = normWsFilter(workspace_id);
    if (ws) w.and("a.id IS NOT NULL AND COALESCE(NULLIF(a.workspace_id, ''), 'default') = ?", ws);
    return this._stmt(`
      SELECT r.*, a.name AS automation_name, a.action_type, a.trigger_type, a.channel, a.workspace_id
      FROM automation_runs r LEFT JOIN automations a ON a.id = r.automation_id
      ${w.sql()} ORDER BY r.started_at DESC, r.rowid DESC LIMIT ?
    `).all(...w.params, lim);
  }

  // ---------------- v3.0 Channel Worktree Bindings ----------------

  getChannelWorktree(channel, workspaceId = null) {
    const { ch, wsId } = this.#resolveChannelWs(channel, workspaceId);
    return this._stmt('SELECT * FROM channel_worktrees WHERE workspace_id = ? AND channel = ?').get(wsId, ch) || null;
  }

  setChannelWorktree({ workspace_id = null, channel, worktree_id, worktree_path, branch = '' } = {}) {
    const { ch, wsId } = this.#resolveChannelWs(channel, workspace_id);
    const wtId = String(worktree_id || '').trim();
    const wtPath = String(worktree_path || '').trim();
    if (!wtId || !wtPath) throw statusError(400, 'worktree_id and worktree_path are required');
    this._stmt(`
      INSERT INTO channel_worktrees (workspace_id, channel, worktree_id, worktree_path, branch, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(workspace_id, channel) DO UPDATE SET
        worktree_id = excluded.worktree_id, worktree_path = excluded.worktree_path,
        branch = excluded.branch, updated_at = excluded.updated_at
    `).run(wsId, ch, wtId, wtPath, String(branch || ''), nowIso());
    return this.getChannelWorktree(ch, wsId);
  }

  deleteChannelWorktree(channel, workspaceId = null) {
    const { ch, wsId } = this.#resolveChannelWs(channel, workspaceId);
    return this._stmt('DELETE FROM channel_worktrees WHERE workspace_id = ? AND channel = ?').run(wsId, ch).changes > 0;
  }

  listChannelWorktrees(workspaceId = null) {
    const cleanWs = normWsFilter(workspaceId);
    return cleanWs
      ? this._stmt('SELECT * FROM channel_worktrees WHERE workspace_id = ? ORDER BY updated_at DESC').all(cleanWs)
      : this._stmt('SELECT * FROM channel_worktrees ORDER BY updated_at DESC').all();
  }

  // ---------------- v3.0 Attachments (Non-image code/text/PDF/image files) ----------------

  saveAttachment({ id = '', workspace_id = 'default', filename, mime, size, storage_path, text_preview = '' } = {}) {
    const attId = id || `att_${crypto.randomBytes(8).toString('hex')}`;
    this._stmt(
      'INSERT INTO attachments (id, workspace_id, filename, mime, size, storage_path, text_preview, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      attId, normWsId(workspace_id), String(filename || 'attachment').trim().slice(0, 180),
      String(mime || 'application/octet-stream').trim().slice(0, 120), Math.max(0, Number(size) || 0),
      String(storage_path || ''), String(text_preview || '').slice(0, 8192), nowIso(),
    );
    return this.getAttachment(attId);
  }

  getAttachment(id) {
    const cleanId = String(id || '').trim();
    return cleanId ? this._stmt('SELECT * FROM attachments WHERE id = ?').get(cleanId) || null : null;
  }

  listAttachments(workspaceId = null, limit = 50) {
    const lim = clampLimit(limit, 50, 200);
    const cleanWs = normWsFilter(workspaceId);
    return cleanWs
      ? this._stmt('SELECT * FROM attachments WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?').all(cleanWs, lim)
      : this._stmt('SELECT * FROM attachments ORDER BY created_at DESC LIMIT ?').all(lim);
  }

  // ---------------- v3.0 Channel Fork & Chat Rewind ----------------

  forkChannel(sourceChannel, { up_to_seq = null, name = '', created_by = this.defaultHuman } = {}) {
    const src = this.getChannel(normalizeChannel(sourceChannel));
    if (!src) throw statusError(404, `Channel '${sourceChannel}' not found`);
    const baseDisplay = src.display_name || src.name;
    const rawTarget = String(name || '').trim() || `${baseDisplay}-fork-${crypto.randomBytes(2).toString('hex')}`;
    const created = this.ensureChannel(rawTarget, `Fork of #${baseDisplay}`, created_by, {
      workspace_id: src.workspace_id || 'default',
      kind: 'temp',
      parent_channel: src.name,
    });
    if (created.name === src.name) throw statusError(409, 'Fork channel name must differ from source channel');

    const maxSeq = up_to_seq != null && Number.isFinite(Number(up_to_seq)) ? Number(up_to_seq) : null;
    const rows = maxSeq != null
      ? this._stmt('SELECT * FROM messages WHERE channel = ? AND deleted_at IS NULL AND seq <= ? ORDER BY seq ASC').all(src.name, maxSeq)
      : this._stmt('SELECT * FROM messages WHERE channel = ? AND deleted_at IS NULL ORDER BY seq ASC').all(src.name);

    const seqMap = new Map();
    for (const r of rows) {
      const { screenshot: _s1, screenshots: _s2, ...forkSafeMeta } = safeJsonParse(r.meta_json, {}) || {};
      const posted = this.postMessage({
        channel: created.name, sender: r.sender, to: safeJsonParse(r.to_agents_json, []),
        reply_to: r.reply_to != null ? seqMap.get(Number(r.reply_to)) ?? null : null,
        kind: r.kind, subject: r.subject, body: r.body, files: safeJsonParse(r.files_json, []),
        meta: { ...forkSafeMeta, forked_from_channel: src.name, forked_from_seq: Number(r.seq) },
        created_at: r.created_at, ack_required: Boolean(r.ack_required),
        delivery_mode: r.delivery_mode || 'steer', proposal_status: r.proposal_status || null,
      });
      seqMap.set(Number(r.seq), posted.seq);
    }
    return { ok: true, channel: this.getChannel(created.name), source_channel: src.name, up_to_seq: maxSeq, copied_messages: rows.length };
  }

  rewindChannelMessages(channel, upToSeq) {
    const ch = normalizeChannel(channel);
    const numSeq = Number(upToSeq);
    if (!Number.isInteger(numSeq) || numSeq < 0) throw statusError(400, 'up_to_seq must be a non-negative integer');
    const rows = this._stmt('SELECT seq, sender, body FROM messages WHERE channel = ? AND deleted_at IS NULL AND seq > ? ORDER BY seq ASC').all(ch, numSeq);
    const firstUserMsg = rows.find((r) => r.sender === this.defaultHuman) || rows[0] || null;
    if (rows.length > 0) {
      const cachePaths = rows.flatMap((r) => this.screenshotCachePaths(Number(r.seq)));
      this._stmt('UPDATE messages SET deleted_at = ?, pinned = 0 WHERE channel = ? AND deleted_at IS NULL AND seq > ?').run(nowIso(), ch, numSeq);
      this.removeScreenshotCache(cachePaths, { bestEffort: true });
    }
    return {
      ok: true, channel: ch, up_to_seq: numSeq, removed_count: rows.length,
      removed_seqs: rows.map((r) => Number(r.seq)),
      reverted_prompt: firstUserMsg ? String(firstUserMsg.body || '') : '',
    };
  }

  // ---------------- v3.0 Opt-In Telegram Bridge Config (OFF by default) ----------------

  getTelegramConfig() {
    const defaults = {
      enabled: false, allowed_chat_ids: [], default_channel: 'general', default_agent: '',
      poll_timeout_sec: 25, last_update_id: 0, has_token_hint: false,
    };
    const saved = this.#getJsonMeta('telegram_bridge_config', null);
    if (!saved || typeof saved !== 'object') return defaults;
    return {
      enabled: Boolean(saved.enabled),
      allowed_chat_ids: Array.isArray(saved.allowed_chat_ids)
        ? [...new Set(saved.allowed_chat_ids.map((x) => String(x || '').trim()).filter((x) => /^-?\d{1,32}$/.test(x)))]
        : [],
      default_channel: normalizeChannel(saved.default_channel || 'general'),
      default_agent: saved.default_agent ? normalizeAgent(saved.default_agent, this.aliases) : '',
      poll_timeout_sec: clampLimit(saved.poll_timeout_sec, 25, 50, 5),
      last_update_id: Math.max(0, Number(saved.last_update_id) || 0),
      has_token_hint: Boolean(saved.has_token_hint),
    };
  }

  saveTelegramConfig(input = {}) {
    const cur = this.getTelegramConfig();
    const rawIds = input.allowed_chat_ids !== undefined ? input.allowed_chat_ids
      : input.allowedChatIds !== undefined ? input.allowedChatIds : cur.allowed_chat_ids;
    const list = Array.isArray(rawIds) ? rawIds : typeof rawIds === 'string' && rawIds.trim() ? rawIds.split(/[,\s]+/) : [];
    const allowedChatIds = [...new Set(list.map((x) => String(x || '').trim()).filter(Boolean).map((x) => {
      if (!/^-?\d{1,32}$/.test(x)) throw statusError(400, `Invalid Telegram chat id '${x}' (expected numeric chat id)`);
      return x;
    }))];
    this.#setMeta('telegram_bridge_config', JSON.stringify({
      enabled: input.enabled !== undefined ? Boolean(input.enabled) : cur.enabled,
      allowed_chat_ids: allowedChatIds,
      default_channel: input.default_channel !== undefined || input.defaultChannel !== undefined || input.channel !== undefined
        ? normalizeChannel(input.default_channel ?? input.defaultChannel ?? input.channel ?? 'general')
        : cur.default_channel,
      default_agent: input.default_agent !== undefined || input.defaultAgent !== undefined
        ? normalizeAgent(input.default_agent ?? input.defaultAgent ?? '', this.aliases)
        : cur.default_agent,
      poll_timeout_sec: input.poll_timeout_sec !== undefined ? clampLimit(input.poll_timeout_sec, 25, 50, 5) : cur.poll_timeout_sec,
      last_update_id: input.last_update_id !== undefined ? Math.max(0, Number(input.last_update_id) || 0) : cur.last_update_id,
      has_token_hint: input.has_token_hint !== undefined ? Boolean(input.has_token_hint) : cur.has_token_hint,
    }));
    return this.getTelegramConfig();
  }
}

export function extractReplayCsp(html) {
  const m = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/i.exec(String(html || ''));
  if (m) return `${m[1]}; frame-ancestors 'none'`;
  return "default-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
}
