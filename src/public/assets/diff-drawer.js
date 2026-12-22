// Slide-Out Git Diff, Inline Review Comments & Commit/Push/PR/CI Drawer (strict-CSP safe).
import { iconSvg } from './icons.js';
import { escHtml } from './markdown.js';
import { parseDiffLines } from './kitchen.js';

export const DIFF_SCOPES = [
  { id: 'unstaged', label: 'Unstaged' }, { id: 'staged', label: 'Staged' }, { id: 'all', label: 'All' },
  { id: 'branch', label: 'Branch' }, { id: 'checkpoint', label: 'Checkpoint' }, { id: 'github', label: 'Issues & PRs' },
];

const STATUS_BADGE = {
  M: { cls: 'diff-st-m', label: 'M', title: 'Modified' }, A: { cls: 'diff-st-a', label: 'A', title: 'Added' },
  D: { cls: 'diff-st-d', label: 'D', title: 'Deleted' }, R: { cls: 'diff-st-r', label: 'R', title: 'Renamed' },
  '??': { cls: 'diff-st-u', label: '??', title: 'Untracked' }, U: { cls: 'diff-st-u', label: 'U', title: 'Unmerged' },
};
const REVIEW_BADGES = {
  APPROVED: ['gh-pr-approved', 'Approved'],
  CHANGES_REQUESTED: ['gh-pr-changes', 'Changes requested'],
  REVIEW_REQUIRED: ['gh-pr-review', 'Review required'],
};

const btn = (cls, label, attrs = '') => `<button type="button" class="${cls}"${attrs ? ` ${attrs}` : ''}>${label}</button>`;
const emptyNote = (msg) => `<div class="diff-empty-note mono-meta">${msg}</div>`;
const statusInfo = (raw) => {
  const s = String(raw || 'M').trim().toUpperCase();
  return s === '??' || s === '?' ? STATUS_BADGE['??'] : STATUS_BADGE[s[0]] || STATUS_BADGE.M;
};

/** Pair unified diff lines into side-by-side split rows for Split Diff mode. */
export function buildSplitDiffRows(parsedLines = []) {
  const rows = [];
  for (let i = 0; i < parsedLines.length; ) {
    const cur = parsedLines[i];
    if (cur.cls === 'meta' || cur.cls === 'hunk') { rows.push({ kind: cur.cls, text: cur.text, file: cur.file }); i++; }
    else if (cur.cls === 'ctx') { rows.push({ kind: 'pair', left: cur, right: cur }); i++; }
    else {
      const dels = [];
      const adds = [];
      while (i < parsedLines.length && parsedLines[i].cls === 'del') dels.push(parsedLines[i++]);
      while (i < parsedLines.length && parsedLines[i].cls === 'add') adds.push(parsedLines[i++]);
      for (let k = 0, count = Math.max(dels.length, adds.length); k < count; k++) rows.push({ kind: 'pair', left: dels[k] || null, right: adds[k] || null });
    }
  }
  return rows;
}

function renderDiffLineCell(entry, commentedSet, side = '') {
  const baseCls = side ? 'diff-split-cell diff-line' : 'diff-line';
  const sideAttr = side ? ` data-side="${side}"` : '';
  if (!entry) return `<div class="diff-split-cell diff-split-empty"${sideAttr}><span class="diff-lineno"></span><span class="diff-code"> </span></div>`;
  if (entry.commentable && entry.line) {
    const ref = `${entry.file}:L${entry.line}`;
    const attrs = `class="${baseCls} ${entry.cls} is-commentable${commentedSet.has(ref) ? ' is-commented' : ''}"` +
      `${sideAttr} data-diff-file="${escHtml(entry.file)}" data-diff-line="${entry.line}" ` +
      `data-diff-text="${escHtml(entry.text)}" role="button" tabindex="0" title="Comment on ${escHtml(ref)}"`;
    return `<div ${attrs}><span class="diff-lineno">${entry.line}</span>` +
      `<span class="diff-code">${escHtml(entry.text || ' ')}</span><span class="diff-comment-hint" aria-hidden="true">+</span></div>`;
  }
  return `<div class="${baseCls} ${entry.cls}"${sideAttr}><span class="diff-lineno"></span><span class="diff-code">${escHtml(entry.text || ' ')}</span></div>`;
}

function renderDiffRows(parsed, commentedSet, split) {
  if (!parsed.length) return emptyNote('No changes to show.');
  if (!split) return parsed.map((entry) => renderDiffLineCell(entry, commentedSet)).join('');
  return buildSplitDiffRows(parsed).map((r) =>
    r.kind === 'meta' || r.kind === 'hunk'
      ? `<div class="diff-split-banner diff-line ${r.kind}"><span class="diff-code">${escHtml(r.text || ' ')}</span></div>`
      : `<div class="diff-split-row">${renderDiffLineCell(r.left, commentedSet, 'old')}${renderDiffLineCell(r.right, commentedSet, 'new')}</div>`,
  ).join('');
}

function formatCiPill(pr) {
  if (!pr?.pr) return '';
  const info = pr.pr;
  const summary = pr.checks && !Array.isArray(pr.checks) && typeof pr.checks === 'object' ? pr.checks : null;
  const list = Array.isArray(pr.checks) ? pr.checks : Array.isArray(info.statusCheckRollup) ? info.statusCheckRollup : Array.isArray(info.checks) ? info.checks : [];
  let [stateCls, label] = ['ci-neutral', info.state ? String(info.state).toLowerCase() : 'PR'];
  const counts = summary && Number(summary.total || 0) > 0
    ? {
        total: Number(summary.total),
        failed: Number(summary.failed || 0),
        pending: Number(summary.pending || 0),
        passed: Number(summary.passed || 0) || Number(summary.total),
        state: summary.state || '',
      }
    : list.length
      ? {
          total: list.length,
          failed: list.filter((c) => /fail|error|cancel|timed_out/i.test(String(c.state || c.conclusion || c.bucket || ''))).length,
          pending: list.filter((c) => /pending|queued|in_progress|running/i.test(String(c.state || c.status || c.bucket || ''))).length,
          passed: list.length,
          state: '',
        }
      : null;
  if (counts) {
    if (counts.failed > 0 || counts.state === 'fail') [stateCls, label] = ['ci-fail', `CI ${counts.failed} failed`];
    else if (counts.pending > 0 || counts.state === 'pending') [stateCls, label] = ['ci-pending', `CI ${counts.pending} running`];
    else [stateCls, label] = ['ci-pass', `CI ${counts.passed}/${counts.total} passed`];
  }
  const text = `${info.number ? `#${info.number}` : 'PR'} · ${label}`;
  const safeUrl = /^https?:\/\/[^\s]+$/i.test(String(info.url || '')) ? String(info.url) : '';
  return safeUrl
    ? `<a class="diff-ci-pill ${stateCls}" href="${escHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" title="${escHtml(info.title || 'Open Pull Request')}">${iconSvg('externalLink')}<span>${escHtml(text)}</span></a>`
    : `<span class="diff-ci-pill ${stateCls}">${escHtml(text)}</span>`;
}

function safeHttpUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  try { const p = new URL(s); return p.protocol === 'http:' || p.protocol === 'https:' ? p.href : ''; } catch { return ''; }
}

/** Render the multi-repo repository selector in the Diff Drawer header (omitted for 0-1 repos). */
export function renderRepoSwitcherHtml(repos = [], selectedRepo = '') {
  const list = Array.isArray(repos) ? repos.filter((r) => r && typeof r === 'object') : [];
  if (list.length <= 1) return '';
  const normalized = list.map((r) => ({
    value: String(r.relPath ?? r.id ?? r.name ?? '').trim(),
    name: String(r.name || r.relPath || r.id || 'repo').trim(),
    branch: String(r.branch || '').trim(),
    dirtyCount: Math.max(0, Number(r.dirtyCount ?? r.dirty_count ?? 0) || 0),
    isRoot: Boolean(r.isRoot),
  }));
  const wanted = String(selectedRepo ?? '').trim();
  const active = normalized.find((r) => r.value === wanted) || normalized.find((r) => r.isRoot) || normalized[0];
  const optionsHtml = normalized.map((r) => {
    const label = [r.name, r.branch ? `(${r.branch})` : '', r.dirtyCount > 0 ? `· ${r.dirtyCount} changed` : ''].filter(Boolean).join(' ');
    return `<option value="${escHtml(r.value)}"${r.value === active.value ? ' selected' : ''}>${escHtml(label)}</option>`;
  }).join('');
  const badge = active.dirtyCount > 0
    ? `<span class="tag-pill diff-repo-dirty-badge" title="${active.dirtyCount} uncommitted ${active.dirtyCount === 1 ? 'change' : 'changes'} in ${escHtml(active.name)}">${active.dirtyCount} changed</span>`
    : `<span class="tag-pill diff-repo-count-badge">${normalized.length} repos</span>`;
  return `<div class="diff-repo-switcher"><select id="diffRepoSelect" class="field-select field-select-xs" data-diff-repo-select="1" aria-label="Select repository">${optionsHtml}</select>${badge}</div>`;
}

/** Render clickable agent-hub.json script chips & Preview URL shortcuts (or offer to create the file). */
export function renderProjectScriptsBar(projectConfig = null) {
  if (!projectConfig?.found) {
    const initBtn = btn('btn-secondary btn-xs project-config-init-btn', `${iconSvg('plus')}<span>Create agent-hub.json</span>`, 'data-init-project-config="1"');
    return `<div class="project-scripts-bar is-empty" role="region" aria-label="Project scripts">` +
      `<span class="mono-meta">Save this project’s commands as buttons here.</span>${initBtn}</div>`;
  }
  const scripts = (Array.isArray(projectConfig.scripts) ? projectConfig.scripts : []).filter((s) => s && typeof s === 'object' && String(s.command || '').trim());
  if (!scripts.length) {
    const srcLabel = escHtml(String(projectConfig.source || 'agent-hub.json').trim() || 'agent-hub.json');
    return `<div class="project-scripts-bar is-empty" role="region" aria-label="Project scripts">` +
      `<span class="project-scripts-label">${srcLabel}</span><span class="mono-meta">No scripts yet</span></div>`;
  }
  const chipsHtml = scripts.slice(0, 12).map((s) => {
    const name = String(s.name || s.command || 'Script').trim();
    const cmd = String(s.command || '').trim();
    const previewUrl = safeHttpUrl(s.previewUrl);
    const previewBtn = previewUrl
      ? btn(
          'project-script-preview-btn',
          `${iconSvg('eye')}<span>Preview</span>`,
          `data-open-preview-url="${escHtml(previewUrl)}" title="Open ${escHtml(previewUrl)}" aria-label="Preview ${escHtml(name)}"`,
        )
      : '';
    const chipAttrs = `data-run-project-script="${escHtml(cmd)}" data-project-script-name="${escHtml(name)}"` +
      `${previewUrl ? ` data-project-script-preview="${escHtml(previewUrl)}"` : ''}` +
      `${s.autoOpenPreview && previewUrl ? ' data-project-script-auto-preview="1"' : ''} title="${escHtml(cmd)}"`;
    const chipBtn = btn('project-script-chip', `${iconSvg('play')}<span>${escHtml(name)}</span>`, chipAttrs);
    return `<span class="project-script-group${previewUrl ? ' has-preview' : ''}">${chipBtn}${previewBtn}</span>`;
  }).join('');
  return `<div class="project-scripts-bar" role="region" aria-label="Project scripts">` +
    `<span class="project-scripts-label">Scripts</span><div class="project-scripts-list">${chipsHtml}</div></div>`;
}

const normalizeAuthor = (a) => (typeof a === 'string' ? a.trim() : a && typeof a === 'object' ? String(a.login || a.name || a.id || '').trim() : '');
const normalizeLabels = (labels) => (Array.isArray(labels) ? labels.map((l) => (typeof l === 'string' ? l.trim() : String(l?.name || l?.label || '').trim())).filter(Boolean) : []);
const reviewDecisionBadge = (d) => {
  const raw = String(d || '').trim().toUpperCase();
  if (!raw) return '';
  const hit = REVIEW_BADGES[raw];
  return hit ? `<span class="tag-pill ${hit[0]}">${hit[1]}</span>` : `<span class="tag-pill">${escHtml(raw.toLowerCase().replace(/_/g, ' '))}</span>`;
};
const ghItemHead = (num, title, url, author) => `<div class="gh-item-head">
  <div class="gh-item-title-row">
    ${url ? `<a class="gh-item-num" href="${escHtml(url)}" target="_blank" rel="noopener noreferrer">#${num}</a>` : `<span class="gh-item-num">#${num}</span>`}
    <strong class="gh-item-title">${escHtml(title)}</strong>
  </div>
  ${author ? `<span class="mono-meta">by ${escHtml(author)}</span>` : ''}
</div>`;
const ghSection = (ariaLabel, heading, count, bodyHtml) => `<section class="diff-gh-section" aria-label="${ariaLabel}">
  <div class="diff-gh-section-head"><h3>${heading}</h3><span class="mono-meta">${count}</span></div>
  <div class="diff-gh-list">${bodyHtml}</div>
</section>`;
const ghAgentSelect = (label, dataAttr, ariaLabel, list, selected) =>
  `<label class="diff-gh-agent-field"><span class="mono-meta">${label}</span>` +
  `<select class="field-select compact" ${dataAttr}="1" aria-label="${ariaLabel}">` +
  `${list.map((id) => `<option value="${escHtml(id)}"${id === selected ? ' selected' : ''}>@${escHtml(id)}</option>`).join('')}</select></label>`;

/** Render the native GitHub Issues & PRs tab body inside the Diff Drawer (strict CSP). */
export function renderGitHubIssuesAndPrs({
  issuesData = null, prsData = null, agents = [], selectedAgent = '', compareAgent = '', loading = false, busyAction = '', error = '',
} = {}) {
  if (loading && !issuesData && !prsData) return emptyNote('Loading GitHub issues and pull requests…');
  if (issuesData?.available === false || prsData?.available === false) {
    return '<div class="empty-state compact diff-gh-unavailable"><h3>GitHub is not connected</h3><p>This needs a GitHub repository and the GitHub CLI, signed in with <code>gh auth login</code>.</p></div>';
  }
  const agentList = [...new Set((Array.isArray(agents) ? agents : []).map((a) => String(a || '').trim()).filter(Boolean))];
  const primaryAgent = agentList.includes(selectedAgent) ? selectedAgent : agentList[0];
  const others = agentList.filter((id) => id !== primaryAgent);
  const secondAgent = others.includes(compareAgent) ? compareAgent : others[0];
  const issues = Array.isArray(issuesData) ? issuesData : Array.isArray(issuesData?.issues) ? issuesData.issues : [];
  const prs = Array.isArray(prsData) ? prsData : Array.isArray(prsData?.prs) ? prsData.prs : [];
  const dis = busyAction || loading ? ' disabled' : '';

  const agentBarHtml = !primaryAgent
    ? '<p class="review-note">Add an AI to the room to assign work. You can still copy PR feedback.</p>'
    : `<div class="diff-gh-agent-bar">
        ${ghAgentSelect('Agent', 'data-gh-agent-select', 'Target agent for issue worktree and PR feedback', agentList, primaryAgent)}
        ${secondAgent && issues.length ? ghAgentSelect('Compare with', 'data-gh-compare-agent-select', 'Second agent for blind compare', others, secondAgent) : ''}
      </div>`;

  const issuesHtml = issues.length
    ? issues.map((issue) => {
        const num = Number(issue?.number || 0);
        const labels = normalizeLabels(issue?.labels);
        return `<article class="gh-item-card" data-gh-issue="${num}">
          ${ghItemHead(num, String(issue?.title || `Issue #${num}`), safeHttpUrl(issue?.url), normalizeAuthor(issue?.author))}
          ${labels.length ? `<div class="gh-label-row">${labels.slice(0, 6).map((l) => `<span class="tag-pill gh-label-pill">${escHtml(l)}</span>`).join('')}</div>` : ''}
          <div class="gh-item-actions">
            ${primaryAgent ? btn('btn-primary btn-xs', `${iconSvg('gitBranch')}<span>${busyAction === `issue-${num}` ? 'Starting…' : 'Fix in Worktree'}</span>`, `data-gh-fix-issue="${num}"${dis}`) : ''}
            ${secondAgent ? btn('btn-secondary btn-xs', `${iconSvg('eyeOff')}<span>${busyAction === `issue-blind-${num}` ? 'Launching…' : 'Blind Compare'}</span>`, `data-gh-blind-issue="${num}"${dis}`) : ''}
          </div>
        </article>`;
      }).join('')
    : emptyNote('No open issues found.');

  const prsHtml = prs.length
    ? prs.map((pr) => {
        const num = Number(pr?.number || 0);
        const headRef = String(pr?.headRefName || '').trim();
        const baseRef = String(pr?.baseRefName || '').trim();
        const failed = Math.max(0, Number(pr?.failedChecksCount || 0));
        const branchText = headRef ? (baseRef ? `${headRef} -> ${baseRef}` : headRef) : '';
        return `<article class="gh-item-card" data-gh-pr="${num}">
          ${ghItemHead(num, String(pr?.title || `PR #${num}`), safeHttpUrl(pr?.url), normalizeAuthor(pr?.author))}
          <div class="gh-pr-meta-row">
            ${branchText ? `<span class="gh-branch-pill">${iconSvg('gitBranch')}<code>${escHtml(branchText)}</code></span>` : ''}
            ${pr?.isDraft ? '<span class="tag-pill gh-pr-draft">Draft</span>' : ''}${reviewDecisionBadge(pr?.reviewDecision)}
            ${failed > 0 ? `<span class="tag-pill gh-ci-fail-badge">${failed} failing ${failed === 1 ? 'check' : 'checks'}</span>` : ''}
          </div>
          <div class="gh-item-actions">${btn(
            'btn-secondary btn-xs gh-send-feedback-btn',
            `${iconSvg('eye')}<span>${busyAction === `pr-feedback-${num}` ? 'Loading…' : 'Review feedback'}</span>`,
            `data-gh-send-pr-feedback="${num}"${dis}`,
          )}</div>
        </article>`;
      }).join('')
    : emptyNote('No open pull requests found.');

  return `<div class="diff-gh-pane" role="region" aria-label="GitHub Issues and Pull Requests">
    ${error ? `<div class="form-error" role="alert">${escHtml(error)}</div>` : ''}
    ${agentBarHtml}
    ${ghSection('Open GitHub Issues', 'Open Issues', issues.length, issuesHtml)}
    ${ghSection('Open GitHub Pull Requests', 'Open Pull Requests', prs.length, prsHtml)}
  </div>`;
}

/** The files a tab lists. Branch and Checkpoint list what is in the diff itself. */
export const filesInScope = (scope, statusFiles, diffFiles = []) =>
  scope === 'unstaged' ? statusFiles.filter((f) => f.unstaged || f.untracked) : scope === 'staged' ? statusFiles.filter((f) => f.staged) : scope === 'all' ? statusFiles : diffFiles;

/** Render the complete Slide-Out Git Diff, Inline Review & Commit/Push/PR/CI Drawer body. */
export function renderDiffDrawer({
  status = null, diffData = null, branches = null, checkpoints = [], prStatus = null, repos = [], selectedRepo = '',
  projectConfig = null, scope = 'unstaged', viewMode = 'unified', selectedFile = '', fileFilter = '', selectedCheckpoint = '', turnEnd = '',
  commitMessage = '', prFormOpen = false, prDraft = {}, loading = false, busyAction = '', error = '', diffChips = [],
  githubIssues = null, githubPrs = null, githubLoading = false, githubError = '', githubAgents = [], githubSelectedAgent = '', githubCompareAgent = '',
} = {}) {
  const isGithubTab = scope === 'github';
  const repoSwitcherHtml = renderRepoSwitcherHtml(repos, selectedRepo);
  if (status && status.isGit === false && !isGithubTab) {
    const projectScriptsHtml = projectConfig?.found ? renderProjectScriptsBar(projectConfig) : '';
    const topBar = repoSwitcherHtml || projectScriptsHtml
      ? `<div class="diff-drawer-top">${repoSwitcherHtml ? `<div class="diff-branch-row">${repoSwitcherHtml}</div>` : ''}${projectScriptsHtml}</div>` : '';
    return `${topBar}<div class="empty-state compact"><h3>Not a Git repository</h3><p>Choose a Git project folder in Session Settings to see changes, comment on them and commit.</p></div>`;
  }

  const branchName = status?.branch || diffData?.branch || 'HEAD';
  const syncMeta = [Number(status?.ahead || 0) ? `↑${Number(status.ahead)}` : '', Number(status?.behind || 0) ? `↓${Number(status.behind)}` : ''].filter(Boolean).join(' ');
  const statusFiles = Array.isArray(status?.files) ? status.files : [];
  const diffFiles = Array.isArray(diffData?.files) ? diffData.files : [];
  const mergedFiles = filesInScope(scope, statusFiles, diffFiles);
  const q = String(fileFilter || '').trim().toLowerCase();
  const visibleFiles = q ? mergedFiles.filter((f) => String(f.path || '').toLowerCase().includes(q)) : mergedFiles;
  const activeFilePath = selectedFile && visibleFiles.some((f) => f.path === selectedFile) ? selectedFile : visibleFiles[0]?.path || '';

  const branchList = Array.isArray(branches?.local) && branches.local.length ? branches.local : Array.isArray(branches?.branches) ? branches.branches : Array.isArray(branches) ? branches : [];
  const branchSelectHtml = branchList.length
    ? `<select class="field-select compact diff-branch-select" data-diff-branch-select="1" aria-label="Switch git branch">${branchList.slice(0, 40).map((b) => {
        const name = typeof b === 'string' ? b : b.name || b.branch || '';
        return name ? `<option value="${escHtml(name)}"${name === branchName ? ' selected' : ''}>${escHtml(name)}</option>` : '';
      }).join('')}</select>`
    : `<span class="diff-branch-chip">${iconSvg('gitBranch')}<code>${escHtml(branchName)}</code></span>`;

  const scopeTabsHtml = DIFF_SCOPES.map((s) => btn(`diff-scope-tab${scope === s.id ? ' active' : ''}`, escHtml(s.label), `data-diff-scope="${escHtml(s.id)}" aria-pressed="${scope === s.id ? 'true' : 'false'}"`)).join('');
  const checkpointLabel = (cp, label) => [label, cp?.createdAt ? new Date(cp.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''].filter(Boolean).join(' · ');
  const turnCheckpoint = checkpoints.find((cp) => cp.ref === turnEnd);
  const turnOption = turnEnd ? `<option value="" selected>${escHtml(checkpointLabel(turnCheckpoint, turnCheckpoint?.label?.replace(/^After /, '') || 'This turn'))}</option>` : '';
  const checkpointPickerHtml = scope === 'checkpoint'
    ? `<div class="diff-checkpoint-row"><label class="sr-only" for="diffCheckpointSelect">Turn checkpoint</label><select id="diffCheckpointSelect" class="field-select compact flex-1" data-diff-checkpoint-select="1">${
        turnOption || checkpoints.length
          ? turnOption + checkpoints.map((cp) => {
              const ref = cp.ref || '';
              return `<option value="${escHtml(ref)}"${ref === selectedCheckpoint && !turnEnd ? ' selected' : ''}>${escHtml(checkpointLabel(cp, cp.label || cp.runId || ref.split('/').pop()))}</option>`;
            }).join('')
          : '<option value="">No checkpoints yet</option>'
      }</select></div>`
    : '';

  const shown = escHtml([scope, turnEnd || selectedCheckpoint].join(' '));
  const filesTreeHtml = visibleFiles.length
    ? visibleFiles.map((f) => {
        const st = statusInfo(f.untracked ? '??' : f.status);
        const add = Number(f.additions ?? f.added ?? 0);
        const del = Number(f.deletions ?? f.deleted ?? 0);
        const fp = escHtml(f.path);
        const showUnstage = scope === 'staged' || ((scope === 'unstaged' || scope === 'all') && f.staged && !f.unstaged);
        const stageBtn = showUnstage ? btn('diff-file-act', '−', `data-diff-unstage="${fp}" title="Unstage ${fp}"`)
          : scope === 'unstaged' || scope === 'all' ? btn('diff-file-act', '+', `data-diff-stage="${fp}" title="Stage ${fp}"`) : '';
        const discardBtn = scope === 'unstaged' || scope === 'all' ? btn('diff-file-act diff-file-act-danger', '×', `data-diff-discard="${fp}" data-untracked="${f.untracked ? '1' : '0'}" title="Discard changes in ${fp}"`) : '';
        const fileStat = add || del ? `+${add} -${del}` : f.binary ? 'bin' : '';
        const fileBtnLabel = `<span class="diff-st-badge ${st.cls}" title="${escHtml(st.title)}">${escHtml(st.label)}</span>` +
          `<span class="diff-file-name">${fp}</span><span class="diff-file-stat mono-meta">${fileStat}</span>`;
        return `<div class="diff-file-item${f.path === activeFilePath ? ' active' : ''}">` +
          `${btn('diff-file-btn', fileBtnLabel, `data-diff-select-file="${fp}" title="${fp}"`)}${stageBtn}${discardBtn}</div>`;
      }).join('')
    : emptyNote('No files match.');

  const activeFileObj = activeFilePath && diffFiles.length ? diffFiles.find((f) => f.path === activeFilePath) || null : null;
  const activePatch = activeFileObj?.rawDiff || diffData?.diff || diffData?.patch || '';
  const parsedLines = activePatch ? parseDiffLines(activePatch, activeFilePath || 'diff', 600) : [];
  const nothingToShow = !isGithubTab && !mergedFiles.length && !parsedLines.length;
  const projectScriptsHtml = projectConfig?.found ? renderProjectScriptsBar(projectConfig) : '';
  const commentedSet = new Set((diffChips || []).map((c) => `${c.file}:L${c.line}`));
  const isSplit = viewMode === 'split';
  const diffCodeHtml = loading && !parsedLines.length ? emptyNote('Loading diff…')
    : activeFileObj?.binary ? emptyNote('This is a binary file, so there is no diff to show.')
    : `<div class="${isSplit ? 'diff-split-table' : 'kitchen-diff-code diff-drawer-code'}" data-shown="${shown} ${escHtml(activeFilePath)}" role="region" aria-label="${isSplit ? 'Split' : 'Unified'} diff view">${renderDiffRows(parsedLines, commentedSet, isSplit)}</div>`;

  const hasOpenPr = prStatus?.pr && !['CLOSED', 'MERGED'].includes(prStatus.pr.state);
  const canCompose = status?.branch && !hasOpenPr && !prStatus?.ghMissing;
  const busyOrLoad = busyAction || loading ? ' disabled' : '';
  const prBtnHtml = canCompose && !prFormOpen ? btn('btn-secondary btn-xs', 'Create PR', `data-diff-toggle-pr="1"${busyOrLoad}`) : '';
  const prFormHtml = prFormOpen
    ? `<form class="diff-pr-form" data-diff-pr-form="1"${busyAction === 'pr' ? ' inert aria-busy="true"' : ''}>
        <div class="review-heading"><strong>New pull request</strong><code>${escHtml(selectedRepo ? `${selectedRepo} · ` : '')}${escHtml(branchName)}</code></div>
        <div class="diff-pr-actions">
          <input type="text" name="base" class="field-input compact flex-1" placeholder="Base branch (repository default)" aria-label="Base branch" value="${escHtml(prDraft.base || '')}" />
          ${btn('btn-secondary btn-xs', busyAction === 'pr-draft' ? 'Reading…' : prDraft.generated ? 'Refresh commits' : 'Use commit titles', `data-pr-commits title="Use local commit titles. Your edits are kept."${busyOrLoad}`)}
        </div>
        ${prDraft.generated ? `<p class="review-note">Local history from ${escHtml(prDraft.generated.source)} to ${escHtml(prDraft.generated.head.slice(0, 8))}. Review your edits before publishing.</p>` : ''}
        <input type="text" name="title" class="field-input compact" required maxlength="160" placeholder="Pull request title" aria-label="Pull request title" value="${escHtml(prDraft.title || '')}" />
        <textarea name="body" class="field-textarea" rows="3" aria-label="Pull request description" placeholder="What changed and how did you test it?">${escHtml(prDraft.body || '')}</textarea>
        ${prDraft.error || prStatus?.ghMissing || hasOpenPr
          ? `<p class="review-note is-error" role="alert">${escHtml(
              prDraft.error || (hasOpenPr ? 'This branch already has an open pull request.' : 'GitHub CLI unavailable. Install gh and refresh.'),
            )}</p>`
          : ''}
        <div class="diff-pr-actions">
          <label class="check-row"><input type="checkbox" name="draft"${prDraft.draft ? ' checked' : ''} /><span>Draft PR</span></label><span class="flex-1"></span>
          ${btn('btn-secondary btn-xs', 'Cancel', `data-diff-toggle-pr="0"${busyAction === 'pr' ? ' disabled' : ''}`)}
          <button type="submit" class="btn-primary btn-xs"${busyAction || loading || !canCompose ? ' disabled' : ''}>${busyAction === 'pr' ? 'Creating…' : 'Create on GitHub'}</button>
        </div>
      </form>`
    : '';

  const stagedCount = statusFiles.filter((f) => f.staged).length;
  const unstagedCount = statusFiles.filter((f) => f.unstaged || f.untracked).length;
  const modeToggleHtml = !isGithubTab
    ? `<div class="segmented-toggle diff-mode-toggle" role="group" aria-label="Diff layout">${[
        ['unified', 'Unified'], ['split', 'Split'],
      ].map(([id, lbl]) =>
        btn(`segmented-btn${viewMode === id ? ' active' : ''}`, lbl, `data-diff-view="${id}" aria-pressed="${viewMode === id ? 'true' : 'false'}"`),
      ).join('')}</div>`
    : '';
  const bodyHtml = isGithubTab
    ? `<div class="diff-drawer-body diff-drawer-body-gh">${renderGitHubIssuesAndPrs({
        issuesData: githubIssues, prsData: githubPrs, agents: githubAgents,
        selectedAgent: githubSelectedAgent, compareAgent: githubCompareAgent,
        loading: githubLoading || loading, busyAction, error: githubError,
      })}</div>`
    : nothingToShow ? `<div class="diff-drawer-body">${error && !loading ? '' : emptyNote(loading ? 'Loading changes…' : {
        staged: 'Nothing is staged.', all: 'No uncommitted changes.', branch: 'No changes on this branch.',
        checkpoint: turnEnd ? 'No files changed in this turn.' : checkpoints.length ? 'No changes since this checkpoint.' : 'An agent that works in a worktree saves one before and after each turn.',
      }[scope] || 'No unstaged changes.')}</div>`
    : `<div class="diff-drawer-body">
        <div class="diff-file-pane">
          <div class="diff-file-toolbar">
            <input type="search" class="field-input compact diff-file-filter" data-diff-filter="1" value="${escHtml(fileFilter)}" placeholder="Filter ${mergedFiles.length} files…" aria-label="Filter changed files" />
            ${unstagedCount > 0 && scope !== 'branch' && scope !== 'checkpoint' ? btn('btn-secondary btn-xs', 'Stage all', `data-diff-stage-all="1" title="Stage all changes"${busyAction ? ' disabled' : ''}`) : ''}
            ${stagedCount > 0 && scope === 'staged' ? btn('btn-secondary btn-xs', 'Unstage all', `data-diff-unstage-all="1" title="Unstage all changes"${busyAction ? ' disabled' : ''}`) : ''}
          </div>
          <div class="diff-file-list" data-shown="${shown}" role="listbox" aria-label="Changed files">${filesTreeHtml}</div>
        </div>
        <div class="diff-viewer-pane">
          <div class="diff-viewer-head">
            <span class="mono-meta diff-active-file-label">${escHtml(activeFilePath || 'All changes')}${diffData?.truncated ? ' (truncated)' : ''}</span>
            <span class="mono-meta">Click a line to comment</span>
          </div>
          ${diffCodeHtml}
        </div>
      </div>`;

  const footerHtml = !isGithubTab
    ? `<div class="diff-drawer-footer">${prFormHtml}<form class="diff-commit-row" data-diff-commit-form="1">
        ${statusFiles.length ? `<input type="text" name="message" class="field-input compact flex-1" value="${escHtml(commitMessage)}" maxlength="200" placeholder="Commit message…" aria-label="Git commit message" />
        <button type="submit" class="btn-primary btn-xs"${busyAction === 'commit' ? ' disabled' : ''}>${busyAction === 'commit' ? 'Committing…' : stagedCount > 0 ? `Commit (${stagedCount})` : 'Commit all'}</button>` : '<span class="flex-1"></span>'}
        ${btn('btn-secondary btn-xs', busyAction === 'push' ? 'Pushing…' : 'Push', `data-diff-push="1"${busyAction === 'push' ? ' disabled' : ''} title="Push current branch"`)}
        ${btn('btn-secondary btn-xs', 'Pull', `data-diff-pull="1"${busyAction === 'pull' ? ' disabled' : ''} title="Pull latest from upstream"`)}
        ${prBtnHtml}
      </form></div>`
    : '';

  return `<div class="diff-drawer-shell kitchen-diff-box">
    <div class="diff-drawer-top">
      <div class="diff-branch-row">
        ${repoSwitcherHtml}${branchSelectHtml}${syncMeta ? `<span class="tag-pill mono-meta">${escHtml(syncMeta)}</span>` : ''}${formatCiPill(prStatus)}<span class="flex-1"></span>
        ${isGithubTab ? prBtnHtml : ''}${btn('ghost-icon-btn', iconSvg('refresh'), 'data-diff-refresh="1" title="Refresh git status, diff &amp; GitHub" aria-label="Refresh diff"')}
        ${!isGithubTab && activeFilePath ? btn('btn-secondary btn-xs', `${iconSvg('externalLink')}<span>Editor</span>`, `data-open-file="${escHtml(activeFilePath)}" title="Open ${escHtml(activeFilePath)} in external editor"`) : ''}
      </div>
      <div class="diff-scope-row"><div class="diff-scope-tabs" role="tablist" aria-label="Diff scope">${scopeTabsHtml}</div>${modeToggleHtml}</div>
      ${projectScriptsHtml}${checkpointPickerHtml}${isGithubTab ? prFormHtml : ''}${error ? `<div class="form-error" role="alert">${escHtml(error)}</div>` : ''}
    </div>
    ${bodyHtml}${footerHtml}
  </div>`;
}
