// Hermes-Beating Memory Profiles (USER.md / MEMORY.md), Routines / Cron Inbox,
// Skills Manager, and Opt-In Telegram Messaging Bridge UI (Agent Hub v3.0)
// Pure, zero-dependency, strict-CSP safe renderers.
import { iconSvg } from './icons.js';
import { escHtml } from './markdown.js';
import { formatRelativeTime } from './views.js';

export const USER_PROFILE_LIMIT = 1500;
export const WORKSPACE_MEMORY_LIMIT = 2500;

const HOOK_EVENTS = [
  { id: 'on_turn_done', label: 'After agent turn completes' },
  { id: 'on_proposal', label: 'When a proposal is posted' },
  { id: 'on_lease_conflict', label: 'On file lease conflict (409)' },
  { id: 'on_budget_warn', label: 'On budget cap warning' },
];

/**
 * Render editable `USER.md` (About Me, 1,500 chars) or `MEMORY.md` (Workspace Memory, 2,500 chars)
 * profile panel inside `#memoryDialog`. Strictly CSP-safe using `<progress>` meters.
 */
export function renderMemoryProfileEditor({
  scope = 'user',
  content = '',
  updatedAt = '',
  diskPath = '',
  syncDisk = true,
  saving = false,
  uiMode = 'full',
} = {}) {
  const isUser = scope === 'user';
  const limit = isUser ? USER_PROFILE_LIMIT : WORKSPACE_MEMORY_LIMIT;
  const text = String(content || '');
  const len = text.length;
  const pct = Math.min(100, Math.round((len / limit) * 100));
  const meterCls = len > limit ? 'is-exceeded' : pct >= 85 ? 'is-warn' : '';
  const heading = isUser
    ? 'About Me (USER.md)'
    : uiMode === 'simple'
      ? 'Project Memory'
      : 'Workspace Memory (MEMORY.md)';
  const desc = isUser
    ? 'Your personal style, tone, and durable preferences. Injected as a frozen session-start snapshot across every connected AI app to keep prompt caching intact.'
    : 'Project conventions and architecture notes shared with connected MCP apps and built-in runners.';
  const placeholder = isUser
    ? 'e.g. Prefer concise answers with concrete examples. Ask before deleting files. Primary stack: TypeScript, Rust, Node.'
    : 'e.g. Run `npm test` before finishing changes. All UI modules must follow strict CSP with zero inline styles.';

  return `<form class="memory-profile-form" data-memory-profile-form="${escHtml(scope)}">
    <div class="memory-profile-head">
      <div>
        <h3 class="memory-profile-title">${escHtml(heading)}</h3>
        <p class="modal-desc tight">${escHtml(desc)}</p>
      </div>
      <div class="memory-profile-budget">
        <span class="mono-meta" data-profile-count="${escHtml(scope)}">${len} / ${limit} chars</span>
        <progress class="usage-meter ${meterCls}" data-profile-meter="${escHtml(scope)}" value="${pct}" max="100" aria-label="Character budget"></progress>
      </div>
    </div>
    <textarea class="field-textarea mono-input memory-profile-ta" name="content" rows="9" maxlength="${limit}" placeholder="${escHtml(placeholder)}" aria-label="${escHtml(heading)}">${escHtml(text)}</textarea>
    <div class="memory-profile-foot">
      <label class="check-row" data-dev-only="1">
        <input type="checkbox" name="syncDisk" ${syncDisk ? 'checked' : ''} />
        <span>Sync to disk${diskPath ? ` (<code>${escHtml(diskPath)}</code>)` : isUser ? ' (<code>USER.md</code>)' : ' (<code>.agent-hub/MEMORY.md</code>)'}</span>
      </label>
      <span class="flex-1"></span>
      ${updatedAt ? `<span class="mono-meta">Saved ${escHtml(formatRelativeTime(updatedAt))}</span>` : ''}
      <button type="submit" class="btn-primary btn-xs"${saving ? ' disabled' : ''}>${saving ? 'Saving…' : 'Save profile'}</button>
    </div>
  </form>`;
}

/** Local wall time on the server is the clock used by matchesCron(). */
export function scheduleExpression(repeat, time, custom = '') {
  if (repeat === 'custom') return String(custom).trim();
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return '';
  const days = { weekdays: '1-5', daily: '*', monday: '1' }[repeat];
  return days ? `${Number(match[2])} ${Number(match[1])} * * ${days}` : '';
}

function scheduleLabel(expr) {
  const text = String(expr || '').trim();
  const match = /^(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+(\*|1-5|[0-7])$/.exec(text);
  if (!match) return text || 'No schedule';
  const [, minutes, hours, days] = match;
  const day = days === '*' ? 'Daily' : days === '1-5' ? 'Weekdays'
    : ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][Number(days) % 7];
  return `${day} at ${hours.padStart(2, '0')}:${minutes.padStart(2, '0')}`;
}

function routineTrigger(a, status) {
  if (a.trigger_type === 'cron') {
    const schedule = `${scheduleLabel(a.cron_expr)} · ${status?.timeZone || 'Server time'}`;
    return ['clock', schedule, status?.cronActive === false ? 'Scheduler off' : 'Scheduled'];
  }
  if (a.trigger_type === 'file_watch' || a.trigger_type === 'watch') {
    const active = !Array.isArray(status?.watching) || status.watching.includes(a.id);
    return ['file', a.watch_glob || 'All project files', active ? 'Watching' : 'Watch inactive'];
  }
  if (a.trigger_type === 'hook') {
    return ['plug', HOOK_EVENTS.find(h => h.id === a.hook_event)?.label || a.hook_event || 'Project event', 'Active'];
  }
  if (a.trigger_type === 'webhook') return ['plug', 'Incoming webhook', 'Active'];
  return ['play', 'Run by hand', 'Manual'];
}

function routineCard(a, channels, status, pending) {
  const review = Boolean(a.schedule_review_required);
  const enabled = !review && a.enabled !== 0 && a.enabled !== false;
  const running = status?.inFlight?.includes(a.id) || pending.has(`run:${a.id}`);
  const [icon, trigger, mode] = routineTrigger(a, status);
  const manual = a.trigger_type === 'manual';
  const script = a.action_type === 'command' || a.action_type === 'script';
  const label = running ? 'Running' : !enabled ? 'Paused' : mode;
  const active = ['Running', 'Watching', 'Active', 'Scheduled'].includes(label);
  const dest = channels.find(ch => ch.name === a.channel)?.display_name || a.channel;
  const sender = script ? 'Command' : a.agent_id ? '@' + a.agent_id : 'Message';
  const action = String(script ? a.command || '' : a.prompt || '');
  const content = `<div class="routine-prompt${script ? ' mono-meta' : ''}">${escHtml(action)}</div>`;
  const id = escHtml(a.id);
  const disabled = pending.has(`change:${a.id}`) ? ' disabled' : '';
  return `<article class="routine-item" data-auto-id="${id}">
    <div class="routine-top">
      <h3>${escHtml(a.name)}</h3>
      <span class="routine-state${active ? ' is-active' : ''}">${escHtml(label)}</span>
    </div>
    <div class="routine-trigger"${a.cron_expr ? ` title="${escHtml(a.cron_expr)}"` : ''}>${iconSvg(icon)}<span>${escHtml(trigger)}</span></div>
    ${review ? '<p class="routine-note">Paused after upgrade. Review the schedule and action before enabling it. Missed runs will stay skipped.</p>' : ''}
    ${enabled && mode === 'Watch inactive' ? '<p class="routine-note">Check the project folder. This file watcher is not running.</p>' : ''}
    <div class="routine-body">
      <span class="routine-destination">${escHtml(sender)}${dest ? ` → #${escHtml(dest)}` : ''}${a.worktree ? ' · Git worktree' : ''}</span>
      ${action.length > 300 || action.split('\n').length > 4
        ? `<details${review ? ' open' : ''}><summary>View ${script ? 'command' : 'message'}</summary>${content}</details>`
        : content}
    </div>
    <div class="routine-footer">
      <span>${a.last_run_at ? `Last run ${escHtml(formatRelativeTime(a.last_run_at))}` : 'No runs yet'}${active && a.next_run_at ? ` · Next ${escHtml(formatRelativeTime(a.next_run_at))}` : ''}</span>
      <div class="entry-actions">
        <button type="button" class="btn-secondary btn-xs" data-auto-run="${id}"${running ? ' disabled' : ''}>${iconSvg('play')}<span>${running ? 'Running…' : 'Run now'}</span></button>
        ${manual ? '' : `<button type="button" class="btn-secondary btn-xs" data-auto-toggle-enabled="${id}" data-enabled="${enabled ? '1' : '0'}"${disabled}>${enabled ? 'Pause' : review ? 'Enable schedule' : 'Enable'}</button>`}
        <button type="button" class="btn-ghost-danger btn-xs" data-auto-delete="${id}"${running || disabled ? ' disabled' : ''}>Delete</button>
      </div>
    </div>
  </article>`;
}

/**
 * Render the Full-mode Automations, Cron Inbox & Skills view (`#viewAutomations`).
 */
export function renderAutomationsView({
  activeTab = 'routines',
  automations = [],
  runs = [],
  skills = [],
  channels = [],
  agents = [],
  showCreateForm = false,
  showSkillForm = false,
  loading = false,
  status = null,
  pending = new Set(),
  unavailable = [],
} = {}) {
  const activeRunsCount = (runs || []).length;
  const routinesCount = (automations || []).length;
  const skillsCount = (skills || []).length;

  const tabsHtml = `<div class="ledger-subtabs" role="tablist" aria-label="Routines and skills sections">
    <button type="button" class="ledger-subtab${activeTab === 'routines' ? ' active' : ''}" data-auto-tab="routines" role="tab" tabindex="${activeTab === 'routines' ? 0 : -1}" aria-selected="${activeTab === 'routines'}">
      <span>Routines</span>
      <span class="subtab-count">${routinesCount}</span>
    </button>
    <button type="button" class="ledger-subtab${activeTab === 'inbox' ? ' active' : ''}" data-auto-tab="inbox" role="tab" tabindex="${activeTab === 'inbox' ? 0 : -1}" aria-selected="${activeTab === 'inbox'}">
      <span>Runs</span>
      <span class="subtab-count">${activeRunsCount}</span>
    </button>
    <button type="button" class="ledger-subtab${activeTab === 'skills' ? ' active' : ''}" data-auto-tab="skills" role="tab" tabindex="${activeTab === 'skills' ? 0 : -1}" aria-selected="${activeTab === 'skills'}">
      <span>Skills</span>
      <span class="subtab-count">${skillsCount}</span>
    </button>
  </div>`;

  let bodyHtml = '';

  if (activeTab === 'routines') {
    const chOptions = (channels || [])
      .filter((c) => !c.archived)
      .map((c) => `<option value="${escHtml(c.name)}">#${escHtml(c.display_name || c.name)}</option>`)
      .join('');
    const agentOptions = (agents || [])
      .map((a) => `<option value="${escHtml(a.config?.id || a.id)}">@${escHtml(a.config?.id || a.id)}</option>`)
      .join('');
    const hookOptions = HOOK_EVENTS.map((h) => `<option value="${escHtml(h.id)}">${escHtml(h.label)}</option>`).join('');

    const createForm = showCreateForm
      ? `<form class="create-panel" data-auto-create-form="1" autocomplete="off">
          <div class="form-grid two-col">
            <label class="field-label">
              <span>Name</span>
              <input class="field-input" name="name" type="text" required maxlength="80" placeholder="Morning brief" />
            </label>
            <label class="field-label">
              <span>When</span>
              <select class="field-select" name="trigger_type" data-auto-trigger-type="1">
                <option value="manual">Only when I run it</option>
                <option value="cron">On a schedule</option>
                <option value="file_watch">When files change</option>
                <option value="hook">On a project event</option>
              </select>
            </label>
            <label class="field-label hidden" data-auto-field-cron="1">
              <span>Repeat</span>
              <select class="field-select" name="repeat">
                <option value="weekdays">Weekdays</option>
                <option value="daily">Every day</option>
                <option value="monday">Every Monday</option>
                <option value="custom">Custom cron</option>
              </select>
            </label>
            <label class="field-label hidden" data-auto-field-time="1">
              <span>Time · ${escHtml(status?.timeZone || 'Server time')}</span>
              <input class="field-input" name="time" type="time" />
            </label>
            <label class="field-label hidden" data-auto-field-custom="1">
              <span>Cron expression · ${escHtml(status?.timeZone || 'Server time')}</span>
              <input class="field-input mono-input" name="cron_expr" type="text" placeholder="0 9 * * 1-5" maxlength="120" />
            </label>
            <label class="field-label hidden" data-auto-field-watch="1">
              <span>Files to watch</span>
              <input class="field-input mono-input" name="watch_glob" type="text" placeholder="src/**/*.mjs" />
            </label>
            <label class="field-label hidden" data-auto-field-hook="1">
              <span>Event</span>
              <select class="field-select" name="hook_event">${hookOptions}</select>
            </label>
            <label class="field-label">
              <span>Action</span>
              <select class="field-select" name="action_type" data-auto-action-type="1">
                <option value="agent">Send a message</option>
                <option value="command">Run a command</option>
              </select>
            </label>
            <label class="field-label">
              <span>Post in</span>
              <select class="field-select" name="channel" required>${chOptions || '<option value="">Choose an active room</option>'}</select>
            </label>
            <label class="field-label" data-auto-field-agent="1">
              <span>Notify</span>
              <select class="field-select" name="agent_id"><option value="">Use @mentions</option>${agentOptions}</select>
            </label>
          </div>
          <label class="field-label" data-auto-field-prompt="1">
            <span>Prompt</span>
            <textarea class="field-textarea" name="prompt" rows="2" required maxlength="32000" placeholder="Summarize overnight changes and flag failing checks."></textarea>
          </label>
          <label class="field-label hidden" data-auto-field-command="1">
            <span>Shell command</span>
            <input class="field-input mono-input" name="command" type="text" maxlength="4096" placeholder="npm test" />
          </label>
          <div class="form-actions">
            <label class="check-row"><input type="checkbox" name="worktree" /><span>Create a separate Git worktree</span></label>
            <span class="flex-1"></span>
            <button type="button" class="btn-secondary btn-sm" data-auto-toggle-form="0">Cancel</button>
            <button type="submit" class="btn-primary btn-sm">Create Routine</button>
          </div>
        </form>`
      : '';

    const cards = automations.length
      ? automations.map(a => routineCard(a, channels, status, pending)).join('')
      : showCreateForm ? '' : `<div class="empty-state">
          <h3>What do you do on repeat?</h3>
          <p>Save a message or command here. Run it by hand, on a schedule or when project files change.</p>
        </div>`;

    bodyHtml = `<div class="pane-toolbar">
      <div class="toolbar-group"><span class="mono-meta">${routinesCount} ${routinesCount === 1 ? 'routine' : 'routines'}</span></div>
      <div class="toolbar-group">
        <button type="button" class="btn-secondary btn-xs" data-auto-refresh="1">${iconSvg('refresh')}<span>Refresh</span></button>
        ${showCreateForm ? '' : `<button type="button" class="btn-primary btn-sm" data-auto-toggle-form="1">${iconSvg('plus')}<span>New routine</span></button>`}
      </div>
    </div>
    ${createForm}
    <div class="entry-list routine-list">${unavailable.includes('routines') ? '' : loading && !routinesCount ? '<p class="mono-meta">Loading routines…</p>' : cards}</div>`;
  } else if (activeTab === 'inbox') {
    const byId = new Map((automations || []).map((a) => [a.id, a]));
    const rows = (runs || []).length
      ? runs
          .map((r) => {
            const parent = byId.get(r.automation_id);
            const name = parent?.name || r.automation_name || r.automation_id || 'Routine';
            const stNorm = String(r.status || '').toLowerCase();
            const ok = stNorm === 'ok' || stNorm === 'done' || stNorm === 'success' || stNorm === 'succeeded' || stNorm === 'completed';
            const running = stNorm === 'running';
            const statusCls = ok ? 'st-active' : running ? 'st-working' : 'sev-high';
            const output = String(r.output || '').trim();
            const error = String(r.error || '').trim();
            const channel = r.channel || parent?.channel || '';
            return `<article class="entry-row">
              <div class="entry-head">
                <div class="entry-title-group">
                  <span class="entry-title">${escHtml(name)}</span>
                  ${r.trigger_source ? `<span class="mono-meta">${escHtml(r.trigger_source)}</span>` : ''}
                </div>
                <div class="entry-badges">
                  <span class="tag-pill ${statusCls}">${escHtml(r.status || 'done')}</span>
                  ${r.message_seq ? `<button type="button" class="tag-pill clickable" data-jump-seq="${Number(r.message_seq)}" data-run-channel="${escHtml(channel)}" aria-label="Open message #${Number(r.message_seq)}">#${Number(r.message_seq)}</button>` : ''}
                </div>
              </div>
              ${error && error !== output ? `<p class="routine-note">${escHtml(error)}</p>` : ''}
              ${output ? `<pre class="auto-run-output" tabindex="0">${escHtml(output.slice(0, 1200))}</pre>` : ''}
              ${output.length > 1200 ? `<details><summary>Show remaining output</summary><pre class="auto-run-output" tabindex="0">${escHtml(output.slice(1200))}</pre></details>` : ''}
              <div class="entry-foot">
                <div class="entry-meta-items">
                  <span>started ${escHtml(formatRelativeTime(r.started_at))}</span>
                  ${r.finished_at ? `<span>finished ${escHtml(formatRelativeTime(r.finished_at))}</span>` : ''}
                </div>
              </div>
            </article>`;
          })
          .join('')
      : `<div class="empty-state">
          <h3>No runs yet</h3>
          <p>Results and errors from this project will appear here.</p>
        </div>`;

    bodyHtml = `<div class="pane-toolbar">
      <div class="toolbar-group"><span class="mono-meta">${activeRunsCount} recent ${activeRunsCount === 1 ? 'run' : 'runs'}</span></div>
      <div class="toolbar-group">
        <button type="button" class="btn-secondary btn-xs" data-auto-refresh="1">${iconSvg('refresh')}<span>Refresh</span></button>
      </div>
    </div>
    <div class="entry-list">${unavailable.includes('inbox') ? '' : loading && !activeRunsCount ? '<p class="mono-meta">Loading runs…</p>' : rows}</div>`;
  } else {
    // Skills tab
    const skillForm = showSkillForm
      ? `<form class="create-panel" data-skill-create-form="1" autocomplete="off">
          <div class="form-grid two-col">
            <label class="field-label">
              <span>Slash command</span>
              <input class="field-input mono-input" name="name" type="text" required maxlength="64" placeholder="review-pr" />
            </label>
            <label class="field-label">
              <span>Short description</span>
              <input class="field-input" name="description" type="text" maxlength="160" placeholder="When to use this skill" />
            </label>
          </div>
          <label class="field-label">
            <span>Skill prompt / instructions (supports <code>$ARGUMENTS</code>)</span>
            <textarea class="field-textarea mono-input" name="prompt" rows="4" required placeholder="Review $ARGUMENTS and point to the lines that need a change."></textarea>
          </label>
          <div class="form-actions">
            <button type="button" class="btn-secondary btn-sm" data-skill-toggle-form="0">Cancel</button>
            <button type="submit" class="btn-primary btn-sm">Save Skill</button>
          </div>
        </form>`
      : '';

    const skillCards = (skills || []).length
      ? skills
          .map((s) => {
            const src = String(s.source || 'workspace');
            const badgeLabel = src.includes('hermes')
              ? '~/.hermes'
              : src.includes('claude')
                ? '.claude'
                : src.includes('agents')
                  ? '~/.agents'
                  : src === 'db' || src === 'sqlite'
                    ? 'workspace db'
                    : '.agent-hub';
            const deletable = ['db', 'sqlite', 'workspace-hub', 'workspace-skill'].includes(src) && s.readOnly !== true;
            const slug = s.id || s.slug || s.name;
            return `<article class="entry-row" data-skill-id="${escHtml(slug)}">
              <div class="entry-head">
                <div class="entry-title-group">
                  <code class="secret-name-code">/${escHtml(slug)}</code>
                  <span class="entry-title">${escHtml(s.name || slug)}</span>
                </div>
                <div class="entry-badges">
                  <span class="tag-pill">${escHtml(badgeLabel)}</span>
                </div>
              </div>
              <div class="entry-body">
                ${s.description ? `<div class="entry-detail-line">${escHtml(s.description)}</div>` : ''}
                ${s.prompt ? `<div class="entry-detail-line mono-meta">${escHtml(String(s.prompt).slice(0, 220))}${String(s.prompt).length > 220 ? '…' : ''}</div>` : ''}
              </div>
              <div class="entry-foot">
                <div class="entry-meta-items">
                  ${s.filePath ? `<span>${escHtml(s.filePath)}</span>` : ''}
                </div>
                <div class="entry-actions">
                  <button type="button" class="btn-primary btn-xs" data-skill-use="${escHtml(slug)}">Use in chat</button>
                  ${deletable ? `<button type="button" class="btn-ghost-danger btn-xs" data-skill-delete="${escHtml(slug)}">Delete</button>` : ''}
                </div>
              </div>
            </article>`;
          })
          .join('')
      : showSkillForm ? '' : `<div class="empty-state">
          <h3>No saved skills yet</h3>
          <p>Save a prompt you use often. Type / in chat to find it again.</p>
        </div>`;

    bodyHtml = `<div class="pane-toolbar">
      <div class="toolbar-group"><span class="mono-meta">${skillsCount} ${skillsCount === 1 ? 'skill' : 'skills'} available via /</span></div>
      <div class="toolbar-group">
        <button type="button" class="btn-secondary btn-xs" data-auto-refresh="1">${iconSvg('refresh')}<span>Refresh</span></button>
        ${showSkillForm ? '' : `<button type="button" class="btn-primary btn-sm" data-skill-toggle-form="1">${iconSvg('plus')}<span>New skill</span></button>`}
      </div>
    </div>
    ${skillForm}
    <div class="entry-list">${unavailable.includes('skills') ? '' : loading && !skillsCount ? '<p class="mono-meta">Loading skills…</p>' : skillCards}</div>`;
  }

  const notice = unavailable.includes(activeTab)
    ? '<p class="routine-note" role="alert">Couldn’t load this section. Refresh to try again.</p>'
    : '';
  return `${tabsHtml}${notice}${bodyHtml}`;
}

/**
 * Render the opt-in Telegram Bot Long-Polling Bridge card inside Settings → Push Webhooks / Bridges.
 */
export function renderTelegramBridgeCard({
  bridge = {},
  channels = [],
  testResult = null,
  saving = false,
  testing = false,
} = {}) {
  const cfg = bridge && typeof bridge === 'object' ? bridge : {};
  const enabled = Boolean(cfg.enabled);
  const hasToken = Boolean(cfg.has_token || cfg.hasToken || cfg.has_token_hint);
  const allowedChatIds = Array.isArray(cfg.allowedChatIds || cfg.allowed_chat_ids)
    ? (cfg.allowedChatIds || cfg.allowed_chat_ids).join(', ')
    : String(cfg.allowedChatIds || cfg.allowed_chat_ids || '');
  const defaultChannel = String(cfg.channel || cfg.default_channel || cfg.defaultChannel || 'general');
  const chOpts = (channels || [])
    .filter((c) => !c.archived)
    .map(
      (c) =>
        `<option value="${escHtml(c.name)}"${c.name === defaultChannel ? ' selected' : ''}>#${escHtml(c.display_name || c.name)}</option>`,
    )
    .join('');

  const resultHtml = testResult
    ? `<p class="test-result ${testResult.ok ? 'ok' : 'bad'}" aria-live="polite">${escHtml(testResult.message || (testResult.ok ? 'Telegram bot connected.' : 'Telegram test failed.'))}</p>`
    : '';

  return `<form class="settings-card" data-settings-telegram-form="1" autocomplete="off">
    <div class="settings-card-head">
      <div>
        <h3>Messaging Bridge: Telegram Bot</h3>
        <p class="mono-meta">Strictly opt-in (OFF by default). Uses long-polling (no public URL needed) so you can message @agents from Telegram and receive Cron Inbox digests.</p>
      </div>
      <label class="settings-switch">
        <input type="checkbox" name="enabled" ${enabled ? 'checked' : ''} />
        <span>${enabled ? 'Enabled' : 'Off'}</span>
      </label>
    </div>

    <div class="form-grid two-col">
      <label class="field-label">
        <span class="webhook-token-label">
          <span>Bot Token (from @BotFather)</span>
          ${hasToken ? '<span class="tag-pill st-active">Saved in keychain</span>' : ''}
        </span>
        <input class="field-input mono-input" type="password" name="token" autocomplete="new-password" placeholder="${hasToken ? 'Saved safely (leave blank to keep)' : '123456:ABC-DEF…'}" />
      </label>
      <label class="field-label">
        <span>Allowed Chat IDs (comma-separated, required)</span>
        <input class="field-input mono-input" type="text" name="allowedChatIds" value="${escHtml(allowedChatIds)}" placeholder="e.g. 123456789" />
      </label>
      <label class="field-label">
        <span>Default Room</span>
        <select class="field-select" name="channel">${chOpts || '<option value="general">#general</option>'}</select>
      </label>
    </div>

    ${resultHtml}

    <div class="form-actions">
      <button type="button" class="btn-secondary btn-xs" data-settings-test-telegram="1"${testing ? ' disabled' : ''}>${testing ? 'Testing…' : 'Test Bot'}</button>
      <button type="submit" class="btn-primary btn-xs"${saving ? ' disabled' : ''}>${saving ? 'Saving…' : 'Save Bridge'}</button>
    </div>
  </form>`;
}
