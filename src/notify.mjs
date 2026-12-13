// Opt-in push webhooks (OFF by default, zero deps): ntfy, Discord, Slack, Telegram, Generic JSON.
// Enforces SSRF URL guards, DNS-rebinding IP pinning, 5s timeout, and secret redaction.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { statusError } from './db.mjs';
import { redactSecrets } from './runners/schema.mjs';

export const WEBHOOK_KINDS = Object.freeze(['ntfy', 'discord', 'slack', 'telegram', 'generic']);
export const WEBHOOK_EVENTS = Object.freeze(['proposal', 'blocked', 'budget', 'mention']);
export const WEBHOOK_TOKEN_KEY = 'webhook.token';

const WEBHOOK_TIMEOUT_MS = 5000;
const JSON_CONTENT_HEADER = Object.freeze({ 'Content-Type': 'application/json; charset=utf-8' });
const HOST_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789.-:';
const IP_ALPHABET = '0123456789abcdef.:';
const URL_PATH_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~:/?#[]@!$&'()*+,;=%";
const TOKEN_ALPHABET = '!"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~';
const BLOCKED_HOSTNAMES = new Set(['metadata.google.internal', 'metadata', 'instance-data', 'metadata.aws.internal']);
const DISCORD_COLORS = { proposal: 0x3b9eff, blocked: 0xe06c4b, budget: 0xd49b35, mention: 0x2eb886, test: 0x3b9eff };

const normalizeHost = (raw) => String(raw || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
const redactWebhookStr = (s) => redactSecrets(String(s || '')).replace(/\/bot[^/\s"]+/gi, '/bot[redacted]');

function stripTrailingSlashes(raw) {
  const s = String(raw || '');
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end -= 1;
  return end === s.length ? s : s.slice(0, end);
}

function rebuildFromAlphabet(raw, alphabet, maxLen = 1024) {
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

function sanitizeWebhookToken(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const cleaned = rebuildFromAlphabet(s, TOKEN_ALPHABET, 512);
  if (cleaned === null) throw statusError(400, 'Webhook token contains invalid control characters or exceeds length limit');
  return cleaned;
}

function sanitizeHeaderValue(raw, maxLen = 512) {
  const capped = String(raw || '').replace(/[\r\n\0]+/g, ' ').trim().slice(0, maxLen);
  let out = '';
  for (let i = 0; i < capped.length; i++) {
    const code = capped.charCodeAt(i);
    if (code >= 0x20 && code <= 0x7e) out += String.fromCharCode(code & 0x7f);
  }
  return out;
}

function copyUtf8PayloadBuffer(rawPayload) {
  const src = Buffer.from(String(rawPayload || ''), 'utf8');
  const out = Buffer.alloc(src.length);
  for (let i = 0; i < src.length; i++) out[i] = src[i] & 0xff;
  return out;
}

export function isLoopbackHostname(rawHost) {
  const h = normalizeHost(rawHost);
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

function isPrivateIpv4(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = p;
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || (b === 0 && c === 0))) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

export function isPrivateOrReservedIp(rawIp) {
  const ip = normalizeHost(rawIp).split('%')[0];
  const ipVer = net.isIP(ip);
  if (ipVer === 4) return isPrivateIpv4(ip);
  if (ipVer !== 6) return false;
  if (ip === '::' || ip === '::1') return true;
  const mappedDotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mappedDotted) return isPrivateIpv4(mappedDotted[1]);
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (mappedHex) {
    const [hi, lo] = [parseInt(mappedHex[1], 16), parseInt(mappedHex[2], 16)];
    return isPrivateIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
  }
  const first = parseInt(ip.split(':')[0] || '0', 16);
  return !Number.isFinite(first) || (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00 || (first & 0xffc0) === 0xfec0;
}

export function validateWebhookUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) throw statusError(400, 'Webhook URL is required');
  if (s.length > 1000 || /[\r\n\0\s]/.test(s)) throw statusError(400, 'Webhook URL contains invalid characters or exceeds length limit');
  let parsed;
  try { parsed = new URL(s); } catch { throw statusError(400, 'Invalid webhook URL'); }
  const proto = parsed.protocol.toLowerCase();
  if (proto !== 'https:' && proto !== 'http:') {
    throw statusError(400, 'Webhook URL must use https:// (or http://localhost / http://127.0.0.1 for local testing)');
  }
  const host = normalizeHost(parsed.hostname);
  if (!host) throw statusError(400, 'Webhook URL must include a hostname');
  const loopback = isLoopbackHostname(host);
  if (proto === 'http:' && !loopback) {
    throw statusError(400, 'Plain http:// webhook URLs are only allowed for localhost / 127.0.0.1; use https://');
  }
  if (!loopback) {
    if (BLOCKED_HOSTNAMES.has(host) || host.endsWith('.internal') || host.endsWith('.local')) {
      throw statusError(400, `Webhook host '${host}' is blocked by SSRF guard`);
    }
    if (net.isIP(host) && isPrivateOrReservedIp(host)) {
      throw statusError(400, `Webhook IP '${host}' is private or link-local and blocked by SSRF guard`);
    }
  }
  return parsed.toString();
}

function parseValidatedWebhookTarget(rawUrl) {
  const parsed = new URL(validateWebhookUrl(rawUrl));
  if (parsed.username || parsed.password) throw statusError(400, 'Webhook URL must not include embedded credentials');
  const protocol = parsed.protocol === 'https:' ? 'https:' : 'http:';
  const safeHost = rebuildFromAlphabet(normalizeHost(parsed.hostname), HOST_ALPHABET, 255);
  if (!safeHost) throw statusError(400, 'Webhook URL contains invalid hostname characters');
  const port = parsed.port ? Number.parseInt(parsed.port, 10) : protocol === 'https:' ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw statusError(400, 'Webhook URL contains invalid port');
  const safePath = rebuildFromAlphabet(`${parsed.pathname || '/'}${parsed.search || ''}`, URL_PATH_ALPHABET, 1024);
  if (!safePath || !safePath.startsWith('/')) throw statusError(400, 'Webhook URL contains invalid path or query characters');
  const isDefaultPort = (protocol === 'https:' && port === 443) || (protocol === 'http:' && port === 80);
  const hostHeader = `${safeHost.includes(':') ? `[${safeHost}]` : safeHost}${isDefaultPort ? '' : `:${port}`}`;
  return { protocol, hostname: safeHost, port, path: safePath, hostHeader, href: `${protocol}//${hostHeader}${safePath}` };
}

export function validateWebhookConfigInput(input = {}, existing = {}, { hasStoredToken = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw statusError(400, 'Webhook configuration must be an object');
  const enabled = input.enabled !== undefined ? Boolean(input.enabled) : Boolean(existing.enabled);
  const rawKind = input.kind !== undefined ? String(input.kind || '').trim().toLowerCase() : existing.kind || 'ntfy';
  if (!WEBHOOK_KINDS.includes(rawKind)) throw statusError(400, `kind must be one of: ${WEBHOOK_KINDS.join(', ')}`);

  let url = String(input.url !== undefined ? input.url || '' : existing.url || '').trim();
  const chatId = String(input.chat_id !== undefined ? input.chat_id || '' : existing.chat_id || '').trim();
  if (chatId && !/^-?[a-zA-Z0-9_@.-]{1,64}$/.test(chatId)) {
    throw statusError(400, 'chat_id must be 1-64 alphanumeric, _, -, @, or . characters');
  }
  let events = Array.isArray(existing.events) ? existing.events : [...WEBHOOK_EVENTS];
  if (input.events !== undefined) {
    if (!Array.isArray(input.events)) throw statusError(400, 'events must be an array');
    events = [...new Set(input.events.map((e) => String(e || '').trim().toLowerCase()).filter((e) => WEBHOOK_EVENTS.includes(e)))];
  }

  const clearToken = input.clear_token === true || input.token === null;
  const nextToken = (typeof input.token === 'string' ? input.token.trim() : '') || null;
  if (rawKind === 'telegram' && !url && enabled && !clearToken && (nextToken || hasStoredToken)) url = 'https://api.telegram.org';
  if (url) url = validateWebhookUrl(url);
  else if (enabled) throw statusError(400, 'Webhook URL is required when push webhooks are enabled');
  if (enabled && rawKind === 'telegram' && !chatId) throw statusError(400, 'Telegram webhooks require chat_id');

  return { config: { enabled, kind: rawKind, url, chat_id: chatId, events }, nextToken, clearToken };
}

function buildProviderRequest({ kind, url, token = '', chat_id = '', event, title, body, hubName, details = {} }) {
  const safeTitle = redactSecrets(String(title || `Agent Hub · ${event}`)).slice(0, 200);
  const safeBody = redactSecrets(String(body || '')).slice(0, 2000);
  const ts = new Date().toISOString();
  const hub = hubName || 'Agent Hub';

  if (kind === 'ntfy') {
    return {
      targetUrl: url,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        Title: safeTitle.replace(/[\r\n]+/g, ' '),
        Priority: event === 'budget' || event === 'blocked' ? 'high' : 'default',
        Tags: `agent-hub,${event}`,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      payload: safeBody || safeTitle,
    };
  }
  if (kind === 'discord') {
    return {
      targetUrl: url,
      headers: JSON_CONTENT_HEADER,
      payload: JSON.stringify({
        username: hub,
        embeds: [{ title: safeTitle, description: safeBody || safeTitle, color: DISCORD_COLORS[event] ?? 0x3b9eff, timestamp: ts, footer: { text: `${hub} · ${event}` } }],
      }),
    };
  }
  if (kind === 'slack') {
    return { targetUrl: url, headers: JSON_CONTENT_HEADER, payload: JSON.stringify({ text: `*${safeTitle}*\n${safeBody}`.trim() }) };
  }
  if (kind === 'telegram') {
    let targetUrl = url || 'https://api.telegram.org';
    if (!/\/sendMessage\/?$/i.test(new URL(targetUrl).pathname)) {
      if (!token) throw statusError(400, 'Telegram bot token is required unless full sendMessage URL is supplied');
      targetUrl = `${stripTrailingSlashes(targetUrl)}/bot${encodeURIComponent(token)}/sendMessage`;
    }
    return { targetUrl, headers: JSON_CONTENT_HEADER, payload: JSON.stringify({ chat_id, text: `${safeTitle}\n\n${safeBody}`.trim(), disable_web_page_preview: true }) };
  }

  let safeDetails = details;
  if (details && typeof details === 'object') {
    try { safeDetails = JSON.parse(redactWebhookStr(JSON.stringify(details))); } catch { safeDetails = {}; }
  }
  return {
    targetUrl: url,
    headers: { ...JSON_CONTENT_HEADER, ...(token ? { Authorization: `Bearer ${token}`, 'X-Hub-Webhook-Token': token } : {}) },
    payload: JSON.stringify({ event, hub_name: hub, title: safeTitle, body: safeBody, timestamp: ts, details: safeDetails }),
  };
}

export async function assertResolvedHostSafe(rawUrl) {
  const host = normalizeHost(new URL(rawUrl).hostname);
  if (isLoopbackHostname(host)) return host === '::1' ? { address: '::1', family: 6 } : { address: '127.0.0.1', family: 4 };
  const ipVer = net.isIP(host);
  if (ipVer) {
    if (isPrivateOrReservedIp(host)) throw statusError(400, `Webhook IP '${host}' is private or link-local and blocked by SSRF guard`);
    const safeIp = rebuildFromAlphabet(host, IP_ALPHABET, 64);
    if (!safeIp) throw statusError(400, 'Webhook IP address is invalid');
    return { address: safeIp, family: ipVer };
  }
  const records = await dns.promises.lookup(host, { all: true });
  if (!Array.isArray(records) || !records.length) throw statusError(400, `Webhook host '${host}' could not be resolved`);
  let chosen = null;
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw statusError(400, `Webhook host '${host}' resolved to private/link-local IP and was blocked by SSRF guard`);
    }
    if (!chosen) {
      const safeAddr = rebuildFromAlphabet(String(rec.address || '').toLowerCase(), IP_ALPHABET, 64);
      if (safeAddr && net.isIP(safeAddr)) chosen = { address: safeAddr, family: rec.family === 6 ? 6 : 4 };
    }
  }
  if (!chosen) throw statusError(400, `Webhook host '${host}' returned no usable public IP`);
  return chosen;
}

function sendPinnedWebhookHttpRequest(target, resolved, headers, bodyBuf) {
  return new Promise((resolve, reject) => {
    const lib = target.protocol === 'https:' ? https : http;
    const makeTimeout = () => Object.assign(new Error('Webhook request timed out after 5s'), { name: 'TimeoutError' });
    let timedOut = false;
    const req = lib.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.path,
        method: 'POST',
        headers: { ...headers, Host: target.hostHeader, Connection: 'close', 'Content-Length': String(bodyBuf.length) },
        agent: false,
        lookup: (_host, _opts, cb) => cb(null, resolved.address, resolved.family),
        ...(target.protocol === 'https:' && !net.isIP(target.hostname) ? { servername: target.hostname } : {}),
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode || 0 }));
        res.on('error', reject);
      },
    );
    req.setTimeout(WEBHOOK_TIMEOUT_MS, () => { timedOut = true; req.destroy(makeTimeout()); });
    req.on('error', (err) => reject(timedOut ? makeTimeout() : err));
    req.write(bodyBuf);
    req.end();
  });
}

export async function sendWebhookNotification({ config, token = '', event = 'test', title = '', body = '', hubName = 'Agent Hub', details = {}, fetchImpl = null } = {}) {
  const kind = String(config?.kind || 'ntfy').toLowerCase();
  if (!WEBHOOK_KINDS.includes(kind)) throw statusError(400, `Unsupported webhook kind '${kind}'`);
  const validatedUrl = validateWebhookUrl(config?.url || (kind === 'telegram' ? 'https://api.telegram.org' : ''));
  if (kind === 'telegram' && !config?.chat_id) throw statusError(400, 'Telegram webhooks require chat_id');

  const { targetUrl, headers, payload } = buildProviderRequest({
    kind, url: validatedUrl, token: sanitizeWebhookToken(token), chat_id: config?.chat_id || '', event, title, body, hubName, details,
  });

  // Re-validate final URL, sanitize headers/payload, and enforce DNS-rebinding IP pinning.
  const safeTarget = parseValidatedWebhookTarget(targetUrl);
  const safeHeaders = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (/^[A-Za-z0-9-]+$/.test(k)) safeHeaders[k] = sanitizeHeaderValue(v, 1024);
  }
  const bodyBuf = copyUtf8PayloadBuffer(payload);

  try {
    let status = 0;
    if (fetchImpl) {
      const res = await fetchImpl(safeTarget.href, {
        method: 'POST', headers: safeHeaders, body: bodyBuf.toString('utf8'), redirect: 'error', signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      status = Number(res.status || 0);
    } else {
      const resolved = await assertResolvedHostSafe(safeTarget.href);
      status = (await sendPinnedWebhookHttpRequest(safeTarget, resolved, safeHeaders, bodyBuf)).status;
    }
    if (status >= 300 && status < 400) return { ok: false, kind, status, error: 'Webhook redirects are blocked by SSRF guard' };
    if (status < 200 || status >= 300) return { ok: false, kind, status, error: `Webhook endpoint returned HTTP ${status}` };
    return { ok: true, kind, status, delivered: true };
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    const rawMsg = typeof err?.message === 'string' && err.message ? err.message : 'Webhook request failed';
    return { ok: false, kind, status: 0, error: isTimeout ? 'Webhook request timed out after 5s' : redactWebhookStr(rawMsg).slice(0, 240) };
  }
}
