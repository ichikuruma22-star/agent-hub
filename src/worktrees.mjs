// Git Worktree Isolation & Merge Manager (zero external dependencies, shell: false, 100% async I/O).
// Unifies Hub-managed worktrees (<repo>/.agent-hub-worktrees/<agent>-<slug> on agent/<agent>/<slug>)
// and runner-managed worktrees (<dataDir>/runners/<agentId>/worktree on ahub/<agentId>), with strict
// slug validation, untracked-aware byte-safe unified diffs, dirty-checked merge/squash/rebase/ff-only
// with automatic conflict abort, async worktree removal, and untouched clean worktree auto-pruning.

import crypto from 'node:crypto';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  MAX_DIFF_BYTES,
  collectUntrackedDiffs,
  combineDiffParts,
  execGit,
  getHeadBranch,
  hasInvalidRefSyntax,
  listUntrackedFiles,
  normPathCompare,
  parseNumstatZ,
  pathExists,
  resolveGitRoot,
  statusError,
  truncateUtf8Bytes,
  verifyGitRef,
} from './git.mjs';
import { loadProjectConfig, sanitizeSafeRelativePath } from './project-config.mjs';

export { MAX_DIFF_BYTES };
export const WORKTREE_DIR_NAME = '.agent-hub-worktrees';
export const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,48}$/i;
export const WORKTREE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,100}$/i;
export const BASE_BRANCH_RE = /^[a-z0-9][a-z0-9._/-]{0,120}$/i;

const IS_WIN = process.platform === 'win32';
const BOOTSTRAP_ENV_FILES = Object.freeze(['.env', '.env.local', '.env.development', '.env.test']);
const BOOTSTRAP_DEP_DIRS = Object.freeze([
  'node_modules', '.venv', 'venv', '.pnpm-store', '.yarn/cache',
  '.next/cache', '.turbo', '.parcel-cache', '.pytest_cache', '.mypy_cache', '.ruff_cache', 'vendor',
]);
const MONOREPO_PARENTS = Object.freeze(['packages', 'apps']);
const MAX_NESTED_DEP_DIRS = 24;
// Below every system's range for outgoing connections, and clear of the usual database ports.
const WORKTREE_PORT_BASE = 20_000;
const WORKTREE_PORT_COUNT = 4000;
const COMPOSE_FILE_RE = /^(?:docker-)?compose(?:[.-].+)?\.ya?ml$/i;

const shortHash = (input, len) => crypto.createHash('sha256').update(input).digest('hex').slice(0, len);
const clipOut = (text) => String(text || '').trim().slice(0, 600);

/** Which agent worktree a path is in, and where that worktree starts. Reads only the string (zero FS access). */
function locateWorktree(cwdPath) {
  if (!cwdPath || typeof cwdPath !== 'string') return { key: 'main', root: '' };
  const posix = cwdPath.trim().replace(/\\/g, '/');
  const segments = posix.split('/').filter(Boolean);
  const validId = (id) => Boolean(id && WORKTREE_ID_RE.test(id) && !id.includes('..'));
  const rootThrough = (i) => posix.match(/^\/*/)[0] + segments.slice(0, i + 1).join('/');
  for (let i = 0; i < segments.length - 1; i++) {
    if (segments[i].toLowerCase() === WORKTREE_DIR_NAME && validId(segments[i + 1])) {
      return { key: `hub:${segments[i + 1].toLowerCase()}`, root: rootThrough(i + 1) };
    }
  }
  for (let i = 0; i < segments.length - 2; i++) {
    if (segments[i].toLowerCase() === 'runners' && segments[i + 2].toLowerCase() === 'worktree' && validId(segments[i + 1])) {
      return { key: `runner:${segments[i + 1].toLowerCase()}`, root: rootThrough(i + 2) };
    }
  }
  return { key: 'main', root: '' };
}

/** Pure string-only worktree key detector (zero FS access). */
export function detectWorktreeKey(cwdPath) {
  return locateWorktree(cwdPath).key;
}

/** A claim names its worktree by key or by path. */
export function normalizeWorktreeKey(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'main';
  return s.includes('/') || s.includes('\\') ? detectWorktreeKey(s) : s.toLowerCase();
}

/**
 * A port for dev servers started in an agent worktree, or null outside one. It is derived from the
 * path, so it stays the same without being stored; two worktrees can still land on the same number.
 */
function worktreePort(cwd) {
  const { root } = locateWorktree(cwd);
  if (!root) return null;
  let real = root;
  try { real = realpathSync.native(root); } catch { /* not created yet */ }
  return WORKTREE_PORT_BASE + (Number.parseInt(shortHash(normPathCompare(real), 8), 16) % WORKTREE_PORT_COUNT);
}

/** Whether Compose would name the project after this folder: it has a Compose file, and no name is set there or in .env. */
function composeUsesFolderName(root) {
  const has = (file, re) => { try { return re.test(readFileSync(path.join(root, file), 'utf8')); } catch { return false; } };
  let files = [];
  try { files = readdirSync(root).filter((file) => COMPOSE_FILE_RE.test(file)); } catch { /* not created yet */ }
  return files.length > 0 && !files.some((file) => has(file, /^name:\s*\S/m)) &&
    !has('.env', /^\s*(?:export\s+)?COMPOSE_PROJECT_NAME\s*=\s*\S/m);
}

/** Extra environment for a process the hub starts in an agent worktree. Empty anywhere else. */
export function worktreeEnv(cwd, baseEnv = process.env) {
  const { key, root } = locateWorktree(cwd);
  if (!root) return {};
  const out = { AGENT_HUB_WORKTREE_PORT: String(worktreePort(root)) };
  // Compose names a project after its folder, and every runner worktree folder is called "worktree",
  // so two agents would otherwise share one set of containers. Compose files in subfolders keep their own names.
  if (key.startsWith('runner:') && !baseEnv.COMPOSE_PROJECT_NAME && composeUsesFolderName(root)) {
    out.COMPOSE_PROJECT_NAME = `agent-hub-${key.slice('runner:'.length).replace(/[^a-z0-9_-]/g, '-')}`;
  }
  return out;
}

// Linear-time iterative wildcard matcher (no regex backtracking/ReDoS).
function matchWildcard(pat, cand, star, matchItem) {
  let pi = 0, ci = 0, starPi = -1, starCi = -1;
  while (ci < cand.length) {
    if (pi < pat.length && pat[pi] === star) { starPi = pi++; starCi = ci; }
    else if (pi < pat.length && matchItem(pat[pi], cand[ci])) { pi++; ci++; }
    else if (starPi !== -1) { pi = starPi + 1; ci = ++starCi; }
    else return false;
  }
  while (pi < pat.length && pat[pi] === star) pi++;
  return pi === pat.length;
}

function matchSimpleGlob(pattern, candidate) {
  const matchSeg = (pSeg, cSeg) => matchWildcard(pSeg, cSeg, '*', (p, c) => p === '?' || p === c);
  return matchWildcard(String(pattern || '').split('/'), String(candidate || '').split('/'), '**', matchSeg);
}

async function normPathForCompare(p) {
  const resolved = path.resolve(String(p || ''));
  try {
    return normPathCompare(await fs.realpath(resolved));
  } catch {
    // When target does not exist yet, resolve nearest existing ancestor so Windows 8.3
    // short paths (ADMINI~1) and macOS /var -> /private/var symlinks match consistently.
    const tail = [];
    for (let cur = resolved, i = 0; i < 40; i += 1) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      tail.unshift(path.basename(cur));
      cur = parent;
      try {
        const baseReal = await fs.realpath(cur);
        return normPathCompare(path.join(baseReal, ...tail));
      } catch { /* keep walking */ }
    }
    return normPathCompare(resolved);
  }
}

async function hasNoSymlinkSegments(baseDir, relPosix) {
  let cur = baseDir;
  for (const seg of String(relPosix || '').split('/').filter(Boolean)) {
    cur = path.join(cur, seg);
    try {
      if ((await fs.lstat(cur)).isSymbolicLink()) return false;
    } catch (err) {
      return err?.code === 'ENOENT';
    }
  }
  return true;
}

async function isStrictChildPath(targetPath, rootPath) {
  const [normTarget, normRoot] = await Promise.all([normPathForCompare(targetPath), normPathForCompare(rootPath)]);
  const rootPrefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normTarget !== normRoot && normTarget.startsWith(rootPrefix);
}

function uniqueSafePaths(rawList, opts) {
  const out = [], seen = new Set();
  for (const raw of rawList) {
    const safe = sanitizeSafeRelativePath(String(raw ?? ''), opts);
    if (safe && !seen.has(safe)) { seen.add(safe); out.push(safe); }
  }
  return out;
}

async function prepareBootstrapEntry(repoRoot, wtPath, safeRel, { wantDir, allowGit }) {
  const src = path.resolve(repoRoot, safeRel);
  const dst = path.resolve(wtPath, safeRel);
  if (!(await isStrictChildPath(src, repoRoot)) || !(await isStrictChildPath(dst, wtPath))) return null;
  if (!(await hasNoSymlinkSegments(repoRoot, safeRel))) return null;
  const srcStat = await fs.lstat(src);
  if (srcStat.isSymbolicLink() || (wantDir ? !srcStat.isDirectory() : !srcStat.isFile())) return null;
  if (!(await allowGit(safeRel))) return null;
  if (await fs.lstat(dst).then(() => true, () => false)) return null;

  const dstDir = path.dirname(dst);
  if (dstDir !== wtPath) {
    const parentRel = safeRel.split('/').slice(0, -1).join('/');
    if (parentRel && !(await hasNoSymlinkSegments(wtPath, parentRel))) return null;
    await fs.mkdir(dstDir, { recursive: true });
  }
  return { src, dst };
}

async function discoverNestedDepDirs(repoRoot) {
  const found = [];
  for (const parent of MONOREPO_PARENTS) {
    const parentAbs = path.join(repoRoot, parent);
    let entries;
    try {
      const st = await fs.lstat(parentAbs);
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
      entries = await fs.readdir(parentAbs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (found.length >= MAX_NESTED_DEP_DIRS) break;
      if (!ent.isDirectory() || ent.isSymbolicLink() || ent.name.startsWith('.')) continue;
      const candRel = `${parent}/${ent.name}/node_modules`;
      const candAbs = path.join(parentAbs, ent.name, 'node_modules');
      try {
        const nmStat = await fs.lstat(candAbs);
        if (!nmStat.isSymbolicLink() && nmStat.isDirectory()) found.push(candRel);
      } catch { /* no node_modules in this workspace package */ }
    }
  }
  return found;
}

async function copyFileFast(src, dst) {
  try {
    // Zero-copy Copy-on-Write clone on APFS / Btrfs / ReFS when supported.
    await fs.copyFile(src, dst, fs.constants.COPYFILE_EXCL | (fs.constants.COPYFILE_FICLONE || 0));
    return 'cow';
  } catch (err) {
    if (err?.code === 'EEXIST') throw err;
    await fs.copyFile(src, dst, fs.constants.COPYFILE_EXCL);
    return 'copy';
  }
}

export async function bootstrapWorktree(repoRoot, wtPath, env = process.env, gitCommonDir = '') {
  const startedAt = Date.now();
  const excludeNeeded = [];
  let projectConfig = null;
  try { projectConfig = loadProjectConfig(repoRoot); } catch { projectConfig = null; }

  const copyEntries = uniqueSafePaths([...BOOTSTRAP_ENV_FILES, ...(projectConfig?.worktree?.copyIgnored || [])], { allowWildcards: true, allowTrailingSlash: false });
  const concreteFiles = [], wildcardPatterns = [], concreteSeen = new Set();
  for (const entry of copyEntries) {
    if (/[*?[\]{}]/.test(entry)) wildcardPatterns.push(entry);
    else if (!concreteSeen.has(entry)) { concreteSeen.add(entry); concreteFiles.push(entry); }
  }

  if (wildcardPatterns.length) {
    try {
      const [ignoredRes, otherUntracked] = await Promise.all([
        execGit(['ls-files', '--others', '--ignored', '--exclude-standard', '-z'], repoRoot, { env }),
        listUntrackedFiles(repoRoot, '', env),
      ]);
      const rawItems = [...(ignoredRes.ok && ignoredRes.stdout ? ignoredRes.stdout.split('\0').filter(Boolean) : []), ...otherUntracked];
      let hits = 0;
      for (const cand of uniqueSafePaths(rawItems, { allowWildcards: false, allowTrailingSlash: false })) {
        if (hits >= 100) break;
        if (!concreteSeen.has(cand) && wildcardPatterns.some((pat) => matchSimpleGlob(pat, cand))) {
          concreteSeen.add(cand);
          concreteFiles.push(cand);
          hits += 1;
        }
      }
    } catch { /* best-effort non-fatal */ }
  }

  // 1. Copy untracked regular local files in parallel (CoW reflink when supported, never follow symlinks, never overwrite tracked/existing)
  const existingFiles = (await Promise.all(
    concreteFiles.map(async (rel) => {
      const safeRel = sanitizeSafeRelativePath(rel, { allowWildcards: false, allowTrailingSlash: false });
      if (!safeRel) return null;
      const src = path.resolve(repoRoot, safeRel);
      const exists = await fs.lstat(src).then((s) => !s.isSymbolicLink() && s.isFile(), () => false);
      return exists ? safeRel : null;
    }),
  )).filter(Boolean);

  const copied = (await Promise.all(
    existingFiles.map(async (safeRel) => {
      try {
        const target = await prepareBootstrapEntry(repoRoot, wtPath, safeRel, {
          wantDir: false,
          allowGit: async (p) => !(await execGit(['ls-files', '--error-unmatch', '--', p], repoRoot, { env })).ok,
        });
        if (!target) return null;
        await copyFileFast(target.src, target.dst);
        return safeRel;
      } catch { return null; /* best-effort non-fatal */ }
    }),
  )).filter(Boolean);

  // 2. Link git-ignored dependency / build-cache / monorepo workspace directories in parallel (NTFS junction on Windows, dir symlink on POSIX)
  const nestedDepDirs = await discoverNestedDepDirs(repoRoot);
  const sharedDirs = uniqueSafePaths(
    [...BOOTSTRAP_DEP_DIRS, ...nestedDepDirs, ...(projectConfig?.worktree?.sharedDirectories || [])],
    { allowWildcards: false, allowTrailingSlash: true },
  );
  const existingDirs = (await Promise.all(
    sharedDirs.map(async (rel) => {
      const src = path.resolve(repoRoot, rel);
      const exists = await fs.lstat(src).then((s) => !s.isSymbolicLink() && s.isDirectory(), () => false);
      return exists ? rel : null;
    }),
  )).filter(Boolean);

  const linkResults = await Promise.all(
    existingDirs.map(async (rel) => {
      try {
        const target = await prepareBootstrapEntry(repoRoot, wtPath, rel, {
          wantDir: true,
          allowGit: async (p) => (await execGit(['check-ignore', '-q', '--', p], repoRoot, { env })).ok,
        });
        if (!target) return null;
        await fs.symlink(target.src, target.dst, IS_WIN ? 'junction' : 'dir');
        // On POSIX, trailing-slash gitignore rules don't match symlinks; add root-anchored exclude when needed.
        const needExclude = Boolean(gitCommonDir && !(await execGit(['check-ignore', '-q', '--', rel], wtPath, { env })).ok);
        return { rel, exclude: needExclude ? `/${rel}` : '' };
      } catch { return null; /* best-effort non-fatal */ }
    }),
  );
  const linked = [];
  for (const r of linkResults) {
    if (!r) continue;
    linked.push(r.rel);
    if (r.exclude) excludeNeeded.push(r.exclude);
  }

  if (gitCommonDir && excludeNeeded.length) await ensureInfoExcludeEntries(gitCommonDir, excludeNeeded);
  return {
    copied,
    linked,
    hydrated_ms: Math.max(0, Date.now() - startedAt),
    strategy: IS_WIN ? 'junction' : 'symlink',
  };
}

export function validateSlug(raw, fieldName = 'slug') {
  const s = String(raw || '').trim();
  if (!SLUG_RE.test(s) || s.includes('..') || /\.lock$/i.test(s)) {
    throw statusError(400, `${fieldName} must match /^[a-z0-9][a-z0-9._-]{0,48}$/i without ".."`);
  }
  return s;
}

export function validateBaseBranch(raw) {
  const s = String(raw || '').trim();
  if (s && (hasInvalidRefSyntax(s) || !BASE_BRANCH_RE.test(s))) throw statusError(400, 'Invalid base_branch name');
  return s;
}

export function validateWorktreeId(raw) {
  const s = String(raw || '').trim();
  if (!WORKTREE_ID_RE.test(s) || s.includes('..')) throw statusError(400, 'Invalid worktree id');
  return s;
}

async function ensureInfoExcludeEntries(gitCommonDir, entries = []) {
  try {
    if (!gitCommonDir || !entries.length) return;
    const infoDir = path.join(gitCommonDir, 'info');
    const excludePath = path.join(infoDir, 'exclude');
    await fs.mkdir(infoDir, { recursive: true });
    const existing = await fs.readFile(excludePath, 'utf8').catch(() => '');
    const lines = new Set(existing.split(/\r?\n/).map((l) => l.trim()));
    const toAdd = [];
    for (const raw of entries) {
      const entry = String(raw || '').trim();
      if (!entry) continue;
      const bare = entry.replace(/^\/+|\/+$/g, '');
      const checks = entry.endsWith('/') ? [entry, bare, `/${bare}`, `/${bare}/`] : [entry, bare];
      if (!checks.some((c) => lines.has(c))) { lines.add(entry); toAdd.push(entry); }
    }
    if (toAdd.length) {
      await fs.appendFile(excludePath, `${existing && !existing.endsWith('\n') ? '\n' : ''}${toAdd.join('\n')}\n`, 'utf8');
    }
  } catch { /* non-fatal if exclude file is read-only */ }
}

export function parseWorktreePorcelain(stdout) {
  const entries = [];
  let cur = null;
  const flush = () => { if (cur?.path) entries.push(cur); cur = null; };
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line) flush();
    else if (line.startsWith('worktree ')) {
      flush();
      cur = { path: line.slice(9).trim(), head: '', branch: '', detached: false, bare: false, prunable: false };
    } else if (cur) {
      if (line.startsWith('HEAD ')) cur.head = line.slice(5).trim();
      else if (line.startsWith('branch ')) cur.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
      else if (line === 'detached') cur.detached = true;
      else if (line === 'bare') cur.bare = true;
      else if (line.startsWith('prunable')) cur.prunable = true;
    }
  }
  flush();
  return entries;
}

function extractAgentAndSlug(branch, dirName, source, runnerAgentId = '') {
  const mAgent = /^agent\/([^/]+)\/(.+)$/.exec(String(branch || ''));
  if (mAgent) return { agent: mAgent[1], slug: mAgent[2] };
  const mAhub = /^ahub\/([^/]+)$/.exec(String(branch || ''));
  if (mAhub) return { agent: mAhub[1], slug: 'runner' };
  if (source === 'runner' && runnerAgentId) return { agent: runnerAgentId, slug: 'runner' };
  if (source === 'hub' && dirName) {
    const idx = dirName.indexOf('-');
    return idx > 0 && idx < dirName.length - 1 ? { agent: dirName.slice(0, idx), slug: dirName.slice(idx + 1) } : { agent: dirName, slug: '' };
  }
  return { agent: '', slug: '' };
}

async function detectRunnerWorktree(wtAbs, entry, normRunnersRoot) {
  if (path.basename(wtAbs).toLowerCase() !== 'worktree') return null;
  const agentDir = path.dirname(wtAbs);
  const runnersDir = path.dirname(agentDir);
  if (path.basename(runnersDir).toLowerCase() !== 'runners') return null;
  const rawAgentId = path.basename(agentDir);
  if (!SLUG_RE.test(rawAgentId) || rawAgentId.includes('..')) return null;
  if (normRunnersRoot && (await normPathForCompare(runnersDir)) === normRunnersRoot) return { agentId: rawAgentId };
  if (/^ahub\//i.test(String(entry.branch || ''))) return { agentId: rawAgentId };
  if (entry.detached) {
    const dataDir = path.dirname(runnersDir);
    if ((await Promise.all(['hub.sqlite', 'hub.db', 'secret.token'].map((f) => pathExists(path.join(dataDir, f))))).some(Boolean)) {
      return { agentId: rawAgentId };
    }
  }
  return null;
}

async function countDirtyEntries(wtPath, env) {
  if (!(await pathExists(wtPath))) return 0;
  const st = await execGit(['status', '--porcelain', '-z'], wtPath, { env });
  if (!st.ok || !st.stdout) return 0;
  const tokens = st.stdout.split('\0');
  let count = 0;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    count += 1;
    // Porcelain v1 -z emits an extra NUL-terminated origPath for renames/copies (R or C in XY)
    if (tok.length >= 2 && (tok[0] === 'R' || tok[0] === 'C' || tok[1] === 'R' || tok[1] === 'C')) i += 1;
  }
  return count;
}

/** What a worktree is compared with. While the checkout is on no branch, "HEAD" would mean another commit inside each worktree. */
const baseRefOf = async (root, baseBranch, env) => (baseBranch === 'HEAD' ? verifyGitRef(root, 'HEAD', env) : baseBranch);

export async function listWorktrees(repoHint, { env = process.env, dataDir = '' } = {}) {
  const ctx = await resolveGitRoot(repoHint, { env });
  if (!ctx.isGit) return { ok: true, is_git: false, repo_root: '', base_branch: '', worktrees: [] };
  const listRes = await execGit(['worktree', 'list', '--porcelain'], ctx.root, { env });
  if (!listRes.ok) return { ok: true, is_git: false, repo_root: ctx.root, base_branch: '', worktrees: [] };

  const parsed = parseWorktreePorcelain(listRes.stdout);
  const [normManagedRoot, normRunnersRoot, headBranch] = await Promise.all([
    normPathForCompare(path.join(ctx.root, WORKTREE_DIR_NAME)),
    dataDir ? normPathForCompare(path.join(path.resolve(String(dataDir)), 'runners')) : Promise.resolve(''),
    getHeadBranch(ctx.root, env),
  ]);
  // Merges go into this checkout. It is not the first one listed when the project folder is itself a linked worktree.
  const baseBranch = headBranch || 'HEAD';
  const baseRef = await baseRefOf(ctx.root, baseBranch, env);

  const usedIds = new Set();
  const worktrees = await Promise.all(
    parsed.map(async (entry, idx) => {
      const wtAbs = path.resolve(entry.path);
      const [normWt, normParent] = await Promise.all([normPathForCompare(wtAbs), normPathForCompare(path.dirname(wtAbs))]);
      const isMain = idx === 0;
      const isHubManaged = !isMain && normParent === normManagedRoot;
      const runnerMatch = !isMain && !isHubManaged ? await detectRunnerWorktree(wtAbs, entry, normRunnersRoot) : null;
      const isRunnerManaged = Boolean(runnerMatch);
      const source = isMain ? 'main' : isHubManaged ? 'hub' : isRunnerManaged ? 'runner' : 'external';
      const dirName = path.basename(wtAbs);

      let id = isMain ? 'main' : isHubManaged ? dirName : isRunnerManaged ? `runner-${runnerMatch.agentId.toLowerCase()}` : `ext-${shortHash(normWt, 10)}`;
      if (usedIds.has(id)) id = `${id}-${shortHash(normWt, 6)}`;
      usedIds.add(id);

      const { agent, slug } = extractAgentAndSlug(entry.branch, dirName, source, runnerMatch?.agentId || '');
      const dirtyCount = await countDirtyEntries(wtAbs, env);
      let ahead = 0, behind = 0;
      if (!isMain && entry.head && baseRef && entry.branch !== baseBranch) {
        const ab = await execGit(['rev-list', '--left-right', '--count', `${baseRef}...${entry.head}`], ctx.root, { env });
        const parts = ab.ok && ab.stdout.trim() ? ab.stdout.trim().split(/\s+/) : [];
        if (parts.length >= 2) { behind = Number(parts[0]) || 0; ahead = Number(parts[1]) || 0; }
      }
      return {
        id, path: wtAbs, branch: entry.branch || (entry.detached ? '(detached)' : ''), head: entry.head ? entry.head.slice(0, 12) : '',
        is_main: isMain, managed: isHubManaged || isRunnerManaged, source, prunable: Boolean(entry.prunable),
        dirty_count: dirtyCount, ahead, behind, agent, slug, base_branch: baseBranch, port: isMain ? null : worktreePort(wtAbs),
      };
    }),
  );
  return { ok: true, is_git: true, repo_root: ctx.root, base_branch: baseBranch, worktrees };
}

async function resolveWorktree(repoHint, rawId, { env = process.env, dataDir = '' } = {}) {
  const id = validateWorktreeId(rawId);
  const listing = await listWorktrees(repoHint, { env, dataDir });
  if (!listing.is_git) throw statusError(400, 'Workspace is not a git repository');
  const wt = listing.worktrees.find((w) => w.id === id);
  if (!wt) throw statusError(404, `Worktree '${id}' not found`);
  return { id, listing, wt };
}

export async function createWorktree(repoHint, { agent, slug, base_branch = '', bootstrap = true } = {}, { env = process.env, dataDir = '' } = {}) {
  const cleanAgent = validateSlug(agent, 'agent').toLowerCase();
  const cleanSlug = validateSlug(slug, 'slug').toLowerCase();
  const cleanBase = validateBaseBranch(base_branch);
  const ctx = await resolveGitRoot(repoHint, { env });
  if (!ctx.isGit) throw statusError(400, 'Workspace is not a git repository');
  if (!(await verifyGitRef(ctx.root, 'HEAD', env))) {
    throw statusError(400, 'Git repository has no commits yet; make an initial commit before creating worktrees');
  }
  if (cleanBase && !(await verifyGitRef(ctx.root, `${cleanBase}^{commit}`, env))) {
    throw statusError(400, `Base branch or ref '${cleanBase}' does not exist`);
  }
  const baseRef = cleanBase || (await getHeadBranch(ctx.root, env)) || 'HEAD';

  const managedRoot = path.resolve(ctx.root, WORKTREE_DIR_NAME);
  const id = `${cleanAgent}-${cleanSlug}`;
  const wtPath = path.resolve(managedRoot, id);
  const [normWtParent, normManagedRoot] = await Promise.all([normPathForCompare(path.dirname(wtPath)), normPathForCompare(managedRoot)]);
  if (normWtParent !== normManagedRoot) throw statusError(400, 'Invalid worktree target path');

  const branchName = `agent/${cleanAgent}/${cleanSlug}`;
  if (await pathExists(wtPath)) throw statusError(409, `Worktree '${id}' already exists`);
  if ((await execGit(['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], ctx.root, { env })).ok) {
    throw statusError(409, `Branch '${branchName}' already exists`);
  }

  await ensureInfoExcludeEntries(ctx.gitCommonDir, [`${WORKTREE_DIR_NAME}/`]);
  await fs.mkdir(managedRoot, { recursive: true });
  const addRes = await execGit(['worktree', 'add', '-b', branchName, wtPath, baseRef], ctx.root, { env });
  if (!addRes.ok) throw statusError(500, `Failed to create worktree: ${(addRes.stderr || addRes.stdout || 'unknown git error').trim()}`);

  const bootstrapped = bootstrap !== false ? await bootstrapWorktree(ctx.root, wtPath, env, ctx.gitCommonDir) : { copied: [], linked: [] };
  const listing = await listWorktrees(ctx.root, { env, dataDir });
  const created = listing.worktrees.find((w) => w.id === id) || {
    id, path: wtPath, branch: branchName, head: '', is_main: false, managed: true, source: 'hub',
    prunable: false, dirty_count: 0, ahead: 0, behind: 0, agent: cleanAgent, slug: cleanSlug, base_branch: baseRef, port: worktreePort(wtPath),
  };
  return { ok: true, worktree: created, base_branch: baseRef, bootstrapped };
}

export async function getWorktreeDiff(repoHint, rawId, { base_branch = '', maxBytes = MAX_DIFF_BYTES } = {}, { env = process.env, dataDir = '' } = {}) {
  const cleanBase = validateBaseBranch(base_branch);
  const { listing, wt } = await resolveWorktree(repoHint, rawId, { env, dataDir });
  const targetBase = cleanBase || listing.base_branch || 'HEAD';
  // The commits of a worktree outlive its folder.
  const missing = !(await pathExists(wt.path));
  const cwd = missing ? listing.repo_root : wt.path;
  const tip = missing ? wt.head : 'HEAD';
  let diffRef = tip;
  if (!wt.is_main && targetBase && targetBase !== wt.branch) {
    const baseRef = cleanBase || (await baseRefOf(listing.repo_root, targetBase, env));
    const mb = await execGit(['merge-base', baseRef, tip], cwd, { env });
    diffRef = mb.ok && mb.stdout.trim() ? mb.stdout.trim() : baseRef;
  }

  const range = missing ? [diffRef, tip] : [diffRef];
  const [numstatRes, diffRes, untrackedFiles] = await Promise.all([
    execGit(['diff', '--numstat', '-z', ...range], cwd, { env }),
    execGit(['-c', 'core.quotepath=false', 'diff', '--no-color', ...range], cwd, { env, maxBuffer: 8 * 1024 * 1024 }),
    missing ? [] : listUntrackedFiles(wt.path, '', env),
  ]);
  let filesChanged = 0, additions = 0, deletions = 0;
  if (numstatRes.ok && numstatRes.stdout) {
    for (const stat of parseNumstatZ(numstatRes.stdout).values()) {
      filesChanged += 1;
      additions += stat.additions;
      deletions += stat.deletions;
    }
  }
  const untracked = await collectUntrackedDiffs(wt.path, untrackedFiles, maxBytes);
  const { text: diff, truncated } = truncateUtf8Bytes(combineDiffParts([diffRes.ok ? diffRes.stdout : '', ...untracked.parts]), maxBytes);
  return {
    ok: true, id: wt.id, branch: wt.branch, base_branch: targetBase, diff, truncated,
    files_changed: filesChanged + untrackedFiles.length, additions: additions + untracked.additions, deletions,
    untracked_count: untrackedFiles.length, worktree: wt,
  };
}

async function assertMainRepoCleanForMerge(repoRoot, env) {
  const [mergeHead, rebaseHead, dirtyCount] = await Promise.all([
    verifyGitRef(repoRoot, 'MERGE_HEAD', env),
    verifyGitRef(repoRoot, 'REBASE_HEAD', env),
    countDirtyEntries(repoRoot, env),
  ]);
  if (mergeHead) throw statusError(409, 'Main repository already has an in-progress merge; resolve or abort it first');
  if (rebaseHead) throw statusError(409, 'Main repository already has an in-progress rebase; resolve or abort it first');
  if (dirtyCount > 0) {
    throw statusError(409, `Main repository working tree has ${dirtyCount} uncommitted change(s); commit, stash, or discard them before merging`);
  }
}

export async function mergeWorktree(
  repoHint,
  rawId,
  { strategy = 'merge', remove_after = false, message = '', expected_head = '', expected_base = '' } = {},
  { env = process.env, dataDir = '' } = {},
) {
  const cleanStrategy = String(strategy || 'merge').trim().toLowerCase();
  if (!['merge', 'ff-only', 'squash', 'rebase'].includes(cleanStrategy)) {
    throw statusError(400, "strategy must be 'merge', 'ff-only', 'squash', or 'rebase'");
  }
  const { id, listing, wt } = await resolveWorktree(repoHint, rawId, { env, dataDir });
  if (wt.is_main) throw statusError(400, 'Cannot merge the main worktree into itself');
  if (!wt.branch || wt.branch === '(detached)') throw statusError(400, `Worktree '${id}' is on a detached HEAD and has no branch to merge`);
  await assertMainRepoCleanForMerge(listing.repo_root, env);
  // The caller can name the commit and the branch it showed the user. Read both again: the listing above can take a while.
  if (expected_base) {
    const base = await getHeadBranch(listing.repo_root, env);
    if ((base || 'HEAD') !== expected_base) {
      throw statusError(409, `The main checkout is ${base ? `now on ${base}` : `no longer on ${expected_base}`}, so nothing was merged.`);
    }
  }
  if (expected_head && !(await verifyGitRef(listing.repo_root, `refs/heads/${wt.branch}`, env)).startsWith(expected_head)) {
    throw statusError(409, `${wt.branch} has changed in the meantime, so nothing was merged.`);
  }
  // Git merges commits, not working files. If main already has every commit, the merge would "succeed" and bring in nothing.
  if (wt.dirty_count > 0 && (await execGit(['merge-base', '--is-ancestor', wt.head, 'HEAD'], listing.repo_root, { env })).ok) {
    throw statusError(409, `Nothing to merge: worktree '${id}' has ${wt.dirty_count} uncommitted change(s) and no new commits. Commit them in the worktree first.`);
  }

  const conflict = (res, fallback) => {
    // Git lists conflicts on stdout and leaves stderr empty. Any other reason is on stderr.
    const found = [...String(res.stdout || '').matchAll(/^CONFLICT \([^)]*\): (.+?)\.?\s*$/gm)].map((m) => m[1]
      .replace(/^Merge conflict in /, '')
      // The merge is undone, so nothing of it stays "in tree". A rebase names the commit instead of the branch.
      .replace(/(?:\.\s+Version .+ left in tree|; moving it to .+ instead)$/, '')
      .replace(/ (in|from) [0-9a-f]{7,40} \(.*?\)(?=,? (?:and|but) |$)/, (_, word) => ` ${word} ${wt.branch}`)
      .replace(/ (deleted in|renamed to) /, ' was $1 '));
    return {
      ok: false, status: 409, conflict: true, id: wt.id, branch: wt.branch,
      base_branch: listing.base_branch, strategy: cleanStrategy,
      error: clipOut(found.length ? `Merge conflict, so nothing was merged: ${found.join('; ')}.` : res.stderr || res.stdout || fallback),
    };
  };

  let output = '';
  if (cleanStrategy === 'merge' || cleanStrategy === 'ff-only') {
    const mergeRes = await execGit(['merge', cleanStrategy === 'ff-only' ? '--ff-only' : '--no-edit', '--', wt.branch], listing.repo_root, { env });
    if (!mergeRes.ok) {
      if ((await verifyGitRef(listing.repo_root, 'MERGE_HEAD', env)) || /CONFLICT|Automatic merge failed|unmerged/i.test(`${mergeRes.stdout}\n${mergeRes.stderr}`)) {
        await execGit(['merge', '--abort'], listing.repo_root, { env });
      }
      return conflict(mergeRes, 'Merge conflict detected');
    }
    output = clipOut(mergeRes.stdout);
  } else if (cleanStrategy === 'squash') {
    const squashRes = await execGit(['merge', '--squash', '--', wt.branch], listing.repo_root, { env });
    if (!squashRes.ok) {
      await execGit(['reset', '--hard', 'HEAD'], listing.repo_root, { env });
      const gitDirRes = await execGit(['rev-parse', '--git-dir'], listing.repo_root, { env });
      const rawGd = gitDirRes.ok ? gitDirRes.stdout.trim() : '';
      if (rawGd) await fs.rm(path.join(path.isAbsolute(rawGd) ? rawGd : path.resolve(listing.repo_root, rawGd), 'SQUASH_MSG'), { force: true }).catch(() => {});
      await execGit(['clean', '-fd'], listing.repo_root, { env });
      return conflict(squashRes, 'Squash merge conflict detected');
    }
    if (!(await execGit(['diff', '--cached', '--quiet'], listing.repo_root, { env })).ok) {
      const commitMsg = String(message || '').trim() || `Squash merge '${wt.branch}' into ${listing.base_branch || 'HEAD'}`;
      const commitRes = await execGit(['commit', '-m', commitMsg], listing.repo_root, { env });
      if (!commitRes.ok) {
        await execGit(['reset', '--hard', 'HEAD'], listing.repo_root, { env });
        throw statusError(500, `Squash commit failed: ${(commitRes.stderr || commitRes.stdout || 'unknown error').trim()}`);
      }
      output = clipOut(`${squashRes.stdout}\n${commitRes.stdout}`);
    } else {
      output = clipOut(squashRes.stdout || 'Already up to date.');
    }
  } else {
    if (wt.dirty_count > 0) throw statusError(409, `Worktree '${id}' has ${wt.dirty_count} uncommitted change(s); commit them before rebase merge`);
    const rebaseRes = await execGit(['rebase', '--', await baseRefOf(listing.repo_root, listing.base_branch, env)], wt.path, { env });
    if (!rebaseRes.ok) {
      await execGit(['rebase', '--abort'], wt.path, { env });
      return conflict(rebaseRes, 'Rebase conflict detected');
    }
    const ffRes = await execGit(['merge', '--ff-only', '--', wt.branch], listing.repo_root, { env });
    if (!ffRes.ok) return conflict(ffRes, 'Fast-forward after rebase failed');
    output = clipOut(`${rebaseRes.stdout}\n${ffRes.stdout}`);
  }

  let removed = false;
  if (remove_after === true && wt.managed) {
    try {
      removed = Boolean((await removeWorktree(listing.repo_root, wt.id, { force: false, forceBranchDelete: cleanStrategy === 'squash' }, { env, dataDir })).removed);
    } catch { removed = false; }
  }
  return { ok: true, id: wt.id, branch: wt.branch, base_branch: listing.base_branch, strategy: cleanStrategy, merged: true, removed, commits: wt.ahead, uncommitted: wt.dirty_count, output };
}

export async function removeWorktree(repoHint, rawId, { force = false, forceBranchDelete = false } = {}, { env = process.env, dataDir = '' } = {}) {
  const { id, listing, wt } = await resolveWorktree(repoHint, rawId, { env, dataDir });
  if (wt.is_main) throw statusError(400, 'Cannot delete the main worktree');
  if (!wt.managed) throw statusError(403, `Only Agent Hub managed worktrees (${WORKTREE_DIR_NAME}/ or runner worktrees) can be removed`);
  if (wt.dirty_count > 0 && !force) throw statusError(409, `Worktree '${id}' has ${wt.dirty_count} uncommitted change(s); commit them or pass force=true`);

  // Detach bootstrap links (NTFS junctions / dir symlinks to the main checkout's node_modules,
  // .venv, sharedDirectories) first: on Windows `git worktree remove` recurses through junctions
  // and deletes the shared source directories' contents.
  await detachUntrackedWorktreeLinks(wt.path, { env });
  const rmRes = await execGit(['worktree', 'remove', ...(force ? ['--force'] : []), wt.path], listing.repo_root, { env });
  if (!rmRes.ok) {
    if (!force) throw statusError(409, `Failed to remove worktree: ${(rmRes.stderr || rmRes.stdout || 'git error').trim()}`);
    await fs.rm(wt.path, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    await execGit(['worktree', 'prune'], listing.repo_root, { env });
  }

  const branchDeleted =
    Boolean(wt.branch && wt.branch !== '(detached)') &&
    (await execGit(['branch', force || forceBranchDelete ? '-D' : '-d', '--', wt.branch], listing.repo_root, { env })).ok;
  await execGit(['worktree', 'prune'], listing.repo_root, { env });
  return { ok: true, id: wt.id, branch: wt.branch, source: wt.source, removed: true, branch_deleted: branchDeleted };
}

/**
 * Unlink every symlink / junction inside a worktree without following it, so later recursive
 * deletion can never reach the link targets. Skips `.git` and paths in `skip`; best-effort.
 */
export async function detachWorktreeLinks(wtPath, { skip = new Set() } = {}) {
  const detached = [];
  const walk = async (dir) => {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name === '.git') continue;
      const full = path.join(dir, ent.name);
      let st;
      try {
        st = await fs.lstat(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        const rel = path.relative(wtPath, full);
        if (skip.has(rel)) continue;
        try {
          await fs.unlink(full);
          detached.push(rel);
        } catch {
          try {
            await fs.rmdir(full); // Windows directory symlink fallback
            detached.push(rel);
          } catch {
            /* best-effort */
          }
        }
      } else if (st.isDirectory()) {
        await walk(full);
      }
    }
  };
  await walk(wtPath);
  return detached;
}

/**
 * Detach every symlink/junction in a worktree except git-tracked symlinks (mode 120000).
 * If the tracked lookup fails, all links are detached: removal may then refuse as dirty (409),
 * which is safe, whereas following a junction deletes the shared target's contents.
 */
export async function detachUntrackedWorktreeLinks(wtPath, { env = process.env } = {}) {
  const tracked = await execGit(['ls-files', '-s', '-z'], wtPath, { env, maxBuffer: 64 * 1024 * 1024 });
  const skip = new Set(
    (tracked.ok ? String(tracked.stdout).split('\0') : [])
      .filter((line) => line.startsWith('120000 '))
      .map((line) => path.normalize(line.slice(line.indexOf('\t') + 1))),
  );
  return detachWorktreeLinks(wtPath, { skip });
}

async function hasUnpushedCommits(wt, env) {
  if (!wt.branch || wt.branch === '(detached)') return false;
  const up = await execGit(['rev-list', '--count', '@{u}..HEAD'], wt.path, { env });
  return up.ok && Number(up.stdout.trim()) > 0;
}

/** Automatically prune untouched clean managed worktrees while preserving dirty or ahead/unpushed branches. */
export async function pruneCleanWorktrees(repoRoot, { env = process.env, dataDir = '', maxAgeMs = 0 } = {}) {
  const listing = await listWorktrees(repoRoot, { env, dataDir });
  if (!listing.is_git) return { ok: true, is_git: false, repo_root: '', pruned: [], kept: [] };

  const pruned = [], kept = [], now = Date.now();
  const keep = (wt, reason) => kept.push({ id: wt.id, branch: wt.branch, reason });
  for (const wt of listing.worktrees) {
    if (wt.is_main || !wt.managed) continue;
    if (wt.dirty_count > 0) { keep(wt, 'dirty'); continue; }
    if (wt.ahead > 0) { keep(wt, 'commits_ahead'); continue; }
    if (!wt.prunable && (await pathExists(wt.path)) && (await hasUnpushedCommits(wt, env))) { keep(wt, 'unpushed'); continue; }
    if (maxAgeMs > 0 && !wt.prunable) {
      const st = await fs.stat(wt.path).catch(() => null);
      if (st && now - st.mtimeMs < maxAgeMs) { keep(wt, 'recent'); continue; }
    }
    try {
      const res = await removeWorktree(listing.repo_root, wt.id, { force: wt.prunable }, { env, dataDir });
      pruned.push({ id: wt.id, branch: wt.branch, source: wt.source, branch_deleted: res.branch_deleted });
    } catch (err) {
      keep(wt, err?.message || 'remove_failed');
    }
  }
  await execGit(['worktree', 'prune'], listing.repo_root, { env });
  return { ok: true, is_git: true, repo_root: listing.repo_root, pruned, kept };
}
