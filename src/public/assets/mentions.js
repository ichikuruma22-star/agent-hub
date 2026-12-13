// A single grammar for routing, preview, wake suggestions and Markdown.
// Always consume the complete token. A word boundary splits hyphenated handles,
// and a fixed-width match can silently turn a long handle into another person's.
export function mentionPattern() {
  return /(?:^|[^a-zA-Z0-9_./-])@([a-zA-Z][a-zA-Z0-9_-]*)(?![a-zA-Z0-9_/-])(?:#([a-zA-Z0-9_-]+))?(\*)?/g;
}

// Ignore code samples, package paths and links when deciding whom to notify.
// Unfinished fenced snippets are common when pasting a work-in-progress log.
export function mentionText(text) {
  return String(text || '')
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/`[^`\n]+`/g, ' ')
    .replace(/(?:\[[^[\]\n]*\]\()?https?:\/\/[^\s<]+/gi, ' ')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?!\*)/g, '$1$2');
}

export function mentionAtCursor(text, cursor) {
  const before = text.slice(0, cursor);
  const match = /(?:^|[\s(])@([a-zA-Z0-9_./-]*)$/.exec(before);
  if (!match) return null;
  const start = cursor - match[1].length - 1;
  if (before.includes('`')) {
    const blocks = before.split('```');
    if (blocks.length % 2 === 0 || blocks.at(-1).split('\n').at(-1).split('`').length % 2 === 0) return null;
  }
  // Replacing a role must never carry its broadcast marker or instance to
  // another person. Leave a numeric #message reference in the draft.
  const tail = /^[a-zA-Z0-9_-]*(?:#(?=[a-zA-Z0-9_-]*[a-zA-Z])[a-zA-Z0-9_-]+)?\*?/.exec(text.slice(cursor))[0];
  return { query: match[1].toLowerCase(), start, end: cursor + tail.length };
}

// An exact handle always wins, even if it is offline. For partial queries,
// prefer live peers in this room and never silently turn a name into a broadcast.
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
    if (!id || id === 'system') continue;
    const exact = id === q;
    if (id === 'all' && !exact) continue;
    let match;
    if (!q || id.startsWith(q)) match = 0;
    else if (c.group) continue;
    else if (word(id) || word(c.label)) match = 1;
    else if (word(c.role)) match = 2;
    else if (word(c.model) || word(c.client) || (Array.isArray(c.aliases) && c.aliases.some(word))) match = 3;
    else if (word(c.focus)) match = 4;
    else continue;
    const availability = exact ? -1 : c.blocked ? 5 : c.group ? 4 : c.offline ? 3 : c.fallback ? 2 : c.here ? 0 : 1;
    // A model or client search should show why it matched, even with focus set.
    const detail = match === 3 ? [c.model, c.client, ...(c.aliases || [])].find(word) : '';
    ranked.push({ item: detail ? { ...c, matchedDetail: detail } : c, availability, match });
  }
  ranked.sort((a, b) =>
    a.availability - b.availability || a.match - b.match ||
    Number(Boolean(b.item.waiting)) - Number(Boolean(a.item.waiting)) ||
    a.item.id.localeCompare(b.item.id),
  );
  return ranked.slice(0, limit).map((entry) => entry.item);
}

export function agentContext(agent) {
  if (!agent) return '';
  const role = String(agent.role || agent.metadata?.role || '').trim();
  const model = String(agent.model || agent.metadata?.model || '').trim();
  const focus = String(agent.focus || '').replace(/\s+/g, ' ').trim();
  const detail = [role, model, focus].filter((s) => s && s !== agent.id && s !== agent.display_name);
  return [...new Set(detail)].join(' · ');
}

// A copyable, connection-independent handoff. Never use a configured token,
// workspace path, existing chat or arbitrary configuration in the instructions.
function unavailableHandles({ occupied = [], aliases = {}, defaultHuman = 'human' }) {
  return new Set([
    'human', 'system', 'everyone', 'team', 'all', defaultHuman,
    ...Object.keys(aliases), ...Object.values(aliases), ...occupied,
  ].filter(Boolean).map((s) => String(s).toLowerCase()));
}

export function suggestWindowHandle(base, options = {}) {
  const taken = unavailableHandles(options);
  const original = String(base || '').trim().toLowerCase().replace(/^@/, '');
  const root = original.replace(/-\d+$/, '');
  const prefix = /^[a-z][a-z0-9_-]*$/.test(root) ? root : 'agent';
  taken.add(original);
  for (let i = 2; ; i++) {
    const suffix = '-' + i;
    const id = prefix.slice(0, 32 - suffix.length) + suffix;
    if (!taken.has(id)) return id;
  }
}

export function sessionInstructions({ handle = '', role = '', dedicated = false, ...options } = {}) {
  const id = handle.trim().replace(/^@/, '').toLowerCase();
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(id)) {
    return { error: 'Start with a letter. Use up to 32 letters, numbers, hyphens or underscores.' };
  }
  if (unavailableHandles(options).has(id)) {
    return { error: `@${id} is taken or reserved. Try another name.` };
  }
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
