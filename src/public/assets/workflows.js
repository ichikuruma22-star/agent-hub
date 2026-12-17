// Plug-and-play Orchestration Workflows browser, guided custom builder,
// live workflow health coach, and one-click team launcher dialog.
import { api, showToast } from './api.js';
import { iconSvg } from './icons.js';
import { escHtml as esc } from './markdown.js';

const $ = (id) => document.getElementById(id);

const CATEGORY_LABELS = {
  all: 'All',
  custom: 'Custom',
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
};

const WRITE_MODES = new Set(['auto_safe', 'auto-edits', 'auto', 'yolo']);
const REVIEW_ROLE_RE = /\b(review|audit|architect|plan|investigat|red[- ]?team|scout|analyst|council|critic|qa\b)/i;

const wf = {
  ctx: null,
  bound: false,
  mode: 'browse', // 'browse' | 'builder'
  templates: [],
  patterns: [],
  providers: [],
  liveModels: new Map(),
  category: 'all',
  selectedId: null,
  drafts: new Map(),
  builder: null,
  roomMode: 'new',
  channelName: '',
  cwd: '',
  taskPrompt: '',
  busy: false,
};

function providerById(id) {
  return wf.providers.find((p) => p.id === id) || null;
}

function selectableProviders() {
  const list = wf.providers.filter((pr) => pr.id !== 'openai-compat' && pr.id !== 'acp');
  return list.length ? list : wf.providers;
}

function installedProviders() {
  return wf.providers.filter((p) => p.command && p.detected?.found);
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

function pickDiverseProviderForIndex(idx, tier) {
  const installed = installedProviders();
  if (installed.length) return installed[idx % installed.length].id;
  const defaults = tier === 'reasoning' ? ['claude', 'codex', 'antigravity'] : ['codex', 'claude', 'antigravity'];
  return defaults.find((pid) => providerById(pid)) || wf.providers[0]?.id || 'claude';
}

function activeChannelName() {
  const ch = wf.ctx?.currentChannel?.() || 'general';
  return ch === '__all__' ? 'general' : ch;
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
      promptTemplate: r.promptTemplate || r.systemPrompt || '',
      systemPrompt: r.systemPrompt || '',
      promptDirty: false,
      suggestionReason: r.suggestionReason || '',
    })));
  }
  return wf.drafts.get(tpl.id);
}

/**
 * Instant client-side mirror of server analyzeWorkflowHealth() so users see
 * guardrails and 1-click auto-fixes live while configuring or building workflows.
 */
function analyzeDraftHealth({ roles = [], pattern = 'sequential', category = 'custom', blindKickoff = false } = {}) {
  const checks = [];
  let score = 100;
  const add = (check, penalty = 0) => {
    checks.push(check);
    score = Math.max(0, score - penalty);
  };

  if (roles.length < 2) {
    add({
      id: 'too-few-roles',
      severity: 'error',
      title: 'Add at least 2 agents',
      detail: 'Orchestration workflows coordinate 2 to 4 specialized agents.',
    }, 40);
  } else if (roles.length > 4) {
    add({
      id: 'role-count-bloat',
      severity: 'warn',
      title: `${roles.length} agents can cause circular chatter`,
      detail: 'Teams of 2 to 4 focused roles finish faster and burn fewer tokens.',
    }, 15);
  }

  const writers = roles.filter((r) => WRITE_MODES.has(r.approvalMode));
  if (writers.length >= 2 && writers.some((r) => !r.worktree)) {
    const isParallel = pattern === 'parallel-worktree' || category === 'parallel';
    add({
      id: 'multi-writer-collision',
      severity: isParallel ? 'error' : 'warn',
      title: `${writers.length} agents can edit files without worktree isolation`,
      detail: 'Multiple writers in the same folder can overwrite each other\'s diffs. Enable isolated git worktrees on writers or keep one writer.',
      fixId: 'isolate-worktrees',
      fixLabel: 'Enable worktrees on writers',
    }, isParallel ? 30 : 18);
  }

  if (blindKickoff && roles.some((r) => WRITE_MODES.has(r.approvalMode))) {
    add({
      id: 'blind-council-writes',
      severity: 'error',
      title: 'Blind council agents should be read-only',
      detail: 'Sealed council models run concurrently without seeing each other. Read-only permissions prevent conflicting disk edits.',
      fixId: 'make-council-readonly',
      fixLabel: 'Set council to read-only',
    }, 25);
  }

  const writableReviewers = roles.filter((r) => (
    WRITE_MODES.has(r.approvalMode) && REVIEW_ROLE_RE.test(`${r.label || ''} ${r.defaultHandle || r.id || ''} ${r.roleHint || ''}`)
  ));
  if (writableReviewers.length > 0 && !blindKickoff) {
    add({
      id: 'reviewer-has-write',
      severity: 'warn',
      title: `Review/planning role (${writableReviewers.map((r) => r.label).join(', ')}) has file-edit access`,
      detail: 'Planners, reviewers, and auditors work best read-only so they critique without hijacking edits.',
      fixId: 'readonly-reviewers',
      fixLabel: 'Make review roles read-only',
    }, 12);
  }

  if (!blindKickoff && roles.length >= 2) {
    const refs = roles.map((r) => ({
      key: String(r.key || r.roleKey || ''),
      handle: String(r.defaultHandle || r.id || '').toLowerCase(),
    }));
    const hasSiblingHandoff = roles.some((r, idx) => {
      const txt = String(r.promptTemplate ?? r.systemPrompt ?? '');
      return refs.some((other, oIdx) => (
        oIdx !== idx && (
          (other.key && txt.includes(`{{${other.key}}}`))
          || (other.handle && txt.toLowerCase().includes(`@${other.handle}`))
        )
      ));
    });
    const hasHumanExit = roles.some((r) => /\b(human|user|sign[- ]?off|approved|report.*back|stop|final summary)\b/i.test(String(r.promptTemplate ?? r.systemPrompt ?? '')));
    if (!hasSiblingHandoff || !hasHumanExit) {
      add({
        id: 'missing-handoff-exit',
        severity: 'warn',
        title: !hasSiblingHandoff ? 'No explicit @mention handoff between roles' : 'No clear stop / report-to-human exit rule',
        detail: 'Tell each agent which sibling handle to @mention next and tell the final role when to stop and report back to you.',
        fixId: 'add-handoff-rules',
        fixLabel: 'Add handoff & exit rules',
      }, 15);
    }
  }

  const shortRoles = roles.filter((r) => String(r.promptTemplate ?? r.systemPrompt ?? '').trim().length < 40);
  if (shortRoles.length > 0) {
    add({
      id: 'weak-instructions',
      severity: 'warn',
      title: `Short instructions on ${shortRoles.map((r) => r.label || r.defaultHandle || r.id).join(', ')}`,
      detail: 'Add 2-4 concise rules covering scope, permissions, and who to hand off to.',
    }, 15);
  }

  const installed = installedProviders();
  const chosenModels = roles.map((r) => `${r.provider || ''}:${r.model || ''}`).filter((x) => x !== ':');
  if (installed.length >= 2 && roles.length >= 2 && new Set(chosenModels).size === 1) {
    add({
      id: 'single-model-echo',
      severity: 'tip',
      title: 'All roles use the same provider & model',
      detail: `You have ${installed.length} CLIs installed. Pairing distinct models across roles reduces blind spots.`,
      fixId: 'diversify-models',
      fixLabel: 'Auto-pair installed providers',
    }, 8);
  }

  if (!checks.length) {
    checks.push({
      id: 'all-good',
      severity: 'ok',
      title: 'Well-structured workflow',
      detail: 'Clear handoffs, safe file boundaries, and a focused team size.',
    });
  }

  const hasError = checks.some((c) => c.severity === 'error');
  const level = hasError || score < 60 ? 'risky' : score < 85 ? 'needs_tweaks' : 'strong';
  const summary = level === 'strong'
    ? 'Strong setup'
    : level === 'needs_tweaks'
      ? 'Good start, a few tweaks recommended'
      : 'Fix risky setup issues before launching';

  return { score, level, summary, checks };
}

function applyAutoFixToRoles(roles, fixId, { isBuilder = false } = {}) {
  if (!Array.isArray(roles) || !roles.length) return;
  if (fixId === 'isolate-worktrees') {
    for (const r of roles) {
      if (WRITE_MODES.has(r.approvalMode)) r.worktree = true;
    }
    return;
  }
  if (fixId === 'make-council-readonly') {
    for (const r of roles) {
      const p = providerById(r.provider);
      r.approvalMode = pickValidOption(p?.approvalModes, 'read-only');
    }
    return;
  }
  if (fixId === 'readonly-reviewers') {
    for (const r of roles) {
      if (WRITE_MODES.has(r.approvalMode) && REVIEW_ROLE_RE.test(`${r.label || ''} ${r.defaultHandle || r.id || ''} ${r.roleHint || ''}`)) {
        const p = providerById(r.provider);
        r.approvalMode = pickValidOption(p?.approvalModes, 'read-only');
      }
    }
    return;
  }
  if (fixId === 'diversify-models') {
    const installed = installedProviders();
    const pool = installed.length >= 2 ? installed : selectableProviders();
    roles.forEach((r, idx) => {
      const target = pool[idx % pool.length];
      if (!target) return;
      r.provider = target.id;
      r.model = suggestedModelForProvider(target.id, r.tier);
      r.approvalMode = pickValidOption(target.approvalModes, r.approvalMode);
      r.effort = pickValidOption(target.efforts, r.effort);
      if (!isBuilder) r.suggestionReason = `Auto-paired ${target.label} for cross-model diversity`;
      warmProviderModels(target.id);
    });
    return;
  }
  if (fixId === 'add-handoff-rules') {
    roles.forEach((r, idx) => {
      const field = isBuilder ? 'promptTemplate' : 'systemPrompt';
      const cur = String(r[field] || '').trim();
      const next = roles[idx + 1];
      if (next) {
        const nextHandle = isBuilder ? `{{${next.key}}}` : `@${next.id}`;
        if (!cur.includes(nextHandle) && !cur.toLowerCase().includes(`@${String(next.defaultHandle || next.id || '').toLowerCase()}`)) {
          r[field] = `${cur}\nHand off directly by @mentioning ${nextHandle} with exact changed files and next steps.`.trim();
          if (!isBuilder) r.promptDirty = true;
        }
      } else if (!/\b(human|user|final summary|stop)\b/i.test(cur)) {
        r[field] = `${cur}\nOnce verified, post a concise final summary for the human and stop.`.trim();
        if (!isBuilder) r.promptDirty = true;
      }
    });
  }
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

function makeBuilderFromPattern(patternId = 'sequential') {
  const pat = wf.patterns.find((p) => p.id === patternId) || wf.patterns[0];
  const starter = (pat?.starterRoles || []).map((r, idx) => {
    const pid = pickDiverseProviderForIndex(idx, r.tier);
    const prov = providerById(pid);
    return {
      key: r.key,
      label: r.label,
      defaultHandle: r.defaultHandle,
      roleHint: r.roleHint,
      tier: r.tier,
      provider: pid,
      model: suggestedModelForProvider(pid, r.tier),
      approvalMode: pickValidOption(prov?.approvalModes, r.approvalMode),
      effort: pickValidOption(prov?.efforts, r.effort),
      worktree: Boolean(r.worktree),
      promptTemplate: r.promptTemplate,
    };
  });
  return {
    editingId: null,
    pattern: pat?.id || 'sequential',
    name: '',
    category: pat?.defaultCategory || 'custom',
    defaultChannel: '',
    tagline: '',
    whenToUse: pat?.bestFor || '',
    howItWorks: pat?.tagline || '',
    blindKickoff: Boolean(pat?.blindKickoff),
    kickoffPlaceholder: 'Describe the task for this workflow team...',
    roles: starter,
  };
}

function openCustomBuilder({ patternId = 'sequential', cloneFrom = null, editCustom = null } = {}) {
  if (editCustom) {
    wf.builder = {
      editingId: editCustom.id,
      pattern: editCustom.pattern || (editCustom.blindKickoff ? 'blind-council' : 'sequential'),
      name: editCustom.name || '',
      category: editCustom.category || 'custom',
      defaultChannel: editCustom.defaultChannel || '',
      tagline: editCustom.tagline || '',
      whenToUse: editCustom.whenToUse || '',
      howItWorks: editCustom.howItWorks || '',
      blindKickoff: Boolean(editCustom.blindKickoff),
      kickoffPlaceholder: editCustom.kickoffPlaceholder || '',
      roles: (editCustom.roles || []).map((r) => ({
        key: r.key,
        label: r.label,
        defaultHandle: r.defaultHandle,
        roleHint: r.roleHint || '',
        tier: r.tier || 'reasoning',
        provider: r.provider || pickDiverseProviderForIndex(0, r.tier),
        model: r.model || '',
        approvalMode: r.approvalMode || 'read-only',
        effort: r.effort || '',
        worktree: Boolean(r.worktree),
        promptTemplate: r.promptTemplate || r.systemPrompt || '',
      })),
    };
  } else if (cloneFrom) {
    const draft = ensureDraftFor(cloneFrom);
    wf.builder = {
      editingId: null,
      pattern: cloneFrom.pattern || (cloneFrom.blindKickoff ? 'blind-council' : 'sequential'),
      name: `${cloneFrom.name} (Custom)`.slice(0, 64),
      category: cloneFrom.category || 'custom',
      defaultChannel: `${cloneFrom.defaultChannel}-custom`.slice(0, 48),
      tagline: cloneFrom.tagline || '',
      whenToUse: cloneFrom.whenToUse || '',
      howItWorks: cloneFrom.howItWorks || '',
      blindKickoff: Boolean(cloneFrom.blindKickoff),
      kickoffPlaceholder: cloneFrom.kickoffPlaceholder || '',
      roles: draft.map((d) => ({
        key: d.roleKey,
        label: d.label,
        defaultHandle: d.id,
        roleHint: d.roleHint || '',
        tier: d.tier || 'reasoning',
        provider: d.provider,
        model: d.model || '',
        approvalMode: d.approvalMode,
        effort: d.effort || '',
        worktree: Boolean(d.worktree),
        promptTemplate: d.promptDirty ? d.systemPrompt : (d.promptTemplate || d.systemPrompt),
      })),
    };
  } else {
    wf.builder = makeBuilderFromPattern(patternId);
  }
  wf.mode = 'builder';
  renderWorkflowList();
  renderWorkflowDetail();
  for (const pid of new Set((wf.builder.roles || []).map((r) => r.provider))) {
    warmProviderModels(pid);
  }
}

function selectTemplate(id) {
  const tpl = wf.templates.find((t) => t.id === id) || wf.templates[0];
  if (!tpl) return;
  wf.mode = 'browse';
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
  const customCount = wf.templates.filter((t) => t.custom).length;
  bar.innerHTML = Object.entries(CATEGORY_LABELS).map(([key, label]) => {
    const suffix = key === 'custom' && customCount ? ` (${customCount})` : '';
    return `<button type="button" class="wf-filter-chip${wf.category === key ? ' active' : ''}" data-wf-cat="${esc(key)}" aria-pressed="${wf.category === key ? 'true' : 'false'}">${esc(label + suffix)}</button>`;
  }).join('');
}

function renderWorkflowList() {
  const list = $('workflowsList');
  if (!list) return;
  const visible = wf.category === 'all'
    ? wf.templates
    : wf.category === 'custom'
      ? wf.templates.filter((t) => t.custom)
      : wf.templates.filter((t) => t.category === wf.category);
  const newBtn = `<button type="button" id="wfNewCustomBtn" class="btn-secondary btn-sm full-width wf-new-btn${wf.mode === 'builder' && !wf.builder?.editingId ? ' active' : ''}">${iconSvg('plus')}<span>New Custom Workflow</span></button>`;
  if (!visible.length) {
    list.innerHTML = `${newBtn}<div class="empty-state compact"><p>${wf.category === 'custom' ? 'No saved custom workflows yet. Create one with guided guardrails above.' : 'No workflows in this category.'}</p></div>`;
    return;
  }
  if (wf.mode === 'browse' && !visible.some((t) => t.id === wf.selectedId)) {
    wf.selectedId = visible[0].id;
    wf.channelName = visible[0].defaultChannel;
  }
  list.innerHTML = newBtn + visible.map((t) => {
    const active = wf.mode === 'browse' && t.id === wf.selectedId;
    const cat = CATEGORY_LABELS[t.category] || t.category;
    return `<button type="button" class="wf-tpl-card${active ? ' active' : ''}" data-wf-select="${esc(t.id)}" aria-pressed="${active ? 'true' : 'false'}">`
      + `<div class="wf-tpl-head"><span class="wf-tpl-name">${esc(t.name)}</span><span class="tag-pill">${esc(t.roles.length)} AIs</span></div>`
      + `<p class="wf-tpl-tagline">${esc(t.tagline)}</p>`
      + `<div class="wf-tpl-meta"><span class="mono-meta">${esc(cat)}</span><div class="wf-tpl-badges">${t.custom ? '<span class="tag-pill wf-custom-pill">Custom</span>' : ''}${t.blindKickoff ? '<span class="tag-pill">Blind round</span>' : ''}</div></div>`
      + '</button>';
  }).join('');
}

function renderCoachBox(health, { compactIfStrong = false } = {}) {
  if (!health) return '';
  if (compactIfStrong && health.level === 'strong' && health.checks.every((c) => c.severity === 'ok')) return '';
  const levelClass = health.level === 'strong' ? 'is-strong' : health.level === 'risky' ? 'is-risky' : 'is-warn';
  const items = health.checks.map((c) => {
    const sevClass = `wf-coach-sev-${c.severity}`;
    const fixBtn = c.fixId
      ? `<button type="button" class="btn-secondary btn-xs wf-coach-fix-btn" data-wf-fix="${esc(c.fixId)}">${iconSvg('sparkles')}<span>${esc(c.fixLabel || 'Auto-fix')}</span></button>`
      : '';
    return `<div class="wf-coach-item ${sevClass}">`
      + `<div class="wf-coach-item-text"><strong>${esc(c.title)}</strong><span>${esc(c.detail)}</span></div>`
      + fixBtn
      + `</div>`;
  }).join('');

  return `<div class="wf-coach-box ${levelClass}" id="wfCoachBox" aria-live="polite">`
    + `<div class="wf-coach-head">`
    + `<div class="wf-coach-title-row">${iconSvg('shield')}<strong>Workflow Coach</strong><span class="wf-coach-score">${esc(health.summary)} · ${esc(health.score)}/100</span></div>`
    + `</div>`
    + `<div class="wf-coach-list">${items}</div>`
    + `</div>`;
}

function renderFlowStrip(tpl, draft) {
  const handleByKey = new Map(draft.map((d) => [d.roleKey || d.key, d.id || d.defaultHandle || d.roleKey || d.key]));
  const steps = Array.isArray(tpl.flowSteps) && tpl.flowSteps.length
    ? tpl.flowSteps
    : (tpl.blindKickoff
      ? ['You', `${draft.map((d) => d.id || d.defaultHandle).join(' || ')} (sealed)`, 'You pick winner']
      : ['You', ...draft.map((d) => d.id || d.defaultHandle), 'You']);
  const mapStep = (step) => {
    if (step === 'You' || step === 'You pick winner') return `<span class="wf-flow-node wf-flow-human">${esc(step)}</span>`;
    let text = step;
    for (const [k, h] of handleByKey) {
      const def = tpl.roles?.find((r) => r.key === k)?.defaultHandle;
      if (def) text = text.replaceAll(def, `@${h}`);
      text = text.replaceAll(k, `@${h}`);
    }
    if (!text.includes('@')) text = `@${text}`;
    return `<span class="wf-flow-node">${esc(text)}</span>`;
  };
  return steps.map(mapStep).join('<span class="wf-flow-arrow" aria-hidden="true">→</span>');
}

function renderProviderAndModelOptions(item) {
  const p = providerById(item.provider) || wf.providers[0];
  const models = modelsForProvider(item.provider);
  const providerOpts = selectableProviders().map((pr) => {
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

  return { providerOpts, modelOpts, modeOpts, effortOpts, allowedEfforts };
}

function renderRoleCard(tpl, item, idx) {
  const { providerOpts, modelOpts, modeOpts, effortOpts, allowedEfforts } = renderProviderAndModelOptions(item);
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

function renderBuilderRoleCard(b, item, idx) {
  const { providerOpts, modelOpts, modeOpts, effortOpts, allowedEfforts } = renderProviderAndModelOptions(item);
  const siblings = b.roles.filter((_, i) => i !== idx).map((r) => `{{${r.key}}}`);
  return `<div class="wf-role-card" data-wf-builder-idx="${idx}">`
    + `<div class="wf-role-head">`
    + `<div class="wf-role-title-wrap"><strong class="wf-role-title">Agent ${idx + 1}: ${esc(item.label || item.defaultHandle || 'Role')}</strong></div>`
    + (b.roles.length > 2
      ? `<button type="button" class="btn-secondary btn-xs" data-wf-remove-role="${idx}">Remove</button>`
      : '<span class="mono-meta">Minimum 2 roles</span>')
    + `</div>`
    + `<div class="wf-role-grid">`
    + `<label class="wf-field"><span>Role label</span><input type="text" class="field-input compact" data-wf-bfield="label" data-wf-idx="${idx}" value="${esc(item.label)}" maxlength="48" placeholder="e.g. Security Reviewer" /></label>`
    + `<label class="wf-field"><span>Handle</span><input type="text" class="field-input compact" data-wf-bfield="defaultHandle" data-wf-idx="${idx}" value="${esc(item.defaultHandle)}" maxlength="32" placeholder="e.g. reviewer" /></label>`
    + `<label class="wf-field"><span>Role tier</span><select class="field-select compact" data-wf-bfield="tier" data-wf-idx="${idx}">`
    + `<option value="reasoning"${item.tier === 'reasoning' ? ' selected' : ''}>Reasoning (plan / review)</option>`
    + `<option value="coder"${item.tier === 'coder' ? ' selected' : ''}>Coding (build / fix)</option>`
    + `</select></label>`
    + `<label class="wf-field"><span>Preferred CLI</span><select class="field-select compact" data-wf-bfield="provider" data-wf-idx="${idx}">${providerOpts}</select></label>`
    + `<label class="wf-field"><span>Model</span><select class="field-select compact" data-wf-bfield="model" data-wf-idx="${idx}">${modelOpts}</select></label>`
    + `<label class="wf-field"><span>Permissions</span><select class="field-select compact" data-wf-bfield="approvalMode" data-wf-idx="${idx}">${modeOpts}</select></label>`
    + (allowedEfforts.length > 1
      ? `<label class="wf-field"><span>Effort</span><select class="field-select compact" data-wf-bfield="effort" data-wf-idx="${idx}">${effortOpts}</select></label>`
      : '')
    + `</div>`
    + `<label class="wf-check-row"><input type="checkbox" data-wf-bfield="worktree" data-wf-idx="${idx}"${item.worktree ? ' checked' : ''} /><span>Isolate in its own git worktree (recommended when 2+ agents edit files)</span></label>`
    + `<label class="wf-field"><span>Instructions (placeholders: <code>{{self}}</code>, <code>#{{channel}}</code>${siblings.length ? `, ${siblings.map((s) => `<code>${esc(s)}</code>`).join(', ')}` : ''})</span>`
    + `<textarea class="field-textarea wf-prompt-area" rows="4" data-wf-bfield="promptTemplate" data-wf-idx="${idx}" placeholder="1. Scope & read/write rules&#10;2. Who to @mention next (or stop and report to the human)">${esc(item.promptTemplate)}</textarea></label>`
    + `</div>`;
}

function renderCustomBuilder() {
  const pane = $('workflowsDetail');
  const b = wf.builder;
  if (!pane || !b) return;
  const activePat = wf.patterns.find((p) => p.id === b.pattern) || wf.patterns[0];
  const health = analyzeDraftHealth({
    roles: b.roles,
    pattern: b.pattern,
    category: b.category,
    blindKickoff: b.blindKickoff,
  });

  const patternCards = wf.patterns.map((p) => (
    `<button type="button" class="wf-pat-card${p.id === b.pattern ? ' active' : ''}" data-wf-pattern="${esc(p.id)}" aria-pressed="${p.id === b.pattern ? 'true' : 'false'}">`
    + `<strong>${esc(p.name)}</strong><span>${esc(p.tagline)}</span></button>`
  )).join('');

  const patTips = activePat?.guidance?.length
    ? `<ul class="wf-pat-tips">${activePat.guidance.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>`
    : '';

  pane.innerHTML = `<div class="wf-detail-scroll">`
    + `<div class="wf-detail-head">`
    + `<div><h3 class="wf-detail-title">${b.editingId ? 'Edit Custom Workflow' : 'Build a Guided Custom Workflow'}</h3>`
    + `<p class="wf-detail-summary">Start from a proven orchestration pattern. The Workflow Coach checks for file collisions, missing handoffs, and echo-chamber models as you edit.</p></div>`
    + `</div>`
    + `<div class="wf-section-label">1. Orchestration pattern</div>`
    + `<div class="wf-pattern-grid">${patternCards}</div>`
    + patTips
    + renderCoachBox(health, { compactIfStrong: false })
    + `<div class="wf-section-label">2. Workflow details</div>`
    + `<div class="wf-room-bar">`
    + `<label class="wf-field"><span>Workflow name</span><input id="wfBName" type="text" class="field-input compact" value="${esc(b.name)}" maxlength="64" placeholder="e.g. PR Security Shipper" autocomplete="off" /></label>`
    + `<label class="wf-field"><span>Category</span><select id="wfBCategory" class="field-select compact">`
    + ['custom', 'build', 'review', 'parallel', 'security'].map((c) => `<option value="${esc(c)}"${b.category === c ? ' selected' : ''}>${esc(CATEGORY_LABELS[c] || c)}</option>`).join('')
    + `</select></label>`
    + `<label class="wf-field"><span>Default room name</span><input id="wfBChannel" type="text" class="field-input compact" value="${esc(b.defaultChannel)}" maxlength="48" placeholder="Auto from workflow name" autocomplete="off" /></label>`
    + `</div>`
    + `<div class="wf-explain-grid">`
    + `<label class="wf-field"><span>Short tagline</span><input id="wfBTagline" type="text" class="field-input compact" value="${esc(b.tagline)}" maxlength="140" placeholder="One-line summary shown in the template list" /></label>`
    + `<label class="wf-field"><span>When to use it</span><input id="wfBWhen" type="text" class="field-input compact" value="${esc(b.whenToUse)}" maxlength="300" placeholder="When should your team pick this workflow?" /></label>`
    + `</div>`
    + `<div class="wf-flow-bar" aria-label="Live workflow handoff preview">${renderFlowStrip({ blindKickoff: b.blindKickoff, roles: b.roles }, b.roles)}</div>`
    + `<div class="wf-roles-head-row"><span class="wf-section-label">3. Agents (${b.roles.length}/6 · 2-4 recommended)</span>`
    + (b.roles.length < 6 ? `<button type="button" class="btn-secondary btn-xs" id="wfAddRoleBtn">${iconSvg('plus')}<span>Add agent</span></button>` : '')
    + `</div>`
    + `<div class="wf-roles-list">${b.roles.map((r, idx) => renderBuilderRoleCard(b, r, idx)).join('')}</div>`
    + `</div>`
    + `<div class="wf-detail-footer">`
    + `<span id="wfApplyError" class="form-error" role="alert"></span>`
    + `<div class="wf-footer-actions">`
    + `<button type="button" class="btn-secondary btn-sm" id="wfCancelBuilderBtn">Back</button>`
    + `<button type="button" class="btn-primary btn-sm" id="wfSaveCustomBtn"${wf.busy ? ' disabled' : ''}>${iconSvg('check')}<span>${esc(wf.busy ? 'Saving…' : b.editingId ? 'Save changes' : 'Save custom workflow')}</span></button>`
    + `</div>`
    + `</div>`;
}

function renderWorkflowDetail() {
  if (wf.mode === 'builder') {
    renderCustomBuilder();
    return;
  }
  const pane = $('workflowsDetail');
  if (!pane) return;
  const tpl = selectedTemplate();
  if (!tpl) {
    pane.innerHTML = '<div class="empty-state compact"><p>Select a workflow template to configure, or click New Custom Workflow.</p></div>';
    return;
  }
  const draft = ensureDraftFor(tpl);
  const curCh = activeChannelName();
  const installedCount = installedProviders().length;
  const health = analyzeDraftHealth({
    roles: draft,
    pattern: tpl.pattern,
    category: tpl.category,
    blindKickoff: tpl.blindKickoff,
  });
  const launchLabel = wf.taskPrompt.trim()
    ? `Launch & start workflow (${draft.length} AIs)`
    : `Create workflow team (${draft.length} AIs)`;

  const headActions = tpl.custom
    ? `<button type="button" class="btn-secondary btn-xs" id="wfEditCustomBtn">${iconSvg('edit')}<span>Edit</span></button>`
      + `<button type="button" class="btn-secondary btn-xs" id="wfDeleteCustomBtn">${iconSvg('trash')}<span>Delete</span></button>`
    : `<button type="button" class="btn-secondary btn-xs" id="wfCloneCustomBtn" title="Customize and save as your own reusable workflow">${iconSvg('copy')}<span>Save as Custom</span></button>`;

  pane.innerHTML = `<div class="wf-detail-scroll">`
    + `<div class="wf-detail-head">`
    + `<div><h3 class="wf-detail-title">${esc(tpl.name)}${tpl.custom ? ' <span class="tag-pill wf-custom-pill">Custom</span>' : ''}</h3><p class="wf-detail-summary">${esc(tpl.summary)}</p></div>`
    + `<div class="wf-detail-actions"><span class="tag-pill">${esc(installedCount ? `${installedCount} CLI${installedCount === 1 ? '' : 's'} detected` : 'Pick providers')}</span>${headActions}</div>`
    + `</div>`
    + `<div class="wf-flow-bar" aria-label="Workflow handoff flow">${renderFlowStrip(tpl, draft)}</div>`
    + `<div class="wf-explain-grid">`
    + `<div class="wf-explain-box"><div class="wf-explain-label">How it works</div><p>${esc(tpl.howItWorks)}</p></div>`
    + `<div class="wf-explain-box"><div class="wf-explain-label">When to use it</div><p>${esc(tpl.whenToUse)}</p></div>`
    + `</div>`
    + renderCoachBox(health, { compactIfStrong: true })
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
    + `<label class="wf-field"><span>Kickoff task (optional: leave blank to prepare the team and pre-fill your composer)</span>`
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

function updateLiveCoachElement() {
  const existing = $('wfCoachBox');
  const pane = $('workflowsDetail');
  if (!pane) return;
  let health;
  let compact = false;
  if (wf.mode === 'builder' && wf.builder) {
    health = analyzeDraftHealth({
      roles: wf.builder.roles,
      pattern: wf.builder.pattern,
      category: wf.builder.category,
      blindKickoff: wf.builder.blindKickoff,
    });
  } else {
    const tpl = selectedTemplate();
    if (!tpl) return;
    health = analyzeDraftHealth({
      roles: ensureDraftFor(tpl),
      pattern: tpl.pattern,
      category: tpl.category,
      blindKickoff: tpl.blindKickoff,
    });
    compact = true;
  }
  const html = renderCoachBox(health, { compactIfStrong: compact });
  if (existing && html) {
    existing.outerHTML = html;
  } else if (existing && !html) {
    existing.remove();
  } else if (!existing && html) {
    renderWorkflowDetail();
  }
}

async function reloadWorkflows(selectId = null) {
  const res = await api('/api/runner/workflows');
  wf.templates = Array.isArray(res?.templates) ? res.templates : [];
  wf.patterns = Array.isArray(res?.patterns) ? res.patterns : [];
  wf.providers = Array.isArray(res?.providers) ? res.providers : [];
  wf.drafts.clear();
  renderFilterBar();
  const target = (selectId && wf.templates.find((t) => t.id === selectId)?.id)
    || wf.templates[0]?.id || null;
  if (target) selectTemplate(target);
  else {
    wf.mode = 'browse';
    renderWorkflowList();
    renderWorkflowDetail();
  }
}

async function saveCustomWorkflowFromBuilder() {
  const b = wf.builder;
  if (!b || wf.busy) return;
  const errEl = $('wfApplyError');
  if (errEl) errEl.textContent = '';

  const payload = {
    name: b.name.trim(),
    pattern: b.pattern,
    category: b.category,
    defaultChannel: b.defaultChannel.trim() || undefined,
    tagline: b.tagline.trim() || undefined,
    summary: b.tagline.trim() || undefined,
    howItWorks: b.howItWorks.trim() || undefined,
    whenToUse: b.whenToUse.trim() || undefined,
    blindKickoff: b.blindKickoff,
    kickoffPlaceholder: b.kickoffPlaceholder.trim() || undefined,
    roles: b.roles.map((r) => ({
      key: r.key,
      label: r.label.trim(),
      defaultHandle: r.defaultHandle.trim().toLowerCase().replace(/^@/, ''),
      roleHint: r.roleHint || `${r.label.trim()} agent`,
      tier: r.tier,
      preferredProvider: r.provider,
      preferredModel: r.model,
      approvalMode: r.approvalMode,
      effort: r.effort,
      worktree: Boolean(r.worktree),
      promptTemplate: r.promptTemplate,
    })),
  };

  wf.busy = true;
  const btn = $('wfSaveCustomBtn');
  if (btn) btn.disabled = true;
  try {
    const url = b.editingId
      ? `/api/runner/workflows/${encodeURIComponent(b.editingId)}`
      : '/api/runner/workflows';
    const res = await api(url, {
      method: b.editingId ? 'PUT' : 'POST',
      body: JSON.stringify(payload),
    });
    const savedId = res?.workflow?.id || b.editingId;
    wf.builder = null;
    wf.category = 'all';
    await reloadWorkflows(savedId);
    showToast(`Saved custom workflow "${res?.workflow?.name || payload.name}"`, 'success');
  } catch (err) {
    if (errEl) errEl.textContent = err?.message || 'Could not save workflow';
  } finally {
    wf.busy = false;
    const btnNow = $('wfSaveCustomBtn');
    if (btnNow) btnNow.disabled = false;
  }
}

async function deleteSelectedCustomWorkflow() {
  const tpl = selectedTemplate();
  if (!tpl?.custom || wf.busy) return;
  wf.busy = true;
  try {
    await api(`/api/runner/workflows/${encodeURIComponent(tpl.id)}`, { method: 'DELETE' });
    await reloadWorkflows();
    showToast(`Deleted custom workflow "${tpl.name}"`, 'success');
  } catch (err) {
    const errEl = $('wfApplyError');
    if (errEl) errEl.textContent = err?.message || 'Could not delete workflow';
  } finally {
    wf.busy = false;
  }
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

function onBuilderChange(e) {
  const b = wf.builder;
  if (!b) return;
  if (e.target.id === 'wfBName') { b.name = e.target.value; return; }
  if (e.target.id === 'wfBCategory') { b.category = e.target.value; updateLiveCoachElement(); return; }
  if (e.target.id === 'wfBChannel') { b.defaultChannel = e.target.value; return; }
  if (e.target.id === 'wfBTagline') { b.tagline = e.target.value; return; }
  if (e.target.id === 'wfBWhen') { b.whenToUse = e.target.value; return; }

  const field = e.target.dataset?.wfBfield;
  const idx = Number(e.target.dataset?.wfIdx);
  if (!field || !Number.isInteger(idx) || !b.roles[idx]) return;
  const item = b.roles[idx];

  if (field === 'worktree') {
    item.worktree = Boolean(e.target.checked);
    updateLiveCoachElement();
    return;
  }
  if (field === 'provider') {
    const nextPid = e.target.value;
    const nextP = providerById(nextPid);
    item.provider = nextPid;
    item.model = suggestedModelForProvider(nextPid, item.tier);
    item.approvalMode = pickValidOption(nextP?.approvalModes, item.approvalMode);
    item.effort = pickValidOption(nextP?.efforts, item.effort);
    renderCustomBuilder();
    warmProviderModels(nextPid);
    return;
  }
  if (field === 'tier') {
    item.tier = e.target.value === 'coder' ? 'coder' : 'reasoning';
    item.model = suggestedModelForProvider(item.provider, item.tier);
    renderCustomBuilder();
    return;
  }
  item[field] = e.target.value;
  if (field === 'defaultHandle') {
    const flowBar = $('workflowsDetail')?.querySelector('.wf-flow-bar');
    if (flowBar) flowBar.innerHTML = renderFlowStrip({ blindKickoff: b.blindKickoff, roles: b.roles }, b.roles);
  }
  updateLiveCoachElement();
}

function onDetailChange(e) {
  if (wf.mode === 'builder') {
    onBuilderChange(e);
    return;
  }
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
    item.suggestionReason = nextP ? `Selected ${nextP.label} · ${item.model || "tool's default"}` : '';
    renderWorkflowDetail();
    warmProviderModels(nextPid);
    return;
  }
  if (field === 'systemPrompt') {
    item.systemPrompt = e.target.value;
    item.promptDirty = true;
    updateLiveCoachElement();
    return;
  }
  item[field] = e.target.value;
  if (field === 'id') {
    const flowBar = $('workflowsDetail')?.querySelector('.wf-flow-bar');
    if (flowBar) flowBar.innerHTML = renderFlowStrip(tpl, draft);
  }
  updateLiveCoachElement();
}

function addBuilderRole() {
  const b = wf.builder;
  if (!b || b.roles.length >= 6) return;
  const idx = b.roles.length;
  const tier = b.blindKickoff ? 'reasoning' : 'coder';
  const pid = pickDiverseProviderForIndex(idx, tier);
  const prov = providerById(pid);
  const key = `agent${idx + 1}`;
  const defaultHandle = b.blindKickoff ? `analyst-${idx + 1}` : `specialist-${idx + 1}`;
  const isParallel = b.pattern === 'parallel-worktree';
  b.roles.push({
    key,
    label: b.blindKickoff ? `Analyst ${idx + 1}` : `Specialist ${idx + 1}`,
    defaultHandle,
    roleHint: 'Focused specialist agent',
    tier,
    provider: pid,
    model: suggestedModelForProvider(pid, tier),
    approvalMode: pickValidOption(prov?.approvalModes, b.blindKickoff ? 'read-only' : 'auto_safe'),
    effort: pickValidOption(prov?.efforts, 'medium'),
    worktree: isParallel,
    promptTemplate: b.blindKickoff
      ? `You are {{self}} in the "{{workflowName}}" blind council in #{{channel}}.\n1. Inspect read-only and post your independent evidence-backed answer for the human.`
      : `You are {{self}} in the "{{workflowName}}" workflow in #{{channel}}.\n1. Complete your assigned scope cleanly and verify with tests.\n2. Report results back to the lead or human and stop.`,
  });
  renderCustomBuilder();
  warmProviderModels(pid);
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
    wf.mode = 'browse';
    renderFilterBar();
    renderWorkflowList();
    renderWorkflowDetail();
  });
  $('workflowsList')?.addEventListener('click', (e) => {
    if (e.target.closest('#wfNewCustomBtn')) {
      openCustomBuilder({ patternId: 'sequential' });
      return;
    }
    const card = e.target.closest('[data-wf-select]');
    if (!card) return;
    selectTemplate(card.dataset.wfSelect);
  });
  $('workflowsDetail')?.addEventListener('change', onDetailChange);
  $('workflowsDetail')?.addEventListener('input', onDetailChange);
  $('workflowsDetail')?.addEventListener('click', (e) => {
    const fixBtn = e.target.closest('[data-wf-fix]');
    if (fixBtn) {
      const fixId = fixBtn.dataset.wfFix;
      if (wf.mode === 'builder' && wf.builder) {
        applyAutoFixToRoles(wf.builder.roles, fixId, { isBuilder: true });
        renderCustomBuilder();
      } else {
        const tpl = selectedTemplate();
        if (tpl) {
          applyAutoFixToRoles(ensureDraftFor(tpl), fixId, { isBuilder: false });
          renderWorkflowDetail();
        }
      }
      return;
    }
    const patBtn = e.target.closest('[data-wf-pattern]');
    if (patBtn && wf.builder) {
      const nextPatId = patBtn.dataset.wfPattern;
      const fresh = makeBuilderFromPattern(nextPatId);
      wf.builder = {
        ...fresh,
        editingId: wf.builder.editingId,
        name: wf.builder.name,
        defaultChannel: wf.builder.defaultChannel,
      };
      renderCustomBuilder();
      return;
    }
    const rmBtn = e.target.closest('[data-wf-remove-role]');
    if (rmBtn && wf.builder && wf.builder.roles.length > 2) {
      wf.builder.roles.splice(Number(rmBtn.dataset.wfRemoveRole), 1);
      renderCustomBuilder();
      return;
    }
    if (e.target.closest('#wfAddRoleBtn')) { addBuilderRole(); return; }
    if (e.target.closest('#wfCloneCustomBtn')) { openCustomBuilder({ cloneFrom: selectedTemplate() }); return; }
    if (e.target.closest('#wfEditCustomBtn')) { openCustomBuilder({ editCustom: selectedTemplate() }); return; }
    if (e.target.closest('#wfDeleteCustomBtn')) { deleteSelectedCustomWorkflow(); return; }
    if (e.target.closest('#wfCancelBuilderBtn')) {
      wf.mode = 'browse';
      wf.builder = null;
      renderWorkflowList();
      renderWorkflowDetail();
      return;
    }
    if (e.target.closest('#wfSaveCustomBtn')) { saveCustomWorkflowFromBuilder(); return; }
    if (e.target.closest('#wfCancelBtn')) { $('workflowsDialog')?.close(); return; }
    if (e.target.closest('#wfLaunchBtn')) { applySelectedWorkflow(); }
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
  wf.mode = 'browse';
  wf.builder = null;
  wf.drafts.clear();
  wf.cwd = wf.ctx?.currentWorkspaceCwd?.() || '';
  wf.taskPrompt = '';
  wf.category = 'all';
  $('workflowsList').innerHTML = '<div class="empty-state compact"><p>Loading orchestration workflows…</p></div>';
  $('workflowsDetail').innerHTML = '';
  dlg.showModal();
  try {
    await reloadWorkflows(preferredTemplateId);
  } catch (err) {
    $('workflowsList').innerHTML = `<div class="empty-state compact"><p class="form-error">${esc(err?.message || 'Could not load workflows')}</p></div>`;
  }
}
