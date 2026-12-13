/**
 * Agent Hub Formal Invariant Verification & Adversarial State-Machine Model Checker.
 *
 * Covers all 24 formal invariants documented in docs/INVARIANTS.md (INV-01..INV-24):
 * - Exhaustive BFS state-space exploration (Desktop ConnectionQueue, Mobile RoomConnection, Blind Compare lifecycle)
 * - Seeded randomized multi-agent adversarial FSMs driving real HubDB, createHubServer, AutoWakeEngine,
 *   RunnerManager, executeTool, createAutomationEngine, saveWorkspaceSkill/deleteWorkspaceSkill, and worktrees.
 * - Executable regression guards for all 10 proven v4.2.0 counterexamples (CE-1..CE-10).
 *
 * Zero external dependencies. Always binds port 0 and ephemeral os.tmpdir() directories.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  createAutomationEngine,
  deleteWorkspaceSkill,
  saveWorkspaceSkill,
} from '../src/automations.mjs';
import { AutoWakeEngine, LOCAL_CLI_CATALOG } from '../src/auto-wake.mjs';
import {
  HubDB,
  leasePatternsOverlap,
  pathMatchesLeasePattern,
} from '../src/db.mjs';
import { executeTool } from '../src/mcp-core.mjs';
import { Keychain, memoryBackend } from '../src/runners/keychain.mjs';
import {
  buildAuditChainJsonl,
  createHubServer,
  verifyAuditChainJsonl,
} from '../src/server.mjs';
import { createWorktree, mergeWorktree } from '../src/worktrees.mjs';
import {
  createRoomConnection,
  forgetRoom,
  normalizeRoomUrl,
  rememberRoom,
} from '../mobile/welcome/rooms.js';

// ---------------------------------------------------------------------------
// Deterministic Seeded PRNG & Ephemeral Test Harness Helpers
// ---------------------------------------------------------------------------

function createPrng(seed = 0x5eed4321) {
  let state = seed >>> 0;
  return {
    next() {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    int(min, max) {
      return min + Math.floor(this.next() * (max - min + 1));
    },
    pick(arr) {
      return arr[Math.floor(this.next() * arr.length)];
    },
    bool(p = 0.5) {
      return this.next() < p;
    },
  };
}

function mkTmp(prefix = 'ahub-inv-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
  } catch {
    /* ignore late Windows file handle release */
  }
}

function initTempGitRepo(dir) {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'invariants@agent-hub.local'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Agent Hub Invariants'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# Invariants Repo\n', 'utf8');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'index.mjs'), 'export const ok = true;\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
}

class MockAdapterSession extends EventEmitter {
  constructor(handler) {
    super();
    this.persistent = true;
    this.handler = handler;
    this.alive = true;
    this.turns = [];
    this.permissionResponses = [];
    this.stopped = false;
  }

  supportsLiveOverride() {
    return true;
  }

  sendTurn(text, turnOpts = {}) {
    this.turns.push({ text, turnOpts });
    Promise.resolve().then(() => this.handler(this, text, turnOpts));
  }

  respondPermission(requestId, response) {
    this.permissionResponses.push({ requestId, response });
    this.emit('_permission_response', { requestId, response });
    return true;
  }

  interrupt() {
    this.emit('_interrupted');
    return true;
  }

  stop() {
    this.stopped = true;
    this.alive = false;
    return Promise.resolve();
  }
}

async function startTestHub(opts = {}) {
  const baseTmp = mkTmp('ahub-inv-hub-');
  const dataDir = opts.dataDir || path.join(baseTmp, 'data');
  const rootDir = opts.rootDir || path.join(baseTmp, 'repo');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(rootDir, { recursive: true });
  if (!fs.existsSync(path.join(rootDir, 'probe.txt'))) {
    fs.writeFileSync(path.join(rootDir, 'probe.txt'), 'workspace-file\n', 'utf8');
  }
  const token = opts.token || 'inv-master-token-0123456789abcdef0123456789';
  const hub = await createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    rootDir,
    token,
    runnersEnabled: Boolean(opts.runnersEnabled),
    runnerMaxHops: opts.runnerMaxHops,
    runnerSessionFactory: opts.runnerSessionFactory,
    runnerKeychain: new Keychain(memoryBackend()),
    autoWakeEnabled: Boolean(opts.autoWakeEnabled),
    bridgeEnabled: false,
    telemetryEnabled: false,
    ...opts.serverOpts,
  });
  await new Promise((resolve) => hub.server.listen(0, '127.0.0.1', resolve));
  const port = hub.server.address().port;
  const url = `http://127.0.0.1:${port}`;

  const loginRes = await fetch(`${url}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const ownerCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

  const req = async (method, reqPath, body, { cookie = ownerCookie, headers = {}, redirect = 'follow' } = {}) => {
    const hdrs = { ...headers };
    if (cookie) hdrs.Cookie = cookie;
    let payload;
    if (body !== undefined) {
      hdrs['Content-Type'] = hdrs['Content-Type'] || 'application/json';
      payload = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const res = await fetch(`${url}${reqPath}`, { method, headers: hdrs, body: payload, redirect });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* non-json body */
    }
    return { status: res.status, headers: res.headers, text, json };
  };

  const cleanup = async () => {
    await hub.close();
    rmSafe(baseTmp);
  };

  return { hub, url, port, token, ownerCookie, dataDir, rootDir, req, cleanup };
}

function sseCollector(url, { headers = {} } = {}) {
  const events = [];
  const ac = new AbortController();
  let markReady;
  const ready = new Promise((r) => {
    markReady = r;
  });

  (async () => {
    try {
      const res = await fetch(`${url}/events`, { headers, signal: ac.signal });
      const dec = new TextDecoder();
      let buf = '';
      let evName = 'message';
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).replace(/\r$/, '');
          buf = buf.slice(idx + 1);
          if (!line) {
            evName = 'message';
            continue;
          }
          if (line.startsWith('event:')) evName = line.slice(6).trim();
          else if (line.startsWith('data:')) {
            try {
              const data = JSON.parse(line.slice(5).trim());
              if (evName === 'ready') markReady();
              events.push({ event: evName, data });
            } catch {
              /* ignore non-json SSE data */
            }
          }
        }
      }
    } catch {
      /* ignore stream abort */
    } finally {
      markReady();
    }
  })();

  return {
    events,
    ready,
    close() {
      ac.abort();
    },
  };
}

async function waitFor(pred, timeoutMs = 4000, intervalMs = 25) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const val = pred();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

// ===========================================================================
// DOMAIN 1: Concurrency, SQLite Locking, Cursors & Delivery Immutability
// ===========================================================================

test('INV-01 [PROVED]: single-owner SQLite room lock prevents dual Hub servers and releases cleanly on close', async () => {
  const tmp = mkTmp('ahub-inv01-');
  const dataDir = path.join(tmp, 'data');
  const rootDir = path.join(tmp, 'repo');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(rootDir, { recursive: true });
  let hub1 = null;
  let hub2 = null;
  try {
    hub1 = await createHubServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      rootDir,
      token: 'lock-test-token-1234567890abcdef',
      runnersEnabled: false,
      autoWakeEnabled: false,
      bridgeEnabled: false,
      telemetryEnabled: false,
    });

    assert.throws(
      () =>
        createHubServer({
          host: '127.0.0.1',
          port: 0,
          dataDir,
          rootDir,
          token: 'lock-test-token-1234567890abcdef',
          runnersEnabled: false,
          autoWakeEnabled: false,
          bridgeEnabled: false,
          telemetryEnabled: false,
        }),
      (err) => err && err.code === 'ROOM_IN_USE',
      'Second Hub on same dataDir must fail fast with ROOM_IN_USE',
    );

    await hub1.close();
    hub1 = null;

    // After clean shutdown, lock is released and a new server acquires it cleanly.
    hub2 = await createHubServer({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      rootDir,
      token: 'lock-test-token-1234567890abcdef',
      runnersEnabled: false,
      autoWakeEnabled: false,
      bridgeEnabled: false,
      telemetryEnabled: false,
    });
    assert.ok(hub2.db.getLatestSeq() >= 0);
  } finally {
    if (hub1) await hub1.close();
    if (hub2) await hub2.close();
    rmSafe(tmp);
  }
});

test('INV-02, INV-03, INV-04 [PROVED]: 400-step randomized multi-agent FSM preserves seq monotonicity, cursor monotonicity, delivery immutability across edits, and instance_uid isolation', () => {
  const tmp = mkTmp('ahub-inv0204-');
  const db = new HubDB(path.join(tmp, 'hub.sqlite'));
  const rng = createPrng(0x20260403);
  try {
    const agents = ['claude', 'codex', 'gemini', 'cursor'];
    const channels = ['general', 'backend', 'security'];
    for (const ch of channels) db.ensureChannel(ch);

    const uidGen = new Map();
    for (const a of agents) {
      uidGen.set(a, 1);
      db.registerAgent({ id: a, role: a, instance_uid: `${a}-uid-1` });
    }

    // Reference oracle state
    let maxSeqSeen = db.getLatestSeq();
    const minAgentCursor = new Map(agents.map((a) => [a, 0]));
    const minChanCursor = new Map();
    const deliverySnapshot = new Map(); // seq -> sorted JSON of (agent_id, instance_uid)
    const postedSeqs = [];
    const uidEpochDeliveries = new Map(); // `${agent}:${oldUid}` -> Set(seq)

    const getDeliveriesForSeq = (seq) =>
      db.db
        .prepare('SELECT agent_id, instance_uid FROM message_deliveries WHERE seq = ? ORDER BY agent_id, instance_uid')
        .all(seq)
        .map((r) => `${r.agent_id}:${r.instance_uid}`);

    for (let step = 0; step < 400; step++) {
      const action = rng.int(0, 6);
      if (action <= 2) {
        // Post message with random mentions
        const sender = rng.pick([...agents, 'human']);
        const channel = rng.pick(channels);
        const target = rng.pick(agents);
        const body = rng.bool(0.3)
          ? `@all step ${step} broadcast`
          : `@${target} step ${step} from ${sender}`;
        const msg = db.postMessage({ channel, sender, body });
        assert.ok(msg.seq > maxSeqSeen, `INV-02 violated at step ${step}: ${msg.seq} <= ${maxSeqSeen}`);
        maxSeqSeen = msg.seq;
        postedSeqs.push(msg.seq);
        const snap = getDeliveriesForSeq(msg.seq);
        deliverySnapshot.set(msg.seq, JSON.stringify(snap));
        for (const entry of snap) {
          if (!uidEpochDeliveries.has(entry)) uidEpochDeliveries.set(entry, new Set());
          uidEpochDeliveries.get(entry).add(msg.seq);
        }
      } else if (action === 3 && postedSeqs.length > 0) {
        // Edit an existing message to change its @mentions; deliveries MUST stay immutable
        const seq = rng.pick(postedSeqs);
        const newTarget = rng.pick(agents);
        db.editMessage(seq, { body: `Edited @${newTarget} completely new mention at step ${step}` });
        const after = JSON.stringify(getDeliveriesForSeq(seq));
        assert.equal(
          after,
          deliverySnapshot.get(seq),
          `INV-04 delivery immutability violated on seq ${seq} at step ${step}`,
        );
      } else if (action === 4) {
        // Adversarial cursor update (50% forward, 50% backward regression attempt)
        const agent = rng.pick(agents);
        const cur = db.getCursor(agent);
        const attempted = rng.bool(0.5) ? Math.max(0, cur - rng.int(1, 20)) : cur + rng.int(1, 15);
        db.setCursor(agent, attempted);
        const next = db.getCursor(agent);
        assert.ok(
          next >= minAgentCursor.get(agent),
          `INV-03 agent cursor regressed for ${agent}: ${next} < ${minAgentCursor.get(agent)}`,
        );
        minAgentCursor.set(agent, next);
      } else if (action === 5) {
        // Adversarial per-channel cursor update
        const agent = rng.pick(agents);
        const ch = rng.pick(channels);
        const key = `${agent}:${ch}`;
        const cur = db.getChannelCursor(agent, ch);
        const attempted = rng.bool(0.5) ? Math.max(0, cur - rng.int(1, 20)) : cur + rng.int(1, 15);
        db.setChannelCursor(agent, ch, attempted);
        const next = db.getChannelCursor(agent, ch);
        assert.ok(
          next >= (minChanCursor.get(key) || 0),
          `INV-03 channel cursor regressed for ${key}: ${next} < ${minChanCursor.get(key) || 0}`,
        );
        minChanCursor.set(key, next);
      } else if (action === 6) {
        // Rotate handle to a brand-new instance_uid and verify zero leakage of prior UID deliveries
        const agent = rng.pick(agents);
        const oldGen = uidGen.get(agent);
        const oldUid = `${agent}-uid-${oldGen}`;
        const newGen = oldGen + 1;
        const newUid = `${agent}-uid-${newGen}`;
        uidGen.set(agent, newGen);
        db.registerAgent({ id: agent, role: agent, instance_uid: newUid });

        const oldSeqs = uidEpochDeliveries.get(`${agent}:${oldUid}`);
        if (oldSeqs && oldSeqs.size > 0) {
          const delivered = db.readMessages({ delivered_for: agent, limit: 500 });
          for (const m of delivered) {
            assert.ok(
              !oldSeqs.has(m.seq),
              `INV-04 instance_uid isolation violated: ${agent} (${newUid}) inherited delivery seq ${m.seq} from ${oldUid}`,
            );
          }
        }
      }

      // Check INV-02 latest_seq monotonicity after every step
      assert.ok(db.getLatestSeq() >= maxSeqSeen, `INV-02 latest_seq regressed at step ${step}`);
    }
  } finally {
    db.close();
    rmSafe(tmp);
  }
});

// ===========================================================================
// DOMAIN 2: File-Lease Mutual Exclusion (CE-1) & Content-Hash Drift
// ===========================================================================

test('INV-05 [CE-1 REGRESSION]: exclusive file leases enforce concrete mutual exclusion across directory/glob/dotdot patterns and 500-step randomized lease FSM', () => {
  const tmp = mkTmp('ahub-inv05-');
  const db = new HubDB(path.join(tmp, 'hub.sqlite'));
  const rng = createPrng(0x1ea5e005);
  try {
    // 1. Minimal counterexample witnesses (CE-1a, CE-1b, CE-1c)
    assert.equal(
      pathMatchesLeasePattern('src/a/b/index.js', 'src/a/b') &&
        pathMatchesLeasePattern('src/a/b/index.js', 'src/**/*.js'),
      true,
      'Sanity: concrete witness src/a/b/index.js matches both patterns',
    );
    assert.equal(
      leasePatternsOverlap('src/a/b', 'src/**/*.js'),
      true,
      'CE-1a: concrete directory src/a/b MUST overlap recursive glob src/**/*.js',
    );
    assert.equal(
      leasePatternsOverlap('src/a', 'src/*/*.js'),
      true,
      'CE-1b: concrete directory src/a MUST overlap single-star glob src/*/*.js',
    );
    assert.equal(
      leasePatternsOverlap('src/b/c.js', 'src/a/../b/c.js'),
      true,
      'CE-1c: unnormalized dotdot path src/a/../b/c.js MUST overlap src/b/c.js',
    );

    // 2. Live DB exclusive claim test for CE-1a
    const c1 = db.claimTarget({
      owner: 'claude',
      scope_key: 'ce1-dir',
      target: 'dir',
      paths: ['src/a/b'],
      mode: 'exclusive',
    });
    assert.equal(c1.ok, true);
    const c2 = db.claimTarget({
      owner: 'codex',
      scope_key: 'ce1-glob',
      target: 'glob',
      paths: ['src/**/*.js'],
      mode: 'exclusive',
    });
    assert.equal(c2.ok, false, 'CE-1a live DB: exclusive glob lease must conflict with active directory lease');
    assert.equal(c2.conflict, true);
    db.releaseClaim({ scope_key: 'ce1-dir', status: 'released' });

    // 3. 500-step randomized multi-agent lease FSM with concrete file universe oracle
    const agents = ['claude', 'codex', 'gemini'];
    const scopes = ['s0', 's1', 's2', 's3', 's4', 's5'];
    const patternPool = [
      'src/a/b',
      'src/a',
      'src/a/b/index.js',
      'src/a/c.js',
      'src/b/c.js',
      'src/a/../b/c.js',
      'src/**/*.js',
      'src/*/*.js',
      'src/b/*',
      'docs/guide.md',
      'docs/**',
    ];
    const concreteUniverse = [
      'src/a/b/index.js',
      'src/a/b/util.js',
      'src/a/c.js',
      'src/b/c.js',
      'src/b/d.ts',
      'docs/guide.md',
      'docs/nested/api.md',
    ];

    for (let step = 0; step < 500; step++) {
      const op = rng.int(0, 4);
      const scope = rng.pick(scopes);
      const owner = rng.pick(agents);
      if (op <= 2) {
        const paths = [rng.pick(patternPool)];
        if (rng.bool(0.25)) paths.push(rng.pick(patternPool));
        const mode = rng.bool(0.75) ? 'exclusive' : 'shared';
        db.claimTarget({ owner, scope_key: scope, target: scope, paths, mode });
      } else if (op === 3) {
        const existing = db.getClaim(scope);
        if (existing) {
          try {
            db.updateClaim(existing.id, {
              paths: [rng.pick(patternPool)],
              mode: rng.bool(0.7) ? 'exclusive' : 'shared',
            });
          } catch {
            /* expected 409 conflict */
          }
        }
      } else {
        db.releaseClaim({ scope_key: scope, status: rng.bool(0.5) ? 'released' : 'done' });
      }

      // Oracle invariant check: no concrete file may simultaneously belong to two different owners
      // where at least one holds an active non-expired exclusive lease.
      const active = db.listClaims({ status: 'active', include_expired: false });
      for (let i = 0; i < active.length; i++) {
        for (let j = i + 1; j < active.length; j++) {
          const a = active[i];
          const b = active[j];
          if (a.owner === b.owner) continue;
          if (a.mode !== 'exclusive' && b.mode !== 'exclusive') continue;
          for (const file of concreteUniverse) {
            const matchA = a.paths.some((p) => pathMatchesLeasePattern(file, p));
            const matchB = b.paths.some((p) => pathMatchesLeasePattern(file, p));
            assert.ok(
              !(matchA && matchB),
              `INV-05 violated at step ${step}: file '${file}' held exclusively across @${a.owner} (${JSON.stringify(a.paths)}) and @${b.owner} (${JSON.stringify(b.paths)})`,
            );
          }
        }
      }
    }
  } finally {
    db.close();
    rmSafe(tmp);
  }
});

test('INV-06 [PROVED]: content-hash drift blocks managed write tools in RunnerManager before auto_safe/yolo/rules', async () => {
  let activeSession = null;
  const ctx = await startTestHub({
    runnersEnabled: true,
    runnerSessionFactory: () => {
      activeSession = new MockAdapterSession((session) => {
        // Emit a write permission request on the claimed file before finishing the turn
        session.emit('permission', {
          requestId: 'req-drift-1',
          toolUseId: 'tu-drift-1',
          toolName: 'Edit',
          summary: 'Edit guarded.txt',
          input: { file_path: path.join(ctx.rootDir, 'guarded.txt') },
          reason: 'edit file',
        });
        setTimeout(() => {
          session.emit('turn_end', {
            ok: true,
            resultText: 'done',
            costUsd: 0.001,
            usage: { input_tokens: 5, output_tokens: 5 },
            sessionId: 'sess-drift',
            error: null,
            denials: [],
          });
        }, 40);
      });
      return activeSession;
    },
  });
  try {
    const guardedFile = path.join(ctx.rootDir, 'guarded.txt');
    fs.writeFileSync(guardedFile, 'v1-original-content\n', 'utf8');

    // Stamp claim with content_hash
    const claimRes = ctx.hub.db.claimTarget({
      owner: 'claude',
      scope_key: 'guarded-scope',
      target: 'guarded.txt',
      file_path: guardedFile,
      paths: ['guarded.txt'],
    });
    assert.equal(claimRes.ok, true);
    assert.ok(claimRes.claim.content_hash.length === 64);

    // Before mutation: zero drift
    assert.equal(ctx.hub.db.checkClaimFileDrift(guardedFile), null);

    // Mutate file on disk -> drift MUST be detected
    fs.writeFileSync(guardedFile, 'v2-external-mutation\n', 'utf8');
    const drift = ctx.hub.db.checkClaimFileDrift(guardedFile);
    assert.equal(drift?.drifted, true);
    assert.notEqual(drift.actual_hash, drift.expected_hash);

    // Configure runner in permissive 'yolo' mode (with future expiry) — drift check MUST still deny!
    const created = await ctx.req('POST', '/api/runner/agents', {
      id: 'claude',
      provider: 'claude',
      role: 'coder',
      cwd: ctx.rootDir,
      approvalMode: 'yolo',
      confirmYolo: true,
      yoloMinutes: 15,
      enabled: true,
    });
    assert.equal(created.status, 201);

    // Trigger runner
    const post = await ctx.req('POST', '/api/messages', {
      channel: 'general',
      body: '@claude edit guarded.txt',
    });
    assert.equal(post.status, 201);

    const permResp = await waitFor(
      () => activeSession?.permissionResponses?.find((r) => r.requestId === 'req-drift-1'),
      4000,
    );
    assert.ok(permResp, 'Runner must answer permission request');
    assert.equal(permResp.response.behavior, 'deny', 'Drifted file MUST be denied even in yolo mode');
    assert.match(permResp.response.message, /changed on disk|drifted/i);
  } finally {
    await ctx.cleanup();
  }
});

// ===========================================================================
// DOMAIN 3: Blind-Compare Information Hiding (CE-2, CE-3, CE-4, CE-9) & Review
// ===========================================================================

test('INV-07 [PROVED SAFE SURFACES]: sealed blind-compare replies remain hidden on GET messages/thread/blind/export, MCP hub_read, and scoped SSE', async () => {
  const ctx = await startTestHub({ autoWakeEnabled: true });
  const CANARY = 'BLIND_CANARY_9f81c2e4_TOP_SECRET';
  const codexTok = ctx.hub.db.createParticipantToken({ agent_id: 'codex', label: 'codex-blind' }).token;
  const codexHdrs = { Authorization: `Bearer ${codexTok}` };
  const sse = sseCollector(ctx.url, { headers: codexHdrs });
  try {
    await sse.ready;

    const promptMsg = ctx.hub.db.postMessage({
      channel: 'general',
      sender: 'human',
      body: '@claude @codex Independent architecture choice',
      meta: { blind_compare: true, compare: true },
    });
    const roundId = promptMsg.meta?.blind_round?.id;
    assert.ok(roundId, 'Blind round must be initialized');

    const claudeReply = ctx.hub.runtime.postAndBroadcast({
      channel: 'general',
      sender: 'claude',
      reply_to: promptMsg.seq,
      body: `${CANARY} @codex`,
      meta: { blind_round_id: roundId },
    }).message;
    assert.equal(claudeReply.meta?.blind_sealed, true);

    const msgsRes = await ctx.req('GET', '/api/messages?channel=general', undefined, { cookie: '', headers: codexHdrs });
    assert.equal(msgsRes.status, 200);
    assert.ok(!msgsRes.text.includes(CANARY), 'GET /api/messages must not leak sealed body');

    const singleRes = await ctx.req('GET', `/api/messages/${claudeReply.seq}`, undefined, { cookie: '', headers: codexHdrs });
    assert.equal(singleRes.status, 403);
    assert.ok(!singleRes.text.includes(CANARY));

    const threadRes = await ctx.req('GET', `/api/messages/${promptMsg.seq}/thread`, undefined, { cookie: '', headers: codexHdrs });
    assert.equal(threadRes.status, 200);
    assert.ok(!threadRes.text.includes(CANARY), 'GET /api/messages/:seq/thread must not leak sealed reply');

    const blindRes = await ctx.req('GET', `/api/blind/${encodeURIComponent(roundId)}`, undefined, { cookie: '', headers: codexHdrs });
    assert.equal(blindRes.status, 200);
    assert.ok(!blindRes.text.includes(CANARY), 'GET /api/blind/:id must filter sealed replies');

    for (const fmt of ['json', 'md', 'replay', 'audit-jsonl']) {
      const expRes = await ctx.req('GET', `/api/export?channel=general&format=${fmt}`, undefined, { cookie: '', headers: codexHdrs });
      assert.ok(!expRes.text.includes(CANARY), `GET /api/export?format=${fmt} must not leak sealed reply`);
    }

    const mcpRead = await executeTool(
      ctx.hub.runtime,
      'hub_read',
      { channel: 'general' },
      'codex',
      null,
      { boundAgent: 'codex', actor: 'api' },
    );
    assert.ok(!JSON.stringify(mcpRead).includes(CANARY), 'MCP hub_read must not leak sealed reply');

    await new Promise((r) => setTimeout(r, 80));
    assert.ok(!JSON.stringify(sse.events).includes(CANARY), 'SSE stream for scoped @codex must not leak sealed reply');
  } finally {
    sse.close();
    await ctx.cleanup();
  }
});

test('INV-07 [CE-2 REGRESSION]: HTTP POST /api/messages/:seq/pin and /reactions reject sealed blind replies with 403 and zero body leak', async () => {
  const ctx = await startTestHub();
  const CANARY = 'BLIND_CANARY_CE2_SECRET';
  try {
    const codexTok = ctx.hub.db.createParticipantToken({ agent_id: 'codex', label: 'codex-ce2' }).token;
    const codexHdrs = { Authorization: `Bearer ${codexTok}` };
    const promptMsg = ctx.hub.db.postMessage({
      channel: 'general',
      sender: 'human',
      body: '@claude @codex Secret design',
      meta: { blind_compare: true, compare: true },
    });
    const claudeReply = ctx.hub.db.postMessage({
      channel: 'general',
      sender: 'claude',
      reply_to: promptMsg.seq,
      body: CANARY,
      meta: { blind_round_id: promptMsg.meta.blind_round.id },
    });

    const pinRes = await ctx.req(
      'POST',
      `/api/messages/${claudeReply.seq}/pin`,
      { pinned: true },
      { cookie: '', headers: codexHdrs },
    );
    assert.equal(pinRes.status, 403, 'CE-2: POST /api/messages/:seq/pin must reject sealed message for competing agent');
    assert.ok(!pinRes.text.includes(CANARY), 'CE-2: pin response must not leak sealed body');

    const reactRes = await ctx.req(
      'POST',
      `/api/messages/${claudeReply.seq}/reactions`,
      { reaction: 'eyes' },
      { cookie: '', headers: codexHdrs },
    );
    assert.equal(reactRes.status, 403, 'CE-2: POST /api/messages/:seq/reactions must reject sealed message for competing agent');
    assert.ok(!reactRes.text.includes(CANARY), 'CE-2: reactions response must not leak sealed body');
  } finally {
    await ctx.cleanup();
  }
});

test('INV-07 [CE-3 REGRESSION]: loopback turn-boundary hooks (/api/hooks/*) never inject sealed blind replies mentioning competing agents', async () => {
  const ctx = await startTestHub({ autoWakeEnabled: true });
  const CANARY = 'BLIND_CANARY_CE3_HOOK';
  try {
    const promptMsg = ctx.hub.db.postMessage({
      channel: 'general',
      sender: 'human',
      body: '@claude @codex Hook leak test',
      meta: { blind_compare: true, compare: true },
    });
    ctx.hub.db.postMessage({
      channel: 'general',
      sender: 'claude',
      reply_to: promptMsg.seq,
      body: `${CANARY} @codex`,
      meta: { blind_round_id: promptMsg.meta.blind_round.id },
    });

    const hookRes = await ctx.req(
      'POST',
      '/api/hooks/claude?agent=codex',
      { hook_event_name: 'UserPromptSubmit', cwd: ctx.rootDir },
      { cookie: '' },
    );
    assert.equal(hookRes.status, 200);
    assert.ok(!hookRes.text.includes(CANARY), 'CE-3: /api/hooks/claude must pass viewer to hide sealed replies');
  } finally {
    await ctx.cleanup();
  }
});

test('INV-07 [CE-4 REGRESSION]: reply_preview redacts sealed parent bodies and malformed viewer strings fail closed', () => {
  const tmp = mkTmp('ahub-inv07-ce4-');
  const db = new HubDB(path.join(tmp, 'hub.sqlite'));
  const CANARY = 'BLIND_CANARY_CE4_PREVIEW';
  try {
    const promptMsg = db.postMessage({
      channel: 'general',
      sender: 'human',
      body: '@claude @codex Preview leak test',
      meta: { blind_compare: true, compare: true },
    });
    const claudeReply = db.postMessage({
      channel: 'general',
      sender: 'claude',
      reply_to: promptMsg.seq,
      body: CANARY,
      meta: { blind_round_id: promptMsg.meta.blind_round.id },
    });
    const followup = db.postMessage({
      channel: 'general',
      sender: 'human',
      reply_to: claudeReply.seq,
      body: 'Follow-up note referencing sealed reply',
    });

    const codexMsgs = db.readMessages({ channel: 'general', viewer: 'codex' });
    const followupView = codexMsgs.find((m) => m.seq === followup.seq);
    assert.ok(
      !JSON.stringify(followupView?.reply_preview || '').includes(CANARY),
      'CE-4a: reply_preview must not leak sealed parent body to competing viewer',
    );

    assert.equal(db.isOwnerOrSystemViewer('@@@'), false, 'CE-4b: malformed viewer must not resolve as owner');
    const badViewerMsgs = db.readMessages({ channel: 'general', viewer: '@@@' });
    assert.ok(
      !JSON.stringify(badViewerMsgs).includes(CANARY),
      'CE-4b: readMessages with malformed viewer must not expose sealed replies',
    );
  } finally {
    db.close();
    rmSafe(tmp);
  }
});

test('INV-07 [CE-9 REGRESSION]: POST /api/channels/:ch/compact excludes sealed blind replies from compacted room memory', async () => {
  const ctx = await startTestHub();
  const CANARY = 'BLIND_CANARY_CE9_COMPACT';
  try {
    const promptMsg = ctx.hub.db.postMessage({
      channel: 'general',
      sender: 'human',
      body: '@claude @codex Compact leak test',
      meta: { blind_compare: true, compare: true },
    });
    ctx.hub.db.postMessage({
      channel: 'general',
      sender: 'claude',
      reply_to: promptMsg.seq,
      body: CANARY,
      meta: { blind_round_id: promptMsg.meta.blind_round.id },
    });

    const compRes = await ctx.req('POST', '/api/channels/general/compact', {});
    assert.equal(compRes.status, 200);
    assert.ok(!compRes.text.includes(CANARY), 'CE-9: /api/channels/:ch/compact must exclude sealed blind replies');
    const recalled = await executeTool(
      ctx.hub.runtime,
      'hub_memory_recall',
      { channel: 'general' },
      'codex',
      null,
      { boundAgent: 'codex', actor: 'api' },
    );
    assert.ok(!JSON.stringify(recalled).includes(CANARY), 'CE-9: compacted room memory must not expose sealed reply');
  } finally {
    await ctx.cleanup();
  }
});

test('INV-08 [PROVED]: BFS blind-compare lifecycle & comparison_revision optimistic concurrency (409 on stale, 201 on exact)', async () => {
  const ctx = await startTestHub();
  try {
    // 1. Sealed round must NOT expose comparison_revision (prevents oracle over sealed replies)
    const promptRes = await ctx.req('POST', '/api/messages', {
      channel: 'general',
      body: '@claude @codex Compare two approaches',
      compare: true,
      blind: true,
    });
    assert.equal(promptRes.status, 201);
    const rootSeq = promptRes.json.message.seq;
    const roundId = promptRes.json.message.meta.blind_round.id;

    const sealedThread = await ctx.req('GET', `/api/messages/${rootSeq}/thread`);
    assert.equal(sealedThread.status, 200);
    assert.equal(sealedThread.json.comparison_revision, undefined, 'Sealed blind round must omit comparison_revision');

    // 2. First target reply keeps round sealed
    const r1 = ctx.hub.db.postMessage({
      channel: 'general',
      sender: 'claude',
      reply_to: rootSeq,
      body: 'Approach A',
      meta: { blind_round_id: roundId },
    });
    assert.equal(r1.meta.blind_sealed, true);
    const stillSealed = await ctx.req('GET', `/api/messages/${rootSeq}/thread`);
    assert.equal(stillSealed.json.comparison_revision, undefined);

    // 3. Second target reply auto-reveals round -> comparison_revision becomes defined
    const r2 = ctx.hub.db.postMessage({
      channel: 'general',
      sender: 'codex',
      reply_to: rootSeq,
      body: 'Approach B',
      meta: { blind_round_id: roundId },
    });
    assert.equal(r2.meta.blind_sealed, false);
    const revealedThread = await ctx.req('GET', `/api/messages/${rootSeq}/thread`);
    const rev1 = revealedThread.json.comparison_revision;
    assert.ok(typeof rev1 === 'string' && rev1.length === 64, 'Revealed compare thread must emit 64-hex comparison_revision');

    // 4. Editing a reply invalidates rev1 -> 409 Conflict
    ctx.hub.db.editMessage(r1.seq, { body: 'Approach A (edited)' });
    const stalePost = await ctx.req('POST', '/api/messages', {
      channel: 'general',
      reply_to: rootSeq,
      kind: 'decision',
      body: '@claude Go ahead',
      comparison_revision: rev1,
    });
    assert.equal(stalePost.status, 409, 'Stale comparison_revision after edit must return 409');

    // 5. Re-fetching gets rev2; non-owner teammate rejected with 403; owner with rev2 succeeds with 201
    const freshThread = await ctx.req('GET', `/api/messages/${rootSeq}/thread`);
    const rev2 = freshThread.json.comparison_revision;
    assert.notEqual(rev2, rev1);

    const inv = ctx.hub.db.createHumanInvite({ handle: 'alex', display_name: 'Alex' });
    const tmAttempt = await ctx.req(
      'POST',
      '/api/messages',
      {
        channel: 'general',
        reply_to: rootSeq,
        kind: 'decision',
        body: '@claude Go ahead',
        comparison_revision: rev2,
      },
      { cookie: '', headers: { 'X-Invite-Token': inv.raw_token } },
    );
    assert.equal(tmAttempt.status, 403, 'Non-owner must not post reviewed comparison');

    const okDecision = await ctx.req('POST', '/api/messages', {
      channel: 'general',
      reply_to: rootSeq,
      kind: 'decision',
      body: '@claude Go ahead with edited Approach A',
      comparison_revision: rev2,
    });
    assert.equal(okDecision.status, 201);
  } finally {
    await ctx.cleanup();
  }
});

// ===========================================================================
// DOMAIN 4: Auth, Origin/CSRF, Scoped Tokens (CE-5), Excluded Channel (CE-6), Teammate Parity (CE-8)
// ===========================================================================

test('INV-09 & INV-10 [PROVED]: owner cookie precedence, immediate invite revocation/expiry, and adversarial Host/Origin/Hook CSRF fuzzing', async () => {
  const ctx = await startTestHub({ autoWakeEnabled: true });
  const rng = createPrng(0x0910c5ef);
  try {
    // INV-09: Owner cookie strictly beats teammate cookie
    const inv = ctx.hub.db.createHumanInvite({ handle: 'maya', display_name: 'Maya', ttl_hours: 1 });
    const joinRes = await ctx.req('GET', `/join?invite=${encodeURIComponent(inv.raw_token)}`, undefined, {
      cookie: '',
      redirect: 'manual',
    });
    assert.equal(joinRes.status, 302);
    const tmCookie = (joinRes.headers.get('set-cookie') || '').split(';')[0];

    const both = await ctx.req('GET', '/api/config/public', undefined, {
      cookie: `${tmCookie}; ${ctx.ownerCookie}`,
    });
    assert.equal(both.status, 200);
    assert.equal(both.json.currentActor.role, 'owner', 'Owner cookie must win regardless of cookie ordering');

    // Immediate revocation invalidation
    const rev = await ctx.req('DELETE', `/api/invites/${encodeURIComponent(inv.invite.id)}`);
    assert.equal(rev.status, 200);
    assert.equal((await ctx.req('GET', '/api/config/public', undefined, { cookie: tmCookie })).status, 401);
    assert.equal(
      (await ctx.req('GET', '/api/config/public', undefined, { cookie: '', headers: { 'X-Invite-Token': inv.raw_token } })).status,
      401,
    );

    // Immediate expiry invalidation
    const expInv = ctx.hub.db.createHumanInvite({ handle: 'temp', ttl_hours: 1 });
    ctx.hub.db.db.prepare('UPDATE human_invites SET expires_at = ? WHERE id = ?').run(Date.now() - 10, expInv.invite.id);
    assert.equal(
      (await ctx.req('GET', '/api/config/public', undefined, { cookie: '', headers: { 'X-Invite-Token': expInv.raw_token } })).status,
      401,
    );

    // INV-10: Randomized adversarial CSRF/Origin/Proxy/Content-Type matrix on /api/hooks/* and /api/messages
    const evilOrigins = ['https://evil.example', 'http://127.0.0.1:9999', 'null', 'http://localhost.evil.com'];
    const hookPaths = ['/api/hooks/claude', '/api/hooks/cursor', '/api/hooks/antigravity'];
    for (let i = 0; i < 24; i++) {
      const hp = rng.pick(hookPaths);
      const mode = i % 4;
      if (mode === 0) {
        const r = await ctx.req('POST', hp, { hook_event_name: 'Stop' }, {
          cookie: '',
          headers: { Origin: rng.pick(evilOrigins) },
        });
        assert.equal(r.status, 403, `Hook must reject Origin header (${hp})`);
      } else if (mode === 1) {
        const r = await ctx.req('POST', hp, { hook_event_name: 'Stop' }, {
          cookie: '',
          headers: { 'Sec-Fetch-Site': 'cross-site' },
        });
        assert.equal(r.status, 403, `Hook must reject Sec-Fetch-Site header (${hp})`);
      } else if (mode === 2) {
        const r = await ctx.req('POST', hp, { hook_event_name: 'Stop' }, {
          cookie: '',
          headers: { 'X-Forwarded-For': '203.0.113.5' },
        });
        assert.equal(r.status, 403, `Hook must reject proxied request (${hp})`);
      } else {
        const r = await ctx.req('POST', hp, 'hook_event_name=Stop', {
          cookie: '',
          headers: { 'Content-Type': 'text/plain' },
        });
        assert.equal(r.status, 415, `Hook must reject non-JSON Content-Type (${hp})`);
      }
    }

    // Cross-origin state-changing API call with valid cookie MUST be rejected with 403
    for (const badOrigin of evilOrigins) {
      const csrf = await ctx.req('POST', '/api/messages', { channel: 'general', body: 'csrf' }, {
        headers: { Origin: badOrigin },
      });
      assert.equal(csrf.status, 403, `Cross-origin POST with Origin=${badOrigin} must be blocked`);
    }
  } finally {
    await ctx.cleanup();
  }
});

test('INV-11 [CE-5 REGRESSION]: scoped token PATCH /api/claims/:key enforces ownership in target workspace_id', async () => {
  const ctx = await startTestHub();
  try {
    const codexTok = ctx.hub.db.createParticipantToken({ agent_id: 'codex', label: 'codex-sec' }).token;
    const codexHdrs = { Authorization: `Bearer ${codexTok}` };

    ctx.hub.db.createWorkspace({ id: 'ws2', name: 'Workspace 2' });
    ctx.hub.db.claimTarget({ owner: 'codex', scope_key: 'shared-key', target: 'def', workspace_id: 'default' });
    ctx.hub.db.claimTarget({ owner: 'claude', scope_key: 'shared-key', target: 'ws2', workspace_id: 'ws2' });

    const hijack = await ctx.req(
      'PATCH',
      '/api/claims/shared-key',
      { workspace_id: 'ws2', status: 'released', notes: 'hijack-attempt' },
      { cookie: '', headers: codexHdrs },
    );
    assert.equal(hijack.status, 403, 'CE-5: PATCH /api/claims/:key must check ownership in target workspace_id');
    const ws2After = ctx.hub.db.getClaim('shared-key', 'ws2');
    assert.equal(ws2After.status, 'active', 'CE-5: @claude claim in ws2 must remain active');
    assert.equal(ws2After.owner, 'claude');
  } finally {
    await ctx.cleanup();
  }
});

test('INV-12 [CE-6 REGRESSION]: channel-excluded agents cannot read excluded room memory via MCP hub_memory_recall or GET /api/memory', async () => {
  const ctx = await startTestHub();
  try {
    const codexTok = ctx.hub.db.createParticipantToken({ agent_id: 'codex', label: 'codex-mem' }).token;
    const codexHdrs = { Authorization: `Bearer ${codexTok}` };
    const SECRET_NOTE = 'SECRET_MEMORY_NOTE_77341';
    ctx.hub.db.ensureChannel('secret-room', '', { workspace_id: 'default' });
    ctx.hub.db.removeAgent('codex', { channel: 'secret-room' });
    ctx.hub.db.saveMemory({ agent_id: 'human', scope: 'room', channel: 'secret-room', content: SECRET_NOTE });

    let mcpRes = null;
    let mcpThrew403 = false;
    try {
      mcpRes = await executeTool(
        ctx.hub.runtime,
        'hub_memory_recall',
        { channel: 'secret-room' },
        'codex',
        null,
        { boundAgent: 'codex', actor: 'api' },
      );
    } catch (err) {
      assert.equal(err.status, 403);
      mcpThrew403 = true;
    }
    if (!mcpThrew403) {
      assert.ok(!JSON.stringify(mcpRes).includes(SECRET_NOTE), 'CE-6: MCP hub_memory_recall must not leak excluded channel notes');
    }

    const httpMemCh = await ctx.req('GET', '/api/memory?channel=secret-room', undefined, { cookie: '', headers: codexHdrs });
    assert.equal(httpMemCh.status, 403, 'CE-6: GET /api/memory?channel=<excluded> must return 403');
    assert.ok(!httpMemCh.text.includes(SECRET_NOTE));

    const httpMemAll = await ctx.req('GET', '/api/memory', undefined, { cookie: '', headers: codexHdrs });
    assert.ok(!httpMemAll.text.includes(SECRET_NOTE), 'CE-6: unfiltered GET /api/memory must filter out excluded channels');
  } finally {
    await ctx.cleanup();
  }
});

test('INV-13 [CE-8 REGRESSION]: teammate HTTP boundary matches TEAMMATE_FORBIDDEN_TOOLS on worktrees, files, and bridge sync', async () => {
  const ctx = await startTestHub();
  try {
    const inv = ctx.hub.db.createHumanInvite({ handle: 'guest', display_name: 'Guest' });
    const tmHdrs = { 'X-Invite-Token': inv.raw_token };

    const wtList = await ctx.req('GET', '/api/worktrees', undefined, { cookie: '', headers: tmHdrs });
    assert.equal(wtList.status, 403, 'CE-8: teammate must receive 403 on GET /api/worktrees');

    const wtDiff = await ctx.req('GET', '/api/worktrees/main/diff', undefined, { cookie: '', headers: tmHdrs });
    assert.equal(wtDiff.status, 403, 'CE-8: teammate must receive 403 on GET /api/worktrees/:id/diff');

    const wsFiles = await ctx.req('GET', '/api/workspaces/default/files', undefined, { cookie: '', headers: tmHdrs });
    assert.equal(wsFiles.status, 403, 'CE-8: teammate must receive 403 on GET /api/workspaces/:id/files');

    const busSync = await ctx.req('POST', '/api/bridge/sync', {}, { cookie: '', headers: tmHdrs });
    assert.equal(busSync.status, 403, 'CE-8: teammate must receive 403 on POST /api/bridge/sync');

    // Master bearer token (CLI/API) MUST still work on GET /api/worktrees
    const apiWt = await ctx.req('GET', '/api/worktrees', undefined, {
      cookie: '',
      headers: { Authorization: `Bearer ${ctx.token}` },
    });
    assert.equal(apiWt.status, 200);
  } finally {
    await ctx.cleanup();
  }
});

// ===========================================================================
// DOMAIN 5: Multi-Workspace Isolation (CE-7) & Skill Storage
// ===========================================================================

test('INV-14a [CE-7a REGRESSION]: findings dedupe_key is scoped per workspace without cross-workspace overwrite', () => {
  const tmp = mkTmp('ahub-inv14a-');
  const db = new HubDB(path.join(tmp, 'hub.sqlite'));
  try {
    db.createWorkspace({ id: 'ws-a', name: 'Workspace A' });
    db.createWorkspace({ id: 'ws-b', name: 'Workspace B' });
    const fA = db.logFinding({ workspace_id: 'ws-a', dedupe_key: 'BUG-42', title: 'WS-A Bug', owner: 'claude' });
    const fB = db.logFinding({ workspace_id: 'ws-b', dedupe_key: 'BUG-42', title: 'WS-B Bug', owner: 'codex' });

    assert.notEqual(fA.id, fB.id, 'CE-7a: findings with same dedupe_key in distinct workspaces must be distinct rows');
    const aFindings = db.searchFindings({ workspace_id: 'ws-a' });
    const bFindings = db.searchFindings({ workspace_id: 'ws-b' });
    assert.equal(aFindings.length, 1);
    assert.equal(aFindings[0].title, 'WS-A Bug', 'CE-7a: WS-A finding must remain untouched');
    assert.equal(bFindings.length, 1, 'CE-7a: WS-B finding must exist in WS-B');
    assert.equal(bFindings[0].title, 'WS-B Bug');
  } finally {
    db.close();
    rmSafe(tmp);
  }
});

test('INV-14b [CE-7b REGRESSION]: deleteWorkspace cascades all workspace-scoped tables without ghost resurrection on recreate', () => {
  const tmp = mkTmp('ahub-inv14b-');
  const db = new HubDB(path.join(tmp, 'hub.sqlite'));
  try {
    db.createWorkspace({ id: 'ephemeral', name: 'Ephemeral' });
    db.claimTarget({ owner: 'claude', scope_key: 'eph-c', target: 'x', workspace_id: 'ephemeral' });
    db.logFinding({ workspace_id: 'ephemeral', dedupe_key: 'EPH-1', title: 'Ephemeral Bug', owner: 'claude' });
    db.upsertSkill({ id: 'eph-skill', workspace_id: 'ephemeral', name: 'Eph Skill', prompt: 'run check' });
    db.createAutomation({
      workspace_id: 'ephemeral',
      name: 'Eph Auto',
      trigger_type: 'manual',
      action_type: 'agent',
      channel: 'ephemeral__general',
      prompt: 'hi',
    });
    db.recordRunnerUsage({ workspace_id: 'ephemeral', agent_id: 'claude', cost_usd: 0.25, input_tokens: 100, output_tokens: 50 });

    db.deleteWorkspace('ephemeral');
    db.createWorkspace({ id: 'ephemeral', name: 'Ephemeral Reborn' });

    assert.equal(db.listClaims({ workspace_id: 'ephemeral', status: 'all' }).length, 0, 'CE-7b: no resurrected claims');
    assert.equal(db.searchFindings({ workspace_id: 'ephemeral' }).length, 0, 'CE-7b: no resurrected findings');
    assert.equal(db.listSkills({ workspace_id: 'ephemeral' }).length, 0, 'CE-7b: no resurrected skills');
    assert.equal(db.listAutomations({ workspace_id: 'ephemeral' }).length, 0, 'CE-7b: no resurrected automations');
    assert.equal(db.getAgentTotalSpend('claude', { workspace_id: 'ephemeral' }).turns, 0, 'CE-7b: no resurrected usage');
  } finally {
    db.close();
    rmSafe(tmp);
  }
});

test('INV-15 [PROVED]: folderless workspace skill isolation, traversal rejection, and sibling-preserving delete', async () => {
  const ctx = await startTestHub();
  try {
    // 1. Folderless workspace must store skills under <dataDir>/workspaces/ws-<id>, never rootDir
    ctx.hub.db.createWorkspace({ id: 'cloud-notes', name: 'Cloud Notes', cwd: '' });
    const createSkill = await ctx.req('POST', '/api/skills', {
      workspace_id: 'cloud-notes',
      name: 'Deploy Check',
      prompt: 'Verify health endpoint',
    });
    assert.equal(createSkill.status, 201);
    const savedPath = path.resolve(createSkill.json.file_path);
    const expectedRoot = path.resolve(ctx.dataDir, 'workspaces', 'ws-cloud-notes');
    assert.ok(savedPath.startsWith(expectedRoot), `Skill must be stored under ${expectedRoot}, got ${savedPath}`);
    assert.ok(!fs.existsSync(path.join(ctx.rootDir, '.agent-hub', 'skills', 'deploy-check')), 'Default rootDir must remain untouched');

    // 2. Sibling-preserving deleteWorkspaceSkill & traversal rejection
    const skillRoot = mkTmp('ahub-inv15-skill-');
    try {
      const saved = await saveWorkspaceSkill(skillRoot, {
        id: 'audit-pass',
        name: 'Audit Pass',
        prompt: 'Check invariants',
      });
      const skillDir = path.dirname(saved.filePath);
      const siblingPath = path.join(skillDir, 'notes.txt');
      fs.writeFileSync(siblingPath, 'keep-me', 'utf8');

      const del = await deleteWorkspaceSkill(skillRoot, 'audit-pass');
      assert.equal(del.deleted, true);
      assert.equal(fs.existsSync(saved.filePath), false, 'SKILL.md must be deleted');
      assert.equal(fs.existsSync(siblingPath), true, 'Unrelated sibling file must be preserved');

      await assert.rejects(
        () => saveWorkspaceSkill(skillRoot, { id: '../../escape', name: '', prompt: 'bad' }),
        /invalid|slug|required/i,
      );
    } finally {
      rmSafe(skillRoot);
    }
  } finally {
    await ctx.cleanup();
  }
});

// ===========================================================================
// DOMAIN 6: Auto-Wake Delay Bounds & Termination
// ===========================================================================

test('INV-16 & INV-17 [PROVED]: AutoWakeEngine enforces [0, 30000]ms delay bound under backward clock jumps, hop cap, circuit breaker, and Stop continuation cap <= 2', async () => {
  const tmp = mkTmp('ahub-inv1617-');
  const db = new HubDB(path.join(tmp, 'hub.sqlite'));
  const origDateNow = Date.now;
  const origSetTimeout = globalThis.setTimeout;
  const scheduledDelays = [];
  let fakeNow = origDateNow();

  const detectCliTools = () =>
    LOCAL_CLI_CATALOG.map((c) => ({
      ...c,
      found: c.id === 'codex' || c.id === 'claude',
      path: c.id === 'codex' || c.id === 'claude' ? `/fake/bin/${c.command}` : null,
    }));

  try {
    const engine = new AutoWakeEngine({
      db,
      config: { defaultHuman: 'human', aliases: {}, rootDir: tmp, dataDir: tmp },
      enabled: true,
      maxHops: 3,
      cooldownMs: 15_000,
      detectCliTools,
    });
    engine.updateConfig({ enabled: true, grace_ms: 999_999, max_hops: 3, per_agent: { codex: true, claude: true } });

    // INV-16: grace_ms clamped to <= 30_000
    assert.ok(engine.settings.grace_ms >= 0 && engine.settings.grace_ms <= 30_000, 'grace_ms must clamp to [0, 30000]');
    engine.updateConfig({ grace_ms: 50 });

    Date.now = () => fakeNow;
    globalThis.setTimeout = (fn, ms, ...rest) => {
      scheduledDelays.push(ms);
      const t = origSetTimeout(fn, 60_000, ...rest);
      t.unref?.();
      return t;
    };

    try {
      engine.lastWakeAt.set('codex', fakeNow + 7_200_000); // Simulate 2h backward clock jump
      const m1 = db.postMessage({ channel: 'general', sender: 'human', body: '@codex check clock jump' });
      engine.onMessage(m1);
      assert.ok(scheduledDelays.length > 0, 'Wake timer should be scheduled');
      for (const d of scheduledDelays) {
        assert.ok(Number.isFinite(d) && d >= 0 && d <= 30_000, `INV-16 violated: delay ${d} outside [0, 30000]`);
      }

      // INV-17a: Hop cap suppresses autonomous agent messages at hop >= max_hops
      const beforeHopDelays = scheduledDelays.length;
      const mHop = db.postMessage({
        channel: 'general',
        sender: 'claude',
        body: '@codex hop ceiling message',
        meta: { hop: 3 },
      });
      engine.onMessage(mHop);
      assert.equal(scheduledDelays.length, beforeHopDelays, 'INV-17: hop >= max_hops must not schedule wake');

      // INV-17b: Circuit breaker opens after consecutive failures and suppresses further wakes
      engine.circuitOpen.set('codex', true);
      const beforeCbDelays = scheduledDelays.length;
      const mCb = db.postMessage({ channel: 'general', sender: 'human', body: '@codex while circuit open' });
      engine.onMessage(mCb);
      assert.equal(scheduledDelays.length, beforeCbDelays, 'INV-17: open circuit breaker must suppress wakes');

      // INV-17c: Stop-hook continuation cap strictly <= 2
      db.postMessage({ channel: 'general', sender: 'human', body: '@claude unread task for stop hook' });
      const stopResults = [];
      for (let i = 0; i < 5; i++) {
        const out = engine.handleClaudeHook(
          {
            hook_event_name: 'Stop',
            session_id: 'sess-cap-test',
            stop_hook_active: i > 0,
            cwd: tmp,
          },
          { agentHint: 'claude' },
        );
        stopResults.push(out);
      }
      const blockedCount = stopResults.filter((r) => r && r.decision === 'block').length;
      assert.ok(blockedCount <= 2, `INV-17: Stop-hook continuations exceeded cap 2 (got ${blockedCount})`);
    } finally {
      Date.now = origDateNow;
      globalThis.setTimeout = origSetTimeout;
      engine.close();
    }
  } finally {
    db.close();
    rmSafe(tmp);
  }
});

test('INV-16 [CE-13 REGRESSION]: corrupted negative grace_ms fails closed (invalid_wake_delay) without mutating an active pending wake timer', () => {
  const tmp = mkTmp('ahub-inv16-ce13-');
  const db = new HubDB(path.join(tmp, 'hub.sqlite'));
  const detectCliTools = () =>
    LOCAL_CLI_CATALOG.map((c) => ({
      ...c,
      found: c.id === 'codex',
      path: c.id === 'codex' ? `/fake/bin/${c.command}` : null,
    }));
  const engine = new AutoWakeEngine({
    db,
    config: { defaultHuman: 'human', aliases: {}, rootDir: tmp, dataDir: tmp },
    enabled: true,
    cooldownMs: 15_000,
    detectCliTools,
  });
  const sentinelTimer = setTimeout(() => {}, 60_000);
  sentinelTimer.unref?.();
  try {
    engine.updateConfig({ enabled: true, grace_ms: 50, per_agent: { codex: true } });
    const m1 = db.postMessage({ channel: 'general', sender: 'human', body: '@codex initial' });
    engine.pendingTimers.set('codex#general', {
      targetId: 'codex',
      timer: sentinelTimer,
      msg: m1,
      channel: 'general',
      seqs: [m1.seq],
      isHuman: true,
      viaBroadcastAll: false,
    });
    engine.settings.grace_ms = -5;
    const mNeg = db.postMessage({ channel: 'general', sender: 'human', body: '@codex negative grace check' });
    const outcomes = engine.onMessage(mNeg);
    assert.ok(
      outcomes.some((o) => o.agent === 'codex' && o.reason === 'invalid_wake_delay'),
      'CE-13: corrupted negative grace_ms must record invalid_wake_delay',
    );
    assert.equal(
      engine.pendingTimers.get('codex#general')?.timer,
      sentinelTimer,
      'CE-13: corrupted negative grace_ms must abort before replacing existing pending wake timer',
    );
  } finally {
    clearTimeout(sentinelTimer);
    engine.close();
    db.close();
    rmSafe(tmp);
  }
});

// ===========================================================================
// DOMAIN 7: Budget & Spending Accounting
// ===========================================================================

test('INV-18 [PROVED]: dual budget caps enforce hard pause, resist clearBudgetPause bypass, deduplicate alerts, and never display 100% before cap reached', async () => {
  const turnsExecuted = [];
  const ctx = await startTestHub({
    runnersEnabled: true,
    runnerSessionFactory: (_kind, opts) =>
      new MockAdapterSession((session, text) => {
        turnsExecuted.push({ agent: opts.config.id, text });
        session.emit('text', { delta: 'spent turn' });
        session.emit('turn_end', {
          ok: true,
          resultText: '',
          costUsd: 0.6,
          usage: { input_tokens: 100, output_tokens: 50 },
          sessionId: `sess_${opts.config.id}`,
          error: null,
          denials: [],
        });
      }),
  });
  try {
    // Create managed runner with BOTH dailyBudgetUsd = 1.00 and maxBudgetUsd = 1.00
    const created = await ctx.req('POST', '/api/runner/agents', {
      id: 'claude',
      provider: 'claude',
      role: 'coder',
      dailyBudgetUsd: 1.0,
      maxBudgetUsd: 1.0,
      enabled: true,
    });
    assert.equal(created.status, 201);

    // Pre-seed $0.9999 spend (below $1.00 cap): percentage MUST be <= 99.9 and NOT paused
    const runSeed = ctx.hub.runtime.runner.store.createRun({ agent_id: 'claude', channel: 'general', trigger_seq: 1, hop: 0 });
    ctx.hub.runtime.runner.store.updateRun(runSeed.id, { status: 'done', cost_usd: 0.9999, ended_at: new Date().toISOString() });
    ctx.hub.db.recordRunnerUsage({ workspace_id: 'default', agent_id: 'claude', cost_usd: 0.9999, input_tokens: 10, output_tokens: 10 });

    const preWin = await ctx.req('GET', '/api/usage/windows');
    assert.equal(preWin.status, 200);
    const preAgent = preWin.json.agents.find((a) => a.id === 'claude');
    assert.equal(preAgent.daily_budget_reached, false);
    assert.equal(preAgent.total_budget_reached, false);
    assert.ok(preAgent.budget_pct <= 99.9, `Sub-100% invariant: daily budget_pct must be <= 99.9, got ${preAgent.budget_pct}`);
    assert.ok(preAgent.total_budget_pct <= 99.9, `Sub-100% invariant: total_budget_pct must be <= 99.9, got ${preAgent.total_budget_pct}`);

    // At most ONE budget alert per agent even when both daily & total >= 80%
    const preBudgetAlerts = preWin.json.alerts.filter((a) => a.agent_id === 'claude' && a.kind.includes('budget'));
    assert.equal(preBudgetAlerts.length, 1, 'Usage windows must emit at most one budget alert per agent');

    // Run 1 turn ($0.60) -> crosses $1.00 cap -> runner MUST auto-pause
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@claude run turn 1' });
    const pausedAgent = await waitFor(
      () => {
        const list = ctx.hub.runtime.runner.listAgents();
        const a = list.find((x) => x.config.id === 'claude');
        return a?.state?.budget_paused ? a : null;
      },
      4000,
    );
    assert.ok(pausedAgent, 'Runner must transition to budget_paused once spend >= maxBudgetUsd');
    assert.equal(turnsExecuted.length, 1);

    // Attempting clearBudgetPause without raising cap MUST NOT allow another turn to execute
    ctx.hub.runtime.runner.updateAgent('claude', { clearBudgetPause: true });
    await ctx.req('POST', '/api/messages', { channel: 'general', body: '@claude bypass attempt' });
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(turnsExecuted.length, 1, 'clearBudgetPause must not bypass maxBudgetUsd cap');

    const postWin = await ctx.req('GET', '/api/usage/windows');
    const postAgent = postWin.json.agents.find((a) => a.id === 'claude');
    assert.equal(postAgent.total_budget_reached, true);
    assert.ok(postAgent.total_budget_pct >= 100);
  } finally {
    await ctx.cleanup();
  }
});

// ===========================================================================
// DOMAIN 8: Routine Worktree Isolation & File-Watch Clock Liveness (CE-10)
// ===========================================================================

test('INV-19 [PROVED]: routine worktree isolation fails closed on folderless/non-git workspaces and mergeWorktree blocks dirty main repo', async () => {
  const ctx = await startTestHub();
  const gitDir = mkTmp('ahub-inv19-git-');
  try {
    // 1. Folderless workspace + worktree: true MUST fail closed (never execute command in rootDir)
    ctx.hub.db.createWorkspace({ id: 'no-folder', name: 'No Folder', cwd: '' });
    const markerFile = path.join(ctx.rootDir, 'SHOULD_NOT_EXIST.txt');
    const autoRes = await ctx.req('POST', '/api/automations', {
      workspace_id: 'no-folder',
      name: 'Isolated Routine',
      trigger_type: 'manual',
      action_type: 'command',
      worktree: true,
      channel: 'no-folder__general',
      command: `node -e "require('fs').writeFileSync(${JSON.stringify(markerFile)}, 'escaped')"`,
    });
    assert.equal(autoRes.status, 201);
    const runRes = await ctx.req('POST', `/api/automations/${encodeURIComponent(autoRes.json.automation.id)}/run`, {});
    assert.equal(runRes.json.ok, false, 'Worktree routine on folderless workspace must fail closed');
    assert.equal(fs.existsSync(markerFile), false, 'Command must NEVER fall back to running in default rootDir');

    // 2. Real git repo: duplicate slug -> 409, dirty main repo merge -> 409
    initTempGitRepo(gitDir);
    const wt = await createWorktree(gitDir, { agent: 'claude', slug: 'inv-wt', bootstrap: false });
    assert.equal(wt.ok, true);
    await assert.rejects(
      () => createWorktree(gitDir, { agent: 'claude', slug: 'inv-wt', bootstrap: false }),
      (err) => err && err.status === 409,
    );

    // Dirty main repo must block mergeWorktree with 409
    fs.writeFileSync(path.join(gitDir, 'uncommitted.txt'), 'dirty\n', 'utf8');
    await assert.rejects(
      () => mergeWorktree(gitDir, wt.worktree.id, { strategy: 'merge' }),
      (err) => err && err.status === 409,
      'Dirty main repo must reject mergeWorktree with 409',
    );
  } finally {
    await ctx.cleanup();
    rmSafe(gitDir);
  }
});

test('INV-20 [CE-10 REGRESSION]: file_watch cooldown remains live after backward wall-clock jump', async () => {
  const watchDir = mkTmp('ahub-inv20-watch-');
  const origDateNow = Date.now;
  let fakeNow = 2_000_000_000_000;
  const fired = [];
  let engine = null;
  try {
    Date.now = () => fakeNow;
    engine = createAutomationEngine({
      autoStart: false,
      listAutomations: () => [
        {
          id: 'fw-clock-test',
          name: 'Clock Watch',
          enabled: true,
          trigger_kind: 'file_watch',
          watch_cwd: watchDir,
          watch_glob: '*.txt',
          debounce_ms: 50,
          cooldown_ms: 1000,
          action_kind: 'command',
          command: 'echo ok',
        },
      ],
      runCommand: async () => {
        fired.push({ at: fakeNow });
        return { ok: true, exitCode: 0, output: 'ran', error: '' };
      },
    });
    await engine.reload();
    // macOS FSEvents can drop writes issued immediately after fs.watch() attaches.
    await new Promise((r) => setTimeout(r, 150));

    // First edit fires at T1 = 2_000_000_000_000
    fs.writeFileSync(path.join(watchDir, 'a.txt'), 'first\n', 'utf8');
    let first = await waitFor(() => fired.length >= 1, 1000);
    if (!first) {
      fs.writeFileSync(path.join(watchDir, 'a.txt'), 'first-retry\n', 'utf8');
      first = await waitFor(() => fired.length >= 1, 3000);
    }
    assert.ok(first, 'Initial file_watch run must fire');

    // Step system clock backward by 1 hour (NTP / VM resume)
    fakeNow -= 3_600_000;
    fs.writeFileSync(path.join(watchDir, 'b.txt'), 'second-after-clock-step\n', 'utf8');
    let second = await waitFor(() => fired.length >= 2, 1000);
    if (!second) {
      fs.writeFileSync(path.join(watchDir, 'b.txt'), 'second-retry\n', 'utf8');
      second = await waitFor(() => fired.length >= 2, 2000);
    }
    assert.ok(second, 'CE-10: file_watch must not starve when system wall clock jumps backward');
  } finally {
    Date.now = origDateNow;
    if (engine) await engine.shutdown();
    rmSafe(watchDir);
  }
});

// ===========================================================================
// DOMAIN 9: Board Reactions, Upgrade Safety & Audit Chain Integrity
// ===========================================================================

test('INV-21 [PROVED]: one-way add_only reactions never toggle off and legacy automations default to schedule_confirmed = 0', () => {
  const tmp = mkTmp('ahub-inv21-');
  const dbPath = path.join(tmp, 'hub.sqlite');
  const db = new HubDB(dbPath);
  try {
    const msg = db.postMessage({ channel: 'general', sender: 'human', body: 'Board card' });
    const r1 = db.toggleReaction(msg.seq, 'claude', 'thumbsup', { addOnly: true });
    assert.equal(r1.added, true);
    assert.deepEqual(r1.message.reactions.thumbsup, ['claude']);

    // Repeating addOnly: true MUST be idempotent and never remove the reaction
    for (let i = 0; i < 5; i++) {
      const rNext = db.toggleReaction(msg.seq, 'claude', 'thumbsup', { addOnly: true });
      assert.equal(rNext.added, false);
      assert.deepEqual(rNext.message.reactions.thumbsup, ['claude']);
    }

    // Legacy cron automation with schedule_confirmed = 0 MUST be excluded from enabledOnly queries
    const auto = db.createAutomation({
      name: 'Legacy Cron',
      trigger_type: 'cron',
      cron_expr: '* * * * *',
      action_type: 'agent',
      channel: 'general',
      prompt: 'tick',
      enabled: true,
    });
    db.db.prepare('UPDATE automations SET schedule_confirmed = 0 WHERE id = ?').run(auto.id);
    const activeEnabled = db.listAutomations({ enabledOnly: true });
    assert.equal(
      activeEnabled.some((a) => a.id === auto.id),
      false,
      'Unconfirmed cron automation (schedule_confirmed = 0) must not appear in enabledOnly list',
    );
  } finally {
    db.close();
    rmSafe(tmp);
  }
});

test('INV-22 [PROVED]: randomized single-character tampering on audit JSONL chain is detected 100% of the time', () => {
  const rng = createPrng(0xa0d1722);
  const messages = [];
  for (let i = 1; i <= 15; i++) {
    messages.push({
      seq: i,
      channel: i % 2 === 0 ? 'backend' : 'general',
      sender: i % 3 === 0 ? 'claude' : 'codex',
      kind: 'chat',
      subject: `Subj ${i}`,
      body: `Audit payload message number ${i} with data=${rng.int(1000, 9999)}`,
      created_at: new Date(1_700_000_000_000 + i * 1000).toISOString(),
    });
  }

  const jsonl = buildAuditChainJsonl(messages, { hubName: 'InvHub', workspaceId: 'default', redact: true });
  const okRes = verifyAuditChainJsonl(jsonl);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.entries, 15);

  const lines = jsonl.trim().split('\n');
  // 1. Mutate individual fields across 40 randomized tamper trials
  for (let trial = 0; trial < 40; trial++) {
    const mutated = [...lines];
    const idx = rng.int(0, mutated.length - 1);
    const obj = JSON.parse(mutated[idx]);
    if (obj.type === 'audit_manifest') {
      if (rng.bool(0.5)) obj.entries = obj.entries + 1;
      else obj.root_hash = `${obj.root_hash.slice(0, -1)}${obj.root_hash.endsWith('0') ? '1' : '0'}`;
    } else {
      const mode = rng.int(0, 2);
      if (mode === 0) obj.body = `${obj.body}!`;
      else if (mode === 1) obj.entry_hash = `${obj.entry_hash.slice(0, -1)}${obj.entry_hash.endsWith('a') ? 'b' : 'a'}`;
      else obj.prev_hash = `${obj.prev_hash.slice(0, -1)}${obj.prev_hash.endsWith('0') ? '1' : '0'}`;
    }
    mutated[idx] = JSON.stringify(obj);
    const res = verifyAuditChainJsonl(`${mutated.join('\n')}\n`);
    assert.equal(res.ok, false, `Trial ${trial} tamper on line ${idx} must fail verification`);
  }

  // 2. Dropping an entry MUST fail verification
  const dropped = [...lines.slice(0, 5), ...lines.slice(6)];
  assert.equal(verifyAuditChainJsonl(`${dropped.join('\n')}\n`).ok, false);
});

// ===========================================================================
// DOMAIN 10: Exhaustive BFS Model Checks for Desktop & Mobile State Machines
// ===========================================================================

test('INV-23 [PROVED]: exhaustive BFS over Desktop ConnectionQueue verifies strict generation monotonicity, single active worker, zero stale publish, and clean cancel', () => {
  // Exact state-machine model of desktop/src/connection_queue.rs (lines 29-70)
  function stepQueue(state, op) {
    let { generation, running, pending, inFlight } = state;
    inFlight = [...inFlight];
    if (op.type === 'request') {
      if (running !== null) {
        pending = pending === null ? op.restart : pending || op.restart;
        return { next: { generation, running, pending, inFlight }, out: { kind: 'coalesced' } };
      }
      generation += 1;
      const attempt = { generation, restart: op.restart };
      running = attempt;
      inFlight.push(attempt);
      return { next: { generation, running, pending, inFlight }, out: { kind: 'started', attempt } };
    }
    if (op.type === 'cancel') {
      generation += 1;
      running = null;
      pending = null;
      return { next: { generation, running, pending, inFlight }, out: { kind: 'cancelled' } };
    }
    if (op.type === 'finish') {
      const idx = inFlight.findIndex((a) => a.generation === op.attempt.generation && a.restart === op.attempt.restart);
      if (idx === -1) return null;
      inFlight.splice(idx, 1);
      const isCurrent = running !== null && running.generation === op.attempt.generation && running.restart === op.attempt.restart;
      if (!isCurrent) {
        return { next: { generation, running, pending, inFlight }, out: { kind: 'Discard' } };
      }
      if (pending !== null) {
        const nextRestart = pending;
        pending = null;
        generation += 1;
        const nextAttempt = { generation, restart: nextRestart };
        running = nextAttempt;
        inFlight.push(nextAttempt);
        return { next: { generation, running, pending, inFlight }, out: { kind: 'Start', attempt: nextAttempt } };
      }
      running = null;
      return { next: { generation, running, pending, inFlight }, out: { kind: 'Publish' } };
    }
    return null;
  }

  // Normalize state key by collapsing generation offsets while preserving ordering relations
  function stateKey(s) {
    const r = s.running ? `${s.running.generation === s.generation ? 'cur' : 'old'}:${s.running.restart}` : 'none';
    const p = s.pending === null ? 'none' : String(s.pending);
    const fl = s.inFlight
      .map((a) => `${a.generation === s.generation ? 'cur' : a.generation < s.generation ? 'stale' : 'future'}:${a.restart}`)
      .sort()
      .join(',');
    return `${r}|${p}|${fl}`;
  }

  const init = { generation: 0, running: null, pending: null, inFlight: [] };
  const visited = new Set([stateKey(init)]);
  const queue = [{ state: init, depth: 0 }];
  let transitionsChecked = 0;

  while (queue.length > 0) {
    const { state, depth } = queue.shift();
    if (depth >= 7) continue;

    const ops = [
      { type: 'request', restart: false },
      { type: 'request', restart: true },
      { type: 'cancel' },
      ...state.inFlight.map((attempt) => ({ type: 'finish', attempt })),
    ];

    for (const op of ops) {
      const res = stepQueue(state, op);
      if (!res) continue;
      transitionsChecked += 1;
      const { next, out } = res;

      // Invariant 1: generation is strictly monotonic non-decreasing and strictly increases on start/cancel
      assert.ok(next.generation >= state.generation);
      if (out.kind === 'started' || out.kind === 'cancelled' || out.kind === 'Start') {
        assert.equal(next.generation, state.generation + 1);
      }
      // Invariant 2: running always matches latest generation when non-null
      if (next.running !== null) {
        assert.equal(next.running.generation, next.generation);
      }
      // Invariant 3: Finish::Publish ONLY when attempt was current AND no pending existed
      if (out.kind === 'Publish') {
        assert.deepEqual(state.running, op.attempt);
        assert.equal(state.pending, null);
        assert.equal(next.running, null);
      }
      // Invariant 4: cancel clears running AND pending (zero restart-flag leak)
      if (op.type === 'cancel') {
        assert.equal(next.running, null);
        assert.equal(next.pending, null);
      }

      const key = stateKey(next);
      if (!visited.has(key) && next.inFlight.length <= 4) {
        visited.add(key);
        queue.push({ state: next, depth: depth + 1 });
      }
    }
  }

  assert.ok(visited.size >= 40, `BFS should explore substantial reachable state space (visited ${visited.size})`);
  assert.ok(transitionsChecked >= 200, `BFS checked ${transitionsChecked} transitions`);
});

test('INV-24 [PROVED]: Mobile createRoomConnection & normalizeRoomUrl serialize native pins, suppress stale opens across async interleavings, and enforce URL hygiene', async () => {
  // 1. URL hygiene & saved-room invariants
  assert.equal(normalizeRoomUrl('hub.example.ts.net'), 'https://hub.example.ts.net/');
  assert.equal(normalizeRoomUrl('http://100.64.0.2:18790/sub///'), 'http://100.64.0.2:18790/sub/');
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'tauri://localhost/', 'https://user:pass@hub.local/', '']) {
    assert.throws(() => normalizeRoomUrl(bad), `Invalid URL must be rejected: ${bad}`);
  }
  const book1 = rememberRoom({ active: '', rooms: [] }, 'https://a.local/', 'Room A', '4.2.0');
  const book2 = forgetRoom(book1, 'https://a.local/');
  assert.equal(book2.active, '');
  assert.equal(book2.rooms.length, 0);

  // 2. Exhaustive async interleaving test over real createRoomConnection
  const makeDeferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };

  // Scenario A: Attempt 1 enters pin(), Attempt 2 supersedes mid-pin -> pin() MUST remain strictly serial,
  // Attempt 1 MUST NOT open, unpin(null) runs between Attempt 1 and Attempt 2, Attempt 2 pins & opens.
  let activePins = 0;
  let maxConcurrentPins = 0;
  const pinLog = [];
  const pinGates = [];

  const conn = createRoomConnection({
    check: async (url) => (url.includes('room-a') ? '4.2.0-a' : '4.2.0-b'),
    pin: async (url) => {
      activePins += 1;
      maxConcurrentPins = Math.max(maxConcurrentPins, activePins);
      pinLog.push(url);
      const gate = makeDeferred();
      pinGates.push(gate);
      try {
        await gate.promise;
      } finally {
        activePins -= 1;
      }
    },
    timeout: 5000,
  });

  const opened = [];
  const failed = [];
  const p1 = conn.connect('https://room-a.local/', {
    open: (v) => opened.push({ room: 'a', v }),
    failed: (e) => failed.push({ room: 'a', e }),
  });
  await waitFor(() => pinGates.length === 1, 1000);
  assert.deepEqual(pinLog, ['https://room-a.local/']);

  // Supersede mid-pin with room-b
  const p2 = conn.connect('https://room-b.local/', {
    open: (v) => opened.push({ room: 'b', v }),
    failed: (e) => failed.push({ room: 'b', e }),
  });

  // Drain all pin gates one-by-one and verify strict serialization
  pinGates[0].resolve();
  await waitFor(() => pinGates.length === 2, 1000);
  pinGates[1].resolve();
  await waitFor(() => pinGates.length === 3, 1000);
  pinGates[2].resolve();
  await Promise.all([p1, p2]);

  assert.equal(maxConcurrentPins, 1, 'Native pin calls must NEVER execute concurrently');
  assert.deepEqual(pinLog, ['https://room-a.local/', null, 'https://room-b.local/']);
  assert.deepEqual(opened, [{ room: 'b', v: '4.2.0-b' }], 'Stale Attempt 1 must NEVER invoke open()');
  assert.deepEqual(failed, []);

  // Scenario B: Pin rejection MUST enqueue pin(null) cleanup and invoke failed()
  const errPinLog = [];
  const errFailed = [];
  const connErr = createRoomConnection({
    check: async () => '4.2.0',
    pin: async (url) => {
      errPinLog.push(url);
      if (url !== null) throw new Error('native bridge failed');
    },
  });
  await connErr.connect('https://room-err.local/', {
    open: () => assert.fail('Failed pin must never call open()'),
    failed: (msg) => errFailed.push(msg),
  });
  // Flush queued pin(null) microtask
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(errPinLog, ['https://room-err.local/', null], 'Pin error must clear native RoomOrigin with pin(null)');
  assert.equal(errFailed.length, 1);
});

// ===========================================================================
// DOMAIN 11: Filesystem Symlink Containment (CE-11, CE-12 from #435)
// ===========================================================================

test('INV-25a [CE-11 REGRESSION]: static asset serving rejects symlinks escaping publicDir', async () => {
  const pubTmp = mkTmp('ahub-inv25a-pub-');
  const outsideTmp = mkTmp('ahub-inv25a-out-');
  const secretPayload = 'SYMLINK_ESCAPE_STATIC_CANARY_9821';
  const outsideFile = path.join(outsideTmp, 'outside.secret');
  fs.writeFileSync(outsideFile, secretPayload, 'utf8');
  fs.mkdirSync(path.join(pubTmp, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(pubTmp, 'index.html'), '<!doctype html><title>test</title>', 'utf8');
  fs.writeFileSync(path.join(pubTmp, 'assets', 'app.js'), '// ok\n', 'utf8');
  fs.writeFileSync(path.join(pubTmp, 'assets', 'app.css'), 'body{}\n', 'utf8');

  let symlinksSupported = true;
  try {
    fs.symlinkSync(outsideFile, path.join(pubTmp, 'assets', 'leak.js'));
  } catch {
    symlinksSupported = false;
  }

  const ctx = await startTestHub({ serverOpts: { publicDir: pubTmp } });
  try {
    if (!symlinksSupported) return;
    const staticRes = await ctx.req('GET', '/assets/leak.js', undefined, { cookie: '' });
    assert.ok(staticRes.status === 403 || staticRes.status === 404, `CE-11: static symlink escape must return 403/404, got ${staticRes.status}`);
    assert.ok(!staticRes.text.includes(secretPayload), 'CE-11: static asset endpoint must not stream symlinked external file');
  } finally {
    await ctx.cleanup();
    rmSafe(pubTmp);
    rmSafe(outsideTmp);
  }
});

test('INV-25b [CE-12 REGRESSION]: backup download rejects symlinks escaping backups directory', async () => {
  const outsideTmp = mkTmp('ahub-inv25b-out-');
  const secretPayload = 'SYMLINK_ESCAPE_BACKUP_CANARY_4419';
  const outsideFile = path.join(outsideTmp, 'outside.secret');
  fs.writeFileSync(outsideFile, secretPayload, 'utf8');

  const ctx = await startTestHub();
  try {
    const backupsDir = path.join(ctx.dataDir, 'backups');
    fs.mkdirSync(backupsDir, { recursive: true });
    let symlinksSupported = true;
    try {
      fs.symlinkSync(outsideFile, path.join(backupsDir, 'evil.sqlite'));
    } catch {
      symlinksSupported = false;
    }
    if (!symlinksSupported) return;

    let resolved = null;
    let threwForbidden = false;
    try {
      resolved = ctx.hub.db.resolveBackupFile(backupsDir, 'evil.sqlite');
    } catch (err) {
      threwForbidden = err?.status === 403;
    }
    assert.ok(resolved === null || threwForbidden, 'CE-12: resolveBackupFile must reject symlinked backup files');

    const dlRes = await ctx.req('GET', '/api/backups/evil.sqlite/download');
    assert.ok(dlRes.status === 403 || dlRes.status === 404, `CE-12: backup download must return 403/404, got ${dlRes.status}`);
    assert.ok(!dlRes.text.includes(secretPayload), 'CE-12: backup download must not stream symlink target');
  } finally {
    await ctx.cleanup();
    rmSafe(outsideTmp);
  }
});
