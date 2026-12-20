// Proactive Background Pre-Compaction Engine (zero extra LLM calls, secret-redacted).
// Prepares a structured, high-signal session continuation brief in the background
// once context usage crosses PRECOMPACT_WARN_PCT (default 78%) so manual /compact
// is instantaneous and long threads auto-rotate seamlessly before hitting the wall.
import { nowIso } from '../config.mjs';
import { redactSecrets } from './schema.mjs';

export const PRECOMPACT_WARN_PCT = 78;
export const PRECOMPACT_ROTATE_PCT = 92;
const MAX_BRIEF_CHARS = 3000;

/**
 * Decide whether to prepare a background compaction brief or auto-rotate before next turn.
 */
export function evaluatePrecompactThresholds(usageLive, config = {}) {
  const used = Number(usageLive?.contextUsed || 0);
  const win = Number(usageLive?.contextWindow || 0);
  const pct = usageLive?.contextPct != null
    ? Number(usageLive.contextPct)
    : (win > 0 && used > 0 ? Number(((used / win) * 100).toFixed(1)) : null);
  const autoTokens = Number(config?.autocompact || 0);

  const hitTokenWall = autoTokens > 0 && used >= autoTokens;
  const hitTokenWarm = autoTokens > 0 && used >= Math.floor(autoTokens * 0.8);
  const shouldPrepare = Boolean(hitTokenWarm || (pct != null && pct >= PRECOMPACT_WARN_PCT));
  const shouldAutoRotate = Boolean(hitTokenWall || (pct != null && pct >= PRECOMPACT_ROTATE_PCT));

  return {
    contextPct: pct,
    contextUsed: used,
    contextWindow: win,
    shouldPrepare,
    shouldAutoRotate,
  };
}

/**
 * Build a concise, secret-redacted structured continuation brief for `(agentId, channel)`
 * capturing the active human goal, pinned decisions, active file leases, modified files,
 * and recent non-notice turns.
 */
export function buildPrecompactedBrief({
  db,
  agentId,
  channel,
  defaultHuman = 'human',
  maxMessages = 24,
} = {}) {
  if (!db || !channel) return null;
  const rawMsgs = db.readMessages({ channel, limit: Math.max(8, Math.min(Number(maxMessages) || 24, 50)) });
  const visible = typeof db.filterMessagesForViewer === 'function'
    ? db.filterMessagesForViewer(rawMsgs, agentId)
    : rawMsgs;
  const cleanMsgs = visible.filter((m) => m && !m.deleted_at && !m.meta?.managed_notice && m.meta?.blind_sealed !== true);
  if (!cleanMsgs.length) return null;

  const humanSet = new Set(['human', 'owner', 'user', String(defaultHuman || 'human').toLowerCase()]);
  const latestHuman = [...cleanMsgs].reverse().find((m) => humanSet.has(String(m.sender || '').toLowerCase()) || m.meta?.human === true);
  const pinned = cleanMsgs.filter((m) => m.pinned).slice(-4);
  const activeClaims = typeof db.listClaims === 'function'
    ? db.listClaims({ status: 'active' })
        .filter((c) => !c.expired && (!c.channel || c.channel === channel))
        .slice(0, 8)
    : [];

  const touchedFiles = [];
  const fileSeen = new Set();
  for (const m of cleanMsgs.slice(-16)) {
    for (const f of Array.isArray(m.files) ? m.files : []) {
      const s = String(f || '').trim();
      if (s && !fileSeen.has(s)) { fileSeen.add(s); touchedFiles.push(s); }
    }
    for (const df of Array.isArray(m.meta?.diff_file_list) ? m.meta.diff_file_list : []) {
      const s = String(df?.path || '').trim();
      if (s && !fileSeen.has(s)) { fileSeen.add(s); touchedFiles.push(s); }
    }
  }

  const clip = (s, n = 220) => redactSecrets(String(s || '').replace(/\s+/g, ' ').trim()).slice(0, n);
  const sections = [`Background pre-compacted session summary for #${channel} (prepared ${nowIso()}):`];

  if (latestHuman) {
    sections.push(`Active request (#${latestHuman.seq} from @${latestHuman.sender}): ${clip(latestHuman.body, 320)}`);
  }
  if (pinned.length) {
    sections.push('Pinned decisions:\n' + pinned.map((m) => `- #${m.seq} @${m.sender}: ${clip(m.body, 180)}`).join('\n'));
  }
  if (activeClaims.length) {
    sections.push('Active file leases:\n' + activeClaims.map((c) => `- @${c.owner}: ${clip(c.scope_key || c.target || '', 120)}`).join('\n'));
  }
  if (touchedFiles.length) {
    sections.push(`Touched files: ${touchedFiles.slice(0, 14).join(', ')}`);
  }

  const recentLines = cleanMsgs
    .slice(-10)
    .map((m) => `- #${m.seq} @${m.sender}: ${clip(m.body, 160)}`);
  sections.push(`Recent thread excerpts:\n${recentLines.join('\n')}`);

  const content = redactSecrets(sections.join('\n\n')).slice(0, MAX_BRIEF_CHARS);
  return {
    content,
    message_count: cleanMsgs.length,
    last_seq: Number(cleanMsgs[cleanMsgs.length - 1]?.seq || 0),
    prepared_at: nowIso(),
  };
}
