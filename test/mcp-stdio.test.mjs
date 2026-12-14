import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { HubDB } from '../src/db.mjs';
import { executeTool } from '../src/mcp-core.mjs';

const call = (id, name, args = {}) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
const ping = { jsonrpc: '2.0', id: 0, method: 'ping' };
const post = call('post', 'hub_post', { channel: 'general', body: 'synthetic', wake: false });
const fail = (req, code = 'ECONNRESET') => req.emit('error', Object.assign(new Error(code), { code }));

// Import a fresh proxy per mode. All transport events run in microtasks,
// so one turn drains retries without wall-clock sleeps.
async function setupStdio(t, claudeChannel = false) {
  const dir = mkdtempSync(join(tmpdir(), 'hub-stdio-'));
  const argv = process.argv;
  const input = new PassThrough();
  const output = new PassThrough();
  const frames = [];
  output.on('data', (chunk) => frames.push(chunk.toString()));
  t.mock.getter(process, 'stdin', () => input);
  t.mock.getter(process, 'stdout', () => output);
  process.argv = [process.execPath, 'mcp-stdio.mjs', '--agent', 'writer', '--url', 'http://127.0.0.1:12345',
    '--data-dir', dir, '--config', join(dir, 'config.json')];
  if (claudeChannel) process.argv.push('--claude-channel');
  t.after(() => {
    process.argv = argv;
    rmSync(dir, { recursive: true, force: true });
  });

  const streams = [];
  let handle, attempts;
  t.mock.method(http, 'request', (options, onResponse) => {
    const req = new EventEmitter();
    req.destroy = () => { req.destroyed = true; };
    let body = '';
    req.setTimeout = () => {};
    req.write = (data) => { body += data; };
    req.end = () => queueMicrotask(() => {
      if (options.path.startsWith('/events?')) {
        const res = Object.assign(new PassThrough(), { statusCode: 200 });
        streams.push({ req, res, query: new URLSearchParams(options.path.slice('/events?'.length)) });
        return onResponse(res);
      }
      const res = Object.assign(new EventEmitter(), { statusCode: 200, headers: {} });
      const respond = (value) => {
        onResponse(res);
        res.emit('data', Buffer.from(JSON.stringify(value)));
        res.emit('end');
        res.emit('close');
      };
      if (options.path === '/health') return respond({ ok: true });
      attempts++;
      handle({ req, rpc: JSON.parse(body), respond, res, onResponse, attempts });
    });
    return req;
  });
  await import(claudeChannel ? '../mcp-stdio.mjs?channel' : '../mcp-stdio.mjs');

  async function send(rpc, handler, count = 1, framed = false) {
    handle = handler;
    attempts = 0;
    const body = JSON.stringify(rpc);
    input.write(framed ? `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}` : body + '\n');
    await setImmediate();
    assert.equal(attempts, count);
    assert.equal(frames.length, 1);
    const frame = frames.shift();
    if (!framed) return JSON.parse(frame);
    const [header, json] = frame.split('\r\n\r\n');
    assert.equal(header, `Content-Length: ${Buffer.byteLength(json)}`);
    return JSON.parse(json);
  }

  return { send, frames, streams, input };
}

test('stdio retries only requests known to be safe after transport failure', async (t) => {
  const { send, input, frames } = await setupStdio(t);
  const db = new HubDB(':memory:');
  t.after(() => db.close());
  db.ensureChannel('general');
  const notifications = [];
  const runtime = {
    db, config: { defaultHuman: 'human' }, getActiveWaiters: () => new Set(),
    postAndBroadcast(args) {
      const message = db.postMessage(args);
      notifications.push(message.seq);
      return { message };
    },
  };
  const lost = await send(post, async ({ req, rpc }) => {
    await executeTool(runtime, rpc.params.name, rpc.params.arguments, 'writer');
    fail(req);
  });
  assert.equal(lost.id, post.id);
  assert.match(lost.error.message, /outcome unknown/i);
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM messages').get().n, 1);
  assert.equal(notifications.length, 1);

  for (const rpc of [post, { ...ping, method: 'tools/list' }]) {
    const reply = await send(rpc, ({ req, respond, attempts }) => {
      if (attempts === 1) return fail(req, rpc === post ? 'ECONNREFUSED' : 'ECONNRESET');
      respond({ jsonrpc: '2.0', id: rpc.id, result: {} });
    }, 2);
    assert.deepEqual(reply.result, {});
  }

  const refused = await send(post, ({ req }) => fail(req, 'ECONNREFUSED'), 2);
  assert.match(refused.error.message, /ECONNREFUSED/);
  assert.doesNotMatch(refused.error.message, /outcome unknown/i);

  const listing = { ...ping, id: 1, method: 'resources/list' };
  const safeBatch = await send([ping, listing], ({ req, respond, rpc, attempts }) => {
    if (attempts === 1) return fail(req);
    respond(rpc.map(({ id }) => ({ jsonrpc: '2.0', id, result: {} })));
  }, 2);
  assert.deepEqual(safeBatch.map((r) => r.id), [0, 1]);

  for (const name of ['hub_read', 'hub_wait', 'hub_register', 'unknown_tool']) {
    const reply = await send(call(name, name), ({ req }) => fail(req));
    assert.match(reply.error.message, /outcome unknown/i);
  }
  const batch = await send([ping, post, { jsonrpc: '2.0', method: 'notifications/initialized' }],
    ({ req }) => fail(req));
  assert.deepEqual(batch.map((r) => r.id), [0, 'post']);
  for (const reply of batch) assert.match(reply.error.message, /outcome unknown/i);

  for (const event of ['aborted', 'error', 'close', 'end']) {
    const reply = await send(post, ({ res, onResponse }) => {
      onResponse(res);
      res.complete = false;
      res.emit('data', Buffer.from('{"jsonrpc":'));
      res.emit(event, new Error('interrupted'));
      if (event === 'aborted') {
        res.emit('error', new Error('late error'));
        res.emit('close');
      }
    });
    assert.match(reply.error.message, /outcome unknown/i);
  }

  for (const body of ['', '{"jsonrpc":"2.0","result":"private']) {
    const replies = await send([post, ping], ({ res, onResponse }) => {
      onResponse(res);
      res.complete = true;
      res.emit('data', Buffer.from(body));
      res.emit('end');
    });
    assert.deepEqual(replies.map((r) => r.id), ['post', 0]);
    for (const reply of replies) {
      assert.match(reply.error.message, /outcome unknown/i);
      assert.doesNotMatch(reply.error.message, /private/);
    }
  }

  let release;
  const first = await send(call('wait', 'hub_wait'), ({ rpc, respond }) => {
    const finish = () => respond({ jsonrpc: '2.0', id: rpc.id, result: {} });
    if (rpc.method === 'ping') return finish();
    release = finish;
    input.write(JSON.stringify(ping) + '\n');
  }, 2);
  assert.equal(first.id, 0);
  release();
  await setImmediate();
  assert.equal(JSON.parse(frames.shift()).id, 'wait');

  const framed = await send(post, ({ req, attempts }) => fail(req, attempts === 1 ? 'ECONNREFUSED' : 'ECONNRESET'), 2, true);
  assert.match(framed.error.message, /outcome unknown/i);
});

test('Claude channel drains truncated SSE replay before live mentions and resumes from complete events', async (t) => {
  const { send, frames, streams, input } = await setupStdio(t, true);
  const warnings = new PassThrough();
  t.mock.getter(process, 'stderr', () => warnings);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  const ready = (latest_seq, truncated = false, version) => event('ready', { latest_seq, truncated, version });
  const message = (seq, target = 'writer') => event('message', { seq, sender: 'other', mentions: [target] });
  const marker = (latest_seq, replayed, scanned_through_seq) =>
    event('replay_truncated', { truncated: true, latest_seq, replayed, scanned_through_seq });
  async function nextStream(since, agent = 'writer') {
    await setImmediate();
    assert.equal(streams.length, 1);
    const stream = streams.shift();
    assert.equal(stream.query.get('push_agent'), agent);
    assert.equal(stream.query.get('since_seq'), since === null ? null : String(since));
    return stream;
  }
  function checkMentions(...expected) {
    assert.deepEqual(frames.splice(0).map((frame) => {
      const rpc = JSON.parse(frame);
      assert.equal(rpc.method, 'notifications/claude/channel');
      return Number(rpc.params.meta.seq);
    }), expected);
  }

  await send({ id: 1, method: 'initialize', jsonrpc: '2.0' }, ({ respond }) => respond({ id: 1, result: {} }));
  const first = await nextStream(null);
  first.res.write(ready(1) + message(1));
  checkMentions();
  first.res.emit('end');
  t.mock.timers.tick(1000);

  // A live event can share the HTTP chunk with the replay terminator. It must
  // wait for the next page, even on an older server with no scan watermark.
  const page = await nextStream(1);
  const unrelated = Array.from({ length: 200 }, (_, i) => message(i + 2, 'someone')).join('');
  page.res.write(ready(202, true) + unrelated + marker(202, 200) + message(203));
  checkMentions();
  const tail = await nextStream(201);
  assert.equal(page.req.destroyed, true);
  page.res.write(message(204));
  tail.res.write(ready(203) + message(202) + message(203) + message(203));
  checkMentions(202, 203);

  // A half-received message is still owed. The new ready head cannot acknowledge it.
  tail.res.emit('end');
  t.mock.timers.tick(1000);
  const partial = await nextStream(203);
  partial.res.write(ready(900, true) + message(204) + message(205, 'someone') + message(206).slice(0, -1));
  partial.res.emit('close');
  t.mock.timers.tick(2000);
  const retry = await nextStream(205);
  retry.res.write(ready(900, true) + message(206) + marker(900, 1, 408));
  const hidden = await nextStream(408);
  hidden.res.write(ready(900, true, '4.3.0') + marker(900, 0, 702)); // Explicit watermark wins.
  const last = await nextStream(702);
  last.res.write(ready(900) + message(900));
  checkMentions(204, 206, 900);

  await send(call(2, 'hub_register', { use_for_session: true }), ({ respond }) => respond({
    id: 2, result: { structuredContent: { session_identity: { scope: 'stdio', agent: 'editor' } } },
  }));
  const changed = await nextStream(null, 'editor');
  last.res.write(message(901, 'editor'));
  changed.res.write(ready(0));
  changed.res.emit('end');
  t.mock.timers.tick(1000);

  // Empty filtered pages from these releases still account for at least 200 sequence numbers.
  for (const [since, version] of [[0, '4.1.0'], [200, '4.2.0'], [400, '4.3.0']]) {
    const empty = await nextStream(since, 'editor');
    empty.res.write(ready(601, true, version) + marker(601, 0) + message(602, 'editor'));
    checkMentions();
  }
  const recovered = await nextStream(600, 'editor');
  recovered.res.write(ready(602) + message(601, 'editor') + message(602, 'editor'));
  checkMentions(601, 602);
  assert.equal(warnings.read(), null);

  // No proof of an empty 200-row page means no guessed progress or retry loop.
  const known = ready(900, true, '4.3.0');
  let live = recovered;
  for (const invalid of [
    ready(900, true) + marker(900, 0),
    ready(900, true, '4.3.1') + marker(900, 0),
    ready(900, true, '4.3.0-beta') + marker(900, 0),
    ready(900, false, '4.3.0') + marker(900, 0),
    known + event('replay_truncated', { latest_seq: 900, replayed: 0, truncated: false }),
    known + marker(900, 1),
    known + marker(901, 0),
    known + marker(900, 0, null),
    ready(802, true, '4.3.0') + marker(802, 0),
    ready(900.5, true, '4.3.0') + marker(900.5, 0),
  ]) {
    live.res.emit('end');
    t.mock.timers.tick(1000);
    live = await nextStream(602, 'editor');
    live.res.write(invalid);
    t.mock.timers.tick(10000);
    await setImmediate();
    assert.equal(streams.length, 0, invalid);
    assert.match(warnings.read().toString(), /no SSE replay progress/);
  }
  live.res.write(message(901, 'editor'));
  checkMentions(901);
  input.end();
});
