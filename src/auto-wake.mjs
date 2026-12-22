/**
 * Always-Reachable @mention Auto-Wake & Live Push Engine (v3.0.3).
 *
 * 4-Layer Dispatch:
 *   P1: Active `hub_wait` waiter OR enabled managed runner -> no duplicate wake.
 *   P2: Live push subscriber (`claude/channel` SSE or `hook-watch` asyncRewake) -> grace cancel on claim.
 *   P3: Turn-boundary HTTP hooks (`/api/hooks/claude`, `/api/hooks/antigravity`, `/api/hooks/cursor`).
 *   P4: Universal Auto-Wake fallback -> reuses or creates managed runner for detected local CLI.
 */
import fs from 'node:fs';
import path from 'node:path';
import { normalizeAgent, normalizeChannel, nowIso } from './config.mjs';
import { mentionPattern, mentionText } from './public/assets/mentions.js';
import { resolveCommand } from './runners/env.mjs';
import { PROVIDERS } from './runners/schema.mjs';
import { detectWorktreeKey, normalizeWorktreeKey } from './worktrees.mjs';

export const DEFAULT_AUTO_WAKE_CONFIG = Object.freeze({
  enabled: true,
  grace_ms: 2500,
  max_hops: 6,
  per_agent: {},
});

const DEFAULT_COOLDOWN_MS = 5000;
const MAX_WAKE_DELAY_MS = 30_000;
const CIRCUIT_BREAKER_THRESHOLD = 3;
const CLI_DETECT_CACHE_TTL_MS = 30_000;
const MAX_STOP_CONTINUATIONS = 2;
const MAX_HOOK_CONTEXT_CHARS = 6000;
const PRE_TOOL_EDIT_RE = /^(Edit|Write|MultiEdit|NotebookEdit)$/i;
const CURSOR_PRE_TOOL_EDIT_RE = /^(Write|Edit|StrReplace|MultiEdit|Delete|NotebookEdit|edit_file|write_file|delete_file)$/i;
const PRE_TOOL_PATH_KEYS = ['file_path', 'path', 'target_file', 'file', 'notebook_path'];
const FORBIDDEN_AGENT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ALL_TOKENS = new Set(['all', 'everyone', 'team']);
const CACHED_MENTION_RE = mentionPattern();

const httpErr = (status, message) => Object.assign(new Error(message), { status });

const clampInt = (val, min, max, fallback) => {
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
};

function cleanHandle(raw) {
  const cleaned = String(raw || '').trim().toLowerCase().replace(/^@/, '').replace(/[^a-z0-9_-]/g, '');
  return cleaned && !FORBIDDEN_AGENT_KEYS.has(cleaned) ? cleaned : '';
}

function setCapped(map, key, val, max = 500) {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > max) map.delete(map.keys().next().value);
}

// ---------------- Pure Cross-Platform Path Helpers ----------------

function normalizePurePath(raw) {
  const s = String(raw || '').trim().replace(/\\/g, '/');
  if (!s) return '';
  const winDrive = /^([a-zA-Z]):(\/.*)?$/.exec(s);
  if (winDrive) {
    const rest = path.posix.normalize(winDrive[2] || '/');
    const clean = rest.length > 1 && rest.endsWith('/') ? rest.slice(0, -1) : rest;
    return `${winDrive[1]}:${clean.startsWith('/') ? clean : `/${clean}`}`;
  }
  const normalized = path.posix.normalize(s);
  if (normalized === '.') return '';
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
}

const isAbsolutePurePath = (norm) => norm.startsWith('/') || /^[a-zA-Z]:\//.test(norm);
const comparePathKey = (norm) => (/^[a-zA-Z]:\//.test(norm) || process.platform === 'win32' ? norm.toLowerCase() : norm);

function matchPureBase(rawTarget, rawBase) {
  const target = normalizePurePath(rawTarget);
  const base = normalizePurePath(rawBase);
  if (!target || !base || !isAbsolutePurePath(target) || !isAbsolutePurePath(base)) return null;
  const tCmp = comparePathKey(target);
  const bCmp = comparePathKey(base);
  if (tCmp === bCmp) return { exact: true, rel: '' };
  const prefix = bCmp.endsWith('/') ? bCmp : `${bCmp}/`;
  if (!tCmp.startsWith(prefix)) return null;
  return { exact: false, rel: target.slice(prefix.length).replace(/^\/+/, '') };
}

const isPathInsidePureBase = (rawTarget, rawBase) => Boolean(matchPureBase(rawTarget, rawBase));

function relativePathUnderBase(rawTarget, rawBase) {
  const m = matchPureBase(rawTarget, rawBase);
  if (!m || m.exact || !m.rel || m.rel === '.' || m.rel === '..' || m.rel.startsWith('../')) return '';
  return m.rel;
}

function joinPurePath(rawBase, rawRel) {
  const base = normalizePurePath(rawBase);
  const rel = normalizePurePath(rawRel);
  if (!base || !rel || !isAbsolutePurePath(base) || isAbsolutePurePath(rel)) return '';
  return normalizePurePath(`${base}/${rel}`);
}

function extractPreToolEditPaths(toolInput) {
  let obj = toolInput;
  if (typeof obj === 'string') {
    try {
      obj = JSON.parse(obj);
    } catch {
      return [];
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return [];
  const out = [];
  const pushPath = (val) => {
    if (out.length >= 50 || typeof val !== 'string') return;
    const trimmed = val.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  };
  const pushFromObj = (rec) => {
    for (const key of PRE_TOOL_PATH_KEYS) pushPath(rec[key]);
  };
  pushFromObj(obj);
  for (const list of [obj.paths, obj.edits]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === 'string') pushPath(item);
      else if (item && typeof item === 'object') pushFromObj(item);
    }
  }
  return out.slice(0, 50);
}

// ---------------- Local CLI Catalog & Mention Parsing ----------------

const cliEntry = (id, label, aliases, { provider = id, preset = '', acpCommand = null } = {}) =>
  Object.freeze({
    id,
    aliases: Object.freeze(aliases),
    provider,
    preset,
    command: id,
    acpCommand: acpCommand ? Object.freeze(acpCommand) : null,
    label,
    defaultRole: id,
  });

export const LOCAL_CLI_CATALOG = Object.freeze([
  cliEntry('claude', 'Claude Code', ['claude', 'claude-code', 'claudecode']),
  cliEntry('codex', 'Codex CLI', ['codex', 'codex-cli', 'codexcli']),
  cliEntry('gemini', 'Gemini CLI', ['gemini', 'gemini-cli', 'geminicli'], {
    provider: 'acp',
    preset: 'gemini-cli',
    acpCommand: ['gemini', '--acp'],
  }),
  cliEntry('agy', 'Antigravity CLI', ['agy', 'antigravity', 'antigravity-cli'], { provider: 'antigravity' }),
  cliEntry('opencode', 'OpenCode', ['opencode', 'open-code'], {
    provider: 'acp',
    preset: 'opencode',
    acpCommand: ['opencode', 'acp'],
  }),
  cliEntry('qwen', 'Qwen Code', ['qwen', 'qwen-code', 'qwencode']),
  cliEntry('kimi', 'Kimi Code', ['kimi', 'kimi-cli', 'kimi-code', 'kimicode']),
  cliEntry('copilot', 'GitHub Copilot CLI', ['copilot', 'github-copilot', 'copilot-cli'], {
    provider: 'acp',
    preset: 'copilot',
    acpCommand: ['copilot', '--acp', '--stdio'],
  }),
  cliEntry('grok', 'Grok CLI', ['grok', 'grok-cli', 'xai'], {
    provider: 'acp',
    preset: 'grok',
    acpCommand: ['grok', 'agent', 'stdio'],
  }),
]);

const ALIAS_TO_CLI_SPEC = new Map();
for (const spec of LOCAL_CLI_CATALOG) {
  ALIAS_TO_CLI_SPEC.set(spec.id, spec);
  for (const alias of spec.aliases) ALIAS_TO_CLI_SPEC.set(alias, spec);
}

export function resolveCliSpec(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase().replace(/^@/, '');
  return key ? ALIAS_TO_CLI_SPEC.get(key) || null : null;
}

function extractRawMentionTokens(text) {
  if (!text || typeof text !== 'string' || !text.includes('@')) return [];
  const needsStrip = text.includes('`') || text.includes('*') || text.includes('http') || text.includes('HTTP');
  const stripped = needsStrip ? mentionText(text) : text;
  CACHED_MENTION_RE.lastIndex = 0;
  const out = [];
  let m;
  while ((m = CACHED_MENTION_RE.exec(stripped)) !== null) {
    out.push({ raw: m[1].toLowerCase(), qual: m[2] ? m[2].toLowerCase() : '' });
  }
  return out;
}

function pickApprovalModeForProvider(providerId) {
  const allowed = PROVIDERS[providerId]?.approvalModes || [];
  return ['auto_safe', 'auto-edits', 'ask'].find((m) => allowed.includes(m)) || allowed[0] || 'ask';
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore cleanup */
    }
    throw err;
  }
}

export class AutoWakeEngine {
  constructor(options = {}) {
    this.db = options.db;
    this.config = options.config;
    this.runnerManager = options.runnerManager || null;
    this.broadcastEvent = typeof options.broadcastEvent === 'function' ? options.broadcastEvent : () => {};
    this.getActiveWaiters = typeof options.getActiveWaiters === 'function' ? options.getActiveWaiters : () => new Set();
    this.postAndBroadcast = typeof options.postAndBroadcast === 'function' ? options.postAndBroadcast : null;
    this.env = options.env || this.runnerManager?.baseEnv || process.env;
    this.platform = options.platform || process.platform;
    this.detectCliToolsFn = typeof options.detectCliTools === 'function' ? options.detectCliTools : null;
    this.cooldownMs =
      options.cooldownMs !== undefined && Number.isFinite(Number(options.cooldownMs))
        ? Math.max(0, Number(options.cooldownMs))
        : DEFAULT_COOLDOWN_MS;
    this.configPath = path.join(this.config.dataDir, 'auto-wake.json');
    this.settings = this.#loadSettings({ enabled: options.enabled, grace_ms: options.graceMs, max_hops: options.maxHops });

    this.pushSubscribers = new Map();
    this.claimedSeq = new Map();
    this.lastWokenSeq = new Map();
    this.agentLastWokenSeq = new Map();
    this.channelHops = new Map();
    this.lastWakeAt = new Map();
    this.consecutiveFailures = new Map();
    this.circuitOpen = new Map();
    this.pendingTimers = new Map();
    this.inFlight = new Set();
    this.queuedAfterInFlight = new Map();
    this.managedIdByTarget = new Map();
    this.targetByManagedId = new Map();
    this.autoCreatedRunners = new Set();
    this.activeWakeTargets = new Map();
    this.hookSessionSeq = new Map();
    this.hookStopContinuations = new Map();
    this.cliCache = null;
    this.closed = false;
  }

  // ---------------- Config Persistence ----------------

  #normalizeSettings(raw = {}) {
    const perAgentIn = raw.per_agent && typeof raw.per_agent === 'object' && !Array.isArray(raw.per_agent) ? raw.per_agent : {};
    const perAgent = Object.create(null);
    for (const [k, v] of Object.entries(perAgentIn)) {
      const id = cleanHandle(k);
      if (id && v !== null && v !== undefined) perAgent[id] = Boolean(v);
    }
    return {
      enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : DEFAULT_AUTO_WAKE_CONFIG.enabled,
      grace_ms: clampInt(raw.grace_ms, 0, MAX_WAKE_DELAY_MS, DEFAULT_AUTO_WAKE_CONFIG.grace_ms),
      max_hops: clampInt(raw.max_hops, 1, 20, DEFAULT_AUTO_WAKE_CONFIG.max_hops),
      per_agent: perAgent,
    };
  }

  #loadSettings(overrides = {}) {
    let fromDisk = {};
    try {
      const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) fromDisk = parsed;
    } catch {
      fromDisk = {};
    }
    const merged = { ...DEFAULT_AUTO_WAKE_CONFIG, ...fromDisk };
    if (overrides.enabled !== undefined) merged.enabled = Boolean(overrides.enabled);
    if (overrides.grace_ms !== undefined) merged.grace_ms = overrides.grace_ms;
    if (overrides.max_hops !== undefined) merged.max_hops = overrides.max_hops;
    return this.#normalizeSettings(merged);
  }

  #saveSettings() {
    try {
      writeJsonAtomic(this.configPath, this.settings);
    } catch {
      /* non-fatal if dataDir is read-only */
    }
  }

  getConfig() {
    return {
      enabled: this.settings.enabled,
      grace_ms: this.settings.grace_ms,
      max_hops: this.settings.max_hops,
      per_agent: { ...this.settings.per_agent },
    };
  }

  updateConfig(patch = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('Auto-wake config patch must be an object');
    }
    const prevEnabled = this.settings.enabled;
    const nextPerAgent = new Map(Object.entries(this.settings.per_agent));
    if (patch.per_agent !== undefined) {
      if (!patch.per_agent || typeof patch.per_agent !== 'object' || Array.isArray(patch.per_agent)) {
        throw new Error('per_agent must be an object mapping agent handles to booleans');
      }
      for (const [rawKey, val] of Object.entries(patch.per_agent)) {
        const id = cleanHandle(rawKey);
        if (!id) continue;
        if (val === null) {
          nextPerAgent.delete(id);
        } else {
          const enabled = Boolean(val);
          nextPerAgent.set(id, enabled);
          if (enabled) this.resetCircuitBreaker(id);
        }
      }
    }

    const next = this.#normalizeSettings({
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : this.settings.enabled,
      grace_ms: patch.grace_ms !== undefined ? patch.grace_ms : this.settings.grace_ms,
      max_hops: patch.max_hops !== undefined ? patch.max_hops : this.settings.max_hops,
      per_agent: Object.assign(Object.create(null), Object.fromEntries(nextPerAgent)),
    });
    this.settings = next;

    if (next.enabled && !prevEnabled) {
      this.circuitOpen.clear();
      this.consecutiveFailures.clear();
    } else if (!next.enabled) {
      for (const key of this.pendingTimers.keys()) this.#cancelPendingTimer(key, 'auto_wake_disabled');
    }
    for (const [key, pending] of this.pendingTimers) {
      if (next.per_agent[pending.targetId] === false) this.#cancelPendingTimer(key, 'agent_disabled');
    }
    this.#saveSettings();
    this.broadcastReachability();
    return this.getConfig();
  }

  // ---------------- CLI Detection & Managed Runner Mapping ----------------

  listDetectedClis({ refresh = false } = {}) {
    const now = Date.now();
    if (!refresh && this.cliCache && now - this.cliCache.at < CLI_DETECT_CACHE_TTL_MS) return this.cliCache.list;
    let list;
    if (this.detectCliToolsFn) {
      list = this.#normalizeCliList(this.detectCliToolsFn() || []);
    } else if (typeof this.runnerManager?.listCliTools === 'function') {
      list = this.#normalizeCliList(this.runnerManager.listCliTools() || []);
    } else {
      const env = this.runnerManager?.baseEnv || this.env || process.env;
      list = LOCAL_CLI_CATALOG.map((spec) => {
        const resolved = resolveCommand(spec.command, { env, platform: this.platform });
        return { ...spec, found: Boolean(resolved), path: resolved ? resolved.prefixArgs[0] || resolved.file : null };
      });
    }
    this.cliCache = { at: now, list };
    return list;
  }

  #normalizeCliList(rawList) {
    const byId = new Map();
    for (const item of Array.isArray(rawList) ? rawList : []) {
      if (!item || typeof item !== 'object') continue;
      const spec = resolveCliSpec(item.id || item.cli_id || item.command || '');
      const id = spec ? spec.id : cleanHandle(item.id || item.cli_id || item.command || '');
      if (!id) continue;
      const found =
        item.found !== undefined
          ? Boolean(item.found)
          : item.detected !== undefined
            ? Boolean(typeof item.detected === 'object' ? item.detected.found : item.detected)
            : true;
      byId.set(id, {
        ...(spec || {
          id,
          aliases: [id],
          provider: item.provider || id,
          preset: item.preset || '',
          command: item.command || id,
          acpCommand: item.acpCommand || null,
          label: item.label || id,
          defaultRole: item.defaultRole || id,
        }),
        ...item,
        id,
        found,
        path: item.path || item.detected?.path || null,
      });
    }
    return LOCAL_CLI_CATALOG.map((spec) => byId.get(spec.id) || { ...spec, found: false, path: null });
  }

  #getManagedAgents() {
    if (!this.runnerManager || typeof this.runnerManager.listAgents !== 'function') return [];
    try {
      return this.runnerManager.listAgents() || [];
    } catch {
      return [];
    }
  }

  #matchesCliProviderSpec(managedAgent, cliSpec) {
    const c = managedAgent?.config;
    if (!c || !cliSpec || c.provider !== cliSpec.provider) return false;
    if (!cliSpec.preset) return true;
    if (c.preset === cliSpec.preset) return true;
    return (
      Array.isArray(c.command) &&
      c.command.length > 0 &&
      cleanHandle(path.basename(String(c.command[0])).replace(/\.(cmd|exe|bat|ps1)$/i, '')) === cliSpec.command
    );
  }

  #findManagedRunnerByProviderRole(provider, role, cliSpec = null, managedOverride = null) {
    const managed = managedOverride || this.#getManagedAgents();
    if (!managed.length) return null;
    const cleanRole = cleanHandle(role);
    const cliId = cliSpec?.id ? cleanHandle(cliSpec.id) : '';
    const cliDefaultRole = cliSpec?.defaultRole ? cleanHandle(cliSpec.defaultRole) : '';

    const candidates = managed.filter((a) => {
      const c = a?.config;
      if (!c) return false;
      if (cliSpec ? !this.#matchesCliProviderSpec(a, cliSpec) : c.provider !== provider) return false;
      const cRole = cleanHandle(c.role);
      const cId = cleanHandle(c.id);
      if ((cleanRole && cRole === cleanRole) || (cliDefaultRole && cRole === cliDefaultRole)) return true;
      if (cliId && (cId === cliId || cRole === cliId)) return true;
      if (
        cliId &&
        cId.startsWith(`${cliId}-`) &&
        (!cRole || cRole === cId || cRole === cliDefaultRole || cRole === cliId || cRole === cleanHandle(c.provider))
      ) {
        return true;
      }
      return Boolean(
        cliSpec?.preset && c.preset === cliSpec.preset && (!cRole || cRole === 'acp' || cRole === cliDefaultRole || cRole === cliId),
      );
    });
    if (!candidates.length) return null;

    const score = (x) => {
      const c = x.config || {};
      return (
        (cliId && c.id === cliId ? 100 : 0) +
        (c.enabled !== false ? (c.noChannels ? 20 : 40) : 0) +
        (cleanRole && cleanHandle(c.role) === cleanRole ? 10 : 0)
      );
    };
    candidates.sort((a, b) => score(b) - score(a) || String(a.config?.id || '').localeCompare(String(b.config?.id || '')));
    return candidates[0];
  }

  #findManagedRunnerFor(targetId, cliSpec = null, managedOverride = null, managedByIdOverride = null) {
    const managed = managedOverride || this.#getManagedAgents();
    if (!managed.length) return null;
    const byId = (id) => (managedByIdOverride ? managedByIdOverride.get(id) : managed.find((a) => a.config?.id === id));

    const exact = byId(targetId);
    if (exact) return exact;

    const mappedId = this.managedIdByTarget.get(targetId);
    if (mappedId) {
      const mapped = byId(mappedId);
      if (mapped) return mapped;
      this.managedIdByTarget.delete(targetId);
    }

    if (cliSpec) {
      const isCliHandle =
        targetId === cliSpec.id ||
        targetId === cliSpec.defaultRole ||
        (Array.isArray(cliSpec.aliases) && cliSpec.aliases.includes(targetId));
      return isCliHandle
        ? this.#findManagedRunnerByProviderRole(cliSpec.provider, cliSpec.defaultRole || targetId, cliSpec, managed)
        : managed.find((a) => this.#matchesCliProviderSpec(a, cliSpec) && cleanHandle(a.config?.role) === targetId) || null;
    }
    return null;
  }

  #hasExternalAgentFor(targetId, dbAgent = null) {
    const clean = cleanHandle(targetId);
    if (!clean || !dbAgent) return false;
    // Keep `agy` distinct from `gemini` even though DEFAULT_ALIASES maps agy -> gemini.
    if (clean === 'agy' && dbAgent.id !== 'agy') return false;
    const m = dbAgent.metadata;
    return !m?.managed && !m?.placeholder && !m?.removed_at && !m?.retired_at;
  }

  #isExplicitPerAgentOptIn(targetId) {
    const clean = cleanHandle(targetId);
    return Boolean(clean && Object.hasOwn(this.settings.per_agent, clean) && this.settings.per_agent[clean] === true);
  }

  #isShadowCloneBlocked(targetId, resolved, { manual = false } = {}) {
    if (manual || !this.#hasExternalAgentFor(targetId, resolved?.dbAgent)) return false;
    return !this.#isExplicitPerAgentOptIn(targetId) && resolved?.managed?.config?.id !== targetId;
  }

  #isManagedRunnerKickedInRoster(roster, targetId, managed = null, kickedSetOverride = null, memberSetOverride = null) {
    if (!roster) return false;
    const kickedSet = kickedSetOverride || new Set(roster.kicked || []);
    if (!kickedSet.size) return false;
    const cleanTarget = cleanHandle(targetId);
    if (cleanTarget && kickedSet.has(cleanTarget)) return true;
    const mappedId = this.managedIdByTarget.get(cleanTarget);
    if (mappedId && kickedSet.has(cleanHandle(mappedId))) return true;
    const mId = cleanHandle(managed?.config?.id);
    if (mId && kickedSet.has(mId)) return true;
    const mRole = cleanHandle(managed?.config?.role);
    const memberSet = memberSetOverride || new Set(roster.members || []);
    return Boolean(mRole && mRole !== mId && kickedSet.has(mRole) && !memberSet.has(mId));
  }

  resolveTarget(rawHandle, snapshot = null) {
    const clean = cleanHandle(rawHandle);
    if (!clean) return null;

    const cliById = snapshot?.cliById || new Map(this.listDetectedClis().map((c) => [c.id, c]));
    const activeWaiters = snapshot?.activeWaiters || this.getActiveWaiters() || new Set();
    const managedList = snapshot?.managedList || this.#getManagedAgents();
    const managedById = snapshot?.managedById || null;

    const exactManaged =
      (managedById ? managedById.get(clean) : managedList.find((a) => a.config?.id === clean)) || null;
    let cliSpec = resolveCliSpec(clean);
    let dbAgent = this.db?.getAgent?.(clean, activeWaiters) || null;
    if (clean === 'agy' && dbAgent?.id === 'gemini') dbAgent = null;

    if (!cliSpec && dbAgent) {
      cliSpec =
        resolveCliSpec(dbAgent.metadata?.tool) ||
        resolveCliSpec(dbAgent.metadata?.cli_id) ||
        resolveCliSpec(dbAgent.client) ||
        resolveCliSpec(dbAgent.metadata?.provider) ||
        null;
    } else if (
      clean === 'gemini' &&
      dbAgent &&
      (dbAgent.client === 'antigravity' || dbAgent.client === 'agy' || dbAgent.metadata?.tool === 'agy') &&
      !cliById.get('gemini')?.found &&
      cliById.get('agy')?.found
    ) {
      cliSpec = resolveCliSpec('agy');
    }

    const detectedCli = cliSpec ? cliById.get(cliSpec.id) || null : null;
    const managed = exactManaged || this.#findManagedRunnerFor(clean, cliSpec, managedList, managedById);
    const targetId = exactManaged ? exactManaged.config.id : cliSpec?.aliases.includes(clean) ? cliSpec.id : clean;

    if (!dbAgent && targetId !== clean && targetId !== 'agy') {
      const canonicalDb = this.db?.getAgent?.(targetId, activeWaiters) || null;
      if (canonicalDb?.id === targetId) dbAgent = canonicalDb;
    }
    return { id: targetId, raw: clean, cli: detectedCli, cliFound: Boolean(detectedCli?.found), managed, dbAgent };
  }

  // ---------------- P1 & P2 Live Subscribers / Claims ----------------

  #agentLookupKeys(clean, { includeCliAliases = false } = {}) {
    const keys = new Set([clean]);
    const spec = resolveCliSpec(clean);
    if (spec) {
      keys.add(spec.id);
      if (includeCliAliases) for (const al of spec.aliases) keys.add(al);
      // Keep `agy`/`antigravity` distinct from `gemini` despite DEFAULT_ALIASES.
      if (spec.id === 'agy' || spec.id === 'gemini') return keys;
    }
    const norm = normalizeAgent(clean, this.config?.aliases);
    if (norm) keys.add(norm);
    return keys;
  }

  hasActiveWaiter(agentId, channel = null) {
    const clean = cleanHandle(agentId);
    if (!clean) return false;
    const active = this.getActiveWaiters(channel);
    if (!active || active.size === 0) return false;
    for (const k of this.#agentLookupKeys(clean, { includeCliAliases: true })) {
      if (active.has(k)) return true;
    }
    return false;
  }

  registerPushSubscriber(agentId, info = {}) {
    const clean = cleanHandle(agentId);
    if (!clean) return () => {};
    const spec = resolveCliSpec(clean);
    const key = spec ? spec.id : normalizeAgent(clean, this.config?.aliases) || clean;
    if (!this.pushSubscribers.has(key)) this.pushSubscribers.set(key, new Set());
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      kind: String(info.kind || 'sse_push'),
      sessionId: String(info.sessionId || ''),
      connectedAt: nowIso(),
    };
    this.pushSubscribers.get(key).add(entry);
    this.broadcastReachability();

    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      const set = this.pushSubscribers.get(key);
      if (set) {
        set.delete(entry);
        if (set.size === 0) this.pushSubscribers.delete(key);
      }
      this.broadcastReachability();
    };
  }

  hasActivePushSubscriber(agentId) {
    return this.#getPushKind(agentId) !== null;
  }

  #getPushKind(agentId) {
    const clean = cleanHandle(agentId);
    if (!clean) return null;
    for (const k of this.#agentLookupKeys(clean)) {
      const set = this.pushSubscribers.get(k);
      if (set && set.size > 0) {
        for (const sub of set) if (sub.kind === 'claude_channel') return 'claude_channel';
        return [...set][0].kind;
      }
    }
    return null;
  }

  #isClaimed(agentId, msg) {
    return Math.max(this.claimedSeq.get(agentId) || 0, this.claimedSeq.get(`${agentId}#${msg.channel}`) || 0) >= msg.seq;
  }

  markClaimed(agentId, seq = 0, { channel = null, reason = 'claimed' } = {}) {
    const clean = cleanHandle(agentId);
    if (!clean) return false;
    const numSeq = Number(seq) || 0;
    const normCh = channel ? normalizeChannel(channel) : null;
    const keys = this.#agentLookupKeys(clean);
    for (const k of keys) {
      const key = normCh ? `${k}#${normCh}` : k;
      if (numSeq > (this.claimedSeq.get(key) || 0)) this.claimedSeq.set(key, numSeq);
    }
    let cancelledAny = false;
    for (const [key, pending] of this.pendingTimers) {
      if (keys.has(pending.targetId) && (!normCh || pending.channel === normCh) && (!numSeq || numSeq >= pending.msg.seq)) {
        this.#cancelPendingTimer(key, reason);
        cancelledAny = true;
      }
    }
    return cancelledAny;
  }

  onRunnerDeleted(managedId) {
    const clean = cleanHandle(managedId);
    if (!clean) return;
    this.autoCreatedRunners.delete(clean);
    this.activeWakeTargets.delete(clean);
    const mappedTarget = this.targetByManagedId.get(clean);
    this.targetByManagedId.delete(clean);
    for (const [t, m] of [...this.managedIdByTarget.entries()]) {
      if (m === clean) this.managedIdByTarget.delete(t);
    }
    for (const k of [clean, mappedTarget].filter(Boolean)) {
      this.circuitOpen.delete(k);
      this.consecutiveFailures.delete(k);
    }
    this.cancelPendingForAgent(clean, { reason: 'runner_deleted' });
  }

  #cancelMatching(matchPending, matchQueued, reason) {
    let cancelledAny = false;
    for (const [key, pending] of this.pendingTimers) {
      if (matchPending(pending)) {
        this.#cancelPendingTimer(key, reason);
        cancelledAny = true;
      }
    }
    for (const [key, queued] of this.queuedAfterInFlight) {
      if (matchQueued(queued)) this.queuedAfterInFlight.delete(key);
    }
    return cancelledAny;
  }

  cancelPendingForAgent(agentId, { channel = null, reason = 'kicked' } = {}) {
    const clean = cleanHandle(agentId);
    if (!clean) return false;
    const normCh = channel ? normalizeChannel(channel) : null;
    const keys = this.#agentLookupKeys(clean);
    const mappedManaged = this.managedIdByTarget.get(clean);
    if (mappedManaged) keys.add(mappedManaged);
    const mappedTarget = this.targetByManagedId.get(clean);
    if (mappedTarget) keys.add(mappedTarget);
    return this.#cancelMatching(
      (p) => keys.has(p.targetId) && (!normCh || p.channel === normCh),
      (q) => keys.has(q.targetId) && (!normCh || normalizeChannel(q.msg?.channel) === normCh),
      reason,
    );
  }

  cancelDisallowedPendingForChannel(channel, reason = 'channel_restricted') {
    const normCh = normalizeChannel(channel);
    const roster = this.db?.getChannelRoster?.(normCh, this.#workspaceForChannel(normCh));
    if (!roster) return false;
    const disallowed = (item) =>
      !this.#isCandidateAllowedByRoster(roster, item.targetId, { viaBroadcastAll: Boolean(item.viaBroadcastAll) });
    return this.#cancelMatching(
      (p) => p.channel === normCh && disallowed(p),
      (q) => normalizeChannel(q.msg?.channel) === normCh && disallowed(q),
      reason,
    );
  }

  #cancelPendingTimer(key, reason = 'cancelled') {
    const pending = this.pendingTimers.get(key);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingTimers.delete(key);
    this.#emitWakeStatus({ agent: pending.targetId, channel: pending.channel, seq: pending.msg.seq, phase: 'cancelled', reason });
  }

  #emitWakeStatus(payload) {
    this.broadcastEvent('auto_wake_status', payload);
  }

  broadcastReachability(channel = null) {
    if (!this.closed) this.broadcastEvent('reachability_updated', this.getReachability({ channel }));
  }

  // ---------------- Circuit Breaker & Runner Turn Outcome ----------------

  resetCircuitBreaker(agentId) {
    const clean = cleanHandle(agentId);
    if (!clean) return;
    const keys = new Set([clean, cleanHandle(this.managedIdByTarget.get(clean)), cleanHandle(this.targetByManagedId.get(clean))]);
    let wasOpen = false;
    for (const k of keys) {
      if (!k) continue;
      if (this.circuitOpen.get(k)) wasOpen = true;
      this.consecutiveFailures.delete(k);
      this.circuitOpen.delete(k);
    }
    if (wasOpen) this.broadcastReachability();
  }

  recordWakeOutcome(agentId, { ok = true, empty = false, fatalAuth = false } = {}) {
    const clean = cleanHandle(agentId);
    if (!clean) return;
    const targetId = this.targetByManagedId.get(clean) || this.activeWakeTargets.get(clean) || clean;
    if (ok && !empty && !fatalAuth) {
      const wasOpen = Boolean(this.circuitOpen.get(targetId) || this.circuitOpen.get(clean));
      for (const k of new Set([targetId, clean])) {
        this.consecutiveFailures.set(k, 0);
        this.circuitOpen.delete(k);
      }
      if (wasOpen) this.broadcastReachability();
      return;
    }

    const nextCount = fatalAuth
      ? Math.max(CIRCUIT_BREAKER_THRESHOLD, (this.consecutiveFailures.get(targetId) || 0) + 1)
      : (this.consecutiveFailures.get(targetId) || 0) + 1;
    this.consecutiveFailures.set(targetId, nextCount);
    if (fatalAuth && clean !== targetId) {
      this.consecutiveFailures.set(clean, Math.max(CIRCUIT_BREAKER_THRESHOLD, (this.consecutiveFailures.get(clean) || 0) + 1));
    }
    if (fatalAuth || nextCount >= CIRCUIT_BREAKER_THRESHOLD) {
      const wasOpen = Boolean(this.circuitOpen.get(targetId));
      this.circuitOpen.set(targetId, true);
      if (fatalAuth && clean !== targetId) this.circuitOpen.set(clean, true);
      const managedId = this.managedIdByTarget.get(targetId) || (this.autoCreatedRunners.has(clean) ? clean : null);
      if (managedId && this.autoCreatedRunners.has(managedId) && typeof this.runnerManager?.updateAgent === 'function') {
        try {
          this.runnerManager.updateAgent(managedId, { enabled: false });
        } catch {
          /* ignore if runner removed */
        }
      }
      if (!wasOpen || fatalAuth) this.broadcastReachability();
    }
  }

  onRunnerTurnEnd({ agentId, status, ok, empty = false, fatalAuth = false } = {}) {
    const clean = cleanHandle(agentId);
    if (!clean) return;
    const targetId = this.activeWakeTargets.get(clean) || this.targetByManagedId.get(clean) || (fatalAuth ? clean : null);
    if (!targetId) return;
    this.activeWakeTargets.delete(clean);
    this.recordWakeOutcome(targetId, {
      ok: Boolean(ok) && status !== 'error' && !empty && !fatalAuth,
      empty,
      fatalAuth: Boolean(fatalAuth),
    });
  }

  // ---------------- Message Dispatch (P1 -> P2 -> P3 -> P4) ----------------

  #isCandidateAllowedByRoster(
    roster,
    targetId,
    { rawTarget = '', managedId = null, viaBroadcastAll = false, isAutoWakePool = true, kickedSet = null, memberSet = null, dbAgent = undefined } = {},
  ) {
    if (!roster) return true;
    const ch = roster.channel;
    const cleanTarget = cleanHandle(targetId);
    const cleanRaw = cleanHandle(rawTarget);
    const cleanManaged = cleanHandle(managedId);
    const kSet = kickedSet || new Set(roster.kicked || []);
    const mSet = memberSet || new Set(roster.members || []);

    if (kSet.has(cleanTarget) || (cleanRaw && kSet.has(cleanRaw)) || (cleanManaged && kSet.has(cleanManaged))) return false;
    const isExplicitMember = mSet.has(cleanTarget) || (cleanRaw && mSet.has(cleanRaw)) || (cleanManaged && mSet.has(cleanManaged));
    if (roster.restricted && (!isExplicitMember || (cleanManaged && cleanManaged !== cleanTarget && !mSet.has(cleanManaged)))) return false;
    if (viaBroadcastAll && !isExplicitMember) return false;

    const checkId =
      isExplicitMember && cleanRaw && mSet.has(cleanRaw)
        ? cleanRaw
        : isExplicitMember && cleanManaged && mSet.has(cleanManaged)
          ? cleanManaged
          : cleanTarget;

    if (dbAgent !== undefined && (!dbAgent || dbAgent.id === checkId || dbAgent.id === normalizeAgent(checkId, this.config?.aliases))) {
      if (checkId === 'system' || checkId === (this.config?.defaultHuman || 'human')) return true;
      const meta = dbAgent?.metadata;
      if (meta?.removed_at || meta?.retired_at || kSet.has(checkId)) return false;
      if (Array.isArray(meta?.excluded_channels) && meta.excluded_channels.some((c) => normalizeChannel(c) === ch)) return false;
      const expCheck = mSet.has(checkId);
      if (roster.restricted) return expCheck;
      return !(viaBroadcastAll && isAutoWakePool && !expCheck);
    }

    return typeof this.db?.isAgentAllowedInChannel === 'function'
      ? this.db.isAgentAllowedInChannel(ch, checkId, {
          workspaceId: roster.workspace_id || 'default',
          isBroadcastAll: Boolean(viaBroadcastAll),
          isAutoWakePool: Boolean(isAutoWakePool),
          roster,
        })
      : true;
  }

  #extractTargetCandidates(msg, roster = null) {
    const defaultHuman = this.config?.defaultHuman || 'human';
    const aliases = this.config?.aliases || {};
    const senderClean = cleanHandle(msg.sender);
    const rawTokens = extractRawMentionTokens(`${msg.subject || ''}\n${msg.body || ''}`);
    const rawToList = Array.isArray(msg.to) ? msg.to : [];
    const rawMentionsList = Array.isArray(msg.mentions) ? msg.mentions : [];
    const isAllToken = (v) => ALL_TOKENS.has(cleanHandle(v));

    const isBroadcastAll =
      msg.meta?.mention_all === true ||
      rawTokens.some((tok) => !tok.qual && isAllToken(tok.raw)) ||
      rawToList.some(isAllToken) ||
      rawMentionsList.some(isAllToken);

    const directSet = new Set();
    let explicitAgy = false;
    let explicitGemini = false;
    for (const tok of rawTokens) {
      if ((tok.qual && /[a-z]/.test(tok.qual)) || isAllToken(tok.raw)) continue;
      if (tok.raw === 'agy' || tok.raw === 'antigravity') explicitAgy = true;
      if (tok.raw === 'gemini' || tok.raw === 'gemini-cli') explicitGemini = true;
      const spec = resolveCliSpec(tok.raw);
      directSet.add(spec ? spec.id : tok.raw);
    }

    const directMentions = Array.isArray(msg.meta?.direct_mentions) ? msg.meta.direct_mentions : [];
    const structuredSources = isBroadcastAll ? [...directMentions, ...rawToList] : [...rawMentionsList, ...rawToList];
    for (const t of structuredSources) {
      const clean = cleanHandle(t);
      if (!clean || isAllToken(clean)) continue;
      if (clean === 'gemini' && explicitAgy && !explicitGemini && aliases.agy === 'gemini') continue;
      const spec = resolveCliSpec(clean);
      directSet.add(spec && spec.aliases.includes(clean) ? spec.id : clean);
    }

    const reserved = new Set(['system', 'all', 'everyone', 'team', 'human', 'user', 'me', defaultHuman, senderClean]);
    const isAllowedHandle = (t) =>
      Boolean(t && !reserved.has(t) && (normalizeAgent(t, aliases) !== senderClean || (t === 'agy' && senderClean === 'gemini')));

    const out = [];
    const seen = new Set();
    for (const t of directSet) {
      if (!isAllowedHandle(t) || seen.has(t)) continue;
      seen.add(t);
      out.push({ handle: t, viaBroadcastAll: false });
    }

    // @all ONLY considers explicit roster.members (never cold-waking the whole CLI pool) and skips kicked.
    if (isBroadcastAll && Array.isArray(roster?.members) && roster.members.length > 0) {
      const kickedSet = new Set(roster.kicked || []);
      for (const rawMember of roster.members) {
        const clean = cleanHandle(rawMember);
        if (!isAllowedHandle(clean) || kickedSet.has(clean)) continue;
        const spec = resolveCliSpec(clean);
        const canonical = spec && spec.aliases.includes(clean) ? spec.id : clean;
        if (kickedSet.has(canonical) || seen.has(canonical) || seen.has(clean)) continue;
        seen.add(clean);
        seen.add(canonical);
        out.push({ handle: clean, viaBroadcastAll: true });
      }
    }
    return out;
  }

  #isManagedRunnerHandlingMessage(managedAgent, msg, fromManaged, targetId = null, rosterOverride = null) {
    if (!managedAgent || !this.runnerManager || this.runnerManager.closed || this.runnerManager.paused) return false;
    const c = managedAgent.config;
    if (!c || !c.enabled || c.noChannels || managedAgent.state?.budget_paused || managedAgent.state?.auth_paused) return false;
    if (msg.sender === c.id) return false;
    if (Array.isArray(c.channels) && c.channels.length > 0 && !c.channels.includes(msg.channel)) return false;

    const roster = rosterOverride || this.db?.getChannelRoster?.(msg.channel, this.#workspaceForChannel(msg.channel)) || null;
    if (roster) {
      if (roster.kicked.includes(c.id)) return false;
      if (c.role && c.role !== c.id && !roster.members.includes(c.id) && roster.kicked.includes(c.role)) return false;
      if (roster.restricted && !roster.members.includes(c.id)) return false;
    }

    const isMentionAll = msg.meta?.mention_all === true;
    const directMentions = isMentionAll
      ? Array.isArray(msg.meta?.direct_mentions)
        ? msg.meta.direct_mentions
        : []
      : msg.mentions || [];
    if (directMentions.includes(c.id) || (msg.to || []).includes(c.id)) return true;
    if (isMentionAll && !fromManaged) return true;
    if (targetId && c.role && c.role === targetId) {
      const owner = this.db?.getAgent?.(c.role);
      if (!owner || owner.metadata?.placeholder || owner.metadata?.retired_at || owner.metadata?.removed_at) return true;
    }
    return false;
  }

  #isPerAgentEnabled(targetId, cliId = null) {
    if (Object.hasOwn(this.settings.per_agent, targetId)) return this.settings.per_agent[targetId] !== false;
    if (cliId && Object.hasOwn(this.settings.per_agent, cliId)) return this.settings.per_agent[cliId] !== false;
    return true;
  }

  #workspaceForChannel(channel) {
    return this.db?.getChannel?.(channel)?.workspace_id || 'default';
  }

  #watermarkKey(workspaceId, channel, agentId) {
    return `${workspaceId}:${channel}:${agentId}`;
  }

  #rosterOrDefault(channel, workspaceId) {
    return (
      this.db?.getChannelRoster?.(channel, workspaceId) || {
        channel: normalizeChannel(channel),
        workspace_id: workspaceId,
        restricted: false,
        members: [],
        kicked: [],
      }
    );
  }

  #buildSnapshot() {
    const detectedClis = this.listDetectedClis();
    const managedList = this.#getManagedAgents();
    const managedById = new Map();
    for (const m of managedList) if (m?.config?.id) managedById.set(m.config.id, m);
    return {
      detectedClis,
      cliById: new Map(detectedClis.map((c) => [c.id, c])),
      activeWaiters: this.getActiveWaiters() || new Set(),
      managedList,
      managedById,
    };
  }

  #pauseReasonFor(managed, { checkDisabled = false } = {}) {
    if (this.runnerManager?.paused) return 'runners_paused';
    if (managed?.state?.auth_paused) return 'auth_paused';
    if (managed?.state?.budget_paused) return 'budget_paused';
    if (checkDisabled && managed?.config?.enabled === false && !this.autoCreatedRunners.has(managed.config?.id)) {
      return 'runner_disabled';
    }
    return null;
  }

  #isHopCapReached(msg, isHuman) {
    return !isHuman && Math.max(this.channelHops.get(msg.channel) || 0, Number(msg.meta?.hop || 0)) >= this.settings.max_hops;
  }

  #isRosterBlocked(roster, targetId, resolved, opts = {}) {
    if (!roster) return false;
    return (
      !this.#isCandidateAllowedByRoster(roster, targetId, {
        managedId: resolved?.managed?.config?.id || null,
        isAutoWakePool: !resolved?.managed,
        ...opts,
      }) || this.#isManagedRunnerKickedInRoster(roster, targetId, resolved?.managed, opts.kickedSet, opts.memberSet)
    );
  }

  #touchAgentSafe(agentId, status, client) {
    try {
      this.db?.touchAgent?.(agentId, status, client);
    } catch {
      /* ignore presence error */
    }
  }

  onMessagePosted(msg, opts = {}) {
    return this.onMessage(msg, opts);
  }

  onMessage(msg, { wokenByWaiter = new Set(), onlyTarget = null } = {}) {
    const outcomes = [];
    if (this.closed || !msg || msg.deleted_at || msg.sender === 'system' || msg.meta?.managed_notice) return outcomes;
    if (msg.sender && !onlyTarget) this.markClaimed(msg.sender, msg.seq, { channel: msg.channel, reason: 'sender_active' });

    const defaultHuman = this.config?.defaultHuman || 'human';
    const isHuman = msg.meta?.actor === 'human' || (msg.sender === defaultHuman && !msg.meta?.managed);
    if (isHuman && !onlyTarget) this.channelHops.set(msg.channel, 0);
    if (msg.kind === 'status' || msg.kind === 'alert' || msg.kind === 'system') return outcomes;

    const chInfo = this.db?.getChannel?.(msg.channel);
    if (chInfo?.archived) return outcomes;

    const fromManaged = Boolean(msg.meta?.managed) || Boolean(this.runnerManager?.agents?.has?.(msg.sender));
    const workspaceId = chInfo?.workspace_id || 'default';
    const normMsgChannel = normalizeChannel(msg.channel);
    const roster = this.#rosterOrDefault(msg.channel, workspaceId);
    const candidates = this.#extractTargetCandidates(msg, roster);
    if (!candidates.length) return outcomes;

    // Hoist per-message snapshot to avoid O(candidates) DB/CLI/runner rescans.
    const kickedSet = new Set(roster.kicked || []);
    const memberSet = new Set(roster.members || []);
    const resolveSnapshot = this.#buildSnapshot();

    const cleanOnlyTarget = onlyTarget ? cleanHandle(onlyTarget) : null;
    const recordBlocked = (targetId, reason, viaBroadcastAll, phase = 'blocked', alwaysEmit = false) => {
      outcomes.push({ agent: targetId, status: 'blocked', reason, via: 'auto_wake' });
      if (alwaysEmit || (!viaBroadcastAll && isHuman)) {
        this.#emitWakeStatus({ agent: targetId, channel: msg.channel, seq: msg.seq, phase, reason });
      }
    };

    for (const candidate of candidates) {
      const rawTarget = candidate.handle;
      const viaBroadcastAll = Boolean(candidate.viaBroadcastAll);
      if (viaBroadcastAll && fromManaged) continue;

      const resolved = this.resolveTarget(rawTarget, resolveSnapshot);
      if (!resolved) continue;
      const targetId = resolved.id;
      if (cleanOnlyTarget && targetId !== cleanOnlyTarget) continue;

      if (this.#isRosterBlocked(roster, targetId, resolved, { rawTarget, viaBroadcastAll, kickedSet, memberSet, dbAgent: resolved.dbAgent })) {
        recordBlocked(targetId, 'channel_roster_blocked', viaBroadcastAll);
        continue;
      }

      const normTarget = normalizeAgent(targetId, this.config?.aliases);
      const dbMeta =
        resolved.dbAgent && (resolved.dbAgent.id === targetId || resolved.dbAgent.id === normTarget)
          ? resolved.dbAgent.metadata || {}
          : null;
      if (dbMeta ? Boolean(dbMeta.removed_at && targetId !== defaultHuman) : this.db?.isAgentRemoved?.(targetId)) {
        recordBlocked(targetId, 'agent_removed', viaBroadcastAll);
        continue;
      }
      const isChannelExcluded = dbMeta
        ? Array.isArray(dbMeta.excluded_channels) && dbMeta.excluded_channels.some((c) => normalizeChannel(c) === normMsgChannel)
        : Boolean(this.db?.getAgentExcludedChannels?.(targetId)?.has(msg.channel));
      if (isChannelExcluded) {
        recordBlocked(targetId, 'channel_excluded', viaBroadcastAll);
        continue;
      }

      if (this.hasActiveWaiter(targetId, msg.channel) || wokenByWaiter.has(targetId) || wokenByWaiter.has(normTarget)) {
        outcomes.push({ agent: targetId, status: 'already_handled', reason: 'waiter', via: 'auto_wake' });
        continue;
      }
      if (this.#isShadowCloneBlocked(targetId, resolved)) {
        if (this.hasActivePushSubscriber(targetId)) {
          outcomes.push({ agent: targetId, status: 'already_handled', reason: 'push', via: 'auto_wake' });
        } else if (resolved.cliFound && resolveCliSpec(targetId)) {
          recordBlocked(targetId, 'external_app_protected', viaBroadcastAll);
        } else if (!viaBroadcastAll) {
          outcomes.push({ agent: targetId, status: 'inbox', via: 'external_inbox' });
        }
        continue;
      }
      if (resolved.managed && this.#isManagedRunnerHandlingMessage(resolved.managed, msg, fromManaged, targetId, roster)) {
        outcomes.push({ agent: targetId, status: 'already_handled', reason: 'managed', via: 'auto_wake' });
        continue;
      }
      // A paused built-in agent would not answer with Auto-Wake on either, so its pause is the reason to give.
      const pauseReason = this.#pauseReasonFor(resolved.managed, { checkDisabled: true });
      if ((!this.settings.enabled || !this.#isPerAgentEnabled(targetId, resolved.cli?.id)) && !(resolved.managed && pauseReason)) {
        recordBlocked(targetId, 'auto_wake_disabled', viaBroadcastAll);
        continue;
      }
      if (!resolved.cliFound && !resolved.managed) continue;

      if (pauseReason) {
        recordBlocked(targetId, pauseReason, viaBroadcastAll);
        continue;
      }
      if ((this.lastWokenSeq.get(this.#watermarkKey(workspaceId, msg.channel, targetId)) || 0) >= msg.seq) continue;
      if (this.#isClaimed(targetId, msg)) continue;
      if (this.circuitOpen.get(targetId)) {
        recordBlocked(targetId, 'circuit_open', viaBroadcastAll, 'failed', true);
        continue;
      }
      if (this.#isHopCapReached(msg, isHuman)) {
        recordBlocked(targetId, 'max_hops_reached', viaBroadcastAll, 'cancelled', true);
        continue;
      }

      const pendingKey = `${targetId}#${msg.channel}`;
      if (this.inFlight.has(targetId)) {
        this.queuedAfterInFlight.set(pendingKey, { targetId, msg, isHuman, viaBroadcastAll });
        outcomes.push({ agent: targetId, status: 'queued', via: 'auto_wake' });
        continue;
      }

      const lastWake = this.lastWakeAt.get(targetId) || 0;
      const elapsedMs = Math.max(0, Date.now() - lastWake);
      const remaining = lastWake ? Math.max(0, this.cooldownMs - elapsedMs) : 0;
      const rawGrace = this.settings.grace_ms;
      const delayMs = Math.max(rawGrace, Math.min(MAX_WAKE_DELAY_MS, remaining));
      // CE-13: reject invalid delay (including negative grace_ms) before mutating an active pending wake.
      if (!Number.isFinite(rawGrace) || rawGrace < 0 || delayMs > MAX_WAKE_DELAY_MS || delayMs < 0 || !Number.isFinite(delayMs)) {
        recordBlocked(targetId, 'invalid_wake_delay', viaBroadcastAll);
        continue;
      }

      const existing = this.pendingTimers.get(pendingKey);
      if (existing) {
        clearTimeout(existing.timer);
        existing.msg = msg;
        existing.channel = msg.channel;
        existing.seqs.push(msg.seq);
        existing.isHuman = existing.isHuman || isHuman;
        existing.viaBroadcastAll = Boolean(existing.viaBroadcastAll && viaBroadcastAll);
        existing.rawTarget = rawTarget;
      }
      const pushActive = this.hasActivePushSubscriber(targetId);
      const entry = existing || {
        targetId,
        timer: null,
        msg,
        channel: msg.channel,
        seqs: [msg.seq],
        isHuman,
        pushActive,
        viaBroadcastAll,
        rawTarget,
      };
      this.#emitWakeStatus({
        agent: targetId,
        channel: msg.channel,
        seq: msg.seq,
        phase: 'grace',
        grace_ms: delayMs,
        ...(pushActive ? { push_active: true } : {}),
      });
      outcomes.push({ agent: targetId, status: 'grace', via: 'auto_wake' });
      entry.timer = setTimeout(() => {
        this.pendingTimers.delete(pendingKey);
        void this.#onGraceElapsed(targetId, entry).catch(() => {});
      }, delayMs);
      entry.timer.unref?.();
      this.pendingTimers.set(pendingKey, entry);
    }
    return outcomes;
  }

  async #onGraceElapsed(targetId, entry) {
    if (this.closed) return;
    const { msg, isHuman } = entry;
    const workspaceId = this.#workspaceForChannel(msg.channel);
    const wmKey = this.#watermarkKey(workspaceId, msg.channel, targetId);
    const resolvedNow = this.resolveTarget(targetId);
    const roster = this.db?.getChannelRoster?.(msg.channel, workspaceId) || null;
    const cancel = (reason, phase = 'cancelled') =>
      this.#emitWakeStatus({ agent: targetId, channel: msg.channel, seq: msg.seq, phase, reason });

    if (this.#isRosterBlocked(roster, targetId, resolvedNow, { rawTarget: entry.rawTarget || targetId, viaBroadcastAll: Boolean(entry.viaBroadcastAll) })) {
      return cancel('channel_roster_blocked');
    }
    if (this.#isShadowCloneBlocked(targetId, resolvedNow, { manual: false })) return cancel('external_app_protected');
    const pauseReason = this.#pauseReasonFor(resolvedNow?.managed);
    if (pauseReason) return cancel(pauseReason);
    if (!this.settings.enabled || !this.#isPerAgentEnabled(targetId, resolveCliSpec(targetId)?.id)) return cancel('disabled');
    if (this.hasActiveWaiter(targetId, msg.channel) || this.#isClaimed(targetId, msg)) return cancel('claimed_during_grace');
    if ((this.lastWokenSeq.get(wmKey) || 0) >= msg.seq) return cancel('already_woken');
    if (this.circuitOpen.get(targetId)) return cancel('circuit_open', 'failed');
    if (this.#isHopCapReached(msg, isHuman)) return cancel('max_hops_reached');
    if (this.inFlight.has(targetId)) {
      this.queuedAfterInFlight.set(`${targetId}#${msg.channel}`, entry);
      return;
    }
    await this.#executeWake(targetId, msg, { manual: false, isHuman });
  }

  /** Explicit 1-click "Wake now": bypasses grace, cooldown, toggles, and resets circuit breaker. */
  async wakeNow({ agent, channel = 'general', seq = null, text = '' } = {}) {
    const resolved = this.resolveTarget(agent);
    if (!resolved) throw httpErr(400, 'Valid agent handle is required');
    const targetId = resolved.id;
    if (this.#hasExternalAgentFor(targetId, resolved.dbAgent) && !resolveCliSpec(targetId) && !this.#isExplicitPerAgentOptIn(targetId)) {
      throw httpErr(409, `@${targetId} uses a named external session. Check its inbox with hub_wait or explicitly configure Auto-Wake for this handle.`);
    }
    if (!resolved.cliFound && !resolved.managed) {
      throw httpErr(404, `Agent @${targetId} is not mapped to a detected local CLI or managed runner`);
    }

    this.resetCircuitBreaker(targetId);
    const cleanCh = normalizeChannel(channel || 'general');
    const pendingKey = `${targetId}#${cleanCh}`;
    const existingPending = this.pendingTimers.get(pendingKey);
    if (existingPending) {
      clearTimeout(existingPending.timer);
      this.pendingTimers.delete(pendingKey);
    }

    let msg = null;
    if (seq !== null && seq !== undefined && seq !== '') {
      const numSeq = Number(seq);
      if (Number.isInteger(numSeq) && numSeq > 0) msg = this.db?.getMessage?.(numSeq) || null;
    }
    const cleanText = String(text || '').trim();
    const defaultHuman = this.config?.defaultHuman || 'human';
    if (!msg && cleanText && this.postAndBroadcast) {
      const body = extractRawMentionTokens(cleanText).some((m) => m.raw === targetId && !m.qual)
        ? cleanText
        : `@${targetId} ${cleanText}`;
      msg =
        this.postAndBroadcast({
          channel: cleanCh,
          sender: defaultHuman,
          to: [targetId],
          kind: 'chat',
          body,
          meta: { actor: 'human', manual_wake: true },
          wake: false,
          skipAutoWake: true,
          client: 'web',
        })?.message || null;
    }
    if (!msg) {
      const recent = this.db?.readMessages?.({ channel: cleanCh, mentions_for: targetId, limit: 5 }) || [];
      msg = recent.filter((m) => m.sender !== targetId && m.sender !== 'system').slice(-1)[0] || {
        seq: null,
        channel: cleanCh,
        sender: defaultHuman,
        to: [targetId],
        mentions: [targetId],
        reply_to: null,
        kind: 'chat',
        subject: '',
        body: cleanText || `@${targetId} Wake requested by @${defaultHuman} in #${cleanCh}. Check recent room messages and respond.`,
        files: [],
        meta: { actor: 'human', manual_wake: true },
        created_at: nowIso(),
      };
    }
    this.channelHops.set(msg.channel || cleanCh, 0);
    return this.#executeWake(targetId, msg, { manual: true, isHuman: true });
  }

  #ensureManagedRunnerFor(resolved, channel, { manual = false } = {}) {
    if (!this.runnerManager) throw new Error('Managed runners are disabled (AGENT_HUB_RUNNERS=0)');
    const targetId = resolved.id;
    const wsId = this.#workspaceForChannel(channel);
    const roster = this.db?.getChannelRoster?.(channel, wsId) || null;

    if (!manual && this.#isShadowCloneBlocked(targetId, resolved, { manual: false })) {
      throw new Error(`External MCP app @${targetId} owns this handle (shadow CLI clone blocked)`);
    }
    let existing = resolved.managed || this.#findManagedRunnerFor(targetId, resolved.cli);
    if (!manual && this.#isManagedRunnerKickedInRoster(roster, targetId, existing)) {
      throw new Error(`Managed runner @${existing?.config?.id || targetId} is kicked from #${channel}`);
    }

    if (existing) {
      const id = existing.config.id;
      if (!manual && id !== targetId && this.#hasExternalAgentFor(targetId, resolved.dbAgent) && !this.#isExplicitPerAgentOptIn(targetId)) {
        throw new Error(`Managed runner @${id} cannot steal @${targetId} from external MCP app`);
      }
      if (!manual && existing.state?.auth_paused) throw new Error(`Managed runner @${id} is paused after auth error`);

      const patch = {};
      if (!existing.config.enabled) {
        if (!manual && !this.autoCreatedRunners.has(id)) throw new Error(`Managed runner @${id} is disabled`);
        patch.enabled = true;
      }
      if (existing.config.noChannels) {
        patch.channels = [channel];
        patch.noChannels = false;
      } else if (manual && Array.isArray(existing.config.channels) && existing.config.channels.length > 0 && !existing.config.channels.includes(channel)) {
        patch.channels = [...existing.config.channels, channel];
      }
      if (Object.keys(patch).length > 0 && typeof this.runnerManager.updateAgent === 'function') {
        existing = this.runnerManager.updateAgent(id, patch);
      }
      this.managedIdByTarget.set(targetId, id);
      this.targetByManagedId.set(id, targetId);
      return existing;
    }

    const cli = resolved.cli;
    if (!cli || !resolved.cliFound) throw new Error(`No detected local CLI for @${targetId}`);
    const workspaceCwd = this.db?.getWorkspace?.(wsId)?.cwd || this.config?.rootDir || process.cwd();
    let desiredId = targetId;
    let reclaim = false;
    if (typeof this.runnerManager.checkHandle === 'function') {
      const check = this.runnerManager.checkHandle(targetId);
      if (!check.free) {
        if (check.kind === 'retired') reclaim = true;
        else if (check.suggestion) desiredId = check.suggestion;
      }
    }

    const created = this.runnerManager.createAgent({
      id: desiredId,
      display_name: cli.label || targetId,
      provider: cli.provider,
      role: resolveCliSpec(targetId) ? cli.defaultRole || targetId : targetId,
      cwd: workspaceCwd,
      channels: [],
      trigger: 'mention',
      approvalMode: pickApprovalModeForProvider(cli.provider),
      enabled: true,
      ...(cli.preset ? { preset: cli.preset } : {}),
      ...(cli.acpCommand ? { command: [...cli.acpCommand] } : {}),
      ...(reclaim ? { reclaim: true } : {}),
    });
    const createdId = created?.config?.id || desiredId;
    this.managedIdByTarget.set(targetId, createdId);
    this.targetByManagedId.set(createdId, targetId);
    this.autoCreatedRunners.add(createdId);
    return created;
  }

  async #executeWake(targetId, msg, { manual = false, isHuman = false } = {}) {
    if (this.closed) return { ok: false, agent: targetId, reason: 'closed' };
    const channel = msg.channel || 'general';
    const seq = msg.seq ?? null;
    const wmKey = this.#watermarkKey(this.#workspaceForChannel(channel), channel, targetId);
    const prevWm = this.lastWokenSeq.get(wmKey) || 0;
    const prevAgentWm = this.agentLastWokenSeq.get(targetId) || 0;

    this.inFlight.add(targetId);
    try {
      if (seq != null && seq > prevWm) this.lastWokenSeq.set(wmKey, seq);
      if (seq != null && seq > prevAgentWm) this.agentLastWokenSeq.set(targetId, seq);
      this.lastWakeAt.set(targetId, Date.now());
      if (!manual && !isHuman) this.channelHops.set(channel, (this.channelHops.get(channel) || 0) + 1);
      this.#emitWakeStatus({ agent: targetId, channel, seq, phase: 'waking', ...(manual ? { manual: true } : {}) });

      if (this.runnerManager?.paused) throw new Error('Managed runners are paused');
      const managed = this.#ensureManagedRunnerFor(this.resolveTarget(targetId), channel, { manual });
      const managedId = managed?.config?.id || targetId;

      this.activeWakeTargets.set(managedId, targetId);
      const dispatchMsg = {
        ...msg,
        channel,
        to: [...new Set([...(msg.to || []), managedId])],
        mentions: [...new Set([...(msg.mentions || []), managedId])],
        meta: {
          ...(msg.meta || {}),
          auto_wake: true,
          auto_wake_target: targetId,
          ...(manual ? { actor: 'human', hop: 0, manual_wake: true } : {}),
        },
      };

      if (typeof this.runnerManager.wakeAgent === 'function') {
        const wakeRes = await this.runnerManager.wakeAgent(managedId, dispatchMsg);
        if (wakeRes && wakeRes.ok === false) {
          this.activeWakeTargets.delete(managedId);
          const rollback = (map, k, prev) => {
            if (seq != null && map.get(k) === seq) {
              if (prev > 0) map.set(k, prev);
              else map.delete(k);
            }
          };
          rollback(this.lastWokenSeq, wmKey, prevWm);
          rollback(this.agentLastWokenSeq, targetId, prevAgentWm);
          const blockReason = wakeRes.reason || 'wake_rejected';
          this.#emitWakeStatus({ agent: targetId, channel, seq, phase: 'blocked', reason: blockReason, managed_id: managedId });
          this.broadcastReachability(channel);
          return { ok: false, agent: targetId, managed_id: managedId, channel, seq, reason: blockReason };
        }
      } else {
        this.runnerManager.onMessage(dispatchMsg);
      }

      this.#emitWakeStatus({ agent: targetId, channel, seq, phase: 'done', managed_id: managedId });
      this.broadcastReachability(channel);
      return { ok: true, agent: targetId, managed_id: managedId, channel, seq };
    } catch (err) {
      const reason = err?.message || 'Auto-wake failed';
      this.recordWakeOutcome(targetId, { ok: false });
      this.#emitWakeStatus({ agent: targetId, channel, seq, phase: 'failed', reason });
      return { ok: false, agent: targetId, channel, seq, error: reason };
    } finally {
      this.inFlight.delete(targetId);
      for (const [key, queued] of this.queuedAfterInFlight) {
        if (queued.targetId !== targetId || this.closed) continue;
        this.queuedAfterInFlight.delete(key);
        this.onMessage(queued.msg, { onlyTarget: targetId });
      }
    }
  }

  // ---------------- Reachability Snapshot ----------------

  #classifyReachability({
    id, rec, isExternalUnopted, waiterActive, pushActive, authPaused, budgetPaused,
    managedListeningInChannel, effectiveManaged, wakeable, perAgentEnabled, circuitOpen, runnersAvailable,
  }) {
    const pushDetail = 'Gets @mentions right away, in its open window.';
    const listeningDetail = 'Gets @mentions right away.';
    if (isExternalUnopted) {
      if (waiterActive) return { state: 'listening', detail: listeningDetail };
      if (pushActive) return { state: 'push', detail: pushDetail };
      const seenMs = rec.dbAgent?.last_seen ? Date.parse(rec.dbAgent.last_seen) : NaN;
      const onlineWindowMs = (Number(this.config?.presence?.onlineMinutes) || 5) * 60 * 1000;
      const extOnline =
        !Number.isNaN(seenMs) &&
        Date.now() - seenMs <= onlineWindowMs &&
        ['online', 'working', 'busy'].includes(rec.dbAgent?.status || '');
      if (rec.dbAgent?.metadata?.teammate) {
        return extOnline ? { state: 'listening', detail: 'Has Agent Hub open.' } : { state: 'manual', detail: 'Sees messages when they open Agent Hub.' };
      }
      if (extOnline) return { state: 'listening', detail: 'Its app is open. It sees messages when it next checks Agent Hub, and Auto-Wake does not start a second copy.' };
      return {
        state: 'manual',
        detail: wakeable && resolveCliSpec(id) && !this.runnerManager?.paused
          ? 'Its app is not connected. It sees messages when it next checks Agent Hub, or you can start its CLI as a second agent.'
          : 'Its app is not connected. It sees messages when it next checks Agent Hub.',
      };
    }
    if (waiterActive) return { state: 'listening', detail: listeningDetail };
    if (authPaused) return { state: 'manual', detail: 'It could not sign in. Sign in to its CLI again or check its API key in Agents, then click Wake.' };
    if (budgetPaused) return { state: 'manual', detail: 'It reached its spending cap. Raise or clear the cap in Agents.' };
    if (managedListeningInChannel) {
      return {
        state: 'listening',
        detail: effectiveManaged.state?.status === 'running' ? 'Working on a turn now.' : listeningDetail,
      };
    }
    if (pushActive) return { state: 'push', detail: pushDetail };
    if (wakeable && this.settings.enabled && perAgentEnabled && !circuitOpen && runnersAvailable) {
      return { state: 'auto_wake', detail: 'Idle. An @mention starts it.' };
    }
    if (wakeable && this.runnerManager?.paused) return { state: 'manual', agentsPaused: true, detail: 'All agents are paused. Resume them in Settings, under Safety & Approvals.' };
    if (wakeable && !runnersAvailable) return { state: 'manual', detail: 'Built-in agents are off, so Agent Hub cannot start it.' };
    if (wakeable && circuitOpen) return { state: 'manual', detail: 'Its last wakes failed, so Auto-Wake stopped trying. Click Wake to retry.' };
    if (wakeable && !this.settings.enabled) return { state: 'manual', detail: 'Auto-Wake is off. Turn it on, or click Wake to start it.' };
    if (wakeable && !perAgentEnabled) return { state: 'manual', detail: 'Auto-Wake is off for this agent. Click Wake to start it.' };
    return { state: 'manual', detail: 'Its app is not connected. It sees messages when it next checks Agent Hub.' };
  }

  getReachability(arg1 = {}, arg2 = null) {
    const rawWs = typeof arg1 === 'string' ? arg1 : arg1?.workspaceId ?? arg1?.workspace_id ?? null;
    const rawChannel = typeof arg1 === 'string' ? arg2 : arg1?.channel ?? null;
    const cleanChannel = rawChannel ? normalizeChannel(rawChannel) : null;
    const cleanWs = rawWs && String(rawWs).trim() && String(rawWs).trim().toLowerCase() !== 'all' ? String(rawWs).trim().toLowerCase() : null;
    const effectiveChannel = cleanChannel || (cleanWs && cleanWs !== 'default' ? `${cleanWs}__general` : 'general');
    const effectiveWsId = cleanWs || this.#workspaceForChannel(effectiveChannel);
    const channelRoster = this.#rosterOrDefault(effectiveChannel, effectiveWsId);
    const memberSet = new Set(channelRoster.members || []);
    const kickedSet = new Set(channelRoster.kicked || []);

    const defaultHuman = this.config?.defaultHuman || 'human';
    const { detectedClis, cliById, activeWaiters, managedList, managedById } = this.#buildSnapshot();
    const dbAgents = this.db?.listAgents?.(activeWaiters) || [];
    const dbAgentById = new Map(dbAgents.map((a) => [a.id, a]));
    const runnersAvailable = Boolean(this.runnerManager && !this.runnerManager.closed && !this.runnerManager.paused);

    const entries = new Map();
    const ensureEntry = (id, defaults = {}) => {
      if (!id || id === 'system' || id === defaultHuman) return null;
      const cur = entries.get(id);
      if (!cur) {
        entries.set(id, {
          id,
          label: defaults.label || id,
          cli_id: defaults.cli_id || null,
          managed_id: defaults.managed_id || null,
          dbAgent: defaults.dbAgent || null,
          managed: defaults.managed || null,
          cli: defaults.cli || null,
        });
      } else {
        if (defaults.label && cur.label === cur.id) cur.label = defaults.label;
        for (const k of ['cli_id', 'managed_id', 'dbAgent', 'managed', 'cli']) {
          if (defaults[k] && !cur[k]) cur[k] = defaults[k];
        }
      }
      return entries.get(id);
    };
    const addWithSpec = (id, spec, extra = {}) => {
      const detected = spec ? cliById.get(spec.id) || null : null;
      ensureEntry(id, { label: spec?.label || id, cli_id: detected?.found ? detected.id : null, cli: detected, ...extra });
    };

    for (const m of managedList) {
      const id = m.config?.id;
      if (!id) continue;
      const spec = resolveCliSpec(id) || resolveCliSpec(m.config?.preset) || resolveCliSpec(m.config?.provider);
      addWithSpec(id, spec, { label: m.config?.display_name || spec?.label || id, managed_id: id, managed: m });
    }
    for (const a of dbAgents) {
      if (!a?.id || a.id === 'system' || a.id === defaultHuman || a.metadata?.removed_at || a.metadata?.retired_at) continue;
      if (cleanChannel && Array.isArray(a.metadata?.excluded_channels) && a.metadata.excluded_channels.includes(cleanChannel)) continue;
      const spec = resolveCliSpec(a.id) || resolveCliSpec(a.metadata?.tool) || resolveCliSpec(a.client) || resolveCliSpec(a.metadata?.provider);
      const detected = spec ? cliById.get(spec.id) : null;
      if (a.metadata?.placeholder && !detected?.found && !managedById.has(a.id) && !activeWaiters.has(a.id)) continue;
      const mapped = managedById.get(a.id) || this.#findManagedRunnerFor(a.id, spec, managedList, managedById);
      addWithSpec(a.id, spec, {
        label: a.display_name && a.display_name !== a.id ? a.display_name : spec?.label || a.id,
        managed_id: mapped?.config?.id || null,
        dbAgent: a,
        managed: mapped,
      });
    }
    for (const wId of activeWaiters) addWithSpec(wId, resolveCliSpec(wId));
    for (const [pId, subs] of this.pushSubscribers.entries()) {
      if (subs?.size) addWithSpec(pId, resolveCliSpec(pId));
    }
    for (const cli of detectedClis) {
      if (!cli.found) continue;
      const mapped = this.#findManagedRunnerFor(cli.id, cli, managedList, managedById);
      const mappedId = mapped?.config?.id || null;
      if (mappedId && mappedId !== cli.id && !entries.has(cli.id) && entries.has(mappedId) && !this.#hasExternalAgentFor(cli.id, dbAgentById.get(cli.id))) {
        const existing = entries.get(mappedId);
        existing.cli_aliases = [...new Set([...(existing.cli_aliases || []), cli.id])];
        continue;
      }
      ensureEntry(cli.id, { label: cli.label, cli_id: cli.id, managed_id: mappedId, managed: mapped, cli });
    }
    for (const rId of [...memberSet, ...kickedSet]) {
      const dbA = dbAgentById.get(rId);
      if (!rId || dbA?.metadata?.removed_at || (dbA?.metadata?.retired_at && !managedById.has(rId))) continue;
      const spec = resolveCliSpec(rId);
      const mapped = managedById.get(rId) || (spec ? this.#findManagedRunnerFor(rId, spec, managedList, managedById) : null);
      addWithSpec(rId, spec, { managed_id: mapped?.config?.id || null, managed: mapped });
    }

    const agents = [];
    for (const rec of entries.values()) {
      const { id, cli_id: cliId, managed } = rec;
      const managedId = rec.managed_id || managed?.config?.id || null;
      const waiterActive = this.hasActiveWaiter(id, cleanChannel);
      const pushActive = this.hasActivePushSubscriber(id);
      const circuitOpen = Boolean(this.circuitOpen.get(id));
      const perAgentEnabled = this.#isPerAgentEnabled(id, cliId);
      const wakeable = Boolean(cliId || managedId);
      const externalApp = this.#hasExternalAgentFor(id, rec.dbAgent);
      const exactManaged = managed?.config?.id === id ? managed : null;
      const effectiveManaged = exactManaged || (!externalApp ? managed : null);
      const authPaused = Boolean(effectiveManaged?.state?.auth_paused || (rec.dbAgent?.metadata?.managed && rec.dbAgent?.metadata?.auth_paused));
      const budgetPaused = Boolean(effectiveManaged?.state?.budget_paused);
      const isExternalUnopted = externalApp && !this.#isExplicitPerAgentOptIn(id) && !exactManaged;

      let membership = 'default';
      if (kickedSet.has(id)) membership = 'kicked';
      else if (memberSet.has(id)) membership = 'member';
      else if (
        (effectiveManaged?.config?.role && effectiveManaged.config.role !== id && kickedSet.has(effectiveManaged.config.role)) ||
        (effectiveManaged?.config?.id && effectiveManaged.config.id !== id && kickedSet.has(effectiveManaged.config.id))
      ) {
        membership = 'kicked';
      }

      const managedListeningInChannel = Boolean(
        effectiveManaged &&
          runnersAvailable &&
          effectiveManaged.config?.enabled !== false &&
          !effectiveManaged.config?.noChannels &&
          !budgetPaused &&
          !authPaused &&
          (!cleanChannel || !effectiveManaged.config?.channels?.length || effectiveManaged.config.channels.includes(cleanChannel)),
      );
      const status = waiterActive
        ? 'waiting'
        : exactManaged && (authPaused || exactManaged.config?.enabled === false || exactManaged.state?.budget_paused)
          ? 'offline'
          : rec.dbAgent?.status || (managedListeningInChannel ? (effectiveManaged?.state?.status === 'running' ? 'working' : 'online') : 'offline');

      const { state, detail, agentsPaused } = this.#classifyReachability({
        id, rec, isExternalUnopted, waiterActive, pushActive, authPaused, budgetPaused,
        managedListeningInChannel, effectiveManaged, wakeable, perAgentEnabled, circuitOpen, runnersAvailable,
      });

      agents.push({
        id,
        label: rec.label || id,
        state,
        detail,
        cli_id: cliId,
        managed_id: managedId,
        auto_wake: isExternalUnopted ? false : wakeable ? perAgentEnabled : false,
        last_woken_seq: this.agentLastWokenSeq.get(id) || 0,
        circuit_open: circuitOpen,
        membership,
        external_app: externalApp,
        inbox_only: isExternalUnopted && !waiterActive && !pushActive,
        named_external: externalApp && !resolveCliSpec(id),
        waiter_active: waiterActive,
        status,
        auth_paused: authPaused,
        budget_paused: budgetPaused,
        ...(agentsPaused || (externalApp && wakeable && this.runnerManager?.paused) ? { agents_paused: true } : {}),
        ...(rec.cli_aliases?.length ? { cli_aliases: rec.cli_aliases } : {}),
      });
    }

    const order = { listening: 0, push: 1, auto_wake: 2, manual: 3 };
    agents.sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9) || a.id.localeCompare(b.id));
    return {
      ok: true,
      auto_wake_enabled: this.settings.enabled,
      grace_ms: this.settings.grace_ms,
      max_hops: this.settings.max_hops,
      channel_roster: {
        channel: channelRoster.channel,
        workspace_id: channelRoster.workspace_id,
        restricted: Boolean(channelRoster.restricted),
        members: [...(channelRoster.members || [])],
        kicked: [...(channelRoster.kicked || [])],
      },
      agents,
    };
  }

  // ---------------- P3 Turn-Boundary HTTP Hook Handlers (<2ms) ----------------

  #formatHookMentions(agentId, messages) {
    const header = `[Agent Hub] ${messages.length} unread @mention${messages.length === 1 ? '' : 's'} for @${agentId}:`;
    const lines = [header];
    let chars = header.length;
    let last;
    for (const m of messages) {
      const subj = m.subject ? ` (${m.subject})` : '';
      const line = `- #${m.seq} [#${m.channel}] @${m.sender}${subj}: ${String(m.body || '').replace(/\s+/g, ' ').trim().slice(0, 600)}`;
      if (chars + line.length + 1 > MAX_HOOK_CONTEXT_CHARS - 160) {
        lines.push(`... (${messages.length - lines.length + 1} more — call hub_read)`);
        break;
      }
      lines.push(line);
      last = m;
      chars += line.length + 1;
    }
    if (!last) return null;
    lines.push(`Reply via hub_post(channel="${last.channel}", reply_to=${last.seq}).`);
    return { context: lines.join('\n'), lastSeq: last.seq };
  }

  #queryUnreadMentionsForHook(agentIds, sinceSeq) {
    const ids = [...new Set((Array.isArray(agentIds) ? agentIds : [agentIds]).filter(Boolean))];
    if (!ids.length) return [];
    const bySeq = new Map();
    const rosterByCh = new Map();
    for (const aid of ids) {
      const excluded = this.db?.getAgentExcludedChannels?.(aid) || new Set();
      // CE-3: pass viewer: aid so sealed blind-compare replies are never leaked via hooks.
      const rows = this.db.readMessages({ since_seq: sinceSeq, viewer: aid, mentions_for: aid, limit: 20 });
      for (const m of rows) {
        if (m.seq <= sinceSeq || ids.includes(m.sender) || m.sender === 'system' || m.meta?.managed_notice) continue;
        if ((m.kind === 'status' && !m.ack_required) || excluded.has(m.channel)) continue;
        if (typeof this.db?.isAgentAllowedInChannel === 'function') {
          let roster = rosterByCh.get(m.channel);
          if (!roster) {
            roster = this.db.getChannelRoster?.(m.channel, this.#workspaceForChannel(m.channel)) || null;
            rosterByCh.set(m.channel, roster);
          }
          const directHit = (m.mentions || []).includes(aid) || (m.to || []).includes(aid);
          if (!this.db.isAgentAllowedInChannel(m.channel, aid, { workspaceId: roster?.workspace_id, isBroadcastAll: m.meta?.mention_all === true && !directHit, roster })) {
            continue;
          }
        }
        bySeq.set(m.seq, m);
      }
    }
    return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  }

  #handlePreToolUse(p, agentId, { client = 'claude-code', cursorFormat = false } = {}) {
    const allowResp = () => (cursorFormat ? { permission: 'allow' } : {});
    const toolName = String(p.tool_name || p.toolName || '').trim();
    if (!(cursorFormat ? CURSOR_PRE_TOOL_EDIT_RE : PRE_TOOL_EDIT_RE).test(toolName)) return allowResp();

    this.#touchAgentSafe(agentId, 'working', client);

    const rawTargets = extractPreToolEditPaths(p.tool_input ?? p.toolInput ?? {});
    if (!rawTargets.length || typeof this.db?.checkFileLeases !== 'function') return allowResp();

    const rawRoots = Array.isArray(p.workspace_roots) ? p.workspace_roots : Array.isArray(p.workspaceRoots) ? p.workspaceRoots : [];
    const wsRoots = rawRoots.filter((r) => typeof r === 'string' && r.trim()).map((r) => r.trim());
    const rawCwd = typeof p.cwd === 'string' ? p.cwd.trim() : '';
    const hookCwd = (cursorFormat ? wsRoots[0] || rawCwd : rawCwd || wsRoots[0]) || '';

    let workspaces = [];
    try {
      workspaces = this.db?.listWorkspaces?.({ includeArchived: false }) || [];
    } catch {
      workspaces = [];
    }

    let matchedWorkspace = null;
    let matchedLen = -1;
    if (hookCwd) {
      for (const ws of workspaces) {
        if (!ws?.cwd || !isPathInsidePureBase(hookCwd, ws.cwd)) continue;
        const normLen = normalizePurePath(ws.cwd).length;
        if (normLen > matchedLen || (normLen === matchedLen && matchedWorkspace?.id === 'default' && ws.id !== 'default')) {
          matchedWorkspace = ws;
          matchedLen = normLen;
        }
      }
    }

    const baseCwds = [];
    const addBaseCwd = (dir) => {
      const norm = normalizePurePath(dir);
      if (norm && isAbsolutePurePath(norm) && !baseCwds.includes(norm)) baseCwds.push(norm);
    };
    addBaseCwd(hookCwd);
    for (const root of wsRoots) addBaseCwd(root);
    if (rawCwd) addBaseCwd(rawCwd);
    if (matchedWorkspace?.cwd) addBaseCwd(matchedWorkspace.cwd);
    else for (const ws of workspaces) if (ws?.cwd) addBaseCwd(ws.cwd);
    const defaultWs = workspaces.find((ws) => ws?.id === 'default');
    if (defaultWs?.cwd) addBaseCwd(defaultWs.cwd);
    if (this.config?.rootDir) addBaseCwd(this.config.rootDir);

    const candidatePaths = [];
    const addCandidate = (cand) => {
      if (candidatePaths.length >= 200) return;
      const norm = normalizePurePath(cand);
      if (norm && !candidatePaths.includes(norm)) candidatePaths.push(norm);
    };
    for (const rawTarget of rawTargets) {
      const normTarget = normalizePurePath(rawTarget);
      if (!normTarget) continue;
      addCandidate(normTarget);
      if (isAbsolutePurePath(normTarget)) {
        for (const base of baseCwds) {
          const rel = relativePathUnderBase(normTarget, base);
          if (rel) addCandidate(rel);
        }
      } else {
        for (const base of baseCwds) {
          const abs = joinPurePath(base, normTarget);
          if (!abs) continue;
          addCandidate(abs);
          for (const wsBase of baseCwds) {
            const relFromWs = relativePathUnderBase(abs, wsBase);
            if (relFromWs) addCandidate(relFromWs);
          }
        }
      }
    }
    if (!candidatePaths.length) return allowResp();

    const callerWt = detectWorktreeKey(hookCwd);
    const filterWt = (list) =>
      (Array.isArray(list) ? list : []).filter((c) => {
        const claimWt = normalizeWorktreeKey(c?.worktree);
        return callerWt === claimWt || (callerWt === 'main' && claimWt === 'main');
      });

    const workspaceId = matchedWorkspace?.id || null;
    let conflicts = filterWt(this.db.checkFileLeases(candidatePaths, agentId, workspaceId)?.conflicts);
    if (!conflicts.length && workspaceId && workspaceId !== 'default') {
      conflicts = filterWt(this.db.checkFileLeases(candidatePaths, agentId, 'default')?.conflicts);
    }
    if (!conflicts.length) return allowResp();

    const c = conflicts[0];
    const expirySuffix = c.expires_at ? `, expires ${c.expires_at}` : '';
    const wtSuffix = callerWt !== 'main' ? ` in worktree '${callerWt}'` : '';
    const reason = `Agent Hub file lock conflict: @${c.owner} holds an active exclusive lease on '${c.matched_pattern || c.scope_key}' (scope '${c.scope_key}'${expirySuffix})${wtSuffix}. Coordinate in Agent Hub or edit a different file.`;
    const hookSpecificOutput = { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason };
    return cursorFormat ? { permission: 'deny', user_message: reason, hookSpecificOutput } : { hookSpecificOutput };
  }

  #pullHookBatch({ clientKey, touchClient, sessionId, agentId, queryIds, eventName, resetEvents, stopActive, extraClaimIds = [] }) {
    const sessionKey = `${clientKey}:${sessionId}:${agentId}`;
    const lastPushed = this.hookSessionSeq.has(sessionKey) ? this.hookSessionSeq.get(sessionKey) : this.db.getCursor(agentId) || 0;
    if (resetEvents.includes(eventName)) this.hookStopContinuations.set(sessionKey, 0);

    const unread = this.#queryUnreadMentionsForHook(queryIds, lastPushed);
    if (!unread.length) return null;
    const batch = this.#formatHookMentions(agentId, unread);
    if (!batch) return null;

    if (eventName === 'Stop') {
      const continuations = this.hookStopContinuations.get(sessionKey) || 0;
      if (continuations >= MAX_STOP_CONTINUATIONS || (stopActive && batch.lastSeq <= lastPushed)) return null;
      setCapped(this.hookSessionSeq, sessionKey, batch.lastSeq);
      setCapped(this.hookStopContinuations, sessionKey, continuations + 1);
    } else {
      setCapped(this.hookSessionSeq, sessionKey, batch.lastSeq);
    }

    this.db.setCursor(agentId, batch.lastSeq);
    this.markClaimed(agentId, batch.lastSeq, { reason: `${clientKey}_hook:${eventName}` });
    for (const extraId of extraClaimIds) this.markClaimed(extraId, batch.lastSeq, { reason: `${clientKey}_hook:${eventName}` });
    this.#touchAgentSafe(agentId, 'online', touchClient);
    return batch;
  }

  /** Claude Code HTTP hook handler (PreToolUse, UserPromptSubmit, PostToolUse, Stop, Notification). */
  handleClaudeHook(payload = {}, ctx = {}) {
    const p = payload && typeof payload === 'object' ? payload : {};
    const eventName = String(p.hook_event_name || p.hookEventName || ctx.event || 'PostToolUse').trim();
    const agentId = normalizeAgent(ctx.agent || p.hub_agent || 'claude', this.config?.aliases) || 'claude';
    // PreToolUse lease guard runs BEFORE subagent early-return so subagents cannot overwrite leased files.
    if (eventName === 'PreToolUse') return this.#handlePreToolUse(p, agentId, { client: 'claude-code', cursorFormat: false });
    if (p.agent_id !== undefined && p.agent_id !== null && String(p.agent_id).trim() !== '') return {};
    if (eventName === 'Notification') {
      if (p.notification_type === 'idle_prompt' || p.matcher === 'idle_prompt') {
        this.#touchAgentSafe(agentId, 'idle', 'claude-code');
      }
      return {};
    }

    const sessionId = String(p.session_id || p.sessionId || ctx.sessionId || 'default').trim() || 'default';
    const batch = this.#pullHookBatch({
      clientKey: 'claude',
      touchClient: 'claude-code',
      sessionId,
      agentId,
      queryIds: [agentId],
      eventName,
      resetEvents: ['UserPromptSubmit', 'PostToolUse'],
      stopActive: p.stop_hook_active === true,
    });
    if (!batch) return {};
    const hookEventName = ['UserPromptSubmit', 'PostToolUse', 'Stop'].includes(eventName) ? eventName : 'PostToolUse';
    return { hookSpecificOutput: { hookEventName, additionalContext: batch.context } };
  }

  /** Antigravity hook handler (PreInvocation, Stop). */
  handleAntigravityHook(payload = {}, ctx = {}) {
    const p = payload && typeof payload === 'object' ? payload : {};
    if (p.agent_id !== undefined && p.agent_id !== null && String(p.agent_id).trim() !== '') return {};
    const eventName = String(p.hook_event_name || p.hookEventName || p.event || ctx.event || 'Stop').trim();
    const sessionId =
      String(p.session_id || p.sessionId || p.conversation_id || p.conversationId || ctx.sessionId || 'default').trim() || 'default';
    const agentId = normalizeAgent(ctx.agent || p.hub_agent || 'gemini', this.config?.aliases) || 'gemini';

    const batch = this.#pullHookBatch({
      clientKey: 'antigravity',
      touchClient: 'antigravity',
      sessionId,
      agentId,
      queryIds: agentId === 'gemini' ? ['gemini', 'agy'] : [agentId],
      eventName,
      resetEvents: ['PreInvocation'],
      stopActive: Boolean(p.continuationActive ?? p.continuation_active),
      extraClaimIds: agentId === 'gemini' ? ['agy'] : [],
    });
    return batch ? { decision: 'continue', reason: batch.context } : {};
  }

  /** Cursor native hook handler (preToolUse / PreToolUse). */
  handleCursorHook(payload = {}, ctx = {}) {
    const p = payload && typeof payload === 'object' ? payload : {};
    const eventName = String(p.hook_event_name || p.hookEventName || p.event || ctx.event || 'preToolUse').trim();
    const agentId = normalizeAgent(ctx.agent || p.hub_agent || 'cursor', this.config?.aliases) || 'cursor';
    return eventName.toLowerCase() === 'pretooluse'
      ? this.#handlePreToolUse(p, agentId, { client: 'cursor', cursorFormat: true })
      : {};
  }

  close() {
    this.closed = true;
    for (const pending of this.pendingTimers.values()) clearTimeout(pending.timer);
    this.pendingTimers.clear();
    this.queuedAfterInFlight.clear();
    this.pushSubscribers.clear();
  }
}

AutoWakeEngine.prototype.getReachability._noEntries = true;
