// Keep the unrounded ratio for thresholds. A rounded label must not imply
// that a non-empty window is empty, or that a partial window is full.
function percent(value) {
  if (value > 0 && value < 1) return '<1%';
  if (value > 99 && value < 100) return '>99%';
  return `${Math.round(value)}%`;
}

function positiveCount(n) {
  return (typeof n === 'number' || typeof n === 'string') && Number.isSafeInteger(+n) && +n > 0;
}

export function contextReading(record) {
  if (!record) return null;
  const data = record.usage_live ?? record;
  const count = data.contextUsed ?? data.context_used ?? record.context_used;
  const kind = data.contextKind === 'window' ? 'Context used' : 'Last input';
  if (count == null) {
    const raw = data.contextPct ?? data.pct ?? data.context_pct;
    if ((typeof raw !== 'number' && typeof raw !== 'string') || !String(raw).trim()) return null;
    const pct = Number(raw);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return null;
    return { kind: 'Context', label: `≈${percent(pct)}`, pct, tone: '', detail: 'Estimated usage. Token counts unavailable.' };
  }

  if (!positiveCount(count)) return null;
  const used = Number(count);
  const limit = data.contextWindow ?? data.context_window ?? record.context_window;
  const capacity = Number(limit);
  const source = data.contextWindowSource;
  if (!positiveCount(limit) || source === 'estimate' || used > capacity) {
    const label = `${used.toLocaleString()} tokens`;
    const reason = positiveCount(limit) && used > capacity
      ? 'Usage exceeds the expected capacity. The percentage is unavailable.'
      : 'The provider has not confirmed the window size.';
    return { kind, label, detail: `${kind} · ${label}. ${reason}`, pct: null, tone: '' };
  }

  const pct = used * 100 / capacity;
  const confirmed = source === 'provider';
  const label = `${confirmed ? '' : '≈'}${percent(pct)}`;
  const origin = confirmed ? 'Capacity reported by provider' : source === 'configured' ? 'Configured limit' : 'Estimated limit';
  const detail = `${kind} · ${used.toLocaleString()} of ${capacity.toLocaleString()} tokens · ${(capacity - used).toLocaleString()} estimated remaining · ${origin}`;
  const tone = !confirmed ? '' : pct >= 95 ? 'is-exceeded' : pct >= 85 ? 'is-high' : pct >= 70 ? 'is-warn' : '';
  return { kind, label, detail, pct, tone, used, capacity, origin };
}

// Only the session snapshot may authorize a restart. A reply in the visible
// history can belong to a previous session, model or owner of the handle.
export function channelContext(agent, channel, liveRun, saved) {
  if (!agent || !channel) return null;
  const live = liveRun?.agent === agent.id && liveRun.channel === channel;
  if (live && liveRun.instance_uid && liveRun.instance_uid !== agent.uid) return null;
  if (!live && (!saved || saved.channel !== channel || saved.agent_id !== agent.id ||
      !agent.uid || saved.instance_uid !== agent.uid || saved.running)) return null;
  const row = live ? liveRun : saved;
  const usage = row.usage_live;
  const reading = contextReading(usage);
  if (!reading) return null;
  return {
    ...reading, previous: !live, model: usage.model || row.model, runId: row.run_id,
    observedAt: usage.observedAt || usage.at || row.observed_at, autoCompactedAt: usage.autoCompactedAt,
    revision: !liveRun && saved?.can_compact ? saved.revision : null,
    precompactedReady: Boolean(!live && saved?.precompacted_ready),
  };
}
