// Pure voice-first dictation helpers: Push-to-Talk key matching, pronunciation/vocab alias
// rewriting, spoken @agent routing, newline-safe draft splicing, and preference persistence.
export const VOICE_PREFS_KEY = 'ahub_voice_prefs_v1';
export const VOICE_MODES = Object.freeze(['ptt', 'toggle']);
export const VOICE_PTT_KEYS = Object.freeze(['Alt+V', 'Space', 'Ctrl+Shift+Space', 'Alt+Space']);
export const PTT_HOLD_THRESHOLD_MS = 280;

export const DEFAULT_VOICE_PREFS = Object.freeze({
  mode: 'ptt',
  pttKey: 'Alt+V',
  releaseToSend: false,
  autoRouteAgents: true,
  aliases: [],
});

const MAX_ALIASES = 50;
const WAKE_FILLERS = new Set(['hey', 'yo', 'ok', 'okay', 'hi', 'tell', 'ask', 'please']);
const ALL_PHRASES = new Set(['everyone', 'everybody', 'all agents', 'everyone here', 'both agents']);
const isWordChar = (ch) => Boolean(ch && /[A-Za-z0-9_]/.test(ch));

export function normalizeVoiceAliases(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const from = String(item.from ?? '').trim().slice(0, 60);
    const to = String(item.to ?? '').trim().slice(0, 60);
    const key = from.toLowerCase();
    if (!from || seen.has(key)) continue;
    seen.add(key);
    out.push({ from, to });
    if (out.length >= MAX_ALIASES) break;
  }
  return out;
}

export function parseAliasLines(text) {
  const rows = [];
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const sep = line.includes('->') ? '->' : line.includes('=>') ? '=>' : line.includes('=') ? '=' : null;
    if (!sep) continue;
    const idx = line.indexOf(sep);
    const from = line.slice(0, idx).trim();
    const to = line.slice(idx + sep.length).trim();
    if (from) rows.push({ from, to });
  }
  return normalizeVoiceAliases(rows);
}

export function formatAliasLines(aliases) {
  return normalizeVoiceAliases(aliases).map((a) => `${a.from} -> ${a.to}`).join('\n');
}

export function normalizeVoicePrefs(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const mode = VOICE_MODES.includes(obj.mode) ? obj.mode : DEFAULT_VOICE_PREFS.mode;
  const pttKey = VOICE_PTT_KEYS.includes(obj.pttKey) ? obj.pttKey : DEFAULT_VOICE_PREFS.pttKey;
  return {
    mode,
    pttKey,
    releaseToSend: Boolean(obj.releaseToSend),
    autoRouteAgents: obj.autoRouteAgents !== false,
    aliases: normalizeVoiceAliases(obj.aliases),
  };
}

export function loadVoicePrefs(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(VOICE_PREFS_KEY);
    if (!raw) return normalizeVoicePrefs(DEFAULT_VOICE_PREFS);
    return normalizeVoicePrefs(JSON.parse(raw));
  } catch {
    return normalizeVoicePrefs(DEFAULT_VOICE_PREFS);
  }
}

export function saveVoicePrefs(patch, storage = globalThis.localStorage) {
  const next = normalizeVoicePrefs({ ...loadVoicePrefs(storage), ...(patch || {}) });
  try { storage?.setItem?.(VOICE_PREFS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  return next;
}

function replacePhraseLiteral(text, from, to) {
  const needle = from.toLowerCase();
  if (!needle) return text;
  const startsWord = isWordChar(from[0]);
  const endsWord = isWordChar(from[from.length - 1]);
  const lower = text.toLowerCase();
  let out = '';
  let pos = 0;
  while (pos < text.length) {
    const idx = lower.indexOf(needle, pos);
    if (idx === -1) {
      out += text.slice(pos);
      break;
    }
    const prev = idx > 0 ? text[idx - 1] : '';
    const next = idx + needle.length < text.length ? text[idx + needle.length] : '';
    const leftOk = startsWord ? (!isWordChar(prev) && prev !== '@') : (!prev || /\s/.test(prev));
    const rightOk = endsWord ? !isWordChar(next) : (!next || /[\s.,!?;:]/.test(next));
    if (leftOk && rightOk) {
      out += text.slice(pos, idx) + to;
      pos = idx + needle.length;
    } else {
      out += text.slice(pos, idx + 1);
      pos = idx + 1;
    }
  }
  return out;
}

export function applyVoiceAliases(rawText, aliases = []) {
  let text = String(rawText ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const clean = normalizeVoiceAliases(aliases).sort((a, b) => b.from.length - a.from.length);
  for (const { from, to } of clean) {
    text = replacePhraseLiteral(text, from, to);
  }
  return text
    .replace(/\s+([.,!?;:])/g, '$1')
    .replace(/^[.,!?;:]+\s*/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function matchSpokenLead(work, spokenTarget) {
  const wLower = work.toLowerCase();
  const targetTokens = spokenTarget.toLowerCase().split(/[\s_-]+/).filter(Boolean);
  if (!targetTokens.length) return null;
  let i = 0;
  for (let t = 0; t < targetTokens.length; t++) {
    const tok = targetTokens[t];
    if (!wLower.startsWith(tok, i)) return null;
    i += tok.length;
    if (t < targetTokens.length - 1) {
      let sepCount = 0;
      while (i < work.length && /[\s_-]/.test(work[i])) { i += 1; sepCount += 1; }
      if (sepCount === 0) return null;
    }
  }
  if (i < work.length && (work[i] === ',' || work[i] === ':')) i += 1;
  let spaceCount = 0;
  while (i < work.length && /\s/.test(work[i])) { i += 1; spaceCount += 1; }
  if (spaceCount === 0 || i >= work.length) return null;
  return work.slice(i).trim();
}

export function routeSpokenAgentPrefix(text, agentHandles = []) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed || trimmed.startsWith('@') || trimmed.startsWith('/')) return trimmed;
  const handleMap = new Map();
  for (const h of Array.isArray(agentHandles) ? agentHandles : []) {
    const clean = String(h || '').replace(/^@/, '').trim().toLowerCase();
    if (clean && clean !== 'system' && clean !== 'human') handleMap.set(clean, clean);
  }

  let work = trimmed;
  const firstWordMatch = /^([A-Za-z]+)[,:]?\s+([\s\S]+)$/.exec(work);
  let hadWake = false;
  if (firstWordMatch && WAKE_FILLERS.has(firstWordMatch[1].toLowerCase())) {
    work = firstWordMatch[2].trim();
    hadWake = true;
  }

  // Handle "@agent" produced by an alias right after a spoken filler ("hey @astra fix ...")
  const aliasMention = /^(@[a-z0-9_-]+)[,:]?\s*([\s\S]*)$/i.exec(work);
  if (hadWake && aliasMention) {
    return aliasMention[2] ? `${aliasMention[1].toLowerCase()} ${aliasMention[2]}` : aliasMention[1].toLowerCase();
  }

  // Handle "everyone, ..." / "hey all agents ..."
  for (const phrase of ALL_PHRASES) {
    const rest = matchSpokenLead(work, phrase);
    if (rest) return `@all ${rest}`;
  }

  if (!handleMap.size) return trimmed;
  // Longest handle first so "claude-code" matches before "claude"
  const sortedHandles = [...handleMap.keys()].sort((a, b) => b.length - a.length);
  for (const handle of sortedHandles) {
    const rest = matchSpokenLead(work, handle);
    if (rest) return `@${handle} ${rest}`;
  }
  return trimmed;
}

export function applyVoicePostProcess(rawText, { aliases = [], agentHandles = [], autoRouteAgents = true } = {}) {
  const aliased = applyVoiceAliases(rawText, aliases);
  if (!aliased) return '';
  return autoRouteAgents ? routeSpokenAgentPrefix(aliased, agentHandles) : aliased;
}

/**
 * Splice a post-processed voice utterance onto a pre-existing composer draft without
 * mutating pre-existing newlines, pasted code, or already-typed text.
 */
export function composeVoiceDraft(baseDraft, rawUtterance, opts = {}) {
  const base = String(baseDraft ?? '');
  const added = applyVoicePostProcess(rawUtterance, opts);
  if (!added) return { value: base, added: '' };
  const sep = base && !/[\s\n]$/.test(base) ? ' ' : '';
  return { value: `${base}${sep}${added}`, added };
}

export function matchesPttKeyDown(event, pttKey = 'Alt+V', { isTypingInput = false } = {}) {
  if (!event || event.repeat) return false;
  const code = String(event.code || '');
  const key = String(event.key || '');
  if (pttKey === 'Alt+V') {
    return Boolean(event.altKey && !event.ctrlKey && !event.metaKey && (code === 'KeyV' || key.toLowerCase() === 'v'));
  }
  if (pttKey === 'Ctrl+Shift+Space') {
    return Boolean(event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && (code === 'Space' || key === ' '));
  }
  if (pttKey === 'Alt+Space') {
    return Boolean(event.altKey && !event.ctrlKey && !event.metaKey && (code === 'Space' || key === ' '));
  }
  if (pttKey === 'Space') {
    return Boolean(!isTypingInput && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (code === 'Space' || key === ' '));
  }
  return false;
}

export function matchesPttKeyUp(event, pttKey = 'Alt+V') {
  if (!event) return false;
  const code = String(event.code || '');
  const key = String(event.key || '');
  if (pttKey === 'Alt+V') return code === 'KeyV' || key.toLowerCase() === 'v' || key === 'Alt';
  if (pttKey === 'Ctrl+Shift+Space') return code === 'Space' || key === ' ' || key === 'Control' || key === 'Shift';
  if (pttKey === 'Alt+Space') return code === 'Space' || key === ' ' || key === 'Alt';
  if (pttKey === 'Space') return code === 'Space' || key === ' ';
  return false;
}
