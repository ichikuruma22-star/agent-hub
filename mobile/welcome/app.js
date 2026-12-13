import { createRoomConnection, defaultLabelForUrl, forgetRoom, normalizeRoomUrl, readRooms, rememberRoom, writeRooms } from './rooms.js';

const $ = (id) => document.getElementById(id);
const form = $('connectForm');
const input = $('roomUrl');
const labelInput = $('roomLabel');
const statusEl = $('status');
const list = $('savedRoomsList');
const addBtn = $('addRoomBtn');
const connectBtn = $('connectBtn');
const openAnywayBtn = $('openAnywayBtn');
const undoBtn = $('undoBtn');

const invoke = window.__TAURI__?.core?.invoke;
const connection = createRoomConnection({
  check: invoke ? (url) => invoke('check_room', { url }) : undefined,
  pin: (url) => invoke?.('set_paired_room', { url }),
});

let book;
try { book = readRooms(window.localStorage); } catch { book = readRooms(); }
let previous = null;
let fallback = '';

function save(next) {
  book = next;
  try {
    writeRooms(window.localStorage, next);
    return true;
  } catch {
    // A webview without persistent storage can still open a room.
    return false;
  }
}

function message(text = '', { error = false, undo = null, target = '' } = {}) {
  statusEl.textContent = text;
  statusEl.classList.toggle('is-error', error);
  previous = undo;
  undoBtn.hidden = !undo;
  fallback = target;
  openAnywayBtn.hidden = !target;
}

function ready() {
  connectBtn.disabled = false;
  connectBtn.textContent = 'Connect to room';
  form.removeAttribute('aria-busy');
  $('autoConnectPanel').hidden = true;
  $('pairingPanel').hidden = false;
}

function showForm(visible) {
  const hasRooms = book.rooms.length > 0;
  $('intro').hidden = hasRooms;
  addBtn.hidden = !hasRooms;
  form.hidden = hasRooms && !visible;
  addBtn.setAttribute('aria-expanded', String(!form.hidden));
  addBtn.textContent = form.hidden ? 'Add a room' : 'Back to saved rooms';
}

function resetForm() {
  input.value = '';
  labelInput.value = '';
  showForm(false);
}

function updateList(next, notice) {
  connection.cancel(true);
  ready();
  const undo = book;
  const saved = save(next);
  renderRooms();
  resetForm();
  message(saved ? notice : 'Changed for this session only. Storage is unavailable.', { undo });
  undoBtn.focus({ preventScroll: true });
}

function renderRooms() {
  $('savedRoomsSection').hidden = !book.rooms.length;
  $('clearBtn').hidden = !book.active;
  list.replaceChildren();
  for (const room of book.rooms) {
    const li = document.createElement('li');
    li.className = 'saved-room-row';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'saved-room-open';
    open.addEventListener('click', () => connect(room.url, room.label, { saved: true }));

    const top = document.createElement('span');
    top.className = 'saved-room-top';
    const name = document.createElement('span');
    name.className = 'saved-room-name';
    name.textContent = room.label;
    top.appendChild(name);
    if (room.url === book.active) {
      const badge = document.createElement('span');
      badge.className = 'saved-room-badge';
      badge.textContent = 'Default';
      top.appendChild(badge);
    }
    const address = document.createElement('span');
    address.className = 'saved-room-url';
    address.textContent = room.version ? `${room.url} · v${room.version}` : room.url;
    open.append(top, address);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'saved-room-remove';
    remove.setAttribute('aria-label', `Remove ${room.label}`);
    remove.title = `Remove ${room.label}`;
    remove.textContent = '×';
    remove.addEventListener('click', () => {
      updateList(forgetRoom(book, room.url), `Removed ${room.label}.`);
    });
    li.append(open, remove);
    list.appendChild(li);
  }
}

function connect(raw, label, { saved = false, direct = false } = {}) {
  message();
  let url;
  try { url = normalizeRoomUrl(raw); } catch (err) {
    message(err.message, { error: true });
    input.focus();
    return;
  }

  if (saved) {
    $('autoStatus').textContent = `Opening ${label || defaultLabelForUrl(url)}…`;
    $('autoTarget').textContent = url;
    $('autoConnectPanel').hidden = false;
    $('pairingPanel').hidden = true;
  } else {
    connectBtn.disabled = true;
    connectBtn.textContent = direct ? 'Opening room…' : 'Checking room…';
    form.setAttribute('aria-busy', 'true');
  }

  connection.connect(url, {
    direct,
    open(version) {
      save(rememberRoom(book, url, label, version));
      // Browser back should return to the picker without retrying this room.
      try { window.history.replaceState(null, '', '?switch=1'); } catch { /* Custom protocols can have opaque origins. */ }
      window.location.assign(url);
    },
    failed(text, canOpen) {
      ready();
      showForm(true);
      input.value = url;
      labelInput.value = label;
      message(text, { error: true, target: canOpen ? url : '' });
      statusEl.scrollIntoView({ block: 'nearest' });
    },
  });
}

$('changeRoomBtn').addEventListener('click', () => {
  connection.cancel(true);
  ready();
  resetForm();
  message();
  (list.querySelector('.saved-room-open') || input).focus();
});

addBtn.addEventListener('click', () => {
  connection.cancel();
  ready();
  message();
  if (form.hidden) {
    showForm(true);
    input.focus();
  } else {
    resetForm();
  }
});

$('clearBtn').addEventListener('click', () => {
  updateList({ ...book, active: '' }, 'You’ll choose a room next time.');
});

undoBtn.addEventListener('click', () => {
  if (!previous) return;
  const saved = save(previous);
  renderRooms();
  resetForm();
  message(saved ? 'Restored.' : 'Restored for this session only.');
  (list.querySelector('.saved-room-open') || input).focus();
});

form.addEventListener('input', (event) => {
  connection.cancel();
  ready();
  // A new name does not change the address that failed the connection check.
  if (event.target === input || !fallback) message();
});

openAnywayBtn.addEventListener('click', () => {
  if (fallback && input.value === fallback) connect(fallback, labelInput.value, { direct: true });
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!connectBtn.disabled) connect(input.value, labelInput.value);
});

const params = new URLSearchParams(window.location.search);
const manual = params.get('switch') === '1' || params.get('manual') === '1';
renderRooms();
showForm(false);
window.addEventListener('pageshow', (event) => {
  if (event.persisted) {
    connection.cancel(true);
    ready();
    renderRooms();
    resetForm();
    message();
  }
});
if (book.active && !manual) {
  const room = book.rooms.find((r) => r.url === book.active);
  connect(book.active, room?.label || '', { saved: true });
}

window.__TAURI__?.app?.getVersion?.().then((version) => {
  $('versionLabel').textContent = `Mobile · v${version}`;
}).catch(() => {});
