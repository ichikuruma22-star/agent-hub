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
export const USER_PROFILE_CHAR_CAP = 1500;
export const WORKSPACE_MEMORY_CHAR_CAP = 2500;
export const SOUL_PROFILE_CHAR_CAP = 4000;
const HUMAN_INVITE_HANDLE_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/i;
const HUMAN_INVITE_TOKEN_RE = /^ahinv_[a-f0-9]{20,120}$/i;
const RESERVED_HUMAN_INVITE_HANDLES = new Set(['human', 'owner', 'system', 'all', 'admin', 'everyone', 'here', 'bot']);
export const DEFAULT_FILE_LEASE_TTL_MINUTES = 60;
export const LEASE_RENEW_FLOOR_MINUTES = 30;
const LIVE_LEASE_AGENT_STATUSES = new Set(['online', 'working', 'busy', 'waiting', 'listening']);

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

function hasGlobMeta(p) {
  return GLOB_META_RE.test(p);
}

function staticDirPrefix(pattern) {
  const parts = pattern.split('/');
  const kept = [];
  for (const seg of parts) {
    if (hasGlobMeta(seg)) break;
    kept.push(seg);
  }
  return kept.join('/');
}

function literalFileExt(pattern) {
  const last = pattern.split('/').pop() || '';
  if (!last || last === '**') return '';
  const m = /\.([a-zA-Z0-9_-]+)$/.exec(last);
  if (!m) return '';
  return `.${m[1].toLowerCase()}`;
}

function normDriveCase(p) {
  return /^[A-Z]:\//.test(p) ? `${p[0].toLowerCase()}${p.slice(1)}` : p;
}

export function pathMatchesLeasePattern(rawPath, rawPattern) {
  const target = normDriveCase(normalizeLeasePath(rawPath));
  const pattern = normDriveCase(normalizeLeasePath(rawPattern));
  if (!target || !pattern) return false;
  if (target === pattern) return true;
  if (!hasGlobMeta(pattern)) {
    return target.startsWith(`${pattern}/`);
  }
  if (pattern === '**' || pattern === '**/*') return true;
  if (pattern.endsWith('/**')) {
    const base = pattern.slice(0, -3);
    if (!base || target === base || target.startsWith(`${base}/`)) return true;
  }
  try {
    if (typeof path.posix.matchesGlob === 'function' && path.posix.matchesGlob(target, pattern)) {
      return true;
    }
    if (typeof path.matchesGlob === 'function' && path.matchesGlob(target, pattern)) {
      return true;
    }
  } catch {
    /* ignore malformed glob */
  }
  return false;
}

export function leasePatternsOverlap(rawA, rawB) {
  const a = normDriveCase(normalizeLeasePath(rawA));
  const b = normDriveCase(normalizeLeasePath(rawB));
  if (!a || !b) return false;
  if (a === b) return true;
  const globA = hasGlobMeta(a);
  const globB = hasGlobMeta(b);

  if (!globA && !globB) {
    return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
  }
  if (globA !== globB) {
    const concrete = globA ? b : a;
    const glob = globA ? a : b;
    if (pathMatchesLeasePattern(concrete, glob)) return true;
    if (glob === '**' || glob === '**/*') return true;
    const gPrefix = staticDirPrefix(glob);
    if (gPrefix && (gPrefix === concrete || gPrefix.startsWith(`${concrete}/`))) return true;
    const extC = literalFileExt(concrete);
    const extG = literalFileExt(glob);
    if (extC && extG && extC !== extG) return false;
    const cSegs = concrete.split('/');
    const gSegs = glob.split('/');
    if (glob.includes('**')) {
      const firstDeep = gSegs.indexOf('**');
      const limit = Math.min(cSegs.length, firstDeep);
      for (let i = 0; i < limit; i++) {
        if (!pathMatchesLeasePattern(cSegs[i], gSegs[i])) return false;
      }
      return true;
    }
    if (cSegs.length >= gSegs.length) return false;
    for (let i = 0; i < cSegs.length; i++) {
      if (!pathMatchesLeasePattern(cSegs[i], gSegs[i])) return false;
    }
    return true;
  }

  // Both are globs
  if (pathMatchesLeasePattern(a, b) || pathMatchesLeasePattern(b, a)) return true;
  const prefA = staticDirPrefix(a);
  const prefB = staticDirPrefix(b);
  const aCoversB = !prefA || prefB === prefA || prefB.startsWith(`${prefA}/`);
  const bCoversA = !prefB || prefA === prefB || prefA.startsWith(`${prefB}/`);
  if (!aCoversB && !bCoversA) return false;

  const hasDeepA = a.includes('**');
  const hasDeepB = b.includes('**');
  if (!hasDeepA && !hasDeepB && a.split('/').length !== b.split('/').length) {
    return false;
  }
  const extA = literalFileExt(a);
  const extB = literalFileExt(b);
  if (extA && extB && extA !== extB) return false;

  return true;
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

function escapeHtmlText(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeEmbedJson(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function safeJsonParse(str, fallback) {
  if (!str) return fallback;
  if (str === '[]') return [];
  if (str === '{}') return {};
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

/**
 * Sanitize free-form user search text into a safe FTS5 MATCH expression.
 * Quotes every token so punctuation (e.g. C++, #191, E:\path, foo:bar) never throws FTS5 syntax errors.
 */
export function buildSafeFtsQuery(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  const tokens = raw
    .split(/\s+/)
    .map((t) => t.replace(/"/g, '').trim())
    .filter(Boolean)
    .slice(0, 12);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"*`).join(' AND ');
}

function safeJson(s, dflt) {
  try {
    return JSON.parse(s);
  } catch {
    return dflt;
  }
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

const HUB_SCHEMA_VERSION = 4202;

export class HubDB {
  constructor(dbPath, options = {}) {
    if (dbPath && dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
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
      try {
        this.db.exec('PRAGMA mmap_size = 134217728;');
      } catch {
        /* mmap may be unavailable on some filesystems or sandboxed environments */
      }
    }
    this.db.exec('PRAGMA temp_store = MEMORY;');
    this.db.exec('PRAGMA cache_size = -16000;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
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
      try {
        this.db.close();
      } catch {
        /* ignore close failure on init error */
      }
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

  close() {
    this._stmts.clear();
    if (this.dbPath && this.dbPath !== ':memory:') {
      try {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {
        /* ignore if another reader holds a lock during shutdown */
      }
    }
    this.db.close();
  }

  hasColumn(table, col) {
    if (this._tableColsCache) {
      let set = this._tableColsCache.get(table);
      if (!set) {
        const cols = this.db.prepare(`PRAGMA table_info(${table})`).all();
        set = new Set(cols.map((c) => c.name));
        this._tableColsCache.set(table, set);
      }
      return set.has(col);
    }
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all();
    return cols.some((c) => c.name === col);
  }

  addColumnIfMissing(table, col, ddl) {
    if (!this.hasColumn(table, col)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl};`);
      if (this._tableColsCache) {
        const set = this._tableColsCache.get(table);
        if (set) set.add(col);
      }
    }
  }

  migrate() {
    const curVer = Number(this.db.prepare('PRAGMA user_version').get()?.user_version || 0);
    if (curVer === HUB_SCHEMA_VERSION) {
      const schemaVer = Number(this.db.prepare('PRAGMA schema_version').get()?.schema_version || 0);
      let fastOk = false;
      try {
        const metaRows = this.db
          .prepare("SELECT key, value FROM hub_meta WHERE key IN ('deliveries_v1', 'mentions_text_v1', 'schema_ver_v4202')")
          .all();
        const metaMap = new Map(metaRows.map((r) => [r.key, r.value]));
        if (Number(metaMap.get('schema_ver_v4202')) === schemaVer) {
          const existingTables = this.db
            .prepare(
              `SELECT name FROM sqlite_master WHERE type = 'table'
               AND name IN ('messages_fts', 'messages_trigram_fts', 'agent_memory_fts', 'runner_runs',
                 'channel_members', 'channel_worktrees', 'pending_relays', 'automations',
                 'agent_memory', 'channel_stats', 'thread_index', 'runner_turn_events', 'runner_approvals')`,
            )
            .all();
          for (const r of existingTables) this._knownTables.add(r.name);
          this.ftsAvailable = this._knownTables.has('messages_fts');
          this.trigramFtsAvailable = this._knownTables.has('messages_trigram_fts');
          this.memoryFts = this._knownTables.has('agent_memory_fts');
          if (!metaMap.has('deliveries_v1')) this.migrateDeliveries();
          if (!metaMap.has('mentions_text_v1')) this.migrateMentionsText();
          if (this._knownTables.has('runner_runs')) {
            const hasNewIdx = this.db
              .prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_runner_runs_started'")
              .get();
            if (!hasNewIdx) this.ensureRunnerRunIndexes();
            const needsPrune = this.db
              .prepare("SELECT 1 FROM runner_runs WHERE status NOT IN ('queued', 'running', 'awaiting_approval') LIMIT 1 OFFSET 100")
              .get();
            if (needsPrune) this.pruneRunnerRuns();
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
      const finalSchemaVer = Number(this.db.prepare('PRAGMA schema_version').get()?.schema_version || 0);
      this.db
        .prepare("INSERT INTO hub_meta (key, value) VALUES ('schema_ver_v4202', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .run(String(finalSchemaVer));
    } finally {
      this._tableColsCache = null;
      this._stmts.clear();
    }
  }

  #runFullMigrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'idle',
        focus TEXT NOT NULL DEFAULT '',
        color TEXT NOT NULL DEFAULT '',
        client TEXT NOT NULL DEFAULT '',
        last_seen TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        cwd TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS channels (
        name TEXT PRIMARY KEY,
        topic TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT 'system',
        created_at TEXT NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0,
        workspace_id TEXT NOT NULL DEFAULT 'default',
        display_name TEXT NOT NULL DEFAULT '',
        members_restricted INTEGER NOT NULL DEFAULT 0,
        relay_mode TEXT NOT NULL DEFAULT 'auto'
      );

      CREATE TABLE IF NOT EXISTS messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        channel TEXT NOT NULL,
        sender TEXT NOT NULL,
        to_agents_json TEXT NOT NULL DEFAULT '[]',
        mentions_json TEXT NOT NULL DEFAULT '[]',
        reply_to INTEGER,
        kind TEXT NOT NULL DEFAULT 'chat',
        subject TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL,
        files_json TEXT NOT NULL DEFAULT '[]',
        meta_json TEXT NOT NULL DEFAULT '{}',
        pinned INTEGER NOT NULL DEFAULT 0,
        edited_at TEXT,
        deleted_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_messages_channel_seq ON messages(channel, seq);
      CREATE TABLE IF NOT EXISTS message_screenshots (
        seq INTEGER PRIMARY KEY REFERENCES messages(seq) ON DELETE CASCADE,
        mime TEXT NOT NULL,
        image BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS message_screenshot_items (
        seq INTEGER NOT NULL REFERENCES message_screenshots(seq) ON DELETE CASCADE,
        position INTEGER NOT NULL CHECK (position > 0),
        mime TEXT NOT NULL,
        image BLOB NOT NULL,
        PRIMARY KEY (seq, position)
      );
      CREATE VIEW IF NOT EXISTS all_message_screenshots AS
        SELECT seq, 0 AS position, mime, image FROM message_screenshots
        UNION ALL SELECT seq, position, mime, image FROM message_screenshot_items;
      CREATE INDEX IF NOT EXISTS idx_messages_sender_seq ON messages(sender, seq);
      CREATE INDEX IF NOT EXISTS idx_messages_reply_to ON messages(reply_to);
      CREATE INDEX IF NOT EXISTS idx_messages_reply_to_seq ON messages(reply_to, seq);
      CREATE INDEX IF NOT EXISTS idx_messages_channel_deleted_seq ON messages(channel, deleted_at, seq);
      CREATE INDEX IF NOT EXISTS idx_messages_pinned ON messages(channel, pinned, seq);

      CREATE TABLE IF NOT EXISTS message_mentions (
        seq INTEGER NOT NULL,
        agent_id TEXT NOT NULL,
        PRIMARY KEY (seq, agent_id)
      );

      CREATE INDEX IF NOT EXISTS idx_message_mentions_agent_seq ON message_mentions(agent_id, seq);

      CREATE TABLE IF NOT EXISTS message_reactions (
        seq INTEGER NOT NULL,
        agent_id TEXT NOT NULL,
        reaction TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (seq, agent_id, reaction)
      );

      CREATE INDEX IF NOT EXISTS idx_message_reactions_seq ON message_reactions(seq);

      CREATE TABLE IF NOT EXISTS agent_cursors (
        agent_id TEXT PRIMARY KEY,
        last_read_seq INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS channel_cursors (
        agent_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        last_read_seq INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (agent_id, channel)
      );

      CREATE TABLE IF NOT EXISTS claims (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scope_key TEXT NOT NULL,
        contest TEXT NOT NULL DEFAULT '',
        target TEXT NOT NULL,
        owner TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        summary TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        expires_at TEXT,
        workspace_id TEXT NOT NULL DEFAULT 'default',
        worktree TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(workspace_id, scope_key)
      );

      CREATE INDEX IF NOT EXISTS idx_claims_status_contest ON claims(status, contest);

      CREATE TABLE IF NOT EXISTS findings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        dedupe_key TEXT,
        contest TEXT NOT NULL,
        ext_id TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'note',
        title TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'info',
        status TEXT NOT NULL DEFAULT 'draft',
        owner TEXT NOT NULL DEFAULT '',
        root_cause TEXT NOT NULL DEFAULT '',
        files_json TEXT NOT NULL DEFAULT '[]',
        tags_json TEXT NOT NULL DEFAULT '[]',
        prior_art_checked TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        workspace_id TEXT NOT NULL DEFAULT 'default',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(workspace_id, dedupe_key)
      );

      CREATE INDEX IF NOT EXISTS idx_findings_contest_status ON findings(contest, status);

      CREATE TABLE IF NOT EXISTS bridge_files (
        filename TEXT PRIMARY KEY,
        direction TEXT NOT NULL,
        hub_seq INTEGER,
        imported_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS participant_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_id TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        token_prefix TEXT NOT NULL DEFAULT '',
        token_hash TEXT NOT NULL UNIQUE,
        created_by TEXT NOT NULL DEFAULT 'human',
        created_at TEXT NOT NULL,
        last_used_at TEXT,
        revoked_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_participant_tokens_agent ON participant_tokens(agent_id, revoked_at);
      CREATE INDEX IF NOT EXISTS idx_participant_tokens_hash ON participant_tokens(token_hash);

      CREATE TABLE IF NOT EXISTS shared_secrets (
        name TEXT PRIMARY KEY,
        description TEXT NOT NULL DEFAULT '',
        allowed_agents_json TEXT NOT NULL DEFAULT '[]',
        created_by TEXT NOT NULL DEFAULT 'human',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        read_count INTEGER NOT NULL DEFAULT 0,
        last_read_by TEXT,
        last_read_at TEXT
      );

      CREATE TABLE IF NOT EXISTS secret_access_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        agent TEXT NOT NULL,
        action TEXT NOT NULL,
        at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_secret_access_name_at ON secret_access_log(name, at DESC);

      CREATE TABLE IF NOT EXISTS runner_usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id TEXT NOT NULL DEFAULT 'default',
        agent_id TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        turn_ok INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_runner_usage_ws_agent ON runner_usage(workspace_id, agent_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_runner_usage_agent ON runner_usage(agent_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_runner_usage_created ON runner_usage(created_at);
    `);

    // Safe additive migrations for pre-existing v1 databases
    this.addColumnIfMissing('agents', 'color', "TEXT NOT NULL DEFAULT ''");
    this.addColumnIfMissing('agents', 'client', "TEXT NOT NULL DEFAULT ''");
    this.addColumnIfMissing('channels', 'archived', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumnIfMissing('channels', 'workspace_id', "TEXT NOT NULL DEFAULT 'default'");
    this.addColumnIfMissing('channels', 'display_name', "TEXT NOT NULL DEFAULT ''");
    this.addColumnIfMissing('channels', 'members_restricted', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumnIfMissing('channels', 'relay_mode', "TEXT NOT NULL DEFAULT 'auto'");
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_channels_workspace ON channels(workspace_id, name);');
    this.addColumnIfMissing('messages', 'pinned', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumnIfMissing('messages', 'edited_at', 'TEXT');
    this.addColumnIfMissing('messages', 'deleted_at', 'TEXT');
    this.addColumnIfMissing('messages', 'ack_required', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumnIfMissing('messages', 'delivery_mode', "TEXT NOT NULL DEFAULT 'steer'");
    this.addColumnIfMissing('messages', 'proposal_status', 'TEXT');
    this.addColumnIfMissing('messages', 'proposal_decided_by', 'TEXT');
    this.addColumnIfMissing('messages', 'proposal_decision_note', 'TEXT');
    this.addColumnIfMissing('messages', 'proposal_decided_at', 'TEXT');
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_messages_proposal ON messages(kind, proposal_status);
      CREATE INDEX IF NOT EXISTS idx_messages_ack ON messages(ack_required);
      CREATE INDEX IF NOT EXISTS idx_message_reactions_seq_created
        ON message_reactions(seq, created_at, agent_id, reaction);
      CREATE TABLE IF NOT EXISTS message_acks (
        seq INTEGER NOT NULL,
        agent_id TEXT NOT NULL,
        acked_at TEXT NOT NULL,
        PRIMARY KEY (seq, agent_id)
      );
      CREATE INDEX IF NOT EXISTS idx_message_acks_seq ON message_acks(seq);
      CREATE INDEX IF NOT EXISTS idx_message_acks_seq_at ON message_acks(seq, acked_at, agent_id);
    `);
    this.db.exec(`CREATE TRIGGER IF NOT EXISTS remove_deleted_screenshot AFTER UPDATE OF deleted_at ON messages
      WHEN NEW.deleted_at IS NOT NULL BEGIN DELETE FROM message_screenshots WHERE seq = NEW.seq; END;`);
    this.addColumnIfMissing('claims', 'expires_at', 'TEXT');
    this.addColumnIfMissing('claims', 'file_path', "TEXT NOT NULL DEFAULT ''");
    this.addColumnIfMissing('claims', 'content_hash', "TEXT NOT NULL DEFAULT ''");
    this.addColumnIfMissing('claims', 'workspace_id', "TEXT NOT NULL DEFAULT 'default'");
    this.addColumnIfMissing('claims', 'paths_json', "TEXT NOT NULL DEFAULT '[]'");
    this.addColumnIfMissing('claims', 'mode', "TEXT NOT NULL DEFAULT 'exclusive'");
    this.addColumnIfMissing('claims', 'depends_on_json', "TEXT NOT NULL DEFAULT '[]'");
    this.addColumnIfMissing('claims', 'priority', "TEXT NOT NULL DEFAULT 'medium'");
    this.addColumnIfMissing('claims', 'worktree', "TEXT NOT NULL DEFAULT ''");
    this.addColumnIfMissing('findings', 'kind', "TEXT NOT NULL DEFAULT 'note'");
    this.addColumnIfMissing('findings', 'tags_json', "TEXT NOT NULL DEFAULT '[]'");
    this.addColumnIfMissing('findings', 'workspace_id', "TEXT NOT NULL DEFAULT 'default'");
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_claims_workspace_status ON claims(workspace_id, status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_claims_contest ON claims(contest) WHERE contest != '';
      CREATE INDEX IF NOT EXISTS idx_findings_workspace_status ON findings(workspace_id, status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_findings_contest ON findings(contest) WHERE contest != '';
      CREATE INDEX IF NOT EXISTS idx_messages_pending_proposals
        ON messages(seq DESC, channel)
        WHERE deleted_at IS NULL AND kind = 'proposal' AND (proposal_status IS NULL OR proposal_status = 'pending');
      CREATE INDEX IF NOT EXISTS idx_messages_ack_active
        ON messages(seq DESC, channel)
        WHERE deleted_at IS NULL AND ack_required = 1;
      CREATE INDEX IF NOT EXISTS idx_messages_blind_sealed_round
        ON messages(seq DESC, channel)
        WHERE deleted_at IS NULL AND instr(meta_json, '"blind_round"') > 0 AND json_valid(meta_json) AND json_extract(meta_json, '$.blind_round.status') = 'sealed';
      CREATE INDEX IF NOT EXISTS idx_messages_blind_sealed_ch
        ON messages(channel, seq DESC)
        WHERE deleted_at IS NULL AND instr(meta_json, '"blind_round"') > 0 AND json_valid(meta_json) AND json_extract(meta_json, '$.blind_round.status') = 'sealed';
      CREATE INDEX IF NOT EXISTS idx_messages_blind_round_id
        ON messages(json_extract(meta_json, '$.blind_round.id'), seq ASC)
        WHERE deleted_at IS NULL AND instr(meta_json, '"blind_round"') > 0 AND json_valid(meta_json) AND json_extract(meta_json, '$.blind_round.id') IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_messages_blind_reply_round_id
        ON messages(json_extract(meta_json, '$.blind_round_id'), seq ASC)
        WHERE deleted_at IS NULL AND instr(meta_json, '"blind_round_id"') > 0 AND json_valid(meta_json) AND json_extract(meta_json, '$.blind_round_id') IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_runner_usage_ws_agg
        ON runner_usage(workspace_id, agent_id, model, provider, cost_usd, input_tokens, output_tokens);
      CREATE INDEX IF NOT EXISTS idx_runner_usage_agg
        ON runner_usage(agent_id, model, provider, cost_usd, input_tokens, output_tokens);
    `);
    this.migrateFindingsWorkspaceScope();
    const defaultTs = nowIso();
    this.db.prepare(`
      INSERT OR IGNORE INTO workspaces (id, name, cwd, description, created_at, updated_at, archived)
      VALUES ('default', 'Default', '', 'Primary local room', ?, ?, 0)
    `).run(defaultTs, defaultTs);

    // Backfill message_mentions if migrating an existing DB that has messages but no index rows
    const hasMessages = Boolean(this.db.prepare('SELECT 1 FROM messages LIMIT 1').get());
    const hasMentionIndex = hasMessages && Boolean(this.db.prepare('SELECT 1 FROM message_mentions LIMIT 1').get());
    if (hasMessages && !hasMentionIndex) {
      const rows = this.db.prepare('SELECT seq, to_agents_json, mentions_json, meta_json FROM messages').all();
      const ins = this.db.prepare('INSERT OR IGNORE INTO message_mentions (seq, agent_id) VALUES (?, ?)');
      for (const r of rows) {
        const set = new Set([
          ...safeJsonParse(r.mentions_json, []),
          ...safeJsonParse(r.to_agents_json, []),
        ]);
        const meta = safeJsonParse(r.meta_json, {});
        if (meta?.mention_all) set.add('*');
        for (const a of set) ins.run(r.seq, a);
      }
    }

    // Initialize FTS5 full-text indexes for messages & findings
    try {
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
          subject, body, files_json, sender, channel,
          content='messages',
          content_rowid='seq',
          tokenize='unicode61'
        );

        CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages BEGIN
          INSERT INTO messages_fts(rowid, subject, body, files_json, sender, channel)
          VALUES (new.seq, new.subject, new.body, new.files_json, new.sender, new.channel);
        END;

        CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
          INSERT INTO messages_fts(messages_fts, rowid, subject, body, files_json, sender, channel)
          VALUES ('delete', old.seq, old.subject, old.body, old.files_json, old.sender, old.channel);
        END;

        CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE ON messages BEGIN
          INSERT INTO messages_fts(messages_fts, rowid, subject, body, files_json, sender, channel)
          VALUES ('delete', old.seq, old.subject, old.body, old.files_json, old.sender, old.channel);
          INSERT INTO messages_fts(rowid, subject, body, files_json, sender, channel)
          VALUES (new.seq, new.subject, new.body, new.files_json, new.sender, new.channel);
        END;

        CREATE VIRTUAL TABLE IF NOT EXISTS findings_fts USING fts5(
          title, root_cause, notes, ext_id, contest, prior_art_checked, files_json, tags_json,
          content='findings',
          content_rowid='id',
          tokenize='unicode61'
        );

        CREATE TRIGGER IF NOT EXISTS findings_fts_ai AFTER INSERT ON findings BEGIN
          INSERT INTO findings_fts(rowid, title, root_cause, notes, ext_id, contest, prior_art_checked, files_json, tags_json)
          VALUES (new.id, new.title, new.root_cause, new.notes, new.ext_id, new.contest, new.prior_art_checked, new.files_json, new.tags_json);
        END;

        CREATE TRIGGER IF NOT EXISTS findings_fts_ad AFTER DELETE ON findings BEGIN
          INSERT INTO findings_fts(findings_fts, rowid, title, root_cause, notes, ext_id, contest, prior_art_checked, files_json, tags_json)
          VALUES ('delete', old.id, old.title, old.root_cause, old.notes, old.ext_id, old.contest, old.prior_art_checked, old.files_json, old.tags_json);
        END;

        CREATE TRIGGER IF NOT EXISTS findings_fts_au AFTER UPDATE ON findings BEGIN
          INSERT INTO findings_fts(findings_fts, rowid, title, root_cause, notes, ext_id, contest, prior_art_checked, files_json, tags_json)
          VALUES ('delete', old.id, old.title, old.root_cause, old.notes, old.ext_id, old.contest, old.prior_art_checked, old.files_json, old.tags_json);
          INSERT INTO findings_fts(rowid, title, root_cause, notes, ext_id, contest, prior_art_checked, files_json, tags_json)
          VALUES (new.id, new.title, new.root_cause, new.notes, new.ext_id, new.contest, new.prior_art_checked, new.files_json, new.tags_json);
        END;
      `);

      // Rebuild FTS index if messages exist but FTS docsize is empty (e.g. upgraded DB)
      const hasFtsDocs = hasMessages && Boolean(this.db.prepare('SELECT 1 FROM messages_fts_docsize LIMIT 1').get());
      if (hasMessages && !hasFtsDocs) {
        this.db.exec("INSERT INTO messages_fts(messages_fts) VALUES ('rebuild');");
      }
      const hasFindings = Boolean(this.db.prepare('SELECT 1 FROM findings LIMIT 1').get());
      const hasFindingsFtsDocs = hasFindings && Boolean(this.db.prepare('SELECT 1 FROM findings_fts_docsize LIMIT 1').get());
      if (hasFindings && !hasFindingsFtsDocs) {
        this.db.exec("INSERT INTO findings_fts(findings_fts) VALUES ('rebuild');");
      }
      this.ftsAvailable = true;
    } catch {
      this.ftsAvailable = false;
    }

    // Initialize FTS5 trigram index for O(log N) exact substring search in listThreads & LIKE fallbacks
    try {
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS messages_trigram_fts USING fts5(
          subject, body, files_json, sender,
          content='messages',
          content_rowid='seq',
          tokenize='trigram'
        );

        CREATE TRIGGER IF NOT EXISTS messages_trigram_fts_ai AFTER INSERT ON messages BEGIN
          INSERT INTO messages_trigram_fts(rowid, subject, body, files_json, sender)
          VALUES (new.seq, new.subject, new.body, new.files_json, new.sender);
        END;

        CREATE TRIGGER IF NOT EXISTS messages_trigram_fts_ad AFTER DELETE ON messages BEGIN
          INSERT INTO messages_trigram_fts(messages_trigram_fts, rowid, subject, body, files_json, sender)
          VALUES ('delete', old.seq, old.subject, old.body, old.files_json, old.sender);
        END;

        CREATE TRIGGER IF NOT EXISTS messages_trigram_fts_au AFTER UPDATE OF subject, body, files_json, sender ON messages BEGIN
          INSERT INTO messages_trigram_fts(messages_trigram_fts, rowid, subject, body, files_json, sender)
          VALUES ('delete', old.seq, old.subject, old.body, old.files_json, old.sender);
          INSERT INTO messages_trigram_fts(rowid, subject, body, files_json, sender)
          VALUES (new.seq, new.subject, new.body, new.files_json, new.sender);
        END;
      `);
      const hasTriDocs = hasMessages && Boolean(this.db.prepare('SELECT 1 FROM messages_trigram_fts_docsize LIMIT 1').get());
      if (hasMessages && !hasTriDocs) {
        this.db.exec("INSERT INTO messages_trigram_fts(messages_trigram_fts) VALUES ('rebuild');");
      }
      this.trigramFtsAvailable = true;
    } catch {
      this.trigramFtsAvailable = false;
    }

    // Trigger-maintained O(channels) aggregates for listChannels / listWorkspaces / getTotalMessageCount
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS channel_stats (
        channel TEXT PRIMARY KEY,
        message_count INTEGER NOT NULL DEFAULT 0,
        pinned_count INTEGER NOT NULL DEFAULT 0,
        last_seq INTEGER NOT NULL DEFAULT 0,
        last_message_at TEXT
      );

      CREATE TRIGGER IF NOT EXISTS channel_stats_ai AFTER INSERT ON messages
      WHEN NEW.deleted_at IS NULL BEGIN
        INSERT INTO channel_stats (channel, message_count, pinned_count, last_seq, last_message_at)
        VALUES (NEW.channel, 1, CASE WHEN NEW.pinned = 1 THEN 1 ELSE 0 END, NEW.seq, NEW.created_at)
        ON CONFLICT(channel) DO UPDATE SET
          message_count = message_count + 1,
          pinned_count = pinned_count + (CASE WHEN NEW.pinned = 1 THEN 1 ELSE 0 END),
          last_seq = MAX(last_seq, excluded.last_seq),
          last_message_at = CASE
            WHEN last_message_at IS NULL OR excluded.last_message_at > last_message_at THEN excluded.last_message_at
            ELSE last_message_at
          END;
      END;

      CREATE TRIGGER IF NOT EXISTS channel_stats_ad AFTER DELETE ON messages
      WHEN OLD.deleted_at IS NULL BEGIN
        UPDATE channel_stats SET
          message_count = MAX(0, message_count - 1),
          pinned_count = MAX(0, pinned_count - (CASE WHEN OLD.pinned = 1 THEN 1 ELSE 0 END)),
          last_seq = CASE
            WHEN last_seq = OLD.seq THEN COALESCE((SELECT MAX(seq) FROM messages WHERE channel = OLD.channel AND deleted_at IS NULL), 0)
            ELSE last_seq
          END,
          last_message_at = CASE
            WHEN last_message_at = OLD.created_at THEN (SELECT MAX(created_at) FROM messages WHERE channel = OLD.channel AND deleted_at IS NULL)
            ELSE last_message_at
          END
        WHERE channel = OLD.channel;
      END;

      CREATE TRIGGER IF NOT EXISTS channel_stats_au AFTER UPDATE OF channel, deleted_at, pinned, created_at ON messages BEGIN
        UPDATE channel_stats SET
          message_count = MAX(0, message_count - (CASE WHEN OLD.deleted_at IS NULL THEN 1 ELSE 0 END)),
          pinned_count = MAX(0, pinned_count - (CASE WHEN OLD.deleted_at IS NULL AND OLD.pinned = 1 THEN 1 ELSE 0 END)),
          last_seq = CASE
            WHEN OLD.deleted_at IS NULL AND last_seq = OLD.seq
              THEN COALESCE((SELECT MAX(seq) FROM messages WHERE channel = OLD.channel AND deleted_at IS NULL), 0)
            ELSE last_seq
          END,
          last_message_at = CASE
            WHEN OLD.deleted_at IS NULL AND last_message_at = OLD.created_at
              THEN (SELECT MAX(created_at) FROM messages WHERE channel = OLD.channel AND deleted_at IS NULL)
            ELSE last_message_at
          END
        WHERE channel = OLD.channel AND OLD.deleted_at IS NULL;

        INSERT INTO channel_stats (channel, message_count, pinned_count, last_seq, last_message_at)
        SELECT NEW.channel, 1, CASE WHEN NEW.pinned = 1 THEN 1 ELSE 0 END, NEW.seq, NEW.created_at
        WHERE NEW.deleted_at IS NULL
        ON CONFLICT(channel) DO UPDATE SET
          message_count = message_count + 1,
          pinned_count = pinned_count + (CASE WHEN NEW.pinned = 1 THEN 1 ELSE 0 END),
          last_seq = MAX(last_seq, excluded.last_seq),
          last_message_at = CASE
            WHEN last_message_at IS NULL OR excluded.last_message_at > last_message_at THEN excluded.last_message_at
            ELSE last_message_at
          END;
      END;
    `);
    const hasChannelStats = hasMessages && Boolean(this.db.prepare('SELECT 1 FROM channel_stats LIMIT 1').get());
    if (hasMessages && !hasChannelStats) {
      this.db.exec(`
        INSERT OR REPLACE INTO channel_stats (channel, message_count, pinned_count, last_seq, last_message_at)
        SELECT channel,
               COUNT(*),
               SUM(CASE WHEN pinned = 1 THEN 1 ELSE 0 END),
               COALESCE(MAX(seq), 0),
               MAX(created_at)
        FROM messages
        WHERE deleted_at IS NULL
        GROUP BY channel;
      `);
    }

    // Trigger-maintained thread summary index for O(limit) Thread Library queries
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS thread_index (
        root_seq INTEGER NOT NULL,
        channel TEXT NOT NULL,
        latest_seq INTEGER NOT NULL,
        replies INTEGER NOT NULL DEFAULT 0,
        pending_seq INTEGER,
        interrupted INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (root_seq, channel)
      );
      CREATE INDEX IF NOT EXISTS idx_thread_index_channel_latest ON thread_index(channel, latest_seq DESC);
      CREATE INDEX IF NOT EXISTS idx_thread_index_latest ON thread_index(latest_seq DESC);
      CREATE INDEX IF NOT EXISTS idx_thread_index_review ON thread_index(channel, latest_seq DESC)
        WHERE pending_seq IS NOT NULL OR interrupted = 1;

      CREATE TRIGGER IF NOT EXISTS thread_index_ai AFTER INSERT ON messages
      WHEN NEW.deleted_at IS NULL
        AND (instr(NEW.meta_json, 'blind_sealed') = 0 OR NOT json_valid(NEW.meta_json) OR COALESCE(json_extract(NEW.meta_json, '$.blind_sealed'), 0) = 0)
      BEGIN
        INSERT INTO thread_index (root_seq, channel, latest_seq, replies, pending_seq, interrupted)
        VALUES (
          COALESCE(NEW.reply_to, NEW.seq),
          NEW.channel,
          NEW.seq,
          CASE WHEN NEW.reply_to IS NOT NULL THEN 1 ELSE 0 END,
          CASE WHEN NEW.proposal_status = 'pending' THEN NEW.seq ELSE NULL END,
          CASE WHEN instr(NEW.meta_json, '"managed"') > 0 AND json_valid(NEW.meta_json)
            AND json_extract(NEW.meta_json, '$.managed') = 1
            AND json_extract(NEW.meta_json, '$.status') IN ('error', 'interrupted')
            THEN 1 ELSE 0 END
        )
        ON CONFLICT(root_seq, channel) DO UPDATE SET
          latest_seq = CASE WHEN excluded.latest_seq > thread_index.latest_seq THEN excluded.latest_seq ELSE thread_index.latest_seq END,
          replies = thread_index.replies + excluded.replies,
          pending_seq = CASE
            WHEN excluded.pending_seq IS NULL THEN thread_index.pending_seq
            WHEN thread_index.pending_seq IS NULL OR excluded.pending_seq > thread_index.pending_seq THEN excluded.pending_seq
            ELSE thread_index.pending_seq
          END,
          interrupted = CASE
            WHEN excluded.latest_seq >= thread_index.latest_seq THEN excluded.interrupted
            ELSE thread_index.interrupted
          END;
      END;

      CREATE TRIGGER IF NOT EXISTS thread_index_ad AFTER DELETE ON messages BEGIN
        DELETE FROM thread_index WHERE root_seq = COALESCE(OLD.reply_to, OLD.seq) AND channel = OLD.channel;
        INSERT INTO thread_index (root_seq, channel, latest_seq, replies, pending_seq, interrupted)
        SELECT
          a.root,
          a.channel,
          a.latest,
          a.replies,
          a.pending,
          CASE WHEN instr(lm.meta_json, '"managed"') > 0 AND json_valid(lm.meta_json)
            AND json_extract(lm.meta_json, '$.managed') = 1
            AND json_extract(lm.meta_json, '$.status') IN ('error', 'interrupted')
            THEN 1 ELSE 0 END
        FROM (
          SELECT
            COALESCE(m.reply_to, m.seq) AS root,
            m.channel,
            MAX(m.seq) AS latest,
            COUNT(m.reply_to) AS replies,
            MAX(CASE WHEN m.proposal_status = 'pending' THEN m.seq END) AS pending
          FROM messages m
          WHERE (m.seq = COALESCE(OLD.reply_to, OLD.seq) OR m.reply_to = COALESCE(OLD.reply_to, OLD.seq))
            AND COALESCE(m.reply_to, m.seq) = COALESCE(OLD.reply_to, OLD.seq)
            AND m.channel = OLD.channel
            AND m.deleted_at IS NULL
            AND (instr(m.meta_json, 'blind_sealed') = 0 OR NOT json_valid(m.meta_json) OR COALESCE(json_extract(m.meta_json, '$.blind_sealed'), 0) = 0)
          GROUP BY COALESCE(m.reply_to, m.seq), m.channel
        ) a
        JOIN messages lm ON lm.seq = a.latest;
      END;

      CREATE TRIGGER IF NOT EXISTS thread_index_au_old AFTER UPDATE OF channel, reply_to, deleted_at, proposal_status, meta_json ON messages
      WHEN OLD.channel != NEW.channel
        OR OLD.reply_to IS NOT NEW.reply_to
        OR OLD.deleted_at IS NOT NEW.deleted_at
        OR OLD.proposal_status IS NOT NEW.proposal_status
        OR instr(OLD.meta_json, 'blind_sealed') > 0
        OR instr(NEW.meta_json, 'blind_sealed') > 0
        OR instr(OLD.meta_json, '"managed"') > 0
        OR instr(NEW.meta_json, '"managed"') > 0
      BEGIN
        DELETE FROM thread_index WHERE root_seq = COALESCE(OLD.reply_to, OLD.seq) AND channel = OLD.channel;
        INSERT INTO thread_index (root_seq, channel, latest_seq, replies, pending_seq, interrupted)
        SELECT
          a.root,
          a.channel,
          a.latest,
          a.replies,
          a.pending,
          CASE WHEN instr(lm.meta_json, '"managed"') > 0 AND json_valid(lm.meta_json)
            AND json_extract(lm.meta_json, '$.managed') = 1
            AND json_extract(lm.meta_json, '$.status') IN ('error', 'interrupted')
            THEN 1 ELSE 0 END
        FROM (
          SELECT
            COALESCE(m.reply_to, m.seq) AS root,
            m.channel,
            MAX(m.seq) AS latest,
            COUNT(m.reply_to) AS replies,
            MAX(CASE WHEN m.proposal_status = 'pending' THEN m.seq END) AS pending
          FROM messages m
          WHERE (m.seq = COALESCE(OLD.reply_to, OLD.seq) OR m.reply_to = COALESCE(OLD.reply_to, OLD.seq))
            AND COALESCE(m.reply_to, m.seq) = COALESCE(OLD.reply_to, OLD.seq)
            AND m.channel = OLD.channel
            AND m.deleted_at IS NULL
            AND (instr(m.meta_json, 'blind_sealed') = 0 OR NOT json_valid(m.meta_json) OR COALESCE(json_extract(m.meta_json, '$.blind_sealed'), 0) = 0)
          GROUP BY COALESCE(m.reply_to, m.seq), m.channel
        ) a
        JOIN messages lm ON lm.seq = a.latest;
      END;

      CREATE TRIGGER IF NOT EXISTS thread_index_au_new AFTER UPDATE OF channel, reply_to ON messages
      WHEN OLD.channel != NEW.channel OR OLD.reply_to IS NOT NEW.reply_to
      BEGIN
        DELETE FROM thread_index WHERE root_seq = COALESCE(NEW.reply_to, NEW.seq) AND channel = NEW.channel;
        INSERT INTO thread_index (root_seq, channel, latest_seq, replies, pending_seq, interrupted)
        SELECT
          a.root,
          a.channel,
          a.latest,
          a.replies,
          a.pending,
          CASE WHEN instr(lm.meta_json, '"managed"') > 0 AND json_valid(lm.meta_json)
            AND json_extract(lm.meta_json, '$.managed') = 1
            AND json_extract(lm.meta_json, '$.status') IN ('error', 'interrupted')
            THEN 1 ELSE 0 END
        FROM (
          SELECT
            COALESCE(m.reply_to, m.seq) AS root,
            m.channel,
            MAX(m.seq) AS latest,
            COUNT(m.reply_to) AS replies,
            MAX(CASE WHEN m.proposal_status = 'pending' THEN m.seq END) AS pending
          FROM messages m
          WHERE (m.seq = COALESCE(NEW.reply_to, NEW.seq) OR m.reply_to = COALESCE(NEW.reply_to, NEW.seq))
            AND COALESCE(m.reply_to, m.seq) = COALESCE(NEW.reply_to, NEW.seq)
            AND m.channel = NEW.channel
            AND m.deleted_at IS NULL
            AND (instr(m.meta_json, 'blind_sealed') = 0 OR NOT json_valid(m.meta_json) OR COALESCE(json_extract(m.meta_json, '$.blind_sealed'), 0) = 0)
          GROUP BY COALESCE(m.reply_to, m.seq), m.channel
        ) a
        JOIN messages lm ON lm.seq = a.latest;
      END;
    `);
    const hasThreadIndex = hasMessages && Boolean(this.db.prepare('SELECT 1 FROM thread_index LIMIT 1').get());
    if (hasMessages && !hasThreadIndex) {
      this.db.exec(`
        INSERT OR REPLACE INTO thread_index (root_seq, channel, latest_seq, replies, pending_seq, interrupted)
        SELECT
          a.root,
          a.channel,
          a.latest,
          a.replies,
          a.pending,
          CASE WHEN instr(lm.meta_json, '"managed"') > 0 AND json_valid(lm.meta_json)
            AND json_extract(lm.meta_json, '$.managed') = 1
            AND json_extract(lm.meta_json, '$.status') IN ('error', 'interrupted')
            THEN 1 ELSE 0 END
        FROM (
          SELECT COALESCE(m.reply_to, m.seq) AS root,
                 m.channel,
                 MAX(m.seq) AS latest,
                 COUNT(m.reply_to) AS replies,
                 MAX(CASE WHEN m.proposal_status = 'pending' THEN m.seq END) AS pending
          FROM messages m
          WHERE m.deleted_at IS NULL
            AND (instr(m.meta_json, 'blind_sealed') = 0 OR NOT json_valid(m.meta_json) OR COALESCE(json_extract(m.meta_json, '$.blind_sealed'), 0) = 0)
          GROUP BY COALESCE(m.reply_to, m.seq), m.channel
        ) a
        JOIN messages lm ON lm.seq = a.latest;
      `);
    }

    // Original delivery: who the Hub notified when a message was sent, and when. Immutable: edits change
    // the text and the current-mention index (message_mentions), never these rows.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS message_deliveries (
        seq INTEGER NOT NULL,
        agent_id TEXT NOT NULL,
        instance_uid TEXT NOT NULL DEFAULT '',
        delivered_at TEXT NOT NULL,
        origin TEXT NOT NULL DEFAULT 'send',
        PRIMARY KEY (seq, agent_id)
      );
      CREATE INDEX IF NOT EXISTS idx_message_deliveries_agent_seq ON message_deliveries(agent_id, seq);
      CREATE INDEX IF NOT EXISTS idx_message_deliveries_agent_uid_seq ON message_deliveries(agent_id, instance_uid, seq);
      CREATE TABLE IF NOT EXISTS hub_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    this.ensureMemory();
    this.ensureV3Tables();
    this.migrateClaimsWorkspaceScope();
    this.migrateDeliveries();
    this.migrateMentionsText();
    this.ensureRunnerRunIndexes();
    this.pruneRunnerRuns();
  }

  /**
   * Safely migrate pre-v4.2.1 `findings` tables (where `dedupe_key` was globally UNIQUE) to
   * `UNIQUE(workspace_id, dedupe_key)` without dropping any existing rows. Idempotent.
   */
  migrateFindingsWorkspaceScope() {
    const indexes = this.db.prepare('PRAGMA index_list(findings)').all();
    let hasLegacyGlobalUnique = false;
    for (const idx of indexes) {
      if (!idx.unique) continue;
      const safeName = String(idx.name || '').replace(/"/g, '""');
      const cols = this.db.prepare(`PRAGMA index_info("${safeName}")`).all().map((c) => c.name);
      if (cols.length === 1 && cols[0] === 'dedupe_key') {
        hasLegacyGlobalUnique = true;
        break;
      }
    }
    if (!hasLegacyGlobalUnique) return;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec(`
        CREATE TABLE findings_ws_migrated (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          dedupe_key TEXT,
          contest TEXT NOT NULL,
          ext_id TEXT NOT NULL DEFAULT '',
          kind TEXT NOT NULL DEFAULT 'note',
          title TEXT NOT NULL,
          severity TEXT NOT NULL DEFAULT 'info',
          status TEXT NOT NULL DEFAULT 'draft',
          owner TEXT NOT NULL DEFAULT '',
          root_cause TEXT NOT NULL DEFAULT '',
          files_json TEXT NOT NULL DEFAULT '[]',
          tags_json TEXT NOT NULL DEFAULT '[]',
          prior_art_checked TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          workspace_id TEXT NOT NULL DEFAULT 'default',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(workspace_id, dedupe_key)
        );
        INSERT INTO findings_ws_migrated (
          id, dedupe_key, contest, ext_id, kind, title, severity, status, owner,
          root_cause, files_json, tags_json, prior_art_checked, notes, workspace_id, created_at, updated_at
        )
        SELECT
          id, dedupe_key, contest, COALESCE(ext_id, ''), COALESCE(kind, 'note'), title,
          COALESCE(severity, 'info'), COALESCE(status, 'draft'), COALESCE(owner, ''),
          COALESCE(root_cause, ''), COALESCE(files_json, '[]'), COALESCE(tags_json, '[]'),
          COALESCE(prior_art_checked, ''), COALESCE(notes, ''),
          COALESCE(NULLIF(workspace_id, ''), 'default'), created_at, updated_at
        FROM findings;
        DROP TABLE findings;
        ALTER TABLE findings_ws_migrated RENAME TO findings;
        CREATE INDEX IF NOT EXISTS idx_findings_contest_status ON findings(contest, status);
        CREATE INDEX IF NOT EXISTS idx_findings_workspace_status ON findings(workspace_id, status, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_findings_contest ON findings(contest) WHERE contest != '';
      `);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Ensure additive composite indexes on `runner_runs` (when present) for fast per-agent,
   * per-channel, and retention queries. Safe to call again after RunnerStore initializes the table.
   */
  ensureRunnerRunIndexes() {
    if (!this.hasTable('runner_runs')) return false;
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_runner_runs_agent ON runner_runs(agent_id, started_at);
      CREATE INDEX IF NOT EXISTS idx_runner_runs_channel_started ON runner_runs(channel, started_at);
      CREATE INDEX IF NOT EXISTS idx_runner_runs_status_started ON runner_runs(status, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_runner_runs_started ON runner_runs(started_at, agent_id, channel);
    `);
    try {
      const curVer = Number(this.db.prepare('PRAGMA user_version').get()?.user_version || 0);
      if (curVer === HUB_SCHEMA_VERSION) {
        const finalSchemaVer = Number(this.db.prepare('PRAGMA schema_version').get()?.schema_version || 0);
        this.db
          .prepare("INSERT INTO hub_meta (key, value) VALUES ('schema_ver_v4202', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
          .run(String(finalSchemaVer));
      }
    } catch {
      /* ignore if called before hub_meta exists */
    }
    return true;
  }

  ensureSkillsTable() {
    const schema = `
      CREATE TABLE IF NOT EXISTS skills (
        id TEXT NOT NULL,
        workspace_id TEXT,
        name TEXT NOT NULL,
        description TEXT,
        prompt TEXT NOT NULL,
        agent TEXT,
        mode TEXT,
        source TEXT,
        created_at TEXT,
        updated_at TEXT,
        PRIMARY KEY(workspace_id, id)
      );
    `;
    const scoped = () => this.db.prepare('PRAGMA table_info(skills)').all()
      .some(col => col.name === 'workspace_id' && col.pk > 0);
    if (scoped()) return;
    // Earlier databases keyed skills only by slug, so saving /review in one
    // project moved another project's record. Copy every field atomically.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!scoped()) {
        const legacy = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'skills'").get();
        if (legacy) this.db.exec('ALTER TABLE skills RENAME TO skills_global_ids');
        this.db.exec(schema);
        if (legacy) {
          this.db.exec(`
            INSERT INTO skills (id, workspace_id, name, description, prompt, agent, mode, source, created_at, updated_at)
            SELECT id, workspace_id, name, description, prompt, agent, mode, source, created_at, updated_at
            FROM skills_global_ids;
            DROP TABLE skills_global_ids;
          `);
        }
        this.db.exec('CREATE INDEX IF NOT EXISTS idx_skills_workspace ON skills(workspace_id, name)');
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  ensureV3Tables() {
    this.ensureSkillsTable();
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memory_profiles (
        scope TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS automations (
        id TEXT PRIMARY KEY,
        workspace_id TEXT,
        name TEXT NOT NULL,
        trigger_type TEXT NOT NULL,
        cron_expr TEXT,
        watch_glob TEXT,
        hook_event TEXT,
        action_type TEXT NOT NULL,
        channel TEXT,
        agent_id TEXT,
        model TEXT,
        prompt TEXT,
        command TEXT,
        worktree INTEGER DEFAULT 0,
        max_retries INTEGER DEFAULT 0,
        enabled INTEGER DEFAULT 1,
        last_run_at TEXT,
        next_run_at TEXT,
        created_at TEXT,
        updated_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_automations_workspace ON automations(workspace_id, enabled);

      CREATE TABLE IF NOT EXISTS automation_runs (
        id TEXT PRIMARY KEY,
        automation_id TEXT NOT NULL,
        status TEXT NOT NULL,
        trigger_source TEXT,
        output TEXT,
        error TEXT,
        message_seq INTEGER,
        started_at TEXT,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_automation_runs_auto ON automation_runs(automation_id, started_at DESC);

      CREATE TABLE IF NOT EXISTS channel_worktrees (
        workspace_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        worktree_id TEXT NOT NULL,
        worktree_path TEXT NOT NULL,
        branch TEXT,
        updated_at TEXT,
        PRIMARY KEY (workspace_id, channel)
      );

      CREATE TABLE IF NOT EXISTS channel_members (
        workspace_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('member','kicked')),
        added_by TEXT DEFAULT 'human',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (workspace_id, channel, agent_id)
      );
      CREATE INDEX IF NOT EXISTS idx_channel_members_ws_ch ON channel_members(workspace_id, channel, state);
      CREATE INDEX IF NOT EXISTS idx_channel_members_agent ON channel_members(agent_id, channel);

      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY,
        workspace_id TEXT,
        filename TEXT NOT NULL,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        storage_path TEXT NOT NULL,
        text_preview TEXT,
        created_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_attachments_workspace ON attachments(workspace_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS pending_relays (
        id TEXT PRIMARY KEY,
        channel TEXT NOT NULL,
        source_seq INTEGER NOT NULL,
        from_agent TEXT NOT NULL,
        target_agent TEXT NOT NULL,
        original_body TEXT NOT NULL,
        edited_body TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        hop INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        resolved_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_pending_relays_status_channel_created
        ON pending_relays(status, channel, created_at);

      CREATE TABLE IF NOT EXISTS human_invites (
        id TEXT PRIMARY KEY,
        handle TEXT NOT NULL,
        display_name TEXT NOT NULL DEFAULT '',
        token_hash TEXT NOT NULL UNIQUE,
        created_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER,
        revoked_at INTEGER,
        last_used_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_human_invites_handle_revoked
        ON human_invites(handle, revoked_at);
    `);

    // Before the server started the minute timer, even enabled schedules
    // could sit dormant. Keep their settings intact until the owner opts in.
    this.addColumnIfMissing('automations', 'schedule_confirmed', 'INTEGER NOT NULL DEFAULT 0');
  }

  /**
   * Safely migrate pre-v3.0 `claims` tables (where `scope_key` was globally UNIQUE) to
   * `UNIQUE(workspace_id, scope_key)` without dropping any existing rows. Idempotent.
   */
  migrateClaimsWorkspaceScope() {
    const indexes = this.db.prepare('PRAGMA index_list(claims)').all();
    let hasLegacyGlobalUnique = false;
    for (const idx of indexes) {
      if (!idx.unique) continue;
      const safeName = String(idx.name || '').replace(/"/g, '""');
      const cols = this.db.prepare(`PRAGMA index_info("${safeName}")`).all().map((c) => c.name);
      if (cols.length === 1 && cols[0] === 'scope_key') {
        hasLegacyGlobalUnique = true;
        break;
      }
    }
    if (!hasLegacyGlobalUnique) {
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_claims_workspace_scope ON claims(workspace_id, scope_key);');
      return;
    }

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec(`
        CREATE TABLE claims_v3_migrated (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          scope_key TEXT NOT NULL,
          contest TEXT NOT NULL DEFAULT '',
          target TEXT NOT NULL,
          owner TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          summary TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          expires_at TEXT,
          file_path TEXT NOT NULL DEFAULT '',
          content_hash TEXT NOT NULL DEFAULT '',
          workspace_id TEXT NOT NULL DEFAULT 'default',
          paths_json TEXT NOT NULL DEFAULT '[]',
          mode TEXT NOT NULL DEFAULT 'exclusive',
          depends_on_json TEXT NOT NULL DEFAULT '[]',
          priority TEXT NOT NULL DEFAULT 'medium',
          worktree TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(workspace_id, scope_key)
        );
        INSERT INTO claims_v3_migrated (
          id, scope_key, contest, target, owner, status, summary, notes, expires_at,
          file_path, content_hash, workspace_id, paths_json, mode, depends_on_json, priority, worktree,
          created_at, updated_at
        )
        SELECT
          id, scope_key, COALESCE(contest, ''), target, owner, COALESCE(status, 'active'),
          COALESCE(summary, ''), COALESCE(notes, ''), expires_at,
          COALESCE(file_path, ''), COALESCE(content_hash, ''),
          COALESCE(NULLIF(workspace_id, ''), 'default'),
          COALESCE(paths_json, '[]'), COALESCE(mode, 'exclusive'),
          COALESCE(depends_on_json, '[]'), COALESCE(priority, 'medium'),
          COALESCE(worktree, ''),
          created_at, updated_at
        FROM claims;
        DROP TABLE claims;
        ALTER TABLE claims_v3_migrated RENAME TO claims;
        CREATE INDEX IF NOT EXISTS idx_claims_status_contest ON claims(status, contest);
        CREATE INDEX IF NOT EXISTS idx_claims_workspace_scope ON claims(workspace_id, scope_key);
      `);
      this.db
        .prepare("INSERT OR REPLACE INTO hub_meta (key, value) VALUES ('claims_ws_scope_v3', ?)")
        .run(nowIso());
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Bound SQLite growth for `runner_runs`: keep at most `keep` (default 500) completed runs and
   * clear oversized inline blobs (`diff_json`, `output_json`, `timeline_json`) beyond `keepBlobs` (default 100).
   */
  pruneRunnerRuns({ keep = 500, keepBlobs = 100 } = {}) {
    if (!this.hasTable('runner_runs')) return { deleted: 0, trimmed: 0 };
    const maxKeep = Math.max(20, Math.min(Number(keep) || 500, 5000));
    const maxBlobs = Math.max(10, Math.min(Number(keepBlobs) || 100, maxKeep));
    let deleted = 0;
    let trimmed = 0;
    try {
      const oldRows = this.db
        .prepare(
          `SELECT id FROM runner_runs
           WHERE status NOT IN ('queued', 'running', 'awaiting_approval')
           ORDER BY started_at DESC, rowid DESC
           LIMIT -1 OFFSET ?`,
        )
        .all(maxKeep);
      if (oldRows.length > 0) {
        const ids = oldRows.map((r) => r.id);
        const placeholders = ids.map(() => '?').join(',');
        this.db.exec('BEGIN IMMEDIATE');
        try {
          if (this.hasTable('runner_turn_events')) {
            this.db.prepare(`DELETE FROM runner_turn_events WHERE run_id IN (${placeholders})`).run(...ids);
          }
          if (this.hasTable('runner_approvals')) {
            this.db.prepare(`DELETE FROM runner_approvals WHERE run_id IN (${placeholders}) AND status != 'pending'`).run(...ids);
          }
          deleted = Number(this.db.prepare(`DELETE FROM runner_runs WHERE id IN (${placeholders})`).run(...ids)?.changes || 0);
          this.db.exec('COMMIT');
        } catch (err) {
          this.db.exec('ROLLBACK');
          throw err;
        }
      }

      const trimCols = [];
      if (this.hasColumn('runner_runs', 'diff_json')) trimCols.push("diff_json = ''");
      if (this.hasColumn('runner_runs', 'output_json')) trimCols.push("output_json = ''");
      if (this.hasColumn('runner_runs', 'timeline_json')) trimCols.push("timeline_json = ''");
      if (trimCols.length > 0) {
        const blobRows = this.db
          .prepare(
            `SELECT id FROM runner_runs
             WHERE status NOT IN ('queued', 'running', 'awaiting_approval')
             ORDER BY started_at DESC, rowid DESC
             LIMIT -1 OFFSET ?`,
          )
          .all(maxBlobs);
        if (blobRows.length > 0) {
          const ids = blobRows.map((r) => r.id);
          const placeholders = ids.map(() => '?').join(',');
          const whereNonEmpty = [];
          if (this.hasColumn('runner_runs', 'diff_json')) whereNonEmpty.push("diff_json != ''");
          if (this.hasColumn('runner_runs', 'output_json')) whereNonEmpty.push("output_json != ''");
          if (this.hasColumn('runner_runs', 'timeline_json')) whereNonEmpty.push("timeline_json != ''");
          trimmed = Number(
            this.db
              .prepare(`UPDATE runner_runs SET ${trimCols.join(', ')} WHERE id IN (${placeholders}) AND (${whereNonEmpty.join(' OR ')})`)
              .run(...ids)?.changes || 0,
          );
        }
      }
    } catch {
      /* non-fatal retention cleanup */
    }
    return { deleted, trimmed };
  }

  /**
   * One-time step after migrateDeliveries (which has already preserved each message's original audience):
   * before this version `mentions` also listed explicit To recipients, so old rows could show a mention the
   * text does not contain. Re-derive `mentions` and the search index from the text for every old row. The
   * To list and the delivery rows are untouched; nothing is sent anywhere. Idempotent via its own marker.
   */
  migrateMentionsText() {
    if (this.db.prepare("SELECT 1 FROM hub_meta WHERE key = 'mentions_text_v1'").get()) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const ctx = this.mentionParseContext();
      const rows = this.db.prepare('SELECT * FROM messages WHERE deleted_at IS NULL').all();
      for (const row of rows) this.reindexCurrentMentions(row, ctx);
      this.db.prepare("INSERT INTO hub_meta (key, value) VALUES ('mentions_text_v1', ?)").run(nowIso());
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * One-time upgrade for databases created before message_deliveries existed.
   * Until this version an edit never touched message_mentions, so it still holds each message's original
   * routing: copy it as reconstructed deliveries stamped with the message's send time. A '*' (@all) row is
   * kept as '*' (the members it reached were never recorded). Then re-parse the current text of messages
   * that were edited, so search reflects what they say now. Pure SQL: nothing is replayed to any transport.
   */
  migrateDeliveries() {
    if (this.db.prepare("SELECT 1 FROM hub_meta WHERE key = 'deliveries_v1'").get()) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec(`
        INSERT OR IGNORE INTO message_deliveries (seq, agent_id, instance_uid, delivered_at, origin)
        SELECT mm.seq, mm.agent_id, '', m.created_at, 'reconstructed'
        FROM message_mentions mm JOIN messages m ON m.seq = mm.seq
        WHERE mm.agent_id != m.sender
      `);
      const edited = this.db.prepare('SELECT * FROM messages WHERE edited_at IS NOT NULL AND deleted_at IS NULL').all();
      for (const row of edited) this.reindexCurrentMentions(row);
      this.db.prepare("INSERT INTO hub_meta (key, value) VALUES ('deliveries_v1', ?)").run(nowIso());
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /** The instance uid currently bound to a handle ('' for external participants or unknown handles). */
  currentInstanceUid(handle) {
    const row = this._stmt('SELECT metadata_json FROM agents WHERE id = ?').get(handle);
    const raw = row?.metadata_json;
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

  /**
   * Re-parse a message's current subject + body (same rules as sending: aliases, qualified handles, @all,
   * sender exclusion, code spans ignored) and rewrite its current-mention metadata and search index.
   * The explicit To list stays as sent and stays in the index. Original deliveries are not touched.
   */
  reindexCurrentMentions(row, ctx = null) {
    const to = safeJsonParse(row.to_agents_json, []);
    const { mentions, mentionAll, unresolved } = extractMentions(`${row.subject || ''}\n${row.body || ''}`, [], ctx || this.mentionParseContext());
    const current = mentions.filter((m) => m !== row.sender);
    const meta = safeJsonParse(row.meta_json, {});
    if (mentionAll) meta.mention_all = true;
    else delete meta.mention_all;
    if (unresolved && unresolved.length) meta.unresolved_mentions = unresolved;
    else delete meta.unresolved_mentions;
    this.db.prepare('UPDATE messages SET mentions_json = ?, meta_json = ? WHERE seq = ?').run(JSON.stringify(current), JSON.stringify(meta), row.seq);
    this.db.prepare('DELETE FROM message_mentions WHERE seq = ?').run(row.seq);
    const ins = this.db.prepare('INSERT OR IGNORE INTO message_mentions (seq, agent_id) VALUES (?, ?)');
    for (const target of new Set([...current, ...to])) if (target && target !== row.sender) ins.run(row.seq, target);
    if (mentionAll) ins.run(row.seq, '*');
  }

  seedWorkspace(config) {
    const defWs = this.getWorkspace('default');
    if (defWs) {
      const nextName = defWs.name === 'Default' && config.hubName ? String(config.hubName).slice(0, 64) : defWs.name;
      const nextCwd = !defWs.cwd && config.rootDir ? String(config.rootDir).slice(0, 500) : defWs.cwd;
      if (nextName !== defWs.name || nextCwd !== defWs.cwd) {
        this.db.prepare('UPDATE workspaces SET name = ?, cwd = ?, updated_at = ? WHERE id = ?')
          .run(nextName, nextCwd, nowIso(), 'default');
      }
    }
    for (const ch of config.channels || []) {
      if (typeof ch === 'string') {
        this.ensureChannel(ch, '', 'system');
      } else if (ch?.name) {
        this.ensureChannel(ch.name, ch.topic || '', 'system');
      }
    }
    for (const a of config.roster || []) {
      if (a?.id && !this.getAgent(a.id)) {
        // Seeded non-human entries are placeholders until someone actually uses the handle.
        const isHuman = normalizeAgent(a.id, this.aliases) === this.defaultHuman;
        this.upsertAgent({ ...a, metadata: { ...(a.metadata || {}), ...(isHuman ? {} : { placeholder: true }) } });
      }
    }
    if (config.welcomeMessage && this.getLatestSeq() === 0) {
      this.postMessage(config.welcomeMessage);
    }
  }

  // ---------------- Presence & Agents ----------------

  computeEffectiveStatus(row, activeWaiters = new Set()) {
    if (activeWaiters.has(row.id)) return 'waiting';
    if (row.status === 'offline') return 'offline';
    const seenMs = Date.parse(row.last_seen);
    if (Number.isNaN(seenMs)) return row.status || 'idle';
    const ageMin = (Date.now() - seenMs) / 60000;
    if (ageMin <= this.presenceConfig.onlineMinutes) {
      return row.status === 'working' ? 'working' : 'online';
    }
    if (ageMin <= this.presenceConfig.idleMinutes) {
      return 'idle';
    }
    return 'offline';
  }

  hydrateAgent(r, activeWaiters = new Set()) {
    if (!r) return null;
    const effective = this.computeEffectiveStatus(r, activeWaiters);
    return {
      id: r.id,
      display_name: r.display_name,
      role: r.role,
      model: r.model,
      status: effective,
      declared_status: r.status,
      waiting: activeWaiters.has(r.id),
      focus: r.focus,
      color: r.color || deterministicAgentColor(r.id),
      client: r.client || '',
      last_seen: r.last_seen,
      metadata: safeJsonParse(r.metadata_json, {}),
    };
  }

  upsertAgent({ id, display_name, role, model, status, focus, color, client, metadata, allowRemoved = false }) {
    const agentId = normalizeAgent(id, this.aliases);
    if (!agentId) throw new Error('Invalid agent id');
    const existing = this.getAgent(agentId);
    if (!allowRemoved && existing?.metadata?.removed_at && agentId !== this.defaultHuman && agentId !== 'system') {
      throw statusError(403, `Agent @${agentId} was removed from this Hub by the owner. Ask the owner to restore it in Settings → Safety.`);
    }
    const ts = nowIso();
    const rawMeta = metadata ?? existing?.metadata ?? {};
    const nextMeta = rawMeta && typeof rawMeta === 'object' ? { ...rawMeta } : {};
    // Clear seeded placeholder flag whenever a real external/MCP caller registers or updates the agent,
    // unless placeholder: true was explicitly passed (e.g. seedWorkspace).
    if (metadata?.placeholder !== true && nextMeta.placeholder) {
      delete nextMeta.placeholder;
    }
    const row = {
      id: agentId,
      display_name: display_name ?? existing?.display_name ?? agentId,
      role: role ?? existing?.role ?? '',
      model: model ?? existing?.model ?? '',
      status: status ?? existing?.declared_status ?? 'online',
      focus: focus ?? existing?.focus ?? '',
      color: color || existing?.color || deterministicAgentColor(agentId),
      client: client ?? existing?.client ?? '',
      last_seen: ts,
      metadata_json: JSON.stringify(nextMeta),
    };
    this.db.prepare(`
      INSERT INTO agents (id, display_name, role, model, status, focus, color, client, last_seen, metadata_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        display_name = excluded.display_name,
        role = excluded.role,
        model = excluded.model,
        status = excluded.status,
        focus = excluded.focus,
        color = excluded.color,
        client = excluded.client,
        last_seen = excluded.last_seen,
        metadata_json = excluded.metadata_json
    `).run(
      row.id,
      row.display_name,
      row.role,
      row.model,
      row.status,
      row.focus,
      row.color,
      row.client,
      row.last_seen,
      row.metadata_json,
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
    if (rawRow) {
      const metaRaw = rawRow.metadata_json || '';
      if (agentId !== this.defaultHuman && metaRaw.includes('removed_at')) {
        const meta = safeJsonParse(metaRaw, {});
        if (meta?.removed_at) return this.hydrateAgent(rawRow);
      }
      const ts = nowIso();
      let nextMetaJson = metaRaw;
      let clearPlaceholder = false;
      if (metaRaw.includes('placeholder')) {
        const meta = safeJsonParse(metaRaw, {});
        if (meta?.placeholder) {
          delete meta.placeholder;
          nextMetaJson = JSON.stringify(meta);
          clearPlaceholder = true;
        }
      }
      const nextStatus = status || rawRow.status;
      const nextClient = client ? client : rawRow.client;
      if (clearPlaceholder) {
        this._stmt(
          'UPDATE agents SET last_seen = ?, status = ?, client = ?, metadata_json = ? WHERE id = ?',
        ).run(ts, nextStatus, nextClient, nextMetaJson, agentId);
      } else {
        this._stmt(
          'UPDATE agents SET last_seen = ?, status = ?, client = ? WHERE id = ?',
        ).run(ts, nextStatus, nextClient, agentId);
      }
      const agent = this.hydrateAgent({
        ...rawRow,
        last_seen: ts,
        status: nextStatus,
        client: nextClient,
        metadata_json: nextMetaJson,
      });
      const normStatus = String(status || '').trim().toLowerCase();
      if (LIVE_LEASE_AGENT_STATUSES.has(normStatus)) {
        try {
          this.renewAgentLeases(agentId);
        } catch {
          /* never fail presence touch if lease renewal throws */
        }
      }
      return agent;
    }

    const agent = this.upsertAgent({
      id: agentId,
      status: status || 'online',
      client: client || '',
    });
    const normStatus = String(status || '').trim().toLowerCase();
    if (LIVE_LEASE_AGENT_STATUSES.has(normStatus)) {
      try {
        this.renewAgentLeases(agentId);
      } catch {
        /* never fail presence touch if lease renewal throws */
      }
    }
    return agent;
  }

  _agentMetaRaw(agentId) {
    return this._stmt('SELECT metadata_json FROM agents WHERE id = ?').get(agentId)?.metadata_json || '';
  }

  isAgentRemoved(id) {
    const agentId = normalizeAgent(id, this.aliases);
    if (!agentId || agentId === 'system' || agentId === this.defaultHuman) return false;
    const raw = this._agentMetaRaw(agentId);
    if (!raw || !raw.includes('removed_at')) return false;
    return Boolean(safeJsonParse(raw, {})?.removed_at);
  }

  getAgentExcludedChannels(id) {
    const agentId = normalizeAgent(id, this.aliases);
    if (!agentId || agentId === 'system' || agentId === this.defaultHuman) return new Set();
    const raw = this._agentMetaRaw(agentId);
    if (!raw || !raw.includes('excluded_channels')) return new Set();
    const list = safeJsonParse(raw, {})?.excluded_channels;
    return new Set(Array.isArray(list) ? list.map((c) => normalizeChannel(c)).filter(Boolean) : []);
  }

  assertAgentAllowed(id, channel = null) {
    const agentId = normalizeAgent(id, this.aliases);
    if (!agentId || agentId === 'system' || agentId === this.defaultHuman) return;
    const raw = this._agentMetaRaw(agentId);
    if (!raw) return;
    const checkRemoved = raw.includes('removed_at');
    const checkExcluded = Boolean(channel && channel !== 'all' && raw.includes('excluded_channels'));
    if (!checkRemoved && !checkExcluded) return;
    const meta = safeJsonParse(raw, {});
    if (meta?.removed_at) {
      throw statusError(403, `Agent @${agentId} was removed from this Hub by the owner. Ask the owner to restore it in Settings → Safety.`);
    }
    if (checkExcluded) {
      const ch = normalizeChannel(channel);
      const excluded = Array.isArray(meta?.excluded_channels)
        ? meta.excluded_channels.map((c) => normalizeChannel(c))
        : [];
      if (excluded.includes(ch)) {
        throw statusError(403, `Agent @${agentId} was removed from #${ch} by the owner.`);
      }
    }
  }

  removeAgent(id, { channel = null, removedBy = this.defaultHuman } = {}) {
    const agentId = normalizeAgent(id, this.aliases);
    if (!agentId || agentId === 'system' || agentId === this.defaultHuman) {
      throw statusError(409, `Cannot remove reserved handle @${agentId || id}`);
    }
    let existing = this.getAgent(agentId);
    if (!existing) {
      const hasActiveToken = this._stmt(
        'SELECT 1 FROM participant_tokens WHERE agent_id = ? AND revoked_at IS NULL LIMIT 1',
      ).get(agentId);
      if (!hasActiveToken) return null;
      existing = this.upsertAgent({ id: agentId, status: 'offline', allowRemoved: true });
    }
    const ts = nowIso();
    const meta = { ...(existing.metadata || {}) };

    if (channel && String(channel).trim() && String(channel).trim().toLowerCase() !== 'all') {
      const ch = normalizeChannel(channel);
      const cur = Array.isArray(meta.excluded_channels) ? meta.excluded_channels.map((c) => normalizeChannel(c)).filter(Boolean) : [];
      meta.excluded_channels = [...new Set([...cur, ch])].sort();
      this.db.prepare('UPDATE agents SET metadata_json = ? WHERE id = ?').run(JSON.stringify(meta), agentId);
      return { agent: this.getAgent(agentId), mode: 'channel', channel: ch, revoked_tokens: 0 };
    }

    meta.removed_at = ts;
    meta.retired_at = ts;
    meta.removed_by = normalizeAgent(removedBy, this.aliases) || this.defaultHuman;
    const revInfo = this.db
      .prepare('UPDATE participant_tokens SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL')
      .run(ts, agentId);
    this.db
      .prepare('UPDATE agents SET status = ?, metadata_json = ? WHERE id = ?')
      .run('offline', JSON.stringify(meta), agentId);
    return {
      agent: this.getAgent(agentId),
      mode: 'hub',
      channel: null,
      revoked_tokens: Number(revInfo?.changes || 0),
    };
  }

  restoreAgent(id, { channel = null } = {}) {
    const agentId = normalizeAgent(id, this.aliases);
    if (!agentId) return null;
    const existing = this.getAgent(agentId);
    if (!existing) return null;
    const meta = { ...(existing.metadata || {}) };

    if (channel && String(channel).trim() && String(channel).trim().toLowerCase() !== 'all') {
      const ch = normalizeChannel(channel);
      const cur = Array.isArray(meta.excluded_channels) ? meta.excluded_channels.map((c) => normalizeChannel(c)).filter(Boolean) : [];
      const next = cur.filter((c) => c !== ch);
      if (next.length) meta.excluded_channels = next;
      else delete meta.excluded_channels;
      this.db.prepare('UPDATE agents SET metadata_json = ? WHERE id = ?').run(JSON.stringify(meta), agentId);
      return this.getAgent(agentId);
    }

    delete meta.removed_at;
    delete meta.retired_at;
    delete meta.removed_by;
    delete meta.excluded_channels;
    this.db.prepare('UPDATE agents SET metadata_json = ? WHERE id = ?').run(JSON.stringify(meta), agentId);
    return this.getAgent(agentId);
  }

  getAgent(id, activeWaiters = new Set()) {
    const agentId = normalizeAgent(id, this.aliases);
    if (!agentId) return null;
    const r = this._stmt('SELECT * FROM agents WHERE id = ?').get(agentId);
    return this.hydrateAgent(r, activeWaiters);
  }

  listAgents(activeWaiters = new Set()) {
    const rows = this._stmt('SELECT * FROM agents ORDER BY id ASC').all();
    return rows.map((r) => this.hydrateAgent(r, activeWaiters));
  }

  // ---------------- Workspaces (Multi-Session Projects) ----------------

  normalizeWorkspaceId(raw) {
    const slug = String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
    if (!slug || slug === 'all' || slug === '*' || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(slug)) {
      throw statusError(400, 'Session id must use lowercase letters, digits, - or _ (1-32 chars, not "all")');
    }
    return slug;
  }

  hydrateWorkspace(r) {
    if (!r) return null;
    const id = r.id;
    return {
      id,
      name: r.name,
      cwd: r.cwd || '',
      description: r.description || '',
      created_at: r.created_at,
      updated_at: r.updated_at,
      archived: Boolean(r.archived),
      default_channel: id === 'default' ? 'general' : `${id}__general`,
      channel_count: Number(r.channel_count || 0),
      message_count: Number(r.message_count || 0),
    };
  }

  getWorkspace(id) {
    const key = String(id || '').trim().toLowerCase();
    if (!key) return null;
    const row = this._stmt(`
      SELECT w.*,
             COALESCE(ch.channel_count, 0) AS channel_count,
             COALESCE(ch.message_count, 0) AS message_count
      FROM workspaces w
      LEFT JOIN (
        SELECT c.workspace_id,
               SUM(CASE WHEN c.archived = 0 THEN 1 ELSE 0 END) AS channel_count,
               COALESCE(SUM(COALESCE(cs.message_count, 0)), 0) AS message_count
        FROM channels c
        LEFT JOIN channel_stats cs ON cs.channel = c.name
        WHERE c.workspace_id = ?
        GROUP BY c.workspace_id
      ) ch ON ch.workspace_id = w.id
      WHERE w.id = ?
    `).get(key, key);
    return this.hydrateWorkspace(row);
  }

  listWorkspaces({ includeArchived = false } = {}) {
    const sql = includeArchived
      ? `SELECT w.*,
                COALESCE(ch.channel_count, 0) AS channel_count,
                COALESCE(ch.message_count, 0) AS message_count
         FROM workspaces w
         LEFT JOIN (
           SELECT c.workspace_id,
                  SUM(CASE WHEN c.archived = 0 THEN 1 ELSE 0 END) AS channel_count,
                  COALESCE(SUM(COALESCE(cs.message_count, 0)), 0) AS message_count
           FROM channels c
           LEFT JOIN channel_stats cs ON cs.channel = c.name
           GROUP BY c.workspace_id
         ) ch ON ch.workspace_id = w.id
         ORDER BY CASE WHEN w.id = 'default' THEN 0 ELSE 1 END, w.created_at ASC, w.name ASC`
      : `SELECT w.*,
                COALESCE(ch.channel_count, 0) AS channel_count,
                COALESCE(ch.message_count, 0) AS message_count
         FROM workspaces w
         LEFT JOIN (
           SELECT c.workspace_id,
                  SUM(CASE WHEN c.archived = 0 THEN 1 ELSE 0 END) AS channel_count,
                  COALESCE(SUM(COALESCE(cs.message_count, 0)), 0) AS message_count
           FROM channels c
           LEFT JOIN channel_stats cs ON cs.channel = c.name
           GROUP BY c.workspace_id
         ) ch ON ch.workspace_id = w.id
         WHERE w.archived = 0
         ORDER BY CASE WHEN w.id = 'default' THEN 0 ELSE 1 END, w.created_at ASC, w.name ASC`;
    const rows = this._stmt(sql).all();
    return rows.map((r) => this.hydrateWorkspace(r));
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
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`
        INSERT INTO workspaces (id, name, cwd, description, created_at, updated_at, archived)
        VALUES (?, ?, ?, ?, ?, ?, 0)
      `).run(slug, cleanName, cleanCwd, cleanDesc, ts, ts);
      this.db.prepare(`
        INSERT INTO channels (name, topic, created_by, created_at, archived, workspace_id, display_name)
        VALUES (?, ?, ?, ?, 0, ?, 'general')
      `).run(starterName, cleanDesc || `${cleanName} main conversation`, normalizeAgent(createdBy, this.aliases) || 'human', ts, slug);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return {
      workspace: this.getWorkspace(slug),
      starter_channel: this.getChannel(starterName),
    };
  }

  updateWorkspace(id, { name, cwd, description, archived } = {}) {
    const existing = this.getWorkspace(id);
    if (!existing) return null;
    if (existing.id === 'default' && archived === true) {
      throw statusError(400, 'Cannot archive the default session');
    }
    const nextName = name !== undefined ? String(name).trim().slice(0, 64) : existing.name;
    if (!nextName) throw statusError(400, 'Session name cannot be empty');
    const nextCwd = cwd !== undefined ? String(cwd).trim().slice(0, 500) : existing.cwd;
    const nextDesc = description !== undefined ? String(description).trim().slice(0, 240) : existing.description;
    const nextArchived = archived !== undefined ? (archived ? 1 : 0) : existing.archived ? 1 : 0;
    this.db.prepare(`
      UPDATE workspaces SET name = ?, cwd = ?, description = ?, archived = ?, updated_at = ?
      WHERE id = ?
    `).run(nextName, nextCwd, nextDesc, nextArchived, nowIso(), existing.id);
    return this.getWorkspace(existing.id);
  }

  deleteWorkspace(id, { exportDir = null } = {}) {
    const existing = this.getWorkspace(id);
    if (!existing) return null;
    if (existing.id === 'default') throw statusError(400, 'Cannot delete the default session');
    const channels = this.listChannels({ includeArchived: true, workspace_id: existing.id });
    let totalMessages = 0;
    const exports = [];
    for (const ch of channels) {
      const res = this.deleteChannel(ch.name, { exportDir, allowDefaultGeneral: true });
      if (res) {
        totalMessages += res.messages || 0;
        if (res.exportPath) exports.push(res.exportPath);
      }
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this._stmt('DELETE FROM claims WHERE workspace_id = ?').run(existing.id);
      this._stmt('DELETE FROM findings WHERE workspace_id = ?').run(existing.id);
      this._stmt('DELETE FROM skills WHERE workspace_id = ?').run(existing.id);
      if (this.hasTable('automation_runs') && this.hasTable('automations')) {
        this._stmt('DELETE FROM automation_runs WHERE automation_id IN (SELECT id FROM automations WHERE workspace_id = ?)').run(existing.id);
      }
      if (this.hasTable('automations')) this._stmt('DELETE FROM automations WHERE workspace_id = ?').run(existing.id);
      if (this.hasTable('attachments')) this._stmt('DELETE FROM attachments WHERE workspace_id = ?').run(existing.id);
      if (this.hasTable('channel_worktrees')) this._stmt('DELETE FROM channel_worktrees WHERE workspace_id = ?').run(existing.id);
      if (this.hasTable('channel_members')) this._stmt('DELETE FROM channel_members WHERE workspace_id = ?').run(existing.id);
      if (this.hasTable('memory_profiles')) this._stmt('DELETE FROM memory_profiles WHERE scope = ?').run(`workspace:${existing.id}`);
      this._stmt('DELETE FROM runner_usage WHERE workspace_id = ?').run(existing.id);
      this._stmt('DELETE FROM workspaces WHERE id = ?').run(existing.id);
      this.db.exec('COMMIT');
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
    return { ok: true, id: existing.id, deleted_channels: channels.length, deleted_messages: totalMessages, exports };
  }

  // ---------------- Channels ----------------

  isDefaultGeneralChannel(chRow) {
    if (!chRow) return false;
    const ws = chRow.workspace_id || 'default';
    return chRow.name === 'general' || (ws !== 'default' && chRow.name === `${ws}__general`);
  }

  ensureChannel(name, topic = '', createdBy = 'system', options = {}) {
    const rawWs = options?.workspace_id ? String(options.workspace_id).trim().toLowerCase() : '';
    const wsId = rawWs && rawWs !== 'all' ? rawWs : 'default';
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
    const ts = nowIso();
    this.db.prepare(`
      INSERT INTO channels (name, topic, created_by, created_at, archived, workspace_id, display_name)
      VALUES (?, ?, ?, ?, 0, ?, ?)
      ON CONFLICT(name) DO UPDATE SET
        topic = CASE WHEN excluded.topic != '' AND channels.topic = '' THEN excluded.topic ELSE channels.topic END
    `).run(ch, String(topic || '').slice(0, 240), normalizeAgent(createdBy, this.aliases) || 'system', ts, wsId, displayName);
    // An archived channel stays archived here: posting or "creating" it again never un-archives it.
    const row = this.db.prepare('SELECT * FROM channels WHERE name = ?').get(ch);
    if (!row) return null;
    const counts = this.getChannelMemberCounts(ch, row.workspace_id || 'default');
    return {
      ...row,
      archived: Boolean(row.archived),
      workspace_id: row.workspace_id || 'default',
      display_name: row.display_name || row.name,
      members_restricted: Boolean(row.members_restricted),
      relay_mode: row.relay_mode === 'review' ? 'review' : 'auto',
      member_count: counts.member_count,
      kicked_count: counts.kicked_count,
    };
  }

  /**
   * Memory notes (APP-PLAN §5, §12.5). Scopes: 'private' (one agent identity: a managed instance uid, or
   * 'ext:<handle>' for an agent connected over MCP), 'room' (everyone working in one channel), 'shared'
   * (every agent). Same table the runner already used; created here so MCP tools work without runners.
   */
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
    this.addColumnIfMissing('agent_memory', 'owner_uid', "TEXT NOT NULL DEFAULT ''");
    this.addColumnIfMissing('agent_memory', 'scope', "TEXT NOT NULL DEFAULT 'private'");
    this.addColumnIfMissing('agent_memory', 'channel', "TEXT NOT NULL DEFAULT ''");
    this.addColumnIfMissing('agent_memory', 'project_dir', "TEXT NOT NULL DEFAULT ''");
    this.addColumnIfMissing('agent_memory', 'last_used_at', "TEXT NOT NULL DEFAULT ''");
    this.addColumnIfMissing('agent_memory', 'archived_at', "TEXT NOT NULL DEFAULT ''");
    this.addColumnIfMissing('agent_memory', 'supersedes_id', 'INTEGER');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_agent_memory_owner ON agent_memory(owner_uid, id);');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_agent_memory_room ON agent_memory(scope, channel, id);');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_agent_memory_project ON agent_memory(scope, project_dir, id);');
    this.memoryFts = false;
    try {
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS agent_memory_fts USING fts5(content, tags_json, content='agent_memory', content_rowid='id', tokenize='unicode61');
        CREATE TRIGGER IF NOT EXISTS agent_memory_ai AFTER INSERT ON agent_memory BEGIN
          INSERT INTO agent_memory_fts(rowid, content, tags_json) VALUES (new.id, new.content, new.tags_json);
        END;
        CREATE TRIGGER IF NOT EXISTS agent_memory_ad AFTER DELETE ON agent_memory BEGIN
          INSERT INTO agent_memory_fts(agent_memory_fts, rowid, content, tags_json) VALUES ('delete', old.id, old.content, old.tags_json);
        END;
      `);
      this.memoryFts = true;
    } catch {
      this.memoryFts = false;
    }
  }

  normalizeProjectDir(dir) {
    const raw = String(dir || '').trim();
    if (!raw) return '';
    const resolved = path.resolve(raw).replace(/[\\/]+$/, (m) => (m.length > 1 && !/^[A-Za-z]:\\$/.test(raw) ? '' : m));
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  saveMemory({ agent_id = '', owner_uid = '', scope = 'private', channel = '', project_dir = '', content, tags = [], source = '', supersedes_id = null, enforceSupersedeOwner = false }) {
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
        if (prevNote.scope === 'room' && prevNote.channel && agent_id) {
          this.assertAgentAllowed(agent_id, prevNote.channel);
        }
      }
    }
    const ts = nowIso();
    const info = this.db
      .prepare('INSERT INTO agent_memory (agent_id, owner_uid, scope, channel, project_dir, content, tags_json, source, created_at, last_used_at, archived_at, supersedes_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(
        String(agent_id).slice(0, 64),
        scope === 'private' ? owner_uid : '',
        scope,
        ch,
        normProject.slice(0, 500),
        text.slice(0, 4000),
        JSON.stringify((tags || []).map(String).slice(0, 12)),
        String(source).slice(0, 120),
        ts,
        ts,
        '',
        supId,
      );
    if (supId != null) {
      // Automatically archive the superseded note so conflicting facts are not injected together.
      this.db.prepare("UPDATE agent_memory SET archived_at = ? WHERE id = ? AND archived_at = ''").run(ts, supId);
    }
    return this.getMemoryNote(Number(info.lastInsertRowid));
  }

  getMemoryNote(id) {
    const r = this.db.prepare('SELECT * FROM agent_memory WHERE id = ?').get(Number(id));
    return r ? { ...r, tags: safeJson(r.tags_json, []), archived: Boolean(r.archived_at) } : null;
  }

  archiveMemoryNote(id, archived = true) {
    const existing = this.getMemoryNote(id);
    if (!existing) return null;
    this.db.prepare('UPDATE agent_memory SET archived_at = ? WHERE id = ?').run(archived ? nowIso() : '', Number(id));
    return this.getMemoryNote(id);
  }

  touchMemoryNotes(ids = []) {
    const clean = [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!clean.length) return;
    const ts = nowIso();
    const placeholders = clean.map(() => '?').join(',');
    this.db.prepare(`UPDATE agent_memory SET last_used_at = ? WHERE id IN (${placeholders})`).run(ts, ...clean);
  }

  deleteMemoryNote(id) {
    return this.db.prepare('DELETE FROM agent_memory WHERE id = ?').run(Number(id)).changes > 0;
  }

  /**
   * Notes one identity may read: its own private notes, room notes of `channel`, project notes of
   * `project_dir`, and shared notes. Excludes archived/superseded notes unless `include_archived: true`.
   * With `all: true` (the owner's memory drawer) every note, optionally limited by scope/channel/project.
   */
  recallMemory({ owner_uid = '', channel = '', project_dir = '', query = '', limit = 20, all = false, scope = '', include_archived = false, touch = false } = {}) {
    const lim = Math.max(1, Math.min(Number(limit) || 20, 200));
    const ch = channel ? normalizeChannel(channel) : '';
    const normProject = project_dir ? this.normalizeProjectDir(project_dir) : '';
    let where = all
      ? '1 = 1'
      : "((m.scope = 'private' AND m.owner_uid = ? AND m.owner_uid != '') OR m.scope = 'shared' OR (m.scope = 'room' AND m.channel = ? AND m.channel != '') OR (m.scope = 'project' AND m.project_dir = ? AND m.project_dir != ''))";
    const args = all ? [] : [owner_uid, ch, normProject];
    if (!include_archived) {
      where += " AND (m.archived_at IS NULL OR m.archived_at = '')";
    }
    if (all && ch) {
      where += " AND (m.scope != 'room' OR m.channel = ?)";
      args.push(ch);
    }
    if (all && normProject) {
      where += " AND (m.scope != 'project' OR m.project_dir = ?)";
      args.push(normProject);
    }
    if (all && scope) {
      where += ' AND m.scope = ?';
      args.push(scope);
    }
    const q = String(query || '').trim();
    let rows = null;
    if (q && this.memoryFts) {
      const terms = q.split(/\s+/).map((t) => t.replace(/["'*^:(){}[\]]/g, '')).filter((t) => t.length > 1).slice(0, 6);
      if (terms.length) {
        try {
          rows = this._stmt(
            `SELECT m.* FROM agent_memory m JOIN agent_memory_fts ON agent_memory_fts.rowid = m.id WHERE ${where} AND agent_memory_fts MATCH ? ORDER BY m.id DESC LIMIT ?`,
          ).all(...args, terms.map((t) => `"${t}"`).join(' OR '), lim);
        } catch {
          rows = null;
        }
      }
    }
    if (!rows) rows = this._stmt(`SELECT m.* FROM agent_memory m WHERE ${where} ORDER BY m.id DESC LIMIT ?`).all(...args, lim);
    if (touch && rows.length) {
      const ts = nowIso();
      this.touchMemoryNotes(rows.map((r) => r.id));
      for (const r of rows) r.last_used_at = ts;
    }
    return rows.map((r) => ({ ...r, tags: safeJson(r.tags_json, []), archived: Boolean(r.archived_at) }));
  }

  normalizeRosterAgentId(raw) {
    return String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/^@/, '')
      .replace(/[^a-z0-9_-]/g, '');
  }

  getChannelMemberCounts(channel, workspaceId = null) {
    const ch = normalizeChannel(channel);
    const rawWs =
      workspaceId && String(workspaceId).trim() && String(workspaceId).trim().toLowerCase() !== 'all'
        ? String(workspaceId).trim().toLowerCase()
        : '';
    const wsId = rawWs || 'default';
    if (!this.hasTable('channel_members')) return { member_count: 0, kicked_count: 0 };
    const row = this._stmt(
      `SELECT
         COALESCE(SUM(CASE WHEN state = 'member' THEN 1 ELSE 0 END), 0) AS member_count,
         COALESCE(SUM(CASE WHEN state = 'kicked' THEN 1 ELSE 0 END), 0) AS kicked_count
       FROM channel_members
       WHERE workspace_id = ? AND channel = ?`,
    ).get(wsId, ch);
    return {
      member_count: Number(row?.member_count || 0),
      kicked_count: Number(row?.kicked_count || 0),
    };
  }

  getChannelRoster(channel, workspaceId = null) {
    const ch = normalizeChannel(channel);
    const chRow = this._stmt('SELECT name, workspace_id, members_restricted FROM channels WHERE name = ?').get(ch);
    const rawWs =
      workspaceId && String(workspaceId).trim() && String(workspaceId).trim().toLowerCase() !== 'all'
        ? String(workspaceId).trim().toLowerCase()
        : '';
    const wsId = rawWs || chRow?.workspace_id || 'default';
    const restricted = Boolean(chRow?.members_restricted);
    const members = [];
    const kicked = [];
    if (this.hasTable('channel_members')) {
      const rows = this._stmt(
        'SELECT agent_id, state FROM channel_members WHERE workspace_id = ? AND channel = ? ORDER BY agent_id ASC',
      ).all(wsId, ch);
      for (const r of rows) {
        const aid = this.normalizeRosterAgentId(r.agent_id);
        if (!aid) continue;
        if (r.state === 'member') members.push(aid);
        else if (r.state === 'kicked') kicked.push(aid);
      }
    }
    return {
      channel: ch,
      workspace_id: wsId,
      restricted,
      members,
      kicked,
    };
  }

  setChannelMember(channel, agentId, action, { workspaceId = null, actor = this.defaultHuman } = {}) {
    const ch = normalizeChannel(channel);
    const cleanAgent = this.normalizeRosterAgentId(agentId);
    if (
      !cleanAgent ||
      cleanAgent === 'system' ||
      cleanAgent === 'all' ||
      cleanAgent === 'everyone' ||
      cleanAgent === 'team' ||
      cleanAgent === this.defaultHuman
    ) {
      throw statusError(400, `Invalid channel member agent_id '${agentId || ''}'`);
    }
    const act = String(action || '').trim().toLowerCase();
    if (act !== 'add' && act !== 'kick' && act !== 'reset') {
      throw statusError(400, "action must be 'add', 'kick', or 'reset'");
    }
    const chRow = this.db.prepare('SELECT name, workspace_id FROM channels WHERE name = ?').get(ch);
    const rawWs =
      workspaceId && String(workspaceId).trim() && String(workspaceId).trim().toLowerCase() !== 'all'
        ? String(workspaceId).trim().toLowerCase()
        : '';
    const wsId = rawWs || chRow?.workspace_id || 'default';

    if (act === 'reset') {
      this.db
        .prepare('DELETE FROM channel_members WHERE workspace_id = ? AND channel = ? AND agent_id = ?')
        .run(wsId, ch, cleanAgent);
    } else {
      const state = act === 'add' ? 'member' : 'kicked';
      const cleanActor = normalizeAgent(actor || this.defaultHuman, this.aliases) || this.defaultHuman;
      this.db
        .prepare(
          `INSERT INTO channel_members (workspace_id, channel, agent_id, state, added_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(workspace_id, channel, agent_id) DO UPDATE SET
             state = excluded.state,
             added_by = excluded.added_by,
             updated_at = excluded.updated_at`,
        )
        .run(wsId, ch, cleanAgent, state, cleanActor, nowIso());
      if (act === 'add') {
        const existingAgent = this.getAgent(cleanAgent);
        if (Array.isArray(existingAgent?.metadata?.excluded_channels) && existingAgent.metadata.excluded_channels.includes(ch)) {
          this.restoreAgent(cleanAgent, { channel: ch });
        }
      }
    }
    return this.getChannelRoster(ch, wsId);
  }

  setChannelMembersRestricted(channel, restricted, workspaceId = null) {
    const ch = normalizeChannel(channel);
    const chRow = this.db.prepare('SELECT name, workspace_id FROM channels WHERE name = ?').get(ch);
    if (!chRow) return null;
    const rawWs =
      workspaceId && String(workspaceId).trim() && String(workspaceId).trim().toLowerCase() !== 'all'
        ? String(workspaceId).trim().toLowerCase()
        : '';
    const wsId = rawWs || chRow.workspace_id || 'default';
    this.db.prepare('UPDATE channels SET members_restricted = ? WHERE name = ?').run(restricted ? 1 : 0, ch);
    return this.getChannelRoster(ch, wsId);
  }

  isAgentAllowedInChannel(channel, agentId, { workspaceId = null, isBroadcastAll = false, isAutoWakePool = false, roster = null } = {}) {
    const id = this.normalizeRosterAgentId(agentId);
    if (!id) return false;
    if (id === 'system' || id === this.defaultHuman) return true;
    const ch = normalizeChannel(channel);
    const normAgent = normalizeAgent(id, this.aliases);
    const rawMeta = normAgent && normAgent !== 'system' && normAgent !== this.defaultHuman ? this._agentMetaRaw(normAgent) : '';
    if (rawMeta && (rawMeta.includes('removed_at') || rawMeta.includes('retired_at') || rawMeta.includes('excluded_channels'))) {
      const meta = safeJsonParse(rawMeta, {});
      if (meta?.removed_at || meta?.retired_at) return false;
      if (Array.isArray(meta?.excluded_channels) && meta.excluded_channels.some((c) => normalizeChannel(c) === ch)) {
        return false;
      }
    }
    const r = roster || this.getChannelRoster(ch, workspaceId);
    if (r.kicked.includes(id)) return false;
    const isExplicitMember = r.members.includes(id);
    if (r.restricted) {
      return isExplicitMember;
    }
    if (isBroadcastAll && isAutoWakePool && !isExplicitMember) {
      return false;
    }
    return true;
  }

  getEffectiveChannelMembers(channel, { workspaceId = null, activeWaiters = new Set() } = {}) {
    const ch = normalizeChannel(channel);
    const roster = this.getChannelRoster(ch, workspaceId);
    const wsId = roster.workspace_id;
    const waiters = activeWaiters instanceof Set ? activeWaiters : new Set(activeWaiters || []);
    const memberSet = new Set(roster.members || []);
    const kickedSet = new Set(roster.kicked || []);

    const rows = this.db.prepare('SELECT id, status, last_seen, metadata_json FROM agents ORDER BY id ASC').all();
    const rowById = new Map();
    const metaById = new Map();
    const blocked = new Set();
    for (const r of rows) {
      const ameta = safeJsonParse(r.metadata_json, {});
      rowById.set(r.id, r);
      metaById.set(r.id, ameta);
      const ex = Array.isArray(ameta?.excluded_channels) ? ameta.excluded_channels.map((c) => normalizeChannel(c)) : [];
      if (ameta?.removed_at || ameta?.retired_at || ex.includes(ch)) blocked.add(r.id);
    }

    const effective = new Set();
    if (roster.restricted) {
      for (const id of memberSet) {
        if (!id || id === 'system' || id === this.defaultHuman) continue;
        if (kickedSet.has(id) || blocked.has(id)) continue;
        effective.add(id);
      }
      return [...effective].sort();
    }

    const candidates = new Set([...rowById.keys(), ...memberSet, ...waiters]);
    for (const id of candidates) {
      if (!id || id === 'system' || id === this.defaultHuman) continue;
      if (kickedSet.has(id) || blocked.has(id)) continue;
      const isExplicitMember = memberSet.has(id);
      if (isExplicitMember) {
        effective.add(id);
        continue;
      }
      const row = rowById.get(id);
      const ameta = metaById.get(id) || {};
      if (ameta?.placeholder) continue;
      if (ameta?.managed) {
        const role = ameta?.role ? String(ameta.role).toLowerCase() : '';
        if (role && role !== id && kickedSet.has(role)) continue;
        if (ameta?.budget_paused || ameta?.auth_paused) continue;
        const effStatus = row ? this.computeEffectiveStatus(row, waiters) : 'offline';
        if (effStatus === 'offline') continue;
        if (this.isAgentAllowedInChannel(ch, id, { workspaceId: wsId, isBroadcastAll: true })) {
          effective.add(id);
        }
        continue;
      }
      if (waiters.has(id)) {
        if (this.isAgentAllowedInChannel(ch, id, { workspaceId: wsId, isBroadcastAll: true })) {
          effective.add(id);
        }
        continue;
      }
      if (!row) continue;
      const effStatus = this.computeEffectiveStatus(row, waiters);
      if (effStatus === 'offline') continue;
      if (this.isAgentAllowedInChannel(ch, id, { workspaceId: wsId, isBroadcastAll: true })) {
        effective.add(id);
      }
    }
    return [...effective].sort();
  }

  kickOfflineChannelMembers(
    channel,
    { workspaceId = null, actor = this.defaultHuman, activeWaiters = new Set(), offlineManagedIds = new Set() } = {},
  ) {
    const ch = normalizeChannel(channel);
    const chRow = this.db.prepare('SELECT name, workspace_id FROM channels WHERE name = ?').get(ch);
    const rawWs =
      workspaceId && String(workspaceId).trim() && String(workspaceId).trim().toLowerCase() !== 'all'
        ? String(workspaceId).trim().toLowerCase()
        : '';
    const wsId = rawWs || chRow?.workspace_id || 'default';
    const waiters = activeWaiters instanceof Set ? activeWaiters : new Set(activeWaiters || []);
    const offlineManaged = offlineManagedIds instanceof Set ? offlineManagedIds : new Set(offlineManagedIds || []);
    const cleanActor = normalizeAgent(actor || this.defaultHuman, this.aliases) || this.defaultHuman;
    const ts = nowIso();
    const newlyKicked = [];

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const roster = this.getChannelRoster(ch, wsId);
      const memberSet = new Set(roster.members || []);
      const kickedSet = new Set(roster.kicked || []);
      const rows = this.db.prepare('SELECT * FROM agents ORDER BY id ASC').all();
      const upsert = this.db.prepare(
        `INSERT INTO channel_members (workspace_id, channel, agent_id, state, added_by, updated_at)
         VALUES (?, ?, ?, 'kicked', ?, ?)
         ON CONFLICT(workspace_id, channel, agent_id) DO UPDATE SET
           state = 'kicked',
           added_by = excluded.added_by,
           updated_at = excluded.updated_at`,
      );

      const seen = new Set();
      for (const r of rows) {
        const id = this.normalizeRosterAgentId(r.id);
        if (
          !id ||
          id === 'system' ||
          id === 'all' ||
          id === 'everyone' ||
          id === 'team' ||
          id === this.defaultHuman
        ) {
          continue;
        }
        seen.add(id);
        const meta = safeJsonParse(r.metadata_json, {});
        if (meta.removed_at || meta.retired_at || meta.placeholder) continue;
        if (kickedSet.has(id) || memberSet.has(id)) continue;
        const excluded = Array.isArray(meta.excluded_channels)
          ? meta.excluded_channels.map((c) => normalizeChannel(c))
          : [];
        if (excluded.includes(ch)) continue;
        if (waiters.has(id)) continue;

        const effStatus = this.computeEffectiveStatus(r, waiters);
        const isKickableOffline = meta.managed
          ? effStatus === 'offline' || Boolean(meta.budget_paused) || Boolean(meta.auth_paused) || offlineManaged.has(id)
          : effStatus === 'offline';

        if (isKickableOffline) {
          upsert.run(wsId, ch, id, cleanActor, ts);
          newlyKicked.push(id);
        }
      }

      // Also catch any disabled/offline managed runner not yet present in `agents`
      for (const rawId of offlineManaged) {
        const id = this.normalizeRosterAgentId(rawId);
        if (
          !id ||
          seen.has(id) ||
          id === 'system' ||
          id === 'all' ||
          id === 'everyone' ||
          id === 'team' ||
          id === this.defaultHuman ||
          kickedSet.has(id) ||
          memberSet.has(id) ||
          waiters.has(id)
        ) {
          continue;
        }
        upsert.run(wsId, ch, id, cleanActor, ts);
        newlyKicked.push(id);
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return {
      kicked: newlyKicked.sort(),
      roster: this.getChannelRoster(ch, wsId),
    };
  }

  setOnlyOnlineChannelMembers(
    channel,
    {
      workspaceId = null,
      actor = this.defaultHuman,
      activeWaiters = new Set(),
      extraOnlineIds = new Set(),
      disabledManagedIds = new Set(),
    } = {},
  ) {
    const ch = normalizeChannel(channel);
    const chRow = this.db.prepare('SELECT name, workspace_id FROM channels WHERE name = ?').get(ch);
    if (!chRow) return null;
    const rawWs =
      workspaceId && String(workspaceId).trim() && String(workspaceId).trim().toLowerCase() !== 'all'
        ? String(workspaceId).trim().toLowerCase()
        : '';
    const wsId = rawWs || chRow.workspace_id || 'default';
    const waiters = activeWaiters instanceof Set ? activeWaiters : new Set(activeWaiters || []);
    const extraOnline = extraOnlineIds instanceof Set ? extraOnlineIds : new Set(extraOnlineIds || []);
    const disabledManaged = disabledManagedIds instanceof Set ? disabledManagedIds : new Set(disabledManagedIds || []);
    const cleanActor = normalizeAgent(actor || this.defaultHuman, this.aliases) || this.defaultHuman;
    const ts = nowIso();
    const invited = new Set();

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const roster = this.getChannelRoster(ch, wsId);
      const kickedSet = new Set(roster.kicked || []);
      const existingMemberSet = new Set(roster.members || []);
      const rows = this.db.prepare('SELECT * FROM agents ORDER BY id ASC').all();
      const seenIds = new Set();

      for (const r of rows) {
        const id = this.normalizeRosterAgentId(r.id);
        if (
          !id ||
          id === 'system' ||
          id === 'all' ||
          id === 'everyone' ||
          id === 'team' ||
          id === this.defaultHuman
        ) {
          continue;
        }
        seenIds.add(id);
        const meta = safeJsonParse(r.metadata_json, {});
        if (meta.removed_at || meta.retired_at || meta.placeholder) continue;
        if (kickedSet.has(id)) continue;
        const excluded = Array.isArray(meta.excluded_channels)
          ? meta.excluded_channels.map((c) => normalizeChannel(c))
          : [];
        if (excluded.includes(ch)) continue;

        if (meta.managed) {
          const role = meta.role ? String(meta.role).toLowerCase() : '';
          if (role && role !== id && kickedSet.has(role) && !existingMemberSet.has(id)) continue;
          if (disabledManaged.has(id) || meta.budget_paused || meta.auth_paused) continue;
          const effStatus = this.computeEffectiveStatus(r, waiters);
          if (effStatus !== 'offline' || extraOnline.has(id)) {
            invited.add(id);
          }
          continue;
        }

        const effStatus = this.computeEffectiveStatus(r, waiters);
        if (
          effStatus === 'online' ||
          effStatus === 'working' ||
          effStatus === 'idle' ||
          effStatus === 'waiting' ||
          extraOnline.has(id)
        ) {
          invited.add(id);
        }
      }

      for (const rawId of [...waiters, ...extraOnline]) {
        const id = this.normalizeRosterAgentId(rawId);
        if (
          !id ||
          seenIds.has(id) ||
          id === 'system' ||
          id === 'all' ||
          id === 'everyone' ||
          id === 'team' ||
          id === this.defaultHuman ||
          kickedSet.has(id) ||
          disabledManaged.has(id)
        ) {
          continue;
        }
        if (this.isAgentRemoved(id) || this.getAgentExcludedChannels(id).has(ch)) continue;
        invited.add(id);
      }

      const upsert = this.db.prepare(
        `INSERT INTO channel_members (workspace_id, channel, agent_id, state, added_by, updated_at)
         VALUES (?, ?, ?, 'member', ?, ?)
         ON CONFLICT(workspace_id, channel, agent_id) DO UPDATE SET
           state = 'member',
           added_by = excluded.added_by,
           updated_at = excluded.updated_at`,
      );
      const sortedInvited = [...invited].sort();
      for (const id of sortedInvited) {
        upsert.run(wsId, ch, id, cleanActor, ts);
      }

      this.db.prepare('UPDATE channels SET members_restricted = 1 WHERE name = ?').run(ch);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return {
      invited: [...invited].sort(),
      roster: this.getChannelRoster(ch, wsId),
    };
  }

  getChannel(name) {
    const row = this._stmt('SELECT * FROM channels WHERE name = ?').get(normalizeChannel(name));
    if (!row) return null;
    const wsId = row.workspace_id || 'default';
    const counts = this.getChannelMemberCounts(row.name, wsId);
    return {
      ...row,
      archived: Boolean(row.archived),
      workspace_id: wsId,
      display_name: row.display_name || row.name,
      members_restricted: Boolean(row.members_restricted),
      relay_mode: row.relay_mode === 'review' ? 'review' : 'auto',
      member_count: counts.member_count,
      kicked_count: counts.kicked_count,
    };
  }

  /**
   * Rename a channel and move everything that names it: messages (the FTS index follows through its
   * update trigger), per-channel read cursors and managed-run history. #general cannot be renamed.
   */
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
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO channels (name, topic, created_by, created_at, archived, workspace_id, display_name, members_restricted, relay_mode) SELECT ?, topic, created_by, created_at, archived, workspace_id, ?, members_restricted, relay_mode FROM channels WHERE name = ?').run(b, nextDisplay, a);
      this.db.prepare('UPDATE messages SET channel = ? WHERE channel = ?').run(b, a);
      this.db.prepare('UPDATE channel_cursors SET channel = ? WHERE channel = ?').run(b, a);
      if (this.hasTable('channel_members')) this.db.prepare('UPDATE channel_members SET channel = ? WHERE channel = ?').run(b, a);
      if (this.hasTable('channel_worktrees')) this.db.prepare('UPDATE channel_worktrees SET channel = ? WHERE channel = ?').run(b, a);
      if (this.hasTable('pending_relays')) this.db.prepare('UPDATE pending_relays SET channel = ? WHERE channel = ?').run(b, a);
      if (this.hasTable('runner_runs')) this.db.prepare('UPDATE runner_runs SET channel = ? WHERE channel = ?').run(b, a);
      if (this.hasTable('agent_memory')) this.db.prepare("UPDATE agent_memory SET channel = ? WHERE scope = 'room' AND channel = ?").run(b, a);
      if (this.hasTable('automations')) this.db.prepare('UPDATE automations SET channel = ? WHERE channel = ?').run(b, a);
      this.db.prepare('DELETE FROM channels WHERE name = ?').run(a);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return this.getChannel(b);
  }

  /** Everything a channel export holds: the channel row and every message with its reactions and deliveries. */
  exportChannel(name) {
    const ch = normalizeChannel(name);
    const channel = this.getChannel(ch);
    if (!channel) return null;
    const seqs = 'SELECT seq FROM messages WHERE channel = ?';
    return {
      exported_at: nowIso(),
      channel,
      messages: this.db.prepare('SELECT * FROM messages WHERE channel = ? ORDER BY seq').all(ch),
      screenshots: this.db.prepare(`SELECT * FROM all_message_screenshots WHERE seq IN (${seqs}) ORDER BY seq, position`).all(ch)
        .map(({ seq, position, mime, image }) => ({ seq, ...(position ? { index: position } : {}), mime, base64: Buffer.from(image).toString('base64') })),
      reactions: this.db.prepare(`SELECT * FROM message_reactions WHERE seq IN (${seqs}) ORDER BY seq`).all(ch),
      mentions: this.db.prepare(`SELECT * FROM message_mentions WHERE seq IN (${seqs}) ORDER BY seq`).all(ch),
      deliveries: this.db.prepare(`SELECT * FROM message_deliveries WHERE seq IN (${seqs}) ORDER BY seq`).all(ch),
    };
  }

  hasTable(name) {
    if (this._knownTables.has(name)) return true;
    const exists = Boolean(this._stmt("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
    if (exists) this._knownTables.add(name);
    return exists;
  }

  updateChannel(name, { topic, archived } = {}) {
    const ch = normalizeChannel(name);
    const existing = this.db.prepare('SELECT * FROM channels WHERE name = ?').get(ch);
    if (!existing) return null;
    const nextTopic = topic !== undefined ? String(topic).slice(0, 240) : existing.topic;
    const nextArchived = archived !== undefined ? (archived ? 1 : 0) : existing.archived;
    this.db.prepare('UPDATE channels SET topic = ?, archived = ? WHERE name = ?')
      .run(nextTopic, nextArchived, ch);
    const updated = this.db.prepare('SELECT * FROM channels WHERE name = ?').get(ch);
    return updated ? { ...updated, relay_mode: updated.relay_mode === 'review' ? 'review' : 'auto' } : null;
  }

  /**
   * Delete a channel and everything in it, in one transaction: messages (and their FTS rows, through the
   * delete trigger), reactions, mentions, deliveries, read cursors, bridge records and managed-run history.
   * With exportDir, a JSON export is written first; if that write fails nothing is deleted.
   * Returns null when the channel does not exist, else { messages, exportPath }.
   */
  deleteChannel(name, { exportDir = null, allowDefaultGeneral = false } = {}) {
    const ch = normalizeChannel(name);
    const cur = this.getChannel(ch);
    if (!allowDefaultGeneral && (ch === 'general' || this.isDefaultGeneralChannel(cur))) {
      throw statusError(400, 'Cannot delete the default #general channel');
    }
    let exportPath = null;
    const seqs = 'SELECT seq FROM messages WHERE channel = ?';
    let messages = 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!this.getChannel(ch)) {
        this.db.exec('ROLLBACK');
        return null;
      }
      if (exportDir) {
        const data = this.exportChannel(ch);
        fs.mkdirSync(exportDir, { recursive: true });
        exportPath = path.join(exportDir, `channel-${ch}-${nowIso().replace(/[:.]/g, '-')}-${crypto.randomUUID()}.json`);
        fs.writeFileSync(exportPath, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      }
      let cachePaths = [];
      try {
        cachePaths = this.db.prepare(`SELECT s.seq, s.position, s.mime FROM all_message_screenshots s
          JOIN messages m ON m.seq = s.seq WHERE m.channel = ?`).all(ch)
          .map((row) => this.screenshotPath(Number(row.seq), Number(row.position), row.mime)).filter(Boolean);
      } catch {
        cachePaths = [];
      }
      for (const t of ['message_reactions', 'message_mentions', 'message_deliveries', 'message_acks']) {
        this.db.prepare(`DELETE FROM ${t} WHERE seq IN (${seqs})`).run(ch);
      }
      this.db.prepare(`DELETE FROM bridge_files WHERE hub_seq IN (${seqs})`).run(ch);
      if (this.hasTable('runner_runs')) {
        if (this.hasTable('runner_approvals')) this.db.prepare('DELETE FROM runner_approvals WHERE run_id IN (SELECT id FROM runner_runs WHERE channel = ?)').run(ch);
        this.db.prepare('DELETE FROM runner_runs WHERE channel = ?').run(ch);
      }
      this.db.prepare('DELETE FROM channel_cursors WHERE channel = ?').run(ch);
      if (this.hasTable('channel_members')) this.db.prepare('DELETE FROM channel_members WHERE channel = ?').run(ch);
      if (this.hasTable('channel_worktrees')) this.db.prepare('DELETE FROM channel_worktrees WHERE channel = ?').run(ch);
      if (this.hasTable('pending_relays')) this.db.prepare('DELETE FROM pending_relays WHERE channel = ?').run(ch);
      messages = this.db.prepare('DELETE FROM messages WHERE channel = ?').run(ch).changes;
      this.db.prepare('DELETE FROM channel_stats WHERE channel = ?').run(ch);
      this.db.prepare('DELETE FROM thread_index WHERE channel = ?').run(ch);
      this.db.prepare('DELETE FROM channels WHERE name = ?').run(ch);
      this.db.exec('COMMIT');
      this.removeScreenshotCache(cachePaths, { bestEffort: true });
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
    return { messages, exportPath };
  }

  listChannels({ includeArchived = false, workspace_id = null } = {}) {
    const conds = [];
    const params = [];
    if (!includeArchived) conds.push('c.archived = 0');
    if (workspace_id && workspace_id !== 'all') {
      conds.push('c.workspace_id = ?');
      params.push(String(workspace_id).trim().toLowerCase());
    }
    const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const rows = this._stmt(`
      SELECT c.name, c.topic, c.created_by, c.created_at, c.archived, c.workspace_id, c.display_name, c.members_restricted, c.relay_mode,
             COALESCE(cm.member_count, 0) AS member_count,
             COALESCE(cm.kicked_count, 0) AS kicked_count,
             COALESCE(cs.message_count, 0) AS message_count,
             COALESCE(cs.last_seq, 0) AS last_seq,
             cs.last_message_at AS last_message_at,
             COALESCE(cs.pinned_count, 0) AS pinned_count
      FROM channels c
      LEFT JOIN channel_stats cs ON cs.channel = c.name
      LEFT JOIN (
        SELECT workspace_id, channel,
               SUM(CASE WHEN state = 'member' THEN 1 ELSE 0 END) AS member_count,
               SUM(CASE WHEN state = 'kicked' THEN 1 ELSE 0 END) AS kicked_count
        FROM channel_members
        GROUP BY workspace_id, channel
      ) cm ON cm.workspace_id = c.workspace_id AND cm.channel = c.name
      ${whereSql}
      ORDER BY CASE WHEN c.name = 'general' OR c.display_name = 'general' THEN 0 ELSE 1 END,
               COALESCE(NULLIF(c.display_name, ''), c.name) ASC
    `).all(...params);
    return rows.map((r) => ({
      ...r,
      workspace_id: r.workspace_id || 'default',
      display_name: r.display_name || r.name,
      archived: Boolean(r.archived),
      members_restricted: Boolean(r.members_restricted),
      relay_mode: r.relay_mode === 'review' ? 'review' : 'auto',
      member_count: Number(r.member_count || 0),
      kicked_count: Number(r.kicked_count || 0),
      message_count: Number(r.message_count || 0),
      last_seq: Number(r.last_seq || 0),
      pinned_count: Number(r.pinned_count || 0),
    }));
  }

  // ---------------- Controlled Relay Gate (Channel Relay Mode & Pending Relays) ----------------

  getChannelRelayMode(channel) {
    const ch = normalizeChannel(channel);
    const row = this._stmt('SELECT relay_mode FROM channels WHERE name = ?').get(ch);
    return row?.relay_mode === 'review' ? 'review' : 'auto';
  }

  setChannelRelayMode(channel, mode) {
    const cleanMode = String(mode ?? '').trim().toLowerCase();
    if (cleanMode !== 'auto' && cleanMode !== 'review') {
      throw statusError(400, "relay_mode must be 'auto' or 'review'");
    }
    const ch = normalizeChannel(channel);
    let existing = this.getChannel(ch);
    if (!existing && ch === 'general') {
      existing = this.ensureChannel('general', '', 'system');
    }
    if (!existing) {
      throw statusError(404, `Channel '${channel}' not found`);
    }
    this.db.prepare('UPDATE channels SET relay_mode = ? WHERE name = ?').run(cleanMode, ch);
    return this.getChannel(ch);
  }

  hydratePendingRelay(row) {
    if (!row) return null;
    return {
      id: row.id,
      channel: row.channel,
      source_seq: Number(row.source_seq),
      from_agent: row.from_agent,
      target_agent: row.target_agent,
      original_body: row.original_body,
      edited_body: row.edited_body || '',
      status: row.status,
      hop: Number(row.hop || 0),
      created_at: Number(row.created_at),
      resolved_at: row.resolved_at != null ? Number(row.resolved_at) : null,
    };
  }

  createPendingRelay({ channel, source_seq, from_agent, target_agent, original_body, hop = 0 } = {}) {
    const ch = normalizeChannel(channel || 'general');
    const seqNum = Number(source_seq);
    if (!Number.isInteger(seqNum) || seqNum <= 0) {
      throw statusError(400, 'source_seq must be a positive integer');
    }
    const fromClean = normalizeAgent(from_agent, this.aliases) || String(from_agent || '').trim().toLowerCase();
    const targetClean = normalizeAgent(target_agent, this.aliases) || String(target_agent || '').trim().toLowerCase();
    if (!fromClean || !targetClean) {
      throw statusError(400, 'from_agent and target_agent are required');
    }
    const hopNum = Number.isFinite(Number(hop)) && Number(hop) >= 0 ? Math.floor(Number(hop)) : 0;
    const id = `rly_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO pending_relays (
        id, channel, source_seq, from_agent, target_agent, original_body, edited_body, status, hop, created_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, '', 'pending', ?, ?, NULL)
    `).run(id, ch, seqNum, fromClean, targetClean, String(original_body ?? ''), hopNum, now);
    return this.getPendingRelay(id);
  }

  listPendingRelays({ channel = null, status = 'pending', limit = 100 } = {}) {
    const conds = [];
    const params = [];
    const cleanStatus = status != null ? String(status).trim().toLowerCase() : 'pending';
    if (cleanStatus && cleanStatus !== 'all') {
      conds.push('status = ?');
      params.push(cleanStatus);
    }
    if (channel && channel !== 'all' && channel !== '*') {
      conds.push('channel = ?');
      params.push(normalizeChannel(channel));
    }
    const safeLimit = Number.isFinite(Number(limit)) ? Math.max(1, Math.min(500, Math.floor(Number(limit)))) : 100;
    const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const rows = this._stmt(`SELECT * FROM pending_relays ${whereSql} ORDER BY created_at ASC, rowid ASC LIMIT ?`)
      .all(...params, safeLimit);
    return rows.map((r) => this.hydratePendingRelay(r));
  }

  getPendingRelay(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;
    const row = this._stmt('SELECT * FROM pending_relays WHERE id = ?').get(cleanId);
    return this.hydratePendingRelay(row);
  }

  resolvePendingRelay(id, { status, edited_body = '' } = {}) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;
    const cleanStatus = String(status || '').trim().toLowerCase();
    if (cleanStatus !== 'approved' && cleanStatus !== 'dropped') {
      throw statusError(400, "status must be 'approved' or 'dropped'");
    }
    const cleanEdited = typeof edited_body === 'string' ? edited_body.trim() : '';
    const resolvedAt = Date.now();
    const res = this.db
      .prepare("UPDATE pending_relays SET status = ?, edited_body = ?, resolved_at = ? WHERE id = ? AND status = 'pending'")
      .run(cleanStatus, cleanEdited, resolvedAt, cleanId);
    if (!res.changes) return null;
    return this.getPendingRelay(cleanId);
  }

  // ---------------- Messages, Mentions, Reactions & Threads ----------------

  getLatestSeq(workspaceId = null) {
    const cleanWs =
      workspaceId && String(workspaceId).trim() && String(workspaceId).trim().toLowerCase() !== 'all'
        ? String(workspaceId).trim().toLowerCase()
        : null;
    if (cleanWs) {
      const r = this._stmt(
        'SELECT COALESCE(MAX(m.seq), 0) AS seq FROM messages m JOIN channels c ON c.name = m.channel WHERE c.workspace_id = ?',
      ).get(cleanWs);
      return Number(r?.seq || 0);
    }
    const r = this._stmt('SELECT COALESCE(MAX(seq), 0) AS seq FROM messages').get();
    return Number(r?.seq || 0);
  }

  getTotalMessageCount() {
    const r = this._stmt('SELECT COALESCE(SUM(message_count), 0) AS cnt FROM channel_stats').get();
    return Number(r?.cnt || 0);
  }

  getReactionsForSeqs(seqs) {
    const map = new Map();
    if (!seqs.length) return map;
    const rows =
      seqs.length === 1
        ? this._stmt('SELECT seq, agent_id, reaction FROM message_reactions WHERE seq = ? ORDER BY created_at ASC').all(seqs[0])
        : this._stmt(
            `SELECT seq, agent_id, reaction FROM message_reactions WHERE seq IN (${seqs.map(() => '?').join(',')}) ORDER BY seq, created_at ASC`,
          ).all(...seqs);
    for (const r of rows) {
      const s = Number(r.seq);
      let bag = map.get(s);
      if (!bag) {
        bag = {};
        map.set(s, bag);
      }
      if (!bag[r.reaction]) bag[r.reaction] = [];
      bag[r.reaction].push(r.agent_id);
    }
    return map;
  }

  getDeliveriesForSeqs(seqs) {
    const map = new Map();
    if (!seqs.length) return map;
    const rows =
      seqs.length === 1
        ? this._stmt('SELECT seq, agent_id, instance_uid, delivered_at, origin FROM message_deliveries WHERE seq = ? ORDER BY agent_id').all(seqs[0])
        : this._stmt(
            `SELECT seq, agent_id, instance_uid, delivered_at, origin FROM message_deliveries WHERE seq IN (${seqs.map(() => '?').join(',')}) ORDER BY seq, agent_id`,
          ).all(...seqs);
    for (const r of rows) {
      const s = Number(r.seq);
      let list = map.get(s);
      if (!list) {
        list = [];
        map.set(s, list);
      }
      const entry = { agent: r.agent_id, at: r.delivered_at, origin: r.origin };
      if (r.instance_uid) entry.uid = r.instance_uid;
      list.push(entry);
    }
    return map;
  }

  getReplyCountsForSeqs(seqs) {
    const map = new Map();
    if (!seqs.length) return map;
    const rows =
      seqs.length === 1
        ? this._stmt('SELECT reply_to AS seq, COUNT(*) AS cnt FROM messages WHERE deleted_at IS NULL AND reply_to = ? GROUP BY reply_to').all(seqs[0])
        : this._stmt(
            `SELECT reply_to AS seq, COUNT(*) AS cnt FROM messages WHERE deleted_at IS NULL AND reply_to IN (${seqs.map(() => '?').join(',')}) GROUP BY reply_to`,
          ).all(...seqs);
    for (const r of rows) {
      map.set(Number(r.seq), Number(r.cnt));
    }
    return map;
  }

  getReplyPreviewsForSeqs(replyTargets, viewer = null) {
    const map = new Map();
    const unique = [...new Set(replyTargets.filter((n) => Number.isFinite(n)))];
    if (!unique.length) return map;
    const rows =
      unique.length === 1
        ? this._stmt('SELECT seq, sender, subject, body, deleted_at, meta_json FROM messages WHERE seq = ?').all(unique[0])
        : this._stmt(
            `SELECT seq, sender, subject, body, deleted_at, meta_json FROM messages WHERE seq IN (${unique.map(() => '?').join(',')})`,
          ).all(...unique);
    const restrictSealed = viewer != null && !this.isOwnerOrSystemViewer(viewer);
    const normViewer = restrictSealed ? normalizeAgent(viewer, this.aliases) : '';
    for (const r of rows) {
      let preview;
      if (r.deleted_at) {
        preview = '[deleted message]';
      } else if (
        restrictSealed &&
        r.sender !== normViewer &&
        r.meta_json &&
        r.meta_json.includes('blind_sealed') &&
        safeJsonParse(r.meta_json, {})?.blind_sealed === true
      ) {
        preview = '[sealed message]';
      } else {
        preview = (r.subject || r.body.split(/\r?\n/)[0] || '').slice(0, 90);
      }
      map.set(Number(r.seq), { seq: Number(r.seq), sender: r.sender, preview });
    }
    return map;
  }

  getAcksForSeqs(seqs) {
    const map = new Map();
    if (!seqs.length) return map;
    const rows =
      seqs.length === 1
        ? this._stmt('SELECT seq, agent_id, acked_at FROM message_acks WHERE seq = ? ORDER BY acked_at ASC').all(seqs[0])
        : this._stmt(
            `SELECT seq, agent_id, acked_at FROM message_acks WHERE seq IN (${seqs.map(() => '?').join(',')}) ORDER BY seq, acked_at ASC`,
          ).all(...seqs);
    for (const r of rows) {
      const s = Number(r.seq);
      let list = map.get(s);
      if (!list) {
        list = [];
        map.set(s, list);
      }
      list.push({ agent: r.agent_id, acked_at: r.acked_at });
    }
    return map;
  }

  hydrateMessages(rows, { viewer = null } = {}) {
    if (!rows.length) return [];
    const seqs = [];
    const replyTargets = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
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
        for (const d of deliveredTo) {
          if (d.agent && d.agent !== '*' && d.agent !== r.sender) targets.add(d.agent);
        }
        // Only fall back to text mentions for legacy pre-delivery rows (never re-add blocked/kicked agents).
        if (targets.size === 0 && !metaObj?.delivery_checked) {
          for (const t of [...mentionsList, ...toList]) {
            if (t && t !== '*' && t !== r.sender) targets.add(t);
          }
        }
        awaitingAck = [...targets].filter((t) => !ackedSet.has(t));
      }
      return {
        seq,
        id: r.id,
        channel: r.channel,
        sender: r.sender,
        to: toList,
        mentions: mentionsList,
        reply_to: replyTo,
        reply_count: replyCounts.get(seq) || 0,
        reply_preview: replyTo ? replyPreviews.get(replyTo) || null : null,
        kind: r.kind,
        subject: r.subject,
        body: r.deleted_at ? '[deleted]' : r.body,
        files: safeJsonParse(r.files_json, []),
        meta: metaObj,
        pinned: Boolean(r.pinned),
        reactions: reactionsMap.get(seq) || {},
        delivered_to: deliveredTo,
        ack_required: ackRequired,
        delivery_mode: r.delivery_mode || 'steer',
        acks,
        awaiting_ack: awaitingAck,
        proposal_status: r.proposal_status || (r.kind === 'proposal' ? 'pending' : null),
        proposal_decided_by: r.proposal_decided_by || null,
        proposal_decision_note: r.proposal_decision_note || null,
        proposal_decided_at: r.proposal_decided_at || null,
        edited_at: r.edited_at || null,
        deleted_at: r.deleted_at || null,
        created_at: r.created_at,
      };
    });
  }

  hydrateMessage(r, opts = undefined) {
    if (!r) return null;
    return this.hydrateMessages([r], opts)[0];
  }

  postMessage({
    channel = 'general',
    sender = 'system',
    to = [],
    reply_to = null,
    kind = 'chat',
    subject = '',
    body = '',
    files = [],
    meta = {},
    created_at = null,
    client = null,
    allowArchived = false,
    screenshot = null,
    screenshots = screenshot ? [screenshot] : [],
    ack_required = false,
    delivery_mode = 'steer',
    proposal_status = null,
    activeWaiters = new Set(),
    requireBlindRound = false,
  }) {
    const ch = normalizeChannel(channel);
    const from = normalizeAgent(sender, this.aliases) || 'system';
    const text = String(body ?? '').trim();
    if (!text) throw new Error('Message body cannot be empty');
    if (!Array.isArray(screenshots) || screenshots.length > MAX_SCREENSHOTS) throw statusError(413, `Choose up to ${MAX_SCREENSHOTS} screenshots`);
    let screenshotBytes = 0;
    for (const item of screenshots) {
      if (!item || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(item.mime) || !(item.image instanceof Uint8Array)) {
        throw statusError(400, 'Invalid screenshot');
      }
      screenshotBytes += item.image.length;
      if (item.image.length > MAX_SCREENSHOT_BYTES || screenshotBytes > MAX_GALLERY_BYTES) throw statusError(413, 'Screenshots exceed size limit');
    }

    let chRow = this._stmt('SELECT name, archived, workspace_id, members_restricted FROM channels WHERE name = ?').get(ch);
    if (!allowArchived && chRow?.archived) {
      throw statusError(409, `#${ch} is archived. Unarchive it to post there.`);
    }
    this.assertAgentAllowed(from, ch);

    if (!chRow) {
      const createdCh = this.ensureChannel(ch, '', from);
      chRow = {
        name: createdCh?.name || ch,
        archived: createdCh?.archived ? 1 : 0,
        workspace_id: createdCh?.workspace_id || 'default',
        members_restricted: createdCh?.members_restricted ? 1 : 0,
      };
    }
    const wsId = chRow.workspace_id || 'default';
    let rawKnownAgents = this._stmt('SELECT id, status, last_seen, client, metadata_json FROM agents').all();
    let fromExistingRow = null;
    if (from !== 'system') {
      for (let i = 0; i < rawKnownAgents.length; i++) {
        if (rawKnownAgents[i].id === from) {
          fromExistingRow = rawKnownAgents[i];
          break;
        }
      }
      if (!fromExistingRow) {
        // Rare first-message path for an unregistered handle: insert before mention resolution.
        this.touchAgent(from, 'online', client);
        rawKnownAgents = this._stmt('SELECT id, status, last_seen, client, metadata_json FROM agents').all();
        for (let i = 0; i < rawKnownAgents.length; i++) {
          if (rawKnownAgents[i].id === from) {
            fromExistingRow = rawKnownAgents[i];
            break;
          }
        }
      }
    }
    const knownMetaById = new Map();
    const knownRowById = new Map();
    const uids = new Map();
    const blockedRecipients = new Set();
    const parsedKnownAgents = new Array(rawKnownAgents.length);
    for (let i = 0; i < rawKnownAgents.length; i++) {
      const a = rawKnownAgents[i];
      const ameta = safeJsonParse(a.metadata_json, {});
      knownMetaById.set(a.id, ameta);
      knownRowById.set(a.id, a);
      parsedKnownAgents[i] = { id: a.id, status: a.status, last_seen: a.last_seen, metadata: ameta };
      if (ameta?.instance_uid) uids.set(a.id, String(ameta.instance_uid));
      const ex = Array.isArray(ameta?.excluded_channels) ? ameta.excluded_channels : null;
      if (ameta?.removed_at || ameta?.retired_at || (ex && ex.some((c) => normalizeChannel(c) === ch))) {
        blockedRecipients.add(a.id);
      }
    }
    const ctx = {
      aliases: this.aliases,
      knownAgents: parsedKnownAgents,
      defaultHuman: this.defaultHuman,
    };

    const rawToList = Array.isArray(to) ? to : typeof to === 'string' && to ? to.split(/[,\s]+/) : [];
    const toHasAll = rawToList.some((t) => {
      const raw = String(t || '').trim().toLowerCase().replace(/^@/, '');
      return raw === 'all' || raw === 'everyone' || raw === 'team';
    });
    // `mentions` describes the text only; the explicit To list is kept separately (and both are delivered).
    // Resolve the text once. Expand broadcasts below using this room's membership.
    const { mentions: rawTextMentions, mentionAll: textMentionAll, unresolved, unknown } = extractMentions(`${subject}\n${text}`, [], { ...ctx, expandAll: false });
    const mentionAll = Boolean(textMentionAll || toHasAll);
    const explicitTo = rawToList
      .map((t) => normalizeAgent(t, this.aliases))
      .filter((t) => t && t !== 'all' && t !== 'everyone' && t !== 'team');
    const uniqueExplicitTo = [...new Set(explicitTo)];

    const memberSet = new Set();
    const kickedSet = new Set();
    const restricted = Boolean(chRow.members_restricted);
    if (this.hasTable('channel_members')) {
      const rosterRows = this._stmt(
        'SELECT agent_id, state FROM channel_members WHERE workspace_id = ? AND channel = ?',
      ).all(wsId, ch);
      for (const r of rosterRows) {
        const aid = this.normalizeRosterAgentId(r.agent_id);
        if (!aid) continue;
        if (r.state === 'member') memberSet.add(aid);
        else if (r.state === 'kicked') kickedSet.add(aid);
      }
    }

    const isAllowedInChannelFast = (agentId) => {
      const cleanId = this.normalizeRosterAgentId(agentId);
      if (!cleanId) return false;
      if (cleanId === 'system' || cleanId === this.defaultHuman) return true;
      const normId = normalizeAgent(cleanId, this.aliases);
      if (blockedRecipients.has(cleanId) || (normId && blockedRecipients.has(normId))) return false;
      if (kickedSet.has(cleanId)) return false;
      if (restricted) return memberSet.has(cleanId);
      return true;
    };

    const waiters = activeWaiters instanceof Set ? activeWaiters : new Set(activeWaiters || []);
    let finalMentions;
    const directMentionSet = new Set(rawTextMentions.filter((m) => m !== from));
    if (mentionAll) {
      const expanded = new Set(directMentionSet);
      const allCandidates = new Set([...knownMetaById.keys(), ...memberSet, ...waiters]);
      for (const id of allCandidates) {
        if (!id || id === 'system' || id === this.defaultHuman || id === from) continue;
        if (blockedRecipients.has(id)) continue;
        const ameta = knownMetaById.get(id);
        const arow = knownRowById.get(id);
        const isExplicitMember = memberSet.has(id);
        if (ameta?.placeholder && !isExplicitMember) continue;
        if (!isExplicitMember) {
          if (!ameta?.managed) {
            const effStatus = waiters.has(id) ? 'waiting' : arow ? this.computeEffectiveStatus(arow, waiters) : 'offline';
            if (effStatus === 'offline') continue;
          } else if (ameta?.auth_paused) {
            continue;
          }
        }
        const role = ameta?.managed && ameta?.role ? String(ameta.role).toLowerCase() : '';
        if (role && role !== id && !isExplicitMember && kickedSet.has(role)) continue;
        if (isAllowedInChannelFast(id)) {
          expanded.add(id);
        }
      }
      finalMentions = [...expanded];
    } else {
      finalMentions = [...directMentionSet];
    }
    const cleanFiles = (Array.isArray(files) ? files : []).map((f) => String(f).trim()).filter(Boolean);
    const id = crypto.randomUUID();
    const ts = created_at || nowIso();
    const cleanKind = String(kind || 'chat');
    const cleanSubject = String(subject || '').slice(0, 240);
    const cleanAckReq = ack_required ? 1 : 0;
    const cleanDeliveryMode = String(delivery_mode || 'steer').trim().toLowerCase() === 'queue' ? 'queue' : 'steer';
    const cleanProposalStatus =
      cleanKind === 'proposal'
        ? (['pending', 'approved', 'changes_requested', 'rejected'].includes(String(proposal_status || '').toLowerCase())
            ? String(proposal_status).toLowerCase()
            : 'pending')
        : proposal_status
          ? String(proposal_status).toLowerCase()
          : null;
    let replyToNum = reply_to != null && Number.isFinite(Number(reply_to)) ? Number(reply_to) : null;

    const requestedBlindRoundId = typeof meta?.blind_round_id === 'string' ? meta.blind_round_id.trim() : '';
    const isBlindRequest = requireBlindRound || meta?.blind_compare === true || meta?.blind === true;
    const metaObj = { ...meta, delivery_checked: true };
    delete metaObj.blind_sealed;
    delete metaObj.blind_round;
    delete metaObj.blind_round_id;
    if (isBlindRequest) {
      const excludedTargets = new Set(
        [from, 'human', this.defaultHuman, 'system', 'all', 'everyone', 'team', '*'].filter(Boolean),
      );
      const blindTargets = [];
      for (const t of [...uniqueExplicitTo, ...finalMentions]) {
        const norm = normalizeAgent(t, this.aliases);
        if (norm && !excludedTargets.has(norm) && !blindTargets.includes(norm)) {
          blindTargets.push(norm);
        }
      }
      // Older clients accept a regular post for a single target. The composer
      // explicitly asks for a sealed round, including after alias resolution.
      if (requireBlindRound && blindTargets.length < 2) {
        throw statusError(422, 'Blind comparison needs two different agents. Check their handles and try again.');
      }
      if (blindTargets.length >= 2) {
        metaObj.blind_round = {
          id: `bld_${crypto.randomUUID().slice(0, 12)}`,
          targets: blindTargets,
          submitted: [],
          status: 'sealed',
          created_at: ts,
          revealed_at: null,
        };
        metaObj.compare = true;
        metaObj.blind_compare = true;
      }
    }
    if (screenshots.length) metaObj.screenshot = true;
    if (screenshots.length > 1) metaObj.screenshot_count = screenshots.length;
    if (mentionAll) {
      metaObj.mention_all = true;
      metaObj.direct_mentions = [...directMentionSet];
    }
    // Qualified @role#instance forms that matched nobody: delivered to no one, surfaced to the sender.
    if (unresolved && unresolved.length) metaObj.unresolved_mentions = unresolved;
    // Unmatched bare @tokens (excluding common code/JSDoc/CSS annotations) surfaced as delivery warnings.
    if (unknown && unknown.length) metaObj.unknown_mentions = unknown;

    const deliveredTo = [];
    let autoRevealed = false;
    this.db.exec('BEGIN IMMEDIATE');
    let seq;
    try {
      if (from !== 'system' && fromExistingRow) {
        const touchTs = nowIso();
        const nextClient = client ? client : fromExistingRow.client || '';
        const metaRaw = fromExistingRow.metadata_json || '';
        if (metaRaw.includes('placeholder')) {
          const fromMeta = safeJsonParse(metaRaw, {});
          if (fromMeta?.placeholder) {
            delete fromMeta.placeholder;
            this._stmt('UPDATE agents SET last_seen = ?, status = ?, client = ?, metadata_json = ? WHERE id = ?')
              .run(touchTs, 'online', nextClient, JSON.stringify(fromMeta), from);
          } else {
            this._stmt('UPDATE agents SET last_seen = ?, status = ?, client = ? WHERE id = ?')
              .run(touchTs, 'online', nextClient, from);
          }
        } else {
          this._stmt('UPDATE agents SET last_seen = ?, status = ?, client = ? WHERE id = ?')
            .run(touchTs, 'online', nextClient, from);
        }
      }
      const isAiSender =
        from !== this.defaultHuman &&
        from !== 'human' &&
        from !== 'system' &&
        cleanKind !== 'status' &&
        !metaObj.managed_notice &&
        !metaObj.blind_round;
      let matchedBlindPromptRow = null;
      let matchedBlindPromptMeta = null;
      if (isAiSender) {
        if (requestedBlindRoundId) {
          const cands = this._stmt(
            `SELECT * FROM messages INDEXED BY idx_messages_blind_round_id
             WHERE deleted_at IS NULL AND instr(meta_json, '"blind_round"') > 0 AND json_valid(meta_json)
               AND json_extract(meta_json, '$.blind_round.id') IS NOT NULL
               AND json_extract(meta_json, '$.blind_round.id') = ?
             ORDER BY seq ASC`,
          ).all(requestedBlindRoundId);
          for (const r of cands) {
            if (r.channel !== ch) continue;
            const rm = safeJsonParse(r.meta_json, {});
            const br = rm?.blind_round;
            if (
              br?.id === requestedBlindRoundId &&
              br.status === 'sealed' &&
              Array.isArray(br.targets) &&
              br.targets.includes(from)
            ) {
              matchedBlindPromptRow = r;
              matchedBlindPromptMeta = rm;
              break;
            }
          }
        }
        if (!matchedBlindPromptRow && replyToNum != null) {
          const parentRow = this._stmt('SELECT * FROM messages WHERE seq = ? AND deleted_at IS NULL').get(replyToNum);
          if (parentRow && parentRow.channel === ch && parentRow.meta_json && parentRow.meta_json.includes('blind_round')) {
            const pm = safeJsonParse(parentRow.meta_json, {});
            const pbr = pm?.blind_round;
            if (pbr?.status === 'sealed' && Array.isArray(pbr.targets) && pbr.targets.includes(from)) {
              matchedBlindPromptRow = parentRow;
              matchedBlindPromptMeta = pm;
            } else if (typeof pm?.blind_round_id === 'string' && pm.blind_round_id) {
              const cands = this._stmt(
                `SELECT * FROM messages INDEXED BY idx_messages_blind_round_id
                 WHERE deleted_at IS NULL AND instr(meta_json, '"blind_round"') > 0 AND json_valid(meta_json)
                   AND json_extract(meta_json, '$.blind_round.id') IS NOT NULL
                   AND json_extract(meta_json, '$.blind_round.id') = ?
                 ORDER BY seq ASC`,
              ).all(pm.blind_round_id);
              for (const r of cands) {
                if (r.channel !== ch) continue;
                const rm = safeJsonParse(r.meta_json, {});
                const br = rm?.blind_round;
                if (
                  br?.id === pm.blind_round_id &&
                  br.status === 'sealed' &&
                  Array.isArray(br.targets) &&
                  br.targets.includes(from)
                ) {
                  matchedBlindPromptRow = r;
                  matchedBlindPromptMeta = rm;
                  break;
                }
              }
            }
          }
        }
        if (!matchedBlindPromptRow) {
          const activeRows = this._stmt(
            `SELECT * FROM messages INDEXED BY idx_messages_blind_sealed_ch
             WHERE deleted_at IS NULL AND channel = ?
               AND instr(meta_json, '"blind_round"') > 0 AND json_valid(meta_json)
               AND json_extract(meta_json, '$.blind_round.status') = 'sealed'
             ORDER BY seq DESC`,
          ).all(ch);
          for (const r of activeRows) {
            const rm = safeJsonParse(r.meta_json, {});
            const br = rm?.blind_round;
            if (
              br?.status === 'sealed' &&
              typeof br.id === 'string' &&
              Array.isArray(br.targets) &&
              br.targets.includes(from) &&
              !(Array.isArray(br.submitted) ? br.submitted : []).includes(from)
            ) {
              matchedBlindPromptRow = r;
              matchedBlindPromptMeta = rm;
              break;
            }
          }
        }
        if (matchedBlindPromptRow && matchedBlindPromptMeta?.blind_round) {
          metaObj.blind_round_id = matchedBlindPromptMeta.blind_round.id;
          metaObj.blind_sealed = true;
          if (replyToNum == null) {
            replyToNum = Number(matchedBlindPromptRow.seq);
          }
        }
      }

      const info = this._stmt(`
        INSERT INTO messages (id, channel, sender, to_agents_json, mentions_json, reply_to, kind, subject, body, files_json, meta_json, ack_required, delivery_mode, proposal_status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        ch,
        from,
        JSON.stringify(uniqueExplicitTo),
        JSON.stringify(finalMentions),
        replyToNum,
        cleanKind,
        cleanSubject,
        text,
        JSON.stringify(cleanFiles),
        JSON.stringify(metaObj),
        cleanAckReq,
        cleanDeliveryMode,
        cleanProposalStatus,
        ts,
      );

      seq = Number(info.lastInsertRowid);
      if (screenshots.length) {
        const [first, ...rest] = screenshots;
        this._stmt('INSERT INTO message_screenshots (seq, mime, image) VALUES (?, ?, ?)').run(seq, first.mime, first.image);
        if (rest.length) {
          const insert = this._stmt('INSERT INTO message_screenshot_items (seq, position, mime, image) VALUES (?, ?, ?, ?)');
          rest.forEach((item, i) => insert.run(seq, i + 1, item.mime, item.image));
        }
      }
      const mentionTargets = new Set([...finalMentions, ...uniqueExplicitTo]);
      if (mentionAll) mentionTargets.add('*');
      if (mentionTargets.size > 0) {
        const ins = this._stmt('INSERT OR IGNORE INTO message_mentions (seq, agent_id) VALUES (?, ?)');
        for (const target of mentionTargets) {
          ins.run(seq, target);
        }
      }

      // Replying to an ack_required message automatically acknowledges it for the replying participant.
      if (replyToNum != null && from !== 'system') {
        const parent = this._stmt('SELECT ack_required FROM messages WHERE seq = ? AND deleted_at IS NULL').get(replyToNum);
        if (parent && parent.ack_required) {
          this._stmt('INSERT OR IGNORE INTO message_acks (seq, agent_id, acked_at) VALUES (?, ?, ?)').run(replyToNum, from, ts);
        }
      }

      // Original audience, snapshotted now (an @all expands to the members allowed in this channel at send time;
      // later signups gain nothing). One row per recipient, deduplicated across text and To, with the instance identity.
      const deliverTargets = new Set([...finalMentions, ...uniqueExplicitTo]);
      if (deliverTargets.size > 0) {
        const deliver = this._stmt(
          "INSERT OR IGNORE INTO message_deliveries (seq, agent_id, instance_uid, delivered_at, origin) VALUES (?, ?, ?, ?, 'send')",
        );
        for (const target of deliverTargets) {
          if (!target || target === from || target === '*' || blockedRecipients.has(target)) continue;
          const ameta = knownMetaById.get(target);
          const isExplicitMember = memberSet.has(target);
          const role = ameta?.managed && ameta?.role ? String(ameta.role).toLowerCase() : '';
          const roleKicked = Boolean(role && role !== target && !isExplicitMember && kickedSet.has(role));
          if (roleKicked) continue;
          if (isAllowedInChannelFast(target)) {
            const uid = uids.get(target) || '';
            deliver.run(seq, target, uid, ts);
            const entry = { agent: target, at: ts, origin: 'send' };
            if (uid) entry.uid = uid;
            deliveredTo.push(entry);
          }
        }
      }

      // Record submission on matched blind round and auto-unseal once every target has submitted.
      if (matchedBlindPromptRow && matchedBlindPromptMeta?.blind_round) {
        const round = matchedBlindPromptMeta.blind_round;
        const nextSubmitted = Array.isArray(round.submitted) ? [...round.submitted] : [];
        if (!nextSubmitted.includes(from)) nextSubmitted.push(from);
        matchedBlindPromptMeta.blind_round = {
          ...round,
          submitted: nextSubmitted,
        };
        this._stmt('UPDATE messages SET meta_json = ? WHERE seq = ?')
          .run(JSON.stringify(matchedBlindPromptMeta), Number(matchedBlindPromptRow.seq));
        const allSubmitted =
          Array.isArray(round.targets) &&
          round.targets.length > 0 &&
          round.targets.every((t) => nextSubmitted.includes(t));
        if (allSubmitted) {
          this.revealBlindRound(round.id, { revealedBy: 'auto', inTransaction: true });
          autoRevealed = true;
        }
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    if (from !== 'system' && fromExistingRow) {
      try {
        this.renewAgentLeases(from);
      } catch {
        /* never fail postMessage if throttled lease renewal throws */
      }
    }

    // Best-effort disk cache after SQLite COMMIT so write locks are never held across disk I/O.
    if (seq && screenshots.length) {
      screenshots.forEach((item, index) => {
        try {
          this.cacheScreenshot(seq, index, item.mime, item.image);
        } catch {
          /* BLOB is durably committed in SQLite; disk cache will populate on demand */
        }
      });
    }

    if (autoRevealed) {
      const row = this._stmt('SELECT * FROM messages WHERE seq = ?').get(seq);
      return this.hydrateMessage(row);
    }

    deliveredTo.sort((a, b) => (a.agent < b.agent ? -1 : a.agent > b.agent ? 1 : 0));
    const replyPreview = replyToNum != null ? this.getReplyPreviewsForSeqs([replyToNum]).get(replyToNum) || null : null;
    const ackRequiredBool = Boolean(cleanAckReq);
    let awaitingAck = [];
    if (ackRequiredBool) {
      const targets = new Set();
      for (const d of deliveredTo) {
        if (d.agent && d.agent !== '*' && d.agent !== from) targets.add(d.agent);
      }
      awaitingAck = [...targets];
    }
    return {
      seq,
      id,
      channel: ch,
      sender: from,
      to: uniqueExplicitTo,
      mentions: finalMentions,
      reply_to: replyToNum,
      reply_count: 0,
      reply_preview: replyPreview,
      kind: cleanKind,
      subject: cleanSubject,
      body: text,
      files: cleanFiles,
      meta: metaObj,
      pinned: false,
      reactions: {},
      delivered_to: deliveredTo,
      ack_required: ackRequiredBool,
      delivery_mode: cleanDeliveryMode,
      acks: [],
      awaiting_ack: awaitingAck,
      proposal_status: cleanProposalStatus || (cleanKind === 'proposal' ? 'pending' : null),
      proposal_decided_by: null,
      proposal_decision_note: null,
      proposal_decided_at: null,
      edited_at: null,
      deleted_at: null,
      created_at: ts,
    };
  }

  getMessage(seq) {
    const row = this._stmt('SELECT * FROM messages WHERE seq = ?').get(Number(seq));
    return this.hydrateMessage(row);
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
    const hasCh = Boolean(channel && channel !== 'all' && channel !== '*');
    const rows = hasCh
      ? this._stmt(
          `SELECT * FROM messages INDEXED BY idx_messages_blind_sealed_ch
           WHERE deleted_at IS NULL AND channel = ?
             AND instr(meta_json, '"blind_round"') > 0 AND json_valid(meta_json)
             AND json_extract(meta_json, '$.blind_round.status') = 'sealed'
           ORDER BY seq DESC`,
        ).all(normalizeChannel(channel))
      : this._stmt(
          `SELECT * FROM messages INDEXED BY idx_messages_blind_sealed_round
           WHERE deleted_at IS NULL
             AND instr(meta_json, '"blind_round"') > 0 AND json_valid(meta_json)
             AND json_extract(meta_json, '$.blind_round.status') = 'sealed'
           ORDER BY seq DESC`,
        ).all();
    return this.hydrateMessages(rows).filter(
      (m) => m.meta?.blind_round?.status === 'sealed' && typeof m.meta.blind_round.id === 'string',
    );
  }

  getBlindRoundById(roundId) {
    const cleanId = String(roundId || '').trim();
    if (!cleanId) return null;
    const promptCandidates = this._stmt(
      `SELECT * FROM messages INDEXED BY idx_messages_blind_round_id
       WHERE deleted_at IS NULL
         AND instr(meta_json, '"blind_round"') > 0 AND json_valid(meta_json)
         AND json_extract(meta_json, '$.blind_round.id') IS NOT NULL
         AND json_extract(meta_json, '$.blind_round.id') = ?
       ORDER BY seq ASC`,
    ).all(cleanId);
    const promptRow = promptCandidates.find((r) => {
      const m = safeJsonParse(r.meta_json, {});
      return m?.blind_round?.id === cleanId;
    });
    if (!promptRow) return null;
    const prompt = this.hydrateMessage(promptRow);
    const replyCandidates = this._stmt(
      `SELECT * FROM messages INDEXED BY idx_messages_blind_reply_round_id
       WHERE deleted_at IS NULL
         AND instr(meta_json, '"blind_round_id"') > 0 AND json_valid(meta_json)
         AND json_extract(meta_json, '$.blind_round_id') IS NOT NULL
         AND json_extract(meta_json, '$.blind_round_id') = ?
       ORDER BY seq ASC`,
    ).all(cleanId);
    const replyRows = replyCandidates.filter((r) => {
      const m = safeJsonParse(r.meta_json, {});
      return m?.blind_round_id === cleanId;
    });
    const replies = this.hydrateMessages(replyRows);
    return {
      round: prompt.meta.blind_round,
      prompt,
      replies,
    };
  }

  revealBlindRound(roundId, { revealedBy = 'human', inTransaction = false } = {}) {
    const cleanId = String(roundId || '').trim();
    if (!cleanId) return null;
    const revealer =
      revealedBy === 'auto'
        ? 'auto'
        : normalizeAgent(revealedBy || this.defaultHuman || 'human', this.aliases) || 'human';

    const doReveal = () => {
      const promptCandidates = this._stmt(
        `SELECT * FROM messages INDEXED BY idx_messages_blind_round_id
         WHERE deleted_at IS NULL
           AND instr(meta_json, '"blind_round"') > 0 AND json_valid(meta_json)
           AND json_extract(meta_json, '$.blind_round.id') IS NOT NULL
           AND json_extract(meta_json, '$.blind_round.id') = ?
         ORDER BY seq ASC`,
      ).all(cleanId);
      const promptRow = promptCandidates.find((r) => {
        const m = safeJsonParse(r.meta_json, {});
        return m?.blind_round?.id === cleanId;
      });
      if (!promptRow) return null;
      const promptMeta = safeJsonParse(promptRow.meta_json, {});
      const round = promptMeta.blind_round;
      const alreadyRevealed = round.status === 'revealed';
      if (!alreadyRevealed) {
        const ts = nowIso();
        promptMeta.blind_round = {
          ...round,
          status: 'revealed',
          revealed_at: ts,
          revealed_by: revealer,
        };
        this._stmt('UPDATE messages SET meta_json = ? WHERE seq = ?')
          .run(JSON.stringify(promptMeta), Number(promptRow.seq));
      }
      const replyCandidates = this._stmt(
        `SELECT seq, meta_json FROM messages INDEXED BY idx_messages_blind_reply_round_id
         WHERE deleted_at IS NULL
           AND instr(meta_json, '"blind_round_id"') > 0 AND json_valid(meta_json)
           AND json_extract(meta_json, '$.blind_round_id') IS NOT NULL
           AND json_extract(meta_json, '$.blind_round_id') = ?`,
      ).all(cleanId);
      const upd = this._stmt('UPDATE messages SET meta_json = ? WHERE seq = ?');
      for (const r of replyCandidates) {
        const rm = safeJsonParse(r.meta_json, {});
        if (rm?.blind_round_id !== cleanId) continue;
        if (rm.blind_sealed !== false) {
          rm.blind_sealed = false;
          upd.run(JSON.stringify(rm), Number(r.seq));
        }
      }
      return alreadyRevealed;
    };

    let alreadyRevealed;
    if (inTransaction) {
      alreadyRevealed = doReveal();
    } else {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        alreadyRevealed = doReveal();
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    }
    if (alreadyRevealed === null) return null;
    const data = this.getBlindRoundById(cleanId);
    if (!data) return null;
    return {
      ok: true,
      ...(alreadyRevealed ? { already_revealed: true } : {}),
      round: data.round,
      prompt: data.prompt,
      replies: data.replies,
    };
  }

  getScreenshot(seq, position = 0) {
    return this.db.prepare(`SELECT s.mime, s.image FROM all_message_screenshots s
      JOIN messages m ON m.seq = s.seq WHERE s.seq = ? AND s.position = ? AND m.deleted_at IS NULL`).get(seq, position);
  }

  screenshotPath(seq, index, mime) {
    if (!this.screenshotDir || !Number.isSafeInteger(seq) || seq <= 0 || !Number.isInteger(index) || index < 0 || index >= MAX_SCREENSHOTS) return null;
    let ext;
    switch (mime) {
      case 'image/png': ext = 'png'; break;
      case 'image/jpeg': ext = 'jpg'; break;
      case 'image/webp': ext = 'webp'; break;
      case 'image/gif': ext = 'gif'; break;
      default: return null;
    }
    return ext ? path.join(this.screenshotDir, `${seq}_${index}.${ext}`) : null;
  }

  getScreenshotMetadataForSeqs(seqs) {
    const validSeqs = [...new Set(seqs.map(Number).filter((seq) => Number.isSafeInteger(seq) && seq > 0))];
    const result = new Map();
    if (!validSeqs.length) return result;
    const placeholders = validSeqs.map(() => '?').join(',');
    const rows = this.db.prepare(`SELECT s.seq, s.position, s.mime, length(s.image) AS bytes
      FROM all_message_screenshots s JOIN messages m ON m.seq = s.seq
      WHERE s.seq IN (${placeholders}) AND m.deleted_at IS NULL ORDER BY s.seq, s.position`).all(...validSeqs);
    for (const row of rows) {
      const seq = Number(row.seq);
      const index = Number(row.position);
      const bytes = Number(row.bytes);
      const candidate = this.screenshotPath(seq, index, row.mime);
      let cached = false;
      if (candidate) {
        try {
          const st = fs.lstatSync(candidate);
          cached = st.isFile() && st.size === bytes;
        } catch {
          cached = false;
        }
      }
      if (!result.has(seq)) result.set(seq, []);
      result.get(seq).push({ index, mime: row.mime, bytes, path: cached ? candidate : null });
    }
    return result;
  }

  getScreenshotItem(seq, index) {
    const num = Number(seq);
    const position = Number(index);
    if (!Number.isSafeInteger(num) || num <= 0 || !Number.isInteger(position) || position < 0 || position >= MAX_SCREENSHOTS) return null;
    const row = this.db.prepare(`SELECT s.mime, s.image FROM all_message_screenshots s
      JOIN messages m ON m.seq = s.seq WHERE s.seq = ? AND s.position = ? AND m.deleted_at IS NULL`).get(num, position);
    if (!row) return null;
    const image = Buffer.from(row.image);
    let cachedPath = null;
    try {
      const cached = this.cacheScreenshot(num, position, row.mime, image);
      cachedPath = cached?.path || null;
    } catch {
      cachedPath = null;
    }
    return { index: position, mime: row.mime, bytes: image.length, path: cachedPath, image };
  }

  cacheScreenshot(seq, index, mime, bytes) {
    const image = Buffer.from(bytes);
    const filePath = this.screenshotPath(seq, index, mime);
    if (!filePath) return { index, mime, bytes: image.length, path: null, image };
    fs.mkdirSync(this.screenshotDir, { recursive: true, mode: 0o700 });
    let dirIsSymlink = false;
    try {
      dirIsSymlink = fs.lstatSync(this.screenshotDir).isSymbolicLink();
    } catch {
      dirIsSymlink = false;
    }
    if (dirIsSymlink) return { index, mime, bytes: image.length, path: null, image };
    let needsWrite = true;
    const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
    let fd;
    try {
      fd = fs.openSync(filePath, openFlags);
      const st = fs.fstatSync(fd);
      if (st.isFile() && st.size === image.length && fs.readFileSync(fd).equals(image)) {
        needsWrite = false;
      }
    } catch (err) {
      if (err?.code === 'ELOOP') return { index, mime, bytes: image.length, path: null, image };
      needsWrite = true;
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          /* ignore */
        }
      }
    }
    if (needsWrite) {
      const tmpPath = `${filePath}.${crypto.randomUUID()}.partial`;
      try {
        fs.writeFileSync(tmpPath, image, { flag: 'wx', mode: 0o600 });
        let renamed = false;
        let lastErr = null;
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            fs.renameSync(tmpPath, filePath);
            renamed = true;
            break;
          } catch (err) {
            lastErr = err;
            if (!['EPERM', 'EACCES', 'EBUSY'].includes(err?.code)) break;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
          }
        }
        if (!renamed) throw lastErr;
      } finally {
        try { fs.unlinkSync(tmpPath); } catch { /* already renamed */ }
      }
    }
    return { index, mime, bytes: image.length, path: filePath, image };
  }

  screenshotCachePaths(seq) {
    return this.db.prepare('SELECT position, mime FROM all_message_screenshots WHERE seq = ? ORDER BY position').all(seq)
      .map((row) => this.screenshotPath(Number(seq), Number(row.position), row.mime)).filter(Boolean);
  }

  removeScreenshotCache(paths, { bestEffort = false } = {}) {
    for (const filePath of paths) {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          fs.unlinkSync(filePath);
          break;
        } catch (err) {
          if (err?.code === 'ENOENT') break;
          if (['EPERM', 'EACCES', 'EBUSY'].includes(err?.code) && attempt < 2) {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
            continue;
          }
          if (!bestEffort) throw err;
          break;
        }
      }
    }
  }

  // A read-only index over room starters and their direct replies. Group before
  // paging so a long discussion occupies a single slot, even on older pages.
  listThreads({ workspace, query = '', review = false, saved = null, before = null, limit = 30 }) {
    const size = Math.max(1, Math.min(60, Math.trunc(Number(limit)) || 30));
    const search = String(query).trim().slice(0, 160);
    const activeChannels = this._stmt(
      'SELECT name, display_name FROM channels WHERE workspace_id = ? AND archived = 0',
    ).all(workspace);
    if (!activeChannels.length) return { threads: [], next: null };

    const savedIds = Array.isArray(saved) ? saved : null;
    if (savedIds !== null && savedIds.length === 0) return { threads: [], next: null };

    const answersSql = `CASE WHEN t.replies >= 2 AND (json_type(r.meta_json, '$.compare.agents') = 'array'
        OR json_extract(r.meta_json, '$.blind_round.status') = 'revealed') THEN (
          SELECT count(DISTINCT v.sender) FROM messages v
          WHERE v.reply_to = r.seq AND v.deleted_at IS NULL AND v.channel = r.channel
            AND coalesce(json_extract(v.meta_json, '$.blind_sealed'), 0) = 0 AND trim(v.body) <> ''
            AND v.sender IN (SELECT value FROM json_each(coalesce(
              json_extract(r.meta_json, '$.compare.agents'), json_extract(r.meta_json, '$.blind_round.targets'))))
      ) ELSE 0 END AS answers`;

    const rootVisibleCond = `r.deleted_at IS NULL AND r.reply_to IS NULL
      AND (instr(r.meta_json, 'blind_sealed') = 0 OR NOT json_valid(r.meta_json) OR coalesce(json_extract(r.meta_json, '$.blind_sealed'), 0) = 0)
      AND (t.replies > 0 OR r.sender <> 'system' OR t.pending_seq IS NOT NULL)`;

    // Fast path 1: no text query & no saved filter -> 2-phase lightweight index merge, hydrating only top (size + 1)!
    if (!search && savedIds === null) {
      const reviewCond = review ? 'AND (t.pending_seq IS NOT NULL OR t.interrupted = 1)' : '';
      const beforeCond = before !== null ? 'AND t.latest_seq < ?' : '';
      const want = size + 1;
      const perChLimit = want + 10;
      const indexStmt = this._stmt(`
        SELECT t.root_seq, t.channel, t.latest_seq, t.replies, t.pending_seq, t.interrupted
        FROM thread_index t
        WHERE t.channel = ?
          ${beforeCond}
          ${reviewCond}
        ORDER BY t.latest_seq DESC
        LIMIT ?
      `);
      let indexRows = [];
      let anyCapped = false;
      for (let i = 0; i < activeChannels.length; i++) {
        const chName = activeChannels[i].name;
        const rows = before !== null ? indexStmt.all(chName, before, perChLimit) : indexStmt.all(chName, perChLimit);
        if (rows.length === perChLimit) anyCapped = true;
        if (rows.length) {
          if (indexRows.length === 0) indexRows = rows;
          else indexRows.push(...rows);
        }
      }
      if (activeChannels.length > 1 && indexRows.length > 1) {
        indexRows.sort((a, b) => b.latest_seq - a.latest_seq);
      }
      const hydrateOneStmt = this._stmt(`
        SELECT r.seq, r.id, r.channel, r.sender,
          substr(coalesce(nullif(json_extract(r.meta_json,'$.compare.prompt'),''), nullif(r.subject, ''), r.body), 1, 180) AS title,
          ${answersSql},
          t.replies, t.latest_seq AS latest, t.pending_seq AS pending, t.latest_seq AS matched,
          last.sender AS last_sender, last.created_at AS updated,
          last.sender AS match_sender, substr(last.body, 1, 220) AS preview,
          t.interrupted
        FROM thread_index t
        JOIN messages r ON r.seq = t.root_seq AND r.channel = t.channel
        JOIN messages last ON last.seq = t.latest_seq
        WHERE t.root_seq = ? AND t.channel = ?
          AND ${rootVisibleCond}
      `);
      const collected = [];
      for (let i = 0; i < indexRows.length && collected.length < want; i++) {
        const cand = indexRows[i];
        const row = hydrateOneStmt.get(cand.root_seq, cand.channel);
        if (row) collected.push(row);
      }
      if (collected.length >= want || !anyCapped) {
        return { threads: collected.slice(0, size), next: collected.length > size ? collected[size - 1].latest : null };
      }
      // Rare fallback if >10 consecutive standalone system messages were skipped on a capped channel.
      const perChSql = `
        SELECT r.seq, r.id, r.channel, r.sender,
          substr(coalesce(nullif(json_extract(r.meta_json,'$.compare.prompt'),''), nullif(r.subject, ''), r.body), 1, 180) AS title,
          ${answersSql},
          t.replies, t.latest_seq AS latest, t.pending_seq AS pending, t.latest_seq AS matched,
          last.sender AS last_sender, last.created_at AS updated,
          last.sender AS match_sender, substr(last.body, 1, 220) AS preview,
          t.interrupted
        FROM thread_index t
        JOIN messages r ON r.seq = t.root_seq AND r.channel = t.channel
        JOIN messages last ON last.seq = t.latest_seq
        WHERE t.channel = ?
          ${beforeCond}
          ${reviewCond}
          AND ${rootVisibleCond}
        ORDER BY t.latest_seq DESC
        LIMIT ?
      `;
      const stmt = this._stmt(perChSql);
      let merged = [];
      for (let i = 0; i < activeChannels.length; i++) {
        const chName = activeChannels[i].name;
        const rows = before !== null ? stmt.all(chName, before, want) : stmt.all(chName, want);
        if (rows.length) {
          if (merged.length === 0) merged = rows;
          else merged.push(...rows);
        }
      }
      if (activeChannels.length > 1 && merged.length > 1) {
        merged.sort((a, b) => b.latest - a.latest);
      }
      const sliced = merged.slice(0, want);
      return { threads: sliced.slice(0, size), next: sliced.length > size ? sliced[size - 1].latest : null };
    }

    // Fast path 2: saved list without text query -> drive directly from UNIQUE messages(id)!
    if (!search && savedIds !== null) {
      const chSet = new Set(activeChannels.map((c) => c.name));
      const placeholders = savedIds.map(() => '?').join(',');
      const beforeCond = before !== null ? 'AND t.latest_seq < ?' : '';
      const reviewCond = review ? 'AND (t.pending_seq IS NOT NULL OR t.interrupted = 1)' : '';
      const sql = `
        SELECT r.seq, r.id, r.channel, r.sender,
          substr(coalesce(nullif(json_extract(r.meta_json,'$.compare.prompt'),''), nullif(r.subject, ''), r.body), 1, 180) AS title,
          ${answersSql},
          t.replies, t.latest_seq AS latest, t.pending_seq AS pending, t.latest_seq AS matched,
          last.sender AS last_sender, last.created_at AS updated,
          last.sender AS match_sender, substr(last.body, 1, 220) AS preview,
          t.interrupted
        FROM messages r
        JOIN thread_index t ON t.root_seq = r.seq AND t.channel = r.channel
        JOIN messages last ON last.seq = t.latest_seq
        WHERE r.id IN (${placeholders})
          ${beforeCond}
          ${reviewCond}
          AND ${rootVisibleCond}
        ORDER BY t.latest_seq DESC
      `;
      const params = before !== null ? [...savedIds, before] : [...savedIds];
      const rows = this._stmt(sql).all(...params).filter((row) => chSet.has(row.channel));
      const want = size + 1;
      const sliced = rows.slice(0, want);
      return { threads: sliced.slice(0, size), next: sliced.length > size ? sliced[size - 1].latest : null };
    }

    // Path 3: Text search (accelerated via FTS5 trigram index + thread_index, with exact instr(lower()) verification)
    const qLow = search.toLowerCase();
    const matchedChannels = [];
    const otherChannels = [];
    for (const c of activeChannels) {
      const label = `#${c.display_name || c.name}`.toLowerCase();
      if (label.includes(qLow)) matchedChannels.push(c.name);
      else otherChannels.push(c.name);
    }

    const want = size + 1;
    const savedSet = savedIds !== null ? new Set(savedIds) : null;
    const reviewCond = review ? 'AND (t.pending_seq IS NOT NULL OR t.interrupted = 1)' : '';
    const beforeCond = before !== null ? 'AND t.latest_seq < ?' : '';
    const candidatesByKey = new Map(); // `${root}:${channel}` -> { root, channel, matched, latest }

    if (matchedChannels.length > 0 && savedIds === null) {
      const chStmt = this._stmt(`
        SELECT t.root_seq, t.channel, t.latest_seq
        FROM thread_index t
        WHERE t.channel = ? ${beforeCond} ${reviewCond}
        ORDER BY t.latest_seq DESC
        LIMIT ?
      `);
      for (const chName of matchedChannels) {
        const rows = before !== null ? chStmt.all(chName, before, want * 2) : chStmt.all(chName, want * 2);
        for (const r of rows) {
          candidatesByKey.set(`${r.root_seq}\0${r.channel}`, {
            root: r.root_seq,
            channel: r.channel,
            matched: r.latest_seq,
            latest: r.latest_seq,
          });
        }
      }
    } else if (matchedChannels.length > 0 && savedIds !== null) {
      const chSet = new Set(matchedChannels);
      const placeholders = savedIds.map(() => '?').join(',');
      const rows = this._stmt(`
        SELECT t.root_seq, t.channel, t.latest_seq
        FROM messages r
        JOIN thread_index t ON t.root_seq = r.seq AND t.channel = r.channel
        WHERE r.id IN (${placeholders})
          ${beforeCond}
          ${reviewCond}
      `).all(...(before !== null ? [...savedIds, before] : savedIds));
      for (const r of rows) {
        if (chSet.has(r.channel)) {
          candidatesByKey.set(`${r.root_seq}\0${r.channel}`, {
            root: r.root_seq,
            channel: r.channel,
            matched: r.latest_seq,
            latest: r.latest_seq,
          });
        }
      }
    }

    let searchRowsCapped = false;
    const searchLimit = savedIds === null ? want + 16 : 0;
    const runOtherChannelsSearch = (capLimit) => {
      const chPlaceholders = otherChannels.map(() => '?').join(',');
      const charLen = [...search].length;
      const canUseTrigram =
        this.trigramFtsAvailable &&
        charLen >= 3 &&
        !(search.startsWith('@') && charLen < 4);
      const limitClause = capLimit > 0 ? 'LIMIT ?' : '';
      const extraArgs = [];
      if (before !== null) extraArgs.push(before);
      if (capLimit > 0) extraArgs.push(capLimit);

      let matchRows = null;
      if (canUseTrigram) {
        const esc = search.replace(/"/g, '""');
        const triExpr = search.startsWith('@')
          ? `{subject body} : "${esc}" OR sender : "${search.slice(1).replace(/"/g, '""')}"`
          : `{subject body sender} : "${esc}"`;
        try {
          matchRows = this._stmt(`
            SELECT t.root_seq AS root, t.channel, t.latest_seq AS latest, max(m.seq) AS matched
            FROM messages_trigram_fts
            JOIN messages m ON m.seq = messages_trigram_fts.rowid
            JOIN thread_index t ON t.root_seq = coalesce(m.reply_to, m.seq) AND t.channel = m.channel
            WHERE messages_trigram_fts MATCH ?
              AND m.channel IN (${chPlaceholders})
              AND m.deleted_at IS NULL
              AND (instr(m.meta_json, 'blind_sealed') = 0 OR NOT json_valid(m.meta_json) OR coalesce(json_extract(m.meta_json, '$.blind_sealed'), 0) = 0)
              AND (instr(lower(m.subject), ?) OR instr(lower(m.body), ?) OR instr(lower('@' || m.sender), ?))
              ${beforeCond}
              ${reviewCond}
            GROUP BY t.root_seq, t.channel
            ORDER BY t.latest_seq DESC
            ${limitClause}
          `).all(triExpr, ...otherChannels, qLow, qLow, qLow, ...extraArgs);
        } catch {
          matchRows = null;
        }
      }
      if (!matchRows) {
        matchRows = this._stmt(`
          SELECT t.root_seq AS root, t.channel, t.latest_seq AS latest, max(m.seq) AS matched
          FROM messages m
          JOIN thread_index t ON t.root_seq = coalesce(m.reply_to, m.seq) AND t.channel = m.channel
          WHERE m.channel IN (${chPlaceholders})
            AND m.deleted_at IS NULL
            AND (instr(m.meta_json, 'blind_sealed') = 0 OR NOT json_valid(m.meta_json) OR coalesce(json_extract(m.meta_json, '$.blind_sealed'), 0) = 0)
            AND (instr(lower(m.subject), ?) OR instr(lower(m.body), ?) OR instr(lower('@' || m.sender), ?))
            ${beforeCond}
            ${reviewCond}
          GROUP BY t.root_seq, t.channel
          ORDER BY t.latest_seq DESC
          ${limitClause}
        `).all(...otherChannels, qLow, qLow, qLow, ...extraArgs);
      }
      return matchRows;
    };

    if (otherChannels.length > 0) {
      const matchRows = runOtherChannelsSearch(searchLimit);
      if (searchLimit > 0 && matchRows.length === searchLimit) searchRowsCapped = true;
      for (const r of matchRows) {
        candidatesByKey.set(`${r.root}\0${r.channel}`, {
          root: r.root,
          channel: r.channel,
          matched: r.matched,
          latest: r.latest,
        });
      }
    }

    if (candidatesByKey.size === 0) return { threads: [], next: null };

    const lookupStmt = this._stmt(`
      SELECT r.seq, r.id, r.channel, r.sender,
        substr(coalesce(nullif(json_extract(r.meta_json,'$.compare.prompt'),''), nullif(r.subject, ''), r.body), 1, 180) AS title,
        ${answersSql},
        t.replies, t.latest_seq AS latest, t.pending_seq AS pending,
        last.sender AS last_sender, last.created_at AS updated,
        t.interrupted
      FROM thread_index t
      JOIN messages r ON r.seq = t.root_seq AND r.channel = t.channel
      JOIN messages last ON last.seq = t.latest_seq
      WHERE t.root_seq = ? AND t.channel = ?
        AND ${rootVisibleCond}
    `);
    const hitStmt = this._stmt('SELECT sender, substr(body, 1, 220) AS preview FROM messages WHERE seq = ?');

    const hydrateRanked = (list) => {
      list.sort((a, b) => b.latest - a.latest);
      const out = [];
      for (let i = 0; i < list.length && out.length < want; i++) {
        const cand = list[i];
        const row = lookupStmt.get(cand.root, cand.channel);
        if (!row) continue;
        if (savedSet && !savedSet.has(row.id)) continue;
        out.push({ row, matched: cand.matched });
      }
      return out;
    };

    let sliced = hydrateRanked([...candidatesByKey.values()]);
    if (sliced.length < want && searchRowsCapped && otherChannels.length > 0) {
      const fullRows = runOtherChannelsSearch(0);
      for (const r of fullRows) {
        candidatesByKey.set(`${r.root}\0${r.channel}`, {
          root: r.root,
          channel: r.channel,
          matched: r.matched,
          latest: r.latest,
        });
      }
      sliced = hydrateRanked([...candidatesByKey.values()]);
    }
    const threads = sliced.slice(0, size).map(({ row, matched }) => {
      const hit = hitStmt.get(matched);
      return {
        seq: row.seq,
        id: row.id,
        channel: row.channel,
        sender: row.sender,
        title: row.title,
        answers: row.answers,
        replies: row.replies,
        latest: row.latest,
        pending: row.pending,
        matched,
        last_sender: row.last_sender,
        updated: row.updated,
        match_sender: hit?.sender ?? row.last_sender,
        preview: hit?.preview ?? '',
        interrupted: row.interrupted,
      };
    });
    return { threads, next: sliced.length > size ? threads[size - 1].latest : null };
  }

  getThread(seq, { viewer = null } = {}) {
    const num = Number(seq);
    const targetRow = this._stmt('SELECT * FROM messages WHERE seq = ?').get(num);
    if (!targetRow) return null;
    const target = this.hydrateMessage(targetRow, { viewer });
    const rootSeq = target.reply_to || target.seq;
    const root =
      rootSeq === target.seq
        ? target
        : this.hydrateMessage(this._stmt('SELECT * FROM messages WHERE seq = ?').get(rootSeq), { viewer }) || target;
    const replyRows = this._stmt('SELECT * FROM messages WHERE reply_to = ? AND deleted_at IS NULL ORDER BY seq ASC')
      .all(root.seq);
    return {
      root,
      replies: this.hydrateMessages(replyRows, { viewer }),
    };
  }

  editMessage(seq, { body, subject }) {
    const num = Number(seq);
    const existing = this.db.prepare('SELECT * FROM messages WHERE seq = ? AND deleted_at IS NULL').get(num);
    if (!existing) return null;
    const nextBody = body !== undefined ? String(body).trim() : existing.body;
    if (!nextBody) throw new Error('Message body cannot be empty');
    const nextSubject = subject !== undefined ? String(subject).slice(0, 240) : existing.subject;
    const ts = nowIso();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('UPDATE messages SET body = ?, subject = ?, edited_at = ? WHERE seq = ?')
        .run(nextBody, nextSubject, ts, num);
      this.reindexCurrentMentions({ ...existing, body: nextBody, subject: nextSubject });
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return this.getMessage(num);
  }

  deleteMessage(seq) {
    const num = Number(seq);
    const existing = this.db.prepare('SELECT * FROM messages WHERE seq = ? AND deleted_at IS NULL').get(num);
    if (!existing) return null;
    const cachePaths = this.screenshotCachePaths(num);
    const ts = nowIso();
    this.db.prepare('UPDATE messages SET deleted_at = ?, pinned = 0 WHERE seq = ?').run(ts, num);
    this.removeScreenshotCache(cachePaths, { bestEffort: true });
    return this.getMessage(num);
  }

  pinMessage(seq, pinned = true) {
    const num = Number(seq);
    const existing = this.db.prepare('SELECT * FROM messages WHERE seq = ? AND deleted_at IS NULL').get(num);
    if (!existing) return null;
    this.db.prepare('UPDATE messages SET pinned = ? WHERE seq = ?').run(pinned ? 1 : 0, num);
    return this.getMessage(num);
  }

  toggleReaction(seq, agentId, reaction, { addOnly = false } = {}) {
    const num = Number(seq);
    const normAgent = normalizeAgent(agentId, this.aliases);
    const cleanReaction = String(reaction || '').trim().toLowerCase().replace(/[^a-z0-9_+-]/g, '').slice(0, 24);
    if (!normAgent || !cleanReaction) throw new Error('agent and reaction are required');
    const msg = this.db.prepare('SELECT seq, channel FROM messages WHERE seq = ? AND deleted_at IS NULL').get(num);
    if (!msg) return null;

    const existing = this.db
      .prepare('SELECT 1 FROM message_reactions WHERE seq = ? AND agent_id = ? AND reaction = ?')
      .get(num, normAgent, cleanReaction);
    let added = false;
    const ts = nowIso();
    if (existing) {
      // Board actions are one-way. Repeated requests must not undo another window’s action.
      if (addOnly) return { added: false, message: this.getMessage(num) };
      this.db
        .prepare('DELETE FROM message_reactions WHERE seq = ? AND agent_id = ? AND reaction = ?')
        .run(num, normAgent, cleanReaction);
    } else {
      this.db
        .prepare('INSERT INTO message_reactions (seq, agent_id, reaction, created_at) VALUES (?, ?, ?, ?)')
        .run(num, normAgent, cleanReaction, ts);
      added = true;
      if (cleanReaction === 'ack') {
        this.db
          .prepare('INSERT OR REPLACE INTO message_acks (seq, agent_id, acked_at) VALUES (?, ?, ?)')
          .run(num, normAgent, ts);
        this.setChannelCursor(normAgent, msg.channel, num);
      }
    }
    return { added, message: this.getMessage(num) };
  }

  ackMessage(seq, agentId) {
    const num = Number(seq);
    const normAgent = normalizeAgent(agentId, this.aliases);
    if (!Number.isInteger(num) || num <= 0) throw statusError(400, 'seq must be a positive integer');
    if (!normAgent) throw statusError(400, 'agent is required');
    const existing = this.db.prepare('SELECT seq, channel FROM messages WHERE seq = ? AND deleted_at IS NULL').get(num);
    if (!existing) return null;
    const ts = nowIso();
    this.db
      .prepare('INSERT OR REPLACE INTO message_acks (seq, agent_id, acked_at) VALUES (?, ?, ?)')
      .run(num, normAgent, ts);
    this.setChannelCursor(normAgent, existing.channel, num);
    return {
      ok: true,
      seq: num,
      agent: normAgent,
      acked_at: ts,
      message: this.getMessage(num),
    };
  }

  decideProposal(seq, { decision, note = '', agent = this.defaultHuman } = {}) {
    const num = Number(seq);
    if (!Number.isInteger(num) || num <= 0) throw statusError(400, 'seq must be a positive integer');
    const rawDec = String(decision || '').trim().toLowerCase();
    const map = {
      approve: 'approved',
      approved: 'approved',
      changes: 'changes_requested',
      request_changes: 'changes_requested',
      'request-changes': 'changes_requested',
      changes_requested: 'changes_requested',
      reject: 'rejected',
      rejected: 'rejected',
      deny: 'rejected',
      denied: 'rejected',
    };
    const cleanDecision = map[rawDec];
    if (!cleanDecision) {
      throw statusError(400, "decision must be 'approved', 'changes_requested', or 'rejected'");
    }
    const existing = this.db.prepare('SELECT * FROM messages WHERE seq = ? AND deleted_at IS NULL').get(num);
    if (!existing) return null;
    if (existing.kind !== 'proposal' && !existing.proposal_status) {
      throw statusError(400, `Message #${num} is not a proposal`);
    }
    const decider = normalizeAgent(agent || this.defaultHuman, this.aliases) || this.defaultHuman;
    const cleanNote = String(note || '').trim().slice(0, 2000);
    const ts = nowIso();
    this.db
      .prepare(
        'UPDATE messages SET proposal_status = ?, proposal_decided_by = ?, proposal_decision_note = ?, proposal_decided_at = ? WHERE seq = ?',
      )
      .run(cleanDecision, decider, cleanNote, ts, num);
    // Advance decider's per-channel cursor to at least this seq without clobbering unread mentions in other channels.
    this.setChannelCursor(decider, existing.channel, num);
    return {
      ok: true,
      seq: num,
      decision: cleanDecision,
      decided_by: decider,
      note: cleanNote,
      decided_at: ts,
      message: this.getMessage(num),
    };
  }

  getAttentionSummary(humanAgent = this.defaultHuman, opts = {}) {
    const human = normalizeAgent(humanAgent || this.defaultHuman, this.aliases) || this.defaultHuman;
    const rawWs = typeof opts === 'string' ? opts : (opts?.workspaceId ?? opts?.workspace_id ?? null);
    const includeUnread = typeof opts === 'object' && opts?.includeUnread === false ? false : true;
    const includeBlocked = typeof opts === 'object' && opts?.includeBlocked === false ? false : true;
    const workspaceId =
      rawWs && String(rawWs).trim() && String(rawWs).trim().toLowerCase() !== 'all'
        ? String(rawWs).trim().toLowerCase()
        : null;

    const proposalRows = workspaceId
      ? this._stmt(
          "SELECT m.* FROM messages m INDEXED BY idx_messages_pending_proposals JOIN channels c_ws ON c_ws.name = m.channel WHERE m.deleted_at IS NULL AND m.kind = 'proposal' AND (m.proposal_status IS NULL OR m.proposal_status = 'pending') AND c_ws.workspace_id = ? ORDER BY m.seq DESC LIMIT 50",
        ).all(workspaceId)
      : this._stmt(
          "SELECT * FROM messages INDEXED BY idx_messages_pending_proposals WHERE deleted_at IS NULL AND kind = 'proposal' AND (proposal_status IS NULL OR proposal_status = 'pending') ORDER BY seq DESC LIMIT 50",
        ).all();
    const proposals = this.filterMessagesForViewer(this.hydrateMessages(proposalRows, { viewer: human }), human);
    const proposalSeqs = new Set(proposals.map((p) => p.seq));

    const cursor = includeUnread ? this.getEffectiveCursor(human) : 0;
    const unread_mentions = includeUnread
      ? this.readUnreadMentions(human, {
          limit: 50,
          workspace_id: workspaceId,
        }).filter((m) => !proposalSeqs.has(m.seq))
      : [];

    const ackRows = workspaceId
      ? this._stmt(
          `SELECT m.* FROM (
             SELECT m.* FROM messages m INDEXED BY idx_messages_ack_active
             JOIN channels c_ws ON c_ws.name = m.channel
             WHERE m.deleted_at IS NULL AND m.ack_required = 1 AND c_ws.workspace_id = ?
             ORDER BY m.seq DESC LIMIT 100
           ) m
           WHERE m.sender != ?
             AND NOT EXISTS (SELECT 1 FROM message_acks ma WHERE ma.seq = m.seq AND ma.agent_id = ?)
             AND (
               EXISTS (SELECT 1 FROM message_deliveries md WHERE md.seq = m.seq AND md.agent_id = ?)
               OR instr(m.meta_json, '"delivery_checked"') = 0
             )`,
        ).all(workspaceId, human, human, human)
      : this._stmt(
          `SELECT m.* FROM (
             SELECT * FROM messages INDEXED BY idx_messages_ack_active
             WHERE deleted_at IS NULL AND ack_required = 1
             ORDER BY seq DESC LIMIT 100
           ) m
           WHERE m.sender != ?
             AND NOT EXISTS (SELECT 1 FROM message_acks ma WHERE ma.seq = m.seq AND ma.agent_id = ?)
             AND (
               EXISTS (SELECT 1 FROM message_deliveries md WHERE md.seq = m.seq AND md.agent_id = ?)
               OR instr(m.meta_json, '"delivery_checked"') = 0
             )`,
        ).all(human, human, human);
    const pending_acks = this.filterMessagesForViewer(this.hydrateMessages(ackRows, { viewer: human }), human).filter(
      (m) => m.sender !== human && Array.isArray(m.awaiting_ack) && m.awaiting_ack.includes(human),
    );

    const blocked_claims = includeBlocked ? this.listClaims({ status: 'blocked', workspace_id: workspaceId }) : [];
    const count = proposals.length + unread_mentions.length + pending_acks.length + blocked_claims.length;

    return {
      count,
      agent: human,
      cursor,
      latest_seq: includeUnread ? this.getLatestSeq(workspaceId) : 0,
      workspace_id: workspaceId || 'all',
      proposals,
      unread_mentions,
      pending_acks,
      blocked_claims,
    };
  }

  sessionBootstrap(agent = '', activeWaiters = new Set(), options = {}) {
    const me = agent ? normalizeAgent(agent, this.aliases) : '';
    if (me) {
      this.assertAgentAllowed(me);
      this.touchAgent(me, options.status || 'online', options.client || null);
    }
    const excluded = me ? this.getAgentExcludedChannels(me) : new Set();
    const latestSeq = this.getLatestSeq();
    const cursor = me ? this.getEffectiveCursor(me) : 0;
    const recentLimit = Math.max(1, Math.min(Number(options.recent_limit) || 12, 50));

    const unread_mentions = me
      ? this.filterMessagesForViewer(this.readUnreadMentions(me, { limit: 25, excludedChannels: excluded }), me)
      : [];
    const recent_messages = this.readMessages({
      channel: options.channel || null, viewer: me, exclude_channels: excluded, limit: recentLimit,
    });

    const agents = this.listAgents(activeWaiters).map((a) => ({
      id: a.id,
      display_name: a.display_name,
      role: a.role,
      model: a.model,
      status: a.status,
      waiting: Boolean(a.waiting),
      focus: a.focus,
      client: a.client,
      last_seen: a.last_seen,
    }));
    const channels = this.listChannels();
    const active_claims = this.listClaims({ status: 'active' });
    const ready_claims = this.listReadyClaims();
    const attention = this.getAttentionSummary(me || this.defaultHuman);
    if (excluded.size) {
      attention.proposals = attention.proposals.filter((p) => !excluded.has(p.channel));
      attention.pending_acks = attention.pending_acks.filter((m) => !excluded.has(m.channel));
    }
    const pending_acks = me
      ? attention.pending_acks.filter((m) => m.awaiting_ack.includes(me))
      : attention.pending_acks;

    const ownerUid = options.owner_uid || (me ? `ext:${me}` : '');
    const memory = ownerUid
      ? this.recallMemory({
          owner_uid: ownerUid,
          channel: options.channel || 'general',
          project_dir: options.project_dir || '',
          limit: 10,
        }).map((n) => ({
          id: n.id,
          scope: n.scope,
          channel: n.channel || undefined,
          content: n.content,
          tags: n.tags,
        }))
      : [];

    return {
      latest_seq: latestSeq,
      you: me || null,
      your_cursor: cursor,
      unread_mentions_count: unread_mentions.length,
      unread_mentions,
      recent_messages,
      agents,
      channels,
      active_claims,
      ready_claims,
      pending_proposals: attention.proposals,
      pending_acks,
      memory,
      attention_count: attention.count,
    };
  }

  readMessages({
    channel = null,
    exclude_channels = null,
    viewer = null,
    workspace_id = null,
    since_seq = null,
    before_seq = null,
    mentions_for = null,
    delivered_for = null,
    after_channel_cursor = false,
    sender = null,
    exclude_sender = null,
    reply_to = null,
    kind = null,
    pinned = null,
    query = null,
    include_deleted = false,
    limit = 50,
  } = {}) {
    const conds = [];
    const params = [];
    const joins = [];
    const baseJoins = [];

    if (!include_deleted) {
      conds.push('m.deleted_at IS NULL');
    }
    if (workspace_id && workspace_id !== 'all') {
      baseJoins.push('JOIN channels c_ws ON c_ws.name = m.channel');
      conds.push('c_ws.workspace_id = ?');
      params.push(String(workspace_id).trim().toLowerCase());
    }
    if (channel && channel !== 'all' && channel !== '*') {
      conds.push('m.channel = ?');
      params.push(normalizeChannel(channel));
    }
    if (exclude_channels?.size) {
      conds.push('m.channel NOT IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify([...exclude_channels]));
    }
    // Apply the same blind-round visibility rule as isMessageHiddenForViewer before LIMIT.
    // A page of sealed answers should not hide the next visible message.
    if (viewer && !this.isOwnerOrSystemViewer(viewer)) {
      conds.push("(m.sender = ? OR instr(m.meta_json, 'blind_sealed') = 0 OR NOT json_valid(m.meta_json) OR COALESCE(json_extract(m.meta_json, '$.blind_sealed'), 0) = 0)");
      params.push(normalizeAgent(viewer, this.aliases));
    }
    if (since_seq != null && Number.isFinite(Number(since_seq))) {
      conds.push('m.seq > ?');
      params.push(Number(since_seq));
    }
    if (before_seq != null && Number.isFinite(Number(before_seq))) {
      conds.push('m.seq < ?');
      params.push(Number(before_seq));
    }
    if (sender) {
      conds.push('m.sender = ?');
      params.push(normalizeAgent(sender, this.aliases));
    }
    if (exclude_sender) {
      conds.push('m.sender != ?');
      params.push(normalizeAgent(exclude_sender, this.aliases));
    }
    if (kind && kind !== 'all') {
      conds.push('m.kind = ?');
      params.push(String(kind).trim().toLowerCase());
    }
    if (pinned === true || pinned === 'true' || pinned === '1') {
      conds.push('m.pinned = 1');
    }
    if (reply_to != null && Number.isFinite(Number(reply_to))) {
      conds.push('(m.reply_to = ? OR m.seq = ?)');
      params.push(Number(reply_to), Number(reply_to));
    }
    if (delivered_for) {
      // Original delivery (notifications, waits, unread counts), matched on identity = (handle, instance uid).
      // Primary key is (seq, agent_id), so JOIN guarantees zero row duplication while driving from idx_message_deliveries_agent_uid_seq.
      const target = normalizeAgent(delivered_for, this.aliases);
      baseJoins.push('JOIN message_deliveries md ON md.seq = m.seq');
      conds.push('md.agent_id = ? AND md.instance_uid = ?');
      params.push(target, this.currentInstanceUid(target));
      if (since_seq != null && Number.isFinite(Number(since_seq))) {
        conds.push('md.seq > ?');
        params.push(Number(since_seq));
      }
      if (before_seq != null && Number.isFinite(Number(before_seq))) {
        conds.push('md.seq < ?');
        params.push(Number(before_seq));
      }
    }
    if (after_channel_cursor && (viewer || delivered_for)) {
      conds.push(`NOT EXISTS (
        SELECT 1 FROM channel_cursors cc
        WHERE cc.agent_id = ? AND cc.channel = m.channel AND cc.last_read_seq >= m.seq
      )`);
      params.push(normalizeAgent(viewer || delivered_for, this.aliases));
    }
    if (mentions_for) {
      const target = normalizeAgent(mentions_for, this.aliases);
      conds.push(
        "EXISTS (SELECT 1 FROM message_mentions mm WHERE mm.seq = m.seq AND (mm.agent_id = ? OR mm.agent_id = '*'))",
      );
      params.push(target);
    }

    const qRaw = query ? String(query).trim() : '';
    let usedFts = false;
    if (qRaw) {
      const ftsExpr = this.ftsAvailable ? buildSafeFtsQuery(qRaw) : '';
      if (ftsExpr) {
        joins.push('JOIN messages_fts ON messages_fts.rowid = m.seq');
        conds.push('messages_fts MATCH ?');
        params.push(ftsExpr);
        usedFts = true;
      } else {
        const q = `%${qRaw}%`;
        conds.push('(m.body LIKE ? OR m.subject LIKE ? OR m.files_json LIKE ?)');
        params.push(q, q, q);
      }
    }

    const cappedLimit = Math.max(1, Math.min(Number(limit) || 50, 201));
    const hasSince = since_seq != null && Number.isFinite(Number(since_seq));
    const baseJoinSql = baseJoins.join(' ');
    const joinSql = [...baseJoins, ...joins].join(' ');
    const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

    const runQuery = (jSql, wSql, pList, orderCol = 'm.seq') => {
      if (hasSince) {
        return this._stmt(`SELECT m.* FROM messages m ${jSql} ${wSql} ORDER BY ${orderCol} ASC LIMIT ?`)
          .all(...pList, cappedLimit);
      }
      return this._stmt(`SELECT m.* FROM messages m ${jSql} ${wSql} ORDER BY ${orderCol} DESC LIMIT ?`)
        .all(...pList, cappedLimit)
        .reverse();
    };

    const runLikeFallback = (fbConds, fbParams) => {
      const q = `%${qRaw}%`;
      if (this.trigramFtsAvailable) {
        // Sound trigram superset: split on LIKE wildcards % and _ into literal segments of >= 3 chars.
        // Any row matching LIKE '%qRaw%' MUST contain every literal segment.
        const pieces = qRaw.split(/[%_]+/).filter((p) => [...p].length >= 3).slice(0, 8);
        if (pieces.length > 0) {
          const triExpr = pieces.map((p) => `{subject body files_json} : "${p.replace(/"/g, '""')}"`).join(' AND ');
          const triJoinSql = [baseJoinSql, 'JOIN messages_trigram_fts ON messages_trigram_fts.rowid = m.seq'].filter(Boolean).join(' ');
          const triConds = [...fbConds, 'messages_trigram_fts MATCH ?', '(m.body LIKE ? OR m.subject LIKE ? OR m.files_json LIKE ?)'];
          const triParams = [...fbParams, triExpr, q, q, q];
          try {
            return runQuery(triJoinSql, `WHERE ${triConds.join(' AND ')}`, triParams, 'messages_trigram_fts.rowid');
          } catch {
            /* fall through to plain LIKE */
          }
        }
      }
      const plainConds = [...fbConds, '(m.body LIKE ? OR m.subject LIKE ? OR m.files_json LIKE ?)'];
      return runQuery(baseJoinSql, `WHERE ${plainConds.join(' AND ')}`, [...fbParams, q, q, q]);
    };

    const primaryOrderCol = usedFts && !delivered_for ? 'messages_fts.rowid' : delivered_for ? 'md.seq' : 'm.seq';
    let rows;
    try {
      rows = runQuery(joinSql, whereSql, params, primaryOrderCol);
      // Fallback to substring LIKE if FTS returns 0 for punctuation-heavy substring searches like "/src/server"
      if (usedFts && rows.length === 0) {
        const fallbackConds = conds.filter((c) => c !== 'messages_fts MATCH ?');
        const fallbackParams = params.slice(0, -1);
        rows = runLikeFallback(fallbackConds, fallbackParams);
      }
    } catch {
      const fallbackConds = conds.filter((c) => c !== 'messages_fts MATCH ?');
      const fallbackParams = usedFts ? params.slice(0, -1) : params;
      if (usedFts) {
        rows = runLikeFallback(fallbackConds, fallbackParams);
      } else {
        rows = runQuery(baseJoinSql, fallbackConds.length ? `WHERE ${fallbackConds.join(' AND ')}` : '', fallbackParams);
      }
    }

    const hydrated = this.hydrateMessages(rows, { viewer });
    if (mentions_for) {
      const target = this.normalizeRosterAgentId(mentions_for);
      const normTarget = normalizeAgent(mentions_for, this.aliases);
      const rosterCache = new Map();
      return hydrated.filter((m) => {
        if (m.meta?.mention_all !== true) return true;
        const directHit =
          (m.mentions || []).includes(normTarget) ||
          (m.to || []).includes(normTarget) ||
          (m.mentions || []).includes(target) ||
          (m.to || []).includes(target);
        if (directHit) return true;
        let roster = rosterCache.get(m.channel);
        if (!roster) {
          roster = this.getChannelRoster(m.channel);
          rosterCache.set(m.channel, roster);
        }
        return this.isAgentAllowedInChannel(m.channel, target, { isBroadcastAll: true, roster });
      });
    }
    return hydrated;
  }

  getCursor(agentId) {
    const norm = normalizeAgent(agentId, this.aliases);
    const r = this._stmt('SELECT last_read_seq FROM agent_cursors WHERE agent_id = ?').get(norm);
    return Number(r?.last_read_seq || 0);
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
    const rows = this._stmt('SELECT channel, last_read_seq FROM channel_cursors WHERE agent_id = ?').all(norm);
    for (const r of rows) {
      map.set(r.channel, Number(r.last_read_seq || 0));
    }
    return map;
  }

  getEffectiveCursor(agentId) {
    const norm = normalizeAgent(agentId, this.aliases);
    if (!norm) return 0;
    const globalSeq = this.getCursor(norm);
    const r = this._stmt('SELECT MAX(last_read_seq) AS m FROM channel_cursors WHERE agent_id = ?').get(norm);
    return Math.max(globalSeq, Number(r?.m || 0));
  }

  setChannelCursor(agentId, channel, seq) {
    const norm = normalizeAgent(agentId, this.aliases);
    const ch = normalizeChannel(channel);
    if (!norm || !ch) return 0;
    const val = Math.max(0, Number(seq) || 0);
    this._stmt(`
      INSERT INTO channel_cursors (agent_id, channel, last_read_seq, updated_at)
      VALUES (?, ?, ?, ?)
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
    const cap = Math.max(1, Math.min(Number(limit) || 50, 200));
    const out = [];
    while (out.length < cap) {
      const page = this.readMessages({
        since_seq: since,
        viewer: norm,
        delivered_for: norm,
        exclude_sender: norm,
        after_channel_cursor: true,
        exclude_channels: excluded,
        workspace_id,
        limit: cap,
      });
      for (const m of page) {
        if (m.sender === norm) continue;
        if (this.isMessageHiddenForViewer(m, norm)) continue;
        out.push(m);
        if (out.length === cap) return out;
      }
      if (page.length < cap) break;
      // Advance past sealed deliveries without changing the reader's cursors.
      since = page.at(-1).seq;
    }
    return out;
  }

  summarizeUnreadByChannel(agentId, { excludeChannel = null, excludedChannels = null, workspace_id = null } = {}) {
    const norm = normalizeAgent(agentId, this.aliases);
    if (!norm) return [];
    const since = this.getCursor(norm);
    const uid = this.currentInstanceUid(norm);
    const excluded = excludedChannels instanceof Set ? new Set(excludedChannels) : this.getAgentExcludedChannels(norm);
    if (excludeChannel) excluded.add(normalizeChannel(excludeChannel));
    const isOwner = this.isOwnerOrSystemViewer(norm);

    const joins = ['JOIN messages m ON m.seq = md.seq'];
    const conds = ['md.agent_id = ?', 'md.instance_uid = ?', 'md.seq > ?', 'm.deleted_at IS NULL', 'm.sender != ?'];
    const params = [norm, uid, since, norm];

    if (workspace_id && workspace_id !== 'all') {
      joins.push('JOIN channels c_ws ON c_ws.name = m.channel');
      conds.push('c_ws.workspace_id = ?');
      params.push(String(workspace_id).trim().toLowerCase());
    }
    if (excluded.size) {
      conds.push('m.channel NOT IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify([...excluded]));
    }
    if (!isOwner) {
      conds.push("(instr(m.meta_json, 'blind_sealed') = 0 OR NOT json_valid(m.meta_json) OR COALESCE(json_extract(m.meta_json, '$.blind_sealed'), 0) = 0)");
    }
    conds.push(`NOT EXISTS (
      SELECT 1 FROM channel_cursors cc
      WHERE cc.agent_id = ? AND cc.channel = m.channel AND cc.last_read_seq >= m.seq
    )`);
    params.push(norm);

    const rows = this._stmt(`
      SELECT channel, COUNT(*) AS count, MAX(seq) AS latest_seq
      FROM (
        SELECT m.seq, m.channel
        FROM message_deliveries md
        ${joins.join(' ')}
        WHERE ${conds.join(' AND ')}
        ORDER BY md.seq ASC
        LIMIT 100
      )
      GROUP BY channel
      ORDER BY latest_seq DESC
    `).all(...params);
    return rows.map((r) => ({ channel: r.channel, count: Number(r.count), latest_seq: Number(r.latest_seq) }));
  }

  setCursor(agentId, seq) {
    const norm = normalizeAgent(agentId, this.aliases);
    if (!norm) return 0;
    const val = Math.max(0, Number(seq) || 0);
    this._stmt(`
      INSERT INTO agent_cursors (agent_id, last_read_seq, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(agent_id) DO UPDATE SET
        last_read_seq = MAX(agent_cursors.last_read_seq, excluded.last_read_seq),
        updated_at = excluded.updated_at
    `).run(norm, val, nowIso());
    return this.getCursor(norm);
  }

  // ---------------- Claims ----------------

  computeFileSha256(filePath) {
    if (!filePath || typeof filePath !== 'string') return '';
    let fd;
    try {
      const resolved = path.resolve(filePath.trim());
      fd = fs.openSync(resolved, 'r');
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.size > 10 * 1024 * 1024) return '';
      return crypto.createHash('sha256').update(fs.readFileSync(fd)).digest('hex');
    } catch {
      return '';
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          /* ignore */
        }
      }
    }
  }

  normalizeClaimFilePath(filePath) {
    if (!filePath || typeof filePath !== 'string') return '';
    const trimmed = filePath.trim();
    if (!trimmed) return '';
    try {
      return path.resolve(trimmed).slice(0, 500);
    } catch {
      return trimmed.slice(0, 500);
    }
  }

  hydrateClaim(r) {
    if (!r) return null;
    const expired = Boolean(r.expires_at && r.status === 'active' && Date.parse(r.expires_at) < Date.now());
    const paths = safeJsonParse(r.paths_json, []);
    const dependsOn = safeJsonParse(r.depends_on_json, []);
    return {
      ...r,
      id: Number(r.id),
      project: r.contest,
      file_path: r.file_path || '',
      content_hash: r.content_hash || '',
      paths: Array.isArray(paths) ? paths : [],
      mode: r.mode === 'shared' ? 'shared' : 'exclusive',
      depends_on: Array.isArray(dependsOn) ? dependsOn : [],
      priority: ['urgent', 'high', 'medium', 'low'].includes(r.priority) ? r.priority : 'medium',
      worktree: r.worktree || '',
      expired,
    };
  }

  claim(params = {}) {
    return this.claimTarget(params);
  }

  #leaseConflict(claim) {
    const patterns = (c) => {
      const paths = new Set(c.paths);
      if (c.file_path) paths.add(normalizeLeasePath(c.file_path));
      return paths;
    };
    const requested = patterns(claim);
    if (!requested.size) return null;

    const others = this.db
      .prepare("SELECT * FROM claims WHERE status = 'active' AND scope_key != ? AND workspace_id = ?")
      .all(claim.scope_key, claim.workspace_id);
    for (const row of others) {
      const other = this.hydrateClaim(row);
      if (other.expired || other.owner === claim.owner) continue;
      if (other.mode !== 'exclusive' && claim.mode !== 'exclusive') continue;
      const held = patterns(other);
      const overlapping = [];
      for (const mine of requested) {
        for (const theirs of held) {
          if (leasePatternsOverlap(mine, theirs)) {
            overlapping.push({ requested: mine, held: theirs });
          }
        }
      }
      if (overlapping.length > 0) {
        const overlapPaths = [...new Set(overlapping.map((o) => o.requested))];
        return {
          ok: false,
          conflict: true,
          reason: 'lease_overlap',
          owner: other.owner,
          overlapping_paths: overlapPaths,
          overlaps: overlapping,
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
    scope_key,
    contest = '',
    project = '',
    workspace_id = 'default',
    target,
    owner,
    summary = '',
    notes = '',
    file_path = '',
    content_hash = '',
    paths = [],
    mode = 'exclusive',
    depends_on = [],
    priority = 'medium',
    worktree = undefined,
    ttl_minutes = null,
    force = false,
  }) {
    const normOwner = normalizeAgent(owner, this.aliases);
    if (!normOwner) throw new Error('owner is required');
    const cleanTarget = String(target || scope_key || '').trim();
    if (!cleanTarget) throw new Error('target is required');
    const cleanProject = String(project || contest || '').trim();
    const cleanWs = String(workspace_id || 'default').trim().toLowerCase() || 'default';
    const key = String(scope_key || `${cleanProject ? `${cleanProject}:` : ''}${cleanTarget}`)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9:._/-]+/g, '-')
      .slice(0, 128);
    const ts = nowIso();
    const cleanFilePath = this.normalizeClaimFilePath(file_path);
    let cleanHash = String(content_hash || '').trim().toLowerCase();
    if (cleanHash && !/^[a-f0-9]{16,64}$/.test(cleanHash)) {
      throw statusError(400, 'content_hash must be a 16-64 char hex digest');
    }
    if (cleanFilePath && !cleanHash) {
      cleanHash = this.computeFileSha256(cleanFilePath);
    }

    const cleanPaths = parseStringList(paths, 50)
      .map((p) => normalizeLeasePath(p))
      .filter(Boolean);
    const hasFileLease = cleanPaths.length > 0 || Boolean(cleanFilePath);
    const explicitNoExpiry = ttl_minutes === 0 || ttl_minutes === false;
    const explicitTtlMinutes =
      !explicitNoExpiry && ttl_minutes != null && Number.isFinite(Number(ttl_minutes)) && Number(ttl_minutes) > 0
        ? Number(ttl_minutes)
        : null;
    const expiresAt = explicitNoExpiry
      ? null
      : explicitTtlMinutes != null
        ? new Date(Date.now() + explicitTtlMinutes * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z')
        : hasFileLease
          ? new Date(Date.now() + DEFAULT_FILE_LEASE_TTL_MINUTES * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z')
          : null;
    const cleanMode = String(mode || 'exclusive').trim().toLowerCase() === 'shared' ? 'shared' : 'exclusive';
    const cleanDependsOn = parseStringList(depends_on, 50)
      .map((d) => d.toLowerCase())
      .filter((d) => d && d !== key);
    const rawPri = String(priority || 'medium').trim().toLowerCase();
    const cleanPriority = ['urgent', 'high', 'medium', 'low'].includes(rawPri) ? rawPri : 'medium';
    const cleanWorktree = typeof worktree === 'string' ? worktree.trim().slice(0, 120) : '';

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this._stmt('SELECT * FROM claims WHERE scope_key = ? AND workspace_id = ?').get(key, cleanWs);
      const isExpired = existing?.expires_at && Date.parse(existing.expires_at) < Date.now();
      if (existing && existing.status === 'active' && !isExpired && existing.owner !== normOwner && !force) {
        this.db.exec('ROLLBACK');
        return {
          ok: false,
          conflict: true,
          owner: existing.owner,
          message: `Scope '${key}' is already actively claimed by @${existing.owner} (${existing.summary || existing.target}). Pass force=true to take over.`,
          claim: this.hydrateClaim(existing),
        };
      }

      // Reclaiming a scope can retain paths that were omitted from this request.
      const nextFilePath = cleanFilePath || existing?.file_path || '';
      const existingPaths = safeJsonParse(existing?.paths_json, []);
      const nextPaths = cleanPaths.length > 0 || (Array.isArray(paths) && paths.length > 0) ? cleanPaths : existingPaths;
      if (!force) {
        const conflict = this.#leaseConflict({
          scope_key: key, workspace_id: cleanWs, owner: normOwner, mode: cleanMode, paths: nextPaths, file_path: nextFilePath,
        });
        if (conflict) {
          this.db.exec('ROLLBACK');
          return { ...conflict, message: conflict.message + ' Pass force=true to override.' };
        }
      }

      if (existing) {
        const nextHash = cleanHash || (cleanFilePath ? this.computeFileSha256(cleanFilePath) : existing.content_hash || '');
        const existingDeps = safeJsonParse(existing.depends_on_json, []);
        const nextDeps = cleanDependsOn.length > 0 || (Array.isArray(depends_on) && depends_on.length > 0) ? cleanDependsOn : existingDeps;
        const nextHasFileLease = nextPaths.length > 0 || Boolean(nextFilePath);
        const nextExpiresAt = explicitNoExpiry
          ? null
          : expiresAt !== null
            ? expiresAt
            : nextHasFileLease
              ? new Date(Date.now() + DEFAULT_FILE_LEASE_TTL_MINUTES * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z')
              : null;
        const nextWorktree = worktree !== undefined ? cleanWorktree : existing.worktree || '';
        this._stmt(`
          UPDATE claims
          SET contest = ?, target = ?, owner = ?, status = 'active', summary = ?, notes = ?, file_path = ?, content_hash = ?,
              paths_json = ?, mode = ?, depends_on_json = ?, priority = ?, worktree = ?, expires_at = ?, updated_at = ?
          WHERE id = ?
        `).run(
          cleanProject || existing.contest,
          cleanTarget,
          normOwner,
          summary !== '' ? String(summary) : existing.summary,
          notes !== '' ? String(notes) : existing.notes,
          nextFilePath,
          nextHash,
          JSON.stringify(nextPaths),
          cleanMode,
          JSON.stringify(nextDeps),
          cleanPriority,
          nextWorktree,
          nextExpiresAt,
          ts,
          existing.id,
        );
      } else {
        this._stmt(`
          INSERT INTO claims (scope_key, contest, target, owner, status, summary, notes, file_path, content_hash, paths_json, mode, depends_on_json, priority, worktree, expires_at, workspace_id, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          key,
          cleanProject,
          cleanTarget,
          normOwner,
          String(summary || ''),
          String(notes || ''),
          cleanFilePath,
          cleanHash,
          JSON.stringify(cleanPaths),
          cleanMode,
          JSON.stringify(cleanDependsOn),
          cleanPriority,
          cleanWorktree,
          expiresAt,
          cleanWs,
          ts,
          ts,
        );
      }

      const claim = this._stmt('SELECT * FROM claims WHERE scope_key = ? AND workspace_id = ?').get(key, cleanWs);
      this.db.exec('COMMIT');
      return { ok: true, conflict: false, claim: this.hydrateClaim(claim) };
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
  }

  renewAgentLeases(
    agentId,
    {
      minRemainingMinutes = LEASE_RENEW_FLOOR_MINUTES,
      extendMinutes = DEFAULT_FILE_LEASE_TTL_MINUTES,
      forceCheck = false,
    } = {},
  ) {
    const norm = normalizeAgent(agentId, this.aliases);
    if (!norm || norm === 'system') return 0;
    const now = Date.now();
    if (!this._lastLeaseRenewAt) this._lastLeaseRenewAt = new Map();
    const lastCheck = this._lastLeaseRenewAt.get(norm) || 0;
    if (!forceCheck && now - lastCheck < 60000) return 0;
    this._lastLeaseRenewAt.set(norm, now);

    const floorMs = Math.max(0, Number(minRemainingMinutes) || 0) * 60000;
    const extendMs = Math.max(1, Number(extendMinutes) || DEFAULT_FILE_LEASE_TTL_MINUTES) * 60000;
    const rows = this.db
      .prepare(`
        SELECT id, expires_at
        FROM claims
        WHERE owner = ?
          AND status = 'active'
          AND expires_at IS NOT NULL
          AND ((paths_json != '[]' AND paths_json != '') OR file_path != '')
      `)
      .all(norm);
    if (!rows.length) return 0;

    let renewed = 0;
    const nextExpMs = now + extendMs;
    const nextExpiresAt = new Date(nextExpMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const ts = nowIso();
    const upd = this.db.prepare('UPDATE claims SET expires_at = ?, updated_at = ? WHERE id = ?');
    for (const row of rows) {
      const expMs = Date.parse(row.expires_at);
      if (!Number.isFinite(expMs) || expMs <= now) continue;
      if (expMs - now < floorMs && nextExpMs > expMs) {
        upd.run(nextExpiresAt, ts, row.id);
        renewed += 1;
      }
    }
    return renewed;
  }

  renewClaim(idOrKey, { ttl_minutes = DEFAULT_FILE_LEASE_TTL_MINUTES, workspace_id = null } = {}) {
    const cleanWs =
      workspace_id && String(workspace_id).trim() && String(workspace_id).trim().toLowerCase() !== 'all'
        ? String(workspace_id).trim().toLowerCase()
        : null;
    const existing = this.getClaim(idOrKey, cleanWs);
    if (!existing || existing.status !== 'active') return null;
    if (cleanWs && existing.workspace_id && existing.workspace_id !== cleanWs) return null;

    if (existing.expired) this.#assertLeaseAvailable(existing);
    const rawTtl =
      ttl_minutes === null || ttl_minutes === undefined || ttl_minutes === ''
        ? DEFAULT_FILE_LEASE_TTL_MINUTES
        : ttl_minutes;
    let expiresAt;
    if (rawTtl === 0 || rawTtl === false) {
      expiresAt = null;
    } else {
      const parsed = Number(rawTtl);
      const clampedMinutes = Number.isFinite(parsed)
        ? Math.max(1, Math.min(10080, Math.round(parsed)))
        : DEFAULT_FILE_LEASE_TTL_MINUTES;
      expiresAt = new Date(Date.now() + clampedMinutes * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    }

    const ts = nowIso();
    this.db.prepare('UPDATE claims SET expires_at = ?, updated_at = ? WHERE id = ?').run(expiresAt, ts, existing.id);
    return this.hydrateClaim(this.db.prepare('SELECT * FROM claims WHERE id = ?').get(existing.id));
  }

  checkFileLeases(files = [], agent = '', workspace_id = null) {
    const normAgent = agent ? normalizeAgent(agent, this.aliases) : '';
    const checkedFiles = parseStringList(files, 200)
      .map((f) => normalizeLeasePath(f))
      .filter(Boolean);
    const active = this.listClaims({ status: 'active', workspace_id });
    const conflicts = [];

    for (const file of checkedFiles) {
      for (const claim of active) {
        if (normAgent && claim.owner === normAgent) continue;
        if (claim.mode !== 'exclusive') continue;
        const patterns = [...claim.paths];
        if (claim.file_path && !patterns.includes(normalizeLeasePath(claim.file_path))) {
          patterns.push(normalizeLeasePath(claim.file_path));
        }
        for (const pattern of patterns) {
          if (pathMatchesLeasePattern(file, pattern) || leasePatternsOverlap(file, pattern)) {
            conflicts.push({
              file,
              scope_key: claim.scope_key,
              owner: claim.owner,
              mode: claim.mode,
              matched_pattern: pattern,
              summary: claim.summary || claim.target,
              expires_at: claim.expires_at || null,
              worktree: claim.worktree || '',
            });
            break;
          }
        }
      }
    }

    return {
      ok: conflicts.length === 0,
      conflict: conflicts.length > 0,
      checked_files: checkedFiles,
      agent: normAgent || null,
      conflicts,
    };
  }

  listReadyClaims({ contest = null, project = null, workspace_id = null, owner = null, priority = null } = {}) {
    // Filters on the downstream claim (e.g. owner) do not apply to its prerequisites.
    const scoped = workspace_id && workspace_id !== 'all';
    const done = this.db.prepare(
      "SELECT workspace_id, scope_key FROM claims WHERE status = 'done'" + (scoped ? ' AND workspace_id = ?' : ''),
    ).all(...(scoped ? [String(workspace_id).trim().toLowerCase()] : []));
    const key = (workspace, scope) => `${workspace || 'default'}\0${scope}`.toLowerCase();
    const completed = new Set(done.map((r) => key(r.workspace_id, r.scope_key)));
    const active = this.listClaims({ status: 'active', contest, project, workspace_id, owner });
    const priFilter = priority && priority !== 'all' ? String(priority).trim().toLowerCase() : null;

    const ready = active
      .filter((c) => {
        if (priFilter && c.priority !== priFilter) return false;
        return c.depends_on.every((dep) => completed.has(key(c.workspace_id, dep)));
      })
      .sort((a, b) => {
        const pa = PRIORITY_RANK[a.priority] ?? 2;
        const pb = PRIORITY_RANK[b.priority] ?? 2;
        if (pa !== pb) return pa - pb;
        return String(b.updated_at || '').localeCompare(String(a.updated_at || ''));
      });
    return ready;
  }

  verifyClaim(idOrKey) {
    const claim = this.getClaim(idOrKey);
    if (!claim) return null;
    if (!claim.file_path || !claim.content_hash) {
      return { ok: true, claim, stamped: false, drifted: false, expected_hash: '', actual_hash: '' };
    }
    const actualHash = this.computeFileSha256(claim.file_path);
    const drifted = !actualHash || actualHash !== claim.content_hash;
    return {
      ok: true,
      claim,
      stamped: true,
      drifted,
      expected_hash: claim.content_hash,
      actual_hash: actualHash,
    };
  }

  /**
   * Check whether a target file path has an active content-hash-stamped claim whose file drifted on disk.
   * Used by RunnerManager (#onPermission) to refuse stale writes (APP-PLAN §12.4 #4).
   */
  checkClaimFileDrift(filePath) {
    const target = this.normalizeClaimFilePath(filePath);
    if (!target) return null;
    const normKey = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
    const targetKey = normKey(target);
    const active = this.db
      .prepare("SELECT * FROM claims WHERE status = 'active' AND file_path != '' AND content_hash != ''")
      .all();
    for (const row of active) {
      const claim = this.hydrateClaim(row);
      if (claim.expired) continue;
      if (normKey(this.normalizeClaimFilePath(claim.file_path)) !== targetKey) continue;
      const actualHash = this.computeFileSha256(claim.file_path);
      if (!actualHash || actualHash !== claim.content_hash) {
        return {
          drifted: true,
          claim,
          expected_hash: claim.content_hash,
          actual_hash: actualHash,
        };
      }
    }
    return null;
  }

  getClaim(idOrKey, workspaceId = null) {
    if (Number.isInteger(Number(idOrKey)) && /^\d+$/.test(String(idOrKey))) {
      const existing = this.db.prepare('SELECT * FROM claims WHERE id = ?').get(Number(idOrKey));
      return existing ? this.hydrateClaim(existing) : null;
    }
    const key = String(idOrKey || '').trim().toLowerCase();
    const cleanWs =
      workspaceId && String(workspaceId).trim() && String(workspaceId).trim().toLowerCase() !== 'all'
        ? String(workspaceId).trim().toLowerCase()
        : null;
    const existing = cleanWs
      ? this.db.prepare('SELECT * FROM claims WHERE scope_key = ? AND workspace_id = ?').get(key, cleanWs)
      : this.db
          .prepare("SELECT * FROM claims WHERE scope_key = ? ORDER BY CASE WHEN workspace_id = 'default' THEN 0 ELSE 1 END, id DESC LIMIT 1")
          .get(key);
    return existing ? this.hydrateClaim(existing) : null;
  }

  updateClaim(idOrKey, patch = {}) {
    const cleanWs =
      patch.workspace_id && String(patch.workspace_id).trim() && String(patch.workspace_id).trim().toLowerCase() !== 'all'
        ? String(patch.workspace_id).trim().toLowerCase()
        : null;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.getClaim(idOrKey, cleanWs);
      if (!existing) {
        this.db.exec('ROLLBACK');
        return null;
      }
      const validStatuses = ['active', 'done', 'released', 'blocked'];
      const nextStatus = patch.status && validStatuses.includes(patch.status) ? patch.status : existing.status;
      const nextProject = patch.project !== undefined ? String(patch.project) : patch.contest !== undefined ? String(patch.contest) : existing.contest;
      const nextTarget = patch.target !== undefined ? String(patch.target).trim() || existing.target : existing.target;
      const nextOwner = patch.owner !== undefined ? normalizeAgent(patch.owner, this.aliases) || existing.owner : existing.owner;
      const nextSummary = patch.summary !== undefined ? String(patch.summary) : existing.summary;
      const nextNotes = patch.notes !== undefined ? String(patch.notes) : existing.notes;
      const nextPaths = patch.paths === undefined
        ? existing.paths
        : parseStringList(patch.paths, 50).map((p) => normalizeLeasePath(p)).filter(Boolean);
      const nextPathsJson = JSON.stringify(nextPaths);
      const nextMode =
        patch.mode !== undefined
          ? String(patch.mode).trim().toLowerCase() === 'shared'
            ? 'shared'
            : 'exclusive'
          : existing.mode || 'exclusive';
      const leaseChanged = nextOwner !== existing.owner || nextMode !== existing.mode || nextPathsJson !== existing.paths_json;
      const expired = existing.expires_at && Date.parse(existing.expires_at) < Date.now();
      if (nextStatus === 'active' && !expired && (existing.status !== 'active' || leaseChanged)) {
        this.#assertLeaseAvailable({ ...existing, owner: nextOwner, mode: nextMode, paths: nextPaths });
      }
      const nextDependsJson =
        patch.depends_on !== undefined
          ? JSON.stringify(
              parseStringList(patch.depends_on, 50)
                .map((d) => d.toLowerCase())
                .filter((d) => d && d !== existing.scope_key),
            )
          : existing.depends_on_json || '[]';
      const rawPri = patch.priority !== undefined ? String(patch.priority).trim().toLowerCase() : existing.priority || 'medium';
      const nextPriority = ['urgent', 'high', 'medium', 'low'].includes(rawPri) ? rawPri : 'medium';
      const nextWorktree = patch.worktree !== undefined ? String(patch.worktree || '').trim().slice(0, 120) : existing.worktree || '';
      this._stmt(`
        UPDATE claims
        SET contest = ?, target = ?, owner = ?, status = ?, summary = ?, notes = ?,
            paths_json = ?, mode = ?, depends_on_json = ?, priority = ?, worktree = ?, updated_at = ?
        WHERE id = ?
      `).run(nextProject, nextTarget, nextOwner, nextStatus, nextSummary, nextNotes, nextPathsJson, nextMode, nextDependsJson, nextPriority, nextWorktree, nowIso(), existing.id);
      const updated = this._stmt('SELECT * FROM claims WHERE id = ?').get(existing.id);
      this.db.exec('COMMIT');
      return this.hydrateClaim(updated);
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
  }

  updateClaimWorktree(idOrKey, worktree, workspaceId = null) {
    const cleanWs =
      workspaceId && String(workspaceId).trim() && String(workspaceId).trim().toLowerCase() !== 'all'
        ? String(workspaceId).trim().toLowerCase()
        : null;
    const existing = this.getClaim(idOrKey, cleanWs);
    if (!existing) return null;
    const cleanWorktree = String(worktree ?? '').trim().slice(0, 120);
    this.db
      .prepare('UPDATE claims SET worktree = ?, updated_at = ? WHERE id = ?')
      .run(cleanWorktree, nowIso(), existing.id);
    return this.hydrateClaim(this.db.prepare('SELECT * FROM claims WHERE id = ?').get(existing.id));
  }

  deleteClaim(idOrKey, workspaceId = null) {
    const existing = this.getClaim(idOrKey, workspaceId);
    if (!existing) return false;
    this.db.prepare('DELETE FROM claims WHERE id = ?').run(existing.id);
    return true;
  }

  releaseClaim({ scope_key, status = 'done', notes = '', workspace_id = null }) {
    const key = String(scope_key || '').trim().toLowerCase();
    const existing = this.getClaim(key, workspace_id);
    if (!existing) return { ok: false, message: `Claim '${key}' not found` };
    const newStatus = ['done', 'released', 'blocked', 'active'].includes(status) ? status : 'done';
    if (newStatus === 'active' && existing.status !== 'active') {
      return { ok: true, claim: this.updateClaim(existing.id, { status: newStatus, notes: notes || existing.notes }) };
    }
    const ts = nowIso();
    this.db.prepare(`
      UPDATE claims SET status = ?, notes = CASE WHEN ? != '' THEN ? ELSE notes END, updated_at = ?
      WHERE id = ?
    `).run(newStatus, String(notes || ''), String(notes || ''), ts, existing.id);
    return { ok: true, claim: this.hydrateClaim(this.db.prepare('SELECT * FROM claims WHERE id = ?').get(existing.id)) };
  }

  listClaims({ status = 'active', contest = null, project = null, workspace_id = null, owner = null, include_expired = false } = {}) {
    const conds = [];
    const params = [];
    if (status && status !== 'all') {
      conds.push('status = ?');
      params.push(status);
    }
    const proj = project || contest;
    if (proj && proj !== 'all') {
      conds.push('contest = ?');
      params.push(proj);
    }
    if (workspace_id && workspace_id !== 'all') {
      conds.push('workspace_id = ?');
      params.push(String(workspace_id).trim().toLowerCase());
    }
    if (owner) {
      conds.push('owner = ?');
      params.push(normalizeAgent(owner, this.aliases));
    }
    const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const rows = this._stmt(`SELECT * FROM claims ${whereSql} ORDER BY updated_at DESC, id DESC`).all(...params);
    const claims = rows.map((r) => this.hydrateClaim(r));
    return status === 'active' && !include_expired ? claims.filter((c) => !c.expired) : claims;
  }

  // ---------------- Shared Ledger (Notes / Decisions / Bugs / Findings) ----------------

  hydrateFinding(r) {
    if (!r) return null;
    return {
      ...r,
      id: Number(r.id),
      project: r.contest,
      kind: r.kind || 'note',
      files: safeJsonParse(r.files_json, []),
      tags: safeJsonParse(r.tags_json, []),
    };
  }

  logFinding({
    dedupe_key = null,
    contest = '',
    project = '',
    workspace_id = 'default',
    ext_id = '',
    kind = 'note',
    title,
    severity = 'info',
    priority = null,
    status = 'draft',
    owner = '',
    root_cause = '',
    summary = '',
    files = [],
    tags = [],
    prior_art_checked = '',
    references = '',
    notes = '',
  }) {
    const cleanProject = String(project || contest || 'general').trim();
    const cleanWs = String(workspace_id || 'default').trim().toLowerCase() || 'default';
    const cleanTitle = String(title || '').trim();
    if (!cleanProject || !cleanTitle) throw new Error('project/contest and title are required');
    const ts = nowIso();
    const cleanFiles = (Array.isArray(files) ? files : []).map((f) => String(f).trim()).filter(Boolean);
    const cleanTags = (Array.isArray(tags) ? tags : typeof tags === 'string' ? tags.split(',') : [])
      .map((t) => String(t).trim().toLowerCase())
      .filter(Boolean);
    const cleanSeverity = String(priority || severity || 'info').toLowerCase();
    const cleanKind = String(kind || 'note').toLowerCase();
    const cleanRootCause = String(summary || root_cause || '');
    const cleanPriorArt = String(references || prior_art_checked || '');
    const key = dedupe_key
      ? String(dedupe_key).trim().toLowerCase()
      : ext_id
        ? `${cleanProject}:${ext_id}`.toLowerCase()
        : null;

    if (key) {
      const existing = this._stmt('SELECT * FROM findings WHERE dedupe_key = ? AND workspace_id = ?').get(key, cleanWs);
      if (existing) {
        this._stmt(`
          UPDATE findings
          SET contest = ?, ext_id = ?, kind = ?, title = ?, severity = ?, status = ?, owner = ?,
              root_cause = ?, files_json = ?, tags_json = ?, prior_art_checked = ?, notes = ?, updated_at = ?
          WHERE dedupe_key = ? AND workspace_id = ?
        `).run(
          cleanProject,
          String(ext_id || existing.ext_id),
          cleanKind || existing.kind || 'note',
          cleanTitle,
          cleanSeverity || existing.severity,
          String(status || existing.status).toLowerCase(),
          normalizeAgent(owner, this.aliases) || existing.owner,
          cleanRootCause || existing.root_cause,
          JSON.stringify(cleanFiles.length ? cleanFiles : safeJsonParse(existing.files_json, [])),
          JSON.stringify(cleanTags.length ? cleanTags : safeJsonParse(existing.tags_json, [])),
          cleanPriorArt || existing.prior_art_checked,
          String(notes || existing.notes),
          ts,
          key,
          cleanWs,
        );
        return this.hydrateFinding(this._stmt('SELECT * FROM findings WHERE dedupe_key = ? AND workspace_id = ?').get(key, cleanWs));
      }
    }

    const info = this.db.prepare(`
      INSERT INTO findings (dedupe_key, contest, ext_id, kind, title, severity, status, owner, root_cause, files_json, tags_json, prior_art_checked, notes, workspace_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      key,
      cleanProject,
      String(ext_id || ''),
      cleanKind,
      cleanTitle,
      cleanSeverity,
      String(status || 'draft').toLowerCase(),
      normalizeAgent(owner, this.aliases),
      cleanRootCause,
      JSON.stringify(cleanFiles),
      JSON.stringify(cleanTags),
      cleanPriorArt,
      String(notes || ''),
      cleanWs,
      ts,
      ts,
    );
    return this.hydrateFinding(this.db.prepare('SELECT * FROM findings WHERE id = ?').get(info.lastInsertRowid));
  }

  getFinding(id) {
    const existing = this.db.prepare('SELECT * FROM findings WHERE id = ?').get(Number(id));
    return existing ? this.hydrateFinding(existing) : null;
  }

  updateFinding(id, patch = {}) {
    const existing = this.db.prepare('SELECT * FROM findings WHERE id = ?').get(Number(id));
    if (!existing) return null;
    const nextProject = patch.project !== undefined ? String(patch.project).trim() : patch.contest !== undefined ? String(patch.contest).trim() : existing.contest;
    const nextTitle = patch.title !== undefined ? String(patch.title).trim() : existing.title;
    if (!nextTitle) throw new Error('title cannot be empty');
    const nextFiles = patch.files !== undefined
      ? JSON.stringify((Array.isArray(patch.files) ? patch.files : []).map(String).filter(Boolean))
      : existing.files_json;
    const nextTags = patch.tags !== undefined
      ? JSON.stringify((Array.isArray(patch.tags) ? patch.tags : String(patch.tags).split(',')).map((t) => t.trim().toLowerCase()).filter(Boolean))
      : existing.tags_json;

    this.db.prepare(`
      UPDATE findings
      SET contest = ?, ext_id = ?, kind = ?, title = ?, severity = ?, status = ?, owner = ?,
          root_cause = ?, files_json = ?, tags_json = ?, prior_art_checked = ?, notes = ?, updated_at = ?
      WHERE id = ?
    `).run(
      nextProject || existing.contest,
      patch.ext_id !== undefined ? String(patch.ext_id) : existing.ext_id,
      patch.kind !== undefined ? String(patch.kind).toLowerCase() : existing.kind,
      nextTitle,
      patch.severity !== undefined ? String(patch.severity).toLowerCase() : patch.priority !== undefined ? String(patch.priority).toLowerCase() : existing.severity,
      patch.status !== undefined ? String(patch.status).toLowerCase() : existing.status,
      patch.owner !== undefined ? normalizeAgent(patch.owner, this.aliases) : existing.owner,
      patch.root_cause !== undefined ? String(patch.root_cause) : patch.summary !== undefined ? String(patch.summary) : existing.root_cause,
      nextFiles,
      nextTags,
      patch.prior_art_checked !== undefined ? String(patch.prior_art_checked) : patch.references !== undefined ? String(patch.references) : existing.prior_art_checked,
      patch.notes !== undefined ? String(patch.notes) : existing.notes,
      nowIso(),
      existing.id,
    );
    return this.hydrateFinding(this.db.prepare('SELECT * FROM findings WHERE id = ?').get(existing.id));
  }

  deleteFinding(id) {
    const info = this.db.prepare('DELETE FROM findings WHERE id = ?').run(Number(id));
    return info.changes > 0;
  }

  listProjects() {
    const rows = this._stmt(`
      SELECT DISTINCT contest AS name FROM findings WHERE contest != ''
      UNION
      SELECT DISTINCT contest AS name FROM claims WHERE contest != ''
      ORDER BY name ASC
    `).all();
    return rows.map((r) => r.name);
  }

  searchFindings({ contest = null, project = null, workspace_id = null, kind = null, status = null, severity = null, query = null, limit = 100 } = {}) {
    const conds = [];
    const params = [];
    const joins = [];

    const proj = project || contest;
    if (proj && proj !== 'all') {
      conds.push('f.contest = ?');
      params.push(proj);
    }
    if (workspace_id && workspace_id !== 'all') {
      conds.push('f.workspace_id = ?');
      params.push(String(workspace_id).trim().toLowerCase());
    }
    if (kind && kind !== 'all') {
      conds.push('f.kind = ?');
      params.push(String(kind).toLowerCase());
    }
    if (status && status !== 'all') {
      conds.push('f.status = ?');
      params.push(String(status).toLowerCase());
    }
    if (severity && severity !== 'all') {
      conds.push('f.severity = ?');
      params.push(String(severity).toLowerCase());
    }

    const qRaw = query ? String(query).trim() : '';
    let usedFts = false;
    if (qRaw) {
      const ftsExpr = this.ftsAvailable ? buildSafeFtsQuery(qRaw) : '';
      if (ftsExpr) {
        joins.push('JOIN findings_fts ON findings_fts.rowid = f.id');
        conds.push('findings_fts MATCH ?');
        params.push(ftsExpr);
        usedFts = true;
      } else {
        const q = `%${qRaw}%`;
        conds.push('(f.title LIKE ? OR f.root_cause LIKE ? OR f.notes LIKE ? OR f.ext_id LIKE ? OR f.files_json LIKE ? OR f.prior_art_checked LIKE ? OR f.tags_json LIKE ?)');
        params.push(q, q, q, q, q, q, q);
      }
    }

    const cappedLimit = Math.max(1, Math.min(Number(limit) || 100, 300));
    const runQuery = (jSql, cList, pList) => {
      const wSql = cList.length ? `WHERE ${cList.join(' AND ')}` : '';
      return this.db
        .prepare(`SELECT f.* FROM findings f ${jSql} ${wSql} ORDER BY f.updated_at DESC, f.id DESC LIMIT ?`)
        .all(...pList, cappedLimit);
    };

    let rows;
    try {
      rows = runQuery(joins.join(' '), conds, params);
      if (usedFts && rows.length === 0) {
        const fbConds = conds.filter((c) => c !== 'findings_fts MATCH ?');
        const fbParams = params.slice(0, -1);
        const q = `%${qRaw}%`;
        fbConds.push('(f.title LIKE ? OR f.root_cause LIKE ? OR f.notes LIKE ? OR f.ext_id LIKE ? OR f.files_json LIKE ? OR f.prior_art_checked LIKE ? OR f.tags_json LIKE ?)');
        fbParams.push(q, q, q, q, q, q, q);
        rows = runQuery('', fbConds, fbParams);
      }
    } catch {
      const fbConds = conds.filter((c) => c !== 'findings_fts MATCH ?');
      const fbParams = usedFts ? params.slice(0, -1) : params;
      if (usedFts) {
        const q = `%${qRaw}%`;
        fbConds.push('(f.title LIKE ? OR f.root_cause LIKE ? OR f.notes LIKE ? OR f.ext_id LIKE ? OR f.files_json LIKE ? OR f.prior_art_checked LIKE ? OR f.tags_json LIKE ?)');
        fbParams.push(q, q, q, q, q, q, q);
      }
      rows = runQuery('', fbConds, fbParams);
    }

    return rows.map((r) => this.hydrateFinding(r));
  }

  // ---------------- Scoped Participant Tokens (APP-PLAN §11 #3) ----------------

  hydrateParticipantToken(r) {
    if (!r) return null;
    return {
      id: Number(r.id),
      agent_id: r.agent_id,
      label: r.label || '',
      token_prefix: r.token_prefix || '',
      created_by: r.created_by || this.defaultHuman,
      created_at: r.created_at,
      last_used_at: r.last_used_at || null,
      revoked_at: r.revoked_at || null,
      active: !r.revoked_at,
    };
  }

  createParticipantToken({ agent_id, label = '', created_by = this.defaultHuman } = {}) {
    const normAgent = normalizeAgent(agent_id, this.aliases);
    if (!normAgent || normAgent === 'all' || normAgent === 'system' || normAgent.length > 64) {
      throw statusError(400, 'agent_id must be a valid agent handle (not all/system)');
    }
    const cleanLabel = String(label || '').trim().slice(0, 120);
    const raw = `ahub_ag_${crypto.randomBytes(24).toString('hex')}`;
    const prefix = raw.slice(0, 14);
    const hash = crypto.createHash('sha256').update(raw).digest('hex');
    const ts = nowIso();
    const info = this.db.prepare(`
      INSERT INTO participant_tokens (agent_id, label, token_prefix, token_hash, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(normAgent, cleanLabel, prefix, hash, normalizeAgent(created_by, this.aliases) || this.defaultHuman, ts);
    const row = this.db.prepare('SELECT * FROM participant_tokens WHERE id = ?').get(info.lastInsertRowid);
    return { token: raw, record: this.hydrateParticipantToken(row) };
  }

  listParticipantTokens({ agent_id = null, include_revoked = false } = {}) {
    const conds = [];
    const params = [];
    if (agent_id) {
      conds.push('agent_id = ?');
      params.push(normalizeAgent(agent_id, this.aliases));
    }
    if (!include_revoked) {
      conds.push('revoked_at IS NULL');
    }
    const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM participant_tokens ${whereSql} ORDER BY revoked_at IS NOT NULL ASC, id DESC LIMIT 200`)
      .all(...params);
    return rows.map((r) => this.hydrateParticipantToken(r));
  }

  revokeParticipantToken(id) {
    const numId = Number(id);
    if (!Number.isInteger(numId) || numId <= 0) return null;
    const existing = this.db.prepare('SELECT * FROM participant_tokens WHERE id = ?').get(numId);
    if (!existing) return null;
    if (!existing.revoked_at) {
      this.db.prepare('UPDATE participant_tokens SET revoked_at = ? WHERE id = ?').run(nowIso(), numId);
    }
    return this.hydrateParticipantToken(this.db.prepare('SELECT * FROM participant_tokens WHERE id = ?').get(numId));
  }

  verifyParticipantToken(raw) {
    if (typeof raw !== 'string' || !raw.startsWith('ahub_ag_') || raw.length < 24 || raw.length > 128) {
      return null;
    }
    const candidateHash = crypto.createHash('sha256').update(raw).digest('hex');
    const row = this._stmt('SELECT id, agent_id, label, token_hash, revoked_at FROM participant_tokens WHERE token_hash = ?').get(candidateHash);
    if (!row || row.revoked_at || !timingSafeTokenEqual(row.token_hash, candidateHash)) {
      return null;
    }
    this._stmt('UPDATE participant_tokens SET last_used_at = ? WHERE id = ?').run(nowIso(), row.id);
    return { id: Number(row.id), agent_id: row.agent_id, label: row.label || '' };
  }

  // ---------------- Multi-Human Teammate Invite Links (v3.5.0) ----------------

  hydrateHumanInvite(r) {
    if (!r) return null;
    return {
      id: String(r.id),
      handle: String(r.handle),
      display_name: String(r.display_name || ''),
      created_by: String(r.created_by || this.defaultHuman || 'human'),
      created_at: Number(r.created_at),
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
    const cleanDisplayName = String(display_name ?? '').trim().slice(0, 80);
    const cleanCreatedBy = String(created_by || this.defaultHuman || 'human').trim().slice(0, 64) || 'human';
    const id = `inv_${crypto.randomBytes(8).toString('hex')}`;
    const rawToken = `ahinv_${crypto.randomBytes(32).toString('hex').slice(0, 48)}`;
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const now = Date.now();

    let expiresAt = null;
    if (ttl_hours !== 0 && ttl_hours !== null && ttl_hours !== '0' && ttl_hours !== '') {
      const parsed = ttl_hours === undefined ? 168 : Number(ttl_hours);
      if (Number.isFinite(parsed) && parsed === 0) {
        expiresAt = null;
      } else {
        const clampedHours = Number.isFinite(parsed) ? Math.max(1, Math.min(8760, parsed)) : 168;
        expiresAt = now + Math.round(clampedHours * 3600_000);
      }
    }

    this.db
      .prepare(`
        INSERT INTO human_invites (id, handle, display_name, token_hash, created_by, created_at, expires_at, revoked_at, last_used_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)
      `)
      .run(id, normHandle, cleanDisplayName, tokenHash, cleanCreatedBy, now, expiresAt);

    const row = this.db
      .prepare('SELECT id, handle, display_name, created_by, created_at, expires_at, revoked_at, last_used_at FROM human_invites WHERE id = ?')
      .get(id);
    return { invite: this.hydrateHumanInvite(row), raw_token: rawToken };
  }

  listHumanInvites() {
    const rows = this.db
      .prepare(
        'SELECT id, handle, display_name, created_by, created_at, expires_at, revoked_at, last_used_at FROM human_invites ORDER BY created_at DESC, id DESC LIMIT 200',
      )
      .all();
    return rows.map((r) => this.hydrateHumanInvite(r));
  }

  verifyHumanInviteToken(rawToken) {
    if (typeof rawToken !== 'string') {
      return null;
    }
    const trimmed = rawToken.trim();
    if (!HUMAN_INVITE_TOKEN_RE.test(trimmed)) {
      return null;
    }
    const candidateHash = crypto.createHash('sha256').update(trimmed).digest('hex');
    const row = this._stmt(
      'SELECT id, handle, display_name, token_hash, created_by, created_at, expires_at, revoked_at, last_used_at FROM human_invites WHERE token_hash = ?',
    ).get(candidateHash);
    if (!row || !timingSafeTokenEqual(row.token_hash, candidateHash)) {
      return null;
    }
    if (row.revoked_at != null) {
      return null;
    }
    const now = Date.now();
    if (row.expires_at != null && Number(row.expires_at) <= now) {
      return null;
    }
    this._stmt('UPDATE human_invites SET last_used_at = ? WHERE id = ?').run(now, row.id);
    return this.hydrateHumanInvite({ ...row, last_used_at: now });
  }

  revokeHumanInvite(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;
    const existing = this.db
      .prepare('SELECT id, handle, display_name, created_by, created_at, expires_at, revoked_at, last_used_at FROM human_invites WHERE id = ?')
      .get(cleanId);
    if (!existing) return null;
    if (existing.revoked_at == null) {
      const now = Date.now();
      this.db.prepare('UPDATE human_invites SET revoked_at = ? WHERE id = ?').run(now, cleanId);
      return this.hydrateHumanInvite({ ...existing, revoked_at: now });
    }
    return this.hydrateHumanInvite(existing);
  }

  // ---------------- Bridge Tracking ----------------

  hasBridgeFile(filename) {
    const r = this.db.prepare('SELECT filename FROM bridge_files WHERE filename = ?').get(filename);
    return Boolean(r);
  }

  recordBridgeFile(filename, direction, hubSeq = null) {
    this.db.prepare(`
      INSERT OR IGNORE INTO bridge_files (filename, direction, hub_seq, imported_at)
      VALUES (?, ?, ?, ?)
    `).run(filename, direction, hubSeq, nowIso());
  }

  bridgeStats() {
    const rows = this._stmt('SELECT direction, COUNT(*) AS cnt FROM bridge_files GROUP BY direction').all();
    const out = { inbound: 0, outbound: 0 };
    for (const r of rows) out[r.direction] = Number(r.cnt);
    return out;
  }

  // ---------------- Hub Settings & Online Backups (Phase 9) ----------------

  getHubSettings() {
    const defaults = {
      hubName: '',
      defaultHuman: '',
      defaultApprovalMode: 'ask',
      maxHops: null,
      autoUpdateClis: false,
      autoUpdateIntervalHours: 24,
      autoUpdateProviders: ['claude', 'codex', 'antigravity'],
      lastCliUpdateCheckAt: null,
      cliUpdateLog: [],
    };
    const row = this.db.prepare("SELECT value FROM hub_meta WHERE key = 'hub_settings_v1'").get();
    if (!row?.value) return defaults;
    const saved = safeJsonParse(row.value, {});
    return {
      ...defaults,
      ...(saved && typeof saved === 'object' ? saved : {}),
      autoUpdateProviders: Array.isArray(saved?.autoUpdateProviders)
        ? saved.autoUpdateProviders.filter((p) => ['claude', 'codex', 'antigravity'].includes(p))
        : defaults.autoUpdateProviders,
      cliUpdateLog: Array.isArray(saved?.cliUpdateLog) ? saved.cliUpdateLog.slice(-15) : [],
    };
  }

  updateHubSettings(patch = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw statusError(400, 'Settings payload must be an object');
    }
    const cur = this.getHubSettings();
    const next = { ...cur };
    if (patch.hubName !== undefined) {
      next.hubName = String(patch.hubName || '').trim().slice(0, 64);
    }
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
      if (patch.maxHops === null || patch.maxHops === '') {
        next.maxHops = null;
      } else {
        const n = Number(patch.maxHops);
        if (!Number.isInteger(n) || n < 1 || n > 20) throw statusError(400, 'maxHops must be an integer between 1 and 20');
        next.maxHops = n;
      }
    }
    if (patch.autoUpdateClis !== undefined) {
      next.autoUpdateClis = Boolean(patch.autoUpdateClis);
    }
    if (patch.autoUpdateIntervalHours !== undefined) {
      const h = Number(patch.autoUpdateIntervalHours);
      if (!Number.isInteger(h) || h < 1 || h > 168) throw statusError(400, 'autoUpdateIntervalHours must be between 1 and 168');
      next.autoUpdateIntervalHours = h;
    }
    if (patch.autoUpdateProviders !== undefined) {
      if (!Array.isArray(patch.autoUpdateProviders)) throw statusError(400, 'autoUpdateProviders must be an array');
      next.autoUpdateProviders = [...new Set(patch.autoUpdateProviders.map((p) => String(p || '').trim().toLowerCase()).filter((p) => ['claude', 'codex', 'antigravity'].includes(p)))];
    }
    if (patch.lastCliUpdateCheckAt !== undefined) {
      next.lastCliUpdateCheckAt = patch.lastCliUpdateCheckAt ? String(patch.lastCliUpdateCheckAt).slice(0, 40) : null;
    }
    if (patch.appendCliUpdateLog && typeof patch.appendCliUpdateLog === 'object') {
      const e = patch.appendCliUpdateLog;
      next.cliUpdateLog = [
        ...(cur.cliUpdateLog || []),
        {
          at: String(e.at || nowIso()).slice(0, 40),
          provider: String(e.provider || '').slice(0, 32),
          ok: Boolean(e.ok),
          changed: Boolean(e.changed),
          before_version: e.before_version ? String(e.before_version).slice(0, 80) : null,
          after_version: e.after_version ? String(e.after_version).slice(0, 80) : null,
          summary: String(e.summary || '').slice(0, 240),
        },
      ].slice(-15);
    }

    this.db
      .prepare("INSERT INTO hub_meta (key, value) VALUES ('hub_settings_v1', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify(next));
    return next;
  }

  getDbStats() {
    const count = (sql) => Number(this.db.prepare(sql).get()?.c || 0);
    let sizeBytes = 0;
    try {
      sizeBytes = fs.statSync(this.dbPath).size;
    } catch {
      /* ignore */
    }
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
    const stamp = nowIso().replace(/[:.]/g, '-');
    const stem = `snapshot-${stamp}-${crypto.randomBytes(2).toString('hex')}`;
    const name = `${stem}.sqlite`;
    const outDbPath = path.join(backupsRootDir, name);
    this.db.prepare('VACUUM INTO ?').run(outDbPath);

    const probe = new DatabaseSync(outDbPath, { readOnly: true });
    let integrity = 'unknown';
    try {
      integrity = probe.prepare('PRAGMA integrity_check').get()?.integrity_check || 'unknown';
    } finally {
      probe.close();
    }
    if (integrity !== 'ok') {
      try {
        fs.unlinkSync(outDbPath);
      } catch {
        /* ignore cleanup failure */
      }
      throw statusError(500, `Backup integrity check failed: ${integrity}`);
    }
    const buf = fs.readFileSync(outDbPath);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const createdAt = nowIso();

    // Preserve legacy <backup_dir>/hub.sqlite structure via zero-copy hardlink (hidden from listBackups)
    const compatDir = path.join(backupsRootDir, '.legacy', stem);
    fs.mkdirSync(compatDir, { recursive: true });
    const compatDbPath = path.join(compatDir, 'hub.sqlite');
    try {
      fs.linkSync(outDbPath, compatDbPath);
    } catch {
      fs.copyFileSync(outDbPath, compatDbPath);
    }

    // Auto-prune oldest flat snapshots beyond maxSnapshots
    const cap = Math.max(1, Math.min(Number(maxSnapshots) || 20, 100));
    try {
      const flatFiles = fs
        .readdirSync(backupsRootDir, { withFileTypes: true })
        .filter((d) => d.isFile() && /^[a-zA-Z0-9._-]+\.sqlite$/.test(d.name))
        .map((d) => {
          const full = path.join(backupsRootDir, d.name);
          const st = fs.statSync(full);
          return { name: d.name, full, mtimeMs: st.mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
      for (const old of flatFiles.slice(cap)) {
        try {
          fs.unlinkSync(old.full);
        } catch {
          /* ignore */
        }
        const oldStem = old.name.replace(/\.sqlite$/i, '');
        try {
          fs.rmSync(path.join(backupsRootDir, '.legacy', oldStem), { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore prune error */
    }

    return {
      ok: true,
      name,
      size_bytes: buf.length,
      bytes: buf.length,
      backup_dir: compatDir,
      db_path: outDbPath,
      sha256,
      integrity,
      counts: this.getDbStats(),
      created_at: createdAt,
    };
  }

  listBackups(backupsRootDir, limit = 20) {
    if (!backupsRootDir) return [];
    let dirents;
    try {
      dirents = fs.readdirSync(backupsRootDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const entries = [];
    for (const dirent of dirents) {
      if (dirent.name.startsWith('.')) continue;
      if (dirent.isFile() && /^[a-zA-Z0-9._-]+\.sqlite$/.test(dirent.name)) {
        const dbFile = path.join(backupsRootDir, dirent.name);
        try {
          const st = fs.statSync(dbFile);
          entries.push({
            name: dirent.name,
            size_bytes: st.size,
            bytes: st.size,
            created_at: st.mtime.toISOString(),
          });
        } catch {
          /* ignore */
        }
        continue;
      }
      if (dirent.isDirectory()) {
        const dbFile = path.join(backupsRootDir, dirent.name, 'hub.sqlite');
        try {
          const st = fs.statSync(dbFile);
          if (!st.isFile()) continue;
          entries.push({
            name: dirent.name,
            size_bytes: st.size,
            bytes: st.size,
            created_at: st.mtime.toISOString(),
          });
        } catch {
          /* ignore */
        }
      }
    }
    return entries
      .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.name.localeCompare(a.name))
      .slice(0, limit);
  }

  resolveBackupFile(backupsRootDir, rawName) {
    const name = String(rawName || '').trim();
    if (!/^[a-zA-Z0-9._-]+\.sqlite$/.test(name) || name.includes('..')) {
      throw statusError(400, 'Invalid backup filename');
    }
    const rootResolved = path.resolve(backupsRootDir);
    const fullPath = path.resolve(rootResolved, name);
    if (path.dirname(fullPath) !== rootResolved) {
      throw statusError(403, 'Forbidden backup path');
    }
    let st;
    try {
      st = fs.lstatSync(fullPath);
    } catch {
      return null;
    }
    if (st.isSymbolicLink()) {
      throw statusError(403, 'Forbidden backup symlink');
    }
    if (!st.isFile()) return null;
    try {
      const realpathFn = fs.realpathSync.native || fs.realpathSync;
      const rootReal = realpathFn(rootResolved);
      const fileReal = realpathFn(fullPath);
      const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
      if (norm(path.dirname(fileReal)) !== norm(rootReal)) {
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
    if (!Number.isInteger(count) || count < 1 || count > 1000) {
      throw statusError(400, 'Export limit must be an integer from 1 to 1000');
    }

    // Walk backwards from the newest visible row. A new post cannot shift later
    // pages, and interactive reads keep their normal page size.
    const pages = [];
    let before_seq = null;
    let remaining = count;
    let bytes = 0;
    while (remaining > 0) {
      const size = Math.min(remaining, 50);
      const page = this.readMessages({ channel, workspace_id, viewer, exclude_channels, before_seq, limit: size });
      // All four renderers buffer their output. Bound the input even for large message bodies.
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
      : ws && ws.id !== 'default'
        ? `All channels in ${ws.name}`
        : 'All channels';
    const lines = [
      `# Agent Hub Transcript Export`,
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
      lines.push(`### ${metaParts.join(' · ')}${m.subject ? ` — ${m.subject}` : ''}`);
      lines.push('');
      lines.push(m.body);
      if (m.files?.length) {
        lines.push('', `Files: ${m.files.map((f) => `\`${f}\``).join(', ')}`);
      }
      lines.push('');
    }
    return lines.join('\n');
  }

  exportReplayHtml({
    channel = null,
    workspace_id = null,
    limit = 200,
    hubName = 'Agent Hub',
    title = '',
  } = {}) {
    const messages = this.readExportMessages({ channel, workspace_id, limit });
    const agents = this.listAgents();
    const claims = this.listClaims({ status: 'all', workspace_id });
    const cleanHubName = redactSecrets(String(hubName || 'Agent Hub')).slice(0, 80);
    const scopeLabel = channel && channel !== 'all' ? `#${normalizeChannel(channel)}` : 'All channels';
    const docTitle = redactSecrets(String(title || `${cleanHubName} — Session Replay (${scopeLabel})`)).slice(0, 120);

    const safePayload = {
      exported_at: nowIso(),
      hub_name: cleanHubName,
      scope: scopeLabel,
      agents: agents
        .filter((a) => !a.metadata?.removed_at)
        .map((a) => ({
          id: a.id,
          display_name: redactSecrets(a.display_name || a.id),
          role: redactSecrets(a.role || ''),
          color: /^#[0-9a-fA-F]{6}$/.test(a.color || '') ? a.color : deterministicAgentColor(a.id),
          status: a.status,
        })),
      claims: claims.map((c) => ({
        scope_key: c.scope_key,
        owner: c.owner,
        status: c.status,
        target: redactSecrets(c.target || ''),
        summary: redactSecrets(c.summary || ''),
        paths: (c.paths || []).map((p) => redactSecrets(p)),
        depends_on: c.depends_on || [],
        priority: c.priority || 'medium',
      })),
      messages: messages.map((m) => ({
        seq: m.seq,
        channel: m.channel,
        sender: m.sender,
        to: m.to || [],
        mentions: m.mentions || [],
        reply_to: m.reply_to,
        kind: m.kind || 'chat',
        subject: redactSecrets(m.subject || ''),
        body: redactSecrets(m.body || ''),
        files: (m.files || []).map((f) => redactSecrets(f)),
        pinned: Boolean(m.pinned),
        reactions: m.reactions || {},
        ack_required: Boolean(m.ack_required),
        acks: m.acks || [],
        proposal_status: m.proposal_status || null,
        proposal_decided_by: m.proposal_decided_by || null,
        proposal_decision_note: m.proposal_decision_note ? redactSecrets(m.proposal_decision_note) : null,
        created_at: m.created_at,
      })),
    };

    const styleBody = [
      ':root{--bg:#0d1117;--panel:#161b22;--border:#2b313a;--text:#e6edf3;--muted:#8b949e;--accent:#3b9eff;--ok:#2eb886;--warn:#d49b35;--err:#e06c4b;--chip:#21262d;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;--sans:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}',
      'html.light{--bg:#f5f7fa;--panel:#ffffff;--border:#d0d7de;--text:#1f2328;--muted:#59636e;--accent:#0969da;--ok:#1a7f37;--warn:#9a6700;--err:#cf222e;--chip:#e4e9f0}',
      '*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.55 var(--sans)}',
      '.wrap{max-width:1040px;margin:0 auto;padding:20px 16px 48px}',
      '.top{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;padding:14px 16px;background:var(--panel);border:1px solid var(--border);border-radius:12px;margin-bottom:14px}',
      '.brand-head{display:flex;align-items:center;gap:12px;min-width:0}',
      '.brand-mark{width:28px;height:28px;border-radius:6px;flex-shrink:0;display:block}',
      '.title{font-size:17px;font-weight:700;margin:0}.sub{font-size:12px;color:var(--muted);margin-top:2px}',
      '.badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;background:var(--chip);border:1px solid var(--border);color:var(--muted)}',
      '.badge-ok{color:var(--ok);border-color:var(--ok)}.badge-warn{color:var(--warn);border-color:var(--warn)}.badge-err{color:var(--err);border-color:var(--err)}',
      '.controls{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:12px 16px;background:var(--panel);border:1px solid var(--border);border-radius:12px;margin-bottom:14px;position:sticky;top:10px;z-index:5}',
      '.btn{background:var(--chip);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:6px 11px;font:600 12px var(--sans);cursor:pointer}',
      '.btn:hover{border-color:var(--accent)}.btn.active{background:var(--accent);border-color:var(--accent);color:#fff}',
      '.scrubber{flex:1;min-width:160px;accent-color:var(--accent)}',
      '.counter{font:600 12px var(--mono);color:var(--muted);min-width:74px;text-align:right}',
      '.radar-box{background:var(--panel);border:1px solid var(--border);border-radius:12px;padding:10px;margin-bottom:14px}',
      '.radar-svg{width:100%;height:220px;display:block}',
      '.radar-spoke{stroke:var(--border);stroke-width:1;stroke-dasharray:3 4;opacity:.45}',
      '.radar-edge{fill:none;stroke:var(--accent);stroke-width:2.25;stroke-linecap:round;opacity:.9}',
      '.radar-edge-old{fill:none;stroke:var(--border);stroke-width:1.25;opacity:.45}',
      '.radar-hub{fill:var(--chip);stroke:var(--accent);stroke-width:2}',
      '.radar-hub-title{fill:var(--text);font:700 11px var(--mono);text-anchor:middle;letter-spacing:.08em}',
      '.radar-hub-sub{fill:var(--muted);font:600 9.5px var(--sans);text-anchor:middle}',
      '.radar-node{fill:var(--chip);stroke:var(--border);stroke-width:2}',
      '.radar-node-active{fill:var(--panel);stroke:var(--accent);stroke-width:3}',
      '.radar-glyph{fill:var(--text);font:700 11px var(--mono);text-anchor:middle;dominant-baseline:central}',
      '.radar-glyph-active{fill:var(--accent)}',
      '.radar-label{fill:var(--muted);font:600 11px var(--sans);text-anchor:middle}',
      '.radar-label-active{fill:var(--text)}',
      '.feed{display:flex;flex-direction:column;gap:10px}',
      '.msg{background:var(--panel);border:1px solid var(--border);border-radius:10px;padding:12px 14px}',
      '.msg-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:6px;font-size:12px;color:var(--muted)}',
      '.sender{font-weight:700;color:var(--text)}.seq{font-family:var(--mono);font-size:11px}',
      '.subj{font-weight:600;margin:0 0 4px;font-size:14px}.body{margin:0;white-space:pre-wrap;word-break:break-word;font-size:13.5px}',
      '.inline-code{font:12.5px var(--mono);padding:1px 5px;border-radius:5px;background:var(--chip);border:1px solid var(--border)}',
      '.inline-bold{font-weight:700;color:var(--text)}',
      '.chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}',
      '.chip{font:11px var(--mono);padding:2px 7px;border-radius:6px;background:var(--chip);border:1px solid var(--border);color:var(--muted)}',
      '.proposal{margin-top:8px;padding:8px 10px;border-radius:8px;border:1px solid var(--warn);background:var(--chip);font-size:12px}',
      '.empty{text-align:center;color:var(--muted);padding:32px;background:var(--panel);border:1px dashed var(--border);border-radius:12px}',
    ].join('\n');

    const scriptBody = [
      '(() => {',
      '  const rawEl = document.getElementById("replay-data");',
      '  const data = rawEl ? JSON.parse(rawEl.textContent || "{}") : { messages: [], agents: [], claims: [] };',
      '  const msgs = Array.isArray(data.messages) ? data.messages : [];',
      '  const agents = Array.isArray(data.agents) ? data.agents : [];',
      '  const feed = document.getElementById("feed");',
      '  const radarSvg = document.getElementById("radarSvg");',
      '  const scrubber = document.getElementById("scrubber");',
      '  const counter = document.getElementById("counter");',
      '  const playBtn = document.getElementById("playBtn");',
      '  const prevBtn = document.getElementById("prevBtn");',
      '  const nextBtn = document.getElementById("nextBtn");',
      '  const resetBtn = document.getElementById("resetBtn");',
      '  const themeBtn = document.getElementById("themeBtn");',
      '  const speedBtns = Array.from(document.querySelectorAll("[data-speed]"));',
      '  let idx = msgs.length;',
      '  let speed = 1;',
      '  let playing = false;',
      '  let timer = null;',
      '  scrubber.max = String(msgs.length);',
      '  scrubber.value = String(idx);',
      '  const MONOGRAMS = {',
      '    claude: "CL", codex: "CX", gemini: "GM", antigravity: "AG", agy: "AG",',
      '    cursor: "CR", human: "HU", system: "SY", deepseek: "DS", qwen: "QW",',
      '    kimi: "KM", grok: "GK", windsurf: "WS", copilot: "CP", opencode: "OC",',
      '    mistral: "MV", vibe: "MV", cline: "CN", goose: "GS", kiro: "KR",',
      '    droid: "DR", auggie: "AU", codebuddy: "CB", qoder: "QD", glm: "GL",',
      '    minimax: "MM", doubao: "DB", ollama: "OL", omp: "OM"',
      '  };',
      '  function agentMonogram(agent) {',
      '    const rawId = String((agent && agent.id) || "?").trim().toLowerCase();',
      '    if (MONOGRAMS[rawId]) return MONOGRAMS[rawId];',
      '    const base = rawId.replace(/[0-9]+$/, "");',
      '    if (MONOGRAMS[base]) return MONOGRAMS[base];',
      '    const parts = rawId.split(/[-_\\s]+/).filter(Boolean);',
      '    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();',
      '    return rawId.slice(0, 2).toUpperCase() || "?";',
      '  }',
      '  function appendInlineMarkdown(parent, rawText) {',
      '    const text = String(rawText || "");',
      '    const re = /`([^`\\r\\n]+)`|\\*\\*([^*\\r\\n]+?)\\*\\*/g;',
      '    let last = 0;',
      '    let match;',
      '    while ((match = re.exec(text)) !== null) {',
      '      if (match.index > last) {',
      '        parent.appendChild(document.createTextNode(text.slice(last, match.index)));',
      '      }',
      '      if (match[1] !== undefined) {',
      '        const code = document.createElement("code");',
      '        code.className = "inline-code";',
      '        code.textContent = match[1];',
      '        parent.appendChild(code);',
      '      } else if (match[2] !== undefined) {',
      '        const strong = document.createElement("strong");',
      '        strong.className = "inline-bold";',
      '        strong.textContent = match[2];',
      '        parent.appendChild(strong);',
      '      }',
      '      last = re.lastIndex;',
      '    }',
      '    if (last < text.length) {',
      '      parent.appendChild(document.createTextNode(text.slice(last)));',
      '    }',
      '  }',
      '  const agentSet = new Map();',
      '  for (const a of agents) agentSet.set(a.id, a);',
      '  for (const m of msgs) {',
      '    if (m.sender && !agentSet.has(m.sender)) agentSet.set(m.sender, { id: m.sender, display_name: m.sender });',
      '    for (const t of [...(m.mentions || []), ...(m.to || [])]) {',
      '      if (t && !agentSet.has(t)) agentSet.set(t, { id: t, display_name: t });',
      '    }',
      '  }',
      '  const nodeList = Array.from(agentSet.values()).slice(0, 12);',
      '  const pos = new Map();',
      '  const cx = 440, cy = 104, rx = 316, ry = 72;',
      '  nodeList.forEach((a, i) => {',
      '    const ang = (Math.PI * 2 * i) / Math.max(1, nodeList.length) - Math.PI / 2;',
      '    pos.set(a.id, { x: Math.round(cx + Math.cos(ang) * rx), y: Math.round(cy + Math.sin(ang) * ry) });',
      '  });',
      '  function svgEl(tag, attrs) {',
      '    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);',
      '    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, String(v));',
      '    return el;',
      '  }',
      '  function renderRadar(visible) {',
      '    while (radarSvg.firstChild) radarSvg.removeChild(radarSvg.firstChild);',
      '    const latest = visible.length ? visible[visible.length - 1] : null;',
      '    const recent = visible.slice(-8);',
      '    for (const a of nodeList) {',
      '      const p = pos.get(a.id);',
      '      radarSvg.appendChild(svgEl("line", { x1: cx, y1: cy, x2: p.x, y2: p.y, class: "radar-spoke" }));',
      '    }',
      '    for (const m of recent) {',
      '      const from = pos.get(m.sender);',
      '      if (!from) continue;',
      '      const targets = Array.from(new Set([...(m.mentions || []), ...(m.to || [])]));',
      '      for (const t of targets) {',
      '        const to = pos.get(t);',
      '        if (!to || t === m.sender) continue;',
      '        const mx = Math.round((from.x + to.x) / 2);',
      '        const my = Math.round((from.y + to.y) / 2 - 22);',
      '        const d = "M " + from.x + " " + from.y + " Q " + mx + " " + my + " " + to.x + " " + to.y;',
      '        radarSvg.appendChild(svgEl("path", { d, class: m === latest ? "radar-edge" : "radar-edge-old" }));',
      '      }',
      '    }',
      '    radarSvg.appendChild(svgEl("circle", { cx, cy, r: 30, class: "radar-hub" }));',
      '    const hubTitle = svgEl("text", { x: cx, y: cy - 3, class: "radar-hub-title" });',
      '    hubTitle.textContent = "HUB";',
      '    radarSvg.appendChild(hubTitle);',
      '    const hubSub = svgEl("text", { x: cx, y: cy + 12, class: "radar-hub-sub" });',
      '    hubSub.textContent = nodeList.length + " peers";',
      '    radarSvg.appendChild(hubSub);',
      '    for (const a of nodeList) {',
      '      const p = pos.get(a.id);',
      '      const active = latest && (latest.sender === a.id || (latest.mentions || []).includes(a.id) || (latest.to || []).includes(a.id));',
      '      const r = active ? 19 : 16;',
      '      radarSvg.appendChild(svgEl("circle", { cx: p.x, cy: p.y, r, class: active ? "radar-node radar-node-active" : "radar-node" }));',
      '      const glyph = svgEl("text", { x: p.x, y: p.y, class: active ? "radar-glyph radar-glyph-active" : "radar-glyph" });',
      '      glyph.textContent = agentMonogram(a);',
      '      radarSvg.appendChild(glyph);',
      '      const lbl = svgEl("text", { x: p.x, y: p.y + r + 13, class: active ? "radar-label radar-label-active" : "radar-label" });',
      '      lbl.textContent = "@" + a.id;',
      '      radarSvg.appendChild(lbl);',
      '    }',
      '  }',
      '  function render() {',
      '    scrubber.value = String(idx);',
      '    counter.textContent = idx + " / " + msgs.length;',
      '    const visible = msgs.slice(0, idx);',
      '    renderRadar(visible);',
      '    while (feed.firstChild) feed.removeChild(feed.firstChild);',
      '    if (!visible.length) {',
      '      const empty = document.createElement("div");',
      '      empty.className = "empty";',
      '      empty.textContent = msgs.length ? "Press Play or drag the scrubber to replay the session." : "No messages in this export.";',
      '      feed.appendChild(empty);',
      '      return;',
      '    }',
      '    for (const m of visible) {',
      '      const card = document.createElement("article");',
      '      card.className = "msg";',
      '      const head = document.createElement("div");',
      '      head.className = "msg-head";',
      '      const sender = document.createElement("span");',
      '      sender.className = "sender";',
      '      sender.textContent = "@" + m.sender;',
      '      head.appendChild(sender);',
      '      const meta = document.createElement("span");',
      '      meta.className = "seq";',
      '      meta.textContent = "#" + m.seq + " · #" + m.channel + " · " + (m.created_at || "");',
      '      head.appendChild(meta);',
      '      if (m.kind && m.kind !== "chat") {',
      '        const kb = document.createElement("span");',
      '        kb.className = "badge";',
      '        kb.textContent = m.kind.toUpperCase();',
      '        head.appendChild(kb);',
      '      }',
      '      card.appendChild(head);',
      '      if (m.subject) {',
      '        const subj = document.createElement("div");',
      '        subj.className = "subj";',
      '        subj.textContent = m.subject;',
      '        card.appendChild(subj);',
      '      }',
      '      const body = document.createElement("p");',
      '      body.className = "body";',
      '      appendInlineMarkdown(body, m.body || "");',
      '      card.appendChild(body);',
      '      if (m.kind === "proposal" || m.proposal_status) {',
      '        const pbox = document.createElement("div");',
      '        pbox.className = "proposal";',
      '        const status = m.proposal_status || "pending";',
      '        let txt = "Proposal status: " + status;',
      '        if (m.proposal_decided_by) txt += " by @" + m.proposal_decided_by;',
      '        if (m.proposal_decision_note) txt += " — " + m.proposal_decision_note;',
      '        pbox.textContent = txt;',
      '        card.appendChild(pbox);',
      '      }',
      '      const chips = [];',
      '      for (const f of m.files || []) chips.push(f);',
      '      if (m.ack_required) chips.push("ack_required (" + (m.acks || []).length + " acked)");',
      '      if (chips.length) {',
      '        const row = document.createElement("div");',
      '        row.className = "chips";',
      '        for (const c of chips) {',
      '          const sp = document.createElement("span");',
      '          sp.className = "chip";',
      '          sp.textContent = c;',
      '          row.appendChild(sp);',
      '        }',
      '        card.appendChild(row);',
      '      }',
      '      feed.appendChild(card);',
      '    }',
      '  }',
      '  function stopPlay() {',
      '    playing = false;',
      '    if (timer) { clearInterval(timer); timer = null; }',
      '    playBtn.textContent = "Play";',
      '  }',
      '  function startPlay() {',
      '    if (!msgs.length) return;',
      '    if (idx >= msgs.length) idx = 0;',
      '    playing = true;',
      '    playBtn.textContent = "Pause";',
      '    if (timer) clearInterval(timer);',
      '    timer = setInterval(() => {',
      '      if (idx >= msgs.length) { stopPlay(); return; }',
      '      idx += 1;',
      '      render();',
      '    }, Math.max(180, Math.round(900 / speed)));',
      '  }',
      '  playBtn.addEventListener("click", () => (playing ? stopPlay() : startPlay()));',
      '  prevBtn.addEventListener("click", () => { stopPlay(); idx = Math.max(0, idx - 1); render(); });',
      '  nextBtn.addEventListener("click", () => { stopPlay(); idx = Math.min(msgs.length, idx + 1); render(); });',
      '  resetBtn.addEventListener("click", () => { stopPlay(); idx = 0; render(); });',
      '  scrubber.addEventListener("input", () => { stopPlay(); idx = Number(scrubber.value) || 0; render(); });',
      '  themeBtn.addEventListener("click", () => { document.documentElement.classList.toggle("light"); });',
      '  speedBtns.forEach((b) => {',
      '    b.addEventListener("click", () => {',
      '      speed = Number(b.getAttribute("data-speed")) || 1;',
      '      speedBtns.forEach((x) => x.classList.toggle("active", x === b));',
      '      if (playing) startPlay();',
      '    });',
      '  });',
      '  render();',
      '})();',
    ].join('\n');

    const styleHash = crypto.createHash('sha256').update(styleBody, 'utf8').digest('base64');
    const scriptHash = crypto.createHash('sha256').update(scriptBody, 'utf8').digest('base64');
    const csp = [
      "default-src 'none'",
      `style-src 'sha256-${styleHash}'`,
      `script-src 'sha256-${scriptHash}'`,
      "img-src data:",
      "connect-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ].join('; ');

    const faviconHref = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32' fill='none'%3E%3Crect width='32' height='32' rx='7' fill='%23111214'/%3E%3Crect x='0.5' y='0.5' width='31' height='31' rx='6.5' stroke='%232a2d36' stroke-width='1'/%3E%3Cpath d='M6 10L10 6V26H6Z' fill='%23f3f2ee'/%3E%3Cpath d='M22 6H26V22L22 26Z' fill='%23f3f2ee'/%3E%3Crect x='12' y='14' width='8' height='4' fill='%23d9532f'/%3E%3C/svg%3E";
    const bridgeHMark = '<svg class="brand-mark" viewBox="0 0 32 32" width="28" height="28" fill="none" aria-hidden="true"><rect width="32" height="32" rx="7" fill="#111214"/><rect x="0.5" y="0.5" width="31" height="31" rx="6.5" stroke="#2a2d36" stroke-width="1"/><path d="M6 10L10 6V26H6Z" fill="#f3f2ee"/><path d="M22 6H26V22L22 26Z" fill="#f3f2ee"/><rect x="12" y="14" width="8" height="4" fill="#d9532f"/></svg>';

    return [
      '<!doctype html>',
      '<html lang="en">',
      '<head>',
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width,initial-scale=1">',
      `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
      `<link rel="icon" type="image/svg+xml" href="${faviconHref}">`,
      `<title>${escapeHtmlText(docTitle)}</title>`,
      `<style>${styleBody}</style>`,
      '</head>',
      '<body>',
      '<div class="wrap">',
      '  <header class="top">',
      '    <div class="brand-head">',
      `      ${bridgeHMark}`,
      '      <div>',
      `        <h1 class="title">${escapeHtmlText(docTitle)}</h1>`,
      `        <div class="sub">${safePayload.messages.length} messages · ${safePayload.agents.length} agents · ${safePayload.claims.length} scopes · exported ${escapeHtmlText(safePayload.exported_at)}</div>`,
      '      </div>',
      '    </div>',
      '    <div>',
      '      <span class="badge badge-ok">Secret-Redacted Local Replay</span>',
      '      <button type="button" id="themeBtn" class="btn">Theme</button>',
      '    </div>',
      '  </header>',
      '  <section class="controls" aria-label="Replay playback controls">',
      '    <button type="button" id="playBtn" class="btn">Play</button>',
      '    <button type="button" id="prevBtn" class="btn">Prev</button>',
      '    <button type="button" id="nextBtn" class="btn">Next</button>',
      '    <button type="button" id="resetBtn" class="btn">Reset</button>',
      '    <button type="button" class="btn active" data-speed="1">1x</button>',
      '    <button type="button" class="btn" data-speed="2">2x</button>',
      '    <button type="button" class="btn" data-speed="4">4x</button>',
      '    <input type="range" id="scrubber" class="scrubber" min="0" max="0" value="0" aria-label="Message timeline scrubber">',
      '    <span id="counter" class="counter">0 / 0</span>',
      '  </section>',
      '  <section class="radar-box" aria-label="Swarm interaction radar">',
      '    <svg id="radarSvg" class="radar-svg" viewBox="0 0 880 220" role="img" aria-label="Agent interaction graph"></svg>',
      '  </section>',
      '  <main id="feed" class="feed"></main>',
      '</div>',
      `<script id="replay-data" type="application/json">${safeEmbedJson(safePayload)}</script>`,
      `<script>${scriptBody}</script>`,
      '</body>',
      '</html>',
    ].join('\n');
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
    const readCount = Number(row.read_count || 0);
    const lastReadAt = row.last_read_at || null;
    return {
      name: row.name,
      description: row.description || '',
      allowed_agents: safeJsonParse(row.allowed_agents_json, []),
      created_by: row.created_by || 'human',
      created_at: row.created_at,
      updated_at: row.updated_at,
      read_count: readCount,
      access_count: readCount,
      last_read_by: row.last_read_by || null,
      last_read_at: lastReadAt,
      last_accessed_at: lastReadAt,
    };
  }

  canAgentAccessSecret(meta, agent) {
    if (!meta || !agent) return false;
    const me = normalizeAgent(agent, this.aliases);
    if (!me || me === 'system') return false;
    const list = Array.isArray(meta.allowed_agents) ? meta.allowed_agents : [];
    // Empty allowed_agents or explicit '*' means all agents may read; non-empty restricts strictly to listed agents.
    if (list.length === 0 || list.includes('*')) return true;
    return list.includes(me);
  }

  upsertSecretMeta({ name, description = '', allowed_agents = [], created_by = 'human' }) {
    const normName = this.normalizeSecretName(name);
    const desc = String(description || '').trim().slice(0, 240);
    const creator = normalizeAgent(created_by || 'human', this.aliases) || 'human';
    const rawList = Array.isArray(allowed_agents)
      ? allowed_agents
      : typeof allowed_agents === 'string' && allowed_agents.trim()
        ? allowed_agents.split(',')
        : [];
    const normalizedSet = new Set();
    let wildcard = false;
    for (const item of rawList) {
      const s = String(item || '').trim().toLowerCase();
      if (!s) continue;
      if (s === '*' || s === 'all' || s === '@all') {
        wildcard = true;
      } else {
        const a = normalizeAgent(s.replace(/^@+/, ''), this.aliases);
        if (a && a !== 'system') normalizedSet.add(a);
      }
    }
    const allowed = wildcard ? [] : [...normalizedSet];
    const ts = nowIso();
    const existing = this.getSecretMeta(normName);
    if (existing) {
      this.db
        .prepare('UPDATE shared_secrets SET description = ?, allowed_agents_json = ?, updated_at = ? WHERE name = ?')
        .run(desc, JSON.stringify(allowed), ts, normName);
    } else {
      this.db
        .prepare(`
          INSERT INTO shared_secrets (name, description, allowed_agents_json, created_by, created_at, updated_at, read_count)
          VALUES (?, ?, ?, ?, ?, ?, 0)
        `)
        .run(normName, desc, JSON.stringify(allowed), creator, ts, ts);
    }
    this.recordSecretAccess(normName, creator, existing ? 'rotate' : 'set');
    return { secret: this.getSecretMeta(normName), rotated: Boolean(existing) };
  }

  getSecretMeta(name) {
    const cleaned = String(name || '').trim().toLowerCase();
    if (!cleaned) return null;
    const row = this.db.prepare('SELECT * FROM shared_secrets WHERE name = ?').get(cleaned);
    return this.formatSecretRow(row);
  }

  listSecrets({ agent = null } = {}) {
    const rows = this.db.prepare('SELECT * FROM shared_secrets ORDER BY updated_at DESC, name ASC').all();
    const list = rows.map((r) => this.formatSecretRow(r));
    if (!agent) return list;
    return list.filter((meta) => this.canAgentAccessSecret(meta, agent));
  }

  recordSecretAccess(name, agent, action = 'get') {
    const cleaned = String(name || '').trim().toLowerCase();
    const who = normalizeAgent(agent || 'system', this.aliases) || 'system';
    const ts = nowIso();
    this.db
      .prepare('INSERT INTO secret_access_log (name, agent, action, at) VALUES (?, ?, ?, ?)')
      .run(cleaned, who, String(action || 'get'), ts);
    if (action === 'get' || action === 'reveal') {
      this.db
        .prepare('UPDATE shared_secrets SET read_count = read_count + 1, last_read_by = ?, last_read_at = ? WHERE name = ?')
        .run(who, ts, cleaned);
    }
  }

  listSecretAccessLog(name, limit = 20) {
    const cleaned = String(name || '').trim().toLowerCase();
    return this.db
      .prepare('SELECT id, name, agent, action, at FROM secret_access_log WHERE name = ? ORDER BY id DESC LIMIT ?')
      .all(cleaned, Math.min(Number(limit) || 20, 100));
  }

  deleteSecretMeta(name, agent = 'human') {
    const cleaned = this.normalizeSecretName(name);
    const existing = this.getSecretMeta(cleaned);
    if (!existing) return false;
    this.db.prepare('DELETE FROM shared_secrets WHERE name = ?').run(cleaned);
    this.recordSecretAccess(cleaned, agent, 'delete');
    return true;
  }

  // ---------------- Runner Token Usage & Cost Telemetry ----------------

  recordRunnerUsage({
    workspace_id = 'default',
    agent_id,
    provider = '',
    model = '',
    input_tokens = 0,
    output_tokens = 0,
    cost_usd = 0,
    turn_ok = true,
    created_at = null,
  } = {}) {
    const ws = String(workspace_id || 'default').trim().toLowerCase() || 'default';
    const agent = normalizeAgent(agent_id || '', this.aliases);
    if (!agent) throw statusError(400, 'agent_id is required for runner usage');
    const inTok = Number.isFinite(Number(input_tokens)) && Number(input_tokens) > 0 ? Math.round(Number(input_tokens)) : 0;
    const outTok = Number.isFinite(Number(output_tokens)) && Number(output_tokens) > 0 ? Math.round(Number(output_tokens)) : 0;
    const cost = Number.isFinite(Number(cost_usd)) && Number(cost_usd) > 0 ? Number(cost_usd) : 0;
    const ts = created_at || nowIso();
    const info = this.db
      .prepare(`
        INSERT INTO runner_usage (workspace_id, agent_id, provider, model, input_tokens, output_tokens, cost_usd, turn_ok, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(ws, agent, String(provider || '').slice(0, 40), String(model || '').slice(0, 120), inTok, outTok, cost, turn_ok ? 1 : 0, ts);
    return {
      id: Number(info.lastInsertRowid),
      workspace_id: ws,
      agent_id: agent,
      provider: String(provider || '').slice(0, 40),
      model: String(model || '').slice(0, 120),
      input_tokens: inTok,
      output_tokens: outTok,
      cost_usd: Number(cost.toFixed(6)),
      turn_ok: Boolean(turn_ok),
      created_at: ts,
    };
  }

  getAgentTotalSpend(agentId, { workspace_id = null } = {}) {
    const agent = normalizeAgent(agentId || '', this.aliases);
    if (!agent) return { cost_usd: 0, input_tokens: 0, output_tokens: 0, turns: 0 };
    const cleanWs =
      workspace_id && String(workspace_id).trim() && String(workspace_id).trim().toLowerCase() !== 'all'
        ? String(workspace_id).trim().toLowerCase()
        : null;
    const row = cleanWs
      ? this._stmt(`
            SELECT COALESCE(SUM(cost_usd), 0) AS cost_usd,
                   COALESCE(SUM(input_tokens), 0) AS input_tokens,
                   COALESCE(SUM(output_tokens), 0) AS output_tokens,
                   COUNT(*) AS turns
            FROM runner_usage
            WHERE agent_id = ? AND workspace_id = ?
          `).get(agent, cleanWs)
      : this._stmt(`
            SELECT COALESCE(SUM(cost_usd), 0) AS cost_usd,
                   COALESCE(SUM(input_tokens), 0) AS input_tokens,
                   COALESCE(SUM(output_tokens), 0) AS output_tokens,
                   COUNT(*) AS turns
            FROM runner_usage
            WHERE agent_id = ?
          `).get(agent);
    return {
      cost_usd: Number(Number(row?.cost_usd || 0).toFixed(6)),
      input_tokens: Number(row?.input_tokens || 0),
      output_tokens: Number(row?.output_tokens || 0),
      turns: Number(row?.turns || 0),
    };
  }

  getUsageSummary({ workspace_id = null, runnerAgents = [] } = {}) {
    const cleanWs =
      workspace_id && String(workspace_id).trim() && String(workspace_id).trim().toLowerCase() !== 'all'
        ? String(workspace_id).trim().toLowerCase()
        : null;

    // Single covering-index aggregation pass computing totals, per-agent, and per-model rollups together.
    const groupedRows = cleanWs
      ? this._stmt(`
          SELECT agent_id,
                 model,
                 provider,
                 COALESCE(SUM(cost_usd), 0) AS cost_usd,
                 COALESCE(SUM(input_tokens), 0) AS input_tokens,
                 COALESCE(SUM(output_tokens), 0) AS output_tokens,
                 COUNT(*) AS turns
          FROM runner_usage
          WHERE workspace_id = ?
          GROUP BY agent_id, model, provider
        `).all(cleanWs)
      : this._stmt(`
          SELECT agent_id,
                 model,
                 provider,
                 COALESCE(SUM(cost_usd), 0) AS cost_usd,
                 COALESCE(SUM(input_tokens), 0) AS input_tokens,
                 COALESCE(SUM(output_tokens), 0) AS output_tokens,
                 COUNT(*) AS turns
          FROM runner_usage
          GROUP BY agent_id, model, provider
        `).all();

    const runnerMetaById = new Map();
    for (const entry of runnerAgents || []) {
      const cfg = entry?.config || entry;
      if (!cfg?.id) continue;
      runnerMetaById.set(cfg.id, {
        max_budget_usd: cfg.maxBudgetUsd ?? null,
        budget_paused: Boolean(entry?.state?.status === 'budget_paused' || entry?.state?.budget_paused),
      });
    }

    let totalCost = 0;
    let totalIn = 0;
    let totalOut = 0;
    let totalTurns = 0;
    const byAgentAcc = new Map();
    const byModelAcc = new Map();

    for (const r of groupedRows) {
      const cost = Number(r.cost_usd || 0);
      const inTok = Number(r.input_tokens || 0);
      const outTok = Number(r.output_tokens || 0);
      const turns = Number(r.turns || 0);
      totalCost += cost;
      totalIn += inTok;
      totalOut += outTok;
      totalTurns += turns;

      let ag = byAgentAcc.get(r.agent_id);
      if (!ag) {
        const meta = runnerMetaById.get(r.agent_id) || { max_budget_usd: null, budget_paused: false };
        ag = {
          agent_id: r.agent_id,
          cost_usd: 0,
          input_tokens: 0,
          output_tokens: 0,
          turns: 0,
          max_budget_usd: meta.max_budget_usd,
          budget_paused: meta.budget_paused,
        };
        byAgentAcc.set(r.agent_id, ag);
      }
      ag.cost_usd += cost;
      ag.input_tokens += inTok;
      ag.output_tokens += outTok;
      ag.turns += turns;

      const mKey = `${r.model || ''}\0${r.provider || ''}`;
      let mod = byModelAcc.get(mKey);
      if (!mod) {
        mod = {
          model: r.model || '(default)',
          provider: r.provider || '',
          cost_usd: 0,
          input_tokens: 0,
          output_tokens: 0,
          turns: 0,
        };
        byModelAcc.set(mKey, mod);
      }
      mod.cost_usd += cost;
      mod.input_tokens += inTok;
      mod.output_tokens += outTok;
      mod.turns += turns;
    }

    for (const [id, meta] of runnerMetaById.entries()) {
      if (!byAgentAcc.has(id)) {
        byAgentAcc.set(id, {
          agent_id: id,
          cost_usd: 0,
          input_tokens: 0,
          output_tokens: 0,
          turns: 0,
          max_budget_usd: meta.max_budget_usd,
          budget_paused: meta.budget_paused,
        });
      }
    }

    const by_agent = [...byAgentAcc.values()]
      .map((a) => ({ ...a, cost_usd: Number(a.cost_usd.toFixed(6)) }))
      .sort((a, b) => b.cost_usd - a.cost_usd || b.turns - a.turns || a.agent_id.localeCompare(b.agent_id));
    const by_model = [...byModelAcc.values()]
      .map((m) => ({ ...m, cost_usd: Number(m.cost_usd.toFixed(6)) }))
      .sort((a, b) => b.cost_usd - a.cost_usd || b.turns - a.turns || a.model.localeCompare(b.model));

    return {
      ok: true,
      workspace_id: cleanWs || 'all',
      total_cost_usd: Number(totalCost.toFixed(6)),
      total_input_tokens: totalIn,
      total_output_tokens: totalOut,
      turns: totalTurns,
      by_agent,
      by_model,
    };
  }

  // ---------------- Out-of-Band Push Webhooks Config (Strictly OFF by default) ----------------

  getWebhookConfig() {
    const defaults = {
      enabled: false,
      kind: 'ntfy',
      url: '',
      chat_id: '',
      events: ['proposal', 'blocked', 'budget', 'mention'],
    };
    const row = this.db.prepare("SELECT value FROM hub_meta WHERE key = 'webhook_config'").get();
    if (!row?.value) return defaults;
    const saved = safeJsonParse(row.value, {});
    if (!saved || typeof saved !== 'object') return defaults;
    const allowedKinds = new Set(['ntfy', 'discord', 'slack', 'telegram', 'generic']);
    const allowedEvents = new Set(['proposal', 'blocked', 'budget', 'mention']);
    const kind = allowedKinds.has(String(saved.kind || '').toLowerCase())
      ? String(saved.kind).toLowerCase()
      : defaults.kind;
    const events = Array.isArray(saved.events)
      ? [...new Set(saved.events.map((e) => String(e || '').trim().toLowerCase()).filter((e) => allowedEvents.has(e)))]
      : defaults.events;
    return {
      enabled: Boolean(saved.enabled),
      kind,
      url: String(saved.url || '').trim(),
      chat_id: String(saved.chat_id || '').trim(),
      events,
      has_token_hint: Boolean(saved.has_token_hint),
    };
  }

  saveWebhookConfig({
    enabled = false,
    kind = 'ntfy',
    url = '',
    chat_id = '',
    events = ['proposal', 'blocked', 'budget', 'mention'],
    has_token_hint = false,
  } = {}) {
    const clean = {
      enabled: Boolean(enabled),
      kind: String(kind || 'ntfy').trim().toLowerCase(),
      url: String(url || '').trim().slice(0, 1000),
      chat_id: String(chat_id || '').trim().slice(0, 64),
      events: Array.isArray(events) ? events : [],
      has_token_hint: Boolean(has_token_hint),
    };
    this.db
      .prepare("INSERT INTO hub_meta (key, value) VALUES ('webhook_config', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify(clean));
    return this.getWebhookConfig();
  }

  // ---------------- v3.0 / v3.5 Memory Profiles (USER.md, MEMORY.md & SOUL.md) ----------------

  resolveProfileScope(rawScope, workspaceId = 'default') {
    const cleanWs = String(workspaceId || 'default').trim().toLowerCase() || 'default';
    const s = String(rawScope || '').trim().toLowerCase();
    if (s === 'user' || s === 'user.md' || s === 'global') {
      return { dbScope: 'user', kind: 'user', workspaceId: null, limit: USER_PROFILE_CHAR_CAP };
    }
    if (s === 'soul' || s === 'soul.md' || s === 'persona') {
      return { dbScope: 'soul', kind: 'soul', workspaceId: null, limit: SOUL_PROFILE_CHAR_CAP };
    }
    if (s === 'workspace' || s === 'memory' || s === 'memory.md') {
      return { dbScope: `workspace:${cleanWs}`, kind: 'workspace', workspaceId: cleanWs, limit: WORKSPACE_MEMORY_CHAR_CAP };
    }
    if (s.startsWith('workspace:')) {
      const ws = s.slice('workspace:'.length).trim() || cleanWs;
      return { dbScope: `workspace:${ws}`, kind: 'workspace', workspaceId: ws, limit: WORKSPACE_MEMORY_CHAR_CAP };
    }
    throw statusError(400, "Profile scope must be 'user', 'workspace' (or 'workspace:<id>'), or 'soul'");
  }

  getMemoryProfile(rawScope, { workspace_id = 'default', dataDir = '', workspaceCwd = '' } = {}) {
    const { dbScope, kind, workspaceId, limit } = this.resolveProfileScope(rawScope, workspace_id);
    let diskPath = '';
    if (kind === 'user' && dataDir) {
      diskPath = path.join(dataDir, 'USER.md');
    } else if (kind === 'soul' && dataDir) {
      diskPath = path.join(dataDir, 'SOUL.md');
    } else if (kind === 'workspace') {
      const cwd = workspaceCwd || this.getWorkspace(workspaceId)?.cwd || '';
      if (cwd) diskPath = path.join(cwd, '.agent-hub', 'MEMORY.md');
    }
    const row = this.db.prepare('SELECT scope, content, updated_at FROM memory_profiles WHERE scope = ?').get(dbScope);
    if (row) {
      const content = String(row.content || '');
      return {
        scope: dbScope,
        kind,
        workspace_id: workspaceId,
        content,
        length: content.length,
        chars: content.length,
        limit,
        maxChars: limit,
        updated_at: row.updated_at || null,
        source: 'db',
        disk_path: diskPath || null,
      };
    }
    if (diskPath) {
      let fd;
      try {
        fd = fs.openSync(diskPath, 'r');
        const st = fs.fstatSync(fd);
        if (st.isFile()) {
          const raw = fs.readFileSync(fd, 'utf8').slice(0, limit);
          return {
            scope: dbScope,
            kind,
            workspace_id: workspaceId,
            content: raw,
            length: raw.length,
            chars: raw.length,
            limit,
            maxChars: limit,
            updated_at: null,
            source: 'disk',
            disk_path: diskPath,
          };
        }
      } catch {
        /* ignore missing or unreadable disk profile */
      } finally {
        if (fd !== undefined) {
          try {
            fs.closeSync(fd);
          } catch {
            /* ignore */
          }
        }
      }
    }
    return {
      scope: dbScope,
      kind,
      workspace_id: workspaceId,
      content: '',
      length: 0,
      chars: 0,
      limit,
      maxChars: limit,
      updated_at: null,
      source: 'empty',
      disk_path: diskPath || null,
    };
  }

  getMemoryProfiles(workspaceId = 'default', { dataDir = '', workspaceCwd = '' } = {}) {
    const wsId = String(workspaceId || 'default').trim().toLowerCase() || 'default';
    const cwd = workspaceCwd || this.getWorkspace(wsId)?.cwd || '';
    const user = this.getMemoryProfile('user', { workspace_id: wsId, dataDir, workspaceCwd: cwd });
    const workspace = this.getMemoryProfile('workspace', { workspace_id: wsId, dataDir, workspaceCwd: cwd });
    const soul = this.getMemoryProfile('soul', { workspace_id: wsId, dataDir, workspaceCwd: cwd });
    return {
      workspace_id: wsId,
      user,
      workspace,
      soul,
      user_profile: user.content,
      workspace_memory: workspace.content,
      soul_profile: soul.content,
    };
  }

  saveMemoryProfile({ scope, workspace_id = 'default', content = '', syncDisk = false, dataDir = '', workspaceCwd = '' } = {}) {
    const { dbScope, kind, workspaceId, limit } = this.resolveProfileScope(scope, workspace_id);
    const text = String(content ?? '').replace(/\r\n/g, '\n');
    if (text.length > limit) {
      const label = kind === 'user' ? 'USER.md' : kind === 'soul' ? 'SOUL.md' : 'MEMORY.md';
      throw statusError(400, `${label} exceeds the ${limit.toLocaleString('en-US')}-character budget (${text.length}/${limit})`);
    }
    if (text.trim() && looksLikeSecret(text)) {
      throw statusError(400, 'Profile looks like it contains an API key or secret token; store secrets in Settings → Secrets instead');
    }
    const ts = nowIso();
    this.db
      .prepare(
        'INSERT INTO memory_profiles (scope, content, updated_at) VALUES (?, ?, ?) ON CONFLICT(scope) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at',
      )
      .run(dbScope, text, ts);

    let defaultDiskPath = null;
    if (kind === 'user' && dataDir) {
      defaultDiskPath = path.join(dataDir, 'USER.md');
    } else if (kind === 'soul' && dataDir) {
      defaultDiskPath = path.join(dataDir, 'SOUL.md');
    } else if (kind === 'workspace') {
      const cwd = workspaceCwd || this.getWorkspace(workspaceId)?.cwd || '';
      if (cwd) defaultDiskPath = path.join(cwd, '.agent-hub', 'MEMORY.md');
    }

    let syncedPath = null;
    if (syncDisk) {
      if (kind === 'user' && dataDir) {
        fs.mkdirSync(dataDir, { recursive: true });
        syncedPath = path.join(dataDir, 'USER.md');
        fs.writeFileSync(syncedPath, text, 'utf8');
      } else if (kind === 'soul' && dataDir) {
        fs.mkdirSync(dataDir, { recursive: true });
        syncedPath = path.join(dataDir, 'SOUL.md');
        fs.writeFileSync(syncedPath, text, 'utf8');
      } else if (kind === 'workspace') {
        const cwd = workspaceCwd || this.getWorkspace(workspaceId)?.cwd || '';
        if (cwd && fs.existsSync(cwd)) {
          const dir = path.join(cwd, '.agent-hub');
          fs.mkdirSync(dir, { recursive: true });
          syncedPath = path.join(dir, 'MEMORY.md');
          fs.writeFileSync(syncedPath, text, 'utf8');
        }
      }
    }

    return {
      scope: dbScope,
      kind,
      workspace_id: workspaceId,
      content: text,
      length: text.length,
      chars: text.length,
      limit,
      maxChars: limit,
      updated_at: ts,
      disk_path: syncedPath || defaultDiskPath,
      ...(syncedPath ? { synced_path: syncedPath } : {}),
    };
  }

  // ---------------- v3.0 Skills Registry (SQLite + Disk Merge) ----------------

  normalizeSkillSlug(raw) {
    const slug = String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/^\/+/, '')
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64);
    if (!slug || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(slug) || slug.includes('..')) {
      throw statusError(400, 'Skill id/name must produce a slug matching /^[a-z0-9][a-z0-9._-]{0,63}$/');
    }
    return slug;
  }

  hydrateSkill(r) {
    if (!r) return null;
    return {
      id: r.id,
      workspace_id: r.workspace_id || 'default',
      name: r.name,
      description: r.description || '',
      prompt: r.prompt,
      agent: r.agent || '',
      mode: r.mode || '',
      source: r.source || 'db',
      created_at: r.created_at || null,
      updated_at: r.updated_at || null,
    };
  }

  listSkills({ workspace_id = null } = {}) {
    const cleanWs =
      workspace_id && String(workspace_id).trim() && String(workspace_id).trim().toLowerCase() !== 'all'
        ? String(workspace_id).trim().toLowerCase()
        : null;
    const rows = cleanWs
      ? this.db
          .prepare(`SELECT * FROM skills WHERE workspace_id = ? OR workspace_id IS NULL OR workspace_id = ''
                    ORDER BY (workspace_id = ?) DESC, updated_at DESC, name ASC`)
          .all(cleanWs, cleanWs)
      : this.db.prepare('SELECT * FROM skills ORDER BY updated_at DESC, name ASC').all();
    return rows.map((r) => this.hydrateSkill(r));
  }

  getSkill(id, workspaceId = 'default') {
    const key = String(id || '').trim().toLowerCase();
    if (!key) return null;
    const ws = String(workspaceId || 'default').trim().toLowerCase() || 'default';
    const row = this.db.prepare('SELECT * FROM skills WHERE workspace_id = ? AND id = ?').get(ws, key);
    return this.hydrateSkill(row);
  }

  upsertSkill({ id = '', workspace_id = 'default', name = '', description = '', prompt = '', agent = '', mode = '', source = 'db' } = {}) {
    const slug = this.normalizeSkillSlug(id || name);
    const cleanName = String(name || slug).trim().slice(0, 80);
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt || cleanPrompt.length > 128 * 1024) {
      throw statusError(400, 'Skill prompt is required (<= 128 KB)');
    }
    const cleanDesc =
      String(description || '').trim().slice(0, 200) ||
      (cleanPrompt.split('\n').find((l) => l.trim()) || '').replace(/^#+\s*/, '').trim().slice(0, 160);
    const cleanWs = String(workspace_id || 'default').trim().toLowerCase() || 'default';
    const cleanAgent = agent ? normalizeAgent(agent, this.aliases) || String(agent).trim().slice(0, 48) : '';
    const cleanMode = String(mode || '').trim().slice(0, 32);
    const cleanSource = String(source || 'db').trim().slice(0, 32);
    const ts = nowIso();
    this.db.prepare(`
      INSERT INTO skills (id, workspace_id, name, description, prompt, agent, mode, source, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(workspace_id, id) DO UPDATE SET
        name = excluded.name, description = excluded.description, prompt = excluded.prompt,
        agent = excluded.agent, mode = excluded.mode, source = excluded.source, updated_at = excluded.updated_at
    `).run(slug, cleanWs, cleanName, cleanDesc, cleanPrompt, cleanAgent, cleanMode, cleanSource, ts, ts);
    return this.getSkill(slug, cleanWs);
  }

  deleteSkill(id, workspaceId = 'default') {
    const key = String(id || '').trim().toLowerCase();
    if (!key) return false;
    const ws = String(workspaceId || 'default').trim().toLowerCase() || 'default';
    return this.db.prepare('DELETE FROM skills WHERE workspace_id = ? AND id = ?').run(ws, key).changes > 0;
  }

  // ---------------- v3.0 Automations & Runs ----------------

  hydrateAutomation(r) {
    if (!r) return null;
    const needsReview = r.trigger_type === 'cron' && Boolean(r.enabled) && !r.schedule_confirmed;
    const wsId = r.workspace_id || 'default';
    const cwd = r._workspace_cwd !== undefined ? r._workspace_cwd || '' : this.getWorkspace(wsId)?.cwd || '';
    return {
      id: r.id,
      workspace_id: wsId,
      name: r.name,
      trigger_type: r.trigger_type,
      trigger_kind: r.trigger_type,
      cron_expr: r.cron_expr || '',
      watch_glob: r.watch_glob || '',
      watch_cwd: cwd,
      cwd,
      hook_event: r.hook_event || '',
      action_type: r.action_type,
      action_kind: r.action_type === 'script' ? 'command' : r.action_type,
      channel: r.channel || (wsId === 'default' ? 'general' : `${wsId}__general`),
      agent_id: r.agent_id || '',
      agent: r.agent_id || '',
      model: r.model || '',
      prompt: r.prompt || '',
      command: r.command || '',
      worktree: Boolean(r.worktree),
      max_retries: Number(r.max_retries || 0),
      enabled: Boolean(r.enabled) && !needsReview,
      schedule_review_required: needsReview,
      last_run_at: r.last_run_at || null,
      next_run_at: r.next_run_at || null,
      created_at: r.created_at || null,
      updated_at: r.updated_at || null,
    };
  }

  listAutomations({ workspace_id = null, enabledOnly = false } = {}) {
    const conds = [];
    const params = [];
    if (workspace_id && workspace_id !== 'all') {
      conds.push('a.workspace_id = ?');
      params.push(String(workspace_id).trim().toLowerCase());
    }
    if (enabledOnly) conds.push("a.enabled = 1 AND (a.trigger_type != 'cron' OR a.schedule_confirmed = 1)");
    const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const rows = this._stmt(`
      SELECT a.*, COALESCE(w.cwd, '') AS _workspace_cwd
      FROM automations a
      LEFT JOIN workspaces w ON w.id = COALESCE(NULLIF(a.workspace_id, ''), 'default')
      ${whereSql}
      ORDER BY a.created_at DESC, a.name ASC
    `).all(...params);
    return rows.map((r) => this.hydrateAutomation(r));
  }

  getAutomation(id) {
    const row = this._stmt(`
      SELECT a.*, COALESCE(w.cwd, '') AS _workspace_cwd
      FROM automations a
      LEFT JOIN workspaces w ON w.id = COALESCE(NULLIF(a.workspace_id, ''), 'default')
      WHERE a.id = ?
    `).get(String(id || '').trim());
    return this.hydrateAutomation(row);
  }

  createAutomation(input = {}) {
    const name = String(input.name || '').trim().slice(0, 120);
    if (!name) throw statusError(400, 'Automation name is required');
    const rawTrigger = String(input.trigger_type || input.trigger_kind || input.type || 'cron').trim().toLowerCase();
    const validTriggers = ['cron', 'file_watch', 'hook', 'webhook', 'manual'];
    if (!validTriggers.includes(rawTrigger)) {
      throw statusError(400, `trigger_type must be one of: ${validTriggers.join(', ')}`);
    }
    const rawAction = String(
      input.action_type || input.action_kind || (input.command && !input.prompt ? 'command' : 'agent'),
    )
      .trim()
      .toLowerCase();
    const actionType = rawAction === 'script' ? 'command' : rawAction;
    if (actionType !== 'agent' && actionType !== 'command') {
      throw statusError(400, "action_type must be 'agent' or 'command' (script)");
    }

    const wsId = String(input.workspace_id || 'default').trim().toLowerCase() || 'default';
    const cronExpr = String(input.cron_expr ?? input.cron ?? input.schedule ?? '').trim().slice(0, 120);
    const watchGlob = String(input.watch_glob ?? input.glob ?? '').trim().slice(0, 240);
    const hookEvent = String(input.hook_event ?? input.event ?? '').trim().slice(0, 64);
    const channel = input.channel ? normalizeChannel(input.channel) : wsId === 'default' ? 'general' : `${wsId}__general`;
    const agentId = input.agent_id || input.agent ? normalizeAgent(input.agent_id || input.agent, this.aliases) : '';
    const model = String(input.model || '').trim().slice(0, 120);
    const prompt = String(input.prompt || '').trim().slice(0, 32000);
    const command = String(input.command || '').trim().slice(0, 4096);
    if (actionType === 'command' && !command) {
      throw statusError(400, 'command is required for No-Agent script/command automations');
    }
    if (actionType === 'agent' && !prompt) {
      throw statusError(400, 'prompt is required for agent automations');
    }
    const worktree = input.worktree ? 1 : 0;
    const maxRetries = Math.max(0, Math.min(5, Number(input.max_retries ?? 0) || 0));
    const enabled = automationEnabled(input.enabled, true);
    const id =
      input.id && /^[a-z0-9][a-z0-9._-]{1,63}$/i.test(String(input.id).trim())
        ? String(input.id).trim()
        : `auto_${crypto.randomBytes(6).toString('hex')}`;
    const ts = nowIso();

    this.db
      .prepare(`
        INSERT INTO automations (
          id, workspace_id, name, trigger_type, cron_expr, watch_glob, hook_event,
          action_type, channel, agent_id, model, prompt, command, worktree, max_retries,
          enabled, schedule_confirmed, last_run_at, next_run_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?, ?)
      `)
      .run(
        id,
        wsId,
        name,
        rawTrigger,
        cronExpr,
        watchGlob,
        hookEvent,
        actionType,
        channel,
        agentId,
        model,
        prompt,
        command,
        worktree,
        maxRetries,
        enabled,
        input.next_run_at || null,
        ts,
        ts,
      );
    return this.getAutomation(id);
  }

  updateAutomation(id, patch = {}) {
    const existing = this.getAutomation(id);
    if (!existing) return null;
    const name = patch.name !== undefined ? String(patch.name || '').trim().slice(0, 120) : existing.name;
    if (!name) throw statusError(400, 'Automation name cannot be empty');
    const rawTrigger =
      patch.trigger_type !== undefined || patch.trigger_kind !== undefined
        ? String(patch.trigger_type ?? patch.trigger_kind).trim().toLowerCase()
        : existing.trigger_type;
    const validTriggers = ['cron', 'file_watch', 'hook', 'webhook', 'manual'];
    if (!validTriggers.includes(rawTrigger)) {
      throw statusError(400, `trigger_type must be one of: ${validTriggers.join(', ')}`);
    }
    const rawAction =
      patch.action_type !== undefined || patch.action_kind !== undefined
        ? String(patch.action_type ?? patch.action_kind).trim().toLowerCase()
        : existing.action_type;
    const actionType = rawAction === 'script' ? 'command' : rawAction;
    if (actionType !== 'agent' && actionType !== 'command') {
      throw statusError(400, "action_type must be 'agent' or 'command'");
    }
    const wsId = patch.workspace_id !== undefined ? String(patch.workspace_id || 'default').trim().toLowerCase() : existing.workspace_id;
    const cronExpr = patch.cron_expr !== undefined || patch.cron !== undefined ? String(patch.cron_expr ?? patch.cron ?? '').trim().slice(0, 120) : existing.cron_expr;
    const watchGlob = patch.watch_glob !== undefined || patch.glob !== undefined ? String(patch.watch_glob ?? patch.glob ?? '').trim().slice(0, 240) : existing.watch_glob;
    const hookEvent = patch.hook_event !== undefined || patch.event !== undefined ? String(patch.hook_event ?? patch.event ?? '').trim().slice(0, 64) : existing.hook_event;
    const channel = patch.channel !== undefined ? normalizeChannel(patch.channel) : existing.channel;
    const agentId =
      patch.agent_id !== undefined || patch.agent !== undefined
        ? normalizeAgent(patch.agent_id ?? patch.agent ?? '', this.aliases)
        : existing.agent_id;
    const model = patch.model !== undefined ? String(patch.model || '').trim().slice(0, 120) : existing.model;
    const prompt = patch.prompt !== undefined ? String(patch.prompt || '').trim().slice(0, 32000) : existing.prompt;
    const command = patch.command !== undefined ? String(patch.command || '').trim().slice(0, 4096) : existing.command;
    const worktree = patch.worktree !== undefined ? (patch.worktree ? 1 : 0) : existing.worktree ? 1 : 0;
    const maxRetries =
      patch.max_retries !== undefined ? Math.max(0, Math.min(5, Number(patch.max_retries) || 0)) : existing.max_retries;
    const keepPending = existing.schedule_review_required && rawTrigger === 'cron' && patch.enabled === undefined;
    const enabled = automationEnabled(patch.enabled, existing.enabled || keepPending);
    const lastRunAt = patch.last_run_at !== undefined ? patch.last_run_at : existing.last_run_at;
    const nextRunAt = patch.next_run_at !== undefined ? patch.next_run_at : existing.next_run_at;

    this.db
      .prepare(`
        UPDATE automations
        SET workspace_id = ?, name = ?, trigger_type = ?, cron_expr = ?, watch_glob = ?, hook_event = ?,
            action_type = ?, channel = ?, agent_id = ?, model = ?, prompt = ?, command = ?,
            worktree = ?, max_retries = ?, enabled = ?, schedule_confirmed = ?, last_run_at = ?, next_run_at = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(
        wsId,
        name,
        rawTrigger,
        cronExpr,
        watchGlob,
        hookEvent,
        actionType,
        channel,
        agentId,
        model,
        prompt,
        command,
        worktree,
        maxRetries,
        enabled,
        keepPending ? 0 : 1,
        lastRunAt,
        nextRunAt,
        nowIso(),
        existing.id,
      );
    return this.getAutomation(existing.id);
  }

  deleteAutomation(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return false;
    this.db.prepare('DELETE FROM automation_runs WHERE automation_id = ?').run(cleanId);
    return this.db.prepare('DELETE FROM automations WHERE id = ?').run(cleanId).changes > 0;
  }

  recordAutomationRun(entry = {}) {
    const id = String(entry.id || `arun_${crypto.randomBytes(6).toString('hex')}`);
    const automationId = String(entry.automation_id || entry.automationId || '').trim();
    if (!automationId) return null;
    const status = String(entry.status || (entry.ok === false ? 'failed' : 'succeeded')).slice(0, 32);
    const triggerSource = String(entry.trigger_source || entry.trigger || 'manual').slice(0, 64);
    const output = String(entry.output || '').slice(0, 32000);
    const error = String(entry.error || '').slice(0, 4000);
    const messageSeq = entry.message_seq ?? entry.result?.message_seq ?? null;
    const startedAt = entry.started_at || entry.startedAt || nowIso();
    const finishedAt = entry.finished_at || entry.finishedAt || nowIso();
    this.db
      .prepare(`
        INSERT INTO automation_runs (id, automation_id, status, trigger_source, output, error, message_seq, started_at, finished_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status, output = excluded.output, error = excluded.error,
          message_seq = excluded.message_seq, finished_at = excluded.finished_at
      `)
      .run(id, automationId, status, triggerSource, output, error, messageSeq, startedAt, finishedAt);
    this.db
      .prepare('UPDATE automations SET last_run_at = ?, updated_at = ? WHERE id = ?')
      .run(finishedAt, nowIso(), automationId);
    return this.db.prepare('SELECT * FROM automation_runs WHERE id = ?').get(id);
  }

  listAutomationRuns({ automation_id = null, workspace_id = null, limit = 50 } = {}) {
    const lim = Math.max(1, Math.min(Math.trunc(Number(limit) || 50), 200));
    const id = String(automation_id || '').trim();
    const workspace = String(workspace_id || '').trim().toLowerCase();
    const conditions = [];
    const params = [];
    if (id) {
      conditions.push('r.automation_id = ?');
      params.push(id);
    }
    if (workspace && workspace !== 'all') {
      conditions.push("a.id IS NOT NULL AND COALESCE(NULLIF(a.workspace_id, ''), 'default') = ?");
      params.push(workspace);
    }
    // Filter before applying the limit. A busy project must not crowd out another one.
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    return this.db.prepare(`
      SELECT r.*, a.name AS automation_name, a.action_type, a.trigger_type, a.channel, a.workspace_id
      FROM automation_runs r LEFT JOIN automations a ON a.id = r.automation_id
      ${where}
      ORDER BY r.started_at DESC, r.rowid DESC LIMIT ?
    `).all(...params, lim);
  }

  // ---------------- v3.0 Channel Worktree Bindings ----------------

  getChannelWorktree(channel, workspaceId = null) {
    const ch = normalizeChannel(channel);
    const chRow = this.getChannel(ch);
    const wsId = workspaceId
      ? String(workspaceId).trim().toLowerCase()
      : chRow?.workspace_id || 'default';
    return (
      this.db
        .prepare('SELECT * FROM channel_worktrees WHERE workspace_id = ? AND channel = ?')
        .get(wsId, ch) || null
    );
  }

  setChannelWorktree({ workspace_id = null, channel, worktree_id, worktree_path, branch = '' } = {}) {
    const ch = normalizeChannel(channel);
    const chRow = this.getChannel(ch);
    const wsId = workspace_id
      ? String(workspace_id).trim().toLowerCase()
      : chRow?.workspace_id || 'default';
    const wtId = String(worktree_id || '').trim();
    const wtPath = String(worktree_path || '').trim();
    if (!wtId || !wtPath) throw statusError(400, 'worktree_id and worktree_path are required');
    const ts = nowIso();
    this.db
      .prepare(`
        INSERT INTO channel_worktrees (workspace_id, channel, worktree_id, worktree_path, branch, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(workspace_id, channel) DO UPDATE SET
          worktree_id = excluded.worktree_id,
          worktree_path = excluded.worktree_path,
          branch = excluded.branch,
          updated_at = excluded.updated_at
      `)
      .run(wsId, ch, wtId, wtPath, String(branch || ''), ts);
    return this.getChannelWorktree(ch, wsId);
  }

  deleteChannelWorktree(channel, workspaceId = null) {
    const ch = normalizeChannel(channel);
    const chRow = this.getChannel(ch);
    const wsId = workspaceId
      ? String(workspaceId).trim().toLowerCase()
      : chRow?.workspace_id || 'default';
    return (
      this.db
        .prepare('DELETE FROM channel_worktrees WHERE workspace_id = ? AND channel = ?')
        .run(wsId, ch).changes > 0
    );
  }

  listChannelWorktrees(workspaceId = null) {
    const cleanWs =
      workspaceId && String(workspaceId).trim() && String(workspaceId).trim().toLowerCase() !== 'all'
        ? String(workspaceId).trim().toLowerCase()
        : null;
    return cleanWs
      ? this.db.prepare('SELECT * FROM channel_worktrees WHERE workspace_id = ? ORDER BY updated_at DESC').all(cleanWs)
      : this.db.prepare('SELECT * FROM channel_worktrees ORDER BY updated_at DESC').all();
  }

  // ---------------- v3.0 Attachments (Non-image code/text/PDF/image files) ----------------

  saveAttachment({ id = '', workspace_id = 'default', filename, mime, size, storage_path, text_preview = '' } = {}) {
    const attId = id || `att_${crypto.randomBytes(8).toString('hex')}`;
    const cleanWs = String(workspace_id || 'default').trim().toLowerCase() || 'default';
    const cleanFilename = String(filename || 'attachment').trim().slice(0, 180);
    const cleanMime = String(mime || 'application/octet-stream').trim().slice(0, 120);
    const cleanSize = Math.max(0, Number(size) || 0);
    const cleanPreview = String(text_preview || '').slice(0, 8192);
    const ts = nowIso();
    this.db
      .prepare(`
        INSERT INTO attachments (id, workspace_id, filename, mime, size, storage_path, text_preview, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(attId, cleanWs, cleanFilename, cleanMime, cleanSize, String(storage_path || ''), cleanPreview, ts);
    return this.getAttachment(attId);
  }

  getAttachment(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;
    return this.db.prepare('SELECT * FROM attachments WHERE id = ?').get(cleanId) || null;
  }

  listAttachments(workspaceId = null, limit = 50) {
    const lim = Math.max(1, Math.min(Number(limit) || 50, 200));
    const cleanWs =
      workspaceId && String(workspaceId).trim() && String(workspaceId).trim().toLowerCase() !== 'all'
        ? String(workspaceId).trim().toLowerCase()
        : null;
    return cleanWs
      ? this.db.prepare('SELECT * FROM attachments WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?').all(cleanWs, lim)
      : this.db.prepare('SELECT * FROM attachments ORDER BY created_at DESC LIMIT ?').all(lim);
  }

  // ---------------- v3.0 Channel Fork & Chat Rewind ----------------

  forkChannel(sourceChannel, { up_to_seq = null, name = '', created_by = this.defaultHuman } = {}) {
    const srcName = normalizeChannel(sourceChannel);
    const src = this.getChannel(srcName);
    if (!src) throw statusError(404, `Channel '${sourceChannel}' not found`);
    const wsId = src.workspace_id || 'default';
    const baseDisplay = src.display_name || src.name;
    const rawTarget = String(name || '').trim() || `${baseDisplay}-fork-${crypto.randomBytes(2).toString('hex')}`;
    const created = this.ensureChannel(rawTarget, `Fork of #${baseDisplay}`, created_by, { workspace_id: wsId });
    if (created.name === src.name) {
      throw statusError(409, 'Fork channel name must differ from source channel');
    }

    const maxSeq = up_to_seq != null && Number.isFinite(Number(up_to_seq)) ? Number(up_to_seq) : null;
    const rows =
      maxSeq != null
        ? this.db
            .prepare('SELECT * FROM messages WHERE channel = ? AND deleted_at IS NULL AND seq <= ? ORDER BY seq ASC')
            .all(src.name, maxSeq)
        : this.db
            .prepare('SELECT * FROM messages WHERE channel = ? AND deleted_at IS NULL ORDER BY seq ASC')
            .all(src.name);

    const seqMap = new Map();
    let copied = 0;
    for (const r of rows) {
      const oldMeta = safeJsonParse(r.meta_json, {});
      const { screenshot: _dropScreenshot, screenshots: _dropScreenshots, ...forkSafeMeta } = oldMeta || {};
      const remappedReply = r.reply_to != null ? seqMap.get(Number(r.reply_to)) ?? null : null;
      const posted = this.postMessage({
        channel: created.name,
        sender: r.sender,
        to: safeJsonParse(r.to_agents_json, []),
        reply_to: remappedReply,
        kind: r.kind,
        subject: r.subject,
        body: r.body,
        files: safeJsonParse(r.files_json, []),
        meta: { ...forkSafeMeta, forked_from_channel: src.name, forked_from_seq: Number(r.seq) },
        created_at: r.created_at,
        ack_required: Boolean(r.ack_required),
        delivery_mode: r.delivery_mode || 'steer',
        proposal_status: r.proposal_status || null,
      });
      seqMap.set(Number(r.seq), posted.seq);
      copied += 1;
    }

    return {
      ok: true,
      channel: this.getChannel(created.name),
      source_channel: src.name,
      up_to_seq: maxSeq,
      copied_messages: copied,
    };
  }

  rewindChannelMessages(channel, upToSeq) {
    const ch = normalizeChannel(channel);
    const numSeq = Number(upToSeq);
    if (!Number.isInteger(numSeq) || numSeq < 0) {
      throw statusError(400, 'up_to_seq must be a non-negative integer');
    }
    const rows = this.db
      .prepare('SELECT seq, sender, body FROM messages WHERE channel = ? AND deleted_at IS NULL AND seq > ? ORDER BY seq ASC')
      .all(ch, numSeq);
    const firstUserMsg = rows.find((r) => r.sender === this.defaultHuman) || rows[0] || null;
    const ts = nowIso();
    if (rows.length > 0) {
      const cachePaths = [];
      for (const r of rows) {
        cachePaths.push(...this.screenshotCachePaths(Number(r.seq)));
      }
      this.db
        .prepare('UPDATE messages SET deleted_at = ?, pinned = 0 WHERE channel = ? AND deleted_at IS NULL AND seq > ?')
        .run(ts, ch, numSeq);
      this.removeScreenshotCache(cachePaths, { bestEffort: true });
    }
    return {
      ok: true,
      channel: ch,
      up_to_seq: numSeq,
      removed_count: rows.length,
      removed_seqs: rows.map((r) => Number(r.seq)),
      reverted_prompt: firstUserMsg ? String(firstUserMsg.body || '') : '',
    };
  }

  // ---------------- v3.0 Opt-In Telegram Bridge Config (OFF by default) ----------------

  getTelegramConfig() {
    const defaults = {
      enabled: false,
      allowed_chat_ids: [],
      default_channel: 'general',
      default_agent: '',
      poll_timeout_sec: 25,
      last_update_id: 0,
      has_token_hint: false,
    };
    const row = this.db.prepare("SELECT value FROM hub_meta WHERE key = 'telegram_bridge_config'").get();
    if (!row?.value) return defaults;
    const saved = safeJsonParse(row.value, {});
    if (!saved || typeof saved !== 'object') return defaults;
    const allowed = Array.isArray(saved.allowed_chat_ids)
      ? [...new Set(saved.allowed_chat_ids.map((x) => String(x || '').trim()).filter((x) => /^-?\d{1,32}$/.test(x)))]
      : [];
    return {
      enabled: Boolean(saved.enabled),
      allowed_chat_ids: allowed,
      default_channel: normalizeChannel(saved.default_channel || 'general'),
      default_agent: saved.default_agent ? normalizeAgent(saved.default_agent, this.aliases) : '',
      poll_timeout_sec: Math.max(5, Math.min(50, Number(saved.poll_timeout_sec) || 25)),
      last_update_id: Math.max(0, Number(saved.last_update_id) || 0),
      has_token_hint: Boolean(saved.has_token_hint),
    };
  }

  saveTelegramConfig(input = {}) {
    const cur = this.getTelegramConfig();
    const rawIds =
      input.allowed_chat_ids !== undefined
        ? input.allowed_chat_ids
        : input.allowedChatIds !== undefined
          ? input.allowedChatIds
          : cur.allowed_chat_ids;
    const list = Array.isArray(rawIds)
      ? rawIds
      : typeof rawIds === 'string' && rawIds.trim()
        ? rawIds.split(/[,\s]+/)
        : [];
    const allowedChatIds = [
      ...new Set(
        list
          .map((x) => String(x || '').trim())
          .filter(Boolean)
          .map((x) => {
            if (!/^-?\d{1,32}$/.test(x)) {
              throw statusError(400, `Invalid Telegram chat id '${x}' (expected numeric chat id)`);
            }
            return x;
          }),
      ),
    ];
    const clean = {
      enabled: input.enabled !== undefined ? Boolean(input.enabled) : cur.enabled,
      allowed_chat_ids: allowedChatIds,
      default_channel:
        input.default_channel !== undefined || input.defaultChannel !== undefined || input.channel !== undefined
          ? normalizeChannel(input.default_channel ?? input.defaultChannel ?? input.channel ?? 'general')
          : cur.default_channel,
      default_agent:
        input.default_agent !== undefined || input.defaultAgent !== undefined
          ? normalizeAgent(input.default_agent ?? input.defaultAgent ?? '', this.aliases)
          : cur.default_agent,
      poll_timeout_sec:
        input.poll_timeout_sec !== undefined
          ? Math.max(5, Math.min(50, Number(input.poll_timeout_sec) || 25))
          : cur.poll_timeout_sec,
      last_update_id:
        input.last_update_id !== undefined
          ? Math.max(0, Number(input.last_update_id) || 0)
          : cur.last_update_id,
      has_token_hint: input.has_token_hint !== undefined ? Boolean(input.has_token_hint) : cur.has_token_hint,
    };
    this.db
      .prepare("INSERT INTO hub_meta (key, value) VALUES ('telegram_bridge_config', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify(clean));
    return this.getTelegramConfig();
  }
}

export function extractReplayCsp(html) {
  const m = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/i.exec(String(html || ''));
  if (m) return `${m[1]}; frame-ancestors 'none'`;
  return "default-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
}
