// Bounded, read-only per-run diff capture, unified-diff summaries, and safe reverse-apply.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { killTree } from './env.mjs';
import { redactSecrets } from './schema.mjs';

const DEFAULT_MAX_BYTES = 64 * 1024;
const GIT_TIMEOUT_MS = 3500;
const GIT_MAX_BUFFER = 512 * 1024;
const GIT_ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
const sha256 = (text) => crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');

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

async function inspectGitTree(cwd, env) {
  if (!(await isGitWorkTree(cwd, env))) return null;
  const hasHead = (await runGit(['rev-parse', '--verify', 'HEAD'], cwd, env)) !== null;
  const [patchOut, statusOut] = await Promise.all([
    runGit(['-c', 'core.quotepath=false', 'diff', '--no-color', ...(hasHead ? ['HEAD'] : [])], cwd, env),
    runGit(['-c', 'core.quotepath=false', 'status', '--porcelain', '-z'], cwd, env),
  ]);
  return patchOut === null && statusOut === null ? null : { patchOut, statusOut };
}

export function redactDiffForDisplay(diff) {
  if (!diff || typeof diff !== 'object') return diff;
  const { raw_patch: _drop, ...safe } = diff;
  if (typeof safe.patch === 'string') safe.patch = redactSecrets(safe.patch);
  return safe;
}

export function summarizeUnifiedDiff(rawDiff, { source = 'adapter', maxBytes = DEFAULT_MAX_BYTES, redact = true } = {}) {
  const normalized = String(rawDiff || '').replace(/\r\n/g, '\n');
  if (!normalized.trim()) return null;
  const cleanRaw = normalized.trimEnd();
  const cleanDisplay = (redact ? redactSecrets(normalized) : normalized).trimEnd();
  if (!cleanDisplay.trim()) return null;

  const files = [];
  let current = null;
  let added = 0;
  let deleted = 0;
  const pushFile = (p) => { current = { path: p, added: 0, deleted: 0 }; files.push(current); };

  for (const line of cleanRaw.split('\n')) {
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

export async function captureGitBaseline(cwd, { env = process.env } = {}) {
  const tree = await inspectGitTree(cwd, env);
  return tree ? { untracked: new Set(parseUntrackedFromStatus(tree.statusOut)), patchHash: sha256(tree.patchOut || '') } : null;
}

export async function captureGitDiff(cwd, { maxBytes = DEFAULT_MAX_BYTES, env = process.env, redact = true, baseline = null } = {}) {
  const tree = await inspectGitTree(cwd, env);
  if (!tree) return null;
  const allUntracked = parseUntrackedFromStatus(tree.statusOut);
  const baseSet = baseline?.untracked instanceof Set ? baseline.untracked : Array.isArray(baseline?.untracked) ? new Set(baseline.untracked) : null;
  const untracked = baseSet ? allUntracked.filter((p) => !baseSet.has(p)) : allUntracked;
  const patchText = tree.patchOut || '';
  const patchUnchanged = Boolean(baseline && typeof baseline.patchHash === 'string' && sha256(patchText) === baseline.patchHash);
  if (patchUnchanged && !untracked.length) return null;

  const summary = patchUnchanged ? null : summarizeUnifiedDiff(patchText, { source: 'git', maxBytes, redact });
  if (!summary && !untracked.length) return null;
  if (!summary) {
    return {
      source: 'git', files: untracked.slice(0, 100).map((p) => ({ path: p, added: 0, deleted: 0, untracked: true })),
      added: 0, deleted: 0, truncated: false, patch: '',
    };
  }
  const seen = new Set(summary.files.map((f) => f.path));
  for (const p of untracked) {
    if (!seen.has(p) && summary.files.length < 100) summary.files.push({ path: p, added: 0, deleted: 0, untracked: true });
  }
  return summary;
}

export async function revertUnifiedDiff(cwd, patch, { env = process.env } = {}) {
  const fail = (status, error) => ({ ok: false, status, error });
  if (!cwd || !fs.existsSync(cwd)) return fail(400, `working folder does not exist: ${cwd || '(empty)'}`);
  if (!(await isGitWorkTree(cwd, env))) return fail(400, 'revert requires a git working tree');
  const cleanPatch = String(patch || '').replace(/\r\n/g, '\n');
  if (!cleanPatch.trim()) return fail(400, 'run diff has no unified patch to revert');

  const check = await spawnGit(['apply', '--reverse', '--check', '-'], cwd, env, { input: cleanPatch, timeoutMs: 8000, maxBuffer: 0 });
  if (!check.ok) {
    return fail(409, `cannot revert cleanly (files may have changed since this run): ${check.stderr.slice(0, 400) || 'git apply --reverse --check failed'}`);
  }
  const applied = await spawnGit(['apply', '--reverse', '-'], cwd, env, { input: cleanPatch, timeoutMs: 8000, maxBuffer: 0 });
  if (!applied.ok) return fail(500, `git apply --reverse failed: ${applied.stderr.slice(0, 400) || 'unknown error'}`);
  return { ok: true, reverted_at: new Date().toISOString() };
}
