// Pure composer slash-command registry, parser, and autocomplete matcher.
const cmd = (name, args, desc, flags = '') => {
  const entry = { name, usage: args ? `/${name} ${args}` : `/${name}`, desc };
  if (flags.includes('z')) entry.zeroArg = true;
  if (flags.includes('d')) entry.devOnly = true;
  if (flags.includes('a')) entry.alias = true; // works, but stays out of the full list
  if (flags.includes('o')) entry.ownerOnly = true;
  return entry;
};

export const SLASH_COMMANDS = [
  cmd('add', '@agent', 'Add an AI to this room', 'o'),
  cmd('invite', '@agent', 'Same as /add', 'ao'),
  cmd('kick', '@agent', 'Remove an AI from this room and stop its run here', 'o'),
  cmd('remove', '@agent', 'Same as /kick', 'ao'),
  cmd('members', '', 'Show who is in this room', 'z'),
  cmd('workflows', '', 'Run a workflow with several agents', 'zo'),
  cmd('model', '[@agent] <model-id>', 'Change an agent’s model (or "default")', 'o'),
  cmd('effort', '[@agent] <low|medium|high|xhigh|ultra|max>', 'Change reasoning effort', 'do'),
  cmd('speed', '[@agent] <standard|fast>', 'Switch between standard and fast', 'do'),
  cmd('context', '[@agent] <default|1m>', 'Switch between the default and the 1M context window', 'do'),
  cmd('mode', '[@agent] <ask|auto-safe|auto-edits|auto|plan|read-only>', 'Change what it may do without asking', 'do'),
  cmd('compare', '[--blind] @a @b [@c] <prompt>', 'Run the same prompt on 2+ agents side by side', 'o'),
  cmd('blind', '@a @b [@c] <prompt>', 'Ask 2+ AIs; their answers stay hidden until all are in'),
  cmd('diff', '', 'Open Git Diff', 'zdo'),
  cmd('terminal', '', 'Open or close the terminal', 'zdo'),
  cmd('compact', '[@agent]', 'Shorten an agent’s context to save tokens', 'do'),
  cmd('rewind', '', 'Go back to an earlier turn', 'zdo'),
  cmd('fork', '[room-name]', 'Copy this room up to the latest turn', 'do'),
  cmd('automations', '', 'Open Routines', 'zdo'),
  cmd('skills', '', 'Browse and edit skills', 'zdo'),
  cmd('new', '[@agent]', 'Start a new session for an agent', 'o'),
  cmd('stop', '[@agent|all]', 'Stop an agent (/stop all stops everyone)', 'o'),
  cmd('ram', '', 'Open RAM Guard', 'zo'),
  cmd('inspect', '[@agent]', 'Show an agent’s details', 'd'),
  cmd('board', '', 'Open the Board', 'zd'),
  cmd('secrets', '', 'Open shared secrets', 'zdo'),
  cmd('worktrees', '', 'Open worktrees', 'zdo'),
  cmd('usage', '', 'Show tokens and spend', 'zd'),
  cmd('claim', '<target>', 'Claim a file or task', 'd'),
  cmd('memory', '[note]', 'Save a note for this room, or open Memory'),
  cmd('keys', '', 'Show keyboard shortcuts', 'z'),
  cmd('about', '', 'About Agent Hub and this system', 'z'),
  cmd('feedback', '', 'Report a bug or suggest a feature', 'z'),
  cmd('version', '', 'Same as /about', 'za'),
  cmd('help', '', 'List all commands', 'z'),
];

const CMD_BY_NAME = new Map(SLASH_COMMANDS.map((c) => [c.name, c]));
// /handoff has a parser of its own and is not in the list above.
export const isOwnerCommand = (name) => name === 'handoff' || Boolean(CMD_BY_NAME.get(name)?.ownerOnly);
// Only the owner saves notes, so a teammate's /memory just opens the list.
const TEAMMATE_MEMORY = cmd('memory', '', 'Open Memory', 'z');
const ROOM_MEMBER_CMDS = new Set(['add', 'invite', 'kick', 'remove']);
const cleanHandle = (tok) => String(tok || '').replace(/^@/, '').toLowerCase().replace(/[^a-z0-9_-]/g, '');
const skillSlug = (s) => String(s?.id || s?.slug || s?.name || '').trim();
const mkSpec = (suggest, extra = [], opts = {}) => ({
  suggest,
  valid: new Set([...suggest, ...extra]),
  hint: opts.hint || (suggest.length === 2 ? `Use ${suggest.join(' or ')}.` : `Try: ${suggest.join(', ')}.`),
  ...opts,
});

const VALUE_SPECS = {
  effort: mkSpec(['low', 'medium', 'high', 'xhigh', 'ultra', 'max', 'minimal', 'default'], [''], {
    hint: 'Try: low, medium, high, xhigh, max, default.',
    norm: (v) => (v === 'default' ? '' : v),
  }),
  speed: mkSpec(['standard', 'fast']),
  context: mkSpec(['default', '1m']),
  mode: mkSpec(['ask', 'auto-safe', 'auto-edits', 'auto', 'plan', 'read-only'], ['auto_safe', 'yolo'], {
    field: 'approvalMode',
    norm: (v) => (v === 'auto-safe' ? 'auto_safe' : v),
  }),
};

export function matchSlashCommands(rawInput, { skills = [], simpleMode = false, teammate = false } = {}) {
  const text = String(rawInput || '');
  if (!text.startsWith('/') || text.includes('\n')) return [];
  const rest = text.slice(1);
  if (!/\s/.test(rest)) {
    const q = rest.toLowerCase();
    const builtIn = SLASH_COMMANDS
      .filter((c) => (!simpleMode || !c.devOnly) && (!teammate || !c.ownerOnly) && c.name.startsWith(q) && (q || !c.alias))
      .map((c) => (teammate && c.name === 'memory' ? TEAMMATE_MEMORY : c))
      .map((c) => ({
        insert: c.zeroArg ? `/${c.name}` : `/${c.name} `,
        title: `/${c.name}`, hint: c.desc, usage: c.usage, zeroArg: Boolean(c.zeroArg),
      }));
    const skillHits = (Array.isArray(skills) ? skills : [])
      .filter((s) => {
        const slug = skillSlug(s).toLowerCase();
        return slug && !CMD_BY_NAME.has(slug) && (slug.startsWith(q) || String(s?.name || '').toLowerCase().includes(q));
      })
      .slice(0, teammate ? Infinity : 6) // a teammate has no Skills page to find the others on
      .map((s) => {
        const slug = skillSlug(s);
        return {
          insert: `/${slug} `, title: `/${slug}`, usage: `/${slug} [args]`,
          hint: s.description ? `Skill · ${s.description}` : 'Skill', zeroArg: false, isSkill: true, skill: s,
        };
      });
    return [...builtIn, ...skillHits];
  }
  const parts = rest.split(/\s+/);
  const name = parts[0].toLowerCase();
  if (name === 'compare' && parts.length === 2 && parts[1].startsWith('-')) {
    return '--blind'.startsWith(parts[1].toLowerCase())
      ? [{ insert: '/compare --blind ', title: '/compare --blind', hint: CMD_BY_NAME.get('blind').desc, usage: '/compare --blind @a @b [@c] <prompt>' }]
      : [];
  }
  const options = teammate ? null : VALUE_SPECS[name]?.suggest;
  const hasAgent = parts.length >= 2 && parts[1].startsWith('@');
  const valIdx = hasAgent ? 2 : 1;
  if (!options || parts.length > valIdx + 1) return [];
  const prefix = (parts[valIdx] || '').toLowerCase();
  const lead = hasAgent ? `/${name} ${parts[1]} ` : `/${name} `;
  return options
    .filter((v) => v.startsWith(prefix))
    .map((v) => ({ insert: `${lead}${v}`, title: `${lead}${v}`, hint: `Set ${name} to ${v}`, usage: `${lead}${v}` }));
}

export function parseSlashCommand(rawInput, { defaultAgentId = null, managedIds = [] } = {}) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed.startsWith('/') || trimmed.includes('\n') || /^\/[a-z0-9_-]+\//i.test(trimmed)) return null;
  const match = /^\/([a-z]+)(?:\s+(.*))?$/i.exec(trimmed);
  const command = match?.[1].toLowerCase();
  const def = command ? CMD_BY_NAME.get(command) : null;
  if (!def) return null;

  const rawArgs = (match[2] || '').trim();
  const tokens = rawArgs ? rawArgs.split(/\s+/) : [];
  if (def.zeroArg) return { command, agentId: null, value: '', args: rawArgs };

  if (ROOM_MEMBER_CMDS.has(command)) {
    const targetId = cleanHandle(tokens[0]);
    return targetId ? { command, agentId: targetId, value: targetId, args: rawArgs } : { command, error: `Usage: /${command} @agent` };
  }
  if (command === 'fork' || command === 'claim' || command === 'memory') {
    return !rawArgs && command === 'claim'
      ? { command, error: `Usage: /${command} <text>` }
      : { command, agentId: null, value: rawArgs, args: rawArgs };
  }
  if (command === 'compare' || command === 'blind') {
    let blind = command === 'blind';
    const agents = [];
    let i = 0;
    for (; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.toLowerCase() === '--blind' || tok.toLowerCase() === '-b') blind = true;
      else if (tok.startsWith('@')) {
        const h = cleanHandle(tok);
        if (h && !agents.includes(h)) agents.push(h);
      } else break;
    }
    const prompt = tokens.slice(i).join(' ').trim();
    if (agents.length < 2 || !prompt) {
      return { command, blind, error: `Usage: /${command === 'blind' ? 'blind' : 'compare [--blind]'} @agent1 @agent2 [@agent3] <prompt>` };
    }
    if (agents.length > 6) return { command, error: `${blind ? 'Blind compare' : 'Compare'} supports up to 6 agents at once.` };
    return { command, compare: true, blind, agentId: null, agents, value: prompt, args: rawArgs };
  }

  if (command === 'stop' && tokens[0]?.toLowerCase() === 'all') {
    return { command: 'stop', all: true, agentId: null, value: 'all', args: rawArgs };
  }
  const explicit = tokens[0]?.startsWith('@');
  const agentId = explicit ? tokens[0].slice(1).toLowerCase() : (defaultAgentId || managedIds[0] || null);
  const restJoined = (explicit ? tokens.slice(1) : tokens).join(' ');
  if (command === 'inspect' || command === 'compact') return { command, agentId, value: restJoined, args: restJoined };
  if (!agentId) return { command, error: 'No managed agent selected. Pass @handle or add an agent first.' };
  if (command === 'new' || command === 'stop') return { command, agentId, value: '', args: restJoined };

  const valueRaw = restJoined.trim();
  if (!valueRaw) return { command, error: `Usage: /${command} [@agent] <value>` };
  if (command === 'model') {
    const normalized = valueRaw.toLowerCase() === 'default' ? '' : valueRaw;
    return { command, agentId, value: normalized, patch: { model: normalized } };
  }
  const spec = VALUE_SPECS[command];
  if (!spec) return null;
  const v = valueRaw.toLowerCase();
  if (!spec.valid.has(v)) return { command, error: `Unknown ${command} "${valueRaw}". ${spec.hint}` };
  if (command === 'mode' && v === 'yolo') return { command, agentId, value: 'yolo', requiresConfirmation: true, error: null };
  const normalized = spec.norm ? spec.norm(v) : v;
  return { command, agentId, value: normalized, patch: { [spec.field || command]: normalized } };
}
