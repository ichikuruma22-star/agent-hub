// Browser-only tests run separately so npm test and the shipped app stay dependency-free.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { chromium, webkit } from 'playwright';
import { createHubServer } from '../../src/server.mjs';
import { Keychain, memoryBackend } from '../../src/runners/keychain.mjs';

async function withRoom(t, engine, check, mode = 'simple', opts = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ahub-ui-'));
  const token = randomBytes(24).toString('hex');
  let hub, browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      try { await hub?.close(); }
      // An installed CLI may still be listing its models in this folder. On Windows only the async rm waits for that.
      finally { await rm(root, { recursive: true, force: true, maxRetries: 10 }); }
    }
  });
  hub = createHubServer({
    host: '127.0.0.1', port: 0, token, seed: false, writePidFile: false,
    rootDir: root, homeDir: root, setupHomeDir: root, dataDir: path.join(root, 'room'),
    configPath: path.join(root, 'hub.config.json'), skillsHomeDir: root, includeExternalSkills: false,
    autoWakeEnabled: false, runnersEnabled: Boolean(opts.runnersEnabled), bridgeEnabled: false, automationsAutoStart: false,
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
  await page.addInitScript((mode) => {
    window.__ahubChangeRoom = () => {};
    localStorage.setItem('ahub_workspace_mode_v1', mode);
  }, mode);
  await check({ page, post, db: hub.db, url, broadcast: hub.runtime.broadcastEvent });
  assert.deepEqual(errors, []);
}

async function resize(page, height) {
  await page.setViewportSize({ width: 320, height });
  await settleLayout(page);
}

// Let resize observers and their scheduled scroll adjustments finish.
async function settleLayout(page) {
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
  assert.equal(await pane.evaluate(el => el.scrollTop), 27);
  await resize(page, 274);
  assert.equal(await pane.evaluate(el => el.scrollTop), 27);
  await send(10);
  await jump.waitFor();
  assert.equal(await pane.evaluate(el => el.scrollTop), 27);
  await pane.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await jump.waitFor({ state: 'hidden' });
  await atLatest(page);
}

async function feedGrowth({ page, url, db, post, broadcast }) {
  const pane = page.locator('#viewChat');
  const list = page.locator('#messageList');
  const body = 'An update with enough text to wrap on a narrow screen. '.repeat(5);
  for (let i = 1; i <= 70; i++) {
    db.postMessage({ sender: i % 2 ? 'writer' : 'editor', channel: 'general', body: `Post ${i}: ${body}` });
  }
  await post('/api/onboarding/dismiss', {});
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(url);
  await page.locator('#connIndicator.conn-live').waitFor();
  await list.getByText('Post 70:').waitFor();
  await atLatest(page);
  await resize(page, 530);
  await atLatest(page);

  // Loading a page of history should preserve the visible text, including a partial scroll.
  await pane.evaluate(el => { el.scrollTop = 13; });
  const first = list.getByText('Post 11:');
  const top = await first.evaluate(el => el.getBoundingClientRect().top);
  await page.locator('#loadOlderBtn').click();
  await list.getByText('Post 1:').waitFor();
  assert.ok(Math.abs(await first.evaluate(el => el.getBoundingClientRect().top) - top) < 2);

  // Stop following even within a single row of the end.
  const scrollBack = () => pane.evaluate(el => { el.scrollTop -= 48; return el.scrollTop; });
  await pane.evaluate(el => { el.scrollTop = el.scrollHeight; });
  const reading = await scrollBack();
  await post('/api/messages', { sender: 'editor', channel: 'general', wake: false, body: 'A new post' });
  await page.locator('#jumpBottomBtn').waitFor();
  assert.equal(await pane.evaluate(el => el.scrollTop), reading);
  await page.locator('#jumpBottomBtn').click();
  await atLatest(page);

  const run = { run_id: 'live', agent: 'writer', channel: 'general', status: 'running', started_at: new Date().toISOString() };
  const stream = async label => {
    broadcast('run_delta', { run_id: run.run_id, delta: `${label} ${body}\n\n` });
    await page.locator('#liveRuns .run-text').getByText(label).waitFor();
  };
  broadcast('run_started', { run });
  await stream('First chunk');
  await atLatest(page);

  const midway = await scrollBack();
  await stream('Second chunk');
  await settleLayout(page);
  assert.equal(await pane.evaluate(el => el.scrollTop), midway);
  await pane.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await stream('Third chunk');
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

async function switchProjects({ page, url, post, db }) {
  db.ensureChannel('general');
  db.createWorkspace({ id: 'beta', name: 'Guide' });
  for (const [id, workspace_id] of [['brief', 'default'], ['guide', 'beta']]) {
    db.createAutomation({ id, workspace_id, name: id, prompt: 'Review', trigger_type: 'manual' });
    db.recordAutomationRun({ automation_id: id, output: `${id} result` });
    db.upsertSkill({ name: `${id}-check`, prompt: `${id} prompt`, workspace_id });
  }
  await post('/api/onboarding/dismiss', {});
  await page.setViewportSize({ width: 1360, height: 840 });
  await page.goto(url);
  await page.locator('#connIndicator.conn-live').waitFor();
  await page.locator('.view-tab[data-view="automations"]').first().click();
  const pane = page.locator('#viewAutomations');
  const tab = name => pane.locator(`[data-auto-tab="${name}"]`);
  const workspace = page.locator('#workspaceSelect');
  const form = pane.locator('[data-auto-create-form]');
  const input = name => form.locator(`[name="${name}"]`);
  await pane.locator('[data-auto-id="brief"]').waitFor();
  await tab('inbox').click();
  assert.match(await pane.innerText(), /brief result/);
  assert.doesNotMatch(await pane.innerText(), /guide result/);
  await tab('routines').click();
  await pane.locator('[data-auto-toggle-form="1"]').first().click();
  await input('name').fill('Weekday review');
  await input('trigger_type').selectOption('cron');
  await input('repeat').selectOption('weekdays');
  await input('time').fill('07:09');
  await input('prompt').fill('Review navigation.');
  await input('worktree').check();
  // An edit from another window updates the list without losing the current draft.
  await input('prompt').focus();
  await post('/api/automations', { name: 'Shared routine', trigger_type: 'manual', prompt: 'Review' });
  await pane.getByText('Shared routine', { exact: true }).waitFor();
  assert.equal(await input('prompt').inputValue(), 'Review navigation.');
  assert.equal(await input('prompt').evaluate(el => document.activeElement === el), true);
  await tab('skills').click();
  await tab('routines').click();
  assert.equal(await input('prompt').inputValue(), 'Review navigation.');

  // Return a complete response from project A only after B is on screen.
  const blocked = Promise.withResolvers();
  const release = Promise.withResolvers();
  const history = '**/api/automations/runs?workspace=default&*';
  await page.route(history, async route => {
    const response = await route.fetch();
    blocked.resolve();
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    await pane.locator('[data-auto-refresh]').click();
    await blocked.promise;
    await workspace.selectOption('beta');
    await pane.locator('[data-auto-id="guide"]').waitFor();
    assert.equal(await form.count(), 0);
    const stale = page.waitForResponse(history);
    release.resolve();
    await (await stale).finished();
    await tab('inbox').click();
    assert.match(await pane.innerText(), /guide result/);
    assert.doesNotMatch(await pane.innerText(), /brief result/);
    await tab('skills').click();
    assert.match(await pane.innerText(), /guide-check/);
    assert.doesNotMatch(await pane.innerText(), /brief-check/);
  } finally {
    release.resolve();
  }
  await workspace.selectOption('default');
  await pane.locator('[data-skill-id="brief-check"]').waitFor();
  await tab('routines').click();
  assert.equal(await input('time').inputValue(), '07:09');
  assert.equal(await input('worktree').isChecked(), true);
  await form.locator('[type="submit"]').click();
  await form.waitFor({ state: 'detached' });
  const created = db.listAutomations({ workspace_id: 'default' }).filter(a => a.name === 'Weekday review');
  assert.equal(created.length, 1);
  assert.equal(created[0].cron_expr, '9 7 * * 1-5');
  assert.equal(created[0].channel, 'general');
  assert.equal(created[0].worktree, true);
  assert.equal(created[0].prompt, 'Review navigation.');

  // The isolated test workspace is deliberately not a Git repository.
  await pane.locator(`[data-auto-run="${created[0].id}"]`).click();
  await page.locator('#toastRegion .toast-error').filter({ hasText: /not a git repository/i }).waitFor();
  assert.doesNotMatch(await page.locator('#toastRegion').innerText(), /Message posted|Routine completed/);
  await tab('inbox').click();
  await pane.getByText(/not a git repository/i).first().waitFor();
}

async function voicePushToTalk({ page, url, db }) {
  db.upsertAgent({ id: 'claude', display_name: 'Claude', role: 'claude', status: 'online' });
  db.upsertAgent({ id: 'astra', display_name: 'Astra', role: 'codex', status: 'online' });
  await page.setViewportSize({ width: 980, height: 720 });
  await page.addInitScript(() => {
    window.__voiceMocks = { instances: [], cancelCount: 0, failFast: false, delayedOnStop: null };
    class FakeSpeechRecognition {
      constructor() {
        this.continuous = false;
        this.interimResults = false;
        this.lang = 'en-US';
        this.stopped = false;
        window.__voiceMocks.instances.push(this);
      }
      start() {
        this.stopped = false;
        setTimeout(() => {
          if (this.stopped) return;
          this.onstart?.();
          if (window.__voiceMocks.failFast) {
            setTimeout(() => this.onend?.(), 15);
          }
        }, 5);
      }
      emitResult(transcript, isFinal = true) {
        const res = [{ transcript }];
        res.isFinal = isFinal;
        this.onresult?.({ resultIndex: 0, results: [res] });
      }
      stop() {
        if (this.stopped) return;
        this.stopped = true;
        const late = window.__voiceMocks.delayedOnStop;
        window.__voiceMocks.delayedOnStop = null;
        setTimeout(() => {
          if (late) this.emitResult(late, true);
          this.onend?.();
        }, 45);
      }
      abort() {
        if (this.stopped) return;
        this.stopped = true;
        window.__voiceMocks.delayedOnStop = null;
        setTimeout(() => this.onend?.(), 5);
      }
    }
    window.SpeechRecognition = FakeSpeechRecognition;
    window.webkitSpeechRecognition = FakeSpeechRecognition;
    if (window.speechSynthesis) {
      const origCancel = window.speechSynthesis.cancel?.bind(window.speechSynthesis);
      window.speechSynthesis.cancel = () => { window.__voiceMocks.cancelCount += 1; origCancel?.(); };
    }
  });
  await page.goto(url);
  await page.locator('#connIndicator.conn-live').waitFor();

  // 1) Voice Setup modal + Live Vocabulary Tester + Auto-send on release
  await page.locator('#composerOptionsBtn').click();
  await page.locator('#voiceGearBtn').click();
  await page.locator('#voiceSettingsDialog[open]').waitFor();
  assert.equal(await page.locator('#voicePttKeySelect').inputValue(), 'Alt+V');
  await page.locator('#voiceAliasesInput').fill('astrid -> @astra\nsonnet ->');
  await page.locator('#voiceReleaseToSendInput').check();
  await page.locator('#voiceTestInput').fill('hey astrid fix the crate sonnet');
  assert.equal(await page.locator('#voiceTestOutput').innerText(), '@astra fix the crate');
  await page.locator('#voiceSettingsForm button[type="submit"]').click();
  await page.locator('#voiceSettingsDialog[open]').waitFor({ state: 'detached' });

  // Verify reopening Voice Setup works cleanly after saving (regression guard)
  await page.locator('#voiceGearBtn').click();
  await page.locator('#voiceSettingsDialog[open]').waitFor();
  assert.equal(await page.locator('#voiceTestOutput').innerText(), '@astra fix the crate');
  await page.locator('#voiceSettingsClose').click();
  await page.locator('#voiceSettingsDialog[open]').waitFor({ state: 'detached' });
  await page.locator('#composerOptionsBtn').click();

  // 2) Hold Alt+V over a multi-line draft, release while final words flush asynchronously -> preserves newlines & auto-sends!
  const box = page.locator('#msgInput');
  await box.fill('Line 1\nLine 2\n');
  await box.focus();
  await page.evaluate(() => { window.__voiceMocks.delayedOnStop = 'hey astrid fix the jump sonnet'; });
  await page.keyboard.down('Alt');
  await page.keyboard.down('KeyV');
  await page.locator('#voiceLivePill').waitFor({ state: 'visible' });
  await page.evaluate(() => { window.__voiceMocks.instances.at(-1).emitResult('hey astrid', false); });
  await page.keyboard.up('KeyV');
  await page.keyboard.up('Alt');
  await page.locator('#messageList').getByText('fix the jump').first().waitFor();
  const posted = db.readMessages({ channel: 'general', limit: 5 }).at(-1);
  assert.equal(posted.body, 'Line 1\nLine 2\n@astra fix the jump');

  // 3) Discard (Esc) restores pre-existing draft and sends NOTHING
  await box.fill('Keep my typed draft');
  await page.keyboard.down('Alt');
  await page.keyboard.down('KeyV');
  await page.locator('#voiceLivePill').waitFor({ state: 'visible' });
  await page.evaluate(() => { window.__voiceMocks.instances.at(-1).emitResult('talking to stream chat', true); });
  await page.keyboard.press('Escape');
  await page.keyboard.up('KeyV');
  await page.keyboard.up('Alt');
  await page.locator('#voiceLivePill').waitFor({ state: 'hidden' });
  assert.equal(await box.inputValue(), 'Keep my typed draft');
  assert.equal(db.readMessages({ channel: 'general', limit: 10 }).length, 1);

  // 4) Pointer hold on mic button + releasing OUTSIDE the button still cleanly finishes & auto-sends
  await box.fill('');
  await page.evaluate(() => {
    const btn = document.getElementById('voiceDictateBtn');
    btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 7 }));
  });
  await page.locator('#voiceLivePill').waitFor({ state: 'visible' });
  await page.evaluate(() => { window.__voiceMocks.instances.at(-1).emitResult('hey claude check build', true); });
  await page.waitForTimeout(320);
  await page.evaluate(() => {
    document.body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 7 }));
  });
  await page.locator('#messageList').getByText('check build').first().waitFor();
  assert.equal(db.readMessages({ channel: 'general', limit: 5 }).at(-1).body, '@claude check build');

  // 5) Fast-end reconnect circuit breaker stops cleanly with error toast instead of infinite looping
  await page.evaluate(() => { window.__voiceMocks.failFast = true; });
  await page.keyboard.down('Alt');
  await page.keyboard.down('KeyV');
  await page.locator('#toastRegion .toast-error').filter({ hasText: /stopped responding/i }).waitFor();
  await page.keyboard.up('KeyV');
  await page.keyboard.up('Alt');
  await page.locator('#voiceLivePill').waitFor({ state: 'hidden' });
}

async function contextMeter({ page, url, db, broadcast }) {
  const config = { id: 'writer', uid: 'writer-1', provider: 'claude', model: 'opus', fallbackModels: ['opus', 'sonnet'], enabled: true, approvalMode: 'ask' };
  const usage = { contextUsed: 223458, contextWindow: 1000000, contextWindowSource: 'provider' };
  const run = { run_id: 'r1', agent: 'writer', channel: 'general', model: 'opus', provider: 'claude', status: 'running', started_at: new Date().toISOString() };
  let busy = true;
  const compactions = [];
  let revision = 'turn-1';
  db.postMessage({ sender: 'writer', channel: 'general', body: 'Previous turn', meta: { managed: true, model: 'opus', provider: 'claude', usage_live: usage } });
  await page.route('**/api/config/public', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), runnersEnabled: true } });
  });
  await page.route('**/api/runner/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/runner/context') {
      const saved = { agent_id: 'writer', instance_uid: config.uid, channel: 'general', run_id: 'r1',
        model: 'opus', revision, has_session: true, can_compact: true, usage_live: usage };
      const contexts = !busy && revision && config.model === 'opus' ? [saved] : [];
      return route.fulfill({ json: { channel: 'general', workspace_id: 'default', contexts } });
    }
    if (path === '/api/runner/agents/writer/compact') {
      compactions.push(route.request().postDataJSON());
      if (compactions.length === 1) {
        return route.fulfill({ status: 500, json: { error: 'Could not save the excerpts. The session has been kept.' } });
      }
      revision = null;
      return route.fulfill({ json: { ok: true, memory_id: 1 } });
    }
    if (path.endsWith('/agents/writer') && route.request().method() === 'PATCH') {
      Object.assign(config, route.request().postDataJSON());
      return route.fulfill({ json: { agent: { config, state: { status: 'idle' } } } });
    }
    const agents = [
      { config, state: { status: busy ? 'running' : 'idle', session_id: 'test' } },
      { config: { ...config, id: 'editor', uid: 'editor-1' }, state: { status: 'idle' } },
    ];
    const estimate = { ...usage, contextWindow: 200000, contextWindowSource: 'estimate', contextPct: 100 };
    const runs = busy && path.endsWith('/live') ? [{ ...run, usage_live: estimate }] : [];
    return route.fulfill({ json: { ok: true, agents, runs, approvals: [], providers: [] } });
  });
  await page.addInitScript(() => localStorage.setItem('ahub_theme', innerWidth < 600 ? 'dark' : 'light'));
  await page.goto(url);
  const meter = page.locator('[data-context-agent="writer"]');
  await meter.filter({ hasText: 'tokens' }).waitFor();
  assert.doesNotMatch(await meter.getAttribute('title'), /%/);
  const update = sample => broadcast('run_event', { run_id: run.run_id, agent: run.agent, channel: run.channel, type: 'usage_live', ...sample });
  await page.locator('[data-kitchen-field="model"]').focus();
  update(usage);
  await meter.filter({ hasText: '22%' }).waitFor();
  assert.ok(await page.locator('[data-kitchen-field="model"]').evaluate(el => el === document.activeElement));
  assert.equal(await page.getByText(/Automatically compacted/).count(), 0);
  update({ ...usage, autoCompactedAt: new Date().toISOString() });
  await meter.filter({ hasText: '22%' }).click();
  const dialog = page.locator('#turnActionDialog');
  await dialog.getByText(/Automatically compacted/).waitFor();
  assert.match(await dialog.innerText(), /22%/);
  assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  assert.equal(await dialog.locator('button[type="submit"]').count(), 0);
  await dialog.getByText('Close', { exact: true }).click();
  busy = false;
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.reload();
  await meter.waitFor();
  // Native selects can keep focus after committing a choice.
  const runner = page.locator('#kitchenChefSelect');
  await runner.focus();
  await runner.selectOption('editor');
  await page.locator('#kitchenBar [data-inspect-agent="editor"]').first().waitFor();
  assert.equal(await meter.count(), 0);
  assert.ok(await runner.evaluate(el => el === document.activeElement));
  await runner.selectOption('writer');
  await meter.waitFor();
  await page.locator('.kitchen-new-session').waitFor();
  await meter.click();
  assert.match(await dialog.innerText(), /Last turn/);
  const submit = dialog.getByRole('button', { name: 'Save excerpts and restart' });
  await submit.waitFor();
  revision = 'turn-2';
  broadcast('runners_updated', { agents: [{ config, state: { status: 'idle' } }, { config: { ...config, id: 'editor', uid: 'editor-1' }, state: {} }] });
  await dialog.getByText(/changed or expired/).waitFor();
  assert.equal(await submit.count(), 0);
  assert.deepEqual(compactions, []);
  await page.keyboard.press('Escape');
  const model = page.locator('[data-kitchen-field="model"]');
  await model.focus();
  await model.selectOption('sonnet');
  await meter.waitFor({ state: 'detached' });
  assert.ok(await model.evaluate(el => el === document.activeElement));
  await model.selectOption('opus');
  await meter.click();
  // Two submits while saving must send a single request. A failed save must
  // leave the session available for a deliberate second attempt.
  await dialog.locator('form').evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
  await dialog.getByText(/session has been kept/).waitFor();
  const expected = { channel: 'general', expected_revision: 'turn-2' };
  assert.deepEqual(compactions, [expected]);
  await dialog.getByText('Close', { exact: true }).click();
  await meter.click();
  await submit.click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(compactions, [expected, expected]);
  await meter.waitFor({ state: 'detached' });
  await page.reload();
  await runner.waitFor();
  assert.equal(await meter.count(), 0);
  assert.equal(await page.locator('.kitchen-new-session').isVisible(), false);
}

async function exportTranscript({ page, post, db, url }) {
  await post('/api/onboarding/dismiss', {});
  db.postMessage({ sender: 'human', channel: 'general', body: 'unrelated' });
  db.ensureChannel('review');
  const first = db.postMessage({ sender: 'human', channel: 'review', body: 'Question' });
  db.postMessage({ sender: 'writer', channel: 'review', body: 'Answer password=Fixture123', reply_to: first.seq });
  db.postMessage({ sender: 'system', channel: 'review', body: 'Status', kind: 'status' });
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto(url);
  await page.locator('#connIndicator.conn-live').waitFor();
  const dialog = page.locator('#turnActionDialog');
  for (const format of ['md', 'json']) {
    await page.locator('[data-ch-menu="review"]').click();
    await page.getByRole('menuitem', { name: 'Export transcript…' }).click();
    await dialog.getByText('3 messages · 3 participants').waitFor();
    const redact = dialog.getByLabel('Redact recognised credentials');
    assert.equal(await redact.isChecked(), true);
    await redact.uncheck();
    await dialog.getByText(/Credential redaction is off/).waitFor();
    await redact.check();
    if (format === 'json') {
      await dialog.getByLabel('JSON (.json)').check();
      await dialog.getByLabel('Anonymise participants and @mentions').check();
      await dialog.getByLabel('Redact local file paths').check();
      await dialog.getByLabel('Redact email addresses').check();
      await dialog.getByLabel('System and status messages').uncheck();
      await dialog.getByText('2 messages · 2 participants').waitFor();
      await resize(page, 530);
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export transcript' }).click();
    const file = await download;
    assert.equal(await file.failure(), null);
    assert.ok(file.suggestedFilename().startsWith(format === 'md' ? 'agent-hub-review-' : 'agent-hub-transcript-'));
    assert.ok(file.suggestedFilename().endsWith('.' + format));
    const text = readFileSync(await file.path(), 'utf8');
    assert.doesNotMatch(text, /unrelated|Fixture123/);
    assert.match(text, /REDACTED:PASSWORD/);
    if (format === 'json') {
      const data = JSON.parse(text);
      assert.equal(data.messages[0].body, 'Question');
      assert.match(data.messages[1].body, /^Answer password=/);
      assert.equal(data.messages[1].sender, 'participant-2');
      assert.equal(data.redaction.paths && data.redaction.emails && data.redaction.anonymise, true);
      assert.equal(data.redaction.categories.password, 1);
      assert.equal(data.messages[1].reply_to, first.seq);
    } else assert.match(text, /Question[\s\S]*Answer[\s\S]*Status/);
  }
}

async function orchestrationWorkflows({ page, post, db, url }) {
  await post('/api/onboarding/dismiss', {});
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto(url);
  await page.locator('#connIndicator.conn-live').waitFor();

  const btn = page.locator('#workflowsBtn');
  await btn.waitFor({ state: 'visible' });
  await btn.click();

  const dlg = page.locator('#workflowsDialog[open]');
  await dlg.waitFor();
  await dlg.locator('.wf-tpl-card').first().waitFor();
  assert.ok((await dlg.locator('.wf-tpl-card').count()) >= 6);

  // Every row says who does what with which tool before anything is opened
  await dlg.locator('[data-wf-select="builder-reviewer"]').click();
  await dlg.getByText('How it works').waitFor();
  await dlg.getByText('When to use it').waitFor();
  const agents = dlg.locator('[data-wf-agent]');
  assert.equal(await agents.count(), 2);
  assert.match(await agents.first().locator('summary').innerText(), /@builder[\s\S]* · /);

  // Name the room and start without a task: the team is there, its room opens and the message box holds a first message
  await dlg.locator('[data-wf-fold="room"] > summary').click();
  await dlg.locator('#wfChannelName').fill('wf-browser-demo');
  await dlg.locator('#wfLaunchBtn').click();
  await dlg.waitFor({ state: 'detached' });

  await page.locator('#topTitle').filter({ hasText: '#wf-browser-demo' }).waitFor();
  assert.match(await page.locator('#msgInput').inputValue(), /^@builder /);
  assert.equal(db.listChannels().some((c) => c.name === 'wf-browser-demo'), true);

  // An own workflow: advice arrives while its text is written, without taking the field away
  await btn.click();
  await dlg.waitFor();
  await dlg.locator('#wfNewCustomBtn').click();
  await dlg.locator('.wf-pat-card').first().waitFor();
  await dlg.locator('#wfBName').fill('Docs QA Team');
  const planner = dlg.locator('[data-wf-agent="0"]');
  await planner.locator('summary').click();
  const instructions = planner.locator('[data-wf-field="instructions"]');
  const written = await instructions.inputValue();
  await instructions.fill('Plan it.');
  await dlg.locator('#wfAdvice').getByText(/Short instructions for/).waitFor();
  assert.ok(await instructions.evaluate((el) => el === document.activeElement));
  await instructions.fill(written);

  // Closing by accident keeps the draft, and one click fixes a planner that may write
  await planner.locator('[data-wf-field="approvalMode"]').selectOption('auto-edits');
  const fix = dlg.locator('#wfAdvice [data-wf-fix="readonly-reviewers"]');
  await fix.waitFor();
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  await btn.click();
  await fix.waitFor();
  assert.equal(await dlg.locator('#wfBName').inputValue(), 'Docs QA Team');
  await fix.click();
  await fix.waitFor({ state: 'detached' });
  await dlg.locator('#wfSaveCustomBtn').click();
  const saved = dlg.locator('[data-wf-select="custom-docs-qa-team"]');
  await saved.waitFor();
  await dlg.getByText('Saved "Docs QA Team"').waitFor(); // a message outside the open dialog would be hidden behind it

  // Deleting it takes a second click
  await dlg.locator('#wfDeleteCustomBtn').click();
  await dlg.locator('#wfDeleteCustomBtn').filter({ hasText: 'Sure?' }).waitFor();
  assert.equal(await saved.count(), 1);
  await dlg.locator('#wfDeleteCustomBtn').click();
  await saved.waitFor({ state: 'detached' });
  await dlg.locator('#closeWorkflowsBtn').click();
  await dlg.waitFor({ state: 'detached' });

  // Verify Quiet Handoffs auto-folds intermediate multi-AI steps and expands on click
  db.postMessage({ sender: 'builder', channel: 'wf-browser-demo', body: 'Intermediate patch ready @reviewer' });
  db.postMessage({ sender: 'reviewer', channel: 'wf-browser-demo', body: 'Found one edge case @builder' });
  db.postMessage({ sender: 'builder', channel: 'wf-browser-demo', body: 'All fixed and verified for @human' });
  await page.reload();
  await page.locator('#connIndicator.conn-live').waitFor();
  await page.locator('[data-ch="wf-browser-demo"]').click();
  const foldBtn = page.locator('.handoff-fold-btn').first();
  await foldBtn.waitFor({ state: 'visible' });
  assert.match(await foldBtn.innerText(), /2 agent handoff steps/);
  await foldBtn.click();
  await page.locator('#messageList').getByText('Intermediate patch ready').first().waitFor();
}

/** A teammate gets the parts of the hub they can use: no owner control in any view, and nothing the hub refuses. */
async function teammateView({ page, post, db, url }) {
  db.postMessage({ sender: 'claude', channel: 'general', body: 'Morning' });
  db.claim({ scope_key: 'api', target: 'src/api.mjs', owner: 'claude', paths: ['src/api.mjs'] });
  db.claim({ scope_key: 'docs', target: 'docs/start.md', owner: 'riley', paths: ['docs/start.md'] });
  const { join_url } = await (await post('/api/invites', { handle: 'riley', display_name: 'Riley' })).json();
  const guest = await page.context().browser().newPage({ viewport: { width: 1280, height: 850 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  const problems = [];
  guest.on('pageerror', (error) => problems.push(error.message));
  guest.on('response', (r) => { if (r.status() === 403) problems.push(`403 ${new URL(r.url()).pathname}`); });
  await guest.addInitScript(() => localStorage.setItem('ahub_workspace_mode_v1', 'full'));
  assert.equal(new URL(join_url).origin, url);
  await guest.goto(join_url);
  await guest.locator('#connIndicator.conn-live').waitFor();

  for (const view of ['board', 'claims', 'findings', 'radar', 'chat']) {
    await guest.locator(`.view-tab[data-view="${view}"]:visible`).first().click();
    await settleLayout(guest);
    const shown = await guest.locator('[data-owner-only="1"]:visible').evaluateAll((els) => els.map((el) => el.id || el.textContent.trim()));
    assert.deepEqual(shown, [], `owner controls in ${view}`);
  }

  await guest.locator('.view-tab[data-view="board"]:visible').first().click();
  await guest.locator('[data-board-agent="claude"]').getByRole('button', { name: 'Inspect' }).click();
  const actions = guest.locator('#kitchenMode .kitchen-inspector-actions button:visible');
  await actions.first().waitFor();
  assert.deepEqual((await actions.allTextContents()).map((s) => s.trim()), ['@ Mention']);

  await guest.locator('.view-tab[data-view="claims"]:visible').first().click();
  assert.equal(await guest.locator('[data-scope-key="api"] button:visible').filter({ hasText: /Mark done|Release/ }).count(), 0);
  await guest.locator('[data-scope-key="docs"]').getByRole('button', { name: 'Mark done' }).click();
  await guest.waitForFunction(() => !document.querySelector('[data-scope-key="docs"] [data-claim-status="done"]'));
  assert.equal(db.listClaims({ status: 'done' }).length, 1);
  assert.deepEqual(problems, []);
}

/** The clicked control has focus while the drawer renders again, so every step here goes through a click. */
async function reviewAndCommit({ page, db, url }) {
  const repo = path.join(db.getWorkspace('default').cwd, 'shop');
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.autocrlf', 'false');
  for (const file of ['cart.js', 'price.js']) writeFileSync(path.join(repo, file), 'export const total = 1;\n');
  git('add', '.');
  git('commit', '-qm', 'Start');
  for (const file of ['cart.js', 'price.js']) writeFileSync(path.join(repo, file), `export const total = 2; // ${file}\n`);
  db.updateWorkspace('default', { cwd: repo });

  await page.setViewportSize({ width: 1440, height: 860 });
  await page.goto(url);
  await page.locator('#connIndicator.conn-live').waitFor();
  await page.keyboard.press('Control+Shift+D');
  const drawer = page.locator('#diffBody');
  const tab = (name) => drawer.getByRole('button', { name, exact: true });
  await drawer.locator('.diff-drawer-code', { hasText: '// cart.js' }).waitFor();

  await drawer.locator('[data-diff-select-file="price.js"]').click();
  await drawer.locator('.diff-drawer-code', { hasText: '// price.js' }).waitFor();
  await tab('Split').click();
  await drawer.locator('.diff-split-table').waitFor();

  await drawer.locator('[data-diff-stage="price.js"]').click();
  await drawer.locator('[data-diff-stage="price.js"]').waitFor({ state: 'detached' });
  await tab('Staged').click();
  await drawer.locator('.diff-scope-tab.active', { hasText: 'Staged' }).waitFor();
  assert.deepEqual(await drawer.locator('.diff-file-name').allTextContents(), ['price.js']);

  await drawer.getByLabel('Git commit message').fill('Raise the total');
  await drawer.getByRole('button', { name: 'Commit (1)' }).click();
  await drawer.getByText('Nothing is staged.').waitFor();
  assert.equal(git('log', '-1', '--format=%s').trim(), 'Raise the total');
  assert.equal(git('status', '--porcelain').trim(), 'M cart.js');
}

/** Text that was not sent belongs to the room it was typed in, whichever way you leave that room. */
async function unsentText({ page, post, url }) {
  await post('/api/onboarding/dismiss', {});
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto(url);
  await page.locator('#connIndicator.conn-live').waitFor();
  const box = page.locator('#msgInput');
  const inRoom = name => page.locator('#topTitle').filter({ hasText: '#' + name }).waitFor();
  const holds = async text => {
    await page.waitForFunction(want => document.getElementById('msgInput').value === want, text, { timeout: 3000 })
      .catch(async () => assert.equal(await box.inputValue(), text));
  };
  await inRoom('general');
  await box.fill('Only for general');

  await page.locator('#newChannelBtn').click();
  await page.locator('#newChName').fill('design');
  await page.locator('#saveChBtn').click();
  await inRoom('design');
  await holds('');
  await post('/api/messages', { channel: 'design', body: 'Not an empty room.' });
  await box.fill('Only for design');

  const startTeam = async room => {
    await page.locator('#workflowsBtn').click();
    const dlg = page.locator('#workflowsDialog[open]');
    await dlg.locator('[data-wf-select="builder-reviewer"]').click();
    // The dialog remembers that this section was opened.
    if (!(await dlg.locator('#wfRoomMode').isVisible())) await dlg.locator('[data-wf-fold="room"] > summary').click();
    if (room) await dlg.locator('#wfChannelName').fill(room);
    else await dlg.locator('#wfRoomMode').selectOption('current');
    await dlg.locator('#wfLaunchBtn').click();
    await dlg.waitFor({ state: 'detached' });
  };
  await startTeam('team');
  await inRoom('team');
  await holds('@builder ');

  for (const [name, text] of [['team', '@builder '], ['design', 'Only for design'], ['general', 'Only for general']]) {
    await page.locator(`#channelList [data-ch="${name}"]`).click();
    await inRoom(name);
    await holds(text);
  }

  // A team that starts in the open room gets the text that is already there as its task
  await startTeam();
  await holds('@builder-2 Only for general');
}
/** On a wide window the browser panel sits next to the chat, so you can write to an agent while you look at the page. */
async function browserBesideChat({ page, post, db, url }) {
  await post('/api/onboarding/dismiss', {});
  const first = db.postMessage({ sender: 'writer', channel: 'general', body: 'The checkout page is up.' });
  db.postMessage({ sender: 'reviewer', channel: 'general', body: 'Looking at it now.', reply_to: first.seq });
  await page.setViewportSize({ width: 1280, height: 760 });
  await page.goto(url);
  await page.locator('#connIndicator.conn-live').waitFor();
  const drawer = page.locator('#browserDrawer');
  const openBrowser = async () => {
    await settleLayout(page);
    const button = page.locator('#browserDrawerBtn');
    if (await button.isVisible()) await button.click();
    else {
      await page.locator('#mobileMoreBtn').click();
      await page.locator('[data-mobile-proxy="browserDrawerBtn"]').click();
    }
    await drawer.waitFor();
  };
  await openBrowser();
  // Without a page there is nothing to inspect, reload or stop yet
  for (const id of ['browserModeTabs', 'browserRefreshBtn', 'browserStopBtn']) assert.equal(await page.locator('#' + id).isVisible(), false, id);
  assert.equal(await page.locator('#browserOpenBtn').innerText(), 'Open');

  await page.locator('#msgInput').fill('The total is cut off on this page.');
  await page.locator('#sendBtn').click();
  await page.locator('#messageList').getByText('The total is cut off on this page.').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0);

  // One panel on the right at a time
  await page.locator(`#messageList .thread-pill[data-open-thread="${first.seq}"]`).click();
  await page.locator('#threadMode').waitFor();
  assert.equal(await drawer.isVisible(), false);
  await openBrowser();
  assert.equal(await page.locator('#threadMode').isVisible(), false);
}

for (const engine of [chromium, webkit]) {
  test(`${engine.name()} • keep unsent text in the room it was typed in`, { timeout: 35_000 },
    t => withRoom(t, engine, unsentText, 'full', { runnersEnabled: true }));
  test(`${engine.name()} • write to the room next to the browser panel`, t => withRoom(t, engine, browserBesideChat, 'full'));
  test(`${engine.name()} • review changes file by file, stage one and commit it`, t => withRoom(t, engine, reviewAndCommit, 'full'));
  test(`${engine.name()} • browse and launch plug-and-play orchestration workflows`, { timeout: 35_000 },
    t => withRoom(t, engine, orchestrationWorkflows, 'full', { runnersEnabled: true }));
  test(`${engine.name()} • show a teammate only what they can use`, t => withRoom(t, engine, teammateView, 'full'));
  test(`${engine.name()} • download an entire channel transcript in both formats`, t => withRoom(t, engine, exportTranscript, 'full'));
  test(`${engine.name()} • inspect context without compacting a running session`, t => withRoom(t, engine, contextMeter, 'full'));
  test(`${engine.name()} • keep routine drafts and history within each project`, { timeout: 35_000 },
    t => withRoom(t, engine, switchProjects, 'full'));
  test(`${engine.name()} • follow new posts until the reader scrolls back`, t => withRoom(t, engine, firstMessage));
  test(`${engine.name()} • follow reflow and live replies without losing a history position`, t => withRoom(t, engine, feedGrowth));
  test(`${engine.name()} • address same-name agents and compare on a short screen`, t => withRoom(t, engine, compare));
  test(`${engine.name()} • push-to-talk voice drain, vocab aliases, discard, off-button release & loop guard`, { timeout: 35_000 },
    t => withRoom(t, engine, voicePushToTalk, 'full'));
}
