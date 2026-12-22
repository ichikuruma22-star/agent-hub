// Shared @mention grammar for routing, preview, wake suggestions, and Markdown.
const cleanHandle = (s) => String(s || '').trim().replace(/^@/, '').toLowerCase();

export const mentionPattern = () =>
  /(?:^|[^a-zA-Z0-9_./-])@([a-zA-Z][a-zA-Z0-9_-]*)(?![a-zA-Z0-9_/-])(?:#([a-zA-Z0-9_-]+))?(\*)?/g;

export const mentionText = (text) =>
  String(text || '')
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/`[^`\n]+`/g, ' ')
    .replace(/(?:\[[^[\]\n]*\]\()?https?:\/\/[^\s<]+/gi, ' ')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?!\*)/g, '$1$2');

export function mentionAtCursor(text, cursor) {
  const before = text.slice(0, cursor);
  const match = /(?:^|[\s(])@([a-zA-Z0-9_./-]*)$/.exec(before);
  if (!match) return null;
  if (before.includes('`')) {
    const blocks = before.split('```');
    if (blocks.length % 2 === 0 || blocks.at(-1).split('\n').at(-1).split('`').length % 2 === 0) return null;
  }
  const tail = /^[a-zA-Z0-9_-]*(?:#(?=[a-zA-Z0-9_-]*[a-zA-Z])[a-zA-Z0-9_-]+)?\*?/.exec(text.slice(cursor))[0];
  return { query: match[1].toLowerCase(), start: cursor - match[1].length - 1, end: cursor + tail.length };
}

export function rankMentions(candidates, query, limit = 6) {
  const q = String(query || '').toLowerCase();
  if (q.includes('/')) return [];
  const ranked = [];
  const word = (s) => {
    const text = String(s || '').toLowerCase();
    return text.startsWith(q) || text.split(/[\s_.·:/-]+/).some((part) => part.startsWith(q));
  };
  for (const c of candidates) {
    const id = String(c.id || '').toLowerCase();
    const exact = id === q;
    if (!id || id === 'system' || (id === 'all' && !exact)) continue;
    const match = !q || id.startsWith(q) ? 0
      : c.group ? -1
      : word(id) || word(c.label) ? 1
      : word(c.role) ? 2
      : word(c.model) || word(c.client) || (Array.isArray(c.aliases) && c.aliases.some(word)) ? 3
      : word(c.focus) ? 4 : -1;
    if (match < 0) continue;
    const availability = exact ? -1 : c.blocked ? 5 : c.group ? 4 : c.offline ? 3 : c.fallback ? 2 : c.here ? 0 : 1;
    const detail = match === 3 ? [c.model, c.client, ...(c.aliases || [])].find(word) : '';
    ranked.push({ item: detail ? { ...c, matchedDetail: detail } : c, availability, match });
  }
  ranked.sort((a, b) =>
    a.availability - b.availability || a.match - b.match ||
    Number(Boolean(b.item.waiting)) - Number(Boolean(a.item.waiting)) ||
    a.item.id.localeCompare(b.item.id),
  );
  return ranked.slice(0, limit).map((e) => e.item);
}

/** Role, model and current task in one line. "claude default" only says that no model was picked, so it is left out. */
export function agentContext(agent) {
  if (!agent) return '';
  if (agent.metadata?.teammate || agent.client === 'teammate') return 'Teammate';
  const detail = [
    String(agent.role || agent.metadata?.role || '').trim(),
    String(agent.model || agent.metadata?.model || '').trim().replace(/^\S+ default(?: · |$)/, ''),
    String(agent.focus || '').replace(/\s+/g, ' ').trim(),
  ].filter((s) => s && s !== agent.id && s !== agent.display_name);
  return [...new Set(detail)].join(' · ');
}

const unavailableHandles = ({ occupied = [], aliases = {}, defaultHuman = 'human' }) => new Set(
  ['human', 'system', 'everyone', 'team', 'all', defaultHuman, ...Object.keys(aliases), ...Object.values(aliases), ...occupied]
    .filter(Boolean).map((s) => String(s).toLowerCase()),
);

export function suggestWindowHandle(base, options = {}) {
  const taken = unavailableHandles(options);
  const original = cleanHandle(base);
  const root = original.replace(/-\d+$/, '');
  const prefix = /^[a-z][a-z0-9_-]*$/.test(root) ? root : 'agent';
  taken.add(original);
  for (let i = 2; ; i++) {
    const suffix = `-${i}`;
    const id = prefix.slice(0, 32 - suffix.length) + suffix;
    if (!taken.has(id)) return id;
  }
}

export function sessionInstructions({ handle = '', role = '', dedicated = false, ...options } = {}) {
  const id = cleanHandle(handle);
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(id)) return { error: 'Start with a letter. Use up to 32 letters, numbers, hyphens or underscores.' };
  if (unavailableHandles(options).has(id)) return { error: `@${id} is taken or reserved. Try another name.` };
  const registration = { agent: id };
  if (role.trim()) registration.role = role.trim().replace(/\s+/g, ' ');
  if (dedicated) registration.use_for_session = true;
  const onEachCall = `Use "${id}" as agent on reads, waits, memory and channel creation, from on posts, and owner on claims.`;
  const text = [
    `Join Agent Hub as @${id} in this window. Call hub_register with ${JSON.stringify(registration)}.`,
    'If registration fails or identity_notice reports a conflict, stop and tell me.',
    dedicated
      ? `Check session_identity.scope. If it is "request", use explicit fields on every call. ${onEachCall} For a persistent scope, confirm hub_overview without arguments returns "you": "${id}".`
      : `Leave the shared connection default unchanged. ${onEachCall} Confirm with hub_overview using {"agent":"${id}"}.`,
  ].join('\n');
  return { handle: id, text };
}
