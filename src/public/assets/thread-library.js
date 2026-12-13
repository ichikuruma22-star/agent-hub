import { api } from './api.js';
import { escHtml } from './markdown.js';
import { iconSvg } from './icons.js';

const $ = (id) => document.getElementById(id);
const key = (ws) => `ahub_saved_threads_v1:${ws}`;
const dateFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const EMPTY_MSG = {
  saved: 'Save a thread with the bookmark button to find it here.',
  review: 'No pending proposals or interrupted threads.',
  recent: 'Start a conversation to see it here.',
};

export function readSavedThreads(storage, workspace) {
  try { return new Set(JSON.parse(storage.getItem(key(workspace)) || '[]').filter((id) => typeof id === 'string' && id.length <= 100).slice(0, 100)); }
  catch { return new Set(); }
}

export function toggleSavedThread(storage, workspace, id) {
  const saved = readSavedThreads(storage, workspace);
  if (saved.has(id)) saved.delete(id);
  else if (saved.size >= 100) throw new Error('You have 100 saved threads. Remove one to save another.');
  else saved.add(id);
  storage.setItem(key(workspace), JSON.stringify([...saved]));
  return saved.has(id);
}

export function threadRow(item, saved, room) {
  const label = item.pending ? 'Pending proposal' : item.interrupted ? 'Interrupted' : '';
  const snippet = item.answers >= 2 || (item.matched === item.seq && item.title === item.preview)
    ? '' : `<span class="thread-snippet">@${escHtml(item.match_sender)} · ${escHtml(item.preview)}</span>`;
  return `<div class="thread-entry"><div class="thread-summary">` +
    `<button type="button" class="thread-open" data-open="${item.seq}">` +
    `<span class="thread-meta"><span class="thread-room">#${escHtml(room)}</span>${label ? `<span class="thread-pending">${label}</span>` : ''}` +
    `<time datetime="${escHtml(item.updated)}">${escHtml(dateFmt.format(new Date(item.updated)))}</time></span>` +
    `<strong>${escHtml(item.title.trim() || `Thread #${item.seq}`)}</strong>${snippet}` +
    `<span class="thread-stats">Started by @${escHtml(item.sender)} · ${item.replies} ${item.replies === 1 ? 'reply' : 'replies'}</span></button>` +
    `${item.answers >= 2 ? `<button type="button" class="btn-secondary btn-xs" data-mask="${item.seq}">Compare without names</button>` : ''}</div>` +
    `<div class="thread-tools">` +
    `<button type="button" class="ghost-icon-btn" data-save="${item.seq}" aria-label="Save thread #${item.seq}" title="${saved ? 'Remove from saved' : 'Save on this browser'}" aria-pressed="${saved}">${iconSvg('bookmark')}</button>` +
    `<button type="button" class="ghost-icon-btn" data-pass="${item.seq}" aria-label="Hand off thread #${item.seq}" title="Preview handoff">${iconSvg('send')}</button></div></div>`;
}

// Search and paging are on demand. Local storage only contains opaque message IDs.
export function createThreadLibrary({ workspace, isOwner, roomName, open, handoff, review, currentThread, notify }) {
  const [dialog, list, note, more, search] = ['threadsDialog', 'threadResults', 'threadResultsNote', 'threadsMore', 'threadsSearch'].map($);
  const filters = [...dialog.querySelectorAll('[data-thread-filter]')], entries = new Map();
  let scope, cursor, request, timer, filter = 'recent';

  const on = (el, ev, fn) => el.addEventListener(ev, fn);
  const savedIds = () => { try { return readSavedThreads(window.localStorage, workspace().id); } catch { return new Set(); } };
  const current = () => dialog.open && workspace().id === scope && isOwner();
  const clearList = () => { entries.clear(); list.replaceChildren(); };
  const setSaveAttr = (btn, saved, title) => { if (!btn) return; btn.setAttribute('aria-pressed', String(saved)); btn.title = saved ? 'Remove from saved' : title; };
  const cancel = () => { clearTimeout(timer); timer = null; request?.controller.abort(); request = null; };
  const busy = (val) => { list.setAttribute('aria-busy', String(val)); list.inert = val; if (val) { more.hidden = true; note.textContent = 'Finding threads…'; } };
  const selectFirst = (intent) => {
    if (!intent || !current() || document.activeElement !== search) return;
    const first = list.querySelector('[data-open]');
    if (intent === 'open') first?.click(); else first?.focus();
  };

  function syncSaveButton() {
    const root = currentThread(), btn = $('threadSaveBtn');
    btn.hidden = !isOwner() || !root?.id || !!root.deleted_at;
    if (!btn.hidden) setSaveAttr(btn, savedIds().has(root.id), 'Save this thread on this browser');
  }

  function changeSaved(item) {
    try {
      const saved = toggleSavedThread(window.localStorage, workspace().id, item.id);
      syncSaveButton();
      if (dialog.open) {
        setSaveAttr(list.querySelector(`[data-save="${item.seq}"]`), saved, 'Save on this browser');
        note.textContent = saved ? 'Saved on this browser.' : 'Removed from saved.';
        if (!saved && filter === 'saved') refresh();
      } else notify(saved ? 'Saved to Threads on this browser' : 'Removed from saved', 'success');
    } catch (err) {
      const msg = err.message?.startsWith('You have 100') ? err.message : 'This browser could not save the thread.';
      if (dialog.open) note.textContent = msg; else notify(msg, 'error');
    }
  }

  async function refresh(append = false, intent = null) {
    cancel();
    if (!current()) return;
    const pending = { controller: new AbortController(), intent };
    request = pending;
    busy(true);
    const params = new URLSearchParams({ workspace_id: scope, q: search.value.trim(), filter });
    if (append && cursor) params.set('before', cursor);
    if (filter === 'saved') for (const id of savedIds()) params.append('id', id);
    let ok = false;
    try {
      const data = await api(`/api/threads?${params}`, { signal: pending.controller.signal });
      if (request !== pending || !current()) return;
      const saved = savedIds();
      if (!append) { clearList(); list.scrollTop = 0; }
      list.insertAdjacentHTML('beforeend', data.threads.filter((t) => !entries.has(t.seq)).map((t) => {
        entries.set(t.seq, t);
        return threadRow(t, saved.has(t.id), roomName(t.channel));
      }).join(''));
      cursor = data.next;
      if (!entries.size) {
        const msg = search.value.trim() ? 'No matching threads. Try another word or room.' : (EMPTY_MSG[filter] || EMPTY_MSG.recent);
        list.innerHTML = `<div class="thread-empty">${iconSvg('chat')}<p>${msg}</p></div>`;
      }
      note.textContent = filter === 'saved' ? 'Saved on this browser only.' : filter === 'review' ? 'Pending proposals and interrupted runs.'
        : `${entries.size}${cursor ? '+' : ''} ${entries.size === 1 ? 'thread' : 'threads'} · Most recent activity first`;
      ok = true;
    } catch {
      if (request !== pending || !current()) return;
      if (!append) { cursor = null; clearList(); }
      note.textContent = 'Could not load threads. Refresh to try again.';
    }
    more.hidden = !cursor;
    request = null;
    busy(false);
    if (ok) selectFirst(pending.intent);
  }

  const choose = (next) => {
    filter = next;
    for (const btn of filters) btn.setAttribute('aria-pressed', String(btn.dataset.threadFilter === filter));
    refresh();
  };
  function show() {
    if (!isOwner()) return;
    scope = workspace().id;
    $('threadsWorkspace').textContent = workspace().name;
    search.value = '';
    dialog.showModal();
    search.focus();
    choose('recent');
  }

  const scheduleSearch = (e) => { cancel(); busy(true); if (!e.isComposing) timer = setTimeout(refresh, 160); };
  on($('threadsBtn'), 'click', show);
  on($('threadsClose'), 'click', () => dialog.close());
  on($('threadsRefresh'), 'click', () => refresh());
  on($('threadSaveBtn'), 'click', () => { if (isOwner() && currentThread()?.id) changeSaved(currentThread()); });
  filters.forEach((btn) => on(btn, 'click', () => choose(btn.dataset.threadFilter)));
  on(more, 'click', () => refresh(true));
  on(search, 'input', scheduleSearch);
  on(search, 'compositionend', scheduleSearch);
  on(search, 'blur', () => { if (request) request.intent = null; });
  on(dialog, 'keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.target === search && (e.key === 'Enter' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const intent = e.key === 'Enter' ? 'open' : 'focus';
      if (timer != null) refresh(false, intent);
      else if (request) request.intent = intent;
      else if (!list.inert) selectFirst(intent);
      return;
    }
    if (list.inert || !['ArrowDown', 'ArrowUp'].includes(e.key)) return;
    const opts = [...list.querySelectorAll('[data-open]')], from = opts.indexOf(e.target);
    if (from < 0 && e.target !== search) return;
    e.preventDefault();
    const next = from + (e.key === 'ArrowDown' ? 1 : -1);
    (next < 0 ? search : opts[next])?.focus();
  });
  on(window, 'storage', (e) => {
    if (!isOwner() || (e.key !== null && e.key !== key(workspace().id))) return;
    syncSaveButton();
    if (!current()) return;
    if (filter === 'saved') return refresh();
    const saved = savedIds();
    for (const item of entries.values()) setSaveAttr(list.querySelector(`[data-save="${item.seq}"]`), saved.has(item.id), 'Save on this browser');
  });
  on(dialog, 'close', () => { if (!dialog.open) { cancel(); busy(false); clearList(); search.value = ''; } });
  on(list, 'click', async (e) => {
    const b = e.target.closest('button');
    if (!b || list.inert || !current()) return;
    const row = entries.get(Number(b.dataset.open || b.dataset.pass || b.dataset.save || b.dataset.mask));
    if (!row) return;
    if (b.dataset.save) return changeSaved(row);
    if (b.dataset.mask) {
      try {
        const thread = await api(`/api/messages/${row.seq}/thread`);
        if (current() && !list.inert && b.isConnected && thread.root.id === row.id) review(thread);
      } catch { if (current() && !list.inert && b.isConnected) note.textContent = 'Could not open this comparison. Refresh to try again.'; }
      return;
    }
    dialog.close();
    if (b.dataset.pass) handoff({ channel: row.channel, reply_to: row.seq, from_agent: row.interrupted ? row.last_sender : undefined });
    else open(row);
  });
  return { show, syncSaveButton };
}
