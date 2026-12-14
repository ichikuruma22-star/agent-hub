// Snapshots and completed replies use contextPct. Older live events use pct.
// Prefer the counts: a capped percentage alone cannot reveal a window mismatch.
export function contextReading(record) {
  if (!record) return null;
  const data = record.usage_live ?? record;
  const count = data.contextUsed ?? data.context_used ?? record.context_used;
  if (count == null) {
    const supplied = Number(data.contextPct ?? data.pct ?? data.context_pct ?? NaN);
    if (!Number.isFinite(supplied) || supplied < 0 || supplied > 100) return null;
    const pct = Math.round(supplied);
    return { label: `≈${pct}%`, pct, tone: '', detail: 'Estimated usage. Token counts unavailable.' };
  }

  const used = Number(count);
  if (!Number.isSafeInteger(used) || used <= 0) return null;
  const capacity = Number(data.contextWindow ?? data.context_window ?? record.context_window);
  const source = data.contextWindowSource;
  const hasWindow = Number.isSafeInteger(capacity) && capacity > 0;
  if (!hasWindow || source === 'estimate' || used > capacity) {
    const label = `${used.toLocaleString()} tokens`;
    const reason = hasWindow && used > capacity
      ? 'Usage exceeds the expected capacity. The percentage is unavailable.'
      : 'The provider has not confirmed the window size.';
    return { label, detail: `${label} used. ${reason}`, pct: null, tone: '' };
  }

  const pct = Math.round(used / capacity * 100);
  const confirmed = source === 'provider';
  const label = `${confirmed ? '' : '≈'}${pct}%`;
  const origin = confirmed ? 'Reported by provider' : source === 'configured' ? 'Configured limit' : 'Estimated limit';
  const detail = `${used.toLocaleString()} of ${capacity.toLocaleString()} tokens used · ${(capacity - used).toLocaleString()} remaining · ${origin}`;
  const tone = !confirmed ? '' : pct >= 95 ? 'is-exceeded' : pct >= 85 ? 'is-high' : pct >= 70 ? 'is-warn' : '';
  return { label, detail, pct, tone, used, capacity, origin };
}

export function channelContext(agent, channel, liveRun, messages) {
  if (!agent) return null;
  if (liveRun?.agent === agent.id && liveRun.channel === channel) return contextReading(liveRun.usage_live);
  const last = messages.findLast((m) => m.channel === channel && m.sender === agent.id && (m.meta?.usage_live || m.meta?.context_used));
  if (!last) return null;
  // A configured alias such as “opus” can resolve to a versioned model ID.
  const requested = last.meta.requested_model || last.meta.model;
  if (agent.model && requested && agent.model !== requested) return null;
  const reading = contextReading(last.meta);
  return reading && { ...reading, previous: true, model: last.meta.model };
}
