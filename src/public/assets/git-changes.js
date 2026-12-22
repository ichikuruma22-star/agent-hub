import { api, showToast } from './api.js';
import { escHtml } from './markdown.js';
import { parseDiffLines } from './kitchen.js';
import { plural, renderUnifiedDiffLines } from './views.js';

const $ = (id) => document.getElementById(id);

export function changeFiles(diff) {
  return String(diff || '').split(/^(?=diff --git )/m).filter((p) => p.trim()).map((patch, i) => {
    const fallback = `Patch ${i + 1}`;
    const header = parseDiffLines(patch.split('\n', 1)[0], fallback, 1)[0];
    return { file: header?.file || fallback, patch: patch.trimEnd() };
  });
}

// Without its folder, a worktree has only its commits left to show.
const isReadable = (wt) => !wt.prunable || wt.ahead > 0;

export function checkoutButton(wt, selected) {
  const details = [wt.is_main ? 'Primary checkout' : wt.agent ? `@${wt.agent}` : 'Worktree'];
  if (wt.prunable) details.push('Folder missing');
  if (wt.dirty_count) details.push(`${wt.dirty_count} uncommitted`);
  if (wt.ahead) details.push(`${wt.ahead} ahead`);
  if (!wt.prunable && !wt.dirty_count && !wt.ahead) details.push('Clean');
  return `<button type="button" data-checkout="${escHtml(wt.id)}" aria-pressed="${selected}"${isReadable(wt) ? '' : ' disabled'}>` +
    `<strong>${escHtml(wt.branch || wt.head || wt.id)}</strong><span>${escHtml(details.join(' · '))}</span></button>`;
}

/** What went wrong with a merge stays in front of what is there now. */
const withProblem = (problem, msg) => (problem ? `${problem.replace(/[^.!?]$/, '$&.')} ${msg}` : msg);

// Read and merge a workspace's changes without closing the thread or changing editor mode.
export function bindGitChanges({ workspace, isOwner, merge }) {
  const [dialog, checkouts, note, files, preview, mergeBtn] =
    ['changesDialog', 'changesCheckouts', 'changesStatus', 'changesFile', 'changesPreview', 'changesMerge'].map($);
  let scope, selected, shown, request, trees = [], parts = [];

  const valid = (sig) => !sig.aborted && dialog.open && scope === workspace().id && isOwner();
  const begin = () => { request?.abort(); request = new AbortController(); return request.signal; };
  const clearPreview = (msg) => {
    note.textContent = msg;
    mergeBtn.classList.add('hidden');
    files.hidden = true;
    files.replaceChildren();
    parts = [];
    preview.replaceChildren();
  };
  const displayFile = () => {
    const part = parts[Number(files.value)];
    if (!part) return;
    preview.innerHTML = renderUnifiedDiffLines(part.patch, 800);
    preview.querySelector('.wt-diff-code').tabIndex = 0;
  };

  async function select(wt, keepFile, problem = '') {
    const signal = begin();
    selected = wt.id;
    for (const btn of checkouts.querySelectorAll('button')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.checkout === selected));
      if (btn.dataset.checkout === selected) btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    const say = (msg) => withProblem(problem, msg);
    clearPreview(say('Reading changes…'));
    try {
      const data = await api(`/api/worktrees/${encodeURIComponent(selected)}/diff?workspace_id=${encodeURIComponent(scope)}`, { signal });
      if (!valid(signal)) return;
      if (data.id !== selected || data.branch !== wt.branch) return clearPreview(say('The branch changed. Refresh to see the current worktrees.'));
      shown = data.worktree;
      const target = data.base_branch === 'HEAD' ? 'the main checkout' : data.base_branch;
      const base = wt.is_main ? 'Uncommitted changes' : `Compared with ${target}`;
      parts = changeFiles(data.diff);
      if (!parts.length) {
        return clearPreview(say(shown.dirty_count || shown.ahead || data.truncated || data.files_changed
          ? 'No patch available. Check this worktree in Git.' : `${base} · No changes to show.`));
      }
      note.textContent = say(`${base} · ${parts.length} ${parts.length === 1 ? 'file' : 'files'} · +${data.additions} −${data.deletions}${data.truncated ? ' · Partial diff' : ''}`);
      if (!wt.is_main) {
        if (shown.in_progress) note.textContent += ' · Still being worked on';
        if (!shown.ahead) note.textContent += ' · Not committed yet, so it cannot be merged.';
        else if (shown.dirty_count) note.textContent += ` · ${plural(shown.dirty_count, 'uncommitted change')} will not be merged.`;
      }
      mergeBtn.textContent = `Merge into ${target}`;
      mergeBtn.classList.toggle('hidden', wt.is_main || !shown.ahead);
      parts.forEach((p, i) => files.add(new Option(p.file, String(i))));
      files.selectedIndex = Math.max(0, parts.findIndex((p) => p.file === keepFile));
      files.hidden = false;
      displayFile();
    } catch { if (valid(signal)) clearPreview(say('Could not read this diff. Refresh to try again.')); }
  }

  async function refresh(problem = '') {
    const signal = begin(), keep = parts[files.selectedIndex]?.file;
    const say = (msg) => withProblem(problem, msg);
    clearPreview(say('Finding worktrees…'));
    checkouts.replaceChildren();
    try {
      const data = await api(`/api/worktrees?workspace_id=${encodeURIComponent(scope)}`, { signal });
      if (!valid(signal)) return;
      trees = data.worktrees || [];
      const next = trees.find((w) => (selected ? w.id === selected : w.is_main) && isReadable(w));
      if (!data.is_git || !trees.length) return clearPreview('No Git checkout found. Choose a session whose project folder is a Git repository.');
      checkouts.innerHTML = trees.map((w) => checkoutButton(w, w === next)).join('');
      if (!next) {
        return clearPreview(say(trees.some((w) => w.id === selected)
          ? 'The folder is missing, and every commit is already merged.' : 'This worktree is no longer there.'));
      }
      await select(next, selected === next.id ? keep : null, problem);
    } catch { if (valid(signal)) clearPreview(say('Could not load worktrees. Refresh to try again.')); }
  }

  checkouts.addEventListener('click', (e) => {
    const wt = trees.find((r) => r.id === e.target.closest('[data-checkout]')?.dataset.checkout);
    if (wt && isReadable(wt) && scope === workspace().id && isOwner()) select(wt);
  });
  mergeBtn.addEventListener('click', async () => {
    mergeBtn.disabled = checkouts.inert = true;
    let problem;
    try { problem = await merge(selected, shown); } catch (err) { problem = err.message; }
    mergeBtn.disabled = checkouts.inert = false;
    if (!dialog.open) return problem && showToast(problem, 'error', 5500);
    await refresh(problem);
    if (document.activeElement === document.body) checkouts.querySelector('[aria-pressed="true"]')?.focus(); // the button was disabled
  });
  files.addEventListener('change', displayFile);
  $('changesRefresh').addEventListener('click', () => refresh());
  $('changesClose').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { request?.abort(); clearPreview(''); checkouts.replaceChildren(); trees = []; });

  return function show(checkout = null) {
    if (!isOwner() || dialog.open) return;
    scope = workspace().id;
    selected = checkout;
    $('changesWorkspace').textContent = workspace().name;
    dialog.showModal();
    refresh();
  };
}
