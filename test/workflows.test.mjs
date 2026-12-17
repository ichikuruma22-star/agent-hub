import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  WORKFLOW_TEMPLATES,
  renderWorkflowPrompt,
  suggestWorkflowAssignments,
  workflowTemplateById,
} from '../src/runners/workflows.mjs';
import { createHubServer } from '../src/server.mjs';
import { Keychain, memoryBackend } from '../src/runners/keychain.mjs';

const TOKEN = 'ahub_test_workflows_token_0123456789abcdef0123456789';

function fakeProviders(installedIds = []) {
  const installed = new Set(installedIds);
  const mk = (id, label, models, approvalModes, efforts = ['']) => ({
    id,
    label,
    command: id,
    detected: { found: installed.has(id) },
    models,
    approvalModes,
    efforts,
  });
  return [
    mk('claude', 'Claude Code', ['sonnet', 'opus', 'haiku'], ['ask', 'auto_safe', 'auto-edits', 'plan', 'read-only'], ['', 'low', 'medium', 'high', 'max']),
    mk('codex', 'OpenAI Codex', ['gpt-5.4', 'gpt-5.3-codex'], ['ask', 'auto_safe', 'auto-edits', 'read-only'], ['', 'low', 'medium', 'high', 'xhigh']),
    mk('gemini', 'Gemini CLI', ['gemini-2.5-pro'], ['ask', 'auto-edits', 'plan'], ['']),
    mk('opencode', 'OpenCode', [], ['ask', 'auto-edits', 'read-only'], ['']),
  ];
}

test('WORKFLOW_TEMPLATES are well-formed plug-and-play specs', () => {
  assert.ok(WORKFLOW_TEMPLATES.length >= 6);
  const seen = new Set();
  for (const tpl of WORKFLOW_TEMPLATES) {
    assert.ok(tpl.id && !seen.has(tpl.id), `unique template id: ${tpl.id}`);
    seen.add(tpl.id);
    assert.ok(tpl.name && tpl.tagline && tpl.summary);
    assert.ok(tpl.howItWorks.length > 40, `${tpl.id} has detailed howItWorks`);
    assert.ok(tpl.whenToUse.length > 30, `${tpl.id} has detailed whenToUse`);
    assert.ok(Array.isArray(tpl.flowSteps) && tpl.flowSteps.length >= 3);
    assert.ok(Array.isArray(tpl.roles) && tpl.roles.length >= 2);
    assert.ok(Array.isArray(tpl.entryRoles) && tpl.entryRoles.length >= 1);
    const roleKeys = new Set(tpl.roles.map((r) => r.key));
    for (const ek of tpl.entryRoles) assert.ok(roleKeys.has(ek), `${tpl.id} entryRole ${ek} exists`);
    for (const r of tpl.roles) {
      assert.ok(r.key && r.label && r.defaultHandle && r.promptTemplate.length > 40);
      assert.ok(r.tier === 'reasoning' || r.tier === 'coder');
    }
  }
});

test('suggestWorkflowAssignments promotes cross-provider diversity, single-CLI tiering, fallback, and handle deduplication', () => {
  const tpl = workflowTemplateById('builder-reviewer');
  assert.ok(tpl);

  // 1) Multi-CLI installed: assigns distinct installed CLIs across roles
  const multi = suggestWorkflowAssignments(tpl, fakeProviders(['claude', 'codex']));
  assert.equal(multi.length, 2);
  assert.notEqual(multi[0].provider, multi[1].provider, 'builder and reviewer get different installed providers');
  assert.ok(multi.every((m) => m.suggestionReason.length > 0));

  // 2) Single-CLI installed: uses that CLI for every role with tier-appropriate Claude models
  const single = suggestWorkflowAssignments(tpl, fakeProviders(['claude']));
  assert.equal(single[0].provider, 'claude');
  assert.equal(single[1].provider, 'claude');
  assert.equal(single[0].model, 'sonnet');
  assert.equal(single[1].model, 'opus');

  // 3) Zero installed: falls back cleanly to recommended providers without throwing
  const none = suggestWorkflowAssignments(tpl, fakeProviders([]));
  assert.equal(none.length, 2);
  assert.ok(none[0].provider && none[1].provider);
  assert.match(none[0].suggestionReason, /recommended/i);

  // 4) Handle deduplication when default handle is taken
  const taken = new Set(['builder', 'builder-2']);
  const deduped = suggestWorkflowAssignments(tpl, fakeProviders(['claude']), {
    checkHandle: (h, base) => {
      if (!taken.has(h)) return { free: true };
      let n = 2;
      while (taken.has(`${base}-${n}`)) n++;
      return { free: false, suggestion: `${base}-${n}` };
    },
  });
  assert.equal(deduped[0].suggestedHandle, 'builder-3');
  assert.equal(deduped[1].suggestedHandle, 'reviewer');
});

test('renderWorkflowPrompt interpolates self, channel, workflow name, and sibling handles', () => {
  const tpl = workflowTemplateById('plan-build-review');
  const handles = { architect: '@arch-1', builder: '@dev-1', reviewer: '@rev-1' };
  const prompt = renderWorkflowPrompt(tpl.roles[0].promptTemplate, handles, {
    self: '@arch-1',
    channel: 'feature-auth',
    workflowName: tpl.name,
  });
  assert.match(prompt, /@arch-1/);
  assert.match(prompt, /#feature-auth/);
  assert.match(prompt, /@dev-1/);
  assert.doesNotMatch(prompt, /\{\{[a-zA-Z0-9_]+\}\}/);
});

async function withHub(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ahub-wf-'));
  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    token: TOKEN,
    seed: false,
    writePidFile: false,
    rootDir: root,
    homeDir: root,
    setupHomeDir: root,
    dataDir: path.join(root, 'data'),
    configPath: path.join(root, 'hub.config.json'),
    skillsHomeDir: root,
    includeExternalSkills: false,
    autoWakeEnabled: false,
    runnersEnabled: true,
    bridgeEnabled: false,
    automationsAutoStart: false,
    secretKeychain: new Keychain({ backend: memoryBackend() }),
  });
  t.after(async () => {
    try { await hub.close(); }
    finally {
      try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 80 }); }
      catch { /* best effort on Windows temp handle release */ }
    }
  });
  const { url } = await hub.listen();
  hub.db.ensureChannel('general');
  const loginRes = await fetch(`${url}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: TOKEN }),
  });
  assert.equal(loginRes.status, 200);
  const ownerCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(ownerCookie, 'owner login returned session cookie');

  const req = async (route, { method = 'GET', body, token = null, headers: extraHeaders = {}, useCookie = true } = {}) => {
    const headers = { ...extraHeaders };
    if (token) headers.Authorization = `Bearer ${token}`;
    else if (useCookie) headers.Cookie = ownerCookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${url}${route}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, data };
  };
  return { hub, url, req, root };
}

test('HTTP workflows API lists templates, launches teams atomically, dedupes defaults, and enforces teammate auth', async (t) => {
  const { hub, req } = await withHub(t);
  const listAgents = async () => (await req('/api/runner/agents')).data.agents || [];

  // 1) List templates
  const listRes = await req('/api/runner/workflows');
  assert.equal(listRes.status, 200);
  assert.ok(Array.isArray(listRes.data.templates) && listRes.data.templates.length >= 6);
  assert.ok(Array.isArray(listRes.data.providers) && listRes.data.providers.length >= 3);
  const pbr = listRes.data.templates.find((x) => x.id === 'plan-build-review');
  assert.ok(pbr);
  assert.equal(pbr.roles.length, 3);
  assert.ok(pbr.roles.every((r) => r.systemPrompt && r.provider && r.suggestedHandle));

  // 2) Atomic validation failure: secret-like custom systemPrompt creates ZERO agents and ZERO new channels
  const badSecret = await req('/api/runner/workflows/apply', {
    method: 'POST',
    body: {
      templateId: 'builder-reviewer',
      createChannel: true,
      channelName: 'should-not-exist',
      agents: [
        { roleKey: 'builder', id: 'dev-a', provider: 'claude', model: 'sonnet' },
        { roleKey: 'reviewer', id: 'rev-a', provider: 'claude', model: 'opus', systemPrompt: 'Use sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456' },
      ],
    },
  });
  assert.equal(badSecret.status, 400);
  assert.match(String(badSecret.data.error || ''), /secret/i);
  assert.equal(hub.db.listChannels().some((c) => c.name === 'should-not-exist'), false);
  assert.equal((await listAgents()).length, 0);

  // 3) Launch Builder + Reviewer in a dedicated room without kickoff task (draft mode)
  const apply1 = await req('/api/runner/workflows/apply', {
    method: 'POST',
    body: {
      templateId: 'builder-reviewer',
      createChannel: true,
      channelName: 'build-login',
      agents: [
        { roleKey: 'builder', id: 'builder', provider: 'claude', model: 'sonnet', approvalMode: 'auto_safe' },
        { roleKey: 'reviewer', id: 'reviewer', provider: 'claude', model: 'opus', approvalMode: 'read-only' },
      ],
    },
  });
  assert.equal(apply1.status, 201, JSON.stringify(apply1.data));
  assert.equal(apply1.data.channel, 'build-login');
  assert.equal(apply1.data.agents.length, 2);
  assert.equal(apply1.data.kickoff_seq, null);
  assert.match(apply1.data.kickoff_draft, /^@builder /);
  const agentsAfter1 = await listAgents();
  const createdBuilder = agentsAfter1.find((a) => a.config.id === 'builder');
  const createdReviewer = agentsAfter1.find((a) => a.config.id === 'reviewer');
  assert.ok(createdBuilder && createdReviewer);
  assert.equal(createdBuilder.config.role, 'builder');
  assert.equal(createdReviewer.config.role, 'reviewer');
  assert.deepEqual(createdBuilder.config.channels, ['build-login']);
  assert.match(createdBuilder.config.systemPrompt, /@reviewer/);
  assert.match(createdReviewer.config.systemPrompt, /@builder/);
  assert.equal(hub.db.listChannels().some((c) => c.name === 'build-login'), true);

  // 4) Launching again with unmodified default handles auto-dedupes to builder-2 / reviewer-2
  const apply2 = await req('/api/runner/workflows/apply', {
    method: 'POST',
    body: {
      templateId: 'builder-reviewer',
      createChannel: true,
      channelName: 'build-billing',
    },
  });
  assert.equal(apply2.status, 201, JSON.stringify(apply2.data));
  assert.deepEqual(apply2.data.agents.map((a) => a.config.id), ['builder-2', 'reviewer-2']);

  // 5) Explicit handle collision returns 409 and creates zero partial agents
  const beforeCount = (await listAgents()).length;
  const collide = await req('/api/runner/workflows/apply', {
    method: 'POST',
    body: {
      templateId: 'bug-triage-fix',
      createChannel: false,
      channel: 'general',
      agents: [
        { roleKey: 'investigator', id: 'fresh-inv', provider: 'claude' },
        { roleKey: 'fixer', id: 'builder', provider: 'claude' },
      ],
    },
  });
  assert.equal(collide.status, 409);
  assert.equal((await listAgents()).length, beforeCount);

  // 6) Blind council with taskPrompt creates a real blind compare round (pause runners so tests never spawn live CLIs)
  assert.equal((await req('/api/runner/pause', { method: 'POST', body: {} })).status, 200);
  const blind = await req('/api/runner/workflows/apply', {
    method: 'POST',
    body: {
      templateId: 'blind-council',
      createChannel: true,
      channelName: 'arch-decision',
      taskPrompt: 'Compare SQLite vs Postgres for our local queue.',
      agents: [
        { roleKey: 'solverA', id: 'council-1', provider: 'claude', model: 'opus', approvalMode: 'read-only' },
        { roleKey: 'solverB', id: 'council-2', provider: 'claude', model: 'sonnet', approvalMode: 'read-only' },
      ],
    },
  });
  assert.equal(blind.status, 201, JSON.stringify(blind.data));
  assert.ok(Number(blind.data.kickoff_seq) > 0);
  const blindMsgs = hub.db.readMessages({ channel: 'arch-decision', limit: 10 });
  const blindRoot = blindMsgs.find((m) => m.seq === blind.data.kickoff_seq);
  assert.ok(blindRoot);
  assert.equal(blindRoot.meta?.blind_compare, true);
  assert.ok(blindRoot.meta?.blind_round?.id);

  // 7) API Bearer token without apiAdmin is blocked on POST, and Teammate token is blocked on both GET and POST
  const apiPost = await req('/api/runner/workflows/apply', {
    method: 'POST',
    token: TOKEN,
    useCookie: false,
    body: { templateId: 'builder-reviewer' },
  });
  assert.equal(apiPost.status, 403);

  const invite = await req('/api/invites', {
    method: 'POST',
    body: { handle: 'guest-dev', display_name: 'Guest', ttl_hours: 24 },
  });
  assert.equal(invite.status, 201, JSON.stringify(invite.data));
  const teammateToken = invite.data.raw_token;
  assert.ok(teammateToken);
  const tmGet = await req('/api/runner/workflows', { headers: { 'X-Invite-Token': teammateToken }, useCookie: false });
  assert.equal(tmGet.status, 403);
  const tmPost = await req('/api/runner/workflows/apply', {
    method: 'POST',
    headers: { 'X-Invite-Token': teammateToken },
    useCookie: false,
    body: { templateId: 'builder-reviewer' },
  });
  assert.equal(tmPost.status, 403);
});
