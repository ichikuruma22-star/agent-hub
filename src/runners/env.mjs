// Child-process environment and command resolution for managed agents.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Kill a child and its process tree (`taskkill /T /F` on Windows; process-group SIGTERM→SIGKILL on Unix). */
export function killTree(child, { graceMs = 1500 } = {}) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {
        try { child.kill(); } catch { /* ignore */ }
      });
      return;
    } catch { /* fall through */ }
  }
  const signalUnix = (sig) => {
    if (child.pid) { try { process.kill(-child.pid, sig); return; } catch { /* fall back */ } }
    try { child.kill(sig); } catch { /* ignore */ }
  };
  signalUnix('SIGTERM');
  if (process.platform !== 'win32' && graceMs > 0) {
    const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) signalUnix('SIGKILL'); }, graceMs);
    timer.unref?.();
    const clear = () => clearTimeout(timer);
    child.once('exit', clear);
    child.once('close', clear);
  }
}

const HOST_SESSION_VAR_RE = /^(CLAUDECODE|CLAUDE_CODE_[A-Z0-9_]+|CLAUDE_AGENT_SDK_[A-Z0-9_]+|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_PREVIEW_[A-Z0-9_]+)$/;
const KEEP_PROVIDER_VAR_RE = /^CLAUDE_CODE_(USE_BEDROCK|USE_VERTEX|USE_FOUNDRY|SKIP_BEDROCK_AUTH|SKIP_VERTEX_AUTH|MAX_OUTPUT_TOKENS|API_KEY_HELPER_TTL_MS|GIT_BASH_PATH)$/;

export function isNestedInAgentHost(env = process.env) {
  return Boolean(env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT || env.CLAUDE_AGENT_SDK_VERSION);
}

function readEnvInsensitive(env, key) {
  if (!env || typeof env !== 'object') return '';
  if (env[key]) return String(env[key]);
  const lower = key.toLowerCase();
  const hit = Object.entries(env).find(([k, v]) => k.toLowerCase() === lower && v);
  return hit ? String(hit[1]) : '';
}

const cleanDir = (raw) => String(raw || '').trim().replace(/^"|"$/g, '');
const dirKey = (d, platform) => (platform === 'win32' ? d.toLowerCase() : d);

function dedupDirs(list, platform, filterFn = null) {
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const clean = cleanDir(raw);
    if (!clean) continue;
    const key = dirKey(clean, platform);
    if (seen.has(key) || (filterFn && !filterFn(clean))) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function splitPathEntries(env, platform) {
  return readEnvInsensitive(env, 'PATH').split(platform === 'win32' ? ';' : ':').map(cleanDir).filter(Boolean);
}

/** Build the environment for a managed agent process, stripping leaked host-session vars when nested. */
export function buildChildEnv(extra = {}, baseEnv = process.env, { platform = process.platform } = {}) {
  const nested = isNestedInAgentHost(baseEnv);
  const ci = platform === 'win32';
  const out = {};
  const keyByLower = new Map();
  const removeKey = (name) => {
    if (ci) {
      const existing = keyByLower.get(name.toLowerCase());
      if (existing !== undefined) { delete out[existing]; keyByLower.delete(name.toLowerCase()); }
    }
    delete out[name];
  };
  const setKey = (name, val) => {
    if (ci) removeKey(name);
    out[name] = val;
    if (ci) keyByLower.set(name.toLowerCase(), name);
  };
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue;
    if (nested && HOST_SESSION_VAR_RE.test(k) && !KEEP_PROVIDER_VAR_RE.test(k)) continue;
    if (nested && (ci ? k.toLowerCase() === 'anthropic_base_url' : k === 'ANTHROPIC_BASE_URL')) continue;
    setKey(k, v);
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v == null) removeKey(k);
    else setKey(k, String(v));
  }
  if (baseEnv === process.env && !Object.keys(extra).some((k) => k.toLowerCase() === 'path')) {
    const augmented = augmentChildPath(out, { platform, extraDirs: getStandardCliDirs({ env: out, platform }) });
    if (augmented) setKey(ci ? keyByLower.get('path') || 'PATH' : 'PATH', augmented);
  }
  return out;
}

function collectVersionedNvmBinDirs(nvmVersionsDir) {
  try {
    return fs.readdirSync(nvmVersionsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => { const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(e.name); return m ? { v: [+m[1], +m[2], +m[3]], dir: path.join(nvmVersionsDir, e.name, 'bin') } : null; })
      .filter(Boolean)
      .sort((a, b) => b.v[0] - a.v[0] || b.v[1] - a.v[1] || b.v[2] - a.v[2])
      .slice(0, 4)
      .map((p) => p.dir);
  } catch { return []; }
}

const WIN_HOME_BINS = [['.local', 'bin'], ['.bun', 'bin'], ['.volta', 'bin'], ['.cargo', 'bin'], ['scoop', 'shims'], ['.npm-global', 'bin']];
const UNIX_HOME_BINS = [['.local', 'bin'], ['.npm-global', 'bin'], ['.npm', 'bin'], ['.volta', 'bin'], ['.bun', 'bin'], ['.cargo', 'bin'], ['.asdf', 'shims'], ['.mise', 'shims']];

/** Standard per-OS CLI/package-manager directories often omitted from GUI-launched PATH. */
export function getStandardCliDirs({ env = process.env, platform = process.platform } = {}) {
  const isHostEnv = env === process.env;
  const home = readEnvInsensitive(env, platform === 'win32' ? 'USERPROFILE' : 'HOME') || readEnvInsensitive(env, 'HOME') || (isHostEnv ? process.env.HOME || process.env.USERPROFILE || '' : '');
  const list = [];
  if (isHostEnv && process.execPath) list.push(path.dirname(process.execPath));
  if (platform === 'win32') {
    const appData = readEnvInsensitive(env, 'APPDATA');
    const localAppData = readEnvInsensitive(env, 'LOCALAPPDATA');
    if (appData) list.push(path.join(appData, 'npm'));
    if (localAppData) for (const rel of [['Programs', 'OpenAI', 'Codex', 'bin'], ['pnpm'], ['Programs', 'nodejs']]) list.push(path.join(localAppData, ...rel));
    list.push(readEnvInsensitive(env, 'NVM_SYMLINK'));
    if (home) for (const rel of WIN_HOME_BINS) list.push(path.join(home, ...rel));
    if (isHostEnv) list.push('C:\\Program Files\\nodejs');
  } else {
    if (isHostEnv || home) {
      if (platform === 'darwin') list.push('/opt/homebrew/bin', '/opt/homebrew/sbin', '/Applications/Codex.app/Contents/Resources/bin');
      list.push('/usr/local/bin');
    }
    if (home) {
      for (const rel of UNIX_HOME_BINS) list.push(path.join(home, ...rel));
      list.push(path.join(home, ...(platform === 'darwin' ? ['Library', 'pnpm'] : ['.local', 'share', 'pnpm'])));
      list.push(...collectVersionedNvmBinDirs(path.join(home, '.nvm', 'versions', 'node')));
    }
  }
  return dedupDirs(list, platform);
}

/** Append existing `extraDirs` to child PATH (deduped) so `#!/usr/bin/env node` shims succeed under GUI apps. */
export function augmentChildPath(envObj, { platform = process.platform, extraDirs = [] } = {}) {
  const existing = splitPathEntries(envObj, platform);
  const existingSet = new Set(existing.map((d) => dirKey(d, platform)));
  const added = dedupDirs(extraDirs, platform, (d) => {
    if (existingSet.has(dirKey(d, platform))) return false;
    try { return fs.statSync(d).isDirectory(); } catch { return false; }
  });
  return [...existing, ...added].join(platform === 'win32' ? ';' : ':');
}

const isRegularFile = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };
const isPeExecutable = (file) => { try { const b = fs.readFileSync(file); return b.length >= 2 && b[0] === 0x4d && b[1] === 0x5a; } catch { return false; } };
const hasNodeShebang = (file) => { try { return /^#!.*\bnode(?:\.exe)?\b/i.test((fs.readFileSync(file).subarray(0, 128).toString('utf8').split(/\r?\n/, 1)[0] || '')); } catch { return false; } };
const shimPatterns = (suffix, flags = 'i') => [
  new RegExp(`"%(?:~dp0%?|dp0%)[\\\\/]?([^"]+?${suffix})"`, flags),
  new RegExp(`(?:^|\\s)%(?:~dp0%?|dp0%)[\\\\/]?([^\\s"]+?${suffix})(?:\\s|$)`, flags),
];

function resolveWindowsShim(file, platform) {
  if (platform !== 'win32' || /\.(?:exe|com)$/i.test(file)) return isRegularFile(file) ? { file, prefixArgs: [] } : null;
  if (!/\.(?:cmd|bat)$/i.test(file)) return isPeExecutable(file) ? { file, prefixArgs: [] } : null;
  try {
    const text = fs.readFileSync(file, 'utf8');
    const dir = path.dirname(file);
    const relPath = (raw) => path.resolve(dir, raw.replace(/\\/g, path.sep));
    for (const re of shimPatterns('\\.(?:m?js|cjs)')) {
      const m = re.exec(text);
      if (m && isRegularFile(relPath(m[1]))) return { file: process.execPath, prefixArgs: [relPath(m[1])] };
    }
    for (const re of shimPatterns('\\.exe')) {
      const m = re.exec(text);
      if (m && isRegularFile(relPath(m[1]))) return { file: relPath(m[1]), prefixArgs: [] };
    }
    for (const re of shimPatterns('', 'gi')) {
      for (let m; (m = re.exec(text)) !== null; ) {
        const rel = m[1].replace(/\\/g, path.sep).replace(/["']+$/g, '');
        if (rel && !/\.(?:cmd|bat|exe|com|ps1)$/i.test(rel) && hasNodeShebang(path.resolve(dir, rel))) {
          return { file: process.execPath, prefixArgs: [path.resolve(dir, rel)] };
        }
      }
    }
  } catch { /* fall through */ }
  return null;
}

/** Resolve a bare or explicit command name to `{ file, prefixArgs }` spawnable with `shell: false`, or null. */
export function resolveCommand(name, { env = process.env, platform = process.platform, includeStandardDirs = true } = {}) {
  if (!name) return null;
  const extsFor = (includeBare) => (platform === 'win32' ? (path.extname(name) ? [''] : [...(includeBare ? [''] : []), '.exe', '.com', '.cmd', '.bat']) : ['']);
  if (path.isAbsolute(name) || name.includes('/') || name.includes('\\')) {
    for (const ext of extsFor(true)) {
      const r = resolveWindowsShim(name + ext, platform);
      if (r) return r;
    }
    return null;
  }
  const dirs = dedupDirs([...splitPathEntries(env, platform), ...(includeStandardDirs ? getStandardCliDirs({ env, platform }) : [])], platform);
  const exts = extsFor(false);
  for (const dir of dirs) {
    for (const ext of exts) {
      const r = resolveWindowsShim(path.join(dir, name + ext), platform);
      if (r) return r;
    }
  }
  return null;
}

/** Resolve the command for an agent config: explicit `command` wins over provider default. */
export function resolveAgentCommand(config, providerCommand, opts = {}) {
  if (Array.isArray(config.command) && config.command.length) {
    const [first, ...rest] = config.command;
    const base = resolveCommand(first, opts);
    return base ? { file: base.file, prefixArgs: [...base.prefixArgs, ...rest] } : null;
  }
  return providerCommand ? resolveCommand(providerCommand, opts) : null;
}
