// Participant identity for rooms mixing managed instances, roles, and external MCP agents.
import crypto from 'node:crypto';
import { normalizeAgentWithAliases } from '../config.mjs';
import { mentionPattern, mentionText } from '../public/assets/mentions.js';

export const RESERVED_HANDLES = new Set(['human', 'system', 'all', 'everyone', 'team', 'user', 'me', 'owner']);

export function newInstanceUid() {
  return `ins_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

export function isUnclaimedPlaceholder(db, row, activeWaiters = new Set()) {
  if (!row?.metadata?.placeholder || activeWaiters.has(row.id)) return false;
  return (
    !db.db.prepare('SELECT 1 FROM messages WHERE sender = ? LIMIT 1').get(row.id) &&
    !db.db.prepare("SELECT 1 FROM claims WHERE owner = ? AND status = 'active' LIMIT 1").get(row.id)
  );
}

export function handleStatus(handle, { db, aliases, defaultHuman, managed, activeWaiters = new Set() }) {
  const h = String(handle || '').toLowerCase();
  if (RESERVED_HANDLES.has(h) || h === defaultHuman) return { free: false, kind: 'reserved', detail: `@${h} is reserved` };
  // Allow `agy` as a first-class Antigravity CLI handle even if legacy aliases map agy -> gemini.
  const target = h === 'agy' ? 'agy' : normalizeAgentWithAliases(h, aliases);
  if (target !== h) return { free: false, kind: 'alias', detail: `@${h} is an alias of @${target}` };
  if (managed.has(h)) return { free: false, kind: 'managed', detail: `@${h} is a managed agent here` };
  for (const cfg of managed.values()) {
    if (cfg.role === h) return { free: false, kind: 'role', detail: `@${h} is the role of managed agent @${cfg.id}` };
  }
  const row = db.getAgent(h);
  if (row) {
    const meta = row.metadata;
    if ((meta?.instance_uid && meta?.managed === false) || meta?.retired_at || meta?.removed_at) {
      return { free: false, kind: 'retired', detail: `@${h} belonged to a deleted or removed agent; pass reclaim to reuse the name with a fresh identity` };
    }
    if (isUnclaimedPlaceholder(db, row, activeWaiters)) {
      return { free: true, kind: 'placeholder', detail: `@${h} is an unused roster placeholder` };
    }
    return { free: false, kind: 'external', detail: `@${h} is already used by a connected agent (${row.client || 'mcp'})` };
  }
  return { free: true, kind: 'free', detail: '' };
}

export function suggestHandle(base, isFree) {
  const clean = String(base || 'agent').toLowerCase().replace(/[^a-z0-9_-]/g, '').replace(/^[^a-z]+/, '') || 'agent';
  if (isFree(clean)) return clean;
  for (let i = 2; i < 100; i++) {
    const cand = `${clean.slice(0, 28)}-${i}`;
    if (isFree(cand)) return cand;
  }
  return `${clean.slice(0, 20)}-${crypto.randomUUID().slice(0, 6)}`;
}

export function parseRoleMentions(text, roles) {
  const one = new Set();
  const all = new Set();
  if (!text || !roles.size) return { one, all };
  const stripped = mentionText(text);
  const re = mentionPattern();
  for (let m; (m = re.exec(stripped)) !== null; ) {
    if (m[2]) continue;
    const name = m[1].toLowerCase();
    if (roles.has(name)) (m[3] ? all : one).add(name);
  }
  return { one, all };
}
