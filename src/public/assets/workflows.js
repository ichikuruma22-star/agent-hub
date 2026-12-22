// Workflows: ready-made teams of agents, your own versions of them, and the dialog that starts one.
import { api, showToast } from './api.js';
import { iconSvg } from './icons.js';
import { escHtml as esc } from './markdown.js';
import { APPROVAL_LABELS, PROVIDER_NAMES } from './views.js';

const $ = (id) => document.getElementById(id);
const MAX_AGENTS = 6;

const wf = {
  ctx: null,
  bound: false,
  mode: 'browse', // 'browse' | 'builder'
  templates: [],
  patterns: [],
  providers: [],
  liveModels: new Map(),
  selectedId: null,
  drafts: new Map(), // template id -> its agents, as shown in the dialog
  changed: new Set(), // template ids whose agents were changed there
  builder: null, // the workflow being written; `touched` once something was changed
  advice: [],
  shownAdvice: '',
  open: new Set(), // folds the reader opened
  roomMode: 'new',
  channelName: '',
  roomTyped: false, // a name someone typed stays until a team started with it
  cwd: '',
  folders: new Map(), // session id -> the folder typed there, kept the same way
  taskPrompt: '',
  busy: false,
};

const building = () => wf.mode === 'builder' && Boolean(wf.builder);
const selected = () => wf.templates.find((t) => t.id === wf.selectedId) || wf.templates[0] || null;

/**
 * One agent, in the shape both views edit. `edited` holds instructions changed before a
 * start. Like the template's they hold placeholders, so they follow a renamed agent or room.
 */
const toAgent = (r) => ({
  key: r.key,
  label: r.label || '',
  handle: r.suggestedHandle || r.defaultHandle || '',
  roleHint: r.roleHint || '',
  tier: r.tier || 'reasoning',
  provider: r.provider || '',
  model: r.model || '',
  effort: r.effort || '',
  approvalMode: r.approvalMode || 'ask',
  worktree: Boolean(r.worktree),
  promptTemplate: r.promptTemplate || '',
  edited: null,
});

function agentsOf(tpl) {
  if (!tpl) return [];
  if (!wf.drafts.has(tpl.id)) wf.drafts.set(tpl.id, tpl.roles.map(toAgent));
  return wf.drafts.get(tpl.id);
}
const agentsNow = () => (building() ? wf.builder.roles : agentsOf(selected()));

function noteChange() {
  if (building()) wf.builder.touched = true;
  else wf.changed.add(selected().id);
}
function forgetChanges(id) {
  wf.drafts.delete(id);
  wf.changed.delete(id);
}

const TOOL_FIELDS = ['provider', 'model', 'effort', 'approvalMode'];
/** What was changed in `mine` since `old` stays, everything else follows `now`. */
function mergeAgent(mine, old, now) {
  const kept = Object.keys(now).filter((name) => mine[name] !== old[name]);
  // A model, effort and permissions fit one provider, so they stay with it.
  if (mine.provider !== now.provider && kept.some((name) => TOOL_FIELDS.includes(name))) kept.push(...TOOL_FIELDS);
  return { ...now, ...Object.fromEntries(kept.map((name) => [name, mine[name]])) };
}

/** Keep what was changed on a start page since its agents were `old`, now that the saved ones are `now`. */
function keepChanges(id, old, now) {
  const byKey = (agents, key) => agents?.find((a) => a.key === key);
  const agents = now.map((a) => {
    const mine = byKey(wf.drafts.get(id), a.key);
    return mine ? mergeAgent(mine, byKey(old, a.key) || a, a) : a;
  });
  forgetChanges(id);
  if (!agents.some((a, idx) => Object.keys(a).some((name) => a[name] !== now[idx][name]))) return;
  wf.drafts.set(id, agents);
  wf.changed.add(id);
}

// ---------------- Providers and models ----------------

const providerById = (id) => wf.providers.find((p) => p.id === id) || null;
const isInstalled = (p) => !p?.command || Boolean(p.detected?.found);
const installedProviders = () => wf.providers.filter((p) => p.command && p.detected?.found);

function selectableProviders() {
  const list = wf.providers.filter((p) => p.id !== 'openai-compat' && p.id !== 'acp');
  return list.length ? list : wf.providers;
}

function modelsForProvider(pid) {
  const live = wf.liveModels.get(pid);
  if (live?.length) return live;
  const p = providerById(pid);
  const list = p?.liveModels?.length ? p.liveModels : p?.models || [];
  return list.map((m) => (typeof m === 'string' ? { id: m, label: m } : { id: String(m.id || ''), label: String(m.label || m.id || '') })).filter((m) => m.id);
}

function suggestedModel(pid, tier) {
  const models = modelsForProvider(pid);
  if (pid === 'claude') return tier === 'reasoning' ? 'opus' : 'sonnet';
  if (pid === 'antigravity') return models.find((m) => m.id.toLowerCase().includes('gemini-4-neon'))?.id || '';
  if (pid === 'qwen') return tier === 'reasoning' ? 'qwen4-max' : 'qwen3-coder-plus';
  if (pid === 'kimi') return tier === 'reasoning' ? 'kimi-k3.1-pro' : 'kimi-k3.1-pro-highspeed';
  if (pid === 'openai-compat') return models[0]?.id || '';
  return '';
}

function pickOption(allowed, preferred) {
  const list = Array.isArray(allowed) && allowed.length ? allowed : [''];
  if (list.includes(preferred)) return preferred;
  if (preferred === 'auto_safe' && list.includes('auto-edits')) return 'auto-edits';
  if (preferred === 'plan' && list.includes('read-only')) return 'read-only';
  if (preferred === 'read-only' && list.includes('plan')) return 'plan';
  return list[0];
}

function providerForNewAgent(idx, tier) {
  const installed = installedProviders();
  if (installed.length) return installed[idx % installed.length].id;
  const usual = tier === 'reasoning' ? ['claude', 'codex', 'antigravity'] : ['codex', 'claude', 'antigravity'];
  return usual.find(providerById) || wf.providers[0]?.id || 'claude';
}

function setProvider(agent, pid) {
  const p = providerById(pid);
  agent.provider = pid;
  agent.model = suggestedModel(pid, agent.tier);
  agent.approvalMode = pickOption(p?.approvalModes, agent.approvalMode);
  agent.effort = pickOption(p?.efforts, agent.effort);
  loadLiveModels(pid);
}

/** Ask a CLI for its current models once. Only the model lists change, so nobody typing is interrupted. */
async function loadLiveModels(pid) {
  const p = providerById(pid);
  if (!p?.supportsLiveModels || !p.detected?.found || wf.liveModels.has(pid)) return;
  wf.liveModels.set(pid, []);
  const res = await api(`/api/runner/providers/${encodeURIComponent(pid)}/models`).catch(() => null);
  if (!res?.models?.length) { wf.liveModels.delete(pid); return; } // asked again the next time this tool is shown
  wf.liveModels.set(pid, res.models.map((m) => (typeof m === 'string' ? { id: m, label: m } : { id: String(m.id || ''), label: String(m.label || m.id || '') })).filter((m) => m.id));
  agentsNow().forEach((agent, idx) => {
    const list = agent.provider === pid && $('workflowsDetail')?.querySelector(`select[data-wf-field="model"][data-wf-idx="${idx}"]`);
    if (!list) return;
    const fill = () => { list.innerHTML = fieldOptions(agent).model; };
    if (list === document.activeElement) list.addEventListener('blur', fill, { once: true });
    else fill();
  });
}
const loadModelsFor = (agents) => { for (const pid of new Set(agents.map((a) => a.provider))) loadLiveModels(pid); };

// ---------------- Room and instructions ----------------

function currentRoom() {
  const ch = wf.ctx?.currentChannel?.() || 'general';
  return ch === '__all__' ? 'general' : ch;
}
const sessionId = () => wf.ctx?.currentWorkspaceId?.() || 'default';
const roomLabel = (name) => wf.ctx?.roomLabel?.(name) || name;
const roomName = () => (wf.roomMode === 'new' ? wf.channelName.trim() || selected()?.defaultChannel || '' : roomLabel(currentRoom()));

const folderNote = () => { const folder = wf.cwd.split(/[\\/]/).filter(Boolean).pop(); return folder ? `in ${folder}` : ''; };

/** What the agent will be told, with handles and room filled in. The builder shows the placeholders. */
function instructionsOf(agent) {
  if (building()) return agent.promptTemplate;
  const words = new Map(agentsNow().map((a) => [a.key, `@${a.handle}`]));
  words.set('self', `@${agent.handle}`).set('channel', roomName()).set('workflowName', selected()?.name || '');
  return (agent.edited ?? agent.promptTemplate).replace(/\{\{(\w+)\}\}/g, (whole, key) => words.get(key) ?? whole);
}

/** The other way round: names in changed instructions become placeholders again. */
function withPlaceholders(agent, text) {
  const names = new Map(agentsNow().map((a) => [`@${a.handle}`, `{{${a.key}}}`]));
  names.set(`@${agent.handle}`, '{{self}}').set(`#${roomName()}`, '#{{channel}}').set(`"${selected().name}"`, '"{{workflowName}}"');
  for (const [name, placeholder] of names) {
    // @builder is not part of @builder-2.
    if (name.length > 1) text = text.replaceAll(name, (found, at, all) => (/[\w-]/.test(all[at + name.length] || '') ? found : placeholder));
  }
  return text;
}

// ---------------- Advice ----------------

function draftSpec() {
  const src = building() ? wf.builder : selected();
  return {
    pattern: src.pattern,
    category: src.category,
    blindKickoff: src.blindKickoff,
    entryRoles: src.entryRoles,
    roles: agentsNow().map((a) => ({
      key: a.key,
      label: a.label,
      defaultHandle: a.handle,
      roleHint: a.roleHint,
      provider: a.provider,
      model: a.model,
      approvalMode: a.approvalMode,
      worktree: a.worktree,
      promptTemplate: a.edited ?? a.promptTemplate,
    })),
  };
}

const worthFixing = (health) => (health?.checks || []).filter((c) => c.severity !== 'ok');
let checkTimer = null;
let checkSeq = 0;
/** Ask the hub what is worth changing. The rules are in analyzeWorkflowHealth(), and only there. */
function checkDraft(delay = 250) {
  clearTimeout(checkTimer);
  const seq = ++checkSeq;
  checkTimer = setTimeout(async () => {
    if (!selected() && !building()) return;
    const res = await api('/api/runner/workflows/analyze', { method: 'POST', body: JSON.stringify(draftSpec()) }).catch(() => null);
    if (!res || seq !== checkSeq) return;
    wf.advice = worthFixing(res.health);
    const slot = $('wfAdviceSlot');
    const html = renderAdvice();
    if (!slot || html === wf.shownAdvice) return;
    wf.shownAdvice = html;
    slot.innerHTML = html;
  }, delay);
}

function renderAdvice() {
  if (!wf.advice.length) return '';
  const urgent = wf.advice.some((c) => c.severity === 'error');
  const items = wf.advice.map((c) => `<li><span><strong>${esc(c.title)}.</strong> ${esc(c.detail)}</span>`
    + (c.fixId ? `<button type="button" class="btn-secondary btn-xs" data-wf-fix="${esc(c.fixId)}">${esc(c.fixLabel || 'Fix')}</button>` : '')
    + '</li>').join('');
  return `<section id="wfAdvice" class="wf-advice${urgent ? ' is-urgent' : ''}"><h4>${urgent ? 'Fix this first' : 'Suggestions'}</h4><ul>${items}</ul></section>`;
}

function applyFix(fixId) {
  const all = agentsNow();
  const named = wf.advice.find((c) => c.fixId === fixId)?.roles;
  const agents = Array.isArray(named) ? all.filter((a) => named.includes(a.key)) : all;
  if (fixId === 'isolate-worktrees') for (const a of agents) a.worktree = true;
  if (fixId === 'make-council-readonly' || fixId === 'readonly-reviewers') {
    for (const a of agents) a.approvalMode = pickOption(providerById(a.provider)?.approvalModes, 'read-only');
  }
  if (fixId === 'diversify-models') {
    const pool = installedProviders().length > 1 ? installedProviders() : selectableProviders();
    agents.forEach((a, idx) => setProvider(a, pool[idx % pool.length].id));
  }
  if (fixId === 'add-handoff-rules') addHandoffLines(all);
  noteChange();
  renderDetail();
  checkDraft(0);
}

/** Add who comes next, or when to stop, to the instructions that leave it out. */
function addHandoffLines(agents) {
  const inBuilder = building();
  const parallel = (inBuilder ? wf.builder : selected()).pattern === 'parallel-worktree';
  const call = (a) => (inBuilder ? `{{${a.key}}}` : `@${a.handle}`);
  agents.forEach((agent, idx) => {
    const text = instructionsOf(agent);
    const calls = (a) => text.includes(`{{${a.key}}}`) || text.toLowerCase().includes(`@${a.handle}`);
    const lines = [];
    if (parallel && idx === 0) {
      const left = agents.slice(1).filter((a) => !calls(a));
      if (left.length) lines.push(`Also give ${left.map(call).join(' and ')} work, and list the files each may change.`);
    }
    const next = parallel ? (idx ? agents[0] : null) : agents[idx + 1];
    if (next && !calls(next)) lines.push(`When you are done, mention ${call(next)} with the files you changed and what to do next.`);
    if (!next && !/\b(human|user|final summary|stop)\b/i.test(text)) lines.push('When everything is checked, post a short summary for the human and stop.');
    if (!lines.length) return;
    const longer = [text, ...lines].join('\n').trim();
    if (inBuilder) agent.promptTemplate = longer;
    else agent.edited = withPlaceholders(agent, longer);
  });
}

// ---------------- Drawing ----------------

/** Redraw one side of the dialog and put focus and scroll position back, so an update never interrupts anyone. */
function repaint(host, html, view = '') {
  const active = host.contains(document.activeElement) ? document.activeElement : null;
  const inFold = active?.tagName === 'SUMMARY';
  const known = inFold ? active.parentElement : active;
  const again = known && (known.id
    ? `#${CSS.escape(known.id)}`
    : [...known.attributes].filter((a) => a.name.startsWith('data-wf-')).map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join('') + (inFold ? ' > summary' : ''));
  const scroller = () => host.querySelector('.wf-detail-scroll') || host;
  const top = host.dataset.view === view ? scroller().scrollTop : 0;
  host.innerHTML = html;
  host.dataset.view = view;
  scroller().scrollTop = top;
  if (active) ((again && host.querySelector(again)) || host).focus({ preventScroll: true });
}

function renderList() {
  const list = $('workflowsList');
  if (!list) return;
  const row = (t) => {
    const active = !building() && t.id === selected()?.id;
    return `<button type="button" class="wf-tpl-card${active ? ' active' : ''}" data-wf-select="${esc(t.id)}" aria-pressed="${active}">`
      + `<span class="wf-tpl-name">${esc(t.name)}</span><span class="wf-tpl-tagline">${esc(t.tagline)}</span></button>`;
  };
  const group = (label, items) => (items.length ? `<h3 class="wf-group-label">${label}</h3>${items.map(row).join('')}` : '');
  const mine = wf.templates.filter((t) => t.custom);
  const builtIn = wf.templates.filter((t) => !t.custom);
  const resume = !building() && wf.builder?.touched;
  repaint(list, `<button type="button" id="wfNewCustomBtn" class="btn-secondary btn-sm full-width wf-new-btn" aria-pressed="${building()}">${iconSvg(resume ? 'edit' : 'plus')}<span>${resume ? 'Continue Your Draft' : 'New Workflow'}</span></button>`
    + (mine.length ? group('Yours', mine) + group('Built In', builtIn) : builtIn.map(row).join('')));
}

/** You → @builder → @reviewer → You. */
function renderFlow() {
  const src = building() ? wf.builder : selected();
  const agents = agentsNow();
  const handles = agents.map((a) => a.handle);
  const names = new Map(); // every name a step may use for an agent. One agent's key can be another's handle, and the handle counts.
  for (const nameOf of [(a) => a.key, (a) => a.handle, (a) => src.roles?.find((r) => r.key === a.key)?.defaultHandle]) {
    for (const a of agents) names.set(nameOf(a), `@${a.handle}`);
  }
  let steps = building() ? [] : src.flowSteps || [];
  if (!steps.length) {
    if (src.blindKickoff) steps = ['You', `${handles.join(' + ')} (blind)`, 'You compare'];
    else if (src.pattern === 'parallel-worktree' && handles.length > 2) steps = ['You', handles[0], handles.slice(1).join(' + '), handles[0], 'You'];
    else steps = ['You', ...handles, 'You'];
  }
  return steps.map((raw) => {
    // Workflows saved by older versions use other words for the same steps.
    const step = String(raw).replaceAll(' || ', ' + ').replace('(sealed)', '(blind)').replace(' (worktrees)', '').replace('You pick winner', 'You compare');
    if (/^You\b/.test(step)) return `<span class="wf-flow-node wf-flow-human">${esc(step)}</span>`;
    const text = step.replace(/[\w-]+/g, (name) => names.get(name) || name);
    return `<span class="wf-flow-node">${esc(text.includes('@') ? text : `@${text}`)}</span>`;
  }).join('<span class="wf-flow-arrow" aria-hidden="true">→</span>');
}

function fieldOptions(agent) {
  const p = providerById(agent.provider);
  const option = (value, label, current) => `<option value="${esc(value)}"${value === current ? ' selected' : ''}>${esc(label)}</option>`;
  const providers = selectableProviders();
  const models = [...modelsForProvider(agent.provider)];
  if (agent.model && !models.some((m) => m.id === agent.model)) models.push({ id: agent.model, label: agent.model });
  return {
    provider: (p && !providers.includes(p) ? [...providers, p] : providers)
      .map((pr) => option(pr.id, isInstalled(pr) ? pr.label : `${pr.label} (not installed)`, agent.provider)).join(''),
    model: option('', "Tool's default", agent.model) + models.map((m) => option(m.id, m.label || m.id, agent.model)).join(''),
    approvalMode: (p?.approvalModes || ['ask']).filter((m) => m !== 'yolo').map((m) => option(m, APPROVAL_LABELS[m] || m, agent.approvalMode)).join(''),
    effort: p?.efforts?.length > 1
      ? p.efforts.map((e) => option(e, e ? e.charAt(0).toUpperCase() + e.slice(1) : 'Default', agent.effort)).join('')
      : '',
  };
}

const field = (label, control) => `<label class="wf-field"><span>${label}</span>${control}</label>`;

/** A row that says who does what with which tool. Opening it shows the settings. */
function renderAgent(agent, idx) {
  const p = providerById(agent.provider);
  const options = fieldOptions(agent);
  const at = (name) => `data-wf-field="${name}" data-wf-idx="${idx}"`;
  const pick = (label, name) => (options[name] ? field(label, `<select class="field-select compact" ${at(name)}>${options[name]}</select>`) : '');
  const write = (label, name, max) => field(label, `<input type="text" class="field-input compact" ${at(name)} value="${esc(agent[name])}" maxlength="${max}" autocomplete="off" />`);
  const model = modelsForProvider(agent.provider).find((m) => m.id === agent.model)?.label || agent.model;
  const tool = PROVIDER_NAMES[agent.provider] || p?.label || agent.provider;
  const setup = [tool, model, APPROVAL_LABELS[agent.approvalMode], agent.worktree ? 'Own worktree' : ''].filter(Boolean).join(' · ');
  const others = building() ? wf.builder.roles.filter((a) => a !== agent).map((a) => `<code>{{${esc(a.key)}}}</code>`).join(' or ') : '';
  const fold = `${building() ? 'new' : selected().id}:${agent.key}`;
  return `<details class="wf-role-card" data-wf-fold="${esc(fold)}" data-wf-agent="${idx}"${wf.open.has(fold) ? ' open' : ''}>`
    + `<summary><span class="wf-role-who"><strong class="wf-role-title">${esc(agent.label)}</strong> <span class="wf-role-handle mono-meta">@${esc(agent.handle)}</span></span>`
    + `<span class="wf-role-setup">${esc(setup)}${isInstalled(p) ? '' : ' <span class="wf-role-missing">Not installed</span>'}</span>${iconSvg('chevronDown')}`
    + `<span class="wf-role-hint">${esc(agent.roleHint)}</span></summary>`
    + '<div class="wf-role-body">'
    + (isInstalled(p) ? '' : `<p class="wf-role-missing">${esc(tool)} is not installed on this computer. Install it, or choose another provider.</p>`)
    + `<div class="wf-role-grid">${building() ? write('Role', 'label', 48) : ''}${write('Handle', 'handle', 32)}${pick('Provider', 'provider')}${pick('Model', 'model')}${pick('Permissions', 'approvalMode')}${pick('Effort', 'effort')}${building() ? write('What it does', 'roleHint', 120) : ''}</div>`
    + `<label class="check-row"><input type="checkbox" ${at('worktree')}${agent.worktree ? ' checked' : ''} /><span>Work in its own git worktree</span></label>`
    + field('Instructions', `<textarea class="field-textarea wf-prompt-area" rows="6" ${at('instructions')}>${esc(instructionsOf(agent))}</textarea>`)
    + (building() ? `<p class="field-hint">Write ${others} to mention another agent, and <code>#{{channel}}</code> for the room.</p>` : '')
    + (building() && wf.builder.roles.length > 2 ? `<button type="button" class="btn-secondary btn-xs wf-remove" data-wf-remove-role="${idx}">Remove Agent</button>` : '')
    + '</div></details>';
}

const footer = (cancelId, okId, okLabel) => `<div class="wf-detail-footer"><span id="wfApplyError" class="form-error" role="alert"></span>`
  + `<div class="wf-footer-actions"><button type="button" class="btn-secondary btn-sm" id="${cancelId}">Cancel</button>`
  + `<button type="button" class="btn-primary btn-sm" id="${okId}"${wf.busy ? ' disabled' : ''}>${okLabel}</button></div></div>`;
const launchLabel = () => (wf.busy ? 'Starting…' : wf.taskPrompt.trim() ? 'Start' : 'Set Up Team');

function adviceSlot() {
  wf.shownAdvice = renderAdvice();
  return `<div id="wfAdviceSlot" aria-live="polite">${wf.shownAdvice}</div>`;
}

function templateHtml(tpl) {
  const here = roomLabel(currentRoom());
  const inNew = wf.roomMode === 'new';
  const actions = tpl.custom
    ? '<button type="button" class="btn-secondary btn-xs" id="wfEditCustomBtn">Edit</button><button type="button" class="btn-secondary btn-xs" id="wfDeleteCustomBtn">Delete</button>'
    : '<button type="button" class="btn-secondary btn-xs" id="wfCloneCustomBtn" title="Change a copy of this workflow and save it as your own">Customize</button>';
  return '<div class="wf-detail-scroll">'
    + `<div class="wf-detail-head"><h3 class="wf-detail-title">${esc(tpl.name)}</h3><div class="wf-detail-actions">${actions}</div></div>`
    + `<p class="wf-flow-bar">${renderFlow()}</p>`
    + `<dl class="wf-explain-grid"><div><dt>How it works</dt><dd>${esc(tpl.howItWorks)}</dd></div><div><dt>When to use it</dt><dd>${esc(tpl.whenToUse)}</dd></div></dl>`
    + `<label class="wf-field wf-task"><span class="wf-section-label">Task</span><textarea id="wfTaskPrompt" class="field-textarea" rows="3" placeholder="${esc(tpl.kickoffPlaceholder)}">${esc(wf.taskPrompt)}</textarea></label>`
    + '<p class="field-hint">Without a task the team is set up and waits for your first message in the room.</p>'
    + adviceSlot()
    + `<div class="wf-roles-head-row"><h4 class="wf-section-label">Agents</h4><button type="button" class="btn-secondary btn-xs${wf.changed.has(tpl.id) ? '' : ' hidden'}" id="wfResetBtn">Undo Changes</button></div>`
    + `<div class="wf-roles-list">${agentsOf(tpl).map(renderAgent).join('')}</div>`
    + `<h4 class="wf-section-label">Room</h4><div class="wf-roles-list"><details class="wf-role-card" data-wf-fold="room"${wf.open.has('room') ? ' open' : ''}>`
    + `<summary><span class="wf-role-who">${inNew ? 'New room' : 'This room'} <span class="wf-room-now mono-meta">#${esc(roomName())}</span></span><span class="wf-role-setup wf-folder-now" title="${esc(wf.cwd)}">${esc(folderNote())}</span>${iconSvg('chevronDown')}</summary>`
    + '<div class="wf-role-body"><div class="wf-role-grid">'
    + field('Room', `<select id="wfRoomMode" class="field-select compact"><option value="new"${inNew ? ' selected' : ''}>New room</option><option value="current"${inNew ? '' : ' selected'}>This room (#${esc(here)})</option></select>`)
    + (inNew ? field('Room name', `<input id="wfChannelName" type="text" class="field-input compact" value="${esc(wf.channelName)}" placeholder="${esc(tpl.defaultChannel)}" maxlength="64" autocomplete="off" />`) : '')
    + '</div>'
    + field('Folder the agents work in', `<input id="wfCwdInput" type="text" class="field-input compact" value="${esc(wf.cwd)}" placeholder="The Agent Hub folder" autocomplete="off" />`)
    + '</div></details></div>'
    + `</div>${footer('wfCancelBtn', 'wfLaunchBtn', launchLabel())}`;
}

function builderHtml(b) {
  const text = (label, name, id, max, hint = '') => field(label, `<input id="${id}" type="text" class="field-input compact" data-wf-text="${name}" value="${esc(b[name])}" maxlength="${max}" placeholder="${esc(hint)}" autocomplete="off" />`);
  const patterns = wf.patterns.map((p) => `<button type="button" class="wf-pat-card${p.id === b.pattern ? ' active' : ''}" data-wf-pattern="${esc(p.id)}" aria-pressed="${p.id === b.pattern}"><strong>${esc(p.name)}</strong><span>${esc(p.tagline)}</span></button>`).join('');
  return '<div class="wf-detail-scroll">'
    + `<div class="wf-detail-head"><h3 class="wf-detail-title">${b.editingId ? 'Edit Workflow' : 'New Workflow'}</h3></div>`
    + `<div class="wf-name-row">${text('Name', 'name', 'wfBName', 64, 'Release check')}${text('Room name', 'defaultChannel', 'wfBChannel', 48, 'Same as the workflow')}</div>`
    + `<h4 class="wf-section-label">Pattern</h4><div class="wf-pattern-grid">${patterns}</div>`
    + `<div class="wf-roles-head-row"><h4 class="wf-section-label">Agents</h4>${b.roles.length < MAX_AGENTS ? `<button type="button" class="btn-secondary btn-xs" id="wfAddRoleBtn">${iconSvg('plus')}<span>Add Agent</span></button>` : ''}</div>`
    + `<p class="wf-flow-bar">${renderFlow()}</p>`
    + adviceSlot()
    + `<div class="wf-roles-list">${b.roles.map(renderAgent).join('')}</div>`
    + `<details class="advanced-drawer" data-wf-fold="about"${wf.open.has('about') ? ' open' : ''}><summary>Description (optional)</summary><div class="wf-role-body">`
    + text('Short description, shown in the list', 'tagline', 'wfBTagline', 140)
    + text('How it works', 'howItWorks', 'wfBHow', 1000)
    + text('When to use it', 'whenToUse', 'wfBWhen', 300)
    + '</div></details>'
    + `</div>${footer('wfCancelBuilderBtn', 'wfSaveCustomBtn', wf.busy ? 'Saving…' : 'Save')}`;
}

function renderDetail() {
  const pane = $('workflowsDetail');
  if (!pane) return;
  if (building()) repaint(pane, builderHtml(wf.builder), 'builder');
  else if (selected()) repaint(pane, templateHtml(selected()), selected().id);
}

/** Typing changes these parts in place. Rebuilding the pane would take the field away mid-word. */
function refreshTexts() {
  const pane = $('workflowsDetail');
  const flow = pane?.querySelector('.wf-flow-bar');
  if (!flow) return;
  flow.innerHTML = renderFlow();
  const room = pane.querySelector('.wf-room-now');
  if (room) room.textContent = `#${roomName()}`;
  const folder = pane.querySelector('.wf-folder-now');
  if (folder) { folder.textContent = folderNote(); folder.title = wf.cwd; }
  $('wfResetBtn')?.classList.toggle('hidden', !wf.changed.has(selected().id));
  agentsNow().forEach((agent, idx) => {
    const row = pane.querySelector(`[data-wf-agent="${idx}"]`);
    row.querySelector('.wf-role-title').textContent = agent.label;
    row.querySelector('.wf-role-handle').textContent = `@${agent.handle}`;
    row.querySelector('.wf-role-hint').textContent = agent.roleHint;
    const text = row.querySelector('textarea');
    if (text !== document.activeElement) text.value = instructionsOf(agent);
  });
}

function setBusy(busy) {
  wf.busy = busy;
  const start = $('wfLaunchBtn');
  const save = $('wfSaveCustomBtn');
  if (start) { start.disabled = busy; start.textContent = launchLabel(); }
  if (save) { save.disabled = busy; save.textContent = busy ? 'Saving…' : 'Save'; }
}
function showError(text) {
  const el = $('wfApplyError');
  if (el) el.textContent = text;
}

// ---------------- Choosing, building, saving ----------------

function selectTemplate(id) {
  const tpl = wf.templates.find((t) => t.id === id) || wf.templates[0];
  if (!tpl) return;
  wf.mode = 'browse';
  if (!wf.builder?.touched) wf.builder = null;
  wf.selectedId = tpl.id;
  // A room of that name may be left from an earlier run. "New room" should mean a new one.
  if (!wf.roomTyped) wf.channelName = wf.ctx?.freeRoomName?.(tpl.defaultChannel) || tpl.defaultChannel;
  wf.advice = wf.changed.has(tpl.id) ? [] : worthFixing(tpl.health);
  renderList();
  renderDetail();
  checkDraft(0);
  loadModelsFor(agentsOf(tpl));
}

function openBuilder(builder) {
  wf.builder = { touched: false, editingId: null, kept: new Map(), ...builder };
  for (const key of [...wf.open]) if (key.startsWith('new:') || key === 'about') wf.open.delete(key);
  showBuilder();
}

function showBuilder() {
  wf.mode = 'builder';
  wf.advice = [];
  renderList();
  renderDetail();
  checkDraft(0);
  loadModelsFor(wf.builder.roles);
}

/** What someone typed goes only after a second click. */
function mayDropDraft(btn) {
  if (!wf.builder?.touched || wf.ctx?.confirmFirst?.(btn) !== false) return true;
  const name = wf.builder.name.trim();
  showToast(`This discards your draft${name ? ` "${name}"` : ''}.`, 'info', 3500);
  return false;
}

function fromPattern(id) {
  const pat = wf.patterns.find((p) => p.id === id) || wf.patterns[0];
  return {
    pattern: pat.id,
    category: pat.defaultCategory,
    blindKickoff: Boolean(pat.blindKickoff),
    name: '',
    defaultChannel: '',
    tagline: '',
    howItWorks: pat.tagline,
    whenToUse: pat.bestFor,
    kickoffPlaceholder: '',
    roles: pat.starterRoles.map((r, idx) => {
      const agent = toAgent(r);
      setProvider(agent, providerForNewAgent(idx, agent.tier));
      return agent;
    }),
  };
}

/** The own workflow, or a copy of a built-in one, with the changes made in the dialog. */
function fromTemplate(tpl, { copy = false } = {}) {
  return {
    editingId: copy ? null : tpl.id,
    pattern: tpl.pattern,
    category: tpl.category,
    blindKickoff: tpl.blindKickoff,
    name: copy ? `My ${tpl.name}`.slice(0, 64) : tpl.name,
    defaultChannel: tpl.defaultChannel,
    tagline: tpl.tagline || '',
    howItWorks: tpl.howItWorks || '',
    whenToUse: tpl.whenToUse || '',
    kickoffPlaceholder: tpl.kickoffPlaceholder || '',
    from: agentsOf(tpl).map((a) => ({ ...a })), // what the start page showed when this was made
    roles: agentsOf(tpl).map((a) => {
      const role = tpl.roles.find((r) => r.key === a.key);
      // The hub may have numbered the handle (builder-2) because it is taken today. That is not part of the workflow.
      const handle = a.handle === role.suggestedHandle ? role.defaultHandle : a.handle;
      return { ...a, handle, promptTemplate: a.edited ?? a.promptTemplate, edited: null };
    }),
  };
}

/** Another pattern brings other agents. What was written for this one comes back when you return to it. */
function switchPattern(id) {
  const b = wf.builder;
  if (!b || id === b.pattern) return;
  b.kept.set(b.pattern, b);
  const { editingId, from, name, defaultChannel, touched, kept } = b;
  wf.builder = { ...(kept.get(id) || fromPattern(id)), editingId, from, name, defaultChannel, touched, kept };
  wf.advice = [];
  renderDetail();
  checkDraft(0);
}

function addAgent() {
  const b = wf.builder;
  if (!b || b.roles.length >= MAX_AGENTS) return;
  let n = b.roles.length + 1;
  while (b.roles.some((a) => a.key === `agent${n}` || a.handle === `agent-${n}`)) n++;
  const agent = toAgent({
    key: `agent${n}`,
    label: `Agent ${n}`,
    defaultHandle: `agent-${n}`,
    tier: b.blindKickoff ? 'reasoning' : 'coder',
    approvalMode: b.blindKickoff ? 'read-only' : 'auto_safe',
    effort: 'medium',
    worktree: b.pattern === 'parallel-worktree',
    promptTemplate: b.blindKickoff
      ? 'You are {{self}} in the "{{workflowName}}" blind round in #{{channel}}.\n1. Read the code without changing it, then post your own answer for the human.'
      : 'You are {{self}} in the "{{workflowName}}" workflow in #{{channel}}.\n1. Do your part of the task and run the tests.\n2. Report the result and stop.',
  });
  setProvider(agent, providerForNewAgent(b.roles.length, agent.tier));
  b.roles.push(agent);
  b.touched = true;
  wf.open.add(`new:${agent.key}`);
  renderDetail();
  $('workflowsDetail')?.querySelector(`[data-wf-field="label"][data-wf-idx="${b.roles.length - 1}"]`)?.focus();
  checkDraft(0);
}

async function loadWorkflows(selectId = null) {
  const res = await api('/api/runner/workflows');
  const before = wf.templates;
  wf.templates = res?.templates || [];
  wf.patterns = res?.patterns || [];
  wf.providers = res?.providers || [];
  for (const id of [...wf.drafts.keys()]) {
    // Another window may have saved the workflow, and a handle the hub suggested earlier may be taken by now.
    const [old, now] = [before, wf.templates].map((list) => (list.find((t) => t.id === id)?.roles || []).map(toAgent));
    keepChanges(id, old, now);
  }
  // A draft whose workflow was deleted is saved as a new one.
  if (wf.builder && !wf.templates.some((t) => t.id === wf.builder.editingId)) wf.builder.editingId = null;
  if (!building()) { selectTemplate(selectId || wf.selectedId); return; }
  renderList();
  renderDetail();
  checkDraft(0);
}

async function saveBuilder() {
  const b = wf.builder;
  if (!b || wf.busy) return;
  if (b.name.trim().length < 2) {
    showError('Give the workflow a name first.');
    $('wfBName')?.focus();
    return;
  }
  const said = (text) => text.trim() || undefined;
  showError('');
  setBusy(true);
  try {
    const res = await api(b.editingId ? `/api/runner/workflows/${encodeURIComponent(b.editingId)}` : '/api/runner/workflows', {
      method: b.editingId ? 'PUT' : 'POST',
      body: JSON.stringify({
        name: b.name.trim(),
        pattern: b.pattern,
        category: b.category,
        blindKickoff: b.blindKickoff,
        defaultChannel: said(b.defaultChannel),
        tagline: said(b.tagline),
        howItWorks: said(b.howItWorks),
        whenToUse: said(b.whenToUse),
        kickoffPlaceholder: said(b.kickoffPlaceholder),
        roles: b.roles.map((a) => ({
          key: a.key,
          label: a.label.trim(),
          defaultHandle: a.handle,
          roleHint: a.roleHint.trim(),
          tier: a.tier,
          preferredProvider: a.provider,
          preferredModel: a.model,
          approvalMode: a.approvalMode,
          effort: a.effort,
          worktree: a.worktree,
          promptTemplate: a.promptTemplate,
        })),
      }),
    });
    wf.builder = null;
    wf.mode = 'browse';
    // What was changed on the start page after this draft was made is not in it, so it stays there.
    if (b.editingId) keepChanges(b.editingId, b.from, wf.templates.find((t) => t.id === b.editingId).roles.map(toAgent));
    setBusy(false);
    await loadWorkflows(res.workflow.id);
    showToast(`Saved "${res.workflow.name}"`, 'success');
  } catch (err) {
    showError(err?.message || 'The workflow was not saved.');
  } finally {
    setBusy(false);
  }
}

async function deleteSelected() {
  const tpl = selected();
  if (!tpl?.custom || wf.busy) return;
  try {
    await api(`/api/runner/workflows/${encodeURIComponent(tpl.id)}`, { method: 'DELETE' });
    await loadWorkflows();
    showToast(`Deleted "${tpl.name}"`, 'success');
  } catch (err) {
    showError(err?.message || 'The workflow was not deleted.');
  }
}

async function startSelected() {
  const tpl = selected();
  if (!tpl || wf.busy) return;
  const inNew = wf.roomMode === 'new';
  const channel = inNew ? wf.channelName.trim() || tpl.defaultChannel : currentRoom();
  showError('');
  setBusy(true);
  try {
    const res = await api('/api/runner/workflows/apply', {
      method: 'POST',
      body: JSON.stringify({
        templateId: tpl.id,
        createChannel: inNew,
        channel,
        channelName: inNew ? channel : undefined,
        workspace_id: sessionId(),
        cwd: wf.cwd.trim(),
        taskPrompt: wf.taskPrompt.trim(),
        agents: agentsOf(tpl).map((a) => ({
          roleKey: a.key,
          id: a.handle,
          provider: a.provider,
          model: a.model,
          effort: a.effort,
          approvalMode: a.approvalMode,
          worktree: a.worktree,
          ...(a.edited === null ? {} : { systemPrompt: instructionsOf(a) }),
        })),
      }),
    });
    wf.taskPrompt = '';
    wf.roomTyped = false;
    wf.folders.delete(sessionId());
    forgetChanges(tpl.id);
    $('workflowsDialog')?.close();
    await wf.ctx?.onWorkflowApplied?.(res);
    showToast(res.kickoff_seq
      ? `Started ${tpl.name} in #${roomLabel(res.channel)}`
      : `The team is ready in #${roomLabel(res.channel)}. Write the task and send it.`, 'success', 4000);
  } catch (err) {
    showError(err?.message || 'The workflow did not start.');
  } finally {
    setBusy(false);
  }
}

// ---------------- Events ----------------

function editAgent(idx, name, value) {
  const agent = agentsNow()[idx];
  if (!agent) return;
  noteChange();
  if (name === 'provider') setProvider(agent, value);
  else if (name === 'instructions' && building()) agent.promptTemplate = value;
  else if (name === 'instructions') agent.edited = withPlaceholders(agent, value);
  else if (name === 'handle') agent.handle = value.trim().toLowerCase().replace(/^@+/, '');
  else agent[name] = value;
  if (['label', 'roleHint', 'handle', 'instructions'].includes(name)) refreshTexts();
  else renderDetail();
  checkDraft();
}

function onEdit(e) {
  const el = e.target;
  // Text reports while it is typed, lists and checkboxes once they are set.
  if (el.matches('select, input[type="checkbox"]') !== (e.type === 'change')) return;
  const value = el.type === 'checkbox' ? el.checked : el.value;
  if (el.dataset.wfField) editAgent(Number(el.dataset.wfIdx), el.dataset.wfField, value);
  else if (el.dataset.wfText) Object.assign(wf.builder, { [el.dataset.wfText]: value, touched: true });
  else if (el.id === 'wfRoomMode') { wf.roomMode = value; renderDetail(); }
  else if (el.id === 'wfChannelName') { wf.channelName = value; wf.roomTyped = Boolean(value.trim()); refreshTexts(); }
  else if (el.id === 'wfCwdInput') { wf.cwd = value; wf.folders.set(sessionId(), value); refreshTexts(); }
  else if (el.id === 'wfTaskPrompt') { wf.taskPrompt = value; $('wfLaunchBtn').textContent = launchLabel(); }
}

function onDetailClick(e) {
  const hit = (sel) => e.target.closest(sel);
  const fix = hit('[data-wf-fix]');
  const pattern = hit('[data-wf-pattern]');
  const remove = hit('[data-wf-remove-role]');
  const del = hit('#wfDeleteCustomBtn');
  const undo = hit('#wfResetBtn');
  const clone = hit('#wfCloneCustomBtn');
  const edit = hit('#wfEditCustomBtn');
  const cancel = hit('#wfCancelBuilderBtn');
  if (fix) applyFix(fix.dataset.wfFix);
  else if (pattern) switchPattern(pattern.dataset.wfPattern);
  else if (remove) {
    if (wf.ctx?.confirmFirst?.(remove) === false) return;
    wf.builder.roles.splice(Number(remove.dataset.wfRemoveRole), 1);
    wf.builder.touched = true;
    renderDetail();
    checkDraft(0);
  } else if (del) { if (wf.ctx?.confirmFirst?.(del) !== false) deleteSelected(); }
  else if (hit('#wfAddRoleBtn')) addAgent();
  else if (undo) { if (wf.ctx?.confirmFirst?.(undo) !== false) { forgetChanges(selected().id); renderDetail(); checkDraft(0); } }
  else if (clone) { if (mayDropDraft(clone)) openBuilder(fromTemplate(selected(), { copy: true })); }
  else if (edit) {
    if (wf.builder?.touched && wf.builder.editingId === selected().id) showBuilder();
    else if (mayDropDraft(edit)) openBuilder(fromTemplate(selected()));
  } else if (cancel) { if (mayDropDraft(cancel)) { wf.builder = null; selectTemplate(wf.selectedId); } }
  else if (hit('#wfSaveCustomBtn')) saveBuilder();
  else if (hit('#wfCancelBtn')) $('workflowsDialog')?.close();
  else if (hit('#wfLaunchBtn')) startSelected();
}

function bindWorkflowsDialog() {
  if (wf.bound) return;
  wf.bound = true;
  const dlg = $('workflowsDialog');
  const detail = $('workflowsDetail');
  $('closeWorkflowsBtn')?.addEventListener('click', () => dlg.close());
  dlg?.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  $('workflowsList')?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-wf-select]');
    if (card) selectTemplate(card.dataset.wfSelect);
    else if (e.target.closest('#wfNewCustomBtn') && !building()) {
      if (wf.builder?.touched) showBuilder();
      else openBuilder(fromPattern('sequential'));
    }
  });
  detail?.addEventListener('input', onEdit);
  detail?.addEventListener('change', onEdit);
  detail?.addEventListener('click', onDetailClick);
  detail?.addEventListener('toggle', (e) => {
    const fold = e.target.dataset?.wfFold;
    if (fold) wf.open[e.target.open ? 'add' : 'delete'](fold);
  }, true);
}

export function initWorkflows(ctx) {
  wf.ctx = ctx;
  bindWorkflowsDialog();
  $('workflowsBtn')?.addEventListener('click', () => openWorkflowsDialog());
}

export async function openWorkflowsDialog() {
  const dlg = $('workflowsDialog');
  if (!dlg) return;
  if (wf.ctx?.isTeammate?.()) { showToast('Only the owner can start workflows.', 'info'); return; }
  if (!wf.ctx?.runnersEnabled?.()) { showToast('Built-in agents are off on this hub, so workflows cannot run.', 'info'); return; }
  // Everything typed is still here, so closing the dialog by accident costs nothing.
  if (!wf.builder?.touched) { wf.builder = null; wf.mode = 'browse'; }
  wf.cwd = wf.folders.get(sessionId()) ?? (wf.ctx?.currentWorkspaceCwd?.() || '');
  $('workflowsList').innerHTML = '<p class="wf-loading">Loading…</p>';
  $('workflowsDetail').innerHTML = '';
  dlg.showModal();
  try {
    await loadWorkflows();
  } catch (err) {
    $('workflowsList').innerHTML = `<p class="form-error">${esc(err?.message || 'The workflows did not load.')}</p>`;
  }
}
