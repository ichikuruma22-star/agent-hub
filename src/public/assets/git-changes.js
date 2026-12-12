import { api } from './api.js';
import { escHtml } from './markdown.js';
import { parseDiffLines } from './kitchen.js';
import { renderUnifiedDiffLines } from './views.js';

const $ = id => document.getElementById(id);

export function changeFiles(diff) {
  return String(diff || '').split(/^(?=diff --git )/m).filter(part => part.trim()).map((patch, i) => {
    const fallback = 'Patch ' + (i + 1);
    const header = parseDiffLines(patch.split('\n', 1)[0], fallback, 1)[0];
    return { file: header?.file || fallback, patch: patch.trimEnd() };
  });
}

export function checkoutButton(wt, selected) {
  const description = wt.is_main ? 'Primary checkout' : wt.agent ? '@' + wt.agent : 'Worktree';
  const details = [description];
  if (wt.prunable) details.push('Unavailable');
  else {
    if (wt.dirty_count) details.push(wt.dirty_count + ' uncommitted');
    if (wt.ahead) details.push(wt.ahead + ' ahead');
    if (!wt.dirty_count && !wt.ahead) details.push('Clean');
  }
  return `<button type="button" data-checkout="${escHtml(wt.id)}" aria-pressed="${selected}" ${wt.prunable ? 'disabled' : ''}>
    <strong>${escHtml(wt.branch || wt.head || wt.id)}</strong>
    <span>${escHtml(details.join(' · '))}</span>
  </button>`;
}

// Inspect a workspace on demand, without closing the thread or changing editor mode.
export function bindGitChanges({ workspace, isOwner }) {
  const dialog = $('changesDialog');
  const checkouts = $('changesCheckouts');
  const note = $('changesStatus');
  const files = $('changesFile');
  const preview = $('changesPreview');
  let scope;
  let selected;
  let trees = [];
  let parts = [];
  let request;

  function clearPreview(message) {
    note.textContent = message;
    files.hidden = true;
    files.replaceChildren();
    parts = [];
    preview.replaceChildren();
  }

  function begin() {
    request?.abort();
    request = new AbortController();
    return request.signal;
  }

  function valid(signal) {
    return !signal.aborted && dialog.open && scope === workspace().id && isOwner();
  }

  function displayFile() {
    const part = parts[Number(files.value)];
    if (!part) return;
    preview.innerHTML = renderUnifiedDiffLines(part.patch, 800);
    preview.querySelector('.wt-diff-code').tabIndex = 0;
  }

  async function select(wt, keepFile) {
    const signal = begin();
    selected = wt.id;
    for (const button of checkouts.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.checkout === selected));
    }
    clearPreview('Reading changes…');
    try {
      const data = await api('/api/worktrees/' + encodeURIComponent(selected) +
        '/diff?workspace_id=' + encodeURIComponent(scope), { signal });
      if (!valid(signal)) return;
      if (data.id !== selected || data.branch !== wt.branch) {
        clearPreview('The branch changed. Refresh to see the current worktrees.');
        return;
      }
      const base = wt.is_main ? 'Uncommitted changes' : 'Compared with ' + data.base_branch;
      parts = changeFiles(data.diff);
      if (!parts.length) {
        clearPreview(wt.dirty_count || wt.ahead || data.truncated || data.files_changed
          ? 'No patch available. Check this worktree in Git.' : base + ' · No changes to show.');
        return;
      }
      note.textContent = base + ' · ' + parts.length + (parts.length === 1 ? ' file' : ' files') +
        ' · +' + data.additions + ' −' + data.deletions + (data.truncated ? ' · Partial diff' : '');
      parts.forEach((part, i) => files.add(new Option(part.file, String(i))));
      files.selectedIndex = Math.max(0, parts.findIndex(p => p.file === keepFile));
      files.hidden = false;
      displayFile();
    } catch {
      if (valid(signal)) clearPreview('Could not read this diff. Refresh to try again.');
    }
  }

  async function refresh() {
    const signal = begin();
    const keep = parts[files.selectedIndex]?.file;
    clearPreview('Finding worktrees…');
    checkouts.replaceChildren();
    try {
      const data = await api('/api/worktrees?workspace_id=' + encodeURIComponent(scope), { signal });
      if (!valid(signal)) return;
      trees = data.worktrees || [];
      const next = trees.find(w => w.id === selected && !w.prunable) || trees.find(w => w.is_main && !w.prunable);
      if (!data.is_git || !next) {
        clearPreview('No Git checkout found. Choose a workspace with a Git project folder.');
        return;
      }
      checkouts.innerHTML = trees.map(w => checkoutButton(w, w.id === next.id)).join('');
      await select(next, selected === next.id ? keep : null);
    } catch {
      if (valid(signal)) clearPreview('Could not load worktrees. Refresh to try again.');
    }
  }

  function show() {
    if (!isOwner() || dialog.open) return;
    scope = workspace().id;
    selected = null;
    $('changesWorkspace').textContent = workspace().name;
    dialog.showModal();
    refresh();
  }

  checkouts.addEventListener('click', event => {
    const button = event.target.closest('[data-checkout]');
    const wt = trees.find(row => row.id === button?.dataset.checkout);
    if (wt && !wt.prunable && scope === workspace().id && isOwner()) select(wt);
  });
  files.addEventListener('change', displayFile);
  $('changesRefresh').addEventListener('click', refresh);
  $('changesClose').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    request?.abort();
    clearPreview('');
    checkouts.replaceChildren();
    trees = [];
  });
  return show;
}
