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

// Import the real proxy once in this test file's isolated process. All transport
// events run in microtasks, so one turn drains retries without wall-clock sleeps.
test('stdio retries only requests known to be safe after transport failure', async (t) => {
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
  t.after(() => {
    process.argv = argv;
    rmSync(dir, { recursive: true, force: true });
  });

  let handle, attempts;
  t.mock.method(http, 'request', (options, onResponse) => {
    const req = new EventEmitter();
    let body = '';
    req.setTimeout = () => {};
    req.write = (data) => { body += data; };
    req.end = () => queueMicrotask(() => {
      const res = Object.assign(new EventEmitter(), { statusCode: 200, headers: {} });
      const respond = (value) => {
        onResponse(res);
        res.emit('data', Buffer.from(JSON.stringify(value)));
        res.emit('end');
        res.emit('close');
      };
      if (options.path === '/health') return respond({ ok: true });
      attempts++;
      handle({ req, rpc: JSON.parse(body), respond, res, onResponse });
    });
    return req;
  });
  await import('../mcp-stdio.mjs');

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
    const reply = await send(rpc, ({ req, respond }) => {
      if (attempts === 1) return fail(req, rpc === post ? 'ECONNREFUSED' : 'ECONNRESET');
      respond({ jsonrpc: '2.0', id: rpc.id, result: {} });
    }, 2);
    assert.deepEqual(reply.result, {});
  }

  const refused = await send(post, ({ req }) => fail(req, 'ECONNREFUSED'), 2);
  assert.match(refused.error.message, /ECONNREFUSED/);
  assert.doesNotMatch(refused.error.message, /outcome unknown/i);

  const listing = { ...ping, id: 1, method: 'resources/list' };
  const safeBatch = await send([ping, listing], ({ req, respond, rpc }) => {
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

  const framed = await send(post, ({ req }) => fail(req, attempts === 1 ? 'ECONNREFUSED' : 'ECONNRESET'), 2, true);
  assert.match(framed.error.message, /outcome unknown/i);
});
