// Zero-dependency Git Inspector, Write/Branch/PR API & Async Hidden-Ref Checkpoint Engine.
// Uses Node >=22.13.0 built-ins only. Never calls execSync/execFileSync/rmSync on the event loop;
// always spawns git/gh via async execFile(..., { shell: false }), enforces strict path traversal
// guards inside the repository root, handles -z / unquoted paths safely, and uses byte-safe UTF-8
// truncation. Never runs redactSecrets() on raw patches intended for git apply.

import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveCommand } from './runners/env.mjs';

export const MAX_DIFF_BYTES = 256 * 1024;
export const CHECKPOINT_REF_PREFIX = 'refs/agent-hub/checkpoints/';

const GIT_TIMEOUT_MS = 20_000;
const GH_TIMEOUT_MS = 25_000;
const MAX_UNTRACKED_DIFF_FILE_BYTES = 512 * 1024;
const MAX_UNTRACKED_STATUS_FILES = 500;
const DIFF_MAX_BUFFER = 16 * 1024 * 1024;
const IS_WIN = process.platform === 'win32';
const GH_MISSING_MSG = 'GitHub CLI (gh) is not installed or not on PATH';

const REF_RE = /^[A-Za-z0-9._/@^~-]+$/;
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,180}$/;
const REMOTE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
const C_ESCAPES = Object.freeze({ n: 0x0a, r: 0x0d, t: 0x09, b: 0x08, f: 0x0c, a: 0x07, v: 0x0b, '"': 0x22, '\\': 0x5c });
const GH_ISSUE_STATES = new Set(['open', 'closed', 'all']);
const GH_PR_STATES = new Set(['open', 'closed', 'merged', 'all']);
const GH_PASS_VERDICTS = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const GH_FAIL_VERDICTS = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STALE']);
const GH_FAILED_CHECK_VERDICTS = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'ACTION_REQUIRED', 'CANCELLED']);
const NOT_GIT_ROOT = Object.freeze({ ok: false, isGit: false, root: '', gitDir: '', gitCommonDir: '', isWorktree: false });

const trimStr = (v) => String(v ?? '').trim();
const splitNul = (s) => (s ? String(s).split('\0').filter(Boolean) : []);
const gitErr = (res, fallback = 'unknown error') => (res.stderr || res.stdout || fallback).trim();

export function statusError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

export async function pathExists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export async function readTextSafe(filePath, maxBytes = 128 * 1024) {
  let fh;
  try {
    fh = await fs.open(filePath, 'r');
    const st = await fh.stat();
    return st.isFile() && st.size <= maxBytes ? await fh.readFile({ encoding: 'utf8' }) : null;
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

export function normPathCompare(p) {
  const abs = path.resolve(String(p || ''));
  let norm = path.normalize(abs);
  if (!/^[A-Za-z]:\\$/.test(abs)) {
    let end = norm.length;
    while (end > 1 && (norm[end - 1] === '/' || norm[end - 1] === '\\')) end -= 1;
    if (norm.length - end > 1) norm = norm.slice(0, end);
  }
  return IS_WIN ? norm.toLowerCase() : norm;
}

export function hasInvalidRefSyntax(s) {
  return (
    !s || s.startsWith('-') || s.includes('..') || s.includes('@{') ||
    s.includes('//') || s.endsWith('/') || s.endsWith('.') || /\.lock$/i.test(s)
  );
}

/** Byte-safe UTF-8 truncation that never splits a multi-byte codepoint or emits U+FFFD. */
export function truncateUtf8Bytes(input, maxBytes = MAX_DIFF_BYTES) {
  const text = String(input ?? '');
  const limit = Math.max(0, Number.isFinite(Number(maxBytes)) ? Math.floor(Number(maxBytes)) : MAX_DIFF_BYTES);
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= limit) return { text, truncated: false, byteLength: buf.length };
  if (limit === 0) return { text: '', truncated: buf.length > 0, byteLength: 0 };
  let end = limit;
  // Walk back past UTF-8 continuation bytes (10xxxxxx) to avoid splitting a codepoint.
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  const sliced = buf.subarray(0, end);
  return { text: sliced.toString('utf8'), truncated: true, byteLength: sliced.length };
}

/** Unquote a git C-quoted path (e.g. `"dir/file \"name\" \344\270\255.txt"`). */
export function unquoteGitPath(rawPath) {
  const s = String(rawPath ?? '');
  if (s.length < 2 || !s.startsWith('"') || !s.endsWith('"')) return s;
  const inner = s.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== '\\' || i + 1 >= inner.length) {
      bytes.push(...Buffer.from(ch, 'utf8'));
      continue;
    }
    const oct = /^[0-7]{1,3}/.exec(inner.slice(i + 1, i + 4));
    if (oct) {
      bytes.push(Number.parseInt(oct[0], 8) & 0xff);
      i += oct[0].length;
    } else {
      const next = inner[++i];
      if (C_ESCAPES[next] !== undefined) bytes.push(C_ESCAPES[next]);
      else bytes.push(...Buffer.from(next, 'utf8'));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

export function validateGitRef(rawRef, fieldName = 'ref') {
  const s = trimStr(rawRef);
  if (hasInvalidRefSyntax(s) || s.length > 240 || !REF_RE.test(s)) throw statusError(400, `Invalid git ${fieldName}`);
  return s;
}

export function validateBranchName(rawBranch, fieldName = 'branch') {
  const s = trimStr(rawBranch);
  if (
    hasInvalidRefSyntax(s) || s.includes('\\') || !BRANCH_RE.test(s) ||
    s.split('/').some((seg) => !seg || seg.startsWith('.') || /\.lock$/i.test(seg))
  ) {
    throw statusError(400, `Invalid ${fieldName} name`);
  }
  return s;
}

export function sanitizeCheckpointSegment(raw, fallback = 'default') {
  const s = trimStr(raw)
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 64)
    .replace(/\.lock$/i, '-lock');
  return s || fallback;
}

async function canonicalRealpath(targetPath) {
  const abs = path.resolve(String(targetPath || ''));
  try {
    return await fs.realpath(abs);
  } catch {
    const tail = [];
    let cur = abs;
    for (let i = 0; i < 40; i++) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      tail.unshift(path.basename(cur));
      cur = parent;
      try { return path.join(await fs.realpath(cur), ...tail); } catch { /* keep walking */ }
    }
    return abs;
  }
}

/**
 * Resolve a user-provided path strictly inside `repoRoot`.
 * Refuses NUL bytes, `..` traversal, symlink escapes outside repoRoot, and any `.git` segment.
 */
export async function resolveSafeRepoPath(repoRoot, rawPath) {
  const raw = String(rawPath ?? '');
  if (!raw.trim() || /[\0\r\n]/.test(raw)) throw statusError(400, 'Invalid file path');
  const normalizedInput = raw.trim();
  const rootReal = await canonicalRealpath(repoRoot);
  const candidateReal = await canonicalRealpath(path.resolve(rootReal, normalizedInput));
  const rel = path.relative(rootReal, candidateReal);
  if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw statusError(400, `Path escapes repository root: ${normalizedInput}`);
  }
  const segments = rel.split(/[\\/]+/).filter(Boolean);
  if (!segments.length) throw statusError(400, 'Invalid file path');
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || seg.toLowerCase() === '.git') {
      throw statusError(400, `Access to restricted path segment '${seg}' is forbidden`);
    }
  }
  return { abs: candidateReal, relPosix: segments.join('/') };
}

function runExecFile(bin, args, cwd, { env = process.env, timeout, maxBuffer, encoding = 'utf8' }) {
  return new Promise((resolve) => {
    execFile(bin, args, { cwd, env, shell: false, windowsHide: true, timeout, maxBuffer, encoding }, (err, stdout, stderr) => {
      const out = encoding === 'buffer' ? stdout || Buffer.alloc(0) : String(stdout || '');
      resolve(
        err
          ? { ok: false, code: typeof err.code === 'number' ? err.code : 1, enoent: err.code === 'ENOENT', stdout: out, stderr: String(stderr || err.message || '') }
          : { ok: true, code: 0, enoent: false, stdout: out, stderr: String(stderr || '') },
      );
    });
  });
}

export function execGit(args, cwd, { env = process.env, timeout = GIT_TIMEOUT_MS, maxBuffer = 8 * 1024 * 1024, encoding = 'utf8' } = {}) {
  return runExecFile('git', args, cwd, { env, timeout, maxBuffer, encoding });
}

export async function verifyGitRef(root, ref, env = process.env) {
  const res = await execGit(['rev-parse', '--verify', '--quiet', ref], root, { env });
  return res.ok ? res.stdout.trim() : '';
}

export async function getHeadBranch(root, env = process.env) {
  const res = await execGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], root, { env });
  return res.ok ? res.stdout.trim() : '';
}

async function execGitOrThrow(args, cwd, env, label, status = 500) {
  const res = await execGit(args, cwd, { env });
  if (!res.ok) throw statusError(status, `${label}: ${gitErr(res)}`);
  return res;
}

function execGitStdin(args, input, cwd, { env = process.env, timeout = GIT_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let settled = false, stdout = '', stderr = '';
    const finish = (ok, code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, code, stdout: stdout.trim(), stderr: stderr.trim() });
    };
    let child;
    try {
      child = spawn('git', args, { cwd, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      stderr = err?.message || String(err);
      return finish(false, 1);
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      stderr ||= `git timed out after ${timeout}ms`;
      finish(false, -1);
    }, timeout);
    timer.unref?.();
    child.stdout.on('data', (c) => { stdout += String(c); });
    child.stderr.on('data', (c) => { stderr += String(c); });
    child.on('error', (err) => { stderr = err?.message || String(err); finish(false, 1); });
    child.on('close', (code) => finish(code === 0, typeof code === 'number' ? code : 1));
    child.stdin.on('error', () => {});
    child.stdin.end(String(input ?? ''));
  });
}

async function execGh(args, cwd, { env = process.env, timeout = GH_TIMEOUT_MS, maxBuffer = 4 * 1024 * 1024, ghBin = 'gh' } = {}) {
  let bin, fullArgs;
  if (Array.isArray(ghBin) && ghBin.length > 0) {
    bin = String(ghBin[0]);
    fullArgs = [...ghBin.slice(1).map(String), ...args];
  } else {
    const rawBin = String(ghBin || 'gh');
    const resolved = IS_WIN ? resolveCommand(rawBin, { env }) : null;
    bin = resolved?.file || rawBin;
    fullArgs = resolved?.prefixArgs?.length ? [...resolved.prefixArgs, ...args] : args;
  }
  const { ok, code, enoent, stdout, stderr } = await runExecFile(bin, fullArgs, cwd, { env, timeout, maxBuffer });
  return { ok, code, ghMissing: enoent, stdout, stderr };
}

export async function resolveGitRoot(cwd, { env = process.env } = {}) {
  const candidate = trimStr(cwd) ? path.resolve(trimStr(cwd)) : process.cwd();
  const st = await fs.stat(candidate).catch(() => null);
  if (!st?.isDirectory()) return { ...NOT_GIT_ROOT };

  const rev = await execGit(['rev-parse', '--show-toplevel', '--git-dir', '--git-common-dir'], candidate, { env });
  if (!rev.ok || !rev.stdout.trim()) return { ...NOT_GIT_ROOT };
  const [rawRoot, rawGitDir = '.git', rawCommonDir = rawGitDir] = rev.stdout.trim().split(/\r?\n/);
  const root = path.resolve(rawRoot || '');
  if (!root) return { ...NOT_GIT_ROOT };

  const resolveRel = (raw) => (path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(candidate, raw));
  const gitDir = resolveRel(rawGitDir);
  const gitCommonDir = resolveRel(rawCommonDir);
  let isWorktree = false;
  try {
    isWorktree = (await fs.lstat(path.join(root, '.git'))).isFile();
  } catch {
    isWorktree = normPathCompare(gitDir) !== normPathCompare(gitCommonDir);
  }
  return { ok: true, isGit: true, root, gitDir, gitCommonDir, isWorktree };
}

async function requireGitRoot(cwd, env = process.env) {
  const ctx = await resolveGitRoot(cwd, { env });
  if (!ctx.isGit) throw statusError(400, 'Directory is not a git repository');
  return ctx;
}

/** Parse `git diff --numstat -z` output, including rename entries (`add\tdel\t\0orig\0new\0`). */
export function parseNumstatZ(stdout) {
  const map = new Map();
  const tokens = String(stdout || '').split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const rec = tokens[i];
    if (!rec) continue;
    const tab1 = rec.indexOf('\t');
    const tab2 = tab1 === -1 ? -1 : rec.indexOf('\t', tab1 + 1);
    if (tab2 === -1) continue;
    const rawAdd = rec.slice(0, tab1);
    const rawDel = rec.slice(tab1 + 1, tab2);
    let filePath = rec.slice(tab2 + 1), origPath = '';
    if (!filePath) { origPath = tokens[++i] || ''; filePath = tokens[++i] || ''; }
    if (!filePath) continue;
    const binary = rawAdd === '-' || rawDel === '-';
    const additions = binary ? 0 : Number(rawAdd) || 0;
    const deletions = binary ? 0 : Number(rawDel) || 0;
    const prev = map.get(filePath);
    if (prev) {
      prev.additions += additions;
      prev.deletions += deletions;
      prev.binary ||= binary;
      if (origPath && !prev.origPath) prev.origPath = origPath;
    } else {
      map.set(filePath, { additions, deletions, binary, ...(origPath ? { origPath } : {}) });
    }
  }
  return map;
}

/** Parse `git status --porcelain=v2 --branch -z` output cleanly (spaces & unicode safe). */
export function parsePorcelainV2Z(stdout) {
  let branch = '', upstream = '', headOid = '', ahead = 0, behind = 0;
  const entries = [];
  const tokens = String(stdout || '').split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const rec = tokens[i];
    if (!rec) continue;
    if (rec.startsWith('# ')) {
      if (rec.startsWith('# branch.head ')) branch = rec.slice(14).trim();
      else if (rec.startsWith('# branch.upstream ')) upstream = rec.slice(18).trim();
      else if (rec.startsWith('# branch.oid ')) headOid = rec.slice(13).trim();
      else if (rec.startsWith('# branch.ab ')) {
        const m = /\+(\d+)\s+-(\d+)/.exec(rec);
        if (m) { ahead = Number(m[1]) || 0; behind = Number(m[2]) || 0; }
      }
      continue;
    }
    const kind = rec[0];
    if (kind === '?' && rec.length > 2) {
      entries.push({ path: rec.slice(2), status: '??', xy: '??', staged: false, unstaged: true, untracked: true });
    } else if (kind === '1' || kind === '2') {
      const m = (kind === '1' ? /^1 (..) (?:\S+ ){6}(.*)$/ : /^2 (..) (?:\S+ ){7}(.*)$/).exec(rec);
      const origPath = kind === '2' ? tokens[++i] || '' : '';
      if (!m) continue;
      const [x, y] = m[1];
      entries.push({
        path: m[2],
        ...(origPath ? { origPath } : {}),
        status: x !== '.' ? x : y !== '.' ? y : kind === '2' ? 'R' : 'M',
        xy: m[1],
        staged: x !== '.',
        unstaged: y !== '.',
        untracked: false,
      });
    } else if (kind === 'u') {
      const m = /^u (..) (?:\S+ ){8}(.*)$/.exec(rec);
      if (m) entries.push({ path: m[2], status: 'U', xy: m[1], staged: true, unstaged: true, untracked: false });
    }
  }
  return { branch, upstream, ahead, behind, headOid, entries };
}

function isBinaryBuffer(buf) {
  for (let i = 0, len = Math.min(buf.length, 8192); i < len; i++) if (buf[i] === 0) return true;
  return false;
}

function countTextLines(text) {
  if (!text) return 0;
  let count = text.endsWith('\n') ? 0 : 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) count += 1;
  return Math.max(0, count);
}

async function readUntrackedFileSafe(abs, maxBytes) {
  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  let fh;
  try {
    fh = await fs.open(abs, openFlags);
    const st = await fh.stat();
    if (!st.isFile()) return { isFile: false, tooLarge: false, size: st.size, buf: null };
    if (st.size > maxBytes) return { isFile: true, tooLarge: true, size: st.size, buf: null };
    const buf = await fh.readFile();
    return { isFile: true, tooLarge: false, size: buf.length, buf };
  } finally {
    await fh?.close().catch(() => {});
  }
}

async function inspectUntrackedFile(repoRoot, relPosix) {
  try {
    const { abs } = await resolveSafeRepoPath(repoRoot, relPosix);
    const res = await readUntrackedFileSafe(abs, MAX_UNTRACKED_DIFF_FILE_BYTES);
    if (!res.isFile) return { binary: false, additions: 0, text: null, size: res.size };
    if (res.tooLarge || isBinaryBuffer(res.buf)) return { binary: true, additions: 0, text: null, size: res.size };
    const text = res.buf.toString('utf8');
    return { binary: false, additions: countTextLines(text), text, size: res.buf.length };
  } catch {
    return { binary: false, additions: 0, text: null, size: 0 };
  }
}

/** Synthesize a standard unified diff for an untracked file (never redacted). */
export async function synthesizeUntrackedDiff(repoRoot, relPosix, { maxBytes = MAX_UNTRACKED_DIFF_FILE_BYTES } = {}) {
  try {
    const { abs } = await resolveSafeRepoPath(repoRoot, relPosix);
    const res = await readUntrackedFileSafe(abs, Math.min(maxBytes, MAX_UNTRACKED_DIFF_FILE_BYTES));
    if (!res.isFile) return { rawDiff: '', binary: false, additions: 0 };
    const head = [`diff --git a/${relPosix} b/${relPosix}`, 'new file mode 100644'];
    if (res.tooLarge || isBinaryBuffer(res.buf)) {
      return { rawDiff: `${[...head, `Binary files /dev/null and b/${relPosix} differ`].join('\n')}\n`, binary: true, additions: 0 };
    }
    const normalized = res.buf.toString('utf8').replace(/\r\n/g, '\n');
    const fileHeader = [...head, '--- /dev/null', `+++ b/${relPosix}`];
    if (!normalized.length) return { rawDiff: `${fileHeader.join('\n')}\n`, binary: false, additions: 0 };
    const endsWithNl = normalized.endsWith('\n');
    const lines = (endsWithNl ? normalized.slice(0, -1) : normalized).split('\n');
    const body = lines.map((l) => `+${l}`);
    if (!endsWithNl) body.push('\\ No newline at end of file');
    return { rawDiff: `${[...fileHeader, `@@ -0,0 +1,${lines.length} @@`, ...body].join('\n')}\n`, binary: false, additions: lines.length };
  } catch {
    return { rawDiff: '', binary: false, additions: 0 };
  }
}

export async function listUntrackedFiles(root, fileFilter = '', env = process.env) {
  const args = ['ls-files', '--others', '--exclude-standard', '-z', ...(fileFilter ? ['--', fileFilter] : [])];
  const res = await execGit(args, root, { env });
  return res.ok ? splitNul(res.stdout) : [];
}

export async function collectUntrackedDiffs(root, untracked, maxBytes) {
  const parts = [];
  let additions = 0, budget = Math.max(maxBytes * 2, MAX_DIFF_BYTES);
  for (const relPath of untracked) {
    if (budget <= 0) break;
    const synth = await synthesizeUntrackedDiff(root, relPath, { maxBytes: budget });
    additions += synth.additions;
    if (synth.rawDiff) {
      parts.push(synth.rawDiff);
      budget -= Buffer.byteLength(synth.rawDiff, 'utf8');
    }
  }
  return { parts, additions };
}

export function combineDiffParts(diffParts) {
  return diffParts.map((p) => String(p || '')).filter(Boolean).join('\n').replace(/\n{2,}diff --git /g, '\ndiff --git ');
}

function stripDiffPrefix(p, prefix) {
  const unquoted = unquoteGitPath(p.trim());
  if (unquoted === '/dev/null') return '/dev/null';
  return unquoted.startsWith(prefix) ? unquoted.slice(prefix.length) : unquoted;
}

function parseDiffGitHeaderPaths(headerLine) {
  const rest = headerLine.slice(11);
  const quoted = /^("(?:[^"\\]|\\.)+") ("(?:[^"\\]|\\.)+")$/.exec(rest);
  if (quoted) return { oldPath: stripDiffPrefix(quoted[1], 'a/'), newPath: stripDiffPrefix(quoted[2], 'b/') };
  // Exact symmetric unquoted case: a/<X> b/<X> (handles spaces and even " b/" inside X)
  if (rest.startsWith('a/') && (rest.length - 5) % 2 === 0) {
    const half = (rest.length - 5) / 2;
    const left = rest.slice(2, 2 + half);
    if (rest.slice(2 + half, 5 + half) === ' b/' && rest.slice(5 + half) === left) return { oldPath: left, newPath: left };
  }
  const m = /^a\/(.+?) b\/(.+)$/.exec(rest);
  return m ? { oldPath: unquoteGitPath(m[1]), newPath: unquoteGitPath(m[2]) } : { oldPath: '', newPath: '' };
}

/** Parse a unified git diff into structured file entries with hunks, line numbers, stats, and raw per-file patch. */
export function parseUnifiedDiff(rawDiff) {
  const text = String(rawDiff || '').replace(/\r\n/g, '\n');
  if (!text.trim()) return [];
  const files = [];
  for (const rawBlock of text.split(/(?=^diff --git )/m)) {
    const trimmedBlock = rawBlock.replace(/\n+$/, '');
    if (!trimmedBlock) continue;
    const block = trimmedBlock.split('\n');
    let oldPath = '', newPath = '', status = 'M', binary = false, additions = 0, deletions = 0;
    let currentHunk = null, oldLine = 0, newLine = 0;
    const hunks = [];

    for (const line of block) {
      if (line.startsWith('diff --git ')) ({ oldPath, newPath } = parseDiffGitHeaderPaths(line));
      else if (line.startsWith('new file mode ')) status = 'A';
      else if (line.startsWith('deleted file mode ')) status = 'D';
      else if (line.startsWith('rename from ')) { status = 'R'; oldPath = unquoteGitPath(line.slice(12).trim()); }
      else if (line.startsWith('rename to ')) { status = 'R'; newPath = unquoteGitPath(line.slice(10).trim()); }
      else if (line.startsWith('Binary files ') || line === 'GIT binary patch') binary = true;
      else if (line.startsWith('--- ')) {
        const p = stripDiffPrefix(line.slice(4), 'a/');
        if (p === '/dev/null') status = 'A';
        else if (p) oldPath = p;
      } else if (line.startsWith('+++ ')) {
        const p = stripDiffPrefix(line.slice(4), 'b/');
        if (p === '/dev/null') status = 'D';
        else if (p) newPath = p;
      } else if (line.startsWith('@@ ')) {
        const hm = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
        const oldStart = hm ? Number(hm[1]) : 0;
        const oldLines = hm ? (hm[2] !== undefined ? Number(hm[2]) : 1) : 0;
        const newStart = hm ? Number(hm[3]) : 0;
        const newLines = hm ? (hm[4] !== undefined ? Number(hm[4]) : 1) : 0;
        oldLine = oldStart;
        newLine = newStart;
        currentHunk = { header: line, oldStart, oldLines, newStart, newLines, lines: [] };
        hunks.push(currentHunk);
      } else if (currentHunk) {
        if (line.startsWith('+')) {
          additions += 1;
          currentHunk.lines.push({ type: 'add', text: line.slice(1), oldLine: null, newLine: newLine++ });
        } else if (line.startsWith('-')) {
          deletions += 1;
          currentHunk.lines.push({ type: 'del', text: line.slice(1), oldLine: oldLine++, newLine: null });
        } else if (line.startsWith('\\')) {
          currentHunk.lines.push({ type: 'meta', text: line, oldLine: null, newLine: null });
        } else {
          currentHunk.lines.push({ type: 'context', text: line.startsWith(' ') ? line.slice(1) : line, oldLine: oldLine++, newLine: newLine++ });
        }
      }
    }
    const filePath = newPath && newPath !== '/dev/null' ? newPath : oldPath;
    if (!filePath) continue;
    files.push({
      path: filePath,
      ...(status === 'R' && oldPath && oldPath !== filePath ? { origPath: oldPath } : {}),
      status, binary, additions, deletions, hunks, rawDiff: `${trimmedBlock}\n`,
    });
  }
  return files;
}

const emptyGitStatus = (extra = {}) => ({
  ok: true, isGit: false, root: '', branch: '', upstream: '', ahead: 0, behind: 0,
  clean: true, files: [], totals: { files: 0, additions: 0, deletions: 0 }, ...extra,
});

/** Full async Git status inspector: branch, upstream, ahead/behind, file list, per-file +/- stats, untracked line counts. */
export async function getGitStatus(cwd, { env = process.env } = {}) {
  const ctx = await resolveGitRoot(cwd, { env });
  if (!ctx.isGit) return emptyGitStatus();

  const [statusRes, unstagedNumRes, stagedNumRes] = await Promise.all([
    execGit(['status', '--porcelain=v2', '--branch', '-z', '-uall'], ctx.root, { env }),
    execGit(['diff', '--numstat', '-z'], ctx.root, { env }),
    execGit(['diff', '--cached', '--numstat', '-z'], ctx.root, { env }),
  ]);
  if (!statusRes.ok) {
    return emptyGitStatus({ ok: false, isGit: true, root: ctx.root, error: (statusRes.stderr || 'git status failed').trim() });
  }

  const parsed = parsePorcelainV2Z(statusRes.stdout);
  const unstagedMap = unstagedNumRes.ok ? parseNumstatZ(unstagedNumRes.stdout) : new Map();
  const stagedMap = stagedNumRes.ok ? parseNumstatZ(stagedNumRes.stdout) : new Map();
  const untrackedStats = new Map();
  await Promise.all(
    parsed.entries.filter((e) => e.untracked).slice(0, MAX_UNTRACKED_STATUS_FILES)
      .map(async (e) => untrackedStats.set(e.path, await inspectUntrackedFile(ctx.root, e.path))),
  );

  let totalAdd = 0, totalDel = 0;
  const files = parsed.entries.map((entry) => {
    let additions = 0, deletions = 0, binary = false;
    if (entry.untracked) {
      const info = untrackedStats.get(entry.path);
      if (info) ({ additions, binary } = info);
    } else {
      for (const d of [unstagedMap.get(entry.path), stagedMap.get(entry.path)]) {
        if (!d) continue;
        additions += d.additions;
        deletions += d.deletions;
        binary ||= d.binary;
      }
    }
    totalAdd += additions;
    totalDel += deletions;
    return {
      path: entry.path,
      ...(entry.origPath ? { origPath: entry.origPath } : {}),
      status: entry.status, staged: entry.staged, unstaged: entry.unstaged, untracked: entry.untracked,
      binary, additions, deletions,
    };
  });

  return {
    ok: true, isGit: true, root: ctx.root, branch: parsed.branch, upstream: parsed.upstream,
    ahead: parsed.ahead, behind: parsed.behind, clean: files.length === 0, files,
    totals: { files: files.length, additions: totalAdd, deletions: totalDel },
  };
}

async function resolveDefaultBaseBranch(root, explicitBase, env = process.env) {
  if (explicitBase) return validateGitRef(explicitBase, 'base');
  const sym = await execGit(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], root, { env });
  const remoteRef = sym.ok ? sym.stdout.trim() : '';
  const candidates = [...(remoteRef ? [remoteRef.replace(/^origin\//, ''), remoteRef] : []), 'main', 'master'];
  for (const cand of candidates) if (await verifyGitRef(root, `${cand}^{commit}`, env)) return cand;
  return 'HEAD';
}

async function getCurrentBranchLabel(root, env = process.env) {
  const branch = await getHeadBranch(root, env);
  if (branch) return branch;
  const shortSha = await execGit(['rev-parse', '--short', 'HEAD'], root, { env });
  return shortSha.ok && shortSha.stdout.trim() ? `(detached:${shortSha.stdout.trim()})` : '(unborn)';
}

/**
 * Full async Git diff inspector across scopes: 'unstaged' | 'staged' | 'all' | 'branch' | 'checkpoint'.
 * Synthesizes unified diffs for untracked files, never redacts raw patches, and truncates UTF-8 safely.
 */
export async function getGitDiff(
  cwd,
  { scope = 'unstaged', file = '', base = '', fromRef = '', toRef = '', maxBytes = MAX_DIFF_BYTES, env = process.env } = {},
) {
  const cleanScope = trimStr(scope || 'unstaged').toLowerCase();
  if (!['unstaged', 'staged', 'all', 'branch', 'checkpoint'].includes(cleanScope)) {
    throw statusError(400, "scope must be 'unstaged', 'staged', 'all', 'branch', or 'checkpoint'");
  }
  const ctx = await resolveGitRoot(cwd, { env });
  if (!ctx.isGit) {
    return { ok: false, isGit: false, scope: cleanScope, branch: '', files: [], diff: '', truncated: false, error: 'Not a git repository' };
  }

  const relFile = trimStr(file) ? (await resolveSafeRepoPath(ctx.root, file)).relPosix : '';
  const branch = await getCurrentBranchLabel(ctx.root, env);
  const pathSpec = relFile ? ['--', relFile] : [];
  let gitEnv = env;
  const runDiff = (...extra) => execGit(['-c', 'core.quotepath=false', 'diff', '--no-color', ...extra, ...pathSpec], ctx.root, { env: gitEnv, maxBuffer: DIFF_MAX_BUFFER });
  const diffParts = [];
  let includeUntracked = cleanScope !== 'staged', untracked = null;

  if (cleanScope === 'unstaged' || cleanScope === 'staged') {
    const d = await runDiff(...(cleanScope === 'staged' ? ['--cached'] : []));
    if (d.ok && d.stdout) diffParts.push(d.stdout);
  } else if (cleanScope === 'all') {
    const runs = (await verifyGitRef(ctx.root, 'HEAD', env)) ? [await runDiff('HEAD')] : await Promise.all([runDiff('--cached'), runDiff()]);
    for (const d of runs) if (d.ok && d.stdout) diffParts.push(d.stdout);
  } else if (cleanScope === 'branch') {
    if (await verifyGitRef(ctx.root, 'HEAD', env)) {
      const targetBase = await resolveDefaultBaseBranch(ctx.root, base, env);
      const mb = await execGit(['merge-base', targetBase, 'HEAD'], ctx.root, { env });
      const d = await runDiff(mb.ok && mb.stdout.trim() ? mb.stdout.trim() : targetBase);
      if (d.ok && d.stdout) diffParts.push(d.stdout);
    }
  } else {
    const cleanFrom = validateGitRef(fromRef, 'fromRef');
    const rawTo = trimStr(toRef);
    const cleanTo = rawTo && rawTo !== 'WORKTREE' ? validateGitRef(rawTo, 'toRef') : '';
    if (cleanTo) {
      const d = await runDiff(cleanFrom, cleanTo);
      if (!d.ok) throw statusError(400, `Failed to diff checkpoints: ${(d.stderr || 'invalid ref').trim()}`);
      if (d.stdout) diffParts.push(d.stdout);
      includeUntracked = false;
    } else {
      // A checkpoint also holds files that git does not track yet. With its own index they are compared, not listed as deleted.
      const tmpIndex = path.join(os.tmpdir(), `ahub-diff-${process.pid}-${crypto.randomBytes(6).toString('hex')}.idx`);
      gitEnv = { ...env, GIT_INDEX_FILE: tmpIndex };
      try {
        const read = await execGit(['read-tree', cleanFrom], ctx.root, { env: gitEnv });
        const d = read.ok ? await runDiff(cleanFrom) : read;
        if (!d.ok) throw statusError(400, `Failed to diff checkpoint '${cleanFrom}': ${(d.stderr || 'invalid ref').trim()}`);
        if (d.stdout) diffParts.push(d.stdout);
        untracked = await listUntrackedFiles(ctx.root, relFile, gitEnv);
      } finally {
        for (const file of [tmpIndex, `${tmpIndex}.lock`]) await fs.rm(file, { force: true }).catch(() => {});
      }
    }
  }

  if (includeUntracked) {
    untracked ??= await listUntrackedFiles(ctx.root, relFile, env);
    diffParts.push(...(await collectUntrackedDiffs(ctx.root, untracked, maxBytes)).parts);
  }
  const combined = combineDiffParts(diffParts);
  const { text: boundedDiff, truncated } = truncateUtf8Bytes(combined, maxBytes);
  return { ok: true, scope: cleanScope, branch, files: parseUnifiedDiff(combined), diff: boundedDiff, truncated };
}

// ---------------- Git Write & Branch Operations ----------------

async function validateFileList(root, files) {
  if (!Array.isArray(files) || !files.length) return [];
  const out = [], seen = new Set();
  for (const f of files) {
    const safe = await resolveSafeRepoPath(root, f);
    if (!seen.has(safe.relPosix)) { seen.add(safe.relPosix); out.push(safe); }
  }
  return out;
}

export async function stageFiles(cwd, files = [], { env = process.env } = {}) {
  const ctx = await requireGitRoot(cwd, env);
  const rels = (await validateFileList(ctx.root, files)).map((v) => v.relPosix);
  await execGitOrThrow(rels.length ? ['add', '--', ...rels] : ['add', '-A'], ctx.root, env, 'git add failed');
  return { ok: true, staged: rels.length ? rels : ['*'] };
}

export async function unstageFiles(cwd, files = [], { env = process.env } = {}) {
  const ctx = await requireGitRoot(cwd, env);
  const rels = (await validateFileList(ctx.root, files)).map((v) => v.relPosix);
  const args = (await verifyGitRef(ctx.root, 'HEAD', env))
    ? ['reset', 'HEAD', '--', ...rels]
    : ['rm', '--cached', '-r', '--ignore-unmatch', '--', ...(rels.length ? rels : ['.'])];
  await execGitOrThrow(args, ctx.root, env, 'git unstage failed');
  return { ok: true, unstaged: rels.length ? rels : ['*'] };
}

export async function discardFiles(cwd, files = [], { includeUntracked = false, env = process.env } = {}) {
  const ctx = await requireGitRoot(cwd, env);
  const validated = await validateFileList(ctx.root, files);
  const headExists = Boolean(await verifyGitRef(ctx.root, 'HEAD', env));
  const discarded = [], removedUntracked = [], skippedUntracked = [];

  if (!validated.length) {
    if (headExists) { await execGitOrThrow(['checkout', '--', '.'], ctx.root, env, 'git checkout failed'); discarded.push('*'); }
    if (includeUntracked) {
      const untracked = await listUntrackedFiles(ctx.root, '', env);
      await execGitOrThrow(['clean', '-fd'], ctx.root, env, 'git clean failed');
      removedUntracked.push(...untracked);
    }
    return { ok: true, discarded, removedUntracked, skippedUntracked };
  }

  const [untrackedList, stagedAddedRes] = await Promise.all([
    listUntrackedFiles(ctx.root, '', env),
    execGit(['diff', '--cached', '--name-only', '--diff-filter=A', '-z'], ctx.root, { env }),
  ]);
  const untrackedSet = new Set(untrackedList);
  const stagedAddedSet = new Set(stagedAddedRes.ok ? splitNul(stagedAddedRes.stdout) : []);
  const trackedRels = [], stagedAddedRels = [];

  for (const item of validated) {
    if (untrackedSet.has(item.relPosix)) {
      if (includeUntracked) { await fs.rm(item.abs, { recursive: true, force: true }); removedUntracked.push(item.relPosix); }
      else skippedUntracked.push(item.relPosix);
    } else if (stagedAddedSet.has(item.relPosix)) {
      stagedAddedRels.push(item.relPosix);
    } else {
      trackedRels.push(item.relPosix);
    }
  }

  if (stagedAddedRels.length) {
    const rmArgs = ['rm', ...(includeUntracked ? [] : ['--cached']), '-f', '--', ...stagedAddedRels];
    await execGitOrThrow(rmArgs, ctx.root, env, 'git discard failed');
    (includeUntracked ? removedUntracked : discarded).push(...stagedAddedRels);
  }
  if (trackedRels.length) {
    const res = await execGit(['checkout', '--', ...trackedRels], ctx.root, { env });
    if (!res.ok) {
      if (headExists) await execGitOrThrow(['checkout', 'HEAD', '--', ...trackedRels], ctx.root, env, 'git discard failed');
      else throw statusError(500, `git discard failed: ${gitErr(res)}`);
    }
    discarded.push(...trackedRels);
  }
  return { ok: true, discarded, removedUntracked, skippedUntracked };
}

export async function commitChanges(cwd, { message = '', amend = false, stageAll = false, env = process.env } = {}) {
  const ctx = await requireGitRoot(cwd, env);
  const msg = trimStr(message);
  if (msg.includes('\0') || msg.length > 16_384) throw statusError(400, 'Invalid commit message');
  if (!msg && !amend) throw statusError(400, 'Commit message is required');
  if (stageAll) await execGitOrThrow(['add', '-A'], ctx.root, env, 'git add -A failed');

  const res = await execGit(['commit', ...(amend ? ['--amend'] : []), ...(msg ? ['-m', msg] : ['--no-edit'])], ctx.root, { env });
  if (!res.ok) {
    const errText = gitErr(res, 'git commit failed');
    throw statusError(/nothing to commit|no changes added/i.test(errText) ? 409 : 500, errText);
  }
  const oid = await verifyGitRef(ctx.root, 'HEAD', env);
  return { ok: true, commit: oid, shortOid: oid.slice(0, 12), message: msg, amended: Boolean(amend), output: (res.stdout || '').trim().slice(0, 600) };
}

export async function pushBranch(cwd, { remote = 'origin', setUpstream = true, branch = '', force = false, env = process.env } = {}) {
  const ctx = await requireGitRoot(cwd, env);
  const cleanRemote = trimStr(remote || 'origin');
  if (!REMOTE_RE.test(cleanRemote)) throw statusError(400, 'Invalid git remote name');
  const targetBranch = branch ? validateBranchName(branch, 'branch') : await getHeadBranch(ctx.root, env);
  if (!targetBranch) throw statusError(400, 'Cannot push a detached HEAD without specifying a branch');

  const args = ['push', ...(setUpstream ? ['-u'] : []), ...(force ? ['--force-with-lease'] : []), '--', cleanRemote, targetBranch];
  const res = await execGit(args, ctx.root, { env, timeout: 60_000 });
  if (!res.ok) return { ok: false, remote: cleanRemote, branch: targetBranch, error: gitErr(res, 'git push failed').slice(0, 1000) };
  return { ok: true, remote: cleanRemote, branch: targetBranch, output: `${res.stdout}\n${res.stderr}`.trim().slice(0, 1000) };
}

export async function pullBranch(cwd, { remote = '', rebase = false, env = process.env } = {}) {
  const ctx = await requireGitRoot(cwd, env);
  const cleanRemote = trimStr(remote);
  if (cleanRemote && !REMOTE_RE.test(cleanRemote)) throw statusError(400, 'Invalid git remote name');
  const res = await execGit(['pull', rebase ? '--rebase' : '--no-edit', ...(cleanRemote ? ['--', cleanRemote] : [])], ctx.root, { env, timeout: 60_000 });
  return res.ok
    ? { ok: true, output: `${res.stdout}\n${res.stderr}`.trim().slice(0, 1000) }
    : { ok: false, error: gitErr(res, 'git pull failed').slice(0, 1000) };
}

export async function listBranches(cwd, { env = process.env } = {}) {
  const ctx = await requireGitRoot(cwd, env);
  const fmt = '%(HEAD)%00%(refname)%00%(refname:short)%00%(objectname:short)%00%(upstream:short)%00%(upstream:track)%00%(committerdate:iso-strict)';
  const res = await execGitOrThrow(['for-each-ref', '--sort=-committerdate', `--format=${fmt}`, 'refs/heads', 'refs/remotes'], ctx.root, env, 'Failed to list branches');
  let current = '';
  const local = [], remote = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    const parts = line ? line.split('\0') : [];
    if (parts.length < 4) continue;
    const [headMark, ref, name, oid, upstream = '', track = '', updatedAt = ''] = parts;
    const isCurrent = headMark.trim() === '*', isRemote = ref.startsWith('refs/remotes/');
    if (isRemote && name.endsWith('/HEAD')) continue;
    if (isCurrent) current = name;
    (isRemote ? remote : local).push({ name, ref, oid, current: isCurrent, remote: isRemote, upstream, track, updatedAt });
  }
  current ||= await getHeadBranch(ctx.root, env);
  return { ok: true, current, local, remote, branches: [...local, ...remote] };
}

export async function checkoutBranch(cwd, { branch, create = false, base = '', env = process.env } = {}) {
  const ctx = await requireGitRoot(cwd, env);
  const cleanBranch = validateBranchName(branch, 'branch');
  const cleanBase = trimStr(base) ? validateGitRef(base, 'base') : '';
  const args = create ? ['checkout', '-b', cleanBranch, ...(cleanBase ? [cleanBase] : [])] : ['checkout', cleanBranch];
  const res = await execGit(args, ctx.root, { env });
  if (!res.ok) {
    const errText = gitErr(res, 'git checkout failed');
    throw statusError(/already exists|would be overwritten|local changes/i.test(errText) ? 409 : 400, errText);
  }
  return { ok: true, branch: cleanBranch, created: Boolean(create), output: `${res.stdout}\n${res.stderr}`.trim().slice(0, 600) };
}

// ---------------- GitHub PR & CI Operations via gh CLI ----------------

function summarizeStatusChecks(rollup) {
  const list = Array.isArray(rollup) ? rollup : [];
  let passed = 0, failed = 0, pending = 0;
  for (const item of list) {
    const verdict = String(item?.conclusion || item?.state || '').toUpperCase();
    if (GH_PASS_VERDICTS.has(verdict)) passed += 1;
    else if (GH_FAIL_VERDICTS.has(verdict)) failed += 1;
    else pending += 1;
  }
  return { total: list.length, passed, failed, pending, state: failed > 0 ? 'fail' : pending > 0 ? 'pending' : passed > 0 ? 'pass' : 'none' };
}

export async function getPrStatus(cwd, { env = process.env, ghBin = 'gh' } = {}) {
  const ctx = await resolveGitRoot(cwd, { env });
  if (!ctx.isGit) return { ok: false, isGit: false, ghMissing: false, error: 'Not a git repository' };
  const fields = 'number,title,url,state,isDraft,mergeable,reviewDecision,headRefName,baseRefName,statusCheckRollup';
  const res = await execGh(['pr', 'view', '--json', fields], ctx.root, { env, ghBin });
  if (res.ghMissing) return { ok: false, ghMissing: true, error: GH_MISSING_MSG };
  if (!res.ok) {
    const msg = gitErr(res, '');
    if (/no pull requests found|could not find a pull request/i.test(msg)) {
      return { ok: true, hasPr: false, pr: null, checks: { total: 0, passed: 0, failed: 0, pending: 0, state: 'none' } };
    }
    return { ok: false, ghMissing: false, error: msg || 'gh pr view failed' };
  }
  try {
    const pr = JSON.parse(res.stdout);
    return { ok: true, hasPr: true, pr, checks: summarizeStatusChecks(pr.statusCheckRollup) };
  } catch (err) {
    return { ok: false, ghMissing: false, error: `Failed to parse gh output: ${err.message}` };
  }
}

// Read only locally known branch refs. No fetch, model call, diff contents or commit bodies.
export async function getPrDraft(cwd, { base = '', env = process.env } = {}) {
  const { root } = await requireGitRoot(cwd, env);
  let target = trimStr(base);
  if (!target) {
    const sym = await execGit(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], root, { env });
    const ref = sym.stdout.trim();
    if (!sym.ok || !ref.startsWith('refs/remotes/origin/')) {
      throw statusError(400, 'Enter a base branch. Git has no local record of the default branch for origin.');
    }
    target = ref.slice('refs/remotes/origin/'.length);
  }
  target = validateBranchName(target, 'base');
  const branch = await getCurrentBranchLabel(root, env);
  if (branch === target) throw statusError(400, 'Choose a different base branch from the source branch.');
  const oid = await verifyGitRef(root, 'HEAD^{commit}', env);
  if (!oid) throw statusError(400, 'Commit your changes before drafting a pull request.');

  for (const ref of [`refs/remotes/origin/${target}`, `refs/heads/${target}`]) {
    const baseCommit = await verifyGitRef(root, `${ref}^{commit}`, env);
    if (!baseCommit) continue;
    const log = await execGit(['log', '--no-show-signature', '--format=%s', '-z', '-21', `${baseCommit}..${oid}`], root, { env });
    if (!log.ok) throw statusError(400, 'Could not read the local commit history for these branches.');
    const subjects = log.stdout.split('\0').map((s) => s.trim().slice(0, 240)).filter(Boolean);
    if (!subjects.length) throw statusError(400, 'No committed changes ahead of that base. Commit your work or choose another branch.');
    return {
      ok: true, branch, base: target, head: oid,
      source: ref.replace(/^refs\/(heads|remotes)\//, ''),
      title: subjects[0].slice(0, 160),
      body: [subjects.length > 20 ? '## Latest 20 commits' : '## Changes', '', ...subjects.slice(0, 20).map((s) => `- ${s}`)].join('\n'),
    };
  }
  throw statusError(400, 'Base branch not found locally. Check its name or fetch it first.');
}

export async function createPr(
  cwd,
  { title, body = '', base = '', draft = false, expectedBranch = '', expectedHead = '', env = process.env, ghBin = 'gh' } = {},
) {
  const ctx = await requireGitRoot(cwd, env);
  if (expectedBranch && (await getCurrentBranchLabel(ctx.root, env)) !== expectedBranch) {
    throw statusError(409, 'The current branch changed. Refresh the diff and review the source branch before creating a pull request.');
  }
  if (expectedHead && (await verifyGitRef(ctx.root, 'HEAD', env)) !== expectedHead) {
    throw statusError(409, 'The source commit changed. Review the new commits and update your draft.');
  }
  const cleanTitle = trimStr(title);
  if (!cleanTitle || cleanTitle.length > 256 || /[\0\r\n]/.test(cleanTitle)) {
    throw statusError(400, 'PR title is required (single line, <= 256 chars)');
  }
  const cleanBase = trimStr(base) ? validateBranchName(base, 'base') : '';
  const args = ['pr', 'create', '--title', cleanTitle, '--body', String(body ?? ''), ...(cleanBase ? ['--base', cleanBase] : []), ...(draft ? ['--draft'] : [])];
  const res = await execGh(args, ctx.root, { env, timeout: 45_000, ghBin });
  if (res.ghMissing) return { ok: false, ghMissing: true, error: GH_MISSING_MSG };
  if (!res.ok) return { ok: false, ghMissing: false, error: gitErr(res, 'gh pr create failed').slice(0, 1000) };
  const out = `${res.stdout}\n${res.stderr}`.trim();
  return { ok: true, url: /https?:\/\/[^\s]+/i.exec(out)?.[0] || '', output: out.slice(0, 1000) };
}

const clampGhLimit = (raw, fallback = 25) => (Number.isFinite(Number(raw)) ? Math.max(1, Math.min(50, Math.floor(Number(raw)))) : fallback);
const normalizeGhAuthor = (a) => (!a ? '' : typeof a === 'string' ? a.trim() : trimStr(a.login || a.name));

function classifyGhUnavailableReason(res, fallback = 'GitHub CLI unavailable') {
  if (res?.ghMissing) return GH_MISSING_MSG;
  const raw = `${res?.stderr || ''}\n${res?.stdout || ''}`.trim();
  if (/not logged into any github hosts|gh auth login|to get started with github cli|authentication/i.test(raw)) {
    return 'GitHub CLI is not authenticated (run gh auth login)';
  }
  if (/not a git repository|none of the git remotes|no git remotes|could not resolve to a repository/i.test(raw)) {
    return 'Repository is not linked to a GitHub remote';
  }
  return (raw || fallback).replace(/\s+/g, ' ').slice(0, 300);
}

async function fetchGhList(cwd, { kind, states, state, stateErr, limit, fields, key, env, ghBin }) {
  const cleanState = trimStr(state || 'open').toLowerCase();
  if (!states.has(cleanState)) throw statusError(400, stateErr);
  const ctx = await resolveGitRoot(cwd, { env });
  const unavail = (reason) => ({ ok: true, available: false, reason, [key]: [] });
  if (!ctx.isGit) return { errorResult: unavail('Not a git repository') };
  const res = await execGh([kind, 'list', '--state', cleanState, '--limit', String(clampGhLimit(limit, 25)), '--json', fields], ctx.root, { env, ghBin });
  if (!res.ok) return { errorResult: unavail(classifyGhUnavailableReason(res, `gh ${kind} list unavailable`)) };
  let parsed;
  try { parsed = JSON.parse(res.stdout || '[]'); } catch { return { errorResult: unavail(`Failed to parse gh ${kind} list output`) }; }
  return Array.isArray(parsed) ? { items: parsed } : { errorResult: unavail(`Unexpected gh ${kind} list output`) };
}

export async function listGitHubIssues(cwd, { state = 'open', limit = 25, env = process.env, ghBin = 'gh' } = {}) {
  const fetched = await fetchGhList(cwd, {
    kind: 'issue', states: GH_ISSUE_STATES, state, stateErr: "state must be 'open', 'closed', or 'all'",
    limit, fields: 'number,title,state,labels,author,updatedAt,url,body', key: 'issues', env, ghBin,
  });
  if (fetched.errorResult) return fetched.errorResult;
  const issues = fetched.items.map((item) => ({
    number: Number(item?.number) || 0,
    title: trimStr(item?.title),
    state: trimStr(item?.state),
    labels: Array.isArray(item?.labels) ? item.labels.map((l) => trimStr(typeof l === 'string' ? l : l?.name)).filter(Boolean) : [],
    author: normalizeGhAuthor(item?.author),
    updatedAt: trimStr(item?.updatedAt),
    url: trimStr(item?.url),
    body: String(item?.body || '').slice(0, 2000),
  }));
  return { ok: true, available: true, issues };
}

export async function listGitHubPrs(cwd, { state = 'open', limit = 25, env = process.env, ghBin = 'gh' } = {}) {
  const fetched = await fetchGhList(cwd, {
    kind: 'pr', states: GH_PR_STATES, state, stateErr: "state must be 'open', 'closed', 'merged', or 'all'",
    limit, fields: 'number,title,state,headRefName,baseRefName,author,updatedAt,url,isDraft,reviewDecision,statusCheckRollup', key: 'prs', env, ghBin,
  });
  if (fetched.errorResult) return fetched.errorResult;
  const prs = fetched.items.map((item) => {
    const rollup = Array.isArray(item?.statusCheckRollup) ? item.statusCheckRollup : [];
    const failedChecksCount = rollup.filter((c) => GH_FAILED_CHECK_VERDICTS.has(String(c?.conclusion || c?.state || '').toUpperCase())).length;
    return {
      number: Number(item?.number) || 0,
      title: trimStr(item?.title),
      state: trimStr(item?.state),
      headRefName: trimStr(item?.headRefName),
      baseRefName: trimStr(item?.baseRefName),
      author: normalizeGhAuthor(item?.author),
      updatedAt: trimStr(item?.updatedAt),
      url: trimStr(item?.url),
      isDraft: Boolean(item?.isDraft),
      reviewDecision: trimStr(item?.reviewDecision),
      failedChecksCount,
      checks: summarizeStatusChecks(rollup),
    };
  });
  return { ok: true, available: true, prs };
}

// The Issues & PRs drawer requests line-level discussions only when someone opens a review.
const THREADS_QUERY = `query($owner:String!, $repo:String!, $num:Int!) {
  repository(owner:$owner, name:$repo) {
    pullRequest(number:$num) {
      url headRefOid
      reviewThreads(last:50) {
        pageInfo { hasPreviousPage }
        nodes {
          isResolved isOutdated path line
          comments(last:3) { pageInfo { hasPreviousPage } nodes { author { login } body url } }
        }
      }
    }
  }
}`;

async function preparePrReview(root, pr, head, checks, comments, options) {
  const items = checks.map((c) => ({ kind: 'check', label: c.name, detail: c.state, link: c.link }));
  const result = await execGh(
    ['api', 'graphql', '-F', 'owner={owner}', '-F', 'repo={repo}', '-F', `num=${pr.number}`, '-f', `query=${THREADS_QUERY}`],
    root,
    options,
  );
  let remote;
  if (result.ok) {
    try {
      const response = JSON.parse(result.stdout);
      if (!response.errors?.length) remote = response.data?.repository?.pullRequest;
    } catch { /* Keep checks and top-level comments available if response is incomplete. */ }
  }
  const warnings = [];
  const threads = remote?.reviewThreads;
  if (!Array.isArray(threads?.nodes)) {
    warnings.push('Could not load inline discussions. Only checks and general comments are shown.');
  } else {
    if (remote.url !== pr.url || !head || remote.headRefOid !== head) {
      throw statusError(409, 'The PR changed while loading the review. Open it again to refresh.');
    }
    if (threads.pageInfo?.hasPreviousPage) warnings.push('Only the latest 50 inline discussions were checked.');
    for (const thread of threads.nodes) {
      if (!thread || thread.isResolved !== false || thread.isOutdated !== false) continue;
      const messages = (thread.comments?.nodes || []).filter((m) => m?.body?.trim());
      if (!messages.length) continue;
      const lines = messages.map((m) => `${m.author?.login || 'reviewer'}: ${m.body.trim()}`);
      if (thread.comments.pageInfo?.hasPreviousPage) lines.unshift('[Earlier replies omitted]');
      items.push({ kind: 'thread', label: thread.path + (thread.line ? `:${thread.line}` : ''), detail: lines.join('\n'), link: messages.at(-1).url });
    }
  }
  for (const c of comments.slice().reverse()) items.push({ kind: 'comment', label: `${c.author} · ${c.state}`, detail: c.body });
  const header = [`PR #${pr.number} · ${pr.title}`, pr.url, [pr.headRefName, head].filter(Boolean).join(' · ')].filter(Boolean).join('\n');
  const id = crypto.createHash('sha256').update(JSON.stringify([header, items, warnings])).digest('hex');
  for (const item of items) if (item.detail.length > 2000) item.detail = `${item.detail.slice(0, 2000)}… [excerpt]`;
  return { header, items, warnings, id };
}

export async function getPrFeedback(cwd, prNumber, { env = process.env, ghBin = 'gh', review = false } = {}) {
  const rawNum = typeof prNumber === 'number' ? String(prNumber) : trimStr(prNumber);
  if (!/^[1-9]\d{0,6}$/.test(rawNum)) throw statusError(400, 'prNumber must be a positive integer between 1 and 9999999');
  const num = Number(rawNum);
  const fail = (reason, extra = {}) => ({ ok: false, available: false, ...extra, reason, pr: null, failedChecks: [], reviewComments: [], summaryMarkdown: '' });

  const ctx = await resolveGitRoot(cwd, { env });
  if (!ctx.isGit) return fail('Not a git repository');
  const fields = `number,title,url,headRefName,baseRefName,statusCheckRollup,comments,reviews${review ? ',headRefOid' : ''}`;
  const res = await execGh(['pr', 'view', String(num), '--json', fields], ctx.root, { env, ghBin });
  if (!res.ok) return fail(classifyGhUnavailableReason(res, `gh pr view #${num} failed`), { ghMissing: Boolean(res.ghMissing) });

  let raw;
  try { raw = JSON.parse(res.stdout || '{}'); } catch { return fail('Failed to parse gh pr view output'); }

  const rollup = Array.isArray(raw?.statusCheckRollup) ? raw.statusCheckRollup : [];
  const failedChecks = rollup.reduce((acc, chk) => {
    const verdict = String(chk?.conclusion || chk?.state || '').toUpperCase();
    if (GH_FAILED_CHECK_VERDICTS.has(verdict)) {
      acc.push({
        name: trimStr(chk?.name || chk?.context || chk?.workflowName || 'check'),
        state: verdict,
        link: trimStr(chk?.detailsUrl || chk?.targetUrl || chk?.url),
      });
    }
    return acc;
  }, []);

  const reviewComments = [];
  const pushComment = (list, defaultAuthor, stateFn, dateFn) => {
    for (const entry of Array.isArray(list) ? list : []) {
      const body = trimStr(entry?.body);
      if (!body) continue;
      reviewComments.push({
        author: normalizeGhAuthor(entry?.author) || defaultAuthor,
        body: review ? body : body.slice(0, 2000),
        createdAt: trimStr(dateFn(entry)),
        state: stateFn(entry),
      });
    }
  };
  pushComment(raw?.reviews, 'reviewer', (r) => trimStr(r?.state || 'COMMENTED'), (r) => r?.submittedAt || r?.createdAt);
  pushComment(raw?.comments, 'commenter', () => 'COMMENT', (c) => c?.createdAt);
  reviewComments.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  const pr = {
    number: Number(raw?.number) || num,
    title: trimStr(raw?.title),
    url: trimStr(raw?.url),
    headRefName: trimStr(raw?.headRefName),
    baseRefName: trimStr(raw?.baseRefName),
    checks: summarizeStatusChecks(rollup),
  };
  if (review) {
    if (pr.number !== num) throw statusError(409, 'GitHub returned a different pull request. Refresh and try again.');
    return { ok: true, available: true, pr, review: await preparePrReview(ctx.root, pr, raw.headRefOid, failedChecks, reviewComments, { env, ghBin }) };
  }

  const branchInfo = pr.headRefName && pr.baseRefName ? ` (\`${pr.headRefName}\` -> \`${pr.baseRefName}\`)` : '';
  const heading = pr.url ? `[PR #${pr.number}: ${pr.title}](${pr.url})` : `PR #${pr.number}: ${pr.title}`;
  const mdLines = [`### ${heading}${branchInfo}`];
  const pushSection = (items, title, emptyMsg, noun, fmt) => {
    if (!items.length) return mdLines.push('', emptyMsg);
    mdLines.push('', `**${title} (${items.length})**`, ...items.slice(0, 15).map(fmt));
    if (items.length > 15) mdLines.push(`- ...and ${items.length - 15} more ${noun}`);
  };
  pushSection(failedChecks, 'Failing CI Checks', 'No failing CI checks.', 'failing check(s)', (c) => `- ${c.link ? `[${c.name}](${c.link})` : c.name}: \`${c.state}\``);
  pushSection(reviewComments, 'Review Comments', 'No review comments.', 'comment(s)', (rc) => `- **${rc.author}**${rc.state ? ` [${rc.state}]` : ''}: ${rc.body.replace(/\s+/g, ' ').slice(0, 400)}`);
  return { ok: true, available: true, pr, failedChecks, reviewComments, summaryMarkdown: mdLines.join('\n') };
}

// ---------------- Async Hidden-Ref Git Checkpoints ----------------

/** Capture a working-tree snapshot (incl. untracked) to `refs/agent-hub/checkpoints/<channel>/<runId>` via a temp GIT_INDEX_FILE. */
export async function createCheckpoint(cwd, { channel = 'general', runId = '', label = '', meta = {}, env = process.env } = {}) {
  const ctx = await resolveGitRoot(cwd, { env });
  if (!ctx.isGit) return { ok: false, isGit: false, error: 'Not a git repository' };

  const sanChannel = sanitizeCheckpointSegment(channel, 'general');
  const sanRunId = sanitizeCheckpointSegment(trimStr(runId) || `cp-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`, `cp-${Date.now()}`);
  const ref = `${CHECKPOINT_REF_PREFIX}${sanChannel}/${sanRunId}`;
  const cleanLabel = String(label || '').replace(/[\0\r\n]+/g, ' ').trim().slice(0, 200);
  const createdAt = new Date().toISOString();
  const tmpIndex = path.join(os.tmpdir(), `ahub-cp-${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.idx`);
  const indexEnv = {
    ...env,
    GIT_INDEX_FILE: tmpIndex,
    GIT_AUTHOR_NAME: env.GIT_AUTHOR_NAME || 'Agent Hub',
    GIT_AUTHOR_EMAIL: env.GIT_AUTHOR_EMAIL || 'checkpoint@agent-hub.local',
    GIT_COMMITTER_NAME: env.GIT_COMMITTER_NAME || 'Agent Hub',
    GIT_COMMITTER_EMAIL: env.GIT_COMMITTER_EMAIL || 'checkpoint@agent-hub.local',
  };

  try {
    const headOid = await verifyGitRef(ctx.root, 'HEAD', env);
    if (headOid) await execGitOrThrow(['read-tree', headOid], ctx.root, indexEnv, 'Checkpoint read-tree failed');
    await execGitOrThrow(['add', '-A'], ctx.root, indexEnv, 'Checkpoint git add -A failed');
    const treeOid = (await execGitOrThrow(['write-tree'], ctx.root, indexEnv, 'Checkpoint write-tree failed')).stdout.trim();
    if (!treeOid) throw statusError(500, 'Checkpoint write-tree failed: unknown error');

    const payload = { channel: sanChannel, runId: sanRunId, label: cleanLabel, createdAt, head: headOid || null, meta: meta && typeof meta === 'object' ? meta : {} };
    const commitMsg = `agent-hub checkpoint: ${cleanLabel || sanRunId}\n\n${JSON.stringify(payload)}\n`;
    const commitRes = await execGitStdin(['commit-tree', treeOid, ...(headOid ? ['-p', headOid] : [])], commitMsg, ctx.root, { env: indexEnv });
    if (!commitRes.ok || !commitRes.stdout.trim()) {
      throw statusError(500, `Checkpoint commit-tree failed: ${(commitRes.stderr || 'unknown error').trim()}`);
    }
    const oid = commitRes.stdout.trim();
    await execGitOrThrow(['update-ref', ref, oid], ctx.root, env, 'Checkpoint update-ref failed');
    return { ok: true, ref, oid, tree: treeOid, channel: sanChannel, runId: sanRunId, label: cleanLabel, createdAt, meta: payload.meta };
  } finally {
    await fs.rm(tmpIndex, { force: true }).catch(() => {});
    await fs.rm(`${tmpIndex}.lock`, { force: true }).catch(() => {});
  }
}

/** List hidden-ref checkpoints newest-first (optionally filtered by channel). */
export async function listCheckpoints(cwd, channel = '', { limit = 100, env = process.env } = {}) {
  const ctx = await resolveGitRoot(cwd, { env });
  if (!ctx.isGit) return { ok: true, isGit: false, checkpoints: [] };
  const sanChannel = trimStr(channel) ? sanitizeCheckpointSegment(channel, '') : '';
  const prefix = sanChannel ? `${CHECKPOINT_REF_PREFIX}${sanChannel}/` : CHECKPOINT_REF_PREFIX;
  const maxItems = Math.max(1, Math.min(500, Number(limit) || 100));

  const fmt = '%(refname)%00%(objectname)%00%(tree)%00%(committerdate:iso-strict)%00%(subject)%00%(contents:body)%1e';
  const res = await execGit(['for-each-ref', '--sort=-committerdate', `--format=${fmt}`, prefix], ctx.root, { env });
  if (!res.ok) return { ok: false, isGit: true, checkpoints: [], error: (res.stderr || 'for-each-ref failed').trim() };

  const checkpoints = [];
  for (const rawRec of res.stdout.split('\x1e')) {
    const parts = rawRec.replace(/^\r?\n+/, '').split('\0');
    if (parts.length < 4 || !parts[0].startsWith(CHECKPOINT_REF_PREFIX)) continue;
    const [ref, oid, tree, committerDate, subject = '', body = ''] = parts;
    const rel = ref.slice(CHECKPOINT_REF_PREFIX.length);
    const slashIdx = rel.indexOf('/');
    let parsedMeta = null;
    if (body.trim()) { try { parsedMeta = JSON.parse(body.trim()); } catch { parsedMeta = null; } }
    checkpoints.push({
      ref, oid, tree,
      channel: parsedMeta?.channel || (slashIdx === -1 ? rel : rel.slice(0, slashIdx)),
      runId: parsedMeta?.runId || (slashIdx === -1 ? '' : rel.slice(slashIdx + 1)),
      label: parsedMeta?.label ?? subject.replace(/^agent-hub checkpoint:\s*/i, ''),
      createdAt: parsedMeta?.createdAt || committerDate,
      ...(parsedMeta?.meta ? { meta: parsedMeta.meta } : {}),
    });
    if (checkpoints.length >= maxItems) break;
  }
  return { ok: true, isGit: true, checkpoints };
}

/** Diff two checkpoint refs (or a checkpoint ref against the current working tree when `toRef` is omitted). */
export async function diffCheckpoint(cwd, fromRef, toRef = '', opts = {}) {
  const cleanFrom = validateGitRef(fromRef, 'fromRef');
  const cleanTo = trimStr(toRef) ? validateGitRef(toRef, 'toRef') : '';
  return getGitDiff(cwd, { ...opts, scope: 'checkpoint', fromRef: cleanFrom, toRef: cleanTo });
}

async function pruneEmptyParents(fileAbs, stopRoot) {
  const stopNorm = normPathCompare(stopRoot);
  let dir = path.dirname(fileAbs);
  for (let i = 0; i < 32; i++) {
    if (normPathCompare(dir) === stopNorm) break;
    const rel = path.relative(stopRoot, dir);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) break;
    try {
      if ((await fs.readdir(dir)).length > 0) break;
      await fs.rmdir(dir);
      dir = path.dirname(dir);
    } catch { break; }
  }
}

/** Rewind a worktree cleanly to a saved checkpoint ref (gated to worktrees unless `allowNonWorktree: true`). */
export async function rewindToCheckpoint(cwd, ref, { allowNonWorktree = false, env = process.env } = {}) {
  const ctx = await requireGitRoot(cwd, env);
  if (!ctx.isWorktree && allowNonWorktree !== true) {
    throw statusError(403, 'Rewinding files is restricted to isolated git worktrees (pass allowNonWorktree: true to override)');
  }
  const cleanRef = validateGitRef(ref, 'ref');
  const [targetOid, targetTree] = await Promise.all([
    verifyGitRef(ctx.root, `${cleanRef}^{commit}`, env),
    verifyGitRef(ctx.root, `${cleanRef}^{tree}`, env),
  ]);
  if (!targetOid || !targetTree) throw statusError(404, `Checkpoint ref '${cleanRef}' not found`);

  const backup = await createCheckpoint(ctx.root, {
    channel: 'pre-rewind',
    runId: `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    label: `Pre-rewind backup before ${cleanRef}`,
    meta: { targetRef: cleanRef, targetOid },
    env,
  });

  const [untrackedBefore, lsTreeRes] = await Promise.all([
    listUntrackedFiles(ctx.root, '', env),
    execGit(['ls-tree', '-r', '--name-only', '-z', targetTree], ctx.root, { env }),
  ]);
  const targetFiles = new Set(lsTreeRes.ok ? splitNul(lsTreeRes.stdout) : []);
  const removedUntracked = [];
  for (const rel of untrackedBefore) {
    try {
      const safe = await resolveSafeRepoPath(ctx.root, rel);
      if (await pathExists(safe.abs)) {
        await fs.rm(safe.abs, { recursive: true, force: true });
        await pruneEmptyParents(safe.abs, ctx.root);
      }
      if (!targetFiles.has(rel)) removedUntracked.push(rel);
    } catch { /* never touch anything failing path safety check */ }
  }

  await execGitOrThrow(['read-tree', '--reset', '-u', targetTree], ctx.root, env, 'Failed to restore checkpoint tree');
  const realignArgs = (await verifyGitRef(ctx.root, 'HEAD', env))
    ? ['reset', '--mixed', '--quiet', 'HEAD']
    : ['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '.'];
  await execGit(realignArgs, ctx.root, { env });
  return { ok: true, ref: cleanRef, oid: targetOid, tree: targetTree, backupRef: backup.ok ? backup.ref : '', removedUntracked };
}
