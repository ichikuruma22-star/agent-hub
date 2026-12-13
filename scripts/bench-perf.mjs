#!/usr/bin/env node
/**
 * Reproducible zero-dependency performance benchmark suite for Agent Hub.
 *
 * Seeds an ephemeral SQLite DB in os.tmpdir() with realistic heavy load:
 *   - 10,000 messages across 15 channels and 4 workspaces
 *   - ~3,000 threaded discussions, proposals, ack_required, reactions, mentions, deliveries, sealed blind rounds
 *   - 50 claims (active leases, expiring leases, done, blocked)
 *   - 10 automations + 200 automation runs
 *   - 20 agents (external, managed, excluded channels, cursors)
 *   - 500 runner_usage rows + 200 runner_runs rows
 *
 * Uses port 0 and temp data directories exclusively (never touches port 18790 or user data).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DEFAULT_ALIASES, extractMentions } from '../src/config.mjs';
import { HubDB } from '../src/db.mjs';
import { executeTool } from '../src/mcp-core.mjs';
import { createHubServer } from '../src/server.mjs';

const JSON_MODE = process.argv.includes('--json');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function summarizeSamples(name, samplesMs, opsPerSample = 1) {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = sum / Math.max(1, sorted.length);
  const p50 = percentile(sorted, 50);
  const p95 = percentile(sorted, 95);
  const opsPerSec = mean > 0 ? (1000 * opsPerSample) / mean : 0;
  return {
    name,
    iterations: sorted.length,
    ops_per_iter: opsPerSample,
    p50_ms: Number(p50.toFixed(3)),
    p95_ms: Number(p95.toFixed(3)),
    mean_ms: Number(mean.toFixed(3)),
    ops_per_sec: Number(opsPerSec.toFixed(1)),
  };
}

function benchSync(name, { warmup = 5, iterations = 50, opsPerIter = 1 }, fn) {
  for (let i = 0; i < warmup; i++) fn(i);
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    fn(i);
    samples.push(performance.now() - t0);
  }
  return summarizeSamples(name, samples, opsPerIter);
}

async function benchAsync(name, { warmup = 3, iterations = 40, opsPerIter = 1 }, fn) {
  for (let i = 0; i < warmup; i++) await fn(i);
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    await fn(i);
    samples.push(performance.now() - t0);
  }
  return summarizeSamples(name, samples, opsPerIter);
}

const WORKSPACES = [
  { id: 'default', name: 'Default', desc: 'Primary workspace' },
  { id: 'api', name: 'API Service', desc: 'Backend API and auth' },
  { id: 'frontend', name: 'Frontend App', desc: 'Web and mobile UI' },
  { id: 'infra', name: 'Infrastructure', desc: 'CI/CD and observability' },
];

const CHANNELS = [
  { name: 'general', display: 'general', ws: 'default' },
  { name: 'design', display: 'design', ws: 'default' },
  { name: 'backend', display: 'backend', ws: 'default' },
  { name: 'security', display: 'security', ws: 'default' },
  { name: 'ops', display: 'ops', ws: 'default' },
  { name: 'api__general', display: 'general', ws: 'api' },
  { name: 'api__auth', display: 'auth', ws: 'api' },
  { name: 'api__perf', display: 'perf', ws: 'api' },
  { name: 'api__db', display: 'db', ws: 'api' },
  { name: 'frontend__general', display: 'general', ws: 'frontend' },
  { name: 'frontend__ui', display: 'ui', ws: 'frontend' },
  { name: 'frontend__mobile', display: 'mobile', ws: 'frontend' },
  { name: 'infra__general', display: 'general', ws: 'infra' },
  { name: 'infra__ci', display: 'ci', ws: 'infra' },
  { name: 'infra__deploy', display: 'deploy', ws: 'infra' },
];

const AGENTS = [
  { id: 'human', name: 'Human Owner', role: 'owner', model: '', client: 'web', managed: false },
  { id: 'claude', name: 'Claude', role: 'architect', model: 'claude-sonnet-4-6', client: 'claude-code', managed: true },
  { id: 'codex', name: 'Codex', role: 'engineer', model: 'gpt-5-codex', client: 'codex', managed: true },
  { id: 'gemini', name: 'Gemini', role: 'reviewer', model: 'gemini-2.5-pro', client: 'gemini-cli', managed: false },
  { id: 'agy', name: 'Antigravity', role: 'coordinator', model: 'gemini-2.5-pro', client: 'antigravity', managed: false },
  { id: 'cursor', name: 'Cursor', role: 'frontend', model: 'claude-sonnet-4-6', client: 'cursor', managed: false },
  { id: 'opencode', name: 'OpenCode', role: 'systems', model: 'gpt-5', client: 'opencode', managed: true },
  { id: 'windsurf', name: 'Windsurf', role: 'qa', model: 'claude-sonnet-4-6', client: 'windsurf', managed: false },
  { id: 'qwen', name: 'Qwen', role: 'perf', model: 'qwen3-coder', client: 'qwen', managed: true },
  { id: 'kimi', name: 'Kimi', role: 'security', model: 'kimi-k2', client: 'kimi', managed: false },
  { id: 'grok', name: 'Grok', role: 'ops', model: 'grok-4', client: 'grok', managed: false },
  { id: 'agent-1', name: 'Worker 1', role: 'worker', model: 'gpt-5-mini', client: 'mcp', managed: false },
  { id: 'agent-2', name: 'Worker 2', role: 'worker', model: 'gpt-5-mini', client: 'mcp', managed: false },
  { id: 'agent-3', name: 'Worker 3', role: 'worker', model: 'claude-haiku-4-5', client: 'mcp', managed: false },
  { id: 'agent-4', name: 'Worker 4', role: 'worker', model: 'claude-haiku-4-5', client: 'mcp', managed: false },
  { id: 'agent-5', name: 'Worker 5', role: 'worker', model: 'gemini-2.5-flash', client: 'mcp', managed: false },
  { id: 'agent-6', name: 'Worker 6', role: 'worker', model: 'gemini-2.5-flash', client: 'mcp', managed: false },
  { id: 'agent-7', name: 'Worker 7', role: 'worker', model: 'qwen3-coder', client: 'mcp', managed: false },
  { id: 'agent-8', name: 'Worker 8', role: 'worker', model: 'deepseek-v3', client: 'mcp', managed: false },
  { id: 'agent-9', name: 'Worker 9', role: 'worker', model: 'kimi-k2', client: 'mcp', managed: false },
];

const TOPICS = [
  'SQLite WAL checkpoint latency under burst writes',
  'FTS5 tokenization for camelCase symbols and file paths',
  'WebSocket reconnect backoff and SSE Last-Event-ID replay',
  'Lease overlap detection for glob patterns in worktrees',
  'Deadlock mitigation in concurrent transaction retry loop',
  'Auth token verification cache and CSRF origin checks',
  'Memory profile budget enforcement across workspaces',
  'Proposal approval workflow and cursor monotonicity',
  'Blind compare round sealing and reveal guarantees',
  'Runner token accounting and daily spending alerts',
];

function seedHeavyFixture(dbPath, workspaceRoot) {
  const rng = mulberry32(424242);
  const db = new HubDB(dbPath);
  const raw = db.db;
  const nowMs = Date.now();
  const isoAt = (offsetMs) => new Date(nowMs + offsetMs).toISOString().replace(/\.\d{3}Z$/, 'Z');

  // Ensure runner_runs table exists (matches src/runners/store.mjs schema) so /api/usage/windows exercises real data
  raw.exec(`
    CREATE TABLE IF NOT EXISTS runner_runs (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      trigger_seq INTEGER,
      status TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      input_tokens INTEGER DEFAULT 0,
      output_tokens INTEGER DEFAULT 0,
      cost_usd REAL DEFAULT 0,
      error TEXT DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_runner_runs_agent ON runner_runs(agent_id, started_at);
    CREATE INDEX IF NOT EXISTS idx_runner_runs_channel_started ON runner_runs(channel, started_at);
    CREATE INDEX IF NOT EXISTS idx_runner_runs_status_started ON runner_runs(status, started_at DESC);
  `);

  raw.exec('BEGIN IMMEDIATE');
  try {
    const insWs = raw.prepare(`
      INSERT OR REPLACE INTO workspaces (id, name, cwd, description, created_at, updated_at, archived)
      VALUES (?, ?, ?, ?, ?, ?, 0)
    `);
    for (const ws of WORKSPACES) {
      insWs.run(ws.id, ws.name, workspaceRoot, ws.desc, isoAt(-86400_000 * 14), isoAt(-3600_000));
    }

    const insCh = raw.prepare(`
      INSERT OR REPLACE INTO channels (name, topic, created_by, created_at, archived, workspace_id, display_name, members_restricted, relay_mode)
      VALUES (?, ?, 'human', ?, 0, ?, ?, 0, 'auto')
    `);
    for (const ch of CHANNELS) {
      insCh.run(ch.name, `Discussion for ${ch.display}`, isoAt(-86400_000 * 14), ch.ws, ch.display);
    }

    const insAgent = raw.prepare(`
      INSERT OR REPLACE INTO agents (id, display_name, role, model, status, focus, color, client, last_seen, metadata_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (let i = 0; i < AGENTS.length; i++) {
      const a = AGENTS[i];
      const meta = {
        ...(a.managed ? { managed: true, role: a.role } : {}),
        ...(i % 4 === 3 ? { excluded_channels: ['ops'] } : {}),
      };
      const status = i < 10 ? 'online' : i < 16 ? 'idle' : 'offline';
      const lastSeen = i < 10 ? isoAt(-60_000) : i < 16 ? isoAt(-600_000) : isoAt(-7200_000);
      insAgent.run(a.id, a.name, a.role, a.model, status, `Working on task ${i}`, '#3b9eff', a.client, lastSeen, JSON.stringify(meta));
    }

    const insMsg = raw.prepare(`
      INSERT INTO messages (
        seq, id, channel, sender, to_agents_json, mentions_json, reply_to, kind,
        subject, body, files_json, meta_json, pinned, edited_at, deleted_at,
        ack_required, delivery_mode, proposal_status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, 'steer', ?, ?)
    `);
    const insMention = raw.prepare('INSERT OR IGNORE INTO message_mentions (seq, agent_id) VALUES (?, ?)');
    const insDelivery = raw.prepare("INSERT OR IGNORE INTO message_deliveries (seq, agent_id, instance_uid, delivered_at, origin) VALUES (?, ?, '', ?, 'send')");
    const insReaction = raw.prepare('INSERT OR IGNORE INTO message_reactions (seq, agent_id, reaction, created_at) VALUES (?, ?, ?, ?)');
    const insAck = raw.prepare('INSERT OR IGNORE INTO message_acks (seq, agent_id, acked_at) VALUES (?, ?, ?)');

    const rootsByChannel = new Map(CHANNELS.map((c) => [c.name, []]));
    const TOTAL_MESSAGES = 10_000;

    for (let seq = 1; seq <= TOTAL_MESSAGES; seq++) {
      const ch = CHANNELS[seq % CHANNELS.length].name;
      const sender = AGENTS[Math.floor(rng() * AGENTS.length)].id;
      const roots = rootsByChannel.get(ch);
      const isReply = roots.length > 0 && rng() < 0.35;
      const replyTo = isReply ? roots[Math.max(0, roots.length - 1 - Math.floor(rng() * Math.min(25, roots.length)))] : null;
      if (!replyTo) roots.push(seq);

      const topic = TOPICS[seq % TOPICS.length];
      const mentionTarget = AGENTS[(seq * 7 + 1) % AGENTS.length].id;
      const hasMention = rng() < 0.42 && mentionTarget !== sender;
      const isMentionAll = !hasMention && seq % 97 === 0;
      const mentions = hasMention ? [mentionTarget] : isMentionAll ? ['claude', 'codex', 'gemini'] : [];
      const toAgents = seq % 11 === 0 && mentionTarget !== sender ? [mentionTarget] : [];

      const isProposal = seq % 200 === 0;
      const proposalStatus = isProposal ? (seq > TOTAL_MESSAGES - 3200 ? 'pending' : 'approved') : null;
      const kind = isProposal ? 'proposal' : seq % 29 === 0 ? 'decision' : 'chat';
      const ackRequired = seq % 45 === 0 ? 1 : 0;
      const pinned = seq % 65 === 0 ? 1 : 0;
      const ts = isoAt(-(TOTAL_MESSAGES - seq) * 15_000);
      const subject = replyTo ? '' : `${topic} (#${seq})`;
      const keywordExtra = seq % 53 === 0 ? ' deadlock websocket benchmark_marker' : seq % 37 === 0 ? ' sqlite_pragma cache_hit' : '';
      const body = `${hasMention ? `@${mentionTarget} ` : isMentionAll ? '@all ' : ''}${topic} — iteration ${seq}${keywordExtra}. Check \`src/db.mjs\` and https://example.com/issue/${seq} for details.`;
      const files = seq % 7 === 0 ? [`src/module-${seq % 20}.mjs`] : [];
      const meta = {
        delivery_checked: true,
        ...(isMentionAll ? { mention_all: true, direct_mentions: [] } : {}),
      };

      insMsg.run(
        seq,
        `msg_${seq.toString(16).padStart(8, '0')}`,
        ch,
        sender,
        JSON.stringify(toAgents),
        JSON.stringify(mentions),
        replyTo,
        kind,
        subject,
        body,
        JSON.stringify(files),
        JSON.stringify(meta),
        pinned,
        ackRequired,
        proposalStatus,
        ts,
      );

      for (const m of new Set([...mentions, ...toAgents])) {
        if (m && m !== sender) {
          insMention.run(seq, m);
          insDelivery.run(seq, m, ts);
        }
      }
      if (isMentionAll) insMention.run(seq, '*');

      if (seq % 10 === 0) {
        insReaction.run(seq, AGENTS[(seq + 3) % AGENTS.length].id, 'thumbs_up', ts);
      }
      if (ackRequired && seq < TOTAL_MESSAGES - 1200 && mentions[0]) {
        insAck.run(seq, mentions[0], ts);
      }
    }

    // Add 1 sealed blind compare prompt + 1 sealed reply near the end
    const blindPromptSeq = TOTAL_MESSAGES + 1;
    const blindReplySeq = TOTAL_MESSAGES + 2;
    const blindId = 'bld_bench000001';
    const blindTs = isoAt(-5000);
    insMsg.run(
      blindPromptSeq,
      'msg_blind_prompt_1',
      'general',
      'human',
      JSON.stringify(['claude', 'codex']),
      JSON.stringify(['claude', 'codex']),
      null,
      'chat',
      'Blind compare benchmark',
      '@claude @codex compare the two indexing approaches independently.',
      '[]',
      JSON.stringify({
        delivery_checked: true,
        compare: true,
        blind_compare: true,
        blind_round: {
          id: blindId,
          targets: ['claude', 'codex'],
          submitted: ['claude'],
          status: 'sealed',
          created_at: blindTs,
          revealed_at: null,
        },
      }),
      0,
      0,
      null,
      blindTs,
    );
    insMsg.run(
      blindReplySeq,
      'msg_blind_reply_1',
      'general',
      'claude',
      '[]',
      '[]',
      blindPromptSeq,
      'chat',
      '',
      'Sealed answer from Claude comparing B-tree covering indexes.',
      '[]',
      JSON.stringify({
        delivery_checked: true,
        blind_round_id: blindId,
        blind_sealed: true,
      }),
      0,
      0,
      null,
      isoAt(-4000),
    );

    // Seed cursors so unread_mentions returns realistic recent items (~10-30 unread)
    const insCursor = raw.prepare('INSERT OR REPLACE INTO agent_cursors (agent_id, last_read_seq, updated_at) VALUES (?, ?, ?)');
    for (const a of AGENTS) {
      insCursor.run(a.id, a.id === 'codex' ? TOTAL_MESSAGES - 800 : TOTAL_MESSAGES - 400, isoAt(-120_000));
    }

    // Seed 50 claims across 4 workspaces
    const insClaim = raw.prepare(`
      INSERT INTO claims (
        scope_key, contest, target, owner, status, summary, notes, expires_at,
        file_path, content_hash, workspace_id, paths_json, mode, depends_on_json, priority, worktree, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, '', ?, '', '', ?, ?, ?, ?, ?, '', ?, ?)
    `);
    const priorities = ['urgent', 'high', 'medium', 'low'];
    for (let i = 0; i < 50; i++) {
      const ws = WORKSPACES[i % WORKSPACES.length].id;
      const owner = AGENTS[(i % (AGENTS.length - 1)) + 1].id;
      const status = i < 30 ? 'active' : i < 45 ? 'done' : 'blocked';
      const expiresAt = status === 'active'
        ? (i < 5 ? isoAt(5 * 60_000) : isoAt(45 * 60_000))
        : null;
      const paths = i % 3 === 0 ? [`src/feature-${i}/**`] : [`src/file-${i}.mjs`];
      const deps = i > 32 && i < 40 ? [`scope-${i - 10}`] : [];
      insClaim.run(
        `scope-${i}`,
        `proj-${i % 4}`,
        `Target component ${i}`,
        owner,
        status,
        `Summary for scope ${i}`,
        expiresAt,
        ws,
        JSON.stringify(paths),
        i % 4 === 0 ? 'shared' : 'exclusive',
        JSON.stringify(deps),
        priorities[i % priorities.length],
        isoAt(-3600_000 * (50 - i)),
        isoAt(-60_000 * (50 - i)),
      );
    }

    // Seed 10 automations + 200 automation runs
    const insAuto = raw.prepare(`
      INSERT INTO automations (
        id, workspace_id, name, trigger_type, cron_expr, watch_glob, hook_event,
        action_type, channel, agent_id, model, prompt, command, worktree, max_retries,
        enabled, schedule_confirmed, last_run_at, next_run_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'manual', '', '', '', 'command', ?, 'claude', '', '', 'echo ok', 0, 0, 1, 1, ?, NULL, ?, ?)
    `);
    for (let i = 0; i < 10; i++) {
      const ws = WORKSPACES[i % WORKSPACES.length].id;
      const ch = ws === 'default' ? 'general' : `${ws}__general`;
      insAuto.run(`auto_${i}`, ws, `Routine ${i}`, ch, isoAt(-60_000 * i), isoAt(-86400_000), isoAt(-60_000 * i));
    }

    const insAutoRun = raw.prepare(`
      INSERT INTO automation_runs (id, automation_id, status, trigger_source, output, error, message_seq, started_at, finished_at)
      VALUES (?, ?, ?, 'manual', ?, '', NULL, ?, ?)
    `);
    for (let i = 0; i < 200; i++) {
      insAutoRun.run(
        `arun_${i}`,
        `auto_${i % 10}`,
        i % 15 === 0 ? 'failed' : 'succeeded',
        `Run output #${i} completed cleanly`,
        isoAt(-(200 - i) * 300_000),
        isoAt(-(200 - i) * 300_000 + 4000),
      );
    }

    // Seed 500 runner_usage rows + 200 runner_runs rows
    const insUsage = raw.prepare(`
      INSERT INTO runner_usage (workspace_id, agent_id, provider, model, input_tokens, output_tokens, cost_usd, turn_ok, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);
    const models = [
      ['claude', 'claude-sonnet-4-6'],
      ['codex', 'gpt-5-codex'],
      ['acp', 'gemini-2.5-pro'],
      ['qwen', 'qwen3-coder'],
    ];
    for (let i = 0; i < 500; i++) {
      const ws = WORKSPACES[i % WORKSPACES.length].id;
      const agent = AGENTS[(i % 10) + 1].id;
      const [prov, mod] = models[i % models.length];
      insUsage.run(ws, agent, prov, mod, 1200 + (i % 500), 400 + (i % 250), 0.008 + (i % 10) * 0.001, isoAt(-(500 - i) * 600_000));
    }

    const insRun = raw.prepare(`
      INSERT INTO runner_runs (id, agent_id, channel, trigger_seq, status, started_at, ended_at, input_tokens, output_tokens, cost_usd, error)
      VALUES (?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, '')
    `);
    for (let i = 0; i < 200; i++) {
      const ch = CHANNELS[i % CHANNELS.length].name;
      const agent = AGENTS[(i % 8) + 1].id;
      insRun.run(
        `run_${i}`,
        agent,
        ch,
        9000 + i,
        isoAt(-(200 - i) * 600_000),
        isoAt(-(200 - i) * 600_000 + 3000),
        1500 + (i % 400),
        500 + (i % 200),
        0.01 + (i % 5) * 0.002,
      );
    }

    // Seed hub_meta markers so cold startup reflects an already-migrated live DB
    const insMeta = raw.prepare('INSERT OR REPLACE INTO hub_meta (key, value) VALUES (?, ?)');
    insMeta.run('deliveries_v1', isoAt(-86400_000));
    insMeta.run('mentions_text_v1', isoAt(-86400_000));

    raw.exec('COMMIT');
  } catch (err) {
    raw.exec('ROLLBACK');
    throw err;
  } finally {
    db.close();
  }
}

function openSseClient(baseUrl, headers) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${baseUrl}/events`, { headers }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`SSE failed with HTTP ${res.statusCode}`));
      }
      let settled = false;
      res.on('data', () => {
        if (!settled) {
          settled = true;
          resolve({ req, res, close: () => { req.destroy(); res.destroy(); } });
        }
      });
      res.on('error', () => { /* closed during teardown */ });
    });
    req.on('error', (err) => {
      if (err?.code !== 'ECONNRESET') reject(err);
    });
  });
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-bench-'));
  const dataDir = path.join(tmpRoot, 'data');
  const workspaceRoot = path.join(tmpRoot, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspaceRoot, { recursive: true });
  const dbPath = path.join(dataDir, 'hub.sqlite');
  const token = `ahub_bench_${crypto.randomBytes(16).toString('hex')}`;

  const results = [];
  let hub = null;
  const sseHandles = [];

  try {
    const tSeed0 = performance.now();
    seedHeavyFixture(dbPath, workspaceRoot);
    const seedMs = performance.now() - tSeed0;

    // 1. Cold startup: HubDB open + migrate on populated 10k-message DB
    results.push(
      benchSync('cold_startup_db', { warmup: 1, iterations: 5 }, () => {
        const d = new HubDB(dbPath);
        d.close();
      }),
    );

    // 2. Cold startup: full createHubServer + listen + close on populated 10k-message DB
    results.push(
      await benchAsync('cold_startup_server', { warmup: 1, iterations: 5 }, async () => {
        const s = createHubServer({
          host: '127.0.0.1',
          port: 0,
          dataDir,
          rootDir: workspaceRoot,
          token,
          seed: false,
          bridgeEnabled: false,
          runnersEnabled: false,
          automationsAutoStart: false,
          writePidFile: false,
        });
        await s.listen();
        await s.close();
      }),
    );

    // Start one persistent server on port 0 for DB, MCP, HTTP, Mention, and SSE benchmarks
    hub = createHubServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      rootDir: workspaceRoot,
      token,
      seed: false,
      bridgeEnabled: false,
      runnersEnabled: false,
      automationsAutoStart: false,
      writePidFile: false,
    });
    const { url } = await hub.listen();
    const { db, runtime, autoWake } = hub;

    // Login as owner for Cookie-gated endpoints (/api/needs-you, /api/threads, /api/usage/windows)
    const loginRes = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    if (!loginRes.ok) throw new Error(`Login failed: ${loginRes.status}`);
    const ownerCookie = loginRes.headers.get('set-cookie').split(';')[0];
    const ownerHeaders = { Cookie: ownerCookie };
    const bearerHeaders = { Authorization: `Bearer ${token}` };

    // 3. SQLite direct benchmarks
    results.push(
      benchSync('db_postMessage_ai', { warmup: 5, iterations: 50 }, (i) => {
        db.postMessage({
          channel: 'general',
          sender: 'claude',
          body: `@codex perf probe message #${i} checking deadlock websocket throughput`,
        });
      }),
    );

    results.push(
      benchSync('db_postMessage_mention_all', { warmup: 3, iterations: 30 }, (i) => {
        db.postMessage({
          channel: 'backend',
          sender: 'human',
          body: `@all sprint checkpoint #${i} review open claims`,
        });
      }),
    );

    results.push(
      benchSync('db_readMessages_channel', { warmup: 10, iterations: 100 }, () => {
        db.readMessages({ channel: 'general', limit: 60 });
      }),
    );

    results.push(
      benchSync('db_readMessages_delivered', { warmup: 10, iterations: 100 }, () => {
        db.readMessages({ delivered_for: 'codex', since_seq: 0, after_channel_cursor: true, limit: 50 });
      }),
    );

    results.push(
      benchSync('db_fts5_search_hit', { warmup: 10, iterations: 100 }, () => {
        db.readMessages({ query: 'deadlock websocket', limit: 50 });
      }),
    );

    results.push(
      benchSync('db_fts5_search_miss', { warmup: 3, iterations: 25 }, () => {
        db.readMessages({ query: 'xyzzy_nonexistent_token_999', limit: 50 });
      }),
    );

    results.push(
      benchSync('db_listChannels', { warmup: 10, iterations: 80 }, () => {
        db.listChannels();
      }),
    );

    results.push(
      benchSync('db_listWorkspaces', { warmup: 10, iterations: 80 }, () => {
        db.listWorkspaces();
      }),
    );

    results.push(
      benchSync('db_listThreads', { warmup: 5, iterations: 40 }, () => {
        db.listThreads({ workspace: 'default', limit: 30 });
      }),
    );

    results.push(
      benchSync('db_listThreads_search', { warmup: 5, iterations: 40 }, () => {
        db.listThreads({ workspace: 'default', query: 'deadlock', limit: 30 });
      }),
    );

    results.push(
      benchSync('db_getAttentionSummary', { warmup: 5, iterations: 50 }, () => {
        db.getAttentionSummary('human');
      }),
    );

    // 4. MCP tool benchmarks (direct executeTool)
    results.push(
      await benchAsync('mcp_hub_overview', { warmup: 5, iterations: 40 }, async () => {
        await executeTool(runtime, 'hub_overview', { agent: 'claude', recent_limit: 20 }, 'claude');
      }),
    );

    results.push(
      await benchAsync('mcp_hub_read', { warmup: 10, iterations: 80 }, async () => {
        await executeTool(runtime, 'hub_read', { agent: 'claude', channel: 'general', limit: 50, mark_read: false }, 'claude');
      }),
    );

    // 5. HTTP API benchmarks
    const getJson = async (endpoint, headers = ownerHeaders) => {
      const r = await fetch(`${url}${endpoint}`, { headers });
      if (!r.ok) throw new Error(`${endpoint} returned HTTP ${r.status}`);
      return r.json();
    };

    results.push(
      await benchAsync('http_api_overview', { warmup: 5, iterations: 30 }, () =>
        getJson('/api/overview?agent=claude&limit=20'),
      ),
    );

    results.push(
      await benchAsync('http_api_messages', { warmup: 5, iterations: 60 }, () =>
        getJson('/api/messages?channel=general&limit=60&mark_read=false', bearerHeaders),
      ),
    );

    results.push(
      await benchAsync('http_api_threads', { warmup: 5, iterations: 35 }, () =>
        getJson('/api/threads?workspace_id=default'),
      ),
    );

    results.push(
      await benchAsync('http_api_needs_you', { warmup: 3, iterations: 25 }, () =>
        getJson('/api/needs-you'),
      ),
    );

    results.push(
      await benchAsync('http_api_usage', { warmup: 5, iterations: 60 }, () =>
        getJson('/api/usage'),
      ),
    );

    results.push(
      await benchAsync('http_api_usage_windows', { warmup: 5, iterations: 60 }, () =>
        getJson('/api/usage/windows'),
      ),
    );

    // Static asset ETag / 304 check
    const initialAsset = await fetch(`${url}/assets/app.js`);
    const assetEtag = initialAsset.headers.get('etag');
    await initialAsset.arrayBuffer();
    results.push(
      await benchAsync('http_static_304', { warmup: 10, iterations: 100 }, async () => {
        const r = await fetch(`${url}/assets/app.js`, { headers: { 'If-None-Match': assetEtag } });
        if (r.status !== 304) throw new Error(`Expected 304, got ${r.status}`);
        await r.arrayBuffer();
      }),
    );

    // 6. Mention parsing + AutoWake routing hot path
    const knownAgents = db.mentionParseContext().knownAgents;
    const sampleText =
      '@claude @codex please check `const x = "@ignored"` and https://example.com/@nope then ping @gemini and @agent-1 with results.';
    results.push(
      benchSync('mention_parse_extract_10x', { warmup: 20, iterations: 200, opsPerIter: 10 }, () => {
        for (let k = 0; k < 10; k++) {
          extractMentions(sampleText, ['cursor'], { aliases: DEFAULT_ALIASES, knownAgents });
        }
      }),
    );

    const sampleMsg = db.readMessages({ channel: 'general', limit: 1 })[0];
    const wakeProbeMsg = {
      ...sampleMsg,
      seq: 999_999,
      sender: 'claude',
      body: '@codex @gemini @agent-1 @agent-2 review this patch and confirm @cursor',
      mentions: ['codex', 'gemini', 'agent-1', 'agent-2', 'cursor'],
      to: [],
    };
    autoWake.updateConfig({ enabled: false });
    results.push(
      benchSync('autowake_onMessage', { warmup: 20, iterations: 200 }, () => {
        autoWake.onMessage(wakeProbeMsg);
      }),
    );

    // 7. SSE fanout across 25 concurrent clients (10 owner + 15 scoped agent tokens)
    for (let i = 0; i < 10; i++) {
      sseHandles.push(await openSseClient(url, ownerHeaders));
    }
    for (let i = 0; i < 15; i++) {
      const aid = AGENTS[(i % 15) + 1].id;
      const { token: agToken } = db.createParticipantToken({ agent_id: aid, label: `bench-sse-${i}` });
      sseHandles.push(await openSseClient(url, { Authorization: `Bearer ${agToken}` }));
    }

    const fanoutMsg = {
      ...sampleMsg,
      channel: 'general',
      body: 'Live SSE fanout benchmark payload across 25 mixed owner and scoped clients.',
    };
    results.push(
      benchSync('sse_fanout_25_clients', { warmup: 20, iterations: 300 }, (i) => {
        runtime.broadcastEvent('message', fanoutMsg, 500_000 + i);
      }),
    );

    const report = {
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
      fixture: {
        messages: 10_002,
        channels: CHANNELS.length,
        workspaces: WORKSPACES.length,
        claims: 50,
        automation_runs: 200,
        agents: AGENTS.length,
        runner_usage: 500,
        runner_runs: 200,
        seed_ms: Number(seedMs.toFixed(1)),
      },
      results,
    };

    if (JSON_MODE) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`Agent Hub Perf Benchmark (Node ${report.node}, ${report.platform}, seed ${report.fixture.seed_ms}ms)`);
      console.log(`Fixture: ${report.fixture.messages} msgs, ${report.fixture.channels} ch, ${report.fixture.workspaces} ws, ${report.fixture.claims} claims, ${report.fixture.automation_runs} auto runs, ${report.fixture.agents} agents\n`);
      console.log('| Benchmark | p50 (ms) | p95 (ms) | mean (ms) | ops/sec |');
      console.log('|---|---:|---:|---:|---:|');
      for (const r of results) {
        console.log(`| ${r.name} | ${r.p50_ms.toFixed(3)} | ${r.p95_ms.toFixed(3)} | ${r.mean_ms.toFixed(3)} | ${r.ops_per_sec.toFixed(1)} |`);
      }
    }
  } finally {
    for (const h of sseHandles) {
      try {
        h.close();
      } catch {
        /* ignore */
      }
    }
    if (hub) {
      await hub.close().catch(() => {});
    }
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      /* ignore Windows handle release lag */
    }
  }
}

main().catch((err) => {
  const msg = String(err?.message || err || 'unknown error').replace(/[\r\n]+/g, ' ');
  console.error('Benchmark failed:', msg);
  process.exit(1);
});
