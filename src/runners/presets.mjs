// Model presets (OpenAI-compat, ACP v1 stdio, native per-turn CLIs), blocked coding-plan endpoints,
// and local model pricing / context-window lookup. Model IDs verified 2026-12-01.

export const PRESETS_CHECKED = '2026-12-01';

const QWEN_MODELS = ['qwen4-max', 'qwen3-coder-plus', 'qwen3-coder-flash', 'qwen3.7-max', 'qwen3.6-plus'];
const KIMI_MODELS = ['kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3'];
const GLM_MODELS = ['glm-5.3', 'glm-5.3-flash', 'glm-5.3-flashx', 'glm-5'];
const MINIMAX_MODELS = ['MiniMax-M3.1-Flash', 'MiniMax-M3'];
const SF_MODELS = [
  'deepseek-ai/DeepSeek-V4-Pro',
  'deepseek-ai/DeepSeek-V4.1-Flash',
  'Qwen/Qwen3-Coder-480B-A35B-Instruct',
  'zai-org/GLM-5.3',
];
const T = {
  qwen: 'https://www.alibabacloud.com/help/en/model-studio/related-agreements',
  kimi: 'https://platform.kimi.ai/docs/agreement/modeluse',
  glmSub: 'https://docs.z.ai/legal-agreement/subscription-terms',
  glmUse: 'https://docs.z.ai/legal-agreement/terms-of-use',
  minimax: 'https://www.minimax.io/protocol/terms-of-service',
};

function mkPreset([id, label, group, baseUrl, envKey, models, note, docs, terms = '', opts = {}]) {
  const isLocal = group === 'local';
  const list = [...models];
  return {
    id, label, group,
    region: opts.region || (isLocal ? 'local' : 'global'),
    baseUrl,
    altBaseUrls: (opts.alts || []).map(([altLabel, altUrl]) => ({ label: altLabel, baseUrl: altUrl })),
    envKey,
    keyEnv: envKey,
    models: list,
    defaultModel: opts.defaultModel ?? (list[0] || ''),
    isLocal,
    listModels: opts.listModels ?? true,
    note, docs, terms,
  };
}

export const MODEL_PRESETS = [
  // Global Frontier
  ['openai', 'OpenAI API', 'frontier', 'https://api.openai.com/v1', 'OPENAI_API_KEY',
    ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-5.4', 'gpt-5.4-mini'],
    'Direct OpenAI API with your own API key. Use Detect models to refresh your account list.',
    'https://platform.openai.com/docs/api-reference', 'https://openai.com/policies/services-agreement/'],
  ['gemini', 'Gemini API (AI Studio)', 'frontier', 'https://generativelanguage.googleapis.com/v1beta/openai', 'GEMINI_API_KEY',
    ['gemini-3.8-flash', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-3.1-pro-preview'],
    'Direct Gemini API with your own AI Studio key (Mar 23, 2026 Gemini API terms). Unmodified agy CLI is also permitted via Antigravity Supported Interfaces (Dec 1, 2026).',
    'https://ai.google.dev/gemini-api/docs/openai', 'https://ai.google.dev/gemini-api/terms'],
  ['xai', 'xAI Grok', 'frontier', 'https://api.x.ai/v1', 'XAI_API_KEY',
    ['grok-4.7', 'grok-4.6', 'grok-4.3', 'grok-4.20'],
    'xAI Grok API with native tool calling and GET /models discovery.',
    'https://docs.x.ai/docs/api-reference', 'https://x.ai/legal/terms-of-service',
    { alts: [['US region', 'https://us.api.x.ai/v1']] }],
  ['meta-llama', 'Meta Llama API', 'frontier', 'https://api.llama.com/compat/v1', 'LLAMA_API_KEY',
    ['Llama-4-Maverick-17B-128E-Instruct-FP8', 'Llama-4-Scout-17B-16E-Instruct-FP8'],
    'Official Meta Llama OpenAI-compatible API (Maverick 1M ctx, Scout 10M ctx).',
    'https://llama.developer.meta.com/docs/', 'https://www.llama.com/llama4/license/'],
  ['mistral', 'Mistral AI', 'frontier', 'https://api.mistral.ai/v1', 'MISTRAL_API_KEY',
    ['mistral-large-latest', 'mistral-medium-latest', 'mistral-small-latest', 'codestral-latest'],
    'Mistral Large, Medium, Small & Codestral models via OpenAI-compatible API.',
    'https://docs.mistral.ai/api/', 'https://mistral.ai/terms/'],
  ['cohere', 'Cohere', 'frontier', 'https://api.cohere.ai/compatibility/v1', 'COHERE_API_KEY',
    ['command-a-plus-05-2026'],
    'Cohere native OpenAI compatibility endpoint with function calling.',
    'https://docs.cohere.com/docs/compatibility-api', 'https://cohere.com/terms-of-use'],
  // Chinese Frontier (standard pay-as-you-go API endpoints only)
  ['deepseek', 'DeepSeek', 'china', 'https://api.deepseek.com/v1', 'DEEPSEEK_API_KEY',
    ['deepseek-v4-pro', 'deepseek-flash', 'deepseek-chat', 'deepseek-reasoner'],
    'Standard DeepSeek pay-as-you-go API (V4 Pro 1M ctx & V4.1 Flash).',
    'https://api-docs.deepseek.com/', 'https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html'],
  ['qwen', 'Alibaba Qwen (Global)', 'china', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', 'DASHSCOPE_API_KEY',
    QWEN_MODELS,
    'International (Singapore) Model Studio endpoint. Region keys are not interchangeable; use standard pay-as-you-go keys (not sk-sp- Coding Plan keys).',
    'https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope', T.qwen,
    { defaultModel: 'qwen3-coder-plus', listModels: false, alts: [['China (Beijing)', 'https://dashscope.aliyuncs.com/compatible-mode/v1'], ['Singapore workspace', 'https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1']] }],
  ['qwen-cn', 'Alibaba Qwen (China)', 'china', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'DASHSCOPE_API_KEY',
    QWEN_MODELS,
    'Mainland China (Beijing) Model Studio endpoint. Keys work only in the region created; use standard pay-as-you-go keys (not sk-sp- Coding Plan keys).',
    'https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope', T.qwen,
    { region: 'china', defaultModel: 'qwen3-coder-plus', listModels: false, alts: [['Global (Singapore)', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'], ['Beijing workspace', 'https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1']] }],
  ['kimi', 'Moonshot Kimi (Global)', 'china', 'https://api.moonshot.ai/v1', 'MOONSHOT_API_KEY',
    KIMI_MODELS,
    'Global Moonshot pay-as-you-go API. Domestic and international keys are not interchangeable.',
    'https://platform.kimi.ai/docs/overview', T.kimi,
    { alts: [['China', 'https://api.moonshot.cn/v1']] }],
  ['kimi-cn', 'Moonshot Kimi (China)', 'china', 'https://api.moonshot.cn/v1', 'MOONSHOT_API_KEY',
    KIMI_MODELS,
    'Mainland China Moonshot pay-as-you-go API. Domestic and international keys are not interchangeable.',
    'https://platform.moonshot.cn/docs/overview', T.kimi,
    { region: 'china', alts: [['Global', 'https://api.moonshot.ai/v1']] }],
  ['glm', 'Zhipu GLM / Z.ai (Global)', 'china', 'https://api.z.ai/api/paas/v4', 'ZAI_API_KEY',
    GLM_MODELS,
    'Global Z.ai standard pay-as-you-go API (standard keys, not Coding Plan).',
    'https://docs.z.ai/guides/overview/quick-start', T.glmUse,
    { listModels: false, alts: [['China (BigModel)', 'https://open.bigmodel.cn/api/paas/v4']] }],
  ['glm-cn', 'Zhipu GLM / BigModel (China)', 'china', 'https://open.bigmodel.cn/api/paas/v4', 'ZHIPU_API_KEY',
    GLM_MODELS,
    'Mainland China BigModel standard pay-as-you-go API.',
    'https://open.bigmodel.cn/dev/api', T.glmUse,
    { region: 'china', listModels: false, alts: [['Global (Z.ai)', 'https://api.z.ai/api/paas/v4']] }],
  ['minimax', 'MiniMax (Global)', 'china', 'https://api.minimax.io/v1', 'MINIMAX_API_KEY',
    MINIMAX_MODELS,
    'Global MiniMax OpenAI-compatible API (M3/M3.1 family).',
    'https://platform.minimax.io/docs', T.minimax,
    { listModels: false, alts: [['China', 'https://api.minimaxi.com/v1']] }],
  ['minimax-cn', 'MiniMax (China)', 'china', 'https://api.minimaxi.com/v1', 'MINIMAX_API_KEY',
    MINIMAX_MODELS,
    'Mainland China MiniMax OpenAI-compatible API (M3/M3.1 family).',
    'https://platform.minimaxi.com/document/Introduction', T.minimax,
    { region: 'china', listModels: false, alts: [['Global', 'https://api.minimax.io/v1']] }],
  ['doubao', 'ByteDance Doubao (Ark CN)', 'china', 'https://ark.cn-beijing.volces.com/api/v3', 'ARK_API_KEY',
    ['doubao-seed-2.0-code', 'doubao-seed-code'],
    'Mainland China Volcano Engine Ark standard API (/api/v3).',
    'https://www.volcengine.com/docs/82379', 'https://www.volcengine.com/docs/6256/64902',
    { region: 'china', listModels: false, alts: [['BytePlus Global (SG)', 'https://ark.ap-southeast.bytepluses.com/api/v3']] }],
  ['doubao-intl', 'BytePlus ModelArk (Global)', 'china', 'https://ark.ap-southeast.bytepluses.com/api/v3', 'ARK_API_KEY',
    ['seed-2-0-code-preview-260328', 'dola-seed-2-1-turbo-260628', 'seed-2-0-pro-260328', 'seed-2-0-lite-260428'],
    'Global BytePlus ModelArk (Singapore / EU) standard API using BytePlus Seed model IDs.',
    'https://docs.byteplus.com/en/docs/ModelArk/Overview', 'https://www.byteplus.com/en/legal/terms-of-service',
    { listModels: false, alts: [['BytePlus EU (West)', 'https://ark.eu-west.bytepluses.com/api/v3'], ['Volcano Ark (China)', 'https://ark.cn-beijing.volces.com/api/v3']] }],
  ['stepfun', 'StepFun', 'china', 'https://api.stepfun.ai/v1', 'STEPFUN_API_KEY',
    ['step-5', 'step-3.7-flash', 'step-3.5-flash'],
    'StepFun standard API (global .ai or domestic .com endpoint).',
    'https://platform.stepfun.ai/docs/en/overview/quickstart', 'https://www.stepfun.com/terms',
    { alts: [['China', 'https://api.stepfun.com/v1']] }],
  ['siliconflow', 'SiliconFlow (Global)', 'china', 'https://api.siliconflow.com/v1', 'SILICONFLOW_API_KEY',
    SF_MODELS,
    'Global SiliconFlow multi-model inference router (uses vendor/model IDs).',
    'https://docs.siliconflow.com/', 'https://cloud.siliconflow.com/terms',
    { alts: [['China', 'https://api.siliconflow.cn/v1']] }],
  ['siliconflow-cn', 'SiliconFlow (China)', 'china', 'https://api.siliconflow.cn/v1', 'SILICONFLOW_API_KEY',
    SF_MODELS,
    'Mainland China SiliconFlow multi-model inference router (uses vendor/model IDs).',
    'https://docs.siliconflow.cn/', 'https://siliconflow.cn/terms',
    { region: 'china', alts: [['Global', 'https://api.siliconflow.com/v1']] }],
  // Routers & Fast Inference
  ['openrouter', 'OpenRouter', 'router', 'https://openrouter.ai/api/v1', 'OPENROUTER_API_KEY',
    ['openrouter/auto-code', 'openrouter/auto', 'x-ai/grok-4.7', 'deepseek/deepseek-v4.1-flash', 'qwen/qwen4-max', 'anthropic/claude-sonnet-5.5', 'openai/gpt-6-astra'],
    'Unified multi-model router; openrouter/auto-code routes coding tasks automatically.',
    'https://openrouter.ai/docs/quickstart', 'https://openrouter.ai/terms'],
  ['groq', 'Groq', 'router', 'https://api.groq.com/openai/v1', 'GROQ_API_KEY',
    ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile'],
    'Ultra-low-latency LPU inference with OpenAI function calling.',
    'https://console.groq.com/docs/openai', 'https://groq.com/terms-of-use/'],
  ['together', 'Together AI', 'router', 'https://api.together.xyz/v1', 'TOGETHER_API_KEY',
    ['deepseek-ai/DeepSeek-V4.1-Flash', 'zai-org/GLM-5.3', 'zai-org/GLM-5.3-Flash', 'meta-llama/Llama-4-Maverick-17B-128E-Instruct-FP8'],
    'Hosted open-weight frontier models with live GET /models discovery.',
    'https://docs.together.ai/docs/openai-api-compatibility', 'https://www.together.ai/terms-of-service'],
  ['fireworks', 'Fireworks AI', 'router', 'https://api.fireworks.ai/inference/v1', 'FIREWORKS_API_KEY',
    ['accounts/fireworks/models/deepseek-v4p1-flash', 'accounts/fireworks/models/llama4-maverick-instruct-basic'],
    'Fast serverless inference; click Detect models to load current account model IDs.',
    'https://docs.fireworks.ai/tools-sdks/openai-compatibility', 'https://fireworks.ai/terms-of-service'],
  // Local / Offline (no key required)
  ['ollama', 'Ollama (local)', 'local', 'http://127.0.0.1:11434/v1', '', [],
    'Local Ollama server (no API key required). Tool-capable models get autonomous Hub MCP tools.',
    'https://docs.ollama.com/api/openai-compatibility', '',
    { alts: [['localhost', 'http://localhost:11434/v1']] }],
  ['lmstudio', 'LM Studio (local)', 'local', 'http://127.0.0.1:1234/v1', '', [],
    'Local LM Studio server (no API key required).',
    'https://lmstudio.ai/docs/developer/openai-compat', '',
    { alts: [['localhost', 'http://localhost:1234/v1']] }],
  ['llamacpp', 'llama.cpp / vLLM', 'local', 'http://127.0.0.1:8080/v1', '', [],
    'Local llama-server or vLLM OpenAI-compatible server (no API key required).',
    'https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md', '',
    { alts: [['vLLM default (8000)', 'http://127.0.0.1:8000/v1']] }],
  ['custom', 'Custom OpenAI-Compatible', 'local', '', '', [],
    'Any OpenAI-compatible endpoint (hosted gateway, corporate proxy, or local runtime).', '', ''],
].map(mkPreset);

/** Curated ACP v1 stdio CLI presets (one-click command & args prefill for the generic `acp` provider). */
export const ACP_PRESETS = [
  ['grok', 'Grok CLI', 'xAI', 'grok', ['agent', 'stdio'], 'XAI_API_KEY', 'npm i -g @xai-official/grok', 'xAI Grok Build ACP v1 stdio agent.', { modelsArgs: ['models'] }],
  ['vibe', 'Mistral Vibe', 'Mistral AI', 'vibe-acp', [], 'MISTRAL_API_KEY', 'uv tool install mistral-vibe', 'Mistral Vibe dedicated ACP v1 stdio server.'],
  ['gemini-cli', 'Gemini CLI', 'Google', 'gemini', ['--acp'], 'GEMINI_API_KEY', 'npm i -g @google/gemini-cli', 'Google Gemini CLI speaking ACP v1 over stdio.'],
  ['opencode', 'OpenCode', 'OpenCode', 'opencode', ['acp'], '', 'npm i -g opencode-ai', 'OpenCode multi-model coding agent over ACP v1 stdio.', { modelsArgs: ['models'] }],
  ['kiro', 'AWS Kiro', 'AWS', 'kiro-cli', ['acp'], '', 'curl -fsSL https://cli.kiro.dev/install | bash', 'AWS Kiro CLI (successor to Amazon Q CLI) over ACP v1 stdio.'],
  ['goose', 'Block Goose', 'Block', 'goose', ['acp'], '', 'curl -fsSL https://github.com/block/goose/releases/download/stable/download_cli.sh | bash', 'Block Goose extensible coding agent over ACP v1 stdio.'],
  ['copilot', 'GitHub Copilot CLI', 'GitHub', 'copilot', ['--acp', '--stdio'], '', 'npm i -g @github/copilot', 'GitHub Copilot CLI speaking ACP v1 over stdio.'],
  ['auggie', 'Augment', 'Augment Code', 'auggie', ['--acp'], '', 'npm i -g @augmentcode/auggie', 'Augment Code CLI (`auggie --acp`) over ACP v1 stdio.'],
  ['cline', 'Cline', 'Cline', 'cline', ['--acp'], '', 'npm i -g cline', 'Cline CLI speaking ACP v1 over stdio.'],
  ['droid', 'Factory Droid', 'Factory', 'droid', ['exec', '--output-format', 'acp'], '', 'curl -fsSL https://app.factory.ai/cli | sh', 'Factory Droid CLI speaking ACP v1 over stdio.'],
].map(([id, label, vendor, command, args, envKey, install, note, extra = {}]) => {
  const fullCommand = [command, ...args];
  return { id, label, vendor, provider: 'acp', command, args, fullCommand, commandLine: fullCommand.join(' '), envKey, ...extra, install, note };
});

/** Curated native headless per-turn CLI presets (Chinese coding CLI ecosystem). */
export const CLI_PRESETS = [
  ['qwen', 'Qwen Code', 'Alibaba', 'qwen', ['-p', '<prompt>', '-o', 'stream-json'], 'stream-json', 'DASHSCOPE_API_KEY', 'npm i -g @qwen-code/qwen-code', 'Alibaba Qwen Code CLI (`qwen -p <text> -o stream-json`).'],
  ['kimi', 'Kimi Code', 'Moonshot AI', 'kimi', ['-p', '<prompt>', '--output-format', 'stream-json'], 'stream-json', 'MOONSHOT_API_KEY', 'npm i -g @moonshot-ai/kimi-code', 'Moonshot Kimi Code CLI (`kimi -p <text> --output-format stream-json`).'],
  ['codebuddy', 'CodeBuddy', 'Tencent', 'codebuddy', ['-p', '<prompt>', '--output-format', 'stream-json'], 'stream-json', '', 'npm i -g @tencent-ai/codebuddy-code', 'Tencent CodeBuddy CLI (`codebuddy -p <text> --output-format stream-json`).'],
  ['qoder', 'Qoder CLI', 'Alibaba', 'qodercli', ['-p', '<prompt>', '--output-format', 'json'], 'json', '', 'npm i -g @qoder-ai/qodercli', 'Alibaba Qoder CLI (`qodercli -p <text> --output-format json`).'],
].map(([id, label, vendor, command, args, outputFormat, envKey, install, note]) => ({
  id, label, vendor, provider: id, region: 'china', command, args, fullCommand: [command], commandLine: command, outputFormat, envKey, install, note,
}));

const LEGACY_PRESET_ALIASES = Object.freeze({ moonshot: 'kimi', zhipu: 'glm' });

/** Subscription "coding plan" endpoints whose terms forbid direct use from your own apps. */
export const BLOCKED_ENDPOINTS = [
  [/^https?:\/\/coding(-intl)?\.dashscope\.aliyuncs\.com\//i,
    'Qwen Coding Plan endpoints are only for the interactive coding tools Alibaba Cloud lists; direct API use from scripts or apps is prohibited.',
    'https://www.alibabacloud.com/help/en/model-studio/coding-plan'],
  [/^https?:\/\/api\.kimi\.(ai|com)\/coding\b/i,
    'Kimi Code membership endpoints are for personal, interactive use in Kimi Code; scripted use and proxies are not allowed.',
    'https://www.kimi.com/code/docs/en/kimi-code/community-guidelines.html'],
  [/^https?:\/\/(api\.z\.ai|open\.bigmodel\.cn)\/api\/coding\//i,
    'The GLM Coding Plan may only be used in officially supported tools, not called directly from your own applications.',
    T.glmSub],
  [/^https?:\/\/ark\.[^/]+\.volces\.com\/api\/coding\b/i,
    'Volcano Engine Ark Coding Plan endpoints are restricted to officially supported interactive coding tools; use the standard /api/v3 endpoint with a pay-as-you-go key.',
    'https://www.volcengine.com/docs/82379'],
].map(([re, why, source]) => ({ re, why, source }));

export function blockedEndpoint(baseUrl) {
  const u = String(baseUrl || '');
  return BLOCKED_ENDPOINTS.find((b) => b.re.test(u.endsWith('/') ? u : `${u}/`)) || null;
}

export function blockedKeyKind(key) {
  return /^sk-sp-/i.test(String(key || '').trim()) ? 'a Qwen Coding Plan key (sk-sp-…), which may not be used from your own apps' : null;
}

export function presetById(id) {
  const clean = LEGACY_PRESET_ALIASES[id] || id;
  return MODEL_PRESETS.find((p) => p.id === clean) || null;
}

export const acpPresetById = (id) => ACP_PRESETS.find((p) => p.id === id) || null;
export const cliPresetById = (id) => CLI_PRESETS.find((p) => p.id === id) || null;

// Local Model Pricing & Context Window Table (USD per 1M tokens: [match, input, output, cachedInput, contextWindow]).
export const MODEL_PRICING = Object.freeze(
  [
    [/^(?:anthropic\/)?(?:claude-)?(?:opus|fable)/i, 15.0, 75.0, 1.5, 200_000],
    [/^(?:anthropic\/)?(?:claude-)?sonnet/i, 3.0, 15.0, 0.3, 200_000],
    [/^(?:anthropic\/)?(?:claude-)?haiku/i, 0.8, 4.0, 0.08, 200_000],
    [/^(?:openai\/)?gpt-6/i, 2.5, 15.0, 0.25, 400_000],
    [/^(?:openai\/)?gpt-5(?:\.\d+)?-(?:mini|nano)/i, 0.4, 1.6, 0.1, 400_000],
    [/^(?:openai\/)?(?:gpt-5|codex)/i, 1.25, 10.0, 0.125, 400_000],
    [/^(?:openai\/)?gpt-4\.1-(?:mini|nano)/i, 0.4, 1.6, 0.1, 1_047_576],
    [/^(?:openai\/)?gpt-4\.1/i, 2.0, 8.0, 0.5, 1_047_576],
    [/^(?:openai\/)?gpt-4o-mini/i, 0.15, 0.6, 0.075, 128_000],
    [/^(?:openai\/)?gpt-4o/i, 2.5, 10.0, 1.25, 128_000],
    [/^(?:openai\/)?o[13]-pro/i, 20.0, 80.0, 5.0, 200_000],
    [/^(?:openai\/)?o[134]-mini/i, 1.1, 4.4, 0.275, 200_000],
    [/^(?:openai\/)?o[134]\b/i, 2.0, 8.0, 0.5, 200_000],
    [/^(?:openai\/)?gpt-oss-120b/i, 0.15, 0.6, 0.04, 131_072],
    [/^(?:openai\/)?gpt-oss-20b/i, 0.075, 0.3, 0.02, 131_072],
    [/^(?:google\/)?gemini-4/i, 1.25, 10.0, 0.31, 1_048_576],
    [/^(?:google\/)?gemini-(?:3(?:\.\d+)?|2\.5)-pro/i, 1.25, 10.0, 0.31, 1_048_576],
    [/^(?:google\/)?gemini-(?:3(?:\.\d+)?|2\.[05])-flash/i, 0.15, 0.6, 0.0375, 1_048_576],
    [/^(?:google\/)?gemini/i, 0.5, 2.0, 0.125, 1_048_576],
    [/^(?:x-?ai\/)?grok-4/i, 3.0, 15.0, 0.75, 256_000],
    [/^(?:x-?ai\/)?grok-3-mini/i, 0.3, 0.5, 0.075, 131_072],
    [/^(?:x-?ai\/)?grok/i, 3.0, 15.0, 0.75, 131_072],
    [/(?:^|\/)deepseek-v4-pro/i, 0.55, 2.19, 0.14, 1_000_000],
    [/(?:^|\/)deepseek-(?:reasoner|r1)/i, 0.55, 2.19, 0.14, 128_000],
    [/(?:^|\/)deepseek-(?:v4(?:\.1|p1)?-)?flash/i, 0.14, 0.55, 0.035, 1_000_000],
    [/(?:^|\/)deepseek/i, 0.27, 1.1, 0.07, 128_000],
    [/(?:^|\/)qwen(?:4|3\.7)?-max/i, 1.6, 6.4, 0.4, 262_144],
    [/(?:^|\/)qwen3-coder-flash|qwen-(?:turbo|flash)/i, 0.05, 0.2, 0.01, 1_000_000],
    [/(?:^|\/)qwen3(?:-coder|\.6)?/i, 0.4, 1.2, 0.1, 1_000_000],
    [/(?:^|\/)qwen/i, 0.4, 1.2, 0.1, 262_144],
    [/(?:^|\/)(?:kimi|moonshot)/i, 0.6, 2.5, 0.15, 262_144],
    [/(?:^|\/)glm-[45](?:\.\d+)?-flash/i, 0.1, 0.4, 0.025, 200_000],
    [/(?:^|\/)glm/i, 0.6, 2.2, 0.15, 200_000],
    [/(?:^|\/)minimax-m\d(?:\.\d+)?-flash/i, 0.15, 0.6, 0.03, 200_000],
    [/(?:^|\/)minimax/i, 0.3, 1.2, 0.06, 200_000],
    [/(?:^|\/)mistral-large/i, 2.0, 6.0, 0.5, 128_000],
    [/(?:^|\/)mistral-medium/i, 0.4, 2.0, 0.1, 128_000],
    [/(?:^|\/)(?:mistral-small|codestral|devstral)/i, 0.2, 0.6, 0.05, 256_000],
    [/(?:^|\/)mistral/i, 0.4, 1.5, 0.1, 128_000],
    [/(?:^|\/)llama-4-scout/i, 0.15, 0.6, 0.04, 10_000_000],
    [/(?:^|\/)llama-4-maverick|llama4-maverick/i, 0.2, 0.8, 0.05, 1_000_000],
    [/(?:^|\/)llama/i, 0.2, 0.6, 0.05, 128_000],
    [/(?:^|\/)(?:doubao|seed-2|dola-seed)/i, 0.3, 1.2, 0.08, 256_000],
    [/(?:^|\/)step-/i, 0.3, 1.2, 0.08, 128_000],
    [/(?:^|\/)command-a/i, 2.5, 10.0, 0.6, 256_000],
  ].map(([match, input, output, cachedInput, contextWindow]) => ({ match, input, output, cachedInput, contextWindow })),
);

const PROVIDER_DEFAULT_MODELS = Object.freeze({
  claude: 'claude-sonnet', codex: 'gpt-5-codex', antigravity: 'gemini-3.8-flash',
  qwen: 'qwen3-coder-plus', kimi: 'kimi-k3.1-pro', codebuddy: 'deepseek-v4-pro',
  qoder: 'qwen3-coder-plus', omp: 'gpt-5', acp: 'gpt-5',
});

const LOCAL_PRESET_IDS = new Set(['ollama', 'lmstudio', 'llamacpp']);
const LOCAL_URL_RE = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)(?::\d+)?(?:\/|$)/i;
const nonNeg = (v) => Math.max(0, Number(v ?? 0) || 0);

function isLocalModelOpts({ preset = '', baseUrl = '', isLocal = false } = {}) {
  if (isLocal) return true;
  const p = String(preset || '').toLowerCase();
  if (p && LOCAL_PRESET_IDS.has(p)) return true;
  return (!p || p === 'custom') && Boolean(baseUrl && LOCAL_URL_RE.test(String(baseUrl).trim()));
}

const requests1m = (model, opts) => /\[1m\]$/i.test(String(model || '').trim()) || opts.context === '1m';

/** Look up per-1M-token USD pricing and context window for `model`. */
export function getModelPricing(model, opts = {}) {
  const raw = String(model || '').trim();
  const has1mSuffix = requests1m(raw, opts);
  const lookup = raw.replace(/\[1m\]$/i, '').trim() || PROVIDER_DEFAULT_MODELS[String(opts.provider || '').toLowerCase()] || '';
  const local = isLocalModelOpts(opts);
  const findEntry = (name) => MODEL_PRICING.find((e) => e.match.test(name)) || null;
  const found = lookup ? findEntry(lookup) || (lookup.includes('/') ? findEntry(lookup.split('/').pop()) : null) : null;
  const contextWindow = Math.max(found?.contextWindow || (local ? 32_768 : 128_000), has1mSuffix ? 1_000_000 : 0);
  if (local) return { input: 0, output: 0, cachedInput: 0, contextWindow, isLocal: true, matched: Boolean(found) };
  if (found) return { input: found.input, output: found.output, cachedInput: found.cachedInput, contextWindow, isLocal: false, matched: true };
  return { input: 1.0, output: 4.0, cachedInput: 0.25, contextWindow, isLocal: false, matched: false };
}

export const getContextWindow = (model, opts = {}) => getModelPricing(model, opts).contextWindow;

export function resolveContextWindow(model, opts = {}, reported = 0) {
  const value = typeof reported === 'string' ? Number(reported) : reported;
  if (Number.isSafeInteger(value) && value > 0) return { contextWindow: value, contextWindowSource: 'provider' };
  return { contextWindow: getContextWindow(model, opts), contextWindowSource: requests1m(model, opts) ? 'configured' : 'estimate' };
}

/** Estimate turn cost in USD from normalized or provider-native usage objects. */
export function estimateTurnCost(model, usage, opts = {}) {
  if (!usage || typeof usage !== 'object') return 0;
  const reported = Number(usage.total_cost_usd ?? usage.cost_usd ?? usage.costUsd ?? 0);
  if (Number.isFinite(reported) && reported > 0) return Number(reported.toFixed(6));

  const pricing = getModelPricing(model, opts);
  if (pricing.isLocal) return 0;

  let uncachedIn = 0;
  let cachedIn = 0;
  let cacheWriteIn = 0;
  if (usage.cache_read_input_tokens !== undefined || usage.cache_creation_input_tokens !== undefined) {
    uncachedIn = nonNeg(usage.input_tokens ?? usage.inputTokens);
    cachedIn = nonNeg(usage.cache_read_input_tokens);
    cacheWriteIn = nonNeg(usage.cache_creation_input_tokens);
  } else {
    const totalIn = nonNeg(usage.input_tokens ?? usage.inputTokens ?? usage.prompt_tokens ?? usage.promptTokens);
    cachedIn = nonNeg(usage.prompt_tokens_details?.cached_tokens ?? usage.cachedInputTokens ?? usage.cached_tokens ?? usage.cachedTokens);
    uncachedIn = Math.max(0, totalIn - cachedIn);
  }

  let outTokens = nonNeg(usage.output_tokens ?? usage.outputTokens ?? usage.completion_tokens ?? usage.completionTokens);
  const reasoningTokens = nonNeg(usage.reasoningOutputTokens ?? usage.reasoning_tokens);
  const totalTokens = Number(usage.total_tokens ?? usage.totalTokens ?? 0) || 0;
  if (reasoningTokens > 0 && (!totalTokens || uncachedIn + cachedIn + cacheWriteIn + outTokens < totalTokens)) outTokens += reasoningTokens;
  if (!uncachedIn && !cachedIn && !cacheWriteIn && !outTokens) return 0;

  const usd = (uncachedIn * pricing.input + cachedIn * pricing.cachedInput + cacheWriteIn * pricing.input * 1.25 + outTokens * pricing.output) / 1_000_000;
  return Number.isFinite(usd) && usd > 0 ? Number(usd.toFixed(6)) : 0;
}
