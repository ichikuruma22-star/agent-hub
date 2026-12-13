// Run the actual welcome scripts with controllable Tauri replies and no network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';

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
