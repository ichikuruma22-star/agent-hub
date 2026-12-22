// Zero-dependency Worktree Command & Terminal Runner + CSP-Safe ANSI Parser + Project Preset Detector.
// Uses Node >=22.13.0 built-ins only. Enforces protectedReason() and destructive-command guards,
// resolves Windows shims safely, enforces timeout caps (default 120s, max 600s), kills full process
// trees on stop/timeout/shutdown, and emits structured CSP-safe ANSI segments (CSS classes only).

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathExists, readTextSafe, statusError, truncateUtf8Bytes } from './git.mjs';
import { buildChildEnv, killTree as defaultKillTree, resolveCommand as defaultResolveCommand } from './runners/env.mjs';
import { protectedReason as defaultProtectedReason } from './runners/protected.mjs';
import { redactSecrets } from './runners/schema.mjs';
import { worktreeEnv } from './worktrees.mjs';

export const DEFAULT_TIMEOUT_MS = 120_000;
export const MAX_TIMEOUT_MS = 600_000;
export const DEFAULT_MAX_BUFFER_BYTES = 128 * 1024;
export const SHELL_META_CHAR_RE = /[|&;<>`$()\n\r*?{}~]/;

const IS_WIN = process.platform === 'win32';
const ANSI_COLORS = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
const ANSI_BASE16 = [...ANSI_COLORS, ...ANSI_COLORS.map((c) => `bright-${c}`)];
const SGR_FLAG_ON = { 1: 'bold', 2: 'dim', 3: 'italic', 4: 'underline', 9: 'strike' };
const SGR_FLAG_OFF = { 23: 'italic', 24: 'underline', 29: 'strike' };
const SGR_FLAGS = ['bold', 'dim', 'italic', 'underline', 'strike'];

// Strip OSC (BEL/ST), DCS/SOS/PM/APC, non-SGR CSI, charset selects, and single-char ESC before SGR parsing.
const UNSAFE_ESC_RE =
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[PX^_][\s\S]*?(?:\x1b\\|\x07|$)|\x1b\[[0-?]*[ -/]*[@A-LN-Za-ln-z~]|\x1b[()][A-Za-z0-9]|\x1b[@A-Z\\\]^_\-=>78]/g;
const SGR_RE = /\x1b\[([0-9;]*)m/g;
const STRAY_CTRL_RE = /[\x00-\x08\x0b-\x1f\x7f]/g; // Keep \t and \n

const emptyAnsiState = () => ({ fg: '', bg: '', bold: false, dim: false, italic: false, underline: false, strike: false });

function buildAnsiClass(state) {
  return [state.fg, state.bg, ...SGR_FLAGS.filter((f) => state[f]).map((f) => `ansi-${f}`)].filter(Boolean).join(' ');
}

function applySgrCodes(state, rawParams) {
  const parts = rawParams === '' ? [0] : rawParams.split(';').map((p) => (p === '' ? 0 : Number.parseInt(p, 10)));
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i];
    if (!Number.isFinite(code)) continue;
    if (code === 0) Object.assign(state, emptyAnsiState());
    else if (SGR_FLAG_ON[code]) state[SGR_FLAG_ON[code]] = true;
    else if (SGR_FLAG_OFF[code]) state[SGR_FLAG_OFF[code]] = false;
    else if (code === 22) { state.bold = false; state.dim = false; }
    else if (code === 39) state.fg = '';
    else if (code === 49) state.bg = '';
    else if (code >= 30 && code <= 37) state.fg = `ansi-${ANSI_COLORS[code - 30]}`;
    else if (code >= 90 && code <= 97) state.fg = `ansi-bright-${ANSI_COLORS[code - 90]}`;
    else if (code >= 40 && code <= 47) state.bg = `ansi-bg-${ANSI_COLORS[code - 40]}`;
    else if (code >= 100 && code <= 107) state.bg = `ansi-bg-bright-${ANSI_COLORS[code - 100]}`;
    else if (code === 38 || code === 48) {
      // Consume 256-color (5;n) or truecolor (2;r;g;b) safely without inline styles (strict CSP).
      const mode = parts[i + 1];
      if (mode === 5 && i + 2 < parts.length) {
        const idx = parts[i + 2];
        if (idx >= 0 && idx < 16) state[code === 38 ? 'fg' : 'bg'] = `${code === 38 ? 'ansi-' : 'ansi-bg-'}${ANSI_BASE16[idx]}`;
        i += 2;
      } else if (mode === 2 && i + 4 < parts.length) i += 4;
    }
  }
}

/** Convert ANSI SGR escape sequences into CSP-safe structured segments `[{ text, cls }]`. */
export function parseAnsi(text) {
  const raw = String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!raw) return [];
  const sanitized = raw.replace(UNSAFE_ESC_RE, '');
  const state = emptyAnsiState();
  const segments = [];
  let lastIndex = 0;
  SGR_RE.lastIndex = 0;

  const pushText = (chunk) => {
    const clean = chunk.replace(STRAY_CTRL_RE, '');
    if (!clean) return;
    const cls = buildAnsiClass(state);
    const prev = segments[segments.length - 1];
    if (prev && prev.cls === cls) prev.text += clean;
    else segments.push({ text: clean, cls });
  };
  for (let match; (match = SGR_RE.exec(sanitized)) !== null; ) {
    if (match.index > lastIndex) pushText(sanitized.slice(lastIndex, match.index));
    applySgrCodes(state, match[1] || '');
    lastIndex = SGR_RE.lastIndex;
  }
  if (lastIndex < sanitized.length) pushText(sanitized.slice(lastIndex));
  return segments;
}

// ---------------- Safe Project Command Presets ----------------

const LOCKFILE_PMS = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lockb', 'bun'], ['bun.lock', 'bun']];
const STATIC_PRESETS = {
  cargo: [['cargo-test', 'Cargo Test', 'cargo test', 'test'], ['cargo-clippy', 'Clippy', 'cargo clippy -- -D warnings', 'lint'], ['cargo-build', 'Cargo Build', 'cargo build', 'build']],
  go: [['go-test', 'Go Test', 'go test ./...', 'test'], ['go-vet', 'Go Vet', 'go vet ./...', 'lint'], ['go-build', 'Go Build', 'go build ./...', 'build']],
};
const runScriptCmd = (pm, script) => (script === 'test' ? `${pm} test` : pm === 'yarn' ? `yarn ${script}` : `${pm} run ${script}`);

async function detectPackageManager(cwd) {
  const found = await Promise.all(LOCKFILE_PMS.map(([file]) => pathExists(path.join(cwd, file))));
  const idx = found.findIndex(Boolean);
  return idx === -1 ? 'npm' : LOCKFILE_PMS[idx][1];
}

/** Inspect workspace project manifests asynchronously and return 3-6 safe quick presets. */
export async function detectPresets(cwd) {
  const dir = cwd && String(cwd).trim() ? path.resolve(String(cwd).trim()) : process.cwd();
  if (!(await fs.stat(dir).catch(() => null))?.isDirectory()) return [];

  const [pkgRaw, cargoRaw, pyRaw, goRaw, makeRaw, isGit] = await Promise.all([
    readTextSafe(path.join(dir, 'package.json')),
    readTextSafe(path.join(dir, 'Cargo.toml')),
    readTextSafe(path.join(dir, 'pyproject.toml')),
    readTextSafe(path.join(dir, 'go.mod')),
    readTextSafe(path.join(dir, 'Makefile')),
    pathExists(path.join(dir, '.git')),
  ]);

  const presets = [], seenCmds = new Set(), seenIds = new Set();
  const add = (id, label, command, category) => {
    if (presets.length >= 6 || seenCmds.has(command) || seenIds.has(id)) return;
    if (defaultProtectedReason('Bash', { command }) || destructiveTerminalReason(command)) return;
    seenCmds.add(command);
    seenIds.add(id);
    presets.push({ id, label, command, category });
  };

  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw);
      const scripts = pkg && typeof pkg.scripts === 'object' && pkg.scripts ? pkg.scripts : {};
      const pm = await detectPackageManager(dir);
      if (scripts.test) add('test', 'Tests', runScriptCmd(pm, 'test'), 'test');
      if (scripts.lint) add('lint', 'Lint', runScriptCmd(pm, 'lint'), 'lint');
      else if (scripts.check) add('check', 'Check', runScriptCmd(pm, 'check'), 'lint');
      if (scripts.typecheck) add('typecheck', 'Typecheck', runScriptCmd(pm, 'typecheck'), 'check');
      if (scripts.build) add('build', 'Build', runScriptCmd(pm, 'build'), 'build');
    } catch { /* malformed package.json */ }
  }
  if (cargoRaw) for (const p of STATIC_PRESETS.cargo) add(...p);
  if (pyRaw) {
    add('pytest', 'Tests', 'pytest', 'test');
    if (/ruff/i.test(pyRaw)) add('ruff', 'Lint', 'ruff check .', 'lint');
  }
  if (goRaw) for (const p of STATIC_PRESETS.go) add(...p);
  if (makeRaw && presets.length < 5) {
    const targets = new Set([...makeRaw.matchAll(/^([a-zA-Z0-9_-]+)\s*:/gm)].map((m) => m[1]));
    for (const [name, label, cat] of [['test', 'Make Test', 'test'], ['lint', 'Make Lint', 'lint'], ['build', 'Make Build', 'build']]) {
      if (targets.has(name)) add(`make-${name}`, label, `make ${name}`, cat);
    }
  }
  if (isGit) {
    add('git-status', 'Git Status', 'git status -sb', 'git');
    if (presets.length < 4) add('git-diff', 'Diff Stat', 'git diff --stat', 'git');
    if (presets.length < 4) add('git-log', 'Recent Commits', 'git log -n 10 --oneline', 'git');
  }
  return presets.slice(0, 6);
}

// ---------------- Destructive Command Guard & Safe Execution ----------------

const DESTRUCTIVE_TERMINAL_RES = [
  { re: /\brm\s+(?:-[a-eg-qs-zA-EG-QS-Z]*[rf][a-zA-Z]*\s+)+(?:\/|~|\$HOME|\*|\.\.)(?:\s|$|[;&|])/i, reason: 'recursive delete targeting root, home, or wildcard' },
  { re: /\brm\s+-[a-qs-zA-QS-Z]*r[a-zA-Z]*\s+-[a-eg-zA-EG-Z]*f[a-zA-Z]*\s+(?:\/|~|\*|\.\.)(?:\s|$|[;&|])/i, reason: 'recursive delete targeting root, home, or wildcard' },
  { re: /\b(?:mkfs(?:\.[a-z0-9]+)?|fdisk|parted|wipefs)\b/i, reason: 'disk formatting/partitioning command' },
  { re: /\bdd\b[^\n]*\bof=\/dev\/(?:sd|nvme|hd|vd|disk|xvd)/i, reason: 'raw block device write' },
  { re: /\bformat\s+[a-z]:/i, reason: 'Windows volume format command' },
  { re: /\b(?:shutdown|reboot|poweroff|halt)\b/i, reason: 'system shutdown/reboot command' },
  { re: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: 'fork bomb pattern' },
  { re: /\bRemove-Item\b[^\n]*(?:-Recurse|-Force)[^\n]*(?:[A-Za-z]:\\(?:\s|$|["'])|\/(?:\s|$|["'])|\$HOME|~)/i, reason: 'destructive recursive Remove-Item' },
  { re: /\b(?:rd|rmdir)\s+(?:\/s\s+\/q|\/q\s+\/s)\s+(?:[A-Za-z]:\\|\/)/i, reason: 'destructive recursive directory wipe' },
  { re: /\bgit(?:\.exe)?\s+push\b[^\n]*(?:--force(?!=|-with-lease|-if-includes)(?:\s|$)|-f(?:\s|$))/i, reason: 'force push to remote' },
];

// Static allowlist of direct developer toolchain binaries (resolved cleanly without a shell).
const SAFE_DIRECT_BINARIES = new Map(
  (
    'node npm npx pnpm yarn bun deno git gh cargo rustc rustup go python python3 pip pip3 pytest uv ruff mypy ' +
    'make cmake mvn gradle dotnet ruby bundle php composer tsc eslint prettier vitest jest biome docker kubectl ' +
    'terraform rg fd grep find ls cat head tail wc sort uniq diff echo pwd which where true false jq sed awk tr ' +
    'cut tee xargs sleep date uname whoami env claude codex gemini agy opencode qwen kimi copilot'
  ).split(' ').map((bin) => [bin, bin]),
);

const ALLOWED_POSIX_SHELLS = Object.freeze(['/bin/sh', '/bin/bash', '/bin/zsh']);
const TIMEOUT_WATCHDOG_TICK_MS = 100;

export function destructiveTerminalReason(command) {
  const cmd = String(command || '').trim();
  for (const rule of DESTRUCTIVE_TERMINAL_RES) if (rule.re.test(cmd)) return rule.reason;
  return '';
}

export function tokenizeArgs(input, { shellSafe = false } = {}) {
  const s = String(input || '').trim();
  if (!s) return [];
  const tokens = [];
  let cur = '', quote = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (shellSafe && quote === '"' && (ch === '$' || ch === '`')) return null;
      if (ch === '\\' && quote === '"' && i + 1 < s.length && (s[i + 1] === '"' || s[i + 1] === '\\')) cur += s[++i];
      else if (ch === quote) quote = '';
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (shellSafe && SHELL_META_CHAR_RE.test(ch)) return null;
    else if (/\s/.test(ch)) { if (cur.length > 0) { tokens.push(cur); cur = ''; } }
    else cur += ch;
  }
  if (shellSafe && quote) return null;
  if (cur.length > 0) tokens.push(cur);
  return tokens;
}

function resolveStaticDirectBinary(rawBin, childEnv, resolveCommandFn) {
  const s = String(rawBin || '').trim();
  if (!s) return null;
  if (IS_WIN ? s.toLowerCase() === process.execPath.toLowerCase() : s === process.execPath) return { file: process.execPath, prefixArgs: [] };
  if (s.includes('/') || s.includes('\\')) return null;
  const literalBin = SAFE_DIRECT_BINARIES.get(s.toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/i, ''));
  const resolved = literalBin && typeof resolveCommandFn === 'function' ? resolveCommandFn(literalBin, { env: childEnv }) : null;
  return resolved?.file ? { file: resolved.file, prefixArgs: Array.isArray(resolved.prefixArgs) ? resolved.prefixArgs : [] } : null;
}

export function spawnDirectProcess(file, args, { cwd, env }) {
  return spawn(file, args, { cwd, env, shell: false, windowsHide: true, detached: !IS_WIN, stdio: ['ignore', 'pipe', 'pipe'] });
}

export async function spawnAllowedShellProcess(cmdStr, { cwd, env }) {
  let file = 'cmd.exe', args = ['/d', '/q', '/k', '@echo off'], input = `${cmdStr}\r\nexit %ERRORLEVEL%\r\n`;
  if (!IS_WIN) {
    file = ALLOWED_POSIX_SHELLS[0];
    for (const shellPath of ALLOWED_POSIX_SHELLS) if (await pathExists(shellPath)) { file = shellPath; break; }
    args = ['-s'];
    input = `${cmdStr}\n`;
  }
  const child = spawn(file, args, { cwd, env, shell: false, windowsHide: true, detached: !IS_WIN, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin?.on('error', () => {});
  child.stdin?.end(input);
  return child;
}

function killProcessTreeSafely(child, killTreeFn) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try { killTreeFn(child); } catch { /* fallback below */ }
  if (IS_WIN || !child.pid) return;
  const signal = (sig) => {
    try { process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch { /* ignore */ } }
  };
  signal('SIGTERM');
  setTimeout(() => { if (child.exitCode === null && child.signalCode === null) signal('SIGKILL'); }, 1500).unref?.();
}

/**
 * Create a scoped Worktree Command & Terminal Manager with live streaming events,
 * protected/destructive command guards, bounded UTF-8 buffers, timeouts, and clean tree teardown.
 */
export function createTerminalManager({
  onEvent = () => {},
  resolveCommand = defaultResolveCommand,
  protectedReason = defaultProtectedReason,
  killTree = defaultKillTree,
  maxBufferBytes = DEFAULT_MAX_BUFFER_BYTES,
  maxRuns = 50,
  baseEnv = process.env,
} = {}) {
  const runs = new Map();
  const bufferCap = Math.max(64, Number(maxBufferBytes) || DEFAULT_MAX_BUFFER_BYTES);
  const runCap = Math.max(5, Number(maxRuns) || 50);
  let closed = false;

  const safeEmit = (eventName, payload) => { try { onEvent(eventName, payload); } catch { /* ignore subscriber errors */ } };
  const baseMeta = (r) => ({ id: r.id, cwd: r.cwd, command: r.command, channel: r.channel, workspaceId: r.workspaceId, label: r.label });
  const toPublic = (r) => ({
    ...baseMeta(r), status: r.status, pid: r.pid, exitCode: r.exitCode, signal: r.signal,
    startedAt: r.startedAt, finishedAt: r.finishedAt, durationMs: r.finishedAt ? r.durationMs : Date.now() - r.startedMs,
    output: r.output, segments: parseAnsi(r.output), truncated: r.truncated,
  });

  const appendChunk = (r, stream, rawText) => {
    const cleanText = redactSecrets(String(rawText ?? ''));
    if (!cleanText) return;
    r.seq += 1;
    if (r.bufferBytes < bufferCap) {
      const { text: piece, truncated, byteLength } = truncateUtf8Bytes(cleanText, bufferCap - r.bufferBytes);
      r.output += piece;
      r.bufferBytes += byteLength;
      if (truncated) r.truncated = true;
    } else {
      r.truncated = true;
    }
    safeEmit('term_chunk', {
      id: r.id, stream, text: cleanText, segments: parseAnsi(cleanText),
      seq: r.seq, ts: new Date().toISOString(), workspaceId: r.workspaceId, channel: r.channel,
    });
  };

  async function run({ cwd, command, channel = 'general', workspaceId = 'default', label = '', timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    if (closed) throw statusError(503, 'Terminal manager is shutting down');
    const rawCwd = String(cwd || '').trim();
    if (!rawCwd || /[\0\r\n]/.test(rawCwd)) throw statusError(400, 'Valid working directory (cwd) is required');
    const resolvedCwd = path.resolve(rawCwd);
    const cwdStat = await fs.stat(resolvedCwd).catch(() => null);
    if (!cwdStat) throw statusError(400, `Working directory does not exist: ${resolvedCwd}`);
    if (!cwdStat.isDirectory()) throw statusError(400, `Working path is not a directory: ${resolvedCwd}`);

    const isArrayCmd = Array.isArray(command);
    const cmdStr = (isArrayCmd ? command.map((c) => String(c ?? '')).join(' ') : String(command ?? '')).trim();
    if (!cmdStr || cmdStr.length > 4096 || cmdStr.includes('\0')) {
      throw statusError(400, 'Command must be a non-empty string (<= 4096 chars)');
    }
    const prot = typeof protectedReason === 'function' ? protectedReason('Bash', { command: cmdStr }) : '';
    if (prot) throw statusError(403, `Command refused: ${typeof prot === 'string' ? prot : prot.label || 'protected command'}`);
    const destructive = destructiveTerminalReason(cmdStr);
    if (destructive) throw statusError(403, `Command refused: ${destructive}`);

    const effectiveTimeout = Math.min(MAX_TIMEOUT_MS, Math.max(100, Number.isFinite(Number(timeoutMs)) ? Math.floor(Number(timeoutMs)) : DEFAULT_TIMEOUT_MS));
    const childEnv = buildChildEnv({ FORCE_COLOR: '1', CLICOLOR_FORCE: '1', ...worktreeEnv(resolvedCwd, baseEnv) }, baseEnv);
    const tokens = isArrayCmd ? command.map((c) => String(c ?? '')) : tokenizeArgs(cmdStr, { shellSafe: true });
    const resolved = tokens?.length ? resolveStaticDirectBinary(tokens[0], childEnv, resolveCommand) : null;
    const directExec = resolved ? { file: resolved.file, args: [...resolved.prefixArgs, ...tokens.slice(1)] } : null;

    const id = `term-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const startedMs = Date.now();
    let resolveDone;
    const donePromise = new Promise((resolve) => { resolveDone = resolve; });
    const record = {
      id, cwd: resolvedCwd, command: cmdStr, channel: String(channel || 'general'), workspaceId: String(workspaceId || 'default'),
      label: String(label || '').trim().slice(0, 120) || cmdStr.slice(0, 60), status: 'running', pid: null, exitCode: null,
      signal: null, startedMs, startedAt: new Date(startedMs).toISOString(), finishedAt: null, durationMs: 0, output: '',
      bufferBytes: 0, truncated: false, seq: 0, child: null, timer: null, timedOut: false, stopped: false, settled: false,
      donePromise, resolveDone,
    };
    runs.set(id, record);
    for (const [oldId, oldRun] of runs) {
      if (runs.size <= runCap) break;
      if (oldRun.status !== 'running') runs.delete(oldId);
    }

    const clearWatchdog = () => { if (record.timer) { clearInterval(record.timer); record.timer = null; } };
    const finalize = (code, signal) => {
      if (record.settled) return;
      record.settled = true;
      clearWatchdog();
      record.child = null;
      record.exitCode = typeof code === 'number' ? code : null;
      record.signal = signal || null;
      record.finishedAt = new Date().toISOString();
      record.durationMs = Math.max(0, Date.now() - record.startedMs);
      record.status = record.timedOut ? 'timed_out' : record.stopped ? 'stopped' : record.exitCode === 0 ? 'completed' : 'failed';
      safeEmit('term_exit', {
        ...baseMeta(record), exitCode: record.exitCode, signal: record.signal, status: record.status,
        durationMs: record.durationMs, finishedAt: record.finishedAt, truncated: record.truncated,
      });
      record.resolveDone(toPublic(record));
    };

    let child;
    try {
      child = directExec
        ? spawnDirectProcess(directExec.file, directExec.args, { cwd: resolvedCwd, env: childEnv })
        : await spawnAllowedShellProcess(cmdStr, { cwd: resolvedCwd, env: childEnv });
    } catch (err) {
      appendChunk(record, 'system', `Failed to start command: ${err.message}\n`);
      finalize(1, null);
      return toPublic(record);
    }

    record.child = child;
    record.pid = child.pid ?? null;
    safeEmit('term_start', { ...baseMeta(record), pid: record.pid, startedAt: record.startedAt, status: 'running' });

    const deadlineMs = startedMs + effectiveTimeout;
    record.timer = setInterval(() => {
      if (record.settled) return clearWatchdog();
      if (Date.now() < deadlineMs) return;
      clearWatchdog();
      record.timedOut = true;
      appendChunk(record, 'system', `\n[Process timed out after ${effectiveTimeout}ms]\n`);
      killProcessTreeSafely(child, killTree);
      setTimeout(() => finalize(null, 'SIGKILL'), 2000).unref?.();
    }, TIMEOUT_WATCHDOG_TICK_MS);
    record.timer.unref?.();

    child.stdout?.on('data', (chunk) => appendChunk(record, 'stdout', chunk.toString('utf8')));
    child.stderr?.on('data', (chunk) => appendChunk(record, 'stderr', chunk.toString('utf8')));
    child.on('error', (err) => { appendChunk(record, 'system', `Process error: ${err.message}\n`); finalize(1, null); });
    child.once('close', (code, signal) => finalize(code, signal));
    return toPublic(record);
  }

  async function stop(id) {
    const r = runs.get(String(id || ''));
    if (!r) return null;
    if (r.settled || !r.child) return toPublic(r);
    r.stopped = true;
    appendChunk(r, 'system', '\n[Process stopped by user]\n');
    const { child } = r;
    killProcessTreeSafely(child, killTree);
    await Promise.race([r.donePromise, new Promise((resolve) => setTimeout(resolve, IS_WIN ? 8000 : 2500).unref?.())]);
    if (!r.settled) { try { child.kill('SIGKILL'); } catch { /* ignore */ } }
    return toPublic(r);
  }

  const get = (id) => { const r = runs.get(String(id || '')); return r ? toPublic(r) : null; };
  const wait = async (id) => runs.get(String(id || ''))?.donePromise ?? null;
  const list = (workspaceId = '') => {
    const filterWs = String(workspaceId || '').trim();
    return [...runs.values()]
      .filter((r) => !filterWs || filterWs === 'all' || r.workspaceId === filterWs)
      .map(toPublic)
      .sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
  };

  async function shutdown() {
    closed = true;
    const activeIds = [];
    for (const [id, r] of runs) {
      if (r.timer) { clearInterval(r.timer); r.timer = null; }
      if (!r.settled && r.child) activeIds.push(id);
    }
    await Promise.all(activeIds.map((id) => stop(id).catch(() => {})));
  }

  return { run, stop, get, wait, list, shutdown };
}
