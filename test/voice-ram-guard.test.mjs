import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  classifyPressure,
  createRamGuard,
  normalizeRamMode,
  parseLinuxMeminfo,
  parseMacVmStat,
  sumProcessTreeBytes,
} from '../src/ram-guard.mjs';
import { createHubServer } from '../src/server.mjs';
import {
  applyVoicePostProcess,
  composeVoiceDraft,
  formatAliasLines,
  loadVoicePrefs,
  matchesPttKeyDown,
  matchesPttKeyUp,
  parseAliasLines,
  saveVoicePrefs,
} from '../src/public/assets/voice.js';
import { CUE_COOLDOWNS_MS, playCue, resetCueCooldowns } from '../src/public/assets/sound.js';
import { matchSlashCommands, parseSlashCommand } from '../src/public/assets/slash.js';
import { formatBytesCompact, formatSignedBytesDelta, renderRamGuardBody } from '../src/public/assets/views.js';

test('RAM Guard pure classifiers and OS parsers', () => {
  assert.equal(normalizeRamMode('ECO'), 'eco');
  assert.equal(normalizeRamMode('bogus'), 'balanced');

  assert.deepEqual(classifyPressure({ physicalUsedPct: 65, commitUsedPct: 72, commitEnforced: true }), {
    level: 'healthy', effective_pct: 72, driver: 'commit',
  });
  assert.deepEqual(classifyPressure({ physicalUsedPct: 65, commitUsedPct: 92, commitEnforced: false }), {
    level: 'healthy', effective_pct: 65, driver: 'physical',
  });
  assert.deepEqual(classifyPressure({ physicalUsedPct: 70, commitUsedPct: 91.4, commitEnforced: true }), {
    level: 'high', effective_pct: 91.4, driver: 'commit',
  });
  assert.deepEqual(classifyPressure({ physicalUsedPct: 50, cgroupUsedPct: 96 }), {
    level: 'critical', effective_pct: 96, driver: 'cgroup',
  });

  const linux = parseLinuxMeminfo([
    'MemTotal:       16777216 kB',
    'MemFree:         2097152 kB',
    'MemAvailable:    4194304 kB',
    'CommitLimit:    20971520 kB',
    'Committed_AS:   10485760 kB',
  ].join('\n'));
  assert.equal(linux.physical.used_pct, 75);
  assert.equal(linux.commit.used_pct, 50);

  const mac = parseMacVmStat(
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 10000.\nPages inactive: 20000.\nPages speculative: 2768.\n',
    2 * 1024 ** 3,
  );
  assert.equal(mac.available_bytes, 32768 * 16384);
  assert.equal(mac.used_pct, 75);

  const tree = sumProcessTreeBytes([
    { pid: 100, ppid: 1, rss_bytes: 50_000, private_bytes: 40_000, started_ms: 1000 },
    { pid: 200, ppid: 100, rss_bytes: 30_000, private_bytes: 25_000, started_ms: 1200 },
    { pid: 300, ppid: 200, rss_bytes: 20_000, private_bytes: 15_000, started_ms: 1300 },
    // Stale parent reuse: started before pid 100 -> must NOT be counted
    { pid: 400, ppid: 100, rss_bytes: 999_999, private_bytes: 999_999, started_ms: 500 },
  ], 100);
  assert.deepEqual(tree, { process_count: 3, rss_bytes: 100_000, private_bytes: 80_000 });
});

test('RAM Guard adaptive policy hibernates idle sessions, throttles swarms, and protects active runs', async () => {
  let physPct = 60;
  let browserRunning = true;
  let browserBusy = false;
  let shrinkCalls = 0;
  const hibernatedCalls = [];
  const policyLog = [];
  const sessions = [
    { agent_id: 'claude', channel: 'general', provider: 'claude', pid: 101, busy: true, persistent: true, resumable: true, idle_ms: 0, pending_approvals: 0 },
    { agent_id: 'codex', channel: 'old-room', provider: 'codex', pid: 102, busy: false, persistent: true, resumable: true, idle_ms: 20 * 60_000, pending_approvals: 0 },
  ];

  const mockRunner = {
    getSessionFootprintInventory: () => sessions.map((s) => ({ ...s })),
    hibernateIdleSessions: async ({ idleMs, maxWarmPerAgent }) => {
      hibernatedCalls.push({ idleMs, maxWarmPerAgent });
      let removed = 0;
      for (let i = sessions.length - 1; i >= 0; i--) {
        const s = sessions[i];
        if (!s.busy && (s.idle_ms >= idleMs || maxWarmPerAgent === 0)) {
          sessions.splice(i, 1);
          removed += 1;
        }
      }
      return { ok: true, hibernated: removed };
    },
    setMemoryPressurePolicy: (p) => policyLog.push(p),
  };
  const mockBrowser = {
    status: () => ({ running: browserRunning }),
    getPid: () => (browserRunning ? 202 : null),
    isBusy: () => browserBusy,
    closeIfIdle: async () => {
      if (!browserRunning || browserBusy) return { ok: true, closed: false };
      browserRunning = false;
      return { ok: true, closed: true };
    },
  };
  const mockDb = { shrinkMemory: () => { shrinkCalls += 1; return { ok: true }; } };

  let fakeNow = 1_000_000;
  const guard = createRamGuard({
    runner: mockRunner,
    db: mockDb,
    browserCdp: mockBrowser,
    mode: 'balanced',
    now: () => fakeNow,
    settleMs: 0,
    probeImpl: async () => ({
      physical: { total_bytes: 16 * 1024 ** 3, available_bytes: Math.round((100 - physPct) / 100 * 16 * 1024 ** 3), used_pct: physPct },
      commit: null,
      cgroup: null,
      processes: [
        { pid: 101, ppid: 1, rss_bytes: 200 * 1024 ** 2, private_bytes: 180 * 1024 ** 2, started_ms: 10 },
        { pid: 102, ppid: 1, rss_bytes: 300 * 1024 ** 2, private_bytes: 280 * 1024 ** 2, started_ms: 10 },
        ...(browserRunning ? [{ pid: 202, ppid: 1, rss_bytes: 400 * 1024 ** 2, private_bytes: 380 * 1024 ** 2, started_ms: 10 }] : []),
      ],
      warnings: [],
    }),
  });

  // 1) Healthy: hibernates >15m idle codex, keeps busy claude & keeps browser open
  const r1 = await guard.enforce({ refresh: true });
  assert.equal(r1.actions.length, 1);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].agent_id, 'claude');
  assert.equal(browserRunning, true);

  // 2) High (92%): closes idle browser, shrinks DB, serializes concurrency to 1
  physPct = 92;
  fakeNow += 120_000;
  const r2 = await guard.enforce({ refresh: true });
  assert.equal(browserRunning, false);
  assert.equal(shrinkCalls, 1);
  assert.deepEqual(policyLog.at(-1), { concurrencyCap: 1, paused: false });
  assert.equal(r2.snapshot.policy.concurrency_cap, 1);

  // 3) Critical (96%): pauses new dispatches without killing busy claude
  physPct = 96;
  fakeNow += 120_000;
  const r3 = await guard.enforce({ refresh: true });
  assert.deepEqual(policyLog.at(-1), { concurrencyCap: 1, paused: true });
  assert.equal(r3.snapshot.sessions.length, 1);
  assert.equal(r3.snapshot.sessions[0].busy, true);

  // 4) Recovery (70%): automatically restores parallel dispatch
  physPct = 70;
  fakeNow += 120_000;
  await guard.enforce({ refresh: true });
  assert.deepEqual(policyLog.at(-1), { concurrencyCap: null, paused: false });

  // 5) Manual freeNow protects busy claude and measures before/after
  browserRunning = true;
  sessions.push({ agent_id: 'gemini', channel: 'temp-1', provider: 'gemini', pid: 102, busy: false, persistent: true, resumable: true, idle_ms: 5000, pending_approvals: 0 });
  const freed = await guard.freeNow();
  assert.equal(freed.ok, true);
  assert.equal(freed.hibernated, 1);
  assert.equal(freed.browser_closed, true);
  assert.deepEqual(freed.protected_active_agents, ['claude']);
  assert.ok(freed.delta.managed_rss_delta_bytes < 0);
  assert.ok(freed.delta.browser_rss_delta_bytes < 0);

  // 6) Monitor-only mode disables policy actions
  guard.setConfig({ mode: 'off' });
  physPct = 97;
  const rOff = await guard.enforce({ refresh: true });
  assert.equal(rOff.actions.length, 0);
  assert.equal(rOff.snapshot.mode, 'off');
});

test('Voice PTT, pronunciation aliases, and spoken @agent routing', () => {
  const aliases = parseAliasLines('# comment\nastrid -> @astra\ncode x => @codex\nsonnet ->\n');
  assert.deepEqual(aliases, [
    { from: 'astrid', to: '@astra' },
    { from: 'code x', to: '@codex' },
    { from: 'sonnet', to: '' },
  ]);
  assert.equal(formatAliasLines(aliases), 'astrid -> @astra\ncode x -> @codex\nsonnet -> ');

  assert.equal(
    applyVoicePostProcess('hey astrid fix the crate sonnet please', {
      aliases,
      agentHandles: ['claude', 'codex', 'astra'],
      autoRouteAgents: true,
    }),
    '@astra fix the crate please',
  );
  assert.equal(
    applyVoicePostProcess('Hey claude code check the jump physics', {
      aliases: [],
      agentHandles: ['claude-code', 'codex'],
      autoRouteAgents: true,
    }),
    '@claude-code check the jump physics',
  );
  assert.equal(
    applyVoicePostProcess('everyone check the Roblox build', {
      aliases: [],
      agentHandles: ['claude', 'codex'],
      autoRouteAgents: true,
    }),
    '@all check the Roblox build',
  );
  // Existing @mention or /command is never double-prefixed
  assert.equal(
    applyVoicePostProcess('/stop all', { aliases, agentHandles: ['claude'], autoRouteAgents: true }),
    '/stop all',
  );

  // Leading stripped block-word cleans up stray leading comma
  assert.equal(
    applyVoicePostProcess('sonnet, fix the map', { aliases, agentHandles: ['claude'], autoRouteAgents: true }),
    'fix the map',
  );

  // composeVoiceDraft preserves pre-existing multi-line draft & code blocks untouched
  const multilineBase = 'Error log:\nline 1 with sonnet literal\nline 2\n';
  const composed = composeVoiceDraft(multilineBase, 'hey astrid fix the crate sonnet', {
    aliases,
    agentHandles: ['claude', 'astra'],
    autoRouteAgents: true,
  });
  assert.equal(composed.added, '@astra fix the crate');
  assert.equal(composed.value, 'Error log:\nline 1 with sonnet literal\nline 2\n@astra fix the crate');

  // If utterance contains ONLY a stripped block-word, draft stays untouched and added is empty
  const emptyOnly = composeVoiceDraft('Keep me', 'sonnet', { aliases, agentHandles: ['claude'], autoRouteAgents: true });
  assert.deepEqual(emptyOnly, { value: 'Keep me', added: '' });

  // PTT key matching (Alt+V default, Ctrl+Shift+Space, Alt+Space, Space)
  assert.equal(matchesPttKeyDown({ altKey: true, code: 'KeyV', key: 'v', repeat: false }, 'Alt+V', { isTypingInput: true }), true);
  assert.equal(matchesPttKeyDown({ altKey: true, code: 'KeyV', key: 'v', repeat: true }, 'Alt+V', { isTypingInput: false }), false);
  assert.equal(matchesPttKeyDown({ ctrlKey: true, shiftKey: true, code: 'Space', key: ' ', repeat: false }, 'Ctrl+Shift+Space', { isTypingInput: true }), true);
  assert.equal(matchesPttKeyDown({ altKey: true, code: 'Space', key: ' ', repeat: false }, 'Alt+Space', { isTypingInput: true }), true);
  assert.equal(matchesPttKeyDown({ altKey: false, code: 'Space', key: ' ', repeat: false }, 'Space', { isTypingInput: true }), false);
  assert.equal(matchesPttKeyDown({ altKey: false, code: 'Space', key: ' ', repeat: false }, 'Space', { isTypingInput: false }), true);
  assert.equal(matchesPttKeyUp({ code: 'KeyV', key: 'v' }, 'Alt+V'), true);
  assert.equal(matchesPttKeyUp({ code: 'AltLeft', key: 'Alt' }, 'Alt+V'), true);
  assert.equal(matchesPttKeyUp({ code: 'Space', key: ' ' }, 'Ctrl+Shift+Space'), true);
  assert.equal(matchesPttKeyUp({ code: 'Space', key: ' ' }, 'Alt+Space'), true);

  // Persistence & default pttKey is OS-safe Alt+V
  const store = new Map();
  const mockStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(loadVoicePrefs(mockStorage).pttKey, 'Alt+V');
  const saved = saveVoicePrefs({ mode: 'toggle', pttKey: 'Ctrl+Shift+Space', releaseToSend: true, aliases }, mockStorage);
  assert.equal(saved.mode, 'toggle');
  assert.equal(saved.pttKey, 'Ctrl+Shift+Space');
  assert.equal(saved.releaseToSend, true);
  assert.deepEqual(loadVoicePrefs(mockStorage), saved);
});

test('Coalesced sound cues, /stop all, /ram slash commands, and RAM renderer', () => {
  resetCueCooldowns();
  const storage = { getItem: () => 'on' };
  const origAudio = globalThis.AudioContext;
  let played = 0;
  globalThis.AudioContext = class FakeAudioContext {
    currentTime = 0;
    destination = {};
    createOscillator() {
      return {
        type: 'sine',
        frequency: { setValueAtTime() {} },
        connect() {},
        start() { played += 1; },
        stop() {},
      };
    }
    createGain() {
      return {
        gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
      };
    }
  };
  try {
    assert.equal(playCue('done', { storage, now: 1000 }), true);
    assert.equal(playCue('done', { storage, now: 2000 }), false, 'burst done cues within 5s are coalesced');
    assert.equal(playCue('done', { storage, now: 1000 + CUE_COOLDOWNS_MS.done }), true, 'plays again after cooldown');
    assert.ok(played >= 4);
  } finally {
    globalThis.AudioContext = origAudio;
    resetCueCooldowns();
  }

  assert.deepEqual(parseSlashCommand('/stop all', {}), { command: 'stop', all: true, agentId: null, value: 'all', args: 'all' });
  assert.deepEqual(parseSlashCommand('/ram', {}), { command: 'ram', agentId: null, value: '', args: '' });
  assert.ok(matchSlashCommands('/ra', { simpleMode: true }).some((c) => c.title === '/ram'));

  assert.equal(formatBytesCompact(512 * 1024 ** 2), '512 MiB');
  assert.equal(formatSignedBytesDelta(-128 * 1024 ** 2), '-128 MiB');
  const html = renderRamGuardBody({
    level: 'high',
    effective_pct: 91.5,
    driver: 'commit',
    mode: 'balanced',
    host: {
      physical: { total_bytes: 16 * 1024 ** 3, available_bytes: 3 * 1024 ** 3, used_pct: 81.2 },
      commit: { total_bytes: 20 * 1024 ** 3, available_bytes: 1.7 * 1024 ** 3, used_pct: 91.5, enforced: true },
    },
    hub: { pid: 99, rss_bytes: 80 * 1024 ** 2, heap_used_bytes: 40 * 1024 ** 2 },
    browser: { running: false, busy: false, rss_bytes: 0 },
    sessions: [
      { agent_id: 'claude', channel: 'general', provider: 'claude', busy: true, hibernatable: false, rss_bytes: 256 * 1024 ** 2, private_bytes: 200 * 1024 ** 2, process_count: 2 },
    ],
    totals: { managed_sessions: 1, hibernatable_sessions: 0, managed_rss_bytes: 256 * 1024 ** 2 },
    policy: { concurrency_cap: 1, memory_paused: false, auto_hibernated_total: 2, auto_browser_closed_total: 1 },
    recent_actions: [{ ts: new Date().toISOString(), detail: 'Hibernated <script>alert(1)</script>' }],
  });
  assert.match(html, /Windows Commit/);
  assert.match(html, /Active \(protected\)/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
});

test('HTTP /api/system/ram*, /api/runner/stop-all, and session hibernation preserve resume IDs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-ram-test-'));
  const sessionsCreated = [];
  const fakeFactory = (_provider, opts) => {
    const em = new EventEmitter();
    em.persistent = true;
    em.alive = true;
    em.busy = false;
    em.sessionId = opts.resumeSessionId || `sess-${sessionsCreated.length + 1}`;
    em.child = { pid: 5000 + sessionsCreated.length };
    em.resumedFrom = opts.resumeSessionId || null;
    em.start = async () => {};
    em.sendTurn = async (prompt) => {
      em.busy = true;
      em.emit('session', { sessionId: em.sessionId });
      if (String(prompt).includes('HOLD_TURN')) {
        em._held = true;
        return;
      }
      setTimeout(() => {
        if (!em.alive) return;
        em.busy = false;
        em.emit('text', { delta: `reply:${em.sessionId}` });
        em.emit('turn_end', { ok: true, text: `reply:${em.sessionId}` });
      }, 20);
    };
    em.interrupt = () => {
      if (!em.busy) return false;
      em.busy = false;
      em.emit('turn_end', { ok: false, interrupted: true, error: 'interrupted' });
      return true;
    };
    em.stop = async () => {
      em.alive = false;
      em.busy = false;
      em.emit('exit', { code: 0, signal: null });
    };
    sessionsCreated.push(em);
    return em;
  };

  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    rootDir: tmpDir,
    dataDir: path.join(tmpDir, 'data'),
    token: 'test-owner-token',
    automationsAutoStart: false,
    ramGuardAutoStart: false,
    ramGuardSettleMs: 0,
    runnerSessionFactory: fakeFactory,
    ramProbeImpl: async () => ({
      physical: { total_bytes: 16 * 1024 ** 3, available_bytes: 8 * 1024 ** 3, used_pct: 50 },
      commit: { total_bytes: 20 * 1024 ** 3, available_bytes: 10 * 1024 ** 3, used_pct: 50, enforced: true },
      cgroup: null,
      processes: sessionsCreated.filter((s) => s.alive).map((s) => ({ pid: s.child.pid, ppid: 1, rss_bytes: 150 * 1024 ** 2, private_bytes: 140 * 1024 ** 2, started_ms: 10 })),
      warnings: [],
    }),
  });
  const { url } = await hub.listen();
  // Verify owner-only security gate blocks non-admin Bearer token
  const bearerRes = await fetch(`${url}/api/system/ram`, { headers: { Authorization: 'Bearer test-owner-token' } });
  assert.equal(bearerRes.status, 403);

  // Sign in as browser owner to obtain session cookie + CSRF header
  const loginRes = await fetch(`${url}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'test-owner-token' }),
  });
  assert.equal(loginRes.status, 200);
  const rawCookie = loginRes.headers.get('set-cookie') || '';
  const cookiePair = rawCookie.split(';')[0];
  const headers = { Cookie: cookiePair, Origin: url, 'Content-Type': 'application/json' };
  const reqJson = async (p, method = 'GET', body = null) => {
    const res = await fetch(`${url}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json() };
  };

  try {
    // 1) RAM snapshot + mode persistence
    const snap1 = await reqJson('/api/system/ram');
    assert.equal(snap1.status, 200);
    assert.equal(snap1.data.mode, 'balanced');
    assert.equal(snap1.data.level, 'healthy');

    const cfgRes = await reqJson('/api/system/ram/config', 'PATCH', { mode: 'eco' });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.data.config.mode, 'eco');
    assert.equal(hub.db.getHubSettings().ramGuardMode, 'eco');

    const badCfg = await reqJson('/api/system/ram/config', 'PATCH', { mode: 'turbo' });
    assert.equal(badCfg.status, 400);

    // 2) Create a managed agent, run a turn so session_id persists, then free RAM to hibernate it
    const created = await reqJson('/api/runner/agents', 'POST', {
      id: 'claude', provider: 'claude', model: 'claude-sonnet-4-6', approvalMode: 'ask', cwd: tmpDir,
    });
    assert.equal(created.status, 201);

    await reqJson('/api/messages', 'POST', { channel: 'general', sender: 'human', body: '@claude hello first turn' });
    // Wait briefly for turn completion
    for (let i = 0; i < 40; i++) {
      const msgs = await reqJson('/api/messages?channel=general');
      if (msgs.data.messages.some((m) => m.sender === 'claude')) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const snapBeforeFree = await reqJson('/api/system/ram?refresh=1');
    assert.equal(snapBeforeFree.data.totals.managed_sessions, 1);
    assert.equal(snapBeforeFree.data.totals.hibernatable_sessions, 1);

    const freed = await reqJson('/api/system/ram/free', 'POST', {});
    assert.equal(freed.status, 200);
    assert.equal(freed.data.hibernated, 1);
    assert.equal(freed.data.after.totals.managed_sessions, 0);

    // Next mention transparently respawns and passes saved resumeSessionId!
    await reqJson('/api/messages', 'POST', { channel: 'general', sender: 'human', body: '@claude second turn after hibernate' });
    for (let i = 0; i < 80; i++) {
      const msgs = await reqJson('/api/messages?channel=general');
      if (sessionsCreated.length >= 2 && !sessionsCreated[1].busy && msgs.data.messages.filter((m) => m.sender === 'claude').length >= 2) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(sessionsCreated.length, 2);
    assert.equal(sessionsCreated[1].resumedFrom, 'sess-1');

    // 3) Emergency /api/runner/stop-all interrupts active run cleanly
    await reqJson('/api/messages', 'POST', { channel: 'general', sender: 'human', body: '@claude HOLD_TURN' });
    for (let i = 0; i < 80; i++) {
      if (sessionsCreated[1]._held && sessionsCreated[1].busy) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(sessionsCreated[1]._held, true);
    const stopRes = await reqJson('/api/runner/stop-all', 'POST', {});
    assert.equal(stopRes.status, 200);
    assert.equal(stopRes.data.ok, true);
    assert.equal(stopRes.data.interrupted, 1);
    assert.deepEqual(stopRes.data.affected, ['claude']);
  } finally {
    await hub.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* windows sqlite handle settle */ }
  }
});
