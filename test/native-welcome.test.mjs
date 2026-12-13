// Run the actual welcome scripts with controllable Tauri replies and no network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import {
  createRoomConnection, forgetRoom, normalizeRoomUrl, readRooms, rememberRoom, writeRooms,
} from '../mobile/welcome/rooms.js';

function element() {
  const handlers = new Map();
  return {
    dataset: {},
    addEventListener(name, fn) { handlers.set(name, fn); },
    fire(name, detail = {}) { return handlers.get(name)({ preventDefault() {}, ...detail }); },
    setAttribute(key, value) { this[key] = value; },
    focus() { this.focused = true; },
  };
}

function desktop(invoke) {
  const dir = new URL('../desktop/welcome/', import.meta.url);
  const html = readFileSync(new URL('index.html', dir), 'utf8');
  const fields = {};
  for (const [tag, id] of html.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)) {
    fields[id] = { ...element(), hidden: /\bhidden\b/.test(tag) };
  }
  const card = element();
  const document = { ...element(), querySelector: () => card, getElementById: (id) => fields[id] };
  const window = { location: { search: '' }, __TAURI__: { core: { invoke } }, dispatchEvent() {} };
  runInNewContext(readFileSync(new URL('startup.js', dir), 'utf8'), {
    document, window, CustomEvent, URLSearchParams,
  });
  return { ...fields, document, status: window.__ahubConnectStatus };
}

test('desktop keeps edits through a late room lookup and repeated status events', async () => {
  const pending = Promise.withResolvers();
  const calls = [];
  const ui = desktop((cmd) => { calls.push(cmd); return pending.promise; });
  const ask = { phase: 'error', action: 'open_settings', message: 'Choose a room.' };
  ui.status(ask);
  assert.equal(ui.roomPort.focused, true);
  assert.equal(ui.saveConnectBtn.disabled, true);
  ui.roomPort.value = '19992';
  ui.roomForm.fire('input', { target: ui.roomPort });
  ui.status(ask);
  pending.resolve({ port: 18791, directory: 'sandbox', close_to_tray: false });
  await setImmediate();
  assert.deepEqual(calls, ['get_room_config']);
  assert.equal(ui.roomPort.value, '19992');
  assert.equal(ui.roomDir.value, 'sandbox');
  assert.equal(ui.closeToTray.checked, false);
  assert.equal(ui.saveConnectBtn.disabled, false);
  assert.equal(ui.actions.hidden, true);
  ui.document.fire('keydown', { key: 'Escape' });
  assert.equal(ui.roomForm.hidden, true);
  assert.equal(ui.settingsToggle.focused, true);
  ui.settingsToggle.fire('click');
  assert.equal(ui.roomPort.value, '18791');
});

test('desktop retries a failed save once and preserves the tray preference when unavailable', async () => {
  const calls = [];
  const saved = Promise.withResolvers();
  const config = { port: 18791, close_to_tray: true, tray_available: false };
  const ui = desktop(async (cmd, payload) => {
    calls.push(cmd);
    if (cmd === 'save_room_config') {
      assert.equal(payload.closeToTray, true);
      if (calls.length === 2) throw new Error('Read-only folder');
      return saved.promise;
    }
    return config;
  });
  ui.status({ phase: 'error', action: 'open_settings' });
  await setImmediate();
  assert.equal(ui.closeToTray.disabled, true);
  assert.equal(ui.closeToTray.checked, false);
  await ui.roomForm.fire('submit');
  assert.match(ui.formError.textContent, /Read-only folder/);
  assert.equal(ui.saveConnectBtn.disabled, false);
  const retry = ui.roomForm.fire('submit');
  await ui.roomForm.fire('submit');
  saved.resolve(config);
  await retry;
  assert.deepEqual(calls, ['get_room_config', 'save_room_config', 'save_room_config', 'reconnect_room']);
  assert.equal(ui.roomForm.hidden, true);
});

test('mobile normalizes a legacy default once and never restores a removed room on reload', () => {
  const local = new Map([
    ['ahub_mobile_room_url', 'https://TEAM.example/desk'],
    ['ahub_mobile_saved_rooms', JSON.stringify([
      { url: 'https://team.example/desk/', label: 'Studio' },
      { url: 'https://team.example/desk', label: 'Duplicate' },
      { url: 'https://work.example/' },
      null,
    ])],
  ]);
  const storage = {
    getItem(key) { return local.get(key); },
    setItem(key, value) { local.set(key, value); },
    removeItem(key) { local.delete(key); },
  };
  const initial = readRooms(storage);
  assert.equal(initial.active, 'https://team.example/desk/');
  assert.equal(initial.rooms.length, 2);
  writeRooms(storage, forgetRoom(initial, initial.active));
  const next = readRooms(storage);
  assert.equal(next.active, '', 'deleting the default must not auto-connect to a different room');
  assert.deepEqual(next.rooms.map((r) => r.url), ['https://work.example/']);
  writeRooms(storage, initial);
  assert.deepEqual(readRooms(storage), initial);
});

test('mobile saved rooms retain names, repair invalid history and keep the latest 12', () => {
  const initial = readRooms({ getItem: (k) => k.endsWith('_url') ? 'studio.example' : '{' });
  assert.equal(initial.active, 'https://studio.example/');
  assert.equal(initial.rooms.length, 1);
  const named = rememberRoom(initial, initial.active, 'Studio', '4.1.0');
  let list = rememberRoom(named, initial.active, '', '');
  assert.equal(list.rooms.length, 1);
  assert.equal(list.rooms[0].label, 'Studio');
  assert.equal(list.rooms[0].version, '4.1.0');
  for (let i = 0; i < 12; i++) {
    list = rememberRoom(list, normalizeRoomUrl(`room-${i}.example`), '', '');
  }
  assert.equal(list.rooms.length, 12);
  assert.equal(list.rooms[0].url, 'https://room-11.example/');
  assert.equal(list.rooms.at(-1).url, 'https://room-0.example/');
});

test('mobile ignores late results from a check even if abort does not stop it', async () => {
  const check = Promise.withResolvers();
  const events = [];
  const connection = createRoomConnection({
    pin: (url) => events.push(url),
    check: () => check.promise,
  });
  const done = connection.connect('https://studio.example/', {
    open: () => events.push('opened'), failed: () => events.push('failed'),
  });
  connection.cancel();
  check.reject(new Error('Old room'));
  await done;
  assert.deepEqual(events, []);
});

test('mobile never navigates for a cancelled pairing and serializes the replacement', async () => {
  const first = 'https://studio.example/';
  const second = 'https://other.example/';
  const pin = Promise.withResolvers();
  const events = [];
  const connection = createRoomConnection({
    check: async (url) => url === first ? 'old' : 'new',
    pin: (url) => {
      events.push(url);
      if (url === first) return pin.promise;
    },
  });
  const actions = { open: (ver) => events.push(ver), failed: (msg) => events.push(msg) };
  const a = connection.connect(first, actions);
  await setImmediate();
  connection.cancel(true);
  const b = connection.connect(second, actions);
  await setImmediate();
  assert.deepEqual(events, [first]);
  pin.resolve();
  await Promise.all([a, b]);
  assert.deepEqual(events, [first, null, second, 'new']);
});

test('mobile only saves or opens after a successful native pairing', async () => {
  const actions = [];
  const connection = createRoomConnection({
    check: async () => '4.1.0',
    pin: async (url) => {
      if (url) throw new TypeError('Pairing failed');
      actions.push('cleared');
    },
  });
  await connection.connect('https://studio.example/', {
    open: () => actions.push('opened'),
    failed: (text, canOpen) => actions.push(canOpen ? 'offered fallback' : 'failed'),
  });
  await setImmediate();
  assert.deepEqual(actions, ['failed', 'cleared']);
});
