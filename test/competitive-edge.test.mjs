import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { validateBrowserUrl } from '../src/browser-cdp.mjs';
import { buildKeepAwakeCommand, createKeepAwake } from '../src/keep-awake.mjs';
import { encodeQrMatrix, renderQrSvg } from '../src/public/assets/qr.js';
import { renderRemoteAccessSection } from '../src/public/assets/settings.js';
import {
  computeComposerQuotaWarnings,
  partitionFoldableHandoffs,
  renderComposerQuotaStrip,
  renderMessageFeed,
  renderRamGuardBody,
} from '../src/public/assets/views.js';
import { createHubServer } from '../src/server.mjs';
import { Keychain, memoryBackend } from '../src/runners/keychain.mjs';

const TOKEN = 'ahub_test_edge_token_0123456789abcdef0123456789abcdef';

test('validateBrowserUrl blocks Hub self-loopback and CDP debugger ports while allowing normal dev servers', () => {
  assert.throws(
    () => validateBrowserUrl('http://127.0.0.1:18790/health', { blockedPorts: [18790, 9222] }),
    /Blocked loopback port 18790/,
  );
  assert.throws(
    () => validateBrowserUrl('http://localhost:9222/json/list', { blockedPorts: [18790, 9222] }),
    /Blocked loopback port 9222/,
  );
  assert.throws(
    () => validateBrowserUrl('http://[::1]:18790/api/messages', { blockedPorts: [18790] }),
    /Blocked loopback port 18790/,
  );
  assert.equal(
    validateBrowserUrl('http://127.0.0.1:3000/app', { blockedPorts: [18790, 9222] }),
    'http://127.0.0.1:3000/app',
  );
});

test('createKeepAwake holds OS sleep lock only while enabled and active, releases on idle/close, and handles ENOENT', () => {
  assert.equal(buildKeepAwakeCommand('darwin', 1234).bin, 'caffeinate');
  assert.equal(buildKeepAwakeCommand('win32', 1234).bin, 'powershell.exe');
  assert.equal(buildKeepAwakeCommand('linux', 1234).bin, 'systemd-inhibit');
  assert.equal(buildKeepAwakeCommand('aix', 1234), null);

  const spawned = [];
  let active = 0;
  const mockSpawn = (bin, args, opts) => {
    const proc = new EventEmitter();
    proc.killed = false;
    proc.stdinEnded = false;
    proc.stdin = { end: () => { proc.stdinEnded = true; } };
    proc.kill = () => { proc.killed = true; proc.emit('exit', 0); };
    proc.unref = () => {};
    spawned.push({ bin, args, opts, proc });
    return proc;
  };

  const ka = createKeepAwake({
    runner: { liveRuns: () => Array.from({ length: active }, (_, i) => ({ run_id: `r${i}` })) },
    enabled: false,
    platform: 'linux',
    spawnImpl: mockSpawn,
  });

  // Disabled with active runs -> never spawns
  active = 2;
  assert.equal(ka.sync().holding, false);
  assert.equal(spawned.length, 0);

  // Enabled with 0 runs -> armed, does NOT spawn
  active = 0;
  assert.equal(ka.setEnabled(true).holding, false);
  assert.equal(spawned.length, 0);

  // Run starts -> acquires OS sleep lock silently
  active = 1;
  assert.equal(ka.sync().holding, true);
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].opts.windowsHide, true);

  // Runs finish -> immediately releases lock
  active = 0;
  assert.equal(ka.sync().holding, false);
  assert.equal(spawned[0].proc.stdinEnded, true);
  assert.equal(spawned[0].proc.killed, true);

  // Missing binary (ENOENT) degrades cleanly without crashing
  active = 1;
  ka.sync();
  assert.equal(spawned.length, 2);
  spawned[1].proc.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
  assert.equal(ka.status().supported, false);
  assert.equal(ka.status().holding, false);
  ka.close();
});

test('partitionFoldableHandoffs folds intermediate multi-AI chains without hiding 1-on-1 replies, alerts, or the latest message', () => {
  const mk = (seq, sender, extra = {}) => ({
    seq,
    sender,
    channel: 'feature-x',
    kind: 'chat',
    body: `Message ${seq}`,
    mentions: [],
    created_at: `2026-12-20T02:00:0${seq}Z`,
    meta: {},
    ...extra,
  });

  // 1) Multi-AI squad chain: architect -> builder -> reviewer, followed by reviewer's human sign-off
  const squad = [
    mk(1, 'human', { body: '@architect build feature X', mentions: ['architect'] }),
    mk(2, 'architect', { body: 'Plan posted @builder', mentions: ['builder'] }),
    mk(3, 'builder', { body: 'Implemented @reviewer', mentions: ['reviewer'] }),
    mk(4, 'reviewer', { body: 'One fix needed @builder', mentions: ['builder'] }),
    mk(5, 'builder', { body: 'Patched and green @human', mentions: ['human'] }),
  ];
  const folded = partitionFoldableHandoffs(squad, { defaultHuman: 'human', enabled: true, expandedKeys: new Set() });
  assert.equal(folded.length, 3);
  assert.equal(folded[0].type, 'msg');
  assert.equal(folded[1].type, 'fold');
  assert.deepEqual(folded[1].messages.map((m) => m.seq), [2, 3, 4]);
  assert.deepEqual(folded[1].senders, ['architect', 'builder', 'reviewer']);
  assert.equal(folded[2].type, 'msg');
  assert.equal(folded[2].msg.seq, 5);

  // 2) Plain alternating AI updates with no @mention/handoff signal are NEVER folded
  const plainUpdates = [mk(1, 'writer'), mk(2, 'editor'), mk(3, 'writer'), mk(4, 'editor')];
  assert.equal(partitionFoldableHandoffs(plainUpdates, { defaultHuman: 'human', enabled: true }).every((s) => s.type === 'msg'), true);

  // 3) Single AI posting 3 back-to-back updates in a 1-on-1 room is NEVER folded
  const solo = [mk(1, 'human'), mk(2, 'claude', { mentions: ['codex'] }), mk(3, 'claude', { mentions: ['codex'] }), mk(4, 'claude')];
  const soloRes = partitionFoldableHandoffs(solo, { defaultHuman: 'human', enabled: true });
  assert.equal(soloRes.every((s) => s.type === 'msg'), true);

  // 4) Pinned or alert messages break the fold so critical notices stay visible
  const withAlert = [
    mk(1, 'human'),
    mk(2, 'architect', { mentions: ['builder'] }),
    mk(3, 'builder', { kind: 'alert', mentions: ['reviewer'] }),
    mk(4, 'reviewer', { mentions: ['builder'] }),
    mk(5, 'human'),
  ];
  assert.equal(partitionFoldableHandoffs(withAlert, { defaultHuman: 'human', enabled: true }).every((s) => s.type === 'msg'), true);

  // 4) renderMessageFeed renders crisp CSP-safe fold bar and expands cleanly when toggled
  const baseState = {
    channel: 'feature-x',
    channels: [{ name: 'feature-x', display_name: 'feature-x' }],
    agents: [{ id: 'architect' }, { id: 'builder' }, { id: 'reviewer' }],
    publicConfig: { defaultHuman: 'human' },
    foldHandoffs: true,
    expandedHandoffGroups: new Set(),
  };
  const htmlCollapsed = renderMessageFeed(squad, baseState);
  assert.match(htmlCollapsed, /3 agent handoff steps/);
  assert.match(htmlCollapsed, /data-toggle-handoff-fold="2-4"/);
  assert.doesNotMatch(htmlCollapsed, /Plan posted/);
  assert.match(htmlCollapsed, /Patched and green/);
  assert.doesNotMatch(htmlCollapsed, /\sstyle="/i);

  baseState.expandedHandoffGroups.add('2-4');
  const htmlExpanded = renderMessageFeed(squad, baseState);
  assert.match(htmlExpanded, /Plan posted/);
  assert.match(htmlExpanded, />Hide</);
});

test('computeComposerQuotaWarnings stays silent when healthy and warns with 1-click Hand off when near/at limit', () => {
  const healthy = computeComposerQuotaWarnings({
    recipientIds: ['claude'],
    managed: { claude: { config: { dailyBudgetUsd: 10 }, todayUsd: 2.1, budgetPaused: false, authPaused: false } },
    usageWindows: { windows: { five_hour: { budget_pct: 30 } } },
  });
  assert.deepEqual(healthy, []);
  assert.equal(renderComposerQuotaStrip(healthy), '');

  const warned = computeComposerQuotaWarnings({
    recipientIds: ['claude', 'codex'],
    managed: {
      claude: { config: { dailyBudgetUsd: 10 }, todayUsd: 9.2, budgetPaused: false, authPaused: false },
      codex: { config: { dailyBudgetUsd: 5 }, todayUsd: 5, budgetPaused: true, authPaused: false },
    },
    usageWindows: { windows: { five_hour: { budget_pct: 91, resets_in_label: 'resets in 25m' } } },
  });
  assert.equal(warned.length, 3);
  const html = renderComposerQuotaStrip(warned);
  assert.match(html, /notify-quota-strip is-crit/);
  assert.match(html, /@claude at 92% of \$10\.00 daily budget/);
  assert.match(html, /@codex is paused/);
  assert.match(html, /5h workspace window at 91% · resets in 25m/);
  assert.match(html, /data-quota-handoff="claude"/);
  assert.doesNotMatch(html, /\sstyle="/i);
});

test('local QR code encoder produces valid ISO matrix and CSP-safe SVG inside Remote Access settings', () => {
  const lan = encodeQrMatrix('http://192.168.1.42:18790');
  assert.ok(lan && lan.version >= 1 && lan.size === lan.version * 4 + 17);
  // Check top-left 7x7 finder corners and dark module (size - 8, 8)
  assert.equal(lan.modules[0][0], 1);
  assert.equal(lan.modules[0][6], 1);
  assert.equal(lan.modules[3][3], 1);
  assert.equal(lan.modules[1][1], 0);
  assert.equal(lan.modules[lan.size - 8][8], 1);

  const longTs = encodeQrMatrix('https://workstation.tail1a2b3.ts.net/join?invite=ahub_inv_0123456789abcdef0123456789abcdef');
  assert.ok(longTs && longTs.version >= 4 && longTs.version <= 10);

  const svg = renderQrSvg('https://workstation.tail1a2b3.ts.net', { label: 'Scan <test>' });
  assert.match(svg, /^<svg class="remote-qr-svg" viewBox="0 0 \d+ \d+"/);
  assert.match(svg, /aria-label="Scan &lt;test&gt;"/);
  assert.match(svg, /<rect class="qr-bg"/);
  assert.match(svg, /<path class="qr-fg" d="M/);
  assert.doesNotMatch(svg, /\sstyle="/i);

  const remoteHtml = renderRemoteAccessSection({
    port: 18790,
    lanUrls: ['http://192.168.1.42:18790'],
    tailscale: { installed: true, running: true, httpsUrl: 'https://pc.tail123.ts.net' },
  });
  assert.match(remoteHtml, /remote-qr-details/);
  assert.match(remoteHtml, /remote-qr-svg/);
  assert.doesNotMatch(remoteHtml, /\sstyle="/i);

  const loopbackOnlyHtml = renderRemoteAccessSection({ port: 18790, lanUrls: [], tailscale: { installed: false, running: false } });
  assert.doesNotMatch(loopbackOnlyHtml, /remote-qr-svg/);
});

test('HTTP server blocks browser preview against its own port and persists Keep-Awake via /api/system/ram/config', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-edge-'));
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    token: TOKEN,
    seed: false,
    writePidFile: false,
    rootDir: root,
    homeDir: root,
    setupHomeDir: root,
    dataDir: path.join(root, 'data'),
    configPath: path.join(root, 'hub.config.json'),
    skillsHomeDir: root,
    includeExternalSkills: false,
    autoWakeEnabled: false,
    runnersEnabled: false,
    bridgeEnabled: false,
    automationsAutoStart: false,
    keepAwakePlatform: 'linux',
    keepAwakeSpawnImpl: () => {
      const p = new EventEmitter();
      p.stdin = { end: () => {} };
      p.kill = () => {};
      p.unref = () => {};
      return p;
    },
    secretKeychain: new Keychain({ backend: memoryBackend() }),
  });
  t.after(async () => {
    try { await hub.close(); }
    finally {
      try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 60 }); }
      catch { /* best effort */ }
    }
  });
  const { url, port } = await hub.listen();
  const loginRes = await fetch(`${url}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: TOKEN }),
  });
  assert.equal(loginRes.status, 200);
  const ownerCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  const hdr = { Cookie: ownerCookie, 'Content-Type': 'application/json' };

  // 1) Browser preview refuses navigating to Agent Hub's own HTTP port
  const selfOpen = await fetch(`${url}/api/browser/open`, {
    method: 'POST',
    headers: hdr,
    body: JSON.stringify({ url: `http://127.0.0.1:${port}/health` }),
  });
  assert.equal(selfOpen.status, 400);
  const selfBody = await selfOpen.json();
  assert.match(String(selfBody.error || ''), /Blocked loopback port/);

  // 2) RAM endpoint exposes keep_awake status and PATCH toggles + persists it
  const ram0 = await (await fetch(`${url}/api/system/ram`, { headers: { Cookie: ownerCookie } })).json();
  assert.equal(ram0.keep_awake.enabled, false);
  assert.equal(ram0.keep_awake.holding, false);

  const patchBad = await fetch(`${url}/api/system/ram/config`, {
    method: 'PATCH',
    headers: hdr,
    body: JSON.stringify({ keep_awake: 'yes' }),
  });
  assert.equal(patchBad.status, 400);

  const patchOk = await fetch(`${url}/api/system/ram/config`, {
    method: 'PATCH',
    headers: hdr,
    body: JSON.stringify({ keep_awake: true }),
  });
  assert.equal(patchOk.status, 200);
  const patchData = await patchOk.json();
  assert.equal(patchData.keep_awake.enabled, true);
  assert.equal(hub.db.getHubSettings().keepAwake, true);

  // 3) RAM dialog renderer includes Keep-Awake toggle safely
  const ramHtml = renderRamGuardBody(patchData.snapshot);
  assert.match(ramHtml, /id="ramKeepAwakeToggle"/);
  assert.match(ramHtml, /Armed · auto-holds on run/);
  assert.doesNotMatch(ramHtml, /\sstyle="/i);
});
