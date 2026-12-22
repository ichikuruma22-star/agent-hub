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
import { createCheckpoint } from '../../src/git.mjs';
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

  // What someone typed outlives Customize, Cancel and closing. A copy holds no numbered handles and no room of today
  await btn.click();
  await dlg.locator('[data-wf-select="builder-reviewer"]').click();
  await agents.nth(1).locator('summary').click();
  const review = agents.nth(1).locator('[data-wf-field="instructions"]');
  await review.fill(`${await review.inputValue()}\nAlso check the docs.`);
  if (!(await dlg.locator('#wfChannelName').isVisible())) await dlg.locator('[data-wf-fold="room"] > summary').click();
  await dlg.locator('#wfChannelName').fill('release-42');
  await dlg.locator('#wfCwdInput').fill('/work/other-repo');
  assert.match(await review.inputValue(), /^You are @reviewer-2,[\s\S]*#release-42[\s\S]*@builder-2[\s\S]*Also check the docs\.$/);
  await dlg.locator('#wfCloneCustomBtn').click();
  assert.match(await review.inputValue(), /^You are \{\{self\}\},[\s\S]*#\{\{channel\}\}[\s\S]*\{\{builder\}\}[\s\S]*Also check the docs\.$/);
  assert.doesNotMatch(await review.inputValue(), /@reviewer|@builder|release-42/);
  await dlg.locator('#wfCancelBuilderBtn').click();
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  await btn.click();
  await dlg.locator('#wfChannelName').waitFor();
  assert.equal(await dlg.locator('#wfChannelName').inputValue(), 'release-42');
  assert.equal(await dlg.locator('#wfCwdInput').inputValue(), '/work/other-repo');
  assert.match(await review.inputValue(), /Also check the docs\.$/);

  // An own workflow: advice arrives while its text is written, without taking the field away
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

  // Another window saves it while a handle was changed here: Edit shows both
  const own = `${url}/api/runner/workflows`;
  const { templates } = await (await page.request.get(own)).json();
  const { roles, ...rest } = templates.find((t) => t.id === 'custom-docs-qa-team');
  const field = (idx, name) => agents.nth(idx).locator(`[data-wf-field="${name}"]`);
  const unfold = async (idx) => { if (!(await agents.nth(idx).evaluate((row) => row.open))) await agents.nth(idx).locator('summary').click(); };
  await unfold(0);
  await field(0, 'handle').fill('lead');
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  const newer = 'You are {{self}}. This text was saved in another window.';
  const put = await page.request.put(`${own}/custom-docs-qa-team`, {
    data: { ...rest, roles: roles.map((r, idx) => ({ ...r, preferredProvider: r.provider, preferredModel: r.model, promptTemplate: idx === 1 ? newer : r.promptTemplate })) },
  });
  assert.ok(put.ok(), await put.text());
  await btn.click();
  await dlg.locator('#wfEditCustomBtn').click();
  await unfold(0);
  await unfold(1);
  assert.equal(await field(0, 'handle').inputValue(), 'lead');
  assert.equal(await field(1, 'instructions').inputValue(), newer);

  // What is changed on the start page while a draft waits is still there after the draft is saved
  await dlg.locator('#wfBName').fill('Docs QA Team');
  await saved.click();
  await unfold(1);
  await field(1, 'instructions').fill('Typed on the start page, after the draft was made.');
  await dlg.locator('#wfEditCustomBtn').click();
  await dlg.locator('#wfSaveCustomBtn').click();
  await dlg.locator('#wfResetBtn').waitFor();
  await unfold(1);
  assert.equal(await field(1, 'instructions').inputValue(), 'Typed on the start page, after the draft was made.');

  // An unfinished change waits: Edit continues it, and a new copy asks before it takes its place
  await dlg.locator('#wfEditCustomBtn').click();
  await dlg.locator('#wfBName').fill('Docs QA Draft');
  await saved.click();
  await dlg.locator('#wfEditCustomBtn').click();
  assert.equal(await dlg.locator('#wfBName').inputValue(), 'Docs QA Draft');
  await dlg.locator('[data-wf-select="blind-council"]').click();
  await dlg.locator('#wfCloneCustomBtn').click();
  await dlg.getByText('This discards your draft "Docs QA Draft".').waitFor();
  assert.equal(await dlg.locator('#wfBName').count(), 0);
  await saved.click();

  // Deleting it takes a second click
  await dlg.locator('#wfDeleteCustomBtn').click();
  await dlg.locator('#wfDeleteCustomBtn').filter({ hasText: 'Sure?' }).waitFor();
  assert.equal(await saved.count(), 1);
  await dlg.locator('#wfDeleteCustomBtn').click();
  await saved.waitFor({ state: 'detached' });

  // Its unfinished change is saved as a new workflow. An agent may carry the handle that is another one's key
  await dlg.locator('#wfNewCustomBtn').click();
  await dlg.locator('#wfBName').waitFor();
  for (const [idx, handle] of ['builder', 'checker'].entries()) {
    if (!(await agents.nth(idx).evaluate(row => row.open))) await agents.nth(idx).locator('summary').click();
    await agents.nth(idx).locator('[data-wf-field="handle"]').fill(handle);
  }
  assert.match(await dlg.locator('.wf-flow-bar').innerText(), /@builder[\s\S]*@checker/);
  await dlg.locator('#wfSaveCustomBtn').click();
  await dlg.locator('[data-wf-select="custom-docs-qa-draft"]').waitFor();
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
  db.saveMemory({ scope: 'room', channel: 'general', content: 'Release on Fridays' });
  db.saveMemory({ scope: 'shared', content: 'Use British spelling' });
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

  const composer = guest.locator('#msgInput');
  await composer.fill('/stop all');
  await composer.press('Escape');
  await composer.press('Enter');
  await guest.locator('.toast', { hasText: 'Only the owner can use /stop.' }).waitFor();
  assert.equal(await composer.inputValue(), '/stop all');
  await composer.fill('/memory');
  await composer.press('Escape');
  await composer.press('Enter');
  const memory = guest.locator('#memoryDialog');
  await memory.getByText('Use British spelling').waitFor();
  await memory.getByText('#general', { exact: true }).click();
  await memory.getByText('Use British spelling').waitFor({ state: 'detached' });
  await memory.getByText('Release on Fridays').waitFor();
  await guest.keyboard.press('Escape');

  await guest.locator('.view-tab[data-view="board"]:visible').first().click();
  await guest.locator('[data-board-agent="claude"]').getByRole('button', { name: 'Inspect' }).click();
  const actions = guest.locator('#kitchenMode .kitchen-inspector-actions button:visible');
  await actions.first().waitFor();
  assert.deepEqual((await actions.allTextContents()).map((s) => s.trim()), ['@ Mention']);

  await guest.locator('.view-tab[data-view="claims"]:visible').first().click();
  assert.equal(await guest.locator('[data-scope-key="api"] button:visible').filter({ hasText: /Mark done|Release/ }).count(), 0);
  await Promise.all([ // the page draws the new status before it sends it
    guest.waitForResponse((r) => new URL(r.url()).pathname === '/api/claims/release'),
    guest.locator('[data-scope-key="docs"]').getByRole('button', { name: 'Mark done' }).click(),
  ]);
  await guest.waitForFunction(() => !document.querySelector('[data-scope-key="docs"] [data-claim-status="done"]'));
  assert.equal(db.listClaims({ status: 'done' }).length, 1);

  // The owner closes the room that is open here.
  await guest.locator('.view-tab[data-view="chat"]:visible').first().click();
  await post('/api/channels', { name: 'design' });
  await guest.locator('#channelList [data-ch="design"]').click();
  await composer.fill('Not sent yet');
  await post('/api/channels/design/members', { agent_id: 'riley', action: 'kick' });
  await guest.locator('.toast', { hasText: '#design is no longer available' }).waitFor();
  await guest.locator('#channelList .active[data-ch="general"]').waitFor();
  await guest.waitForFunction(() => document.getElementById('msgInput').value === '');
  assert.equal(await guest.locator('#channelList [data-ch="design"]').count(), 0);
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
  const room = await drawer.locator('.diff-drawer-code').evaluate(el => el.parentElement.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom);
  assert.ok(room < 4, `The file leaves ${room}px of the drawer empty`);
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

/** An agent can commit while its diff is on screen. Both places with a Merge button then show the new diff instead of merging. */
async function mergeWhatWasShown({ page, post, db, url }) {
  const repo = path.join(db.getWorkspace('default').cwd, 'shop');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'commit', '-qm', 'Start', '--allow-empty');
  db.updateWorkspace('default', { cwd: repo });
  const { worktree } = await (await post('/api/worktrees', { agent: 'codex', slug: 'refund', bootstrap: false })).json();
  const commit = (file) => {
    writeFileSync(path.join(worktree.path, file), 'x\n');
    git(worktree.path, 'add', '.');
    git(worktree.path, 'commit', '-qm', file);
  };
  const refused = 'agent/codex/refund has changed in the meantime, so nothing was merged.';
  commit('one.js');

  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto(url);
  await page.locator('#connIndicator.conn-live').waitFor();
  await page.keyboard.press('Control+3');
  await page.locator('#claimViewWorktreesBtn').click();
  const card = page.locator('[data-wt-id="codex-refund"]');
  await card.getByRole('button', { name: 'View Diff' }).click();
  await card.getByText('1 file ·').waitFor();
  commit('two.js');
  await card.getByRole('button', { name: 'Merge' }).click();
  await card.getByText('2 files ·').waitFor();
  await card.getByText(refused).waitFor();

  await page.locator('#needsYouBtn').click();
  await page.locator('[data-open-wt-diff="codex-refund"]').click();
  const status = page.locator('#changesStatus'), merge = page.locator('#changesMerge');
  await status.getByText('2 files').waitFor();
  commit('three.js');
  await merge.click();
  await status.getByText(`${refused} Compared with main · 3 files`).waitFor();
  assert.equal(git(repo, 'log', '-1', '--format=%s', 'main'), 'Start');
  await merge.click();
  await page.getByText('Merged agent/codex/refund into main').waitFor();
  assert.equal(git(repo, 'log', '-1', '--format=%s', 'main'), 'three.js');
}


/** "View diff" shows what one turn changed, and a refresh keeps your place and the comment you are writing. */
async function turnDiff({ page, db, url }) {
  const repo = path.join(db.getWorkspace('default').cwd, 'shop');
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  const save = (file, mark) => writeFileSync(path.join(repo, file), Array.from({ length: 80 }, (_, i) => `line ${i + 1}${i % 3 ? '' : mark}\n`).join(''));
  mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.autocrlf', 'false');
  for (const file of ['cart.js', 'price.js', 'tax.js']) save(file, '');
  git('add', '.');
  git('commit', '-qm', 'Start');
  db.updateWorkspace('default', { cwd: repo });
  db.ensureChannel('general');
  const turn = async (n, files, extra = {}) => {
    const before = await createCheckpoint(repo, { runId: `run${n}-before`, label: 'Before @carl turn' });
    for (const file of files) save(file, ` turn ${n}`);
    const after = await createCheckpoint(repo, { runId: `run${n}-after`, label: 'After @carl turn' });
    return db.postMessage({ sender: 'carl', channel: 'general', body: `Turn ${n}`, meta: { managed: true, provider: 'claude', run_id: `run${n}`, checkpoint_before: before.ref, checkpoint_after: after.ref, ...extra } }).seq;
  };
  const first = await turn(1, ['cart.js', 'new.js']);
  const second = await turn(2, ['cart.js', 'price.js'], { diff_files: 2, diff_file_list: ['cart.js', 'price.js'] });
  await turn(3, ['cart.js', 'tax.js']);

  await page.setViewportSize({ width: 1440, height: 860 });
  await page.goto(url);
  await page.locator('#connIndicator.conn-live').waitFor();
  const drawer = page.locator('#diffBody'), code = drawer.locator('.diff-drawer-code');
  const lists = async (...names) => {
    await page.waitForFunction((want) => [...document.querySelectorAll('#diffBody .diff-file-name')].map((el) => el.textContent).join() === want, names.join());
    await drawer.getByText('Loading').waitFor({ state: 'detached' });
  };
  const row = (seq) => page.locator(`#messageList [data-seq="${seq}"]`);

  await row(second).locator('[data-open-turn-diff]').click();
  await lists('cart.js', 'price.js');
  await code.getByText('+line 1 turn 2').waitFor();
  await drawer.locator('[data-diff-select-file="price.js"]').click();
  await code.getByText('+line 1 turn 2').waitFor();
  await lists('cart.js', 'price.js');
  await row(first).hover();
  await row(first).locator('[data-msg-menu]').click();
  await page.getByRole('menuitem', { name: 'View diff' }).click();
  await lists('cart.js', 'new.js');
  await code.getByText('+line 1 turn 1').waitFor();
  await row(second).locator('[data-open-diff-file="price.js"]').click();
  await lists('cart.js', 'price.js');
  await drawer.locator('.diff-active-file-label', { hasText: 'price.js' }).waitFor();

  // A checkpoint that you pick yourself is compared with the files as they are now.
  await drawer.locator('#diffCheckpointSelect').selectOption('refs/agent-hub/checkpoints/general/run2-before');
  await lists('cart.js', 'price.js', 'tax.js');
  await drawer.locator('[data-diff-scope="unstaged"]').click();
  await lists('cart.js', 'price.js', 'tax.js', 'new.js');

  await drawer.locator('[data-diff-select-file="price.js"]').click();
  await code.getByText('+line 61 turn 2').click();
  const box = drawer.getByLabel('Comment on price.js line 61');
  await box.fill('should use the price');
  await box.evaluate((el) => el.setSelectionRange(3, 6));
  const top = await code.evaluate((el) => el.scrollTop);
  assert.ok(top > 100);
  const drawn = () => page.waitForFunction(() => !document.querySelector('#diffBody .is-old'));
  const mark = () => drawer.locator('.diff-drawer-shell').evaluate((el) => el.classList.add('is-old'));
  await mark();
  await drawer.locator('[data-diff-refresh]').evaluate((el) => el.click());
  await drawn();
  assert.deepEqual(await box.evaluate((el) => [el === document.activeElement, el.value, el.selectionStart, el.selectionEnd]), [true, 'should use the price', 3, 6]);
  await drawer.locator('[data-diff-stage="cart.js"]').click();
  await lists('price.js', 'tax.js', 'new.js');
  assert.equal(await code.evaluate((el) => el.scrollTop), top);
  assert.equal(await box.evaluate((el) => el.closest('form').previousElementSibling.dataset.diffLine), '61');

  // Once its file is staged, the comment waits above the next file.
  await drawer.locator('[data-diff-stage="price.js"]').click();
  await lists('tax.js', 'new.js');
  await code.getByText('+line 1 turn 3').waitFor();
  assert.equal(await box.inputValue(), 'should use the price');
}

/** Events that draw a part of the page again leave what you typed, picked and opened there. */
async function redraws({ page, post, db, url, broadcast }) {
  await post('/api/onboarding/dismiss', {});
  await post('/api/runner/agents', { id: 'codi', provider: 'codex' });
  db.ensureChannel('general');
  db.ensureChannel('design');
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto(url);
  await page.locator('#connIndicator.conn-live').waitFor();
  // In one step: a locator finds the field first and uses it later, and it can be drawn again in between.
  const select = (field, from, to) => page.evaluate(([css, a, b]) => document.querySelector(css).setSelectionRange(a, b), [field, from, to]);
  const typed = (field) => page.evaluate((css) => {
    const el = document.querySelector(css);
    return [el.value, el === document.activeElement, el.selectionStart, el.selectionEnd];
  }, field);

  // The agent asks something and goes on working.
  const step = (n) => ({ name: 'Read', status: 'done', summary: `file ${n}` });
  const approval = (id, tool_name, input) => ({ id, run_id: 'r1', agent_id: 'codi', channel: 'general', status: 'pending', tool_name, input, summary: '', created_at: new Date().toISOString() });
  broadcast('run_started', { run: { run_id: 'r1', agent: 'codi', channel: 'general', status: 'running', started_at: new Date().toISOString(), activity: [step(1)] } });
  broadcast('approval_requested', { approval: approval('a1', 'exec_command', { command: 'npm test', rows: Array.from({ length: 60 }, (_, i) => i) }) });
  broadcast('approval_requested', { approval: approval('a2', 'AskUserQuestion', { questions: [{ id: 'targets', question: 'Which targets?', multiSelect: true, options: ['web', 'ios', 'android'] }] }) });
  const card = page.locator('.run-card[data-run-id="r1"]');
  const option = (name) => card.getByRole('button', { name, exact: true });
  await card.getByText('Full input').click();
  await card.locator('.approval-input pre').evaluate((el) => { el.scrollTop = 200; });
  await option('web').click();
  await option('ios').press('Enter');
  broadcast('run_activity', { run_id: 'r1', activity: [step(1), step(2), step(3)] });
  await card.getByText('2 earlier steps').waitFor();
  assert.ok(await option('ios').evaluate((el) => el === document.activeElement));
  assert.equal(await card.locator('.approval-input pre').evaluate((el) => el.scrollTop), 200);
  await option('android').click();
  assert.equal(await card.locator('[data-qa-input]').inputValue(), 'web, ios, android');

  // Looking into another room and back does not answer or empty the question.
  await card.locator('[data-qa-input]').fill('web, ios, android and tv');
  await page.locator('#channelList [data-ch="design"]').click();
  await card.waitFor({ state: 'detached' });
  broadcast('run_activity', { run_id: 'r1', activity: [step(1), step(2), step(3), step(4)] });
  await page.locator('#channelList [data-ch="general"]').click();
  await card.getByText('3 earlier steps').waitFor();
  assert.equal(await card.locator('[data-qa-input]').inputValue(), 'web, ios, android and tv');
  assert.equal(await option('ios').getAttribute('aria-pressed'), 'true');
  assert.ok(await card.locator('.approval-input pre').isVisible());

  // Another prompt is queued while one is being changed.
  const queue = (...texts) => broadcast('run_queue', { agent_id: 'codi', queue: texts.map((text, i) => ({ id: `q${i}`, text, mode: 'queue', channel: 'general' })) });
  const strip = page.locator('#promptQueueStrip');
  queue('Add the tests');
  await strip.locator('[data-queue-edit]').click();
  const edit = '#promptQueueStrip .queue-edit-form input';
  await page.locator(edit).fill('Add the tests first');
  await select(edit, 4, 7);
  queue('Add the tests', 'Then the docs');
  await strip.getByText('Then the docs').waitFor();
  assert.deepEqual(await typed(edit), ['Add the tests first', true, 4, 7]);

  // A claim loads the open agent details again.
  await page.locator('[data-inspect-agent="codi"]').first().click();
  const details = page.locator('#kitchenBody'), note = '#kitchenBody [data-kitchen-mem-form] input[name="note"]';
  await page.locator(note).fill('The port is 8080');
  await select(note, 4, 8);
  await post('/api/claims', { owner: 'codi', target: 'Pay page', scope_key: 'shop:pay' });
  await details.getByText('Pay page').first().waitFor();
  assert.deepEqual(await typed(note), ['The port is 8080', true, 4, 8]);
}

/** Settings and memory profiles keep what is typed until it is saved or the dialog is closed. */
async function unsavedForms({ page, post, url }) {
  await post('/api/onboarding/dismiss', {});
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto(url);
  await page.locator('#connIndicator.conn-live').waitFor();

  const settings = page.locator('#settingsDialog'), tab = (id) => settings.locator(`[data-settings-tab="${id}"]`).click();
  // The dialog draws its open tab again once everything is loaded. Type before that.
  let answer;
  const held = new Promise((resolve) => { answer = resolve; });
  await page.route('**/api/webhooks', async (route) => { if (route.request().method() === 'GET') await held; await route.continue(); });
  await page.locator('#sidebarSettingsBtn').click();
  await settings.locator('#setHubName').fill('My hub');
  await tab('webhooks');
  const hook = settings.locator('[data-settings-webhook-form]'), bot = settings.locator('[data-settings-telegram-form]');
  await hook.locator('[name="kind"]').selectOption('telegram');
  await hook.locator('[name="chat_id"]').fill('-100');
  await hook.locator('.settings-switch').click();
  await hook.locator('[value="mention"]').uncheck();
  await bot.locator('[name="allowedChatIds"]').fill('123');
  await bot.locator('[name="allowedChatIds"]').evaluate((el) => { el.setSelectionRange(1, 2); el.drawnFirst = true; });
  const loaded = page.waitForResponse('**/api/webhooks');
  answer();
  await loaded;
  await page.waitForFunction(() => !document.querySelector('[data-settings-telegram-form] [name="allowedChatIds"]').drawnFirst);
  assert.deepEqual(await bot.locator('[name="allowedChatIds"]').evaluate((el) => [el === document.activeElement, el.selectionStart, el.selectionEnd]), [true, 1, 2]);
  const typedHook = async () => ({
    kind: await hook.locator('[name="kind"]').inputValue(), chat: await hook.locator('[name="chat_id"]').inputValue(),
    chatShown: await hook.locator('[name="chat_id"]').isVisible(), on: await hook.locator('.settings-switch').innerText(),
    mention: await hook.locator('[value="mention"]').isChecked(), blocked: await hook.locator('[value="blocked"]').isChecked(),
    bot: await bot.locator('[name="allowedChatIds"]').inputValue(),
  });
  const asTyped = { kind: 'telegram', chat: '-100', chatShown: true, on: 'On', mention: false, blocked: true, bot: '123' };
  assert.deepEqual(await typedHook(), asTyped);
  await tab('data');
  await tab('general');
  assert.equal(await settings.locator('#setHubName').inputValue(), 'My hub');
  await tab('webhooks');
  assert.deepEqual(await typedHook(), asTyped);

  // Saving one card stores it and leaves the other as it is typed.
  await hook.locator('.settings-switch').click();
  await hook.locator('[name="kind"]').selectOption('ntfy');
  await hook.locator('[name="url"]').fill('https://ntfy.sh/room');
  await hook.locator('[type="submit"]').click();
  await page.getByText('Saved. Webhook alerts are off.').waitFor();
  assert.equal(await hook.locator('[name="url"]').evaluate((el) => el.value === el.defaultValue && el.value), 'https://ntfy.sh/room');
  assert.equal((await typedHook()).mention, false);
  assert.equal(await bot.locator('[name="allowedChatIds"]').inputValue(), '123');
  await tab('general');
  await settings.locator('#settingsGeneralForm [type="submit"]').click();
  await page.locator('#hubNameEl').getByText('My hub').waitFor();
  await settings.locator('#setHubName').fill('Never mind');
  await page.locator('#closeSettingsBtn').click();
  await page.locator('#sidebarSettingsBtn').click();
  assert.equal(await settings.locator('#setHubName').inputValue(), 'My hub');
  await tab('webhooks');
  assert.equal(await bot.locator('[name="allowedChatIds"]').inputValue(), '');
  await page.locator('#closeSettingsBtn').click();

  const openMemory = async () => {
    await page.locator('#mobileMoreBtn').click();
    await page.locator('[data-mobile-proxy="memoryBtn"]').click();
  };
  await openMemory();
  const memory = page.locator('#memoryDialog'), text = memory.locator('textarea[name="content"]');
  const profile = (id) => memory.locator(`[data-mem-tab="${id}"]`).click();
  await profile('user');
  await text.fill('Short answers');
  await profile('workspace');
  assert.equal(await text.inputValue(), '');
  await text.fill('Run the tests');
  await memory.locator('[name="syncDisk"]').uncheck();
  await profile('notes');
  await profile('user');
  assert.equal(await text.inputValue(), 'Short answers');
  assert.match(await memory.locator('[data-profile-count]').innerText(), /^13 \//);
  await profile('workspace');
  assert.equal(await text.inputValue(), 'Run the tests');
  assert.equal(await memory.locator('[name="syncDisk"]').isChecked(), false);
  await memory.locator('[type="submit"]').filter({ hasText: 'Save' }).last().click();
  await page.getByText('Saved Project Memory (MEMORY.md)').waitFor();
  await page.locator('#closeMemoryBtn').click();
  await openMemory();
  await profile('user');
  assert.equal(await text.inputValue(), '');
  await profile('workspace');
  assert.equal(await text.inputValue(), 'Run the tests');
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

  // The page hides the split pane, so asking for what is in it closes the page
  const split = page.locator('#splitPane');
  for (const [tab, keys] of [['room', 'Control+\\'], ['diff', 'Control+Shift+D'], ['terminal', 'Control+J']]) {
    if (!(await split.isVisible())) await page.keyboard.press('Control+\\');
    await page.locator(`[data-split-tab="${tab}"]`).click();
    await openBrowser();
    assert.equal(await split.isVisible(), false, tab);
    await page.keyboard.press(keys);
    await split.waitFor();
    assert.equal(await drawer.isVisible(), false, tab);
  }
}

/** "Needs you" is whole and search can be reached at every width, whatever else asks for room in the top bar. */
async function topBar({ page, post, db, url }) {
  await post('/api/onboarding/dismiss', {});
  db.postMessage({ sender: 'writer', channel: 'general', body: 'The checkout page is up.' });
  db.postMessage({ sender: 'reviewer', channel: 'general', kind: 'proposal', body: 'Move the sessions table?' });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(url);
  await page.locator('#connIndicator.conn-live').waitFor();
  await page.locator('#needsYouBtn').waitFor();
  const people = page.locator('#rosterMode');
  if (!(await people.isVisible())) await page.locator('#rosterToggleBtn').click();
  await people.waitFor();

  const pills = { stopAllText: 'Stop all · 2', spendPillText: '$0.00 / $20.0', ramPillText: 'RAM 95%', updateAvailableText: 'Update ready · Reload' };
  for (const shown of [{}, pills]) {
    await page.evaluate((shown) => {
      for (const [id, text] of Object.entries(shown)) {
        const label = document.getElementById(id);
        label.textContent = text;
        label.parentElement.classList.remove('hidden');
      }
    }, shown);
    for (const width of [320, 390, 600, 781, 860, 1024, 1121, 1280, 1500, 1920]) {
      await page.setViewportSize({ width, height: 800 });
      await settleLayout(page);
      const cut = await page.evaluate(() => {
        const items = [...document.querySelectorAll('.topbar-right > *, .topbar-end > *')].filter(el => el.offsetWidth);
        return items.filter((el, i) => {
          const { left, right } = el.getBoundingClientRect();
          return left < (items[i - 1]?.getBoundingClientRect().right ?? 0) - 1 || right > window.innerWidth;
        }).map(el => el.id || el.className);
      });
      const at = `${width}px, ${Object.keys(shown).length} pills`;
      assert.deepEqual(cut, [], at);
      assert.equal(await page.locator('#needsYouBtn').isVisible(), true, at);
      assert.equal(await page.locator('#searchBox').isVisible() || await page.locator('#mobileSearchToggle').isVisible(), true, at);
    }
  }

  // Where the box does not fit, "/" opens it all the same, and the button closes it and ends the search
  const rows = page.locator('#messageList .msg-row');
  const count = n => page.waitForFunction(n => document.querySelectorAll('#messageList .msg-row').length === n, n);
  await page.setViewportSize({ width: 860, height: 800 });
  await settleLayout(page);
  assert.equal(await page.locator('#searchBox').isVisible(), false);
  await count(2);
  await page.keyboard.press('/');
  await page.keyboard.type('checkout');
  await count(1);
  const below = await page.evaluate(() => [...document.querySelectorAll('.topbar ~ *')].find(el => el.offsetHeight).getBoundingClientRect().top - document.getElementById('searchShell').getBoundingClientRect().bottom);
  assert.ok(below >= 0, `the opened search covers ${-below}px of the room`);
  await page.locator('#mobileSearchToggle').click();
  await count(2);
  assert.equal(await page.locator('#searchBox').isVisible(), false);
  await page.keyboard.press('/');
  assert.equal(await page.locator('#searchBox').isVisible(), true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#searchBox').isVisible(), false);

  // A search in use stays on screen when the window gets narrow
  await page.setViewportSize({ width: 1920, height: 800 });
  await page.locator('#searchBox').fill('checkout');
  await count(1);
  await page.setViewportSize({ width: 860, height: 800 });
  await settleLayout(page);
  assert.equal(await page.locator('#searchBox').isVisible(), true);
  assert.equal(await rows.count(), 1);
}

/** The inbox lets go of a mention once it was read, names the session of a room, and does not lose your place. */
async function needsYou({ page, post, db, url, broadcast }) {
  await post('/api/onboarding/dismiss', {});
  db.ensureChannel('general');
  const { workspace } = await (await post('/api/workspaces', { name: 'Acme site' })).json();
  await post('/api/channels', { name: 'design' });
  const say = (channel, body, extra = {}) => {
    const { seq } = db.postMessage({ sender: 'codex', channel, body, ...extra });
    broadcast('attention_updated', {});
    return seq;
  };
  const hold = channel => db.createPendingRelay({ channel, source_seq: 1, from_agent: 'claude', target_agent: 'codex', original_body: '@codex add the tests', hop: 1 });
  const long = Array.from({ length: 50 }, (_, i) => `Line ${i}`).join('\n');
  const question = say('design', '@human may I drop the old table?');
  say('design', long);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(url);
  await page.locator('#connIndicator.conn-live').waitFor();
  const count = n => page.locator('#needsYouText').filter({ hasText: new RegExp(`· ${n}$`) }).waitFor();
  const inbox = page.locator('#needsYouBody');
  const openInbox = () => page.locator('#needsYouBtn').click();
  const closeInbox = () => page.locator('#closeNeedsYouBtn').click();
  const chat = page.locator('#viewChat');
  await count(1);

  // The room opens at its newest message, below the question.
  await page.locator('#channelList [data-ch="design"]').click();
  await page.locator('#messageList').getByText('Line 49').waitFor();
  await page.waitForTimeout(600);
  await count(1);
  assert.deepEqual(db.getAttentionSummary('human').unread_mentions.map(m => m.seq), [question]);
  await chat.evaluate(el => { el.scrollTop = 0; });
  await page.locator('#needsYouBtn').waitFor({ state: 'hidden' });
  assert.deepEqual(db.getAttentionSummary('human').unread_mentions, []);

  // Posts that arrive behind the Board are read once you scroll down to them.
  await page.locator('.view-tab[data-view="board"]:visible').first().click();
  await post('/api/messages', { sender: 'codex', channel: 'design', body: 'A post behind the Board' });
  await page.waitForFunction(() => document.title.startsWith('(1)'));
  await page.locator('.view-tab[data-view="chat"]:visible').first().click();
  await settleLayout(page);
  assert.match(await page.title(), /^\(1\)/);
  await chat.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.waitForFunction(() => !document.title.startsWith('('));

  // Opened from the list, a newer mention leaves it, and an older one that was never on screen stays, also after a reload.
  await page.locator('#channelList [data-ch="general"]').click();
  const older = say('design', '@human which color?');
  say('design', long);
  const newer = say('design', '@human and which font?');
  await count(2);
  await openInbox();
  await inbox.locator(`[data-ny-open-message="${newer}"]`).click();
  await count(1);
  await page.reload();
  await page.locator('#connIndicator.conn-live').waitFor();
  await count(1);
  await openInbox();
  assert.deepEqual(await inbox.locator('.ny-message-item').evaluateAll(rows => rows.map(row => Number(row.dataset.nySeq))), [older]);
  await inbox.locator('[data-ny-open-message]').click();
  await page.locator('#needsYouBtn').waitFor({ state: 'hidden' });

  // In a narrow window the People panel covers the room, so a mention behind it is read once the panel is closed.
  await page.locator('#channelList [data-ch="general"]').click();
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.locator('#rosterToggleBtn').click();
  await post('/api/messages', { sender: 'codex', channel: 'general', body: '@human which logo?' });
  await count(1);
  await page.waitForTimeout(600);
  await count(1);
  await page.locator('#closeRosterBtn').click();
  await page.locator('#needsYouBtn').waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1280, height: 800 });

  // A room outside the open session is named with its session.
  hold('general');
  broadcast('attention_updated', {});
  await count(1);
  hold(`${workspace.id}__general`);
  broadcast('attention_updated', {});
  await count(2);
  await openInbox();
  const cards = inbox.locator('.relay-gate-card');
  assert.deepEqual((await cards.locator('.mono-meta').allInnerTexts()).map(text => text.split(' · ')[0]), ['#general', '#general (Acme site)']);

  // The focus stays on its button when the list is drawn again, and moves on to the next row when that one is gone.
  const focused = () => page.evaluate(() => document.activeElement.closest('article')?.outerHTML.match(/data-[a-z-]+="[^"]*"/)[0]);
  await cards.nth(1).locator('[data-drop-relay]').focus();
  const second = await focused();
  say('design', '@human one more thing');
  await count(3);
  await page.waitForFunction(() => document.activeElement.matches('[data-drop-relay]'));
  assert.equal(await focused(), second);
  await page.keyboard.press('Enter');
  await count(2);
  await page.waitForFunction(() => document.activeElement.matches('.ny-message-item'));

  // An edit in the list also counts when the message is then approved in the room.
  await cards.locator('textarea').fill('@codex add the tests, but not against production');
  await closeInbox();
  assert.equal(await page.locator('#relayGateBanner textarea').inputValue(), '@codex add the tests, but not against production');

  // An archived room no longer waits for you.
  await page.request.patch(`${url}/api/channels/design`, { data: { archived: true } });
  await count(1);
}

/** The second room of the split view works like the first one, and Escape closes one thing at a time. */
async function splitView({ page, post, db, url }) {
  db.ensureChannel('review');
  const send = async (body) => (await (await post('/api/messages', { sender: 'human', channel: 'review', wake: false, body })).json()).message.seq;
  await post('/api/onboarding/dismiss', {});
  await page.setViewportSize({ width: 1500, height: 850 });
  await page.goto(url);
  await page.locator('#connIndicator.conn-live').waitFor();
  await page.keyboard.press('Control+\\');
  await page.locator('[data-split-tab="room"]').click();
  await page.locator('#splitChannelSelect').selectOption('review');
  const pane = page.locator('#splitPaneBody');
  const seq = await send('Prices are final');
  await pane.getByText('Prices are final').waitFor();

  const menu = async (action) => {
    await pane.locator(`[data-seq="${seq}"]`).hover({ position: { x: 4, y: 4 } });
    await pane.locator(`[data-msg-menu="${seq}"]`).click();
    await page.getByRole('menuitem', { name: action, exact: true }).click();
  };
  const box = pane.locator(`[data-edit-textarea="${seq}"]`);
  await menu('Edit');
  await box.fill('Prices are not final');
  await send('One more question');
  await pane.getByText('One more question').waitFor();
  assert.equal(await box.inputValue(), 'Prices are not final');
  assert.ok(await box.evaluate((el) => el === document.activeElement));
  await box.press('Control+Enter');
  await pane.getByText('Prices are not final').waitFor();
  assert.equal(db.getMessage(seq).body, 'Prices are not final');

  await pane.locator(`[data-seq="${seq}"]`).hover({ position: { x: 4, y: 4 } });
  await pane.locator(`[data-open-thread="${seq}"]`).click();
  await page.locator('#threadMode').waitFor();
  await page.locator('#threadReplyInput').focus();
  await page.locator('[data-ch-menu="review"]').click();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('menuitem').count(), 0);
  assert.equal(await page.locator('#threadMode').isVisible(), true, 'the thread behind the menu stays open');
  await page.locator('#threadReplyInput').focus();
  await page.keyboard.press('Escape');
  await page.locator('#threadMode').waitFor({ state: 'hidden' });
  await page.waitForFunction((n) => document.activeElement?.dataset.openThread === n, String(seq));

  // A new message leaves the other rows alone, and the room follows it although the message box has grown.
  const row = pane.locator(`[data-seq="${seq}"]`);
  await row.locator('.msg-edited-detail summary').focus();
  await page.keyboard.press('Enter');
  for (let n = 1; n <= 20; n++) await send(`Question ${n}`);
  await pane.getByText('Question 20').waitFor();
  assert.ok(await row.locator('.msg-edited-detail').evaluate((el) => el.open));
  assert.ok(await row.locator('.msg-edited-detail summary').evaluate((el) => el === document.activeElement));
  const atEnd = () => page.waitForFunction(() => { const el = document.getElementById('splitPaneBody'); return el.scrollHeight - el.clientHeight - el.scrollTop <= 2; });
  await pane.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.locator('#msgInput').fill('One\nTwo\nThree\nFour\nFive\nSix');
  await settleLayout(page);
  await atEnd();
  await send('Question 21');
  await pane.getByText('Question 21').waitFor();
  await atEnd();
  await pane.evaluate((el) => { el.scrollTop = 40; });
  await settleLayout(page);
  await send('Question 22');
  await pane.getByText('Question 22').waitFor({ state: 'attached' });
  assert.equal(await pane.evaluate((el) => el.scrollTop), 40, 'a reader who scrolled back is not moved');

  await menu('Delete');
  await page.getByRole('menuitem', { name: 'Sure?' }).click();
  await row.waitFor({ state: 'detached' });
}

/** The line above a thread reply is about the thread's room, whichever room is selected. */
async function threadOfAnotherRoom({ page, post, db, url }) {
  for (const id of ['claude', 'codex']) db.upsertAgent({ id, display_name: id, status: 'online' });
  db.postMessage({ sender: 'claude', channel: 'general', body: 'Morning' });
  await post('/api/channels', { name: 'design' });
  const { seq } = db.postMessage({ sender: 'codex', channel: 'design', body: 'Who reviews the header?' });
  db.setChannelMembersRestricted('design', true);
  db.setChannelMember('design', 'codex', 'add');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${url}/?channel=all`);
  await page.locator('#connIndicator.conn-live').waitFor();
  await page.locator('#rosterList').getByText('Active in #general').waitFor({ state: 'attached' });
  const openThread = async () => {
    await page.locator(`#messageList [data-seq="${seq}"]`).hover();
    await page.locator(`#messageList [data-open-thread="${seq}"]`).first().click();
  };
  const box = page.locator('#threadReplyInput'), bar = page.locator('#threadNotifyBar');
  const people = () => page.locator('#rosterList').evaluate((el) => el.textContent.replace(/\s+/g, ' '));
  await openThread();
  await box.fill('@claude @codex can you look?');
  const add = bar.locator('[data-add-agent="claude"]');
  await add.waitFor();
  assert.equal(await bar.locator('[data-add-agent]').count(), 1);
  const before = await people();
  await add.click();
  await add.waitFor({ state: 'detached' });
  assert.ok(db.getChannelRoster('design').members.includes('claude'));
  assert.equal(await people(), before, 'the People list stays with the selected room');
  await post('/api/channels/design/members', { agent_id: 'claude', action: 'kick' });
  await add.waitFor();

  await box.fill('@all can you look?');
  await bar.getByText('(1 in #design)').waitFor();
  await bar.locator('[data-open-room-roster]').click();
  await page.locator('#rosterList').getByText('Active in #design').waitFor();
  await page.locator('#channelList .active[data-ch="design"]').waitFor();
  await openThread();
  await page.waitForFunction(() => document.getElementById('threadReplyInput').value === '@all can you look?');

  // A window that is visible again without a click has shown its newest message.
  const readTo = () => page.evaluate(() => JSON.parse(localStorage.getItem('ahub_last_read_v1')).design);
  await page.evaluate(() => Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }));
  const late = (await (await post('/api/messages', { sender: 'codex', channel: 'design', body: 'The header is done' })).json()).message.seq;
  await page.locator(`#messageList [data-seq="${late}"]`).waitFor();
  assert.ok(await readTo() < late);
  await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });
  assert.equal(await readTo(), late);
}

/** Older versions kept the owner's read positions in the browser only. */
async function firstStartAfterUpdate({ page, db, url }) {
  let read = 0;
  for (let n = 1; n <= 55; n++) read = db.postMessage({ sender: 'codex', channel: 'general', body: `@human question ${n}` }).seq;
  const unread = db.postMessage({ sender: 'codex', channel: 'general', body: '@human and one more?' }).seq;
  db.ensureChannel('design');
  await page.addInitScript((seq) => localStorage.setItem('ahub_last_read_v1', JSON.stringify({ general: seq })), read);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${url}/?channel=design`);
  await page.locator('#needsYouText').filter({ hasText: /· 1$/ }).waitFor();
  assert.deepEqual(db.getAttentionSummary('human').unread_mentions.map((m) => m.seq), [unread]);
}

/** Agents that were paused while the page loaded can answer again, and an agent set to Plan first stays in Plan. */
async function pausedAgents({ page, post, url }) {
  await post('/api/onboarding/dismiss', {});
  await post('/api/runner/agents', { id: 'planner', provider: 'claude', approvalMode: 'plan' });
  await post('/api/runner/pause', {});
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto(url);
  await page.locator('#connIndicator.conn-live').waitFor();
  const box = page.locator('#msgInput'), bar = page.locator('#notifyBar');
  await box.fill('hello?');
  await bar.locator('[data-resume-agents]').click();
  await bar.locator('[data-insert-mention="planner"]').waitFor();
  await box.fill('');

  const pressTab = async () => {
    const saved = page.waitForResponse((r) => r.url().includes('/overrides'));
    await box.press('Tab');
    return (await (await saved).json()).overrides;
  };
  assert.equal((await pressTab()).planMode, true);
  assert.equal(await pressTab(), null);
  assert.equal(await page.locator('[data-toggle-plan-mode]').innerText(), 'Plan');
  assert.equal(await page.getByText('Build mode').count(), 0);
}

for (const engine of [chromium, webkit]) {
  test(`${engine.name()} • keep a mention in the inbox until it was read, and keep your place in the list`, { timeout: 35_000 },
    t => withRoom(t, engine, needsYou, 'full'));

  test(`${engine.name()} • keep "Needs you" and search in reach at every width`, { timeout: 35_000 }, t => withRoom(t, engine, topBar, 'full'));

  test(`${engine.name()} • use the second room of the split view like the first`, t => withRoom(t, engine, splitView, 'full'));
  test(`${engine.name()} • say who answers in the room of the thread`, t => withRoom(t, engine, threadOfAnotherRoom, 'full'));
  test(`${engine.name()} • start after an update with the mentions that are really unread`, t => withRoom(t, engine, firstStartAfterUpdate, 'full'));
  test(`${engine.name()} • resume paused agents and keep a planning agent in Plan`, t => withRoom(t, engine, pausedAgents, 'full', { runnersEnabled: true }));
  test(`${engine.name()} • keep unsent text in the room it was typed in`, { timeout: 35_000 },
    t => withRoom(t, engine, unsentText, 'full', { runnersEnabled: true }));
  test(`${engine.name()} • write to the room next to the browser panel`, t => withRoom(t, engine, browserBesideChat, 'full'));
  test(`${engine.name()} • review changes file by file, stage one and commit it`, t => withRoom(t, engine, reviewAndCommit, 'full'));
  test(`${engine.name()} • merge only the commits that were on screen`, { timeout: 45_000 }, t => withRoom(t, engine, mergeWhatWasShown, 'full'));

  test(`${engine.name()} • see what one turn changed and keep your place in the diff`, { timeout: 60_000 }, t => withRoom(t, engine, turnDiff, 'full'));
  test(`${engine.name()} • keep what you typed, picked and opened when events draw it again`, { timeout: 35_000 },
    t => withRoom(t, engine, redraws, 'full', { runnersEnabled: true }));
  test(`${engine.name()} • keep what is typed in Settings and memory until it is saved`, { timeout: 35_000 }, t => withRoom(t, engine, unsavedForms, 'full'));
  test(`${engine.name()} • browse and launch plug-and-play orchestration workflows`, { timeout: 45_000 },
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
