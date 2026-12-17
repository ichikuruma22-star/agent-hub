// Plug-and-play Orchestration Workflows browser & team launcher dialog.
import { api, showToast } from './api.js';
import { iconSvg } from './icons.js';
import { escHtml as esc } from './markdown.js';

const $ = (id) => document.getElementById(id);

const CATEGORY_LABELS = {
  all: 'All',
  build: 'Build',
  review: 'Review',
  parallel: 'Parallel',
  security: 'Security',
};

const MODE_LABELS = {
  ask: 'Ask me first',
  auto_safe: 'Auto-Safe',
  'auto-edits': 'Auto-edit files',
  auto: 'Provider decides',
  plan: 'Plan first',
  'read-only': 'Read-only',
  yolo: 'Timed full auto',
};

const wf = {
  ctx: null,
  bound: false,
  templates: [],
  providers: [],
  liveModels: new Map(),
  category: 'all',
  selectedId: null,
  drafts: new Map(),
  roomMode: 'new',
  channelName: '',
  cwd: '',
  taskPrompt: '',
  busy: false,
};

function providerById(id) {
  return wf.providers.find((p) => p.id === id) || null;
}

function modelsForProvider(pid) {
  const live = wf.liveModels.get(pid);
  if (Array.isArray(live) && live.length) return live;
  const p = providerById(pid);
  if (!p) return [];
  const pLive = Array.isArray(p.liveModels) && p.liveModels.length
    ? p.liveModels.map((m) => (typeof m === 'string' ? { id: m, label: m } : { id: String(m.id || ''), label: String(m.label || m.id || '') })).filter((m) => m.id)
    : [];
  if (pLive.length) return pLive;
  return (Array.isArray(p.models) ? p.models : []).filter(Boolean).map((id) => ({ id, label: id }));
}

function selectedTemplate() {
  return wf.templates.find((t) => t.id === wf.selectedId) || wf.templates[0] || null;
}

function ensureDraftFor(tpl) {
  if (!tpl) return [];
  if (!wf.drafts.has(tpl.id)) {
    wf.drafts.set(tpl.id, tpl.roles.map((r) => ({
      roleKey: r.key,
      label: r.label,
      roleHint: r.roleHint,
      tier: r.tier,
      id: r.suggestedHandle || r.defaultHandle,
      provider: r.provider,
      model: r.model || '',
      effort: r.effort || '',
      approvalMode: r.approvalMode || 'ask',
      worktree: Boolean(r.worktree),
      systemPrompt: r.systemPrompt || '',
      promptDirty: false,
      suggestionReason: r.suggestionReason || '',
    })));
  }
  return wf.drafts.get(tpl.id);
}

function suggestedModelForProvider(pid, tier) {
  const models = modelsForProvider(pid);
  if (pid === 'claude') return tier === 'reasoning' ? 'opus' : 'sonnet';
  if (pid === 'antigravity') {
    const neon = models.find((m) => m.id.toLowerCase().includes('gemini-4-neon'));
    if (neon) return neon.id;
  }
  if (pid === 'qwen') return tier === 'reasoning' ? 'qwen4-max' : 'qwen3-coder-plus';
  if (pid === 'kimi') return tier === 'reasoning' ? 'kimi-k3.1-pro' : 'kimi-k3.1-pro-highspeed';
  if (pid === 'openai-compat' && models.length) return models[0].id;
  return '';
}

function pickValidOption(allowed, preferred) {
  const list = Array.isArray(allowed) && allowed.length ? allowed : [''];
  if (list.includes(preferred)) return preferred;
  if (preferred === 'auto_safe' && list.includes('auto-edits')) return 'auto-edits';
  if (preferred === 'plan' && list.includes('read-only')) return 'read-only';
  if (preferred === 'read-only' && list.includes('plan')) return 'plan';
  return list[0];
}

function activeChannelName() {
  const ch = wf.ctx?.currentChannel?.() || 'general';
  return ch === '__all__' ? 'general' : ch;
}

async function warmProviderModels(pid) {
  const p = providerById(pid);
  if (!p?.supportsLiveModels || !p?.detected?.found || wf.liveModels.has(pid)) return;
  try {
    const res = await api(`/api/runner/providers/${encodeURIComponent(pid)}/models`);
    if (Array.isArray(res?.models) && res.models.length) {
      wf.liveModels.set(pid, res.models.map((m) => (
        typeof m === 'string' ? { id: m, label: m } : { id: String(m.id || ''), label: String(m.label || m.id || '') }
      )).filter((m) => m.id));
      if ($('workflowsDialog')?.open) renderWorkflowDetail();
    }
  } catch { /* non-blocking best effort */ }
}

function selectTemplate(id) {
  const tpl = wf.templates.find((t) => t.id === id) || wf.templates[0];
  if (!tpl) return;
  wf.selectedId = tpl.id;
  wf.channelName = tpl.defaultChannel;
  const draft = ensureDraftFor(tpl);
  renderWorkflowList();
  renderWorkflowDetail();
  for (const pid of new Set(draft.map((a) => a.provider))) {
    warmProviderModels(pid);
  }
}

function renderFilterBar() {
  const bar = $('workflowsFilterBar');
  if (!bar) return;
  bar.innerHTML = Object.entries(CATEGORY_LABELS).map(([key, label]) => (
    `<button type="button" class="wf-filter-chip${wf.category === key ? ' active' : ''}" data-wf-cat="${esc(key)}" aria-pressed="${wf.category === key ? 'true' : 'false'}">${esc(label)}</button>`
  )).join('');
}

function renderWorkflowList() {
  const list = $('workflowsList');
  if (!list) return;
  const visible = wf.category === 'all'
    ? wf.templates
    : wf.templates.filter((t) => t.category === wf.category);
  if (!visible.length) {
    list.innerHTML = '<div class="empty-state compact"><p>No workflows in this category.</p></div>';
    return;
  }
  if (!visible.some((t) => t.id === wf.selectedId)) {
    wf.selectedId = visible[0].id;
    wf.channelName = visible[0].defaultChannel;
  }
  list.innerHTML = visible.map((t) => {
    const active = t.id === wf.selectedId;
    const cat = CATEGORY_LABELS[t.category] || t.category;
    return `<button type="button" class="wf-tpl-card${active ? ' active' : ''}" data-wf-select="${esc(t.id)}" aria-pressed="${active ? 'true' : 'false'}">`
      + `<div class="wf-tpl-head"><span class="wf-tpl-name">${esc(t.name)}</span><span class="tag-pill">${esc(t.roles.length)} AIs</span></div>`
      + `<p class="wf-tpl-tagline">${esc(t.tagline)}</p>`
      + `<div class="wf-tpl-meta"><span class="mono-meta">${esc(cat)}</span>${t.blindKickoff ? '<span class="tag-pill">Blind round</span>' : ''}</div>`
      + '</button>';
  }).join('');
}

function renderFlowStrip(tpl, draft) {
  const handleByKey = new Map(draft.map((d) => [d.roleKey, d.id || d.roleKey]));
  const mapStep = (step) => {
    if (step === 'You' || step === 'You pick winner') return `<span class="wf-flow-node wf-flow-human">${esc(step)}</span>`;
    let text = step;
    for (const [k, h] of handleByKey) {
      const def = tpl.roles.find((r) => r.key === k)?.defaultHandle;
      if (def) text = text.replaceAll(def, `@${h}`);
      text = text.replaceAll(k, `@${h}`);
    }
    return `<span class="wf-flow-node">${esc(text)}</span>`;
  };
  return tpl.flowSteps.map(mapStep).join('<span class="wf-flow-arrow" aria-hidden="true">→</span>');
}

function renderRoleCard(tpl, item, idx) {
  const p = providerById(item.provider) || wf.providers[0];
  const models = modelsForProvider(item.provider);
  const selectableProviders = wf.providers.filter((pr) => pr.id !== 'openai-compat' && pr.id !== 'acp');
  const providerOpts = (selectableProviders.length ? selectableProviders : wf.providers).map((pr) => {
    const installed = pr.command ? Boolean(pr.detected?.found) : true;
    const suffix = installed ? ' (installed)' : ' (not detected)';
    return `<option value="${esc(pr.id)}"${pr.id === item.provider ? ' selected' : ''}>${esc(pr.label + suffix)}</option>`;
  }).join('');

  const hasCurrentModel = !item.model || models.some((m) => m.id === item.model);
  const modelOpts = [
    `<option value=""${!item.model ? ' selected' : ''}>Tool's default</option>`,
    ...models.map((m) => `<option value="${esc(m.id)}"${m.id === item.model ? ' selected' : ''}>${esc(m.label || m.id)}</option>`),
    ...(!hasCurrentModel ? [`<option value="${esc(item.model)}" selected>${esc(item.model)} (custom)</option>`] : []),
  ].join('');

  const allowedModes = (p?.approvalModes || ['ask']).filter((m) => m !== 'yolo');
  const modeOpts = allowedModes.map((m) => (
    `<option value="${esc(m)}"${m === item.approvalMode ? ' selected' : ''}>${esc(MODE_LABELS[m] || m)}</option>`
  )).join('');

  const allowedEfforts = p?.efforts || [''];
  const effortOpts = allowedEfforts.map((ef) => (
    `<option value="${esc(ef)}"${ef === item.effort ? ' selected' : ''}>${esc(ef ? ef.charAt(0).toUpperCase() + ef.slice(1) : 'Default')}</option>`
  )).join('');

  return `<div class="wf-role-card" data-wf-role-idx="${idx}">`
    + `<div class="wf-role-head">`
    + `<div class="wf-role-title-wrap"><strong class="wf-role-title">${esc(item.label)}</strong>`
    + `${item.worktree ? '<span class="tag-pill">Isolated worktree</span>' : ''}`
    + `<span class="tag-pill">${esc(item.tier === 'reasoning' ? 'Reasoning' : 'Coding')}</span></div>`
    + `<span class="mono-meta wf-role-hint">${esc(item.roleHint)}</span>`
    + `</div>`
    + (item.suggestionReason ? `<div class="wf-suggest-note mono-meta">${iconSvg('sparkles')}<span>Auto-suggested: ${esc(item.suggestionReason)}</span></div>` : '')
    + `<div class="wf-role-grid">`
    + `<label class="wf-field"><span>Handle</span><input type="text" class="field-input compact" data-wf-field="id" data-wf-idx="${idx}" value="${esc(item.id)}" maxlength="32" autocomplete="off" /></label>`
    + `<label class="wf-field"><span>Provider / CLI</span><select class="field-select compact" data-wf-field="provider" data-wf-idx="${idx}">${providerOpts}</select></label>`
    + `<label class="wf-field"><span>Model</span><select class="field-select compact" data-wf-field="model" data-wf-idx="${idx}">${modelOpts}</select></label>`
    + `<label class="wf-field"><span>Permissions</span><select class="field-select compact" data-wf-field="approvalMode" data-wf-idx="${idx}">${modeOpts}</select></label>`
    + (allowedEfforts.length > 1
      ? `<label class="wf-field"><span>Effort</span><select class="field-select compact" data-wf-field="effort" data-wf-idx="${idx}">${effortOpts}</select></label>`
      : '')
    + `</div>`
    + `<details class="wf-prompt-details"><summary>Pre-loaded instructions (plug-and-play · click to inspect or edit)</summary>`
    + `<textarea class="field-textarea wf-prompt-area" rows="4" data-wf-field="systemPrompt" data-wf-idx="${idx}">${esc(item.systemPrompt)}</textarea>`
    + `</details>`
    + `</div>`;
}

function renderWorkflowDetail() {
  const pane = $('workflowsDetail');
  if (!pane) return;
  const tpl = selectedTemplate();
  if (!tpl) {
    pane.innerHTML = '<div class="empty-state compact"><p>Select a workflow template to configure.</p></div>';
    return;
  }
  const draft = ensureDraftFor(tpl);
  const curCh = activeChannelName();
  const installedCount = wf.providers.filter((p) => p.command && p.detected?.found).length;
  const launchLabel = wf.taskPrompt.trim()
    ? `Launch & start workflow (${draft.length} AIs)`
    : `Create workflow team (${draft.length} AIs)`;

  pane.innerHTML = `<div class="wf-detail-scroll">`
    + `<div class="wf-detail-head">`
    + `<div><h3 class="wf-detail-title">${esc(tpl.name)}</h3><p class="wf-detail-summary">${esc(tpl.summary)}</p></div>`
    + `<span class="tag-pill">${esc(installedCount ? `${installedCount} CLI${installedCount === 1 ? '' : 's'} detected` : 'Pick providers')}</span>`
    + `</div>`
    + `<div class="wf-flow-bar" aria-label="Workflow handoff flow">${renderFlowStrip(tpl, draft)}</div>`
    + `<div class="wf-explain-grid">`
    + `<div class="wf-explain-box"><div class="wf-explain-label">How it works</div><p>${esc(tpl.howItWorks)}</p></div>`
    + `<div class="wf-explain-box"><div class="wf-explain-label">When to use it</div><p>${esc(tpl.whenToUse)}</p></div>`
    + `</div>`
    + `<div class="wf-room-bar">`
    + `<label class="wf-field"><span>Where to run</span>`
    + `<select id="wfRoomMode" class="field-select compact">`
    + `<option value="new"${wf.roomMode === 'new' ? ' selected' : ''}>Create dedicated room</option>`
    + `<option value="current"${wf.roomMode === 'current' ? ' selected' : ''}>Use current room (#${esc(curCh)})</option>`
    + `</select></label>`
    + `<label class="wf-field${wf.roomMode === 'new' ? '' : ' hidden'}" id="wfChannelNameWrap"><span>New room name</span>`
    + `<input id="wfChannelName" type="text" class="field-input compact" value="${esc(wf.channelName || tpl.defaultChannel)}" maxlength="64" autocomplete="off" /></label>`
    + `<label class="wf-field wf-field-cwd"><span>Working folder (optional)</span>`
    + `<input id="wfCwdInput" type="text" class="field-input compact" value="${esc(wf.cwd)}" placeholder="Workspace default folder" autocomplete="off" /></label>`
    + `</div>`
    + `<div class="wf-section-label">Agents &amp; suggested models</div>`
    + `<div class="wf-roles-list">${draft.map((item, idx) => renderRoleCard(tpl, item, idx)).join('')}</div>`
    + `<div class="wf-kickoff-box">`
    + `<label class="wf-field"><span>Kickoff task (optional — leave blank to prepare the team and pre-fill your composer)</span>`
    + `<textarea id="wfTaskPrompt" class="field-textarea" rows="2" placeholder="${esc(tpl.kickoffPlaceholder)}">${esc(wf.taskPrompt)}</textarea></label>`
    + `</div>`
    + `</div>`
    + `<div class="wf-detail-footer">`
    + `<span id="wfApplyError" class="form-error" role="alert"></span>`
    + `<div class="wf-footer-actions">`
    + `<button type="button" class="btn-secondary btn-sm" id="wfCancelBtn">Cancel</button>`
    + `<button type="button" class="btn-primary btn-sm" id="wfLaunchBtn"${wf.busy ? ' disabled' : ''}>${iconSvg('zap')}<span>${esc(wf.busy ? 'Launching…' : launchLabel)}</span></button>`
    + `</div>`
    + `</div>`;
}

async function applySelectedWorkflow() {
  const tpl = selectedTemplate();
  if (!tpl || wf.busy) return;
  const draft = ensureDraftFor(tpl);
  const errEl = $('wfApplyError');
  if (errEl) errEl.textContent = '';

  const createChannel = wf.roomMode === 'new';
  const payload = {
    templateId: tpl.id,
    createChannel,
    channel: createChannel ? (wf.channelName.trim() || tpl.defaultChannel) : activeChannelName(),
    channelName: createChannel ? (wf.channelName.trim() || tpl.defaultChannel) : undefined,
    workspace_id: wf.ctx?.currentWorkspaceId?.() || 'default',
    cwd: wf.cwd.trim(),
    taskPrompt: wf.taskPrompt.trim(),
    agents: draft.map((d) => ({
      roleKey: d.roleKey,
      id: d.id.trim().toLowerCase().replace(/^@/, ''),
      provider: d.provider,
      model: d.model,
      effort: d.effort,
      approvalMode: d.approvalMode,
      worktree: d.worktree,
      ...(d.promptDirty ? { systemPrompt: d.systemPrompt } : {}),
    })),
  };

  wf.busy = true;
  const btn = $('wfLaunchBtn');
  if (btn) btn.disabled = true;
  try {
    const res = await api('/api/runner/workflows/apply', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    wf.taskPrompt = '';
    wf.drafts.clear();
    $('workflowsDialog')?.close();
    await wf.ctx?.onWorkflowApplied?.(res);
    const names = (res.agents || []).map((a) => `@${a.config?.id}`).filter(Boolean).join(', ');
    showToast(
      res.kickoff_seq
        ? `Started ${tpl.name} in #${res.channel} (${names})`
        : `Ready: ${tpl.name} in #${res.channel} (${names})`,
      'success',
      4000,
    );
  } catch (err) {
    if (errEl) errEl.textContent = err?.message || 'Could not launch workflow';
  } finally {
    wf.busy = false;
    const b = $('wfLaunchBtn');
    if (b) b.disabled = false;
  }
}

function onDetailChange(e) {
  const tpl = selectedTemplate();
  if (!tpl) return;
  if (e.target.id === 'wfRoomMode') {
    wf.roomMode = e.target.value === 'current' ? 'current' : 'new';
    $('wfChannelNameWrap')?.classList.toggle('hidden', wf.roomMode !== 'new');
    return;
  }
  if (e.target.id === 'wfChannelName') { wf.channelName = e.target.value; return; }
  if (e.target.id === 'wfCwdInput') { wf.cwd = e.target.value; return; }
  if (e.target.id === 'wfTaskPrompt') {
    wf.taskPrompt = e.target.value;
    const btn = $('wfLaunchBtn');
    if (btn) {
      const draft = ensureDraftFor(tpl);
      const label = wf.taskPrompt.trim() ? `Launch & start workflow (${draft.length} AIs)` : `Create workflow team (${draft.length} AIs)`;
      const span = btn.querySelector('span');
      if (span) span.textContent = label;
    }
    return;
  }
  const field = e.target.dataset?.wfField;
  const idx = Number(e.target.dataset?.wfIdx);
  if (!field || !Number.isInteger(idx)) return;
  const draft = ensureDraftFor(tpl);
  const item = draft[idx];
  if (!item) return;

  if (field === 'provider') {
    const nextPid = e.target.value;
    const nextP = providerById(nextPid);
    item.provider = nextPid;
    item.model = suggestedModelForProvider(nextPid, item.tier);
    item.approvalMode = pickValidOption(nextP?.approvalModes, item.approvalMode);
    item.effort = pickValidOption(nextP?.efforts, item.effort);
    item.suggestionReason = nextP
      ? `Selected ${nextP.label} · ${item.model || "tool's default"}`
      : '';
    renderWorkflowDetail();
    warmProviderModels(nextPid);
    return;
  }
  if (field === 'systemPrompt') {
    item.systemPrompt = e.target.value;
    item.promptDirty = true;
    return;
  }
  item[field] = e.target.value;
  if (field === 'id') {
    const flowBar = $('workflowsDetail')?.querySelector('.wf-flow-bar');
    if (flowBar) flowBar.innerHTML = renderFlowStrip(tpl, draft);
  }
}

function bindWorkflowsDialog() {
  if (wf.bound) return;
  wf.bound = true;
  $('closeWorkflowsBtn')?.addEventListener('click', () => $('workflowsDialog')?.close());
  $('workflowsDialog')?.addEventListener('click', (e) => {
    if (e.target === $('workflowsDialog')) $('workflowsDialog').close();
  });
  $('workflowsFilterBar')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-wf-cat]');
    if (!btn) return;
    wf.category = btn.dataset.wfCat || 'all';
    renderFilterBar();
    renderWorkflowList();
    renderWorkflowDetail();
  });
  $('workflowsList')?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-wf-select]');
    if (!card) return;
    selectTemplate(card.dataset.wfSelect);
  });
  $('workflowsDetail')?.addEventListener('change', onDetailChange);
  $('workflowsDetail')?.addEventListener('input', onDetailChange);
  $('workflowsDetail')?.addEventListener('click', (e) => {
    if (e.target.closest('#wfCancelBtn')) $('workflowsDialog')?.close();
    else if (e.target.closest('#wfLaunchBtn')) applySelectedWorkflow();
  });
}

export function initWorkflows(ctx) {
  wf.ctx = ctx;
  bindWorkflowsDialog();
  $('workflowsBtn')?.addEventListener('click', () => openWorkflowsDialog());
}

export async function openWorkflowsDialog(preferredTemplateId = null) {
  const dlg = $('workflowsDialog');
  if (!dlg) return;
  if (wf.ctx?.isTeammate?.()) {
    showToast('Workflows can only be launched by the room owner.', 'info');
    return;
  }
  if (!wf.ctx?.runnersEnabled?.()) {
    showToast('Managed agents are disabled on this server (AGENT_HUB_RUNNERS=0).', 'info');
    return;
  }
  wf.drafts.clear();
  wf.cwd = wf.ctx?.currentWorkspaceCwd?.() || '';
  wf.taskPrompt = '';
  $('workflowsList').innerHTML = '<div class="empty-state compact"><p>Loading orchestration workflows…</p></div>';
  $('workflowsDetail').innerHTML = '';
  dlg.showModal();
  try {
    const res = await api('/api/runner/workflows');
    wf.templates = Array.isArray(res?.templates) ? res.templates : [];
    wf.providers = Array.isArray(res?.providers) ? res.providers : [];
    wf.category = 'all';
    renderFilterBar();
    const initial = (preferredTemplateId && wf.templates.find((t) => t.id === preferredTemplateId)?.id)
      || wf.templates[0]?.id || null;
    if (initial) selectTemplate(initial);
    else {
      renderWorkflowList();
      renderWorkflowDetail();
    }
  } catch (err) {
    $('workflowsList').innerHTML = `<div class="empty-state compact"><p class="form-error">${esc(err?.message || 'Could not load workflows')}</p></div>`;
  }
}
