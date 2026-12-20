import { contextReading } from './context-usage.js';
import { iconSvg } from './icons.js';
import { MAX_SCREENSHOTS, screenshotUrl } from './chat-images.js';
import { escHtml, renderMarkdown } from './markdown.js';
import { agentContext } from './mentions.js';
import { ONBOARDING_STARTERS } from './starters.js';
import {
  findUnansweredWakeTargets,
  formatLeaseExpiry,
  getAgentChannelMembership,
  getBlindRound,
  getChannelDraft,
  getCompareTargets,
  isAgentInChannelRoom,
  isChannelMuted,
  normalizeChannelRoster,
} from './ux.js';

const QUICK_REACTIONS = ['ack', 'approved', 'done', 'blocked', 'eyes'];

// Shared local micro-helpers (strict CSP: zero inline styles or event handlers).
const plural = (n, s, p = `${s}s`) => `${n} ${n === 1 ? s : p}`;
const toSet = (v) => (v instanceof Set ? v : new Set(Array.isArray(v) ? v : []));
const firstArray = (...vals) => vals.find(Array.isArray) || [];
const cleanHandle = (raw, fallback = 'claude') =>
  String(raw || fallback).trim().toLowerCase().replace(/^@/, '').replace(/[^a-z0-9_-]/g, '') || fallback;
const pill = (text, cls = '', attrs = '') =>
  `<span class="tag-pill${cls ? ` ${cls}` : ''}"${attrs}>${escHtml(text)}</span>`;
const btn = (cls, attrs, html) => `<button type="button" class="${cls}"${attrs ? ` ${attrs}` : ''}>${html}</button>`;
const emptyBox = (title, body, { cls = '', action = '', icon = '' } = {}) =>
  `<div class="empty-state${cls ? ` ${cls}` : ''}">${icon}<h3>${title}</h3><p>${body}</p>${action ? `<div class="empty-state-actions">${action}</div>` : ''}</div>`;
const entryRow = ({ cls = '', attrs = '', headLeft, headRight = '', body = '', footLeft = '', footRight = '' }) =>
  `<article class="entry-row${cls ? ` ${cls}` : ''}"${attrs}>
    <div class="entry-head"><div class="entry-title-group">${headLeft}</div>${headRight ? `<div class="entry-badges">${headRight}</div>` : ''}</div>
    ${body ? `<div class="entry-body">${body}</div>` : ''}
    ${footLeft || footRight ? `<div class="entry-foot">${footLeft ? `<div class="entry-meta-items">${footLeft}</div>` : ''}${footRight ? `<div class="entry-actions">${footRight}</div>` : ''}</div>` : ''}
  </article>`;
const pathsRow = (paths) =>
  paths.length ? `<div class="scope-paths-row">${paths.map((p) => `<code class="scope-path-chip">${escHtml(p)}</code>`).join('')}</div>` : '';
const formatDur = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`);
const hasRunMetaData = (meta) =>
  Boolean(meta && ((meta.managed && meta.run_id) || (Array.isArray(meta.timeline) && meta.timeline.length > 0) || meta.thinking || meta.thinking_summary));
const reachMapOf = (reachability) =>
  new Map((Array.isArray(reachability?.agents) ? reachability.agents : []).filter((r) => r?.id).map((r) => [String(r.id).toLowerCase(), r]));
const mapGet = (m, k) => (m instanceof Map ? m.get(k) : m?.[k]);

export function agentHueClass(agentId) {
  const id = String(agentId || 'system').toLowerCase();
  if (id === 'system') return 'hue-system';
  let h = 0;
  for (let i = 0; i < id.length; i++) h = ((h << 5) - h + id.charCodeAt(i)) | 0;
  return `hue-${Math.abs(h) % 8}`;
}

export function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

export function formatRelativeTime(iso) {
  if (!iso) return 'never';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function formatDateLabel(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const ds = d.toDateString();
  if (ds === new Date().toDateString()) return 'Today';
  if (ds === new Date(Date.now() - 86400000).toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

const ATTN_TITLES = {
  approval: 'Needs approval or input',
  running: 'Agent running',
  done: 'Completed reply unread',
  error: 'Error or budget cap reached',
};

const QUIET_NEW_GRACE_MS = 5 * 60 * 1000;

function isQuietEmptyChannel(c, { state, wsId, attnMap, hasChildren }) {
  if (!c || c.archived || isGeneralChannel(c) || c.kind === 'temp' || hasChildren) return false;
  if (Number(c.message_count || 0) > 0) return false;
  if (state.view === 'chat' && state.channel === c.name) return false;
  if ((state.unreadByChannel?.[c.name] || 0) > 0) return false;
  if (getChannelDraft(state.drafts, c.name, wsId).trim()) return false;
  if (mapGet(attnMap, c.name)) return false;
  if (c.created_at) {
    const createdMs = Date.parse(c.created_at);
    if (Number.isFinite(createdMs) && Date.now() - createdMs < QUIET_NEW_GRACE_MS) return false;
  }
  return true;
}

export function partitionSidebarChannels(wsChannels, state = {}) {
  const wsId = state.workspaceId || 'default';
  const pinnedSet = toSet(state.pinnedChannels);
  const attnMap = state.channelAttention || {};
  const { pinned, unpinned, archived } = partitionChannelsByPinned(wsChannels, pinnedSet);
  const general = pinned.filter(isGeneralChannel);
  const customPinned = pinned.filter((c) => !isGeneralChannel(c));

  const activeByName = new Map();
  for (const c of [...general, ...customPinned, ...unpinned]) activeByName.set(c.name, c);

  // Build parent -> child sub-thread buckets for unpinned channels whose parent is an active channel.
  const childrenByParent = new Map();
  const childNames = new Set();
  for (const c of unpinned) {
    const pName = String(c.parent_channel || '').trim();
    if (!pName || pName === c.name || !activeByName.has(pName)) continue;
    // Avoid nesting under another nested temp child; attach to nearest top-level ancestor.
    let topParent = pName;
    const seen = new Set([c.name]);
    for (let hops = 0; hops < 8; hops++) {
      const parentObj = activeByName.get(topParent);
      if (!parentObj) break;
      const up = String(parentObj.parent_channel || '').trim();
      if (!up || seen.has(up) || !activeByName.has(up)) break;
      seen.add(topParent);
      topParent = up;
    }
    if (!childrenByParent.has(topParent)) childrenByParent.set(topParent, []);
    childrenByParent.get(topParent).push(c);
    childNames.add(c.name);
  }

  const mainActive = [];
  const standaloneTemp = [];
  const quietEmpty = [];
  for (const c of unpinned) {
    if (childNames.has(c.name)) continue;
    const hasChildren = (childrenByParent.get(c.name)?.length || 0) > 0;
    if (c.kind === 'temp') standaloneTemp.push(c);
    else if (isQuietEmptyChannel(c, { state, wsId, attnMap, hasChildren })) quietEmpty.push(c);
    else mainActive.push(c);
  }

  return { general, customPinned, mainActive, standaloneTemp, quietEmpty, childrenByParent, archived };
}

export function renderChannelList(state) {
  const wsId = state.workspaceId || 'default';
  const wsChannels = (state.channels || []).filter((c) => (c.workspace_id || 'default') === wsId);
  const wsNames = new Set(wsChannels.map((c) => c.name));
  const mutedSet = toSet(state.mutedChannels);
  const totalUnreadAll = Object.entries(state.unreadByChannel || {}).reduce(
    (sum, [ch, n]) => (!wsNames.has(ch) || isChannelMuted(mutedSet, ch, wsId) ? sum : sum + (Number(n) || 0)),
    0,
  );
  const allActive = state.view === 'chat' && state.channel === 'all';
  const hasMultiWs = Array.isArray(state.workspaces) && state.workspaces.length > 1;
  const totalCount = wsId === 'default' && !hasMultiWs && state.totalMessages != null
    ? state.totalMessages
    : wsChannels.reduce((sum, c) => sum + (c.message_count || 0), 0);

  const allRow = `<button type="button" class="channel-btn ${allActive ? 'active' : ''}" data-ch="all">
    <span class="channel-name-wrap"><span class="channel-prefix">*</span><span class="channel-label">all channels</span></span>
    <span class="channel-meta">${totalUnreadAll > 0 && !allActive ? `<span class="channel-unread">${totalUnreadAll}</span>` : ''}<span class="channel-count">${totalCount}</span></span>
  </button>`;

  const attnMap = state.channelAttention || {};
  const wtMap = state.channelWorktrees || {};

  const row = (c, { isPinned = false, isSubthread = false } = {}) => {
    const isActive = state.view === 'chat' && state.channel === c.name;
    const unread = state.unreadByChannel?.[c.name] || 0;
    const hasDraft = Boolean(getChannelDraft(state.drafts, c.name, wsId).trim());
    const isMuted = isChannelMuted(mutedSet, c.name, wsId);
    const label = c.display_name || c.name;
    const attn = mapGet(attnMap, c.name);
    const chWt = mapGet(wtMap, c.name);
    const isTemp = c.kind === 'temp' && !isGeneralChannel(c);
    const prefix = isSubthread ? '<span class="channel-prefix channel-sub-prefix" aria-hidden="true">↳</span>'
      : isTemp ? `<span class="channel-prefix channel-temp-prefix" aria-hidden="true">${iconSvg('gitBranch')}</span>`
      : '<span class="channel-prefix">#</span>';
    const mergedTag = c.archived && c.merged_into
      ? `<span class="channel-merged-tag" title="Pulled back into #${escHtml(c.merged_into)}">merged</span>`
      : '';
    return `<div class="channel-row${c.archived ? ' archived' : ''}${isMuted ? ' is-muted' : ''}${isPinned ? ' is-pinned' : ''}${isTemp ? ' is-temp' : ''}${isSubthread ? ' is-subthread' : ''}${attn ? ` has-attn-${escHtml(attn)}` : ''}">
      <button type="button" class="channel-btn ${isActive ? 'active' : ''}" data-ch="${escHtml(c.name)}" title="${escHtml(c.topic || label)}${isTemp ? ' (temp sub-thread)' : ''}${isMuted ? ' (muted)' : ''}">
        <span class="channel-name-wrap">
          ${attn && ATTN_TITLES[attn] ? `<span class="attn-ring attn-${escHtml(attn)}" title="${escHtml(ATTN_TITLES[attn])}" aria-label="${escHtml(ATTN_TITLES[attn])}"></span>` : ''}
          ${prefix}<span class="channel-label">${escHtml(label)}</span>
          ${isPinned && !isGeneralChannel(c) ? `<span class="channel-pin-mark" title="Pinned room" aria-label="Pinned">${iconSvg('pin')}</span>` : ''}
          ${mergedTag}
          ${chWt?.branch ? `<span class="channel-wt-tag mono-meta" data-dev-only="1" title="Bound worktree: ${escHtml(chWt.branch)}">${iconSvg('gitBranch')}<span>${escHtml(chWt.branch)}</span></span>` : ''}
          ${hasDraft ? '<span class="channel-draft-dot" title="Unsent draft" aria-label="Unsent draft"></span>' : ''}
          ${isMuted ? '<span class="channel-muted-tag" title="Channel muted (direct @mentions still notify)" aria-label="Muted">muted</span>' : ''}
        </span>
        <span class="channel-meta">${unread > 0 && !isActive ? `<span class="channel-unread">${unread}</span>` : ''}<span class="channel-count">${c.message_count || 0}</span></span>
      </button>
      <button type="button" class="channel-more" data-ch-menu="${escHtml(c.name)}" aria-label="Channel settings for #${escHtml(label)}" title="Sub-thread, pull back, pin, mute, rename or archive">⋯</button>
    </div>`;
  };

  const { general, customPinned, mainActive, standaloneTemp, quietEmpty, childrenByParent, archived } = partitionSidebarChannels(wsChannels, state);

  const subOpenMap = state.subthreadsOpen instanceof Map ? state.subthreadsOpen : new Map(Object.entries(state.subthreadsOpen || {}));
  const renderWithChildren = (c, opts = {}) => {
    const kids = childrenByParent.get(c.name) || [];
    if (!kids.length) return row(c, opts);
    const hasActiveKid = state.view === 'chat' && kids.some((k) => k.name === state.channel);
    const subUnread = kids.reduce((s, k) => s + (isChannelMuted(mutedSet, k.name, wsId) ? 0 : (state.unreadByChannel?.[k.name] || 0)), 0);
    const explicit = subOpenMap.has(c.name) ? subOpenMap.get(c.name) : null;
    const isOpen = explicit !== null ? Boolean(explicit) : (hasActiveKid || subUnread > 0 || kids.length <= 3);
    const kidsHtml = kids.map((k) => row(k, { isSubthread: true })).join('');
    return `${row(c, opts)}<details class="channel-subthreads-group" data-subthreads-of="${escHtml(c.name)}"${isOpen ? ' open' : ''}>
      <summary class="channel-subthreads-summary">
        <span class="channel-subthreads-title">${iconSvg('gitBranch')}<span>${kids.length} sub-thread${kids.length === 1 ? '' : 's'}</span></span>
        ${subUnread > 0 ? `<span class="channel-unread">${subUnread}</span>` : ''}
      </summary>
      <div class="channel-subthreads-list">${kidsHtml}</div>
    </details>`;
  };

  const hasLowerChannels = mainActive.length > 0 || standaloneTemp.length > 0 || quietEmpty.length > 0;
  const pinnedGroup = customPinned.length
    ? `<details class="channel-group channel-pinned-group" id="pinnedChannels"${state.pinnedGroupOpen !== false ? ' open' : ''}>
        <summary class="channel-group-summary"><span class="channel-group-title">${iconSvg('pin')}<span>Pinned</span></span><span class="channel-group-count mono-meta">${customPinned.length}</span></summary>
        <div class="channel-group-list">${customPinned.map((c) => renderWithChildren(c, { isPinned: true })).join('')}</div>
      </details>${hasLowerChannels ? '<div class="channel-group-divider" aria-hidden="true"><span>Channels</span></div>' : ''}`
    : '';

  const tempHasActive = state.view === 'chat' && standaloneTemp.some((c) => c.name === state.channel);
  const tempOpen = state.tempGroupOpen === true || tempHasActive;
  const tempUnread = standaloneTemp.reduce((s, c) => s + (isChannelMuted(mutedSet, c.name, wsId) ? 0 : (state.unreadByChannel?.[c.name] || 0)), 0);
  const tempBlock = standaloneTemp.length
    ? `<details class="channel-group channel-temp-group" id="tempChannels"${tempOpen ? ' open' : ''}>
        <summary class="channel-group-summary"><span class="channel-group-title">${iconSvg('gitBranch')}<span>Temp</span></span><span class="channel-group-meta">${tempUnread > 0 ? `<span class="channel-unread">${tempUnread}</span>` : ''}<span class="channel-group-count mono-meta">${standaloneTemp.length}</span></span></summary>
        <div class="channel-group-list">${standaloneTemp.map((c) => renderWithChildren(c)).join('')}</div>
      </details>`
    : '';

  const quietBlock = quietEmpty.length
    ? `<details class="channel-group channel-quiet-group" id="quietChannels"${state.quietGroupOpen ? ' open' : ''}>
        <summary class="channel-group-summary"><span class="channel-group-title"><span>Quiet</span></span><span class="channel-group-count mono-meta">${quietEmpty.length}</span></summary>
        <div class="channel-group-list">${quietEmpty.map((c) => row(c)).join('')}</div>
      </details>`
    : '';

  const archivedBlock = archived.length
    ? `<details class="channel-archived" id="archivedChannels"${state.archivedOpen ? ' open' : ''}><summary>Archived (${archived.length})</summary>${archived.map((c) => row(c)).join('')}</details>`
    : '';

  return allRow + general.map((c) => renderWithChildren(c)).join('') + pinnedGroup + mainActive.map((c) => renderWithChildren(c)).join('') + tempBlock + quietBlock + archivedBlock;
}

export function renderSubthreadBanner(channel, allChannels = []) {
  if (!channel || isGeneralChannel(channel)) return '';
  const chByName = new Map((allChannels || []).map((c) => [c.name, c]));
  const wsId = channel.workspace_id || 'default';
  const defGen = wsId === 'default' ? 'general' : `${wsId}__general`;
  const labelOf = (name) => {
    const obj = chByName.get(name);
    if (obj) return obj.display_name || obj.name;
    return wsId !== 'default' && name.startsWith(`${wsId}__`) ? name.slice(wsId.length + 2) : name;
  };

  if (channel.archived && channel.merged_into) {
    const targetLabel = labelOf(channel.merged_into);
    const jumpSeqBtn = channel.merged_seq
      ? `<button type="button" class="btn-secondary btn-xs" data-subthread-jump-ch="${escHtml(channel.merged_into)}" data-subthread-jump-seq="${Number(channel.merged_seq)}">Jump to summary #${Number(channel.merged_seq)}</button>`
      : `<button type="button" class="btn-secondary btn-xs" data-subthread-jump-ch="${escHtml(channel.merged_into)}">Go to #${escHtml(targetLabel)}</button>`;
    return `<div class="subthread-bar-inner is-merged">
      <div class="subthread-bar-copy">
        <span class="subthread-bar-icon">${iconSvg('gitMerge')}</span>
        <span>Pulled back into <strong>#${escHtml(targetLabel)}</strong> · read-only history</span>
      </div>
      <div class="subthread-bar-actions">${jumpSeqBtn}</div>
    </div>`;
  }

  const isTemp = channel.kind === 'temp';
  const parentName = channel.parent_channel || '';
  if (!isTemp && !parentName) return '';
  if (channel.archived) return '';

  const targetName = parentName && chByName.get(parentName) && !chByName.get(parentName).archived ? parentName : defGen;
  const targetLabel = labelOf(targetName);
  const parentLink = parentName
    ? ` under <button type="button" class="subthread-parent-link" data-subthread-jump-ch="${escHtml(parentName)}">#${escHtml(labelOf(parentName))}</button>`
    : '';
  return `<div class="subthread-bar-inner is-temp">
    <div class="subthread-bar-copy">
      <span class="subthread-bar-icon">${iconSvg('gitBranch')}</span>
      <span>Temp sub-thread${parentLink}</span>
    </div>
    <div class="subthread-bar-actions">
      <button type="button" class="btn-primary btn-xs subthread-pull-btn" data-open-merge-back="${escHtml(channel.name)}">${iconSvg('gitMerge')}<span>Pull back to #${escHtml(targetLabel)}</span></button>
      <button type="button" class="btn-secondary btn-xs" data-promote-channel="${escHtml(channel.name)}">Promote to main</button>
    </div>
  </div>`;
}

export function renderTidyChannelsBody(channels = [], workspaceId = 'default') {
  const wsId = workspaceId || 'default';
  const wsActive = (channels || []).filter((c) => (c.workspace_id || 'default') === wsId && !c.archived && !isGeneralChannel(c));
  const defGen = wsId === 'default' ? 'general' : `${wsId}__general`;
  const mainTargets = (channels || []).filter((c) => (c.workspace_id || 'default') === wsId && !c.archived && c.kind !== 'temp');
  const emptyRooms = wsActive.filter((c) => Number(c.message_count || 0) === 0);
  const sorted = [...wsActive].sort((a, b) => Number(a.message_count || 0) - Number(b.message_count || 0) || (a.display_name || a.name).localeCompare(b.display_name || b.name));

  const mainCount = wsActive.filter((c) => c.kind !== 'temp').length;
  const tempCount = wsActive.filter((c) => c.kind === 'temp').length;

  const emptySection = emptyRooms.length
    ? `<div class="tidy-empty-card">
        <div class="tidy-empty-copy">
          <strong>${emptyRooms.length} empty ${emptyRooms.length === 1 ? 'channel' : 'channels'}</strong>
          <span class="mono-meta">${emptyRooms.map((c) => `#${escHtml(c.display_name || c.name)}`).join(', ')}</span>
        </div>
        <button type="button" class="btn-secondary btn-xs" id="tidyArchiveEmptyBtn">Archive empty (${emptyRooms.length})</button>
      </div>`
    : '';

  const targetOpts = (mainTargets.length ? mainTargets : [{ name: defGen, display_name: 'general' }])
    .map((c) => `<option value="${escHtml(c.name)}"${c.name === defGen ? ' selected' : ''}>#${escHtml(c.display_name || c.name)}</option>`)
    .join('');

  const listRows = sorted.length
    ? sorted.map((c) => {
        const lbl = c.display_name || c.name;
        const n = Number(c.message_count || 0);
        const isTemp = c.kind === 'temp';
        const preChecked = !isTemp && n > 0 && n <= 20;
        return `<label class="tidy-channel-item">
          <input type="checkbox" class="tidy-ch-check" value="${escHtml(c.name)}"${preChecked ? ' checked' : ''} />
          <span class="tidy-ch-name">#${escHtml(lbl)}</span>
          <span class="tidy-ch-kind${isTemp ? ' is-temp' : ''}">${isTemp ? 'Temp' : 'Main'}</span>
          <span class="tidy-ch-count mono-meta">${n} ${n === 1 ? 'msg' : 'msgs'}</span>
        </label>`;
      }).join('')
    : '<p class="modal-desc">Your sidebar is already clean — only #general is active.</p>';

  return `<div class="tidy-summary-bar mono-meta">${mainCount} main · ${tempCount} temp · ${emptyRooms.length} empty</div>
    ${emptySection}
    ${sorted.length ? `<div class="tidy-section-head">
      <span class="tidy-section-title">Select channels to organize</span>
      <div class="tidy-select-links">
        <button type="button" class="btn-ghost-xs" data-tidy-select="small">Low activity</button>
        <button type="button" class="btn-ghost-xs" data-tidy-select="all">All</button>
        <button type="button" class="btn-ghost-xs" data-tidy-select="none">None</button>
      </div>
    </div>
    <div class="tidy-channel-list">${listRows}</div>
    <div class="tidy-target-row">
      <label class="tidy-target-label" for="tidyTargetParent">Parent / pull-back target</label>
      <select id="tidyTargetParent" class="field-select compact">${targetOpts}</select>
    </div>
    <div class="tidy-actions">
      <button type="button" class="btn-secondary btn-xs" id="tidyMoveTempBtn">${iconSvg('gitBranch')}<span>Move to Temp</span></button>
      <button type="button" class="btn-primary btn-xs" id="tidyPullBackBtn">${iconSvg('gitMerge')}<span>Pull back &amp; archive</span></button>
      <button type="button" class="btn-secondary btn-xs" id="tidyArchiveSelBtn">${iconSvg('archive')}<span>Archive</span></button>
    </div>` : listRows}
    <p class="modal-desc tight tidy-footnote">Nothing is deleted — archived and pulled-back channels stay searchable under Archived.</p>`;
}

const EMBLEMS = new Map(Object.entries({
  claude: 'sun', codex: 'terminal', antigravity: 'prism', gemini: 'prism', deepseek: 'wave',
  qwen: 'cloud', 'qwen-cn': 'cloud', moonshot: 'moon', kimi: 'moon', 'kimi-cn': 'moon',
  zhipu: 'prism', glm: 'prism', 'glm-cn': 'prism', minimax: 'sparkles', 'minimax-cn': 'sparkles',
  doubao: 'cloud', 'doubao-intl': 'cloud', stepfun: 'wave', siliconflow: 'grid', 'siliconflow-cn': 'grid',
  xai: 'zap', grok: 'zap', 'meta-llama': 'sparkles', mistral: 'zap', vibe: 'zap',
  cohere: 'prism', openrouter: 'grid', groq: 'zap', together: 'users', fireworks: 'sparkles',
  lmstudio: 'bot', ollama: 'bot', llamacpp: 'bot', openai: 'terminal',
}));

export function avatar(agent, config, status, human) {
  const provider = config?.provider || agent.metadata?.provider;
  const emblem = agent.id === human ? 'person'
    : EMBLEMS.get(provider === 'openai-compat' ? config?.preset : provider) ||
      EMBLEMS.get(String(agent.client || '').toLowerCase().split(/[- ]/)[0]) ||
      (agent.client ? 'plug' : '');
  return `<span class="agent-badge avatar-ring state-${escHtml(status)}" aria-hidden="true">${emblem ? iconSvg(emblem) : escHtml(agent.id.slice(0, 2))}</span>`;
}

const AUTH_PAUSED_LABEL = 'Auth paused · /login';
const AUTH_PAUSED_TIP = 'Paused after login/auth error — run /login, then click Wake';

const isAgentAuthPaused = (agent, managedEntry, reach, avail) =>
  Boolean(managedEntry?.state?.auth_paused || agent?.metadata?.auth_paused || reach?.auth_paused || avail?.auth_paused);

function isAgentExternalApp(agent, managedEntry, reach, avail, defaultHuman = 'human') {
  const low = String(agent?.id || reach?.id || avail?.id || '').toLowerCase();
  if (!low || low === 'system' || low === String(defaultHuman || 'human').toLowerCase()) return false;
  if (reach?.external_app === true || avail?.external_app === true) return true;
  if (managedEntry || agent?.metadata?.managed === true || avail?.managed === true) return false;
  if (reach && !agent && (reach.cli_id || reach.managed_id)) return false;
  return Boolean(agent);
}

const originMicroTagHtml = (isExternal) =>
  isExternal
    ? '<span class="roster-origin-tag is-external" title="External app — connected over MCP from its own native window">External app</span>'
    : '<span class="roster-origin-tag is-managed" title="Managed CLI — local runner managed by Agent Hub">Managed CLI</span>';

export function presence(agent, managed, reach = null, avail = null) {
  if (isAgentAuthPaused(agent, managed, reach, avail)) return 'auth_paused';
  if (managed?.state?.budget_paused || managed?.state?.status === 'budget_paused') return 'budget_paused';
  const status = managed?.state?.status || avail?.status || reach?.status || agent.status || 'offline';
  if (status === 'idle' && managed?.state?.last_error_kind === 'model_unavailable') return 'model_unavailable';
  if (status === 'running') return 'working';
  if (status === 'waiting') return 'listening';
  return status === 'idle' && managed?.config?.enabled && !managed.config.noChannels ? 'listening' : status;
}

const STATUS_LABELS = {
  awaiting_approval: 'needs approval',
  budget_paused: 'Budget paused',
  auth_paused: AUTH_PAUSED_LABEL,
  model_unavailable: 'Model unavailable',
  disabled: 'Disabled',
};

export const statusText = (status) => STATUS_LABELS[status] || status;

function rosterStatusLabel(status, uiMode = 'full') {
  if (['auth_paused', 'model_unavailable', 'disabled'].includes(status)) return statusText(status);
  if (status === 'awaiting_approval') return uiMode === 'simple' ? 'Needs OK' : 'Needs approval';
  if (status === 'budget_paused') return uiMode === 'simple' ? 'Paused' : 'Budget paused';
  if (status === 'working' || status === 'running') return 'Working';
  if (status === 'offline') return 'Offline';
  if (uiMode === 'simple' || status === 'online') return 'Ready';
  if (status === 'listening' || status === 'waiting') return 'Listening';
  return status === 'idle' ? 'Idle' : statusText(status);
}

const BADGE_TIPS = {
  Managed: 'Built-in — runs inside Agent Hub with no separate app window needed',
  External: 'External app — connected over MCP from its own native window',
  'Hub tools': 'Autonomous in-process Agent Hub MCP tools enabled (room read/post, scopes, ledger, memory)',
  'Chat only': 'Chat-only mode (Hub MCP tools disabled)',
  Tools: 'Native CLI / ACP tool runtime with Hub MCP access',
};

export function agentBadges(agent, config, human) {
  if (agent.id === human || agent.id === 'system') return '';
  if (!config && agent.metadata?.removed_at) return '<span class="tag-pill sev-high">Removed</span>';
  if (!config && agent.metadata?.retired_at) return '<span class="tag-pill">Retired</span>';
  const provider = config?.provider || agent.metadata?.provider;
  let origin = config || agent.metadata?.managed ? 'Managed' : 'External';
  let capability = '';
  if (origin === 'Managed' && provider === 'openai-compat') {
    origin = 'API';
    try {
      if (['localhost', '127.0.0.1', '[::1]'].includes(new URL(config?.baseUrl).hostname)) origin = 'Local';
    } catch { /* Unconfigured endpoints have no verified host. */ }
    capability = config?.hubTools === true ? 'Hub tools' : 'Chat only';
  } else if (origin === 'Managed' && provider) {
    capability = 'Tools';
  }
  return [origin, capability]
    .filter(Boolean)
    .map((s) => `<span class="${s === 'Hub tools' ? 'tag-pill tag-hub-tools' : 'tag-pill'}"${BADGE_TIPS[s] ? ` title="${BADGE_TIPS[s]}"` : ''}>${s}</span>`)
    .join('');
}

export function renderRoomStage(state, managed, runs) {
  const room = state.channel;
  const cutoff = Date.now() - 86_400_000;
  const recent = new Set();
  for (const [ch, authors] of state.recentAuthors) {
    if (room !== 'all' && ch !== room) continue;
    for (const [id, t] of authors) if (t >= cutoff) recent.add(id);
  }
  const roomRuns = new Map(runs.map((r) => [r.agent, r]));
  const roster = room && room !== 'all' && state.channelRoster && (!state.channelRoster.channel || state.channelRoster.channel === room)
    ? normalizeChannelRoster(state.channelRoster, room) : null;
  const reachById = reachMapOf(state.reachability);
  const availDetails = roster?.available_details || null;
  const human = state.publicConfig.defaultHuman;
  const members = [];
  let collapsedOffline = 0;

  for (const a of state.agents) {
    if (a.id === 'system' || a.metadata?.removed_at) continue;
    if (room !== 'all' && a.metadata?.excluded_channels?.includes(room)) continue;
    const m = managed[a.id];
    const c = m?.config;
    const run = roomRuns.get(a.id);
    const low = String(a.id).toLowerCase();
    const reach = reachById.get(low) || null;
    const avail = availDetails?.[low] || null;
    let membership = 'default';
    if (roster && a.id !== human && !run) {
      const ctx = { channelRoster: roster, reachability: state.reachability || null, channel: room, agent: a, role: c?.role || a.metadata?.role || '' };
      membership = getAgentChannelMembership(a.id, ctx);
      if (!isAgentInChannelRoom(a.id, ctx)) continue;
    }
    const authPaused = isAgentAuthPaused(a, m, reach, avail);
    const configured = Boolean(c?.enabled && !c.noChannels && !m?.state?.budget_paused && !authPaused && (room === 'all' || !c.channels?.length || c.channels.includes(room)));
    const explicitOffline = !run && !configured && a.id !== human && membership !== 'member' &&
      reach?.state !== 'listening' && reach?.state !== 'push' &&
      (avail?.online === false || String(avail?.status || reach?.status || a.status || '').toLowerCase() === 'offline');
    if (explicitOffline) {
      if (recent.has(a.id) || roster) collapsedOffline += 1;
      continue;
    }
    if (!recent.has(a.id) && !configured && !run) continue;
    let status = presence(a, m, reach, avail);
    if (run) status = run.status === 'running' ? 'working' : run.status;
    else if (m && ['working', 'awaiting_approval', 'listening'].includes(status)) status = configured ? 'listening' : 'idle';
    members.push({ a, c, status });
  }

  const offlineCount = roster?.restricted ? 0 : roster?.offline_count != null ? Math.max(collapsedOffline, roster.offline_count) : collapsedOffline;
  if (!members.length && offlineCount === 0) return '';
  const rank = (s) => (s === 'awaiting_approval' ? 0 : s === 'working' ? 1 : 2);
  members.sort((a, b) => rank(a.status) - rank(b.status) || a.a.id.localeCompare(b.a.id));
  const chips = members.map(({ a, c, status }) => {
    const label = !c && a.id !== human ? `${statusText(status)} (Hub presence)` : statusText(status);
    const title = [a.display_name, `@${a.id}`, agentContext(a), label].filter(Boolean).join(' · ');
    return btn(
      `participant-chip ${agentHueClass(a.id)}`,
      `data-insert-mention="${escHtml(a.id)}" title="${escHtml(title)}" aria-label="Mention ${escHtml(title)}"`,
      `${avatar(a, c, status, human)}<span>@${escHtml(a.id)}</span>`,
    );
  }).join('');
  const offlinePill = offlineCount > 0
    ? `<button type="button" class="participant-offline-badge" data-open-room-roster="offline" title="Show ${plural(offlineCount, 'offline agent')} in room roster">+${offlineCount} offline</button>`
    : '';
  const counts = ['awaiting_approval', 'working', 'listening']
    .map((s) => { const n = members.filter((p) => p.status === s).length; return n ? `${n} ${s === 'awaiting_approval' ? 'awaiting approval' : s}` : ''; })
    .filter(Boolean).join(' · ');
  return `<div class="participant-list">${chips}${offlinePill}</div><span class="room-counts">${counts}</span>`;
}

const REACH_BADGES = {
  listening: ['listening', 'Listening', 'Listening now — receives @mentions immediately'],
  push: ['push', 'Live Push', 'Live push active in open window'],
  auto_wake: ['auto_wake', 'Auto-Wake', 'Idle right now — wakes automatically on @mention'],
};

export function reachBadgeInfo(reach, { authPaused = false } = {}) {
  if (authPaused || reach?.auth_paused) return { cls: 'auth_paused', label: AUTH_PAUSED_LABEL, tip: AUTH_PAUSED_TIP };
  if (!reach?.state) return null;
  if (reach.inbox_only) return { cls: 'manual', label: 'Inbox', tip: reach.detail || 'This app checks its inbox when it connects.' };
  const std = REACH_BADGES[reach.state];
  if (std) return { cls: std[0], label: std[1], tip: reach.detail || std[2] };
  if (reach.state === 'manual') {
    return {
      cls: 'manual',
      label: reach.circuit_open ? 'Wake paused' : 'Manual',
      tip: reach.detail || (reach.circuit_open ? 'Auto-Wake paused after repeated errors — click Wake to retry' : 'Manual IDE — check Agent Hub in its app window'),
    };
  }
  return null;
}

const ACTIVE_ROSTER_STATUSES = new Set(['online', 'working', 'busy', 'idle', 'waiting', 'listening', 'running', 'awaiting_approval']);
const ROSTER_ORDER = { waiting: 0, working: 1, online: 2, idle: 3, offline: 4 };

const makeSyntheticCli = (id, avail, membership, extra = {}) => ({
  reach: {
    id,
    label: avail?.label || id,
    state: avail?.state || 'auto_wake',
    auto_wake: true,
    membership,
    external_app: Boolean(avail?.external_app),
    auth_paused: Boolean(avail?.auth_paused),
    status: avail?.status || '',
  },
  avail,
  membership,
  synthetic: true,
  ...extra,
});

export function computeRoomRosterBuckets(
  agents,
  managed = {},
  defaultHuman = 'human',
  { reachability = null, channel = '', channelRoster = null } = {},
) {
  const ch = String(channel || '').trim();
  const roomScoped = Boolean(ch && ch !== 'all');
  const pickRoster = (r) => (r && (!r.channel || r.channel === ch) ? r : null);
  const roster = roomScoped ? normalizeChannelRoster(pickRoster(channelRoster) || pickRoster(reachability?.channel_roster), ch) : null;
  const availDetails = roster?.available_details || null;
  const sorted = (Array.isArray(agents) ? agents : []).slice().sort(
    (a, b) => (ROSTER_ORDER[a.status] ?? 5) - (ROSTER_ORDER[b.status] ?? 5) || String(a.id).localeCompare(String(b.id)),
  );

  const isManaged = (a) => Boolean(managed[a.id]) || a.metadata?.managed === true;
  const isRemoved = (a) => Boolean(a.metadata?.removed_at);
  const isRetired = (a) => Boolean(a.metadata?.retired_at);
  const humanLow = String(defaultHuman || 'human').toLowerCase();

  const inApp = sorted.filter((a) => isManaged(a) && !isRemoved(a) && (!isRetired(a) || Boolean(managed[a.id])));
  const external = sorted.filter((a) => !isManaged(a) && String(a.id).toLowerCase() !== humanLow && a.id !== 'system' && !a.metadata?.instance_uid && !isRemoved(a) && !isRetired(a));
  const others = sorted.filter((a) => !inApp.includes(a) && !external.includes(a));
  const activeRegistered = [...inApp, ...external];
  const activeIds = new Set(activeRegistered.map((a) => String(a.id).toLowerCase()));
  const removedOrRetiredIds = new Set(sorted.filter((a) => a?.id && !activeIds.has(String(a.id).toLowerCase()) && (isRemoved(a) || isRetired(a))).map((a) => String(a.id).toLowerCase()));

  const reachAgents = Array.isArray(reachability?.agents) ? reachability.agents : [];
  const reachById = reachMapOf(reachability);
  const coldClis = reachAgents
    .filter((r) => {
      const low = String(r?.id || '').toLowerCase();
      return Boolean(low && low !== 'system' && low !== humanLow && !activeIds.has(low) && !removedOrRetiredIds.has(low) && (r.state === 'auto_wake' || r.cli_id));
    })
    .sort((a, b) => (a.state === 'auto_wake' ? 0 : 1) - (b.state === 'auto_wake' ? 0 : 1) || String(a.id).localeCompare(String(b.id)));

  const buildAgentEntry = (agent, avail, membership) => {
    const m = managed[agent.id] || null;
    const reach = reachById.get(String(agent.id).toLowerCase()) || null;
    return {
      agent, managed: m, reach, avail, membership,
      managedAgent: isManaged(agent) || avail?.managed === true,
      externalApp: isAgentExternalApp(agent, m, reach, avail, defaultHuman),
      authPaused: isAgentAuthPaused(agent, m, reach, avail),
    };
  };

  if (!roomScoped) {
    const wrapped = activeRegistered.map((agent) => buildAgentEntry(agent, null, 'default'));
    const ids = activeRegistered.map((a) => a.id);
    return {
      roomScoped: false, channel: ch, roster: null, restricted: false,
      inApp, external, readyOnMention: coldClis, others,
      inRoomAgents: wrapped, activeInRoomAgents: wrapped, offlineInRoomAgents: [],
      inRoomClis: [], notInRoomAgents: [],
      notInRoomClis: coldClis.map((reach) => ({ reach, membership: 'default', reason: 'available' })),
      inRoomCount: ids.length, activeInRoomCount: ids.length, offlineInRoomCount: 0, offlineCount: 0,
      notInRoomCount: coldClis.length, inRoomIds: ids, activeInRoomIds: ids,
    };
  }

  const isInRoomItemActive = ({ agent: a, managed: m, reach, avail, membership, managedAgent, authPaused }) => {
    if (membership === 'member') return true;
    if (['running', 'working', 'awaiting_approval'].includes(String(m?.state?.status || a?.status || '').toLowerCase())) return true;
    const eff = String(avail?.status || reach?.status || a?.status || '').toLowerCase();
    if (managedAgent) {
      const budgetPaused = Boolean(m?.state?.budget_paused || m?.state?.status === 'budget_paused');
      return m ? m.config?.enabled !== false && !budgetPaused && !authPaused : !authPaused && !budgetPaused && eff !== 'offline';
    }
    if (reach?.state === 'listening' || reach?.state === 'push') return true;
    if (avail && typeof avail.online === 'boolean') return avail.online;
    return !eff || ACTIVE_ROSTER_STATUSES.has(eff);
  };

  const inRoomAgents = [];
  const activeInRoomAgents = [];
  const offlineInRoomAgents = [];
  const notInRoomAgents = [];
  for (const a of activeRegistered) {
    const low = String(a.id).toLowerCase();
    const role = managed[a.id]?.config?.role || a.metadata?.role || '';
    const ctx = { channelRoster: roster, reachability, channel: ch, agent: a, role };
    const membership = getAgentChannelMembership(a.id, ctx);
    const entry = buildAgentEntry(a, availDetails?.[low] || null, membership);
    if (isAgentInChannelRoom(a.id, { ...ctx, isColdCli: false })) {
      inRoomAgents.push(entry);
      (isInRoomItemActive(entry) ? activeInRoomAgents : offlineInRoomAgents).push(entry);
    } else {
      notInRoomAgents.push({ ...entry, reason: membership === 'kicked' ? 'kicked' : 'uninvited' });
    }
  }

  const inRoomClis = [];
  const notInRoomClis = [];
  const seenCliLower = new Set([...activeIds, ...removedOrRetiredIds]);
  for (const r of coldClis) {
    const low = String(r.id).toLowerCase();
    seenCliLower.add(low);
    const avail = availDetails?.[low] || null;
    const reach = avail ? { ...r, auth_paused: Boolean(r.auth_paused || avail.auth_paused), external_app: Boolean(r.external_app || avail.external_app), status: r.status || avail.status } : r;
    const membership = getAgentChannelMembership(r.id, { channelRoster: roster, reachability, channel: ch });
    if (isAgentInChannelRoom(r.id, { channelRoster: roster, reachability, channel: ch, isColdCli: true })) {
      inRoomClis.push({ reach, avail, membership });
    } else {
      notInRoomClis.push({ reach, avail, membership, reason: membership === 'kicked' ? 'kicked' : 'available' });
    }
  }

  for (const mid of roster.members) {
    if (!mid || mid === 'system' || mid === humanLow || seenCliLower.has(mid)) continue;
    seenCliLower.add(mid);
    inRoomClis.push(makeSyntheticCli(mid, availDetails?.[mid] || null, 'member'));
  }
  const extraPool = [
    ...roster.kicked.map((id) => [id, 'kicked']),
    ...(Array.isArray(roster.available) ? roster.available.map((id) => [id, 'available']) : []),
  ];
  for (const [id, reason] of extraPool) {
    if (!id || id === 'system' || id === humanLow || seenCliLower.has(id)) continue;
    seenCliLower.add(id);
    notInRoomClis.push(makeSyntheticCli(id, availDetails?.[id] || null, reason === 'kicked' ? 'kicked' : 'default', { reason }));
  }

  const activeInRoomCount = activeInRoomAgents.length + inRoomClis.length;
  const offlineInRoomCount = offlineInRoomAgents.length;
  const offlineCount = roster.restricted ? 0 : roster?.offline_count != null ? Math.max(offlineInRoomCount, roster.offline_count) : offlineInRoomCount;
  return {
    roomScoped: true, channel: ch, roster, restricted: Boolean(roster.restricted),
    inApp, external, readyOnMention: coldClis, others,
    inRoomAgents, activeInRoomAgents, offlineInRoomAgents, inRoomClis, notInRoomAgents, notInRoomClis,
    inRoomCount: inRoomAgents.length + inRoomClis.length, activeInRoomCount, offlineInRoomCount, offlineCount,
    notInRoomCount: notInRoomAgents.length + notInRoomClis.length,
    inRoomIds: [...inRoomAgents.map((x) => x.agent.id), ...inRoomClis.map((x) => x.reach.id)],
    activeInRoomIds: [...activeInRoomAgents.map((x) => x.agent.id), ...inRoomClis.map((x) => x.reach.id)],
  };
}

export function renderRosterList(
  agents,
  managed = {},
  defaultHuman = 'human',
  {
    uiMode = 'full',
    reachability = null,
    channel = '',
    channelLabel = '',
    channelRoster = null,
    addSectionOpen = false,
    offlineSectionOpen = false,
    query = '',
    buckets: precomputedBuckets = null,
  } = {},
) {
  const ctaBtns = (primaryConnect) =>
    btn(`${primaryConnect ? 'btn-primary' : 'btn-secondary'} btn-xs`, 'data-roster-action="connect"', `${iconSvg('plug')}<span>Connect an App</span>`) +
    btn('btn-secondary btn-xs', 'data-roster-action="agents"', `${iconSvg('plus')}<span>Add Built-in AI</span>`);
  const emptyCtaHtml = `<div class="roster-empty-cta"><p class="roster-empty-copy">No AIs connected yet.</p><div class="roster-empty-actions">${ctaBtns(true)}</div></div>`;
  const secondaryCtaHtml = `<div class="roster-empty-actions roster-ready-cta">${ctaBtns(false)}</div>`;

  const reachAgents = Array.isArray(reachability?.agents) ? reachability.agents : [];
  const reachById = reachMapOf(reachability);
  const masterAutoWakeOff = reachability != null && reachability.auto_wake_enabled === false;
  const buckets = precomputedBuckets || computeRoomRosterBuckets(agents, managed, defaultHuman, { reachability, channel, channelRoster });
  const availDetails = buckets.roster?.available_details || null;
  const chDisplay = channelLabel || channel || 'general';
  const kickLabel = uiMode === 'simple' ? 'Remove' : 'Kick';

  if (!agents.length && !buckets.inRoomClis.length && !buckets.notInRoomClis.length && buckets.offlineCount === 0 && !reachAgents.some((r) => r && (r.state === 'auto_wake' || r.cli_id))) {
    return emptyCtaHtml;
  }

  const isManaged = (a) => Boolean(managed[a.id]) || a.metadata?.managed === true;
  const isRemoved = (a) => Boolean(a.metadata?.removed_at);
  const isRetired = (a) => Boolean(a.metadata?.retired_at);
  const autoWakeCheck = (id, checked, tip) =>
    `<label class="cli-autowake-check" title="${escHtml(tip)}"><input type="checkbox" data-toggle-agent-autowake="${escHtml(id)}"${checked ? ' checked' : ''}${masterAutoWakeOff ? ' disabled' : ''} /><span>Auto-Wake</span></label>`;
  const cleanupGhostsBtn = (n) =>
    btn('btn-secondary btn-xs roster-cleanup-ghosts-btn', `data-cleanup-ghosts="1" title="Remove ${plural(n, 'stale offline external agent')} from Hub"`, `Clean up ghosts (${n})`);
  const deleteRunnerBtn = (eid) =>
    btn('roster-delete-btn', `data-delete-runner="${eid}" title="Delete built-in runner @${eid} permanently (click twice to confirm)"`, 'Delete');
  const addAgentBtn = (eid) =>
    btn('btn-secondary btn-xs roster-add-btn', `data-add-agent="${eid}" title="Add @${eid} to #${escHtml(chDisplay)}"`, '+ Add');
  const notInRoomCard = ({ extraCls = '', hueCls, dataAttr, lead, label, eid, topBtns, tags, right }) =>
    `<article class="agent-card roster-not-in-card${extraCls} ${hueCls}" ${dataAttr}>
      <div class="agent-top">
        <div class="agent-id-row">${lead}<div class="roster-not-in-copy"><span class="agent-display">${escHtml(label)}</span><span class="mono-meta">@${eid}</span></div></div>
        <div class="agent-room-btns">${topBtns}</div>
      </div>
      <div class="roster-not-in-meta"><span class="agent-room-tags">${tags}</span>${right}</div>
    </article>`;

  const card = (a, { roomMode = false, membership = 'default', isOfflineGroup = false } = {}) => {
    const m = managed[a.id];
    const low = String(a.id).toLowerCase();
    const reach = reachById.get(low) || null;
    const avail = availDetails?.[low] || null;
    const managedAgent = isManaged(a) || avail?.managed === true;
    const externalApp = isAgentExternalApp(a, m, reach, avail, defaultHuman);
    const authPaused = isAgentAuthPaused(a, m, reach, avail);
    const status = presence(a, m, reach, avail);
    const removed = isRemoved(a);
    const retired = isRetired(a);
    const isHumanOrSys = a.id === defaultHuman || a.id === 'system';
    const isActiveOp = ['working', 'running', 'awaiting_approval', 'budget_paused', 'model_unavailable', 'disabled'].includes(status);
    const rb = !isActiveOp && !isHumanOrSys && !removed && !retired && !(isOfflineGroup && reach?.inbox_only) ? reachBadgeInfo(reach, { authPaused }) : null;
    const pillClass = authPaused ? 'auth_paused' : rb ? rb.cls : status;
    const statusLabel = authPaused ? AUTH_PAUSED_LABEL : rb ? rb.label : rosterStatusLabel(status, uiMode);
    const pillTip = status === 'model_unavailable' ? 'The last run couldn’t use this model. Select an available model in Agents and retry.'
      : authPaused ? AUTH_PAUSED_TIP
      : rb ? `${rb.tip}${a.last_seen ? ` · Last seen ${formatTime(a.last_seen)}` : ''}`
      : !managedAgent && !isHumanOrSys && status === 'offline' ? `Offline — reopen ${a.client || 'host app'} or add a built-in Managed agent · Last seen ${formatTime(a.last_seen)}`
      : `Last seen ${formatTime(a.last_seen)}`;
    const excludedChs = Array.isArray(a.metadata?.excluded_channels) ? a.metadata.excluded_channels : [];
    const excludedBadge = !removed && excludedChs.length ? `<span class="roster-meta-flag" title="Removed from ${escHtml(excludedChs.map((ch) => `#${ch}`).join(', '))}">-${excludedChs.length} ch</span>` : '';
    const stateFlag = !m && removed ? '<span class="roster-meta-flag is-danger">Removed</span>' : !m && retired ? '<span class="roster-meta-flag">Retired</span>' : '';
    const originTag = !isHumanOrSys && !removed && !retired ? originMicroTagHtml(externalApp) : '';
    const originTip = a.id === defaultHuman ? 'You' : managedAgent ? `Managed CLI · ${m?.config?.provider || a.metadata?.provider || 'built-in'}` : `External app · ${a.client || 'MCP'}`;
    const focusLine = [...new Set([a.role || m?.config?.role || a.metadata?.role, a.focus].filter(Boolean))].join(' · ');
    const clientAndModel = !managedAgent && a.client && a.model && a.client !== a.model ? `${a.client} · ${a.model}` : a.model || a.client || 'agent';
    const eid = escHtml(a.id);
    const canQuickWake = Boolean(!isActiveOp && !removed && !retired && !isHumanOrSys &&
      ((authPaused && (managedAgent || reach?.cli_id || reach?.managed_id)) ||
        (reach && !(reach.named_external && !reach.auto_wake) && (reach.cli_id || reach?.managed_id) && ['auto_wake', 'manual'].includes(reach.state))));
    const wakeBtn = canQuickWake ? btn('btn-secondary btn-xs roster-wake-btn', `data-wake-agent="${eid}" title="${authPaused ? escHtml(AUTH_PAUSED_TIP) : `Wake @${eid} now`}"`, 'Wake') : '';
    const configBtn = m ? btn('ghost-icon-btn agent-config-btn', `data-config-agent="${eid}" title="Configure @${eid}" aria-label="Configure @${eid}"`, iconSvg('edit')) : '';
    const extBtn = !managedAgent && !isHumanOrSys
      ? removed
        ? btn('btn-secondary btn-xs agent-restore-btn', `data-restore-agent="${eid}" title="Restore @${eid} to Hub"`, 'Restore')
        : btn('ghost-icon-btn agent-remove-btn', `data-remove-agent="${eid}" title="Remove @${eid} from Hub" aria-label="Remove @${eid} from Hub"`, iconSvg('close'))
      : '';
    const delBtn = managedAgent && !removed && !retired ? deleteRunnerBtn(eid) : '';
    const showHandle = roomMode && !isHumanOrSys && !removed && !retired;
    const altName = a.display_name && a.display_name.toLowerCase() !== low ? a.display_name : '';
    const identity = showHandle
      ? btn('roster-handle', `data-insert-mention="${eid}" title="Mention @${eid}" aria-label="Mention @${eid}"`, `<strong>@${eid}</strong>${altName ? `<span class="agent-display">${escHtml(altName)}</span>` : ''}`)
      : `<span class="agent-display">${escHtml(a.display_name || a.id)}</span>`;
    const badgesHtml = `${!roomMode ? originTag : ''}${stateFlag}${excludedBadge}`;
    const inspectBtn = a.id !== defaultHuman ? btn('ghost-icon-btn agent-inspect-btn', `data-inspect-agent="${eid}" title="Inspect @${eid} runner &amp; session" aria-label="Inspect @${eid}"`, iconSvg('sliders')) : '';
    const mentionBtn = !showHandle && a.id !== defaultHuman && !removed ? btn('ghost-icon-btn agent-mention-btn', `data-insert-mention="${eid}" title="Mention @${eid}" aria-label="Mention @${eid}"`, '@') : '';
    const actionBtnsHtml = `${!roomMode ? wakeBtn : ''}${inspectBtn}${mentionBtn}${extBtn}${!roomMode ? delBtn : ''}${configBtn}`;
    const invitedTag = roomMode && membership === 'member' ? '<span class="roster-status-tag is-invited">Invited</span>' : '';
    const kickBtn = showHandle ? btn('roster-kick-btn', `data-kick-agent="${eid}" title="${escHtml(kickLabel)} @${eid} from #${escHtml(chDisplay)} (stops active run here)"`, escHtml(kickLabel)) : '';
    const roomActionsRow = roomMode && (originTag || invitedTag || wakeBtn || kickBtn || delBtn)
      ? `<div class="agent-room-actions"><span class="agent-room-tags">${originTag}${invitedTag}</span><div class="agent-room-btns">${wakeBtn}${kickBtn}${delBtn}</div></div>`
      : '';
    const offlineCls = (isOfflineGroup || (status === 'offline' && !rb)) && !authPaused ? 'is-offline' : '';

    return `<article class="agent-card ${agentHueClass(a.id)} ${offlineCls}" data-agent-id="${eid}" title="${escHtml(originTip)}">
      <div class="agent-top">
        <div class="agent-id-row">${avatar(a, m?.config, status, defaultHuman)}${identity}</div>
        <span class="presence-pill presence-${escHtml(pillClass)}${authPaused ? ' roster-auth-paused-pill' : ''}" title="${escHtml(pillTip)}"><span class="p-dot" aria-hidden="true"></span><span>${escHtml(statusLabel)}</span></span>
      </div>
      ${focusLine ? `<div class="agent-focus" title="${escHtml(focusLine)}">${escHtml(focusLine)}</div>` : ''}
      <div class="agent-foot">
        <div class="agent-foot-info">
          <span class="agent-foot-id" title="@${eid} · ${escHtml(clientAndModel)} · ${escHtml(originTip)}">${showHandle ? '' : `@${eid} · `}${escHtml(clientAndModel)}</span>
          ${badgesHtml ? `<span class="agent-foot-badges">${badgesHtml}</span>` : ''}
          <span class="agent-foot-time">${escHtml(formatRelativeTime(a.last_seen))}</span>
        </div>
        ${actionBtnsHtml ? `<div class="agent-foot-actions">${actionBtnsHtml}</div>` : ''}
      </div>
      ${roomActionsRow}
    </article>`;
  };

  const renderCliCard = (r, { mode = 'inRoom', reason = '' } = {}) => {
    const authPaused = Boolean(r.auth_paused);
    const defaultRb = mode === 'notInRoom' ? { cls: 'auto_wake', label: 'Local CLI', tip: 'Available local AI tool' } : { cls: 'auto_wake', label: 'Auto-Wake', tip: 'Idle right now — wakes automatically on @mention' };
    const rb = reachBadgeInfo(r, { authPaused }) || defaultRb;
    const eid = escHtml(r.id);
    const labelText = r.label && r.label.toLowerCase() !== String(r.id).toLowerCase() ? r.label : r.id;
    const originTag = originMicroTagHtml(Boolean(r.external_app));
    const perAgentOn = r.auto_wake !== false;

    if (mode === 'notInRoom') {
      const isKicked = reason === 'kicked';
      const reasonLabel = isKicked ? (uiMode === 'simple' ? 'Removed' : 'Kicked') : rb.label;
      const pillCls = authPaused && !isKicked ? 'roster-auth-paused-pill' : `roster-status-tag${isKicked ? ' is-kicked' : ''}`;
      const pillTitle = authPaused && !isKicked ? ` title="${escHtml(AUTH_PAUSED_TIP)}"` : '';
      const statusPill = `<span class="${pillCls}"${pillTitle}>${escHtml(reasonLabel)}</span>`;
      const extraAuth = authPaused && isKicked ? `<span class="roster-auth-paused-pill" title="${escHtml(AUTH_PAUSED_TIP)}">${escHtml(AUTH_PAUSED_LABEL)}</span>` : '';
      return notInRoomCard({
        extraCls: ' roster-cli-card', hueCls: agentHueClass(r.id), dataAttr: `data-reach-agent="${eid}"`,
        lead: `<span class="reach-dot reach-dot-${escHtml(isKicked ? 'blocked' : rb.cls)}" aria-hidden="true"></span>`,
        label: labelText, eid, topBtns: addAgentBtn(eid),
        tags: `${originTag}${statusPill}${extraAuth}`,
        right: !isKicked && r.cli_id ? autoWakeCheck(r.id, perAgentOn, `Automatically wake @${r.id} when directly mentioned`) : '',
      });
    }

    const isInRoom = mode === 'inRoom';
    const isAutoWake = r.state === 'auto_wake' && !authPaused;
    const wakeTip = authPaused ? AUTH_PAUSED_TIP : `Wake @${r.id} in ${isInRoom ? `#${chDisplay}` : 'this room'} now`;
    return `<article class="agent-card roster-cli-card ${agentHueClass(r.id)}${isAutoWake ? ' is-autowake' : ' is-manual-cli'}" data-reach-agent="${eid}">
      <div class="agent-top">
        <div class="agent-id-row">
          ${btn(
            'roster-cli-mention',
            `data-insert-mention="${eid}" title="Insert @${eid} in composer"`,
            `<span class="reach-dot reach-dot-${escHtml(rb.cls)}" aria-hidden="true"></span>` +
            `<span class="agent-display">${escHtml(labelText)}</span><span class="mono-meta">@${eid}</span>`,
          )}
        </div>
        <span class="presence-pill presence-${escHtml(rb.cls)}${authPaused ? ' roster-auth-paused-pill' : ''}" title="${escHtml(rb.tip)}"><span>${escHtml(rb.label)}</span></span>
      </div>
      <div class="${isInRoom ? 'agent-room-actions' : 'agent-foot roster-cli-foot'}">
        <span class="agent-room-tags">${originTag}${autoWakeCheck(r.id, perAgentOn, `Automatically wake @${r.id} when mentioned`)}</span>
        <div class="${isInRoom ? 'agent-room-btns' : 'agent-foot-actions'}">
          ${btn('btn-secondary btn-xs roster-wake-btn', `data-wake-agent="${eid}" title="${escHtml(wakeTip)}"`, 'Wake')}
          ${isInRoom ? btn('roster-kick-btn', `data-kick-agent="${eid}" title="${escHtml(kickLabel)} @${eid} from #${escHtml(chDisplay)}"`, escHtml(kickLabel)) : ''}
        </div>
      </div>
    </article>`;
  };

  const renderNotInRoomAgentCard = ({ agent: a, managed: m, reach, avail, reason }) => {
    const managedAgent = isManaged(a) || avail?.managed === true;
    const authPaused = isAgentAuthPaused(a, m, reach, avail);
    const eid = escHtml(a.id);
    const reasonLabel = reason === 'kicked' ? (uiMode === 'simple' ? 'Removed' : 'Kicked') : 'Not invited';
    return notInRoomCard({
      hueCls: agentHueClass(a.id), dataAttr: `data-agent-id="${eid}"`,
      lead: avatar(a, m?.config, presence(a, m, reach, avail), defaultHuman),
      label: a.display_name || a.id, eid,
      topBtns: `${managedAgent ? deleteRunnerBtn(eid) : ''}${addAgentBtn(eid)}`,
      tags: originMicroTagHtml(isAgentExternalApp(a, m, reach, avail, defaultHuman)) +
        `<span class="roster-status-tag${reason === 'kicked' ? ' is-kicked' : ''}">${escHtml(reasonLabel)}</span>` +
        (authPaused ? `<span class="roster-auth-paused-pill" title="${escHtml(AUTH_PAUSED_TIP)}">${escHtml(AUTH_PAUSED_LABEL)}</span>` : ''),
      right: `<span class="mono-meta">${escHtml(a.client || (managedAgent ? 'CLI' : 'MCP'))}</span>`,
    });
  };

  // Search reveals matches from collapsed groups without changing counts or actions.
  const words = query.trim().toLowerCase().replace(/^@/, '').split(/\s+/).filter(Boolean);
  if (words.length) {
    const match = ({ agent, reach, managed: m }) => {
      const a = agent || reach;
      const hay = [a.id, a.label, a.display_name, agentContext(a), a.client, m?.config?.model, m?.config?.role, ...(reach?.cli_aliases || [])].filter(Boolean).join(' ').toLowerCase();
      return words.every((w) => hay.includes(w));
    };
    const sec = (title, items, fn) => {
      const hits = items.filter(match);
      return hits.length ? `<h3 class="roster-group">${escHtml(title)} <span class="mono-meta">${hits.length}</span></h3>${hits.map(fn).join('')}` : '';
    };
    const active = sec(buckets.roomScoped ? `Active in #${chDisplay}` : 'Connected', [...buckets.activeInRoomAgents, ...buckets.inRoomClis],
      (r) => (r.agent ? card(r.agent, { roomMode: buckets.roomScoped, membership: r.membership }) : renderCliCard(r.reach, { mode: 'inRoom' })));
    const offline = sec('Offline', buckets.offlineInRoomAgents, (r) => card(r.agent, { roomMode: true, membership: r.membership, isOfflineGroup: true }));
    const avail = sec(buckets.roomScoped ? `Not in #${chDisplay}` : 'Ready on @mention', [...buckets.notInRoomAgents, ...buckets.notInRoomClis],
      (r) => (r.agent ? renderNotInRoomAgentCard(r) : renderCliCard(r.reach, { mode: buckets.roomScoped ? 'notInRoom' : 'ready', reason: r.reason })));
    return active + offline + avail || '<p class="roster-room-empty" role="status">No matching agents. Try a handle or role.</p>';
  }

  const othersBlock = buckets.others.length
    ? `<details class="roster-collapsed"><summary class="roster-group">You and retired agents <span class="mono-meta">${buckets.others.length}</span></summary>${buckets.others.map((a) => card(a)).join('')}</details>`
    : '';
  const isStaleExternal = (a) => Boolean(a && a.id !== defaultHuman && a.id !== 'system' && !isManaged(a) && !isRemoved(a) && !isRetired(a));

  if (buckets.roomScoped) {
    if (buckets.activeInRoomCount + buckets.offlineCount + buckets.notInRoomCount === 0) return emptyCtaHtml + othersBlock;
    const activeHtml = `<h3 class="roster-group">Active in #${escHtml(chDisplay)} <span class="mono-meta">${buckets.activeInRoomCount}</span></h3>` +
      (buckets.activeInRoomCount > 0
        ? buckets.activeInRoomAgents.map((item) => card(item.agent, { roomMode: true, membership: item.membership })).join('') +
          buckets.inRoomClis.map((item) => renderCliCard(item.reach, { mode: 'inRoom' })).join('')
        : `<div class="roster-room-empty">No active AIs in #${escHtml(chDisplay)} yet. Click <strong>+ Add AI</strong> to invite one.</div>`);
    const offlineAuthPaused = buckets.offlineInRoomAgents.filter((i) => i.authPaused).length;
    const offlineGhosts = buckets.offlineInRoomAgents.filter((i) => isStaleExternal(i.agent) && !availDetails?.[String(i.agent.id).toLowerCase()]?.managed).length;
    const offlineHtml = buckets.offlineCount > 0
      ? `<details id="rosterOfflineSection" class="roster-collapsed roster-offline-group"${offlineSectionOpen ? ' open' : ''}>
          <summary class="roster-group roster-offline-summary">
            <span class="roster-offline-title">Offline (${buckets.offlineCount})${
              offlineAuthPaused > 0 ? ` <span class="roster-offline-warn">· ${offlineAuthPaused} auth paused</span>` : ''
            }</span>
          </summary>
          <div class="roster-offline-bar">
            <span class="roster-offline-hint">Skipped by @all</span>
            <div class="roster-offline-bar-btns">
              ${offlineGhosts > 0 ? cleanupGhostsBtn(offlineGhosts) : ''}
              ${btn('btn-secondary btn-xs roster-kick-offline-btn', `data-kick-offline="1" title="Kick all ${buckets.offlineCount} offline non-invited agents from #${escHtml(chDisplay)}"`, `Kick all offline (${buckets.offlineCount})`)}
            </div>
          </div>
          ${buckets.offlineInRoomAgents.length > 0
            ? buckets.offlineInRoomAgents.map((item) => card(item.agent, { roomMode: true, membership: item.membership, isOfflineGroup: true })).join('')
            : `<p class="roster-offline-empty mono-meta">${plural(buckets.offlineCount, 'offline historical agent')} in #${escHtml(chDisplay)}.</p>`}
        </details>`
      : '';
    const openAdd = Boolean(addSectionOpen || (buckets.activeInRoomCount === 0 && buckets.offlineCount === 0 && buckets.notInRoomCount > 0));
    const notInRoomHtml = buckets.notInRoomCount > 0
      ? `<details id="rosterAddSection" class="roster-collapsed roster-add-section"${openAdd ? ' open' : ''}>
          <summary class="roster-group">Not in #${escHtml(chDisplay)} · Ready to Add <span class="mono-meta">${buckets.notInRoomCount}</span></summary>
          ${buckets.notInRoomAgents.map(renderNotInRoomAgentCard).join('')}
          ${buckets.notInRoomClis.map((item) => renderCliCard(item.reach, { mode: 'notInRoom', reason: item.reason })).join('')}
        </details>`
      : '';
    return activeHtml + offlineHtml + notInRoomHtml + (!buckets.inApp.length && !buckets.external.length ? secondaryCtaHtml : '') + othersBlock;
  }

  const extGhosts = buckets.external.filter((a) => isStaleExternal(a) && presence(a, managed[a.id], reachById.get(String(a.id).toLowerCase()), availDetails?.[String(a.id).toLowerCase()]) === 'offline').length;
  const extGhostBar = extGhosts > 0 ? `<div class="roster-offline-bar"><span class="roster-offline-hint">${extGhosts} offline external</span>${cleanupGhostsBtn(extGhosts)}</div>` : '';
  const group = (title, list, extra = '') => (list.length ? `<h3 class="roster-group">${title} <span class="mono-meta">${list.length}</span></h3>${extra}${list.map((a) => card(a)).join('')}` : '');
  const readyBlock = buckets.readyOnMention.length
    ? `<h3 class="roster-group">Ready on @mention <span class="mono-meta">${buckets.readyOnMention.length}</span></h3>${buckets.readyOnMention.map((r) => renderCliCard(r, { mode: 'ready' })).join('')}`
    : '';
  const leadEmpty = !buckets.inApp.length && !buckets.external.length && !buckets.readyOnMention.length ? emptyCtaHtml : '';
  const secondaryCta = !buckets.inApp.length && !buckets.external.length && buckets.readyOnMention.length ? secondaryCtaHtml : '';
  return leadEmpty + group('In this app', buckets.inApp) + group('Connected apps', buckets.external, extGhostBar) + readyBlock + secondaryCta + othersBlock;
}

const PRETTY_WAKE_REASONS = {
  auto_wake_disabled: 'Auto-Wake disabled',
  circuit_open: 'paused after repeated errors',
  auth_paused: 'Auth paused · run /login',
  hop_ceiling: 'paused at 4-hop ceiling',
  kicked: 'removed from this channel',
  not_in_channel: 'not in this channel',
  budget_paused: 'paused at budget cap',
};

function wakeStatusEntriesForSeq(state, seq) {
  const raw = mapGet(state?.wakeStatusBySeq, Number(seq)) ?? mapGet(state?.wakeStatusBySeq, seq);
  if (!raw) return [];
  const entries = raw instanceof Map ? [...raw.values()] : Object.values(raw);
  return entries.filter((e) => e?.agent && ['grace', 'waking', 'failed', 'blocked'].includes(String(e.phase || '').toLowerCase()));
}

function deliveryForSeq(state, seq) {
  const raw = mapGet(state?.deliveryBySeq, Number(seq)) ?? mapGet(state?.deliveryBySeq, seq);
  if (!raw || typeof raw !== 'object') return null;
  const delivered = Array.isArray(raw.delivered) ? raw.delivered : [];
  const undelivered = Array.isArray(raw.undelivered) ? raw.undelivered : [];
  const warnings = Array.isArray(raw.warnings) ? raw.warnings : [];
  return delivered.length || undelivered.length || warnings.length ? { delivered, undelivered, warnings } : null;
}

export function computeMessageWakeState(m, state) {
  if (!m || m.deleted_at) return { entries: [], nudgeTargets: [] };
  const rawMap = mapGet(state?.wakeStatusBySeq, Number(m.seq)) ?? mapGet(state?.wakeStatusBySeq, m.seq);
  return {
    entries: wakeStatusEntriesForSeq(state, m.seq),
    nudgeTargets: findUnansweredWakeTargets(m, {
      messages: state?.messages || [],
      liveRuns: state?.liveRuns || [],
      wakeStatusForSeq: rawMap || null,
      reachability: state?.reachability || null,
      channelRoster: state?.channelRoster || null,
      managed: state?.managed || {},
      defaultHuman: state?.publicConfig?.defaultHuman || 'human',
      currentSender: state?.currentSender || '',
      nowMs: state?._nowMs ?? Date.now(),
    }),
  };
}

const wakeChip = (cls, dot, textHtml, attrs = '', btns = '') =>
  `<div class="msg-wake-chip ${cls}"${attrs}>${dot ? `<span class="reach-dot reach-dot-${dot}" aria-hidden="true"></span>` : ''}${textHtml ? `<span class="msg-wake-text">${textHtml}</span>` : ''}${btns}</div>`;

const externalProtectedChip = (agentId, seq, ch, cls, attrs) => {
  const ea = escHtml(agentId);
  const ec = escHtml(ch);
  return wakeChip(
    `${cls} is-external-protected`,
    'blocked',
    `<strong>@${ea}</strong> external MCP app · enable Auto-Wake in Settings or wake CLI`,
    `${attrs} data-wake-reason="external_app_protected"`,
    btn('btn-secondary btn-xs msg-wake-btn', `data-enable-auto-wake-agent="${ea}" data-wake-seq="${seq}" data-wake-channel="${ec}"`, 'Enable Auto-Wake') +
    btn('btn-secondary btn-xs msg-wake-btn', `data-wake-agent="${ea}" data-wake-seq="${seq}" data-wake-channel="${ec}"`, 'Wake CLI'),
  );
};

export function renderMessageWakeStrip(m, state) {
  const { entries, nudgeTargets } = computeMessageWakeState(m, state);
  const delivery = deliveryForSeq(state, m.seq);
  if (!entries.length && !nudgeTargets.length && !delivery) return '';
  const ch = m.channel || '';
  const seq = Number(m.seq);
  const chips = [];
  const shownAgents = new Set();

  for (const entry of entries) {
    const phase = String(entry.phase || '').toLowerCase();
    const agentId = String(entry.agent || '');
    const ea = escHtml(agentId);
    const targetCh = entry.channel || ch;
    const baseAttr = ` data-wake-phase="${phase}" data-wake-chip-agent="${ea}"`;
    shownAgents.add(agentId.toLowerCase());
    if (phase === 'grace') {
      const wakeNow = btn('btn-secondary btn-xs msg-wake-btn', `data-wake-agent="${ea}" data-wake-seq="${seq}" data-wake-channel="${escHtml(targetCh)}"`, 'Wake now');
      chips.push(wakeChip('is-grace', 'auto_wake', `Waiting for open session, then waking <strong>@${ea}</strong>…`, baseAttr, wakeNow));
    } else if (phase === 'waking') {
      chips.push(wakeChip('is-waking', 'auto_wake', `Waking <strong>@${ea}</strong>…`, baseAttr));
    } else if (phase === 'blocked') {
      const rawReason = String(entry.reason || '').trim();
      if (rawReason === 'external_app_protected') {
        chips.push(externalProtectedChip(agentId, seq, targetCh, 'is-blocked', baseAttr));
      } else {
        const lbl = PRETTY_WAKE_REASONS[rawReason] || rawReason;
        chips.push(wakeChip('is-blocked', 'blocked', `<strong>@${ea}</strong> blocked${lbl ? ` · ${escHtml(lbl)}` : ''}`, baseAttr));
      }
    } else if (phase === 'failed') {
      const retryBtn = btn('btn-secondary btn-xs msg-wake-btn', `data-wake-agent="${ea}" data-wake-seq="${seq}" data-wake-channel="${escHtml(targetCh)}"`, 'Retry wake');
      chips.push(wakeChip('is-failed', 'failed', `Could not wake <strong>@${ea}</strong>${entry.reason ? ` · ${escHtml(entry.reason)}` : ''}`, baseAttr, retryBtn));
    }
  }

  if (delivery) {
    for (const u of delivery.undelivered) {
      const aid = String(u?.agent || '').trim();
      if (!aid || shownAgents.has(aid.toLowerCase())) continue;
      shownAgents.add(aid.toLowerCase());
      const reason = String(u?.reason || '').trim();
      const attr = ` data-delivery-agent="${escHtml(aid)}"`;
      chips.push(reason === 'external_app_protected'
        ? externalProtectedChip(aid, seq, ch, 'msg-delivery-chip is-warn', attr)
        : wakeChip('msg-delivery-chip is-warn', 'blocked', `<strong>@${escHtml(aid)}</strong> not woken${reason ? ` · ${escHtml(reason)}` : ''}`, attr));
    }
    const receipts = new Map();
    for (const entry of delivery.delivered.filter((d) => d?.agent && !shownAgents.has(String(d.agent).toLowerCase()))) {
      const label = ['external_inbox', 'human_inbox', 'external_online'].includes(entry.via) ? 'Saved to inbox' : ['waiter', 'push', 'bus'].includes(entry.via) ? 'Delivered to' : 'Queued';
      if (!receipts.has(label)) receipts.set(label, []);
      receipts.get(label).push(entry);
    }
    for (const [label, list] of receipts) {
      const summary = list.map((d) => `<strong>@${escHtml(d.agent)}</strong>${d.status && d.status !== 'queued' ? ` (${escHtml(d.status)})` : ''}`).join(', ');
      chips.push(wakeChip('msg-delivery-chip is-delivered', 'online', `${label} ${summary}`));
    }
    if (!delivery.undelivered.length && delivery.warnings.length) {
      for (const w of delivery.warnings.slice(0, 3)) {
        const text = String(w || '').trim();
        if (text) chips.push(wakeChip('msg-delivery-chip is-warn', 'blocked', escHtml(text)));
      }
    }
  }

  for (const agentId of nudgeTargets) {
    const ea = escHtml(agentId);
    const nudgeBtn = btn(
      'btn-secondary btn-xs msg-wake-now-btn',
      `data-wake-agent="${ea}" data-wake-seq="${seq}" data-wake-channel="${escHtml(ch)}" title="Wake @${ea} to reply to this message"`,
      `${iconSvg('zap')}<span>Wake @${ea} now</span>`,
    );
    chips.push(wakeChip('is-nudge', '', '', ` data-wake-phase="nudge" data-wake-chip-agent="${ea}"`, nudgeBtn));
  }
  return chips.length ? `<div class="msg-wake-strip" data-wake-strip-seq="${seq}" role="status" aria-live="polite">${chips.join('')}</div>` : '';
}

export function renderMessageHtml(
  m,
  state,
  { grouped = false, inThread = false, knownAgents: precomputedKnownAgents = null, agentsById = null, channelsByName = null } = {},
) {
  const knownAgents = precomputedKnownAgents || state.agents.map((a) => a.id);
  const hue = agentHueClass(m.sender);
  const author = (agentsById ? agentsById.get(m.sender) : state.agents.find((a) => a.id === m.sender)) || { id: m.sender || 'system' };
  const card = ['handoff', 'decision', 'alert', 'proposal'].includes(m.kind);
  const recorded = m.delivered_to?.map((d) => d.agent) || [];
  const declared = m.edited_at ? m.to || [] : [...(m.to || []), ...(m.mentions || [])];
  const addresses = card ? [...new Set(recorded.length ? recorded : declared)].filter(Boolean) : [];
  const direction = addresses.length ? `<span class="card-address"><span aria-hidden="true">→</span> <span class="sr-only">Recipients </span>${addresses.map((id) => `@${escHtml(id)}`).join(', ')}</span>` : '';
  const severity = card && (m.meta?.card?.severity || /^\s*\[(critical|high|medium|low)\]/i.exec(m.subject || m.body || '')?.[1]);
  const severityBadge = /^(critical|high|medium|low)$/i.test(severity || '') ? pill(severity) : '';
  const currentActor = state.currentSender || state.publicConfig.defaultHuman || 'human';
  const msgCh = channelsByName ? channelsByName.get(m.channel) : (state.channels || []).find((c) => c.name === m.channel);
  const chBadge = !inThread && state.channel === 'all' ? `<button type="button" class="tag-pill clickable" data-switch-ch="${escHtml(m.channel)}">#${escHtml(msgCh?.display_name || m.channel)}</button>` : '';
  const kindBadge = m.kind && m.kind !== 'chat' ? pill(m.kind, `tag-kind-${escHtml(m.kind)}`) : '';
  const pinnedBadge = m.pinned ? '<span class="tag-pill tag-kind-pinned">pinned</span>' : '';
  const deliveryBadge = m.delivery_mode === 'queue' ? '<span class="tag-pill tag-delivery-queue" title="Queued for delivery after current turn">queued</span>' : '';

  const blindRound = getBlindRound(m);
  const compareAgents = getCompareTargets(m);
  const isBlindSealedReply = Boolean(m.meta?.blind_sealed === true && !m.deleted_at);
  const isBlindRevealedReply = Boolean(m.meta?.blind_round_id && m.meta?.blind_sealed === false && !m.deleted_at);
  const blindSubmitted = blindRound ? blindRound.targets.filter((t) => blindRound.submitted.includes(t)).length : 0;
  const compareBadge = blindRound
    ? blindRound.status === 'revealed'
      ? `<span class="tag-pill tag-blind-revealed">${iconSvg('shield')}<span>Blind · Independent</span></span>`
      : `<span class="tag-pill tag-blind-sealed">${iconSvg('eyeOff')}<span>Blind · ${blindSubmitted}/${blindRound.targets.length}</span></span>`
    : isBlindSealedReply ? `<span class="tag-pill tag-blind-sealed">${iconSvg('lock')}<span>Sealed</span></span>`
    : isBlindRevealedReply ? `<span class="tag-pill tag-blind-revealed">${iconSvg('shield')}<span>Blind · Independent</span></span>`
    : compareAgents.length >= 2 ? `<span class="tag-pill tag-kind-handoff">Compare · ${compareAgents.length} agents</span>` : '';

  const replyQuote = !inThread && m.reply_to
    ? btn(
        'reply-quote',
        `data-open-thread="${m.reply_to}"`,
        `<span>↳ #${m.reply_to}${m.reply_preview ? ` @${escHtml(m.reply_preview.sender)}` : ''}</span>` +
        (m.reply_preview?.preview ? `<span class="reply-quote-text">${escHtml(m.reply_preview.preview)}</span>` : ''),
      )
    : '';
  const filesHtml = !isBlindSealedReply && (m.files || []).length
    ? `<div class="msg-files">${m.files.map((f) =>
        btn('file-chip', `data-open-file="${escHtml(f)}" data-copy-text="${escHtml(f)}" title="Click to open in editor or copy path"`, `${iconSvg('file')}<span>${escHtml(f)}</span>`),
      ).join('')}</div>`
    : '';
  const attachments = !isBlindSealedReply && Array.isArray(m.meta?.attachments) ? m.meta.attachments : [];
  const attachmentsHtml = attachments.length
    ? `<div class="msg-files msg-attachments">${attachments.map((att) => {
        const fname = String(att.filename || att.name || 'attachment');
        const sz = att.size ? ` (${att.size >= 1024 ? `${(att.size / 1024).toFixed(1)} KB` : `${att.size} B`})` : '';
        return att.id
          ? btn('file-chip', `data-download-attachment="${escHtml(att.id)}" data-download-name="${escHtml(fname)}" title="Download ${escHtml(fname)}"`, `${iconSvg('paperclip')}<span>${escHtml(fname)}${escHtml(sz)}</span>`)
          : `<span class="file-chip">${iconSvg('paperclip')}<span>${escHtml(fname)}${escHtml(sz)}</span></span>`;
      }).join('')}</div>`
    : '';

  let screenshotHtml = '';
  if (!isBlindSealedReply && m.meta?.screenshot && !m.deleted_at) {
    const count = Math.min(MAX_SCREENSHOTS, Math.max(1, Number(m.meta.screenshot_count) || 1));
    const btns = Array.from({ length: count }, (_, i) => {
      const lbl = count > 1 ? `Screenshot ${i + 1} of ${count}` : 'Screenshot';
      return btn(
        'message-screenshot',
        `data-view-screenshot="${Number(m.seq)}" data-image-index="${i}" aria-label="Open ${lbl.toLowerCase()}"`,
        `<img src="${escHtml(screenshotUrl(m.seq, i, state.workspaceId))}" alt="${lbl} from ${escHtml(m.sender)}" loading="lazy" />`,
      );
    }).join('');
    screenshotHtml = count > 1 ? `<div class="screenshot-gallery">${btns}</div>` : btns;
  }

  const proposalHtml = !isBlindSealedReply && m.kind === 'proposal' && !m.deleted_at ? renderProposalCard(m) : '';
  const visualHtml = !isBlindSealedReply && !m.deleted_at && (m.meta?.has_visual || m.meta?.visual_html) ? renderVisualReplyCard(m) : '';
  const ackHtml = m.ack_required && !m.deleted_at ? renderAckReceiptBar(m, currentActor) : '';
  const reactionsHtml = Object.entries(m.reactions || {})
    .map(([rx, users]) => btn(
      `reaction-pill ${users.includes(currentActor) ? 'reacted' : ''}`,
      `data-react-seq="${m.seq}" data-reaction="${escHtml(rx)}" title="${escHtml(users.map((u) => `@${u}`).join(', '))}"`,
      `<span>${escHtml(rx)}</span><span>${users.length}</span>`,
    ))
    .join('');

  const threadPill = !inThread && (card || compareAgents.length >= 2 || m.reply_count > 0)
    ? `<button type="button" class="thread-pill" data-open-thread="${m.seq}">${
        blindRound
          ? blindRound.status === 'sealed' ? `Blind compare (${blindSubmitted}/${blindRound.targets.length})` : `Compare replies (${Math.max(m.reply_count || 0, blindSubmitted)}/${blindRound.targets.length})`
          : compareAgents.length >= 2 ? `Compare replies (${m.reply_count || 0}/${compareAgents.length})`
          : m.reply_count ? plural(m.reply_count, 'reply', 'replies') : 'Open thread'
      }</button>`
    : '';
  const quickAckBtn = card && !m.reactions?.ack?.length
    ? btn('reaction-pill', `data-react-seq="${m.seq}" data-reaction="ack" title="Acknowledge this message"`, 'Ack')
    : '';
  const footerHtml = reactionsHtml || threadPill ? `<div class="msg-footer">${threadPill}${quickAckBtn}${reactionsHtml}</div>` : '';

  const hasMeta = !isBlindSealedReply && hasRunMetaData(m.meta);
  const canRecover = hasMeta && m.meta.managed && !m.deleted_at && ['error', 'interrupted'].includes(m.meta.status) && state.publicConfig?.currentActor?.role !== 'teammate';
  const runMetaHtml = hasMeta
    ? renderRunMeta(m.meta, { uiMode: state.uiMode || 'full', seq: m.seq }) +
      (canRecover ? `<button type="button" class="btn-secondary btn-xs" data-recover-thread="${Number(m.seq)}">${iconSvg('send')}Continue with another agent</button>` : '')
    : '';
  const turnActionsHtml = !inThread && !m.deleted_at && !isBlindSealedReply ? renderTurnActionsBar(m) : '';
  const blindFeedBarHtml = !inThread && blindRound && !m.deleted_at ? renderBlindRoundBar(blindRound, { inline: true }) : '';
  const sealedPlaceholder = isBlindSealedReply
    ? `<div class="msg-blind-sealed-card" data-blind-sealed="true" data-blind-round-id="${escHtml(m.meta?.blind_round_id || '')}">
        <span class="msg-blind-sealed-icon" aria-hidden="true">${iconSvg('eyeOff')}</span>
        <div class="msg-blind-sealed-copy"><strong>Sealed until all models submit</strong><span class="mono-meta">Hidden to prevent anchoring until this blind round reveals</span></div>
        ${m.meta?.blind_round_id ? `<button type="button" class="btn-secondary btn-xs blind-reveal-inline-btn" data-reveal-blind="${escHtml(m.meta.blind_round_id)}">${iconSvg('eye')}<span>Reveal now</span></button>` : ''}
      </div>`
    : '';
  const wakeState = !inThread && !m.deleted_at ? computeMessageWakeState(m, state) : { entries: [], nudgeTargets: [] };
  const wakeStripHtml = !m.deleted_at ? renderMessageWakeStrip(m, state) : '';
  const wakeActionBtnsHtml = !inThread && wakeState.nudgeTargets.length
    ? wakeState.nudgeTargets.map((aid) => btn(
        'msg-act-btn msg-act-wake',
        `data-wake-agent="${escHtml(aid)}" data-wake-seq="${Number(m.seq)}" data-wake-channel="${escHtml(m.channel || '')}" title="Wake @${escHtml(aid)} now"`,
        `${iconSvg('zap')}<span>Wake @${escHtml(aid)} now</span>`,
      )).join('')
    : '';

  const renderedBody = isBlindSealedReply ? sealedPlaceholder : `<div class="msg-body">${renderMarkdown(m.body, knownAgents)}</div>`;
  const bodyBlock = state.editingSeq === m.seq
    ? `<div class="inline-edit-box">
        <textarea class="field-textarea" data-edit-textarea="${m.seq}" rows="3">${escHtml(m.body)}</textarea>
        <p class="inline-edit-hint">Edits don't notify people. Ctrl+Enter to save, Esc to cancel.</p>
        <div class="inline-edit-actions">
          <button type="button" class="btn-secondary btn-xs" data-edit-as-new="${m.seq}" title="Copy this text into the composer as a draft">Send as new message…</button>
          <span class="flex-1"></span>
          <button type="button" class="btn-secondary btn-xs" data-cancel-edit="true">Cancel</button>
          <button type="button" class="btn-primary btn-xs" data-save-edit="${m.seq}">Save</button>
        </div>
      </div>`
    : renderedBody;

  const seqNum = Number(m.seq);
  const isSpeaking = Number(state?.speakingSeq) === seqNum && seqNum > 0;
  const findState = state?.findInThread?.open ? state.findInThread : null;
  const isFindActive = Boolean(!inThread && findState && Number(findState.activeSeq) === seqNum && seqNum > 0);
  const isFindMatch = Boolean(!inThread && findState && Array.isArray(findState.matches) && findState.matches.includes(seqNum));
  const actBtn = (attrs, title, label, cls = '') =>
    btn(`msg-act-btn${cls ? ` ${cls}` : ''}`, `${attrs} title="${title}"`, label);
  const readAloudBtn = actBtn(
    `data-read-aloud-seq="${m.seq}" aria-label="Read message aloud" aria-pressed="${isSpeaking ? 'true' : 'false'}"`,
    isSpeaking ? 'Stop reading aloud' : 'Read message aloud',
    iconSvg('volume'),
    `msg-act-read-aloud${isSpeaking ? ' is-active' : ''}`,
  );
  const copyMsgBtn = actBtn(`data-copy-msg="${m.seq}"`, 'Copy message text', iconSvg('copy'));
  const copyLinkBtn = actBtn(`data-copy-prompt-link-seq="${m.seq}"`, 'Copy shareable prompt link', 'Link');
  const subjectHtml = m.subject ? `<div class="msg-subject">${escHtml(m.subject)}</div>` : '';
  const handoffHtml = !isBlindSealedReply && m.meta?.handoff ? renderHandoffCard(m.meta.handoff) : '';
  const mergedFromCh = !isBlindSealedReply && m.meta?.merged_from_channel ? String(m.meta.merged_from_channel) : '';
  const mergedFromLabel = mergedFromCh ? String(m.meta?.merged_from_label || mergedFromCh) : '';
  const mergedMsgCount = Number(m.meta?.merged_message_count || 0);
  const mergedBackHtml = mergedFromCh
    ? `<div class="msg-merged-pill">${iconSvg('gitMerge')}<span>Pulled back from <strong>#${escHtml(mergedFromLabel)}</strong>${mergedMsgCount > 0 ? ` (${mergedMsgCount} ${mergedMsgCount === 1 ? 'msg' : 'msgs'})` : ''}</span><button type="button" class="btn-ghost-xs msg-merged-link" data-switch-ch="${escHtml(mergedFromCh)}">View history</button></div>`
    : '';

  if (inThread) {
    return `<article class="thread-item msg-card ${hue} ${m.seq === state.threadData?.root?.seq ? 'is-root' : ''}${isBlindSealedReply ? ' is-blind-sealed' : ''}${isSpeaking ? ' is-speaking' : ''}" data-seq="${m.seq}">
      <div class="thread-item-head">
        <div class="msg-head">
          ${senderIdentity(m.sender, state)}<span class="mono-meta">#${m.seq} · ${escHtml(formatTime(m.created_at))}</span>
          ${direction}${kindBadge}${severityBadge}${deliveryBadge}${compareBadge}${editedDetail(m)}
        </div>
        <div class="thread-actions" role="toolbar" aria-label="Thread message actions">
          ${readAloudBtn}${copyMsgBtn}${copyLinkBtn}
          ${actBtn(`data-react-seq="${m.seq}" data-reaction="ack"`, 'React: ack', 'ack')}
          ${actBtn(`data-jump-seq="${m.seq}" data-jump-ch="${escHtml(m.channel)}"`, `Jump to #${m.seq} in channel`, `#${m.seq}`)}
        </div>
      </div>
      ${subjectHtml}${mergedBackHtml}${handoffHtml}${renderedBody}${visualHtml}${proposalHtml}${ackHtml}${runMetaHtml}${screenshotHtml}${attachmentsHtml}${filesHtml}${wakeStripHtml}
      ${reactionsHtml ? `<div class="msg-footer">${reactionsHtml}</div>` : ''}
    </article>`;
  }

  const hideHead = grouped && !m.subject && !kindBadge && !chBadge && !pinnedBadge && !deliveryBadge && !compareBadge && !m.ack_required && !m.edited_at;
  const msgMeta = m.meta || {};
  const msgCpRef = String(msgMeta.checkpoint_before || msgMeta.checkpoint_after || '');
  const isAiMsg = m.sender && m.sender !== 'system' && m.sender !== state.publicConfig.defaultHuman && !isBlindSealedReply;
  const undoQuickBtn = isAiMsg && (msgCpRef || Number(msgMeta.diff_files || 0) > 0)
    ? actBtn(`data-rewind-seq="${m.seq}" data-checkpoint-ref="${escHtml(msgCpRef)}"`, 'Undo file changes or rewind back to before this reply', `${iconSvg('rewind')} Undo`, 'msg-act-undo')
    : '';
  const handoffQuickBtn = isAiMsg
    ? actBtn(`data-quick-handoff-seq="${m.seq}" data-quick-handoff-sender="${escHtml(m.sender)}" data-quick-handoff-ch="${escHtml(m.channel)}"`, 'Hand off this work to another AI', 'Hand off', 'msg-act-handoff')
    : '';
  const feedActions = [
    wakeActionBtnsHtml,
    undoQuickBtn,
    handoffQuickBtn,
    ...QUICK_REACTIONS.slice(0, 3).map((rx) => actBtn(`data-react-seq="${m.seq}" data-reaction="${rx}"`, `React: ${rx}`, rx)),
    readAloudBtn,
    actBtn(`data-reply-seq="${m.seq}" data-reply-sender="${escHtml(m.sender)}"`, 'Reply', iconSvg('reply')),
    actBtn(`data-open-thread="${m.seq}"`, 'Open thread', 'Thread'),
    copyMsgBtn, copyLinkBtn,
    actBtn(`data-remember-seq="${m.seq}"`, 'Remember: save as a memory note', 'Remember'),
    actBtn(`data-save-skill-seq="${m.seq}" data-dev-only="1"`, 'Save as reusable /skill', iconSvg('bookmark')),
    actBtn(`data-pin-seq="${m.seq}" data-pinned="${m.pinned ? 'true' : 'false'}"`, m.pinned ? 'Unpin' : 'Pin', iconSvg('pin')),
    actBtn(`data-start-edit="${m.seq}"`, 'Edit', iconSvg('edit')),
    actBtn(`data-delete-seq="${m.seq}"`, 'Delete', iconSvg('trash'), 'danger'),
  ].join('');
  const rowClasses = [
    'msg-row msg-card', hue, `kind-${escHtml(m.kind || 'chat')}`,
    grouped ? 'grouped' : '', m.pinned ? 'pinned' : '',
    isBlindSealedReply ? 'is-blind-sealed' : '', isSpeaking ? 'is-speaking' : '',
    isFindMatch ? 'is-find-match' : '', isFindActive ? 'is-find-active' : '',
  ].filter(Boolean).join(' ');
  const msgHeadHtml = hideHead ? '' : `<div class="msg-head">
    ${senderIdentity(m.sender, state)}
    <span class="mobile-seq-meta"><span class="mobile-seq-num">#${m.seq} · </span>${escHtml(formatTime(m.created_at))}</span>
    ${direction}${chBadge}${kindBadge}${severityBadge}${pinnedBadge}${deliveryBadge}${compareBadge}${editedDetail(m)}
  </div>`;
  return `<article class="${rowClasses}" data-seq="${m.seq}">
    <div class="msg-rail">
      ${btn('seq-link', `data-copy-text="#${m.seq}" title="Copy #${m.seq}"`, `#${String(m.seq).padStart(3, '0')}`)}
      <span class="rail-time">${escHtml(formatTime(m.created_at))}</span>
    </div>
    <div class="msg-avatar-col">${grouped ? '<span class="agent-swatch-bar" aria-hidden="true"></span>' : avatar(author, null, 'message', state.publicConfig.defaultHuman)}</div>
    <div class="msg-content">
      ${replyQuote}${msgHeadHtml}
      ${subjectHtml}${mergedBackHtml}${handoffHtml}${bodyBlock}${visualHtml}${blindFeedBarHtml}${proposalHtml}${ackHtml}${runMetaHtml}${screenshotHtml}${attachmentsHtml}${filesHtml}${turnActionsHtml}${wakeStripHtml}${footerHtml}
    </div>
    <div class="msg-actions" role="toolbar" aria-label="Message actions">${feedActions}</div>
  </article>`;
}

const PROPOSAL_STATUS_LABELS = {
  pending: 'Pending approval',
  approved: 'Approved',
  changes_requested: 'Changes requested',
  rejected: 'Rejected',
};

function renderProposalCard(m) {
  const raw = String(m.proposal_status || m.meta?.proposal?.status || 'pending').toLowerCase();
  const status = PROPOSAL_STATUS_LABELS[raw] ? raw : 'pending';
  const kind = String(m.meta?.proposal?.kind || '').trim();
  const decidedBy = String(m.proposal_decided_by || m.meta?.proposal?.decided_by || '').trim();
  const decisionNote = String(m.proposal_decision_note || m.meta?.proposal?.decision_note || '').trim();
  const decidedAt = m.proposal_decided_at || m.meta?.proposal?.decided_at || '';
  const seq = Number(m.seq);

  const bodyHtml = status === 'pending'
    ? `<div class="proposal-decide-row">
        <input type="text" class="field-input compact proposal-note-input" data-decide-note-seq="${seq}" placeholder="Optional decision note or requested changes…" maxlength="500" aria-label="Decision note for proposal #${seq}" />
        <div class="proposal-actions">
          <button type="button" class="btn-primary btn-xs proposal-btn-approve" data-decide-seq="${seq}" data-decision="approved">Approve</button>
          <button type="button" class="btn-secondary btn-xs proposal-btn-changes" data-decide-seq="${seq}" data-decision="changes_requested">Request changes</button>
          <button type="button" class="btn-ghost-danger btn-xs proposal-btn-reject" data-decide-seq="${seq}" data-decision="rejected">Reject</button>
        </div>
      </div>`
    : `<div class="proposal-decision-meta">
        ${decidedBy ? `<span class="mono-meta">Decided by @${escHtml(decidedBy)}${decidedAt ? ` · ${escHtml(formatRelativeTime(decidedAt))}` : ''}</span>` : ''}
        ${decisionNote ? `<div class="proposal-decision-note">${escHtml(decisionNote)}</div>` : ''}
      </div>`;

  return `<div class="proposal-card proposal-status-${escHtml(status)}" data-proposal-seq="${seq}" role="region" aria-label="Proposal approval gate">
    <div class="proposal-card-head">
      <span class="proposal-title">Proposal${kind ? ` · ${escHtml(kind)}` : ''}</span>
      <span class="proposal-status-label proposal-status-${escHtml(status)}"><span class="status-dot" aria-hidden="true"></span>${escHtml(PROPOSAL_STATUS_LABELS[status])}</span>
    </div>
    ${bodyHtml}
  </div>`;
}

// A reply or an explicit MCP acknowledgement can be recorded without a reaction.
export function messageAcknowledgements(m) {
  const ackedMap = new Map();
  for (const a of Array.isArray(m.acks) ? m.acks : []) {
    if (typeof a === 'string' && a.trim()) ackedMap.set(a.trim().toLowerCase(), { id: a.trim(), at: '' });
    else if (a && (a.agent_id || a.agent)) {
      const id = String(a.agent_id || a.agent).trim();
      ackedMap.set(id.toLowerCase(), { id, at: a.acked_at || '' });
    }
  }
  for (const u of Array.isArray(m.reactions?.ack) ? m.reactions.ack : []) {
    const id = String(u || '').trim();
    if (id && !ackedMap.has(id.toLowerCase())) ackedMap.set(id.toLowerCase(), { id, at: '' });
  }
  return ackedMap;
}

function renderAckReceiptBar(m, currentActor) {
  const senderLower = String(m.sender || '').toLowerCase();
  const targets = [...new Set([
    ...(Array.isArray(m.to) ? m.to : []),
    ...(Array.isArray(m.mentions) ? m.mentions : []),
    ...(Array.isArray(m.delivered_to) ? m.delivered_to.map((d) => d?.agent) : []),
  ])].map((id) => String(id || '').trim()).filter((id) => id && id !== '*' && id.toLowerCase() !== 'all' && id.toLowerCase() !== senderLower);

  const ackedMap = messageAcknowledgements(m);
  const pending = targets.filter((id) => !ackedMap.has(id.toLowerCase()));
  const acked = [...ackedMap.values()];
  const actorLower = String(currentActor || '').toLowerCase();
  const canQuickAck = Boolean(actorLower && actorLower !== senderLower && !ackedMap.has(actorLower));

  const ackedPart = acked.map((a) => `<span class="ack-item ack-item-done" title="${escHtml(a.at ? `Acked by @${a.id} at ${formatTime(a.at)}` : `Acked by @${a.id}`)}">✓ @${escHtml(a.id)}</span>`).join(', ');
  const pendingPart = pending.length ? `awaiting ${pending.map((id) => `<span class="ack-item ack-item-pending" title="Awaiting acknowledgement from @${escHtml(id)}">@${escHtml(id)}</span>`).join(', ')}` : '';
  const summaryHtml = [ackedPart, pendingPart].filter(Boolean).join(' · ') || '<span class="ack-item ack-item-pending">awaiting ack</span>';
  const ackBtn = canQuickAck ? `<button type="button" class="btn-ghost-xs ack-action-btn" data-react-seq="${Number(m.seq)}" data-reaction="ack">Ack</button>` : '';
  return `<div class="ack-receipt-bar" role="group" aria-label="Acknowledgement status"><span class="ack-summary mono-meta">Ack: ${summaryHtml}</span>${ackBtn}</div>`;
}

/** Render a structured handoff/claim/verdict card bar. */
export function renderHandoffCard(h) {
  if (!h || typeof h !== 'object') return '';
  const sev = ['critical', 'high', 'medium', 'low', 'info'].includes(String(h.severity || '').toLowerCase()) ? String(h.severity).toLowerCase() : '';
  const sevLabel = [sev ? sev.toUpperCase() : '', String(h.payout_range || '').trim()].filter(Boolean).join(' · ');
  const stTone = ['verified', 'filed', 'done'].includes(h.status) ? 'active' : ['held', 'blocked'].includes(h.status) ? 'blocked' : 'open';
  const safeUrl = /^https?:\/\/[^\s]+$/i.test(String(h.source_url || '').trim()) ? String(h.source_url).trim() : '';
  return `<div class="handoff-card-bar">` +
    `${sevLabel ? pill(`[${sevLabel}]`, sev ? `sev-${sev}` : '') : ''}` +
    `${h.kind ? pill(h.kind) : ''}${h.status ? pill(h.status, `st-${stTone}`) : ''}` +
    `${h.owner ? `<span class="mono-meta">owner @${escHtml(h.owner)}</span>` : ''}` +
    `${safeUrl ? `<a class="handoff-source-link" href="${escHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">Source ↗</a>` : ''}</div>`;
}

function renderBlindRoundBar(blindRound, { submittedSet = null, inline = false } = {}) {
  if (!blindRound) return '';
  const targets = blindRound.targets || [];
  const submitted = submittedSet instanceof Set ? submittedSet : new Set(blindRound.submitted || []);
  const submittedCount = targets.filter((t) => submitted.has(t)).length;
  const baseCls = inline ? 'blind-feed-bar' : 'blind-round-bar';
  const rid = escHtml(blindRound.id);

  if (blindRound.status !== 'revealed') {
    const chipsHtml = targets.map((id) => {
      const done = submitted.has(id);
      const tip = done ? `@${escHtml(id)} submitted (sealed until reveal)` : `Waiting for @${escHtml(id)} to submit`;
      return `<span class="blind-target-chip ${done ? 'is-submitted' : 'is-waiting'}" title="${tip}">` +
        `${iconSvg(done ? 'check' : 'clock')}<span>@${escHtml(id)} ${done ? 'submitted' : 'waiting'}</span></span>`;
    }).join('');
    return `<div class="${baseCls} is-sealed" data-blind-round-id="${rid}" role="region" aria-label="Blind compare round status">
      <div class="blind-round-main"><span class="blind-round-title">${iconSvg('eyeOff')}<span>Blind round · ${submittedCount}/${targets.length} submitted</span></span><div class="blind-target-chips">${chipsHtml}</div></div>
      <div class="blind-round-actions">${btn('btn-primary btn-xs blind-reveal-btn', `data-reveal-blind="${rid}" title="Reveal all submitted answers now"`, `${iconSvg('eye')}<span>Reveal now</span>`)}</div>
    </div>`;
  }

  const revealedMeta = `${submittedCount}/${targets.length} independent ${submittedCount === 1 ? 'answer' : 'answers'}` +
    (blindRound.revealed_at ? ` · revealed ${escHtml(formatTime(blindRound.revealed_at))}` : '');
  const crossBtn = btn(
    'btn-secondary btn-xs blind-crosscheck-btn',
    `data-crosscheck-blind="${rid}" data-crosscheck-targets="${escHtml(targets.join(','))}" title="Prefill composer to cross-check differences across these blind answers"`,
    `${iconSvg('sparkles')}<span>Cross-check differences</span>`,
  );
  return `<div class="${baseCls} is-revealed" data-blind-round-id="${rid}" role="region" aria-label="Revealed blind compare round">
    <div class="blind-round-main">
      <span class="blind-independent-badge" title="Each AI answered independently while sibling answers stayed sealed">${iconSvg('shield')}<span>Blind · Independent</span></span>
      <span class="blind-round-meta mono-meta">${revealedMeta}</span>
    </div>
    <div class="blind-round-actions">${crossBtn}</div>
  </div>`;
}

function renderCompareTelemetry(meta) {
  if (!meta || typeof meta !== 'object') return '';
  const pills = [];
  const durMs = Number(meta.duration_ms ?? meta.elapsed_ms ?? meta.latency_ms ?? 0);
  if (Number.isFinite(durMs) && durMs > 0) {
    pills.push(`<span class="compare-telemetry-pill is-latency" title="Elapsed latency">${iconSvg('clock')}<span>${escHtml(formatDur(durMs))}</span></span>`);
  }
  const costUsd = Number(meta.cost_usd ?? meta.costUsd ?? 0);
  const totalTok = Number(meta.total_tokens ?? (Number(meta.input_tokens ?? meta.usage?.input_tokens ?? 0) + Number(meta.output_tokens ?? meta.usage?.output_tokens ?? 0)));
  const hasCost = Number.isFinite(costUsd) && costUsd >= 0.0001;
  const hasTok = Number.isFinite(totalTok) && totalTok > 0;
  if (hasCost || hasTok) {
    const parts = [hasCost ? `$${costUsd.toFixed(costUsd < 0.01 ? 4 : 2)}` : '', hasTok ? `${fmtSpendTok(totalTok)} tok` : ''].filter(Boolean);
    pills.push(`<span class="compare-telemetry-pill is-cost" title="Token and cost usage">${iconSvg('dollar')}<span>${escHtml(parts.join(' · '))}</span></span>`);
  }
  const diffAdded = Number(meta.diff_added ?? meta.additions ?? 0);
  const diffDeleted = Number(meta.diff_deleted ?? meta.deletions ?? 0);
  const diffFiles = Number(meta.diff_files ?? 0);
  if ((Number.isFinite(diffAdded) && diffAdded > 0) || (Number.isFinite(diffDeleted) && diffDeleted > 0) || (Number.isFinite(diffFiles) && diffFiles > 0)) {
    const addN = Math.max(0, Math.round(Number.isFinite(diffAdded) ? diffAdded : 0));
    const delN = Math.max(0, Math.round(Number.isFinite(diffDeleted) ? diffDeleted : 0));
    pills.push(`<span class="compare-telemetry-pill is-diff" title="Diff statistics">${iconSvg('gitDiff')}<span>+${addN} -${delN}</span></span>`);
  }
  return pills.length ? `<div class="compare-col-telemetry" aria-label="Run telemetry">${pills.join('')}</div>` : '';
}

/** Side-by-side Compare Deck for multi-agent /compare and /blind threads (strict CSP). */
export function renderCompareDeck(root, replies = [], state = {}) {
  const blindRound = getBlindRound(root);
  const agents = getCompareTargets(root);
  if (agents.length < 2) return '';
  const rootSeq = Number(root?.seq || 0);
  const knownAgents = (state.agents || []).map((a) => a.id);
  const replyByAgent = new Map();
  for (const r of replies || []) {
    if (!r || r.deleted_at) continue;
    const k = String(r.sender || '').toLowerCase();
    if (k) replyByAgent.set(k, r);
  }
  const submittedSet = new Set(blindRound?.submitted || []);
  for (const key of agents) if (replyByAgent.has(key)) submittedSet.add(key);
  const isSealedRound = Boolean(blindRound && blindRound.status !== 'revealed');
  const isRevealedRound = Boolean(blindRound && blindRound.status === 'revealed');

  const compareCol = (key, cls, attrs, headRight, bodyHtml) => `<article class="compare-col ${cls}"${attrs}>
    <div class="compare-col-head">
      <span class="compare-col-agent"><span class="compare-dot" aria-hidden="true"></span><strong>@${escHtml(key)}</strong></span>
      ${headRight}
    </div>
    ${bodyHtml}
  </article>`;

  const cols = agents.map((id) => {
    const key = String(id).toLowerCase();
    const rep = replyByAgent.get(key) || null;
    const hue = agentHueClass(key);
    if ((rep && rep.meta?.blind_sealed === true) || (isSealedRound && submittedSet.has(key))) {
      const revealBtn = blindRound?.id ? `<button type="button" class="btn-secondary btn-xs blind-reveal-inline-btn" data-reveal-blind="${escHtml(blindRound.id)}">${iconSvg('eye')}<span>Reveal now</span></button>` : '';
      const sealedSub = `Answer hidden until reveal${rep?.seq ? ` · #${Number(rep.seq)}` : ''}${rep?.created_at ? ` · ${escHtml(formatTime(rep.created_at))}` : ''}`;
      return compareCol(
        key, `compare-col-sealed ${hue}`, `${rep?.seq ? ` data-seq="${Number(rep.seq)}"` : ''} data-blind-sealed="true"`,
        `<span class="blind-sealed-pill">${iconSvg('lock')}<span>Submitted · Sealed</span></span>`,
        `<div class="compare-col-body compare-sealed-card">
          <div class="compare-sealed-icon" aria-hidden="true">${iconSvg('eyeOff')}</div>
          <p class="compare-sealed-title">Sealed until all models submit</p>
          <p class="compare-sealed-sub mono-meta">${sealedSub}</p>${revealBtn}
        </div>`,
      );
    }
    if (!rep) {
      return compareCol(
        key, `${hue}${isRevealedRound ? ' is-blind-unanswered' : ''}`, '',
        `<span class="mono-meta">${isRevealedRound ? 'No reply' : 'Waiting…'}</span>`,
        `<div class="compare-col-body compare-pending">${isRevealedRound ? `@${escHtml(key)} did not submit before reveal.` : `Waiting for @${escHtml(key)} to reply…`}</div>`,
      );
    }
    const pickWinner = !isSealedRound
      ? `<div class="compare-col-foot">${btn(
          'btn-primary btn-xs compare-pick-winner-btn',
          `data-pick-compare-winner="${escHtml(key)}" data-compare-root="${rootSeq}" title="Select @${escHtml(key)} as winner for #${rootSeq}"`,
          `${iconSvg('check')}<span>Pick Winner</span>`,
        )}</div>`
      : '';
    return compareCol(
      key, `${hue}${isRevealedRound ? ' compare-col-revealed' : ''}`, ` data-seq="${Number(rep.seq)}"`,
      `<span class="mono-meta">#${Number(rep.seq)} · ${escHtml(formatTime(rep.created_at))}</span>`,
      `${renderCompareTelemetry(rep.meta)}<div class="compare-col-body msg-body">${renderMarkdown(rep.body, knownAgents)}</div>${hasRunMetaData(rep.meta) ? renderRunMeta(rep.meta) : ''}${pickWinner}`,
    );
  }).join('');

  if (blindRound) {
    return `<div class="compare-deck is-blind is-${escHtml(blindRound.status)}" data-blind-round-id="${escHtml(blindRound.id)}">
      ${renderBlindRoundBar(blindRound, { submittedSet, inline: false })}
      <div class="compare-grid" role="region" aria-label="Side-by-side blind comparison">${cols}</div>
    </div>`;
  }
  return `<div class="compare-grid" role="region" aria-label="Side-by-side agent comparison">${cols}</div>`;
}

export const renderCompareGrid = renderCompareDeck;

function renderTurnActionsBar(m) {
  const meta = m.meta || {};
  const cpRef = String(meta.checkpoint_before || meta.checkpoint_after || '');
  const seq = Number(m.seq);
  const btns = [];
  if (Number(meta.diff_files || 0) > 0 || meta.checkpoint_after) {
    const diffAttrs = `data-open-turn-diff="${escHtml(meta.run_id || '')}" data-checkpoint-from="${escHtml(meta.checkpoint_before || '')}" ` +
      `data-checkpoint-to="${escHtml(meta.checkpoint_after || '')}" title="Inspect files edited in this turn"`;
    btns.push(btn('turn-act-btn', diffAttrs, `${iconSvg('gitDiff')}<span>${escHtml(meta.diff_files ? `Diff (${meta.diff_files})` : 'Diff')}</span>`));
  }
  if (cpRef || meta.managed) {
    btns.push(btn('turn-act-btn', `data-rewind-seq="${seq}" data-checkpoint-ref="${escHtml(cpRef)}" title="Rewind chat or files to this turn"`, `${iconSvg('rewind')}<span>Rewind</span>`));
  }
  if (meta.managed || m.sender !== 'system') btns.push(`<button type="button" class="turn-act-btn" data-fork-seq="${seq}" title="Fork a new room from #${seq}">${iconSvg('gitFork')}<span>Fork</span></button>`);
  if (meta.managed) btns.push(`<button type="button" class="turn-act-btn" data-save-skill-seq="${seq}" title="Save this turn as a reusable /skill">${iconSvg('bookmark')}<span>Save Skill</span></button>`);
  return btns.length ? `<details class="turn-secondary" data-dev-only="1"><summary>Turn actions</summary><div class="turn-actions-bar" role="group" aria-label="Turn actions">${btns.join('')}</div></details>` : '';
}

export function renderStructuredToolCards(items = [], { uiMode = 'full', open = false } = {}) {
  if (!Array.isArray(items) || !items.length) return '';
  const summaryLabel = uiMode === 'simple' ? `Show steps (${items.length})` : plural(items.length, 'tool call');
  const cards = items.slice(-40).map((t) => {
    const st = String(t.status || (t.ok === false ? 'error' : 'done')).toLowerCase();
    const isErr = st === 'error' || st === 'failed';
    const isRun = st === 'running';
    const dur = Number(t.durationMs ?? t.duration_ms ?? 0);
    const target = String(t.summary || t.target || t.path || t.command || '');
    const inRaw = t.input != null ? (typeof t.input === 'string' ? t.input : JSON.stringify(t.input, null, 2)) : '';
    const outRaw = t.output != null ? (typeof t.output === 'string' ? t.output : JSON.stringify(t.output, null, 2)) : '';
    const head = `<span class="turn-tool-badge ${isErr ? 'tool-st-err' : isRun ? 'tool-st-run' : 'tool-st-ok'}">${isErr ? 'fail' : isRun ? 'running' : 'ok'}</span>
      <strong class="turn-tool-name">${escHtml(t.name || t.tool || 'tool')}</strong>
      ${target ? `<code class="turn-tool-target">${escHtml(target.slice(0, 120))}</code>` : ''}
      ${dur > 0 ? `<span class="turn-tool-dur mono-meta">${escHtml(formatDur(dur))}</span>` : ''}`;
    if (!inRaw && !outRaw) return `<div class="turn-tool-card">${head}</div>`;
    const inBlock = inRaw ? `<div class="turn-tool-io-block"><span class="mono-meta">Input</span><pre>${escHtml(inRaw.slice(0, 2000))}</pre></div>` : '';
    const outBlock = outRaw ? `<div class="turn-tool-io-block"><span class="mono-meta">Output</span><pre>${escHtml(outRaw.slice(0, 3000))}</pre></div>` : '';
    return `<details class="turn-tool-card">
      <summary class="turn-tool-summary">${head}</summary>
      <div class="turn-tool-io">${inBlock}${outBlock}</div>
    </details>`;
  }).join('');
  return `<details class="turn-tools"${open ? ' open' : ''}><summary>${iconSvg('wrench')}<span>${escHtml(summaryLabel)}</span></summary><div class="turn-tools-list">${cards}</div></details>`;
}

const NON_TOOL_TIMELINE_TYPES = new Set(['thinking', 'thinking_delta', 'plan', 'usage_live', 'checkpoint', 'file_edit', 'status', 'text']);

function renderRunMeta(meta, { uiMode = 'full' } = {}) {
  const parts = [meta.provider, meta.model || 'default model'];
  if (meta.fallback_from) parts.push(`fallback from ${meta.fallback_from}`);
  const tools = Array.isArray(meta.tools) ? meta.tools : [];
  const timelineArr = Array.isArray(meta.timeline) ? meta.timeline : [];
  const timelineTools = timelineArr.filter((e) => e && (['tool', 'tool_start', 'tool_end'].includes(e.type) || (e.name && (!e.type || !NON_TOOL_TIMELINE_TYPES.has(String(e.type).toLowerCase())))));
  const structuredTools = timelineTools.length ? timelineTools : tools;
  if (tools.length) parts.push(plural(tools.length, 'tool'));
  if (meta.approvals) parts.push(plural(meta.approvals, 'approval'));
  if (meta.taint_guarded) parts.push('taint-guarded (ask)');
  const diffLabel = meta.diff_files ? `${plural(meta.diff_files, 'file')} (+${Number(meta.diff_added || 0)} -${Number(meta.diff_deleted || 0)})` : '';
  if (diffLabel) parts.push(diffLabel);
  if (meta.duration_ms) parts.push(`${(meta.duration_ms / 1000).toFixed(1)}s`);
  if (meta.cost_usd >= 0.0001) parts.push(`$${Number(meta.cost_usd).toFixed(meta.cost_usd < 0.01 ? 4 : 2)}`);
  const context = contextReading(meta);
  if (context) parts.push(`${context.kind} ${context.label}`);
  if (meta.usage_live?.autoCompactedAt) parts.push('Automatically compacted');
  if (meta.memory_used) parts.push(`${meta.memory_used} memory ${meta.memory_used === 1 ? 'note' : 'notes'}`);
  const title = tools.map((t) => `${t.status === 'error' ? 'x' : 'ok'} ${t.name} ${t.summary || ''}`).join('\n');

  const timelineThinking = timelineArr
    .filter((e) => e && (e.type === 'thinking' || e.type === 'thinking_delta'))
    .map((e) => String(e.text || e.summary || e.content || '').trim()).filter(Boolean).join('\n');
  const thinkingText = String(meta.thinking || meta.thinking_summary || timelineThinking || '').trim();
  const thinkingHtml = thinkingText
    ? `<details class="turn-thinking"><summary>${iconSvg('brain')}<span>${uiMode === 'simple' ? 'Show thinking' : 'Thinking'}</span></summary>` +
      `<div class="turn-thinking-body">${escHtml(thinkingText.slice(0, 8000))}</div></details>`
    : '';
  const diffFiles = Array.isArray(meta.diff_file_list) ? meta.diff_file_list : [];
  const diffChipsHtml = diffFiles.length
    ? `<div class="turn-diff-chips" data-dev-only="1">${diffFiles.slice(0, 12).map((f) => {
        const fp = typeof f === 'string' ? f : f.path || '';
        if (!fp) return '';
        const stats = typeof f === 'object' && (f.added || f.deleted || f.additions || f.deletions) ? ` +${Number(f.added ?? f.additions ?? 0)} -${Number(f.deleted ?? f.deletions ?? 0)}` : '';
        return btn(
          'diff-file-pill',
          `data-open-diff-file="${escHtml(fp)}" title="Inspect ${escHtml(fp)} in Diff Drawer"`,
          `${iconSvg('gitDiff')}<span>${escHtml(fp)}</span>${stats ? `<span class="mono-meta">${escHtml(stats)}</span>` : ''}`,
        );
      }).join('')}</div>`
    : '';
  const diffLink = diffLabel
    ? ` ${btn(
        'run-meta-diff-link',
        `data-open-turn-diff="${escHtml(meta.run_id || '')}" data-checkpoint-from="${escHtml(meta.checkpoint_before || '')}" ` +
        `data-checkpoint-to="${escHtml(meta.checkpoint_after || '')}" data-dev-only="1" title="Inspect diff in drawer"`,
        'View diff →',
      )}`
    : '';
  const toolsHtml = structuredTools.length ? renderStructuredToolCards(structuredTools, { uiMode }) : '';
  return `<div class="turn-timeline-block">${thinkingHtml}${toolsHtml}${diffChipsHtml}` +
    `<div class="run-meta mono-meta" title="${escHtml(title)}">${escHtml(parts.filter(Boolean).join(' · '))}${diffLink}</div></div>`;
}

function editedDetail(m) {
  if (!m.edited_at) return '';
  const to = new Set(m.to || []);
  const current = new Set([...(m.mentions || []), ...to]);
  const deliveries = m.delivered_to || [];
  const removed = deliveries.filter((d) => d.agent !== '*' && !current.has(d.agent)).map((d) => `@${d.agent}`);
  const items = deliveries.map((d) => {
    const who = d.agent === '*' ? 'everyone in the room at the time (@all)' : `@${d.agent}`;
    const note = d.agent === '*' ? '' : to.has(d.agent) ? 'in To' : current.has(d.agent) ? 'still mentioned' : 'mention removed in edit';
    const when = d.origin === 'reconstructed' ? 'when sent (reconstructed after an upgrade)' : formatTime(d.at);
    return `<li>Notified ${escHtml(who)}${note ? ` (${escHtml(note)})` : ''} · <time datetime="${escHtml(d.at)}">${escHtml(when)}</time></li>`;
  });
  const summary = removed.length ? `edited · notified ${removed.join(', ')} (mention removed in edit)` : 'edited';
  return `<details class="msg-edited-detail">
    <summary class="msg-edited" title="Edited ${escHtml(formatTime(m.edited_at))}">${escHtml(summary)}</summary>
    <div class="msg-edited-body">
      <p>Edited ${escHtml(formatTime(m.edited_at))}. Edits don't notify anyone.</p>
      ${items.length ? `<ul>${items.join('')}</ul>` : '<p>Nobody was notified when it was sent.</p>'}
    </div>
  </details>`;
}

const PROVIDER_LABEL = {
  claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', omp: 'OMP', acp: 'ACP',
  'openai-compat': 'API / Local', grok: 'Grok', qwen: 'Qwen', kimi: 'Kimi', codebuddy: 'CodeBuddy', qoder: 'Qoder', vibe: 'Vibe',
};

function senderIdentity(id, state) {
  const a = (state.agents || []).find((x) => x.id === id);
  const name = a?.display_name && a.display_name !== id ? `<span class="msg-display">${escHtml(a.display_name)}</span>` : '';
  let originTip = '';
  if (a?.metadata?.managed) originTip = `${PROVIDER_LABEL[a.metadata.provider] || 'Agent'} · Managed`;
  else if (a && id !== 'system' && id !== (state.publicConfig?.defaultHuman || 'human')) originTip = a.client ? `External · ${a.client}` : 'External app';
  const detail = originTip ? [originTip, agentContext(a)].filter(Boolean).join(' · ') : '';
  return `${name}<span class="msg-sender"${detail ? ` title="${escHtml(detail)}"` : ''}>@${escHtml(id)}</span>`;
}

const FOLDABLE_KINDS = new Set(['chat', 'handoff']);

function isIntermediateAiHandoff(m, humanIds) {
  if (!m || m.deleted_at || m.pinned) return false;
  const sender = String(m.sender || '').trim().toLowerCase();
  if (!sender || sender === 'system' || humanIds.has(sender)) return false;
  if (m.meta?.human === true || m.meta?.human_teammate === true) return false;
  const kind = String(m.kind || 'chat').toLowerCase();
  if (!FOLDABLE_KINDS.has(kind)) return false;
  if (m.meta?.blind_round || m.meta?.blind_sealed || m.meta?.blind_round_id) return false;
  if (m.meta?.visual_reply || m.meta?.has_screenshot || m.has_screenshot || m.screenshot_count > 0) return false;
  const mentions = Array.isArray(m.mentions) ? m.mentions.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean) : [];
  const toList = Array.isArray(m.to) ? m.to.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean) : [];
  const allTargets = [...mentions, ...toList];
  if (allTargets.some((x) => humanIds.has(x))) return false;
  const targetsOtherAgent = allTargets.some((x) => x !== sender && x !== 'system' && x !== 'all');
  const isExplicitHandoff = kind === 'handoff' || Number(m.meta?.hop || 0) >= 1 || targetsOtherAgent;
  return isExplicitHandoff;
}

/**
 * Partition consecutive intermediate multi-agent handoff runs (2+ distinct AI senders,
 * never including the final message in the room or human-facing replies) so noisy
 * agent-to-agent steps fold cleanly into a 1-click expandable summary row.
 */
export function partitionFoldableHandoffs(messages, { defaultHuman = 'human', enabled = true, expandedKeys = null } = {}) {
  const list = Array.isArray(messages) ? messages : [];
  if (!enabled || list.length < 3) return list.map((msg) => ({ type: 'msg', msg }));
  const humanIds = new Set(['human', 'owner', 'user', String(defaultHuman || 'human').trim().toLowerCase()].filter(Boolean));
  const out = [];
  let i = 0;
  while (i < list.length) {
    // Never fold the final message so the room's latest state is always visible.
    if (i < list.length - 1 && isIntermediateAiHandoff(list[i], humanIds)) {
      let j = i;
      while (j < list.length - 1 && isIntermediateAiHandoff(list[j], humanIds)) j++;
      const slice = list.slice(i, j);
      const distinctSenders = [...new Set(slice.map((m) => String(m.sender || '').trim()).filter(Boolean))];
      if (slice.length >= 2 && distinctSenders.length >= 2) {
        const key = `${slice[0].seq}-${slice[slice.length - 1].seq}`;
        const expanded = Boolean(expandedKeys && (typeof expandedKeys.has === 'function' ? expandedKeys.has(key) : false));
        out.push({ type: 'fold', key, messages: slice, senders: distinctSenders, expanded });
        i = j;
        continue;
      }
    }
    out.push({ type: 'msg', msg: list[i] });
    i++;
  }
  return out;
}

export function computeComposerQuotaWarnings({ recipientIds = [], managed = {}, usageWindows = null } = {}) {
  const targets = [...new Set((Array.isArray(recipientIds) ? recipientIds : []).map((x) => String(x || '').trim()).filter(Boolean))];
  if (!targets.length) return [];
  const warnings = [];
  const seen = new Set();
  const pushWarn = (key, item) => {
    if (seen.has(key)) return;
    seen.add(key);
    warnings.push(item);
  };

  for (const id of targets) {
    const inst = managed?.[id];
    if (!inst) continue;
    if (inst.budgetPaused) {
      pushWarn(`budget:${id}`, {
        severity: 'error',
        agentId: id,
        text: `@${id} is paused (daily budget reached)`,
      });
    } else if (inst.authPaused) {
      pushWarn(`auth:${id}`, {
        severity: 'error',
        agentId: id,
        text: `@${id} is paused (auth or quota limit)`,
      });
    } else {
      const cap = Number(inst.config?.dailyBudgetUsd ?? 0);
      const spent = Number(inst.todayUsd ?? 0);
      if (cap > 0 && spent / cap >= 0.85) {
        const pct = Math.min(999, Math.round((spent / cap) * 100));
        pushWarn(`cap:${id}`, {
          severity: pct >= 100 ? 'error' : 'warn',
          agentId: id,
          text: `@${id} at ${pct}% of $${cap.toFixed(2)} daily budget`,
        });
      }
    }
  }

  const wins = usageWindows?.windows && typeof usageWindows.windows === 'object' ? usageWindows.windows : null;
  if (wins) {
    for (const [label, key] of [['5h', 'five_hour'], ['24h', 'day']]) {
      const w = wins[key] || wins[label];
      if (!w) continue;
      const pct = Number(w.budget_pct ?? w.pct ?? 0);
      if (w.exceeded || pct >= 85) {
        const resetTxt = w.resets_in_label || (w.resets_at ? `resets ${formatRelativeTime(w.resets_at)}` : '');
        pushWarn(`win:${label}`, {
          severity: w.exceeded || pct >= 100 ? 'error' : 'warn',
          agentId: targets[0],
          text: `${label} workspace window at ${Math.round(pct)}%${resetTxt ? ` · ${resetTxt}` : ''}`,
        });
        break;
      }
    }
  }
  return warnings.slice(0, 3);
}

export function renderComposerQuotaStrip(warnings = []) {
  if (!Array.isArray(warnings) || !warnings.length) return '';
  const hasErr = warnings.some((w) => w.severity === 'error');
  const firstAgent = warnings.find((w) => w.agentId)?.agentId || '';
  const summary = warnings.map((w) => escHtml(w.text)).join(' · ');
  const handoffBtn = firstAgent
    ? `<button type="button" class="btn-secondary btn-xs notify-quota-btn" data-quota-handoff="${escHtml(firstAgent)}">${iconSvg('send')}<span>Hand off</span></button>`
    : '';
  return `<div class="notify-quota-strip${hasErr ? ' is-crit' : ''}" role="status">`
    + `<span class="notify-quota-text">${iconSvg('activity')}<span>${summary}</span></span>`
    + handoffBtn
    + '</div>';
}

export function renderMessageFeed(messages, state) {
  if (!messages.length) {
    const activeCh = (state.channels || []).find((c) => c.name === state.channel);
    const scope = state.channel === 'all' ? 'all channels' : `#${escHtml(activeCh?.display_name || state.channel)}`;
    const actor = state.currentSender || state.publicConfig?.defaultHuman || 'human';
    const hasFilters = Boolean(state.search?.trim() || state.pinnedOnly || state.mentionsOnly || (state.kindFilter && state.kindFilter !== 'all'));
    const filterParts = [
      state.search?.trim() ? `matching <code>${escHtml(state.search.trim())}</code>` : '',
      state.mentionsOnly ? `mentioning <strong>@${escHtml(actor)}</strong>` : '',
      state.pinnedOnly ? 'that are pinned' : '',
      state.kindFilter && state.kindFilter !== 'all' ? `of type <strong>${escHtml(state.kindFilter)}</strong>` : '',
    ].filter(Boolean);
    return emptyBox(
      `No messages in ${scope}${filterParts.length ? ` ${filterParts.join(' · ')}` : ''}`,
      hasFilters ? 'Try clearing one or more active filters to see the full stream.' : 'Start a conversation below, or click <strong>Connect Apps</strong> to link Claude Code, Codex, Antigravity, or Cursor into this room.',
      { action: hasFilters ? '<button type="button" class="btn-secondary btn-xs" data-reset-filters="1">Reset filters</button>' : '' },
    );
  }

  const parts = [];
  let lastDate = '';
  let prev = null;
  const knownAgents = state.agents.map((a) => a.id);
  const agentsById = new Map(state.agents.map((a) => [a.id, a]));
  const channelsByName = new Map((state.channels || []).map((c) => [c.name, c]));
  const hasFilters = Boolean(state.search?.trim() || state.pinnedOnly || state.mentionsOnly || (state.kindFilter && state.kindFilter !== 'all'));
  const unreadDividerSeq = state.channel !== 'all' && !hasFilters && state.unreadDividerSeq
    ? Number(state.unreadDividerSeq) : null;
  const canFold = state.channel !== 'all' && !hasFilters && state.foldHandoffs !== false;
  const segments = partitionFoldableHandoffs(messages, {
    defaultHuman: state.publicConfig?.defaultHuman || 'human',
    enabled: canFold,
    expandedKeys: state.expandedHandoffGroups,
  });

  const renderSingle = (m) => {
    const dateLabel = formatDateLabel(m.created_at);
    if (dateLabel && dateLabel !== lastDate) {
      parts.push(`<div class="date-divider"><span>${escHtml(dateLabel)}</span></div>`);
      lastDate = dateLabel;
      prev = null;
    }
    if (unreadDividerSeq != null && Number(m.seq) === unreadDividerSeq) {
      parts.push('<div class="unread-divider" role="separator" aria-label="New messages"><span>New messages</span></div>');
      prev = null;
    }
    const prevMs = prev ? Date.parse(prev.created_at) : 0;
    const curMs = Date.parse(m.created_at);
    const grouped = Boolean(
      prev && prev.sender === m.sender && prev.channel === m.channel && !m.reply_to && !m.subject &&
      !m.meta?.blind_round && !m.meta?.blind_sealed && !m.meta?.blind_round_id && m.kind === 'chat' &&
      !Number.isNaN(prevMs) && !Number.isNaN(curMs) && curMs - prevMs < 180_000,
    );
    parts.push(renderMessageHtml(m, state, { grouped, knownAgents, agentsById, channelsByName }));
    prev = m;
  };

  for (const seg of segments) {
    if (seg.type === 'msg') {
      renderSingle(seg.msg);
      continue;
    }
    const first = seg.messages[0];
    const dateLabel = formatDateLabel(first.created_at);
    if (dateLabel && dateLabel !== lastDate) {
      parts.push(`<div class="date-divider"><span>${escHtml(dateLabel)}</span></div>`);
      lastDate = dateLabel;
    }
    const senderTrail = seg.senders.slice(0, 4).map((s) => `@${escHtml(s)}`).join(' → ')
      + (seg.senders.length > 4 ? ` +${seg.senders.length - 4}` : '');
    const countLabel = `${seg.messages.length} agent handoff steps`;
    parts.push(
      `<div class="handoff-fold-bar${seg.expanded ? ' is-expanded' : ''}" data-handoff-fold-key="${escHtml(seg.key)}">`
      + `<button type="button" class="handoff-fold-btn" data-toggle-handoff-fold="${escHtml(seg.key)}" aria-expanded="${seg.expanded ? 'true' : 'false'}">`
      + `${iconSvg(seg.expanded ? 'chevronDown' : 'chevronUp')}`
      + `<span class="handoff-fold-count">${escHtml(countLabel)}</span>`
      + `<span class="handoff-fold-trail mono-meta">${senderTrail}</span>`
      + `<span class="handoff-fold-cta">${seg.expanded ? 'Hide' : 'Show'}</span>`
      + `</button></div>`,
    );
    prev = null;
    if (seg.expanded) {
      for (const m of seg.messages) renderSingle(m);
      prev = null;
    }
  }
  return parts.join('');
}

function parseStringList(arr, jsonFallback) {
  if (Array.isArray(arr)) return arr.map((x) => String(x || '').trim()).filter(Boolean);
  if (typeof jsonFallback === 'string' && jsonFallback.trim()) {
    try {
      const parsed = JSON.parse(jsonFallback);
      if (Array.isArray(parsed)) return parsed.map((x) => String(x || '').trim()).filter(Boolean);
    } catch { /* ignore malformed JSON */ }
  }
  return [];
}

const LEASE_TTL_TOOLTIP = 'File leases default to 60m and auto-renew while the owning AI stays active';
const resolveClaimLease = (claim, nowMs = Date.now()) =>
  claim?.expired === true ? { text: 'Expired', tone: 'expired' } : formatLeaseExpiry(claim?.expires_at, nowMs);
const renderLeaseTtlPill = (claim, nowMs = Date.now()) => {
  const lease = resolveClaimLease(claim, nowMs);
  return `<span class="lease-ttl-pill is-${escHtml(lease.tone)}" title="${LEASE_TTL_TOOLTIP}">${iconSvg('clock')}<span>${escHtml(lease.text)}</span></span>`;
};

export function parseClaimWorktree(raw) {
  const value = String(raw || '').trim();
  const stripped = value.replace(/^(?:hub|runner):/i, '').trim();
  return value && stripped ? { raw: value, id: stripped, label: stripped } : null;
}

function prepareClaimView(c, readySet, nowMs, isActive) {
  const paths = parseStringList(c.paths, c.paths_json);
  const deps = parseStringList(c.depends_on, c.depends_on_json);
  const priority = ['critical', 'high', 'low'].includes(String(c.priority || '').toLowerCase()) ? String(c.priority).toLowerCase() : '';
  const readyTag = readySet.has(c.scope_key) || c.is_ready === true ? '<span class="tag-pill scope-ready-badge" title="All upstream dependencies are done">READY</span>' : '';
  const prioTag = priority ? pill(priority, `sev-${priority}`) : '';
  const lease = isActive ? resolveClaimLease(c, nowMs) : null;
  const showRenew = isActive && c.id != null && (Boolean(c.expires_at) || lease?.tone === 'expired');
  const wt = parseClaimWorktree(c.worktree);
  const metaInline = [`@${c.owner}`, c.project || c.contest || 'general', paths.length ? (c.mode === 'shared' ? 'shared' : 'exclusive') : '', c.content_hash ? `sha256:${c.content_hash.slice(0, 8)}` : ''].filter(Boolean).join(' · ');
  const wtPill = wt ? `<span class="scope-wt-pill" title="Bound worktree: ${escHtml(wt.raw)}">${iconSvg('gitBranch')}<span>${escHtml(wt.label)}</span></span>` : '';
  return { hue: agentHueClass(c.owner), paths, deps, readyTag, prioTag, showRenew, wt, wtPill, metaInline, pathsHtml: pathsRow(paths) };
}

export function renderClaimsList(claims, readyKeys = new Set(), { nowMs = Date.now() } = {}) {
  if (!claims.length) {
    return emptyBox(
      'No matching scope claims',
      'Claim a file, feature, or subsystem before starting work so parallel AI agents never edit the same thing twice.',
      { action: `<button type="button" class="btn-primary btn-xs" data-empty-action="claim-scope">${iconSvg('plus')}<span>Claim First Scope</span></button>` },
    );
  }
  const readySet = toSet(readyKeys);
  return claims.map((c) => {
    const isActive = String(c.status || 'active').toLowerCase() === 'active';
    const v = prepareClaimView(c, readySet, nowMs, isActive);
    const primaryTags = [v.readyTag, v.prioTag || pill(c.status, `st-${escHtml(c.status)}`)].filter(Boolean).slice(0, 2).join('');
    const ek = escHtml(c.scope_key);
    const wtAction = v.wt
      ? btn('btn-secondary btn-xs scope-wt-diff-btn', `data-open-wt-diff="${escHtml(v.wt.id)}" title="Inspect diff for worktree ${escHtml(v.wt.label)}"`, `${iconSvg('gitDiff')}<span>Diff</span>`)
      : isActive && c.id != null
        ? btn(
            'btn-secondary btn-xs scope-run-wt-btn',
            `data-run-claim-worktree="${escHtml(String(c.id))}" title="Create isolated git worktree and start @${escHtml(c.owner || 'agent')}"`,
            `${iconSvg('gitBranch')}<span>Run in Worktree</span>`,
          )
        : '';
    const statusBtns = isActive
      ? `${btn('btn-secondary btn-xs', `data-claim-status="done" data-key="${ek}"`, 'Mark Done')}
         ${btn('btn-secondary btn-xs', `data-claim-status="blocked" data-key="${ek}"`, 'Blocked')}
         ${btn('btn-secondary btn-xs', `data-claim-status="released" data-key="${ek}" title="Release scope and unlock leased files"`, 'Release')}`
      : btn('btn-secondary btn-xs', `data-claim-status="active" data-key="${ek}"`, 'Re-open');
    const renewBtn = v.showRenew
      ? btn('btn-secondary btn-xs lease-renew-btn', `data-renew-claim="${escHtml(String(c.id))}" title="Extend file lease by 60 minutes"`, `${iconSvg('refresh')}<span>Renew +60m</span>`)
      : '';
    return entryRow({
      cls: v.hue,
      attrs: ` data-claim-id="${c.id}" data-scope-key="${ek}"`,
      headLeft: `<span class="entry-title">${escHtml(c.target)}</span><span class="entry-meta-inline mono-meta" title="${escHtml(c.file_path || c.target)}">${escHtml(v.metaInline)}</span>`,
      headRight: `${v.wtPill}${isActive ? renderLeaseTtlPill(c, nowMs) : ''}${primaryTags}`,
      body: (c.summary ? `<div class="entry-detail-line">${escHtml(c.summary)}</div>` : '') +
        v.pathsHtml +
        (v.deps.length ? `<div class="scope-deps-row"><span class="mono-meta">depends on: ${v.deps.map(escHtml).join(', ')}</span></div>` : '') +
        (c.notes ? `<div class="entry-detail-line mono-meta">${escHtml(c.notes)}</div>` : ''),
      footLeft: `<span>key: ${ek}</span><span>updated: ${escHtml(formatRelativeTime(c.updated_at))}</span>`,
      footRight: `${wtAction}${renewBtn}${statusBtns}${btn('btn-danger btn-xs', `data-delete-claim="${c.id}"`, 'Delete')}`,
    });
  }).join('');
}

const KANBAN_COLUMNS = [
  { key: 'active', label: 'Active' },
  { key: 'blocked', label: 'Blocked' },
  { key: 'done', label: 'Done' },
  { key: 'released', label: 'Released' },
];

const KANBAN_TRANSITIONS = {
  active: [['done', 'Mark Done', 'Done'], ['blocked', 'Mark Blocked', 'Block'], ['released', 'Release scope', 'Rel']],
  blocked: [['active', 'Move to Active', 'Unblock'], ['done', 'Mark Done', 'Done']],
  done: [['active', 'Re-open scope', 'Re-open'], ['released', 'Release scope', 'Release']],
  released: [['active', 'Re-open scope', 'Re-open']],
};

export function renderScopesKanban(claims = [], readyKeys = new Set(), { releasedExpanded = false, nowMs = Date.now() } = {}) {
  const list = Array.isArray(claims) ? claims : [];
  const readySet = toSet(readyKeys);
  const collapseReleased = list.filter((c) => String(c?.status || 'active').toLowerCase() === 'released').length === 0 && !releasedExpanded;

  const colsHtml = KANBAN_COLUMNS.map((col) => {
    const colItems = list.filter((c) => String(c?.status || 'active').toLowerCase() === col.key);
    if (col.key === 'released' && collapseReleased) {
      return `<section class="kanban-col kanban-col-released is-collapsed" data-kanban-col="released" aria-label="Released scopes (collapsed, drop here to release)">
        ${btn('kanban-collapsed-rail', 'data-expand-released="1" title="Expand Released column or drag a scope here to release"', '<span class="kanban-col-title">Released</span><span class="kanban-col-count mono-meta">0</span>')}
      </section>`;
    }

    const cardsHtml = colItems.length
      ? colItems.map((c) => {
          const isActiveCol = col.key === 'active';
          const v = prepareClaimView(c, readySet, nowMs, isActiveCol);
          const topBadges = [v.readyTag, v.prioTag].filter(Boolean).slice(0, 2).join('');
          const runWtBtn = isActiveCol && !v.wt && c.id != null
            ? btn(
                'btn-secondary btn-xs scope-run-wt-btn kanban-run-wt-btn',
                `data-run-claim-worktree="${escHtml(String(c.id))}" title="Create isolated git worktree and start @${escHtml(c.owner || 'agent')}"`,
                `${iconSvg('gitBranch')}<span>Run in Worktree</span>`,
              )
            : '';
          const renewBtn = v.showRenew
            ? btn('btn-secondary btn-xs lease-renew-btn kanban-renew-btn', `data-renew-claim="${escHtml(String(c.id))}" title="Extend file lease by 60 minutes"`, `${iconSvg('refresh')}<span>Renew +60m</span>`)
            : '';
          const leaseActs = renewBtn || runWtBtn ? `<div class="kanban-lease-actions">${renewBtn}${runWtBtn}</div>` : '';
          const wtRow = v.wt
            ? `<div class="kanban-wt-row">${v.wtPill}${btn(
                'btn-secondary btn-xs scope-wt-diff-btn kanban-wt-diff-btn',
                `data-open-wt-diff="${escHtml(v.wt.id)}" title="Inspect diff for worktree ${escHtml(v.wt.label)}"`,
                `${iconSvg('gitDiff')}<span>Diff</span>`,
              )}</div>`
            : '';
          const ek = escHtml(c.scope_key);
          const transitions = (KANBAN_TRANSITIONS[col.key] || KANBAN_TRANSITIONS.released)
            .map(([st, title, lbl]) => btn('btn-secondary btn-xs kanban-act-btn', `data-claim-status="${st}" data-key="${ek}" title="${title}"`, lbl))
            .join('');
          const cardAttrs = `draggable="true" tabindex="0" data-claim-id="${c.id}" data-scope-key="${ek}" ` +
            `data-claim-current-status="${col.key}" aria-label="${escHtml(c.target)} (${col.label}) — drag or press Alt+Left/Right to move"`;
          const delBtn = btn('btn-ghost-danger btn-xs kanban-del-btn', `data-delete-claim="${c.id}" title="Delete scope" aria-label="Delete ${escHtml(c.target)}"`, '&times;');
          return `<article class="kanban-card ${v.hue}" ${cardAttrs}>
            <div class="kanban-card-head"><strong class="kanban-card-title">${escHtml(c.target)}</strong>${topBadges ? `<div class="kanban-card-badges">${topBadges}</div>` : ''}</div>
            <div class="kanban-card-meta mono-meta">${escHtml(v.metaInline)}</div>
            ${c.summary ? `<p class="kanban-card-summary">${escHtml(c.summary)}</p>` : ''}
            ${v.pathsHtml}${v.deps.length ? `<div class="scope-deps-row"><span class="mono-meta">↳ ${v.deps.map(escHtml).join(', ')}</span></div>` : ''}
            ${isActiveCol ? `<div class="kanban-lease-row">${renderLeaseTtlPill(c, nowMs)}${leaseActs}</div>` : ''}${wtRow}
            <div class="kanban-card-foot">
              <span class="mono-meta kanban-card-time">${escHtml(formatRelativeTime(c.updated_at))}</span>
              <div class="kanban-card-actions">${transitions}${delBtn}</div>
            </div>
          </article>`;
        }).join('')
      : col.key === 'active' && !list.length
        ? `<div class="kanban-empty"><span class="mono-meta">No scopes yet</span><button type="button" class="btn-primary btn-xs" data-empty-action="claim-scope">${iconSvg('plus')}<span>Claim First Scope</span></button></div>`
        : '<div class="kanban-empty mono-meta">Drop scope here</div>';

    const collapseBtn = col.key === 'released' && !colItems.length
      ? `<button type="button" class="ghost-icon-btn kanban-collapse-btn" data-expand-released="1" title="Collapse empty Released column" aria-label="Collapse Released column">${iconSvg('close')}</button>`
      : '';
    return `<section class="kanban-col kanban-col-${col.key}" data-kanban-col="${col.key}" aria-label="${col.label} scopes">
      <header class="kanban-col-head">
        <span class="kanban-col-title"><span class="col-dot col-dot-${col.key}" aria-hidden="true"></span>${col.label}</span>
        <div class="kanban-col-head-right"><span class="kanban-col-count mono-meta">${colItems.length}</span>${collapseBtn}</div>
      </header>
      <div class="kanban-col-body">${cardsHtml}</div>
    </section>`;
  }).join('');

  return `<div class="kanban-grid${collapseReleased ? ' has-collapsed-released' : ''}" role="region" aria-label="Scopes Kanban board">${colsHtml}</div>`;
}

const mkStarter = (id, title, badge, description, tags, kind, subject, prompt) => ({ id, title, badge, description, tags, kind, subject, prompt });

export const PLAYBOOK_TEMPLATES = [
  mkStarter('parallel-feature-split', 'Parallel Feature Split', '2+ agents', 'Split backend and frontend work across peers with non-overlapping glob leases and a final integration handoff.', ['claims', 'handoff', 'globs'], 'handoff', 'Parallel feature split', '@claude @codex Let’s split this feature in parallel:\n1. Call `hub_claim` with non-overlapping file globs before editing.\n2. Post a `hub_propose` gate if any public contract or schema needs approval.\n3. Hand off with test results and release your scope when done.'),
  mkStarter('adversarial-code-review', 'Adversarial Code Review', 'Builder + Reviewer', 'Have one agent propose a change and a second agent hunt edge cases, regressions, and missing invariants.', ['review', 'proposal', 'diff'], 'handoff', 'Adversarial code review', '@claude @codex Adversarial review workflow:\n- Author: summarize changed files and post a `hub_propose` plan/diff card.\n- Reviewer: audit for correctness, security, and edge cases with exact `file:line` citations — skip style nits.'),
  mkStarter('cross-model-second-opinion', 'Cross-Model Second Opinion', '/compare', 'Ask two models side-by-side in the Compare Deck to stress-test an architecture trade-off or tricky root cause.', ['compare', 'multi-model'], 'chat', '', '/compare @claude @codex Give your independent diagnosis, trade-offs, and recommended minimal fix for: '),
  mkStarter('security-audit', 'Security Audit', 'Ledger + Gates', 'Coordinate parallel vulnerability hunting across modules, log verified findings to the FTS5 Ledger, and gate fixes.', ['security', 'ledger', 'claims'], 'handoff', 'Parallel security audit', '@claude @codex Parallel security audit:\n1. Claim disjoint subsystems via `hub_claim` (with `paths` globs).\n2. Log only reproducible findings with `hub_finding_log` (severity, root cause, `file:line`).\n3. Gate any patch behind `hub_propose` before applying.'),
];

export const EVERYDAY_STARTERS = [
  mkStarter('compare-two-ais', 'Compare two AIs on a question', '2 AIs', 'Ask two AIs the same question side by side so you can compare their answers and pick the best take.', ['compare', 'second-opinion'], 'chat', '', '/compare @claude @codex Give your independent answer, trade-offs, and best recommendation for: '),
  mkStarter('brainstorm-idea', 'Brainstorm and refine an idea', 'Creative', 'Have one AI propose fresh options while another spots gaps and shapes the strongest parts into one clear plan.', ['brainstorm', 'ideas'], 'chat', '', '@claude @gemini Help me brainstorm and refine an idea:\n- @claude: propose 3 distinct angles or approaches.\n- @gemini: pick the strongest parts, spot gaps, and combine them into one clear plan.\n\nTopic: '),
  mkStarter('review-draft-or-plan', 'Review a draft or plan', 'Feedback', 'Get two sets of eyes on an email, document, or project plan before you share or act on it.', ['writing', 'feedback'], 'chat', '', '@claude @codex Please review this draft or plan:\n- Point out anything unclear, risky, or missing.\n- Suggest concrete edits to make it stronger and easier to act on.\n\nDraft:\n'),
  mkStarter('fix-bug-together', 'Fix a bug together', 'Coding', 'Have one AI find the cause and suggest a clean fix while a second AI double-checks edge cases and tests.', ['coding', 'debug'], 'chat', '', '@claude @codex Help me track down and fix a bug:\n- @claude: identify the likely cause and propose the smallest clean fix.\n- @codex: double-check edge cases and suggest a quick test to verify it.\n\nIssue: '),
];

const renderStarterCard = (pb) => `<article class="playbook-card" data-playbook-id="${escHtml(pb.id)}">
  <div class="playbook-card-head"><strong class="playbook-title">${escHtml(pb.title)}</strong>${pill(pb.badge)}</div>
  <p class="playbook-desc">${escHtml(pb.description)}</p>
  <div class="playbook-card-foot">
    <div class="playbook-tags">${pb.tags.map((t) => pill(`#${t}`)).join('')}</div>
    <button type="button" class="btn-secondary btn-xs playbook-launch-btn" data-run-playbook="${escHtml(pb.id)}">Use prompt</button>
  </div>
</article>`;

export function renderPlaybookCards({ mode = 'full' } = {}) {
  const everyday = EVERYDAY_STARTERS.map(renderStarterCard).join('');
  if (mode === 'simple') return `<div class="playbook-grid" role="region" aria-label="Everyday starter prompts">${everyday}</div>`;
  return `<div class="playbook-sections">
    <div class="playbook-section"><h4 class="playbook-section-title">Everyday Starters</h4><div class="playbook-grid" role="region" aria-label="Everyday starter prompts">${everyday}</div></div>
    <div class="playbook-section"><h4 class="playbook-section-title">Coding Playbooks</h4><div class="playbook-grid" role="region" aria-label="Multi-agent coding playbooks">${PLAYBOOK_TEMPLATES.map(renderStarterCard).join('')}</div></div>
  </div>`;
}

export function renderMissionCard({ runnersEnabled = true, playbooksOpen = false, uiMode = 'simple' } = {}) {
  const isSimple = uiMode !== 'full';
  const rows = [
    ['connect', 'plug', 'Connect an AI app', 'Keep using an app you already have.', 'Connect →', ''],
    ...(runnersEnabled ? [['agents', 'bot', 'Add a built-in AI', 'Run a local or cloud model directly in this room.', 'Add AI →', '']] : []),
    ['playbooks', 'sparkles', 'Try a starter prompt', 'Compare answers or fix a bug.', playbooksOpen ? 'Showing ↓' : 'Prompts →', ` aria-expanded="${playbooksOpen ? 'true' : 'false'}"`],
  ];
  return `<section class="mission-card" aria-label="Quick start">
    <div class="mission-card-head">
      <h2 class="mission-title">Welcome to your AI room</h2>
      <p class="mission-sub">${isSimple ? 'Type @ to ask a specific AI.' : 'Mention one AI with @ or ask two to compare their answers.'}</p>
    </div>
    <div class="mission-action-list">${rows
      .map(([act, ic, title, sub, cue, extra]) => btn(
        `mission-action-row${act === 'playbooks' && playbooksOpen ? ' is-active' : ''}`,
        `data-mission-action="${act}"${extra}`,
        `<span class="mission-action-icon">${iconSvg(ic)}</span>` +
        `<span class="mission-action-copy"><strong>${title}</strong><span>${sub}</span></span>` +
        `<span class="mission-action-cue mono-meta">${cue}</span>`,
      ))
      .join('')}</div>
    <div class="mission-mode-foot">
      <span class="mono-meta">${isSimple ? 'Simple view' : 'Full view'}</span>
      <span class="mono-meta" aria-hidden="true">·</span>
      <button type="button" class="mission-mode-link" data-mission-action="toggle-ui-mode">${isSimple ? 'Switch to Full developer tools' : 'Switch to Simple view'}</button>
    </div>
  </section>`;
}

export function renderFindingsList(findings, presetLabels = {}, { uiMode = 'full' } = {}) {
  const isSimple = uiMode === 'simple';
  if (!findings.length) {
    return emptyBox(
      isSimple ? 'No saved notes yet' : 'No matching ledger entries',
      isSimple
        ? 'Save notes, ideas, or decisions here so all of your connected AIs can reference them anytime.'
        : 'Log shared architecture decisions, bug discoveries, research notes, or findings so every connected agent can search them with FTS5.',
      { action: `<button type="button" class="btn-primary btn-xs" data-empty-action="log-finding">${iconSvg('plus')}<span>${isSimple ? 'Add First Note' : 'Log First Entry'}</span></button>` },
    );
  }
  const summaryLabel = presetLabels.projectField === 'Engagement' ? 'Root cause' : 'Summary';
  const refsLabel = presetLabels.projectField === 'Engagement' ? 'Prior art' : 'References';
  const baseStatuses = isSimple ? ['open', 'draft', 'valid', 'resolved', 'held', 'closed'] : ['open', 'draft', 'valid', 'submitted', 'resolved', 'held', 'known_issue', 'duplicate', 'closed'];

  return findings.map((f) => {
    const filesHtml = (f.files || []).length
      ? `<div class="msg-files">${f.files.map((p) => `<button type="button" class="file-chip" data-copy-text="${escHtml(p)}">${iconSvg('file')}<span>${escHtml(p)}</span></button>`).join('')}</div>`
      : '';
    const metaLine = [f.project || f.contest || 'general', f.kind || 'note', `@${f.owner || 'team'}`, (f.tags || []).map((t) => `#${t}`).join(' '), formatRelativeTime(f.updated_at)].filter(Boolean).join(' · ');
    const statusOpts = f.status && !baseStatuses.includes(f.status) ? [...baseStatuses, f.status] : baseStatuses;
    return entryRow({
      attrs: ` data-finding-id="${f.id}"`,
      headLeft: `${f.ext_id ? `<span class="entry-ext-id" data-dev-only="1">${escHtml(f.ext_id)}</span>` : ''}<span class="entry-title">${escHtml(f.title)}</span>`,
      headRight: `${pill(f.severity || 'info', `sev-${escHtml(f.severity || 'info')}`, ' data-dev-only="1"')}${pill(f.status || 'draft', `st-${escHtml(f.status || 'draft')}`)}`,
      body: (f.root_cause ? `<div class="entry-detail-line"><span class="entry-detail-label">${escHtml(summaryLabel)}:</span> ${escHtml(f.root_cause)}</div>` : '') +
        (f.prior_art_checked ? `<div class="entry-detail-line"><span class="entry-detail-label">${escHtml(refsLabel)}:</span> ${escHtml(f.prior_art_checked)}</div>` : '') +
        (f.notes ? `<div class="entry-detail-line">${escHtml(f.notes)}</div>` : '') + filesHtml,
      footLeft: `<span>${escHtml(metaLine)}</span>`,
      footRight: btn('btn-secondary btn-xs', `data-edit-finding="${f.id}"`, 'Edit') +
        `<select class="field-select compact" data-finding-status-select="${f.id}" aria-label="Change entry status">${
          statusOpts.map((st) => `<option value="${escHtml(st)}" ${f.status === st ? 'selected' : ''}>${escHtml(st)}</option>`).join('')
        }</select>` +
        btn('btn-ghost-danger btn-xs', `data-delete-finding="${f.id}"`, 'Delete'),
    });
  }).join('');
}

export function renderLedgerMemoryList(notes = []) {
  const list = Array.isArray(notes) ? notes : [];
  if (!list.length) {
    return emptyBox('No saved memory notes', 'Save durable room, project, shared, or per-agent facts so connected agents recall context without repeating explanations.', {
      action: `<button type="button" class="btn-primary btn-xs" data-empty-action="add-memory">${iconSvg('plus')}<span>Add Memory Note</span></button>`,
    });
  }
  return list.map((n) => {
    const scopeLabel = n.scope === 'room' ? `Room #${n.channel || 'general'}` : n.scope === 'project' ? 'Project' : n.scope === 'shared' ? 'All agents' : `Only @${n.agent_id || 'agent'}`;
    const nid = Number(n.id);
    return entryRow({
      cls: n.archived ? 'is-archived' : '',
      attrs: ` data-memory-id="${nid}"`,
      headLeft: `${pill(scopeLabel)}${n.project_dir ? `<code class="scope-path-chip">${escHtml(n.project_dir)}</code>` : ''}${n.archived ? '<span class="tag-pill">archived</span>' : ''}`,
      headRight: `<span class="mono-meta">#${nid} · ${escHtml(formatRelativeTime(n.created_at))}</span>`,
      body: `<div class="entry-detail-line">${escHtml(n.content || '')}</div>`,
      footLeft: `${n.source ? `<span>source: ${escHtml(n.source)}</span>` : ''}${n.last_used_at && n.last_used_at !== n.created_at ? `<span>recalled ${escHtml(formatRelativeTime(n.last_used_at))}</span>` : ''}`,
      footRight: btn('btn-secondary btn-xs', `data-ledger-archive-mem="${nid}" data-archived="${n.archived ? '1' : '0'}"`, n.archived ? 'Restore' : 'Archive') +
        btn('btn-danger btn-xs', `data-ledger-del-mem="${nid}"`, 'Delete'),
    });
  }).join('');
}

export function renderLedgerHandoffsList(messages = [], state = {}) {
  const list = (Array.isArray(messages) ? messages : []).filter((m) => m && !m.deleted_at);
  if (!list.length) {
    return emptyBox('No handoffs recorded yet', 'Structured handoffs, proposals, and decisions posted across channels appear here for quick audit and follow-up.', {
      action: `<button type="button" class="btn-primary btn-xs" data-empty-action="handoff-playbook">${iconSvg('sparkles')}<span>Launch Handoff Playbook</span></button>`,
    });
  }
  const channels = Array.isArray(state?.channels) ? state.channels : [];
  return list.map((m) => {
    const seq = Number(m.seq);
    const chLabel = channels.find((c) => c.name === m.channel)?.display_name || m.channel || 'general';
    const targets = [...new Set([...(m.to || []), ...(m.mentions || [])])].filter(Boolean);
    const targetStr = targets.length ? ` → ${targets.map((t) => `@${t}`).join(', ')}` : '';
    const statusBadge = m.kind === 'proposal' && m.proposal_status
      ? pill(String(m.proposal_status).replace(/_/g, ' '), `proposal-pill proposal-pill-${escHtml(m.proposal_status)}`)
      : m.reactions?.done?.length ? '<span class="tag-pill st-done">done</span>'
      : pill(m.kind || 'handoff', `tag-kind-${escHtml(m.kind || 'handoff')}`);
    const bodyPreview = String(m.body || '').replace(/\s+/g, ' ').trim();
    const ec = escHtml(m.channel || '');
    return entryRow({
      cls: agentHueClass(m.sender),
      attrs: ` data-handoff-seq="${seq}"`,
      headLeft: `<button type="button" class="tag-pill clickable" data-jump-seq="${seq}" data-jump-ch="${ec}">#${seq}</button><span class="entry-title">${escHtml(m.subject || bodyPreview.slice(0, 88) || 'Handoff')}</span>`,
      headRight: `${pill(`#${chLabel}`)}${statusBadge}`,
      body: bodyPreview ? `<div class="entry-detail-line">${escHtml(bodyPreview.slice(0, 260))}${bodyPreview.length > 260 ? '…' : ''}</div>` : '',
      footLeft: `<span>@${escHtml(m.sender)}${escHtml(targetStr)}</span><span>${escHtml(formatRelativeTime(m.created_at))}</span>`,
      footRight: `<button type="button" class="btn-secondary btn-xs" data-jump-seq="${seq}" data-jump-ch="${ec}">Jump to room</button>`,
    });
  }).join('');
}

export function renderLedgerSecretsList(secrets = [], { revealed = new Map() } = {}) {
  const list = Array.isArray(secrets) ? secrets : [];
  if (!list.length) {
    return emptyBox('No shared secrets stored yet', 'Keep API keys and credentials in your OS Keychain with per-agent access control — zero plaintext ever touches chat logs or MCP traces.', {
      action: `<button type="button" class="btn-primary btn-xs" data-empty-action="add-secret">${iconSvg('plus')}<span>Add First Secret</span></button>`,
    });
  }
  return list.map((s) => {
    const name = String(s.name || '');
    const en = escHtml(name);
    const rawAllowed = Array.isArray(s.allowed_agents) ? s.allowed_agents.map((a) => String(a || '').trim().replace(/^@/, '')).filter(Boolean) : [];
    const allowed = !rawAllowed.length || rawAllowed.includes('*') ? [] : rawAllowed;
    const scopePills = allowed.length ? allowed.map((a) => pill(`@${a}`)).join('') : '<span class="tag-pill st-active">All agents</span>';
    const count = Math.max(0, Number(s.access_count || 0));
    const accessLabel = count > 0 ? `${plural(count, 'access', 'accesses')}${s.last_accessed_at ? ` · last used ${formatRelativeTime(s.last_accessed_at)}` : ''}` : 'Never accessed';
    const rev = mapGet(revealed, name);
    const isRevealed = Boolean(rev && typeof rev.value === 'string');
    const valueRow = isRevealed
      ? `<div class="secret-value-bar is-revealed"><code class="secret-reveal-val">${escHtml(rev.value)}</code><span class="tag-pill sev-medium">Auto-hides in 15s</span></div>`
      : `<div class="secret-value-bar"><span class="secret-masked-dots" aria-label="Secret hidden">••••••••••••</span><span class="mono-meta">${s.has_value === false ? 'Keychain entry missing' : 'Stored in OS Keychain'}</span></div>`;
    return entryRow({
      cls: 'secret-card',
      attrs: ` data-secret-name="${en}"`,
      headLeft: `<span class="secret-key-icon" aria-hidden="true">${iconSvg('key')}</span><code class="secret-name-code">${en}</code>`,
      headRight: scopePills,
      body: `${s.description ? `<div class="entry-detail-line">${escHtml(s.description)}</div>` : ''}${valueRow}`,
      footLeft: `<span>${escHtml(accessLabel)}</span>${s.updated_at ? `<span>updated: ${escHtml(formatRelativeTime(s.updated_at))}</span>` : ''}`,
      footRight: (isRevealed
        ? btn('btn-secondary btn-xs', `data-hide-secret="${en}"`, `${iconSvg('eyeOff')}<span>Hide</span>`)
        : btn('btn-secondary btn-xs', `data-reveal-secret="${en}"`, `${iconSvg('eye')}<span>Reveal</span>`)) +
        btn('btn-secondary btn-xs', `data-copy-secret="${en}"`, `${iconSvg('copy')}<span>Copy</span>`) +
        btn('btn-secondary btn-xs', `data-edit-secret="${en}"`, 'Update') +
        btn('btn-danger btn-xs', `data-delete-secret="${en}"`, 'Delete'),
    });
  }).join('');
}

export function renderUnifiedDiffLines(diffText, maxLines = 360) {
  const raw = String(diffText || '');
  if (!raw.trim()) return '<p class="mono-meta wt-diff-empty">No diff changes between this worktree and its base branch.</p>';
  const allLines = raw.split('\n');
  const rows = allLines.slice(0, maxLines).map((line) => {
    const cls = line.startsWith('diff --git ') || line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('index ') ? 'meta'
      : line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'ctx';
    return `<div class="diff-line ${cls}"><span class="diff-code">${escHtml(line || ' ')}</span></div>`;
  }).join('');
  return `<div class="kitchen-diff-code wt-diff-code" role="region" aria-label="Worktree unified diff">${rows}</div>` +
    (allLines.length > maxLines ? `<div class="wt-diff-trunc mono-meta">Showing first ${maxLines} of ${allLines.length} diff lines.</div>` : '');
}

export function renderWorktreesList({
  isGit = true,
  repoRoot = '',
  worktrees = [],
  selectedDiffId = null,
  selectedDiff = null,
  conflictError = null,
  loading = false,
} = {}) {
  if (loading && !worktrees.length) return '<div class="empty-state compact"><p class="mono-meta">Scanning Git worktrees…</p></div>';
  if (!isGit) {
    return emptyBox('Not a Git repository', 'The active session folder is not a Git repository. Set a Git project folder in Session Settings to isolate parallel agents in dedicated worktrees.', {
      action: `<button type="button" class="btn-secondary btn-xs" data-empty-action="edit-workspace">${iconSvg('sliders')}<span>Session Settings</span></button>`,
    });
  }
  const list = Array.isArray(worktrees) ? worktrees : [];
  const emptyManagedCallout = list.some((w) => w && (w.managed || !w.is_main))
    ? ''
    : emptyBox('No agent worktrees yet', 'Spin up an isolated branch &amp; folder under <code>.agent-hub-worktrees/</code> so parallel agents can edit, test, diff, and merge safely without collisions.', {
        cls: 'compact wt-empty-banner',
        action: `<button type="button" class="btn-primary btn-xs" data-empty-action="new-worktree">${iconSvg('plus')}<span>New Worktree</span></button>`,
      });
  if (!list.length) return emptyManagedCallout;

  const cards = list.map((wt) => {
    const id = String(wt.id || wt.slug || wt.name || wt.branch || wt.path || '');
    const eid = escHtml(id);
    const isMain = Boolean(wt.is_main);
    const isManaged = Boolean(wt.managed) && !isMain;
    const branchLabel = wt.branch || (wt.head ? `detached@${String(wt.head).slice(0, 7)}` : 'detached');
    const ahead = Math.max(0, Number(wt.ahead || 0));
    const behind = Math.max(0, Number(wt.behind || 0));
    const dirty = Math.max(0, Number(wt.dirty_count || 0));
    const syncText = [ahead > 0 ? `↑${ahead}` : '', behind > 0 ? `↓${behind}` : ''].filter(Boolean).join(' ');
    const syncPill = syncText ? `<span class="tag-pill wt-ahead-behind" title="${ahead} ahead, ${behind} behind base">${syncText}</span>` : '<span class="tag-pill">synced</span>';
    const diffOpen = selectedDiffId === id;
    const diffStatsText = selectedDiff
      ? `${plural(Number(selectedDiff.files_changed || 0), 'file')} · +${Number(selectedDiff.additions || 0)} -${Number(selectedDiff.deletions || 0)}${selectedDiff.base_branch ? ` vs ${selectedDiff.base_branch}` : ''}`
      : '';
    const diffPanel = diffOpen && selectedDiff
      ? `<div class="kitchen-diff-box wt-diff-panel">
          <div class="kitchen-diff-head">
            <div class="kitchen-diff-head-row">
              <span class="mono-meta kitchen-diff-stats">${escHtml(diffStatsText)}</span>
              ${btn('btn-secondary btn-xs', `data-wt-diff="${eid}"`, 'Close Diff')}
            </div>
          </div>
          ${renderUnifiedDiffLines(selectedDiff.diff ?? selectedDiff.patch ?? '')}
        </div>`
      : '';
    const conflictHtml = conflictError && conflictError.id === id
      ? `<div class="conflict-banner wt-conflict-box" role="alert"><span>${escHtml(conflictError.message || 'Merge conflict detected — main tree aborted cleanly via git merge --abort.')}</span></div>`
      : '';
    const wtHeadRight = (isMain ? '<span class="tag-pill st-done">main</span>' : `<span class="tag-pill">${isManaged ? 'managed' : 'linked'}</span>`) +
      syncPill +
      (dirty > 0 ? `<span class="tag-pill sev-medium">${dirty} modified</span>` : '<span class="tag-pill st-active">clean</span>') +
      (wt.head ? pill(String(wt.head).slice(0, 7), 'mono-meta') : '');
    const wtPathRow = wt.path
      ? `<div class="scope-paths-row">${btn('file-chip', `data-copy-text="${escHtml(wt.path)}" title="Click to copy worktree path"`, `${iconSvg('folder')}<span>${escHtml(wt.path)}</span>`)}</div>`
      : '';
    return entryRow({
      cls: `worktree-card ${wt.agent ? agentHueClass(wt.agent) : ''}${isMain ? ' is-main-worktree' : ''}`,
      attrs: ` data-wt-id="${eid}"`,
      headLeft: `<span class="wt-branch-pill">${iconSvg('gitBranch')}<code>${escHtml(branchLabel)}</code></span>${wt.agent ? pill(`@${wt.agent}`) : ''}`,
      headRight: wtHeadRight,
      body: `${wtPathRow}${conflictHtml}${diffPanel}`,
      footLeft: repoRoot && isMain ? '<span>repo root</span>' : `<span>id: ${eid}</span>`,
      footRight: !isMain
        ? btn('btn-secondary btn-xs', `data-wt-diff="${eid}"`, diffOpen ? 'Hide Diff' : 'View Diff') +
          btn('btn-primary btn-xs', `data-wt-merge="${eid}"`, `${iconSvg('gitMerge')}<span>Merge</span>`) +
          (isManaged ? btn('btn-danger btn-xs', `data-wt-remove="${eid}"`, 'Remove') : '<span class="mono-meta">External worktree</span>')
        : '<span class="mono-meta">Primary checkout (protected)</span>',
    });
  }).join('');

  return `${emptyManagedCallout}${cards}`;
}

function fmtSpendUsd(v) {
  const n = Number(v || 0);
  return Number.isFinite(n) && n >= 0.0001 ? `$${n.toFixed(n < 0.01 ? 4 : 2)}` : '$0.00';
}

function fmtSpendTok(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v) || v <= 0) return '0';
  return v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}M` : v >= 1_000 ? `${(v / 1_000).toFixed(1)}k` : String(Math.round(v));
}

export function formatCompactSpend(usage) {
  if (!usage || typeof usage !== 'object') return '$0.00 · 0 tok';
  const usd = Number(usage.total_cost_usd ?? usage.totals?.spent_usd ?? 0);
  const inTok = Number(usage.total_input_tokens ?? usage.totals?.input_tokens ?? 0);
  const outTok = Number(usage.total_output_tokens ?? usage.totals?.output_tokens ?? 0);
  return `${fmtSpendUsd(usd)} · ${fmtSpendTok(inTok + outTok)} tok`;
}

function renderAgentLimits(a, { details = false } = {}) {
  const id = a?.agent_id || a?.id || 'agent';
  return [
    ['Daily', a?.daily_budget_usd, a?.budget_today_cost_usd, a?.daily_budget_reached, a?.budget_pct],
    ['Total', a?.max_budget_usd, a?.total_budget_cost_usd, a?.total_budget_reached || a?.budget_paused, a?.total_budget_pct],
  ].map(([label, cap, spent, reached, reportedPct]) => {
    if (!(cap > 0)) return '';
    const pct = reportedPct ?? (spent != null ? Math.floor((spent * 1000) / cap) / 10 : null);
    const over = Boolean(reached || (reached == null && pct >= 100));
    const fmt = (n) => (n > 0 && Math.abs(Number(n) - Number(cap)) < 0.01 ? `$${Number(n).toFixed(6).replace(/(\.\d{2}\d*?)0+$/, '$1')}` : fmtSpendUsd(n));
    const amount = spent == null ? fmt(cap) : `${fmt(spent)} / ${fmt(cap)}`;
    const value = over ? 100 : Math.max(0, Math.min(99.9, pct));
    const status = over ? `${label} cap reached` : pct == null ? '' : `${value}%`;
    const remaining = details && !over && spent != null ? ` · ${fmtSpendUsd(cap - spent)} left` : '';
    const style = over ? ' is-over' : value >= 80 ? ' is-warn' : '';
    return `<div class="spend-budget-cell">
      <div class="spend-budget-head"><span class="mono-meta">${over ? '' : `${label} · `}${escHtml(amount)}</span>${status ? `<span class="mono-meta spend-limit-status${style}">${escHtml(status + remaining)}</span>` : ''}</div>
      ${pct == null ? '' : `<progress class="usage-meter-bar${style}" value="${value}" max="100" aria-label="${label} budget usage for @${escHtml(id)} across all workspaces"></progress>`}
    </div>`;
  }).join('');
}

const spendTable = (title, headers, rowsHtml) => `<section class="spend-section">
  <h3 class="spend-section-title">${title}</h3>
  <div class="spend-table-wrap"><table class="spend-table"><thead><tr>${headers
    .map(([lbl, num]) => `<th scope="col"${num ? ' class="spend-num"' : ''}>${lbl}</th>`)
    .join('')}</tr></thead><tbody>${rowsHtml}</tbody></table></div>
</section>`;

export function renderSpendBreakdown(usage) {
  if (!usage || typeof usage !== 'object') return '<div class="empty-state compact"><p class="mono-meta">No spend telemetry recorded yet.</p></div>';
  const totalUsd = Number(usage.total_cost_usd ?? usage.totals?.spent_usd ?? 0);
  const inTok = Number(usage.total_input_tokens ?? usage.totals?.input_tokens ?? 0);
  const outTok = Number(usage.total_output_tokens ?? usage.totals?.output_tokens ?? 0);
  const turns = Number(usage.turns ?? usage.totals?.runs ?? 0);
  const byAgent = Array.isArray(usage.by_agent) ? usage.by_agent : [];
  const byModel = Array.isArray(usage.by_model) ? usage.by_model : [];

  const kpisHtml = `<div class="usage-kpis spend-kpis">${[
    ['Total Spend', escHtml(fmtSpendUsd(totalUsd)), plural(turns, 'turn')],
    ['Total Tokens', escHtml(fmtSpendTok(inTok + outTok)), `${escHtml(fmtSpendTok(inTok))} in · ${escHtml(fmtSpendTok(outTok))} out`],
    ['Agents with turns', String(byAgent.filter((a) => Number(a.turns ?? a.runs) > 0).length), plural(byModel.length, 'model')],
  ].map(([lbl, val, sub]) => `<div class="usage-kpi"><span class="mono-meta">${lbl}</span><strong>${val}</strong><span class="mono-meta">${sub}</span></div>`).join('')}</div>`;

  if (!byAgent.length && !byModel.length && turns === 0 && totalUsd === 0) {
    return `${kpisHtml}<div class="empty-state compact"><p class="mono-meta">No runner turns recorded for this workspace yet. Usage and budget progress appear live after each completed turn.</p></div>`;
  }

  const agentTable = byAgent.length
    ? spendTable(
        'By agent · limits across all workspaces',
        [['Agent'], ['Turns', 1], ['Tokens', 1], ['Spend', 1], ['Limits']],
        byAgent.map((a) => `<tr>
          <td><strong>@${escHtml(a.agent_id)}</strong></td>
          <td class="mono-meta spend-num" data-label="Turns">${Number(a.turns ?? a.runs ?? 0)}</td>
          <td class="mono-meta spend-num" data-label="Tokens">${escHtml(fmtSpendTok(Number(a.input_tokens || 0) + Number(a.output_tokens || 0)))}</td>
          <td class="mono-meta spend-num" data-label="Spend"><strong>${escHtml(fmtSpendUsd(a.cost_usd ?? a.spent_usd ?? 0))}</strong></td>
          <td>${renderAgentLimits(a) || '<span class="mono-meta">No cap</span>'}</td>
        </tr>`).join(''),
      )
    : '';
  const modelTable = byModel.length
    ? spendTable(
        'By model',
        [['Model'], ['Provider'], ['Turns', 1], ['Tokens', 1], ['Spend', 1]],
        byModel.map((m) => `<tr>
          <td><code>${escHtml(m.model || 'default')}</code></td>
          <td class="mono-meta" data-label="Provider">${escHtml(m.provider || '—')}</td>
          <td class="mono-meta spend-num" data-label="Turns">${Number(m.turns ?? 0)}</td>
          <td class="mono-meta spend-num" data-label="Tokens">${escHtml(fmtSpendTok(Number(m.input_tokens || 0) + Number(m.output_tokens || 0)))}</td>
          <td class="mono-meta spend-num" data-label="Spend"><strong>${escHtml(fmtSpendUsd(m.cost_usd ?? 0))}</strong></td>
        </tr>`).join(''),
      )
    : '';
  return `<div class="spend-breakdown">${kpisHtml}${agentTable}${modelTable}</div>`;
}

export function renderScopedTokensList(tokens = []) {
  if (!Array.isArray(tokens) || !tokens.length) {
    return '<p class="empty-inline mono-meta">No scoped agent tokens minted yet. External apps fall back to <code>secret.token</code>.</p>';
  }
  return tokens.map((t) => {
    const active = t.active !== false && !t.revoked_at;
    const meta = t.last_used_at ? `used ${formatRelativeTime(t.last_used_at)}` : `created ${formatRelativeTime(t.created_at)}`;
    return `<div class="scoped-token-row${active ? '' : ' is-revoked'}">
      <div class="scoped-token-main">
        <span class="scoped-token-agent">@${escHtml(t.agent_id)}</span>
        ${t.label ? `<span class="scoped-token-label">${escHtml(t.label)}</span>` : ''}
        <code class="scoped-token-prefix">${escHtml(t.token_prefix || 'ahub_ag_')}…</code>
        ${active ? '' : '<span class="tag-pill">Revoked</span>'}
      </div>
      <div class="scoped-token-meta"><span class="mono-meta">${escHtml(meta)}</span>${active ? `<button type="button" class="btn-secondary btn-xs" data-revoke-token="${Number(t.id)}">Revoke</button>` : ''}</div>
    </div>`;
  }).join('');
}

const TOS_SAFE_LOCAL_NOTE =
  'Runs privately on your computer. Your accounts stay in their own apps. Nothing is sent to us.';

export const CONNECT_CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'popular', label: 'Popular' },
  { id: 'china', label: 'Chinese AI' },
  { id: 'ide', label: 'IDEs & Extensions' },
  { id: 'cli', label: 'CLIs' },
  { id: 'protocol', label: 'Protocols & Rules' },
];

const mkApp = (id, label, shortLabel, vendor, categories, format, cliClient, keywords) =>
  ({ id, label, shortLabel, vendor, categories, format, cliClient, keywords });

export const CONNECT_APPS = [
  mkApp('claude-desktop', 'Claude Desktop', 'Claude Desktop', 'Anthropic', ['popular', 'ide'], 'JSON', true, 'anthropic claude desktop app chat'),
  mkApp('claude', 'Claude Code', 'Claude Code', 'Anthropic', ['popular', 'cli'], 'JSON', true, 'anthropic claude code cli stdio mcp'),
  mkApp('cursor', 'Cursor', 'Cursor', 'Cursor', ['popular', 'ide'], 'JSON', true, 'cursor ide editor vscode fork'),
  mkApp('antigravity', 'Antigravity', 'Antigravity', 'Google', ['popular', 'ide'], 'JSON', true, 'google agy gemini antigravity ide'),
  mkApp('codex', 'Codex CLI', 'Codex', 'OpenAI', ['popular', 'cli'], 'TOML', true, 'openai codex gpt cli toml'),
  mkApp('chatgpt', 'ChatGPT (Web & Desktop)', 'ChatGPT', 'OpenAI', ['popular', 'protocol'], 'Remote MCP', false, 'openai chatgpt web desktop connector remote mcp https tunnel tailscale cloudflared'),
  mkApp('gemini-cli', 'Gemini CLI', 'Gemini CLI', 'Google', ['popular', 'cli'], 'JSON', true, 'google gemini cli extension acp'),
  mkApp('vscode', 'VS Code / Copilot', 'VS Code', 'Microsoft', ['popular', 'ide'], 'JSON', true, 'microsoft vs code github copilot servers'),
  mkApp('windsurf', 'Windsurf', 'Windsurf', 'Codeium', ['popular', 'ide'], 'JSON', true, 'codeium windsurf cascade ide'),
  mkApp('lmstudio', 'LM Studio', 'LM Studio', 'LM Studio', ['popular', 'ide'], 'JSON', true, 'lm studio local llama deepseek qwen gguf mlx'),
  mkApp('opencode', 'OpenCode', 'OpenCode', 'OpenCode', ['popular', 'cli'], 'JSON', true, 'opencode cli acp tui'),
  mkApp('hermes', 'Hermes Agent', 'Hermes', 'Nous Research', ['popular', 'cli'], 'YAML', true, 'nous research hermes agent yaml mcp_servers skills memory'),
  mkApp('grok', 'xAI Grok CLI', 'Grok CLI', 'xAI', ['popular', 'cli'], 'TOML', true, 'xai grok build cli toml acp grok-4.7'),
  mkApp('qwen', 'Qwen Code', 'Qwen Code', 'Alibaba', ['popular', 'china', 'cli'], 'JSON', true, 'alibaba qwen qwen3 coder dashscope china cli httpUrl'),
  mkApp('kimi', 'Kimi Code CLI', 'Kimi Code', 'Moonshot AI', ['popular', 'china', 'cli'], 'JSON', true, 'moonshot kimi k3 china cli kimi-code'),
  mkApp('trae', 'Trae IDE', 'Trae IDE', 'ByteDance', ['popular', 'china', 'ide'], 'JSON', true, 'bytedance trae marscode doubao ide'),
  mkApp('trae-cn', 'Trae CN', 'Trae CN', 'ByteDance', ['china', 'ide'], 'JSON', true, 'bytedance trae cn china marscode ide'),
  mkApp('qoder', 'Qoder IDE & CLI', 'Qoder', 'Alibaba', ['china', 'ide', 'cli'], 'JSON', true, 'alibaba qoder tongyi lingma qodercli china'),
  mkApp('codebuddy', 'CodeBuddy', 'CodeBuddy', 'Tencent', ['china', 'ide', 'cli'], 'JSON', true, 'tencent codebuddy china ide cli'),
  mkApp('comate', 'Baidu Comate', 'Baidu Comate', 'Baidu', ['china', 'cli', 'ide'], 'JSON', true, 'baidu comate wenxin ernie china comatecli'),
  mkApp('cline', 'Cline', 'Cline', 'Cline', ['popular', 'ide', 'cli'], 'JSON', true, 'cline vscode extension cli acp claude-dev'),
  mkApp('zed', 'Zed Editor', 'Zed', 'Zed', ['popular', 'ide'], 'JSON', true, 'zed editor context_servers rust acp'),
  mkApp('roo-code', 'Roo Code', 'Roo Code', 'Roo', ['ide'], 'JSON', true, 'roo code cline vscode extension'),
  mkApp('kilo-code', 'Kilo Code', 'Kilo Code', 'Kilo', ['ide', 'cli'], 'JSONC', true, 'kilo code jsonc vscode cli acp'),
  mkApp('vibe', 'Mistral Vibe', 'Mistral Vibe', 'Mistral AI', ['cli'], 'TOML', true, 'mistral vibe devstral codestral toml acp'),
  mkApp('kiro', 'AWS Kiro', 'AWS Kiro', 'AWS', ['ide', 'cli'], 'JSON', true, 'aws amazon kiro ide cli acp'),
  mkApp('amazonq', 'Amazon Q CLI', 'Amazon Q', 'AWS', ['cli'], 'JSON', true, 'aws amazon q qchat cli'),
  mkApp('amp', 'Sourcegraph Amp', 'Sourcegraph Amp', 'Sourcegraph', ['cli', 'ide'], 'JSON', true, 'sourcegraph amp cli ide mcp'),
  mkApp('goose', 'Block Goose', 'Block Goose', 'Block', ['cli'], 'YAML', true, 'block goose yaml extensions cli acp'),
  mkApp('droid', 'Factory Droid', 'Factory Droid', 'Factory', ['cli'], 'JSON', true, 'factory droid cli acp'),
  mkApp('auggie', 'Augment Code', 'Augment', 'Augment', ['cli', 'ide'], 'JSON', true, 'augment code auggie cli acp'),
  mkApp('copilot-cli', 'GitHub Copilot CLI', 'Copilot CLI', 'GitHub', ['cli'], 'JSON', true, 'github copilot cli acp'),
  mkApp('continue', 'Continue.dev', 'Continue.dev', 'Continue', ['ide', 'cli'], 'YAML', true, 'continue dev cn yaml vscode jetbrains'),
  mkApp('junie', 'JetBrains Junie', 'JetBrains Junie', 'JetBrains', ['ide'], 'JSON', true, 'jetbrains junie intellij pycharm webstorm goland ai assistant'),
  mkApp('warp', 'Warp Terminal', 'Warp', 'Warp', ['cli'], 'JSON', true, 'warp terminal oz agent cli'),
  mkApp('openhands', 'OpenHands', 'OpenHands', 'All Hands AI', ['cli'], 'JSON', true, 'openhands opendevin agent cli'),
  mkApp('http', 'HTTP / SSE MCP', 'HTTP / SSE', 'MCP 2026-07-28', ['protocol'], 'HTTP', false, 'http sse streamable mcp remote bearer token curl'),
  mkApp('cli', 'CLI & Auto-Setup', 'CLI', 'Agent Hub', ['protocol'], 'CLI', false, 'cli setup wizard post wait claim replay'),
  mkApp('agents-md', 'AGENTS.md / Rules', 'AGENTS.md', 'Universal', ['protocol'], 'Markdown', false, 'agents.md claude.md gemini.md qwen.md codebuddy.md rules init-rules'),
  mkApp('a2a', 'A2A v1.0', 'A2A v1.0', 'Protocol', ['protocol'], 'HTTP', false, 'a2a agent2agent agent-card well-known json-rpc'),
  mkApp('model-apis', 'Model APIs (28+)', 'Model APIs', 'OpenAI-Compat', ['protocol'], 'API', false, 'models api grok llama deepseek qwen kimi glm zhipu minimax doubao mistral cohere openrouter groq together fireworks ollama lmstudio vllm llamacpp stepfun siliconflow'),
];

const DEFAULT_HANDLE_BY_CLIENT = {
  'claude-desktop': 'claude', claude: 'claude', chatgpt: 'chatgpt', 'gemini-cli': 'gemini',
  'copilot-cli': 'copilot', 'roo-code': 'roo', 'kilo-code': 'kilo', 'trae-cn': 'trae',
  hermes: 'hermes', http: 'agent', cli: 'claude', 'agents-md': 'claude', a2a: 'agent', 'model-apis': 'claude',
};

const CONNECT_RESTART_HINTS = {
  'claude-desktop': 'Quit and reopen Claude Desktop', claude: 'Open a new Claude Code session',
  cursor: 'Reload Cursor', antigravity: 'Reload Antigravity', codex: 'Open a new Codex session',
  'gemini-cli': 'Open a new Gemini CLI session', vscode: 'Reload VS Code', windsurf: 'Reload Windsurf',
  lmstudio: 'Restart LM Studio', zed: 'Restart Zed', trae: 'Reload Trae IDE', 'trae-cn': 'Reload Trae CN',
  hermes: 'Restart Hermes or open a new hermes chat session',
};

export function defaultConnectHandle(clientId = 'claude-desktop') {
  const id = String(clientId || 'claude').trim().toLowerCase();
  return DEFAULT_HANDLE_BY_CLIENT[id] || id.replace(/[^a-z0-9_-]/g, '') || 'claude';
}

export function filterConnectApps(category = 'popular', query = '') {
  const q = String(query || '').trim().toLowerCase();
  if (q) {
    const terms = q.split(/\s+/).filter(Boolean);
    return CONNECT_APPS.filter((a) => {
      const hay = `${a.id} ${a.label} ${a.shortLabel} ${a.vendor} ${a.format} ${a.keywords} ${a.categories.join(' ')}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }
  return !category || category === 'all' ? CONNECT_APPS : CONNECT_APPS.filter((a) => a.categories.includes(category));
}

export function renderConnectCategories(activeCategory = 'popular', query = '') {
  const searching = Boolean(String(query || '').trim());
  return CONNECT_CATEGORIES.map((cat) => {
    const count = cat.id === 'all' ? CONNECT_APPS.length : CONNECT_APPS.filter((a) => a.categories.includes(cat.id)).length;
    const isActive = !searching && cat.id === activeCategory;
    return btn(
      `connect-cat-pill${isActive ? ' active' : ''}`,
      `data-connect-cat="${escHtml(cat.id)}" aria-pressed="${isActive}"`,
      `<span>${escHtml(cat.label)}</span><span class="connect-cat-count">${count}</span>`,
    );
  }).join('');
}

export function renderConnectAppGrid({ category = 'popular', query = '', activeClient = 'claude-desktop', configuredIds = new Set(), uiMode = 'full' } = {}) {
  const matches = filterConnectApps(category, query);
  const q = String(query || '').trim();
  const configuredSet = toSet(configuredIds);
  const isSimple = uiMode === 'simple';
  if (!matches.length) {
    return `<div class="connect-empty-state"><span>No apps or models match <code>${escHtml(q)}</code>.</span><button type="button" class="btn-secondary btn-xs" data-connect-reset="1">Show all ${CONNECT_APPS.length}</button></div>`;
  }
  const chips = matches.map((app) => {
    const selected = app.id === activeClient;
    const isCfg = configuredSet.has(app.id);
    const dot = isCfg ? '<span class="connect-app-dot" title="Connected" aria-label="Connected"></span>' : '';
    const fmt = isSimple ? '' : `<span class="connect-app-fmt">${escHtml(app.format)}</span>`;
    const tip = `${app.label} (${app.vendor})${isCfg ? ' · Connected' : ''}${isSimple ? '' : ` · ${app.format}`}`;
    return btn(
      `connect-app-chip${selected ? ' active' : ''}${isCfg ? ' is-configured' : ''}`,
      `data-client="${escHtml(app.id)}" role="tab" aria-selected="${selected}" title="${escHtml(tip)}"`,
      `<span class="connect-app-name">${escHtml(app.shortLabel)}</span>${dot || fmt ? `<span class="connect-app-right">${dot}${fmt}</span>` : ''}`,
    );
  });
  if (!q && category === 'popular' && CONNECT_APPS.length > matches.length) {
    chips.push(btn(
      'connect-app-chip connect-app-more',
      `data-connect-cat="all" title="Browse all ${CONNECT_APPS.length} supported apps and protocols"`,
      `<span class="connect-app-name">+${CONNECT_APPS.length - matches.length} more</span>${isSimple ? '' : '<span class="connect-app-fmt">All</span>'}`,
    ));
  }
  return chips.join('');
}

const connectCopyBar = (label, value, { copyLabel = '', title = '', btnText = 'Copy' } = {}) => `<div class="connect-setup-bar">
  <span class="connect-setup-label">${label}</span>
  <code class="connect-setup-cmd">${escHtml(value)}</code>
  ${btn(
    'btn-secondary btn-xs',
    `data-copy-text="${escHtml(value)}"${copyLabel ? ` data-copy-label="${escHtml(copyLabel)}"` : ''}${title ? ` title="${escHtml(title)}"` : ''}`,
    `${iconSvg('copy')}<span>${btnText}</span>`,
  )}
</div>`;

function renderConnectHooksSection(snippetId, { hooksStatus, hooksBusy, hooksResult, includeAsyncRewake }) {
  const isCursor = snippetId === 'cursor';
  const isClaude = snippetId === 'claude';
  const hookKey = isClaude ? 'claude-code' : isCursor ? 'cursor' : 'antigravity';
  const appLabel = isClaude ? 'Claude Code' : isCursor ? 'Cursor' : 'Antigravity';
  const info = hooksStatus?.clients?.[hookKey] || hooksStatus?.clients?.[snippetId] || hooksStatus?.[hookKey] || hooksStatus?.[snippetId] || null;
  const installed = Boolean(info?.installed);
  const cfgPath = String(info?.configPath || info?.path || '').trim();
  const guardOn = isCursor
    ? Boolean(installed && info?.leaseGuardInstalled !== false)
    : isClaude && Boolean(info?.leaseGuardInstalled === true || (info?.leaseGuardInstalled !== false && Array.isArray(info?.events) && info.events.includes('PreToolUse')));
  const dis = hooksBusy ? ' disabled' : '';

  const upgradeBtn = isClaude && installed && !guardOn
    ? btn('btn-secondary btn-sm', `data-setup-hooks-action="install" data-hooks-client="${escHtml(hookKey)}"${dis}`, `${iconSvg('shield')}<span>${hooksBusy ? 'Updating…' : 'Enable Pre-Edit Lock Guard'}</span>`)
    : '';
  const mainBtn = installed
    ? upgradeBtn + btn(
        'btn-secondary btn-sm connect-hooks-active-btn',
        `data-setup-hooks-action="uninstall" data-hooks-client="${escHtml(hookKey)}"${dis}`,
        `<span class="status-dot status-dot-green" aria-hidden="true"></span><span>${hooksBusy ? 'Removing…' : isCursor ? 'Remove Lock Guard' : 'Hooks Active · Remove'}</span>`,
      )
    : btn(
        'btn-secondary btn-sm',
        `data-setup-hooks-action="install" data-hooks-client="${escHtml(hookKey)}"${dis}`,
        `${iconSvg(isCursor ? 'shield' : 'zap')}<span>${hooksBusy ? 'Enabling…' : isCursor ? 'Enable Cursor Lock Guard' : 'Enable Auto-Push Hooks'}</span>`,
      );

  const guardTip = isCursor ? 'Cursor preToolUse file lock guard is active' : 'Auto-Push live @mentions and PreToolUse file lock guard are active';
  const guardLabel = isCursor ? 'Pre-Edit Lock Guard' : 'Live @mentions + Pre-Edit Lock Guard';
  const pillHtml = guardOn
    ? `<span class="connect-hooks-pill is-lease-guard" title="${guardTip}"><span class="status-dot status-dot-green" aria-hidden="true"></span>${iconSvg('shield')}<span>${guardLabel}</span></span>`
    : !isCursor && installed ? '<span class="connect-hooks-pill"><span class="status-dot status-dot-green" aria-hidden="true"></span>Active</span>' : '';

  const descHtml = isCursor
    ? `<p class="connect-hooks-desc">Installs Cursor's <code>preToolUse</code> hook so edits on files exclusively leased by ` +
      `Claude Code, Codex, or other agents in the same worktree are hard-blocked before touching disk. Saves a <code>.bak</code> backup first.</p>`
    : isClaude
      ? `<p class="connect-hooks-desc">Pushes new <code>@mentions</code> straight into your open Claude Code window and uses ` +
        `<code>PreToolUse</code> to block edits to other AIs' leased files before they touch disk. Saves a <code>.bak</code> backup first.</p>`
      : `<p class="connect-hooks-desc">Pushes new <code>@mentions</code> straight into your open ${escHtml(appLabel)} window ` +
        `so you don't have to ask it to check Agent Hub. Saves a <code>.bak</code> backup first.</p>`;

  let feedbackHtml = '';
  if (hooksResult && hooksResult.client === hookKey) {
    if (hooksResult.ok) {
      const msg = hooksResult.action === 'uninstall'
        ? isCursor ? 'Removed Cursor Pre-Edit Lock Guard.' : `Removed ${appLabel} auto-push hooks.`
        : isCursor ? 'Enabled Cursor Pre-Edit Lock Guard (preToolUse).'
        : isClaude ? `Enabled ${appLabel} auto-push hooks (Live @mentions + Pre-Edit Lock Guard).`
        : `Enabled ${appLabel} auto-push hooks.`;
      const bakSpan = hooksResult.backup ? ` <span class="mono-meta">Backup: <code>${escHtml(hooksResult.backup)}</code></span>` : '';
      feedbackHtml = `<div class="connect-hooks-feedback is-ok" role="status" aria-live="polite"><span>${escHtml(msg)}</span>${bakSpan}</div>`;
    } else {
      feedbackHtml = `<div class="connect-hooks-feedback is-err" role="alert">${escHtml(hooksResult.error || 'Could not update hooks.')}</div>`;
    }
  } else if (installed && cfgPath) {
    const suffix = isCursor ? ' · preToolUse lock guard active' : isClaude ? (guardOn ? ' · PreToolUse lock guard active' : ' · Re-enable to add PreToolUse lock guard') : '';
    feedbackHtml = `<div class="connect-hooks-feedback mono-meta">Installed in <code>${escHtml(cfgPath)}</code>${escHtml(suffix)}</div>`;
  }

  const rewakeHtml = isClaude
    ? `<label class="connect-hooks-check" for="connectHooksAsyncRewake">` +
      `<input id="connectHooksAsyncRewake" type="checkbox" data-hooks-rewake="1"${includeAsyncRewake !== false ? ' checked' : ''}${dis} />` +
      `<span>Wake completely idle sessions (<code>asyncRewake</code>)</span></label>`
    : '';

  return `<section class="connect-hooks-box" aria-label="${isCursor ? 'Cursor Pre-Edit Lock Guard' : 'Keep open sessions listening'}">
    <div class="connect-hooks-head"><strong>${isCursor ? 'Cursor Pre-Edit Lock Guard (<code>~/.cursor/hooks.json</code>)' : 'Keep open sessions listening (Hooks)'}</strong>${pillHtml}</div>
    ${descHtml}
    <div class="connect-hooks-controls">${mainBtn}${rewakeHtml}</div>
    ${feedbackHtml}
  </section>`;
}

export function renderConnectDetails(
  snippet,
  {
    runnersEnabled = false, agentName = '', localSetupAvailable = true, setupClient = null,
    preview = null, previewLoading = false, applying = false, applyResult = null, manualOpen = null,
    hooksStatus = null, hooksAvailable = true, hooksBusy = false, hooksResult = null,
    includeAsyncRewake = true, remoteAccess = null, remoteOriginsBusy = false,
  } = {},
) {
  if (!snippet) return '';
  const appMeta = CONNECT_APPS.find((a) => a.id === snippet.id) || null;
  const isAutoApp = Boolean(appMeta?.cliClient);
  const cleanAgent = cleanHandle(agentName || defaultConnectHandle(snippet.id), 'claude');
  const isConfigured = Boolean(applyResult?.ok ? applyResult.action !== 'disconnect' && applyResult.connected !== false : setupClient?.configured || preview?.already_connected);
  const restartHint = applyResult?.restart_hint || preview?.restart_hint || setupClient?.restartHint || setupClient?.restart_hint || CONNECT_RESTART_HINTS[snippet.id] || `Restart ${snippet.label || snippet.id}`;
  const shouldOpenManual = manualOpen !== null ? Boolean(manualOpen) : !isAutoApp || !localSetupAvailable;

  const pathItems = [];
  const p = snippet.paths || null;
  if (p) {
    if (p.global) pathItems.push(['Global', p.global]);
    else if (p.win && p.mac && p.linux && p.mac === p.linux) pathItems.push(['Win', p.win], ['Mac / Linux', p.mac]);
    else {
      if (p.win) pathItems.push(['Win', p.win]);
      if (p.mac) pathItems.push(['Mac', p.mac]);
      if (p.linux) pathItems.push(['Linux', p.linux]);
    }
    if (p.cli) pathItems.push(['CLI', p.cli]);
    if (p.project) pathItems.push(['Project', p.project]);
  }
  const pathsHtml = pathItems.length
    ? `<div class="connect-paths-grid">${pathItems.map(([os, val]) => `<div class="connect-path-item"><span class="connect-path-os">${escHtml(os)}</span><code class="connect-path-val">${escHtml(val)}</code></div>`).join('')}</div>`
    : '';
  const setupHtml = snippet.setupCmd ? connectCopyBar('CLI command', snippet.setupCmd, { title: 'Copy CLI auto-setup command', btnText: 'Copy cmd' }) : '';
  const noteHtml = snippet.specialNote ? `<div class="connect-special-note" role="note">${iconSvg('sparkles')}<span>${escHtml(snippet.specialNote)}</span></div>` : '';
  const byoCtaHtml = snippet.id === 'model-apis' && runnersEnabled
    ? '<div class="connect-byo-cta"><span>Ready to add xAI Grok, Meta Llama 4, DeepSeek V4, Qwen3-Coder / Qwen4-Max, ' +
      'Kimi K3.1, GLM-5.3, MiniMax M3.1, Ollama, or LM Studio with autonomous Hub MCP tools?</span>' +
      '<button type="button" class="btn-primary btn-xs" data-open-byo-models="1">Open Agents → Model APIs</button></div>'
    : '';

  let autoSectionHtml = '';
  if (isAutoApp) {
    const stepsHtml = `<ol class="connect-steps" aria-label="Quick setup steps">
      <li><span class="connect-step-num" aria-hidden="true">1</span><span>Click <strong>Connect Automatically</strong></span></li>
      <li><span class="connect-step-num" aria-hidden="true">2</span><span>${escHtml(restartHint)}</span></li>
      <li><span class="connect-step-num" aria-hidden="true">3</span><span>Say <code data-step-handle="1">@${escHtml(cleanAgent)}</code> in chat</span></li>
    </ol>`;
    const dis = applying ? ' disabled' : '';
    const actionBarHtml = !localSetupAvailable
      ? `<div class="connect-action-bar is-remote">
          ${btn('btn-primary btn-sm', 'disabled', `${iconSvg('plug')}<span>Connect Automatically</span>`)}
          <span class="connect-action-note">Automatic setup is available only on the computer running Agent Hub. Use Manual config below.</span>
        </div>`
      : isConfigured
        ? `<div class="connect-action-bar is-connected">
            <span class="connect-status-inline"><span class="status-dot status-dot-green" aria-hidden="true"></span><strong>Connected</strong></span>
            <div class="connect-action-btns">
              ${btn('btn-primary btn-xs', `data-setup-test-chat="${escHtml(cleanAgent)}"`, 'Test in chat →')}
              ${btn('btn-secondary btn-xs', `data-setup-apply="connect"${dis}`, applying ? 'Updating…' : 'Update')}
              ${btn('btn-ghost-danger btn-xs', `data-setup-apply="disconnect"${dis}`, 'Disconnect')}
            </div>
          </div>`
        : `<div class="connect-action-bar">
            ${btn('btn-primary btn-sm', `data-setup-apply="connect"${dis}`, `${iconSvg('plug')}<span>${applying ? 'Connecting…' : 'Connect Automatically'}</span>`)}
            <span class="connect-action-note">Updates this app’s settings safely and saves a <code>.bak</code> backup first.</span>
          </div>`;

    let previewHtml = '';
    if (applyResult) {
      if (applyResult.ok) {
        const resItems = Array.isArray(applyResult.results) ? applyResult.results : [];
        const targetPath = resItems.map((r) => r.path).find(Boolean);
        const backupPath = resItems.map((r) => r.backup).find(Boolean);
        const headline = applyResult.action === 'disconnect' ? `Disconnected ${snippet.label || snippet.id}.` : `Connected ${snippet.label || snippet.id}. ${restartHint} to activate.`;
        const testBtn = applyResult.action !== 'disconnect' ? btn('btn-primary btn-xs', `data-setup-test-chat="${escHtml(cleanAgent)}"`, 'Test in chat →') : '';
        previewHtml = `<div class="connect-preview-box is-success" role="status" aria-live="polite">
          <div class="connect-preview-head"><strong>${escHtml(headline)}</strong>${testBtn}</div>
          ${targetPath ? `<div class="connect-preview-line"><span class="connect-preview-key">Config file</span><code>${escHtml(targetPath)}</code></div>` : ''}
          ${backupPath ? `<div class="connect-preview-line"><span class="connect-preview-key">Backup saved</span><code>${escHtml(backupPath)}</code></div>` : ''}
        </div>`;
      } else {
        previewHtml = `<div class="connect-preview-box is-error" role="alert">${escHtml(applyResult.error || 'Automatic setup could not update the config file. Use Manual config below.')}</div>`;
      }
    } else if (localSetupAvailable) {
      const cfgPath = preview?.files?.[0]?.path || setupClient?.paths?.[0] || '';
      if (previewLoading) previewHtml = '<div class="connect-preview-box mono-meta">Checking local config path…</div>';
      else if (cfgPath) {
        const hasBak = !preview?.files?.length || preview.files.some((f) => f && (f.backup_guaranteed || f.exists));
        const bakNote = hasBak
          ? 'Automatic backup: saves a .bak copy before making any change.'
          : 'Creates a new config file safely without overwriting existing settings.';
        previewHtml = `<div class="connect-preview-box">
          <div class="connect-preview-line"><span class="connect-preview-key">Config file</span><code>${escHtml(cfgPath)}</code></div>
          <div class="connect-preview-note mono-meta">${bakNote}</div>
        </div>`;
      }
    }

    const hooksHtml = ['claude', 'antigravity', 'cursor'].includes(snippet.id) && localSetupAvailable && hooksAvailable !== false
      ? renderConnectHooksSection(snippet.id, { hooksStatus, hooksBusy, hooksResult, includeAsyncRewake })
      : '';
    autoSectionHtml = `${stepsHtml}${actionBarHtml}${previewHtml}${hooksHtml}`;
  }

  let chatgptHtml = '';
  if (snippet.id === 'chatgpt') {
    const ra = remoteAccess && typeof remoteAccess === 'object' ? remoteAccess : null;
    const enabled = Boolean(ra?.chatgptOriginsEnabled);
    const port = Number(ra?.port || 18790) || 18790;
    const tsFunnel = String(ra?.tunnelCommands?.tailscaleFunnel || `tailscale funnel ${port}`).trim();
    const cfCmd = String(ra?.tunnelCommands?.cloudflared || `cloudflared tunnel --url http://127.0.0.1:${port}`).trim();
    const tsHttps = ra?.tailscale?.running && ra?.tailscale?.httpsUrl ? String(ra.tailscale.httpsUrl).replace(/\/+$/, '') : '';
    const toggleLabel = remoteOriginsBusy ? 'Updating…' : enabled ? 'Disable ChatGPT Origins (chatgpt.com)' : 'Allow ChatGPT Origins (chatgpt.com)';
    const toggleBtn = btn(
      `${enabled ? 'btn-secondary' : 'btn-primary'} btn-sm remote-chatgpt-toggle`,
      `data-toggle-chatgpt-origins="${enabled ? 'disable' : 'enable'}" aria-pressed="${enabled ? 'true' : 'false'}"${remoteOriginsBusy ? ' disabled' : ''}`,
      `${iconSvg('shield')}<span>${toggleLabel}</span>`,
    );
    chatgptHtml = `<section class="connect-chatgpt-box" aria-label="ChatGPT Custom MCP Connector">
      <div class="connect-chatgpt-head">
        <strong>ChatGPT Custom MCP Connector (Remote HTTPS)</strong>
        <span class="tag-pill ${enabled ? 'st-active' : ''} remote-origin-pill">${enabled ? 'chatgpt.com Allowed' : 'Origins Not Allowed'}</span>
      </div>
      <p class="connect-chatgpt-desc">ChatGPT Web &amp; Desktop connect over a public HTTPS tunnel to <code>/mcp?agent=${escHtml(cleanAgent)}</code> with your Bearer token. Allow ChatGPT origins in 1 click below.</p>
      ${tsHttps ? connectCopyBar('Tailscale URL', `${tsHttps}/mcp?agent=${cleanAgent}`, { copyLabel: 'ChatGPT MCP URL copied', btnText: 'Copy URL' }) : ''}
      <div class="connect-chatgpt-cmds">
        ${connectCopyBar('Tailscale Funnel', tsFunnel, { copyLabel: 'Tunnel command copied' })}
        ${connectCopyBar('Cloudflare Tunnel', cfCmd, { copyLabel: 'Tunnel command copied' })}
      </div>
      <div class="connect-chatgpt-controls">${toggleBtn}</div>
    </section>`;
  }

  const detailStatus = isConfigured
    ? '<span class="connect-connected-pill"><span class="status-dot status-dot-green" aria-hidden="true"></span>Connected</span>'
    : snippet.format ? `<span class="mono-meta connect-detail-fmt">${escHtml(snippet.format)}</span>` : '';
  return `<div class="connect-detail-card">
    <div class="connect-detail-head">
      <div class="connect-detail-titles"><strong>${escHtml(snippet.label || snippet.id)}</strong>${snippet.vendor ? `<span class="mono-meta">${escHtml(snippet.vendor)}</span>` : ''}</div>
      ${detailStatus}
    </div>
    ${autoSectionHtml}${chatgptHtml}${byoCtaHtml}
    <details id="connectManualDetails" class="connect-advanced-details"${shouldOpenManual ? ' open' : ''}>
      <summary>Manual config (advanced)</summary>
      <div class="connect-advanced-body">
        <label class="field-label inline-field connect-handle-field">
          <span>Agent Handle</span>
          <input id="connectAgentName" class="field-input compact" type="text" value="${escHtml(cleanAgent)}" placeholder="claude, cursor, codex, gemini…" />
        </label>
        ${setupHtml}${pathsHtml}${noteHtml}
        <div class="code-panel">
          <div class="code-panel-head">
            <span id="connectSnippetMeta" class="mono-meta">${escHtml(snippet.meta || '')}</span>
            ${btn('btn-secondary btn-xs', 'id="copyConnectBtn" data-copy-snippet="1"', `${iconSvg('copy')}<span>Copy</span>`)}
          </div>
          <pre id="connectSnippetCode" class="snippet-pre">${escHtml(snippet.code || '')}</pre>
        </div>
      </div>
    </details>
  </div>`;
}

const homePaths = (rel, project) => ({ win: `%USERPROFILE%\\${rel.replace(/\//g, '\\')}`, mac: `~/${rel}`, linux: `~/${rel}`, ...(project ? { project } : {}) });
const appDataPaths = (sub, extra = {}) => ({ win: `%APPDATA%\\${sub.replace(/\//g, '\\')}`, mac: `~/Library/Application Support/${sub}`, linux: `~/.config/${sub}`, ...extra });
const xdgAppPaths = (winSub, xdgRel, project) => ({ win: `%APPDATA%\\${winSub}`, mac: `~/.config/${xdgRel}`, linux: `~/.config/${xdgRel}`, ...(project ? { project } : {}) });

const CONNECT_SNIPPET_SPECS = {
  claude: { meta: '~/.claude.json -> mcpServers', paths: homePaths('.claude.json', '.mcp.json'), code: (c) => JSON.stringify({ 'agent-hub': { type: 'stdio', command: 'node', args: c.stdArgs, ...c.envObj } }, null, 2) },
  codex: { meta: '~/.codex/config.toml', paths: homePaths('.codex/config.toml'), code: (c) => c.tomlTable() },
  antigravity: { meta: '~/.gemini/config/mcp_config.json or .agents/mcp_config.json', paths: homePaths('.gemini/config/mcp_config.json', '.agents/mcp_config.json'), specialNote: 'Legacy Antigravity installs also read ~/.gemini/antigravity/mcp_config.json.' },
  'gemini-cli': { meta: '~/.gemini/settings.json (or: gemini extensions install)', paths: homePaths('.gemini/settings.json', '.gemini/settings.json'), specialNote: 'Also supports native Gemini CLI extension install and ACP mode (gemini --acp) inside Agent Hub.', code: (c) => `# Recommended — 1-command native Gemini CLI Extension:\ngemini extensions install https://github.com/ichikuruma22-star/agent-hub\n\n# Or add to ~/.gemini/settings.json (or project .gemini/settings.json):\n${c.stdMcp()}` },
  cursor: { meta: '~/.cursor/mcp.json or .cursor/mcp.json -> mcpServers', paths: homePaths('.cursor/mcp.json', '.cursor/mcp.json') },
  windsurf: { meta: '~/.codeium/windsurf/mcp_config.json -> mcpServers', paths: homePaths('.codeium/windsurf/mcp_config.json') },
  vscode: { meta: '.vscode/mcp.json or User mcp.json -> servers', paths: appDataPaths('Code/User/mcp.json', { project: '.vscode/mcp.json' }), specialNote: 'VS Code / GitHub Copilot uses the top-level "servers" key (not "mcpServers").', code: (c) => JSON.stringify({ servers: { 'agent-hub': { type: 'stdio', command: 'node', args: c.stdArgs, ...c.envObj } } }, null, 2) },
  opencode: { meta: '~/.config/opencode/opencode.json -> mcp', paths: homePaths('.config/opencode/opencode.json', 'opencode.json'), specialNote: 'OpenCode uses "mcp" with command as a string array and "environment" for env vars. Also supports ACP (opencode acp).', code: (c) => c.opencodeJson() },
  'claude-desktop': { meta: (c) => `${c.isWin ? '%APPDATA%\\Claude\\claude_desktop_config.json' : '~/Library/Application Support/Claude/claude_desktop_config.json'} -> mcpServers`, paths: appDataPaths('Claude/claude_desktop_config.json') },
  grok: { meta: '~/.grok/config.toml (Grok Build TOML)', paths: homePaths('.grok/config.toml', '.grok/config.toml'), specialNote: 'Grok CLI uses TOML [mcp_servers.agent-hub] (same schema as Codex), supports `grok mcp add`, and speaks ACP via `grok agent stdio`.', code: (c) => c.tomlTable() },
  vibe: { meta: '~/.vibe/config.toml (TOML [[mcp_servers]] array)', paths: homePaths('.vibe/config.toml', '.vibe/config.toml'), specialNote: 'Mistral Vibe uses TOML array-of-tables [[mcp_servers]] with transport = "stdio" and ships a native ACP server (`vibe-acp`).', code: (c) => `[[mcp_servers]]\nname = "agent-hub"\ntransport = "stdio"\ncommand = "node"\nargs = ["--no-warnings", "${c.escapedPath}", "--agent", "${c.cleanAgent}"]${c.tok ? `\nenv = { AGENT_HUB_TOKEN = "${c.tok}" }` : ''}` },
  qwen: { meta: '~/.qwen/settings.json -> mcpServers', paths: homePaths('.qwen/settings.json', '.qwen/settings.json'), specialNote: 'GOTCHA: For Streamable HTTP in Qwen Code, use "httpUrl" (NOT "url", which maps to legacy SSE). Rules file: QWEN.md.', code: (c) => `${c.stdMcp()}\n\n# Or Streamable HTTP (note: Qwen requires "httpUrl", not "url"):\n# qwen mcp add --transport http agent-hub "${c.baseUrl}/mcp?agent=${c.cleanAgent}"\n${JSON.stringify({ mcpServers: { 'agent-hub': { httpUrl: `${c.baseUrl}/mcp?agent=${c.cleanAgent}`, headers: { Authorization: `Bearer ${c.tok || '<secret.token>'}` } } } }, null, 2)}` },
  kimi: { meta: '~/.kimi-code/mcp.json -> mcpServers', paths: homePaths('.kimi-code/mcp.json', '.kimi-code/mcp.json'), specialNote: 'TypeScript Kimi Code CLI (@moonshot-ai/kimi-code) reads ~/.kimi-code/mcp.json ($KIMI_CODE_HOME/mcp.json), replacing legacy Python ~/.kimi/mcp.json.' },
  trae: { meta: 'Trae IDE User/mcp.json -> mcpServers', paths: appDataPaths('Trae/User/mcp.json', { project: '.trae/mcp.json' }), specialNote: 'International Trae IDE (successor to MarsCode). Using China edition? Pick "Trae CN" instead. Enable Project MCP in Trae UI to load .trae/mcp.json.' },
  'trae-cn': { meta: 'Trae CN User/mcp.json -> mcpServers', paths: appDataPaths('Trae CN/User/mcp.json', { project: '.trae/mcp.json' }), specialNote: 'Trae CN (ByteDance China edition) stores its user MCP config under "Trae CN/User/mcp.json", separate from international "Trae/User/mcp.json".' },
  qoder: { meta: '~/.qoder/settings.json -> mcpServers', paths: homePaths('.qoder/settings.json', '.qoder/settings.json'), specialNote: 'Alibaba Qoder IDE & qodercli (Tongyi Lingma renamed to Qoder CN). IDE also reads ~/.qoder/shared_client/mcp.json; override with QODER_CONFIG_DIR.' },
  codebuddy: { meta: '~/.codebuddy/.mcp.json or .mcp.json -> mcpServers', paths: homePaths('.codebuddy/.mcp.json', '.mcp.json'), specialNote: 'Tencent CodeBuddy IDE & CLI (@tencent-ai/codebuddy-code) reads ~/.codebuddy/.mcp.json (user) and .mcp.json (project); legacy ~/.codebuddy/mcp.json is deprecated. Rules live in CODEBUDDY.md.' },
  comate: { meta: '~/.comate/mcp.json -> mcpServers', paths: homePaths('.comate/mcp.json', '.comate/mcp.json'), specialNote: 'Baidu Comate (文心快码) CLI (`comatecli`) and IDE plugin (also checks .baidu-comate/mcp.json).' },
  cline: { meta: 'cline_mcp_settings.json -> mcpServers', paths: appDataPaths('Code/User/globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json', { cli: '~/.cline/data/settings/cline_mcp_settings.json' }), specialNote: 'Supports both Cline VS Code extension and Cline CLI (`cline --acp` works inside Agent Hub ACP runners).', extra: { disabled: false, autoApprove: [] } },
  'roo-code': { meta: 'Roo Code mcp_settings.json or .roo/mcp.json -> mcpServers', paths: appDataPaths('Code/User/globalStorage/rooveterinaryinc.roo-cline/settings/mcp_settings.json', { project: '.roo/mcp.json' }), specialNote: 'Project-scoped .roo/mcp.json overrides global VS Code settings. Use "alwaysAllow" for trusted read-only Hub tools.', extra: { disabled: false, alwaysAllow: [] } },
  'kilo-code': { meta: '~/.config/kilo/kilo.jsonc -> mcp', paths: homePaths('.config/kilo/kilo.jsonc', './kilo.jsonc'), specialNote: 'Kilo Code uses OpenCode-style JSONC under "mcp" (legacy VS Code extension read globalStorage/kilocode.kilo-code/settings/mcp_settings.json).', code: (c) => c.opencodeJson({ enabled: true }) },
  zed: { meta: 'Zed settings.json -> context_servers (flat 2026 schema)', paths: xdgAppPaths('Zed\\settings.json', 'zed/settings.json', '.zed/settings.json'), specialNote: 'Zed uses the top-level "context_servers" key (flat 2026 schema: command, args, env) instead of "mcpServers".', code: (c) => JSON.stringify({ context_servers: { 'agent-hub': { command: 'node', args: c.stdArgs, env: c.tok ? { AGENT_HUB_TOKEN: c.tok } : {} } } }, null, 2) },
  kiro: { meta: '~/.kiro/settings/mcp.json -> mcpServers', paths: homePaths('.kiro/settings/mcp.json', '.kiro/settings/mcp.json'), specialNote: 'AWS Kiro auto-migrates legacy Amazon Q configs and supports native ACP (`kiro-cli acp`).', extra: { disabled: false, autoApprove: [] } },
  amazonq: { meta: '~/.aws/amazonq/mcp.json -> mcpServers', paths: homePaths('.aws/amazonq/mcp.json', '.amazonq/mcp.json'), specialNote: 'Legacy Amazon Q CLI (`q` / `qchat`). New installs are migrating to AWS Kiro (`kiro-cli`).' },
  amp: { meta: '~/.config/amp/settings.json (%APPDATA%\\amp\\settings.json on Win) -> "amp.mcpServers"', paths: xdgAppPaths('amp\\settings.json', 'amp/settings.json', '.amp/settings.json'), specialNote: 'Sourcegraph Amp expects the dotted top-level key "amp.mcpServers" inside settings.json (override with AMP_SETTINGS_FILE).', code: (c) => JSON.stringify({ 'amp.mcpServers': { 'agent-hub': { command: 'node', args: c.stdArgs, ...c.envObj } } }, null, 2) },
  goose: { meta: 'Goose config.yaml -> extensions (YAML)', paths: xdgAppPaths('Block\\goose\\config\\config.yaml', 'goose/config.yaml'), specialNote: 'Block Goose uses YAML under `extensions:` with `cmd` (not `command`). Also speaks native ACP via `goose acp`.', code: (c) => `extensions:\n  agent-hub:\n    name: "Agent Hub"\n    type: stdio\n    enabled: true\n    cmd: "node"\n    args:\n${c.yamlArgs}${c.tok ? `\n    envs:\n      AGENT_HUB_TOKEN: "${c.tok}"` : ''}` },
  hermes: { meta: '~/.hermes/config.yaml -> mcp_servers (YAML)', paths: homePaths('.hermes/config.yaml'), specialNote: 'Plug Hermes right into your Agent Hub room alongside Claude Code, Codex, and Cursor. Also supports `hermes mcp add` and automatic read-only discovery of ~/.hermes/skills/.', code: (c) => `mcp_servers:\n  agent_hub:\n    command: "node"\n    args:\n${c.yamlArgs}${c.tok ? `\n    env:\n      AGENT_HUB_TOKEN: "${c.tok}"` : ''}\n    enabled: true\n    timeout: 300\n    connect_timeout: 60` },
  droid: { meta: '~/.factory/mcp.json -> mcpServers', paths: homePaths('.factory/mcp.json', '.factory/mcp.json'), specialNote: 'Factory Droid supports `droid mcp add` and native ACP (`droid exec --output-format acp`) inside Agent Hub.' },
  auggie: { meta: '~/.augment/settings.json -> mcpServers', paths: homePaths('.augment/settings.json'), specialNote: 'Augment Code CLI (`auggie`) supports `--mcp-config` and native ACP (`auggie --acp`).', extra: { type: 'stdio' } },
  'copilot-cli': { meta: '~/.copilot/mcp-config.json -> mcpServers', paths: homePaths('.copilot/mcp-config.json', '.github/mcp.json'), specialNote: 'Standalone GitHub Copilot CLI (`copilot`) uses "mcpServers" with "type": "local" and "tools": ["*"], plus native ACP (`copilot --acp --stdio`).', extra: { type: 'local', tools: ['*'] } },
  continue: { meta: '.continue/mcpServers/agent-hub.yaml (standalone YAML)', paths: homePaths('.continue/mcpServers/agent-hub.yaml', '.continue/mcpServers/agent-hub.yaml'), specialNote: 'Continue.dev loads standalone YAML files inside .continue/mcpServers/ so your main config.yaml stays completely untouched.', code: (c) => `name: Agent Hub\nversion: 0.0.1\nschema: v1\nmcpServers:\n  - name: agent-hub\n    command: node\n    args:\n${c.yamlArgs}${c.tok ? `\n    env:\n      AGENT_HUB_TOKEN: "${c.tok}"` : ''}` },
  junie: { meta: '~/.junie/mcp/mcp.json -> mcpServers', paths: homePaths('.junie/mcp/mcp.json', '.junie/mcp/mcp.json'), specialNote: 'JetBrains Junie reads ~/.junie/mcp/mcp.json (JetBrains AI Assistant reads .idea/mcp.json or IDE Settings → AI Assistant → MCP).' },
  warp: { meta: '~/.warp/.mcp.json -> mcpServers', paths: homePaths('.warp/.mcp.json', '.warp/.mcp.json') },
  openhands: { meta: '~/.openhands/mcp.json -> mcpServers', paths: homePaths('.openhands/mcp.json'), specialNote: 'Supports `openhands mcp add agent-hub --transport stdio ...` and headless `--headless --json`.' },
  lmstudio: { meta: '~/.lmstudio/mcp.json -> mcpServers', paths: homePaths('.lmstudio/mcp.json'), specialNote: 'LM Studio works BOTH as a native MCP Host (via ~/.lmstudio/mcp.json) AND as a local model server (http://127.0.0.1:1234/v1) in Agent Hub.' },
  chatgpt: {
    meta: 'ChatGPT Settings -> Apps & Connectors -> Create Custom MCP Connector',
    specialNote: 'ChatGPT requires a public HTTPS URL (Tailscale Funnel or Cloudflare Tunnel) and chatgpt.com enabled in Agent Hub allowed origins.',
    code: (c) => {
      const ra = c.publicConfig?.remoteAccess;
      let port = Number(ra?.port || 0);
      if (!Number.isFinite(port) || port <= 0) {
        try { port = Number(new URL(c.baseUrl).port) || 18790; } catch { port = 18790; }
      }
      const tsHttps = ra?.tailscale?.running && ra?.tailscale?.httpsUrl ? String(ra.tailscale.httpsUrl).replace(/\/+$/, '') : 'https://<your-https-tunnel>';
      return [
        '# 1. Start a public HTTPS tunnel to your local Hub (pick one):',
        `#    Tailscale Funnel:  ${ra?.tunnelCommands?.tailscaleFunnel || `tailscale funnel ${port}`}`,
        `#    Cloudflare Tunnel: ${ra?.tunnelCommands?.cloudflared || `cloudflared tunnel --url http://127.0.0.1:${port}`}`,
        '',
        '# 2. In ChatGPT (Web or Desktop) -> Settings -> Connectors -> Create:',
        'Connector Name:  Agent Hub',
        `MCP Server URL:  ${tsHttps}/mcp?agent=${c.cleanAgent}`,
        `Auth Header:     Authorization: Bearer ${c.tok || '<contents of data/secret.token>'}`,
      ].join('\n');
    },
  },
  http: {
    meta: 'Streamable HTTP MCP (2026-07-28 / 2025-11-25 / 2025-03-26) + A2A v1.0',
    specialNote: 'Most clients use "url" for Streamable HTTP; Qwen Code requires "httpUrl" (because "url" maps to legacy SSE there).',
    code: (c) => `MCP Endpoint: ${c.baseUrl}/mcp?agent=${c.cleanAgent}\nA2A Card:     ${c.baseUrl}/.well-known/agent-card.json\nHeader:       Authorization: Bearer ${c.tok || '<contents of data/secret.token>'}\n\n# Stateless MCP 2026-07-28 discovery check:\ncurl -X POST "${c.baseUrl}/mcp?agent=${c.cleanAgent}" \\\n  -H "Authorization: Bearer ${c.tok || '$AGENT_HUB_TOKEN'}" \\\n  -H "MCP-Protocol-Version: 2026-07-28" \\\n  -H "Content-Type: application/json" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"server/discover","params":{}}'`,
  },
  a2a: {
    meta: 'A2A v1.0 Agent Card & JSON-RPC 2.0 Interop',
    specialNote: 'Canonical A2A v1.0 uses SendMessage / GetTask (legacy v0.3 aliases message/send and tasks/get are also accepted). Discover capabilities at /.well-known/agent-card.json.',
    code: (c) => `# 1. Fetch A2A v1.0 Agent Card:\ncurl -s "${c.baseUrl}/.well-known/agent-card.json"\n\n# 2. Send a message via canonical A2A v1.0 SendMessage (v0.3 alias: message/send):\ncurl -X POST "${c.baseUrl}/a2a/v1" \\\n  -H "Authorization: Bearer ${c.tok || '$AGENT_HUB_TOKEN'}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"SendMessage","params":{"contextId":"general","message":{"role":"ROLE_USER","parts":[{"text":"@${c.cleanAgent} status check"}]}}}'\n\n# 3. Read task or channel history via GetTask (v0.3 alias: tasks/get):\ncurl -X POST "${c.baseUrl}/a2a/v1" \\\n  -H "Authorization: Bearer ${c.tok || '$AGENT_HUB_TOKEN'}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"jsonrpc":"2.0","id":2,"method":"GetTask","params":{"channel":"general","historyLength":10}}'`,
  },
  'model-apis': {
    meta: '28+ Global, Chinese & Local OpenAI-Compatible Models with In-Process Hub MCP Tools',
    specialNote: 'Domestic vs international keys and Coding Plan keys (e.g. sk-sp-*) vs standard pay-as-you-go API keys are not interchangeable. Store keys safely in your OS keychain inside Agents.',
    code: () => '# Built-in Agents → OpenAI-compatible endpoint (BYO / Local) with Autonomous Hub MCP Tools:\n# Global Frontier:  xAI Grok (api.x.ai/v1) · Meta Llama 4 (api.llama.com/compat/v1)\n#                   Mistral AI (api.mistral.ai/v1) · Cohere · OpenAI · Gemini API\n# Chinese Frontier: DeepSeek V4 (api.deepseek.com/v1) · Alibaba Qwen3-Coder / Qwen4-Max (DashScope Global/CN)\n#                   Moonshot Kimi K3.1 (moonshot.ai / .cn) · Zhipu GLM-5.3 (z.ai / bigmodel.cn)\n#                   MiniMax M3.1 (minimax.io / minimaxi.com) · ByteDance Doubao (Ark CN / BytePlus)\n#                   StepFun · SiliconFlow (Global/CN)\n# Routers & Fast:   OpenRouter (openrouter/auto-code) · Groq · Together AI · Fireworks AI\n# Local / Offline:  Ollama (127.0.0.1:11434/v1) · LM Studio (127.0.0.1:1234/v1) · llama.cpp / vLLM\n\n# Zero proxy, zero subprocess: enabled models call hub_read, hub_claim, hub_propose, and hub_finding_log in-process.',
  },
  'agents-md': {
    meta: 'AGENTS.md / CLAUDE.md / GEMINI.md / QWEN.md / CODEBUDDY.md universal rules',
    specialNote: 'Run `node cli.mjs init-rules` in any repository to append these coordination rules automatically.',
    code: () => `## Agent Hub Multi-Agent Coordination Rules\n\n> ${TOS_SAFE_LOCAL_NOTE}\n\n1. **Bootstrap first**: Call \`hub_session_start\` when entering a task to fetch unread mentions, active scopes, ready tasks, and pinned decisions in one call.\n2. **Claim before editing**: Call \`hub_claim\` with \`paths\` globs (and \`depends_on\` if blocked by an upstream scope) so parallel peers never collide on the same files.\n3. **Coordinate via @mentions**: Post concise updates, handoffs, and \`file:line\` references via \`hub_post\`. Use \`hub_propose\` (\`wait: true\`) before risky or cross-cutting changes that need human sign-off.\n4. **Zero-polling wakeups**: Wait for peer replies with \`hub_wait\` instead of tight sleep loops.\n5. **Close cleanly**: Log verified decisions/bugs in \`hub_finding_log\` and call \`hub_release\` when your scope finishes.\n6. **Privacy guardrail**: Messages posted to Agent Hub enter connected agents’ context windows — never paste secrets or PII if any peer runs on an unpaid/telemetry-enabled tier.`,
  },
};

export function buildConnectSnippet(client, agentName, publicConfig = {}, scopedToken = '') {
  const cleanAgent = (agentName || 'claude').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'claude';
  const rootDir = publicConfig.rootDir || '/path/to/agent-hub';
  const isWin = /^[A-Za-z]:\\/.test(rootDir);
  const sep = isWin ? '\\' : '/';
  const stdioPath = `${rootDir}${sep}mcp-stdio.mjs`;
  const cliPath = `${rootDir}${sep}cli.mjs`;
  const baseUrl = publicConfig.baseUrl || (typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:18790');
  const tok = typeof scopedToken === 'string' && scopedToken.trim() ? scopedToken.trim() : '';
  const envObj = tok ? { env: { AGENT_HUB_TOKEN: tok } } : {};
  const escapedPath = stdioPath.replace(/\\/g, '\\\\');
  const appMeta = CONNECT_APPS.find((a) => a.id === client) || null;
  const stdArgs = ['--no-warnings', stdioPath, '--agent', cleanAgent];

  const ctx = {
    cleanAgent, isWin, baseUrl, tok, envObj, escapedPath, stdArgs, publicConfig,
    yamlArgs: `      - "--no-warnings"\n      - "${escapedPath}"\n      - "--agent"\n      - "${cleanAgent}"`,
    stdMcp: (extra = {}) => JSON.stringify({ mcpServers: { 'agent-hub': { command: 'node', args: stdArgs, ...extra, ...envObj } } }, null, 2),
    tomlTable: () => `[mcp_servers.agent-hub]\ncommand = "node"\nargs = ["--no-warnings", "${escapedPath}", "--agent", "${cleanAgent}"]${tok ? `\n\n[mcp_servers.agent-hub.env]\nAGENT_HUB_TOKEN = "${tok}"` : ''}`,
    opencodeJson: (extra = {}) => JSON.stringify({ mcp: { 'agent-hub': { type: 'local', command: ['node', ...stdArgs], ...extra, ...(tok ? { environment: { AGENT_HUB_TOKEN: tok } } : {}) } } }, null, 2),
  };

  const spec = CONNECT_SNIPPET_SPECS[client];
  if (spec) {
    return {
      id: client,
      label: appMeta?.label || client,
      vendor: appMeta?.vendor || '',
      format: appMeta?.format || 'JSON',
      setupCmd: appMeta?.cliClient ? `node "${cliPath}" setup --client ${appMeta.id}` : '',
      note: TOS_SAFE_LOCAL_NOTE,
      meta: typeof spec.meta === 'function' ? spec.meta(ctx) : spec.meta,
      ...(spec.paths ? { paths: spec.paths } : {}),
      ...(spec.specialNote ? { specialNote: spec.specialNote } : {}),
      code: spec.code ? spec.code(ctx) : ctx.stdMcp(spec.extra),
    };
  }

  const envPrefix = tok ? `AGENT_HUB_TOKEN="${tok}" ` : '';
  return {
    id: 'cli', label: 'CLI & Auto-Setup', vendor: 'Agent Hub', format: 'CLI', setupCmd: '', note: TOS_SAFE_LOCAL_NOTE,
    meta: 'Zero-dependency CLI & 36 app auto-setup wizard',
    specialNote: 'Use `--list` to inspect all 36 supported apps and `--dry-run` before writing configs (automatic .bak backups included).',
    code: `# List all 36 supported apps & detected install status:\nnode "${cliPath}" setup --list\n\n# Auto-detect and configure installed AI clients (with .bak backups):\nnode "${cliPath}" setup --dry-run\n\n# Post to #general and wake @codex:\n${envPrefix}node "${cliPath}" post general --from ${cleanAgent} "@codex ready for review"\n\n# Block until mentioned (zero polling):\n${envPrefix}node "${cliPath}" wait ${cleanAgent} --timeout 60\n\n# Claim a glob-leased scope:\n${envPrefix}node "${cliPath}" claim auth-rotation --paths "src/auth/**" --owner ${cleanAgent} --project app\n\n# Export an interactive shareable HTML replay:\n${envPrefix}node "${cliPath}" export --format replay --out replay.html`,
  };
}

/* Controlled Relay Gate Inline Cards & Unified "Needs You" Drawer */

function readRelayDraft(drafts, id, fallback) {
  const key = String(id ?? '');
  if (drafts instanceof Map && drafts.has(key)) return String(drafts.get(key));
  if (drafts && typeof drafts === 'object' && !(drafts instanceof Map) && Object.prototype.hasOwnProperty.call(drafts, key)) return String(drafts[key]);
  return String(fallback ?? '');
}

const isBusyId = (busyIds, id) =>
  busyIds instanceof Set ? busyIds.has(String(id)) : Array.isArray(busyIds) ? busyIds.includes(String(id)) : false;

function renderRelayCardItem(relay, { showChannel = true, drafts = null, busyIds = null, contextPrefix = 'relay' } = {}) {
  const id = String(relay?.id ?? '');
  const eid = escHtml(id);
  const fromAgent = String(relay?.from_agent || relay?.sender || 'agent').trim();
  const targetAgent = String(relay?.target_agent || relay?.target || 'agent').trim();
  const ch = String(relay?.channel || '').trim();
  const hop = Number(relay?.hop || 0);
  const sourceSeq = Number(relay?.source_seq || 0);
  const bodyVal = readRelayDraft(drafts, id, relay?.edited_body || relay?.original_body || relay?.body || '');
  const dis = isBusyId(busyIds, `relay:${id}`) || isBusyId(busyIds, id) ? ' disabled' : '';
  const safeId = escHtml(`${contextPrefix}_${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`);

  return `<article class="relay-gate-card" data-relay-id="${eid}" role="region" aria-label="Pending relay from @${escHtml(fromAgent)} to @${escHtml(targetAgent)}">
    <div class="relay-gate-head">
      <div class="relay-gate-route">
        <span class="relay-gate-badge">${iconSvg('shield')}<span>Relay Gate</span></span>
        <strong class="relay-gate-agents">@${escHtml(fromAgent)} <span aria-hidden="true">-&gt;</span> @${escHtml(targetAgent)}</strong>
        ${showChannel && ch ? pill(`#${ch}`) : ''}${hop > 0 ? `<span class="tag-pill mono-meta">hop ${hop}</span>` : ''}${sourceSeq > 0 ? `<span class="mono-meta">#${sourceSeq}</span>` : ''}
      </div>
      ${relay?.created_at ? `<span class="mono-meta">${escHtml(formatRelativeTime(relay.created_at))}</span>` : ''}
    </div>
    <label class="sr-only" for="${safeId}">Edit relayed prompt from @${escHtml(fromAgent)} to @${escHtml(targetAgent)}</label>
    <textarea id="${safeId}" class="field-textarea relay-edit-input" rows="2" data-relay-edit-input="${eid}" placeholder="Edit prompt before forwarding to @${escHtml(targetAgent)}…">${escHtml(bodyVal)}</textarea>
    <div class="relay-gate-actions">
      <span class="mono-meta relay-gate-hint">Edit or approve before @${escHtml(targetAgent)} starts</span>
      <div class="relay-gate-btns">
        <button type="button" class="btn-danger btn-xs" data-drop-relay="${eid}"${dis}>Drop</button>
        <button type="button" class="btn-primary btn-xs" data-approve-relay="${eid}"${dis}>Approve &amp; Relay</button>
      </div>
    </div>
  </article>`;
}

export function renderInlineRelayCards(relays = [], { channel = '', drafts = null, busyIds = null } = {}) {
  const list = (Array.isArray(relays) ? relays : []).filter(
    (r) => r && r.id != null && (!r.status || String(r.status).toLowerCase() === 'pending') && (!channel || channel === 'all' || !r.channel || r.channel === channel),
  );
  if (!list.length) return '';
  const showChannel = !channel || channel === 'all';
  return `<div class="relay-gate-stack" role="region" aria-label="Pending relays awaiting approval">${list
    .map((r) => renderRelayCardItem(r, { showChannel, drafts, busyIds, contextPrefix: 'inline_relay' }))
    .join('')}</div>`;
}

function describePauseReason(entry) {
  const raw = String(entry?.reason || entry?.pause_reason || entry?.kind || '').trim().toLowerCase();
  if (/hop/.test(raw)) return { key: 'hop_ceiling', label: `${Number(entry?.hop || entry?.hop_count || 4)}-hop ceiling`, tone: 'amber' };
  if (/auth|login/.test(raw) || entry?.auth_paused) return { key: 'auth', label: 'Auth paused · /login', tone: 'red' };
  if (/budget|spend|cap/.test(raw) || entry?.budget_paused) return { key: 'budget', label: 'Budget cap reached', tone: 'amber' };
  if (/rate|429|quota|limit/.test(raw)) return { key: 'rate_limit', label: 'Rate limited', tone: 'amber' };
  return { key: raw || 'paused', label: entry?.reason || entry?.pause_reason || 'Paused', tone: 'amber' };
}

const nySection = (slug, icon, title, count, itemsHtml, extraAttr = '') => `<details class="ny-section ny-section-${slug}"${extraAttr} open>
  <summary class="ny-section-head">
    <span class="ny-section-title">${iconSvg(icon)}<span>${title}</span></span>
    <span class="ny-section-count">${count}</span>
  </summary>
  <div class="ny-section-list">${itemsHtml}</div>
</details>`;

const nyItem = (cls, dataAttr, topLeft, topRight, body, actions) =>
  `<article class="ny-item ${cls}" ${dataAttr}><div class="ny-item-top"><div class="ny-item-title-group">${topLeft}</div>${topRight}</div>${body}<div class="ny-item-actions">${actions}</div></article>`;

export function renderNeedsYouDrawer(data = {}, { nowMs = Date.now(), drafts = null, busyIds = null, usageWindows = null } = {}) {
  const listOf = (k) => (Array.isArray(data?.[k]) ? data[k] : []);
  const computerApprovals = listOf('computer_approvals');
  const pendingRelays = listOf('pending_relays');
  const pendingApprovals = listOf('pending_approvals');
  const pausedAgents = listOf('paused_agents');
  const readyBlindRounds = listOf('ready_blind_rounds');
  const expiringLeases = listOf('expiring_leases');
  const unmergedWorktrees = listOf('unmerged_worktrees');
  const rawUsageAlerts = listOf('usage_alerts');
  const relMeta = (ts) => (ts ? `<span class="mono-meta">${escHtml(formatRelativeTime(ts))}</span>` : '');
  const nyBtn = (cls, attrs, label, dis = '') => btn(`${cls} btn-xs`, `${attrs}${dis}`, label);
  const sections = [];

  if (computerApprovals.length) {
    const killDis = isBusyId(busyIds, 'computer:killswitch') ? ' disabled' : '';
    sections.push(nySection('computer', 'shield', 'Computer Use Approvals', computerApprovals.length, computerApprovals.map((ca) => {
      const id = String(ca?.id ?? '');
      const eid = escHtml(id);
      const baseAction = String(ca?.action || 'action').trim();
      const params = ca?.params_redacted && typeof ca.params_redacted === 'object' ? ca.params_redacted : null;
      const actionLabel = params && params.x != null && params.y != null && Number.isFinite(Number(params.x)) && Number.isFinite(Number(params.y)) && !baseAction.includes('(')
        ? `${baseAction} (${Math.round(Number(params.x))}, ${Math.round(Number(params.y))})` : baseAction;
      const summary = String(ca?.summary || '').trim() || (params ? JSON.stringify(params) : '');
      const expLease = ca?.expires_at ? formatLeaseExpiry(ca.expires_at, nowMs) : null;
      const dis = isBusyId(busyIds, `computer:${id}`) || isBusyId(busyIds, id) ? ' disabled' : '';
      const expPill = expLease && expLease.tone !== 'neutral'
        ? `<span class="lease-ttl-pill is-${escHtml(expLease.tone)}">${escHtml(expLease.text)}</span>` : '';
      return nyItem(
        'ny-computer-item', `data-ny-computer-id="${eid}"`,
        `<strong class="ny-agent-handle">@${escHtml(String(ca?.agent || ca?.agent_id || 'agent').trim())}</strong>${pill(actionLabel, 'ny-computer-action-pill')}${expPill}`,
        relMeta(ca?.created_at),
        summary ? `<div class="ny-item-summary"><code>${escHtml(summary)}</code></div>` : '',
        nyBtn('btn-primary', `data-computer-approve="${eid}"`, 'Approve', dis) +
        nyBtn('btn-danger', `data-computer-deny="${eid}"`, 'Deny', dis) +
        nyBtn('btn-danger ny-killswitch-btn', 'data-computer-killswitch="1" title="Immediately disable Computer Use and deny pending desktop actions"', `${iconSvg('stop')}<span>Kill-Switch</span>`, killDis),
      );
    }).join(''), ' data-needs-bucket="computer_approvals"'));
  }

  if (pendingRelays.length) {
    sections.push(nySection('relays', 'shield', 'Pending Relays', pendingRelays.length, pendingRelays.map((r) => renderRelayCardItem(r, { showChannel: true, drafts, busyIds, contextPrefix: 'ny_relay' })).join('')));
  }

  if (pendingApprovals.length) {
    sections.push(nySection('approvals', 'lock', 'Tool Approvals', pendingApprovals.length, pendingApprovals.map((ap) => {
      const id = String(ap?.id ?? '');
      const eid = escHtml(id);
      const ch = String(ap?.channel || '').trim();
      const summary = String(ap?.summary || ap?.command || ap?.description || '').trim();
      const dis = isBusyId(busyIds, `approval:${id}`) ? ' disabled' : '';
      return nyItem(
        'ny-approval-item', `data-ny-approval-id="${eid}"`,
        `<strong class="ny-agent-handle">@${escHtml(String(ap?.agent_id || ap?.agent || 'agent'))}</strong>${pill(String(ap?.tool_name || ap?.tool || 'tool'), 'ny-tool-pill')}${ch ? pill(`#${ch}`) : ''}`,
        relMeta(ap?.created_at),
        summary ? `<div class="ny-item-summary"><code>${escHtml(summary)}</code></div>` : '',
        nyBtn('btn-primary', `data-ny-approve-tool="${eid}" data-decision="allow"`, 'Approve', dis) +
        nyBtn('btn-danger', `data-ny-deny-tool="${eid}" data-decision="deny"`, 'Deny', dis),
      );
    }).join('')));
  }

  if (pausedAgents.length) {
    sections.push(nySection('paused', 'zap', 'Paused / Hop-Capped Agents', pausedAgents.length, pausedAgents.map((p) => {
      const agentId = String(p?.agent || p?.agent_id || p?.id || 'agent');
      const ea = escHtml(agentId);
      const reason = describePauseReason(p);
      const ch = String(p?.channel || '').trim();
      const seqVal = p?.seq ?? p?.source_seq ?? '';
      const seqStr = seqVal !== '' && seqVal != null ? String(Number(seqVal)) : '';
      const detail = String(p?.detail || p?.message || '').trim();
      const leases = firstArray(p?.active_leases, p?.leases, p?.claims);
      const leaseKeys = leases.map((l) => String(l?.scope_key || l?.key || '')).filter(Boolean);
      const hasLeases = leases.length > 0 || Number(p?.active_leases_count || p?.lease_count || 0) > 0;
      const leasesHtml = leases.length
        ? `<div class="ny-paused-leases"><span class="mono-meta">Active file leases (${leases.length}):</span><div class="ny-lease-chips">${leases.map((l) => {
            const lbl = l?.target || l?.scope_key || (Array.isArray(l?.paths) ? l.paths[0] : '') || 'scope';
            return `<span class="ny-lease-chip"><code>${escHtml(String(lbl))}</code>${l?.expires_at || l?.expired ? renderLeaseTtlPill(l, nowMs) : ''}</span>`;
          }).join('')}</div></div>`
        : '';
      const resumeAttrs = `data-resume-hop="${ea}" data-resume-channel="${escHtml(ch)}" data-resume-seq="${escHtml(seqStr)}" data-resume-reason="${escHtml(reason.key)}"`;
      const resumeBtn = nyBtn('btn-primary', resumeAttrs, `${iconSvg('play')}<span>Resume</span>`, isBusyId(busyIds, `resume:${agentId}`) ? ' disabled' : '');
      const releaseBtn = hasLeases
        ? nyBtn('btn-secondary', `data-release-agent-leases="${ea}" data-lease-keys="${escHtml(leaseKeys.join(','))}"`, 'Release Leases', isBusyId(busyIds, `release-leases:${agentId}`) ? ' disabled' : '')
        : '';
      return nyItem(
        'ny-paused-item', `data-ny-paused-agent="${ea}"`,
        `<strong class="ny-agent-handle">@${ea}</strong>${pill(reason.label, `ny-pause-badge is-${escHtml(reason.tone)}`)}${ch ? pill(`#${ch}`) : ''}${seqStr ? `<span class="mono-meta">#${escHtml(seqStr)}</span>` : ''}`,
        relMeta(p?.updated_at || p?.created_at),
        `${detail ? `<div class="ny-item-desc">${escHtml(detail)}</div>` : ''}${leasesHtml}`,
        `${resumeBtn}${releaseBtn}`,
      );
    }).join('')));
  }

  if (readyBlindRounds.length) {
    sections.push(nySection('blind', 'eye', 'Ready Blind Compare Rounds', readyBlindRounds.length, readyBlindRounds.map((br) => {
      const roundId = String(br?.id || br?.round_id || '');
      const er = escHtml(roundId);
      const ch = String(br?.channel || '').trim();
      const promptSeq = Number(br?.prompt_seq ?? br?.seq ?? 0);
      const targets = Array.isArray(br?.targets) ? br.targets : [];
      const submitted = Array.isArray(br?.submitted) ? br.submitted : [];
      const subCount = targets.length ? targets.filter((t) => submitted.includes(t)).length : submitted.length;
      return nyItem(
        'ny-blind-item', `data-ny-blind-id="${er}"`,
        `<span class="tag-pill tag-blind-sealed">${iconSvg('eyeOff')}<span>Blind · ${subCount}/${targets.length || subCount}</span></span>${ch ? pill(`#${ch}`) : ''}${promptSeq > 0 ? `<span class="mono-meta">#${promptSeq}</span>` : ''}`,
        relMeta(br?.created_at),
        targets.length ? `<div class="ny-item-desc mono-meta">${targets.map((t) => `@${escHtml(String(t))}`).join(' · ')}</div>` : '',
        nyBtn('btn-primary', `data-reveal-blind="${er}"`, `${iconSvg('eye')}<span>Reveal Now</span>`, isBusyId(busyIds, `blind:${roundId}`) ? ' disabled' : ''),
      );
    }).join('')));
  }

  if (expiringLeases.length) {
    sections.push(nySection('leases', 'clock', 'Expiring File Leases (&lt; 15m)', expiringLeases.length, expiringLeases.map((c) => {
      const claimId = String(c?.id ?? '');
      const scopeKey = String(c?.scope_key || c?.key || '');
      const dis = isBusyId(busyIds, `claim:${claimId || scopeKey}`) ? ' disabled' : '';
      return nyItem(
        'ny-lease-item', `data-ny-claim-id="${escHtml(claimId)}"`,
        `<strong>${escHtml(String(c?.target || scopeKey || 'Scope'))}</strong><span class="mono-meta">@${escHtml(String(c?.owner || 'agent'))}</span>`,
        renderLeaseTtlPill(c, nowMs),
        pathsRow(parseStringList(c?.paths, c?.paths_json)),
        (claimId ? nyBtn('btn-secondary lease-renew-btn', `data-renew-claim="${escHtml(claimId)}"`, `${iconSvg('refresh')}<span>Renew +60m</span>`, dis) : '') +
        (scopeKey ? nyBtn('btn-secondary', `data-ny-release-claim="${escHtml(scopeKey)}"`, 'Release', dis) : ''),
      );
    }).join('')));
  }

  if (unmergedWorktrees.length) {
    sections.push(nySection('worktrees', 'gitBranch', 'Unmerged Worktrees', unmergedWorktrees.length, unmergedWorktrees.map((wt) => {
      const wtId = String(wt?.id || wt?.slug || wt?.name || wt?.branch || '');
      const branch = String(wt?.branch || wtId || 'worktree');
      const dirty = Math.max(0, Number(wt?.dirty_count || 0));
      return nyItem(
        'ny-worktree-item', `data-ny-wt-id="${escHtml(wtId)}"`,
        `<span class="wt-branch-pill">${iconSvg('gitBranch')}<code>${escHtml(branch)}</code></span>${wt?.agent ? pill(`@${String(wt.agent)}`) : ''}`,
        `<div class="ny-wt-badges"><span class="tag-pill ny-ahead-pill">+${Math.max(0, Number(wt?.ahead || 0))} ahead</span>${dirty > 0 ? `<span class="tag-pill sev-medium">${dirty} modified</span>` : ''}</div>`,
        '',
        nyBtn('btn-secondary', `data-open-wt-diff="${escHtml(wtId)}" data-wt-branch="${escHtml(branch)}"`, `${iconSvg('gitDiff')}<span>Review Diff</span>`),
      );
    }).join('')));
  }

  const resolvedWindows = usageWindows || data?.usage_windows || null;
  const winAlerts = Array.isArray(resolvedWindows?.alerts) ? resolvedWindows.alerts : [];
  const inboxAt = Date.parse(data?.usage_generated_at);
  const windowsAt = Date.parse(resolvedWindows?.generated_at);
  let alerts = rawUsageAlerts;
  if (Number.isFinite(inboxAt) && Number.isFinite(windowsAt)) {
    if (windowsAt >= inboxAt) alerts = winAlerts;
  } else if (winAlerts.length) {
    const seen = new Set(winAlerts.map((a) => `${a.agent_id}|${a.kind}`));
    alerts = winAlerts.concat(rawUsageAlerts.filter((a) => !seen.has(`${a.agent_id}|${a.kind}`)));
  }
  const usageHtml = renderUsageWindowsSummary({ ...resolvedWindows, alerts }, { nowMs });

  if (!sections.length) {
    if (alerts.length) return usageHtml;
    const clearBody = 'No pending relays, tool approvals, paused agents, ready blind rounds, expiring file leases, or unmerged worktrees need your attention right now.';
    return `${emptyBox('All clear', clearBody, {
      cls: 'compact ny-all-clear',
      icon: `<div class="ny-clear-icon" aria-hidden="true">${iconSvg('checkCircle')}</div>`,
    })}${usageHtml}`;
  }
  return `<div class="ny-sections">${sections.join('')}</div>${usageHtml}`;
}

export const SOUL_PROFILE_LIMIT = 4000;

export function formatSoulCharBudget(len, maxChars = SOUL_PROFILE_LIMIT) {
  const n = Math.max(0, Number(len) || 0);
  const limit = Math.max(1, Number(maxChars) || SOUL_PROFILE_LIMIT);
  return `${n.toLocaleString('en-US')} / ${limit.toLocaleString('en-US')} chars`;
}

export function renderSoulProfileEditor({ content = '', updatedAt = '', diskPath = '', syncDisk = true, saving = false, maxChars = SOUL_PROFILE_LIMIT } = {}) {
  const limit = Math.max(1, Number(maxChars) || SOUL_PROFILE_LIMIT);
  const text = String(content || '');
  const pct = Math.min(100, Math.round((text.length / limit) * 100));
  const meterCls = text.length > limit ? 'is-exceeded' : pct >= 85 ? 'is-warn' : '';
  const placeholder = 'e.g. Always cite file:line before proposing edits. Keep replies concise. Never commit secrets or skip unit tests.';

  return `<form class="memory-profile-form memory-soul-form" data-memory-profile-form="soul" data-profile-limit="${limit}">
    <div class="memory-profile-head">
      <div>
        <h3 class="memory-profile-title">Room Persona &amp; Rules (SOUL.md)</h3>
        <p class="modal-desc tight">Shared voice, house rules, and invariants injected into every connected agent session in this workspace.</p>
      </div>
      <div class="memory-profile-budget">
        <span class="mono-meta soul-char-count${meterCls ? ` ${meterCls}` : ''}" data-profile-count="soul">${escHtml(formatSoulCharBudget(text.length, limit))}</span>
        <progress class="usage-meter ${meterCls}" data-profile-meter="soul" value="${pct}" max="100" aria-label="SOUL.md character budget"></progress>
      </div>
    </div>
    <textarea class="field-textarea mono-input memory-profile-ta" name="content" rows="10" maxlength="${limit}" placeholder="${escHtml(placeholder)}" aria-label="Room Persona and Rules (SOUL.md)">${escHtml(text)}</textarea>
    <div class="memory-profile-foot">
      <label class="check-row"><input type="checkbox" name="syncDisk" ${syncDisk ? 'checked' : ''} /><span>Sync to disk (<code>${escHtml(diskPath || 'SOUL.md')}</code>)</span></label>
      <span class="flex-1"></span>
      ${updatedAt ? `<span class="mono-meta">Saved ${escHtml(formatRelativeTime(updatedAt))}</span>` : ''}
      <button type="submit" class="btn-primary btn-xs"${saving ? ' disabled' : ''}>${saving ? 'Saving…' : 'Save SOUL.md'}</button>
    </div>
  </form>`;
}

/* Browser Preview, Click-to-Inspect Design Mode & Screenshot Annotator */

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const CONSOLE_ERROR_LEVELS = new Set(['error', 'exception', 'pageerror', 'uncaught', 'assert']);
const BROWSER_STYLE_KEYS = [['fontSize', 'font-size'], ['color', 'color'], ['backgroundColor', 'background-color'], ['padding', 'padding'], ['display', 'display']];

function renderBrowserTargetPicker(targetAgent = '', opts = {}) {
  const cleanTarget = String(targetAgent || '').trim().replace(/^@/, '');
  const defaultHuman = String(opts?.defaultHuman || 'human').toLowerCase();
  const fromOpts = Array.isArray(opts?.agents)
    ? opts.agents.map((a) => String((typeof a === 'string' ? a : a?.id) || '').trim().replace(/^@/, '')).filter((id) => id && id !== 'system' && id.toLowerCase() !== defaultHuman)
    : [];
  const agents = [...new Set(fromOpts.length ? fromOpts : ['claude', 'codex'])].slice(0, 6);
  const pills = [
    `<button type="button" class="browser-target-chip${!cleanTarget ? ' active' : ''}" data-browser-target="" aria-pressed="${!cleanTarget ? 'true' : 'false'}">Room</button>`,
    ...agents.map((id) => {
      const active = cleanTarget.toLowerCase() === id.toLowerCase();
      return `<button type="button" class="browser-target-chip${active ? ' active' : ''}" data-browser-target="${escHtml(id)}" aria-pressed="${active ? 'true' : 'false'}">@${escHtml(id)}</button>`;
    }),
  ].join('');
  return `<div class="browser-target-row" role="group" aria-label="Target recipient for browser feedback"><span class="browser-target-label">Send to</span><div class="browser-target-chips">${pills}</div></div>`;
}

const isConsoleErrorEntry = (entry) => CONSOLE_ERROR_LEVELS.has(String(entry?.level || entry?.type || '').trim().toLowerCase());

export function renderBrowserConsolePane(browserState = {}, opts = {}) {
  const entries = firstArray(browserState?.consoleEntries, browserState?.entries, browserState?.console?.entries);
  const networkErrors = firstArray(browserState?.networkErrors, browserState?.network_errors, browserState?.console?.network_errors);
  const jsErrs = entries.filter(isConsoleErrorEntry).length;
  const netErrs = networkErrors.length;
  const hasAny = entries.length > 0 || netErrs > 0;
  const sending = Boolean(browserState?.sending || opts?.sending);
  const headerHtml = `<div class="browser-console-head">
    <div class="browser-console-counts">
      <span class="tag-pill ${jsErrs > 0 ? 'browser-pill-err' : ''}">${jsErrs} JS ${jsErrs === 1 ? 'error' : 'errors'}</span>
      <span class="tag-pill ${netErrs > 0 ? 'browser-pill-err' : ''}">${netErrs} HTTP ${netErrs === 1 ? 'error' : 'errors'}</span>
      <span class="mono-meta">${plural(entries.length, 'log')}</span>
    </div>
    <button type="button" class="btn-primary btn-xs browser-send-btn" data-browser-send="console"${sending || !hasAny ? ' disabled' : ''}>${iconSvg('send')}<span>${sending ? 'Sending…' : 'Send Errors to Chat'}</span></button>
  </div>`;
  const targetRowHtml = renderBrowserTargetPicker(String(browserState?.targetAgent || '').trim(), opts);
  if (!hasAny) {
    return `<div class="browser-console-pane">${headerHtml}${targetRowHtml}<p class="browser-hint-text">No console logs, uncaught JS exceptions, or HTTP &gt;= 400 network errors captured yet.</p></div>`;
  }

  const netSection = netErrs
    ? `<section class="browser-console-section" aria-label="Network errors">
        <h4 class="browser-sub-heading">Network Errors (${netErrs})</h4>
        <ul class="browser-console-list">${networkErrors.slice(-40).map((ne) => {
          const detail = String(ne?.statusText || ne?.error || ne?.errorText || '').trim();
          const code = ne?.status != null && ne.status !== '' ? String(ne.status) : 'ERR';
          return `<li class="browser-console-row is-error">
            <span class="browser-console-level is-error">${escHtml(code)}</span>
            <span class="browser-console-method mono-meta">${escHtml(String(ne?.method || 'GET').toUpperCase())}</span>
            <code class="browser-console-text">${escHtml(String(ne?.url || '(unknown URL)'))}${detail ? ` — ${escHtml(detail)}` : ''}</code>
          </li>`;
        }).join('')}</ul>
      </section>`
    : '';
  const logSection = entries.length
    ? `<section class="browser-console-section" aria-label="Console messages">
        <h4 class="browser-sub-heading">Console &amp; Exceptions (${entries.length}${jsErrs + netErrs > 0 ? ` · ${jsErrs} errors` : ''})</h4>
        <ul class="browser-console-list">${entries.slice(-60).map((e) => {
          const lvl = String(e?.level || e?.type || 'log').trim().toLowerCase();
          const tone = isConsoleErrorEntry(e) ? 'is-error' : lvl === 'warn' || lvl === 'warning' ? 'is-warn' : 'is-info';
          const src = String(e?.url || e?.source || '').trim();
          const meta = [src ? `${src}${e?.line != null ? `:${Number(e.line)}` : ''}` : '', e?.timestamp || e?.ts ? formatTime(e.timestamp || e.ts) : ''].filter(Boolean).join(' · ');
          return `<li class="browser-console-row ${tone}">
            <span class="browser-console-level ${tone}">${escHtml(lvl)}</span>
            <div class="browser-console-body">
              <code class="browser-console-text">${escHtml(String(e?.text ?? e?.message ?? '').trim() || '(empty message)')}</code>
              ${meta ? `<span class="browser-console-meta mono-meta">${escHtml(meta)}</span>` : ''}
            </div>
          </li>`;
        }).join('')}</ul>
      </section>`
    : '';
  return `<div class="browser-console-pane">${headerHtml}${targetRowHtml}${netSection}${logSection}</div>`;
}

const browserSendFooter = ({ note, targetAgent, opts, placeholder, ariaLabel, sendKey, btnLabel, disabled, countMeta = '' }) => `<div class="browser-send-footer">
  <input type="text" class="field-input compact browser-note-input" data-browser-note-input="1" value="${escHtml(note)}" placeholder="${placeholder}" maxlength="500" aria-label="${ariaLabel}" />
  ${renderBrowserTargetPicker(targetAgent, opts)}
  <div class="browser-send-actions">${countMeta}<button type="button" class="btn-primary btn-xs browser-send-btn" data-browser-send="${sendKey}"${disabled ? ' disabled' : ''}>${iconSvg('send')}<span>${btnLabel}</span></button></div>
</div>`;

export function renderBrowserInspectorPane(browserState = {}, opts = {}) {
  if (browserState?.status?.available === false) {
    return `<div class="browser-unavailable-box" role="alert">
      <div class="browser-unavailable-head">${iconSvg('info')}<strong>Headless Browser Unavailable</strong></div>
      <p class="browser-unavailable-copy">No local Chrome/Edge/Chromium detected — install Chrome or Edge or set AGENT_HUB_BROWSER_PATH</p>
    </div>`;
  }
  const mode = String(browserState?.mode || 'inspect').toLowerCase();
  if (mode === 'console') return renderBrowserConsolePane(browserState, opts);

  const sending = Boolean(browserState?.sending || opts?.sending);
  const loading = Boolean(browserState?.loading);
  const running = Boolean(browserState?.status?.running || browserState?.screenshotDataUrl);
  const note = String(browserState?.note || '');
  const targetAgent = String(browserState?.targetAgent || '').trim();
  const errorBanner = browserState?.error ? `<div class="browser-inline-error" role="alert">${escHtml(String(browserState.error))}</div>` : '';

  if (mode === 'annotate') {
    const tool = browserState?.annotateTool === 'box' ? 'box' : 'pin';
    const annotations = Array.isArray(browserState?.annotations) ? browserState.annotations : [];
    const listHtml = annotations.length
      ? `<ol class="browser-ann-list" aria-label="Numbered screenshot annotations">${annotations.map((a, idx) => {
          const num = Number(a?.num || idx + 1);
          const xy = `${Math.round(Number(a?.x || 0))},${Math.round(Number(a?.y || 0))}`;
          const coords = a?.kind === 'box' ? `box ${Math.round(Number(a?.w || 0))}×${Math.round(Number(a?.h || 0))} @ ${xy}` : `pin @ ${xy}`;
          return `<li class="browser-ann-item" data-annotation-idx="${idx}">
            <span class="browser-ann-num" aria-hidden="true">#${num}</span>
            <div class="browser-ann-main">
              <div class="browser-ann-meta mono-meta">${escHtml(coords)}</div>
              <input type="text" class="field-input compact browser-ann-note-input" data-annotation-note-idx="${idx}"
                value="${escHtml(String(a?.note || ''))}" placeholder="Describe change for #${num}…" maxlength="300" aria-label="Note for annotation #${num}" />
            </div>
            ${btn('ghost-icon-btn browser-ann-remove-btn', `data-annotation-remove-idx="${idx}" title="Remove annotation #${num}" aria-label="Remove annotation #${num}"`, iconSvg('close'))}
          </li>`;
        }).join('')}</ol>`
      : '<p class="browser-hint-text">Click the preview to drop numbered pins (#1, #2) or switch to Draw Box and drag a callout rectangle.</p>';
    return `<div class="browser-annotate-pane">
      ${errorBanner}
      <div class="browser-annotate-toolbar">
        <div class="segmented-toggle" role="group" aria-label="Annotation drawing tool">
          <button type="button" class="segmented-btn${tool === 'pin' ? ' active' : ''}" data-annotate-tool="pin" aria-pressed="${tool === 'pin' ? 'true' : 'false'}">Drop Pin (#1, #2)</button>
          <button type="button" class="segmented-btn${tool === 'box' ? ' active' : ''}" data-annotate-tool="box" aria-pressed="${tool === 'box' ? 'true' : 'false'}">Draw Box</button>
        </div>
        <div class="browser-annotate-btns">
          <button type="button" class="btn-secondary btn-xs" data-annotate-undo="1"${annotations.length ? '' : ' disabled'}>Undo</button>
          <button type="button" class="btn-ghost-danger btn-xs" data-annotate-clear="1"${annotations.length ? '' : ' disabled'}>Clear</button>
        </div>
      </div>
      ${listHtml}
      ${browserSendFooter({
        note, targetAgent, opts,
        placeholder: 'Optional summary note for this annotated screenshot…',
        ariaLabel: 'Summary note for annotated screenshot',
        sendKey: 'annotated',
        btnLabel: sending ? 'Posting…' : 'Post Annotated Screenshot to Chat',
        disabled: sending || !browserState?.screenshotDataUrl,
        countMeta: `<span class="mono-meta">${plural(annotations.length, 'callout')}</span>`,
      })}
    </div>`;
  }

  if (mode === 'interact') {
    const sel = String(browserState?.typeSelector || browserState?.inspectedElement?.selector || '');
    return `<div class="browser-interact-pane">
      ${errorBanner}
      <p class="browser-hint-text">Click anywhere on the preview to interact with the live page, or type into an input below.</p>
      <form class="browser-type-form" data-browser-type-form="1" autocomplete="off">
        <div class="browser-type-fields">
          <label class="field-label"><span>CSS Selector</span><input type="text" name="selector" class="field-input compact mono-input" value="${escHtml(sel)}" placeholder="e.g. input[name=&quot;q&quot;], #search" required /></label>
          <label class="field-label"><span>Text to type</span><input type="text" name="text" class="field-input compact" value="${escHtml(String(browserState?.typeText || ''))}" placeholder="Text to enter into the element…" /></label>
        </div>
        <div class="browser-type-actions">
          <label class="browser-check-inline"><input type="checkbox" name="clear"${browserState?.typeClear !== false ? ' checked' : ''} /><span>Clear first</span></label>
          <label class="browser-check-inline"><input type="checkbox" name="submit"${browserState?.typeSubmit !== false ? ' checked' : ''} /><span>Submit (Enter)</span></label>
          <button type="submit" class="btn-primary btn-xs"${loading || !running ? ' disabled' : ''}>Type into Page</button>
        </div>
      </form>
    </div>`;
  }

  const el = browserState?.inspectedElement;
  if (!el || el.found === false) {
    const noMatch = el && el.found === false ? '<p class="mono-meta">No DOM element matched that coordinate — click another spot on the preview.</p>' : '';
    return `<div class="browser-inspect-pane browser-inspect-empty">
      ${errorBanner}
      <p class="browser-hint-text">Click anywhere on the preview to inspect its CSS selector, styles, and cropped screenshot.</p>
      ${noMatch}
    </div>`;
  }
  const tag = String(el.tag || '').toLowerCase();
  const selector = String(el.selector || tag || '(unknown)');
  const role = String(el.role || '').trim();
  const rect = el.rect && typeof el.rect === 'object' ? el.rect : null;
  const dimText = rect && Number.isFinite(Number(rect.width)) && Number.isFinite(Number(rect.height)) ? `${Math.round(Number(rect.width))}×${Math.round(Number(rect.height))}` : '';
  const styles = el.styles && typeof el.styles === 'object' ? el.styles : {};
  const stylePills = BROWSER_STYLE_KEYS.map(([camel, kebab]) => {
    const str = String(styles[camel] ?? styles[kebab] ?? '').trim();
    return str ? `<span class="browser-style-pill"><span class="browser-style-key">${escHtml(camel)}</span><code>${escHtml(str)}</code></span>` : '';
  }).filter(Boolean).join('');
  const rawHtml = String(el.outerHtml || el.outerHTML || '').trim();
  const clippedHtml = rawHtml.length > 480 ? `${rawHtml.slice(0, 480)}…` : rawHtml;
  const cropUrl = typeof browserState?.cropDataUrl === 'string' && SAFE_IMAGE_DATA_URL_RE.test(browserState.cropDataUrl.trim()) ? browserState.cropDataUrl.trim() : '';

  return `<div class="browser-inspect-pane">
    ${errorBanner}
    <div class="browser-inspect-head">
      <div class="browser-inspect-ident">
        ${tag ? `<span class="tag-pill browser-tag-pill">&lt;${escHtml(tag)}&gt;</span>` : ''}
        <code class="browser-selector-pill" title="${escHtml(selector)}">${escHtml(selector)}</code>
        ${role ? pill(`role=${role}`) : ''}${dimText ? pill(dimText, 'mono-meta browser-dim-pill') : ''}
      </div>
      <button type="button" class="btn-secondary btn-xs" data-browser-copy-selector="${escHtml(selector)}" title="Copy CSS selector">${iconSvg('copy')}<span>Copy</span></button>
    </div>
    ${stylePills ? `<div class="browser-style-pills" aria-label="Computed styles">${stylePills}</div>` : ''}
    ${cropUrl || clippedHtml ? `<div class="browser-inspect-preview-row">
      ${cropUrl ? `<img class="browser-crop-thumb" src="${escHtml(cropUrl)}" alt="Cropped element preview" />` : ''}
      ${clippedHtml ? `<pre class="browser-html-preview"><code>${escHtml(clippedHtml)}</code></pre>` : ''}
    </div>` : ''}
    ${browserSendFooter({
      note, targetAgent, opts,
      placeholder: 'Add design feedback or fix note (optional)…',
      ariaLabel: 'Design feedback note',
      sendKey: 'element',
      btnLabel: sending ? 'Sending…' : 'Send Element + Crop to Chat',
      disabled: sending,
    })}
  </div>`;
}

/* First-Run Wizard & Live Usage / Window Reset Tracker */

export function renderStarterParticipants(participants) {
  if (!participants.length) {
    return '<p class="onboarding-step-sub">No AIs have joined this room yet. Choose an app above, reopen it and ask it to join Agent Hub.</p>';
  }
  return `<fieldset class="starter-recipients">
    <legend>Who should reply?</legend>
    <div class="starter-choices">${participants.map(({ id, role, inboxOnly }) =>
      `<label class="starter-agent"><input type="checkbox" name="starterRecipient" value="${escHtml(id)}" />` +
      `<span><strong>@${escHtml(id)}</strong>${role ? ` ${escHtml(role)}` : ''}${inboxOnly ? ' · inbox' : ''}</span></label>`,
    ).join('')}</div>
    <p class="onboarding-step-sub" id="starterRecipientHint" role="status">Select one AI to check your connection, or two to compare their answers.</p>
  </fieldset>`;
}

function formatWindowResetLabel(iso, nowMs = Date.now(), fallback = 'Window idle', action = 'Resets') {
  if (!iso) return fallback;
  const ms = Date.parse(String(iso));
  if (Number.isNaN(ms)) return String(iso);
  const diffMs = ms - nowMs;
  if (diffMs <= 0) return `${action} now`;
  const mins = Math.max(1, Math.ceil(diffMs / 60000));
  if (mins < 60) return `${action} in ${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${action} in ${hrs}h ${rem}m` : `${action} in ${hrs}h`;
}

export function renderOnboardingWizard(onboardingState = {}, opts = {}) {
  const st = onboardingState && typeof onboardingState === 'object' ? onboardingState : {};
  const connecting = Boolean(opts?.connecting);
  const connectResult = opts?.connectResult || null;
  const includeLockGuards = opts?.includeLockGuards !== false;
  const installed = (Array.isArray(st.detectedClients) ? st.detectedClients : []).filter((c) => c && c.installed !== false);
  const hooksAvail = st.hooksAvailable && typeof st.hooksAvailable === 'object' ? st.hooksAvailable : {};
  const hookTargets = [hooksAvail.claudeCode ? 'Claude Code' : '', hooksAvail.cursor ? 'Cursor' : ''].filter(Boolean);
  const unconnectedCount = typeof st.unconnectedCount === 'number' && Number.isFinite(st.unconnectedCount)
    ? Math.max(0, st.unconnectedCount)
    : installed.filter((c) => !c.configured && c.supportsAutoConnect !== false).length;

  const clientPillsHtml = installed.length
    ? `<div class="onboarding-client-pills" role="list" aria-label="Detected AI tools">${installed.map((c) => {
        const isConn = Boolean(c.configured);
        const canAuto = c.supportsAutoConnect !== false;
        const cls = isConn ? 'is-connected' : canAuto ? 'is-ready' : 'is-manual';
        const lbl = isConn ? 'Connected' : canAuto ? 'Ready to connect' : 'Manual setup';
        return `<span class="onboarding-client-pill ${cls}" role="listitem">` +
          `<span class="onboarding-client-dot" aria-hidden="true"></span>` +
          `<span class="onboarding-client-name">${escHtml(String(c.label || c.id || 'AI Tool'))}</span>` +
          `<span class="onboarding-client-status ${cls}">${lbl}</span></span>`;
      }).join('')}</div>`
    : '<p class="onboarding-empty-note">No local apps detected on this computer. Choose an app to see setup instructions.</p>';

  let resultBoxHtml = '';
  if (connecting) {
    resultBoxHtml = '<div class="onboarding-progress" role="status" aria-live="polite"><span>Connecting detected AI tools and writing safe <code>.bak</code> backups…</span></div>';
  } else if (connectResult) {
    if (connectResult.ok !== false && !connectResult.error) {
      const conn = Array.isArray(connectResult.connected) ? connectResult.connected : [];
      const hooks = Array.isArray(connectResult.hooksInstalled) ? connectResult.hooksInstalled : [];
      const baks = Array.isArray(connectResult.backups) ? connectResult.backups : [];
      const summary = String(connectResult.summary || '').trim() || `Connected ${plural(conn.length, 'tool')}${hooks.length ? ` and enabled ${plural(hooks.length, 'lock guard')}` : ''}.`;
      const details = [conn.length ? `${conn.length} connected` : '', hooks.length ? plural(hooks.length, 'lock guard') : '', baks.length ? plural(baks.length, '.bak backup') : ''].filter(Boolean);
      resultBoxHtml = `<div class="onboarding-result-box is-success" role="status" aria-live="polite">
        <div class="onboarding-result-head">${iconSvg('checkCircle')}<strong>${escHtml(summary)}</strong></div>
        ${details.length ? `<span class="mono-meta">${escHtml(details.join(' · '))}</span>` : ''}
        ${conn.length || hooks.length ? '<span>Restart the apps you configured, then ask each one to join Agent Hub.</span>' : ''}
      </div>`;
    } else {
      resultBoxHtml = `<div class="onboarding-result-box is-error" role="alert"><span>${escHtml(String(connectResult.error || 'Could not complete 1-click setup. Open Connect Apps for manual config.'))}</span></div>`;
    }
  }

  const starters = Array.isArray(st.starterPrompts) && st.starterPrompts.length ? st.starterPrompts : ONBOARDING_STARTERS;
  const starterCardsHtml = starters.map((sp) => {
    const prompt = String(sp?.prompt || '').trim();
    const isBlind = Boolean(sp?.blind);
    const minAgents = isBlind || sp?.minAgents === 2 ? 2 : 1;
    const badgeHtml = isBlind ? `<span class="tag-pill tag-blind-sealed">${iconSvg('eyeOff')}<span>Blind · 2+</span></span>` : `<span class="tag-pill">${minAgents}+ AI</span>`;
    return `<button type="button" class="onboarding-starter-card" data-onboarding-starter-prompt="${escHtml(prompt)}" data-onboarding-starter-blind="${isBlind ? '1' : '0'}" data-min-agents="${minAgents}" disabled>
      <span class="onboarding-starter-head">
        <strong class="onboarding-starter-label">${escHtml(String(sp?.label || sp?.title || sp?.id || 'Try starter prompt'))}</strong>${badgeHtml}
      </span>
      ${prompt ? `<span class="onboarding-starter-preview mono-meta">${escHtml(prompt)}</span>` : ''}
    </button>`;
  }).join('');

  const canConnect = installed.some((c) => c.supportsAutoConnect !== false) || hookTargets.length > 0;
  const lockCheckHtml = hookTargets.length
    ? `<label class="onboarding-lock-check" for="onboardingLockGuardsCheck">
        <input id="onboardingLockGuardsCheck" type="checkbox"${includeLockGuards ? ' checked' : ''}${connecting ? ' disabled' : ''} />
        <span class="onboarding-lock-copy">
          <strong>Protect files in ${escHtml(hookTargets.join(' and '))}</strong>
          <span class="onboarding-lock-hint">Install a check that blocks edits to files another AI has claimed.</span>
        </span>
      </label>`
    : '';
  const connectAllText = connecting ? 'Connecting…' : hookTargets.length && includeLockGuards ? 'Connect all with file protection' : 'Connect all';
  const connectSubText = unconnectedCount > 0
    ? 'Connect all updates supported apps and backs up their settings first.'
    : 'Connecting again refreshes supported apps and backs up their settings first.';
  return `<div class="onboarding-wizard">
    <section class="onboarding-step" aria-label="Detected tools">
      <h3 class="onboarding-step-title">Detected tools</h3>
      ${clientPillsHtml}
      ${lockCheckHtml}
      ${canConnect ? `<p class="onboarding-step-sub">${connectSubText}</p>` : ''}
      ${resultBoxHtml}
    </section>
    <footer class="onboarding-footer">
      ${btn('btn-secondary btn-sm', 'data-onboarding-dismiss="1"', connectResult?.ok ? 'Done' : 'Skip for now')}
      ${btn(`${canConnect ? 'btn-secondary' : 'btn-primary'} btn-sm`, 'data-onboarding-open-connect="1"', 'Choose apps')}
      ${canConnect || connecting ? btn('btn-primary btn-sm onboarding-connect-btn', `data-onboarding-connect-all="1"${connecting ? ' disabled' : ''}`, `<span data-connect-label>${connectAllText}</span>`) : ''}
    </footer>
    <details class="onboarding-prompts"${connectResult?.ok ? ' open' : ''}>
      <summary>Try a starter prompt</summary><div id="starterParticipants"></div>
      <div class="onboarding-starter-grid hidden">${starterCardsHtml}</div>
    </details>
  </div>`;
}

export function renderUsageWindowsSummary(usageWindows = null, { nowMs = Date.now() } = {}) {
  if (!usageWindows || typeof usageWindows !== 'object') return '';
  const w5 = usageWindows.window_5h && typeof usageWindows.window_5h === 'object' ? usageWindows.window_5h : null;
  const w24 = usageWindows.window_24h && typeof usageWindows.window_24h === 'object' ? usageWindows.window_24h : null;
  const w7 = usageWindows.window_7d && typeof usageWindows.window_7d === 'object' ? usageWindows.window_7d : null;
  const agents = Array.isArray(usageWindows.agents) ? usageWindows.agents : [];
  const alerts = Array.isArray(usageWindows.alerts) ? usageWindows.alerts : [];
  if (!w5 && !w24 && !w7 && !agents.length && !alerts.length) return '';

  const tokOf = (w) => (!w ? 0 : w.total_tokens != null && Number.isFinite(Number(w.total_tokens)) ? Math.max(0, Number(w.total_tokens)) : Math.max(0, Number(w.tokens_in || 0) + Number(w.tokens_out || 0)));
  const tilesHtml = w5 || w24 || w7
    ? `<div class="usage-window-tiles">${[
        ['Last 5 hours', w5, formatWindowResetLabel(w5?.resets_at, nowMs, 'Window idle', 'Oldest run leaves')],
        ['Today (UTC)', w24, w24?.resets_at ? `${formatWindowResetLabel(w24.resets_at, nowMs, 'Resets 00:00 UTC')} (UTC)` : 'Resets 00:00 UTC'],
        ['7-Day Total', w7, ''],
      ].map(([lbl, w, extra]) => `<div class="usage-window-tile">
          <span class="usage-window-label">${lbl}</span>
          <strong class="usage-window-val">${escHtml(fmtSpendUsd(w?.cost_usd || 0))} · ${escHtml(fmtSpendTok(tokOf(w)))} tok</strong>
          <span class="usage-window-meta mono-meta">${plural(Number(w?.runs || 0), 'run')}${extra ? ` · ${escHtml(extra)}` : ''}</span>
        </div>`).join('')}</div>`
    : '';

  const alertsHtml = alerts.length
    ? `<ul class="usage-window-alerts" aria-label="Quota and usage alerts">${alerts.map((al) => {
        const aid = String(al?.agent_id || al?.agent || '').trim();
        const msg = String(al?.message || '').trim();
        const detail = aid && msg.startsWith(`@${aid} `) ? msg.slice(aid.length + 2) : msg;
        const isOver = al?.severity === 'critical' || /pause|exceed|over|auth|100/i.test(String(al?.kind || 'alert'));
        return `<li class="usage-window-alert ${isOver ? 'is-over' : 'is-warn'}">${aid ? `<strong>@${escHtml(aid)}</strong>` : ''}<span class="usage-window-alert-msg">${escHtml(detail)}</span></li>`;
      }).join('')}</ul>`
    : '';

  const agentsHtml = agents.length
    ? `<div class="usage-window-agents" aria-label="Per-agent budget meters">${agents.map((a) => {
        const aid = String(a?.id || a?.agent_id || 'agent');
        const limits = renderAgentLimits(a, { details: true });
        const isOver = Boolean(a?.budget_paused || a?.total_budget_reached || a?.daily_budget_reached || a?.budget_pct >= 100);
        const isWarn = !isOver && (a?.budget_pct >= 80 || a?.total_budget_pct >= 80);
        const chips = [
          a?.budget_paused && !a?.max_budget_usd ? '<span class="tag-pill usage-status-chip is-over">Budget paused</span>' : '',
          a?.auth_paused ? '<span class="tag-pill usage-status-chip is-over">Auth paused</span>' : '',
          a?.circuit_open ? '<span class="tag-pill usage-status-chip is-warn">Circuit open</span>' : '',
        ].join('');
        const modelMeta = [a?.provider, a?.model].filter(Boolean).join(' · ');
        const subMeta = [
          Number(a?.window_5h_tokens || 0) > 0 || Number(a?.window_5h_cost_usd || 0) > 0 ? `Last 5 hours · ${fmtSpendTok(a.window_5h_tokens || 0)} tok · ${fmtSpendUsd(a.window_5h_cost_usd || 0)}` : '',
          Array.isArray(a?.fallback_models) && a.fallback_models.length ? `fallbacks: ${a.fallback_models.join(', ')}` : '',
        ].filter(Boolean).join(' · ');
        return `<article class="usage-window-agent-row${isOver ? ' is-over' : isWarn ? ' is-warn' : ''}" data-usage-agent="${escHtml(aid)}">
          <div class="usage-window-agent-head">
            <div class="usage-window-agent-ident">
              <strong>@${escHtml(aid)}</strong>${modelMeta ? `<span class="mono-meta">${escHtml(modelMeta)}</span>` : ''}${chips}
            </div>
            <span class="mono-meta usage-window-agent-cost">${escHtml(`${fmtSpendUsd(a?.today_cost_usd)} today${limits ? '' : ' · No cap'}`)}</span>
          </div>
          ${limits}${subMeta ? `<div class="usage-window-agent-sub mono-meta">${escHtml(subMeta)}</div>` : ''}
        </article>`;
      }).join('')}</div>`
    : '';

  return `<section class="usage-windows-summary" aria-label="Live Usage and Window Reset Tracker">
    <div class="usage-windows-head">
      <span class="usage-windows-title">${iconSvg('dollar')}<span>Usage and limits</span></span>
      ${alerts.length ? `<span class="tag-pill usage-status-chip is-warn">${plural(alerts.length, 'alert')}</span>` : ''}
    </div>
    ${alertsHtml}${tilesHtml ? '<p class="usage-scope-note">Runs in this workspace. Limits apply across all workspaces. Provider quotas aren’t included.</p>' : ''}${tilesHtml}${agentsHtml}
  </section>`;
}

/* Sandboxed Visual Replies, Portable Handoff & Safe Prompt Links */

export const MAX_PROMPT_LINK_CHARS = 8000;
const VISUAL_KIND_LABELS = { chart: 'Chart', svg: 'SVG', diagram: 'Diagram', table: 'Table', html: 'Visual', visual: 'Visual' };

function formatVisualKindLabel(rawKind) {
  const key = String(rawKind || '').trim().toLowerCase();
  if (!key) return 'Visual';
  if (Object.prototype.hasOwnProperty.call(VISUAL_KIND_LABELS, key)) return VISUAL_KIND_LABELS[key];
  const clean = key.slice(0, 24);
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

export function renderVisualReplyCard(message) {
  if (!message || typeof message !== 'object' || message.deleted_at || message.meta?.blind_sealed === true) return '';
  if (!message.meta?.has_visual && !message.meta?.visual_html) return '';
  const seq = Number(message.seq);
  if (!Number.isFinite(seq) || seq <= 0) return '';
  const title = String(message.meta?.visual_title || message.subject || 'Visual reply').trim() || 'Visual reply';
  const kindLabel = formatVisualKindLabel(message.meta?.visual_kind);
  const et = escHtml(title);
  return `<div class="visual-reply-card" data-visual-seq="${seq}" role="region" aria-label="${et}">
    <div class="visual-reply-head">
      <div class="visual-reply-title-group">${pill(kindLabel, 'visual-reply-kind')}<strong class="visual-reply-title" title="${et}">${et}</strong></div>
      <div class="visual-reply-actions">${btn(
        'btn-secondary btn-xs visual-reply-expand-btn',
        `data-expand-visual-seq="${seq}" data-visual-title="${et}" data-visual-kind="${escHtml(kindLabel)}" title="Expand visual reply in fullscreen modal" aria-label="Expand ${et}"`,
        `${iconSvg('externalLink')}<span>Expand</span>`,
      )}</div>
    </div>
    <div class="visual-reply-body"><iframe class="visual-reply-frame" sandbox="" src="/api/messages/${seq}/visual" title="${et}" loading="lazy"></iframe></div>
  </div>`;
}

export function parseHandoffSlashCommand(rawInput) {
  const match = /^\/handoff(?:\s+([\s\S]*))?$/i.exec(String(rawInput || '').trim());
  if (!match) return null;
  const rest = String(match[1] || '').trim();
  const tokenMatch = rest ? /^(\S+)(?:\s+([\s\S]*))?$/.exec(rest) : null;
  const target = (tokenMatch ? tokenMatch[1] : '').replace(/^@/, '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!target) return { command: 'handoff', error: 'Usage: /handoff @agent [optional prompt]' };
  return { command: 'handoff', to_agent: target, prompt: tokenMatch?.[2] ? tokenMatch[2].trim() : '' };
}

function sanitizePromptLinkChannel(raw) {
  const cleaned = String(raw || '').trim().replace(/^#/, '');
  return !cleaned || cleaned.toLowerCase() === 'all' || !/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(cleaned) ? '' : cleaned.toLowerCase();
}

export function parsePromptLinkQuery(searchStr) {
  const raw = String(searchStr || '').trim();
  const qsStr = raw.startsWith('?') ? raw.slice(1) : raw;
  if (!qsStr) return null;
  let params;
  try { params = new URLSearchParams(qsStr); } catch { return null; }
  const rawPrompt = params.get('prompt');
  if (rawPrompt == null) return null;
  const prompt = String(rawPrompt).replace(/\u0000/g, '').slice(0, MAX_PROMPT_LINK_CHARS);
  if (!prompt.trim()) return null;
  const rawBlind = String(params.get('blind') || '').trim().toLowerCase();
  return { prompt, channel: sanitizePromptLinkChannel(params.get('channel')), blind: rawBlind === '1' || rawBlind === 'true' };
}

export function buildPromptLinkUrl(origin, { prompt = '', channel = '', blind = false } = {}) {
  const cleanPrompt = String(prompt || '').replace(/\u0000/g, '').slice(0, MAX_PROMPT_LINK_CHARS);
  if (!cleanPrompt.trim()) return '';
  const qs = new URLSearchParams({ prompt: cleanPrompt });
  const cleanChannel = sanitizePromptLinkChannel(channel);
  if (cleanChannel) qs.set('channel', cleanChannel);
  if (blind) qs.set('blind', '1');
  return `${String(origin || '').trim().replace(/\/+$/, '')}/?${qs.toString()}`;
}

/* Read Aloud TTS, Find-in-Thread, Send-All Queue & Pinned Rooms */

export const MAX_SPEECH_CHARS = 4000;
export const PINNED_CHANNELS_STORAGE_KEY = 'agent-hub.pinnedChannels.v1';

function replaceMarkdownLinksForSpeech(input) {
  let out = '';
  for (let i = 0, n = input.length; i < n; ) {
    const isImg = input[i] === '!' && input[i + 1] === '[';
    if (isImg || input[i] === '[') {
      const openB = isImg ? i + 1 : i;
      let closeB = -1;
      for (let j = openB + 1; j < n && input[j] !== '\n'; j++) if (input[j] === ']') { closeB = j; break; }
      if (closeB !== -1 && input[closeB + 1] === '(') {
        let depth = 0;
        let closeP = -1;
        for (let k = closeB + 1; k < n && input[k] !== '\n'; k++) {
          if (input[k] === '(') depth++;
          else if (input[k] === ')' && --depth === 0) { closeP = k; break; }
        }
        if (closeP !== -1) { out += input.slice(openB + 1, closeB); i = closeP + 1; continue; }
      }
    }
    out += input[i++];
  }
  return out;
}

export function stripMarkdownForSpeech(body) {
  const raw = String(body ?? '');
  if (!raw.trim()) return '';
  const keptLines = [];
  let fenceChar = '';
  for (const line of raw.replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = line.trimStart();
    if (!fenceChar) {
      if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
        const ch = trimmed[0];
        if (!trimmed.slice(3).includes(ch.repeat(3))) fenceChar = ch;
        continue;
      }
      const compact = trimmed.replace(/\s+/g, '');
      if (compact.length >= 3 && ['-', '*', '_'].some((c) => compact === c.repeat(compact.length))) continue;
      let clean = line;
      while (/^\s*>/.test(clean)) clean = clean.replace(/^\s*>\s?/, '');
      keptLines.push(clean.replace(/^\s{0,3}#{1,6}\s+/, ''));
    } else if (trimmed.startsWith(fenceChar.repeat(3))) {
      fenceChar = '';
    }
  }
  const text = replaceMarkdownLinksForSpeech(keptLines.join('\n'))
    .replace(/`+/g, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/~~([^~\n]+)~~/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, '$1$2')
    .replace(/\*\*|~~/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > MAX_SPEECH_CHARS ? text.slice(0, MAX_SPEECH_CHARS).trimEnd() : text;
}

export function formatBytesCompact(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n >= 1024 ** 3) return `${(n / (1024 ** 3)).toFixed(2)} GiB`;
  if (n >= 1024 ** 2) return `${Math.round(n / (1024 ** 2))} MiB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KiB`;
  return `${Math.round(n)} B`;
}

export function formatSignedBytesDelta(delta) {
  const n = Number(delta);
  if (!Number.isFinite(n) || n === 0) return '0 MiB';
  const sign = n > 0 ? '+' : '-';
  return `${sign}${formatBytesCompact(Math.abs(n))}`;
}

export function renderRamGuardBody(snap, lastFree = null) {
  if (!snap || typeof snap !== 'object') {
    return '<p class="panel-sub">Memory telemetry is loading…</p>';
  }
  const lvl = String(snap.level || 'healthy');
  const pct = Number(snap.effective_pct || 0);
  const phys = snap.host?.physical;
  const commit = snap.host?.commit;
  const cgroup = snap.host?.cgroup;
  const hub = snap.hub || {};
  const browser = snap.browser || {};
  const sessions = Array.isArray(snap.sessions) ? snap.sessions : [];
  const policy = snap.policy || {};
  const actions = Array.isArray(snap.recent_actions) ? snap.recent_actions : [];

  const levelLabel = lvl === 'critical' ? 'Critical' : lvl === 'high' ? 'High pressure' : lvl === 'elevated' ? 'Elevated' : 'Healthy';
  const metricCard = (title, value, sub, badgeCls = '') =>
    `<div class="ram-stat-card${badgeCls ? ` is-${escHtml(badgeCls)}` : ''}">
      <div class="ram-stat-label">${escHtml(title)}</div>
      <div class="ram-stat-val">${escHtml(value)}</div>
      <div class="ram-stat-sub">${escHtml(sub)}</div>
    </div>`;

  const cards = [
    metricCard(
      'Host Physical RAM',
      phys ? `${phys.used_pct}% used` : 'n/a',
      phys ? `${formatBytesCompact(phys.available_bytes)} free of ${formatBytesCompact(phys.total_bytes)}` : 'Unavailable',
      phys && phys.used_pct >= 90 ? 'crit' : phys && phys.used_pct >= 80 ? 'warn' : '',
    ),
    commit
      ? metricCard(
          commit.enforced ? 'Windows Commit' : 'Commit Accounting',
          `${commit.used_pct}% used`,
          `${formatBytesCompact(commit.available_bytes)} free of ${formatBytesCompact(commit.total_bytes)}`,
          commit.enforced && commit.used_pct >= 90 ? 'crit' : commit.enforced && commit.used_pct >= 80 ? 'warn' : '',
        )
      : cgroup
        ? metricCard(
            `Container Limit (${cgroup.version})`,
            `${cgroup.used_pct}% used`,
            `${formatBytesCompact(cgroup.available_bytes)} free of ${formatBytesCompact(cgroup.limit_bytes)}`,
            cgroup.used_pct >= 90 ? 'crit' : cgroup.used_pct >= 80 ? 'warn' : '',
          )
        : metricCard('Pressure Status', `${pct}% (${levelLabel})`, `Driver: ${snap.driver || 'physical'}`, lvl === 'critical' || lvl === 'high' ? 'crit' : lvl === 'elevated' ? 'warn' : ''),
    metricCard(
      'Agent Hub Server',
      formatBytesCompact(hub.rss_bytes || 0),
      `Heap ${formatBytesCompact(hub.heap_used_bytes || 0)} · PID ${hub.pid || '—'}`,
    ),
    metricCard(
      'Managed Agents & Browser',
      formatBytesCompact((snap.totals?.managed_rss_bytes || 0) + (browser.rss_bytes || 0)),
      `${snap.totals?.managed_sessions || 0} session${(snap.totals?.managed_sessions || 0) === 1 ? '' : 's'} (${snap.totals?.hibernatable_sessions || 0} idle) · Browser ${browser.running ? (browser.busy ? 'busy' : 'idle') : 'off'}`,
    ),
  ].join('');

  const policyBanner = policy.memory_paused
    ? `<div class="ram-policy-banner is-crit">RAM Critical (${pct}%): new dispatches paused automatically until memory drops below 90%. Active turns stay protected.</div>`
    : policy.concurrency_cap
      ? `<div class="ram-policy-banner is-warn">RAM High (${pct}%): queued turns are serialized to ${policy.concurrency_cap} at a time to prevent crashes.</div>`
      : '';

  const freeBanner = lastFree
    ? `<div class="ram-free-banner">
        <strong>Last cleanup:</strong> ${escHtml(lastFree.actions?.length ? lastFree.actions.join(' · ') : 'Everything already slim')}
        <span class="mono-meta"> · Agents ${escHtml(formatSignedBytesDelta(lastFree.delta?.managed_rss_delta_bytes || 0))} · Browser ${escHtml(formatSignedBytesDelta(lastFree.delta?.browser_rss_delta_bytes || 0))}${lastFree.delta?.physical_available_delta_bytes != null ? ` · Host free ${escHtml(formatSignedBytesDelta(lastFree.delta.physical_available_delta_bytes))}` : ''}</span>
      </div>`
    : '';

  const sessionRows = sessions.length
    ? `<div class="ram-section">
        <h3>Warm Agent Process Trees (${sessions.length})</h3>
        <div class="ram-session-list">
          ${sessions.map((s) => {
            const stateBadge = s.busy
              ? '<span class="ram-badge is-active">Active (protected)</span>'
              : s.hibernatable
                ? `<span class="ram-badge is-idle">Idle ${Math.round((s.idle_ms || 0) / 1000)}s · resumes cleanly</span>`
                : '<span class="ram-badge">Keep warm</span>';
            const memTxt = s.rss_bytes > 0
              ? `${formatBytesCompact(s.rss_bytes)}${s.private_bytes && s.private_bytes !== s.rss_bytes ? ` (priv ${formatBytesCompact(s.private_bytes)})` : ''}`
              : 'resident';
            return `<div class="ram-session-row">
              <div class="ram-session-main">
                <strong>@${escHtml(s.agent_id)}</strong>
                <span class="mono-meta">#${escHtml(s.channel)} · ${escHtml(s.provider)}${s.process_count ? ` · ${s.process_count} proc${s.process_count === 1 ? '' : 's'}` : ''}</span>
              </div>
              <div class="ram-session-meta">
                <span class="mono-meta">${escHtml(memTxt)}</span>
                ${stateBadge}
              </div>
            </div>`;
          }).join('')}
        </div>
      </div>`
    : '<div class="ram-section"><p class="panel-sub">No warm background agent processes right now — sessions spin up on demand and resume saved context automatically.</p></div>';

  const actionsHtml = actions.length
    ? `<div class="ram-section">
        <h3>Recent RAM Guard Activity</h3>
        <ul class="ram-action-log">
          ${actions.slice(0, 6).map((a) => `<li><span class="mono-meta">${escHtml(formatRelativeTime(a.ts))}</span> ${escHtml(a.detail)}</li>`).join('')}
        </ul>
      </div>`
    : '';

  const warningsHtml = Array.isArray(snap.warnings) && snap.warnings.length
    ? `<p class="ram-warnings mono-meta">${escHtml(snap.warnings.join(' · '))}</p>`
    : '';

  const ka = snap.keep_awake && typeof snap.keep_awake === 'object' ? snap.keep_awake : null;
  const kaBadge = !ka
    ? ''
    : !ka.supported
      ? '<span class="ram-badge">Unsupported on OS</span>'
      : ka.holding
        ? `<span class="ram-badge is-active">Active (${Number(ka.active_runs || 1)} running)</span>`
        : ka.enabled
          ? '<span class="ram-badge is-idle">Armed · auto-holds on run</span>'
          : '<span class="ram-badge">Off</span>';
  const keepAwakeHtml = ka
    ? `<label class="ram-keep-awake-row" for="ramKeepAwakeToggle">
        <span class="ram-keep-awake-copy">
          <strong>Keep computer awake while agents run</strong>
          <span class="mono-meta">Prevents OS sleep during active runs and releases automatically once idle.</span>
        </span>
        <span class="ram-keep-awake-ctrl">
          ${kaBadge}
          <input id="ramKeepAwakeToggle" type="checkbox" data-keep-awake-toggle="1"${ka.enabled ? ' checked' : ''}${ka.supported === false ? ' disabled' : ''} />
        </span>
      </label>`
    : '';

  return `<div class="ram-summary-head">
      <span class="ram-level-pill is-${escHtml(lvl)}">${escHtml(levelLabel)} · ${pct}%</span>
      <span class="mono-meta">Auto-hibernated: ${Number(policy.auto_hibernated_total || 0)} · Browser cleanups: ${Number(policy.auto_browser_closed_total || 0)}</span>
    </div>
    ${policyBanner}${freeBanner}
    <div class="ram-stats-grid">${cards}</div>
    ${keepAwakeHtml}
    ${sessionRows}${actionsHtml}${warningsHtml}`;
}

export function findThreadMatches(messages, query) {
  if (!Array.isArray(messages)) return [];
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return [];
  const seqs = [];
  const seen = new Set();
  for (const m of messages) {
    if (!m || m.deleted_at || m.meta?.blind_sealed === true) continue;
    const seq = Number(m.seq);
    if (!Number.isFinite(seq) || seq <= 0 || seen.has(seq)) continue;
    if (`${m.body || ''}\n${m.subject || ''}\n${m.sender || ''}`.toLowerCase().includes(q)) {
      seen.add(seq);
      seqs.push(seq);
    }
  }
  return seqs;
}

export function combineQueuedPrompts(items) {
  const texts = [];
  const ids = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (item == null) continue;
    const clean = String(typeof item === 'string' ? item : item.text ?? item.prompt ?? item.body ?? '').trim();
    if (!clean) continue;
    texts.push(clean);
    if (typeof item === 'object' && item.id != null && String(item.id).trim() !== '') ids.push(String(item.id));
  }
  return { count: texts.length, combinedText: texts.join('\n\n---\n\n'), ids };
}

export function renderPromptQueueStrip(queues = {}, { editingQueueKey = null } = {}) {
  const entries = [];
  const multiQueuedAgents = [];
  for (const [agentId, items] of Object.entries(queues || {})) {
    if (!Array.isArray(items) || !items.length) continue;
    const combined = combineQueuedPrompts(items);
    if (combined.count >= 2) multiQueuedAgents.push({ agentId, count: combined.count });
    items.forEach((item, idx) => entries.push({ agentId, item, idx, total: items.length }));
  }
  if (!entries.length) return '';

  const showAgent = multiQueuedAgents.length > 1;
  const sendAllHtml = multiQueuedAgents.length
    ? `<div class="queue-strip-head-actions">${multiQueuedAgents.map(({ agentId, count }) => btn(
        'btn-primary btn-xs queue-send-all-btn',
        `data-send-all-queue-agent="${escHtml(agentId)}" title="Combine and send all ${count} queued prompts to @${escHtml(agentId)} together"`,
        `${iconSvg('send')}<span>Send all (${count})${showAgent ? ` · @${escHtml(agentId)}` : ''}</span>`,
      )).join('')}</div>`
    : '';
  const rowsHtml = entries.map(({ agentId, item, idx, total }) => {
    const id = String(item?.id ?? idx);
    const ea = escHtml(agentId);
    const ei = escHtml(id);
    const key = `${agentId}:${id}`;
    const isEditing = editingQueueKey === key;
    const mode = item?.mode === 'steer' ? 'steer' : 'queue';
    const text = String(item?.text || '');
    const bodyPart = isEditing
      ? `<form class="queue-edit-form" data-queue-edit-form="${ea}" data-queue-item="${ei}">
          <input type="text" name="text" class="field-input compact flex-1" value="${escHtml(text)}" maxlength="2000" />
          <button type="submit" class="btn-primary btn-xs">Save</button>
          ${btn('btn-secondary btn-xs', 'data-queue-cancel-edit="1"', 'Cancel')}
        </form>`
      : `<span class="queue-item-text" title="${escHtml(text)}">${escHtml(text.slice(0, 140))}${text.length > 140 ? '…' : ''}</span>`;
    const itemActions = isEditing ? '' : `<div class="queue-item-actions">
      ${btn('ghost-icon-btn', `data-queue-edit="${escHtml(key)}" title="Edit queued prompt" aria-label="Edit queued prompt"`, iconSvg('edit'))}
      ${btn('ghost-icon-btn', `data-queue-move="${ea}" data-queue-item="${ei}" data-dir="-1" title="Move up" aria-label="Move up"${idx === 0 ? ' disabled' : ''}`, iconSvg('chevronUp'))}
      ${btn('ghost-icon-btn', `data-queue-move="${ea}" data-queue-item="${ei}" data-dir="1" title="Move down" aria-label="Move down"${idx === total - 1 ? ' disabled' : ''}`, iconSvg('chevronDown'))}
      ${btn('ghost-icon-btn', `data-queue-remove="${ea}" data-queue-item="${ei}" title="Remove from queue" aria-label="Remove from queue"`, iconSvg('close'))}
    </div>`;
    return `<div class="queue-strip-row">
      ${pill(`@${agentId}`)}
      ${btn('tag-pill clickable', `data-queue-toggle-mode="${ea}" data-queue-item="${ei}" data-mode="${mode}" title="Click to toggle Steer vs Queue"`, mode)}
      ${bodyPart}${itemActions}
    </div>`;
  }).join('');
  return `<div class="queue-strip-head"><span class="mono-meta">Prompt Queue (${entries.length})</span>${sendAllHtml}</div><div class="queue-strip-list">${rowsHtml}</div>`;
}

export function isGeneralChannel(channel) {
  if (!channel) return false;
  const name = typeof channel === 'string' ? channel.trim() : String(channel.name || '').trim();
  const wsId = typeof channel === 'object' && channel.workspace_id ? String(channel.workspace_id).trim() : 'default';
  return Boolean(name) && (name === 'general' || (wsId !== 'default' && name === `${wsId}__general`));
}

function normalizePinnedSet(iter) {
  const out = new Set();
  for (const item of iter instanceof Set ? iter : Array.isArray(iter) ? iter : []) {
    const clean = String(item || '').trim();
    if (clean && clean !== 'all') out.add(clean);
  }
  return out;
}

export function loadPinnedChannels(storage) {
  try {
    const raw = storage?.getItem?.(PINNED_CHANNELS_STORAGE_KEY);
    return raw ? normalizePinnedSet(JSON.parse(raw)) : new Set();
  } catch {
    return new Set();
  }
}

export function savePinnedChannels(storage, set) {
  const normalized = normalizePinnedSet(set);
  try { storage?.setItem?.(PINNED_CHANNELS_STORAGE_KEY, JSON.stringify([...normalized])); } catch { /* ignore storage errors */ }
  return normalized;
}

export function partitionChannelsByPinned(channels, pinnedSet = new Set()) {
  const pinnedNames = toSet(pinnedSet);
  const general = [];
  const customPinned = [];
  const unpinned = [];
  const archived = [];
  for (const ch of Array.isArray(channels) ? channels : []) {
    if (!ch?.name) continue;
    if (ch.archived) archived.push(ch);
    else if (isGeneralChannel(ch)) general.push(ch);
    else if (pinnedNames.has(ch.name)) customPinned.push(ch);
    else unpinned.push(ch);
  }
  return { pinned: [...general, ...customPinned], unpinned, archived };
}

export function buildChannelPinMenuItem(channel, { pinned = false, onTogglePin = null } = {}) {
  const name = typeof channel === 'string' ? channel.trim() : String(channel?.name || '').trim();
  if (!name || name === 'all' || isGeneralChannel(channel)) return null;
  if (Boolean(typeof channel === 'object' && channel?.archived) && !pinned) return null;
  const isPinned = Boolean(pinned);
  return { id: isPinned ? 'unpin' : 'pin', label: isPinned ? 'Unpin room' : 'Pin room', pinned: isPinned, action: onTogglePin };
}
