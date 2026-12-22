// Zero-dependency @file Workspace Fuzzy Search, Slash Skills Loader, Pure-JS 5-Field Cron Matcher,
// and Automations + Deterministic Local Hooks Engine (Node >=22.13.0 built-ins only).

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { execGit, normPathCompare, readTextSafe, statusError } from './git.mjs';
import { buildChildEnv, killTree, resolveCommand } from './runners/env.mjs';
import { protectedReason } from './runners/protected.mjs';
import { redactSecrets } from './runners/schema.mjs';
import {
  SHELL_META_CHAR_RE,
  destructiveTerminalReason,
  spawnAllowedShellProcess,
  spawnDirectProcess,
  tokenizeArgs,
} from './terminal.mjs';
import { worktreeEnv } from './worktrees.mjs';

const IS_WIN = process.platform === 'win32';
const FILE_CACHE_TTL_MS = 15_000;
const FILE_CACHE_MAX_ENTRIES = 64;
const MAX_INDEXED_FILES = 15_000;
const MAX_WALK_DEPTH = 16;
const SAFE_SKILL_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const IGNORED_DIRS = new Set([
  '.git', 'node_modules', 'target', 'dist', '.next', 'build',
  '.agent-hub-worktrees', '.venv', 'venv', '__pycache__', 'coverage', '.cache',
]);

// ---------------- 1. @file Workspace Search with TTL Cache & Fuzzy Scorer ----------------

const workspaceFileCache = new Map(); // normCwd -> { at, files, source }

export function invalidateFileCache(cwd = '') {
  if (!cwd || !String(cwd).trim()) return workspaceFileCache.clear();
  const key = normPathCompare(cwd);
  workspaceFileCache.delete(key);
  const prefix = key.endsWith(path.sep) ? key : `${key}${path.sep}`;
  for (const existingKey of [...workspaceFileCache.keys()]) {
    if (existingKey.startsWith(prefix)) workspaceFileCache.delete(existingKey);
  }
}

async function walkWorkspaceFilesBounded(rootDir) {
  const files = [], queue = [{ abs: rootDir, rel: '', depth: 0 }];
  while (queue.length > 0 && files.length < MAX_INDEXED_FILES) {
    const cur = queue.shift();
    if (cur.depth > MAX_WALK_DEPTH) continue;
    const entries = await fsp.readdir(cur.abs, { withFileTypes: true }).catch(() => null);
    if (!entries) continue;
    for (const entry of entries) {
      if (files.length >= MAX_INDEXED_FILES) break;
      const { name } = entry;
      if (!name || name === '.' || name === '..' || entry.isSymbolicLink()) continue;
      const relPosix = cur.rel ? `${cur.rel}/${name}` : name;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(name)) queue.push({ abs: path.join(cur.abs, name), rel: relPosix, depth: cur.depth + 1 });
      } else if (entry.isFile()) {
        files.push(relPosix);
      }
    }
  }
  return files;
}

async function scanWorkspaceFiles(resolvedCwd, env = process.env) {
  const gitRes = await execGit(['ls-files', '--cached', '--others', '--exclude-standard', '-z'], resolvedCwd, {
    env, timeout: 10_000, maxBuffer: 16 * 1024 * 1024,
  });
  if (!gitRes.ok) return { files: await walkWorkspaceFilesBounded(resolvedCwd), source: 'fs' };
  const seen = new Set(), files = [];
  for (const raw of gitRes.stdout.split('\0')) {
    if (!raw) continue;
    const normalized = raw.replace(/\\/g, '/');
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    files.push(normalized);
    if (files.length >= MAX_INDEXED_FILES) break;
  }
  return { files, source: 'git' };
}

function subsequenceScore(target, query) {
  let ti = 0, qi = 0, score = 0, consecutive = 0, firstMatchIdx = -1;
  while (ti < target.length && qi < query.length) {
    if (target[ti] === query[qi]) {
      if (firstMatchIdx === -1) firstMatchIdx = ti;
      consecutive += 1;
      score += 10 + consecutive * 6 + (ti === 0 || '/\\._- '.includes(target[ti - 1]) ? 14 : 0);
      qi += 1;
    } else {
      consecutive = 0;
    }
    ti += 1;
  }
  if (qi < query.length) return 0;
  return Math.max(1, score - Math.min(40, firstMatchIdx) - Math.min(30, Math.floor((target.length - query.length) / 4)));
}

/** Fast subsequence fuzzy scorer prioritizing exact/prefix basename matches over deep path matches. */
export function fuzzyScorePath(filePath, rawQuery) {
  const q = String(rawQuery || '').trim().toLowerCase().replace(/\\/g, '/');
  if (!q) return 1;
  const p = String(filePath || '').toLowerCase().replace(/\\/g, '/');
  if (!p) return 0;
  const slashIdx = p.lastIndexOf('/');
  const base = slashIdx === -1 ? p : p.slice(slashIdx + 1);
  const depthPenalty = (p.match(/\//g) || []).length * 2;
  if (p === q) return 2000;
  if (base === q) return 1600 - depthPenalty;
  if (base.startsWith(q)) return 1200 - Math.min(80, base.length - q.length) - depthPenalty;
  if (p.startsWith(q)) return 950 - Math.min(80, p.length - q.length);
  const baseIdx = base.indexOf(q);
  if (baseIdx !== -1) return 750 - baseIdx * 3 - Math.min(60, base.length - q.length) - depthPenalty;
  const pathIdx = p.indexOf(q);
  if (pathIdx !== -1) return 520 - Math.min(120, pathIdx) - depthPenalty;
  const baseSub = subsequenceScore(base, q);
  if (baseSub > 0) return 300 + baseSub - depthPenalty;
  const pathSub = subsequenceScore(p, q);
  return pathSub > 0 ? 100 + pathSub - depthPenalty : 0;
}

/** List and fuzzy-search workspace files using a per-cwd 15s TTL cache backed by `git ls-files` (with async fs fallback). */
export async function listWorkspaceFiles(cwd, query = '', limit = 30, { env = process.env, ttlMs = FILE_CACHE_TTL_MS } = {}) {
  const resolvedCwd = path.resolve(String(cwd || process.cwd()));
  if (!(await fsp.stat(resolvedCwd).catch(() => null))?.isDirectory()) {
    return { ok: false, cwd: resolvedCwd, query: String(query || ''), total: 0, cached: false, files: [] };
  }
  const key = normPathCompare(resolvedCwd);
  const now = Date.now();
  let entry = workspaceFileCache.get(key);
  const cached = Boolean(entry && now >= entry.at && now - entry.at < ttlMs);
  if (!cached) {
    entry = { at: now, ...(await scanWorkspaceFiles(resolvedCwd, env)) };
    workspaceFileCache.set(key, entry);
    if (workspaceFileCache.size > FILE_CACHE_MAX_ENTRIES) {
      const oldestKey = workspaceFileCache.keys().next().value;
      if (oldestKey !== undefined) workspaceFileCache.delete(oldestKey);
    }
  }

  const maxResults = Math.max(1, Math.min(200, Number(limit) || 30));
  const cleanQuery = String(query || '').trim();
  const toItem = (relPath, score) => {
    const idx = relPath.lastIndexOf('/');
    return { path: relPath, name: idx === -1 ? relPath : relPath.slice(idx + 1), dir: idx === -1 ? '' : relPath.slice(0, idx), score };
  };
  const files = !cleanQuery
    ? entry.files.slice(0, maxResults).map((p) => toItem(p, 1))
    : entry.files
        .map((relPath) => ({ relPath, score: fuzzyScorePath(relPath, cleanQuery) }))
        .filter((s) => s.score > 0)
        .sort((a, b) => b.score - a.score || a.relPath.length - b.relPath.length || a.relPath.localeCompare(b.relPath))
        .slice(0, maxResults)
        .map((s) => toItem(s.relPath, s.score));
  return { ok: true, cwd: resolvedCwd, query: cleanQuery, total: entry.files.length, cached, source: entry.source, files };
}

// ---------------- 2. Custom Slash Skills & Prompt Template Loader ----------------

export function parseFrontmatter(rawContent) {
  const text = String(rawContent || '').replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (!m) return { meta: {}, body: text.trim() };
  const meta = {};
  for (const line of m[1].split('\n')) {
    const trimmed = line.trim();
    const colon = trimmed && !trimmed.startsWith('#') ? trimmed.indexOf(':') : -1;
    if (colon <= 0) continue;
    let val = trimmed.slice(colon + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    meta[trimmed.slice(0, colon).trim().toLowerCase()] = val;
  }
  return { meta, body: text.slice(m[0].length).trim() };
}

function firstLineDescription(body) {
  for (const line of String(body || '').split('\n')) {
    const cleaned = line.replace(/^#+\s*/, '').trim();
    if (cleaned) return cleaned.slice(0, 160);
  }
  return '';
}

const normalizeSkillId = (raw) =>
  String(raw || '').trim().toLowerCase().replace(/^\/+/, '').replace(/[^a-z0-9:._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

function buildSkillItem(meta, body, fallbackName, source) {
  const name = String(meta.name || fallbackName).trim();
  const id = normalizeSkillId(meta.id || name || fallbackName);
  if (!id || !body) return null;
  return {
    id, name: name || id, description: String(meta.description || firstLineDescription(body)).trim().slice(0, 200),
    prompt: body, source, agent: String(meta.agent || '').trim(), mode: String(meta.mode || '').trim(),
  };
}

async function readSkillFile(filePath, maxBytes, fallbackName, source) {
  const content = await readTextSafe(filePath, maxBytes);
  if (content === null) return null;
  const { meta, body } = parseFrontmatter(content);
  return buildSkillItem(meta, body, fallbackName, source);
}

async function scanMarkdownCommandsDir(dirPath, source, prefix = '', depth = 0) {
  if (depth > 2) return [];
  const entries = await fsp.readdir(dirPath, { withFileTypes: true }).catch(() => null);
  if (!entries) return [];
  const results = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await scanMarkdownCommandsDir(full, source, prefix ? `${prefix}:${entry.name}` : entry.name, depth + 1)));
    } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
      const stem = entry.name.replace(/\.md$/i, '');
      const item = await readSkillFile(full, 128 * 1024, prefix ? `${prefix}:${stem}` : stem, source);
      if (item) results.push(item);
    }
  }
  return results;
}

async function scanSkillsSubdirs(skillsRoot, source) {
  const entries = await fsp.readdir(skillsRoot, { withFileTypes: true }).catch(() => null);
  if (!entries) return [];
  const results = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
    const item = await readSkillFile(path.join(skillsRoot, entry.name, 'SKILL.md'), 256 * 1024, entry.name, source);
    if (item) results.push(item);
  }
  return results;
}

/** Load and merge workspace/user markdown slash commands, SKILL.md files, and extra SQLite recipes. */
export async function loadWorkspaceSkills(cwd, extraRecipes = [], { homeDir = os.homedir(), includeExternalSkills = true } = {}) {
  const resolvedCwd = cwd && String(cwd).trim() ? path.resolve(String(cwd).trim()) : '';
  const resolvedHome = homeDir && String(homeDir).trim() ? path.resolve(String(homeDir).trim()) : '';
  const scanSpecs = [
    resolvedCwd && [scanMarkdownCommandsDir, path.join(resolvedCwd, '.agent-hub', 'commands'), 'workspace-hub'],
    resolvedCwd && [scanSkillsSubdirs, path.join(resolvedCwd, '.agent-hub', 'skills'), 'workspace-skill'],
    resolvedCwd && [scanMarkdownCommandsDir, path.join(resolvedCwd, '.claude', 'commands'), 'workspace-claude'],
    resolvedHome && [scanMarkdownCommandsDir, path.join(resolvedHome, '.agent-hub', 'commands'), 'user-hub'],
    includeExternalSkills && resolvedHome && [scanSkillsSubdirs, path.join(resolvedHome, '.hermes', 'skills'), 'hermes-skill'],
    includeExternalSkills && resolvedHome && [scanSkillsSubdirs, path.join(resolvedHome, '.agents', 'skills'), 'agents-skill'],
  ];
  const buckets = await Promise.all(scanSpecs.map((spec) => (spec ? spec[0](spec[1], spec[2]) : [])));
  const normalizedExtras = (Array.isArray(extraRecipes) ? extraRecipes : [])
    .filter((r) => r && typeof r === 'object')
    .map((r) => buildSkillItem(r, String(r.prompt || r.template || r.body || '').trim(), String(r.name || r.id || '').trim(), String(r.source || 'recipe').trim()))
    .filter(Boolean);

  const seen = new Set(), merged = [];
  for (const bucket of [...buckets, normalizedExtras]) {
    for (const item of bucket) if (!seen.has(item.id)) { seen.add(item.id); merged.push(item); }
  }
  return merged;
}

function formatYamlValue(val) {
  const s = String(val || '').replace(/[\r\n]+/g, ' ').trim();
  return !s ? '' : /[:#"'[\]{},&*?|>!%@`]/.test(s) ? JSON.stringify(s) : s;
}

function validateSkillSlug(raw, errMsg) {
  const slug = normalizeSkillId(raw).replace(/:/g, '-');
  if (!SAFE_SKILL_SLUG_RE.test(slug) || slug.includes('..')) throw statusError(400, errMsg);
  return slug;
}

/** Persist an agentskills.io-compatible skill or slash command safely inside `cwd`. */
export async function saveWorkspaceSkill(cwd, { id = '', name = '', description = '', prompt = '', agent = '', mode = '', kind = 'skill' } = {}) {
  const resolvedCwd = path.resolve(String(cwd || ''));
  if (!(await fsp.stat(resolvedCwd).catch(() => null))?.isDirectory()) throw statusError(400, `Workspace directory does not exist: ${resolvedCwd}`);
  const slug = validateSkillSlug(id || name, 'Skill slug must match /^[a-z0-9][a-z0-9._-]{0,63}$/ without ".."');
  const body = String(prompt || '').trim();
  if (!body || body.length > 128 * 1024) throw statusError(400, 'Skill prompt is required (<= 128 KB)');

  const cleanKind = kind === 'command' ? 'command' : 'skill';
  const cleanName = String(name || slug).trim().slice(0, 80);
  const cleanDesc = String(description || firstLineDescription(body)).trim().slice(0, 200);
  const cleanAgent = String(agent || '').trim().slice(0, 48);
  const cleanMode = String(mode || '').trim().slice(0, 32);

  const fmLines = [
    '---',
    `name: ${formatYamlValue(cleanName)}`,
    normalizeSkillId(cleanName) !== slug && `id: ${slug}`,
    cleanDesc && `description: ${formatYamlValue(cleanDesc)}`,
    cleanAgent && `agent: ${formatYamlValue(cleanAgent)}`,
    cleanMode && `mode: ${formatYamlValue(cleanMode)}`,
    '---', '', body, '',
  ].filter((l) => l !== false && l !== null && l !== undefined);

  const filePath = cleanKind === 'command'
    ? path.join(resolvedCwd, '.agent-hub', 'commands', `${slug}.md`)
    : path.join(resolvedCwd, '.agent-hub', 'skills', slug, 'SKILL.md');
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, fmLines.join('\n'), 'utf8');
  return {
    ok: true,
    skill: {
      id: slug, name: cleanName, description: cleanDesc, prompt: body,
      source: cleanKind === 'command' ? 'workspace-hub' : 'workspace-skill', agent: cleanAgent, mode: cleanMode,
    },
    filePath,
  };
}

export async function deleteWorkspaceSkill(cwd, rawId) {
  const resolvedCwd = path.resolve(String(cwd || ''));
  const slug = validateSkillSlug(rawId, 'Invalid skill id');
  const cmdFile = path.join(resolvedCwd, '.agent-hub', 'commands', `${slug}.md`);
  const skillDir = path.join(resolvedCwd, '.agent-hub', 'skills', slug);
  const skillFile = path.join(skillDir, 'SKILL.md');
  let deleted = false;
  for (const file of [cmdFile, skillFile]) {
    try { await fsp.unlink(file); } catch (err) { if (err.code === 'ENOENT') continue; throw err; }
    deleted = true;
    // Preserve sibling notes/scripts in a skill directory; only remove when empty.
    if (file === skillFile) {
      await fsp.rmdir(skillDir).catch((err) => { if (!['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes(err.code)) throw err; });
    }
  }
  return { ok: true, id: slug, deleted };
}

/** Expand `$ARGUMENTS` and positional `$1`..`$9` placeholders in a skill prompt template in a single pass. */
export function expandSkillPrompt(template, argsText = '', { appendUnusedArgs = false } = {}) {
  const trimmedArgs = String(argsText ?? '').trim();
  const positional = tokenizeArgs(trimmedArgs);
  let matched = false;
  const expanded = String(template ?? '').replace(/\$ARGUMENTS|\$([1-9])(?!\d)/g, (token, digit) => {
    matched = true;
    return token === '$ARGUMENTS' ? trimmedArgs : positional[Number(digit) - 1] ?? '';
  });
  return appendUnusedArgs && !matched && trimmedArgs ? `${expanded}\n\n${trimmedArgs}` : expanded;
}

// ---------------- 3. Pure-JS 5-Field Cron Matcher ----------------

const CRON_SHORTCUTS = Object.freeze({
  '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@hourly': '0 * * * *',
});
const MONTH_NAMES = Object.fromEntries('jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').map((m, i) => [m, i + 1]));
const DOW_NAMES = Object.fromEntries('sun mon tue wed thu fri sat'.split(' ').map((d, i) => [d, i]));

function parseCronValue(raw, names) {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean) return null;
  if (names && Object.prototype.hasOwnProperty.call(names, clean)) return names[clean];
  return /^\d+$/.test(clean) ? Number.parseInt(clean, 10) : null;
}

function parseCronField(fieldStr, min, max, names = null, isDow = false) {
  const raw = String(fieldStr || '').trim();
  if (!raw) return null;
  const values = new Set(), maxAllowed = isDow ? 7 : max;
  const addRange = (lo, hi, step) => { for (let v = lo; v <= hi; v += step) values.add(isDow && v === 7 ? 0 : v); };

  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) return null;
    const slashParts = trimmed.split('/');
    if (slashParts.length > 2) return null;
    const [base, stepRaw] = slashParts;
    const step = stepRaw === undefined ? 1 : /^\d+$/.test(stepRaw) ? Number.parseInt(stepRaw, 10) : 0;
    if (step <= 0) return null;

    if (base === '*') {
      addRange(min, max, step);
    } else if (base.includes('-')) {
      const bounds = base.split('-');
      if (bounds.length !== 2) return null;
      const start = parseCronValue(bounds[0], names), end = parseCronValue(bounds[1], names);
      if (start === null || end === null || start < min || end > maxAllowed || start > end) return null;
      addRange(start, end, step);
    } else {
      const val = parseCronValue(base, names);
      if (val === null || val < min || val > maxAllowed) return null;
      const single = isDow && val === 7 ? 0 : val;
      if (stepRaw !== undefined) addRange(single, max, step);
      else values.add(single);
    }
  }
  return values.size > 0 ? { wildcard: raw === '*', values } : null;
}

function parseCronExpression(expr) {
  const trimmed = String(expr ?? '').trim();
  if (!trimmed) return null;
  const fields = (CRON_SHORTCUTS[trimmed.toLowerCase()] || trimmed).split(/\s+/);
  if (fields.length !== 5) return null;
  const minute = parseCronField(fields[0], 0, 59);
  const hour = parseCronField(fields[1], 0, 23);
  const dom = parseCronField(fields[2], 1, 31);
  const month = parseCronField(fields[3], 1, 12, MONTH_NAMES);
  const dow = parseCronField(fields[4], 0, 6, DOW_NAMES, true);
  return minute && hour && dom && month && dow ? { minute, hour, dom, month, dow } : null;
}

export function validateCron(expr) {
  return parseCronExpression(expr) ? { ok: true } : { ok: false, error: `Invalid cron expression: '${String(expr ?? '')}'` };
}

/** Pure-JS 5-field cron matcher (`min hour dom mon dow` + `@hourly`, `@daily`, `@weekly`, `@monthly`, `@yearly`). */
export function matchesCron(expr, date = new Date(), { utc = false } = {}) {
  const parsed = parseCronExpression(expr);
  if (!parsed) return false;
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return false;
  const min = utc ? d.getUTCMinutes() : d.getMinutes();
  const hr = utc ? d.getUTCHours() : d.getHours();
  const day = utc ? d.getUTCDate() : d.getDate();
  const mon = (utc ? d.getUTCMonth() : d.getMonth()) + 1;
  const weekday = utc ? d.getUTCDay() : d.getDay();
  if (!parsed.minute.values.has(min) || !parsed.hour.values.has(hr) || !parsed.month.values.has(mon)) return false;
  const domMatch = parsed.dom.values.has(day), dowMatch = parsed.dow.values.has(weekday);
  return !parsed.dom.wildcard && !parsed.dow.wildcard ? domMatch || dowMatch : domMatch && dowMatch;
}

// ---------------- 4. Glob Matching & Automation + Hooks Engine ----------------

function globToRegExp(glob) {
  const s = String(glob || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  let out = '^';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '*') {
      if (s[i + 1] === '*') { out += s[i + 2] === '/' ? '(?:.*/)?' : '.*'; i += s[i + 2] === '/' ? 2 : 1; }
      else out += '[^/]*';
    } else if (ch === '?') out += '[^/]';
    else out += '.+^${}()|[]\\'.includes(ch) ? `\\${ch}` : ch;
  }
  return new RegExp(`${out}$`, IS_WIN ? 'i' : '');
}

export function matchesWatchGlob(relPath, globSpec) {
  const target = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!target || target.split('/').some((seg) => IGNORED_DIRS.has(seg))) return false;
  const patterns = Array.isArray(globSpec) ? globSpec : String(globSpec || '**/*').split(',').map((p) => p.trim()).filter(Boolean);
  if (!patterns.length) return true;
  for (const pat of patterns) {
    const cleanPat = String(pat || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!cleanPat || cleanPat === '**' || cleanPat === '**/*') return true;
    try { if (typeof path.posix.matchesGlob === 'function' && path.posix.matchesGlob(target, cleanPat)) return true; } catch { /* regex fallback */ }
    if (globToRegExp(cleanPat).test(target)) return true;
  }
  return false;
}

const clampInt = (val, min, max, fallback) => Math.max(min, Math.min(max, Number(val) || fallback));

function normalizeAutomation(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const str = (v) => String(v || '').trim();
  const id = str(raw.id);
  if (!id) return null;
  return {
    raw, id, name: str(raw.name || id), enabled: raw.enabled !== false && raw.enabled !== 0,
    triggerKind: str(raw.trigger_kind || raw.triggerKind || raw.type || 'manual').toLowerCase(),
    cronExpr: str(raw.cron_expr || raw.cronExpr || raw.schedule),
    watchCwd: str(raw.watch_cwd || raw.watchCwd || raw.cwd),
    watchGlob: raw.watch_glob || raw.watchGlob || raw.glob || '**/*',
    debounceMs: clampInt(raw.debounce_ms ?? raw.debounceMs, 50, 60_000, 400),
    cooldownMs: Math.max(0, Math.min(3_600_000, Number(raw.cooldown_ms ?? raw.cooldownMs ?? 5000))),
    hookEvent: str(raw.hook_event || raw.hookEvent || raw.event),
    actionKind: str(raw.action_kind || raw.actionKind || (raw.command && !raw.prompt ? 'command' : 'agent')).toLowerCase(),
    prompt: str(raw.prompt), command: str(raw.command), cwd: str(raw.cwd || raw.watch_cwd || raw.watchCwd),
    agent: str(raw.agent), channel: str(raw.channel), workspaceId: str(raw.workspace_id || raw.workspaceId),
    maxRetries: clampInt(raw.max_retries ?? raw.maxRetries, 0, 5, 0),
    timeoutMs: clampInt(raw.timeout_ms ?? raw.timeoutMs, 100, 300_000, 60_000),
  };
}

async function defaultRunHookCommand(command, { cwd = process.cwd(), timeoutMs = 60_000, env = process.env } = {}) {
  const cmdStr = String(command || '').trim();
  const refused = protectedReason('Bash', { command: cmdStr }) || destructiveTerminalReason(cmdStr);
  if (refused) return { ok: false, exitCode: 1, output: '', error: `Hook command refused: ${refused}` };

  const effectiveCwd = cwd || process.cwd();
  const childEnv = buildChildEnv(worktreeEnv(effectiveCwd, env), env);
  let directExec = null;
  if (!SHELL_META_CHAR_RE.test(cmdStr)) {
    const tokens = tokenizeArgs(cmdStr);
    const res = tokens.length ? resolveCommand(tokens[0], { env: childEnv }) : null;
    if (res?.file) directExec = { file: res.file, args: [...(res.prefixArgs || []), ...tokens.slice(1)] };
  }

  let child;
  try {
    child = directExec
      ? spawnDirectProcess(directExec.file, directExec.args, { cwd: effectiveCwd, env: childEnv })
      : await spawnAllowedShellProcess(cmdStr, { cwd: effectiveCwd, env: childEnv });
  } catch (err) {
    return { ok: false, exitCode: 1, output: '', error: err?.message || String(err) };
  }

  return new Promise((resolve) => {
    let settled = false, out = '';
    const finish = (ok, exitCode, error = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, exitCode, output: redactSecrets(out).slice(0, 16_384), error });
    };
    const timer = setTimeout(() => { killTree(child); finish(false, -1, `Hook command timed out after ${timeoutMs}ms`); }, timeoutMs);
    timer.unref?.();
    const append = (chunk) => { if (out.length < 32_768) out += String(chunk); };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
    child.on('error', (err) => finish(false, 1, err?.message || String(err)));
    child.once('close', (code) => {
      const exitCode = typeof code === 'number' ? code : 1;
      finish(exitCode === 0, exitCode, exitCode === 0 ? '' : `Exited with code ${exitCode}`);
    });
  });
}

const pad2 = (n) => String(n).padStart(2, '0');
const minuteStamp = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

/** Create the Automations & Deterministic Local Hooks Engine (cron, file_watch, hooks, manual). */
export function createAutomationEngine({
  listAutomations = () => [],
  getAutomation = null,
  recordRun = () => {},
  onDispatch = async () => ({ ok: true }),
  onHookLog = () => {},
  broadcast = () => {},
  runCommand = defaultRunHookCommand,
  now = () => new Date(),
  autoStart = true,
  retryDelayMs = 1000,
} = {}) {
  const inFlight = new Set(), lastCronMinute = new Map(), lastWatchFiredAt = new Map();
  const watchers = new Map(), activeTimers = new Set(), pendingSleeps = new Set();
  let cronTimer = null, closed = false, reloadVersion = 0;

  const safeCall = async (fn, ...args) => { try { return await fn(...args); } catch { return undefined; } };
  const clearTracked = (t) => { if (t) { clearTimeout(t); activeTimers.delete(t); } };
  const trackTimeout = (fn, ms, { unref = true } = {}) => {
    const t = setTimeout(() => { activeTimers.delete(t); fn(); }, ms);
    if (unref) t.unref?.();
    activeTimers.add(t);
    return t;
  };
  const fetchAutomations = async (fallback = []) => {
    try { const list = await listAutomations(); return Array.isArray(list) ? list.map(normalizeAutomation).filter(Boolean) : fallback; }
    catch { return fallback; }
  };

  async function executeWithRetries(auto, context, watch) {
    const runId = `auto-run-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const startedMs = Date.now(), startedAt = new Date(startedMs).toISOString(), maxAttempts = 1 + auto.maxRetries;
    let attempts = 0, lastError = '', result = null, ok = false;

    const watchChanged = () => watch && (watchers.get(auto.id) !== watch || watch.automation !== auto);
    if (watch) context.assertWatchCurrent = () => {
      if (watchChanged()) throw new Error('File watcher changed during dispatch');
    };
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (watchChanged()) return;
      if (closed) { lastError = 'Automation engine shut down'; break; }
      if (watch && attempt > 1 && (!await refreshWatcher(watch) || watchChanged())) return;
      attempts = attempt;
      try {
        if (auto.actionKind === 'command' && auto.command) {
          result = await runCommand(auto.command, { cwd: auto.cwd || context?.payload?.cwd || process.cwd(), timeoutMs: auto.timeoutMs, automation: auto.raw, context });
          ok = Boolean(result && result.ok !== false);
          if (!ok) lastError = String(result?.error || `Command exited with code ${result?.exitCode ?? 1}`);
        } else {
          result = await onDispatch(auto.raw, { ...context, runId, attempt });
          ok = result === undefined ? true : Boolean(result && result.ok !== false);
          if (!ok) lastError = String(result?.error || 'Dispatch returned failure');
        }
      } catch (err) {
        ok = false;
        lastError = err?.message || String(err);
      }
      if (watchChanged()) return;
      if (ok) break;
      if (attempt < maxAttempts && !closed) {
        await new Promise((resolve) => {
          const done = () => {
            if (watch) watch.wakeRetry = null;
            clearTracked(timer);
            pendingSleeps.delete(done);
            resolve();
          };
          if (watch) watch.wakeRetry = done;
          pendingSleeps.add(done);
          const timer = trackTimeout(done, Math.min(30_000, retryDelayMs * attempt), { unref: false });
        });
      }
    }

    const entry = {
      id: runId, automationId: auto.id, workspace_id: auto.workspaceId || 'default', name: auto.name,
      trigger: context.trigger, event: context.event || '', status: ok ? 'succeeded' : 'failed', ok, attempts,
      error: ok ? '' : lastError, output: typeof result?.output === 'string' ? result.output : '', result: result ?? null,
      startedAt, finishedAt: new Date().toISOString(), durationMs: Math.max(0, Date.now() - startedMs),
    };
    await safeCall(recordRun, entry);
    if (context.trigger === 'hook') await safeCall(onHookLog, entry);
    await safeCall(broadcast, 'automation_run', entry);
    return entry;
  }

  async function runGuarded(auto, context, watch = null) {
    if (closed) return { ok: false, skipped: true, reason: 'closed' };
    if (inFlight.has(auto.id)) return { ok: false, skipped: true, reason: 'already_running', automationId: auto.id };
    inFlight.add(auto.id);
    try {
      const run = await executeWithRetries(auto, context, watch);
      if (!run) return { ok: false, skipped: true, reason: 'watch_changed' };
      return { ok: run.ok, skipped: false, run };
    } finally {
      inFlight.delete(auto.id);
    }
  }

  async function tick(explicitDate) {
    if (closed) return [];
    const date = explicitDate ? (explicitDate instanceof Date ? explicitDate : new Date(explicitDate)) : now();
    const stamp = minuteStamp(date);
    const triggered = [];
    for (const auto of await fetchAutomations()) {
      if (!auto.enabled || auto.triggerKind !== 'cron' || !auto.cronExpr) continue;
      if (lastCronMinute.get(auto.id) === stamp || !matchesCron(auto.cronExpr, date)) continue;
      lastCronMinute.set(auto.id, stamp);
      triggered.push(runGuarded(auto, { trigger: 'cron', scheduledAt: date.toISOString(), minute: stamp }));
    }
    return Promise.all(triggered);
  }

  function scheduleNextMinuteTick() {
    if (closed) return;
    if (cronTimer) { clearTimeout(cronTimer); cronTimer = null; }
    cronTimer = setTimeout(() => {
      cronTimer = null;
      if (closed) return;
      tick().catch(() => {});
      scheduleNextMinuteTick();
    }, Math.max(50, 60_000 - (now().getTime() % 60_000) + 25));
    cronTimer.unref?.();
  }

  function closeWatcher(id) {
    const state = watchers.get(id);
    if (!state) return;
    clearTracked(state.debounceTimer);
    state.wakeRetry?.();
    lastWatchFiredAt.delete(id);
    try { state.watcher.close(); } catch { /* ignore */ }
    watchers.delete(id);
  }

  function attachWatcher(auto) {
    if (closed || !auto.watchCwd) return;
    const watchRoot = path.resolve(auto.watchCwd);
    let watcher;
    try {
      watcher = fs.watch(watchRoot, { recursive: true }, (_eventType, filename) => {
        if (closed || !filename) return;
        const relPosix = String(filename).replace(/\\/g, '/');
        if (!matchesWatchGlob(relPosix, auto.watchGlob)) return;
        const state = watchers.get(auto.id);
        if (state?.watcher !== watcher) return;
        state.pendingFiles.add(relPosix);
        clearTracked(state.debounceTimer);
        state.debounceTimer = trackTimeout(async () => {
          state.debounceTimer = null;
          const files = [...state.pendingFiles];
          state.pendingFiles.clear();
          if (!files.length || !await refreshWatcher(state) || watchers.get(auto.id) !== state) return;
          const nowMs = Date.now(), lastFired = lastWatchFiredAt.get(auto.id) || 0;
          // Guard against backward wall-clock jumps (CE-10): treat negative delta as cooldown elapsed.
          if (auto.cooldownMs > 0 && nowMs >= lastFired && nowMs - lastFired < auto.cooldownMs) return;
          lastWatchFiredAt.set(auto.id, nowMs);
          runGuarded(state.automation, { trigger: 'file_watch', cwd: watchRoot, files }, state).catch(() => {});
        }, auto.debounceMs);
      });
      watcher.on('error', () => { /* non-fatal watcher error */ });
    } catch { return; }
    watchers.set(auto.id, {
      watcher, automation: auto, cwd: watchRoot, glob: JSON.stringify(auto.watchGlob),
      debounceMs: auto.debounceMs, cooldownMs: auto.cooldownMs, debounceTimer: null, pendingFiles: new Set(),
    });
  }

  function reconcileWatcher(id, auto) {
    if (!auto?.enabled || auto.triggerKind !== 'file_watch' || !auto.watchCwd) {
      closeWatcher(id);
      return;
    }
    const existing = watchers.get(id);
    if (existing && existing.cwd === path.resolve(auto.watchCwd) && existing.glob === JSON.stringify(auto.watchGlob)
        && existing.debounceMs === auto.debounceMs && existing.cooldownMs === auto.cooldownMs) {
      // Preserve pending files and unrelated retries. A changed action invalidates only its old retry.
      if (!isDeepStrictEqual(existing.automation.raw, auto.raw)) {
        existing.automation = auto;
        existing.wakeRetry?.();
      }
      return;
    }
    closeWatcher(id);
    attachWatcher(auto);
  }

  // A parent can change between the filesystem event and dispatch, even without a route reload.
  async function refreshWatcher(state) {
    const before = state.automation;
    const { id } = before;
    if (watchers.get(id) !== state) return false;
    let auto;
    try {
      auto = getAutomation
        ? normalizeAutomation(await getAutomation(id))
        : (await listAutomations()).map(normalizeAutomation).find((row) => row?.id === id);
    } catch {
      // A failed lookup cannot authorize dispatch, but does not prove the rule was removed.
      return false;
    }
    if (watchers.get(id) === state && state.automation === before) reconcileWatcher(id, auto);
    return watchers.get(id) === state;
  }

  async function reload() {
    if (closed) return { ok: false, watchers: 0 };
    const version = ++reloadVersion;
    const rows = await fetchAutomations(null);
    if (!rows || closed || version !== reloadVersion) return { ok: false, watchers: watchers.size };
    const desiredIds = new Set();
    for (const auto of rows) {
      if (auto.triggerKind !== 'file_watch') continue;
      desiredIds.add(auto.id);
      reconcileWatcher(auto.id, auto);
    }
    for (const id of [...watchers.keys()]) if (!desiredIds.has(id)) closeWatcher(id);
    return { ok: true, watchers: watchers.size };
  }

  /** Fire deterministic local hooks asynchronously without blocking or throwing back to callers. */
  async function fireHook(eventName, payload = {}) {
    if (closed) return [];
    const cleanEvent = String(eventName || '').trim();
    if (!cleanEvent) return [];
    const matching = (await fetchAutomations()).filter(
      (a) =>
        a.enabled && a.triggerKind === 'hook' && (a.hookEvent === cleanEvent || a.hookEvent === '*') &&
        (!a.workspaceId || !payload?.workspaceId || a.workspaceId === payload.workspaceId) &&
        (!a.channel || !payload?.channel || a.channel === payload.channel),
    );
    return Promise.all(
      matching.map((auto) =>
        runGuarded(auto, { trigger: 'hook', event: cleanEvent, payload }).catch((err) => ({ ok: false, skipped: false, error: err?.message || String(err) })),
      ),
    );
  }

  async function triggerManual(id, payload = {}) {
    if (closed) return { ok: false, error: 'Automation engine is shut down' };
    const cleanId = String(id || '').trim();
    if (!cleanId) return { ok: false, error: 'Automation id is required' };
    const auto = (await fetchAutomations()).find((a) => a.id === cleanId);
    if (!auto) return { ok: false, notFound: true, error: `Automation '${cleanId}' not found` };
    return runGuarded(auto, { trigger: payload?.trigger || 'manual', payload });
  }

  const start = () => { if (!closed && !cronTimer) scheduleNextMinuteTick(); };

  async function shutdown() {
    closed = true;
    if (cronTimer) { clearTimeout(cronTimer); cronTimer = null; }
    for (const id of [...watchers.keys()]) closeWatcher(id);
    for (const t of activeTimers) clearTimeout(t);
    activeTimers.clear();
    for (const wake of [...pendingSleeps]) wake();
    pendingSleeps.clear();
  }

  const getStatus = () => ({
    running: !closed, cronActive: Boolean(cronTimer), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    watcherCount: watchers.size, watching: [...watchers.keys()], inFlight: [...inFlight],
  });

  if (autoStart) start();
  return { start, tick, fireHook, triggerManual, reload, shutdown, getStatus };
}
