// "Will notify" preview: mirrors server delivery (extractMentions + RunnerManager.onMessage + AutoWakeEngine).
import { escHtml } from './markdown.js';
import { mentionPattern, mentionText } from './mentions.js';
import { getAgentChannelMembership, normalizeChannelRoster } from './ux.js';
import { PROVIDER_NAMES } from './views.js';

const REACH_STATES = new Set(['listening', 'push', 'auto_wake', 'manual']);
const BROADCAST_NAMES = new Set(['all', 'everyone', 'team']);
const REACH_META = {
  listening: ['listening', 'listening', 'Gets @mentions right away.'],
  push: ['push', 'listening', 'Gets @mentions right away, in its open window.'],
  auto_wake: ['auto_wake', 'auto-wake', 'Idle. An @mention starts it.'],
};
const lower = (v) => String(v || '').toLowerCase();
const isRemoved = (a) => Boolean(a?.metadata?.removed_at || a?.metadata?.retired_at);

function lev(a, b) {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

function closest(name, candidates) {
  let best = null;
  let bestD = Infinity;
  for (const c of candidates) {
    const d = c.startsWith(name) || name.startsWith(c) ? 1 : lev(name, c);
    if (d < bestD) { best = c; bestD = d; }
  }
  return bestD <= 2 ? best : null;
}

export function describeParticipant(agent) {
  if (!agent) return { kind: 'unknown', label: '' };
  if (agent.metadata?.managed) {
    const provKey = agent.metadata.preset || agent.metadata.provider || '';
    const provLabel = PROVIDER_NAMES[provKey] || PROVIDER_NAMES[agent.metadata.provider] || provKey || 'Agent';
    return { kind: 'managed', label: provLabel };
  }
  return { kind: 'external', label: agent.client || 'External app' };
}

export function resolveRecipients(
  text,
  {
    agents = [], managed = {}, aliases = {}, defaultHuman = 'human', sender = '', teammate = false,
    channel = 'general', channelLabel = '', reachability = null, channelRoster = null,
    channelAutoNotify = false, runnersPaused = false, deliveryMode = 'steer', liveRuns = [], askFirst = [],
  } = {},
) {
  const byId = new Map();
  const byIdLower = new Map();
  const uidToId = new Map();
  for (const a of agents) {
    byId.set(a.id, a);
    byIdLower.set(lower(a.id), a);
    if (a.metadata?.instance_uid) uidToId.set(lower(a.metadata.instance_uid), a.id);
  }
  const findAgent = (id, low = lower(id)) => byId.get(id) || byIdLower.get(low) || null;
  const liveByAgent = new Map((Array.isArray(liveRuns) ? liveRuns : []).filter((r) => r?.agent).map((r) => [lower(r.agent), r]));
  const reachAgents = Array.isArray(reachability?.agents) ? reachability.agents : [];
  const reachById = new Map(reachAgents.filter((r) => r?.id).map((r) => [lower(r.id), r]));
  const matchRoster = (r) => r && (!channel || !r.channel || r.channel === channel);
  const rawRoster = matchRoster(channelRoster) ? channelRoster : matchRoster(reachability?.channel_roster) ? reachability.channel_roster : null;
  const roster = rawRoster ? normalizeChannelRoster(rawRoster, channel) : null;
  const restricted = Boolean(roster?.restricted);
  const displayChannel = channelLabel || channel || 'general';
  const humanLower = lower(defaultHuman || 'human');
  const senderLower = lower(sender);
  const membershipOf = (id, extra) => getAgentChannelMembership(id, { channelRoster: roster, reachability, channel, ...extra });

  const blockedReasonFor = (id) => {
    const low = String(id || '').trim().toLowerCase();
    if (!low || low === 'system' || low === humanLower) return null;
    const a = findAgent(id, low);
    const m = managed[id] || managed[low] || null;
    const mem = membershipOf(id, { agent: a, role: m?.config?.role || a?.metadata?.role || '' });
    return mem === 'kicked' ? 'kicked' : restricted && mem !== 'member' ? 'uninvited' : null;
  };
  const listensHere = (m) => !m.config.noChannels && (!m.config.channels?.length || m.config.channels.includes(channel));
  const eligible = (m) => m.config.enabled && m.config.id !== sender && listensHere(m) && !blockedReasonFor(m.config.id);
  const chList = (m) => m.config.channels.map((c) => `#${c}`).join(', ');
  const reasonFor = (m, forRole = false) => {
    const id = m.config.id;
    const inbox = 'reaches its inbox, will not start a run';
    if (blockedReasonFor(id)) return forRole ? `@${id} is not in #${displayChannel}` : `not in #${displayChannel}: will not start a run here`;
    if (!m.config.enabled) return forRole ? `@${id} is disabled` : `disabled: ${inbox}`;
    if (m.config.noChannels) return forRole ? `@${id} listens in no room` : `listens in no room: ${inbox}`;
    if (forRole && id === sender) return `@${id} sent this message`;
    if (forRole || !listensHere(m)) return forRole ? `@${id} only listens in ${chList(m)}` : `only listens in ${chList(m)}: ${inbox} here`;
    return '';
  };

  const rolesAll = new Map();
  for (const m of Object.values(managed)) {
    const list = rolesAll.get(m.config.role) || [];
    list.push(m);
    rolesAll.set(m.config.role, list);
  }
  const recipients = new Map();
  const problems = [];
  const pushProblem = (token, message, fix = null) => problems.push({ token, message, fix });
  let everyone = false;

  const describeRecipient = (id, via = '', runHint = undefined) => {
    const low = lower(id);
    const a = findAgent(id, low);
    const reach = reachById.get(low) || null;
    const canonicalId = a?.id || reach?.id || id;
    const d = a
      ? describeParticipant(a)
      : reach
        ? { kind: reach.cli_id ? 'auto_wake' : 'external', label: reach.label || reach.cli_id || 'Local CLI' }
        : { kind: 'unknown', label: '' };
    const m = managed[canonicalId] || managed[low] || null;
    const blockedInChannel = blockedReasonFor(canonicalId);
    const authPaused = Boolean(m?.state?.auth_paused || a?.metadata?.auth_paused || reach?.auth_paused);
    const budgetPaused = Boolean(m?.state?.budget_paused || reach?.budget_paused);
    const isRunnersPaused = Boolean(runnersPaused && m);
    const isBusy = Boolean(liveByAgent.has(low) || m?.state?.status === 'running' || m?.state?.status === 'awaiting_approval');
    const modeVal = deliveryMode === 'queue' ? 'queue' : 'steer';
    const pauseNote = isRunnersPaused ? 'agents paused: waits until you resume them'
      : budgetPaused ? 'spending cap reached: raise it in Agents'
      : authPaused ? 'needs sign-in: sign in to its CLI or check its API key, then click Wake' : '';
    const run = m ? (blockedInChannel || pauseNote ? false : (runHint !== undefined ? runHint : eligible(m))) : null;
    const note = m && run === false
      ? (blockedInChannel ? reasonFor(m) : pauseNote || reasonFor(m))
      : m && run === true && isBusy ? `busy · will ${modeVal === 'queue' ? 'queue after current' : 'steer active'} turn` : '';
    const reachState = run === false || blockedInChannel ? null
      : REACH_STATES.has(reach?.state) ? reach.state
      : (m && run === true) || a?.status === 'waiting' ? 'listening'
      : reachability && a && a.id !== defaultHuman && !m ? 'manual' : null;
    const displayName = a?.display_name && a.display_name !== canonicalId
      ? a.display_name
      : !a && reach?.label && lower(reach.label) !== lower(canonicalId) ? reach.label : '';
    const externalApp = Boolean(reach?.external_app || (a && !m && !a.metadata?.managed && a.id !== defaultHuman && a.id !== 'system'));
    return {
      id: canonicalId, name: displayName, kind: d.kind, label: d.label, via, run, note, reachState,
      inboxOnly: Boolean(reach?.inbox_only), reachDetail: reach?.detail || '',
      cliId: reach?.cli_id || null, managedId: reach?.managed_id || null,
      autoWake: reach ? reach.auto_wake !== false : null, circuitOpen: Boolean(reach?.circuit_open),
      authPaused, budgetPaused, runnersPaused: isRunnersPaused, isBusy, deliveryMode: modeVal, externalApp,
      blockedInChannel, blockedChannel: blockedInChannel ? channel : '', blockedChannelLabel: blockedInChannel ? displayChannel : '',
    };
  };

  const add = (id, via = '', runHint = undefined) => {
    if (!id || lower(id) === senderLower || id === 'system') return;
    const entry = describeRecipient(id, via, runHint);
    if (!recipients.has(entry.id)) recipients.set(entry.id, entry);
  };
  const roleProblem = (token, role) => {
    const all = rolesAll.get(role) || [];
    const fix = all.length === 1 ? `@${all[0].config.id}` : null;
    const reasons = all.map((m) => reasonFor(m, true)).join('; ');
    pushProblem(token, `${token} starts no run here (${reasons})${fix ? '; mentioning the instance reaches its inbox only' : ''}`, fix);
  };

  let sawAnyMention = false;
  for (const match of mentionText(text).matchAll(mentionPattern())) {
    sawAnyMention = true;
    const name = match[1].toLowerCase();
    const qual = (match[2] || '').toLowerCase();
    const star = Boolean(match[3]);
    if (qual && /[a-z]/.test(qual)) {
      const target = byIdLower.get(qual)?.id || uidToId.get(qual) || '';
      const role = target ? findAgent(target)?.metadata?.role : '';
      const token = `@${name}#${match[2]}`;
      if (target && (role === name || target === name)) add(target, token);
      else if (target) {
        const desc = role ? `in role @${role}` : 'not a managed instance';
        pushProblem(token, `@${target} exists but is ${desc}, not @${name}, so ${token} would reach nobody`, `@${target}`);
      } else {
        const pool = (rolesAll.get(name) || []).map((x) => x.config.id);
        const fix = closest(qual, pool) || (pool.length === 1 ? pool[0] : null);
        pushProblem(token, `${token} matches no agent with role @${name}, so it would reach nobody`, fix ? `@${fix}` : null);
      }
      continue;
    }
    if (BROADCAST_NAMES.has(name)) { everyone = true; continue; }
    const resolved = aliases[name] || name;
    const exact = findAgent(resolved, resolved);
    if (star && rolesAll.has(name)) {
      if (exact) add(exact.id);
      const running = rolesAll.get(name).filter(eligible);
      for (const inst of running) add(inst.config.id, `@${name}*`, true);
      if (!running.length && !exact) roleProblem(`@${name}*`, name);
    } else if (exact) {
      add(exact.id);
    } else if (rolesAll.has(name)) {
      const pool = rolesAll.get(name).filter(eligible);
      const pick = pool.slice().sort((a, b) => (a.state.run_id ? 1 : 0) - (b.state.run_id ? 1 : 0) || a.state.queue - b.state.queue)[0];
      if (pick) add(pick.config.id, `role @${name} → least busy of ${pool.length}`, true);
      else roleProblem(`@${name}`, name);
    } else if (reachById.has(resolved)) {
      add(reachById.get(resolved).id);
    } else if (roster && (roster.kicked.includes(resolved) || roster.members.includes(resolved) || roster.available?.includes(resolved))) {
      add(resolved);
    } else {
      const candidateIds = new Set([
        ...byId.keys(), ...rolesAll.keys(), ...reachById.keys(),
        ...(roster?.members || []), ...(roster?.kicked || []), ...(roster?.available || []),
      ]);
      candidateIds.delete('system');
      const fix = closest(name, [...candidateIds]);
      pushProblem(`@${match[1]}${star ? '*' : ''}`, `@${match[1]} isn't anyone here, so it notifies nobody`, fix ? `@${fix}` : null);
    }
  }

  const collectRoomAudience = () => {
    const seen = new Set();
    const out = [];
    const skipId = (low) => !low || low === 'system' || low === senderLower || low === humanLower;
    const pushTarget = (rawId) => {
      const clean = String(rawId || '').trim();
      const low = clean.toLowerCase();
      if (skipId(low) || seen.has(low) || isRemoved(findAgent(clean, low))) return;
      seen.add(low);
      out.push(describeRecipient(clean, '', undefined));
    };
    if (Array.isArray(roster?.effective_all)) {
      for (const id of roster.effective_all) pushTarget(id);
    } else {
      const ids = [];
      for (const a of agents) {
        const low = lower(a?.id);
        if (skipId(low) || isRemoved(a) || blockedReasonFor(a.id)) continue;
        if (!managed[a.id] && !a.metadata?.managed && a.metadata?.instance_uid) continue;
        const mInst = managed[a.id];
        if (mInst && !eligible(mInst)) continue;
        if (!mInst && !a.metadata?.managed) {
          const st = reachById.get(low)?.state;
          if (membershipOf(a.id, { agent: a }) !== 'member' && lower(a.status) === 'offline' && st !== 'listening' && st !== 'push') continue;
        }
        ids.push(a.id);
      }
      for (const r of reachAgents) {
        if (!skipId(lower(r?.id)) && !blockedReasonFor(r.id) && membershipOf(r.id) === 'member') ids.push(r.id);
      }
      for (const mid of roster?.members || []) if (!blockedReasonFor(mid)) ids.push(mid);
      ids.sort((a, b) => String(a).localeCompare(String(b)));
      for (const id of ids) pushTarget(id);
    }
    return out;
  };

  const directRecipients = [...recipients.values()];
  if (sender === defaultHuman || teammate) {
    for (const inst of Object.values(managed)) {
      if (inst.config.trigger === 'channel' && eligible(inst)) add(inst.config.id, `listens in #${channel}`, true);
    }
  }
  if (sender === defaultHuman) {
    if (
      channelAutoNotify &&
      !everyone &&
      !sawAnyMention &&
      directRecipients.length === 0 &&
      problems.length === 0 &&
      !/^\s*\//.test(String(text || ''))
    ) {
      for (const target of collectRoomAudience()) add(target.id, 'auto-notify');
    }
  }

  const everyoneRuns = everyone ? Object.values(managed).filter(eligible).length : 0;
  const everyoneTargets = everyone ? collectRoomAudience() : [];

  // A draft that reaches nobody: offer the AIs in this room that can answer by themselves, most recently active first.
  const unheard = !recipients.size && !everyone && !problems.length && /^\s*[^\s/]/.test(String(text || ''));
  const canAnswer = (r) => r.run === true || (!r.inboxOnly && ['listening', 'push', 'auto_wake'].includes(r.reachState));
  const recency = (r) => (askFirst.includes(r.id) ? askFirst.indexOf(r.id) : askFirst.length);
  const roomAis = unheard ? collectRoomAudience().filter((r) => !findAgent(r.id)?.metadata?.teammate) : [];
  const askable = roomAis.filter(canAnswer).sort((a, b) => recency(a) - recency(b)).map((r) => r.id);
  const unable = !unheard || askable.length ? '' : runnersPaused && Object.values(managed).some(eligible) ? 'paused' : roomAis.length ? 'other' : '';

  return {
    recipients: [...recipients.values()], directRecipients, problems, unheard, askable, unable,
    everyone, everyoneRuns, everyoneTargets, channel, channelLabel: displayChannel, restricted,
  };
}

export function blindDraftPlan(result, defaultHuman = 'human') {
  const requested = [...result.directRecipients, ...result.everyoneTargets];
  const ids = [...new Set(requested.filter((r) => !r.blockedInChannel && r.id && r.id !== defaultHuman).map((r) => r.id))];
  const hint = requested.some((r) => r.blockedInChannel)
    ? 'Add the missing AI to this room or remove its mention.'
    : ids.length < 2 ? (ids.length ? 'Mention one more AI to compare answers.' : 'Mention two AIs to compare answers.') : '';
  return { ids, hint };
}

function reachabilityPresentation(r) {
  const mk = (dot, text, tip) => ({ dot, text, tip });
  if (r.authPaused) return mk('failed', 'needs sign-in', 'It could not sign in. Sign in to its CLI again or check its API key in Agents, then click Wake.');
  if (r.budgetPaused) return mk('failed', 'budget paused', 'It reached its spending cap. Raise or clear the cap in Agents.');
  if (r.runnersPaused) return mk('manual', 'agents paused', 'All agents are paused. The message waits until you resume them.');
  if (r.isBusy && r.run === true) {
    return mk('listening', r.deliveryMode === 'queue' ? 'busy · will queue' : 'busy · will steer', 'Working now. It gets this when its turn ends.');
  }
  if (r.inboxOnly) return mk('manual', 'inbox', r.reachDetail || 'It sees this when it next checks Agent Hub.');
  const known = REACH_META[r.reachState];
  if (known) return mk(known[0], known[1], r.reachState === 'auto_wake' ? known[2] : r.reachDetail || known[2]);
  if (r.reachState !== 'manual') return null;
  if (r.circuitOpen) return mk('failed', 'wake paused', r.reachDetail || 'Its last wakes failed, so Auto-Wake stopped trying. Click Wake to retry.');
  if (r.cliId && r.autoWake === false) {
    return mk('manual', 'manual', r.reachDetail || 'Auto-Wake is off for this AI. Click Wake after sending.');
  }
  return mk('manual', 'offline', r.reachDetail || 'Its app is not connected. It sees this when it next checks Agent Hub.');
}

export function renderNotifyBar(result, { uiMode = 'full', owner = true } = {}) {
  const { recipients = [], problems = [], unheard = false, askable = [], everyone = false, everyoneTargets = [], channel = 'general', channelLabel = '' } = result || {};
  if (!recipients.length && !problems.length && !everyone && !unheard) return '';
  const chDisplay = channelLabel || channel || 'general';
  const isSimple = uiMode === 'simple';
  const emptyRoom = `<span class="notify-empty-room" role="status">No AIs in #${escHtml(chDisplay)} yet` +
    `${owner ? ' <button type="button" class="notify-manage-link is-cta" data-open-room-roster="add">Add AI</button>' : ''}</span>`;

  if (unheard) {
    const nobody = (text, attr, label) => `<span class="notify-empty-room" role="status">${text} ` +
      `<button type="button" class="notify-manage-link is-cta" data-owner-only="1" ${attr}>${label}</button></span>`;
    if (result.unable === 'paused') return nobody('Agents paused', 'data-resume-agents="1"', 'Resume all');
    if (result.unable) return nobody(`No AI in #${escHtml(chDisplay)} can answer right now`, 'data-open-room-roster="add"', 'Add AI');
    return askable.length
      ? `<span class="notify-label">Mention an AI to get a reply:</span>${askable.slice(0, 4).map((id) =>
        `<button type="button" class="notify-chip notify-ask" data-insert-mention="${escHtml(id)}" title="Add @${escHtml(id)} to this message">@${escHtml(id)}</button>`).join('')}`
      : emptyRoom;
  }

  const reachChip = (cls, dot, id, stateText, tip, tail = '') =>
    `<span class="notify-chip ${cls}" title="${escHtml(tip)}">` +
    `<span class="reach-dot reach-dot-${escHtml(dot)}" aria-hidden="true"></span>` +
    `<span class="notify-reach-main"><span class="mono-meta">@${escHtml(id)}</span> ` +
    `<span class="notify-reach-sep" aria-hidden="true">·</span> ` +
    `<span class="notify-reach-state">${escHtml(stateText)}</span></span>${tail}</span>`;

  const renderChip = (r) => {
    if (r.blockedInChannel) {
      const targetCh = r.blockedChannel || channel || 'general';
      const targetChLabel = r.blockedChannelLabel || chDisplay;
      const tip = r.blockedInChannel === 'kicked'
        ? `@${r.id} was removed from #${targetChLabel}`
        : `Only AIs ${owner ? 'you' : 'the owner'} added can answer in #${targetChLabel}`;
      const btn = !owner ? '' : ` <button type="button" class="btn-secondary btn-xs notify-inline-add-btn"` +
        ` data-add-agent="${escHtml(r.id)}" data-add-channel="${escHtml(targetCh)}">+ Add</button>`;
      return reachChip('notify-blocked', 'blocked', r.id, `not in #${targetChLabel}`, tip, btn);
    }
    if (r.run !== false || r.authPaused || r.budgetPaused || r.runnersPaused) {
      const rp = reachabilityPresentation(r);
      if (rp) {
        const tip = [rp.tip, r.via, !isSimple ? r.label : ''].filter(Boolean).join(' · ');
        const via = !isSimple && r.via ? `<span class="notify-via">${escHtml(r.via)}</span>` : '';
        return reachChip(`notify-reach-${escHtml(rp.dot)}`, rp.dot, r.id, rp.text, tip, via);
      }
    }
    const cls = r.run === false ? 'notify-inbox' : `notify-${escHtml(r.kind)}`;
    const outcome = r.run === true ? 'starts a run' : r.run === false ? 'inbox only' : '';
    const tip = [r.note, r.via, r.label].filter(Boolean).join(' · ');
    const tail = r.note ? `<span class="notify-note">${escHtml(r.note)}</span>` : r.via ? `<span class="notify-via">${escHtml(r.via)}</span>` : '';
    const kindText = escHtml([r.label, outcome].filter(Boolean).join(' · '));
    return `<span class="notify-chip ${cls}" title="${escHtml(tip)}">${r.name ? `<strong>${escHtml(r.name)}</strong> ` : ''}` +
      `<span class="mono-meta">@${escHtml(r.id)}</span> <span class="notify-kind">${kindText}</span>${tail}</span>`;
  };

  const warn = problems.map((p) => {
    const to = p.fix ? escHtml(p.fix) : '';
    return `<span class="notify-problem" role="alert">⚠ ${escHtml(p.message)} ` +
      `<button type="button" class="btn-secondary btn-xs" data-fix-token="${escHtml(p.token)}" data-fix-to="${to}">` +
      `${p.fix ? `Use ${to}` : 'Remove'}</button></span>`;
  }).join('');

  if (everyone) {
    const allIds = new Set(everyoneTargets.map((t) => lower(t.id)));
    const extraChips = recipients.filter((r) => r.blockedInChannel || r.run === false || !allIds.has(lower(r.id))).map(renderChip).join('');
    if (everyoneTargets.length > 0) {
      return `<span class="notify-label">Will notify (${everyoneTargets.length} in #${escHtml(chDisplay)}):</span>` +
        `${everyoneTargets.map(renderChip).join('')}${extraChips}` +
        `${owner ? '<button type="button" class="notify-manage-link" data-open-room-roster="1">Manage room</button>' : ''}${warn}`;
    }
    return `${emptyRoom}${extraChips}${warn}`;
  }

  return `${recipients.length ? `<span class="notify-label">Will notify:</span>${recipients.map(renderChip).join('')}` : ''}${warn}`;
}
