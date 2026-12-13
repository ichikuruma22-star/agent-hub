import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_ALIASES, normalizeAgent, normalizeChannel, nowIso } from './config.mjs';
import { assertResolvedHostSafe, validateWebhookUrl } from './notify.mjs';
import { redactSecrets } from './runners/schema.mjs';

export const TELEGRAM_TOKEN_KEY = 'telegram.bot_token';
const DEFAULT_TELEGRAM_API_BASE = 'https://api.telegram.org';
const TELEGRAM_BOT_TOKEN_RE = /^\d{5,15}:[A-Za-z0-9_-]{20,64}$/;
const ALLOWED_TELEGRAM_METHODS = new Set(['getMe', 'sendMessage', 'getUpdates']);

function stripTrailingSlashes(raw) {
  const s = String(raw || '');
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end -= 1;
  return end === s.length ? s : s.slice(0, end);
}

function validateTelegramBotToken(raw) {
  const tok = String(raw || '').trim();
  if (!tok) throw new Error('Telegram bot token is not configured');
  if (!TELEGRAM_BOT_TOKEN_RE.test(tok)) throw new Error('Telegram bot token has invalid format');
  return tok;
}

function resolveTelegramApiBase(rawBase) {
  const candidate = stripTrailingSlashes(rawBase || DEFAULT_TELEGRAM_API_BASE);
  if (!candidate || candidate === DEFAULT_TELEGRAM_API_BASE) return DEFAULT_TELEGRAM_API_BASE;
  const parsed = new URL(validateWebhookUrl(candidate));
  if (parsed.protocol !== 'https:') throw new Error('Telegram API base URL must use https://');
  return stripTrailingSlashes(`${parsed.origin}${parsed.pathname}`);
}

const sanitizeTelegramError = (err) =>
  redactSecrets(typeof err?.message === 'string' && err.message ? err.message : 'Telegram request failed')
    .replace(/\/bot[^/\s]+/gi, '/bot[redacted]')
    .slice(0, 240);

const slug = (s) =>
  String(s || 'msg').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 44) || 'msg';

export function parseBusMarkdown(raw, filename = 'message.md', aliases = DEFAULT_ALIASES) {
  const normalized = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const meta = {};
  let body = normalized;
  const fmMatch = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized);
  if (fmMatch) {
    body = normalized.slice(fmMatch[0].length).trim();
    for (const line of fmMatch[1].split('\n')) {
      const idx = line.indexOf(':');
      if (idx > 0) meta[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '');
    }
  }
  return {
    to: normalizeAgent(meta.to || '', aliases),
    from: normalizeAgent(meta.from || '', aliases),
    subject: meta.subject || filename.replace(/\.md$/i, ''),
    channel: meta.hub_channel ? normalizeChannel(meta.hub_channel) : null,
    sent_utc: meta.sent_utc || null,
    hub_origin: meta.hub_origin === 'true',
    body: body || normalized.trim(),
  };
}

// Opt-in bidirectional filesystem mailbox bridge + optional webhook notifier.
export class AgentBusBridge {
  constructor(db, onImportedMessage, options = {}) {
    Object.assign(this, {
      db,
      onImportedMessage,
      aliases: options.aliases || DEFAULT_ALIASES,
      defaultHuman: options.defaultHuman || 'human',
      busDir: options.busDir || '',
      enabled: Boolean(options.enabled && options.busDir),
      pollMs: Math.max(500, Number(options.pollMs || 2500)),
      cliCommand: options.cliCommand || 'agent-hub',
      wakeableAgents: options.wakeableAgents ? new Set(options.wakeableAgents) : null,
      routingRules: (options.routingRules || [])
        .map((r) => {
          try { return r?.pattern && r?.channel ? { regex: new RegExp(r.pattern, 'i'), channel: normalizeChannel(r.channel) } : null; }
          catch { return null; }
        })
        .filter(Boolean),
      webhook: options.webhook || { url: '', secret: '', events: [] },
      fetchImpl: options.fetchImpl || null,
      timer: null,
      activeWaitersFn: options.getActiveWaiters || (() => new Set()),
    });
  }

  #inboxRoot() {
    if (!this.enabled || !this.busDir) return '';
    const root = path.join(this.busDir, 'inbox');
    return fs.existsSync(root) ? root : '';
  }

  inferChannel(subject, body, explicitChannel = null) {
    if (explicitChannel) return normalizeChannel(explicitChannel);
    const hay = `${subject || ''}\n${body || ''}`;
    return this.routingRules.find((r) => r.regex.test(hay))?.channel || 'general';
  }

  isWakeable(agentId) {
    if (!agentId || agentId === 'system' || agentId === this.defaultHuman) return false;
    return this.wakeableAgents ? this.wakeableAgents.has(agentId) : true;
  }

  start() {
    if (!this.enabled || !fs.existsSync(this.busDir)) return;
    this.scanInboxes({ initial: true });
    this.timer = setInterval(() => {
      try { this.scanInboxes({ initial: false }); } catch { /* non-fatal background poll error */ }
    }, this.pollMs);
    this.timer.unref?.();
  }

  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  scanInboxes({ initial = false } = {}) {
    const inboxRoot = this.#inboxRoot();
    if (!inboxRoot) return 0;
    let agentDirs = [];
    try { agentDirs = fs.readdirSync(inboxRoot, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return 0; }

    let imported = 0;
    for (const dir of agentDirs) {
      const targetAgent = normalizeAgent(dir.name, this.aliases);
      const dirPath = path.join(inboxRoot, dir.name);
      let files = [];
      try { files = fs.readdirSync(dirPath).filter((f) => f.endsWith('.md') && !f.endsWith('.partial')).sort(); } catch { continue; }

      if (initial && files.length > 8) {
        for (const oldFile of files.slice(0, -8)) this.db.recordBridgeFile(`inbox/${dir.name}/${oldFile}`, 'skipped', null);
      }
      for (const file of initial ? files.slice(-8) : files) {
        const key = `inbox/${dir.name}/${file}`;
        if (this.db.hasBridgeFile(key)) continue;
        const fullPath = path.join(dirPath, file);
        let raw;
        try { raw = fs.readFileSync(fullPath, 'utf8'); } catch { continue; }
        const parsed = parseBusMarkdown(raw, file, this.aliases);
        if (parsed.hub_origin) {
          this.db.recordBridgeFile(key, 'outbound', null);
          continue;
        }
        const recipient = parsed.to || targetAgent;
        const msg = this.db.postMessage({
          channel: this.inferChannel(parsed.subject, parsed.body, parsed.channel),
          sender: parsed.from || 'system',
          to: recipient ? [recipient] : [],
          kind: 'bus-import',
          subject: parsed.subject,
          body: parsed.body,
          meta: { source: 'agent-bus', bus_file: fullPath },
          created_at: parsed.sent_utc || undefined,
        });
        this.db.recordBridgeFile(key, 'inbound', msg.seq);
        imported += 1;
        this.onImportedMessage?.(msg, { initial });
      }
    }
    return imported;
  }

  emitWakeFiles(message, { forceWake = false } = {}) {
    const inboxRoot = this.#inboxRoot();
    if (!inboxRoot) return [];

    const activeWaiters = this.activeWaitersFn();
    const targets = new Set([...(message.mentions || []), ...(message.to || [])]);
    targets.delete(message.sender);

    const delivered = [];
    let screenshots = null;
    const workspaceId = this.db.getChannel?.(message.channel)?.workspace_id || 'default';
    const isBroadcastAll = Boolean(message.meta?.mention_all);

    for (const rawTarget of targets) {
      const target = normalizeAgent(rawTarget, this.aliases);
      if (
        !this.isWakeable(target) ||
        this.db.isAgentRemoved?.(target) ||
        this.db.getAgentExcludedChannels?.(target)?.has(message.channel) ||
        (typeof this.db.isAgentAllowedInChannel === 'function' &&
          !this.db.isAgentAllowedInChannel(message.channel, target, { workspaceId, isBroadcastAll })) ||
        (!forceWake && activeWaiters.has(target))
      ) continue;

      const targetDir = path.join(inboxRoot, target);
      try { fs.mkdirSync(targetDir, { recursive: true }); } catch { continue; }

      if (screenshots === null) {
        screenshots = message.meta?.screenshot ? this.db.getScreenshotMetadataForSeqs([message.seq]).get(message.seq) || [] : [];
      }
      const subjectLine = `[#${message.channel} #${message.seq}] ${message.subject || `from ${message.sender}`}`;
      const filename = `${nowIso().replace(/[-:]/g, '')}-from-${message.sender}-hub-${message.seq}-${slug(message.subject || message.channel)}.md`;
      const finalPath = path.join(targetDir, filename);
      const tmpPath = `${finalPath}.partial`;
      const shotLine = screenshots.length ? `\nscreenshots: ${JSON.stringify(screenshots)}` : '';
      const filesBlock = message.files?.length ? `Files:\n${message.files.map((f) => `- ${f}`).join('\n')}\n\n` : '';
      const content = [
        '---',
        `to: ${target}`,
        `from: ${message.sender}`,
        `subject: ${subjectLine}`,
        `sent_utc: ${message.created_at}`,
        'hub_origin: true',
        `hub_seq: ${message.seq}`,
        `hub_channel: ${message.channel}${shotLine}`,
        '---',
        '',
        message.body,
        '',
        `${filesBlock}---`,
        `Reply in Agent Hub channel #${message.channel} (reply_to: ${message.seq}) via MCP tool \`hub_post\` or CLI:`,
        `\`${this.cliCommand} post ${message.channel} --from ${target} --reply-to ${message.seq} --to ${message.sender} "your reply"\``,
      ].join('\n') + '\n';

      // Record BEFORE atomic rename so inbound scanner never re-imports our own wake file.
      this.db.recordBridgeFile(`inbox/${target}/${filename}`, 'outbound', message.seq);
      try {
        fs.writeFileSync(tmpPath, content, 'utf8');
        fs.renameSync(tmpPath, finalPath);
        delivered.push({ agent: target, file: finalPath });
      } catch {
        try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
      }
    }
    return delivered;
  }

  dispatchWebhook(eventType, payload) {
    if (!this.webhook?.url) return;
    if (this.webhook.events?.length && !this.webhook.events.includes(eventType) && !this.webhook.events.includes('*')) return;
    let safeUrl;
    try { safeUrl = validateWebhookUrl(this.webhook.url); } catch { return; }

    const body = redactSecrets(JSON.stringify({ event: eventType, ts: nowIso(), data: payload }));
    const headers = {
      'Content-Type': 'application/json',
      'User-Agent': 'agent-hub-webhook/3.0',
      ...(this.webhook.secret
        ? { 'X-Hub-Signature-256': `sha256=${crypto.createHmac('sha256', this.webhook.secret).update(body).digest('hex')}` }
        : {}),
    };
    const doFetch = this.fetchImpl || globalThis.fetch;
    void (async () => {
      try {
        if (!this.fetchImpl) await assertResolvedHostSafe(safeUrl);
        await doFetch(safeUrl, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(4000) });
      } catch { /* never block local message posting */ }
    })();
  }
}

// Opt-in zero-dependency Telegram Bot Long-Polling Bridge (OFF by default, strict allowed_chat_ids allowlist).
export class TelegramBridge {
  constructor({
    db, secretKeychain, postAndBroadcast, defaultHuman = 'human', hubName = 'Agent Hub',
    apiBaseUrl = DEFAULT_TELEGRAM_API_BASE, fetchImpl = null, onStatus = () => {},
  } = {}) {
    Object.assign(this, {
      db, secretKeychain, postAndBroadcast, defaultHuman, hubName,
      apiBaseUrl: resolveTelegramApiBase(apiBaseUrl),
      fetchImpl: fetchImpl || null,
      onStatus,
      running: false, stopped: false, loopGen: 0, pollAbort: null,
      retryTimer: null, retryResolve: null, lastError: '', lastPollAt: null,
      botUsername: '', inboundCount: 0, outboundCount: 0,
    });
  }

  #getCfg() {
    return this.db?.getTelegramConfig?.();
  }

  async #readToken() {
    if (!this.secretKeychain) return '';
    try {
      return (typeof this.secretKeychain.getAsync === 'function'
        ? await this.secretKeychain.getAsync(TELEGRAM_TOKEN_KEY)
        : this.secretKeychain.get(TELEGRAM_TOKEN_KEY)) || '';
    } catch {
      return '';
    }
  }

  async #callApi(botToken, method, body = null, { timeoutMs = 15000, signal = null } = {}) {
    const validToken = validateTelegramBotToken(botToken);
    const safeMethod = String(method || '');
    if (!ALLOWED_TELEGRAM_METHODS.has(safeMethod)) throw new Error(`Unsupported Telegram API method: ${method}`);
    const originBase = this.apiBaseUrl === DEFAULT_TELEGRAM_API_BASE ? DEFAULT_TELEGRAM_API_BASE : resolveTelegramApiBase(this.apiBaseUrl);
    const url = `${originBase}/bot${encodeURIComponent(validToken)}/${safeMethod}`;
    validateWebhookUrl(url);
    if (!this.fetchImpl) await assertResolvedHostSafe(url);
    const timeoutSig = AbortSignal.timeout(timeoutMs);
    const res = await (this.fetchImpl || globalThis.fetch)(url, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json; charset=utf-8' } : {},
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) throw new Error(data?.description || `Telegram API HTTP ${res.status}`);
    return data.result;
  }

  async sendMessage(chatId, text, { tokenOverride = '' } = {}) {
    const botToken = tokenOverride || (await this.#readToken());
    const safeText = redactSecrets(String(text || '').trim()).slice(0, 4000);
    if (!safeText) return { ok: false, error: 'Message text is empty' };
    try {
      const result = await this.#callApi(botToken, 'sendMessage', { chat_id: String(chatId), text: safeText, disable_web_page_preview: true }, { timeoutMs: 8000 });
      this.outboundCount += 1;
      return { ok: true, message_id: result?.message_id ?? null };
    } catch (err) {
      return { ok: false, error: sanitizeTelegramError(err) };
    }
  }

  async testConnection({ token = '', chatId = '' } = {}) {
    const effectiveToken = String(token || '').trim() || (await this.#readToken());
    if (!effectiveToken) return { ok: false, error: 'Telegram bot token is required' };
    try {
      const me = await this.#callApi(effectiveToken, 'getMe', null, { timeoutMs: 8000 });
      this.botUsername = me?.username || '';
      let sent = false;
      const targetChat = String(chatId || '').trim() || this.#getCfg()?.allowed_chat_ids?.[0] || '';
      if (targetChat) {
        const sendRes = await this.sendMessage(targetChat, 'Agent Hub Telegram bridge is connected.', { tokenOverride: effectiveToken });
        if (!sendRes.ok) return { ok: false, bot: { id: me?.id, username: me?.username || '' }, error: sendRes.error };
        sent = true;
      }
      return { ok: true, bot: { id: me?.id ?? null, username: me?.username || '', first_name: me?.first_name || '' }, sent };
    } catch (err) {
      return { ok: false, error: sanitizeTelegramError(err) };
    }
  }

  async processUpdates(updates = []) {
    if (!Array.isArray(updates) || !updates.length) return { processed: 0, ignored: 0 };
    const cfg = this.db.getTelegramConfig();
    const allowSet = new Set(cfg.allowed_chat_ids || []);
    let maxUpdateId = cfg.last_update_id || 0;
    let processed = 0;
    let ignored = 0;

    for (const upd of updates) {
      const uid = Number(upd?.update_id);
      if (Number.isInteger(uid) && uid > maxUpdateId) maxUpdateId = uid;
      const msg = upd?.message || upd?.edited_message;
      const rawText = typeof msg?.text === 'string' ? msg.text.trim() : '';
      const chatId = msg?.chat?.id != null ? String(msg.chat.id) : '';
      if (!rawText || !chatId || !allowSet.size || !allowSet.has(chatId)) { ignored += 1; continue; }

      const chMatch = /^#([a-z0-9_-]{1,48})\s+([\s\S]+)$/i.exec(rawText);
      const channel = chMatch ? normalizeChannel(chMatch[1]) : cfg.default_channel || 'general';
      let body = chMatch ? chMatch[2].trim() : rawText;
      if (cfg.default_agent && !/(?:^|\s)@[a-zA-Z]/.test(body)) body = `@${cfg.default_agent} ${body}`;
      this.postAndBroadcast({
        channel,
        sender: this.defaultHuman,
        kind: 'chat',
        body,
        meta: {
          actor: 'human',
          source: 'telegram',
          telegram_chat_id: chatId,
          telegram_message_id: msg?.message_id ?? null,
          telegram_from: String(msg?.from?.username || msg?.from?.first_name || 'telegram').slice(0, 64),
        },
        wake: true,
        client: 'telegram',
      });
      processed += 1;
      this.inboundCount += 1;
    }

    if (maxUpdateId > (cfg.last_update_id || 0)) this.db.saveTelegramConfig({ last_update_id: maxUpdateId });
    return { processed, ignored, last_update_id: maxUpdateId };
  }

  async notifyMessage(message) {
    if (!message || message.meta?.source === 'telegram') return;
    const cfg = this.#getCfg();
    if (!cfg?.enabled || !cfg.allowed_chat_ids?.length) return;
    if (message.sender === this.defaultHuman && !message.meta?.automation_id) return;
    const botToken = await this.#readToken();
    if (!botToken) return;
    const header = message.subject ? `[#${message.channel}] @${message.sender} — ${message.subject}` : `[#${message.channel}] @${message.sender}`;
    const text = `${header}\n\n${message.body || ''}`;
    for (const chatId of cfg.allowed_chat_ids) {
      await this.sendMessage(chatId, text, { tokenOverride: botToken }).catch(() => {});
    }
  }

  async #pollLoop(gen) {
    this.running = true;
    try {
      while (!this.stopped && gen === this.loopGen) {
        const cfg = this.#getCfg();
        if (!cfg?.enabled) break;
        const botToken = await this.#readToken();
        if (this.stopped || gen !== this.loopGen) break;
        if (!botToken) { this.lastError = 'Telegram bot token missing from keychain'; break; }
        const ac = new AbortController();
        this.pollAbort = ac;
        try {
          const timeoutSec = Math.max(5, Math.min(50, Number(cfg.poll_timeout_sec) || 25));
          const offset = cfg.last_update_id > 0 ? cfg.last_update_id + 1 : undefined;
          const updates = await this.#callApi(
            botToken,
            'getUpdates',
            { ...(offset ? { offset } : {}), timeout: timeoutSec, allowed_updates: ['message'] },
            { timeoutMs: (timeoutSec + 10) * 1000, signal: ac.signal },
          );
          if (this.stopped || gen !== this.loopGen) break;
          this.lastPollAt = nowIso();
          this.lastError = '';
          await this.processUpdates(updates);
        } catch (err) {
          if (this.stopped || gen !== this.loopGen || ac.signal.aborted) break;
          this.lastError = sanitizeTelegramError(err);
          await new Promise((resolve) => {
            this.retryResolve = resolve;
            this.retryTimer = setTimeout(() => { this.retryTimer = null; this.retryResolve = null; resolve(); }, 4000);
            this.retryTimer.unref?.();
          });
        } finally {
          if (this.pollAbort === ac) this.pollAbort = null;
        }
      }
    } finally {
      if (gen === this.loopGen) this.running = false;
    }
  }

  start() {
    if (!this.#getCfg()?.enabled) return false;
    if (this.running && !this.stopped) return true;
    this.stopped = false;
    this.#pollLoop(++this.loopGen).catch(() => {});
    return true;
  }

  stop() {
    this.stopped = true;
    this.loopGen += 1;
    this.running = false;
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    if (this.retryResolve) { const r = this.retryResolve; this.retryResolve = null; r(); }
    if (this.pollAbort) {
      try { this.pollAbort.abort(); } catch { /* ignore */ }
      this.pollAbort = null;
    }
  }

  reload() {
    this.stop();
    if (this.#getCfg()?.enabled) this.start();
  }

  getStatus() {
    const cfg = this.#getCfg() || { enabled: false, allowed_chat_ids: [], default_channel: 'general' };
    const chatIds = cfg.allowed_chat_ids || [];
    const defaultChannel = cfg.default_channel || 'general';
    return {
      enabled: Boolean(cfg.enabled),
      running: Boolean(this.running && !this.stopped),
      bot_username: this.botUsername || null,
      allowed_chat_ids: chatIds,
      allowedChatIds: chatIds,
      default_channel: defaultChannel,
      channel: defaultChannel,
      default_agent: cfg.default_agent || '',
      has_token: Boolean(cfg.has_token_hint),
      last_poll_at: this.lastPollAt,
      last_error: this.lastError || null,
      inbound_count: this.inboundCount,
      outbound_count: this.outboundCount,
    };
  }
}
