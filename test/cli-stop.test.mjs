import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { stopLocalHub } from '../cli.mjs';
import { createRoomStop, removeOwnedPidFile } from '../src/room-stop.mjs';

const runtime = { config: { dataDir: 'test-room' }, baseUrl: 'http://127.0.0.1:18790' };
const token = 'test-only-room-secret';
const instance = crypto.createHash('sha256').update(runtime.config.dataDir).digest('hex').slice(0, 20);
const failure = (code) => Object.assign(new Error(code), { code });
const owner = { token, instance, port: 18790, pid: 1234, readPid: () => '1234\n' };

// No filesystem, network, real clock waits, or OS process operations.
function fixture({ closesAfter = 100 } = {}) {
  let elapsed = 0;
  const calls = [];
  const server = createRoomStop(owner);
  const io = {
    selfPid: 500,
    readPid() {
      if (elapsed >= closesAfter) throw failure('ENOENT');
      return '1234\n';
    },
    readToken: () => token,
    now: () => elapsed,
    wait: async (ms) => { elapsed += ms; },
    async request(endpoint, options) {
      const url = new URL(endpoint);
      if (options.method === 'POST') {
        calls.push([url.origin, url.pathname, options.redirect, JSON.stringify(options).includes(token)]);
        const receipt = server.accept(JSON.parse(options.body));
        return { status: receipt ? 202 : 403, json: async () => receipt };
      }
      const nonce = url.searchParams.get('nonce');
      calls.push([url.origin, url.pathname, options.redirect, /^[a-f0-9]{32}$/.test(nonce)]);
      const proof = crypto.createHmac('sha256', token).update(nonce).digest('hex');
      const health = { ok: true, service: 'agent-hub', instance_id: instance, pid: 1234, proof, ...server.health(nonce) };
      return { ok: true, json: async () => health };
    },
  };
  return { io, calls };
}

test('CLI stop rejects unsafe PIDs before any probe', async () => {
  for (const raw of ['', '0', '1', '-1', '-42', '+42', '01', '1e3', '0x80', '2.5', '12\n34',
    '2147483648', '4294967295', '9007199254740993', '500\n']) {
    const { io, calls } = fixture();
    io.readPid = () => raw;
    await assert.rejects(stopLocalHub(runtime, io), /Invalid Agent Hub PID/, raw);
    assert.deepEqual(calls, []);
  }
  const { io, calls } = fixture();
  io.readPid = () => { throw failure('ENOENT'); };
  await assert.rejects(stopLocalHub(runtime, io), /No PID file/);
  assert.deepEqual(calls, []);
});

test('CLI stop refuses indirect destinations, missing credentials and offline rooms', async () => {
  const { io, calls } = fixture();
  for (const baseUrl of ['https://example.org', 'http://127.0.0.1.example.org', 'http://[::1]/proxy']) {
    await assert.rejects(stopLocalHub({ ...runtime, baseUrl }, io), /direct local/);
  }
  await assert.rejects(stopLocalHub(runtime, { ...io, readToken: () => '' }), /existing token/);
  await assert.rejects(stopLocalHub(runtime, { ...io, request: async () => { throw failure('ETIMEDOUT'); } }), /Cannot verify/);
  assert.deepEqual(calls, []);
});

test('CLI stop requires a matching local service, PID, instance and bound proof', async () => {
  for (const change of [{ ok: false }, { service: 'other' }, { pid: '1234' }, { pid: 3456 }, { pid: undefined },
    { instance_id: 'other' }, { stop_id: '0'.repeat(32) }, { owner_proof: undefined }, { owner_proof: '0'.repeat(64) }]) {
    const { io, calls } = fixture();
    const request = io.request;
    io.request = async (...args) => {
      const response = await request(...args);
      Object.assign(await response.json(), change);
      return response;
    };
    await assert.rejects(stopLocalHub(runtime, io), /Cannot verify/);
    assert.deepEqual(calls, [[runtime.baseUrl, '/health', 'error', true]]);
  }
  const { io, calls } = fixture();
  io.readToken = () => 'different-test-room-secret';
  await assert.rejects(stopLocalHub(runtime, io), /Cannot verify/);
  assert.equal(calls.length, 1);
});

test('CLI stop waits for a hub that is still stopping its agents and writing a checkpoint', async () => {
  await stopLocalHub(runtime, fixture({ closesAfter: 9500 }).io);
  await assert.rejects(stopLocalHub(runtime, fixture({ closesAfter: 60_000 }).io));
});

test('CLI stop refuses a PID file replaced during verification', async () => {
  const { io, calls } = fixture();
  io.readPid = () => calls.length ? '5678\n' : '1234\n';
  await assert.rejects(stopLocalHub(runtime, io), /changed/);
  assert.equal(calls.length, 1);
});

test('CLI stop diagnoses a legacy room without sending a stop command', async () => {
  const { io, calls } = fixture();
  const request = io.request;
  io.request = async (...args) => {
    const response = await request(...args);
    const health = await response.json();
    delete health.stop_id;
    delete health.owner_proof;
    return response;
  };
  await assert.rejects(stopLocalHub(runtime, io), /launcher.*Ctrl\+C.*updated server/);
  assert.equal(calls.length, 1);
});

test('standalone room accepts only one stop signed for this start and current PID file', () => {
  const server = createRoomStop(owner);
  const nonce = 'a'.repeat(32);
  const health = server.health(nonce);
  const proof = crypto.createHmac('sha256', token)
    .update(`agent-hub:stop:${nonce}:${instance}:18790:1234:${health.stop_id}`).digest('hex');
  for (const input of [null, [], 'bad', {}, { nonce: [nonce], proof }]) assert.equal(server.accept(input), null);
  assert.equal(server.accept({ nonce, proof: health.owner_proof }), null);
  assert.equal(server.accept({ nonce: 'b'.repeat(32), proof }), null);
  assert.equal(createRoomStop(owner).accept({ nonce, proof }), null, 'same PID reused by a new server');
  assert.equal(server.accept({ nonce, proof }).accepted, true);
  assert.equal(server.accept({ nonce, proof }), null, 'replay');
  for (const readPid of [() => '5678\n', () => { throw failure('ENOENT'); }]) {
    const replaced = createRoomStop({ ...owner, readPid });
    const stale = crypto.createHmac('sha256', token)
      .update(`agent-hub:stop:${nonce}:${instance}:18790:1234:${replaced.health(nonce).stop_id}`).digest('hex');
    assert.equal(replaced.accept({ nonce, proof: stale }), null);
  }
});

test('CLI stop never retries a failed or unverified acknowledgment', async () => {
  for (const outcome of ['lost', 'denied', 'forged']) {
    const { io, calls } = fixture();
    const request = io.request;
    io.request = async (endpoint, options) => {
      const response = await request(endpoint, options);
      if (options.method !== 'POST') return response;
      if (outcome === 'lost') throw failure('ETIMEDOUT');
      if (outcome === 'denied') return { status: 403 };
      return { status: 202, json: async () => ({ accepted: true, proof: JSON.parse(options.body).proof }) };
    };
    await assert.rejects(stopLocalHub(runtime, io), /not acknowledged/);
    assert.equal(calls.length, 2);
  }
});

test('CLI stop reports timeout, replacement or unreadable PID record after acceptance', async () => {
  for (const [outcome, expected] of [['1234\n', /Timed out/], ['5678\n', /changed/], [null, /EACCES/]]) {
    const { io, calls } = fixture();
    io.readPid = () => {
      if (calls.length < 2) return '1234\n';
      if (!outcome) throw failure('EACCES');
      return outcome;
    };
    await assert.rejects(stopLocalHub(runtime, io), expected);
    assert.equal(calls.length, 2);
  }
});

test('CLI stop pins localhost, sends no secret and waits for server cleanup after acceptance', async () => {
  const { io, calls } = fixture();
  const baseUrl = 'http://localhost:18790';
  assert.equal(await stopLocalHub({ ...runtime, baseUrl }, io), 1234);
  assert.deepEqual(calls, [
    [runtime.baseUrl, '/health', 'error', true], [runtime.baseUrl, '/api/room/stop', 'error', false],
  ]);
});

test('PID cleanup retries transient locks, stops on replacement and bounds persistent errors', async () => {
  for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
    let attempts = 0;
    const delays = [];
    await removeOwnedPidFile(1234, owner.readPid, () => {
      if (++attempts === 1) throw failure(code);
    }, (ms) => delays.push(ms));
    assert.equal(attempts, 2);
    assert.deepEqual(delays, [50]);
  }
  let pid = '1234', attempts = 0;
  const busy = () => { attempts++; throw failure('EBUSY'); };
  await removeOwnedPidFile(1234, () => pid, busy, () => { pid = '5678'; });
  assert.equal(attempts, 1);
  attempts = 0;
  await removeOwnedPidFile(1234, owner.readPid, busy, () => {});
  assert.equal(attempts, 4);
});
