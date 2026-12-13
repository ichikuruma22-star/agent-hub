// Browser-only tests run separately so npm test and the shipped app stay dependency-free.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { chromium, webkit } from 'playwright';
import { createHubServer } from '../../src/server.mjs';
import { Keychain, memoryBackend } from '../../src/runners/keychain.mjs';

async function withRoom(t, engine, check) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ahub-ui-'));
  const token = randomBytes(24).toString('hex');
  let hub, browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      try { await hub?.close(); }
      finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
    }
  });
  hub = createHubServer({
    host: '127.0.0.1', port: 0, token, seed: false, writePidFile: false,
    rootDir: root, homeDir: root, setupHomeDir: root, dataDir: path.join(root, 'room'),
    configPath: path.join(root, 'hub.config.json'),
    autoWakeEnabled: false, runnersEnabled: false, bridgeEnabled: false, automationsAutoStart: false,
    secretKeychain: new Keychain({ backend: memoryBackend() }),
  });
  const { url } = await hub.listen();
  hub.db.updateWorkspace('default', { cwd: root });
  hub.db.upsertAgent({ id: 'human', display_name: 'You', role: 'human', status: 'online' });
  browser = await engine.launch();
  const page = await browser.newPage({
    viewport: { width: 320, height: 530 }, serviceWorkers: 'block', reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const post = async (route, data) => {
    const response = await page.request.post(url + route, { data });
    assert.ok(response.ok(), `${route} returned ${response.status()}`);
    return response;
  };
  await post('/api/auth/login', { token });
  await page.addInitScript(() => {
    window.__ahubChangeRoom = () => {};
    localStorage.setItem('ahub_workspace_mode_v1', 'simple');
  });
  await check({ page, post, db: hub.db, url });
  assert.deepEqual(errors, []);
}

// Let resize observers and their scheduled scroll adjustments finish.
async function resize(page, height) {
  await page.setViewportSize({ width: 320, height });
  await page.evaluate(() => new Promise((done) => {
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)));
  }));
}

async function atLatest(page) {
  await page.waitForFunction(() => {
    const chat = document.getElementById('viewChat');
    return Math.abs(chat.scrollHeight - chat.scrollTop - chat.clientHeight) < 3;
  });
}

async function firstMessage({ page, url, post }) {
  await page.goto(url);
  await page.locator('.mission-card').waitFor();
  await page.locator('#connIndicator.conn-live').waitFor();
  const pane = page.locator('#viewChat');
  const box = page.locator('#msgInput');
  const jump = page.locator('#jumpBottomBtn');
  assert.equal(await pane.evaluate(el => el.scrollTop), 0);
  await box.fill('First message');
  await resize(page, 274);
  assert.equal(await page.locator('#mobileBottomNav').isVisible(), false);
  await box.press('Enter');
  await page.locator('#messageList').getByText('First message', { exact: true }).first().waitFor();
  await atLatest(page);
  assert.equal(await jump.isVisible(), false);
  await resize(page, 530);
  const send = n => post('/api/messages', {
    sender: 'human', channel: 'general', wake: false, body: `Message ${n} about the new menu.`,
  });
  for (let n = 2; n <= 9; n++) await send(n);
  await page.locator('#messageList').getByText('Message 9 about').first().waitFor();
  await atLatest(page);
  await box.focus();
  await resize(page, 274);
  await atLatest(page);

  // A reader looking at an earlier post must not be pulled back to the bottom.
  await pane.evaluate(el => { el.scrollTop = 27; });
  await page.waitForFunction(() => document.getElementById('viewChat').scrollTop === 27);
  await resize(page, 530);
  await resize(page, 274);
  await send(10);
  await jump.waitFor();
  assert.equal(await pane.evaluate(el => el.scrollTop), 27);
  await pane.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await jump.waitFor({ state: 'hidden' });
  await atLatest(page);
}

async function assertFits(page) {
  const bounds = await page.evaluate(() => ({
    bottom: document.getElementById('sendBtn').getBoundingClientRect().bottom,
    top: document.getElementById('msgInput').getBoundingClientRect().top,
    width: document.documentElement.scrollWidth,
    height: innerHeight,
  }));
  assert.ok(bounds.bottom <= bounds.height && bounds.top > 0 && bounds.width === 320, JSON.stringify(bounds));
}

async function compare({ page, url, post, db }) {
  const handles = ['atlas', 'atlas-qa', 'atlas-docs', 'atlas-api'];
  for (const id of handles) {
    db.upsertAgent({ id, display_name: 'Atlas', client: 'codex', role: id, status: 'working' });
  }
  await post('/api/onboarding/dismiss', {});
  await page.goto(url);
  await page.locator('#connIndicator.conn-live').waitFor();
  const box = page.locator('#msgInput');
  const bar = page.locator('#notifyBar');
  const summary = bar.locator('[data-toggle-notify-list]');
  const toggle = bar.locator('[data-toggle-blind-compose]');
  const send = page.locator('#sendBtn');
  await box.fill('@atl');
  await page.locator('[data-pick-mention="atlas-qa"]').click();
  assert.equal((await box.inputValue()).trim(), '@atlas-qa');
  const draft = handles.map(id => '@' + id).join(' ') + ' Review the menu.';
  await box.fill(draft);
  await resize(page, 274);
  assert.match(await summary.innerText(), /4 recipients/);
  assert.equal(await bar.locator('.notify-chip:visible').count(), 0);
  // Exercise a real pointer down/up. A blur can move the button between them.
  await summary.click();
  assert.equal(await summary.getAttribute('aria-expanded'), 'true');
  assert.equal(await bar.locator('.notify-chip:visible').count(), 4);
  for (const id of handles) assert.ok((await bar.innerText()).includes('@' + id));
  await assertFits(page);
  await summary.click();
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  await box.fill('@atlas Check');
  assert.equal(await send.isDisabled(), true);
  assert.equal(await bar.locator('.notify-blind-hint').isVisible(), true);
  await box.fill(draft + ' @unknown-guest');
  assert.equal(await bar.locator('.notify-problem').isVisible(), true);
  assert.equal(await summary.isVisible(), false);
  await box.fill(draft);
  await resize(page, 219);
  await assertFits(page);
  await resize(page, 274);
  await assertFits(page);
  await send.click();
  await page.locator('#rightPanel.open #threadTitle:focus').waitFor();
  await resize(page, 530);
  await page.locator('#threadMode').getByText(/Blind compare.*4 agents/i).first().waitFor();
  await page.locator('#closeThreadBtn').click();
  assert.equal(await page.locator('#rightPanel.open').count(), 0);
  assert.equal(await box.inputValue(), '');
}

for (const engine of [chromium, webkit]) {
  test(`${engine.name()} • follow new posts until the reader scrolls back`, t => withRoom(t, engine, firstMessage));
  test(`${engine.name()} • address same-name agents and compare on a short screen`, t => withRoom(t, engine, compare));
}
