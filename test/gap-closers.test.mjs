import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.mjs';
import { HubDB } from '../src/db.mjs';
import { createPairingCodeStore } from '../src/remote-tunnel.mjs';
import { RunnerManager } from '../src/runners/manager.mjs';
import {
  PRECOMPACT_ROTATE_PCT,
  PRECOMPACT_WARN_PCT,
  buildPrecompactedBrief,
  evaluatePrecompactThresholds,
} from '../src/runners/precompact.mjs';
import { ensureAgentWorktree } from '../src/runners/workspace.mjs';
import { createHubServer } from '../src/server.mjs';
import {
  buildVapidAuthHeader,
  createWebPushManager,
  encryptWebPushPayload,
  generateVapidKeys,
  validatePushEndpoint,
} from '../src/web-push.mjs';
import { createWorktree, removeWorktree } from '../src/worktrees.mjs';
import { renderRemoteAccessSection } from '../src/public/assets/settings.js';
import { renderContextMeter } from '../src/public/assets/kitchen.js';

function mkTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initGitRepo(dir) {
  const git = (args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe', windowsHide: true });
  git(['init', '-b', 'main']);
  git(['config', 'user.email', 'test@agent-hub.local']);
  git(['config', 'user.name', 'Test User']);
  fs.writeFileSync(path.join(dir, '.gitignore'), '.env\nnode_modules/\n.turbo/\npackages/*/node_modules/\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'README.md'), '# test repo\n', 'utf8');
  fs.mkdirSync(path.join(dir, 'packages', 'web'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'packages', 'web', 'package.json'), '{"name":"@repo/web"}\n', 'utf8');
  git(['add', '.']);
  git(['commit', '-m', 'init']);

  // Create ignored env + root deps + turbo cache + monorepo package deps
  fs.writeFileSync(path.join(dir, '.env'), 'PORT=3000\n', 'utf8');
  fs.mkdirSync(path.join(dir, 'node_modules', 'demo-pkg'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', 'demo-pkg', 'index.js'), 'export default 1;\n', 'utf8');
  fs.mkdirSync(path.join(dir, '.turbo'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.turbo', 'state.json'), '{"ok":true}\n', 'utf8');
  fs.mkdirSync(path.join(dir, 'packages', 'web', 'node_modules', 'sub-dep'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'packages', 'web', 'node_modules', 'sub-dep', 'index.js'), 'export default 2;\n', 'utf8');
}

/** Independent RFC 8291 (aes128gcm) decryption verifier for test proofs. */
function decryptRfc8291Packet({ encrypted, uaEcdh, authSecret }) {
  const buf = Buffer.from(encrypted);
  assert.ok(buf.length > 86, 'packet must include 86-byte aes128gcm header + ciphertext');
  const salt = buf.subarray(0, 16);
  const rs = buf.readUInt32BE(16);
  assert.equal(rs, 4096);
  const idlen = buf.readUInt8(20);
  assert.equal(idlen, 65);
  const asPublic = buf.subarray(21, 21 + idlen);
  const body = buf.subarray(21 + idlen);
  const ciphertext = body.subarray(0, body.length - 16);
  const tag = body.subarray(body.length - 16);

  const uaPublic = uaEcdh.getPublicKey();
  const ecdhSecret = uaEcdh.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(tag);
  const padded = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  // Strip trailing 0x00 padding and assert final record delimiter 0x02
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0x00) end -= 1;
  assert.equal(padded[end], 0x02, 'expected RFC 8188 final record delimiter 0x02');
  return padded.subarray(0, end).toString('utf8');
}

function makeFakeTunnelChild(urlToEmit) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.pid = 0;
  child.exitCode = null;
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    child.exitCode = 0;
    queueMicrotask(() => child.emit('exit', 0, null));
    return true;
  };
  setTimeout(() => {
    child.stderr.emit('data', Buffer.from(`INF +-----------------------------------------------+\nINF |  Your quick Tunnel has been created! Visit it at:\nINF |  ${urlToEmit}  |\n`));
  }, 15);
  return child;
}

// ---------------- Gap 1: Instant Worktrees ----------------

test('Gap 1: createWorktree and ensureAgentWorktree hydrate root + monorepo deps + caches in parallel', async (t) => {
  const repoDir = mkTempDir('ahub-wt-repo-');
  const agentDataDir = mkTempDir('ahub-wt-agent-');
  t.after(() => {
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(agentDataDir, { recursive: true, force: true });
  });
  initGitRepo(repoDir);

  const created = await createWorktree(repoDir, { agent: 'codex', slug: 'fast-hydrate' });
  assert.equal(created.ok, true);
  assert.equal(typeof created.bootstrapped.hydrated_ms, 'number');
  assert.equal(created.bootstrapped.strategy, process.platform === 'win32' ? 'junction' : 'symlink');
  assert.ok(created.bootstrapped.copied.includes('.env'), 'should copy ignored .env');
  assert.ok(created.bootstrapped.linked.includes('node_modules'), 'should link root node_modules');
  assert.ok(created.bootstrapped.linked.includes('.turbo'), 'should link .turbo cache');
  assert.ok(created.bootstrapped.linked.includes('packages/web/node_modules'), 'should link monorepo nested node_modules');
  assert.equal(fs.readFileSync(path.join(created.worktree.path, '.env'), 'utf8'), 'PORT=3000\n');
  assert.ok(fs.existsSync(path.join(created.worktree.path, 'packages', 'web', 'node_modules', 'sub-dep', 'index.js')));

  await removeWorktree(repoDir, created.worktree.id, { force: true });

  // Verify isolated per-agent runner worktree ALSO gets hydrated automatically!
  const agentWtDir = path.join(agentDataDir, 'runners', 'claude', 'worktree');
  const agentWt = await ensureAgentWorktree({
    repoDir,
    worktreeDir: agentWtDir,
    agentId: 'claude',
  });
  assert.equal(agentWt.created, true);
  assert.equal(fs.readFileSync(path.join(agentWtDir, '.env'), 'utf8'), 'PORT=3000\n');
  assert.ok(fs.existsSync(path.join(agentWtDir, 'node_modules', 'demo-pkg', 'index.js')));
  assert.ok(fs.existsSync(path.join(agentWtDir, 'packages', 'web', 'node_modules', 'sub-dep', 'index.js')));
  assert.ok(agentWt.bootstrapped.linked.includes('packages/web/node_modules'));
});

// ---------------- Gap 2: Proactive Background Pre-Compaction ----------------

test('Gap 2: evaluatePrecompactThresholds and buildPrecompactedBrief redact secrets and preserve decisions/claims', (t) => {
  assert.equal(PRECOMPACT_WARN_PCT, 78);
  assert.equal(PRECOMPACT_ROTATE_PCT, 92);

  assert.deepEqual(evaluatePrecompactThresholds({ contextUsed: 50_000, contextWindow: 100_000 }), {
    contextPct: 50, contextUsed: 50_000, contextWindow: 100_000, shouldPrepare: false, shouldAutoRotate: false,
  });
  const warn = evaluatePrecompactThresholds({ contextUsed: 80_000, contextWindow: 100_000 });
  assert.equal(warn.shouldPrepare, true);
  assert.equal(warn.shouldAutoRotate, false);

  const rotate = evaluatePrecompactThresholds({ contextUsed: 94_000, contextWindow: 100_000 });
  assert.equal(rotate.shouldPrepare, true);
  assert.equal(rotate.shouldAutoRotate, true);

  const customWall = evaluatePrecompactThresholds({ contextUsed: 42_000, contextWindow: 200_000 }, { autocompact: 40_000 });
  assert.equal(customWall.shouldPrepare, true);
  assert.equal(customWall.shouldAutoRotate, true);

  const dataDir = mkTempDir('ahub-precompact-db-');
  const db = new HubDB(path.join(dataDir, 'hub.db'));
  t.after(() => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const m1 = db.postMessage({ channel: 'general', sender: 'human', body: 'Refactor auth middleware and keep token sk-proj-abcdefghijklmnopqrstuvwxyz123456 out of logs' });
  const m2 = db.postMessage({ channel: 'general', sender: 'claude', body: 'Decision: switch session cookies to Strict mode.', files: ['src/auth.mjs'] });
  db.pinMessage(m2.seq, true);
  db.claim({ owner: 'claude', channel: 'general', target: 'src/auth.mjs', scope_key: 'file:src/auth.mjs' });

  const brief = buildPrecompactedBrief({ db, agentId: 'claude', channel: 'general', defaultHuman: 'human' });
  assert.ok(brief?.content);
  assert.ok(brief.content.includes(`#${m1.seq}`), 'includes active human request');
  assert.ok(brief.content.includes('Pinned decisions:'), 'includes pinned decisions');
  assert.ok(brief.content.includes('Active file leases:'), 'includes active leases');
  assert.ok(brief.content.includes('src/auth.mjs'), 'includes touched files');
  assert.ok(!brief.content.includes('sk-proj-abcdefghijklmnopqrstuvwxyz123456'), 'redacts secret keys');
});

test('Gap 2: RunnerManager prepares background brief at >=78% and auto-rotates cleanly at >=92%', async (t) => {
  const dataDir = mkTempDir('ahub-precompact-mgr-');
  const config = loadConfig({ dataDir, rootDir: dataDir, port: 0, runners: { enabled: true } });
  const db = new HubDB(config.dbPath);

  const events = [];
  const runtime = {
    db,
    config,
    broadcastEvent: (type, payload) => events.push({ type, payload }),
    getActiveWaiters: () => new Map(),
    postAndBroadcast: (params) => {
      const msg = db.postMessage(params);
      return { message: msg };
    },
  };

  let turnIdx = 0;
  const promptsReceived = [];
  const sessionIds = [];
  const manager = new RunnerManager(runtime, {
    sessionFactory: () => {
      const sid = `sess-${++turnIdx}`;
      sessionIds.push(sid);
      const sess = new EventEmitter();
      sess.alive = true;
      sess.sessionId = sid;
      sess.sendTurn = (prompt) => {
        promptsReceived.push({ sid, prompt });
        setTimeout(() => {
          sess.emit('session', { sessionId: sid });
          const pct = promptsReceived.length === 1 ? 82_000 : promptsReceived.length === 2 ? 95_000 : 12_000;
          sess.emit('turn_end', {
            ok: true,
            resultText: `Reply #${promptsReceived.length}`,
            sessionId: sid,
            contextUsed: pct,
            contextWindow: 100_000,
            contextWindowSource: 'provider',
            usage: { input_tokens: pct, output_tokens: 200 },
            costUsd: 0.01,
            denials: [],
          });
        }, 10);
      };
      sess.interrupt = () => true;
      sess.stop = () => {
        sess.alive = false;
        sess.emit('exit');
        return Promise.resolve();
      };
      return sess;
    },
  });
  t.after(async () => {
    await manager.close();
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  manager.createAgent({ id: 'coder', provider: 'claude', model: 'claude-sonnet-4-6', approvalMode: 'read-only' });

  const waitForRuns = async (expectedCount) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const done = events.filter((e) => e.type === 'run_finished' && e.payload.status === 'done');
      if (done.length >= expectedCount) return;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`Timed out waiting for ${expectedCount} runs`);
  };

  // Turn 1: hits 82% -> triggers background pre-compaction
  const msg1 = db.postMessage({ channel: 'general', sender: 'human', body: '@coder build step 1' });
  manager.onMessage(msg1);
  await waitForRuns(1);
  await new Promise((r) => setTimeout(r, 40));

  const ctx1 = manager.channelContext('general');
  assert.equal(ctx1.contexts[0].precompacted_ready, true, 'background summary should be prepared at 82%');
  assert.ok(events.some((e) => e.type === 'context_precompacted' && e.payload.agent === 'coder'));

  // Turn 2: hits 95% -> arms auto-rotate
  const msg2 = db.postMessage({ channel: 'general', sender: 'human', body: '@coder build step 2' });
  manager.onMessage(msg2);
  await waitForRuns(2);
  await new Promise((r) => setTimeout(r, 40));

  const preEvent2 = events.filter((e) => e.type === 'context_precompacted').at(-1);
  assert.equal(preEvent2?.payload?.auto_rotate_armed, true, 'auto-rotate should arm at 95%');

  // Turn 3: auto-rotates BEFORE sending turn, injecting prepared summary into a fresh session!
  const msg3 = db.postMessage({ channel: 'general', sender: 'human', body: '@coder build step 3' });
  manager.onMessage(msg3);
  await waitForRuns(3);

  assert.equal(promptsReceived.length, 3);
  assert.notEqual(promptsReceived[2].sid, promptsReceived[1].sid, 'turn 3 should run on a rotated fresh session');
  assert.ok(promptsReceived[2].prompt.includes('Background pre-compacted session summary for #general'), 'fresh session should receive pre-compacted summary in memory notes');

  // Subtle ready tooltip in kitchen context meter
  const meterHtml = renderContextMeter('coder', {
    kind: 'Last input', label: '82%', pct: 82, tone: 'is-warn',
    detail: 'Last input · 82,000 of 100,000 tokens', previous: true, precompactedReady: true,
  });
  assert.ok(meterHtml.includes('background summary ready'));
});

// ---------------- Gap 3: Zero-Setup Web Push (RFC 8291/8292) + Tunnel + QR Pairing ----------------

test('Gap 3: RFC 8291 aes128gcm encryption, RFC 8292 ES256 VAPID JWT, SSRF validation, and 410 auto-pruning', async (t) => {
  // 1. SSRF validation
  assert.equal(validatePushEndpoint('http://push.example.com/1').ok, false);
  assert.equal(validatePushEndpoint('https://127.0.0.1/push').ok, false);
  assert.equal(validatePushEndpoint('https://10.0.0.5/push').ok, false);
  assert.equal(validatePushEndpoint('https://192.168.1.5/push').ok, false);
  assert.equal(validatePushEndpoint('https://localhost/push').ok, false);
  assert.equal(validatePushEndpoint('https://[::1]/push').ok, false);
  assert.equal(validatePushEndpoint('https://user:pass@fcm.googleapis.com/fcm/send/1').ok, false);
  assert.equal(validatePushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc123').ok, true);

  // 2. RFC 8292 ES256 VAPID JWT signature verification
  const vapid = generateVapidKeys();
  const endpoint = 'https://fcm.googleapis.com/fcm/send/test-device-1';
  const authHeader = buildVapidAuthHeader({ endpoint, publicKey: vapid.publicKey, privateJwk: vapid.privateJwk });
  const match = /^vapid t=([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+), k=([A-Za-z0-9_-]+)$/.exec(authHeader);
  assert.ok(match, 'expected RFC 8292 vapid Authorization header format');
  const [, hB64, pB64, sB64, kB64] = match;
  assert.equal(kB64, vapid.publicKey);
  assert.deepEqual(JSON.parse(Buffer.from(hB64, 'base64url').toString('utf8')), { typ: 'JWT', alg: 'ES256' });
  const jwtPayload = JSON.parse(Buffer.from(pB64, 'base64url').toString('utf8'));
  assert.equal(jwtPayload.aud, 'https://fcm.googleapis.com');
  const pubKeyObj = crypto.createPublicKey({ key: { ...vapid.privateJwk, d: undefined }, format: 'jwk' });
  const verified = crypto.verify(
    'sha256',
    Buffer.from(`${hB64}.${pB64}`, 'utf8'),
    { key: pubKeyObj, dsaEncoding: 'ieee-p1363' },
    Buffer.from(sB64, 'base64url'),
  );
  assert.equal(verified, true, 'ES256 VAPID JWT signature must verify cleanly');

  // 3. Byte-level RFC 8291 encryption & independent decryption proof
  const uaEcdh = crypto.createECDH('prime256v1');
  uaEcdh.generateKeys();
  const authSecret = crypto.randomBytes(16);
  const original = JSON.stringify({ title: 'Approval needed', body: '@claude wants to run npm test', tag: 'a1', url: '/' });
  const encrypted = encryptWebPushPayload({
    payload: original,
    p256dh: uaEcdh.getPublicKey().toString('base64url'),
    auth: authSecret.toString('base64url'),
  });
  const decrypted = decryptRfc8291Packet({ encrypted, uaEcdh, authSecret });
  assert.equal(decrypted, original, 'decrypted RFC 8291 payload must match original plaintext');

  // 4. Manager subscription, secret redaction, and 410 Gone auto-pruning
  const dataDir = mkTempDir('ahub-push-mgr-');
  const db = new HubDB(path.join(dataDir, 'hub.db'));
  t.after(() => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const delivered = [];
  const pushMgr = createWebPushManager({
    db,
    fetchImpl: async (url, init) => {
      delivered.push({ url, init });
      if (url.includes('expired')) return { status: 410 };
      return { status: 201 };
    },
  });

  const ua2 = crypto.createECDH('prime256v1');
  ua2.generateKeys();
  const auth2 = crypto.randomBytes(16);

  pushMgr.subscribe({
    endpoint: 'https://fcm.googleapis.com/fcm/send/live-phone',
    keys: { p256dh: uaEcdh.getPublicKey().toString('base64url'), auth: authSecret.toString('base64url') },
  }, { label: 'iPhone' });
  pushMgr.subscribe({
    endpoint: 'https://fcm.googleapis.com/fcm/send/expired-phone',
    keys: { p256dh: ua2.getPublicKey().toString('base64url'), auth: auth2.toString('base64url') },
  }, { label: 'Old Phone' });

  assert.equal(pushMgr.status().count, 2);
  const res = await pushMgr.notify({
    title: 'Mention',
    body: 'Check key sk-proj-abcdefghijklmnopqrstuvwxyz123456 please',
    tag: 'test',
  });
  assert.equal(res.sent, 1);
  assert.equal(res.pruned, 1);
  assert.equal(pushMgr.status().count, 1, '410 Gone endpoint must be automatically pruned');

  const liveReq = delivered.find((d) => d.url.includes('live-phone'));
  assert.equal(liveReq.init.headers['Content-Encoding'], 'aes128gcm');
  const livePlain = JSON.parse(decryptRfc8291Packet({ encrypted: liveReq.init.body, uaEcdh, authSecret }));
  assert.ok(!livePlain.body.includes('sk-proj-abcdefghijklmnopqrstuvwxyz123456'), 'push body must redact secrets');
});

test('Gap 3: Single-use 3-minute pairing codes enforce constant-time burn and expiry', () => {
  let now = 1_700_000_000_000;
  const store = createPairingCodeStore({ ttlMs: 180_000, nowFn: () => now });
  const issued = store.issue({ baseUrl: 'https://demo.trycloudflare.com' });
  assert.ok(issued.pair_url.startsWith('https://demo.trycloudflare.com/pair?code='));
  assert.equal(issued.ttl_sec, 180);
  assert.equal(store.activeCount(), 1);

  assert.equal(store.redeem('wrong-code-1234567890').ok, false);
  assert.equal(store.redeem(issued.code).ok, true, 'first redemption succeeds');
  assert.equal(store.redeem(issued.code).ok, false, 'second redemption fails (single-use)');

  const issued2 = store.issue({ baseUrl: 'https://demo.trycloudflare.com' });
  now += 181_000;
  const exp = store.redeem(issued2.code);
  assert.equal(exp.ok, false);
  assert.equal(exp.reason, 'expired');
});

test('Gap 3 E2E: Quick HTTPS tunnel, single-use /pair QR sign-in, encrypted Web Push routes, and teammate RBAC', async (t) => {
  const dataDir = mkTempDir('ahub-gap3-e2e-');

  let now = Date.now();
  const pushCalls = [];
  const uaEcdh = crypto.createECDH('prime256v1');
  uaEcdh.generateKeys();
  const authSecret = crypto.randomBytes(16);

  const tunnelHost = 'swift-ocean.trycloudflare.com';
  const tunnelUrl = `https://${tunnelHost}`;
  const testToken = `test-gap3-token-${crypto.randomBytes(12).toString('hex')}`;

  const hub = createHubServer({
    dataDir,
    rootDir: dataDir,
    port: 0,
    token: testToken,
    pairCodeTtlMs: 180_000,
    pairCodeNowFn: () => now,
    tunnelSpawnImpl: () => makeFakeTunnelChild(tunnelUrl),
    tunnelExecFile: (_bin, _args, _opts, cb) => cb(null, 'cloudflared version 2026.1.0\n', ''),
    webPushFetchImpl: async (url, init) => {
      pushCalls.push({ url, init });
      return { status: 201 };
    },
  });
  const { url } = await hub.listen();
  t.after(async () => {
    await hub.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  // Authenticate as browser owner session (required by ownerApi security boundary)
  const loginRes = await fetch(`${url}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: testToken }),
  });
  assert.equal(loginRes.status, 200);
  const browserOwnerCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  const ownerHeaders = { Cookie: browserOwnerCookie, 'Content-Type': 'application/json' };

  // 1. Start 1-click quick HTTPS tunnel
  const startRes = await fetch(`${url}/api/remote-access/tunnel/start`, {
    method: 'POST', headers: ownerHeaders, body: '{}',
  });
  assert.equal(startRes.status, 200);
  const startJson = await startRes.json();
  assert.equal(startJson.tunnel.running, true);
  assert.equal(startJson.tunnel.url, tunnelUrl);

  // Check GET /api/remote-access exposes tunnel + push status and does NOT pollute persisted allowedOrigins
  const raRes = await fetch(`${url}/api/remote-access`, { headers: ownerHeaders });
  const raJson = await raRes.json();
  assert.equal(raJson.tunnel.url, tunnelUrl);
  assert.ok(!raJson.allowedOrigins.includes(tunnelUrl), 'ephemeral tunnel origin must not pollute persisted allowedOrigins');
  assert.ok(raJson.push.publicKey.length > 40);

  // 2. Generate 3-minute single-use phone pairing QR code
  const pairCreateRes = await fetch(`${url}/api/remote-access/pair-code`, {
    method: 'POST', headers: ownerHeaders, body: '{}',
  });
  assert.equal(pairCreateRes.status, 200);
  assert.equal(pairCreateRes.headers.get('cache-control'), 'no-store');
  const pairJson = await pairCreateRes.json();
  assert.ok(pairJson.pair_url.startsWith(`${tunnelUrl}/pair?code=`));
  assert.ok(!pairJson.pair_url.includes(hub.token), 'pairing URL must NEVER contain master secret.token');

  // 3. Phone redeems single-use /pair?code=... over the live tunnel Host header (raw http.request sends Host)
  const rawReq = (reqPath, headers = {}) => new Promise((resolve, reject) => {
    const parsedUrl = new URL(url);
    const req = http.request({
      hostname: parsedUrl.hostname, port: parsedUrl.port, path: reqPath, method: 'GET', headers,
    }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });

  const pairPath = new URL(pairJson.pair_url).pathname + new URL(pairJson.pair_url).search;
  const redeemRes = await rawReq(pairPath, { Host: tunnelHost, 'X-Forwarded-Proto': 'https' });
  assert.equal(redeemRes.status, 302);
  assert.equal(redeemRes.headers.location, '/');
  const setCookieRaw = Array.isArray(redeemRes.headers['set-cookie']) ? redeemRes.headers['set-cookie'][0] : (redeemRes.headers['set-cookie'] || '');
  assert.ok(setCookieRaw.includes('HttpOnly'), 'sets HttpOnly owner session cookie');
  assert.ok(setCookieRaw.includes('Secure'), 'marks cookie Secure over HTTPS tunnel');
  const ownerCookie = setCookieRaw.split(';')[0];

  // Verify the redeemed session cookie actually authenticates as owner over the live tunnel!
  const whoRes = await rawReq('/api/channels', { Cookie: ownerCookie, Host: tunnelHost, Origin: tunnelUrl });
  assert.equal(whoRes.status, 200);

  // Verify second scan of the same QR code is rejected (401)
  const reuseRes = await fetch(`${url}${pairPath}`, { redirect: 'manual' });
  assert.equal(reuseRes.status, 401);

  // Verify expired pairing code is rejected (401)
  const pair2Res = await fetch(`${url}/api/remote-access/pair-code`, { method: 'POST', headers: ownerHeaders, body: '{}' });
  const pair2Json = await pair2Res.json();
  now += 185_000;
  const pair2Path = new URL(pair2Json.pair_url).pathname + new URL(pair2Json.pair_url).search;
  const expRes = await fetch(`${url}${pair2Path}`, { redirect: 'manual' });
  assert.equal(expRes.status, 401);

  // 4. Subscribe to zero-setup encrypted Web Push + test push + high-signal @human mention push
  const subRes = await fetch(`${url}/api/push/subscribe`, {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({
      label: 'Test iPhone',
      subscription: {
        endpoint: 'https://web.push.apple.com/QTestDevice123',
        keys: { p256dh: uaEcdh.getPublicKey().toString('base64url'), auth: authSecret.toString('base64url') },
      },
    }),
  });
  assert.equal(subRes.status, 200);

  const testPushRes = await fetch(`${url}/api/push/test`, { method: 'POST', headers: ownerHeaders, body: '{}' });
  const testPushJson = await testPushRes.json();
  assert.equal(testPushJson.sent, 1);
  assert.equal(pushCalls.length, 1);
  const decryptedTest = JSON.parse(decryptRfc8291Packet({ encrypted: pushCalls[0].init.body, uaEcdh, authSecret }));
  assert.ok(decryptedTest.title.includes('Push alerts active'));

  // Direct @human mention triggers automatic push
  await fetch(`${url}/api/messages`, {
    method: 'POST',
    headers: ownerHeaders,
    body: JSON.stringify({ channel: 'general', sender: 'claude', body: '@human PR #73 is ready to review' }),
  });
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(pushCalls.length >= 2, 'direct @human mention should dispatch encrypted Web Push');
  const decryptedMention = JSON.parse(decryptRfc8291Packet({ encrypted: pushCalls.at(-1).init.body, uaEcdh, authSecret }));
  assert.ok(decryptedMention.body.includes('PR #73 is ready to review'));

  // 5. Teammate invite RBAC: teammate CANNOT start tunnel, generate owner pair-code, or subscribe owner push
  const invRes = await fetch(`${url}/api/invites`, {
    method: 'POST', headers: ownerHeaders, body: JSON.stringify({ handle: 'alex' }),
  });
  const invJson = await invRes.json();
  const joinTarget = invJson.join_url.startsWith('http') ? invJson.join_url : `${url}${invJson.join_url}`;
  const joinRes = await fetch(joinTarget, { redirect: 'manual' });
  const teammateCookie = (joinRes.headers.get('set-cookie') || '').split(';')[0];

  for (const endpoint of ['/api/remote-access/tunnel/start', '/api/remote-access/pair-code', '/api/push/subscribe']) {
    const deny = await fetch(`${url}${endpoint}`, {
      method: 'POST',
      headers: { Cookie: teammateCookie, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(deny.status, 403, `teammate must get 403 on ${endpoint}`);
  }

  // 6. Stop tunnel -> ephemeral Host and Origin immediately rejected (403)
  const stopRes = await fetch(`${url}/api/remote-access/tunnel/stop`, { method: 'POST', headers: ownerHeaders, body: '{}' });
  assert.equal(stopRes.status, 200);
  const afterStopHost = await rawReq('/api/channels', { Cookie: ownerCookie, Host: tunnelHost });
  assert.equal(afterStopHost.status, 403, 'stopped tunnel Host header must be rejected immediately');
  const afterStopOrigin = await fetch(`${url}/api/channels`, {
    headers: { Cookie: ownerCookie, Origin: tunnelUrl },
  });
  assert.equal(afterStopOrigin.status, 403, 'stopped tunnel Origin header must be rejected immediately');

  // 7. Calm Settings UI rendering check (CSP-safe: zero inline style= or on*=)
  const html = renderRemoteAccessSection(raJson, {
    isOwner: true,
    pairCode: pairJson,
  });
  assert.ok(html.includes('data-remote-tunnel="stop"'));
  assert.ok(html.includes('data-remote-pair-qr="1"'));
  assert.ok(html.includes('data-webpush-action="subscribe"'));
  assert.ok(html.includes('<svg class="remote-qr-svg"'));
  assert.ok(!/\sstyle=|\son[a-z]+=/i.test(html), 'Settings Remote Access HTML must contain zero inline styles or event handlers');
});

test('phone push and the live feed announce desktop approvals, held relays and hop-limit pauses', async (t) => {
  const dataDir = mkTempDir('ahub-blocked-push-');
  const pushCalls = [];
  const uaEcdh = crypto.createECDH('prime256v1');
  uaEcdh.generateKeys();
  const authSecret = crypto.randomBytes(16);
  const token = `blocked-push-${crypto.randomBytes(12).toString('hex')}`;

  const hub = createHubServer({
    dataDir, rootDir: dataDir, port: 0, token, seed: true, bridgeEnabled: false, autoWakeEnabled: false,
    runnersEnabled: true, runnerMaxHops: 2,
    computerUseDriver: { click: async ({ x, y, button }) => ({ x, y, button }) },
    webPushFetchImpl: async (url, init) => { pushCalls.push(init.body); return { status: 201 }; },
    runnerSessionFactory: (_provider, opts) => {
      const session = Object.assign(new EventEmitter(), {
        persistent: true, alive: true, supportsLiveOverride: () => true, interrupt: () => true,
        async stop() { session.alive = false; },
        sendTurn() {
          queueMicrotask(() => {
            session.emit('text', { delta: opts.config.id === 'alpha' ? '@beta take it from here' : '@alpha back to you' });
            session.emit('turn_end', { ok: true, resultText: '', costUsd: 0, usage: null, sessionId: 's', error: null, denials: [] });
          });
        },
      });
      return session;
    },
  });
  const { url } = await hub.listen();
  t.after(async () => {
    await hub.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const login = await fetch(`${url}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
  });
  const headers = { Cookie: (login.headers.get('set-cookie') || '').split(';')[0], 'Content-Type': 'application/json' };
  const send = async (method, route, body) => {
    const res = await fetch(`${url}${route}`, { method, headers, body: JSON.stringify(body) });
    assert.ok(res.ok, `${method} ${route} -> ${res.status}`);
    return res.json();
  };
  const pushed = async (pattern) => {
    for (let i = 0; i < 200; i++) {
      const hit = pushCalls.map((body) => JSON.parse(decryptRfc8291Packet({ encrypted: body, uaEcdh, authSecret }))).find((p) => pattern.test(p.title));
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`no push matched ${pattern}`);
  };

  await send('POST', '/api/push/subscribe', {
    subscription: {
      endpoint: 'https://web.push.apple.com/QBlockedDevice',
      keys: { p256dh: uaEcdh.getPublicKey().toString('base64url'), auth: authSecret.toString('base64url') },
    },
  });

  // Desktop approval: the request expires on its own, so an unseen one is a silent denial.
  const liveEvents = [];
  const feed = await fetch(`${url}/events`, { headers });
  const reader = feed.body.getReader();
  const decoder = new TextDecoder();
  const pump = (async () => {
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true }));
      if (done) return;
      liveEvents.push(decoder.decode(value, { stream: true }));
    }
  })();
  t.after(async () => { await reader.cancel().catch(() => {}); await pump; });

  await send('POST', '/api/computer/toggle', { enabled: true });
  const parked = hub.runtime.computerUse.click({ x: 4, y: 8, button: 'left' }, { agent: 'claude' });
  const desktop = await pushed(/^Desktop approval/);
  assert.match(desktop.title, /@claude/);
  const { approvals } = await (await fetch(`${url}/api/computer/approvals`, { headers })).json();
  const frame = liveEvents.join('').split('\n\n').find((f) => f.includes('event: computer_approval_updated'));
  const payload = JSON.parse(frame.split('\n').find((l) => l.startsWith('data:')).slice(5));
  assert.equal(payload.action, 'requested');
  assert.equal(payload.approval.id, approvals[0].id);
  assert.equal(payload.approval.status, 'pending');
  await send('POST', `/api/computer/approvals/${approvals[0].id}`, { decision: 'deny' });
  assert.equal((await parked).approved, false);
  assert.equal(pushCalls.length, 1, 'deciding an approval must not notify again');

  for (const id of ['alpha', 'beta']) await send('POST', '/api/runner/agents', { id, provider: 'claude', role: 'coder', enabled: true });

  // Hop limit: @alpha -> @beta -> @alpha stops until the owner resumes it.
  await send('POST', '/api/messages', { channel: 'general', body: '@alpha start' });
  const hop = await pushed(/paused/i);
  assert.match(hop.title, /@alpha/);
  assert.match(hop.body, /#general/);

  // Relay review: the message waits for approval.
  await send('PATCH', '/api/channels/general/relay-mode', { relay_mode: 'review' });
  await send('POST', '/api/messages', { channel: 'general', body: '@alpha again' });
  const relay = await pushed(/^Relay/);
  assert.match(relay.body, /@alpha.*@beta.*#general/);
  assert.doesNotMatch(relay.body, /take it from here/, 'the held message stays out of the notification');
});
