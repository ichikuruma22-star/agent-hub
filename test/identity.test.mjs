import assert from 'node:assert/strict';
import test from 'node:test';
import { HubDB } from '../src/db.mjs';
import { executeTool } from '../src/mcp-core.mjs';

function room(t) {
  const db = new HubDB(':memory:');
  t.after(() => db.close());
  const runtime = { db, config: { defaultHuman: 'human' }, getActiveWaiters: () => new Set(), skillsHomeDir: '' };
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
