// Project Configuration (agent-hub.json / t3.json / .worktreeinclude) & Multi-Repo Workspace Discovery.
// Zero external dependencies (Node >= 22.13 built-ins only). All file/path inputs are strictly
// validated against traversal, drive letters, absolute paths, null bytes, and symlink escapes.

import fs from 'node:fs';
import path from 'node:path';

const MAX_CONFIG_FILE_BYTES = 256 * 1024;
const MAX_INCLUDE_FILE_BYTES = 64 * 1024;
const MAX_SCRIPTS = 32;
const MAX_DEFAULT_AGENTS = 12;
const MAX_COPY_IGNORED = 64;
const MAX_SHARED_DIRS = 32;
const MAX_IGNORE_REPOS = 64;
const MAX_RULES_CHARS = 8000;
const AGENT_HANDLE_RE = /^[a-z][a-z0-9_-]{0,31}$/i;
const SKIP_DISCOVERY_DIRS = new Set(['.git', 'node_modules', '.agent-hub-worktrees', '.venv', 'venv', 'target', 'dist', 'build']);
const WORKTREE_GITDIR_RE = /(?:^|\/)\.git\/worktrees(?:\/|$)/i;

function statusError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function isPathInsideRoot(targetPath, rootPath) {
  const isWin = process.platform === 'win32';
  const normTarget = isWin ? targetPath.toLowerCase() : targetPath;
  const trimmedRoot = (isWin ? rootPath.toLowerCase() : rootPath).replace(/[\\/]+$/, '');
  return normTarget === trimmedRoot || normTarget.startsWith(`${trimmedRoot}${path.sep}`);
}

function resolveRealDir(rootDir) {
  if (!rootDir || typeof rootDir !== 'string' || !rootDir.trim()) return null;
  try {
    const resolved = path.resolve(rootDir.trim());
    return fs.statSync(resolved).isDirectory() ? fs.realpathSync(resolved) : null;
  } catch {
    return null;
  }
}

/**
 * Validate a relative path entry for copyIgnored / sharedDirectories / .worktreeinclude / ignoreRepositories.
 * Strictly rejects absolute paths, leading slashes, Windows drive letters, null bytes, newlines,
 * `..` segments/substrings, `.` segments, and `.git` segments.
 */
export function sanitizeSafeRelativePath(raw, { allowWildcards = false, allowTrailingSlash = false } = {}) {
  if (typeof raw !== 'string' || raw.includes('\0') || /[\r\n]/.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 240) return null;
  if (/^[A-Za-z]:/.test(trimmed) || /^[\\/~]/.test(trimmed)) return null;

  let norm = trimmed.replace(/\\/g, '/');
  if (norm.includes('..')) return null;
  if (allowTrailingSlash) norm = norm.replace(/\/+$/, '');
  else if (norm.endsWith('/')) return null;
  if (!norm || (!allowWildcards && /[*?[\]{}]/.test(norm))) return null;

  const segments = norm.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.toLowerCase() === '.git' || /[\x00-\x1f\x7f]/.test(seg)) return null;
  }
  return segments.join('/');
}

function normalizeWorktreeMode(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'local') return 'local';
  if (s === 'worktree' || s === 'new-worktree' || s === 'isolated') return 'worktree';
  return 'auto';
}

function sanitizePreviewUrl(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s || s.length > 500 || /[\0\r\n]/.test(s)) return '';
  try {
    const parsed = new URL(s);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : '';
  } catch {
    return '';
  }
}

const makeScriptEntry = (name, command, opts = {}) => ({
  name,
  command,
  runOnWorktreeCreate: Boolean(opts.runOnWorktreeCreate ?? opts.run_on_worktree_create),
  previewUrl: sanitizePreviewUrl(opts.previewUrl ?? opts.preview_url ?? ''),
  autoOpenPreview: Boolean(opts.autoOpenPreview ?? opts.auto_open_preview),
});

function normalizeScripts(rawScripts) {
  const items = Array.isArray(rawScripts)
    ? rawScripts
    : rawScripts && typeof rawScripts === 'object'
      ? Object.entries(rawScripts).map(([k, v]) =>
          typeof v === 'string'
            ? { name: k, command: v }
            : v && typeof v === 'object' && !Array.isArray(v)
              ? { ...v, name: k }
              : null,
        )
      : [];
  const list = [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const name = String(item.name ?? '').trim().slice(0, 80);
    const command = String(item.command ?? '').trim().slice(0, 1000);
    if (!name || !command || name.includes('\0') || command.includes('\0') || /[\r\n]/.test(command)) continue;
    list.push(makeScriptEntry(name, command, item));
    if (list.length >= MAX_SCRIPTS) break;
  }
  return list;
}

function readBoundedFileInsideRoot(rootReal, fileName, maxBytes) {
  const candidate = path.join(rootReal, fileName);
  try {
    const lst = fs.lstatSync(candidate);
    if (!lst.isFile() || lst.isSymbolicLink() || lst.size > maxBytes) return null;
    const real = fs.realpathSync(candidate);
    return isPathInsideRoot(real, rootReal) ? fs.readFileSync(real, 'utf8') : null;
  } catch {
    return null;
  }
}

function readJsonObjInsideRoot(rootReal, fileName) {
  const raw = readBoundedFileInsideRoot(rootReal, fileName, MAX_CONFIG_FILE_BYTES);
  if (raw === null) return { exists: false, obj: null };
  try {
    const parsed = JSON.parse(raw);
    return { exists: true, obj: parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null };
  } catch {
    return { exists: true, obj: null };
  }
}

function addSafePaths(target, seen, items, max, opts) {
  for (const raw of items || []) {
    if (target.length >= max) break;
    const safe = sanitizeSafeRelativePath(raw, opts);
    if (safe && !seen.has(safe)) {
      seen.add(safe);
      target.push(safe);
    }
  }
}

const firstArray = (...candidates) => candidates.find(Array.isArray) || [];

function parseWorktreeInclude(text) {
  const entries = [];
  const seen = new Set();
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const line = trimmed.replace(/\s+#.*$/, '').trim();
    if (line) addSafePaths(entries, seen, [line], MAX_COPY_IGNORED, { allowWildcards: true, allowTrailingSlash: false });
  }
  return entries;
}

function defaultProjectConfig() {
  return {
    found: false,
    source: null,
    defaultWorktreeMode: 'auto',
    ignoreRepositories: [],
    worktree: { copyIgnored: [], sharedDirectories: [] },
    scripts: [],
    defaultAgents: [],
    rules: '',
  };
}

/**
 * Load and normalize repository project configuration from `rootDir`:
 * 1. Primary: `agent-hub.json`
 * 2. Fallback: `t3.json`
 * 3. Merge `.worktreeinclude` line-by-line relative patterns into `worktree.copyIgnored`.
 */
export function loadProjectConfig(rootDir) {
  const out = defaultProjectConfig();
  const rootReal = resolveRealDir(rootDir);
  if (!rootReal) return out;

  let parsedObj = null;
  let primarySource = null;
  const hubRes = readJsonObjInsideRoot(rootReal, 'agent-hub.json');
  if (hubRes.obj) {
    parsedObj = hubRes.obj;
    primarySource = 'agent-hub.json';
  } else if (!hubRes.exists) {
    const t3Res = readJsonObjInsideRoot(rootReal, 't3.json');
    if (t3Res.obj) {
      parsedObj = t3Res.obj;
      primarySource = 't3.json';
    }
  }

  const copyIgnored = [];
  const copySeen = new Set();
  const sharedDirectories = [];
  const sharedSeen = new Set();
  const ignoreRepositories = [];
  const ignoreSeen = new Set();

  if (parsedObj) {
    out.found = true;
    out.source = primarySource;
    out.defaultWorktreeMode = normalizeWorktreeMode(
      parsedObj.defaultWorktreeMode ?? parsedObj.defaultThreadEnvMode ?? parsedObj.default_worktree_mode,
    );
    const wtObj =
      parsedObj.worktree && typeof parsedObj.worktree === 'object' && !Array.isArray(parsedObj.worktree)
        ? parsedObj.worktree
        : {};
    addSafePaths(ignoreRepositories, ignoreSeen, firstArray(parsedObj.ignoreRepositories, parsedObj.ignore_repositories), MAX_IGNORE_REPOS, { allowWildcards: false, allowTrailingSlash: true });
    addSafePaths(copyIgnored, copySeen, firstArray(wtObj.copyIgnored, wtObj.copy_ignored, parsedObj.copyIgnored), MAX_COPY_IGNORED, { allowWildcards: true, allowTrailingSlash: false });
    addSafePaths(sharedDirectories, sharedSeen, firstArray(wtObj.sharedDirectories, wtObj.shared_directories, parsedObj.sharedDirectories), MAX_SHARED_DIRS, { allowWildcards: false, allowTrailingSlash: true });
    out.scripts = normalizeScripts(parsedObj.scripts);

    const seenAgents = new Set();
    for (const item of firstArray(parsedObj.defaultAgents, parsedObj.default_agents)) {
      const handle = String(item ?? '').trim().toLowerCase().replace(/^@/, '');
      if (!handle || !AGENT_HANDLE_RE.test(handle) || seenAgents.has(handle)) continue;
      seenAgents.add(handle);
      out.defaultAgents.push(handle);
      if (out.defaultAgents.length >= MAX_DEFAULT_AGENTS) break;
    }
    if (typeof parsedObj.rules === 'string') {
      out.rules = parsedObj.rules.replace(/\r\n/g, '\n').trim().slice(0, MAX_RULES_CHARS);
    }
  }

  const wtIncludeRaw = readBoundedFileInsideRoot(rootReal, '.worktreeinclude', MAX_INCLUDE_FILE_BYTES);
  if (wtIncludeRaw !== null) {
    addSafePaths(copyIgnored, copySeen, parseWorktreeInclude(wtIncludeRaw), MAX_COPY_IGNORED, { allowWildcards: true, allowTrailingSlash: false });
    if (!out.found) {
      out.found = true;
      out.source = '.worktreeinclude';
    }
  }

  out.ignoreRepositories = ignoreRepositories;
  out.worktree = { copyIgnored, sharedDirectories };
  return out;
}

function detectStarterScripts(rootReal) {
  const scripts = [];
  const pkg = readJsonObjInsideRoot(rootReal, 'package.json').obj;
  if (pkg) {
    const pkgScripts = pkg.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts) ? pkg.scripts : {};
    const pm = fs.existsSync(path.join(rootReal, 'pnpm-lock.yaml'))
      ? 'pnpm'
      : fs.existsSync(path.join(rootReal, 'yarn.lock'))
        ? 'yarn'
        : fs.existsSync(path.join(rootReal, 'bun.lockb')) || fs.existsSync(path.join(rootReal, 'bun.lock'))
          ? 'bun'
          : 'npm';
    const formatCmd = (name) => (pm === 'npm' && name !== 'test' && name !== 'start' ? `npm run ${name}` : `${pm} ${name}`);
    for (const key of ['dev', 'start', 'test', 'lint', 'typecheck', 'build']) {
      if (typeof pkgScripts[key] === 'string' && pkgScripts[key].trim()) {
        scripts.push(makeScriptEntry(key, formatCmd(key)));
      }
    }
    return { scripts, hasNodeProject: true };
  }
  if (fs.existsSync(path.join(rootReal, 'Cargo.toml'))) scripts.push(makeScriptEntry('test', 'cargo test'));
  else if (fs.existsSync(path.join(rootReal, 'pyproject.toml'))) scripts.push(makeScriptEntry('test', 'pytest'));
  return { scripts, hasNodeProject: false };
}

/**
 * Generate a clean starter `agent-hub.json` in `rootDir` (auto-detecting `package.json` scripts).
 * Refuses to overwrite an existing file unless `overwrite: true` (throws 409).
 */
export function initProjectConfig(rootDir, { dryRun = false, overwrite = false } = {}) {
  if (!rootDir || typeof rootDir !== 'string' || !rootDir.trim()) throw statusError(400, 'rootDir is required');
  const rootReal = resolveRealDir(rootDir);
  if (!rootReal) throw statusError(400, 'Project root directory does not exist');

  const targetPath = path.join(rootReal, 'agent-hub.json');
  const { scripts, hasNodeProject } = detectStarterScripts(rootReal);
  const config = {
    defaultWorktreeMode: 'auto',
    ignoreRepositories: [],
    worktree: {
      copyIgnored: ['.env', '.env.local'],
      sharedDirectories: hasNodeProject || fs.existsSync(path.join(rootReal, 'node_modules')) ? ['node_modules'] : [],
    },
    scripts,
    defaultAgents: [],
    rules: '',
  };

  const jsonText = `${JSON.stringify(config, null, 2)}\n`;
  if (dryRun) {
    try {
      if (fs.lstatSync(targetPath).isSymbolicLink()) throw statusError(400, 'Refusing to overwrite symlinked agent-hub.json');
      if (!overwrite) throw statusError(409, 'agent-hub.json already exists; pass overwrite: true to replace it');
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    return { ok: true, dryRun: true, written: false, path: targetPath, config, preview: jsonText };
  }

  const openFlags =
    (overwrite
      ? fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC
      : fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL) | (fs.constants.O_NOFOLLOW || 0);
  let fd;
  try {
    fd = fs.openSync(targetPath, openFlags, 0o600);
  } catch (err) {
    if (err?.code === 'EEXIST') throw statusError(409, 'agent-hub.json already exists; pass overwrite: true to replace it');
    if (err?.code === 'ELOOP') throw statusError(400, 'Refusing to overwrite symlinked agent-hub.json');
    throw err;
  }
  try {
    fs.writeFileSync(fd, jsonText, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
  return { ok: true, dryRun: false, written: true, path: targetPath, config };
}

function classifyGitEntry(dirPath) {
  const dotGit = path.join(dirPath, '.git');
  let fd;
  try {
    fd = fs.openSync(dotGit, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  } catch (err) {
    if (err?.code === 'EISDIR' || err?.code === 'EPERM') {
      try {
        fs.readlinkSync(dotGit);
        return 'none';
      } catch {
        /* not a symlink */
      }
      try {
        fs.readdirSync(dotGit);
        return 'repo';
      } catch {
        return 'none';
      }
    }
    return 'none';
  }
  try {
    const st = fs.fstatSync(fd);
    if (st.isDirectory()) return 'repo';
    if (!st.isFile()) return 'none';
    const buf = Buffer.alloc(1024);
    const match = /^gitdir:\s*(.+)$/im.exec(buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)).toString('utf8'));
    const gitdirRaw = match?.[1].trim().replace(/\\/g, '/');
    if (!gitdirRaw) return 'none';
    const resolvedGitDir = (path.isAbsolute(gitdirRaw) ? path.normalize(gitdirRaw) : path.resolve(dirPath, gitdirRaw)).replace(/\\/g, '/');
    return WORKTREE_GITDIR_RE.test(gitdirRaw) || WORKTREE_GITDIR_RE.test(resolvedGitDir) ? 'worktree' : 'repo';
  } catch {
    return 'none';
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      /* ignore */
    }
  }
}

function makeRepoId(relPath, usedIds) {
  const base =
    relPath === '.'
      ? 'root'
      : relPath.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'repo';
  let candidate = base;
  for (let suffix = 2; usedIds.has(candidate); suffix++) candidate = `${base}-${suffix}`;
  usedIds.add(candidate);
  return candidate;
}

/**
 * Discover Git repositories inside `rootDir` (root + depth-1 + depth-2 inside non-repo folders).
 * Skips symlinks, secondary git worktrees, common build/vendor dirs, and `ignoreRepositories`.
 */
export function discoverWorkspaceRepos(rootDir, { ignoreRepositories = [], maxRepos = 32 } = {}) {
  const cap = Math.max(1, Math.min(Number(maxRepos) || 32, 128));
  if (!rootDir || typeof rootDir !== 'string' || !rootDir.trim()) {
    return { rootDir: '', multiRepo: false, count: 0, repos: [] };
  }
  const rootReal = resolveRealDir(rootDir);
  if (!rootReal) return { rootDir: path.resolve(rootDir.trim()), multiRepo: false, count: 0, repos: [] };

  const ignoreSet = new Set();
  for (const raw of Array.isArray(ignoreRepositories) ? ignoreRepositories : []) {
    const safe = sanitizeSafeRelativePath(String(raw ?? ''), { allowWildcards: false, allowTrailingSlash: true });
    if (safe) {
      ignoreSet.add(safe);
      ignoreSet.add(safe.toLowerCase());
    }
  }
  const isIgnored = (rel) => ignoreSet.has(rel) || ignoreSet.has(rel.toLowerCase());
  const repos = [];
  const usedIds = new Set();

  if (classifyGitEntry(rootReal) === 'repo') {
    repos.push({ id: makeRepoId('.', usedIds), name: path.basename(rootReal) || 'root', relPath: '.', path: rootReal, isRoot: true });
  }

  const scanDir = (baseDir, relPrefix, depth) => {
    let entries = [];
    try {
      entries = fs.readdirSync(baseDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (repos.length >= cap) break;
      if (!ent.isDirectory() || ent.isSymbolicLink() || SKIP_DISCOVERY_DIRS.has(ent.name) || ent.name.startsWith('.')) continue;
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (isIgnored(rel)) continue;
      const abs = path.join(baseDir, ent.name);
      const kind = classifyGitEntry(abs);
      if (kind === 'repo') {
        repos.push({ id: makeRepoId(rel, usedIds), name: ent.name, relPath: rel, path: abs, isRoot: false });
      } else if (kind === 'none' && depth < 2) {
        scanDir(abs, rel, depth + 1);
      }
    }
  };
  scanDir(rootReal, '', 1);
  return { rootDir: rootReal, multiRepo: repos.length > 1, count: repos.length, repos };
}

/**
 * Look up a repository strictly inside `discoverWorkspaceRepos(rootDir, opts).repos`
 * by exact `relPath` or `id`. Never accepts arbitrary paths outside the discovered allowlist.
 */
export function resolveWorkspaceRepo(rootDir, repoRelPath, opts = {}) {
  if (typeof repoRelPath !== 'string' || repoRelPath.includes('\0') || /[\r\n]/.test(repoRelPath)) return null;
  const raw = repoRelPath.trim();
  if (!raw || raw.length > 240 || /^[A-Za-z]:/.test(raw) || /^[\\/]/.test(raw) || raw.includes('..')) return null;

  let needle = raw.replace(/\\/g, '/').replace(/\/+$/, '');
  if (needle === '' || needle === './') needle = '.';
  else if (needle.startsWith('./')) needle = needle.slice(2);
  if (!needle) return null;
  if (needle !== '.') {
    needle = sanitizeSafeRelativePath(needle, { allowWildcards: false, allowTrailingSlash: false });
    if (!needle) return null;
  }

  const discovered = discoverWorkspaceRepos(rootDir, opts);
  const exact = discovered.repos.find((r) => r.relPath === needle || r.id === needle);
  if (!exact || (discovered.rootDir && !isPathInsideRoot(exact.path, discovered.rootDir))) return null;
  return exact;
}

export function resolveWorkspaceRepoPath(rootDir, repoRelPath, opts = {}) {
  return resolveWorkspaceRepo(rootDir, repoRelPath, opts)?.path || null;
}
