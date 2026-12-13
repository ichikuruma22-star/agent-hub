// Command Board: at-a-glance mission control across agents, approvals, scopes, handoffs, usage, and jobs.
import { iconSvg } from './icons.js';
import { escHtml } from './markdown.js';
import {
  agentBadges, agentHueClass, avatar, formatRelativeTime, formatTime,
  messageAcknowledgements, presence, reachBadgeInfo, renderHandoffCard, statusText,
} from './views.js';
import { isActiveClaim } from './ux.js';

const STATUS_RANK = {
  awaiting_approval: 0, budget_paused: 1, auth_paused: 1, model_unavailable: 1,
  working: 2, running: 2, listening: 3, waiting: 3, online: 4, idle: 5, disabled: 6, offline: 7,
};
const JOB_STATUS_CLS = { running: 'st-active', scheduled: 'sev-info', failed: 'sev-high', crashed: 'sev-high', interrupted: 'sev-medium' };
const JOB_FORM_INPUTS = [
  ['name', 'Job name', 'field-input compact', 'required maxlength="80" placeholder="Job name (e.g. Test Watcher)"'],
  ['command', 'Command', 'field-input compact mono-input', 'required maxlength="260" placeholder="Command (e.g. node, npm)"'],
  ['args', 'Arguments', 'field-input compact mono-input', 'maxlength="500" placeholder="Args (space-separated, optional)"'],
  ['cwd', 'Working folder', 'field-input compact mono-input', 'maxlength="500" placeholder="Working folder (defaults to Hub folder)"'],
];

const agentStatus = (agent, managed, liveRun) =>
  liveRun ? (liveRun.status === 'running' ? 'working' : liveRun.status) : presence(agent, managed);
const fmtUsdVal = (v) => { const n = Number(v || 0); return n >= 0.0001 ? `$${n.toFixed(n < 0.01 ? 4 : 2)}` : '$0.00'; };
const fmtTokCompact = (n) => {
  const v = Number(n || 0);
  return v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}M` : v >= 1_000 ? `${(v / 1_000).toFixed(1)}k` : String(Math.round(v));
};
const btn = (cls, attrs, label) => `<button type="button" class="${cls}" ${attrs}>${label}</button>`;
const jumpBtn = (seq, ch, label, cls = 'btn-secondary btn-xs') =>
  btn(cls, `data-board-jump-msg="${Number(seq)}" data-board-ch="${escHtml(ch)}"`, label);
const boardCard = ({ cls = '', head, extra = '', title, sub = '', footLeft, footRight = '' }) =>
  `<article class="board-card ${cls}"><div class="board-card-head">${head}</div>${extra}<div class="board-card-title">${title}</div>${sub}<div class="board-card-foot">${footLeft}${footRight}</div></article>`;

/** Pure data model builder for the Command Board so sorting/filtering rules stay unit-testable. */
export function buildBoardModel({
  agents = [], managed = {}, liveRuns = [], approvals = [], recovery = [], claims = [],
  messages = [], findings = [], defaultHuman = 'human', viewer = defaultHuman, reachability = null,
} = {}) {
  const reachById = new Map((reachability?.agents || []).map((entry) => [entry.id, entry]));
  const runByAgent = new Map(liveRuns.map((r) => [r.agent, r]));
  const activeClaimCounts = new Map();
  const activeWork = claims.filter(isActiveClaim).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  for (const cl of activeWork) activeClaimCounts.set(cl.owner, (activeClaimCounts.get(cl.owner) || 0) + 1);

  const team = agents
    .filter((a) => a.id !== 'system' && a.id !== defaultHuman && !a.metadata?.retired_at && !a.metadata?.removed_at)
    .map((a) => {
      const m = managed[a.id] || null;
      const run = runByAgent.get(a.id) || null;
      const pendingApproval = approvals.find((ap) => ap.agent_id === a.id && ap.status === 'pending') || null;
      return {
        agent: a, reach: reachById.get(a.id), managed: m, run, pendingApproval,
        status: pendingApproval ? 'awaiting_approval' : agentStatus(a, m, run),
        step: run?.activity?.findLast?.((x) => x.status === 'running') || null,
        claimCount: activeClaimCounts.get(a.id) || 0,
      };
    })
    .sort((a, b) => (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9) || a.agent.id.localeCompare(b.agent.id));

  const pendingApprovals = approvals.filter((a) => a.status === 'pending').sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const humanMentions = messages.filter((m) => {
    if (m.deleted_at || m.sender === viewer || m.sender === 'system') return false;
    const targets = new Set([...(m.mentions || []), ...(m.to || [])]);
    return targets.has(viewer) && !messageAcknowledgements(m).has(viewer.toLowerCase()) && !['done', 'approved'].some((k) => m.reactions?.[k]?.includes(viewer));
  }).slice(-8).reverse();

  const handoffs = messages.filter((m) => !m.deleted_at && m.kind === 'handoff');
  const completedBy = (m) => m.reactions?.done?.[0] || m.reactions?.approved?.[0];
  const openHandoffs = handoffs.filter((m) => !completedBy(m)).slice(-12).reverse();
  const recentDone = [
    ...claims.filter((c) => c.status === 'done').slice(0, 6).map((c) => ({ kind: 'claim', time: c.updated_at, title: c.target, owner: c.owner, project: c.project || c.contest || 'general', data: c })),
    ...handoffs.filter(completedBy).slice(-6).map((m) => ({ kind: 'handoff', time: m.created_at, title: m.subject || m.body || 'Handoff', owner: completedBy(m), channel: m.channel, seq: m.seq, data: m })),
    ...messages.filter((m) => !m.deleted_at && m.kind === 'decision').slice(-6).map((m) => ({ kind: 'decision', time: m.created_at, title: m.subject || m.body.slice(0, 90), owner: m.sender, channel: m.channel, seq: m.seq, data: m })),
    ...findings.slice(0, 6).map((f) => ({ kind: 'ledger', time: f.updated_at || f.created_at, title: f.title, owner: f.owner || 'team', severity: f.severity, status: f.status, data: f })),
  ].sort((a, b) => String(b.time || '').localeCompare(String(a.time || ''))).slice(0, 12);

  return {
    team, pendingApprovals, recovery, humanMentions, viewer, activeWork, openHandoffs, recentDone,
    pinnedMessages: messages.filter((m) => !m.deleted_at && m.pinned).slice(-6).reverse(),
  };
}

/** Render the Cost & Usage Dashboard panel for Command Board (strict CSP, native <progress>). */
export function renderUsagePanel(usage, { paused = false } = {}) {
  if (!usage?.totals) return '';
  const t = usage.totals;
  const days = Number(usage.days || 7);
  const agents = (usage.by_agent || []).filter((a) => a.daily_budget_usd > 0 || a.spent_usd > 0 || a.runs > 0);
  const hasActivity = Number(t.runs || 0) > 0 || Number(t.spent_usd || 0) > 0 || agents.length > 0;
  const totalIn = Number(t.input_tokens || 0);
  const totalOut = Number(t.output_tokens || 0);

  const kpisHtml = `<div class="usage-kpis">${[
    ['Today', fmtUsdVal(t.today_usd), `${t.today_runs} runs`],
    [`Last ${days} days`, fmtUsdVal(t.spent_usd), `${t.runs} runs`],
    [`Tokens (${days}d)`, fmtTokCompact(totalIn + totalOut), `${fmtTokCompact(totalIn)} in · ${fmtTokCompact(totalOut)} out`],
  ].map(([lbl, val, sub]) => `<div class="usage-kpi"><span class="mono-meta">${lbl}</span><strong>${escHtml(val)}</strong><span class="mono-meta">${escHtml(sub)}</span></div>`).join('')}</div>`;

  const agentRows = agents.length
    ? agents.slice(0, 8).map((a) => {
        const cap = a.daily_budget_usd > 0 ? Number(a.daily_budget_usd) : null;
        const pct = cap !== null ? Math.min(100, Math.floor((Number(a.today_usd || 0) * 1000) / cap) / 10) : 0;
        const meterCls = a.exceeded ? 'is-exceeded' : cap != null && pct >= 80 ? 'is-warn' : '';
        const totalTok = Number(a.input_tokens || 0) + Number(a.output_tokens || 0);
        const capText = cap != null ? `${fmtUsdVal(a.today_usd)} / $${cap.toFixed(2)} daily cap` : `${fmtUsdVal(a.spent_usd)} (${days}d)`;
        return `<div class="usage-agent-row">
          <div class="usage-agent-head">
            <button type="button" class="usage-agent-name" data-inspect-agent="${escHtml(a.agent_id)}">@${escHtml(a.agent_id)}</button>
            ${a.exceeded ? '<span class="tag-pill sev-high">Cap hit</span>' : ''}
            <span class="mono-meta">${escHtml(capText)}</span>
          </div>
          ${cap > 0 ? `<progress class="usage-meter ${meterCls}" value="${pct}" max="100" aria-label="Daily spend for @${escHtml(a.agent_id)} across all workspaces"></progress>` : ''}
          <div class="usage-agent-meta mono-meta">${a.runs} ${a.runs === 1 ? 'run' : 'runs'}${totalTok > 0 ? ` · ${fmtTokCompact(totalTok)} tokens` : ''}</div>
        </div>`;
      }).join('')
    : '<p class="mono-meta">No managed agent spend recorded in this window yet.</p>';

  if (!hasActivity) {
    return `<details class="board-disclosure board-usage-collapsed" aria-label="Cost and usage dashboard">
      <summary class="board-disclosure-head">
        <span class="board-disclosure-title">Cost &amp; Usage (${days}d)</span>
        <span class="mono-meta">${paused ? 'Paused · ' : ''}${escHtml(fmtUsdVal(t.spent_usd))} · ${Number(t.runs || 0)} runs</span>
      </summary>
      <div class="board-disclosure-body">${kpisHtml}<div class="usage-agents">${agentRows}</div></div>
    </details>`;
  }

  const dayPills = (usage.daily || []).map((d) =>
    `<div class="usage-day-pill${d.runs > 0 || d.spent_usd > 0 ? ' has-activity' : ''}">` +
    `<span class="usage-day-date">${escHtml(String(d.date || '').slice(5))}</span>` +
    `<strong class="usage-day-val">${escHtml(fmtUsdVal(d.spent_usd))}</strong>` +
    `<span class="mono-meta">${d.runs}r</span></div>`,
  ).join('');
  return `<section class="board-section board-usage" aria-label="Cost and usage dashboard">
    <div class="board-section-head"><h3>Cost &amp; Usage (${days}d)</h3><span class="mono-meta">${paused ? 'Runners paused · ' : ''}All workspaces · UTC</span></div>
    ${kpisHtml}<div class="usage-agents">${agentRows}</div>${dayPills ? `<div class="usage-days">${dayPills}</div>` : ''}
  </section>`;
}

/** Render low-disk health warnings from GET /api/runner/system (hidden when healthy). */
export function renderDiskAlert(system) {
  const warnings = Array.isArray(system?.warnings) ? system.warnings : [];
  if (!warnings.length) return '';
  const critical = system.status === 'critical' || warnings.some((w) => w.level === 'critical');
  return `<section class="board-disk-alert ${critical ? 'is-critical' : 'is-warn'}" role="status" aria-label="Disk space warning">
    <div class="board-disk-head">${iconSvg('alert')} <strong>${critical ? 'Critical disk space' : 'Low disk space warning'}</strong></div>
    <ul>${warnings.map((w) => `<li>${escHtml(w.message || '')}</li>`).join('')}</ul>
  </section>`;
}

/** Render the supervised background jobs & watchers panel for Command Board (strict CSP). */
export function renderJobsPanel(jobs = [], { showForm = false, selectedJobId = null, selectedJobLogs = null } = {}) {
  const list = Array.isArray(jobs) ? jobs : [];
  if (!list.length && !showForm) {
    return `<section class="board-section board-jobs-compact" aria-label="Supervised background jobs">
      <span class="board-disclosure-title">Background Jobs</span><span class="mono-meta">0 active</span>
      ${btn('btn-secondary btn-xs', 'data-board-toggle-job-form="1"', '+ New Job')}
    </section>`;
  }
  const runningCount = list.filter((j) => j.status === 'running' || j.status === 'scheduled').length;
  const formHtml = showForm
    ? `<form id="boardJobForm" class="board-job-form">
        <div class="board-job-grid">
          ${JOB_FORM_INPUTS.map(([n, lbl, cls, attrs]) => `<input name="${n}" aria-label="${lbl}" class="${cls}" type="text" ${attrs} />`).join('')}
          <select name="restart_policy" class="field-select compact" aria-label="Restart policy">
            <option value="on-failure">Restart on failure</option>
            <option value="always">Always restart</option>
            <option value="never">Never restart</option>
          </select>
          <input name="interval_sec" aria-label="Interval in seconds" class="field-input compact mono-input"
            type="number" min="0" max="86400" value="0" placeholder="Interval sec (0 = daemon)"
            title="0 for continuous daemon, or seconds between runs" />
        </div>
        <div class="board-job-form-foot">
          <label class="check-row"><input name="auto_start" type="checkbox" /><span>Auto-start on Hub boot</span></label>
          <label class="check-row"><input name="start" type="checkbox" checked /><span>Start immediately</span></label>
          <span class="flex-1"></span>
          ${btn('btn-secondary btn-xs', 'data-board-toggle-job-form="0"', 'Cancel')}
          <button type="submit" class="btn-primary btn-xs">Create Job</button>
        </div>
      </form>`
    : '';

  const rowsHtml = list.length
    ? list.map((j) => {
        const active = j.status === 'running' || j.status === 'scheduled';
        const id = escHtml(j.id);
        const meta = [
          j.interval_sec > 0 ? `every ${j.interval_sec}s` : `policy: ${j.restart_policy}`,
          j.pid ? `pid ${j.pid}` : '', j.last_exit_code != null ? `exit ${j.last_exit_code}` : '',
          j.restart_count > 0 ? `${j.restart_count} ${j.interval_sec > 0 ? 'runs' : 'restarts'}` : '', j.auto_start ? 'auto-start' : '',
        ].filter(Boolean).join(' · ');
        const logsOpen = selectedJobId === j.id;
        const logsBlock = logsOpen
          ? `<div class="job-logs-box">${selectedJobLogs?.length
              ? `<pre class="job-logs-pre">${selectedJobLogs.map((l) =>
                  `<span class="job-log-line is-${escHtml(l.stream || 'stdout')}">${escHtml(`[${formatTime(l.at)}] ${l.text}`)}</span>`).join('\n')}</pre>`
              : '<p class="mono-meta">No output captured yet.</p>'}</div>`
          : '';
        return `<article class="board-job-row" data-job-id="${id}">
          <div class="board-job-main">
            <div class="board-job-head"><strong>${escHtml(j.name)}</strong><span class="tag-pill ${JOB_STATUS_CLS[j.status] || ''}">${escHtml(j.status)}</span><span class="mono-meta">${escHtml(meta)}</span></div>
            <code class="board-job-cmd">${escHtml([j.command, ...(j.args || [])].join(' ').slice(0, 180))}</code>${logsBlock}
          </div>
          <div class="board-job-actions">
            ${active
              ? btn('btn-danger btn-xs', `data-job-action="stop" data-job-id="${id}"`, 'Stop') +
                btn('btn-secondary btn-xs', `data-job-action="restart" data-job-id="${id}"`, 'Restart')
              : btn('btn-primary btn-xs', `data-job-action="start" data-job-id="${id}"`, 'Start')}
            ${btn('btn-secondary btn-xs', `data-job-logs="${id}"`, logsOpen ? 'Hide logs' : 'Logs')}
            ${btn('btn-secondary btn-xs', `data-job-action="delete" data-job-id="${id}"`, 'Delete')}
          </div>
        </article>`;
      }).join('')
    : '<p class="mono-meta">No supervised background jobs configured yet. Add watchers, test runners, or periodic scripts managed directly by Agent Hub.</p>';

  return `<section class="board-section board-jobs" aria-label="Supervised background jobs">
    <div class="board-section-head">
      <h3>Background Jobs &amp; Watchers</h3>
      <div class="board-jobs-head-right">
        <span class="mono-meta">${runningCount} active · ${list.length} total</span>
        ${btn('btn-secondary btn-xs', `data-board-toggle-job-form="${showForm ? '0' : '1'}"`, showForm ? 'Close' : '+ New Job')}
      </div>
    </div>
    ${formHtml}<div class="board-jobs-list">${rowsHtml}</div>
  </section>`;
}

const capColumnItems = (items, emptyHtml, limit = 4) => {
  if (!items.length) return emptyHtml;
  if (items.length <= limit) return items.join('');
  return `${items.slice(0, limit).join('')}<details class="board-col-more">` +
    `<summary>Show ${items.length - limit} more</summary><div class="board-col-body">${items.slice(limit).join('')}</div></details>`;
};

export function renderBoardView(model, {
  defaultHuman = 'human', channelLabel = (name) => name, runnersEnabled = false, paused = false,
  usage = null, system = null, jobs = null, showJobForm = false, selectedJobId = null, selectedJobLogs = null,
} = {}) {
  const needsCount = model.pendingApprovals.length + model.recovery.length + model.humanMentions.length;

  const renderTile = ({ agent: a, managed: m, run, status, step, pendingApproval, claimCount, reach }) => {
    const c = m?.config;
    const id = escHtml(a.id);
    const badge = !run && ['idle', 'online', 'listening'].includes(status) ? reachBadgeInfo(reach) : null;
    const statusLabel = badge?.label || statusText(status);
    const sub = c ? [c.provider, c.model || 'default', c.effort].filter(Boolean).join(' · ') : [a.client, a.model].filter(Boolean).join(' · ') || 'connected agent';
    const activityLine = pendingApproval ? `Needs approval: ${pendingApproval.tool_name}`
      : step ? `${step.name}${step.summary ? ` — ${step.summary}` : ''}`
      : run?.text ? 'Writing a reply…'
      : status === 'model_unavailable' ? 'Last run failed. Choose another model in Agents and retry.'
      : a.focus || a.role || (reach?.inbox_only ? 'Checks messages when connected' : '');
    const primaryBtn = pendingApproval ? btn('btn-primary btn-xs', `data-board-jump-approval="${escHtml(pendingApproval.id)}"`, `${iconSvg('shield')} Review`)
      : run ? btn('btn-danger btn-xs', `data-kitchen-stop="${id}"`, `${iconSvg('stop')} Stop`)
      : btn('btn-secondary btn-xs', `data-board-ping="${id}" aria-label="Mention @${id}"`, '@');
    return `<article class="board-agent-tile ${agentHueClass(a.id)} ${status === 'awaiting_approval' ? 'needs-approval' : ''} ${status === 'offline' ? 'is-offline' : ''}" data-board-agent="${id}">
      <div class="board-tile-head">
        ${avatar(a, c, status, defaultHuman)}
        <div class="board-tile-id"><strong title="@${id}">@${id}</strong><span class="mono-meta">${escHtml([a.display_name !== a.id && a.display_name, sub].filter(Boolean).join(' · '))}</span></div>
        <span class="presence-pill presence-${escHtml(badge?.cls || status)}" title="${escHtml(badge?.tip || statusLabel)}"><span class="p-dot" aria-hidden="true"></span><span>${escHtml(statusLabel)}</span></span>
      </div>
      <p class="board-tile-focus" title="${escHtml(activityLine)}">${escHtml(activityLine.slice(0, 120))}</p>
      <div class="board-tile-actions">
        ${agentBadges(a, c, defaultHuman)}
        ${claimCount ? `<span class="tag-pill st-active">${claimCount} ${claimCount === 1 ? 'scope' : 'scopes'}</span>` : ''}
        <span class="flex-1"></span>
        ${primaryBtn}${btn('btn-secondary btn-xs', `data-inspect-agent="${id}"`, `${iconSvg('sliders')} Inspect`)}
      </div>
    </article>`;
  };

  const activeTeam = model.team.filter((t) => t.status !== 'offline' && t.status !== 'disabled');
  const offlineTeam = model.team.filter((t) => t.status === 'offline' || t.status === 'disabled');
  const activeTeamHtml = activeTeam.length
    ? `<div class="board-team-grid">${activeTeam.map(renderTile).join('')}</div>`
    : '<p class="mono-meta">No agents currently online.</p>';
  const offlineTeamHtml = offlineTeam.length
    ? `<details class="board-disclosure board-offline-fold">
        <summary class="board-disclosure-head">
          <span class="board-disclosure-title">Offline (${offlineTeam.length})</span>
          <span class="mono-meta">${offlineTeam.map((t) => `@${escHtml(t.agent.id)}`).join(', ')}</span>
        </summary>
        <div class="board-team-grid board-disclosure-body">${offlineTeam.map(renderTile).join('')}</div>
      </details>`
    : '';
  const teamTiles = model.team.length
    ? `${activeTeamHtml}${offlineTeamHtml}`
    : '<div class="empty-state compact"><h3>No active runners yet</h3><p>Add a managed agent or connect Claude Code, Codex, or Antigravity over MCP.</p></div>';

  const needsItems = [
    ...model.pendingApprovals.map((ap) => boardCard({
      cls: 'board-card-amber',
      head: `<span class="tag-pill sev-medium">${iconSvg('shield')} Approval</span><span class="mono-meta">@${escHtml(ap.agent_id)}</span>`,
      title: `${escHtml(ap.tool_name)}${ap.summary ? `: ${escHtml(ap.summary.slice(0, 90))}` : ''}`,
      footLeft: `<span class="mono-meta">${escHtml(formatRelativeTime(ap.created_at))}</span>`,
      footRight: btn('btn-primary btn-xs', `data-board-jump-approval="${escHtml(ap.id)}"`, 'Review'),
    })),
    ...model.recovery.map((r) => boardCard({
      cls: 'board-card-amber',
      head: `<span class="tag-pill sev-medium">Interrupted</span><span class="mono-meta">@${escHtml(r.agent_id)} · #${escHtml(channelLabel(r.channel))}</span>`,
      title: r.status === 'not_started' ? 'Queued request never started' : 'Run stopped mid-flight on restart',
      footLeft: r.trigger_seq ? jumpBtn(r.trigger_seq, r.channel, `#${Number(r.trigger_seq)}`, 'tag-pill clickable') : '<span></span>',
      footRight: btn('btn-secondary btn-xs', `data-board-go-chat="${escHtml(r.channel)}"`, 'Open room'),
    })),
    ...model.humanMentions.map((m) => boardCard({
      cls: agentHueClass(m.sender),
      head: `<span class="tag-pill">@${escHtml(m.sender)}</span><span class="mono-meta">#${escHtml(channelLabel(m.channel))} · #${Number(m.seq)}</span>`,
      title: escHtml((m.subject || m.body || '').slice(0, 120)),
      footLeft: `<span class="mono-meta">${escHtml(formatRelativeTime(m.created_at))}</span>`,
      footRight: `<div class="board-card-btns">${btn('btn-secondary btn-xs', `data-board-ack="${Number(m.seq)}" aria-label="Acknowledge message #${Number(m.seq)}"`, 'Ack')}${jumpBtn(m.seq, m.channel, 'Jump')}</div>`,
    })),
  ];

  const activeItems = model.activeWork.map((cl) => {
    const meta = [`@${cl.owner}`, cl.project || cl.contest || 'general', cl.expires_at ? `until ${formatTime(cl.expires_at)}` : ''].filter(Boolean).join(' · ');
    const ek = escHtml(cl.scope_key);
    return boardCard({
      cls: agentHueClass(cl.owner), head: `<span class="mono-meta">${escHtml(meta)}</span>`, title: escHtml(cl.target),
      sub: cl.summary ? `<p class="board-card-sub">${escHtml(cl.summary.slice(0, 110))}</p>` : '',
      footLeft: `<span class="mono-meta">${escHtml(formatRelativeTime(cl.updated_at))}</span>`,
      footRight: `<div class="board-card-btns">${btn('btn-secondary btn-xs', `data-board-claim-status="done" data-key="${ek}"`, 'Done')}${btn('btn-secondary btn-xs', `data-board-claim-status="blocked" data-key="${ek}"`, 'Blocked')}</div>`,
    });
  });

  const handoffItems = model.openHandoffs.map((m) => {
    const toList = [...new Set([...(m.to || []), ...(m.mentions || [])])].filter(Boolean);
    const route = toList.length ? `@${m.sender} → ${toList.map((t) => `@${t}`).join(', ')}` : `@${m.sender}`;
    const acks = messageAcknowledgements(m);
    const viewer = model.viewer || defaultHuman;
    const canAck = m.sender !== viewer && !acks.has(viewer.toLowerCase());
    const names = [...acks.values()].map(({ id }) => `@${id}`).join(', ');
    const seq = Number(m.seq);
    return boardCard({
      cls: `board-card-handoff ${agentHueClass(m.sender)}`,
      head: `<span class="mono-meta">${escHtml(route)} · #${escHtml(channelLabel(m.channel))}</span>`,
      extra: m.meta?.handoff ? renderHandoffCard(m.meta.handoff) : '',
      title: escHtml((m.subject || m.body || '').slice(0, 120)),
      sub: names ? `<span class="mono-meta board-ack-names">Acknowledged by ${escHtml(names)}</span>` : '',
      footLeft: `<span class="mono-meta">#${seq} · ${escHtml(formatRelativeTime(m.created_at))}</span>`,
      footRight: `<div class="board-card-btns">${
        canAck
          ? btn('btn-secondary btn-xs', `data-board-ack="${seq}" aria-label="Acknowledge handoff #${seq}"`, 'Ack')
          : btn('btn-secondary btn-xs', `data-board-done="${seq}" aria-label="Mark handoff #${seq} done"`, 'Mark done')
      }${jumpBtn(seq, m.channel, 'Open')}</div>`,
    });
  });

  const doneItems = model.recentDone.map((item) => {
    const badge = item.kind === 'claim' ? 'Scope done' : item.kind === 'decision' ? 'Decision'
      : item.kind === 'handoff' ? (item.data.reactions?.done?.length ? 'Handoff done' : 'Handoff approved') : `Ledger · ${item.severity || 'info'}`;
    return boardCard({
      cls: agentHueClass(item.owner),
      head: `<span class="tag-pill st-active">${escHtml(badge)}</span><span class="mono-meta">@${escHtml(item.owner)}</span>`,
      title: escHtml(String(item.title || '').slice(0, 120)),
      footLeft: `<span class="mono-meta">${item.kind === 'handoff' ? 'Posted ' : ''}${escHtml(formatRelativeTime(item.time))}</span>`,
      footRight: item.seq ? jumpBtn(item.seq, item.channel, `#${Number(item.seq)}`) : '',
    });
  });

  const columns = [
    ['Requests', `<span class="nav-badge ${needsCount ? '' : 'hidden'}">${needsCount}</span>`, needsItems, 'No mentions, approvals or interrupted runs.'],
    ['Active Work', `<span class="mono-meta">${activeItems.length}</span>`, activeItems, 'No active scope claims.'],
    ['Open Handoffs', `<span class="mono-meta">${handoffItems.length}</span>`, handoffItems, 'No open handoffs.'],
    ['Recently Completed', `<span class="mono-meta">${doneItems.length}</span>`, doneItems, 'No recent completions.'],
  ];
  const pinnedHtml = model.pinnedMessages.map((m) =>
    jumpBtn(m.seq, m.channel, `${iconSvg('pin')} <strong>#${Number(m.seq)}</strong> <span>${escHtml((m.subject || m.body || '').slice(0, 72))}</span>`, 'board-pin-chip'),
  ).join('');

  const pauseToggleBtn = !runnersEnabled ? ''
    : paused ? btn('btn-primary btn-xs', 'data-board-resume="1"', `${iconSvg('zap')} Resume all`)
    : btn('btn-secondary btn-xs', 'data-board-pause="1" title="Pause all managed runners (keeps queues intact)"', `${iconSvg('stop')} Pause all`);
  const summaryMeta = `${needsCount} ${needsCount === 1 ? 'request' : 'requests'} · ${handoffItems.length} open ${handoffItems.length === 1 ? 'handoff' : 'handoffs'}`;
  const teamMeta = `${activeTeam.length} shown${offlineTeam.length ? ` · ${offlineTeam.length} offline or disabled` : ''}`;

  return `${renderDiskAlert(system)}
    <div class="board-toolbar">
      <div class="board-toolbar-copy">${paused ? '<span class="tag-pill sev-medium">Runners paused</span> ' : ''}<span class="mono-meta">${summaryMeta}</span></div>
      <div class="board-toolbar-actions">
        ${pauseToggleBtn}
        ${runnersEnabled ? btn('btn-secondary btn-xs', 'data-open-agents="1"', `${iconSvg('plus')} Add Runner`) : ''}
        ${btn('btn-secondary btn-xs', 'data-board-action="claim"', `${iconSvg('lock')} Claim Scope`)}
        ${btn('btn-secondary btn-xs', 'data-board-action="memory"', 'Memory')}
        ${btn('btn-secondary btn-xs', 'data-board-action="refresh"', `${iconSvg('refresh')} Refresh`)}
      </div>
    </div>
    <section class="board-columns" aria-label="Coordination board">${columns
      .map(([t, c, items, empty]) => `<div class="board-col"><div class="board-col-head"><h4>${t}</h4>${c}</div><div class="board-col-body">${capColumnItems(items, `<p class="board-col-empty">${empty}</p>`, 4)}</div></div>`)
      .join('')}</section>
    ${model.pinnedMessages.length ? `<section class="board-pins" aria-label="Pinned decisions"><span class="board-pins-label">Pinned</span><div class="board-pins-list">${pinnedHtml}</div></section>` : ''}
    <section class="board-section" aria-label="Team pulse">
      <div class="board-section-head"><h3>Agents</h3><span class="mono-meta">${teamMeta}</span></div>
      ${teamTiles}
    </section>
    ${runnersEnabled && usage ? renderUsagePanel(usage, { paused }) : ''}
    ${runnersEnabled && Array.isArray(jobs) ? renderJobsPanel(jobs, { showForm: showJobForm, selectedJobId, selectedJobLogs }) : ''}`;
}
