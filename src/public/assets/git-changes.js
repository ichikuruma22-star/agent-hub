import { api, showToast } from './api.js';
import { escHtml } from './markdown.js';
import { parseDiffLines } from './kitchen.js';
import { renderUnifiedDiffLines } from './views.js';

const $ = (id) => document.getElementById(id);

export function changeFiles(diff) {
  return String(diff || '').split(/^(?=diff --git )/m).filter((p) => p.trim()).map((patch, i) => {
    const fallback = `Patch ${i + 1}`;
    const header = parseDiffLines(patch.split('\n', 1)[0], fallback, 1)[0];
    return { file: header?.file || fallback, patch: patch.trimEnd() };
  });
}

export function checkoutButton(wt, selected) {
  const details = [wt.is_main ? 'Primary checkout' : wt.agent ? `@${wt.agent}` : 'Worktree'];
  if (wt.prunable) details.push('Unavailable');
  else {
    if (wt.dirty_count) details.push(`${wt.dirty_count} uncommitted`);
    if (wt.ahead) details.push(`${wt.ahead} ahead`);
    if (!wt.dirty_count && !wt.ahead) details.push('Clean');
  }
  return `<button type="button" data-checkout="${escHtml(wt.id)}" aria-pressed="${selected}"${wt.prunable ? ' disabled' : ''}>` +
    `<strong>${escHtml(wt.branch || wt.head || wt.id)}</strong><span>${escHtml(details.join(' · '))}</span></button>`;
}

// Read and merge a workspace's changes without closing the thread or changing editor mode.
export function bindGitChanges({ workspace, isOwner, merge }) {
  const [dialog, checkouts, note, files, preview, mergeBtn] =
    ['changesDialog', 'changesCheckouts', 'changesStatus', 'changesFile', 'changesPreview', 'changesMerge'].map($);
  let scope, selected, request, trees = [], parts = [];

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

  async function select(wt, keepFile) {
    const signal = begin();
    selected = wt.id;
    for (const btn of checkouts.querySelectorAll('button')) btn.setAttribute('aria-pressed', String(btn.dataset.checkout === selected));
    clearPreview('Reading changes…');
    try {
      const data = await api(`/api/worktrees/${encodeURIComponent(selected)}/diff?workspace_id=${encodeURIComponent(scope)}`, { signal });
      if (!valid(signal)) return;
      if (data.id !== selected || data.branch !== wt.branch) return clearPreview('The branch changed. Refresh to see the current worktrees.');
      const base = wt.is_main ? 'Uncommitted changes' : `Compared with ${data.base_branch}`;
      parts = changeFiles(data.diff);
      if (!parts.length) {
        return clearPreview(wt.dirty_count || wt.ahead || data.truncated || data.files_changed
          ? 'No patch available. Check this worktree in Git.' : `${base} · No changes to show.`);
      }
      note.textContent = `${base} · ${parts.length} ${parts.length === 1 ? 'file' : 'files'} · +${data.additions} −${data.deletions}${data.truncated ? ' · Partial diff' : ''}`;
      if (!wt.is_main && !wt.ahead) note.textContent += ' · Not committed yet, so it cannot be merged.';
      mergeBtn.textContent = `Merge into ${data.base_branch}`;
      mergeBtn.classList.toggle('hidden', wt.is_main || !wt.ahead);
      parts.forEach((p, i) => files.add(new Option(p.file, String(i))));
      files.selectedIndex = Math.max(0, parts.findIndex((p) => p.file === keepFile));
      files.hidden = false;
      displayFile();
    } catch { if (valid(signal)) clearPreview('Could not read this diff. Refresh to try again.'); }
  }

  async function refresh() {
    const signal = begin(), keep = parts[files.selectedIndex]?.file;
    clearPreview('Finding worktrees…');
    checkouts.replaceChildren();
    try {
      const data = await api(`/api/worktrees?workspace_id=${encodeURIComponent(scope)}`, { signal });
      if (!valid(signal)) return;
      trees = data.worktrees || [];
      const next = trees.find((w) => w.id === selected && !w.prunable) || trees.find((w) => w.is_main && !w.prunable);
      if (!data.is_git || !next) return clearPreview('No Git checkout found. Choose a session whose project folder is a Git repository.');
      checkouts.innerHTML = trees.map((w) => checkoutButton(w, w.id === next.id)).join('');
      await select(next, selected === next.id ? keep : null);
    } catch { if (valid(signal)) clearPreview('Could not load worktrees. Refresh to try again.'); }
  }

  checkouts.addEventListener('click', (e) => {
    const wt = trees.find((r) => r.id === e.target.closest('[data-checkout]')?.dataset.checkout);
    if (wt && !wt.prunable && scope === workspace().id && isOwner()) select(wt);
  });
  mergeBtn.addEventListener('click', async () => {
    mergeBtn.disabled = checkouts.inert = true;
    let problem;
    try { problem = await merge(selected); } catch (err) { problem = err.message; }
    mergeBtn.disabled = checkouts.inert = false;
    if (!problem) { if (dialog.open) refresh(); }
    else if (dialog.open) note.textContent = problem;
    else showToast(problem, 'error', 5500);
  });
  files.addEventListener('change', displayFile);
  $('changesRefresh').addEventListener('click', refresh);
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
