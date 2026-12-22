/**
 * Shared 36-client MCP Auto-Setup Engine for Agent Hub.
 *
 * Used by both `cli.mjs setup` and the loopback-only, owner-authenticated
 * `/api/setup/*` HTTP endpoints in `src/server.mjs`.
 *
 * IMPORTANT: Never statically import `node:sqlite` here so `node cli.mjs --version`
 * stays completely free of Node's sqlite ExperimentalWarning on stderr.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SUPPORTED_SETUP_CLIENTS as BASE_SETUP_CLIENTS, VERSION, loadConfig } from './config.mjs';
import { resolveCommand } from './runners/env.mjs';

export const SUPPORTED_SETUP_CLIENTS = BASE_SETUP_CLIENTS.includes('chatgpt')
  ? BASE_SETUP_CLIENTS
  : [...BASE_SETUP_CLIENTS, 'chatgpt'];

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const cleanAgentName = (raw, fallback = '') =>
  (raw ? String(raw).trim().toLowerCase().replace(/^@/, '') : '') || fallback;

// ---------------------------------------------------------------------------
// Shared line-editing helpers (TOML + YAML)
// ---------------------------------------------------------------------------

function splitLines(raw) {
  const text = String(raw || '');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return { text, eol, lines };
}

function trimBlank(lines, fromStart = false) {
  while (lines.length && (fromStart ? lines[0] : lines[lines.length - 1]).trim() === '') {
    if (fromStart) lines.shift();
    else lines.pop();
  }
  return lines;
}

function removeLineRange(lines, start, end) {
  const before = trimBlank(lines.slice(0, start));
  const after = trimBlank(lines.slice(end), true);
  return before.length && after.length ? [...before, '', ...after] : [...before, ...after];
}

function upsertLineBlock(content, block, findRange) {
  const { text, eol, lines } = splitLines(content);
  if (!text.trim()) return `${block.join(eol)}${eol}`;
  const range = findRange(lines);
  const next = range
    ? [
        ...lines.slice(0, range.start),
        ...block,
        ...(range.end < lines.length && lines[range.end].trim() !== '' ? [''] : []),
        ...lines.slice(range.end),
      ]
    : (() => {
        const t = trimBlank([...lines]);
        return t.length ? [...t, '', ...block] : [...block];
      })();
  return `${trimBlank(next).join(eol)}${eol}`;
}

// ---------------------------------------------------------------------------
// TOML section & array-of-tables helpers (Codex, Grok, Mistral Vibe)
// ---------------------------------------------------------------------------

const normalizeTomlHeader = (header) =>
  String(header || '')
    .trim()
    .split('.')
    .map((seg) => seg.trim().replace(/^["']|["']$/g, ''))
    .join('.');

function findTomlSectionRange(lines, sectionName, includeNested = false) {
  const target = normalizeTomlHeader(sectionName);
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*\[([^[\]]+)\]\s*(?:#.*)?$/.exec(lines[i]);
    if (!m) continue;
    const h = normalizeTomlHeader(m[1]);
    if (h !== target && !(includeNested && h.startsWith(`${target}.`))) continue;
    let end = lines.length;
    for (let j = i + 1; j < lines.length; j++) {
      if (/^\s*\[/.test(lines[j])) {
        end = j;
        break;
      }
    }
    return { start: i, end };
  }
  return null;
}

export function upsertTomlSection(content, sectionName, bodyLines) {
  const block = [`[${sectionName}]`, ...(Array.isArray(bodyLines) ? bodyLines.map(String) : [])];
  return upsertLineBlock(content, block, (lines) => findTomlSectionRange(lines, sectionName));
}

export function removeTomlSection(content, sectionName) {
  const { text, eol, lines } = splitLines(content);
  if (!text.trim()) return { content: text, removed: false };
  let cur = lines;
  let removed = false;
  // Remove exact section AND any nested subtables (e.g. [mcp_servers.agent-hub.env]).
  for (;;) {
    const range = findTomlSectionRange(cur, sectionName, true);
    if (!range) break;
    removed = true;
    cur = removeLineRange(cur, range.start, range.end);
  }
  if (!removed) return { content: text, removed: false };
  return { content: cur.length ? `${cur.join(eol)}${eol}` : '', removed: true };
}

function findTomlArrayTableRange(lines, tableName, matchKey, matchValue) {
  const target = normalizeTomlHeader(tableName);
  const keyLower = String(matchKey || '').trim().toLowerCase();
  const valExpected = String(matchValue ?? '');

  for (let i = 0; i < lines.length; i++) {
    const hdr = /^\s*\[\[([^[\]]+)\]\]\s*(?:#.*)?$/.exec(lines[i]);
    if (!hdr || normalizeTomlHeader(hdr[1]) !== target) continue;

    let end = lines.length;
    for (let j = i + 1; j < lines.length; j++) {
      const sub = /^\s*\[([^[\]]+)\]\s*(?:#.*)?$/.exec(lines[j]);
      if (/^\s*\[\[/.test(lines[j]) || (sub && !normalizeTomlHeader(sub[1]).startsWith(`${target}.`))) {
        end = j;
        break;
      }
    }

    for (let k = i + 1; k < end; k++) {
      if (/^\s*\[/.test(lines[k])) break;
      const assign = /^\s*([A-Za-z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*(?:#.*)?$/.exec(lines[k]);
      if (!assign || assign[1].toLowerCase() !== keyLower) continue;
      let parsedVal = assign[3];
      if (assign[2] !== undefined) {
        try {
          parsedVal = JSON.parse(`"${assign[2]}"`);
        } catch {
          parsedVal = assign[2];
        }
      }
      if (parsedVal === valExpected) return { start: i, end };
    }
  }
  return null;
}

export function upsertTomlArrayTable(content, tableName, matchKey, matchValue, bodyLines) {
  const block = [`[[${tableName}]]`, ...(Array.isArray(bodyLines) ? bodyLines.map(String) : [])];
  return upsertLineBlock(content, block, (lines) =>
    findTomlArrayTableRange(lines, tableName, matchKey, matchValue),
  );
}

export function removeTomlArrayTable(content, tableName, matchKey, matchValue) {
  const { text, eol, lines } = splitLines(content);
  if (!text.trim()) return { content: text, removed: false };
  const range = findTomlArrayTableRange(lines, tableName, matchKey, matchValue);
  if (!range) return { content: text, removed: false };
  const next = removeLineRange(lines, range.start, range.end);
  return { content: next.length ? `${next.join(eol)}${eol}` : '', removed: true };
}

// ---------------------------------------------------------------------------
// JSONC comment & trailing-comma stripper (Kilo Code, Zed, Amp, VS Code)
// ---------------------------------------------------------------------------

function scanOutsideJsonStrings(src, onChar) {
  let out = '';
  for (let i = 0, inStr = false; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      out += ch;
      if (ch === '\\' && i + 1 < src.length) out += src[++i];
      else if (ch === '"') inStr = false;
    } else if (ch === '"') {
      inStr = true;
      out += ch;
    } else {
      const step = onChar(src, i, (s) => {
        out += s;
      });
      if (step !== undefined) i = step;
      else out += ch;
    }
  }
  return out;
}

export function stripJsonc(raw) {
  const noComments = scanOutsideJsonStrings(String(raw || '').replace(/^\uFEFF/, ''), (s, i, emit) => {
    if (s[i] === '/' && s[i + 1] === '/') {
      let j = i + 2;
      while (j < s.length && s[j] !== '\n' && s[j] !== '\r') j++;
      if (j < s.length) emit(s[j]);
      return j;
    }
    if (s[i] === '/' && s[i + 1] === '*') {
      let j = i + 2;
      while (j + 1 < s.length && !(s[j] === '*' && s[j + 1] === '/')) j++;
      return j + 1;
    }
    return undefined;
  });
  return scanOutsideJsonStrings(noComments, (s, i) => {
    if (s[i] !== ',') return undefined;
    let j = i + 1;
    while (j < s.length && /\s/.test(s[j])) j++;
    return s[j] === '}' || s[j] === ']' ? i : undefined;
  });
}

// ---------------------------------------------------------------------------
// YAML map-section helpers (Block Goose `extensions:`, Hermes `mcp_servers:`, Continue)
// ---------------------------------------------------------------------------

function findYamlMapBlock(lines, rootKey) {
  const re = new RegExp(`^${rootKey}\\s*:(?:\\s*(?:\\{\\s*\\}|null|~)?\\s*(?:#.*)?)?$`);
  const blockLine = lines.findIndex((l) => re.test(l));
  if (blockLine === -1) return null;

  let sectionEnd = lines.length;
  for (let i = blockLine + 1; i < lines.length; i++) {
    if (lines[i].trim() !== '' && !/^\s/.test(lines[i])) {
      sectionEnd = i;
      break;
    }
  }
  let childIndent = 2;
  let hasChildren = false;
  let lastChildLine = blockLine;
  for (let i = blockLine + 1; i < sectionEnd; i++) {
    const l = lines[i];
    if (l.trim() === '' || /^\s*#/.test(l)) continue;
    const indent = l.match(/^(\s*)/)[1].length;
    if (!hasChildren) {
      childIndent = indent > 0 ? indent : 2;
      hasChildren = true;
    }
    lastChildLine = i;
  }
  return { blockLine, sectionEnd, childIndent, hasChildren, lastChildLine };
}

function findYamlMapEntry(lines, { blockLine, sectionEnd, childIndent }, entryKey) {
  for (let i = blockLine + 1; i < sectionEnd; i++) {
    const l = lines[i];
    if (l.trim() === '' || /^\s*#/.test(l)) continue;
    const m = /^(\s*)(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))\s*:/.exec(l);
    if (!m || m[1].length !== childIndent || (m[2] ?? m[3] ?? m[4]) !== entryKey) continue;
    let end = sectionEnd;
    for (let j = i + 1; j < sectionEnd; j++) {
      if (lines[j].trim() !== '' && lines[j].match(/^(\s*)/)[1].length <= childIndent) {
        end = j;
        break;
      }
    }
    while (end > i + 1 && lines[end - 1].trim() === '') end--;
    return { start: i, end };
  }
  return null;
}

function upsertYamlMapEntry(content, rootKey, entryKey, renderFn) {
  const { text, eol, lines } = splitLines(content);
  if (!text.trim()) return `${[`${rootKey}:`, ...renderFn(entryKey, 2)].join(eol)}${eol}`;
  const block = findYamlMapBlock(lines, rootKey);
  let next;
  if (!block) {
    const trimmed = trimBlank([...lines]);
    const added = [`${rootKey}:`, ...renderFn(entryKey, 2)];
    next = trimmed.length ? [...trimmed, '', ...added] : added;
  } else {
    const entryLines = renderFn(entryKey, block.childIndent);
    const existing = findYamlMapEntry(lines, block, entryKey);
    if (existing) {
      next = [...lines.slice(0, existing.start), ...entryLines, ...lines.slice(existing.end)];
    } else {
      const updated = [...lines];
      updated[block.blockLine] = `${rootKey}:`;
      const insertAt = block.hasChildren ? block.lastChildLine + 1 : block.blockLine + 1;
      next = [...updated.slice(0, insertAt), ...entryLines, ...updated.slice(insertAt)];
    }
  }
  return `${trimBlank(next).join(eol)}${eol}`;
}

function removeYamlMapEntry(content, rootKey, entryKey) {
  const { text, eol, lines } = splitLines(content);
  if (!text.trim()) return { content: text, removed: false };
  const block = findYamlMapBlock(lines, rootKey);
  const existing = block ? findYamlMapEntry(lines, block, entryKey) : null;
  if (!existing) return { content: text, removed: false };

  let next = [...lines.slice(0, existing.start), ...lines.slice(existing.end)];
  const nextBlock = findYamlMapBlock(next, rootKey);
  if (nextBlock && !nextBlock.hasChildren) next = removeLineRange(next, nextBlock.blockLine, nextBlock.sectionEnd);
  else trimBlank(next);
  return { content: next.length ? `${next.join(eol)}${eol}` : '', removed: true };
}

export function renderGooseExtensionLines(extKey, { nodePath, stdioArgs }, childIndent = 2) {
  const pad = ' '.repeat(childIndent);
  const inner = `${pad}  `;
  const item = `${inner}  `;
  return [
    `${pad}${extKey}:`,
    `${inner}name: "Agent Hub"`,
    `${inner}type: stdio`,
    `${inner}enabled: true`,
    `${inner}cmd: ${JSON.stringify(nodePath)}`,
    `${inner}args:`,
    ...stdioArgs.map((a) => `${item}- ${JSON.stringify(a)}`),
  ];
}

export const upsertGooseExtension = (content, extKey, spec) =>
  upsertYamlMapEntry(content, 'extensions', extKey, (k, ind) => renderGooseExtensionLines(k, spec, ind));

export const removeGooseExtension = (content, extKey) => removeYamlMapEntry(content, 'extensions', extKey);

export function renderContinueYaml({ nodePath, stdioArgs }) {
  return `${[
    'name: Agent Hub',
    `version: ${VERSION}`,
    'schema: v1',
    'mcpServers:',
    '  - name: agent-hub',
    `    command: ${JSON.stringify(nodePath)}`,
    '    args:',
    ...stdioArgs.map((a) => `      - ${JSON.stringify(a)}`),
  ].join('\n')}\n`;
}

export function renderHermesMcpLines(serverKey, { nodePath, stdioArgs }, childIndent = 2) {
  const pad = ' '.repeat(childIndent);
  const inner = `${pad}  `;
  const item = `${inner}  `;
  return [
    `${pad}${serverKey}:`,
    `${inner}command: ${JSON.stringify(nodePath)}`,
    `${inner}args:`,
    ...stdioArgs.map((a) => `${item}- ${JSON.stringify(a)}`),
    `${inner}enabled: true`,
    `${inner}timeout: 300`,
    `${inner}connect_timeout: 60`,
  ];
}

export const upsertHermesMcpServer = (content, serverKey = 'agent_hub', spec) =>
  upsertYamlMapEntry(content, 'mcp_servers', serverKey, (k, ind) => renderHermesMcpLines(k, spec, ind));

export const removeHermesMcpServer = (content, serverKey = 'agent_hub') =>
  removeYamlMapEntry(content, 'mcp_servers', serverKey);

// ---------------------------------------------------------------------------
// Declarative 36-Client Registry (`agent-hub setup` & `/api/setup/*`)
// ---------------------------------------------------------------------------

export const CLIENT_GROUPS = [
  { id: 'core', label: 'Popular / Core' },
  { id: 'chinese', label: 'Chinese AI Ecosystem' },
  { id: 'global', label: 'Global CLIs & IDEs' },
];

export const EVERYDAY_CLIENT_ORDER = [
  'claude-desktop',
  'claude',
  'cursor',
  'antigravity',
  'codex',
  'gemini-cli',
  'vscode',
  'windsurf',
  'lmstudio',
  'chatgpt',
];

const joinRel = (base, rel) => path.join(base, ...rel.split('/'));
const homeRels = (homeDir, ...rels) => rels.map((r) => joinRel(homeDir, r));
const CLINE_REL = '.cline/data/settings/cline_mcp_settings.json';
const fmtRestart = (spec) =>
  spec.r === 't'
    ? `Open a new terminal for ${spec.label}`
    : spec.r === 'r'
      ? `Restart ${spec.label}`
      : spec.r === 'l'
        ? `Reload ${spec.label}`
        : spec.r;

// Single source of truth for all 36 supported clients (p: true mirrors u under cwd).
const CLIENT_SPECS = [
  // Popular / Core (10)
  {
    id: 'claude', group: 'core', label: 'Claude Code', bin: 'claude',
    a: ['claude-code', 'claudecode'], r: 't', u: '.claude.json', p: '.mcp.json',
    d: ({ homeDir }) => homeRels(homeDir, '.claude.json', '.claude'),
  },
  {
    id: 'codex', group: 'core', label: 'Codex', bin: 'codex', fmt: 'toml-codex',
    a: ['codex-cli'], r: 't', u: '.codex/config.toml', p: true,
  },
  {
    id: 'antigravity', group: 'core', label: 'Antigravity', agent: 'gemini', bin: 'agy',
    a: ['agy'], r: 'Reload or reopen Antigravity', p: '.agents/mcp_config.json',
    u: ({ homeDir }) => {
      const t = [{ path: joinRel(homeDir, '.gemini/config/mcp_config.json'), format: 'json-mcpServers' }];
      const leg = joinRel(homeDir, '.gemini/antigravity/mcp_config.json');
      if (fs.existsSync(leg)) t.push({ path: leg, format: 'json-mcpServers', legacy: true });
      return t;
    },
    d: ({ homeDir }) =>
      homeRels(homeDir, '.gemini/config/mcp_config.json', '.gemini/config', '.gemini/antigravity/mcp_config.json', '.gemini/antigravity'),
  },
  {
    id: 'gemini-cli', group: 'core', label: 'Gemini CLI', agent: 'gemini', bin: 'gemini',
    a: ['gemini'], r: 't', u: '.gemini/settings.json', p: true,
  },
  { id: 'cursor', group: 'core', label: 'Cursor', bin: 'cursor', r: 'l', u: '.cursor/mcp.json', p: true },
  { id: 'windsurf', group: 'core', label: 'Windsurf', bin: 'windsurf', r: 'l', u: '.codeium/windsurf/mcp_config.json' },
  {
    id: 'vscode', group: 'core', label: 'VS Code', bin: 'code', fmt: 'json-vscode-servers',
    a: ['vs-code', 'code'], r: 'l', p: '.vscode/mcp.json',
    u: ({ vscodeUserMcpPath }) => [{ path: vscodeUserMcpPath, format: 'json-vscode-servers' }],
  },
  {
    id: 'opencode', group: 'core', label: 'OpenCode', bin: 'opencode', fmt: 'json-opencode',
    r: 't', u: '.config/opencode/opencode.json', p: 'opencode.json',
  },
  {
    id: 'claude-desktop', group: 'core', label: 'Claude Desktop', agent: 'claude',
    a: ['desktop'], r: 'Quit and reopen Claude Desktop',
    u: ({ appSupport }) => [{ path: path.join(appSupport, 'Claude', 'claude_desktop_config.json'), format: 'json-mcpServers' }],
  },
  {
    id: 'chatgpt', group: 'core', label: 'ChatGPT (Web & Desktop)', fmt: 'remote-mcp', supportsAutoConnect: false,
    a: ['openai-chatgpt', 'chatgpt-desktop', 'chatgpt-web'],
    r: 'Add the HTTPS connector in ChatGPT Settings -> Connectors -> Developer Mode (enable ChatGPT origins in Settings -> Remote Access)',
    u: () => [],
    d: () => [],
  },
  // Chinese Ecosystem (7)
  {
    id: 'qwen', group: 'chinese', label: 'Qwen Code', bin: 'qwen',
    a: ['qwen-code', 'qwencode'], r: 't', u: '.qwen/settings.json', p: true,
  },
  {
    id: 'kimi', group: 'chinese', label: 'Kimi Code CLI', bin: 'kimi',
    a: ['kimi-code', 'kimi-cli'], r: 't', u: '.kimi-code/mcp.json', p: true,
  },
  {
    id: 'trae', group: 'chinese', label: 'Trae IDE', a: ['trae-ide'], r: 'r', p: '.trae/mcp.json',
    u: ({ appSupport }) => [{ path: path.join(appSupport, 'Trae', 'User', 'mcp.json'), format: 'json-mcpServers' }],
  },
  {
    id: 'trae-cn', group: 'chinese', label: 'Trae CN', agent: 'trae', a: ['traecn'], r: 'r', p: '.trae/mcp.json',
    u: ({ appSupport }) => [{ path: path.join(appSupport, 'Trae CN', 'User', 'mcp.json'), format: 'json-mcpServers' }],
  },
  {
    id: 'qoder', group: 'chinese', label: 'Alibaba Qoder', bin: 'qodercli',
    a: ['qodercli', 'qoder-cn', 'lingma'], r: 't', u: '.qoder/settings.json', p: true,
  },
  {
    id: 'codebuddy', group: 'chinese', label: 'Tencent CodeBuddy', bin: 'codebuddy',
    a: ['codebuddy-code'], r: 't', u: '.codebuddy/.mcp.json', p: '.mcp.json',
    d: ({ homeDir }) => homeRels(homeDir, '.codebuddy/.mcp.json', '.codebuddy/mcp.json', '.codebuddy'),
  },
  {
    id: 'comate', group: 'chinese', label: 'Baidu Comate', bin: 'comatecli',
    a: ['comatecli', 'baidu-comate'], r: 't', u: '.comate/mcp.json', p: true,
  },
  // Global CLIs & IDEs (19)
  {
    id: 'grok', group: 'global', label: 'xAI Grok CLI', bin: 'grok', fmt: 'toml-codex',
    a: ['grok-cli', 'xai'], r: 't', u: '.grok/config.toml', p: true,
  },
  {
    id: 'vibe', group: 'global', label: 'Mistral Vibe', bin: 'vibe', fmt: 'toml-vibe',
    a: ['mistral-vibe', 'vibe-acp'], r: 't', u: '.vibe/config.toml', p: true,
  },
  { id: 'lmstudio', group: 'global', label: 'LM Studio', bin: 'lms', a: ['lm-studio'], r: 'r', u: '.lmstudio/mcp.json' },
  {
    id: 'cline', group: 'global', label: 'Cline', bin: 'cline', r: 'Reload VS Code or restart Cline',
    u: ({ homeDir, clineVscodeDir, clineVscodePath }) => {
      const t = [{ path: joinRel(homeDir, CLINE_REL), format: 'json-mcpServers' }];
      if (fs.existsSync(clineVscodePath) || fs.existsSync(clineVscodeDir)) {
        t.push({ path: clineVscodePath, format: 'json-mcpServers', variant: 'VS Code' });
      }
      return t;
    },
    d: ({ homeDir, clineVscodeDir, clineVscodePath }) => [...homeRels(homeDir, CLINE_REL, '.cline'), clineVscodePath, clineVscodeDir],
  },
  {
    id: 'roo-code', group: 'global', label: 'Roo Code', agent: 'roo',
    a: ['roo', 'roocode'], r: 'Reload VS Code', p: '.roo/mcp.json',
    u: ({ rooVscodePath }) => [{ path: rooVscodePath, format: 'json-mcpServers' }],
    d: ({ rooVscodePath, rooVscodeDir }) => [rooVscodePath, rooVscodeDir],
  },
  {
    id: 'kilo-code', group: 'global', label: 'Kilo Code', agent: 'kilo', bin: 'kilo', fmt: 'json-opencode',
    a: ['kilo', 'kilocode'], r: 'r', u: '.config/kilo/kilo.jsonc', p: 'kilo.jsonc',
  },
  {
    id: 'zed', group: 'global', label: 'Zed Editor', bin: 'zed', fmt: 'json-zed',
    a: ['zed-editor'], r: 'r', p: '.zed/settings.json',
    u: ({ xdgWin, platform }) => [{ path: path.join(xdgWin, platform === 'win32' ? 'Zed' : 'zed', 'settings.json'), format: 'json-zed' }],
  },
  {
    id: 'kiro', group: 'global', label: 'AWS Kiro', bin: 'kiro-cli',
    a: ['aws-kiro', 'kiro-cli'], r: 't', u: '.kiro/settings/mcp.json', p: true,
    d: ({ homeDir }) => homeRels(homeDir, '.kiro/settings/mcp.json', '.kiro'),
  },
  {
    id: 'amazonq', group: 'global', label: 'Amazon Q CLI', bin: 'q',
    a: ['amazon-q', 'q-cli'], r: 't', u: '.aws/amazonq/mcp.json', p: '.amazonq/mcp.json',
  },
  {
    id: 'amp', group: 'global', label: 'Sourcegraph Amp', bin: 'amp', fmt: 'json-amp',
    a: ['sourcegraph-amp'], r: 't', p: '.amp/settings.json',
    u: ({ xdgWin }) => [{ path: path.join(xdgWin, 'amp', 'settings.json'), format: 'json-amp' }],
  },
  {
    id: 'goose', group: 'global', label: 'Block Goose', bin: 'goose', fmt: 'yaml-goose',
    a: ['block-goose'], r: 't',
    u: ({ xdgWin, homeDir, platform }) => [{
      path: platform === 'win32'
        ? path.join(xdgWin, 'Block', 'goose', 'config', 'config.yaml')
        : joinRel(homeDir, '.config/goose/config.yaml'),
      format: 'yaml-goose',
    }],
  },
  {
    id: 'droid', group: 'global', label: 'Factory Droid', bin: 'droid',
    a: ['factory-droid', 'factory'], r: 't', u: '.factory/mcp.json', p: true,
  },
  {
    id: 'auggie', group: 'global', label: 'Augment Code', bin: 'auggie',
    a: ['augment', 'augment-code'], r: 't', u: '.augment/settings.json',
  },
  {
    id: 'copilot-cli', group: 'global', label: 'GitHub Copilot CLI', agent: 'copilot', bin: 'copilot', fmt: 'json-copilot-cli',
    a: ['copilot', 'github-copilot'], r: 't', u: '.copilot/mcp-config.json', p: '.github/mcp.json',
  },
  {
    id: 'continue', group: 'global', label: 'Continue.dev', bin: 'cn', fmt: 'yaml-continue',
    a: ['continue-dev', 'cn'], r: 'Reload your IDE or start a new Continue session',
    u: '.continue/mcpServers/agent-hub.yaml', p: true,
    d: ({ homeDir }) => homeRels(homeDir, '.continue/mcpServers/agent-hub.yaml', '.continue/config.yaml', '.continue'),
  },
  {
    id: 'junie', group: 'global', label: 'JetBrains Junie',
    a: ['jetbrains-junie'], r: 'Restart your JetBrains IDE', u: '.junie/mcp/mcp.json', p: true,
    d: ({ homeDir }) => homeRels(homeDir, '.junie/mcp/mcp.json', '.junie'),
  },
  { id: 'warp', group: 'global', label: 'Warp Terminal', a: ['warp-terminal'], r: 'r', u: '.warp/.mcp.json', p: true },
  {
    id: 'openhands', group: 'global', label: 'OpenHands', bin: 'openhands',
    a: ['open-hands'], r: 'Start a new OpenHands session', u: '.openhands/mcp.json',
  },
  {
    id: 'hermes', group: 'global', label: 'Hermes Agent', bin: 'hermes', fmt: 'yaml-hermes',
    a: ['hermes-agent', 'nous-hermes'], r: 'Restart Hermes Agent (or open a new `hermes` session)', u: '.hermes/config.yaml',
  },
];

export const CLIENT_ALIASES = Object.fromEntries(
  CLIENT_SPECS.flatMap((s) => [[s.id, s.id], ...(s.a || []).map((al) => [al, s.id])]),
);
export const CLIENT_RESTART_HINTS = Object.fromEntries(CLIENT_SPECS.map((s) => [s.id, fmtRestart(s)]));

export const getClientRestartHint = (clientId, label = '') =>
  hasOwn(CLIENT_RESTART_HINTS, clientId)
    ? CLIENT_RESTART_HINTS[clientId]
    : label
      ? `Restart ${label}`
      : 'Restart your AI app';

export const getEverydayRank = (clientId, fallbackIndex = 0) => {
  const idx = EVERYDAY_CLIENT_ORDER.indexOf(clientId);
  return idx !== -1 ? idx + 1 : 100 + Math.max(0, Number(fallbackIndex) || 0);
};

export function resolveSetupClientId(raw) {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  return key && hasOwn(CLIENT_ALIASES, key) ? CLIENT_ALIASES[key] : null;
}

function stripTrailingSlashes(raw) {
  const s = String(raw || '');
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end -= 1;
  return end === s.length ? s : s.slice(0, end);
}

function parseJsonObjectRaw(rawText, filePath) {
  const raw = stripJsonc(rawText).trim();
  if (!raw) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new SyntaxError(`Invalid JSON in ${filePath}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object in ${filePath}`);
  }
  return parsed;
}

export function backupFile(filePath) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let bakPath = `${filePath}.bak-${stamp}`;
  for (let suffix = 1; suffix <= 1000; suffix++) {
    try {
      fs.copyFileSync(filePath, bakPath, fs.constants.COPYFILE_EXCL);
      return bakPath;
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      if (err?.code === 'EEXIST') {
        bakPath = `${filePath}.bak-${stamp}-${suffix}`;
        continue;
      }
      throw err;
    }
  }
  throw new Error(`Could not allocate backup filename for ${filePath}`);
}

export function readJsonObject(filePath) {
  try {
    return parseJsonObjectRaw(fs.readFileSync(filePath, 'utf8'), filePath);
  } catch (err) {
    if (err?.code === 'ENOENT') return {};
    throw err;
  }
}

const JSON_CONTAINER_KEYS = {
  'json-vscode-servers': 'servers',
  'json-opencode': 'mcp',
  'json-zed': 'context_servers',
  'json-amp': 'amp.mcpServers',
};
const containerKeyForJsonFormat = (format) => JSON_CONTAINER_KEYS[format] || 'mcpServers';

/**
 * Read-only check returning true if `targetPath` already configures `agent-hub`
 * for the given format. Gracefully catches I/O and parse errors.
 */
export function isClientConfigured(targetPath, format = 'json-mcpServers') {
  let fd = null;
  try {
    if (!targetPath || typeof targetPath !== 'string') return false;
    fd = fs.openSync(targetPath, 'r');
    if (!fs.fstatSync(fd).isFile()) return false;
    const raw = fs.readFileSync(fd, 'utf8');

    if (format === 'yaml-continue') {
      return Boolean(raw.trim() && /^\s*mcpServers\s*:/m.test(raw) && /\bagent-hub\b/.test(raw));
    }
    if (format.startsWith('toml-') || format.startsWith('yaml-')) {
      if (!raw.trim()) return false;
      const lines = raw.replace(/\r\n/g, '\n').split('\n');
      if (format === 'toml-codex') return findTomlSectionRange(lines, 'mcp_servers.agent-hub') !== null;
      if (format === 'toml-vibe') return findTomlArrayTableRange(lines, 'mcp_servers', 'name', 'agent-hub') !== null;
      const block = findYamlMapBlock(lines, format === 'yaml-goose' ? 'extensions' : 'mcp_servers');
      if (!block) return false;
      return format === 'yaml-goose'
        ? findYamlMapEntry(lines, block, 'agent-hub') !== null
        : findYamlMapEntry(lines, block, 'agent_hub') !== null || findYamlMapEntry(lines, block, 'agent-hub') !== null;
    }

    const bucket = parseJsonObjectRaw(raw, targetPath)[containerKeyForJsonFormat(format)];
    return Boolean(bucket && typeof bucket === 'object' && !Array.isArray(bucket) && hasOwn(bucket, 'agent-hub'));
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

function appSupportDir(home, platform, appDataDir, env = process.env) {
  if (platform === 'win32') return appDataDir || env?.APPDATA || path.join(home, 'AppData', 'Roaming');
  return platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : path.join(home, '.config');
}

function resolveEffectiveAppDataDir(options, homeDir) {
  return options.appDataDir || options.env?.APPDATA || (options.homeDir ? path.join(homeDir, 'AppData', 'Roaming') : undefined);
}

export function buildChatGptConnectorSnippet({ agent = 'chatgpt', port = 18790, tokenHint = '<token>' } = {}) {
  const portNum = Number(port);
  const safePort = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : 18790;
  return [
    '# ChatGPT (Web & Desktop) — Custom MCP Connector (Developer Mode)',
    '# 1. In Agent Hub -> Settings -> Connections -> Remote Access, start a Quick Tunnel (needs cloudflared).',
    `#    OR run: tailscale funnel ${safePort}`,
    '#    and click "Allow Tailscale Address" there.',
    '# 2. In the same place, click "Allow chatgpt.com" (https://chatgpt.com and https://chat.openai.com).',
    '# 3. In ChatGPT -> Settings -> Connectors -> Developer Mode, configure:',
    `MCP Server URL: https://<your-tailscale-or-tunnel-host>/mcp?agent=${encodeURIComponent(cleanAgentName(agent, 'chatgpt'))}`,
    `Auth Header:    Authorization: Bearer ${tokenHint}`,
  ].join('\n');
}

export function buildClientDefinitions({ homeDir, cwd, platform, appDataDir, env = process.env }) {
  const appSupport = appSupportDir(homeDir, platform, appDataDir, env);
  const xdgWin = platform === 'win32' ? appSupport : path.join(homeDir, '.config');
  const vscodeUserDir = path.join(appSupport, 'Code', 'User');
  const clineVscodeDir = path.join(vscodeUserDir, 'globalStorage', 'saoudrizwan.claude-dev');
  const rooVscodeDir = path.join(vscodeUserDir, 'globalStorage', 'rooveterinaryinc.roo-cline');
  const ctx = {
    homeDir, cwd, platform, appSupport, xdgWin,
    vscodeUserMcpPath: path.join(vscodeUserDir, 'mcp.json'),
    clineVscodeDir,
    clineVscodePath: path.join(clineVscodeDir, 'settings', 'cline_mcp_settings.json'),
    rooVscodeDir,
    rooVscodePath: path.join(rooVscodeDir, 'settings', 'mcp_settings.json'),
  };

  return CLIENT_SPECS.map((spec) => {
    const fmt = spec.fmt || 'json-mcpServers';
    const projRel = spec.p === true ? spec.u : spec.p;
    const userPaths = () => (typeof spec.u === 'function' ? spec.u(ctx) : [{ path: joinRel(homeDir, spec.u), format: fmt }]);
    const projectPaths = () => (projRel ? [{ path: joinRel(cwd, projRel), format: fmt }] : []);
    const detectPaths = () => {
      if (spec.d) return spec.d(ctx);
      const primary = userPaths()[0]?.path;
      return primary ? [primary, path.dirname(primary)] : [];
    };
    return {
      id: spec.id,
      group: spec.group,
      label: spec.label,
      defaultAgent: spec.agent || spec.id,
      cliBin: spec.bin || null,
      ...(spec.fmt === 'remote-mcp' ? { format: 'remote-mcp' } : {}),
      ...(spec.supportsAutoConnect === false ? { supportsAutoConnect: false } : {}),
      userPaths,
      projectPaths,
      detectPaths,
    };
  });
}

export function buildStdioArgs({ stdioPath, agentName, dataDir, url }) {
  const args = ['--no-warnings', stdioPath, '--agent', agentName];
  if (dataDir) args.push('--data-dir', dataDir);
  if (url) args.push('--url', url);
  return args;
}

const tomlCmdArgs = (nodePath, stdioArgs) => [
  `command = ${JSON.stringify(nodePath)}`,
  `args = [${stdioArgs.map((a) => JSON.stringify(a)).join(', ')}]`,
];

const NON_JSON_FORMAT_HANDLERS = {
  'toml-codex': {
    uninstall: (cur) => {
      const { content, removed } = removeTomlSection(cur, 'mcp_servers.agent-hub');
      return { changed: removed, nextContent: content, preview: removed ? '- remove [mcp_servers.agent-hub]' : '(not configured)' };
    },
    install: (cur, { nodePath, stdioArgs }) => {
      const body = tomlCmdArgs(nodePath, stdioArgs);
      const nextContent = upsertTomlSection(cur, 'mcp_servers.agent-hub', body);
      return { changed: nextContent !== cur, nextContent, preview: `[mcp_servers.agent-hub]\n${body.join('\n')}` };
    },
  },
  'toml-vibe': {
    uninstall: (cur) => {
      const { content, removed } = removeTomlArrayTable(cur, 'mcp_servers', 'name', 'agent-hub');
      return { changed: removed, nextContent: content, preview: removed ? '- remove [[mcp_servers]] name = "agent-hub"' : '(not configured)' };
    },
    install: (cur, { nodePath, stdioArgs }) => {
      const body = ['name = "agent-hub"', 'transport = "stdio"', ...tomlCmdArgs(nodePath, stdioArgs)];
      const nextContent = upsertTomlArrayTable(cur, 'mcp_servers', 'name', 'agent-hub', body);
      return { changed: nextContent !== cur, nextContent, preview: `[[mcp_servers]]\n${body.join('\n')}` };
    },
  },
  'yaml-goose': {
    uninstall: (cur) => {
      const { content, removed } = removeGooseExtension(cur, 'agent-hub');
      return { changed: removed, nextContent: content, preview: removed ? '- remove extensions.agent-hub' : '(not configured)' };
    },
    install: (cur, spec) => {
      const nextContent = upsertGooseExtension(cur, 'agent-hub', spec);
      return { changed: nextContent !== cur, nextContent, preview: ['extensions:', ...renderGooseExtensionLines('agent-hub', spec, 2)].join('\n') };
    },
  },
  'yaml-continue': {
    uninstall: (_cur, { targetPath }) => ({ changed: true, deleteFile: true, nextContent: '', preview: `- delete ${targetPath}` }),
    install: (cur, { exists, nodePath, stdioArgs }) => {
      const nextContent = renderContinueYaml({ nodePath, stdioArgs });
      return { changed: !exists || nextContent !== cur, nextContent, preview: nextContent.trimEnd() };
    },
  },
  'yaml-hermes': {
    uninstall: (cur) => {
      const r1 = removeHermesMcpServer(cur, 'agent_hub');
      const r2 = removeHermesMcpServer(r1.content, 'agent-hub');
      const removed = r1.removed || r2.removed;
      return { changed: removed, nextContent: r2.content, preview: removed ? '- remove mcp_servers.agent_hub' : '(not configured)' };
    },
    install: (cur, spec) => {
      const nextContent = upsertHermesMcpServer(cur, 'agent_hub', spec);
      return { changed: nextContent !== cur, nextContent, preview: ['mcp_servers:', ...renderHermesMcpLines('agent_hub', spec, 2)].join('\n') };
    },
  },
};

const JSON_ENTRY_BUILDERS = {
  'json-vscode-servers': (command, args) => ({ type: 'stdio', command, args }),
  'json-opencode': (command, args) => ({ type: 'local', command: [command, ...args] }),
  'json-zed': (command, args) => ({ command, args, env: {} }),
  'json-copilot-cli': (command, args) => ({ type: 'local', command, args, tools: ['*'] }),
};

export function computeClientMutation({ targetPath, format, nodePath, stdioArgs, uninstall }) {
  const exists = fs.existsSync(targetPath);
  const current = exists ? fs.readFileSync(targetPath, 'utf8') : '';

  const handler = NON_JSON_FORMAT_HANDLERS[format];
  if (handler) {
    if (uninstall && !exists) return { changed: false, exists, nextContent: current, preview: '(file not found)' };
    const res = uninstall
      ? handler.uninstall(current, { targetPath })
      : handler.install(current, { exists, nodePath, stdioArgs });
    return { exists, ...res };
  }

  const data = readJsonObject(targetPath);
  const containerKey = containerKeyForJsonFormat(format);
  if (uninstall) {
    if (!exists || !data[containerKey] || !hasOwn(data[containerKey], 'agent-hub')) {
      return { changed: false, exists, nextContent: current, preview: '(not configured)' };
    }
    delete data[containerKey]['agent-hub'];
    return { changed: true, exists, nextContent: `${JSON.stringify(data, null, 2)}\n`, preview: `- remove ${containerKey}["agent-hub"]` };
  }

  const entry = (JSON_ENTRY_BUILDERS[format] || ((command, args) => ({ command, args })))(nodePath, stdioArgs);
  if (!data[containerKey] || typeof data[containerKey] !== 'object' || Array.isArray(data[containerKey])) {
    data[containerKey] = {};
  }
  const alreadyMatches =
    data[containerKey]['agent-hub'] && JSON.stringify(data[containerKey]['agent-hub']) === JSON.stringify(entry);
  data[containerKey]['agent-hub'] = entry;
  return {
    changed: !exists || !alreadyMatches,
    exists,
    nextContent: `${JSON.stringify(data, null, 2)}\n`,
    preview: JSON.stringify({ [containerKey]: { 'agent-hub': entry } }, null, 2),
  };
}

function writeFileAtomically(targetPath, content) {
  const tmpPath = `${targetPath}.${process.pid}.${Math.random().toString(16).slice(2, 10)}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    let lastErr = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.renameSync(tmpPath, targetPath);
        return;
      } catch (err) {
        lastErr = err;
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(err?.code)) break;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (attempt + 1));
      }
    }
    throw lastErr;
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      /* ignore cleanup error */
    }
    throw err;
  }
}

function resolveSetupEnv(options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const cwd = options.cwd || process.cwd();
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const scope = options.scope === 'project' ? 'project' : 'user';
  const detectCli = options.detectCli !== undefined ? Boolean(options.detectCli) : !options.homeDir;
  const defs = buildClientDefinitions({ homeDir, cwd, platform, appDataDir: resolveEffectiveAppDataDir(options, homeDir), env });
  return { platform, env, scope, detectCli, defs };
}

function detectClient(def, { scope, projectTargets, detectCli, env, platform }) {
  const detectedBy = [];
  if (def.detectPaths().some((p) => fs.existsSync(p))) detectedBy.push('config');
  if (scope === 'project' && projectTargets.some((t) => fs.existsSync(t.path) || fs.existsSync(path.dirname(t.path)))) {
    detectedBy.push('project');
  }
  if (detectCli && def.cliBin && resolveCommand(def.cliBin, { env, platform })) detectedBy.push(`bin:${def.cliBin}`);
  return { detected: detectedBy.length > 0, detectedBy };
}

export function listSetupClients(options = {}) {
  const { platform, env, scope, detectCli, defs } = resolveSetupEnv(options);
  const clients = defs.map((def, idx) => {
    const userTargets = def.userPaths();
    const projectTargets = def.projectPaths();
    const activeTargets = scope === 'project' ? projectTargets : userTargets;
    const { detected, detectedBy } = detectClient(def, { scope, projectTargets, detectCli, env, platform });
    const configuredPaths = activeTargets.filter((t) => isClientConfigured(t.path, t.format)).map((t) => t.path);
    const format = def.format || (activeTargets[0] || userTargets[0])?.format || 'json-mcpServers';
    const snippet =
      format === 'remote-mcp'
        ? buildChatGptConnectorSnippet({ agent: def.defaultAgent, port: options.port || options.config?.port || 18790 })
        : undefined;

    return {
      id: def.id,
      label: def.label,
      group: def.group,
      defaultAgent: def.defaultAgent,
      cliBin: def.cliBin,
      format,
      path: activeTargets[0]?.path || null,
      supportsProject: projectTargets.length > 0,
      supportsAutoConnect: def.supportsAutoConnect !== false && userTargets.length > 0,
      ...(snippet ? { snippet } : {}),
      detected,
      detectedBy,
      configured: configuredPaths.length > 0,
      configuredPaths,
      restartHint: getClientRestartHint(def.id, def.label),
      everydayRank: getEverydayRank(def.id, idx),
    };
  });

  return {
    scope,
    total: clients.length,
    detected: clients.filter((c) => c.detected).length,
    configuredCount: clients.filter((c) => c.configured).length,
    groups: CLIENT_GROUPS.map((g) => ({ ...g, clients: clients.filter((c) => c.group === g.id) })),
    clients,
  };
}

export function setupClients(options = {}) {
  const { platform, env, scope, detectCli, defs } = resolveSetupEnv(options);
  const dryRun = Boolean(options.dryRun);
  const uninstall = Boolean(options.uninstall);
  const selectAll = Boolean(options.all);
  const explicitAgent = options.agent ? String(options.agent).trim() : '';
  const config = options.config || loadConfig();
  const nodePath = options.nodePath || process.execPath;
  const stdioPath = options.stdioPath || path.join(config.rootDir, 'mcp-stdio.mjs');

  let selectedIds = null;
  const hasExplicit = Array.isArray(options.clients)
    ? options.clients.length > 0
    : Boolean(options.clients && String(options.clients).trim() && String(options.clients).trim().toLowerCase() !== 'all');

  if (hasExplicit) {
    selectedIds = new Set();
    const rawList = Array.isArray(options.clients)
      ? options.clients.map((s) => String(s ?? '').trim()).filter(Boolean)
      : String(options.clients).split(',').map((s) => s.trim()).filter(Boolean);
    for (const item of rawList) {
      const key = resolveSetupClientId(item);
      if (!key) {
        throw new Error(
          `Unknown client "${item}". Supported (${SUPPORTED_SETUP_CLIENTS.length}): ${SUPPORTED_SETUP_CLIENTS.join(', ')}`,
        );
      }
      selectedIds.add(key);
    }
  }

  const results = [];
  for (const def of defs) {
    const targets = scope === 'project' ? def.projectPaths() : def.userPaths();
    const agent = explicitAgent || def.defaultAgent;
    const baseRes = { client: def.id, label: def.label, agent, path: null, format: null, backup: null, preview: '' };

    if (selectedIds) {
      if (!selectedIds.has(def.id)) continue;
      if (def.format === 'remote-mcp' || def.supportsAutoConnect === false) {
        results.push({
          ...baseRes,
          format: def.format || 'remote-mcp',
          supportsAutoConnect: false,
          status: 'skipped',
          reason:
            `${def.label} requires a manual HTTPS Remote MCP connector (ChatGPT Settings -> Connectors -> Developer Mode). ` +
            `Run \`agent-hub mcp-config --client ${def.id}\` or open Settings -> Remote Access.`,
          preview: buildChatGptConnectorSnippet({ agent, port: options.port || config?.port || 18790 }),
        });
        continue;
      }
      if (targets.length === 0) {
        results.push({ ...baseRes, status: 'skipped', reason: `${def.label} only supports --scope user` });
        continue;
      }
    } else if (targets.length === 0 || (!selectAll && !detectClient(def, { scope, projectTargets: targets, detectCli, env, platform }).detected)) {
      continue;
    }

    const stdioArgs = buildStdioArgs({ stdioPath, agentName: agent, dataDir: options.explicitDataDir || '', url: options.explicitUrl || '' });
    for (const t of targets) {
      try {
        const mut = computeClientMutation({ targetPath: t.path, format: t.format, nodePath, stdioArgs, uninstall });
        let status;
        let backup = null;
        if (!mut.changed) {
          status = 'unchanged';
        } else if (dryRun) {
          status = uninstall ? 'would_remove' : mut.exists ? 'would_update' : 'would_create';
        } else if (mut.deleteFile) {
          if (mut.exists) {
            backup = backupFile(t.path);
            fs.unlinkSync(t.path);
          }
          status = 'removed';
        } else {
          fs.mkdirSync(path.dirname(t.path), { recursive: true });
          if (mut.exists) backup = backupFile(t.path);
          writeFileAtomically(t.path, mut.nextContent);
          status = uninstall ? 'removed' : mut.exists ? 'updated' : 'created';
        }
        const suffix = t.legacy ? ' (legacy)' : t.variant ? ` (${t.variant})` : '';
        results.push({ ...baseRes, label: `${def.label}${suffix}`, path: t.path, format: t.format, status, backup, preview: mut.preview });
      } catch (err) {
        results.push({ ...baseRes, path: t.path, format: t.format, status: 'error', error: err.message });
      }
    }
  }

  return { ok: results.every((r) => r.status !== 'error'), action: uninstall ? 'uninstall' : 'install', scope, dry_run: dryRun, results };
}

// ---------------------------------------------------------------------------
// Auto-Push Open-Session Hooks Installer (Claude Code, Antigravity & Cursor)
// ---------------------------------------------------------------------------

export const SUPPORTED_HOOK_CLIENTS = Object.freeze(['claude-code', 'antigravity', 'cursor']);

const HOOK_CLIENT_ALIASES = Object.freeze({
  claude: 'claude-code',
  'claude-code': 'claude-code',
  claudecode: 'claude-code',
  antigravity: 'antigravity',
  agy: 'antigravity',
  cursor: 'cursor',
  'cursor-ide': 'cursor',
});

export function resolveHooksClientId(raw) {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  return key && hasOwn(HOOK_CLIENT_ALIASES, key) ? HOOK_CLIENT_ALIASES[key] : null;
}

const normalizePosixPath = (p) => path.resolve(String(p || '')).replace(/\\/g, '/');

function isHubHookCommand(entry, subcmds, requireTypeCmd = true, extraRe = null) {
  if (!entry || typeof entry !== 'object') return false;
  if (requireTypeCmd && entry.type !== 'command') return false;
  const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
  const cmdStr = `${String(entry.command || '')} ${args.join(' ')}`;
  const hasSub = subcmds.some((s) => args.includes(s) || new RegExp(`\\b${s}\\b`).test(cmdStr));
  return hasSub && (/cli\.mjs|agent-hub/i.test(cmdStr) || Boolean(extraRe && extraRe.test(cmdStr)));
}

const HOOK_MATCHERS = {
  'claude-code': (e) =>
    Boolean(e && typeof e === 'object') &&
    ((e.type === 'http' && typeof e.url === 'string' && /\/api\/hooks\/claude(?:\?|$)/i.test(e.url)) ||
      isHubHookCommand(e, ['hook-watch', 'hook-check'])),
  antigravity: (e) =>
    Boolean(e && typeof e === 'object') &&
    ((e.type === 'http' && typeof e.url === 'string' && /\/api\/hooks\/antigravity(?:\?|$)/i.test(e.url)) ||
      isHubHookCommand(e, ['hook-check'], true, /--client=antigravity/i)),
  cursor: (e) => isHubHookCommand(e, ['hook-cursor-pretool'], false),
};

const HOOK_MANAGED_EVENTS = {
  'claude-code': ['PreToolUse', 'UserPromptSubmit', 'PostToolUse', 'Stop', 'SessionStart'],
  antigravity: ['PreInvocation', 'Stop'],
  cursor: ['preToolUse', 'PreToolUse'],
};

function filterEventRules(rules, predicate) {
  if (!Array.isArray(rules)) return { kept: [], matched: [] };
  const kept = [];
  const matched = [];
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') {
      kept.push(rule);
    } else if (Array.isArray(rule.hooks)) {
      const remaining = [];
      for (const h of rule.hooks) (predicate(h) ? matched : remaining).push(h);
      if (remaining.length > 0) kept.push({ ...rule, hooks: remaining });
    } else {
      (predicate(rule) ? matched : kept).push(rule);
    }
  }
  return { kept, matched };
}

function resolveHooksPaths({ homeDir = os.homedir() } = {}) {
  const home = homeDir || os.homedir();
  return {
    'claude-code': path.join(home, '.claude', 'settings.json'),
    antigravity: path.join(home, '.gemini', 'config', 'hooks.json'),
    cursor: path.join(home, '.cursor', 'hooks.json'),
  };
}

function inspectHookEvents(filePath, client) {
  const events = [];
  let includeAsyncRewake = false;
  try {
    const hooks = readJsonObject(filePath)?.hooks;
    const map = hooks && typeof hooks === 'object' ? hooks : {};
    for (const ev of HOOK_MANAGED_EVENTS[client]) {
      const { matched } = filterEventRules(map[ev], HOOK_MATCHERS[client]);
      if (matched.length === 0) continue;
      const outEv = client === 'cursor' ? 'preToolUse' : ev;
      if (!events.includes(outEv)) events.push(outEv);
      if (client === 'claude-code' && ev === 'SessionStart' && matched.some((h) => h.asyncRewake === true)) {
        includeAsyncRewake = true;
      }
    }
  } catch {
    return { events: [], includeAsyncRewake: false };
  }
  return { events, includeAsyncRewake };
}

export function getHooksStatus({ hubUrl = '', cliPath = '', homeDir = os.homedir() } = {}) {
  const paths = resolveHooksPaths({ homeDir });
  const claude = inspectHookEvents(paths['claude-code'], 'claude-code');
  const agy = inspectHookEvents(paths.antigravity, 'antigravity');
  const cursor = inspectHookEvents(paths.cursor, 'cursor');
  const cursorInstalled = cursor.events.includes('preToolUse');

  return {
    ok: true,
    hub_url: hubUrl || undefined,
    cli_path: cliPath || undefined,
    clients: {
      'claude-code': {
        installed: ['PreToolUse', 'UserPromptSubmit', 'PostToolUse', 'Stop'].some((e) => claude.events.includes(e)),
        leaseGuardInstalled: claude.events.includes('PreToolUse'),
        path: paths['claude-code'],
        includeAsyncRewake: claude.includeAsyncRewake,
        events: claude.events,
      },
      antigravity: {
        installed: agy.events.includes('PreInvocation') || agy.events.includes('Stop'),
        path: paths.antigravity,
        events: agy.events,
      },
      cursor: {
        id: 'cursor',
        name: 'Cursor',
        configPath: paths.cursor,
        path: paths.cursor,
        installed: cursorInstalled,
        leaseGuardInstalled: cursorInstalled,
        exists: fs.existsSync(paths.cursor),
        events: cursor.events,
      },
    },
  };
}

export function applyHooksConfig({
  client,
  action = 'install',
  hubUrl = 'http://127.0.0.1:18790',
  cliPath = '',
  homeDir = os.homedir(),
  includeAsyncRewake = true,
  nodePath = process.execPath,
  agent = '',
} = {}) {
  const canonicalClient = resolveHooksClientId(client);
  if (!canonicalClient) {
    throw new Error(`Unsupported hooks client '${client}'. Supported: ${SUPPORTED_HOOK_CLIENTS.join(', ')}`);
  }
  const cleanAction = String(action || 'install').trim().toLowerCase();
  const isUninstall = cleanAction === 'uninstall' || cleanAction === 'remove';
  if (!isUninstall && cleanAction !== 'install') {
    throw new Error(`Unsupported hooks action '${action}' (expected 'install' or 'uninstall')`);
  }

  const baseUrl = stripTrailingSlashes(hubUrl || 'http://127.0.0.1:18790');
  const resolvedCliPath = normalizePosixPath(cliPath || path.join(loadConfig().rootDir, 'cli.mjs'));
  const targetPath = resolveHooksPaths({ homeDir })[canonicalClient];

  let exists = true;
  let currentRaw = '';
  try {
    currentRaw = fs.readFileSync(targetPath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') exists = false;
    else throw err;
  }
  const data = exists ? parseJsonObjectRaw(currentRaw, targetPath) : {};
  if (!data.hooks || typeof data.hooks !== 'object' || Array.isArray(data.hooks)) data.hooks = {};
  if (canonicalClient === 'cursor' && data.version === undefined) data.version = 1;

  for (const ev of HOOK_MANAGED_EVENTS[canonicalClient]) {
    const { kept } = filterEventRules(data.hooks[ev], HOOK_MATCHERS[canonicalClient]);
    if (kept.length > 0) data.hooks[ev] = kept;
    else delete data.hooks[ev];
  }

  if (!isUninstall) {
    const cleanAgent = cleanAgentName(agent);
    const pushRule = (ev, rule) => {
      data.hooks[ev] = [...(data.hooks[ev] || []), rule];
    };
    if (canonicalClient === 'claude-code') {
      const url = cleanAgent
        ? `${baseUrl}/api/hooks/claude?agent=${encodeURIComponent(cleanAgent)}`
        : `${baseUrl}/api/hooks/claude`;
      const httpHook = { type: 'http', url, timeout: 2 };
      pushRule('PreToolUse', { matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks: [{ ...httpHook }] });
      pushRule('UserPromptSubmit', { hooks: [{ ...httpHook }] });
      pushRule('PostToolUse', { matcher: '*', hooks: [{ ...httpHook }] });
      pushRule('Stop', { hooks: [{ ...httpHook }] });
      if (includeAsyncRewake !== false) {
        pushRule('SessionStart', {
          hooks: [{
            type: 'command',
            command: nodePath || process.execPath,
            args: ['--no-warnings', resolvedCliPath, 'hook-watch', `--agent=${cleanAgent || 'claude'}`, `--url=${baseUrl}`],
            asyncRewake: true,
            timeout: 580,
          }],
        });
      }
    } else if (canonicalClient === 'antigravity') {
      for (const ev of HOOK_MANAGED_EVENTS.antigravity) {
        const args = [
          '--no-warnings', resolvedCliPath, 'hook-check', '--client=antigravity', `--event=${ev}`, `--url=${baseUrl}`,
          ...(cleanAgent ? [`--agent=${cleanAgent}`] : []),
        ];
        pushRule(ev, { hooks: [{ type: 'command', command: nodePath || process.execPath, args, timeout: 5 }] });
      }
    } else {
      pushRule('preToolUse', {
        command: `node "${resolvedCliPath}" hook-cursor-pretool --url ${baseUrl} --agent ${cleanAgent || 'cursor'}`,
        matcher: 'Write|Edit|StrReplace|MultiEdit|Delete|NotebookEdit',
        timeout: 5,
      });
    }
  }

  if (isUninstall && Object.keys(data.hooks).length === 0) delete data.hooks;

  const nextContent = `${JSON.stringify(data, null, 2)}\n`;
  const changed = !exists ? !isUninstall : nextContent !== currentRaw;
  let backup = null;
  if (changed) {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    if (exists) backup = backupFile(targetPath);
    writeFileAtomically(targetPath, nextContent);
  }

  const status = getHooksStatus({ hubUrl: baseUrl, cliPath: resolvedCliPath, homeDir });
  return {
    ok: true,
    client: canonicalClient,
    action: isUninstall ? 'uninstall' : 'install',
    installed: !isUninstall,
    leaseGuardInstalled: canonicalClient === 'claude-code' || canonicalClient === 'cursor' ? !isUninstall : false,
    includeAsyncRewake: canonicalClient === 'claude-code' ? !isUninstall && includeAsyncRewake !== false : false,
    path: targetPath,
    backup,
    changed,
    clients: status.clients,
  };
}
