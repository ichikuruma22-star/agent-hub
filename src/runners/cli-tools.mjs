// Live CLI model discovery and official CLI self-update helpers for built-in managed providers.
// Strictly invokes official binaries with shell: false, bounded capture, secret redaction, and safe parsing.
import { spawn } from 'node:child_process';
import { buildChildEnv, killTree, resolveCommand } from './env.mjs';
import { acpPresetById } from './presets.mjs';
import { PROVIDERS, redactSecrets } from './schema.mjs';

const MODEL_ID_RE = /^[A-Za-z0-9._:/@\-[\]]{1,120}$/;
const ANSI_RE = /\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)|\x1B\[[0-9;?]*[ -/]*[@-~]/g;
const VALID_EFFORTS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const BINARY_CACHE_TTL_MS = 60_000;
const presetBinaryCache = new Map();

const toolSpec = ([id, label, updateNote, opts = {}]) => [
  id,
  Object.freeze({
    id, label,
    updateArgs: opts.updateArgs ? Object.freeze(opts.updateArgs) : null,
    modelsArgs: opts.modelsArgs ? Object.freeze(opts.modelsArgs) : null,
    ...(opts.modelsMode ? { modelsMode: opts.modelsMode } : {}),
    updateNote,
  }),
];

export const CLI_TOOL_SPECS = Object.freeze(
  Object.fromEntries(
    [
      ['claude', 'Claude Code', 'Runs `claude update` (official Claude Code updater).', { updateArgs: ['update'] }],
      ['codex', 'Codex CLI', 'Runs `codex update` (official Codex CLI updater) and queries live models, efforts & speed tiers via `codex app-server`.', { updateArgs: ['update'], modelsArgs: ['app-server', '--stdio'], modelsMode: 'codex-app-server' }],
      ['antigravity', 'Antigravity CLI (agy)', 'Runs `agy update` (official Antigravity CLI updater) and queries `agy models` live.', { updateArgs: ['update'], modelsArgs: ['models'] }],
      ['omp', 'Oh My Pi (omp)', 'Update via your package manager.'],
      ['grok', 'Grok CLI', 'Update via your package manager; live models discovered via `grok models`.', { modelsArgs: ['models'] }],
      ['opencode', 'OpenCode', 'Update via your package manager; live models discovered via `opencode models`.', { modelsArgs: ['models'] }],
      ['qwen', 'Qwen Code', 'Update via `npm i -g @qwen-code/qwen-code`.'],
      ['kimi', 'Kimi Code CLI', 'Update via `npm i -g @moonshot-ai/kimi-code`.'],
      ['codebuddy', 'CodeBuddy CLI', 'Update via `npm i -g @tencent-ai/codebuddy-code`.'],
      ['qoder', 'Qoder CLI', 'Update via `npm i -g @qoder-ai/qodercli`.'],
    ].map(toolSpec),
  ),
);

export function clearPresetBinaryCache() { presetBinaryCache.clear(); }
export function stripAnsi(text) { return String(text || '').replace(ANSI_RE, ''); }

/** Fast, cached, Windows `.cmd`-safe binary presence detector for `ACP_PRESETS` and `CLI_PRESETS`. */
export function detectPresetBinaries(presets = [], { env = process.env, platform = process.platform, refresh = false, ttlMs = BINARY_CACHE_TTL_MS } = {}) {
  const list = Array.isArray(presets) ? presets : [];
  const key = `${platform}\0${String(env?.PATH || env?.Path || '')}\0${list.map((p) => `${p.id}:${p.command}`).join(',')}`;
  const now = Date.now();
  const cached = presetBinaryCache.get(key);
  if (!refresh && cached && now - cached.at < ttlMs) return cached.value;

  const value = list.map((preset) => {
    const resolved = preset?.command ? resolveCommand(preset.command, { env, platform }) : null;
    return { ...preset, detected: resolved ? { found: true, path: resolved.prefixArgs[0] || resolved.file } : { found: false, path: null } };
  });
  presetBinaryCache.set(key, { at: now, value });
  if (presetBinaryCache.size > 32) presetBinaryCache.delete(presetBinaryCache.keys().next().value);
  return value;
}

/** Parse tab- or multi-space-separated `agy models` output into `{ id, label, isDefault? }` entries. */
export function parseAgyModelsOutput(rawOutput) {
  const seen = new Set();
  const out = [];
  for (const rawLine of stripAnsi(rawOutput).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^(?:fetching|loading|available)\b/i.test(line)) continue;
    let id = '';
    let label = '';
    let isDefault = false;
    if (line.includes('\t')) {
      const [first = '', ...tail] = line.split('\t').map((s) => s.trim()).filter(Boolean);
      id = first;
      if (tail.length >= 2 && /^(default|available|recommended|active|deprecated)$/i.test(tail[tail.length - 1])) isDefault = /^default$/i.test(tail.pop());
      label = tail.join(' · ');
    } else {
      const m = /^([A-Za-z0-9._:/@\-[\]]{2,120})(?:\s{2,}(.+))?$/.exec(line);
      if (!m) continue;
      id = m[1];
      label = (m[2] || '').trim();
    }
    if (!id || /^(model(_?id)?|id)$/i.test(id) || !MODEL_ID_RE.test(id) || id.includes('...') || seen.has(id)) continue;
    if (!label && !/[-./:\d]/.test(id)) continue;
    seen.add(id);
    out.push({ id, label: label || id, ...(isDefault ? { isDefault: true } : {}) });
    if (out.length >= 120) break;
  }
  return out;
}

export function spawnCapture(file, args, { env = process.env, timeoutMs = 15000, maxBytes = 64 * 1024 } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let child;
    const finish = (code, error = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: !timedOut && !error && code === 0, code: typeof code === 'number' ? code : -1, timedOut, error, stdout: redactSecrets(stripAnsi(stdout)), stderr: redactSecrets(stripAnsi(stderr)) });
    };
    const timer = setTimeout(() => { timedOut = true; if (child) killTree(child); finish(-1, `Timed out after ${Math.round(timeoutMs / 1000)}s`); }, timeoutMs);
    timer.unref?.();
    try {
      child = spawn(file, args, { env: buildChildEnv({}, env), windowsHide: true, detached: process.platform !== 'win32', shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      return finish(-1, err?.message || String(err));
    }
    const append = (cur, chunk) => (cur.length >= maxBytes ? cur : cur + String(chunk).slice(0, maxBytes - cur.length));
    child.stdout?.on('data', (d) => (stdout = append(stdout, d)));
    child.stderr?.on('data', (d) => (stderr = append(stderr, d)));
    child.on('error', (err) => finish(-1, err?.message || String(err)));
    child.on('close', (code) => finish(code ?? -1));
  });
}

export async function readCliVersion(cmd, { env = process.env, timeoutMs = 8000 } = {}) {
  if (!cmd?.file) return null;
  const res = await spawnCapture(cmd.file, [...(cmd.prefixArgs || []), '--version'], { env, timeoutMs, maxBytes: 8192 });
  return (`${res.stdout}\n${res.stderr}`.split(/\r?\n/).find((l) => /\d+\.\d+/.test(l)) || '').trim().slice(0, 80) || null;
}

/** Parse a `codex app-server` JSON-RPC `model/list` result into normalized per-model descriptors. */
export function parseCodexModelListResult(result) {
  const rows = Array.isArray(result?.data) ? result.data : Array.isArray(result) ? result : [];
  const seen = new Set();
  const out = [];
  for (const item of rows) {
    if (!item || typeof item !== 'object' || item.hidden === true) continue;
    const id = String(item.id || item.model || '').trim();
    if (!id || !MODEL_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    const efforts = (Array.isArray(item.supportedReasoningEfforts) ? item.supportedReasoningEfforts : [])
      .map((e) => String(typeof e === 'string' ? e : e?.reasoningEffort || '').trim().toLowerCase())
      .filter((e) => VALID_EFFORTS.has(e));
    const tiers = new Set(['standard']);
    for (const t of [...(Array.isArray(item.additionalSpeedTiers) ? item.additionalSpeedTiers : []), ...(Array.isArray(item.serviceTiers) ? item.serviceTiers.map((s) => s?.id) : [])]) {
      const clean = String(t || '').trim().toLowerCase();
      if (clean === 'fast' || clean === 'priority') tiers.add('fast');
      if (clean === 'ultrafast') tiers.add('ultrafast');
    }
    out.push({
      id,
      label: String(item.displayName || id).trim().slice(0, 80),
      description: String(item.description || '').trim().slice(0, 160),
      isDefault: Boolean(item.isDefault),
      efforts: [...new Set(efforts)],
      defaultEffort: String(item.defaultReasoningEffort || '').trim().toLowerCase(),
      speeds: [...tiers],
    });
    if (out.length >= 120) break;
  }
  return out;
}

export function discoverCodexAppServerModels(cmd, { env = process.env, timeoutMs = 10000 } = {}) {
  return new Promise((resolve) => {
    if (!cmd?.file) return resolve({ ok: false, models: [], error: 'codex binary not found' });
    let settled = false;
    let buf = '';
    let stderr = '';
    let child;
    const finish = (payload) => { if (!settled) { settled = true; clearTimeout(timer); if (child) killTree(child); resolve(payload); } };
    const fail = (error) => finish({ ok: false, models: [], error });
    const timer = setTimeout(() => fail(`codex app-server timed out after ${Math.round(timeoutMs / 1000)}s`), timeoutMs);
    timer.unref?.();
    try {
      child = spawn(cmd.file, [...(cmd.prefixArgs || []), 'app-server', '--stdio'], { env: buildChildEnv({}, env), windowsHide: true, detached: process.platform !== 'win32', shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      return fail(err?.message || String(err));
    }
    const send = (obj) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...obj })}\n`);
    child.stdin?.on('error', () => {});
    child.stderr?.on('data', (d) => { if (stderr.length < 4096) stderr += String(d); });
    child.stdout?.on('data', (d) => {
      buf += String(d);
      for (let idx; (idx = buf.indexOf('\n')) !== -1; ) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id === 1) {
            if (msg.error) return fail(msg.error.message || 'initialize failed');
            send({ method: 'initialized' });
            send({ id: 2, method: 'model/list', params: { includeHidden: false } });
          } else if (msg.id === 2) {
            if (msg.error) return fail(msg.error.message || 'model/list failed');
            const models = parseCodexModelListResult(msg.result);
            return finish({ ok: models.length > 0, models, error: models.length ? '' : 'Empty model list' });
          }
        } catch { /* ignore non-JSON */ }
      }
    });
    child.on('error', (err) => fail(err?.message || String(err)));
    child.on('close', () => fail(redactSecrets(stripAnsi(stderr)).trim().slice(0, 200) || 'codex app-server exited before returning models'));
    try { send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'agent-hub', version: '1.5.0' }, capabilities: {} } }); }
    catch (err) { fail(err?.message || String(err)); }
  });
}

/** Discover live models from an installed CLI when supported, else return preset hints. */
export async function discoverCliModels(providerId, cmd, { env = process.env, timeoutMs = 15000 } = {}) {
  const pid = String(providerId || '').trim().toLowerCase();
  const spec = CLI_TOOL_SPECS[pid];
  const preset = PROVIDERS[pid] || acpPresetById(pid);
  const checked_at = new Date().toISOString();
  if (!preset) return { ok: false, provider: pid, models: [], source: 'unknown', checked_at, error: `Unknown provider '${pid}'` };

  const fallbackModels = (preset.models || []).filter(Boolean).map((id) => ({ id, label: id }));
  const reply = (ok, source, models, extra) => ({ ok, provider: pid, models, source, checked_at, ...extra });

  if (spec?.modelsMode === 'codex-app-server' && cmd?.file) {
    const res = await discoverCodexAppServerModels(cmd, { env, timeoutMs: Math.min(timeoutMs, 12000) });
    return res.ok && res.models.length > 0
      ? reply(true, 'cli', res.models, { note: `Discovered ${res.models.length} live models & per-model options directly from Codex CLI.` })
      : reply(false, 'preset', fallbackModels, { error: res.error || 'Could not query Codex CLI model list' });
  }
  if (spec?.modelsArgs && cmd?.file) {
    const res = await spawnCapture(cmd.file, [...(cmd.prefixArgs || []), ...spec.modelsArgs], { env, timeoutMs });
    const parsed = res.ok ? parseAgyModelsOutput(res.stdout) : [];
    return parsed.length > 0
      ? reply(true, 'cli', parsed, { note: `Discovered ${parsed.length} live models directly from \`${preset.command} ${spec.modelsArgs.join(' ')}\`.` })
      : reply(false, 'preset', fallbackModels, { error: res.error || res.stderr.trim().slice(0, 200) || 'No models returned by CLI' });
  }
  return reply(true, 'preset', fallbackModels, { note: 'Leave Model blank ("Tool\'s default") to automatically inherit the newest default model after CLI updates.' });
}

/** Run a provider's official self-update command and return before/after version telemetry. */
export async function runCliUpdate(providerId, cmd, { env = process.env, timeoutMs = 120000 } = {}) {
  const pid = String(providerId || '').trim().toLowerCase();
  const spec = CLI_TOOL_SPECS[pid];
  const updated_at = new Date().toISOString();
  const make = (ok, summary, extra = {}) => ({ ok, provider: pid, before_version: null, after_version: null, changed: false, summary: summary.slice(0, 240), output: '', updated_at, ...extra });

  if (!spec?.updateArgs) return make(false, spec?.updateNote || `Self-update is not supported for '${pid}'.`);
  if (!cmd?.file) return make(false, `${spec.label} binary is not installed on PATH.`);

  const before = await readCliVersion(cmd, { env });
  const res = await spawnCapture(cmd.file, [...(cmd.prefixArgs || []), ...spec.updateArgs], { env, timeoutMs, maxBytes: 32 * 1024 });
  const after = await readCliVersion(cmd, { env });
  const output = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join('\n').slice(0, 2000);
  const changed = Boolean(before && after && before !== after);
  const lastLine = output.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^checking\b/i.test(l)).slice(-1)[0] || '';
  const summary = res.ok
    ? changed ? `Updated ${spec.label}: ${before} → ${after}` : lastLine || `${spec.label} is up to date${after ? ` (${after})` : ''}`
    : res.error || lastLine || `${spec.label} update exited with code ${res.code}`;
  return make(res.ok, summary, { before_version: before, after_version: after || before, changed, output });
}
