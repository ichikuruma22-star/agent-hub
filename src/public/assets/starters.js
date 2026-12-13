// Both /api/onboarding/status and the offline UI use these same drafts.
// Recipients are picked from the current room when the user opens the wizard.
export const ONBOARDING_STARTERS = Object.freeze([
  {
    id: 'check-in',
    label: 'Check the connection',
    prompt: 'Say hello with your Agent Hub handle and tell me what you can help with here.',
    blind: false,
  },
  {
    id: 'blind-review',
    label: 'Compare approaches',
    prompt: 'Suggest a plan for my next change. Explain the main trade-off and how you would test it before editing.',
    blind: true,
  },
  {
    id: 'parallel-split',
    label: 'Split a task',
    prompt: 'Divide the next task into independent parts. Agree on who owns each file before editing, then share test results.',
    blind: false,
    minAgents: 2,
  },
  {
    id: 'test-hardening',
    label: 'Review a change',
    prompt: 'Review my latest change independently. Which behavior needs a regression test? Give one example and the expected result.',
    blind: true,
  },
].map(Object.freeze));

export function starterParticipants(buckets, { channel, sender, paused } = {}) {
  const participants = [];
  for (const { agent, managed, authPaused, reach } of buckets.activeInRoomAgents) {
    const { id, metadata } = agent;
    if (!id || id === sender || metadata?.placeholder || authPaused || reach?.auth_paused) continue;
    if (managed) {
      const { config, state } = managed;
      if (paused || config.enabled === false || config.noChannels || state?.budget_paused || state?.auth_paused) continue;
      if (config.channels?.length && !config.channels.includes(channel)) continue;
    }
    participants.push({
      id, role: agent.role || managed?.config?.role || agent.model || agent.client || '',
      inboxOnly: Boolean(reach?.inbox_only && !reach.waiter_active),
    });
  }
  return participants;
}

export function starterDraft(prompt, selected, participants, minAgents = 1) {
  const allowed = new Set(participants.map((a) => a.id));
  const handles = [...new Set(selected)];
  if (handles.some((id) => !allowed.has(id))) return { error: 'The room changed. Check the recipients and try again.' };
  if (handles.length < minAgents) {
    return { error: minAgents > 1 ? 'Choose at least two AIs for this draft.' : 'Choose an AI to receive this draft.' };
  }
  return { text: handles.map((id) => '@' + id).join(' ') + ' ' + prompt.trim() };
}
