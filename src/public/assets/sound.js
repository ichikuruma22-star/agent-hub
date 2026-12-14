// Procedural Web Audio API micro-chimes (strict CSP safe; no-ops if muted or unavailable).
export const SOUND_STORAGE_KEY = 'ahub_sound';

let sharedCtx = null;
const lastPlayedByKind = new Map();
// Smart per-kind cooldowns so parallel agent swarms finishing together produce one crisp chime,
// never an incessant spam of overlapping audio notifications.
export const CUE_COOLDOWNS_MS = Object.freeze({
  done: 5000,
  mention: 2500,
  proposal: 1500,
  alert: 1500,
});
const MIN_CUE_INTERVAL_MS = 1500;

export function resetCueCooldowns() {
  lastPlayedByKind.clear();
}

// [freq, offset, dur, gain, type]
const CUE_PATTERNS = {
  mention: [[880, 0, 0.085, 0.045, 'sine'], [1318.51, 0.075, 0.12, 0.04, 'triangle']],
  proposal: [[523.25, 0, 0.09, 0.045, 'triangle'], [659.25, 0.08, 0.09, 0.045, 'triangle'], [783.99, 0.16, 0.16, 0.04, 'sine']],
  done: [[783.99, 0, 0.075, 0.038, 'sine'], [1046.5, 0.07, 0.11, 0.036, 'sine']],
  alert: [[698.46, 0, 0.09, 0.05, 'triangle'], [587.33, 0.105, 0.13, 0.045, 'triangle']],
};

function getAudioContext() {
  const Ctor = typeof globalThis !== 'undefined' && (globalThis.AudioContext || globalThis.webkitAudioContext);
  if (typeof Ctor !== 'function') return null;
  try {
    if (!sharedCtx) sharedCtx = new Ctor();
    if (sharedCtx.state === 'suspended') sharedCtx.resume?.().catch(() => {});
    return sharedCtx;
  } catch { return null; }
}

export const isSoundEnabled = (storage = globalThis.localStorage) => {
  try { return storage?.getItem?.(SOUND_STORAGE_KEY) === 'on'; } catch { return false; }
};

export function setSoundEnabled(enabled, storage = globalThis.localStorage) {
  const next = Boolean(enabled);
  try { storage?.setItem?.(SOUND_STORAGE_KEY, next ? 'on' : 'off'); } catch { /* ignore */ }
  return next;
}

export function playCue(kind = 'mention', { storage = globalThis.localStorage, force = false, now = Date.now() } = {}) {
  if (!force && !isSoundEnabled(storage)) return false;
  const key = Object.hasOwn(CUE_PATTERNS, kind) ? kind : 'mention';
  const nowMs = Number.isFinite(now) ? now : Date.now();
  const cooldown = force ? 0 : (CUE_COOLDOWNS_MS[key] ?? MIN_CUE_INTERVAL_MS);
  if (cooldown > 0 && nowMs - (lastPlayedByKind.get(key) ?? -Infinity) < cooldown) return false;
  const ctx = getAudioContext();
  if (typeof ctx?.createOscillator !== 'function' || typeof ctx?.createGain !== 'function') return false;
  try {
    const startBase = Number(ctx.currentTime || 0) + 0.005;
    for (const [freq, offset, dur, gain, type] of CUE_PATTERNS[key]) {
      const osc = ctx.createOscillator(), env = ctx.createGain(), t0 = startBase + offset, t1 = t0 + dur;
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0);
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(gain, t0 + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, t1);
      osc.connect(env);
      env.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t1 + 0.015);
    }
    lastPlayedByKind.set(key, nowMs);
    return true;
  } catch { return false; }
}
