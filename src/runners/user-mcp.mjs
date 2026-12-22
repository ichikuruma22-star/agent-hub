// Read the user's own MCP server configs (without connecting) so managed agents stay isolated
// from other Agent Hub servers unless explicitly inherited.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function homeOf(env = process.env) {
  return env.USERPROFILE || env.HOME || os.homedir();
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

/** True when an MCP entry targets an Agent Hub (by name, mcp-stdio.mjs, or hub port). */
export function isHubEntry(name, entry = {}, { hubPort = null } = {}) {
  if (/agent[-_ ]?hub/i.test(String(name || ''))) return true;
  const cmdArr = Array.isArray(entry.command) ? entry.command : [entry.command];
  const argv = [...cmdArr, ...(Array.isArray(entry.args) ? entry.args : [])].filter(Boolean).map(String);
  if (argv.some((a) => /(^|[\\/])mcp-stdio\.mjs$/i.test(a))) return true;
  const url = entry.url || entry.serverUrl || entry.httpUrl;
  const portRe = hubPort && Number(hubPort) > 0 ? new RegExp(`://[^/]*:(?:1879\\d|${Number(hubPort)})(/|$)`) : /:\/\/[^/]*:1879\d(\/|$)/;
  return Boolean((url && portRe.test(String(url))) || (argv.some((a) => /^--url$/.test(a)) && argv.some((a) => portRe.test(a))));
}

/** Short, secret-free description of an entry: transport plus program name or host. */
export function describeEntry(entry = {}) {
  const url = entry.url || entry.serverUrl || entry.httpUrl;
  if (url) { try { return `${entry.type || 'http'} ${new URL(url).host}`; } catch { return entry.type || 'http'; } }
  const cmd = Array.isArray(entry.command) ? entry.command[0] : entry.command;
  return cmd ? `stdio ${path.basename(String(cmd))}` : entry.type || 'unknown';
}

function folderChain(cwd) {
  const out = [];
  for (let dir = path.resolve(cwd); ; ) {
    out.push(dir);
    const up = path.dirname(dir);
    if (up === dir) return out;
    dir = up;
  }
}

export function claudeConfigFile(env = process.env) {
  return path.join(env.CLAUDE_CONFIG_DIR || homeOf(env), '.claude.json');
}

/** [{ name, scope: user|local|project, entry, enabled, hub }] for Claude Code started in `cwd`. */
export function readClaudeMcp(env = process.env, cwd = null, opts = {}) {
  const out = [];
  const add = (name, scope, entry) => out.push({ name, scope, entry, enabled: true, hub: isHubEntry(name, entry, opts) });
  const j = readJson(claudeConfigFile(env));
  for (const [name, e] of Object.entries(j?.mcpServers || {})) add(name, 'user', e);
  if (cwd) {
    const chain = folderChain(cwd);
    const keys = new Set(chain.map((d) => d.replace(/\\/g, '/').toLowerCase()));
    for (const [k, p] of Object.entries(j?.projects || {})) {
      if (keys.has(k.replace(/\\/g, '/').toLowerCase())) for (const [name, e] of Object.entries(p?.mcpServers || {})) add(name, 'local', e);
    }
    for (const dir of chain) {
      for (const [name, e] of Object.entries(readJson(path.join(dir, '.mcp.json'))?.mcpServers || {})) add(name, 'project', e);
    }
  }
  return out;
}

export function codexConfigFile(env = process.env) {
  return path.join(env.CODEX_HOME || path.join(homeOf(env), '.codex'), 'config.toml');
}

function stripTomlComment(line) {
  let q = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q === '"') { if (ch === '\\') i += 1; else if (ch === '"') q = ''; }
    else if (q === "'") { if (ch === "'") q = ''; }
    else if (ch === '"' || ch === "'") q = ch;
    else if (ch === '#') return line.slice(0, i);
  }
  return line;
}

function tomlValue(raw) {
  const v = stripTomlComment(String(raw)).trim();
  if (v.startsWith("'")) { const end = v.indexOf("'", 1); return end > 0 ? v.slice(1, end) : v.slice(1); }
  if (v.startsWith('"')) { try { return JSON.parse(v.slice(0, v.lastIndexOf('"') + 1)); } catch { return v.slice(1, -1); } }
  return v;
}

function parseCodexToml(text, scope = 'user', opts = {}) {
  const out = [];
  const header = /^\s*\[mcp_servers\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\](?:\s*(?:#.*)?)?$/gm;
  for (let m; (m = header.exec(text)) !== null; ) {
    const name = m[1] || m[2] || m[3];
    const rest = text.slice(header.lastIndex);
    const next = rest.search(/^\s*\[/m);
    const body = next >= 0 ? rest.slice(0, next) : rest;
    const entry = {};
    for (const key of ['command', 'url']) {
      const hit = body.match(new RegExp(`^\\s*${key}\\s*=\\s*(.+)$`, 'm'));
      if (hit) entry[key] = tomlValue(hit[1]);
    }
    const args = body.match(/^\s*args\s*=\s*\[([\s\S]*?)\]/m);
    if (args) entry.args = [...args[1].matchAll(/'[^']*'|"(?:[^"\\]|\\.)*"/g)].map((a) => tomlValue(a[0]));
    const en = body.match(/^\s*enabled\s*=\s*(.+)$/m);
    const enabled = !(en && /^false\b/i.test(stripTomlComment(en[1]).trim()));
    out.push({ name, scope, entry, enabled, hub: isHubEntry(name, entry, opts), bare: /^[A-Za-z0-9_-]+$/.test(name) });
  }
  return out;
}

/** [{ name, scope: 'user'|'project', entry: {command,args,url}, enabled, hub, bare }] from Codex's config.toml. */
export function readCodexMcp(env = process.env, cwd = null, opts = {}) {
  const byName = new Map();
  const files = [{ file: codexConfigFile(env), scope: 'user' }, ...(cwd ? [{ file: path.join(path.resolve(cwd), '.codex', 'config.toml'), scope: 'project' }] : [])];
  for (const { file, scope } of files) {
    try { for (const item of parseCodexToml(fs.readFileSync(file, 'utf8'), scope, opts)) byName.set(item.name, item); } catch { /* missing */ }
  }
  return [...byName.values()];
}

export function agyConfigFiles(env = process.env) {
  const g = path.join(homeOf(env), '.gemini');
  return [path.join(g, 'config', 'mcp_config.json'), path.join(g, 'antigravity', 'mcp_config.json')];
}

function readJsonMcpFiles(files, opts, { pickMap = (j) => j?.mcpServers, firstWins = false, requireObject = true, isEnabled } = {}) {
  const byName = new Map();
  for (const { file, scope } of files) {
    const map = pickMap(readJson(file));
    if (!map || typeof map !== 'object') continue;
    for (const [name, e] of Object.entries(map)) {
      if ((requireObject && (!e || typeof e !== 'object')) || (firstWins && byName.has(name))) continue;
      byName.set(name, { name, scope, entry: e, enabled: isEnabled(e), hub: isHubEntry(name, e, opts) });
    }
  }
  return [...byName.values()];
}

export function readAgyMcp(env = process.env, cwd = null, opts = {}) {
  const files = [
    ...(cwd ? [{ file: path.join(path.resolve(cwd), '.agents', 'mcp_config.json'), scope: 'project' }] : []),
    ...agyConfigFiles(env).map((file) => ({ file, scope: 'user' })),
  ];
  return readJsonMcpFiles(files, opts, { firstWins: true, requireObject: false, isEnabled: (e) => !e?.disabled });
}

export function readAgyServerMap(env = process.env, cwd = null) {
  const merged = {};
  for (const f of [...agyConfigFiles(env)].reverse()) Object.assign(merged, readJson(f)?.mcpServers || {});
  if (cwd) Object.assign(merged, readJson(path.join(path.resolve(cwd), '.agents', 'mcp_config.json'))?.mcpServers || {});
  return merged;
}

export function openCodeConfigFiles(env = process.env, cwd = null) {
  const xdg = env.XDG_CONFIG_HOME || path.join(homeOf(env), '.config');
  return [{ file: path.join(xdg, 'opencode', 'opencode.json'), scope: 'user' }, ...(cwd ? [{ file: path.join(path.resolve(cwd), 'opencode.json'), scope: 'project' }] : [])];
}

export function readOpenCodeMcp(env = process.env, cwd = null, opts = {}) {
  return readJsonMcpFiles(openCodeConfigFiles(env, cwd), opts, { pickMap: (j) => j?.mcp || j?.mcpServers, isEnabled: (e) => e.enabled !== false && e.disabled !== true });
}

export function readGeminiCliMcp(env = process.env, cwd = null, opts = {}) {
  const files = [
    { file: path.join(homeOf(env), '.gemini', 'settings.json'), scope: 'user' },
    ...(cwd ? [{ file: path.join(path.resolve(cwd), '.gemini', 'settings.json'), scope: 'project' }] : []),
  ];
  return readJsonMcpFiles(files, opts, { isEnabled: (e) => e.disabled !== true && e.enabled !== false });
}

const toNameValueList = (obj) =>
  obj && typeof obj === 'object' && !Array.isArray(obj) ? Object.entries(obj).map(([k, v]) => ({ name: String(k), value: String(v ?? '') })) : [];

function toAcpMcpServer(name, entry) {
  if (!entry || typeof entry !== 'object') return null;
  const url = entry.url || entry.serverUrl || entry.httpUrl;
  if (url) return { name, type: entry.type === 'sse' ? 'sse' : 'http', url: String(url), headers: toNameValueList(entry.headers) };
  const env = toNameValueList(entry.env || entry.environment);
  if (Array.isArray(entry.command) && entry.command.length) return { name, command: String(entry.command[0]), args: entry.command.slice(1).map(String), env };
  if (typeof entry.command === 'string' && entry.command.trim()) return { name, command: entry.command.trim(), args: Array.isArray(entry.args) ? entry.args.map(String) : [], env };
  return null;
}

const MCP_READERS = { claude: readClaudeMcp, codex: readCodexMcp, antigravity: readAgyMcp, 'gemini-cli': readGeminiCliMcp, opencode: readOpenCodeMcp };

export function readUserMcp(provider, env = process.env, cwd = null, opts = {}) {
  if (MCP_READERS[provider]) return MCP_READERS[provider](env, cwd, opts);
  if (provider === 'acp') return String(opts?.preset || '').toLowerCase() === 'gemini-cli' ? readGeminiCliMcp(env, cwd, opts) : readOpenCodeMcp(env, cwd, opts);
  return [];
}

/** Decide which user MCP servers a managed agent gets (inherit false => hub only; true => all non-hub). */
export function planUserMcp(provider, { inherit = false, hubTools = true, env = process.env, cwd = null, preset = '', hubPort = null } = {}) {
  const opts = { hubPort, preset };
  const plan = {
    provider, inherit: Boolean(inherit), loads: [], off: [], warnings: [], notes: [],
    error: null, claudeShadow: [], codexDisable: [], agyKeep: {}, acpServers: [], suppressedNonHub: [],
  };
  if (provider === 'claude') {
    const taken = new Set(hubTools ? ['agent-hub'] : []);
    for (const u of readClaudeMcp(env, cwd, opts)) {
      if (!inherit) {
        plan.off.push(`${u.name} (${u.scope}${u.hub ? '; Agent Hub entry' : ''})`);
        if (!u.hub) plan.suppressedNonHub.push(u.name);
      } else if (!u.hub) {
        plan.loads.push(`${u.name} (${u.scope})`);
      } else if (taken.has(u.name)) {
        plan.off.push(`${u.name} (${u.scope}; replaced by this hub)`);
      } else {
        taken.add(u.name);
        plan.claudeShadow.push(u.name);
        plan.off.push(`${u.name} (${u.scope}; Agent Hub entry, switched off)`);
      }
    }
    if (hubTools) plan.loads.unshift('agent-hub (this hub)');
    plan.notes.push(inherit ? 'claude.ai connectors and plugin MCP servers also load, as in the CLI; the agent card lists what actually connected' : 'Loads only the servers that Agent Hub passes to it (--strict-mcp-config)');
  } else if (provider === 'codex') {
    const user = readCodexMcp(env, cwd, opts).filter((u) => u.enabled);
    const drop = inherit ? user.filter((u) => u.hub) : user;
    const stuck = drop.filter((u) => !u.bare);
    const stuckHub = stuck.filter((u) => u.hub);
    if (stuckHub.length) plan.error = `Codex MCP server ${stuckHub.map((u) => `"${u.name}"`).join(', ')} points at an Agent Hub and cannot be switched off for this agent (its name is not a bare TOML key). Rename it in ~/.codex/config.toml (letters, digits, - and _ only).`;
    else if (stuck.length) plan.warnings.push(`These Codex MCP servers cannot be switched off for this agent (name is not a bare TOML key) and will load: ${stuck.map((u) => u.name).join(', ')}`);
    plan.codexDisable = drop.filter((u) => u.bare).map((u) => u.name);
    if (hubTools) plan.loads.push('agent_hub_runner (this hub)');
    for (const u of user) {
      if (plan.codexDisable.includes(u.name)) {
        plan.off.push(u.hub ? `${u.name} (Agent Hub entry)` : u.name);
        if (!u.hub) plan.suppressedNonHub.push(u.name);
      } else {
        plan.loads.push(u.name);
      }
    }
  } else if (provider === 'antigravity') {
    for (const [name, e] of Object.entries(readAgyServerMap(env, cwd))) {
      const hub = isHubEntry(name, e, opts);
      if (inherit && !hub && !e?.disabled) {
        plan.agyKeep[name] = e;
        plan.loads.push(name);
      } else {
        plan.off.push(hub ? `${name} (Agent Hub entry)` : name);
        if (!inherit && !hub && !e?.disabled) plan.suppressedNonHub.push(name);
      }
    }
    if (hubTools) plan.loads.unshift('agent-hub (this hub)');
    plan.notes.push('own home folder: this agent keeps its own agy history and knowledge, apart from the agy app');
  } else if (provider === 'acp' || provider === 'omp') {
    if (hubTools) plan.loads.push('agent-hub (this hub)');
    for (const u of provider === 'acp' ? readUserMcp('acp', env, cwd, opts).filter((x) => x.enabled) : []) {
      if (inherit && !u.hub) {
        const acpSpec = toAcpMcpServer(u.name, u.entry);
        if (acpSpec) { plan.acpServers.push(acpSpec); plan.loads.push(`${u.name} (${u.scope})`); }
        else plan.off.push(`${u.name} (unsupported ACP format)`);
      } else {
        plan.off.push(u.hub ? `${u.name} (Agent Hub entry)` : `${u.name} (${u.scope})`);
        if (!inherit && !u.hub) plan.suppressedNonHub.push(u.name);
      }
    }
    plan.notes.push(inherit ? 'ACP session/new passes agent-hub plus your non-hub MCP servers' : 'ACP session/new passes this hub server only; enable Inherit user MCP to forward your installed MCP servers');
  } else if (provider === 'openai-compat') {
    if (hubTools) { plan.loads.push('agent-hub (in-process MCP)'); plan.notes.push('in-process Agent Hub MCP tool loop (zero HTTP hop, bound to this agent)'); }
    else plan.notes.push('chat-only mode (hub tools disabled)');
  } else if (provider === 'codebuddy' && hubTools) {
    plan.loads.push('agent-hub (this hub)');
    plan.notes.push('--mcp-config passed directly to CodeBuddy CLI');
  }
  if (!inherit && plan.suppressedNonHub.length > 0) {
    const sample = plan.suppressedNonHub.slice(0, 4).join(', ');
    const more = plan.suppressedNonHub.length > 4 ? ` +${plan.suppressedNonHub.length - 4} more` : '';
    plan.notes.push(`Installed user MCP servers are off (${sample}${more}). Enable "Inherit user MCP" to allow this agent to use them.`);
  }
  return plan;
}
