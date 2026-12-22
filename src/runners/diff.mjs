// Bounded per-run diff capture that leaves your files and what you staged alone, unified-diff summaries, and safe reverse-apply.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { killTree } from './env.mjs';
import { redactSecrets } from './schema.mjs';

const DEFAULT_MAX_BYTES = 64 * 1024;
const GIT_TIMEOUT_MS = 3500;
const GIT_MAX_BUFFER = 512 * 1024;
const GIT_ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };

export function truncateUtf8Bytes(str, maxBytes = DEFAULT_MAX_BYTES) {
  const s = String(str ?? '');
  const limit = Math.max(0, Number(maxBytes) || 0);
  const buf = Buffer.from(s, 'utf8');
  if (buf.length <= limit) return { text: s, truncated: false };
  let end = limit;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return { text: buf.subarray(0, end).toString('utf8'), truncated: true };
}

export function unquoteGitPath(raw) {
  const s = String(raw || '').trim();
  if (!s.startsWith('"') || !s.endsWith('"') || s.length < 2) return s;
  const inner = s.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === '\\' && i + 1 < inner.length) {
      const oct = inner.slice(i + 1, i + 4);
      if (/^[0-7]{3}$/.test(oct)) { bytes.push(parseInt(oct, 8)); i += 3; continue; }
      if (GIT_ESCAPES[inner[i + 1]] !== undefined) { bytes.push(GIT_ESCAPES[inner[i + 1]]); i += 1; continue; }
    }
    bytes.push(...Buffer.from(inner[i], 'utf8'));
  }
  return Buffer.from(bytes).toString('utf8');
}

function parseDiffGitLine(line) {
  const rest = line.slice('diff --git '.length).trim();
  if (!rest) return '';
  const tokens = [];
  for (let i = 0; i < rest.length && tokens.length < 2; ) {
    while (i < rest.length && rest[i] === ' ') i++;
    if (i >= rest.length) break;
    if (rest[i] === '"') {
      let j = i + 1;
      while (j < rest.length) {
        if (rest[j] === '\\' && j + 1 < rest.length) j += 2;
        else if (rest[j++] === '"') break;
      }
      tokens.push(unquoteGitPath(rest.slice(i, j)));
      i = j;
    } else {
      const a = tokens.length === 0 ? rest.indexOf(' b/', i) : -1;
      const b = tokens.length === 0 ? rest.indexOf(' "b/', i) : -1;
      const cut = a >= 0 && (b < 0 || a < b) ? a : b;
      tokens.push(rest.slice(i, cut >= 0 ? cut : rest.length));
      i = cut >= 0 ? cut + 1 : rest.length;
    }
  }
  return (tokens[1] || tokens[0] || rest).replace(/^[ab]\//, '');
}

function spawnGit(args, cwd, env = process.env, { input = null, timeoutMs = GIT_TIMEOUT_MS, maxBuffer = GIT_MAX_BUFFER } = {}) {
  return new Promise((resolve) => {
    const child = spawn('git', args, {
      cwd, env, windowsHide: true, detached: process.platform !== 'win32',
      stdio: [input != null ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    const outChunks = [];
    let outBytes = 0;
    let stderr = '';
    let done = false;
    const finish = (ok, code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ok, code, stdout: Buffer.concat(outChunks).toString('utf8'), stderr: stderr.trim() });
    };
    const timer = setTimeout(() => { killTree(child); finish(false, -1); }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (d) => {
      outBytes += d.length;
      if (maxBuffer && outBytes > maxBuffer) { killTree(child); finish(false, -1); return; }
      outChunks.push(d);
    });
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (err) => { stderr = err.message; finish(false, -1); });
    child.on('close', (code) => finish(code === 0, code));
    if (input != null) {
      child.stdin.on('error', () => {});
      const payload = String(input);
      child.stdin.end(payload.endsWith('\n') ? payload : `${payload}\n`);
    }
  });
}

const runGit = async (args, cwd, env) => {
  const res = await spawnGit(args, cwd, env);
  return res.ok ? res.stdout : null;
};

async function isGitWorkTree(cwd, env) {
  if (!cwd || !fs.existsSync(cwd)) return false;
  const inside = await runGit(['rev-parse', '--is-inside-work-tree'], cwd, env);
  return Boolean(inside && inside.trim() === 'true');
}

/** Top folder of the Git checkout that `cwd` is in, or ''. */
async function gitTopOf(cwd, env) {
  return (await isGitWorkTree(cwd, env)) ? (await runGit(['rev-parse', '--show-toplevel'], cwd, env))?.trim() || '' : '';
}

const folderKey = (top) => fs.promises.realpath(top).catch(() => path.resolve(top));
/** One name for a Git checkout, however the folder was spelled and whichever sub-folder it was, or ''. */
export async function gitFolderKey(cwd, env = process.env) {
  const top = await gitTopOf(cwd, env);
  return top ? folderKey(top) : '';
}

/** Saves the tracked files as they are now as a Git tree. It works on a copy of the index, so what is staged stays as it is. */
async function snapshotTracked(top, env) {
  const index = (await runGit(['rev-parse', '--git-path', 'index'], top, env))?.trim();
  if (!index) return '';
  const copy = path.join(os.tmpdir(), `ahub-run-${process.pid}-${crypto.randomBytes(8).toString('hex')}.idx`);
  const copyEnv = { ...env, GIT_INDEX_FILE: copy };
  try {
    const source = path.resolve(top, index);
    const stat = await fs.promises.stat(source).catch(() => null);
    if (stat) {
      await fs.promises.copyFile(source, copy);
      // Git trusts a file's size and time unless it is as new as the index. A younger copy would hide a quick edit of the same length.
      const at = Math.floor(stat.mtimeMs / 1000);
      await fs.promises.utimes(copy, at, at);
    }
    if ((await runGit(['-c', 'core.safecrlf=false', 'add', '-u'], top, copyEnv)) === null) return '';
    return (await runGit(['write-tree'], top, copyEnv))?.trim() || '';
  } catch {
    return '';
  } finally {
    for (const f of [copy, `${copy}.lock`]) await fs.promises.rm(f, { force: true }).catch(() => {});
  }
}

const REVERT_BLOCKS = [
  [(d) => d.source === 'git' && !d.scoped, 'This run was saved by an older version, which did not keep your own changes apart. Undo it with Git.'],
  [(d) => d.shared, 'Another agent worked in this folder at the same time, so its changes would be undone too. Undo this run with Git.'],
  [(d) => d.moved_head, 'Something was committed, or the branch was switched, during this run. Undo it with Git.'],
];
/** Why this run's changes cannot be undone safely, or '' when they can. */
export const revertBlockReason = (diff) => REVERT_BLOCKS.find(([applies]) => applies(diff))?.[1] || '';

export function redactDiffForDisplay(diff) {
  if (!diff || typeof diff !== 'object') return diff;
  const { raw_patch: _drop, ...safe } = diff;
  if (typeof safe.patch === 'string') safe.patch = redactSecrets(safe.patch);
  const blocked = revertBlockReason(diff);
  return blocked ? { ...safe, revert_blocked: blocked } : safe;
}

/** CRLF on a patch's own lines came from the transport and goes. CRLF only on content lines is part of the files, and the patch fits only with it. */
function plainPatch(raw) {
  const text = String(raw || '');
  return /^(?:diff --git|@@) [^\r\n]*\r\n/m.test(text) ? text.replace(/\r\n/g, '\n') : text;
}

export function summarizeUnifiedDiff(rawDiff, { source = 'adapter', maxBytes = DEFAULT_MAX_BYTES, redact = true } = {}) {
  const normalized = String(rawDiff || '').replace(/\r\n/g, '\n');
  if (!normalized.trim()) return null;
  // Only the last line break goes: a patch can end in an empty line of the file, and without it git calls the patch corrupt.
  const cleanRaw = plainPatch(rawDiff).replace(/\n$/, '');
  const cleanDisplay = (redact ? redactSecrets(normalized) : normalized).trimEnd();
  if (!cleanDisplay.trim()) return null;

  const files = [];
  let current = null;
  let added = 0;
  let deleted = 0;
  const pushFile = (p) => { current = { path: p, added: 0, deleted: 0 }; files.push(current); };

  for (const line of normalized.trimEnd().split('\n')) {
    if (line.startsWith('diff --git ')) pushFile(parseDiffGitLine(line));
    else if (line.startsWith('+++ ')) {
      const unquoted = unquoteGitPath(line.slice(4).trim().replace(/\t.*$/, '')).replace(/^b\//, '');
      if (unquoted && unquoted !== '/dev/null') {
        if (!current) pushFile(unquoted);
        else current.path = unquoted;
      }
    } else if (!line.startsWith('--- ') && !line.startsWith('@@ ')) {
      if (line.startsWith('+')) { added++; if (current) current.added++; }
      else if (line.startsWith('-')) { deleted++; if (current) current.deleted++; }
    }
  }

  const rawTrunc = truncateUtf8Bytes(cleanRaw, maxBytes);
  const displayTrunc = redact ? truncateUtf8Bytes(cleanDisplay, maxBytes) : rawTrunc;
  return {
    source, files: files.slice(0, 100), added, deleted,
    truncated: rawTrunc.truncated || displayTrunc.truncated,
    patch: displayTrunc.text, ...(redact ? { raw_patch: rawTrunc.text } : {}),
  };
}

function parseUntrackedFromStatus(statusOut) {
  const untracked = [];
  if (!statusOut) return untracked;
  const entries = statusOut.split('\0');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    if (entry.startsWith('?? ')) { if (entry.slice(3)) untracked.push(entry.slice(3)); }
    else if (/^[RC]|^.[RC]/.test(entry)) i++;
  }
  return untracked;
}

async function inspectCheckout(cwd, env) {
  const top = await gitTopOf(cwd, env);
  if (!top) return null;
  const [root, head, statusOut, tree] = await Promise.all([
    folderKey(top),
    runGit(['rev-parse', '--verify', 'HEAD'], top, env),
    runGit(['-c', 'core.quotepath=false', 'status', '--porcelain', '-z'], top, env),
    snapshotTracked(top, env),
  ]);
  return tree ? { top, root, tree, head: head?.trim() || '', untracked: statusOut === null ? null : new Set(parseUntrackedFromStatus(statusOut)) } : null;
}

/** What the folder looks like before a run. Take it before the agent can write, or its first edits count as yours. */
export const captureGitBaseline = (cwd, { env = process.env } = {}) => inspectCheckout(cwd, env);

/** What changed in the folder since `baseline`. Changes from before the run are left out. */
export async function captureGitDiff(cwd, { maxBytes = DEFAULT_MAX_BYTES, env = process.env, redact = true, baseline = null } = {}) {
  const now = baseline?.tree ? await inspectCheckout(cwd, env) : null;
  if (!now) return null;
  const patch = now.tree === baseline.tree ? null : await spawnGit(
    ['-c', 'core.quotepath=false', '-c', 'diff.suppressBlankEmpty=false', 'diff-tree', '-r', '-p', '-M', '--no-color', '--no-ext-diff', '--no-textconv', baseline.tree, now.tree],
    now.top, env, { maxBuffer: 4 * 1024 * 1024 },
  );
  const created = baseline.untracked && now.untracked ? [...now.untracked].filter((p) => !baseline.untracked.has(p)) : [];
  const summary = summarizeUnifiedDiff(patch?.ok ? patch.stdout : '', { source: 'git', maxBytes, redact })
    || (created.length ? { source: 'git', files: [], added: 0, deleted: 0, truncated: false, patch: '' } : null);
  if (!summary) return null;
  const seen = new Set(summary.files.map((f) => f.path));
  for (const p of created) {
    if (!seen.has(p) && summary.files.length < 100) summary.files.push({ path: p, added: 0, deleted: 0, untracked: true });
  }
  return { ...summary, scoped: true, ...(now.head === baseline.head ? {} : { moved_head: true }) };
}

export async function revertUnifiedDiff(cwd, patch, { env = process.env } = {}) {
  const fail = (status, error) => ({ ok: false, status, error });
  if (!cwd || !fs.existsSync(cwd)) return fail(400, `working folder does not exist: ${cwd || '(empty)'}`);
  // Started in a sub-folder, git apply skips every file outside it and still reports success.
  const top = await gitTopOf(cwd, env);
  if (!top) return fail(400, 'revert requires a git working tree');
  const cleanPatch = plainPatch(patch);
  if (!cleanPatch.trim()) return fail(400, 'run diff has no unified patch to revert');

  const check = await spawnGit(['apply', '--reverse', '--check', '-'], top, env, { input: cleanPatch, timeoutMs: 8000, maxBuffer: 0 });
  if (!check.ok) {
    return fail(409, `cannot revert cleanly (files may have changed since this run): ${check.stderr.slice(0, 400) || 'git apply --reverse --check failed'}`);
  }
  const applied = await spawnGit(['apply', '--reverse', '-'], top, env, { input: cleanPatch, timeoutMs: 8000, maxBuffer: 0 });
  if (!applied.ok) return fail(500, `git apply --reverse failed: ${applied.stderr.slice(0, 400) || 'unknown error'}`);
  return { ok: true, reverted_at: new Date().toISOString() };
}
