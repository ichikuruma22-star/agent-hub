// SQLite persistence for managed agents (additive tables only; backward-compatible with older hubs).
import crypto from 'node:crypto';
import { nowIso } from '../config.mjs';
import { buildSafeFtsQuery } from '../db.mjs';

const MAX_EVENT_BYTES = 128 * 1024;
const MAX_APPROVAL_BYTES = 2 * 1024 * 1024;
const RUN_COLS = [
  "id, agent_id, instance_uid, channel, trigger_seq, reply_seq, status, hop, session_id, model, ",
  "error_kind, cost_usd, input_tokens, output_tokens, cached_tokens, context_used, context_window, ",
  "checkpoint_before, checkpoint_after, error, started_at, ended_at, ",
  "CASE WHEN diff_json != '' THEN 1 ELSE 0 END AS has_diff, ",
  "CASE WHEN output_json != '' THEN 1 ELSE 0 END AS has_output, ",
  "CASE WHEN timeline_json != '' THEN 1 ELSE 0 END AS has_timeline",
].join('');
const JOB_COLS =
  'id, name, command, args_json, cwd, restart_policy, interval_sec, auto_start, status, pid, last_exit_code, restart_count, last_started_at, last_stopped_at, created_by, created_at, updated_at';
const RUN_PATCH_COLS = [
  'reply_seq', 'status', 'session_id', 'cost_usd', 'error', 'ended_at', 'diff_json', 'output_json',
  'input_tokens', 'output_tokens', 'cached_tokens', 'context_used', 'context_window', 'timeline_json',
  'checkpoint_before', 'checkpoint_after', 'model', 'error_kind', 'cwd',
];
const JOB_PATCH_COLS = [
  'name', 'command', 'args_json', 'cwd', 'restart_policy', 'interval_sec', 'auto_start', 'status',
  'pid', 'last_exit_code', 'restart_count', 'logs_json', 'last_started_at', 'last_stopped_at',
];
const USAGE_AGG =
  'COALESCE(SUM(cost_usd), 0) AS spent_usd, SUM(runs) AS runs, COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens';

const EXTRA_COLUMNS = [
  ['runner_sessions', ['reported_context_json', 'context_reading_json', 'context_revision'], "TEXT NOT NULL DEFAULT ''"],
  ['runner_runs', ['instance_uid', 'diff_json', 'output_json', 'timeline_json', 'checkpoint_before', 'checkpoint_after', 'model', 'error_kind', 'cwd'], "TEXT NOT NULL DEFAULT ''"],
  ['runner_runs', ['input_tokens', 'output_tokens', 'cached_tokens', 'context_used', 'context_window'], 'INTEGER NOT NULL DEFAULT 0'],
  ['runner_approvals', ['instance_uid', 'expires_at'], "TEXT NOT NULL DEFAULT ''"],
  ['runner_approvals', ['protected'], 'INTEGER NOT NULL DEFAULT 0'],
  ['agent_memory', ['owner_uid'], "TEXT NOT NULL DEFAULT ''"],
  ['agent_memory', ['scope'], "TEXT NOT NULL DEFAULT 'private'"],
];

const SESSIONS_TABLE_DDL = `CREATE TABLE IF NOT EXISTS runner_sessions (
  instance_uid TEXT NOT NULL, channel_id TEXT NOT NULL DEFAULT '', agent_id TEXT NOT NULL,
  provider TEXT NOT NULL, session_id TEXT NOT NULL, prompt_hash TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL, PRIMARY KEY (instance_uid, channel_id)
);`;

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS runner_agents (
    id TEXT PRIMARY KEY, config_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  ${SESSIONS_TABLE_DDL}
  CREATE INDEX IF NOT EXISTS idx_runner_sessions_uid ON runner_sessions(instance_uid);
  CREATE TABLE IF NOT EXISTS runner_turn_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_runner_turn_events_run ON runner_turn_events(run_id, seq);
  CREATE TABLE IF NOT EXISTS runner_runs (
    id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, channel TEXT NOT NULL, trigger_seq INTEGER, reply_seq INTEGER,
    status TEXT NOT NULL, hop INTEGER NOT NULL DEFAULT 0, session_id TEXT NOT NULL DEFAULT '',
    cost_usd REAL NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '', started_at TEXT NOT NULL, ended_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_runner_runs_agent ON runner_runs(agent_id, started_at);
  CREATE INDEX IF NOT EXISTS idx_runner_runs_trigger ON runner_runs(trigger_seq);
  CREATE INDEX IF NOT EXISTS idx_runner_runs_reply ON runner_runs(reply_seq);
  CREATE TABLE IF NOT EXISTS runner_approvals (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL, agent_id TEXT NOT NULL, reply_seq INTEGER,
    tool_name TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', input_json TEXT NOT NULL DEFAULT '{}',
    reason TEXT NOT NULL DEFAULT '', can_always INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending', decided_by TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, decided_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_runner_approvals_status ON runner_approvals(status, created_at);
  CREATE TABLE IF NOT EXISTS agent_memory (
    id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT NOT NULL, content TEXT NOT NULL,
    tags_json TEXT NOT NULL DEFAULT '[]', source TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_agent_memory_agent ON agent_memory(agent_id, id);
  CREATE TABLE IF NOT EXISTS runner_keys (
    name TEXT PRIMARY KEY, provider TEXT NOT NULL DEFAULT '', label TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS runner_approval_rules (
    id TEXT PRIMARY KEY, agent_id TEXT NOT NULL DEFAULT '*', tool_name TEXT NOT NULL, pattern TEXT NOT NULL,
    cwd_prefix TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_runner_rules_agent ON runner_approval_rules(agent_id, tool_name);
  CREATE TABLE IF NOT EXISTS runner_jobs (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, command TEXT NOT NULL, args_json TEXT NOT NULL DEFAULT '[]',
    cwd TEXT NOT NULL DEFAULT '', restart_policy TEXT NOT NULL DEFAULT 'on-failure',
    interval_sec INTEGER NOT NULL DEFAULT 0, auto_start INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'stopped', pid INTEGER, last_exit_code INTEGER,
    restart_count INTEGER NOT NULL DEFAULT 0, logs_json TEXT NOT NULL DEFAULT '[]', last_started_at TEXT,
    last_stopped_at TEXT, created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS runner_workflows (
    id TEXT PRIMARY KEY, spec_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
`;

const clamp = (val, min, max, fallback) => Math.max(min, Math.min(Number(val) || fallback, max));

function parse(s, fallback) {
  try {
    return s ? JSON.parse(s) : fallback;
  } catch {
    return fallback;
  }
}

export class RunnerStore {
  constructor(hubDb) {
    this.hub = hubDb;
    this.db = hubDb.db;
    this.migrate();
  }

  #get(sql, ...p) { return this.db.prepare(sql).get(...p); }
  #all(sql, ...p) { return this.db.prepare(sql).all(...p); }
  #run(sql, ...p) { return this.db.prepare(sql).run(...p); }
  #deleteBy(table, col, val) { return this.#run(`DELETE FROM ${table} WHERE ${col} = ?`, val).changes > 0; }

  #insert(table, row, { conflict = '', update = [] } = {}) {
    const cols = Object.keys(row);
    const tail = conflict ? ` ON CONFLICT(${conflict}) DO UPDATE SET ${update.map((c) => `${c} = excluded.${c}`).join(', ')}` : '';
    return this.#run(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})${tail}`, ...Object.values(row));
  }

  #patchRow(table, id, allowed, patch, { touchUpdatedAt = false, mapVal = null } = {}) {
    const sets = touchUpdatedAt ? ['updated_at = ?'] : [];
    const vals = touchUpdatedAt ? [nowIso()] : [];
    for (const k of allowed) {
      if (patch[k] !== undefined) {
        sets.push(`${k} = ?`);
        vals.push(mapVal ? mapVal(k, patch[k]) : patch[k]);
      }
    }
    if (sets.length) this.#run(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = ?`, ...vals, id);
  }

  #getRunJson(id, col, fallback) {
    const r = this.#get(`SELECT ${col} FROM runner_runs WHERE id = ?`, id);
    return r ? parse(r[col], fallback) : undefined;
  }

  migrate() {
    const cols = this.#all('PRAGMA table_info(runner_sessions)');
    if (cols.length && !cols.some((c) => c.name === 'instance_uid')) {
      this.db.exec('DROP TABLE runner_sessions;');
    } else if (cols.length && !cols.some((c) => c.name === 'channel_id')) {
      this.db.exec(`
        BEGIN;
        ALTER TABLE runner_sessions RENAME TO runner_sessions_v2_legacy;
        ${SESSIONS_TABLE_DDL}
        INSERT INTO runner_sessions (instance_uid, channel_id, agent_id, provider, session_id, prompt_hash, updated_at)
        SELECT instance_uid, '', agent_id, provider, session_id, prompt_hash, updated_at FROM runner_sessions_v2_legacy;
        DROP TABLE runner_sessions_v2_legacy;
        COMMIT;
      `);
    }
    this.db.exec(SCHEMA_SQL);
    this.hub.ensureRunnerBudgets?.();
    for (const [table, names, def] of EXTRA_COLUMNS) {
      for (const col of names) this.hub.addColumnIfMissing(table, col, def);
    }
    this.#run("UPDATE runner_sessions SET context_revision = lower(hex(randomblob(16))) WHERE context_revision = ''");
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_agent_memory_owner ON agent_memory(owner_uid, id);
      CREATE INDEX IF NOT EXISTS idx_runner_runs_uid ON runner_runs(instance_uid, started_at);
    `);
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
    const ts = nowIso();
    this.#run("UPDATE runner_approvals SET status = 'expired', decided_at = ? WHERE status = 'pending'", ts);
    this.#run("UPDATE runner_runs SET status = 'not_started', ended_at = ?, error = 'hub restarted before it started' WHERE status = 'queued'", ts);
    this.#run("UPDATE runner_runs SET status = 'interrupted', ended_at = ?, error = 'hub restarted mid-run; check its work before retrying' WHERE status IN ('running','awaiting_approval')", ts);
    this.#run("UPDATE runner_jobs SET status = 'interrupted', pid = NULL, last_stopped_at = ? WHERE status IN ('running','scheduled')", ts);
  }

  // ---------------- Agent configs & API keys ----------------

  listAgentConfigs() {
    return this.#all('SELECT config_json FROM runner_agents ORDER BY id ASC').map((r) => parse(r.config_json, null)).filter(Boolean);
  }

  getAgentConfig(id) {
    const r = this.#get('SELECT config_json FROM runner_agents WHERE id = ?', id);
    return r ? parse(r.config_json, null) : null;
  }

  saveAgentConfig(config) {
    const ts = nowIso();
    this.#insert('runner_agents', { id: config.id, config_json: JSON.stringify(config), created_at: ts, updated_at: ts }, {
      conflict: 'id', update: ['config_json', 'updated_at'],
    });
    return this.getAgentConfig(config.id);
  }

  deleteAgentConfig(id, uid = '') {
    if (uid) this.#run('DELETE FROM runner_sessions WHERE instance_uid = ?', uid);
    return this.#deleteBy('runner_agents', 'id', id);
  }

  listKeys() { return this.#all('SELECT name, provider, label, created_at, updated_at FROM runner_keys ORDER BY name'); }

  recordKey(name, { provider = '', label = '' } = {}) {
    const ts = nowIso();
    this.#insert('runner_keys', { name, provider: String(provider).slice(0, 40), label: String(label).slice(0, 80), created_at: ts, updated_at: ts }, {
      conflict: 'name', update: ['provider', 'label', 'updated_at'],
    });
  }

  forgetKey(name) { return this.#deleteBy('runner_keys', 'name', name); }

  // ---------------- Provider sessions ----------------

  getSession(uid, channelId = '') {
    const ch = String(channelId || '');
    const row = !ch
      ? this.#get('SELECT * FROM runner_sessions WHERE instance_uid = ? ORDER BY updated_at DESC LIMIT 1', uid)
      : this.#get('SELECT * FROM runner_sessions WHERE instance_uid = ? AND channel_id = ?', uid, ch)
        || (ch === 'general' && this.#get("SELECT * FROM runner_sessions WHERE instance_uid = ? AND channel_id = ''", uid));
    return row ? { ...row, reportedContext: parse(row.reported_context_json, null), reading: parse(row.context_reading_json, null) } : null;
  }

  listSessions(uid) { return this.#all('SELECT * FROM runner_sessions WHERE instance_uid = ? ORDER BY updated_at DESC', uid); }

  setSession(uid, agentId, provider, sessionId, promptHash = '', channelId = '', reportedContext = null, revision = crypto.randomUUID()) {
    this.#insert('runner_sessions', {
      instance_uid: uid, channel_id: String(channelId || ''), agent_id: agentId,
      provider, session_id: sessionId, prompt_hash: promptHash, updated_at: nowIso(),
      reported_context_json: reportedContext?.sessionId === sessionId ? JSON.stringify(reportedContext) : '',
      context_reading_json: '', context_revision: revision,
    }, { conflict: 'instance_uid, channel_id', update: ['provider', 'session_id', 'prompt_hash', 'updated_at', 'reported_context_json', 'context_reading_json', 'context_revision'] });
  }

  // Rotate before a turn starts, even if it is later cancelled or the process exits.
  // A provider capacity can survive a new turn, but never a model or context change.
  invalidateContext(uid, channel = null, turnRevision = null) {
    this.#run(`UPDATE runner_sessions SET context_reading_json = '',
        context_revision = coalesce(?, lower(hex(randomblob(16)))),
        reported_context_json = CASE WHEN ? IS NULL THEN '' ELSE reported_context_json END
      WHERE instance_uid = ? AND (? IS NULL OR channel_id = ? OR (channel_id = '' AND ? = 'general'))`,
    turnRevision, turnRevision, uid, channel, channel, channel);
  }

  finishSessionTurn(uid, channel, sessionId, revision, reading) {
    this.#run(`UPDATE runner_sessions SET context_reading_json = ?, context_revision = ?, updated_at = ?
      WHERE instance_uid = ? AND channel_id = ? AND session_id = ? AND context_revision = ?`,
    JSON.stringify(reading), crypto.randomUUID(), nowIso(), uid, channel, sessionId, revision);
  }

  // A channel restart is one operation, even when it includes several agents.
  compactSessions(channel, plans) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const notes = [];
      for (const { revision, memory } of plans) {
        const uid = memory.owner_uid;
        if (this.getSession(uid, channel)?.context_revision !== revision) {
          this.db.exec('ROLLBACK');
          return null;
        }
        const note = this.addMemory(memory);
        if (!note?.id) throw new Error('Could not save the session note');
        this.clearSession(uid, channel);
        notes.push(note);
      }
      this.db.exec('COMMIT');
      return notes;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  clearSession(uid, channelId = null) {
    if (channelId != null && String(channelId) !== '') {
      const ch = String(channelId);
      this.#run('DELETE FROM runner_sessions WHERE instance_uid = ? AND channel_id = ?', uid, ch);
      if (ch === 'general') this.#run("DELETE FROM runner_sessions WHERE instance_uid = ? AND channel_id = ''", uid);
      return;
    }
    this.#run('DELETE FROM runner_sessions WHERE instance_uid = ?', uid);
  }

  renameSessionChannel(fromChannel, toChannel) {
    if (fromChannel && toChannel && fromChannel !== toChannel) {
      this.#run('UPDATE OR REPLACE runner_sessions SET channel_id = ?, updated_at = ?, context_revision = lower(hex(randomblob(16))) WHERE channel_id = ?', String(toChannel), nowIso(), String(fromChannel));
    }
  }

  deleteSessionChannel(channel) {
    if (channel) this.#run('DELETE FROM runner_sessions WHERE channel_id = ?', String(channel));
  }

  // ---------------- Runs & telemetry ----------------

  createRun({ agent_id, instance_uid = '', channel, trigger_seq, hop }) {
    const id = `run_${crypto.randomUUID().slice(0, 12)}`;
    this.#insert('runner_runs', {
      id, agent_id, instance_uid, channel, trigger_seq: trigger_seq ?? null, status: 'queued', hop: hop || 0, started_at: nowIso(),
    });
    return this.getRun(id);
  }

  updateRun(id, patch) {
    this.#patchRow('runner_runs', id, RUN_PATCH_COLS, patch);
    return this.getRun(id);
  }

  getRun(id) { return this.#get(`SELECT ${RUN_COLS} FROM runner_runs WHERE id = ?`, id) || null; }
  // Prefer a live attempt over previous retries. Two live rows signal ambiguous fan-out.
  taskRunsForMessage(seq) {
    return this.#all(`SELECT id, agent_id, channel, status, error_kind, started_at, ended_at FROM runner_runs
      WHERE trigger_seq = ? OR reply_seq = ?
      ORDER BY status IN ('queued', 'running', 'awaiting_approval') DESC, rowid DESC LIMIT 2`, seq, seq);
  }

  /** The folder the run worked in. Kept out of the run lists, which others can read. */
  getRunFolder(id) { return this.#get('SELECT cwd FROM runner_runs WHERE id = ?', id)?.cwd || ''; }
  getRunDiff(id) { return this.#getRunJson(id, 'diff_json', null); }
  getRunOutput(id) { return this.#getRunJson(id, 'output_json', null); }
  getRunTimeline(id) { return this.#getRunJson(id, 'timeline_json', []); }

  appendRunEvent(runId, seq, type, payload = {}) {
    try {
      const json = JSON.stringify(payload || {});
      const bytes = Buffer.byteLength(json);
      const payload_json = bytes <= MAX_EVENT_BYTES ? json : JSON.stringify({ payload_omitted: true, payload_bytes: bytes });
      this.#insert('runner_turn_events', {
        run_id: String(runId), seq: Number(seq || 0), type: String(type || 'event').slice(0, 64), payload_json, created_at: nowIso(),
      });
    } catch { /* ignore write errors on closed db */ }
  }

  getRunEvents(runId, { limit = 200, beforeSeq = null } = {}) {
    if (!this.getRun(runId)) return undefined;
    const lim = clamp(limit, 1, 500, 200);
    const params = beforeSeq != null ? [String(runId), beforeSeq, lim] : [String(runId), lim];
    const rows = this.#all(
      `SELECT seq, type, payload_json, created_at FROM runner_turn_events WHERE run_id = ?${beforeSeq != null ? ' AND seq < ?' : ''} ORDER BY seq DESC, id DESC LIMIT ?`,
      ...params,
    ).reverse();
    return rows.map((r) => ({ seq: Number(r.seq || 0), type: r.type, ...parse(r.payload_json, { payload_invalid: true }), created_at: r.created_at }));
  }

  listRuns({ agent = null, limit = 50 } = {}) {
    const lim = clamp(limit, 1, 200, 50);
    const sql = `SELECT ${RUN_COLS} FROM runner_runs${agent ? ' WHERE agent_id = ?' : ''} ORDER BY started_at DESC LIMIT ?`;
    return agent ? this.#all(sql, agent, lim) : this.#all(sql, lim);
  }

  lastFinishedRunSeq(uid, channel) {
    const r = this.#get("SELECT MAX(reply_seq) AS s FROM runner_runs WHERE instance_uid = ? AND channel = ? AND status IN ('done','error','interrupted')", uid, channel);
    return Number(r?.s || 0);
  }

  dailySpend(sinceIso) {
    return this.#all('SELECT agent_id, ROUND(cost_usd, 6) AS spent_usd, runs FROM runner_budget_daily WHERE day = ?', sinceIso.slice(0, 10));
  }

  agentDailySpend(agentId, sinceIso) {
    const r = this.#get('SELECT ROUND(cost_usd, 6) AS spent_usd, runs FROM runner_budget_daily WHERE day = ? AND agent_id = ?', sinceIso.slice(0, 10), agentId);
    return { spent_usd: Number(r?.spent_usd || 0), runs: Number(r?.runs || 0) };
  }

  usageSummary({ days = 7 } = {}) {
    const span = Math.floor(clamp(days, 1, 30, 7));
    const now = new Date();
    const todayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const sinceMs = todayStart - (span - 1) * 86400_000;
    const sinceIso = new Date(sinceMs).toISOString();
    const todayIso = new Date(todayStart).toISOString();
    const dayRows = this.#all(`SELECT day AS date, ${USAGE_AGG} FROM runner_budget_daily WHERE day BETWEEN ? AND ? GROUP BY day ORDER BY day ASC`, sinceIso.slice(0, 10), todayIso.slice(0, 10));
    const byDate = new Map(dayRows.map((r) => [r.date, r]));
    const daily = Array.from({ length: span }, (_, i) => {
      const date = new Date(sinceMs + i * 86400_000).toISOString().slice(0, 10);
      const r = byDate.get(date);
      return { date, spent_usd: Number(Number(r?.spent_usd || 0).toFixed(6)), runs: Number(r?.runs || 0), input_tokens: Number(r?.input_tokens || 0), output_tokens: Number(r?.output_tokens || 0) };
    });
    const agentRows = this.#all(`SELECT agent_id, ${USAGE_AGG} FROM runner_budget_daily WHERE day BETWEEN ? AND ? GROUP BY agent_id`, sinceIso.slice(0, 10), todayIso.slice(0, 10));
    return { days: span, since: sinceIso, today: todayIso.slice(0, 10), daily, agentRows, todayRows: this.dailySpend(todayIso) };
  }

  // ---------------- Approvals & rules ----------------

  createApproval({ id, run_id, agent_id, instance_uid = '', reply_seq, tool_name, summary, input, reason, can_always, protectedAction = false, expires_at = '' }) {
    const input_json = JSON.stringify(input || {});
    if (Buffer.byteLength(input_json) > MAX_APPROVAL_BYTES) return null;
    this.#insert('runner_approvals', {
      id, run_id, agent_id, instance_uid, reply_seq: reply_seq ?? null, tool_name,
      summary: summary || '', input_json, reason: reason || '', can_always: can_always ? 1 : 0,
      protected: protectedAction ? 1 : 0, status: 'pending', created_at: nowIso(), expires_at,
    });
    return this.getApproval(id);
  }

  getApproval(id) {
    const r = this.#get('SELECT * FROM runner_approvals WHERE id = ?', id);
    return r ? hydrateApproval(r) : null;
  }

  listApprovals({ status = 'pending', agent = null, limit = 100 } = {}) {
    const conds = [];
    const vals = [];
    if (status && status !== 'all') { conds.push('status = ?'); vals.push(status); }
    if (agent) { conds.push('agent_id = ?'); vals.push(agent); }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    return this.#all(`SELECT * FROM runner_approvals ${where} ORDER BY created_at DESC LIMIT ?`, ...vals, clamp(limit, 1, 500, 100)).map(hydrateApproval);
  }

  resolveApproval(id, { status, decided_by = '', note = '' }) {
    const info = this.#run(
      "UPDATE runner_approvals SET status = ?, decided_by = ?, note = ?, decided_at = ? WHERE id = ? AND status = 'pending'",
      status, decided_by, String(note || '').slice(0, 2000), nowIso(), id,
    );
    return info.changes > 0 ? this.getApproval(id) : null;
  }

  listApprovalRules({ agent = null } = {}) {
    return agent
      ? this.#all("SELECT * FROM runner_approval_rules WHERE agent_id = ? OR agent_id = '*' ORDER BY created_at DESC", String(agent).toLowerCase())
      : this.#all('SELECT * FROM runner_approval_rules ORDER BY created_at DESC');
  }

  getApprovalRule(id) { return this.#get('SELECT * FROM runner_approval_rules WHERE id = ?', id) || null; }

  createApprovalRule({ agent_id = '*', tool_name, pattern, cwd_prefix = '', created_by = '' }) {
    const existing = this.#get('SELECT * FROM runner_approval_rules WHERE agent_id = ? AND tool_name = ? AND pattern = ? AND cwd_prefix = ?', agent_id, tool_name, pattern, cwd_prefix);
    if (existing) return existing;
    const id = `rul_${crypto.randomUUID().slice(0, 12)}`;
    this.#insert('runner_approval_rules', { id, agent_id, tool_name, pattern, cwd_prefix, created_by: String(created_by || '').slice(0, 80), created_at: nowIso() });
    return this.getApprovalRule(id);
  }

  deleteApprovalRule(id) { return this.#deleteBy('runner_approval_rules', 'id', String(id)); }

  // ---------------- Supervised background jobs ----------------

  createJob({ name, command, args = [], cwd = '', restart_policy = 'on-failure', interval_sec = 0, auto_start = false, created_by = '' }) {
    const id = `job_${crypto.randomUUID().slice(0, 10)}`;
    const ts = nowIso();
    this.#insert('runner_jobs', {
      id, name, command, args_json: JSON.stringify(args || []), cwd, restart_policy,
      interval_sec: Number(interval_sec || 0), auto_start: auto_start ? 1 : 0, status: 'stopped',
      created_by: String(created_by || '').slice(0, 80), created_at: ts, updated_at: ts,
    });
    return this.getJob(id);
  }

  getJob(id) {
    const r = this.#get(`SELECT ${JOB_COLS} FROM runner_jobs WHERE id = ?`, String(id));
    return r ? hydrateJob(r) : null;
  }

  getJobLogs(id) {
    const r = this.#get('SELECT logs_json FROM runner_jobs WHERE id = ?', String(id));
    return r ? parse(r.logs_json, []) : [];
  }

  listJobs() { return this.#all(`SELECT ${JOB_COLS} FROM runner_jobs ORDER BY created_at DESC`).map(hydrateJob); }

  updateJob(id, patch = {}) {
    this.#patchRow('runner_jobs', String(id), JOB_PATCH_COLS, patch, { touchUpdatedAt: true, mapVal: (k, v) => (k === 'auto_start' ? (v ? 1 : 0) : v) });
    return this.getJob(id);
  }

  deleteJob(id) { return this.#deleteBy('runner_jobs', 'id', String(id)); }

  // ---------------- Custom orchestration workflows ----------------

  listWorkflows() {
    return this.#all('SELECT id, spec_json, created_at, updated_at FROM runner_workflows ORDER BY updated_at DESC, id ASC')
      .map((r) => {
        const spec = parse(r.spec_json, null);
        return spec ? { ...spec, id: r.id, custom: true, created_at: r.created_at, updated_at: r.updated_at } : null;
      })
      .filter(Boolean);
  }

  getWorkflow(id) {
    const r = this.#get('SELECT id, spec_json, created_at, updated_at FROM runner_workflows WHERE id = ?', String(id));
    if (!r) return null;
    const spec = parse(r.spec_json, null);
    return spec ? { ...spec, id: r.id, custom: true, created_at: r.created_at, updated_at: r.updated_at } : null;
  }

  saveWorkflow(spec) {
    const now = nowIso();
    this.#insert('runner_workflows', {
      id: spec.id,
      spec_json: JSON.stringify(spec),
      created_at: now,
      updated_at: now,
    }, { conflict: 'id', update: ['spec_json', 'updated_at'] });
    return this.getWorkflow(spec.id);
  }

  deleteWorkflow(id) { return this.#deleteBy('runner_workflows', 'id', String(id)); }

  // ---------------- Agent memory ----------------

  addMemory({ agent_id, owner_uid = '', scope = 'private', content, tags = [], source = '' }) {
    const text = String(content || '').trim();
    if (!text) throw new Error('memory content cannot be empty');
    if (scope !== 'private' && scope !== 'shared') throw new Error("scope must be 'private' or 'shared'");
    const info = this.#insert('agent_memory', {
      agent_id, owner_uid, scope, content: text.slice(0, 4000),
      tags_json: JSON.stringify((tags || []).map(String).slice(0, 12)), source: String(source).slice(0, 120), created_at: nowIso(),
    });
    return this.getMemory(Number(info.lastInsertRowid));
  }

  getMemory(id) {
    const r = this.#get('SELECT * FROM agent_memory WHERE id = ?', id);
    return r ? { ...r, tags: parse(r.tags_json, []) } : null;
  }

  deleteMemory(id) { return this.#deleteBy('agent_memory', 'id', Number(id)); }

  listMemory(uid, { query = '', limit = 50 } = {}) {
    const lim = clamp(limit, 1, 200, 50);
    const q = String(query || '').trim();
    let rows = null;
    if (q && this.memoryFts) {
      const expr = buildSafeFtsQuery(q.split(/\s+/).slice(0, 6).join(' '));
      try {
        rows = this.#all(
          "SELECT m.* FROM agent_memory m JOIN agent_memory_fts f ON f.rowid = m.id WHERE ((m.owner_uid = ? AND m.owner_uid != '') OR m.scope = 'shared') AND agent_memory_fts MATCH ? ORDER BY m.id DESC LIMIT ?",
          uid, expr.replace(/ AND /g, ' OR '), lim,
        );
      } catch { rows = null; }
    }
    if (!rows) rows = this.#all("SELECT * FROM agent_memory WHERE (owner_uid = ? AND owner_uid != '') OR scope = 'shared' ORDER BY id DESC LIMIT ?", uid, lim);
    return rows.map((r) => ({ ...r, tags: parse(r.tags_json, []) }));
  }
}

function hydrateJob(r) {
  const { args_json, ...rest } = r;
  return {
    ...rest, args: parse(args_json, []), cwd: r.cwd || '', restart_policy: r.restart_policy || 'on-failure',
    interval_sec: Number(r.interval_sec || 0), auto_start: Boolean(r.auto_start), status: r.status || 'stopped',
    pid: r.pid == null ? null : Number(r.pid), last_exit_code: r.last_exit_code == null ? null : Number(r.last_exit_code),
    restart_count: Number(r.restart_count || 0), last_started_at: r.last_started_at || null,
    last_stopped_at: r.last_stopped_at || null, created_by: r.created_by || '',
  };
}

function hydrateApproval(r) {
  const { input_json, instance_uid: _uid, ...rest } = r;
  return { ...rest, input: parse(input_json, { input_invalid: true }), can_always: Boolean(r.can_always), protected: Boolean(r.protected) };
}
