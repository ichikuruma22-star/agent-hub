import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { HubDB } from '../src/db.mjs';
import { MCP_TOOLS, executeTool } from '../src/mcp-core.mjs';
import { createHubServer } from '../src/server.mjs';
import { buildChannelMenuItems } from '../src/public/assets/channel-menu.js';
import {
  partitionSidebarChannels,
  renderChannelList,
  renderMessageHtml,
  renderSubthreadBanner,
  renderTidyChannelsBody,
} from '../src/public/assets/views.js';

function tempDir(prefix = 'ahub-subthreads-') {
  return fs.mkdtempSync(path.join(process.env.AGENT_HUB_TEST_TMP || os.tmpdir(), prefix));
}

test('DB migration upgrades legacy v4202 database cleanly and enforces sub-thread tree invariants', (t) => {
  const dir = tempDir('ahub-sub-mig-');
  const dbPath = path.join(dir, 'hub.sqlite');

  // Seed a legacy v4202 channels table without kind/parent_channel/merged_* columns.
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE channels (
      name TEXT PRIMARY KEY, topic TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, workspace_id TEXT NOT NULL DEFAULT 'default',
      display_name TEXT NOT NULL DEFAULT '', members_restricted INTEGER NOT NULL DEFAULT 0,
      relay_mode TEXT NOT NULL DEFAULT 'auto'
    );
    INSERT INTO channels (name, topic, created_by, created_at) VALUES ('general', 'Main room', 'system', '2026-01-01T00:00:00Z');
    INSERT INTO channels (name, topic, created_by, created_at) VALUES ('desktop-check', 'Old check', 'codex', '2026-01-02T00:00:00Z');
    PRAGMA user_version = 4202;
  `);
  legacy.close();

  const db = new HubDB(dbPath);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const gen = db.getChannel('general');
  assert.equal(gen.kind, 'main');
  assert.equal(gen.parent_channel, '');
  assert.equal(gen.merged_into, '');
  assert.equal(gen.merged_seq, null);

  // Creating a channel with parent_channel defaults kind to 'temp'
  const sub = db.ensureChannel('auth-debug', 'Debug login', 'codex', { parent_channel: 'general' });
  assert.equal(sub.kind, 'temp');
  assert.equal(sub.parent_channel, 'general');

  // #general cannot be demoted or assigned a parent
  assert.throws(() => db.updateChannel('general', { kind: 'temp' }), /Cannot convert #general/);
  assert.throws(() => db.updateChannel('general', { parent_channel: 'desktop-check' }), /Cannot convert #general/);
  assert.throws(() => db.prepareChannelMergeBack('general'), /Cannot pull back the default #general/);

  // Self-parent and parent cycles are rejected
  assert.throws(() => db.updateChannel('auth-debug', { parent_channel: 'auth-debug' }), /own parent/);
  const nested = db.ensureChannel('auth-step2', '', 'codex', { parent_channel: 'auth-debug' });
  assert.equal(nested.parent_channel, 'auth-debug');
  assert.throws(() => db.updateChannel('auth-debug', { parent_channel: 'auth-step2' }), /Circular parent/);

  // Cross-workspace parent is rejected
  db.createWorkspace({ id: 'acme', name: 'Acme' });
  assert.throws(() => db.updateChannel('auth-debug', { parent_channel: 'acme__general' }), /same session/);

  // Rename propagates parent_channel pointers, and an agent removed from the room stays out
  db.upsertAgent({ id: 'codex' });
  db.removeAgent('codex', { channel: 'auth-debug' });
  const renamed = db.renameChannel('auth-debug', 'auth-triage');
  assert.throws(() => db.assertAgentAllowed('codex', 'auth-triage'), /removed from #auth-triage/);
  assert.equal(renamed.kind, 'temp');
  assert.equal(renamed.parent_channel, 'general');
  assert.equal(db.getChannel('auth-step2').parent_channel, 'auth-triage');

  // Delete reparents children to the deleted channel's parent (no dangling parent_channel)
  db.deleteChannel('auth-triage');
  assert.equal(db.getChannel('auth-step2').parent_channel, 'general');

  // Fork defaults to a temp sub-thread nested under its source channel
  const forked = db.forkChannel('general', { name: 'general-branch' });
  assert.equal(forked.channel.kind, 'temp');
  assert.equal(forked.channel.parent_channel, 'general');
});

test('DB merge-back and Tidy enforce workspace and full ancestry before writes', (t) => {
  const db = new HubDB(':memory:');
  t.after(() => db.close());
  db.ensureChannel('general');
  db.createWorkspace({ id: 'other', name: 'Other' });
  db.ensureChannel('branch', '', 'human', { parent_channel: 'general' });
  let parent = 'branch';
  for (let i = 0; i < 20; i++) {
    parent = db.ensureChannel(`part-${i}`, '', 'human', { parent_channel: parent }).name;
  }
  const before = db.getChannel('branch');
  for (const targetChannel of ['branch', 'part-0', parent, 'other__general', 'missing']) {
    assert.throws(() => db.prepareChannelMergeBack('branch', { targetChannel }), { status: targetChannel === 'missing' ? 404 : 400 });
    assert.throws(() => db.completeChannelMergeBack('branch', { targetChannel }), { status: targetChannel === 'missing' ? 404 : 400 });
  }
  const result = db.tidyChannels({
    parent_channel: parent, archive_empty: true,
    archive_channels: ['branch', parent], move_to_temp: ['branch'],
  });
  assert.deepEqual(result.archived, []);
  assert.deepEqual(result.moved_to_temp, []);
  assert.deepEqual(result.archived_empty, []);
  assert.equal(result.skipped.length, 3);
  assert.deepEqual(db.getChannel('branch'), before);
  assert.equal(db.getChannel(parent).archived, false);
  assert.equal(db.getChannel('part-0').parent_channel, 'branch');

  const overflow = db.tidyChannels({ move_to_temp: [...Array(100).fill('missing'), 'branch', parent] });
  assert.equal(overflow.skipped.length, 101);
  assert.equal(overflow.skipped.at(-1).count, 2);
  assert.deepEqual(overflow.moved_to_temp, []);

  // A nested source can still move its children up to a safe ancestor.
  const prep = db.prepareChannelMergeBack('part-1');
  assert.equal(prep.target.name, 'part-0');
  db.completeChannelMergeBack('part-1', { targetChannel: prep.target.name });
  assert.equal(db.getChannel('part-2').parent_channel, 'part-0');
  assert.equal(db.getChannel('part-1').archived, true);
});

function abortMerge(db, child = false) {
  // Fail after inserting the recap. A child failure also exercises rollback of the archive.
  db.db.exec(`
    CREATE TEMP TRIGGER abort_merge BEFORE UPDATE OF ${child ? 'parent_channel' : 'merged_into'} ON channels
    BEGIN SELECT RAISE(ABORT, 'synthetic merge failure'); END;
  `);
}

function recapCount(db) {
  return db.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE channel = 'general' AND kind = 'handoff'").get().n;
}

test('HTTP API: temp sub-threads, pull-back merge (blind-safe & redacted), and bulk tidy', async (t) => {
  const dir = tempDir('ahub-sub-http-');
  const token = `subthread-owner-${crypto.randomUUID()}`;
  const hub = createHubServer({
    host: '127.0.0.1', port: 0, dataDir: dir, rootDir: dir, configPath: path.join(dir, 'hub.config.json'),
    token, seed: true, bridgeEnabled: false, runnersEnabled: false, autoWakeEnabled: false,
    writePidFile: false, automationsAutoStart: false,
  });
  t.after(async () => {
    await hub.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const { url } = await hub.listen();

  const loginRes = await fetch(`${url}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  assert.equal(loginRes.status, 200);
  const ownerCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(ownerCookie.includes('='), 'login must return session cookie');

  const req = async (method, route, body = null, bearer = null) => {
    const res = await fetch(`${url}${route}`, {
      method,
      headers: {
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : { Cookie: ownerCookie }),
        ...(body != null ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body != null ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    return { status: res.status, json, text };
  };

  // Create temp sub-thread under #general
  const created = await req('POST', '/api/channels', {
    name: 'storm-run',
    topic: 'Quick perf sweep',
    kind: 'temp',
    parent_channel: 'general',
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.channel.kind, 'temp');
  assert.equal(created.json.channel.parent_channel, 'general');

  // Create a nested child under storm-run to verify reparenting when storm-run merges back
  const grandChild = await req('POST', '/api/channels', {
    name: 'storm-sub',
    parent_channel: 'storm-run',
  });
  assert.equal(grandChild.status, 201);
  assert.equal(grandChild.json.channel.kind, 'temp');
  assert.equal(grandChild.json.channel.parent_channel, 'storm-run');

  const seq = hub.db.getLatestSeq();
  const invalid = await req('POST', '/api/channels/storm-run/merge-back', { target_channel: 'storm-sub' });
  assert.equal(invalid.status, 400);
  assert.equal(hub.db.getLatestSeq(), seq);
  assert.equal(hub.db.getChannel('storm-run').archived, false);
  assert.equal(hub.db.getChannel('storm-sub').parent_channel, 'storm-run');

  // Post a normal message containing a secret token + a real sealed blind-compare round reply (must NEVER leak into summary!)
  await req('POST', '/api/messages', {
    channel: 'storm-run',
    sender: 'claude',
    body: 'Found the bottleneck in query planner; leaked test key sk-ant-api03-1234567890abcdefghijklmnop should be redacted.',
  });
  const blindPrompt = await req('POST', '/api/messages', {
    channel: 'storm-run',
    sender: 'human',
    to: ['claude', 'codex'],
    blind_compare: true,
    body: 'Compare two caching designs @claude @codex',
  });
  const blindRoundId = blindPrompt.json.message.meta.blind_round.id;
  await req('POST', '/api/messages', {
    channel: 'storm-run',
    sender: 'codex',
    reply_to: blindPrompt.json.message.seq,
    blind_round_id: blindRoundId,
    body: 'TOP_SECRET_BLIND_SEALED_CONTENT_999',
  });

  // Scoped agent cannot PATCH kind/parent or call /api/channels/tidy
  const scoped = hub.db.createParticipantToken({ agent_id: 'codex', label: 'codex-scoped' });
  const forbidPatch = await req('PATCH', '/api/channels/storm-run', { kind: 'main' }, scoped.token);
  assert.equal(forbidPatch.status, 403);
  const forbidTidy = await req('POST', '/api/channels/tidy', { archive_empty: true }, scoped.token);
  assert.equal(forbidTidy.status, 403);

  // Pull back storm-run into #general with auto-summary
  const merged = await req('POST', '/api/channels/storm-run/merge-back', {});
  assert.equal(merged.status, 200);
  assert.equal(merged.json.ok, true);
  assert.equal(merged.json.target, 'general');
  assert.equal(merged.json.source.archived, true);
  assert.equal(merged.json.source.merged_into, 'general');
  assert.equal(merged.json.source.merged_seq, merged.json.message.seq);
  assert.equal(merged.json.message.kind, 'handoff');
  assert.equal(merged.json.message.meta.merged_from_channel, 'storm-run');
  assert.equal(merged.json.message.meta.merged_message_count, 2);
  assert.match(merged.json.message.body, /Found the bottleneck/);
  assert.doesNotMatch(merged.json.message.body, /TOP_SECRET_BLIND_SEALED_CONTENT_999/, 'blind_sealed replies must never leak into merge-back digest');
  assert.doesNotMatch(merged.json.message.body, /sk-ant-api03-1234567890/, 'secrets must be redacted in merge-back digest');

  // Grandchild was reparented to #general instead of left dangling under archived storm-run
  assert.equal(hub.db.getChannel('storm-sub').parent_channel, 'general');

  // Promote storm-sub to main via PATCH
  const promoted = await req('PATCH', '/api/channels/storm-sub', { kind: 'main' });
  assert.equal(promoted.status, 200);
  assert.equal(promoted.json.channel.kind, 'main');
  assert.equal(promoted.json.channel.parent_channel, '');

  // Bulk tidy: archive empty channels, move one to temp, and pull another back
  await req('POST', '/api/channels', { name: 'empty-room-1', kind: 'main' });
  await req('POST', '/api/channels', { name: 'side-task', kind: 'main' });
  await req('POST', '/api/messages', { channel: 'side-task', sender: 'human', body: 'Side task note' });
  await req('POST', '/api/channels', { name: 'old-check', kind: 'main' });
  await req('POST', '/api/messages', { channel: 'old-check', sender: 'codex', body: 'All green on check' });

  const tidy = await req('POST', '/api/channels/tidy', {
    archive_empty: true,
    move_to_temp: ['side-task'],
    merge_back_channels: ['old-check'],
    parent_channel: 'general',
  });
  assert.equal(tidy.status, 200);
  assert.equal(tidy.json.ok, true);
  assert.ok(tidy.json.archived_empty.includes('empty-room-1'));
  assert.ok(!tidy.json.archived_empty.includes('general'));
  assert.deepEqual(tidy.json.moved_to_temp, ['side-task']);
  assert.equal(tidy.json.merged_back.length, 1);
  assert.equal(tidy.json.merged_back[0].source, 'old-check');
  assert.equal(hub.db.getChannel('side-task').kind, 'temp');
  assert.equal(hub.db.getChannel('side-task').parent_channel, 'general');
  assert.equal(hub.db.getChannel('old-check').archived, true);
  assert.equal(hub.db.getChannel('old-check').merged_into, 'general');

  hub.db.createWorkspace({ id: 'other', name: 'Other' });
  hub.db.ensureChannel('side-task', '', 'human', { workspace_id: 'other' });
  const baseline = hub.db.getLatestSeq();
  const mixed = await req('POST', '/api/channels/tidy', {
    workspace_id: 'default',
    merge_back_channels: ['other__side-task', 'side-task', 'side-task', 'missing'],
    archive_channels: ['other__side-task'],
    move_to_temp: ['other__side-task'],
  });
  assert.equal(mixed.status, 200);
  assert.equal(mixed.json.ok, false);
  assert.deepEqual(mixed.json.merged_back.map((item) => item.source), ['side-task']);
  assert.deepEqual(mixed.json.skipped.map((item) => item.source),
    ['other__side-task', 'side-task', 'missing', 'other__side-task', 'other__side-task']);
  assert.equal(hub.db.getLatestSeq(), baseline + 1);
  assert.equal(hub.db.getChannel('other__side-task').archived, false);
  assert.equal(hub.db.getChannel('other__side-task').merged_into, '');

  const local = await req('POST', '/api/channels/tidy', {
    workspace_id: 'other', merge_back_channels: ['side-task', 'other__side-task'], archive: false,
  });
  assert.deepEqual(local.json.merged_back.map((item) => item.source), ['other__side-task']);
  assert.equal(local.json.merged_back[0].target, 'other__general');
  assert.equal(local.json.skipped.length, 1);
  assert.equal(hub.db.getLatestSeq(), baseline + 2);
  assert.equal(hub.db.getChannel('other__side-task').archived, false);

  const handoffs = [];
  hub.bridge.dispatchWebhook = (kind, message) => {
    if (kind === 'handoff') handoffs.push(message.seq);
  };
  for (const viaTidy of [false, true]) {
    const name = viaTidy ? 'tidy-retry' : 'rest-retry';
    const child = `${name}-child`;
    hub.db.ensureChannel(name, '', 'human', { parent_channel: 'general' });
    hub.db.ensureChannel(child, '', 'human', { parent_channel: name });
    const merge = () => viaTidy
      ? req('POST', '/api/channels/tidy', { merge_back_channels: [name] })
      : req('POST', `/api/channels/${name}/merge-back`, { wake: true, summary: 'Ready' });
    const count = recapCount(hub.db);
    const before = hub.db.getChannel(name);
    abortMerge(hub.db, viaTidy);
    assert.equal((await merge()).status, 500);
    assert.equal(recapCount(hub.db), count);
    assert.deepEqual(hub.db.getChannel(name), before);
    assert.equal(hub.db.getChannel(child).parent_channel, name);
    assert.deepEqual(handoffs, []);
    hub.db.db.exec('DROP TRIGGER abort_merge');
    const retry = await merge();
    assert.equal(retry.status, 200);
    const seq = viaTidy ? retry.json.merged_back[0].seq : retry.json.message.seq;
    assert.equal(recapCount(hub.db), count + 1);
    assert.equal(hub.db.getChannel(name).merged_seq, seq);
    assert.equal(hub.db.getChannel(name).archived, true);
    assert.equal(hub.db.getChannel(child).parent_channel, 'general');
    assert.deepEqual(handoffs.splice(0), viaTidy ? [] : [seq]);
  }
});

test('MCP hub_channels preserves 45 tools, defaults AI-created channels to temp sub-threads, and supports merge_back', async (t) => {
  assert.equal(MCP_TOOLS.length, 45, 'MCP tool count must stay at 45');

  const dir = tempDir('ahub-sub-mcp-');
  const db = new HubDB(path.join(dir, 'hub.sqlite'));
  // Observe committed data from outside the writer's transaction at broadcast time.
  const reader = new DatabaseSync(path.join(dir, 'hub.sqlite'), { readOnly: true });
  t.after(() => {
    reader.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  db.ensureChannel('general', 'Main room', 'system');

  const events = [];
  const notifications = [];
  const runtime = {
    db,
    config: { defaultHuman: 'human', aliases: {}, dataDir: dir, rootDir: dir, hubName: 'Test Hub' },
    bridge: { enabled: false },
    runner: null,
    autoWake: null,
    broadcastEvent: (name, payload) => events.push({ name, payload }),
    broadcastPostedMessage: (message, { wake }) => {
      const row = reader.prepare('SELECT merged_seq FROM channels WHERE name = ?').get(message.meta.merged_from_channel);
      notifications.push({ seq: message.seq, committed: row.merged_seq, wake });
    },
    postAndBroadcast: (payload) => {
      const message = db.postMessage(payload);
      events.push({ name: 'message', payload: message });
      return { message, bus_delivered: [], delivery: {}, warnings: [] };
    },
    getActiveWaiters: () => new Set(),
    notifyWaiters: () => {},
  };

  // AI creates a scratchpad channel -> automatically temp under #general
  const aiTemp = await executeTool(runtime, 'hub_channels', {
    agent: 'codex',
    create: 'desktop-check',
    topic: 'Check installer',
  }, 'codex');
  assert.equal(aiTemp.created.kind, 'temp');
  assert.equal(aiTemp.created.parent_channel, 'general');

  // AI explicitly creating a permanent main channel still works
  const aiMain = await executeTool(runtime, 'hub_channels', {
    agent: 'codex',
    create: 'architecture',
    kind: 'main',
  }, 'codex');
  assert.equal(aiMain.created.kind, 'main');
  assert.equal(aiMain.created.parent_channel, '');

  db.ensureChannel('nested', '', 'codex', { parent_channel: 'desktop-check' });
  const before = events.length;
  for (const keep_open of [false, true]) {
    await assert.rejects(executeTool(runtime, 'hub_channels', {
      agent: 'codex', merge_back: 'desktop-check', target_channel: 'nested', keep_open,
    }, 'codex'), /Circular parent/);
  }
  assert.equal(events.length, before);
  assert.equal(db.getChannel('desktop-check').archived, false);
  assert.equal(db.getChannel('nested').parent_channel, 'desktop-check');

  // Post work in temp room then pull back via MCP merge_back
  await executeTool(runtime, 'hub_post', {
    channel: 'desktop-check',
    from: 'codex',
    body: 'Verified Windows installer SHA-256 and launch flow.',
  }, 'codex');

  const merged = await executeTool(runtime, 'hub_channels', {
    agent: 'codex',
    merge_back: 'desktop-check',
    summary: 'Windows installer verified cleanly — ready to ship.',
  }, 'codex');
  assert.equal(merged.target, 'general');
  assert.equal(merged.merged.archived, true);
  assert.equal(merged.merged.merged_into, 'general');
  assert.equal(merged.merged.merged_seq, merged.message.seq);
  assert.equal(merged.message.channel, 'general');
  assert.equal(merged.message.kind, 'handoff');
  assert.equal(merged.message.meta.merged_from_channel, 'desktop-check');
  assert.match(merged.message.body, /ready to ship/);
  assert.deepEqual(notifications.splice(0), [{ seq: merged.message.seq, committed: merged.message.seq, wake: false }]);

  // A keep-open merge still records metadata, and must not notify until it commits.
  const keepOpen = () => executeTool(runtime, 'hub_channels', {
    agent: 'codex', merge_back: 'architecture', keep_open: true, wake: true, summary: 'Keep working',
  }, 'codex');
  const count = recapCount(db);
  const eventCount = events.length;
  await assert.rejects(executeTool({ ...runtime, broadcastPostedMessage: undefined }, 'hub_channels', {
    agent: 'codex', merge_back: 'architecture',
  }, 'codex'), /delivery is unavailable/);
  assert.equal(recapCount(db), count);
  abortMerge(db);
  await assert.rejects(keepOpen(), /synthetic merge failure/);
  assert.equal(recapCount(db), count);
  assert.equal(db.getChannel('architecture').merged_seq, null);
  assert.deepEqual(notifications, []);
  assert.equal(events.length, eventCount);
  db.db.exec('DROP TRIGGER abort_merge');
  const { message, merged: open } = await keepOpen();
  assert.equal(recapCount(db), count + 1);
  assert.equal(open.archived, false);
  assert.equal(open.merged_seq, message.seq);
  assert.deepEqual(notifications, [{ seq: message.seq, committed: message.seq, wake: true }]);

  // Kicked agent cannot merge_back a channel they are blocked from
  const temp2 = await executeTool(runtime, 'hub_channels', { agent: 'claude', create: 'claude-scratch' }, 'claude');
  assert.equal(temp2.created.kind, 'temp');
  db.setChannelMember('claude-scratch', 'codex', 'kick');
  await assert.rejects(
    executeTool(runtime, 'hub_channels', { agent: 'codex', merge_back: 'claude-scratch' }, 'codex', null, { boundAgent: 'codex' }),
    /removed|kicked|not allowed|excluded/i,
  );
});

test('UI rendering: nested sub-threads, Temp/Quiet drawers, Pull-Back banner, merged pill, Tidy modal & strict CSP', () => {
  const oldTs = '2026-01-01T00:00:00Z';
  const freshTs = new Date().toISOString();
  const channels = [
    { name: 'general', display_name: 'general', workspace_id: 'default', kind: 'main', parent_channel: '', message_count: 3158, archived: false, created_at: oldTs },
    { name: 'agent-hub', display_name: 'agent-hub', workspace_id: 'default', kind: 'main', parent_channel: '', message_count: 55, archived: false, created_at: oldTs },
    { name: 'desktop-check', display_name: 'desktop-check', workspace_id: 'default', kind: 'temp', parent_channel: 'general', message_count: 2, archived: false, created_at: oldTs },
    { name: 'orphan-temp', display_name: 'orphan-temp', workspace_id: 'default', kind: 'temp', parent_channel: '', message_count: 4, archived: false, created_at: oldTs },
    { name: 'findings', display_name: 'findings', workspace_id: 'default', kind: 'main', parent_channel: '', message_count: 0, archived: false, created_at: oldTs },
    { name: 'brand-new', display_name: 'brand-new', workspace_id: 'default', kind: 'main', parent_channel: '', message_count: 0, archived: false, created_at: freshTs },
    { name: 'old-storm', display_name: 'old-storm', workspace_id: 'default', kind: 'temp', parent_channel: 'general', merged_into: 'general', merged_seq: 42, message_count: 81, archived: true, created_at: oldTs },
  ];

  const state = {
    view: 'chat',
    workspaceId: 'default',
    channel: 'general',
    channels,
    unreadByChannel: { 'desktop-check': 1 },
    drafts: {},
    mutedChannels: new Set(),
    pinnedChannels: new Set(),
    agents: [{ id: 'human', display_name: 'Human' }, { id: 'codex', display_name: 'Codex' }],
    publicConfig: { defaultHuman: 'human' },
  };

  const part = partitionSidebarChannels(channels, state);
  assert.deepEqual(part.general.map((c) => c.name), ['general']);
  assert.deepEqual(part.childrenByParent.get('general').map((c) => c.name), ['desktop-check']);
  assert.deepEqual(part.mainActive.map((c) => c.name), ['agent-hub', 'brand-new'], 'brand-new 0-msg room stays visible during grace window');
  assert.deepEqual(part.standaloneTemp.map((c) => c.name), ['orphan-temp']);
  assert.deepEqual(part.quietEmpty.map((c) => c.name), ['findings'], 'stale 0-msg room folds into Quiet');
  assert.deepEqual(part.archived.map((c) => c.name), ['old-storm']);

  const html = renderChannelList(state);
  assert.match(html, /data-subthreads-of="general" open/);
  assert.match(html, /channel-row is-temp is-subthread/);
  assert.match(html, /id="tempChannels"/);
  assert.match(html, /id="quietChannels"[\s\S]*data-open-tidy="1" data-owner-only="1"/, 'the owner can tidy up from the empty rooms');
  assert.match(html, /channel-merged-tag/);
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);

  // Active temp banner
  const activeBanner = renderSubthreadBanner(channels[2], channels);
  assert.match(activeBanner, /data-subthread-jump-ch="general"/);
  assert.match(activeBanner, /data-open-merge-back="desktop-check"/);
  assert.match(activeBanner, /Pull back to #general/);
  assert.match(activeBanner, /data-promote-channel="desktop-check"/);

  // Merged archived banner
  const mergedBanner = renderSubthreadBanner(channels[6], channels);
  assert.match(mergedBanner, /Pulled back into <strong>#general<\/strong>/);
  assert.match(mergedBanner, /data-subthread-jump-ch="general" data-subthread-jump-seq="42"/);

  // #general and regular main channels have no subthread banner
  assert.equal(renderSubthreadBanner(channels[0], channels), '');
  assert.equal(renderSubthreadBanner(channels[1], channels), '');

  // Pulled-back recap message renders clickable View history pill
  const msgHtml = renderMessageHtml({
    seq: 42,
    channel: 'general',
    sender: 'codex',
    kind: 'handoff',
    subject: 'Pulled back from #old-storm',
    body: 'Final takeaway',
    meta: { merged_from_channel: 'old-storm', merged_from_label: 'old-storm', merged_message_count: 81 },
    created_at: oldTs,
  }, state);
  assert.match(msgHtml, /class="msg-merged-pill"/);
  assert.match(msgHtml, /data-switch-ch="old-storm"/);
  assert.match(msgHtml, /81 msgs/);
  assert.doesNotMatch(msgHtml, /\sstyle=/i);

  // Tidy modal body
  const tidyHtml = renderTidyChannelsBody(channels, 'default');
  assert.match(tidyHtml, /id="tidyArchiveEmptyBtn"/);
  assert.match(tidyHtml, /id="tidyMoveTempBtn"/);
  assert.match(tidyHtml, /id="tidyPullBackBtn"/);
  assert.doesNotMatch(tidyHtml, /\sstyle=/i);

  // Channel context menu includes sub-thread & pull-back options and protects #general
  const noop = () => {};
  const cbs = { onStartSubthread: noop, onMergeBack: noop, onToggleKind: noop };
  const genMenu = buildChannelMenuItems(channels[0], { callbacks: cbs }).map((i) => i.id);
  assert.deepEqual(genMenu, ['start-subthread']);
  const mainMenu = buildChannelMenuItems(channels[1], { callbacks: cbs }).map((i) => i.id);
  assert.deepEqual(mainMenu, ['start-subthread', 'merge-back', 'move-temp']);
  const tempMenu = buildChannelMenuItems(channels[2], { callbacks: cbs }).map((i) => i.id);
  assert.deepEqual(tempMenu, ['merge-back', 'promote-main']);
});

async function transcriptRoom(t) {
  const dir = tempDir('ahub-transcript-');
  const token = crypto.randomUUID();
  const hub = createHubServer({
    host: '127.0.0.1', port: 0, dataDir: dir, rootDir: dir, homeDir: dir, setupHomeDir: dir,
    configPath: path.join(dir, 'hub.config.json'), token, seed: false, bridgeEnabled: false,
    runnersEnabled: false, autoWakeEnabled: false, writePidFile: false, automationsAutoStart: false,
  });
  t.after(async () => {
    await hub.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const { url } = await hub.listen();
  const login = await fetch(url + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const get = (query, bearer) => fetch(url + '/api/transcript?' + query, {
    headers: bearer ? { Authorization: 'Bearer ' + bearer } : { Cookie: cookie },
  });
  hub.db.ensureChannel('lab');
  return { get, db: hub.db };
}

test('channel transcripts share a complete ordered history, preserve duplicates and filter before counting', async t => {
  const { db, get } = await transcriptRoom(t);
  const json = 'channel=lab&format=json';
  assert.deepEqual((await (await get(json)).json()).messages, []);
  const empty = await get('channel=lab');
  assert.match(await empty.text(), /Messages: 0/);
  const rows = [];
  for (let i = 0; i < 1005; i++) {
    const sender = ['human', 'claude', 'codex'][i % 3];
    rows.push(db.postMessage({ channel: 'lab', sender, body: 'repeat', reply_to: rows[0]?.seq }));
    if (i === 1) db.postMessage({ channel: 'general', body: 'elsewhere' });
    // Let HTTP keep-alive timers run while slower Windows hosts populate the fixture.
    if ((i + 1) % 64 === 0) await setImmediate();
  }
  db.ensureChannel('lab-child', '', 'human', { parent_channel: 'lab' });
  db.postMessage({ channel: 'lab-child', body: 'subchannel' });
  db.postMessage({ channel: 'lab', body: 'notification', sender: 'system', kind: 'status' });
  const response = await get(json);
  assert.match(response.headers.get('content-disposition'), /attachment; filename="agent-hub-lab-.*\.json"/);
  const data = await response.json();
  assert.equal(data.schema, 'agent-hub/channel-transcript/v1');
  assert.equal(data.message_count, 1006);
  assert.equal(data.participants.length, 4);
  assert.deepEqual(data.messages.slice(0, -1).map(m => m.seq), rows.map(m => m.seq));
  assert.equal(data.messages.at(-2).reply_to, rows[0].seq);
  const md = await (await get('channel=lab&system=0')).text();
  assert.doesNotMatch(md, /elsewhere|subchannel|notification/);
  assert.deepEqual([...md.matchAll(/^### #(\d+) /gm)].map(m => +m[1]), rows.map(m => m.seq));
  assert.deepEqual(await (await get('channel=lab&format=preview&system=0')).json(), { participant_count: 3, message_count: 1005 });
});

test('transcripts respect scoped access and omit private metadata, deleted text and unavailable reply targets', async t => {
  const { db, get } = await transcriptRoom(t);
  const token = db.createParticipantToken({ agent_id: 'reader' }).token;
  const json = 'channel=lab&format=json';
  const post = opts => db.postMessage({ channel: 'lab', sender: 'human', ...opts }).seq;
  const parent = post({ body: 'deleted private' });
  const hidden = post({ sender: 'hidden', body: 'sealed private' });
  const body = 'Unicode 🪐\n````\n### #77 · fictional heading\n````';
  const child = post({ body, reply_to: parent, kind: 'handoff', meta: {
    model: 'model-a', provider: 'codex', thinking: 'private reasoning', session_id: 'private ID',
    attachments: [{ filename: 'notes.md', id: 'a1', path: 'private location' }],
    usage_live: { inputTokens: 123 }, cost_usd: 0.01, run_id: 'run1',
    timeline: [{ type: 'tool', name: 'check', summary: 'optional summary', input: 'private payload' }],
  } });
  post({ sender: 'alex', body: 'another reply', reply_to: hidden, meta: { human_teammate: true } });
  db.db.prepare("UPDATE messages SET deleted_at='gone' WHERE seq=?").run(parent);
  db.db.prepare('UPDATE messages SET meta_json=? WHERE seq=?').run('{"blind_sealed":true}', hidden);
  const scoped = await (await get(json, token)).json();
  assert.equal(scoped.message_count, 2);
  assert.deepEqual(scoped.participants, [{ id: 'human', role: 'human' }, { id: 'alex', role: 'human' }]);
  assert.ok(scoped.messages.every(m => m.reply_unavailable && !m.reply_to));
  assert.doesNotMatch(JSON.stringify(scoped), /private|optional summary|input_tokens|cost_usd|hidden/);
  assert.equal(scoped.messages[0].model, 'model-a');
  assert.equal(scoped.messages[0].attachments[0].filename, 'notes.md');
  assert.equal(scoped.messages[0].body, body);
  const markdown = await (await get('channel=lab', token)).text();
  assert.ok(markdown.includes('`````\n' + body + '\n`````'));
  assert.doesNotMatch(markdown, /private|optional summary|hidden/);
  assert.equal((await get(json + '&tools=1', token)).status, 403);
  db.db.exec('CREATE TABLE runner_runs (id TEXT, channel TEXT, agent_id TEXT, reply_seq INTEGER, output_json TEXT)');
  const store = db.db.prepare('INSERT INTO runner_runs VALUES(?,?,?,?,?)');
  const output = text => JSON.stringify({ chunks: [{ text, stream: 'stdout' }], truncated: true });
  store.run('run1', 'elsewhere', 'human', child, output('wrong room'));
  store.run('run1', 'lab', 'human', child, output('command text'));
  const full = await (await get(json + '&tools=1&usage=1&timestamps=0&attachments=0&replies=0')).json();
  const message = full.messages.find(m => m.seq === child);
  assert.deepEqual(message.usage, { input_tokens: 123, cost_usd: 0.01 });
  assert.equal(message.tools[0].summary, 'optional summary');
  assert.equal(message.command_output[0].text, 'command text');
  assert.equal(message.output_truncated, true);
  assert.doesNotMatch(JSON.stringify(message), /private|timestamp|attachments|reply_|wrong room/);
  db.setChannelMember('lab', 'reader', 'kick');
  for (const fmt of ['preview', 'md', 'json']) assert.equal((await get('channel=lab&format=' + fmt, token)).status, 403);
  for (const q of ['channel=all', 'channel=*', 'channel=lab&channel=general', 'channel=lab&limit=1', 'channel=lab&format=csv', '']) {
    assert.equal((await get(q)).status, 400);
  }
  assert.equal((await get(json + '&workspace_id=other')).status, 404);
});

test('a slow transcript download holds a consistent snapshot without blocking writes', async t => {
  const { db, get } = await transcriptRoom(t);
  // Exercise the legacy 50 MiB boundary on demand without making every CI
  // worker build a very large full-text index.
  const size = process.env.AGENT_HUB_LARGE_TRANSCRIPT === '1' ? 56 : 6;
  const n = size * 16;
  const body = 'a'.repeat(65536);
  const insert = db.db.prepare("INSERT INTO messages (id,channel,sender,body,created_at) VALUES (?, 'lab','writer',?,?)");
  db.db.exec('BEGIN');
  for (let i = 1; i <= n; i++) insert.run('test-' + i, body, new Date().toISOString());
  db.db.exec('COMMIT');
  const response = await get('channel=lab&format=json');
  assert.equal(response.status, 200);
  db.db.prepare("UPDATE messages SET body='edit' WHERE id=?").run('test-' + n);
  db.db.prepare("UPDATE messages SET deleted_at='gone' WHERE id=?").run('test-' + (n - 1));
  db.postMessage({ channel: 'lab', body: 'late arrival' });
  let bytes = 0, messages = 0, tail = '';
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    const lines = (tail + Buffer.from(chunk).toString()).split('\n');
    tail = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('{"seq"')) continue;
      const m = JSON.parse(line.replace(/,$/, ''));
      assert.equal(m.body.length, body.length);
      messages++;
    }
  }
  assert.equal(messages, n);
  assert.ok(bytes > size * 1024 * 1024);
  const cancelled = await get('channel=lab');
  await cancelled.body.cancel();
  const next = await get('channel=lab&format=preview');
  assert.equal((await next.json()).message_count, n);
});

test('transcript privacy masks credentials across fields, nested JSON and interleaved command chunks', async t => {
  const { db, get } = await transcriptRoom(t);
  const key = 'sk-proj-' + 'S'.repeat(34);
  const gitToken = 'ghp_' + 'Y'.repeat(36);
  const hubToken = 'ahinv_' + 'f'.repeat(48);
  const secret = 'only-for-this-fixture';
  const nested = JSON.stringify({ data: JSON.stringify({ client_secret: 'do not print this' }) });
  const body = [
    'API_KEY=' + key, 'again ' + key, 'password=' + secret, nested,
    '-----BEGIN PRIVATE KEY-----', 'synthetic-material', '-----END PRIVATE KEY-----',
    'postgres://user:database-pass@host', '<private>internal comment</private>',
    '--token cli-sensitive-value', 'https://example.org/?access_token=url-secret&ok=1',
    '{"pass\\u0077ord":"encoded-secret"}', 'Authorization: Bearer authorization-value',
    'Keep this ordinary token count and task-long-enough-to-look-like-a-key.',
  ].join('\n');
  db.updateWorkspace('default', { name: hubToken });
  const seq = db.postMessage({ channel: 'lab', sender: 'writer', subject: gitToken, body, meta: {
    model: 'xai-' + 'X'.repeat(28), attachments: [{ filename: 'file-' + key, id: hubToken }],
    run_id: 'one', tools: [{ name: 'shell', summary: 'DB_PASSWORD="quoted value"' }],
    timeline: [{ type: 'tool', summary: 'DB_PASSWORD="quoted value"', output: '-----BEGIN RSA PRIVATE KEY-----\ntruncated-secret' }],
  } }).seq;
  db.db.exec('CREATE TABLE runner_runs (id TEXT, channel TEXT, agent_id TEXT, reply_seq INTEGER, output_json TEXT)');
  const chunks = [
    { stream: 'stdout', text: 'start ' + key.slice(0, 6) },
    { stream: 'stderr', text: 'unrelated warning' },
    { stream: 'stdout', text: key.slice(6, 22) },
    { stream: 'stdout', text: key.slice(22) + ' end' },
  ];
  db.db.prepare('INSERT INTO runner_runs VALUES(?,?,?,?,?)').run('one', 'lab', 'writer', seq, JSON.stringify({ chunks }));
  const query = 'channel=lab&tools=1&format=';
  const original = db.db.prepare('SELECT * FROM messages WHERE seq=?').get(seq);
  const markers = [];
  for (const format of ['json', 'md']) {
    const text = await (await get(query + format)).text();
    for (const item of ['sk-proj', 'SSSSSS', 'YYYYYY', 'XXXXXX', hubToken, secret, 'do not print this', 'synthetic-material',
      'database-pass', 'internal comment', 'cli-sensitive-value', 'url-secret', 'encoded-secret', 'authorization-value',
      'quoted value', 'truncated-secret']) assert.equal(text.includes(item), false, item);
    assert.match(text, /Keep this ordinary token count and task-long-enough-to-look-like-a-key/);
    assert.match(text, /unrelated warning/);
    if (format === 'json') {
      const data = JSON.parse(text);
      assert.equal(data.redaction.enabled, true);
      assert.equal(data.redaction.policy, 'agent-hub/redaction/v1');
      assert.equal(data.redaction.categories.private_key, 2);
      assert.equal(data.redaction.replacements, Object.values(data.redaction.categories).reduce((a, b) => a + b, 0));
      assert.equal(data.redaction.replacements, text.match(/\[REDACTED:/g).length);
      const m = data.messages[0];
      assert.equal(m.command_output.length, 4);
      assert.match(m.command_output[0].text, /^start \[REDACTED:API_KEY:/);
      assert.equal(m.command_output[2].text, '');
      assert.equal(m.command_output[3].text, ' end');
    } else assert.match(text, /## Redaction report[\s\S]*Replacements: \d+/);
    const ids = [...text.matchAll(/REDACTED:API_KEY:([0-9a-f]{8})/g)].map(m => m[1]);
    // Markdown renders model information before the body. The repeated key
    // should be the same in both body occurrences, filename and output.
    assert.equal(ids.length, 5);
    assert.equal(ids.filter(x => x === ids[1]).length, 4);
    markers.push(ids[1]);
  }
  assert.notEqual(markers[0], markers[1]);
  const raw = await (await get(query + 'json&redact=0')).json();
  assert.equal(raw.messages[0].body, body);
  assert.equal(raw.redaction.enabled, false);
  assert.equal(raw.redaction.replacements, 0);
  assert.deepEqual(db.db.prepare('SELECT * FROM messages WHERE seq=?').get(seq), original);
});

test('participant aliases, email and path filters work independently of credential masking', async t => {
  const { db, get } = await transcriptRoom(t);
  const body = 'Ask @bob and @BOB. Email sam@example.org. See "/Users/Sam/Work Files/data.csv" or C:\\Users\\Sam\\test.txt and ~/demo. https://example.org/home/demo password=keepme';
  db.postMessage({ channel: 'lab', sender: 'alice', body });
  db.postMessage({ channel: 'lab', sender: 'bob', body: 'Thanks @alice' });
  const query = 'channel=lab&format=json&redact=0';
  const result = await (await get(query + '&emails=1')).json();
  assert.equal(result.messages[0].body.includes('sam@example.org'), false);
  assert.match(result.messages[0].body, /@bob.*\/Users\/Sam/);
  const url = query + '&paths=1&emails=1&anonymise=1';
  for (const format of ['md', 'json']) {
    const response = await get(url.replace('format=json', 'format=' + format));
    assert.doesNotMatch(response.headers.get('content-disposition'), /lab/);
    const text = await response.text();
    assert.doesNotMatch(text, /alice|bob|sam@|Work Files|data.csv|Users|test.txt|~\/demo/i);
    assert.match(text, /@participant-2 and @participant-2/);
    assert.match(text, /https:\/\/example.org\/home\/demo password=keepme/);
    if (format === 'json') {
      const data = JSON.parse(text);
      assert.deepEqual(data.messages.map(m => m.sender), data.participants.map(p => p.id));
      assert.equal(data.redaction.categories.path, 3);
      assert.equal(data.redaction.categories.email, 1);
    }
  }
  assert.equal((await get(query + '&redact=1')).status, 400);
  assert.equal((await get(query + '&paths=maybe')).status, 400);
});
