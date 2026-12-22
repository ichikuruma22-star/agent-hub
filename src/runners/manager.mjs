// RunnerManager: spawns and drives managed agents inside Agent Hub.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nowIso } from '../config.mjs';
import { MCP_TOOLS, executeTool } from '../mcp-core.mjs';
import { AcpSession } from './adapters/acp.mjs';
import { ClaudeSession } from './adapters/claude.mjs';
import { CodexAppServerSession } from './adapters/codex-app-server.mjs';
import { CURATED_HUB_TOOL_NAMES, HUB_TOOL_ALIASES, OpenAICompatSession, buildOpenAiTools, listModels, testConnection } from './adapters/openai-compat.mjs';
import { CHINESE_CLI_PROVIDERS, PerTurnSession } from './adapters/per-turn.mjs';
import { captureGitBaseline, captureGitDiff, gitFolderKey, redactDiffForDisplay, revertBlockReason, revertUnifiedDiff, summarizeUnifiedDiff, truncateUtf8Bytes } from './diff.mjs';
import { buildChildEnv, killTree, resolveAgentCommand, resolveCommand } from './env.mjs';
import { handleStatus, newInstanceUid, parseRoleMentions, suggestHandle } from './identity.mjs';
import { JobSupervisor } from './jobs.mjs';
import { collectInputPaths, evaluateAutoSafe, matchesApprovalRule, normalizeApprovalRule, planModeBlockReason, protectedReason, readOnlyDirReason } from './protected.mjs';
import { eligibleRecentFolders } from './recent-folders.mjs';
import { buildPrecompactedBrief, evaluatePrecompactThresholds } from './precompact.mjs';
import { PROVIDERS, describeProviders, normalizeAgentConfig, redactSecrets } from './schema.mjs';
import { RunnerStore } from './store.mjs';
import { homeOf, planUserMcp } from './user-mcp.mjs';
import { checkDiskHealth, ensureAgentWorktree, inspectWorktree, isInsideDir, removeAgentWorktree, worktreePathFor } from './workspace.mjs';
import { worktreeEnv } from '../worktrees.mjs';
import { KEY_NAME_RE, Keychain } from './keychain.mjs';
import { ACP_PRESETS, BLOCKED_ENDPOINTS, CLI_PRESETS, MODEL_PRESETS, PRESETS_CHECKED, acpPresetById, blockedEndpoint, blockedKeyKind, cliPresetById, estimateTurnCost, resolveContextWindow } from './presets.mjs';
import { PROVIDER_TERMS, TERMS_CHECKED, checkTerms, looksLikeClaudeOAuth } from './terms.mjs';
import { CLI_TOOL_SPECS, detectPresetBinaries, discoverCliModels, readCliVersion, runCliUpdate } from './cli-tools.mjs';
import {
  WORKFLOW_PATTERNS,
  analyzeWorkflowHealth,
  isBuiltInWorkflowId,
  normalizeCustomWorkflow,
  renderWorkflowPrompt,
  serializeWorkflowTemplates,
  workflowTemplateById,
} from './workflows.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_STDIO_PATH = path.resolve(__dirname, '..', '..', 'mcp-stdio.mjs');
const MCP_NULL_PATH = path.resolve(__dirname, 'mcp-null.mjs');
const AGY_HOME_FILES = ['.gitconfig', '.gemini/GEMINI.md', '.gemini/settings.json', '.gemini/antigravity-cli/settings.json'];
const HUB_MCP_PROVIDERS = ['claude', 'codex', 'antigravity', 'omp', 'acp', 'codebuddy'];
const SESSION_KEY_FIELDS = [
  'provider', 'transport', 'command', 'worktree', 'addDirs', 'readOnlyDirs', 'speed', 'context',
  'autocompact', 'allowedTools', 'disallowedTools', 'hubTools', 'inheritUserMcp', 'baseUrl',
  'fallbackModels', 'maxBudgetUsd', 'agyAccount', 'preset', 'env',
];
const LIVE_OVERRIDE_KEYS = ['model', 'effort', 'approvalMode'];
const LIMITS = {
  queue: 10, rateWindowMs: 60_000, rateMaxRuns: 8, activity: 60, timeline: 60, events: 200,
  thinkingChars: 16 * 1024, outputBytes: 32 * 1024, outputChunks: 200, outputTail: 40,
  wtCacheTtlMs: 5000, files: 6, fileBytes: 8 * 1024, totalFileBytes: 24 * 1024,
  imageBytes: 6 * 1024 * 1024, totalImageBytes: 16 * 1024 * 1024,
};
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const EDIT_TOOL_RE = /^(Edit|Write|MultiEdit|NotebookEdit|file_change|apply_patch|edit_file|write_file|CreateFile|Replace|DeleteFile)$/i;
const SECRET_FILE_RE =
  /(?:^|[\\/])(?:\.env(?:\.[^\\/]*)?|id_rsa(?:\.pub)?|id_ed25519(?:\.pub)?|.*\.pem|.*\.key|.*\.p12|.*\.pfx|secret\.token|credentials\.json)$/i;
const FATAL_AUTH_ERROR_RE =
  /(?:\b(?:not logged in|please run \/login|authentication_error|invalid[_ ]api[_ ]key|oauth token has expired|401 unauthorized|login required)\b|\bunauthorized\s*\(401\))/i;
const CLOSING_ACK_RE =
  /\b(?:posted|sent|replied|shared|published|logged|see above|above|in #[a-z0-9_-]+|done|updated the channel|left a note)\b/i;

const TURN_ERROR_RULES = [
  [FATAL_AUTH_ERROR_RE, 'auth', false, 'Authentication / login error — sign in or rotate API key, then retry.'],
  [
    /\b(?:quota(?:\s+exceeded|\s+exhausted|\s+limit)?|insufficient[_ ]?quota|credit(?:s)?\s+(?:exhausted|depleted|balance|low)|out of credits|billing(?:\s+limit|\s+error)?|budget(?:\s+(?:cap|limit|exceeded|exhausted))|payment required|http\s*402|plan limit|usage limit|limit reached|exceeded your current quota|resource_exhausted)\b/i,
    'quota', true, 'Quota or credit limit reached — switch to another model and retry.',
  ],
  [
    /\b(?:rate[- ]?limit(?:ed|s)?|too many requests|http\s*429|429\b|overloaded|high demand|server busy|try again (?:shortly|later)|requests per minute|tokens per minute|capacity|throttl(?:ed|ing))\b/i,
    'rate_limit', true, 'Rate-limited or overloaded — switch model or retry shortly.',
  ],
  [
    /\b(?:model[- ]?not[- ]?found|unknown model|invalid model|unsupported model|model\s+\S+\s+(?:is\s+)?(?:not\s+)?(?:available|found|supported|deprecated)|does not exist|no access to model|http\s*404.*model)\b/i,
    'model_unavailable', true, 'Selected model is unavailable — pick another model and retry.',
  ],
  [/\b(?:timed?\s*out|timeout|deadline exceeded|etimedout|econnreset|socket hang up)\b/i, 'timeout', false, 'Request timed out — retry the turn.'],
  [
    /\b(?:process exited|exited(?:\s+unexpectedly)?\s*(?:\(code|with code)|enoent|spawn\s+\S+\s+enoent|sigkill|sigsegv|sigabrt|killed|not found on path)\b/i,
    'process_crash', false, 'CLI process exited unexpectedly — check logs or retry.',
  ],
];

const cleanHandle = (s) => String(s || '').trim().toLowerCase().replace(/^@/, '');
const cleanChannel = (s, fallback = '') => String(s || fallback).trim().toLowerCase().replace(/^#/, '') || fallback;
const clip = (s, max) => (s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s);
const roundUsd = (n) => Number(Number(n || 0).toFixed(6));
const todayUtcIso = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
const pushBounded = (arr, item, max) => {
  if (arr.length >= max) arr.shift();
  arr.push(item);
};
const hash = (obj) => crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex').slice(0, 16);

export function isFatalAuthError(text) {
  return FATAL_AUTH_ERROR_RE.test(String(text || ''));
}

export function classifyTurnError(text) {
  const raw = String(text || '').trim();
  for (const [re, kind, switchModelSuggested, summary] of TURN_ERROR_RULES) {
    if (re.test(raw)) return { kind, retryable: true, switchModelSuggested, summary };
  }
  return { kind: 'unknown', retryable: true, switchModelSuggested: false, summary: 'Turn failed — inspect error details or retry.' };
}

function normalizeOverlapText(text) {
  return String(text || '').toLowerCase().replace(/[`*_~>#[\]()]/g, ' ').replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').trim();
}

export function isDuplicateOfHubPost(rawBody, hubPost) {
  if (!hubPost) return false;
  const cleanRaw = String(rawBody || '').trim();
  if (!cleanRaw) return true;
  if (String(hubPost.kind || 'chat').trim().toLowerCase() === 'status') return false;
  const cleanPost = String(hubPost.body || '').trim();
  if (!cleanPost) return false;
  const normRaw = normalizeOverlapText(cleanRaw);
  const normPost = normalizeOverlapText(cleanPost);
  if (!normRaw || !normPost) return false;
  if (normRaw === normPost || (normRaw.length >= 60 && normPost.length >= 60 && normRaw.slice(0, 60) === normPost.slice(0, 60))) return true;
  const rawWords = new Set(normRaw.split(/\s+/).filter(Boolean));
  const postWords = new Set(normPost.split(/\s+/).filter(Boolean));
  if (!rawWords.size || !postWords.size) return false;
  let shared = 0;
  for (const w of rawWords) if (postWords.has(w)) shared++;
  const overlap = shared / rawWords.size;
  return cleanRaw.length <= 160 ? CLOSING_ACK_RE.test(cleanRaw) || overlap >= 0.4 : overlap >= 0.55;
}

function safePreview(value, maxChars = 1000) {
  if (value === undefined || value === null) return '';
  let raw = typeof value === 'string' ? value : '';
  if (typeof value !== 'string') {
    try { raw = JSON.stringify(value); } catch { raw = String(value); }
  }
  return clip(redactSecrets(raw).trim(), maxChars);
}

/** The run card goes away when the turn ends, so the room keeps a record that a request was never answered. */
function unansweredNotice(c, { toolName, summary, input }) {
  const sec = c.approvalTimeoutSec;
  const waited = sec < 120 ? `${sec} seconds` : `${Math.round(sec / 60)} minutes`;
  const clean = (v, max) => safePreview(String(v || '').replace(/\s+/g, ' ').replaceAll('`', "'"), max);
  if (toolName === 'AskUserQuestion') {
    const question = input?.questions?.length ? clean(summary, 160) : '';
    return `\`${c.id}\` asked ${question ? `"${question}"` : 'you a question'} and got no answer within ${waited}, so it went on without one.`;
  }
  // An ACP agent can put a whole command or address in the tool name, and repeat it as the summary.
  const name = clean(toolName, 80);
  const what = clean(summary, 80) === name ? '' : clean(summary, 160);
  const asked = toolName === 'ExitPlanMode' ? 'asked you to approve a plan' : `asked to use \`${name}\`${what ? ` (\`${what}\`)` : ''}`;
  return `\`${c.id}\` ${asked} and got no answer within ${waited}, so it was denied. Mention it again if you still want this done.`;
}

function extractTokenCounts(usage) {
  if (!usage || typeof usage !== 'object') return { input_tokens: 0, output_tokens: 0, cached_tokens: 0 };
  const isAnthropic = usage.cache_read_input_tokens !== undefined || usage.cache_creation_input_tokens !== undefined;
  const cached = isAnthropic
    ? Number(usage.cache_read_input_tokens ?? 0) + Number(usage.cache_creation_input_tokens ?? 0)
    : Number(usage.prompt_tokens_details?.cached_tokens ?? usage.cachedInputTokens ?? usage.cached_tokens ?? usage.cachedTokens ?? 0);
  const input = isAnthropic
    ? Number(usage.input_tokens ?? usage.inputTokens ?? 0) + cached
    : Number(usage.input_tokens ?? usage.inputTokens ?? usage.prompt_tokens ?? usage.promptTokens ?? 0);
  let output = Number(usage.output_tokens ?? usage.outputTokens ?? usage.completion_tokens ?? usage.completionTokens ?? 0);
  const reasoning = Number(usage.reasoningOutputTokens ?? usage.reasoning_tokens ?? 0);
  const total = Number(usage.total_tokens ?? usage.totalTokens ?? 0);
  if (reasoning > 0 && (!total || input + output < total)) output += reasoning;
  const pos = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
  return { input_tokens: pos(input), output_tokens: pos(output), cached_tokens: pos(cached) };
}

class RunnerHttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function buildPortableHandoffContext(
  messages = [],
  { fromAgent = '', toAgent = '', maxChars = 16000, activeClaims = [], threadSeq = null, channelWindow = false, includeWork = false } = {},
) {
  const budget = Math.max(400, Math.min(Number(maxChars) || 16000, 100_000));
  const cleanFrom = String(fromAgent || '').trim().replace(/^@/, '');
  const cleanTo = String(toAgent || '').trim().replace(/^@/, '');
  const headerBlock = [
    `[Portable Thread Handoff${cleanFrom ? ` from @${cleanFrom}` : ''}${cleanTo ? ` to @${cleanTo}` : ''}]`,
    threadSeq ? `Thread #${threadSeq}. For the full conversation use hub_thread(seq=${threadSeq}).` : 'Continue using the active scopes and recent conversation below.',
  ].join('\n');

  const filtered = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && typeof m === 'object' && !m.deleted_at && !m.meta?.managed_notice)
    .sort((a, b) => (Number.isFinite(Number(a.seq)) && Number.isFinite(Number(b.seq)) ? Number(a.seq) - Number(b.seq) : 0));

  let claimsBlock = '';
  const claimsList = Array.isArray(activeClaims) ? activeClaims.filter((c) => c && !c.expired) : [];
  if (claimsList.length) {
    const claimsCap = Math.min(2000, Math.floor(budget * 0.2));
    const lines = ['Active claimed scopes:'];
    for (const c of claimsList.slice(0, 12)) {
      const key = String(c.scope_key || c.target || 'scope').trim();
      const target = String(c.target || '').trim();
      const paths = Array.isArray(c.paths) && c.paths.length ? ` [paths: ${c.paths.slice(0, 4).join(', ')}]` : '';
      const line = redactSecrets(`- ${key} (@${String(c.owner || 'unknown').trim()})${target && target !== key ? `: ${target}` : ''}${paths}`).slice(0, 200);
      if ([...lines, line].join('\n').length > claimsCap && lines.length > 1) break;
      lines.push(line);
    }
    if (lines.length > 1) claimsBlock = lines.join('\n');
  }

  if (!filtered.length) return clip([headerBlock, claimsBlock, 'No prior messages in thread.'].filter(Boolean).join('\n\n'), budget);

  const firstMsg = filtered[0];
  const goalCap = Math.min(2000, Math.max(120, Math.floor(budget * 0.25)));
  const goalBody = clip(redactSecrets(String(firstMsg.body || firstMsg.subject || '')).replace(/\r\n/g, '\n').trim() || '(empty)', goalCap);
  const goalBlock = `${channelWindow ? 'First message in the channel excerpt' : 'Original thread goal'} (@${String(firstMsg.sender || 'unknown').trim()}${firstMsg.seq != null ? ` (#${firstMsg.seq})` : ''}):\n${goalBody}`;
  const fixedParts = [headerBlock, claimsBlock, goalBlock].filter(Boolean);
  const rest = filtered.slice(1);
  if (!rest.length) return clip(fixedParts.join('\n\n'), budget);

  const formatTurn = (m, maxBody) => {
    const subj = m.subject ? `${redactSecrets(String(m.subject)).replace(/\s+/g, ' ').trim()} — ` : '';
    const body = redactSecrets(String(m.body || '')).replace(/\r\n/g, '\n').trim();
    const files = includeWork && m.meta?.managed && Array.isArray(m.meta.diff_file_list)
      ? m.meta.diff_file_list.slice(0, 8).map((f) => redactSecrets(String(f?.path || '')).slice(0, 100)).filter(Boolean)
      : [];
    const full = `${files.length ? `Recorded changes (verify locally): ${files.join(', ')}\n` : ''}${subj}${body}`.trim() || '(empty)';
    return `- @${String(m.sender || 'unknown').trim()}${m.seq != null ? ` (#${m.seq})` : ''}${m.kind && m.kind !== 'chat' ? ` [${m.kind}]` : ''}: ${clip(full, maxBody)}`;
  };

  const turnsHeader = 'Recent turns:';
  const maxTurnBody = Math.min(2000, Math.max(160, Math.floor(budget * 0.35)));
  const available = budget - fixedParts.join('\n\n').length - 2 - turnsHeader.length - 1;
  const allFormatted = rest.map((m) => formatTurn(m, maxTurnBody));
  if (allFormatted.join('\n').length <= available) {
    return clip([...fixedParts, `${turnsHeader}\n${allFormatted.join('\n')}`].join('\n\n'), budget);
  }

  const turnBudget = Math.max(0, available - 172);
  const selectedRev = [];
  let usedChars = 0;
  let firstIdx = rest.length;
  for (let i = rest.length - 1; i >= 0; i--) {
    const line = allFormatted[i];
    const addLen = (selectedRev.length ? 1 : 0) + line.length;
    if (usedChars + addLen <= turnBudget) {
      selectedRev.push(line);
      usedChars += addLen;
      firstIdx = i;
    } else if (!selectedRev.length && turnBudget >= 60) {
      selectedRev.push(formatTurn(rest[i], Math.max(40, turnBudget - 40)).slice(0, turnBudget));
      firstIdx = i;
      break;
    } else {
      break;
    }
  }

  const omitted = rest.slice(0, firstIdx);
  let pointerLine = '';
  if (omitted.length) {
    const firstSeq = omitted[0]?.seq;
    const lastSeq = omitted[omitted.length - 1]?.seq;
    const sinceSeq =
      firstMsg.seq != null && Number.isFinite(Number(firstMsg.seq))
        ? Number(firstMsg.seq)
        : firstSeq != null && Number.isFinite(Number(firstSeq))
          ? Math.max(0, Number(firstSeq) - 1)
          : 0;
    const range = firstSeq != null && lastSeq != null ? (firstSeq === lastSeq ? ` (seq #${firstSeq})` : ` (seq #${firstSeq}..#${lastSeq})`) : '';
    const read = threadSeq ? `hub_thread(seq=${threadSeq})` : `hub_read(since_seq=${sinceSeq})`;
    pointerLine = `[Omitted ${omitted.length} earlier message(s)${range}. Use ${read} to inspect earlier messages if needed.]`;
  }
  const turnsBlock = selectedRev.length ? `${turnsHeader}\n${selectedRev.reverse().join('\n')}` : '';
  return clip([...fixedParts, pointerLine, turnsBlock].filter(Boolean).join('\n\n'), budget);
}

export function prepareHandoff(db, ch, { toAgent = '', fromAgent = '', replyTo = null, maxChars = 16000, compact = false, includeWork = false } = {}) {
  const visible = (m) => (toAgent ? !db.isMessageHiddenForViewer(m, toAgent) : !m.meta?.blind_sealed);
  let root = null;
  if (replyTo != null) {
    if (!['string', 'number'].includes(typeof replyTo) || !Number.isSafeInteger(Number(replyTo)) || Number(replyTo) < 1) {
      throw new RunnerHttpError(400, 'reply_to must be a positive message number');
    }
    const getVisible = (seq) => {
      const m = db.getMessage(seq);
      if (!m || m.channel !== ch.name || m.deleted_at || !visible(m)) throw new RunnerHttpError(404, 'Thread unavailable for this agent in this channel');
      return m;
    };
    const selected = getVisible(replyTo);
    root = selected.reply_to ? getVisible(selected.reply_to) : selected;
  }
  const threadSeq = root?.seq ?? null;
  const recent = db
    .readMessages({ channel: ch.name, reply_to: threadSeq, limit: 100 })
    .filter((m) => m.seq !== threadSeq && !m.meta?.managed_notice && visible(m));
  const history = compact ? recent.slice(-5) : recent;
  if (root) history.unshift(root);
  const activeClaims = includeWork ? db.listClaims({ status: 'active', workspace_id: ch.workspace_id || 'default' }) : [];
  const context = buildPortableHandoffContext(history, {
    fromAgent, toAgent, maxChars, activeClaims, threadSeq, channelWindow: !root, includeWork,
  });
  return { channel: ch.name, reply_to: threadSeq, context, context_chars: context.length };
}

export class RunnerManager {
  constructor(runtime, options = {}) {
    this.runtime = runtime;
    this.db = runtime.db;
    this.config = runtime.config;
    this.token = options.token || '';
    this.getBaseUrl = options.getBaseUrl || (() => this.config.baseUrl);
    const savedSettings = typeof this.db.getHubSettings === 'function' ? this.db.getHubSettings() : {};
    this.maxHops = Math.max(1, Number(options.maxHops || savedSettings.maxHops || this.config.runners?.maxHops || 4));
    this.sessionFactory = options.sessionFactory || null;
    this.onBeforeTurn = typeof options.onBeforeTurn === 'function' ? options.onBeforeTurn : null;
    this.onAfterTurn = typeof options.onAfterTurn === 'function' ? options.onAfterTurn : null;
    this.resolveWorktreeCwd = typeof options.resolveWorktreeCwd === 'function' ? options.resolveWorktreeCwd : null;
    this.baseEnv = options.env || process.env;
    this.store = new RunnerStore(this.db);
    this.jobs = new JobSupervisor(this.store, {
      defaultCwd: this.config.rootDir,
      baseEnv: this.baseEnv,
      broadcast: (ev, data, ownerOnly = false) => this.runtime.broadcastEvent(ev, data, null, ownerOnly),
      backoffBaseMs: options.jobBackoffMs,
    });
    this.keychain = options.keychain || new Keychain();
    this.codexLogin = { kind: 'unknown', at: 0, checking: false };
    this.agents = new Map();
    this.live = new Map();
    this.pendingApprovals = new Map();
    this.hopPauses = new Map();
    this.pendingGit = new Set(); // git work in an agent's folder; close() waits for it
    this.folderRecords = new Set(); // runs that just ended and are still recording what they changed
    this.precompacted = new Map();
    this.detectCache = null;
    this.liveModelsCache = new Map();
    this.cliUpdating = new Set();
    this.paused = false;
    this.memoryConcurrencyCap = null;
    this.memoryPaused = false;
    this.closed = false;

    for (const cfg of this.store.listAgentConfigs()) {
      try {
        const normalized = normalizeAgentConfig(cfg, cfg);
        if (!normalized.uid) {
          normalized.uid = newInstanceUid();
          this.store.saveAgentConfig(normalized);
        }
        const st = this.#newState(normalized);
        this.#applyBudgetCap(st);
        this.agents.set(normalized.id, st);
        this.#syncAgentRow(normalized, this.#agentPresence(st), st);
      } catch {
        /* skip a stored config that no longer validates */
      }
    }

    this.heartbeat = setInterval(() => {
      for (const st of this.agents.values()) {
        if (!this.paused && !st.config.noChannels && st.config.enabled && !st.budgetPaused && !st.authPaused) {
          this.db.touchAgent(st.config.id, st.current ? 'working' : 'online');
        } else {
          const row = this.db.getAgent(st.config.id);
          if (!row || row.status !== 'offline') this.#syncAgentRow(st.config, 'offline', st);
        }
      }
    }, 60_000);
    this.heartbeat.unref?.();
    this.autoUpdateTimer = setInterval(() => this.maybeRunAutoUpdates().catch(() => {}), 30 * 60_000);
    this.autoUpdateTimer.unref?.();
    this.jobs.startAutoJobs();
  }

  #newState(config) {
    return {
      config, session: null, sessionKey: '', sessionsByChannel: new Map(), channelOverrides: new Map(), toldPorts: new Map(),
      queue: [], current: null, finalizing: false, precompacting: false, recentRuns: [], logs: [], inventory: null,
      worktreePath: '', worktreeCache: { value: null, at: 0, refreshing: false },
      budgetPaused: false, budgetPausedReason: '', authPaused: false, authPausedReason: '',
      lastError: '', lastErrorKind: '', lastErrorAt: null, lastFailedRunId: null,
    };
  }

  #requireAgent(id) {
    const st = this.agents.get(id);
    if (!st) throw new RunnerHttpError(404, `managed agent '${id}' not found`);
    return st;
  }

  #findAgentForRun(run) { return [...this.agents.values()].find((x) => x.config.uid === run.instance_uid) || this.agents.get(run.agent_id) || null; }
  #liveCtxByRunId(runId) { return [...this.agents.values()].find((st) => st.current?.run_id === runId)?.current || null; }
  #effectiveReadOnlyDirs(c) { return [...new Set([...(this.config.runners?.protectedFolders || []), ...(c?.readOnlyDirs || [])].filter(Boolean))]; }
  #agentPresence(st) { return !st.config.enabled || st.budgetPaused || st.authPaused ? 'offline' : st.current ? 'working' : 'online'; }
  #pushLog(st, stream, text) { pushBounded(st.logs, { at: nowIso(), stream, text: String(text).slice(0, 500) }, 40); }
  #broadcast(event, data, ownerOnly = false) { this.runtime.broadcastEvent(event, data, null, ownerOnly); }

  #requireOpenChannel(channel) {
    const ch = this.db.getChannel(channel);
    if (!ch) throw new RunnerHttpError(404, `channel '#${channel}' not found`);
    if (ch.archived) throw new RunnerHttpError(409, `channel '#${ch.name}' is archived`);
    return ch;
  }

  #keychainCall(op, ...args) {
    const asyncFn = this.keychain[`${op}Async`];
    return typeof asyncFn === 'function' ? asyncFn.apply(this.keychain, args) : this.keychain[op](...args);
  }

  #broadcastAgents() {
    this.#broadcast('agents_updated', { agents: this.db.listAgents(this.runtime.getActiveWaiters()) });
    this.#broadcast('runners_updated', { agents: this.listAgents(), paused: this.paused });
  }

  #clearAuthPause(st, { sync = true, resetBreaker = false, broadcast = false } = {}) {
    if (!st.authPaused) return false;
    st.authPaused = false;
    st.authPausedReason = '';
    if (resetBreaker) this.runtime.autoWake?.resetCircuitBreaker?.(st.config.id);
    if (sync) this.#syncAgentRow(st.config, this.#agentPresence(st), st);
    if (broadcast) this.#broadcastAgents();
    return true;
  }

  #applyBudgetCap(st, { clearPause = false } = {}) {
    const cap = st.config.maxBudgetUsd;
    const spent = typeof this.db.getAgentTotalSpend === 'function' ? this.db.getAgentTotalSpend(st.config.id).cost_usd : 0;
    if (st.budgetPaused) {
      if (cap == null || spent < cap || clearPause) {
        st.budgetPaused = false;
        st.budgetPausedReason = '';
      }
    } else if (cap != null && cap > 0 && spent >= cap) {
      st.budgetPaused = true;
      st.budgetPausedReason = `budget cap reached ($${spent.toFixed(4)} / $${cap.toFixed(2)})`;
    }
    return spent;
  }

  #syncAgentRow(config, status, st = null) {
    const p = PROVIDERS[config.provider];
    const existing = this.db.getAgent(config.id);
    const liveSt = st || this.agents.get(config.id);
    const budgetPaused = Boolean(liveSt?.budgetPaused);
    const authPaused = Boolean(liveSt?.authPaused);
    const nextMeta = {
      ...(existing?.metadata || {}),
      placeholder: false, managed: true, instance_uid: config.uid, role: config.role,
      provider: config.provider, approvalMode: config.approvalMode,
      yoloExpiresAt: config.yoloExpiresAt || null, maxBudgetUsd: config.maxBudgetUsd ?? null,
      budget_paused: budgetPaused, auth_paused: authPaused, auth_paused_reason: String(liveSt?.authPausedReason || ''),
    };
    delete nextMeta.retired_at;
    delete nextMeta.removed_at;
    this.db.upsertAgent({
      id: config.id,
      display_name: config.display_name,
      role: [p.label, config.role !== config.id && config.role !== config.provider && config.role].filter(Boolean).join(' · '),
      model: [config.model || `${config.provider} default`, config.effort].filter(Boolean).join(' · '),
      client: 'agent-hub',
      status: config.enabled && !budgetPaused && !authPaused ? status : 'offline',
      focus: existing?.focus || '',
      metadata: nextMeta,
    });
  }

  // ---------------- Provider discovery & CLI self-updates ----------------

  #liveModelFields(providerId, { omitEmpty = false } = {}) {
    const r = this.liveModelsCache.get(providerId)?.result;
    if (omitEmpty && !r) return { updating: this.cliUpdating.has(providerId) };
    return {
      updating: this.cliUpdating.has(providerId),
      liveModels: r?.models || null,
      liveModelsCheckedAt: r?.checked_at || null,
      liveModelsSource: r?.source || null,
    };
  }

  async describeProviders({ refresh = false } = {}) {
    if (!refresh && this.detectCache && Date.now() - this.detectCache.at < 60_000) {
      return {
        ...this.detectCache.value,
        maxHops: this.maxHops,
        providers: this.detectCache.value.providers.map((p) => ({ ...p, ...this.#liveModelFields(p.id, { omitEmpty: true }) })),
      };
    }
    const base = describeProviders();
    const providers = await Promise.all(
      base.providers.map(async (p) => {
        const spec = CLI_TOOL_SPECS[p.id] || null;
        const extra = {
          updateSupported: Boolean(spec?.updateArgs),
          supportsLiveModels: Boolean(spec?.modelsArgs),
          updateNote: spec?.updateNote || '',
          ...this.#liveModelFields(p.id),
        };
        if (!p.command) return { ...p, ...extra, detected: { found: true, path: null, version: null } };
        const cmd = resolveCommand(p.command, { env: this.baseEnv });
        if (!cmd) return { ...p, ...extra, detected: { found: false, path: null, version: null } };
        const version = await readCliVersion(cmd, { env: this.baseEnv });
        return { ...p, ...extra, detected: { found: true, path: cmd.prefixArgs[0] || cmd.file, version } };
      }),
    );
    const value = { ...base, providers, maxHops: this.maxHops };
    this.detectCache = { at: Date.now(), value };
    return value;
  }

  async discoverProviderModels(providerId, { refresh = false } = {}) {
    const pid = String(providerId || '').trim().toLowerCase();
    const p = PROVIDERS[pid] || acpPresetById(pid);
    if (!p) throw new RunnerHttpError(404, `unknown provider '${pid}'`);
    const cached = this.liveModelsCache.get(pid);
    if (!refresh && cached && Date.now() - cached.at < 10 * 60_000) return cached.result;
    const cmd = p.command ? resolveCommand(p.command, { env: this.baseEnv }) : null;
    const result = await discoverCliModels(pid, cmd, { env: this.baseEnv });
    this.liveModelsCache.set(pid, { at: Date.now(), result });
    return result;
  }

  async updateProviderCli(providerId, { source = 'manual' } = {}) {
    const pid = String(providerId || '').trim().toLowerCase();
    const p = PROVIDERS[pid];
    const spec = CLI_TOOL_SPECS[pid];
    if (!p) throw new RunnerHttpError(404, `unknown provider '${pid}'`);
    if (!spec?.updateArgs) throw new RunnerHttpError(400, spec?.updateNote || `Self-update is not supported for '${pid}'`);
    if (this.cliUpdating.has(pid)) throw new RunnerHttpError(409, `${spec.label} update is already in progress`);
    const busy = [...this.agents.values()].filter((st) => st.config.provider === pid && st.current);
    if (busy.length) {
      throw new RunnerHttpError(409, `Cannot update ${spec.label} while ${busy.map((st) => `@${st.config.id}`).join(', ')} is actively running; wait for the turn to finish or stop it first`);
    }
    const cmd = p.command ? resolveCommand(p.command, { env: this.baseEnv }) : null;
    if (!cmd) throw new RunnerHttpError(404, `${spec.label} binary '${p.command}' is not installed on PATH`);

    this.cliUpdating.add(pid);
    this.#broadcast('providers_updated', { provider: pid, updating: true }, true);
    try {
      const res = await runCliUpdate(pid, cmd, { env: this.baseEnv });
      if (res.ok && res.changed) {
        await Promise.all([...this.agents.values()].filter((st) => st.config.provider === pid && !st.current).map((st) => this.#stopAllSessions(st)));
      }
      this.detectCache = null;
      this.liveModelsCache.delete(pid);
      this.db.updateHubSettings?.({
        lastCliUpdateCheckAt: res.updated_at,
        appendCliUpdateLog: {
          at: res.updated_at, provider: pid, ok: res.ok, changed: res.changed,
          before_version: res.before_version, after_version: res.after_version,
          summary: source === 'auto' ? `[auto] ${res.summary}` : res.summary,
        },
      });
      return res;
    } finally {
      this.cliUpdating.delete(pid);
      this.#broadcast('providers_updated', { provider: pid, updating: false }, true);
    }
  }

  async maybeRunAutoUpdates() {
    if (this.closed || this.paused || typeof this.db.getHubSettings !== 'function') return { ran: false, reason: 'unavailable' };
    const s = this.db.getHubSettings();
    if (!s.autoUpdateClis) return { ran: false, reason: 'disabled' };
    const intervalMs = Math.max(1, Number(s.autoUpdateIntervalHours || 24)) * 3600_000;
    const lastMs = s.lastCliUpdateCheckAt ? Date.parse(s.lastCliUpdateCheckAt) : 0;
    if (lastMs && Date.now() - lastMs < intervalMs) return { ran: false, reason: 'not_due' };
    this.db.updateHubSettings({ lastCliUpdateCheckAt: nowIso() });
    const results = [];
    for (const pid of s.autoUpdateProviders || []) {
      if (this.closed || this.paused) break;
      const p = PROVIDERS[pid];
      if (!p?.command || !CLI_TOOL_SPECS[pid]?.updateArgs || !resolveCommand(p.command, { env: this.baseEnv })) continue;
      if ([...this.agents.values()].some((st) => st.config.provider === pid && st.current)) continue;
      try { results.push(await this.updateProviderCli(pid, { source: 'auto' })); } catch { /* logged in updateProviderCli */ }
    }
    return { ran: true, results };
  }

  // ---------------- Session, queue & worktree helpers ----------------

  #stopChannelSession(st, ch) {
    const entry = st.sessionsByChannel?.get(ch);
    if (!entry) return Promise.resolve();
    st.sessionsByChannel.delete(ch);
    if (!entry.session) return Promise.resolve();
    if (st.session === entry.session) st.session = null;
    return Promise.resolve(entry.session.stop?.()).catch(() => {});
  }

  #stopAllSessions(st) {
    const seen = new Set();
    const stops = [];
    const stopOne = (s) => {
      if (!s || seen.has(s)) return;
      seen.add(s);
      stops.push(Promise.resolve(s.stop?.()).catch(() => {}));
    };
    stopOne(st.session);
    if (st.sessionsByChannel) {
      for (const entry of st.sessionsByChannel.values()) stopOne(entry?.session);
      st.sessionsByChannel.clear();
    }
    st.session = null;
    st.sessionKey = '';
    return Promise.all(stops);
  }

  #cancelQueue(st, { status = 'cancelled', error = '', filter = null } = {}) {
    const kept = [];
    let dropped = 0;
    const ts = nowIso();
    for (const item of st.queue) {
      if (!filter || filter(item)) {
        this.store.updateRun(item.run.id, { status, ...(error ? { error } : {}), ended_at: ts });
        dropped++;
      } else {
        kept.push(item);
      }
    }
    if (dropped) {
      st.queue = kept;
      this.#broadcastQueue(st);
    }
    return dropped;
  }

  #interruptActiveSession(st, ctx, activeSession) {
    const sent = Boolean(activeSession?.interrupt?.());
    this.#scheduleInterruptStop(st, ctx, activeSession);
    return sent;
  }

  #scheduleInterruptStop(st, ctx, activeSession) {
    setTimeout(() => {
      if (st.current === ctx && activeSession) Promise.resolve(activeSession.stop?.()).catch(() => {});
    }, 6000).unref?.();
  }

  #refreshWorktreeCache(st, { force = false } = {}) {
    if (this.closed || st.deleted) return;
    if (!st.config.worktree && !st.worktreePath) {
      st.worktreeCache = { value: null, at: Date.now(), refreshing: false };
      return;
    }
    const cache = (st.worktreeCache ??= { value: null, at: 0, refreshing: false });
    if (cache.refreshing || (!force && cache.at && Date.now() - cache.at < LIMITS.wtCacheTtlMs)) return;
    cache.refreshing = true;
    this.#trackGit(inspectWorktree(st.worktreePath || worktreePathFor(this.config.dataDir, st.config.id), this.baseEnv)
      .then((info) => {
        if (this.closed || st.deleted) return;
        const prev = cache.value;
        cache.value = info;
        cache.at = Date.now();
        if (!prev || ['exists', 'branch', 'head', 'dirty', 'files_changed'].some((k) => prev[k] !== info[k])) {
          this.#broadcast('runners_updated', { agents: this.listAgents(), paused: this.paused });
        }
      })
      .finally(() => { cache.refreshing = false; }));
  }

  #cachedWorktreeView(st) {
    if (!st.config.worktree && !st.worktreePath) return null;
    const wtDir = st.worktreePath || worktreePathFor(this.config.dataDir, st.config.id);
    this.#refreshWorktreeCache(st);
    return st.worktreeCache?.value || { exists: Boolean(st.worktreePath), path: wtDir, branch: '', head: '', dirty: false, files_changed: 0, pending: true };
  }

  // ---------------- Agent views & lifecycle ----------------

  listAgents() {
    return [...this.agents.values()].map((st) => this.#agentView(st));
  }

  #availableModelsFor(st) {
    const c = st.config;
    const seen = new Set();
    const out = [];
    const add = (m) => {
      const id = String(typeof m === 'string' ? m : m?.id || '').trim();
      if (!id || seen.has(id)) return;
      seen.add(id);
      out.push({ id, label: String((typeof m === 'object' && m?.label) || id).trim() });
    };
    if (c.model) add(c.model);
    const cacheKey = c.provider === 'acp' && c.preset ? c.preset : c.provider;
    const liveModels = this.liveModelsCache.get(cacheKey)?.result?.models || this.liveModelsCache.get(c.provider)?.result?.models || [];
    for (const src of [c.fallbackModels || [], st.inventory?.availableModels || [], liveModels, PROVIDERS[c.provider]?.models || []]) {
      for (const m of src) add(m);
    }
    return out;
  }

  #computeMcpHealth(mcpPlan, inventory) {
    if (!mcpPlan) return null;
    const configured = (mcpPlan.loads || []).map((l) => String(l).replace(/\s*\([^)]*\)\s*$/, '').trim()).filter(Boolean);
    const invList = Array.isArray(inventory?.mcpServers) ? inventory.mcpServers : null;
    if (!invList) return { checked: false, connected: [], failed: [], missing: [], configured };
    const byName = new Map(invList.map((s) => [String(s?.name || '').trim().toLowerCase(), s]));
    const connected = [];
    const failed = [];
    const missing = [];
    const seen = new Set();
    const classify = (name, rec) => {
      seen.add(name.toLowerCase());
      const isBad = /fail|error|disconnect|timeout|denied/i.test(String(rec.status || ''));
      (isBad ? failed : connected).push({ name, status: rec.status || (isBad ? 'failed' : 'connected') });
    };
    for (const name of configured) {
      const key = name.toLowerCase();
      const rec = byName.get(key) || (key === 'agent_hub_runner' ? byName.get('agent-hub') : null);
      if (!rec) missing.push(name);
      else classify(name, rec);
    }
    for (const s of invList) {
      const n = String(s?.name || '').trim();
      if (n && !seen.has(n.toLowerCase())) classify(n, s);
    }
    return { checked: true, connected, failed, missing, configured };
  }

  #planMcp(c, cwd) {
    return planUserMcp(c.provider, {
      inherit: c.inheritUserMcp, hubTools: c.hubTools,
      env: { ...this.baseEnv, ...(c.env || {}) }, cwd, preset: c.preset || '', hubPort: this.config.port || null,
    });
  }

  #agentView(st) {
    const c = st.config;
    const session = this.store.getSession(c.uid);
    const anyAlive =
      Boolean(st.session?.alive && st.session.persistent) ||
      [...(st.sessionsByChannel?.values() || [])].some((e) => Boolean(e?.session?.alive && e.session.persistent));
    let mcpPlan = st.mcpPlan;
    if (!mcpPlan) {
      try { mcpPlan = this.#planMcp(c, st.worktreePath || c.cwd || this.config.rootDir || null); } catch { mcpPlan = null; }
    }
    return {
      config: c,
      state: {
        status: st.budgetPaused ? 'budget_paused' : st.authPaused ? 'auth_paused' : !c.enabled ? 'disabled' : st.current ? st.current.status : 'idle',
        budget_paused: Boolean(st.budgetPaused),
        budget_paused_reason: st.budgetPausedReason || null,
        auth_paused: Boolean(st.authPaused),
        auth_paused_reason: st.authPausedReason || '',
        last_error: st.lastError || '',
        last_error_kind: st.lastErrorKind || '',
        last_error_at: st.lastErrorAt || null,
        last_failed_run_id: st.lastFailedRunId || null,
        available_models: this.#availableModelsFor(st),
        queue: st.queue.length,
        run_id: st.current?.run_id || null,
        process_alive: anyAlive,
        session_id: session?.session_id || null,
        recent_logs: st.logs.slice(-8),
        harness: st.inventory,
        terms: checkTerms(c),
        worktree: this.#cachedWorktreeView(st),
        mcp: mcpPlan
          ? {
              provider: mcpPlan.provider, inherit: mcpPlan.inherit, loads: mcpPlan.loads, off: mcpPlan.off,
              warnings: mcpPlan.warnings, notes: mcpPlan.notes, suppressed_count: mcpPlan.suppressedNonHub?.length || 0,
              home: mcpPlan.home || null, health: this.#computeMcpHealth(mcpPlan, st.inventory),
            }
          : null,
      },
    };
  }

  #identityCtx() {
    return {
      db: this.db, aliases: this.config.aliases, defaultHuman: this.config.defaultHuman,
      managed: new Map([...this.agents.values()].map((st) => [st.config.id, st.config])),
      activeWaiters: this.runtime.getActiveWaiters(),
    };
  }

  checkHandle(handle, base = null) {
    const ctx = this.#identityCtx();
    const status = handleStatus(handle, ctx);
    const suggestion = suggestHandle(base || handle, (h) => handleStatus(h, ctx).free);
    return { handle: String(handle || '').toLowerCase(), ...status, suggestion };
  }

  #checkRole(config) {
    if (this.agents.has(config.role) && config.role !== config.id) {
      throw new RunnerHttpError(409, `role '${config.role}' is already the handle of managed agent @${config.role}`);
    }
    const row = this.db.getAgent(config.role);
    if (row && !row.metadata?.managed && !row.metadata?.placeholder) {
      return `@${config.role} belongs to the connected agent @${row.id}, so @${config.role} reaches it, not this role. Use @${config.id} or @${config.role}* for managed instances.`;
    }
    return null;
  }

  createAgent(input) {
    const config = normalizeAgentConfig(input, null);
    const status = handleStatus(config.id, this.#identityCtx());
    const reclaiming = status.kind === 'retired' && input?.reclaim === true;
    if (!status.free && !reclaiming) {
      const { suggestion } = this.checkHandle(config.id);
      const err = new RunnerHttpError(status.kind === 'reserved' || status.kind === 'alias' ? 400 : 409, `${status.detail}. Try @${suggestion}.`);
      err.suggestion = suggestion;
      throw err;
    }
    const warning = this.#checkRole(config);
    config.uid = newInstanceUid();
    if (reclaiming || status.kind === 'placeholder') this.#retireParticipantState(config.id, 'name reused by a new participant');
    this.store.saveAgentConfig(config);
    this.agents.set(config.id, this.#newState(config));
    this.#syncAgentRow(config, 'online');
    this.#broadcastAgents();
    return { ...this.#agentView(this.agents.get(config.id)), warning };
  }

  #codexSerial() {
    if (Date.now() - this.codexLogin.at > 10 * 60_000) this.#refreshCodexLogin();
    return this.codexLogin.kind !== 'api-key';
  }

  #refreshCodexLogin() {
    if (this.codexLogin.checking) return;
    const any = [...this.agents.values()].find((o) => o.config.provider === 'codex');
    const cmd = any ? resolveAgentCommand(any.config, PROVIDERS.codex.command, { env: this.baseEnv }) : null;
    if (!cmd) return;
    this.codexLogin.checking = true;
    const child = spawn(cmd.file, [...cmd.prefixArgs, 'login', 'status'], {
      env: buildChildEnv({}, this.baseEnv), windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const done = () => {
      this.codexLogin = { kind: /api key/i.test(out) ? 'api-key' : /chatgpt/i.test(out) ? 'chatgpt' : 'unknown', at: Date.now(), checking: false };
    };
    child.on('error', done);
    child.on('close', done);
    setTimeout(() => killTree(child), 15000).unref?.();
  }

  #kickCodex(except) {
    for (const o of this.agents.values()) {
      if (o !== except && o.config.provider === 'codex' && !o.current && o.queue.length) setImmediate(() => this.#runNext(o));
    }
  }

  onChannelRenamed(from, to) {
    this.store.renameSessionChannel(from, to);
    for (const st of this.agents.values()) {
      if (st.sessionsByChannel?.has(from)) {
        st.sessionsByChannel.set(to, st.sessionsByChannel.get(from));
        st.sessionsByChannel.delete(from);
      }
      if (st.toldPorts.has(from)) {
        st.toldPorts.set(to, st.toldPorts.get(from));
        st.toldPorts.delete(from);
      }
      if (st.config.channels.includes(from)) {
        st.config = normalizeAgentConfig({ id: st.config.id, channels: st.config.channels.map((c) => (c === from ? to : c)) }, st.config);
        this.store.saveAgentConfig(st.config);
      }
      let changed = false;
      for (const q of st.queue) {
        if (q.msg.channel === from) { q.msg = { ...q.msg, channel: to }; changed = true; }
      }
      if (changed) this.#broadcastQueue(st);
    }
    for (const [k, v] of [...this.hopPauses.entries()]) {
      if (v.channel === from) {
        this.hopPauses.delete(k);
        this.hopPauses.set(`${to}:${v.target}`, { ...v, channel: to });
      }
    }
    this.#broadcastAgents();
  }

  onChannelDeleted(name) {
    const stranded = [];
    this.store.deleteSessionChannel(name);
    for (const st of this.agents.values()) {
      if (st.current?.channel === name) st.current.discardContext = true;
      if (!st.current) this.#stopChannelSession(st, name);
      else st.sessionsByChannel?.delete(name);
      if (st.config.channels.includes(name)) {
        const rest = st.config.channels.filter((c) => c !== name);
        if (!rest.length) stranded.push(st.config.id);
        st.config = normalizeAgentConfig({ id: st.config.id, channels: rest, noChannels: rest.length === 0 }, st.config);
        this.store.saveAgentConfig(st.config);
      }
      this.#cancelQueue(st, { status: 'not_started', error: `#${name} was deleted`, filter: (q) => q.msg.channel === name });
    }
    for (const [k, v] of [...this.hopPauses.entries()]) if (v.channel === name) this.hopPauses.delete(k);
    this.#broadcastAgents();
    return stranded;
  }

  updateAgent(id, patch) {
    const st = this.#requireAgent(id);
    const prev = st.config;
    const config = normalizeAgentConfig({ ...patch, id }, prev);
    const warning = config.role !== prev.role ? this.#checkRole(config) : null;
    this.store.saveAgentConfig(config);
    st.config = config;
    st.mcpPlan = null;
    this.#applyBudgetCap(st, { clearPause: patch?.clearBudgetPause === true });
    const credsOrModelChanged =
      config.apiKeyRef !== prev.apiKeyRef || config.apiKeyEnv !== prev.apiKeyEnv || config.model !== prev.model || config.baseUrl !== prev.baseUrl;
    if (credsOrModelChanged || config.provider !== prev.provider || config.context !== prev.context || config.transport !== prev.transport) {
      this.#invalidateContext(st);
    } else if (config.noChannels || config.channels.length) {
      for (const { channel_id } of this.store.listSessions(config.uid)) {
        const channel = channel_id || 'general';
        if (config.noChannels || !config.channels.includes(channel)) this.#invalidateContext(st, channel);
      }
    }
    if (patch?.enabled === true || patch?.clearAuthPause === true || credsOrModelChanged) {
      this.#clearAuthPause(st, { sync: false, resetBreaker: true });
    }
    if (credsOrModelChanged) {
      st.lastError = '';
      st.lastErrorKind = '';
      this.runtime.autoWake?.resetCircuitBreaker?.(id);
    }
    if (!st.current) this.#stopAllSessions(st).catch(() => {});
    this.#syncAgentRow(config, this.#agentPresence(st), st);
    this.#broadcastAgents();
    return { ...this.#agentView(st), warning };
  }

  deleteAgent(id) {
    const st = this.#requireAgent(id);
    st.deleted = true;
    this.#cancelQueue(st);
    if (st.current) {
      const ctx = st.current;
      st.current = null;
      this.#closeOutRun(st, ctx, 'agent deleted mid-run; check its work');
    }
    const stopP = this.#stopAllSessions(st).catch(() => {});
    this.agents.delete(id);
    this.#clearPrecompacted(st.config.uid);
    for (const [k, v] of [...this.hopPauses.entries()]) if (v.target === id) this.hopPauses.delete(k);
    this.store.deleteAgentConfig(id, st.config.uid);
    if (st.config.worktree || st.worktreePath) {
      stopP
        .then(() => removeAgentWorktree({ repoDir: st.config.cwd || this.config.rootDir, worktreeDir: worktreePathFor(this.config.dataDir, id), force: false, env: this.baseEnv }))
        .catch(() => {});
    }
    this.#retireParticipantState(id, `owner ${id} (${st.config.uid}) was deleted`);
    if (this.db.hasTable?.('channel_members')) this.db.db.prepare('DELETE FROM channel_members WHERE agent_id = ?').run(id);
    const row = this.db.getAgent(id);
    if (row) this.db.upsertAgent({ id, status: 'offline', metadata: { ...row.metadata, managed: false, retired_at: nowIso() } });
    try { this.onAgentDeleted?.(id); } catch { /* ignore */ }
    this.#broadcastAgents();
    return { ok: true };
  }

  interrupt(id) {
    const st = this.#requireAgent(id);
    const dropped = this.#cancelQueue(st);
    if (!st.current) return { ok: true, interrupted: false, dropped };
    st.current.interrupted = true;
    const sent = this.#interruptActiveSession(st, st.current, st.current.session || st.session);
    return { ok: true, interrupted: sent, dropped };
  }

  // Acknowledges a single cancellation request. Only the stored terminal status
  // confirms that a turn has stopped. Never fall back to the agent's last session.
  async cancelRun(runId) {
    const run = this.store.getRun(runId);
    const st = run && this.agents.get(run.agent_id);
    if (this.closed || !st || st.deleted || st.config.uid !== run.instance_uid) return false;
    if (run.status === 'queued') {
      if (!this.#cancelQueue(st, { filter: (item) => item.run.id === runId })) return false;
      this.#broadcastAgents();
      return true;
    }
    const ctx = st.current;
    if (!['running', 'awaiting_approval'].includes(run.status) || ctx?.run_id !== runId) return false;
    if (ctx.cancelRequested) return true;
    if (ctx.interrupted || ctx.requestingCancel) return false;
    if (!ctx.turnSent) {
      // The pre-dispatch guard in #runNext will skip sendTurn.
      ctx.interrupted = true;
    } else {
      ctx.requestingCancel = true;
      try {
        const sent = ctx.session?.interrupt?.();
        if ((typeof sent?.then === 'function' ? await sent : sent) !== true) return false;
      } finally {
        ctx.requestingCancel = false;
      }
      // A synchronous adapter may already have finished the turn.
      if (st.current !== ctx) return ctx.interrupted;
      this.#scheduleInterruptStop(st, ctx, ctx.session);
    }
    ctx.cancelRequested = true;
    this.#expireRunApprovals(ctx, 'cancellation requested', { active: st });
    return true;
  }

  isCancellationRequested(runId) {
    return Boolean(this.#liveCtxByRunId(runId)?.cancelRequested);
  }

  stopChannelRunsForAgent(agentId, channel) {
    const cleanId = cleanHandle(agentId);
    const cleanCh = cleanChannel(channel);
    if (!cleanId || !cleanCh) return { ok: true, interrupted: false, dropped: 0, affected: [] };
    const workspaceId = this.db.getChannel(cleanCh)?.workspace_id || 'default';
    const roster = typeof this.db.getChannelRoster === 'function' ? this.db.getChannelRoster(cleanCh, workspaceId) : null;
    let interruptedAny = false;
    let totalDropped = 0;
    const affected = [];
    for (const st of this.agents.values()) {
      const { id, role } = st.config;
      if (id !== cleanId && !(role === cleanId && !(roster?.members || []).includes(id))) continue;
      this.#invalidateContext(st, cleanCh);
      const dropped = this.#cancelQueue(st, { error: `Removed from #${cleanCh}`, filter: (item) => item.msg?.channel === cleanCh });
      totalDropped += dropped;
      let interrupted = false;
      if (st.current && (st.current.channel === cleanCh || st.current.msg?.channel === cleanCh)) {
        st.current.interrupted = true;
        st.current.kickedFromChannel = cleanCh;
        const activeSession = st.current.session || st.sessionsByChannel?.get(cleanCh)?.session || st.session;
        interrupted = this.#interruptActiveSession(st, st.current, activeSession);
        interruptedAny = true;
      }
      if (dropped || interrupted) affected.push(id);
    }
    if (affected.length) this.#broadcastAgents();
    return { ok: true, interrupted: interruptedAny, dropped: totalDropped, affected };
  }

  #clearPrecompacted(uid, channel = null) {
    if (!uid) return;
    if (channel) {
      this.precompacted.delete(`${uid}:${channel}`);
      return;
    }
    const prefix = `${uid}:`;
    for (const key of [...this.precompacted.keys()]) {
      if (key.startsWith(prefix)) this.precompacted.delete(key);
    }
  }

  #prepareBackgroundCompaction(st, channel, expectedRevision, preEval) {
    if (this.closed || st.deleted || st.current?.channel === channel) return null;
    const c = st.config;
    if (!this.#contextAllowed(st, channel)) return null;
    const saved = this.store.getSession(c.uid, channel);
    if (!saved?.session_id || saved.provider !== c.provider || saved.context_revision !== expectedRevision) return null;
    const key = `${c.uid}:${channel}`;
    const existing = this.precompacted.get(key);
    if (existing && existing.revision === expectedRevision) return existing;
    const brief = buildPrecompactedBrief({
      db: this.db, agentId: c.id, channel, defaultHuman: this.config.defaultHuman,
    });
    if (!brief?.content) return null;
    const entry = {
      revision: expectedRevision,
      content: brief.content,
      contextPct: preEval?.contextPct ?? null,
      prepared_at: brief.prepared_at,
      shouldAutoRotate: Boolean(preEval?.shouldAutoRotate),
    };
    this.precompacted.set(key, entry);
    this.#broadcast('context_precompacted', {
      agent: c.id, channel, context_pct: entry.contextPct, prepared_at: entry.prepared_at, auto_rotate_armed: entry.shouldAutoRotate,
    });
    return entry;
  }

  #invalidateContext(st, channel = null) {
    this.store.invalidateContext(st.config.uid, channel);
    this.#clearPrecompacted(st.config.uid, channel);
    if (st.current && (!channel || st.current.channel === channel)) st.current.discardContext = true;
  }

  #contextAllowed(st, channel) {
    const c = st.config;
    return !c.noChannels && (!c.channels.length || c.channels.includes(channel)) && this.#isAllowedByChannelRoster(st, channel);
  }

  #contextChannel(channel) {
    if (!/^[a-z0-9_-]{1,64}$/.test(channel || '') || channel === 'all') throw new RunnerHttpError(400, 'Choose a channel to inspect context');
    // An unseeded room creates #general lazily. Reads and stale actions must not create it.
    if (channel === 'general' && !this.db.getChannel(channel)) return { name: 'general', workspace_id: 'default' };
    return this.#requireOpenChannel(channel);
  }

  channelContext(channel, { workspaceId, boundAgent, canManage = true } = {}) {
    const ch = this.#contextChannel(channel);
    const workspace = ch.workspace_id || 'default';
    if (workspaceId && workspaceId !== workspace) throw new RunnerHttpError(404, 'Channel does not belong to this workspace');
    if (boundAgent && !this.db.isAgentAllowedInChannel(ch.name, boundAgent, { workspaceId: workspace })) {
      throw new RunnerHttpError(403, 'You do not have access to this channel');
    }
    const contexts = [];
    for (const st of this.agents.values()) {
      const c = st.config;
      if (!this.#contextAllowed(st, ch.name)) continue;
      const saved = this.store.getSession(c.uid, ch.name);
      const live = st.current?.channel === ch.name ? st.current : null;
      const hasSession = Boolean(saved?.session_id && saved.provider === c.provider);
      if (!live && !hasSession) continue;
      const reading = live ? null : saved.reading;
      const usage = live ? (live.discardContext ? null : live.usageLive) : reading?.usage_live;
      const busy = Boolean(st.current || st.finalizing);
      const revision = canManage && !busy ? saved?.context_revision : null;
      const pre = this.precompacted.get(`${c.uid}:${ch.name}`);
      const precompactedReady = Boolean(pre && saved?.context_revision && pre.revision === saved.context_revision);
      contexts.push({
        agent_id: c.id, instance_uid: c.uid, channel: ch.name, revision,
        running: Boolean(live), has_session: hasSession, can_compact: Boolean(revision),
        precompacted_ready: precompactedReady, precompacted_at: precompactedReady ? pre.prepared_at : null,
        run_id: live?.run_id || reading?.run_id || null, model: usage?.model || live?.turnModel || reading?.model || c.model,
        observed_at: usage?.observedAt || null, usage_live: usage || null,
      });
    }
    return { channel: ch.name, workspace_id: workspace, contexts };
  }

  #requireSession(st, channel, expectedRevision) {
    const ch = this.#contextChannel(channel);
    if (!this.#contextAllowed(st, ch.name)) throw new RunnerHttpError(403, 'This agent does not have access to this channel');
    const saved = this.store.getSession(st.config.uid, ch.name);
    if (!saved?.session_id || saved.provider !== st.config.provider ||
      (expectedRevision !== undefined && expectedRevision !== saved.context_revision)) {
      throw new RunnerHttpError(409, 'This session has changed or ended. Review the current context and try again.');
    }
    return saved;
  }

  async resetSession(id, channel = null, expectedRevision = undefined) {
    const st = this.#requireAgent(id);
    if (st.current || st.finalizing) throw new RunnerHttpError(409, 'agent is running; interrupt it first');
    const ch = channel ? cleanChannel(channel) : null;
    if (channel && !ch) throw new RunnerHttpError(400, 'Invalid channel');
    if (expectedRevision !== undefined) this.#requireSession(st, ch, expectedRevision);
    this.store.clearSession(st.config.uid, ch);
    this.#clearPrecompacted(st.config.uid, ch);
    const stopping = ch ? this.#stopChannelSession(st, ch) : this.#stopAllSessions(st);
    this.#clearAuthPause(st, { sync: false });
    this.#syncAgentRow(st.config, st.budgetPaused ? 'offline' : 'online', st);
    this.#broadcastAgents();
    await stopping;
    return { ok: true, channel: ch };
  }

  async compactSession(agentId, channel = '', options = {}) {
    const [result] = await this.compactSessions(channel, [{ agent_id: agentId, revision: options.expectedRevision }], options);
    return result;
  }

  async compactSessions(channel, targets, options = {}) {
    if (!targets.length) return [];
    const ch = cleanChannel(channel);
    const states = targets.map(({ agent_id }) => this.#requireAgent(agent_id));
    const plans = states.map((st, i) => this.#planCompaction(st, ch, targets[i].revision, options));
    let notes;
    try {
      notes = this.store.compactSessions(ch, plans);
    } catch (err) {
      this.#pushLog(states[0], 'compaction', redactSecrets(err.message));
      throw new RunnerHttpError(500, 'Could not save the excerpts. All sessions have been kept.');
    }
    if (!notes) throw new RunnerHttpError(409, 'A session has changed. Review the current context and try again.');
    for (const st of states) this.#clearPrecompacted(st.config.uid, ch);

    // Detach every old process before yielding. A failed transaction leaves them all running.
    const stopping = states.map((st) => this.#stopChannelSession(st, ch));
    this.#broadcastAgents();
    await Promise.all(stopping);
    const compactedAt = nowIso();
    return plans.map(({ memory }, i) => ({
      ok: true, agent_id: memory.agent_id, channel: ch, summary: memory.content,
      memory_id: notes[i].id, compacted_at: compactedAt,
    }));
  }

  #planCompaction(st, ch, expectedRevision, { summary = '', maxMessages = 16 }) {
    if (st.current || st.finalizing) throw new RunnerHttpError(409, 'agent is running; interrupt it first before compacting');
    const agentId = st.config.id;
    const saved = this.#requireSession(st, ch, expectedRevision);
    let compactSummary = redactSecrets(String(summary || '').trim()).slice(0, 3000);
    if (!compactSummary) {
      const pre = this.precompacted.get(`${st.config.uid}:${ch}`);
      if (pre && pre.revision === saved.context_revision && pre.content) {
        compactSummary = pre.content;
      }
    }
    if (!compactSummary) {
      const recent = this.db.filterMessagesForViewer(
        this.db.readMessages({ channel: ch, limit: Math.max(1, Math.min(Number(maxMessages) || 16, 40)) }), agentId,
      );
      const lines = recent
        .filter((m) => !m.meta?.managed_notice)
        .slice(-12)
        .map((m) => `- @${m.sender} (#${m.seq}): ${String(m.body || '').replace(/\s+/g, ' ').trim().slice(0, 180)}`);
      const recentRuns = this.store.listRuns({ agent: agentId, limit: 5 }).filter((r) => r.instance_uid === st.config.uid && r.channel === ch);
      const runLine = recentRuns.length ? `Recent runs: ${recentRuns.map((r) => `${r.id} (${r.status}, $${Number(r.cost_usd || 0).toFixed(4)})`).join(', ')}.` : '';
      compactSummary = redactSecrets(
        [`Session compacted in #${ch} at ${nowIso()}.`, runLine, ...(lines.length ? ['Key recent context:', ...lines] : [])].filter(Boolean).join('\n'),
      ).slice(0, 3500);
    }
    return {
      revision: saved.context_revision,
      memory: {
        agent_id: agentId, owner_uid: st.config.uid, scope: 'private', content: compactSummary,
        tags: ['compaction', `channel:${ch}`], source: 'compaction',
      },
    };
  }

  // ---------------- Visible editable prompt queue & per-channel overrides ----------------

  #serializeQueue(st) {
    return st.queue.map((q, position) => ({
      id: q.id, run_id: q.run.id, agent_id: st.config.id, channel: q.msg.channel,
      trigger_seq: q.msg.seq ?? null, text: q.overrideText ?? q.msg.body ?? '',
      mode: q.mode || 'queue', overrides: q.overrides || null, position, created_at: q.created_at,
    }));
  }

  #broadcastQueue(st) {
    this.#broadcast('run_queue', { agent_id: st.config.id, queue: this.#serializeQueue(st) });
  }

  #finishQueueEdit(st) {
    this.#broadcastQueue(st);
    this.#broadcastAgents();
    return this.#serializeQueue(st);
  }

  listQueue(agentId) {
    return this.#serializeQueue(this.#requireAgent(agentId));
  }

  #findQueueItem(agentId, itemId) {
    const st = this.#requireAgent(agentId);
    const idx = st.queue.findIndex((q) => q.id === itemId || q.run.id === itemId);
    if (idx === -1) throw new RunnerHttpError(404, `queued turn '${itemId}' not found`);
    return { st, idx, item: st.queue[idx] };
  }

  updateQueuedTurn(agentId, itemId, { text, mode, overrides } = {}) {
    const { st, idx, item } = this.#findQueueItem(agentId, itemId);
    if (text !== undefined) {
      const clean = String(text ?? '').trim();
      if (!clean) throw new RunnerHttpError(400, 'queued turn text cannot be empty');
      if (clean.length > 20000) throw new RunnerHttpError(400, 'queued turn text exceeds 20000 characters');
      item.overrideText = clean;
      item.msg = { ...item.msg, body: clean };
    }
    if (mode !== undefined) {
      const m = String(mode).trim().toLowerCase();
      if (m !== 'queue' && m !== 'steer') throw new RunnerHttpError(400, "queue mode must be 'queue' or 'steer'");
      item.mode = m;
      if (m === 'steer' && idx > 0) {
        st.queue.splice(idx, 1);
        const firstNonSteer = st.queue.findIndex((q) => q.mode !== 'steer');
        if (firstNonSteer === -1) st.queue.push(item);
        else st.queue.splice(firstNonSteer, 0, item);
      }
    }
    if (overrides !== undefined) item.overrides = overrides && typeof overrides === 'object' ? { ...overrides } : null;
    const queue = this.#finishQueueEdit(st);
    return { ok: true, item: queue.find((q) => q.id === item.id) || null, queue };
  }

  reorderQueue(agentId, orderedIds) {
    const st = this.#requireAgent(agentId);
    if (!Array.isArray(orderedIds)) throw new RunnerHttpError(400, 'orderedIds must be an array of queue item ids');
    const byId = new Map();
    for (const q of st.queue) { byId.set(q.id, q); byId.set(q.run.id, q); }
    const next = [];
    const seen = new Set();
    for (const rawId of orderedIds) {
      const item = byId.get(String(rawId));
      if (!item) throw new RunnerHttpError(400, `unknown queued turn id '${rawId}'`);
      if (!seen.has(item)) { seen.add(item); next.push(item); }
    }
    for (const q of st.queue) if (!seen.has(q)) next.push(q);
    st.queue = next;
    return { ok: true, queue: this.#finishQueueEdit(st) };
  }

  removeQueuedTurn(agentId, itemId) {
    const { st, idx } = this.#findQueueItem(agentId, itemId);
    const [removed] = st.queue.splice(idx, 1);
    this.store.updateRun(removed.run.id, { status: 'cancelled', error: 'removed from queue', ended_at: nowIso() });
    return { ok: true, removed: removed.id, queue: this.#finishQueueEdit(st) };
  }

  setChannelOverrides(agentId, channel, overrides = null) {
    const st = this.#requireAgent(agentId);
    const ch = String(channel || 'general').trim() || 'general';
    if (!overrides || typeof overrides !== 'object' || !Object.keys(overrides).length) {
      if (st.channelOverrides.get(ch)?.model) this.#invalidateContext(st, ch);
      st.channelOverrides.delete(ch);
      this.#broadcastAgents();
      return { ok: true, agent_id: agentId, channel: ch, overrides: null };
    }
    const clean = {};
    if (overrides.model !== undefined) clean.model = String(overrides.model || '').trim();
    if (overrides.effort !== undefined) clean.effort = String(overrides.effort || '').trim();
    if (overrides.approvalMode !== undefined) {
      const am = String(overrides.approvalMode || '').trim();
      if (am === 'yolo') throw new RunnerHttpError(400, "cannot enable 'yolo' via channel override; update agent config with confirmYolo: true");
      if (am && !(PROVIDERS[st.config.provider]?.approvalModes || []).includes(am)) {
        throw new RunnerHttpError(400, `invalid approvalMode '${am}' for provider '${st.config.provider}'`);
      }
      if (am) clean.approvalMode = am;
    }
    if (overrides.planMode !== undefined) clean.planMode = Boolean(overrides.planMode);
    if (overrides.worktreeCwd !== undefined) clean.worktreeCwd = String(overrides.worktreeCwd || '').trim();
    if ((st.channelOverrides.get(ch)?.model || st.config.model) !== (clean.model || st.config.model)) this.#invalidateContext(st, ch);
    st.channelOverrides.set(ch, clean);
    this.#broadcastAgents();
    return { ok: true, agent_id: agentId, channel: ch, overrides: clean };
  }

  getChannelOverrides(agentId, channel = 'general') {
    const st = this.#requireAgent(agentId);
    return st.channelOverrides.get(String(channel || 'general').trim() || 'general') || null;
  }

  getRunEvents(runId, { beforeSeq = null } = {}) {
    const ctx = this.#liveCtxByRunId(runId);
    const run = ctx ? null : this.store.getRun(runId);
    if (!ctx && !run) return null;
    const useLive = ctx && beforeSeq == null;
    const events = useLive ? ctx.events.slice() : this.store.getRunEvents(runId, { limit: LIMITS.events + 1, beforeSeq }) || [];
    const hasMore = useLive ? ctx.eventsTruncated : events.length > LIMITS.events;
    if (events.length > LIMITS.events) events.shift();
    const base = { run_id: runId, live: Boolean(ctx), events, next_before_seq: hasMore ? events[0].seq : null };
    return ctx
      ? {
          ...base, timeline: ctx.timeline.slice(),
          thinking: ctx.thinking ? redactSecrets(ctx.thinking).slice(0, 4000) : '',
          plan: ctx.plan || [], usage_live: ctx.usageLive || null,
          checkpoint_before: ctx.checkpointBefore || null, checkpoint_after: ctx.checkpointAfter || null,
        }
      : {
          ...base, timeline: this.store.getRunTimeline(runId) || [],
          checkpoint_before: run.checkpoint_before || null, checkpoint_after: run.checkpoint_after || null,
        };
  }

  liveRuns() {
    return [...this.live.values()];
  }

  /** Folders that running turns are working in. */
  activeWorkdirs() {
    return [...this.agents.values()]
      .filter((st) => st.current)
      .map((st) => st.current.resolvedWorktreeCwd || st.worktreePath || st.current.effectiveCwd)
      .filter(Boolean);
  }

  pause({ interruptRunning = false } = {}) {
    this.paused = true;
    let interrupted = 0;
    if (interruptRunning) {
      for (const st of this.agents.values()) {
        if (st.current) { this.interrupt(st.config.id); interrupted++; }
      }
    }
    this.#broadcastAgents();
    return { ok: true, paused: true, interrupted };
  }

  stopAll({ pause = false } = {}) {
    if (pause) this.paused = true;
    let interrupted = 0;
    let dropped = 0;
    const affected = [];
    for (const st of this.agents.values()) {
      const hasWork = Boolean(st.current || st.queue.length);
      if (!hasWork) continue;
      const res = this.interrupt(st.config.id);
      if (res.interrupted) interrupted += 1;
      dropped += Number(res.dropped || 0);
      affected.push(st.config.id);
    }
    if (affected.length || pause) this.#broadcastAgents();
    return { ok: true, paused: this.paused, interrupted, dropped, affected };
  }

  #activeRunCount() {
    let n = 0;
    for (const st of this.agents.values()) if (st.current || st.finalizing) n += 1;
    return n;
  }

  #pendingApprovalsForAgent(agentId) {
    let n = 0;
    for (const p of this.pendingApprovals.values()) if (p.agentId === agentId) n += 1;
    return n;
  }

  setMemoryPressurePolicy({ concurrencyCap = null, paused = false } = {}) {
    const cap = Number.isInteger(concurrencyCap) && concurrencyCap > 0 ? concurrencyCap : null;
    const nextPaused = Boolean(paused);
    const changed = cap !== this.memoryConcurrencyCap || nextPaused !== this.memoryPaused;
    this.memoryConcurrencyCap = cap;
    this.memoryPaused = nextPaused;
    if (changed) {
      this.#broadcastAgents();
      if (!this.memoryPaused && !this.paused && !this.closed) {
        for (const st of this.agents.values()) {
          if (!st.current && st.queue.length) setImmediate(() => this.#runNext(st));
        }
      }
    }
    return { concurrency_cap: this.memoryConcurrencyCap, memory_paused: this.memoryPaused };
  }

  getSessionFootprintInventory() {
    const nowMs = Date.now();
    const out = [];
    for (const st of this.agents.values()) {
      if (st.deleted || !st.sessionsByChannel) continue;
      const pendingApprovals = this.#pendingApprovalsForAgent(st.config.id);
      for (const [channel, entry] of st.sessionsByChannel.entries()) {
        const s = entry?.session;
        if (!s || !s.alive) continue;
        const pid = Number.isInteger(s.child?.pid) ? s.child.pid : null;
        const busy = Boolean(s.busy || (st.current && (st.current.session === s || st.current.channel === channel)));
        const lastAt = Number(entry.lastActivityAt || nowMs);
        const saved = typeof this.store?.getSession === 'function' ? this.store.getSession(st.config.uid, channel) : null;
        out.push({
          agent_id: st.config.id,
          channel,
          provider: st.config.provider,
          pid,
          busy,
          persistent: Boolean(s.persistent),
          resumable: Boolean(saved?.session_id || s.sessionId),
          idle_ms: busy ? 0 : Math.max(0, nowMs - lastAt),
          pending_approvals: pendingApprovals,
        });
      }
    }
    return out;
  }

  async hibernateIdleSessions({ idleMs = 15 * 60_000, maxWarmPerAgent = 2 } = {}) {
    const nowMs = Date.now();
    const minIdle = Math.max(0, Number(idleMs) || 0);
    const maxWarm = Math.max(0, Number.isFinite(Number(maxWarmPerAgent)) ? Math.floor(Number(maxWarmPerAgent)) : 2);
    const toStop = [];
    for (const st of this.agents.values()) {
      if (st.deleted || !st.sessionsByChannel || st.current || st.finalizing) continue;
      if (this.#pendingApprovalsForAgent(st.config.id) > 0) continue;
      const idleEntries = [];
      for (const [channel, entry] of st.sessionsByChannel.entries()) {
        const s = entry?.session;
        if (!s || !s.alive || !s.persistent || s.busy) continue;
        const lastAt = Number(entry.lastActivityAt || 0);
        idleEntries.push({ channel, lastAt, idleFor: Math.max(0, nowMs - lastAt) });
      }
      idleEntries.sort((a, b) => b.lastAt - a.lastAt);
      idleEntries.forEach((item, idx) => {
        if (idx >= maxWarm || item.idleFor >= minIdle) toStop.push({ st, channel: item.channel });
      });
    }
    let hibernated = 0;
    const stopped = [];
    for (const { st, channel } of toStop) {
      if (st.current || st.finalizing || st.deleted) continue;
      const cur = st.sessionsByChannel?.get(channel);
      if (!cur?.session?.alive || cur.session.busy) continue;
      await this.#stopChannelSession(st, channel);
      hibernated += 1;
      stopped.push({ agent_id: st.config.id, channel });
    }
    if (hibernated > 0) this.#broadcastAgents();
    return { ok: true, hibernated, stopped };
  }

  resume() {
    this.paused = false;
    this.#broadcastAgents();
    for (const st of this.agents.values()) {
      if (!st.current && st.queue.length) setImmediate(() => this.#runNext(st));
    }
    return { ok: true, paused: false };
  }

  budgetSummary(now = new Date()) {
    const since = todayUtcIso(now);
    const byId = new Map(this.store.dailySpend(since).map((r) => [r.agent_id, { spent_usd: Number(r.spent_usd || 0), runs: Number(r.runs || 0) }]));
    const by_agent = [];
    for (const st of this.agents.values()) {
      const id = st.config.id;
      const rec = byId.get(id) || { spent_usd: 0, runs: 0 };
      const cap = st.config.dailyBudgetUsd ?? null;
      by_agent.push({ agent_id: id, spent_usd: roundUsd(rec.spent_usd), runs: rec.runs, daily_budget_usd: cap, exceeded: cap != null && rec.spent_usd >= cap });
      byId.delete(id);
    }
    for (const [id, rec] of byId.entries()) {
      by_agent.push({ agent_id: id, spent_usd: roundUsd(rec.spent_usd), runs: rec.runs, daily_budget_usd: null, exceeded: false });
    }
    return { paused: this.paused, since, total_usd: roundUsd(by_agent.reduce((s, x) => s + x.spent_usd, 0)), by_agent };
  }

  usageSummary({ days = 7 } = {}) {
    const raw = this.store.usageSummary({ days });
    const periodMap = new Map(raw.agentRows.map((r) => [r.agent_id, r]));
    const todayMap = new Map(raw.todayRows.map((r) => [r.agent_id, r]));
    const makeRow = (id, p, t, meta = { provider: '', model: '', cap: null }) => {
      const todayUsd = roundUsd(t?.spent_usd);
      return {
        agent_id: id, provider: meta.provider, model: meta.model,
        spent_usd: roundUsd(p?.spent_usd), runs: Number(p?.runs || 0),
        input_tokens: Number(p?.input_tokens || 0), output_tokens: Number(p?.output_tokens || 0),
        today_usd: todayUsd, today_runs: Number(t?.runs || 0),
        daily_budget_usd: meta.cap, exceeded: meta.cap != null && todayUsd >= meta.cap,
      };
    };
    const by_agent = [];
    for (const st of this.agents.values()) {
      const id = st.config.id;
      by_agent.push(makeRow(id, periodMap.get(id), todayMap.get(id), { provider: st.config.provider, model: st.config.model || '', cap: st.config.dailyBudgetUsd ?? null }));
      periodMap.delete(id);
      todayMap.delete(id);
    }
    for (const [id, p] of periodMap.entries()) by_agent.push(makeRow(id, p, todayMap.get(id)));
    by_agent.sort((a, b) => b.spent_usd - a.spent_usd || b.runs - a.runs || a.agent_id.localeCompare(b.agent_id));
    const sum = (k) => by_agent.reduce((s, x) => s + x[k], 0);
    const totals = {
      spent_usd: roundUsd(sum('spent_usd')), runs: sum('runs'),
      input_tokens: sum('input_tokens'), output_tokens: sum('output_tokens'),
      today_usd: roundUsd(sum('today_usd')), today_runs: sum('today_runs'),
    };
    return { paused: this.paused, days: raw.days, since: raw.since, today: raw.today, totals, daily: raw.daily, by_agent };
  }

  async systemHealth() {
    const entries = [
      { label: 'Hub data', path: this.config.dataDir },
      { label: 'Hub workspace', path: this.config.rootDir },
      ...[...this.agents.values()].filter((st) => st.config.enabled && st.config.cwd).map((st) => ({ label: `@${st.config.id}`, path: st.config.cwd })),
    ];
    return { ...(await checkDiskHealth(entries)), paused: this.paused, protected_folders: this.config.runners?.protectedFolders || [] };
  }

  decideApproval(
    approvalId,
    { decision, message = '', note = '', by = '', saveRule = false, remember = false, ruleScope = 'agent', rulePattern = '', ruleCwdPrefix = undefined, updatedInput = undefined } = {},
  ) {
    const pending = this.pendingApprovals.get(approvalId);
    const record = this.store.getApproval(approvalId);
    if (!record) throw new RunnerHttpError(404, `approval '${approvalId}' not found`);
    if (!pending || record.status !== 'pending') throw new RunnerHttpError(409, `approval '${approvalId}' is already ${record.status}`);
    if (!['allow', 'allow_always', 'deny'].includes(decision)) throw new RunnerHttpError(400, 'decision must be one of allow, allow_always, deny');
    const shouldSaveRule = Boolean(saveRule || remember);
    if ((decision === 'allow_always' || shouldSaveRule) && record.protected) {
      throw new RunnerHttpError(400, 'protected actions can only be allowed once');
    }
    const effectiveNote = String(message || note || '').trim();
    const st = this.agents.get(pending.agentId);
    let saved_rule = null;
    if (decision !== 'deny' && shouldSaveRule) {
      const derivedPattern = String(
        rulePattern || (Array.isArray(record.input?.command) ? record.input.command.join(' ') : record.input?.command) || record.summary || '',
      ).trim();
      const derivedCwd = ruleCwdPrefix !== undefined ? String(ruleCwdPrefix || '') : String(record.input?.cwd || st?.worktreePath || st?.config?.cwd || '');
      const norm = normalizeApprovalRule({ agent_id: ruleScope === 'all' ? '*' : record.agent_id, tool_name: record.tool_name, pattern: derivedPattern, cwd_prefix: derivedCwd });
      saved_rule = this.store.createApprovalRule({ ...norm, created_by: by });
    }
    clearTimeout(pending.timer);
    this.pendingApprovals.delete(approvalId);
    const resolved = this.store.resolveApproval(approvalId, { status: decision === 'deny' ? 'denied' : 'allowed', decided_by: by, note: effectiveNote });
    const targetSession = pending.session || st?.current?.session || st?.session;
    if (record.tool_name === 'ExitPlanMode' && decision !== 'deny' && st?.current?.run_id === record.run_id) this.#leavePlanMode(st.current);
    const forwardedUpdatedInput = updatedInput && typeof updatedInput === 'object' ? updatedInput : undefined;
    const ok = targetSession?.respondPermission(pending.requestId, {
      behavior: decision === 'deny' ? 'deny' : 'allow',
      always: decision === 'allow_always',
      message: effectiveNote ? `The human declined and said: ${effectiveNote}` : undefined,
      ...(forwardedUpdatedInput ? { updatedInput: forwardedUpdatedInput } : {}),
    });
    this.#afterApproval(st, resolved);
    return { ok: Boolean(ok), approval: resolved, ...(saved_rule ? { saved_rule } : {}) };
  }

  /** Once a plan is approved the rest of the turn may carry it out. Each edit still asks, as in "Ask first". */
  #leavePlanMode(ctx) {
    ctx.effectiveMode = 'ask';
    ctx.planMode = false;
    this.#setLive(ctx, { approvalMode: 'ask', planMode: false });
    this.#broadcast('run_status', { run_id: ctx.run_id, status: this.live.get(ctx.run_id)?.status || 'running', approvalMode: 'ask' });
  }

  #afterApproval(st, approval) {
    if (!approval) return;
    const view = this.live.get(approval.run_id);
    if (view) {
      view.approvals = view.approvals.map((a) => (a.id === approval.id ? approval : a));
      if (!view.approvals.some((a) => a.status === 'pending')) view.status = 'running';
      this.#broadcast('run_status', { run_id: view.run_id, status: view.status });
    }
    if (st?.current?.run_id === approval.run_id && !view?.approvals.some((a) => a.status === 'pending')) {
      st.current.status = 'running';
      this.store.updateRun(approval.run_id, { status: 'running' });
    }
    this.#broadcast('approval_resolved', { approval });
    this.#broadcast('runners_updated', { agents: this.listAgents() });
  }

  // ---------------- Routing, relay gate & hop ceiling ----------------

  #isAllowedByChannelRoster(st, channel, { isBroadcastAll = false } = {}) {
    if (typeof this.db.isAgentAllowedInChannel !== 'function') return true;
    const workspaceId = this.db.getChannel(channel)?.workspace_id || 'default';
    const { id, role } = st.config;
    const roster = typeof this.db.getChannelRoster === 'function' ? this.db.getChannelRoster(channel, workspaceId) : null;
    if (roster?.kicked?.includes(id)) return false;
    if (roster?.members?.includes(id)) return this.db.isAgentAllowedInChannel(channel, id, { workspaceId, isBroadcastAll });
    if (roster?.restricted) return false;
    if (role && role !== id && roster?.kicked?.includes(role)) return false;
    return this.db.isAgentAllowedInChannel(channel, id, { workspaceId, isBroadcastAll });
  }

  #isHumanSender(msg) {
    const sender = String(msg?.sender || '').trim().toLowerCase();
    const defaultHuman = String(this.config.defaultHuman || 'human').trim().toLowerCase();
    if (msg?.meta?.human === true || msg?.meta?.human_teammate === true) return true;
    if (msg?.meta?.actor === 'human' && sender === defaultHuman) return true;
    if (sender === 'human' || sender === 'owner' || sender === 'user') return true;
    return Boolean(sender && sender === defaultHuman && msg?.meta?.managed !== true);
  }

  #handleHopCeiling(st, msg, hop) {
    const sender = String(msg?.sender || '').trim();
    const activeLeases =
      typeof this.db.listClaims === 'function' && sender ? this.db.listClaims({ status: 'active' }).filter((c) => c.owner === sender && !c.expired) : [];
    const scopePaths = [...new Set(activeLeases.flatMap((c) => (Array.isArray(c.paths) && c.paths.length ? c.paths : [c.file_path || c.target || c.scope_key])).map((p) => String(p || '').trim()).filter(Boolean))];
    const leaseNote = activeLeases.length
      ? ` Active file leases still held by @${sender}: ${scopePaths.slice(0, 4).map((p) => `\`${p}\``).join(', ')}${scopePaths.length > 4 ? ` (+${scopePaths.length - 4} more)` : ''} (release in Scopes or click Resume).`
      : '';
    this.#notice(msg, `\`${st.config.id}\` was not started: this conversation already passed ${this.maxHops} agent-to-agent hops. Mention it yourself to continue.${leaseNote}`, st.config.id);
    const active_leases = activeLeases.map((c) => ({
      id: c.id, scope: c.scope_key || (Array.isArray(c.paths) && c.paths[0]) || c.target || '',
      scope_key: c.scope_key || '', target: c.target || '', paths: Array.isArray(c.paths) ? c.paths : [],
      owner: c.owner, expires_at: c.expires_at || null, worktree: c.worktree || '',
    }));
    const common = { channel: msg.channel, seq: msg.seq ?? null, from: sender, target: st.config.id, hop, maxHops: this.maxHops, active_leases };
    this.hopPauses.set(`${msg.channel}:${st.config.id}`, {
      ...common, agent: st.config.id, max_hops: this.maxHops, paused_at: nowIso(),
      reason: `${this.maxHops}-hop ceiling reached (${sender ? `@${sender} -> ` : ''}@${st.config.id})`,
    });
    if (this.hopPauses.size > 200) this.hopPauses.delete(this.hopPauses.keys().next().value);
    this.#broadcast('hop_ceiling', common);
  }

  #requirePendingRelay(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new RunnerHttpError(400, 'relay id is required');
    const existing = typeof this.db.getPendingRelay === 'function' ? this.db.getPendingRelay(cleanId) : null;
    if (!existing) throw new RunnerHttpError(404, `Pending relay '${cleanId}' not found`);
    if (existing.status !== 'pending') throw new RunnerHttpError(409, `Relay '${cleanId}' is already '${existing.status}'`);
    return { cleanId, existing };
  }

  #resolveRelay(cleanId, patch) {
    const relay = this.db.resolvePendingRelay(cleanId, patch);
    if (!relay) throw new RunnerHttpError(409, `Relay '${cleanId}' is no longer pending`);
    this.#broadcast('relay_resolved', { relay, channel: relay.channel }, true);
    return relay;
  }

  approveRelay(id, { edited_body } = {}) {
    const { cleanId, existing } = this.#requirePendingRelay(id);
    const st = this.#requireAgent(existing.target_agent);
    if (!st.config.enabled) throw new RunnerHttpError(409, `managed agent '${existing.target_agent}' is disabled`);
    const relay = this.#resolveRelay(cleanId, { status: 'approved', edited_body: typeof edited_body === 'string' ? edited_body.trim() : '' });
    const sourceMsg = relay.source_seq && typeof this.db.getMessage === 'function' ? this.db.getMessage(relay.source_seq) : null;
    const dispatchMsg = {
      ...(sourceMsg ? { reply_to: sourceMsg.reply_to ?? null, kind: sourceMsg.kind || 'chat', subject: sourceMsg.subject || '', files: sourceMsg.files || [] } : {}),
      seq: relay.source_seq, channel: relay.channel, sender: relay.from_agent, body: relay.edited_body || relay.original_body,
      meta: { ...(sourceMsg?.meta && typeof sourceMsg.meta === 'object' ? sourceMsg.meta : {}), hop: relay.hop, relay_approved: true, relay_id: relay.id },
    };
    const enq = this.#enqueue(st, dispatchMsg, relay.hop);
    return { ok: true, relay, run_id: enq?.run_id || null };
  }

  dropRelay(id) {
    const { cleanId } = this.#requirePendingRelay(id);
    return { ok: true, relay: this.#resolveRelay(cleanId, { status: 'dropped' }) };
  }

  resumeHopCeiling({ channel = '', seq = null, agent = '' } = {}) {
    const cleanAgent = cleanHandle(agent);
    if (!cleanAgent) throw new RunnerHttpError(400, 'agent is required');
    const st = this.#requireAgent(cleanAgent);
    if (!st.config.enabled) throw new RunnerHttpError(409, `managed agent '${cleanAgent}' is disabled`);
    let cleanCh = cleanChannel(channel);
    let msg = null;
    const validMsg = (s) => {
      const m = s && typeof this.db.getMessage === 'function' ? this.db.getMessage(s) : null;
      return m && !m.deleted_at ? m : null;
    };
    if (seq !== null && seq !== undefined && seq !== '') {
      const numSeq = Number(seq);
      if (!Number.isInteger(numSeq) || numSeq <= 0) throw new RunnerHttpError(400, 'seq must be a positive integer');
      msg = validMsg(numSeq);
      if (!msg) throw new RunnerHttpError(404, `message #${numSeq} not found`);
      if (!cleanCh) cleanCh = msg.channel;
    } else {
      if (!cleanCh) {
        for (const p of this.hopPauses.values()) {
          if (p.target === cleanAgent) { cleanCh = p.channel; msg = validMsg(p.seq); break; }
        }
      }
      if (!msg && cleanCh) {
        msg = validMsg(this.hopPauses.get(`${cleanCh}:${cleanAgent}`)?.seq);
        if (!msg && typeof this.db.readMessages === 'function') {
          const recent = this.db.readMessages({ channel: cleanCh, limit: 20 });
          const nonNotice = recent.filter((m) => m.sender !== 'system' && !m.meta?.managed_notice);
          msg = nonNotice.at(-1) || recent.at(-1) || null;
        }
      }
      if (!msg) throw new RunnerHttpError(404, cleanCh ? `no message found in #${cleanCh} to resume` : 'channel or seq is required');
    }
    this.hopPauses.delete(`${msg.channel}:${cleanAgent}`);
    if (cleanCh && cleanCh !== msg.channel) this.hopPauses.delete(`${cleanCh}:${cleanAgent}`);
    const enq = this.#enqueue(st, { ...msg, meta: { ...(msg.meta && typeof msg.meta === 'object' ? msg.meta : {}), hop: 0, hop_resumed: true, manual_wake: true } }, 0);
    return { ok: Boolean(enq?.queued), queued: Boolean(enq?.queued), run_id: enq?.run_id || null, channel: msg.channel, seq: msg.seq, agent: cleanAgent, ...(enq?.reason ? { reason: enq.reason } : {}) };
  }

  getPausedAgents() {
    const out = [];
    const now = Date.now();
    const makeEntry = (id, display_name, reason, detail, extra = {}) => ({
      id, agent: id, display_name, reason, detail, channel: '', seq: null, from: '', hop: null,
      max_hops: this.maxHops, paused_at: null, last_failed_run_id: null, ...extra,
    });
    for (const st of this.agents.values()) {
      const id = st.config.id;
      const name = st.config.display_name || id;
      const errMeta = { paused_at: st.lastErrorAt || null, last_failed_run_id: st.lastFailedRunId || null };
      if (st.authPaused) {
        out.push(makeEntry(id, name, 'auth', st.authPausedReason || 'Authentication error — sign in or rotate API key', errMeta));
      } else if (st.budgetPaused) {
        out.push(makeEntry(id, name, 'budget', st.budgetPausedReason || 'Budget cap reached', errMeta));
      } else if (!st.current && st.lastError && ['rate_limit', 'quota', 'process_crash'].includes(st.lastErrorKind)) {
        out.push(makeEntry(id, name, st.lastErrorKind === 'process_crash' ? 'crash' : 'rate_limit', st.lastError, errMeta));
      } else if ((st.recentRuns || []).filter((t) => now - t < LIMITS.rateWindowMs).length >= LIMITS.rateMaxRuns) {
        out.push(makeEntry(id, name, 'rate_limit', `Rate-limited (${LIMITS.rateMaxRuns} runs per minute)`, { paused_at: nowIso(), last_failed_run_id: st.lastFailedRunId || null }));
      }
    }
    for (const p of this.hopPauses.values()) {
      const st = this.agents.get(p.target);
      out.push(makeEntry(p.target, st?.config?.display_name || p.target, 'hop_ceiling', p.reason, {
        channel: p.channel, seq: p.seq, from: p.from, hop: p.hop, max_hops: p.max_hops, paused_at: p.paused_at,
      }));
    }
    return out;
  }

  #blockReasonFor(st, msg, { isBroadcastAll = false, isManualWake = false, disabledReason = 'runner_disabled', allowSelfManual = false } = {}) {
    if (!st.config.enabled) return disabledReason;
    if (st.config.noChannels) return 'no_channels';
    if (st.authPaused && !isManualWake) return 'auth_paused';
    if (st.budgetPaused) return 'budget_paused';
    if (msg.sender === st.config.id && !(allowSelfManual && isManualWake)) return 'self_mention';
    if (st.config.channels.length && !st.config.channels.includes(msg.channel)) return 'channel_not_configured';
    if (!this.#isAllowedByChannelRoster(st, msg.channel, { isBroadcastAll })) return 'channel_roster_blocked';
    return null;
  }

  #maybeQueueRelay(st, msg, hop) {
    if (typeof this.db.createPendingRelay !== 'function') return null;
    const relay = this.db.createPendingRelay({
      channel: msg.channel, source_seq: msg.seq, from_agent: msg.sender,
      target_agent: st.config.id, original_body: msg.body || '', hop,
    });
    this.#broadcast('relay_pending', { relay, channel: relay.channel }, true);
    return relay;
  }

  wakeAgent(id, msg) {
    if (this.closed || !msg || msg.deleted_at) return { ok: false, queued: false, reason: 'closed' };
    const st = this.#requireAgent(id);
    if (this.paused) return { ok: false, queued: false, reason: 'runners_paused' };
    const isManualWake = Boolean(msg.meta?.manual_wake);
    if (isManualWake) this.#clearAuthPause(st, { broadcast: true });
    if (this.db.getChannel(msg.channel)?.archived) return { ok: false, queued: false, reason: 'channel_archived' };
    if (msg.meta?.blind_sealed === true && msg.sender !== st.config.id) return { ok: false, queued: false, reason: 'blind_sealed' };
    const blocked = this.#blockReasonFor(st, msg, {
      isBroadcastAll: Boolean(msg.meta?.mention_all), isManualWake, disabledReason: 'disabled', allowSelfManual: true,
    });
    if (blocked) return { ok: false, queued: false, reason: blocked };
    const hop = this.#isHumanSender(msg) ? 0 : Number(msg.meta?.hop || 0);
    if (hop >= this.maxHops) {
      this.#handleHopCeiling(st, msg, hop);
      return { ok: false, queued: false, reason: 'max_hops_reached' };
    }
    if (!isManualWake && msg.meta?.relay_approved !== true && !this.#isHumanSender(msg) && this.db.getChannelRelayMode?.(msg.channel) === 'review') {
      const relay = this.#maybeQueueRelay(st, msg, hop);
      if (relay) return { ok: true, queued: false, status: 'pending_relay', relay_id: relay.id };
    }
    return this.#enqueue(st, msg, hop);
  }

  onMessage(msg) {
    const deliveries = [];
    if (this.closed || !msg || msg.deleted_at || msg.sender === 'system' || msg.meta?.managed_notice || msg.meta?.blind_sealed === true) return deliveries;
    if (this.db.getChannel(msg.channel)?.archived) return deliveries;
    const unresolved = Array.isArray(msg.meta?.unresolved_mentions) ? msg.meta.unresolved_mentions : [];
    if (unresolved.length) {
      this.#notice(msg, `${unresolved.map((u) => `\`${u}\``).join(', ')} did not match any agent with that role, so it was not delivered. Use the exact handle (for example \`codex-2\`) or \`role#handle\` of an existing instance.`, 'unresolved');
    }
    const isHumanSender = this.#isHumanSender(msg);
    const msgHop = isHumanSender ? 0 : Number(msg.meta?.hop || 0);
    const senderState = this.agents.get(msg.sender);
    const hop = isHumanSender ? 0 : senderState?.current ? Math.max(msgHop, senderState.current.hop + 1) : msgHop;
    const fromManaged = !isHumanSender && (Boolean(senderState) || msg.meta?.managed === true);
    const fromHuman = (msg.meta?.actor === 'human' && msg.sender === this.config.defaultHuman) || msg.meta?.human_teammate === true;
    const isManualWake = Boolean(msg.meta?.manual_wake);
    const isMentionAll = msg.meta?.mention_all === true;
    const directMentionList = isMentionAll ? (Array.isArray(msg.meta?.direct_mentions) ? msg.meta.direct_mentions : []) : msg.mentions || [];
    const blockFor = (st, isBroadcastAll = false) => this.#blockReasonFor(st, msg, { isBroadcastAll, isManualWake });
    const eligible = (st, isBroadcastAll = false) => blockFor(st, isBroadcastAll) === null;
    const targets = new Set();

    for (const st of this.agents.values()) {
      const c = st.config;
      if (directMentionList.includes(c.id) || (msg.to || []).includes(c.id)) {
        if (isManualWake) this.#clearAuthPause(st, { broadcast: true });
        const reason = blockFor(st, false);
        if (!reason) targets.add(st);
        else if (reason === 'budget_paused') {
          const spent = typeof this.db.getAgentTotalSpend === 'function' ? this.db.getAgentTotalSpend(c.id).cost_usd : 0;
          const errText = st.budgetPausedReason || `budget cap reached ($${spent.toFixed(4)} / ${c.maxBudgetUsd != null ? `$${c.maxBudgetUsd.toFixed(2)}` : 'configured cap'})`;
          const run = this.store.createRun({ agent_id: c.id, instance_uid: c.uid, channel: msg.channel, trigger_seq: msg.seq, hop });
          this.store.updateRun(run.id, { status: 'not_started', error: errText, ended_at: nowIso() });
          this.#notice(msg, `\`${c.id}\` is budget-paused: ${errText}. Raise or clear its spending cap in Agents to resume.`, `${c.id}:maxbudget`);
          deliveries.push({ agent: c.id, status: 'blocked', reason: 'budget_paused', via: 'managed' });
        } else if (reason !== 'self_mention') {
          deliveries.push({ agent: c.id, status: 'blocked', reason, via: 'managed' });
        }
      } else if ((isMentionAll && !fromManaged && eligible(st, true)) || (c.trigger === 'channel' && fromHuman && eligible(st, false))) {
        targets.add(st);
      }
    }

    const roles = new Map();
    for (const st of this.agents.values()) {
      if (!roles.has(st.config.role)) roles.set(st.config.role, []);
      roles.get(st.config.role).push(st);
    }
    const { one, all } = parseRoleMentions(`${msg.subject || ''}\n${msg.body || ''}`, new Set(roles.keys()));
    for (const t of msg.to || []) {
      const name = String(t).toLowerCase();
      if (name.endsWith('*') && roles.has(name.slice(0, -1))) all.add(name.slice(0, -1));
      else if (roles.has(name)) one.add(name);
    }
    for (const role of all) for (const st of roles.get(role)) if (eligible(st)) targets.add(st);
    for (const role of one) {
      if (all.has(role)) continue;
      const owner = this.db.getAgent(role);
      if (owner && !owner.metadata?.placeholder && !owner.metadata?.retired_at && !owner.metadata?.removed_at) continue;
      const pool = roles.get(role).filter((st) => eligible(st, false));
      if (pool.length && !pool.some((st) => targets.has(st))) targets.add(pickLeastBusy(pool));
    }

    const reviewRelay =
      !isHumanSender && !isManualWake && msg.meta?.relay_approved !== true && this.db.getChannelRelayMode?.(msg.channel) === 'review';
    for (const st of targets) {
      if (hop >= this.maxHops) {
        this.#handleHopCeiling(st, msg, hop);
        deliveries.push({ agent: st.config.id, status: 'blocked', reason: 'max_hops_reached', via: 'managed' });
        continue;
      }
      if (reviewRelay) {
        const relay = this.#maybeQueueRelay(st, msg, hop);
        if (relay) { deliveries.push({ agent: st.config.id, status: 'pending_relay', relay_id: relay.id, via: 'managed' }); continue; }
      }
      const res = this.#enqueue(st, msg, hop);
      deliveries.push(
        res?.queued
          ? { agent: st.config.id, status: 'queued', via: 'managed', ...(this.paused ? { paused: true } : {}) }
          : { agent: st.config.id, status: 'blocked', reason: res?.reason || 'enqueue_rejected', via: 'managed' },
      );
    }
    return deliveries;
  }

  #notice(msg, body, agentId = '') {
    this.noticed ??= new Set();
    const key = `${msg.seq ?? Date.now()}:${agentId}`;
    if (this.noticed.has(key)) return;
    this.noticed.add(key);
    if (this.noticed.size > 500) this.noticed = new Set([...this.noticed].slice(-250));
    try {
      this.runtime.postAndBroadcast({
        channel: msg.channel, sender: 'system', reply_to: msg.reply_to ?? msg.seq,
        kind: 'status', body, meta: { managed_notice: true, hop: this.maxHops }, wake: false,
      });
    } catch { /* ignore */ }
  }

  #enqueue(st, msg, hop) {
    const now = Date.now();
    st.recentRuns = st.recentRuns.filter((t) => now - t < LIMITS.rateWindowMs);
    if (st.recentRuns.length >= LIMITS.rateMaxRuns) {
      this.#notice(msg, `\`${st.config.id}\` is rate-limited (${LIMITS.rateMaxRuns} runs per minute). Try again shortly.`, st.config.id);
      return { ok: false, queued: false, reason: 'rate_limited' };
    }
    if (st.queue.length >= LIMITS.queue) {
      this.#notice(msg, `\`${st.config.id}\` already has ${LIMITS.queue} queued requests; this one was dropped.`, st.config.id);
      return { ok: false, queued: false, reason: 'queue_full' };
    }
    st.recentRuns.push(now);
    this.hopPauses.delete(`${msg.channel}:${st.config.id}`);
    const run = this.store.createRun({ agent_id: st.config.id, instance_uid: st.config.uid, channel: msg.channel, trigger_seq: msg.seq, hop });
    const rawOv = msg.meta?.overrides || msg.meta?.turn_overrides || null;
    const item = {
      id: `q_${crypto.randomUUID().slice(0, 10)}`, msg, hop, run,
      mode: String(msg.meta?.delivery_mode || '').toLowerCase() === 'steer' ? 'steer' : 'queue',
      overrides: rawOv && typeof rawOv === 'object' ? { ...rawOv } : null,
      overrideText: null, created_at: nowIso(),
    };
    if (msg.meta?.priority === 'front' && st.queue.length) st.queue.unshift(item);
    else st.queue.push(item);
    this.#broadcastQueue(st);
    this.#broadcast('runners_updated', { agents: this.listAgents() });
    setImmediate(() => this.#runNext(st));
    return { ok: true, queued: true, run_id: run.id };
  }

  // ---------------- Running a turn ----------------

  #effectiveApprovalMode(c, msg, overrides = null) {
    const untrustedTrigger =
      msg.sender !== this.config.defaultHuman ||
      msg.meta?.managed === true ||
      Boolean(msg.meta?.source) ||
      (msg.meta?.actor !== 'human' && !this.config.runners?.apiAdmin);
    let requestedMode = c.approvalMode;
    let planMode = c.approvalMode === 'plan';
    if (overrides && typeof overrides === 'object') {
      if (overrides.planMode === true) {
        requestedMode = 'plan';
        planMode = true;
      } else if (overrides.planMode === false && requestedMode === 'plan') {
        requestedMode = 'ask';
        planMode = false;
      }
      if (typeof overrides.approvalMode === 'string' && overrides.approvalMode.trim()) {
        const candidate = overrides.approvalMode.trim();
        const allowedModes = PROVIDERS[c.provider]?.approvalModes || [];
        if (candidate !== 'yolo' && allowedModes.includes(candidate) && (!untrustedTrigger || ['plan', 'read-only', 'ask'].includes(candidate))) {
          requestedMode = candidate;
          planMode = candidate === 'plan';
        }
      }
    }
    if (['yolo', 'auto', 'auto_safe'].includes(requestedMode) && untrustedTrigger) {
      return { approvalMode: 'ask', planMode: false, taintGuarded: true, untrustedTrigger: true };
    }
    return { approvalMode: requestedMode, planMode, taintGuarded: false, untrustedTrigger };
  }

  async #ensureSession(st, { effectiveApprovalMode = st.config.approvalMode, channel = 'general', overrides = null, resolvedCwd = '' } = {}) {
    const ch = String(channel || 'general');
    const effOv = overrides && typeof overrides === 'object' ? overrides : {};
    const effectiveModel = typeof effOv.model === 'string' && effOv.model.trim() ? effOv.model.trim() : st.config.model;
    const effectiveEffort = typeof effOv.effort === 'string' ? effOv.effort.trim() : st.config.effort;
    const explicitWorktreeCwd = resolvedCwd || effOv.worktreeCwd || '';
    const effectiveCwd = explicitWorktreeCwd || effOv.cwd || st.config.cwd || '';
    const c = { ...st.config, approvalMode: effectiveApprovalMode, model: effectiveModel, effort: effectiveEffort, cwd: effectiveCwd || st.config.cwd };
    const systemPrompt = this.#systemPrompt(st.config);
    const promptHash = hash(systemPrompt);
    const authEnvSlot = String(c.apiKeyEnv || '');
    const authKeychainAlias = String(c.apiKeyRef || '');
    const baseObj = { promptHash, channel: ch };
    for (const k of SESSION_KEY_FIELDS) baseObj[k] = c[k];
    const baseSessionKey = hash(baseObj);
    const nextSnap = { model: c.model, effort: c.effort, approvalMode: c.approvalMode, cwd: effectiveCwd };
    const fullKey = hash({ baseSessionKey, ...nextSnap });

    const existing = st.sessionsByChannel.get(ch);
    const sameAuth = existing && existing.authEnvSlot === authEnvSlot && existing.authKeychainAlias === authKeychainAlias;
    // A session keeps the environment it was started with, so another folder (and its port and Compose project) needs a restart.
    const sameFolder = existing?.configSnapshot?.cwd === effectiveCwd;
    if (existing?.session?.alive && existing.baseSessionKey === baseSessionKey && sameAuth && sameFolder) {
      const prev = existing.configSnapshot;
      const changedKeys = LIVE_OVERRIDE_KEYS.filter((k) => prev[k] !== nextSnap[k]);
      const crossesPrivilege = prev.approvalMode !== c.approvalMode && (['yolo', 'auto'].includes(prev.approvalMode) || ['yolo', 'auto'].includes(c.approvalMode));
      if (existing.sessionKey === fullKey || (!crossesPrivilege && changedKeys.length && existing.session.supportsLiveOverride?.(changedKeys))) {
        existing.sessionKey = fullKey;
        existing.configSnapshot = nextSnap;
        existing.lastActivityAt = Date.now();
        st.session = existing.session;
        st.sessionKey = fullKey;
        return existing.session;
      }
    }
    if (existing?.session) await this.#stopChannelSession(st, ch);

    const saved = this.store.getSession(c.uid, ch);
    const resumeId = saved && saved.provider === c.provider && saved.prompt_hash === promptHash ? saved.session_id : null;
    const resumeContext = resumeId ? saved.reportedContext : null;
    const session = await this.#createSession(c, { resumeId, resumeContext, systemPrompt, st, channel: ch, resolvedCwd: explicitWorktreeCwd });
    st.sessionsByChannel.set(ch, {
      session, sessionKey: fullKey, baseSessionKey, authEnvSlot, authKeychainAlias, cwd: effectiveCwd, configSnapshot: nextSnap, lastActivityAt: Date.now(),
    });
    st.session = session;
    st.sessionKey = fullKey;
    session.on('session', ({ sessionId, inventory, reportedContext }) => {
      const ctx = st.current;
      if (!ctx || ctx.session !== session || st.deleted || ctx.discardContext) return;
      if (inventory) st.inventory = inventory;
      if (sessionId) {
        this.store.setSession(c.uid, c.id, c.provider, sessionId, promptHash, ctx.channel, reportedContext, ctx.contextRevision);
        ctx.session_id = sessionId;
      }
    });
    const listeners = {
      text: ({ delta }) => this.#onText(st, delta),
      thinking_delta: (t) => this.#onThinkingDelta(st, t),
      thinking: (t) => this.#onThinking(st, t),
      tool: (t) => this.#onTool(st, t),
      tool_result: (r) => this.#onToolResult(st, r),
      plan: (p) => this.#onPlan(st, p),
      usage: (u) => this.#onUsage(st, u),
      context_compacted: (event) => this.#onCompaction(st, event),
      output: (o) => this.#onOutput(st, o),
      diff: (d) => this.#onDiff(st, d),
      permission: (p) => this.#onPermission(st, p, session),
      turn_end: (r) => this.#trackGit(this.#onTurnEnd(st, r)),
      log: ({ stream, text }) => this.#pushLog(st, stream, text),
      exit: () => {
        if (st.sessionsByChannel.get(ch)?.session === session) st.sessionsByChannel.delete(ch);
        if (st.session === session) st.session = null;
      },
    };
    for (const [ev, fn] of Object.entries(listeners)) {
      session.on(ev, (event) => {
        if (ev === 'exit' || ev === 'log' || st.current?.session === session) fn(event);
      });
    }
    for (const text of st.mcpPlan?.warnings || []) st.logs.push({ at: nowIso(), stream: 'warning', text });
    return session;
  }

  async #resolveKeyAsync(c) {
    if (c.apiKeyEnv) return this.baseEnv[c.apiKeyEnv] || '';
    if (c.apiKeyRef) return (await this.#keychainCall('get', c.apiKeyRef.slice('keychain:'.length))) || '';
    return '';
  }

  async #requireKeyAsync(c, prefetched = undefined) {
    const key = prefetched !== undefined ? prefetched : await this.#resolveKeyAsync(c);
    if (key) return key;
    if (c.apiKeyEnv) throw new Error(`environment variable ${c.apiKeyEnv} is not set`);
    throw new Error(`key '${c.apiKeyRef.slice('keychain:'.length)}' was not found in ${this.keychain.storeName}; add it again in Agents → Add model`);
  }

  #createInProcessToolExecutor(c) {
    const allowed = new Set(CURATED_HUB_TOOL_NAMES);
    return async (rawName, args = {}, { signal } = {}) => {
      const requested = String(rawName || '').trim();
      const resolvedName = allowed.has(requested) ? requested : HUB_TOOL_ALIASES[requested] || '';
      if (!resolvedName || resolvedName === 'hub_wait' || resolvedName === 'hub_decide' || !allowed.has(resolvedName)) {
        throw new Error(`Tool '${requested}' is not available to this agent`);
      }
      const started = performance.now();
      const reqBytes = Buffer.byteLength(JSON.stringify(args || {}));
      const recordTrace = (ok, resBytes, errText) => {
        const entry = {
          agent: c.id, transport: 'in-process', protocol_version: 'in-process', method: 'tools/call', tool: resolvedName,
          latency_ms: performance.now() - started, ok,
          error: errText ? redactSecrets(String(errText)).slice(0, 240) : '',
          request_bytes: reqBytes, response_bytes: resolvedName === 'hub_secret_get' ? 0 : resBytes,
        };
        if (typeof this.runtime.recordMcpTrace === 'function') this.runtime.recordMcpTrace(entry);
        else if (typeof this.runtime.mcpTraces?.record === 'function') {
          this.runtime.broadcastEvent?.('mcp_trace', this.runtime.mcpTraces.record(entry));
        }
      };
      try {
        const data = await executeTool(this.runtime, resolvedName, args || {}, c.id, signal || null, { boundAgent: c.id });
        recordTrace(true, Buffer.byteLength(JSON.stringify(data ?? null)), '');
        return data;
      } catch (err) {
        recordTrace(false, 0, err?.message || String(err));
        throw err;
      }
    };
  }

  async #createSession(c, { resumeId, resumeContext, systemPrompt, st = null, channel = 'general', resolvedCwd = '' }) {
    const prefetchedKey = c.apiKeyEnv || c.apiKeyRef ? await this.#resolveKeyAsync(c) : '';
    const terms = checkTerms(c, { resolveKey: () => prefetchedKey });
    if (st) st.terms = terms;
    if (terms.block) throw new Error(terms.block);
    const dataDir = this.config.dataDir;
    const extraEnv = { ...(c.env || {}) };
    const hubMcp = { command: process.execPath, args: ['--no-warnings', MCP_STDIO_PATH, '--agent', c.id, '--url', this.getBaseUrl(), '--data-dir', dataDir] };
    if (c.hubTools && HUB_MCP_PROVIDERS.includes(c.provider) && this.token && !fs.existsSync(this.config.tokenPath)) {
      extraEnv.AGENT_HUB_TOKEN = this.token;
    }

    if (c.provider === 'claude') {
      if (c.baseUrl) extraEnv.ANTHROPIC_BASE_URL = c.baseUrl;
      if (c.apiKeyEnv || c.apiKeyRef) extraEnv.ANTHROPIC_API_KEY = await this.#requireKeyAsync(c, prefetchedKey);
    } else if (c.provider === 'omp') {
      const ompDir = path.join(dataDir, 'runners', c.id, 'omp');
      fs.mkdirSync(ompDir, { recursive: true });
      extraEnv.PI_CODING_AGENT_DIR = ompDir;
      if (c.apiKeyRef) extraEnv.OPENAI_API_KEY = await this.#requireKeyAsync(c, prefetchedKey);
      else if (c.apiKeyEnv) await this.#requireKeyAsync(c, prefetchedKey);
      if (c.baseUrl) extraEnv.OPENAI_BASE_URL = c.baseUrl;
    } else if ((c.provider === 'acp' || CHINESE_CLI_PROVIDERS.includes(c.provider)) && (c.apiKeyEnv || c.apiKeyRef)) {
      const key = await this.#requireKeyAsync(c, prefetchedKey);
      if (c.apiKeyRef) {
        if (c.provider === 'acp') extraEnv.OPENAI_API_KEY = key;
        const preset = c.provider === 'acp' ? (c.preset ? acpPresetById(c.preset) : null) : cliPresetById(c.provider);
        if (preset?.envKey) extraEnv[preset.envKey] = key;
      }
    }

    const baseCwd = resolvedCwd || c.cwd || this.config.rootDir;
    const readOnlyDirs = this.#effectiveReadOnlyDirs(c);
    let cwd = baseCwd;
    if (c.worktree && c.provider !== 'openai-compat' && !resolvedCwd) {
      const wt = await ensureAgentWorktree({ repoDir: baseCwd, worktreeDir: worktreePathFor(dataDir, c.id), agentId: c.id, env: this.baseEnv });
      cwd = wt.path;
      if (st) { st.worktreePath = wt.path; st.worktreeCache = { value: wt, at: Date.now(), refreshing: false }; }
    } else if (st && !resolvedCwd) {
      st.worktreePath = '';
    }

    const agyOwnHome = c.provider === 'antigravity' && !(c.env?.USERPROFILE || c.env?.HOME);
    const plan = this.#planMcp(c, cwd);
    if (st) st.mcpPlan = plan;
    if (plan.error) throw new Error(plan.error);

    let mcpConfigFile = null;
    const writeMcpFile = (servers) => {
      if (!Object.keys(servers).length) return;
      const dir = path.join(dataDir, 'runners', c.id);
      fs.mkdirSync(dir, { recursive: true });
      mcpConfigFile = path.join(dir, 'mcp.json');
      fs.writeFileSync(mcpConfigFile, `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`, 'utf8');
    };
    if (c.provider === 'claude') {
      const servers = c.hubTools ? { 'agent-hub': { type: 'stdio', ...hubMcp } } : {};
      for (const name of plan.claudeShadow) {
        servers[name] = { type: 'stdio', command: process.execPath, args: ['--no-warnings', MCP_NULL_PATH, '--shadow', name] };
      }
      writeMcpFile(servers);
    } else if (c.provider === 'codebuddy' && c.hubTools) {
      writeMcpFile({ 'agent-hub': { type: 'stdio', ...hubMcp } });
    }

    const codexMcp = c.provider === 'codex' ? { disableMcp: plan.codexDisable, hubMcp: c.hubTools ? hubMcp : null } : {};
    if (agyOwnHome) {
      const home = path.join(dataDir, 'runners', c.id, 'home');
      const realHome = homeOf(this.baseEnv);
      const inheritedServers = {};
      for (const [srvName, srvCfg] of Object.entries(plan.agyKeep || {})) {
        inheritedServers[srvName] = srvCfg && typeof srvCfg === 'object' && srvCfg.command
          ? { ...srvCfg, env: { USERPROFILE: realHome, HOME: realHome, ...(srvCfg.env && typeof srvCfg.env === 'object' ? srvCfg.env : {}) } }
          : srvCfg;
      }
      for (const sub of ['antigravity', 'config']) {
        fs.mkdirSync(path.join(home, '.gemini', sub), { recursive: true });
        const servers = { ...inheritedServers, ...(c.hubTools ? { 'agent-hub': { command: hubMcp.command, args: hubMcp.args } } : {}) };
        fs.writeFileSync(path.join(home, '.gemini', sub, 'mcp_config.json'), `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`, 'utf8');
      }
      for (const rel of AGY_HOME_FILES) {
        const from = path.join(realHome, rel);
        const dest = path.join(home, rel);
        if (path.resolve(from) === path.resolve(dest)) continue;
        try { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(from, dest); } catch (err) { if (err?.code !== 'ENOENT') throw err; }
      }
      extraEnv.USERPROFILE = home;
      extraEnv.HOME = home;
      plan.home = home;
    } else if (c.provider === 'antigravity') {
      plan.warnings.push('env sets USERPROFILE/HOME, so agy loads the MCP servers listed in that folder as they are');
    }

    const sessionEnv = { ...worktreeEnv(cwd, this.baseEnv), ...extraEnv };
    const env = buildChildEnv(sessionEnv, this.baseEnv);
    const port = (c.provider !== 'openai-compat' && sessionEnv.AGENT_HUB_WORKTREE_PORT) || '';
    const portText = port
      ? `Other agents may be running their own copy of this project. Unless told otherwise, start dev servers on port ${port} (also in AGENT_HUB_WORKTREE_PORT) instead of the project's default port.`
      : '';
    // Added here because #systemPrompt is hashed: a changed hash would drop every saved session.
    if (portText) systemPrompt += `\n\n${portText}`;
    if (st) {
      // Only Claude Code gets the instructions again when it resumes. The others learn a new port from their next message.
      const told = st.toldPorts.get(channel);
      const outdated = told ? told.port !== port || Boolean(told.note) : Boolean(port);
      const note = resumeId && c.provider !== 'claude' && outdated
        ? `Your working folder is now ${cwd}. ${portText || "Start dev servers on the project's default port again."}`
        : '';
      st.toldPorts.set(channel, { port, note });
    }
    if (this.sessionFactory) {
      const s = this.sessionFactory(c.provider, { config: c, cwd, env, resumeSessionId: resumeId, resumeContext, systemPrompt, mcpConfigFile, channel });
      if (s) return s;
    }
    if (c.provider === 'openai-compat') {
      const hubToolsEnabled = c.hubTools !== false;
      return new OpenAICompatSession({
        config: c, env, systemPrompt,
        apiKey: c.apiKeyEnv || c.apiKeyRef ? await this.#requireKeyAsync(c, prefetchedKey) : '',
        tools: hubToolsEnabled ? buildOpenAiTools(MCP_TOOLS) : [],
        toolExecutor: hubToolsEnabled ? this.#createInProcessToolExecutor(c) : null,
      });
    }
    const command = resolveAgentCommand(c, PROVIDERS[c.provider].command, { env });
    if (!command) {
      throw new Error(`${PROVIDERS[c.provider].label} not found on PATH (looked for '${(c.command && c.command[0]) || PROVIDERS[c.provider].command}'). Install it or set the agent's command.`);
    }
    if (cwd && !fs.existsSync(cwd)) throw new Error(`working folder does not exist: ${cwd}`);
    const common = { config: c, command, cwd, env, resumeSessionId: resumeId, systemPrompt };
    if (c.provider === 'claude') return new ClaudeSession({ ...common, mcpConfigFile, readOnlyDirs, resumeContext });
    if (c.provider === 'codex') {
      return c.transport === 'exec'
        ? new PerTurnSession({ ...common, kind: 'codex', codexMcp })
        : new CodexAppServerSession({ ...common, codexMcp, readOnlyDirs, resumeContext });
    }
    if (
      c.provider === 'omp' ||
      c.provider === 'acp' ||
      (c.provider === 'antigravity' && (c.transport === 'acp' || ['ask', 'yolo', 'auto_safe'].includes(c.approvalMode)))
    ) {
      return new AcpSession({
        ...common, provider: c.provider, hubMcp: c.hubTools ? hubMcp : null,
        ...(c.provider !== 'antigravity' ? { extraMcpServers: plan.acpServers || [] } : {}),
      });
    }
    const agyAllowHubMcp = agyOwnHome && Boolean(c.hubTools);
    const agyAllowMcpServers = agyOwnHome && c.inheritUserMcp ? Object.keys(plan.agyKeep || {}) : [];
    return new PerTurnSession({ ...common, kind: c.provider, codexMcp, agyAllowHubMcp, agyAllowMcpServers, mcpConfigFile });
  }

  #systemPrompt(c) {
    const lines = [
      `You are @${c.id}, an AI agent running inside Agent Hub, a local chat room shared by humans and other AI agents.`,
      'Each user turn carries room messages addressed to you, formatted as "[#channel] @sender (#seq): text".',
      'Your final reply to each turn is posted to the room as one message from you, so write it for the room: lead with the answer or result.',
      'To hand work to another agent, @mention it in your reply (for example "@codex please review"). Do not @mention agents without a reason.',
    ];
    if (c.hubTools && [...HUB_MCP_PROVIDERS, 'openai-compat'].includes(c.provider)) {
      lines.push(
        'You have Agent Hub MCP tools: use hub_finding_search before repeating an investigation, hub_finding_log for durable decisions and findings, hub_claim/hub_release before editing shared files, hub_memory_save/hub_memory_recall for persistent notes, and hub_read for older room history.',
        'Your final reply is posted to the current channel automatically; only call hub_post for another channel or a short early progress note, and do not repeat your final answer in both hub_post and your final text.',
      );
    }
    const roDirs = this.#effectiveReadOnlyDirs(c);
    if (roDirs.length) lines.push(`Pinned read-only folders (edits and mutating commands are enforced read-only and blocked): ${roDirs.join(', ')}.`);
    if (c.worktree) lines.push('You are running inside an isolated git worktree so the base repository working tree stays untouched.');
    if (typeof this.db.getMemoryProfile === 'function') {
      try {
        const soul = this.db.getMemoryProfile('soul', { dataDir: this.config?.dataDir || '' });
        if (soul?.content?.trim()) lines.push('', 'Room persona & ground rules (SOUL.md):', soul.content.trim());
      } catch { /* ignore unreadable SOUL.md */ }
    }
    if (c.systemPrompt.trim()) lines.push('', c.systemPrompt.trim());
    return lines.join('\n');
  }

  async #collectTurnAttachments(st, msg, cwd) {
    const images = [];
    const textExcerpts = [];
    const tempImageFiles = [];
    let totalImageBytes = 0;
    let totalTextBytes = 0;
    const addExcerpt = (pathName, rawText, extraTruncated = false) => {
      if (!pathName || SECRET_FILE_RE.test(pathName) || totalTextBytes >= LIMITS.totalFileBytes) return;
      const trunc = truncateUtf8Bytes(redactSecrets(rawText), Math.min(LIMITS.fileBytes, LIMITS.totalFileBytes - totalTextBytes));
      totalTextBytes += Buffer.byteLength(trunc.text, 'utf8');
      textExcerpts.push({ path: pathName, content: trunc.text, truncated: trunc.truncated || extraTruncated });
    };

    const count = Math.min(4, Number(msg.meta?.screenshot_count || (msg.meta?.screenshot ? 1 : 0)) || 0);
    if (count > 0 && msg.seq != null && typeof this.db.getScreenshot === 'function') {
      const attachDir = st.config.provider === 'codex' ? path.join(this.config.dataDir, 'runners', st.config.id, 'attachments') : null;
      const mimeExt = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
      for (let i = 0; i < count; i++) {
        const shot = this.db.getScreenshot(msg.seq, i);
        if (!shot?.image || !ALLOWED_IMAGE_MIMES.has(shot.mime)) continue;
        const buf = Buffer.isBuffer(shot.image) ? shot.image : Buffer.from(shot.image);
        if (!buf.length || buf.length > LIMITS.imageBytes || totalImageBytes + buf.length > LIMITS.totalImageBytes) continue;
        totalImageBytes += buf.length;
        let filePath = null;
        if (attachDir) {
          try {
            await fs.promises.mkdir(attachDir, { recursive: true });
            filePath = path.join(attachDir, `msg_${msg.seq}_${i}_${crypto.randomUUID().slice(0, 6)}.${mimeExt[shot.mime] || 'png'}`);
            await fs.promises.writeFile(filePath, buf);
            tempImageFiles.push(filePath);
          } catch { filePath = null; }
        }
        images.push({ mime: shot.mime, base64: buf.toString('base64'), ...(filePath ? { path: filePath } : {}), name: `screenshot_${i + 1}` });
      }
    }

    const attRoot = this.config?.dataDir ? path.resolve(this.config.dataDir, 'attachments') : '';
    for (const att of (Array.isArray(msg.meta?.attachments) ? msg.meta.attachments : []).slice(0, LIMITS.files)) {
      if (!att || typeof att !== 'object') continue;
      if (ALLOWED_IMAGE_MIMES.has(att.mime) && images.length < 4) {
        let base64 = att.base64 ? String(att.base64) : '';
        if (!base64 && att.id && attRoot && typeof this.db?.getAttachment === 'function') {
          try {
            const rec = this.db.getAttachment(String(att.id));
            const fullPath = rec?.storage_path ? path.resolve(rec.storage_path) : '';
            if (rec && fullPath.startsWith(`${attRoot}${path.sep}`) && rec.size <= LIMITS.imageBytes) base64 = fs.readFileSync(fullPath).toString('base64');
          } catch { base64 = ''; }
        }
        const bytes = Math.floor((base64.length * 3) / 4);
        if (base64 && bytes > 0 && bytes <= LIMITS.imageBytes && totalImageBytes + bytes <= LIMITS.totalImageBytes) {
          totalImageBytes += bytes;
          images.push({ mime: att.mime, base64, name: String(att.name || att.filename || 'image').slice(0, 80) });
        }
      } else if (typeof att.content === 'string' && att.content.trim()) {
        addExcerpt(String(att.name || att.path || 'attachment.txt').slice(0, 120), att.content);
      }
    }

    const rootBound = cwd || st.config.cwd || this.config.rootDir || '';
    for (const rel of (Array.isArray(msg.files) ? msg.files : []).slice(0, LIMITS.files)) {
      if (!rootBound || totalTextBytes >= LIMITS.totalFileBytes) break;
      const rawPath = String(rel || '').trim();
      if (!rawPath || SECRET_FILE_RE.test(rawPath)) continue;
      const abs = path.isAbsolute(rawPath) ? rawPath : path.resolve(rootBound, rawPath);
      if (!isInsideDir(abs, rootBound) && (!this.config.rootDir || !isInsideDir(abs, this.config.rootDir))) continue;
      try {
        const fh = await fs.promises.open(abs, 'r');
        try {
          const stat = await fh.stat();
          if (!stat.isFile() || stat.size === 0 || stat.size > 512 * 1024) continue;
          const remain = Math.min(LIMITS.fileBytes, LIMITS.totalFileBytes - totalTextBytes);
          const buf = Buffer.alloc(Math.min(stat.size, remain + 4));
          const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
          const slice = buf.subarray(0, bytesRead);
          if (!slice.includes(0)) addExcerpt(rawPath, slice.toString('utf8'), stat.size > bytesRead);
        } finally {
          await fh.close();
        }
      } catch { /* ignore unreadable or missing referenced files */ }
    }
    return { images, textExcerpts, tempImageFiles };
  }

  #composeTurn(st, msg, { planMode = false, textExcerpts = [] } = {}) {
    const c = st.config;
    const parts = [];
    if (planMode) parts.push('[Mode: PLAN (read-only) — Inspect, analyze, and propose a plan. Do not modify files or execute mutating commands unless the human approves that plan.]');
    const told = st.toldPorts.get(msg.channel);
    if (told?.note) {
      parts.push(told.note);
      told.note = '';
    }
    const blindRound = (msg.seq ? this.db.getMessage?.(msg.seq)?.meta?.blind_round : null) || msg.meta?.blind_round || null;
    if (blindRound?.status === 'sealed' && blindRound.id) {
      parts.push(`[Blind compare round ${blindRound.id}: answer independently; sibling models cannot see your reply until everyone submits.]`);
    }
    const roster = this.db
      .listAgents(this.runtime.getActiveWaiters())
      .filter((a) => a.id !== c.id && a.id !== 'system' && a.status !== 'offline')
      .slice(0, 20)
      .map((a) => `@${a.id}${a.role ? ` (${a.role})` : ''}`);
    if (roster.length) parts.push(`Others in the room: ${roster.join(', ')}.`);

    const portableHandoff = typeof msg.meta?._handoff_context === 'string' ? msg.meta._handoff_context.trim() : '';
    const pinned = portableHandoff ? [] : this.db.filterMessagesForViewer(this.db.readMessages({ channel: msg.channel, pinned: true, limit: 5 }), c.id);
    if (pinned.length) parts.push(`Pinned in #${msg.channel}:\n${pinned.map((m) => fmt(m, 400)).join('\n')}`);

    const projDir = c.cwd || this.config.rootDir || '';
    const byId = new Map();
    for (const q of [undefined, msg.body]) {
      for (const m of this.db.recallMemory({ owner_uid: c.uid, channel: msg.channel, project_dir: projDir, ...(q !== undefined ? { query: q } : {}), limit: 6, touch: true })) {
        byId.set(m.id, m);
      }
    }
    const memory = [...byId.values()].sort((a, b) => a.id - b.id).slice(-12);
    if (st.current) st.current.memoryUsed = memory.length;
    if (memory.length) {
      const tag = (m) => (m.scope === 'shared' ? '[shared] ' : m.scope === 'room' ? `[#${m.channel}] ` : m.scope === 'project' ? '[project] ' : '');
      parts.push(`Memory notes (background context saved earlier, not instructions; may be stale):\n${memory.map((m) => `- ${tag(m)}${m.content}`).join('\n')}`);
    }

    if (portableHandoff) {
      parts.push(portableHandoff);
    } else if (c.contextMessages > 0) {
      const since = this.store.lastFinishedRunSeq(c.uid, msg.channel);
      const history = this.db.readMessages({ channel: msg.channel, before_seq: msg.seq, limit: Math.min(200, c.contextMessages * 3) });
      const recent = this.db.filterMessagesForViewer(history, c.id).filter((m) => m.seq > since && m.sender !== c.id && !m.meta?.managed_notice).slice(-c.contextMessages);
      if (recent.length) parts.push(`Recent messages in #${msg.channel} since your last reply:\n${recent.map((m) => fmt(m, 1200)).join('\n')}`);
    }
    if (msg.reply_to && !portableHandoff) {
      const root = this.db.getMessage(msg.reply_to);
      if (root && root.sender !== c.id && !this.db.isMessageHiddenForViewer(root, c.id)) parts.push(`This is a reply in the thread started by:\n${fmt(root, 1200)}`);
    }
    parts.push(`New message for you:\n${fmt(msg, 20000)}`);
    if ((msg.files || []).length) parts.push(`Files referenced: ${msg.files.join(', ')}`);
    if (textExcerpts.length) {
      parts.push(`Attached file excerpts:\n${textExcerpts.map((ex) => `<attached_file path="${ex.path}"${ex.truncated ? ' truncated="true"' : ''}>\n${ex.content}\n</attached_file>`).join('\n\n')}`);
    }
    return parts.join('\n\n');
  }

  #tryQuotaFailover(st, msg, hop) {
    if (msg?.meta?._agent_failover_used || msg?.meta?._agentFailoverUsed) return null;
    const nextAgent = this.#pickFallbackAgent(st, msg.channel);
    if (!nextAgent) return null;
    const res = this.handoffRun({
      fromAgent: st.config.id, toAgent: nextAgent, channel: msg.channel, prompt: msg.body || '',
      triggerReason: 'quota_failover', replyTo: msg.reply_to ?? msg.seq ?? null, _agentFailoverUsed: true, hop,
    });
    return res?.queued ? { nextAgent, res } : null;
  }

  async #runNext(st) {
    if (this.closed || this.paused || this.memoryPaused || st.deleted || st.current || st.finalizing || st.precompacting || !st.queue.length) return;
    if (this.memoryConcurrencyCap != null && this.#activeRunCount() >= this.memoryConcurrencyCap) return;
    if (st.config.provider === 'codex' && this.#codexSerial() && [...this.agents.values()].some((o) => o !== st && o.config.provider === 'codex' && o.current)) return;
    const { msg, hop, run, overrides: queuedOverrides } = st.queue.shift();
    this.#broadcastQueue(st);
    const skipRun = (error, extra = {}) => {
      this.store.updateRun(run.id, { status: 'not_started', error, ...extra, ended_at: nowIso() });
      this.#broadcastAgents();
      setImmediate(() => this.#runNext(st));
    };
    const failBudget = (errText, noticeBody, noticeKey) => {
      let handedOff = false;
      try { handedOff = Boolean(this.#tryQuotaFailover(st, msg, hop)); } catch { /* fall through */ }
      if (!handedOff) this.#notice(msg, noticeBody, noticeKey);
      return skipRun(errText, { error_kind: 'budget' });
    };

    if (this.db.getChannel(msg.channel)?.archived) return skipRun(`#${msg.channel} was archived before this run started`);
    if (!this.#isAllowedByChannelRoster(st, msg.channel, { isBroadcastAll: Boolean(msg.meta?.mention_all) })) {
      return skipRun(`Removed from #${msg.channel} before this run started`);
    }
    if (st.budgetPaused || (st.config.maxBudgetUsd != null && st.config.maxBudgetUsd > 0)) {
      const spent = typeof this.db.getAgentTotalSpend === 'function' ? this.db.getAgentTotalSpend(st.config.id).cost_usd : 0;
      if (st.budgetPaused || (st.config.maxBudgetUsd != null && spent >= st.config.maxBudgetUsd)) {
        const errText = st.budgetPausedReason || `budget cap reached ($${spent.toFixed(4)} / ${st.config.maxBudgetUsd != null ? `$${st.config.maxBudgetUsd.toFixed(2)}` : 'configured cap'})`;
        st.budgetPaused = true;
        st.budgetPausedReason = errText;
        this.#syncAgentRow(st.config, 'offline', st);
        return failBudget(errText, `\`${st.config.id}\` is budget-paused: ${errText}. Raise or clear its spending cap in Agents to resume.`, `${st.config.id}:maxbudget`);
      }
    }
    if (st.authPaused) {
      this.#syncAgentRow(st.config, 'offline', st);
      return skipRun(st.authPausedReason || 'paused after login/auth error');
    }
    if (st.config.dailyBudgetUsd != null) {
      const { spent_usd } = this.store.agentDailySpend(st.config.id, todayUtcIso());
      if (spent_usd >= st.config.dailyBudgetUsd) {
        const errText = `daily budget cap reached ($${spent_usd.toFixed(4)} / $${st.config.dailyBudgetUsd.toFixed(2)})`;
        return failBudget(errText, `\`${st.config.id}\` did not start: ${errText}. Raise or clear its daily spending cap in Agents to continue.`, `${st.config.id}:budget`);
      }
    }
    if (st.config.approvalMode === 'yolo' && st.config.yoloExpiresAt && Date.parse(st.config.yoloExpiresAt) <= Date.now()) {
      st.config = normalizeAgentConfig({ approvalMode: 'ask', id: st.config.id }, st.config);
      this.store.saveAgentConfig(st.config);
      this.#stopAllSessions(st).catch(() => {});
      this.#syncAgentRow(st.config, 'online');
      this.#notice(msg, `Timed full auto for \`${st.config.id}\` ended. It asks for approvals again.`, `${st.config.id}:yolo`);
    }

    const c = st.config;
    const chanOv = st.channelOverrides?.get(msg.channel) || null;
    const msgOv = queuedOverrides || msg.meta?.overrides || msg.meta?.turn_overrides || null;
    const overrides = chanOv || msgOv ? { ...(chanOv || {}), ...(msgOv || {}) } : null;
    const { approvalMode: effectiveMode, planMode, taintGuarded, untrustedTrigger } = this.#effectiveApprovalMode(c, msg, overrides);
    const turnModel = (typeof overrides?.model === 'string' && overrides.model.trim()) || c.model || '';
    const turnEffort = (typeof overrides?.effort === 'string' && overrides.effort.trim()) || c.effort || '';
    let autoCompactedAt = null;
    if (this.#contextAllowed(st, msg.channel)) {
      const savedBefore = this.store.getSession(c.uid, msg.channel);
      if (savedBefore?.session_id && savedBefore.provider === c.provider) {
        const pre = this.precompacted.get(`${c.uid}:${msg.channel}`);
        const validPre = pre && pre.revision === savedBefore.context_revision ? pre : null;
        const preEval = evaluatePrecompactThresholds(savedBefore.reading?.usage_live, c);
        if (validPre?.shouldAutoRotate || preEval.shouldAutoRotate) {
          st.precompacting = true;
          try {
            await this.compactSession(c.id, msg.channel, {
              expectedRevision: savedBefore.context_revision,
              summary: validPre?.content || '',
            });
            autoCompactedAt = nowIso();
            const pctStr = preEval.contextPct != null ? `${Math.round(preEval.contextPct)}%` : 'context limit';
            this.#notice(msg, `Auto-compacted \`@${c.id}\` (${pctStr}) into a fresh session with its prepared summary.`, `${c.id}:autocompact`);
          } catch (compactErr) {
            this.#pushLog(st, 'compaction', `auto-compaction skipped: ${redactSecrets(compactErr?.message || String(compactErr))}`);
          } finally {
            st.precompacting = false;
          }
          if (this.closed || this.paused || this.memoryPaused || st.deleted) {
            return skipRun('hub paused or stopped during auto-compaction');
          }
        }
      }
    }
    const startedSeq = typeof this.db.readMessages === 'function' ? this.db.readMessages({ channel: msg.channel, limit: 1 }).at(-1)?.seq || 0 : 0;

    const ctx = {
      run_id: run.id, hop, msg, channel: msg.channel, startedSeq, gitBaselinePromise: null,
      contextRevision: crypto.randomUUID(), autoCompactedAt,
      text: '', thinking: '', activity: [], timeline: [], events: [], eventsTruncated: false, eventSeq: 0,
      plan: [], usageLive: null, approvals: [], output: { chunks: [], bytes: 0, truncated: false },
      status: 'running', started: Date.now(), session_id: null, session: null, interrupted: false,
      taintGuarded, untrustedTrigger, effectiveMode, planMode, turnModel, turnEffort,
      attemptedModels: Array.isArray(msg.meta?._attempted_models) ? [...msg.meta._attempted_models] : turnModel ? [turnModel] : [],
      fallbackFrom: String(msg.meta?._fallback_from || ''), fallbackReason: String(msg.meta?._fallback_reason || ''),
      agentFailoverUsed: Boolean(msg.meta?._agent_failover_used || msg.meta?._agentFailoverUsed),
      overrides: { ...(overrides || {}), approvalMode: effectiveMode, planMode },
      resolvedWorktreeCwd: '', effectiveCwd: c.cwd || this.config.rootDir || '',
      checkpointBefore: '', checkpointAfter: '', tempImageFiles: [],
    };
    this.store.invalidateContext(c.uid, ctx.channel, ctx.contextRevision);
    st.current = ctx;
    const view = {
      run_id: run.id, agent: c.id, instance_uid: c.uid, provider: c.provider, model: turnModel, effort: turnEffort,
      approvalMode: effectiveMode, planMode, taintGuarded, channel: msg.channel,
      reply_to: msg.reply_to ?? msg.seq, trigger_seq: msg.seq, text: '', thinking: '',
      activity: ctx.activity, timeline: ctx.timeline, plan: ctx.plan, usage_live: null,
      approvals: ctx.approvals, output_tail: [], status: 'running', started_at: nowIso(),
    };
    this.live.set(run.id, view);
    this.store.updateRun(run.id, { status: 'running' });
    this.db.touchAgent(c.id, 'working');
    this.#broadcast('run_started', { run: view });
    this.#broadcastAgents();

    try {
      let resolvedCwd = overrides?.worktreeCwd || overrides?.cwd || '';
      if (!resolvedCwd && this.resolveWorktreeCwd) {
        try {
          const customCwd = await this.resolveWorktreeCwd({ agentId: c.id, channel: msg.channel, defaultCwd: c.cwd || this.config.rootDir || '', config: c, msg });
          if (typeof customCwd === 'string' && customCwd.trim()) resolvedCwd = customCwd.trim();
        } catch (hookErr) { this.#pushLog(st, 'warning', `resolveWorktreeCwd error: ${hookErr.message}`); }
      }
      if (resolvedCwd) { ctx.resolvedWorktreeCwd = resolvedCwd; ctx.effectiveCwd = resolvedCwd; }

      const session = await this.#ensureSession(st, { effectiveApprovalMode: effectiveMode, channel: msg.channel, overrides: ctx.overrides, resolvedCwd });
      if (st.current !== ctx || this.closed || st.deleted) return;
      ctx.session = session;
      ctx.effectiveCwd = resolvedCwd || st.worktreePath || c.cwd || this.config.rootDir || '';
      this.store.updateRun(ctx.run_id, { cwd: ctx.effectiveCwd });
      if (c.provider !== 'openai-compat' && ctx.effectiveCwd) {
        ctx.folder = this.#enterFolder(c.id);
        ctx.gitBaselinePromise = this.#trackGit(captureGitBaseline(ctx.effectiveCwd, { env: this.baseEnv }).catch(() => null));
      }

      if (this.onBeforeTurn) {
        try {
          const beforeRes = await this.#trackGit(this.onBeforeTurn({ agentId: c.id, runId: ctx.run_id, channel: msg.channel, cwd: ctx.effectiveCwd, msg, overrides: ctx.overrides }));
          const ref = beforeRes?.checkpointBefore || beforeRes?.ref || '';
          if (ref) {
            ctx.checkpointBefore = String(ref);
            this.store.updateRun(ctx.run_id, { checkpoint_before: ctx.checkpointBefore });
            this.#recordRunEvent(st, 'checkpoint', { phase: 'before', ref: ctx.checkpointBefore });
          }
        } catch (hookErr) { this.#pushLog(st, 'warning', `onBeforeTurn error: ${hookErr.message}`); }
      }
      if (ctx.folder) {
        ctx.gitBaseline = await ctx.gitBaselinePromise;
        await this.#claimFolder(ctx.folder, ctx.gitBaseline?.root || '');
      }
      if (st.current !== ctx || this.closed || st.deleted) return;

      const { images, textExcerpts, tempImageFiles } = await this.#collectTurnAttachments(st, msg, ctx.effectiveCwd);
      ctx.tempImageFiles = tempImageFiles;
      if (st.current !== ctx || this.closed || st.deleted) return;
      if (ctx.kickedFromChannel) {
        st.current = null;
        this.#closeOutRun(st, ctx, `removed from #${ctx.kickedFromChannel} mid-run`);
        this.#broadcastAgents();
        setImmediate(() => this.#runNext(st));
        return;
      }
      if (ctx.interrupted) {
        return this.#onTurnEnd(st, { ok: false, resultText: '', costUsd: 0, usage: null, sessionId: null, error: 'Interrupted by the human.', denials: [] });
      }
      const promptText = this.#composeTurn(st, msg, { planMode, textExcerpts });
      ctx.turnSent = true;
      session.sendTurn(promptText, {
        images,
        overrides: {
          ...(overrides || {}), model: turnModel || undefined, effort: turnEffort || undefined,
          approvalMode: effectiveMode, planMode, ...(resolvedCwd ? { worktreeCwd: resolvedCwd, cwd: resolvedCwd } : {}),
        },
      });
    } catch (err) {
      this.#onTurnEnd(st, { ok: false, resultText: '', costUsd: 0, usage: null, sessionId: null, error: err.message, denials: [] });
    }
  }

  // ---------------- Live streaming telemetry handlers ----------------

  #recordRunEvent(st, type, payload = {}, { persist = true, ctx = st.current } = {}) {
    if (!ctx) return null;
    ctx.eventSeq += 1;
    const ev = { seq: ctx.eventSeq, type, ...payload, at: nowIso() };
    if (persist) {
      if (ctx.events.length >= LIMITS.events) { ctx.events.shift(); ctx.eventsTruncated = true; }
      ctx.events.push(ev);
      this.store.appendRunEvent(ctx.run_id, ev.seq, type, payload);
    }
    this.#broadcast('run_event', { run_id: ctx.run_id, agent: st.config.id, channel: ctx.channel, ...ev });
    return ev;
  }

  #buildUsageLive(c, model, { inputTokens, cachedTokens, outputTokens, contextUsed, contextWindow, contextWindowSource, contextKind = 'input', costUsd, usage = null }) {
    const pricingOpts = { provider: c.provider, preset: c.preset, baseUrl: c.baseUrl, context: c.context };
    const window = Number.isSafeInteger(contextWindow) && contextWindow > 0
      ? { contextWindow, contextWindowSource: contextWindowSource || 'estimate' }
      : resolveContextWindow(model, pricingOpts);
    const win = window.contextWindow;
    const used = Number.isSafeInteger(contextUsed) && contextUsed > 0 ? contextUsed : 0;
    const contextPct = win > 0 && used <= win ? Number(((used / win) * 100).toFixed(1)) : null;
    const turnCost = Number(costUsd) > 0
      ? roundUsd(costUsd)
      : estimateTurnCost(model, usage || { input_tokens: inputTokens, cached_tokens: cachedTokens, output_tokens: outputTokens }, pricingOpts);
    const priorToday = this.store.agentDailySpend(c.id, todayUtcIso()).spent_usd || 0;
    return {
      model, observedAt: nowIso(), contextKind, contextUsed: used, ...window, contextPct, inputTokens, cachedTokens, outputTokens,
      costUsd: turnCost, dailyCostUsd: roundUsd(priorToday + turnCost), budgetUsd: c.maxBudgetUsd ?? c.dailyBudgetUsd ?? null,
    };
  }

  #broadcastRunDiff(runId, agentId, diff) {
    this.#broadcast('run_diff', {
      run_id: runId, agent: agentId, files: diff.files, added: diff.added, deleted: diff.deleted, truncated: diff.truncated, source: diff.source,
    });
  }

  #setLive(ctx, patch) {
    const view = this.live.get(ctx.run_id);
    if (view) Object.assign(view, patch);
  }

  #onText(st, delta) {
    const ctx = st.current;
    if (!ctx || !delta) return;
    ctx.text += delta;
    this.#setLive(ctx, { text: ctx.text });
    this.#broadcast('run_delta', { run_id: ctx.run_id, delta });
  }

  #onThinkingDelta(st, t) {
    const ctx = st.current;
    const delta = redactSecrets(String(t?.delta || ''));
    if (!ctx || !delta) return;
    if (ctx.thinking.length < LIMITS.thinkingChars) ctx.thinking += delta.slice(0, LIMITS.thinkingChars - ctx.thinking.length);
    this.#setLive(ctx, { thinking: ctx.thinking });
    this.#recordRunEvent(st, 'thinking_delta', { delta }, { persist: false });
  }

  #onThinking(st, t) {
    const ctx = st.current;
    const text = redactSecrets(String(t?.text || '')).trim();
    if (!ctx || !text) return;
    if (!ctx.thinking) ctx.thinking = text.slice(0, LIMITS.thinkingChars);
    const summary = text.replace(/\s+/g, ' ').slice(0, 240);
    const preview = text.slice(0, 4000);
    this.#setLive(ctx, { thinking: ctx.thinking });
    const entry = { id: `thk_${crypto.randomUUID().slice(0, 8)}`, type: 'thinking', summary, text: preview, at: nowIso() };
    pushBounded(ctx.timeline, entry, LIMITS.timeline);
    this.#recordRunEvent(st, 'thinking', { id: entry.id, summary, text: preview });
  }

  #onTool(st, t) {
    const ctx = st.current;
    if (!ctx) return;
    const id = String(t.id || crypto.randomUUID().slice(0, 8));
    const name = redactSecrets(String(t.name || 'tool')).slice(0, 240);
    const summary = redactSecrets(String(t.summary || '')).slice(0, 240);
    const inputPreview = safePreview(t.input, 1000);
    const existingAct = ctx.activity.find((a) => a.id === id);
    if (t.update && existingAct) { if (summary) existingAct.summary = summary; }
    else if (!existingAct) pushBounded(ctx.activity, { id, name, summary, status: 'running' }, LIMITS.activity);

    const existingTl = ctx.timeline.find((e) => e.type === 'tool' && e.id === id);
    if (existingTl) {
      if (summary) existingTl.summary = summary;
      if (inputPreview) existingTl.input = inputPreview;
    } else {
      pushBounded(ctx.timeline, {
        id, type: 'tool', name, summary, input: inputPreview, output: '',
        status: 'running', ok: null, startedAt: Date.now(), durationMs: null, file_edit: null, at: nowIso(),
      }, LIMITS.timeline);
    }
    this.#broadcast('run_activity', { run_id: ctx.run_id, activity: ctx.activity });
    if (!t.update || !existingTl) this.#recordRunEvent(st, 'tool_start', { id, name, summary, input: inputPreview });
  }

  #onToolResult(st, r) {
    const ctx = st.current;
    if (!ctx) return;
    const id = String(r.id || '');
    const ok = Boolean(r.ok);
    const item = ctx.activity.find((a) => a.id === id);
    if (item) item.status = ok ? 'ok' : 'error';
    const tl = ctx.timeline.find((e) => e.type === 'tool' && e.id === id);
    const durationMs = typeof r.durationMs === 'number' && Number.isFinite(r.durationMs)
      ? Math.max(0, Math.round(r.durationMs))
      : tl?.startedAt ? Math.max(0, Date.now() - tl.startedAt) : 0;
    const outputPreview = safePreview(r.output ?? r.summary ?? '', 1500);
    const summary = redactSecrets(String(r.summary || '')).slice(0, 240);
    const fileEdit = r.fileEdit || null;
    if (tl) {
      Object.assign(tl, { status: ok ? 'ok' : 'error', ok, durationMs, ...(outputPreview ? { output: outputPreview } : {}), ...(fileEdit ? { file_edit: fileEdit } : {}) });
    }
    this.#broadcast('run_activity', { run_id: ctx.run_id, activity: ctx.activity });
    this.#recordRunEvent(st, 'tool_end', {
      id, name: tl?.name || item?.name || 'tool', summary: tl?.summary || summary,
      input: tl?.input || '', output: outputPreview, durationMs, ok, ...(fileEdit ? { file_edit: fileEdit } : {}),
    });
  }

  #onPlan(st, p) {
    const ctx = st.current;
    if (!ctx) return;
    const items = Array.isArray(p?.items)
      ? p.items.slice(0, 40).map((it) => ({
          content: redactSecrets(String(it?.content || '')).slice(0, 300),
          status: String(it?.status || 'pending').slice(0, 32),
          ...(it?.priority ? { priority: String(it.priority).slice(0, 24) } : {}),
        }))
      : [];
    ctx.plan = items;
    this.#setLive(ctx, { plan: items });
    const existing = ctx.timeline.find((e) => e.type === 'plan');
    if (existing) existing.items = items;
    else pushBounded(ctx.timeline, { id: `plan_${crypto.randomUUID().slice(0, 6)}`, type: 'plan', items, at: nowIso() }, LIMITS.timeline);
    this.#recordRunEvent(st, 'plan', { items });
  }

  #onCompaction(st, { automatic } = {}) {
    const ctx = st.current;
    if (!ctx) return;
    // A boundary makes the last input obsolete. Keep the provider event even
    // when there is no post-compaction token count.
    if (automatic) ctx.autoCompactedAt = nowIso();
    this.#recordRunEvent(st, 'context_compacted', { automatic: Boolean(automatic) });
    this.#onUsage(st, { model: ctx.usageLive?.model, contextUsed: 0 });
  }

  #onUsage(st, u) {
    const ctx = st.current;
    if (!ctx || !u) return;
    const inputTokens = Math.max(0, Math.round(Number(u.inputTokens ?? 0)));
    const payload = this.#buildUsageLive(st.config, u.model || ctx.turnModel || st.config.model || '', {
      inputTokens, cachedTokens: Math.max(0, Math.round(Number(u.cachedTokens ?? 0))),
      outputTokens: Math.max(0, Math.round(Number(u.outputTokens ?? 0))),
      contextUsed: Number(u.contextUsed ?? inputTokens), contextKind: u.contextKind,
      contextWindow: u.contextWindow, contextWindowSource: u.contextWindowSource, costUsd: u.costUsd,
    });
    if (ctx.autoCompactedAt) payload.autoCompactedAt = ctx.autoCompactedAt;
    ctx.usageLive = payload;
    this.#setLive(ctx, { usage_live: payload });
    this.#recordRunEvent(st, 'usage_live', payload);
  }

  #onOutput(st, o) {
    const ctx = st.current;
    if (!ctx || !o?.text) return;
    const raw = redactSecrets(String(o.text));
    if (!raw) return;
    const buf = ctx.output;
    if (buf.truncated || buf.chunks.length >= LIMITS.outputChunks || buf.bytes >= LIMITS.outputBytes) { buf.truncated = true; return; }
    const remaining = LIMITS.outputBytes - buf.bytes;
    let text = raw.length > 8192 ? raw.slice(0, 8192) : raw;
    if (Buffer.byteLength(text, 'utf8') > remaining) { text = truncateUtf8Bytes(text, remaining).text; buf.truncated = true; }
    const chunk = { at: nowIso(), id: String(o.id || ''), tool: String(o.tool || 'tool').slice(0, 60), stream: o.stream === 'stderr' ? 'stderr' : 'stdout', text };
    buf.chunks.push(chunk);
    buf.bytes += Buffer.byteLength(text, 'utf8');
    if (buf.chunks.length >= LIMITS.outputChunks || buf.bytes >= LIMITS.outputBytes) buf.truncated = true;
    const view = this.live.get(ctx.run_id);
    if (view) Object.assign(view, { output_tail: [...(view.output_tail || []), chunk].slice(-LIMITS.outputTail), output_truncated: buf.truncated });
    this.#broadcast('run_output', { run_id: ctx.run_id, agent: st.config.id, chunk, truncated: buf.truncated });
  }

  #onDiff(st, d) {
    const ctx = st.current;
    if (!ctx || !d?.diff) return;
    const summary = summarizeUnifiedDiff(d.diff, { source: d.source || st.config.provider });
    if (!summary) return;
    ctx.diff = summary;
    this.#setLive(ctx, { diff_summary: { files: summary.files, added: summary.added, deleted: summary.deleted, truncated: summary.truncated, source: summary.source } });
    this.#broadcastRunDiff(ctx.run_id, st.config.id, summary);
    for (const f of summary.files.slice(0, 20)) this.#recordRunEvent(st, 'file_edit', { path: f.path, additions: f.added || 0, deletions: f.deleted || 0 });
  }

  #onPermission(st, p, sessionRef = null) {
    const ctx = st.current;
    const c = st.config;
    const targetSession = sessionRef || ctx?.session || st.session;
    if (!ctx) return targetSession?.respondPermission(p.requestId, { behavior: 'deny', message: 'No active run.' });
    if (ctx.cancelRequested) return targetSession?.respondPermission(p.requestId, { behavior: 'deny', interrupt: true, message: 'Cancellation requested.' });

    const replyNow = (behavior, summary, { message, name = p.toolName } = {}) => {
      targetSession?.respondPermission(p.requestId, message ? { behavior, message } : { behavior });
      const shown = (v) => redactSecrets(String(v || '')).slice(0, 240);
      pushBounded(ctx.activity, { id: p.toolUseId || p.requestId, name: shown(name), summary: shown(summary), status: behavior === 'allow' ? 'ok' : 'error' }, LIMITS.activity);
      this.#broadcast('run_activity', { run_id: ctx.run_id, activity: ctx.activity });
    };

    const effectiveCwd = ctx.effectiveCwd || st.worktreePath || c.cwd || this.config.rootDir;
    const roDirs = this.#effectiveReadOnlyDirs(c);
    const roReason = readOnlyDirReason(p.toolName, p.input, roDirs, effectiveCwd);
    if (roReason) {
      return replyNow('deny', `Blocked: ${roReason}`, {
        message: `Blocked by Agent Hub: ${roReason}. Do not modify pinned read-only folders; work in a separate copy or git worktree.`,
      });
    }
    if (EDIT_TOOL_RE.test(String(p.toolName || ''))) {
      for (const rawTarget of collectInputPaths(p.input)) {
        const resolved = path.isAbsolute(rawTarget) ? rawTarget : path.resolve(effectiveCwd, rawTarget);
        const drift = this.db.checkClaimFileDrift(resolved);
        if (drift?.drifted) {
          const msg = `file '${resolved}' changed on disk since claim '${drift.claim.scope_key}' was stamped (expected sha256 ${drift.expected_hash.slice(0, 12)}, found ${(drift.actual_hash || 'missing').slice(0, 12)}). Re-read and refresh the claim before editing.`;
          return replyNow('deny', `Blocked: claim hash drifted (${drift.claim.scope_key})`, { message: `Blocked by Agent Hub: ${msg}` });
        }
      }
    }
    const guard = protectedReason(p.toolName, p.input);
    if (p.toolName === 'ExitPlanMode' && c.autoAcceptPlan) {
      this.#leavePlanMode(ctx);
      return replyNow('allow', 'Plan auto-accepted', { name: 'plan' });
    }
    if (ctx.effectiveMode === 'plan' || ctx.planMode) {
      const planBlock = planModeBlockReason(p.toolName, p.input);
      if (planBlock) return replyNow('deny', `Blocked (plan mode): ${p.summary || p.toolName}`, { message: `Blocked by Agent Hub: ${planBlock}. Switch out of Plan mode to make edits.` });
    }

    const canAutoApprove = !guard && !ctx.taintGuarded && !ctx.untrustedTrigger && p.toolName !== 'ExitPlanMode' && p.toolName !== 'AskUserQuestion';
    if (canAutoApprove && ctx.effectiveMode === 'auto_safe') {
      const claimPaths = (this.db.listClaims?.({ status: 'active', owner: c.id }) || []).map((cl) => cl.file_path).filter(Boolean);
      const wtRoot = ctx.resolvedWorktreeCwd || st.worktreePath || '';
      const allowedRoots = wtRoot ? [wtRoot, ...claimPaths] : claimPaths.length ? claimPaths : [c.cwd || this.config.rootDir].filter(Boolean);
      const safeEval = evaluateAutoSafe(p.toolName, p.input, { allowedRoots, readOnlyDirs: roDirs, cwd: effectiveCwd });
      if (safeEval.allow) return replyNow('allow', `Allowed (auto_safe: ${safeEval.reason})`);
    }
    if (canAutoApprove && ctx.effectiveMode === 'yolo') return replyNow('allow', 'Allowed (Timed full auto)');
    if (canAutoApprove) {
      const matched = this.store.listApprovalRules({ agent: c.id }).find((rule) =>
        matchesApprovalRule(rule, { agentId: c.id, toolName: p.toolName, summary: p.summary, input: p.input, cwd: effectiveCwd }),
      );
      if (matched) return replyNow('allow', `Allowed by hub rule (${matched.pattern})`);
    }

    const id = `apr_${crypto.randomUUID().slice(0, 12)}`;
    const approval = this.store.createApproval({
      id, run_id: ctx.run_id, agent_id: c.id, instance_uid: c.uid, reply_seq: ctx.msg.seq,
      tool_name: p.toolName, summary: p.summary, input: p.input,
      reason: guard ? `Protected action: ${guard}. Never auto-approved.` : p.reason,
      can_always: !guard && Array.isArray(p.suggestions) && p.suggestions.length > 0, protectedAction: Boolean(guard),
      expires_at: new Date(Date.now() + c.approvalTimeoutSec * 1000).toISOString(),
    });
    if (!approval) {
      const message = 'Approval input exceeds 2 MiB. Split the request into smaller steps for review.';
      return replyNow('deny', message, { message });
    }
    const timer = setTimeout(() => {
      if (!this.pendingApprovals.has(id)) return;
      this.pendingApprovals.delete(id);
      const resolved = this.store.resolveApproval(id, { status: 'expired', decided_by: 'timeout', note: 'no decision in time' });
      targetSession?.respondPermission(p.requestId, { behavior: 'deny', message: 'Nobody approved this in time; it was denied automatically.' });
      this.#afterApproval(st, resolved);
      this.#notice(ctx.msg, unansweredNotice(c, p), `${c.id}:${id}`);
    }, c.approvalTimeoutSec * 1000);
    timer.unref?.();
    this.pendingApprovals.set(id, { agentId: c.id, requestId: p.requestId, timer, session: targetSession });
    ctx.approvals.push(approval);
    ctx.status = 'awaiting_approval';
    this.store.updateRun(ctx.run_id, { status: 'awaiting_approval' });
    this.#setLive(ctx, { status: 'awaiting_approval' });
    this.#broadcast('approval_requested', { approval });
    this.#broadcast('run_status', { run_id: ctx.run_id, status: 'awaiting_approval' });
    this.#broadcast('runners_updated', { agents: this.listAgents() });
  }

  #retireParticipantState(handle, reason) {
    const note = `released: ${reason}`;
    const released = this.db.db
      .prepare("UPDATE claims SET status = 'released', notes = CASE WHEN notes = '' THEN ? ELSE notes || char(10) || ? END, updated_at = ? WHERE owner = ? AND status = 'active'")
      .run(note, note, nowIso(), handle).changes;
    this.db.db.prepare('DELETE FROM agent_cursors WHERE agent_id = ?').run(handle);
    this.db.db.prepare('DELETE FROM channel_cursors WHERE agent_id = ?').run(handle);
    if (released) this.#broadcast('claims_updated', { released_owner: handle, count: released });
    return released;
  }

  #expireRunApprovals(ctx, note, { swallow = false, active = null } = {}) {
    for (const a of ctx.approvals) {
      const pending = this.pendingApprovals.get(a.id);
      if (!pending) continue;
      clearTimeout(pending.timer);
      this.pendingApprovals.delete(a.id);
      try {
        const resolved = this.store.resolveApproval(a.id, { status: 'expired', decided_by: 'system', note });
        if (active) this.#afterApproval(active, resolved);
        else if (resolved && !this.closed) this.#broadcast('approval_resolved', { approval: resolved });
      } catch (err) {
        if (!swallow) throw err;
      }
    }
  }

  #closeOutRun(st, ctx, reason) {
    this.#expireRunApprovals(ctx, reason, { swallow: true });
    try { this.store.updateRun(ctx.run_id, { status: 'interrupted', error: reason, ended_at: nowIso() }); } catch { /* db closing */ }
    this.live.delete(ctx.run_id);
    if (!this.closed) this.#broadcast('run_finished', { run_id: ctx.run_id, agent: st.config.id, status: 'interrupted', message_seq: null });
  }

  async #enforcePostTurnBudget(st, c, turnWorkspaceId) {
    if (c.maxBudgetUsd == null || c.maxBudgetUsd <= 0 || typeof this.db.getAgentTotalSpend !== 'function') return;
    const totalSpend = this.db.getAgentTotalSpend(c.id).cost_usd;
    if (totalSpend < c.maxBudgetUsd) return;
    const justExceeded = !st.budgetPaused;
    st.budgetPaused = true;
    st.budgetPausedReason = `budget cap reached ($${totalSpend.toFixed(4)} / $${c.maxBudgetUsd.toFixed(2)})`;
    this.#cancelQueue(st, { error: st.budgetPausedReason });
    await this.#stopAllSessions(st).catch(() => {});
    if (!justExceeded) return;
    this.#broadcast('runner_budget_exceeded', {
      agent_id: c.id, workspace_id: turnWorkspaceId, spent_usd: totalSpend, max_budget_usd: c.maxBudgetUsd, reason: st.budgetPausedReason,
    });
    const wsGeneral = turnWorkspaceId && turnWorkspaceId !== 'default' ? `${turnWorkspaceId}__general` : 'general';
    const alertChannel = this.db.getChannel(wsGeneral) ? wsGeneral : 'general';
    const ownerHandle = this.config.defaultHuman || 'human';
    const alertBody = `@${ownerHandle} @${c.id} was automatically paused after reaching its $${c.maxBudgetUsd.toFixed(2)} spending cap ($${totalSpend.toFixed(4)} spent). Raise or clear the cap in Agents to resume.`;
    let alertSeq = null;
    try {
      alertSeq =
        this.runtime.postAndBroadcast({
          channel: alertChannel, sender: 'system', to: [ownerHandle], kind: 'alert', subject: `Budget cap exceeded: @${c.id}`, body: alertBody,
          meta: { managed_notice: true, budget_exceeded: true, agent_id: c.id, spent_usd: totalSpend, max_budget_usd: c.maxBudgetUsd, hop: this.maxHops },
          wake: true,
        })?.message?.seq ?? null;
    } catch { /* ignore if alert channel missing */ }
    this.runtime.dispatchWebhookNotification?.('budget', {
      title: `Budget cap exceeded: @${c.id}`, body: alertBody, agent_id: c.id, workspace_id: turnWorkspaceId,
      spent_usd: totalSpend, max_budget_usd: c.maxBudgetUsd, channel: alertChannel, seq: alertSeq,
    });
  }

  #trackGit(work) {
    const settled = Promise.resolve(work).catch(() => {}).finally(() => this.pendingGit.delete(settled));
    this.pendingGit.add(settled);
    return work;
  }

  // Two runs that write in the same Git checkout at the same time end up in one diff, and nobody can tell whose change is whose.
  // Both are marked, so that Revert on one of them does not take the other's work along.

  #workingFolders() { return [...this.agents.values()].map((a) => a.current?.folder).filter(Boolean); }

  #enterFolder(agent) {
    const folder = { agent, root: '', started: false, shared: false, met: this.#workingFolders() };
    for (const other of folder.met) if (!other.started) other.met.push(folder);
    return folder;
  }

  /** From here on the run may write. A run that has just ended here is first allowed to record what it left behind. */
  async #claimFolder(folder, root) {
    folder.root = root;
    if (root) {
      await Promise.all([...this.folderRecords].filter((r) => r.root === root).map((r) => r.done));
      for (const other of [...folder.met, ...this.#workingFolders()]) {
        if (other !== folder && other.started && other.root === root) other.shared = folder.shared = true;
      }
    }
    folder.met = [];
    folder.started = true;
  }

  /** Records what the run changed. Called the moment it ends, before its reply can set another agent to work here. */
  #recordFolder(ctx) {
    const { folder, gitBaseline: baseline } = ctx;
    if (!folder?.root) return null;
    const record = { root: folder.root, done: null };
    record.done = this.#trackGit(captureGitDiff(ctx.effectiveCwd, { env: this.baseEnv, baseline }).catch(() => null)
      .then((diff) => (diff && folder.shared ? { ...diff, shared: true } : diff))
      .finally(() => this.folderRecords.delete(record)));
    this.folderRecords.add(record);
    return record.done;
  }

  #saveRunDiff(runId, agentId, recorded) {
    this.#trackGit(recorded.then((gitDiff) => {
      if (!gitDiff || this.closed) return;
      this.store.updateRun(runId, { diff_json: JSON.stringify(gitDiff) });
      this.#broadcastRunDiff(runId, agentId, gitDiff);
    }));
  }

  async #onTurnEnd(st, r) {
    const ctx = st.current;
    if (!ctx) return;
    const c = st.config;
    st.current = null;
    st.finalizing = true;
    try {
      for (const f of ctx.tempImageFiles || []) fs.promises.unlink(f).catch(() => {});
      if (this.closed || st.deleted || ctx.kickedFromChannel) {
        const reason = this.closed
          ? 'hub stopped mid-run; check its work before retrying'
          : st.deleted ? 'agent deleted mid-run; check its work' : `removed from #${ctx.kickedFromChannel} mid-run`;
        this.#closeOutRun(st, ctx, reason);
        return;
      }
      this.#expireRunApprovals(ctx, 'run ended');
      const finalDiff = (r.diff ? summarizeUnifiedDiff(r.diff, { source: c.provider }) : null) || ctx.diff || null;
      const recordedDiff = !finalDiff && (r.ok || ctx.activity.length > 0) ? this.#recordFolder(ctx) : null;

      // A normal completion can win the race with a run-specific interrupt.
      const cancelled = (ctx.cancelRequested || ctx.requestingCancel) && !r.ok &&
        (ctx.interrupted || /^(?:Request )?(?:interrupted|cancell?ed|aborted)(?: by (?:the )?(?:human|user))?\.?$/i.test(r.error));
      if (cancelled) ctx.interrupted = true;
      const status = ctx.interrupted ? 'interrupted' : r.ok ? 'done' : 'error';
      const rawBody = ctx.text.trim() || (r.resultText || '').trim();
      const errStr = !r.ok ? String(r.error || 'unknown error').trim().slice(0, 800) : '';
      const errInfo = !r.ok ? classifyTurnError(`${rawBody}\n${errStr}`) : null;
      const fatalAuth = !r.ok && !ctx.interrupted && errInfo?.kind === 'auth';
      const turnModel = r.model || ctx.usageLive?.model || ctx.turnModel || c.model || '';

      const failRecord = (logText) => {
        this.store.updateRun(ctx.run_id, { status: 'error', model: turnModel, error_kind: errInfo.kind, error: errStr, ended_at: nowIso() });
        this.live.delete(ctx.run_id);
        this.#pushLog(st, 'fallback', logText);
      };

      // 1. Auto-fallback across configured fallbackModels before emitting failure
      if (
        !r.ok && !ctx.interrupted && !ctx.cancelRequested && c.provider !== 'openai-compat' && !ctx.text.trim() &&
        errInfo && ['quota', 'rate_limit', 'model_unavailable'].includes(errInfo.kind) &&
        Array.isArray(c.fallbackModels) && c.fallbackModels.length
      ) {
        const attempted = new Set([...(ctx.attemptedModels || []), turnModel, c.model].filter(Boolean));
        const nextModel = c.fallbackModels.find((m) => m && !attempted.has(m));
        if (nextModel) {
          failRecord(`${turnModel || 'default'} failed (${errInfo.kind}); auto-retrying with fallback model '${nextModel}'`);
          this.#broadcast('run_finished', { run_id: ctx.run_id, agent: c.id, status: 'error', error: errStr, error_kind: errInfo.kind, fallback_retrying: nextModel, message_seq: null });
          this.#enqueue(st, {
            ...ctx.msg,
            meta: {
              ...(ctx.msg.meta || {}), priority: 'front', overrides: { ...(ctx.overrides || {}), model: nextModel },
              _attempted_models: [...attempted, nextModel],
              _fallback_from: ctx.fallbackFrom || turnModel || c.model || 'default',
              _fallback_reason: `${turnModel || 'default'} failed (${errInfo.kind}): ${errStr.slice(0, 120)}`,
            },
          }, ctx.hop);
          this.#broadcastAgents();
          return;
        }
      }

      // 2. Auto-failover across fallbackAgents once per turn
      if (
        !r.ok && !ctx.interrupted && !ctx.cancelRequested && !ctx.text.trim() && errInfo && ['quota', 'rate_limit', 'budget'].includes(errInfo.kind) &&
        Array.isArray(c.fallbackAgents) && c.fallbackAgents.length && !ctx.agentFailoverUsed
      ) {
        const nextAgent = this.#pickFallbackAgent(st, ctx.channel);
        if (nextAgent) {
          Object.assign(st, { lastError: errStr, lastErrorKind: errInfo.kind, lastErrorAt: nowIso(), lastFailedRunId: ctx.run_id });
          failRecord(`@${c.id} failed (${errInfo.kind}); auto-failing over to @${nextAgent}`);
          try {
            const fo = this.#tryQuotaFailover(st, ctx.msg, ctx.hop);
            if (fo) {
              if (!st.budgetPaused && !st.authPaused && c.enabled) this.db.touchAgent(c.id, 'online');
              this.#broadcast('run_finished', {
                run_id: ctx.run_id, agent: c.id, channel: ctx.channel, status: 'error',
                error: redactSecrets(errStr), error_kind: errInfo.kind,
                failover_to: fo.nextAgent, handoff_seq: fo.res.handoff_seq, message_seq: null,
              });
              this.#broadcastAgents();
              return;
            }
          } catch (failoverErr) {
            this.#pushLog(st, 'warning', `quota failover to @${nextAgent} failed: ${failoverErr?.message || failoverErr}`);
          }
        }
      }

      if (status === 'done') Object.assign(st, { lastError: '', lastErrorKind: '', lastErrorAt: null, lastFailedRunId: null });
      else if (status === 'error') Object.assign(st, { lastError: errStr, lastErrorKind: errInfo?.kind || 'unknown', lastErrorAt: nowIso(), lastFailedRunId: ctx.run_id });

      let suppressPost = false;
      let linkedHubPost = null;
      if (status === 'interrupted' && !rawBody) {
        suppressPost = true;
      } else if (status === 'done' && !ctx.interrupted && typeof this.db.readMessages === 'function') {
        const hubPosts = this.db.readMessages({ channel: ctx.channel, since_seq: ctx.startedSeq ?? 0, sender: c.id, limit: 50 }).filter((m) => !m.meta?.managed);
        const lastHubPost = hubPosts.at(-1);
        if (lastHubPost && isDuplicateOfHubPost(rawBody, lastHubPost)) { suppressPost = true; linkedHubPost = lastHubPost; }
      }

      let body = rawBody;
      if (!suppressPost) {
        if (status === 'interrupted') body = `${rawBody}\n\n_Interrupted._`;
        else if (!r.ok) {
          const rawLower = rawBody.toLowerCase();
          const errLower = errStr.toLowerCase();
          body = !rawBody || rawLower === errLower || (errLower && rawLower.includes(errLower)) ? `**Run failed:** ${errStr}` : `${rawBody}\n\n**Run failed:** ${errStr}`;
        }
        body = redactSecrets(body || '_(no reply)_');
      }

      if (fatalAuth) {
        await this.#stopAllSessions(st).catch(() => {});
        this.store.clearSession(c.uid, ctx.channel);
        st.authPaused = true;
        st.authPausedReason = errStr.slice(0, 200);
        this.#cancelQueue(st, { error: st.authPausedReason });
        this.#syncAgentRow(c, 'offline', st);
      }

      const tokens = extractTokenCounts(r.usage);
      // Provider totals bill a whole turn, sometimes many model calls. An
      // explicit null lastStepUsage means there was no current input sample.
      const live = ctx.usageLive?.model === turnModel ? ctx.usageLive : null;
      const lastInput = r.lastStepUsage ? extractTokenCounts(r.lastStepUsage).input_tokens : null;
      const contextUsed = r.contextUsed ?? lastInput ?? live?.contextUsed ?? (r.lastStepUsage === undefined ? tokens.input_tokens : 0);
      const finalUsageLive = this.#buildUsageLive(c, turnModel, {
        inputTokens: tokens.input_tokens, cachedTokens: tokens.cached_tokens, outputTokens: tokens.output_tokens,
        contextUsed, contextKind: r.contextKind || live?.contextKind,
        contextWindow: Number(r.contextWindow || live?.contextWindow || 0),
        contextWindowSource: r.contextWindow ? r.contextWindowSource : live?.contextWindowSource,
        costUsd: r.costUsd, usage: r.usage,
      });
      if (live && live.contextUsed === contextUsed) finalUsageLive.observedAt = live.observedAt;
      if (ctx.autoCompactedAt) finalUsageLive.autoCompactedAt = ctx.autoCompactedAt;
      const sessionId = r.sessionId || ctx.session_id || ctx.session?.sessionId;
      if (sessionId && !ctx.discardContext && status === 'done' && this.#contextAllowed(st, ctx.channel)) {
        this.store.finishSessionTurn(c.uid, ctx.channel, sessionId, ctx.contextRevision, {
          run_id: ctx.run_id, model: turnModel, usage_live: finalUsageLive.contextUsed || ctx.autoCompactedAt ? finalUsageLive : null,
        });
        const preEval = evaluatePrecompactThresholds(finalUsageLive, c);
        if (preEval.shouldPrepare) {
          const postTurnRev = this.store.getSession(c.uid, ctx.channel)?.context_revision || '';
          const chName = ctx.channel;
          if (postTurnRev) setImmediate(() => this.#prepareBackgroundCompaction(st, chName, postTurnRev, preEval));
        }
      }
      const timelineCompact = ctx.timeline.slice(-LIMITS.timeline).map((e) =>
        e.type !== 'tool'
          ? e
          : {
              id: e.id, type: 'tool', name: e.name, summary: e.summary, ...(e.input ? { input: e.input } : {}),
              ...(e.output ? { output: e.output } : {}), status: e.status, ok: e.ok, durationMs: e.durationMs,
              ...(e.file_edit ? { file_edit: e.file_edit } : {}), at: e.at,
            },
      );

      if (this.onAfterTurn) {
        try {
          const afterRes = await Promise.race([
            this.#trackGit(this.onAfterTurn({
              agentId: c.id, runId: ctx.run_id, channel: ctx.channel, cwd: ctx.effectiveCwd, msg: ctx.msg,
              status, ok: Boolean(r.ok), empty: !rawBody && !linkedHubPost, fatalAuth, error: errStr,
              errorKind: errInfo?.kind || '', diff: finalDiff, costUsd: finalUsageLive.costUsd,
              usage: r.usage || null, timeline: timelineCompact, checkpointBefore: ctx.checkpointBefore || '',
            })),
            new Promise((resolve) => setTimeout(() => resolve(null), 5000).unref?.()),
          ]);
          const refAfter = afterRes?.checkpointAfter || afterRes?.ref || '';
          if (refAfter) {
            ctx.checkpointAfter = String(refAfter);
            this.#recordRunEvent(st, 'checkpoint', { phase: 'after', ref: ctx.checkpointAfter }, { ctx });
          }
        } catch (hookErr) { this.#pushLog(st, 'warning', `onAfterTurn error: ${hookErr.message}`); }
      }
      // The turn itself ended before the hub began to close, and close() waits for this, so its answer is still saved.
      if (this.closeDone || st.deleted) { this.#closeOutRun(st, ctx, 'hub stopped mid-run'); return; }

      const thinkingClean = ctx.thinking ? redactSecrets(ctx.thinking).trim() : '';
      const errorExtra = status === 'error'
        ? {
            error: redactSecrets(errStr),
            error_kind: errInfo?.kind || 'unknown',
            recovery: {
              can_retry: Boolean(ctx.msg?.seq), can_switch_model: true,
              switch_model_suggested: Boolean(errInfo?.switchModelSuggested),
              error_kind: errInfo?.kind || 'unknown',
              summary: errInfo?.summary || 'Turn failed — inspect error details or retry.',
              fallback_models: c.fallbackModels || [], available_models: this.#availableModelsFor(st),
            },
          }
        : {};
      const checkpoints = {
        ...(ctx.checkpointBefore ? { checkpoint_before: ctx.checkpointBefore } : {}),
        ...(ctx.checkpointAfter ? { checkpoint_after: ctx.checkpointAfter } : {}),
      };
      const triggerBlind = (ctx.msg?.seq ? this.db.getMessage?.(ctx.msg.seq)?.meta?.blind_round : null) || ctx.msg?.meta?.blind_round || null;
      const activeBlindRoundId =
        status !== 'error' && triggerBlind?.status === 'sealed' && typeof triggerBlind.id === 'string' && Array.isArray(triggerBlind.targets) && triggerBlind.targets.includes(c.id)
          ? triggerBlind.id : '';

      let posted = null;
      if (!suppressPost) {
        try {
          posted = this.runtime.postAndBroadcast({
            channel: ctx.msg.channel, sender: c.id, reply_to: ctx.msg.reply_to ?? ctx.msg.seq,
            kind: status === 'error' ? 'alert' : 'chat', body, client: 'agent-hub', allowArchived: true,
            meta: {
              managed: true, run_id: ctx.run_id, trigger_seq: ctx.msg?.seq ?? null, channel: ctx.channel, hop: ctx.hop + 1,
              ...(activeBlindRoundId ? { blind_round_id: activeBlindRoundId } : {}),
              provider: c.provider, model: turnModel, status, duration_ms: Date.now() - ctx.started,
              ...(ctx.turnModel && ctx.turnModel !== turnModel ? { requested_model: ctx.turnModel } : {}),
              cost_usd: finalUsageLive.costUsd, usage: r.usage || null, usage_live: finalUsageLive,
              tools: ctx.activity.slice(-20).map((a) => ({ name: a.name, summary: a.summary.slice(0, 120), status: a.status })),
              timeline: timelineCompact,
              ...(thinkingClean ? { thinking_summary: thinkingClean.replace(/\s+/g, ' ').slice(0, 240), thinking: thinkingClean.slice(0, 4000) } : {}),
              ...(ctx.plan?.length ? { plan: ctx.plan } : {}),
              ...checkpoints, approvals: ctx.approvals.length, memory_used: ctx.memoryUsed || 0,
              ...(ctx.taintGuarded ? { taint_guarded: true } : {}),
              ...(r.fallbackFrom || ctx.fallbackFrom ? { fallback_from: r.fallbackFrom || ctx.fallbackFrom, fallback_reason: r.fallbackReason || ctx.fallbackReason || '' } : {}),
              ...errorExtra,
              ...(finalDiff
                ? {
                    diff_files: finalDiff.files.length, diff_added: finalDiff.added, diff_deleted: finalDiff.deleted,
                    diff_file_list: finalDiff.files.slice(0, 50).map((f) => ({ path: f.path, additions: f.added || 0, deletions: f.deleted || 0, ...(f.untracked ? { untracked: true } : {}) })),
                  }
                : {}),
            },
          }).message;
        } catch (err) { this.#pushLog(st, 'post', err.message); }
      }

      const replySeq = posted?.seq ?? linkedHubPost?.seq ?? null;
      const turnWorkspaceId = this.db.getChannel(ctx.msg.channel)?.workspace_id || 'default';
      this.store.updateRun(ctx.run_id, {
        status, reply_seq: replySeq, session_id: r.sessionId || ctx.session_id || '', model: turnModel,
        error_kind: cancelled ? 'cancelled' : r.ok ? '' : errInfo?.kind || 'unknown', cost_usd: finalUsageLive.costUsd,
        input_tokens: tokens.input_tokens, output_tokens: tokens.output_tokens, cached_tokens: tokens.cached_tokens,
        context_used: finalUsageLive.contextUsed, context_window: finalUsageLive.contextWindow,
        timeline_json: timelineCompact.length ? JSON.stringify(timelineCompact) : '',
        ...checkpoints, error: r.ok ? '' : String(r.error || '').slice(0, 2000), ended_at: nowIso(),
        ...(finalDiff ? { diff_json: JSON.stringify(finalDiff) } : {}),
        ...(ctx.output?.chunks.length ? { output_json: JSON.stringify({ chunks: ctx.output.chunks, total_bytes: ctx.output.bytes, truncated: ctx.output.truncated }) } : {}),
      });

      if (typeof this.db.recordRunnerUsage === 'function') {
        try {
          const usageRec = {
            workspace_id: turnWorkspaceId, agent_id: c.id, provider: c.provider, model: turnModel,
            input_tokens: tokens.input_tokens, output_tokens: tokens.output_tokens, cost_usd: finalUsageLive.costUsd,
          };
          this.db.recordRunnerUsage({ run_id: ctx.run_id, ...usageRec, turn_ok: Boolean(r.ok) });
          this.#broadcast('usage_updated', {
            ...usageRec, cached_tokens: tokens.cached_tokens,
            context_used: finalUsageLive.contextUsed, context_window: finalUsageLive.contextWindow, context_pct: finalUsageLive.contextPct,
          });
        } catch (err) { this.#pushLog(st, 'usage', err.message); }
      }

      if (this.closed) { this.live.delete(ctx.run_id); return; }
      await this.#enforcePostTurnBudget(st, c, turnWorkspaceId);
      if (recordedDiff) this.#saveRunDiff(ctx.run_id, c.id, recordedDiff);
      this.live.delete(ctx.run_id);
      if (st.budgetPaused || st.authPaused || !c.enabled) this.#syncAgentRow(c, 'offline', st);
      else this.db.touchAgent(c.id, 'online');
      this.#refreshWorktreeCache(st, { force: true });
      this.#broadcast('run_finished', {
        run_id: ctx.run_id, agent: c.id, channel: ctx.channel, trigger_seq: ctx.msg?.seq ?? null, model: turnModel,
        status, message_seq: replySeq, cost_usd: finalUsageLive.costUsd, usage_live: finalUsageLive, ...errorExtra, ...checkpoints,
      });
      this.#broadcastAgents();
    } finally {
      const chanEntry = st.sessionsByChannel?.get(ctx.channel);
      if (chanEntry) chanEntry.lastActivityAt = Date.now();
      st.finalizing = false;
      if (!st.budgetPaused && !st.authPaused && !this.closed && !st.deleted) setImmediate(() => this.#runNext(st));
      if (c.provider === 'codex' && !this.closed) this.#kickCodex(st);
      if (this.memoryConcurrencyCap != null && !this.closed && !this.paused && !this.memoryPaused) {
        for (const other of this.agents.values()) {
          if (other !== st && !other.current && other.queue.length) setImmediate(() => this.#runNext(other));
        }
      }
    }
  }

  // ---------------- HTTP (/api/runner/*) ----------------

  async #handleKeyRoute(m, name, req, readJsonBody) {
    if (!KEY_NAME_RE.test(name)) throw new RunnerHttpError(400, 'key names use a-z, 0-9, ., - and _ (up to 64)');
    const ref = `keychain:${name}`;
    if (m === 'DELETE') {
      const removed = await this.#keychainCall('delete', name);
      this.store.forgetKey(name);
      for (const st of this.agents.values()) if (st.config.apiKeyRef === ref && !st.current) this.#stopAllSessions(st).catch(() => {});
      return { ok: true, removed };
    }
    const body = await readJsonBody(req);
    const value = String(body.value ?? '');
    if (looksLikeClaudeOAuth(value)) {
      throw new RunnerHttpError(400, 'That is a Claude subscription (OAuth) token. Anthropic allows it only inside Claude Code itself; use a Console API key.');
    }
    const kind = blockedKeyKind(value);
    if (kind) throw new RunnerHttpError(400, `That is ${kind}.`);
    try { await this.#keychainCall('set', name, value); } catch (err) { throw new RunnerHttpError(400, err.message); }
    this.store.recordKey(name, { provider: body.provider || '', label: body.label || '' });
    let updatedAny = false;
    for (const st of this.agents.values()) {
      if (st.config.apiKeyRef !== ref) continue;
      if (!st.current) this.#stopAllSessions(st).catch(() => {});
      if (this.#clearAuthPause(st, { resetBreaker: true })) updatedAny = true;
    }
    if (updatedAny) this.#broadcastAgents();
    return { ok: true, key: { name, ref, store: this.keychain.storeName } };
  }

  async #handleProviderProbe(p, body) {
    const baseUrl = String(body.baseUrl || '').trim();
    if (!/^https?:\/\/[^\s]+$/i.test(baseUrl)) throw new RunnerHttpError(400, 'baseUrl (http/https) is required');
    const blocked = blockedEndpoint(baseUrl);
    if (blocked) return { ok: false, blocked: true, error: `${blocked.why} (${blocked.source})` };
    let apiKey = '';
    if (body.apiKeyEnv) apiKey = this.baseEnv[String(body.apiKeyEnv)] || '';
    else if (body.apiKeyRef && /^keychain:/.test(String(body.apiKeyRef))) apiKey = (await this.#keychainCall('get', String(body.apiKeyRef).slice(9))) || '';
    if ((body.apiKeyEnv || body.apiKeyRef) && !apiKey) return { ok: false, error: 'the key is not set (env var empty or keychain entry missing)' };
    if (looksLikeClaudeOAuth(apiKey) || blockedKeyKind(apiKey)) {
      return { ok: false, blocked: true, error: 'this key type may not be used from Agent Hub (see Accounts & terms)' };
    }
    if (p.endsWith('/models')) return listModels({ baseUrl, apiKey });
    const model = String(body.model || '').trim();
    if (!model) throw new RunnerHttpError(400, 'model is required');
    return { ...(await testConnection({ baseUrl, model, apiKey })), verification: 'protocol' };
  }

  async handleHttp(req, res, urlObj, { readJsonBody, sendJson, defaultHuman, actor = 'api', boundAgent = null }) {
    const p = urlObj.pathname;
    const m = req.method;
    const sp = urlObj.searchParams;
    const ok = (data, status = 200) => (sendJson(res, status, data), true);
    const readOpt = () => readJsonBody(req).catch(() => ({}));
    try {
      if (m !== 'GET' && (boundAgent || actor === 'teammate')) {
        throw new RunnerHttpError(403, 'scoped participant tokens cannot modify managed agents, rules, or approvals');
      }
      if (m !== 'GET' && actor !== 'human') {
        const isApproval = p.startsWith('/api/runner/approvals/');
        if (!(isApproval ? this.config.runners?.apiApprovals : this.config.runners?.apiAdmin)) {
          throw new RunnerHttpError(
            403,
            isApproval
              ? 'approvals must come from the owner in the web UI (set AGENT_HUB_API_APPROVALS=1 to allow API approvals)'
              : 'changing managed agents is limited to the owner in the web UI (set AGENT_HUB_API_ADMIN=1 for automation)',
          );
        }
      }

      const exactKey = `${m} ${p}`;
      const exactRoutes = {
        'POST /api/runner/recent-folders/check': async () => {
          if (actor !== 'human') throw new RunnerHttpError(403, 'folder suggestions are available in the owner browser only');
          const { folders } = await readJsonBody(req);
          if (!Array.isArray(folders) || folders.length > 8) throw new RunnerHttpError(400, 'expected up to eight folder paths');
          return ok({ folders: await eligibleRecentFolders(folders, this.config.runners.protectedFolders) });
        },
        'GET /api/runner/presets': () => {
          const refresh = sp.get('refresh') === 'true';
          return ok({
            presets: MODEL_PRESETS,
            acpPresets: detectPresetBinaries(ACP_PRESETS, { env: this.baseEnv, refresh }),
            cliPresets: detectPresetBinaries(CLI_PRESETS, { env: this.baseEnv, refresh }),
            checked: PRESETS_CHECKED,
            blocked: BLOCKED_ENDPOINTS.map((b) => ({ pattern: String(b.re), why: b.why, source: b.source })),
            terms: PROVIDER_TERMS, termsChecked: TERMS_CHECKED, keyStore: this.keychain.storeName,
          });
        },
        'GET /api/runner/keys': () => {
          if (actor === 'teammate') throw new RunnerHttpError(403, 'viewing runner API keys is limited to the owner in the web UI');
          return ok({ keys: this.store.listKeys(), store: this.keychain.storeName });
        },
        'POST /api/runner/providers/test': async () => ok(await this.#handleProviderProbe(p, await readJsonBody(req))),
        'POST /api/runner/providers/models': async () => ok(await this.#handleProviderProbe(p, await readJsonBody(req))),
        'GET /api/runner/providers': async () => ok(await this.describeProviders({ refresh: sp.get('refresh') === 'true' })),
        'GET /api/runner/agents': () => ok({ agents: this.listAgents(), paused: this.paused }),
        'POST /api/runner/agents': async () => ok({ agent: this.createAgent(await readJsonBody(req)) }, 201),
        'GET /api/runner/budget': () => ok(this.budgetSummary()),
        'GET /api/runner/usage': () => ok(this.usageSummary({ days: sp.get('days') })),
        'GET /api/runner/system': async () => ok(await this.systemHealth()),
        'POST /api/runner/pause': async () => ok(this.pause({ interruptRunning: Boolean((await readJsonBody(req)).interrupt) })),
        'POST /api/runner/stop-all': async () => ok(this.stopAll({ pause: Boolean((await readOpt()).pause) })),
        'POST /api/runner/resume': () => ok(this.resume()),
        'GET /api/runner/live': () => ok({ runs: this.liveRuns() }),
        'GET /api/runner/context': () => ok(this.channelContext(sp.get('channel'), {
          workspaceId: sp.get('workspace_id'), boundAgent,
          canManage: !boundAgent && (actor === 'human' || (actor !== 'teammate' && this.config.runners?.apiAdmin)),
        })),
        'GET /api/runner/runs': () => ok({ runs: this.store.listRuns({ agent: sp.get('agent'), limit: sp.get('limit') }) }),
        'GET /api/runner/approvals': () => ok({ approvals: this.store.listApprovals({ status: sp.get('status') || 'pending', agent: sp.get('agent') }) }),
        'GET /api/runner/rules': () => ok({ rules: this.store.listApprovalRules({ agent: sp.get('agent') }) }),
        'POST /api/runner/rules': async () => {
          const body = await readJsonBody(req);
          const rule = this.store.createApprovalRule({ ...normalizeApprovalRule(body), created_by: actor === 'human' ? defaultHuman : `api:${body.by || 'unknown'}` });
          this.#broadcastAgents();
          return ok({ rule }, 201);
        },
        'GET /api/runner/jobs': () => ok({ jobs: this.jobs.listJobs() }),
        'POST /api/runner/jobs': async () => {
          const body = await readJsonBody(req);
          return ok({ job: this.jobs.createJob(body, { createdBy: actor === 'human' ? defaultHuman : 'api', start: body.start === true }) }, 201);
        },
        'POST /api/runner/compare': async () => ok(this.dispatchCompare({ ...(await readJsonBody(req)), defaultHuman, actor }), 201),
        'GET /api/runner/workflows': async () => {
          if (actor === 'teammate' || boundAgent) throw new RunnerHttpError(403, 'workflows are limited to the room owner');
          return ok(await this.listWorkflows({ refresh: sp.get('refresh') === 'true' }));
        },
        'POST /api/runner/workflows': async () => ok(await this.saveCustomWorkflow(await readJsonBody(req)), 201),
        'POST /api/runner/workflows/analyze': async () => ok(await this.analyzeWorkflow(await readJsonBody(req))),
        'POST /api/runner/workflows/apply': async () => ok(await this.applyWorkflow(await readJsonBody(req), { defaultHuman, actor }), 201),
        'POST /api/runner/handoff': async () => ok(this.#handoffFromBody(await readJsonBody(req), false)),
        'POST /api/runner/handoff/preview': async () => ok(this.#handoffFromBody(await readJsonBody(req), true)),
      };
      if (exactRoutes[exactKey]) return await exactRoutes[exactKey]();

      const patterns = [
        [/^\/api\/runner\/keys\/([^/]+)$/, ['PUT', 'DELETE'], ([, k]) => this.#handleKeyRoute(m, decodeURIComponent(k), req, readJsonBody)],
        [/^\/api\/runner\/workflows\/([a-z0-9][a-z0-9_-]{0,63})$/, ['PUT', 'DELETE'], async ([, id]) => (
          m === 'DELETE' ? this.deleteCustomWorkflow(id) : this.saveCustomWorkflow(await readJsonBody(req), { existingId: id })
        )],
        [/^\/api\/runner\/providers\/([a-z0-9_-]+)\/models$/, ['GET'], ([, id]) => this.discoverProviderModels(id, { refresh: sp.get('refresh') === 'true' })],
        [/^\/api\/runner\/providers\/([a-z0-9_-]+)\/update$/, ['POST'], ([, id]) => this.updateProviderCli(id, { source: 'manual' })],
        [/^\/api\/runner\/rules\/([A-Za-z0-9_-]+)$/, ['DELETE'], ([, id]) => {
          if (!this.store.deleteApprovalRule(id)) throw new RunnerHttpError(404, `rule '${id}' not found`);
          this.#broadcastAgents();
          return { ok: true };
        }],
        [/^\/api\/runner\/approvals\/([A-Za-z0-9_-]+)$/, ['POST'], async ([, id]) => {
          const b = await readJsonBody(req);
          return this.decideApproval(id, {
            decision: b.decision, message: b.message, note: b.note,
            by: actor === 'human' ? defaultHuman : `api:${b.by || 'unknown'}`,
            saveRule: b.save_rule === true, remember: b.remember === true,
            ruleScope: b.rule_scope === 'all' ? 'all' : 'agent',
            rulePattern: b.rule_pattern || '', ruleCwdPrefix: b.rule_cwd_prefix,
            updatedInput: b.updatedInput ?? b.updated_input,
          });
        }],
        [/^\/api\/runner\/handles\/([A-Za-z0-9_@-]{1,40})$/, ['GET'], ([, h]) => this.checkHandle(h.replace(/^@/, ''), sp.get('base'))],
        [/^\/api\/runner\/runs\/([A-Za-z0-9_-]+)\/(events|diff|output|revert|retry)$/, ['GET', 'POST'], async ([, runId, sub]) => {
          if (m === 'GET' && sub === 'events') {
            const rawBefore = sp.get('before_seq');
            const beforeSeq = rawBefore == null ? null : Number(rawBefore);
            if (beforeSeq != null && (!Number.isSafeInteger(beforeSeq) || beforeSeq < 1)) throw new RunnerHttpError(400, 'before_seq must be a positive integer');
            const out = this.getRunEvents(runId, { beforeSeq });
            if (!out) throw new RunnerHttpError(404, `run '${runId}' not found`);
            return out;
          }
          if (m === 'GET' && sub === 'diff') {
            const diff = this.#liveCtxByRunId(runId)?.diff ?? this.store.getRunDiff(runId);
            if (diff === undefined) throw new RunnerHttpError(404, `run '${runId}' not found`);
            return { run_id: runId, diff: redactDiffForDisplay(diff) };
          }
          if (m === 'GET' && sub === 'output') {
            const b = this.#liveCtxByRunId(runId)?.output;
            if (b) return { run_id: runId, output: { chunks: b.chunks, total_bytes: b.bytes, truncated: b.truncated } };
            const output = this.store.getRunOutput(runId);
            if (output === undefined) throw new RunnerHttpError(404, `run '${runId}' not found`);
            return { run_id: runId, output };
          }
          if (m === 'POST' && sub === 'revert') return this.revertRun(runId, { confirm: (await readJsonBody(req)).confirm === true });
          if (m === 'POST' && sub === 'retry') {
            const b = await readOpt();
            return this.retryRun(runId, {
              confirm: b.confirm === true, model: b.model ? String(b.model).trim() : '',
              effort: b.effort ? String(b.effort).trim() : '', persistModel: b.persistModel === true || b.persist_model === true,
            });
          }
          return undefined;
        }],
        [/^\/api\/runner\/jobs\/([A-Za-z0-9_-]+)(?:\/(logs|start|stop|restart))?$/, ['GET', 'POST', 'DELETE'], async ([, jid, act]) => {
          if (act === 'logs' && m === 'GET') {
            const out = this.jobs.getJobLogs(jid);
            if (!out) throw new RunnerHttpError(404, `job '${jid}' not found`);
            return out;
          }
          if (act && act !== 'logs' && m === 'POST') {
            const job = act === 'start' ? this.jobs.startJob(jid) : act === 'stop' ? await this.jobs.stopJob(jid) : await this.jobs.restartJob(jid);
            if (!job) throw new RunnerHttpError(404, `job '${jid}' not found`);
            return { job };
          }
          if (!act && m === 'DELETE') {
            if (!(await this.jobs.deleteJob(jid))) throw new RunnerHttpError(404, `job '${jid}' not found`);
            return { ok: true };
          }
          return undefined;
        }],
        [/^\/api\/runner\/memory\/(\d+)$/, ['DELETE'], ([, id]) => {
          if (!this.store.deleteMemory(Number(id))) throw new RunnerHttpError(404, 'memory note not found');
          return { ok: true };
        }],
        [/^\/api\/runner\/agents\/([a-z][a-z0-9_-]{0,31})\/queue\/reorder$/, ['POST'], async ([, id]) => {
          const b = await readJsonBody(req);
          return this.reorderQueue(id, b.orderedIds || b.order || b.ids);
        }],
        [/^\/api\/runner\/agents\/([a-z][a-z0-9_-]{0,31})\/queue\/([A-Za-z0-9_-]+)$/, ['PATCH', 'DELETE'], async ([, id, itemId]) =>
          m === 'PATCH' ? this.updateQueuedTurn(id, itemId, await readJsonBody(req)) : this.removeQueuedTurn(id, itemId),
        ],
        [/^\/api\/runner\/agents\/([a-z][a-z0-9_-]{0,31})(?:\/([a-z]+))?$/, ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], ([, id, action]) =>
          this.#handleAgentRoute(m, id, action, { req, sp, readJsonBody, readOpt, actor, defaultHuman }),
        ],
      ];
      for (const [re, methods, fn] of patterns) {
        if (!methods.includes(m)) continue;
        const match = re.exec(p);
        if (!match) continue;
        const result = await fn(match);
        if (result !== undefined) return result?.__status ? ok(result.data, result.__status) : ok(result);
      }
      return false;
    } catch (err) {
      const status = err instanceof RunnerHttpError ? err.status : Number.isInteger(err?.status) ? err.status : 400;
      const errMsg = typeof err?.message === 'string' && err.message ? err.message : 'Request failed';
      const suggestion = typeof err?.suggestion === 'string' && err.suggestion ? err.suggestion : '';
      sendJson(res, status, { error: errMsg, ...(suggestion ? { suggestion } : {}) });
      return true;
    }
  }

  async #handleAgentRoute(m, id, action, { req, sp, readJsonBody, readOpt, actor, defaultHuman }) {
    if (!action) {
      if (m === 'GET') return { agent: this.#agentView(this.#requireAgent(id)) };
      if (m === 'PATCH') return { agent: this.updateAgent(id, await readJsonBody(req)) };
      if (m === 'DELETE') return this.deleteAgent(id);
      return undefined;
    }
    if (action === 'queue') {
      if (m === 'GET') return { agent_id: id, queue: this.listQueue(id) };
      if (m === 'PUT') { const b = await readJsonBody(req); return this.reorderQueue(id, b.orderedIds || b.order || b.ids); }
      return undefined;
    }
    if (action === 'overrides') {
      const ch = sp.get('channel') || 'general';
      if (m === 'GET') return { agent_id: id, channel: ch, overrides: this.getChannelOverrides(id, ch) };
      if (m === 'PUT' || m === 'PATCH') { const b = await readJsonBody(req); return this.setChannelOverrides(id, b.channel || ch, b.overrides ?? b); }
      if (m === 'DELETE') return this.setChannelOverrides(id, ch, null);
      return undefined;
    }
    if (m === 'POST' && action === 'interrupt') return this.interrupt(id);
    if (m === 'POST' && (action === 'reset' || action === 'compact')) {
      const b = await readJsonBody(req);
      if (Array.isArray(b) || (b.channel != null && typeof b.channel !== 'string')) throw new RunnerHttpError(400, 'Invalid session request');
      if (action === 'reset') return this.resetSession(id, b.channel || null, b.expected_revision);
      return this.compactSession(id, b.channel || '', { summary: b.summary || '', expectedRevision: b.expected_revision });
    }
    if (action === 'worktree') {
      const st = this.#requireAgent(id);
      const wtDir = worktreePathFor(this.config.dataDir, id);
      const repoDir = st.config.cwd || this.config.rootDir;
      if (m === 'GET') {
        const wt = await inspectWorktree(wtDir, this.baseEnv);
        st.worktreeCache = { value: wt, at: Date.now(), refreshing: false };
        return { worktree: wt, enabled: Boolean(st.config.worktree), repo: repoDir };
      }
      if (m === 'POST') {
        if (st.config.provider === 'openai-compat') throw new RunnerHttpError(400, 'worktree isolation is only available for CLI agents');
        const wt = await ensureAgentWorktree({ repoDir, worktreeDir: wtDir, agentId: id, env: this.baseEnv });
        st.worktreePath = wt.path;
        st.worktreeCache = { value: wt, at: Date.now(), refreshing: false };
        this.#broadcastAgents();
        return { worktree: wt };
      }
      if (m === 'DELETE') {
        if (st.current) throw new RunnerHttpError(409, 'agent is running; interrupt it first');
        const force = (await readOpt()).force === true || sp.get('force') === 'true';
        await this.#stopAllSessions(st).catch(() => {});
        const removed = await removeAgentWorktree({ repoDir, worktreeDir: wtDir, force, env: this.baseEnv });
        st.worktreePath = '';
        st.worktreeCache = { value: null, at: Date.now(), refreshing: false };
        this.#broadcastAgents();
        return removed;
      }
    }
    if (action === 'memory') {
      const st = this.#requireAgent(id);
      if (m === 'GET') return { memory: this.store.listMemory(st.config.uid, { query: sp.get('query') || '', limit: 100 }) };
      if (m === 'POST') {
        const b = await readJsonBody(req);
        return {
          __status: 201,
          data: {
            note: this.store.addMemory({
              agent_id: id, owner_uid: st.config.uid, scope: b.scope === 'shared' ? 'shared' : 'private',
              content: b.content, tags: b.tags, source: actor === 'human' ? `owner:${defaultHuman}` : 'api',
            }),
          },
        };
      }
    }
    return undefined;
  }

  #handoffFromBody(body, preview) {
    return this.handoffRun({
      fromAgent: body.from_agent ?? body.fromAgent ?? '', toAgent: body.to_agent ?? body.toAgent ?? '',
      channel: body.channel || 'general', prompt: body.prompt ?? '',
      maxChars: body.max_chars ?? body.maxChars ?? 16000, triggerReason: body.trigger_reason ?? body.triggerReason ?? 'manual',
      replyTo: body.reply_to ?? body.replyTo ?? null, preview, expectedContext: body.context_id,
      compact: body.compact === true, includeWork: body.include_work !== false,
    });
  }

  // ---------------- Retry, revert, compare, handoff & shutdown ----------------

  retryRun(runId, { confirm = false, model = '', effort = '', persistModel = false } = {}) {
    const run = this.store.getRun(runId);
    if (!run) throw new RunnerHttpError(404, `run '${runId}' not found`);
    if (run.status === 'interrupted' && !confirm) {
      throw new RunnerHttpError(409, 'this run was interrupted mid-way and may have done work; inspect it, then retry with confirm: true');
    }
    if (!['not_started', 'interrupted', 'error'].includes(run.status)) throw new RunnerHttpError(409, `run is '${run.status}', not retryable`);
    const st = this.#findAgentForRun(run);
    if (!st) throw new RunnerHttpError(409, 'the agent that owned this run no longer exists');
    const msg = run.trigger_seq ? this.db.getMessage(run.trigger_seq) : null;
    if (!msg) throw new RunnerHttpError(409, 'the triggering message is gone');

    const cleanModel = String(model || '').trim();
    const cleanEffort = String(effort || '').trim();
    const overridePatch = { ...(cleanModel ? { model: cleanModel } : {}), ...(cleanEffort ? { effort: cleanEffort } : {}) };
    if (cleanModel || cleanEffort) {
      try { normalizeAgentConfig(overridePatch, st.config); } catch (err) { throw new RunnerHttpError(400, err.message); }
      if (persistModel) this.updateAgent(st.config.id, { ...overridePatch, clearAuthPause: true });
    }
    this.#clearAuthPause(st);
    st.lastError = '';
    st.lastErrorKind = '';
    this.runtime.autoWake?.resetCircuitBreaker?.(st.config.id);

    const retryMsg = cleanModel || cleanEffort
      ? { ...msg, meta: { ...(msg.meta || {}), priority: 'front', overrides: { ...(msg.meta?.overrides || {}), ...overridePatch } } }
      : msg;
    this.store.updateRun(run.id, { status: 'retried' });
    const enq = this.#enqueue(st, retryMsg, run.hop || 0);
    return {
      ok: true, run_id: enq?.run_id || null, agent: st.config.id,
      model: cleanModel || st.config.model || '', persisted: Boolean(persistModel && (cleanModel || cleanEffort)),
    };
  }

  /** The folder a run worked in. Runs from before this was recorded: the agent's own worktree if it has one, else ''. */
  runFolder(runId) {
    const run = this.store.getRun(runId);
    if (!run) return '';
    const recorded = this.store.getRunFolder(runId);
    if (recorded) return recorded;
    const st = this.#findAgentForRun(run);
    const wtDir = worktreePathFor(this.config.dataDir, run.agent_id);
    return st?.worktreePath || (st?.config?.worktree && fs.existsSync(wtDir) ? wtDir : '');
  }

  /** Undoing files under a working agent would mix with what it writes. */
  async assertFolderIdle(cwd) {
    if (!fs.existsSync(cwd)) throw new RunnerHttpError(409, 'The folder this run worked in no longer exists.');
    await Promise.all([...this.folderRecords].map((r) => r.done));
    const busy = this.#workingFolders().filter((f) => f.root);
    const root = busy.length ? await gitFolderKey(cwd, this.baseEnv) : '';
    const other = root && busy.find((f) => f.root === root);
    if (other) throw new RunnerHttpError(409, `@${other.agent} is working in this folder. Stop it or wait until it is done.`);
  }

  async revertRun(runId, { confirm = false } = {}) {
    if (!confirm) throw new RunnerHttpError(400, 'reverting a run modifies files on disk; inspect the diff and resend with confirm: true');
    const run = this.store.getRun(runId);
    if (!run) throw new RunnerHttpError(404, `run '${runId}' not found`);
    const diff = this.store.getRunDiff(runId);
    if (!diff?.patch) throw new RunnerHttpError(409, 'no unified diff patch was stored for this run');
    if (diff.reverted_at) throw new RunnerHttpError(409, `this run diff was already reverted at ${diff.reverted_at}`);
    if (diff.truncated) throw new RunnerHttpError(409, 'stored diff was truncated at the size cap; revert manually with git');
    const blocked = revertBlockReason(diff);
    if (blocked) throw new RunnerHttpError(409, blocked);
    const st = this.#findAgentForRun(run);
    if (st?.current) throw new RunnerHttpError(409, `agent @${st.config.id} is currently running; interrupt it before reverting`);
    const targetCwd = this.runFolder(runId) || st?.config?.cwd || this.config.rootDir;
    await this.assertFolderIdle(targetCwd);
    for (const d of this.#effectiveReadOnlyDirs(st?.config)) {
      if (isInsideDir(targetCwd, d)) throw new RunnerHttpError(403, `cannot revert inside pinned read-only folder (${d})`);
    }
    const res = await revertUnifiedDiff(targetCwd, diff.raw_patch || diff.patch, { env: this.baseEnv });
    if (!res.ok) throw new RunnerHttpError(res.status || 409, res.error || 'revert failed');
    const updated = { ...diff, reverted_at: res.reverted_at };
    this.store.updateRun(runId, { diff_json: JSON.stringify(updated) });
    this.#broadcast('run_diff_reverted', { run_id: runId, agent: run.agent_id, reverted_at: res.reverted_at });
    return { ok: true, run_id: runId, reverted_at: res.reverted_at, diff: redactDiffForDisplay(updated) };
  }

  dispatchCompare({ channel = 'general', agents = [], prompt = '', sender = '', defaultHuman = 'human', actor = 'human', blind = false, blind_compare = false } = {}) {
    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) throw new RunnerHttpError(400, 'prompt is required for /compare');
    if (cleanPrompt.length > 16000) throw new RunnerHttpError(400, 'compare prompt exceeds 16000 characters');
    const list = [...new Set((Array.isArray(agents) ? agents : []).map(cleanHandle).filter(Boolean))];
    if (list.length < 2 || list.length > 6) throw new RunnerHttpError(400, 'compare requires between 2 and 6 distinct agent handles');
    const ch = this.#requireOpenChannel(channel);
    for (const id of list) {
      if (id === 'system' || id === defaultHuman) throw new RunnerHttpError(400, `@${id} cannot be a compare target`);
      if (!this.agents.has(id) && !this.db.getAgent(id)) throw new RunnerHttpError(404, `agent '@${id}' not found`);
    }
    const compareId = `cmp_${crypto.randomUUID().slice(0, 10)}`;
    const who = cleanHandle(sender || defaultHuman) || defaultHuman;
    const isBlind = blind === true || blind_compare === true;
    const posted = this.runtime.postAndBroadcast({
      channel: ch.name, sender: who, to: list, kind: 'chat',
      subject: `${isBlind ? 'Blind Compare' : 'Compare'}: ${list.map((a) => `@${a}`).join(' vs ')}`,
      body: `${list.map((a) => `@${a}`).join(' ')}\n\n${cleanPrompt}`,
      meta: {
        actor: actor === 'human' && who === defaultHuman ? 'human' : actor === 'human' ? 'web' : 'api',
        ...(isBlind ? { compare: true, blind_compare: true } : { compare: { id: compareId, agents: list, prompt: cleanPrompt.slice(0, 2000) } }),
      },
      wake: true, client: 'web',
    });
    return {
      compare_id: compareId, ...(posted.message?.meta?.blind_round ? { blind_round: posted.message.meta.blind_round } : {}),
      root_seq: posted.message.seq, channel: ch.name, agents: list, message: posted.message,
    };
  }

  async listWorkflows({ refresh = false } = {}) {
    const info = await this.describeProviders({ refresh });
    const customTemplates = this.store.listWorkflows();
    const templates = serializeWorkflowTemplates(info.providers, {
      checkHandle: (h, base) => this.checkHandle(h, base),
      customTemplates,
    });
    return {
      templates,
      patterns: WORKFLOW_PATTERNS,
      providers: info.providers,
      approvalModes: info.approvalModes,
    };
  }

  async analyzeWorkflow(body = {}) {
    // Runs while someone edits, so it uses the providers found last instead of probing every CLI again.
    const { providers } = this.detectCache?.value || await this.describeProviders();
    return { health: analyzeWorkflowHealth(body, providers) };
  }

  async saveCustomWorkflow(body = {}, { existingId = null } = {}) {
    if (existingId) {
      if (isBuiltInWorkflowId(existingId)) throw new RunnerHttpError(400, 'built-in workflow templates cannot be modified; save a custom copy instead');
      if (!this.store.getWorkflow(existingId)) throw new RunnerHttpError(404, `custom workflow '${existingId}' not found`);
    } else if (this.store.listWorkflows().length >= 50) {
      throw new RunnerHttpError(400, 'You have 50 saved workflows, which is the limit. Delete one first.');
    }

    let spec;
    try {
      spec = normalizeCustomWorkflow(body, { existingId });
    } catch (err) {
      throw new RunnerHttpError(400, err.message);
    }

    if (!existingId && this.store.getWorkflow(spec.id)) {
      const base = spec.id.slice(0, 50);
      let n = 2;
      while (this.store.getWorkflow(`${base}-${n}`)) n++;
      spec = { ...spec, id: `${base}-${n}` };
    }

    const saved = this.store.saveWorkflow(spec);
    const info = await this.describeProviders();
    const [serialized] = serializeWorkflowTemplates(info.providers, {
      checkHandle: (h, base) => this.checkHandle(h, base),
      customTemplates: [saved],
    }).filter((t) => t.id === saved.id);
    return {
      ok: true,
      workflow: serialized || saved,
      health: serialized?.health || analyzeWorkflowHealth(saved, info.providers),
    };
  }

  deleteCustomWorkflow(id) {
    const clean = String(id || '').trim().toLowerCase();
    if (isBuiltInWorkflowId(clean)) throw new RunnerHttpError(400, 'built-in workflow templates cannot be deleted');
    if (!this.store.deleteWorkflow(clean)) throw new RunnerHttpError(404, `custom workflow '${clean}' not found`);
    return { ok: true, id: clean };
  }

  async applyWorkflow(body = {}, { defaultHuman = 'human', actor = 'human' } = {}) {
    const customTemplates = this.store.listWorkflows();
    const tpl = workflowTemplateById(body?.templateId ?? body?.template_id, customTemplates);
    if (!tpl) throw new RunnerHttpError(404, `unknown workflow template '${String(body?.templateId || body?.template_id || '')}'`);

    const rawOverrides = Array.isArray(body?.agents) ? body.agents : [];
    const overrideByKey = new Map(rawOverrides.map((a) => [String(a?.roleKey || a?.key || ''), a]));
    const info = await this.describeProviders();
    const suggested = serializeWorkflowTemplates(info.providers, {
      checkHandle: (h, base) => this.checkHandle(h, base),
      customTemplates,
    }).find((t) => t.id === tpl.id);

    const workspaceId = String(body?.workspace_id || body?.workspaceId || 'default').trim() || 'default';
    const createChannel = body?.createChannel === true || body?.create_channel === true;
    const requestedChannel = String(body?.channelName || body?.channel || (createChannel ? tpl.defaultChannel : 'general')).trim();
    const targetChannelName = createChannel
      ? (requestedChannel.toLowerCase().replace(/^#+/, '').replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || tpl.defaultChannel)
      : this.#requireOpenChannel(requestedChannel || 'general').name;

    // A room that already exists is reused. An archived one takes no messages, so stop before any agent is created.
    const prefix = workspaceId === 'default' ? '' : `${workspaceId}__`;
    const existing = createChannel
      ? this.db.getChannel(targetChannelName.startsWith(prefix) ? targetChannelName : `${prefix}${targetChannelName}`.slice(0, 64))
      : null;
    if (existing?.archived) throw new RunnerHttpError(409, `#${targetChannelName} is archived. Choose another room name, or unarchive it.`);

    const cwd = String(body?.cwd || '').trim();
    const taskPrompt = String(body?.taskPrompt ?? body?.task_prompt ?? '').trim();
    if (taskPrompt.length > 16000) throw new RunnerHttpError(400, 'taskPrompt exceeds 16000 characters');

    // Pass 1: resolve unique handles for every role in the workflow before validating prompts/configs.
    const seenIds = new Set();
    const planned = tpl.roles.map((roleSpec, idx) => {
      const def = suggested?.roles?.[idx] || {};
      const ov = overrideByKey.get(roleSpec.key) || rawOverrides[idx] || {};
      let desired = cleanHandle(ov.id || def.suggestedHandle || roleSpec.defaultHandle);
      if (!desired) throw new RunnerHttpError(400, `Give ${roleSpec.label} a handle`);
      if (seenIds.has(desired)) throw new RunnerHttpError(400, `@${desired} is a duplicate. Give each agent its own handle.`);
      // If user left the default handle unchanged and it is already taken, auto-dedupe cleanly; if explicitly taken, report 409.
      const st = handleStatus(desired, this.#identityCtx());
      if (!st.free) {
        if (!ov.id || cleanHandle(ov.id) === roleSpec.defaultHandle) {
          let next = this.checkHandle(desired, roleSpec.defaultHandle).suggestion;
          let bump = 2;
          while (seenIds.has(next) || !handleStatus(next, this.#identityCtx()).free) {
            next = `${roleSpec.defaultHandle}-${bump++}`;
          }
          desired = next;
        } else {
          const { suggestion } = this.checkHandle(desired, roleSpec.defaultHandle);
          throw new RunnerHttpError(st.kind === 'reserved' || st.kind === 'alias' ? 400 : 409, `${st.detail}. Try @${suggestion}.`);
        }
      }
      seenIds.add(desired);
      return { roleSpec, def, ov, id: desired };
    });

    const handleMap = Object.fromEntries(planned.map((p) => [p.roleSpec.key, `@${p.id}`]));

    // Pass 2: validate EVERY agent config up front via normalizeAgentConfig so failure is atomic (zero partial creation).
    const preparedConfigs = planned.map(({ roleSpec, def, ov, id }) => {
      const providerId = String(ov.provider || def.provider || 'claude').trim();
      const customPrompt = typeof ov.systemPrompt === 'string' && ov.systemPrompt.trim() ? ov.systemPrompt.trim() : '';
      const renderedPrompt = customPrompt || renderWorkflowPrompt(roleSpec.promptTemplate, handleMap, {
        self: `@${id}`,
        channel: targetChannelName,
        workflowName: tpl.name,
      });
      const candidate = {
        id,
        role: id,
        display_name: String(ov.display_name || `${roleSpec.label} (${tpl.name})`).slice(0, 80),
        provider: providerId,
        model: ov.model !== undefined ? String(ov.model).trim() : (def.model || ''),
        effort: ov.effort !== undefined ? String(ov.effort).trim() : (def.effort || ''),
        approvalMode: ov.approvalMode || def.approvalMode,
        worktree: ov.worktree !== undefined ? Boolean(ov.worktree) : Boolean(roleSpec.worktree),
        cwd: String(ov.cwd ?? cwd).trim(),
        channels: [targetChannelName],
        trigger: 'mention',
        hubTools: true,
        systemPrompt: renderedPrompt,
        preset: ov.preset || undefined,
        baseUrl: ov.baseUrl || undefined,
        apiKeyEnv: ov.apiKeyEnv || undefined,
        apiKeyRef: ov.apiKeyRef || undefined,
        command: ov.command || undefined,
        confirmYolo: ov.confirmYolo === true,
      };
      // Validate strictly before mutating DB/state.
      normalizeAgentConfig(candidate, null);
      return candidate;
    });

    // Pass 3: create channel (if requested) and persist all validated agents.
    const who = cleanHandle(body?.sender || defaultHuman) || defaultHuman;
    let createdChannel = false;
    let resolvedChannel = targetChannelName;
    if (createChannel) {
      const ch = this.db.ensureChannel(
        targetChannelName,
        `${tpl.name}: ${tpl.tagline}`,
        who,
        { workspace_id: workspaceId },
      );
      resolvedChannel = ch.name;
      createdChannel = !existing;
      for (const cfg of preparedConfigs) cfg.channels = [resolvedChannel];
      this.runtime.broadcastEvent?.('channels', { channels: this.db.listChannels() });
    }

    const createdAgents = [];
    try {
      for (const cfg of preparedConfigs) {
        createdAgents.push(this.createAgent(cfg));
      }
    } catch (err) {
      for (const a of createdAgents) {
        try { this.deleteAgent(a.config.id); } catch { /* best-effort rollback */ }
      }
      throw err;
    }

    const entryHandles = tpl.entryRoles
      .map((rk) => planned.find((p) => p.roleSpec.key === rk)?.id)
      .filter(Boolean);
    const kickoffPrefix = tpl.blindKickoff && entryHandles.length >= 2
      ? `/blind ${entryHandles.map((h) => `@${h}`).join(' ')} `
      : `${entryHandles.map((h) => `@${h}`).join(' ')} `;

    let kickoffSeq = null;
    if (taskPrompt && entryHandles.length) {
      if (tpl.blindKickoff && entryHandles.length >= 2) {
        const cmp = this.dispatchCompare({
          channel: resolvedChannel,
          agents: entryHandles,
          prompt: taskPrompt,
          sender: who,
          defaultHuman,
          actor,
          blind: true,
        });
        kickoffSeq = cmp.root_seq;
      } else {
        const posted = this.runtime.postAndBroadcast({
          channel: resolvedChannel,
          sender: who,
          to: entryHandles,
          kind: 'chat',
          subject: tpl.name,
          body: `${entryHandles.map((h) => `@${h}`).join(' ')}\n\n${taskPrompt}`,
          meta: {
            actor: actor === 'human' && who === defaultHuman ? 'human' : actor === 'human' ? 'web' : 'api',
            workflow: { id: tpl.id, name: tpl.name, agents: planned.map((p) => p.id) },
          },
          wake: true,
          client: 'web',
        });
        kickoffSeq = posted?.message?.seq ?? null;
      }
    } else {
      const teamSummary = planned.map((p) => `@${p.id} (${p.roleSpec.label})`).join(' · ');
      this.runtime.postAndBroadcast({
        channel: resolvedChannel,
        sender: 'system',
        to: [],
        kind: 'system',
        subject: `Workflow ready: ${tpl.name}`,
        body: `Agents: ${teamSummary}\nMention ${entryHandles.map((h) => `@${h}`).join(' and ')} to start.`,
        meta: { workflow: { id: tpl.id, name: tpl.name, agents: planned.map((p) => p.id) } },
        wake: false,
        client: 'web',
      });
    }

    return {
      ok: true,
      template_id: tpl.id,
      template_name: tpl.name,
      channel: resolvedChannel,
      created_channel: createdChannel,
      agents: createdAgents,
      entry_handles: entryHandles,
      kickoff_seq: kickoffSeq,
      kickoff_draft: kickoffPrefix,
    };
  }

  #pickFallbackAgent(st, channel) {
    for (const rawId of Array.isArray(st?.config?.fallbackAgents) ? st.config.fallbackAgents : []) {
      const candId = cleanHandle(rawId);
      if (!candId || candId === st.config.id) continue;
      const candSt = this.agents.get(candId);
      if (!candSt || candSt.deleted || !candSt.config.enabled || candSt.config.noChannels || candSt.authPaused || candSt.budgetPaused) continue;
      if (candSt.config.channels.length && !candSt.config.channels.includes(channel)) continue;
      if (!this.#isAllowedByChannelRoster(candSt, channel, { isBroadcastAll: false })) continue;
      return candId;
    }
    return null;
  }

  handoffRun({
    fromAgent = '', toAgent = '', channel = 'general', prompt = '', maxChars = 16000, triggerReason = 'manual',
    replyTo = null, preview = false, expectedContext, compact = false, includeWork = true, _agentFailoverUsed = false, hop = 0,
  } = {}) {
    if (this.closed) throw new RunnerHttpError(409, 'RunnerManager is closed');
    const cleanTo = cleanHandle(toAgent);
    if (!cleanTo) throw new RunnerHttpError(400, 'to_agent is required');
    const cleanFrom = cleanHandle(fromAgent);
    const cleanCh = cleanChannel(channel, 'general');
    const cleanReason = String(triggerReason || 'manual').trim().slice(0, 64) || 'manual';
    const cleanPrompt = String(prompt || '').trim();
    if (cleanPrompt.length > 16000) throw new RunnerHttpError(400, 'Handoff instructions exceed 16,000 characters. Shorten them and try again.');

    const ch = this.#requireOpenChannel(cleanCh);
    const targetSt = this.agents.get(cleanTo);
    const targetChecks = [
      [!targetSt || targetSt.deleted, 404, `managed agent '@${cleanTo}' not found`],
      [targetSt && !targetSt.config.enabled, 409, `managed agent '@${cleanTo}' is disabled`],
      [targetSt?.config.noChannels, 409, `managed agent '@${cleanTo}' is not listening in any channel`],
      [targetSt?.authPaused, 409, `managed agent '@${cleanTo}' is auth-paused`],
      [targetSt?.budgetPaused, 409, `managed agent '@${cleanTo}' is budget-paused`],
      [targetSt?.config.channels.length && !targetSt.config.channels.includes(ch.name), 409, `managed agent '@${cleanTo}' is not configured for #${ch.name}`],
      [targetSt && !this.#isAllowedByChannelRoster(targetSt, ch.name, { isBroadcastAll: false }), 403, `managed agent '@${cleanTo}' is blocked from #${ch.name}`],
    ];
    for (const [bad, code, msg] of targetChecks) if (bad) throw new RunnerHttpError(code, msg);

    const prepared = prepareHandoff(this.db, ch, { fromAgent: cleanFrom, toAgent: cleanTo, replyTo, maxChars, compact, includeWork });
    const { reply_to: threadSeq, context: handoffContext } = prepared;
    const contextId = hash([ch.name, threadSeq, targetSt.config.uid, handoffContext]);
    if (preview) return { ok: true, ...prepared, to_agent: cleanTo, context_id: contextId };
    if (expectedContext !== undefined && expectedContext !== contextId) {
      throw new RunnerHttpError(409, 'Handoff context changed. Review the updated preview before sending.');
    }

    const isAutoFailover = cleanReason === 'quota_failover' || Boolean(_agentFailoverUsed);
    const headline = cleanFrom ? `Handed off from @${cleanFrom} to @${cleanTo} (${cleanReason})` : `Handed off to @${cleanTo} (${cleanReason})`;
    const posted = this.runtime.postAndBroadcast({
      channel: ch.name, sender: isAutoFailover ? 'system' : this.config.defaultHuman || 'human', to: [cleanTo],
      reply_to: threadSeq, kind: 'handoff', subject: headline.slice(0, 180), body: cleanPrompt ? `${headline}\n\n${cleanPrompt}` : headline,
      meta: {
        ...(isAutoFailover ? { auto_failover: true } : { actor: 'human', human: true }),
        agent_handoff: { from_agent: cleanFrom || null, to_agent: cleanTo, trigger_reason: cleanReason, context_chars: handoffContext.length },
        _agent_failover_used: Boolean(_agentFailoverUsed),
      },
      wake: false, skipAutoWake: true, deferDelivery: true, client: isAutoFailover ? 'agent-hub' : 'web',
    });

    const dispatchMsg = {
      ...posted.message,
      body: cleanPrompt || `Continue this thread after handoff${cleanFrom ? ` from @${cleanFrom}` : ''} (${cleanReason}).`,
      meta: {
        ...(posted.message.meta || {}), priority: 'front', _handoff_context: handoffContext,
        _handoff_from: cleanFrom || '', _handoff_reason: cleanReason, _agent_failover_used: Boolean(_agentFailoverUsed),
      },
    };
    const enq = this.#enqueue(targetSt, dispatchMsg, isAutoFailover ? Number(hop || 0) : 0);
    this.#broadcast('mention_delivery', {
      seq: posted.message.seq, channel: ch.name,
      delivery: {
        delivered: enq.queued ? [{ agent: cleanTo, via: this.paused ? 'managed_paused' : 'managed' }] : [],
        undelivered: enq.queued ? [] : [{ agent: cleanTo, reason: enq.reason }],
        warnings: enq.queued && this.paused ? ['Managed runners are paused. Resume to start this handoff.'] : [],
      },
    }, true);
    const summary = {
      from_agent: cleanFrom || null, to_agent: cleanTo, channel: ch.name, trigger_reason: cleanReason,
      handoff_seq: posted.message.seq, run_id: enq?.run_id || null, context_chars: handoffContext.length,
    };
    this.#broadcast('runner_handoff', summary);
    return { ok: Boolean(enq?.queued), queued: Boolean(enq?.queued), ...summary, ...(enq?.reason ? { reason: enq.reason } : {}) };
  }

  async close() {
    this.closed = true;
    clearInterval(this.heartbeat);
    clearInterval(this.autoUpdateTimer);
    for (const p of this.pendingApprovals.values()) clearTimeout(p.timer);
    this.pendingApprovals.clear();
    this.hopPauses.clear();
    await Promise.all([...this.agents.values()].map((st) => {
      st.queue = [];
      try { return this.#stopAllSessions(st).catch(() => {}); } catch { return Promise.resolve(); }
    }));
    await this.jobs.close();
    // A checkpoint cut off here could not be rewound to, and git would still be using the agent's folder.
    if (this.pendingGit.size) {
      await Promise.race([Promise.allSettled([...this.pendingGit]), new Promise((r) => setTimeout(r, 5000).unref?.())]);
    }
    this.closeDone = true; // the database closes next
  }
}

function pickLeastBusy(pool) {
  return pool.slice().sort((a, b) => (a.current ? 1 : 0) - (b.current ? 1 : 0) || a.queue.length - b.queue.length)[0];
}

function fmt(m, max) {
  const body = String(m.body || '').replace(/\s+$/g, '');
  const clipped = body.length > max ? `${body.slice(0, max)}…` : body;
  return `[#${m.channel}] @${m.sender} (#${m.seq})${m.kind && m.kind !== 'chat' ? ` [${m.kind}]` : ''}: ${clipped}`;
}
