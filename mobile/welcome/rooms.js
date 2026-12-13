const STORAGE_KEY = 'ahub_mobile_room_url';
const SAVED_ROOMS_KEY = 'ahub_mobile_saved_rooms';
const MAX_SAVED_ROOMS = 12;

export function normalizeRoomUrl(raw) {
  let trimmed = String(raw || '').trim();
  if (!trimmed) throw new Error('Enter your Agent Hub room URL.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) && !/^[a-z][a-z0-9+.-]*:[^0-9/]/i.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('That does not look like a valid http:// or https:// URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// Agent Hub rooms are supported.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Remove credentials from the URL. Sign in on the next screen.');
  }
  let base = `${parsed.origin}${parsed.pathname}`;
  while (base.endsWith('/')) base = base.slice(0, -1);
  return `${base}/`;
}

export function defaultLabelForUrl(roomUrl) {
  try {
    const parsed = new URL(roomUrl);
    return parsed.host || roomUrl;
  } catch {
    return roomUrl;
  }
}

function savedUrl(raw) {
  try { return normalizeRoomUrl(raw); } catch { return ''; }
}

// Normalize both generations of saved data before comparing or removing a room.
export function readRooms(storage) {
  const active = savedUrl(storage?.getItem(STORAGE_KEY));
  let entries;
  try { entries = JSON.parse(storage?.getItem(SAVED_ROOMS_KEY) || '[]'); } catch { entries = []; }
  const rooms = [];
  for (const item of Array.isArray(entries) ? entries : []) {
    if (typeof item?.url !== 'string') continue;
    const url = savedUrl(item.url);
    if (!url || rooms.some((room) => room.url === url)) continue;
    rooms.push({
      url,
      label: String(item.label || '').trim() || defaultLabelForUrl(url),
      version: typeof item.version === 'string' ? item.version : '',
      lastConnectedAt: Number(item.lastConnectedAt) || 0,
    });
    if (rooms.length === MAX_SAVED_ROOMS) break;
  }
  if (active && !rooms.some((room) => room.url === active)) {
    rooms.unshift({ url: active, label: defaultLabelForUrl(active), version: '', lastConnectedAt: 0 });
  }
  return { active, rooms: rooms.slice(0, MAX_SAVED_ROOMS) };
}

export function writeRooms(storage, { active, rooms }) {
  if (active) storage.setItem(STORAGE_KEY, active);
  else storage.removeItem(STORAGE_KEY);
  storage.setItem(SAVED_ROOMS_KEY, JSON.stringify(rooms));
}

export function rememberRoom({ rooms }, url, label, version) {
  const existing = rooms.find((room) => room.url === url);
  const entry = {
    url,
    label: label.trim() || existing?.label || defaultLabelForUrl(url),
    version: version || existing?.version || '',
    lastConnectedAt: Date.now(),
  };
  return { active: url, rooms: [entry, ...rooms.filter((r) => r.url !== url)].slice(0, MAX_SAVED_ROOMS) };
}

export function forgetRoom({ active, rooms }, url) {
  return { active: active === url ? '' : active, rooms: rooms.filter((r) => r.url !== url) };
}

async function checkInBrowser(url, signal) {
  const res = await fetch(`${url}health`, { signal, cache: 'no-store', credentials: 'omit', redirect: 'error' });
  if (!res.ok) throw new Error(`The room returned HTTP ${res.status}. Check the address and try again.`);
  const health = await res.json().catch(() => null);
  if (health?.service !== 'agent-hub' || health.ok !== true) {
    throw new Error('That address did not return an Agent Hub room.');
  }
  return health.version ? String(health.version) : '';
}

// The browser health request can be aborted. A native pairing call cannot, so serialize
// updates to the native room and check ownership again before opening a URL.
export function createRoomConnection({ pin, check = checkInBrowser, timeout = 5000 }) {
  let current = null;
  let pins = Promise.resolve();

  function queuePin(url, attempt) {
    const pending = pins.then(() => {
      if (!attempt || attempt === current) return pin(url);
    });
    pins = pending.catch(() => {});
    return pending;
  }

  function cancel(clear = false) {
    const old = current;
    current = null;
    old?.controller.abort();
    if (clear || old?.pairing) queuePin(null);
  }

  async function connect(url, { direct = false, open, failed }) {
    cancel();
    const attempt = { controller: new AbortController(), pairing: false };
    current = attempt;
    const { signal } = attempt.controller;
    let version = '';
    try {
      if (!direct) {
        const timer = setTimeout(() => attempt.controller.abort(), timeout);
        try {
          version = await check(url, signal);
        } finally {
          clearTimeout(timer);
        }
      }
      if (current !== attempt) return;
      if (signal.aborted) throw new Error('Timed out.');
      attempt.pairing = true;
      await queuePin(url, attempt);
      if (current === attempt) open(version);
    } catch (err) {
      if (current !== attempt) return;
      if (attempt.pairing) {
        queuePin(null);
        failed('Could not open the room on this device. Try again.');
      } else if (signal.aborted) {
        failed('The room took too long to reply. Check your private network and try again.');
      } else if (check === checkInBrowser && err instanceof TypeError) {
        failed('Couldn’t check this room. Only open it if you recognize the address.', true);
      } else {
        failed(typeof err === 'string' ? err : err?.message || 'Could not connect to that room.');
      }
    } finally {
      if (current === attempt) current = null;
    }
  }

  return { cancel, connect };
}
