// Zero-dependency RFC 8291 (aes128gcm) + RFC 8292 (ES256 VAPID) Web Push engine.
// Pure node:crypto + fetch. Zero cloud server, zero Firebase, zero third-party SDKs.
// Subscriptions and VAPID keys live exclusively in the user's local SQLite hub_meta table.
import crypto from 'node:crypto';
import net from 'node:net';
import { nowIso } from './config.mjs';
import { redactSecrets } from './runners/schema.mjs';

const VAPID_META_KEY = 'web_push_vapid_v1';
const SUBS_META_KEY = 'web_push_subscriptions_v1';
const MAX_SUBSCRIPTIONS = 16;
const MAX_PAYLOAD_BYTES = 2800;
const PUSH_TIMEOUT_MS = 8000;
const DEFAULT_SUBJECT = 'mailto:local@agent-hub.invalid';

const toB64Url = (buf) => Buffer.from(buf).toString('base64url');
const fromB64Url = (str) => Buffer.from(String(str || '').trim(), 'base64url');

function isPrivateOrLocalIp(rawIp) {
  const ip = String(rawIp || '').trim().replace(/^\[|\]$/g, '').toLowerCase();
  const ver = net.isIP(ip);
  if (ver === 4) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (ver === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80') || ip.startsWith('ff')) return true;
    if (ip.startsWith('::ffff:')) {
      const mapped = ip.slice(7);
      return net.isIP(mapped) ? isPrivateOrLocalIp(mapped) : true;
    }
    return false;
  }
  return false;
}

/**
 * Validate a browser PushSubscription endpoint strictly against SSRF.
 */
export function validatePushEndpoint(rawEndpoint) {
  if (typeof rawEndpoint !== 'string') return { ok: false, error: 'Push endpoint must be a string' };
  const trimmed = rawEndpoint.trim();
  if (!trimmed || trimmed.length > 2048 || /[\r\n\t\0]/.test(trimmed)) {
    return { ok: false, error: 'Invalid push endpoint URL' };
  }
  let u;
  try { u = new URL(trimmed); } catch { return { ok: false, error: 'Malformed push endpoint URL' }; }
  if (u.protocol !== 'https:') return { ok: false, error: 'Push endpoint must use https://' };
  if (u.username || u.password) return { ok: false, error: 'Push endpoint must not include credentials' };
  const host = u.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return { ok: false, error: 'Push endpoint cannot target a local or internal hostname' };
  }
  if (net.isIP(host.replace(/^\[|\]$/g, '')) && isPrivateOrLocalIp(host)) {
    return { ok: false, error: 'Push endpoint cannot target a private or loopback IP' };
  }
  return { ok: true, url: u.toString(), origin: u.origin, host };
}

/**
 * Generate a P-256 VAPID keypair encoded as base64url (uncompressed 65-byte pub + JWK priv).
 */
export function generateVapidKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubJwk = publicKey.export({ format: 'jwk' });
  const privJwk = privateKey.export({ format: 'jwk' });
  const x = fromB64Url(pubJwk.x);
  const y = fromB64Url(pubJwk.y);
  const rawPub = Buffer.concat([Buffer.from([0x04]), x, y]);
  return {
    publicKey: toB64Url(rawPub),
    privateJwk: privJwk,
    created_at: nowIso(),
  };
}

/**
 * Build an RFC 8292 `Authorization: vapid t=<jwt>, k=<pub>` header signed with ES256 (IEEE P1363).
 */
export function buildVapidAuthHeader({ endpoint, subject = DEFAULT_SUBJECT, publicKey, privateJwk, ttlSeconds = 12 * 3600, nowSec = Math.floor(Date.now() / 1000) }) {
  const u = new URL(endpoint);
  const header = toB64Url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = toB64Url(JSON.stringify({
    aud: u.origin,
    exp: nowSec + Math.max(60, Math.min(Number(ttlSeconds) || 43200, 24 * 3600)),
    sub: subject,
  }));
  const signingInput = `${header}.${payload}`;
  const keyObj = crypto.createPrivateKey({ key: privateJwk, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(signingInput, 'utf8'), { key: keyObj, dsaEncoding: 'ieee-p1363' });
  const jwt = `${signingInput}.${toB64Url(sig)}`;
  return `vapid t=${jwt}, k=${publicKey}`;
}

/**
 * Encrypt a Web Push payload strictly according to RFC 8291 + RFC 8188 (`aes128gcm`).
 */
export function encryptWebPushPayload({ payload, p256dh, auth, salt = null }) {
  const uaPublic = fromB64Url(p256dh);
  const authSecret = fromB64Url(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error('Invalid subscription p256dh key (expected 65-byte uncompressed P-256 point)');
  }
  if (authSecret.length !== 16) {
    throw new Error('Invalid subscription auth secret (expected 16 bytes)');
  }
  const plaintext = Buffer.isBuffer(payload) ? payload : Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload), 'utf8');
  if (plaintext.length > MAX_PAYLOAD_BYTES) {
    throw new Error(`Web Push payload exceeds ${MAX_PAYLOAD_BYTES} bytes`);
  }

  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey(); // 65 bytes uncompressed
  const ecdhSecret = ecdh.computeSecret(uaPublic); // 32 bytes
  const saltBuf = salt ? Buffer.from(salt) : crypto.randomBytes(16);
  if (saltBuf.length !== 16) throw new Error('Salt must be 16 bytes');

  // RFC 8291 Section 3.3: IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_public || as_public, L=32)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));

  // RFC 8291 Section 3.4 & RFC 8188 Section 2.2-2.3
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, saltBuf, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, saltBuf, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

  // RFC 8188 Section 2: single final record delimited with 0x02
  const padded = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  // RFC 8188 Section 2.1 header: salt (16) || rs (4 BE) || idlen (1) || keyid (65)
  const header = Buffer.alloc(16 + 4 + 1 + asPublic.length);
  saltBuf.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);

  return Buffer.concat([header, ciphertext]);
}

function readMetaJson(db, key) {
  try {
    const row = db.db.prepare('SELECT value FROM hub_meta WHERE key = ?').get(key);
    return row?.value ? JSON.parse(row.value) : null;
  } catch {
    return null;
  }
}

function writeMetaJson(db, key, val) {
  db.db.prepare('INSERT INTO hub_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key, JSON.stringify(val),
  );
}

/**
 * Local-first Web Push manager backed by hub_meta SQLite storage.
 */
export function createWebPushManager({ db, fetchImpl = null, subject = DEFAULT_SUBJECT } = {}) {
  let vapidCache = null;

  function ensureVapid() {
    if (vapidCache) return vapidCache;
    const saved = readMetaJson(db, VAPID_META_KEY);
    if (saved && typeof saved.publicKey === 'string' && saved.privateJwk && typeof saved.privateJwk === 'object') {
      vapidCache = saved;
      return vapidCache;
    }
    vapidCache = generateVapidKeys();
    writeMetaJson(db, VAPID_META_KEY, vapidCache);
    return vapidCache;
  }

  function listSubscriptions() {
    const raw = readMetaJson(db, SUBS_META_KEY);
    if (!Array.isArray(raw)) return [];
    return raw.filter((s) => s && typeof s.endpoint === 'string' && s.keys?.p256dh && s.keys?.auth);
  }

  function saveSubscriptions(list) {
    writeMetaJson(db, SUBS_META_KEY, list.slice(-MAX_SUBSCRIPTIONS));
  }

  function sanitizeSubscriptionInput(sub, label = '') {
    if (!sub || typeof sub !== 'object') throw new Error('Push subscription object is required');
    const check = validatePushEndpoint(sub.endpoint);
    if (!check.ok) throw new Error(check.error);
    const p256dh = String(sub.keys?.p256dh || '').trim();
    const auth = String(sub.keys?.auth || '').trim();
    const pubBuf = fromB64Url(p256dh);
    const authBuf = fromB64Url(auth);
    if (pubBuf.length !== 65 || pubBuf[0] !== 0x04) throw new Error('Invalid subscription p256dh key');
    if (authBuf.length !== 16) throw new Error('Invalid subscription auth secret');
    return {
      id: crypto.createHash('sha256').update(check.url).digest('hex').slice(0, 12),
      endpoint: check.url,
      host: check.host,
      keys: { p256dh, auth },
      label: String(label || '').trim().slice(0, 80) || check.host,
      created_at: nowIso(),
    };
  }

  function subscribe(sub, { label = '' } = {}) {
    ensureVapid();
    const clean = sanitizeSubscriptionInput(sub, label);
    const existing = listSubscriptions().filter((s) => s.endpoint !== clean.endpoint);
    existing.push(clean);
    saveSubscriptions(existing);
    return {
      ok: true,
      subscription: { id: clean.id, host: clean.host, label: clean.label, created_at: clean.created_at },
      count: Math.min(existing.length, MAX_SUBSCRIPTIONS),
    };
  }

  function unsubscribe(endpoint) {
    const target = String(endpoint || '').trim();
    const existing = listSubscriptions();
    const next = target ? existing.filter((s) => s.endpoint !== target && s.id !== target) : [];
    const removed = existing.length - next.length;
    if (removed > 0) saveSubscriptions(next);
    return { ok: true, removed, count: next.length };
  }

  function status() {
    const vapid = ensureVapid();
    const subs = listSubscriptions();
    return {
      enabled: subs.length > 0,
      publicKey: vapid.publicKey,
      count: subs.length,
      subscriptions: subs.map((s) => ({
        id: s.id, host: s.host, label: s.label || s.host, created_at: s.created_at || null,
      })),
    };
  }

  async function notify({ title = 'Agent Hub', body = '', tag = 'agent-hub', url = '/', ttl = 3600 } = {}) {
    const subs = listSubscriptions();
    if (!subs.length) return { ok: true, sent: 0, failed: 0, pruned: 0 };
    const vapid = ensureVapid();
    const doFetch = fetchImpl || globalThis.fetch;
    if (typeof doFetch !== 'function') return { ok: false, sent: 0, failed: subs.length, pruned: 0, error: 'fetch unavailable' };

    const safePayload = JSON.stringify({
      title: redactSecrets(String(title || 'Agent Hub')).slice(0, 120),
      body: redactSecrets(String(body || '')).replace(/\s+/g, ' ').trim().slice(0, 260),
      tag: String(tag || 'agent-hub').slice(0, 64),
      url: String(url || '/').startsWith('/') ? String(url || '/') : '/',
      at: nowIso(),
    });

    let sent = 0;
    let failed = 0;
    const expiredEndpoints = new Set();

    await Promise.all(subs.map(async (sub) => {
      try {
        const check = validatePushEndpoint(sub.endpoint);
        if (!check.ok) {
          expiredEndpoints.add(sub.endpoint);
          failed += 1;
          return;
        }
        const encrypted = encryptWebPushPayload({
          payload: safePayload,
          p256dh: sub.keys.p256dh,
          auth: sub.keys.auth,
        });
        const authHeader = buildVapidAuthHeader({
          endpoint: check.url,
          subject,
          publicKey: vapid.publicKey,
          privateJwk: vapid.privateJwk,
        });
        const res = await doFetch(check.url, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
          headers: {
            Authorization: authHeader,
            'Content-Encoding': 'aes128gcm',
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(encrypted.length),
            TTL: String(Math.max(60, Math.min(Number(ttl) || 3600, 86400))),
            Urgency: 'high',
          },
          body: encrypted,
        });
        if (res.status >= 200 && res.status < 300) {
          sent += 1;
        } else if (res.status === 404 || res.status === 410) {
          expiredEndpoints.add(sub.endpoint);
          failed += 1;
        } else {
          failed += 1;
        }
      } catch {
        failed += 1;
      }
    }));

    if (expiredEndpoints.size > 0) {
      const remaining = listSubscriptions().filter((s) => !expiredEndpoints.has(s.endpoint));
      saveSubscriptions(remaining);
    }

    return { ok: failed === 0 || sent > 0, sent, failed, pruned: expiredEndpoints.size };
  }

  return {
    status,
    publicKey: () => ensureVapid().publicKey,
    subscribe,
    unsubscribe,
    notify,
  };
}
