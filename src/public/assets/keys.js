// Declarative cross-OS keyboard shortcut registry (mod+ normalization, context guards, input suppression).
const SHIFT_SYMBOLS = new Set('?!@#$%^&*()_+{}|:"<>~');
const KEY_ALIASES = {
  esc: 'escape', return: 'enter', space: ' ', spacebar: ' ',
  up: 'arrowup', down: 'arrowdown', left: 'arrowleft', right: 'arrowright', del: 'delete',
};
const MOD_MAP = {
  ctrl: 'ctrl', control: 'ctrl', meta: 'meta', cmd: 'meta', command: 'meta',
  alt: 'alt', opt: 'alt', option: 'alt', shift: 'shift',
};
const MOD_LABELS = [['ctrl', '⌃', 'Ctrl'], ['alt', '⌥', 'Alt'], ['shift', '⇧', 'Shift'], ['meta', '⌘', 'Meta']];

const detectMac = () => typeof navigator !== 'undefined' &&
  /mac|iphone|ipad|ipod/i.test(String(navigator.platform || navigator.userAgentData?.platform || navigator.userAgent || ''));

const isEditableElement = (el) => Boolean(
  el && (/^(INPUT|TEXTAREA|SELECT)$/i.test(el.tagName || '') || el.isContentEditable ||
    el.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]')),
);

export function parseKeyCombo(combo, isMac = detectMac()) {
  const raw = String(combo || '').trim();
  const parsed = { raw, ctrl: false, meta: false, alt: false, shift: false, key: '', isSingleKey: true };
  if (!raw) return parsed;
  const tokens = raw.match(/\+$|[^+]+/g) || [];
  for (let i = 0; i < tokens.length - 1; i++) {
    const t = tokens[i].trim().toLowerCase();
    if (t === 'mod') parsed[isMac ? 'meta' : 'ctrl'] = true;
    else if (MOD_MAP[t]) parsed[MOD_MAP[t]] = true;
  }
  const last = (tokens.at(-1) || '').trim().toLowerCase();
  parsed.key = KEY_ALIASES[last] ?? last;
  parsed.isSingleKey = !parsed.ctrl && !parsed.meta && !parsed.alt;
  return parsed;
}

export function formatKeyCombo(combo, isMac = detectMac()) {
  const p = parseKeyCombo(combo, isMac);
  if (!p.key) return String(combo || '');
  const keyDisp = p.key === ' ' ? 'Space' : p.key === 'escape' ? 'Esc' : p.key[0].toUpperCase() + p.key.slice(1);
  const mods = MOD_LABELS.filter(([k]) => p[k]).map(([, mac, pc]) => (isMac ? mac : pc));
  return isMac ? `${mods.join('')}${keyDisp}` : [...mods, keyDisp].join('+');
}

function matchesParsed(event, parsed) {
  if (!event || !parsed.key) return false;
  if (Boolean(event.ctrlKey) !== parsed.ctrl || Boolean(event.metaKey) !== parsed.meta || Boolean(event.altKey) !== parsed.alt) return false;
  if (parsed.shift ? !event.shiftKey : !SHIFT_SYMBOLS.has(parsed.key) && event.shiftKey) return false;
  const rawKey = String(event.key || '').toLowerCase();
  return (KEY_ALIASES[rawKey] ?? rawKey) === parsed.key ||
    (parsed.alt && /^[0-9]$/.test(parsed.key) && String(event.code || '') === `Digit${parsed.key}`);
}

export function createKeyRegistry(bindings = [], options = {}) {
  const isMac = typeof options.isMac === 'boolean' ? options.isMac : detectMac();
  const defaultTarget = options.target ?? (typeof document !== 'undefined' ? document : null);
  const normalized = (Array.isArray(bindings) ? bindings : [])
    .filter((b) => b?.combo && typeof b.run === 'function')
    .map((b, idx) => {
      const combos = Array.isArray(b.combo) ? b.combo : [b.combo];
      return {
        id: String(b.id || `key_${idx}`), combo: combos[0], combos,
        parsedCombos: combos.map((c) => parseKeyCombo(c, isMac)).filter((p) => p.key),
        label: String(b.label || b.id || combos[0]), category: String(b.category || 'General'),
        when: b.when, run: b.run, allowInInput: b.allowInInput,
      };
    })
    .filter((b) => b.parsedCombos.length > 0);

  let attachedTarget = null;
  function handleKeydown(event) {
    if (!event || event.defaultPrevented || event.isComposing) return false;
    const inInput = isEditableElement(event.target);
    for (const b of normalized) {
      const matched = b.parsedCombos.find((p) => matchesParsed(event, p));
      if (!matched) continue;
      if (inInput && (matched.isSingleKey ? b.allowInInput !== true : b.allowInInput === false)) continue;
      if (typeof b.when === 'function') {
        try { if (!b.when(event)) continue; } catch { continue; }
      } else if (b.when === false) continue;
      event.preventDefault?.();
      b.run(event);
      return true;
    }
    return false;
  }

  const detach = () => { attachedTarget?.removeEventListener?.('keydown', handleKeydown); attachedTarget = null; };
  function attach(target = defaultTarget) {
    const el = target || defaultTarget;
    if (!el?.addEventListener || attachedTarget === el) return;
    detach();
    el.addEventListener('keydown', handleKeydown);
    attachedTarget = el;
  }
  const listBindings = () => normalized.map((b) => ({
    id: b.id, combo: b.combo, displayCombo: formatKeyCombo(b.combo, isMac),
    label: b.label, category: b.category, allowInInput: Boolean(b.allowInInput),
  }));
  return { attach, detach, listBindings, handleKeydown };
}
