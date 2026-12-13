// Accounts & terms: what each provider allows a local app like Agent Hub to do, and the checks that
// enforce it (pages read 2026-12-01). Never reads, copies, proxies, or reuses vendor OAuth tokens.

import { blockedEndpoint, blockedKeyKind } from './presets.mjs';

export const TERMS_CHECKED = '2026-12-01';

const HEADLESS_WARN = 'Headless per-turn mode cannot prompt for interactive approvals.';
const CLAUDE_LEGAL = 'https://code.claude.com/docs/en/legal-and-compliance';
const term = (label, signIn, allowed, forbidden, warnings, sources = []) => ({ label, signIn, allowed, forbidden, warnings, sources });

export const PROVIDER_TERMS = {
  claude: term(
    'Claude Code CLI',
    'The unmodified claude binary signs in itself: `claude auth login` (Claude plan) or your own Console API key.',
    ['Signing in to the unmodified Claude Code binary with your own Claude plan, including when another program starts it.', 'Your own Anthropic API key (env var or keychain).'],
    ['An app offering its own Claude.ai login, or reading, storing or passing on Claude.ai OAuth or session tokens.', 'Routing Free/Pro/Max/Ultra plan credentials through another product or gateway.'],
    ['Plan limits assume ordinary, individual use: many Claude agents working at once draw on the same 5-hour and weekly limits.'],
    [CLAUDE_LEGAL, 'https://www.anthropic.com/legal/consumer-terms', 'https://www.anthropic.com/legal/commercial-terms'],
  ),
  codex: term(
    'Codex CLI',
    'The codex binary signs in itself: `codex login` (ChatGPT plan) or your own OpenAI API key.',
    ["`codex exec` with the CLI's own saved login.", 'Your own OpenAI API key (recommended by OpenAI for automation).'],
    ["Reading or reusing Codex's auth.json tokens in another client.", 'Sharing a login, or rotating or pooling accounts to get around limits.'],
    ['On a ChatGPT login, Agent Hub runs Codex turns one at a time: OpenAI says not to use one auth.json across concurrent jobs.'],
    ['https://learn.chatgpt.com/docs/auth', 'https://learn.chatgpt.com/docs/auth/ci-cd-auth', 'https://openai.com/policies/terms-of-use'],
  ),
  antigravity: term(
    'Antigravity CLI (agy)',
    'The unmodified agy binary signs in itself via Google Antigravity Supported Interfaces (ACP, headless CLI, or MCP) with your own Google account, Google Cloud project (Pay As You Go), or Gemini Enterprise license.',
    [
      'Running the unmodified Antigravity harness (`agy acp` or `agy -p`) through its Supported Interfaces (ACP, headless CLI, MCP) with your own individual account, Google Cloud project (Pay As You Go), or Gemini Enterprise license (Dec 1, 2026 Antigravity Terms).',
      'Gemini models through your own AI Studio API key (the "Gemini API" model preset, Mar 23, 2026 Gemini API terms).',
    ],
    [
      'Extracting, copying, or reusing Antigravity or Google OAuth/session tokens outside the unmodified agy binary.',
      'Proxying raw Antigravity model endpoints, modifying or patching the agy runtime, or sharing/pooling accounts to bypass quota limits.',
    ],
    ['Use only the official, unmodified agy binary via its Supported Interfaces (ACP / headless CLI / MCP); never extract tokens, proxy raw endpoints, modify the runtime, or pool accounts.'],
    ['https://antigravity.google/terms', 'https://antigravity.google/docs/faq/'],
  ),
  'openai-compat': term(
    'API model (BYO key)',
    'Your own API key for that provider, from an env var or the OS keychain (local servers need no key).',
    ["Your own API key with the provider's documented standard pay-as-you-go OpenAI-compatible endpoint, or a local model server (Ollama / LM Studio / llama.cpp / vLLM)."],
    ['Using a subscription or "coding plan" credential outside the clients its provider names.', 'A Claude subscription token used as an API key.'],
    ['No local file or shell tools (in-process Agent Hub MCP tools only when enabled). Use a CLI harness for file/shell work.'],
  ),
  omp: term(
    'Oh My Pi (omp) — ACP',
    'Bring-your-own API key (env var or OS keychain) or a local OpenAI-compatible endpoint. Agent Hub isolates PI_CODING_AGENT_DIR so subscription OAuth logins are never reused.',
    ['Your own provider API key (env var or keychain) or a local model server (Ollama / LM Studio).'],
    ['Using Claude/Codex/coding-plan subscription OAuth tokens inside omp from Agent Hub.'],
    ['Runs omp acp in an isolated agent directory with API keys only.'],
    ['https://omp.sh/docs/providers', CLAUDE_LEGAL],
  ),
  acp: term(
    'ACP Agent (stdio)',
    'Uses the configured ACP binary and any BYO API key you supply.',
    ['Any ACP v1 stdio agent using API keys or vendor-approved sign-in (Grok CLI, Mistral Vibe, Gemini CLI, OpenCode, Kiro, Goose, Copilot, Augment, Cline, Droid).'],
    ['Passing subscription OAuth or coding-plan tokens as API keys.'],
    ['Custom ACP command runs locally under its configured approval mode.'],
    ['https://agentclientprotocol.com/'],
  ),
  qwen: term(
    'Qwen Code CLI',
    'The unmodified `qwen` binary signs in itself or uses your own standard DashScope API key.',
    ['Official Qwen Code CLI (`qwen -p`) under your own login or standard Model Studio API key.'],
    ['Passing a Coding Plan (`sk-sp-*`) key directly to non-supported API gateways.'],
    ['Headless per-turn mode uses `--approval-mode plan` or `auto-edit` (no interactive approval prompts).'],
    ['https://www.alibabacloud.com/help/en/model-studio/related-agreements'],
  ),
  kimi: term(
    'Kimi Code CLI',
    'The unmodified `kimi` binary signs in itself or uses your own Moonshot API key.',
    ['Official Kimi Code CLI (`kimi -p`) under your own account or API key.'],
    ['Routing Kimi Code membership credentials through third-party proxies.'],
    [HEADLESS_WARN],
    ['https://platform.kimi.ai/docs/agreement/modeluse'],
  ),
  codebuddy: term(
    'CodeBuddy CLI',
    'The unmodified `codebuddy` binary signs in itself using your Tencent CodeBuddy account.',
    ['Official CodeBuddy CLI (`codebuddy -p`) under your own login.'],
    ['Extracting or reusing CLI login tokens outside CodeBuddy.'],
    [HEADLESS_WARN],
  ),
  qoder: term(
    'Qoder CLI',
    'The unmodified `qodercli` binary signs in itself using your Qoder account.',
    ['Official Qoder CLI (`qodercli -p`) under your own login.'],
    ['Extracting or reusing CLI login tokens outside Qoder.'],
    [HEADLESS_WARN],
  ),
};

/** Account types an owner can declare for agy (Agent Hub cannot see which login agy holds). */
export const AGY_ACCOUNTS = ['consumer', 'cloud-project', 'enterprise'];

/** Claude subscription OAuth tokens (from `claude setup-token` or the CLI's own store) start like this. */
export function looksLikeClaudeOAuth(value) {
  return /^sk-ant-oat\d*-/i.test(String(value || '').trim());
}

const GENERIC_KEY_PROVIDERS = new Set(['acp', 'qwen', 'kimi', 'codebuddy', 'qoder']);

/** Check one agent config against provider terms. Returns { block: string | null, warnings: string[] }. */
export function checkTerms(config, { resolveKey = () => '' } = {}) {
  const warnings = [];
  const p = config.provider;
  let key = '';
  try {
    key = resolveKey() || '';
  } catch {
    key = '';
  }
  const block = (msg) => ({ block: msg, warnings });
  const ep = config.baseUrl ? blockedEndpoint(config.baseUrl) : null;
  const kind = blockedKeyKind(key);
  const isClaudeOAuth = looksLikeClaudeOAuth(key);

  if (p === 'antigravity') {
    if (config.baseUrl) {
      return block(
        'Routing Antigravity through a custom baseUrl or raw model proxy is prohibited under Antigravity terms (https://antigravity.google/terms). ' +
          'Run the unmodified agy binary directly via its Supported Interfaces (ACP / headless CLI / MCP), or use the "Gemini API" preset with your own AI Studio API key.',
      );
    }
    if (kind) return block(`That key is ${kind}.`);
    if (isClaudeOAuth) return block('That key is a Claude subscription (OAuth) token and may not be passed to an Antigravity agent.');
  } else if (p === 'omp') {
    if (!config.apiKeyEnv && !config.apiKeyRef && !config.baseUrl) {
      return block('Oh My Pi (omp) in Agent Hub uses BYO API keys (or a local model baseUrl) only, never subscription OAuth logins. Set apiKeyEnv, apiKeyRef, or a local baseUrl.');
    }
    if (ep) return block(`${ep.why} (${ep.source}) Use a standard API endpoint with a pay-as-you-go key.`);
    if (kind) return block(`That key is ${kind}. Use a standard pay-as-you-go API key.`);
    if (isClaudeOAuth) return block(`That key is a Claude subscription (OAuth) token. Anthropic allows it only inside Claude Code itself, never inside omp (${CLAUDE_LEGAL}). Use a Console API key.`);
  } else if (GENERIC_KEY_PROVIDERS.has(p)) {
    if (ep) return block(`${ep.why} (${ep.source})`);
    if (kind) return block(`That key is ${kind}.`);
    if (isClaudeOAuth) return block(`That key is a Claude subscription (OAuth) token and may not be passed as an API key to a ${p} agent.`);
  } else if (p === 'openai-compat') {
    if (ep) return block(`${ep.why} (${ep.source}) Use the provider's normal API endpoint with a pay-as-you-go key.`);
    if (kind) return block(`That key is ${kind}. Use a normal Model Studio API key (https://www.alibabacloud.com/help/en/model-studio/coding-plan).`);
    if (isClaudeOAuth) return block(`That key is a Claude subscription (OAuth) token. Anthropic allows it only inside Claude Code itself, never as an API key in another client (${CLAUDE_LEGAL}). Use a Console API key.`);
  } else if (p === 'claude' && config.baseUrl && isClaudeOAuth) {
    return block(`A Claude subscription token cannot be sent to a custom base URL or gateway: Anthropic does not allow routing plan credentials through other products (${CLAUDE_LEGAL}). Remove the base URL, or use a Console API key.`);
  }

  warnings.push(...(PROVIDER_TERMS[p]?.warnings || []));
  return { block: null, warnings };
}

/** Files Agent Hub must never read: vendor login stores. A test greps the source for these. */
export const FORBIDDEN_CREDENTIAL_FILES = ['.credentials.json', 'auth.json', 'oauth_creds.json', 'google_accounts.json'];
