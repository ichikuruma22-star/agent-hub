import { api } from './api.js';
import { escHtml } from './markdown.js';
import { iconSvg } from './icons.js';

const $ = id => document.getElementById(id);
const key = workspace => 'ahub_saved_threads_v1:' + workspace;

export function readSavedThreads(storage, workspace) {
  try {
    const ids = JSON.parse(storage.getItem(key(workspace)) || '[]');
    return new Set(ids.filter(id => typeof id === 'string' && id.length <= 100).slice(0, 100));
  } catch {
    return new Set();
  }
}

export function toggleSavedThread(storage, workspace, id) {
  const saved = readSavedThreads(storage, workspace);
  if (saved.has(id)) saved.delete(id);
  else if (saved.size >= 100) throw new Error('You have 100 saved threads. Remove one to save another.');
  else saved.add(id);
  storage.setItem(key(workspace), JSON.stringify([...saved]));
  return saved.has(id);
}

const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function threadRow(item, saved, room) {
  const label = item.pending ? 'Pending proposal' : item.interrupted ? 'Interrupted' : '';
  const title = item.title.trim() || 'Thread #' + item.seq;
  const snippet = item.answers >= 2 || (item.matched === item.seq && item.title === item.preview) ? '' :
    `<span class="thread-snippet">@${escHtml(item.match_sender)} · ${escHtml(item.preview)}</span>`;
  return `<div class="thread-entry">
    <div class="thread-summary">
    <button type="button" class="thread-open" data-open="${item.seq}">
      <span class="thread-meta">
        <span class="thread-room">#${escHtml(room)}</span>
        ${label ? `<span class="thread-pending">${label}</span>` : ''}
        <time datetime="${escHtml(item.updated)}">${escHtml(date.format(new Date(item.updated)))}</time>
      </span>
      <strong>${escHtml(title)}</strong>
      ${snippet}
      <span class="thread-stats">Started by @${escHtml(item.sender)} · ${item.replies} ${item.replies === 1 ? 'reply' : 'replies'}</span>
    </button>
    ${item.answers >= 2 ? `<button type="button" class="btn-secondary btn-xs" data-mask="${item.seq}">Compare without names</button>` : ''}
    </div>
    <div class="thread-tools">
      <button type="button" class="ghost-icon-btn" data-save="${item.seq}" aria-label="Save thread #${item.seq}" title="${saved ? 'Remove from saved' : 'Save on this browser'}" aria-pressed="${saved}">${iconSvg('bookmark')}</button>
      <button type="button" class="ghost-icon-btn" data-pass="${item.seq}" aria-label="Hand off thread #${item.seq}" title="Preview handoff">${iconSvg('send')}</button>
    </div>
  </div>`;
}

// Search and paging are on demand. Local storage only contains opaque message IDs.
export function createThreadLibrary({ workspace, isOwner, roomName, open, handoff, review, currentThread, notify }) {
  const dialog = $('threadsDialog');
  const list = $('threadResults');
  const note = $('threadResultsNote');
  const more = $('threadsMore');
  const search = $('threadsSearch');
  const filters = [...dialog.querySelectorAll('[data-thread-filter]')];
  const entries = new Map();
  let scope;
  let filter = 'recent';
  let cursor;
  let request;
  let timer;

  function savedIds() {
    try { return readSavedThreads(window.localStorage, workspace().id); }
    catch { return new Set(); }
  }

  function syncSaveButton() {
    const root = currentThread();
    const button = $('threadSaveBtn');
    button.hidden = !isOwner() || !root?.id || !!root.deleted_at;
    if (button.hidden) return;
    const saved = savedIds().has(root.id);
    button.setAttribute('aria-pressed', String(saved));
    button.title = saved ? 'Remove from saved' : 'Save this thread on this browser';
  }

  function changeSaved(item) {
    try {
      const saved = toggleSavedThread(window.localStorage, workspace().id, item.id);
      syncSaveButton();
      if (dialog.open) {
        const button = list.querySelector(`[data-save="${item.seq}"]`);
        button.setAttribute('aria-pressed', String(saved));
        button.title = saved ? 'Remove from saved' : 'Save on this browser';
        note.textContent = saved ? 'Saved on this browser.' : 'Removed from saved.';
        if (!saved && filter === 'saved') refresh();
      } else notify(saved ? 'Saved to Threads on this browser' : 'Removed from saved', 'success');
    } catch (error) {
      const text = error.message?.startsWith('You have 100') ? error.message : 'This browser could not save the thread.';
      if (dialog.open) note.textContent = text;
      else notify(text, 'error');
    }
  }

  function cancel() {
    clearTimeout(timer);
    request?.abort();
  }

  async function refresh(append = false) {
    cancel();
    if (!dialog.open || workspace().id !== scope || !isOwner()) return;
    const controller = new AbortController();
    request = controller;
    if (!append) {
      entries.clear();
      list.replaceChildren();
      list.scrollTop = 0;
      cursor = null;
    }
    more.hidden = true;
    note.textContent = 'Finding threads…';
    const params = new URLSearchParams({ workspace_id: scope, q: search.value.trim(), filter });
    if (append && cursor) params.set('before', cursor);
    if (filter === 'saved') for (const id of savedIds()) params.append('id', id);
    try {
      const data = await api('/api/threads?' + params, { signal: controller.signal });
      if (controller.signal.aborted || !dialog.open || scope !== workspace().id || !isOwner()) return;
      const saved = savedIds();
      const html = data.threads.filter(t => !entries.has(t.seq)).map(t => {
        entries.set(t.seq, t);
        return threadRow(t, saved.has(t.id), roomName(t.channel));
      }).join('');
      list.insertAdjacentHTML('beforeend', html);
      cursor = data.next;
      more.hidden = !cursor;
      if (!entries.size) {
        const msg = search.value.trim() ? 'No matching threads. Try another word or room.' :
          filter === 'saved' ? 'Save a thread with the bookmark button to find it here.' :
          filter === 'review' ? 'No pending proposals or interrupted threads.' : 'Start a conversation to see it here.';
        list.innerHTML = `<div class="thread-empty">${iconSvg('chat')}<p>${msg}</p></div>`;
      }
      note.textContent = filter === 'saved' ? 'Saved on this browser only.' :
        filter === 'review' ? 'Pending proposals and interrupted runs.' :
        `${entries.size}${cursor ? '+' : ''} ${entries.size === 1 ? 'thread' : 'threads'} · Most recent activity first`;
    } catch {
      if (!controller.signal.aborted) {
        note.textContent = 'Could not load threads. Refresh to try again.';
        more.hidden = !cursor;
      }
    }
  }

  function choose(next) {
    filter = next;
    for (const btn of filters) btn.setAttribute('aria-pressed', String(btn.dataset.threadFilter === filter));
    refresh();
  }

  function show() {
    if (!isOwner()) return;
    scope = workspace().id;
    $('threadsWorkspace').textContent = workspace().name;
    search.value = '';
    dialog.showModal();
    search.focus();
    choose('recent');
  }

  $('threadsBtn').addEventListener('click', show);
  $('threadsClose').addEventListener('click', () => dialog.close());
  $('threadsRefresh').addEventListener('click', () => refresh());
  $('threadSaveBtn').addEventListener('click', () => {
    if (isOwner() && currentThread()?.id) changeSaved(currentThread());
  });
  filters.forEach(btn => btn.addEventListener('click', () => choose(btn.dataset.threadFilter)));
  more.addEventListener('click', () => refresh(true));
  search.addEventListener('input', () => {
    cancel();
    more.hidden = true;
    list.replaceChildren();
    note.textContent = 'Finding threads…';
    timer = setTimeout(refresh, 160);
  });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target === search) list.querySelector('[data-open]')?.click();
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    const opts = [...list.querySelectorAll('[data-open]')];
    const from = opts.indexOf(event.target);
    if (from < 0 && event.target !== search) return;
    event.preventDefault();
    const next = from + (event.key === 'ArrowDown' ? 1 : -1);
    (next < 0 ? search : opts[next])?.focus();
  });
  dialog.addEventListener('close', () => {
    cancel();
    entries.clear();
    list.replaceChildren();
    search.value = '';
  });
  list.addEventListener('click', async event => {
    const b = event.target.closest('button');
    if (!b || workspace().id !== scope || !isOwner()) return;
    const row = entries.get(Number(b.dataset.open || b.dataset.pass || b.dataset.save || b.dataset.mask));
    if (!row) return;
    if (b.dataset.save) return changeSaved(row);
    if (b.dataset.mask) {
      try {
        const thread = await api('/api/messages/' + row.seq + '/thread');
        if (dialog.open && b.isConnected && scope === workspace().id && isOwner() && thread.root.id === row.id) {
          review(thread);
        }
      } catch {
        note.textContent = 'Could not open this comparison. Refresh to try again.';
      }
      return;
    }
    dialog.close();
    if (b.dataset.pass) handoff({ channel: row.channel, reply_to: row.seq, from_agent: row.interrupted ? row.last_sender : undefined });
    else open(row);
  });
  return { show, syncSaveButton };
}
