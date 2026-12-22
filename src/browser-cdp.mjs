// Zero-dependency native Chrome DevTools Protocol (CDP) browser engine (Node >= 22.13 built-ins only).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { nowIso } from './config.mjs';
import { statusError } from './db.mjs';
import { killTree } from './runners/env.mjs';
import { redactSecrets } from './runners/schema.mjs';

const ALLOWED_BROWSER_BASENAME_RE = /^(chrome|msedge|chromium|chromium-browser|brave|brave-browser|google-chrome)(\.exe)?$/i;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const BLOCKED_HOSTS = new Set([
  '0.0.0.0', '::', '0:0:0:0:0:0:0:0', '::ffff:0:0', '::ffff:0.0.0.0', '0:0:0:0:0:ffff:0:0',
  'metadata.google.internal', 'metadata.goog',
]);
const BLOCKED_HOST_PATTERNS = [/^(?:::ffff:)?169\.254\./i, /^(?:::ffff:|0:0:0:0:0:ffff:)a9fe:/i, /^fe[89ab][0-9a-f]:/i];
const DEFAULT_VIEWPORT = Object.freeze({ width: 1280, height: 800 });
const MAX_CONSOLE_ENTRIES = 200;
const MAX_NETWORK_ERRORS = 100;
const MAX_REQUEST_URLS = 500;
const MAX_URL_LENGTH = 2048;

const PLATFORM_BROWSERS = {
  win32: [
    ['Google/Chrome/Application/chrome.exe', 'Chrome'],
    ['Microsoft/Edge/Application/msedge.exe', 'Edge'],
    ['BraveSoftware/Brave-Browser/Application/brave.exe', 'Brave'],
    ['Chromium/Application/chrome.exe', 'Chromium'],
  ],
  darwin: [
    ['Google Chrome.app/Contents/MacOS/Google Chrome', 'Chrome'],
    ['Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'Edge'],
    ['Brave Browser.app/Contents/MacOS/Brave Browser', 'Brave'],
    ['Chromium.app/Contents/MacOS/Chromium', 'Chromium'],
  ],
  linux: [
    ['/usr/bin/google-chrome', 'Chrome'], ['/usr/bin/google-chrome-stable', 'Chrome'],
    ['/usr/bin/chromium', 'Chromium'], ['/usr/bin/chromium-browser', 'Chromium'],
    ['/usr/bin/microsoft-edge', 'Edge'], ['/usr/bin/microsoft-edge-stable', 'Edge'],
    ['/usr/bin/brave-browser', 'Brave'], ['/snap/bin/chromium', 'Chromium'],
    ['/usr/local/bin/google-chrome', 'Chrome'], ['/usr/local/bin/chromium', 'Chromium'],
  ],
};

const CHROME_LAUNCH_FLAGS = [
  '--headless=new', '--remote-debugging-address=127.0.0.1', '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--disable-sync', '--metrics-recording-only',
  '--disable-default-apps', '--disable-extensions', '--mute-audio',
];

const isRegularFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const rmDirSafe = (dir) => { if (dir) { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }); } catch { /* ignore */ } } };
const clampInt = (val, min, max, fallback) => (Number.isFinite(Number(val)) ? Math.max(min, Math.min(max, Math.round(Number(val)))) : fallback);
const delay = (ms) => new Promise((r) => { setTimeout(r, ms).unref?.(); });
const stripIpv6Brackets = (host) => (host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host);
const isLoopbackHost = (host) => host === 'localhost' || host === '127.0.0.1' || host === '::1';
const isBlockedBrowserHost = (host) => !host || BLOCKED_HOSTS.has(host) || BLOCKED_HOST_PATTERNS.some((re) => re.test(host));

function browserNameFromBasename(base) {
  const lower = String(base || '').toLowerCase();
  if (lower.includes('edge')) return 'Edge';
  if (lower.includes('brave')) return 'Brave';
  return lower.includes('chromium') ? 'Chromium' : 'Chrome';
}

function pushRing(arr, item, max) {
  arr.push(item);
  if (arr.length > max) arr.splice(0, arr.length - max);
}

export function findBrowserBinary(env = process.env, platform = process.platform) {
  const customRaw = typeof env?.AGENT_HUB_BROWSER_PATH === 'string' ? env.AGENT_HUB_BROWSER_PATH.trim() : '';
  if (customRaw && !CONTROL_CHARS_RE.test(customRaw) && customRaw.length <= 1024) {
    const resolved = path.resolve(customRaw);
    if (ALLOWED_BROWSER_BASENAME_RE.test(path.basename(resolved)) && isRegularFile(resolved)) {
      let real = '';
      try { real = fs.realpathSync(resolved); } catch { real = ''; }
      if (real && isRegularFile(real) && ALLOWED_BROWSER_BASENAME_RE.test(path.basename(real))) {
        return { path: real, name: browserNameFromBasename(path.basename(real)) };
      }
    }
  }
  const candidates = [];
  if (platform === 'win32' || platform === 'darwin') {
    const home = env?.HOME || os.homedir();
    const roots = (platform === 'win32'
      ? [env?.ProgramFiles || 'C:\\Program Files', env?.['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', env?.LOCALAPPDATA || '']
      : ['/Applications', home ? path.join(home, 'Applications') : '']
    ).filter(Boolean);
    for (const [rel, name] of PLATFORM_BROWSERS[platform]) {
      const normRel = path.join(...rel.split('/'));
      for (const root of roots) candidates.push([path.join(root, normRel), name]);
    }
  } else {
    candidates.push(...PLATFORM_BROWSERS.linux);
  }
  const match = candidates.find(([candPath]) => isRegularFile(candPath));
  return match ? { path: match[0], name: match[1] } : null;
}

function effectivePort(parsed) {
  if (parsed.port) return Number(parsed.port);
  return parsed.protocol === 'https:' ? 443 : 80;
}

export function validateBrowserUrl(rawUrl, { allowRemote = false, blockedPorts = [] } = {}) {
  if (typeof rawUrl !== 'string') throw statusError(400, 'URL must be a non-empty string');
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) throw statusError(400, 'URL must be a non-empty string up to 2048 characters');
  if (CONTROL_CHARS_RE.test(trimmed)) throw statusError(400, 'URL must not contain control characters');
  let parsed;
  try { parsed = new URL(trimmed); } catch { throw statusError(400, 'Invalid browser URL'); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw statusError(400, `Disallowed URL scheme '${parsed.protocol}' (only http: and https: are permitted)`);
  }
  if (parsed.username || parsed.password) throw statusError(400, 'URLs with embedded credentials are not allowed');
  const host = parsed.hostname.toLowerCase();
  const bareHost = stripIpv6Brackets(host);
  if (isBlockedBrowserHost(bareHost)) throw statusError(400, `Blocked target address '${host}'`);
  if (!allowRemote && !isLoopbackHost(bareHost)) {
    throw statusError(400, 'Only localhost/loopback URLs are allowed unless allowRemote is explicitly enabled');
  }
  if (isLoopbackHost(bareHost) && Array.isArray(blockedPorts) && blockedPorts.length) {
    const port = effectivePort(parsed);
    if (blockedPorts.some((p) => Number(p) > 0 && Number(p) === port)) {
      throw statusError(400, `Blocked loopback port ${port} (Agent Hub cannot preview its own API or debugger port)`);
    }
  }
  return parsed.href;
}

function validateLoopbackWsUrl(rawWsUrl) {
  let parsed;
  try { parsed = new URL(String(rawWsUrl || '')); } catch { throw statusError(502, 'Invalid CDP WebSocket debugger URL'); }
  if (parsed.protocol !== 'ws:') throw statusError(502, 'CDP WebSocket debugger URL must use ws://');
  if (!isLoopbackHost(stripIpv6Brackets(parsed.hostname.toLowerCase()))) {
    throw statusError(502, 'CDP WebSocket debugger URL must point to a loopback address');
  }
  return parsed.href;
}

function allocateFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address()?.port || 0;
      srv.close((err) => (err ? reject(err) : port ? resolve(port) : reject(new Error('Failed to allocate free loopback port'))));
    });
  });
}

function normalizeConsoleLevel(raw) {
  const lower = String(raw || 'log').trim().toLowerCase();
  if (lower === 'warning') return 'warn';
  if (lower === 'assert') return 'error';
  return ['error', 'warn', 'info', 'log', 'debug'].includes(lower) ? lower : 'log';
}

function formatRemoteArg(arg) {
  if (!arg || typeof arg !== 'object') return String(arg ?? '');
  if (Object.prototype.hasOwnProperty.call(arg, 'value')) {
    if (typeof arg.value === 'string') return arg.value;
    try { return JSON.stringify(arg.value); } catch { return String(arg.value); }
  }
  return arg.description || arg.unserializableValue || String(arg.type || '');
}

const DOM_SELECTOR_HELPER = `
  const esc = (s) => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
    ? CSS.escape(s) : String(s).replace(/([^a-zA-Z0-9_-])/g, '\\\\$1');
  const roundRect = (r) => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
  function buildSelector(el, useName) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) { const byId = '#' + esc(el.id); try { if (document.querySelectorAll(byId).length === 1) return byId; } catch {} }
    const parts = [];
    for (let cur = el, depth = 0; cur && cur.nodeType === 1 && depth < 5; cur = cur.parentElement, depth++) {
      let part = cur.tagName.toLowerCase();
      if (cur.id) { parts.unshift('#' + esc(cur.id)); break; }
      const nameAttr = useName && depth === 0 && cur.getAttribute?.('name');
      if (nameAttr) part += '[name="' + nameAttr.replace(/["\\\\]/g, '\\\\$&') + '"]';
      else if (cur.classList?.length) part += Array.from(cur.classList).slice(0, 2).map((c) => '.' + esc(c)).join('');
      if (cur.parentElement) {
        const sibs = Array.from(cur.parentElement.children).filter((s) => s.tagName === cur.tagName);
        if (sibs.length > 1) part += ':nth-of-type(' + (sibs.indexOf(cur) + 1) + ')';
      }
      parts.unshift(part);
      const cand = parts.join(' > ');
      try { if (document.querySelectorAll(cand).length === 1) return cand; } catch {}
    }
    return parts.join(' > ');
  }`;

const buildSnapshotExpression = (maxNodes) => `/* ahub:snapshot */ ((maxNodes) => {${DOM_SELECTOR_HELPER}
  const nodes = [];
  for (const el of document.querySelectorAll('a, button, input, textarea, select, [role="button"], [role="link"], h1, h2, h3, label, form')) {
    if (nodes.length >= maxNodes) break;
    const st = window.getComputedStyle?.(el);
    if (st && (st.display === 'none' || st.visibility === 'hidden')) continue;
    const txt = (
      el.innerText || (typeof el.value === 'string' ? el.value : '') ||
      el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.textContent || ''
    ).replace(/\\s+/g, ' ').trim().slice(0, 160);
    nodes.push({
      idx: nodes.length, tag: el.tagName.toLowerCase(), role: el.getAttribute('role') || '',
      text: txt, name: el.getAttribute('name') || '', id: el.id || '',
      selector: buildSelector(el, true), rect: roundRect(el.getBoundingClientRect()),
    });
  }
  const raw = document.body?.innerText || document.documentElement?.textContent || '';
  return {
    url: String(location.href || ''), title: String(document.title || ''), nodes,
    text: raw.replace(/[ \\t]+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, 6000),
  };
})(${maxNodes})`;

const buildInspectAtExpression = (nx, ny) => `/* ahub:inspectAt */ ((x, y) => {${DOM_SELECTOR_HELPER}
  const el = document.elementFromPoint(x, y);
  if (!el) return { found: false };
  const cs = window.getComputedStyle(el), styles = {};
  for (const k of ['display', 'position', 'fontFamily', 'fontSize', 'fontWeight', 'color', 'backgroundColor', 'padding', 'margin', 'borderRadius', 'width', 'height', 'gap', 'zIndex']) styles[k] = cs[k] || '';
  return {
    found: true, tag: el.tagName.toLowerCase(), id: el.id || '',
    classes: el.classList ? Array.from(el.classList).slice(0, 16) : [],
    selector: buildSelector(el, false), role: el.getAttribute('role') || '',
    text: (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 400),
    outerHtml: String(el.outerHTML || '').slice(0, 800), rect: roundRect(el.getBoundingClientRect()), styles,
  };
})(${nx}, ${ny})`;

const buildTargetExpression = (tag, sel, extraParams, body, extraVals = '') =>
  `/* ahub:${tag} */ ((sel${extraParams}) => {
  const el = document.querySelector(sel);
  if (!el) return { found: false };
  el.scrollIntoView?.({ block: 'center', inline: 'center' });
  ${body}
})(${JSON.stringify(String(sel))}${extraVals})`;

const buildClickTargetExpression = (selector) =>
  buildTargetExpression(
    'clickTarget',
    selector,
    '',
    'const r = el.getBoundingClientRect(); return { found: true, x: r.left + r.width / 2, y: r.top + r.height / 2 };',
  );

const buildTypeTargetExpression = (selector, clear) =>
  buildTargetExpression(
    'typeTarget',
    selector,
    ', shouldClear',
    `el.focus?.();
  if (shouldClear) {
    if ('value' in el) { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); }
    else if (el.isContentEditable) el.textContent = '';
  }
  return { found: true };`,
    `, ${Boolean(clear)}`,
  );

const PAGE_INFO_EXPRESSION = `/* ahub:pageInfo */ (() => ({ url: String(location.href || ''), title: String(document.title || '') }))()`;

export function createBrowserCdpManager({
  idleTimeoutMs = 10 * 60_000,
  mockCdpWsUrl = null,
  findBinary = findBrowserBinary,
  commandTimeoutMs = 20_000,
  settleDelayMs = 120,
  getBlockedPorts = null,
} = {}) {
  let child = null;
  let profileDir = '';
  let activeDebugPort = 0;
  let ws = null;
  let nextCmdId = 0;
  let viewport = { ...DEFAULT_VIEWPORT };
  let currentUrl = '';
  let currentTitle = '';
  let mainFrameId = '';
  let showsErrorPage = false;
  let idleTimer = null;
  let connectPromise = null;
  let closingPromise = null;
  const pending = new Map();
  const loadWaiters = new Set();
  const consoleEntries = [];
  const networkErrors = [];
  const requestUrls = new Map();

  const isWsOpen = () => Boolean(ws && ws.readyState === globalThis.WebSocket.OPEN);
  const countConsoleErrors = () => consoleEntries.reduce((n, e) => n + (e.level === 'error' ? 1 : 0), 0);
  // For an address that does not load, Chromium shows a page of its own. People and agents need the address.
  const notePageUrl = (url) => { if (typeof url === 'string' && url && !url.startsWith('chrome-error:')) currentUrl = url; };
  const pageState = () => ({ url: currentUrl, title: currentTitle, viewport: { ...viewport } });
  const errorCounts = () => ({ console_error_count: countConsoleErrors(), network_error_count: networkErrors.length });

  const resetBuffers = () => {
    consoleEntries.length = 0;
    networkErrors.length = 0;
    requestUrls.clear();
  };

  const resolveLoadWaiters = (loaded) => {
    for (const fn of loadWaiters) fn(loaded);
    loadWaiters.clear();
  };

  const clearIdleTimer = () => {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  };

  function touchIdleTimer() {
    clearIdleTimer();
    const timeout = Number(idleTimeoutMs);
    if (!Number.isFinite(timeout) || timeout <= 0) return;
    idleTimer = setTimeout(() => { void close().catch(() => {}); }, timeout);
    idleTimer.unref?.();
  }

  function getRecentErrors(limit = 10) {
    const errs = [];
    for (let i = consoleEntries.length - 1; i >= 0 && errs.length < limit; i--) {
      if (consoleEntries[i].level === 'error') errs.push({ ...consoleEntries[i], text: redactSecrets(consoleEntries[i].text) });
    }
    return errs.reverse();
  }

  const pushConsole = (level, rawText, source) =>
    pushRing(consoleEntries, { level, text: redactSecrets(String(rawText || '').trim().slice(0, 2000)), ts: nowIso(), source }, MAX_CONSOLE_ENTRIES);

  const pushNetError = (url, status, errorText) =>
    pushRing(
      networkErrors,
      { url: redactSecrets(String(url || '').slice(0, 1000)), status, errorText: redactSecrets(String(errorText || '').slice(0, 500)), ts: nowIso() },
      MAX_NETWORK_ERRORS,
    );

  function rejectAllPending(reason) {
    for (const [id, item] of pending.entries()) {
      clearTimeout(item.timer);
      item.reject(statusError(502, `${reason} (${item.method})`));
      pending.delete(id);
    }
    resolveLoadWaiters(false);
  }

  function handleCdpEvent(method, p) {
    switch (method) {
      case 'Runtime.consoleAPICalled':
        pushConsole(normalizeConsoleLevel(p.type), (Array.isArray(p.args) ? p.args : []).map(formatRemoteArg).join(' '), 'console');
        break;
      case 'Log.entryAdded': {
        const e = p.entry || {};
        pushConsole(normalizeConsoleLevel(e.level || 'info'), `${e.text || ''}${e.url ? ` (${e.url})` : ''}`, String(e.source || 'log'));
        break;
      }
      case 'Runtime.exceptionThrown': {
        const det = p.exceptionDetails || {};
        pushConsole('error', det.exception?.description || det.text || 'Uncaught exception', 'exception');
        break;
      }
      case 'Network.requestWillBeSent': {
        const reqId = String(p.requestId || '');
        const reqUrl = String(p.request?.url || '').slice(0, 1000);
        if (!reqId || !reqUrl) break;
        requestUrls.set(reqId, reqUrl);
        if (requestUrls.size > MAX_REQUEST_URLS) {
          const oldest = requestUrls.keys().next().value;
          if (oldest !== undefined) requestUrls.delete(oldest);
        }
        break;
      }
      case 'Network.loadingFailed':
        if (p.canceled) break; // the page moved on or aborted it itself
        pushNetError(requestUrls.get(String(p.requestId || '')) || p.url || '', 0, p.errorText || 'Network loading failed');
        break;
      case 'Network.responseReceived': {
        const resp = p.response || {};
        const st = Number(resp.status);
        if (Number.isFinite(st) && st >= 400) pushNetError(resp.url || '', st, resp.statusText || `HTTP ${st}`);
        break;
      }
      case 'Page.loadEventFired':
        resolveLoadWaiters(true);
        break;
      case 'Page.frameNavigated':
        if (p.frame?.parentId) break;
        mainFrameId = p.frame?.id;
        showsErrorPage = Boolean(p.frame?.unreachableUrl);
        notePageUrl(p.frame?.unreachableUrl || p.frame?.url);
        break;
      case 'Page.navigatedWithinDocument': // the page changed its own address without loading
        if (p.frameId === mainFrameId) notePageUrl(p.url);
        break;
      default:
        break;
    }
  }

  function sendCdp(method, params = {}) {
    if (!isWsOpen()) return Promise.reject(statusError(503, 'Browser CDP session is not connected'));
    return new Promise((resolve, reject) => {
      const id = ++nextCmdId;
      const timer = setTimeout(() => { pending.delete(id); reject(statusError(504, `CDP command '${method}' timed out`)); }, commandTimeoutMs);
      timer.unref?.();
      pending.set(id, { resolve, reject, timer, method });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(statusError(502, `Failed to send CDP command '${method}': ${err?.message || err}`));
      }
    });
  }

  function openWebSocket(wsUrl) {
    const safeWsUrl = validateLoopbackWsUrl(wsUrl);
    return new Promise((resolve, reject) => {
      const socket = new globalThis.WebSocket(safeWsUrl);
      let settled = false;
      const settleErr = (code, msg) => {
        if (settled) return;
        settled = true;
        clearTimeout(connectTimer);
        reject(statusError(code, msg));
      };
      const connectTimer = setTimeout(() => {
        try { socket.close(); } catch { /* ignore */ }
        settleErr(504, 'Timed out connecting to browser CDP WebSocket');
      }, Math.min(commandTimeoutMs, 10_000));
      connectTimer.unref?.();

      socket.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(connectTimer);
        ws = socket;
        resolve(socket);
      });
      socket.addEventListener('message', (event) => {
        let msg;
        try { msg = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8')); } catch { return; }
        if (!msg || typeof msg !== 'object') return;
        if (msg.id != null && pending.has(msg.id)) {
          const item = pending.get(msg.id);
          pending.delete(msg.id);
          clearTimeout(item.timer);
          if (msg.error) item.reject(statusError(502, `CDP ${item.method} failed: ${msg.error.message || 'Unknown error'}`));
          else item.resolve(msg.result || {});
        } else if (typeof msg.method === 'string') {
          handleCdpEvent(msg.method, msg.params || {});
        }
      });
      socket.addEventListener('error', (err) => settleErr(502, `CDP WebSocket error: ${err?.message || 'connection failed'}`));
      socket.addEventListener('close', () => {
        settleErr(502, 'CDP WebSocket closed before connecting');
        if (ws === socket) {
          ws = null;
          clearIdleTimer();
          rejectAllPending('Browser CDP WebSocket closed');
        }
      });
    });
  }

  async function waitForDevToolsWsUrl(debugPort, proc, stderrChunks, timeoutMs = 10_000) {
    const deadline = Date.now() + timeoutMs;
    const listUrl = `http://127.0.0.1:${debugPort}/json/list`;
    while (Date.now() < deadline) {
      if (proc && (proc.exitCode !== null || proc.signalCode !== null)) {
        const diag = redactSecrets(stderrChunks.join('').trim().slice(-400));
        throw statusError(502, `Browser exited before DevTools became ready${diag ? `: ${diag}` : ''}`);
      }
      try {
        const resp = await fetch(listUrl, { signal: AbortSignal.timeout(1500) });
        if (resp.ok) {
          const targets = await resp.json();
          const page = Array.isArray(targets) && targets.find((t) => t?.type === 'page' && typeof t.webSocketDebuggerUrl === 'string' && t.webSocketDebuggerUrl);
          if (page) return validateLoopbackWsUrl(page.webSocketDebuggerUrl);
        }
      } catch { /* retry until deadline */ }
      await delay(100);
    }
    throw statusError(504, 'Timed out waiting for headless browser DevTools endpoint');
  }

  async function ensureConnected(initialViewport = viewport) {
    if (isWsOpen()) return;
    if (connectPromise) return connectPromise;
    connectPromise = (async () => {
      let spawnedProc = null;
      let tempDir = '';
      try {
        let wsUrl;
        if (mockCdpWsUrl) {
          wsUrl = validateLoopbackWsUrl(mockCdpWsUrl);
        } else {
          const bin = findBinary();
          if (!bin?.path) {
            throw statusError(503, 'No supported Chromium/Chrome/Edge/Brave browser found. Install Chrome/Edge/Chromium or set AGENT_HUB_BROWSER_PATH.');
          }
          const debugPort = await allocateFreePort();
          activeDebugPort = debugPort;
          tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-cdp-'));
          const args = [
            ...CHROME_LAUNCH_FLAGS,
            `--remote-debugging-port=${debugPort}`,
            `--user-data-dir=${tempDir}`,
            `--window-size=${initialViewport.width},${initialViewport.height}`,
            'about:blank',
          ];
          const stderrChunks = [];
          spawnedProc = spawn(bin.path, args, { shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], detached: process.platform !== 'win32' });
          spawnedProc.stderr?.on('data', (chunk) => { if (stderrChunks.length < 20) stderrChunks.push(chunk.toString('utf8')); });
          spawnedProc.once('exit', () => { if (child === spawnedProc) child = null; });
          wsUrl = await waitForDevToolsWsUrl(debugPort, spawnedProc, stderrChunks);
          child = spawnedProc;
          profileDir = tempDir;
        }
        await openWebSocket(wsUrl);
        currentUrl = ''; // a new browser has no page open yet
        for (const domain of ['Page', 'Runtime', 'Log', 'Network']) await sendCdp(`${domain}.enable`);
        touchIdleTimer();
      } catch (err) {
        if (spawnedProc) { killTree(spawnedProc); if (child === spawnedProc) child = null; }
        rmDirSafe(tempDir);
        if (profileDir === tempDir) profileDir = '';
        throw err;
      } finally {
        connectPromise = null;
      }
    })();
    return connectPromise;
  }

  const requireRunning = () => { if (!isWsOpen()) throw statusError(400, 'The browser is not running. It closes after a while without use. Open the page again.'); };

  function assertViewportCoords(x, y, errMsg) {
    const [nx, ny] = [Number(x), Number(y)];
    if (!Number.isFinite(nx) || !Number.isFinite(ny) || nx < 0 || ny < 0 || nx > viewport.width || ny > viewport.height) {
      throw statusError(400, errMsg);
    }
    return [nx, ny];
  }

  async function evaluateValue(expression) {
    const res = await sendCdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: false });
    if (res?.exceptionDetails) {
      const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Evaluation error';
      throw statusError(502, `Page script failed: ${redactSecrets(String(msg).slice(0, 300))}`);
    }
    return res?.result?.value;
  }

  async function settleAndRefresh(fallbackUrl = '') {
    if (settleDelayMs > 0) await delay(settleDelayMs);
    try {
      const info = await evaluateValue(PAGE_INFO_EXPRESSION);
      if (info && typeof info === 'object') {
        if (fallbackUrl) currentUrl = fallbackUrl;
        notePageUrl(info.url);
        currentTitle = typeof info.title === 'string' ? info.title : '';
        touchIdleTimer();
        return;
      }
    } catch { /* keep fallback */ }
    if (fallbackUrl) currentUrl = fallbackUrl;
    touchIdleTimer();
  }

  function waitForLoadEvent(timeoutMs = 6000) {
    let finish;
    const promise = new Promise((resolve) => {
      let done = false;
      finish = (loaded) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        loadWaiters.delete(finish);
        resolve(loaded);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      timer.unref?.();
      loadWaiters.add(finish);
    });
    return { promise, cancel: () => finish(false) };
  }

  function status() {
    const bin = findBinary();
    return {
      ok: true,
      available: Boolean(mockCdpWsUrl || bin),
      binaryName: bin?.name || (mockCdpWsUrl ? 'Mock CDP' : null),
      running: isWsOpen(),
      ...pageState(),
      consoleErrorCount: countConsoleErrors(),
      networkErrorCount: networkErrors.length,
    };
  }

  async function open({ url, viewport: reqViewport, width, height, allowRemote = false } = {}) {
    const collectBlockedPorts = () => {
      const ext = typeof getBlockedPorts === 'function' ? getBlockedPorts() : [];
      const list = Array.isArray(ext) ? [...ext] : [];
      if (activeDebugPort > 0) list.push(activeDebugPort);
      return list;
    };
    const safeUrl = validateBrowserUrl(url, { allowRemote: Boolean(allowRemote), blockedPorts: collectBlockedPorts() });
    const nextViewport = {
      width: clampInt(reqViewport?.width ?? width, 320, 1920, viewport.width || DEFAULT_VIEWPORT.width),
      height: clampInt(reqViewport?.height ?? height, 320, 1200, viewport.height || DEFAULT_VIEWPORT.height),
    };
    await ensureConnected(nextViewport);
    // Re-validate after Chromium launch so newly allocated debugPort is also blocked.
    validateBrowserUrl(safeUrl, { allowRemote: Boolean(allowRemote), blockedPorts: collectBlockedPorts() });
    await sendCdp('Emulation.setDeviceMetricsOverride', { ...nextViewport, deviceScaleFactor: 1, mobile: false });
    viewport = nextViewport;

    // Chromium loads nothing for an address with a # when that page is already open. It only moves within the page.
    const samePage = !showsErrorPage && safeUrl.includes('#') && safeUrl.split('#')[0] === currentUrl.split('#')[0];
    const reload = samePage && safeUrl === currentUrl;
    const loadsPage = reload || !samePage;

    // Each page load starts with an empty console, or an error that is already fixed would still count.
    if (loadsPage) resetBuffers();
    const loadWait = waitForLoadEvent(Math.min(commandTimeoutMs, 8000));
    let errorText;
    try {
      ({ errorText } = await (reload ? sendCdp('Page.reload') : sendCdp('Page.navigate', { url: safeUrl })));
    } catch (err) { loadWait.cancel(); throw err; }
    if (errorText || !loadsPage) loadWait.cancel();
    else await loadWait.promise;
    // Only Page.navigate says why it failed.
    if (reload && showsErrorPage) errorText = networkErrors[0]?.errorText || 'the page did not load';
    if (errorText) {
      showsErrorPage = true;
      currentUrl = safeUrl;
      currentTitle = '';
      const reason = String(errorText).slice(0, 300);
      throw statusError(502, redactSecrets(reason.includes('ERR_CONNECTION_REFUSED') ? `Nothing answers at ${safeUrl}. Is the app running?` : `Could not open ${safeUrl}: ${reason}`));
    }
    await settleAndRefresh(safeUrl);
    return { ok: true, ...pageState(), ...errorCounts() };
  }

  async function snapshot({ maxNodes = 80 } = {}) {
    requireRunning();
    const capped = clampInt(maxNodes, 1, 250, 80);
    const evaluated = (await evaluateValue(buildSnapshotExpression(capped))) || {};
    notePageUrl(evaluated.url);
    if (typeof evaluated.title === 'string') currentTitle = evaluated.title;
    const nodes = Array.isArray(evaluated.nodes) ? evaluated.nodes.slice(0, capped) : [];
    touchIdleTimer();
    return { ok: true, ...pageState(), node_count: nodes.length, nodes, text: String(evaluated.text || '').slice(0, 6000), ...errorCounts(), recent_errors: getRecentErrors(10) };
  }

  async function inspectAt({ x, y } = {}) {
    requireRunning();
    const [nx, ny] = assertViewportCoords(x, y, `Coordinates (${x}, ${y}) must be finite numbers within viewport ${viewport.width}x${viewport.height}`);
    const rawEl = await evaluateValue(buildInspectAtExpression(nx, ny));
    const element = rawEl && typeof rawEl === 'object' ? rawEl : { found: false };
    let cropBase64 = null;
    let cropDataUrl = null;
    if (element.found && element.rect && Number(element.rect.width) > 0 && Number(element.rect.height) > 0) {
      const pad = 24;
      const cx = Math.max(0, Math.floor(Number(element.rect.x) - pad));
      const cy = Math.max(0, Math.floor(Number(element.rect.y) - pad));
      const cw = Math.max(1, Math.min(viewport.width, Math.ceil(Number(element.rect.x) + Number(element.rect.width) + pad)) - cx);
      const ch = Math.max(1, Math.min(viewport.height, Math.ceil(Number(element.rect.y) + Number(element.rect.height) + pad)) - cy);
      const shot = await sendCdp('Page.captureScreenshot', { format: 'png', clip: { x: cx, y: cy, width: cw, height: ch, scale: 1 } });
      if (typeof shot?.data === 'string' && shot.data) {
        cropBase64 = shot.data;
        cropDataUrl = `data:image/png;base64,${cropBase64}`;
      }
    }
    touchIdleTimer();
    return { ok: true, x: nx, y: ny, element, cropBase64, cropDataUrl, consoleErrors: getRecentErrors(10) };
  }

  async function click({ selector, x, y } = {}) {
    requireRunning();
    const cleanSel = typeof selector === 'string' ? selector.trim() : '';
    let cx;
    let cy;
    let clicked;
    if (cleanSel) {
      const target = await evaluateValue(buildClickTargetExpression(cleanSel));
      if (!target?.found || !Number.isFinite(Number(target.x)) || !Number.isFinite(Number(target.y))) {
        throw statusError(404, `Element not found for selector '${cleanSel}'`);
      }
      [cx, cy, clicked] = [Number(target.x), Number(target.y), cleanSel];
    } else {
      [cx, cy] = assertViewportCoords(x, y, 'click requires a selector or finite (x, y) coordinates within the viewport');
      clicked = `(${Math.round(cx)}, ${Math.round(cy)})`;
    }
    for (const [type, button, clickCount] of [['mouseMoved', 'none', 0], ['mousePressed', 'left', 1], ['mouseReleased', 'left', 1]]) {
      await sendCdp('Input.dispatchMouseEvent', { type, x: cx, y: cy, button, clickCount });
    }
    await settleAndRefresh();
    return { ok: true, clicked, x: Math.round(cx), y: Math.round(cy), url: currentUrl, title: currentTitle, console_error_count: countConsoleErrors() };
  }

  async function type({ selector, text = '', clear = false, submit = false } = {}) {
    requireRunning();
    const cleanSel = typeof selector === 'string' ? selector.trim() : '';
    if (!cleanSel) throw statusError(400, 'selector is required for type');
    const strText = String(text ?? '');
    if (!(await evaluateValue(buildTypeTargetExpression(cleanSel, Boolean(clear))))?.found) {
      throw statusError(404, `Element not found for selector '${cleanSel}'`);
    }
    if (strText.length > 0) await sendCdp('Input.insertText', { text: strText });
    if (submit) {
      const enterKey = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
      await sendCdp('Input.dispatchKeyEvent', { type: 'keyDown', ...enterKey, text: '\r' });
      await sendCdp('Input.dispatchKeyEvent', { type: 'keyUp', ...enterKey });
    }
    await settleAndRefresh();
    return { ok: true, selector: cleanSel, typedLength: strText.length, submitted: Boolean(submit), url: currentUrl, title: currentTitle };
  }

  async function screenshot({ fullPage = false, clip = null } = {}) {
    requireRunning();
    const params = { format: 'png', ...(fullPage ? { captureBeyondViewport: true } : {}) };
    if (clip && typeof clip === 'object') {
      const [cx, cy, cw, ch] = [clip.x, clip.y, clip.width, clip.height].map(Number);
      const scale = Number.isFinite(Number(clip.scale)) && Number(clip.scale) > 0 ? Number(clip.scale) : 1;
      if (![cx, cy, cw, ch].every(Number.isFinite) || cw <= 0 || ch <= 0) throw statusError(400, 'Invalid screenshot clip dimensions');
      params.clip = { x: cx, y: cy, width: cw, height: ch, scale };
    }
    const res = await sendCdp('Page.captureScreenshot', params);
    const base64 = typeof res?.data === 'string' ? res.data : '';
    if (!base64) throw statusError(502, 'Browser returned empty screenshot data');
    touchIdleTimer();
    return { ok: true, mimeType: 'image/png', base64, dataUrl: `data:image/png;base64,${base64}`, bytes: Buffer.from(base64, 'base64').length, ...pageState() };
  }

  function consoleLogs({ limit = 50, level = 'all', clear = false } = {}) {
    const cappedLimit = clampInt(limit, 1, MAX_CONSOLE_ENTRIES, 50);
    const rawLevel = String(level || 'all').trim().toLowerCase();
    const normLevel = rawLevel === 'warning' ? 'warn' : rawLevel || 'all';
    const filtered = normLevel === 'all' ? consoleEntries : consoleEntries.filter((e) => e.level === normLevel);
    const entries = filtered.slice(-cappedLimit).map((e) => ({ level: e.level, text: redactSecrets(e.text), ts: e.ts, source: e.source }));
    const netErrors = networkErrors.map((e) => ({ url: redactSecrets(e.url), status: e.status, errorText: redactSecrets(e.errorText), ts: e.ts }));
    if (clear) resetBuffers();
    return { ok: true, count: entries.length, entries, network_errors: netErrors };
  }

  async function close() {
    if (closingPromise) return closingPromise;
    closingPromise = (async () => {
      clearIdleTimer();
      rejectAllPending('Browser session closed');
      const activeWs = ws;
      ws = null;
      try { activeWs?.close(); } catch { /* ignore */ }
      const activeChild = child;
      child = null;
      if (activeChild && activeChild.exitCode === null && activeChild.signalCode === null) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 600);
          timer.unref?.();
          activeChild.once('exit', () => { clearTimeout(timer); resolve(); });
          killTree(activeChild);
        });
      }
      const activeDir = profileDir;
      profileDir = '';
      activeDebugPort = 0;
      rmDirSafe(activeDir);
      currentUrl = '';
      currentTitle = '';
      resetBuffers();
      return { ok: true, closed: true };
    })();
    try { return await closingPromise; } finally { closingPromise = null; }
  }

  const getPid = () => (child && child.exitCode === null && child.signalCode === null && Number.isInteger(child.pid) ? child.pid : null);
  const isBusy = () => Boolean(connectPromise || closingPromise || pending.size > 0 || loadWaiters.size > 0);
  async function closeIfIdle() {
    if (!isWsOpen() && !getPid()) return { ok: true, closed: false, reason: 'not_running' };
    if (isBusy()) return { ok: true, closed: false, reason: 'busy' };
    return close();
  }

  return { status, open, snapshot, inspectAt, click, type, screenshot, console: consoleLogs, close, getPid, isBusy, closeIfIdle };
}
