// Managed-agent configuration schema, validation, and provider capability metadata.
// Configs live in SQLite (runner_agents.config_json) and must never contain secrets.
import { acpPresetById } from './presets.mjs';
import { looksLikeSecret } from '../public/assets/redact.js';
export { looksLikeSecret, redactSecrets } from '../public/assets/redact.js';

const HEADLESS_MODES = ['read-only', 'auto-edits'];
const ACP_MODES = ['ask', 'auto-edits', 'auto_safe', 'plan', 'read-only'];

const PROVIDER_ROWS = [
  ['claude', 'Claude Code', 'claude', ['ask', 'auto-edits', 'auto_safe', 'auto', 'plan', 'read-only', 'yolo'],
    'Long-lived `claude -p` process speaking stream-json on stdin/stdout; tool approvals arrive as control_request/can_use_tool.',
    { status: 'stable', models: ['', 'fable', 'opus', 'sonnet', 'haiku'], efforts: ['', 'low', 'medium', 'high', 'xhigh', 'max'], speeds: ['standard', 'fast'], contexts: ['default', '1m'], interactiveApprovals: true }],
  ['codex', 'Codex CLI', 'codex', ['read-only', 'ask', 'auto-edits', 'auto_safe', 'plan', 'yolo'],
    'Long-lived `codex app-server` JSON-RPC v2 session with live model discovery, interactive approvals, guarded Timed full auto (yolo), and live diffs (set transport="exec" for per-turn `codex exec`). Workspace-write sandbox keeps network off.',
    { efforts: ['', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'], speeds: ['standard', 'fast', 'ultrafast'], interactiveApprovals: true }],
  ['antigravity', 'Antigravity CLI (agy) — Gemini models', 'agy', ['plan', 'auto-edits', 'ask', 'auto_safe', 'yolo'],
    'Uses `agy acp` (Agent Client Protocol v1 over stdio) for interactive approvals & guarded Timed full auto (yolo), or `agy -p --output-format stream-json` per turn otherwise. Live models discovered via `agy models`. Each agy agent keeps an isolated home folder with filtered MCP config.',
    { efforts: ['', 'low', 'medium', 'high', 'xhigh', 'max'], interactiveApprovals: true, defaultRole: 'agy' }],
  ['omp', 'Oh My Pi (omp) — ACP', 'omp', ACP_MODES,
    'Long-lived `omp acp` (Agent Client Protocol v1 over stdio) with interactive approvals. Uses an isolated agent directory and BYO API keys (or local model endpoint) only — never subscription OAuth.',
    { efforts: ['', 'low', 'medium', 'high', 'xhigh'], interactiveApprovals: true }],
  ['acp', 'ACP Agent (stdio)', null, ACP_MODES,
    'Generic Agent Client Protocol (ACP v1) stdio adapter for Grok CLI (`grok agent stdio`), Mistral Vibe (`vibe-acp`), Gemini CLI (`gemini --acp`), OpenCode (`opencode acp`), Kiro, Goose, Copilot, Augment, Cline, Droid, or any ACP CLI.',
    { interactiveApprovals: true }],
  ['qwen', 'Qwen Code CLI', 'qwen', ['plan', 'auto-edits'],
    'Per-turn headless Alibaba Qwen Code CLI (`qwen -p <text> -o stream-json`).',
    { models: ['', 'qwen4-max', 'qwen3-coder-plus', 'qwen3-coder-flash', 'qwen3.7-max'] }],
  ['kimi', 'Kimi Code CLI', 'kimi', HEADLESS_MODES,
    'Per-turn headless Moonshot Kimi Code CLI (`kimi -p <text> --output-format stream-json`).',
    { models: ['', 'kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed'] }],
  ['codebuddy', 'CodeBuddy CLI', 'codebuddy', HEADLESS_MODES,
    'Per-turn headless Tencent CodeBuddy CLI (`codebuddy -p <text> --output-format stream-json`).'],
  ['qoder', 'Qoder CLI', 'qodercli', HEADLESS_MODES,
    'Per-turn headless Alibaba Qoder CLI (`qodercli -p <text> --output-format json`).'],
  ['openai-compat', 'OpenAI-compatible endpoint (BYO)', null, ['read-only'],
    'Streams /chat/completions from 28 global, Chinese & local providers (xAI Grok, Meta Llama, DeepSeek, Qwen, Kimi, GLM, MiniMax, Doubao, StepFun, SiliconFlow, Mistral, Cohere, OpenRouter, Groq, Together, Fireworks, Ollama, LM Studio, llama.cpp/vLLM…). Supports autonomous in-process Agent Hub MCP tool calling when hubTools is enabled, with graceful chat-only fallback.',
    { status: 'stable', models: [], efforts: ['', 'low', 'medium', 'high'], defaultRole: 'byo' }],
];

export const PROVIDERS = Object.fromEntries(
  PROVIDER_ROWS.map(([id, label, command, approvalModes, notes, opts = {}]) => [
    id,
    {
      id, label, command,
      status: opts.status || 'experimental',
      models: opts.models || [''],
      efforts: opts.efforts || [''],
      speeds: opts.speeds || ['standard'],
      contexts: opts.contexts || ['default'],
      approvalModes,
      interactiveApprovals: opts.interactiveApprovals ?? false,
      defaultRole: opts.defaultRole || id,
      notes,
    },
  ]),
);

export const APPROVAL_MODES = {
  ask: 'Each tool that needs permission shows an approval card in the room.',
  'auto-edits': 'File edits go through; commands and other tools still ask.',
  auto_safe: 'Auto-approves routine reads and edits strictly inside your leased or worktree folder; asks for commands, outside paths, read-only folders, and protected actions.',
  auto: "The provider's own safety classifier decides; anything it escalates asks you.",
  plan: 'Read-only until the plan is approved (or auto-accepted).',
  'read-only': 'Never asks: anything that would need approval is denied.',
  yolo: 'Commands and edits run without asking, for a limited time. Push, publish, payments, submissions and on-chain transactions stay blocked. Needs explicit confirmation.',
};

const ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const AGENT_HANDLE_RE = /^[a-z][a-z0-9_-]{0,31}$/i;
const MODEL_RE = /^[A-Za-z0-9._:/@\-[\]]{0,120}$/;
const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
const TOOL_RE = /^[A-Za-z0-9_*:()\-./ "'=,]{1,200}$/;
const URL_RE = /^https?:\/\/[^\s]+$/i;
const RESERVED_IDS = new Set(['human', 'system', 'all', 'everyone', 'team', 'user', 'me']);

function scanForSecrets(obj, pathPrefix = '') {
  if (obj == null) return null;
  if (typeof obj === 'string') return looksLikeSecret(obj) ? pathPrefix || 'value' : null;
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      const hit = scanForSecrets(obj[i], `${pathPrefix}[${i}]`);
      if (hit) return hit;
    }
  } else if (typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      const hit = scanForSecrets(v, pathPrefix ? `${pathPrefix}.${k}` : k);
      if (hit) return hit;
    }
  }
  return null;
}

function pickEnum(value, allowed, fallback, field) {
  if (value === undefined || value === null) return fallback;
  const v = String(value).trim();
  if (!allowed.includes(v)) throw new Error(`invalid ${field} '${v}' (allowed: ${allowed.filter(Boolean).join(', ') || 'none'})`);
  return v;
}

function cleanList(value, test, field, max = 50, { splitRe = /,/, dedup = false } = {}) {
  if (value === undefined || value === null || value === '') return [];
  const out = [];
  for (const item of Array.isArray(value) ? value : String(value).split(splitRe)) {
    const s = String(item ?? '').trim();
    if (!s) continue;
    if (test instanceof RegExp ? !test.test(s) : !test(s)) throw new Error(`invalid ${field} entry '${s.slice(0, 40)}'`);
    if (!dedup || !out.includes(s)) out.push(s);
  }
  return out.slice(0, max);
}

const cleanText = (v, max) => (v == null ? '' : String(v).replace(/\r\n/g, '\n').slice(0, max));
const clampNum = (v, fallback, min, max, fallbackOnZero = true) => {
  const n = Number(v ?? fallback);
  return Math.max(min, Math.min((fallbackOnZero ? n || fallback : n || 0), max));
};

function validateHandle(raw, field) {
  const clean = String(raw || '').trim().toLowerCase().replace(/^@/, '');
  if (!ID_RE.test(clean)) throw new Error(`${field} must be 1-32 chars: lowercase letters, digits, - or _, starting with a letter`);
  if (RESERVED_IDS.has(clean)) throw new Error(`${field} '${clean}' is reserved`);
  return clean;
}

function parseBudget(raw, field) {
  if (raw === undefined || raw === null || raw === '') return null;
  const val = Number(raw);
  if (!Number.isFinite(val) || val <= 0 || val > 10000) throw new Error(`${field} must be a positive number up to 10000`);
  return val;
}

/** Validate and normalize a managed-agent config. Throws Error on invalid input. */
export function normalizeAgentConfig(input = {}, existing = null) {
  const merged = { ...(existing || {}), ...Object.fromEntries(Object.entries(input || {}).filter(([, v]) => v !== undefined)) };
  const secretPath = scanForSecrets(input);
  if (secretPath) {
    throw new Error(`field '${secretPath}' looks like a secret. Store keys in an environment variable and reference it by name with apiKeyEnv.`);
  }

  const id = validateHandle(merged.id, 'id');
  if (existing?.id && existing.id !== id) throw new Error('id cannot be changed; create a new agent instead');
  const providerId = pickEnum(merged.provider, Object.keys(PROVIDERS), 'claude', 'provider');
  const p = PROVIDERS[providerId];

  const model = String(merged.model ?? '').trim();
  if (!MODEL_RE.test(model)) throw new Error('invalid model name');
  const fallbackModels = cleanList(merged.fallbackModels, MODEL_RE, 'fallbackModels', 20, { dedup: true }).filter((m) => m !== model).slice(0, 5);
  const rawFallbackAgents = merged.fallbackAgents == null || merged.fallbackAgents === ''
    ? []
    : (Array.isArray(merged.fallbackAgents) ? merged.fallbackAgents : String(merged.fallbackAgents).split(',')).map((a) => String(a ?? '').trim().toLowerCase().replace(/^@/, ''));
  const fallbackAgents = cleanList(rawFallbackAgents, AGENT_HANDLE_RE, 'fallbackAgents', 10, { dedup: true }).filter((a) => a !== id && !RESERVED_IDS.has(a));

  const approvalMode = pickEnum(merged.approvalMode, p.approvalModes, p.approvalModes[0], 'approvalMode');
  const prevMode = existing?.approvalMode;
  if (approvalMode === 'yolo' && prevMode !== 'yolo' && input.confirmYolo !== true) {
    throw new Error("approvalMode 'yolo' bypasses permission checks; resend with confirmYolo: true to enable it");
  }
  const yoloMinutes = clampNum(merged.yoloMinutes, 60, 5, 480);
  const enteringYolo = approvalMode === 'yolo' && (prevMode !== 'yolo' || input.confirmYolo === true);
  const yoloExpiresAt = enteringYolo ? new Date(Date.now() + yoloMinutes * 60_000).toISOString() : approvalMode === 'yolo' ? existing?.yoloExpiresAt || null : null;

  const role = validateHandle(merged.role ?? p.defaultRole ?? providerId, 'role');
  const cwd = cleanText(merged.cwd, 500).trim();
  const baseUrl = cleanText(merged.baseUrl, 300).trim();
  if (providerId === 'openai-compat') {
    if (!URL_RE.test(baseUrl)) throw new Error('baseUrl (http/https) is required for openai-compat agents');
    if (!model) throw new Error('model is required for openai-compat agents');
  } else if (baseUrl && !URL_RE.test(baseUrl)) throw new Error('baseUrl must be an http(s) URL');

  const apiKeyRef = String(merged.apiKeyRef ?? '').trim();
  if (apiKeyRef && !/^keychain:[a-z0-9][a-z0-9_.-]{0,63}$/.test(apiKeyRef)) throw new Error('apiKeyRef must look like keychain:<name> (a-z, 0-9, ., - and _)');
  const agyAccount = providerId === 'antigravity' ? pickEnum(merged.agyAccount, ['', 'consumer', 'cloud-project', 'enterprise'], '', 'agyAccount') : '';
  const apiKeyEnv = String(merged.apiKeyEnv ?? '').trim();
  if (apiKeyEnv && !ENV_NAME_RE.test(apiKeyEnv)) throw new Error('apiKeyEnv must be an environment variable NAME (e.g. OPENROUTER_API_KEY), not the key itself');

  const preset = /^[a-z0-9-]{1,32}$/.test(String(merged.preset || '')) ? String(merged.preset) : '';
  let command = merged.command !== undefined && merged.command !== null && merged.command !== ''
    ? (Array.isArray(merged.command) ? merged.command : [merged.command]).map(String).filter(Boolean).slice(0, 8)
    : null;
  if (command && !command.length) command = null;
  if (providerId === 'acp' && !command && preset) {
    const acpPreset = acpPresetById(preset);
    if (acpPreset) command = [acpPreset.command, ...acpPreset.args];
  }
  if (providerId === 'acp' && !command) throw new Error('command is required for generic acp agents');

  const transport = pickEnum(merged.transport, ['', 'app-server', 'exec', 'acp', 'per-turn'], '', 'transport');
  if (approvalMode === 'yolo' && providerId === 'codex' && transport === 'exec') {
    throw new Error('Timed full auto (yolo) for Codex requires the default app-server transport so protected actions stay guarded');
  }
  if (approvalMode === 'yolo' && providerId === 'antigravity' && transport === 'per-turn') {
    throw new Error('Timed full auto (yolo) for Antigravity requires ACP transport so protected actions stay guarded');
  }

  const budgetRaw = input?.maxBudgetUsd !== undefined ? input.maxBudgetUsd : input?.max_budget_usd !== undefined ? input.max_budget_usd : merged.maxBudgetUsd;
  const maxBudgetUsd = parseBudget(budgetRaw, 'maxBudgetUsd');
  const dailyBudgetUsd = parseBudget(merged.dailyBudgetUsd, 'dailyBudgetUsd');
  const ac = merged.autocompact;
  const autocompact = ac === undefined || ac === null || ac === '' || ac === 'auto' ? null : Number(ac);
  if (autocompact !== null && (!Number.isInteger(autocompact) || autocompact < 100000 || autocompact > 2000000)) {
    throw new Error('autocompact must be a token count between 100000 and 2000000 (or empty for the CLI default)');
  }

  const env = {};
  const envIn = merged.env && typeof merged.env === 'object' && !Array.isArray(merged.env) ? merged.env : {};
  for (const [k, v] of Object.entries(envIn).slice(0, 20)) {
    if (!ENV_NAME_RE.test(k)) throw new Error(`invalid env name '${String(k).slice(0, 40)}'`);
    if (/^(AGENT_HUB_|PATH$|PATHEXT$|SYSTEMROOT$)/i.test(k)) throw new Error(`env '${k}' cannot be overridden per agent`);
    if (/(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(k)) throw new Error(`env '${k}' looks like a credential; set it in your shell and reference it with apiKeyEnv instead`);
    env[k] = String(v ?? '').slice(0, 1000);
  }

  const channels = cleanList(merged.channels, /^[a-z0-9_-]{1,64}$/, 'channels', 30);
  return {
    id, uid: existing?.uid || null, role,
    display_name: cleanText(merged.display_name || merged.displayName || '', 80).trim() || id,
    provider: providerId, transport, command, cwd,
    worktree: Boolean(merged.worktree),
    addDirs: cleanList(merged.addDirs, /^.{1,500}$/, 'addDirs', 10),
    readOnlyDirs: cleanList(merged.readOnlyDirs, (s) => s.length <= 500, 'readOnlyDirs', 10, { splitRe: /\r?\n/, dedup: true }),
    model, fallbackModels, fallbackAgents,
    effort: pickEnum(merged.effort, p.efforts, '', 'effort'),
    speed: pickEnum(merged.speed, p.speeds, 'standard', 'speed'),
    context: pickEnum(merged.context, p.contexts, 'default', 'context'),
    autocompact: providerId === 'claude' ? autocompact : null,
    approvalMode, yoloMinutes, yoloExpiresAt,
    autoAcceptPlan: Boolean(merged.autoAcceptPlan),
    allowedTools: cleanList(merged.allowedTools, TOOL_RE, 'allowedTools'),
    disallowedTools: cleanList(merged.disallowedTools, TOOL_RE, 'disallowedTools'),
    systemPrompt: cleanText(merged.systemPrompt, 8000),
    channels,
    noChannels: channels.length === 0 && Boolean(merged.noChannels),
    trigger: pickEnum(merged.trigger, ['mention', 'channel'], 'mention', 'trigger'),
    hubTools: merged.hubTools !== false,
    inheritUserMcp: Boolean(merged.inheritUserMcp),
    contextMessages: clampNum(merged.contextMessages, 20, 0, 100, false),
    maxBudgetUsd, dailyBudgetUsd,
    approvalTimeoutSec: clampNum(merged.approvalTimeoutSec, 900, 30, 86400),
    baseUrl, apiKeyEnv, apiKeyRef, agyAccount, preset, env,
    enabled: merged.enabled !== false,
  };
}

/** Public, UI-safe view of providers + modes. */
export function describeProviders() {
  return { providers: Object.values(PROVIDERS), approvalModes: APPROVAL_MODES };
}
