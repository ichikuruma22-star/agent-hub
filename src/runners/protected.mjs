// Actions that must never be auto-approved (push, publish, payments, submissions, on-chain txs),
// read-only pinned folder guards, saved approval rule matching, plan-mode gating, and auto_safe evaluation.
import { findReadOnlyMatch, isInsideDir } from './workspace.mjs';

export const PROTECTED_BASH_PREFIXES = [
  'git push', 'gh pr create', 'gh pr merge', 'gh release create', 'gh repo create', 'gh gist create',
  'npm publish', 'pnpm publish', 'yarn npm publish', 'bun publish', 'cargo publish', 'twine upload',
  'cast send', 'cast publish', 'cast mktx', 'forge create',
];

const GIT_OPTS = String.raw`(?:\s+(?:-C|-c|--git-dir|--work-tree|--namespace|--exec-path)\s+\S+|\s+--?[A-Za-z][\w-]*(?:=\S+)?)*`;
const PROTECTED_COMMAND_RES = [
  new RegExp(String.raw`(^|[\s;&|(\`'"])git(?:\.exe)?${GIT_OPTS}\s+push\b`),
  /\bgh(?:\.exe)?\s+(pr\s+(create|merge)|release\s+create|repo\s+create|gist\s+create)\b/,
  /\b(npm|pnpm|bun)(?:\.cmd|\.exe)?\s+publish\b/,
  /\byarn\s+npm\s+publish\b/,
  /\bcargo(?:\.exe)?\s+publish\b/,
  /\btwine\s+upload\b/,
  /\bcast(?:\.exe)?\s+(send|publish|mktx)\b/,
  /\bforge(?:\.exe)?\s+create\b/,
  /\bforge(?:\.exe)?\s+script\b[^\n]*--broadcast\b/,
];

export const SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'shell', 'local_shell', 'exec_command', 'shell_command', 'run_command']);
export const FILE_WRITE_TOOLS = new Set([
  'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'file_change', 'apply_patch',
  'Replace', 'CreateFile', 'DeleteFile', 'edit_file', 'write_file',
]);
export const READ_ONLY_TOOLS = new Set([
  'Read', 'Glob', 'Grep', 'LS', 'ListDir', 'FindFiles', 'View',
  'WebSearch', 'WebFetch', 'read_file', 'list_dir', 'grep_search', 'find_by_name',
]);

export const MUTATING_SHELL_RE = /(?:^|[\s;&|(`'"])(?:rm|del|erase|rmdir|rd|mv|move|cp|copy|touch|truncate|chmod|chown|tee|dd|patch|mkdir|Remove-Item|Set-Content|Add-Content|Clear-Content|Out-File|New-Item|Move-Item|Copy-Item|Rename-Item)\b|(?:^|[\s;&|])(?:sed|perl)\s+[^\n]*-i\b|\bgit(?:\.exe)?\s+(?:checkout|reset|clean|apply|am|cherry-pick|revert|commit|add|rm|mv|merge|rebase|stash|push|pull)\b|(?<![12&])>>?(?![&])|(?:\bnode|\bpython3?|\bpowershell|\bpwsh)\b[^\n]*(?:writeFile|unlink|rmSync|rmdirSync|open\([^)]*['"][wa])/i;
const DESTRUCTIVE_SHELL_RE = /\b(?:rm\s+-[a-z]*[rf]|del\s+\/[a-z]*[sqf]|rmdir\s+\/s|remove-item\b[^\n]*-recurse|git(?:\.exe)?\s+(?:reset\s+--hard|clean\s+-[a-z]*f|branch\s+-D|push\b)|mkfs\b|format\s+[a-z]:|dd\s+if=|shutdown\b|reboot\b|chmod\s+-R|chown\s+-R|invoke-expression\b|\biex\b)|\b(?:curl|wget)\b[^\n]*\|\s*(?:sh|bash|zsh|pwsh|powershell)\b/i;
const SAFE_READ_ONLY_SHELL_RE = /^\s*(?:git(?:\.exe)?\s+(?:status|diff|log|show|branch(?:\s+(?:--list|-a|-v|-vv|--show-current))?|rev-parse|ls-files)\b|(?:ls|dir|pwd|cat|head|tail|wc|rg|grep|which|where|type|Get-Content|Select-String|Get-ChildItem)\b)/i;
const PROTECTED_TOOL_RE = /(submit|publish|send_?(message|mail|email|transaction|tx)|transfer|purchase|checkout|payment|pay_|create_pull_request|merge_pull_request|create_release)/i;
const SHELL_CHAIN_RE = /(?:&&|\|\||[;|`]|\$\()/;
const RULE_AGENT_RE = /^(\*|[a-z][a-z0-9_-]{0,31})$/;
const RULE_TOOL_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const RULE_FORBIDDEN_TOOLS = new Set(['ExitPlanMode', 'AskUserQuestion']);

const winExeRe = (exe) =>
  new RegExp(
    `^(?:"[^"'\`;|&()]*(?:^|[\\\\/])${exe}(?:\\.exe)?"|'[^"'\`;|&()]*(?:^|[\\\\/])${exe}(?:\\.exe)?'|[A-Za-z]:\\\\[^"'\`;|&()]*?[\\\\/]${exe}(?:\\.exe)?|(?:[^\\s"'\`;|&()]*[\\\\/])?${exe}(?:\\.exe)?)(?=\\s|$)`,
    'i',
  );
const WINDOWS_PS_EXE_RE = winExeRe('(?:pwsh|powershell)');
const WINDOWS_CMD_EXE_RE = winExeRe('cmd');
const PS_SIMPLE_FLAG_RE = /^-(?:nologo|nol|noprofile|nop|noninteractive|noni|noexit|noe|sta|mta)(?=\s|$)/i;
const PS_VALUE_FLAG_RE = /^-(?:executionpolicy|ep|windowstyle|w|inputformat|outputformat)\s+[A-Za-z0-9_-]+(?=\s|$)/i;
const CMD_SIMPLE_FLAG_RE = /^\/(?:d|s|q|a|u|e:(?:on|off)|f:(?:on|off)|v:(?:on|off))(?=\s|$)/i;

const cleanDirs = (list) => (list || []).map((d) => String(d || '').trim()).filter(Boolean);
const commandText = (input) => {
  const c = input?.command ?? input?.cmd ?? '';
  return Array.isArray(c) ? c.join(' ') : String(c);
};
const isWindowsDriveOrUnc = (p) => /^[A-Za-z]:[\\/]/.test(p) || /^\\\\/.test(p);
const isUnsafeDynamicPathToken = (p) => /^~(?:[\\/]|$)/.test(p) || /\$[A-Za-z_{(]/.test(p) || /%[^%\s]+%/.test(p);

/** Claude Code deny rules for auto/yolo: each protected command as prefix, inside compounds, and behind `git -C`. */
export function claudeProtectedDenyRules() {
  const rules = PROTECTED_BASH_PREFIXES.flatMap((p) => [`Bash(${p}:*)`, `Bash(* ${p}*)`]);
  rules.push('Bash(git -C * push*)', 'Bash(git -c * push*)', 'Bash(forge script * --broadcast*)');
  return rules;
}

/** Returns a short reason when a tool call is a protected action, else ''. */
export function protectedReason(toolName, input = {}) {
  const name = String(toolName || '');
  if (SHELL_TOOLS.has(name)) {
    const cmd = commandText(input);
    return PROTECTED_COMMAND_RES.some((re) => re.test(cmd)) ? 'pushes, publishes, pays, submits or sends a transaction' : '';
  }
  return PROTECTED_TOOL_RE.test(name) ? 'acts outside this machine (submit / send / publish / pay)' : '';
}

export function collectInputPaths(input = {}) {
  const out = [];
  const push = (v) => { if (typeof v === 'string' && v.trim()) out.push(v.trim()); };
  for (const k of ['file_path', 'path', 'target_file', 'notebook_path', 'grantRoot', 'destination', 'dest']) push(input[k]);
  if (Array.isArray(input.paths)) for (const p of input.paths) push(p);
  if (Array.isArray(input.edits)) for (const e of input.edits) push(e?.file_path || e?.path);
  return [...new Set(out)];
}

function isPathTokenInsideRoots(token, readableRoots, baseCwd) {
  const t = String(token || '').trim();
  if (!t) return true;
  if (isUnsafeDynamicPathToken(t)) return false;
  if (process.platform !== 'win32' && isWindowsDriveOrUnc(t)) {
    const norm = (s) => String(s).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const normT = norm(t);
    return readableRoots.some((r) => isWindowsDriveOrUnc(r) && (normT === norm(r) || normT.startsWith(`${norm(r)}/`)));
  }
  return readableRoots.some((r) => isInsideDir(t, r, baseCwd));
}

function extractCommandPathTokens(cmd) {
  const tokens = [];
  const re = /"([^"]+)"|'([^']+)'|([^\s;|&`()]+)/g;
  let m;
  while ((m = re.exec(String(cmd || ''))) !== null) {
    let raw = (m[1] ?? m[2] ?? m[3] ?? '').replace(/^[><]+/, '');
    if (!raw) continue;
    if (raw.startsWith('-')) {
      const sepIdx = raw.search(/[:=]/);
      if (sepIdx === -1) continue;
      raw = raw.slice(sepIdx + 1).replace(/^["']|["']$/g, '');
      if (!raw) continue;
    }
    if (/[\\/]/.test(raw) || /^[A-Za-z]:/.test(raw) || raw === '.' || raw === '..' || raw === '~' || isUnsafeDynamicPathToken(raw)) {
      tokens.push(raw);
    }
  }
  return tokens;
}

function unwrapSingleQuotedOuter(rest) {
  const s = String(rest || '').trim();
  if (!s) return null;
  const q = s[0];
  if (q === '"' || q === "'") {
    const esc = q === '"' ? '\\' : "'";
    for (let i = 1; i < s.length; i++) {
      if (s[i] === esc && s[i + 1] === q) { i += 1; continue; }
      if (s[i] === q) {
        if (i !== s.length - 1) return null;
        return s.slice(1, -1).replace(q === '"' ? /\\"/g : /''/g, q).trim();
      }
    }
    return null;
  }
  return SHELL_CHAIN_RE.test(s) ? null : s;
}

function stripShellWrapper(trimmed, exeRe, flagRes, cmdFlagRe, maxFlags) {
  const match = exeRe.exec(trimmed);
  if (!match) return null;
  let rest = trimmed.slice(match[0].length).trimStart();
  for (let i = 0; i < maxFlags; i++) {
    const m = flagRes.map((re) => re.exec(rest)).find(Boolean);
    if (!m) break;
    rest = rest.slice(m[0].length).trimStart();
  }
  const flag = cmdFlagRe.exec(rest);
  return flag ? unwrapSingleQuotedOuter(rest.slice(flag[0].length).trim()) : null;
}

/** Unwrap a single outer Windows shell wrapper (`pwsh -Command ...`, `cmd /c ...`) if unchained. */
export function unwrapWindowsShellCommand(cmd) {
  const trimmed = String(cmd || '').trim();
  if (!trimmed) return '';
  return (
    stripShellWrapper(trimmed, WINDOWS_PS_EXE_RE, [PS_VALUE_FLAG_RE, PS_SIMPLE_FLAG_RE], /^-(?:command|c)(?=\s)/i, 12) ||
    stripShellWrapper(trimmed, WINDOWS_CMD_EXE_RE, [CMD_SIMPLE_FLAG_RE], /^\/c(?=\s)/i, 8) ||
    trimmed
  );
}

/** Returns a reason string when a file mutation or mutating shell command targets a pinned read-only folder. */
export function readOnlyDirReason(toolName, input = {}, readOnlyDirs = [], cwd = '') {
  const dirs = cleanDirs(readOnlyDirs);
  if (!dirs.length) return '';
  const name = String(toolName || '');
  const baseCwd = String(input?.cwd || cwd || '');
  if (FILE_WRITE_TOOLS.has(name)) {
    const matched = findReadOnlyMatch(collectInputPaths(input), dirs, baseCwd);
    return matched ? `pinned read-only folder (${matched})` : '';
  }
  if (SHELL_TOOLS.has(name)) {
    const cmd = commandText(input);
    if (!MUTATING_SHELL_RE.test(cmd)) return '';
    if (baseCwd) {
      const hit = dirs.find((d) => isInsideDir(baseCwd, d));
      if (hit) return `mutating command inside pinned read-only folder (${hit})`;
    }
    const matched = findReadOnlyMatch(extractCommandPathTokens(cmd), dirs, baseCwd);
    if (matched) return `mutating command targets pinned read-only folder (${matched})`;
  }
  return '';
}

/** Validate and normalize an owner-saved per-tool hub approval rule. */
export function normalizeApprovalRule(input = {}) {
  const agent_id = String(input.agent_id ?? '*').trim().toLowerCase().replace(/^@/, '') || '*';
  if (!RULE_AGENT_RE.test(agent_id)) throw new Error("rule agent_id must be '*' or a valid agent handle");
  const tool_name = String(input.tool_name || '').trim();
  if (!RULE_TOOL_RE.test(tool_name)) throw new Error('rule tool_name must be 1-64 characters (letters, digits, _, ., -)');
  if (RULE_FORBIDDEN_TOOLS.has(tool_name)) throw new Error(`tool '${tool_name}' always requires interactive review and cannot have an auto-allow rule`);
  const pattern = String(input.pattern || '').trim();
  if (!pattern || pattern.length > 200) throw new Error('rule pattern must be 1-200 characters');
  if (pattern.replace(/[\s*]/g, '').length < 2) throw new Error('rule pattern is too broad; include at least 2 literal characters');
  if (protectedReason(tool_name, { command: pattern.replace(/\*/g, ' ') })) throw new Error('cannot save an auto-approval rule for a protected action');
  return { agent_id, tool_name, pattern, cwd_prefix: String(input.cwd_prefix || '').trim().slice(0, 500) };
}

/** Check whether an approval request matches a persisted hub approval rule (never matches unpatterned chaining). */
export function matchesApprovalRule(rule, { agentId = '', toolName = '', summary = '', input = {}, cwd = '' } = {}) {
  if (!rule?.tool_name || !rule.pattern) return false;
  if (rule.agent_id !== '*' && rule.agent_id !== String(agentId || '').toLowerCase()) return false;
  if (rule.tool_name !== String(toolName || '')) return false;
  const effectiveCwd = String(input?.cwd || cwd || '');
  if (rule.cwd_prefix && (!effectiveCwd || !isInsideDir(effectiveCwd, rule.cwd_prefix))) return false;
  const isShell = SHELL_TOOLS.has(rule.tool_name);
  const target = (isShell ? commandText(input) || String(summary || '') : String(summary || input?.file_path || input?.path || '')).trim();
  if (!target || (isShell && SHELL_CHAIN_RE.test(target) && !SHELL_CHAIN_RE.test(rule.pattern))) return false;
  const re = new RegExp(`^${String(rule.pattern).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');
  return re.test(target);
}

/** Returns a non-empty reason string when a tool call must be blocked in `plan` (read-only) mode. */
export function planModeBlockReason(toolName, input = {}) {
  const name = String(toolName || '');
  if (FILE_WRITE_TOOLS.has(name)) return `plan mode is read-only; file mutation tool '${name}' is blocked`;
  const guard = protectedReason(name, input);
  if (guard) return `plan mode is read-only; protected action (${guard}) is blocked`;
  if (SHELL_TOOLS.has(name)) {
    const cmd = commandText(input);
    if (MUTATING_SHELL_RE.test(cmd) || DESTRUCTIVE_SHELL_RE.test(cmd)) {
      return 'plan mode is read-only; mutating or destructive shell command is blocked';
    }
  }
  return '';
}

/** Smart `auto_safe` evaluator: auto-approves in-scope reads/edits; prompts for mutations, escapes, and protected actions. */
export function evaluateAutoSafe(toolName, input = {}, { allowedRoots = [], readOnlyDirs = [], cwd = '' } = {}) {
  const name = String(toolName || '');
  if (RULE_FORBIDDEN_TOOLS.has(name)) return { allow: false, reason: 'interactive prompt requires human decision' };
  const guard = protectedReason(name, input);
  if (guard) return { allow: false, reason: `protected action (${guard})` };
  const ro = readOnlyDirReason(name, input, readOnlyDirs, cwd);
  if (ro) return { allow: false, reason: ro };

  const baseCwd = String(input?.cwd || cwd || '');
  const roots = cleanDirs(allowedRoots);
  const readableRoots = [...roots, ...cleanDirs(readOnlyDirs)];

  if (READ_ONLY_TOOLS.has(name)) {
    const targets = collectInputPaths(input);
    if (!targets.length) return { allow: true, reason: 'read-only inspection tool' };
    if (!readableRoots.length) return { allow: false, reason: 'no allowed workspace root' };
    return targets.every((p) => readableRoots.some((r) => isInsideDir(p, r, baseCwd)))
      ? { allow: true, reason: 'read inside workspace/worktree' }
      : { allow: false, reason: 'read targets path outside workspace/worktree' };
  }

  if (FILE_WRITE_TOOLS.has(name)) {
    const targets = collectInputPaths(input);
    if (!targets.length) return { allow: false, reason: 'write tool has no inspectable target path' };
    if (!roots.length) return { allow: false, reason: 'no leased or worktree directory configured' };
    return targets.every((p) => roots.some((r) => isInsideDir(p, r, baseCwd)))
      ? { allow: true, reason: 'file edit inside leased/worktree directory' }
      : { allow: false, reason: 'write path is outside leased/worktree directory' };
  }

  if (SHELL_TOOLS.has(name)) {
    const cmd = commandText(input).trim();
    if (!cmd) return { allow: false, reason: 'empty shell command' };
    const unwrapped = unwrapWindowsShellCommand(cmd);
    for (const candidate of unwrapped && unwrapped !== cmd ? [cmd, unwrapped] : [cmd]) {
      const candInput = candidate === cmd ? input : { ...input, command: candidate, cmd: candidate };
      const candGuard = protectedReason(name, candInput);
      if (candGuard) return { allow: false, reason: `protected action (${candGuard})` };
      const candRo = readOnlyDirReason(name, candInput, readOnlyDirs, cwd);
      if (candRo) return { allow: false, reason: candRo };
      if (DESTRUCTIVE_SHELL_RE.test(candidate) || MUTATING_SHELL_RE.test(candidate) || SHELL_CHAIN_RE.test(candidate)) {
        return { allow: false, reason: 'mutating, destructive, or chained shell command requires approval' };
      }
    }
    const targetCmd = unwrapped || cmd;
    if (!SAFE_READ_ONLY_SHELL_RE.test(targetCmd)) return { allow: false, reason: 'shell command requires approval in auto_safe mode' };
    const tokens = extractCommandPathTokens(targetCmd);
    if (tokens.length) {
      if (!readableRoots.length) return { allow: false, reason: 'no allowed workspace root' };
      if (!tokens.every((t) => isPathTokenInsideRoots(t, readableRoots, baseCwd))) {
        return { allow: false, reason: 'shell command references path outside workspace/worktree' };
      }
    }
    return { allow: true, reason: 'read-only shell inspection' };
  }

  return { allow: false, reason: `tool '${name}' requires human approval` };
}
