// "Restaurant + Chef + Native Kitchen" UX (#900):
// 1) Inline Composer Kitchen Bar — tweak model/effort/speed/context/mode right above the message box.
// 2) Agent Kitchen Inspector Drawer — inspect any managed or external native-app session in #rightPanel.
import { contextReading } from './context-usage.js';
import { iconSvg } from './icons.js';
import { escHtml } from './markdown.js';
import { mentionPattern, mentionText } from './mentions.js';
import { agentBadges, agentHueClass, avatar, formatRelativeTime, formatTime, presence, statusText } from './views.js';
import { isActiveClaim } from './ux.js';

const MODE_SHORT = { ask: 'Ask first', auto_safe: 'Auto-Safe', 'auto-edits': 'Auto-edits', auto: 'Auto', plan: 'Plan first', 'read-only': 'Read-only', yolo: 'Timed YOLO' };
const EFFORT_SHORT = { '': 'Default effort', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', ultra: 'Ultra', max: 'Max' };
const SPEED_SHORT = { standard: 'Standard', fast: 'Fast', ultrafast: 'Ultrafast' };
const CONTEXT_SHORT = { default: 'Standard ctx', '1m': '1M context' };
const PROVIDER_KITCHEN_LABEL = {
  claude: 'Claude Code CLI', codex: 'Codex CLI', antigravity: 'Antigravity CLI (agy)',
  omp: 'Oh My Pi (omp) · ACP', acp: 'ACP Agent (stdio)', 'openai-compat': 'OpenAI-compatible API',
};
const CLIENT_TAB_RULES = [
  ['claude desktop', 'claude-desktop'], ['claude'], ['codex'], [/antigravity|\bagy\b/, 'antigravity'],
  ['gemini', 'gemini-cli'], ['cursor'], ['windsurf'], [/copilot[ -]cli/, 'copilot-cli'],
  [/vscode|vs code|copilot/, 'vscode'], ['opencode'], [/trae[ -]cn/, 'trae-cn'], [/\btrae\b|marscode/, 'trae'],
  [/\bqwen\b/, 'qwen'], [/\bkimi\b|moonshot/, 'kimi'], [/qoder|lingma/, 'qoder'], ['codebuddy'], ['comate'],
  [/\bgrok\b/, 'grok'], [/\bvibe\b|mistral/, 'vibe'], [/lm ?studio/, 'lmstudio'],
  [/^(?!.*roo).*cline/s, 'cline'], [/roo[ -]code|\broo\b/, 'roo-code'], [/kilo[ -]code|\bkilo\b/, 'kilo-code'],
  [/\bzed\b/, 'zed'], [/\bkiro\b/, 'kiro'], [/amazon ?q/, 'amazonq'], [/\bamp\b|sourcegraph/, 'amp'],
  ['goose'], [/droid|factory/, 'droid'], [/auggie|augment/, 'auggie'], ['continue'],
  [/junie|jetbrains/, 'junie'], [/\bwarp\b/, 'warp'], ['openhands'], ['hermes'],
];

const arr = (v) => (Array.isArray(v) ? v : []);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const fmtUsd = (v) => (Number(v || 0) >= 0.0001 ? `$${Number(v).toFixed(Number(v) < 0.01 ? 4 : 2)}` : '');
const fmtTokens = (n) => {
  const v = Number(n || 0);
  return !(v > 0) ? '' : v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}M` : v >= 1_000 ? `${(v / 1_000).toFixed(1)}k` : String(Math.round(v));
};
const fmtDuration = (startIso, endIso) => {
  const [s, e] = [Date.parse(startIso || ''), Date.parse(endIso || '')];
  if (Number.isNaN(s) || Number.isNaN(e) || e < s) return '';
  const sec = (e - s) / 1000;
  return sec < 60 ? `${sec.toFixed(1)}s` : `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
};

function attrsStr(attrs) {
  let out = '';
  for (const [k, v] of Object.entries(attrs)) {
    if (v === true) out += ` ${k}`;
    else if (v !== undefined && v !== null && v !== false) out += ` ${k}="${escHtml(String(v))}"`;
  }
  return out;
}

const renderSelect = (attrs, options, selected) =>
  `<select${attrsStr(attrs)}>${options.map(([v, label]) => `<option value="${escHtml(v)}"${v === selected ? ' selected' : ''}>${escHtml(label)}</option>`).join('')}</select>`;
const chefFieldSelect = (chefId, field, title, options, selected, extra = {}) =>
  renderSelect({ class: 'kitchen-select', 'data-kitchen-field': field, 'data-chef-id': chefId, 'aria-label': `${title} for @${chefId}`, title, ...extra }, options, selected);
const btn = (cls, attrs, inner) => `<button type="button"${attrsStr({ class: cls, ...attrs })}>${inner}</button>`;
const secBtn = (attrs, inner) => btn('btn-secondary btn-xs', attrs, inner);
const tagBtn = (attrs, label, active = false) => btn(`tag-pill clickable${active ? ' active' : ''}`, attrs, label);
const pill = (txt, extra = '') => `<span class="tag-pill${extra ? ` ${extra}` : ''}">${escHtml(txt)}</span>`;
const metaSpan = (txt, extraCls = '') => `<span class="mono-meta${extraCls ? ` ${extraCls}` : ''}">${escHtml(txt)}</span>`;
const kitchenSection = (title, body, meta = '') =>
  `<section class="kitchen-section"><h3 class="kitchen-sec-title">${escHtml(title)}${meta !== '' && meta != null ? ` ${metaSpan(meta)}` : ''}</h3>${body}</section>`;
const kitchenList = (items, emptyHtml, cls = 'kitchen-list') =>
  `<ul class="${cls}">${items.length ? items.join('') : `<li class="mono-meta">${emptyHtml}</li>`}</ul>`;
const listItem = (main, extra = '') => `<li class="kitchen-list-item"><div class="kitchen-item-main">${main}</div>${extra}</li>`;

/** Determine which managed chef the Inline Kitchen Bar targets (mentioned -> selected -> first enabled). */
export function resolveActiveChef(draftText, { selectedChefId = null, managedAgents = [] } = {}) {
  if (!managedAgents.length) return null;
  const byId = new Map(managedAgents.map((a) => [a.config.id, a]));
  const text = mentionText(draftText);
  const mentionRe = mentionPattern();
  let m;
  while ((m = mentionRe.exec(text)) !== null) {
    const name = m[1].toLowerCase();
    const qualified = m[2] && /[a-z]/i.test(m[2]);
    const hit = byId.get(qualified ? m[2].toLowerCase() : name);
    if (qualified && hit?.config.role !== name && hit?.config.id !== name) continue;
    if (hit) return hit;
  }
  return (selectedChefId && byId.get(selectedChefId)) || managedAgents.find((a) => a.config.enabled !== false) || managedAgents[0];
}

function buildChefModelList(c, s, providerInfo) {
  const p = arr(providerInfo?.providers).find((x) => x.id === c.provider) || null;
  const preset = c.provider === 'acp' && c.preset ? arr(providerInfo?.acpPresets || providerInfo?.presets).find((x) => x.id === c.preset) || null : null;
  const collected = [];
  for (const src of [s?.available_models, preset?.liveModels, p?.liveModels, c.fallbackModels, preset?.models, p?.models]) {
    for (const m of src || []) {
      const clean = String(typeof m === 'string' ? m : m?.id || '').trim();
      if (clean && !collected.includes(clean)) collected.push(clean);
    }
  }
  const modelChoices = collected.length ? ['', ...collected] : [];
  return { p, modelChoices, modelOpts: [...new Set([c.model || '', ...modelChoices])].map((m) => [m, m || 'Default model']) };
}

export function renderContextMeter(id, context) {
  if (!context) return '';
  const label = `${context.kind} ${context.label}`;
  const preHint = context.precompactedReady ? ' · background summary ready for instant compaction' : '';
  const title = `${context.previous ? 'Last turn' : 'Current turn'} · ${context.detail}${preHint}`;
  const meter = context.pct == null ? '' :
    `<progress class="usage-meter ${context.tone}" aria-hidden="true" max="100" value="${context.pct}"></progress>`;
  return btn(`kitchen-ctx-pill ${context.tone}`.trim(), {
    'data-context-agent': id, 'aria-haspopup': 'dialog', title,
    'aria-label': `Context window for @${id} · ${label}`,
  }, `<span>${escHtml(label)}</span>${meter}`);
}

/** Render the compact inline Kitchen Bar above the room composer (gates controls by native harness). */
export function renderKitchenBar({
  chef = null, managedAgents = [], providerInfo = null, liveRun = null, runnersEnabled = false,
  usage = null, uiMode = 'full', gitStatus = null, channelWorktree = null, worktrees = [], planMode = false, hasSession = false, context = contextReading(liveRun?.usage_live),
} = {}) {
  if (!runnersEnabled) return '';

  if (uiMode === 'simple') {
    if (!managedAgents.length || !chef) return '';
    const c = chef.config;
    const { p, modelChoices, modelOpts } = buildChefModelList(c, chef.state || {}, providerInfo);
    const hasPicker = modelChoices.length > 1;
    const modelDisp = c.model || p?.label || PROVIDER_KITCHEN_LABEL[c.provider] || c.provider;
    const picker = hasPicker
      ? chefFieldSelect(c.id, 'model', `Switch model for @${c.id}`, modelOpts, c.model || '', { class: 'kitchen-select kitchen-simple-model', 'aria-label': `Model for @${c.id}` })
      : '';
    return `<div class="kitchen-bar kitchen-bar-simple" data-active-chef="${escHtml(c.id)}">` +
      `<span class="kitchen-simple-text">Using: <strong>@${escHtml(c.id)}</strong>${!hasPicker && modelDisp ? ` (${escHtml(modelDisp)})` : ''}</span>` +
      `${picker}<span class="kitchen-simple-sep" aria-hidden="true">·</span>${btn('kitchen-simple-change', { 'data-open-agents': '1' }, 'Change')}</div>`;
  }

  if (!managedAgents.length) {
    const detected = arr(providerInfo?.providers).filter((p) => p.command && p.detected?.found);
    if (!detected.length) {
      return `<div class="kitchen-bar kitchen-bar-empty"><span class="kitchen-label">${iconSvg('sliders')} <strong>Runners</strong></span>` +
        `${metaSpan('Run Claude Code, Codex, Ollama, or API models right inside Agent Hub.')}${secBtn({ 'data-open-agents': '1' }, `${iconSvg('plus')} Add Runner`)}</div>`;
    }
    const chips = detected.slice(0, 3).map((p) =>
      btn('kitchen-detect-chip', { 'data-quick-add-provider': p.id, title: `Add ${p.label} to Agent Hub` }, `${iconSvg('plus')} <span>${escHtml(p.label)}</span>`),
    ).join('');
    return `<div class="kitchen-bar kitchen-bar-empty"><span class="kitchen-label">${iconSvg('sliders')} <strong>Detected CLIs</strong></span>` +
      `<div class="kitchen-detect-list">${chips}${btn('kitchen-detect-chip kitchen-detect-more', { 'data-open-agents': '1', title: 'Browse all detected CLIs and BYO model APIs' }, '+ More')}</div>` +
      btn('ghost-icon-btn kitchen-dismiss-btn', {
        'data-dismiss-kitchen-discovery': '1', 'aria-label': 'Dismiss detected tools banner',
        title: 'Dismiss banner (you can always add agents from the Agents button)',
      }, iconSvg('close')) + `</div>`;
  }

  if (!chef) return '';
  const [c, s] = [chef.config, chef.state || {}];
  const { p, modelChoices, modelOpts } = buildChefModelList(c, s, providerInfo);
  const chefSwitch = renderSelect(
    { id: 'kitchenChefSelect', class: 'kitchen-select kitchen-chef-select', 'data-kitchen-select': '1' },
    managedAgents.map((a) => [a.config.id, `@${a.config.id} · ${PROVIDER_KITCHEN_LABEL[a.config.provider] || a.config.provider}`]), c.id,
  );
  const modelControl = modelChoices.length
    ? chefFieldSelect(c.id, 'model', 'Model', modelOpts, c.model || '')
    : `<span class="kitchen-pill mono-meta" title="Model">${escHtml(c.model || 'Default model')}</span>`;
  const extraOpts = [
    ['effort', p?.efforts, EFFORT_SHORT, c.effort || '', 'Reasoning effort'],
    ['speed', p?.speeds, SPEED_SHORT, c.speed || 'standard', 'Speed'],
    ['context', p?.contexts, CONTEXT_SHORT, c.context || 'default', 'Context window'],
  ].map(([field, vals, labels, cur, title]) => arr(vals).length > 1 ? chefFieldSelect(c.id, field, title, vals.map((v) => [v, labels[v] || v]), cur) : '').join('');

  const modes = arr(p?.approvalModes);
  const modeControl = modes.length > 1
    ? chefFieldSelect(c.id, 'approvalMode', 'Approval mode',
        modes.map((v) => [v, v === 'yolo' && c.approvalMode !== 'yolo' ? 'Timed YOLO…' : MODE_SHORT[v] || v]),
        c.approvalMode, c.approvalMode === 'yolo' ? { class: 'kitchen-select kitchen-select-danger' } : {})
    : `<span class="kitchen-pill mono-meta">${escHtml(MODE_SHORT[c.approvalMode] || c.approvalMode || 'Read-only')}</span>`;

  const worktreeControl = gitStatus?.isGit
    ? renderSelect(
        { class: 'kitchen-select kitchen-wt-select', 'data-channel-worktree-select': '1', 'aria-label': 'Room git branch or worktree', title: 'Bind room to an isolated Git worktree' },
        [
          ['', `Branch: ${gitStatus.branch || 'main'}`],
          ...arr(worktrees).filter((w) => w && !w.is_main).map((w) => [String(w.id || w.slug || w.branch || ''), `Worktree: ${w.branch || w.id || w.slug || ''}`]),
          ['__new__', '+ New isolated worktree…'],
        ],
        channelWorktree?.worktree_id || '',
      )
    : '';

  const isBusy = Boolean(liveRun) || s.status === 'running' || s.status === 'awaiting_approval';
  const budgetTag = s.status === 'budget_paused' || s.budget_paused
    ? `<span class="tag-pill sev-medium budget-paused-pill" title="Runner auto-paused after reaching its dollar budget cap">Budget paused</span>`
    : '';
  const sessionTag = `<span class="kitchen-session-dot${hasSession ? '' : ' hidden'}" title="Saved session in this channel">session</span>`;
  const isPlan = Boolean(planMode || c.approvalMode === 'plan');
  const planToggle = btn(`kitchen-plan-pill${isPlan ? ' is-plan' : ''}`, {
    'data-toggle-plan-mode': c.id, 'aria-pressed': String(isPlan), title: 'Toggle Plan (read-only) vs Build mode (press Tab on empty composer)',
  }, isPlan ? 'Plan' : 'Build');
  const ctxPill = renderContextMeter(c.id, context);

  const usd = usage ? fmtUsd(usage.total_cost_usd ?? usage.totals?.spent_usd ?? 0) || '$0.00' : '';
  const toks = usage ? fmtTokens(Number(usage.total_input_tokens ?? usage.totals?.input_tokens ?? 0) + Number(usage.total_output_tokens ?? usage.totals?.output_tokens ?? 0)) || '0' : '';
  const spendBadge = usage
    ? btn('spend-summary-pill kitchen-spend-pill', { 'data-open-usage': '1', title: 'Workspace token spend & budget breakdown' }, `${iconSvg('dollar')}<span>${escHtml(`${usd} · ${toks} tok`)}</span>`)
    : '';

  let mcpBadge = '';
  if (s.mcp) {
    const [loads, failed, suppressed] = [arr(s.mcp.loads), arr(s.mcp.health?.failed).length, Number(s.mcp.suppressed_count || arr(s.mcp.off).length)];
    const warn = failed > 0 || (!c.inheritUserMcp && suppressed > 0);
    const title = failed > 0 ? `${failed} MCP server failed to connect`
      : !c.inheritUserMcp && suppressed > 0 ? `${loads.length} loaded · ${suppressed} user MCP server(s) off (click to inspect)`
        : `Loaded MCP servers: ${loads.join(', ') || 'Hub MCP only'}`;
    mcpBadge = btn(`kitchen-mcp-pill${warn ? ' is-warn' : ''}`, { 'data-inspect-agent': c.id, title },
      `<span>MCP: ${loads.length}</span>${warn ? '<span class="mcp-status-dot is-warn" aria-hidden="true"></span>' : ''}`);
  }

  return `<div class="kitchen-bar ${agentHueClass(c.id)}" data-active-chef="${escHtml(c.id)}">` +
    `<div class="kitchen-bar-controls"><label class="sr-only" for="kitchenChefSelect">Active runner</label>${chefSwitch}${modelControl}` +
    `${extraOpts ? `<details class="kitchen-options"><summary>Model options</summary><div>${extraOpts}</div></details>` : ''}` +
    `${planToggle}${modeControl}${worktreeControl}${mcpBadge}${budgetTag}${sessionTag}</div>` +
    `<div class="kitchen-bar-actions">${ctxPill}${spendBadge}` +
    `${isBusy ? btn('btn-danger btn-xs', { 'data-kitchen-stop': c.id, title: `Interrupt @${c.id}` }, `${iconSvg('stop')} Stop`) : ''}` +
    `${secBtn({ 'data-kitchen-reset': c.id, title: `Start a fresh session for @${c.id} in this channel` }, 'New')}` +
    `${secBtn({ 'data-inspect-agent': c.id, title: `Open Runner Inspector for @${c.id}` }, `${iconSvg('sliders')} Inspector`)}</div></div>`;
}

export function mapDetectedClientTab(name) {
  const s = String(name || '').toLowerCase();
  const hit = CLIENT_TAB_RULES.find(([pat]) => (typeof pat === 'string' ? s.includes(pat) : pat.test(s)));
  return hit ? hit[1] || hit[0] : 'cli';
}

const detectedShell = (headInner, pills) => `<div class="detected-clients-head">${headInner}</div><div class="detected-clients-pills">${pills}</div>`;
const detectedTitle = (label) => `<span class="detected-clients-title"><span class="status-dot status-dot-green" aria-hidden="true"></span><strong>${label}</strong></span>`;

/** Render the desktop client's latest local app scan (`GET /api/runner/detected-clients`). */
export function renderDetectedClients(scan) {
  if (!scan?.available) return '';
  const clients = arr(scan.clients);
  const when = scan.checked_at ? ` · scanned ${formatRelativeTime(scan.checked_at)}` : '';
  if (!clients.length) return metaSpan(`Desktop scan found no supported AI clients yet${when}.`);
  const pills = clients.map((name) => btn('kitchen-detect-chip', { 'data-detected-tab': mapDetectedClientTab(name), title: `Show setup snippet for ${name}` }, escHtml(name))).join('');
  return detectedShell(`${detectedTitle('Detected on this PC')}${metaSpan(when.replace(/^ · /, ''))}`, pills);
}

/** Render detected local AI apps from `GET /api/setup/clients` with live green `Connected` dots and bulk connect CTA. */
export function renderSetupDetectedBar(setupData, { applyingAll = false } = {}) {
  const detected = arr(setupData?.clients).filter((c) => c && (c.detected || c.configured));
  if (!detected.length) return '';
  const unconnected = detected.filter((c) => c.detected && !c.configured);
  const configuredCount = detected.filter((c) => c.configured).length;
  const summary = configuredCount ? `${detected.length} found · ${configuredCount} connected` : `${detected.length} found on this computer`;
  const pills = detected.map((c) => {
    const [id, label, isConn] = [String(c.id || ''), String(c.label || c.id || ''), Boolean(c.configured)];
    return btn(`kitchen-detect-chip${isConn ? ' is-configured' : ''}`, {
      'data-detected-tab': id, title: isConn ? `${label} · Connected` : `Select ${label} to connect`,
    }, `${isConn ? '<span class="status-dot status-dot-green" aria-hidden="true"></span>' : ''}<span>${escHtml(label)}</span>${isConn ? '<span class="detect-connected-tag">Connected</span>' : ''}`);
  }).join('');
  const bulkBtn = setupData.local_setup_available && unconnected.length >= 2
    ? btn('btn-primary btn-xs', { 'data-connect-all-detected': '1', disabled: applyingAll }, `${iconSvg('plug')}<span>${applyingAll ? 'Connecting…' : `Connect All Detected (${unconnected.length})`}</span>`)
    : '';
  return detectedShell(`<div class="detected-clients-meta">${detectedTitle('Detected on this computer')}${metaSpan(summary)}</div>${bulkBtn}`, pills);
}

let diffCommentHandler = null;
let diffEventsBound = false;

/** Parse a unified diff patch into structured lines with file path and line numbers. */
export function parseDiffLines(patch, fallbackFile = 'diff', maxLines = 160) {
  let [currentFile, oldLine, newLine, inHunk] = [String(fallbackFile || 'diff'), 0, 0, false];
  const out = [];
  for (const line of String(patch || '').split('\n').slice(0, maxLines)) {
    const push = (cls, ln = null) => out.push({ cls, text: line, file: currentFile, line: ln, commentable: Boolean(ln && ln > 0) });
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git\s+(?:"?a\/(.+?)"?)\s+(?:"?b\/(.+?)"?)$/.exec(line);
      if (m) currentFile = m[2] || m[1] || currentFile;
      inHunk = false;
      push('meta');
    } else if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      const clean = String(line.slice(4).split('\t')[0] || '').trim().replace(/^"(.*)"$/, '$1');
      if (clean && clean !== '/dev/null') currentFile = clean.replace(/^[ab]\//, '');
      push('meta');
    } else if (line.startsWith('@@')) {
      const m = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line);
      if (m) [oldLine, newLine, inHunk] = [Number(m[1]) || 1, Number(m[2]) || 1, true];
      push('hunk');
    } else if (line.startsWith('+')) push('add', inHunk ? newLine++ : null);
    else if (line.startsWith('-')) push('del', inHunk ? oldLine++ : null);
    else if (line.startsWith('\\ No newline')) push('meta');
    else {
      const ln = inHunk ? newLine++ : null;
      if (inHunk) oldLine += 1;
      push('ctx', ln);
    }
  }
  return out;
}

const readDiffData = (el) => ({ file: String(el.dataset.diffFile || 'diff'), line: Number(el.dataset.diffLine || 0), lineText: String(el.dataset.diffText || '') });

function openDiffCommentPopover(lineEl) {
  const box = lineEl.closest('.kitchen-diff-box');
  if (!box || typeof document === 'undefined') return;
  if (lineEl.nextElementSibling?.matches('[data-diff-popover]')) return lineEl.nextElementSibling.remove();
  box.querySelectorAll('[data-diff-popover]').forEach((el) => el.remove());

  const { file, line, lineText } = readDiffData(lineEl);
  if (!(line > 0)) return;
  const fEsc = escHtml(file);
  lineEl.insertAdjacentHTML(
    'afterend',
    `<form class="diff-comment-popover" data-diff-popover="1" data-diff-file="${fEsc}" data-diff-line="${line}" data-diff-text="${escHtml(lineText)}">` +
      `<div class="diff-comment-popover-head"><code class="diff-comment-ref">${fEsc}:L${line}</code>` +
      btn('ghost-icon-btn diff-comment-cancel', { 'data-diff-popover-cancel': '1', 'aria-label': 'Cancel diff comment' }, '×') + `</div>` +
      `<div class="diff-comment-popover-row"><input type="text" name="comment" class="field-input compact diff-comment-input flex-1" maxlength="400" ` +
      `autocomplete="off" placeholder="Review comment (optional — Enter to attach chip)…" aria-label="Review comment for ${fEsc} line ${line}" />` +
      `<button type="submit" class="btn-primary btn-xs">Attach chip</button></div></form>`,
  );
  lineEl.nextElementSibling?.querySelector('input[name="comment"]')?.focus();
}

function ensureDiffCommentDelegation() {
  if (diffEventsBound || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  diffEventsBound = true;
  const lineInBox = (el) => {
    const l = el?.closest?.('.diff-line.is-commentable');
    return l?.closest('.kitchen-diff-box') ? l : null;
  };
  const activate = (lineEl, instant) => {
    if (typeof diffCommentHandler !== 'function') return;
    const data = readDiffData(lineEl);
    if (!(data.line > 0)) return;
    if (!instant) return openDiffCommentPopover(lineEl);
    lineEl.classList.add('is-commented');
    diffCommentHandler({ ...data, comment: '' });
  };
  const handlers = [
    ['click', (e) => {
      const cancelBtn = e.target?.closest?.('[data-diff-popover-cancel]');
      if (cancelBtn) return cancelBtn.closest('[data-diff-popover]')?.remove();
      const lineEl = lineInBox(e.target);
      if (lineEl) activate(lineEl, Boolean(e.shiftKey));
    }],
    ['keydown', (e) => {
      if (e.key === 'Escape') {
        const pop = e.target?.closest?.('[data-diff-popover]');
        if (!pop) return;
        e.preventDefault();
        const prev = pop.previousElementSibling;
        pop.remove();
        return prev?.focus?.();
      }
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const lineEl = lineInBox(e.target);
      if (lineEl && lineEl === e.target) {
        e.preventDefault();
        activate(lineEl, Boolean(e.shiftKey));
      }
    }],
    ['submit', (e) => {
      const form = e.target?.closest?.('[data-diff-popover]');
      if (!form) return;
      e.preventDefault();
      const data = readDiffData(form);
      const comment = String(form.querySelector('input[name="comment"]')?.value || '').trim();
      const prev = form.previousElementSibling;
      form.remove();
      prev?.classList?.add('is-commented');
      if (typeof diffCommentHandler === 'function' && data.line > 0) diffCommentHandler({ ...data, comment });
    }],
  ];
  for (const [ev, fn] of handlers) document.addEventListener(ev, fn);
}

/** Register a callback invoked when a user comments on or clicks a diff line. */
export function setDiffCommentHandler(fn) {
  diffCommentHandler = typeof fn === 'function' ? fn : null;
  if (diffCommentHandler) ensureDiffCommentDelegation();
}

/** Render a compact, CSP-safe unified diff preview for a managed agent run (with line review chips & safe Revert). */
export function renderRunDiff(diff, { runId = '' } = {}) {
  if (!diff || (!diff.patch && !arr(diff.files).length)) return `<div class="kitchen-diff-box">${metaSpan('No file changes captured for this run.')}</div>`;
  const files = arr(diff.files);
  const filesHtml = files.slice(0, 20).map((f) =>
    btn('diff-file-pill', { 'data-open-file': f.path, 'data-copy-text': f.path, title: `Open ${f.path} in editor or copy path` },
      `<span>${escHtml(f.path)}</span>${metaSpan(f.untracked ? 'new' : `+${Number(f.added || 0)} -${Number(f.deleted || 0)}`)}`),
  ).join('');
  const lines = (diff.patch ? parseDiffLines(diff.patch, files[0]?.path || 'diff', 160) : []).map((e) =>
    e.commentable && e.line
      ? `<div class="diff-line ${e.cls} is-commentable" data-diff-file="${escHtml(e.file)}" data-diff-line="${e.line}" ` +
        `data-diff-text="${escHtml(e.text)}" role="button" tabindex="0" title="Click to add review comment chip for ${escHtml(`${e.file}:L${e.line}`)} (Shift+click for instant chip)">` +
        `<span class="diff-lineno">${e.line}</span><span class="diff-code">${escHtml(e.text || ' ')}</span><span class="diff-comment-hint" aria-hidden="true">+</span></div>`
      : `<div class="diff-line ${e.cls}"><span class="diff-lineno"></span><span class="diff-code">${escHtml(e.text || ' ')}</span></div>`,
  ).join('');
  const revertControl = diff.reverted_at ? pill('Reverted')
    : runId && diff.patch && !diff.truncated
      ? btn('btn-danger btn-xs', { 'data-revert-run-diff': runId, title: 'Dry-run check and reverse-apply this patch with git apply --reverse' }, 'Revert')
      : '';
  const summary = `${plural(files.length, 'file')} · +${Number(diff.added || 0)} -${Number(diff.deleted || 0)}${diff.truncated ? ' (truncated)' : ''}`;
  return `<div class="kitchen-diff-box"><div class="kitchen-diff-head"><div class="kitchen-diff-head-row">` +
    `${metaSpan(summary, 'kitchen-diff-stats')}${revertControl}</div>${metaSpan('Click any line to attach review chip', 'diff-review-tip')}</div>` +
    `${filesHtml ? `<div class="kitchen-diff-files">${filesHtml}</div>` : ''}${lines ? `<div class="kitchen-diff-code" role="region" aria-label="Unified diff">${lines}</div>` : ''}</div>`;
}

/** Render a bounded, read-only terminal command output box (live or persisted) with strict CSP. */
export function renderRunOutput(output, { live = false } = {}) {
  const chunks = arr(output?.chunks);
  if (!chunks.length) return `<div class="kitchen-term-box">${metaSpan('No command output captured for this run.')}</div>`;
  const fullText = chunks.map((c) => String(c.text || '')).join('');
  let lastTool = '';
  const body = chunks.slice(-120).map((c) => {
    const tool = String(c.tool || '');
    const toolTag = tool && tool !== lastTool ? `<span class="term-tool-tag">${escHtml(tool)}</span>` : '';
    lastTool = tool;
    return `<div class="term-chunk ${c.stream === 'stderr' ? 'term-stream-stderr' : 'term-stream-stdout'}">${toolTag}<span class="term-text">${escHtml(String(c.text || ''))}</span></div>`;
  }).join('');
  const label = `${live ? 'Live terminal' : 'Command output'} · ${plural(chunks.length, 'chunk')}${output.truncated ? ' (truncated)' : ''}`;
  return `<div class="kitchen-term-box${live ? ' is-live' : ''}"><div class="kitchen-term-head">` +
    `<span class="mono-meta">${live ? '<span class="term-live-dot" aria-hidden="true"></span>' : ''}${escHtml(label)}</span>` +
    `${secBtn({ 'data-copy-text': fullText.slice(0, 16000) }, 'Copy')}</div><pre class="kitchen-term-code">${body}</pre></div>`;
}

function buildInspectorSpecs(agent, c, s, status, kitchenTitle, runs, usage) {
  if (!c) {
    const excl = arr(agent.metadata?.excluded_channels);
    return [
      ['Runner', kitchenTitle], agent.model && ['Model', agent.model], agent.role && ['Role', agent.role],
      agent.focus && ['Focus', agent.focus], agent.metadata?.removed_at && ['Hub access', 'Removed by owner'],
      excl.length && ['Removed from channels', excl.map((ch) => `#${ch}`).join(', ')],
      ['Last seen', `${formatRelativeTime(agent.last_seen)} (${formatTime(agent.last_seen)})`],
    ].filter(Boolean);
  }
  const totalCost = runs.reduce((acc, r) => acc + (Number(r.cost_usd) || 0), 0);
  const au = arr(usage?.by_agent).find((u) => u.agent_id === agent.id);
  const [runCount, tokTotal] = au ? [au.runs ?? au.turns ?? 0, Number(au.input_tokens || 0) + Number(au.output_tokens || 0)] : [0, 0];
  return [
    ['Runner', kitchenTitle], ['Model', c.model || 'Harness default'],
    c.effort && ['Effort', EFFORT_SHORT[c.effort] || c.effort],
    c.speed && c.speed !== 'standard' && ['Speed', SPEED_SHORT[c.speed] || c.speed],
    c.context && c.context !== 'default' && ['Context', CONTEXT_SHORT[c.context] || c.context],
    ['Freedom', MODE_SHORT[c.approvalMode] || c.approvalMode],
    ['Native session', s?.session_id ? `${s.session_id.slice(0, 24)}${s.session_id.length > 24 ? '…' : ''}` : 'Fresh on next turn'],
    ['Working folder', c.cwd || 'Hub workspace default', c.cwd || ''],
    s?.worktree?.exists
      ? ['Git worktree', `${s.worktree.branch || s.worktree.head}${s.worktree.dirty ? ` · ${s.worktree.files_changed} changed` : ' · clean'}`, s.worktree.path]
      : c.worktree && ['Git worktree', 'Enabled (created on next turn)'],
    arr(c.readOnlyDirs).length && ['Pinned read-only', c.readOnlyDirs.join(', ')],
    s?.mcp && ['MCP servers', arr(s.mcp.loads).length ? s.mcp.loads.join(', ') : 'Hub MCP only'],
    status === 'model_unavailable' && ['Last run', 'Couldn’t use this model. Choose another in Full setup and retry.'],
    c.maxBudgetUsd > 0 && ['Max budget', `$${Number(c.maxBudgetUsd).toFixed(2)} cap`],
    totalCost >= 0.0001 && ['Recent spend', `${fmtUsd(totalCost)} (${plural(runs.length, 'run')})`],
    au && (au.daily_budget_usd != null || au.today_usd != null) && ['Daily budget', `${fmtUsd(au.today_usd) || '$0.00'}${au.daily_budget_usd != null ? ` / $${Number(au.daily_budget_usd).toFixed(2)} cap` : ''} (${au.today_runs || 0} today)`],
    au && (tokTotal > 0 || runCount > 0) && [usage.days ? `${usage.days}d usage` : 'Workspace usage', `${plural(runCount, 'run')} · ${fmtUsd(au.spent_usd ?? au.cost_usd ?? 0) || '$0.00'}${tokTotal > 0 ? ` · ${fmtTokens(tokTotal)} tok` : ''}`],
  ].filter(Boolean);
}

function renderMcpSection(agent, c, s) {
  if (!c || !s?.mcp) return '';
  const loads = arr(s.mcp.loads);
  const offList = arr(s.mcp.off).length ? s.mcp.off : arr(s.mcp.suppressed_non_hub);
  const failedList = arr(s.mcp.health?.failed);
  const normSet = (list) => new Set(arr(list).map((x) => String(typeof x === 'string' ? x : x?.name || '').toLowerCase()).filter(Boolean));
  const [failedSet, missingSet] = [normSet(failedList), normSet(s.mcp.health?.missing)];
  const row = (dotCls, name, meta, liCls = '') =>
    `<li class="mcp-health-item${liCls}"><span class="mcp-status-dot ${dotCls}" aria-hidden="true"></span><span class="mcp-health-name">${escHtml(name)}</span>${metaSpan(meta)}</li>`;
  const items = [
    ...loads.map((name) => {
      const k = String(name).toLowerCase();
      return failedSet.has(k) ? row('is-failed', name, 'Failed') : missingSet.has(k) ? row('is-warn', name, 'Missing') : row('is-ok', name, 'Connected');
    }),
    ...failedList.flatMap((f) => {
      const name = typeof f === 'string' ? f : f?.name || '';
      return !name || loads.some((l) => String(l).toLowerCase() === name.toLowerCase()) ? [] : [row('is-failed', name, `Failed${(typeof f === 'object' && f?.error ? ` · ${f.error}` : '').slice(0, 80)}`)];
    }),
    ...offList.map((name) => row('is-off', name, 'Off', ' is-off')),
  ];
  const notesHtml = arr(s.mcp.notes).length ? `<p class="mono-meta mcp-health-note">${escHtml(s.mcp.notes[0])}</p>` : '';
  const enableBtn = !c.inheritUserMcp && (offList.length > 0 || Number(s.mcp.suppressed_count || 0) > 0)
    ? `<div class="mcp-health-actions">${secBtn({ 'data-enable-user-mcp': agent.id }, `Enable Inherit User MCP (${offList.length || s.mcp.suppressed_count})`)}</div>`
    : '';
  return kitchenSection('MCP Servers', `${kitchenList(items, 'Hub MCP only', 'mcp-health-list')}${notesHtml}${enableBtn}`, `${loads.length} active${offList.length ? ` · ${offList.length} off` : ''}`);
}

/** Render the Agent Kitchen Inspector drawer inside #rightPanel (#kitchenMode). */
export function renderKitchenInspector({
  agent, managed = null, providerInfo = null, claims = [], runs = [], liveRun = null, memory = [], recentMessages = [],
  defaultHuman = 'human', currentChannel = null, selectedDiffRunId = null, selectedDiff = null,
  selectedOutputRunId = null, selectedOutput = null, usage = null, rules = [],
} = {}) {
  if (!agent) return `<div class="empty-state compact"><p>Select an agent to inspect its runner and session.</p></div>`;

  const [c, s, idEsc] = [managed?.config || null, managed?.state || null, escHtml(agent.id)];
  const rawStatus = liveRun?.status || presence(agent, managed);
  const status = rawStatus === 'running' ? 'working' : rawStatus === 'waiting' ? 'listening' : rawStatus;
  const providerMeta = c ? arr(providerInfo?.providers).find((p) => p.id === c.provider) : null;
  const kitchenTitle = c ? PROVIDER_KITCHEN_LABEL[c.provider] || providerMeta?.label || c.provider : agent.client ? `Native app · ${agent.client}` : 'External MCP participant';

  const specsHtml = buildInspectorSpecs(agent, c, s, status, kitchenTitle, runs, usage).map(([k, v, copyVal]) =>
    `<div class="kitchen-spec-row"><span class="kitchen-spec-key">${escHtml(k)}</span>` +
    (copyVal ? btn('kitchen-copy-val', { 'data-copy-text': copyVal, title: 'Click to copy' }, `${iconSvg('folder')}<span>${escHtml(v)}</span>`) : `<span class="kitchen-spec-val">${escHtml(v)}</span>`) +
    `</div>`,
  ).join('');
  const termsHtml = s?.terms?.block ? `<div class="kitchen-alert kitchen-alert-danger">${escHtml(s.terms.block)}</div>`
    : arr(s?.terms?.warnings).length ? `<div class="kitchen-alert">${escHtml(s.terms.warnings[0])}</div>` : '';

  const isExt = !c && agent.id !== defaultHuman && agent.id !== 'system';
  const isRemoved = Boolean(agent.metadata?.removed_at);
  const excludedChs = arr(agent.metadata?.excluded_channels);
  const activeCh = currentChannel && currentChannel !== 'all' ? currentChannel : null;

  const actionBtns = [
    agent.id !== defaultHuman && !isRemoved && btn('btn-primary btn-xs', { 'data-insert-mention': agent.id }, '@ Mention'),
    c && (liveRun || s?.status === 'running' || s?.status === 'awaiting_approval') && btn('btn-danger btn-xs', { 'data-kitchen-stop': agent.id }, `${iconSvg('stop')} Stop`),
    c && secBtn({ 'data-kitchen-reset': agent.id }, 'New session'),
    c && secBtn({ 'data-config-agent': agent.id }, `${iconSvg('edit')} Full setup`),
    isExt && !isRemoved && activeCh && (excludedChs.includes(activeCh)
      ? secBtn({ 'data-restore-agent-channel': agent.id, 'data-channel': activeCh }, `Restore in #${escHtml(activeCh)}`)
      : secBtn({ 'data-remove-agent-channel': agent.id, 'data-channel': activeCh, title: `Remove @${agent.id} from #${activeCh} only (keeps other channels working)` }, `Remove from #${escHtml(activeCh)}`)),
    isExt && (isRemoved
      ? btn('btn-primary btn-xs', { 'data-restore-agent': agent.id }, 'Restore to Hub')
      : btn('btn-danger btn-xs', { 'data-remove-agent': agent.id, title: `Remove @${agent.id} from this Hub and revoke its scoped tokens` }, 'Remove from Hub')),
  ].filter(Boolean).join('');

  const excludedRestoreBar = isExt && !isRemoved && excludedChs.length
    ? `<div class="kitchen-excluded-bar">${metaSpan('Channel blocks:')}${excludedChs.map((ch) =>
        secBtn({ 'data-restore-agent-channel': agent.id, 'data-channel': ch, title: `Restore @${agent.id} in #${ch}` }, `Restore #${escHtml(ch)}`),
      ).join('')}</div>`
    : '';

  const activeClaims = claims.filter((cl) => cl.owner === agent.id && isActiveClaim(cl));
  const claimItems = activeClaims.map((cl) =>
    listItem(`<strong>${escHtml(cl.target)}</strong>${metaSpan(`${cl.project || cl.contest || 'general'} · ${formatRelativeTime(cl.updated_at)}`)}`,
      `<div class="kitchen-item-btns">${secBtn({ 'data-board-claim-status': 'done', 'data-key': cl.scope_key }, 'Done')}</div>`),
  );

  const liveHtml = liveRun
    ? kitchenSection('In-flight turn',
        `<div class="kitchen-live-box"><div class="kitchen-live-head">${pill(liveRun.status)}${metaSpan(`#${liveRun.channel}`)}` +
        `<span class="run-elapsed mono-meta" data-started="${escHtml(liveRun.started_at)}"></span></div>` +
        (arr(liveRun.activity).length
          ? `<ul class="kitchen-tool-list">${liveRun.activity.slice(-6).map((a) => `<li class="run-act-${escHtml(a.status)}"><strong>${escHtml(a.name)}</strong> <span>${escHtml(a.summary || '')}</span></li>`).join('')}</ul>`
          : '<p class="mono-meta">Thinking…</p>') +
        (arr(liveRun.output_tail).length ? renderRunOutput({ chunks: liveRun.output_tail, truncated: liveRun.output_truncated }, { live: true }) : '') + `</div>`)
    : '';

  const msgs = c ? [] : recentMessages.slice(-8).reverse();
  const historySection = c
    ? kitchenSection('Recent native turns', kitchenList(runs.slice(0, 10).map((r) => {
        const toks = fmtTokens(Number(r.input_tokens || 0) + Number(r.output_tokens || 0));
        const meta = [r.channel ? `#${r.channel}` : '', fmtDuration(r.started_at, r.ended_at), fmtUsd(r.cost_usd), toks ? `${toks} tok` : '', formatRelativeTime(r.started_at || r.created_at)].filter(Boolean).join(' · ');
        const jump = r.reply_seq ? tagBtn({ 'data-jump-seq': Number(r.reply_seq) }, `#${Number(r.reply_seq)}`)
          : r.trigger_seq ? tagBtn({ 'data-jump-seq': Number(r.trigger_seq) }, `↳ #${Number(r.trigger_seq)}`) : '';
        return listItem(
          `<div class="kitchen-run-top">${pill(r.status, r.status === 'done' ? 'st-active' : r.status === 'error' ? 'st-blocked' : 'st-open')}${jump}` +
            `${r.status === 'error' ? tagBtn({ 'data-inspector-retry-run': r.id, title: 'Retry this failed turn' }, 'Retry') : ''}` +
            `${r.has_diff ? tagBtn({ 'data-view-run-diff': r.id }, selectedDiffRunId === r.id ? 'Hide diff' : 'Diff', selectedDiffRunId === r.id) : ''}` +
            `${r.has_output ? tagBtn({ 'data-view-run-output': r.id }, selectedOutputRunId === r.id ? 'Hide output' : 'Output', selectedOutputRunId === r.id) : ''}${metaSpan(meta)}</div>` +
            `${r.error ? `<div class="kitchen-run-err">${escHtml(r.error.slice(0, 200))}</div>` : ''}` +
            `${selectedDiffRunId === r.id && selectedDiff ? renderRunDiff(selectedDiff, { runId: r.id }) : ''}` +
            `${selectedOutputRunId === r.id && selectedOutput ? renderRunOutput(selectedOutput) : ''}`,
        );
      }), `No turns recorded yet. Mention @${idEsc} in any channel.`), runs.length)
    : kitchenSection('Recent room posts', kitchenList(msgs.map((m) =>
        listItem(`<div class="kitchen-run-top">${tagBtn({ 'data-jump-seq': Number(m.seq) }, `#${Number(m.seq)}`)}${metaSpan(`#${m.channel} · ${formatRelativeTime(m.created_at)}`)}</div>` +
          `<div class="kitchen-msg-preview">${escHtml((m.subject || m.body || '').slice(0, 120))}</div>`),
      ), 'No recent messages in current feed.'), msgs.length);

  const memorySection = c
    ? kitchenSection('Runner memory',
        `<form class="kitchen-mem-form" data-kitchen-mem-form="${idEsc}"><input type="text" class="field-input compact" name="note" maxlength="4000" ` +
        `placeholder="Add private note for @${idEsc}…" /><button type="submit" class="btn-secondary btn-xs">Save</button></form>` +
        kitchenList(memory.slice(0, 8).map((n) => `<li class="kitchen-list-item"><span class="kitchen-msg-preview">${n.scope === 'shared' ? `${pill('shared')} ` : ''}${escHtml(n.content)}</span></li>`), 'No notes yet.'),
        memory.length)
    : '';
  const rulesSection = c
    ? kitchenSection('Saved approval rules', kitchenList(rules.slice(0, 12).map((r) =>
        listItem(`<div class="kitchen-run-top">${pill(r.tool_name)}${metaSpan(r.agent_id === '*' ? 'all runners' : `@${r.agent_id}`)}</div>` +
          `<code class="kitchen-msg-preview">${escHtml(r.pattern)}</code>${r.cwd_prefix ? metaSpan(`in ${r.cwd_prefix}`) : ''}`,
          secBtn({ 'data-delete-rule': r.id }, 'Revoke')),
      ), 'No saved hub rules yet. Use Save rule on an approval card to auto-allow safe recurring commands.'), rules.length)
    : '';

  return `<div class="kitchen-inspector ${agentHueClass(agent.id)}" data-inspected-agent="${idEsc}">` +
    `<div class="kitchen-hero">${avatar(agent, c, status, defaultHuman)}<div class="kitchen-hero-meta">` +
    `<div class="kitchen-hero-name"><strong>${escHtml(agent.display_name || agent.id)}</strong>${metaSpan(`@${agent.id}`)}</div>` +
    `<div class="kitchen-hero-badges"><span class="presence-pill presence-${escHtml(status)}"><span class="p-dot" aria-hidden="true"></span>` +
    `<span>${escHtml(statusText(status))}</span></span>${agentBadges(agent, c, defaultHuman)}</div>` +
    `</div></div><div class="kitchen-inspector-actions">${actionBtns}</div>${excludedRestoreBar}${termsHtml}` +
    `${kitchenSection('Native harness', `<div class="kitchen-specs">${specsHtml}</div>`)}${renderMcpSection(agent, c, s)}${liveHtml}` +
    `${kitchenSection('Active scopes', kitchenList(claimItems, 'No active scope claims.'), activeClaims.length)}${rulesSection}${historySection}${memorySection}</div>`;
}
