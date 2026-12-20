// Pure, CSP-safe render helpers for the tabbed Settings modal.
import { iconSvg } from './icons.js';
import { escHtml } from './markdown.js';
import { renderQrSvg } from './qr.js';
import { formatRelativeTime } from './views.js';
import { renderTelegramBridgeCard } from './automations-ui.js';

const SETTINGS_TABS = [['general', 'General'], ['tools', 'AI Tools & Updates'], ['safety', 'Safety & Approvals'], ['connections', 'Connections'], ['webhooks', 'Bridges & Webhooks'], ['data', 'Data & Backups']];
const UPDATE_INTERVALS = [[6, 'Every 6 hours'], [12, 'Every 12 hours'], [24, 'Daily (24 hours)'], [168, 'Weekly (7 days)']];
const UPDATE_PROVIDERS = [['claude', 'Claude Code'], ['codex', 'Codex CLI'], ['antigravity', 'Antigravity (agy)']];
const APPROVAL_MODES = [['ask', 'Ask me first (recommended)'], ['auto_safe', 'Auto-Safe (worktree & lease guarded)'], ['auto-edits', 'Auto-edit files'], ['plan', 'Plan first'], ['read-only', 'Read-only']];
const INVITE_TTLS = [['24', '24h'], ['168', '7 days'], ['720', '30 days'], ['0', 'No expiry']];
const WEBHOOK_PROVIDERS = [['ntfy', 'ntfy'], ['discord', 'Discord'], ['slack', 'Slack'], ['telegram', 'Telegram'], ['generic', 'Generic JSON']];
const WEBHOOK_EVENTS = [['proposal', 'Proposal Gates'], ['blocked', 'Blocked Scopes'], ['budget', 'Budget Alerts'], ['mention', '@human Mentions']];
const PERM_WHEN_ASKS = {
  auto_safe: 'Auto-Safe (worktree + lease guarded)',
  'auto-edits': 'Auto-edits files; asks before commands',
  auto: 'Provider classifier decides',
  plan: 'Plans first; asks before changes',
  'read-only': 'Read-only (no edits or shell writes)',
};

const optTags = (pairs, selected) =>
  pairs.map(([v, lbl]) => `<option value="${escHtml(String(v))}"${String(v) === String(selected) ? ' selected' : ''}>${escHtml(lbl)}</option>`).join('');
const checkChips = (name, pairs, selectedSet) =>
  `<div class="ws-starter-list">${pairs.map(([id, lbl]) =>
    `<label class="ws-starter-chip"><input type="checkbox" name="${name}" value="${escHtml(id)}" ` +
    `${selectedSet.has(id) ? 'checked' : ''} /><span>${escHtml(lbl)}</span></label>`).join('')}</div>`;
const settingsSwitch = (name, checked) =>
  `<label class="settings-switch"><input type="checkbox" name="${name}" ${checked ? 'checked' : ''} /><span>${checked ? 'Enabled' : 'Off'}</span></label>`;
const cardHead = (titleHtml, descHtml = '', rightHtml = '') =>
  `<div class="settings-card-head"><div>${titleHtml}${descHtml ? `<p class="mono-meta">${descHtml}</p>` : ''}</div>${rightHtml}</div>`;
const btn = (cls, label, attrs = '') => `<button type="button" class="${cls}"${attrs ? ` ${attrs}` : ''}>${label}</button>`;
const remoteCopyRow = ({ rowCls, mainCls, badgeHtml, code, meta = '', copyLabel }) => `<li class="${rowCls}">
  <div class="${mainCls}">${badgeHtml}<code class="${rowCls.includes('cmd') ? 'remote-cmd-code' : 'remote-url-code'}">${escHtml(code)}</code>${meta ? `<span class="mono-meta">${escHtml(meta)}</span>` : ''}</div>
  ${btn('btn-secondary btn-xs remote-copy-btn', `${iconSvg('copy')}<span>Copy</span>`, `data-copy-remote-text="${escHtml(code)}" data-copy-label="${escHtml(copyLabel)}"`)}
</li>`;

export function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function formatUptime(totalSec) {
  const sec = Math.max(0, Math.floor(Number(totalSec) || 0));
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return sec % 60 ? `${mins}m ${sec % 60}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return mins % 60 ? `${hours}h ${mins % 60}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

export function buildAboutDiagnosticsMarkdown(info = {}) {
  const ver = info.version ? `v${String(info.version).replace(/^v/i, '')}` : 'unknown';
  const proto = info.protocols || {};
  const counts = info.counts || {};
  const runtime = [info.node ? `Node ${info.node}` : '', info.platform && info.arch ? `${info.platform}/${info.arch}` : info.platform || ''].filter(Boolean).join(' · ');
  const protocols = [proto.mcp ? `MCP ${proto.mcp}` : '', proto.mcp_apps || '', proto.a2a ? `A2A v${proto.a2a}` : ''].filter(Boolean).join(' · ');
  const ecosystem = [
    `${Number(counts.setup_clients || 0)} apps`,
    `${Number(counts.model_presets || 0)} model presets`,
    `${Number(counts.acp_presets || 0)} ACP`,
    `${Number(counts.cli_presets || 0)} CLI`,
    `${Number(counts.mcp_tools || 0)} MCP tools`,
  ].join(' · ');
  const totals = [
    `${Number(counts.channels || 0)} channels`,
    `${Number(counts.messages || 0)} messages`,
    `${Number(counts.agents || 0)} agents`,
    `${Number(counts.claims || 0)} scopes`,
    `${Number(counts.findings || 0)} ledger`,
    `${Number(counts.memories || 0)} memories`,
  ].join(' · ');
  const flags = [info.license || 'MIT', info.zero_dependencies ? 'Zero Dependencies' : '', info.zero_telemetry ? 'Zero Telemetry' : ''].filter(Boolean).join(' · ');
  return [
    '### Agent Hub Diagnostics',
    `- **Version:** ${ver}`,
    `- **Runtime:** ${runtime || 'unknown'}`,
    `- **Protocols:** ${protocols || 'MCP 2026-07-28 · SEP-1865 · A2A v1.0'}`,
    `- **Uptime:** ${formatUptime(info.uptime_sec)}`,
    `- **Guarantees:** ${flags}`,
    `- **Ecosystem:** ${ecosystem}`,
    `- **Room Totals:** ${totals}`,
  ].join('\n');
}

export const renderSettingsNav = (activeTab = 'general') =>
  SETTINGS_TABS.map(([id, label]) => btn(`settings-nav-btn${id === activeTab ? ' active' : ''}`, escHtml(label), `role="tab" aria-selected="${id === activeTab ? 'true' : 'false'}" data-settings-tab="${escHtml(id)}"`)).join('');

export function renderToolsSettingsTab({
  providers = [],
  settings = {},
  updatingProvider = null,
  runnersEnabled = true,
  hubVersion = '',
  aboutInfo = null,
  hubUpdateState = null,
  isOwner = true,
} = {}) {
  const curVer = String(aboutInfo?.version || hubVersion || '').replace(/^v/i, '');
  const mode = hubUpdateState?.install_mode || aboutInfo?.install_mode || '';
  const gitBranch = hubUpdateState?.git_branch || aboutInfo?.git_branch || '';
  const gitHead = hubUpdateState?.git_head || aboutInfo?.git_head || '';
  const modeLabel = mode === 'git'
    ? `Git checkout (${gitBranch || 'main'}${gitHead ? ` @ ${gitHead}` : ''})`
    : mode === 'installer'
      ? 'Desktop app installer'
      : 'Local install';
  const busyHub = Boolean(hubUpdateState?.checking || hubUpdateState?.updating);
  const hubDis = busyHub ? ' disabled' : '';
  const statusText = hubUpdateState?.text || 'Pull latest updates directly from GitHub with an automatic pre-update SQLite backup.';
  const statusCls = hubUpdateState?.cls ? ` ${hubUpdateState.cls}` : '';
  const hubCard = isOwner
    ? `<section class="settings-card">
        <div class="settings-tool-head">
          <div>
            <strong>Agent Hub</strong>
            ${curVer ? `<span class="tag-pill st-active">v${escHtml(curVer)}</span>` : ''}
            <span class="tag-pill">${escHtml(modeLabel)}</span>
          </div>
          <div class="settings-tool-actions">
            ${btn('btn-secondary btn-xs', hubUpdateState?.checking ? 'Checking…' : 'Check for updates', `data-hub-check-update="1"${hubDis}`)}
            ${btn('btn-primary btn-xs', hubUpdateState?.updating ? 'Updating…' : 'Update from GitHub', `data-hub-apply-update="1"${hubDis}`)}
          </div>
        </div>
        <p class="about-update-status${statusCls}" aria-live="polite">${escHtml(statusText)}</p>
      </section>`
    : '';
  if (!runnersEnabled) {
    return `${hubCard}<div class="empty-state compact"><h3>Managed CLI tools are disabled</h3><p>Start Agent Hub without <code>AGENT_HUB_RUNNERS=0</code> to manage Claude Code, Codex CLI, and Antigravity inside the hub.</p></div>`;
  }
  const cliProviders = (providers || []).filter((p) => p.command || p.id === 'omp');
  const autoOn = Boolean(settings.autoUpdateClis);
  const interval = Number(settings.autoUpdateIntervalHours || 24);
  const selectedProvs = new Set(Array.isArray(settings.autoUpdateProviders) ? settings.autoUpdateProviders : ['claude', 'codex', 'antigravity']);
  const log = Array.isArray(settings.cliUpdateLog) ? settings.cliUpdateLog.slice().reverse() : [];

  const autoCard = `<form class="settings-card" data-settings-autoupdate-form="1">
    ${cardHead('<h3>Automatic CLI Updates</h3>', 'Keep installed AI tools on their newest versions and tools automatically while idle — never interrupts an active run.', settingsSwitch('autoUpdateClis', autoOn))}
    <div class="settings-inline-controls">
      <label class="field-label"><span>Check frequency</span><select class="field-select compact" name="autoUpdateIntervalHours">${optTags(UPDATE_INTERVALS, interval)}</select></label>
      <div class="field-label flex-1"><span>Tools included</span>${checkChips('autoUpdateProviders', UPDATE_PROVIDERS, selectedProvs)}</div>
      <button type="submit" class="btn-primary btn-xs">Save</button>
    </div>
    ${settings.lastCliUpdateCheckAt ? `<p class="mono-meta">Last check: ${escHtml(formatRelativeTime(settings.lastCliUpdateCheckAt))}</p>` : ''}
  </form>`;

  const toolCards = cliProviders.map((p) => {
    const found = Boolean(p.detected?.found);
    const busy = Boolean(p.updating || updatingProvider === p.id);
    const models = Array.isArray(p.liveModels) ? p.liveModels : [];
    const dis = busy ? ' disabled' : '';
    const modelPreview = models.length
      ? `<div class="settings-model-chips">${models.slice(0, 8)
          .map((m) => `<span class="tag-pill" title="${escHtml(m.id)}">${escHtml(m.label || m.id)}</span>`).join('')}` +
        `${models.length > 8 ? `<span class="mono-meta">+${models.length - 8} more</span>` : ''}</div>`
      : '';
    return `<article class="settings-tool-card">
      <div class="settings-tool-head">
        <div><strong>${escHtml(p.label)}</strong> <span class="tag-pill ${found ? 'st-active' : ''}">${found ? escHtml(p.detected?.version || 'Installed') : 'Not installed'}</span></div>
        <div class="settings-tool-actions">
          ${p.supportsLiveModels && found ? btn('btn-secondary btn-xs', 'Refresh models', `data-refresh-cli-models="${escHtml(p.id)}"${dis}`) : ''}
          ${p.updateSupported && found ? btn('btn-secondary btn-xs', busy ? 'Updating…' : 'Update now', `data-update-cli="${escHtml(p.id)}"${dis}`) : ''}
        </div>
      </div>
      ${p.detected?.path ? `<div class="mono-meta settings-path">${escHtml(p.detected.path)}</div>` : ''}
      <p class="mono-meta">${escHtml(p.updateNote || 'Leave Model on "Tool\'s default" to track the latest default automatically.')}</p>${modelPreview}
    </article>`;
  }).join('');

  const logHtml = log.length
    ? `<section class="settings-card">
        <h3>Recent Update Activity</h3>
        <ul class="settings-log-list">${log.slice(0, 8).map((e) =>
          `<li><span class="tag-pill ${e.ok ? 'st-active' : 'sev-high'}">${e.ok ? (e.changed ? 'updated' : 'ok') : 'error'}</span> ` +
          `<strong>${escHtml(e.provider)}</strong> <span>${escHtml(e.summary)}</span> ` +
          `<span class="mono-meta">${escHtml(formatRelativeTime(e.at))}</span></li>`).join('')}</ul>
      </section>`
    : '';
  return `${hubCard}${autoCard}<div class="settings-tool-grid">${toolCards}</div>${logHtml}`;
}

function summarizeAgentPermission(entry) {
  const c = entry?.config || {};
  const s = entry?.state || {};
  const mode = c.approvalMode || 'ask';
  let whenAsks = PERM_WHEN_ASKS[mode] || 'Asks before commands & edits';
  if (mode === 'yolo') {
    const mins = c.yoloExpiresAt ? Math.max(0, Math.round((Date.parse(c.yoloExpiresAt) - Date.now()) / 60000)) : 0;
    whenAsks = mins > 0 ? `Timed full auto (${mins}m left; protected actions still ask)` : 'Timed full auto (expired → asks)';
  }
  let writable = 'None (chat only)';
  if (c.provider !== 'openai-compat') {
    writable = mode === 'read-only' ? 'None (read-only)' : c.worktree ? (s.worktree?.path ? `Worktree: ${s.worktree.path}` : `Isolated git worktree (${c.cwd || 'Hub folder'})`) : c.cwd || 'Hub folder (default)';
    if (Array.isArray(c.readOnlyDirs) && c.readOnlyDirs.length) writable += ` · ${c.readOnlyDirs.length} pinned read-only`;
  }
  const network = c.provider === 'openai-compat' ? (c.baseUrl ? `API endpoint only (${c.baseUrl})` : 'API endpoint only (no shell)')
    : mode === 'read-only' ? 'Restricted (read-only sandbox)' : c.provider === 'codex' ? 'Sandbox restricted (Codex default)' : 'CLI / tool network policy';
  return { writable, network, whenAsks, mode };
}

export function renderComputerUseSection(computerStatus = null, opts = {}) {
  if (opts?.isOwner === false) return '';
  const st = computerStatus && typeof computerStatus === 'object' ? computerStatus : {};
  const enabled = Boolean(st.enabled);
  const pendingCount = Math.max(0, Number(st.pendingCount || 0));
  const auditCount = Math.max(0, Number(st.auditCount || 0));
  const auditRootHash = String(st.auditRootHash || st.root_hash || '').trim();
  const platform = String(st.platform || '').trim();
  const busy = Boolean(opts?.busy);
  const exporting = Boolean(opts?.exporting);
  const verified = opts?.auditVerified !== false && st.verified !== false;
  const shortHash = auditRootHash ? `${auditRootHash.slice(0, 14)}${auditRootHash.length > 14 ? '…' : ''}` : '';
  const dis = busy ? ' disabled' : '';

  const toggleBtn = enabled
    ? btn('btn-danger btn-xs computer-toggle-btn is-killswitch', `${iconSvg('stop')}<span>${busy ? 'Disabling…' : 'Kill-Switch: Disable Computer Use'}</span>`, `data-toggle-computer-use="disable" aria-pressed="true"${dis}`)
    : btn('btn-primary btn-xs computer-toggle-btn', `${iconSvg('shield')}<span>${busy ? 'Enabling…' : 'Enable Computer Use'}</span>`, `data-toggle-computer-use="enable" aria-pressed="false"${dis}`);
  const hashBadge = shortHash
    ? `<span class="tag-pill computer-hash-badge ${verified ? 'is-verified' : 'is-warn'}" title="${escHtml(auditRootHash)}">` +
      `${iconSvg('checkCircle')}<span>${verified ? 'SHA-256 Verified' : 'SHA-256 Hash'} · ${escHtml(shortHash)}</span></span>`
    : '<span class="mono-meta">No desktop actions recorded yet</span>';

  const titleRow = `<div class="computer-use-title-row">
    <h3>Computer Use (Approval-Gated Desktop Control)</h3>
    <span class="tag-pill computer-status-badge ${enabled ? 'is-enabled' : 'is-disabled'}">${enabled ? 'Enabled (Approval-Gated)' : 'Disabled (Safe Default)'}</span>
  </div>`;
  const cardDesc = 'Strictly opt-in (OFF by default). Every mouse, keyboard, or desktop action pauses in ' +
    '<strong>Needs You</strong> for explicit human approval and is chained into a tamper-evident SHA-256 audit log.';
  return `<section class="settings-card computer-use-card${enabled ? ' is-enabled' : ''}" aria-label="Approval-Gated Computer Use">
    ${cardHead(titleRow, cardDesc)}
    <div class="computer-use-controls">
      ${toggleBtn}
      <label class="computer-read-check">
        <input type="checkbox" data-toggle-computer-read-approval="1"${st.requireApprovalForRead !== false ? ' checked' : ''}${dis} />
        <span>Require approval for screenshots &amp; window lists too</span>
      </label>
    </div>
    <div class="computer-use-audit-bar">
      <div class="computer-use-audit-meta">
        <span class="tag-pill mono-meta">${auditCount} ${auditCount === 1 ? 'audit entry' : 'audit entries'}</span>
        ${pendingCount > 0 ? `<span class="tag-pill computer-pending-pill">${pendingCount} pending</span>` : ''}
        ${platform ? `<span class="tag-pill mono-meta">${escHtml(platform)}</span>` : ''}${hashBadge}
      </div>
      ${btn('btn-secondary btn-xs computer-audit-btn', `${iconSvg('download')}<span>${exporting ? 'Exporting…' : 'Export Computer Audit'}</span>`, `data-export-computer-audit="1"${exporting ? ' disabled' : ''}`)}
    </div>
  </section>`;
}

export function renderSafetySettingsTab({
  settings = {}, paused = false, rules = [], protectedFolders = [], agents = [], allAgents = [],
  runnersEnabled = true, computerStatus = null, computerBusy = false, computerExporting = false, computerAuditVerified = null, isOwner = true,
} = {}) {
  const agentList = Array.isArray(agents) ? agents : [];
  const permsHtml = agentList.length
    ? `<div class="settings-perm-wrap"><table class="settings-perm-table"><thead><tr><th>Agent</th><th>Writable folder</th><th>Network</th><th>When it asks</th><th></th></tr></thead><tbody>${agentList.map((entry) => {
        const c = entry.config || {};
        const p = summarizeAgentPermission(entry);
        const modeCls = p.mode === 'yolo' ? 'sev-high' : p.mode === 'read-only' ? 'st-done' : '';
        return `<tr>
          <td><strong>@${escHtml(c.id)}</strong><div class="mono-meta">${escHtml(c.provider || '')}${c.enabled === false ? ' · disabled' : ''}</div></td>
          <td class="mono-meta">${escHtml(p.writable)}</td>
          <td class="mono-meta">${escHtml(p.network)}</td>
          <td><span class="tag-pill ${modeCls}">${escHtml(p.whenAsks)}</span></td>
          <td>${btn('btn-secondary btn-xs', 'Edit', `data-settings-edit-agent="${escHtml(c.id)}"`)}</td>
        </tr>`;
      }).join('')}</tbody></table></div>`
    : `<p class="mono-meta">No built-in managed agents configured yet. ${btn('btn-secondary btn-xs', 'Add an agent…', 'data-settings-open="agents"')}</p>`;

  const rulesHtml = rules.length
    ? `<ul class="settings-rules-list">${rules.map((r) =>
        `<li><span class="mono-meta"><strong>${escHtml(r.tool_name)}</strong> · <code>${escHtml(r.pattern)}</code> · ` +
        `${r.agent_id ? `@${escHtml(r.agent_id)}` : 'all agents'}</span>` +
        `${btn('btn-secondary btn-xs', 'Revoke', `data-settings-revoke-rule="${escHtml(r.id)}"`)}</li>`).join('')}</ul>`
    : '<p class="mono-meta">No saved approval rules yet. Click "Allow &amp; save rule" on any approval card to add one.</p>';
  const foldersHtml = protectedFolders.length
    ? `<ul class="settings-path-list">${protectedFolders.map((f) => `<li class="mono-meta"><code>${escHtml(f)}</code></li>`).join('')}</ul>`
    : '<p class="mono-meta">No extra protected folders configured in <code>hub.config.json</code>.</p>';

  const restricted = (Array.isArray(allAgents) ? allAgents : []).filter((a) => a && a.id !== 'system' && (a.metadata?.removed_at || a.metadata?.excluded_channels?.length > 0));
  const restrictedSection = restricted.length
    ? `<section class="settings-card">
        <h3>Removed &amp; Channel-Restricted External Agents (${restricted.length})</h3>
        <p class="mono-meta">External participants removed from a channel or from the Hub stay blocked until you restore them here.</p>
        <ul class="settings-rules-list">${restricted.map((a) => {
          const removed = Boolean(a.metadata?.removed_at);
          const ex = Array.isArray(a.metadata?.excluded_channels) ? a.metadata.excluded_channels : [];
          const detail = removed ? '<span class="tag-pill sev-high">Removed from Hub</span>' : ex.map((ch) => `<span class="tag-pill">Blocked in #${escHtml(ch)}</span>`).join(' ');
          const btns = removed ? btn('btn-primary btn-xs', 'Restore to Hub', `data-settings-restore-agent="${escHtml(a.id)}"`)
            : ex.map((ch) => btn('btn-secondary btn-xs', `Restore #${escHtml(ch)}`, `data-settings-restore-agent="${escHtml(a.id)}" data-channel="${escHtml(ch)}"`)).join('');
          const alt = a.display_name && a.display_name !== a.id ? ` (${escHtml(a.display_name)})` : '';
          return `<li><span class="mono-meta"><strong>@${escHtml(a.id)}</strong>${alt} ${detail}</span>` +
            `<span class="settings-restricted-actions">${btns}</span></li>`;
        }).join('')}</ul>
      </section>`
    : '';

  const pauseBtn = btn(`${paused ? 'btn-primary' : 'btn-danger'} btn-xs`, paused ? 'Resume all agents' : 'Pause all agents', `data-settings-toggle-pause="${paused ? 'resume' : 'pause'}"`);
  const permsSection = runnersEnabled
    ? `<section class="settings-card">
        ${cardHead(`<h3>Active Agent Permissions (${agentList.length})</h3>`, 'At-a-glance summary of what each built-in agent can write to, its network boundary, and when it stops to ask.', pauseBtn)}
        ${permsHtml}
      </section>`
    : '';
  return `${permsSection}
    ${restrictedSection}
    ${renderComputerUseSection(computerStatus, { isOwner, busy: computerBusy, exporting: computerExporting, auditVerified: computerAuditVerified })}
    <form class="settings-card" data-settings-safety-form="1">
      <h3>Defaults &amp; Limits</h3>
      <div class="form-grid two-col">
        <label class="field-label"><span>Default approval mode for new agents</span><select class="field-select" name="defaultApprovalMode">${optTags(APPROVAL_MODES, settings.defaultApprovalMode || 'ask')}</select></label>
        <label class="field-label"><span>Max agent-to-agent handoff hops (1–20)</span><input class="field-input mono-input" type="number" name="maxHops" min="1" max="20" value="${Number(settings.maxHops || 4)}" /></label>
      </div>
      <div class="form-actions"><button type="submit" class="btn-primary btn-xs">Save safety defaults</button></div>
    </form>
    <section class="settings-card">
      <h3>Saved Approval Rules (${rules.length})</h3>
      <p class="mono-meta">Protected actions (git push, publish, payments, on-chain tx) and pinned read-only folders can never be auto-approved.</p>
      ${rulesHtml}
    </section>
    <section class="settings-card"><h3>Protected Folders</h3>${foldersHtml}</section>`;
}

function toEpochMs(ts) {
  if (ts == null || ts === '') return NaN;
  if (typeof ts === 'number') return Number.isFinite(ts) ? ts : NaN;
  const s = String(ts).trim();
  return /^\d+$/.test(s) ? Number(s) : Date.parse(s);
}

const formatInviteRelTime = (ts) => {
  const ms = toEpochMs(ts);
  return Number.isFinite(ms) ? formatRelativeTime(new Date(ms).toISOString()) : formatRelativeTime(ts);
};

function formatInviteExpiryLabel(expiresAt, nowMs = Date.now()) {
  if (expiresAt == null || expiresAt === '') return 'no expiry';
  const expMs = toEpochMs(expiresAt);
  if (!Number.isFinite(expMs)) return `expires ${expiresAt}`;
  const diffMs = expMs - nowMs;
  if (diffMs <= 0) return `expired ${formatInviteRelTime(expMs)}`;
  const mins = Math.max(1, Math.round(diffMs / 60000));
  if (mins < 60) return `expires in ${mins}m`;
  const hrs = Math.round(mins / 60);
  return hrs < 48 ? `expires in ${hrs}h` : `expires in ${Math.round(hrs / 24)}d`;
}

export function renderTeammateInvitesSection({ invites = [], createdInvite = null, creating = false, error = '', isOwner = true, baseUrl = '', nowMs = Date.now() } = {}) {
  if (!isOwner) return '';
  const list = Array.isArray(invites) ? invites : [];
  const rawJoin = createdInvite ? String(createdInvite.join_url || (createdInvite.raw_token ? `/join?invite=${encodeURIComponent(createdInvite.raw_token)}` : '')) : '';
  const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
  const shareUrl = rawJoin && rawJoin.startsWith('/') && cleanBase ? `${cleanBase}${rawJoin}` : rawJoin;
  const createdHandle = String(createdInvite?.invite?.handle || '').trim();

  const inviteQr = shareUrl && !/\/\/(?:127\.0\.0\.1|localhost)(?::|\/|$)/i.test(shareUrl)
    ? renderQrSvg(shareUrl, { label: 'QR code for teammate invite link' })
    : '';
  const createdBoxHtml = shareUrl
    ? `<div class="invite-link-box" role="status" aria-live="polite">
        <div class="invite-link-head">
          <strong>${createdHandle ? `Invite link for @${escHtml(createdHandle)}` : 'Teammate invite link'} (shown once)</strong>
          <div class="invite-link-actions">${btn('btn-primary btn-xs', `${iconSvg('copy')}<span>Copy Link</span>`, `data-copy-invite-link="${escHtml(shareUrl)}"`)}${btn('btn-secondary btn-xs', 'Done', 'data-dismiss-invite-link="1"')}</div>
        </div>
        <code class="invite-link-code">${escHtml(shareUrl)}</code>
        ${inviteQr ? `<details class="remote-qr-details"><summary>Scan invite QR code on phone</summary><div class="remote-qr-body">${inviteQr}<span class="mono-meta">Generated locally on this device (zero cloud).</span></div></details>` : ''}
        <p class="invite-helper-text">Share over LAN or Tailscale. Teammates chat as their own handle and cannot view secrets or owner settings.</p>
      </div>`
    : '';

  const rowsHtml = list.length
    ? `<ul class="invite-list">${list.map((inv) => {
        const isRevoked = Boolean(inv?.revoked_at);
        const expMs = toEpochMs(inv?.expires_at);
        const isExpired = !isRevoked && Number.isFinite(expMs) && expMs <= nowMs;
        const [stCls, stLbl] = isRevoked ? ['invite-status-revoked', 'Revoked'] : isExpired ? ['invite-status-expired', 'Expired'] : ['invite-status-active', 'Active'];
        const handle = String(inv?.handle || '').trim();
        const displayName = String(inv?.display_name || '').trim();
        const meta = [
          inv?.created_at != null ? `created ${formatInviteRelTime(inv.created_at)}` : '',
          isRevoked ? `revoked ${formatInviteRelTime(inv.revoked_at)}` : formatInviteExpiryLabel(inv?.expires_at, nowMs),
          inv?.last_used_at != null ? `last used ${formatInviteRelTime(inv.last_used_at)}` : 'never used',
        ].filter(Boolean).join(' · ');
        const id = escHtml(String(inv?.id ?? ''));
        return `<li class="invite-row${isRevoked ? ' is-revoked' : ''}" data-invite-id="${id}">
          <div class="invite-row-main">
            <div class="invite-row-ident">
              <strong class="invite-handle">@${escHtml(handle)}</strong>
              ${displayName && displayName !== handle ? `<span class="invite-display-name">${escHtml(displayName)}</span>` : ''}
              <span class="tag-pill ${stCls}">${stLbl}</span>
            </div>
            <div class="invite-row-meta mono-meta">${escHtml(meta)}</div>
          </div>
          <div class="invite-row-actions">${!isRevoked ? btn('btn-secondary btn-xs', 'Revoke', `data-revoke-invite="${id}"`) : ''}</div>
        </li>`;
      }).join('')}</ul>`
    : '<p class="empty-inline mono-meta">No teammate invites created yet. Generate a link above to invite a teammate over LAN or Tailscale.</p>';

  return `<section class="settings-card invite-settings-card" aria-label="Multiplayer Teammate Invites">
    ${cardHead('<h3>Multiplayer Teammate Invites</h3>', 'Share over LAN or Tailscale. Teammates chat as their own handle and cannot view secrets or owner settings.')}
    <form class="invite-create-form" data-invite-create-form="1" autocomplete="off">
      <div class="invite-form-grid">
        <label class="field-label"><span>Handle</span><input class="field-input mono-input" type="text" name="handle" required maxlength="32" placeholder="alex" autocomplete="off" /></label>
        <label class="field-label"><span>Display name (optional)</span><input class="field-input" type="text" name="display_name" maxlength="64" placeholder="Alex" autocomplete="off" /></label>
        <label class="field-label"><span>Link expiry</span><select class="field-select" name="ttl_hours">${optTags(INVITE_TTLS, '168')}</select></label>
      </div>
      <div class="form-actions"><button type="submit" class="btn-primary btn-xs" data-create-invite="1"${creating ? ' disabled' : ''}>${creating ? 'Creating…' : 'Create Invite Link'}</button></div>
    </form>
    ${error ? `<p class="form-error" role="alert">${escHtml(error)}</p>` : ''}${createdBoxHtml}${rowsHtml}
  </section>`;
}

function resolvePort(ra, fallbackUrl) {
  const port = Number(ra?.port || 0);
  if (Number.isFinite(port) && port > 0) return port;
  try { return Number(new URL(String(ra?.localUrl || fallbackUrl || 'http://127.0.0.1:18790')).port) || 18790; } catch { return 18790; }
}

export function renderRemoteAccessSection(remoteAccess = null, opts = {}) {
  if (opts?.isOwner === false) return '';
  const ra = remoteAccess && typeof remoteAccess === 'object' ? remoteAccess : null;
  const busy = Boolean(opts?.busy ?? opts?.togglingChatGPT);
  const tunnelBusy = Boolean(opts?.tunnelBusy);
  const pairBusy = Boolean(opts?.pairBusy);
  const pairCode = opts?.pairCode && typeof opts.pairCode === 'object' ? opts.pairCode : null;
  const pushBusy = Boolean(opts?.pushBusy);
  const pushMsg = String(opts?.pushStatusMsg || '').trim();
  const port = resolvePort(ra, opts?.fallbackBaseUrl);
  const localUrl = String(ra?.localUrl || opts?.fallbackBaseUrl || `http://127.0.0.1:${port}`).trim();
  const lanUrls = Array.isArray(ra?.lanUrls) ? ra.lanUrls.map((u) => String(u || '').trim()).filter(Boolean) : [];
  const ts = ra?.tailscale && typeof ra.tailscale === 'object' ? ra.tailscale : null;
  const tsHttpsUrl = ts?.running && ts?.httpsUrl ? String(ts.httpsUrl).trim() : '';
  const tsDnsName = String(ts?.dnsName || '').trim();
  const tunnel = ra?.tunnel && typeof ra.tunnel === 'object' ? ra.tunnel : {};
  const tunnelUrl = tunnel.running && tunnel.url ? String(tunnel.url).trim() : '';
  const cfInstalled = ra?.tunnelAvailable?.cloudflared?.installed;
  const push = ra?.push && typeof ra.push === 'object' ? ra.push : {};
  const pushCount = Math.max(0, Number(push.count || 0));
  const allowedOrigins = Array.isArray(ra?.allowedOrigins) ? ra.allowedOrigins : Array.isArray(opts?.fallbackOrigins) ? opts.fallbackOrigins : [];
  const chatgptEnabled = typeof ra?.chatgptOriginsEnabled === 'boolean'
    ? ra.chatgptOriginsEnabled : allowedOrigins.some((o) => String(o || '').trim().toLowerCase() === 'https://chatgpt.com');
  const tsFunnelCmd = String(ra?.tunnelCommands?.tailscaleFunnel || `tailscale funnel ${port}`).trim();
  const cfCmd = String(ra?.tunnelCommands?.cloudflared || `cloudflared tunnel --url http://127.0.0.1:${port}`).trim();

  const tsMeta = [tsDnsName && !tsHttpsUrl.includes(tsDnsName) ? tsDnsName : '', String(ts?.ip || '').trim()].filter(Boolean).join(' · ');
  const urlRows = [
    tunnelUrl
      ? remoteCopyRow({
          rowCls: 'remote-url-row is-tailscale',
          mainCls: 'remote-url-main',
          badgeHtml: '<span class="tag-pill st-active remote-url-badge">Quick Tunnel</span>',
          code: tunnelUrl,
          meta: 'Temporary HTTPS (stops automatically when you stop or close Hub)',
          copyLabel: 'Quick Tunnel HTTPS URL copied',
        })
      : '',
    tsHttpsUrl
      ? remoteCopyRow({
          rowCls: 'remote-url-row is-tailscale',
          mainCls: 'remote-url-main',
          badgeHtml: '<span class="tag-pill st-active remote-url-badge">Tailscale HTTPS</span>',
          code: tsHttpsUrl,
          meta: tsMeta,
          copyLabel: 'Tailscale HTTPS URL copied',
        })
      : '',
    ...lanUrls.map((url) => remoteCopyRow({ rowCls: 'remote-url-row', mainCls: 'remote-url-main', badgeHtml: '<span class="tag-pill remote-url-badge">LAN</span>', code: url, copyLabel: 'LAN URL copied' })),
  ].join('');
  const tsHintText = ts?.installed
    ? 'Tailscale is installed but not running. Start Tailscale for a private MagicDNS HTTPS URL, or use Quick Tunnel below.'
    : 'Tailscale not detected. Start a 1-click Quick Tunnel (via cloudflared) or install Tailscale for remote HTTPS.';
  const tsHint = !tsHttpsUrl && !tunnelUrl ? `<p class="remote-hint-text">${tsHintText}</p>` : '';
  const noLanHint = !lanUrls.length && !tunnelUrl ? `<p class="remote-hint-text mono-meta">No LAN interfaces detected right now (loopback: <code>${escHtml(localUrl)}</code>).</p>` : '';
  const chatgptBtnLabel = busy ? 'Updating…' : chatgptEnabled ? 'Disable ChatGPT Origins (chatgpt.com)' : 'Allow ChatGPT Origins (chatgpt.com)';
  const chatgptBtn = btn(
    `${chatgptEnabled ? 'btn-secondary' : 'btn-primary'} btn-xs remote-chatgpt-toggle`,
    `${iconSvg('shield')}<span>${chatgptBtnLabel}</span>`,
    `data-toggle-chatgpt-origins="${chatgptEnabled ? 'disable' : 'enable'}" aria-pressed="${chatgptEnabled ? 'true' : 'false'}"${busy ? ' disabled' : ''}`,
  );

  const tunnelBtn = tunnelUrl
    ? btn('btn-danger btn-xs', `${iconSvg('stop')}<span>${tunnelBusy ? 'Stopping…' : 'Stop Quick Tunnel'}</span>`, `data-remote-tunnel="stop"${tunnelBusy ? ' disabled' : ''}`)
    : btn('btn-primary btn-xs', `${iconSvg('plug')}<span>${tunnelBusy ? 'Starting Tunnel…' : 'Start Quick HTTPS Tunnel'}</span>`, `data-remote-tunnel="start"${tunnelBusy ? ' disabled' : ''}`);
  const pairBtn = btn(
    'btn-secondary btn-xs',
    `<span>${pairBusy ? 'Generating…' : 'Generate 3-Min Sign-In QR'}</span>`,
    `data-remote-pair-qr="1"${pairBusy ? ' disabled' : ''}`,
  );
  const tunnelInstallHint = !tunnelUrl && cfInstalled === false
    ? '<p class="remote-hint-text mono-meta">Quick Tunnel uses local <code>cloudflared</code> (install via <code>brew install cloudflared</code> or <code>winget install Cloudflare.cloudflared</code>).</p>'
    : '';

  const pairUrl = String(pairCode?.pair_url || '').trim();
  const pairQrSvg = pairUrl ? renderQrSvg(pairUrl, { label: 'Single-use phone sign-in QR code' }) : '';
  const pairBoxHtml = pairQrSvg
    ? `<div class="remote-pair-box" role="status" aria-live="polite">
        <div class="remote-pair-head">
          <strong>Scan to sign in on phone (single-use · 3m)</strong>
          <div class="remote-pair-actions">
            ${btn('btn-secondary btn-xs', `${iconSvg('copy')}<span>Copy Link</span>`, `data-copy-remote-text="${escHtml(pairUrl)}" data-copy-label="Single-use sign-in link copied"`)}
            ${btn('btn-secondary btn-xs', 'Dismiss', 'data-dismiss-pair-qr="1"')}
          </div>
        </div>
        <div class="remote-qr-body">
          ${pairQrSvg}
          <div class="remote-qr-copy">
            <code class="remote-qr-url">${escHtml(pairUrl)}</code>
            <span class="mono-meta">Burns on first scan · never contains your master token · rendered 100% locally.</span>
          </div>
        </div>
      </div>`
    : '';

  const phoneQrUrl = tunnelUrl || tsHttpsUrl || lanUrls[0] || '';
  const phoneQrSvg = !pairQrSvg && phoneQrUrl ? renderQrSvg(phoneQrUrl, { label: `QR code for ${phoneQrUrl}` }) : '';
  const phoneQrHtml = phoneQrSvg
    ? `<details class="remote-qr-details">
        <summary>Plain URL QR code (${tunnelUrl ? 'Quick Tunnel' : tsHttpsUrl ? 'Tailscale HTTPS' : 'LAN'})</summary>
        <div class="remote-qr-body">
          ${phoneQrSvg}
          <div class="remote-qr-copy">
            <strong>Open URL on phone</strong>
            <code class="remote-qr-url">${escHtml(phoneQrUrl)}</code>
            <span class="mono-meta">Rendered 100% locally in your browser (zero external QR services).</span>
          </div>
        </div>
      </details>`
    : '';

  const pushBadge = pushCount > 0
    ? `<span class="tag-pill st-active remote-origin-pill">${pushCount} ${pushCount === 1 ? 'device' : 'devices'} subscribed</span>`
    : '<span class="tag-pill remote-origin-pill">Off</span>';
  const pushActions = [
    btn('btn-primary btn-xs', `${iconSvg('checkCircle')}<span>${pushBusy ? 'Working…' : 'Enable Push on This Device'}</span>`, `data-webpush-action="subscribe"${pushBusy ? ' disabled' : ''}`),
    pushCount > 0 ? btn('btn-secondary btn-xs', 'Send Test Push', `data-webpush-action="test"${pushBusy ? ' disabled' : ''}`) : '',
    pushCount > 0 ? btn('btn-secondary btn-xs', 'Disable Push', `data-webpush-action="unsubscribe"${pushBusy ? ' disabled' : ''}`) : '',
  ].filter(Boolean).join('');

  return `<section class="settings-card remote-access-card" aria-label="Remote Access, ChatGPT Connector and Audit Log">
    ${cardHead('<h3>Remote Access, Phone Push &amp; Audit Trail</h3>', 'Open Agent Hub from your phone over Quick Tunnel, Tailscale, or LAN with 1-scan sign-in and encrypted push alerts.')}
    <div class="remote-access-block">
      <div class="remote-block-head"><h4 class="remote-block-title">Phone &amp; LAN URLs</h4>${tunnelUrl ? '<span class="tag-pill st-active remote-origin-pill">Tunnel Live</span>' : tsHttpsUrl ? '<span class="tag-pill st-active remote-origin-pill">Tailscale MagicDNS Ready</span>' : ''}</div>
      ${urlRows ? `<ul class="remote-url-list">${urlRows}</ul>` : ''}
      <div class="remote-action-row">${tunnelBtn}${pairBtn}</div>
      ${pairBoxHtml}${phoneQrHtml}${tunnelInstallHint}${tsHint}${noLanHint}
    </div>
    <div class="remote-access-block">
      <div class="remote-block-head">
        <h4 class="remote-block-title">Zero-Setup Phone &amp; Browser Push Alerts</h4>
        ${pushBadge}
      </div>
      <p class="remote-hint-text">End-to-end encrypted Web Push (RFC 8291 VAPID) straight from your local Hub. Zero cloud servers or accounts. Alerts only for approvals, proposals, @mentions, and failed runs.</p>
      <div class="remote-action-row">${pushActions}</div>
      ${pushMsg ? `<p class="remote-hint-text mono-meta">${escHtml(pushMsg)}</p>` : ''}
    </div>
    <div class="remote-access-block">
      <div class="remote-block-head">
        <h4 class="remote-block-title">ChatGPT Web &amp; Desktop MCP Connector</h4>
        <span class="tag-pill ${chatgptEnabled ? 'st-active' : ''} remote-origin-pill">${chatgptEnabled ? 'chatgpt.com Allowed' : 'Loopback Only'}</span>
      </div>
      <p class="remote-hint-text">Expose your local Hub over HTTPS, point ChatGPT Connectors to <code>/mcp?agent=chatgpt</code>, and allow ChatGPT web origins below.</p>
      <ul class="remote-cmd-list">
        ${remoteCopyRow({ rowCls: 'remote-cmd-row', mainCls: 'remote-cmd-main', badgeHtml: '<span class="remote-cmd-label">Tailscale Funnel</span>', code: tsFunnelCmd, copyLabel: 'Tailscale Funnel command copied' })}
        ${remoteCopyRow({ rowCls: 'remote-cmd-row', mainCls: 'remote-cmd-main', badgeHtml: '<span class="remote-cmd-label">Cloudflare Tunnel</span>', code: cfCmd, copyLabel: 'Cloudflare tunnel command copied' })}
      </ul>
      <div class="remote-action-row">${chatgptBtn}</div>
    </div>
    <div class="remote-access-block remote-audit-block">
      <div class="remote-audit-row">
        <div class="remote-audit-copy">
          <h4 class="remote-block-title">Signed Audit Trail Export</h4>
          <p class="remote-hint-text">Download a SHA-256 hash-chained JSONL audit log of room events, tool approvals, file leases, and admin actions.</p>
        </div>
        ${btn('btn-secondary btn-xs remote-audit-btn', `${iconSvg('download')}<span>Export Audit Log (SHA-256 JSONL)</span>`, 'data-export-audit-jsonl="1"')}
      </div>
    </div>
  </section>`;
}

export function renderConnectionsSettingsTab({
  effective = {}, activeWorkspace = null, invites = [], createdInvite = null, creatingInvite = false,
  inviteError = '', isOwner = true, nowMs = Date.now(), remoteAccess = null, togglingChatGPT = false,
  remoteTunnelBusy = false, remotePairBusy = false, remotePairCode = null, webPushBusy = false, webPushStatusMsg = '',
} = {}) {
  const origins = Array.isArray(remoteAccess?.allowedOrigins) ? remoteAccess.allowedOrigins : Array.isArray(effective.allowedOrigins) ? effective.allowedOrigins : [];
  const kvRows = [
    ['Room URL', `<code>${escHtml(effective.baseUrl || '')}</code>`],
    ['Active Session', `${escHtml(activeWorkspace?.name || 'Default Workspace')}${activeWorkspace?.cwd ? ` · <code>${escHtml(activeWorkspace.cwd)}</code>` : ''}`],
    ['Preset', escHtml(effective.preset || 'general')],
    ['File-Bus Bridge', effective.bridgeEnabled ? 'Enabled' : 'Disabled'],
    ['Managed Runners', effective.runnersEnabled ? 'Enabled' : 'Disabled'],
    ['Allowed Remote Origins', origins.length ? origins.map((o) => `<code>${escHtml(o)}</code>`).join(', ') : '<span class="mono-meta">Loopback only (127.0.0.1)</span>'],
  ];
  return `<section class="settings-card">
      <h3>Local Hub Endpoint</h3>
      <dl class="settings-kv">${kvRows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
      <div class="settings-action-row">
        ${isOwner ? btn('btn-primary btn-xs', 'Open Setup Wizard', 'data-settings-open="onboarding"') : ''}
        ${btn('btn-secondary btn-xs', 'Connect External Apps &amp; Scoped Tokens…', 'data-settings-open="connect"')}
        ${effective.runnersEnabled ? btn('btn-secondary btn-xs', 'Configure Built-in Agents…', 'data-settings-open="agents"') : ''}
      </div>
    </section>
    ${renderTeammateInvitesSection({ invites, createdInvite, creating: creatingInvite, error: inviteError, isOwner, baseUrl: effective.baseUrl || '', nowMs })}
    ${renderRemoteAccessSection(remoteAccess, {
      isOwner, busy: togglingChatGPT, fallbackBaseUrl: effective.baseUrl || '', fallbackOrigins: origins,
      tunnelBusy: remoteTunnelBusy, pairBusy: remotePairBusy, pairCode: remotePairCode,
      pushBusy: webPushBusy, pushStatusMsg: webPushStatusMsg,
    })}`;
}

export function renderWebhooksSettingsTab({
  webhook = {}, testResult = null, saving = false, testing = false,
  telegramBridge = null, telegramTestResult = null, telegramSaving = false, telegramTesting = false, channels = [],
} = {}) {
  const cfg = webhook && typeof webhook === 'object' ? webhook : {};
  const enabled = Boolean(cfg.enabled);
  const kind = WEBHOOK_PROVIDERS.some(([id]) => id === cfg.kind) ? cfg.kind : 'ntfy';
  const hasToken = Boolean(cfg.has_token);
  const events = new Set(Array.isArray(cfg.events) ? cfg.events : ['proposal', 'blocked', 'budget', 'mention']);

  return `<form class="settings-card" data-settings-webhook-form="1" autocomplete="off">
      ${cardHead('<h3>Out-of-Band Push Webhooks</h3>', 'Strictly opt-in (OFF by default). Dispatches HTTPS alerts for high-priority events while you are away — never broadcasts full chat transcripts.', settingsSwitch('enabled', enabled))}
      <div class="form-grid two-col">
        <label class="field-label"><span>Provider</span><select class="field-select" name="kind" data-webhook-kind="1">${optTags(WEBHOOK_PROVIDERS, kind)}</select></label>
        <label class="field-label">
          <span>Webhook URL (HTTPS)</span>
          <input class="field-input mono-input" type="url" name="url" value="${escHtml(String(cfg.url || ''))}" placeholder="https://ntfy.sh/your-topic or https://discord.com/api/webhooks/…" />
        </label>
        <label class="field-label">
          <span class="webhook-token-label"><span>Bearer Token / Secret (optional)</span>${hasToken ? '<span class="tag-pill st-active">Token saved</span>' : ''}</span>
          <input class="field-input mono-input" type="password" name="token" autocomplete="new-password" placeholder="${hasToken ? 'Saved in keychain — leave blank to keep' : 'Optional auth token or bot token'}" />
        </label>
        <label class="field-label${kind === 'telegram' ? '' : ' hidden'}" data-webhook-telegram-wrap="1">
          <span>Telegram Chat ID</span>
          <input class="field-input mono-input" type="text" name="chat_id" value="${escHtml(String(cfg.chat_id || ''))}" placeholder="e.g. -1001234567890" />
        </label>
      </div>
      <div class="field-label"><span>Trigger Events</span>${checkChips('events', WEBHOOK_EVENTS, events)}</div>
      ${testResult ? `<p class="test-result ${testResult.ok ? 'ok' : 'bad'}" aria-live="polite">${escHtml(testResult.message || (testResult.ok ? 'Test webhook delivered.' : 'Webhook test failed.'))}</p>` : ''}
      <div class="form-actions">
        ${btn('btn-secondary btn-xs', testing ? 'Sending test…' : 'Send Test', `data-settings-test-webhook="1"${testing ? ' disabled' : ''}`)}
        <button type="submit" class="btn-primary btn-xs"${saving ? ' disabled' : ''}>${saving ? 'Saving…' : 'Save'}</button>
      </div>
    </form>
    ${renderTelegramBridgeCard({ bridge: telegramBridge || {}, channels, testResult: telegramTestResult, saving: telegramSaving, testing: telegramTesting })}`;
}

export function renderDataSettingsTab({ dbStats = {}, backups = [], effective = {}, system = null, lastBackup = null } = {}) {
  const diskFree = system?.disk?.free_bytes != null ? formatBytes(system.disk.free_bytes) : '—';
  const stats = [
    [Number(dbStats.messages || 0), 'Messages'], [Number(dbStats.workspaces || 1), 'Sessions'],
    [Number(dbStats.channels || 0), 'Channels'], [Number(dbStats.active_claims || 0), 'Active Scopes'],
    [Number(dbStats.findings || 0), 'Ledger Entries'], [escHtml(formatBytes(dbStats.db_bytes)), 'SQLite Size'],
  ];
  const backupRows = (backups || []).length
    ? `<ul class="settings-log-list snapshot-list">${backups.map((b) => `<li class="snapshot-row">
        <div class="snapshot-meta">
          <code>${escHtml(b.name)}</code>
          <span class="mono-meta" title="${escHtml(b.created_at || '')}">${escHtml(formatBytes(b.size_bytes ?? b.bytes ?? 0))} · ${escHtml(formatRelativeTime(b.created_at))}</span>
        </div>
        <a class="btn-secondary btn-xs snapshot-download-link" href="${escHtml(`/api/backups/${encodeURIComponent(b.name)}/download`)}" download="${escHtml(b.name)}">${iconSvg('download')}<span>Download</span></a>
      </li>`).join('')}</ul>`
    : '<p class="mono-meta">No snapshots recorded yet. Create one to save an atomic SQLite copy you can download anytime.</p>';
  const lastHash = lastBackup?.sha256 ? `, sha256 <code>${escHtml(String(lastBackup.sha256).slice(0, 16))}…</code>` : '';
  const snapDesc = 'Creates an atomic SQLite <code>VACUUM INTO</code> snapshot with <code>PRAGMA integrity_check</code> verification (excludes <code>secret.token</code>).';

  return `<section class="settings-card">
      <h3>Database &amp; Storage</h3>
      <div class="settings-stat-grid">${stats.map(([v, l]) => `<div class="settings-stat"><span class="settings-stat-val">${v}</span><span class="mono-meta">${l}</span></div>`).join('')}</div>
      <p class="mono-meta">FTS5 search: ${dbStats.fts ? 'active' : 'fallback'} · Free disk: ${escHtml(diskFree)} · Server: v${escHtml(effective.version || '')} (${escHtml(effective.uiHash || '')})</p>
    </section>
    <section class="settings-card">
      ${cardHead('<h3>Workspace Snapshots</h3>', snapDesc, btn('btn-primary btn-xs', 'Create Snapshot', 'data-settings-create-backup="1"'))}
      ${lastBackup ? `<p class="test-result ok">Verified snapshot saved: <code>${escHtml(lastBackup.name)}</code> (${escHtml(formatBytes(lastBackup.size_bytes ?? lastBackup.bytes ?? 0))}${lastHash})</p>` : ''}
      ${backupRows}
    </section>
    <section class="settings-card">
      <h3>Export Current Session</h3>
      <div class="settings-action-row">${btn('btn-secondary btn-xs', 'Export Markdown (.md)', 'data-settings-export="md"')}${btn('btn-secondary btn-xs', 'Export JSON (.json)', 'data-settings-export="json"')}</div>
    </section>`;
}
