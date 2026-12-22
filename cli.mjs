#!/usr/bin/env node
/**
 * Agent Hub CLI — zero-dependency command-line interface for managing the local hub,
 * auto-configuring 36 AI coding apps (global & Chinese ecosystem), managing git worktrees,
 * installing git lease guards, proxying stdio MCP, and messaging across peers.
 */
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VERSION,
  acquireStartupLock,
  ensureDataDir,
  loadConfig,
  readExistingToken,
  roomInstanceId,
  rotateLogIfLarge,
  timingSafeTokenEqual,
} from './src/config.mjs';
import { roomStopProof } from './src/room-stop.mjs';
import {
  CLIENT_ALIASES,
  SUPPORTED_HOOK_CLIENTS,
  SUPPORTED_SETUP_CLIENTS,
  applyHooksConfig,
  backupFile,
  buildChatGptConnectorSnippet,
  buildClientDefinitions,
  getClientRestartHint,
  listSetupClients,
  renderContinueYaml,
  renderGooseExtensionLines,
  renderHermesMcpLines,
  resolveHooksClientId,
  setupClients,
} from './src/setup-clients.mjs';
export {
  CLIENT_GROUPS,
  buildStdioArgs,
  computeClientMutation,
  getHooksStatus,
  isClientConfigured,
  readJsonObject,
  removeGooseExtension,
  removeHermesMcpServer,
  removeTomlArrayTable,
  removeTomlSection,
  stripJsonc,
  upsertGooseExtension,
  upsertHermesMcpServer,
  upsertTomlArrayTable,
  upsertTomlSection,
} from './src/setup-clients.mjs';
export {
  CLIENT_ALIASES,
  SUPPORTED_HOOK_CLIENTS,
  SUPPORTED_SETUP_CLIENTS,
  applyHooksConfig,
  backupFile,
  buildChatGptConnectorSnippet,
  buildClientDefinitions,
  getClientRestartHint,
  listSetupClients,
  renderContinueYaml,
  renderHermesMcpLines,
  resolveHooksClientId,
  setupClients,
};
import { resolveCommand } from './src/runners/env.mjs';
import { PROVIDERS } from './src/runners/schema.mjs';
import { checkDiskHealth, formatBytesGiB } from './src/runners/workspace.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.join(__dirname, 'src', 'server.mjs');
const MCP_STDIO_SCRIPT = path.join(__dirname, 'mcp-stdio.mjs');
const DEMO_SCRIPT = path.join(__dirname, 'scripts', 'demo.mjs');

const BOOLEAN_FLAGS = new Set([
  'json', 'all', 'list', 'force', 'no-wake', 'pinned', 'unpin', 'delete',
  'help', 'h', 'version', 'v', 'open', 'include-archived', 'include-token',
  'dry-run', 'uninstall', 'staged', 'hook', 'wait', 'ack-required',
  'remove-after', 'no-rewake', 'claude-channel',
]);

export function parseFlags(args) {
  const flags = {};
  const pos = [];
  let stopParsing = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (stopParsing) {
      pos.push(a);
    } else if (a === '--') {
      stopParsing = true;
    } else if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        const val = a.slice(eq + 1);
        flags[a.slice(2, eq)] = val === 'true' ? true : val === 'false' ? false : val;
      } else {
        const key = a.slice(2);
        flags[key] =
          !BOOLEAN_FLAGS.has(key) && i + 1 < args.length && !args[i + 1].startsWith('--') ? args[++i] : true;
      }
    } else if (a === '-h' || a === '-v') {
      flags[a.slice(1)] = true;
    } else {
      pos.push(a);
    }
  }
  return { flags, pos };
}

const LOOPBACK_HOST_LITERALS = new Map([
  ['127.0.0.1', '127.0.0.1'],
  ['localhost', 'localhost'],
  ['::1', '[::1]'],
  ['[::1]', '[::1]'],
  ['0.0.0.0', '127.0.0.1'],
]);
const HANDLE_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789_.-';
const TOKEN_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._~+/=-';
const HOST_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789.-:';
const URL_PATH_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~:/?#[]@!$&'()*+,;=%";

function rebuildFromAlphabet(raw, alphabet, maxLen = 512) {
  const s = String(raw || '');
  if (s.length > maxLen) return null;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const idx = alphabet.indexOf(s[i]);
    if (idx === -1) return null;
    out += alphabet[idx];
  }
  return out;
}

function stripTrailingSlashes(raw) {
  const s = String(raw || '');
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end -= 1;
  return end === s.length ? s : s.slice(0, end);
}

function sanitizeAgentHandle(raw, fallback = 'human') {
  const cleaned = String(raw || '').trim().toLowerCase().replace(/^@/, '');
  let out = '';
  for (let i = 0; i < cleaned.length && out.length < 48; i++) {
    const idx = HANDLE_ALPHABET.indexOf(cleaned[i]);
    if (idx !== -1) out += HANDLE_ALPHABET[idx];
  }
  return out || fallback;
}

function sanitizeAuthToken(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return rebuildFromAlphabet(s, TOKEN_ALPHABET, 512) || '';
}

function buildValidatedLocalHubUrl(rawHost, rawPort) {
  const portNum = Number(rawPort);
  const safePort = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : 18790;
  const hostKey = String(rawHost || '').trim().toLowerCase();
  const literalLoopback = LOOPBACK_HOST_LITERALS.get(hostKey);
  if (literalLoopback) return `http://${literalLoopback}:${safePort}`;
  // Support explicit numeric IPv4 LAN bind addresses via validated octets (0..255)
  const parts = hostKey.split('.');
  if (parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p))) {
    const octets = parts.map((p) => Number.parseInt(p, 10));
    if (octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      return `http://${octets.join('.')}:${safePort}`;
    }
  }
  return `http://127.0.0.1:${safePort}`;
}

function parseValidatedHubUrl(rawUrl, fallbackUrl = 'http://127.0.0.1:18790') {
  const candidate = stripTrailingSlashes(String(rawUrl || '').trim());
  if (!candidate) return fallbackUrl;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`Invalid Agent Hub URL: ${candidate}`);
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
    throw new Error(`Unsupported Agent Hub URL: ${candidate}`);
  }
  const proto = parsed.protocol === 'https:' ? 'https:' : 'http:';
  const hostKey = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const portNum = parsed.port ? Number.parseInt(parsed.port, 10) : 0;
  const portPart = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? `:${portNum}` : '';
  const rawPath = parsed.pathname && parsed.pathname !== '/' ? stripTrailingSlashes(parsed.pathname) : '';
  const safePath = rawPath ? rebuildFromAlphabet(rawPath, URL_PATH_ALPHABET, 512) : '';
  if (safePath === null) throw new Error(`Unsupported Agent Hub URL path: ${candidate}`);
  const literalLoopback = LOOPBACK_HOST_LITERALS.get(hostKey);
  if (literalLoopback) return `${proto}//${literalLoopback}${portPart}${safePath}`;
  const safeHost = rebuildFromAlphabet(hostKey, HOST_ALPHABET, 255);
  if (!safeHost) throw new Error(`Unsupported Agent Hub URL host: ${candidate}`);
  return `${proto}//${safeHost.includes(':') ? `[${safeHost}]` : safeHost}${portPart}${safePath}`;
}

function resolveRuntime(flags = {}) {
  const config = loadConfig({
    dataDir: flags['data-dir'] || undefined,
    configPath: flags.config || undefined,
    preset: flags.preset || undefined,
    port: flags.port !== undefined ? Number(flags.port) : undefined,
    host: flags.host || undefined,
  });
  const defaultHuman = sanitizeAgentHandle(config.defaultHuman, 'human');
  const explicitUrl = String(flags.url || process.env.AGENT_HUB_URL || '').trim();
  const baseUrl = explicitUrl
    ? parseValidatedHubUrl(explicitUrl)
    : buildValidatedLocalHubUrl(config.host, config.port);
  // A hub that listens on all addresses is called at 127.0.0.1, but has to be started on 0.0.0.0 again.
  const bindHost = !explicitUrl && config.host === '0.0.0.0' ? config.host : new URL(baseUrl).hostname;
  return { config, baseUrl, bindHost, defaultHuman };
}

const splitCsv = (val) =>
  val
    ? String(val)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

const collectFiles = (flags) =>
  [flags.file, flags.files].filter((v) => typeof v === 'string' && v.trim()).flatMap(splitCsv);

const defaultActor = (flags, rt, key = 'from') =>
  flags[key] || process.env.AGENT_HUB_AGENT || rt.defaultHuman;

const buildQs = (entries) => {
  const qs = new URLSearchParams();
  for (const [k, v] of entries) {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  }
  return qs;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const outJson = (val) => console.log(JSON.stringify(val, null, 2));

async function isHealthy(baseUrl, timeoutMs = 2500) {
  try {
    const r = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

export async function stopLocalHub({ config, baseUrl }, {
  readPid = () => fs.readFileSync(config.pidPath, 'utf8'),
  readToken = readExistingToken,
  request = fetch,
  wait = sleep,
  now = () => performance.now(),
  selfPid = process.pid,
} = {}) {
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
      || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('Stop requires a direct local Agent Hub URL. Check --url and AGENT_HUB_URL.');
  }
  let raw;
  try {
    raw = readPid();
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error('No PID file found. Check the room data directory.');
    throw err;
  }
  const pid = Number(raw);
  if (!/^[1-9]\d{0,9}(?:\r?\n)?$/.test(raw) || pid <= 1 || pid > 0x7fffffff || pid === selfPid) {
    throw new Error('Invalid Agent Hub PID file. Refusing to stop.');
  }
  const token = readToken(config);
  if (token.length < 16) throw new Error('Cannot verify the room without its existing token.');
  const nonce = crypto.randomBytes(16).toString('hex');
  const instance = roomInstanceId(config.dataDir);
  const hosts = url.hostname === 'localhost' ? ['127.0.0.1', '[::1]'] : [url.hostname];
  let health;
  for (const host of hosts) {
    url.hostname = host; // Pin localhost to numeric loopback addresses, without DNS or redirects.
    try {
      const response = await request(`${url.origin}/health?nonce=${nonce}`, {
        redirect: 'error', signal: AbortSignal.timeout(1200),
      });
      if (response.ok) health = await response.json();
      break;
    } catch { /* unavailable */ }
  }
  const startId = health?.stop_id;
  const sign = (purpose) => roomStopProof(token, purpose, { nonce, instance, port: url.port || 80, pid, startId });
  const matches = health?.ok === true && health.service === 'agent-hub' && health.pid === pid && health.instance_id === instance;
  if (matches && startId === undefined && timingSafeTokenEqual(health.proof, crypto.createHmac('sha256', token).update(nonce).digest('hex'))) {
    throw new Error('This room does not support graceful CLI stop. Quit it from its launcher or press Ctrl+C in its original terminal. For a detached server, verify the room and command in your OS process manager before stopping it. Then start the updated server once.');
  }
  if (!matches || typeof startId !== 'string' || !/^[a-f0-9]{32}$/.test(startId)
      || !timingSafeTokenEqual(health.owner_proof, sign('owner'))) {
    throw new Error(`Cannot verify local Agent Hub (pid=${pid}). Check the room and port. For unresponsive rooms, use the original launcher or verify ownership in your OS process manager first.`);
  }
  if (readPid() !== raw) throw new Error('Agent Hub PID file changed during verification. Retry stop.');
  // Send the signed command exactly once. A replacement listener never receives the master token.
  let receipt;
  try {
    const response = await request(`${url.origin}/api/room/stop`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2500),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nonce, proof: sign('stop') }),
    });
    if (response.status === 202) receipt = await response.json();
  } catch { /* The request may have arrived. Never retry automatically. */ }
  if (receipt?.accepted !== true || !timingSafeTokenEqual(receipt.proof, sign('accepted'))) {
    throw new Error('Agent Hub shutdown was not acknowledged. Check room status before retrying.');
  }
  // The standalone server removes its PID record only after closing all services and the database.
  // Agent sessions can take 4 seconds to stop, and a checkpoint that is being written gets 5 more.
  const deadline = now() + 12_000;
  for (;;) {
    let current;
    try {
      current = readPid();
    } catch (err) {
      if (err.code === 'ENOENT') return pid;
      throw err;
    }
    if (current !== raw) throw new Error('Agent Hub PID file changed during shutdown. Check room status.');
    if (now() >= deadline) throw new Error(`Timed out waiting for Agent Hub (pid=${pid}) to finish cleanup.`);
    await wait(100);
  }
}

async function ensureRunning({ config, baseUrl, bindHost }) {
  const h = (await isHealthy(baseUrl, 2500)) || (await sleep(250), await isHealthy(baseUrl, 2500));
  if (h) return h;

  ensureDataDir(config.dataDir);
  const lock = acquireStartupLock(config.dataDir);
  try {
    if (lock.acquired) {
      const recheck = await isHealthy(baseUrl, 1500);
      if (recheck) return recheck;
      const u = new URL(baseUrl);
      rotateLogIfLarge(config.logPath);
      const logFd = fs.openSync(config.logPath, 'a');
      const child = spawn(process.execPath, ['--no-warnings', SERVER_SCRIPT], {
        cwd: config.rootDir,
        env: {
          ...process.env,
          AGENT_HUB_HOST: bindHost,
          AGENT_HUB_PORT: u.port || String(config.port),
          AGENT_HUB_DATA_DIR: config.dataDir,
          AGENT_HUB_PRESET: config.preset,
          ...(config.configPath ? { AGENT_HUB_CONFIG: config.configPath } : {}),
        },
        detached: true,
        stdio: ['ignore', logFd, logFd],
        windowsHide: true,
      });
      child.unref();
      try {
        fs.closeSync(logFd);
      } catch {
        /* ignore */
      }
    }
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const check = await isHealthy(baseUrl, 2000);
      if (check) return check;
      await sleep(150);
    }
  } finally {
    lock.release();
  }
  throw new Error(`Failed to start Agent Hub at ${baseUrl}. Check ${config.logPath}`);
}

async function api(rt, method, endpoint, body = null, { autoStart = true } = {}) {
  if (autoStart) await ensureRunning(rt);
  const safeBaseUrl = parseValidatedHubUrl(rt.baseUrl);
  const token = sanitizeAuthToken(readExistingToken(rt.config));
  const res = await fetch(`${safeBaseUrl}${endpoint}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!(res.headers.get('content-type') || '').includes('application/json')) {
    const text = await res.text();
    if (!res.ok) throw new Error(text || `HTTP ${res.status}`);
    return { status: res.status, data: text };
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 409) throw new Error(data.error || `HTTP ${res.status}`);
  return { status: res.status, data };
}

async function readStdinIfPiped() {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8').trim();
}

async function readStdinWithTimeout(timeoutMs = 300, maxBytes = Infinity) {
  if (process.stdin.isTTY) return '';
  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let exceeded = false;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.off('data', onData);
      process.stdin.off('end', finish);
      process.stdin.off('error', finish);
      try {
        process.stdin.pause();
      } catch {
        /* ignore */
      }
      resolve(exceeded ? null : Buffer.concat(chunks).toString('utf8').trim());
    };
    const onData = (c) => {
      total += c.length;
      if (total > maxBytes) {
        exceeded = true;
        finish();
        return;
      }
      chunks.push(c);
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    process.stdin.on('data', onData);
    process.stdin.once('end', finish);
    process.stdin.once('error', finish);
    process.stdin.resume();
  });
}

function spawnInherited(script, args, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', script, ...args], {
      stdio: 'inherit',
      cwd: process.cwd(),
      env,
    });
    const forwardSig = (sig) => {
      try {
        child.kill(sig);
      } catch {
        /* ignore */
      }
    };
    process.on('SIGINT', forwardSig);
    process.on('SIGTERM', forwardSig);
    child.on('error', reject);
    child.on('exit', (code) => {
      process.off('SIGINT', forwardSig);
      process.off('SIGTERM', forwardSig);
      if (code && code !== 0) process.exitCode = code;
      resolve();
    });
  });
}

// ---------------------------------------------------------------------------
// Universal Multi-Agent Rules Generator (`agent-hub init-rules`)
// ---------------------------------------------------------------------------

const RULES_START_MARKER = '<!-- agent-hub:rules:start -->';
const RULES_END_MARKER = '<!-- agent-hub:rules:end -->';

export const SUPPORTED_RULES_FILES = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'QWEN.md', 'CODEBUDDY.md'];

const CLIENT_RULES_FILE_MAP = {
  claude: 'CLAUDE.md',
  'claude-desktop': 'CLAUDE.md',
  'gemini-cli': 'GEMINI.md',
  antigravity: 'GEMINI.md',
  qwen: 'QWEN.md',
  codebuddy: 'CODEBUDDY.md',
};

export function buildAgentRulesBlock() {
  return [
    RULES_START_MARKER,
    '## Multi-Agent Coordination (Agent Hub MCP)',
    '',
    'When working alongside other AI agents connected to Agent Hub, follow this protocol:',
    '',
    '1. **Start with context**: Call `hub_session_start` (or `hub_overview`) before editing so you see active peers, unread `@mentions`, pending proposals, and leased file scopes.',
    '2. **Claim before editing**: Call `hub_claim` with `paths` globs (e.g. `["src/auth/**"]`) to acquire an exclusive lease before modifying shared files. Check `hub_claim_ready` to pick unblocked tasks in a dependency chain.',
    '3. **Coordinate concisely**: Post crisp progress, handoffs (`kind="handoff"`), or architectural decisions (`kind="decision"`) via `hub_post` using `@mentions` to wake specific peers.',
    '4. **Gate risky actions with proposals**: For plans, migrations, or cross-cutting changes that need human sign-off, call `hub_propose` (`wait=true`) so the human can click **Approve** or **Request Changes** directly in the Web UI.',
    '5. **Zero-polling wait**: Call `hub_wait` when waiting for a peer reply or human decision instead of polling in a loop.',
    '6. **Close cleanly**: Call `hub_release` when your scope finishes and record durable findings or root causes via `hub_finding_log`.',
    '',
    '> **Privacy & ToS Note**: Agent Hub runs 100% locally via standard MCP with zero telemetry and keeps every agent inside its unmodified official runtime. Avoid pasting raw secrets or sensitive PII into shared rooms if any connected peer runs on an unpaid or telemetry-enabled tier.',
    RULES_END_MARKER,
  ].join('\n');
}

export function initRulesFile({ dir = process.cwd(), file = 'AGENTS.md', force = false } = {}) {
  const dest = path.resolve(dir, file);
  const block = buildAgentRulesBlock();
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.writeFileSync(dest, `# Agent Coordination Rules\n\n${block}\n`, { encoding: 'utf8', flag: 'wx' });
    return { status: 'created', path: dest };
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;
  }

  const fd = fs.openSync(dest, 'r+');
  try {
    const existing = fs.readFileSync(fd, 'utf8');
    const startIdx = existing.indexOf(RULES_START_MARKER);
    const endIdx = existing.indexOf(RULES_END_MARKER);
    let updated;
    let status;
    if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
      if (!force) {
        return { status: 'unchanged', path: dest, reason: 'Agent Hub rules block already present (pass --force to update)' };
      }
      updated = `${existing.slice(0, startIdx)}${block}${existing.slice(endIdx + RULES_END_MARKER.length)}`;
      status = 'updated';
    } else {
      const trimmed = existing.replace(/\s+$/, '');
      updated = trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
      status = 'appended';
    }
    fs.ftruncateSync(fd, 0);
    fs.writeSync(fd, updated, 0, 'utf8');
    return { status, path: dest };
  } finally {
    fs.closeSync(fd);
  }
}

// ---------------------------------------------------------------------------
// Git Pre-Commit Collision Guard (`agent-hub install-git-guard`)
// ---------------------------------------------------------------------------

const GIT_GUARD_MARKER = '# agent-hub-git-guard';

function runGitSilent(cwd, args) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function resolveGitHooksDir(repoDir) {
  const cwd = path.resolve(repoDir || process.cwd());
  const customHooks = runGitSilent(cwd, ['config', '--get', 'core.hooksPath']);
  if (customHooks) return path.isAbsolute(customHooks) ? customHooks : path.resolve(cwd, customHooks);

  const dotGit = path.join(cwd, '.git');
  try {
    const m = /^gitdir:\s*(.+)$/im.exec(fs.readFileSync(dotGit, 'utf8'));
    if (m) {
      const gitDir = path.resolve(cwd, m[1].trim());
      try {
        const commonRel = fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim();
        if (commonRel) return path.join(path.resolve(gitDir, commonRel), 'hooks');
      } catch {
        /* no commondir file */
      }
      return path.join(gitDir, 'hooks');
    }
  } catch (err) {
    if (err?.code === 'EISDIR' || (process.platform === 'win32' && err?.code === 'EPERM')) {
      return path.join(dotGit, 'hooks');
    }
  }

  const commonDir = runGitSilent(cwd, ['rev-parse', '--git-common-dir']);
  if (commonDir) return path.join(path.isAbsolute(commonDir) ? commonDir : path.resolve(cwd, commonDir), 'hooks');
  throw new Error(`Not a git repository: ${cwd}`);
}

export function installGitGuard({ dir = process.cwd(), force = false, uninstall = false, cliPath = path.join(__dirname, 'cli.mjs') } = {}) {
  const hooksDir = resolveGitHooksDir(dir);
  const hookPath = path.join(hooksDir, 'pre-commit');

  if (uninstall) {
    let existing;
    try {
      existing = fs.readFileSync(hookPath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return { ok: true, status: 'unchanged', path: hookPath, reason: 'No pre-commit hook found' };
      throw err;
    }
    if (!existing.includes(GIT_GUARD_MARKER)) {
      throw new Error(`Refusing to remove non-Agent-Hub pre-commit hook at ${hookPath}`);
    }
    try {
      fs.unlinkSync(hookPath);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    return { ok: true, status: 'removed', path: hookPath };
  }

  let backup = null;
  try {
    if (!fs.readFileSync(hookPath, 'utf8').includes(GIT_GUARD_MARKER)) {
      if (!force) {
        throw new Error(
          `Existing pre-commit hook found at ${hookPath}. Pass --force to back it up and install Agent Hub git guard.`,
        );
      }
      backup = backupFile(hookPath);
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  const posixCli = path.resolve(cliPath).replace(/\\/g, '/').replace(/'/g, "'\\''");
  const script = [
    '#!/bin/sh',
    `${GIT_GUARD_MARKER} v2.0 — blocks commits colliding with another agent's active exclusive file lease.`,
    '# Exits 0 gracefully if Agent Hub is offline. Bypass once with: AGENT_HUB_SKIP_GUARD=1 git commit ...',
    'if [ "${AGENT_HUB_SKIP_GUARD:-0}" = "1" ]; then',
    '  exit 0',
    'fi',
    'if ! command -v node >/dev/null 2>&1; then',
    '  exit 0',
    'fi',
    `node --no-warnings '${posixCli}' check-leases --staged --hook`,
    '',
  ].join('\n');

  fs.mkdirSync(hooksDir, { recursive: true });
  fs.writeFileSync(hookPath, script, 'utf8');
  try {
    fs.chmodSync(hookPath, 0o755);
  } catch {
    /* Windows ignores POSIX chmod bits */
  }
  return { ok: true, status: 'installed', path: hookPath, backup };
}

const getStagedGitFiles = (cwd = process.cwd()) =>
  runGitSilent(cwd, ['diff', '--cached', '--name-only', '--diff-filter=ACMRD'])
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

const DECISION_MAP = {
  approve: 'approved', approved: 'approved', ok: 'approved', yes: 'approved',
  changes: 'changes_requested', request_changes: 'changes_requested', changes_requested: 'changes_requested', revise: 'changes_requested',
  reject: 'rejected', rejected: 'rejected', deny: 'rejected', no: 'rejected',
};
const normalizeDecision = (raw) => DECISION_MAP[String(raw || '').trim().toLowerCase().replace(/-/g, '_')] || '';

function openBrowserUrl(targetUrl) {
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || /[&|<>^"`\r\n\0]/.test(parsed.href)) {
    return false;
  }
  const [bin, args] =
    process.platform === 'win32'
      ? ['rundll32.exe', ['url.dll,FileProtocolHandler', parsed.href]]
      : [process.platform === 'darwin' ? 'open' : 'xdg-open', [parsed.href]];
  try {
    const child = spawn(bin, args, { detached: true, stdio: 'ignore', windowsHide: true, shell: false });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function usage(baseUrl) {
  console.log(`Agent Hub CLI v${VERSION} (${baseUrl})

Lifecycle & Setup:
  start [--preset general|security|minimal] [--port <n>] [--data-dir <dir>] [--open]
  stop [--port <n>] [--data-dir <dir>]      Ask the verified local daemon to shut down and wait for cleanup
                                            Use the same room directory and port as start.
                                            Stop older servers once through their launcher before upgrading.
                                            For embedded servers, quit through the host application.
  status                                    Show server health, PID, and preset
  url                                       Print one-click authenticated browser URL
  mcp [--agent <name>] [--url <url>] [--token <tok>] [--data-dir <dir>] [--claude-channel]
                                            Run zero-warning stdio MCP proxy (supports Claude Code live channels)
  demo [--no-open] [--port <n>] [--static]  Launch disposable zero-setup interactive demo
  setup [--list] [--dry-run] [--client <csv>] [--scope user|project] [--agent <name>] [--all] [--uninstall]
                                            Auto-detect & configure MCP across ${SUPPORTED_SETUP_CLIENTS.length} AI coding apps (safe .bak backups)
  install-hooks [--client claude-code|antigravity|cursor] [--uninstall] [--no-rewake] [--url <url>] [--json]
                                            Install/remove open-session auto-push & pre-edit lock guard hooks (with .bak backups)
  hook-check [--event <name>] [--client claude|antigravity] [--agent <id>] [--url <url>]
                                            Fail-open turn-boundary hook bridge (reads JSON stdin, writes JSON stdout)
  hook-cursor-pretool [--url <url>] [--agent <id>]
                                            Fail-open Cursor preToolUse pre-edit file-lock guard bridge
  hook-watch [--agent <id>] [--session <id>] [--url <url>] [--timeout <sec>]
                                            Background asyncRewake SSE watcher (exits 2 on unread @mention)
  init [--preset general|security] [--force] Create a starter gitignored hub.config.json
  init-rules [--file AGENTS.md|CLAUDE.md|GEMINI.md|QWEN.md|CODEBUDDY.md] [--all] [--client <id>] [--force]
                                            Write universal multi-agent coordination rules block
  install-git-guard [--force] [--uninstall] Install pre-commit hook blocking exclusive lease collisions
  worktree <list|create|diff|merge|remove|prune> [--dir <repo>] [--agent <id>] [--slug <name>]
           [--base <branch>] [--strategy merge|squash|rebase|ff-only] [--remove-after] [--force] [--json]
                                            Manage isolated git worktrees for parallel agents
  doctor                                    Verify Node, SQLite FTS5, git, gh, MCP clients, config & health
  mcp-config [--agent <name>] [--client <id>] [--transport stdio|http]
                                            Print ready-to-paste MCP configs for all ${SUPPORTED_SETUP_CLIENTS.length} AI apps

Messaging, Threads & Proposal Gates:
  overview [--agent <id>] [--json]          Snapshot of agents, channels, claims, recent chat
  channels [--create <name> --topic <txt>]  List or create channels
  post <channel> [body...]                  Post a message (reads stdin if body omitted)
       --from <agent> --to <a,b> --subject <text> --reply-to <seq>
       --kind <chat|handoff|status|alert|decision|proposal> --file <p1,p2>
       --ack-required --delivery-mode <steer|queue> --no-wake
  propose <channel> [body...]               Post a human-in-the-loop proposal approval gate
       --from <agent> --subject <text> --file <p1,p2> [--wait] [--timeout <sec>]
  decide <seq> <approved|changes_requested|rejected> [--note <text>] [--agent <id>]
                                            Decide a pending proposal gate and wake waiting peers
  read [channel] [--since <seq>] [--before <seq>] [--mentions <agent>] [--sender <id>]
       [--query <fts>] [--pinned] [--limit <n>] [--json]
  thread <seq> [--json]                     Read a complete thread
  pin <seq> [--unpin]                       Pin or unpin a message
  react <seq> <reaction> [--agent <id>]     Toggle a reaction (ack, approved, done, blocked)
  wait <agent> [--since <seq>] [--channel <ch>] [--all] [--timeout <sec>]

Scopes, Leases & Shared Ledger:
  claim <target> --owner <agent> [--project <p>] [--key <scope_key>] [--summary <text>]
        [--paths <g1,g2>] [--mode exclusive|shared] [--depends-on <k1,k2>] [--priority <urgent|high|medium|low>]
        [--ttl <min>] [--force]
  release <scope_key> [--status <done|released|blocked>] [--notes <text>]
  claims [--status <active|all>] [--project <p>] [--owner <agent>]
  ready [--project <p>] [--owner <agent>]   List unblocked scopes whose dependencies are all done
  check-leases [files...] [--staged] [--agent <id>] [--hook]
                                            Check files against active exclusive peer leases
  finding <project> <title> [--kind <note|decision|bug|finding>] [--id <ext_id>]
          [--severity <critical|high|medium|low|info>] [--status <status>] [--owner <agent>]
          [--summary <text>] [--references <text>] [--tags <a,b>] [--notes <text>]
  findings [--project <p>] [--kind <k>] [--status <s>] [--query <fts>]
  register <agent> [--name <display>] [--model <m>] [--client <app>] [--role <r>] [--status <s>] [--focus <f>]
  export [--format md|json|replay|audit-jsonl] [--channel <ch>] [--limit <1-1000>] [--out <file>]
                                            Export newest messages in chronological order (default: 200, up to 50 MiB of message data)
  backup [--out <dir>] [--include-token] [--json]  Online SQLite VACUUM INTO snapshot + integrity check
  sync                                      Trigger immediate optional file-bus inbox scan`);
}

// ---------------------------------------------------------------------------
// MCP Config Snippet Renderers (`agent-hub mcp-config`)
// ---------------------------------------------------------------------------

const wrapJson = (container, entry) => JSON.stringify({ [container]: { 'agent-hub': entry } }, null, 2);

function buildHttpSnippetForFormat(format, clientId, { httpUrl, tokenHint, agentName = 'chatgpt', port = 18790 }) {
  if (format === 'remote-mcp' || clientId === 'chatgpt') {
    return buildChatGptConnectorSnippet({ agent: agentName || 'chatgpt', port, tokenHint });
  }
  const auth = `Bearer ${tokenHint}`;
  const headers = { Authorization: auth };
  if (clientId === 'qwen') return wrapJson('mcpServers', { httpUrl, headers });
  const jsonBuilders = {
    'json-copilot-cli': () => wrapJson('mcpServers', { type: 'http', url: httpUrl, headers, tools: ['*'] }),
    'json-vscode-servers': () => wrapJson('servers', { type: 'http', url: httpUrl, headers }),
    'json-opencode': () => wrapJson('mcp', { type: 'remote', url: httpUrl, headers }),
    'json-zed': () => wrapJson('context_servers', { url: httpUrl, headers }),
    'json-amp': () => wrapJson('amp.mcpServers', { url: httpUrl, headers }),
  };
  if (jsonBuilders[format]) return jsonBuilders[format]();
  if (format === 'toml-codex') {
    const headerKey = clientId === 'grok' ? 'headers' : 'http_headers';
    return `[mcp_servers.agent-hub]\nurl = ${JSON.stringify(httpUrl)}\n${headerKey} = { Authorization = ${JSON.stringify(auth)} }`;
  }
  const url = JSON.stringify(httpUrl);
  const authJson = JSON.stringify(auth);
  const textBuilders = {
    'toml-vibe': () => [
      '[[mcp_servers]]',
      'name = "agent-hub"',
      'transport = "streamable-http"',
      `url = ${url}`,
      `headers = { Authorization = ${authJson} }`,
    ],
    'yaml-goose': () => [
      'extensions:',
      '  agent-hub:',
      '    name: "Agent Hub"',
      '    type: streamable_http',
      '    enabled: true',
      `    uri: ${url}`,
      '    headers:',
      `      Authorization: ${authJson}`,
    ],
    'yaml-hermes': () => [
      'mcp_servers:',
      '  agent_hub:',
      `    url: ${url}`,
      '    enabled: true',
      '    headers:',
      `      Authorization: ${authJson}`,
    ],
    'yaml-continue': () => [
      'name: Agent Hub',
      `version: ${VERSION}`,
      'schema: v1',
      'mcpServers:',
      '  - name: agent-hub',
      '    type: streamable-http',
      `    url: ${url}`,
      '    requestOptions:',
      '      headers:',
      `        Authorization: ${authJson}`,
    ],
  };
  if (textBuilders[format]) return textBuilders[format]().join('\n');
  return wrapJson('mcpServers', { url: httpUrl, headers });
}

function buildStdioSnippetForFormat(format, { nodePath, stdioArgs, agentName = 'chatgpt', port = 18790, tokenHint = '<token>' }) {
  if (format === 'remote-mcp') return buildChatGptConnectorSnippet({ agent: agentName || 'chatgpt', port, tokenHint });
  const tomlArgs = `command = ${JSON.stringify(nodePath)}\nargs = [${stdioArgs.map((a) => JSON.stringify(a)).join(', ')}]`;
  const handlers = {
    'toml-codex': () => `[mcp_servers.agent-hub]\n${tomlArgs}`,
    'toml-vibe': () => `[[mcp_servers]]\nname = "agent-hub"\ntransport = "stdio"\n${tomlArgs}`,
    'yaml-goose': () => ['extensions:', ...renderGooseExtensionLines('agent-hub', { nodePath, stdioArgs }, 2)].join('\n'),
    'yaml-hermes': () => ['mcp_servers:', ...renderHermesMcpLines('agent_hub', { nodePath, stdioArgs }, 2)].join('\n'),
    'yaml-continue': () => renderContinueYaml({ nodePath, stdioArgs }).trimEnd(),
    'json-vscode-servers': () => wrapJson('servers', { type: 'stdio', command: nodePath, args: stdioArgs }),
    'json-opencode': () => wrapJson('mcp', { type: 'local', command: [nodePath, ...stdioArgs] }),
    'json-zed': () => wrapJson('context_servers', { command: nodePath, args: stdioArgs, env: {} }),
    'json-copilot-cli': () => wrapJson('mcpServers', { type: 'local', command: nodePath, args: stdioArgs, tools: ['*'] }),
    'json-amp': () => wrapJson('amp.mcpServers', { command: nodePath, args: stdioArgs }),
  };
  return (handlers[format] || (() => wrapJson('mcpServers', { command: nodePath, args: stdioArgs })))();
}

const HTTP_SNIPPET_SECTIONS = [
  ['# 1. Standard Streamable HTTP (Claude Code, Antigravity, Gemini CLI, Cursor, Windsurf, Kimi, Trae/Trae CN, Qoder, CodeBuddy, Comate, Cline, Roo Code, Kiro, Amazon Q, Droid, Augment, Junie, Warp, OpenHands):', 'json-mcpServers', 'claude'],
  ['# 2. Qwen Code (~/.qwen/settings.json or .qwen/settings.json) — NOTE: uses "httpUrl" (NOT "url", which is legacy SSE!):', 'json-mcpServers', 'qwen'],
  ['# 3. GitHub Copilot CLI (~/.copilot/mcp-config.json or .github/mcp.json):', 'json-copilot-cli', 'copilot-cli'],
  ['# 4. VS Code (User/mcp.json or .vscode/mcp.json):', 'json-vscode-servers', 'vscode'],
  ['# 5. OpenCode (~/.config/opencode/opencode.json) & Kilo Code (~/.config/kilo/kilo.jsonc):', 'json-opencode', 'opencode'],
  ['# 6. Zed Editor (~/.config/zed/settings.json | %APPDATA%\\Zed\\settings.json):', 'json-zed', 'zed'],
  ['# 7. Sourcegraph Amp (~/.config/amp/settings.json | %APPDATA%\\amp\\settings.json):', 'json-amp', 'amp'],
  ['# 8. Codex (~/.codex/config.toml):', 'toml-codex', 'codex'],
  ['# 9. xAI Grok CLI (~/.grok/config.toml) — uses "headers" (not "http_headers"):', 'toml-codex', 'grok'],
  ['# 10. Mistral Vibe (~/.vibe/config.toml):', 'toml-vibe', 'vibe'],
  ['# 11. Block Goose (~/.config/goose/config.yaml | %APPDATA%\\Block\\goose\\config\\config.yaml):', 'yaml-goose', 'goose'],
  ['# 12. Continue.dev (~/.continue/mcpServers/agent-hub.yaml or .continue/mcpServers/agent-hub.yaml):', 'yaml-continue', 'continue'],
  ['# 13. Nous Hermes Agent (~/.hermes/config.yaml):', 'yaml-hermes', 'hermes'],
  ['# 14. ChatGPT (Web & Desktop — Custom MCP Connector):', 'remote-mcp', 'chatgpt'],
];

const STDIO_EXTRA_SECTIONS = [
  ['# 2. GitHub Copilot CLI (~/.copilot/mcp-config.json or .github/mcp.json):', 'json-copilot-cli'],
  ['# 3. Codex (~/.codex/config.toml) & xAI Grok CLI (~/.grok/config.toml):', 'toml-codex'],
  ['# 4. Mistral Vibe (~/.vibe/config.toml or .vibe/config.toml):', 'toml-vibe'],
  ['# 5. VS Code (User/mcp.json or .vscode/mcp.json):', 'json-vscode-servers'],
  ['# 6. OpenCode (~/.config/opencode/opencode.json) & Kilo Code (~/.config/kilo/kilo.jsonc):', 'json-opencode'],
  ['# 7. Zed Editor (~/.config/zed/settings.json | %APPDATA%\\Zed\\settings.json):', 'json-zed'],
  ['# 8. Sourcegraph Amp (~/.config/amp/settings.json | %APPDATA%\\amp\\settings.json or .amp/settings.json):', 'json-amp'],
  ['# 9. Block Goose (~/.config/goose/config.yaml | %APPDATA%\\Block\\goose\\config\\config.yaml):', 'yaml-goose'],
  ['# 10. Continue.dev (~/.continue/mcpServers/agent-hub.yaml or .continue/mcpServers/agent-hub.yaml):', 'yaml-continue'],
];

function printMcpConfigs(config, options = 'claude') {
  const opts = typeof options === 'string' ? { agent: options } : options || {};
  const transport = String(opts.transport || 'stdio').trim().toLowerCase();
  if (transport !== 'stdio' && transport !== 'http') {
    throw new Error(`Unsupported transport "${transport}". Use --transport stdio or --transport http.`);
  }
  const nodePath = process.execPath;
  const stdioPath = path.join(config.rootDir, 'mcp-stdio.mjs');
  const tokenHint = `<contents of ${config.tokenPath}>`;
  const allDefs = buildClientDefinitions({ homeDir: os.homedir(), cwd: process.cwd(), platform: process.platform });

  if (opts.client) {
    const resolvedId = CLIENT_ALIASES[String(opts.client).trim().toLowerCase()];
    if (!resolvedId) {
      throw new Error(`Unknown client "${opts.client}". Supported (${SUPPORTED_SETUP_CLIENTS.length}): ${SUPPORTED_SETUP_CLIENTS.join(', ')}`);
    }
    const def = allDefs.find((d) => d.id === resolvedId);
    const agentName = opts.agent || def.defaultAgent;
    const stdioArgs = ['--no-warnings', stdioPath, '--agent', agentName];
    const httpUrl = `${config.baseUrl}/mcp?agent=${encodeURIComponent(agentName)}`;
    const userTarget = def.userPaths()[0];
    const projectTarget = def.projectPaths()[0];
    const fmt = def.format || (userTarget || projectTarget)?.format || 'json-mcpServers';

    console.log(`=== Agent Hub v${VERSION} MCP Config — ${def.label} (${def.id}, transport=${fmt === 'remote-mcp' ? 'remote-mcp' : transport}, agent="${agentName}") ===`);
    if (userTarget) console.log(`# User config:    ${userTarget.path}`);
    if (projectTarget) console.log(`# Project config: ${projectTarget.path}`);
    console.log(
      fmt === 'remote-mcp' || def.supportsAutoConnect === false
        ? '# Setup mode:     Manual HTTPS Remote MCP connector (ChatGPT Settings -> Connectors -> Developer Mode)'
        : `# Auto-setup:     node "${path.join(config.rootDir, 'cli.mjs')}" setup --client ${def.id}`,
    );
    if (def.id === 'qwen' && transport === 'http') {
      console.log('# Note:           Qwen Code uses "httpUrl" for Streamable HTTP ("url" maps to legacy SSE).');
      console.log(`# CLI shortcut:   qwen mcp add --transport http agent-hub "${httpUrl}"`);
    }
    if (def.id === 'hermes') {
      console.log(`# CLI shortcut:   hermes mcp add agent_hub -- "${nodePath}" --no-warnings "${stdioPath}" --agent ${agentName}`);
      console.log(`# Restart hint:   ${getClientRestartHint('hermes', def.label)}`);
    }
    console.log('');
    console.log(
      transport === 'http' || fmt === 'remote-mcp'
        ? buildHttpSnippetForFormat(fmt, def.id, { httpUrl, tokenHint, agentName, port: config.port })
        : buildStdioSnippetForFormat(fmt, { nodePath, stdioArgs, agentName, port: config.port, tokenHint }),
    );
    return;
  }

  const agentName = opts.agent || 'claude';
  const stdioArgs = ['--no-warnings', stdioPath, '--agent', agentName];
  const httpUrl = `${config.baseUrl}/mcp?agent=${encodeURIComponent(agentName)}`;

  if (transport === 'http') {
    console.log(`=== Agent Hub v${VERSION} Streamable HTTP MCP Configs (${SUPPORTED_SETUP_CLIENTS.length} AI apps, agent: "${agentName}") ===`);
    console.log(`# Endpoint: POST ${httpUrl}\n# Protocol: MCP 2026-07-28, 2025-11-25, 2025-06-18, 2025-03-26\n# Header:   Authorization: Bearer ${tokenHint}`);
    for (const [heading, fmt, cid] of HTTP_SNIPPET_SECTIONS) {
      console.log(`\n${heading}`);
      if (cid === 'qwen') console.log(`#    CLI: qwen mcp add --transport http agent-hub "${httpUrl}"`);
      console.log(buildHttpSnippetForFormat(fmt, cid, { httpUrl, tokenHint, agentName: 'chatgpt', port: config.port }));
    }
    console.log(`\n# A2A v1.0 Agent Card:\nGET ${config.baseUrl}/.well-known/agent-card.json`);
    return;
  }

  const standardMcpCount = allDefs.filter((d) => (d.userPaths()[0] || d.projectPaths()[0])?.format === 'json-mcpServers').length;
  console.log(`=== Agent Hub v${VERSION} MCP Config Snippets (${SUPPORTED_SETUP_CLIENTS.length} AI apps, agent: "${agentName}") ===`);
  console.log(`Tip: Run \`agent-hub setup --list\` to inspect all ${SUPPORTED_SETUP_CLIENTS.length} apps, or \`agent-hub setup --dry-run\` to auto-configure safely.`);
  console.log('Tip: Pass `--client <id>` for one app or `--transport http` for Streamable HTTP configs.\n');
  console.log(`# 1. Standard JSON "mcpServers" (${standardMcpCount} apps):
#    Core:    Claude Code (~/.claude.json | .mcp.json), Antigravity (~/.gemini/config/mcp_config.json),
#             Gemini CLI (~/.gemini/settings.json), Cursor (~/.cursor/mcp.json), Windsurf (~/.codeium/windsurf/mcp_config.json),
#             Claude Desktop (claude_desktop_config.json)
#    Chinese: Qwen Code (~/.qwen/settings.json), Kimi Code (~/.kimi-code/mcp.json), Trae / Trae CN (User/mcp.json),
#             Qoder (~/.qoder/settings.json), CodeBuddy (~/.codebuddy/.mcp.json | .mcp.json), Comate (~/.comate/mcp.json)
#    Global:  LM Studio (~/.lmstudio/mcp.json), Cline (~/.cline/data/settings/cline_mcp_settings.json), Roo Code (.roo/mcp.json),
#             AWS Kiro (~/.kiro/settings/mcp.json), Amazon Q (~/.aws/amazonq/mcp.json), Factory Droid (~/.factory/mcp.json),
#             Augment (~/.augment/settings.json), Junie (~/.junie/mcp/mcp.json), Warp (~/.warp/.mcp.json), OpenHands (~/.openhands/mcp.json)
#    Claude CLI: claude mcp add agent-hub -- "${nodePath}" --no-warnings "${stdioPath}" --agent ${agentName}
#    Gemini Ext: gemini extensions install https://github.com/ichikuruma22-star/agent-hub`);
  console.log(buildStdioSnippetForFormat('json-mcpServers', { nodePath, stdioArgs }));
  for (const [heading, fmt] of STDIO_EXTRA_SECTIONS) {
    console.log(`\n${heading}`);
    console.log(buildStdioSnippetForFormat(fmt, { nodePath, stdioArgs }));
  }
  console.log(`\n# 11. Nous Hermes Agent (~/.hermes/config.yaml):\n#     CLI: hermes mcp add agent_hub -- "${nodePath}" --no-warnings "${stdioPath}" --agent ${agentName}`);
  console.log(buildStdioSnippetForFormat('yaml-hermes', { nodePath, stdioArgs }));
  console.log('\n# 12. ChatGPT (Web & Desktop — Remote MCP Connector):');
  console.log(buildChatGptConnectorSnippet({ agent: 'chatgpt', port: config.port, tokenHint }));
  console.log(`\n# Streamable HTTP MCP (supports 2026-07-28, 2025-11-25, 2025-06-18, 2025-03-26):\nPOST ${httpUrl}\nHeader: Authorization: Bearer ${tokenHint}`);
  console.log('Note: For Qwen Code HTTP transport, use "httpUrl" instead of "url" (run `agent-hub mcp-config --client qwen --transport http`).');
  console.log(`\n# A2A v1.0 Agent Card:\nGET ${config.baseUrl}/.well-known/agent-card.json`);
}

function runMcpStdioProxy(restArgs) {
  const forwarded = [];
  const childEnv = { ...process.env };
  for (let i = 0; i < restArgs.length; i++) {
    const a = restArgs[i];
    if (a === '--token' && i + 1 < restArgs.length) childEnv.AGENT_HUB_TOKEN = restArgs[++i];
    else if (a.startsWith('--token=')) childEnv.AGENT_HUB_TOKEN = a.slice(8);
    else forwarded.push(a);
  }
  return spawnInherited(MCP_STDIO_SCRIPT, forwarded, childEnv);
}

function probeCliVersion(bin, fallback) {
  try {
    const out = execFileSync(bin, ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).split(/\r?\n/)[0].trim();
    if (out) return { ok: true, detail: out };
  } catch {
    /* binary missing */
  }
  return { ok: false, detail: fallback };
}

async function runDoctor(rt) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  const checks = [{ name: 'Node.js >= 22.13.0', ok: major > 22 || (major === 22 && minor >= 13), detail: `v${process.versions.node}` }];

  let ftsOk = false;
  let sqliteVersion = 'unknown';
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const mem = new DatabaseSync(':memory:');
    sqliteVersion = mem.prepare('SELECT sqlite_version() AS v').get().v;
    mem.exec('CREATE VIRTUAL TABLE _t USING fts5(x)');
    ftsOk = true;
    mem.close();
  } catch (e) {
    sqliteVersion = e.message;
  }
  checks.push({ name: 'Built-in SQLite + FTS5', ok: ftsOk, detail: `SQLite ${sqliteVersion}` });
  checks.push({ name: 'Config file', ok: true, detail: rt.config.configPath || `defaults (preset=${rt.config.preset})` });

  const health = await isHealthy(rt.baseUrl);
  checks.push({
    name: `Server at ${rt.baseUrl}`,
    ok: Boolean(health),
    detail: health ? `ONLINE v${health.version} (latest_seq=${health.latest_seq})` : 'OFFLINE (run `agent-hub start`)',
  });
  const tokenExists = fs.existsSync(rt.config.tokenPath);
  checks.push({
    name: 'Local secret token',
    ok: tokenExists,
    detail: tokenExists ? rt.config.tokenPath : 'Not created yet (auto-generated on first start)',
  });
  checks.push({ name: 'Git CLI', ...probeCliVersion('git', "'git' not found on PATH") });
  checks.push({ name: 'GitHub CLI (gh)', ...probeCliVersion('gh', "'gh' not on PATH (optional — needed for PR creation)") });

  try {
    const listing = listSetupClients({ scope: 'user', cwd: process.cwd() });
    const configured = listing.clients.filter((c) => c.configured);
    const names = configured.length ? `: ${configured.map((c) => c.id).slice(0, 8).join(', ')}${configured.length > 8 ? '…' : ''}` : '';
    checks.push({
      name: `Connected MCP clients (${listing.total} supported)`,
      ok: configured.length > 0,
      detail: `${configured.length} connected, ${listing.detected} detected${names}`,
    });
  } catch {
    /* ignore client detection failure */
  }

  for (const p of Object.values(PROVIDERS)) {
    if (!p.command) continue;
    const found = resolveCommand(p.command);
    checks.push({
      name: `Agent CLI: ${p.label}`,
      ok: Boolean(found),
      detail: found ? `${found.prefixArgs[0] || found.file}${p.status === 'experimental' ? ' (experimental runner)' : ''}` : `'${p.command}' not on PATH (optional)`,
    });
  }

  const disk = await checkDiskHealth([
    { label: 'data', path: rt.config.dataDir },
    { label: 'workspace', path: rt.config.rootDir },
  ]);
  for (const v of disk.volumes) {
    checks.push({
      name: `Disk space (${v.mount} · ${v.labels.join(', ')})`,
      ok: v.status === 'ok',
      detail: `${formatBytesGiB(v.free_bytes)} free (${v.free_pct}% of ${formatBytesGiB(v.total_bytes)})`,
    });
  }
  for (const c of checks) console.log(`[${c.ok ? 'OK' : 'WARN'}] ${c.name}: ${c.detail}`);
}

// ---------------------------------------------------------------------------
// Open-Session Hook Bridges (`hook-check`, `hook-cursor-pretool`, `hook-watch`)
// ---------------------------------------------------------------------------

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function acquireHookWatchLock(agent, sessionId, dataDir = '') {
  const key = crypto.createHash('sha256').update(`${agent}:${sessionId}`).digest('hex').slice(0, 16);
  const lockDir = path.join(dataDir ? path.resolve(String(dataDir)) : path.join(os.homedir(), '.agent-hub'), 'locks');
  try {
    fs.mkdirSync(lockDir, { recursive: true, mode: 0o700 });
  } catch {
    return null;
  }
  const lockPath = path.join(lockDir, `hook-watch-${key}.lock`);
  const tryCreate = () => fs.writeFileSync(lockPath, `${process.pid}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      tryCreate();
      return lockPath;
    } catch (err) {
      if (err?.code !== 'EEXIST' || attempt === 1) return null;
      try {
        const existingPid = Number(fs.readFileSync(lockPath, 'utf8').trim());
        if (existingPid && existingPid !== process.pid && isPidAlive(existingPid)) return null;
        fs.unlinkSync(lockPath);
      } catch {
        /* race on unlink; retry once */
      }
    }
  }
  return null;
}

function releaseHookWatchLock(lockPath) {
  if (!lockPath) return;
  try {
    if (Number(fs.readFileSync(lockPath, 'utf8').trim()) === process.pid) fs.unlinkSync(lockPath);
  } catch {
    /* ignore */
  }
}

async function readJsonObjectStdin(timeoutMs, maxBytes = Infinity) {
  try {
    const raw = await readStdinWithTimeout(timeoutMs, maxBytes);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function postHookBridge(rt, endpoint, qs, payload, { timeoutMs = 1500, requireJson = false, loopbackOnly = false } = {}) {
  try {
    const safeBaseUrl = parseValidatedHubUrl(rt.baseUrl);
    if (loopbackOnly && !LOOPBACK_HOST_LITERALS.has(new URL(safeBaseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, ''))) {
      console.log('{}');
      return;
    }
    const token = sanitizeAuthToken(readExistingToken(rt.config));
    const query = qs.toString() ? `?${qs.toString()}` : '';
    const res = await fetch(`${safeBaseUrl}${endpoint}${query}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = res.ok ? (await res.text()).trim() : '';
    if (!text) return console.log('{}');
    if (requireJson) JSON.parse(text);
    console.log(text);
  } catch {
    // Fail open (exit 0) if Hub is offline, unreachable, or returns invalid JSON
    console.log('{}');
  }
}

async function runHookCheck(rt, flags) {
  const rawClient = String(flags.client || 'claude').trim().toLowerCase();
  const isAgy = rawClient === 'antigravity' || rawClient === 'agy';
  const agent = String(flags.agent || process.env.AGENT_HUB_AGENT || (isAgy ? 'gemini' : 'claude'))
    .trim()
    .toLowerCase()
    .replace(/^@/, '');
  const event = String(flags.event || '').trim();
  const payload = (await readJsonObjectStdin(400)) || {};
  if (event && !payload.hook_event_name && !payload.hookEventName) payload.hook_event_name = event;
  await postHookBridge(rt, isAgy ? '/api/hooks/antigravity' : '/api/hooks/claude', buildQs([['agent', agent], ['event', event]]), payload);
}

async function runHookCursorPretool(rt, flags) {
  const agent = sanitizeAgentHandle(flags.agent || process.env.AGENT_HUB_AGENT || 'cursor', 'cursor');
  const payload = await readJsonObjectStdin(1500, 256 * 1024);
  if (!payload) return console.log('{}');
  await postHookBridge(rt, '/api/hooks/cursor', buildQs([['agent', agent], ['event', 'preToolUse']]), payload, {
    timeoutMs: 2500,
    requireJson: true,
    loopbackOnly: true,
  });
}

async function runHookWatch(rt, flags) {
  const stdinData = flags.session ? {} : (await readJsonObjectStdin(150)) || {};
  const agent = String(flags.agent || process.env.AGENT_HUB_AGENT || 'claude').trim().toLowerCase().replace(/^@/, '') || 'claude';
  const sessionId = String(flags.session || stdinData.session_id || stdinData.sessionId || `ppid-${process.ppid}`).trim();
  const timeoutSec = Math.max(1, Math.min(Number(flags.timeout || 550) || 550, 3600));
  const explicitSince = flags.since !== undefined ? Number(flags.since) : null;

  const lockPath = acquireHookWatchLock(agent, sessionId, rt.config.dataDir);
  if (!lockPath) return;

  const token = sanitizeAuthToken(readExistingToken(rt.config));
  const qs = buildQs([
    ['push_agent', agent],
    ['push_kind', 'hook_watch'],
    ['session_id', sessionId],
    ['since_seq', Number.isFinite(explicitSince) && explicitSince >= 0 ? explicitSince : null],
  ]);

  let u;
  try {
    u = new URL(`${parseValidatedHubUrl(rt.baseUrl)}/events?${qs.toString()}`);
  } catch {
    releaseHookWatchLock(lockPath);
    return;
  }
  const lib = u.protocol === 'https:' ? https : http;

  await new Promise((resolve) => {
    let settled = false;
    let lastSeq = Number.isFinite(explicitSince) && explicitSince >= 0 ? explicitSince : -1;
    let sseBuf = '';
    let req = null;

    const cleanup = (exitCode = 0) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.off('SIGINT', onSig);
      process.off('SIGTERM', onSig);
      try {
        req?.destroy();
      } catch {
        /* ignore */
      }
      releaseHookWatchLock(lockPath);
      if (exitCode !== 0) process.exitCode = exitCode;
      resolve();
    };
    const onSig = () => cleanup(0);
    process.on('SIGINT', onSig);
    process.on('SIGTERM', onSig);
    const timer = setTimeout(() => cleanup(0), timeoutSec * 1000);
    timer.unref?.();

    const handleBlock = (block) => {
      let eventName = 'message';
      const dataLines = [];
      for (const rawLine of block.split(/\r?\n/)) {
        if (!rawLine || rawLine.startsWith(':')) continue;
        if (rawLine.startsWith('event:')) eventName = rawLine.slice(6).trim();
        else if (rawLine.startsWith('data:')) dataLines.push(rawLine.slice(5).trimStart());
      }
      if (!dataLines.length) return;
      let parsed;
      try {
        parsed = JSON.parse(dataLines.join('\n'));
      } catch {
        return;
      }
      if (eventName === 'ready') {
        if (lastSeq < 0) lastSeq = Number(parsed?.latest_seq || 0);
        return;
      }
      if (eventName !== 'message') return;
      const seq = Number(parsed?.seq || 0);
      if (!seq || (lastSeq >= 0 && seq <= lastSeq)) return;
      if (parsed.sender === agent || parsed.sender === 'system' || parsed.meta?.managed_notice) return;
      if (parsed.kind === 'status' || parsed.kind === 'alert') return;

      const delivered = Array.isArray(parsed.delivered_to) ? parsed.delivered_to.map((d) => d?.agent).filter(Boolean) : null;
      const addressed =
        delivered !== null
          ? delivered.includes(agent) || delivered.includes('*')
          : (Array.isArray(parsed.mentions) && parsed.mentions.includes(agent)) ||
            (Array.isArray(parsed.to) && parsed.to.includes(agent)) ||
            parsed.meta?.mention_all === true;
      if (!addressed) return;

      const subj = parsed.subject ? ` (${parsed.subject})` : '';
      const snippet = String(parsed.body || '').replace(/\s+/g, ' ').trim().slice(0, 600);
      process.stderr.write(
        `[Agent Hub] Unread @mention #${seq} in #${parsed.channel || 'general'} from @${parsed.sender || 'unknown'}${subj}: ${snippet}\n` +
          `Reply via hub_post(channel="${parsed.channel || 'general'}", reply_to=${seq}).\n`,
      );
      cleanup(2);
    };

    try {
      req = lib.request(
        {
          hostname: u.hostname,
          port: u.port || (u.protocol === 'https:' ? 443 : 80),
          path: `${u.pathname}${u.search}`,
          method: 'GET',
          headers: { Accept: 'text/event-stream', 'Cache-Control': 'no-cache', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          agent: false,
        },
        (res) => {
          if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
            res.resume();
            return cleanup(0);
          }
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            if (settled) return;
            sseBuf += chunk;
            let sepIdx;
            while ((sepIdx = sseBuf.search(/\r?\n\r?\n/)) !== -1) {
              const block = sseBuf.slice(0, sepIdx);
              sseBuf = sseBuf.slice(sepIdx + (sseBuf.slice(sepIdx).startsWith('\r\n\r\n') ? 4 : 2));
              if (block.trim()) handleBlock(block);
              if (settled) break;
            }
          });
          res.on('end', () => cleanup(0));
          res.on('error', () => cleanup(0));
        },
      );
      req.on('error', () => cleanup(0));
      req.end();
    } catch {
      cleanup(0);
    }
  });
}

// ---------------------------------------------------------------------------
// Subcommand Implementations
// ---------------------------------------------------------------------------

async function runWorktree(rt, flags, pos, asJson) {
  const sub = String(pos[0] || 'list').trim().toLowerCase();
  const repoHint = flags.dir ? path.resolve(flags.dir) : process.cwd();
  const wtMod = await import('./src/worktrees.mjs');
  const wtOpts = { env: process.env, dataDir: rt.config.dataDir };
  const id = pos[1] || flags.id || '';
  const baseBranch = flags.base || flags['base-branch'] || '';

  if (sub === 'list' || sub === 'ls') {
    const listing = await wtMod.listWorktrees(repoHint, wtOpts);
    if (asJson) return outJson(listing);
    if (!listing.is_git) return console.log(`Not a git repository: ${repoHint}`);
    if (!(listing.worktrees || []).length) return console.log(`No Agent Hub worktrees in ${listing.repo_root}`);
    for (const w of listing.worktrees) {
      const count = Number(w.dirty_count ?? w.changed_files ?? 0);
      const dirtyTag = count > 0 || w.dirty ? `dirty(${count})` : 'clean';
      console.log(`  ${w.id.padEnd(28)} [${dirtyTag.padEnd(10)}] ${w.branch || '(detached)'} -> ${w.path}${w.port ? ` (dev port ${w.port})` : ''}`);
    }
    return;
  }
  if (sub === 'create' || sub === 'new') {
    const slug = flags.slug || pos[1] || '';
    if (!slug) throw new Error('worktree create requires <slug> (or --slug <name>)');
    const created = await wtMod.createWorktree(
      repoHint,
      { agent: flags.agent || process.env.AGENT_HUB_AGENT || 'hub', slug, base_branch: baseBranch },
      wtOpts,
    );
    if (asJson) return outJson(created);
    return console.log(`Created worktree ${created.worktree.id} (${created.worktree.branch}) -> ${created.worktree.path}\nStart dev servers there on port ${created.worktree.port} so they don't collide with other copies of the project.`);
  }
  if (sub === 'diff') {
    if (!id) throw new Error('worktree diff requires <id>');
    const diff = await wtMod.getWorktreeDiff(repoHint, id, { base_branch: baseBranch }, wtOpts);
    return asJson ? outJson(diff) : console.log(diff.diff || '(no changes)');
  }
  if (sub === 'merge') {
    if (!id) throw new Error('worktree merge requires <id>');
    const merged = await wtMod.mergeWorktree(
      repoHint,
      id,
      { strategy: flags.strategy || 'merge', remove_after: Boolean(flags['remove-after']) },
      wtOpts,
    );
    if (!merged.ok) process.exitCode = 1;
    if (asJson) return outJson(merged);
    return merged.ok
      ? console.log(`Merged ${merged.branch} into ${merged.base_branch} (${merged.strategy || 'merge'})${merged.uncommitted ? `. ${merged.uncommitted} uncommitted change(s) stayed in the worktree.` : ''}`)
      : console.error(`Merge failed for ${id}: ${merged.error || 'conflict'}`);
  }
  if (sub === 'remove' || sub === 'rm' || sub === 'delete') {
    if (!id) throw new Error('worktree remove requires <id>');
    const removed = await wtMod.removeWorktree(repoHint, id, { force: Boolean(flags.force) }, wtOpts);
    return asJson ? outJson(removed) : console.log(`Removed worktree ${removed.id}`);
  }
  if (sub === 'prune') {
    const pruned = await wtMod.pruneCleanWorktrees(repoHint, {
      ...wtOpts,
      maxAgeMs: flags['max-age-ms'] ? Number(flags['max-age-ms']) : 0,
    });
    return asJson ? outJson(pruned) : console.log(`Pruned ${pruned.pruned?.length || 0} clean worktree(s).`);
  }
  throw new Error(`Unknown worktree subcommand "${sub}". Use: list, create, diff, merge, remove, prune.`);
}

async function runBackup(rt, flags, asJson) {
  const srcDbPath = rt.config.dbPath;
  if (!fs.existsSync(srcDbPath)) throw new Error(`Database not found at ${srcDbPath}`);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.resolve(flags.out || path.join(rt.config.dataDir, 'backups', `backup-${stamp}`));
  fs.mkdirSync(outDir, { recursive: true });
  const destDbPath = path.join(outDir, 'hub.sqlite');
  if (fs.existsSync(destDbPath)) throw new Error(`Backup destination already contains ${destDbPath}`);

  const { DatabaseSync } = await import('node:sqlite');
  const srcDb = new DatabaseSync(srcDbPath);
  try {
    srcDb.exec('PRAGMA busy_timeout = 10000;');
    srcDb.prepare('VACUUM INTO ?').run(destDbPath);
  } finally {
    srcDb.close();
  }

  let integrity = 'unknown';
  let counts = {};
  const verifyDb = new DatabaseSync(destDbPath, { readOnly: true });
  try {
    integrity = verifyDb.prepare('PRAGMA integrity_check').get()?.integrity_check || 'unknown';
    const countOf = (tbl) => {
      try {
        return Number(verifyDb.prepare(`SELECT COUNT(*) AS c FROM ${tbl}`).get()?.c || 0);
      } catch {
        return 0;
      }
    };
    counts = Object.fromEntries(['messages', 'channels', 'agents', 'claims', 'findings'].map((t) => [t, countOf(t)]));
  } finally {
    verifyDb.close();
  }
  if (integrity !== 'ok') throw new Error(`Backup integrity check failed: ${integrity}`);

  const copied = ['hub.sqlite'];
  const cfgPath = [rt.config.configPath, path.join(rt.config.dataDir, 'hub.config.json'), path.join(rt.config.rootDir, 'hub.config.json')]
    .filter(Boolean)
    .find((p) => fs.existsSync(p));
  if (cfgPath) {
    fs.copyFileSync(cfgPath, path.join(outDir, 'hub.config.json'));
    copied.push('hub.config.json');
  }
  if (flags['include-token'] && fs.existsSync(rt.config.tokenPath)) {
    const destTok = path.join(outDir, 'secret.token');
    fs.copyFileSync(rt.config.tokenPath, destTok);
    try {
      fs.chmodSync(destTok, 0o600);
    } catch {
      /* windows */
    }
    copied.push('secret.token');
  }

  const dbBytes = fs.readFileSync(destDbPath);
  const sha256 = crypto.createHash('sha256').update(dbBytes).digest('hex');
  const summary = { ok: true, out_dir: outDir, db_path: destDbPath, bytes: dbBytes.length, sha256, integrity, counts, files: copied };
  if (asJson) return outJson(summary);
  console.log(`Backup verified (integrity=${integrity}, ${dbBytes.length} bytes, sha256=${sha256.slice(0, 12)})`);
  console.log(`Directory: ${outDir}`);
  console.log(`Counts: ${counts.messages} msgs, ${counts.channels} channels, ${counts.agents} agents, ${counts.claims} claims, ${counts.findings} findings`);
}

const COMMANDS = {
  mcp: ({ rest }) => runMcpStdioProxy(rest),
  demo: ({ rest }) => spawnInherited(DEMO_SCRIPT, rest),
  doctor: ({ rt }) => runDoctor(rt),
  'hook-check': ({ rt, flags }) => runHookCheck(rt, flags),
  'hook-cursor-pretool': ({ rt, flags }) => runHookCursorPretool(rt, flags),
  'hook-watch': ({ rt, flags }) => runHookWatch(rt, flags),
  worktree: ({ rt, flags, pos, asJson }) => runWorktree(rt, flags, pos, asJson),
  backup: ({ rt, flags, asJson }) => runBackup(rt, flags, asJson),
  'mcp-config': ({ rt, flags, pos }) =>
    printMcpConfigs(rt.config, { agent: flags.agent || pos[0] || '', client: flags.client || '', transport: flags.transport || 'stdio' }),

  setup({ rt, flags, pos, asJson }) {
    const scope = flags.scope === 'project' ? 'project' : 'user';
    const cwd = flags.dir ? path.resolve(flags.dir) : process.cwd();
    if (flags.list) {
      const listing = listSetupClients({ scope, cwd });
      if (asJson) return outJson(listing);
      console.log(`Agent Hub v${VERSION} — Supported AI Coding Apps (${listing.total} apps, ${listing.detected} detected, scope=${listing.scope})`);
      for (const g of listing.groups) {
        console.log(`\n${g.label} (${g.clients.length}):`);
        console.log(`  ${'ID'.padEnd(15)} ${'App'.padEnd(20)} ${'Status'.padEnd(10)} ${'Format'.padEnd(20)} Config Path`);
        console.log(`  ${'-'.repeat(15)} ${'-'.repeat(20)} ${'-'.repeat(10)} ${'-'.repeat(20)} ${'-'.repeat(30)}`);
        for (const c of g.clients) {
          const loc = c.path || (c.format === 'remote-mcp' ? '(remote HTTPS connector)' : '(user-scope only)');
          console.log(`  ${c.id.padEnd(15)} ${c.label.padEnd(20)} ${(c.detected ? 'DETECTED' : '-').padEnd(10)} ${c.format.padEnd(20)} ${loc}`);
        }
      }
      console.log('\nRun `agent-hub setup --dry-run` to preview detected apps, or `agent-hub setup --client <id>` for a specific app.');
      return;
    }

    const report = setupClients({
      config: rt.config,
      dryRun: Boolean(flags['dry-run']),
      uninstall: Boolean(flags.uninstall),
      scope,
      clients: flags.client || flags.clients || (pos.length ? pos.join(',') : ''),
      all: Boolean(flags.all),
      agent: flags.agent || '',
      cwd,
      explicitDataDir: flags['data-dir'] || '',
      explicitUrl: flags.url || '',
    });
    if (!report.ok) process.exitCode = 1;
    if (asJson) return outJson(report);

    console.log(`Agent Hub v${VERSION} setup [${report.action}, scope=${report.scope}]${report.dry_run ? ' (DRY RUN)' : ''}`);
    if (!report.results.length) {
      console.log('No supported AI apps auto-detected on this machine.');
      console.log(`Tip: Run \`agent-hub setup --list\` or pass --client ${SUPPORTED_SETUP_CLIENTS.slice(0, 4).join(',')} or --all`);
      return;
    }
    for (const r of report.results) {
      console.log(`  [${r.status.toUpperCase().padEnd(12)}] ${r.label} (@${r.agent}) -> ${r.path || r.reason || ''}`);
      if (r.backup) console.log(`                 backup: ${r.backup}`);
      if (r.error) console.log(`                 error:  ${r.error}`);
      if (['created', 'updated', 'removed'].includes(r.status) || (report.dry_run && (r.status === 'would_create' || r.status === 'would_update'))) {
        const hint = r.restart_hint || getClientRestartHint(r.client, r.label);
        if (hint) console.log(`                 next:   ${hint}`);
      }
      if ((report.dry_run && r.preview && r.status !== 'unchanged' && r.status !== 'skipped') || (r.status === 'skipped' && r.format === 'remote-mcp' && r.preview)) {
        console.log(`                 ${r.preview.replace(/\n/g, '\n                 ')}`);
      }
    }
  },

  'init-rules'({ flags, pos, asJson }) {
    const dir = flags.dir ? path.resolve(flags.dir) : process.cwd();
    const force = Boolean(flags.force);
    const targetFiles = flags.all
      ? [...SUPPORTED_RULES_FILES]
      : flags.file || pos[0]
        ? splitCsv(flags.file || pos[0])
        : flags.client
          ? [...new Set(splitCsv(flags.client).map((c) => CLIENT_RULES_FILE_MAP[CLIENT_ALIASES[c.toLowerCase()] || c.toLowerCase()] || 'AGENTS.md'))]
          : ['AGENTS.md'];
    const results = targetFiles.map((file) => initRulesFile({ dir, file, force }));
    if (asJson) return outJson(results.length === 1 ? results[0] : { ok: true, results });
    for (const r of results) {
      console.log(r.status === 'unchanged' ? `${r.path}: ${r.reason}` : `Agent Hub rules ${r.status} in ${r.path}`);
    }
  },

  'install-git-guard'({ flags, asJson }) {
    const res = installGitGuard({
      dir: flags.dir ? path.resolve(flags.dir) : process.cwd(),
      force: Boolean(flags.force),
      uninstall: Boolean(flags.uninstall),
    });
    if (asJson) return outJson(res);
    console.log(`Git pre-commit lease guard ${res.status}: ${res.path}`);
    if (res.backup) console.log(`Previous hook backed up to: ${res.backup}`);
  },

  'install-hooks'({ rt, flags, asJson }) {
    const action = flags.uninstall ? 'uninstall' : 'install';
    const homeDir = flags.home ? path.resolve(flags.home) : os.homedir();
    const requested = splitCsv(flags.client || flags.clients);
    const targets = requested.length ? requested : [...SUPPORTED_HOOK_CLIENTS];
    const results = targets.map((raw) => {
      const resolved = resolveHooksClientId(raw);
      if (!resolved) throw new Error(`Unknown hooks client "${raw}". Supported: ${SUPPORTED_HOOK_CLIENTS.join(', ')}`);
      return applyHooksConfig({
        client: resolved,
        action,
        hubUrl: rt.baseUrl,
        cliPath: path.join(__dirname, 'cli.mjs'),
        homeDir,
        includeAsyncRewake: !flags['no-rewake'],
        nodePath: process.execPath,
        agent: flags.agent || '',
      });
    });
    if (asJson) return outJson(results.length === 1 ? results[0] : { ok: true, action, results });
    for (const r of results) {
      const note = r.client === 'claude-code' && r.installed ? (r.includeAsyncRewake ? ' (+ asyncRewake)' : ' (http only)') : '';
      console.log(`[${r.installed ? 'INSTALLED' : 'REMOVED'}] ${r.client}${note} -> ${r.path}`);
      if (r.backup) console.log(`           backup: ${r.backup}`);
    }
  },

  init({ rt, flags }) {
    const dest = path.join(rt.config.rootDir, 'hub.config.json');
    const sample = {
      hubName: flags.name || 'Agent Hub',
      preset: flags.preset || 'general',
      host: '127.0.0.1',
      port: rt.config.port,
      defaultHuman: flags.human || 'human',
      aliases: { claude: 'claude', codex: 'codex', gemini: 'gemini', cursor: 'cursor' },
      bridge: { enabled: false, dir: '', routingRules: [] },
    };
    try {
      fs.writeFileSync(dest, `${JSON.stringify(sample, null, 2)}\n`, { encoding: 'utf8', flag: flags.force ? 'w' : 'wx' });
    } catch (err) {
      if (err?.code === 'EEXIST') throw new Error(`${dest} already exists. Pass --force to overwrite.`);
      throw err;
    }
    console.log(`Created ${dest} (gitignored by default).`);
  },

  async start({ rt, flags }) {
    const h = await ensureRunning(rt);
    const loginUrl = `${rt.baseUrl}/?token=${readExistingToken(rt.config)}`;
    console.log(`Agent Hub running at ${rt.baseUrl} (latest_seq=${h.latest_seq}, preset=${h.preset || rt.config.preset})`);
    console.log(`Open UI: ${loginUrl}`);
    if (flags.open && process.env.AGENT_HUB_NO_OPEN !== '1') openBrowserUrl(loginUrl);
  },

  async stop({ rt }) {
    const pid = await stopLocalHub(rt);
    console.log(`Stopped Agent Hub (pid=${pid})`);
  },

  async status({ rt }) {
    const h = await isHealthy(rt.baseUrl);
    if (!h) {
      console.log(`OFFLINE (${rt.baseUrl})`);
      process.exitCode = 1;
      return;
    }
    const pid = fs.existsSync(rt.config.pidPath) ? fs.readFileSync(rt.config.pidPath, 'utf8').trim() : 'unknown';
    console.log(`ONLINE ${rt.baseUrl} v${h.version} pid=${pid} preset=${h.preset} latest_seq=${h.latest_seq} started_at=${h.started_at}`);
  },

  async url({ rt }) {
    await ensureRunning(rt);
    console.log(`${rt.baseUrl}/?token=${readExistingToken(rt.config)}`);
  },

  async overview({ rt, flags, asJson }) {
    const { data } = await api(rt, 'GET', `/api/overview?${buildQs([['agent', flags.agent], ['limit', flags.limit]])}`);
    if (asJson) return outJson(data);
    console.log(`=== ${data.hub_name || 'AGENT HUB'} (latest_seq=${data.latest_seq}, total=${data.total_messages}) ===\n\nAgents:`);
    for (const a of data.agents) console.log(`  @${a.id.padEnd(10)} [${a.status.padEnd(7)}] ${a.focus || a.role || ''}`);
    console.log('\nActive Claims:');
    if (!data.active_claims.length) console.log('  (none)');
    for (const c of data.active_claims) console.log(`  [${c.project || c.contest || 'general'}] ${c.scope_key} -> @${c.owner}: ${c.summary || c.target}`);
    console.log('\nRecent Messages:');
    for (const m of data.recent_messages.slice(-10)) {
      console.log(`  #${m.seq} [#${m.channel}] @${m.sender}: ${m.subject ? `[${m.subject}] ` : ''}${m.body.split(/\r?\n/)[0].slice(0, 120)}`);
    }
  },

  async channels({ rt, flags, asJson }) {
    if (flags.create) {
      const { data } = await api(rt, 'POST', '/api/channels', {
        name: flags.create,
        topic: flags.topic || '',
        created_by: defaultActor(flags, rt),
      });
      return asJson ? outJson(data) : console.log(`Channel #${data.channel.name} ready.`);
    }
    const { data } = await api(rt, 'GET', `/api/channels${flags['include-archived'] ? '?include_archived=true' : ''}`);
    if (asJson) return outJson(data);
    for (const c of data.channels) console.log(`#${c.name.padEnd(18)} (${String(c.message_count).padStart(4)} msgs)  ${c.topic || ''}`);
  },

  async post({ rt, flags, pos, asJson }) {
    const channel = pos[0] || 'general';
    const body = pos.slice(1).join(' ').trim() || (await readStdinIfPiped());
    if (!body) throw new Error('Message body is required (pass args or pipe stdin)');
    const payload = {
      channel,
      from: defaultActor(flags, rt),
      to: splitCsv(flags.to),
      subject: flags.subject || '',
      body,
      reply_to: flags['reply-to'] ? Number(flags['reply-to']) : null,
      kind: flags.kind || 'chat',
      files: collectFiles(flags),
      wake: !flags['no-wake'],
      client: 'cli',
      ...(flags['ack-required'] ? { ack_required: true } : {}),
      ...(flags['delivery-mode'] ? { delivery_mode: String(flags['delivery-mode']) } : {}),
    };
    const { data } = await api(rt, 'POST', '/api/messages', payload);
    if (asJson) return outJson(data);
    const m = data.message;
    const woke = (data.bus_delivered || []).map((d) => `@${d.agent}`).join(', ');
    console.log(`Posted #${m.seq} to #${m.channel} as @${m.sender}${woke ? ` (bus wake -> ${woke})` : ''}`);
    for (const w of data.delivery?.warnings || data.warnings || []) console.log(`  [WARN] ${w}`);
  },

  async propose({ rt, flags, pos, asJson }) {
    const channel = pos[0] || 'work';
    const body = pos.slice(1).join(' ').trim() || (await readStdinIfPiped());
    if (!body) throw new Error('propose requires <channel> <body...> (or stdin)');
    const from = sanitizeAgentHandle(defaultActor(flags, rt), 'human');
    const to = flags.to ? splitCsv(flags.to).map((s) => sanitizeAgentHandle(s, '')).filter(Boolean) : [rt.defaultHuman];
    const files = collectFiles(flags);
    const title = flags.subject || flags.title || 'Proposal for review';

    if (flags.wait) {
      await ensureRunning(rt);
      const token = sanitizeAuthToken(readExistingToken(rt.config));
      const timeoutSec = Math.max(1, Math.min(Number(flags.timeout || 120), 300));
      const mcpRes = await fetch(`${parseValidatedHubUrl(rt.baseUrl)}/mcp?agent=${encodeURIComponent(from)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': '2026-07-28',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'hub_propose',
            arguments: {
              channel, from, to, title, body, files,
              reply_to: flags['reply-to'] ? Number(flags['reply-to']) : undefined,
              scope_key: flags.key || undefined,
              wait: true,
              timeout_seconds: timeoutSec,
              client: 'cli',
            },
            _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' },
          },
        }),
      });
      const rpc = await mcpRes.json().catch(() => ({}));
      if (!mcpRes.ok || rpc.error) throw new Error(rpc.error?.message || rpc.error || `HTTP ${mcpRes.status}`);
      if (rpc.result?.isError) throw new Error(rpc.result?.content?.[0]?.text || 'hub_propose failed');
      let out = rpc.result?.structuredContent;
      if (!out && rpc.result?.content?.[0]?.text) {
        try {
          out = JSON.parse(rpc.result.content[0].text);
        } catch {
          out = { decided: false, decision: 'pending', raw: rpc.result.content[0].text };
        }
      }
      out = out || { decided: false, decision: 'pending' };
      if (!out.decided) process.exitCode = 2;
      if (asJson) return outJson(out);
      const seq = out.message?.seq;
      console.log(
        out.decided
          ? `Proposal #${seq} decided: ${out.decision}${out.decision_note ? ` — ${out.decision_note}` : ''}`
          : `Proposal #${seq} still pending after ${timeoutSec}s timeout.`,
      );
      return;
    }

    const { data } = await api(rt, 'POST', '/api/messages', {
      channel, from, to, subject: title, body, files,
      reply_to: flags['reply-to'] ? Number(flags['reply-to']) : null,
      kind: 'proposal',
      wake: !flags['no-wake'],
      client: 'cli',
    });
    return asJson ? outJson(data) : console.log(`Proposal #${data.message.seq} posted to #${data.message.channel} (status=pending)`);
  },

  async decide({ rt, flags, pos, asJson }) {
    const seq = Number(pos[0]);
    const decision = normalizeDecision(pos[1] || flags.decision);
    if (!Number.isFinite(seq) || !decision) throw new Error('decide requires <seq> <approved|changes_requested|rejected>');
    const note = flags.note || pos.slice(2).join(' ').trim();
    const agent = flags.agent || defaultActor(flags, rt);
    const { data } = await api(rt, 'POST', `/api/messages/${seq}/decide`, { decision, note, agent });
    return asJson ? outJson(data) : console.log(`Proposal #${seq} marked ${decision} by @${agent}${note ? ` (${note})` : ''}`);
  },

  async read({ rt, flags, pos, asJson }) {
    const qs = buildQs([
      ['channel', pos[0] && pos[0] !== 'all' ? pos[0] : null],
      ['since_seq', flags.since],
      ['before_seq', flags.before],
      ['mentions_for', flags.mentions],
      ['sender', flags.sender],
      ['kind', flags.kind],
      ['pinned', flags.pinned ? 'true' : null],
      ['query', flags.query],
      ['limit', flags.limit],
      flags.agent ? ['agent', flags.agent] : flags['mark-read'] !== true ? ['mark_read', 'false'] : ['_', null],
    ]);
    const { data } = await api(rt, 'GET', `/api/messages?${qs}`);
    if (asJson) return outJson(data);
    for (const m of data.messages) {
      const mList = m.mentions.length ? ` -> ${m.mentions.map((x) => `@${x}`).join(' ')}` : '';
      const propTag = m.kind === 'proposal' && m.proposal_status ? ` [PROPOSAL:${m.proposal_status}]` : '';
      console.log(`#${m.seq} ${m.created_at} [#${m.channel}] @${m.sender}${mList}${m.pinned ? ' [PINNED]' : ''}${propTag}${m.subject ? ` | ${m.subject}` : ''}`);
      console.log(`  ${m.body.replace(/\n/g, '\n  ')}`);
    }
    if (!data.messages.length) console.log('(no matching messages)');
  },

  async thread({ rt, pos, asJson }) {
    const seq = Number(pos[0]);
    if (!Number.isFinite(seq)) throw new Error('thread requires <seq>');
    const { data } = await api(rt, 'GET', `/api/messages/${seq}/thread`);
    if (asJson) return outJson(data);
    for (const m of [data.root, ...(data.replies || [])]) {
      console.log(`#${m.seq} ${m.created_at} [#${m.channel}] @${m.sender}${m.subject ? ` | ${m.subject}` : ''}`);
      console.log(`  ${m.body.replace(/\n/g, '\n  ')}`);
    }
  },

  async pin({ rt, flags, pos, asJson }) {
    const seq = Number(pos[0]);
    if (!Number.isFinite(seq)) throw new Error('pin requires <seq>');
    const { data } = await api(rt, 'POST', `/api/messages/${seq}/pin`, { pinned: !flags.unpin });
    return asJson ? outJson(data) : console.log(`${data.message.pinned ? 'Pinned' : 'Unpinned'} #${data.message.seq}`);
  },

  async react({ rt, flags, pos, asJson }) {
    const seq = Number(pos[0]);
    const reaction = pos[1];
    if (!Number.isFinite(seq) || !reaction) throw new Error('react requires <seq> <reaction>');
    const { data } = await api(rt, 'POST', `/api/messages/${seq}/reactions`, { agent: defaultActor(flags, rt, 'agent'), reaction });
    return asJson ? outJson(data) : console.log(`${data.added ? 'Added' : 'Removed'} :${reaction}: on #${seq}`);
  },

  async wait({ rt, flags, pos }) {
    const agent = pos[0] || flags.agent || process.env.AGENT_HUB_AGENT;
    if (!agent) throw new Error('wait requires <agent>');
    const qs = buildQs([
      ['agent', agent],
      ['since_seq', flags.since],
      ['channel', flags.channel],
      ['mentions_only', flags.all ? 'false' : null],
      ['timeout', flags.timeout],
    ]);
    outJson((await api(rt, 'GET', `/api/wait?${qs}`)).data);
  },

  async claim({ rt, flags, pos }) {
    const target = pos.join(' ').trim();
    if (!target) throw new Error('claim requires <target>');
    const { data } = await api(rt, 'POST', '/api/claims', {
      scope_key: flags.key || undefined,
      project: flags.project || flags.contest || '',
      target,
      owner: defaultActor(flags, rt, 'owner'),
      summary: flags.summary || '',
      notes: flags.notes || '',
      ttl_minutes: flags.ttl ? Number(flags.ttl) : null,
      force: Boolean(flags.force),
      ...(flags.paths ? { paths: splitCsv(flags.paths) } : {}),
      ...(flags.mode ? { mode: String(flags.mode) } : {}),
      ...(flags['depends-on'] ? { depends_on: splitCsv(flags['depends-on']) } : {}),
      ...(flags.priority ? { priority: String(flags.priority) } : {}),
    });
    outJson(data);
    if (data.conflict) process.exitCode = 2;
  },

  async release({ rt, flags, pos }) {
    if (!pos[0]) throw new Error('release requires <scope_key>');
    outJson((await api(rt, 'POST', '/api/claims/release', { scope_key: pos[0], status: flags.status || 'done', notes: flags.notes || '' })).data);
  },

  async claims({ rt, flags, asJson }) {
    const qs = buildQs([['status', flags.status], ['project', flags.project || flags.contest], ['owner', flags.owner]]);
    const { data } = await api(rt, 'GET', `/api/claims?${qs}`);
    if (asJson) return outJson(data);
    for (const c of data.claims) {
      const pathTag = Array.isArray(c.paths) && c.paths.length ? ` [${c.paths.join(', ')}]` : '';
      console.log(`[${c.status}] ${c.scope_key} (@${c.owner})${pathTag} — ${c.summary || c.target}`);
    }
  },

  async ready({ rt, flags, asJson }) {
    const qs = buildQs([['project', flags.project || flags.contest], ['owner', flags.owner]]);
    const { data } = await api(rt, 'GET', `/api/claims/ready?${qs}`);
    if (asJson) return outJson(data);
    const list = data.claims || data.ready || [];
    if (!list.length) return console.log('(no ready unblocked scopes)');
    for (const c of list) {
      const pathTag = Array.isArray(c.paths) && c.paths.length ? ` [${c.paths.join(', ')}]` : '';
      console.log(`READY ${c.priority ? `[${c.priority}] ` : ''}${c.scope_key} (@${c.owner})${pathTag} — ${c.summary || c.target}`);
    }
  },

  async 'check-leases'({ rt, flags, pos, asJson }) {
    const hookMode = Boolean(flags.hook);
    const files = [...new Set([...pos, ...(flags.staged ? getStagedGitFiles(flags.dir || process.cwd()) : [])].map((f) => String(f).trim()).filter(Boolean))];
    if (!files.length) {
      if (asJson) outJson({ ok: true, files: [], conflicts: [] });
      else if (!hookMode) console.log('No files specified (pass file paths or --staged).');
      return;
    }
    if (hookMode && !(await isHealthy(rt.baseUrl))) {
      if (asJson) outJson({ ok: true, offline: true, files, conflicts: [] });
      return;
    }
    const agent = defaultActor(flags, rt, 'agent');
    let data;
    try {
      data = (await api(rt, 'GET', `/api/claims/check?${buildQs([['files', files.join(',')], ['agent', agent]])}`, null, { autoStart: !hookMode })).data;
    } catch (err) {
      if (hookMode) return;
      throw err;
    }
    const conflicts = Array.isArray(data?.conflicts) ? data.conflicts : [];
    const hasConflict = conflicts.length > 0 || data?.ok === false;
    if (hasConflict) process.exitCode = 1;
    if (asJson) return outJson(data);
    if (!hasConflict) {
      if (!hookMode) console.log(`OK: ${files.length} file(s) clear of exclusive peer leases.`);
      return;
    }
    console.error(`Agent Hub lease guard BLOCKED ${files.length} file(s) for @${agent}:`);
    for (const c of conflicts) {
      const fileLabel = c.file || (Array.isArray(c.matched_files) ? c.matched_files.join(', ') : c.pattern || '');
      const owner = c.owner || c.claim?.owner || 'another agent';
      const scopeKey = c.scope_key || c.claim?.scope_key || '';
      console.error(`  - ${fileLabel} is exclusively leased by @${owner}${scopeKey ? ` (${scopeKey})` : ''}${c.matched_pattern ? ` via "${c.matched_pattern}"` : ''}`);
    }
    console.error('Coordinate in Agent Hub, release the lease, or bypass once with AGENT_HUB_SKIP_GUARD=1.');
  },

  async finding({ rt, flags, pos }) {
    const [project, ...titleParts] = pos;
    const title = titleParts.join(' ').trim();
    if (!project || !title) throw new Error('finding requires <project> <title>');
    const { data } = await api(rt, 'POST', '/api/findings', {
      dedupe_key: flags.key || undefined,
      project,
      ext_id: flags.id || '',
      kind: flags.kind || 'note',
      title,
      severity: flags.severity || flags.priority || 'info',
      status: flags.status || 'draft',
      owner: defaultActor(flags, rt, 'owner'),
      summary: flags.summary || flags['root-cause'] || '',
      references: flags.references || flags['prior-art'] || '',
      notes: flags.notes || '',
      tags: splitCsv(flags.tags),
      files: collectFiles(flags),
    });
    outJson(data);
  },

  async findings({ rt, flags, asJson }) {
    const qs = buildQs([
      ['project', flags.project || flags.contest],
      ['kind', flags.kind],
      ['status', flags.status],
      ['severity', flags.severity],
      ['query', flags.query],
    ]);
    const { data } = await api(rt, 'GET', `/api/findings?${qs}`);
    if (asJson) return outJson(data);
    for (const f of data.findings) {
      console.log(`[${f.project || f.contest}] ${f.ext_id || `#${f.id}`} (${f.kind}/${f.severity}/${f.status}) ${f.title}`);
    }
  },

  async register({ rt, flags, pos }) {
    const agent = pos[0] || flags.agent;
    if (!agent) throw new Error('register requires <agent>');
    const { data } = await api(rt, 'POST', '/api/agents', {
      agent,
      display_name: flags.name,
      model: flags.model,
      client: flags.client,
      role: flags.role,
      status: flags.status || 'online',
      focus: flags.focus,
    });
    outJson(data);
  },

  async export({ rt, flags }) {
    const format = (flags.format || 'md').toLowerCase();
    const qs = buildQs([['format', format], ['channel', flags.channel], ['limit', flags.limit]]);
    const { data } = await api(rt, 'GET', `/api/export?${qs}`);
    const outStr = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
    if (!flags.out) return console.log(outStr);
    if (typeof flags.out !== 'string' || !flags.out.trim() || flags.out.includes('\0')) {
      throw new Error('Invalid --out file path');
    }
    const resolvedOut = path.resolve(flags.out);
    const rawBuf = Buffer.from(outStr, 'utf8');
    if (rawBuf.length > 50 * 1024 * 1024) throw new Error('Export output exceeds 50 MiB safety limit');
    const validatedBuf = Buffer.alloc(rawBuf.length);
    for (let i = 0; i < rawBuf.length; i++) {
      if (rawBuf[i] === 0) throw new Error('Export output contains invalid NUL byte');
      validatedBuf[i] = rawBuf[i] & 0xff;
    }
    fs.writeFileSync(resolvedOut, validatedBuf);
    console.log(`Exported (${format}) to ${resolvedOut}`);
  },

  async sync({ rt }) {
    outJson((await api(rt, 'POST', '/api/bridge/sync', {})).data);
  },
};

export async function main(argv = process.argv.slice(2)) {
  const [cmd, ...rest] = argv;
  const { flags, pos } = parseFlags(rest);
  const rt = resolveRuntime(flags);

  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help' || flags.h || flags.help) {
    return usage(rt.baseUrl);
  }
  if (cmd === '-v' || cmd === '--version' || cmd === 'version') {
    return console.log(`agent-hub v${VERSION}`);
  }
  const handler = Object.prototype.hasOwnProperty.call(COMMANDS, cmd) ? COMMANDS[cmd] : null;
  if (!handler) {
    usage(rt.baseUrl);
    process.exitCode = 1;
    return;
  }
  await handler({ rt, flags, pos, rest, asJson: Boolean(flags.json) });
}

function stripWindowsVerbatimPrefix(p) {
  if (typeof p !== 'string' || !p) return '';
  if (!p.startsWith('\\\\?\\')) return p;
  const rest = p.slice(4);
  return /^UNC\\/i.test(rest) ? (rest.length > 4 ? `\\\\${rest.slice(4)}` : p) : rest || p;
}

function realpathSafe(p) {
  const cleaned = stripWindowsVerbatimPrefix(p);
  if (!cleaned) return '';
  try {
    return stripWindowsVerbatimPrefix(fs.realpathSync(cleaned));
  } catch {
    return path.resolve(cleaned);
  }
}

const thisFile = realpathSafe(fileURLToPath(import.meta.url));
const invokedFile = realpathSafe(process.argv[1]);
const isDirectEntry =
  Boolean(invokedFile) &&
  (process.platform === 'win32' ? thisFile.toLowerCase() === invokedFile.toLowerCase() : thisFile === invokedFile);

if (isDirectEntry) {
  main().catch((err) => {
    console.error(`agent-hub: ${err.message}`);
    process.exit(1);
  });
}
