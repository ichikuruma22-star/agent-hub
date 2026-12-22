import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { URL, fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { buildAgentCard, buildAgentsDirectory, handleA2aRpc, handleA2aStream } from './a2a.mjs';
import {
  createAutomationEngine, deleteWorkspaceSkill, invalidateFileCache,
  listWorkspaceFiles, loadWorkspaceSkills, saveWorkspaceSkill, validateCron,
} from './automations.mjs';
import { AutoWakeEngine } from './auto-wake.mjs';
import { AgentBusBridge, TELEGRAM_TOKEN_KEY, TelegramBridge } from './bridge.mjs';
import { createBrowserCdpManager } from './browser-cdp.mjs';
import { createKeepAwake } from './keep-awake.mjs';
import { createPairingCodeStore, createRemoteTunnelManager } from './remote-tunnel.mjs';
import { createWebPushManager } from './web-push.mjs';
import { createComputerUseManager, verifyComputerAuditChain } from './computer-use.mjs';
import {
  VERSION, compareSemver, ensureDataDir, loadConfig, loadOrCreateToken, normalizeAgent,
  normalizeChannel, nowIso, parseAllowedOrigins, resolveDefaultDataDir, roomInstanceId, timingSafeTokenEqual,
} from './config.mjs';
import { createRoomStop, removeOwnedPidFile } from './room-stop.mjs';
import { exportTranscript } from './transcript.mjs';
import { DEFAULT_FILE_LEASE_TTL_MINUTES, HubDB, extractReplayCsp } from './db.mjs';
import {
  checkoutBranch, commitChanges, createCheckpoint, createPr, diffCheckpoint, discardFiles,
  execGit, getGitDiff, getGitStatus, getPrDraft, getPrFeedback, getPrStatus, listBranches,
  listCheckpoints, listGitHubIssues, listGitHubPrs, parsePorcelainV2Z, pullBranch,
  pushBranch, resolveGitRoot, rewindToCheckpoint, stageFiles, unstageFiles,
} from './git.mjs';
import { MAX_SCREENSHOTS, MAX_SCREENSHOT_BYTES, MAX_GALLERY_BYTES } from './public/assets/chat-images.js';
import { desktopInventoryFile, readDesktopClients } from './desktop-clients.mjs';
import {
  checkRemoteGitHead, detectSelfUpdateMode, performGitSelfUpdate,
  prepareInstallerSelfUpdate, scheduleSelfRestart,
} from './self-update.mjs';
import {
  SUPPORTED_HOOK_CLIENTS, SUPPORTED_SETUP_CLIENTS, applyHooksConfig, buildClientDefinitions,
  getClientRestartHint, getHooksStatus, isClientConfigured, listSetupClients,
  resolveHooksClientId, resolveSetupClientId, setupClients,
} from './setup-clients.mjs';
import {
  LATEST_MCP_VERSION, MCP_TOOLS, SUPPORTED_MCP_VERSIONS, createMcpTraceBuffer,
  executeTool, handleMcpRpc, mcpCaller, stripVisualHtmlFromMessage,
} from './mcp-core.mjs';
import { discoverWorkspaceRepos, initProjectConfig, loadProjectConfig, resolveWorkspaceRepo } from './project-config.mjs';
import { Keychain, KEY_NAME_RE } from './runners/keychain.mjs';
import { createRamGuard, normalizeRamMode, RAM_MODES } from './ram-guard.mjs';
import { prepareHandoff, RunnerManager } from './runners/manager.mjs';
import { prReviewMessage } from './public/assets/pr-review.js';
import { ONBOARDING_STARTERS } from './public/assets/starters.js';
import { ACP_PRESETS, CLI_PRESETS, MODEL_PRESETS } from './runners/presets.mjs';
import { redactSecrets } from './runners/schema.mjs';
import { isInsideDir } from './runners/workspace.mjs';
import { isOwnerEvent, roomOfEvent, teammateView } from './teammate-view.mjs';
import { createTerminalManager, detectPresets } from './terminal.mjs';
import {
  createWorktree, detectWorktreeKey, getWorktreeDiff, listWorktrees, mergeWorktree, normalizeWorktreeKey,
  pruneCleanWorktrees, removeWorktree,
} from './worktrees.mjs';
import { WEBHOOK_TOKEN_KEY, sendWebhookNotification, validateWebhookConfigInput } from './notify.mjs';

export { compareSemver };

const CHATGPT_ORIGINS = Object.freeze(['https://chatgpt.com', 'https://chat.openai.com']);
const AUDIT_GENESIS_HASH = '0'.repeat(64);
const AUDIT_SHA256_RE = /^[0-9a-f]{64}$/;
const ABOUT_LINKS = Object.freeze({
  repo: 'https://github.com/ichikuruma22-star/agent-hub',
  releases: 'https://github.com/ichikuruma22-star/agent-hub/releases',
  docs: 'https://ichikuruma22-star.github.io/agent-hub/',
});
const GITHUB_RELEASES_LATEST_API = 'https://api.github.com/repos/ichikuruma22-star/agent-hub/releases/latest';
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MCP_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const PATH_DIR_CACHE_TTL_MS = 30_000;
const WIN_CMD_UNSAFE_RE = /[&|<>^%!\r\n"]/;
const pathDirCache = new Map(); // dir -> { at, entries: Map<lowerName, actualName> }

const gotoFlag = (f, l) => (l ? ['--goto', `${f}:${l}`] : [f]);
const gotoColon = (f, l) => (l ? [`${f}:${l}`] : [f]);
const ALLOWED_EDITORS = [
  { id: 'cursor', bins: ['cursor'], exeNames: ['Cursor.exe'], gotoArgs: gotoFlag },
  { id: 'antigravity', bins: ['antigravity', 'agy'], exeNames: ['Antigravity.exe'], gotoArgs: gotoFlag },
  { id: 'code', bins: ['code'], exeNames: ['Code.exe'], gotoArgs: gotoFlag },
  { id: 'code-insiders', bins: ['code-insiders'], exeNames: ['Code - Insiders.exe'], gotoArgs: gotoFlag },
  { id: 'windsurf', bins: ['windsurf'], exeNames: ['Windsurf.exe'], gotoArgs: gotoFlag },
  { id: 'zed', bins: ['zed'], exeNames: ['zed.exe', 'Zed.exe'], gotoArgs: gotoColon },
  { id: 'subl', bins: ['subl'], exeNames: ['subl.exe', 'sublime_text.exe'], gotoArgs: gotoColon },
  { id: 'codium', bins: ['codium'], exeNames: ['VSCodium.exe'], gotoArgs: gotoFlag },
];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon',
};
const COMPRESSIBLE_STATIC_EXTS = new Set(['.html', '.css', '.js', '.mjs', '.svg', '.json', '.webmanifest']);
const STATIC_GZIP_MIN_BYTES = 1024;
const STATIC_CACHE_MAX_ENTRIES = 128;

const BASE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

const STRICT_HTML_CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self'", "connect-src 'self'",
  "img-src 'self' data:", "font-src 'self'", "manifest-src 'self'", "worker-src 'self'",
  "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function validateStrictHttpsOrigin(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 255 || trimmed.includes('*')) return null;
  let u;
  try { u = new URL(trimmed); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return null;
  if ((u.pathname && u.pathname !== '/') || !u.hostname || u.origin !== trimmed) return null;
  return u.origin;
}

function detectLanUrls(portNum, netIfacesFn = os.networkInterfaces) {
  const urls = [];
  const seen = new Set();
  let ifaces = {};
  try { ifaces = netIfacesFn() || {}; } catch { ifaces = {}; }
  for (const list of Object.values(ifaces)) {
    if (!Array.isArray(list)) continue;
    for (const info of list) {
      if (!info || info.internal || (info.family !== 'IPv4' && info.family !== 4)) continue;
      const ip = String(info.address || '').trim();
      if (!ip || ip === '127.0.0.1' || ip.startsWith('169.254.')) continue;
      const candidate = `http://${ip}:${portNum}`;
      if (!seen.has(candidate)) {
        seen.add(candidate);
        urls.push(candidate);
      }
    }
  }
  return urls;
}

function detectTailscaleStatus(execFileFn = execFile) {
  const fail = (installed = false) => ({ installed, running: false, dnsName: null, httpsUrl: null, ip: null });
  return new Promise((resolve) => {
    try {
      execFileFn(
        'tailscale',
        ['status', '--json'],
        { shell: false, windowsHide: true, timeout: 2000, maxBuffer: 1024 * 1024 },
        (err, stdout) => {
          if (err) return resolve(fail(err.code !== 'ENOENT'));
          try {
            const parsed = JSON.parse(String(stdout || '{}'));
            const rawDns = typeof parsed?.Self?.DNSName === 'string' ? parsed.Self.DNSName.trim() : '';
            const dnsName = rawDns.replace(/\.+$/, '') || null;
            const ipList = Array.isArray(parsed?.Self?.TailscaleIPs) ? parsed.Self.TailscaleIPs : [];
            const ip = typeof ipList[0] === 'string' && ipList[0].trim() ? ipList[0].trim() : null;
            const state = String(parsed?.BackendState || '');
            const running =
              state === 'Running' ||
              (!['Stopped', 'NeedsLogin', 'NoState'].includes(state) && Boolean(parsed?.Self?.Online || dnsName));
            resolve({ installed: true, running, dnsName, httpsUrl: dnsName ? `https://${dnsName}` : null, ip });
          } catch {
            resolve(fail(true));
          }
        },
      );
    } catch {
      resolve(fail(false));
    }
  });
}

function hashAuditEntry(prevHash, canonicalPayload) {
  return crypto.createHash('sha256').update(`${prevHash}\n${JSON.stringify(canonicalPayload)}`).digest('hex');
}

export function buildAuditChainJsonl(
  messages = [],
  { hubName = 'Agent Hub', workspaceId = 'all', exportedAt = nowIso(), redact = true } = {},
) {
  const list = Array.isArray(messages) ? messages : [];
  const lines = [];
  let prevHash = AUDIT_GENESIS_HASH;
  for (let index = 0; index < list.length; index++) {
    const m = list[index] || {};
    const [rawSubject, rawBody] = [String(m.subject ?? ''), String(m.body ?? '')];
    const canonicalPayload = {
      type: 'message', index, seq: m.seq ?? null,
      channel: String(m.channel || 'general'), timestamp: String(m.created_at || m.timestamp || ''),
      sender: String(m.sender || ''), kind: String(m.kind || 'chat'),
      subject: redact !== false ? redactSecrets(rawSubject) : rawSubject,
      body: redact !== false ? redactSecrets(rawBody) : rawBody,
    };
    const entryHash = hashAuditEntry(prevHash, canonicalPayload);
    lines.push(JSON.stringify({ ...canonicalPayload, prev_hash: prevHash, entry_hash: entryHash }));
    prevHash = entryHash;
  }
  lines.push(JSON.stringify({
    type: 'audit_manifest', version: 1, hub_name: String(hubName || 'Agent Hub'),
    workspace_id: String(workspaceId || 'all'), entries: list.length, root_hash: prevHash, exported_at: String(exportedAt || nowIso()),
  }));
  return `${lines.join('\n')}\n`;
}

export function verifyAuditChainJsonl(jsonlText) {
  const fail = (error, entries = 0) => ({ ok: false, entries, root_hash: null, error });
  if (typeof jsonlText !== 'string' || !jsonlText.trim()) return fail('Audit log is empty');
  const rawLines = jsonlText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!rawLines.length) return fail('Audit log has no records');

  const records = [];
  for (let i = 0; i < rawLines.length; i++) {
    try {
      const parsed = JSON.parse(rawLines[i]);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fail(`Line ${i + 1} is not a JSON object`);
      records.push(parsed);
    } catch { return fail(`Malformed JSON on line ${i + 1}`); }
  }
  const manifest = records[records.length - 1];
  if (manifest.type !== 'audit_manifest' || manifest.version !== 1) return fail('Missing or unsupported audit_manifest trailer');

  const msgCount = records.length - 1;
  let prevHash = AUDIT_GENESIS_HASH;
  for (let index = 0; index < msgCount; index++) {
    const rec = records[index];
    if (rec.type !== 'message') return fail(`Unexpected record type at index ${index}`, index);
    if (rec.index !== index) return fail(`Index mismatch at line ${index + 1}: expected ${index}, got ${rec.index}`, index);
    if (typeof rec.prev_hash !== 'string' || rec.prev_hash !== prevHash) {
      return fail(`Hash chain broken (prev_hash mismatch) at index ${index}`, index);
    }
    if (typeof rec.entry_hash !== 'string' || !AUDIT_SHA256_RE.test(rec.entry_hash)) return fail(`Invalid entry_hash at index ${index}`, index);
    const expectedHash = hashAuditEntry(prevHash, {
      type: 'message', index: rec.index, seq: rec.seq ?? null,
      channel: String(rec.channel ?? ''), timestamp: String(rec.timestamp ?? ''),
      sender: String(rec.sender ?? ''), kind: String(rec.kind ?? ''),
      subject: String(rec.subject ?? ''), body: String(rec.body ?? ''),
    });
    if (!timingSafeTokenEqual(rec.entry_hash, expectedHash)) return fail(`Tamper detected (entry_hash mismatch) at index ${index}`, index);
    prevHash = expectedHash;
  }
  if (manifest.entries !== msgCount) return fail(`Manifest entries count mismatch: expected ${msgCount}, got ${manifest.entries}`, msgCount);
  if (typeof manifest.root_hash !== 'string' || !timingSafeTokenEqual(manifest.root_hash, prevHash)) return fail('Manifest root_hash mismatch', msgCount);
  return { ok: true, entries: msgCount, root_hash: prevHash };
}

function readCachedPathDir(dir) {
  const now = Date.now();
  const cached = pathDirCache.get(dir);
  if (cached && now - cached.at < PATH_DIR_CACHE_TTL_MS) return cached.entries;
  const entries = new Map();
  try {
    for (const name of fs.readdirSync(dir)) entries.set(name.toLowerCase(), name);
  } catch { /* ignore unreadable PATH entry */ }
  pathDirCache.set(dir, { at: now, entries });
  return entries;
}

function isRegularFile(filePath) {
  try { return fs.statSync(filePath).isFile(); } catch { return false; }
}

function resolveEditorExecutable(candidatePath, spec, platform = process.platform) {
  if (platform !== 'win32' || /\.(exe|com)$/i.test(candidatePath)) {
    return { file: candidatePath, prefixArgs: [] };
  }
  // On Windows, never select extensionless POSIX bash shims (they fail with ENOENT under shell: false).
  if (!/\.(cmd|bat)$/i.test(candidatePath)) return null;
  const dir = path.dirname(candidatePath);
  const searchDirs = [...new Set([dir, path.resolve(dir, '..'), path.resolve(dir, '..', '..'), path.resolve(dir, '..', '..', '..')])];
  for (const exeName of spec.exeNames || []) {
    for (const candidateDir of searchDirs) {
      const exePath = path.join(candidateDir, exeName);
      if (isRegularFile(exePath)) return { file: exePath, prefixArgs: [] };
    }
  }
  try {
    const shim = fs.readFileSync(candidatePath, 'utf8');
    const exeMatch = /"%(?:~?dp0|dp0)%[\\/]([^"]+?\.(?:exe|com))"/i.exec(shim);
    if (exeMatch && isRegularFile(path.resolve(dir, exeMatch[1]))) {
      return { file: path.resolve(dir, exeMatch[1]), prefixArgs: [] };
    }
    const jsMatch = /"%(?:~?dp0|dp0)%[\\/]([^"]+?\.(?:m?js|cjs))"/i.exec(shim);
    if (jsMatch && isRegularFile(path.resolve(dir, jsMatch[1]))) {
      return { file: process.execPath, prefixArgs: [path.resolve(dir, jsMatch[1])] };
    }
  } catch { /* ignore */ }
  // Fallback: invoke the .cmd/.bat shim via cmd.exe /d /c call (validated against metacharacters before spawn).
  return { file: process.env.ComSpec || 'cmd.exe', prefixArgs: ['/d', '/c', 'call', candidatePath], viaCmd: true };
}

function detectInstalledEditors(env = process.env, platform = process.platform) {
  const dirs = [...new Set(String(env.PATH || env.Path || '').split(path.delimiter).map((d) => d.trim()).filter(Boolean))];
  const dirMaps = dirs.map((dir) => ({ dir, entries: readCachedPathDir(dir) }));
  // On Windows, NEVER select extensionless POSIX bash shims (ext === '').
  const exts = platform === 'win32' ? ['.exe', '.com', '.cmd', '.bat'] : [''];
  const found = [];
  for (const spec of ALLOWED_EDITORS) {
    let hit = null;
    outer: for (const bin of spec.bins) {
      for (const ext of exts) {
        const needle = `${bin}${ext}`.toLowerCase();
        for (const { dir, entries } of dirMaps) {
          const actual = entries.get(needle);
          if (!actual) continue;
          const resolved = resolveEditorExecutable(path.join(dir, actual), spec, platform);
          if (resolved) {
            hit = { id: spec.id, ...resolved, gotoArgs: spec.gotoArgs };
            break outer;
          }
        }
      }
    }
    if (hit) found.push(hit);
  }
  return found;
}

function isPathInsideRoot(targetPath, rootPath) {
  const normTarget = process.platform === 'win32' ? targetPath.toLowerCase() : targetPath;
  const normRoot = (process.platform === 'win32' ? rootPath.toLowerCase() : rootPath).replace(/[\\/]+$/, '');
  return normTarget === normRoot || normTarget.startsWith(`${normRoot}${path.sep}`);
}

function matchesIfNoneMatch(headerVal, etag) {
  const inm = String(headerVal || '').trim();
  if (!inm) return false;
  if (inm === '*') return true;
  const target = etag.replace(/^W\//, '');
  return inm.split(',').some((part) => part.trim().replace(/^W\//, '') === target);
}

function acceptsGzip(req) {
  const ae = String(req.headers['accept-encoding'] || '').toLowerCase();
  if (!ae) return false;
  for (const part of ae.split(',')) {
    const [coding, ...params] = part.trim().split(';');
    if (coding.trim() !== 'gzip') continue;
    const qParam = params.find((p) => p.trim().startsWith('q='));
    if (qParam) {
      const q = Number.parseFloat(qParam.trim().slice(2));
      if (!Number.isNaN(q) && q <= 0) return false;
    }
    return true;
  }
  return false;
}

function createResilientKeychain(dataDir, token) {
  const primary = new Keychain();
  const vaultPath = path.join(dataDir, 'secrets.vault.json');
  const encKey = crypto.createHash('sha256').update(`agent-hub-vault-v1:${String(token || '')}`).digest();
  const cache = new Map();
  const missingCache = new Map();
  let usingFallback = false;

  const readVault = () => {
    try {
      const parsed = JSON.parse(fs.readFileSync(vaultPath, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch { return {}; }
  };
  const writeVault = (entries) => {
    fs.mkdirSync(path.dirname(vaultPath), { recursive: true });
    const tmp = `${vaultPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(entries, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(tmp, 0o600); } catch { /* chmod unsupported on Windows */ }
    fs.renameSync(tmp, vaultPath);
  };
  const encryptVal = (plain) => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', encKey, iv);
    const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
    return { v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ct: ct.toString('base64') };
  };
  const decryptVal = (rec) => {
    if (!rec || typeof rec !== 'object' || !rec.iv || !rec.tag || !rec.ct) return null;
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', encKey, Buffer.from(rec.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(rec.tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(rec.ct, 'base64')), decipher.final()]).toString('utf8');
    } catch { return null; }
  };
  const validateKeyInput = (name, secret) => {
    if (!KEY_NAME_RE.test(name)) throw new Error('key names use a-z, 0-9, ., - and _ (up to 64)');
    const value = String(secret ?? '');
    if (!value.trim()) throw new Error('the key is empty');
    if (value.length > 8192) throw new Error('the key is too long');
    return value;
  };
  const removeVaultEntry = (name) => {
    if (!fs.existsSync(vaultPath)) return false;
    const v = readVault();
    if (!Object.prototype.hasOwnProperty.call(v, name)) return false;
    delete v[name];
    writeVault(v);
    return true;
  };
  const cacheSet = (name, value) => {
    missingCache.delete(name);
    cache.set(name, value);
    return value;
  };
  const afterPrimarySet = (name, value) => { cacheSet(name, value); removeVaultEntry(name); return true; };
  const saveToVault = (name, value) => {
    usingFallback = true;
    const v = readVault();
    v[name] = encryptVal(value);
    writeVault(v);
    cacheSet(name, value);
    return true;
  };
  const getCached = (name) => {
    if (!KEY_NAME_RE.test(name)) return { done: true, value: null };
    if (cache.has(name)) return { done: true, value: cache.get(name) };
    const missedAt = missingCache.get(name);
    return missedAt && Date.now() - missedAt < 30_000 ? { done: true, value: null } : { done: false, value: null };
  };
  const resolveGetResult = (name, primaryVal) => {
    if (primaryVal != null) return cacheSet(name, primaryVal);
    const v = readVault();
    const dec = Object.prototype.hasOwnProperty.call(v, name) ? decryptVal(v[name]) : null;
    if (dec != null) { usingFallback = true; return cacheSet(name, dec); }
    missingCache.set(name, Date.now());
    return null;
  };
  const prepDelete = (name) => {
    cache.delete(name);
    missingCache.set(name, Date.now());
    return KEY_NAME_RE.test(name);
  };

  return {
    get storeName() { return usingFallback ? 'Local Encrypted Vault (0600 fallback)' : primary.storeName; },
    set(name, secret) {
      const value = validateKeyInput(name, secret);
      try { primary.set(name, value); return afterPrimarySet(name, value); } catch { return saveToVault(name, value); }
    },
    async setAsync(name, secret) {
      const value = validateKeyInput(name, secret);
      try {
        if (typeof primary.setAsync === 'function') await primary.setAsync(name, value);
        else primary.set(name, value);
        return afterPrimarySet(name, value);
      } catch { return saveToVault(name, value); }
    },
    get(name) {
      const cached = getCached(name);
      if (cached.done) return cached.value;
      let val = null;
      try { val = primary.get(name); } catch { usingFallback = true; }
      return resolveGetResult(name, val);
    },
    async getAsync(name) {
      const cached = getCached(name);
      if (cached.done) return cached.value;
      let val = null;
      try { val = typeof primary.getAsync === 'function' ? await primary.getAsync(name) : primary.get(name); } catch { usingFallback = true; }
      return resolveGetResult(name, val);
    },
    delete(name) {
      if (!prepDelete(name)) return false;
      let removed = false;
      try { if (primary.delete(name)) removed = true; } catch { /* ignore */ }
      return removeVaultEntry(name) || removed;
    },
    async deleteAsync(name) {
      if (!prepDelete(name)) return false;
      let removed = false;
      try {
        if (typeof primary.deleteAsync === 'function' ? await primary.deleteAsync(name) : primary.delete(name)) removed = true;
      } catch { /* ignore */ }
      return removeVaultEntry(name) || removed;
    },
  };
}

function decodeScreenshot(base64) {
  if (typeof base64 !== 'string' || !base64.length) throw new HttpError(400, 'Missing screenshot data');
  if (base64.length > 4 * Math.ceil(MAX_SCREENSHOT_BYTES / 3)) throw new HttpError(413, 'Screenshot exceeds 8 MB');
  const image = Buffer.from(base64, 'base64');
  if (image.length > MAX_SCREENSHOT_BYTES) throw new HttpError(413, 'Screenshot exceeds 8 MB');
  if (image.toString('base64') !== base64) throw new HttpError(400, 'Invalid screenshot data');
  if (image.length >= 45 && image.readUInt32BE(0) === 0x89504e47 && image.readUInt32BE(4) === 0x0d0a1a0a &&
      image.toString('ascii', 12, 16) === 'IHDR' && image.toString('ascii', image.length - 8, image.length - 4) === 'IEND') {
    return { mime: 'image/png', image };
  }
  if (image.length >= 4 && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff && image.readUInt16BE(image.length - 2) === 0xffd9) {
    return { mime: 'image/jpeg', image };
  }
  if (image.length >= 26 && ['GIF87a', 'GIF89a'].includes(image.toString('latin1', 0, 6)) &&
      image.readUInt16LE(6) > 0 && image.readUInt16LE(8) > 0 && image.at(-1) === 0x3b) {
    return { mime: 'image/gif', image };
  }
  if (image.length >= 24 && image.toString('latin1', 0, 4) === 'RIFF' &&
      image.readUInt32LE(4) === image.length - 8 && image.toString('latin1', 8, 12) === 'WEBP' &&
      ['VP8 ', 'VP8L', 'VP8X'].includes(image.toString('latin1', 12, 16)) &&
      image.readUInt32LE(16) > 0 && image.readUInt32LE(16) <= image.length - 20) {
    return { mime: 'image/webp', image };
  }
  throw new HttpError(400, 'Choose a PNG, JPEG, GIF or WebP image');
}

function parseCookies(header) {
  const out = new Map();
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    const rawVal = part.slice(idx + 1).trim();
    try { out.set(key, decodeURIComponent(rawVal)); } catch { out.set(key, rawVal); }
  }
  return out;
}

function readJsonBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let failed = false;
    req.on('data', (chunk) => {
      if (failed) return;
      total += chunk.length;
      if (total > limit) {
        failed = true;
        reject(new HttpError(413, 'Request body too large'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (failed) return;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object') {
          return reject(new HttpError(400, 'JSON payload must be an object or array'));
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, 'Invalid JSON payload'));
      }
    });
    req.on('error', (err) => { if (!failed) reject(err); });
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  if (res.writableEnded) return;
  const payload = Buffer.from(JSON.stringify(data), 'utf8');
  res.writeHead(status, {
    ...BASE_SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8', extraHeaders = {}) {
  if (res.writableEnded) return;
  res.writeHead(status, {
    ...BASE_SECURITY_HEADERS,
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(text);
}

const UI_BUILD_HASH_CACHE = new Map(); // publicDir -> { key, hash }
const WORKTREE_NEEDS_YOU_CACHE = new Map(); // repoHint -> { stamp, rows, check }

function findGitDirUpward(startDir) {
  let cur = path.resolve(startDir);
  for (let depth = 0; depth < 32; depth++) {
    const candidate = path.join(cur, '.git');
    try {
      const m = /^gitdir:\s*(.+)$/im.exec(fs.readFileSync(candidate, 'utf8'));
      return m ? path.resolve(cur, m[1].trim()) : candidate;
    } catch (err) {
      if (err?.code === 'EISDIR') return candidate;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function statMtime(p, missing = '0') {
  try {
    const st = fs.statSync(p);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return missing;
  }
}

function computeGitWorktreeStamp(gitDir, dataDir) {
  let commonDir = gitDir;
  try {
    const cd = fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim();
    if (cd) commonDir = path.resolve(gitDir, cd);
  } catch { /* main git directory has no commondir file */ }
  const parts = [
    path.join(gitDir, 'HEAD'), path.join(commonDir, 'HEAD'), path.join(commonDir, 'packed-refs'),
    path.join(commonDir, 'logs', 'HEAD'), path.join(commonDir, 'refs', 'heads'),
  ].map((p) => statMtime(p));
  const wtRoot = path.join(commonDir, 'worktrees');
  try {
    const entries = fs.readdirSync(wtRoot).sort();
    parts.push(`wt:${entries.length}`);
    for (const name of entries) {
      const wtDir = path.join(wtRoot, name);
      parts.push(statMtime(path.join(wtDir, 'HEAD')), statMtime(path.join(wtDir, 'logs', 'HEAD')));
    }
  } catch {
    parts.push('wt:0');
  }
  if (dataDir) parts.push(statMtime(path.join(dataDir, 'runners')));
  return parts.join('|');
}

/**
 * Linked worktrees holding work nobody merged. Ones the hub created count from their first uncommitted change.
 * Listing spawns several git processes, so the result is kept until a commit moves the stamp or an agent finishes.
 * The inbox does not wait for a new check: it gets the last known rows, and `onChange` runs when they turn out to be outdated.
 */
async function listWorktreesToReview(repoHint, gitDir, opts, { refresh = false, onChange } = {}) {
  const key = `${repoHint}\0${opts.dataDir || ''}`;
  const stamp = computeGitWorktreeStamp(gitDir, opts.dataDir);
  let entry = WORKTREE_NEEDS_YOU_CACHE.get(key);
  if (!entry) {
    if (WORKTREE_NEEDS_YOU_CACHE.size > 32) WORKTREE_NEEDS_YOU_CACHE.clear();
    entry = { stamp, rows: null, check: null };
    WORKTREE_NEEDS_YOU_CACHE.set(key, entry);
  }
  if (refresh || !entry.check || entry.stamp !== stamp) {
    const check = listWorktrees(repoHint, opts).then(({ worktrees }) => {
      const rows = worktrees.filter((wt) => !wt.is_main && (wt.ahead > 0 || (wt.managed && wt.dirty_count > 0)));
      if (entry.check !== check) return rows; // a newer check has the last word
      const outdated = entry.rows && JSON.stringify(entry.rows) !== JSON.stringify(rows);
      entry.rows = rows;
      if (outdated) onChange?.();
      return rows;
    }).catch(() => {
      if (entry.check === check) entry.check = null;
      return entry.rows || [];
    });
    Object.assign(entry, { stamp, check });
  }
  return refresh || !entry.rows ? entry.check : entry.rows;
}

function computeUiBuildHashCached(publicDir) {
  const rels = ['index.html', 'assets/app.js', 'assets/app.css'];
  const key = [String(VERSION), ...rels.map((rel) => statMtime(path.join(publicDir, rel), 'missing'))].join('|');
  const cached = UI_BUILD_HASH_CACHE.get(publicDir);
  if (cached && cached.key === key) return cached.hash;
  const h = crypto.createHash('sha256').update(String(VERSION));
  for (const rel of rels) {
    try { h.update('\0').update(fs.readFileSync(path.join(publicDir, rel))); } catch { /* ignore missing fixture asset */ }
  }
  const hash = h.digest('hex').slice(0, 12);
  if (UI_BUILD_HASH_CACHE.size > 32) UI_BUILD_HASH_CACHE.clear();
  UI_BUILD_HASH_CACHE.set(publicDir, { key, hash });
  return hash;
}

function cleanWorkspaceId(raw, fallback = null) {
  const s = raw != null ? String(raw).trim().toLowerCase() : '';
  return s && s !== 'all' ? s : fallback;
}

function isLoopbackHost(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1';
}

function isLoopbackRemoteIp(remoteAddress) {
  const ip = String(remoteAddress || '').trim().toLowerCase();
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

const LOOPBACK_HOST_HEADER_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;

const DESKTOP_CLIENT_INVENTORY_MAP = Object.freeze({
  'claude code cli': 'claude', 'claude code': 'claude', 'claude desktop': 'claude-desktop',
  'codex cli': 'codex', 'codex desktop': 'codex', 'gemini cli': 'gemini-cli',
  cursor: 'cursor', antigravity: 'antigravity', windsurf: 'windsurf',
  'vs code': 'vscode', 'visual studio code': 'vscode', 'lm studio': 'lmstudio',
  zed: 'zed', 'zed editor': 'zed', 'trae ide': 'trae', trae: 'trae', 'trae cn': 'trae-cn',
  'warp terminal': 'warp', warp: 'warp',
});

const UNDELIVERED_REASON_TEXT = Object.freeze({
  channel_roster_blocked: 'not allowed in this channel roster',
  auth_paused: 'paused after login/auth error',
  budget_paused: 'paused after hitting budget cap',
  runners_paused: 'managed runners are paused',
  runner_disabled: 'managed runner is disabled',
  auto_wake_disabled: 'Auto-Wake is disabled',
  external_app_protected: 'registered as an external MCP app (click Wake to run CLI instead)',
  circuit_open: 'Auto-Wake circuit breaker is open after repeated failures',
  max_hops_reached: 'agent-to-agent hop limit reached',
  channel_not_configured: 'runner is not listening to this channel',
  wake_disabled: 'posted with wake=false',
  rate_limited: 'rate-limited (too many runs per minute)',
  queue_full: 'queue is full',
  agent_removed: 'agent was removed',
  channel_excluded: 'channel is excluded for this agent',
  unknown_agent: 'no matching agent found',
});

export function createHubServer(options = {}) {
  const config = loadConfig(options);
  if (options.rootDir) config.rootDir = path.resolve(options.rootDir);
  if (options.publicDir) config.publicDir = path.resolve(options.publicDir);
  ensureDataDir(config.dataDir);
  // Runner recovery changes persistent state before listen(). Hold a separate SQLite
  // writer lock for the server lifetime so normal writes to hub.sqlite stay independent.
  // The OS releases it on process exit, including crashes. Never unlink the lock file.
  const roomLock = new DatabaseSync(path.join(config.dataDir, 'hub.owner.sqlite'));
  try {
    // On restart the old listener can be gone while its database is still
    // closing. Only a standalone process can wait without blocking the
    // previous server's event loop. Recovery still requires the writer lock.
    if (options.waitForRoom === true) roomLock.exec('PRAGMA busy_timeout = 1500');
    roomLock.exec('BEGIN IMMEDIATE');
  } catch (err) {
    roomLock.close();
    if (err.errcode === 5) { // SQLITE_BUSY
      const busy = new Error('Agent Hub room is already in use by another server.', { cause: err });
      busy.code = 'ROOM_IN_USE';
      throw busy;
    }
    throw err;
  }
  try {
    return createOwnedHubServer(options, config, roomLock);
  } catch (err) {
    roomLock.close();
    throw err;
  }
}

function createOwnedHubServer(options, config, roomLock) {
  const isBundledRuntime =
    !options.rootDir &&
    !fs.existsSync(path.join(config.rootDir, '.git')) &&
    !isPathInsideRoot(path.resolve(config.dataDir), path.resolve(config.rootDir));
  const host = config.host;
  // 0.0.0.0 is where the hub listens, not an address that an app on this computer can open.
  const localHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  const port = config.port;
  const db = new HubDB(config.dbPath, {
    aliases: config.aliases,
    defaultHuman: config.defaultHuman,
    presence: config.presence,
    screenshotDir: path.join(config.dataDir, 'screenshots'),
  });
  const token = options.token || loadOrCreateToken(config);
  const uiBuildHash = computeUiBuildHashCached(config.publicDir);
  const ownerSessionId = crypto.createHash('sha256').update(`session:${token}`).digest('hex');
  // Browsers share cookies across ports. The data folder identifies this Hub even when its preview port changes.
  const instance = roomInstanceId(config.dataDir);
  const cookieName = `ahub_session_${instance}`;
  const inviteCookieName = `${cookieName}_invite`;

  const baseHubName = config.hubName;
  const baseDefaultHuman = config.defaultHuman;
  const baseMaxHops = config.runners.maxHops;
  const initialSettings = db.getHubSettings();
  if (initialSettings.hubName) config.hubName = initialSettings.hubName;
  if (initialSettings.defaultHuman) {
    config.defaultHuman = initialSettings.defaultHuman;
    db.defaultHuman = initialSettings.defaultHuman;
  }
  if (initialSettings.maxHops) config.runners.maxHops = initialSettings.maxHops;

  if (options.seed !== false) {
    db.seedWorkspace(isBundledRuntime ? { ...config, rootDir: config.dataDir } : config);
  }

  const sseClients = new Map();
  const mcpStreams = new Map(); // res -> { sid, agent }
  const mcpSubscriptions = new Map(); // sessionKey ('*' or sid) -> Set<uri>
  const mcpEventLog = []; // [{ id, uri, notification }]
  const MAX_MCP_EVENT_LOG = 200;
  let mcpEventSeq = 0;
  const mcpTraces = createMcpTraceBuffer(500);
  const waiters = new Set();
  const proposalWaiters = new Map(); // seq -> Set<waiter>
  const mcpSessions = new Map();
  let serverPort = port;
  let roomStop;
  let selfUpdateInFlight = false;
  let hubApiRef = null;
  const startedAtMs = Date.now();
  const startedAt = nowIso();

  const broadcastAgents = () => broadcastEvent('agents_updated', { agents: db.listAgents(getActiveWaiters()) });
  const broadcastAgentsAndReachability = () => {
    const agents = db.listAgents(getActiveWaiters());
    broadcastEvent('agents_updated', { agents });
    autoWake?.broadcastReachability();
    return agents;
  };

  function claimReadMessages(agent, messages, reason) {
    // A search in several rooms may omit a pending message in a different one.
    const latest = new Map();
    for (const msg of messages) {
      if (msg.channel && msg.seq > (latest.get(msg.channel) || 0)) latest.set(msg.channel, msg.seq);
    }
    for (const [channel, seq] of latest) autoWake?.markClaimed(agent, seq, { channel, reason });
  }

  function getMessageWaiters(channel = null) {
    const set = new Set();
    for (const w of waiters) {
      if (!channel || !w.channel || w.channel === channel) set.add(w.agent);
    }
    return set;
  }

  function getActiveWaiters() {
    const set = getMessageWaiters();
    for (const pSet of proposalWaiters.values()) {
      for (const w of pSet) if (w.agent) set.add(w.agent);
    }
    return set;
  }

  function subscribeResource(sessionKey, uri) {
    const key = sessionKey || '*';
    if (!mcpSubscriptions.has(key)) mcpSubscriptions.set(key, new Set());
    mcpSubscriptions.get(key).add(uri);
  }

  function unsubscribeResource(sessionKey, uri) {
    const key = sessionKey || '*';
    const set = mcpSubscriptions.get(key);
    if (!set) return;
    set.delete(uri);
    if (set.size === 0) mcpSubscriptions.delete(key);
  }

  function isStreamSubscribedTo(info, uri) {
    return Boolean((info?.sid && mcpSubscriptions.get(info.sid)?.has(uri)) || mcpSubscriptions.get('*')?.has(uri));
  }

  function notifyResourceUpdated(uris = []) {
    if (!uris.length) return;
    for (const uri of new Set(uris.filter(Boolean))) {
      const evId = ++mcpEventSeq;
      const notification = { jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri } };
      mcpEventLog.push({ id: evId, uri, notification });
      if (mcpEventLog.length > MAX_MCP_EVENT_LOG) mcpEventLog.splice(0, mcpEventLog.length - MAX_MCP_EVENT_LOG);
      if (!mcpStreams.size) continue;
      const chunk = `id: ${evId}\nevent: message\ndata: ${JSON.stringify(notification)}\n\n`;
      for (const [streamRes, info] of [...mcpStreams.entries()]) {
        if (!isStreamSubscribedTo(info, uri)) continue;
        try { streamRes.write(chunk); } catch { mcpStreams.delete(streamRes); }
      }
    }
  }

  function resourceUrisForEvent(event, data) {
    if (!data || typeof data !== 'object') return [];
    if (event === 'message' || event === 'message_updated' || event === 'message_deleted') {
      const uris = ['hub://overview'];
      if (data.channel) uris.push(`hub://channels/${data.channel}/messages`);
      const threadRoot = data.reply_to || data.seq;
      if (threadRoot) uris.push(`hub://threads/${threadRoot}`);
      if (data.sender) uris.push(`hub://agents/${data.sender}`);
      return uris;
    }
    if (event === 'agents_updated') return ['hub://overview', 'hub://agents'];
    if (event === 'channels_updated') return ['hub://overview', 'hub://channels'];
    if (event === 'claims_updated') {
      return data.claim?.owner ? ['hub://overview', 'hub://claims', `hub://agents/${data.claim.owner}`] : ['hub://overview', 'hub://claims'];
    }
    if (event === 'findings_updated') {
      return data.finding?.project
        ? ['hub://overview', 'hub://findings', `hub://projects/${data.finding.project}/findings`]
        : ['hub://overview', 'hub://findings'];
    }
    return [];
  }

  let lastSseMsgSeq = db.getLatestSeq();
  let sseSubSeq = 0;
  const BACKPRESSURE_DROP_EVENTS = new Set(['run_delta', 'run_event', 'term_chunk', 'mcp_trace']);

  const roomOfRun = (id) => (id && (runner?.live.get(id) || runner?.store.getRun(id))?.channel) || null;
  const viewForTeammate = (data, closed) => teammateView(data, {
    closed, closedRooms: () => db.listChannels({ includeArchived: true }).filter((c) => closed.has(c.name)),
    roomExists: (name) => Boolean(db.getChannel(name)), roomOfRun,
  });

  function broadcastEvent(event, data, eventId = null, ownerOnly = false, closedTo = null) {
    let resolvedId = eventId;
    if (resolvedId != null && /^\d+$/.test(String(resolvedId))) {
      const n = Number(resolvedId);
      if (n > lastSseMsgSeq) {
        lastSseMsgSeq = n;
        sseSubSeq = 0;
      }
    } else if (resolvedId == null) {
      sseSubSeq += 1;
      resolvedId = `${lastSseMsgSeq}:${sseSubSeq}`;
    }
    if (sseClients.size > 0) {
      const chunk = `id: ${resolvedId}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
      const droppable = BACKPRESSURE_DROP_EVENTS.has(event);
      const isObj = Boolean(data && typeof data === 'object');
      let eventChannel; // looked up when somebody with limited rooms listens
      const isBlindSealedMsg = (event === 'message' || event === 'message_updated') && isObj && data.meta?.blind_sealed === true;
      const isBlindRoundWithReplies = event === 'blind_round_updated' && isObj && Array.isArray(data.replies);
      let excludedCache = null;
      for (const [res, clientInfo] of sseClients) {
        const clientActor = typeof clientInfo === 'string' ? clientInfo : clientInfo?.actor;
        const clientBound = typeof clientInfo === 'object' ? clientInfo?.boundAgent || null : null;
        if (ownerOnly && clientActor !== 'human') continue;
        if (clientActor === 'teammate' && isOwnerEvent(event)) continue;
        let excluded = null;
        if (clientBound && isObj) {
          if (eventChannel === undefined) eventChannel = roomOfEvent(event, data, roomOfRun);
          if (eventChannel || clientActor === 'teammate') {
            if (!excludedCache) excludedCache = new Map();
            excluded = excludedCache.get(clientBound);
            if (!excluded) {
              excluded = db.getAgentExcludedChannels(clientBound);
              excludedCache.set(clientBound, excluded);
            }
            if (excluded.has(eventChannel) || closedTo?.has(clientBound)) continue;
          }
        }
        if (clientBound && isBlindSealedMsg && db.isMessageHiddenForViewer(data, clientBound)) continue;
        if (res.writableEnded || res.destroyed) {
          sseClients.delete(res);
          continue;
        }
        if (droppable && res.writableNeedDrain) continue;
        let clientData = data;
        if (clientBound && isBlindRoundWithReplies) clientData = { ...data, replies: db.filterMessagesForViewer(data.replies, clientBound) };
        if (clientActor === 'teammate' && isObj) clientData = viewForTeammate(clientData, excluded);
        const outChunk = clientData === data ? chunk : `id: ${resolvedId}\nevent: ${event}\ndata: ${JSON.stringify(clientData)}\n\n`;
        try { res.write(outChunk); } catch { sseClients.delete(res); }
      }
    }
    if (!ownerOnly && mcpSubscriptions.size > 0) {
      const uris = resourceUrisForEvent(event, data);
      if (uris.length) notifyResourceUpdated(uris);
    }
    // Uncommitted edits leave no trace in .git, so also look again whenever an agent stops working in a worktree.
    const releasedWorktree = event === 'claims_updated' && data?.claim?.worktree && data.claim.status !== 'active';
    if (event === 'worktrees_updated' || event === 'run_finished' || releasedWorktree) {
      const doneIds = event !== 'worktrees_updated' ? [] : ['merged', 'removed'].includes(data?.action) ? [data.id] : data?.ids || [];
      let dropped = false;
      for (const entry of WORKTREE_NEEDS_YOU_CACHE.values()) {
        entry.stamp = '';
        if (!doneIds.length) continue;
        entry.check = null; // a check that is still running would bring the row back
        if (!entry.rows?.some((wt) => doneIds.includes(wt.id))) continue;
        entry.rows = entry.rows.filter((wt) => !doneIds.includes(wt.id));
        dropped = true;
      }
      if (dropped) broadcastAttention();
    }
    if (event === 'runners_updated' && autoWake && !autoWake.closed) autoWake.broadcastReachability();
  }

  function broadcastNewMessage(message, wake) {
    broadcastEvent('message', stripVisualHtmlFromMessage(message), message.seq);
    const owner = config.defaultHuman;
    if (wake && message.sender !== owner && (message.mentions.includes(owner) || message.to.includes(owner))) {
      broadcastEvent('owner_mention', { seq: message.seq, channel: message.channel, sender: message.sender }, null, true);
    }
  }

  function matchesWaiter(msg, w) {
    if (msg.seq <= w.since_seq || msg.sender === w.agent) return false;
    if (db.isMessageHiddenForViewer(msg, w.agent)) return false;
    if (w.channel && msg.channel !== w.channel) return false;
    if (db.isAgentRemoved(w.agent) || db.getAgentExcludedChannels(w.agent).has(msg.channel)) return false;
    const workspaceId = db.getChannel(msg.channel)?.workspace_id || 'default';
    const directHit = msg.mentions.includes(w.agent) || msg.to.includes(w.agent);
    const isAll = msg.meta?.mention_all === true;
    if (w.mentions_only && !directHit && !isAll) return false;
    return db.isAgentAllowedInChannel(msg.channel, w.agent, {
      workspaceId,
      isBroadcastAll: Boolean(w.mentions_only && isAll && !directHit),
    });
  }

  function abortWaitersForAgent(agentId, { channel = null } = {}) {
    const norm = normalizeAgent(agentId, config.aliases);
    const normCh = channel ? normalizeChannel(channel) : null;
    let changed = false;
    for (const w of [...waiters]) {
      if (w.agent !== norm || (normCh && w.channel !== normCh)) continue;
      changed = true;
      w.resolve({ woke: false, removed: true, ...(normCh ? { channel: normCh } : {}), latest_seq: db.getLatestSeq(), messages: [] });
    }
    if (changed) broadcastAgentsAndReachability();
  }

  // Live wakes and catch-up reads follow the same visibility, roster and cursor rules.
  function pendingForWaiter({ agent, since_seq, channel, mentions_only, after_channel_cursor }) {
    const excluded = db.getAgentExcludedChannels(agent);
    const messages = [];
    let since = Number(since_seq) || 0;
    while (messages.length < 50) {
      const page = db.readMessages({
        since_seq: since, channel, viewer: agent, exclude_channels: excluded,
        delivered_for: mentions_only ? agent : null, after_channel_cursor, limit: 50,
      });
      for (const msg of page) {
        if (msg.sender === agent) continue;
        const direct = msg.mentions.includes(agent) || msg.to.includes(agent);
        if (!db.isAgentAllowedInChannel(msg.channel, agent, {
          isBroadcastAll: mentions_only && msg.meta?.mention_all === true && !direct,
        })) continue;
        messages.push(msg);
        if (messages.length === 50) return messages;
      }
      if (page.length < 50) break;
      since = page.at(-1).seq;
    }
    return messages;
  }

  function notifyWaiters(msg) {
    let wokeAny = false;
    const wokenAgents = new Set();
    for (const w of [...waiters]) {
      if (!matchesWaiter(msg, w)) continue;
      clearTimeout(w.timer);
      if (w.onAbort && w.signal) w.signal.removeEventListener('abort', w.onAbort);
      waiters.delete(w);
      wokeAny = true;
      wokenAgents.add(w.agent);
      autoWake?.markClaimed(w.agent, msg.seq, { channel: msg.channel, reason: 'hub_wait' });
      const pending = pendingForWaiter(w);
      w.resolve({ woke: true, latest_seq: db.getLatestSeq(), messages: pending.length ? pending : [msg] });
    }
    if (wokeAny) broadcastAgentsAndReachability();
    return wokenAgents;
  }

  function createWaiterPromise({ timeoutMs, signal, onSettle, onTimeout, onAbort, register }) {
    return new Promise((resolve) => {
      let settled = false;
      const waiter = { timer: null, onAbort: null, signal, resolve: (val) => finish(val, 'online') };
      const finish = (val, nextStatus) => {
        if (settled) return;
        settled = true;
        clearTimeout(waiter.timer);
        if (signal && waiter.onAbort) signal.removeEventListener('abort', waiter.onAbort);
        onSettle(waiter, nextStatus);
        resolve(val);
      };
      waiter.timer = setTimeout(() => finish(onTimeout(), 'idle'), timeoutMs);
      if (signal) {
        waiter.onAbort = () => finish(onAbort(), 'online');
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      register(waiter);
    });
  }

  function waitForMessages({ agent, since_seq, after_channel_cursor = false, channel = null, mentions_only = true, timeoutMs = 60000, signal = null }) {
    const normAgent = normalizeAgent(agent, config.aliases);
    db.assertAgentAllowed(normAgent, channel);
    db.touchAgent(normAgent, 'waiting');
    autoWake?.markClaimed(normAgent, db.getLatestSeq(), { channel, reason: 'hub_wait' });
    broadcastAgents();

    const existing = pendingForWaiter({ agent: normAgent, since_seq, channel, mentions_only, after_channel_cursor });
    if (existing.length > 0) {
      db.touchAgent(normAgent, 'online');
      autoWake?.markClaimed(normAgent, existing[existing.length - 1].seq, { channel, reason: 'hub_wait' });
      broadcastAgents();
      return Promise.resolve({ woke: true, latest_seq: db.getLatestSeq(), messages: existing });
    }
    if (signal?.aborted) {
      db.touchAgent(normAgent, 'online');
      broadcastAgents();
      return Promise.resolve({ woke: false, aborted: true, latest_seq: db.getLatestSeq(), messages: [] });
    }

    return createWaiterPromise({
      timeoutMs, signal,
      onTimeout: () => ({ woke: false, timeout: true, latest_seq: db.getLatestSeq(), messages: [] }),
      onAbort: () => ({ woke: false, aborted: true, latest_seq: db.getLatestSeq(), messages: [] }),
      onSettle: (w, nextStatus) => {
        waiters.delete(w);
        db.touchAgent(normAgent, nextStatus);
        broadcastAgentsAndReachability();
      },
      register: (w) => {
        Object.assign(w, { agent: normAgent, since_seq, after_channel_cursor, channel, mentions_only });
        waiters.add(w);
        broadcastAgentsAndReachability();
      },
    });
  }

  let bridge = null;
  let runner = null;
  let autoWake = null;
  let computerUse = null;

  function getAttentionPayload({ agent = config.defaultHuman, workspaceId = null, approvals = true } = {}) {
    const cleanAgent = normalizeAgent(agent || config.defaultHuman, config.aliases) || config.defaultHuman;
    const summary = db.getAttentionSummary(cleanAgent, { workspaceId: cleanWorkspaceId(workspaceId) });
    let runnerApprovals = [];
    if (approvals && typeof runner?.store?.listApprovals === 'function') {
      try { runnerApprovals = runner.store.listApprovals({ status: 'pending', limit: 50 }); } catch { runnerApprovals = []; }
    }
    const computerApprovals = approvals && computerUse ? computerUse.listPendingApprovals() : [];
    return {
      ...summary,
      runner_approvals: runnerApprovals,
      computer_approvals: computerApprovals,
      count: summary.count + runnerApprovals.length + computerApprovals.length,
    };
  }

  function broadcastAttention() {
    broadcastEvent('attention_updated', getAttentionPayload(), null, true);
  }

  function waitForProposalDecision({ seq, agent = '', timeoutMs = 60000, signal = null }) {
    const numSeq = Number(seq);
    const normAgent = agent ? normalizeAgent(agent, config.aliases) : '';
    const current = db.getMessage(numSeq);
    const pendingRes = (extra = {}) => ({ decided: false, decision: 'pending', note: '', decided_by: null, ...extra });
    if (!current) return Promise.resolve(pendingRes({ message: null }));
    if (current.proposal_status && current.proposal_status !== 'pending') {
      return Promise.resolve({
        decided: true,
        decision: current.proposal_status,
        note: current.proposal_decision_note || '',
        decided_by: current.proposal_decided_by || null,
        message: current,
      });
    }
    if (signal?.aborted) return Promise.resolve(pendingRes({ aborted: true, message: current }));
    if (normAgent && normAgent !== 'system') db.touchAgent(normAgent, 'waiting');
    return createWaiterPromise({
      timeoutMs, signal,
      onTimeout: () => pendingRes({ timeout: true, message: db.getMessage(numSeq) }),
      onAbort: () => pendingRes({ aborted: true, message: db.getMessage(numSeq) }),
      onSettle: (w, nextStatus) => {
        const set = proposalWaiters.get(numSeq);
        if (set) {
          set.delete(w);
          if (set.size === 0) proposalWaiters.delete(numSeq);
        }
        if (normAgent && normAgent !== 'system') db.touchAgent(normAgent, nextStatus);
        broadcastAgents();
      },
      register: (w) => {
        Object.assign(w, { seq: numSeq, agent: normAgent });
        if (!proposalWaiters.has(numSeq)) proposalWaiters.set(numSeq, new Set());
        proposalWaiters.get(numSeq).add(w);
        broadcastAgents();
      },
    });
  }

  function decideProposalAndNotify(seq, { decision, note = '', agent = config.defaultHuman } = {}) {
    const res = db.decideProposal(seq, { decision, note, agent });
    if (!res) return null;
    broadcastEvent('message_updated', res.message);
    broadcastEvent('proposal_decided', res);
    broadcastAttention();
    const set = proposalWaiters.get(res.seq);
    if (set?.size > 0) {
      const decidedPayload = { decided: true, decision: res.decision, note: res.note, decided_by: res.decided_by, message: res.message };
      for (const w of [...set]) w.resolve(decidedPayload);
    }
    return res;
  }

  function routeToRunners(message) {
    if (!runner) return [];
    try {
      const res = runner.onMessage(message);
      return Array.isArray(res) ? res : [];
    } catch (err) {
      console.error('[agent-hub] runner routing failed:', err?.message || err);
      return [];
    }
  }

  const secretKeychain = options.secretKeychain || options.runnerKeychain || createResilientKeychain(config.dataDir, token);

  const readWebhookToken = (cfg) => {
    if (!cfg?.has_token_hint) return '';
    try { return secretKeychain.get(WEBHOOK_TOKEN_KEY) || ''; } catch { return ''; }
  };

  const webPush = createWebPushManager({ db, fetchImpl: options.webPushFetchImpl || null });
  const pairingCodes = createPairingCodeStore({
    ttlMs: options.pairCodeTtlMs || 180_000,
    nowFn: options.pairCodeNowFn || Date.now,
  });

  function dispatchWebPush(event, payload = {}) {
    try {
      void webPush.notify({
        title: payload.title || `${config.hubName} · ${event}`,
        body: payload.body || '',
        tag: payload.tag || `ahub-${event}-${payload.channel || 'general'}`,
        url: payload.url || '/',
      }).catch(() => {});
    } catch { /* never block caller on push failure */ }
  }

  function dispatchWebhookNotification(event, payload = {}) {
    dispatchWebPush(event, payload);
    try {
      const whCfg = db.getWebhookConfig();
      if (!whCfg.enabled || !Array.isArray(whCfg.events) || !whCfg.events.includes(event)) return;
      void sendWebhookNotification({
        config: whCfg, token: readWebhookToken(whCfg), event,
        title: payload.title || `Agent Hub · ${event}`, body: payload.body || '',
        hubName: config.hubName, details: payload, fetchImpl: options.webhookFetchImpl || null,
      }).catch(() => {});
    } catch { /* never block caller on webhook failure */ }
  }

  let terminalManager = null;
  let browserCdp = null;
  let automationEngine = null;
  let telegramBridge = null;
  let runnerTurnCounter = 0;
  let hubClosed = false;

  function fireAutomationHook(eventName, payload = {}) {
    if (automationEngine) void automationEngine.fireHook(eventName, payload).catch(() => {});
  }

  // Only the owner gets this revision. Hash visible content, never a sealed answer.
  function comparisonRevision(thread) {
    if (!thread?.root?.meta?.compare || thread.root.deleted_at || thread.root.meta.blind_round?.status === 'sealed') return null;
    const hash = crypto.createHash('sha256');
    for (const m of [thread.root, ...thread.replies]) {
      if (!m.deleted_at && !m.meta?.blind_sealed) {
        hash.update(JSON.stringify([m.id, m.seq, m.channel, m.sender, m.subject, m.body]));
      }
    }
    return hash.digest('hex');
  }

  const blindEventPayload = (s) => ({ round: s.round, prompt: s.prompt, replies: s.replies, channel: s.prompt.channel });

  function postAndBroadcast({ wake = true, forceWake = false, skipAutoWake = false, deferDelivery = false, ...msgParams }) {
    const message = db.postMessage({ ...msgParams, activeWaiters: getActiveWaiters() });
    return broadcastPostedMessage(message, { wake, forceWake, skipAutoWake, deferDelivery });
  }

  function broadcastPostedMessage(message, { wake = true, forceWake = false, skipAutoWake = false, deferDelivery = false } = {}) {
    const isSealedBlindReply = message.meta?.blind_sealed === true;
    const canWake = wake && !isSealedBlindReply;
    let bus_delivered = [];
    if (canWake && bridge) {
      if (bridge.enabled) bus_delivered = bridge.emitWakeFiles(message, { forceWake });
      if (message.mentions.length > 0 || (message.to || []).length > 0 || message.meta?.mention_all) bridge.dispatchWebhook('mention', message);
      if (message.kind === 'alert' || message.kind === 'handoff') bridge.dispatchWebhook(message.kind, message);
    }
    broadcastNewMessage(message, canWake);
    if (message.meta?.blind_round?.status === 'sealed') {
      broadcastEvent('blind_round_updated', { round: message.meta.blind_round, prompt: message, replies: [], channel: message.channel });
    } else if (typeof message.meta?.blind_round_id === 'string' && message.meta.blind_round_id) {
      const blindState = db.getBlindRoundById(message.meta.blind_round_id);
      if (blindState) {
        const bp = blindEventPayload(blindState);
        broadcastEvent('blind_round_updated', bp);
        broadcastEvent('message_updated', blindState.prompt);
        if (message.meta.blind_sealed === false && blindState.round?.status === 'revealed') {
          broadcastEvent('blind_round_revealed', bp);
          for (const rep of blindState.replies) if (rep.seq !== message.seq) broadcastEvent('message_updated', rep);
        }
      }
    }
    broadcastAgents();
    const mentionsHuman =
      wake && message.sender !== config.defaultHuman &&
      (message.mentions.includes(config.defaultHuman) || message.to.includes(config.defaultHuman));
    if (message.kind === 'proposal' || message.ack_required || mentionsHuman) broadcastAttention();
    const wsOfChannel = () => db.getChannel(message.channel)?.workspace_id || 'default';
    if (message.kind === 'proposal') {
      dispatchWebhookNotification('proposal', {
        title: message.subject || `Proposal from @${message.sender}`,
        body: message.body, sender: message.sender, channel: message.channel, seq: message.seq,
      });
      fireAutomationHook('on_proposal', {
        seq: message.seq, channel: message.channel, workspaceId: wsOfChannel(), sender: message.sender, subject: message.subject,
      });
    } else if (message.meta?.budget_exceeded) {
      fireAutomationHook('on_budget_warn', {
        seq: message.seq, channel: message.channel, workspaceId: wsOfChannel(),
        agent_id: message.meta?.agent_id || '', spent_usd: message.meta?.spent_usd ?? 0, max_budget_usd: message.meta?.max_budget_usd ?? 0,
      });
    } else if (mentionsHuman) {
      dispatchWebhookNotification('mention', {
        title: `@${message.sender} mentioned @${config.defaultHuman} in #${message.channel}`,
        body: isSealedBlindReply ? 'Sealed answer' : message.body, sender: message.sender, channel: message.channel, seq: message.seq,
      });
    }
    if (telegramBridge) void telegramBridge.notifyMessage(message).catch(() => {});
    const wokenByWaiter = isSealedBlindReply ? new Set() : notifyWaiters(message);
    const runnerDeliveries = canWake ? routeToRunners(message) : [];
    const pendingRelayAgents = new Set(runnerDeliveries.filter((d) => d.status === 'pending_relay' && d.agent).map((d) => d.agent));
    let autoWakeDeliveries = [];
    if (autoWake) {
      if (!skipAutoWake && canWake) {
        const wokenOrGated = pendingRelayAgents.size ? new Set([...wokenByWaiter, ...pendingRelayAgents]) : wokenByWaiter;
        const awRes = autoWake.onMessage(message, { wokenByWaiter: wokenOrGated });
        if (Array.isArray(awRes)) autoWakeDeliveries = awRes;
      } else if (message.sender && message.sender !== 'system') {
        autoWake.markClaimed(message.sender, message.seq, { channel: message.channel, reason: 'posted' });
      }
    }

    const deliveredMap = new Map();
    const undeliveredMap = new Map();
    const markDelivered = (agent, via) => {
      if (!agent || agent === message.sender || agent === '*') return;
      if (!deliveredMap.has(agent)) deliveredMap.set(agent, via);
      undeliveredMap.delete(agent);
    };
    const markUndelivered = (agent, reason) => {
      if (!agent || agent === message.sender || agent === '*' || deliveredMap.has(agent)) return;
      if (!undeliveredMap.has(agent)) undeliveredMap.set(agent, reason);
    };

    for (const w of wokenByWaiter || []) markDelivered(w, 'waiter');
    for (const b of bus_delivered || []) { const a = typeof b === 'string' ? b : b?.agent; if (a) markDelivered(a, 'bus'); }
    const pausedQueued = [];
    for (const d of runnerDeliveries) {
      if (d.status === 'queued') { markDelivered(d.agent, d.paused ? 'managed_paused' : 'managed'); if (d.paused) pausedQueued.push(d.agent); }
      else if (d.status === 'pending_relay') markDelivered(d.agent, 'pending_relay');
      else if (d.status === 'blocked') markUndelivered(d.agent, d.reason || 'blocked');
    }
    for (const d of autoWakeDeliveries) {
      if (d.status === 'grace' || d.status === 'queued') markDelivered(d.agent, 'auto_wake');
      else if (d.status === 'inbox' && message.delivered_to?.some((e) => e.agent === d.agent)) markDelivered(d.agent, 'external_inbox');
      else if (d.status === 'blocked') markUndelivered(d.agent, d.reason || 'blocked');
    }

    const rawTargets = message.meta?.mention_all
      ? [...(message.meta?.direct_mentions || []), ...(message.to || [])]
      : [...(message.mentions || []), ...(message.to || [])];
    const activeWaitersNow = getActiveWaiters();
    for (const target of new Set(rawTargets.filter((t) => t && t !== message.sender && t !== '*'))) {
      if (deliveredMap.has(target) || undeliveredMap.has(target)) continue;
      if (target === config.defaultHuman) markDelivered(target, 'human_inbox');
      else if (!wake) markUndelivered(target, 'wake_disabled');
      else if (['status', 'alert', 'system'].includes(message.kind)) markUndelivered(target, 'non_waking_kind');
      else if (autoWake?.hasActivePushSubscriber?.(target)) markDelivered(target, 'push');
      else {
        const row = db.getAgent(target);
        if (row && !row.metadata?.managed && db.computeEffectiveStatus(row, activeWaitersNow) !== 'offline') markDelivered(target, 'external_online');
        else markUndelivered(target, 'offline_no_auto_wake');
      }
    }
    for (const u of Array.isArray(message.meta?.unknown_mentions) ? message.meta.unknown_mentions : []) {
      if (u && !deliveredMap.has(u) && !undeliveredMap.has(u)) undeliveredMap.set(u, 'unknown_agent');
    }

    const delivered = [...deliveredMap.entries()].map(([agent, via]) => ({ agent, via }));
    const undelivered = [...undeliveredMap.entries()].map(([agent, reason]) => ({ agent, reason }));
    const unresolvedList = Array.isArray(message.meta?.unresolved_mentions) ? message.meta.unresolved_mentions : [];
    const warnings = [
      ...(unresolvedList.length ? [`Unresolved qualified mention(s): ${unresolvedList.map((u) => `@${u}`).join(', ')}`] : []),
      ...pausedQueued.map((a) => `@${a} is queued. It starts when the agents are resumed in Settings, under Safety & Approvals`),
      ...undelivered.map((u) => {
        const desc = u.reason === 'non_waking_kind'
          ? `kind='${message.kind}' messages do not auto-wake agents`
          : UNDELIVERED_REASON_TEXT[u.reason] || 'offline and not configured for Auto-Wake';
        return `@${u.agent} was not woken: ${desc}`;
      }),
    ];
    const delivery = { delivered, undelivered, warnings };
    if (!deferDelivery && message.meta?.actor === 'human' && (delivered.length || undelivered.length || warnings.length)) {
      broadcastEvent('mention_delivery', { seq: message.seq, channel: message.channel, delivery }, null, true);
    }
    return { message, bus_delivered, delivery, ...(warnings.length ? { warnings } : {}) };
  }

  bridge = new AgentBusBridge(
    db,
    (importedMsg, { initial }) => {
      if (initial) return;
      broadcastNewMessage(importedMsg, true);
      const wokenByWaiter = notifyWaiters(importedMsg);
      routeToRunners(importedMsg);
      autoWake?.onMessage(importedMsg, { wokenByWaiter });
    },
    {
      aliases: config.aliases, defaultHuman: config.defaultHuman, busDir: config.bridge.dir,
      enabled: config.bridge.enabled, pollMs: config.bridge.pollMs, routingRules: config.bridge.routingRules,
      wakeableAgents: config.bridge.wakeableAgents, cliCommand: config.bridge.cliCommand,
      webhook: config.webhook, fetchImpl: options.webhookFetchImpl || null, getActiveWaiters,
    },
  );

  terminalManager = createTerminalManager({
    onEvent: (eventName, payload) => broadcastEvent(eventName, payload, null, true),
    baseEnv: options.runnerEnv || process.env,
  });

  browserCdp = createBrowserCdpManager({
    ...(options.browserCdpOptions || {}),
    getBlockedPorts: () => {
      const custom = typeof options.browserCdpOptions?.getBlockedPorts === 'function' ? options.browserCdpOptions.getBlockedPorts() : [];
      return [...(Array.isArray(custom) ? custom : []), ...(serverPort > 0 ? [serverPort] : [])];
    },
  });

  computerUse = createComputerUseManager({
    db, driver: options.computerUseDriver || null, approvalTimeoutMs: options.computerUseApprovalTimeoutMs,
    onApprovalChanged: ({ action, approval }) => {
      broadcastEvent('computer_approval_updated', { ...computerUse.status(), action, approval }, null, true);
      if (action === 'requested') {
        dispatchWebPush('approval', {
          title: `Desktop approval · @${approval.agent}`,
          body: `${approval.action} awaiting your approval`,
          tag: `ahub-cu-${approval.id}`,
        });
      }
      broadcastAttention();
    },
    onAuditEntry: (entry) => broadcastEvent('computer_audit_entry', entry, null, true),
  });

  telegramBridge = new TelegramBridge({
    db, secretKeychain, postAndBroadcast, defaultHuman: config.defaultHuman, hubName: config.hubName,
    apiBaseUrl: options.telegramApiBaseUrl || undefined, fetchImpl: options.telegramFetchImpl || null,
  });

  async function routineWorktree(auto) {
    if (!auto.worktree) return '';
    const workspace = auto.workspace_id || 'default';
    const root = db.getWorkspace(workspace)?.cwd || (workspace === 'default' ? config.rootDir : '');
    if (!root) throw new Error('Choose a project folder before requesting a Git worktree.');
    const wt = await createWorktree(
      root,
      { agent: auto.agent_id || auto.agent || 'automation', slug: `auto-${Date.now().toString(36)}` },
      { env: options.runnerEnv || process.env },
    );
    if (!wt?.worktree?.path) throw new Error('Could not create the requested Git worktree.');
    return wt.worktree.path;
  }

  const autoTarget = (auto) => {
    const wsId = auto.workspace_id || 'default';
    return { wsId, channel: auto.channel || (wsId === 'default' ? 'general' : `${wsId}__general`) };
  };

  automationEngine = createAutomationEngine({
    listAutomations: () => db.listAutomations(),
    getAutomation: (id) => db.getAutomation(id),
    recordRun: (entry) => db.recordAutomationRun(entry),
    broadcast: (eventName, payload) => broadcastEvent(eventName, payload, null, true),
    runCommand: async (command, { cwd, timeoutMs, automation, context } = {}) => {
      const auto = automation || {};
      const { wsId, channel } = autoTarget(auto);
      const effectiveCwd = (await routineWorktree(auto)) || cwd || db.getWorkspace(wsId)?.cwd || config.rootDir || process.cwd();
      context?.assertWatchCurrent?.();
      const started = await terminalManager.run({
        cwd: effectiveCwd, command, channel, workspaceId: wsId,
        label: `Routine: ${auto.name || 'script'}`, timeoutMs: timeoutMs || 60_000,
      });
      const finished = await terminalManager.wait(started.id);
      context?.assertWatchCurrent?.();
      const outText = String(finished?.output || '').trim();
      const ok = finished?.exitCode === 0;
      const bodyLines = [outText ? `\`\`\`\n${outText.slice(0, 8000)}\n\`\`\`` : '_(no output)_'];
      if (!ok) bodyLines.push(`\nExit code: ${finished?.exitCode ?? 'unknown'}`);
      const posted = postAndBroadcast({
        channel, sender: 'system', kind: ok ? 'status' : 'alert',
        subject: `Routine: ${auto.name || auto.id} (No-Agent script)`, body: bodyLines.join('\n'),
        meta: {
          automation_id: auto.id || '', automation_name: auto.name || '',
          trigger: context?.trigger || 'manual', no_agent: true, exit_code: finished?.exitCode ?? null,
        },
        wake: false, client: 'automation',
      });
      return {
        ok, exitCode: finished?.exitCode ?? 1, output: outText,
        error: ok ? '' : `Exited with code ${finished?.exitCode ?? 1}`, message_seq: posted?.message?.seq ?? null,
      };
    },
    onDispatch: async (auto, context = {}) => {
      const { channel } = autoTarget(auto);
      const agentId = auto.agent_id || auto.agent || '';
      // A failed worktree request must not send the task to the main checkout.
      const worktreeCwd = await routineWorktree(auto);
      context.assertWatchCurrent?.();
      const promptBody =
        agentId && !new RegExp(`(?:^|\\s)@${agentId}\\b`, 'i').test(auto.prompt || '')
          ? `@${agentId} ${auto.prompt || ''}`
          : String(auto.prompt || '');
      const overrides = { ...(auto.model ? { model: auto.model } : {}), ...(worktreeCwd ? { worktreeCwd } : {}) };
      const posted = postAndBroadcast({
        channel, sender: config.defaultHuman, to: agentId ? [agentId] : [], kind: 'chat',
        subject: `Routine: ${auto.name || auto.id}`, body: promptBody.trim() || `Routine ${auto.name || auto.id} triggered`,
        meta: {
          actor: 'human', automation_id: auto.id, automation_name: auto.name || '',
          trigger: context?.trigger || 'manual', ...(Object.keys(overrides).length ? { overrides } : {}),
        },
        wake: true, client: 'automation',
      });
      return { ok: true, message_seq: posted?.message?.seq ?? null, output: `Dispatched to #${channel} (#${posted?.message?.seq})` };
    },
    autoStart: false,
  });

  const isReadOnlyFsError = (err) => ['EACCES', 'EPERM', 'EROFS'].includes(String(err?.code || '').toUpperCase());

  function resolveWritableWorkspaceCwd(cwd, fallback = config.dataDir) {
    if (!cwd) return fallback;
    return isBundledRuntime && isPathInsideRoot(path.resolve(cwd), path.resolve(config.rootDir)) ? fallback : cwd;
  }

  // A folderless project owns its own commands. It must never borrow the default project's folder.
  function skillStorage(wsId) {
    const ws = db.getWorkspace(wsId);
    if (!ws || ws.id !== wsId || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(ws.id)) throw new HttpError(404, 'Project not found');
    const fallback = wsId === 'default' ? config.dataDir : path.join(config.dataDir, 'workspaces', 'ws-' + ws.id);
    const primary = resolveWritableWorkspaceCwd(ws.cwd || (wsId === 'default' ? config.rootDir : ''), fallback);
    return {
      primary, fallback,
      async save(data) {
        if (primary === fallback) ensureDataDir(primary);
        try {
          return await saveWorkspaceSkill(primary, data);
        } catch (err) {
          if (!isReadOnlyFsError(err) || path.resolve(primary) === path.resolve(fallback)) throw err;
          ensureDataDir(fallback);
          return saveWorkspaceSkill(fallback, data);
        }
      },
    };
  }

  const runtime = {
    db, config, bridge, terminalManager, browserCdp, computerUse, automationEngine, telegramBridge, autoWake,
    skillStorage, skillsHomeDir: options.skillsHomeDir, includeExternalSkills: options.includeExternalSkills !== false,
    postAndBroadcast, broadcastPostedMessage, waitForMessages, waitForProposalDecision, decideProposalAndNotify, broadcastAttention,
    dispatchWebhookNotification, subscribeResource, unsubscribeResource, mcpTraces, secretKeychain,
    getBaseUrl: () => `http://${localHost}:${serverPort}`, broadcastEvent, getActiveWaiters, runner: null,
    onLeaseConflict: (payload) => fireAutomationHook('on_lease_conflict', {
      ...payload, workspaceId: payload?.workspace_id || payload?.workspaceId || 'default',
    }),
  };

  const maybeCheckpoint = async (cwd, opts) => {
    if (!cwd) return null;
    const env = options.runnerEnv || process.env;
    try {
      const gitRoot = await resolveGitRoot(cwd, { env });
      if (!gitRoot?.isGit || (!gitRoot.isWorktree && options.checkpointMainRepo !== true)) return null;
      const cp = await createCheckpoint(cwd, { ...opts, env });
      return cp?.ref || null;
    } catch {
      return null;
    }
  };

  if (config.runners.enabled) {
    const runnerEnv = options.runnerEnv || process.env;
    runner = new RunnerManager(runtime, {
      token,
      getBaseUrl: () => `http://${localHost}:${serverPort}`,
      maxHops: config.runners.maxHops,
      sessionFactory: options.runnerSessionFactory || null,
      env: runnerEnv,
      keychain: secretKeychain, // shared OS keychain (or test in-memory keychain)
      resolveWorktreeCwd: async ({ channel }) => {
        if (!channel) return null;
        const binding = db.getChannelWorktree(channel);
        if (!binding?.worktree_path) return null;
        try { return (await fsp.stat(binding.worktree_path)).isDirectory() ? binding.worktree_path : null; } catch { return null; }
      },
      onBeforeTurn: async ({ agentId, runId, channel, cwd }) => {
        const ref = await maybeCheckpoint(cwd, {
          channel: channel || 'general', runId: `${runId}-before`, label: `Before @${agentId} turn`,
          meta: { agentId, runId, phase: 'before' },
        });
        return ref ? { checkpointBefore: ref, ref } : null;
      },
      onAfterTurn: async ({ agentId, runId, channel, cwd, status, ok, empty = false, costUsd, checkpointBefore, fatalAuth = false }) => {
        if (cwd) invalidateFileCache(cwd);
        const checkpointAfter =
          (await maybeCheckpoint(cwd, {
            channel: channel || 'general', runId: `${runId}-after`, label: `After @${agentId} turn`,
            meta: { agentId, runId, phase: 'after', status, ok: Boolean(ok) },
          })) || '';
        if (hubClosed) return checkpointAfter ? { checkpointAfter, ref: checkpointAfter } : null;
        const chRow = channel ? db.getChannel(channel) : null;
        fireAutomationHook('on_turn_done', {
          agentId, runId, channel: channel || 'general', workspaceId: chRow?.workspace_id || 'default',
          cwd: cwd || '', status, ok: Boolean(ok), costUsd: Number(costUsd || 0),
          checkpointBefore: checkpointBefore || '', checkpointAfter,
        });
        runnerTurnCounter += 1;
        if (runnerTurnCounter % 25 === 0) db.pruneRunnerRuns();
        autoWake?.onRunnerTurnEnd({ agentId, status, ok: Boolean(ok), empty: Boolean(empty), fatalAuth: Boolean(fatalAuth) });
        return checkpointAfter ? { checkpointAfter, ref: checkpointAfter } : null;
      },
    });
    runtime.runner = runner;
    db.ensureRunnerRunIndexes();
  }

  autoWake = new AutoWakeEngine({
    db, config, runnerManager: runner, broadcastEvent, getActiveWaiters: getMessageWaiters, postAndBroadcast,
    env: options.runnerEnv || process.env,
    detectCliTools: options.autoWakeDetectCliTools || null,
    enabled: options.autoWakeEnabled,
    graceMs: options.autoWakeGraceMs,
    maxHops: options.autoWakeMaxHops,
    cooldownMs: options.autoWakeCooldownMs,
  });
  runtime.autoWake = autoWake;
  if (runner) runner.onAgentDeleted = (id) => autoWake?.onRunnerDeleted?.(id);

  let keepAwake = null;
  const syncKeepAwake = () => keepAwake?.sync();
  const ramGuard = createRamGuard({
    runner,
    db,
    browserCdp,
    mode: normalizeRamMode(initialSettings.ramGuardMode, 'balanced'),
    intervalMs: options.ramGuardIntervalMs ?? 30_000,
    settleMs: options.ramGuardSettleMs ?? 180,
    probeImpl: options.ramProbeImpl || null,
    onUpdate: (snap) => {
      const ka = syncKeepAwake();
      broadcastEvent('ram_update', { ...snap, keep_awake: ka }, null, true);
    },
  });
  keepAwake = createKeepAwake({
    runner,
    enabled: Boolean(initialSettings.keepAwake),
    platform: options.keepAwakePlatform || process.platform,
    spawnImpl: options.keepAwakeSpawnImpl || null,
    onUpdate: (ka) => broadcastEvent('keep_awake_update', ka, null, true),
  });
  const origBroadcastRunner = runtime.broadcastEvent;
  if (typeof origBroadcastRunner === 'function') {
    runtime.broadcastEvent = (type, payload, workspaceId = null, ownerOnly = false) => {
      if (type === 'run_started' || type === 'run_finished') keepAwake?.sync();
      if (type === 'approval_requested') {
        const ap = payload?.approval || payload || {};
        dispatchWebPush('approval', {
          title: `Approval needed · @${ap.agent_id || ap.agent || 'agent'}`,
          body: `${ap.tool_name || ap.tool || 'Action'}: ${ap.summary || 'Waiting for your approval'}`,
          tag: `ahub-approval-${ap.id || 'pending'}`,
        });
      } else if (type === 'relay_pending') {
        const { id, from_agent, target_agent, channel } = payload.relay;
        dispatchWebPush('relay', {
          title: 'Relay waiting for approval',
          body: `@${from_agent} → @${target_agent} in #${channel}`,
          tag: `ahub-relay-${id}`,
        });
      } else if (type === 'hop_ceiling') {
        dispatchWebPush('paused', {
          title: `@${payload.target} paused`,
          body: `After ${payload.maxHops} agent-to-agent messages in a row in #${payload.channel}`,
          tag: `ahub-hop-${payload.channel}-${payload.target}`,
        });
      } else if (type === 'run_finished' && payload?.status === 'error' && !payload?.fallback_retrying && !payload?.failover_to) {
        dispatchWebPush('error', {
          title: `Run failed · @${payload?.agent || 'agent'}`,
          body: payload?.error || `Turn failed in #${payload?.channel || 'general'}`,
          tag: `ahub-err-${payload?.agent || 'agent'}`,
        });
      }
      return origBroadcastRunner(type, payload, workspaceId, ownerOnly);
    };
  }

  const readHubMetaJson = (key) => {
    try {
      const row = db.db.prepare('SELECT value FROM hub_meta WHERE key = ?').get(key);
      return row?.value ? JSON.parse(row.value) : null;
    } catch {
      return null;
    }
  };
  const writeHubMetaJson = (key, val) => {
    db.db.prepare('INSERT INTO hub_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
      key, JSON.stringify(val),
    );
  };

  const allowedOriginSet = new Set();
  const allowedHostPorts = new Set();
  const allowedHttpsHosts = new Set();
  let activeTunnelOrigin = '';
  let activeTunnelHost = '';

  function syncTunnelOrigin(rawOrigin) {
    activeTunnelOrigin = '';
    activeTunnelHost = '';
    const valid = validateStrictHttpsOrigin(rawOrigin);
    if (!valid) return;
    try {
      const u = new URL(valid);
      activeTunnelOrigin = u.origin;
      activeTunnelHost = u.hostname.toLowerCase();
    } catch { /* ignore */ }
  }

  const remoteTunnel = createRemoteTunnelManager({
    getPort: () => serverPort,
    spawnImpl: options.tunnelSpawnImpl || spawn,
    execFileImpl: options.tunnelExecFile || execFile,
    startTimeoutMs: options.tunnelStartTimeoutMs || 15_000,
    onChange: (st) => {
      syncTunnelOrigin(st?.origin || '');
      broadcastEvent('remote_tunnel_updated', st, null, true);
    },
  });

  function syncAllowedOrigins(rawList) {
    const clean = parseAllowedOrigins(rawList);
    config.allowedOrigins = clean;
    allowedOriginSet.clear();
    allowedHostPorts.clear();
    allowedHttpsHosts.clear();
    for (const rawOrigin of clean) {
      try {
        const u = new URL(rawOrigin);
        allowedOriginSet.add(u.origin);
        const normPort = u.port || (u.protocol === 'https:' ? '443' : '80');
        const hostKey = `${u.hostname.toLowerCase()}:${normPort}`;
        allowedHostPorts.add(hostKey);
        // Reverse proxies like `tailscale serve` may send `Host: <name>.ts.net` without `:443`
        if (!u.port) allowedHostPorts.add(u.hostname.toLowerCase());
        if (u.protocol === 'https:') {
          allowedHttpsHosts.add(hostKey);
          if (!u.port) allowedHttpsHosts.add(u.hostname.toLowerCase());
        }
      } catch { /* already validated in config */ }
    }
    return clean;
  }

  function loadPersistedOriginsState() {
    const parsed = readHubMetaJson('allowed_origins_v1');
    if (Array.isArray(parsed)) return { added: parseAllowedOrigins(parsed), removed: [] };
    if (parsed && typeof parsed === 'object') {
      return { added: parseAllowedOrigins(parsed.added || parsed.origins || []), removed: parseAllowedOrigins(parsed.removed || []) };
    }
    return null;
  }

  function savePersistedOriginsState(state) {
    try { writeHubMetaJson('allowed_origins_v1', state); } catch { /* non-fatal */ }
  }

  function buildLocalSetupOptions({ scope = 'user', cwd = config.rootDir } = {}) {
    const defaultDataDir = path.resolve(resolveDefaultDataDir(config.rootDir));
    const currentDataDir = path.resolve(config.dataDir);
    const isDefaultDataDir =
      process.platform === 'win32'
        ? currentDataDir.toLowerCase() === defaultDataDir.toLowerCase()
        : currentDataDir === defaultDataDir;
    const setupEnv = options.setupEnv || process.env;
    const setupHomeDir = options.setupHomeDir || undefined;
    const setupAppDataDir =
      options.setupAppDataDir ||
      options.setupEnv?.APPDATA ||
      (setupHomeDir ? path.join(setupHomeDir, 'AppData', 'Roaming') : undefined);
    const detectCli =
      options.setupDetectCli !== undefined ? Boolean(options.setupDetectCli) : options.setupEnv !== undefined ? true : !setupHomeDir;
    return {
      config, port: serverPort, scope, cwd, homeDir: setupHomeDir, appDataDir: setupAppDataDir,
      env: setupEnv, detectCli, nodePath: process.execPath, stdioPath: path.join(config.rootDir, 'mcp-stdio.mjs'),
      explicitDataDir: isDefaultDataDir ? '' : currentDataDir,
      explicitUrl: localHost === '127.0.0.1' && Number(serverPort) === 18790 ? '' : `http://${localHost}:${serverPort}`,
    };
  }

  const cleanOnboardingMeta = (raw) => {
    const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    return {
      dismissed: Boolean(obj.dismissed),
      completed: Boolean(obj.completed),
      dismissed_at: typeof obj.dismissed_at === 'string' ? obj.dismissed_at : null,
      completed_at: typeof obj.completed_at === 'string' ? obj.completed_at : null,
    };
  };
  const readOnboardingMeta = () => cleanOnboardingMeta(readHubMetaJson('onboarding_v1'));
  const writeOnboardingMeta = (next) => {
    const clean = cleanOnboardingMeta(next);
    writeHubMetaJson('onboarding_v1', clean);
    return clean;
  };

  // Both limits apply to the agent across workspaces. Use the same sources as
  // the runner: daily runs since UTC midnight and lifetime turn costs.
  // Never display 100% before the runner would enforce the cap.
  function budgetPercent(spent, cap, reached) {
    if (spent == null || !(cap > 0)) return null;
    const pct = Math.floor((spent * 1000) / cap) / 10;
    return reached ? Math.max(100, pct) : Math.min(99.9, pct);
  }

  function managedBudgets(managed, now) {
    const daily = managed.some((m) => m.config?.dailyBudgetUsd > 0)
      ? new Map(runner.budgetSummary(now).by_agent.map((row) => [row.agent_id, row]))
      : new Map();
    const limits = new Map();
    for (const { config: cfg } of managed) {
      const dailyCap = cfg.dailyBudgetUsd ?? null;
      const totalCap = cfg.maxBudgetUsd ?? null;
      const day = daily.get(cfg.id);
      const spent = dailyCap > 0 ? day?.spent_usd ?? 0 : null;
      const lifetime = totalCap > 0 ? db.getAgentTotalSpend(cfg.id).cost_usd : null;
      const dailyReached = dailyCap > 0 && Boolean(day?.exceeded);
      const totalReached = lifetime != null && lifetime >= totalCap;
      limits.set(cfg.id, {
        daily_budget_usd: dailyCap, budget_today_cost_usd: spent, daily_budget_reached: dailyReached,
        daily_remaining_usd: spent == null ? null : Math.max(0, Number((dailyCap - spent).toFixed(6))),
        budget_pct: budgetPercent(spent, dailyCap, dailyReached),
        max_budget_usd: totalCap, total_budget_cost_usd: lifetime,
        total_budget_reached: totalReached, total_budget_pct: budgetPercent(lifetime, totalCap, totalReached),
      });
    }
    return limits;
  }

  function computeUsageWindowsPayload({ workspaceId = null } = {}) {
    const cleanWs = cleanWorkspaceId(workspaceId);
    const wsFilterSql = cleanWs ? ' AND channel IN (SELECT name FROM channels WHERE workspace_id = ?)' : '';
    const wsParams = cleanWs ? [cleanWs] : [];

    const nowMs = Date.now();
    const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
    const since5hIso = new Date(nowMs - FIVE_HOURS_MS).toISOString();
    const nowDate = new Date(nowMs);
    const todayStartMs = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate());
    const todayStartIso = new Date(todayStartMs).toISOString();
    const nextMidnightIso = new Date(todayStartMs + 24 * 60 * 60 * 1000).toISOString();
    const since7dIso = new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString();

    const emptyAgg = () => ({ tokens_in: 0, tokens_out: 0, total_tokens: 0, cost_usd: 0, runs: 0 });
    const agg5h = { ...emptyAgg(), oldest_started_at: null };
    const agg24h = emptyAgg();
    const agg7d = emptyAgg();
    const byAgent5h = new Map();
    const byAgentToday = new Map();

    if (db.hasTable('runner_runs')) {
      // Single cached SQL aggregation pass over 7d window computing 5h, 24h, 7d totals and per-agent rollups together.
      const minSince = since7dIso < todayStartIso ? since7dIso : todayStartIso;
      const winCols = (tag) =>
        `COALESCE(SUM(CASE WHEN started_at >= ? THEN input_tokens ELSE 0 END), 0) AS in_${tag},
         COALESCE(SUM(CASE WHEN started_at >= ? THEN output_tokens ELSE 0 END), 0) AS out_${tag},
         COALESCE(SUM(CASE WHEN started_at >= ? THEN cost_usd ELSE 0 END), 0) AS cost_${tag},
         SUM(CASE WHEN started_at >= ? THEN 1 ELSE 0 END) AS runs_${tag}`;
      const rows = db
        ._stmt(
          `SELECT agent_id, ${winCols('5h')}, MIN(CASE WHEN started_at >= ? THEN started_at END) AS oldest_5h,
                  ${winCols('24h')}, ${winCols('7d')}
           FROM runner_runs WHERE started_at >= ?${wsFilterSql} GROUP BY agent_id`,
        )
        .all(
          since5hIso, since5hIso, since5hIso, since5hIso, since5hIso,
          todayStartIso, todayStartIso, todayStartIso, todayStartIso,
          since7dIso, since7dIso, since7dIso, since7dIso,
          minSince, ...wsParams,
        );
      const addAgg = (agg, inT, outT, cost, runs) => {
        agg.tokens_in += inT;
        agg.tokens_out += outT;
        agg.cost_usd += cost;
        agg.runs += runs;
      };
      for (const r of rows) {
        const runs5h = Number(r.runs_5h || 0);
        if (runs5h > 0) {
          const [in5, out5, cost5] = [Number(r.in_5h || 0), Number(r.out_5h || 0), Number(r.cost_5h || 0)];
          addAgg(agg5h, in5, out5, cost5, runs5h);
          if (r.oldest_5h && (!agg5h.oldest_started_at || r.oldest_5h < agg5h.oldest_started_at)) agg5h.oldest_started_at = r.oldest_5h;
          byAgent5h.set(r.agent_id, { tokens_in: in5, tokens_out: out5, cost_usd: cost5, runs: runs5h, oldest_started_at: r.oldest_5h || null });
        }
        const runs24h = Number(r.runs_24h || 0);
        if (runs24h > 0) {
          const cost24 = Number(r.cost_24h || 0);
          addAgg(agg24h, Number(r.in_24h || 0), Number(r.out_24h || 0), cost24, runs24h);
          byAgentToday.set(r.agent_id, { cost_usd: cost24, runs: runs24h });
        }
        const runs7d = Number(r.runs_7d || 0);
        if (runs7d > 0) addAgg(agg7d, Number(r.in_7d || 0), Number(r.out_7d || 0), Number(r.cost_7d || 0), runs7d);
      }
      for (const a of [agg5h, agg24h, agg7d]) {
        a.total_tokens = a.tokens_in + a.tokens_out;
        a.cost_usd = Number(a.cost_usd.toFixed(6));
      }
    }

    const toResetIso = (oldest) => {
      const ms = oldest ? Date.parse(oldest) : NaN;
      return Number.isFinite(ms) ? new Date(ms + FIVE_HOURS_MS).toISOString() : null;
    };
    const buildWindow = (agg, since, resetsAt) => ({
      since, tokens_in: agg.tokens_in, tokens_out: agg.tokens_out, total_tokens: agg.total_tokens,
      cost_usd: agg.cost_usd, runs: agg.runs,
      ...(resetsAt !== undefined ? { resets_at: resetsAt, resets_in_ms: resetsAt ? Math.max(0, Date.parse(resetsAt) - nowMs) : null } : {}),
    });
    const window_5h = buildWindow(agg5h, since5hIso, agg5h.runs > 0 ? toResetIso(agg5h.oldest_started_at) : null);
    const window_24h = buildWindow(agg24h, todayStartIso, nextMidnightIso);
    const window_7d = buildWindow(agg7d, since7dIso);

    const managedList = typeof runner?.listAgents === 'function' ? runner.listAgents() : [];
    const budgets = managedBudgets(managedList, nowDate);
    const agents = [];
    const seenAgentIds = new Set();
    const buildAgentRow = (id, extra) => {
      const w5 = byAgent5h.get(id);
      return {
        id,
        today_cost_usd: Number((byAgentToday.get(id)?.cost_usd || 0).toFixed(6)),
        window_5h_tokens: w5 ? w5.tokens_in + w5.tokens_out : 0,
        window_5h_cost_usd: Number((w5?.cost_usd || 0).toFixed(6)),
        window_5h_resets_at: w5 && w5.runs > 0 ? toResetIso(w5.oldest_started_at) : null,
        circuit_open: Boolean(autoWake?.circuitOpen?.get(id)),
        ...extra,
      };
    };

    for (const m of managedList) {
      const cfg = m?.config || {};
      const st = m?.state || {};
      if (!cfg.id) continue;
      seenAgentIds.add(cfg.id);
      agents.push(buildAgentRow(cfg.id, {
        provider: cfg.provider || '',
        model: cfg.model || '',
        ...budgets.get(cfg.id),
        auth_paused: Boolean(st.auth_paused),
        budget_paused: Boolean(st.budget_paused),
        status: st.status || 'idle',
        fallback_models: Array.isArray(cfg.fallbackModels) ? [...cfg.fallbackModels] : [],
      }));
    }
    // Include any non-managed agent_ids present in recent runs so totals reconcile
    for (const id of new Set([...byAgentToday.keys(), ...byAgent5h.keys()])) {
      if (seenAgentIds.has(id)) continue;
      agents.push(buildAgentRow(id, {
        provider: '', model: '', daily_budget_usd: null, budget_pct: null, total_budget_pct: null,
        auth_paused: false, budget_paused: false, status: 'external', fallback_models: [],
      }));
    }

    const alerts = [];
    const budgetAlertFields = (a) => ({
      total_budget_cost_usd: a.total_budget_cost_usd, total_budget_pct: a.total_budget_pct,
      max_budget_usd: a.max_budget_usd, budget_pct: a.budget_pct, daily_budget_usd: a.daily_budget_usd,
    });
    for (const a of agents) {
      if (a.budget_paused || a.total_budget_reached) {
        alerts.push({
          agent_id: a.id, kind: 'budget_paused', severity: 'critical',
          message: `@${a.id} reached its total spending cap. This limit has no daily reset.`,
          ...budgetAlertFields(a), today_cost_usd: a.budget_today_cost_usd ?? a.today_cost_usd,
        });
      } else if (a.budget_pct >= 80 || a.total_budget_pct >= 80) {
        const dailyHigh = a.budget_pct >= 80;
        const parts = [];
        if (a.daily_budget_reached) parts.push('reached its daily spending cap. It resets at 00:00 UTC.');
        else if (dailyHigh) parts.push(`has used ${a.budget_pct}% of its $${a.daily_budget_usd} daily budget.`);
        if (a.total_budget_pct >= 80) {
          const total = `${a.total_budget_pct}% of the $${a.max_budget_usd} total cap`;
          parts.push(dailyHigh ? `Across all days, it has used ${total}.` : `has used ${total}. This limit has no daily reset.`);
        }
        alerts.push({
          agent_id: a.id, kind: dailyHigh ? 'budget_high' : 'total_budget_high',
          severity: a.daily_budget_reached ? 'critical' : 'warning', message: `@${a.id} ${parts.join(' ')}`,
          ...budgetAlertFields(a), today_cost_usd: a.budget_today_cost_usd,
        });
      }
      if (a.auth_paused) {
        alerts.push({ agent_id: a.id, kind: 'auth_paused', severity: 'critical', message: `@${a.id} is paused due to an authentication error` });
      }
      if (a.circuit_open) {
        alerts.push({ agent_id: a.id, kind: 'circuit_open', severity: 'warning', message: `@${a.id} is no longer woken automatically, because its last wakes failed.` });
      }
    }
    return {
      ok: true, generated_at: new Date(nowMs).toISOString(), workspace_id: cleanWs || 'all', budget_scope: 'all_workspaces',
      window_5h, window_24h, window_7d, windows: { '5h': window_5h, '24h': window_24h, '7d': window_7d }, agents, alerts,
    };
  }

  const baseConfigOrigins = parseAllowedOrigins(config.allowedOrigins || []);
  let persistedOriginsState = loadPersistedOriginsState() || { added: [], removed: [] };
  syncAllowedOrigins([
    ...baseConfigOrigins.filter((o) => !persistedOriginsState.removed.includes(o)),
    ...persistedOriginsState.added,
  ]);

  const parseHostHeader = (req) => {
    const h = (req.headers.host || '').trim();
    if (!h) return null;
    try {
      const u = new URL(`http://${h}`);
      const hostname = u.hostname.toLowerCase();
      return { raw: h, hostname, key: u.port ? `${hostname}:${u.port}` : hostname };
    } catch { return null; }
  };

  function isDirectLoopbackRequest(req) {
    if (!isLoopbackRemoteIp(req.socket?.remoteAddress)) return false;
    if (req.headers['x-forwarded-for'] !== undefined || req.headers.forwarded !== undefined) return false;
    const parsed = parseHostHeader(req);
    return Boolean(parsed && isLoopbackHost(parsed.hostname));
  }

  function isValidHost(req) {
    const h = (req.headers.host || '').trim();
    if (!h) return req.httpVersionMajor < 1 || (req.httpVersionMajor === 1 && req.httpVersionMinor === 0);
    if (LOOPBACK_HOST_HEADER_RE.test(h)) return true;
    const parsed = parseHostHeader(req);
    if (!parsed) return false;
    const tunnelHostOk = Boolean(activeTunnelHost && (parsed.hostname === activeTunnelHost || parsed.key === activeTunnelHost || parsed.key === `${activeTunnelHost}:443`));
    return tunnelHostOk || isLoopbackHost(parsed.hostname) || (host !== '127.0.0.1' && parsed.hostname === host.toLowerCase()) || allowedHostPorts.has(parsed.key);
  }

  function isValidOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return true; // Non-browser clients (CLI, MCP, scripts)
    try {
      const u = new URL(origin);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      if (allowedOriginSet.has(u.origin) || (activeTunnelOrigin && u.origin === activeTunnelOrigin)) return true;
      const hostname = u.hostname.toLowerCase();
      const okHost = isLoopbackHost(hostname) || (host !== '127.0.0.1' && hostname === host.toLowerCase());
      const effectivePort = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
      return okHost && effectivePort === Number(serverPort);
    } catch { return false; }
  }

  function isHttpsProxyRequest(req) {
    const origin = (req.headers.origin || '').trim();
    if (origin && origin.startsWith('https://') && (allowedOriginSet.has(origin) || (activeTunnelOrigin && origin === activeTunnelOrigin))) return true;
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    const parsed = parseHostHeader(req);
    if (!parsed) return false;
    if (activeTunnelHost && (parsed.hostname === activeTunnelHost || parsed.key === activeTunnelHost || parsed.key === `${activeTunnelHost}:443`)) return true;
    if (allowedHttpsHosts.has(parsed.key)) return true;
    return proto === 'https' && (allowedHostPorts.has(parsed.key) || (isLoopbackHost(parsed.hostname) && (allowedHttpsHosts.size > 0 || Boolean(activeTunnelHost))));
  }

  const lanCandidates = () => detectLanUrls(serverPort, options.networkInterfacesImpl || os.networkInterfaces);
  // Only addresses another device can open, out of those the Host check accepts.
  // An allowed address need not belong to this machine's own network cards (Docker, a host name).
  const reachableLanUrls = () => {
    const allowed = [...allowedOriginSet].filter((o) => o.startsWith('http://') && !isLoopbackHost(new URL(o).hostname));
    // Bound to this computer, only a proxy on another port can answer there. The hub's own port usually means a forgotten AGENT_HUB_HOST.
    if (isLoopbackHost(host)) return allowed.filter((o) => Number(new URL(o).port || 80) !== Number(serverPort));
    const bound = host === '0.0.0.0' || host === '::' ? [] : [`http://${host}:${serverPort}`];
    return [...new Set([...bound, ...lanCandidates().filter((url) => allowedOriginSet.has(url)), ...allowed])];
  };

  const formatCookie = (req, name, value, sameSite, maxAge = 2592000) =>
    `${name}=${value}; HttpOnly; SameSite=${sameSite}; Path=/; Max-Age=${maxAge}${isHttpsProxyRequest(req) ? '; Secure' : ''}`;
  const sessionCookieHeader = (req, value, maxAge = 2592000) => formatCookie(req, cookieName, value, 'Strict', maxAge);
  const inviteCookieHeader = (req, value, maxAge = 2592000) =>
    formatCookie(req, inviteCookieName, value && /^ahinv_[a-f0-9]{20,120}$/i.test(String(value)) ? String(value) : '', 'Lax', maxAge);

  // Authenticate via master token, scoped token, owner session cookie, or teammate invite (strictly after owner creds).
  // Query-string `?token=` is restricted to `GET /` bootstrap and never accepted here.
  function authenticateRequest(req) {
    const checkCandidate = (raw, method) => {
      const candidate = raw ? String(raw).trim() : '';
      if (!candidate) return null;
      if (timingSafeTokenEqual(candidate, token)) return { method, actor: 'api', boundAgent: null, tokenId: null };
      const scoped = db.verifyParticipantToken(candidate);
      return scoped ? { method, actor: 'api', boundAgent: scoped.agent_id, tokenId: scoped.id } : null;
    };
    const teammateAuth = (invite, method) => ({
      method, actor: 'teammate', boundAgent: invite.handle, tokenId: null,
      inviteId: invite.id, displayName: invite.display_name || invite.handle,
    });

    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) {
      const matched = checkCandidate(auth.slice(7), 'bearer');
      if (matched) return matched;
    }
    if (typeof req.headers['x-hub-token'] === 'string') {
      const matched = checkCandidate(req.headers['x-hub-token'], 'header');
      if (matched) return matched;
    }
    const cookies = parseCookies(req.headers.cookie || '');
    const sessionCookie = cookies.get(cookieName);
    if (sessionCookie && timingSafeTokenEqual(sessionCookie, ownerSessionId)) {
      return { method: 'cookie', actor: 'human', boundAgent: null, tokenId: null };
    }
    const headerInvite = db.verifyHumanInviteToken(req.headers['x-invite-token']);
    if (headerInvite) return teammateAuth(headerInvite, 'invite_header');
    const cookieInvite = db.verifyHumanInviteToken(cookies.get(inviteCookieName));
    if (cookieInvite) return teammateAuth(cookieInvite, 'invite_cookie');
    return null;
  }

  const staticAssetCache = new Map(); // fullPath -> { mtimeMs, size, etag, contentType, raw, gzip }
  const publicRootResolved = path.resolve(config.publicDir);
  let publicRealRoot = publicRootResolved;
  try { publicRealRoot = (fs.realpathSync.native || fs.realpathSync)(publicRootResolved); } catch { /* fallback */ }

  async function readStaticAssetCached(fullPath) {
    let fh;
    try {
      fh = await fsp.open(fullPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      const st = await fh.stat();
      if (!st.isFile()) return null;
      const cached = staticAssetCache.get(fullPath);
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached;
      // Verify realpath containment on cache miss/refresh to block symlinked files and parent dirs (including Windows where O_NOFOLLOW is 0).
      const real = await (fsp.realpath.native || fsp.realpath)(fullPath);
      if (!isPathInsideRoot(real, publicRealRoot)) {
        staticAssetCache.delete(fullPath);
        return { forbidden: true };
      }
      const raw = await fh.readFile();
      const etag = `"${crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16)}"`;
      const ext = path.extname(fullPath).toLowerCase();
      let gzip = null;
      if (COMPRESSIBLE_STATIC_EXTS.has(ext) && raw.length >= STATIC_GZIP_MIN_BYTES) {
        const gz = zlib.gzipSync(raw, { level: 6 });
        if (gz.length < raw.length) gzip = gz;
      }
      const entry = { mtimeMs: st.mtimeMs, size: st.size, etag, contentType: MIME_TYPES[ext] || 'application/octet-stream', raw, gzip };
      if (staticAssetCache.size >= STATIC_CACHE_MAX_ENTRIES) staticAssetCache.delete(staticAssetCache.keys().next().value);
      staticAssetCache.set(fullPath, entry);
      return entry;
    } catch (err) {
      staticAssetCache.delete(fullPath);
      return err?.code === 'ELOOP' ? { forbidden: true } : null;
    } finally {
      if (fh) await fh.close().catch(() => {});
    }
  }

  async function serveStaticAsset(req, res, relPath, extraHeaders = {}) {
    let decoded;
    try { decoded = decodeURIComponent(relPath); } catch { return sendJson(res, 400, { error: 'Malformed path' }); }
    if (decoded.includes('\0') || decoded.includes('\\')) return sendJson(res, 403, { error: 'Forbidden path' });
    const fullPath = path.resolve(publicRootResolved, decoded.replace(/^\/+/, ''));
    if (!fullPath.startsWith(`${publicRootResolved}${path.sep}`)) return sendJson(res, 403, { error: 'Forbidden path' });
    const entry = await readStaticAssetCached(fullPath);
    if (entry?.forbidden) return sendJson(res, 403, { error: 'Forbidden path' });
    if (!entry) return sendJson(res, 404, { error: 'Asset not found' });
    const baseHeaders = {
      ...BASE_SECURITY_HEADERS, ETag: entry.etag, 'Cache-Control': 'no-cache',
      ...(entry.gzip ? { Vary: 'Accept-Encoding' } : {}), ...extraHeaders,
    };
    if (matchesIfNoneMatch(req.headers['if-none-match'], entry.etag)) {
      res.writeHead(304, baseHeaders);
      return res.end();
    }
    const useGzip = Boolean(entry.gzip && acceptsGzip(req));
    const payload = useGzip ? entry.gzip : entry.raw;
    res.writeHead(200, {
      ...baseHeaders, 'Content-Type': entry.contentType, 'Content-Length': String(payload.length),
      ...(useGzip ? { 'Content-Encoding': 'gzip' } : {}),
    });
    res.end(payload);
  }

  // Per-IP rate limiter for POST /api/auth/login (strict 10/min non-loopback; generous 120/min loopback)
  const loginRateBuckets = new Map();
  const LOGIN_WINDOW_MS = 60_000;
  const LOGIN_LIMIT_LOOPBACK = Math.max(1, Number(options.loginRateLimitLoopback) || 120);
  const LOGIN_LIMIT_REMOTE = Math.max(1, Number(options.loginRateLimitNonLoopback) || 10);

  function checkLoginRateLimit(req) {
    const directLoopback = isDirectLoopbackRequest(req);
    const limit = directLoopback ? LOGIN_LIMIT_LOOPBACK : LOGIN_LIMIT_REMOTE;
    const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const ipKey = directLoopback
      ? `loopback:${req.socket?.remoteAddress || '127.0.0.1'}`
      : `remote:${xff || req.socket?.remoteAddress || 'unknown'}`;
    const nowMs = Date.now();
    let bucket = loginRateBuckets.get(ipKey);
    if (!bucket || nowMs >= bucket.resetAt) {
      bucket = { count: 0, resetAt: nowMs + LOGIN_WINDOW_MS };
      loginRateBuckets.set(ipKey, bucket);
      if (loginRateBuckets.size > 1000) {
        for (const [k, b] of loginRateBuckets) if (nowMs >= b.resetAt) loginRateBuckets.delete(k);
      }
    }
    bucket.count += 1;
    return {
      allowed: bucket.count <= limit,
      limit,
      remaining: Math.max(0, limit - bucket.count),
      retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - nowMs) / 1000)),
    };
  }

  function pruneMcpSessions() {
    const cutoff = Date.now() - MCP_SESSION_TTL_MS;
    for (const [sid, session] of mcpSessions.entries()) {
      if (session.lastActive < cutoff) mcpSessions.delete(sid);
    }
  }

  const sessionPruneTimer = setInterval(pruneMcpSessions, 60 * 60 * 1000);
  if (sessionPruneTimer.unref) sessionPruneTimer.unref();

  // ---------------- Shared Route & Domain Helpers (allocated once per server) ----------------
  const SANDBOX_CSP = "default-src 'none'; sandbox";
  const VISUAL_CSP = [
    "default-src 'none'", "style-src 'unsafe-inline'", 'img-src data:', "font-src 'none'",
    "connect-src 'none'", "script-src 'none'", "form-action 'none'", "frame-ancestors 'self'",
  ].join('; ');
  const SSE_HEADERS = {
    ...BASE_SECURITY_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
  };
  const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
  const BLOCKED_ATTACHMENT_EXTS = new Set([
    '.exe', '.dll', '.msi', '.bat', '.cmd', '.com', '.scr', '.pif', '.vbs', '.vbe', '.hta', '.jar', '.app', '.dmg', '.iso', '.lnk',
  ]);
  const ALLOWED_TEXT_EXTS = new Set([
    '.txt', '.md', '.markdown', '.json', '.jsonc', '.jsonl', '.yaml', '.yml', '.toml', '.csv', '.tsv', '.log',
    '.xml', '.html', '.htm', '.css', '.scss', '.less', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py',
    '.rs', '.go', '.java', '.kt', '.c', '.h', '.cpp', '.hpp', '.cs', '.rb', '.php', '.sh', '.bash', '.zsh',
    '.ps1', '.sql', '.graphql', '.proto', '.sol', '.cairo', '.move', '.diff', '.patch', '.ini', '.cfg', '.conf',
  ]);
  const ALLOWED_ATTACHMENT_MIMES = new Set([
    'application/json', 'application/xml', 'application/javascript', 'application/typescript',
    'application/x-yaml', 'application/yaml', 'application/toml', 'application/csv', 'application/pdf',
    'image/png', 'image/jpeg', 'image/gif', 'image/webp',
  ]);

  const ownerWeb = (what) => `${what} is limited to the owner in the web UI`;
  const ownerApi = (what) => `${what} is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)`;
  const withOwner = (msg, fn) => (c, m) => { c.requireOwner(msg); return fn(c, m); };
  const withLocalOwner = (msg, remoteMsg, fn) => (c, m) => { c.requireLocalOwner(c.req, msg, remoteMsg); return fn(c, m); };
  const withNoTeammate = (msg, fn) => (c, m) => { c.forbidTeammate(msg); return fn(c, m); };
  const withNoScoped = (msg, fn) => (c, m) => { c.forbidScoped(msg); return fn(c, m); };

  const wsDefault = (raw) => String(raw || 'default').trim().toLowerCase() || 'default';
  const decodeParam = (raw, label) => {
    try { return decodeURIComponent(raw); } catch { throw new HttpError(400, label); }
  };
  const parsePositiveIntParam = (raw, label) => {
    if (!/^[1-9]\d{0,6}$/.test(raw)) throw new HttpError(400, label);
    return Number(raw);
  };
  const readOptionalJson = (req) => readJsonBody(req).catch(() => ({}));
  const readJsonObject = async (req, { optional = false, limit } = {}) => {
    const body = optional ? await readJsonBody(req, limit).catch(() => ({})) : await readJsonBody(req, limit);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Request body must be a JSON object');
    return body;
  };
  const broadcastChannels = () => {
    const channels = db.listChannels({ includeArchived: true });
    broadcastEvent('channels_updated', { channels });
    return channels;
  };
  const mergeBackChannel = (sourceName, {
    targetChannel = '', summary = '', workspaceId, sender = config.defaultHuman,
    archive = true, wake = false, actor = 'human', boundAgent = '',
  } = {}) => {
    const result = db.mergeChannelBack(sourceName, {
      targetChannel, workspaceId, summary, sender, archive, agent: boundAgent,
      meta: { actor, ...(boundAgent ? { bound_agent: boundAgent } : {}) },
      activeWaiters: getActiveWaiters(),
    });
    broadcastPostedMessage(result.message, { wake });
    if (result.source.archived) {
      autoWake?.cancelDisallowedPendingForChannel?.(result.source.name, 'channel_archived');
    }
    return result;
  };
  const broadcastWorkspaces = () => {
    const workspaces = db.listWorkspaces({ includeArchived: true });
    broadcastEvent('workspaces_updated', { workspaces });
    return workspaces;
  };
  const syncAutomations = async (eventPayload) => {
    await automationEngine.reload().catch(() => {});
    broadcastEvent('automations_updated', eventPayload, null, true);
  };
  const assertNoRawPaths = (body) => {
    if (body.path !== undefined || body.targetPath !== undefined || body.homeDir !== undefined) {
      throw new HttpError(400, 'Raw config paths are not allowed');
    }
  };
  const recordMcpTrace = (entry) => broadcastEvent('mcp_trace', mcpTraces.record(entry));
  const worktreeOpts = () => ({ env: options.runnerEnv || process.env, dataDir: config.dataDir });
  const UNHANDLED = Symbol('unhandled');
  const baseHooksOpts = (homeDir) => ({
    hubUrl: `http://${localHost}:${serverPort}`, cliPath: path.join(config.rootDir, 'cli.mjs'), homeDir,
  });
  const userHooksOpts = () => baseHooksOpts(buildLocalSetupOptions({ scope: 'user' }).homeDir || os.homedir());
  const bindActorOwner = (c, body, extra = {}) => {
    if (c.actor === 'teammate') return { ...body, owner: c.boundAgent, ...extra };
    if (c.boundAgent) c.requireBoundMatch(body.owner, 'owner');
    return body;
  };

  const getEffectiveSettings = (allowedOrigins = config.allowedOrigins) => ({
    hubName: config.hubName, defaultHuman: config.defaultHuman,
    maxHops: runner ? runner.maxHops : config.runners.maxHops,
    preset: config.preset, host, port: serverPort, baseUrl: `http://${localHost}:${serverPort}`,
    rootDir: process.env.AGENT_HUB_DISPLAY_ROOT || config.rootDir, version: VERSION, uiHash: uiBuildHash,
    allowedOrigins, bridgeEnabled: Boolean(bridge?.enabled), runnersEnabled: Boolean(runner),
    protectedFolders: config.runners.protectedFolders,
  });

  const keychainCall = async (syncName, asyncName, ...args) => {
    if (!secretKeychain) return syncName === 'get' ? null : false;
    return typeof secretKeychain[asyncName] === 'function' ? await secretKeychain[asyncName](...args) : secretKeychain[syncName](...args);
  };
  const keychainGet = (k) => keychainCall('get', 'getAsync', k);
  const keychainSet = (k, v) => keychainCall('set', 'setAsync', k, v);
  const keychainDelete = (k) => keychainCall('delete', 'deleteAsync', k);

  const resolveWorktreeRepoRoot = (workspaceId) => {
    const cleanWs = cleanWorkspaceId(workspaceId, '');
    const ws = cleanWs ? db.getWorkspace(cleanWs) : null;
    return ws?.cwd || db.getWorkspace('default')?.cwd || config.rootDir || process.cwd();
  };

  // In use: a managed turn is running there, or an agent that is still around holds a claim on it.
  // Claims without file paths never expire, so a forgotten one stops counting once its owner is gone.
  const markWorktreesInUse = (worktrees, activeClaims = db.listClaims({ status: 'active' })) => {
    const runDirs = runner?.activeWorkdirs() || [];
    const working = new Set(db.listAgents(getActiveWaiters())
      .filter((a) => (a.metadata?.managed ? a.status === 'working' : a.status !== 'offline')).map((a) => a.id));
    const claimedKeys = new Set(activeClaims
      .filter((cl) => cl.worktree && !cl.expired && working.has(cl.owner)).map((cl) => normalizeWorktreeKey(cl.worktree)));
    claimedKeys.delete('main');
    return worktrees.map((wt) => ({
      ...wt, in_progress: runDirs.some((dir) => isInsideDir(dir, wt.path)) || claimedKeys.has(detectWorktreeKey(wt.path)),
    }));
  };

  const resolveTargetCwd = async ({ cwd = '', channel = '', workspace = '', workspace_id = '', repo = '' } = {}) => {
    const cleanChannel = channel ? normalizeChannel(channel) : '';
    const chRow = cleanChannel ? db.getChannel(cleanChannel) : null;
    const cleanWs = wsDefault(workspace || workspace_id || chRow?.workspace_id || 'default');
    const binding = cleanChannel ? db.getChannelWorktree(cleanChannel, cleanWs) : null;

    let targetCwd = '';
    let repoInfo = null;
    if (repo && String(repo).trim()) {
      const rawRepo = String(repo);
      if (/[\0\r\n]/.test(rawRepo)) throw new HttpError(400, 'Invalid repo parameter');
      const wsRoot = resolveWorktreeRepoRoot(cleanWs);
      const matchedRepo = resolveWorkspaceRepo(wsRoot, rawRepo, { ignoreRepositories: loadProjectConfig(wsRoot).ignoreRepositories });
      if (!matchedRepo) throw new HttpError(403, 'Repository is outside discovered workspace repositories');
      targetCwd = matchedRepo.path;
      repoInfo = matchedRepo;
    } else if (cwd && String(cwd).trim()) {
      const raw = String(cwd).trim();
      if (/[\0\r\n]/.test(raw)) throw new HttpError(400, 'Invalid cwd parameter');
      targetCwd = path.resolve(raw);
    } else if (binding?.worktree_path) {
      if (await fsp.stat(binding.worktree_path).then((s) => s.isDirectory()).catch(() => false)) targetCwd = binding.worktree_path;
    }
    if (!targetCwd) targetCwd = resolveWorktreeRepoRoot(cleanWs);
    if (!(await fsp.stat(targetCwd).catch(() => null))?.isDirectory()) {
      throw new HttpError(400, `Working directory does not exist: ${targetCwd}`);
    }
    return {
      cwd: targetCwd,
      channel: cleanChannel || (cleanWs === 'default' ? 'general' : `${cleanWs}__general`),
      workspaceId: cleanWs, worktreeBinding: binding, repoInfo,
    };
  };

  const resolveQueryTarget = (sp, includeRepo = true) =>
    resolveTargetCwd({
      cwd: sp.get('cwd') || '', channel: sp.get('channel') || '',
      workspace: sp.get('workspace') || sp.get('workspace_id') || '',
      ...(includeRepo ? { repo: sp.get('repo') || '' } : {}),
    });

  const repoSummary = (r) => (r ? { repo: { id: r.id, name: r.name, relPath: r.relPath, isRoot: r.isRoot } } : {});

  const resolveRosterChannel = (rawName) => {
    const norm = normalizeChannel(rawName);
    return db.getChannel(norm) || (norm === 'general' ? db.ensureChannel('general', '', 'system') : null);
  };
  const requireChannel = (raw, { roster = false } = {}) => {
    const name = decodeParam(raw, 'Malformed channel name');
    const ch = roster ? resolveRosterChannel(name) : db.getChannel(name);
    if (!ch) throw new HttpError(404, `Channel '${name}' not found`);
    return ch;
  };
  const resolveWritableChannel = (rawChannel) => {
    const targetChannel = normalizeChannel(rawChannel || 'general');
    const ch = db.getChannel(targetChannel) || (targetChannel === 'general' ? db.ensureChannel('general', '', 'system') : null);
    if (!ch) throw new HttpError(404, `Channel '${targetChannel}' not found`);
    if (ch.archived) throw new HttpError(409, `Channel '#${ch.name}' is archived`);
    return ch;
  };
  const requireSecretName = (raw) => db.normalizeSecretName(decodeParam(raw, 'Malformed secret name'));
  const requireAgentParam = (raw) => {
    const id = normalizeAgent(decodeParam(raw, 'Invalid agent id'), config.aliases);
    if (!id) throw new HttpError(400, 'Invalid agent id');
    return id;
  };
  const getTargetAgent = (c, raw, fallback) =>
    c.actor === 'teammate' ? c.boundAgent : c.boundAgent ? c.requireBoundMatch(raw, 'agent') : normalizeAgent(raw, config.aliases) || fallback;

  const createAndBindChannelWorktree = async (ch, body, defaultAgent, defaultSlug) => {
    const safeSlug = String(body.slug || ch.name.replace(/[^a-z0-9._-]/gi, '-').replace(/^-+/, '') || defaultSlug).slice(0, 44);
    const created = await createWorktree(
      resolveWorktreeRepoRoot(ch.workspace_id),
      { agent: body.agent || defaultAgent, slug: safeSlug, base_branch: body.base_branch || '' },
      { env: options.runnerEnv || process.env },
    );
    const binding = db.setChannelWorktree({
      workspace_id: ch.workspace_id, channel: ch.name,
      worktree_id: created.worktree.id, worktree_path: created.worktree.path, branch: created.worktree.branch || '',
    });
    broadcastEvent('worktrees_updated', {
      action: 'bound', channel: ch.name, worktree_id: binding.worktree_id, workspace_id: ch.workspace_id,
    });
    return binding;
  };

  const openSseStream = (req, res, { onClose, intervalMs = 20000, keepalive = ': keepalive\n\n' }) => {
    res.writeHead(200, SSE_HEADERS);
    const cleanup = () => { clearInterval(ka); onClose(); };
    const ka = setInterval(() => {
      if (res.writableEnded || res.destroyed) return cleanup();
      try { res.write(keepalive); } catch { cleanup(); }
    }, intervalMs);
    req.on('close', cleanup);
    return cleanup;
  };

  const redeemTeammateInvite = (invite) => {
    db.registerAgent({
      id: invite.handle, display_name: invite.display_name || invite.handle,
      role: 'human', client: 'teammate', status: 'online',
      metadata: { teammate: true, display_name: invite.display_name || invite.handle },
    });
    broadcastAgents();
    return invite.expires_at ? Math.max(60, Math.min(31536000, Math.floor((invite.expires_at - Date.now()) / 1000))) : 2592000;
  };

  const toPublicWebhook = (cfg, hasToken) => ({
    enabled: Boolean(cfg.enabled), kind: cfg.kind, url: cfg.url,
    chat_id: cfg.chat_id, events: cfg.events, has_token: Boolean(hasToken),
  });

  const listEnrichedSetupClients = async (setupOpts) => {
    const clients = listSetupClients({ ...setupOpts, port: serverPort }).clients.map((cl) => ({
      ...cl, detectedBy: [...cl.detectedBy], configuredPaths: [...cl.configuredPaths],
      restart_hint: cl.restartHint, supports_auto_connect: cl.supportsAutoConnect !== false,
    }));
    const byId = new Map(clients.map((cl) => [cl.id, cl]));
    const byLowerLabel = new Map(clients.map((cl) => [cl.label.toLowerCase(), cl]));
    try {
      const invFile = options.desktopInventoryFile !== undefined
        ? options.desktopInventoryFile : options.setupHomeDir ? null : desktopInventoryFile();
      if (invFile) {
        const inv = await readDesktopClients(invFile);
        for (const rawName of inv.available && Array.isArray(inv.clients) ? inv.clients : []) {
          const key = String(rawName || '').trim().toLowerCase();
          if (!key) continue;
          const mappedId = DESKTOP_CLIENT_INVENTORY_MAP[key] || resolveSetupClientId(key);
          const entry = (mappedId ? byId.get(mappedId) : null) || byLowerLabel.get(key) || null;
          if (entry) {
            entry.detected = true;
            if (!entry.detectedBy.includes('desktop-app')) entry.detectedBy.push('desktop-app');
          }
        }
      }
    } catch { /* desktop inventory is optional */ }
    return clients;
  };

  const parseSetupPayload = (body, { allowMultiple = false } = {}) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Request body must be a JSON object');
    if (body.path !== undefined || body.targetPath !== undefined || body.cwd !== undefined) {
      throw new HttpError(400, 'Raw config paths and arbitrary cwd are not allowed; use workspace_id for project scope');
    }
    const action = body.action === undefined || body.action === '' ? 'connect' : String(body.action).trim().toLowerCase();
    if (action !== 'connect' && action !== 'disconnect') {
      throw new HttpError(400, `Unsupported setup action '${action}' (expected 'connect' or 'disconnect')`);
    }
    const scope = body.scope === undefined || body.scope === '' ? 'user' : String(body.scope).trim().toLowerCase();
    if (scope !== 'user' && scope !== 'project') {
      throw new HttpError(400, `Unsupported setup scope '${scope}' (expected 'user' or 'project')`);
    }
    let cwd = config.rootDir;
    if (scope === 'project') {
      const wsId = String(body.workspace_id || body.workspaceId || 'default').trim().toLowerCase();
      const ws = db.getWorkspace(wsId);
      if (!ws) throw new HttpError(404, `Workspace '${wsId}' not found`);
      cwd = ws.cwd || config.rootDir;
    }
    let agent = '';
    if (body.agent !== undefined && body.agent !== null && String(body.agent).trim() !== '') {
      const rawAgent = String(body.agent).trim();
      const normAgent = normalizeAgent(rawAgent, config.aliases);
      if (!normAgent || normAgent.length > 40) throw new HttpError(400, `Invalid agent handle '${rawAgent}'`);
      agent = normAgent;
    }
    const clientIds = [];
    const addClient = (raw) => {
      if (typeof raw !== 'string' || !raw.trim()) throw new HttpError(400, 'Client ID must be a non-empty string');
      const resolved = resolveSetupClientId(raw);
      if (!resolved) {
        throw new HttpError(400, `Unknown client '${raw}'. Must be one of the ${SUPPORTED_SETUP_CLIENTS.length} supported apps.`);
      }
      if (!clientIds.includes(resolved)) clientIds.push(resolved);
    };
    if (allowMultiple && Array.isArray(body.clients)) {
      if (body.clients.length === 0) throw new HttpError(400, 'clients array must not be empty');
      if (body.clients.length > SUPPORTED_SETUP_CLIENTS.length) throw new HttpError(400, 'Too many clients specified');
      for (const item of body.clients) addClient(item);
    } else if (body.client !== undefined) {
      addClient(body.client);
    } else {
      throw new HttpError(400, allowMultiple ? 'client or clients is required' : 'client is required');
    }
    return { action, scope, cwd, agent, clientIds };
  };

  const saveSkillForWorkspace = async (wsId, body, fixedId = '') => {
    const storage = skillStorage(wsId);
    const kind = body.kind === 'command' ? 'command' : 'skill';
    let filePath = null;
    let source = fixedId ? body.source || 'db' : 'db';
    if (body.write_disk !== false) {
      const savedDisk = await storage.save({
        id: fixedId || body.id || '', name: body.name || fixedId || '',
        description: body.description || '', prompt: body.prompt || '',
        agent: body.agent || '', mode: body.mode || '', kind,
      });
      filePath = savedDisk.filePath;
      source = savedDisk.skill.source;
    }
    const skill = db.upsertSkill({
      id: fixedId || body.id || body.name || '', workspace_id: wsId,
      name: body.name || fixedId || body.id || '', description: body.description || '',
      prompt: body.prompt || '', agent: body.agent || '', mode: body.mode || '', source,
    });
    broadcastEvent('skills_updated', { id: skill.id, workspace_id: wsId });
    return { ok: true, skill, file_path: filePath };
  };

  const collectPushSubscriberIds = () => {
    const set = new Set();
    for (const [pId, subs] of autoWake?.pushSubscribers?.entries() || []) if (subs?.size > 0) set.add(pId);
    return set;
  };

  const isManagedListening = (m, chName, runnersActive) =>
    Boolean(
      runnersActive && m.config?.enabled !== false && !m.config?.noChannels &&
      !m.state?.budget_paused && !m.state?.auth_paused &&
      (!m.config?.channels?.length || m.config.channels.includes(chName)),
    );

  const buildChannelMembersPayload = (ch) => {
    const roster = db.getChannelRoster(ch.name, ch.workspace_id);
    const reach = autoWake ? autoWake.getReachability({ workspaceId: ch.workspace_id, channel: ch.name }) : { agents: [] };
    const reachById = new Map((reach.agents || []).map((a) => [a.id, a]));
    const activeWaiters = getActiveWaiters();
    const dbAgentById = new Map(db.listAgents(activeWaiters).map((a) => [a.id, a]));
    const runnersActive = Boolean(runner && !runner.closed && !runner.paused);
    const managedById = new Map((runner && !runner.closed ? runner.listAgents() : []).map((m) => [m.config.id, m]));
    const defaultHuman = config.defaultHuman || 'human';
    const memberSet = new Set(roster.members || []);
    const kickedSet = new Set(roster.kicked || []);
    const isRetiredOrRemoved = (id) =>
      db.isAgentRemoved(id) || Boolean(dbAgentById.get(id)?.metadata?.retired_at && !managedById.has(id));

    const availableSet = new Set();
    for (const id of [...(reach.agents || []).map((a) => a?.id), ...memberSet, ...kickedSet]) {
      if (id && id !== 'system' && id !== defaultHuman && !isRetiredOrRemoved(id)) availableSet.add(id);
    }

    const effectiveAllSet = new Set();
    for (const id of roster.restricted ? memberSet : availableSet) {
      if (!id || id === 'system' || id === defaultHuman) continue;
      if (kickedSet.has(id) || isRetiredOrRemoved(id) || db.getAgentExcludedChannels(id).has(ch.name)) continue;
      if (roster.restricted || memberSet.has(id)) { effectiveAllSet.add(id); continue; }
      const managed = managedById.get(id);
      if (managed) {
        const role = managed.config?.role;
        if ((!role || role === id || !kickedSet.has(role)) && isManagedListening(managed, ch.name, runnersActive)) effectiveAllSet.add(id);
        continue;
      }
      if (activeWaiters.has(id) || autoWake?.hasActiveWaiter?.(id) || autoWake?.hasActivePushSubscriber?.(id)) {
        effectiveAllSet.add(id);
        continue;
      }
      const dbA = dbAgentById.get(id);
      const md = dbA?.metadata;
      if (dbA && !md?.placeholder && !md?.removed_at && !md?.retired_at && !md?.managed && dbA.status !== 'offline') {
        effectiveAllSet.add(id);
      }
    }

    let offlineCount = 0;
    const available = [];
    for (const id of [...availableSet].sort()) {
      const reachEntry = reachById.get(id) || null;
      const dbA = dbAgentById.get(id) || null;
      const md = dbA?.metadata;
      const managed = managedById.get(id) || null;
      const isManaged = Boolean(managed || md?.managed);
      const isExternalApp = Boolean(dbA && !md?.managed && !md?.placeholder && !md?.removed_at && !md?.retired_at);
      const authPaused = Boolean(managed?.state?.auth_paused || (isManaged && md?.auth_paused) || reachEntry?.auth_paused);
      const waiterActive = Boolean(activeWaiters.has(id) || autoWake?.hasActiveWaiter?.(id));
      const pushActive = Boolean(autoWake?.hasActivePushSubscriber?.(id));
      const managedDisabledOrPaused = Boolean(
        managed
          ? managed.config?.enabled === false || managed.state?.budget_paused || managed.state?.auth_paused
          : isManaged && (dbA?.status === 'offline' || md?.budget_paused || md?.auth_paused),
      );
      const managedStatus = managedDisabledOrPaused
        ? 'offline'
        : managed?.state?.status === 'running'
          ? 'working'
          : dbA?.status && dbA.status !== 'offline' ? dbA.status : 'online';
      const status = waiterActive ? 'waiting' : managed ? managedStatus : dbA ? dbA.status || 'offline' : pushActive ? 'online' : 'offline';
      const membership = kickedSet.has(id)
        ? 'kicked'
        : memberSet.has(id)
          ? 'member'
          : managed?.config?.role && managed.config.role !== id && kickedSet.has(managed.config.role)
            ? 'kicked'
            : reachEntry?.membership || 'default';
      if (
        !roster.restricted && !kickedSet.has(id) && !memberSet.has(id) && !db.getAgentExcludedChannels(id).has(ch.name) &&
        !waiterActive && !pushActive && ((isExternalApp && status === 'offline') || (isManaged && managedDisabledOrPaused))
      ) {
        offlineCount += 1;
      }
      available.push({
        id, label: reachEntry?.label || dbA?.display_name || managed?.config?.display_name || id,
        state: reachEntry?.state || 'manual', membership, online: status !== 'offline', status,
        external_app: isExternalApp, managed: isManaged, auth_paused: authPaused, last_seen: dbA?.last_seen || null,
      });
    }
    return {
      ok: true, channel: roster.channel, workspace_id: roster.workspace_id, restricted: Boolean(roster.restricted),
      members: [...roster.members].sort(), kicked: [...roster.kicked].sort(),
      effective_all: [...effectiveAllSet].sort(), offline_count: offlineCount, available,
    };
  };

  const broadcastRosterUpdate = (ch, { withRosterEvent = false } = {}) => {
    const payload = buildChannelMembersPayload(ch);
    const { ok: _ok, ...eventData } = payload;
    broadcastEvent('channel_members_updated', eventData);
    if (withRosterEvent) broadcastEvent('channel_roster_updated', eventData);
    autoWake?.broadcastReachability(ch.name);
    broadcastChannels();
    return payload;
  };

  const withBrowserShot = async (extra) => {
    const shot = await browserCdp.screenshot();
    return { ...extra, screenshotDataUrl: shot.dataUrl, console: browserCdp.console({ limit: 30 }) };
  };

  const formatBrowserChatBody = (body, pageUrl) => {
    const rnd = (v) => Math.round(Number(v) || 0);
    const lines = [String(body.note || '').trim().slice(0, 4000)].filter(Boolean); // the subject names the page
    if (pageUrl) lines.push(`- **Page:** ${pageUrl}`);
    if (body.element && typeof body.element === 'object') {
      const el = body.element;
      const sel = String(el.selector || el.tag || '').trim().slice(0, 300);
      if (sel) lines.push(`- **Element:** \`${sel}\``);
      if (el.text) lines.push(`- **Text:** "${String(el.text).trim().replace(/\s+/g, ' ').slice(0, 160)}"`);
      if (el.rect && typeof el.rect === 'object') {
        lines.push(`- **Box:** ${rnd(el.rect.width)}x${rnd(el.rect.height)} at (${rnd(el.rect.x)}, ${rnd(el.rect.y)})`);
      }
      if (el.styles && typeof el.styles === 'object') {
        const styleKeys = [
          'display', 'position', 'fontFamily', 'fontSize', 'fontWeight', 'color',
          'backgroundColor', 'padding', 'margin', 'borderRadius', 'width', 'height', 'gap', 'zIndex',
        ];
        const pairs = styleKeys
          .filter((k) => el.styles[k] !== undefined && el.styles[k] !== null && String(el.styles[k]).trim() !== '')
          .map((k) => `${k}: ${String(el.styles[k]).trim().slice(0, 80)}`);
        if (pairs.length) lines.push(`- **Styles:** \`${pairs.join('; ')}\``);
      }
    }
    if (Array.isArray(body.annotations) && body.annotations.length > 0) {
      lines.push('', '**Annotations:**');
      for (const [i, rawAnn] of body.annotations.slice(0, 30).entries()) {
        const ann = rawAnn || {};
        const kind = ann.kind === 'box' || ann.type === 'box' ? 'box' : 'pin';
        const sel = String(ann.selector || '').trim().slice(0, 160);
        const label = String(ann.label || ann.note || ann.text || '').trim().slice(0, 240);
        const [annW, annH] = [ann.width ?? ann.w, ann.height ?? ann.h];
        const coords = kind === 'box' && annW != null && annH != null
          ? `(${rnd(ann.x)}, ${rnd(ann.y)}, ${rnd(annW)}x${rnd(annH)})`
          : ann.x != null && ann.y != null ? `(${rnd(ann.x)}, ${rnd(ann.y)})` : '';
        lines.push([`${Number.isInteger(ann.num) ? ann.num : i + 1}. [${kind}]`, sel && `\`${sel}\``, coords, label && `— ${label}`].filter(Boolean).join(' '));
      }
    }
    if (body.includeConsoleErrors === true || body.includeConsole === true) {
      const con = browserCdp.console({ limit: 10, level: 'error' });
      const errLines = [
        ...(con.entries || []).map((e) => `  - [console.${e.level}] ${String(e.text || '').slice(0, 240)}`),
        ...(con.network_errors || []).slice(-5).map((n) =>
          `  - [network ${n.status || 'ERR'}] ${String(n.url || '').slice(0, 200)} ${String(n.errorText || '').slice(0, 120)}`.trim(),
        ),
      ];
      if (errLines.length) lines.push('', '**Recent console/network errors:**', ...errLines);
    }
    return lines.join('\n').trim() || 'Browser design snapshot';
  };

  const assertMessageVisible = (
    seq,
    {
      boundAgent, viewer,
      notFoundMsg = `Message #${seq} not found`,
      sealedMsg = `Message #${seq} is sealed in an active blind compare round`,
      rejectDeleted = false,
    },
  ) => {
    const msg = db.getMessage(seq);
    if (!msg || (rejectDeleted && msg.deleted_at)) throw new HttpError(404, notFoundMsg);
    if (boundAgent) db.assertAgentAllowed(boundAgent, msg.channel);
    if (viewer && db.isMessageHiddenForViewer(msg, viewer)) throw new HttpError(403, sealedMsg);
    return msg;
  };
  const pickParams = (sp, keys, emptyVal = null) => Object.fromEntries(keys.map((k) => [k, sp.get(k) || emptyVal]));

  const assertMessageOwner = (seq, boundAgent, verb) => {
    if (!boundAgent) return;
    const existing = db.getMessage(seq);
    if (!existing) throw new HttpError(404, `Message #${seq} not found`);
    if (existing.sender !== boundAgent) {
      throw new HttpError(403, `Scoped token for @${boundAgent} cannot ${verb} @${existing.sender}'s message`);
    }
  };

  const resolveOwnedClaim = (idOrKey, cleanWs, boundAgent, verb) => {
    if (!boundAgent) return idOrKey;
    const existing = db.getClaim(idOrKey, cleanWs);
    if (!existing) throw new HttpError(404, `Claim '${idOrKey}' not found`);
    if (existing.owner !== boundAgent) {
      throw new HttpError(403, `Scoped token for @${boundAgent} cannot ${verb} claim owned by @${existing.owner}`);
    }
    return existing.id;
  };

  const assertFindingOwner = (id, boundAgent, verb) => {
    if (!boundAgent) return;
    const existing = db.getFinding(id);
    if (!existing) throw new HttpError(404, `Ledger entry #${id} not found`);
    if (existing.owner && existing.owner !== boundAgent) {
      throw new HttpError(403, `Scoped token for @${boundAgent} cannot ${verb} ledger entry owned by @${existing.owner}`);
    }
  };

  const HOOK_METHODS = {
    '/api/hooks/claude': 'handleClaudeHook',
    '/api/hooks/cursor': 'handleCursorHook',
    '/api/hooks/antigravity': 'handleAntigravityHook',
  };

  const INVALID_INVITE_HTML = [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>Invalid Invite — Agent Hub</title></head><body><main>',
    '<h1>Invite link unavailable</h1><p>Invalid, expired, or revoked invite link.</p>',
    '</main></body></html>',
  ].join('');

  const INVALID_PAIR_HTML = [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>Pairing Code Expired — Agent Hub</title></head><body><main>',
    '<h1>Pairing code expired</h1><p>This single-use phone sign-in code is invalid, already used, or expired. Generate a fresh QR code in Settings.</p>',
    '</main></body></html>',
  ].join('');

  const STATIC_PUBLIC_ROUTES = {
    '/favicon.svg': ['favicon.svg'],
    '/favicon.ico': ['favicon.svg'],
    '/manifest.webmanifest': ['manifest.webmanifest'],
    '/sw.js': ['sw.js', { 'Service-Worker-Allowed': '/' }],
  };

  const formatSetupResult = (r) => ({
    client: r.client, label: r.label, agent: r.agent, path: r.path, format: r.format || null, status: r.status, backup: r.backup || null,
  });

  const finishRosterMutation = (ch, extra) => {
    const payload = broadcastRosterUpdate(ch, { withRosterEvent: true });
    const reachability = autoWake ? autoWake.getReachability({ workspaceId: ch.workspace_id, channel: ch.name }) : null;
    return { ...payload, ok: true, channel: payload.channel, ...extra, reachability };
  };

  // ---------------- Public, Auth & Loopback Hook Routes (pre-auth) ----------------
  async function handlePublicRoute(req, res, urlObj, pathname) {
    const jsonDone = (status, data, headers) => { sendJson(res, status, data, headers); return true; };
    if (req.method === 'GET') {
      if (pathname === '/health') {
        const rawNonce = urlObj.searchParams.get('nonce') || '';
        const proof = /^[0-9a-f]{16,64}$/i.test(rawNonce)
          ? { proof: crypto.createHmac('sha256', String(token || '').trim()).update(rawNonce).digest('hex') }
          : {};
        if (roomStop && proof.proof && isDirectLoopbackRequest(req)) {
          Object.assign(proof, roomStop.health(rawNonce));
        }
        return jsonDone(200, {
          ok: true, service: 'agent-hub', version: VERSION, ui_hash: uiBuildHash, preset: config.preset,
          started_at: startedAt, latest_seq: db.getLatestSeq(), fts: db.ftsAvailable, pid: process.pid, instance_id: instance, ...proof,
        });
      }
      if (pathname === '/.well-known/agent-card.json' || pathname === '/.well-known/agent.json') {
        const scheme = isHttpsProxyRequest(req) ? 'https' : 'http';
        return jsonDone(200, buildAgentCard(config, `${scheme}://${(req.headers.host || `${host}:${serverPort}`).trim()}`));
      }
      if (pathname === '/') {
        const qTok = urlObj.searchParams.get('token');
        if (qTok !== null) {
          const valid = qTok && timingSafeTokenEqual(qTok.trim(), token);
          const nextParams = new URLSearchParams(urlObj.searchParams);
          nextParams.delete('token');
          const nextQs = nextParams.toString();
          res.writeHead(302, {
            ...BASE_SECURITY_HEADERS, Location: nextQs ? `/?${nextQs}` : '/',
            ...(valid ? { 'Set-Cookie': sessionCookieHeader(req, ownerSessionId) } : {}), 'Cache-Control': 'no-store',
          });
          res.end();
          return true;
        }
        await serveStaticAsset(req, res, 'index.html', { 'Content-Security-Policy': STRICT_HTML_CSP });
        return true;
      }
      if (STATIC_PUBLIC_ROUTES[pathname]) { await serveStaticAsset(req, res, ...STATIC_PUBLIC_ROUTES[pathname]); return true; }
      if (pathname.startsWith('/assets/')) { await serveStaticAsset(req, res, pathname); return true; }
      if (pathname === '/join') {
        const rawInvite = String(urlObj.searchParams.get('invite') || '').trim();
        const invite = db.verifyHumanInviteToken(rawInvite);
        if (!invite) {
          sendText(res, 401, INVALID_INVITE_HTML, 'text/html; charset=utf-8', { 'Content-Security-Policy': STRICT_HTML_CSP });
          return true;
        }
        res.writeHead(302, {
          ...BASE_SECURITY_HEADERS, Location: '/',
          'Set-Cookie': inviteCookieHeader(req, rawInvite, redeemTeammateInvite(invite)), 'Cache-Control': 'no-store',
        });
        res.end();
        return true;
      }
      if (pathname === '/pair') {
        const rl = checkLoginRateLimit(req);
        if (!rl.allowed) {
          sendText(res, 429, 'Too many pairing attempts — please wait a minute and try again.', 'text/plain; charset=utf-8', {
            'Retry-After': String(rl.retryAfterSec), 'Cache-Control': 'no-store',
          });
          return true;
        }
        const rawCode = String(urlObj.searchParams.get('code') || '').trim();
        const redeemed = pairingCodes.redeem(rawCode);
        if (!redeemed.ok) {
          sendText(res, 401, INVALID_PAIR_HTML, 'text/html; charset=utf-8', {
            'Content-Security-Policy': STRICT_HTML_CSP, 'Cache-Control': 'no-store',
          });
          return true;
        }
        res.writeHead(302, {
          ...BASE_SECURITY_HEADERS, Location: '/',
          'Set-Cookie': sessionCookieHeader(req, ownerSessionId), 'Cache-Control': 'no-store',
        });
        res.end();
        return true;
      }
      return false;
    }

    if (req.method !== 'POST') return false;
    if (pathname === '/api/room/stop') {
      // Authenticate the command itself. Never accept a browser cookie, scoped token or a health proof.
      if (!roomStop || !isDirectLoopbackRequest(req) || req.headers.origin !== undefined
          || req.headers.referer !== undefined || req.headers['sec-fetch-site'] !== undefined) {
        return jsonDone(403, { error: 'Stop requires a direct local standalone room' });
      }
      const body = await readJsonBody(req, 1024);
      const receipt = !hubClosed && roomStop.accept(body);
      if (!receipt) return jsonDone(403, { error: 'Room stop refused' });
      jsonDone(202, receipt, { Connection: 'close' });
      setImmediate(options.onLocalStop);
      return true;
    }
    const rejectRateLimited = (kind) => {
      const rl = checkLoginRateLimit(req);
      if (rl.allowed) return false;
      return jsonDone(429, { error: `Too many ${kind} attempts — please wait a minute and try again.` }, { 'Retry-After': String(rl.retryAfterSec) });
    };
    if (pathname === '/api/auth/login') {
      if (rejectRateLimited('login')) return true;
      const body = await readJsonBody(req);
      if (!timingSafeTokenEqual(String(body.token || '').trim(), token)) return jsonDone(401, { error: 'Invalid access token' });
      return jsonDone(200, { ok: true }, { 'Set-Cookie': sessionCookieHeader(req, ownerSessionId) });
    }
    if (pathname === '/api/auth/logout') {
      return jsonDone(200, { ok: true }, { 'Set-Cookie': [sessionCookieHeader(req, '', 0), inviteCookieHeader(req, '', 0)] });
    }
    if (pathname === '/api/auth/invite') {
      if (rejectRateLimited('invite')) return true;
      const body = await readJsonBody(req);
      const rawInvite = String(body.token || body.invite || '').trim();
      const invite = db.verifyHumanInviteToken(rawInvite);
      if (!invite) return jsonDone(401, { error: 'Invalid, expired, or revoked invite token' });
      return jsonDone(
        200,
        { ok: true, actor: { role: 'teammate', handle: invite.handle, displayName: invite.display_name || invite.handle } },
        { 'Set-Cookie': inviteCookieHeader(req, rawInvite, redeemTeammateInvite(invite)) },
      );
    }

    // Loopback-only P3 turn-boundary HTTP hooks (<2ms; Claude Code, Antigravity & Cursor)
    const hookMethod = HOOK_METHODS[pathname];
    if (hookMethod) {
      if (!isDirectLoopbackRequest(req)) return jsonDone(403, { error: 'Hook endpoints are strictly loopback-only' });
      if (['origin', 'referer', 'sec-fetch-site', 'sec-fetch-dest'].some((h) => req.headers[h] !== undefined)) {
        return jsonDone(403, { error: 'Browser-originated hook requests are forbidden' });
      }
      if (String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
        return jsonDone(415, { error: 'Hook endpoints require Content-Type: application/json' });
      }
      const sp = urlObj.searchParams;
      return jsonDone(200, autoWake[hookMethod](await readJsonBody(req, 256 * 1024), {
        agent: sp.get('agent') || '', event: sp.get('event') || '', sessionId: sp.get('session_id') || '',
      }));
    }
    return false;
  }

  // ---------------- Protocol Endpoints: A2A, MCP & SSE ----------------
  async function handleA2a(c) {
    c.forbidTeammate('Teammate invite sessions cannot access A2A endpoints; ask the room owner for a scoped agent token');
    const payload = await readJsonBody(c.req);
    const explicitAgent = normalizeAgent(c.sp.get('agent') || c.req.headers['x-hub-agent'] || '', config.aliases);
    if (c.boundAgent) c.requireBoundMatch(explicitAgent, 'agent');
    const agentParam = c.boundAgent || explicitAgent || '';
    const t0 = performance.now();
    const reqBytes = Buffer.byteLength(JSON.stringify(payload || {}));
    const traceA2a = (fields) => recordMcpTrace({
      agent: agentParam || payload?.params?.metadata?.sender || 'a2a', transport: 'a2a', protocol_version: '1.0',
      latency_ms: performance.now() - t0, request_bytes: reqBytes, ...fields,
    });

    if (payload?.method === 'message/stream' || payload?.method === 'SendStreamingMessage') {
      const streamRes = await handleA2aStream(runtime, payload, c.req, c.res, agentParam, c.authCtx);
      traceA2a({ method: payload.method, tool: 'hub_post', ok: Boolean(streamRes?.ok), error: streamRes?.error || '', response_bytes: 0 });
      return;
    }
    const response = await handleA2aRpc(runtime, payload, agentParam, c.authCtx);
    const toolMap = { 'message/send': 'hub_post', 'tasks/get': 'hub_read', 'tasks/cancel': 'tasks/cancel' };
    traceA2a({
      method: payload?.method || 'a2a', tool: toolMap[payload?.method] || '', ok: !response?.error,
      error: response?.error?.message || '', response_bytes: response ? Buffer.byteLength(JSON.stringify(response)) : 0,
    });
    return response;
  }

  async function handleMcp(c) {
    const { req, res, sp, boundAgent, authCtx } = c;
    c.forbidTeammate('Teammate invite sessions cannot access MCP endpoints; ask the room owner for a scoped agent token');
    const reqSid = req.headers['mcp-session-id'] ? String(req.headers['mcp-session-id']) : null;
    const existingSession = reqSid ? mcpSessions.get(reqSid) : null;
    const headerProtocolVersion = req.headers['mcp-protocol-version'] ? String(req.headers['mcp-protocol-version']).trim() : '';
    const transportName = String(req.headers['x-hub-transport'] || '').trim().toLowerCase() === 'stdio' ? 'stdio' : 'http';
    const explicitAgent = normalizeAgent(sp.get('agent') || req.headers['x-hub-agent'] || '', config.aliases);
    if (boundAgent) {
      c.requireBoundMatch(explicitAgent, 'agent');
      if (existingSession?.agent && existingSession.agent !== boundAgent) {
        throw new HttpError(403, `Scoped token for @${boundAgent} cannot reuse MCP session for @${existingSession.agent}`);
      }
    }
    let agentParam = boundAgent || existingSession?.selectedAgent || explicitAgent || existingSession?.agent || '';

    if (headerProtocolVersion && !SUPPORTED_MCP_VERSIONS.includes(headerProtocolVersion)) {
      let rpcId = null;
      if (req.method === 'POST') {
        try {
          const badPayload = await readJsonBody(req);
          if (badPayload && !Array.isArray(badPayload)) rpcId = badPayload.id ?? null;
        } catch { /* ignore body read error */ }
      }
      const errBody = {
        jsonrpc: '2.0', id: rpcId,
        error: {
          code: -32022,
          message: `UnsupportedProtocolVersionError: Unsupported MCP-Protocol-Version '${headerProtocolVersion}'`,
          data: { requested: headerProtocolVersion, supported: SUPPORTED_MCP_VERSIONS },
        },
      };
      recordMcpTrace({
        agent: agentParam || 'anonymous', transport: transportName, protocol_version: headerProtocolVersion,
        method: 'protocol/version', tool: '', latency_ms: 0, ok: false, error: errBody.error.message,
        request_bytes: 0, response_bytes: Buffer.byteLength(JSON.stringify(errBody)),
      });
      return c.json(400, errBody);
    }

    if (req.method === 'DELETE') {
      if (reqSid) { mcpSessions.delete(reqSid); mcpSubscriptions.delete(reqSid); }
      res.writeHead(204, BASE_SECURITY_HEADERS);
      return res.end();
    }

    if (req.method === 'GET') {
      const streamInfo = { sid: reqSid || '*', agent: agentParam };
      openSseStream(req, res, { onClose: () => mcpStreams.delete(res), intervalMs: 25000, keepalive: ': ping\n\n' });
      mcpStreams.set(res, streamInfo);
      res.write('retry: 3000\n: connected to agent-hub mcp\n\n');
      const lastEventRaw = req.headers['last-event-id'];
      const lastEventId = lastEventRaw != null && /^\d+$/.test(String(lastEventRaw).trim()) ? Number(lastEventRaw) : null;
      if (lastEventId != null && mcpEventLog.length > 0) {
        for (const ev of mcpEventLog) {
          if (ev.id <= lastEventId || (mcpSubscriptions.size > 0 && !isStreamSubscribedTo(streamInfo, ev.uri))) continue;
          res.write(`id: ${ev.id}\nevent: message\ndata: ${JSON.stringify(ev.notification)}\n\n`);
        }
      }
      return;
    }

    if (req.method !== 'POST') return c.json(405, { error: 'Method not allowed on /mcp' });

    const payload = await readJsonBody(req);
    const singleMetaVersion = !Array.isArray(payload) ? String(payload?.params?._meta?.['io.modelcontextprotocol/protocolVersion'] || '').trim() : '';
    const singleMethod = !Array.isArray(payload) ? payload?.method : '';
    const isStateless2026 =
      !reqSid && (headerProtocolVersion === '2026-07-28' || singleMetaVersion === '2026-07-28' || singleMethod === 'server/discover');

    let sid = reqSid;
    const negotiatedVer = headerProtocolVersion || singleMetaVersion || existingSession?.protocolVersion || '';
    if (!isStateless2026) {
      if (!sid) sid = crypto.randomUUID();
      mcpSessions.set(sid, {
        agent: agentParam || existingSession?.agent || '',
        ...(reqSid ? { selectedAgent: existingSession?.selectedAgent || '', confirmed: Boolean(existingSession) } : {}),
        protocolVersion: negotiatedVer || existingSession?.protocolVersion || '2025-03-26',
        created_at: existingSession?.created_at || nowIso(),
        lastActive: Date.now(),
      });
    }

    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });

    const stdioIdentity = transportName === 'stdio' && req.headers['x-hub-session-identity'];
    const namedProxy = stdioIdentity === 'selected';
    const toolAuth = { ...authCtx, selectedAgent: existingSession?.selectedAgent || (namedProxy ? explicitAgent : '') };
    const rpcOpts = {
      protocolVersion: headerProtocolVersion || undefined,
      sessionId: sid || '*',
      identityNotice(agent) {
        const cutoff = Date.now() - (Number(config.presence?.onlineMinutes) || 5) * 60000;
        const peers = new Set();
        for (const [key, peer] of mcpSessions) {
          if (key !== sid && peer.confirmed && peer.lastActive >= cutoff) peers.add(peer.agent);
        }
        if (!peers.has(agent)) return null;
        const base = agent.replace(/-\d+$/, '').slice(0, 26) || agent.slice(0, 26);
        let n = 2;
        let suggestion;
        do {
          suggestion = `${base}-${n++}`;
        } while (
          peers.has(suggestion) || normalizeAgent(suggestion, config.aliases) !== suggestion ||
          runner?.agents?.has(suggestion) || db.getAgent(suggestion)
        );
        return {
          message: `Another recent connection uses @${agent}. For a separate inbox, choose a unique agent handle.`,
          suggested_handle: suggestion,
        };
      },
      selectAgent(agent) {
        if (!agent || boundAgent) return null;
        const session = sid && mcpSessions.get(sid);
        const stdio = namedProxy || stdioIdentity === '1';
        if (!session && !stdio) return null;
        if (session) { session.agent = agent; session.selectedAgent = agent; }
        agentParam = agent;
        toolAuth.selectedAgent = agent;
        return { agent, scope: stdio ? 'stdio' : 'session' };
      },
    };

    const dispatchAndTrace = async (item) => {
      const t0 = performance.now();
      const reqBytes = Buffer.byteLength(JSON.stringify(item || {}));
      const r = await handleMcpRpc(runtime, item, agentParam, ac.signal, toolAuth, rpcOpts);
      const serialized = r ? JSON.stringify(r) : '';
      const resBytes = serialized ? Buffer.byteLength(serialized, 'utf8') : 0;
      const itemVer =
        headerProtocolVersion || item?.params?._meta?.['io.modelcontextprotocol/protocolVersion'] ||
        (item?.method === 'initialize' ? item?.params?.protocolVersion : '') || existingSession?.protocolVersion || '';
      if (sid && item?.method === 'initialize' && r?.result?.protocolVersion) {
        const cur = mcpSessions.get(sid);
        if (cur) cur.protocolVersion = r.result.protocolVersion;
      }
      const calledTool = item?.method === 'tools/call' ? item?.params?.name || '' : '';
      const errMsg = r?.error?.message || (r?.result?.isError ? r?.result?.content?.[0]?.text || 'tool error' : '');
      const callArgs = item?.params?.arguments || {};
      const traceAgent = mcpCaller(calledTool, callArgs, agentParam, config.aliases, boundAgent) || 'anonymous';
      if (
        autoWake && !r?.error && !r?.result?.isError &&
        ((calledTool === 'hub_read' && callArgs.mark_read !== false) || calledTool === 'hub_session_start')
      ) {
        const sc = r?.result?.structuredContent;
        if (sc?.you) claimReadMessages(sc.you, sc?.messages || sc?.unread_mentions || [], `mcp:${calledTool}`);
      }
      recordMcpTrace({
        agent: traceAgent, transport: transportName, protocol_version: itemVer,
        method: item?.method || 'unknown', tool: calledTool, latency_ms: performance.now() - t0,
        ok: !r?.error && !r?.result?.isError, error: errMsg ? redactSecrets(errMsg) : '',
        request_bytes: reqBytes, response_bytes: calledTool === 'hub_secret_get' ? 0 : resBytes,
      });
      return { r, serialized };
    };

    const extraHeaders = sid ? { 'Mcp-Session-Id': String(sid) } : {};
    const end202 = () => { res.writeHead(202, { ...BASE_SECURITY_HEADERS, ...extraHeaders }); return res.end(); };
    if (Array.isArray(payload)) {
      const responses = [];
      for (const item of payload) {
        const { r } = await dispatchAndTrace(item);
        if (r !== null) responses.push(r);
      }
      return responses.length === 0 ? end202() : c.ok(responses, extraHeaders);
    }

    const { r: response, serialized } = await dispatchAndTrace(payload);
    const respVersion =
      response?.result?.protocolVersion || headerProtocolVersion || singleMetaVersion ||
      (singleMethod === 'server/discover' ? '2026-07-28' : '');
    if (respVersion) extraHeaders['MCP-Protocol-Version'] = String(respVersion);
    if (response === null) return end202();
    const bodyBuf = Buffer.from(serialized || JSON.stringify(response), 'utf8');
    res.writeHead(200, {
      ...BASE_SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': bodyBuf.length, ...extraHeaders,
    });
    return res.end(bodyBuf);
  }

  function handleEventsSse(c) {
    const { req, res, sp, actor, boundAgent } = c;
    const rawPushAgent = sp.get('push_agent') || '';
    const pushAgent = rawPushAgent
      ? (boundAgent ? c.requireBoundMatch(rawPushAgent, 'push_agent') : normalizeAgent(rawPushAgent, config.aliases))
      : '';
    const unregisterPush = pushAgent
      ? autoWake?.registerPushSubscriber(pushAgent, {
          kind: String(sp.get('push_kind') || 'sse_push').trim().slice(0, 40),
          sessionId: String(sp.get('session_id') || '').trim().slice(0, 120),
        })
      : null;
    openSseStream(req, res, { onClose: () => { sseClients.delete(res); unregisterPush?.(); }, intervalMs: 20000 });
    sseClients.set(res, { actor, boundAgent });

    const sinceMatch = /^(\d+)(?::\d+)?$/.exec(String((sp.get('since_seq') ?? req.headers['last-event-id']) ?? '').trim());
    const sinceSeq = sinceMatch ? Number(sinceMatch[1]) : null;
    const latestSeq = db.getLatestSeq();
    const sseExcluded = boundAgent ? db.getAgentExcludedChannels(boundAgent) : new Set();
    let missed = [];
    let truncated = false;
    let scannedThroughSeq;
    if (sinceSeq != null && sinceSeq < latestSeq) {
      const probe = db.readMessages({ since_seq: sinceSeq, limit: 201 });
      truncated = probe.length > 200 || (probe.length === 200 && probe[199].seq < latestSeq);
      missed = probe.length > 200 ? probe.slice(0, 200) : probe;
      // The page can be entirely hidden. Exclude the lookahead row from its resume point.
      scannedThroughSeq = missed.at(-1)?.seq;
      if (sseExcluded.size) missed = missed.filter((m) => !sseExcluded.has(m.channel));
      if (boundAgent) missed = db.filterMessagesForViewer(missed, boundAgent);
    }

    sseSubSeq += 1;
    const readyData = JSON.stringify({ latest_seq: latestSeq, version: VERSION, ui_hash: uiBuildHash, ts: nowIso(), truncated });
    res.write(`retry: 3000\nid: ${lastSseMsgSeq}:${sseSubSeq}\nevent: ready\ndata: ${readyData}\n\n`);
    if (actor === 'teammate') missed = viewForTeammate(missed, sseExcluded);
    for (const msg of missed) {
      res.write(`id: ${msg.seq}\nevent: message\ndata: ${JSON.stringify(stripVisualHtmlFromMessage(msg))}\n\n`);
    }
    if (truncated) {
      sseSubSeq += 1;
      const truncData = JSON.stringify({
        truncated: true, replayed: missed.length, latest_seq: latestSeq, scanned_through_seq: scannedThroughSeq,
      });
      res.write(`id: ${lastSseMsgSeq}:${sseSubSeq}\nevent: replay_truncated\ndata: ${truncData}\n\n`);
    }
  }

  // ---------------- Owner-Gated Prefix Route Dispatchers (/api/git, /api/terminal, /api/browser) ----------------
  async function handleGitRoutes(c) {
    c.requireOwner(ownerApi('Git inspector and write operations'));
    const { req, sp, pathname, method, actor } = c;
    const gitEnv = options.runnerEnv || process.env;
    const ghBinOpt = options.ghBin ? { ghBin: options.ghBin } : {};

    if (method === 'GET') {
      const gitGetters = {
        '/api/git/status': async () => {
          const target = await resolveQueryTarget(sp);
          const status = await getGitStatus(target.cwd, { env: gitEnv });
          return { ...status, worktree: target.worktreeBinding || null, channel_worktree: target.worktreeBinding || null, ...repoSummary(target.repoInfo) };
        },
        '/api/git/diff': async () => {
          const target = await resolveQueryTarget(sp);
          const diff = await getGitDiff(target.cwd, {
            scope: sp.get('scope') || 'unstaged', file: sp.get('file') || '', base: sp.get('base') || '',
            fromRef: sp.get('from') || sp.get('fromRef') || '', toRef: sp.get('to') || sp.get('toRef') || '', env: gitEnv,
          });
          return { ...diff, ...repoSummary(target.repoInfo) };
        },
        '/api/git/branches': async () => listBranches((await resolveQueryTarget(sp)).cwd, { env: gitEnv }),
        '/api/git/pr': async () => getPrStatus((await resolveQueryTarget(sp)).cwd, { env: gitEnv, ghBin: options.ghBin }),
        '/api/git/pr/draft': async () => getPrDraft((await resolveQueryTarget(sp)).cwd, { base: sp.get('base') || '', env: gitEnv }),
        '/api/git/issues': async () =>
          listGitHubIssues((await resolveQueryTarget(sp)).cwd, { state: sp.get('state') || 'open', limit: sp.get('limit') || 25, env: gitEnv, ...ghBinOpt }),
        '/api/git/prs': async () =>
          listGitHubPrs((await resolveQueryTarget(sp)).cwd, { state: sp.get('state') || 'open', limit: sp.get('limit') || 25, env: gitEnv, ...ghBinOpt }),
        '/api/git/checkpoints': async () => {
          const target = await resolveQueryTarget(sp, false);
          return listCheckpoints(target.cwd, sp.get('channel') ? target.channel : '', { limit: Number(sp.get('limit') || 100), env: gitEnv });
        },
        '/api/git/checkpoints/diff': async () => {
          const target = await resolveQueryTarget(sp, false);
          return diffCheckpoint(target.cwd, sp.get('from') || sp.get('fromRef') || '', sp.get('to') || sp.get('toRef') || '', { env: gitEnv });
        },
      };
      if (gitGetters[pathname]) return gitGetters[pathname]();
      const prFeedbackMatch = /^\/api\/git\/prs\/([^/]+)\/feedback$/.exec(pathname);
      if (prFeedbackMatch) {
        const num = parsePositiveIntParam(prFeedbackMatch[1], 'PR number must be a positive integer');
        return getPrFeedback((await resolveQueryTarget(sp)).cwd, num, { env: gitEnv, ...ghBinOpt, review: sp.get('review') === '1' });
      }
      return UNHANDLED;
    }

    if (method !== 'POST') return UNHANDLED;

    const gitMutators = {
      '/api/git/stage': [true, (b, t) => stageFiles(t.cwd, b.files || [], { env: gitEnv })],
      '/api/git/unstage': [false, (b, t) => unstageFiles(t.cwd, b.files || [], { env: gitEnv })],
      '/api/git/discard': [true, (b, t) =>
        discardFiles(t.cwd, b.files || [], { includeUntracked: Boolean(b.includeUntracked ?? b.include_untracked), env: gitEnv })],
      '/api/git/commit': [true, (b, t) =>
        commitChanges(t.cwd, { message: b.message || '', amend: Boolean(b.amend), stageAll: Boolean(b.stageAll ?? b.stage_all), env: gitEnv })],
      '/api/git/push': [false, (b, t) => pushBranch(t.cwd, {
        remote: b.remote || 'origin', setUpstream: b.setUpstream !== false && b.set_upstream !== false,
        branch: b.branch || '', force: Boolean(b.force), env: gitEnv,
      })],
      '/api/git/pull': [true, (b, t) => pullBranch(t.cwd, { remote: b.remote || '', rebase: Boolean(b.rebase), env: gitEnv })],
      '/api/git/checkout': [true, (b, t) => checkoutBranch(t.cwd, { branch: b.branch || '', create: Boolean(b.create), base: b.base || '', env: gitEnv })],
    };
    if (gitMutators[pathname]) {
      const [invalidate, fn] = gitMutators[pathname];
      const body = await readJsonBody(req);
      const target = await resolveTargetCwd(body);
      const result = await fn(body, target);
      if (invalidate) invalidateFileCache(target.cwd);
      return result;
    }
    if (pathname === '/api/git/pr') {
      const body = await readJsonBody(req);
      const result = await createPr((await resolveTargetCwd(body)).cwd, {
        expectedBranch: body.expected_branch || '', expectedHead: body.expected_head || '',
        title: body.title || '', body: body.body || '', base: body.base || '', draft: Boolean(body.draft), env: gitEnv, ...ghBinOpt,
      });
      return c.json(result.ok ? 201 : result.ghMissing ? 200 : 400, result);
    }
    if (pathname === '/api/git/checkpoints') {
      const body = await readJsonBody(req);
      const target = await resolveTargetCwd(body);
      return c.created(await createCheckpoint(target.cwd, {
        channel: body.channel ? normalizeChannel(body.channel) : target.channel,
        runId: body.runId || body.run_id || '', label: body.label || '',
        meta: body.meta && typeof body.meta === 'object' ? body.meta : {}, env: gitEnv,
      }));
    }
    if (pathname === '/api/git/checkpoints/rewind') {
      const body = await readJsonBody(req);
      const mode = String(body.mode || (body.ref ? 'files_and_chat' : 'chat')).trim().toLowerCase();
      if (mode !== 'chat' && mode !== 'files_and_chat') throw new HttpError(400, "mode must be 'chat' or 'files_and_chat'");
      const target = await resolveTargetCwd(body);
      let checkpointRes = null;
      if (mode === 'files_and_chat') {
        if (!body.ref) throw new HttpError(400, 'ref is required when mode is files_and_chat');
        // The files belong where that turn worked. An agent with its own worktree does not work in the room's folder.
        const runId = body.cwd || body.repo ? '' : /\/([^/]+)-(?:before|after)$/.exec(String(body.ref))?.[1];
        const cwd = (runId && runner?.runFolder(runId)) || target.cwd;
        await runner?.assertFolderIdle(cwd);
        checkpointRes = await rewindToCheckpoint(cwd, body.ref, {
          allowNonWorktree: Boolean(body.allowNonWorktree ?? body.allow_non_worktree), env: gitEnv,
        });
        invalidateFileCache(cwd);
      }
      let chatRes = null;
      if (body.up_to_seq !== undefined && body.up_to_seq !== null && body.up_to_seq !== '') {
        chatRes = db.rewindChannelMessages(target.channel, Number(body.up_to_seq));
      } else if (mode === 'chat') {
        throw new HttpError(400, 'up_to_seq is required for chat rewind');
      }
      broadcastEvent('channel_rewound', {
        channel: target.channel, mode, ref: body.ref || null,
        up_to_seq: chatRes?.up_to_seq ?? null, removed_count: chatRes?.removed_count ?? 0,
      });
      if (chatRes?.removed_count) broadcastChannels();
      return {
        ok: true, mode, channel: target.channel, checkpoint: checkpointRes,
        ...(chatRes ? { removed_count: chatRes.removed_count, removed_seqs: chatRes.removed_seqs, up_to_seq: chatRes.up_to_seq } : {}),
        reverted_prompt: chatRes?.reverted_prompt || '',
      };
    }

    const prSendFeedbackMatch = /^\/api\/git\/prs\/([^/]+)\/send-feedback$/.exec(pathname);
    if (prSendFeedbackMatch) {
      const num = parsePositiveIntParam(prSendFeedbackMatch[1], 'PR number must be a positive integer');
      const body = await readJsonBody(req);
      const cleanAgent = normalizeAgent(String(body.agent || '').trim().replace(/^@/, ''), config.aliases);
      if (!cleanAgent || cleanAgent === 'system' || cleanAgent === config.defaultHuman) {
        throw new HttpError(400, 'A valid target agent handle is required');
      }
      const ch = resolveWritableChannel(body.channel);
      const reviewed = body.selection !== undefined || body.review_id !== undefined;
      const fb = await getPrFeedback((await resolveTargetCwd(body)).cwd, num, { env: gitEnv, ...ghBinOpt, review: reviewed });
      if (!fb || fb.available === false) {
        return c.json(fb?.ghMissing ? 200 : 400, {
          ok: false, available: false, error: fb?.reason || 'GitHub CLI unavailable', failedChecksCount: 0, reviewCommentsCount: 0,
        });
      }
      let [failedChecksCount, reviewCommentsCount] = [fb.failedChecks?.length || 0, fb.reviewComments?.length || 0];
      let msgBody;
      if (reviewed) {
        if (!fb.review || body.review_id !== fb.review.id) {
          throw new HttpError(409, 'The PR or its feedback changed. Reopen the review to choose the latest items.');
        }
        msgBody = prReviewMessage(fb.review, body.selection);
        if (!msgBody || msgBody.length > 16000) throw new HttpError(400, 'Select feedback within 16,000 characters.');
        failedChecksCount = body.selection.filter((i) => fb.review.items[i].kind === 'check').length;
        reviewCommentsCount = body.selection.length - failedChecksCount;
      } else {
        const summary = String(fb.summaryMarkdown || '').trim() ||
          `PR #${num} feedback (${failedChecksCount} failing check(s), ${reviewCommentsCount} review comment(s)).`;
        msgBody = `@${cleanAgent} Please address the latest CI & review feedback for PR #${num}:\n\n${summary}`;
      }
      const posted = postAndBroadcast({
        channel: ch.name, sender: config.defaultHuman, to: [cleanAgent], kind: 'chat',
        subject: `PR #${num} feedback${!reviewed && fb.pr?.title ? `: ${fb.pr.title}` : ''}`.slice(0, 200),
        body: msgBody, meta: { actor: actor === 'human' ? 'human' : 'api', human: true, pr_number: num }, wake: true, client: 'web',
      });
      return c.created({ ok: true, message: posted.message, failedChecksCount, reviewCommentsCount });
    }

    const issueWorktreeMatch = /^\/api\/git\/issues\/([^/]+)\/worktree$/.exec(pathname);
    if (issueWorktreeMatch) {
      const num = parsePositiveIntParam(issueWorktreeMatch[1], 'Issue number must be a positive integer');
      const body = await readJsonBody(req);
      const normNonHuman = (a) => {
        const clean = normalizeAgent(String(a || '').trim().replace(/^@/, ''), config.aliases);
        return clean && clean !== 'system' && clean !== config.defaultHuman ? clean : '';
      };
      const cleanSingleAgent = normNonHuman(body.agent);
      const cleanAgents = [...new Set([cleanSingleAgent, ...(Array.isArray(body.agents) ? body.agents.map(normNonHuman) : [])].filter(Boolean))];
      const isBlind = body.blind === true && cleanAgents.length >= 2;
      const primaryAgent = cleanSingleAgent || cleanAgents[0] || 'hub';
      const ch = resolveWritableChannel(body.channel);
      const repoHint = body.repo ? (await resolveTargetCwd(body)).cwd : resolveWorktreeRepoRoot(body.workspace_id || body.workspace || ch.workspace_id);
      let [issueTitle, issueUrl, issueBody] = [String(body.title || '').trim(), String(body.url || '').trim(), String(body.body || '').trim()];
      if (!issueTitle) {
        try {
          const found = ((await listGitHubIssues(repoHint, { state: 'all', limit: 50, env: gitEnv, ...ghBinOpt }))?.issues || [])
            .find((i) => Number(i.number) === num);
          if (found) { issueTitle = found.title || ''; issueUrl ||= found.url || ''; issueBody ||= found.body || ''; }
        } catch { /* best-effort issue lookup */ }
      }
      issueTitle ||= `Issue #${num}`;
      const created = await createWorktree(
        repoHint, { agent: primaryAgent, slug: `issue-${num}`, base_branch: body.base_branch || '', bootstrap: body.bootstrap !== false }, worktreeOpts(),
      );
      broadcastEvent('worktrees_updated', { action: 'created', id: created.worktree.id, workspace_id: ch.workspace_id || 'default' });
      const mentionTargets = isBlind ? cleanAgents : primaryAgent !== 'hub' ? [primaryAgent] : [];
      const mentionPrefix = mentionTargets.length ? `${mentionTargets.map((a) => `@${a}`).join(' ')} ` : '';
      const briefLines = [
        `${mentionPrefix}Work on GitHub Issue #${num}: **${issueTitle}**`,
        ...(issueUrl ? [`URL: ${issueUrl}`] : []),
        `Worktree: \`${created.worktree.path}\` (branch \`${created.worktree.branch}\`)`,
        `Dev server port: \`${created.worktree.port}\``,
        ...(issueBody ? ['', issueBody.slice(0, 2000)] : []),
      ];
      const posted = postAndBroadcast({
        channel: ch.name, sender: config.defaultHuman, to: mentionTargets, kind: 'chat',
        subject: `${isBlind ? 'Blind Compare — ' : ''}Issue #${num}: ${issueTitle}`.slice(0, 200),
        body: briefLines.join('\n'),
        meta: {
          actor: actor === 'human' ? 'human' : 'api', human: true, issue_number: num,
          worktree_id: created.worktree.id, worktree_path: created.worktree.path, ...(isBlind ? { compare: true, blind_compare: true } : {}),
        },
        wake: true, client: 'web',
      });
      return c.created({
        ok: true, worktree: created.worktree, bootstrapped: created.bootstrapped || { copied: [], linked: [] },
        message: posted.message, blind_round: posted.message?.meta?.blind_round || null,
      });
    }
    return UNHANDLED;
  }

  async function handleTerminalRoutes(c) {
    c.requireOwner(ownerApi('Terminal execution'));
    const { req, sp, pathname, method } = c;
    if (method === 'GET' && pathname === '/api/terminal/presets') {
      const target = await resolveQueryTarget(sp, false);
      return { ok: true, cwd: target.cwd, presets: await detectPresets(target.cwd) };
    }
    if (method === 'GET' && pathname === '/api/terminal/runs') {
      return { ok: true, runs: terminalManager.list(sp.get('workspace') || sp.get('workspace_id') || '') };
    }
    const stopMatch = method === 'POST' ? /^\/api\/terminal\/runs\/([^/]+)\/stop$/.exec(pathname) : null;
    if (stopMatch) {
      const runId = decodeParam(stopMatch[1], 'Malformed run id');
      const stopped = await terminalManager.stop(runId);
      if (!stopped) throw new HttpError(404, `Terminal run '${runId}' not found`);
      return { ok: true, run: stopped };
    }
    const getMatch = method === 'GET' ? /^\/api\/terminal\/runs\/([^/]+)$/.exec(pathname) : null;
    if (getMatch) {
      const runId = decodeParam(getMatch[1], 'Malformed run id');
      const run = terminalManager.get(runId);
      if (!run) throw new HttpError(404, `Terminal run '${runId}' not found`);
      return { ok: true, run };
    }
    if (method === 'POST' && pathname === '/api/terminal/run') {
      const body = await readJsonBody(req);
      const target = await resolveTargetCwd(body);
      return c.created({
        ok: true,
        run: await terminalManager.run({
          cwd: target.cwd, command: body.command, channel: target.channel, workspaceId: target.workspaceId,
          label: body.label || '', timeoutMs: body.timeoutMs ?? body.timeout_ms,
        }),
      });
    }
    return UNHANDLED;
  }

  async function handleBrowserRoutes(c) {
    c.requireOwner(ownerApi('Browser preview and design mode'));
    const { req, sp, pathname, method, actor } = c;
    if (method === 'GET') {
      if (pathname === '/api/browser/status') return browserCdp.status();
      if (pathname === '/api/browser/screenshot') {
        const shot = await browserCdp.screenshot({ fullPage: sp.get('fullPage') === '1' || sp.get('full_page') === '1' });
        return {
          ok: true, url: shot.url, title: shot.title, viewport: shot.viewport,
          screenshotDataUrl: shot.dataUrl, console: browserCdp.console({ limit: 30 }),
        };
      }
      if (pathname === '/api/browser/console') {
        const limitRaw = sp.get('limit');
        return browserCdp.console({
          limit: limitRaw != null && limitRaw !== '' ? Number(limitRaw) : 50,
          level: sp.get('level') || 'all', clear: sp.get('clear') === '1' || sp.get('clear') === 'true',
        });
      }
      return UNHANDLED;
    }
    if (method !== 'POST') return UNHANDLED;
    const shotActions = {
      '/api/browser/open': (b) => browserCdp.open({
        url: b.url, viewport: b.viewport, width: b.width, height: b.height, allowRemote: Boolean(b.allowRemote ?? b.allow_remote),
      }),
      '/api/browser/click': (b) => browserCdp.click({ selector: b.selector, x: b.x, y: b.y }),
      '/api/browser/type': (b) => browserCdp.type({
        selector: b.selector, text: b.text, clear: Boolean(b.clear), submit: Boolean(b.submit),
      }),
    };
    if (shotActions[pathname]) return withBrowserShot(await shotActions[pathname](await readJsonBody(req)));
    if (pathname === '/api/browser/inspect') {
      const b = await readJsonBody(req);
      return browserCdp.inspectAt({ x: b.x, y: b.y });
    }
    if (pathname === '/api/browser/close') return browserCdp.close();
    if (pathname !== '/api/browser/send-to-chat') return UNHANDLED;

    const MAX_ANNOTATED_PNG_BYTES = 6 * 1024 * 1024;
    const body = await readJsonBody(req, 9 * 1024 * 1024);
    const curStatus = browserCdp.status();
    const pageUrl = String(body.url || curStatus.url || '').trim().slice(0, 2048);
    const pageTitle = String(body.title || curStatus.title || '').trim().slice(0, 200);
    const rawTo = Array.isArray(body.to) ? body.to : typeof body.to === 'string' && body.to.trim() ? body.to.trim().split(/[,\s]+/) : [];
    const toList = rawTo.map((t) => String(t || '').trim().replace(/^@/, '')).filter(Boolean);
    const screenshots = [];
    if (typeof body.annotatedImageDataUrl === 'string' && body.annotatedImageDataUrl.trim()) {
      const match = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(body.annotatedImageDataUrl.trim());
      if (!match) throw new HttpError(400, 'annotatedImageDataUrl must be a valid data:image/png;base64,... URL');
      const b64Clean = match[1].replace(/\s+/g, '');
      if (b64Clean.length > 4 * Math.ceil(MAX_ANNOTATED_PNG_BYTES / 3)) throw new HttpError(413, 'Annotated screenshot exceeds 6 MB limit');
      const decoded = decodeScreenshot(b64Clean);
      if (decoded.mime !== 'image/png') throw new HttpError(400, 'Annotated screenshot must be a valid PNG image');
      if (decoded.image.length > MAX_ANNOTATED_PNG_BYTES) throw new HttpError(413, 'Annotated screenshot exceeds 6 MB limit');
      screenshots.push(decoded);
    } else if (body.includeScreenshot !== false && curStatus.running) {
      screenshots.push(decodeScreenshot((await browserCdp.screenshot()).base64));
    }
    const posted = postAndBroadcast({
      channel: normalizeChannel(body.channel || 'general'), sender: config.defaultHuman, to: toList, kind: 'chat',
      subject: pageTitle ? `Design note: ${pageTitle}`.slice(0, 160) : 'Browser design note',
      body: formatBrowserChatBody(body, pageUrl), screenshots,
      meta: {
        actor: actor === 'human' ? 'human' : 'api', browser_inspect: true,
        ...(pageUrl ? { browser_url: pageUrl } : {}),
        ...(body.element?.selector ? { browser_selector: String(body.element.selector).slice(0, 200) } : {}),
        ...(Array.isArray(body.annotations) && body.annotations.length ? { browser_annotations_count: body.annotations.length } : {}),
      },
      wake: body.wake !== false, client: actor === 'human' ? 'web' : 'api',
    });
    return c.created({ ok: true, message: posted.message, delivery: posted.delivery });
  }

  // ---------------- Exact Authenticated REST Route Table (O(1) dispatch) ----------------
  const reachabilityRoute = (c) =>
    autoWake.getReachability({ workspaceId: c.sp.get('workspace_id') || null, channel: c.sp.get('channel') || null });
  const setupDefs = (setupOpts) => buildClientDefinitions({
    homeDir: setupOpts.homeDir || os.homedir(), cwd: setupOpts.cwd,
    platform: process.platform, appDataDir: setupOpts.appDataDir, env: setupOpts.env,
  });

  const exactRoutes = {
    'GET /.well-known/agents.json': () => buildAgentsDirectory(db, getActiveWaiters()),
    'POST /a2a/v1': handleA2a,
    'GET /events': handleEventsSse,

    'GET /api/computer/status': withOwner(ownerApi('Viewing Computer Use status'), () => computerUse.status()),
    'POST /api/computer/toggle': withLocalOwner(
      'Toggling Computer Use is limited to the local owner in the web UI',
      'Computer Use controls are only available directly on the computer running Agent Hub',
      async (c) => {
        const body = await readJsonObject(c.req);
        if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'enabled must be a boolean');
        if (body.requireApprovalForRead !== undefined && typeof body.requireApprovalForRead !== 'boolean') {
          throw new HttpError(400, 'requireApprovalForRead must be a boolean');
        }
        const updated = computerUse.setEnabled(body.enabled, {
          requireApprovalForRead: body.requireApprovalForRead, actor: config.defaultHuman || 'human',
        });
        broadcastEvent('computer_status_updated', updated, null, true);
        return updated;
      },
    ),
    'GET /api/computer/approvals': withOwner(ownerApi('Viewing Computer Use approvals'), () => ({
      ok: true, approvals: computerUse.listPendingApprovals(),
    })),
    'GET /api/computer/audit': withOwner(ownerApi('Viewing Computer Use audit logs'), (c) => {
      const allEntries = computerUse.getAuditLog();
      const check = verifyComputerAuditChain(allEntries);
      const rawLimit = c.sp.get('limit');
      const limitNum = rawLimit != null && rawLimit !== '' ? Math.max(1, Math.min(Number(rawLimit) || allEntries.length, 500)) : null;
      const entries = limitNum && allEntries.length > limitNum ? allEntries.slice(-limitNum) : allEntries;
      return {
        ok: true, entries, count: entries.length, total_count: allEntries.length,
        root_hash: check.root_hash ?? computerUse.status().auditRootHash, verified: check.ok,
      };
    }),

    'GET /api/onboarding/status': withOwner(ownerApi('Viewing onboarding status'), async () => {
      const setupOpts = buildLocalSetupOptions({ scope: 'user' });
      const clients = await listEnrichedSetupClients(setupOpts);
      const detectedClients = clients.filter((cl) => cl.detected);
      const unconnectedCount = detectedClients.filter((cl) => cl.supportsAutoConnect !== false && !cl.configured).length;
      const effectiveHome = setupOpts.homeDir || os.homedir();
      const hooksStatus = getHooksStatus(baseHooksOpts(effectiveHome));
      const claudeDetected = detectedClients.some((cl) => cl.id === 'claude') || fs.existsSync(path.join(effectiveHome, '.claude'));
      const cursorDetected = detectedClients.some((cl) => cl.id === 'cursor') || fs.existsSync(path.join(effectiveHome, '.cursor'));
      const detectedClis = (autoWake ? autoWake.listDetectedClis() : []).map((cl) => ({
        id: cl.id, label: cl.label, provider: cl.provider, found: Boolean(cl.found), path: cl.path || null,
      }));
      const meta = readOnboardingMeta();
      const nonSystemMessages = Number(
        db.db.prepare("SELECT COUNT(*) AS c FROM messages WHERE deleted_at IS NULL AND sender != 'system'").get()?.c || 0,
      );
      const isFreshRoom = nonSystemMessages === 0;
      return {
        ok: true, dismissed: meta.dismissed, completed: meta.completed,
        showWizard: !meta.dismissed && !meta.completed && (isFreshRoom || unconnectedCount > 0),
        isFreshRoom, messageCount: db.getTotalMessageCount(), nonSystemMessageCount: nonSystemMessages,
        detectedClients, detectedClis, unconnectedCount,
        hooksAvailable: { claudeCode: claudeDetected, cursor: cursorDetected },
        hooksStatus: { claudeCode: hooksStatus.clients?.['claude-code'] || null, cursor: hooksStatus.clients?.cursor || null },
        starterPrompts: ONBOARDING_STARTERS,
      };
    }),
    'POST /api/onboarding/connect-all': withLocalOwner(
      'Connecting local AI apps is limited to the local owner in the web UI', undefined,
      async (c) => {
        const body = await readJsonObject(c.req, { optional: true });
        assertNoRawPaths(body);
        const setupOpts = buildLocalSetupOptions({ scope: 'user' });
        const effectiveHome = setupOpts.homeDir || os.homedir();
        const listing = listSetupClients({ ...setupOpts, port: serverPort });
        const clientIds = listing.clients.filter((cl) => cl.detected && cl.supportsAutoConnect !== false).map((cl) => cl.id);
        const connected = [];
        const skipped = listing.clients
          .filter((cl) => cl.detected && cl.supportsAutoConnect === false)
          .map((cl) => ({ client: cl.id, label: cl.label, reason: `${cl.label} requires manual remote MCP connector setup` }));
        const [backups, errors, hooksInstalled, protectedApps, unprotected] = [[], [], [], [], []];
        if (clientIds.length > 0) {
          for (const r of setupClients({ ...setupOpts, clients: clientIds, dryRun: false, uninstall: false }).results) {
            if (r.backup) backups.push(r.backup);
            if (['created', 'updated', 'unchanged'].includes(r.status)) connected.push(formatSetupResult(r));
            else if (r.status === 'skipped') skipped.push({ client: r.client, label: r.label, reason: r.reason || 'Skipped' });
            else if (r.status === 'error') errors.push({ client: r.client, label: r.label, error: r.error || 'Failed to configure client' });
          }
        }
        if (body.includeLockGuards !== false) {
          const hookTargets = [
            [clientIds.includes('claude') || fs.existsSync(path.join(effectiveHome, '.claude')), 'claude-code', 'Claude Code Lock Guard'],
            [clientIds.includes('cursor') || fs.existsSync(path.join(effectiveHome, '.cursor')), 'cursor', 'Cursor Lock Guard'],
          ];
          for (const [shouldInstall, hookClient, label] of hookTargets) {
            if (!shouldInstall) continue;
            const appName = label.replace(' Lock Guard', '');
            try {
              const hookRes = applyHooksConfig({
                ...baseHooksOpts(effectiveHome), client: hookClient, action: 'install',
                includeAsyncRewake: true, nodePath: process.execPath,
              });
              if (hookRes.backup) backups.push(hookRes.backup);
              hooksInstalled.push({
                client: hookRes.client, path: hookRes.path, installed: Boolean(hookRes.installed),
                leaseGuardInstalled: Boolean(hookRes.leaseGuardInstalled), backup: hookRes.backup || null,
              });
              protectedApps.push(appName);
            } catch (err) {
              const settingsFile = path.relative(effectiveHome, getHooksStatus(baseHooksOpts(effectiveHome)).clients[hookClient].path).replaceAll('\\', '/');
              const reason = err instanceof SyntaxError ? `~/${settingsFile} is not valid JSON` : err?.message || 'Failed to install lock guard hook';
              skipped.push({ client: hookClient, label, reason });
              unprotected.push(`${appName} was not protected: ${reason}.`);
            }
          }
        }
        writeOnboardingMeta({ ...readOnboardingMeta(), completed: true, completed_at: nowIso() });
        broadcastEvent('setup_updated', {
          onboarding: true, connected: connected.map((x) => x.client), hooksInstalled: hooksInstalled.map((h) => h.client),
        }, null, true);
        autoWake?.broadcastReachability();
        const protection = protectedApps.length ? ` and turned on file protection${unprotected.length ? ` for ${protectedApps.join(' and ')}` : ''}` : '';
        return {
          ok: errors.length === 0, connected, skipped, hooksInstalled, backups,
          summary: [`Connected ${connected.length} ${connected.length === 1 ? 'app' : 'apps'}${protection}.`, ...unprotected].join(' '), ...(errors.length ? { errors } : {}),
        };
      },
    ),
    'POST /api/onboarding/dismiss': withOwner(ownerApi('Dismissing onboarding'), async (c) => {
      await readOptionalJson(c.req);
      const saved = writeOnboardingMeta({ ...readOnboardingMeta(), dismissed: true, dismissed_at: nowIso() });
      broadcastEvent('onboarding_updated', { dismissed: true }, null, true);
      return { ok: true, dismissed: true, dismissed_at: saved.dismissed_at };
    }),

    'GET /api/setup/clients': async (c) => {
      if (c.boundAgent || c.actor !== 'human') throw new HttpError(403, ownerWeb('Viewing automatic app setup'));
      if (!isDirectLoopbackRequest(c.req)) {
        return { ok: true, local_setup_available: false, total: 0, detected: 0, configured_count: 0, clients: [] };
      }
      const clients = await listEnrichedSetupClients(buildLocalSetupOptions({ scope: 'user' }));
      return {
        ok: true, local_setup_available: true, total: clients.length,
        detected: clients.filter((cl) => cl.detected).length,
        configured_count: clients.filter((cl) => cl.configured).length, clients,
      };
    },
    'POST /api/setup/preview': withLocalOwner('Automatic app setup is limited to the local owner in the web UI', undefined, async (c) => {
      const { action, scope, cwd, agent, clientIds } = parseSetupPayload(await readJsonBody(c.req), { allowMultiple: false });
      const clientId = clientIds[0];
      const setupOpts = buildLocalSetupOptions({ scope, cwd });
      const def = setupDefs(setupOpts).find((d) => d.id === clientId);
      const report = setupClients({ ...setupOpts, clients: [clientId], agent, dryRun: true, uninstall: action === 'disconnect' });
      const files = report.results.map((r) => {
        const exists = Boolean(r.path && fs.existsSync(r.path));
        return {
          path: r.path, format: r.format, exists, status: r.status, backup_guaranteed: exists, preview: r.preview || '',
          ...(r.reason ? { reason: r.reason } : {}), ...(r.error ? { error: r.error } : {}),
        };
      });
      const label = def?.label || report.results[0]?.label || clientId;
      return {
        ok: report.ok, client: clientId, label, agent: agent || def?.defaultAgent || report.results[0]?.agent || clientId,
        action, already_connected: files.some((f) => Boolean(f.path && f.format && isClientConfigured(f.path, f.format))),
        supports_auto_connect: def?.supportsAutoConnect !== false, restart_hint: getClientRestartHint(clientId, label), files,
      };
    }),
    'POST /api/setup/apply': withLocalOwner('Automatic app setup is limited to the local owner in the web UI', undefined, async (c) => {
      const { action, scope, cwd, agent, clientIds } = parseSetupPayload(await readJsonBody(c.req), { allowMultiple: true });
      const setupOpts = buildLocalSetupOptions({ scope, cwd });
      const defs = setupDefs(setupOpts);
      const report = setupClients({ ...setupOpts, clients: clientIds, agent, dryRun: false, uninstall: action === 'disconnect' });
      const results = report.results.map((r) => ({
        ...formatSetupResult(r),
        ...(r.supportsAutoConnect === false ? { supports_auto_connect: false } : {}),
        ...(r.reason ? { reason: r.reason } : {}),
        ...(r.status === 'skipped' && r.preview ? { preview: r.preview } : {}),
        ...(r.error ? { error: r.error } : {}),
      }));
      const connected = action === 'connect' && Boolean(report.ok && results.some((r) => ['created', 'updated', 'unchanged'].includes(r.status)));
      const primaryDef = defs.find((d) => d.id === clientIds[0]);
      const restartHint = clientIds.length === 1
        ? getClientRestartHint(clientIds[0], primaryDef?.label || results[0]?.label || clientIds[0])
        : action === 'connect' ? 'Restart your newly connected AI apps to load Agent Hub' : 'Restart your disconnected AI apps to apply changes';
      broadcastEvent('setup_updated', { action, clients: clientIds, connected, ok: report.ok }, null, true);
      return { ok: report.ok, action, connected, restart_hint: restartHint, results };
    }),
    'GET /api/setup/hooks': withLocalOwner('Managing local IDE hooks is limited to the local owner in the web UI', undefined, () => ({
      ok: true, clients: getHooksStatus(userHooksOpts()).clients,
    })),
    'POST /api/setup/hooks': withLocalOwner('Managing local IDE hooks is limited to the local owner in the web UI', undefined, async (c) => {
      const body = await readJsonObject(c.req);
      assertNoRawPaths(body);
      const hookClient = resolveHooksClientId(body.client);
      if (!hookClient) {
        throw new HttpError(400, `Unsupported hooks client '${body.client}'. Supported: ${SUPPORTED_HOOK_CLIENTS.join(', ')}`);
      }
      const hookAction = String(body.action || 'install').trim().toLowerCase();
      if (hookAction !== 'install' && hookAction !== 'uninstall') {
        throw new HttpError(400, `Unsupported hooks action '${hookAction}' (expected 'install' or 'uninstall')`);
      }
      let result;
      try {
        result = applyHooksConfig({
          ...userHooksOpts(), client: hookClient, action: hookAction,
          includeAsyncRewake: body.includeAsyncRewake !== false, nodePath: process.execPath,
        });
      } catch (err) {
        throw new HttpError(400, err?.message || 'The hooks were not changed');
      }
      broadcastEvent('setup_updated', { hooks: true, client: hookClient, action: hookAction, installed: result.installed }, null, true);
      autoWake?.broadcastReachability();
      return result;
    }),

    'GET /api/config/public': (c) => {
      const s = db.getHubSettings();
      return {
        hubName: config.hubName, version: VERSION, uiHash: uiBuildHash, preset: config.preset, labels: config.labels,
        baseUrl: `http://${localHost}:${serverPort}`, rootDir: process.env.AGENT_HUB_DISPLAY_ROOT || config.rootDir,
        defaultHuman: config.defaultHuman,
        currentActor: c.auth.actor === 'teammate'
          ? { role: 'teammate', handle: c.auth.boundAgent, displayName: c.auth.displayName || c.auth.boundAgent }
          : { role: 'owner', handle: config.defaultHuman, displayName: config.defaultHuman },
        bridgeEnabled: Boolean(bridge?.enabled), runnersEnabled: Boolean(runner), aliases: config.aliases,
        ftsAvailable: db.ftsAvailable, projects: db.listProjects(), workspaces: db.listWorkspaces(),
        defaultApprovalMode: s.defaultApprovalMode || 'ask', autoUpdateClis: Boolean(s.autoUpdateClis),
        a2aCardUrl: '/.well-known/agent-card.json', mcpProtocolVersions: SUPPORTED_MCP_VERSIONS,
      };
    },

    'GET /api/about': async () => {
      const stats = db.getDbStats();
      const selfUpdateRoot = options.selfUpdateRootDir || config.rootDir;
      const selfUpdateBundled = options.selfUpdateBundled !== undefined ? Boolean(options.selfUpdateBundled) : isBundledRuntime;
      const updateInfo = await detectSelfUpdateMode(selfUpdateRoot, {
        isBundledRuntime: selfUpdateBundled,
        platform: options.selfUpdatePlatform || process.platform,
        arch: options.selfUpdateArch || process.arch,
        gitRunner: options.selfUpdateGitRunner,
      });
      return {
        name: 'Agent Hub', version: VERSION, node: process.version, platform: process.platform, arch: process.arch,
        uptime_sec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
        bind: config.bind || host, port: serverPort, data_dir: config.dataDir,
        zero_telemetry: true, zero_dependencies: true, license: 'MIT',
        install_mode: updateInfo.mode,
        can_self_update: Boolean(updateInfo.supported),
        git_branch: updateInfo.branch || null,
        git_head: updateInfo.short_head || null,
        dirty_tracked_count: updateInfo.dirty_tracked_count || 0,
        protocols: { mcp: LATEST_MCP_VERSION, mcp_apps: 'SEP-1865', a2a: '1.0' },
        counts: {
          mcp_tools: MCP_TOOLS.length, setup_clients: SUPPORTED_SETUP_CLIENTS.length,
          model_presets: MODEL_PRESETS.length, acp_presets: ACP_PRESETS.length, cli_presets: CLI_PRESETS.length,
          channels: stats.channels, messages: stats.messages, agents: stats.agents, claims: stats.claims,
          findings: stats.findings, memories: stats.memories, secrets: stats.secrets,
          skills: db.listSkills({}).length, automations: db.listAutomations({}).length,
        },
        links: ABOUT_LINKS,
      };
    },

    'GET /api/about/check-update': async () => {
      const fetchFn = options.fetchImpl || globalThis.fetch;
      const selfUpdateRoot = options.selfUpdateRootDir || config.rootDir;
      const selfUpdateBundled = options.selfUpdateBundled !== undefined ? Boolean(options.selfUpdateBundled) : isBundledRuntime;
      const updateInfo = await detectSelfUpdateMode(selfUpdateRoot, {
        isBundledRuntime: selfUpdateBundled,
        platform: options.selfUpdatePlatform || process.platform,
        arch: options.selfUpdateArch || process.arch,
        gitRunner: options.selfUpdateGitRunner,
      });
      let remoteHead = null;
      if (updateInfo.mode === 'git' && updateInfo.supported && (!options.fetchImpl || options.selfUpdateGitRunner)) {
        remoteHead = await checkRemoteGitHead(selfUpdateRoot, updateInfo.branch, { gitRunner: options.selfUpdateGitRunner });
      }
      const gitUpdateAvailable = Boolean(remoteHead && updateInfo.head && remoteHead !== updateInfo.head);
      const extra = {
        install_mode: updateInfo.mode,
        can_self_update: Boolean(updateInfo.supported),
        update_reason: updateInfo.reason || null,
        git_branch: updateInfo.branch || null,
        git_head: updateInfo.short_head || null,
        git_remote_head: remoteHead ? remoteHead.slice(0, 7) : null,
        git_update_available: gitUpdateAvailable,
        dirty_tracked_count: updateInfo.dirty_tracked_count || 0,
      };
      try {
        const upstream = await fetchFn(options.updateCheckUrl || GITHUB_RELEASES_LATEST_API, {
          method: 'GET', headers: { Accept: 'application/vnd.github+json', 'User-Agent': `agent-hub/${VERSION}` },
          signal: AbortSignal.timeout(5000),
        });
        if (!upstream.ok) {
          const error = upstream.status === 403 || upstream.status === 429
            ? 'GitHub API rate limit reached — try again later.'
            : `Release check returned HTTP ${upstream.status}.`;
          return { ok: false, current: VERSION, error, ...extra };
        }
        const data = await upstream.json();
        const latest = String(data?.tag_name || '').trim().replace(/^v/i, '');
        if (!latest || !/^\d+\.\d+\.\d+/.test(latest)) {
          return { ok: false, current: VERSION, error: 'Latest release tag could not be parsed.', ...extra };
        }
        const rawUrl = String(data?.html_url || '').trim();
        const releaseAvailable = compareSemver(latest, VERSION) > 0;
        return {
          ok: true, current: VERSION, latest,
          update_available: releaseAvailable || gitUpdateAvailable,
          release_update_available: releaseAvailable,
          release_url: /^https:\/\/github\.com\/ichikuruma22-star\/agent-hub\//i.test(rawUrl) ? rawUrl : ABOUT_LINKS.releases,
          published_at: typeof data?.published_at === 'string' ? data.published_at : null,
          ...extra,
        };
      } catch (err) {
        const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
        return {
          ok: false, current: VERSION,
          error: isTimeout
            ? 'Update check timed out (offline or blocked network).'
            : 'Could not reach GitHub Releases (offline or network unavailable).',
          ...extra,
        };
      }
    },

    'POST /api/about/update': withLocalOwner(
      'Updating Agent Hub is limited to the local owner in the web UI',
      'Updating Agent Hub is only available directly on the computer running Agent Hub',
      async (c) => {
      if (selfUpdateInFlight) {
        throw new HttpError(409, 'An Agent Hub update is already in progress.');
      }
      selfUpdateInFlight = true;
      try {
        const body = await readOptionalJson(c.req);
        const selfUpdateRoot = options.selfUpdateRootDir || config.rootDir;
        const selfUpdateBundled = options.selfUpdateBundled !== undefined ? Boolean(options.selfUpdateBundled) : isBundledRuntime;
        const platform = options.selfUpdatePlatform || process.platform;
        const arch = options.selfUpdateArch || process.arch;
        const updateInfo = await detectSelfUpdateMode(selfUpdateRoot, {
          isBundledRuntime: selfUpdateBundled,
          platform,
          arch,
          gitRunner: options.selfUpdateGitRunner,
        });
        const createBackup = () => db.createOnlineBackup(path.join(config.dataDir, 'backups'));

        if (updateInfo.mode === 'git') {
          const result = await performGitSelfUpdate({
            rootDir: selfUpdateRoot,
            currentVersion: VERSION,
            gitRunner: options.selfUpdateGitRunner,
            createBackup,
          });
          let restarting = false;
          if (result.updated && body.restart !== false && options.allowSelfRestart !== false) {
            if (typeof options.onSelfRestart === 'function') {
              await options.onSelfRestart({ rootDir: selfUpdateRoot, dataDir: config.dataDir, port: serverPort, host });
              restarting = true;
            } else {
              restarting = scheduleSelfRestart({
                rootDir: selfUpdateRoot,
                dataDir: config.dataDir,
                port: serverPort,
                host,
                closeServer: () => hubApiRef?.close(),
              });
            }
          }
          return { ...result, restarting };
        }

        if (updateInfo.mode === 'installer') {
          const fetchFn = options.fetchImpl || globalThis.fetch;
          const upstream = await fetchFn(options.updateCheckUrl || GITHUB_RELEASES_LATEST_API, {
            method: 'GET',
            headers: { Accept: 'application/vnd.github+json', 'User-Agent': `agent-hub/${VERSION}` },
            signal: AbortSignal.timeout(8000),
          });
          if (!upstream.ok) {
            throw new HttpError(502, `Could not query GitHub Releases (HTTP ${upstream.status}).`);
          }
          const data = await upstream.json();
          const latest = String(data?.tag_name || '').trim().replace(/^v/i, '');
          if (!latest || !/^\d+\.\d+\.\d+/.test(latest)) {
            throw new HttpError(502, 'Latest release version could not be parsed.');
          }
          if (compareSemver(latest, VERSION) <= 0 && body.force !== true) {
            return {
              ok: true,
              mode: 'installer',
              updated: false,
              already_up_to_date: true,
              from_version: VERSION,
              to_version: latest,
              restarting: false,
            };
          }
          const result = await prepareInstallerSelfUpdate({
            version: latest,
            currentVersion: VERSION,
            platform,
            arch,
            fetchImpl: fetchFn,
            downloadBaseUrl: options.updateDownloadBaseUrl,
            createBackup,
          });
          return { ...result, restarting: false };
        }

        throw new HttpError(400, updateInfo.reason || 'Automatic updates are not available for this installation.');
      } finally {
        selfUpdateInFlight = false;
      }
    }),

    'GET /api/attention': (c) =>
      getAttentionPayload({
        agent: getTargetAgent(c, c.sp.get('agent') || '', config.defaultHuman),
        workspaceId: c.sp.get('workspace_id') || c.sp.get('workspaceId') || null,
        approvals: c.actor !== 'teammate',
      }),
    'POST /api/attention/read': async (c) => {
      const body = await readJsonBody(c.req);
      const targetAgent = getTargetAgent(c, body?.agent || '', config.defaultHuman);
      const workspaceId = cleanWorkspaceId(body?.workspace_id ?? body?.workspaceId);
      let targetSeq;
      if (body?.seq !== undefined && body?.seq !== null && body?.seq !== '') {
        targetSeq = Number(body.seq);
        if (!Number.isInteger(targetSeq) || targetSeq < 0) throw new HttpError(400, 'seq must be a non-negative integer');
      } else {
        targetSeq = db.getLatestSeq(workspaceId);
      }
      const cursor = body?.channel ? db.setChannelCursor(targetAgent, body.channel, targetSeq) : db.setCursor(targetAgent, targetSeq);
      broadcastAttention();
      return { ok: true, agent: targetAgent, cursor, ...getAttentionPayload({ agent: targetAgent, workspaceId, approvals: c.actor !== 'teammate' }) };
    },

    'GET /api/mcp/traces': withNoTeammate('MCP protocol traces are limited to the room owner', (c) => {
      const traces = mcpTraces.list({ limit: c.sp.get('limit') || 150, ...pickParams(c.sp, ['agent', 'transport', 'method', 'tool', 'query'], '') });
      return { count: traces.length, traces, stats: mcpTraces.stats() };
    }),
    'DELETE /api/mcp/traces': withNoTeammate(
      'MCP protocol traces are limited to the room owner',
      withNoScoped('Scoped agent tokens cannot clear MCP traces', () => {
        mcpTraces.clear();
        return { ok: true, count: 0, traces: [], stats: mcpTraces.stats() };
      }),
    ),

    'POST /api/open-file': withNoScoped('Scoped agent tokens cannot open files in a local editor', async (c) => {
      const body = await readJsonBody(c.req);
      const rawFile = String(body.file_path ?? body.file ?? body.path ?? '').trim();
      if (!rawFile || rawFile.includes('\0')) throw new HttpError(400, 'file_path is required');

      const allowedRoots = [];
      const addRoot = (dir) => {
        if (!dir || typeof dir !== 'string') return;
        const resolved = path.resolve(dir);
        let root = resolved;
        try { root = fs.realpathSync(resolved); } catch { /* fallback */ }
        if (!allowedRoots.includes(root)) allowedRoots.push(root);
      };
      addRoot(config.rootDir);
      for (const ws of db.listWorkspaces({ includeArchived: false })) if (ws.cwd) addRoot(ws.cwd);

      const baseDir = (body.workspace_id && db.getWorkspace(body.workspace_id)?.cwd) || config.rootDir;
      const candidatePath = path.isAbsolute(rawFile) ? path.resolve(rawFile) : path.resolve(baseDir, rawFile);
      if (!fs.existsSync(candidatePath)) {
        if (!allowedRoots.some((root) => isPathInsideRoot(candidatePath, root))) {
          throw new HttpError(403, 'Path is outside registered workspace roots');
        }
        throw new HttpError(404, `File not found: ${rawFile}`);
      }
      let targetReal;
      try { targetReal = fs.realpathSync(candidatePath); } catch { throw new HttpError(404, `File not found: ${rawFile}`); }
      if (!allowedRoots.some((root) => isPathInsideRoot(targetReal, root))) {
        throw new HttpError(403, 'Path is outside registered workspace roots');
      }
      let st;
      try { st = fs.statSync(targetReal); } catch { throw new HttpError(404, `File not found: ${rawFile}`); }
      if (!st.isFile()) throw new HttpError(400, 'Target path must be a regular file');

      const lineNum = body.line != null && Number.isInteger(Number(body.line)) && Number(body.line) > 0 ? Number(body.line) : null;
      const detected = detectInstalledEditors(process.env, process.platform);
      const requestedEditor = body.editor ? String(body.editor).trim().toLowerCase() : '';
      if (requestedEditor && !ALLOWED_EDITORS.some((e) => e.id === requestedEditor)) {
        throw new HttpError(400, `Unsupported editor '${requestedEditor}'`);
      }
      const chosen = requestedEditor ? detected.find((e) => e.id === requestedEditor) || null : detected[0] || null;
      const availableEditors = detected.map((e) => e.id);
      if (body.dry_run === true || body.detect_only === true) {
        return { ok: true, dry_run: true, file: targetReal, line: lineNum, editor: chosen ? chosen.id : null, available_editors: availableEditors };
      }
      if (!chosen) return c.json(404, { error: 'No supported local editor found on PATH', file: targetReal, available_editors: availableEditors });
      const args = [...chosen.prefixArgs, ...chosen.gotoArgs(targetReal, lineNum)];
      if (chosen.viaCmd && args.some((a) => WIN_CMD_UNSAFE_RE.test(String(a)))) {
        return c.json(500, { ok: false, error: `Cannot safely launch ${chosen.id} via .cmd shim for path containing shell metacharacters` });
      }
      try {
        await new Promise((resolve, reject) => {
          let settled = false;
          const done = (fn, val) => { if (!settled) { settled = true; clearTimeout(timer); fn(val); } };
          const timer = setTimeout(() => done(resolve), 1500);
          timer.unref?.();
          let child;
          try { child = spawn(chosen.file, args, { detached: true, stdio: 'ignore', windowsHide: true, shell: false }); }
          catch (err) { return done(reject, err); }
          child.on('error', (err) => done(reject, err));
          child.once('spawn', () => { try { child.unref(); } catch { /* ignore */ } done(resolve); });
        });
      } catch (err) {
        const errCode = typeof err?.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(err.code) ? err.code : '';
        return c.json(500, { ok: false, error: errCode ? `Failed to launch ${chosen.id} (${errCode})` : `Failed to launch ${chosen.id}` });
      }
      return { ok: true, file: targetReal, line: lineNum, editor: chosen.id, available_editors: availableEditors };
    }),

    'GET /api/settings': withOwner(ownerWeb('Viewing full hub settings'), () => ({
      settings: db.getHubSettings(), effective: getEffectiveSettings(),
      dbStats: db.getDbStats(), backups: db.listBackups(path.join(config.dataDir, 'backups')),
    })),
    'PATCH /api/settings': withOwner(ownerWeb('Changing hub settings'), async (c) => {
      const settings = db.updateHubSettings(await readJsonBody(c.req));
      config.hubName = settings.hubName || baseHubName;
      config.defaultHuman = settings.defaultHuman || baseDefaultHuman;
      db.defaultHuman = config.defaultHuman;
      const effectiveMaxHops = settings.maxHops || baseMaxHops;
      config.runners.maxHops = effectiveMaxHops;
      if (runner) runner.maxHops = effectiveMaxHops;
      const effective = getEffectiveSettings();
      broadcastEvent('settings_updated', { settings, effective }, null, true);
      return { settings, effective };
    }),

    'GET /api/remote-access': withOwner(ownerApi('Viewing remote access settings'), async () => {
      const [tailscale, tunnelAvailable] = await Promise.all([
        options.detectTailscale
          ? options.detectTailscale()
          : detectTailscaleStatus(options.tailscaleExecFile || execFile),
        remoteTunnel.detect(),
      ]);
      return {
        ok: true, port: serverPort, localUrl: `http://${localHost}:${serverPort}`,
        lanUrls: reachableLanUrls(), lanAddress: lanCandidates().map((url) => new URL(url).hostname).find((ip) => ip !== tailscale?.ip) || null,
        tailscale, allowedOrigins: [...config.allowedOrigins],
        chatgptOriginsEnabled: CHATGPT_ORIGINS.every((o) => allowedOriginSet.has(o)),
        tunnel: remoteTunnel.status(),
        tunnelAvailable,
        push: webPush.status(),
        activePairingCodes: pairingCodes.activeCount(),
        tunnelCommands: {
          tailscaleFunnel: `tailscale funnel ${serverPort}`,
          cloudflared: `cloudflared tunnel --url http://127.0.0.1:${serverPort}`,
        },
      };
    }),
    'POST /api/remote-access/tunnel/start': withOwner(ownerApi('Starting remote HTTPS tunnel'), async (c) => {
      const body = await readJsonObject(c.req, { optional: true });
      try {
        const tunnel = await remoteTunnel.start({ provider: body.provider || 'cloudflared' });
        return { ok: true, tunnel };
      } catch (err) {
        throw new HttpError(400, err?.message || 'Failed to start quick tunnel');
      }
    }),
    'POST /api/remote-access/tunnel/stop': withOwner(ownerApi('Stopping remote HTTPS tunnel'), () => ({
      ok: true, tunnel: remoteTunnel.stop(),
    })),
    'POST /api/remote-access/pair-code': withOwner(ownerApi('Generating phone pairing code'), async (c) => {
      const body = await readJsonObject(c.req, { optional: true });
      const localUrl = `http://${localHost}:${serverPort}`;
      const lanUrls = reachableLanUrls();
      let chosen = '';
      if (typeof body.baseUrl === 'string' && body.baseUrl.trim()) {
        const candidate = body.baseUrl.trim().replace(/\/+$/, '');
        const strictHttps = validateStrictHttpsOrigin(candidate);
        const allowedLocal = candidate === localUrl || lanUrls.includes(candidate);
        if (strictHttps && (strictHttps === activeTunnelOrigin || allowedOriginSet.has(strictHttps) || /\.ts\.net$/i.test(new URL(strictHttps).hostname))) {
          chosen = strictHttps;
        } else if (allowedLocal) {
          chosen = candidate;
        } else {
          throw new HttpError(400, 'baseUrl must match the active tunnel, an allowed HTTPS origin, or a local LAN URL');
        }
      } else {
        const tailscale = options.detectTailscale
          ? await options.detectTailscale().catch(() => null)
          : await detectTailscaleStatus(options.tailscaleExecFile || execFile).catch(() => null);
        const tailscaleUrl = allowedOriginSet.has(tailscale?.httpsUrl) ? tailscale.httpsUrl : '';
        chosen = remoteTunnel.activeOrigin() || tailscaleUrl || lanUrls[0] || localUrl;
      }
      const issued = pairingCodes.issue({ baseUrl: chosen });
      return c.ok({ ok: true, baseUrl: chosen, ...issued }, { 'Cache-Control': 'no-store' });
    }),
    'GET /api/push/status': withOwner(ownerApi('Viewing push notifications'), () => ({
      ok: true, ...webPush.status(),
    })),
    'POST /api/push/subscribe': withOwner(ownerApi('Subscribing to push notifications'), async (c) => {
      const body = await readJsonObject(c.req);
      const sub = body.subscription && typeof body.subscription === 'object' ? body.subscription : body;
      try {
        const res = webPush.subscribe(sub, { label: body.label || '' });
        broadcastEvent('push_updated', webPush.status(), null, true);
        return res;
      } catch (err) {
        throw new HttpError(400, err?.message || 'Invalid push subscription');
      }
    }),
    'POST /api/push/unsubscribe': withOwner(ownerApi('Unsubscribing from push notifications'), async (c) => {
      const body = await readJsonObject(c.req, { optional: true });
      const res = webPush.unsubscribe(body.endpoint || body.id || '');
      broadcastEvent('push_updated', webPush.status(), null, true);
      return res;
    }),
    'POST /api/push/test': withOwner(ownerApi('Sending test push notification'), async () => {
      const res = await webPush.notify({
        title: `${config.hubName} · Push alerts active`,
        body: 'You will get encrypted phone/browser alerts for approvals, mentions, and failed runs.',
        tag: 'agent-hub-test',
        url: '/',
      });
      return { ok: res.ok, ...res };
    }),
    'POST /api/remote-access/origins': withOwner(ownerApi('Updating allowed remote origins'), async (c) => {
      const body = await readJsonObject(c.req);
      if (body.enableChatGPT !== undefined && typeof body.enableChatGPT !== 'boolean') {
        throw new HttpError(400, 'enableChatGPT must be a boolean');
      }
      const nextSet = new Set(config.allowedOrigins);
      const addedSet = new Set(persistedOriginsState.added);
      const removedSet = new Set(persistedOriginsState.removed);
      const addOriginEntry = (o) => { nextSet.add(o); addedSet.add(o); removedSet.delete(o); };
      const removeOriginEntry = (o) => { nextSet.delete(o); addedSet.delete(o); if (baseConfigOrigins.includes(o)) removedSet.add(o); };
      if (body.addOrigin !== undefined) {
        const valid = validateStrictHttpsOrigin(body.addOrigin);
        if (!valid) {
          throw new HttpError(400, 'addOrigin must be an exact https:// origin with no wildcards, credentials, paths, queries, or fragments');
        }
        addOriginEntry(valid);
      }
      if (body.removeOrigin !== undefined) {
        if (typeof body.removeOrigin !== 'string' || !body.removeOrigin.trim()) {
          throw new HttpError(400, 'removeOrigin must be a non-empty origin string');
        }
        const trimmed = body.removeOrigin.trim();
        let normalized = trimmed;
        try { normalized = new URL(trimmed).origin; } catch { /* keep trimmed */ }
        removeOriginEntry(trimmed);
        removeOriginEntry(normalized);
      }
      if (body.enableChatGPT === true) for (const o of CHATGPT_ORIGINS) addOriginEntry(o);
      else if (body.enableChatGPT === false) for (const o of CHATGPT_ORIGINS) removeOriginEntry(o);

      persistedOriginsState = { added: [...addedSet], removed: [...removedSet] };
      savePersistedOriginsState(persistedOriginsState);
      const allowedOrigins = syncAllowedOrigins([...nextSet]);
      broadcastEvent('settings_updated', { settings: db.getHubSettings(), effective: getEffectiveSettings([...allowedOrigins]) }, null, true);
      return { ok: true, allowedOrigins, chatgptOriginsEnabled: CHATGPT_ORIGINS.every((o) => allowedOriginSet.has(o)) };
    }),

    'GET /api/backups': withOwner(ownerWeb('Viewing backups'), () => ({
      ok: true, backups: db.listBackups(path.join(config.dataDir, 'backups')),
    })),
    'POST /api/backups': withOwner(ownerWeb('Creating backups'), (c) => {
      const backupsDir = path.join(config.dataDir, 'backups');
      const backup = db.createOnlineBackup(backupsDir);
      return c.created({
        ok: true, name: backup.name, size_bytes: backup.size_bytes, bytes: backup.bytes,
        created_at: backup.created_at, sha256: backup.sha256, integrity: backup.integrity,
        backup, backups: db.listBackups(backupsDir),
      });
    }),

    'GET /api/secrets': withNoTeammate(ownerWeb('Viewing shared secrets'), async (c) => {
      const agentFilter = c.boundAgent || (c.sp.get('agent') ? normalizeAgent(c.sp.get('agent'), config.aliases) : null);
      const secrets = await Promise.all(
        db.listSecrets({ agent: agentFilter }).map(async (s) => {
          let hasValue = false;
          try { hasValue = (await keychainGet(`secret.${s.name}`)) != null; } catch { hasValue = false; }
          return { ...s, has_value: hasValue };
        }),
      );
      return { ok: true, store: secretKeychain.storeName, secrets };
    }),
    'POST /api/secrets': withOwner(ownerApi('Managing shared secrets'), async (c) => {
      const body = await readJsonBody(c.req);
      const normName = db.normalizeSecretName(body.name);
      const existingMeta = db.getSecretMeta(normName);
      const hasNewValue = body.value !== undefined && String(body.value).trim() !== '';
      if (!hasNewValue && !existingMeta) throw new HttpError(400, 'Secret value is required');
      if (hasNewValue) await keychainSet(`secret.${normName}`, String(body.value));
      const createdBy = normalizeAgent(body.sender || body.created_by || config.defaultHuman, config.aliases) || config.defaultHuman;
      const { secret, rotated } = db.upsertSecretMeta({
        name: normName,
        description: body.description !== undefined ? body.description : existingMeta ? existingMeta.description : '',
        allowed_agents: body.allowed_agents !== undefined ? body.allowed_agents : existingMeta ? existingMeta.allowed_agents : [],
        created_by: createdBy,
      });
      const enrichedSecret = { ...secret, has_value: (await keychainGet(`secret.${normName}`)) != null };
      broadcastEvent('secrets_updated', { name: normName, rotated });
      let announcement = null;
      if (body.announce === true) {
        const unrestricted = !secret.allowed_agents.length || secret.allowed_agents.includes('*');
        const recipients = unrestricted ? [] : secret.allowed_agents;
        const targetText = unrestricted ? 'all connected agents' : recipients.map((a) => `@${a}`).join(', ');
        const verb = rotated ? 'rotated' : 'shared';
        const descNote = secret.description ? ` — ${secret.description}` : '';
        const noticeBody = [
          `Secret \`${normName}\` ${verb} with ${targetText}${descNote}.`,
          `Value stored in ${secretKeychain.storeName} (not in chat/DB).`,
          `Authorized agents: call \`hub_secret_get({ name: "${normName}" })\`.`,
        ].join(' ');
        announcement = postAndBroadcast({
          channel: normalizeChannel(body.channel || 'general'), sender: createdBy, to: recipients, kind: 'status',
          subject: `Secret ${verb}: ${normName}`, body: noticeBody,
          meta: { actor: c.actor === 'human' ? 'human' : 'api', secret_notice: normName, ...(unrestricted ? { mention_all: true } : {}) },
          wake: body.wake !== false, client: 'web',
        });
      }
      return c.created({ ok: true, secret: enrichedSecret, rotated, announced_seq: announcement?.message?.seq ?? null });
    }),

    'GET /api/project-config': withOwner(ownerApi('Viewing project configuration'), (c) => {
      const wsCwd = resolveWorktreeRepoRoot(c.sp.get('workspace_id') || c.sp.get('workspace') || '');
      return { ok: true, rootDir: wsCwd, ...loadProjectConfig(wsCwd) };
    }),
    'POST /api/project-config/init': withLocalOwner(
      'Initializing agent-hub.json is limited to the local owner in the web UI',
      'Initializing project configuration is only available directly on the computer running Agent Hub',
      async (c) => {
        const body = await readJsonObject(c.req, { optional: true });
        const dryRun = Boolean(body.dryRun ?? body.dry_run);
        const result = initProjectConfig(resolveWorktreeRepoRoot(body.workspace_id || body.workspace || ''), {
          dryRun, overwrite: Boolean(body.overwrite),
        });
        return c.json(dryRun ? 200 : 201, result);
      },
    ),

    'GET /api/worktrees': withNoTeammate('Teammate invite sessions cannot inspect host git worktrees', (c) =>
      listWorktrees(resolveWorktreeRepoRoot(c.sp.get('workspace_id') || ''), worktreeOpts()),
    ),
    'POST /api/worktrees': withOwner(ownerApi('Creating git worktrees'), async (c) => {
      const body = await readJsonBody(c.req);
      const created = await createWorktree(
        resolveWorktreeRepoRoot(body.workspace_id || ''),
        {
          agent: body.agent, slug: body.slug, base_branch: body.base_branch || '',
          ...(body.bootstrap !== undefined ? { bootstrap: body.bootstrap !== false } : {}),
        },
        worktreeOpts(),
      );
      broadcastEvent('worktrees_updated', { action: 'created', id: created.worktree.id, workspace_id: body.workspace_id || 'default' });
      return c.created(created);
    }),
    'POST /api/worktrees/prune': withOwner(ownerApi('Pruning git worktrees'), async (c) => {
      const body = await readOptionalJson(c.req);
      const wsId = body.workspace_id || body.workspace || '';
      const result = await pruneCleanWorktrees(resolveWorktreeRepoRoot(wsId), {
        ...worktreeOpts(), maxAgeMs: Number(body.maxAgeMs ?? body.max_age_ms ?? 0) || 0,
      });
      broadcastEvent('worktrees_updated', {
        action: 'pruned', workspace_id: wsId || 'default', pruned: result.pruned.length, ids: result.pruned.map((wt) => wt.id),
      });
      return result;
    }),

    'POST /api/attachments': async (c) => {
      const body = await readJsonBody(c.req, Math.ceil(MAX_ATTACHMENT_BYTES * 1.45) + 128 * 1024);
      const rawFilename = String(body.filename || body.name || '').trim();
      if (!rawFilename || rawFilename.includes('\0') || rawFilename.includes('..') || /[\\/]/.test(rawFilename)) {
        throw new HttpError(400, 'Valid filename (without path separators or "..") is required');
      }
      const safeFilename = path.basename(rawFilename).replace(/[\r\n"<>|:*?]/g, '_').slice(0, 180);
      const ext = path.extname(safeFilename).toLowerCase();
      if (BLOCKED_ATTACHMENT_EXTS.has(ext)) throw new HttpError(400, `File extension '${ext}' is not allowed for attachments`);
      const rawMime = String(body.mime || body.content_type || '').trim().toLowerCase().split(';')[0];
      const isTextMime = rawMime.startsWith('text/');
      if (!isTextMime && !ALLOWED_ATTACHMENT_MIMES.has(rawMime) && !((!rawMime || rawMime === 'application/octet-stream') && ALLOWED_TEXT_EXTS.has(ext))) {
        throw new HttpError(400, `Unsupported attachment MIME type '${rawMime || 'unknown'}'`);
      }
      const effectiveMime = rawMime || (ext === '.pdf' ? 'application/pdf' : 'text/plain');
      const b64Str = [body.base64, body.content_base64, body.data].find((v) => typeof v === 'string' && v.length > 0) || '';
      const buf = b64Str ? Buffer.from(b64Str, 'base64') : typeof body.content === 'string' ? Buffer.from(body.content, 'utf8') : null;
      if (!buf) throw new HttpError(400, 'Attachment requires either content (UTF-8 text) or base64');
      if (buf.length === 0) throw new HttpError(400, 'Attachment cannot be empty');
      if (buf.length > MAX_ATTACHMENT_BYTES) throw new HttpError(413, 'Attachment exceeds 5 MB limit');

      const attId = `att_${crypto.randomBytes(8).toString('hex')}`;
      const attDir = path.join(config.dataDir, 'attachments');
      await fsp.mkdir(attDir, { recursive: true });
      const storagePath = path.join(attDir, `${attId}${/^[.][a-z0-9]{1,12}$/.test(ext) ? ext : '.bin'}`);
      await fsp.writeFile(storagePath, buf);
      const textPreview =
        (isTextMime || ALLOWED_TEXT_EXTS.has(ext) || effectiveMime === 'application/json') && !buf.subarray(0, Math.min(buf.length, 4096)).includes(0)
          ? redactSecrets(buf.subarray(0, Math.min(buf.length, 8192)).toString('utf8')).slice(0, 4000)
          : '';
      const record = db.saveAttachment({
        id: attId, workspace_id: wsDefault(body.workspace_id || body.workspace), filename: safeFilename,
        mime: effectiveMime, size: buf.length, storage_path: storagePath, text_preview: textPreview,
      });
      return c.created({
        ok: true, id: record.id, filename: record.filename, mime: record.mime, size: record.size,
        text_preview: record.text_preview, created_at: record.created_at, attachment: record,
      });
    },

    'GET /api/skills': async (c) => {
      const wsId = wsDefault(c.sp.get('workspace') || c.sp.get('workspace_id'));
      const skills = await loadWorkspaceSkills(skillStorage(wsId).primary, db.listSkills({ workspace_id: wsId }), {
        homeDir: options.skillsHomeDir, includeExternalSkills: options.includeExternalSkills !== false,
      });
      return { ok: true, workspace_id: wsId, count: skills.length, skills };
    },
    'POST /api/skills': withOwner(ownerApi('Creating skills'), async (c) => {
      const body = await readJsonBody(c.req);
      return c.created(await saveSkillForWorkspace(wsDefault(body.workspace_id || body.workspace), body));
    }),

    'GET /api/memory/profiles': (c) => {
      const wsId = wsDefault(c.sp.get('workspace') || c.sp.get('workspace_id'));
      const cwd = resolveWritableWorkspaceCwd(resolveWorktreeRepoRoot(wsId));
      return { ok: true, ...db.getMemoryProfiles(wsId, { dataDir: config.dataDir, workspaceCwd: cwd }) };
    },
    'PUT /api/memory/profiles': withOwner(ownerApi('Editing USER.md / MEMORY.md / SOUL.md profiles'), async (c) => {
      const body = await readJsonBody(c.req);
      const wsId = wsDefault(body.workspace || body.workspace_id);
      const cwd = resolveWritableWorkspaceCwd(resolveWorktreeRepoRoot(wsId));
      const saveOpts = {
        scope: body.scope || 'user', workspace_id: wsId, content: body.content ?? '',
        syncDisk: Boolean(body.syncDisk ?? body.sync_disk), dataDir: config.dataDir, workspaceCwd: cwd,
      };
      let profile;
      let effectiveCwd = cwd;
      try { profile = db.saveMemoryProfile(saveOpts); } catch (err) {
        if (!isReadOnlyFsError(err) || path.resolve(cwd) === path.resolve(config.dataDir)) throw err;
        effectiveCwd = config.dataDir;
        profile = db.saveMemoryProfile({ ...saveOpts, workspaceCwd: config.dataDir });
      }
      broadcastEvent('memory_updated', { profile: profile.scope, workspace_id: wsId });
      return { ok: true, profile, profiles: db.getMemoryProfiles(wsId, { dataDir: config.dataDir, workspaceCwd: effectiveCwd }) };
    }),

    'GET /api/automations/runs': withOwner(ownerWeb('Viewing automation runs'), (c) => ({
      ok: true,
      runs: db.listAutomationRuns({
        automation_id: c.sp.get('automation_id') || null,
        workspace_id: c.sp.get('workspace') || c.sp.get('workspace_id') || null,
        limit: Number(c.sp.get('limit') || 50),
      }),
    })),
    'GET /api/automations': withOwner(ownerApi('Viewing automations'), (c) => ({
      ok: true,
      automations: db.listAutomations({ workspace_id: c.sp.get('workspace') || c.sp.get('workspace_id') || null }),
      status: automationEngine.getStatus(),
    })),
    'POST /api/automations': withOwner(ownerApi('Creating automations'), async (c) => {
      const body = await readJsonBody(c.req);
      if (String(body.trigger_type || body.trigger_kind || body.type || 'cron').trim().toLowerCase() === 'cron') {
        const check = validateCron(body.cron_expr ?? body.cron ?? body.schedule ?? '');
        if (!check.ok) throw new HttpError(400, check.error);
      }
      const automation = db.createAutomation(body);
      await syncAutomations({ id: automation.id, workspace_id: automation.workspace_id, action: 'created' });
      return c.created({ ok: true, automation });
    }),

    'GET /api/bridges/telegram': withOwner(ownerWeb('Viewing Telegram bridge settings'), () => {
      const st = telegramBridge.getStatus();
      return { ok: true, ...st, telegram: st };
    }),
    'PUT /api/bridges/telegram': withOwner(ownerApi('Configuring Telegram bridge'), async (c) => {
      const body = await readJsonBody(c.req);
      let nextHasToken = Boolean(db.getTelegramConfig().has_token_hint);
      if (body.clear_token === true || body.token === null) { await keychainDelete(TELEGRAM_TOKEN_KEY); nextHasToken = false; }
      else if (typeof body.token === 'string' && body.token.trim()) { await keychainSet(TELEGRAM_TOKEN_KEY, body.token.trim()); nextHasToken = true; }
      if (body.enabled === true && !nextHasToken) throw new HttpError(400, 'Telegram bot token is required before enabling Telegram bridge');
      db.saveTelegramConfig({ ...body, has_token_hint: nextHasToken });
      telegramBridge.reload();
      const st = telegramBridge.getStatus();
      broadcastEvent('telegram_updated', st, null, true);
      return { ok: true, ...st, telegram: st };
    }),
    'POST /api/bridges/telegram/test': withOwner(ownerApi('Testing Telegram bridge'), async (c) => {
      const body = await readOptionalJson(c.req);
      const result = await telegramBridge.testConnection({
        token: typeof body.token === 'string' ? body.token.trim() : '', chatId: body.chat_id || body.chatId || '',
      });
      return c.json(result.ok ? 200 : 502, result);
    }),

    'GET /api/usage/windows': withOwner(ownerApi('Viewing live usage windows'), (c) =>
      computeUsageWindowsPayload({ workspaceId: c.sp.get('workspace_id') || null }),
    ),
    'GET /api/system/ram': withOwner(ownerApi('Viewing RAM Guard telemetry'), async (c) => {
      const refresh = c.sp.get('refresh') === '1' || c.sp.get('refresh') === 'true';
      const snap = await ramGuard.snapshot({ refresh });
      return { ...snap, keep_awake: keepAwake.sync() };
    }),
    'POST /api/system/ram/free': withOwner(ownerApi('Freeing idle RAM'), async () => {
      const res = await ramGuard.freeNow();
      return res?.after ? { ...res, after: { ...res.after, keep_awake: keepAwake.status() } } : res;
    }),
    'PATCH /api/system/ram/config': withOwner(ownerApi('Updating RAM Guard settings'), async (c) => {
      const body = await readJsonBody(c.req);
      let cfg = null;
      const hasMode = body?.mode !== undefined;
      const hasKeepAwake = body?.keep_awake !== undefined || body?.keepAwake !== undefined;
      if (!hasMode && !hasKeepAwake) throw new HttpError(400, 'mode or keep_awake is required');
      if (hasMode) {
        const rawMode = String(body.mode ?? '').trim().toLowerCase();
        if (!RAM_MODES.includes(rawMode)) throw new HttpError(400, `mode must be one of: ${RAM_MODES.join(', ')}`);
        db.updateHubSettings({ ramGuardMode: rawMode });
        cfg = ramGuard.setConfig({ mode: rawMode });
      }
      let ka = keepAwake.status();
      if (hasKeepAwake) {
        const rawKa = body.keep_awake ?? body.keepAwake;
        if (typeof rawKa !== 'boolean') throw new HttpError(400, 'keep_awake must be a boolean');
        db.updateHubSettings({ keepAwake: rawKa });
        ka = keepAwake.setEnabled(rawKa);
      }
      const snapshot = { ...(await ramGuard.snapshot({ refresh: false })), keep_awake: ka };
      return { ok: true, config: cfg || { mode: snapshot.mode }, keep_awake: ka, snapshot };
    }),
    'GET /api/usage': (c) => {
      const runnerAgents = runner ? runner.listAgents() : [];
      const summary = db.getUsageSummary({ workspace_id: c.sp.get('workspace_id') || null, runnerAgents });
      if (c.actor === 'human' && !c.boundAgent) {
        const budgets = managedBudgets(runnerAgents, new Date());
        summary.budget_scope = 'all_workspaces';
        for (const row of summary.by_agent) Object.assign(row, budgets.get(row.agent_id));
      }
      return summary;
    },

    'GET /api/webhooks': (c) => {
      c.forbidScoped(`Scoped token for @${c.boundAgent} cannot view webhook settings`);
      const cfg = db.getWebhookConfig();
      const masked = toPublicWebhook(cfg, Boolean(readWebhookToken(cfg)));
      return { ok: true, ...masked, webhook: masked };
    },
    'PUT /api/webhooks': withOwner(ownerApi('Configuring push webhooks'), async (c) => {
      const existing = db.getWebhookConfig();
      const hasStoredToken = Boolean(readWebhookToken(existing));
      const { config: nextCfg, nextToken, clearToken } = validateWebhookConfigInput(await readJsonBody(c.req), existing, { hasStoredToken });
      let nextHasToken = hasStoredToken;
      if (clearToken) { secretKeychain.delete(WEBHOOK_TOKEN_KEY); nextHasToken = false; }
      else if (nextToken) { secretKeychain.set(WEBHOOK_TOKEN_KEY, nextToken); nextHasToken = true; }
      const masked = toPublicWebhook(db.saveWebhookConfig({ ...nextCfg, has_token_hint: nextHasToken }), nextHasToken);
      broadcastEvent('webhooks_updated', masked, null, true);
      return { ok: true, ...masked, webhook: masked };
    }),
    'POST /api/webhooks/test': withOwner(ownerApi('Testing push webhooks'), async (c) => {
      const body = await readOptionalJson(c.req);
      const saved = db.getWebhookConfig();
      const result = await sendWebhookNotification({
        config: {
          kind: body.kind !== undefined ? String(body.kind).trim().toLowerCase() : saved.kind,
          url: body.url !== undefined ? String(body.url).trim() : saved.url,
          chat_id: body.chat_id !== undefined ? String(body.chat_id).trim() : saved.chat_id,
        },
        token: typeof body.token === 'string' && body.token.trim() ? body.token.trim() : readWebhookToken(saved),
        event: 'test', title: `Test notification from ${config.hubName}`,
        body: 'Agent Hub push webhooks are connected and working.', hubName: config.hubName,
        details: { test: true }, fetchImpl: options.webhookFetchImpl || null,
      });
      return c.json(result.ok ? 200 : 502, result);
    }),

    'GET /api/workspaces/repos': withOwner(ownerApi('Discovering workspace repositories'), async (c) => {
      const wsCwd = resolveWorktreeRepoRoot(c.sp.get('workspace_id') || c.sp.get('workspace') || '');
      const discovered = discoverWorkspaceRepos(wsCwd, { ignoreRepositories: loadProjectConfig(wsCwd).ignoreRepositories });
      const gitEnv = options.runnerEnv || process.env;
      const repos = await Promise.all(discovered.repos.map(async (repo) => {
        let [branch, dirtyCount] = ['', 0];
        try {
          const st = await execGit(['status', '--porcelain=v2', '--branch', '-z'], repo.path, { env: gitEnv, timeout: 5000 });
          if (st.ok) { const p = parsePorcelainV2Z(st.stdout); branch = p.branch || ''; dirtyCount = p.entries.length; }
        } catch { /* best-effort */ }
        return { ...repo, branch, dirtyCount, clean: dirtyCount === 0 };
      }));
      return { ok: true, rootDir: discovered.rootDir, multiRepo: discovered.multiRepo, count: repos.length, repos };
    }),
    'GET /api/workspaces': (c) => ({ workspaces: db.listWorkspaces({ includeArchived: c.sp.get('include_archived') === 'true' }) }),
    'POST /api/workspaces': withOwner(ownerWeb('Creating a session'), async (c) => {
      const body = await readJsonBody(c.req);
      const created = db.createWorkspace({
        name: body.name, id: body.id || '', cwd: body.cwd || '', description: body.description || '', createdBy: config.defaultHuman,
      });
      const createdAgents = [];
      const agentWarnings = [];
      if (Array.isArray(body.starter_providers) && body.starter_providers.length && runner) {
        const LABEL = { claude: 'Claude', codex: 'Codex', omp: 'Oh My Pi', antigravity: 'Antigravity', acp: 'ACP' };
        for (const rawProv of body.starter_providers.slice(0, 6)) {
          const prov = String(rawProv || '').trim().toLowerCase();
          if (!LABEL[prov]) continue;
          const baseHandle = `${prov}-${created.workspace.id}`.slice(0, 32);
          const check = runner.checkHandle(baseHandle);
          try {
            createdAgents.push(runner.createAgent({
              id: check.free ? baseHandle : check.suggestion, display_name: `${LABEL[prov]} (${created.workspace.name})`,
              provider: prov, role: prov, cwd: created.workspace.cwd || '',
              channels: [created.starter_channel.name], approvalMode: 'ask', enabled: true,
            }));
          } catch (err) {
            agentWarnings.push(`${prov}: ${typeof err?.message === 'string' && err.message ? err.message : 'could not be created'}`);
          }
        }
      }
      return c.created({
        ...created, workspaces: broadcastWorkspaces(), channels: broadcastChannels(),
        created_agents: createdAgents, agent_warnings: agentWarnings,
      });
    }),

    'GET /api/tokens': withOwner(ownerWeb('Viewing scoped agent tokens'), (c) => ({
      tokens: db.listParticipantTokens({ agent_id: c.sp.get('agent') || null, include_revoked: c.sp.get('include_revoked') === 'true' }),
    })),
    'POST /api/tokens': withOwner(ownerWeb('Creating scoped agent tokens'), async (c) => {
      const body = await readJsonBody(c.req);
      const created = db.createParticipantToken({
        agent_id: body.agent_id || body.agent || '', label: body.label || '', created_by: config.defaultHuman,
      });
      broadcastEvent('tokens_updated', { id: created.record.id, agent_id: created.record.agent_id }, null, true);
      return c.created(created);
    }),

    'GET /api/invites': withOwner(ownerWeb('Viewing teammate invite links'), () => ({ ok: true, invites: db.listHumanInvites() })),
    'POST /api/invites': withOwner(ownerWeb('Creating teammate invite links'), async (c) => {
      const body = await readJsonBody(c.req);
      const ttlHours = Object.prototype.hasOwnProperty.call(body, 'ttl_hours')
        ? body.ttl_hours
        : Object.prototype.hasOwnProperty.call(body, 'ttlHours') ? body.ttlHours : undefined;
      const created = db.createHumanInvite({
        handle: body.handle, display_name: body.display_name ?? body.displayName ?? '',
        created_by: config.defaultHuman || 'human', ttl_hours: ttlHours,
      });
      const reqHost = (c.req.headers.host || '').trim();
      const originBase = reqHost
        ? `${isHttpsProxyRequest(c.req) ? 'https' : 'http'}://${reqHost}`
        : String(config.baseUrl || `http://${host}:${serverPort}`).replace(/\/+$/, '');
      broadcastEvent('invites_updated', { id: created.invite.id, handle: created.invite.handle }, null, true);
      return c.created({
        ok: true, invite: created.invite, raw_token: created.raw_token,
        join_url: `${originBase}/join?invite=${encodeURIComponent(created.raw_token)}`,
      });
    }),

    'POST /api/handoff/brief': withOwner('Preparing a handoff is limited to the workspace owner', async (c) => {
      const body = await readJsonBody(c.req);
      const ch = db.getChannel(normalizeChannel(body.channel || 'general'));
      if (!ch) throw new HttpError(404, 'Channel not found');
      return { ok: true, ...prepareHandoff(db, ch, { replyTo: body.reply_to, compact: body.compact === true, includeWork: body.include_work === true }) };
    }),

    'GET /api/runner/detected-clients': async (c) => {
      if (c.actor !== 'human') return c.json(403, { error: 'Sign in to view installed apps' });
      try { return await readDesktopClients(options.desktopInventoryFile ?? desktopInventoryFile()); }
      catch { return c.json(503, { error: 'The desktop client list could not be read' }); }
    },

    'GET /api/relays': withOwner(ownerApi('Viewing pending relays'), (c) => ({
      ok: true,
      relays: db.listPendingRelays({ channel: c.sp.get('channel') || null, status: c.sp.get('status') || 'pending', limit: c.sp.get('limit') || 100 }),
    })),

    'POST /api/runners/resume-hop': withOwner(ownerApi('Resuming hop-ceiling pauses'), async (c) => {
      if (!runner) throw new HttpError(404, 'Managed agents are disabled (AGENT_HUB_RUNNERS=0)');
      const body = await readJsonBody(c.req);
      return runner.resumeHopCeiling({ channel: body.channel || '', seq: body.seq ?? null, agent: body.agent || '' });
    }),

    'GET /api/needs-you': withOwner(ownerApi('Viewing the Needs You inbox'), async (c) => {
      const wsId = c.sp.get('workspace_id') || '';
      const nowMs = Date.now();
      const pending_relays = db.listPendingRelays({ status: 'pending', limit: 100 });
      const pending_approvals = (typeof runner?.store?.listApprovals === 'function' ? runner.store.listApprovals({ status: 'pending', limit: 100 }) : [])
        .map((ap) => ({ ...ap, channel: runner.store.getRun(ap.run_id)?.channel || '' }));
      // Not waiting on the owner: a proposal that another agent can decide, or one left behind in an archived room.
      // People, agents with a token of their own and managed API agents cannot decide proposals.
      const canDecide = (id) => {
        const meta = db.getAgent(id)?.metadata;
        return Boolean(meta) && !meta.teammate && !meta.removed_at && !meta.retired_at
          && !(meta.managed && meta.provider === 'openai-compat') && !db.listParticipantTokens({ agent_id: id }).length;
      };
      const waitsOnOwner = (p) => [...p.to, ...p.mentions].some((id) => db.isOwnerOrSystemViewer(id)) || !p.to.some(canDecide);
      const { proposals, unread_mentions: unread, pending_acks: acks, blocked_claims } = db.getAttentionSummary(config.defaultHuman);
      const inOpenRooms = (messages) => messages.flatMap((m) => {
        const room = db.getChannel(m.channel);
        if (!room || room.archived) return [];
        const text = m.meta?.blind_sealed === true ? 'Sealed answer' : String(m.subject || m.body).replace(/\s+/g, ' ').trim();
        return [{ seq: m.seq, channel: m.channel, workspace_id: room.workspace_id || 'default', sender: m.sender, preview: text.slice(0, 160), created_at: m.created_at }];
      });
      const pending_proposals = inOpenRooms(proposals.filter(waitsOnOwner));
      const pending_acks = inOpenRooms(acks);
      const awaitingAck = new Set(acks.map((m) => m.seq));
      const unread_mentions = inOpenRooms(unread.filter((m) => !awaitingAck.has(m.seq)));

      const activeClaims = db.listClaims({ status: 'active', include_expired: true });
      const claimsByOwner = new Map();
      for (const cl of activeClaims) {
        if (!cl.owner) continue;
        if (!claimsByOwner.has(cl.owner)) claimsByOwner.set(cl.owner, []);
        claimsByOwner.get(cl.owner).push(cl);
      }
      const leaseScope = (cl) => cl.scope_key || (Array.isArray(cl.paths) && cl.paths[0]) || cl.target || '';
      const paused_agents = (typeof runner?.getPausedAgents === 'function' ? runner.getPausedAgents() : []).map((entry) => {
        const seenIds = new Set();
        const active_leases = [];
        const owners = entry.reason === 'hop_ceiling' && entry.from && entry.from !== entry.agent ? [entry.agent, entry.from] : [entry.agent];
        for (const ownerId of owners) {
          for (const cl of claimsByOwner.get(ownerId) || []) {
            if (seenIds.has(cl.id)) continue;
            seenIds.add(cl.id);
            active_leases.push({
              id: cl.id, scope: leaseScope(cl), scope_key: cl.scope_key || '', target: cl.target || '',
              paths: Array.isArray(cl.paths) ? cl.paths : [], file_path: cl.file_path || '', mode: cl.mode, owner: cl.owner,
              expires_at: cl.expires_at || null, worktree: cl.worktree || '', expired: Boolean(cl.expired),
            });
          }
        }
        return { ...entry, active_leases };
      });

      const expiring_leases = activeClaims
        .filter((cl) => cl.expires_at && Number.isFinite(Date.parse(cl.expires_at)) && Date.parse(cl.expires_at) <= nowMs + 15 * 60 * 1000)
        .map((cl) => {
          const expMs = Date.parse(cl.expires_at);
          return { ...cl, scope: leaseScope(cl), remaining_ms: Math.max(0, expMs - nowMs), expired: expMs <= nowMs };
        })
        .sort((a, b) => Date.parse(a.expires_at) - Date.parse(b.expires_at));

      const ready_blind_rounds = [];
      for (const m of db.getActiveBlindRounds()) {
        const round = m.meta?.blind_round;
        if (!round || round.status !== 'sealed') continue;
        const targets = Array.isArray(round.targets) ? round.targets : [];
        const submitted = Array.isArray(round.submitted) ? round.submitted : Array.isArray(round.responded) ? round.responded : [];
        const respondedCount = Number.isFinite(Number(round.responded_count)) ? Number(round.responded_count) : submitted.length;
        if (targets.length > 0 && respondedCount >= targets.length) {
          ready_blind_rounds.push({
            id: round.id, seq: m.seq, channel: m.channel, subject: m.subject || '',
            targets, submitted, responded_count: respondedCount, status: round.status, created_at: round.created_at || m.created_at,
          });
        }
      }

      let unmerged_worktrees = [];
      try {
        const repoHint = resolveWorktreeRepoRoot(wsId);
        const runnerEnv = options.runnerEnv || process.env;
        const gitDir = runnerEnv?.GIT_DIR ? path.resolve(repoHint, runnerEnv.GIT_DIR) : findGitDirUpward(repoHint);
        if (gitDir) unmerged_worktrees = await listWorktreesToReview(repoHint, gitDir, worktreeOpts(), {
          refresh: c.sp.get('refresh') === 'true', onChange: () => { if (!hubClosed) broadcastAttention(); },
        });
      } catch { unmerged_worktrees = []; }
      unmerged_worktrees = markWorktreesInUse(unmerged_worktrees, activeClaims);

      // Yield once on fast cache/non-git paths so an already-destroyed response is observed before sending.
      await Promise.resolve();
      if (hubClosed || c.res.destroyed || c.res.writableEnded) return;
      const computer_approvals = computerUse ? computerUse.listPendingApprovals() : [];
      const usage = computeUsageWindowsPayload({ workspaceId: wsId });
      const { alerts: usage_alerts, generated_at: usage_generated_at } = usage;
      const paused = new Set(paused_agents.map((p) => `${p.agent}:${p.reason}_paused`));
      const extraAlerts = usage_alerts.filter((alert) => !paused.has(`${alert.agent_id}:${alert.kind}`));
      const blocked = pending_relays.length + pending_approvals.length + computer_approvals.length + pending_proposals.length + paused_agents.length
        + unread_mentions.length + pending_acks.length;
      // An expired lease is already free, so it stays in the list and out of the notices.
      const notices = expiring_leases.filter((cl) => !cl.expired).length + extraAlerts.length + blocked_claims.length;
      return {
        ok: true,
        total_count: blocked + expiring_leases.length + extraAlerts.length + blocked_claims.length + ready_blind_rounds.length + unmerged_worktrees.length,
        counts: { blocked, review: ready_blind_rounds.length + unmerged_worktrees.filter((wt) => !wt.in_progress).length, notices },
        pending_relays, pending_approvals, computer_approvals, pending_proposals, unread_mentions, pending_acks, blocked_claims,
        usage_alerts, usage_generated_at,
        ...(c.sp.get('include_usage_windows') === 'true' ? { usage_windows: usage } : {}),
        paused_agents, expiring_leases, ready_blind_rounds, unmerged_worktrees,
      };
    }),

    'GET /api/overview': (c) => {
      const requestedAgent = c.sp.get('agent') || '';
      const agent = c.actor === 'teammate' ? c.boundAgent : c.boundAgent ? c.requireBoundMatch(requestedAgent, 'agent') : requestedAgent;
      return executeTool(runtime, 'hub_overview', { agent, recent_limit: Number(c.sp.get('limit') || 30) }, agent, null, c.authCtx);
    },

    'GET /api/agents': () => ({ agents: db.listAgents(getActiveWaiters()) }),
    'GET /api/agents/reachability': reachabilityRoute,
    'GET /api/auto-wake/reachability': reachabilityRoute,
    'GET /api/auto-wake': () => ({ ok: true, ...autoWake.getConfig() }),
    'PUT /api/auto-wake': withOwner(ownerApi('Changing auto-wake settings'), async (c) => ({
      ok: true, ...autoWake.updateConfig(await readJsonBody(c.req)),
    })),

    'POST /api/agents': async (c) => {
      const body = await readJsonBody(c.req);
      if (c.boundAgent) c.requireBoundMatch(body.agent || body.id, 'agent');
      return { agent: await executeTool(runtime, 'hub_register', body, c.boundAgent || body.agent || body.id, null, c.authCtx) };
    },

    'GET /api/memory': (c) => {
      const [ch, query, projectDir] = [c.sp.get('channel') || '', c.sp.get('query') || '', c.sp.get('project_dir') || ''];
      const includeArchived = c.sp.get('include_archived') === 'true';
      if (c.actor === 'human') {
        return {
          memory: db.recallMemory({
            all: true, query, channel: ch, project_dir: projectDir,
            scope: c.sp.get('scope') || '', include_archived: includeArchived, limit: 200,
          }),
        };
      }
      const rawWho = String(c.sp.get('agent') || '').toLowerCase();
      const who = c.boundAgent ? c.requireBoundMatch(rawWho, 'agent') : rawWho;
      if (!who) throw new HttpError(400, 'agent is required');
      db.assertAgentAllowed(who, ch || null);
      const excludedCh = db.getAgentExcludedChannels(who);
      const managedCfg = runner?.agents?.get(who)?.config;
      const rawNotes = db.recallMemory({
        owner_uid: managedCfg?.uid || `ext:${who}`, channel: ch || 'general',
        project_dir: projectDir || managedCfg?.cwd || config.rootDir,
        query, include_archived: includeArchived, touch: true, limit: 100,
      });
      return {
        memory: excludedCh.size ? rawNotes.filter((n) => n.scope !== 'room' || !excludedCh.has(normalizeChannel(n.channel || ''))) : rawNotes,
      };
    },
    'POST /api/memory': withOwner('saving notes from the API is limited to the owner (agents use hub_memory_save)', async (c) => {
      const body = await readJsonBody(c.req);
      const scope = body.scope || 'room';
      let [owner, agentId] = ['', config.defaultHuman];
      if (scope === 'private') {
        agentId = String(body.agent || '').toLowerCase().replace(/^@/, '');
        if (!agentId) throw new HttpError(400, 'a note for one agent needs agent');
        owner = runner?.agents?.get(agentId)?.config?.uid || `ext:${agentId}`;
      }
      const note = db.saveMemory({
        agent_id: agentId, owner_uid: owner, scope, channel: body.channel || 'general',
        project_dir: body.project_dir || (scope === 'project' ? config.rootDir : ''),
        supersedes_id: body.supersedes_id ?? null, content: body.content, tags: body.tags || [],
        source: `owner:${config.defaultHuman}${body.from_seq ? ` from #${Number(body.from_seq)}` : ''}`,
      });
      broadcastEvent('memory_updated', { id: note.id });
      return c.created({ note });
    }),

    'GET /api/channels': (c) => ({
      channels: db.listChannels({ includeArchived: c.sp.get('include_archived') === 'true', workspace_id: c.sp.get('workspace_id') || null }),
    }),
    'POST /api/channels/unread': async (c) => {
      const { read } = await readJsonObject(c.req);
      return { unread: db.countUnreadByRoom(read, c.boundAgent || config.defaultHuman) };
    },
    'POST /api/channels': async (c) => {
      const body = await readJsonBody(c.req);
      if (!body.name || !String(body.name).trim()) throw new HttpError(400, 'name is required');
      const wsId = body.workspace_id ? String(body.workspace_id).trim().toLowerCase() : 'default';
      const rawNorm = normalizeChannel(body.name);
      const lookupName = wsId !== 'default' && !rawNorm.startsWith(`${wsId}__`) ? `${wsId}__${rawNorm}`.slice(0, 64) : rawNorm;
      const prior = db.getChannel(lookupName);
      if (prior && c.actor === 'teammate') db.assertAgentAllowed(c.boundAgent, prior.name);
      if (prior?.archived) throw new HttpError(409, `#${prior.display_name || prior.name} exists and is archived. Unarchive it instead.`);
      const rawKind = body.kind !== undefined && body.kind !== '' ? String(body.kind).trim().toLowerCase() : '';
      const kind = rawKind || (body.parent_channel ? 'temp' : c.boundAgent ? 'temp' : 'main');
      let parentChannel = body.parent_channel ? String(body.parent_channel).trim() : '';
      if (!parentChannel && kind === 'temp' && c.boundAgent) {
        const defGen = db.defaultGeneralChannelName(wsId);
        if (defGen !== lookupName && db.getChannel(defGen)) parentChannel = defGen;
      }
      if (body.auto_notify !== undefined) {
        if (typeof body.auto_notify !== 'boolean') throw new HttpError(400, 'auto_notify must be a boolean');
        if (body.auto_notify) c.requireOwner(ownerApi('Enabling channel auto-notify policy'));
      }
      const ch = db.ensureChannel(body.name, body.topic || '', c.boundAgent || body.created_by || config.defaultHuman, {
        workspace_id: wsId,
        kind,
        parent_channel: parentChannel,
        auto_notify: Boolean(body.auto_notify),
      });
      if (Array.isArray(body.agents) && body.agents.length && runner) {
        c.requireOwner(ownerWeb('choosing listening agents'));
        for (const id of body.agents) {
          const a = runner.listAgents().find((x) => x.config.id === id);
          if (a && a.config.channels.length && !a.config.channels.includes(ch.name)) {
            runner.updateAgent(id, { channels: [...a.config.channels, ch.name] });
          }
        }
      }
      return c.created({ channel: ch, channels: broadcastChannels() });
    },
    'POST /api/channels/tidy': withOwner(ownerApi('Tidying channels'), async (c) => {
      const body = await readJsonObject(c.req, { optional: true });
      const tidy = db.tidyChannels(body, (name, targetChannel, workspaceId) => {
        const res = mergeBackChannel(name, {
          targetChannel, workspaceId,
          sender: config.defaultHuman,
          archive: body.archive !== false,
          wake: false,
          actor: c.actor === 'human' ? 'human' : 'api',
        });
        return { source: res.source.name, target: res.target, seq: res.message.seq };
      });
      return { ok: !tidy.skipped.length, ...tidy, channels: broadcastChannels() };
    }),

    'GET /api/threads': withOwner('Only the owner can browse threads across rooms', (c) => {
      const before = c.sp.has('before') ? Number(c.sp.get('before')) : null;
      if (before !== null && (!Number.isSafeInteger(before) || before < 1)) throw new HttpError(400, 'Invalid thread cursor');
      return db.listThreads({
        workspace: c.sp.get('workspace_id') || 'default', before, query: c.sp.get('q') || '',
        review: c.sp.get('filter') === 'review',
        saved: c.sp.get('filter') === 'saved' ? c.sp.getAll('id').slice(0, 100) : null,
      });
    }),

    'GET /api/messages': async (c) => {
      const readerAgent = c.boundAgent || c.sp.get('agent') || '';
      const mentionsForParam = c.sp.get('mentions_for') || null;
      const markRead = c.sp.get('mark_read') !== 'false';
      const numOrNull = (k) => (c.sp.has(k) ? Number(c.sp.get(k)) : null);
      const data = await executeTool(
        runtime, 'hub_read',
        {
          channel: c.sp.get('channel') || null, workspace_id: c.sp.get('workspace_id') || null,
          since_seq: numOrNull('since_seq'), before_seq: numOrNull('before_seq'),
          mentions_for: mentionsForParam, sender: c.sp.get('sender') || null, reply_to: numOrNull('reply_to'),
          kind: c.sp.get('kind') || null, pinned: c.sp.get('pinned') === 'true' ? true : null,
          query: c.sp.get('query') || null, limit: c.sp.has('limit') ? Number(c.sp.get('limit')) : 60, mark_read: markRead,
        },
        readerAgent || mentionsForParam || '', null, c.authCtx,
      );
      const claimTarget = normalizeAgent(readerAgent || '', config.aliases);
      if (markRead && autoWake && claimTarget && claimTarget !== config.defaultHuman && Array.isArray(data?.messages) && data.messages.length > 0) {
        claimReadMessages(claimTarget, data.messages, 'http_read');
      }
      return data;
    },
    'POST /api/messages': async (c) => {
      const hasScreenshot = c.req.headers['x-hub-screenshot'] === '1';
      const body = await readJsonBody(
        c.req, hasScreenshot ? MAX_BODY_BYTES + 4 * (Math.ceil(MAX_GALLERY_BYTES / 3) + MAX_SCREENSHOTS) : MAX_BODY_BYTES,
      );
      if (body.screenshot !== undefined && body.screenshots !== undefined) throw new HttpError(400, 'Use one screenshot field');
      const images = body.screenshots === undefined ? (body.screenshot === undefined ? [] : [body.screenshot]) : body.screenshots;
      if (!Array.isArray(images) || ((hasScreenshot || body.screenshots !== undefined) && !images.length)) {
        throw new HttpError(400, 'Missing screenshot');
      }
      if (images.length > MAX_SCREENSHOTS) throw new HttpError(413, `Choose up to ${MAX_SCREENSHOTS} screenshots`);
      const screenshots = images.map(decodeScreenshot);
      if (screenshots.reduce((bytes, item) => bytes + item.image.length, 0) > MAX_GALLERY_BYTES) {
        throw new HttpError(413, 'Screenshots exceed 24 MB total');
      }
      if (hasScreenshot) {
        delete body.screenshot;
        delete body.screenshots;
        if (Buffer.byteLength(JSON.stringify(body)) > MAX_BODY_BYTES) throw new HttpError(413, 'Message exceeds size limit');
      }
      const isTeammate = c.actor === 'teammate';
      const sender = isTeammate
        ? c.boundAgent
        : c.boundAgent
          ? c.requireBoundMatch(body.sender || body.from, 'sender')
          : normalizeAgent(body.sender || body.from || config.defaultHuman, config.aliases);

      const canOverride = !c.boundAgent && (c.actor === 'human' || config.runners?.apiAdmin);
      let cleanOverrides = null;
      if (canOverride && body.overrides && typeof body.overrides === 'object' && !Array.isArray(body.overrides)) {
        const ov = {};
        if (typeof body.overrides.model === 'string' && body.overrides.model.trim()) ov.model = body.overrides.model.trim().slice(0, 120);
        if (typeof body.overrides.effort === 'string' && body.overrides.effort.trim()) ov.effort = body.overrides.effort.trim().slice(0, 32);
        if (typeof body.overrides.approvalMode === 'string' && body.overrides.approvalMode.trim()) {
          ov.approvalMode = body.overrides.approvalMode.trim().slice(0, 32);
        }
        if (body.overrides.planMode !== undefined) ov.planMode = Boolean(body.overrides.planMode);
        if (typeof body.overrides.worktreeCwd === 'string' && body.overrides.worktreeCwd.trim()) {
          ov.worktreeCwd = path.resolve(body.overrides.worktreeCwd.trim());
        }
        if (Object.keys(ov).length > 0) cleanOverrides = ov;
      }

      const targetChannelRow = db.getChannel(normalizeChannel(body.channel || 'general'));
      const resolvedAttachments = [];
      if (Array.isArray(body.attachments) && body.attachments.length > 0) {
        if (body.attachments.length > 10) throw new HttpError(400, 'Maximum 10 attachments per message');
        for (const rawAtt of body.attachments) {
          const attId = typeof rawAtt === 'string' ? rawAtt.trim() : String(rawAtt?.id || '').trim();
          if (!attId) continue;
          const rec = db.getAttachment(attId);
          if (!rec) throw new HttpError(404, `Attachment '${attId}' not found`);
          if (c.authCtx.boundAgent && targetChannelRow?.workspace_id && rec.workspace_id && rec.workspace_id !== targetChannelRow.workspace_id) {
            throw new HttpError(403, `Attachment '${attId}' belongs to a different workspace`);
          }
          resolvedAttachments.push({
            id: rec.id, filename: rec.filename, name: rec.filename, mime: rec.mime, size: rec.size,
            url: `/api/attachments/${encodeURIComponent(rec.id)}`, text_preview: rec.text_preview || '',
            ...(!rec.mime.startsWith('image/') && rec.text_preview ? { content: rec.text_preview } : {}),
          });
        }
      }

      const fallbackBody =
        screenshots.length > 1 ? `${screenshots.length} screenshots` : screenshots.length ? 'Screenshot'
          : resolvedAttachments.length > 1 ? `${resolvedAttachments.length} attachments`
            : resolvedAttachments.length === 1 ? `Attachment: ${resolvedAttachments[0].filename}` : '';
      const reqBlind = body.blind_compare === true || body.blind === true || body.meta?.blind_compare === true || body.meta?.blind === true;
      const reqCompare = body.compare === true || body.meta?.compare === true;
      const rawBlindRoundId = typeof body.blind_round_id === 'string'
        ? body.blind_round_id.trim() : typeof body.meta?.blind_round_id === 'string' ? body.meta.blind_round_id.trim() : '';
      const cleanBlindRoundId = /^bld_[a-zA-Z0-9_-]{4,40}$/.test(rawBlindRoundId) ? rawBlindRoundId : '';

      if (body.comparison_revision !== undefined) {
        c.requireOwner('Only the owner can post a reviewed comparison');
        const current = db.getThread(body.reply_to);
        if (
          !body.comparison_revision || current?.root?.seq !== body.reply_to || current?.root?.channel !== body.channel ||
          comparisonRevision(current) !== body.comparison_revision
        ) {
          throw new HttpError(409, 'This comparison changed. Reopen the thread to review the current replies.');
        }
      }

      return c.created(postAndBroadcast({
        channel: normalizeChannel(body.channel || 'general'), sender,
        meta: {
          actor: isTeammate ? 'teammate' : c.actor === 'human' && sender === config.defaultHuman ? 'human' : c.actor === 'human' ? 'web' : 'api',
          ...(isTeammate ? { human_teammate: true } : {}),
          ...(c.boundAgent && !isTeammate ? { scoped_token: true } : {}),
          ...(cleanOverrides ? { overrides: cleanOverrides } : {}),
          ...(resolvedAttachments.length ? { attachments: resolvedAttachments } : {}),
          ...(reqCompare ? { compare: true } : {}), ...(reqBlind ? { blind_compare: true } : {}),
          ...(cleanBlindRoundId ? { blind_round_id: cleanBlindRoundId } : {}),
        },
        to: body.to || [], requireBlindRound: body.require_blind_round === true, reply_to: body.reply_to ?? null,
        kind: body.kind || 'chat', subject: body.subject || '', body: String(body.body ?? '').trim() || fallbackBody,
        screenshots, files: body.files || [], ack_required: Boolean(body.ack_required),
        delivery_mode: body.delivery_mode || 'steer', proposal_status: body.proposal_status || null,
        wake: body.wake !== false, forceWake: Boolean(body.force_wake), client: body.client || (isTeammate ? 'teammate' : 'web'),
      }));
    },

    'GET /api/wait': async (c) => {
      const rawWaitAgent = c.sp.get('agent') || '';
      const agent = c.boundAgent ? c.requireBoundMatch(rawWaitAgent, 'agent') : normalizeAgent(rawWaitAgent, config.aliases);
      if (!agent) throw new HttpError(400, 'agent query parameter is required');
      const rawChannel = c.sp.get('channel');
      const channel = rawChannel && rawChannel !== 'all' ? normalizeChannel(rawChannel) : null;
      const explicitSince = c.sp.has('since_seq');
      const since = explicitSince ? Number(c.sp.get('since_seq')) : channel ? db.getChannelCursor(agent, channel) : db.getCursor(agent);
      const ac = new AbortController();
      c.res.on('close', () => { if (!c.res.writableEnded) ac.abort(); });
      const resWait = await waitForMessages({
        agent, since_seq: since, after_channel_cursor: !explicitSince, channel,
        mentions_only: c.sp.get('mentions_only') !== 'false',
        timeoutMs: Math.max(1, Math.min(Number(c.sp.get('timeout') || 60), 120)) * 1000, signal: ac.signal,
      });
      if (resWait.messages.length > 0) {
        const lastSeq = resWait.messages[resWait.messages.length - 1].seq;
        if (channel) db.setChannelCursor(agent, channel, lastSeq);
        else db.setCursor(agent, lastSeq);
        autoWake?.markClaimed(agent, lastSeq, { channel, reason: 'http_wait' });
      }
      return resWait;
    },

    'GET /api/claims': (c) => ({
      claims: db.listClaims({
        status: c.sp.get('status') || 'active', include_expired: c.sp.get('include_expired') !== 'false',
        ...pickParams(c.sp, ['contest', 'project', 'workspace_id', 'owner']),
      }),
    }),
    'POST /api/claims': async (c) => {
      const claimBody = bindActorOwner(c, await readJsonObject(c.req));
      const result = await executeTool(runtime, 'hub_claim', claimBody, c.boundAgent || claimBody.owner || config.defaultHuman, null, c.authCtx);
      return c.json(result.conflict ? 409 : 200, result);
    },
    'POST /api/claims/release': async (c) => {
      const result = await executeTool(runtime, 'hub_release', await readJsonBody(c.req), c.boundAgent || config.defaultHuman, null, c.authCtx);
      return c.json(result.ok ? 200 : 404, result);
    },
    'GET /api/claims/ready': (c) => {
      const claims = db.listReadyClaims(pickParams(c.sp, ['contest', 'project', 'workspace_id', 'owner', 'priority']));
      return { count: claims.length, ready_keys: claims.map((cl) => cl.scope_key), claims };
    },
    'GET /api/claims/check': (c) => {
      const filesList = [
        ...(c.sp.get('files') ? c.sp.get('files').split(',').map((f) => f.trim()).filter(Boolean) : []),
        ...c.sp.getAll('file').map((f) => String(f || '').trim()).filter(Boolean),
      ];
      const rawAgent = c.sp.get('agent') || '';
      return db.checkFileLeases(filesList, c.boundAgent ? c.requireBoundMatch(rawAgent, 'agent') : rawAgent, c.sp.get('workspace_id') || null);
    },

    'GET /api/findings': (c) => ({
      findings: db.searchFindings({
        ...pickParams(c.sp, ['contest', 'project', 'workspace_id', 'kind', 'status', 'severity', 'query']),
        limit: Number(c.sp.get('limit') || 150),
      }),
      projects: db.listProjects(),
    }),
    'POST /api/findings': async (c) => {
      const findingBody = bindActorOwner(c, await readJsonObject(c.req), { author: c.boundAgent });
      const finding = await executeTool(
        runtime, 'hub_finding_log', findingBody, c.boundAgent || findingBody.owner || config.defaultHuman, null, c.authCtx,
      );
      return c.created({ finding, projects: db.listProjects() });
    },

    'GET /api/transcript': c => exportTranscript(db, c, BASE_SECURITY_HEADERS),

    'GET /api/export': (c) => {
      const format = (c.sp.get('format') || 'md').toLowerCase();
      const requestedChannel = c.sp.get('channel');
      const channel = requestedChannel === '*' ? 'all' : requestedChannel || null;
      const workspaceId = c.sp.get('workspace_id') || null;
      const limit = Number(c.sp.get('limit') ?? 200);
      const exportExcluded = c.boundAgent ? db.getAgentExcludedChannels(c.boundAgent) : new Set();
      if (c.boundAgent) {
        db.assertAgentAllowed(c.boundAgent, channel && channel !== 'all' ? channel : null);
        if (exportExcluded.size && (!channel || channel === 'all') && format !== 'json' && format !== 'audit-jsonl') {
          throw new HttpError(403, `Scoped token for @${c.boundAgent} cannot export all channels while excluded from one or more channels`);
        }
      }
      const readVisibleMessages = () =>
        db.readExportMessages({ channel, workspace_id: workspaceId, limit, viewer: c.boundAgent, exclude_channels: exportExcluded });
      if (format === 'audit-jsonl') {
        const jsonl = buildAuditChainJsonl(readVisibleMessages(), {
          hubName: config.hubName, workspaceId: workspaceId || 'all', exportedAt: nowIso(), redact: true,
        });
        return sendText(c.res, 200, jsonl, 'application/x-ndjson; charset=utf-8', {
          'Content-Disposition': 'attachment; filename="agent-hub-audit.jsonl"',
        });
      }
      const assertNoSealedBlind = (label) => {
        if (c.boundAgent && db.getActiveBlindRounds(channel).length > 0) {
          throw new HttpError(403, `Scoped token for @${c.boundAgent} cannot export ${label} while a blind compare round is sealed`);
        }
      };
      if (format === 'replay' || format === 'html') {
        assertNoSealedBlind('HTML replay');
        const html = db.exportReplayHtml({ channel, workspace_id: workspaceId, limit, hubName: config.hubName });
        return sendText(c.res, 200, html, 'text/html; charset=utf-8', {
          'Content-Disposition': `${c.sp.get('download') === '1' ? 'attachment' : 'inline'}; filename="agent-hub-replay.html"`,
          'Content-Security-Policy': extractReplayCsp(html),
        });
      }
      if (format === 'json') {
        return c.ok({
          exported_at: nowIso(), hub_name: config.hubName, workspace_id: workspaceId || 'all', channel: channel || 'all',
          agents: db.listAgents(getActiveWaiters()),
          channels: db.listChannels({ workspace_id: workspaceId }).filter((ch) => !exportExcluded.has(ch.name)),
          claims: db.listClaims({ status: 'all', workspace_id: workspaceId }),
          findings: db.searchFindings({ workspace_id: workspaceId, limit: 300 }),
          messages: readVisibleMessages(),
        }, { 'Content-Disposition': 'attachment; filename="agent-hub-export.json"' });
      }
      assertNoSealedBlind('markdown');
      return sendText(c.res, 200, db.exportMarkdown({ channel, workspace_id: workspaceId, limit }), 'text/markdown; charset=utf-8', {
        'Content-Disposition': 'attachment; filename="agent-hub-export.md"',
      });
    },

    'POST /api/bridge/sync': withNoTeammate('Teammate invite sessions cannot trigger host bus sync', () =>
      executeTool(runtime, 'hub_bus_sync', {}),
    ),
  };

  // ---------------- Parameterized REST Route Table ----------------
  const regexRoutes = [
    ['POST', /^\/api\/computer\/approvals\/([^/]+)$/, withLocalOwner(
      'Deciding Computer Use approvals is limited to the local owner in the web UI',
      'Computer Use approval decisions are only available directly on the computer running Agent Hub',
      async (c, m) => {
        const body = await readJsonObject(c.req);
        return {
          ok: true,
          approval: await computerUse.decideApproval(decodeParam(m[1], 'Malformed approval id'), {
            decision: body.decision, decidedBy: config.defaultHuman || 'human', note: typeof body.note === 'string' ? body.note : '',
          }),
        };
      },
    )],

    ['GET', /^\/api\/backups\/([^/]+)\/download$/, withOwner(ownerWeb('Downloading backups'), (c, m) => {
      const rawName = decodeParam(m[1], 'Malformed backup filename');
      const resolved = db.resolveBackupFile(path.join(config.dataDir, 'backups'), rawName);
      if (!resolved) throw new HttpError(404, `Backup '${rawName}' not found`);
      c.res.writeHead(200, {
        ...BASE_SECURITY_HEADERS, 'Content-Type': 'application/x-sqlite3',
        'Content-Disposition': `attachment; filename="${resolved.name}"`,
        'Content-Length': String(resolved.size_bytes), 'Cache-Control': 'no-store',
      });
      const stream = fs.createReadStream(resolved.fullPath);
      stream.on('error', () => { if (!c.res.writableEnded) c.res.end(); });
      stream.pipe(c.res);
    })],

    ['POST', /^\/api\/secrets\/([^/]+)\/reveal$/, withOwner(ownerWeb('Revealing secret values'), async (_c, m) => {
      const normName = requireSecretName(m[1]);
      if (!db.getSecretMeta(normName)) throw new HttpError(404, `Secret "${normName}" not found`);
      const value = await keychainGet(`secret.${normName}`);
      if (value == null) throw new HttpError(404, `Secret "${normName}" is missing from OS Keychain`);
      db.recordSecretAccess(normName, config.defaultHuman, 'reveal');
      return { ok: true, name: normName, value };
    })],
    ['GET', /^\/api\/secrets\/([^/]+)\/audit$/, withOwner(ownerWeb('Viewing secret access audit logs'), (_c, m) => {
      const normName = requireSecretName(m[1]);
      return { ok: true, name: normName, log: db.listSecretAccessLog(normName) };
    })],
    ['DELETE', /^\/api\/secrets\/([^/]+)$/, withOwner(ownerApi('Deleting shared secrets'), async (_c, m) => {
      const normName = requireSecretName(m[1]);
      const deleted = db.deleteSecretMeta(normName, config.defaultHuman);
      await keychainDelete(`secret.${normName}`);
      if (!deleted) throw new HttpError(404, `Secret "${normName}" not found`);
      broadcastEvent('secrets_updated', { name: normName, deleted: true });
      return { ok: true, deleted: true, name: normName };
    })],

    ['GET', /^\/api\/worktrees\/([^/]+)\/diff$/, withNoTeammate(
      'Teammate invite sessions cannot inspect host git diffs',
      async (c, m) => {
        const diff = await getWorktreeDiff(
          resolveWorktreeRepoRoot(c.sp.get('workspace_id') || ''),
          decodeParam(m[1], 'Malformed worktree id'),
          { base_branch: c.sp.get('base_branch') || '' },
          worktreeOpts(),
        );
        return { ...diff, worktree: markWorktreesInUse([diff.worktree])[0] };
      },
    )],
    ['POST', /^\/api\/worktrees\/([^/]+)\/merge$/, withOwner(ownerApi('Merging git worktrees'), async (c, m) => {
      const body = await readJsonBody(c.req);
      const result = await mergeWorktree(
        resolveWorktreeRepoRoot(body.workspace_id || ''),
        decodeParam(m[1], 'Malformed worktree id'),
        {
          strategy: body.strategy || 'merge', remove_after: body.remove_after === true,
          expected_head: body.expected_head, expected_base: body.expected_base,
        },
        worktreeOpts(),
      );
      if (!result.ok && result.conflict) {
        return c.json(409, {
          ok: false, conflict: true, id: result.id, branch: result.branch, base_branch: result.base_branch, error: result.error,
        });
      }
      broadcastEvent('worktrees_updated', { action: 'merged', id: result.id, workspace_id: body.workspace_id || 'default' });
      return result;
    })],
    ['DELETE', /^\/api\/worktrees\/([^/]+)$/, withOwner(ownerApi('Removing git worktrees'), async (c, m) => {
      const body = await readOptionalJson(c.req);
      const wsId = c.sp.get('workspace_id') || body.workspace_id || '';
      const force = c.sp.get('force') === 'true' || c.sp.get('force') === '1' || body.force === true;
      const result = await removeWorktree(
        resolveWorktreeRepoRoot(wsId), decodeParam(m[1], 'Malformed worktree id'), { force }, worktreeOpts(),
      );
      broadcastEvent('worktrees_updated', { action: 'removed', id: result.id, workspace_id: wsId || 'default' });
      return result;
    })],

    ['GET', /^\/api\/attachments\/([a-zA-Z0-9_-]+)$/, async (c, m) => {
      const record = db.getAttachment(m[1]);
      if (!record) throw new HttpError(404, 'Attachment not found');
      const fullPath = path.resolve(record.storage_path || '');
      if (!fullPath.startsWith(`${path.resolve(config.dataDir, 'attachments')}${path.sep}`)) {
        throw new HttpError(403, 'Forbidden attachment path');
      }
      let data;
      try { data = await fsp.readFile(fullPath); } catch { throw new HttpError(404, 'Attachment file missing'); }
      c.res.writeHead(200, {
        ...BASE_SECURITY_HEADERS, 'Content-Type': record.mime || 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${String(record.filename || 'attachment').replace(/["\\\r\n]/g, '_')}"`,
        'Content-Length': String(data.length), 'Cache-Control': 'private, no-store', 'Content-Security-Policy': SANDBOX_CSP,
      });
      return c.res.end(data);
    }],

    ['PUT', /^\/api\/skills\/([^/]+)$/, withOwner(ownerApi('Updating skills'), async (c, m) => {
      const body = await readJsonBody(c.req);
      return saveSkillForWorkspace(wsDefault(body.workspace_id || body.workspace), body, decodeParam(m[1], 'Malformed skill id'));
    })],
    ['DELETE', /^\/api\/skills\/([^/]+)$/, withOwner(ownerApi('Deleting skills'), async (c, m) => {
      const skillId = decodeParam(m[1], 'Malformed skill id');
      const wsId = wsDefault(c.sp.get('workspace') || c.sp.get('workspace_id'));
      const { primary, fallback } = skillStorage(wsId);
      let deletedDisk = false;
      for (const dir of new Set([primary, fallback])) if ((await deleteWorkspaceSkill(dir, skillId)).deleted) deletedDisk = true;
      if (!db.deleteSkill(skillId, wsId) && !deletedDisk) throw new HttpError(404, `Skill '${skillId}' not found`);
      broadcastEvent('skills_updated', { id: skillId, deleted: true, workspace_id: wsId });
      return { ok: true, id: skillId, deleted: true };
    })],

    ['POST', /^\/api\/automations\/webhook\/([^/]+)$/, async (c, m) => {
      c.forbidScoped(`Scoped token for @${c.boundAgent} cannot trigger automation webhooks`);
      const autoId = decodeParam(m[1], 'Malformed automation id');
      const body = await readOptionalJson(c.req);
      const existing = db.getAutomation(autoId);
      if (!existing) throw new HttpError(404, `Automation '${autoId}' not found`);
      if (existing.trigger_type !== 'webhook') throw new HttpError(400, `Automation '${autoId}' is not a webhook automation`);
      if (!existing.enabled) throw new HttpError(409, `Automation '${autoId}' is disabled`);
      const resRun = await automationEngine.triggerManual(autoId, { trigger: 'webhook', webhook: true, payload: body });
      return { ok: Boolean(resRun?.ok), skipped: Boolean(resRun?.skipped), run: resRun?.run || null };
    }],
    ['POST', /^\/api\/automations\/([^/]+)\/run$/, withOwner(ownerApi('Running automations'), async (c, m) => {
      const autoId = decodeParam(m[1], 'Malformed automation id');
      const resRun = await automationEngine.triggerManual(autoId, await readOptionalJson(c.req));
      if (resRun?.notFound) throw new HttpError(404, resRun.error || `Automation '${autoId}' not found`);
      return {
        ok: Boolean(resRun?.ok), skipped: Boolean(resRun?.skipped),
        run: resRun?.run || null, reason: resRun?.reason || resRun?.error || null,
      };
    })],
    ['PATCH', /^\/api\/automations\/([^/]+)$/, withOwner(ownerApi('Updating automations'), async (c, m) => {
      const autoId = decodeParam(m[1], 'Malformed automation id');
      const body = await readJsonBody(c.req);
      const existing = db.getAutomation(autoId);
      if (!existing) throw new HttpError(404, `Automation '${autoId}' not found`);
      const nextTrig = String(body.trigger_type ?? body.trigger_kind ?? existing.trigger_type).trim().toLowerCase();
      if (
        nextTrig === 'cron' &&
        (body.cron_expr !== undefined || body.cron !== undefined || existing.trigger_type !== 'cron' || body.enabled === true || body.enabled === 1)
      ) {
        const check = validateCron(body.cron_expr ?? body.cron ?? existing.cron_expr);
        if (!check.ok) throw new HttpError(400, check.error);
      }
      const automation = db.updateAutomation(autoId, body);
      await syncAutomations({
        id: automation.id, workspace_id: automation.workspace_id, previous_workspace_id: existing.workspace_id, action: 'updated',
      });
      return { ok: true, automation };
    })],
    ['DELETE', /^\/api\/automations\/([^/]+)$/, withOwner(ownerApi('Deleting automations'), async (_c, m) => {
      const autoId = decodeParam(m[1], 'Malformed automation id');
      const existing = db.getAutomation(autoId);
      if (!db.deleteAutomation(autoId)) throw new HttpError(404, `Automation '${autoId}' not found`);
      await syncAutomations({ id: autoId, workspace_id: existing.workspace_id, action: 'deleted' });
      return { ok: true, deleted: true, id: autoId };
    })],

    ['GET', /^\/api\/workspaces\/([^/]+)\/files$/, withNoTeammate(
      'Teammate invite sessions cannot list host workspace files',
      async (c, m) => {
        const wsId = decodeParam(m[1], 'Malformed workspace id').toLowerCase();
        const channelParam = c.sp.get('channel') || '';
        let cwd;
        if (channelParam) {
          cwd = (await resolveTargetCwd({ channel: channelParam, workspace: wsId })).cwd;
        } else {
          const ws = db.getWorkspace(wsId);
          if (!ws && wsId !== 'default') throw new HttpError(404, `Workspace '${wsId}' not found`);
          cwd = ws?.cwd || config.rootDir || process.cwd();
        }
        const query = c.sp.get('q') ?? c.sp.get('query') ?? '';
        const limit = Math.max(1, Math.min(Number(c.sp.get('limit') || 30) || 30, 200));
        const resFiles = await listWorkspaceFiles(cwd, query, limit, { env: options.runnerEnv || process.env });
        const files = Array.isArray(resFiles?.files) ? resFiles.files : [];
        return {
          ok: Boolean(resFiles?.ok !== false), workspace_id: wsId, cwd, query,
          total: Number(resFiles?.total ?? files.length), cached: Boolean(resFiles?.cached), count: files.length, files,
        };
      },
    )],
    ['PATCH', /^\/api\/workspaces\/([^/]+)$/, withOwner(ownerWeb('Updating a session'), async (c, m) => {
      const wsId = decodeParam(m[1], 'Malformed workspace id').toLowerCase();
      const body = await readJsonBody(c.req);
      const updated = db.updateWorkspace(wsId, { name: body.name, cwd: body.cwd, description: body.description, archived: body.archived });
      if (!updated) throw new HttpError(404, `Session '${wsId}' not found`);
      if (body.cwd !== undefined) await syncAutomations({ workspace_id: wsId, action: 'workspace_updated' });
      return { workspace: updated, workspaces: broadcastWorkspaces() };
    })],
    ['DELETE', /^\/api\/workspaces\/([^/]+)$/, withOwner(ownerWeb('Deleting a session'), async (_c, m) => {
      const wsId = decodeParam(m[1], 'Malformed workspace id').toLowerCase();
      const existingChannels = db.listChannels({ includeArchived: true, workspace_id: wsId });
      let result;
      try {
        result = db.deleteWorkspace(wsId, { exportDir: path.join(config.dataDir, 'exports') });
      } catch (err) {
        // Earlier channel deletions may already have committed before an export failed.
        await automationEngine.reload().catch(() => {});
        throw err;
      }
      if (!result) throw new HttpError(404, `Session '${wsId}' not found`);
      await syncAutomations({ workspace_id: wsId, action: 'workspace_deleted' });
      if (runner) for (const ch of existingChannels) runner.onChannelDeleted(ch.name);
      return { ...result, workspaces: broadcastWorkspaces(), channels: broadcastChannels() };
    })],

    ['DELETE', /^\/api\/tokens\/(\d+)$/, withOwner(ownerWeb('Revoking scoped agent tokens'), (_c, m) => {
      const record = db.revokeParticipantToken(Number(m[1]));
      if (!record) throw new HttpError(404, 'Scoped token not found');
      broadcastEvent('tokens_updated', { id: record.id, revoked: true }, null, true);
      return { ok: true, record };
    })],

    ['DELETE', /^\/api\/invites\/([^/]+)$/, withOwner(ownerWeb('Revoking teammate invite links'), (_c, m) => {
      const invite = db.revokeHumanInvite(decodeParam(m[1], 'Invalid invite id'));
      if (!invite) throw new HttpError(404, 'Teammate invite not found');
      broadcastEvent('invites_updated', { id: invite.id, revoked: true }, null, true);
      return { ok: true, invite };
    })],

    ['POST', /^\/api\/relays\/([^/]+)\/approve$/, withOwner(ownerApi('Approving pending relays'), async (c, m) => {
      const relayId = decodeParam(m[1], 'Malformed relay id');
      if (!runner) throw new HttpError(404, 'Managed agents are disabled (AGENT_HUB_RUNNERS=0)');
      return runner.approveRelay(relayId, { edited_body: (await readOptionalJson(c.req)).edited_body });
    })],
    ['POST', /^\/api\/relays\/([^/]+)\/drop$/, withOwner(ownerApi('Dropping pending relays'), (_c, m) => {
      const relayId = decodeParam(m[1], 'Malformed relay id');
      if (runner) return runner.dropRelay(relayId);
      const existing = db.getPendingRelay(relayId);
      if (!existing) throw new HttpError(404, `Pending relay '${relayId}' not found`);
      if (existing.status !== 'pending') throw new HttpError(409, `Relay '${relayId}' is already '${existing.status}'`);
      const relay = db.resolvePendingRelay(relayId, { status: 'dropped' });
      if (!relay) throw new HttpError(409, `Relay '${relayId}' is no longer pending`);
      broadcastEvent('relay_resolved', { relay, channel: relay.channel }, null, true);
      return { ok: true, relay };
    })],

    ['POST', /^\/api\/agents\/([^/]+)\/wake$/, withOwner(ownerApi('Waking an agent manually'), async (c, m) => {
      const targetId = decodeParam(m[1], 'Invalid agent id');
      if (!targetId) throw new HttpError(400, 'Invalid agent id');
      const body = await readOptionalJson(c.req);
      const result = await autoWake.wakeNow({ agent: targetId, channel: body.channel || 'general', seq: body.seq ?? null, text: body.text || '' });
      return c.json(result.ok ? 200 : 500, result);
    })],
    ['DELETE', /^\/api\/agents\/([^/]+)$/, withOwner('Removing an agent is limited to the room owner in the web UI', async (c, m) => {
      const targetId = requireAgentParam(m[1]);
      if (runner?.agents?.has(targetId)) {
        throw new HttpError(409, `Built-in managed agent @${targetId} must be configured or deleted in the Agents dialog`);
      }
      const body = await readOptionalJson(c.req);
      const result = db.removeAgent(targetId, { channel: c.sp.get('channel') || body?.channel || null, removedBy: config.defaultHuman });
      if (!result) throw new HttpError(404, `Agent @${targetId} not found`);
      abortWaitersForAgent(targetId, { channel: result.channel });
      return { ok: true, ...result, agents: broadcastAgentsAndReachability() };
    })],
    ['POST', /^\/api\/agents\/([^/]+)\/restore$/, withOwner('Restoring an agent is limited to the room owner in the web UI', async (c, m) => {
      const targetId = requireAgentParam(m[1]);
      const body = await readOptionalJson(c.req);
      const agent = db.restoreAgent(targetId, { channel: c.sp.get('channel') || body?.channel || null });
      if (!agent) throw new HttpError(404, `Agent @${targetId} not found`);
      return { ok: true, agent, agents: broadcastAgentsAndReachability() };
    })],

    ['POST', /^\/api\/memory\/(\d+)\/archive$/, withOwner('archiving notes is limited to the owner', async (c, m) => {
      const body = await readJsonBody(c.req);
      const note = db.archiveMemoryNote(Number(m[1]), body.archived !== false);
      if (!note) throw new HttpError(404, 'note not found');
      broadcastEvent('memory_updated', { id: note.id, archived: note.archived });
      return { note };
    })],
    ['DELETE', /^\/api\/memory\/(\d+)$/, withOwner('deleting notes is limited to the owner', (_c, m) => {
      const id = Number(m[1]);
      if (!db.deleteMemoryNote(id)) throw new HttpError(404, 'note not found');
      broadcastEvent('memory_updated', { id, deleted: true });
      return { ok: true };
    })],

    ['POST', /^\/api\/channels\/([^/]+)\/members\/kick-offline$/, withOwner(ownerApi('Managing channel AI roster'), async (c, m) => {
      const ch = requireChannel(m[1], { roster: true });
      await readOptionalJson(c.req);
      const effectiveActive = new Set([...getActiveWaiters(), ...collectPushSubscriberIds()]);
      const offlineManagedIds = new Set(
        (runner && !runner.closed ? runner.listAgents() : [])
          .filter((ag) => ag.config?.id && (ag.config?.enabled === false || ag.state?.budget_paused || ag.state?.auth_paused))
          .map((ag) => ag.config.id),
      );
      const result = db.kickOfflineChannelMembers(ch.name, {
        workspaceId: ch.workspace_id, actor: config.defaultHuman, activeWaiters: effectiveActive, offlineManagedIds,
      });
      for (const kickedId of result.kicked) {
        autoWake?.cancelPendingForAgent?.(kickedId, { channel: ch.name, reason: 'kicked' });
        runner?.stopChannelRunsForAgent?.(kickedId, ch.name);
      }
      return finishRosterMutation(ch, { kicked: result.kicked, kicked_offline: result.kicked, roster: result.roster });
    })],
    ['POST', /^\/api\/channels\/([^/]+)\/members\/only-online$/, withOwner(ownerApi('Changing channel AI roster policy'), async (c, m) => {
      const ch = requireChannel(m[1], { roster: true });
      await readOptionalJson(c.req);
      const extraOnlineIds = collectPushSubscriberIds();
      const disabledManagedIds = new Set();
      const runnersActive = Boolean(runner && !runner.closed && !runner.paused);
      for (const ag of runner && !runner.closed ? runner.listAgents() : []) {
        if (!ag.config?.id) continue;
        (isManagedListening(ag, ch.name, runnersActive) ? extraOnlineIds : disabledManagedIds).add(ag.config.id);
      }
      const result = db.setOnlyOnlineChannelMembers(ch.name, {
        workspaceId: ch.workspace_id, actor: config.defaultHuman, activeWaiters: getActiveWaiters(), extraOnlineIds, disabledManagedIds,
      });
      autoWake?.cancelDisallowedPendingForChannel?.(ch.name, 'channel_restricted');
      return finishRosterMutation(ch, { invited: result.invited, roster: result.roster });
    })],
    ['PUT', /^\/api\/channels\/([^/]+)\/members\/policy$/, withOwner(ownerApi('Changing channel AI roster policy'), async (c, m) => {
      const ch = requireChannel(m[1], { roster: true });
      const body = await readJsonBody(c.req);
      if (!body || typeof body.restricted !== 'boolean') throw new HttpError(400, 'Request body must include boolean "restricted"');
      db.setChannelMembersRestricted(ch.name, body.restricted, ch.workspace_id);
      if (body.restricted) autoWake?.cancelDisallowedPendingForChannel?.(ch.name, 'channel_restricted');
      return broadcastRosterUpdate(ch);
    })],
    ['GET', /^\/api\/channels\/([^/]+)\/members$/, (_c, m) => buildChannelMembersPayload(requireChannel(m[1], { roster: true }))],
    ['POST', /^\/api\/channels\/([^/]+)\/members$/, withOwner(ownerApi('Managing channel AI roster'), async (c, m) => {
      const ch = requireChannel(m[1], { roster: true });
      const body = await readJsonObject(c.req);
      const rawAgentId = body.agent_id ?? body.agent ?? body.id ?? '';
      const action = String(body.action || '').trim().toLowerCase();
      db.setChannelMember(ch.name, rawAgentId, action, { workspaceId: ch.workspace_id, actor: config.defaultHuman });
      const cleanAgentId = db.normalizeRosterAgentId(rawAgentId);
      let wakeCancelled = false;
      let stoppedRun = null;
      if (action === 'kick') {
        wakeCancelled = Boolean(autoWake?.cancelPendingForAgent?.(cleanAgentId, { channel: ch.name, reason: 'kicked' }));
        if (body.stop_active_run !== false && typeof runner?.stopChannelRunsForAgent === 'function') {
          stoppedRun = runner.stopChannelRunsForAgent(cleanAgentId, ch.name);
        }
      }
      return {
        ...broadcastRosterUpdate(ch), action, agent_id: cleanAgentId,
        ...(action === 'kick' ? { wake_cancelled: wakeCancelled, ...(stoppedRun ? { stopped_run: stoppedRun } : {}) } : {}),
      };
    })],

    ['GET', /^\/api\/channels\/([^/]+)\/worktree$/, (_c, m) => {
      const ch = requireChannel(m[1]);
      return { ok: true, channel: ch.name, workspace_id: ch.workspace_id, worktree: db.getChannelWorktree(ch.name, ch.workspace_id) };
    }],
    ['PUT', /^\/api\/channels\/([^/]+)\/worktree$/, withOwner(ownerApi('Binding a channel worktree'), async (c, m) => {
      const ch = requireChannel(m[1]);
      const body = await readOptionalJson(c.req);
      let [wtId, wtPath, branch] = [
        String(body.worktree_id || body.id || '').trim(),
        String(body.worktree_path || body.path || '').trim(),
        String(body.branch || '').trim(),
      ];
      if (body.create === true || (!wtId && !wtPath)) {
        const worktree = await createAndBindChannelWorktree(ch, body, 'hub', 'room');
        return { ok: true, channel: ch.name, workspace_id: ch.workspace_id, worktree };
      }
      if (wtId && !wtPath) {
        const found = ((await listWorktrees(resolveWorktreeRepoRoot(ch.workspace_id), worktreeOpts())).worktrees || []).find((w) => w.id === wtId);
        if (!found) throw new HttpError(404, `Worktree '${wtId}' not found`);
        wtPath = found.path;
        branch ||= found.branch || '';
      } else if (wtPath) {
        if (/[\0\r\n]/.test(wtPath)) throw new HttpError(400, 'Invalid worktree_path');
        wtPath = path.resolve(wtPath);
        if (!(await fsp.stat(wtPath).catch(() => null))?.isDirectory()) throw new HttpError(400, `Worktree directory does not exist: ${wtPath}`);
        wtId ||= path.basename(wtPath);
      }
      const binding = db.setChannelWorktree({ workspace_id: ch.workspace_id, channel: ch.name, worktree_id: wtId, worktree_path: wtPath, branch });
      broadcastEvent('worktrees_updated', { action: 'bound', channel: ch.name, worktree_id: binding.worktree_id, workspace_id: ch.workspace_id });
      return { ok: true, channel: ch.name, workspace_id: ch.workspace_id, worktree: binding };
    })],
    ['DELETE', /^\/api\/channels\/([^/]+)\/worktree$/, withOwner(ownerApi('Unbinding a channel worktree'), (_c, m) => {
      const ch = requireChannel(m[1]);
      const unbound = db.deleteChannelWorktree(ch.name, ch.workspace_id);
      broadcastEvent('worktrees_updated', { action: 'unbound', channel: ch.name, workspace_id: ch.workspace_id });
      return { ok: true, channel: ch.name, workspace_id: ch.workspace_id, unbound };
    })],
    ['POST', /^\/api\/channels\/([^/]+)\/fork$/, withOwner(ownerApi('Forking a channel'), async (c, m) => {
      const sourceCh = requireChannel(m[1]);
      const body = await readOptionalJson(c.req);
      const forked = db.forkChannel(sourceCh.name, { up_to_seq: body.up_to_seq ?? null, name: body.name || '', created_by: config.defaultHuman });
      const worktree = body.worktree === true ? await createAndBindChannelWorktree(forked.channel, body, 'fork', 'fork') : null;
      return c.created({ ok: true, ...forked, worktree, channels: broadcastChannels() });
    })],
    ['POST', /^\/api\/channels\/([^/]+)\/compact$/, withOwner(ownerApi('Compacting channel context'), async (c, m) => {
      const ch = requireChannel(m[1]);
      const body = await readJsonObject(c.req);
      const explicitAgent = body.agent_id || body.agent ? normalizeAgent(body.agent_id || body.agent, config.aliases) : '';
      if (body.expected_revision !== undefined && !explicitAgent) throw new HttpError(400, 'A session revision requires an agent');
      if (explicitAgent && !runner) throw new HttpError(404, 'Managed agents are disabled');
      const requestedSummary = String(body.summary || '').trim();
      const targets = explicitAgent
        ? [{ agent_id: explicitAgent, revision: body.expected_revision }]
        : runner?.channelContext(ch.name).contexts.filter((row) => row.can_compact);
      const compacted = runner ? await runner.compactSessions(ch.name, targets, {
        summary: requestedSummary, maxMessages: body.max_messages,
      }) : [];
      let summaryText = compacted[0]?.summary || requestedSummary;
      let note = null;
      if (!compacted.length) {
        if (!summaryText) {
          const lines = db
            .readMessages({ channel: ch.name, limit: 16 })
            .filter((msg) => !msg.meta?.managed_notice && msg.meta?.blind_sealed !== true)
            .slice(-12)
            .map((msg) => `@${msg.sender}: ${String(msg.body || '').replace(/\s+/g, ' ').slice(0, 180)}`);
          summaryText = lines.length
            ? `Compacted #${ch.name} (${lines.length} recent messages):\n${lines.join('\n')}`
            : `Compacted #${ch.name} (empty conversation).`;
        }
        note = db.saveMemory({
          agent_id: config.defaultHuman, owner_uid: '', scope: 'room', channel: ch.name,
          content: redactSecrets(summaryText).slice(0, 2000), tags: ['compaction'], source: `compact:${ch.name}`,
        });
      }
      broadcastEvent('memory_updated', { channel: ch.name, compacted: true });
      return { ok: true, channel: ch.name, summary: summaryText, compacted, note };
    })],
    ['PATCH', /^\/api\/channels\/([^/]+)\/relay-mode$/, withOwner(ownerApi('Changing channel relay mode'), async (c, m) => {
      const body = await readJsonBody(c.req);
      const updated = db.setChannelRelayMode(decodeParam(m[1], 'Malformed channel name'), body.relay_mode ?? body.mode);
      broadcastEvent('channel_updated', { channel: updated, name: updated.name, relay_mode: updated.relay_mode });
      broadcastChannels();
      return { ok: true, channel: updated, relay_mode: updated.relay_mode };
    })],
    ['POST', /^\/api\/channels\/([^/]+)\/merge-back$/, async (c, m) => {
      const sourceCh = requireChannel(m[1]);
      const body = await readJsonObject(c.req, { optional: true });
      const isTeammate = c.actor === 'teammate';
      const sender = isTeammate
        ? c.boundAgent
        : c.boundAgent
          ? c.requireBoundMatch(body.sender || body.from, 'sender')
          : normalizeAgent(body.sender || body.from || config.defaultHuman, config.aliases);
      const res = mergeBackChannel(sourceCh.name, {
        targetChannel: body.target_channel || body.target || '',
        summary: typeof body.summary === 'string' ? body.summary : '',
        sender,
        archive: body.archive !== false && body.keep_open !== true,
        wake: body.wake === true,
        actor: isTeammate ? 'teammate' : c.boundAgent ? 'agent' : c.actor === 'human' ? 'human' : 'api',
        boundAgent: c.boundAgent || '',
      });
      return { ok: true, ...res, channels: broadcastChannels() };
    }],
    ['PATCH', /^\/api\/channels\/([^/]+)$/, async (c, m) => {
      let current = requireChannel(m[1]);
      const body = await readJsonBody(c.req);
      if (body.archived !== undefined && Boolean(body.archived) !== Boolean(current.archived)) {
        c.requireOwner(ownerApi(`${body.archived ? 'Archiving' : 'Unarchiving'} a channel`));
      }
      if (body.kind !== undefined || body.parent_channel !== undefined) {
        c.requireOwner(ownerApi('Reorganizing a channel'));
      }
      if (body.auto_notify !== undefined) {
        if (typeof body.auto_notify !== 'boolean') throw new HttpError(400, 'auto_notify must be a boolean');
        if (Boolean(body.auto_notify) !== Boolean(current.auto_notify)) {
          c.requireOwner(ownerApi('Changing channel auto-notify policy'));
        }
      }
      if (body.name !== undefined && String(body.name).replace(/^#/, '') !== current.name) {
        c.requireOwner(ownerApi('Renaming a channel'));
        const from = current.name;
        current = db.renameChannel(from, body.name);
        await syncAutomations({ from, channel: current.name, action: 'channel_renamed' });
        runner?.onChannelRenamed(from, current.name);
        broadcastEvent('channel_renamed', { from, to: current.name });
      }
      if (db.isDefaultGeneralChannel(current) && body.archived) throw new HttpError(400, 'Cannot archive the default #general channel');
      return {
        channel: db.updateChannel(current.name, {
          topic: body.topic,
          archived: body.archived,
          kind: body.kind,
          parent_channel: body.parent_channel,
          auto_notify: body.auto_notify,
        }),
        channels: broadcastChannels(),
      };
    }],
    ['DELETE', /^\/api\/channels\/([^/]+)$/, withOwner(ownerApi('Deleting a channel'), async (_c, m) => {
      const chName = decodeParam(m[1], 'Malformed channel name');
      const listeners = [...sseClients.values()].map((client) => client.boundAgent).filter(Boolean);
      const closedTo = new Set(listeners.filter((id) => db.getAgentExcludedChannels(id).has(normalizeChannel(chName))));
      const result = db.deleteChannel(chName, { exportDir: path.join(config.dataDir, 'exports') });
      if (!result) throw new HttpError(404, `Channel '${chName}' not found`);
      await syncAutomations({ channel: chName, action: 'channel_deleted' });
      const stranded = runner ? runner.onChannelDeleted(String(chName).replace(/^#/, '').toLowerCase()) : [];
      const channels = broadcastChannels();
      broadcastEvent('channel_deleted', { name: chName, messages: result.messages }, null, false, closedTo);
      return { ok: true, deleted_messages: result.messages, export_path: result.exportPath, agents_without_channels: stranded, channels };
    })],

    ['GET', /^\/api\/messages\/(\d+)\/screenshot$/, (c, m) => {
      const seq = Number(m[1]);
      const msg = assertMessageVisible(seq, {
        boundAgent: c.boundAgent, viewer: c.boundAgent || c.sp.get('agent') || '',
        notFoundMsg: 'Screenshot unavailable', sealedMsg: 'Screenshot is sealed in an active blind compare round', rejectDeleted: true,
      });
      const wsFilter = c.sp.get('workspace_id');
      if (wsFilter && wsFilter !== 'all') {
        const ch = db.getChannel(msg.channel);
        if (!ch || (ch.workspace_id || 'default') !== wsFilter.trim().toLowerCase()) throw new HttpError(404, 'Screenshot unavailable');
      }
      const index = c.sp.get('index') ?? '0';
      if (!/^\d+$/.test(index) || Number(index) >= MAX_SCREENSHOTS) throw new HttpError(404, 'Screenshot unavailable');
      const screenshot = db.getScreenshot(seq, Number(index));
      if (!screenshot) throw new HttpError(404, 'Screenshot unavailable');
      c.res.writeHead(200, {
        ...BASE_SECURITY_HEADERS, 'Content-Type': screenshot.mime,
        'Cache-Control': 'private, no-store', 'Content-Security-Policy': SANDBOX_CSP,
      });
      c.res.end(screenshot.image);
    }],
    ['GET', /^\/api\/messages\/(\d+)\/visual$/, (c, m) => {
      const msg = assertMessageVisible(Number(m[1]), {
        boundAgent: c.boundAgent, viewer: c.boundAgent || c.sp.get('agent') || '',
        notFoundMsg: 'Visual reply not found', sealedMsg: 'Visual reply is sealed in an active blind compare round', rejectDeleted: true,
      });
      const visualHtml = typeof msg.meta?.visual_html === 'string' ? msg.meta.visual_html : '';
      if (!visualHtml) throw new HttpError(404, 'Message has no visual reply');
      const bodyBuf = Buffer.from(visualHtml, 'utf8');
      c.res.writeHead(200, {
        'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'SAMEORIGIN',
        'Content-Security-Policy': VISUAL_CSP, 'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': String(bodyBuf.length), 'Cache-Control': 'private, no-store',
      });
      c.res.end(bodyBuf);
    }],
    ['POST', /^\/api\/messages\/(\d+)\/decide$/, async (c, m) => {
      c.forbidScoped(`Scoped token for @${c.boundAgent} cannot approve or reject proposals`);
      const seq = Number(m[1]);
      const body = await readJsonBody(c.req);
      const result = decideProposalAndNotify(seq, {
        decision: body.decision, note: body.note || '',
        agent: normalizeAgent(body.agent || config.defaultHuman, config.aliases) || config.defaultHuman,
      });
      if (!result) throw new HttpError(404, `Message #${seq} not found`);
      return result;
    }],
    ['POST', /^\/api\/messages\/(\d+)\/save-skill$/, withOwner(ownerApi('Saving a message as a skill'), async (c, m) => {
      const seq = Number(m[1]);
      const msg = db.getMessage(seq);
      if (!msg) throw new HttpError(404, `Message #${seq} not found`);
      const body = await readOptionalJson(c.req);
      const wsId = wsDefault(body.workspace_id || body.workspace || db.getChannel(msg.channel)?.workspace_id);
      const name = String(body.name || msg.subject || `skill-${seq}`).trim().slice(0, 120);
      const description = String(body.description || `Saved from #${seq} in #${msg.channel}`).trim().slice(0, 300);
      let promptText = String(body.prompt || '').trim();
      if (!promptText && body.include_thread === true) {
        const thread = db.getThread(seq);
        promptText = [thread?.root || msg, ...(thread?.replies || [])]
          .map((x) => `### @${x.sender} (#${x.seq})\n${x.body}`).join('\n\n').slice(0, 32000);
      } else if (!promptText) {
        promptText = String(msg.body || '').trim();
      }
      if (!promptText) throw new HttpError(400, 'Message has no content to save as skill');
      const savedDisk = await skillStorage(wsId).save({
        id: body.id || '', name, description, prompt: promptText,
        agent: body.agent || '', mode: body.mode || '', kind: body.kind === 'command' ? 'command' : 'skill',
      });
      const skill = db.upsertSkill({
        id: savedDisk.skill.id, workspace_id: wsId, name: savedDisk.skill.name || name,
        description: savedDisk.skill.description || description, prompt: promptText,
        agent: body.agent || '', mode: body.mode || '', source: savedDisk.skill.source,
      });
      broadcastEvent('skills_updated', { id: skill.id, workspace_id: wsId, from_seq: seq });
      return c.created({ ok: true, skill, file_path: savedDisk.filePath, from_seq: seq });
    })],

    ['POST', /^\/api\/blind\/([^/]+)\/reveal$/, withOwner(ownerApi('Revealing a blind compare round'), async (c, m) => {
      const roundId = decodeParam(m[1], 'Malformed blind round id');
      await readOptionalJson(c.req);
      const resReveal = db.revealBlindRound(roundId, { revealedBy: config.defaultHuman || 'human' });
      if (!resReveal) throw new HttpError(404, `Blind round '${roundId}' not found`);
      broadcastEvent('blind_round_revealed', blindEventPayload(resReveal));
      broadcastEvent('message_updated', resReveal.prompt);
      for (const rep of resReveal.replies) broadcastEvent('message_updated', rep);
      return { ok: true, round: resReveal.round, prompt: resReveal.prompt, replies: resReveal.replies };
    })],
    ['GET', /^\/api\/blind\/([^/]+)$/, (c, m) => {
      const roundId = decodeParam(m[1], 'Malformed blind round id');
      const data = db.getBlindRoundById(roundId);
      if (!data) throw new HttpError(404, `Blind round '${roundId}' not found`);
      if (c.boundAgent) db.assertAgentAllowed(c.boundAgent, data.prompt.channel);
      return {
        ok: true, round: data.round, prompt: data.prompt,
        replies: db.filterMessagesForViewer(data.replies, c.boundAgent || c.sp.get('agent') || ''),
      };
    }],

    ['GET', /^\/api\/messages\/(\d+)\/thread$/, (c, m) => {
      const seq = Number(m[1]);
      const threadViewer = c.boundAgent || c.sp.get('agent') || '';
      assertMessageVisible(seq, { boundAgent: c.boundAgent, viewer: threadViewer });
      const thread = db.getThread(seq, { viewer: threadViewer || null });
      if (!thread) throw new HttpError(404, `Message #${seq} not found`);
      if (c.boundAgent) {
        db.assertAgentAllowed(c.boundAgent, thread.root?.channel || null);
        const excluded = db.getAgentExcludedChannels(c.boundAgent);
        if (excluded.size) thread.replies = thread.replies.filter((msg) => !excluded.has(msg.channel));
      }
      if (threadViewer) {
        if (db.isMessageHiddenForViewer(thread.root, threadViewer)) {
          throw new HttpError(403, `Message #${seq} is sealed in an active blind compare round`);
        }
        thread.replies = db.filterMessagesForViewer(thread.replies, threadViewer);
      }
      if (c.actor === 'human' && !threadViewer && thread.root.meta?.compare) {
        const revision = comparisonRevision(thread);
        if (revision) thread.comparison_revision = revision;
      }
      return thread;
    }],
    ['POST', /^\/api\/messages\/(\d+)\/pin$/, async (c, m) => {
      const seq = Number(m[1]);
      const body = await readJsonBody(c.req);
      const pinViewer = c.boundAgent || c.sp.get('agent') || body.agent || '';
      if (c.boundAgent || (pinViewer && !db.isOwnerOrSystemViewer(pinViewer))) {
        assertMessageVisible(seq, { boundAgent: c.boundAgent, viewer: pinViewer });
      }
      const msg = db.pinMessage(seq, body.pinned !== false);
      if (!msg) throw new HttpError(404, `Message #${seq} not found`);
      broadcastEvent('message_updated', msg);
      broadcastChannels();
      return { message: msg };
    }],
    ['POST', /^\/api\/messages\/(\d+)\/(?:reactions|react)$/, async (c, m) => {
      const seq = Number(m[1]);
      const body = await readJsonBody(c.req);
      const reactor = c.actor === 'teammate'
        ? c.boundAgent
        : c.boundAgent ? c.requireBoundMatch(body.agent || body.sender, 'agent') : body.agent || body.sender || config.defaultHuman;
      const reactViewer = c.boundAgent || (!db.isOwnerOrSystemViewer(reactor) ? reactor : '');
      if (c.boundAgent || reactViewer) assertMessageVisible(seq, { boundAgent: c.boundAgent, viewer: reactViewer });
      const resReact = db.toggleReaction(seq, reactor, body.reaction, { addOnly: body.add_only === true });
      if (!resReact) throw new HttpError(404, `Message #${seq} not found`);
      broadcastEvent('message_updated', resReact.message);
      if (String(body.reaction || '').trim().toLowerCase() === 'ack') broadcastAttention();
      return resReact;
    }],
    ['GET', /^\/api\/messages\/(\d+)$/, (c, m) => ({
      message: assertMessageVisible(Number(m[1]), { boundAgent: c.boundAgent, viewer: c.boundAgent || c.sp.get('agent') || '' }),
    })],
    ['PATCH', /^\/api\/messages\/(\d+)$/, async (c, m) => {
      const seq = Number(m[1]);
      assertMessageOwner(seq, c.boundAgent, 'edit');
      const body = await readJsonBody(c.req);
      const msg = db.editMessage(seq, { body: body.body, subject: body.subject });
      if (!msg) throw new HttpError(404, `Message #${seq} not found`);
      broadcastEvent('message_updated', msg);
      return { message: msg };
    }],
    ['DELETE', /^\/api\/messages\/(\d+)$/, (c, m) => {
      const seq = Number(m[1]);
      assertMessageOwner(seq, c.boundAgent, 'delete');
      const msg = db.deleteMessage(seq);
      if (!msg) throw new HttpError(404, `Message #${seq} not found`);
      broadcastEvent('message_deleted', msg);
      broadcastChannels();
      return { ok: true, message: msg };
    }],

    ['GET', /^\/api\/claims\/([^/]+)\/verify$/, (_c, m) => {
      const idOrKey = decodeParam(m[1], 'Invalid claim identifier');
      const result = db.verifyClaim(idOrKey);
      if (!result) throw new HttpError(404, `Claim '${idOrKey}' not found`);
      return result;
    }],
    ['POST', /^\/api\/claims\/([^/]+)\/renew$/, async (c, m) => {
      const idOrKey = decodeParam(m[1], 'Invalid claim identifier');
      const body = await readJsonObject(c.req);
      const cleanWs = cleanWorkspaceId(body.workspace_id ?? c.sp.get('workspace_id'));
      const existing = db.getClaim(idOrKey, cleanWs);
      if (!existing || (cleanWs && existing.workspace_id && existing.workspace_id !== cleanWs)) {
        throw new HttpError(404, `Active claim '${idOrKey}' not found`);
      }
      if (c.boundAgent && existing.owner !== c.boundAgent) {
        throw new HttpError(403, `Scoped token for @${c.boundAgent} cannot renew claim owned by @${existing.owner}`);
      }
      if (existing.status !== 'active') throw new HttpError(404, `Active claim '${idOrKey}' not found`);
      const renewed = db.renewClaim(existing.id, {
        ttl_minutes: body.ttl_minutes !== undefined ? body.ttl_minutes : DEFAULT_FILE_LEASE_TTL_MINUTES,
        workspace_id: existing.workspace_id,
      });
      if (!renewed) throw new HttpError(404, `Active claim '${idOrKey}' not found`);
      broadcastEvent('claims_updated', { claim: renewed });
      return { ok: true, claim: renewed };
    }],
    ['POST', /^\/api\/claims\/([^/]+)\/worktree$/, withOwner(ownerApi('Creating a worktree for a scope claim'), async (c, m) => {
      const idOrKey = decodeParam(m[1], 'Invalid claim identifier');
      const body = await readJsonObject(c.req);
      const cleanWs = cleanWorkspaceId(body.workspace_id ?? body.workspace ?? c.sp.get('workspace_id'));
      const claim = db.getClaim(idOrKey, cleanWs);
      if (!claim) throw new HttpError(404, `Claim '${idOrKey}' not found`);
      const wsId = cleanWs || claim.workspace_id || 'default';
      const sanitizedAgent = (normalizeAgent(body.agent || claim.owner || 'claude', config.aliases) || 'claude')
        .toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/\.{2,}/g, '-').replace(/^-+|-+$/g, '').replace(/\.lock$/i, '').slice(0, 40);
      const targetAgent = /^[a-z0-9][a-z0-9._-]{0,48}$/i.test(sanitizedAgent) ? sanitizedAgent : 'claude';
      const targetSuffix = String(claim.target || claim.scope_key || '')
        .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '');
      const slug = (targetSuffix ? `scope-${claim.id}-${targetSuffix}` : `scope-${claim.id}`)
        .replace(/\.lock$/i, '').slice(0, 48).replace(/[-._]+$/, '') || `scope-${claim.id}`;
      const wt = await createWorktree(
        resolveWorktreeRepoRoot(wsId), { agent: targetAgent, slug, base_branch: body.base_branch || '', bootstrap: true }, worktreeOpts(),
      );
      const updatedClaim = db.updateClaimWorktree(claim.id, `hub:${wt.worktree.id}`, claim.workspace_id);
      const scopeFiles = Array.isArray(claim.paths) && claim.paths.length ? claim.paths : claim.file_path ? [claim.file_path] : [];
      const kickoffLines = [
        `@${targetAgent} Start work on scope \`${claim.scope_key}\`: **${claim.target}**`,
        claim.summary ? `Summary: ${claim.summary}` : '',
        scopeFiles.length ? `Files: ${scopeFiles.map((f) => `\`${f}\``).join(', ')}` : '',
        `Worktree: \`${wt.worktree.id}\` · Branch: \`${wt.worktree.branch}\``,
        `Path: \`${wt.worktree.path}\``,
        `Dev server port: \`${wt.worktree.port}\``,
      ].filter(Boolean);
      const posted = postAndBroadcast({
        channel: normalizeChannel(body.channel || 'general'), sender: config.defaultHuman || 'human', to: [targetAgent],
        kind: 'handoff', subject: `Worktree kickoff: ${claim.target}`.slice(0, 140), body: kickoffLines.join('\n'), files: scopeFiles,
        meta: {
          actor: c.actor === 'human' ? 'human' : 'api', claim_id: claim.id, scope_key: claim.scope_key,
          worktree_id: wt.worktree.id, worktree_branch: wt.worktree.branch,
        },
        wake: true, client: 'web',
      });
      broadcastEvent('claims_updated', { claim: updatedClaim });
      broadcastEvent('worktrees_updated', { action: 'created', id: wt.worktree.id, workspace_id: wsId, claim_id: claim.id });
      return { ok: true, claim: updatedClaim, worktree: wt.worktree, bootstrapped: wt.bootstrapped, message: posted?.message || null };
    })],
    ['PATCH', /^\/api\/claims\/([^/]+)$/, async (c, m) => {
      const idOrKey = decodeParam(m[1], 'Invalid claim identifier');
      const body = await readJsonBody(c.req);
      const cleanWs = cleanWorkspaceId(body.workspace_id ?? c.sp.get('workspace_id'));
      const targetId = resolveOwnedClaim(idOrKey, cleanWs, c.boundAgent, 'modify');
      if (c.boundAgent && body.owner !== undefined) c.requireBoundMatch(body.owner, 'owner');
      const updated = db.updateClaim(targetId, cleanWs ? { ...body, workspace_id: cleanWs } : body);
      if (!updated) throw new HttpError(404, `Claim '${idOrKey}' not found`);
      broadcastEvent('claims_updated', { claim: updated });
      if (body.status !== undefined) broadcastAttention();
      if (updated.status === 'blocked') {
        dispatchWebhookNotification('blocked', {
          title: `Scope blocked: ${updated.scope_key}`, body: updated.notes || updated.target || updated.scope_key,
          scope_key: updated.scope_key, owner: updated.owner,
        });
      }
      return { claim: updated };
    }],
    ['DELETE', /^\/api\/claims\/([^/]+)$/, (c, m) => {
      const idOrKey = decodeParam(m[1], 'Invalid claim identifier');
      const cleanWs = cleanWorkspaceId(c.sp.get('workspace_id'));
      const targetId = resolveOwnedClaim(idOrKey, cleanWs, c.boundAgent, 'delete');
      if (!db.deleteClaim(targetId, cleanWs)) throw new HttpError(404, `Claim '${idOrKey}' not found`);
      broadcastEvent('claims_updated', { deleted: idOrKey });
      return { ok: true };
    }],

    ['PATCH', /^\/api\/findings\/(\d+)$/, async (c, m) => {
      const id = Number(m[1]);
      const body = await readJsonBody(c.req);
      assertFindingOwner(id, c.boundAgent, 'modify');
      if (c.boundAgent && body.owner !== undefined) c.requireBoundMatch(body.owner, 'owner');
      const updated = db.updateFinding(id, body);
      if (!updated) throw new HttpError(404, `Ledger entry #${id} not found`);
      broadcastEvent('findings_updated', { finding: updated });
      return { finding: updated, projects: db.listProjects() };
    }],
    ['DELETE', /^\/api\/findings\/(\d+)$/, (c, m) => {
      const id = Number(m[1]);
      assertFindingOwner(id, c.boundAgent, 'delete');
      if (!db.deleteFinding(id)) throw new HttpError(404, `Ledger entry #${id} not found`);
      broadcastEvent('findings_updated', { deleted: id });
      return { ok: true, projects: db.listProjects() };
    }],
  ];

  const prefixDispatchers = [
    ['/api/git/', handleGitRoutes],
    ['/api/terminal/', handleTerminalRoutes],
    ['/api/browser/', handleBrowserRoutes],
  ];

  const server = http.createServer(async (req, res) => {
    try {
      if (!isValidHost(req)) return sendJson(res, 403, { error: 'Forbidden host header' });
      if (!isValidOrigin(req)) return sendJson(res, 403, { error: 'Cross-origin request rejected' });

      const urlObj = new URL(req.url || '/', `http://${req.headers.host || `${host}:${serverPort}`}`);
      const pathname = urlObj.pathname;
      if (await handlePublicRoute(req, res, urlObj, pathname)) return;

      const auth = authenticateRequest(req);
      if (!auth) return sendJson(res, 401, { error: 'Unauthorized — supply Bearer token or login cookie' });

      const { actor, boundAgent } = auth;
      const authCtx = boundAgent ? { boundAgent, actor } : { actor };
      const send = actor !== 'teammate' ? sendJson
        : (r, status, data, headers) => sendJson(r, status, viewForTeammate(data, db.getAgentExcludedChannels(boundAgent)), headers);
      const requireOwner = (what) => {
        if (actor === 'teammate' || boundAgent || (actor !== 'human' && !config.runners?.apiAdmin)) throw new HttpError(403, what);
      };
      const requireLocalOwner = (reqObj, what, remoteWhat = 'Automatic app setup is only available directly on the computer running Agent Hub') => {
        requireOwner(what);
        if (boundAgent || actor !== 'human') throw new HttpError(403, what);
        if (!isDirectLoopbackRequest(reqObj)) throw new HttpError(403, remoteWhat);
      };
      const requireBoundMatch = (claimed, fieldName = 'agent') => {
        if (!boundAgent) return '';
        const norm = normalizeAgent(claimed || '', config.aliases);
        if (norm && norm !== boundAgent) {
          throw new HttpError(403, `Scoped token for @${boundAgent} cannot act as @${norm} (${fieldName})`);
        }
        return boundAgent;
      };

      const ctx = {
        req, res, url: urlObj, sp: urlObj.searchParams, pathname, method: req.method,
        auth, actor, boundAgent, authCtx, requireOwner, requireLocalOwner, requireBoundMatch,
        forbidTeammate: (msg) => { if (actor === 'teammate') throw new HttpError(403, msg); },
        forbidScoped: (msg) => { if (boundAgent) throw new HttpError(403, msg); },
        ok: (data, headers) => send(res, 200, data, headers),
        created: (data, headers) => send(res, 201, data, headers),
        json: (status, data, headers) => send(res, status, data, headers),
      };

      const finish = (out) => { if (!res.writableEnded && out !== undefined) send(res, 200, out); };

      if (pathname === '/mcp') return finish(await handleMcp(ctx));

      const exactHandler = exactRoutes[`${req.method} ${pathname}`];
      if (actor === 'teammate') {
        const inPath = exactHandler ? null : /^\/api\/channels\/([^/]+)/.exec(pathname);
        const run = /^\/api\/runner\/runs\/([^/]+)/.exec(pathname);
        const room = inPath ? decodeParam(inPath[1], 'Malformed channel name') : run ? roomOfRun(run[1]) : urlObj.searchParams.get('channel');
        if (room && room !== 'all') db.assertAgentAllowed(boundAgent, room);
      }
      if (exactHandler) return finish(await exactHandler(ctx));

      for (const [prefix, fn] of prefixDispatchers) {
        if (pathname.startsWith(prefix)) {
          const out = await fn(ctx);
          if (out !== UNHANDLED) return finish(out);
          break;
        }
      }

      if (pathname.startsWith('/api/runner/')) {
        if (!runner) return sendJson(res, 404, { error: 'Managed agents are disabled (AGENT_HUB_RUNNERS=0)' });
        if (await runner.handleHttp(req, res, urlObj, { readJsonBody, sendJson: send, defaultHuman: config.defaultHuman, actor, boundAgent })) return;
      }

      for (const [method, re, fn] of regexRoutes) {
        if (method !== req.method) continue;
        const m = re.exec(pathname);
        if (m) return finish(await fn(ctx, m));
      }

      return sendJson(res, 404, { error: `Not found: ${req.method} ${pathname}` });
    } catch (err) {
      if (err instanceof HttpError || Number.isInteger(err?.status)) {
        return sendJson(res, err.status, { error: typeof err?.message === 'string' && err.message ? err.message : 'Request failed' });
      }
      const rawMsg = typeof err?.message === 'string' ? err.message : '';
      if (/required|empty|invalid|cannot/i.test(rawMsg)) return sendJson(res, 400, { error: rawMsg });
      console.error(`[agent-hub] ${nowIso()} request failed with status 500 (${classifyInternalErrorCode(err)})`);
      return sendJson(res, 500, { error: 'Internal server error' });
    }
  });

  hubApiRef = {
    server, db, config, bridge, token, runtime, terminalManager,
    browserCdp, computerUse, automationEngine, telegramBridge, autoWake,
    listen() {
      return new Promise((resolve, reject) => {
        const onListenError = (err) => reject(err);
        server.once('error', onListenError);
        server.listen(port, host, () => {
          server.off('error', onListenError);
          server.on('error', (err) => {
            if (!hubClosed) console.error(`[agent-hub] ${nowIso()} server error:`, err?.message || err);
          });
          serverPort = server.address().port;
          if (typeof options.onLocalStop === 'function') {
            roomStop = createRoomStop({
              token, instance, port: serverPort, pid: process.pid,
              readPid: () => fs.readFileSync(config.pidPath, 'utf8'),
            });
          }
          if (options.writePidFile !== false && config.pidPath) {
            try {
              ensureDataDir(path.dirname(config.pidPath));
              fs.writeFileSync(config.pidPath, `${process.pid}\n`, 'utf8');
            } catch { /* non-fatal if pidPath is unwritable */ }
          }
          bridge.start();
          if (options.automationsAutoStart !== false) {
            automationEngine.start();
            void automationEngine?.reload().catch(() => {});
          }
          if (options.ramGuardAutoStart ?? options.automationsAutoStart !== false) {
            ramGuard.start();
          }
          telegramBridge?.start();
          resolve({ host, port: serverPort, url: `http://${host}:${serverPort}` });
        });
      });
    },
    async close({ removePidFile = false } = {}) {
      hubClosed = true;
      clearInterval(sessionPruneTimer);
      ramGuard.stop();
      keepAwake?.close();
      remoteTunnel.close();
      pairingCodes.clear();
      autoWake?.close();
      bridge.stop();
      telegramBridge?.stop();
      await automationEngine?.shutdown().catch(() => {});
      await terminalManager?.shutdown().catch(() => {});
      await browserCdp?.close().catch(() => {});
      computerUse?.close();
      await runner?.close();
      const drainWaiters = (list, payload) => {
        for (const w of list) {
          clearTimeout(w.timer);
          if (w.onAbort && w.signal) w.signal.removeEventListener('abort', w.onAbort);
          w.resolve(payload);
        }
      };
      drainWaiters([...waiters], { woke: false, closed: true, messages: [] });
      waiters.clear();
      for (const set of [...proposalWaiters.values()]) {
        drainWaiters([...set], { decided: false, closed: true, decision: 'pending', note: '', decided_by: null, message: null });
      }
      proposalWaiters.clear();
      for (const streamRes of [...sseClients.keys(), ...mcpStreams.keys()]) {
        try { streamRes.end(); } catch { /* ignore */ }
      }
      sseClients.clear();
      mcpStreams.clear();
      mcpSubscriptions.clear();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
      try {
        db.close();
        // Keep recovery information through shutdown and exclude a replacement until cleanup finishes.
        if (removePidFile) {
          await removeOwnedPidFile(process.pid,
            () => fs.readFileSync(config.pidPath, 'utf8'), () => fs.unlinkSync(config.pidPath));
        }
      } finally { roomLock.close(); }
    },
  };
  return hubApiRef;
}

const INTERNAL_ERROR_CODES = new Set([
  'EACCES', 'EADDRINUSE', 'ECONNREFUSED', 'ECONNRESET', 'EEXIST', 'EMFILE', 'ENOENT',
  'ENOSPC', 'EPERM', 'EPIPE', 'ETIMEDOUT', 'ERR_SQLITE_ERROR', 'SQLITE_BUSY',
  'SQLITE_CORRUPT', 'SQLITE_FULL', 'SQLITE_IOERR', 'SQLITE_LOCKED', 'SQLITE_READONLY',
]);

function classifyInternalErrorCode(err) {
  return INTERNAL_ERROR_CODES.has(err?.code) ? err.code : 'INTERNAL_ERROR';
}

export function stripWindowsVerbatimPrefix(filePath) {
  if (typeof filePath !== 'string' || !filePath) return '';
  if (!filePath.startsWith('\\\\?\\')) return filePath;
  const rest = filePath.slice(4);
  if (/^UNC\\/i.test(rest)) return rest.length > 4 ? `\\\\${rest.slice(4)}` : filePath;
  return rest || filePath;
}

// Run directly when invoked as main script (tolerant of Windows drive case, 8.3 paths, \\?\ verbatim paths, and symlinks)
export function isMainModule(entryArg = process.argv[1], selfUrl = import.meta.url, platform = process.platform) {
  if (!entryArg) return false;
  const resolveReal = (p) => {
    const resolved = path.resolve(stripWindowsVerbatimPrefix(p));
    try { return stripWindowsVerbatimPrefix(fs.realpathSync(resolved)); } catch { return resolved; }
  };
  const selfPath = resolveReal(fileURLToPath(selfUrl));
  const entryPath = resolveReal(entryArg);
  return platform === 'win32' ? selfPath.toLowerCase() === entryPath.toLowerCase() : selfPath === entryPath;
}

if (isMainModule()) {
  const ignoreBrokenPipe = (err) => { if (err?.code !== 'EPIPE') throw err; };
  process.stdout?.on('error', ignoreBrokenPipe);
  process.stderr?.on('error', ignoreBrokenPipe);

  const config = loadConfig();
  ensureDataDir(config.dataDir);
  let hub;
  try {
    hub = createHubServer({ waitForRoom: true, onLocalStop: shutdown });
  } catch (err) {
    if (err.code !== 'ROOM_IN_USE') throw err;
    console.error(`[agent-hub] ${err.message} Open the running room or choose a different data directory.`);
    process.exit(1);
  }
  hub.listen().then(({ url }) => {
    console.log(
      `[agent-hub] ${nowIso()} listening on ${url} (pid=${process.pid}, preset=${hub.config.preset}, bridge=${hub.bridge.enabled ? 'on' : 'off'})`,
    );
    console.log('[agent-hub] Open the desktop shortcut to sign in, or choose secret.token on the sign-in screen.');
  }).catch(async (err) => {
    await hub.close().catch(() => {});
    if (err.code === 'EADDRINUSE') {
      console.error(`[agent-hub] ${nowIso()} port ${config.port} on ${config.host} is already in use (${config.baseUrl}).`);
    } else {
      console.error(`[agent-hub] ${nowIso()} failed to start:`, err);
    }
    process.exit(1);
  });

  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    await hub.close({ removePidFile: true });
    process.exit(0);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
