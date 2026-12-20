// Workspace safety helpers: canonical path matching, read-only deny rules,
// per-agent git worktree isolation, and built-in fs.statfs disk-quota health checks.
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { bootstrapWorktree, detachUntrackedWorktreeLinks } from '../worktrees.mjs';

const GIT_TIMEOUT_MS = 8000;
const IS_WIN = process.platform === 'win32';
const EMPTY_WT = (worktreeDir) => ({ exists: false, path: worktreeDir, branch: '', head: '', dirty: false, files_changed: 0 });
const wtBranch = (agentId) => `ahub/${String(agentId).replace(/[^a-z0-9_-]/gi, '-')}`;

/** Resolve a filesystem path to its canonical form, walking up to the nearest existing ancestor for new files. */
export function canonicalPath(inputPath, baseCwd = '') {
  const raw = String(inputPath || '').trim();
  if (!raw) return '';
  const abs = baseCwd && !path.isAbsolute(raw) ? path.resolve(baseCwd, raw) : path.resolve(raw);
  let resolved = abs;
  try {
    resolved = fs.realpathSync.native(abs);
  } catch {
    const tail = [];
    for (let cur = abs, i = 0; i < 40; i++) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      tail.unshift(path.basename(cur));
      cur = parent;
      try { resolved = path.join(fs.realpathSync.native(cur), ...tail); break; } catch { /* keep walking */ }
    }
  }
  const norm = path.normalize(resolved).replace(/[\\/]+$/, (m) => (m.length > 1 && !/^[A-Za-z]:\\$/.test(resolved) ? '' : m));
  return IS_WIN ? norm.toLowerCase() : norm;
}

/** True when `targetPath` is equal to or nested inside `dirPath`. */
export function isInsideDir(targetPath, dirPath, baseCwd = '') {
  const t = canonicalPath(targetPath, baseCwd);
  const d = canonicalPath(dirPath);
  if (!t || !d) return false;
  if (t === d) return true;
  const rel = path.relative(d, t);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Return the first matching read-only directory if any candidate path falls inside `readOnlyDirs`, else ''. */
export function findReadOnlyMatch(candidates = [], readOnlyDirs = [], baseCwd = '') {
  const dirs = (readOnlyDirs || []).map((d) => String(d || '').trim()).filter(Boolean);
  if (!dirs.length) return '';
  for (const cand of candidates) {
    const c = String(cand || '').trim();
    const hit = c && dirs.find((dir) => isInsideDir(c, dir, baseCwd));
    if (hit) return hit;
  }
  return '';
}

/** Claude Code `--disallowedTools` rules blocking edits/writes inside pinned read-only folders. */
export function claudeReadOnlyDenyRules(readOnlyDirs = []) {
  return (readOnlyDirs || [])
    .map((d) => String(d || '').trim())
    .filter(Boolean)
    .flatMap((dir) => {
      const posix = path.resolve(dir).replace(/\\/g, '/').replace(/\/+$/, '');
      return ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].map((t) => `${t}(${posix}/**)`);
    });
}

export function worktreePathFor(dataDir, agentId) {
  return path.join(dataDir, 'runners', String(agentId), 'worktree');
}

function runGitSync(args, cwd, env = process.env) {
  try {
    return { ok: true, stdout: execFileSync('git', args, { cwd, env, windowsHide: true, timeout: GIT_TIMEOUT_MS, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(), stderr: '' };
  } catch (err) {
    return { ok: false, stdout: String(err.stdout || '').trim(), stderr: String(err.stderr || err.message || '').trim() };
  }
}

function runGitAsync(args, cwd, env = process.env) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, env, windowsHide: true, timeout: GIT_TIMEOUT_MS, maxBuffer: 256 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || '').trim(), stderr: String(stderr || (err ? err.message : '') || '').trim() });
    });
  });
}

function buildWorktreeInfo(worktreeDir, headRes, branchRes, statusRes) {
  const lines = statusRes.ok && statusRes.stdout ? statusRes.stdout.split(/\r?\n/).filter(Boolean) : [];
  return { exists: true, path: worktreeDir, branch: branchRes.ok ? branchRes.stdout : '', head: headRes.stdout, dirty: lines.length > 0, files_changed: lines.length };
}

export function inspectWorktreeSync(worktreeDir, env = process.env) {
  if (!worktreeDir || !fs.existsSync(worktreeDir)) return EMPTY_WT(worktreeDir);
  const head = runGitSync(['rev-parse', '--short', 'HEAD'], worktreeDir, env);
  return head.ok ? buildWorktreeInfo(worktreeDir, head, runGitSync(['rev-parse', '--abbrev-ref', 'HEAD'], worktreeDir, env), runGitSync(['status', '--porcelain'], worktreeDir, env)) : EMPTY_WT(worktreeDir);
}

export async function inspectWorktree(worktreeDir, env = process.env) {
  if (!worktreeDir || !fs.existsSync(worktreeDir)) return EMPTY_WT(worktreeDir);
  const head = await runGitAsync(['rev-parse', '--short', 'HEAD'], worktreeDir, env);
  if (!head.ok) return EMPTY_WT(worktreeDir);
  const [branch, status] = await Promise.all([runGitAsync(['rev-parse', '--abbrev-ref', 'HEAD'], worktreeDir, env), runGitAsync(['status', '--porcelain'], worktreeDir, env)]);
  return buildWorktreeInfo(worktreeDir, head, branch, status);
}

function assertWorktreeSource(repoDir, top, hasHead) {
  if (!top.ok || !top.stdout) throw new Error(`worktree isolation requires a git repository (${repoDir} is not a git repo)`);
  if (!hasHead.ok) throw new Error(`git repository at ${top.stdout} has no commits yet; make an initial commit before using worktrees`);
}

/** Async creation (or reuse) of an isolated git worktree for `agentId` under `worktreeDir`. */
export async function ensureAgentWorktree({ repoDir, worktreeDir, agentId, env = process.env }) {
  if (!repoDir || !fs.existsSync(repoDir)) throw new Error(`worktree source folder does not exist: ${repoDir || '(empty)'}`);
  const top = await runGitAsync(['rev-parse', '--show-toplevel'], repoDir, env);
  assertWorktreeSource(repoDir, top, top.ok && top.stdout ? await runGitAsync(['rev-parse', '--verify', 'HEAD'], top.stdout, env) : { ok: false });
  const existing = await inspectWorktree(worktreeDir, env);
  if (existing.exists) return { created: false, repo: top.stdout, ...existing };
  await fs.promises.mkdir(path.dirname(worktreeDir), { recursive: true });
  let add = await runGitAsync(['worktree', 'add', '-B', wtBranch(agentId), worktreeDir, 'HEAD'], top.stdout, env);
  if (!add.ok) add = await runGitAsync(['worktree', 'add', '--detach', worktreeDir, 'HEAD'], top.stdout, env);
  if (!add.ok) throw new Error(`failed to create git worktree: ${add.stderr || 'unknown git error'}`);
  const common = await runGitAsync(['rev-parse', '--git-common-dir'], top.stdout, env);
  const gitCommonDir = common.ok && common.stdout ? path.resolve(top.stdout, common.stdout) : '';
  const hydrated = await bootstrapWorktree(top.stdout, worktreeDir, env, gitCommonDir).catch(() => ({ copied: [], linked: [], hydrated_ms: 0 }));
  return { created: true, repo: top.stdout, bootstrapped: hydrated, ...(await inspectWorktree(worktreeDir, env)) };
}

/** Legacy synchronous wrapper; prefer async `ensureAgentWorktree`. */
export function ensureAgentWorktreeSync({ repoDir, worktreeDir, agentId, env = process.env }) {
  if (!repoDir || !fs.existsSync(repoDir)) throw new Error(`worktree source folder does not exist: ${repoDir || '(empty)'}`);
  const top = runGitSync(['rev-parse', '--show-toplevel'], repoDir, env);
  assertWorktreeSource(repoDir, top, top.ok && top.stdout ? runGitSync(['rev-parse', '--verify', 'HEAD'], top.stdout, env) : { ok: false });
  const existing = inspectWorktreeSync(worktreeDir, env);
  if (existing.exists) return { created: false, repo: top.stdout, ...existing };
  fs.mkdirSync(path.dirname(worktreeDir), { recursive: true });
  let add = runGitSync(['worktree', 'add', '-B', wtBranch(agentId), worktreeDir, 'HEAD'], top.stdout, env);
  if (!add.ok) add = runGitSync(['worktree', 'add', '--detach', worktreeDir, 'HEAD'], top.stdout, env);
  if (!add.ok) throw new Error(`failed to create git worktree: ${add.stderr || 'unknown git error'}`);
  return { created: true, repo: top.stdout, ...inspectWorktreeSync(worktreeDir, env) };
}

/** Remove an agent's isolated worktree; refuses dirty worktrees unless `force: true`. */
export async function removeAgentWorktree({ repoDir, worktreeDir, force = false, env = process.env }) {
  const info = await inspectWorktree(worktreeDir, env);
  if (!info.exists) return { ok: true, removed: false, dirty: false };
  if (info.dirty && !force) {
    const err = new Error(`worktree has ${info.files_changed} uncommitted change(s); inspect or commit them first, or pass force: true`);
    err.status = 409;
    throw err;
  }
  const top = repoDir && fs.existsSync(repoDir) ? await runGitAsync(['rev-parse', '--show-toplevel'], repoDir, env) : { ok: false, stdout: '' };
  const gitCwd = top.ok && top.stdout ? top.stdout : path.dirname(worktreeDir);
  // Unlink untracked junctions/symlinks first so removal can't delete shared dependency dirs.
  await detachUntrackedWorktreeLinks(worktreeDir, { env });
  const rm = await runGitAsync(['worktree', 'remove', ...(force ? ['--force'] : []), worktreeDir], gitCwd, env);
  if (!rm.ok) {
    if (!force) throw new Error(`failed to remove git worktree: ${rm.stderr || 'unknown git error'}`);
    await fs.promises.rm(worktreeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    await runGitAsync(['worktree', 'prune'], gitCwd, env);
  }
  return { ok: true, removed: true, dirty: info.dirty };
}

function nearestExistingDir(p) {
  for (let cur = path.resolve(String(p || '')), i = 0; i < 40; i++) {
    if (fs.existsSync(cur)) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return '';
    cur = parent;
  }
  return '';
}

export function formatBytesGiB(bytes) {
  const n = Number(bytes || 0);
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GiB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(0)} MiB`;
  return `${n} B`;
}

/** Inspect free disk space on volumes backing `entries` (`[{ label, path }]`) via `fs.promises.statfs`. */
export async function checkDiskHealth(
  entries = [],
  { warnFreeBytes = 10 * 1024 ** 3, criticalFreeBytes = 2 * 1024 ** 3, warnFreePct = 10, criticalFreePct = 3 } = {},
) {
  const seen = new Map();
  const volumes = [];
  const warnings = [];
  let worst = 'ok';

  for (const item of entries || []) {
    const label = String(item?.label || item?.path || 'volume');
    const existing = nearestExistingDir(item?.path);
    if (!existing) continue;
    let st;
    try { st = await fs.promises.statfs(existing); } catch { continue; }
    const key = (IS_WIN && path.parse(existing).root.toUpperCase()) || `${st.bsize}:${st.blocks}`;
    if (seen.has(key)) {
      const rec = seen.get(key);
      if (!rec.labels.includes(label)) rec.labels.push(label);
      continue;
    }
    const bsize = Number(st.bsize || 0);
    const totalBytes = Math.max(0, Number(st.blocks || 0) * bsize);
    const freeBytes = Math.max(0, Number(st.bavail || st.bfree || 0) * bsize);
    const freePct = totalBytes > 0 ? Number(((freeBytes / totalBytes) * 100).toFixed(1)) : 100;
    const status = freeBytes < criticalFreeBytes || freePct < criticalFreePct ? 'critical' : freeBytes < warnFreeBytes || freePct < warnFreePct ? 'warn' : 'ok';
    if (status === 'critical' || (status === 'warn' && worst === 'ok')) worst = status;
    const mount = IS_WIN ? path.parse(existing).root || existing : existing;
    const rec = {
      mount, path: existing, labels: [label], total_bytes: totalBytes, free_bytes: freeBytes,
      free_gib: Number((freeBytes / 1024 ** 3).toFixed(2)), total_gib: Number((totalBytes / 1024 ** 3).toFixed(2)), free_pct: freePct, status,
    };
    seen.set(key, rec);
    volumes.push(rec);
    if (status !== 'ok') {
      warnings.push({
        level: status, mount, labels: rec.labels,
        message: `${mount} (${rec.labels.join(', ')}) is low on disk space: ${formatBytesGiB(freeBytes)} free (${freePct}% of ${formatBytesGiB(totalBytes)})`,
      });
    }
  }
  return { checked_at: new Date().toISOString(), status: worst, volumes, warnings };
}
