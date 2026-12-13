import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { HubDB } from '../src/db.mjs';
import { executeTool, MCP_TOOLS } from '../src/mcp-core.mjs';
import { createHubServer } from '../src/server.mjs';

function room(t) {
  const db = new HubDB(':memory:');
  t.after(() => db.close());
  const runtime = { db, config: { defaultHuman: 'human' }, getActiveWaiters: () => new Set(), broadcastEvent() {}, skillsHomeDir: '' };
  const call = (name, args = {}, defaultAgent = 'codex', auth = {}) =>
    executeTool(runtime, name, args, defaultAgent, null, auth);
  return { db, call };
}

test('A new handle never inherits reconstructed broadcasts, even on its first wait or bootstrap', async (t) => {
  const { db, call } = room(t);
  db.upsertAgent({ id: 'first' });
  const old = db.postMessage({ sender: 'human', body: '@all Before the upgrade' });
  const direct = db.postMessage({ sender: 'human', body: '@first Original recipient' });
  // Old databases preserved the broadcast, but could not identify its recipients.
  db.db.exec("DELETE FROM message_deliveries; DELETE FROM hub_meta WHERE key = 'deliveries_v1'");
  db.db.prepare("DELETE FROM message_mentions WHERE seq = ? AND agent_id != '*'").run(old.seq);
  db.migrateDeliveries();

  const agent = 'codex-qa';
  db.upsertAgent({ id: agent });
  assert.equal(db.getMessage(old.seq).delivered_to[0].agent, '*');
  assert.deepEqual(db.readMessages({ mentions_for: agent }).map((m) => m.seq), [old.seq], 'search still finds the old broadcast');
  assert.deepEqual(db.readMessages({ delivered_for: agent }), []);
  assert.deepEqual(db.readUnreadMentions('first').map((m) => m.seq), [direct.seq]);
  const current = db.postMessage({ sender: 'human', body: '@all After the upgrade' });
  for (const name of ['hub_overview', 'hub_session_start']) {
    const view = await call(name, { agent });
    assert.deepEqual(view.unread_mentions.map((m) => m.seq), [current.seq]);
  }
  assert.equal(db.getCursor(agent), 0, 'joining does not mark anything read');
  db.upsertAgent({ id: agent, metadata: { instance_uid: 'ins_replacement' } });
  assert.deepEqual(db.readUnreadMentions(agent), [], 'managed replacements keep separate delivery identities');
});

test('Active work omits expired leases but the history and renewal views retain them', async (t) => {
  const { db, call } = room(t);
  const agent = 'codex-qa';
  db.upsertAgent({ id: agent });
  for (const key of ['current', 'late', 'permanent']) {
    const result = db.claim({ scope_key: key, owner: agent, target: key, ttl_minutes: key === 'permanent' ? 0 : 60 });
    assert.equal(result.ok, true);
  }
  db.db.prepare("UPDATE claims SET expires_at = '2000-01-01T00:00:00Z' WHERE scope_key = 'late'").run();
  const keys = (claims) => claims.map((c) => c.scope_key).sort();
  const active = ['current', 'permanent'];
  for (const name of ['hub_overview', 'hub_session_start']) {
    const view = await call(name, { agent });
    assert.deepEqual(keys(view.active_claims), active);
    if (name === 'hub_session_start') assert.deepEqual(keys(view.ready_claims), active);
  }
  assert.deepEqual(keys((await call('hub_claims')).claims), active);
  assert.equal(db.getDbStats().active_claims, 2);
  for (const options of [{ include_expired: true }, { status: 'all' }]) {
    const { claims } = await call('hub_claims', options);
    assert.deepEqual(keys(claims), ['current', 'late', 'permanent']);
    assert.equal(claims.find((c) => c.scope_key === 'late').expired, true);
  }
});

test('A shared MCP connection can select a caller without borrowing its default cursor, authorship or memory', async (t) => {
  const { db, call } = room(t);
  const agent = 'codex-qa';
  for (const id of [agent, 'codex']) db.upsertAgent({ id, display_name: 'Atlas' });
  const msg = db.postMessage({ sender: 'human', body: '@codex @codex-qa Check the menu' });
  db.upsertAgent({ id: 'runner', metadata: { managed: true } });
  for (const handle of ['all', 'team', 'human', 'system', 'runner']) {
    await assert.rejects(call('hub_session_start', { agent: handle, use_for_session: true }), /reserved or managed/);
  }
  const selected = { selectedAgent: agent };
  await assert.rejects(call('hub_edit', { seq: msg.seq, body: 'Changed' }, agent, selected), /cannot edit/);
  for (const suffix of ['read', 'thread', 'get_screenshot', 'channels', 'memory_save', 'memory_recall', 'pin', 'edit', 'release']) {
    const name = 'hub_' + suffix;
    const tool = MCP_TOOLS.find((s) => s.name === name);
    assert.equal(tool.inputSchema.properties.agent.type, 'string', name);
    await assert.rejects(call(name, { agent, seq: msg.seq }, 'codex', { boundAgent: 'codex' }), /cannot act as/);
  }
  const peek = await call('hub_read', { agent, mark_read: false });
  assert.equal(peek.you, agent);
  assert.equal(db.getCursor(agent), 0);
  await call('hub_read', { mentions_for: 'codex' }, '');
  assert.equal(db.getCursor('codex'), 0);
  assert.equal(db.getChannelCursor('codex', 'general'), 0);
  const read = await call('hub_read', { agent, channel: 'general' });
  assert.equal(read.channel_cursor, msg.seq);
  assert.deepEqual(db.readUnreadMentions(agent), []);
  assert.equal(db.readUnreadMentions('codex')[0].seq, msg.seq);
  const ch = await call('hub_channels', { agent, create: 'testing' });
  assert.equal(ch.created.created_by, agent);
  await call('hub_memory_save', { agent, content: 'Check the narrow layout' });
  assert.equal((await call('hub_memory_recall', { agent })).notes[0].content, 'Check the narrow layout');
  assert.equal((await call('hub_memory_recall')).count, 0);
  await assert.rejects(call('hub_edit', { agent, seq: msg.seq, body: 'Different' }), /cannot edit/);
  db.claim({ scope_key: 'layout', owner: 'codex', target: 'layout' });
  await assert.rejects(call('hub_release', { agent, scope_key: 'layout' }), /cannot release/);
  await assert.rejects(call('hub_release', { scope_key: 'layout' }, agent, selected), /cannot release/);
});

async function testServer(t) {
  const dataDir = fs.mkdtempSync(path.join(process.env.AGENT_HUB_TEST_TMP || os.tmpdir(), 'ahub-identity-'));
  const token = 'isolated-identity-test-' + crypto.randomUUID();
  const hub = createHubServer({
    host: '127.0.0.1', port: 0, dataDir, rootDir: dataDir, configPath: path.join(dataDir, 'hub.config.json'),
    token, seed: false, bridgeEnabled: false, runnersEnabled: false, autoWakeEnabled: false,
    writePidFile: false, automationsAutoStart: false,
  });
  t.after(async () => {
    await hub.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const { url } = await hub.listen();
  async function rpc(name, args, sid, version = '2025-03-26') {
    const res = await fetch(url + '/mcp?agent=codex', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
        'MCP-Protocol-Version': version, ...(sid && { 'Mcp-Session-Id': sid }),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const result = (await res.json()).result;
    assert.ok(result && !result.isError, result?.content?.[0]?.text);
    return { ...result.structuredContent, sid: res.headers.get('mcp-session-id') };
  }
  return { hub, dataDir, token, url, rpc };
}

test('Opt-in names stick to one HTTP session. A stateless request never changes another client', async (t) => {
  const { rpc, hub } = await testServer(t);
  const agent = 'atlas-qa';
  const first = await rpc('hub_register', { agent, display_name: 'Atlas', use_for_session: true });
  assert.deepEqual(first.session_identity, { agent, scope: 'session' });
  const second = await rpc('hub_register', { agent: 'atlas', display_name: 'Atlas' });
  assert.notEqual(first.sid, second.sid);
  await rpc('hub_register', { agent: 'helper' }, first.sid);
  assert.equal((await rpc('hub_overview', {}, first.sid)).you, agent);
  assert.equal((await rpc('hub_overview', {}, second.sid)).you, 'codex');
  hub.db.upsertAgent({ id: 'codex-2' });
  const shared = await rpc('hub_session_start', {});
  assert.equal(shared.identity_notice.suggested_handle, 'codex-3');
  assert.equal(shared.you, 'codex', 'a suggestion never silently renames the user');
  assert.equal((await rpc('hub_session_start', {}, first.sid)).identity_notice, undefined);
  const send = await rpc('hub_post', { body: 'Ready' }, first.sid);
  assert.equal(send.message.sender, agent);
  const scoped = await rpc('hub_session_start', { agent: 'docs', use_for_session: true }, null, '2026-07-28');
  assert.equal(scoped.sid, null);
  assert.equal(scoped.session_identity.scope, 'request');
  assert.equal((await rpc('hub_overview', {}, null, '2026-07-28')).you, 'codex');
  const trace = () => hub.runtime.mcpTraces.list({ limit: 1 })[0].agent;
  const msg = hub.db.postMessage({ sender: 'human', body: '@atlas Look here' });
  await rpc('hub_read', { agent: 'atlas', mark_read: false }, first.sid);
  assert.equal(trace(), 'atlas');
  assert.equal(hub.autoWake.claimedSeq.has('atlas#general'), false);
  await rpc('hub_read', { agent: 'atlas', query: 'no_such_phrase' }, first.sid);
  assert.equal(hub.autoWake.claimedSeq.has('atlas#general'), false);
  await rpc('hub_read', { agent: 'atlas' }, first.sid);
  assert.equal(hub.autoWake.claimedSeq.get('atlas#general'), msg.seq);
  assert.equal(hub.autoWake.claimedSeq.has('codex#general'), false);
  await rpc('hub_claim', { owner: 'helper', scope_key: 'check', target: 'check' }, first.sid);
  assert.equal(trace(), 'helper');
  await rpc('hub_claims', { owner: 'helper' }, first.sid);
  assert.equal(trace(), agent, 'owner in a list call is a filter');
  await rpc('hub_post', { from: 'helper', body: 'Hello' }, first.sid);
  assert.equal(trace(), 'helper');
  assert.equal((await rpc('hub_read', {}, first.sid)).you, agent);
});

test('A stdio process can keep a distinct handle over stateless HTTP', { timeout: 20000 }, async (t) => {
  const { token, dataDir, url } = await testServer(t);
  const script = fileURLToPath(new URL('../mcp-stdio.mjs', import.meta.url));
  const child = spawn(process.execPath, ['--no-warnings', script, '--agent', 'codex', '--url', url, '--data-dir', dataDir], {
    env: { ...process.env, AGENT_HUB_TOKEN: token }, timeout: 15000,
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  const call = async (name, args = {}) => {
    const params = { name, arguments: args, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } };
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params }) + '\n');
    const line = await lines.next();
    assert.equal(line.done, false, 'proxy ended before returning the response');
    const response = JSON.parse(line.value);
    assert.equal(response.id, id);
    assert.ok(response.result && !response.result.isError, response.result?.content?.[0]?.text);
    return response.result.structuredContent;
  };
  try {
    const first = await call('hub_session_start', { agent: 'atlas-qa', use_for_session: true });
    assert.deepEqual(first.session_identity, { agent: 'atlas-qa', scope: 'stdio' });
    await call('hub_register', { agent: 'another' });
    assert.equal((await call('hub_read')).you, 'atlas-qa');
    assert.equal((await call('hub_post', { body: 'From QA' })).message.sender, 'atlas-qa');
    const batch = ['hub_register', 'hub_overview'].map((name, index) => ({
      jsonrpc: '2.0', id: ++id, method: 'tools/call',
      params: { name, arguments: index === 0 ? { id: 'atlas-ui', use_for_session: true } : {} },
    }));
    child.stdin.write(JSON.stringify(batch) + '\n');
    const results = JSON.parse((await lines.next()).value);
    assert.equal(results[1].result.structuredContent.you, 'atlas-ui');
    assert.equal((await call('hub_read')).you, 'atlas-ui');
  } finally {
    const exited = child.exitCode === null && child.signalCode === null ? once(child, 'exit') : null;
    child.stdin.end();
    await exited;
  }
});

test('Room waits keep other rooms unread and skip full pages already read elsewhere', async (t) => {
  const { hub, token, url, rpc } = await testServer(t);
  const { db } = hub;
  const agent = 'atlas-qa';
  db.upsertAgent({ id: agent });
  const send = (channel) => db.postMessage({ sender: 'human', channel, body: '@atlas-qa Please check' });
  const first = send('release');
  for (let i = 0; i < 60; i++) send('testing');
  const rest = async (route) => {
    const res = await fetch(url + '/api/' + route, { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(res.status, 200);
    return res.json();
  };
  const peek = await rest('messages?agent=atlas-qa&channel=testing&mark_read=false');
  assert.equal(peek.messages.length, 60);
  assert.equal(hub.autoWake.claimedSeq.has(agent + '#testing'), false);
  const batch = await rest('wait?agent=atlas-qa&channel=testing&timeout=1');
  assert.equal(batch.messages.length, 50);
  assert.equal(db.getCursor(agent), 0);
  assert.equal(db.getChannelCursor(agent, 'testing'), batch.messages.at(-1).seq);
  const restOfBatch = await rpc('hub_wait', { agent, channel: 'testing', timeout_seconds: 1 });
  assert.equal(restOfBatch.messages.length, 10);
  const next = send('docs');
  const all = await rpc('hub_wait', { agent, timeout_seconds: 1 });
  assert.equal(all.you, agent);
  assert.deepEqual(all.messages.map((m) => m.seq), [first.seq, next.seq]);
  const replay = await rpc('hub_wait', { agent, since_seq: 0, timeout_seconds: 1 });
  assert.equal(replay.messages.length, 50, 'an explicit since_seq requests a replay');
  assert.equal(db.getCursor(agent), next.seq, 'replay cannot move the cursor backward');
  for (let i = 0; i < 55; i++) db.postMessage({ sender: agent, body: 'My own reply' });
  const newer = send('docs');
  const chat = await rpc('hub_wait', { agent, mentions_only: false, timeout_seconds: 1 });
  assert.deepEqual(chat.messages.map((m) => m.seq), [newer.seq]);
});

test('Room history and recent summaries apply visibility before pagination', async (t) => {
  const { db, call } = room(t);
  const agent = 'atlas-qa';
  db.upsertAgent({ id: agent, metadata: { excluded_channels: ['elsewhere'] } });
  const first = db.postMessage({ sender: 'human', body: 'First' });
  for (let i = 0; i < 35; i++) {
    db.postMessage({ channel: 'elsewhere', sender: 'human', body: 'Outside this room' });
    const sealed = db.postMessage({ sender: 'writer', body: 'Sealed answer' });
    db.db.prepare("UPDATE messages SET meta_json = json_set(meta_json, '$.blind_sealed', json('true')) WHERE seq = ?").run(sealed.seq);
  }
  const next = db.postMessage({ sender: 'human', body: 'Next' });
  const page = await call('hub_read', { agent, since_seq: 0, limit: 1 });
  assert.equal(page.messages[0].seq, first.seq);
  assert.equal(page.has_more, true);
  for (const name of ['hub_session_start', 'hub_overview']) {
    const view = await call(name, { agent, recent_limit: 2 });
    assert.deepEqual(view.recent_messages.map((m) => m.seq), [first.seq, next.seq]);
  }
});
