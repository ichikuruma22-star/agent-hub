// 1-Click Remote HTTPS Tunnel Manager + Single-Use Expiring QR Phone Pairing Codes.
// Zero npm dependencies, zero cloud relay owned by Agent Hub, zero master token in URLs/QRs.
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { nowIso } from './config.mjs';

const TRY_CLOUDFLARE_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
const PAIR_CODE_RE = /^[A-Za-z0-9_-]{16,128}$/;

function sha256Buf(str) {
  return crypto.createHash('sha256').update(String(str)).digest();
}

/**
 * In-memory, single-use, short-lived (default 3 min) owner pairing code store.
 * Stores only SHA-256 digests so codes are never written to disk and never expose secret.token.
 */
export function createPairingCodeStore({ ttlMs = 180_000, maxActive = 6, nowFn = Date.now } = {}) {
  const entries = new Map(); // id -> { digest: Buffer, expiresAt: number }

  function prune(now = nowFn()) {
    for (const [id, entry] of entries) {
      if (now >= entry.expiresAt) entries.delete(id);
    }
  }

  function issue({ baseUrl } = {}) {
    const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!cleanBase || !/^https?:\/\/[^/\s]+/i.test(cleanBase)) {
      throw new Error('A valid http(s) baseUrl is required to generate a phone pairing link');
    }
    const now = nowFn();
    prune(now);
    while (entries.size >= maxActive) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey !== undefined) entries.delete(oldestKey);
      else break;
    }
    const code = crypto.randomBytes(24).toString('base64url');
    const id = crypto.randomUUID();
    const expiresAt = now + ttlMs;
    entries.set(id, { digest: sha256Buf(code), expiresAt });
    return {
      code,
      pair_url: `${cleanBase}/pair?code=${encodeURIComponent(code)}`,
      expires_at: new Date(expiresAt).toISOString(),
      ttl_sec: Math.max(1, Math.round(ttlMs / 1000)),
    };
  }

  function redeem(rawCode) {
    const code = String(rawCode || '').trim();
    if (!PAIR_CODE_RE.test(code)) return { ok: false, reason: 'invalid' };
    const candidate = sha256Buf(code);
    const now = nowFn();
    let matchedId = null;
    let matchedEntry = null;
    for (const [id, entry] of entries) {
      if (entry.digest.length === candidate.length && crypto.timingSafeEqual(entry.digest, candidate)) {
        matchedId = id;
        matchedEntry = entry;
      }
    }
    if (!matchedId || !matchedEntry) {
      prune(now);
      return { ok: false, reason: 'invalid' };
    }
    // Burn atomically on first redemption (even if expired).
    entries.delete(matchedId);
    prune(now);
    if (now >= matchedEntry.expiresAt) return { ok: false, reason: 'expired' };
    return { ok: true };
  }

  function clear() {
    entries.clear();
  }

  function activeCount() {
    prune();
    return entries.size;
  }

  return { issue, redeem, clear, activeCount };
}

function probeBinary(bin, args, execFileImpl) {
  return new Promise((resolve) => {
    try {
      execFileImpl(bin, args, { timeout: 2500, windowsHide: true }, (err, stdout, stderr) => {
        if (err) return resolve({ installed: false, version: '' });
        const line = String(stdout || stderr || '').split(/\r?\n/).find((l) => l.trim()) || '';
        resolve({ installed: true, version: line.trim().slice(0, 100) });
      });
    } catch {
      resolve({ installed: false, version: '' });
    }
  });
}

function killChildQuietly(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  try { child.kill('SIGTERM'); } catch { /* ignore */ }
  if (process.platform === 'win32' && child.pid) {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true, stdio: 'ignore',
      });
      killer.unref?.();
    } catch { /* ignore */ }
  }
}

/**
 * 1-Click local HTTPS Quick Tunnel manager (`cloudflared` quick tunnel).
 * Auto-registers temporary HTTPS origin only while running and cleans up completely on stop/close.
 */
export function createRemoteTunnelManager({
  getPort,
  spawnImpl = spawn,
  execFileImpl = execFile,
  onChange = null,
  startTimeoutMs = 15_000,
} = {}) {
  let child = null;
  let startingPromise = null;
  let state = {
    running: false,
    starting: false,
    provider: null,
    url: '',
    origin: '',
    started_at: null,
    error: '',
  };

  const emitChange = () => {
    try { onChange?.(status()); } catch { /* ignore */ }
  };

  function status() {
    return { ...state };
  }

  function activeOrigin() {
    return state.running && state.origin ? state.origin : '';
  }

  async function detect() {
    const cf = await probeBinary('cloudflared', ['--version'], execFileImpl);
    return { cloudflared: cf };
  }

  async function start({ provider = 'cloudflared' } = {}) {
    const cleanProvider = String(provider || 'cloudflared').trim().toLowerCase();
    if (cleanProvider !== 'cloudflared' && cleanProvider !== 'auto') {
      throw new Error(`Unsupported tunnel provider '${cleanProvider}'. Use 'cloudflared' or run 'tailscale serve' for Tailscale.`);
    }
    if (state.running && state.url) return status();
    if (startingPromise) return startingPromise;

    const port = Number(typeof getPort === 'function' ? getPort() : getPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Server port is not available yet');
    }

    state = { ...state, starting: true, error: '' };
    emitChange();

    startingPromise = new Promise((resolve, reject) => {
      let settled = false;
      let errBuf = '';
      let proc;
      try {
        proc = spawnImpl('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        state = { running: false, starting: false, provider: null, url: '', origin: '', started_at: null, error: err.message };
        emitChange();
        return reject(new Error(`Could not start cloudflared: ${err.message}`));
      }

      child = proc;

      const fail = (message) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        killChildQuietly(proc);
        if (child === proc) child = null;
        state = { running: false, starting: false, provider: null, url: '', origin: '', started_at: null, error: message };
        emitChange();
        reject(new Error(message));
      };

      const succeed = (rawUrl) => {
        if (settled) return;
        let u;
        try { u = new URL(rawUrl); } catch { return; }
        if (u.protocol !== 'https:') return;
        settled = true;
        clearTimeout(timer);
        state = {
          running: true,
          starting: false,
          provider: 'cloudflared',
          url: u.origin,
          origin: u.origin,
          started_at: nowIso(),
          error: '',
        };
        emitChange();
        resolve(status());
      };

      const scanChunk = (chunk) => {
        const text = String(chunk || '');
        if (errBuf.length < 4000) errBuf += text;
        const m = TRY_CLOUDFLARE_RE.exec(text);
        if (m) succeed(m[0]);
      };

      proc.stdout?.on('data', scanChunk);
      proc.stderr?.on('data', scanChunk);

      proc.on('error', (err) => {
        if (err?.code === 'ENOENT') {
          fail('cloudflared is not installed on PATH. Install it (winget install Cloudflare.cloudflared or brew install cloudflared) or use Tailscale Serve.');
        } else {
          fail(`cloudflared failed to start: ${err?.message || err}`);
        }
      });

      proc.on('exit', (code, signal) => {
        if (child === proc) child = null;
        if (!settled) {
          const hint = errBuf.trim().split(/\r?\n/).slice(-2).join(' ').slice(0, 200);
          fail(`cloudflared exited before publishing a URL (code=${code ?? signal})${hint ? `: ${hint}` : ''}`);
          return;
        }
        if (state.running) {
          state = { running: false, starting: false, provider: null, url: '', origin: '', started_at: null, error: '' };
          emitChange();
        }
      });

      const timer = setTimeout(() => {
        fail('Timed out waiting for cloudflared to publish an HTTPS tunnel URL');
      }, startTimeoutMs);
      timer.unref?.();
    }).finally(() => {
      startingPromise = null;
    });

    return startingPromise;
  }

  function stop() {
    const proc = child;
    child = null;
    killChildQuietly(proc);
    const wasActive = state.running || state.starting || Boolean(state.url);
    state = { running: false, starting: false, provider: null, url: '', origin: '', started_at: null, error: '' };
    if (wasActive) emitChange();
    return status();
  }

  return {
    detect,
    status,
    activeOrigin,
    start,
    stop,
    close: stop,
  };
}
