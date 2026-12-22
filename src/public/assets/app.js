import { channelContext } from './context-usage.js';
import {
  api,
  approveRelay,
  clickBrowserPreview,
  closeBrowserPreview,
  copyToClipboard,
  createInvite,
  createRemotePairCode,
  decideComputerApproval,
  dismissOnboarding,
  dropRelay,
  getBrowserConsole,
  getBrowserScreenshot,
  getBrowserStatus,
  getComputerApprovals,
  getComputerAudit,
  getComputerUseStatus,
  getGitDiff,
  getGitHubIssues,
  getGitHubPrs,
  getGitStatus,
  getNeedsYou,
  getOnboardingStatus,
  getPendingRelays,
  getPrFeedback,
  getProjectConfig,
  getRemoteAccess,
  getUsageWindows,
  getWebPushStatus,
  getWorkspaceRepos,
  handoffAgentRun,
  initProjectConfig,
  inspectBrowserAt,
  listInvites,
  onboardingConnectAll,
  openBrowserPreview,
  resumeHopCeiling,
  revokeInvite,
  runClaimInWorktree,
  sendBrowserToChat,
  sendPrFeedback,
  sendTestWebPush,
  setChannelRelayMode,
  setUnauthorizedHandler,
  showToast,
  startIssueWorktree,
  startRemoteTunnel,
  stopRemoteTunnel,
  subscribeWebPush,
  toggleComputerUse,
  typeBrowserPreview,
  unsubscribeWebPush,
  updateRemoteOrigins,
} from './api.js';
import {
  USER_PROFILE_LIMIT,
  WORKSPACE_MEMORY_LIMIT,
  renderAutomationsView,
  scheduleExpression,
  renderMemoryProfileEditor,
} from './automations-ui.js';
import { MAX_SCREENSHOTS, MAX_SCREENSHOT_BYTES, MAX_GALLERY_BYTES } from './chat-images.js';
import { buildBoardModel, renderBoardView } from './board.js';
import { bindChannelMenu, createActionMenu } from './channel-menu.js';
import { openFeedback } from './feedback.js';
import { prReviewMessage } from './pr-review.js';
import { filesInScope, renderDiffDrawer, renderProjectScriptsBar } from './diff-drawer.js';
import { bindSwarmGraphEvents, renderSwarmGraph } from './graph.js';
import { hydrateIcons, iconSvg } from './icons.js';
import { createThreadLibrary } from './thread-library.js';
import { bindGitChanges } from './git-changes.js';
import { openAnswerReview, reviewAnswers } from './answer-review.js';
import { renderMcpInspector } from './inspector.js';
import { createKeyRegistry, formatKeyCombo } from './keys.js';
import {
  renderDetectedClients,
  renderKitchenBar,
  renderContextMeter,
  renderKitchenInspector,
  renderSetupDetectedBar,
  resolveActiveChef,
  setDiffCommentHandler,
} from './kitchen.js';
import { escHtml } from './markdown.js';
import { agentContext, mentionAtCursor, rankMentions, sessionInstructions, suggestWindowHandle } from './mentions.js';
import {
  isDesktopNotifyEnabled,
  sendDesktopNotification,
  toggleDesktopNotifications,
} from './notifications.js';
import {
  buildAboutDiagnosticsMarkdown,
  formatUptime,
  reachableHubUrl,
  renderConnectionsSettingsTab,
  renderDataSettingsTab,
  renderSafetySettingsTab,
  renderSettingsNav,
  renderToolsSettingsTab,
  renderWebhooksSettingsTab,
} from './settings.js';
import { isOwnerCommand, matchSlashCommands, parseSlashCommand } from './slash.js';
import { isSoundEnabled, playCue, setSoundEnabled } from './sound.js';
import {
  applyVoicePostProcess,
  composeVoiceDraft,
  formatAliasLines,
  loadVoicePrefs,
  matchesPttKeyDown,
  matchesPttKeyUp,
  parseAliasLines,
  PTT_HOLD_THRESHOLD_MS,
  saveVoicePrefs,
} from './voice.js';
import {
  buildSendOutputPrompt,
  loadTerminalHistory,
  pushTerminalHistory,
  renderAnsiChunks,
  renderTerminalDrawer,
} from './terminal-drawer.js';
import {
  CONNECT_APPS,
  EVERYDAY_STARTERS,
  HOOK_APPS,
  PLAYBOOK_TEMPLATES,
  PROVIDER_NAMES,
  SOUL_PROFILE_LIMIT,
  buildChannelPinMenuItem,
  buildConnectSnippet,
  buildPromptLinkUrl,
  combineQueuedPrompts,
  computeComposerQuotaWarnings,
  computeRoomRosterBuckets,
  defaultConnectHandle,
  filterConnectApps,
  findThreadMatches,
  formatCompactSpend,
  formatRelativeTime,
  formatSoulCharBudget,
  agentHueClass,
  avatar,
  isGeneralChannel,
  loadPinnedChannels,
  memoryAuthor,
  ownerStarter,
  notWokenReason,
  parseHandoffSlashCommand,
  parsePromptLinkQuery,
  plural,
  renderBrowserInspectorPane,
  renderChannelList,
  renderClaimMenu,
  renderClaimsList,
  renderCompareDeck,
  renderComposerQuotaStrip,
  renderConnectAppGrid,
  renderConnectCategories,
  renderConnectDetails,
  renderFindingsList,
  renderInlineRelayCards,
  renderLedgerHandoffsList,
  renderLedgerMemoryList,
  renderLedgerSecretsList,
  renderMessageFeed,
  renderMessageHtml,
  renderMessageMenu,
  renderMessageWakeStrip,
  renderMissionCard,
  renderNeedsYouDrawer,
  renderOnboardingWizard,
  renderStarterParticipants,
  renderPlaybookCards,
  renderPromptQueueStrip,
  renderRamGuardBody,
  renderRosterList,
  renderRosterMenu,
  renderScopedTokensList,
  renderScopesKanban,
  renderSoulProfileEditor,
  renderSpendBreakdown,
  renderSubthreadBanner,
  renderTidyChannelsBody,
  renderWorktreesList,
  rosterStatusLabel,
  savePinnedChannels,
  stripMarkdownForSpeech,
  mentionsOnlyInbox,
  summarizeNeedsYou,
} from './views.js';
import {
  attachRunnerSSE,
  compactAgentSession,
  getNextBlockedTarget,
  initRunners,
  interruptManagedAgent,
  jumpToApprovalById,
  managedAgentStates,
  openAgentsModal,
  patchManagedAgent,
  removeQueuedTurn,
  renderLiveRuns,
  renderRoomIndicators,
  reorderAgentQueue,
  resetManagedAgent,
  retryFailedRun,
  runnerSnapshot,
  savedContext,
  setChannelOverrides,
  togglePauseRunners,
  updateQueuedTurn,
} from './runners.js';
import { initWorkflows, openWorkflowsDialog } from './workflows.js';
import { blindDraftPlan, renderNotifyBar, resolveRecipients } from './recipients.js';
import { starterDraft, starterParticipants } from './starters.js';
import {
  SEEN_MENTIONS_STORAGE_KEY,
  WORKSPACE_MODE_STORAGE_KEY,
  buildBlindCrosscheckPrompt,
  computeTextareaRows,
  extractWakeableMentions,
  findFirstUnreadSeq,
  findLastEditableSeq,
  formatWindowTitle,
  getAgentChannelMembership,
  getBlindRound,
  getChannelDraft,
  isBlindDraft,
  getCompareTargets,
  getLastRead,
  isChannelMuted,
  isAgentInChannelRoom,
  isDesktopShell,
  loadActiveWorkspace,
  loadDrafts,
  loadLastRead,
  loadUnreadSince,
  loadMutedChannels,
  loadRightPanelWidth,
  loadSeenMentions,
  loadWorkspaceMode,
  mergeBlindRoundIntoMessages,
  messageMentionsActor,
  normalizeChannelRoster,
  parseSeqJumpQuery,
  rankPaletteItems,
  saveActiveWorkspace,
  saveChannelDraft,
  saveLastRead,
  saveRightPanelWidth,
  saveSeenMentions,
  saveSplitMode,
  saveWorkspaceMode,
  toggleMutedChannel,
} from './ux.js';

const $ = (id) => document.getElementById(id);
const el = (t) => (typeof t === 'string' ? $(t) : t);
function mkEl(tag, props = {}) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'role' || k.includes('-')) node.setAttribute(k, v);
    else node[k] = v;
  }
  return node;
}
const on = (t, ev, fn, opts) => el(t)?.addEventListener(ev, fn, opts);
const onClick = (t, fn) => on(t, 'click', fn);
const setHidden = (t, hide) => el(t)?.classList.toggle('hidden', Boolean(hide));
const setText = (t, txt) => {
  const node = el(t);
  if (node) node.textContent = txt;
};
const lastHtmlCache = new WeakMap();
function patchHtml(t, html) {
  const node = el(t);
  if (!node || lastHtmlCache.get(node) === html) return false;
  lastHtmlCache.set(node, html);
  node.innerHTML = html;
  return true;
}
/** Draws a list again but leaves rows that stay the same alone, with what is open, selected or focused in them. */
function patchRows(list, html) {
  if (lastHtmlCache.get(list) === html) return;
  lastHtmlCache.set(list, html);
  const fresh = document.createElement('template');
  fresh.innerHTML = html;
  const old = new Map([...list.children].map((row) => [lastHtmlCache.get(row), row]));
  let next = list.firstElementChild;
  const dropUntil = (end) => { while (next !== end) { const row = next; next = row.nextElementSibling; row.remove(); } };
  for (const row of [...fresh.content.children]) {
    const source = row.outerHTML, same = old.get(source);
    if (same?.parentNode === list) {
      old.delete(source);
      dropUntil(same);
      next = same.nextElementSibling;
    } else {
      lastHtmlCache.set(row, source);
      list.insertBefore(row, next);
    }
  }
  dropUntil(null);
}
const resetHtmlCache = (t) => {
  const node = el(t);
  if (node) lastHtmlCache.delete(node);
};
function bindDialog(dlgId, ...args) {
  const dlg = el(dlgId);
  if (!dlg) return;
  const opts = args.length && args[args.length - 1] && typeof args[args.length - 1] === 'object' ? args.pop() : null;
  for (const id of args) if (id) onClick(id, () => dlg.close());
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });
  if (opts?.onClose) dlg.addEventListener('close', opts.onClose);
}
function delegate(t, evOrRoutes, maybeRoutes) {
  const ev = typeof evOrRoutes === 'string' ? evOrRoutes : 'click';
  const routes = Array.isArray(maybeRoutes) ? maybeRoutes : Object.entries(typeof evOrRoutes === 'string' ? maybeRoutes : evOrRoutes);
  on(t, ev, async (e) => {
    for (const [sel, fn] of routes) {
      const m = e.target.closest?.(sel);
      if (m) {
        if ((await fn(m, e)) !== false) return;
      }
    }
  });
}
const jsonApi = (method, path, body, opts = {}) =>
  api(path, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), ...opts });
const postJson = (path, body, opts) => jsonApi('POST', path, body, opts);
const patchJson = (path, body, opts) => jsonApi('PATCH', path, body, opts);
const putJson = (path, body, opts) => jsonApi('PUT', path, body, opts);
const delJson = (path, body, opts) => jsonApi('DELETE', path, body, opts);
const safeJson = (ev) => {
  try {
    return ev?.data ? JSON.parse(ev.data) : null;
  } catch {
    return null;
  }
};
async function withToast(fn, { okMsg, errMsg, variant = 'success', duration } = {}) {
  try {
    const res = await fn();
    if (okMsg) showToast(typeof okMsg === 'function' ? okMsg(res) : okMsg, variant, duration);
    return { ok: true, data: res };
  } catch (err) {
    showToast(err?.message || errMsg || 'Action failed', 'error', duration && duration > 3400 ? duration : undefined);
    return { ok: false, error: err };
  }
}
async function withBtnBusy(btn, busyTextOrFn, maybeFn) {
  const busyText = typeof busyTextOrFn === 'function' ? null : busyTextOrFn;
  const fn = typeof busyTextOrFn === 'function' ? busyTextOrFn : maybeFn;
  const prevHtml = btn && busyText != null ? btn.innerHTML : null;
  if (btn) {
    btn.disabled = true;
    if (busyText != null) btn.textContent = busyText;
  }
  try {
    return await fn();
  } catch (err) {
    showToast(err?.message || 'Action failed', 'error');
    return undefined;
  } finally {
    if (btn?.isConnected) {
      btn.disabled = false;
      if (prevHtml != null) btn.innerHTML = prevHtml;
    }
  }
}
/** Render, then put focus back on the control that matches `selector`. An empty selector restores nothing. */
function preserveFocus(container, selector, renderFn) {
  if (!container) return;
  const active = document.activeElement;
  const matched = Boolean(selector) && container.contains(active) && active.matches(selector);
  const range = matched && active.selectionStart != null ? [active.selectionStart, active.selectionEnd] : null;
  renderFn();
  const next = matched && container.querySelector(selector);
  if (!next) return;
  next.focus();
  if (range) try { next.setSelectionRange(...range); } catch { /* not a text field */ }
}
function lsSet(key, val) {
  try {
    localStorage.setItem(key, val);
  } catch {
    /* ignore */
  }
}
const activeActor = () => state.currentSender || state.publicConfig.defaultHuman || 'human';
const wsEnc = () => encodeURIComponent(state.workspaceId || 'default');

const state = {
  view: 'chat',
  workspaceId: loadActiveWorkspace(window.localStorage, 'default'),
  workspaces: [{ id: 'default', name: 'Default', cwd: '', description: '' }],
  channel: 'general',
  kindFilter: 'all',
  pinnedOnly: false,
  mentionsOnly: false,
  search: '',
  drafts: loadDrafts(window.localStorage),
  lastReadByChannel: loadLastRead(window.localStorage),
  unreadSince: null,
  mutedChannels: loadMutedChannels(window.localStorage),
  unreadDividerSeq: null,
  publicConfig: {
    hubName: 'Agent Hub',
    preset: 'general',
    labels: {},
    defaultHuman: 'human',
    bridgeEnabled: false,
    rootDir: '',
    baseUrl: window.location.origin,
  },
  channels: [],
  agents: [],
  projects: [],
  messages: [],
  recentAuthors: new Map(),
  hasMoreMessages: false,
  latestSeq: 0,
  unreadByChannel: {},
  unreadBelow: 0,
  claims: [],
  claimsViewMode: ['kanban', 'worktrees'].includes(localStorage.getItem('ahub_claims_view'))
    ? localStorage.getItem('ahub_claims_view')
    : 'list',
  worktrees: [],
  worktreesIsGit: true,
  worktreesLoading: false,
  selectedWorktreeDiffId: null,
  selectedWorktreeDiff: null,
  worktreeConflict: null,
  kanbanReleasedExpanded: false,
  draggingScopeKey: null,
  readyClaimKeys: new Set(),
  findings: [],
  ledgerTab: 'findings',
  ledgerMemory: [],
  ledgerHandoffs: [],
  ledgerSecrets: [],
  revealedSecrets: new Map(),
  usageData: null,
  settingsWebhook: null,
  settingsBackups: null,
  webhookTestResult: null,
  webhookSaving: false,
  webhookTesting: false,
  notifiedEventKeys: new Set(),
  boardMessages: [],
  boardClaims: [],
  chatNeedsRefresh: false,
  boardFindings: [],
  radarFilterAgent: 'all',
  missionPlaybooksOpen: false,
  mcpTraces: [],
  mcpTraceFilter: { query: '', agent: 'all' },
  diffChips: [],
  selectedChefId: null,
  inspectedAgentId: null,
  inspectedData: { runs: [], memory: [] },
  replyTo: null,
  editingSeq: null,
  editingIn: 'messageList', // or 'splitPaneBody': the feed that shows the edit box
  threadSeq: null,
  threadData: null,
  threadRoom: null, // people of the open thread's room, when that is not the selected room
  currentSender: localStorage.getItem('ahub_sender') || '',
  uiMode: loadWorkspaceMode(window.localStorage, { preset: 'general' }),
  connectClient: 'claude-desktop',
  connectAgent: 'claude',
  connectAgentCustom: false,
  connectCategory: 'popular',
  connectQuery: '',
  connectManualOpen: null,
  setupClientsData: null,
  setupLocalAvailable: true,
  setupPreview: null,
  setupPreviewLoading: false,
  setupApplying: false,
  setupApplyingAll: false,
  setupApplyResult: null,
  setupHooksData: null,
  setupHooksAvailable: true,
  setupHooksBusy: false,
  setupHooksResult: null,
  hooksIncludeAsyncRewake: true,
  reachability: null,
  reachabilityUnavailable: false,
  channelRoster: null,
  channelRosterUnavailable: false,
  channelRosterBusy: false,
  rosterAddSectionOpen: false,
  rosterOfflineSectionOpen: false,
  autoWakePerAgent: {},
  autoWakeConfigLoaded: false,
  autoWakeBusy: false,
  wakeStatusBySeq: new Map(),
  deliveryBySeq: new Map(),
  sseHadDrop: false,
  scopedTokens: [],
  mintedToken: null,
  paletteIdx: 0,
  mentionIdx: 0,
  mentionMatches: [],
  slashMatches: [],
  popupMode: null,
  es: null,
  reconnectTimer: null,
  reconnectDelay: 1200,
  searchDebounce: null,
  aboutInfo: null,
  checkingUpdates: false,
  // v3.0 Harness state
  rightPanelWidth: loadRightPanelWidth(window.localStorage, 296),
  splitMode: 'off',
  splitChannel: '',
  splitMessages: [],
  channelAttention: {},
  channelWorktrees: {},
  planModeByChannel: {},
  gitStatus: null,
  gitDiff: null,
  gitBranches: null,
  gitCheckpoints: [],
  gitPr: null,
  diffOpen: false,
  diffScope: 'unstaged',
  diffViewMode: 'unified',
  diffSelectedFile: '',
  diffFileFilter: '',
  diffSelectedCheckpoint: '',
  diffTurnEnd: '', // the checkpoint after a turn, while the panel shows what that turn changed
  diffCommitMsg: '',
  diffPrDrafts: new Map(),
  diffLoading: false,
  diffBusy: '',
  diffError: '',
  terminalOpen: false,
  terminalPresets: [],
  terminalRuns: [],
  terminalActiveRunId: null,
  terminalHistory: loadTerminalHistory(window.localStorage),
  terminalHistIdx: -1,
  fileAttachments: [],
  fileMentionMatches: [],
  skills: [],
  memoryTab: 'notes',
  memoryProfiles: {
    user: { content: '', updatedAt: '', diskPath: '' },
    workspace: { content: '', updatedAt: '', diskPath: '' },
    soul: { content: '', updatedAt: '', diskPath: '', maxChars: SOUL_PROFILE_LIMIT },
  },
  memoryProfileSaving: false,
  automationsTab: 'routines',
  automations: [],
  automationRuns: [],
  automationStatus: null,
  automationsUnavailable: [],
  automationsLoading: false,
  settingsTelegramBridge: null,
  telegramTestResult: null,
  telegramSaving: false,
  telegramTesting: false,
  editingQueueKey: null,
  lastBlockedId: null,
  offlineGraceTimer: null,
  blindCompose: false,
  blindNeedsAgents: false,
  // v3.4.0 Needs You, Controlled Relay Gate & GitHub Issues/PRs state
  needsYou: null,
  pendingRelays: [],
  relayDrafts: new Map(),
  needsYouBusy: new Set(),
  githubIssues: null,
  githubPrs: null,
  githubLoading: false,
  githubError: '',
  githubSelectedAgent: '',
  githubCompareAgent: '',
  // v3.5.0 Multiplayer Teammate Invites
  settingsInvites: [],
  createdInvite: null,
  creatingInvite: false,
  inviteError: '',
  // v3.6.0 Remote Access, ChatGPT Connector & Audit Trail
  remoteAccess: null,
  remoteOriginsBusy: false,
  remoteTunnelBusy: false,
  remotePairBusy: false,
  remotePairCode: null,
  webPushBusy: false,
  webPushStatusMsg: '',
  // v3.7.0 Slide-Out Browser Preview, Design Mode & Screenshot Annotator
  browser: {
    open: false,
    loading: false,
    sending: false,
    mode: 'inspect',
    annotateTool: 'pin',
    status: null,
    url: 'http://localhost:3000',
    title: '',
    viewport: { width: 1280, height: 800 },
    screenshotDataUrl: '',
    inspectedElement: null,
    cropDataUrl: '',
    annotations: [],
    consoleEntries: [],
    networkErrors: [],
    note: '',
    targetAgent: '',
    typeSelector: '',
    typeText: '',
    typeClear: true,
    typeSubmit: true,
    error: '',
  },
  // v3.8.0 First-Run Wizard, Voice Dictation, Live Usage Windows & Computer Use
  onboarding: null,
  onboardingConnecting: false,
  onboardingResult: null,
  onboardingIncludeLockGuards: true,
  onboardingAutoChecked: false,
  usageWindows: null,
  computerStatus: null,
  computerBusy: false,
  computerExporting: false,
  computerAuditVerified: null,
  voice: {
    active: false,
    wantActive: false,
    stopping: false,
    pendingAutoSend: false,
    pttHeld: false,
    pointerDownAt: 0,
    activePointerId: null,
    capturedInHold: false,
    sessionBaseValue: '',
    sessionFinalRaw: '',
    startedChannel: '',
    startedWorkspace: '',
    startedAt: 0,
    fastEndCount: 0,
    stopTimer: null,
    restartTimer: null,
    recognition: null,
    interim: '',
    prefs: loadVoicePrefs(window.localStorage),
    micStream: null,
    micCtx: null,
    micRaf: 0,
    micLevel: 0,
    peakRms: 0,
    silentWarned: false,
    micLabel: '',
  },
  ram: {
    data: null,
    loading: false,
    freeing: false,
    lastFree: null,
  },
  foldHandoffs: true,
  expandedHandoffGroups: new Set(),
  // v3.9.0 Multi-Repo Diff Switcher, Project Config Scripts, Handoff, Visual Replies & Prompt Links
  workspaceRepos: [],
  diffSelectedRepo: '',
  projectConfig: null,
  // v4.0.0 Read Aloud TTS, Find-in-Thread, Pop-Out Mode & Pinned Rooms
  speakingSeq: null,
  speakingUtterance: null,
  findInThread: {
    open: false,
    query: '',
    matches: [],
    activeSeq: null,
    activeIndex: -1,
  },
  isPopoutMode: false,
  requestedInitialChannel: '',
  pinnedChannels: loadPinnedChannels(window.localStorage),
  pinnedGroupOpen: true,
  tempGroupOpen: false,
  quietGroupOpen: false,
  subthreadsOpen: new Map(),
};

const recentlyRevealedBlindIds = new Set();

// ---------------- Theme Management ----------------

function applyTheme(theme) {
  const next = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  lsSet('ahub_theme', next);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', next === 'light' ? '#f5f7fa' : '#0d0e11');
  patchHtml('themeIcon', iconSvg(next === 'dark' ? 'sun' : 'moon'));
  setText('themeLabelText', next === 'dark' ? 'Switch to Light' : 'Switch to Dark');
  if (state.findInThread?.open) applyFindInThreadHighlights({ scroll: false });
  if (state.speakingSeq != null) syncReadAloudUI();
}

function initTheme() {
  const saved = localStorage.getItem('ahub_theme');
  applyTheme(saved || (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
}

function setDesktopRosterVisible(visible, { persist = true } = {}) {
  const show = Boolean(visible);
  $('appShell')?.classList.toggle('roster-collapsed', !show);
  $('rosterToggleBtn')?.classList.toggle('active-toggle', show && window.innerWidth > 1120);
  if (persist) lsSet('ahub_roster_collapsed', show ? '0' : '1');
}

function initDesktopRosterPref() {
  let saved = null;
  try { saved = localStorage.getItem('ahub_roster_collapsed'); } catch { /* ignore */ }
  setDesktopRosterVisible(saved === null ? state.uiMode === 'full' && window.innerWidth >= 1440 : saved !== '1', { persist: false });
}

// ---------------- Workspace Mode (Simple vs. Full) ----------------

function syncLatestSeqDisplays() {
  setText('seqBadge', `seq ${state.latestSeq}`);
  setText('inspectorSeqMeta', `Latest message #${state.latestSeq}`);
}

function applyWorkspaceMode(mode, { persist = true, silent = false } = {}) {
  const next = persist
    ? saveWorkspaceMode(window.localStorage, mode)
    : String(mode || '').trim().toLowerCase() === 'full' ? 'full' : 'simple';
  state.uiMode = next;
  const isSimple = next === 'simple';
  document.documentElement.dataset.uiMode = next;
  initDesktopRosterPref();

  document.querySelectorAll('[data-ui-mode-btn]').forEach((btn) => {
    const active = btn.dataset.uiModeBtn === next;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  const ledgerLabel = isSimple ? 'Notes' : state.publicConfig.labels?.ledgerTab || 'Ledger';
  for (const [id, txt] of [
    ['ledgerTabLabel', ledgerLabel],
    ['mobileLedgerTabLabel', ledgerLabel],
    ['agentsListTitle', isSimple ? 'Your AIs' : 'Your agents'],
    ['ledgerFindingsTabLabel', isSimple ? 'Saved Notes' : 'Findings'],
    ['ledgerMemoryTabLabel', isSimple ? 'AI Memory' : 'Memory'],
    ['toggleFindingFormLabel', isSimple ? 'Add Note' : 'Add Entry'],
  ]) setText(id, txt);
  const ledgerTab = document.querySelector('.view-tab[data-view="findings"]');
  if (ledgerTab) ledgerTab.title = `${ledgerLabel} (Ctrl+4)`;

  for (const selId of ['findingStatusFilter', 'findingStatusInput']) {
    const sel = $(selId);
    if (!sel) continue;
    sel.querySelectorAll('option[data-dev-only="1"]').forEach((opt) => {
      opt.hidden = opt.disabled = isSimple;
    });
    if (isSimple && ['submitted', 'known_issue', 'duplicate'].includes(sel.value)) {
      sel.value = selId === 'findingStatusFilter' ? 'all' : 'open';
    }
  }

  if (isSimple) {
    if (['board', 'claims', 'radar', 'automations'].includes(state.view)) switchView('chat');
    else if (state.view === 'findings' && ['handoffs', 'secrets'].includes(state.ledgerTab)) setLedgerTab('findings');
    if (state.inspectedAgentId) closeKitchenInspector();
    if (state.diffOpen) closeDiffDrawer();
    if (state.terminalOpen) closeTerminalDrawer();
    if (state.browser.open) closeBrowserDrawer();
    if (state.splitMode !== 'off') setSplitMode('off', { persist: false });
    setHidden('agentForm', true);
    setHidden('filesRow', true);
  }

  renderWorkspaceBar();
  renderWorkspaceGitBar();
  updateHeader();
  renderPlaybookStrip();
  if (state.agents.length || $('rosterList')?.innerHTML) renderRoster();
  updateNotifyBar();
  resetHtmlCache('kitchenBar');
  renderKitchenBarUI();
  renderPromptQueueUI();
  if (state.view === 'findings') renderFindings();
  if ($('connectDialog')?.open) { renderConnectBrowser(); renderConnectSnippet(); }
  if ($('playbooksDialog')?.open) openPlaybooksDialog();
  if (!silent && !isSimple && !isTeammateSession()) loadWorkspaceRepos().then(() => loadGitStatus()).catch(() => {});
}

function initWorkspaceMode() {
  applyWorkspaceMode(loadWorkspaceMode(window.localStorage, { preset: state.publicConfig.preset }), { persist: false, silent: true });
}

// ---------------- Drawers & Modals ----------------

function setMobileDrawer(side = null) {
  $('leftSidebar').classList.toggle('open', side === 'left');
  $('rightPanel').classList.toggle('open', side === 'right');
  setHidden('drawerBackdrop', !side);
  if (!side) checkSeenMentions();
}
const closeMobileDrawers = () => setMobileDrawer(null);
const openLeftDrawer = () => setMobileDrawer('left');
const openRightDrawer = () => setMobileDrawer('right');

// The button that opened a side panel gets the focus back when the panel closes.
const panelOpeners = {};
const isFocusLost = () => {
  const a = document.activeElement;
  return !a || a === document.body || !a.offsetWidth || Boolean(window.innerWidth <= 1120 && a.closest('#rightPanel:not(.open)'));
};
function rememberOpener(panel) { panelOpeners[panel] = isFocusLost() ? null : document.activeElement; }
// The top bar hides and shows its buttons a moment after a panel opens or closes.
const topbarSettled = () => new Promise((done) => setTimeout(done, 100));
async function returnFocus(...candidates) {
  const visible = (el) => el?.isConnected && el.offsetWidth > 0;
  if (!candidates.some(visible)) await topbarSettled();
  if (isFocusLost()) [...candidates, $('mobileMoreBtn'), $('rosterToggleBtn')].find(visible)?.focus({ preventScroll: true });
}
async function focusPanel(el) {
  const focus = () => { if (isFocusLost() && el.offsetWidth) el.focus({ preventScroll: true }); };
  focus();
  await topbarSettled();
  focus();
}

function closeMobileOverflowMenu() {
  setHidden('mobileOverflowMenu', true);
  $('mobileMoreBtn')?.setAttribute('aria-expanded', 'false');
}

function syncCompanionActions() {
  if (typeof window.__ahubChangeRoom !== 'function') return;
  for (const btn of document.querySelectorAll('[data-change-room]')) {
    btn.classList.remove('hidden');
    btn.addEventListener('click', window.__ahubChangeRoom);
  }
  setText('authOsDesc', 'Use the sign-in file from the computer running this room.');
}

function showAuthDialog() {
  state.diffPrDrafts.clear();
  for (const id of ['compareReviewDialog', 'threadsDialog', 'feedbackDialog', 'changesDialog', 'turnActionDialog', 'workflowsDialog']) $(id)?.close();
  const dlg = $('authDialog');
  const desc = $('authOsDesc');
  if (desc) {
    const ua = String(navigator.userAgent || '').toLowerCase();
    desc.innerHTML = ua.includes('windows')
      ? 'Open the <strong>Agent Hub</strong> desktop app to sign in automatically, or sign in to this browser session using your local token file.'
      : ua.includes('mac os') || ua.includes('macintosh')
        ? 'Open <strong>Agent Hub.app</strong> to sign in automatically, or sign in to this browser session using your local token file.'
        : 'Open the <strong>Agent Hub</strong> desktop app or run <code>agent-hub start --open</code> to sign in automatically, or choose your local token file below.';
  }
  syncCompanionActions();
  if (!dlg.open) {
    dlg.showModal();
    $('authChooseFile').focus();
  }
}

function setConnectionState(mode, label) {
  state.roomConnected = mode === 'live';
  renderRoomIndicators();
  const pill = $('connIndicator');
  if (pill) {
    pill.className = `conn-indicator conn-${mode}`;
    pill.title = mode === 'live' ? 'Live SSE stream connected' : label || mode;
  }
  setText('connStatusText', mode === 'live' ? '' : mode === 'connecting' ? 'Syncing' : 'Offline');
}

// ---------------- Dynamic Selects & Mention Chips ----------------

const currentActor = () => state.publicConfig?.currentActor || null;
const isTeammateSession = () => String(currentActor()?.role || '').toLowerCase() === 'teammate';
// "You (Human)" is the owner's default name, and is wrong for anyone else reading it.
const viewerRights = () => ({ owner: !isTeammateSession(), viewer: String(currentActor()?.handle || '') || state.publicConfig.defaultHuman });
const agentsForViewer = (agents) => (isTeammateSession()
  ? agents.map((a) => (a.display_name === 'You (Human)' ? { ...a, display_name: 'Owner' } : a))
  : agents);

function syncActorSession() {
  const actor = currentActor();
  const isTeammate = isTeammateSession();
  document.documentElement.dataset.actorRole = isTeammate ? 'teammate' : 'owner'; // app.css hides [data-owner-only] from teammates
  if (isTeammate) {
    $('changesDialog')?.close();
    if ($('threadsDialog')?.open) { $('compareReviewDialog')?.close(); $('threadsDialog').close(); }
    if ($('workflowsDialog')?.open) $('workflowsDialog').close();
    if ($('onboardingDialog')?.open) $('onboardingDialog').close();
    if (state.claimsViewMode === 'worktrees') state.claimsViewMode = 'list';
    $('needsYouDrawer')?.close();
    $('needsYouBody')?.replaceChildren();
    renderedInbox = null;
    Object.assign(state, { needsYou: null, usageWindows: null, computerStatus: null, workspaceRepos: [], diffSelectedRepo: '', projectConfig: null });
    renderNeedsYouPill();
    closeBrowserDrawer();
    if ($('browserDrawer')) $('browserDrawer').hidden = true;
  }
  const handle = String(actor?.handle || '').trim();
  const badge = $('teammateBadge');
  if (badge) {
    const show = isTeammate && Boolean(handle);
    badge.textContent = show ? `@${handle} · Teammate` : '';
    if (show) badge.title = actor?.displayName ? `${actor.displayName} (@${handle}) · Teammate session` : `@${handle} · Teammate session`;
    badge.classList.toggle('hidden', !show);
  }
  if (isTeammate && handle) state.currentSender = handle;
  if ($('senderSelect')) $('senderSelect').disabled = isTeammate;
  syncRelayModeBtn();
}

function populateAgentControls() {
  const defaultHuman = state.publicConfig.defaultHuman || 'human';
  const teammateHandle = isTeammateSession() ? String(currentActor()?.handle || '').trim() : '';
  const agentsById = new Map(state.agents.map((a) => [a.id, a]));
  const ids = [...new Set([teammateHandle, defaultHuman, ...state.agents.filter((a) => !a.metadata?.removed_at).map((a) => a.id)])]
    .filter((id) => id && id !== 'system');
  state.currentSender = teammateHandle || (state.currentSender && ids.includes(state.currentSender) ? state.currentSender : ids[0] || 'human');

  const optionsHtml = (teammateHandle ? [teammateHandle] : ids).map((id) => `<option value="${escHtml(id)}">@${escHtml(id)}</option>`).join('');
  if (patchHtml('senderSelect', optionsHtml)) {
    for (const selId of ['claimOwnerSelect', 'findingOwnerSelect']) {
      const prev = $(selId).value;
      $(selId).innerHTML = optionsHtml;
      $(selId).value = ids.includes(prev) ? prev : state.currentSender;
    }
    patchHtml('wtAgentList', ids.map((id) => `<option value="${escHtml(id)}"></option>`).join(''));
  }
  $('senderSelect').value = state.currentSender;
  $('senderSelect').disabled = Boolean(teammateHandle);

  const room = state.channel;
  const activeRoster = room && room !== 'all' ? activeChannelRoster(room) : null;
  const mentionable = ids.filter((id) => {
    if (id === state.currentSender) return false;
    const a = agentsById.get(id);
    if (a?.metadata?.retired_at || a?.metadata?.removed_at) return false;
    if (room && room !== 'all' && a?.metadata?.excluded_channels?.includes(room)) return false;
    if (activeRoster) {
      const mem = getAgentChannelMembership(id, { channelRoster: activeRoster, reachability: state.reachability, channel: room, agent: a || null });
      if (mem === 'kicked' || (activeRoster.restricted && mem !== 'member')) return false;
    }
    return true;
  }).sort((a, b) => (String(agentsById.get(a)?.status || '').toLowerCase() === 'offline' ? 1 : 0) - (String(agentsById.get(b)?.status || '').toLowerCase() === 'offline' ? 1 : 0));

  const chipsHtml = [
    ...mentionable.slice(0, 6).map((id) => {
      const a = agentsById.get(id);
      const name = a?.display_name && a.display_name !== id ? a.display_name : '';
      return `<button type="button" class="mention-chip" data-mention="@${escHtml(id)}" title="${escHtml(name ? `${name} · @${id}` : `@${id}`)}">@${escHtml(id)}</button>`;
    }),
    '<button type="button" class="mention-chip" data-mention="@all">@all</button>',
  ].join('');
  patchHtml('mentionChipBar', chipsHtml);
}

// ---------------- Workspaces / Project Sessions (Phase 8) ----------------

const currentWorkspace = () =>
  state.workspaces.find((w) => w.id === state.workspaceId) ||
  state.workspaces[0] || { id: 'default', name: 'Default', cwd: '', description: '' };

const workspaceChannels = (wsId = state.workspaceId) =>
  state.channels.filter((c) => (c.workspace_id || 'default') === (wsId || 'default'));

function defaultChannelForWorkspace(wsId = state.workspaceId) {
  const id = wsId || 'default';
  const wsChs = workspaceChannels(id).filter((c) => !c.archived);
  const expected = id === 'default' ? 'general' : `${id}__general`;
  return wsChs.find((c) => c.name === expected)?.name || wsChs[0]?.name || expected;
}

function channelLabel(chOrName) {
  if (!chOrName) return 'general';
  if (typeof chOrName === 'object') return chOrName.display_name || chOrName.name;
  return state.channels.find((c) => c.name === chOrName)?.display_name || chOrName;
}

function isDefaultGeneral(ch) {
  if (!ch) return false;
  const wsId = ch.workspace_id || 'default';
  return ch.name === 'general' || (wsId !== 'default' && ch.name === `${wsId}__general`);
}

function renderWorkspaceBar() {
  const sel = $('workspaceSelect');
  if (!sel) return;
  const list = state.workspaces.filter((w) => !w.archived);
  const items = list.length ? list : [{ id: 'default', name: state.publicConfig.hubName || 'Default', cwd: '', description: '' }];
  $('workspaceBar')?.classList.toggle('single-workspace', items.length <= 1);
  if (!items.some((w) => w.id === state.workspaceId)) state.workspaceId = saveActiveWorkspace(window.localStorage, items[0].id);
  patchHtml(sel, items.map((w) => `<option value="${escHtml(w.id)}">${escHtml(w.name)}</option>`).join(''));
  sel.value = state.workspaceId;

  const ws = currentWorkspace();
  const cwdEl = $('workspaceCwdLabel');
  if (cwdEl) {
    const cwd = (ws.cwd || '').trim();
    cwdEl.textContent = cwd;
    cwdEl.title = cwd ? `Session folder: ${cwd}` : '';
    cwdEl.classList.toggle('hidden', !cwd);
  }
  const newChBtn = $('newChannelBtn');
  if (newChBtn) {
    const label = `New room in ${ws.name}`;
    newChBtn.title = label;
    newChBtn.setAttribute('aria-label', label);
  }
  setText('newChHeading', `New room in ${ws.name}`);
}

async function selectWorkspace(nextWsId, { load = true } = {}) {
  const targetId = String(nextWsId || 'default').trim().toLowerCase() || 'default';
  const prevChannel = composerChannel();
  if (prevChannel) persistCurrentDraft(prevChannel);

  const valid = state.workspaces.some((w) => w.id === targetId && !w.archived) ? targetId : 'default';
  if (valid !== state.workspaceId) {
    routinesRequest++;
    skillsRequest++;
    $('viewAutomations')?.replaceChildren();
    $('messageList').replaceChildren();
    Object.assign(state, {
      usageData: null, usageWindows: null, needsYou: null, automations: [], automationRuns: [],
      automationStatus: null, automationsUnavailable: [], automationsLoading: false, skills: [],
      messages: [], claims: [], findings: [], ledgerHandoffs: [], boardClaims: [], boardMessages: [],
      boardFindings: [], boardJobFormOpen: false, radarFilterAgent: 'all', chatNeedsRefresh: true, editingSeq: null,
      splitChannel: '', splitMessages: [], worktrees: [],
    });
    if ($('rosterSearch')) $('rosterSearch').value = '';
    renderNeedsYouPill();
    renderNeedsYouDrawerUI();
    renderUsageTelemetry();
    for (const id of ['changesDialog', 'threadsDialog', 'compareReviewDialog']) $(id)?.close();
    closeThread();
  }
  Object.assign(state, {
    workspaceId: saveActiveWorkspace(window.localStorage, valid),
    channel: defaultChannelForWorkspace(valid),
    pinnedOnly: false, unreadDividerSeq: null, replyTo: null,
    selectedWorktreeDiffId: null, selectedWorktreeDiff: null, worktreeConflict: null,
    githubIssues: null, githubPrs: null, githubError: '',
    workspaceRepos: [], diffSelectedRepo: '', diffTurnEnd: '', projectConfig: null,
  });
  clearRevealedSecrets();
  $('pinnedToggleBtn')?.setAttribute('aria-pressed', 'false');
  setHidden('replyBanner', true);
  clearScreenshot('room');
  for (const id of ['claimProjectFilter', 'findingProjectFilter']) if ($(id)) $(id).value = 'all';

  renderWorkspaceBar();
  populateChannelAndProjectSelects();
  renderChannels();
  updateHeader();
  restoreChannelDraft(composerChannel());
  if (state.view === 'board') renderBoard();
  if (state.view === 'radar') renderRadar();

  if (load) {
    if (state.view !== 'automations') loadWorkspaceSkills().catch(() => {});
    const loaders = {
      automations: loadAutomationsData,
      board: loadBoardData,
      radar: loadRadarData,
      claims: () => (state.claimsViewMode === 'worktrees' ? loadWorktrees() : loadClaims()),
      findings: loadFindings,
    };
    if (state.splitMode === 'room') loadSplitRoomMessages();
    await (loaders[state.view] || loadMessages)();
    await Promise.all([
      loadOverview(), loadNeedsYou(),
      loadUsageData(), loadReachability().catch(() => {}), loadChannelMembers().catch(() => {}),
    ]);
  }
}

let wsDlgMode = 'create';

function openWorkspaceDialog(mode = 'create') {
  wsDlgMode = mode === 'edit' ? 'edit' : 'create';
  const ws = currentWorkspace();
  const isEdit = wsDlgMode === 'edit';
  setText('wsDlgTitle', isEdit ? `Session Settings · ${ws.name}` : 'New Session');
  setText('wsSaveBtn', isEdit ? 'Save Changes' : 'Create Session');
  $('wsNameInput').value = isEdit ? ws.name || '' : '';
  $('wsCwdInput').value = isEdit ? ws.cwd || '' : '';
  $('wsDescInput').value = isEdit ? ws.description || '' : '';
  setText('wsDlgErr', '');

  const delBtn = $('wsDeleteBtn');
  if (delBtn) {
    delBtn.classList.toggle('hidden', !isEdit || ws.id === 'default');
    delBtn.dataset.confirmArmed = '';
    delBtn.classList.remove('is-armed');
    delBtn.textContent = 'Delete session';
  }
  const showStarters = !isEdit && Boolean(state.publicConfig.runnersEnabled);
  setHidden('wsStarterSection', !showStarters);
  if (showStarters) {
    patchHtml(
      'wsStarterProviders',
      ['claude', 'codex', 'antigravity']
        .map((id) => `<label class="ws-starter-chip"><input type="checkbox" value="${id}" /><span>${PROVIDER_NAMES[id]}</span></label>`)
        .join(''),
    );
  }
  $('workspaceDialog').showModal();
  $('wsNameInput').focus();
  if (isEdit) $('wsNameInput').select();
}

function bindWorkspaceDialog() {
  on('workspaceSelect', 'change', (e) => selectWorkspace(e.target.value));
  onClick('newWorkspaceBtn', () => openWorkspaceDialog('create'));
  onClick('editWorkspaceBtn', () => openWorkspaceDialog('edit'));
  bindDialog('workspaceDialog', 'closeWorkspaceBtn', 'wsCancelBtn');
  onClick('wsDeleteBtn', async () => {
    const ws = currentWorkspace();
    if (!ws || ws.id === 'default' || !armDestructiveButton($('wsDeleteBtn'))) return;
    try {
      const res = await delJson(`/api/workspaces/${encodeURIComponent(ws.id)}`);
      if (Array.isArray(res.workspaces)) state.workspaces = res.workspaces;
      if (Array.isArray(res.channels)) state.channels = res.channels;
      $('workspaceDialog').close();
      routineDrafts.delete(routineDraftKey('routine', ws.id));
      routineDrafts.delete(routineDraftKey('skill', ws.id));
      await selectWorkspace('default');
      showToast(`Session "${ws.name}" deleted (exports saved)`, 'info', 3000);
    } catch (err) {
      setText('wsDlgErr', err.message);
    }
  });
  on('workspaceForm', 'submit', async (e) => {
    e.preventDefault();
    setText('wsDlgErr', '');
    const name = $('wsNameInput').value.trim();
    const cwd = $('wsCwdInput').value.trim();
    const description = $('wsDescInput').value.trim();
    if (!name) return setText('wsDlgErr', 'Session name is required.');
    try {
      if (wsDlgMode === 'edit') {
        const res = await patchJson(`/api/workspaces/${wsEnc()}`, { name, cwd, description });
        if (Array.isArray(res.workspaces)) state.workspaces = res.workspaces;
        $('workspaceDialog').close();
        renderWorkspaceBar();
        updateHeader();
        showToast(`Session "${res.workspace.name}" updated`, 'success');
      } else {
        const starter_providers = [...document.querySelectorAll('#wsStarterProviders input:checked')].map((i) => i.value);
        const res = await postJson('/api/workspaces', { name, cwd, description, starter_providers });
        if (Array.isArray(res.workspaces)) state.workspaces = res.workspaces;
        if (Array.isArray(res.channels)) state.channels = res.channels;
        $('workspaceDialog').close();
        await selectWorkspace(res.workspace.id);
        const started = Array.isArray(res.created_agents) ? res.created_agents.length : 0;
        const warnCount = Array.isArray(res.agent_warnings) ? res.agent_warnings.length : 0;
        showToast(
          started ? `Session "${res.workspace.name}" ready (${started} built-in ${started === 1 ? 'agent' : 'agents'} added)`
            : warnCount ? `Session "${res.workspace.name}" ready (${warnCount} starter agent warning)`
              : `Session "${res.workspace.name}" ready`,
          'success', 3200,
        );
      }
    } catch (err) {
      setText('wsDlgErr', err.message);
    }
  });
}

const activeChannels = () => workspaceChannels().filter((c) => !c.archived);

function populateChannelAndProjectSelects() {
  const active = activeChannels();
  const chOpts = active.map((c) => `<option value="${escHtml(c.name)}">#${escHtml(c.display_name || c.name)}</option>`).join('');
  const prevTarget = $('postChannelSelect').value;
  patchHtml('postChannelSelect', chOpts || `<option value="${escHtml(defaultChannelForWorkspace())}">#general</option>`);
  if (active.some((c) => c.name === prevTarget)) $('postChannelSelect').value = prevTarget;

  const allProjects = [...new Set([...state.projects, ...workspaceChannels().map((c) => c.display_name || c.name)])].sort();
  for (const id of ['claimProjectFilter', 'findingProjectFilter']) {
    const curVal = $(id).value;
    patchHtml(id, `<option value="all">All projects</option>${allProjects.map((p) => `<option value="${escHtml(p)}" ${p === curVal ? 'selected' : ''}>${escHtml(p)}</option>`).join('')}`);
  }
}

// ---------------- Rendering ----------------

function updateChatFilters() {
  const toggle = $('chatFiltersToggle');
  const bar = $('chatFilterBar');
  const inChat = state.view === 'chat';
  const labels = [];
  for (const btn of bar.querySelectorAll('[data-kind]')) {
    const sel = btn.dataset.kind === state.kindFilter;
    btn.classList.toggle('active', sel);
    btn.setAttribute('aria-pressed', String(sel));
    if (sel && btn.dataset.kind !== 'all') labels.push(btn.textContent);
  }
  for (const [id, active, lbl] of [['mentionsOnlyBtn', state.mentionsOnly, $('mentionsOnlyBtn').textContent], ['pinnedToggleBtn', state.pinnedOnly, 'Pinned']]) {
    const btn = $(id);
    if (!btn) continue;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
    if (active) labels.push(lbl);
  }
  toggle.textContent = ['Filters', ...labels].join(' · ');
  toggle.classList.toggle('active-toggle', labels.length > 0);
  toggle.classList.toggle('hidden', !inChat);
  bar.classList.toggle('hidden', !inChat || toggle.getAttribute('aria-expanded') !== 'true');
}

function updateHeader() {
  clearScreenshotForOtherChannel();
  const labels = state.publicConfig.labels || {};
  const isChat = state.view === 'chat';
  updateChatFilters();
  for (const id of ['pinnedToggleBtn', 'popoutChannelBtn', 'mobilePopoutBtn']) setHidden(id, !isChat);
  setHidden('postChannelSelect', state.channel !== 'all');

  const ws = currentWorkspace();
  const wsPre = state.workspaceId !== 'default' ? `${ws.name} · ` : '';
  const isSimple = state.uiMode === 'simple';
  const viewHeaders = {
    board: ['Board', `${wsPre}Who is doing what, and what waits on you`],
    radar: ['Radar', `${wsPre}Who is working and who mentioned whom`],
    claims: [labels.claimsTitle || 'Scopes', `${wsPre}Who has claimed which files and tasks`],
    findings: [isSimple ? 'Notes' : labels.ledgerTab || 'Ledger', `${wsPre}${isSimple ? 'Notes your agents can look up' : 'Notes, decisions and secrets for agents'}`],
    automations: ['Routines', `${wsPre}Scheduled prompts and saved skills`],
  };
  if (viewHeaders[state.view]) {
    setText('topTitle', viewHeaders[state.view][0]);
    setText('topTopic', viewHeaders[state.view][1]);
  } else if (state.channel === 'all') {
    setText('topTitle', 'All rooms');
    setText('topTopic', state.workspaceId !== 'default' ? `Messages from every room in ${ws.name}` : 'Messages from every room');
  } else {
    const ch = state.channels.find((c) => c.name === state.channel);
    setText('topTitle', `#${channelLabel(ch || state.channel)}${ch?.archived ? ' (archived)' : ''}`);
    setText('topTopic', ch?.topic || 'Chat with your connected AIs in one place');
    const pinCount = ch?.pinned_count || 0;
    setText('pinnedBtnLabel', pinCount > 0 ? `Pinned (${pinCount})` : 'Pinned');
  }

  syncLatestSeqDisplays();
  syncArchivedComposer();
  syncRelayModeBtn();
  renderInlineRelayBannerUI();
  renderSubthreadBarUI();
}

function renderSubthreadBarUI() {
  const bar = $('subthreadBar');
  if (!bar) return;
  const ch = state.view === 'chat' && state.channel !== 'all' ? state.channels.find((c) => c.name === state.channel) : null;
  const html = ch ? renderSubthreadBanner(ch, workspaceChannels()) : '';
  bar.classList.toggle('hidden', !html);
  patchHtml('subthreadBar', html);
}

function populateParentChannelSelect(selectEl, { excludeName = '', selectedValue = '' } = {}) {
  if (!selectEl) return;
  const defGen = defaultChannelForWorkspace();
  const candidates = workspaceChannels().filter((c) => !c.archived && c.name !== excludeName && c.kind !== 'temp');
  const list = candidates.length ? candidates : workspaceChannels().filter((c) => !c.archived && c.name !== excludeName);
  const chosen = selectedValue && list.some((c) => c.name === selectedValue) ? selectedValue : defGen;
  selectEl.innerHTML = list.map((c) => `<option value="${escHtml(c.name)}"${c.name === chosen ? ' selected' : ''}>#${escHtml(channelLabel(c))}</option>`).join('');
}

function syncArchivedComposer() {
  const ch = state.view === 'chat' && state.channel !== 'all' ? state.channels.find((c) => c.name === state.channel) : null;
  const archived = Boolean(ch?.archived);
  $('msgInput').disabled = archived;
  $('sendBtn').disabled = archived || sendingMessage || state.blindNeedsAgents;
  if ($('voiceDictateBtn')) $('voiceDictateBtn').disabled = archived;
  if (archived && state.voice.active) stopVoiceDictation();
  let note = $('archivedNote');
  if (archived && !note) {
    note = Object.assign(document.createElement('div'), { id: 'archivedNote', className: 'composer-archived-note' });
    $('composerContext').prepend(note);
  }
  if (note) {
    note.classList.toggle('hidden', !archived);
    if (archived) note.textContent = `#${channelLabel(ch)} is archived and read-only. ${isTeammateSession() ? 'Only the owner can unarchive it.' : 'Open its settings (⋯) and choose Unarchive to post here again.'}`;
  }
}

// ---------- Channel settings: rename, topic, archive / unarchive, delete ----------
const chDlg = { name: '', label: '', mode: '' };

function openChannelDialog(name, focusField = null) {
  const ch = state.channels.find((c) => c.name === name);
  if (!ch) return;
  Object.assign(chDlg, { name: ch.name, label: channelLabel(ch), mode: '' });
  const isGeneral = isDefaultGeneral(ch);
  setText('chDlgTitle', `#${chDlg.label} settings`);
  $('chDlgName').value = chDlg.label;
  $('chDlgName').disabled = isGeneral;
  $('chDlgTopic').value = ch.topic || '';
  const isTemp = ch.kind === 'temp' && !isGeneral;
  setHidden('chDlgTierRow', isGeneral);
  if ($('chDlgKind')) $('chDlgKind').value = isTemp ? 'temp' : 'main';
  setHidden('chDlgParentWrap', !isTemp);
  if (!isGeneral) populateParentChannelSelect($('chDlgParent'), { excludeName: ch.name, selectedValue: ch.parent_channel || defaultChannelForWorkspace() });
  if ($('chDlgAutoNotify')) $('chDlgAutoNotify').checked = Boolean(ch.auto_notify);
  setText('chDlgInfo', `${plural(Number(ch.message_count || 0), 'message')}${ch.archived ? ' · archived (read-only)' : ''}${isGeneral ? ' · #general cannot be renamed, archived or deleted' : ''}`);
  setText('chDlgArchive', ch.archived ? 'Unarchive' : 'Archive…');
  setHidden('chDlgArchive', isGeneral);
  setHidden('chDlgDelete', isGeneral);
  setHidden('chDlgMain', false);
  setHidden('chDlgConfirm', true);
  setText('chDlgErr', '');
  $('channelDialog').showModal();
  $(focusField === 'topic' || isGeneral ? 'chDlgTopic' : 'chDlgName').focus();
}

function showChannelConfirm(mode) {
  const ch = state.channels.find((c) => c.name === chDlg.name);
  if (!ch) return;
  chDlg.mode = mode;
  const label = channelLabel(ch);
  const n = ch.message_count || 0;
  const isDel = mode === 'delete';
  setText('chDlgConfirmText', isDel
    ? `Delete #${label} and its ${plural(n, 'message')}? A JSON export is saved to the hub's data/exports folder first. After that the room, its messages and reactions are gone from the hub. Archive it instead to keep it searchable.`
    : `Archive #${label}? It moves to Archived and becomes read-only: nobody can post there and agents stop answering in it. A reply that is already being written still lands there. Its messages stay searchable, and Unarchive brings it back.`);
  setText('chDlgConfirmBtn', isDel ? 'Delete room' : 'Archive room');
  $('chDlgConfirmBtn').className = `${isDel ? 'btn-danger' : 'btn-primary'} btn-xs`;
  setHidden('chDlgTypeWrap', !isDel);
  if (isDel) {
    setText('chDlgTypeLabel', `Type ${label} to confirm`);
    $('chDlgTypeName').value = '';
  }
  $('chDlgConfirmBtn').disabled = isDel;
  setHidden('chDlgMain', true);
  setHidden('chDlgConfirm', false);
  setText('chDlgErr', '');
  (isDel ? $('chDlgTypeName') : $('chDlgConfirmBtn')).focus();
}

const channelRequest = (method, body) => jsonApi(method, `/api/channels/${encodeURIComponent(chDlg.name)}`, body);

async function refreshChannels() {
  try {
    const data = await api('/api/channels?include_archived=true');
    state.channels = data.channels || state.channels;
  } catch { /* keep what we have */ }
}

function bindChannelDialog() {
  onClick('chDlgCancel', () => $('channelDialog').close());
  onClick('chDlgBack', () => { setHidden('chDlgConfirm', true); setHidden('chDlgMain', false); });
  on('chDlgKind', 'change', () => setHidden('chDlgParentWrap', $('chDlgKind')?.value !== 'temp'));
  onClick('chDlgDelete', () => showChannelConfirm('delete'));
  on('chDlgTypeName', 'input', () => {
    const typed = $('chDlgTypeName').value.trim();
    $('chDlgConfirmBtn').disabled = typed !== chDlg.label && typed !== chDlg.name;
  });
  onClick('chDlgArchive', async () => {
    const ch = state.channels.find((c) => c.name === chDlg.name);
    if (!ch) return;
    if (!ch.archived) return showChannelConfirm('archive');
    try {
      await channelRequest('PATCH', { archived: false });
      $('channelDialog').close();
      showToast(`#${channelLabel(ch)} is active again`, 'success');
    } catch (err) {
      setText('chDlgErr', err.message);
    }
  });
  onClick('chDlgConfirmBtn', async () => {
    try {
      if (chDlg.mode === 'archive') {
        await channelRequest('PATCH', { archived: true });
        showToast(`#${chDlg.label} archived`, 'success');
      } else if (chDlg.mode === 'delete') {
        const typed = $('chDlgTypeName').value.trim();
        if (typed !== chDlg.label && typed !== chDlg.name) return;
        const res = await channelRequest('DELETE');
        syncPinnedChannelDelete(chDlg.name);
        const stranded = (res.agents_without_channels || []).map((a) => '@' + a).join(', ');
        showToast(`#${chDlg.label} deleted (${plural(Number(res.deleted_messages || 0), 'message')}). Export saved.${stranded ? ` ${stranded} listened only there and now listen nowhere.` : ''}`, 'success');
        if (state.channel === chDlg.name) state.channel = defaultChannelForWorkspace();
      }
      $('channelDialog').close();
      await refreshChannels();
      renderChannels();
      updateHeader();
      if (chDlg.mode === 'delete') loadMessages();
    } catch (err) {
      setText('chDlgErr', err.message);
    }
  });
  on('channelDlgForm', 'submit', async (e) => {
    e.preventDefault();
    const ch = state.channels.find((c) => c.name === chDlg.name);
    if (!ch) return;
    const body = {};
    const newName = $('chDlgName').value.trim().replace(/^#/, '');
    if (!isDefaultGeneral(ch) && newName && newName !== chDlg.label && newName !== ch.name) {
      if (!/^[a-z0-9_-]{1,64}$/.test(newName)) return setText('chDlgErr', 'Use lowercase letters, digits, - and _ (up to 64).');
      body.name = newName;
    }
    if ($('chDlgTopic').value.trim() !== (ch.topic || '')) body.topic = $('chDlgTopic').value.trim();
    if (!isDefaultGeneral(ch) && $('chDlgKind')) {
      const nextKind = $('chDlgKind').value === 'temp' ? 'temp' : 'main';
      const curKind = ch.kind === 'temp' ? 'temp' : 'main';
      const nextParent = nextKind === 'temp' ? ($('chDlgParent')?.value || '') : '';
      if (nextKind !== curKind) body.kind = nextKind;
      if (nextParent !== (ch.parent_channel || '')) body.parent_channel = nextParent;
    }
    if ($('chDlgAutoNotify') && Boolean($('chDlgAutoNotify').checked) !== Boolean(ch.auto_notify)) {
      body.auto_notify = Boolean($('chDlgAutoNotify').checked);
    }
    if (!Object.keys(body).length) return $('channelDialog').close();
    try {
      const res = await channelRequest('PATCH', body);
      if (body.name && res?.channel?.name) syncPinnedChannelRename(ch.name, res.channel.name);
      if (body.name && state.channel === ch.name) state.channel = res.channel.name;
      $('channelDialog').close();
      await refreshChannels();
      renderChannels();
      updateHeader();
      syncRoomRosterControls();
      updateNotifyBar();
      showToast(body.name ? `#${chDlg.label} renamed to #${channelLabel(res.channel)}` : 'Room updated', 'success');
    } catch (err) {
      setText('chDlgErr', err.message);
    }
  });
}

// ---------- Pull Back to Main & Tidy Channels ----------
let mergeBackSourceName = '';

function openMergeBackDialog(sourceName) {
  const ch = state.channels.find((c) => c.name === sourceName);
  if (!ch || isDefaultGeneral(ch)) return;
  mergeBackSourceName = ch.name;
  const srcLabel = channelLabel(ch);
  const defGen = defaultChannelForWorkspace();
  const preferredTarget = ch.parent_channel && state.channels.some((c) => c.name === ch.parent_channel && !c.archived)
    ? ch.parent_channel
    : defGen;
  setText('mergeDlgTitle', `Pull back #${srcLabel}`);
  setText('mergeDlgDesc', `Posts a summary of #${srcLabel} (${plural(Number(ch.message_count || 0), 'message')}) in the room you choose.`);
  populateParentChannelSelect($('mergeTargetSelect'), { excludeName: ch.name, selectedValue: preferredTarget });
  $('mergeSummaryInput').value = '';
  $('mergeArchiveCheck').checked = true;
  setText('mergeDlgErr', '');
  $('mergeBackDialog').showModal();
  $('mergeSummaryInput').focus();
}

function bindMergeBackDialog() {
  bindDialog('mergeBackDialog', 'closeMergeBackBtn', 'cancelMergeBackBtn');
  on('mergeBackForm', 'submit', async (e) => {
    e.preventDefault();
    if (!mergeBackSourceName) return;
    const btn = $('confirmMergeBackBtn');
    setText('mergeDlgErr', '');
    await withBtnBusy(btn, 'Pulling back…', async () => {
      try {
        const targetChannel = $('mergeTargetSelect').value || defaultChannelForWorkspace();
        const archive = Boolean($('mergeArchiveCheck').checked);
        const res = await postJson(`/api/channels/${encodeURIComponent(mergeBackSourceName)}/merge-back`, {
          target_channel: targetChannel,
          summary: $('mergeSummaryInput').value.trim(),
          archive,
        });
        $('mergeBackDialog').close();
        if (Array.isArray(res.channels)) state.channels = res.channels;
        else await refreshChannels();
        renderChannels();
        const dest = res.target || targetChannel;
        const seq = res.message?.seq;
        if (seq) await jumpToMessageInChannel(seq, dest);
        else selectChannel(dest);
        showToast(`Pulled #${channelLabel(mergeBackSourceName)} back into #${channelLabel(dest)}`, 'success');
      } catch (err) {
        setText('mergeDlgErr', err.message || 'Could not pull the room back');
      }
    });
  });
}

function renderTidyModalContent() {
  patchHtml('tidyChannelsBody', renderTidyChannelsBody(state.channels, state.workspaceId || 'default'));
  setText('tidyDlgErr', '');
}

function openTidyChannelsDialog() {
  renderTidyModalContent();
  $('tidyChannelsDialog').showModal();
}

function showTidyResult(res, count, message) {
  const skipped = res.skipped || [];
  if (skipped.length) {
    const first = skipped[0];
    const total = skipped.reduce((sum, item) => sum + (item.count || 1), 0);
    const detail = first.source ? `#${first.source} — ${first.reason}` : first.reason;
    setText('tidyDlgErr', `Skipped ${total}. ${detail}`);
  }
  if (count) showToast(message, skipped.length ? 'info' : 'success');
}

function bindTidyChannelsDialog() {
  bindDialog('tidyChannelsDialog', 'closeTidyChannelsBtn');
  delegate('tidyChannelsBody', {
    '[data-tidy-select]': (btn) => {
      const mode = btn.dataset.tidySelect;
      const checks = [...$('tidyChannelsBody').querySelectorAll('.tidy-ch-check')];
      for (const box of checks) {
        if (mode === 'all') box.checked = true;
        else if (mode === 'none') box.checked = false;
        else {
          const ch = state.channels.find((c) => c.name === box.value);
          box.checked = Boolean(ch && ch.kind !== 'temp' && Number(ch.message_count || 0) <= 20);
        }
      }
    },
    '#tidyArchiveEmptyBtn': async (btn) => {
      await withBtnBusy(btn, 'Archiving…', async () => {
        const res = await postJson('/api/channels/tidy', { workspace_id: state.workspaceId || 'default', archive_empty: true });
        if (Array.isArray(res.channels)) state.channels = res.channels;
        else await refreshChannels();
        renderChannels();
        renderTidyModalContent();
        const n = res.archived_empty?.length || 0;
        showToast(n ? `Archived ${plural(n, 'empty room')}` : 'No empty rooms to archive', 'success');
      });
    },
    '#tidyMoveTempBtn': async (btn) => {
      const selected = [...$('tidyChannelsBody').querySelectorAll('.tidy-ch-check:checked')].map((i) => i.value);
      if (!selected.length) return setText('tidyDlgErr', 'Choose at least one room first.');
      const targetParent = $('tidyTargetParent')?.value || defaultChannelForWorkspace();
      await withBtnBusy(btn, 'Moving…', async () => {
        const res = await postJson('/api/channels/tidy', {
          workspace_id: state.workspaceId || 'default',
          move_to_temp: selected,
          parent_channel: targetParent,
        });
        if (Array.isArray(res.channels)) state.channels = res.channels;
        else await refreshChannels();
        renderChannels();
        updateHeader();
        renderTidyModalContent();
        const n = res.moved_to_temp?.length || 0;
        showTidyResult(res, n, `Moved ${plural(n, 'room')} under #${channelLabel(targetParent)}`);
      });
    },
    '#tidyPullBackBtn': async (btn) => {
      const selected = [...$('tidyChannelsBody').querySelectorAll('.tidy-ch-check:checked')].map((i) => i.value);
      if (!selected.length) return setText('tidyDlgErr', 'Choose at least one room first.');
      const targetParent = $('tidyTargetParent')?.value || defaultChannelForWorkspace();
      await withBtnBusy(btn, 'Pulling back…', async () => {
        const res = await postJson('/api/channels/tidy', {
          workspace_id: state.workspaceId || 'default',
          merge_back_channels: selected,
          parent_channel: targetParent,
        });
        if (Array.isArray(res.channels)) state.channels = res.channels;
        else await refreshChannels();
        const current = res.merged_back?.find((item) => item.source === state.channel);
        if (current) state.channel = current.target;
        renderChannels();
        updateHeader();
        await loadMessages();
        renderTidyModalContent();
        const n = res.merged_back?.length || 0;
        showTidyResult(res, n, `Pulled ${plural(n, 'room')} back into #${channelLabel(targetParent)}`);
      });
    },
    '#tidyArchiveSelBtn': async (btn) => {
      const selected = [...$('tidyChannelsBody').querySelectorAll('.tidy-ch-check:checked')].map((i) => i.value);
      if (!selected.length) return setText('tidyDlgErr', 'Choose at least one room first.');
      const targetParent = $('tidyTargetParent')?.value || defaultChannelForWorkspace();
      await withBtnBusy(btn, 'Archiving…', async () => {
        const res = await postJson('/api/channels/tidy', {
          workspace_id: state.workspaceId || 'default',
          archive_channels: selected,
          parent_channel: targetParent,
        });
        if (Array.isArray(res.channels)) state.channels = res.channels;
        else await refreshChannels();
        renderChannels();
        updateHeader();
        renderTidyModalContent();
        const n = res.archived?.length || 0;
        showTidyResult(res, n, `Archived ${plural(n, 'room')}`);
      });
    },
  });
}

// ---------- Memory drawer and "Remember" ----------
let rememberSeq = null;
let memoryRoom = 'general';
let memoryListRequest = 0;

function setMemoryRoom(channel) {
  memoryRoom = channel;
  $('memScope').options[0].textContent = channel ? `Room #${channel}` : 'Room deleted';
  setText('memRoomFilterLabel', channel ? `#${channel}` : 'Deleted room');
}

async function openMemoryDialog(prefill = null, initialTab = 'notes') {
  const agents = [...new Set([...Object.keys(managedAgentStates()), ...state.agents.map((a) => a.id)])]
    .filter((id) => id && id !== 'system' && id !== state.publicConfig.defaultHuman).sort();
  patchHtml('memAgent', agents.map((id) => `<option value="${escHtml(id)}">@${escHtml(id)}</option>`).join(''));
  setMemoryRoom(prefill?.channel || (state.channel !== 'all' ? state.channel : 'general'));
  $('memFilters').querySelector(prefill ? '[value="room"]' : '[value="all"]').checked = true;
  $('memScope').value = 'room';
  setHidden('memAgent', true);
  setHidden('memProjectDir', true);
  $('memProjectDir').value = state.publicConfig.rootDir || '';
  $('memShowArchived').checked = false;
  $('memContent').value = prefill?.content || '';
  rememberSeq = prefill?.seq || null;
  setText('memErr', '');
  $('memSearch').value = '';
  state.memoryTab = initialTab || 'notes';
  syncMemoryDrawerTabs();
  if (!$('memoryDialog').open) $('memoryDialog').showModal();
  if (state.memoryTab === 'notes') { $('memContent').focus(); await loadMemoryList(); }
  else await loadMemoryProfiles();
}

function syncMemoryDrawerTabs() {
  const tab = state.memoryTab || 'notes';
  $('memoryDrawerTabs')?.querySelectorAll('[data-mem-tab]').forEach((btn) => {
    const active = btn.dataset.memTab === tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
    if (btn.dataset.memTab === 'workspace') btn.textContent = state.uiMode === 'simple' ? 'Project Memory' : 'Project Memory (MEMORY.md)';
  });
  setHidden('memoryNotesPane', tab !== 'notes');
  setHidden('memoryProfilePane', tab === 'notes');
  if (tab !== 'notes') renderMemoryProfilePane();
}

/** What is typed but not saved, per profile. Closing the dialog drops it. */
const memoryDrafts = new Map();
const memoryDraftKey = (scope) => `${scope === 'workspace' ? state.workspaceId || 'default' : ''} ${scope}`;
const readMemoryForm = (form) => ({
  content: form.querySelector('textarea[name="content"]')?.value || '',
  syncDisk: form.querySelector('input[name="syncDisk"]')?.checked !== false,
});

function renderMemoryProfilePane() {
  const pane = $('memoryProfilePane');
  if (!pane) return;
  const scope = state.memoryTab === 'workspace' ? 'workspace' : state.memoryTab === 'soul' ? 'soul' : 'user';
  const prof = { content: '', updatedAt: '', diskPath: '', ...state.memoryProfiles?.[scope], ...memoryDrafts.get(memoryDraftKey(scope)) };
  const opts = {
    content: prof.content || '', updatedAt: prof.updatedAt || '', diskPath: prof.diskPath || '',
    syncDisk: prof.syncDisk !== false, saving: Boolean(state.memoryProfileSaving),
  };
  pane.innerHTML = scope === 'soul'
    ? renderSoulProfileEditor({ ...opts, maxChars: prof.maxChars || SOUL_PROFILE_LIMIT })
    : renderMemoryProfileEditor({ ...opts, scope, uiMode: state.uiMode });
}

async function loadMemoryProfiles() {
  try {
    const res = await api(`/api/memory/profiles?workspace=${wsEnc()}`);
    const profiles = res?.profiles || res || {};
    const norm = (p, extra = {}) => ({
      content: typeof p === 'string' ? p : String(p?.content || ''),
      updatedAt: p?.updated_at || p?.updatedAt || '',
      diskPath: p?.disk_path || p?.diskPath || '',
      ...extra,
    });
    const s = profiles.soul || res?.soul || {};
    state.memoryProfiles = {
      user: norm(profiles.user || res?.user),
      workspace: norm(profiles.workspace || profiles.memory || res?.workspace || res?.memory),
      soul: norm(s, { maxChars: Number(s.maxChars || s.max_chars || SOUL_PROFILE_LIMIT) || SOUL_PROFILE_LIMIT }),
    };
  } catch { /* keep cached profiles */ }
  const pane = $('memoryProfilePane');
  const active = document.activeElement;
  if (state.memoryTab !== 'notes' && !(pane?.contains(active) && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT'))) {
    renderMemoryProfilePane();
  }
}

async function loadMemoryList() {
  const request = ++memoryListRequest;
  try {
    const q = $('memSearch').value.trim();
    const scope = $('memFilters').querySelector('input[name="memFilter"]:checked').value;
    const qs = new URLSearchParams();
    if (q) qs.set('query', q);
    if (scope !== 'all') qs.set('scope', scope);
    // A teammate gets the shared notes and those of the one room they ask for. For the owner a room narrows the list.
    const room = memoryRoom && isTeammateSession() ? { channel: memoryRoom } : {};
    if (room.channel || (scope === 'room' && memoryRoom)) qs.set('channel', memoryRoom);
    if ($('memShowArchived')?.checked) qs.set('include_archived', 'true');
    const found = scope === 'room' && !memoryRoom ? [] : (await api(`/api/memory?${qs}`)).memory;
    const memory = found.filter((n) => scope === 'all' || n.scope === scope); // the server ignores the scope for a teammate
    const nothingSaved = !memory.length && !q && !(await api(`/api/memory?${new URLSearchParams({ include_archived: 'true', ...room })}`)).memory.length;
    if (request !== memoryListRequest) return;
    setHidden('memFilters', nothingSaved);
    setHidden('memSearch', nothingSaved);
    const groups = new Map();
    for (const n of memory) {
      const key = n.scope === 'room' ? `Room #${n.channel}`
        : n.scope === 'project' ? `Project ${n.project_dir || '(folder)'}`
          : n.scope === 'shared' ? 'Shared with all agents' : `Only @${n.agent_id}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(n);
    }
    $('memoryList').innerHTML = memory.length
      ? [...groups.entries()].map(([title, notes]) => `<section class="memory-group"><h3>${escHtml(title)}</h3><ul>${notes.map((n) => `<li class="memory-note${n.archived ? ' is-archived' : ''}">
          <span class="memory-text">${n.supersedes_id ? `<span class="tag-pill">supersedes #${Number(n.supersedes_id)}</span> ` : ''}${n.archived ? '<span class="tag-pill">archived</span> ' : ''}${escHtml(n.content)}</span>
          <span class="mono-meta">#${Number(n.id)} · ${escHtml(formatRelativeTime(n.created_at))}${n.last_used_at && n.last_used_at !== n.created_at ? ` · used ${escHtml(formatRelativeTime(n.last_used_at))}` : ''}${n.source ? ` · ${escHtml(memoryAuthor(n.source))}` : ''}</span>
          <button type="button" class="btn-secondary btn-xs" data-owner-only="1" data-archive-note="${n.id}" data-archived="${n.archived ? '1' : '0'}">${n.archived ? 'Restore' : 'Archive'}</button>
          <button type="button" class="ghost-icon-btn" data-owner-only="1" data-del-note="${n.id}" aria-label="Delete note">${iconSvg('trash')}</button></li>`).join('')}</ul></section>`).join('')
      : `<p class="mono-meta">${q ? 'No matching notes.' : nothingSaved ? 'No notes yet.' : 'No notes for this selection.'}</p>`;
  } catch (err) {
    if (request === memoryListRequest) $('memoryList').innerHTML = `<p class="form-error">${escHtml(err.message)}</p>`;
  }
}

function bindMemoryDialog() {
  delegate('memoryDrawerTabs', 'click', [['[data-mem-tab]', (btn) => {
    state.memoryTab = btn.dataset.memTab;
    syncMemoryDrawerTabs();
    if (state.memoryTab === 'notes') loadMemoryList(); else loadMemoryProfiles();
  }]]);
  on('memoryProfilePane', 'input', (e) => {
    const typedIn = e.target.closest('[data-memory-profile-form]');
    if (typedIn) memoryDrafts.set(memoryDraftKey(typedIn.dataset.memoryProfileForm), readMemoryForm(typedIn));
    const ta = e.target.closest('textarea[name="content"]');
    if (!ta) return;
    const form = ta.closest('[data-memory-profile-form]');
    const scope = form?.dataset.memoryProfileForm || 'user';
    const limit = scope === 'soul'
      ? Number(form?.dataset.profileLimit || state.memoryProfiles?.soul?.maxChars || SOUL_PROFILE_LIMIT) || SOUL_PROFILE_LIMIT
      : scope === 'user' ? USER_PROFILE_LIMIT : WORKSPACE_MEMORY_LIMIT;
    const len = ta.value.length;
    const pct = Math.min(100, Math.round((len / limit) * 100));
    const countEl = form?.querySelector('[data-profile-count]');
    if (countEl) {
      countEl.textContent = scope === 'soul' ? formatSoulCharBudget(len, limit) : `${len} / ${limit} chars`;
      countEl.classList.toggle('is-exceeded', len > limit);
      countEl.classList.toggle('is-warn', len <= limit && pct >= 85);
    }
    const meter = form?.querySelector('[data-profile-meter]');
    if (meter) {
      meter.value = pct;
      meter.classList.toggle('is-exceeded', len > limit);
      meter.classList.toggle('is-warn', len <= limit && pct >= 85);
    }
  });
  on('memoryProfilePane', 'submit', async (e) => {
    const form = e.target.closest('[data-memory-profile-form]');
    if (!form) return;
    e.preventDefault();
    const scope = form.dataset.memoryProfileForm || 'user';
    const { content, syncDisk } = readMemoryForm(form);
    const draftKey = memoryDraftKey(scope);
    memoryDrafts.set(draftKey, { content, syncDisk });
    state.memoryProfileSaving = true;
    renderMemoryProfilePane();
    try {
      const ws = state.workspaceId || 'default';
      const res = await putJson('/api/memory/profiles', { scope, workspace_id: ws, workspace: ws, content, syncDisk });
      const updated = res?.profile || res?.[scope] || res || {};
      state.memoryProfiles[scope] = {
        ...(state.memoryProfiles[scope] || {}),
        content, syncDisk,
        updatedAt: updated.updated_at || new Date().toISOString(),
        diskPath: updated.disk_path || state.memoryProfiles[scope]?.diskPath || '',
        ...(scope === 'soul' ? { maxChars: Number(updated.maxChars || updated.max_chars || state.memoryProfiles.soul?.maxChars || SOUL_PROFILE_LIMIT) || SOUL_PROFILE_LIMIT } : {}),
      };
      if (memoryDrafts.get(draftKey)?.content === content) memoryDrafts.delete(draftKey);
      showToast(scope === 'soul' ? 'Saved Room Persona (SOUL.md)' : scope === 'user' ? 'Saved About Me (USER.md)' : 'Saved Project Memory (MEMORY.md)', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      state.memoryProfileSaving = false;
      renderMemoryProfilePane();
    }
  });
  on('memFilters', 'change', loadMemoryList);
  onClick('memoryBtn', () => openMemoryDialog());
  onClick('closeMemoryBtn', () => $('memoryDialog').close());
  on('memScope', 'change', () => {
    setHidden('memAgent', $('memScope').value !== 'private');
    setHidden('memProjectDir', $('memScope').value !== 'project');
  });
  let searchTimer = null;
  on('memSearch', 'input', () => {
    ++memoryListRequest;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadMemoryList, 200);
  });
  on('memoryDialog', 'close', () => { memoryDrafts.clear(); if (state.view === 'findings') loadLedgerMemory(); });
  delegate('memoryList', 'click', [
    ['[data-archive-note]', (arch) => withToast(async () => {
      await postJson(`/api/memory/${arch.dataset.archiveNote}/archive`, { archived: arch.dataset.archived !== '1' });
      loadMemoryList();
    })],
    ['[data-del-note]', (del) => armDestructiveButton(del) && withToast(async () => {
      await delJson(`/api/memory/${del.dataset.delNote}`);
      loadMemoryList();
    })],
  ]);
  on('memoryForm', 'submit', async (e) => {
    e.preventDefault();
    const scope = $('memScope').value;
    if (scope === 'room' && !memoryRoom) return setText('memErr', 'This room was deleted. Choose another audience or open Memory in a different room.');
    try {
      await postJson('/api/memory', {
        content: $('memContent').value, scope,
        channel: memoryRoom || undefined,
        agent: scope === 'private' ? $('memAgent').value : undefined,
        project_dir: scope === 'project' ? $('memProjectDir').value.trim() : undefined,
        from_seq: rememberSeq || undefined,
      });
      $('memContent').value = '';
      rememberSeq = null;
      showToast('Note saved', 'success');
      loadMemoryList();
    } catch (err) {
      setText('memErr', err.message);
    }
  });
}

function openNewChannelForm({ kind = 'main', parentChannel = '' } = {}) {
  const isTemp = kind === 'temp';
  setText('newChHeading', isTemp ? `New sub-thread in ${currentWorkspace().name}` : `New room in ${currentWorkspace().name}`);
  setHidden('newChannelForm', false);
  if ($('newChKind')) $('newChKind').value = isTemp ? 'temp' : 'main';
  setHidden('newChParent', !isTemp);
  const activeCh = state.channels.find((c) => c.name === state.channel && !c.archived && c.kind !== 'temp');
  populateParentChannelSelect($('newChParent'), {
    selectedValue: parentChannel || activeCh?.name || defaultChannelForWorkspace(),
  });
  const restricted = Object.values(managedAgentStates()).filter((a) => a.config.channels?.length);
  $('newChAgents').innerHTML = restricted.length
    ? `<span>Also listens here:</span>${restricted.map((a) => `<label><input type="checkbox" value="${escHtml(a.config.id)}" /> @${escHtml(a.config.id)}</label>`).join('')}`
    : '';
  $('newChName').focus();
}

function updateDocumentTitle() {
  const wsNames = new Set(workspaceChannels().map((c) => c.name));
  const unreadChannels = Object.entries(state.unreadByChannel || {}).reduce(
    (sum, [ch, n]) => (!wsNames.has(ch) || isChannelMuted(state.mutedChannels, ch, state.workspaceId) ? sum : sum + (Number(n) || 0)), 0);
  const hubBase = state.publicConfig.hubName || 'Agent Hub';
  const nextTitle = formatWindowTitle({
    hubName: state.workspaceId !== 'default' ? `${currentWorkspace().name} · ${hubBase}` : hubBase,
    approvals: state.needsYou?.counts?.blocked ?? runnerSnapshot().approvals.length,
    unread: unreadChannels + (state.unreadBelow || 0),
  });
  document.title = nextTitle;
  try { window.__TAURI__?.window?.getCurrentWindow?.()?.setTitle?.(nextTitle)?.catch?.(() => {}); } catch { /* browser */ }
}

function syncMarkAllReadBtn() {
  const wsNames = new Set(workspaceChannels().map((c) => c.name));
  const totalUnread = Object.entries(state.unreadByChannel).reduce((s, [ch, n]) => (wsNames.has(ch) ? s + (Number(n) || 0) : s), 0);
  setHidden('markAllReadBtn', totalUnread === 0);
}

function syncComposerRows(box = $('msgInput'), minRows = 2, maxRows = 8) {
  if (box) box.rows = computeTextareaRows(box.value, { minRows, maxRows });
}

function persistCurrentDraft(channel = composerChannel()) {
  if (!channel) return;
  const had = Boolean(getChannelDraft(state.drafts, channel, state.workspaceId));
  state.drafts = saveChannelDraft(window.localStorage, channel, $('msgInput').value, state.workspaceId, { blind: state.blindCompose });
  if (had !== Boolean(getChannelDraft(state.drafts, channel, state.workspaceId))) renderChannels();
}

function restoreChannelDraft(channel = composerChannel()) {
  const box = $('msgInput');
  if (!box) return;
  box.value = getChannelDraft(state.drafts, channel, state.workspaceId);
  state.blindCompose = isBlindDraft(state.drafts, channel, state.workspaceId);
  syncComposerRows(box, 2, 8);
  updateNotifyBar();
  renderKitchenBarUI();
}

function selectChannel(nextChannel, { resetPinned = true } = {}) {
  const prevChannel = composerChannel();
  if (prevChannel && prevChannel !== nextChannel) persistCurrentDraft(prevChannel);
  state.channel = nextChannel;
  state.blindCompose = false;
  if (prevChannel !== nextChannel) { $('rosterSearch').value = ''; state.diffTurnEnd = ''; }
  state.rosterAddSectionOpen = state.rosterOfflineSectionOpen = false;
  if (resetPinned) {
    state.pinnedOnly = false;
    $('pinnedToggleBtn').setAttribute('aria-pressed', 'false');
  }
  switchView('chat');
  populateAgentControls();
  renderKitchenInspectorUI();
  restoreChannelDraft(composerChannel());
  const messages = loadMessages();
  loadReachability().catch(() => {});
  loadChannelMembers().catch(() => {});
  loadGitStatus().catch(() => {});
  if (state.diffOpen || state.splitMode === 'diff') refreshDiffDrawer().catch(() => {});
  if (state.terminalOpen || state.splitMode === 'terminal') loadTerminalData().catch(() => {});
  return messages;
}

/** A teammate can lose a room while it is open. */
function leaveClosedRooms() {
  const closed = (name) => Boolean(name) && name !== 'all' && !state.channels.some((c) => c.name === name);
  if (closed(state.threadData?.root.channel)) closeThread();
  if (closed(state.splitChannel)) { state.splitChannel = ''; refreshSplitRoomSoon(); }
  if (!closed(state.channel)) return;
  showToast(`#${channelLabel(state.channel)} is no longer available`, 'info');
  const next = defaultChannelForWorkspace(), { view } = state;
  selectChannel(closed(next) ? 'all' : next).catch(() => {});
  if (view !== 'chat') switchView(view);
}

function markChannelRead(name) {
  delete state.unreadByChannel[name];
  if (state.latestSeq > 0) state.lastReadByChannel = saveLastRead(window.localStorage, name, state.latestSeq, state.workspaceId);
}

function markAllChannelsRead() {
  for (const c of workspaceChannels()) markChannelRead(c.name);
  state.unreadBelow = 0;
  state.unreadDividerSeq = null;
  setHidden('jumpBottomBtn', true);
  renderChannels();
  if (state.view === 'chat') renderMessages({ stickToBottom: false });
  updateDocumentTitle();
  showToast('All rooms marked read', 'info', 1800);
}

function resetFeedFilters() {
  Object.assign(state, { kindFilter: 'all', pinnedOnly: false, mentionsOnly: false, search: '' });
  $('searchBox').value = '';
  setHidden('clearSearchBtn', true);
  $('pinnedToggleBtn').setAttribute('aria-pressed', 'false');
  updateChatFilters();
  loadMessages();
}

const confirmTimers = new WeakMap();
function disarmConfirmBtn(btn) {
  clearTimeout(confirmTimers.get(btn));
  confirmTimers.delete(btn);
  btn.dataset.confirmArmed = '';
  btn.classList.remove('is-armed');
  btn.style.minWidth = '';
  if (btn.dataset.confirmOrigHtml !== undefined) {
    btn.innerHTML = btn.dataset.confirmOrigHtml;
    delete btn.dataset.confirmOrigHtml;
  }
  const label = btn.getAttribute('aria-label');
  if (label) btn.setAttribute('aria-label', label.replace(/ Sure\?$/, ''));
}
function armDestructiveButton(btn) {
  if (!btn) return false;
  if (btn.dataset.confirmArmed === '1') { disarmConfirmBtn(btn); return true; }
  btn.dataset.confirmArmed = '1';
  btn.dataset.confirmOrigHtml = btn.innerHTML;
  // The second click must hit the same button.
  btn.style.minWidth = `${btn.offsetWidth}px`;
  btn.textContent = 'Sure?';
  // An icon button is read out by its label, not by its text.
  const label = btn.getAttribute('aria-label');
  if (label) btn.setAttribute('aria-label', `${label} Sure?`);
  btn.classList.add('is-armed');
  confirmTimers.set(btn, setTimeout(() => { if (btn.isConnected) disarmConfirmBtn(btn); }, 3500));
  return false;
}

function findLoadedMessageBySeq(seq) {
  const num = Number(seq);
  const bySeq = (list) => list?.find((m) => Number(m.seq) === num);
  return bySeq(state.messages) || (Number(state.threadData?.root?.seq) === num ? state.threadData.root : bySeq(state.threadData?.replies)) || bySeq(state.boardMessages) || bySeq(state.splitMessages) || null;
}

function resolveUnsealedMessage(seq) {
  const num = Number(seq);
  const msg = findLoadedMessageBySeq(num);
  if (!msg) { showToast(`Message #${num} not loaded`, 'error'); return null; }
  if (msg.meta?.blind_sealed === true) { showToast('This answer is sealed. Reveal the blind round first.', 'info', 2600); return null; }
  return msg;
}

function copyMessageBySeq(seq) {
  const msg = resolveUnsealedMessage(seq);
  return msg ? copyToClipboard(msg.body || '', `Copied #${Number(seq)}`) : undefined;
}

function copyPromptLinkBySeq(seq) {
  const msg = resolveUnsealedMessage(seq);
  if (!msg) return;
  const url = buildPromptLinkUrl(window.location.origin, {
    prompt: msg.body || '',
    channel: msg.channel || composerChannel(),
    blind: Boolean(msg.meta?.blind_compare || msg.meta?.blind_round),
  });
  return url ? copyToClipboard(url, 'Copied shareable prompt link') : showToast('Message has no prompt text to share', 'info', 2400);
}

function copyPromptLinkFromDraft() {
  const draft = $('msgInput')?.value || '';
  if (!draft.trim()) { showToast('Type a message first.', 'info', 2600); return false; }
  const url = buildPromptLinkUrl(window.location.origin, { prompt: draft, channel: composerChannel(), blind: Boolean(state.blindCompose) });
  return url ? copyToClipboard(url, 'Copied shareable prompt link from draft') : false;
}

function hydratePromptLinkFromUrl() {
  const parsed = parsePromptLinkQuery(window.location.search);
  if (!parsed?.prompt) return false;
  if (parsed.channel) {
    const wsChs = activeChannels();
    const matched = wsChs.find((c) => String(c.name || '').toLowerCase() === parsed.channel) ||
      wsChs.find((c) => String(c.display_name || '').toLowerCase() === parsed.channel) ||
      (state.channels || []).find((c) => !c.archived && String(c.name || '').toLowerCase() === parsed.channel);
    if (matched?.name && matched.name !== state.channel) selectChannel(matched.name);
  }
  state.blindCompose = Boolean(parsed.blind);
  const box = $('msgInput');
  if (box && !box.disabled) {
    box.value = parsed.prompt;
    syncComposerRows(box, 2, 8);
    persistCurrentDraft(composerChannel());
    updateNotifyBar();
    renderKitchenBarUI();
    box.focus();
  }
  try {
    const url = new URL(window.location.href);
    for (const k of ['prompt', 'channel', 'blind']) url.searchParams.delete(k);
    const qs = url.searchParams.toString();
    window.history.replaceState(null, '', `${url.pathname}${qs ? `?${qs}` : ''}${url.hash || ''}`);
  } catch { /* ignore */ }
  showToast('The shared prompt is in the message box. Read it before you send it.', 'info', 4200);
  return true;
}

function openVisualReplyModal(seq, fallbackTitle = '', fallbackKind = '') {
  const num = Number(seq);
  const dlg = $('visualDialog');
  const body = $('visualDialogBody');
  if (!Number.isFinite(num) || num <= 0 || !dlg || !body) return;
  const msg = findLoadedMessageBySeq(num);
  const title = String(msg?.meta?.visual_title || fallbackTitle || msg?.subject || `Visual reply #${num}`).trim();
  setText('visualDialogTitle', title);
  setText('visualDialogKind', String(fallbackKind || msg?.meta?.visual_kind || 'Visual').trim());
  const iframe = Object.assign(document.createElement('iframe'), { className: 'visual-modal-frame', src: `/api/messages/${num}/visual`, title });
  iframe.setAttribute('sandbox', '');
  body.replaceChildren(iframe);
  if (!dlg.open) dlg.showModal();
}

async function jumpToMessageInChannel(seq, channel = null) {
  if (channel && state.channel !== 'all' && state.channel !== channel) {
    await selectChannel(channel);
  } else {
    switchView('chat');
  }
  jumpToMessage(Number(seq));
}

const openShortcutsDialog = () => { if ($('shortcutsDialog') && !$('shortcutsDialog').open) $('shortcutsDialog').showModal(); };

function applyVersionBadge(version) {
  const clean = String(version || '').replace(/^v/i, '').trim();
  if (!clean) return;
  state.serverVersion = clean;
  const label = `v${clean}`;
  setText('versionBadge', label);
  $('versionBadge')?.setAttribute('title', `About Agent Hub ${label}`);
  setText('settingsAboutVersion', label);
}

function renderAboutDialog(info) {
  if (!info || typeof info !== 'object') return;
  const ver = info.version ? `v${String(info.version).replace(/^v/i, '')}` : 'v…';
  const proto = info.protocols || {};
  const counts = info.counts || {};
  const links = info.links || {};
  const plat = info.platform && info.arch ? `${info.platform}/${info.arch}` : info.platform || '';
  const secretsPart = counts.secrets != null ? ` · ${Number(counts.secrets)} secrets` : '';
  for (const [id, val] of [
    ['aboutVersionPill', ver],
    ['aboutLicenseBadge', info.license || 'MIT'],
    ['aboutValVersion', ver],
    ['aboutValProtocols', `MCP ${proto.mcp || '2026-07-28'} · ${proto.mcp_apps || 'SEP-1865'} · A2A v${proto.a2a || '1.0'}`],
    ['aboutValRuntime', [info.node ? `Node ${info.node}` : '', plat].filter(Boolean).join(' · ') || '—'],
    ['aboutValUptime', formatUptime(info.uptime_sec)],
    ['aboutValUrl', info.bind && info.port ? `http://${info.bind}:${info.port}` : state.publicConfig.baseUrl || window.location.origin],
    ['aboutValDataDir', info.data_dir || '—'],
    ['aboutValEcosystem', `${Number(counts.setup_clients || 0)} apps · ${Number(counts.model_presets || 0)} model presets · ${Number(counts.mcp_tools || 0)} MCP tools`],
    ['aboutValTotals', `${Number(counts.channels || 0)} rooms · ${Number(counts.messages || 0)} messages · ${Number(counts.agents || 0)} agents · ${Number(counts.claims || 0)} scopes · ${Number(counts.findings || 0)} ledger items${secretsPart} · Latest seq #${Number(counts.latest_seq ?? state.latestSeq ?? 0)}`],
    ['aboutValSpend', formatCompactSpend(state.usageData)],
  ]) setText(id, val);
  setHidden('aboutZeroDepsBadge', info.zero_dependencies === false);
  setHidden('aboutZeroTelemetryBadge', info.zero_telemetry === false);
  $('aboutValEcosystem')?.setAttribute('title', `${Number(counts.setup_clients || 0)} setup apps, ${Number(counts.model_presets || 0)} model presets, ${Number(counts.acp_presets || 0)} ACP presets, ${Number(counts.cli_presets || 0)} CLI presets, ${Number(counts.mcp_tools || 0)} MCP tools`);
  const safeHref = (u, fb) => (typeof u === 'string' && /^https:\/\//i.test(u) ? u : fb);
  for (const [id, u, fb] of [
    ['aboutLinkRepo', links.repo, 'https://github.com/ichikuruma22-star/agent-hub'],
    ['aboutLinkReleases', links.releases, 'https://github.com/ichikuruma22-star/agent-hub/releases'],
    ['aboutLinkDocs', links.docs, 'https://ichikuruma22-star.github.io/agent-hub/'],
  ]) if ($(id)) $(id).href = safeHref(u, fb);
  setHidden('applyUpdateBtn', isTeammateSession() || info.can_self_update === false);
}

async function loadAboutInfo({ allowHealthFallback = true } = {}) {
  try {
    const info = await api('/api/about');
    if (info && typeof info === 'object') {
      state.aboutInfo = info;
      applyVersionBadge(info.version);
      if ($('aboutDialog')?.open) renderAboutDialog(info);
      return info;
    }
  } catch {
    if (allowHealthFallback) {
      try {
        const res = await fetch('/health', { credentials: 'same-origin' });
        const health = res.ok ? await res.json().catch(() => null) : null;
        if (health?.version) applyVersionBadge(health.version);
      } catch { /* ignore */ }
    }
  }
  return null;
}

function openFeedbackDialog() {
  closeMobileOverflowMenu();
  closeMobileDrawers();
  openFeedback(state.aboutInfo || { version: state.serverVersion });
}

function openAboutDialog() {
  const dlg = $('aboutDialog');
  if (!dlg) return;
  closeMobileDrawers();
  $('settingsDialog')?.close();
  if (!state.checkingUpdates) {
    const statusEl = $('aboutUpdateStatus');
    if (statusEl) { statusEl.className = 'about-update-status'; statusEl.textContent = 'Agent Hub looks for updates only when you ask.'; }
    setHidden('aboutUpdateLink', true);
  }
  if (state.aboutInfo) renderAboutDialog(state.aboutInfo);
  if (!dlg.open) dlg.showModal();
  loadUsageData().catch(() => {});
  loadAboutInfo({ allowHealthFallback: true }).then((fresh) => { if (fresh && dlg.open) renderAboutDialog(fresh); }).catch(() => {});
}

function renderUsageTelemetry() {
  const compact = formatCompactSpend(state.usageData);
  setText('agentsSpendText', compact);
  setText('aboutValSpend', compact);
  syncSpendPill();
  setHidden('agentsSpendBadge', compact === formatCompactSpend(null));
  if ($('usageDialog')?.open) patchHtml('usageDialogBody', renderSpendBreakdown(state.usageData, state.usageWindows));
  resetHtmlCache('kitchenBar');
  renderKitchenBarUI();
}

function syncSpendPill() {
  const btn = $('spendPillBtn');
  if (!btn) return;
  const u = state.usageData;
  const rows = Array.isArray(u?.by_agent) ? u.by_agent : [];
  const todayUsd = rows.reduce((sum, r) => sum + Math.max(0, Number(r?.today_cost_usd ?? r?.today_usd ?? 0)), 0);
  const caps = rows.map((r) => Number(r?.daily_budget_usd)).filter((n) => Number.isFinite(n) && n > 0);
  const totalCap = caps.length ? caps.reduce((a, b) => a + b, 0) : 0;
  const anyPaused = rows.some((r) => Boolean(r?.budget_paused || r?.daily_budget_reached || r?.total_budget_reached));
  const show = todayUsd >= 0.005 || totalCap > 0 || anyPaused;
  btn.classList.toggle('hidden', !show);
  if (!show) return;
  const fmt = (n) => (n >= 100 ? `$${Math.round(n)}` : n >= 10 ? `$${n.toFixed(1)}` : `$${n.toFixed(2)}`);
  const pct = totalCap > 0 ? (todayUsd / totalCap) * 100 : 0;
  setText('spendPillText', totalCap > 0 ? `${fmt(todayUsd)} / ${fmt(totalCap)}` : fmt(todayUsd));
  btn.classList.toggle('is-warn', !anyPaused && pct >= 80 && pct < 100);
  btn.classList.toggle('is-crit', anyPaused || pct >= 100);
  btn.title = totalCap > 0
    ? `Spent today: ${fmt(todayUsd)} of the ${fmt(totalCap)} daily cap (${Math.round(pct)}%)`
    : `Spent today: ${fmt(todayUsd)}`;
}

function syncStopAllPill() {
  const btn = $('stopAllBtn');
  if (!btn) return;
  const snap = runnerSnapshot();
  const agents = Array.isArray(snap?.agents) ? snap.agents : [];
  const runningCount = agents.filter((a) => ['running', 'awaiting_approval'].includes(a?.state?.status)).length;
  const queuedCount = agents.reduce((sum, a) => sum + Number(a?.state?.queue_length || a?.queue?.length || 0), 0);
  const total = runningCount + queuedCount;
  const show = !isTeammateSession() && total > 0;
  btn.classList.toggle('hidden', !show);
  if (!show) return;
  setText('stopAllText', total > 1 ? `Stop all · ${total}` : 'Stop all');
}

async function stopAllRunningAgents() {
  if (isTeammateSession()) return showToast('Only the owner can stop running agents.', 'error');
  await withToast(async () => {
    const res = await postJson('/api/runner/stop-all', { pause: false });
    const parts = [];
    if (res?.interrupted) parts.push(`stopped ${res.interrupted} running`);
    if (res?.dropped) parts.push(`cleared ${res.dropped} queued`);
    showToast(parts.length ? `${parts.join(', ').replace(/^./, (c) => c.toUpperCase())}` : 'No agents were running or queued', parts.length ? 'success' : 'info', 3400);
    syncStopAllPill();
  }, { errPrefix: 'Stop all failed' });
}

function syncRamPill() {
  const btn = $('ramPillBtn');
  if (!btn) return;
  const d = state.ram.data;
  const lvl = String(d?.level || 'healthy');
  const paused = Boolean(d?.policy?.memory_paused);
  // Memory only needs a place in the top bar once it is running out; /ram and the command palette open it any time.
  if (isTeammateSession() || !(paused || lvl === 'high' || lvl === 'critical')) {
    btn.classList.add('hidden');
    return;
  }
  const pct = Math.round(Number(d.effective_pct || 0));
  btn.classList.remove('hidden', 'is-high', 'is-critical');
  if (lvl === 'high') btn.classList.add('is-high');
  else if (lvl === 'critical') btn.classList.add('is-critical');
  setText('ramPillText', paused ? `RAM ${pct}% · Paused` : `RAM ${pct}%`);
  const sessions = Number(d.totals?.managed_sessions || 0);
  const kaNote = d.keep_awake?.holding ? ' · Keep-Awake active' : d.keep_awake?.enabled ? ' · Keep-Awake armed' : '';
  btn.title = `RAM Guard (${d.mode || 'balanced'}): ${pct}% used (${lvl}) · ${plural(sessions, 'agent session')} open${kaNote}`;
}

function renderRamDialog() {
  const d = state.ram.data;
  const mode = String(d?.mode || 'balanced');
  document.querySelectorAll('.ram-mode-btn').forEach((b) => {
    const active = b.dataset.ramMode === mode;
    b.setAttribute('aria-pressed', String(active));
    b.classList.toggle('is-active', active);
  });
  if ($('ramFreeNowBtn')) $('ramFreeNowBtn').disabled = Boolean(state.ram.freeing);
  if ($('ramRefreshBtn')) $('ramRefreshBtn').disabled = Boolean(state.ram.loading);
  patchHtml('ramDialogBody', renderRamGuardBody(d, state.ram.lastFree));
}

async function loadRamSnapshot({ refresh = false } = {}) {
  if (isTeammateSession() || state.ram.loading) return state.ram.data;
  state.ram.loading = true;
  if ($('ramDialog')?.open) renderRamDialog();
  try {
    const d = await api(`/api/system/ram${refresh ? '?refresh=1' : ''}`);
    if (d && typeof d === 'object') {
      state.ram.data = d;
      syncRamPill();
      if ($('ramDialog')?.open) renderRamDialog();
      return d;
    }
  } catch { /* optional */ } finally {
    state.ram.loading = false;
    if ($('ramDialog')?.open) renderRamDialog();
  }
  return state.ram.data;
}

function openRamDialog() {
  if (isTeammateSession()) return showToast('Only the owner can open RAM Guard.', 'info');
  const dlg = $('ramDialog');
  if (!dlg) return;
  closeMobileDrawers();
  renderRamDialog();
  if (!dlg.open) dlg.showModal();
  loadRamSnapshot({ refresh: true }).catch(() => {});
}

async function runFreeRamNow() {
  if (isTeammateSession() || state.ram.freeing) return;
  state.ram.freeing = true;
  renderRamDialog();
  try {
    const res = await postJson('/api/system/ram/free', {});
    state.ram.lastFree = res;
    if (res?.after) state.ram.data = res.after;
    syncRamPill();
    renderRamDialog();
    showToast(
      res?.actions?.length ? `RAM Guard: ${res.actions.join(' · ')}` : 'RAM Guard: already slim (active runs protected)',
      'success',
      3800,
    );
  } catch (err) {
    showToast(err?.message || 'Could not run RAM cleanup', 'error');
  } finally {
    state.ram.freeing = false;
    renderRamDialog();
  }
}

async function setRamGuardMode(mode) {
  if (isTeammateSession()) return;
  await withToast(async () => {
    const res = await patchJson('/api/system/ram/config', { mode });
    if (res?.snapshot) state.ram.data = res.snapshot;
    syncRamPill();
    renderRamDialog();
    showToast(`RAM Guard mode: ${mode}`, 'success', 2200);
  });
}

async function setKeepAwakeEnabled(enabled) {
  if (isTeammateSession()) return;
  await withToast(async () => {
    const res = await patchJson('/api/system/ram/config', { keep_awake: Boolean(enabled) });
    if (res?.snapshot) state.ram.data = res.snapshot;
    syncRamPill();
    renderRamDialog();
    showToast(enabled ? 'Keep-Awake enabled while agents are running' : 'Keep-Awake disabled', 'success', 2400);
  });
}

async function loadUsageData() {
  try {
    const wsId = state.workspaceId || 'default';
    const [data, periods] = await Promise.all([
      api(`/api/usage?workspace_id=${encodeURIComponent(wsId)}`),
      $('usageDialog')?.open && !isTeammateSession() ? getUsageWindows({ workspace_id: wsId }).catch(() => null) : null,
    ]);
    if (wsId !== (state.workspaceId || 'default')) return null;
    if (periods) state.usageWindows = periods;
    if (data && typeof data === 'object') { state.usageData = data; renderUsageTelemetry(); return data; }
  } catch { /* optional */ }
  return null;
}

function openUsageDialog() {
  const dlg = $('usageDialog');
  if (!dlg) return;
  closeMobileDrawers();
  $('aboutDialog')?.close();
  $('needsYouDrawer')?.close();
  patchHtml('usageDialogBody', renderSpendBreakdown(state.usageData, state.usageWindows));
  if (!dlg.open) dlg.showModal();
  loadUsageData().catch(() => {});
}

function setHubUpdateUi(cls, text, patch = {}) {
  state.hubUpdateState = { ...(state.hubUpdateState || {}), ...patch, cls, text };
  const statusEl = $('aboutUpdateStatus');
  if (statusEl) {
    statusEl.className = `about-update-status${cls ? ` ${cls}` : ''}`;
    statusEl.textContent = text;
  }
  const busy = Boolean(state.checkingUpdates || state.updatingHub);
  if ($('checkUpdatesBtn')) $('checkUpdatesBtn').disabled = busy;
  if ($('applyUpdateBtn')) $('applyUpdateBtn').disabled = busy;
  if ($('settingsDialog')?.open && state.settingsTab === 'tools') renderSettingsModal();
}

async function waitForHubRestartAndReload(expectedVersion) {
  const deadline = Date.now() + 25_000;
  await new Promise((r) => setTimeout(r, 1100));
  while (Date.now() < deadline) {
    try {
      const res = await fetch('/health', { credentials: 'same-origin', cache: 'no-store' });
      if (res.ok) {
        const h = await res.json().catch(() => null);
        if (h?.ok) {
          setHubUpdateUi('is-ok', `Agent Hub restarted (${h.version ? `v${h.version}` : expectedVersion || 'ready'}) — reloading…`, { updating: false });
          setTimeout(() => window.location.reload(), 300);
          return true;
        }
      }
    } catch {
      /* server still restarting */
    }
    await new Promise((r) => setTimeout(r, 600));
  }
  setHubUpdateUi('is-warn', 'Update pulled from GitHub. Reload the page once Agent Hub finishes restarting.', { updating: false });
  return false;
}

async function checkForAboutUpdates() {
  if (state.checkingUpdates || state.updatingHub) return;
  const linkEl = $('aboutUpdateLink');
  state.checkingUpdates = true;
  setHubUpdateUi('', 'Checking GitHub for updates…', { checking: true });
  setHidden(linkEl, true);
  try {
    const res = await api('/api/about/check-update');
    const metaPatch = {
      checking: false,
      install_mode: res?.install_mode || state.aboutInfo?.install_mode || '',
      git_branch: res?.git_branch || state.aboutInfo?.git_branch || '',
      git_head: res?.git_head || state.aboutInfo?.git_head || '',
    };
    if (res?.ok && res.update_available) {
      const msg = res.release_update_available && res.latest
        ? `Update available: v${res.latest}${res.git_update_available && res.git_remote_head ? ` (${res.git_branch || 'main'} @ ${res.git_remote_head})` : ''}`
        : `New commits available on ${res.git_branch || 'main'} (${res.git_head || ''} → ${res.git_remote_head || 'latest'})`;
      setHubUpdateUi('is-update', msg, metaPatch);
      if (linkEl && res.latest) {
        linkEl.href = typeof res.release_url === 'string' && /^https:\/\/github\.com\//i.test(res.release_url) ? res.release_url : 'https://github.com/ichikuruma22-star/agent-hub/releases';
        linkEl.textContent = `View v${res.latest} release`;
        linkEl.classList.remove('hidden');
      }
    } else if (res?.ok) {
      const cur = res.current || state.serverVersion || '';
      const sha = res.git_head ? ` @ ${res.git_head}` : '';
      setHubUpdateUi('is-ok', cur ? `You're up to date (v${cur}${sha})` : "You're up to date", metaPatch);
    } else if (res?.git_update_available) {
      setHubUpdateUi('is-update', `New commits on ${res.git_branch || 'main'} (${res.git_head || ''} → ${res.git_remote_head || 'latest'})`, metaPatch);
    } else {
      setHubUpdateUi('is-warn', res?.error || 'Could not reach GitHub Releases (offline).', metaPatch);
    }
  } catch (err) {
    setHubUpdateUi('is-warn', err?.message || 'Could not reach GitHub Releases (offline).', { checking: false });
  } finally {
    state.checkingUpdates = false;
    setHubUpdateUi(state.hubUpdateState?.cls || '', state.hubUpdateState?.text || '', { checking: false });
  }
}

async function applyHubSelfUpdate() {
  if (state.updatingHub || state.checkingUpdates || isTeammateSession()) return;
  state.updatingHub = true;
  setHubUpdateUi('', 'Backing up SQLite database and pulling update from GitHub…', { updating: true });
  try {
    const res = await postJson('/api/about/update', { restart: true });
    if (res?.already_up_to_date) {
      const ver = res.to_version || state.serverVersion || '';
      const sha = res.to_sha ? ` @ ${res.to_sha}` : '';
      const msg = `Already up to date${ver ? ` (v${ver}${sha})` : ''}`;
      setHubUpdateUi('is-ok', msg, { updating: false, git_head: res.to_sha || state.hubUpdateState?.git_head || '' });
      showToast(msg, 'success', 3500);
      return;
    }
    if (res?.mode === 'git' && res.updated) {
      const count = res.commits_pulled ? `${res.commits_pulled} commit${res.commits_pulled === 1 ? '' : 's'}` : 'latest';
      const verLabel = res.to_version ? `v${res.to_version}` : 'latest';
      if (res.restarting) {
        const msg = `Pulled ${count} (${verLabel} @ ${res.to_sha || ''}) with SQLite backup — restarting Agent Hub…`;
        setHubUpdateUi('is-ok', msg, { updating: true, git_head: res.to_sha || '' });
        showToast(msg, 'success', 5000);
        await waitForHubRestartAndReload(verLabel);
      } else {
        const msg = `Updated to ${verLabel} (${res.to_sha || ''}). Restart Agent Hub to load the new version.`;
        setHubUpdateUi('is-ok', msg, { updating: false, git_head: res.to_sha || '' });
        showToast(msg, 'success', 4500);
      }
      return;
    }
    if (res?.mode === 'installer' && res.ready_to_download && typeof res.download_url === 'string') {
      const safeDl = /^https:\/\/github\.com\/ichikuruma22-star\/agent-hub\/releases\/download\/v[0-9]+\.[0-9]+\.[0-9]+/i.test(res.download_url)
        ? res.download_url
        : 'https://github.com/ichikuruma22-star/agent-hub/releases/latest';
      const shaPreview = res.expected_sha256 ? ` (SHA-256 ${res.expected_sha256.slice(0, 12)}…)` : '';
      const msg = `SQLite backup saved. Downloading Agent Hub v${res.to_version} (${res.asset_name || 'installer'})${shaPreview}.`;
      setHubUpdateUi('is-ok', msg, { updating: false });
      const linkEl = $('aboutUpdateLink');
      if (linkEl) {
        linkEl.href = safeDl;
        linkEl.textContent = `Download ${res.asset_name || `v${res.to_version}`}`;
        linkEl.classList.remove('hidden');
      }
      window.open(safeDl, '_blank', 'noopener,noreferrer');
      showToast(msg, 'success', 5500);
      return;
    }
    setHubUpdateUi('is-warn', res?.error || 'Update did not complete.', { updating: false });
  } catch (err) {
    const msg = err?.message || 'Could not update Agent Hub from GitHub.';
    setHubUpdateUi('is-warn', msg, { updating: false });
    showToast(msg, 'error', 5000);
  } finally {
    state.updatingHub = false;
    setHubUpdateUi(state.hubUpdateState?.cls || '', state.hubUpdateState?.text || '', { updating: false });
  }
}

function resetFindingForm() {
  $('newFindingForm').reset();
  if ($('findingEditIdInput')) $('findingEditIdInput').value = '';
  $('findingProjectInput').value = 'general';
  setText('findingSubmitBtn', 'Save Entry');
}

function openEditFindingForm(findingId) {
  const f = state.findings.find((item) => Number(item.id) === Number(findingId));
  if (!f) return;
  const vals = [
    ['findingEditIdInput', String(f.id)], ['findingTitleInput', f.title || ''],
    ['findingProjectInput', f.project || f.contest || 'general'], ['findingExtIdInput', f.ext_id || ''],
    ['findingKindInput', f.kind || 'note'], ['findingSeverityInput', f.severity || 'info'],
    ['findingStatusInput', f.status || 'open'], ['findingSummaryInput', f.root_cause || ''],
    ['findingRefsInput', f.prior_art_checked || ''], ['findingTagsInput', Array.isArray(f.tags) ? f.tags.join(', ') : ''],
    ['findingNotesInput', f.notes || ''],
  ];
  for (const [id, v] of vals) if ($(id)) $(id).value = v;
  if (f.owner) $('findingOwnerSelect').value = f.owner;
  setText('findingSubmitBtn', 'Update Entry');
  setHidden('newFindingForm', false);
  $('newFindingForm').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  $('findingTitleInput').focus();
}

function renderChannels() {
  recomputeChannelAttention();
  patchHtml('channelList', renderChannelList(state));
  syncMarkAllReadBtn();
  updateDocumentTitle();
}

function messageRenderState() {
  const snap = runnerSnapshot();
  return {
    ...state,
    editingSeq: state.editingIn === 'messageList' ? state.editingSeq : null,
    managed: managedAgentStates(),
    liveRuns: Array.isArray(snap?.liveRuns) ? snap.liveRuns : Array.isArray(snap?.live) ? snap.live : [],
    runsUnknown: Boolean(state.publicConfig.runnersEnabled) && !snap.loaded,
  };
}

const TYPED_FIELDS = '[data-edit-textarea], [data-decide-note-seq], [data-kitchen-mem-form] input[name="note"], [data-queue-edit-form] input[name="text"]';
/** Redraws part of the page and keeps what somebody is doing there: text, selection, focus, open sections, scroll position and an unfinished line comment. */
function keepTyping(root, redraw) {
  const active = root.contains(document.activeElement) ? document.activeElement : null;
  const comment = root.querySelector('[data-diff-popover]');
  const range = active?.selectionStart != null ? [active.selectionStart, active.selectionEnd] : null;
  const activeKind = active ? `, ${active.tagName}${active.classList[0] ? `.${CSS.escape(active.classList[0])}` : ''}` : '';
  const parts = () => {
    const named = new Map(), seen = new Map();
    for (const el of root.querySelectorAll(`${TYPED_FIELDS}, details, pre, [data-shown], .turn-thinking-body${activeKind}`)) {
      const at = el.closest('[data-seq], [data-inspected-agent]')?.dataset;
      const name = JSON.stringify([el.tagName, el.classList[0], el.name, at?.seq, at?.inspectedAgent, el.dataset, el.form?.dataset]);
      const nth = seen.get(name) || 0;
      seen.set(name, nth + 1);
      named.set(`${name} ${nth}`, el);
    }
    return named;
  };
  const sameLines = () => [...root.querySelectorAll('.diff-line.is-commentable')].filter((l) => ['diffFile', 'diffLine', 'diffText'].every((k) => l.dataset[k] === comment.dataset[k]));
  const commentAt = comment ? sameLines().indexOf(comment.previousElementSibling) : -1;
  const was = [...parts()].map(([name, el]) => ({
    name, focused: el === active, open: el.open, top: el.scrollTop, left: el.scrollLeft,
    value: el.matches(TYPED_FIELDS) && el.value !== el.defaultValue ? el.value : null,
  }));
  redraw();
  if (comment && !comment.isConnected) {
    const lines = sameLines(), line = lines[commentAt] || lines[0];
    // The line can be gone, for example after its file was staged. What was typed then waits at the top.
    (line || (comment.elements.comment.value && root.querySelector('.diff-drawer-top')))?.after(comment);
  }
  if (!was.length && !active) return;
  const now = parts();
  let focus = active;
  for (const old of was) {
    const el = now.get(old.name);
    if (!el) continue;
    if (old.focused) focus = el;
    if (old.value != null) el.value = old.value;
    if (old.open) el.open = true;
    if (old.top || old.left) el.scrollTo({ top: old.top, left: old.left, behavior: 'instant' });
  }
  if (!focus?.isConnected || document.activeElement !== document.body) return;
  focus.focus({ preventScroll: true });
  if (range) focus.setSelectionRange(...range);
}

function activeChannelRoster(channel = composerChannel()) {
  const ch = String(channel || '').trim();
  if (state.channelRoster && (!ch || !state.channelRoster.channel || state.channelRoster.channel === ch)) return state.channelRoster;
  if (state.reachability?.channel_roster && (!ch || !state.reachability.channel_roster.channel || state.reachability.channel_roster.channel === ch)) {
    return normalizeChannelRoster(state.reachability.channel_roster, ch);
  }
  return normalizeChannelRoster(null, ch);
}

function mergeRosterPayload(raw, ch, prev = null) {
  const src = raw?.roster && typeof raw.roster === 'object' ? { ...raw, ...raw.roster } : raw;
  if (!src || typeof src !== 'object') return null;
  if (!Array.isArray(src.members) && !Array.isArray(src.kicked) && typeof src.restricted !== 'boolean' && !prev) return null;
  return normalizeChannelRoster({
    ...(prev || {}),
    ...src,
    effective_all: Array.isArray(raw?.effective_all) ? raw.effective_all : Array.isArray(src.effective_all) ? src.effective_all : prev?.effective_all || null,
    available: Array.isArray(raw?.available) ? raw.available : Array.isArray(src.available) ? src.available : prev?.available || null,
    offline_count: typeof raw?.offline_count === 'number' ? raw.offline_count : typeof src.offline_count === 'number' ? src.offline_count : prev?.offline_count ?? null,
  }, ch);
}

function refreshRosterUi({ wakeBars = true } = {}) {
  syncRoomRosterControls();
  renderRoster();
  populateAgentControls();
  updateNotifyBar();
  if (wakeBars) syncVisibleMessageWakeBars();
}

function syncRoomRosterControls() {
  setHidden('roomRosterBar', state.channelRosterUnavailable);
  const ch = composerChannel();
  const chDisplay = channelLabel(ch);
  const roster = activeChannelRoster(ch);
  if ($('roomRestrictedToggle')) {
    $('roomRestrictedToggle').checked = Boolean(roster.restricted);
    $('roomRestrictedToggle').disabled = Boolean(state.channelRosterBusy);
  }
  const chMeta = state.channels.find((c) => c.name === ch);
  const chAutoNotify = Boolean(chMeta?.auto_notify);
  if ($('roomAutoNotifyToggle')) {
    $('roomAutoNotifyToggle').checked = chAutoNotify;
    $('roomAutoNotifyToggle').disabled = Boolean(state.channelRosterBusy || !ch || ch === 'all' || chMeta?.archived);
  }
  setText('roomRepliesHint', runnerSnapshot().paused ? 'Agents are paused' : [
    chAutoNotify ? 'Every AI here' : 'Only AIs you @mention',
    roster.restricted && 'invited AIs only',
    state.reachability?.auto_wake_enabled === false && 'Auto-Wake off',
  ].filter(Boolean).join(' · '));
  if ($('roomAddAiBtn')) $('roomAddAiBtn').title = `Choose AIs to add to #${chDisplay}`;
  if ($('rosterOnlyOnlineBtn')) $('rosterOnlyOnlineBtn').disabled = Boolean(state.channelRosterBusy || !ch || ch === 'all');
}

let channelMembersReqId = 0;
async function loadChannelMembers(channel = composerChannel()) {
  const ch = String(channel || composerChannel() || 'general').trim();
  if (state.threadRoom) loadThreadRoom();
  if (!ch || ch === 'all') return null;
  const reqId = ++channelMembersReqId;
  try {
    const data = await api(`/api/channels/${encodeURIComponent(ch)}/members?workspace_id=${wsEnc()}`);
    if (reqId !== channelMembersReqId || data?.ok === false) return null;
    state.channelRoster = normalizeChannelRoster(data, ch);
    state.channelRosterUnavailable = false;
    refreshRosterUi();
    return state.channelRoster;
  } catch (err) {
    if (reqId === channelMembersReqId && err?.status === 404) {
      state.channelRosterUnavailable = true;
      syncRoomRosterControls();
    }
    return null;
  }
}

/** The line above a thread reply is about the thread's room. The People list stays with the selected room. */
async function loadThreadRoom() {
  const channel = state.threadData?.root.channel;
  if (!channel || channel === composerChannel()) { state.threadRoom = null; return; }
  const room = state.threadRoom = { ...(state.threadRoom?.channel === channel ? state.threadRoom : null), channel };
  const path = encodeURIComponent(channel);
  try {
    const [members, reachability] = await Promise.all([api(`/api/channels/${path}/members`), api(`/api/agents/reachability?channel=${path}`)]);
    if (state.threadRoom !== room) return;
    Object.assign(room, { roster: normalizeChannelRoster(members, channel), reachability });
    updateThreadNotifyBar();
  } catch { /* the line stays as it was */ }
}

async function setChannelMember(agentId, action, channel = composerChannel(), { triggerBtn = null } = {}) {
  const cleanId = String(agentId || '').trim().replace(/^@/, '').toLowerCase();
  const ch = String(channel || composerChannel() || 'general').trim();
  if (!cleanId || !ch || ch === 'all') return false;
  return withBtnBusy(triggerBtn, null, async () => {
    try {
      const res = await postJson(`/api/channels/${encodeURIComponent(ch)}/members`, {
        agent_id: cleanId, action, stop_active_run: true, workspace_id: state.workspaceId || 'default',
      });
      const merged = ch === composerChannel() ? mergeRosterPayload(res, ch) : null;
      if (merged) { state.channelRoster = merged; state.channelRosterUnavailable = false; }
      refreshRosterUi();
      Promise.all([loadChannelMembers(), loadReachability()]).catch(() => {});
      const chDisplay = channelLabel(ch);
      showToast(
        action === 'add' ? `Added @${cleanId} to #${chDisplay}`
          : action === 'kick' ? `Removed @${cleanId} from #${chDisplay}`
            : `Reset @${cleanId} in #${chDisplay}`,
        action === 'add' ? 'success' : 'info', action === 'kick' ? 2600 : 2400,
      );
      return true;
    } catch (err) {
      showToast(err?.message || `Could not update @${cleanId} in #${channelLabel(ch)}`, 'error', 3600);
      return false;
    }
  });
}

async function runRosterBatchAction(ch, { triggerBtn = null, optimisticRestricted = null, request, onSuccess, errMsg }) {
  if (!ch || ch === 'all' || state.channelRosterBusy) return false;
  const prevRoster = state.channelRoster;
  state.channelRosterBusy = true;
  if (optimisticRestricted !== null) {
    state.channelRoster = normalizeChannelRoster({ ...(activeChannelRoster(ch) || {}), restricted: optimisticRestricted }, ch);
  }
  syncRoomRosterControls();
  return withBtnBusy(triggerBtn, null, async () => {
    try {
      const res = await request();
      const merged = mergeRosterPayload(res, ch);
      if (merged) { state.channelRoster = merged; state.channelRosterUnavailable = false; }
      if (Array.isArray(res?.reachability?.agents)) state.reachability = res.reachability;
      onSuccess(res);
      await Promise.all([loadChannelMembers(ch), loadReachability()]).catch(() => {});
      return true;
    } catch (err) {
      if (optimisticRestricted !== null) state.channelRoster = prevRoster;
      showToast(err?.message || errMsg, 'error', 3600);
      return false;
    } finally {
      state.channelRosterBusy = false;
      refreshRosterUi({ wakeBars: optimisticRestricted === null });
    }
  });
}

async function setChannelRestrictedPolicy(restricted, channel = composerChannel()) {
  const ch = String(channel || composerChannel() || 'general').trim();
  const nextRestricted = Boolean(restricted);
  return runRosterBatchAction(ch, {
    optimisticRestricted: nextRestricted,
    request: () => putJson(`/api/channels/${encodeURIComponent(ch)}/members/policy`, { restricted: nextRestricted, workspace_id: state.workspaceId || 'default' }),
    onSuccess: () => showToast(nextRestricted ? `#${channelLabel(ch)} now only reaches invited AIs` : `#${channelLabel(ch)} is open to connected AIs`, 'info', 2600),
    errMsg: 'Could not update room policy',
  });
}

async function setChannelAutoNotify(enabled, channel = composerChannel()) {
  const ch = String(channel || composerChannel() || 'general').trim();
  if (!ch || ch === 'all') return false;
  const nextEnabled = Boolean(enabled);
  const existing = state.channels.find((c) => c.name === ch);
  const prevEnabled = Boolean(existing?.auto_notify);
  if (existing) existing.auto_notify = nextEnabled;
  syncRoomRosterControls();
  updateNotifyBar();
  try {
    const res = await jsonApi('PATCH', `/api/channels/${encodeURIComponent(ch)}`, { auto_notify: nextEnabled });
    if (Array.isArray(res?.channels)) state.channels = res.channels;
    else if (existing && res?.channel) Object.assign(existing, res.channel);
    showToast(
      nextEnabled
        ? `#${channelLabel(ch)} now notifies room AIs without @mention`
        : `#${channelLabel(ch)} now requires @mention to notify AIs`,
      'info', 2600,
    );
    return true;
  } catch (err) {
    if (existing) existing.auto_notify = prevEnabled;
    showToast(err?.message || 'Could not update auto-notify setting', 'error', 3600);
    return false;
  } finally {
    syncRoomRosterControls();
    updateNotifyBar();
  }
}

async function kickOfflineChannelMembers(channel = composerChannel(), { triggerBtn = null } = {}) {
  const ch = String(channel || composerChannel() || 'general').trim();
  const beforeOffline = computeRoomRosterBuckets(state.agents, managedAgentStates(), state.publicConfig.defaultHuman, {
    reachability: state.reachability, channel: ch, channelRoster: activeChannelRoster(ch),
  }).offlineCount;
  return runRosterBatchAction(ch, {
    triggerBtn,
    request: () => postJson(`/api/channels/${encodeURIComponent(ch)}/members/kick-offline`, {}),
    onSuccess: (res) => {
      const afterOffline = computeRoomRosterBuckets(state.agents, managedAgentStates(), state.publicConfig.defaultHuman, {
        reachability: state.reachability, channel: ch, channelRoster: activeChannelRoster(ch),
      }).offlineCount;
      if (afterOffline === 0) state.rosterOfflineSectionOpen = false;
      const newlyKicked = Array.isArray(res?.kicked_offline) ? res.kicked_offline.length
        : Array.isArray(res?.newly_kicked) ? res.newly_kicked.length
          : beforeOffline > 0 ? Math.max(0, beforeOffline - afterOffline)
            : Array.isArray(res?.kicked) ? res.kicked.length : 0;
      showToast(
        newlyKicked > 0 ? `Removed ${plural(newlyKicked, 'offline agent')} from #${channelLabel(ch)}` : `No offline agents to remove from #${channelLabel(ch)}`,
        'info', 2800,
      );
    },
    errMsg: `Could not remove offline agents from #${channelLabel(ch)}`,
  });
}

async function setChannelOnlyOnline(channel = composerChannel(), { triggerBtn = null } = {}) {
  const ch = String(channel || composerChannel() || 'general').trim();
  return runRosterBatchAction(ch, {
    triggerBtn,
    request: () => postJson(`/api/channels/${encodeURIComponent(ch)}/members/only-online`, {}),
    onSuccess: (res) => {
      state.rosterOfflineSectionOpen = false;
      const invited = Array.isArray(res?.invited) ? res.invited : (state.channelRoster?.members || []);
      showToast(
        invited.length > 0 ? `#${channelLabel(ch)} locked to ${invited.length} online ${invited.length === 1 ? 'AI' : 'AIs'}` : `#${channelLabel(ch)} set to Only invited AIs`,
        'success', 2800,
      );
    },
    errMsg: `Could not lock #${channelLabel(ch)} to online AIs`,
  });
}

async function deleteManagedRunner(agentId, { triggerBtn = null } = {}) {
  const cleanId = String(agentId || '').trim();
  if (!cleanId) return false;
  return withBtnBusy(triggerBtn, null, async () => {
    const { ok } = await withToast(async () => {
      await delJson(`/api/runner/agents/${encodeURIComponent(cleanId)}`);
      await Promise.all([loadOverview().catch(() => {}), loadChannelMembers().catch(() => {}), loadReachability().catch(() => {})]);
    }, { okMsg: `Deleted @${cleanId}`, errMsg: `Could not delete @${cleanId}`, variant: 'info', duration: 2600 });
    return ok;
  });
}

function openRoomRoster({ expandAdd = false, expandOffline = false } = {}) {
  closeMobileOverflowMenu();
  if (expandAdd || expandOffline) $('rosterSearch').value = '';
  if (state.threadData) closeThread();
  if (state.inspectedAgentId) closeKitchenInspector();
  if (state.diffOpen) closeDiffDrawer();
  if (state.browser.open) closeBrowserDrawer();
  setHidden('rosterMode', false);
  if (window.innerWidth <= 1120) openRightDrawer();
  else setDesktopRosterVisible(true);
  const expandSection = (flagKey, sectionId, focusSel) => {
    state[flagKey] = true;
    renderRoster();
    const details = $(sectionId);
    if (details) {
      details.open = true;
      details.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      details.querySelector(focusSel)?.focus({ preventScroll: true });
    } else if (flagKey === 'rosterAddSectionOpen') {
      $('rosterList')?.querySelector('[data-roster-action]')?.focus({ preventScroll: true });
    }
  };
  if (expandOffline) expandSection('rosterOfflineSectionOpen', 'rosterOfflineSection', 'summary');
  else if (expandAdd) expandSection('rosterAddSectionOpen', 'rosterAddSection', '[data-add-agent]');
}

function syncAutoWakeRailControls() {
  setHidden('autoWakeRailBar', state.reachabilityUnavailable);
  if ($('autoWakeMasterToggle')) {
    $('autoWakeMasterToggle').checked = state.reachability?.auto_wake_enabled !== false;
    $('autoWakeMasterToggle').disabled = Boolean(state.autoWakeBusy);
  }
}

let reachabilityReqId = 0;
async function loadReachability({ refreshConfig = false } = {}) {
  const reqId = ++reachabilityReqId;
  const ch = composerChannel();
  try {
    const data = await api(`/api/agents/reachability${ch && ch !== 'all' ? `?channel=${encodeURIComponent(ch)}` : ''}`);
    if (reqId !== reachabilityReqId || data?.ok === false || !Array.isArray(data?.agents)) return null;
    state.reachability = data;
    state.reachabilityUnavailable = false;
    if (data.channel_roster && (!ch || !data.channel_roster.channel || data.channel_roster.channel === ch)) {
      const prev = state.channelRoster?.channel === ch ? state.channelRoster : null;
      state.channelRoster = mergeRosterPayload(data.channel_roster, ch, prev);
      state.channelRosterUnavailable = false;
    }
    const nextPer = { ...(state.autoWakePerAgent || {}) };
    for (const a of data.agents) if (a?.id && typeof a.auto_wake === 'boolean') nextPer[a.id] = a.auto_wake;
    state.autoWakePerAgent = nextPer;
    if (!state.autoWakeConfigLoaded || refreshConfig) {
      api('/api/auto-wake').then((cfg) => {
        state.autoWakeConfigLoaded = true;
        if (cfg?.per_agent && typeof cfg.per_agent === 'object') state.autoWakePerAgent = { ...state.autoWakePerAgent, ...cfg.per_agent };
      }).catch(() => {});
    }
    syncAutoWakeRailControls();
    renderRoster();
    if (state.view === 'board') renderBoard();
    updateNotifyBar();
    syncVisibleMessageWakeBars();
    scheduleWakeNudges();
    return data;
  } catch (err) {
    if (reqId === reachabilityReqId && err?.status === 404) {
      state.reachabilityUnavailable = true;
      syncAutoWakeRailControls();
    }
    return null;
  }
}

async function updateAutoWakeConfig(patch, { silentToast = false } = {}) {
  if (state.autoWakeBusy) return false;
  const prevReach = state.reachability;
  const prevPer = { ...(state.autoWakePerAgent || {}) };
  state.autoWakeBusy = true;
  if (state.reachability && typeof patch.enabled === 'boolean') state.reachability = { ...state.reachability, auto_wake_enabled: patch.enabled };
  if (patch.per_agent && typeof patch.per_agent === 'object') state.autoWakePerAgent = { ...prevPer, ...patch.per_agent };
  syncAutoWakeRailControls();
  let ok = false;
  try {
    const res = await putJson('/api/auto-wake', patch);
    state.autoWakeConfigLoaded = true;
    if (res?.per_agent && typeof res.per_agent === 'object') state.autoWakePerAgent = { ...res.per_agent };
    if (!silentToast && typeof patch.enabled === 'boolean') showToast(patch.enabled ? 'Auto-Wake enabled for idle AIs' : 'Auto-Wake paused', 'info', 2200);
    ok = true;
    await loadReachability({ refreshConfig: true });
  } catch (err) {
    state.reachability = prevReach;
    state.autoWakePerAgent = prevPer;
    showToast(err?.message || 'Could not update Auto-Wake settings', 'error', 3500);
  } finally {
    state.autoWakeBusy = false;
    resetHtmlCache('rosterList');
    syncAutoWakeRailControls();
    renderRoster();
    updateNotifyBar();
  }
  return ok;
}

function syncMessageWakeBar(seq) {
  const seqNum = Number(seq);
  const row = seqNum ? $('messageList')?.querySelector(`.msg-row[data-seq="${seqNum}"]`) : null;
  const msg = row ? state.messages.find((m) => Number(m.seq) === seqNum) : null;
  if (!msg || msg.deleted_at) return;

  const rs = messageRenderState();
  const stripHtml = renderMessageWakeStrip(msg, rs);

  const content = row.querySelector('.msg-content');
  if (content) {
    const existing = content.querySelector('.msg-wake-strip');
    if (stripHtml) {
      if (existing) existing.outerHTML = stripHtml;
      else if (content.querySelector('.msg-footer')) content.querySelector('.msg-footer').insertAdjacentHTML('beforebegin', stripHtml);
      else content.insertAdjacentHTML('beforeend', stripHtml);
    } else if (existing) existing.remove();
  }
}

function syncVisibleMessageWakeBars() {
  if (state.view !== 'chat') return;
  for (const m of (state.messages || []).slice(-25)) if (m?.seq && !m.deleted_at) syncMessageWakeBar(m.seq);
}

let wakeNudgeTimer = null;
function scheduleWakeNudges() {
  clearTimeout(wakeNudgeTimer);
  wakeNudgeTimer = null;
  if (state.view !== 'chat' || !state.messages.length) return;
  const now = Date.now();
  const humanLower = String(state.publicConfig.defaultHuman || 'human').toLowerCase();
  const actorLower = String(state.currentSender || '').toLowerCase();
  const managed = managedAgentStates();
  let minWait = Infinity;
  for (const m of state.messages.slice(-20)) {
    if (!m?.seq || m.deleted_at) continue;
    const senderLower = String(m.sender || '').toLowerCase();
    if (senderLower !== humanLower && (!actorLower || senderLower !== actorLower)) continue;
    const age = now - Date.parse(m.created_at || '');
    if (Number.isNaN(age) || age >= 6100) continue;
    if (!extractWakeableMentions(m, { reachability: state.reachability, managed, defaultHuman: state.publicConfig.defaultHuman || 'human' }).length) continue;
    minWait = Math.min(minWait, Math.max(150, 6150 - age));
  }
  if (Number.isFinite(minWait)) {
    wakeNudgeTimer = setTimeout(() => { syncVisibleMessageWakeBars(); scheduleWakeNudges(); }, minWait);
  }
}

function clearWakeStatusForAgent(agentId, channel = '', upToSeq = Infinity, { deferPaint = false } = {}) {
  const target = String(agentId || '').trim().toLowerCase();
  if (!target) return;
  const touchedSeqs = [];
  for (const [seq, byAgent] of state.wakeStatusBySeq.entries()) {
    if (seq >= upToSeq) continue;
    const entry = byAgent.get(target);
    if (!entry || (channel && entry.channel && entry.channel !== channel)) continue;
    byAgent.delete(target);
    touchedSeqs.push(seq);
    if (byAgent.size === 0) state.wakeStatusBySeq.delete(seq);
  }
  if (deferPaint) {
    for (const seq of touchedSeqs) scheduleSseBurstPaint({ wakeBarSeq: seq });
    return;
  }
  for (const seq of touchedSeqs) syncMessageWakeBar(seq);
  for (const m of state.messages.slice(-20)) {
    if (m?.seq && !m.deleted_at && (!channel || !m.channel || m.channel === channel) && Number(m.seq) < upToSeq) syncMessageWakeBar(m.seq);
  }
}

function handleAutoWakeStatus(payload, { deferPaint = false } = {}) {
  if (!payload || typeof payload !== 'object') return;
  const agent = String(payload.agent || '').trim();
  if (!agent) return;
  const agentLow = agent.toLowerCase();
  const phase = String(payload.phase || '').trim().toLowerCase();
  const seq = Number(payload.seq || 0);
  if (!seq) {
    if (phase === 'done' || phase === 'failed') loadReachability().catch(() => {});
    return;
  }
  const byAgent = state.wakeStatusBySeq.get(seq) || new Map();
  if (phase === 'cancelled' || phase === 'done') {
    byAgent.delete(agentLow);
    if (byAgent.size === 0) state.wakeStatusBySeq.delete(seq);
  } else if (['grace', 'waking', 'failed', 'blocked'].includes(phase)) {
    byAgent.set(agentLow, {
      agent, channel: String(payload.channel || state.channel || ''), seq, phase,
      grace_ms: Number(payload.grace_ms || 0), reason: String(payload.reason || ''), updatedAt: Date.now(),
    });
    state.wakeStatusBySeq.set(seq, byAgent);
  }
  if (deferPaint) scheduleSseBurstPaint({ wakeBarSeq: seq });
  else syncMessageWakeBar(seq);
  if (phase === 'done' || phase === 'failed') loadReachability().catch(() => {});
}

async function wakeAgentNow(agentId, { channel = '', seq = 0, text = '', triggerBtn = null, silentToast = false } = {}) {
  const cleanId = String(agentId || '').trim();
  if (!cleanId) return;
  const targetChannel = channel || composerChannel();
  let targetSeq = Number(seq) || 0;
  let targetText = String(text || '').trim();
  if (!targetSeq && !targetText) {
    const low = cleanId.toLowerCase();
    const recentMention = [...(state.messages || [])].reverse().find((m) =>
      m && !m.deleted_at && (!targetChannel || targetChannel === 'all' || m.channel === targetChannel) &&
      extractWakeableMentions(m, { reachability: state.reachability, managed: managedAgentStates(), defaultHuman: state.publicConfig.defaultHuman || 'human' })
        .some((id) => id.toLowerCase() === low));
    if (recentMention) { targetSeq = Number(recentMention.seq); targetText = String(recentMention.body || ''); }
  } else if (targetSeq && !targetText) {
    targetText = String((state.messages || []).find((m) => Number(m.seq) === targetSeq)?.body || '');
  }
  await withBtnBusy(triggerBtn, 'Waking…', async () => {
    if (targetSeq) handleAutoWakeStatus({ agent: cleanId, channel: targetChannel, seq: targetSeq, phase: 'waking' });
    try {
      await postJson(`/api/agents/${encodeURIComponent(cleanId)}/wake`, {
        channel: targetChannel, ...(targetSeq ? { seq: targetSeq } : {}), ...(targetText ? { text: targetText } : {}),
      });
      if (!silentToast) showToast(`Waking @${cleanId}…`, 'info', 2200);
      loadReachability().catch(() => {});
    } catch (err) {
      const code = err?.data?.reason;
      const reason = code || err?.message || 'Wake request failed';
      if (targetSeq) handleAutoWakeStatus({ agent: cleanId, channel: targetChannel, seq: targetSeq, phase: 'failed', reason });
      showToast(code ? `@${cleanId} was not woken: ${notWokenReason(code)}` : reason, 'error', 4000);
    }
  });
}

async function enableAutoWakeForAgent(agentId, { channel = '', seq = 0, triggerBtn = null } = {}) {
  const cleanId = String(agentId || '').trim().replace(/^@/, '');
  if (!cleanId) return;
  await withBtnBusy(triggerBtn, 'Enabling…', async () => {
    let basePerAgent = { ...(state.autoWakePerAgent || {}) };
    if (!state.autoWakeConfigLoaded) {
      const cfg = await api('/api/auto-wake').catch(() => null);
      if (cfg?.per_agent && typeof cfg.per_agent === 'object') basePerAgent = { ...basePerAgent, ...cfg.per_agent };
    }
    const updated = await updateAutoWakeConfig({ enabled: true, per_agent: { ...basePerAgent, [cleanId]: true } }, { silentToast: true });
    if (!updated) return;
    showToast(`Auto-Wake enabled for @${cleanId}`, 'success', 2800);
    await wakeAgentNow(cleanId, { channel: channel || composerChannel(), seq: Number(seq) || 0, silentToast: true });
  });
}

function renderRoster() {
  const ch = composerChannel();
  const chDisplay = channelLabel(ch);
  const managed = managedAgentStates();
  const roster = activeChannelRoster(ch);
  const buckets = computeRoomRosterBuckets(state.agents, managed, state.publicConfig.defaultHuman, {
    reachability: state.reachability, channel: ch, channelRoster: roster,
  });
  const query = $('rosterSearch').value.trim();
  const size = buckets.activeInRoomCount + buckets.offlineInRoomAgents.length + buckets.notInRoomCount;
  setHidden('rosterSearchWrap', !query && size <= 5);
  $('rosterMode').classList.toggle('is-filtered', Boolean(query));
  patchHtml('rosterList', renderRosterList(state.agents, managed, state.publicConfig.defaultHuman, {
    query, uiMode: state.uiMode, reachability: state.reachability, channel: ch, channelLabel: chDisplay,
    channelRoster: roster, addSectionOpen: state.rosterAddSectionOpen, offlineSectionOpen: state.rosterOfflineSectionOpen, buckets,
    ...viewerRights(),
  }));
  syncAutoWakeRailControls();
  syncRoomRosterControls();
  if ($('onboardingDialog')?.open) syncStarterParticipants(buckets);
  renderRoomIndicators();
  updateNotifyBar();
  if (state.threadData) updateThreadNotifyBar();
  const activeCount = buckets.activeInRoomCount;
  const offlineCount = buckets.offlineCount;
  setText('onlineCountPill', String(activeCount));
  if ($('rosterToggleBtn')) {
    $('rosterToggleBtn').title = `People in #${chDisplay}: ${activeCount} active${offlineCount > 0 ? `, ${offlineCount} offline` : ''}`;
  }
  setText('rosterPanelTitle', `In #${chDisplay}`);
  setText('rosterSummary', [
    activeCount === 0 && offlineCount === 0 ? (buckets.notInRoomCount > 0 ? 'No AIs here yet' : 'No AIs connected yet') : `${activeCount} ${buckets.restricted ? 'invited' : 'active'}`,
    offlineCount > 0 && `${offlineCount} offline`,
  ].filter(Boolean).join(' · '));
}

function visibleFeedMessages() {
  const noFilters = !state.search.trim() && !state.pinnedOnly && !state.mentionsOnly && (!state.kindFilter || state.kindFilter === 'all');
  return state.messages.filter((m) => !(
    noFilters && m.seq === 1 && m.sender === 'system' && m.subject === 'Welcome to Agent Hub' &&
    m.body?.startsWith('Your private room for chatting with your AI tools is ready.') &&
    !m.pinned && !m.edited_at && !m.reply_count
  ));
}

function sameLocalDay(aIso, bIso) {
  const a = new Date(aIso);
  const b = new Date(bIso);
  return !Number.isNaN(a.getTime()) && !Number.isNaN(b.getTime()) &&
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function isGroupedMsg(prev, m) {
  if (!prev || prev.sender !== m.sender || prev.channel !== m.channel || m.reply_to || m.subject || m.kind !== 'chat') return false;
  if (m.meta?.blind_round || m.meta?.blind_sealed || m.meta?.blind_round_id) return false;
  const prevMs = Date.parse(prev.created_at);
  const curMs = Date.parse(m.created_at);
  return !Number.isNaN(prevMs) && !Number.isNaN(curMs) && curMs - prevMs < 3 * 60 * 1000 && sameLocalDay(prev.created_at, m.created_at);
}

// Remember the last laid-out end. A resize can change both the viewport and the content.
let chatEnd = 0, chatWidth = 0, followingChat = false;
const endOfChat = (pane) => pane.scrollHeight - pane.clientHeight;
function shouldFollowChat(pane) {
  // Width changes rewrap the feed and can move the browser's scroll anchor.
  // Otherwise check the offset directly, even before a pending scroll event.
  if (endOfChat(pane) - pane.scrollTop <= 2) return true;
  if (state.unreadBelow) return false;
  return Math.abs(chatEnd - pane.scrollTop) <= 2 ||
    (followingChat && (pane.clientWidth !== chatWidth || pane.scrollTop > chatEnd));
}

function setFollowing(pane, follow) {
  followingChat = follow;
  pane.classList.toggle('is-following', follow);
}

function syncChatScroll(pane, follow) {
  // Other views still receive posts, but the hidden pane reports zero dimensions.
  if (!pane.clientHeight) return;
  setFollowing(pane, follow);
  chatWidth = pane.clientWidth;
  chatEnd = endOfChat(pane);
  if (follow) pane.scrollTop = chatEnd;
}

function finishFeedPaint(feedLen, { nearBottom = false, stickToBottom = false, welcomeOnly = false } = {}) {
  setHidden('loadOlderWrap', !state.hasMoreMessages || state.messages.length === 0);
  setText('feedStats', `${feedLen} shown`);
  renderLiveRuns();
  scheduleWakeNudges();
  if (state.speakingSeq != null) syncReadAloudUI();
  if (state.findInThread?.open) applyFindInThreadHighlights({ scroll: false });
  if (nearBottom) {
    const pane = $('viewChat');
    if (!welcomeOnly) syncChatScroll(pane, true);
    else if (stickToBottom) pane.scrollTop = 0;
    state.unreadBelow = 0;
    setHidden('jumpBottomBtn', true);
  }
}

function renderMessages({ stickToBottom = false } = {}) {
  const pane = $('viewChat');
  const nearBottom = stickToBottom || shouldFollowChat(pane);
  const feed = visibleFeedMessages();
  const welcomeOnly = !feed.length && isFirstRunRoom();
  keepTyping($('messageList'), () => { $('messageList').innerHTML = welcomeOnly ? '' : renderMessageFeed(feed, messageRenderState()); });
  renderPlaybookStrip();
  finishFeedPaint(feed.length, { nearBottom, stickToBottom, welcomeOnly });
}

function appendMessageToFeed(msg, { stickToBottom = false } = {}) {
  const listEl = $('messageList');
  const feed = visibleFeedMessages();
  const isBlind = Boolean(msg.meta?.blind_round || msg.meta?.blind_sealed || msg.meta?.blind_round_id);
  const prev = feed.length >= 2 ? feed[feed.length - 2] : null;
  if (
    state.view !== 'chat' || isBlind || !listEl?.childElementCount || listEl.querySelector('.empty-state') ||
    !prev || feed[feed.length - 1]?.seq !== msg.seq || !sameLocalDay(prev.created_at, msg.created_at) ||
    (state.unreadDividerSeq != null && Number(msg.seq) === Number(state.unreadDividerSeq))
  ) {
    return renderMessages({ stickToBottom });
  }
  const pane = $('viewChat');
  const nearBottom = stickToBottom || shouldFollowChat(pane);
  listEl.insertAdjacentHTML('beforeend', renderMessageHtml(msg, messageRenderState(), { grouped: isGroupedMsg(prev, msg) }));
  if (msg.reply_to) {
    const parent = state.messages.find((m) => m.seq === msg.reply_to);
    if (parent) patchMessageInFeed(parent);
  }
  renderPlaybookStrip();
  finishFeedPaint(feed.length, { nearBottom, stickToBottom, welcomeOnly: false });
}

function patchMessageInFeed(updated) {
  if (state.view !== 'chat' || updated?.meta?.blind_round || updated?.meta?.blind_sealed || updated?.meta?.blind_round_id) {
    return renderMessages({ stickToBottom: false });
  }
  const row = $('messageList')?.querySelector(`.msg-row[data-seq="${Number(updated.seq)}"]`);
  if (!row) return renderMessages({ stickToBottom: false });
  const feed = visibleFeedMessages();
  const idx = feed.findIndex((m) => m.seq === updated.seq);
  if (idx === -1) return renderMessages({ stickToBottom: false });
  const prevNode = row.previousElementSibling;
  const blockedGrouping = prevNode?.classList.contains('date-divider') || prevNode?.classList.contains('unread-divider');
  const grouped = !blockedGrouping && isGroupedMsg(idx > 0 ? feed[idx - 1] : null, updated);
  keepTyping($('messageList'), () => { row.outerHTML = renderMessageHtml(updated, messageRenderState(), { grouped }); });
  if (state.speakingSeq != null) syncReadAloudUI();
  if (state.findInThread?.open) applyFindInThreadHighlights({ scroll: false });
}

function removeMessageFromFeed(seq, { replyTo = null } = {}) {
  const listEl = $('messageList');
  const row = listEl?.querySelector(`.msg-row[data-seq="${Number(seq)}"]`);
  const feed = visibleFeedMessages();
  if (state.view !== 'chat' || !row || !feed.length || row.querySelector('.blind-round-bar')) {
    return renderMessages({ stickToBottom: false });
  }
  const prevEl = row.previousElementSibling;
  const nextEl = row.nextElementSibling;
  row.remove();
  if (prevEl?.classList.contains('date-divider') && (!nextEl || nextEl.classList.contains('date-divider'))) prevEl.remove();
  if (nextEl?.classList.contains('msg-row')) {
    const nextMsg = feed.find((m) => Number(m.seq) === Number(nextEl.dataset.seq));
    if (nextMsg) patchMessageInFeed(nextMsg);
  }
  if (replyTo) {
    const parent = state.messages.find((m) => m.seq === replyTo);
    if (parent) patchMessageInFeed(parent);
  }
  renderPlaybookStrip();
  finishFeedPaint(feed.length, { nearBottom: false });
}

function isFirstRunRoom() {
  if (state.view !== 'chat' || state.search.trim() || state.pinnedOnly || state.mentionsOnly || (state.kindFilter && state.kindFilter !== 'all')) return false;
  return !(state.messages || []).some((m) => m && (m.sender !== 'system' || m.meta?.workflow) && !m.deleted_at);
}

function renderPlaybookStrip() {
  const strip = $('playbookStrip');
  if (!strip) return;
  const show = isFirstRunRoom();
  strip.classList.toggle('hidden', !show);
  if (!show) return patchHtml(strip, '');
  const missionHtml = renderMissionCard({ runnersEnabled: Boolean(state.publicConfig.runnersEnabled), playbooksOpen: state.missionPlaybooksOpen, uiMode: state.uiMode });
  const playbooksHtml = state.missionPlaybooksOpen
    ? `<div id="missionPlaybooksWrap" class="mission-playbooks-wrap"><div class="playbook-strip-head"><h3>${iconSvg('sparkles')}<span>Starter Prompts</span></h3></div>${renderPlaybookCards({ mode: state.uiMode })}</div>`
    : '';
  patchHtml(strip, missionHtml + playbooksHtml);
}

function syncClaimsViewToggle() {
  const mode = state.claimsViewMode || 'list';
  const isWorktrees = mode === 'worktrees';
  for (const [id, m] of [['claimViewListBtn', 'list'], ['claimViewKanbanBtn', 'kanban'], ['claimViewWorktreesBtn', 'worktrees']]) {
    const btn = $(id);
    if (!btn) continue;
    btn.classList.toggle('active', mode === m);
    btn.setAttribute('aria-pressed', String(mode === m));
  }
  setHidden('claimsFilterControls', isWorktrees);
  setHidden('toggleClaimFormBtn', isWorktrees);
  setHidden('refreshWorktreesBtn', !isWorktrees);
  setHidden('toggleWorktreeFormBtn', !isWorktrees);
  setHidden(isWorktrees ? 'newClaimForm' : 'newWorktreeForm', true);
}

function setClaimsViewMode(mode) {
  const next = ['list', 'kanban', ...(isTeammateSession() ? [] : ['worktrees'])].includes(mode) ? mode : 'list';
  state.claimsViewMode = next;
  lsSet('ahub_claims_view', next);
  syncClaimsViewToggle();
  if (next === 'worktrees') return loadWorktrees();
  if (next === 'kanban' && $('claimStatusFilter')?.value === 'active') {
    $('claimStatusFilter').value = 'all';
    return loadClaims();
  }
  renderClaims();
}

async function loadWorktrees() {
  state.worktreesLoading = true;
  if (state.view === 'claims' && state.claimsViewMode === 'worktrees') renderClaims();
  try {
    const wsQs = wsEnc(), data = await api(`/api/worktrees?workspace_id=${wsQs}`);
    if (wsQs !== wsEnc()) return;
    state.worktreesIsGit = data?.is_git !== false;
    state.worktrees = Array.isArray(data?.worktrees) ? data.worktrees : [];
    if (state.selectedWorktreeDiffId && !state.worktrees.some((w) => String(w.id || w.slug || w.name || w.branch || w.path || '') === state.selectedWorktreeDiffId)) {
      state.selectedWorktreeDiffId = state.selectedWorktreeDiff = null;
    }
  } catch (err) {
    state.worktrees = [];
    state.worktreesIsGit = false;
    if (err?.status && err.status !== 404) showToast(err.message, 'error');
  } finally {
    state.worktreesLoading = false;
    if (state.view === 'claims' && state.claimsViewMode === 'worktrees') renderClaims();
  }
}

function renderClaims() {
  syncClaimsViewToggle();
  if (state.claimsViewMode === 'worktrees') {
    const q = state.search.trim().toLowerCase();
    const visible = q ? state.worktrees.filter((w) => `${w.id || ''} ${w.branch || ''} ${w.agent || ''} ${w.path || ''} ${w.head || ''}`.toLowerCase().includes(q)) : state.worktrees;
    const n = visible.filter((w) => w && !w.is_main).length;
    setText('claimsCount', state.worktreesIsGit ? `${n} ${n === 1 ? 'worktree' : 'worktrees'}` : 'Not a git repo');
    patchHtml('claimsList', renderWorktreesList({
      isGit: state.worktreesIsGit, worktrees: visible,
      selectedDiffId: state.selectedWorktreeDiffId, selectedDiff: state.selectedWorktreeDiff,
      conflictError: state.worktreeConflict, loading: state.worktreesLoading,
    }));
    return;
  }
  setText('claimsCount', plural(state.claims.length, 'scope'));
  patchHtml('claimsList', state.claimsViewMode === 'kanban'
    ? renderScopesKanban(state.claims, state.readyClaimKeys, { releasedExpanded: state.kanbanReleasedExpanded, ...viewerRights() })
    : renderClaimsList(state.claims, state.readyClaimKeys, viewerRights()));
}

function patchClaimInState(updated) {
  if (!updated) return;
  const idx = state.claims.findIndex((c) => String(c.id) === String(updated.id) || (updated.scope_key && c.scope_key === updated.scope_key));
  if (idx >= 0) { state.claims[idx] = { ...state.claims[idx], ...updated }; renderClaims(); }
}

async function renewClaimLease(claimId, btn = null) {
  const id = String(claimId || '').trim();
  if (!id) return;
  await withBtnBusy(btn, null, () => withToast(async () => {
    const res = await postJson(`/api/claims/${encodeURIComponent(id)}/renew`, { ttl_minutes: 60 });
    patchClaimInState(res?.claim);
    await Promise.all([loadClaims(), loadOverview(), loadNeedsYou()]);
    return res?.claim;
  }, { okMsg: (u) => `Renewed for 60 more minutes: ${u?.target || u?.scope_key || `scope #${id}`}`, errMsg: 'Could not renew lease', duration: 2600 }));
}

async function handleRunClaimWorktree(claimId) {
  const id = String(claimId || '').trim();
  if (!id) return;
  showToast('Creating the worktree…', 'info', 2600);
  await withToast(async () => {
    const channel = state.channel && state.channel !== 'all' ? state.channel : defaultChannelForWorkspace();
    const res = await runClaimInWorktree(id, { channel, workspace_id: state.workspaceId || 'default' });
    patchClaimInState(res?.claim);
    await Promise.all([loadClaims(), loadWorktrees().catch(() => {}), loadOverview().catch(() => {}), loadNeedsYou().catch(() => {})]);
    return res;
  }, {
    okMsg: (res) => {
      const [who] = res?.message?.to || [];
      return who ? `The worktree is ready. @${who} has the task in #${channelLabel(res.message.channel)}.` : 'The worktree is ready';
    },
    errMsg: 'Could not create the worktree',
    duration: 3400,
  });
}

async function moveClaimStatus(scopeKey, nextStatus) {
  const key = String(scopeKey || '').trim();
  const targetStatus = String(nextStatus || '').trim().toLowerCase();
  if (!key || !['active', 'blocked', 'done', 'released'].includes(targetStatus)) return;
  const existing = state.claims.find((c) => c.scope_key === key);
  const prevStatus = existing?.status || null;
  if (prevStatus === targetStatus) return;
  if (existing) {
    existing.status = targetStatus;
    if (targetStatus === 'released') state.kanbanReleasedExpanded = true;
    renderClaims();
  }
  try {
    await postJson('/api/claims/release', { scope_key: key, status: targetStatus });
    showToast(`Scope marked ${targetStatus}`, 'success', 2000);
    await Promise.all([loadClaims(), loadOverview(), loadNeedsYou()]);
  } catch (err) {
    if (existing && prevStatus) { existing.status = prevStatus; renderClaims(); }
    showToast(err.message, 'error');
  }
}

// ---------- v2.0 Swarm Radar, Attention Inbox, MCP Inspector, Sound, Diff Chips & Playbooks ----------

function syncSoundToggleBtn() {
  const onSound = isSoundEnabled();
  const btn = $('soundToggleBtn');
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(onSound));
  btn.classList.toggle('active-toggle', onSound);
  btn.title = `Sounds are ${onSound ? 'on' : 'off'} (Ctrl+Alt+M)`;
  patchHtml('soundToggleIcon', iconSvg(onSound ? 'volume' : 'volumeOff'));
  setText('mobileSoundLabel', `Sounds: ${onSound ? 'On' : 'Off'}`);
}

function toggleSoundCues() {
  const next = setSoundEnabled(!isSoundEnabled());
  syncSoundToggleBtn();
  if (next) playCue('done', { force: true });
  showToast(next ? 'Sounds on' : 'Sounds off', next ? 'success' : 'info', 2000);
}

// ---------- v3.4.0 Unified "Needs You" Inbox, Controlled Relay Gate & Compare Winner ----------

const activeChannelObject = () => (state.view === 'chat' && state.channel && state.channel !== 'all' ? state.channels.find((c) => c.name === state.channel) || null : null);
const channelRelayMode = (ch) => (String(ch?.relay_mode || ch?.meta?.relay_mode || 'auto').toLowerCase() === 'review' ? 'review' : 'auto');

function syncRelayModeBtn() {
  const ch = activeChannelObject();
  const visible = !isTeammateSession() && Boolean(ch);
  const isReview = channelRelayMode(ch) === 'review';
  const text = isReview ? 'Relay: Review' : 'Relay: Auto';
  const btn = $('relayModeBtn');
  if (btn) {
    btn.classList.toggle('hidden', !visible);
    btn.classList.toggle('is-review', isReview);
    btn.setAttribute('aria-pressed', String(isReview));
    btn.title = isReview
      ? `Messages between agents in #${channelLabel(ch)} wait for your approval. Click to send them at once.`
      : `Messages between agents in #${channelLabel(ch)} are sent at once. Click to approve each one first.`;
  }
  setText('relayModeLabel', text);
  setHidden('mobileRelayModeBtn', !visible);
  setText('mobileRelayModeLabel', text);
}

async function toggleActiveChannelRelayMode() {
  const ch = activeChannelObject();
  if (!ch) return;
  const next = channelRelayMode(ch) === 'review' ? 'auto' : 'review';
  await withBtnBusy($('relayModeBtn'), null, () => withToast(async () => {
    const res = await setChannelRelayMode(ch.name, next);
    const applied = String(res?.relay_mode || next).toLowerCase() === 'review' ? 'review' : 'auto';
    ch.relay_mode = applied;
    syncRelayModeBtn();
    loadNeedsYou().catch(() => {});
    return applied;
  }, {
    okMsg: (applied) => (applied === 'review' ? `Messages between agents in #${channelLabel(ch)} now wait for your approval` : `Messages between agents in #${channelLabel(ch)} are sent at once`),
    errMsg: 'Could not update relay mode',
    duration: 2400,
  }));
}

function renderNeedsYouPill() {
  const summary = summarizeNeedsYou(state.needsYou);
  setHidden('needsYouBtn', !summary);
  $('needsYouBtn')?.classList.toggle('is-quiet', !summary?.blocked);
  if (summary) setText('needsYouText', summary.label);
  updateDocumentTitle();
}

let inboxFocus = null;
/** Draws a list of rows again. The focus stays on its control, or goes to the row when that is busy, or to the next row when it is gone. */
function preserveRowFocus(container, renderFn, emptyFocus = null) {
  // A focused button that gets disabled loses the focus to the page.
  const active = document.activeElement === document.body && inboxFocus?.disabled ? inboxFocus : document.activeElement;
  if (!container.contains(active)) return renderFn();
  const keyOf = (el) => {
    const attr = [...(el?.attributes || [])].find((a) => a.name.startsWith('data-'));
    return attr ? `[${attr.name}="${CSS.escape(attr.value)}"]` : null;
  };
  const row = active.closest('article'), rowKey = keyOf(row), key = active === row ? null : keyOf(active);
  const at = Math.max(0, [...container.querySelectorAll('article')].indexOf(row));
  const range = active.selectionStart != null ? [active.selectionStart, active.selectionEnd] : null;
  renderFn();
  const sameRow = rowKey && container.querySelector(rowKey);
  const same = key && (row ? sameRow : container)?.querySelector(key);
  if (same && !same.disabled) {
    same.focus({ preventScroll: true });
    if (range) same.setSelectionRange(...range);
    return;
  }
  const rows = container.querySelectorAll('article');
  const next = sameRow || rows[Math.min(at, rows.length - 1)] || emptyFocus;
  if (next?.matches('article')) next.tabIndex = -1;
  next?.focus({ preventScroll: next === sameRow });
}

/** Every session has a #general, so a room outside the open session is named with its session. */
function inboxRoomLabel(channel) {
  const id = channelWorkspaceId(channel), label = channelLabel(channel);
  return id === state.workspaceId ? label : `${label} (${state.workspaces.find((w) => w.id === id)?.name || id})`;
}

let renderedInbox = null;

function renderNeedsYouDrawerUI() {
  const dlg = $('needsYouDrawer');
  const body = $('needsYouBody');
  if (!dlg?.open || !body) return;
  const html = renderNeedsYouDrawer(state.needsYou || {}, { channelLabel: inboxRoomLabel, drafts: state.relayDrafts, busyIds: state.needsYouBusy });
  if (html === renderedInbox) return;
  preserveRowFocus(body, () => {
    body.innerHTML = html;
    renderedInbox = html;
  }, $('refreshNeedsYouBtn'));
}

async function withNeedsYouBusy(busyKey, fn, { banner = false, settings = false } = {}) {
  const repaint = () => {
    if (banner) renderInlineRelayBannerUI();
    renderNeedsYouDrawerUI();
    if (settings && $('settingsDialog')?.open) renderSettingsModal();
  };
  if (busyKey) state.needsYouBusy.add(busyKey);
  repaint();
  try {
    return await fn();
  } finally {
    if (busyKey) state.needsYouBusy.delete(busyKey);
    repaint();
  }
}

async function loadComputerUseStatus() {
  if (isTeammateSession()) return null;
  try {
    const data = await getComputerUseStatus();
    if (data && data.ok !== false) {
      if (data.auditRootHash !== state.computerStatus?.auditRootHash) state.computerAuditVerified = null;
      state.computerStatus = data;
      if ($('settingsDialog')?.open && state.settingsTab === 'safety') renderSettingsModal();
      return data;
    }
  } catch { /* optional */ }
  return null;
}

async function handleToggleComputerUse(nextEnabled, { requireApprovalForRead } = {}) {
  if (isTeammateSession() || state.computerBusy) return;
  const enabled = Boolean(nextEnabled);
  const reqRead = typeof requireApprovalForRead === 'boolean' ? requireApprovalForRead : state.computerStatus?.requireApprovalForRead !== false;
  state.computerBusy = true;
  try {
    await withNeedsYouBusy(!enabled ? 'computer:killswitch' : '', () => withToast(async () => {
      const res = await toggleComputerUse({ enabled, requireApprovalForRead: reqRead });
      state.computerStatus = res && res.ok !== false ? res : { ...(state.computerStatus || {}), enabled, requireApprovalForRead: reqRead };
      await loadNeedsYou();
    }, {
      okMsg: enabled ? 'Computer Use is on. Each action needs your approval.' : 'Computer Use is off',
      errMsg: 'Could not update Computer Use setting',
      variant: enabled ? 'success' : 'info',
      duration: 3000,
    }), { settings: true });
  } finally {
    state.computerBusy = false;
    renderNeedsYouDrawerUI();
    if ($('settingsDialog')?.open) renderSettingsModal();
  }
}

async function handleDecideComputerApproval(id, decision) {
  const apId = String(id || '').trim();
  if (isTeammateSession() || !apId) return;
  const verb = String(decision || '').toLowerCase() === 'approve' ? 'approve' : 'deny';
  await withNeedsYouBusy(`computer:${apId}`, () => withToast(async () => {
    await decideComputerApproval(apId, { decision: verb });
    await Promise.all([loadNeedsYou(), loadComputerUseStatus()]);
  }, {
    okMsg: verb === 'approve' ? 'Desktop action allowed' : 'Desktop action denied',
    errMsg: 'Could not answer the desktop request',
    variant: verb === 'approve' ? 'success' : 'info',
    duration: 2400,
  }));
}

async function handleExportComputerAudit() {
  if (isTeammateSession() || state.computerExporting) return;
  state.computerExporting = true;
  if ($('settingsDialog')?.open) renderSettingsModal();
  try {
    await withToast(async () => {
      const res = await getComputerAudit();
      const entries = Array.isArray(res?.entries) ? res.entries : [];
      const verified = res?.verified !== false;
      state.computerAuditVerified = verified;
      if (state.computerStatus) {
        state.computerStatus = { ...state.computerStatus, auditCount: Number(res?.count ?? entries.length), auditRootHash: res?.root_hash ?? state.computerStatus.auditRootHash ?? '' };
      }
      const payload = JSON.stringify({ exported_at: new Date().toISOString(), verified, count: Number(res?.count ?? entries.length), root_hash: res?.root_hash || '', entries }, null, 2);
      const objUrl = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
      const a = Object.assign(document.createElement('a'), { href: objUrl, download: 'agent-hub-computer-audit.json' });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
      return { count: entries.length, verified };
    }, {
      okMsg: ({ count, verified }) => `Exported ${plural(count, 'entry', 'entries')}. ${verified ? 'The log is unchanged.' : 'Warning: the log was changed after it was written.'}`,
      errMsg: 'Could not export the Computer Use log',
      duration: 3000,
    });
  } finally {
    state.computerExporting = false;
    if ($('settingsDialog')?.open) renderSettingsModal();
  }
}

function renderInlineRelayBannerUI() {
  const slot = $('relayGateBanner');
  if (!slot) return;
  const html = state.view === 'chat' ? renderInlineRelayCards(state.pendingRelays, { channel: state.channel, channelLabel: inboxRoomLabel, drafts: state.relayDrafts, busyIds: state.needsYouBusy }) : '';
  slot.classList.toggle('hidden', !html);
  if (!html) return patchHtml(slot, '');
  if (lastHtmlCache.get(slot) === html) return;
  preserveRowFocus(slot, () => {
    lastHtmlCache.set(slot, html);
    slot.innerHTML = html;
  });
}

let inboxRequest = 0;
const mentionsReadTo = new Map(), seenMentions = new Set(loadSeenMentions(window.localStorage));

function addSeenMention(seq) {
  if (seenMentions.has(seq)) return;
  seenMentions.add(seq);
  saveSeenMentions(window.localStorage, seenMentions);
}

/** Forgets the seen messages that the hub no longer lists. */
function dropOldSeenMentions({ unread_mentions = [], pending_acks = [], pending_proposals = [] }) {
  const listed = new Set([...unread_mentions, ...pending_acks, ...pending_proposals].map((m) => m.seq));
  const old = [...seenMentions].filter((seq) => !listed.has(seq));
  if (!old.length) return;
  for (const seq of old) seenMentions.delete(seq);
  saveSeenMentions(window.localStorage, seenMentions);
}

/** Whether a message is in front of the reader: half of it, or half of the pane, is in view and nothing covers it. */
const isMessageOnScreen = (seq) => ['viewChat', 'threadMessages'].some((id) => {
  const row = $(id).querySelector(`[data-seq="${seq}"]`);
  if (!row) return false;
  const pane = $(id).getBoundingClientRect(), box = row.getBoundingClientRect();
  const top = Math.max(pane.top, box.top), bottom = Math.min(pane.bottom, box.bottom);
  if (bottom <= top || bottom - top < Math.min(pane.height, box.height) / 2) return false;
  return row.contains(document.elementFromPoint(box.left + box.width / 4, (top + bottom) / 2));
});

/** A mention leaves the inbox without a click once its message was on screen, or was opened from the inbox. */
function clearSeenMentions(openedSeq = 0) {
  if (openedSeq) addSeenMention(openedSeq);
  const inbox = state.needsYou;
  if (!inbox?.unread_mentions?.length) return;
  const looking = !document.hidden && document.hasFocus() && !document.querySelector('dialog[open]');
  const readNow = new Map(), unseenRooms = new Set();
  const left = [...inbox.unread_mentions].sort((a, b) => a.seq - b.seq).filter(({ seq, channel }) => {
    if (seq <= (mentionsReadTo.get(channel) || 0)) return false;
    if (looking && isMessageOnScreen(seq)) addSeenMention(seq);
    if (!seenMentions.has(seq)) return Boolean(unseenRooms.add(channel));
    // The hub keeps one read position per room, so it stops before the oldest mention nobody has seen.
    if (!unseenRooms.has(channel)) readNow.set(channel, seq);
    return false;
  });
  if (left.length === inbox.unread_mentions.length) return;
  inbox.counts.blocked -= inbox.unread_mentions.length - left.length;
  inbox.unread_mentions = left;
  for (const [channel, seq] of readNow) {
    mentionsReadTo.set(channel, seq);
    postJson('/api/attention/read', { channel, seq }).catch(() => mentionsReadTo.delete(channel));
  }
  renderNeedsYouPill();
  renderNeedsYouDrawerUI();
}

let seenCheck = null;
/** Looks once scrolling and sliding panels have come to rest, so a message that only passed by does not count. */
function checkSeenMentions() {
  clearTimeout(seenCheck);
  seenCheck = setTimeout(clearSeenMentions, 300);
}

async function loadNeedsYou({ refresh = false } = {}) {
  const teammate = isTeammateSession();
  const wsId = state.workspaceId || 'default';
  const request = ++inboxRequest;
  const current = () => request === inboxRequest && wsId === (state.workspaceId || 'default') && teammate === isTeammateSession();
  try {
    const data = teammate
      ? mentionsOnlyInbox(await api('/api/attention'), channelWorkspaceId)
      : await getNeedsYou({ workspace_id: wsId, refresh });
    if (!current() || !data || typeof data !== 'object') return;
    const [relays, approvals] = await Promise.all([
      Array.isArray(data.pending_relays) ? null : getPendingRelays({ workspace_id: wsId }).catch(() => null),
      Array.isArray(data.computer_approvals) ? null : getComputerApprovals().catch(() => null),
    ]);
    if (!current()) return;
    if (Array.isArray(relays?.relays)) data.pending_relays = relays.relays;
    if (Array.isArray(approvals?.approvals)) data.computer_approvals = approvals.approvals;
    if (Array.isArray(data.pending_relays)) state.pendingRelays = data.pending_relays;
    state.needsYou = data;
    dropOldSeenMentions(data);
    clearSeenMentions();
    renderNeedsYouPill();
    renderNeedsYouDrawerUI();
    renderInlineRelayBannerUI();
  } catch { /* keep previous snapshot */ }
}

function openNeedsYouDrawer() {
  const dlg = $('needsYouDrawer');
  if (!dlg) return;
  if (!dlg.open) dlg.showModal();
  renderNeedsYouPill();
  renderNeedsYouDrawerUI();
  loadNeedsYou({ refresh: true }).catch(() => {});
}

async function openInboxMessage({ seq, channel, workspace }) {
  $('needsYouDrawer')?.close();
  if (workspace && workspace !== state.workspaceId) await selectWorkspace(workspace);
  await jumpToMessageInChannel(Number(seq), channel);
  clearSeenMentions(Number(seq));
}

const markMentionsRead = () => withToast(async () => {
  await postJson('/api/attention/read', {});
  await loadNeedsYou();
}, { errMsg: 'Could not mark mentions as read' });

async function handleApproveRelay(relayId, cardEl = null) {
  const id = String(relayId || '').trim();
  if (!id) return;
  const ta = cardEl?.querySelector?.('[data-relay-edit-input]') || null;
  const editedBody = ta ? ta.value : state.relayDrafts.has(id) ? state.relayDrafts.get(id) : undefined;
  await withNeedsYouBusy(`relay:${id}`, () => withToast(async () => {
    await approveRelay(id, editedBody);
    state.relayDrafts.delete(id);
    await loadNeedsYou();
  }, { okMsg: 'Message approved and sent', errMsg: 'Could not approve the message', duration: 2400 }), { banner: true });
}

async function handleDropRelay(relayId) {
  const id = String(relayId || '').trim();
  if (!id) return;
  await withNeedsYouBusy(`relay:${id}`, () => withToast(async () => {
    await dropRelay(id);
    state.relayDrafts.delete(id);
    await loadNeedsYou();
  }, { okMsg: 'Message dropped', errMsg: 'Could not drop the message', variant: 'info', duration: 2200 }), { banner: true });
}

async function handleNeedsYouToolApproval(id, decision) {
  const apId = String(id || '').trim();
  if (!apId) return;
  const isDeny = decision === 'deny';
  await withNeedsYouBusy(`approval:${apId}`, () => withToast(async () => {
    await postJson(`/api/runner/approvals/${encodeURIComponent(apId)}`, { decision: isDeny ? 'deny' : 'allow', message: '', by: activeActor() });
    await loadNeedsYou();
  }, { okMsg: isDeny ? 'Denied' : 'Allowed once', errMsg: 'Could not answer the request', variant: isDeny ? 'info' : 'success', duration: 2200 }));
}

async function handleResumePausedAgent({ agent, channel = '', seq = '', reason = '' }) {
  const agentId = String(agent || '').trim();
  if (!agentId) return;
  const targetChannel = String(channel || composerChannel() || 'general').trim();
  const seqNum = Number(seq || 0);
  const isHop = reason === 'hop_ceiling' || seqNum > 0;
  await withNeedsYouBusy(`resume:${agentId}`, () => withToast(async () => {
    if (isHop) await resumeHopCeiling({ channel: targetChannel, seq: seqNum, agent: agentId });
    else await postJson(`/api/agents/${encodeURIComponent(agentId)}/wake`, { channel: targetChannel });
    await loadNeedsYou();
  }, { okMsg: `${isHop ? 'Resumed' : 'Woke'} @${agentId} in #${inboxRoomLabel(targetChannel)}`, errMsg: `Could not resume @${agentId}`, duration: 2400 }));
}

async function handleReleaseAgentLeases(agentId, leaseKeysCsv = '') {
  const owner = String(agentId || '').trim();
  if (!owner) return;
  await withNeedsYouBusy(`release-leases:${owner}`, () => withToast(async () => {
    let keys = String(leaseKeysCsv || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!keys.length) {
      const res = await api(`/api/claims?status=active&workspace_id=${wsEnc()}`).catch(() => null);
      keys = (res?.claims || []).filter((c) => String(c.owner || '').toLowerCase() === owner.toLowerCase() && c.scope_key).map((c) => c.scope_key);
    }
    if (!keys.length) { showToast(`No active leases found for @${owner}`, 'info', 2200); return 0; }
    await Promise.all(keys.map((scope_key) => postJson('/api/claims/release', { scope_key, status: 'released' })));
    await Promise.all([loadNeedsYou(), loadClaims(), loadOverview()]);
    return keys.length;
  }, { okMsg: (n) => (n ? `Released ${n} ${n === 1 ? 'lease' : 'leases'} held by @${owner}` : ''), errMsg: 'Could not release agent leases', duration: 2600 }));
}

/** Merges a worktree's commits into the main checkout. `shown` is its row as the user saw it. Returns what went wrong, or ''. */
async function mergeWorktree(id, shown) {
  const res = await api(`/api/worktrees/${encodeURIComponent(id)}/merge`, { method: 'POST', allowConflict: true, body: JSON.stringify({ workspace_id: state.workspaceId || 'default', strategy: 'merge', remove_after: false, expected_head: shown?.head, expected_base: shown?.base_branch }) });
  if (res.status === 409 || res.data?.conflict) return res.data?.error || `"${id}" conflicts with the main checkout, so nothing was merged.`;
  const { branch, base_branch: base, commits, uncommitted: left } = res.data;
  const target = base === 'HEAD' ? 'the main checkout' : base;
  if (!commits) showToast(`Nothing to merge: every commit of ${branch} is already in ${target}.`, 'info', 5500);
  else showToast(`Merged ${branch} into ${target}${left ? `. ${plural(left, 'uncommitted change')} stayed in the worktree.` : ''}`, 'success', left ? 5500 : 3000);
  loadNeedsYou();
  return '';
}

function handlePickCompareWinner(winner, rootSeq, thread = state.threadData) {
  if (!thread || thread.root.seq !== rootSeq) return;
  if (!winner && reviewAnswers(thread).length < 2) return showToast('Refresh to check for available answers.', 'info');
  const fromLibrary = $('threadsDialog').open;
  const sender = activeActor();
  const workspace = state.workspaceId;
  openAnswerReview({
    thread: structuredClone(thread), winner, sender, agents: state.agents, notify: showToast, room: channelLabel(thread.root.channel),
    current: () => workspace === state.workspaceId &&
      (fromLibrary ? $('threadsDialog').open && !isTeammateSession() : state.threadData?.root?.seq === rootSeq) &&
      sender === activeActor(),
  });
}

function bindNeedsYouAndRelayEvents() {
  onClick('needsYouBtn', openNeedsYouDrawer);
  bindDialog('needsYouDrawer', 'closeNeedsYouBtn');
  on(window, 'focus', () => clearSeenMentions());
  for (const id of ['viewChat', 'threadMessages']) on(id, 'scroll', checkSeenMentions, { passive: true });
  // A dialog covers the messages. Its close event does not bubble.
  document.addEventListener('close', checkSeenMentions, true);
  // Another window of this browser showed a mention.
  on(window, 'storage', (e) => {
    if (e.key !== SEEN_MENTIONS_STORAGE_KEY) return;
    for (const seq of loadSeenMentions(window.localStorage)) seenMentions.add(seq);
    clearSeenMentions();
  });
  onClick('refreshNeedsYouBtn', () => loadNeedsYou({ refresh: true }));
  onClick('relayModeBtn', toggleActiveChannelRelayMode);
  const handleRelayInput = (e) => {
    const ta = e.target.closest?.('[data-relay-edit-input]');
    if (!ta) return;
    const id = ta.dataset.relayEditInput;
    state.relayDrafts.set(id, ta.value);
    // The same message is in the room and in the inbox.
    for (const other of document.querySelectorAll(`[data-relay-edit-input="${CSS.escape(id)}"]`)) if (other !== ta) other.value = ta.value;
  };
  on('relayGateBanner', 'input', handleRelayInput);
  on('needsYouBody', 'input', handleRelayInput);
  for (const id of ['relayGateBanner', 'needsYouBody']) on(id, 'focusin', (e) => { inboxFocus = e.target; });

  const relayRoutes = [
    ['[data-approve-relay]', (b) => handleApproveRelay(b.dataset.approveRelay, b.closest('.relay-gate-card'))],
    ['[data-drop-relay]', (b) => handleDropRelay(b.dataset.dropRelay)],
  ];
  delegate('relayGateBanner', 'click', relayRoutes);
  delegate('needsYouBody', 'click', [
    ...relayRoutes,
    ['[data-computer-approve]', (b) => handleDecideComputerApproval(b.dataset.computerApprove, 'approve')],
    ['[data-computer-deny]', (b) => handleDecideComputerApproval(b.dataset.computerDeny, 'deny')],
    ['[data-computer-killswitch]', () => handleToggleComputerUse(false)],
    ['[data-ny-approve-tool], [data-ny-deny-tool]', (b) => handleNeedsYouToolApproval(b.dataset.nyApproveTool || b.dataset.nyDenyTool, b.dataset.decision || (b.dataset.nyDenyTool ? 'deny' : 'allow'))],
    ['[data-ny-open-approval]', (b) => { $('needsYouDrawer').close(); jumpToApprovalById(b.dataset.nyOpenApproval); }],
    ['[data-resume-hop]', (b) => handleResumePausedAgent({ agent: b.dataset.resumeHop, channel: b.dataset.resumeChannel || '', seq: b.dataset.resumeSeq || '', reason: b.dataset.resumeReason || '' })],
    ['[data-release-agent-leases]', (b) => handleReleaseAgentLeases(b.dataset.releaseAgentLeases, b.dataset.leaseKeys || '')],
    ['[data-reveal-blind]', async (b) => { await revealBlindRound(b.dataset.revealBlind, b); await loadNeedsYou(); }],
    ['[data-renew-claim]', (b) => renewClaimLease(b.dataset.renewClaim, b)],
    ['[data-ny-release-claim]', (b) => moveClaimStatus(b.dataset.nyReleaseClaim, 'released')],
    ['[data-open-wt-diff]', (b) => { $('needsYouDrawer').close(); showGitChanges(b.dataset.openWtDiff); }],
    ['[data-config-agent]', (b) => { $('needsYouDrawer').close(); openAgentsModal(b.dataset.configAgent); }],
    ['[data-open-usage]', openUsageDialog],
    ['[data-ny-open-message]', (b) => openInboxMessage({ seq: b.dataset.nyOpenMessage, channel: b.dataset.channel, workspace: b.dataset.workspace })],
    ['[data-ny-mark-read]', markMentionsRead],
  ]);
}

function syncInspectorPill() {
  const count = state.mcpTraces.length;
  setText('inspectorCountPill', String(count));
  setHidden('inspectorCountPill', count === 0);
}

function renderInspector() {
  const body = $('inspectorBody');
  if (!body) return;
  preserveFocus(body, '[data-trace-query]', () => {
    body.innerHTML = renderMcpInspector(state.mcpTraces, state.mcpTraceFilter);
  });
}

async function loadMcpTraces() {
  if (isTeammateSession()) return;
  try {
    const data = await api('/api/mcp/traces?limit=200');
    if (Array.isArray(data?.traces)) {
      state.mcpTraces = data.traces.slice(-500);
      syncInspectorPill();
      if ($('inspectorDialog')?.open) renderInspector();
    }
  } catch { /* optional */ }
}

function openInspectorDialog() {
  const dlg = $('inspectorDialog');
  if (isTeammateSession() || !dlg) return;
  syncLatestSeqDisplays();
  renderInspector();
  if (!dlg.open) dlg.showModal();
  loadMcpTraces();
}

function toggleInspectorDialog() {
  const dlg = $('inspectorDialog');
  if (state.uiMode === 'simple' || !dlg) return;
  if (dlg.open) dlg.close(); else openInspectorDialog();
}

function renderRadar() {
  const container = $('viewRadar');
  if (state.view !== 'radar' || !container) return;
  container.innerHTML = renderSwarmGraph({ ...state, managed: managedAgentStates(), claims: state.boardClaims.length ? state.boardClaims : state.claims });
  bindSwarmGraphEvents(container, {
    onSelectAgent: (id) => { state.radarFilterAgent = id || 'all'; },
    onInspectAgent: (id) => { if (id && state.agents.some((a) => a.id === id)) openKitchenInspector(id); },
    onMentionAgent: (id) => {
      if (!id) return;
      switchView('chat');
      const box = $('msgInput');
      box.value = `${box.value}${box.value && !/\s$/.test(box.value) ? ' ' : ''}@${id} `;
      syncComposerRows(box, 2, 8);
      persistCurrentDraft();
      updateNotifyBar();
      renderKitchenBarUI();
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    },
    onConnect: openConnectDialog,
    onJumpSeq: (seq, ch) => jumpToMessageInChannel(seq, ch || null),
  });
}

async function loadRadarData() {
  try {
    const workspace = state.workspaceId;
    const wsQs = encodeURIComponent(workspace || 'default');
    const [claimsRes, msgsRes] = await Promise.all([api(`/api/claims?status=all&workspace_id=${wsQs}`), api(`/api/messages?limit=60&mark_read=false&workspace_id=${wsQs}`)]);
    if (workspace !== state.workspaceId) return;
    state.boardClaims = claimsRes.claims || [];
    state.boardMessages = msgsRes.messages || [];
  } catch { /* keep snapshot */ }
  renderRadar();
}

function openPlaybooksDialog() {
  const dlg = $('playbooksDialog');
  const body = $('playbooksModalBody');
  if (!dlg || !body) return;
  patchHtml(body, renderPlaybookCards({ mode: state.uiMode }));
  if (!dlg.open) dlg.showModal();
}

function launchPlaybook(playbookId) {
  const pb = [...EVERYDAY_STARTERS, ...PLAYBOOK_TEMPLATES].find((p) => p.id === playbookId);
  if (!pb) return;
  $('playbooksDialog')?.close();
  switchView('chat');
  const box = $('msgInput');
  box.value = pb.prompt;
  if ($('kindSelect') && pb.kind) $('kindSelect').value = pb.kind;
  if ($('subjectInput')) $('subjectInput').value = pb.subject || '';
  if (state.uiMode === 'full' && (pb.subject || (pb.kind && pb.kind !== 'chat'))) setComposerOptionsOpen(true);
  syncComposerRows(box, 2, 8);
  persistCurrentDraft();
  updateNotifyBar();
  renderKitchenBarUI();
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
  showToast(`“${pb.title}” is in the message box`, 'success', 2400);
}

function renderDiffChipsBar() {
  const bar = $('diffChipsBar');
  if (!bar) return;
  if (!state.diffChips.length) { patchHtml(bar, ''); return bar.classList.add('hidden'); }
  const chipsHtml = state.diffChips.map((chip) => {
    const ref = `${chip.file}:L${chip.line}`;
    const note = chip.comment ? `<span class="diff-chip-comment" title="${escHtml(chip.comment)}">${escHtml(chip.comment)}</span>` : '';
    return `<span class="diff-chip"><button type="button" class="diff-chip-ref" data-open-file="${escHtml(ref)}" title="Open ${escHtml(ref)} in editor">${escHtml(ref)}</button>${note}<button type="button" class="diff-chip-remove" data-remove-diff-chip="${escHtml(chip.id)}" aria-label="Remove ${escHtml(ref)} review chip">&times;</button></span>`;
  }).join('');
  patchHtml(bar, `<span class="diff-chips-head">Code comments</span><div class="diff-chips-list">${chipsHtml}</div>${state.diffChips.length > 1 ? '<button type="button" class="btn-secondary btn-xs" data-clear-diff-chips="1">Clear</button>' : ''}`);
  bar.classList.remove('hidden');
}

function attachDiffChip({ file, line, lineText = '', comment = '' } = {}) {
  if (!file || !(Number(line) > 0)) return;
  const chip = { id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, file: String(file), line: Number(line), lineText: String(lineText || '').trim(), comment: String(comment || '').trim() };
  state.diffChips.push(chip);
  renderDiffChipsBar();
  showToast(`Added ${chip.file}:L${chip.line} to your message`, 'success', 2400);
}

async function openFileInEditor(fileSpec) {
  const raw = String(fileSpec || '').trim();
  if (!raw) return;
  const m = /^(.*?):(?:L)?(\d+)(?::\d+)?$/i.exec(raw);
  const file = m?.[1] || raw;
  const line = m ? Number(m[2]) : null;
  try {
    const res = await postJson('/api/open-file', { file, path: file, ...(line ? { line } : {}), workspace_id: state.workspaceId || 'default' });
    showToast(`Opened ${file}${line ? `:${line}` : ''}${res?.editor ? ` in ${res.editor}` : ''}`, 'success', 2200);
  } catch {
    await copyToClipboard(raw, `Copied ${raw}`);
  }
}

async function decideProposal(seq, decision, note = '', cardEl = null) {
  const numSeq = Number(seq);
  if (!(numSeq > 0) || !decision) return;
  const buttons = cardEl ? [...cardEl.querySelectorAll('[data-decide-seq]')] : [];
  buttons.forEach((b) => { b.disabled = true; });
  try {
    const res = await postJson(`/api/messages/${numSeq}/decide`, { decision, note: String(note || '').trim(), agent: activeActor() });
    if (res?.message) {
      const idx = state.messages.findIndex((m) => m.seq === numSeq);
      if (idx !== -1) state.messages[idx] = res.message;
      const bIdx = state.boardMessages.findIndex((m) => m.seq === numSeq);
      if (bIdx !== -1) state.boardMessages[bIdx] = res.message;
      patchMessageInFeed(res.message);
      if (state.view === 'radar') renderRadar();
      if (state.view === 'board') renderBoard();
      if (state.threadSeq && (state.threadSeq === numSeq || state.threadData?.replies?.some((r) => r.seq === numSeq))) openThread(state.threadSeq, { refresh: true });
    }
    playCue('done');
    showToast(`Proposal #${numSeq} ${String(decision).replace(/_/g, ' ')}`, 'success', 2600);
    loadNeedsYou();
  } catch (err) {
    showToast(err.message, 'error');
    buttons.forEach((b) => { if (b.isConnected) b.disabled = false; });
  }
}

function clearRevealedSecrets(secretName = null) {
  if (secretName != null) {
    clearTimeout(state.revealedSecrets.get(secretName)?.timerId);
    state.revealedSecrets.delete(secretName);
    return;
  }
  for (const entry of state.revealedSecrets.values()) clearTimeout(entry?.timerId);
  state.revealedSecrets.clear();
}

function syncLedgerTabUi() {
  const tab = state.ledgerTab || 'findings';
  document.querySelectorAll('[data-ledger-tab]').forEach((btn) => {
    const active = btn.dataset.ledgerTab === tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  // With nothing saved yet there is nothing to filter.
  const filtered = state.search.trim() || document.querySelector('#ledgerFindingsFilters select option:checked:not([value="all"])');
  setHidden('ledgerFindingsFilters', tab !== 'findings' || (!state.findings.length && !filtered));
  setHidden('toggleFindingFormBtn', tab !== 'findings');
  setHidden('ledgerAddMemoryBtn', tab !== 'memory');
  setHidden('ledgerAddSecretBtn', tab !== 'secrets');
  if (tab !== 'findings') setHidden('newFindingForm', true);
  if (tab !== 'secrets') { setHidden('newSecretForm', true); clearRevealedSecrets(); }
  setText('ledgerFindingsBadge', String(state.findings.length));
  setText('ledgerMemoryBadge', String(state.ledgerMemory.length));
  setText('ledgerHandoffsBadge', String(state.ledgerHandoffs.length));
  setText('ledgerSecretsBadge', String(state.ledgerSecrets.length));
}

function setLedgerTab(tab) {
  state.ledgerTab = ['findings', 'memory', 'handoffs', 'secrets'].includes(tab) ? tab : 'findings';
  syncLedgerTabUi();
  ({ findings: renderFindings, memory: loadLedgerMemory, secrets: loadLedgerSecrets, handoffs: loadLedgerHandoffs })[state.ledgerTab]();
}

function renderFindings() {
  syncLedgerTabUi();
  const tab = state.ledgerTab || 'findings';
  if (tab === 'memory') {
    return patchHtml('findingsList', renderLedgerMemoryList(state.ledgerMemory));
  }
  if (tab === 'handoffs') {
    return patchHtml('findingsList', renderLedgerHandoffsList(state.ledgerHandoffs, state));
  }
  if (tab === 'secrets') {
    const q = state.search.trim().toLowerCase();
    const visible = q ? state.ledgerSecrets.filter((s) => `${s.name || ''} ${s.description || ''} ${(s.allowed_agents || []).join(' ')}`.toLowerCase().includes(q)) : state.ledgerSecrets;
    return patchHtml('findingsList', renderLedgerSecretsList(visible, { revealed: state.revealedSecrets }));
  }
  patchHtml('findingsList', renderFindingsList(state.findings, state.publicConfig.labels, { uiMode: state.uiMode, ...viewerRights() }));
}

// ---------- v3.0 Resizable Panel, Split View, Git Diff, Terminal, Prompt Queue, Automations & Turn Actions ----------

const isCompareThreadWide = () => Boolean(state.threadData && getCompareTargets(state.threadData.root).length >= 2 && state.threadCompareMode !== 'linear');

function applyRightPanelWidth({ expand = false, customWidth = null } = {}) {
  const shell = $('appShell');
  if (!shell) return;
  const isWide = Boolean(expand || state.diffOpen || isCompareThreadWide());
  shell.classList.toggle('right-is-wide', isWide);
  if (window.innerWidth <= 1120) return document.documentElement.style.removeProperty('--right-w');
  const maxAllowed = Math.max(360, Math.min(820, window.innerWidth - ($('leftSidebar')?.offsetWidth || 0) - 420));
  const px = customWidth != null
    ? Math.max(260, Math.min(maxAllowed, Math.round(customWidth)))
    : isWide ? Math.min(maxAllowed, Math.max(state.rightPanelWidth, 680)) : Math.max(260, Math.min(maxAllowed, state.rightPanelWidth));
  document.documentElement.style.setProperty('--right-w', `${px}px`);
}

function initRightPanelSplitter() {
  const handle = $('rightSplitter');
  if (!handle) return;
  applyRightPanelWidth();
  let dragging = false, startX = 0, startW = 296;
  on(handle, 'pointerdown', (e) => {
    if (window.innerWidth <= 1120) return;
    dragging = true;
    startX = e.clientX;
    startW = $('rightPanel')?.getBoundingClientRect().width || state.rightPanelWidth || 296;
    handle.setPointerCapture?.(e.pointerId);
    handle.classList.add('is-dragging');
    document.body.classList.add('is-resizing-panel');
    e.preventDefault();
  });
  on(handle, 'pointermove', (e) => { if (dragging) applyRightPanelWidth({ customWidth: startW + (startX - e.clientX) }); });
  const endDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove('is-dragging');
    document.body.classList.remove('is-resizing-panel');
    try { handle.releasePointerCapture?.(e.pointerId); } catch { /* ignore */ }
    const w = $('rightPanel')?.getBoundingClientRect().width;
    if (w && !state.diffOpen && !isCompareThreadWide()) state.rightPanelWidth = saveRightPanelWidth(window.localStorage, w);
  };
  on(handle, 'pointerup', endDrag);
  on(handle, 'pointercancel', endDrag);
  on(handle, 'dblclick', () => { state.rightPanelWidth = saveRightPanelWidth(window.localStorage, 296); applyRightPanelWidth(); });
  on(handle, 'keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    state.rightPanelWidth = saveRightPanelWidth(window.localStorage, state.rightPanelWidth + (e.key === 'ArrowLeft' ? 24 : -24));
    applyRightPanelWidth({ customWidth: state.rightPanelWidth });
  });
}

function recomputeChannelAttention() {
  const next = Object.create(null);
  const rank = { approval: 4, error: 3, running: 2, done: 1 };
  const setStatus = (ch, st) => { if (ch && ch !== 'all' && (!next[ch] || rank[st] > rank[next[ch]])) next[ch] = st; };
  const snap = runnerSnapshot();
  for (const ap of snap.approvals || []) setStatus((snap.live || []).find((r) => r.run_id === ap.run_id)?.channel || ap.channel, 'approval');
  for (const r of snap.live || []) setStatus(r.channel, r.status === 'awaiting_approval' ? 'approval' : 'running');
  for (const prop of state.needsYou?.pending_proposals || []) setStatus(prop.channel, 'approval');
  for (const a of snap.agents || []) if (a.state?.budget_paused || a.state?.status === 'budget_paused' || a.state?.status === 'error') setStatus(composerChannel(), 'error');
  for (const [ch, count] of Object.entries(state.unreadByChannel || {})) if (Number(count) > 0 && ch !== state.channel) setStatus(ch, 'done');
  state.channelAttention = next;
}

function jumpToNextBlocked() {
  const target = getNextBlockedTarget(state.lastBlockedId);
  if (target) {
    state.lastBlockedId = target.id;
    if (target.kind === 'approval') { jumpToApprovalById(target.id); return true; }
    if (target.channel) { selectChannel(target.channel); switchView('chat'); return true; }
  }
  const p = state.needsYou?.pending_proposals?.[0];
  if (p) { state.lastBlockedId = `prop:${p.seq}`; openInboxMessage({ seq: p.seq, channel: p.channel, workspace: p.workspace_id }); return true; }
  showToast('No waiting approvals or blocked agents right now.', 'info', 2200);
  return false;
}

const activeGitRepo = () => (typeof state.diffSelectedRepo === 'string' ? state.diffSelectedRepo.trim() : '');
const gitScopeBody = (extra = {}) => ({ channel: composerChannel(), workspace: state.workspaceId, repo: activeGitRepo() || undefined, ...extra });

function activeGitQueryParams(extra = {}) {
  const qs = new URLSearchParams();
  const ch = composerChannel();
  if (ch && ch !== 'all') qs.set('channel', ch);
  if (state.workspaceId) qs.set('workspace', state.workspaceId);
  const repo = extra.repo !== undefined ? extra.repo : activeGitRepo();
  if (repo != null && String(repo).trim() !== '') qs.set('repo', String(repo).trim());
  for (const [k, v] of Object.entries(extra)) if (k !== 'repo' && v != null && v !== '') qs.set(k, String(v));
  return qs;
}

async function loadWorkspaceRepos() {
  if (state.uiMode === 'simple' || isTeammateSession()) { state.workspaceRepos = []; state.diffSelectedRepo = ''; return []; }
  const workspace = state.workspaceId;
  const current = () => workspace === state.workspaceId && state.uiMode !== 'simple' && !isTeammateSession();
  try {
    const res = await getWorkspaceRepos({ workspace });
    if (!current()) return [];
    const repos = Array.isArray(res?.repos) ? res.repos : [];
    state.workspaceRepos = repos;
    if (repos.length > 1) {
      const repoVal = (r) => String(r?.relPath ?? r?.id ?? r?.name ?? '').trim();
      if (!repos.some((r) => repoVal(r) === state.diffSelectedRepo)) state.diffSelectedRepo = repoVal(repos.find((r) => r?.isRoot) || repos[0]);
    } else state.diffSelectedRepo = '';
  } catch {
    if (!current()) return [];
    state.workspaceRepos = [];
  }
  renderWorkspaceGitBar();
  return state.workspaceRepos;
}

async function loadProjectConfig() {
  if (state.uiMode === 'simple' || isTeammateSession()) { state.projectConfig = null; return null; }
  try {
    const res = await getProjectConfig({ workspace: state.workspaceId });
    state.projectConfig = res && typeof res === 'object' ? res : { ok: false, found: false, scripts: [] };
  } catch {
    state.projectConfig = { ok: false, found: false, scripts: [] };
  }
  if (state.diffOpen || state.splitMode === 'diff') renderDiffDrawerUI();
  if (state.terminalOpen || state.splitMode === 'terminal') renderTerminalDrawerUI();
  return state.projectConfig;
}

async function handleProjectScriptClick(e) {
  const previewBtn = e.target.closest('[data-open-preview-url]');
  if (previewBtn) {
    const url = !isTeammateSession() ? String(previewBtn.dataset.openPreviewUrl || '').trim() : '';
    if (url) { await openBrowserDrawer(); await openBrowserUrl(url); }
    return true;
  }
  const scriptBtn = e.target.closest('[data-run-project-script]');
  if (scriptBtn) {
    const cmd = !isTeammateSession() ? String(scriptBtn.dataset.runProjectScript || '').trim() : '';
    if (cmd) {
      if (!state.terminalOpen && state.splitMode !== 'terminal') await openTerminalDrawer();
      await runTerminalCommand(cmd, String(scriptBtn.dataset.projectScriptName || '').trim() || cmd.slice(0, 40));
      const previewUrl = String(scriptBtn.dataset.projectScriptPreview || '').trim();
      if (scriptBtn.dataset.projectScriptAutoPreview === '1' && previewUrl) { await openBrowserDrawer(); await openBrowserUrl(previewUrl); }
    }
    return true;
  }
  const initBtn = e.target.closest('[data-init-project-config]');
  if (initBtn) {
    if (!isTeammateSession()) {
      await withBtnBusy(initBtn, null, () => withToast(async () => {
        const res = await initProjectConfig({ workspace: state.workspaceId });
        if (res?.config && typeof res.config === 'object') state.projectConfig = { ...res.config, ok: true, found: true, source: res.path || 'agent-hub.json' };
        else await loadProjectConfig();
        if (state.diffOpen || state.splitMode === 'diff') renderDiffDrawerUI();
        if (state.terminalOpen || state.splitMode === 'terminal') renderTerminalDrawerUI();
        return res;
      }, { okMsg: (r) => (r?.created === false ? 'agent-hub.json already exists' : 'Created agent-hub.json'), errMsg: 'Could not create agent-hub.json', duration: 2800 }));
    }
    return true;
  }
  return false;
}

function renderWorkspaceGitBar() {
  const st = state.gitStatus;
  const isGit = Boolean(st?.isGit) || state.workspaceRepos.length > 1;
  const isSimple = state.uiMode === 'simple';
  const dirty = Number(st?.totals?.files ?? (st?.files || []).length ?? 0);
  const bar = $('workspaceGitBar');
  if (bar) {
    if (!isGit || isSimple) { bar.classList.add('hidden'); patchHtml(bar, ''); }
    else {
      const branch = st?.branch || (state.workspaceRepos.length > 1 ? `${state.workspaceRepos.length} repos` : 'HEAD');
      const dirtyHtml = dirty > 0
        ? `<span class="ws-git-dirty" title="${dirty} changed ${dirty === 1 ? 'file' : 'files'}"><span class="ws-git-dot" aria-hidden="true"></span>${dirty}</span>`
        : '<span class="ws-git-clean mono-meta">clean</span>';
      patchHtml(bar, `<button type="button" class="ws-git-pill" data-open-diff-drawer="1" title="Open Git Diff &amp; PR drawer (Ctrl+Shift+D)">${iconSvg('gitBranch')}<span class="ws-git-branch">${escHtml(branch)}</span>${dirtyHtml}</button>`);
      bar.classList.remove('hidden');
    }
  }
  if ($('diffToggleBtn')) {
    $('diffToggleBtn').classList.toggle('hidden', !isGit || isSimple);
    $('diffToggleBtn').classList.toggle('active-toggle', state.diffOpen || state.splitMode === 'diff');
  }
  setText('diffCountPill', dirty > 0 ? String(dirty) : '');
  setHidden('diffCountPill', !isGit || dirty === 0);
}

async function loadGitStatus() {
  if (state.uiMode === 'simple' || isTeammateSession()) { state.gitStatus = null; renderWorkspaceGitBar(); return null; }
  const scope = activeGitQueryParams().toString();
  try {
    const ch = composerChannel();
    const res = await getGitStatus({ channel: ch && ch !== 'all' ? ch : undefined, workspace: state.workspaceId || undefined, repo: activeGitRepo() || undefined });
    if (scope !== activeGitQueryParams().toString()) return null;
    state.gitStatus = res;
    const wt = res?.channel_worktree || res?.worktree || null;
    if (ch) { if (wt) state.channelWorktrees[ch] = wt; else delete state.channelWorktrees[ch]; }
  } catch {
    if (scope !== activeGitQueryParams().toString()) return null;
    state.gitStatus = { isGit: false };
  }
  renderWorkspaceGitBar();
  resetHtmlCache('kitchenBar');
  renderKitchenBarUI();
  return state.gitStatus;
}

function eligibleManagedAgents(channel) {
  const channelRoster = activeChannelRoster(channel);
  return Object.values(managedAgentStates()).filter(({ config: c, state: s }) =>
    c.enabled && !c.noChannels && (!c.channels?.length || c.channels.includes(channel)) &&
    !s?.auth_paused && !s?.budget_paused &&
    isAgentInChannelRoom(c.id, { channelRoster, channel, role: c.role, reachability: state.reachability }));
}

function availableGitHubAgents() {
  const defaultHuman = String(state.publicConfig.defaultHuman || 'human').toLowerCase();
  const channel = composerChannel();
  const channelRoster = activeChannelRoster(channel);
  const managed = managedAgentStates();
  const regIds = (state.agents || [])
    .filter((a) => a?.id && !managed[a.id] && a.id !== 'system' && String(a.id).toLowerCase() !== defaultHuman && !a.metadata?.removed_at && !a.metadata?.retired_at &&
      isAgentInChannelRoom(a.id, { channelRoster, channel, agent: a, reachability: state.reachability }))
    .map((a) => a.id);
  return [...new Set([...eligibleManagedAgents(channel).map(({ config }) => config.id), ...regIds])];
}

const prDraftKey = () => JSON.stringify([state.workspaceId, composerChannel(), activeGitRepo(), state.gitStatus?.branch]);

async function loadGitHubDrawerData(opts) {
  const unavailable = (err) => ({ ok: false, available: false, error: err?.message });
  return Promise.all([getGitHubIssues(opts).catch(unavailable), getGitHubPrs(opts).catch(unavailable)]);
}

function renderDiffDrawerUI() {
  const ghAgents = availableGitHubAgents();
  if (!state.githubSelectedAgent || !ghAgents.includes(state.githubSelectedAgent)) state.githubSelectedAgent = ghAgents[0] || '';
  if (!ghAgents.includes(state.githubCompareAgent) || state.githubCompareAgent === state.githubSelectedAgent) {
    state.githubCompareAgent = ghAgents.find((a) => a !== state.githubSelectedAgent) || '';
  }
  const html = renderDiffDrawer({
    status: state.gitStatus, diffData: state.gitDiff, branches: state.gitBranches, checkpoints: state.gitCheckpoints,
    prStatus: state.gitPr, repos: isTeammateSession() ? [] : state.workspaceRepos, selectedRepo: state.diffSelectedRepo,
    projectConfig: isTeammateSession() ? null : state.projectConfig, scope: state.diffScope, viewMode: state.diffViewMode,
    selectedFile: state.diffSelectedFile, fileFilter: state.diffFileFilter, selectedCheckpoint: state.diffSelectedCheckpoint, turnEnd: state.diffTurnEnd,
    commitMessage: state.diffCommitMsg, prFormOpen: state.diffPrDrafts.has(prDraftKey()), prDraft: state.diffPrDrafts.get(prDraftKey()),
    loading: state.diffLoading, busyAction: state.diffBusy, error: state.diffError, diffChips: state.diffChips,
    githubIssues: state.githubIssues, githubPrs: state.githubPrs, githubLoading: state.githubLoading, githubError: state.githubError,
    githubAgents: ghAgents, githubSelectedAgent: state.githubSelectedAgent, githubCompareAgent: state.githubCompareAgent,
  });
  for (const container of [state.diffOpen ? $('diffBody') : null, state.splitMode === 'diff' ? $('splitPaneBody') : null].filter(Boolean)) {
    // A line comment belongs to the folder it was typed for.
    const folder = JSON.stringify([state.workspaceId, composerChannel(), activeGitRepo()]);
    if (container.dataset.diffFolder !== folder) container.querySelector('[data-diff-popover]')?.remove();
    container.dataset.diffFolder = folder;
    keepTyping(container, () => { container.innerHTML = html; });
  }
  if ($('diffSub') && state.gitStatus?.isGit) {
    if (state.diffScope === 'github') {
      const iCount = Array.isArray(state.githubIssues?.issues) ? state.githubIssues.issues.length : 0;
      const pCount = Array.isArray(state.githubPrs?.prs) ? state.githubPrs.prs.length : 0;
      setText('diffSub', `${state.gitStatus.branch || 'HEAD'} · ${iCount} ${iCount === 1 ? 'issue' : 'issues'} · ${pCount} ${pCount === 1 ? 'PR' : 'PRs'}`);
    } else {
      const total = Number(state.gitStatus.totals?.files ?? (state.gitStatus.files || []).length ?? 0);
      setText('diffSub', `${state.gitStatus.branch || 'HEAD'} · ${total} changed ${total === 1 ? 'file' : 'files'}`);
    }
  }
}

let diffRevision = 0;
async function refreshDiffDrawer({ loadAux = false } = {}) {
  const revision = ++diffRevision;
  const scope = state.diffScope, github = scope === 'github', workspace = state.workspaceId, channel = composerChannel();
  const current = () => revision === diffRevision && scope === state.diffScope && workspace === state.workspaceId && channel === composerChannel();
  state.diffLoading = true;
  state.githubLoading = github;
  state.diffError = state.githubError = '';
  renderDiffDrawerUI();
  try {
    if (!isTeammateSession() && (loadAux || !state.workspaceRepos.length)) await loadWorkspaceRepos();
    if (!current()) return;
    const opts = { channel: channel && channel !== 'all' ? channel : undefined, workspace: workspace || undefined, repo: activeGitRepo() || undefined };
    const query = activeGitQueryParams().toString();
    const jobs = [loadGitStatus()];
    if (!isTeammateSession() && (loadAux || state.projectConfig === null)) jobs.push(loadProjectConfig().catch(() => {}));
    if (loadAux || !state.gitBranches || github) {
      jobs.push(api(`/api/git/branches?${query}`).then((r) => { if (current()) state.gitBranches = r; }).catch(() => {}));
      jobs.push(api(`/api/git/pr?${query}`).then((r) => { if (current()) state.gitPr = r; }).catch(() => { if (current()) state.gitPr = null; }));
    }
    if (github) {
      jobs.push(loadGitHubDrawerData(opts).then(([issues, prs]) => {
        if (!current()) return;
        state.githubIssues = issues;
        state.githubPrs = prs;
        if (issues.error && prs.error && issues.available !== false && prs.available !== false) state.githubError = issues.error;
      }));
    } else {
      if (loadAux || scope === 'checkpoint') {
        const cpJob = api(`/api/git/checkpoints?${query}`).then((r) => {
          if (!current()) return;
          state.gitCheckpoints = Array.isArray(r?.checkpoints) ? r.checkpoints : [];
          if (!state.diffTurnEnd && !state.gitCheckpoints.some((c) => c.ref === state.diffSelectedCheckpoint)) state.diffSelectedCheckpoint = state.gitCheckpoints[0]?.ref || '';
        }).catch(() => {});
        if (scope === 'checkpoint') await cpJob; else jobs.push(cpJob);
      }
      if (!current()) return;
      if (scope === 'checkpoint' && !state.diffSelectedCheckpoint) state.gitDiff = { ok: true, scope, files: [], diff: '' };
      else {
        // The file list of these two comes with the diff, so they are always read whole. The checkpoints of a worktree room are in its worktree.
        const range = scope === 'checkpoint' ? { repo: state.channelWorktrees[channel] ? undefined : opts.repo, from: state.diffSelectedCheckpoint, to: state.diffTurnEnd || undefined } : scope === 'branch' ? {} : { file: state.diffSelectedFile || undefined };
        jobs.push(getGitDiff({ ...opts, scope, ...range }).then(async (r) => {
          if (range.file && !r.files?.length) await jobs[0];
          if (!current()) return;
          // The chosen file has left this tab, for example because it was staged. The next one is shown then.
          if (range.file && !r.files?.length && !filesInScope(scope, state.gitStatus?.files || []).some((f) => f.path === range.file)) {
            state.diffSelectedFile = '';
            r = await getGitDiff({ ...opts, scope });
          }
          if (current()) state.gitDiff = r;
        }));
      }
    }
    await Promise.all(jobs);
  } catch (err) {
    if (current()) state.diffError = err.message || 'Could not load git diff';
  } finally {
    if (revision === diffRevision) { state.diffLoading = state.githubLoading = false; renderDiffDrawerUI(); }
  }
}

/** The open browser hides the split pane in all but the widest windows (see app.css). */
function uncoverSplitPane() {
  if (!state.browser.open || window.innerWidth <= 1120 || window.innerWidth > 1720) return false;
  closeBrowserDrawer();
  if (state.view !== 'chat') switchView('chat');
  return true;
}

async function openDiffDrawer({ scope = null, file = '', fromRef = '', toRef = '' } = {}) {
  if (state.uiMode === 'simple') return;
  if (scope) Object.assign(state, { diffScope: scope, diffSelectedFile: file, diffFileFilter: '', diffTurnEnd: toRef, gitDiff: null });
  if (fromRef) state.diffSelectedCheckpoint = fromRef;
  if (state.splitMode === 'diff') { uncoverSplitPane(); return refreshDiffDrawer({ loadAux: true }); }
  rememberOpener('diff');
  state.diffOpen = true;
  state.inspectedAgentId = null;
  if (state.threadData) closeThread();
  if (state.browser.open) closeBrowserDrawer();
  for (const id of ['rosterMode', 'threadMode', 'kitchenMode']) setHidden(id, true);
  setHidden('diffMode', false);
  applyRightPanelWidth({ expand: true });
  renderWorkspaceGitBar();
  if (window.innerWidth <= 1120) openRightDrawer();
  focusPanel($('closeDiffBtn'));
  await refreshDiffDrawer({ loadAux: true });
}

function closeDiffDrawer() {
  state.diffOpen = false;
  setHidden('diffMode', true);
  if (!state.threadData && !state.inspectedAgentId) setHidden('rosterMode', false);
  applyRightPanelWidth();
  renderWorkspaceGitBar();
  returnFocus(panelOpeners.diff, $('diffToggleBtn'));
}

async function withDiffBusy(tag, fn) {
  state.diffBusy = tag;
  renderDiffDrawerUI();
  try {
    return await fn();
  } finally {
    state.diffBusy = '';
    renderDiffDrawerUI();
  }
}

function bindDiffContainerEvents(container) {
  if (!container) return;
  const gitAction = (endpoint, extra, { busy = '', okMsg = '', aux = false } = {}) => {
    const run = () => withToast(async () => {
      await postJson(`/api/git/${endpoint}`, gitScopeBody(extra));
      await refreshDiffDrawer(aux ? { loadAux: true } : undefined);
    }, { okMsg });
    return busy ? withDiffBusy(busy, run) : run();
  };
  on(container, 'input', (e) => {
    const prForm = e.target.closest('[data-diff-pr-form]');
    if (prForm) {
      const draft = state.diffPrDrafts.get(prDraftKey());
      if (draft) {
        const f = prForm.elements;
        Object.assign(draft, { title: f.title.value, body: f.body.value, base: f.base.value, draft: f.draft.checked });
      }
      return;
    }
    const filter = e.target.closest('[data-diff-filter]');
    if (filter) { state.diffFileFilter = filter.value; return renderDiffDrawerUI(); }
    const msgInp = e.target.closest('[data-diff-commit-form] input[name="message"]');
    if (msgInp) state.diffCommitMsg = msgInp.value;
  });
  delegate(container, 'change', [
    ['#diffRepoSelect, [data-diff-repo-select]', async (sel) => {
      Object.assign(state, { diffSelectedRepo: sel.value, diffSelectedFile: '', diffScope: state.diffTurnEnd ? 'all' : state.diffScope, diffTurnEnd: '', gitStatus: null, gitDiff: null, githubIssues: null, githubPrs: null, gitBranches: null, gitPr: null });
      await refreshDiffDrawer({ loadAux: true });
    }],
    ['[data-diff-branch-select]', async (sel) => {
      await withToast(() => postJson('/api/git/checkout', gitScopeBody({ branch: sel.value })), { okMsg: `Switched branch to ${sel.value}` });
      await refreshDiffDrawer({ loadAux: true });
    }],
    ['[data-diff-checkpoint-select]', (sel) => { state.diffSelectedCheckpoint = sel.value; state.diffTurnEnd = ''; return refreshDiffDrawer(); }],
    ['[data-gh-agent-select]', (sel) => { state.githubSelectedAgent = sel.value; renderDiffDrawerUI(); }],
    ['[data-gh-compare-agent-select]', (sel) => { state.githubCompareAgent = sel.value; renderDiffDrawerUI(); }],
  ]);
  delegate(container, 'submit', [
    ['[data-diff-commit-form]', async (form, e) => {
      e.preventDefault();
      const message = form.querySelector('input[name="message"]')?.value?.trim() || '';
      if (!message) return showToast('Enter a commit message first.', 'info');
      const hasStaged = (state.gitStatus?.files || []).some((f) => f.staged);
      await withDiffBusy('commit', () => withToast(async () => {
        await postJson('/api/git/commit', gitScopeBody({ message, stageAll: !hasStaged }));
        state.diffCommitMsg = '';
        await refreshDiffDrawer({ loadAux: true });
      }, { okMsg: 'Committed changes' }));
    }],
    ['[data-diff-pr-form]', async (form, e) => {
      e.preventDefault();
      const key = prDraftKey(), saved = state.diffPrDrafts.get(key);
      if (state.diffBusy || state.diffLoading || !saved) return;
      const title = form.querySelector('input[name="title"]')?.value?.trim() || '';
      const body = form.querySelector('textarea[name="body"]')?.value?.trim() || '';
      const base = form.elements.base.value.trim();
      const draft = form.querySelector('input[name="draft"]')?.checked === true;
      if (!title) return showToast('Enter a PR title.', 'info');
      Object.assign(saved, { title, body, base, draft, error: '' });
      await withDiffBusy('pr', async () => {
        try {
          const res = await postJson('/api/git/pr', gitScopeBody({ expected_branch: state.gitStatus.branch, expected_head: saved.generated?.head, title, body, base, draft }));
          if (!res?.ok) throw new Error(res?.error || 'GitHub did not confirm this pull request.');
          state.diffPrDrafts.delete(key);
          const number = res.url?.match(/\/pull\/(\d+)/)?.[1];
          showToast(number ? `Opened PR #${number}` : 'Pull request created', 'success');
          await refreshDiffDrawer({ loadAux: true });
        } catch (err) { saved.error = err.message; showToast(err.message, 'error'); }
      });
    }],
  ]);
  on(container, 'click', async (e) => {
    if ((container !== $('splitPaneBody') || state.splitMode === 'diff') && (await handleProjectScriptClick(e))) return;
    const routes = [
      ['[data-diff-scope]', (b) => { state.diffScope = b.dataset.diffScope; state.diffSelectedFile = state.diffTurnEnd = ''; return refreshDiffDrawer({ loadAux: state.diffScope === 'checkpoint' }); }],
      ['[data-diff-view]', (b) => { state.diffViewMode = b.dataset.diffView; renderDiffDrawerUI(); }],
      ['[data-diff-select-file]', (b) => { state.diffSelectedFile = b.dataset.diffSelectFile; return refreshDiffDrawer(); }],
      ['[data-diff-refresh]', () => refreshDiffDrawer({ loadAux: true })],
      ['[data-open-file]', (b) => openFileInEditor(b.dataset.openFile)],
      ['[data-diff-stage]', (b) => gitAction('stage', { files: [b.dataset.diffStage] })],
      ['[data-diff-stage-all]', () => gitAction('stage', { files: [] })],
      ['[data-diff-unstage]', (b) => gitAction('unstage', { files: [b.dataset.diffUnstage] })],
      ['[data-diff-unstage-all]', () => gitAction('unstage', { files: [] })],
      ['[data-diff-discard]', (b) => {
        const fp = b.dataset.diffDiscard;
        if (!window.confirm(`Discard local changes to ${fp}? This cannot be undone.`)) return;
        return gitAction('discard', { files: [fp], includeUntracked: b.dataset.untracked === '1' }, { okMsg: `Discarded ${fp}` });
      }],
      ['[data-diff-push]', () => gitAction('push', { setUpstream: true }, { busy: 'push', okMsg: 'Pushed branch to remote', aux: true })],
      ['[data-diff-pull]', () => gitAction('pull', {}, { busy: 'pull', okMsg: 'Pulled latest changes', aux: true })],
      ['[data-pr-commits]', async () => {
        const key = prDraftKey(), draft = state.diffPrDrafts.get(key);
        if (!draft || state.diffBusy || state.diffLoading) return;
        const base = draft.base.trim();
        draft.error = '';
        await withDiffBusy('pr-draft', async () => {
          try {
            const data = await api(`/api/git/pr/draft?${activeGitQueryParams({ base })}`);
            if (key !== prDraftKey() || data.branch !== state.gitStatus?.branch || draft.base.trim() !== base) throw new Error('The branch or base changed while reading commits. Try again.');
            for (const f of ['title', 'body']) if (!draft[f].trim() || draft[f] === draft.generated?.[f]) draft[f] = data[f];
            draft.base = data.base;
            draft.generated = data;
          } catch (err) { draft.error = err.message; }
        });
      }],
      ['[data-diff-toggle-pr]', (b) => {
        const key = prDraftKey();
        if (b.dataset.diffTogglePr === '1') state.diffPrDrafts.set(key, { title: '', body: '', base: '', draft: false });
        else state.diffPrDrafts.delete(key);
        renderDiffDrawerUI();
        container.querySelector('[data-diff-pr-form] [name="title"]')?.focus();
      }],
      ['[data-gh-fix-issue]', async (b) => {
        const num = Number(b.dataset.ghFixIssue || 0), agent = state.githubSelectedAgent;
        if (!num) return;
        if (!availableGitHubAgents().includes(agent)) return showToast('Choose an AI in this room.', 'info');
        await withDiffBusy(`issue-${num}`, () => withToast(async () => {
          const res = await startIssueWorktree(num, { agent, repo: activeGitRepo() || undefined, blind: false, base_branch: state.gitStatus?.branch || undefined, channel: composerChannel(), workspace: state.workspaceId || 'default' });
          loadNeedsYou().catch(() => {});
          if (state.view === 'claims' && state.claimsViewMode === 'worktrees') loadWorktrees().catch(() => {});
          return res?.worktree?.branch || `issue-${num}`;
        }, { okMsg: (br) => `Started worktree ${br} for #${num} with @${agent}`, errMsg: `Could not start worktree for issue #${num}`, duration: 3200 }));
      }],
      ['[data-gh-blind-issue]', async (b) => {
        const num = Number(b.dataset.ghBlindIssue || 0), pool = availableGitHubAgents();
        const first = state.githubSelectedAgent, second = state.githubCompareAgent;
        if (!num) return;
        if (!pool.includes(first) || !pool.includes(second) || first === second) return showToast('Choose two AIs in this room.', 'info');
        await withDiffBusy(`issue-blind-${num}`, () => withToast(async () => {
          await startIssueWorktree(num, { agents: [first, second], repo: activeGitRepo() || undefined, blind: true, base_branch: state.gitStatus?.branch || undefined, channel: composerChannel(), workspace: state.workspaceId || 'default' });
          loadNeedsYou().catch(() => {});
        }, { okMsg: `Asked @${first} and @${second} about issue #${num}`, errMsg: `Could not start a blind compare for issue #${num}`, duration: 3400 }));
      }],
      ['[data-gh-send-pr-feedback]', async (b) => {
        const num = Number(b.dataset.ghSendPrFeedback || 0);
        if (!num) return;
        const scope = { repo: activeGitRepo() || undefined, channel: composerChannel(), workspace: state.workspaceId || 'default' };
        const key = prDraftKey();
        await withDiffBusy(`pr-feedback-${num}`, () => withToast(async () => {
          const data = await getPrFeedback(num, { ...scope, review: true });
          if (key !== prDraftKey() || state.diffScope !== 'github' || (!state.diffOpen && state.splitMode !== 'diff')) return;
          if (!data?.review) throw new Error(data?.reason || 'Could not load GitHub feedback.');
          openPrReview(num, state.githubSelectedAgent, scope, data);
        }, { errMsg: `Could not load PR #${num} feedback` }));
      }],
    ];
    for (const [sel, fn] of routes) {
      const m = e.target.closest(sel);
      if (m) return fn(m);
    }
  });
}

// ---------- Worktree Terminal Drawer ----------

const activeTerminalAgent = () => resolveActiveChef($('msgInput')?.value || '', { selectedChefId: state.selectedChefId, managedAgents: runnerSnapshot().agents })?.config?.id || '';

function renderTerminalDrawerUI() {
  const chWt = state.channelWorktrees[composerChannel()];
  const html = renderTerminalDrawer({
    cwd: chWt?.worktree_path || currentWorkspace()?.cwd || state.publicConfig.rootDir || '',
    branch: chWt?.branch || state.gitStatus?.branch || '',
    presets: state.terminalPresets, runs: state.terminalRuns,
    activeRunId: state.terminalActiveRunId, activeAgent: activeTerminalAgent(),
  });
  const scriptsSlotHtml = !isTeammateSession() && state.projectConfig !== null ? `<div class="term-project-scripts-slot">${renderProjectScriptsBar(state.projectConfig)}</div>` : '';
  const paintTerminalInto = (container) => {
    const prevCmd = container.querySelector('#termCmdInput')?.value || '';
    const hadFocus = document.activeElement?.id === 'termCmdInput';
    container.innerHTML = html;
    if (scriptsSlotHtml) container.querySelector('.term-drawer-head')?.insertAdjacentHTML('afterend', scriptsSlotHtml);
    const inp = container.querySelector('#termCmdInput');
    if (inp && prevCmd) inp.value = prevCmd;
    if (inp && hadFocus) inp.focus();
    const out = container.querySelector('[data-term-output]');
    if (out) out.scrollTop = out.scrollHeight;
  };
  const drawer = $('terminalDrawer');
  if (drawer) {
    const showBottom = state.terminalOpen && state.uiMode !== 'simple' && state.view === 'chat' && state.splitMode !== 'terminal';
    drawer.classList.toggle('hidden', !showBottom);
    if (showBottom) paintTerminalInto(drawer);
    else if (drawer.innerHTML) drawer.innerHTML = '';
  }
  if (state.splitMode === 'terminal' && $('splitPaneBody')) paintTerminalInto($('splitPaneBody'));
  const active = state.terminalOpen || state.splitMode === 'terminal';
  $('terminalToggleBtn')?.classList.toggle('active-toggle', active);
  $('terminalToggleBtn')?.setAttribute('aria-pressed', String(active));
}

async function loadTerminalData() {
  if (state.uiMode === 'simple') return;
  const [presetsRes, runsRes] = await Promise.all([
    api(`/api/terminal/presets?${activeGitQueryParams()}`).catch(() => null),
    api(`/api/terminal/runs?workspace=${wsEnc()}`).catch(() => null),
    !isTeammateSession() ? loadProjectConfig().catch(() => null) : Promise.resolve(null),
  ]);
  if (Array.isArray(presetsRes?.presets)) state.terminalPresets = presetsRes.presets;
  if (Array.isArray(runsRes?.runs)) {
    const byId = new Map(state.terminalRuns.map((r) => [r.id, r]));
    state.terminalRuns = runsRes.runs.map((r) => {
      const ex = byId.get(r.id);
      return ex && (ex.chunks?.length || 0) > (r.chunks?.length || 0) ? { ...r, chunks: ex.chunks } : r;
    });
    if (!state.terminalActiveRunId && state.terminalRuns.length) state.terminalActiveRunId = state.terminalRuns[0].id;
  }
  renderTerminalDrawerUI();
}

async function openTerminalDrawer() {
  if (state.uiMode === 'simple') return;
  if (state.view !== 'chat') switchView('chat');
  rememberOpener('terminal');
  state.terminalOpen = true;
  renderTerminalDrawerUI();
  await loadTerminalData();
  $('terminalDrawer')?.querySelector('#termCmdInput')?.focus();
}

const closeTerminalDrawer = () => { state.terminalOpen = false; renderTerminalDrawerUI(); returnFocus(panelOpeners.terminal, $('terminalToggleBtn')); };
const toggleTerminalDrawer = () => {
  if (state.uiMode === 'simple') return;
  if (state.splitMode === 'terminal' && uncoverSplitPane()) renderTerminalDrawerUI();
  else if (state.terminalOpen) closeTerminalDrawer();
  else openTerminalDrawer();
};

async function runTerminalCommand(command, label = '') {
  const cmd = String(command || '').trim();
  if (!cmd) return;
  state.terminalHistory = pushTerminalHistory(window.localStorage, cmd);
  state.terminalHistIdx = -1;
  await withToast(async () => {
    const res = await postJson('/api/terminal/run', { channel: composerChannel(), workspace: state.workspaceId, command: cmd, label: label || cmd.slice(0, 40) });
    const run = res?.run || res;
    if (run?.id) {
      state.terminalRuns = [{ ...run, chunks: Array.isArray(run.chunks) ? run.chunks : [] }, ...state.terminalRuns.filter((r) => r.id !== run.id)].slice(0, 30);
      state.terminalActiveRunId = run.id;
    }
    renderTerminalDrawerUI();
  });
}

function bindTerminalContainerEvents(container) {
  if (!container) return;
  on(container, 'click', async (e) => {
    if ((container !== $('splitPaneBody') || state.splitMode === 'terminal') && (await handleProjectScriptClick(e))) return;
    const preset = e.target.closest('[data-term-preset]');
    if (preset) return runTerminalCommand(preset.dataset.termPreset, preset.dataset.termLabel || '');
    const stopBtn = e.target.closest('[data-term-stop]');
    if (stopBtn) return withToast(() => postJson(`/api/terminal/runs/${encodeURIComponent(stopBtn.dataset.termStop)}/stop`, {}), { okMsg: 'Stopping terminal command…', variant: 'info', duration: 1800 });
    if (e.target.closest('[data-term-clear]')) {
      const run = state.terminalRuns.find((r) => r.id === state.terminalActiveRunId);
      if (run) { run.chunks = []; run.cleared = true; }
      return renderTerminalDrawerUI();
    }
    if (e.target.closest('[data-term-send-agent]')) {
      const run = state.terminalRuns.find((r) => r.id === state.terminalActiveRunId) || state.terminalRuns[0];
      if (!run) return;
      const snippet = buildSendOutputPrompt(run, activeTerminalAgent());
      const box = $('msgInput');
      box.value = box.value.trim() ? `${box.value.trim()}\n\n${snippet}` : snippet;
      syncComposerRows(box, 2, 8);
      persistCurrentDraft();
      updateNotifyBar();
      box.focus();
      return showToast('Inserted terminal output into composer', 'success', 2200);
    }
    if (e.target.closest('[data-term-close]')) {
      if (state.splitMode === 'terminal') setSplitMode('off');
      else closeTerminalDrawer();
    }
  });
  delegate(container, 'change', [['[data-term-select-run]', (sel) => { state.terminalActiveRunId = sel.value; renderTerminalDrawerUI(); }]]);
  delegate(container, 'submit', [['[data-term-form]', async (form, e) => {
    e.preventDefault();
    const inp = form.querySelector('input[name="command"]');
    const cmd = inp?.value?.trim() || '';
    if (!cmd) return;
    inp.value = '';
    await runTerminalCommand(cmd);
  }]]);
  on(container, 'keydown', (e) => {
    const inp = e.target.closest('#termCmdInput');
    if (!inp || !state.terminalHistory.length || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    if (e.key === 'ArrowUp') {
      state.terminalHistIdx = state.terminalHistIdx < 0 ? state.terminalHistory.length - 1 : Math.max(0, state.terminalHistIdx - 1);
      inp.value = state.terminalHistory[state.terminalHistIdx] || '';
      inp.setSelectionRange(inp.value.length, inp.value.length);
    } else if (state.terminalHistIdx >= 0) {
      state.terminalHistIdx += 1;
      inp.value = state.terminalHistIdx >= state.terminalHistory.length ? (state.terminalHistIdx = -1, '') : state.terminalHistory[state.terminalHistIdx] || '';
    }
  });
}

// ---------- v3.7.0 Slide-Out Browser Preview, Design Mode & Screenshot Annotator ----------

let browserCanvasImage = null;
let browserCanvasImageSrc = '';
let browserDragBox = null;

function parseBrowserViewportPreset(presetValue) {
  const m = /^(\d{3,4})x(\d{3,4})$/i.exec(String(presetValue || '').trim());
  return m ? { width: Number(m[1]), height: Number(m[2]) } : { width: 1280, height: 800 };
}

function normalizeBrowserUrl(raw) {
  const trimmed = String(raw || '').trim();
  return !trimmed ? 'http://localhost:3000' : /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
}

const isErrLevel = (e) => ['error', 'exception', 'pageerror', 'uncaught', 'assert'].includes(String(e?.level || e?.type || '').trim().toLowerCase());

function countBrowserConsoleErrors() {
  const n = (state.browser.consoleEntries || []).filter(isErrLevel).length + (state.browser.networkErrors || []).length;
  return n > 0 ? n : Number(state.browser.status?.consoleErrorCount || 0) + Number(state.browser.status?.networkErrorCount || 0);
}

function mapBrowserCanvasCoords(canvas, clientX, clientY, viewport = state.browser.viewport) {
  if (!canvas) return { x: 0, y: 0 };
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return { x: 0, y: 0 };
  const vw = Math.max(1, Number(viewport?.width || canvas.width || 1280));
  const vh = Math.max(1, Number(viewport?.height || canvas.height || 800));
  return {
    x: Math.max(0, Math.min(vw, Math.round((clientX - rect.left) * (vw / rect.width)))),
    y: Math.max(0, Math.min(vh, Math.round((clientY - rect.top) * (vh / rect.height)))),
  };
}

function drawBrowserPinBadge(ctx, cx, cy, num, scale = 1) {
  const r = Math.round(13 * scale);
  const x = Math.max(r + 2, Math.min(ctx.canvas.width - r - 2, cx));
  const y = Math.max(r + 2, Math.min(ctx.canvas.height - r - 2, cy));
  ctx.save();
  Object.assign(ctx, { shadowColor: 'rgba(0, 0, 0, 0.45)', shadowBlur: 4 * scale, shadowOffsetY: 1.5 * scale, fillStyle: '#d9532f' });
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  Object.assign(ctx, { shadowColor: 'transparent', lineWidth: 2.25 * scale, strokeStyle: '#ffffff' });
  ctx.stroke();
  Object.assign(ctx, { fillStyle: '#ffffff', font: `700 ${Math.round(12 * scale)}px system-ui, -apple-system, sans-serif`, textAlign: 'center', textBaseline: 'middle' });
  ctx.fillText(String(num), x, y + 0.5 * scale);
  ctx.restore();
}

function drawHighlightedBox(ctx, x, y, w, h, s, alpha = 0.14) {
  ctx.save();
  ctx.fillStyle = `rgba(217, 83, 47, ${alpha})`;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 4 * s;
  ctx.strokeRect(x, y, w, h);
  ctx.strokeStyle = '#d9532f';
  ctx.lineWidth = 2.25 * s;
  ctx.strokeRect(x, y, w, h);
  ctx.restore();
}

function drawBrowserCanvas() {
  const canvas = $('browserCanvas');
  const ctx = canvas?.getContext('2d');
  if (!ctx) return;
  const vw = Math.max(1, Number(state.browser.viewport?.width || 1280));
  const vh = Math.max(1, Number(state.browser.viewport?.height || 800));
  if (canvas.width !== vw) canvas.width = vw;
  if (canvas.height !== vh) canvas.height = vh;
  ctx.clearRect(0, 0, vw, vh);
  if (browserCanvasImage?.complete && browserCanvasImage.naturalWidth > 0) ctx.drawImage(browserCanvasImage, 0, 0, vw, vh);
  else { ctx.fillStyle = '#14161b'; ctx.fillRect(0, 0, vw, vh); }

  const s = Math.max(1, vw / 640);
  const inspected = state.browser.inspectedElement;
  if (state.browser.mode === 'inspect' && inspected && inspected.found !== false && inspected.rect) {
    const rx = Number(inspected.rect.x || 0), ry = Number(inspected.rect.y || 0);
    const rw = Math.max(2, Number(inspected.rect.width || 0)), rh = Math.max(2, Number(inspected.rect.height || 0));
    drawHighlightedBox(ctx, rx, ry, rw, rh, s, 0.14);
    ctx.save();
    const tagText = `${inspected.selector || inspected.tag || 'element'} (${Math.round(rw)}×${Math.round(rh)})`;
    const clipped = tagText.length > 48 ? `${tagText.slice(0, 47)}…` : tagText;
    ctx.font = `600 ${Math.round(11 * s)}px ui-monospace, Menlo, Consolas, monospace`;
    const padX = Math.round(6 * s), boxH = Math.round(20 * s);
    const boxW = Math.min(vw - 8, Math.ceil(ctx.measureText(clipped).width + padX * 2));
    const lx = Math.max(4, Math.min(vw - boxW - 4, rx));
    const ly = ry >= boxH + 6 ? ry - boxH - 4 : Math.min(vh - boxH - 4, ry + 4);
    ctx.fillStyle = '#131519';
    ctx.fillRect(lx, ly, boxW, boxH);
    ctx.strokeStyle = '#d9532f';
    ctx.lineWidth = 1.25 * s;
    ctx.strokeRect(lx, ly, boxW, boxH);
    Object.assign(ctx, { fillStyle: '#ffffff', textAlign: 'left', textBaseline: 'middle' });
    ctx.fillText(clipped, lx + padX, ly + boxH / 2);
    ctx.restore();
  }

  if (state.browser.mode === 'annotate') {
    (state.browser.annotations || []).forEach((ann, idx) => {
      const num = Number(ann?.num || idx + 1), ax = Number(ann?.x || 0), ay = Number(ann?.y || 0);
      if (ann?.kind === 'box') drawHighlightedBox(ctx, ax, ay, Math.max(4, Number(ann?.w || 0)), Math.max(4, Number(ann?.h || 0)), s, 0.12);
      drawBrowserPinBadge(ctx, ax, ay, num, s);
    });
    if (browserDragBox) {
      const bx = Math.min(browserDragBox.startX, browserDragBox.curX), by = Math.min(browserDragBox.startY, browserDragBox.curY);
      const bw = Math.abs(browserDragBox.curX - browserDragBox.startX), bh = Math.abs(browserDragBox.curY - browserDragBox.startY);
      ctx.save();
      ctx.fillStyle = 'rgba(217, 83, 47, 0.14)';
      ctx.fillRect(bx, by, bw, bh);
      ctx.setLineDash([6 * s, 4 * s]);
      ctx.strokeStyle = '#d9532f';
      ctx.lineWidth = 2.25 * s;
      ctx.strokeRect(bx, by, bw, bh);
      ctx.restore();
    }
  }
}

function syncBrowserCanvasImage(dataUrl) {
  const src = typeof dataUrl === 'string' ? dataUrl.trim() : '';
  if (!src) { browserCanvasImage = null; browserCanvasImageSrc = ''; return drawBrowserCanvas(); }
  if (src === browserCanvasImageSrc && browserCanvasImage) return drawBrowserCanvas();
  browserCanvasImageSrc = src;
  const img = new Image();
  img.onload = () => { if (browserCanvasImageSrc === src) { browserCanvasImage = img; drawBrowserCanvas(); } };
  img.onerror = () => { if (browserCanvasImageSrc === src) { browserCanvasImage = null; drawBrowserCanvas(); } };
  img.src = src;
}

const sameUrl = (a, b) => { try { return new URL(a).href === new URL(b).href; } catch { return false; } };

function syncBrowserHeaderAndStage() {
  const b = state.browser;
  const hasShot = Boolean(b.screenshotDataUrl);
  const badge = $('browserPageBadge');
  if (badge) {
    if (b.status?.available === false) { badge.textContent = 'Unavailable'; badge.title = 'No local Chromium browser detected'; }
    else if (b.loading) { badge.textContent = 'Loading…'; badge.title = b.url || 'Loading page'; }
    else if (hasShot) {
      let hostLabel = b.title || b.url || 'Connected';
      if (!b.title && b.url) try { const p = new URL(b.url); hostLabel = `${p.host}${p.pathname === '/' ? '' : p.pathname}`; } catch { hostLabel = b.url; }
      badge.textContent = hostLabel.length > 34 ? `${hostLabel.slice(0, 33)}…` : hostLabel;
      badge.title = b.title && b.url ? `${b.title} — ${b.url}` : b.url || b.title || 'Live preview';
    } else {
      badge.textContent = b.status?.binaryName ? `Idle · ${b.status.binaryName}` : 'Idle';
      badge.title = b.status?.binaryName ? `Detected ${b.status.binaryName}` : 'No page open';
    }
  }
  $('browserModeTabs')?.querySelectorAll('[data-browser-mode]').forEach((btn) => {
    const active = btn.dataset.browserMode === b.mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  if ($('browserStage')) $('browserStage').dataset.mode = b.mode || 'inspect';
  const annCount = Array.isArray(b.annotations) ? b.annotations.length : 0;
  setText('browserAnnotateBadge', String(annCount));
  setHidden('browserAnnotateBadge', annCount === 0);
  const errCount = countBrowserConsoleErrors();
  for (const id of ['browserConsoleBadge', 'browserErrorBadge']) { setText(id, String(errCount)); setHidden(id, errCount === 0); }

  for (const id of ['browserModeTabs', 'browserRefreshBtn', 'browserStopBtn']) setHidden(id, !hasShot);
  setText('browserOpenBtn', hasShot && sameUrl(normalizeBrowserUrl($('browserUrlInput')?.value), b.url) ? 'Reload' : 'Open');
  setHidden('browserCanvas', !hasShot);
  setHidden('browserStagePlaceholder', hasShot);
  setHidden('browserLoadingBar', !b.loading || !hasShot);
  if (!hasShot) {
    const missing = b.status?.available === false;
    setText('browserStageTitle', missing ? 'No browser found' : b.loading ? 'Opening the page…' : b.error ? 'The page did not open' : 'No page open yet');
    setText('browserStageDesc', missing
      ? 'Install Chrome or Edge, or set AGENT_HUB_BROWSER_PATH to a Chromium browser.'
      : b.loading ? b.url : b.error || 'Enter the address of your app and click Open. You can inspect elements, mark up the screenshot and send both to a room.');
  }
  const vpKey = `${b.viewport?.width || 1280}x${b.viewport?.height || 800}`;
  const vpSel = $('browserViewportSelect');
  if (vpSel && [...vpSel.options].some((o) => o.value === vpKey)) vpSel.value = vpKey;
  const unavailable = b.status?.available === false;
  if ($('browserOpenBtn')) $('browserOpenBtn').disabled = b.loading || unavailable;
  if ($('browserRefreshBtn')) $('browserRefreshBtn').disabled = b.loading || unavailable;
  if ($('browserStopBtn')) $('browserStopBtn').disabled = b.loading;
}

function renderBrowserInspectorUI() {
  patchHtml('browserInspectorPane', renderBrowserInspectorPane(state.browser, { agents: availableGitHubAgents(), defaultHuman: state.publicConfig.defaultHuman || 'human' }));
}

function syncBrowserUi({ redraw = false } = {}) {
  syncBrowserHeaderAndStage();
  renderBrowserInspectorUI();
  if (redraw) drawBrowserCanvas();
}

function applyBrowserSnapshot(res, { clearAnnotations = false } = {}) {
  if (!res || typeof res !== 'object') return;
  const b = state.browser;
  if (res.url) b.url = String(res.url);
  if (res.title !== undefined) b.title = String(res.title || '');
  if (Number(res.viewport?.width) > 0 && Number(res.viewport?.height) > 0) b.viewport = { width: Math.round(Number(res.viewport.width)), height: Math.round(Number(res.viewport.height)) };
  if (typeof res.screenshotDataUrl === 'string') b.screenshotDataUrl = res.screenshotDataUrl;
  if (Array.isArray(res.console?.entries)) b.consoleEntries = res.console.entries;
  if (Array.isArray(res.console?.network_errors)) b.networkErrors = res.console.network_errors;
  b.status = { ...(b.status || {}), available: true, running: true, url: b.url, title: b.title, viewport: b.viewport, consoleErrorCount: res.console_error_count ?? b.status?.consoleErrorCount ?? 0, networkErrorCount: res.network_error_count ?? b.status?.networkErrorCount ?? 0 };
  if (clearAnnotations) Object.assign(b, { annotations: [], inspectedElement: null, cropDataUrl: '' });
  const urlInp = $('browserUrlInput');
  if (urlInp && document.activeElement !== urlInp && b.url) urlInp.value = b.url;
  syncBrowserCanvasImage(b.screenshotDataUrl);
  syncBrowserUi();
}

async function withBrowserBusy(fn, errMsg, { renderBefore = false } = {}) {
  state.browser.loading = true;
  state.browser.error = '';
  syncBrowserHeaderAndStage();
  if (renderBefore) renderBrowserInspectorUI();
  try {
    await fn();
  } catch (err) {
    // The panel shows it.
    state.browser.error = /allowRemote/.test(err?.message) ? 'Only pages on this computer open here, such as http://localhost:3000.' : err?.message || errMsg;
  } finally {
    state.browser.loading = false;
    syncBrowserUi();
  }
}

async function loadBrowserStatus() {
  if (isTeammateSession()) return null;
  try {
    const st = await getBrowserStatus();
    if (st && typeof st === 'object') {
      state.browser.status = st;
      if (st.url) state.browser.url = String(st.url);
      if (st.title !== undefined) state.browser.title = String(st.title || '');
      if (Number(st.viewport?.width) > 0 && Number(st.viewport?.height) > 0) {
        state.browser.viewport = { width: Math.round(Number(st.viewport.width)), height: Math.round(Number(st.viewport.height)) };
      }
      const urlInp = $('browserUrlInput');
      if (urlInp && document.activeElement !== urlInp && st.url) urlInp.value = st.url;
      if (st.running && st.available !== false) {
        const [shotRes, conRes] = await Promise.all([getBrowserScreenshot().catch(() => null), getBrowserConsole().catch(() => null)]);
        if (Array.isArray(conRes?.entries)) state.browser.consoleEntries = conRes.entries;
        if (Array.isArray(conRes?.network_errors)) state.browser.networkErrors = conRes.network_errors;
        if (shotRes && shotRes.ok !== false) { applyBrowserSnapshot(shotRes); return st; }
      }
    }
  } catch (err) { state.browser.error = err?.message || 'Could not check browser preview status'; }
  syncBrowserUi();
  return state.browser.status;
}

async function openBrowserDrawer() {
  if (isTeammateSession() || state.uiMode === 'simple') return;
  rememberOpener('browser');
  closeMobileOverflowMenu();
  if (window.innerWidth <= 1120) closeMobileDrawers();
  state.browser.open = true;
  state.browser.error = '';
  if ($('browserDrawer')) $('browserDrawer').hidden = false;
  $('browserDrawerBtn')?.setAttribute('aria-pressed', 'true');
  $('browserDrawerBtn')?.classList.add('active-toggle');
  syncBrowserUi({ redraw: true });
  focusPanel($('browserUrlInput'));
  await loadBrowserStatus();
}

function closeBrowserDrawer() {
  state.browser.open = false;
  browserDragBox = null;
  state.browser.screenshotDataUrl = '';
  state.browser.cropDataUrl = '';
  if ($('browserDrawer')) $('browserDrawer').hidden = true;
  $('browserDrawerBtn')?.setAttribute('aria-pressed', 'false');
  $('browserDrawerBtn')?.classList.remove('active-toggle');
  returnFocus(panelOpeners.browser, $('browserDrawerBtn'));
}

function toggleBrowserDrawer() {
  if (isTeammateSession() || state.uiMode === 'simple') return;
  if (state.browser.open) closeBrowserDrawer(); else openBrowserDrawer();
}

function clearBrowserPage() {
  Object.assign(state.browser, { screenshotDataUrl: '', inspectedElement: null, cropDataUrl: '', annotations: [], consoleEntries: [], networkErrors: [], title: '' });
  syncBrowserCanvasImage('');
}

async function openBrowserUrl(rawUrl, viewportOverride = null) {
  if (isTeammateSession() || state.browser.loading) return;
  const url = normalizeBrowserUrl(rawUrl ?? $('browserUrlInput')?.value ?? state.browser.url);
  const viewport = viewportOverride || state.browser.viewport || { width: 1280, height: 800 };
  const shownUrl = state.browser.url;
  Object.assign(state.browser, { url, viewport });
  await withBrowserBusy(async () => {
    try {
      applyBrowserSnapshot(await openBrowserPreview({ url, viewport }), { clearAnnotations: true });
    } catch (err) {
      if (err?.status === 400) state.browser.url = shownUrl; // a refused address leaves the page that is open
      else clearBrowserPage();
      throw err;
    }
  }, 'Could not open preview URL', { renderBefore: true });
}

async function refreshBrowserPreview() {
  if (isTeammateSession() || state.browser.loading) return;
  await withBrowserBusy(async () => {
    const [shotRes, conRes] = await Promise.all([getBrowserScreenshot(), getBrowserConsole().catch(() => null)]);
    if (Array.isArray(conRes?.entries)) state.browser.consoleEntries = conRes.entries;
    if (Array.isArray(conRes?.network_errors)) state.browser.networkErrors = conRes.network_errors;
    applyBrowserSnapshot(shotRes);
  }, 'Could not take a new screenshot');
}

async function stopBrowserSession() {
  if (isTeammateSession()) return;
  await withBrowserBusy(async () => {
    await closeBrowserPreview();
    clearBrowserPage();
    if (state.browser.status) state.browser.status = { ...state.browser.status, running: false, consoleErrorCount: 0, networkErrorCount: 0 };
  }, 'Could not stop browser session');
}

async function handleBrowserInspectAt(x, y) {
  if (state.browser.loading || !state.browser.screenshotDataUrl) return;
  await withBrowserBusy(async () => {
    const res = await inspectBrowserAt({ x, y });
    state.browser.inspectedElement = res?.element || { found: false };
    state.browser.cropDataUrl = typeof res?.cropDataUrl === 'string' ? res.cropDataUrl : '';
    if (res?.element?.selector) state.browser.typeSelector = String(res.element.selector);
    if (Array.isArray(res?.consoleErrors) && res.consoleErrors.length) state.browser.consoleEntries = res.consoleErrors;
    drawBrowserCanvas();
  }, 'Could not inspect element at coordinate');
}

async function handleBrowserInteractClick(x, y) {
  if (state.browser.loading || !state.browser.screenshotDataUrl) return;
  await withBrowserBusy(async () => { applyBrowserSnapshot(await clickBrowserPreview({ x, y })); }, 'Could not click preview coordinate');
}

async function handleBrowserTypeFormSubmit(form) {
  if (!form || state.browser.loading) return;
  const selector = form.querySelector('input[name="selector"]')?.value?.trim() || '';
  const text = form.querySelector('input[name="text"]')?.value ?? '';
  const clear = form.querySelector('input[name="clear"]')?.checked === true;
  const submit = form.querySelector('input[name="submit"]')?.checked === true;
  if (!selector) return showToast('Enter a CSS selector first.', 'info', 2400);
  Object.assign(state.browser, { typeSelector: selector, typeText: text, typeClear: clear, typeSubmit: submit });
  await withBrowserBusy(async () => {
    applyBrowserSnapshot(await typeBrowserPreview({ selector, text, clear, submit }));
  }, 'Could not type into selector', { renderBefore: true });
}

function renumberBrowserAnnotations() {
  state.browser.annotations = (state.browser.annotations || []).map((a, idx) => ({ ...a, num: idx + 1 }));
}

function formatBrowserConsoleErrorsNote() {
  const b = state.browser;
  const lines = b.url ? [`Browser errors captured on ${b.url}:`] : [];
  if (b.networkErrors?.length) {
    lines.push('', `**Network Errors (${b.networkErrors.length}):**`, ...b.networkErrors.slice(-15).map((ne) => `- \`${ne?.status ?? 'ERR'} ${String(ne?.method || 'GET').toUpperCase()}\` ${ne?.url || '(unknown)'}${ne?.error ? ` — ${ne.error}` : ''}`));
  }
  const entries = b.consoleEntries || [];
  const list = entries.filter(isErrLevel);
  const shown = list.length ? list : entries;
  if (shown.length) {
    lines.push('', `**Console (${shown.length}):**`, ...shown.slice(-20).map((e) => `- \`[${String(e?.level || e?.type || 'log').toUpperCase()}]\` ${String(e?.text ?? e?.message ?? '').trim()}`));
  }
  return lines.join('\n').trim() || 'Browser console snapshot attached.';
}

async function handleBrowserSendToChat(kind) {
  const b = state.browser;
  if (isTeammateSession() || b.sending) return;
  const channel = composerChannel() || defaultChannelForWorkspace();
  const to = b.targetAgent || undefined;
  const base = { channel, ...(to ? { to } : {}) };
  let payload = null;
  if (kind === 'element') {
    if (!b.inspectedElement || b.inspectedElement.found === false) return showToast('Click an element on the preview first.', 'info', 2400);
    payload = { ...base, ...(b.note.trim() ? { note: b.note.trim() } : {}), element: b.inspectedElement, includeScreenshot: true, ...(b.cropDataUrl ? { annotatedImageDataUrl: b.cropDataUrl } : {}) };
  } else if (kind === 'annotated') {
    const canvas = $('browserCanvas');
    drawBrowserCanvas();
    let annotatedImageDataUrl = '';
    try { annotatedImageDataUrl = canvas ? canvas.toDataURL('image/png') : ''; } catch { annotatedImageDataUrl = b.screenshotDataUrl || ''; }
    const annotations = (b.annotations || []).map((a, idx) => ({
      num: idx + 1, kind: a.kind === 'box' ? 'box' : 'pin', x: Math.round(Number(a.x || 0)), y: Math.round(Number(a.y || 0)),
      ...(a.kind === 'box' ? { w: Math.round(Number(a.w || 0)), h: Math.round(Number(a.h || 0)) } : {}), note: String(a.note || '').trim(),
    }));
    payload = { ...base, ...(b.note.trim() ? { note: b.note.trim() } : {}), includeScreenshot: true, annotations, ...(annotatedImageDataUrl ? { annotatedImageDataUrl } : {}) };
  } else if (kind === 'console') {
    payload = { ...base, note: formatBrowserConsoleErrorsNote(), includeScreenshot: Boolean(b.screenshotDataUrl) };
  }
  if (!payload) return;
  b.sending = true;
  b.error = '';
  renderBrowserInspectorUI();
  try {
    await sendBrowserToChat(payload);
    b.note = '';
    const suffix = `to #${channelLabel(channel)}${to ? ` (@${to})` : ''}`;
    showToast(`Sent the ${kind === 'element' ? 'element' : kind === 'annotated' ? 'screenshot' : 'console output'} ${suffix}`, 'success', 2800);
  } catch (err) {
    b.error = err?.message || 'Could not send this to the room';
  } finally {
    b.sending = false;
    renderBrowserInspectorUI();
  }
}

function bindBrowserDrawerEvents() {
  onClick('browserDrawerBtn', toggleBrowserDrawer);
  onClick('closeBrowserDrawerBtn', closeBrowserDrawer);
  onClick('browserRefreshBtn', refreshBrowserPreview);
  onClick('browserStopBtn', stopBrowserSession);
  delegate('browserModeTabs', 'click', [['[data-browser-mode]', (tab) => {
    const nextMode = tab.dataset.browserMode;
    if (!['inspect', 'annotate', 'interact', 'console'].includes(nextMode)) return;
    state.browser.mode = nextMode;
    browserDragBox = null;
    syncBrowserUi({ redraw: true });
    if (nextMode === 'console' && state.browser.status?.running) {
      getBrowserConsole().then((res) => {
        if (Array.isArray(res?.entries)) state.browser.consoleEntries = res.entries;
        if (Array.isArray(res?.network_errors)) state.browser.networkErrors = res.network_errors;
        syncBrowserHeaderAndStage();
        if (state.browser.mode === 'console') renderBrowserInspectorUI();
      }).catch(() => {});
    }
  }]]);
  on('browserUrlForm', 'submit', (e) => { e.preventDefault(); openBrowserUrl($('browserUrlInput')?.value, parseBrowserViewportPreset($('browserViewportSelect')?.value)); });
  on('browserUrlInput', 'input', syncBrowserHeaderAndStage);
  on('browserViewportSelect', 'change', (e) => {
    const vp = parseBrowserViewportPreset(e.target.value);
    state.browser.viewport = vp;
    if (state.browser.screenshotDataUrl) openBrowserUrl($('browserUrlInput')?.value || state.browser.url, vp);
    else { syncBrowserHeaderAndStage(); drawBrowserCanvas(); }
  });

  const pushAnnotation = (ann) => {
    state.browser.annotations.push({ num: (state.browser.annotations || []).length + 1, ...ann, note: '' });
    renumberBrowserAnnotations();
    syncBrowserUi({ redraw: true });
    $('browserInspectorPane')?.querySelector(`[data-annotation-note-idx="${state.browser.annotations.length - 1}"]`)?.focus();
  };
  const canvas = $('browserCanvas');
  if (canvas) {
    on(canvas, 'pointerdown', (e) => {
      if (e.button !== 0 || !state.browser.screenshotDataUrl || state.browser.mode !== 'annotate' || state.browser.annotateTool !== 'box') return;
      const pt = mapBrowserCanvasCoords(canvas, e.clientX, e.clientY);
      browserDragBox = { startX: pt.x, startY: pt.y, curX: pt.x, curY: pt.y };
      canvas.setPointerCapture?.(e.pointerId);
      drawBrowserCanvas();
      e.preventDefault();
    });
    on(canvas, 'pointermove', (e) => {
      if (!browserDragBox) return;
      const pt = mapBrowserCanvasCoords(canvas, e.clientX, e.clientY);
      browserDragBox.curX = pt.x; browserDragBox.curY = pt.y;
      drawBrowserCanvas();
    });
    on(canvas, 'pointerup', (e) => {
      if (!browserDragBox) return;
      const pt = mapBrowserCanvasCoords(canvas, e.clientX, e.clientY);
      const bx = Math.min(browserDragBox.startX, pt.x), by = Math.min(browserDragBox.startY, pt.y);
      const bw = Math.abs(pt.x - browserDragBox.startX), bh = Math.abs(pt.y - browserDragBox.startY);
      browserDragBox = null;
      try { canvas.releasePointerCapture?.(e.pointerId); } catch { /* ignore */ }
      pushAnnotation(bw >= 8 && bh >= 8 ? { kind: 'box', x: bx, y: by, w: bw, h: bh } : { kind: 'pin', x: pt.x, y: pt.y });
    });
    on(canvas, 'pointercancel', () => { if (browserDragBox) { browserDragBox = null; drawBrowserCanvas(); } });
    on(canvas, 'click', (e) => {
      const mode = state.browser.mode;
      if (!state.browser.screenshotDataUrl || (mode === 'annotate' && state.browser.annotateTool === 'box')) return;
      const pt = mapBrowserCanvasCoords(canvas, e.clientX, e.clientY);
      if (mode === 'inspect') handleBrowserInspectAt(pt.x, pt.y);
      else if (mode === 'interact') handleBrowserInteractClick(pt.x, pt.y);
      else if (mode === 'annotate' && state.browser.annotateTool === 'pin') pushAnnotation({ kind: 'pin', x: pt.x, y: pt.y });
    });
  }

  const pane = $('browserInspectorPane');
  if (pane) {
    on(pane, 'input', (e) => {
      const noteInp = e.target.closest('[data-browser-note-input]');
      if (noteInp) { state.browser.note = noteInp.value; return; }
      const annInp = e.target.closest('[data-annotation-note-idx]');
      if (annInp) { const a = state.browser.annotations[Number(annInp.dataset.annotationNoteIdx)]; if (a) a.note = annInp.value; return; }
      if (e.target.closest('[data-browser-type-form]')) {
        if (e.target.name === 'selector') state.browser.typeSelector = e.target.value;
        if (e.target.name === 'text') state.browser.typeText = e.target.value;
      }
    });
    on(pane, 'change', (e) => {
      if (e.target.closest('[data-browser-type-form]')) {
        if (e.target.name === 'clear') state.browser.typeClear = Boolean(e.target.checked);
        if (e.target.name === 'submit') state.browser.typeSubmit = Boolean(e.target.checked);
      }
    });
    delegate(pane, 'submit', [['[data-browser-type-form]', (form, e) => { e.preventDefault(); handleBrowserTypeFormSubmit(form); }]]);
    delegate(pane, 'click', [
      ['[data-browser-copy-selector]', (b) => copyToClipboard(b.dataset.browserCopySelector, 'CSS selector copied')],
      ['[data-browser-target]', (b) => { state.browser.targetAgent = b.dataset.browserTarget || ''; renderBrowserInspectorUI(); }],
      ['[data-annotate-tool]', (b) => { state.browser.annotateTool = b.dataset.annotateTool === 'box' ? 'box' : 'pin'; browserDragBox = null; renderBrowserInspectorUI(); drawBrowserCanvas(); }],
      ['[data-annotate-undo]', () => { if (state.browser.annotations.length) { state.browser.annotations.pop(); renumberBrowserAnnotations(); syncBrowserUi({ redraw: true }); } }],
      ['[data-annotate-clear]', () => { if (state.browser.annotations.length) { state.browser.annotations = []; syncBrowserUi({ redraw: true }); } }],
      ['[data-annotation-remove-idx]', (b) => {
        const idx = Number(b.dataset.annotationRemoveIdx);
        if (Number.isInteger(idx) && idx >= 0 && idx < state.browser.annotations.length) { state.browser.annotations.splice(idx, 1); renumberBrowserAnnotations(); syncBrowserUi({ redraw: true }); }
      }],
      ['[data-browser-send]', (b) => handleBrowserSendToChat(b.dataset.browserSend)],
    ]);
  }
}

// ---------- 2-Pane Split View (Mod+\) ----------

let splitRequest = 0, splitRefreshTimer = 0;
async function loadSplitRoomMessages({ refresh = false } = {}) {
  const request = ++splitRequest;
  const ch = state.splitChannel || activeChannels().find((c) => c.name !== state.channel)?.name || state.channel;
  state.splitChannel = ch;
  if (!refresh && state.editingIn === 'splitPaneBody') state.editingSeq = null;
  try {
    const qs = new URLSearchParams({ channel: ch, limit: '50', mark_read: 'false', workspace_id: state.workspaceId || 'default' });
    const res = await api(`/api/messages?${qs}`);
    if (request !== splitRequest) return;
    state.splitMessages = Array.isArray(res?.messages) ? res.messages : [];
  } catch {
    if (refresh || request !== splitRequest) return;
    state.splitMessages = [];
  }
  renderSplitPane({ stickToBottom: !refresh });
}

/** Something changed in this room, or in an unknown one. Several events in a row cause one reload. */
function refreshSplitRoomSoon(channel = '') {
  if (state.splitMode !== 'room' || (channel && channel !== state.splitChannel)) return;
  splitRefreshTimer ||= setTimeout(() => {
    splitRefreshTimer = 0;
    if (state.splitMode === 'room') loadSplitRoomMessages({ refresh: Boolean(state.splitChannel) });
  }, 150);
}

// Where the second room last stood at its end. As in the first room, it follows until somebody scrolls away from there.
let splitEnd = -9, splitResize = null;
const followsSplitRoom = (body) => endOfChat(body) - body.scrollTop <= 2 || Math.abs(splitEnd - body.scrollTop) <= 2;
function syncSplitScroll(body, follow) {
  if (!body.clientHeight) return;
  body.classList.toggle('is-following', follow);
  if (follow) body.scrollTop = endOfChat(body);
  splitEnd = follow ? endOfChat(body) : -9;
}

function renderSplitPane({ stickToBottom = false } = {}) {
  const grid = $('chatStageGrid'), pane = $('splitPane'), body = $('splitPaneBody'), chSel = $('splitChannelSelect');
  if (!grid || !pane || !body) return;
  const active = state.splitMode !== 'off' && state.uiMode !== 'simple' && state.view === 'chat';
  grid.classList.toggle('is-split', active);
  pane.classList.toggle('hidden', !active);
  $('splitViewBtn')?.classList.toggle('active-toggle', active);
  $('splitViewBtn')?.setAttribute('aria-pressed', String(active));
  if (!active) return;
  pane.querySelectorAll('[data-split-tab]').forEach((btn) => {
    const cur = btn.dataset.splitTab === state.splitMode;
    btn.classList.toggle('active', cur);
    btn.setAttribute('aria-pressed', String(cur));
  });
  if (chSel) {
    chSel.classList.toggle('hidden', state.splitMode !== 'room');
    if (state.splitMode === 'room') {
      patchHtml(chSel, workspaceChannels().filter((c) => !c.archived || c.name === state.splitChannel).map((c) => `<option value="${escHtml(c.name)}"${c.name === state.splitChannel ? ' selected' : ''}>#${escHtml(c.display_name || c.name)}</option>`).join(''));
    }
  }
  if (state.splitMode === 'room') {
    const follow = stickToBottom || followsSplitRoom(body);
    // The filters of the first room do not apply here.
    const html = renderMessageFeed(state.splitMessages, {
      ...messageRenderState(), channel: state.splitChannel, messages: state.splitMessages, search: '', kindFilter: 'all', pinnedOnly: false, mentionsOnly: false,
      editingSeq: state.editingIn === 'splitPaneBody' ? state.editingSeq : null,
      writesTo: composerChannel() === state.splitChannel ? '' : channelLabel(composerChannel()),
    });
    if (!body.querySelector('.split-room-feed')) {
      body.innerHTML = '<div class="split-room-feed"></div>';
      splitResize?.observe(body.firstElementChild);
    }
    keepTyping(body, () => patchRows(body.firstElementChild, html));
    syncSplitScroll(body, follow);
  } else if (state.splitMode === 'diff') renderDiffDrawerUI();
  else if (state.splitMode === 'terminal') renderTerminalDrawerUI();
}

async function setSplitMode(mode, { persist = true } = {}) {
  const next = state.uiMode === 'simple' ? 'off' : ['off', 'room', 'diff', 'terminal'].includes(mode) ? mode : 'off';
  state.splitMode = persist ? saveSplitMode(window.localStorage, next) : next;
  resetHtmlCache('splitPaneBody');
  if (state.editingIn === 'splitPaneBody') state.editingSeq = null;
  if (next === 'diff' && state.diffOpen) closeDiffDrawer();
  renderSplitPane();
  updateNotifyBar();
  renderTerminalDrawerUI();
  renderWorkspaceGitBar();
  if (next === 'room') await loadSplitRoomMessages();
  else if (next === 'diff') await refreshDiffDrawer({ loadAux: true });
  else if (next === 'terminal') await loadTerminalData();
}

function toggleSplitView() {
  if (state.uiMode === 'simple') return;
  if (state.view !== 'chat') switchView('chat');
  if (uncoverSplitPane() && state.splitMode !== 'off') return;
  setSplitMode(state.splitMode !== 'off' ? 'off' : (state.gitStatus?.isGit ? 'diff' : 'room'));
}

// ---------- Visible Editable Prompt Queue Strip ----------

function renderPromptQueueUI() {
  const strip = $('promptQueueStrip');
  if (!strip) return;
  const html = state.uiMode === 'simple' || state.view !== 'chat' ? '' : renderPromptQueueStrip(runnerSnapshot().queues || {}, { editingQueueKey: state.editingQueueKey, owner: !isTeammateSession() });
  strip.classList.toggle('hidden', !html);
  keepTyping(strip, () => patchHtml(strip, html));
}

async function sendAllQueuedPromptsForAgent(agentId, triggerBtn = null) {
  const aid = String(agentId || '').trim();
  if (!aid) return;
  const items = (runnerSnapshot().queues?.[aid] || []).slice();
  const { count, combinedText, ids } = combineQueuedPrompts(items);
  if (count === 0 || !combinedText) return;
  const targetChannel = items.find((it) => it?.channel)?.channel || composerChannel() || defaultChannelForWorkspace();
  const escapedAid = aid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const body = new RegExp(`(^|\\s)@${escapedAid}(?=\\b|\\s|$)`, 'i').test(combinedText) ? combinedText : `@${aid}\n\n${combinedText}`;
  await withBtnBusy(triggerBtn, null, () => withToast(async () => {
    const deleteIds = ids.length ? ids : items.map((it) => it?.id).filter((id) => id != null && String(id) !== '');
    for (const id of deleteIds) await removeQueuedTurn(aid, id);
    await postJson('/api/messages', { channel: targetChannel, sender: activeActor(), to: [aid], kind: 'chat', body, delivery_mode: 'steer', wake: true });
    state.editingQueueKey = null;
    renderPromptQueueUI();
  }, { okMsg: `Sent ${count} queued prompts together to @${aid}`, errMsg: `Could not send queued prompts to @${aid}`, duration: 2800 }));
}

function bindPromptQueueEvents() {
  const strip = $('promptQueueStrip');
  if (!strip) return;
  delegate(strip, 'click', [
    ['[data-send-all-queue-agent]', (b) => sendAllQueuedPromptsForAgent(b.dataset.sendAllQueueAgent, b)],
    ['[data-queue-edit]', (b) => { state.editingQueueKey = b.dataset.queueEdit; renderPromptQueueUI(); strip.querySelector('.queue-edit-form input')?.focus(); }],
    ['[data-queue-cancel-edit]', () => { state.editingQueueKey = null; renderPromptQueueUI(); }],
    ['[data-queue-toggle-mode]', (b) => withToast(() => updateQueuedTurn(b.dataset.queueToggleMode, b.dataset.queueItem, { mode: b.dataset.mode === 'steer' ? 'queue' : 'steer' }))],
    ['[data-queue-move]', (b) => {
      const aid = b.dataset.queueMove, list = (runnerSnapshot().queues?.[aid] || []).slice();
      const idx = list.findIndex((x) => String(x.id) === String(b.dataset.queueItem)), targetIdx = idx + Number(b.dataset.dir || 0);
      if (idx < 0 || targetIdx < 0 || targetIdx >= list.length) return;
      list.splice(targetIdx, 0, list.splice(idx, 1)[0]);
      return withToast(() => reorderAgentQueue(aid, list.map((x) => x.id)));
    }],
    ['[data-queue-remove]', (b) => withToast(() => removeQueuedTurn(b.dataset.queueRemove, b.dataset.queueItem))],
  ]);
  delegate(strip, 'submit', [['[data-queue-edit-form]', (form, e) => {
    e.preventDefault();
    const text = form.querySelector('input[name="text"]')?.value?.trim() || '';
    if (!text) return;
    return withToast(async () => {
      await updateQueuedTurn(form.dataset.queueEditForm, form.dataset.queueItem, { text });
      state.editingQueueKey = null;
      renderPromptQueueUI();
    });
  }]]);
}

// ---------- Any-File Attachments & Workspace Skills ----------

function renderFileAttachmentsDraft() {
  const box = $('fileAttachDraft');
  if (!box) return;
  const html = state.fileAttachments.length
    ? `<div class="diff-chips-list">${state.fileAttachments.map((f, idx) => {
        const sizeLbl = f.uploading ? 'uploading…' : f.size >= 1024 ? `${(f.size / 1024).toFixed(1)} KB` : `${f.size} B`;
        return `<span class="diff-chip file-attach-chip">
          ${iconSvg('paperclip')}<span>${escHtml(f.filename)}</span>
          <span class="mono-meta">${sizeLbl}</span>
          <button type="button" class="diff-chip-remove" data-remove-file-attach="${idx}" aria-label="Remove ${escHtml(f.filename)}">&times;</button>
        </span>`;
      }).join('')}</div>`
    : '';
  box.classList.toggle('hidden', !html);
  patchHtml(box, html);
}

async function attachAnyFiles(fileList, target = 'room') {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const images = files.filter((f) => ALLOWED_IMAGE_TYPES.has(f.type));
  const others = files.filter((f) => !ALLOWED_IMAGE_TYPES.has(f.type));
  if (images.length) attachImageFiles(images, target);
  if (!others.length || target !== 'room') return;
  for (const file of others.slice(0, 6)) {
    if (file.size > 5 * 1024 * 1024) { showToast(`${file.name} exceeds the 5 MB attachment limit.`, 'error'); continue; }
    const entry = { id: null, filename: file.name, mime: file.type || 'application/octet-stream', size: file.size, uploading: true };
    state.fileAttachments.push(entry);
    renderFileAttachmentsDraft();
    try {
      const b64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
        reader.onerror = () => reject(new Error('Could not read file'));
        reader.readAsDataURL(file);
      });
      const res = await postJson('/api/attachments', { workspace_id: state.workspaceId || 'default', filename: file.name, mime: file.type || 'text/plain', data: b64, content_base64: b64 });
      const att = res?.attachment || res;
      Object.assign(entry, { id: att.id, text_preview: att.text_preview || '', uploading: false });
      renderFileAttachmentsDraft();
    } catch (err) {
      state.fileAttachments = state.fileAttachments.filter((x) => x !== entry);
      renderFileAttachmentsDraft();
      showToast(`Upload failed (${file.name}): ${err.message}`, 'error');
    }
  }
}

let skillsRequest = 0;
let routinesRequest = 0;
const routineDrafts = new Map();
const pendingRoutines = new Set();

async function loadWorkspaceSkills() {
  const ws = state.workspaceId || 'default', request = ++skillsRequest;
  const res = await api(`/api/skills?workspace=${encodeURIComponent(ws)}`).catch(() => null);
  if (ws !== state.workspaceId || request !== skillsRequest) return false;
  state.skills = Array.isArray(res?.skills) ? res.skills : [];
  return Array.isArray(res?.skills);
}

const routineDraftKey = (kind, workspace = state.workspaceId) => `${workspace}:${kind}`;

function syncRoutineFields(form) {
  const type = form.elements.trigger_type.value, scheduled = type === 'cron', custom = form.elements.repeat.value === 'custom', script = form.elements.action_type.value === 'command';
  const visible = { cron: scheduled, custom: scheduled && custom, time: scheduled && !custom, watch: type === 'file_watch', hook: type === 'hook', agent: !script, prompt: !script, command: script };
  for (const [name, show] of Object.entries(visible)) {
    const field = form.querySelector(`[data-auto-field-${name}]`);
    field.classList.toggle('hidden', !show);
    const input = field.querySelector('input,textarea');
    if (input) input.required = show;
  }
}

function renderAutomationsUI() {
  const view = $('viewAutomations');
  if (!view || state.view !== 'automations') return;
  const active = view.contains(document.activeElement) ? document.activeElement : null;
  const editing = active?.form && active.name ? { name: active.name, start: active.selectionStart, end: active.selectionEnd } : null;
  const wasTab = active?.dataset.autoTab, scrollTop = view.scrollTop;
  view.setAttribute('aria-busy', String(state.automationsLoading));
  view.innerHTML = renderAutomationsView({
    activeTab: state.automationsTab, automations: state.automations, runs: state.automationRuns, skills: state.skills,
    channels: workspaceChannels().length ? workspaceChannels() : [{ name: defaultChannelForWorkspace(), display_name: 'general' }],
    agents: runnerSnapshot().agents || [], showCreateForm: routineDrafts.has(routineDraftKey('routine')),
    showSkillForm: routineDrafts.has(routineDraftKey('skill')), loading: state.automationsLoading,
    unavailable: state.automationsUnavailable, status: state.automationStatus, pending: pendingRoutines,
  });
  const form = view.querySelector('form');
  if (form) {
    const routine = form.hasAttribute('data-auto-create-form'), key = routineDraftKey(routine ? 'routine' : 'skill');
    for (const [name, value] of Object.entries(routineDrafts.get(key) || {})) {
      const input = form.elements.namedItem(name);
      if (input) { if (input.type === 'checkbox') input.checked = value === 'on'; else input.value = value; }
    }
    if (routine) syncRoutineFields(form);
    form.querySelector('[type="submit"]').disabled = pendingRoutines.has(key);
    if (editing) {
      const input = form.elements.namedItem(editing.name);
      input?.focus({ preventScroll: true });
      if (input && editing.start != null) input.setSelectionRange(editing.start, editing.end);
    }
  }
  if (wasTab) view.querySelector('[data-auto-tab][aria-selected="true"]')?.focus({ preventScroll: true });
  if (active?.hasAttribute('data-auto-refresh')) view.querySelector('[data-auto-refresh]')?.focus({ preventScroll: true });
  view.scrollTop = scrollTop;
}

async function loadAutomationsData() {
  const ws = state.workspaceId || 'default', query = encodeURIComponent(ws), request = ++routinesRequest;
  state.automationsLoading = true;
  state.automationsUnavailable = [];
  renderAutomationsUI();
  const [items, history, skillsLoaded] = await Promise.all([
    api(`/api/automations?workspace=${query}`).catch(() => null),
    api(`/api/automations/runs?workspace=${query}&limit=50`).catch(() => null),
    loadWorkspaceSkills(),
  ]);
  if (request !== routinesRequest || ws !== state.workspaceId) return;
  state.automationsLoading = false;
  state.automationStatus = items?.status || null;
  if (!Array.isArray(items?.automations)) state.automationsUnavailable.push('routines');
  if (!Array.isArray(history?.runs)) state.automationsUnavailable.push('inbox');
  if (!skillsLoaded) state.automationsUnavailable.push('skills');
  state.automations = Array.isArray(items?.automations) ? items.automations : [];
  const ids = new Set(state.automations.map((a) => a.id));
  state.automationRuns = Array.isArray(history?.runs) ? history.runs.filter((r) => (r.workspace_id ? r.workspace_id === ws : ids.has(r.automation_id))) : [];
  renderAutomationsUI();
}

function bindAutomationsEvents() {
  const view = $('viewAutomations');
  if (!view) return;
  const saveDraft = (e) => {
    const form = e.target.form;
    if (!form) return;
    const routine = form.hasAttribute('data-auto-create-form');
    if (routine && e.type === 'change') syncRoutineFields(form);
    routineDrafts.set(routineDraftKey(routine ? 'routine' : 'skill'), Object.fromEntries(new FormData(form)));
  };
  on(view, 'input', saveDraft);
  on(view, 'change', saveDraft);
  on(view, 'keydown', (e) => {
    const tab = e.target.closest('[data-auto-tab]');
    if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const tabs = [...view.querySelectorAll('[data-auto-tab]')];
    const i = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (tabs.indexOf(tab) + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    tabs[i].click();
  });
  delegate(view, 'click', [
    ['[data-auto-tab]', (tab) => { state.automationsTab = tab.dataset.autoTab; renderAutomationsUI(); view.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true }); }],
    ['[data-auto-refresh]', () => loadAutomationsData()],
    ['[data-auto-toggle-form], [data-skill-toggle-form]', (toggle) => {
      const routine = toggle.dataset.autoToggleForm != null, open = (toggle.dataset.autoToggleForm ?? toggle.dataset.skillToggleForm) === '1';
      const key = routineDraftKey(routine ? 'routine' : 'skill');
      if (open) routineDrafts.set(key, {}); else routineDrafts.delete(key);
      renderAutomationsUI();
      view.querySelector(open ? 'form [name="name"]' : '[data-auto-toggle-form="1"], [data-skill-toggle-form="1"]')?.focus();
    }],
    ['[data-skill-use]', (b) => {
      switchView('chat');
      const box = $('msgInput'), prefix = `/${b.dataset.skillUse} `;
      if (!box.value.startsWith(prefix)) box.value = prefix + box.value;
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    }],
    ['[data-jump-seq]', (b) => jumpToMessageInChannel(Number(b.dataset.jumpSeq), b.dataset.runChannel)],
    ['[data-auto-run], [data-auto-toggle-enabled], [data-auto-delete], [data-skill-delete]', async (button) => {
      const { autoRun, autoToggleEnabled, autoDelete, skillDelete, enabled } = button.dataset;
      if ((autoDelete || skillDelete) && !armDestructiveButton(button)) return;
      const ws = state.workspaceId, id = autoRun || autoToggleEnabled || autoDelete || skillDelete;
      const key = `${autoRun ? 'run' : skillDelete ? 'skill-delete' : 'change'}:${id}`;
      if (pendingRoutines.has(key)) return;
      pendingRoutines.add(key);
      button.disabled = true;
      const url = `/api/automations/${encodeURIComponent(id)}`;
      try {
        if (autoRun) {
          const response = await postJson(`${url}/run`, {});
          if (ws !== state.workspaceId) return;
          if (response.skipped && response.reason === 'already_running') showToast('This routine is already running.', 'info');
          else if (!response.ok || response.skipped) showToast(response.run?.error || response.reason || 'Routine failed. Check Runs for details.', 'error');
          else showToast(state.automations.find((a) => a.id === autoRun)?.action_type === 'agent' ? 'Message posted' : 'Command completed', 'success');
        } else if (autoToggleEnabled) await patchJson(url, { enabled: enabled !== '1' });
        else {
          await delJson(skillDelete ? `/api/skills/${encodeURIComponent(id)}?workspace=${encodeURIComponent(ws)}` : url);
          if (ws === state.workspaceId) showToast(skillDelete ? 'Skill removed' : 'Routine deleted', 'info');
        }
      } catch (err) { if (ws === state.workspaceId) showToast(err.message, 'error'); }
      finally { pendingRoutines.delete(key); if (ws === state.workspaceId) await loadAutomationsData(); }
    }],
  ]);
  delegate(view, 'submit', [['[data-auto-create-form], [data-skill-create-form]', async (form, e) => {
    e.preventDefault();
    const ws = state.workspaceId, routine = form.hasAttribute('data-auto-create-form'), key = routineDraftKey(routine ? 'routine' : 'skill', ws);
    if (pendingRoutines.has(key)) return;
    const draft = routineDrafts.get(key), fields = new FormData(form), val = (n) => String(fields.get(n) || '').trim();
    const trigger = val('trigger_type'), script = val('action_type') === 'command';
    const payload = { workspace_id: ws, name: val('name'), prompt: script ? '' : val('prompt') };
    if (routine) {
      const cron = trigger === 'cron' ? scheduleExpression(val('repeat'), val('time'), val('cron_expr')) : '';
      if (trigger === 'cron' && !cron) return showToast('Choose a time or enter a cron expression.', 'error');
      Object.assign(payload, {
        trigger_type: trigger,
        cron_expr: cron,
        watch_glob: trigger === 'file_watch' ? val('watch_glob') : '',
        hook_event: trigger === 'hook' ? val('hook_event') : '',
        action_type: script ? 'command' : 'agent',
        channel: val('channel'),
        agent_id: script ? '' : val('agent_id'),
        command: script ? val('command') : '',
        worktree: fields.has('worktree'),
      });
    } else Object.assign(payload, { description: val('description'), kind: 'skill' });
    pendingRoutines.add(key);
    form.querySelector('[type="submit"]').disabled = true;
    try {
      const result = await postJson(routine ? '/api/automations' : '/api/skills', payload);
      if (routineDrafts.get(key) === draft) routineDrafts.delete(key);
      if (ws === state.workspaceId) showToast(routine ? `Created routine “${payload.name}”` : `Saved skill /${result.skill?.id || payload.name}`, 'success');
    } catch (err) { if (ws === state.workspaceId) showToast(err.message, 'error'); }
    finally { pendingRoutines.delete(key); if (ws === state.workspaceId) await loadAutomationsData(); }
  }]]);
}

// ---------- Turn Actions Dialog (Rewind, Fork, Save Skill, New Worktree) ----------

function openTurnActionDialog({ title, desc, bodyHtml, onSubmit }) {
  const dlg = $('turnActionDialog');
  if (!dlg) return;
  setText('turnActionTitle', title);
  setText('turnActionDesc', desc || '');
  const body = $('turnActionBody');
  body.innerHTML = bodyHtml;
  const form = body.querySelector('form');
  if (form && typeof onSubmit === 'function') {
    on(form, 'submit', async (e) => {
      e.preventDefault();
      if ((await onSubmit(form)) !== false && form.isConnected) dlg.close();
    });
  }
  onClick(body.querySelector('[data-cancel-turn-action]'), () => dlg.close());
  if (!dlg.open) dlg.showModal();
  body.querySelector('input, select, textarea, button')?.focus();
  return form;
}

function openRewindDialog(seq, checkpointRef = '') {
  const ch = findLoadedMessageBySeq(seq)?.channel || composerChannel(), inWorktree = Boolean(state.channelWorktrees[ch]?.worktree_path);
  const defaultFiles = Boolean(checkpointRef && inWorktree);
  openTurnActionDialog({
    title: `Undo back to #${seq}`,
    desc: 'Roll back file edits and/or chat history to before this reply without touching Git commands.',
    bodyHtml: `<form class="turn-action-form">
      <label class="check-row"><input type="radio" name="mode" value="chat"${defaultFiles ? '' : ' checked'} />
        <span><strong>Undo chat only</strong> (keep current files on disk)</span></label>
      <label class="check-row"><input type="radio" name="mode" value="files_and_chat"${defaultFiles ? ' checked' : ''}${checkpointRef ? '' : ' disabled'} />
        <span><strong>Undo file edits + chat</strong>${checkpointRef
          ? (inWorktree ? ' (restores isolated worktree snapshot)' : ' (restores files saved before this turn)')
          : ' (no file snapshot recorded for this turn)'}</span></label>
      <div class="form-actions">
        <button type="button" class="btn-secondary btn-sm" data-cancel-turn-action="1">Cancel</button>
        <button type="submit" class="btn-primary btn-sm">Undo</button>
      </div>
    </form>`,
    async onSubmit(form) {
      const mode = form.querySelector('input[name="mode"]:checked')?.value || 'chat';
      const { ok } = await withToast(async () => {
        const res = await postJson('/api/git/checkpoints/rewind', { channel: ch, workspace: state.workspaceId, ref: checkpointRef || undefined, mode, up_to_seq: seq });
        await loadMessages();
        refreshSplitRoomSoon(ch);
        const revertedPrompt = res?.reverted_prompt || res?.prompt || '';
        if (revertedPrompt && ch !== composerChannel()) { state.drafts = saveChannelDraft(window.localStorage, ch, revertedPrompt, state.workspaceId); renderChannels(); }
        else if (revertedPrompt) { const box = $('msgInput'); box.value = revertedPrompt; syncComposerRows(box, 2, 8); persistCurrentDraft(ch); box.focus(); }
        if (state.diffOpen) refreshDiffDrawer();
      }, { okMsg: mode === 'files_and_chat' ? `Undid file edits and chat back to #${seq}` : `Undid chat back to #${seq}` });
      return ok;
    },
  });
}

function openForkDialog(seq) {
  const ch = findLoadedMessageBySeq(seq)?.channel || composerChannel(), suggested = `${channelLabel(ch)}-fork-${seq}`;
  openTurnActionDialog({
    title: `Fork room from #${seq}`,
    desc: 'Branch this conversation up to this turn into a new room to try another model or approach.',
    bodyHtml: `<form class="turn-action-form">
      <label class="field-label"><span>New room name</span>
        <input class="field-input mono-input" name="name" type="text" required maxlength="64" value="${escHtml(suggested)}" /></label>
      ${state.gitStatus?.isGit ? '<label class="check-row"><input type="checkbox" name="worktree" /><span>Also create an isolated Git worktree for the forked room</span></label>' : ''}
      <div class="form-actions">
        <button type="button" class="btn-secondary btn-sm" data-cancel-turn-action="1">Cancel</button>
        <button type="submit" class="btn-primary btn-sm">Fork room</button>
      </div>
    </form>`,
    async onSubmit(form) {
      const name = form.querySelector('input[name="name"]')?.value?.trim() || suggested;
      const worktree = form.querySelector('input[name="worktree"]')?.checked === true;
      const { ok } = await withToast(async () => {
        const res = await postJson(`/api/channels/${encodeURIComponent(ch)}/fork`, { up_to_seq: seq, name, worktree, workspace_id: state.workspaceId });
        await refreshChannels();
        const target = res?.channel?.name || res?.channel || name;
        if (target) selectChannel(target);
        return target;
      }, { okMsg: (target) => `Forked #${channelLabel(ch)} into #${channelLabel(target)}` });
      return ok;
    },
  });
}

function openPrReview(num, agent, scope, { pr, review }) {
  const { items, warnings } = review;
  const key = prDraftKey();
  const labels = { check: 'Failed check', thread: 'Open discussion', comment: 'Comment' };
  const form = openTurnActionDialog({
    title: `Review feedback for PR #${num}`,
    desc: [scope.repo, pr.headRefName, pr.title].filter(Boolean).join(' · '),
    bodyHtml: `<form class="turn-action-form pr-review-form">
      ${warnings.map((w) => `<p class="review-note">${escHtml(w)}</p>`).join('')}
      ${items.length ? `<div class="pr-review-items" role="group" aria-label="Choose feedback">
        ${items.map((item, i) => `<label class="check-row">
          <input type="checkbox" name="item" value="${i}"${item.kind === 'check' ? ' checked' : ''}>
          <span><small>${labels[item.kind]}</small><strong>${escHtml(item.label)}</strong>
          <span>${escHtml(item.detail)}</span></span>
        </label>`).join('')}
      </div>
      <details><summary>Preview selection</summary><pre class="review-preview" tabindex="0"></pre></details>
      <p class="review-note" role="status"></p>` : '<p class="review-note">No feedback items returned for this PR.</p>'}
      <div class="form-actions">
        <button type="button" class="btn-secondary btn-sm" data-cancel-turn-action>Close</button>
        ${items.length ? '<button type="button" class="btn-secondary btn-sm" data-copy>Copy</button>' : ''}
        ${agent && items.length ? `<button type="submit" class="btn-primary btn-sm">Post to @${escHtml(agent)}</button>` : ''}
      </div>
    </form>`,
    async onSubmit() {
      if (!send || send.disabled) return false;
      if (key !== prDraftKey() || !availableGitHubAgents().includes(agent)) {
        note.textContent = 'The room or recipient changed. Reopen this review.';
        return false;
      }
      const selection = selected();
      form.inert = true;
      try {
        const result = await sendPrFeedback(num, { ...scope, agent, selection, review_id: review.id });
        if (!result.ok) throw new Error(result.error || 'Could not post feedback.');
        showToast(`Posted PR #${num} feedback in #${channelLabel(scope.channel)}`, 'success');
        return true;
      } catch (err) {
        note.classList.add('is-error');
        note.textContent = err.message;
        return false;
      } finally {
        form.inert = false;
      }
    },
  });
  const send = form.querySelector('[type=submit]');
  if (!items.length) return;
  const copy = form.querySelector('[data-copy]');
  const note = form.querySelector('[role=status]');
  const preview = form.querySelector('pre');
  const selected = () => [...form.querySelectorAll('input:checked')].map((el) => Number(el.value));
  function update() {
    const selection = selected();
    const message = prReviewMessage(review, selection);
    preview.textContent = message;
    copy.disabled = !message;
    if (send) send.disabled = !message || message.length > 16000;
    note.classList.toggle('is-error', message.length > 16000);
    note.textContent = message.length > 16000 ? 'Choose fewer items to post or copy the full selection.'
      : !message ? 'Select a check or comment to continue.'
      : selection.length + ' selected.' + (agent ? ` Posting shares these items in #${channelLabel(scope.channel)}.` : '');
  }
  copy.addEventListener('click', async () => {
    if (!await copyToClipboard(preview.textContent, 'Copied PR feedback')) {
      form.querySelector('details').open = true;
      preview.focus();
      window.getSelection().selectAllChildren(preview);
      note.textContent = 'Clipboard unavailable. Copy the selected text manually.';
    }
  });
  form.addEventListener('change', update);
  update();
}

function handoffScope() {
  const root = state.threadData?.root;
  return root ? { channel: root.channel, reply_to: root.seq } : { channel: composerChannel(), reply_to: state.replyTo || undefined };
}

async function executeThreadHandoff({ to_agent, prompt = '', context_id }, scope = handoffScope()) {
  if (isTeammateSession()) { showToast('Only the owner can hand off work.', 'error'); return false; }
  const result = await handoffAgentRun({ ...scope, to_agent, prompt, context_id });
  if (!result?.queued) throw new Error(`Could not queue the handoff to @${to_agent}. ${result?.reason || 'Try again.'}`);
  showToast(`Handoff queued for @${to_agent}`, 'success', 3600);
  return true;
}

function openHandoffDialog(scope = handoffScope()) {
  if (isTeammateSession()) return;
  const { channel, reply_to } = scope;
  const targets = eligibleManagedAgents(channel).filter(({ config }) => config.id !== scope.from_agent);
  let contextId, contextText = '', revision = 0;
  const form = openTurnActionDialog({
    title: reply_to ? `Hand off thread #${reply_to}` : `Hand off #${channelLabel(channel)}`,
    desc: reply_to
      ? `Review the history from this thread in #${channelLabel(channel)}. Other runs will keep working.`
      : 'This includes recent messages from the whole room. Open a thread to narrow it down.',
    bodyHtml: `<form class="turn-action-form">
      <div class="handoff-options">
        <label class="field-label"><span>Destination</span><select class="field-select" name="to_agent">${targets.map(({ config: c }) => `<option value="${escHtml(c.id)}">@${escHtml(c.id)} · ${escHtml(c.model || PROVIDER_NAMES[c.provider] || c.provider)}</option>`).join('')}<option value="">Copy for another app</option></select></label>
        <label class="field-label"><span>History</span><select class="field-select" name="history"><option value="full">${reply_to ? 'Goal + recent replies' : 'Recent messages'}</option><option value="compact">${reply_to ? 'Goal + last 5 replies' : 'Last 5 messages'}</option></select></label>
      </div>
      <label class="check-row"><input type="checkbox" name="work" ${targets.length ? 'checked' : ''}>Include claimed scopes and recorded file changes</label>
      <div class="review-heading"><strong>Handoff context</strong><button type="button" class="btn-secondary btn-xs" data-refresh>Refresh</button></div>
      <pre class="review-preview" tabindex="0" aria-label="Handoff context"></pre>
      <p class="review-note" role="status"></p>
      <label class="field-label"><span>Instructions (optional)</span><textarea class="field-textarea" name="prompt" rows="3" maxlength="16000" placeholder="What should the next agent check or finish?"></textarea></label>
      <div class="form-actions"><button type="button" class="btn-secondary btn-sm" data-cancel-turn-action>Cancel</button><button type="submit" class="btn-primary btn-sm" disabled>Hand off</button></div>
    </form>`,
    async onSubmit() {
      if (!contextId || submit.disabled) return false;
      submit.disabled = select.disabled = refresh.disabled = work.disabled = history.disabled = form.elements.prompt.disabled = true;
      try {
        const prompt = form.elements.prompt.value.trim();
        if (!select.value) {
          const text = contextText + (prompt ? '\n\nNext instructions:\n' + prompt : '');
          if (!await copyToClipboard(text, 'Handoff copied')) {
            preview.textContent = text;
            preview.focus();
            const range = document.createRange();
            range.selectNodeContents(preview);
            window.getSelection().removeAllRanges();
            window.getSelection().addRange(range);
            status.textContent = 'Clipboard unavailable. Copy the selected text manually.';
            return false;
          }
          return true;
        }
        return await executeThreadHandoff({ to_agent: select.value, prompt, context_id: contextId }, options());
      } catch (err) {
        if (err.status === 409) contextId = null;
        status.textContent = err.message;
        status.classList.add('is-error');
        return false;
      } finally {
        select.disabled = refresh.disabled = work.disabled = history.disabled = form.elements.prompt.disabled = false;
        submit.disabled = !contextId;
      }
    },
  });
  const { to_agent: select, work, history, prompt: promptEl } = form.elements;
  const options = () => ({ ...scope, compact: history.value === 'compact', include_work: work.checked });
  const preview = form.querySelector('pre'), status = form.querySelector('[role="status"]'), submit = form.querySelector('[type="submit"]'), refresh = form.querySelector('[data-refresh]');
  async function loadPreview() {
    const request = ++revision;
    contextId = null; submit.disabled = true; submit.textContent = select.value ? 'Hand off' : 'Copy handoff';
    status.classList.remove('is-error'); status.textContent = 'Preparing context…'; contextText = preview.textContent = '';
    try {
      const data = select.value ? await handoffAgentRun({ ...options(), to_agent: select.value }, { preview: true }) : await postJson('/api/handoff/brief', options());
      if (request !== revision || !form.isConnected) return;
      if (!data.context || (select.value && !data.context_id)) throw new Error('No preview available. Refresh before handing off.');
      contextId = data.context_id || 'clipboard';
      contextText = preview.textContent = data.context;
      preview.scrollTop = 0;
      status.textContent = `${data.context_chars.toLocaleString()} characters. ${select.value ? 'The agent also uses its session and saved memory. Your instructions appear in the room.' : 'Review for private details. Copying includes your instructions and starts no runs.'}`;
      submit.disabled = false;
    } catch (err) {
      if (request === revision) { status.classList.add('is-error'); status.textContent = err.message; }
    }
  }
  on(select, 'change', () => { work.checked = Boolean(select.value); loadPreview(); });
  on(work, 'change', loadPreview);
  on(history, 'change', loadPreview);
  on(promptEl, 'input', () => {
    if (!select.value && preview.textContent !== contextText) { preview.textContent = contextText; status.textContent = 'Copy again to include your updated instructions.'; }
  });
  onClick(refresh, loadPreview);
  loadPreview();
}

function openSaveSkillDialog(seq) {
  const m = state.messages.find((x) => Number(x.seq) === Number(seq));
  const defaultName = (m?.subject || `turn-${seq}`).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || `skill-${seq}`;
  openTurnActionDialog({
    title: `Save #${seq} as Skill`,
    desc: 'Save this reply as a SKILL.md file. Reuse it through slash commands or MCP in your connected apps.',
    bodyHtml: `<form class="turn-action-form">
      <label class="field-label"><span>Skill name (slash slug)</span>
        <input class="field-input mono-input" name="name" type="text" required maxlength="64" value="${escHtml(defaultName)}" /></label>
      <label class="field-label"><span>Short description</span>
        <input class="field-input" name="description" type="text" maxlength="160" placeholder="When should agents invoke this skill?" /></label>
      <div class="form-actions">
        <button type="button" class="btn-secondary btn-sm" data-cancel-turn-action="1">Cancel</button>
        <button type="submit" class="btn-primary btn-sm">Save Skill</button>
      </div>
    </form>`,
    async onSubmit(form) {
      const name = form.querySelector('input[name="name"]')?.value?.trim() || defaultName;
      const description = form.querySelector('input[name="description"]')?.value?.trim() || '';
      const { ok } = await withToast(async () => {
        await postJson(`/api/messages/${encodeURIComponent(seq)}/save-skill`, { name, description, kind: 'skill', workspace_id: state.workspaceId });
        await loadWorkspaceSkills();
      }, { okMsg: `Saved skill /${name}` });
      return ok;
    },
  });
}

function openNewWorktreeQuickDialog() {
  const ch = composerChannel(), slugDefault = channelLabel(ch).replace(/[^a-z0-9_-]/gi, '-').slice(0, 32) || 'feature';
  openTurnActionDialog({
    title: 'New isolated worktree',
    desc: `Create an isolated Git branch and bind #${channelLabel(ch)} to it so agents work without disturbing your main tree.`,
    bodyHtml: `<form class="turn-action-form">
      <label class="field-label"><span>Worktree slug</span>
        <input class="field-input mono-input" name="slug" type="text" required maxlength="48" value="${escHtml(slugDefault)}" /></label>
      <label class="field-label"><span>Base branch (optional)</span>
        <input class="field-input mono-input" name="base" type="text" maxlength="64" placeholder="${escHtml(state.gitStatus?.branch || 'current HEAD')}" /></label>
      <div class="form-actions">
        <button type="button" class="btn-secondary btn-sm" data-cancel-turn-action="1">Cancel</button>
        <button type="submit" class="btn-primary btn-sm">Create &amp; Bind</button>
      </div>
    </form>`,
    async onSubmit(form) {
      const slug = form.querySelector('input[name="slug"]')?.value?.trim() || slugDefault;
      const base = form.querySelector('input[name="base"]')?.value?.trim() || '';
      const { ok } = await withToast(async () => {
        const created = await postJson('/api/worktrees', { agent: activeTerminalAgent() || state.currentSender || 'room', slug, base_branch: base || undefined, workspace_id: state.workspaceId });
        const wt = created?.worktree || created;
        if (wt && ch && ch !== 'all') {
          const binding = { worktree_id: wt.id || slug, worktree_path: wt.path || '', branch: wt.branch || '' };
          await putJson(`/api/channels/${encodeURIComponent(ch)}/worktree`, { workspace_id: state.workspaceId, ...binding });
          state.channelWorktrees[ch] = binding;
        }
        await Promise.all([loadWorktrees(), loadGitStatus()]);
        renderChannels();
        return wt?.branch || slug;
      }, { okMsg: (br) => `#${channelLabel(ch)} now works in ${br}` });
      return ok;
    },
  });
}

// ---------- Inline Composer Kitchen Bar, Kitchen Inspector & Command Board ----------

function contextTime(value) {
  return Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString([], { dateStyle: 'short', timeStyle: 'medium' }) : '';
}

function contextDetails(context) {
  const meter = context.pct == null ? '' :
    `<progress class="usage-meter ${context.tone}" aria-label="${context.kind}" max="100" value="${context.pct}"></progress>`;
  const counts = context.capacity ? `<dl class="context-counts">
    <dt>${context.kind} (tokens)</dt><dd>${context.used.toLocaleString()}</dd>
    <dt>Estimated remaining</dt><dd>${(context.capacity - context.used).toLocaleString()}</dd>
    <dt>Capacity</dt><dd>${context.capacity.toLocaleString()}</dd>
  </dl><div class="modal-desc">${escHtml(context.origin)}</div>` : `<div>${escHtml(context.detail)}</div>`;
  const updated = contextTime(context.observedAt);
  const compacted = contextTime(context.autoCompactedAt);
  return meter + counts +
    (updated ? `<div class="modal-desc">Measured ${escHtml(updated)}</div>` : '') +
    (compacted ? `<div class="modal-desc">Automatically compacted · ${escHtml(compacted)}</div>` : '');
}

function openContextDetails(id) {
  const snap = runnerSnapshot(), channel = composerChannel();
  const agent = snap.agents.find((a) => a.config.id === id);
  const live = snap.live.find((r) => r.agent === id);
  const context = channelContext(agent?.config, channel, live, savedContext(id, channel, state.workspaceId || 'default'));
  if (!context) return;
  const { revision } = context;
  const description = [`@${id}`, `#${channelLabel(channel)}`, context.previous ? 'Last turn' : 'Current turn', context.model].filter(Boolean).join(' · ');
  const form = openTurnActionDialog({
    title: `Context window · ${context.label}`,
    desc: description,
    bodyHtml: `<form class="turn-action-form context-review">
      <div class="context-details">${contextDetails(context)}</div>
      <p role="status" class="modal-desc">${revision
        ? 'Restarting saves short excerpts of up to 12 recent messages to agent memory. The next turn starts a fresh session. The room keeps its messages.'
        : live ? 'You can restart the session when the agent is idle.' : ''}</p>
      <div class="form-actions">
        <button type="button" class="btn-secondary btn-sm" data-cancel-turn-action="1">Close</button>
        ${revision ? '<button type="submit" class="btn-primary btn-sm">Save excerpts and restart</button>' : ''}
      </div>
    </form>`,
    onSubmit: async (form) => {
      const submit = form.querySelector('[type="submit"]');
      if (!revision || !submit || submit.disabled) return false;
      submit.disabled = true;
      submit.textContent = 'Saving…';
      try {
        await compactAgentSession(id, channel, revision);
        showToast(`Saved excerpts for @${id} in #${channelLabel(channel)}. The next turn starts fresh.`, 'success');
        return true;
      } catch (err) {
        submit.remove();
        setText(form.querySelector('[role="status"]'), err.message);
        return false;
      }
    },
  });
  if (!form) return;
  // Never silently retarget an existing confirmation to a different session.
  const dialog = $('turnActionDialog');
  const refresh = (agentId, ch, next) => {
    if (!dialog.open || !form.isConnected || form.querySelector('[type="submit"]:disabled')) return;
    if (agentId !== id || ch !== channel || !next || next.runId !== context.runId ||
        next.previous !== context.previous || next.revision !== revision) {
      form.querySelector('[type="submit"]')?.remove();
      setText('turnActionTitle', 'Context reading expired');
      form.querySelector('.context-details').replaceChildren();
      setText(form.querySelector('[role="status"]'), 'This reading has changed or expired. Close and reopen the meter to review the latest context.');
      refreshContextReview = null;
    } else if (!context.previous) {
      setText('turnActionTitle', `Context window · ${next.label}`);
      patchHtml(form.querySelector('.context-details'), contextDetails(next));
    }
  };
  refreshContextReview = refresh;
  on(dialog, 'close', () => { if (refreshContextReview === refresh) refreshContextReview = null; }, { once: true });
}
let refreshContextReview = null;

// A focused native picker must stay mounted while usage events update the meter.
function patchFocusedMeter(wrap, id, context, hasSession) {
  const bar = wrap.querySelector('[data-active-chef]');
  const actions = bar?.querySelector('.kitchen-bar-actions');
  if (!actions || bar.dataset.activeChef !== id) return;
  setHidden(bar.querySelector('.kitchen-new-session'), !hasSession);
  const old = actions.querySelector('[data-context-agent]');
  if (!context) { old?.remove(); return; }
  const template = document.createElement('template');
  template.innerHTML = renderContextMeter(id, context);
  const next = template.content.firstElementChild;
  if (!old) actions.prepend(next);
  else if (!old.isEqualNode(next)) {
    old.className = next.className;
    old.title = next.title;
    old.setAttribute('aria-label', next.getAttribute('aria-label'));
    old.replaceChildren(...next.childNodes);
  }
}

function renderKitchenBarUI(committedSelect = null) {
  const wrap = $('kitchenBar');
  if (!wrap) return;
  const snap = runnerSnapshot();
  if (state.view !== 'chat' || !snap.enabled || isTeammateSession()) return wrap.classList.add('hidden');
  let dismissed = false;
  try { dismissed = localStorage.getItem('ahub_kitchen_discovery_dismissed') === '1'; } catch { /* ignore */ }
  if (!snap.agents.length && (state.uiMode === 'simple' || dismissed)) {
    wrap.classList.add('hidden');
    lastHtmlCache.set(wrap, '');
    return;
  }
  const chef = resolveActiveChef($('msgInput').value, { selectedChefId: state.selectedChefId, managedAgents: snap.agents });
  if (state.uiMode === 'simple' && !composerRecipients($('msgInput').value).recipients.some((r) => r.id === chef?.config.id)) {
    wrap.classList.add('hidden');
    lastHtmlCache.set(wrap, '');
    return;
  }
  const liveRun = chef ? snap.live.find((r) => r.agent === chef.config.id) || null : null;
  const ch = composerChannel();
  const id = chef?.config.id;
  const saved = savedContext(id, ch, state.workspaceId || 'default');
  const hasSession = Boolean(saved?.has_session && saved.instance_uid === chef?.config.uid);
  const context = channelContext(chef?.config, ch, liveRun, saved);
  refreshContextReview?.(id, ch, context);
  if (wrap.contains(document.activeElement) && committedSelect !== document.activeElement) {
    patchFocusedMeter(wrap, id, context, hasSession);
    resetHtmlCache(wrap);
    return;
  }
  const html = renderKitchenBar({
    chef, managedAgents: snap.agents, providerInfo: snap.info, liveRun, runnersEnabled: snap.enabled, uiMode: state.uiMode, gitStatus: state.gitStatus,
    channelWorktree: state.channelWorktrees[ch] || null, worktrees: state.worktrees,
    planMode: Boolean(state.planModeByChannel[ch]), context, hasSession,
  });
  if (!html) { wrap.classList.add('hidden'); lastHtmlCache.set(wrap, ''); return; }
  wrap.classList.remove('hidden');
  // Native selects keep focus after committing. Refresh dependent controls immediately,
  // while leaving unrelated focus and open pickers alone on background updates.
  const restore = committedSelect && committedSelect === document.activeElement;
  if (html !== lastHtmlCache.get(wrap)) {
    const expandedFor = wrap.querySelector('.kitchen-options[open]')?.closest('[data-active-chef]')?.dataset.activeChef;
    wrap.innerHTML = html;
    const options = wrap.querySelector('.kitchen-options');
    if (options && expandedFor && expandedFor === chef?.config.id) options.open = true;
    if (restore) {
      const field = committedSelect.dataset.kitchenField;
      const selector = field ? `[data-kitchen-field="${CSS.escape(field)}"]` : committedSelect.dataset.togglePlanMode ? '[data-toggle-plan-mode]' : '[data-kitchen-select]';
      wrap.querySelector(selector)?.focus({ preventScroll: true });
    }
    lastHtmlCache.set(wrap, html);
  }
}

/** Plan on or off in one room. Off means the agent's own mode again, which can be Plan too. Returns whether the agent plans now. */
function togglePlanMode(agentId, ch) {
  const on = !state.planModeByChannel[ch];
  state.planModeByChannel[ch] = on;
  const own = runnerSnapshot().agents.find((a) => a.config.id === agentId)?.config.approvalMode;
  setChannelOverrides(agentId, ch, on ? { planMode: true, approvalMode: 'plan' } : { overrides: {} }).catch(() => {});
  return on || own === 'plan';
}

function renderKitchenInspectorUI() {
  if (!state.inspectedAgentId) return;
  const agent = state.agents.find((a) => a.id === state.inspectedAgentId);
  if (!agent) return closeKitchenInspector();
  const snap = runnerSnapshot();
  const managed = snap.agents.find((a) => a.config.id === agent.id) || null;
  const person = agent.metadata?.teammate ? 'Teammate' : agent.id === (state.publicConfig.defaultHuman || 'human') ? 'Owner' : '';
  setText('kitchenTitle', person || (state.uiMode === 'simple' ? 'AI' : 'Agent'));
  setText('kitchenSub', person ? agent.display_name || '' : managed ? 'Runs inside Agent Hub'
    : agent.metadata?.removed_at || agent.metadata?.retired_at ? 'Removed from Agent Hub' : 'Runs in its own app');
  keepTyping($('kitchenBody'), () => patchHtml('kitchenBody', renderKitchenInspector({
    agent, managed, reach: state.reachability?.agents?.find((r) => r.id === agent.id) || null, providerInfo: snap.info,
    claims: state.boardClaims.length ? state.boardClaims : state.claims,
    runs: state.inspectedData.runs || [], liveRun: snap.live.find((r) => r.agent === agent.id) || null,
    memory: state.inspectedData.memory || [],
    recentMessages: (state.boardMessages.length ? state.boardMessages : state.messages).filter((m) => m.sender === agent.id),
    defaultHuman: state.publicConfig.defaultHuman || 'human', viewer: activeActor(), currentChannel: state.channel,
    selectedDiffRunId: state.inspectedData.diffRunId || null, selectedDiff: state.inspectedData.diff || null,
    selectedOutputRunId: state.inspectedData.outputRunId || null, selectedOutput: state.inspectedData.output || null,
    usage: state.inspectedData.usage || state.boardUsage || null, rules: state.inspectedData.rules || [],
  })));
}

async function mutateExternalAgent(agentId, channel, reqFn, okMsgFn, variant) {
  const ch = channel && channel !== 'all' ? channel : null;
  const res = await reqFn(ch);
  if (Array.isArray(res.agents)) state.agents = agentsForViewer(res.agents);
  renderRoster();
  populateAgentControls();
  renderKitchenInspectorUI();
  if ($('settingsDialog')?.open) renderSettingsModal();
  showToast(okMsgFn(res, ch), variant, variant === 'info' ? 3200 : 2800);
}
const removeExternalAgent = (id, channel = null) => mutateExternalAgent(
  id, channel, (ch) => delJson(`/api/agents/${encodeURIComponent(id)}${ch ? `?channel=${encodeURIComponent(ch)}` : ''}`),
  (res) => res.mode === 'channel' ? `Removed @${id} from #${res.channel}` : `Removed @${id} from Hub${res.revoked_tokens ? ` (${res.revoked_tokens} token${res.revoked_tokens === 1 ? '' : 's'} revoked)` : ''}`, 'info',
);
const restoreExternalAgent = (id, channel = null) => mutateExternalAgent(
  id, channel, (ch) => postJson(`/api/agents/${encodeURIComponent(id)}/restore`, ch ? { channel: ch } : {}),
  (_res, ch) => (ch ? `Restored @${id} in #${ch}` : `Restored @${id} to Hub`), 'success',
);

/** `refresh` loads new data into open details and leaves the other panels alone. */
async function openKitchenInspector(agentId, { refresh = false } = {}) {
  if (!state.agents.some((a) => a.id === agentId)) return refresh ? undefined : showToast(`Agent @${agentId} not found`, 'error');
  if (!refresh) {
    if (state.inspectedAgentId == null) {
      rememberOpener('details');
      panelOpeners.detailsFromPeople = Boolean(panelOpeners.details?.closest('#rosterMode'));
    }
    state.inspectedAgentId = agentId;
    closeThread();
    if (state.diffOpen) closeDiffDrawer();
    if (state.browser.open) closeBrowserDrawer();
    state.inspectedData = { runs: [], memory: [] };
    for (const id of ['rosterMode', 'threadMode', 'diffMode']) setHidden(id, true);
    setHidden('kitchenMode', false);
    renderKitchenInspectorUI();
    if (window.innerWidth <= 1120) openRightDrawer();
    focusPanel($('closeKitchenBtn'));
  }

  const workspace = state.workspaceId;
  const tasks = [api(`/api/claims?status=all&workspace_id=${encodeURIComponent(workspace)}`).then((d) => { if (workspace === state.workspaceId) state.boardClaims = d.claims || []; }).catch(() => {})];
  if (runnerSnapshot().agents.some((a) => a.config.id === agentId)) {
    const enc = encodeURIComponent(agentId);
    for (const [url, key, pick] of [
      [`/api/runner/runs?agent=${enc}&limit=15`, 'runs', (d) => d.runs || []],
      [`/api/runner/agents/${enc}/memory`, 'memory', (d) => d.memory || []],
      ['/api/runner/usage?days=7', 'usage', (d) => d],
      [`/api/runner/rules?agent=${enc}`, 'rules', (d) => d.rules || []],
    ]) tasks.push(api(url).then((d) => { if (state.inspectedAgentId === agentId) state.inspectedData[key] = pick(d); }).catch(() => {}));
  }
  await Promise.all(tasks);
  if (state.inspectedAgentId === agentId) renderKitchenInspectorUI();
}

function closeKitchenInspector() {
  const row = document.querySelector(`#rosterList [data-person-menu="${CSS.escape(state.inspectedAgentId || '')}"]`);
  state.inspectedAgentId = null;
  state.inspectedData = { runs: [], memory: [] };
  setHidden('kitchenMode', true);
  if (!state.threadData) setHidden('rosterMode', false);
  returnFocus(panelOpeners.details, row);
}

function renderBoard() {
  updateDocumentTitle();
  if (state.view !== 'board') return;
  const snap = runnerSnapshot();
  const model = buildBoardModel({
    agents: state.agents, managed: managedAgentStates(), liveRuns: snap.live, approvals: snap.approvals, recovery: snap.recovery,
    claims: state.boardClaims.length ? state.boardClaims : state.claims,
    messages: state.boardMessages.length ? state.boardMessages : state.messages,
    findings: state.boardFindings.length ? state.boardFindings : state.findings,
    defaultHuman: state.publicConfig.defaultHuman || 'human', viewer: activeActor(), reachability: state.reachability,
  });
  const board = $('viewBoard');
  const html = renderBoardView(model, {
    channelLabel, defaultHuman: state.publicConfig.defaultHuman || 'human', runnersEnabled: snap.enabled, paused: snap.paused,
    usage: state.boardUsage || null, system: state.boardSystem || null, jobs: state.boardJobs || null,
    owner: !isTeammateSession(), showJobForm: Boolean(state.boardJobFormOpen), selectedJobId: state.boardJobLogsId || null, selectedJobLogs: state.boardJobLogs || null,
  });
  if (lastHtmlCache.get(board) === html) return;
  const template = document.createElement('template');
  template.innerHTML = html;
  const section = (n) => n.closest('.board-col')?.querySelector('h4')?.textContent || n.className;
  const expanded = new Set([...board.querySelectorAll('details[open]')].map(section));
  for (const n of template.content.querySelectorAll('details')) n.open = expanded.has(section(n));
  const form = board.querySelector('#boardJobForm'), active = document.activeElement, restoreFocus = form?.contains(active);
  if (form) template.content.querySelector('#boardJobForm')?.replaceWith(form);
  board.replaceChildren(template.content);
  lastHtmlCache.set(board, html);
  if (restoreFocus && active.isConnected) active.focus({ preventScroll: true });
}

let boardRequest = 0;
async function loadBoardData() {
  const request = ++boardRequest, workspace = state.workspaceId;
  try {
    const snap = runnerSnapshot(), wsQs = encodeURIComponent(workspace || 'default');
    const [claimsRes, msgsRes, findingsRes, usageRes, sysRes, jobsRes] = await Promise.all([
      api(`/api/claims?status=all&workspace_id=${wsQs}`),
      api(`/api/messages?limit=60&mark_read=false&workspace_id=${wsQs}`),
      api(`/api/findings?limit=20&workspace_id=${wsQs}`),
      snap.enabled ? api('/api/runner/usage?days=7').catch(() => null) : null,
      snap.enabled ? api('/api/runner/system').catch(() => null) : null,
      snap.enabled ? api('/api/runner/jobs').catch(() => null) : null,
    ]);
    if (request !== boardRequest || workspace !== state.workspaceId) return;
    state.boardClaims = claimsRes.claims || [];
    state.boardMessages = msgsRes.messages || [];
    state.boardFindings = findingsRes.findings || [];
    if (usageRes) state.boardUsage = usageRes;
    if (sysRes) state.boardSystem = sysRes;
    if (jobsRes) state.boardJobs = jobsRes.jobs || [];
  } catch { /* keep snapshot */ }
  renderBoard();
}

let threadLibrary;

function renderThreadDrawer() {
  if (state.threadData) keepTyping($('threadMessages'), paintThreadDrawer);
}

function paintThreadDrawer() {
  threadLibrary?.syncSaveButton();
  const { root, replies } = state.threadData, rs = messageRenderState();
  setText('threadTitle', `Thread #${root.seq}`);
  setHidden('threadHandoffBtn', isTeammateSession() || Boolean(root.deleted_at));
  setText('threadSub', `#${channelLabel(root.channel)} · ${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}`);
  setText('threadReplyAs', `Replying as @${state.currentSender}`);
  updateThreadNotifyBar();
  const compareTargets = getCompareTargets(root), blindRound = getBlindRound(root), isCompare = compareTargets.length >= 2;
  if (isCompare && state.threadCompareMode !== 'linear') {
    const lbl = blindRound
      ? (blindRound.status === 'revealed' ? `Blind compare · ${compareTargets.length} independent answers` : `Blind compare · ${compareTargets.length} agents (sealed)`)
      : `Comparing ${compareTargets.length} agents side by side`;
    const toolbar = `<div class="compare-toolbar">
      <span class="mono-meta">${escHtml(lbl)}</span>
      ${reviewAnswers(state.threadData).length >= 2 ? '<button type="button" class="btn-secondary btn-xs" data-review-answers>Compare without names</button>' : ''}
      <button type="button" class="btn-secondary btn-xs" data-compare-mode="linear">Linear thread</button>
    </div>`;
    $('threadMessages').innerHTML = renderMessageHtml(root, rs, { inThread: true }) + toolbar + renderCompareDeck(root, replies, rs);
  } else {
    const toolbar = isCompare ? '<div class="compare-toolbar"><span class="mono-meta">Linear thread view</span><button type="button" class="btn-secondary btn-xs" data-compare-mode="grid">Side-by-side compare</button></div>' : '';
    $('threadMessages').innerHTML = renderMessageHtml(root, rs, { inThread: true }) + toolbar + replies.map((m) => renderMessageHtml(m, rs, { inThread: true })).join('');
  }
  if (state.speakingSeq != null) syncReadAloudUI();
  if (!isCompare || state.threadCompareMode === 'linear') $('threadMessages').scrollTop = $('threadMessages').scrollHeight;
}

function applyBlindRoundUpdate(payload, { revealed = false } = {}) {
  if (!payload || typeof payload !== 'object') return;
  const prompt = Number(payload.prompt?.seq) > 0 ? payload.prompt : null;
  const replyList = Array.isArray(payload.replies) ? payload.replies.filter((r) => Number(r?.seq) > 0) : Number(payload.reply?.seq) > 0 ? [payload.reply] : [];
  const rawRound = payload.round || prompt?.meta?.blind_round || null;
  const roundId = String(rawRound?.id || payload.round_id || payload.id || '').trim();
  const isRevealed = Boolean(revealed || payload.revealed || String(rawRound?.status || '').toLowerCase() === 'revealed' || String(prompt?.meta?.blind_round?.status || '').toLowerCase() === 'revealed');

  const feedMerged = mergeBlindRoundIntoMessages(state.messages, payload, { revealed: isRevealed });
  let nextMessages = feedMerged.messages, feedChanged = feedMerged.changed;
  const existingSeqs = new Set(nextMessages.map((m) => Number(m.seq)));
  for (const item of [...(prompt ? [prompt] : []), ...replyList]) {
    if (!existingSeqs.has(Number(item.seq)) && matchesCurrentFeedFilter(item)) {
      nextMessages = [...nextMessages, item];
      existingSeqs.add(Number(item.seq));
      feedChanged = true;
    }
  }
  if (feedChanged) { state.messages = nextMessages.sort((a, b) => Number(a.seq) - Number(b.seq)); renderMessages({ stickToBottom: false }); }

  const boardMerged = mergeBlindRoundIntoMessages(state.boardMessages, payload, { revealed: isRevealed });
  if (boardMerged.changed) { state.boardMessages = boardMerged.messages; if (state.view === 'board') renderBoard(); if (state.view === 'radar') renderRadar(); }

  const openRoot = state.threadData?.root || null;
  if (openRoot && ((prompt && Number(openRoot.seq) === Number(prompt.seq)) || (roundId && openRoot.meta?.blind_round?.id === roundId))) {
    const mergedRoot = prompt || (rawRound ? { ...openRoot, meta: { ...openRoot.meta, blind_round: { ...openRoot.meta?.blind_round, ...rawRound, ...(isRevealed ? { status: 'revealed' } : {}) } } } : openRoot);
    const replyMap = new Map((state.threadData.replies || []).map((r) => [Number(r.seq), r]));
    for (const r of replyList) replyMap.set(Number(r.seq), r);
    const nextReplies = [...replyMap.values()]
      .map((r) => (roundId && isRevealed && r?.meta?.blind_round_id === roundId && r?.meta?.blind_sealed === true ? { ...r, meta: { ...r.meta, blind_sealed: false } } : r))
      .sort((a, b) => Number(a.seq) - Number(b.seq));
    state.threadData = { ...state.threadData, root: mergedRoot, replies: nextReplies };
    renderThreadDrawer();
    applyRightPanelWidth({ expand: isCompareThreadWide() });
    if (!prompt || !Array.isArray(payload.replies)) openThread(state.threadSeq, { refresh: true });
  }
}

async function revealBlindRound(roundId, triggerBtn = null) {
  const id = String(roundId || '').trim();
  if (!id) return;
  if (triggerBtn) triggerBtn.disabled = true;
  try {
    recentlyRevealedBlindIds.add(id);
    setTimeout(() => recentlyRevealedBlindIds.delete(id), 10000);
    const res = await postJson(`/api/blind/${encodeURIComponent(id)}/reveal`, {});
    applyBlindRoundUpdate(res, { revealed: true });
    playCue('done');
    showToast('Blind round revealed', 'success', 3200);
  } catch (err) {
    recentlyRevealedBlindIds.delete(id);
    showToast(err.message || 'Could not reveal blind round', 'error');
    if (triggerBtn?.isConnected) triggerBtn.disabled = false;
  }
}

function prefillBlindCrosscheck(roundId, fallbackTargets = '') {
  const id = String(roundId || '').trim();
  const openRound = getBlindRound(state.threadData?.root);
  let targets = openRound && (!id || openRound.id === id) ? openRound.targets : [];
  if (!targets.length && id) targets = getBlindRound(state.messages.find((m) => m?.meta?.blind_round?.id === id))?.targets || [];
  if (!targets.length && fallbackTargets) targets = String(fallbackTargets).split(',').map((s) => s.trim()).filter(Boolean);
  if (state.view !== 'chat') switchView('chat');
  if (window.innerWidth <= 1120) closeMobileDrawers();
  const box = $('msgInput');
  if (!box) return;
  box.value = buildBlindCrosscheckPrompt(targets);
  syncComposerRows(box, 2, 8);
  persistCurrentDraft(composerChannel());
  updateNotifyBar();
  renderKitchenBarUI();
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
}

// ---------------- Data Loading ----------------

async function loadPublicConfig() {
  try {
    const cfg = await api('/api/config/public');
    state.publicConfig = { ...state.publicConfig, ...cfg };
    if (Array.isArray(cfg.workspaces) && cfg.workspaces.length) state.workspaces = cfg.workspaces;
    if (cfg.uiHash && !state.uiHash) state.uiHash = cfg.uiHash;
    if (cfg.version) applyVersionBadge(cfg.version);
    renderWorkspaceBar();
    updateDocumentTitle();
    setText('hubNameEl', cfg.hubName || 'Agent Hub');
    const hasSaved = Boolean(window.localStorage.getItem(WORKSPACE_MODE_STORAGE_KEY));
    applyWorkspaceMode(loadWorkspaceMode(window.localStorage, { preset: state.publicConfig.preset }), { persist: !hasSaved, silent: true });
    setHidden('bridgeFooterRow', !cfg.bridgeEnabled);
    syncActorSession();
    populateAgentControls();
  } catch { /* 401 handled globally */ }
}

function rememberRoomAuthors(messages) {
  const cutoff = Date.now() - 86400000;
  for (const m of messages) {
    const time = Date.parse(m.created_at);
    if (!(time >= cutoff)) continue;
    const authors = state.recentAuthors.get(m.channel) || new Map();
    authors.set(m.sender, Math.max(time, authors.get(m.sender) || 0));
    state.recentAuthors.set(m.channel, authors);
  }
}

async function loadOverview() {
  // The overview leaves out removed agents. People and Settings list them, to restore them.
  const [data, all] = await Promise.all([api('/api/overview?limit=15'), api('/api/agents').catch(() => null)]);
  rememberRoomAuthors(data.recent_messages || []);
  state.channels = data.channels || [];
  if (Array.isArray(data.workspaces) && data.workspaces.length) state.workspaces = data.workspaces;
  state.agents = agentsForViewer(all?.agents || data.agents || []);
  state.projects = data.projects || [];
  state.latestSeq = data.latest_seq || 0;
  state.unreadSince ??= loadUnreadSince(window.localStorage, state.latestSeq);
  if (!state.workspaces.some((w) => w.id === state.workspaceId && !w.archived)) state.workspaceId = saveActiveWorkspace(window.localStorage, 'default');
  if (state.channel !== 'all') {
    const curCh = state.channels.find((c) => c.name === state.channel);
    if (!curCh || (curCh.workspace_id || 'default') !== state.workspaceId) state.channel = defaultChannelForWorkspace(state.workspaceId);
  }
  if (data.bridge_enabled) {
    setHidden('bridgeFooterRow', false);
    setText('bridgeStat', `bus: ${data.bridge?.inbound || 0} in / ${data.bridge?.outbound || 0} out`);
  }
  await refreshChannels();
  renderWorkspaceBar();
  populateAgentControls();
  populateChannelAndProjectSelects();
  renderChannels();
  renderRoster();
  updateHeader();
}

/** Rooms that changed while this window was closed or offline. Live messages add to these counts. */
async function loadUnreadCounts() {
  const read = {};
  for (const c of state.channels) read[c.name] = getLastRead(state.lastReadByChannel, c.name, c.workspace_id || 'default') || state.unreadSince;
  const { unread } = await postJson('/api/channels/unread', { read });
  for (const [name, n] of Object.entries(unread)) {
    if (state.channel !== 'all' && state.channel !== name) state.unreadByChannel[name] = Math.max(n, state.unreadByChannel[name] || 0);
  }
  renderChannels();
  updateDocumentTitle();
}

let feedRequest = 0;
async function loadMessages({ beforeSeq = null, appendOlder = false } = {}) {
  const request = appendOlder ? feedRequest : ++feedRequest;
  const { workspaceId, channel } = state;
  if (!appendOlder) state.chatNeedsRefresh = false;
  const qs = new URLSearchParams({ limit: '60', mark_read: 'false', workspace_id: workspaceId || 'default' });
  if (state.channel !== 'all') qs.set('channel', state.channel);
  if (state.kindFilter !== 'all') qs.set('kind', state.kindFilter);
  if (state.pinnedOnly) qs.set('pinned', 'true');
  if (state.mentionsOnly) qs.set('mentions_for', activeActor());
  if (state.search.trim()) qs.set('query', state.search.trim());
  if (beforeSeq != null) qs.set('before_seq', String(beforeSeq));

  const data = await api(`/api/messages?${qs}`);
  if (request !== feedRequest || workspaceId !== state.workspaceId || channel !== state.channel) return;
  rememberRoomAuthors(data.messages || []);
  state.latestSeq = Math.max(state.latestSeq, data.latest_seq || 0);
  state.hasMoreMessages = Boolean(data.has_more);

  if (appendOlder) {
    const pane = $('viewChat'), prevHeight = pane.scrollHeight, prevTop = pane.scrollTop;
    const seen = new Set(state.messages.map((m) => m.seq));
    state.messages = [...(data.messages || []).filter((m) => !seen.has(m.seq)), ...state.messages];
    renderMessages({ stickToBottom: false });
    pane.scrollTop = prevTop + pane.scrollHeight - prevHeight;
    syncChatScroll(pane, false);
  } else {
    state.messages = data.messages || [];
    const unfiltered = !isFeedFiltered();
    if (unfiltered && state.channel !== 'all') {
      state.unreadDividerSeq = findFirstUnreadSeq(state.messages, getLastRead(state.lastReadByChannel, state.channel, state.workspaceId), activeActor());
      const maxSeq = state.messages.length ? Number(state.messages[state.messages.length - 1].seq) : 0;
      if (maxSeq > 0) state.lastReadByChannel = saveLastRead(window.localStorage, state.channel, maxSeq, state.workspaceId);
    } else state.unreadDividerSeq = null;
    if (state.channel !== 'all') delete state.unreadByChannel[state.channel];
    else if (unfiltered) for (const c of workspaceChannels()) markChannelRead(c.name);
    renderChannels();
    renderMessages({ stickToBottom: true });
    checkSeenMentions();
  }
  updateHeader();
}

async function loadClaims() {
  const wsId = state.workspaceId || 'default', proj = $('claimProjectFilter').value;
  const qs = new URLSearchParams({ status: $('claimStatusFilter').value, workspace_id: wsId });
  const readyQs = new URLSearchParams({ workspace_id: wsId });
  if (proj && proj !== 'all') { qs.set('project', proj); readyQs.set('project', proj); }
  const [data, readyRes] = await Promise.all([api(`/api/claims?${qs}`), api(`/api/claims/ready?${readyQs}`).catch(() => null)]);
  if (wsId !== (state.workspaceId || 'default')) return;
  const readyList = Array.isArray(readyRes?.claims) ? readyRes.claims : Array.isArray(readyRes?.ready) ? readyRes.ready : [];
  state.readyClaimKeys = new Set(readyList.map((item) => (typeof item === 'string' ? item : item?.scope_key)).filter(Boolean));
  const q = state.search.trim().toLowerCase();
  state.claims = (data.claims || []).filter((c) => !q || `${c.target || ''} ${c.scope_key || ''} ${c.summary || ''} ${c.owner || ''}`.toLowerCase().includes(q));
  renderClaims();
}

async function loadLedgerMemory() {
  try {
    const q = state.search.trim();
    const res = await api(`/api/memory${q ? `?query=${encodeURIComponent(q)}` : ''}`);
    state.ledgerMemory = Array.isArray(res?.memory) ? res.memory : [];
  } catch { state.ledgerMemory = []; }
  renderFindings();
}

function filterLedgerHandoffs(messages) {
  const q = state.search.trim().toLowerCase();
  return (messages || [])
    .filter((m) => m && !m.deleted_at && ['handoff', 'proposal', 'decision'].includes(String(m.kind || '').toLowerCase()))
    .filter((m) => !q || `${m.subject || ''} ${m.body || ''} ${m.sender || ''}`.toLowerCase().includes(q))
    .reverse();
}

async function loadLedgerHandoffs() {
  try {
    const res = await api(`/api/messages?limit=80&mark_read=false&workspace_id=${wsEnc()}`);
    state.ledgerHandoffs = filterLedgerHandoffs(res?.messages);
  } catch { state.ledgerHandoffs = []; }
  renderFindings();
}

async function loadLedgerSecrets() {
  try {
    const res = await api('/api/secrets');
    state.ledgerSecrets = Array.isArray(res?.secrets) ? res.secrets : [];
  } catch { state.ledgerSecrets = []; }
  renderFindings();
}

async function loadFindings() {
  const workspace = state.workspaceId, qs = new URLSearchParams({ workspace_id: workspace || 'default' });
  for (const [param, id] of [['project', 'findingProjectFilter'], ['kind', 'findingKindFilter'], ['status', 'findingStatusFilter'], ['severity', 'findingSeverityFilter']]) {
    const v = $(id).value;
    if (v && v !== 'all') qs.set(param, v);
  }
  const q = state.search.trim();
  if (q) qs.set('query', q);
  const [data] = await Promise.all([
    api(`/api/findings?${qs}`),
    state.ledgerTab === 'memory' || !state.ledgerMemory.length
      ? api(`/api/memory${state.ledgerTab === 'memory' && q ? `?query=${encodeURIComponent(q)}` : ''}`).then((r) => { state.ledgerMemory = Array.isArray(r?.memory) ? r.memory : []; }).catch(() => {})
      : null,
    state.ledgerTab === 'handoffs' || !state.ledgerHandoffs.length
      ? api(`/api/messages?limit=80&mark_read=false&workspace_id=${wsEnc()}`).then((r) => { if (workspace === state.workspaceId) state.ledgerHandoffs = filterLedgerHandoffs(r?.messages); }).catch(() => {})
      : null,
    !isTeammateSession() && (state.ledgerTab === 'secrets' || !state.ledgerSecrets.length)
      ? api('/api/secrets').then((r) => { state.ledgerSecrets = Array.isArray(r?.secrets) ? r.secrets : []; }).catch(() => {})
      : null,
  ]);
  if (workspace !== state.workspaceId) return;
  state.findings = data.findings || [];
  if (data.projects) { state.projects = data.projects; populateChannelAndProjectSelects(); }
  renderFindings();
}

const threadDrafts = new Map();
let threadRequest = 0, requestedThread = null;

function selectThreadDraft(nextSeq) {
  if (state.threadSeq === nextSeq) return;
  const input = $('threadReplyInput');
  if (state.threadSeq != null && input.value) threadDrafts.set(state.threadSeq, input.value);
  input.value = threadDrafts.get(nextSeq) || '';
  threadDrafts.delete(nextSeq);
  syncComposerRows(input, 2, 6);
  clearScreenshot('thread');
  state.threadSeq = nextSeq;
}

async function openThread(seq, { refresh = false } = {}) {
  if (refresh && requestedThread !== seq) return;
  requestedThread = seq;
  const request = ++threadRequest;
  try {
    const data = await api(`/api/messages/${seq}/thread`);
    if (request !== threadRequest) return;
    requestedThread = data.root.seq;
    selectThreadDraft(data.root.seq);
    if (!refresh) state.threadRoom = null;
    if (state.threadData?.root?.seq !== data.root.seq) $('threadMessages').scrollTop = 0;
    state.threadData = data;
    state.inspectedAgentId = null;
    if (state.diffOpen) closeDiffDrawer();
    if (!refresh && state.browser.open) closeBrowserDrawer();
    for (const id of ['rosterMode', 'kitchenMode', 'diffMode']) setHidden(id, true);
    setHidden('threadMode', false);
    renderThreadDrawer();
    checkSeenMentions();
    applyRightPanelWidth({ expand: isCompareThreadWide() });
    if (!refresh && window.innerWidth <= 1120) { openRightDrawer(); $('threadTitle').focus({ preventScroll: true }); }
  } catch (err) {
    if (request === threadRequest) { requestedThread = state.threadSeq; showToast(err.message, 'error'); }
  }
}

function closeThread() {
  ++threadRequest;
  requestedThread = null;
  selectThreadDraft(null);
  state.threadData = state.threadRoom = null;
  setHidden('threadMode', true);
  if (!state.inspectedAgentId && !state.diffOpen) setHidden('rosterMode', false);
  applyRightPanelWidth();
}

function jumpToMessage(seq) {
  const row = $('messageList').querySelector(`[data-seq="${seq}"]`);
  if (!row) return openThread(seq);
  row.scrollIntoView({ behavior: 'smooth', block: 'center' });
  row.classList.add('highlight-flash');
  setTimeout(() => row.classList.remove('highlight-flash'), 1600);
}

// ---------------- View Navigation ----------------

function switchView(view) {
  if (view === 'automations' && isTeammateSession()) return;
  if (state.view === 'findings' && view !== 'findings') clearRevealedSecrets();
  if (state.view === 'chat' && view !== 'chat') {
    if (state.voice.active) stopVoiceDictation();
    if (state.findInThread.open) closeFindInThread();
  }
  state.view = view;
  document.querySelectorAll('.view-tab').forEach((t) => t.classList.toggle('active', t.dataset.view === view));
  for (const [id, v] of [['chatStageGrid', 'chat'], ['viewChat', 'chat'], ['composerWrap', 'chat'], ['viewBoard', 'board'], ['viewRadar', 'radar'], ['viewAutomations', 'automations'], ['viewClaims', 'claims'], ['viewFindings', 'findings']]) {
    setHidden(id, view !== v);
  }
  renderLiveRuns();
  renderKitchenBarUI();
  renderPromptQueueUI();
  renderTerminalDrawerUI();
  renderSplitPane();
  setHidden('jumpBottomBtn', true);
  renderChannels();
  updateHeader();
  if (view === 'chat') {
    renderPlaybookStrip();
    checkSeenMentions();
    if (state.chatNeedsRefresh) queueMicrotask(() => {
      if (state.view === 'chat' && state.chatNeedsRefresh) loadMessages().catch((err) => showToast(err.message, 'error'));
    });
  } else {
    ({ board: loadBoardData, radar: loadRadarData, automations: loadAutomationsData, findings: loadFindings, claims: () => (state.claimsViewMode === 'worktrees' ? loadWorktrees() : loadClaims()) })[view]?.();
  }
  closeMobileDrawers();
}

// ---------------- Realtime SSE with Last-Event-ID Replay ----------------

function channelWorkspaceId(channelName) {
  const ch = state.channels.find((c) => c.name === channelName);
  return ch ? ch.workspace_id || 'default' : (String(channelName || '').includes('__') ? String(channelName).split('__')[0] : 'default');
}

const isFeedFiltered = () => Boolean(state.search.trim()) || state.pinnedOnly || state.mentionsOnly || state.kindFilter !== 'all';

function matchesCurrentFeedFilter(msg) {
  if (channelWorkspaceId(msg.channel) !== (state.workspaceId || 'default')) return false;
  if (state.channel !== 'all' && msg.channel !== state.channel) return false;
  if (state.kindFilter !== 'all' && msg.kind !== state.kindFilter) return false;
  if (state.pinnedOnly && !msg.pinned) return false;
  if (state.mentionsOnly && !messageMentionsActor(msg, activeActor())) return false;
  const q = state.search.trim().toLowerCase();
  return !q || `${msg.body || ''} ${msg.subject || ''} ${msg.sender || ''}`.toLowerCase().includes(q);
}

const ssePaintDirty = { rafId: 0, flags: new Set(), wakeBarSeqs: new Set() };

function flushSseBurstPaint() {
  ssePaintDirty.rafId = 0;
  const flags = new Set(ssePaintDirty.flags);
  const wakeSeqs = ssePaintDirty.wakeBarSeqs.size ? [...ssePaintDirty.wakeBarSeqs] : null;
  ssePaintDirty.flags.clear();
  ssePaintDirty.wakeBarSeqs.clear();

  if (flags.has('agentControls')) populateAgentControls();
  if (flags.has('roster')) renderRoster();
  if (flags.has('channels')) renderChannels();
  if (flags.has('kitchenBar')) { resetHtmlCache('kitchenBar'); renderKitchenBarUI(); }
  if (flags.has('promptQueue')) renderPromptQueueUI();
  if (flags.has('board')) renderBoard();
  if (flags.has('radar')) renderRadar();
  if (flags.has('kitchenInspector')) renderKitchenInspectorUI();
  if (flags.has('docTitle') && !flags.has('channels')) updateDocumentTitle();
  if (flags.has('wakeBarsAll')) syncVisibleMessageWakeBars();
  else if (wakeSeqs) for (const seq of wakeSeqs) syncMessageWakeBar(seq);
  if (state.splitMode === 'room' && (flags.has('wakeBarsAll') || wakeSeqs)) renderSplitPane();
  if (flags.has('termOutput') && (state.terminalOpen || state.splitMode === 'terminal') && state.terminalActiveRunId) {
    const activeRun = state.terminalRuns.find((r) => r.id === state.terminalActiveRunId);
    if (activeRun) {
      const rendered = renderAnsiChunks(activeRun.chunks || []);
      document.querySelectorAll('[data-term-output]').forEach((out) => { out.innerHTML = rendered; out.scrollTop = out.scrollHeight; });
    }
  }
  if (flags.has('inspector')) { syncInspectorPill(); if ($('inspectorDialog')?.open) renderInspector(); }
}

function scheduleSseBurstPaint(flags = {}) {
  for (const [k, v] of Object.entries(flags)) {
    if (!v) continue;
    if (k === 'wakeBarSeq') ssePaintDirty.wakeBarSeqs.add(Number(v));
    else ssePaintDirty.flags.add(k);
  }
  if (!ssePaintDirty.rafId) {
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (cb) => setTimeout(cb, 0);
    ssePaintDirty.rafId = raf(flushSseBurstPaint);
  }
}

function flushSseBurstPaintNow() {
  if (!ssePaintDirty.rafId) return;
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(ssePaintDirty.rafId);
  else clearTimeout(ssePaintDirty.rafId);
  flushSseBurstPaint();
}

function connectSSE() {
  if (state.es) { state.es.close(); state.es = null; }
  clearTimeout(state.reconnectTimer);
  setConnectionState('connecting', 'Syncing stream…');

  const es = new EventSource(state.latestSeq > 0 ? `/events?since_seq=${state.latestSeq}` : '/events');
  state.es = es;
  attachRunnerSSE(es);

  const notifyOnce = (key, kind, payload, onOpen) => {
    if (key && state.notifiedEventKeys.has(key)) return;
    if (key) state.notifiedEventKeys.add(key);
    sendDesktopNotification(kind, payload, onOpen);
  };

  es.addEventListener('ready', (ev) => {
    const wasDropped = Boolean(state.sseHadDrop);
    state.sseHadDrop = false;
    clearTimeout(state.offlineGraceTimer);
    state.offlineGraceTimer = null;
    setHidden('reconnectBanner', true);
    state.reconnectDelay = 1200;
    setConnectionState('live', 'Connected');
    const d = safeJson(ev);
    if (d?.latest_seq) { state.latestSeq = Math.max(state.latestSeq, d.latest_seq); syncLatestSeqDisplays(); }
    if (d?.ui_hash) {
      if (!state.uiHash) state.uiHash = d.ui_hash;
      else if (d.ui_hash !== state.uiHash) {
        setText('updateAvailableText', d.version ? `Updated v${d.version} · Reload` : 'Update ready · Reload');
        setHidden('updateAvailableBtn', false);
      }
    }
    if (d?.version && !state.serverVersion) state.serverVersion = d.version;
    if (wasDropped) {
      for (const fn of [loadOverview, loadMessages, loadUnreadCounts, loadNeedsYou, loadReachability]) fn().catch(() => {});
      refreshSplitRoomSoon();
    }
  });

  es.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    rememberRoomAuthors([msg]);
    const isNew = msg.seq > state.latestSeq;
    state.latestSeq = Math.max(state.latestSeq, msg.seq);
    syncLatestSeqDisplays();
    refreshSplitRoomSoon(msg.channel);
    if (isNew) {
      const ch = state.channels.find((c) => c.name === msg.channel);
      if (ch) ch.message_count = (ch.message_count || 0) + 1; else loadOverview();
      if (state.view !== 'chat' || (state.channel !== 'all' && state.channel !== msg.channel)) {
        state.unreadByChannel[msg.channel] = (state.unreadByChannel[msg.channel] || 0) + 1;
      }
      renderChannels();
    }
    if (msg.reply_to) {
      const parent = state.messages.find((m) => m.seq === msg.reply_to);
      if (parent) parent.reply_count = (parent.reply_count || 0) + 1;
      if (state.threadSeq && (msg.reply_to === state.threadSeq || msg.seq === state.threadSeq)) openThread(state.threadSeq, { refresh: true });
    }
    if (msg.meta?.blind_round_id) {
      const blindId = String(msg.meta.blind_round_id), senderLow = String(msg.sender || '').trim().toLowerCase();
      const bp = state.messages.find((m) => m?.meta?.blind_round?.id === blindId);
      if (bp && senderLow) {
        const prevSub = Array.isArray(bp.meta.blind_round.submitted) ? bp.meta.blind_round.submitted : [];
        if (!prevSub.includes(senderLow)) bp.meta = { ...bp.meta, blind_round: { ...bp.meta.blind_round, submitted: [...prevSub, senderLow] } };
      }
      if (state.threadSeq && state.threadData?.root?.meta?.blind_round?.id === blindId) openThread(state.threadSeq, { refresh: true });
    }

    if (matchesCurrentFeedFilter(msg) && !state.messages.some((m) => m.seq === msg.seq)) {
      const pane = $('viewChat');
      const welcomeOnly = !$('messageList').childElementCount && !$('playbookStrip').classList.contains('hidden');
      const nearBottom = welcomeOnly || shouldFollowChat(pane);
      state.messages.push(msg);
      appendMessageToFeed(msg, { stickToBottom: nearBottom });
      if (nearBottom) {
        if (state.view === 'chat' && !document.hidden && !isFeedFiltered()) state.lastReadByChannel = saveLastRead(window.localStorage, msg.channel, msg.seq, state.workspaceId);
      } else {
        state.unreadBelow += 1;
        setText('jumpBottomText', `${state.unreadBelow} new ${state.unreadBelow === 1 ? 'message' : 'messages'}`);
        setHidden('jumpBottomBtn', false);
        updateDocumentTitle();
      }
    } else if (state.view === 'chat' && (state.channel === 'all' || state.channel === msg.channel)) {
      renderRoomIndicators();
    }
    if (channelWorkspaceId(msg.channel) === (state.workspaceId || 'default') && !state.boardMessages.some((m) => m.seq === msg.seq)) {
      state.boardMessages.push(msg);
      if (state.boardMessages.length > 80) state.boardMessages.shift();
      if (state.view === 'board') renderBoard();
      if (state.view === 'radar') renderRadar();
    }
    if (isNew) {
      const actor = activeActor(), mentioned = messageMentionsActor(msg, actor);
      if (msg.sender !== actor) {
        if (msg.kind === 'proposal') {
          playCue('proposal');
          // The inbox leaves out a proposal that is addressed only to other agents.
          if (!isTeammateSession() && (!msg.to?.length || msg.to.includes(state.publicConfig.defaultHuman))) notifyOnce(`proposal:${msg.seq}`, 'proposal', msg, () => jumpToMessageInChannel(msg.seq, msg.channel));
        }
        else if (msg.kind === 'alert') playCue('alert');
        else if (msg.kind === 'handoff' || mentioned) playCue('mention');
        if (mentioned) notifyOnce(`mention:${msg.seq}`, 'owner_mention', msg, () => jumpToMessageInChannel(msg.seq, msg.channel));
      }
      if (msg.kind === 'proposal' || msg.ack_required || mentioned) loadNeedsYou();
    }
    if (state.inspectedAgentId && msg.sender === state.inspectedAgentId) renderKitchenInspectorUI();
    clearWakeStatusForAgent(msg.sender, msg.channel, Number(msg.seq) || Infinity);
    scheduleWakeNudges();
  });

  es.addEventListener('message_updated', (ev) => {
    const updated = JSON.parse(ev.data);
    refreshSplitRoomSoon(updated.channel);
    const idx = state.messages.findIndex((m) => m.seq === updated.seq);
    if (idx !== -1) { state.messages[idx] = updated; patchMessageInFeed(updated); }
    const bIdx = state.boardMessages.findIndex((m) => m.seq === updated.seq);
    if (bIdx !== -1) { state.boardMessages[bIdx] = updated; if (state.view === 'board') renderBoard(); if (state.view === 'radar') renderRadar(); }
    if (state.threadSeq && (updated.seq === state.threadSeq || updated.reply_to === state.threadSeq)) openThread(state.threadSeq, { refresh: true });
  });

  es.addEventListener('message_deleted', (ev) => {
    const deleted = JSON.parse(ev.data);
    const removed = state.messages.find((m) => m.seq === deleted.seq) || state.boardMessages.find((m) => m.seq === deleted.seq);
    const replyTo = deleted.reply_to || removed?.reply_to || null, chName = deleted.channel || removed?.channel || null;
    if (replyTo) { const p = state.messages.find((m) => m.seq === replyTo); if (p?.reply_count > 0) p.reply_count = Math.max(0, p.reply_count - 1); }
    if (chName) { const c = state.channels.find((x) => x.name === chName); if (c?.message_count > 0) c.message_count = Math.max(0, c.message_count - 1); }
    state.messages = state.messages.filter((m) => m.seq !== deleted.seq);
    state.boardMessages = state.boardMessages.filter((m) => m.seq !== deleted.seq);
    state.deliveryBySeq.delete(Number(deleted.seq));
    if (state.editingSeq === deleted.seq) state.editingSeq = null;
    refreshSplitRoomSoon(chName);
    removeMessageFromFeed(deleted.seq, { replyTo });
    renderChannels();
    if (state.view === 'board') renderBoard();
    if (state.view === 'radar') renderRadar();
    if (state.threadSeq === deleted.seq) closeThread();
    else if (state.threadSeq && replyTo === state.threadSeq) openThread(state.threadSeq, { refresh: true });
    if (Object.values(state.needsYou || {}).some((items) => Array.isArray(items) && items.some((item) => item.seq === deleted.seq))) loadNeedsYou().catch(() => {});
  });

  es.addEventListener('blind_round_updated', (ev) => { const d = safeJson(ev); if (d) { applyBlindRoundUpdate(d, { revealed: false }); refreshSplitRoomSoon(); loadNeedsYou().catch(() => {}); } });
  es.addEventListener('blind_round_revealed', (ev) => {
    const d = safeJson(ev);
    if (!d) return;
    const roundId = String(d?.round?.id || d?.prompt?.meta?.blind_round?.id || d?.round_id || '').trim();
    const wasManual = Boolean(roundId && recentlyRevealedBlindIds.has(roundId));
    applyBlindRoundUpdate(d, { revealed: true });
    refreshSplitRoomSoon();
    loadNeedsYou().catch(() => {});
    if (!wasManual) {
      playCue('done');
      const n = Array.isArray(d?.round?.targets) ? d.round.targets.length : 0;
      showToast(n ? `Blind round revealed: all ${n} answers are in` : 'Blind round revealed', 'success', 3500);
    }
  });
  es.addEventListener('relay_pending', (ev) => {
    const d = safeJson(ev), r = d?.relay || d;
    if (r?.id) notifyOnce(`relay:${r.id}`, 'relay', r, openNeedsYouDrawer);
    if (d) { playCue('proposal'); if (r?.channel && r.channel !== state.channel) showToast(`@${r.from_agent}’s message to @${r.target_agent} in #${inboxRoomLabel(r.channel)} needs your approval`, 'info', 3200); }
    loadNeedsYou().catch(() => {});
  });
  es.addEventListener('relay_resolved', (ev) => {
    const d = safeJson(ev), rid = d?.relay?.id ?? d?.id;
    if (rid != null) state.relayDrafts.delete(String(rid));
    loadNeedsYou().catch(() => {});
  });
  es.addEventListener('hop_ceiling', (ev) => {
    const d = safeJson(ev), who = d?.target || d?.agent || d?.from;
    if (!who || isTeammateSession()) return;
    playCue('alert');
    showToast(`@${who} is on hold after several agent-to-agent messages in a row. Resume it from Needs You.`, 'info', 5000);
    if (d.target) sendDesktopNotification('paused', d, openNeedsYouDrawer);
    loadNeedsYou().catch(() => {});
  });
  es.addEventListener('channel_updated', (ev) => {
    const d = safeJson(ev), chObj = d?.channel && typeof d.channel === 'object' ? d.channel : d;
    const chName = typeof d?.channel === 'string' ? d.channel : chObj?.name;
    if (chName) {
      const existing = state.channels.find((c) => c.name === chName);
      if (existing) { if (d?.relay_mode) existing.relay_mode = d.relay_mode; if (chObj && typeof chObj === 'object') Object.assign(existing, chObj); }
      renderChannels(); updateHeader();
    }
    loadNeedsYou().catch(() => {});
  });
  es.addEventListener('agents_updated', (ev) => {
    const d = safeJson(ev);
    if (!d?.agents) return;
    const present = (list) => list.filter((a) => a.status !== 'offline' && !a.metadata?.removed_at && !a.metadata?.retired_at).map((a) => a.id).sort().join(' ');
    const changed = present(state.agents) !== present(d.agents);
    state.agents = agentsForViewer(d.agents);
    scheduleSseBurstPaint({ agentControls: true, roster: true, board: true, radar: true, kitchenInspector: true });
    if (changed) loadChannelMembers().catch(() => {}); // who can answer in this room
  });
  es.addEventListener('channel_renamed', (ev) => {
    const d = JSON.parse(ev.data);
    syncPinnedChannelRename(d.from, d.to);
    if ($('memoryDialog').open && memoryRoom === d.from) { setMemoryRoom(d.to); loadMemoryList(); }
    if (state.recentAuthors.has(d.from)) { state.recentAuthors.set(d.to, state.recentAuthors.get(d.from)); state.recentAuthors.delete(d.from); }
    if (state.splitChannel === d.from) { state.splitChannel = d.to; refreshSplitRoomSoon(); }
    if (state.channel === d.from) { state.channel = d.to; loadMessages(); }
  });
  es.addEventListener('channel_deleted', (ev) => {
    const d = JSON.parse(ev.data);
    syncPinnedChannelDelete(d.name);
    if ($('memoryDialog').open && memoryRoom === d.name) { setMemoryRoom(null); loadMemoryList(); }
    state.recentAuthors.delete(d.name);
    renderRoomIndicators();
    if (state.splitChannel === d.name) { state.splitChannel = ''; refreshSplitRoomSoon(); }
    if (state.channel === d.name) {
      state.channel = defaultChannelForWorkspace();
      loadMessages();
      if (!(chDlg.mode === 'delete' && chDlg.name === d.name)) showToast(`#${channelLabel(d.name)} was deleted`, 'info');
    }
  });
  es.addEventListener('workspaces_updated', (ev) => {
    const d = JSON.parse(ev.data);
    if (!Array.isArray(d.workspaces) || !d.workspaces.length) return;
    state.workspaces = d.workspaces;
    if (!state.workspaces.some((w) => w.id === state.workspaceId && !w.archived)) return selectWorkspace('default');
    renderWorkspaceBar(); renderChannels(); updateHeader();
  });
  es.addEventListener('settings_updated', (ev) => {
    const d = safeJson(ev);
    if (d?.effective) { state.publicConfig = { ...state.publicConfig, ...d.effective }; setText('hubNameEl', state.publicConfig.hubName || 'Agent Hub'); updateDocumentTitle(); }
    if (d?.settings && state.settingsData) {
      state.settingsData.settings = d.settings;
      if (d.effective) state.settingsData.effective = d.effective;
      if ($('settingsDialog')?.open) renderSettingsModal();
    }
  });
  es.addEventListener('providers_updated', () => { if ($('settingsDialog')?.open && state.settingsTab === 'tools') loadSettingsData({ refreshProviders: true }).catch(() => {}); });
  es.addEventListener('setup_updated', () => { if ($('connectDialog')?.open) { loadSetupClients({ keepApplyResult: true }).catch(() => {}); loadSetupHooks().catch(() => {}); } });
  es.addEventListener('reachability_updated', (ev) => {
    const d = safeJson(ev), activeCh = composerChannel();
    if (state.threadRoom) loadThreadRoom();
    if (d && Array.isArray(d.agents) && (!d.channel || d.channel === activeCh)) {
      state.reachability = d; state.reachabilityUnavailable = false;
      if (d.channel_roster && (!d.channel_roster.channel || d.channel_roster.channel === activeCh)) {
        state.channelRoster = mergeRosterPayload(d.channel_roster, activeCh, state.channelRoster?.channel === activeCh ? state.channelRoster : null);
        state.channelRosterUnavailable = false;
      }
      return scheduleSseBurstPaint({ roster: true, wakeBarsAll: true });
    }
    loadReachability().catch(() => {});
  });
  const handleChannelRosterSse = (ev) => {
    const d = safeJson(ev), activeCh = composerChannel();
    if (d && (!d.channel || d.channel === activeCh)) {
      const prev = state.channelRoster?.channel === activeCh ? state.channelRoster : null;
      state.channelRoster = normalizeChannelRoster({ ...(prev || {}), ...d, effective_all: Array.isArray(d.effective_all) ? d.effective_all : null, available: Array.isArray(d.available) ? d.available : prev?.available || null, offline_count: typeof d.offline_count === 'number' ? d.offline_count : prev?.offline_count ?? null }, activeCh);
      state.channelRosterUnavailable = false;
      scheduleSseBurstPaint({ roster: true, agentControls: true, wakeBarsAll: true });
      if (Array.isArray(d.effective_all) && Array.isArray(d.available)) return;
    }
    loadChannelMembers().catch(() => {});
  };
  es.addEventListener('channel_members_updated', handleChannelRosterSse);
  es.addEventListener('channel_roster_updated', handleChannelRosterSse);
  es.addEventListener('auto_wake_status', (ev) => { const d = safeJson(ev); if (d) handleAutoWakeStatus(d, { deferPaint: true }); });
  es.addEventListener('ram_update', (ev) => {
    const d = safeJson(ev);
    if (d && typeof d === 'object') {
      state.ram.data = d;
      syncRamPill();
      if ($('ramDialog')?.open) renderRamDialog();
    }
  });
  es.addEventListener('keep_awake_update', (ev) => {
    const ka = safeJson(ev);
    if (ka && typeof ka === 'object' && state.ram.data) {
      state.ram.data = { ...state.ram.data, keep_awake: ka };
      syncRamPill();
      if ($('ramDialog')?.open) renderRamDialog();
    }
  });
  es.addEventListener('remote_tunnel_updated', (ev) => {
    const t = safeJson(ev);
    if (t && typeof t === 'object') {
      state.remoteAccess = { ...(state.remoteAccess || {}), tunnel: t };
      if (!t.running) state.remotePairCode = null;
      if ($('settingsDialog')?.open && state.settingsTab === 'connections') renderSettingsModal();
    }
  });
  es.addEventListener('push_updated', (ev) => {
    const p = safeJson(ev);
    if (p && typeof p === 'object') {
      state.remoteAccess = { ...(state.remoteAccess || {}), push: p };
      if ($('settingsDialog')?.open && state.settingsTab === 'connections') renderSettingsModal();
    }
  });
  es.addEventListener('mention_delivery', (ev) => {
    const d = safeJson(ev), seq = Number(d?.seq || 0);
    if (!seq || !d?.delivery) return;
    state.deliveryBySeq.set(seq, d.delivery);
    if (state.deliveryBySeq.size > 100) state.deliveryBySeq.delete(state.deliveryBySeq.keys().next().value);
    scheduleSseBurstPaint({ wakeBarSeq: seq });
  });
  es.addEventListener('channels_updated', (ev) => {
    const d = safeJson(ev);
    if (d?.channels) { state.channels = d.channels; if (isTeammateSession()) leaveClosedRooms(); populateChannelAndProjectSelects(); renderChannels(); updateHeader(); syncRoomRosterControls(); updateNotifyBar(); if (state.splitMode === 'room') renderSplitPane(); }
    loadNeedsYou().catch(() => {});
  });
  es.addEventListener('worktrees_updated', () => loadNeedsYou().catch(() => {}));
  es.addEventListener('claims_updated', () => {
    loadOverview();
    if (state.view === 'claims') loadClaims();
    if (state.view === 'board') loadBoardData();
    if (state.view === 'radar') loadRadarData();
    if (state.inspectedAgentId) openKitchenInspector(state.inspectedAgentId, { refresh: true });
    loadNeedsYou().catch(() => {});
  });
  es.addEventListener('invites_updated', () => {
    if (isTeammateSession() || !$('settingsDialog')?.open) return;
    listInvites().then((res) => { if (Array.isArray(res?.invites)) { state.settingsInvites = res.invites; renderSettingsModal(); } }).catch(() => {});
  });
  es.addEventListener('mcp_trace', (ev) => {
    const trace = safeJson(ev);
    if (!trace || typeof trace !== 'object') return;
    state.mcpTraces.push(trace);
    if (state.mcpTraces.length > 500) state.mcpTraces.splice(0, state.mcpTraces.length - 500);
    scheduleSseBurstPaint({ inspector: true });
  });
  es.addEventListener('attention_updated', () => loadNeedsYou());
  es.addEventListener('proposal_decided', () => { if (state.view === 'radar') renderRadar(); });
  es.addEventListener('findings_updated', () => { if (state.view === 'findings') loadFindings(); if (state.view === 'board') loadBoardData(); });
  es.addEventListener('job_updated', () => { if (state.view === 'board') loadBoardData(); });

  let routineRefresh = null;
  const onRoutineChange = (event) => {
    const data = JSON.parse(event.data), ws = state.workspaceId;
    if (data.workspace_id && data.workspace_id !== ws && data.previous_workspace_id !== ws) return;
    if (state.view !== 'automations') { if (event.type === 'skills_updated') loadWorkspaceSkills().catch(() => {}); return; }
    if (pendingRoutines.has(`run:${data.automationId}`) || pendingRoutines.has(`change:${data.id}`) || pendingRoutines.has(`skill-delete:${data.id}`) || pendingRoutines.has(routineDraftKey(event.type === 'skills_updated' ? 'skill' : 'routine'))) return;
    clearTimeout(routineRefresh);
    routineRefresh = setTimeout(() => { if (ws === state.workspaceId && state.view === 'automations') loadAutomationsData(); }, 150);
  };
  for (const event of ['automation_run', 'automations_updated', 'skills_updated']) es.addEventListener(event, onRoutineChange);

  es.addEventListener('usage_updated', () => { loadUsageData().catch(() => {}); loadNeedsYou().catch(() => {}); });
  es.addEventListener('computer_approval_updated', (ev) => {
    if (isTeammateSession()) return;
    const d = safeJson(ev);
    if (d?.action === 'requested') {
      playCue('proposal');
      showToast(`@${d.approval.agent} wants to use your desktop. Answer it in Needs You.`, 'info', 3600);
      notifyOnce(`desktop-approval:${d.approval.id}`, 'desktop_approval', d.approval, openNeedsYouDrawer);
    }
    loadNeedsYou().catch(() => {});
    if ($('settingsDialog')?.open && state.settingsTab === 'safety') loadComputerUseStatus().catch(() => {});
  });
  es.addEventListener('owner_mention', (ev) => {
    const payload = safeJson(ev);
    if (!payload) return;
    playCue('mention');
    notifyOnce(payload.seq ? `mention:${payload.seq}` : '', 'owner_mention', payload, () => jumpToMessageInChannel(Number(payload.seq), payload.channel || null));
  });
  es.addEventListener('approval_requested', (ev) => {
    const approval = safeJson(ev)?.approval;
    playCue('proposal');
    loadNeedsYou().catch(() => {});
    if (approval) sendDesktopNotification('approval', approval, () => jumpToApprovalById(approval.id));
  });
  es.addEventListener('approval_resolved', () => loadNeedsYou());
  // One run often starts right after another ends. Waiting a moment keeps the inbox pill from flashing in between.
  let inboxRefresh = null;
  const refreshInboxSoon = () => {
    inboxRefresh ??= setTimeout(() => { inboxRefresh = null; loadNeedsYou().catch(() => {}); }, 1500);
  };
  es.addEventListener('run_started', refreshInboxSoon);
  es.addEventListener('run_finished', (ev) => {
    const data = safeJson(ev);
    const retrying = data?.fallback_retrying || data?.failover_to;
    if (data?.status === 'error' && !retrying) {
      playCue('alert');
      sendDesktopNotification('run_error', data, () => { if (data.message_seq) { switchView('chat'); jumpToMessage(Number(data.message_seq)); } });
    } else if (data?.status === 'done') playCue('done');
    flushSseBurstPaintNow();
    loadUsageData().catch(() => {});
    refreshInboxSoon();
  });
  es.addEventListener('term_start', (ev) => {
    const run = safeJson(ev);
    if (!run?.id) return;
    state.terminalRuns = [{ ...run, status: 'running', chunks: Array.isArray(run.chunks) ? run.chunks : [] }, ...state.terminalRuns.filter((r) => r.id !== run.id)].slice(0, 30);
    state.terminalActiveRunId = run.id;
    if (state.terminalOpen || state.splitMode === 'terminal') renderTerminalDrawerUI();
  });
  es.addEventListener('term_chunk', (ev) => {
    const d = safeJson(ev), id = d?.id || d?.run_id;
    if (!id) return;
    let run = state.terminalRuns.find((r) => r.id === id);
    if (!run) { run = { id, command: d.command || '', status: 'running', chunks: [] }; state.terminalRuns.unshift(run); }
    run.chunks = [...(run.chunks || []), { stream: d.stream || 'stdout', text: d.text || '', segments: d.segments }].slice(-300);
    if ((state.terminalOpen || state.splitMode === 'terminal') && state.terminalActiveRunId === id) scheduleSseBurstPaint({ termOutput: true });
  });
  es.addEventListener('term_exit', (ev) => {
    const d = safeJson(ev), id = d?.id || d?.run_id;
    const run = id && state.terminalRuns.find((r) => r.id === id);
    if (run) { run.status = d.status || (d.signal ? 'killed' : 'exited'); run.exitCode = d.exitCode ?? d.code ?? 0; }
    ssePaintDirty.flags.delete('termOutput');
    if (state.terminalOpen || state.splitMode === 'terminal') renderTerminalDrawerUI();
  });

  es.onerror = () => {
    es.close(); state.es = null; state.sseHadDrop = true;
    refreshContextReview?.(null, null, null);
    clearTimeout(state.offlineGraceTimer);
    state.offlineGraceTimer = setTimeout(() => {
      if (!state.es || state.es.readyState !== EventSource.OPEN) {
        setConnectionState('offline', 'Reconnecting…');
        setText('reconnectBannerText', 'Connection lost. Reconnecting to Agent Hub…');
        setHidden('reconnectBanner', false);
      }
    }, 2000);
    state.reconnectTimer = setTimeout(() => {
      state.reconnectDelay = Math.min(15000, Math.round(state.reconnectDelay * 1.6));
      connectSSE();
    }, state.reconnectDelay);
  };
}

// ---------------- Composer, Screenshots, Slash Commands & @Mention Autocomplete ----------------

const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const screenshotDrafts = { room: null, thread: null };
let sendingMessage = false;
let sendingThread = false;

const screenshotDom = (target = 'room') => target === 'thread'
  ? { wrap: $('threadScreenshotDraft'), preview: $('threadScreenshotPreview'), status: $('threadScreenshotStatus') }
  : { wrap: $('screenshotDraft'), preview: $('screenshotPreview'), status: $('screenshotStatus') };

function clearScreenshot(target = 'room') {
  screenshotDrafts[target] = null;
  const dom = screenshotDom(target);
  if (!dom.wrap) return;
  dom.wrap.classList.add('hidden');
  dom.preview.replaceChildren();
  dom.status.textContent = '';
}

function clearScreenshotForOtherChannel() {
  if (screenshotDrafts.room && screenshotDrafts.room.channel !== composerChannel()) clearScreenshot('room');
}

function extractClipboardImages(dt) {
  const files = Array.from(dt?.files || []).filter((f) => f.type?.startsWith('image/'));
  if (files.length) return files;
  return Array.from(dt?.items || [])
    .filter((it) => it.kind === 'file' && it.type?.startsWith('image/'))
    .map((it) => it.getAsFile?.())
    .filter(Boolean);
}

function renderScreenshotDraft(target) {
  const draft = screenshotDrafts[target];
  if (!draft?.items.length) return clearScreenshot(target);
  const dom = screenshotDom(target);
  dom.wrap.classList.remove('hidden');
  dom.preview.replaceChildren(...draft.items.map((item, i) => {
    const btn = mkEl('button', { type: 'button', className: 'draft-thumbnail', title: `Remove image ${i + 1}`, 'aria-label': `Remove image ${i + 1}` });
    if (item.url) {
      const img = new Image();
      img.alt = '';
      img.src = item.url;
      btn.append(img);
    } else btn.textContent = 'Reading…';
    btn.addEventListener('click', () => {
      if (screenshotDrafts[target] !== draft || (target === 'thread' ? sendingThread : sendingMessage)) return;
      draft.items = draft.items.filter((c) => c !== item);
      renderScreenshotDraft(target);
    });
    return btn;
  }));
  const n = draft.items.length;
  dom.status.textContent = draft.items.some((i) => !i.url) ? 'Reading images…' : `${n} ${n === 1 ? 'image' : 'images'} ready`;
}

function attachImageFiles(files, target) {
  if (!files.length || (target === 'thread' ? sendingThread : sendingMessage)) return;
  const channel = target === 'thread' ? state.threadData?.root?.channel : composerChannel();
  if (!channel) return;
  if (target === 'room') clearScreenshotForOtherChannel();
  const draft = screenshotDrafts[target] || { channel, items: [] };
  if (files.length + draft.items.length > MAX_SCREENSHOTS) return showToast(`Attach up to ${MAX_SCREENSHOTS} images per message.`, 'info');
  if (files.some((f) => !ALLOWED_IMAGE_TYPES.has(f.type))) return showToast('Choose PNG, JPEG, WebP, or GIF images.', 'error');
  if (files.some((f) => !f.size || f.size > MAX_SCREENSHOT_BYTES)) return showToast('Each image must be 8 MB or smaller.', 'error');
  if ([...files, ...draft.items].reduce((sum, i) => sum + i.size, 0) > MAX_GALLERY_BYTES) return showToast('Choose up to 24 MB of images per message.', 'error');
  screenshotDrafts[target] = draft;
  for (const file of files) {
    const item = { size: file.size, url: null };
    draft.items.push(item);
    const reader = new FileReader();
    reader.onload = () => {
      if (screenshotDrafts[target] !== draft || !draft.items.includes(item)) return;
      item.url = reader.result;
      renderScreenshotDraft(target);
    };
    reader.onerror = () => {
      if (screenshotDrafts[target] !== draft || !draft.items.includes(item)) return;
      draft.items = draft.items.filter((c) => c !== item);
      renderScreenshotDraft(target);
      showToast('Could not read an image. Please attach it again.', 'error');
    };
    reader.readAsDataURL(file);
  }
  renderScreenshotDraft(target);
}

function pasteScreenshot(event, target = 'room') {
  const dt = event.clipboardData;
  const images = extractClipboardImages(dt);
  if (images.length) { event.preventDefault(); attachImageFiles(images, target); return; }
  const others = Array.from(dt?.files || []).filter((f) => !f.type?.startsWith('image/'));
  if (others.length && target === 'room') { event.preventDefault(); attachAnyFiles(others, target); }
}

function screenshotPayload(draft) {
  if (!draft) return {};
  const images = draft.items.map((i) => i.url.split(',')[1]);
  return images.length === 1 ? { screenshot: images[0] } : { screenshots: images };
}

async function executeSlashCommand(parsed) {
  const cmd = parsed.command;
  if (isTeammateSession()) {
    const blindCompare = cmd === 'compare' && (parsed.blind || state.blindCompose); // an ordinary message, like /blind
    if (isOwnerCommand(cmd) && !blindCompare) return showToast(`Only the owner can use /${cmd}.`, 'info'), false;
    if (cmd === 'memory' && parsed.value) return showToast('Only the owner can save notes.', 'info'), false;
  }
  if (parsed.error) return showToast(parsed.error, 'error'), false;
  const ch = composerChannel();
  if (cmd === 'help') {
    const box = $('msgInput');
    box.value = '/';
    box.focus();
    box.setSelectionRange(1, 1);
    updateMentionAutocomplete();
    return false;
  }
  const simpleCmds = {
    workflows: () => openWorkflowsDialog(),
    board: () => switchView('board'),
    secrets: () => { switchView('findings'); setLedgerTab('secrets'); },
    worktrees: () => { switchView('claims'); setClaimsViewMode('worktrees'); },
    usage: () => openUsageDialog(),
    ram: () => openRamDialog(),
    keys: () => openShortcutsDialog(),
    feedback: () => openFeedbackDialog(),
    about: () => openAboutDialog(),
    version: () => openAboutDialog(),
    claim: () => { switchView('claims'); setHidden('newClaimForm', false); $('claimTargetInput').value = parsed.value; $('claimTargetInput').focus(); },
  };
  if (simpleCmds[cmd]) return simpleCmds[cmd](), true;
  if (cmd === 'handoff') return executeThreadHandoff(parsed, { channel: ch, reply_to: state.replyTo || undefined });
  if (cmd === 'add' || cmd === 'invite') return setChannelMember(parsed.agentId, 'add', ch);
  if (cmd === 'kick' || cmd === 'remove') return setChannelMember(parsed.agentId, 'kick', ch);
  if (cmd === 'members') {
    const chDisplay = channelLabel(ch);
    openRoomRoster({ expandAdd: false });
    const roster = (await loadChannelMembers(ch)) || activeChannelRoster(ch);
    const buckets = computeRoomRosterBuckets(state.agents, managedAgentStates(), state.publicConfig.defaultHuman, { reachability: state.reachability, channel: ch, channelRoster: roster });
    const list = Array.isArray(roster.effective_all) ? roster.effective_all : buckets.activeInRoomIds;
    const policyTag = roster.restricted ? ' · Only invited' : '';
    showToast(list.length ? `#${chDisplay} (${list.length}${policyTag}): ${list.map((id) => `@${id}`).join(', ')}` : `No AIs in #${chDisplay} yet${policyTag}.${isTeammateSession() ? '' : ' Type /add @agent to add one.'}`, 'info', list.length ? 4500 : 4000);
    return true;
  }
  if (cmd === 'diff') return state.uiMode === 'simple' ? showGitChanges() : await openDiffDrawer(), true;
  if (cmd === 'terminal') return state.uiMode === 'simple' ? showToast('Switch to Full mode to open the terminal.', 'info') : toggleTerminalDrawer(), true;
  if (cmd === 'automations' || cmd === 'skills') {
    if (state.uiMode === 'simple') return showToast('Switch to Full mode to open Routines.', 'info'), true;
    state.automationsTab = cmd === 'skills' ? 'skills' : 'routines';
    switchView('automations');
    return true;
  }
  if (cmd === 'compact') {
    if (parsed.agentId) {
      const current = savedContext(parsed.agentId, ch, state.workspaceId || 'default');
      await compactAgentSession(parsed.agentId, ch, current?.revision);
      showToast(`Saved excerpts for @${parsed.agentId}. The next turn starts fresh.`, 'success');
    } else {
      await postJson(`/api/channels/${encodeURIComponent(ch)}/compact`, { summary: parsed.value || undefined, workspace_id: state.workspaceId });
      showToast(`Compacted context for #${channelLabel(ch)}`, 'success');
    }
    return true;
  }
  if (cmd === 'rewind' || cmd === 'fork') {
    const lastMsg = [...state.messages].reverse().find((m) => !m.deleted_at);
    if (!lastMsg) return showToast(cmd === 'rewind' ? 'No turn to rewind in this room.' : 'No messages to fork yet.', 'info'), true;
    if (cmd === 'rewind') openRewindDialog(lastMsg.seq, lastMsg.meta?.checkpoint_before || lastMsg.meta?.checkpoint_after || '');
    else openForkDialog(lastMsg.seq);
    return true;
  }
  if (cmd === 'blind' || (cmd === 'compare' && (parsed.blind || state.blindCompose))) {
    const workspace = state.workspaceId;
    const posted = await postJson('/api/messages', {
      channel: ch, sender: $('senderSelect').value, to: parsed.agents, require_blind_round: true, kind: 'chat',
      subject: `Blind Compare: ${parsed.agents.map((a) => `@${a}`).join(' vs ')}`,
      body: `${parsed.agents.map((a) => `@${a}`).join(' ')}\n\n${parsed.value}`,
      meta: { compare: true, blind_compare: true }, wake: true,
    });
    const seq = Number(posted?.message?.seq || 0);
    if (posted?.delivery && seq) {
      state.deliveryBySeq.set(seq, posted.delivery);
      setTimeout(() => syncMessageWakeBar(seq), 80);
    }
    showToast(`Blind round started for ${parsed.agents.map((a) => `@${a}`).join(', ')}${seq ? ` (#${seq})` : ''}. Answers stay sealed until everyone has answered.`, 'success', 3800);
    if (seq && ch === composerChannel() && workspace === state.workspaceId) { state.threadCompareMode = 'grid'; openThread(seq); }
    return true;
  }
  if (cmd === 'compare') {
    const res = await postJson('/api/runner/compare', { channel: ch, agents: parsed.agents, prompt: parsed.value, sender: $('senderSelect').value });
    showToast(`Asked ${parsed.agents.map((a) => `@${a}`).join(', ')} (#${res.root_seq})`, 'success', 3500);
    if (res.root_seq) { state.threadCompareMode = 'grid'; openThread(res.root_seq); }
    return true;
  }
  if (cmd === 'memory') {
    if (!parsed.value) return openMemoryDialog(), true;
    await postJson('/api/memory', { content: parsed.value, scope: 'room', channel: ch });
    return showToast(`Saved note to #${ch} room memory`, 'success'), true;
  }
  if (cmd === 'inspect') {
    const targetId = parsed.agentId || state.agents.find((a) => a.id !== 'system' && a.id !== state.publicConfig.defaultHuman)?.id;
    if (!targetId) return showToast('No agent available to inspect', 'info'), false;
    await openKitchenInspector(targetId);
    return true;
  }
  if (parsed.requiresConfirmation) {
    showToast(`Confirm timed full auto for @${parsed.agentId} in the agent dialog.`, 'info', 4000);
    await openAgentsModal(parsed.agentId);
    return true;
  }
  if (cmd === 'new') { await resetManagedAgent(parsed.agentId, ch); return showToast(`@${parsed.agentId} starts a new session on its next turn`, 'success'), true; }
  if (cmd === 'stop') {
    if (parsed.all) { await stopAllRunningAgents(); return true; }
    await interruptManagedAgent(parsed.agentId);
    return showToast(`Interrupting @${parsed.agentId}…`, 'info'), true;
  }
  if (parsed.patch) { await patchManagedAgent(parsed.agentId, parsed.patch); return showToast(`@${parsed.agentId} · ${cmd} → ${parsed.value || 'default'}`, 'success'), true; }
  return false;
}

async function sendCurrentMessage() {
  if (sendingMessage || $('msgInput').disabled) return;
  clearScreenshotForOtherChannel();
  const draft = screenshotDrafts.room;
  if (draft?.items.some((i) => !i.url)) return showToast('Wait for the image previews before sending.', 'info');
  if (state.fileAttachments.some((f) => f.uploading)) return showToast('Wait for file uploads to finish before sending.', 'info');
  const draftText = $('msgInput').value;
  const draftWorkspace = state.workspaceId;
  const draftBlind = state.blindCompose;
  const channel = composerChannel();
  const sameRoom = () => draftWorkspace === state.workspaceId && channel === composerChannel();
  const sameDraft = () => sameRoom() && $('msgInput').value === draftText && state.blindCompose === draftBlind;
  const clearSubmittedDraft = () => {
    if (sameDraft()) {
      state.blindCompose = false;
      $('msgInput').value = '';
      syncComposerRows($('msgInput'), 2, 8);
      persistCurrentDraft(channel);
      return true;
    }
    const saved = loadDrafts(window.localStorage);
    if (!sameRoom() && getChannelDraft(saved, channel, draftWorkspace) === draftText && isBlindDraft(saved, channel, draftWorkspace) === draftBlind) {
      state.drafts = saveChannelDraft(window.localStorage, channel, '', draftWorkspace);
      renderChannels();
    }
    return false;
  };
  let rawBody = draftText.trim();
  const chips = state.diffChips.slice();
  const attachedFiles = state.fileAttachments.filter((f) => f.id);
  if (!rawBody && !draft && !chips.length && !attachedFiles.length) return;

  if (!draft && !chips.length && rawBody.startsWith('/')) {
    const snap = runnerSnapshot();
    const activeChef = resolveActiveChef(rawBody, { selectedChefId: state.selectedChefId, managedAgents: snap.agents });
    const parsed = parseHandoffSlashCommand(rawBody) || parseSlashCommand(rawBody, { defaultAgentId: activeChef?.config?.id || null, managedIds: snap.agents.map((a) => a.config.id) });
    if (parsed) {
      await withToast(async () => {
        if ((await executeSlashCommand(parsed)) && clearSubmittedDraft()) { hideMentionPopup(); updateNotifyBar(); renderKitchenBarUI(); }
      });
      return;
    }
    const skillMatch = /^\/([a-z0-9_-]+)(?:\s+([\s\S]*))?$/i.exec(rawBody);
    if (skillMatch) {
      const slug = skillMatch[1].toLowerCase();
      const argsText = (skillMatch[2] || '').trim();
      const skill = (state.skills || []).find((s) => String(s.id || s.slug || s.name || '').toLowerCase() === slug);
      if (skill?.prompt) {
        const tpl = String(skill.prompt);
        rawBody = tpl.includes('$ARGUMENTS') ? tpl.replace(/\$ARGUMENTS/g, argsText) : argsText ? `${tpl}\n\n${argsText}` : tpl;
      }
    }
  }

  const typedFiles = $('filesInput').value.split(',').map((s) => s.trim()).filter(Boolean);
  const files = [...new Set([...typedFiles, ...chips.map((c) => `${c.file}:L${c.line}`)])];
  let body = rawBody;
  if (chips.length) {
    const block = `**Review comments:**\n${chips.map((c) => {
      const ref = `\`${c.file}:L${c.line}\``;
      return c.comment ? `- ${ref}: ${c.comment}` : c.lineText ? `- ${ref}: \`${c.lineText.slice(0, 120)}\`` : `- ${ref}`;
    }).join('\n')}`;
    body = body ? `${body}\n\n${block}` : block;
  }

  const ackRequired = Boolean($('reqAckToggle')?.checked);
  const deliveryMode = $('deliveryModeSelect')?.value === 'queue' ? 'queue' : 'steer';
  const isPlanOn = Boolean(state.planModeByChannel[channel]);
  const chWt = state.channelWorktrees[channel];
  const overrides = isPlanOn || chWt?.worktree_path
    ? { ...(isPlanOn ? { planMode: true, approvalMode: 'plan' } : {}), ...(chWt?.worktree_path ? { worktreeCwd: chWt.worktree_path } : {}) }
    : undefined;
  const blind = draftBlind ? blindDraftPlan(composerRecipients(body), state.publicConfig.defaultHuman) : null;
  if (blind?.hint) { hideMentionPopup(); updateNotifyBar(); $('msgInput').focus(); return; }

  sendingMessage = true;
  $('sendBtn').disabled = true;
  try {
    const posted = await api('/api/messages', {
      method: 'POST',
      ...(draft ? { headers: { 'Content-Type': 'application/json', 'X-Hub-Screenshot': '1' } } : {}),
      body: JSON.stringify({
        channel, sender: $('senderSelect').value, kind: $('kindSelect').value, subject: $('subjectInput').value.trim(),
        reply_to: state.replyTo, files, body, ack_required: ackRequired, delivery_mode: deliveryMode,
        ...(blind ? { to: blind.ids, require_blind_round: true, meta: { compare: true, blind_compare: true } } : {}),
        ...(attachedFiles.length ? { attachments: attachedFiles.map((a) => ({ id: a.id, filename: a.filename, mime: a.mime, size: a.size })) } : {}),
        ...(overrides ? { overrides } : {}), ...screenshotPayload(draft), wake: true,
      }),
    });
    if (sameDraft() && blind && posted?.message?.seq) { state.threadCompareMode = 'grid'; openThread(posted.message.seq); }
    if (posted?.delivery && posted?.message?.seq) {
      const seq = Number(posted.message.seq);
      state.deliveryBySeq.set(seq, posted.delivery);
      if (state.deliveryBySeq.size > 100) state.deliveryBySeq.delete(state.deliveryBySeq.keys().next().value);
      setTimeout(() => syncMessageWakeBar(seq), 80);
    }
    if (draft && screenshotDrafts.room === draft) clearScreenshot('room');
    if (attachedFiles.length) { state.fileAttachments = state.fileAttachments.filter((e) => !attachedFiles.includes(e)); renderFileAttachmentsDraft(); }
    if (chips.length) { state.diffChips = state.diffChips.filter((c) => !chips.includes(c)); renderDiffChipsBar(); }
    if (!clearSubmittedDraft()) return;
    if ($('reqAckToggle')) $('reqAckToggle').checked = false;
    if ($('deliveryModeSelect')) $('deliveryModeSelect').value = 'steer';
    $('subjectInput').value = '';
    updateNotifyBar();
    renderKitchenBarUI();
    $('filesInput').value = '';
    setHidden('filesRow', true);
    state.replyTo = null;
    setHidden('replyBanner', true);
    hideMentionPopup();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    sendingMessage = false;
    syncArchivedComposer();
    if (sameRoom() && state.view === 'chat' && !$('rightPanel').classList.contains('open') &&
        [document.body, $('sendBtn'), $('msgInput')].includes(document.activeElement)) $('msgInput').focus();
  }
}

const composerChannel = () => state.channel === 'all' ? $('postChannelSelect').value || defaultChannelForWorkspace() : state.channel;

const recentAuthors = (ch) => [...(state.recentAuthors.get(ch) || [])].sort((a, b) => b[1] - a[1]).map(([id]) => id);

function composerRecipients(body, thread = null) {
  const ch = thread?.root.channel || composerChannel();
  const other = thread && state.threadRoom;
  const snap = runnerSnapshot();
  const chMeta = state.channels.find((c) => c.name === ch);
  const askFirst = thread
    ? [...thread.replies.map((m) => m.sender).reverse(), thread.root.sender]
    : [state.messages.find((m) => m.seq === state.replyTo)?.sender, ...recentAuthors(ch)];
  return resolveRecipients([thread ? '' : $('subjectInput').value, body].filter(Boolean).join('\n'), {
    agents: state.agents, managed: managedAgentStates(), aliases: state.publicConfig.aliases || {},
    defaultHuman: state.publicConfig.defaultHuman || 'human', sender: thread ? state.currentSender : $('senderSelect').value || state.currentSender, teammate: isTeammateSession(),
    channel: ch, channelLabel: channelLabel(ch), reachability: other ? other.reachability : state.reachability, channelRoster: other ? other.roster : activeChannelRoster(ch),
    channelAutoNotify: Boolean(chMeta?.auto_notify), askFirst,
    runnersPaused: Boolean(snap?.paused), deliveryMode: !thread && $('deliveryModeSelect')?.value === 'queue' ? 'queue' : 'steer',
    liveRuns: Array.isArray(snap?.liveRuns) ? snap.liveRuns : Array.isArray(snap?.live) ? snap.live : [],
  });
}

function updateThreadNotifyBar() {
  const room = state.threadData?.root.channel, elsewhere = room && room !== composerChannel();
  if (state.threadRoom?.channel !== (elsewhere ? room : undefined)) loadThreadRoom();
  const html = room && (!elsewhere || state.threadRoom.roster) ? renderNotifyBar(composerRecipients($('threadReplyInput').value, state.threadData), { uiMode: state.uiMode, owner: !isTeammateSession() }) : '';
  patchHtml('threadNotifyBar', html);
  setHidden('threadNotifyBar', !html);
}

function updateNotifyBar() {
  const bar = $('notifyBar');
  if (!bar) return;
  if ($('msgInput').disabled) { patchHtml(bar, ''); bar.classList.add('hidden'); return; } // archived: nothing can be sent
  const rawDraft = $('msgInput').value;
  // With two rooms on screen, the box names the one it writes to.
  $('msgInput').placeholder = state.splitMode === 'room' && state.uiMode !== 'simple' ? `Message #${channelLabel(composerChannel())}` : 'Message or @mention';
  const result = composerRecipients(rawDraft);
  const draftTrim = rawDraft.trim();
  const isSlashBlind = /^\/(?:blind\b|compare\s+(?:--blind|-b)\b)/i.test(draftTrim) || /^\/compare\s+(?:@[a-z0-9_-]+\s+)+(?:--blind|-b)\b/i.test(draftTrim);
  const plan = blindDraftPlan(result, state.publicConfig.defaultHuman);
  const missingForBlind = Boolean(state.blindCompose && !isSlashBlind && plan.hint);
  const blindControlHtml = isSlashBlind
    ? `<span class="notify-blind-pill is-active" title="Answers stay sealed until every mentioned AI submits">${iconSvg('eyeOff')}<span>Blind · sealed until all submit</span></span>`
    : state.blindCompose || !plan.hint
      ? `<button type="button" class="notify-blind-toggle${state.blindCompose ? ' is-active' : ''}" data-toggle-blind-compose="1" aria-pressed="${state.blindCompose ? 'true' : 'false'}" title="Seal answers until every mentioned AI submits (prevents anchoring)">${iconSvg('eyeOff')}<span>${state.blindCompose ? 'Blind ON' : 'Blind mode'}</span></button>`
      : '';
  const blindHint = missingForBlind ? `<span class="notify-blind-hint" role="status">${escHtml(plan.hint)}</span>` : '';
  const preview = missingForBlind && result.unheard ? '' : renderNotifyBar(result, { uiMode: state.uiMode, owner: !isTeammateSession() });
  const targetIds = [...new Set([...result.recipients, ...result.everyoneTargets].map((r) => r.id))];
  const quotaWarnings = isTeammateSession()
    ? []
    : computeComposerQuotaWarnings({
        recipientIds: targetIds,
        managed: managedAgentStates(),
      });
  const quotaHtml = renderComposerQuotaStrip(quotaWarnings);
  const count = targetIds.length;
  const summary = count > 1
    ? `<button type="button" class="notify-count btn-secondary btn-xs" data-toggle-notify-list aria-controls="notifyList" aria-expanded="false">${result.everyone ? 'Everyone · ' : ''}${count} recipients ${iconSvg('chevronDown')}</button>`
    : '';
  const baseHtml = summary ? `${summary}<div class="notify-list" id="notifyList">${preview}</div>${blindControlHtml}${blindHint}` : preview + blindControlHtml + blindHint;
  const html = baseHtml + quotaHtml;
  patchHtml(bar, html);
  state.blindNeedsAgents = missingForBlind;
  $('sendBtn').disabled = missingForBlind || $('msgInput').disabled || sendingMessage;
  bar.classList.toggle('hidden', !html || state.popupMode === 'mention');
  const hasBlocked = result.recipients.some((r) => r.blockedInChannel);
  const emptyAll = Boolean(result.everyone && (!result.everyoneTargets || result.everyoneTargets.length === 0));
  bar.classList.toggle('has-problem', missingForBlind || result.problems.length > 0 || hasBlocked || emptyAll || quotaWarnings.length > 0);
}

function setComposerOptionsOpen(open) {
  setHidden('composerOptions', !open);
  $('composerOptionsBtn').setAttribute('aria-expanded', String(open));
  $('composerOptionsBtn').classList.toggle('active-toggle', open);
  lsSet('ahub_composer_options', open ? '1' : '0');
}

const isSendKey = (e) => e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229;

let fileSearchTimer = null;
let fileSearchSeq = 0;

function cancelFileSearch() { clearTimeout(fileSearchTimer); fileSearchTimer = null; fileSearchSeq++; }

function hideMentionPopup(keepSearch = false) {
  if (!keepSearch) cancelFileSearch();
  const popup = $('mentionPopup');
  popup.classList.add('hidden');
  popup.replaceChildren();
  $('msgInput').removeAttribute('aria-activedescendant');
  const bar = $('notifyBar');
  bar.classList.toggle('hidden', !bar.innerHTML);
  state.mentionMatches = [];
  state.fileMentionMatches = [];
  state.slashMatches = [];
  state.popupMode = null;
  state.mentionIdx = 0;
}

function selectPopupOption() {
  const popup = $('mentionPopup');
  const options = popup.querySelectorAll('.mention-option');
  options.forEach((opt, i) => {
    opt.classList.toggle('selected', i === state.mentionIdx);
    opt.setAttribute('aria-selected', String(i === state.mentionIdx));
  });
  const sel = options[state.mentionIdx];
  if (!sel) return;
  $('msgInput').setAttribute('aria-activedescendant', sel.id);
  const top = sel.offsetTop - 4;
  const bottom = sel.offsetTop + sel.offsetHeight + 4;
  if (top < popup.scrollTop) popup.scrollTop = top;
  else if (bottom > popup.scrollTop + popup.clientHeight) popup.scrollTop = bottom - popup.clientHeight;
}

function showMentionPopup() {
  const popup = $('mentionPopup');
  popup.querySelectorAll('.mention-option').forEach((opt, i) => {
    opt.id = 'mention-choice-' + i;
    opt.setAttribute('role', 'option');
    opt.tabIndex = -1;
  });
  if (state.popupMode === 'mention') setHidden('notifyBar', true);
  popup.classList.remove('hidden');
  selectPopupOption();
}

function renderMentionAndFilePopup() {
  const agents = state.mentionMatches || [];
  const files = state.fileMentionMatches || [];
  const total = agents.length + files.length;
  if (!total) return hideMentionPopup(Boolean(fileSearchTimer));
  state.popupMode = 'mention';
  state.mentionIdx = Math.max(0, Math.min(state.mentionIdx, total - 1));
  let idx = 0;
  let html = '';
  if (agents.length) {
    if (files.length) html += '<div class="mention-group-label mono-meta">@Agents</div>';
    html += agents.map((c) => {
      const cur = idx++;
      const context = agentContext(c);
      const detail = [context || c.client, !context.includes(c.matchedDetail || '') && c.matchedDetail].filter(Boolean).join(' · ');
      const title = ['@' + c.id, c.label, context, c.status].filter(Boolean).join(' · ');
      const badge = c.group
        ? `<span class="agent-badge avatar-ring" aria-hidden="true">${iconSvg('users')}</span>`
        : avatar(c, null, c.waiting ? 'listening' : c.presence || 'idle', state.publicConfig.defaultHuman);
      return `<button type="button" class="mention-option mention-agent ${agentHueClass(c.id)} ${cur === state.mentionIdx ? 'selected' : ''}" data-pick-mention="${escHtml(c.id)}" title="${escHtml(title)}">
        ${badge}
        <span class="mention-person">
          <span class="mention-handle"><strong>@${escHtml(c.id)}</strong>${c.label ? `<span>${escHtml(c.label)}</span>` : ''}</span>
          ${detail ? `<span class="mention-detail">${escHtml(detail)}</span>` : ''}
        </span>
        <span class="mention-state${c.blocked ? ' is-blocked' : ''}">${escHtml(c.status)}</span>
      </button>`;
    }).join('');
  }
  if (files.length) {
    html += '<div class="mention-group-label mono-meta">@Files</div>' + files.map((f) => {
      const cur = idx++;
      const fp = typeof f === 'string' ? f : f.path || '';
      const name = typeof f === 'object' && f.name ? f.name : fp.split('/').pop();
      const dir = typeof f === 'object' && f.dir ? f.dir : '';
      return `<button type="button" class="mention-option ${cur === state.mentionIdx ? 'selected' : ''}" data-pick-file="${escHtml(fp)}"><span class="mention-who">${iconSvg('file')} <strong>${escHtml(name)}</strong></span><span class="mono-meta">${escHtml(dir || fp)}</span></button>`;
    }).join('');
  }
  $('mentionPopup').innerHTML = html;
  showMentionPopup();
}

function updateMentionAutocomplete() {
  cancelFileSearch();
  state.fileMentionMatches = [];
  const box = $('msgInput');
  const pos = box.selectionStart;
  if (pos !== box.selectionEnd) return hideMentionPopup();
  const before = box.value.slice(0, pos);
  if (before.startsWith('/')) {
    const slashHits = matchSlashCommands(before, { skills: state.skills, simpleMode: state.uiMode === 'simple', teammate: isTeammateSession() });
    const slashTail = before.slice(1);
    if (!isTeammateSession() && !/\s/.test(slashTail) && 'handoff'.startsWith(slashTail.toLowerCase()) && !slashHits.some((c) => c.title === '/handoff')) {
      slashHits.unshift({ insert: '/handoff @', title: '/handoff', hint: 'Hand this over to another agent', usage: '/handoff @agent [note]', zeroArg: false });
    }
    if (slashHits.length) {
      state.popupMode = 'slash';
      state.slashMatches = slashHits;
      state.mentionMatches = [];
      state.fileMentionMatches = [];
      state.mentionIdx = Math.min(state.mentionIdx, state.slashMatches.length - 1);
      $('mentionPopup').innerHTML = state.slashMatches.map((c, i) =>
        `<button type="button" class="mention-option mention-slash ${i === state.mentionIdx ? 'selected' : ''}" data-pick-slash="${escHtml(c.insert)}" data-zero-arg="${c.zeroArg ? '1' : '0'}">
          <span class="mention-who"><strong>${escHtml(c.title)}</strong>${c.isSkill ? ' <span class="tag-pill">skill</span>' : ''}</span>
          <span class="mention-hint">${escHtml(c.hint)}</span>
        </button>`,
      ).join('');
      showMentionPopup();
      return;
    }
  }
  const match = mentionAtCursor(box.value, pos);
  if (!match) return hideMentionPopup();
  const query = match.query;
  const managedMap = managedAgentStates();
  const roleNames = [...new Set(Object.values(managedMap).map((m) => m.config.role))].filter((r) => r && !state.agents.some((a) => a.id === r));
  const activeChannel = composerChannel();
  const activeChDisplay = channelLabel(activeChannel);
  const activeRoster = activeChannelRoster(activeChannel);
  const reachAgents = Array.isArray(state.reachability?.agents) ? state.reachability.agents : [];
  const reachById = new Map(reachAgents.filter((r) => r?.id).map((r) => [String(r.id).toLowerCase(), r]));
  const snap = runnerSnapshot();
  const liveRunList = Array.isArray(snap?.liveRuns) ? snap.liveRuns : Array.isArray(snap?.live) ? snap.live : [];
  const busyAgents = new Set(liveRunList.map((r) => String(r?.agent || '').toLowerCase()).filter(Boolean));
  const deliveryModeVal = $('deliveryModeSelect')?.value === 'queue' ? 'queue' : 'steer';
  const reachStatusText = (r, id = '') => {
    const low = String(id || r?.id || '').toLowerCase();
    const m = managedMap[id] || managedMap[low] || null;
    if (m) {
      if (snap?.paused) return 'agents paused';
      if (m.state?.budget_paused || m.state?.status === 'budget_paused') return 'budget paused';
      if (m.state?.auth_paused) return 'needs sign-in';
      if (busyAgents.has(low) || m.state?.status === 'running' || m.state?.status === 'awaiting_approval') return `busy · will ${deliveryModeVal}`;
    }
    if (!r) return '';
    if (r.auth_paused) return 'needs sign-in';
    if (r.inbox_only) return r.status === 'offline' ? 'offline' : 'inbox';
    return { listening: 'listening', push: 'live push', auto_wake: 'auto-wake' }[r.state] || 'manual';
  };
  const registeredIds = new Set(state.agents.map((a) => String(a.id).toLowerCase()));
  const memberHint = (id, agentObj = null) => {
    const mem = getAgentChannelMembership(id, { channelRoster: activeRoster, reachability: state.reachability, channel: activeChannel, agent: agentObj });
    return mem === 'kicked' || (activeRoster.restricted && mem !== 'member') ? `not in #${activeChDisplay}` : '';
  };
  const autoWakeExtras = reachAgents
    .filter((r) => r?.id && !registeredIds.has(String(r.id).toLowerCase()) && (r.state === 'auto_wake' || r.cli_id))
    .map((r) => ({ id: r.id, label: r.label && r.label.toLowerCase() !== String(r.id).toLowerCase() ? r.label : '', status: memberHint(r.id) || reachStatusText(r) || 'auto-wake', fallback: true, blocked: Boolean(memberHint(r.id)), aliases: r.cli_aliases }));
  const allPreviewCount = Array.isArray(activeRoster.effective_all)
    ? activeRoster.effective_all.filter((id) => id !== String(state.currentSender || '').toLowerCase() && id !== String(state.publicConfig.defaultHuman || 'human').toLowerCase()).length
    : computeRoomRosterBuckets(state.agents, managedMap, state.publicConfig.defaultHuman, { reachability: state.reachability, channel: activeChannel, channelRoster: activeRoster }).activeInRoomCount;
  const recent = state.recentAuthors.get(activeChannel);
  const cutoff = Date.now() - 86400000;
  const candidates = [
    ...state.agents.filter((a) => a.id !== state.currentSender && !a.metadata?.removed_at && !a.metadata?.retired_at).map((a) => {
      const reach = reachById.get(String(a.id).toLowerCase()) || null;
      const managed = managedMap[a.id];
      const human = a.id === state.publicConfig.defaultHuman;
      const elsewhere = managed?.config?.noChannels || (managed?.config?.channels?.length && !managed.config.channels.includes(activeChannel));
      const notInRoom = human ? '' : memberHint(a.id, a);
      const paused = managed && (snap?.paused || managed.state?.auth_paused || managed.state?.budget_paused);
      const waiting = reach ? Boolean(reach.waiter_active || reach.state === 'push') : a.waiting;
      const offline = !waiting && a.status === 'offline' && !['auto_wake', 'listening'].includes(reach?.state);
      const status = human ? (isTeammateSession() ? 'Owner' : 'You') : notInRoom || (elsewhere ? 'other rooms' : managed?.config?.enabled === false ? 'disabled' : '') || reachStatusText(reach, a.id) || a.status;
      return {
        id: a.id, label: a.display_name && a.display_name !== a.id ? a.display_name : '', status, client: a.client,
        model: a.model || managed?.config?.model, role: a.role || managed?.config?.role || a.metadata?.role, focus: a.focus,
        metadata: a.metadata, aliases: reach?.cli_aliases, presence: a.status,
        here: Boolean(recent?.get(a.id) >= cutoff || activeRoster.members?.includes(a.id) || managed?.config?.channels?.includes(activeChannel)),
        blocked: Boolean(notInRoom || elsewhere || paused || managed?.config?.enabled === false),
        waiting, offline, fallback: reach?.state === 'auto_wake',
      };
    }),
    ...autoWakeExtras,
    ...roleNames.flatMap((r) => [{ id: r, group: true, status: 'least busy' }, { id: `${r}*`, group: true, status: 'all instances' }]),
    { id: 'all', group: true, label: allPreviewCount > 0 ? `Notify ${allPreviewCount} ${allPreviewCount === 1 ? 'AI' : 'AIs'} in #${activeChDisplay}` : `No AIs in #${activeChDisplay} yet`, status: 'room' },
  ];
  state.slashMatches = [];
  state.mentionMatches = rankMentions(candidates, query);
  if (state.uiMode !== 'simple' && query.length >= 1) {
    const reqId = fileSearchSeq;
    const wsId = state.workspaceId || 'default';
    fileSearchTimer = setTimeout(async () => {
      try {
        const res = await api(`/api/workspaces/${encodeURIComponent(wsId)}/files?q=${encodeURIComponent(query)}&limit=8`);
        if (reqId !== fileSearchSeq || box.selectionStart !== pos || box.value.slice(0, pos) !== before || wsId !== (state.workspaceId || 'default')) return;
        state.fileMentionMatches = Array.isArray(res?.files) ? res.files.slice(0, 8) : [];
        renderMentionAndFilePopup();
      } catch { /* ignore */ } finally {
        if (reqId === fileSearchSeq) fileSearchTimer = null;
      }
    }, 90);
  }
  renderMentionAndFilePopup();
}

function finishComposerCompletion(box, value, caret, { kitchen = false, reautocomplete = false } = {}) {
  box.value = value;
  box.focus();
  box.setSelectionRange(caret, caret);
  hideMentionPopup();
  if (reautocomplete) return updateMentionAutocomplete();
  syncComposerRows(box, 2, 8);
  persistCurrentDraft();
  updateNotifyBar();
  if (kitchen) renderKitchenBarUI();
}

function insertFileCompletion(filePath) {
  const box = $('msgInput');
  const pos = box.selectionStart;
  const replaced = box.value.slice(0, pos).replace(/@[a-zA-Z0-9_./-]*$/, `\`${filePath}\` `);
  const curFiles = $('filesInput').value.split(',').map((s) => s.trim()).filter(Boolean);
  if (!curFiles.includes(filePath)) $('filesInput').value = [...curFiles, filePath].join(', ');
  finishComposerCompletion(box, replaced + box.value.slice(pos), replaced.length);
}

const insertSlashCompletion = (insertText) => finishComposerCompletion($('msgInput'), insertText, insertText.length, { reautocomplete: true });

function insertMentionCompletion(agentId) {
  const box = $('msgInput');
  const match = mentionAtCursor(box.value, box.selectionStart);
  if (!match) return hideMentionPopup();
  const after = box.value.slice(match.end);
  const replaced = box.value.slice(0, match.start) + '@' + agentId + (/^[\s,.!?:;)]/.test(after) ? '' : ' ');
  finishComposerCompletion(box, replaced + after, replaced.length, { kitchen: true });
}

// ---------------- Connect Apps Modal ----------------

let connectPreviewReq = 0;
let connectPreviewTimer = null;

const setupClientById = (id) => (state.setupClientsData?.clients || []).find((c) => c?.id === id) || null;
const configuredClientIds = () => new Set((state.setupClientsData?.clients || []).filter((c) => c?.configured).map((c) => c.id));
const isAutoSetupClient = (id) => Boolean(CONNECT_APPS.find((a) => a.id === id)?.cliClient);
const cleanConnectAgent = () => String(state.connectAgent || $('connectAgentName')?.value?.trim() || defaultConnectHandle(state.connectClient) || 'claude').trim().toLowerCase().replace(/^@/, '').replace(/[^a-z0-9_-]/g, '') || 'claude';

const windowHandleOptions = () => ({
  aliases: state.publicConfig.aliases || {},
  defaultHuman: state.publicConfig.defaultHuman,
  occupied: [
    ...state.agents.map((a) => a.id),
    ...Object.values(managedAgentStates()).flatMap((m) => [m.config?.id, m.config?.role]),
    ...(state.reachability?.agents || []).flatMap((r) => [r.id, ...(r.cli_aliases || [])]),
  ],
});

function refreshWindowSetup() {
  const input = $('windowHandle');
  const dedicated = $('windowDedicated').checked;
  const options = windowHandleOptions();
  if (!input.dataset.edited) input.value = suggestWindowHandle(cleanConnectAgent(), options);
  const result = sessionInstructions({ ...options, handle: input.value, role: $('windowRole').value, dedicated });
  const hint = $('windowSetupHint');
  hint.textContent = result.error || (dedicated ? `This connection will request @${result.handle} as its default.` : 'Leave unchecked if unsure. Other windows keep their names.');
  hint.classList.toggle('is-error', Boolean(result.error));
  input.setAttribute('aria-invalid', String(Boolean(result.error)));
  $('copyWindowSetup').disabled = Boolean(result.error);
  setHidden('windowSetupText', true);
  return result;
}

function clearMintedToken() {
  state.mintedToken = null;
  setText('mintedTokenValue', '');
  setHidden('mintedTokenBox', true);
}

function renderDetectedBarUI() {
  const bar = $('detectedClientsBar');
  if (!bar || !Array.isArray(state.setupClientsData?.clients)) return;
  const html = renderSetupDetectedBar(state.setupClientsData, { applyingAll: state.setupApplyingAll });
  bar.innerHTML = html;
  bar.classList.toggle('hidden', !html);
}

function renderConnectBrowser() {
  if ($('connectCategoryPills')) $('connectCategoryPills').innerHTML = renderConnectCategories(state.connectCategory, state.connectQuery);
  if ($('connectAppGrid')) {
    $('connectAppGrid').innerHTML = renderConnectAppGrid({ category: state.connectCategory, query: state.connectQuery, activeClient: state.connectClient, configuredIds: configuredClientIds(), uiMode: state.uiMode });
  }
  setHidden('connectSearchClear', !String(state.connectQuery || '').trim());
}

function renderConnectSnippet() {
  const agent = cleanConnectAgent();
  if ($('windowSetup')?.open && !$('windowHandle').dataset.edited) refreshWindowSetup();
  setText('mintTokenBtn', `Generate token for @${agent}`);
  const activeTok = state.mintedToken?.agent_id === agent ? state.mintedToken.token : '';
  const snippet = buildConnectSnippet(state.connectClient, agent, { ...state.publicConfig, remoteAccess: state.remoteAccess }, activeTok);
  const detailEl = $('connectDetailCard');
  if (!detailEl) return;
  preserveFocus(detailEl, '#connectAgentName', () => {
    detailEl.innerHTML = renderConnectDetails(snippet, {
      runnersEnabled: Boolean(state.publicConfig.runnersEnabled), agentName: agent, localSetupAvailable: state.setupLocalAvailable,
      setupClient: setupClientById(state.connectClient), preview: state.setupPreview, previewLoading: state.setupPreviewLoading,
      applying: state.setupApplying, applyResult: state.setupApplyResult, manualOpen: state.connectManualOpen,
      hooksStatus: state.setupHooksData, hooksAvailable: state.setupHooksAvailable, hooksBusy: state.setupHooksBusy,
      hooksResult: state.setupHooksResult, includeAsyncRewake: state.hooksIncludeAsyncRewake,
      remoteAccess: state.remoteAccess, remoteOriginsBusy: Boolean(state.remoteOriginsBusy),
    });
  });
}

function updateConnectAgentInPlace(rawValue) {
  state.connectAgentCustom = true;
  state.connectAgent = String(rawValue || '');
  const agent = cleanConnectAgent();
  setText('mintTokenBtn', `Generate token for @${agent}`);
  const activeTok = state.mintedToken?.agent_id === agent ? state.mintedToken.token : '';
  const snippet = buildConnectSnippet(state.connectClient, agent, { ...state.publicConfig, remoteAccess: state.remoteAccess }, activeTok);
  setText('connectSnippetMeta', snippet.meta || '');
  setText('connectSnippetCode', snippet.code || '');
  const detailEl = $('connectDetailCard');
  if (detailEl) {
    detailEl.querySelectorAll('[data-step-handle]').forEach((node) => { node.textContent = `@${agent}`; });
    detailEl.querySelectorAll('[data-setup-test-chat]').forEach((node) => { node.dataset.setupTestChat = agent; });
  }
  clearTimeout(connectPreviewTimer);
  connectPreviewTimer = setTimeout(() => loadConnectPreview(), 260);
}

async function loadConnectPreview() {
  const clientId = state.connectClient;
  if (!isAutoSetupClient(clientId) || !state.setupLocalAvailable) { state.setupPreview = null; state.setupPreviewLoading = false; return; }
  const reqId = ++connectPreviewReq;
  state.setupPreviewLoading = true;
  if ($('connectDialog')?.open && document.activeElement?.id !== 'connectAgentName') renderConnectSnippet();
  try {
    const res = await postJson('/api/setup/preview', { client: clientId, agent: cleanConnectAgent(), action: 'connect' });
    if (reqId !== connectPreviewReq) return;
    state.setupPreview = res && res.ok !== false ? res : null;
  } catch (err) {
    if (reqId !== connectPreviewReq) return;
    state.setupPreview = null;
    if (err?.status === 403) state.setupLocalAvailable = false;
  } finally {
    if (reqId === connectPreviewReq) {
      state.setupPreviewLoading = false;
      if ($('connectDialog')?.open) renderConnectSnippet();
    }
  }
}

async function loadSetupClients({ keepApplyResult = false } = {}) {
  const bar = $('detectedClientsBar');
  try {
    const data = await api('/api/setup/clients');
    if (Array.isArray(data?.clients)) {
      state.setupClientsData = data;
      state.setupLocalAvailable = data.local_setup_available !== false;
      if (!keepApplyResult) state.setupApplyResult = null;
      renderDetectedBarUI();
      renderConnectBrowser();
      renderConnectSnippet();
      return data;
    }
  } catch {
    state.setupClientsData = null;
    state.setupLocalAvailable = false;
    if (bar) {
      try {
        const html = renderDetectedClients(await api('/api/runner/detected-clients'));
        bar.innerHTML = html;
        bar.classList.toggle('hidden', !html);
      } catch { bar.classList.add('hidden'); }
    }
    renderConnectBrowser();
    renderConnectSnippet();
  }
  return null;
}

async function applyConnectSetup(action = 'connect') {
  const clientId = state.connectClient;
  if (!isAutoSetupClient(clientId) || state.setupApplying) return;
  state.setupApplying = true;
  state.setupApplyResult = null;
  renderConnectSnippet();
  try {
    const res = await postJson('/api/setup/apply', { client: clientId, agent: cleanConnectAgent(), action });
    state.setupApplyResult = res || { ok: true, action, connected: action !== 'disconnect', results: [] };
    const first = Array.isArray(res?.results) ? res.results[0] : null;
    const label = first?.label || CONNECT_APPS.find((a) => a.id === clientId)?.label || clientId;
    if (res?.ok !== false && !first?.error) {
      showToast(action === 'disconnect' ? `Disconnected ${label}` : `Connected ${label} (backup saved)`, action === 'disconnect' ? 'info' : 'success', 3200);
    } else if (first?.error) {
      state.setupApplyResult = { ok: false, error: first.error };
      showToast(first.error, 'error', 4000);
    }
    await loadSetupClients({ keepApplyResult: true });
    await loadConnectPreview();
  } catch (err) {
    if (err?.status === 403) state.setupLocalAvailable = false;
    state.setupApplyResult = { ok: false, error: err?.message || 'Could not update app config automatically.' };
    showToast(err?.message || 'Automatic setup failed', 'error', 4000);
  } finally {
    state.setupApplying = false;
    renderConnectBrowser();
    renderConnectSnippet();
  }
}

async function applyConnectAllDetected() {
  if (state.setupApplyingAll || !state.setupLocalAvailable) return;
  const targets = (state.setupClientsData?.clients || []).filter((c) => c?.detected && !c.configured).map((c) => c.id);
  if (!targets.length) return;
  state.setupApplyingAll = true;
  renderDetectedBarUI();
  try {
    const res = await postJson('/api/setup/apply', { clients: targets, action: 'connect' });
    const results = res?.results || [];
    const connected = results.filter((r) => ['created', 'updated', 'unchanged'].includes(r?.status));
    const failed = results.filter((r) => r?.error).map((r) => `${r.label || r.client}: ${r.error}`);
    const count = new Set(connected.map((r) => r.client)).size; // one result per settings file, and an app can have two
    const summary = `Connected ${count} detected ${count === 1 ? 'app' : 'apps'}`;
    if (failed.length) showToast(`${count ? `${summary}. ` : ''}Not connected: ${failed.join('; ')}`, 'error', 6000);
    else showToast(`${summary}${connected.some((r) => r.backup) ? ' (backups saved)' : ''}`, 'success', 3500);
    await loadSetupClients({ keepApplyResult: false });
    await loadConnectPreview();
  } catch (err) {
    if (err?.status === 403) state.setupLocalAvailable = false;
    showToast(err?.message || 'Could not connect all detected apps', 'error', 4000);
  } finally {
    state.setupApplyingAll = false;
    renderDetectedBarUI();
    renderConnectBrowser();
    renderConnectSnippet();
  }
}

function testConnectedAgentInChat(handle) {
  const clean = String(handle || cleanConnectAgent()).trim().replace(/^@/, '') || 'claude';
  if ($('connectDialog')?.open) $('connectDialog').close();
  switchView('chat');
  const box = $('msgInput');
  if (box) finishComposerCompletion(box, `@${clean} hello`, `@${clean} hello`.length, { kitchen: true });
}

async function loadSetupHooks() {
  try {
    const data = await api('/api/setup/hooks');
    if (data && data.ok !== false && (data.clients || data.claude || data['claude-code'] || data.cursor)) {
      state.setupHooksData = data;
      state.setupHooksAvailable = true;
      const cc = data.clients?.['claude-code'] || data.clients?.claude || data['claude-code'] || data.claude;
      if (cc?.installed && typeof cc.includeAsyncRewake === 'boolean') state.hooksIncludeAsyncRewake = cc.includeAsyncRewake;
      if ($('connectDialog')?.open) renderConnectSnippet();
      return data;
    }
  } catch (err) {
    if (err?.status === 403 || err?.status === 404) {
      state.setupHooksAvailable = false;
      if ($('connectDialog')?.open) renderConnectSnippet();
    }
  }
  return null;
}

async function applySetupHooks(clientKey, action = 'install') {
  if (!clientKey || state.setupHooksBusy) return;
  const includeAsyncRewake = clientKey === 'claude-code' ? state.hooksIncludeAsyncRewake !== false : undefined;
  state.setupHooksBusy = true;
  state.setupHooksResult = null;
  renderConnectSnippet();
  try {
    const res = await postJson('/api/setup/hooks', { client: clientKey, action, ...(includeAsyncRewake !== undefined ? { includeAsyncRewake } : {}) });
    const { app, feature } = HOOK_APPS[clientKey];
    state.setupHooksResult = { ok: true, client: clientKey, action, backup: res?.backup || res?.backupPath || '', path: res?.configPath || res?.path || '' };
    showToast(`Turned ${action === 'uninstall' ? 'off' : 'on'} ${feature} in ${app}`, action === 'uninstall' ? 'info' : 'success', 3200);
    await loadSetupHooks();
    loadReachability().catch(() => {});
  } catch (err) {
    if (err?.status === 403) state.setupHooksAvailable = false;
    state.setupHooksResult = { ok: false, client: clientKey, action, error: err?.message || 'The settings file was not changed.' };
    showToast(err?.message || 'The settings file was not changed.', 'error', 4000);
  } finally {
    state.setupHooksBusy = false;
    renderConnectSnippet();
  }
}

async function loadRemoteAccess() {
  if (isTeammateSession()) return null;
  try {
    const data = await getRemoteAccess();
    if (data && data.ok !== false) {
      state.remoteAccess = data;
      if (state.settingsData?.effective && Array.isArray(data.allowedOrigins)) state.settingsData.effective = { ...state.settingsData.effective, allowedOrigins: data.allowedOrigins };
      if ($('settingsDialog')?.open && state.settingsTab === 'connections') renderSettingsModal();
      if ($('connectDialog')?.open && state.connectClient === 'chatgpt') renderConnectSnippet();
      return data;
    }
  } catch { /* optional or owner-only */ }
  return null;
}

const toggleChatGPTOrigins = () => {
  const enableChatGPT = !state.remoteAccess?.chatgptOriginsEnabled;
  return changeRemoteOrigins({ enableChatGPT }, enableChatGPT ? 'Allowed chatgpt.com' : 'chatgpt.com is no longer allowed');
};

const changeTailscaleOrigin = ({ remoteOrigin, remoteOriginAction }) => remoteOriginAction === 'remove'
  ? changeRemoteOrigins({ removeOrigin: remoteOrigin }, `${remoteOrigin} is no longer allowed`)
  : changeRemoteOrigins({ addOrigin: remoteOrigin }, `Allowed ${remoteOrigin}`);

async function changeRemoteOrigins(change, okMsg) {
  if (isTeammateSession() || state.remoteOriginsBusy) return;
  state.remoteOriginsBusy = true;
  if ($('settingsDialog')?.open && state.settingsTab === 'connections') renderSettingsModal();
  if ($('connectDialog')?.open && state.connectClient === 'chatgpt') renderConnectSnippet();
  try {
    const { allowedOrigins, chatgptOriginsEnabled } = await updateRemoteOrigins(change);
    state.remoteAccess = { ...(state.remoteAccess || {}), allowedOrigins, chatgptOriginsEnabled };
    if (state.settingsData?.effective) state.settingsData.effective = { ...state.settingsData.effective, allowedOrigins };
    showToast(okMsg, 'success', 2800);
    await loadRemoteAccess();
  } catch (err) {
    showToast(err?.message || 'Could not update the allowed addresses', 'error', 4000);
  } finally {
    state.remoteOriginsBusy = false;
    if ($('settingsDialog')?.open) renderSettingsModal();
    if ($('connectDialog')?.open) renderConnectSnippet();
  }
}

function urlBase64ToUint8Array(base64Url) {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

async function handleRemoteTunnel(action) {
  if (isTeammateSession() || state.remoteTunnelBusy) return;
  state.remoteTunnelBusy = true;
  if ($('settingsDialog')?.open && state.settingsTab === 'connections') renderSettingsModal();
  try {
    const res = action === 'stop' ? await stopRemoteTunnel() : await startRemoteTunnel('cloudflared');
    if (res?.tunnel) state.remoteAccess = { ...(state.remoteAccess || {}), tunnel: res.tunnel };
    state.remotePairCode = null;
    showToast(
      action === 'stop' ? 'Quick Tunnel stopped' : `Quick Tunnel is open: ${res?.tunnel?.url || ''}`,
      action === 'stop' ? 'info' : 'success',
      3600,
    );
    await loadRemoteAccess();
  } catch (err) {
    showToast(err?.message || 'Could not start or stop the tunnel', 'error', 5000);
  } finally {
    state.remoteTunnelBusy = false;
    if ($('settingsDialog')?.open && state.settingsTab === 'connections') renderSettingsModal();
  }
}

async function handleGeneratePairQr() {
  if (isTeammateSession() || state.remotePairBusy) return;
  state.remotePairBusy = true;
  if ($('settingsDialog')?.open && state.settingsTab === 'connections') renderSettingsModal();
  try {
    const res = await createRemotePairCode(reachableHubUrl(state.remoteAccess));
    state.remotePairCode = res;
    showToast('Sign-in code ready. It works once, for 3 minutes.', 'success', 3200);
  } catch (err) {
    showToast(err?.message || 'Could not generate pairing QR', 'error', 4000);
  } finally {
    state.remotePairBusy = false;
    if ($('settingsDialog')?.open && state.settingsTab === 'connections') renderSettingsModal();
  }
}

async function handleWebPushAction(action) {
  if (isTeammateSession() || state.webPushBusy) return;
  state.webPushBusy = true;
  state.webPushStatusMsg = '';
  if ($('settingsDialog')?.open && state.settingsTab === 'connections') renderSettingsModal();
  try {
    if (action === 'test') {
      const res = await sendTestWebPush();
      state.webPushStatusMsg = res?.sent > 0
        ? `Sent encrypted test alert to ${res.sent} ${res.sent === 1 ? 'device' : 'devices'}.`
        : 'No push devices reached — make sure notifications are allowed on your device.';
      showToast(state.webPushStatusMsg, res?.sent > 0 ? 'success' : 'info', 3500);
    } else if (action === 'unsubscribe') {
      let endpoint = '';
      if ('serviceWorker' in navigator && 'PushManager' in window) {
        const reg = await navigator.serviceWorker.getRegistration('/').catch(() => null);
        const sub = await reg?.pushManager?.getSubscription?.().catch(() => null);
        if (sub) {
          endpoint = sub.endpoint || '';
          await sub.unsubscribe().catch(() => {});
        }
      }
      await unsubscribeWebPush(endpoint);
      state.webPushStatusMsg = `Push alerts are off for ${endpoint ? 'this device' : 'all devices'}.`;
      showToast('Push alerts are off', 'info', 2600);
      await loadRemoteAccess();
    } else if (action === 'subscribe') {
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
        state.webPushStatusMsg = 'Push alerts need a secure address (Quick Tunnel or Tailscale) and a browser that supports them.';
        showToast(state.webPushStatusMsg, 'info', 4500);
      } else {
        const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
        if (perm !== 'granted') {
          state.webPushStatusMsg = 'This browser blocks notifications for Agent Hub. Allow them in its site settings.';
          showToast(state.webPushStatusMsg, 'error', 4000);
        } else {
          const reg = await navigator.serviceWorker.ready;
          let pubKey = state.remoteAccess?.push?.publicKey || '';
          if (!pubKey) {
            const st = await getWebPushStatus().catch(() => null);
            pubKey = st?.publicKey || '';
          }
          if (!pubKey) throw new Error('Could not load VAPID public key');
          let sub = await reg.pushManager.getSubscription();
          if (!sub) {
            sub = await reg.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: urlBase64ToUint8Array(pubKey),
            });
          }
          const label = /iphone|ipad/i.test(navigator.userAgent) ? 'iPhone/iPad'
            : /android/i.test(navigator.userAgent) ? 'Android'
              : /mac/i.test(navigator.userAgent) ? 'macOS Browser'
                : /win/i.test(navigator.userAgent) ? 'Windows Browser' : 'Browser';
          await subscribeWebPush(sub.toJSON(), label);
          state.webPushStatusMsg = `Encrypted push alerts enabled for ${label}.`;
          showToast(state.webPushStatusMsg, 'success', 3400);
          await loadRemoteAccess();
        }
      }
    }
  } catch (err) {
    state.webPushStatusMsg = err?.message || 'Push action failed';
    showToast(state.webPushStatusMsg, 'error', 4500);
  } finally {
    state.webPushBusy = false;
    if ($('settingsDialog')?.open && state.settingsTab === 'connections') renderSettingsModal();
  }
}

function selectConnectClient(clientId, { ensureVisible = false } = {}) {
  if (!clientId) return;
  Object.assign(state, { connectClient: clientId, connectManualOpen: null, setupApplyResult: null, setupHooksResult: null, setupPreview: null });
  if (!state.connectAgentCustom) state.connectAgent = defaultConnectHandle(clientId);
  if (ensureVisible && !filterConnectApps(state.connectCategory, state.connectQuery).some((a) => a.id === clientId)) {
    state.connectCategory = 'all';
    state.connectQuery = '';
    if ($('connectSearchInput')) $('connectSearchInput').value = '';
  }
  renderConnectBrowser();
  renderConnectSnippet();
  loadConnectPreview();
  if (clientId === 'chatgpt' && !state.remoteAccess) loadRemoteAccess();
}

const renderScopedTokensUI = () => { if ($('scopedTokenList')) $('scopedTokenList').innerHTML = renderScopedTokensList(state.scopedTokens); };

async function loadScopedTokens() {
  if (!$('scopedTokensSection')) return;
  try {
    const data = await api('/api/tokens');
    state.scopedTokens = Array.isArray(data.tokens) ? data.tokens : [];
    setHidden('scopedTokensSection', false);
    setHidden('scopedTokensDetails', false);
    renderScopedTokensUI();
  } catch {
    setHidden('scopedTokensSection', true);
    setHidden('scopedTokensDetails', true);
  }
}

function openConnectDialog() {
  clearMintedToken();
  $('windowSetup').open = false;
  $('windowSetupForm').reset();
  delete $('windowHandle').dataset.edited;
  Object.assign(state, { connectManualOpen: null, setupApplyResult: null, setupHooksResult: null, setupPreview: null });
  if (!state.connectAgentCustom) state.connectAgent = defaultConnectHandle(state.connectClient);
  setText('tokenErr', '');
  if ($('connectSearchInput')) $('connectSearchInput').value = state.connectQuery || '';
  renderConnectBrowser();
  renderConnectSnippet();
  refreshWindowSetup();
  $('connectDialog').showModal();
  loadSetupClients().then(() => loadConnectPreview());
  loadSetupHooks();
  loadScopedTokens();
  loadRemoteAccess();
}

// ---------------- v3.8.0: 30-Second First-Run Wizard & Push-to-Talk Voice Dictation ----------------

const selectedStarterIds = () => Array.from(document.querySelectorAll('#starterParticipants input:checked'), (b) => b.value);

function roomStarterParticipants(buckets) {
  const channel = composerChannel();
  const active = buckets || computeRoomRosterBuckets(state.agents, managedAgentStates(), state.publicConfig.defaultHuman, { reachability: state.reachability, channel, channelRoster: activeChannelRoster(channel) });
  return starterParticipants(active, { channel, sender: state.currentSender, paused: runnerSnapshot()?.paused });
}

function syncStarterParticipants(buckets, selected = selectedStarterIds()) {
  const slot = $('starterParticipants');
  if (!slot) return;
  const participants = roomStarterParticipants(buckets);
  const sig = JSON.stringify(participants);
  if (slot.dataset.signature !== sig) {
    const focused = slot.contains(document.activeElement) ? document.activeElement.value : '';
    slot.dataset.signature = sig;
    slot.innerHTML = renderStarterParticipants(participants);
    for (const box of slot.querySelectorAll('input')) {
      box.checked = selected.includes(box.value);
      if (box.value === focused) box.focus({ preventScroll: true });
    }
  }
  const count = selectedStarterIds().length;
  const grid = $('onboardingBody').querySelector('.onboarding-starter-grid');
  grid.classList.toggle('hidden', participants.length === 0);
  for (const btn of grid.querySelectorAll('button')) btn.disabled = state.onboardingConnecting || count < Number(btn.dataset.minAgents);
  const hint = $('starterRecipientHint');
  if (hint) {
    const next = count === 0 ? 'Choose who should receive your draft.' : count < 2 ? 'Ready to check the connection. Select a second AI for the other drafts.' : `${count} selected. Pick a draft to edit before sending.`;
    if (hint.textContent !== next) hint.textContent = next;
  }
}

function renderOnboardingWizardUI() {
  const body = $('onboardingBody');
  if (!body) return;
  const selected = selectedStarterIds();
  const wasOpen = body.querySelector('.onboarding-prompts')?.open;
  body.innerHTML = renderOnboardingWizard(state.onboarding || {}, { connecting: Boolean(state.onboardingConnecting), connectResult: state.onboardingResult, includeLockGuards: state.onboardingIncludeLockGuards !== false });
  if (wasOpen) body.querySelector('.onboarding-prompts').open = true;
  syncStarterParticipants(null, selected);
}

async function openOnboardingWizard({ refresh = true } = {}) {
  if (isTeammateSession()) return;
  const dlg = $('onboardingDialog');
  if (!dlg) return;
  closeMobileDrawers();
  renderOnboardingWizardUI();
  if (!dlg.open) dlg.showModal();
  if (refresh) {
    try {
      const status = await getOnboardingStatus();
      if (status && status.ok !== false) { state.onboarding = status; if (dlg.open) renderOnboardingWizardUI(); }
    } catch { /* keep fallback state */ }
  }
}

async function checkOnboardingAutoOpen() {
  if (isTeammateSession() || state.onboardingAutoChecked) return;
  if (typeof window.__ahubChangeRoom === 'function') return;
  state.onboardingAutoChecked = true;
  try {
    const status = await getOnboardingStatus();
    if (!status || status.ok === false) return;
    state.onboarding = status;
    if (status.showWizard === true && !status.dismissed && !document.querySelector('dialog[open]')) {
      renderOnboardingWizardUI();
      $('onboardingDialog')?.showModal();
    }
  } catch { /* endpoint optional */ }
}

async function handleOnboardingConnectAll() {
  if (isTeammateSession() || state.onboardingConnecting) return;
  state.onboardingConnecting = true;
  state.onboardingResult = null;
  renderOnboardingWizardUI();
  try {
    const res = await onboardingConnectAll({ includeLockGuards: state.onboardingIncludeLockGuards !== false });
    state.onboardingResult = res || { ok: true, connected: [], skipped: [], hooksInstalled: [], backups: [], summary: 'Setup complete.' };
    showToast(res?.ok === false ? 'Some apps were not connected' : res?.summary || 'Connected the apps found here', res?.ok === false ? 'error' : 'success', 3400);
    const [freshStatus] = await Promise.all([getOnboardingStatus().catch(() => null), loadOverview().catch(() => {}), loadReachability().catch(() => {})]);
    if (freshStatus && freshStatus.ok !== false) state.onboarding = freshStatus;
  } catch (err) {
    state.onboardingResult = { ok: false, error: err?.message || 'The apps were not connected.' };
    showToast(state.onboardingResult.error, 'error', 4000);
  } finally {
    state.onboardingConnecting = false;
    renderOnboardingWizardUI();
  }
}

/** Turns on the missing file protection without connecting the apps again. In Claude Code it comes with live @mentions; its idle wake stays as it is. */
async function handleOnboardingProtect(btn) {
  if (isTeammateSession() || btn.disabled) return;
  btn.disabled = true;
  const { hooksAvailable = {}, hooksStatus = {} } = state.onboarding || {};
  const done = [], failed = [], backups = [];
  let mentionsToo = false;
  for (const [key, client] of [['claudeCode', 'claude-code'], ['cursor', 'cursor']]) {
    const status = hooksStatus[key];
    if (!hooksAvailable[key] || status?.leaseGuardInstalled) continue;
    const { app } = HOOK_APPS[client];
    try {
      const res = await postJson('/api/setup/hooks', { client, action: 'install', includeAsyncRewake: Boolean(status?.includeAsyncRewake) });
      done.push(app);
      if (res?.backup) backups.push(res.backup);
      if (client === 'claude-code' && !status?.installed) mentionsToo = true;
    } catch (err) {
      failed.push(`${app}: ${err?.message || 'The settings file was not changed.'}`);
    }
  }
  const on = done.length ? `File protection is on in ${done.join(' and ')}.` : '';
  state.onboardingResult = failed.length
    ? { ok: false, error: `${on} File protection is not on in ${failed.join('; ')}`.trim() }
    : { ok: true, backups, summary: `${on} Restart ${done.length > 1 ? 'them if they are' : 'it if it is'} open.${mentionsToo ? ' Claude Code now also shows new @mentions.' : ''}` };
  const status = await getOnboardingStatus().catch(() => null);
  if (status && status.ok !== false) state.onboarding = status;
  renderOnboardingWizardUI();
}

async function handleOnboardingDismiss() {
  if (isTeammateSession()) return;
  await dismissOnboarding().catch(() => {});
  state.onboarding = { ...(state.onboarding || {}), dismissed: true, showWizard: false };
  if ($('onboardingDialog')?.open) $('onboardingDialog').close();
}

function bindOnboardingWizardEvents() {
  bindDialog('onboardingDialog', 'closeOnboardingBtn');
  on('onboardingBody', 'toggle', (e) => {
    if (e.target.matches('.onboarding-prompts') && e.target.open && window.innerWidth <= 600 && e.target.querySelector('summary') === document.activeElement) e.target.scrollIntoView({ block: 'start' });
  }, true);
  on('onboardingBody', 'change', (e) => {
    if (e.target.name === 'starterRecipient') return syncStarterParticipants();
    const cb = e.target.closest('#onboardingLockGuardsCheck');
    if (cb) {
      state.onboardingIncludeLockGuards = Boolean(cb.checked);
      const label = $('onboardingBody').querySelector('[data-connect-label]');
      if (label) label.textContent = cb.checked ? 'Connect all with file protection' : 'Connect all';
    }
  });
  delegate('onboardingBody', {
    '[data-onboarding-connect-all]': () => handleOnboardingConnectAll(),
    '[data-onboarding-protect]': (btn) => handleOnboardingProtect(btn),
    '[data-onboarding-dismiss]': () => handleOnboardingDismiss(),
    '[data-onboarding-open-connect]': () => { $('onboardingDialog')?.close(); openConnectDialog(); },
    '[data-onboarding-starter-prompt]': async (btn) => {
      const isBlind = btn.dataset.onboardingStarterBlind === '1';
      const result = starterDraft(String(btn.dataset.onboardingStarterPrompt || '').trim(), selectedStarterIds(), roomStarterParticipants(), Number(btn.dataset.minAgents));
      if (result.error) { syncStarterParticipants(); return setText('starterRecipientHint', result.error); }
      const box = $('msgInput');
      if (box.disabled) return showToast('Open a writable room first.', 'info');
      if (box.value.trim() && !window.confirm('Replace the current message draft with this starter?')) return;
      switchView('chat');
      state.blindCompose = isBlind;
      box.value = result.text;
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await handleOnboardingDismiss();
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
      showToast(isBlind ? 'Blind comparison ready to edit' : 'Draft ready to edit', 'success', 2400);
    },
  });
}

const getSpeechRecognitionCtor = () => typeof window === 'undefined' ? null : window.SpeechRecognition || window.webkitSpeechRecognition || null;

function knownVoiceAgentHandles() {
  const ids = new Set();
  for (const a of state.agents || []) if (a?.id && a.id !== 'system' && a.id !== state.publicConfig.defaultHuman) ids.add(a.id);
  const managed = managedAgentStates();
  if (managed && typeof managed === 'object') {
    for (const [k, m] of Object.entries(managed)) {
      const id = m?.config?.id || k;
      if (id && id !== 'system' && id !== state.publicConfig.defaultHuman) ids.add(id);
    }
  }
  return [...ids];
}

function setVoiceMeterLevel(lvl) {
  const el = $('voiceMeter');
  if (!el) return;
  const clamped = Math.max(0, Math.min(5, Math.round(Number(lvl) || 0)));
  if (state.voice.micLevel === clamped) return;
  state.voice.micLevel = clamped;
  el.className = `voice-meter is-lvl-${clamped}`;
}

function stopVoiceMeter() {
  if (state.voice.micRaf) { cancelAnimationFrame(state.voice.micRaf); state.voice.micRaf = 0; }
  if (state.voice.micStream) {
    try { for (const t of state.voice.micStream.getTracks()) t.stop(); } catch { /* ignore */ }
    state.voice.micStream = null;
  }
  if (state.voice.micCtx) {
    try { state.voice.micCtx.close?.().catch?.(() => {}); } catch { /* ignore */ }
    state.voice.micCtx = null;
  }
  setVoiceMeterLevel(0);
}

const VOICE_STOP_DRAIN_MS = 900;
const VOICE_RECONNECT_DELAY_MS = 120;
const VOICE_SILENT_WARN_MS = 2500;
const VOICE_MAX_FAST_ENDS = 3;

function clearVoiceTimers() {
  if (state.voice.stopTimer) { clearTimeout(state.voice.stopTimer); state.voice.stopTimer = null; }
  if (state.voice.restartTimer) { clearTimeout(state.voice.restartTimer); state.voice.restartTimer = null; }
}

async function startVoiceMeter() {
  if (state.voice.micStream || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (typeof AudioCtx !== 'function') return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (!state.voice.wantActive) {
      for (const t of stream.getTracks()) t.stop();
      return;
    }
    const trackLabel = String(stream.getAudioTracks?.()?.[0]?.label || '').trim();
    if (trackLabel) state.voice.micLabel = trackLabel;
    const ctx = new AudioCtx();
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    src.connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    state.voice.micStream = stream;
    state.voice.micCtx = ctx;
    state.voice.peakRms = 0;
    state.voice.silentWarned = false;
    const tick = () => {
      if (!state.voice.wantActive || !state.voice.micStream) return stopVoiceMeter();
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / data.length);
      if (rms > state.voice.peakRms) state.voice.peakRms = rms;
      const level = rms < 0.015 ? 0 : Math.min(5, Math.ceil(rms * 28));
      setVoiceMeterLevel(level);
      if (
        !state.voice.silentWarned &&
        !state.voice.capturedInHold &&
        !state.voice.interim &&
        state.voice.peakRms < 0.008 &&
        Date.now() - state.voice.startedAt >= VOICE_SILENT_WARN_MS
      ) {
        state.voice.silentWarned = true;
        syncVoiceDictationUI();
      } else if (state.voice.silentWarned && (state.voice.peakRms >= 0.015 || state.voice.interim || state.voice.capturedInHold)) {
        state.voice.silentWarned = false;
        syncVoiceDictationUI();
      }
      state.voice.micRaf = requestAnimationFrame(tick);
    };
    tick();
  } catch {
    /* SpeechRecognition can still run without Web Audio meter */
  }
}

function syncVoiceDictationUI() {
  const btn = $('voiceDictateBtn');
  const pill = $('voiceLivePill');
  const supported = Boolean(getSpeechRecognitionCtor());
  const active = Boolean(state.voice.active || state.voice.wantActive || state.voice.stopping);
  const prefs = state.voice.prefs || loadVoicePrefs(window.localStorage);
  const keyLabel = prefs.mode === 'ptt' ? `Hold ${prefs.pttKey}` : 'Alt+V';
  if (btn) {
    btn.setAttribute('aria-pressed', String(active));
    btn.classList.toggle('is-recording', active);
    btn.classList.toggle('is-unsupported', !supported);
    btn.title = !supported
      ? 'Voice dictation needs Chrome, Edge or the Windows desktop app'
      : state.voice.stopping
        ? 'Finishing dictation…'
        : active
          ? (state.voice.pttHeld ? `Release ${prefs.pttKey} to finish${prefs.releaseToSend ? ' & send' : ''}` : 'Stop voice dictation (Esc to discard)')
          : `${keyLabel} to dictate${prefs.releaseToSend ? ' (auto-send on)' : ''} · right-click for Voice Setup`;
  }
  const autoBtn = $('voiceAutoSendQuickBtn');
  if (autoBtn) {
    autoBtn.setAttribute('aria-pressed', String(Boolean(prefs.releaseToSend)));
    autoBtn.classList.toggle('is-active', Boolean(prefs.releaseToSend));
    autoBtn.textContent = prefs.releaseToSend ? 'Auto-send: On' : 'Auto-send: Off';
  }
  if (pill) {
    pill.hidden = !active;
    pill.classList.toggle('is-stopping', Boolean(state.voice.stopping));
  }
  if ($('voiceSilentHint')) $('voiceSilentHint').hidden = !(active && !state.voice.stopping && state.voice.silentWarned);
  const previewInterim = state.voice.interim
    ? applyVoicePostProcess(
        `${state.voice.sessionFinalRaw ? `${state.voice.sessionFinalRaw} ` : ''}${state.voice.interim}`,
        { aliases: prefs.aliases, agentHandles: knownVoiceAgentHandles(), autoRouteAgents: prefs.autoRouteAgents },
      ) || state.voice.interim
    : '';
  const statusHint = state.voice.stopping
    ? `Finishing dictation${state.voice.pendingAutoSend && prefs.releaseToSend ? ' & sending' : ''}…`
    : state.voice.pttHeld
      ? `Listening (${prefs.pttKey} held — release to ${prefs.releaseToSend ? 'send' : 'insert'}, Esc to discard)…`
      : `Listening… speak now (Done to keep, Esc to discard)`;
  setText('voiceLiveText', previewInterim || statusHint);
}

function appendVoiceTranscript(raw) {
  const prefs = state.voice.prefs || loadVoicePrefs(window.localStorage);
  const box = $('msgInput') || $('msgBody');
  const rawClean = String(raw || '').trim();
  if (!rawClean || !box || box.disabled) return false;
  // Accumulate raw words for this session and splice cleanly onto sessionBaseValue so
  // pre-existing newlines, pasted code, and multi-chunk wake phrases stay intact.
  const nextRaw = state.voice.sessionFinalRaw ? `${state.voice.sessionFinalRaw} ${rawClean}` : rawClean;
  const { value, added } = composeVoiceDraft(state.voice.sessionBaseValue, nextRaw, {
    aliases: prefs.aliases,
    agentHandles: knownVoiceAgentHandles(),
    autoRouteAgents: prefs.autoRouteAgents,
  });
  state.voice.sessionFinalRaw = nextRaw;
  if (!added) return false;
  box.value = value;
  state.voice.capturedInHold = true;
  state.voice.silentWarned = false;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
  return true;
}

function finalizeVoiceStop({ discard = false } = {}) {
  clearVoiceTimers();
  const rec = state.voice.recognition;
  const pendingInterim = state.voice.interim;
  const wantSend = Boolean(!discard && state.voice.pendingAutoSend);
  const baseValue = state.voice.sessionBaseValue;
  const startedChannel = state.voice.startedChannel;
  const startedWorkspace = state.voice.startedWorkspace;
  const hadCapturedBefore = Boolean(state.voice.capturedInHold);
  Object.assign(state.voice, {
    recognition: null,
    active: false,
    wantActive: false,
    stopping: false,
    pendingAutoSend: false,
    pttHeld: false,
    activePointerId: null,
    interim: '',
    capturedInHold: false,
    silentWarned: false,
    fastEndCount: 0,
  });
  if (rec) {
    try {
      rec.onresult = rec.onerror = rec.onend = null;
      if (discard) rec.abort?.();
      else rec.stop?.();
    } catch { /* already stopped */ }
  }
  stopVoiceMeter();
  if (discard) {
    const box = $('msgInput') || $('msgBody');
    if (box && !box.disabled && composerChannel() === startedChannel && state.workspaceId === startedWorkspace) {
      box.value = baseValue;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }
    state.voice.sessionFinalRaw = '';
    syncVoiceDictationUI();
    return;
  }
  let capturedNow = hadCapturedBefore;
  if (pendingInterim) {
    if (appendVoiceTranscript(pendingInterim)) capturedNow = true;
  }
  state.voice.capturedInHold = false;
  state.voice.sessionFinalRaw = '';
  syncVoiceDictationUI();
  const prefs = state.voice.prefs || loadVoicePrefs(window.localStorage);
  const stillSameRoom = composerChannel() === startedChannel && state.workspaceId === startedWorkspace && !document.querySelector('dialog[open]');
  if (wantSend && prefs.releaseToSend && capturedNow && stillSameRoom) {
    const box = $('msgInput');
    if (box && box.value.trim()) setTimeout(() => { void sendCurrentMessage(); }, 30);
  }
}

function spawnVoiceRecognition() {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) return null;
  const rec = new Ctor();
  rec.continuous = true;
  rec.interimResults = true;
  rec.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
  rec.onstart = () => {
    if (state.voice.recognition !== rec) return;
    state.voice.active = true;
    state.voice.startedAt = state.voice.startedAt || Date.now();
    syncVoiceDictationUI();
  };
  rec.onresult = (event) => {
    if (state.voice.recognition !== rec) return;
    state.voice.fastEndCount = 0;
    let finalChunk = '', interimChunk = '';
    for (let i = Number(event?.resultIndex || 0); i < (event?.results?.length || 0); i++) {
      const res = event.results[i];
      const text = String(res?.[0]?.transcript || '').trim();
      if (!text) continue;
      if (res.isFinal) finalChunk += `${finalChunk ? ' ' : ''}${text}`;
      else interimChunk += `${interimChunk ? ' ' : ''}${text}`;
    }
    if (finalChunk) appendVoiceTranscript(finalChunk);
    state.voice.interim = interimChunk.trim();
    if (state.voice.interim) state.voice.silentWarned = false;
    syncVoiceDictationUI();
  };
  rec.onerror = (event) => {
    if (state.voice.recognition !== rec) return;
    const code = String(event?.error || '');
    if (code === 'not-allowed' || code === 'service-not-allowed') {
      showToast('Microphone access was denied. Allow it in the browser to dictate.', 'error', 4200);
      finalizeVoiceStop({ discard: false });
      return;
    }
    if (code === 'audio-capture') {
      showToast('No working microphone found. Check the default input device of this computer.', 'error', 4200);
      finalizeVoiceStop({ discard: false });
      return;
    }
    if (code === 'no-speech' || code === 'aborted') return;
    if (code) showToast(`Voice dictation error: ${code}`, 'error', 3600);
    finalizeVoiceStop({ discard: false });
  };
  rec.onend = () => {
    if (state.voice.recognition !== rec) return;
    if (state.voice.stopping) {
      finalizeVoiceStop({ discard: false });
      return;
    }
    if (state.voice.interim) {
      appendVoiceTranscript(state.voice.interim);
      state.voice.interim = '';
    }
    // Auto-reconnect on long rants when user is still actively holding PTT or in continuous toggle mode,
    // guarded by a small backoff and fast-end circuit breaker so broken/offline speech engines never spin CPU.
    if (state.voice.wantActive) {
      const elapsed = Date.now() - Number(state.voice.startedAt || 0);
      if (elapsed < 450) state.voice.fastEndCount += 1;
      else state.voice.fastEndCount = 0;
      if (state.voice.fastEndCount >= VOICE_MAX_FAST_ENDS) {
        showToast('Voice recognition stopped responding. Check the microphone and your connection.', 'error', 4200);
        finalizeVoiceStop({ discard: false });
        return;
      }
      state.voice.recognition = null;
      state.voice.restartTimer = setTimeout(() => {
        state.voice.restartTimer = null;
        if (!state.voice.wantActive || state.voice.stopping) return;
        try {
          const nextRec = spawnVoiceRecognition();
          if (nextRec) {
            state.voice.recognition = nextRec;
            state.voice.startedAt = Date.now();
            nextRec.start();
            return;
          }
        } catch { /* fall through to clean stop */ }
        finalizeVoiceStop({ discard: false });
      }, VOICE_RECONNECT_DELAY_MS);
      return;
    }
    finalizeVoiceStop({ discard: false });
  };
  return rec;
}

function stopVoiceDictation({ autoSend = false, discard = false, immediate = false } = {}) {
  if (discard || immediate) {
    finalizeVoiceStop({ discard: Boolean(discard) });
    if (discard) showToast('Dictation discarded', 'info', 1800);
    return;
  }
  const rec = state.voice.recognition;
  if (!rec) {
    finalizeVoiceStop({ discard: false });
    return;
  }
  if (state.voice.stopping) {
    // Second stop press finishes immediately without waiting for drain timeout
    finalizeVoiceStop({ discard: false });
    return;
  }
  // Graceful drain: keep onresult/onend attached while rec.stop() flushes Chrome/WebKit's buffered last words!
  clearVoiceTimers();
  state.voice.wantActive = false;
  state.voice.pttHeld = false;
  state.voice.stopping = true;
  state.voice.pendingAutoSend = Boolean(autoSend);
  stopVoiceMeter();
  syncVoiceDictationUI();
  state.voice.stopTimer = setTimeout(() => {
    if (state.voice.stopping) finalizeVoiceStop({ discard: false });
  }, VOICE_STOP_DRAIN_MS);
  try { rec.stop(); } catch { finalizeVoiceStop({ discard: false }); }
}

function startVoiceDictation({ ptt = false } = {}) {
  if (state.voice.stopping) {
    // Starting a fresh hold while previous stop is draining -> commit previous immediately first
    finalizeVoiceStop({ discard: false });
  }
  if (state.voice.wantActive || state.voice.active) {
    if (ptt) state.voice.pttHeld = true;
    syncVoiceDictationUI();
    return;
  }
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) return syncVoiceDictationUI(), showToast('Voice dictation needs Chrome, Edge or the Windows desktop app', 'info', 4200);
  const box = $('msgInput') || $('msgBody');
  if (box?.disabled) return showToast('This room is archived and read-only.', 'info', 2400);
  // Immediately cut off any TTS read-aloud so AI never talks over the user
  if (state.speakingSeq != null) stopReadAloud();
  try {
    clearVoiceTimers();
    const rec = spawnVoiceRecognition();
    if (!rec) return;
    Object.assign(state.voice, {
      recognition: rec,
      active: true,
      wantActive: true,
      stopping: false,
      pendingAutoSend: false,
      pttHeld: Boolean(ptt),
      interim: '',
      capturedInHold: false,
      sessionBaseValue: box ? box.value : '',
      sessionFinalRaw: '',
      startedChannel: composerChannel(),
      startedWorkspace: state.workspaceId || 'default',
      startedAt: Date.now(),
      fastEndCount: 0,
      silentWarned: false,
    });
    syncVoiceDictationUI();
    rec.start();
    void startVoiceMeter();
  } catch (err) {
    finalizeVoiceStop({ discard: false });
    showToast(err?.message || 'Could not start voice dictation', 'error', 3600);
  }
}

function toggleVoiceDictation() {
  if (state.voice.active || state.voice.wantActive || state.voice.stopping) return stopVoiceDictation({ autoSend: false });
  startVoiceDictation({ ptt: false });
}

function updateVoiceTestPreview() {
  const out = $('voiceTestOutput');
  if (!out) return;
  const sample = $('voiceTestInput')?.value || '';
  if (!sample.trim()) { out.textContent = '—'; return; }
  const aliases = parseAliasLines($('voiceAliasesInput')?.value || '');
  const autoRoute = Boolean($('voiceAutoRouteInput')?.checked);
  const rewritten = applyVoicePostProcess(sample, {
    aliases,
    agentHandles: knownVoiceAgentHandles(),
    autoRouteAgents: autoRoute,
  });
  out.textContent = rewritten || '(stripped)';
}

function openVoiceSettingsDialog() {
  const dlg = $('voiceSettingsDialog');
  if (!dlg) return;
  const prefs = state.voice.prefs || loadVoicePrefs(window.localStorage);
  if ($('voiceModeSelect')) $('voiceModeSelect').value = prefs.mode;
  if ($('voicePttKeySelect')) $('voicePttKeySelect').value = prefs.pttKey;
  if ($('voiceReleaseToSendInput')) $('voiceReleaseToSendInput').checked = Boolean(prefs.releaseToSend);
  if ($('voiceAutoRouteInput')) $('voiceAutoRouteInput').checked = prefs.autoRouteAgents !== false;
  if ($('voiceAliasesInput')) $('voiceAliasesInput').value = formatAliasLines(prefs.aliases);
  const micStatus = $('voiceMicStatus');
  if (micStatus) {
    if (state.voice.micLabel) {
      micStatus.textContent = `Active microphone: ${state.voice.micLabel}`;
      micStatus.hidden = false;
    } else {
      micStatus.hidden = true;
    }
  }
  updateVoiceTestPreview();
  if (!dlg.open) dlg.showModal();
}

function bindVoiceDictationEvents() {
  syncVoiceDictationUI();
  const micBtn = $('voiceDictateBtn');
  const finishPointerHold = (e) => {
    if (!state.voice.pointerDownAt) return;
    if (e && state.voice.activePointerId != null && e.pointerId != null && e.pointerId !== state.voice.activePointerId) return;
    const heldMs = Date.now() - state.voice.pointerDownAt;
    state.voice.pointerDownAt = 0;
    state.voice.activePointerId = null;
    if (heldMs >= PTT_HOLD_THRESHOLD_MS) stopVoiceDictation({ autoSend: true });
    else {
      // Quick tap on mic button switches cleanly into tap-toggle recording
      state.voice.pttHeld = false;
      syncVoiceDictationUI();
    }
  };
  if (micBtn) {
    micBtn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const prefs = state.voice.prefs || loadVoicePrefs(window.localStorage);
      if (prefs.mode !== 'ptt') return;
      if (state.voice.active || state.voice.wantActive || state.voice.stopping) {
        state.voice.pointerDownAt = 0;
        state.voice.activePointerId = null;
        stopVoiceDictation({ autoSend: false });
        return;
      }
      state.voice.pointerDownAt = Date.now();
      state.voice.activePointerId = e.pointerId ?? null;
      try { if (e.pointerId != null) micBtn.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
      startVoiceDictation({ ptt: true });
    });
    micBtn.addEventListener('pointerup', finishPointerHold);
    micBtn.addEventListener('pointercancel', finishPointerHold);
    micBtn.addEventListener('click', () => {
      const prefs = state.voice.prefs || loadVoicePrefs(window.localStorage);
      if (prefs.mode === 'toggle') toggleVoiceDictation();
    });
    micBtn.addEventListener('contextmenu', (e) => { e.preventDefault(); openVoiceSettingsDialog(); });
  }
  // Backup window listener in case pointer capture is unsupported or released outside micBtn
  window.addEventListener('pointerup', finishPointerHold);
  onClick('voiceStopBtn', () => stopVoiceDictation({ autoSend: false }));
  onClick('voiceDiscardBtn', () => stopVoiceDictation({ discard: true, immediate: true }));
  onClick('voiceGearBtn', openVoiceSettingsDialog);
  onClick('voiceSettingsOpenBtn', openVoiceSettingsDialog);
  onClick('voiceAutoSendQuickBtn', () => {
    const next = saveVoicePrefs({ releaseToSend: !state.voice.prefs.releaseToSend }, window.localStorage);
    state.voice.prefs = next;
    syncVoiceDictationUI();
    showToast(next.releaseToSend ? 'Auto-send on release enabled' : 'Auto-send on release disabled', 'info', 2000);
  });
  bindDialog('voiceSettingsDialog', 'voiceSettingsClose');
  onClick('voiceSettingsCancel', () => $('voiceSettingsDialog')?.close());
  on('voiceTestInput', 'input', updateVoiceTestPreview);
  on('voiceAliasesInput', 'input', updateVoiceTestPreview);
  on('voiceAutoRouteInput', 'change', updateVoiceTestPreview);
  on('voiceSettingsForm', 'submit', (e) => {
    e.preventDefault();
    const next = saveVoicePrefs({
      mode: $('voiceModeSelect')?.value,
      pttKey: $('voicePttKeySelect')?.value,
      releaseToSend: Boolean($('voiceReleaseToSendInput')?.checked),
      autoRouteAgents: Boolean($('voiceAutoRouteInput')?.checked),
      aliases: parseAliasLines($('voiceAliasesInput')?.value || ''),
    }, window.localStorage);
    state.voice.prefs = next;
    syncVoiceDictationUI();
    $('voiceSettingsDialog')?.close();
    showToast(`Voice setup saved (${next.mode === 'ptt' ? `hold ${next.pttKey}` : 'tap to start and stop'})`, 'success', 2600);
  });

  // Global Push-to-Talk keydown / keyup listener (including Esc discard even while Alt/Ctrl/Shift is held)
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && (state.voice.active || state.voice.wantActive || state.voice.stopping) && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      stopVoiceDictation({ discard: true, immediate: true });
      return;
    }
    const prefs = state.voice.prefs || loadVoicePrefs(window.localStorage);
    if (prefs.mode !== 'ptt' || state.view !== 'chat' || document.querySelector('dialog[open]')) return;
    const tag = String(document.activeElement?.tagName || '').toLowerCase();
    const isTypingInput = tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(document.activeElement?.isContentEditable);
    if (!matchesPttKeyDown(e, prefs.pttKey, { isTypingInput })) return;
    e.preventDefault();
    startVoiceDictation({ ptt: true });
  });
  window.addEventListener('keyup', (e) => {
    if (!state.voice.pttHeld) return;
    const prefs = state.voice.prefs || loadVoicePrefs(window.localStorage);
    if (!matchesPttKeyUp(e, prefs.pttKey)) return;
    stopVoiceDictation({ autoSend: true });
  });
  window.addEventListener('blur', () => {
    if (state.voice.pttHeld) stopVoiceDictation({ autoSend: false });
  });
}

// ---------------- v4.0.0: Read Aloud TTS, Find-in-Thread, Pop-Out Mode & Pinned Rooms ----------------

function syncReadAloudUI() {
  const activeSeq = state.speakingSeq != null ? Number(state.speakingSeq) : null;
  document.querySelectorAll('.msg-card.is-speaking').forEach((card) => {
    if (activeSeq == null || Number(card.dataset.seq) !== activeSeq) card.classList.remove('is-speaking');
  });
  document.querySelectorAll('[data-read-aloud-seq]').forEach((btn) => {
    const cur = activeSeq != null && Number(btn.dataset.readAloudSeq) === activeSeq;
    btn.setAttribute('aria-pressed', String(cur));
    btn.classList.toggle('is-active', cur);
    btn.title = cur ? 'Stop reading aloud' : 'Read message aloud';
  });
  if (activeSeq != null) document.querySelectorAll(`.msg-card[data-seq="${activeSeq}"]`).forEach((c) => c.classList.add('is-speaking'));
}

function stopReadAloud() {
  state.speakingSeq = state.speakingUtterance = null;
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
  if (synth?.cancel) { try { synth.cancel(); } catch { /* ignore */ } }
  syncReadAloudUI();
}

function toggleReadAloud(seq) {
  const num = Number(seq);
  if (!Number.isFinite(num) || num <= 0) return;
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
  const UtteranceCtor = typeof window !== 'undefined' ? window.SpeechSynthesisUtterance : null;
  if (!synth || typeof synth.speak !== 'function' || typeof UtteranceCtor !== 'function') return showToast('Read Aloud is not supported in this browser', 'info', 3000);
  const wasSame = state.speakingSeq === num;
  stopReadAloud();
  if (wasSame) return;
  const msg = findLoadedMessageBySeq(num);
  if (!msg) return showToast(`Message #${num} not loaded`, 'error');
  if (msg.meta?.blind_sealed === true) return showToast('This answer is sealed. Reveal the blind round first.', 'info', 2600);
  const spokenText = stripMarkdownForSpeech(msg.body || '');
  if (!spokenText) return showToast('No readable text in this message', 'info', 2200);
  try {
    const utter = new UtteranceCtor(spokenText);
    utter.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
    state.speakingSeq = num;
    state.speakingUtterance = utter;
    syncReadAloudUI();
    utter.onend = utter.onerror = () => {
      if (state.speakingUtterance === utter) { state.speakingSeq = state.speakingUtterance = null; syncReadAloudUI(); }
    };
    synth.speak(utter);
  } catch {
    state.speakingSeq = state.speakingUtterance = null;
    syncReadAloudUI();
    showToast('Read Aloud is not supported in this browser', 'info', 3000);
  }
}

function applyFindInThreadHighlights({ scroll = false } = {}) {
  const listEl = $('messageList');
  listEl?.querySelectorAll('.msg-card.is-find-match, .msg-card.is-find-active').forEach((c) => c.classList.remove('is-find-match', 'is-find-active'));
  const ft = state.findInThread;
  const matches = (ft.matches = ft.open ? findThreadMatches(visibleFeedMessages(), ft.query) : []);
  if (!matches.length) { ft.activeSeq = null; ft.activeIndex = -1; }
  else {
    const idx = ft.activeSeq != null ? matches.indexOf(Number(ft.activeSeq)) : -1;
    ft.activeIndex = idx >= 0 ? idx : 0;
    ft.activeSeq = matches[ft.activeIndex];
  }
  const total = matches.length;
  setText('findInThreadCount', `${total > 0 && ft.activeIndex >= 0 ? ft.activeIndex + 1 : 0} / ${total}`);
  if ($('findInThreadPrevBtn')) $('findInThreadPrevBtn').disabled = total === 0;
  if ($('findInThreadNextBtn')) $('findInThreadNextBtn').disabled = total === 0;
  if (listEl && total > 0) {
    for (const seq of matches) listEl.querySelector(`.msg-card[data-seq="${seq}"]`)?.classList.add('is-find-match');
    const activeCard = ft.activeSeq != null ? listEl.querySelector(`.msg-card[data-seq="${ft.activeSeq}"]`) : null;
    if (activeCard) {
      activeCard.classList.add('is-find-active');
      if (scroll && typeof activeCard.scrollIntoView === 'function') activeCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
}

function openFindInThread() {
  if (state.view !== 'chat') switchView('chat');
  state.findInThread.open = true;
  if ($('findInThreadBar')) $('findInThreadBar').hidden = false;
  const inp = $('findInThreadInput');
  if (inp) { inp.value = state.findInThread.query || ''; inp.focus(); inp.select(); }
  applyFindInThreadHighlights({ scroll: true });
}

function closeFindInThread({ focusComposer = false } = {}) {
  Object.assign(state.findInThread, { open: false, matches: [], activeSeq: null, activeIndex: -1 });
  if ($('findInThreadBar')) $('findInThreadBar').hidden = true;
  applyFindInThreadHighlights({ scroll: false });
  if (focusComposer) $('msgInput')?.focus();
}

function stepFindInThread(delta = 1) {
  const ft = state.findInThread;
  const matches = (ft.matches = findThreadMatches(visibleFeedMessages(), ft.query));
  if (!matches.length) return applyFindInThreadHighlights({ scroll: false });
  const curIdx = ft.activeSeq != null ? matches.indexOf(Number(ft.activeSeq)) : -1;
  const baseIdx = curIdx >= 0 ? curIdx : delta >= 0 ? -1 : 0;
  ft.activeIndex = (((baseIdx + delta) % matches.length) + matches.length) % matches.length;
  ft.activeSeq = matches[ft.activeIndex];
  applyFindInThreadHighlights({ scroll: true });
}

function bindFindInThreadEvents() {
  on('findInThreadInput', 'input', (e) => { state.findInThread.query = e.target.value || ''; applyFindInThreadHighlights({ scroll: true }); });
  on('findInThreadInput', 'keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') { e.preventDefault(); stepFindInThread(e.shiftKey ? -1 : 1); }
    else if (e.key === 'Escape') { e.preventDefault(); closeFindInThread({ focusComposer: true }); }
  });
  onClick('findInThreadPrevBtn', () => stepFindInThread(-1));
  onClick('findInThreadNextBtn', () => stepFindInThread(1));
  onClick('findInThreadCloseBtn', () => closeFindInThread({ focusComposer: true }));
}

function openPopoutChannelWindow() {
  const ch = state.channel || defaultChannelForWorkspace();
  const url = `/?channel=${encodeURIComponent(ch)}&popout=1`;
  window.open(url, '_blank', 'noopener,noreferrer');
}

function initPopoutMode() {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('popout') === '1') { state.isPopoutMode = true; document.body.classList.add('is-popout-mode'); }
    const reqCh = String(params.get('channel') || '').trim();
    if (reqCh && (reqCh === 'all' || /^[a-z0-9][a-z0-9_-]{0,79}$/i.test(reqCh))) state.requestedInitialChannel = reqCh;
  } catch { /* ignore */ }
}

function mutatePinnedChannels(fn) {
  const next = new Set(state.pinnedChannels);
  fn(next);
  state.pinnedChannels = savePinnedChannels(window.localStorage, next);
  resetHtmlCache('channelList');
}

function togglePinnedChannel(name) {
  const clean = String(name || '').trim();
  if (!clean || clean === 'all') return;
  const ch = state.channels.find((c) => c.name === clean) || { name: clean, workspace_id: state.workspaceId || 'default' };
  if (isGeneralChannel(ch)) return;
  const willPin = !state.pinnedChannels.has(clean);
  mutatePinnedChannels((s) => willPin ? s.add(clean) : s.delete(clean));
  if (willPin) state.pinnedGroupOpen = true;
  renderChannels();
  showToast(willPin ? `Pinned #${channelLabel(ch)}` : `Unpinned #${channelLabel(ch)}`, 'info', 2200);
}

function syncPinnedChannelRename(fromName, toName) {
  const from = String(fromName || '').trim(), to = String(toName || '').trim();
  if (!from || !to || from === to || !state.pinnedChannels.has(from)) return;
  mutatePinnedChannels((s) => { s.delete(from); s.add(to); });
}

function syncPinnedChannelDelete(name) {
  const clean = String(name || '').trim();
  if (!clean || !state.pinnedChannels.has(clean)) return;
  mutatePinnedChannels((s) => s.delete(clean));
}

// ---------------- Command Palette (Ctrl+K) ----------------

const PALETTE_GROUPS = ['Messages', 'Navigation', 'Rooms', 'Worktrees', 'Scopes', 'Findings', 'Playbooks', 'Agents', 'Tools', 'Settings'];

function highlightFuzzy(text, indices) {
  const src = String(text || '');
  if (!indices?.length) return escHtml(src);
  const hits = new Set(indices);
  let out = '', inMark = false;
  for (let i = 0; i < src.length; i++) {
    const hit = hits.has(i);
    if (hit !== inMark) { out += hit ? '<mark class="palette-match">' : '</mark>'; inMark = hit; }
    out += escHtml(src[i]);
  }
  return inMark ? `${out}</mark>` : out;
}

function flashCardBySelector(containerId, selector) {
  setTimeout(() => {
    const card = $(containerId)?.querySelector(selector);
    if (!card) return;
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.add('highlight-flash');
    setTimeout(() => card.classList.remove('highlight-flash'), 1600);
  }, 180);
}

function buildPaletteItems(query) {
  const isSimple = state.uiMode === 'simple';
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const isTeammate = isTeammateSession();
  const seqJump = parseSeqJumpQuery(query);
  const activeWorktrees = !isTeammate ? (state.worktrees || []).filter((wt) => wt && !wt.is_main).slice(0, 12) : [];
  const activeScopes = (state.claims.length ? state.claims : state.boardClaims || []).filter((c) => c && String(c.status || 'active').toLowerCase() === 'active').slice(0, 12);
  const recentFindings = (state.findings.length ? state.findings : state.boardFindings || []).filter((f) => f?.title).slice(0, 12);

  const rawItems = [
    ...(seqJump != null ? [{ group: 'Messages', icon: 'arrowDown', label: `Open message #${seqJump}`, run: () => { switchView('chat'); jumpToMessage(seqJump); } }] : []),
    ...(!isTeammate ? [{ group: 'Navigation', icon: 'bell', label: 'Needs You', keywords: 'inbox approvals proposals relays paused waiting review worktrees blind', run: () => openNeedsYouDrawer() }] : []),
    { group: 'Navigation', icon: 'chat', label: 'All rooms', shortcut: isSimple ? '' : formatKeyCombo('mod+1'), keywords: 'channels chat messages', run: () => selectChannel('all') },
    { group: 'Navigation', icon: 'search', label: 'Find in this room', shortcut: formatKeyCombo('mod+shift+f'), keywords: 'search messages channel', run: () => openFindInThread() },
    ...(!isTeammate ? [{ group: 'Navigation', icon: 'list', label: 'Threads', keywords: 'search saved bookmarks recent interrupted resume conversations', run: () => threadLibrary.show() }] : []),
    ...(!isSimple ? [
      { group: 'Navigation', icon: 'grid', label: 'Board', shortcut: formatKeyCombo('mod+2'), keywords: 'approvals runs agents working', run: () => switchView('board') },
      { group: 'Navigation', icon: 'lock', label: 'Scopes', shortcut: formatKeyCombo('mod+3'), keywords: 'claims leases locks files kanban', run: () => switchView('claims') },
    ] : []),
    { group: 'Navigation', icon: 'book', label: isSimple ? 'Notes' : 'Ledger', shortcut: isSimple ? '' : formatKeyCombo('mod+4'), keywords: 'notes findings memory handoffs decisions', run: () => switchView('findings') },
    ...(!isSimple ? [
      { group: 'Navigation', icon: 'radar', label: 'Radar', shortcut: formatKeyCombo('mod+5'), keywords: 'graph agents mentions map', run: () => switchView('radar') },
      ...(!isTeammate ? [{ group: 'Navigation', icon: 'clock', label: 'Routines', shortcut: formatKeyCombo('mod+6'), keywords: 'schedule cron automations inbox hooks skills', run: () => switchView('automations') }] : []),
    ] : []),
    ...workspaceChannels().map((c) => ({ group: 'Rooms', icon: c.archived ? 'archive' : 'chat', label: `#${channelLabel(c)}${c.archived ? ' (archived)' : ''}`, meta: c.message_count ? plural(Number(c.message_count), 'message') : '', keywords: `channel ${c.topic || ''}`, searchOnly: Boolean(c.archived), run: () => selectChannel(c.name) })),
    { group: 'Rooms', icon: 'plus', label: 'New room…', keywords: 'create add channel conversation', run: () => openNewChannelForm() },
    { group: 'Rooms', icon: 'gitBranch', label: 'New sub-thread…', keywords: 'create temp temporary branch side task channel', run: () => openNewChannelForm({ kind: 'temp' }) },
    ...(state.channel !== 'all' && !isDefaultGeneral(state.channels.find((c) => c.name === state.channel))
      ? [{ group: 'Rooms', icon: 'gitMerge', label: `Pull back #${channelLabel(state.channel)}…`, keywords: 'merge summarize close temp sub-thread', run: () => openMergeBackDialog(state.channel) }]
      : []),
    ...(state.channel !== 'all' ? [{ group: 'Rooms', icon: 'sliders', label: `Settings for #${channelLabel(state.channel)}`, keywords: 'manage room channel rename archive delete topic', run: () => openChannelDialog(state.channel) }] : []),
    { group: 'Rooms', icon: 'externalLink', label: 'Open this room in a new window', keywords: 'pop out popout channel monitor', run: () => openPopoutChannelWindow() },
    { group: 'Rooms', icon: 'check', label: 'Mark all rooms read', keywords: 'clear unread channels', run: () => markAllChannelsRead() },
    ...(!isTeammate ? [{ group: 'Rooms', icon: 'archive', label: 'Tidy rooms…', keywords: 'clean up empty archive organize sidebar channels', run: () => openTidyChannelsDialog() }] : []),
    ...activeWorktrees.map((wt) => {
      const wtId = String(wt.id || wt.slug || wt.name || wt.branch || wt.path || '');
      const ahead = Number(wt.ahead || 0);
      return { group: 'Worktrees', icon: 'gitBranch', label: wt.branch || wtId, meta: ahead > 0 ? `+${ahead} ahead` : '', keywords: `worktree diff branch git changes ${wt.agent || ''} ${wtId}`, run: () => showGitChanges(wtId) };
    }),
    ...activeScopes.map((c) => ({
      group: 'Scopes', icon: 'lock', label: c.target || c.scope_key || 'Scope', meta: c.owner ? `@${c.owner}` : '', searchOnly: true,
      keywords: `scope claim lease ${c.scope_key || ''} ${c.project || ''} ${c.owner || ''} ${(c.paths || []).join(' ')}`,
      run: () => {
        if (state.uiMode === 'simple') applyWorkspaceMode('full', { persist: true, silent: true });
        if (state.claimsViewMode === 'worktrees') state.claimsViewMode = 'list';
        switchView('claims');
        if (c.scope_key) flashCardBySelector('claimsList', `[data-scope-key="${CSS.escape(c.scope_key)}"]`);
      },
    })),
    ...recentFindings.map((f) => ({
      group: 'Findings', icon: 'book', label: f.title, meta: f.severity || f.kind || '', searchOnly: true,
      keywords: `finding ledger note ${f.project || ''} ${f.owner || ''} ${f.severity || ''} ${f.status || ''} ${f.ext_id || ''} ${(f.tags || []).join(' ')}`,
      run: () => {
        state.ledgerTab = 'findings';
        switchView('findings');
        if (f.id != null) flashCardBySelector('findingsList', `[data-finding-id="${CSS.escape(String(f.id))}"]`);
      },
    })),
    { group: 'Playbooks', icon: 'list', label: 'Starter prompts', keywords: 'templates examples playbooks', run: () => openPlaybooksDialog() },
    ...(isSimple ? EVERYDAY_STARTERS : [...EVERYDAY_STARTERS, ...PLAYBOOK_TEMPLATES]).filter((pb) => !isTeammate || !ownerStarter(pb)).map((pb) => ({ group: 'Playbooks', icon: 'list', label: pb.title, meta: pb.badge, keywords: `playbook starter prompt ${pb.tags.join(' ')}`, searchOnly: true, run: () => launchPlaybook(pb.id) })),
    ...(!isTeammate && state.publicConfig.runnersEnabled ? [
      { group: 'Agents', icon: 'bot', label: 'Agents', keywords: 'ai assistants add configure built-in runners models cli acp', run: () => openAgentsModal() },
      { group: 'Agents', icon: 'list', label: 'Workflows', meta: '/workflows', keywords: 'templates team planner builder reviewer council', run: () => openWorkflowsDialog() },
    ] : []),
    ...(!isTeammate ? [
      { group: 'Agents', icon: 'plug', label: 'Connect Apps', keywords: 'mcp claude codex cursor chatgpt hermes antigravity', run: () => openConnectDialog() },
      { group: 'Agents', icon: 'plug', label: 'Setup wizard', keywords: 'onboarding first run connect all', run: () => openOnboardingWizard({ refresh: true }) },
      { group: 'Agents', icon: 'send', label: 'Hand off to another agent…', meta: '/handoff', keywords: 'switch model transfer thread', run: () => openHandoffDialog() },
      { group: 'Agents', icon: 'stop', label: 'Stop all agents', shortcut: formatKeyCombo('mod+shift+x'), keywords: 'cancel interrupt kill emergency', run: () => stopAllRunningAgents() },
    ] : []),
    ...(!isSimple ? [
      ...(!isTeammate ? [{ group: 'Agents', icon: 'shield', label: 'Go to the next waiting agent', shortcut: formatKeyCombo('mod+shift+u'), keywords: 'jump blocked approval', run: () => jumpToNextBlocked() }] : []),
      ...state.agents.filter((a) => a?.id && a.id !== 'system' && a.id !== state.publicConfig.defaultHuman && !a.metadata?.removed_at && !a.metadata?.retired_at).slice(0, 10).map((a) => ({
        group: 'Agents', icon: a.metadata?.managed ? 'bot' : 'plug', label: `Inspect @${a.id}${a.display_name && a.display_name !== a.id ? ` (${a.display_name})` : ''}`, meta: rosterStatusLabel(managedAgentStates()?.[a.id]?.state?.status || a.status || ''), searchOnly: true, keywords: `agent details ${a.client || ''} ${a.model || ''}`, run: () => openKitchenInspector(a.id),
      })),
    ] : []),
    ...(!isTeammate ? [{ group: 'Tools', icon: 'gitDiff', label: 'Git changes', keywords: 'branch files worktrees diff merge', run: () => showGitChanges() }] : []),
    ...(!isSimple ? [
      ...(!isTeammate ? [
        { group: 'Tools', icon: 'gitDiff', label: 'Git Diff', shortcut: formatKeyCombo('mod+shift+d'), keywords: 'review comment commit push pr pull request ci', run: () => (state.diffOpen ? closeDiffDrawer() : openDiffDrawer()) },
        { group: 'Tools', icon: 'gitBranch', label: 'GitHub issues & PRs', keywords: 'pull requests ci feedback', run: () => openDiffDrawer({ scope: 'github' }) },
        { group: 'Tools', icon: 'gitBranch', label: 'Worktrees', keywords: 'git branch merge isolation', run: () => { switchView('claims'); setClaimsViewMode('worktrees'); } },
        { group: 'Tools', icon: 'eye', label: 'Browser', keywords: 'preview design inspect annotate screenshot console', run: () => openBrowserDrawer() },
        { group: 'Tools', icon: 'terminal', label: 'Terminal', shortcut: formatKeyCombo('mod+j'), keywords: 'shell command test lint', run: () => toggleTerminalDrawer() },
      ] : []),
      { group: 'Tools', icon: 'columns', label: 'Split view', shortcut: formatKeyCombo('mod+\\'), keywords: 'two panes diff terminal', run: () => toggleSplitView() },
      { group: 'Tools', icon: 'dollar', label: 'Usage', meta: formatCompactSpend(state.usageData), keywords: 'spend tokens budget cost dollar', run: () => openUsageDialog() },
      ...(!isTeammate ? [
        { group: 'Tools', icon: 'key', label: 'Secrets', keywords: 'vault api keys keychain credentials', run: () => { switchView('findings'); setLedgerTab('secrets'); } },
        { group: 'Tools', icon: 'activity', label: 'MCP Inspector', shortcut: formatKeyCombo('mod+shift+l'), keywords: 'tool calls trace latency', run: () => openInspectorDialog() },
      ] : []),
    ] : []),
    ...(!isTeammate ? [{ group: 'Tools', icon: 'activity', label: 'RAM Guard', meta: state.ram.data ? `${Math.round(state.ram.data.effective_pct || 0)}%` : '/ram', keywords: '/ram memory free hibernate watchdog crash', run: () => openRamDialog() }] : []),
    { group: 'Tools', icon: 'book', label: 'Memory', keywords: 'add note remember', run: () => openMemoryDialog(null, 'notes') },
    ...(!isTeammate ? [{ group: 'Tools', icon: 'book', label: 'About Me profile', keywords: 'memory user preferences', run: () => openMemoryDialog(null, 'user') }] : []),
    { group: 'Tools', icon: 'zap', label: state.voice.active ? 'Stop voice dictation' : 'Start voice dictation', shortcut: state.voice.prefs?.mode === 'ptt' ? state.voice.prefs.pttKey : 'Alt+V', keywords: 'speech microphone push to talk ptt', run: () => { switchView('chat'); toggleVoiceDictation(); } },
    { group: 'Tools', icon: 'sliders', label: 'Voice settings', keywords: 'push to talk ptt vocabulary aliases auto send', run: () => openVoiceSettingsDialog() },
    { group: 'Tools', icon: 'search', label: state.mentionsOnly ? 'Show all messages' : 'Only messages that mention me', keywords: 'filter mentions @me', run: () => { state.mentionsOnly = !state.mentionsOnly; updateChatFilters(); switchView('chat'); loadMessages(); } },
    { group: 'Tools', icon: 'copy', label: 'Copy draft as a prompt link', keywords: 'share url', run: () => copyPromptLinkFromDraft() },
    { group: 'Tools', icon: 'download', label: 'Export as Markdown (.md)', keywords: 'transcript download', run: () => triggerExport('md') },
    { group: 'Tools', icon: 'download', label: 'Export as JSON', keywords: 'download', run: () => triggerExport('json') },
    ...(!isSimple ? [{ group: 'Tools', icon: 'play', label: 'Export as a replay (.html)', keywords: 'share download', run: () => triggerExport('replay') }] : []),
    ...(!isTeammate ? [{ group: 'Tools', icon: 'shield', label: 'Export audit log (.jsonl)', keywords: 'download history hash chain', run: () => exportAuditLogJsonl() }] : []),
    ...state.workspaces.filter((w) => !w.archived && w.id !== state.workspaceId).map((w) => ({ group: 'Tools', icon: 'folder', label: `Switch to ${w.name}`, meta: 'Project session', keywords: 'workspace', run: () => selectWorkspace(w.id) })),
    ...(!isTeammate ? [
      { group: 'Tools', icon: 'folder', label: 'New project session…', keywords: 'workspace create', run: () => openWorkspaceDialog('create') },
      { group: 'Settings', icon: 'settings', label: 'Settings', shortcut: formatKeyCombo('mod+,'), keywords: 'preferences general', run: () => openSettingsDialog('general') },
      { group: 'Settings', icon: 'plug', label: 'Connections', keywords: 'remote access phone mobile lan tailscale tunnel chatgpt teammate invite token', run: () => openSettingsDialog('connections') },
      { group: 'Settings', icon: 'shield', label: 'Safety & Approvals', keywords: 'computer use desktop approval audit', run: () => openSettingsDialog('safety') },
      { group: 'Settings', icon: 'sliders', label: 'AI Tools & Updates', keywords: 'cli models upgrade version', run: () => openSettingsDialog('tools') },
      { group: 'Settings', icon: 'download', label: 'Telegram & Webhooks', keywords: 'telegram discord slack ntfy push notifications', run: () => openSettingsDialog('webhooks') },
      { group: 'Settings', icon: 'download', label: 'Data & Backups', keywords: 'sqlite backup restore export', run: () => openSettingsDialog('data') },
    ] : []),
    ...(!isSimple ? [{ group: 'Settings', icon: isSoundEnabled() ? 'volumeOff' : 'volume', label: isSoundEnabled() ? 'Turn audio cues off' : 'Turn audio cues on', shortcut: formatKeyCombo('mod+alt+m'), keywords: 'sound chime mute', run: () => toggleSoundCues() }] : []),
    { group: 'Settings', icon: 'sliders', label: isSimple ? 'Switch to Full mode' : 'Switch to Simple mode', keywords: 'developer everyday view', run: () => applyWorkspaceMode(isSimple ? 'full' : 'simple') },
    { group: 'Settings', icon: isDark ? 'sun' : 'moon', label: isDark ? 'Switch to light theme' : 'Switch to dark theme', keywords: 'dark light color appearance', run: () => applyTheme(isDark ? 'light' : 'dark') },
    { group: 'Settings', icon: 'zap', label: 'Keyboard shortcuts & slash commands', shortcut: '?', keywords: 'help keys', run: () => openShortcutsDialog() },
    { group: 'Settings', icon: 'chat', label: 'Give feedback', meta: '/feedback', keywords: 'report bug suggest feature issue github problem', run: openFeedbackDialog },
    { group: 'Settings', icon: 'info', label: 'About Agent Hub', meta: state.serverVersion ? `v${state.serverVersion}` : '', keywords: 'version diagnostics updates license', run: () => openAboutDialog() },
  ];

  if (seqJump != null) return rawItems.slice(0, 1).map((it) => ({ ...it, matchIndices: [] }));
  return rankPaletteItems(rawItems, query);
}

function renderPalette({ scrollSelected = false } = {}) {
  const query = $('paletteInput').value;
  const items = buildPaletteItems(query);
  const ordered = [];
  const sections = [];
  if (!query.trim()) {
    for (const g of PALETTE_GROUPS) {
      const bucket = items.filter((it) => it.group === g);
      if (bucket.length) sections.push({ group: g, entries: bucket.map((it) => ({ it, idx: ordered.push(it) - 1 })) });
    }
  } else {
    const byGroup = new Map();
    for (const it of items) (byGroup.get(it.group) || byGroup.set(it.group, []).get(it.group)).push(it);
    for (const [group, bucket] of byGroup) sections.push({ group, entries: bucket.map((it) => ({ it, idx: ordered.push(it) - 1 })) });
  }
  state.paletteItems = ordered;
  state.paletteIdx = Math.min(state.paletteIdx, Math.max(0, ordered.length - 1));
  $('paletteList').innerHTML = ordered.length
    ? sections.map(({ group, entries }) => `<div class="palette-group" role="group" aria-label="${escHtml(group)}">
        <div class="palette-group-label">${escHtml(group)}</div>
        ${entries.map(({ it, idx }) => `<button type="button" class="palette-item ${idx === state.paletteIdx ? 'selected' : ''}" data-palette-idx="${idx}" role="option" aria-selected="${idx === state.paletteIdx}">
          <span class="palette-item-left">
            <span class="palette-item-icon">${iconSvg(it.icon || 'zap')}</span>
            <span class="palette-item-label">${highlightFuzzy(it.label, it.matchIndices)}</span>
          </span>
          <span class="palette-item-right">
            ${it.meta ? `<span class="palette-item-meta">${escHtml(it.meta)}</span>` : ''}
            ${it.shortcut ? `<kbd class="palette-kbd">${escHtml(it.shortcut)}</kbd>` : ''}
          </span>
        </button>`).join('')}
      </div>`).join('')
    : `<div class="palette-empty"><span class="mono-meta">No matching commands for "${escHtml(query.trim())}"</span></div>`;
  if (scrollSelected) $('paletteList').querySelector('.palette-item.selected')?.scrollIntoView?.({ block: 'nearest' });
}

function openPalette() {
  $('paletteInput').value = '';
  state.paletteIdx = 0;
  renderPalette();
  $('paletteDialog').showModal();
  $('paletteInput').focus();
  const wsQs = wsEnc();
  const warm = (cond, url, apply) => cond ? api(url).then((r) => wsQs === wsEnc() && Boolean(apply(r))).catch(() => false) : null;
  const jobs = [
    warm(!isTeammateSession() && !state.worktrees.length, `/api/worktrees?workspace_id=${wsQs}`, (r) => r?.worktrees?.length && Object.assign(state, { worktreesIsGit: r.is_git !== false, worktrees: r.worktrees })),
    warm(!state.claims.length && !state.boardClaims.length, `/api/claims?status=active&workspace_id=${wsQs}`, (r) => r?.claims?.length && (state.claims = r.claims)),
    warm(!state.findings.length && !state.boardFindings.length, `/api/findings?limit=20&workspace_id=${wsQs}`, (r) => r?.findings?.length && (state.findings = r.findings)),
  ].filter(Boolean);
  if (jobs.length) Promise.all(jobs).then((flags) => { if (flags.some(Boolean) && $('paletteDialog')?.open) renderPalette(); });
}

function exportAuditLogJsonl() {
  if (isTeammateSession()) return;
  downloadAuthenticatedFile('/api/export?format=audit-jsonl', 'agent-hub-audit.jsonl');
}

async function downloadAuthenticatedFile(url, fallbackName) {
  await withToast(async () => {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) {
      if (res.status === 401) return showAuthDialog();
      throw new Error(`Download failed (HTTP ${res.status})`);
    }
    const blob = await res.blob();
    const match = /filename="?([^";\r\n]+)"?/i.exec(res.headers.get('content-disposition') || '');
    const objUrl = URL.createObjectURL(blob);
    const a = mkEl('a', { href: objUrl, download: match?.[1] || fallbackName || 'download' });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
  });
}

function openTranscriptDialog(channel, ch) {
  const workspace = ch.workspace_id || state.workspaceId || 'default';
  const fields = [
    ['timestamps', 'Timestamps', true], ['replies', 'Reply references', true],
    ['system', 'System and status messages', true], ['attachments', 'Attachment references', true],
    ...(!isTeammateSession() ? [['tools', 'Tool activity and command output', false]] : []),
    ['usage', 'Token usage and costs', false],
  ];
  const privacy = [
    ['redact', 'Redact recognised credentials', true],
    ['anonymise', 'Anonymise participants and @mentions', false],
    ['paths', 'Redact local file paths', false],
    ['emails', 'Redact email addresses', false],
  ];
  const checkboxes = items => items.map(([key, label, checked]) =>
    `<label class="check-row"><input type="checkbox" name="${key}" ${checked ? 'checked' : ''}> ${label}</label>`).join('');
  const url = (form, format) => {
    const params = new URLSearchParams({ channel, workspace_id: workspace, format });
    for (const [key] of [...fields, ...privacy]) params.set(key, form.elements.namedItem(key).checked ? '1' : '0');
    return '/api/transcript?' + params;
  };
  const form = openTurnActionDialog({
    title: 'Export transcript',
    desc: '#' + channelLabel(channel) + ' · The whole room',
    bodyHtml: `<form class="turn-action-form transcript-form">
      <div class="modal-desc" role="status">Counting messages…</div>
      <fieldset><legend>Format</legend>
        <label class="check-row"><input type="radio" name="format" value="md" checked> Markdown (.md)</label>
        <label class="check-row"><input type="radio" name="format" value="json"> JSON (.json)</label>
      </fieldset>
      <fieldset><legend>Include</legend>${checkboxes(fields)}</fieldset>
      <fieldset><legend>Privacy</legend>${checkboxes(privacy)}</fieldset>
      <div class="modal-desc" data-privacy-note role="note">Redaction can miss secrets. Review the file before sharing.</div>
      <div class="form-actions">
        <button type="button" class="btn-secondary btn-sm" data-cancel-turn-action="1">Cancel</button>
        <button type="submit" class="btn-primary btn-sm" disabled>Export transcript</button>
      </div>
    </form>`,
    onSubmit: f => {
      if (f.querySelector('[type="submit"]').disabled) return false;
      // Let the browser stream to disk without buffering a Blob in the renderer.
      const a = mkEl('a', { href: url(f, f.elements.namedItem('format').value), download: '' });
      document.body.append(a);
      a.click();
      a.remove();
    },
  });
  const submit = form.querySelector('[type="submit"]');
  const status = form.querySelector('[role="status"]');
  let request = 0;
  async function preview() {
    const version = ++request;
    submit.disabled = true;
    setText(status, 'Counting messages…');
    try {
      const { message_count: messages, participant_count: people } = await api(url(form, 'preview'));
      if (version !== request || !form.isConnected) return;
      setText(status, `${messages.toLocaleString()} message${messages === 1 ? '' : 's'} · ${people.toLocaleString()} participant${people === 1 ? '' : 's'}`);
      submit.disabled = false;
    } catch (err) {
      if (version === request) setText(status, err.message);
    }
  }
  on(form.elements.namedItem('system'), 'change', preview);
  on(form, 'change', () => {
    const note = form.querySelector('[data-privacy-note]');
    const disabled = !form.elements.namedItem('redact').checked;
    const tools = form.elements.namedItem('tools')?.checked;
    note.classList.toggle('privacy-warning', disabled || Boolean(tools));
    setText(note, (disabled ? 'Credential redaction is off.' : 'Redaction can miss secrets.') +
      (tools ? ' Tool output can contain sensitive data.' : '') + ' Review the file before sharing.');
  });
  preview();
}

function triggerExport(format = 'md') {
  if (format === 'audit-jsonl') return exportAuditLogJsonl();
  const qs = new URLSearchParams({ format, workspace_id: state.workspaceId || 'default' });
  const inRoom = state.view === 'chat' && state.channel !== 'all';
  if (inRoom) qs.set('channel', state.channel);
  const ext = format === 'json' ? 'json' : format === 'replay' ? 'html' : 'md';
  downloadAuthenticatedFile(`/api/export?${qs.toString()}`, `agent-hub-export${inRoom ? `-${state.channel}` : ''}.${ext}`);
}

const downloadAttachment = (id, filename = 'attachment') => { if (id) downloadAuthenticatedFile(`/api/attachments/${encodeURIComponent(id)}`, filename); };

// ---------------- Settings Modal ----------------

/** What is typed or picked in Settings but not saved, per tab. Closing the dialog drops it. */
const settingsDrafts = new Map();
const settingsFields = (pane) => [...pane.querySelectorAll('form :is(input, select, textarea)')].map((el) => ({
  el, key: JSON.stringify([el.form.dataset, el.name, el.matches('[type="checkbox"], [type="radio"]') ? el.value : '']),
}));
const isUnsaved = (el) => el.matches('[type="checkbox"], [type="radio"]') ? el.checked !== el.defaultChecked
  : el.matches('select') ? el.value !== ([...el.options].find((o) => o.defaultSelected) || el.options[0])?.value
    : el.value !== el.defaultValue;

function drawSettingsTab(pane, tab, html) {
  if (pane.dataset.tab) {
    settingsDrafts.set(pane.dataset.tab, new Map(settingsFields(pane).filter(({ el }) => isUnsaved(el)).map(({ el, key }) => [key, el.matches('[type="checkbox"], [type="radio"]') ? el.checked : el.value])));
  }
  keepTyping(pane, () => {
    pane.innerHTML = html;
    pane.dataset.tab = tab;
    const drafts = settingsDrafts.get(tab);
    if (!drafts?.size) return;
    for (const { el, key } of settingsFields(pane)) {
      if (!drafts.has(key)) continue;
      if (typeof drafts.get(key) === 'boolean') el.checked = drafts.get(key);
      else el.value = drafts.get(key);
      el.dispatchEvent(new Event('change', { bubbles: true })); // the On/Off label and the Telegram field follow the choice
    }
  });
}

/** After a save the stored values are the right ones for this card. Other cards keep what is typed there. */
const settingsCardSaved = (card) => $('settingsTabDynamic').querySelector(card)?.reset();

function renderSettingsModal() {
  const nav = $('settingsNav'), genPane = $('settingsTabGeneral'), dynPane = $('settingsTabDynamic');
  if (!nav || !genPane || !dynPane) return;
  const tab = state.settingsTab || 'general';
  nav.innerHTML = renderSettingsNav(tab);
  const isGeneral = tab === 'general';
  genPane.classList.toggle('hidden', !isGeneral);
  dynPane.classList.toggle('hidden', isGeneral);
  const data = state.settingsData || { settings: {}, effective: state.publicConfig, dbStats: {}, backups: [] };
  if (isGeneral) {
    // The default value shows only until somebody types, so an update from elsewhere does not overwrite that.
    if ($('setHubName')) $('setHubName').defaultValue = data.settings?.hubName || data.effective?.hubName || state.publicConfig.hubName || 'Agent Hub';
    if ($('setDefaultHuman')) $('setDefaultHuman').defaultValue = data.settings?.defaultHuman || data.effective?.defaultHuman || state.publicConfig.defaultHuman || 'human';
    if (state.serverVersion) setText('settingsAboutVersion', `v${state.serverVersion}`);
    return;
  }
  const snap = runnerSnapshot();
  const tabs = {
    tools: () => renderToolsSettingsTab({
      providers: state.settingsProviders || snap.info?.providers || [],
      settings: data.settings || {},
      updatingProvider: state.updatingCliProvider || null,
      runnersEnabled: Boolean(state.publicConfig.runnersEnabled),
      hubVersion: state.serverVersion || '',
      aboutInfo: state.aboutInfo || null,
      hubUpdateState: state.hubUpdateState || null,
      isOwner: !isTeammateSession(),
    }),
    safety: () => renderSafetySettingsTab({
      settings: data.settings || {}, paused: snap.paused, rules: state.settingsRules || [],
      protectedFolders: data.effective?.protectedFolders || [], agents: snap.agents || [],
      allAgents: state.agents || [], runnersEnabled: Boolean(state.publicConfig.runnersEnabled),
      computerStatus: state.computerStatus || null, computerBusy: Boolean(state.computerBusy),
      computerExporting: Boolean(state.computerExporting), computerAuditVerified: state.computerAuditVerified,
      isOwner: !isTeammateSession(),
    }),
    connections: () => renderConnectionsSettingsTab({
      effective: data.effective || state.publicConfig, activeWorkspace: currentWorkspace(),
      invites: state.settingsInvites || [], createdInvite: state.createdInvite || null,
      creatingInvite: Boolean(state.creatingInvite), inviteError: state.inviteError || '',
      isOwner: !isTeammateSession(), remoteAccess: state.remoteAccess || null,
      togglingChatGPT: Boolean(state.remoteOriginsBusy),
      remoteTunnelBusy: Boolean(state.remoteTunnelBusy),
      remotePairBusy: Boolean(state.remotePairBusy),
      remotePairCode: state.remotePairCode || null,
      webPushBusy: Boolean(state.webPushBusy),
      webPushStatusMsg: state.webPushStatusMsg || '',
    }),
    webhooks: () => renderWebhooksSettingsTab({
      webhook: state.settingsWebhook || {}, testResult: state.webhookTestResult || null,
      saving: Boolean(state.webhookSaving), testing: Boolean(state.webhookTesting),
      telegramBridge: state.settingsTelegramBridge || {}, telegramTestResult: state.telegramTestResult || null,
      telegramSaving: Boolean(state.telegramSaving), telegramTesting: Boolean(state.telegramTesting),
      channels: workspaceChannels(),
    }),
    data: () => renderDataSettingsTab({
      dbStats: data.dbStats || {},
      backups: Array.isArray(state.settingsBackups) ? state.settingsBackups : data.backups || [],
      system: state.settingsSystem || state.boardSystem || null,
      lastBackup: state.settingsLastBackup || null,
    }),
  };
  if (tabs[tab]) drawSettingsTab(dynPane, tab, tabs[tab]());
}

async function loadSettingsData({ refreshProviders = false } = {}) {
  if (isTeammateSession()) return;
  const r = Boolean(state.publicConfig.runnersEnabled);
  const [settingsRes, provRes, rulesRes, sysRes, webhooksRes, backupsRes, tgRes, invitesRes, remoteRes, computerRes] = await Promise.all([
    api('/api/settings').catch(() => null),
    r ? api(`/api/runner/providers${refreshProviders ? '?refresh=true' : ''}`).catch(() => null) : null,
    r ? api('/api/runner/rules').catch(() => null) : null,
    r ? api('/api/runner/system').catch(() => null) : null,
    api('/api/webhooks').catch(() => null),
    api('/api/backups').catch(() => null),
    api('/api/bridges/telegram').catch(() => null),
    listInvites().catch(() => null),
    getRemoteAccess().catch(() => null),
    getComputerUseStatus().catch(() => null),
  ]);
  if (settingsRes) state.settingsData = settingsRes;
  if (provRes?.providers) state.settingsProviders = provRes.providers;
  if (rulesRes?.rules) state.settingsRules = rulesRes.rules;
  if (sysRes) state.settingsSystem = sysRes;
  if (webhooksRes) state.settingsWebhook = webhooksRes.webhook || webhooksRes.config || webhooksRes;
  if (Array.isArray(backupsRes?.backups)) state.settingsBackups = backupsRes.backups;
  if (tgRes) state.settingsTelegramBridge = tgRes.bridge || tgRes.config || tgRes;
  if (Array.isArray(invitesRes?.invites)) state.settingsInvites = invitesRes.invites;
  if (remoteRes && remoteRes.ok !== false) state.remoteAccess = remoteRes;
  if (computerRes && computerRes.ok !== false) state.computerStatus = computerRes;
  if ($('settingsDialog')?.open) renderSettingsModal();
}

async function createWorkspaceSnapshot() {
  try {
    const res = await postJson('/api/backups', {});
    const created = res?.backup || (res?.name ? res : null);
    if (created) state.settingsLastBackup = created;
    const backups = Array.isArray(res?.backups) ? res.backups : (await api('/api/backups').catch(() => null))?.backups;
    if (Array.isArray(backups)) {
      state.settingsBackups = backups;
      if (state.settingsData) state.settingsData.backups = backups;
    }
    showToast(`Backup created${created?.name ? `: ${created.name}` : ''}`, 'success', 3500);
    return created;
  } catch (err) {
    showToast(err.message, 'error');
    return null;
  } finally {
    if ($('settingsDialog')?.open) renderSettingsModal();
  }
}

async function openSettingsDialog(tab = 'general') {
  if (isTeammateSession()) return;
  Object.assign(state, { settingsTab: tab || 'general', settingsLastBackup: null, webhookTestResult: null, createdInvite: null, inviteError: '', remotePairCode: null, webPushStatusMsg: '' });
  renderSettingsModal();
  if (!$('settingsDialog').open) $('settingsDialog').showModal();
  if (!state.aboutInfo) loadAboutInfo({ allowHealthFallback: false }).then(() => { if ($('settingsDialog')?.open && state.settingsTab === 'tools') renderSettingsModal(); }).catch(() => {});
  await loadSettingsData();
}

async function runSettingsTest(url, busyKey, resultKey, okFallback, failFallback) {
  state[busyKey] = true;
  state[resultKey] = null;
  renderSettingsModal();
  try {
    const res = await postJson(url, {});
    const ok = res?.ok !== false;
    state[resultKey] = { ok, message: res?.message || (ok ? okFallback(res) : res?.error || failFallback) };
    showToast(state[resultKey].message, ok ? 'success' : 'error', 3500);
  } catch (err) {
    state[resultKey] = { ok: false, message: err.message };
    showToast(err.message, 'error', 4000);
  } finally {
    state[busyKey] = false;
    renderSettingsModal();
  }
}

function bindSettingsDialog() {
  onClick('settingsBtn', () => openSettingsDialog('general'));
  onClick('sidebarSettingsBtn', () => openSettingsDialog('general'));
  bindDialog('settingsDialog', 'closeSettingsBtn');
  on('settingsDialog', 'close', () => {
    settingsDrafts.clear();
    delete $('settingsTabDynamic').dataset.tab;
    $('settingsGeneralForm').reset();
  });
  delegate('settingsNav', { '[data-settings-tab]': (b) => { state.settingsTab = b.dataset.settingsTab; renderSettingsModal(); } });
  on('settingsTabDynamic', 'change', async (e) => {
    const compReadCb = e.target.closest('[data-toggle-computer-read-approval]');
    if (compReadCb) return handleToggleComputerUse(Boolean(state.computerStatus?.enabled), { requireApprovalForRead: Boolean(compReadCb.checked) });
    const kindSel = e.target.closest('[data-webhook-kind]');
    if (kindSel) return kindSel.closest('[data-settings-webhook-form]')?.querySelector('[data-webhook-telegram-wrap]')?.classList.toggle('hidden', kindSel.value !== 'telegram');
    const enToggle = e.target.closest('.settings-switch input');
    if (enToggle) {
      const lbl = enToggle.closest('.settings-switch')?.querySelector('span');
      if (lbl) lbl.textContent = enToggle.checked ? 'On' : 'Off';
    }
  });
  on('settingsGeneralForm', 'submit', async (e) => {
    e.preventDefault();
    await withToast(async () => {
      const res = await patchJson('/api/settings', { hubName: $('setHubName').value.trim(), defaultHuman: $('setDefaultHuman').value.trim() });
      if (state.settingsData) Object.assign(state.settingsData, { settings: res.settings, effective: res.effective });
      state.publicConfig = { ...state.publicConfig, ...res.effective };
      setText('hubNameEl', state.publicConfig.hubName || 'Agent Hub');
      updateDocumentTitle();
      renderSettingsModal();
      $('settingsGeneralForm').reset();
      showToast('Saved', 'success');
    });
  });
  on('settingsTabDynamic', 'submit', async (e) => {
    const autoForm = e.target.closest('[data-settings-autoupdate-form]');
    if (autoForm) {
      e.preventDefault();
      const autoUpdateClis = autoForm.querySelector('[name="autoUpdateClis"]')?.checked === true;
      await withToast(async () => {
        const res = await patchJson('/api/settings', {
          autoUpdateClis,
          autoUpdateIntervalHours: Number(autoForm.querySelector('[name="autoUpdateIntervalHours"]')?.value || 24),
          autoUpdateProviders: [...autoForm.querySelectorAll('[name="autoUpdateProviders"]:checked')].map((i) => i.value),
        });
        if (state.settingsData) state.settingsData.settings = res.settings;
        state.publicConfig.autoUpdateClis = Boolean(res.settings.autoUpdateClis);
        settingsCardSaved('[data-settings-autoupdate-form]');
        renderSettingsModal();
        showToast(autoUpdateClis ? 'Automatic updates are on' : 'Automatic updates are off', 'success');
      });
      return;
    }
    const safetyForm = e.target.closest('[data-settings-safety-form]');
    if (safetyForm) {
      e.preventDefault();
      await withToast(async () => {
        const res = await patchJson('/api/settings', { defaultApprovalMode: safetyForm.querySelector('[name="defaultApprovalMode"]')?.value || 'ask', maxHops: Number(safetyForm.querySelector('[name="maxHops"]')?.value || 4) });
        if (state.settingsData) Object.assign(state.settingsData, { settings: res.settings, effective: res.effective });
        state.publicConfig.defaultApprovalMode = res.settings.defaultApprovalMode;
        settingsCardSaved('[data-settings-safety-form]');
        renderSettingsModal();
        showToast('Saved', 'success');
      });
      return;
    }
    const webhookForm = e.target.closest('[data-settings-webhook-form]');
    if (webhookForm) {
      e.preventDefault();
      const enabled = webhookForm.querySelector('[name="enabled"]')?.checked === true;
      const token = webhookForm.querySelector('[name="token"]')?.value?.trim() || '';
      const payload = {
        enabled,
        kind: webhookForm.querySelector('[name="kind"]')?.value || 'ntfy',
        url: webhookForm.querySelector('[name="url"]')?.value?.trim() || '',
        chat_id: webhookForm.querySelector('[name="chat_id"]')?.value?.trim() || '',
        events: [...webhookForm.querySelectorAll('[name="events"]:checked')].map((i) => i.value),
        ...(token ? { token } : {}),
      };
      state.webhookSaving = true; state.webhookTestResult = null; renderSettingsModal();
      try {
        const res = await putJson('/api/webhooks', payload);
        state.settingsWebhook = res.webhook || res.config || res;
        settingsCardSaved('[data-settings-webhook-form]');
        showToast(enabled ? 'Webhook alerts are on' : 'Saved. Webhook alerts are off.', 'success');
      } catch (err) { state.webhookTestResult = { ok: false, message: err.message }; showToast(err.message, 'error'); }
      finally { state.webhookSaving = false; renderSettingsModal(); }
      return;
    }
    const tgForm = e.target.closest('[data-settings-telegram-form]');
    if (tgForm) {
      e.preventDefault();
      const enabled = tgForm.querySelector('[name="enabled"]')?.checked === true;
      const token = tgForm.querySelector('[name="token"]')?.value?.trim() || '';
      const payload = { enabled, allowedChatIds: (tgForm.querySelector('[name="allowedChatIds"]')?.value || '').split(',').map((s) => s.trim()).filter(Boolean), channel: tgForm.querySelector('[name="channel"]')?.value || 'general', ...(token ? { token } : {}) };
      state.telegramSaving = true; state.telegramTestResult = null; renderSettingsModal();
      try {
        const res = await putJson('/api/bridges/telegram', payload);
        state.settingsTelegramBridge = res.bridge || res.config || res;
        settingsCardSaved('[data-settings-telegram-form]');
        showToast(enabled ? 'The Telegram bot is on' : 'Saved. The Telegram bot is off.', 'success');
      } catch (err) { state.telegramTestResult = { ok: false, message: err.message }; showToast(err.message, 'error'); }
      finally { state.telegramSaving = false; renderSettingsModal(); }
      return;
    }
    const inviteForm = e.target.closest('[data-invite-create-form]');
    if (inviteForm) {
      e.preventDefault();
      const handle = (inviteForm.querySelector('[name="handle"]')?.value || '').trim().replace(/^@+/, '');
      const display_name = (inviteForm.querySelector('[name="display_name"]')?.value || '').trim();
      const ttlRaw = inviteForm.querySelector('[name="ttl_hours"]')?.value ?? '';
      if (!handle) { state.inviteError = 'Teammate handle is required.'; return renderSettingsModal(); }
      state.creatingInvite = true; state.inviteError = ''; renderSettingsModal();
      try {
        const res = await createInvite({ handle, ...(display_name ? { display_name } : {}), ttl_hours: ttlRaw === '' ? 0 : Number(ttlRaw) });
        state.createdInvite = res;
        settingsCardSaved('[data-invite-create-form]');
        const fresh = await listInvites().catch(() => null);
        if (Array.isArray(fresh?.invites)) state.settingsInvites = fresh.invites;
        else if (res?.invite) state.settingsInvites = [res.invite, ...(state.settingsInvites || [])];
        showToast(`Invite link created for @${res?.invite?.handle || handle}`, 'success', 3000);
      } catch (err) {
        state.inviteError = err?.message || 'Could not create invite';
        showToast(state.inviteError, 'error', 4000);
      } finally { state.creatingInvite = false; renderSettingsModal(); }
    }
  });
  delegate('settingsTabDynamic', {
    '[data-refresh-cli-models]': async (b) => {
      const pid = b.dataset.refreshCliModels;
      b.disabled = true; b.textContent = 'Refreshing…';
      try {
        const res = await api(`/api/runner/providers/${encodeURIComponent(pid)}/models?refresh=true`);
        await loadSettingsData({ refreshProviders: true });
        showToast(res.ok ? `Loaded ${res.models.length} live models from ${pid}` : res.error || 'Could not load models', res.ok ? 'success' : 'error');
      } catch (err) { showToast(err.message, 'error'); } finally { renderSettingsModal(); }
    },
    '[data-hub-check-update]': () => checkForAboutUpdates(),
    '[data-hub-apply-update]': () => applyHubSelfUpdate(),
    '[data-update-cli]': async (b) => {
      const pid = b.dataset.updateCli;
      state.updatingCliProvider = pid; renderSettingsModal();
      try {
        const res = await postJson(`/api/runner/providers/${encodeURIComponent(pid)}/update`, {});
        showToast(res.summary || `${pid} update finished`, res.ok ? 'success' : 'error', 4500);
        await loadSettingsData({ refreshProviders: true });
      } catch (err) { showToast(err.message, 'error', 4500); } finally { state.updatingCliProvider = null; renderSettingsModal(); }
    },
    '[data-settings-toggle-pause]': (b) => withToast(async () => {
      const pause = b.dataset.settingsTogglePause === 'pause';
      await togglePauseRunners(pause);
      renderSettingsModal();
      renderBoard();
      showToast(pause ? 'All managed agents paused' : 'Managed agents resumed', pause ? 'info' : 'success');
    }),
    '[data-settings-revoke-rule]': (b) => withToast(async () => {
      const id = b.dataset.settingsRevokeRule;
      await delJson(`/api/runner/rules/${encodeURIComponent(id)}`);
      state.settingsRules = (state.settingsRules || []).filter((r) => r.id !== id);
      renderSettingsModal();
      showToast('Approval rule revoked', 'info');
    }),
    '[data-settings-edit-agent]': (b) => { $('settingsDialog').close(); openAgentsModal(b.dataset.settingsEditAgent); },
    '[data-settings-restore-agent]': (b) => withToast(() => restoreExternalAgent(b.dataset.settingsRestoreAgent, b.dataset.channel || null)),
    '[data-settings-open]': (b) => {
      $('settingsDialog').close();
      ({ connect: () => openConnectDialog(), agents: () => openAgentsModal(), onboarding: () => openOnboardingWizard({ refresh: true }) })[b.dataset.settingsOpen]?.();
    },
    '[data-toggle-computer-use]': (b) => handleToggleComputerUse(b.dataset.toggleComputerUse === 'enable'),
    '[data-export-computer-audit]': () => handleExportComputerAudit(),
    '[data-settings-test-telegram]': () => runSettingsTest('/api/bridges/telegram/test', 'telegramTesting', 'telegramTestResult', (res) => `Connected to Telegram bot${res?.bot?.username ? ` @${res.bot.username}` : ''}.`, 'Telegram test failed.'),
    '[data-settings-test-webhook]': () => runSettingsTest('/api/webhooks/test', 'webhookTesting', 'webhookTestResult', () => 'Test webhook delivered cleanly.', 'Webhook test failed.'),
    '[data-settings-create-backup]': async (b) => { b.disabled = true; b.textContent = 'Creating…'; await createWorkspaceSnapshot(); },
    '[data-settings-export]': (b) => triggerExport(b.dataset.settingsExport),
    '[data-export-audit-jsonl]': () => exportAuditLogJsonl(),
    '[data-toggle-chatgpt-origins]': () => toggleChatGPTOrigins(),
    '[data-remote-origin]': (b) => changeTailscaleOrigin(b.dataset),
    '[data-remote-tunnel]': (b) => handleRemoteTunnel(b.dataset.remoteTunnel),
    '[data-remote-pair-qr]': () => handleGeneratePairQr(),
    '[data-dismiss-pair-qr]': () => { state.remotePairCode = null; renderSettingsModal(); },
    '[data-webpush-action]': (b) => handleWebPushAction(b.dataset.webpushAction),
    '[data-copy-remote-text]': (b) => copyToClipboard(b.dataset.copyRemoteText, b.dataset.copyLabel || 'Copied'),
    '[data-copy-invite-link]': (b) => copyToClipboard(b.dataset.copyInviteLink, 'Invite link copied'),
    '[data-dismiss-invite-link]': () => { state.createdInvite = null; renderSettingsModal(); },
    '[data-revoke-invite]': async (b) => {
      const id = b.dataset.revokeInvite;
      b.disabled = true;
      try {
        const res = await revokeInvite(id);
        if (res?.invite) state.settingsInvites = (state.settingsInvites || []).map((inv) => String(inv.id) === String(id) ? { ...inv, ...res.invite } : inv);
        else { const fresh = await listInvites().catch(() => null); if (Array.isArray(fresh?.invites)) state.settingsInvites = fresh.invites; }
        showToast('Teammate invite revoked', 'info', 2600);
        renderSettingsModal();
      } catch (err) {
        showToast(err?.message || 'Could not revoke invite', 'error');
        if (b.isConnected) b.disabled = false;
      }
    },
  });
}

// ---------------- Event Wiring ----------------

let showGitChanges;

function sharedMsgCardHandlers({ getChannel = composerChannel, getRootSeq = () => 0, copyMsg = (seq) => copyMessageBySeq(seq) } = {}) {
  return {
    '[data-enable-auto-wake-agent]': (b) => enableAutoWakeForAgent(b.dataset.enableAutoWakeAgent, { channel: b.dataset.wakeChannel || getChannel(), seq: Number(b.dataset.wakeSeq || 0), triggerBtn: b }),
    '[data-wake-agent]': (b) => wakeAgentNow(b.dataset.wakeAgent, { channel: b.dataset.wakeChannel || getChannel(), seq: Number(b.dataset.wakeSeq || 0), triggerBtn: b }),
    '[data-copy-code]': (b) => copyToClipboard(b.closest('.code-block-wrap')?.querySelector('pre code')?.textContent || '', 'Code block copied'),
    '[data-copy-msg]': (b) => copyMsg(Number(b.dataset.copyMsg)),
    '[data-read-aloud-seq]': (b) => toggleReadAloud(Number(b.dataset.readAloudSeq)),
    '[data-copy-prompt-link-seq]': (b) => copyPromptLinkBySeq(Number(b.dataset.copyPromptLinkSeq)),
    '[data-decide-seq]': (b) => {
      const cardEl = b.closest('.proposal-card');
      return decideProposal(Number(b.dataset.decideSeq), b.dataset.decision, cardEl?.querySelector('[data-decide-note-seq]')?.value || '', cardEl);
    },
    '[data-reveal-blind]': (b) => revealBlindRound(b.dataset.revealBlind, b),
    '[data-crosscheck-blind]': (b) => prefillBlindCrosscheck(b.dataset.crosscheckBlind, b.dataset.crosscheckTargets || ''),
    '[data-pick-compare-winner]': (b) => handlePickCompareWinner(b.dataset.pickCompareWinner, Number(b.dataset.compareRoot || getRootSeq() || 0)),
    '[data-open-file]': (b, e) => e.shiftKey ? copyToClipboard(b.dataset.openFile, `Copied ${b.dataset.openFile}`) : openFileInEditor(b.dataset.openFile),
    '[data-download-attachment]': (b) => downloadAttachment(b.dataset.downloadAttachment, b.dataset.downloadName || 'attachment'),
    '[data-copy-text]': (b) => copyToClipboard(b.dataset.copyText, `Copied ${b.dataset.copyText}`),
    '[data-react-seq]': (b) => withToast(async () => {
      await postJson(`/api/messages/${b.dataset.reactSeq}/reactions`, { agent: state.currentSender, reaction: b.dataset.reaction });
      if (b.dataset.reaction === 'ack') loadNeedsYou();
    }),
    '[data-open-turn-diff], [data-open-diff-file]': (b) => {
      const { checkpointFrom: fromRef = '', checkpointTo: toRef = '', openDiffFile: file = '' } = b.dataset;
      return openDiffDrawer(fromRef ? { scope: 'checkpoint', fromRef, toRef, file } : { scope: 'all', file });
    },
  };
}

function bindEvents() {
  setUnauthorizedHandler(showAuthDialog);
  showGitChanges = bindGitChanges({ workspace: currentWorkspace, isOwner: () => !isTeammateSession(), merge: mergeWorktree });
  onClick('changesBtn', () => { closeMobileOverflowMenu(); showGitChanges(); });
  threadLibrary = createThreadLibrary({
    workspace: currentWorkspace, isOwner: () => !isTeammateSession(), roomName: channelLabel,
    currentThread: () => state.threadData?.root, handoff: openHandoffDialog,
    review: (t) => handlePickCompareWinner(null, t.root.seq, t), notify: showToast,
    open: (row) => { if (row.channel !== state.channel) selectChannel(row.channel); else switchView('chat'); openThread(row.seq); },
  });

  document.querySelectorAll('.view-tab[data-view]').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.view)));
  document.querySelectorAll('[data-ui-mode-btn]').forEach((b) => b.addEventListener('click', () => applyWorkspaceMode(b.dataset.uiModeBtn)));
  document.querySelectorAll('[data-open-feedback]').forEach((b) => b.addEventListener('click', openFeedbackDialog));
  onClick('updateAvailableBtn', () => window.location.reload());

  // Channel list & context menu
  on('channelList', 'toggle', (e) => {
    if (e.target.id === 'archivedChannels') { state.archivedOpen = e.target.open; resetHtmlCache('channelList'); }
    else if (e.target.id === 'pinnedChannels') { state.pinnedGroupOpen = e.target.open; resetHtmlCache('channelList'); }
    else if (e.target.id === 'tempChannels') { state.tempGroupOpen = e.target.open; resetHtmlCache('channelList'); }
    else if (e.target.id === 'quietChannels') { state.quietGroupOpen = e.target.open; resetHtmlCache('channelList'); }
    else if (e.target.dataset?.subthreadsOf) {
      state.subthreadsOpen.set(e.target.dataset.subthreadsOf, e.target.open);
      resetHtmlCache('channelList');
    }
  }, true);
  on(window, 'transcript-saved', () => showToast('Transcript saved to Downloads', 'success'));
  on(window, 'transcript-failed', () => showToast('Could not save transcript to Downloads', 'error'));
  bindChannelMenu($('channelList'), {
    getChannel: (name) => state.channels.find((c) => c.name === name),
    getUnread: (name) => state.unreadByChannel[name] || 0,
    isMuted: (name) => isChannelMuted(state.mutedChannels, name, state.workspaceId),
    isOwner: () => !isTeammateSession(),
    getPinItem: (ch) => buildChannelPinMenuItem(ch, { pinned: state.pinnedChannels.has(ch.name), onTogglePin: togglePinnedChannel }),
    onMarkRead(name) {
      markChannelRead(name);
      if (state.channel === name) { state.unreadDividerSeq = null; renderMessages({ stickToBottom: false }); }
      renderChannels();
      showToast(`Marked #${channelLabel(name)} as read`, 'info', 1800);
    },
    onStartSubthread: (name) => openNewChannelForm({ kind: 'temp', parentChannel: name }),
    onMergeBack: (name) => openMergeBackDialog(name),
    onToggleKind: async (name, ch) => {
      const nextKind = ch?.kind === 'temp' ? 'main' : 'temp';
      const body = nextKind === 'temp' ? { kind: 'temp', parent_channel: defaultChannelForWorkspace() } : { kind: 'main', parent_channel: '' };
      await withToast(async () => {
        await patchJson(`/api/channels/${encodeURIComponent(name)}`, body);
        await refreshChannels();
        renderChannels();
        updateHeader();
        showToast(nextKind === 'main' ? `#${channelLabel(name)} is now a main room` : `#${channelLabel(name)} is now a sub-thread`, 'success');
      });
    },
    onToggleMute(name) {
      state.mutedChannels = toggleMutedChannel(window.localStorage, name, state.workspaceId);
      const muted = isChannelMuted(state.mutedChannels, name, state.workspaceId);
      renderChannels();
      updateDocumentTitle();
      showToast(muted ? `Muted #${channelLabel(name)} (direct @mentions still notify)` : `Unmuted #${channelLabel(name)}`, 'info', 2400);
    },
    onEditTopic: (name) => openChannelDialog(name, 'topic'),
    onToggleArchive: async (name, ch) => {
      if (ch?.archived) {
        await withToast(async () => {
          await patchJson(`/api/channels/${encodeURIComponent(name)}`, { archived: false });
          await refreshChannels();
          renderChannels();
          updateHeader();
          showToast(`#${channelLabel(name)} is active again`, 'success');
        });
      } else {
        openChannelDialog(name);
        if (chDlg.name === name && $('channelDialog').open) showChannelConfirm('archive');
      }
    },
    onExport: openTranscriptDialog,
    onCopyName: (name) => { const lbl = channelLabel(name); copyToClipboard(`#${lbl}`, `Copied #${lbl}`); },
    onSettings: openChannelDialog,
    onDelete: (name) => { openChannelDialog(name); if (chDlg.name === name && $('channelDialog').open) showChannelConfirm('delete'); },
  });
  delegate('channelList', { '[data-ch]': (b) => selectChannel(b.dataset.ch), '[data-open-tidy]': () => openTidyChannelsDialog() });

  // Simple buttons & dialogs
  onClick('markAllReadBtn', markAllChannelsRead);
  onClick('shortcutsBtn', openShortcutsDialog);
  onClick('versionBadge', () => openAboutDialog());
  onClick('feedbackBtn', openFeedbackDialog);
  onClick('settingsAboutBtn', () => openAboutDialog());
  onClick('checkUpdatesBtn', () => checkForAboutUpdates());
  onClick('applyUpdateBtn', () => applyHubSelfUpdate());
  onClick('copyDiagBtn', async () => {
    const info = state.aboutInfo || (await loadAboutInfo({ allowHealthFallback: false })) || { version: state.serverVersion };
    await copyToClipboard(buildAboutDiagnosticsMarkdown(info), 'Sanitized diagnostics copied');
  });
  onClick('aboutOpenUsageBtn', () => openUsageDialog());
  onClick('agentsSpendBadge', () => openUsageDialog());
  onClick('spendPillBtn', () => openUsageDialog());
  onClick('stopAllBtn', () => stopAllRunningAgents());
  onClick('ramPillBtn', () => openRamDialog());
  onClick('ramRefreshBtn', () => loadRamSnapshot({ refresh: true }));
  onClick('ramFreeNowBtn', () => runFreeRamNow());
  on('ramDialogBody', 'change', (e) => {
    const kaToggle = e.target.closest?.('[data-keep-awake-toggle]');
    if (kaToggle) setKeepAwakeEnabled(Boolean(kaToggle.checked));
  });
  document.querySelectorAll('.ram-mode-btn').forEach((b) => {
    onClick(b, () => setRamGuardMode(b.dataset.ramMode));
  });
  bindDialog('ramDialog', 'ramDialogClose');
  onClick('refreshUsageBtn', () => loadUsageData());
  onClick('exportReplayBtn', () => triggerExport('replay'));
  onClick('soundToggleBtn', toggleSoundCues);
  onClick('inspectorToggleBtn', toggleInspectorDialog);
  onClick('refreshInspectorBtn', loadMcpTraces);
  onClick('themeToggleBtn', () => applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'));
  onClick('pinnedToggleBtn', () => { state.pinnedOnly = !state.pinnedOnly; updateChatFilters(); loadMessages(); });
  onClick('logoutBtn', async () => {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    state.es?.close();
    showAuthDialog();
  });
  bindDialog('shortcutsDialog', 'closeShortcutsBtn');
  bindDialog('aboutDialog', 'closeAboutBtn');
  bindDialog('usageDialog', 'closeUsageBtn');
  bindDialog('inspectorDialog', 'closeInspectorBtn');
  bindDialog('playbooksDialog', 'closePlaybooksBtn');
  bindDialog('visualDialog', 'closeVisualDialogBtn', { onClose: () => $('visualDialogBody')?.replaceChildren() });
  bindDialog('screenshotDialog', null, { onClose: () => $('fullScreenshot').replaceChildren() });
  bindDialog('turnActionDialog', 'closeTurnActionBtn');
  bindSettingsDialog();
  bindWorkspaceDialog();
  bindChannelDialog();
  bindMergeBackDialog();
  bindTidyChannelsDialog();
  bindMemoryDialog();

  delegate('subthreadBar', {
    '[data-subthread-jump-seq]': (b) => jumpToMessageInChannel(Number(b.dataset.subthreadJumpSeq), b.dataset.subthreadJumpCh || state.channel),
    '[data-subthread-jump-ch]': (b) => selectChannel(b.dataset.subthreadJumpCh),
    '[data-open-merge-back]': (b) => openMergeBackDialog(b.dataset.openMergeBack),
    '[data-promote-channel]': async (b) => {
      const name = b.dataset.promoteChannel;
      await withToast(async () => {
        await patchJson(`/api/channels/${encodeURIComponent(name)}`, { kind: 'main', parent_channel: '' });
        await refreshChannels();
        renderChannels();
        updateHeader();
        showToast(`#${channelLabel(name)} is now a main room`, 'success');
      });
    },
  });

  // New channel inline popover & Tidy channels
  on('newChKind', 'change', () => setHidden('newChParent', $('newChKind')?.value !== 'temp'));
  onClick('newChannelBtn', () => $('newChannelForm').classList.contains('hidden') ? openNewChannelForm() : setHidden('newChannelForm', true));
  onClick('cancelChBtn', () => setHidden('newChannelForm', true));
  onClick('saveChBtn', async () => {
    const name = $('newChName').value.trim();
    if (!name) return;
    await withToast(async () => {
      const kind = $('newChKind')?.value === 'temp' ? 'temp' : 'main';
      const parentChannel = kind === 'temp' ? ($('newChParent')?.value || defaultChannelForWorkspace()) : '';
      const res = await postJson('/api/channels', {
        name, topic: $('newChTopic').value.trim(), workspace_id: state.workspaceId || 'default',
        kind, parent_channel: parentChannel || undefined,
        created_by: state.currentSender, agents: [...document.querySelectorAll('#newChAgents input:checked')].map((i) => i.value),
      });
      $('newChName').value = $('newChTopic').value = '';
      setHidden('newChannelForm', true);
      await loadOverview();
      await selectChannel(res.channel.name);
      showToast(`Created #${channelLabel(res.channel)}`, 'success');
    });
  });

  // Topbar controls & mobile overflow menu
  const topbar = document.querySelector('.topbar');
  const setSearchOpen = (open) => {
    topbar.classList.toggle('is-mobile-search-open', open);
    $('mobileSearchToggle').setAttribute('aria-expanded', String(open));
  };
  // What does not fit gives way in this order: tools, status pills, then the search box, which a button replaces. "Needs you" always stays.
  const topbarOrder = ['#terminalToggleBtn', '#browserDrawerBtn', '#diffToggleBtn', '#relayModeBtn:not(.is-review)', '#ramPillBtn', '#spendPillBtn', '#relayModeBtn', '#searchShell', '#teammateBadge', '#stopAllBtn', '#updateAvailableBtn'];
  const topbarChanges = new MutationObserver(fitTopbar);
  function fitTopbar() {
    const tools = topbar.querySelector('.topbar-right');
    const [search, box] = [$('searchShell'), $('searchBox')];
    const wasFolded = search.classList.contains('is-folded');
    for (const el of tools.children) el.classList.remove('is-folded');
    search.classList.toggle('is-folded', window.innerWidth <= 780);
    for (const sel of topbarOrder) {
      if (tools.scrollWidth <= tools.clientWidth) break;
      topbar.querySelector(sel)?.classList.add('is-folded');
    }
    // A search in use stays on screen.
    if (search.classList.contains('is-folded') !== wasFolded) setSearchOpen(!wasFolded && Boolean(box.value || document.activeElement === box));
    topbarChanges.takeRecords();
  }
  topbarChanges.observe(topbar, { subtree: true, childList: true, characterData: true, attributeFilter: ['class'] });
  topbarChanges.observe(document.documentElement, { attributeFilter: ['data-ui-mode', 'data-actor-role'] });
  new ResizeObserver(fitTopbar).observe(topbar);
  onClick('mobileMenuBtn', () => { closeMobileOverflowMenu(); openLeftDrawer(); });
  onClick('mobileSearchToggle', () => {
    closeMobileOverflowMenu();
    const open = !topbar.classList.contains('is-mobile-search-open');
    setSearchOpen(open);
    if (open) $('searchBox')?.focus();
    else if ($('searchBox')?.value) $('clearSearchBtn')?.click();
  });
  onClick('mobileMoreBtn', (e) => {
    e.stopPropagation();
    const menu = $('mobileOverflowMenu');
    if (!menu) return;
    const willOpen = menu.classList.contains('hidden');
    menu.classList.toggle('hidden', !willOpen);
    $('mobileMoreBtn')?.setAttribute('aria-expanded', String(willOpen));
    for (const proxy of menu.querySelectorAll('[data-mobile-proxy]')) {
      const src = $(proxy.dataset.mobileProxy);
      proxy.classList.toggle('hidden', !src || src.classList.contains('hidden') || src.offsetWidth > 0 || (proxy.classList.contains('chat-only') && state.view !== 'chat'));
    }
    if (willOpen) [...menu.querySelectorAll('button')].find((b) => b.offsetWidth && !b.disabled)?.focus();
  });
  on('mobileOverflowMenu', 'keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); closeMobileOverflowMenu(); $('mobileMoreBtn').focus(); return; }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const items = [...e.currentTarget.querySelectorAll('button')].filter((b) => b.offsetWidth && !b.disabled);
    const i = items.indexOf(document.activeElement);
    items[e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (i + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length]?.focus();
  });
  on('mobileOverflowMenu', 'focusout', (e) => {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && e.relatedTarget !== $('mobileMoreBtn')) closeMobileOverflowMenu();
  });
  delegate('mobileOverflowMenu', {
    '[data-mobile-proxy]': (p) => { closeMobileOverflowMenu(); $('mobileMoreBtn').focus(); $(p.dataset.mobileProxy)?.click(); },
    '#settingsBtn': () => closeMobileOverflowMenu(),
  });

  // Global document click handlers (dismiss menus, recover thread, expand visuals, screenshot viewer)
  document.addEventListener('click', (e) => {
    const menu = $('mobileOverflowMenu');
    if (menu && !menu.classList.contains('hidden') && e.target.isConnected && !e.target.closest('.mobile-overflow-wrap, #mobileOverflowMenu')) closeMobileOverflowMenu();
    const recoverBtn = e.target.closest('[data-recover-thread]');
    if (recoverBtn && !isTeammateSession()) {
      const msg = findLoadedMessageBySeq(recoverBtn.dataset.recoverThread);
      if (msg) openHandoffDialog({ channel: msg.channel, reply_to: msg.reply_to || msg.seq, from_agent: msg.sender });
      return;
    }
    const visualBtn = e.target.closest('[data-expand-visual-seq]');
    if (visualBtn) return openVisualReplyModal(Number(visualBtn.dataset.expandVisualSeq), visualBtn.dataset.visualTitle || '', visualBtn.dataset.visualKind || '');
    const shotBtn = e.target.closest('[data-view-screenshot]');
    if (!shotBtn) return;
    const seq = shotBtn.dataset.viewScreenshot;
    const src = shotBtn.querySelector('img').src;
    const img = new Image();
    img.alt = shotBtn.querySelector('img')?.alt || `Screenshot #${seq}`;
    img.src = src;
    $('fullScreenshot').replaceChildren(img);
    $('downloadScreenshot').href = src;
    $('downloadScreenshot').download = `screenshot-${seq}-${Number(shotBtn.dataset.imageIndex || 0) + 1}`;
    $('screenshotDialog').showModal();
  });

  onClick('rosterToggleBtn', () => {
    closeMobileOverflowMenu();
    if (window.innerWidth <= 1120 || state.threadData || state.diffOpen || state.inspectedAgentId || state.browser.open) openRoomRoster();
    else setDesktopRosterVisible($('appShell').classList.contains('roster-collapsed'));
  });
  onClick('closeRosterBtn', () => {
    if (window.innerWidth <= 1120) return closeMobileDrawers();
    setDesktopRosterVisible(false);
    $('rosterToggleBtn')?.focus();
  });
  function dismissThread() {
    const seq = Number(state.threadSeq);
    closeThread();
    if (window.innerWidth <= 1120) closeMobileDrawers();
    returnFocus(...document.querySelectorAll(`#chatStageGrid [data-open-thread="${seq}"]`), $('rosterToggleBtn'));
  }
  onClick('drawerBackdrop', () => state.threadSeq && $('rightPanel').classList.contains('open') ? dismissThread() : closeMobileDrawers());
  onClick('closeThreadBtn', dismissThread);
  onClick('threadHandoffBtn', () => openHandoffDialog());
  onClick('closeKitchenBtn', closeKitchenInspector);

  // MCP Inspector filters
  on('inspectorBody', 'change', (e) => { const s = e.target.closest('[data-trace-agent]'); if (s) { state.mcpTraceFilter.agent = s.value || 'all'; renderInspector(); } });
  on('inspectorBody', 'input', (e) => { const i = e.target.closest('[data-trace-query]'); if (i) { state.mcpTraceFilter.query = i.value; renderInspector(); } });
  delegate('inspectorBody', {
    '[data-trace-clear]': () => {
      if (state.mcpTraceFilter.query || state.mcpTraceFilter.agent !== 'all') state.mcpTraceFilter = { query: '', agent: 'all' };
      else { state.mcpTraces = []; syncInspectorPill(); delJson('/api/mcp/traces').catch(() => {}); }
      renderInspector();
    },
  });

  // Playbooks launcher
  for (const id of ['playbookStrip', 'playbooksModalBody']) {
    delegate(id, {
      '[data-mission-action]': (b) => {
        const act = b.dataset.missionAction;
        if (act === 'connect') openConnectDialog();
        else if (act === 'agents') openAgentsModal();
        else if (act === 'toggle-ui-mode') applyWorkspaceMode(state.uiMode === 'simple' ? 'full' : 'simple');
        else if (act === 'playbooks') {
          state.missionPlaybooksOpen = !state.missionPlaybooksOpen;
          renderPlaybookStrip();
          if (state.missionPlaybooksOpen) $('missionPlaybooksWrap')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      },
      '[data-run-playbook]': (b) => launchPlaybook(b.dataset.runPlaybook),
    });
  }

  setDiffCommentHandler(attachDiffChip);
  delegate('diffChipsBar', {
    '[data-open-file]': (b) => openFileInEditor(b.dataset.openFile),
    '[data-remove-diff-chip]': (b) => { state.diffChips = state.diffChips.filter((c) => c.id !== b.dataset.removeDiffChip); renderDiffChipsBar(); },
    '[data-clear-diff-chips]': () => { state.diffChips = []; renderDiffChipsBar(); },
  });

  function syncNotifyToggleBtn() {
    const onState = isDesktopNotifyEnabled() && typeof Notification !== 'undefined' && Notification.permission === 'granted';
    $('notifyToggleBtn').setAttribute('aria-label', onState ? 'Turn off desktop notifications' : 'Turn on desktop notifications');
    setText('notifyLabelText', onState ? 'Turn Off' : 'Turn On');
  }
  syncNotifyToggleBtn();
  onClick('notifyToggleBtn', async () => { const res = await toggleDesktopNotifications(); syncNotifyToggleBtn(); showToast(res.message, res.enabled ? 'success' : 'info'); });
  window.addEventListener('ahub-companion-ready', syncCompanionActions);
  syncCompanionActions();

  // Search box & filters
  const reloadActiveSearchView = () => {
    if (state.view === 'chat') loadMessages();
    else if (state.view === 'claims') {
      if (state.claimsViewMode === 'worktrees') renderClaims();
      else loadClaims();
    } else if (state.view === 'findings') loadFindings();
  };
  on('searchBox', 'input', (e) => {
    state.search = e.target.value;
    setHidden('clearSearchBtn', !state.search);
    clearTimeout(state.searchDebounce);
    state.searchDebounce = setTimeout(reloadActiveSearchView, 180);
  });
  on('searchBox', 'keydown', (e) => {
    if (e.key !== 'Escape' || e.target.value || e.isComposing || !topbar.classList.contains('is-mobile-search-open')) return;
    e.preventDefault();
    e.stopPropagation();
    setSearchOpen(false);
    $('mobileSearchToggle').focus();
  });
  onClick('clearSearchBtn', () => { $('searchBox').value = state.search = ''; setHidden('clearSearchBtn', true); reloadActiveSearchView(); });
  onClick('chatFiltersToggle', (e) => {
    e.currentTarget.setAttribute('aria-expanded', String(e.currentTarget.getAttribute('aria-expanded') !== 'true'));
    updateChatFilters();
  });
  delegate('chatFilterBar', {
    '#mentionsOnlyBtn': () => { state.mentionsOnly = !state.mentionsOnly; updateChatFilters(); loadMessages(); },
    '[data-kind]': (p) => { state.kindFilter = p.dataset.kind; updateChatFilters(); loadMessages(); },
  });

  // Chat scroll, resize, load older & jump bottom
  onClick('loadOlderBtn', () => { if (state.messages.length) loadMessages({ beforeSeq: state.messages[0].seq, appendOlder: true }); });
  const chatPane = $('viewChat');
  /** Posts that arrived in this room behind another view. */
  const hasUnreadHere = () => state.messages.some((m) => state.unreadByChannel[m.channel] && (state.channel === 'all' || state.channel === m.channel));
  function markVisibleEndRead() {
    state.unreadBelow = 0;
    setHidden('jumpBottomBtn', true);
    if (!isFeedFiltered()) {
      for (const [channel, seq] of new Map(state.messages.map((m) => [m.channel, m.seq]))) {
        state.lastReadByChannel = saveLastRead(window.localStorage, channel, seq, state.workspaceId);
        delete state.unreadByChannel[channel];
      }
      renderChannels();
    }
    clearSeenMentions();
    updateDocumentTitle();
  }
  onClick('jumpBottomBtn', () => { syncChatScroll(chatPane, true); markVisibleEndRead(); });
  const readOnReturn = () => { if (!document.hidden && state.view === 'chat' && !state.unreadBelow && shouldFollowChat(chatPane)) markVisibleEndRead(); };
  on(window, 'focus', readOnReturn);
  on(document, 'visibilitychange', readOnReturn);
  chatPane.addEventListener('scroll', () => {
    if (state.view !== 'chat' || !chatPane.clientHeight) return;
    // A resize can clamp to an intermediate end before the composer finishes laying out.
    const end = endOfChat(chatPane);
    if (end - chatPane.scrollTop <= 2) {
      chatEnd = end;
      setFollowing(chatPane, true);
      if (state.unreadBelow || hasUnreadHere()) markVisibleEndRead();
    } else setFollowing(chatPane, shouldFollowChat(chatPane));
  }, { passive: true });
  function followChatResize() {
    if (state.view !== 'chat' || !chatPane.clientHeight) return;
    const hasPosts = $('messageList').childElementCount || $('liveRuns').childElementCount;
    const follow = Boolean(hasPosts) && !state.unreadBelow && shouldFollowChat(chatPane);
    syncChatScroll(chatPane, follow);
    if (follow && hasUnreadHere()) markVisibleEndRead();
  }
  const splitBody = $('splitPaneBody');
  splitBody.addEventListener('scroll', () => {
    if (endOfChat(splitBody) - splitBody.scrollTop <= 2) splitEnd = splitBody.scrollTop;
    splitBody.classList.toggle('is-following', followsSplitRoom(splitBody));
  }, { passive: true });
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(followChatResize);
    for (const el of [chatPane, $('messageList'), $('liveRuns')]) observer.observe(el);
    splitResize = new ResizeObserver(() => { if (state.splitMode === 'room') syncSplitScroll(splitBody, followsSplitRoom(splitBody)); });
    splitResize.observe(splitBody);
  } else {
    const followNextFrame = () => requestAnimationFrame(followChatResize);
    window.addEventListener('resize', () => requestAnimationFrame(followNextFrame));
    chatPane.addEventListener('load', followNextFrame, true);
    const observer = new MutationObserver(followNextFrame);
    for (const el of [chatPane, $('roomParticipants'), $('composerWrap')]) {
      observer.observe(el, { childList: true, subtree: true, attributeFilter: ['class', 'rows'] });
    }
  }

  // Message list interactions
  const renderEditedFeed = () => (state.editingIn === 'splitPaneBody' ? renderSplitPane() : renderMessages({ stickToBottom: false }));
  const endEdit = () => { state.editingSeq = null; renderEditedFeed(); };
  const editTextarea = (seq) => $(state.editingIn).querySelector(`[data-edit-textarea="${seq}"]`);
  for (const id of ['messageList', 'splitPaneBody']) on(id, 'keydown', (e) => {
    const ta = e.target.closest('[data-edit-textarea]');
    if (!ta) return;
    if (e.key === 'Escape') { e.preventDefault(); endEdit(); $('msgInput').focus(); }
    else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); $(id).querySelector(`[data-save-edit="${ta.dataset.editTextarea}"]`)?.click(); }
  });
  const appendMentionToBox = (boxId, handle, rowsMax, extra) => {
    const box = $(boxId);
    box.value = `${box.value}${box.value && !/\s$/.test(box.value) ? ' ' : ''}@${handle} `;
    syncComposerRows(box, 2, rowsMax);
    box.focus();
    extra?.();
  };
  function appendParticipantMention(id) {
    appendMentionToBox('msgInput', id, 8, () => { persistCurrentDraft(); updateNotifyBar(); renderKitchenBarUI(); closeMobileDrawers(); });
  }
  const mentionParticipant = (e) => { const b = e.target.closest('[data-insert-mention]'); if (b) appendParticipantMention(b.dataset.insertMention); };

  const messageMenu = createActionMenu();
  let menuFeed = 'messageList';
  const openMessageMenu = (b, opts) => {
    const msg = findLoadedMessageBySeq(b.dataset.msgMenu);
    if (!msg) return;
    menuFeed = b.closest('#splitPaneBody') ? 'splitPaneBody' : 'messageList';
    messageMenu.el.innerHTML = renderMessageMenu(msg, state, opts);
    messageMenu.open(b, `Actions for message #${msg.seq}`, { alignEnd: true });
  };

  const messageRoutes = {
    ...sharedMsgCardHandlers(),
    '[data-msg-menu]': (b) => openMessageMenu(b),
    '[data-reset-filters]': resetFeedFilters,
    '[data-toggle-handoff-fold]': (b) => {
      const key = b.dataset.toggleHandoffFold;
      if (!key) return;
      if (state.expandedHandoffGroups.has(key)) state.expandedHandoffGroups.delete(key);
      else state.expandedHandoffGroups.add(key);
      renderMessages({ preserveScroll: true });
      if (state.splitMode === 'room') renderSplitPane();
    },
    '.mention-tag': (tag, e) => {
      const handle = tag.textContent.trim().replace(/^@/, '').toLowerCase();
      if (!handle) return;
      if (e.altKey && state.agents.some((a) => a.id === handle)) openKitchenInspector(handle);
      else appendMentionToBox('msgInput', handle, 8, () => { persistCurrentDraft(); updateNotifyBar(); renderKitchenBarUI(); });
    },
    '[data-switch-ch]': (b) => selectChannel(b.dataset.switchCh, { resetPinned: false }),
    '[data-jump-seq]': (b) => jumpToMessage(Number(b.dataset.jumpSeq)),
    '[data-open-thread]': (b) => openThread(Number(b.dataset.openThread)),
    '[data-reply-seq]': (b) => { state.replyTo = Number(b.dataset.replySeq); setText('replyText', `Replying to #${state.replyTo} (@${b.dataset.replySender})`); setHidden('replyBanner', false); $('msgInput').focus(); },
    '[data-remember-seq]': (b) => { const m = findLoadedMessageBySeq(b.dataset.rememberSeq); if (m) openMemoryDialog({ content: m.body.slice(0, 1500), seq: m.seq, channel: m.channel }); },
    '[data-rewind-seq]': (b) => openRewindDialog(Number(b.dataset.rewindSeq), b.dataset.checkpointRef || ''),
    '[data-quick-handoff-seq]': (b) => openHandoffDialog({
      channel: b.dataset.quickHandoffCh || composerChannel(),
      reply_to: Number(b.dataset.quickHandoffSeq) || undefined,
      from_agent: b.dataset.quickHandoffSender || '',
    }),
    '[data-fork-seq]': (b) => openForkDialog(Number(b.dataset.forkSeq)),
    '[data-save-skill-seq]': (b) => openSaveSkillDialog(Number(b.dataset.saveSkillSeq)),
    '[data-pin-seq]': (b) => withToast(async () => {
      const nextPin = b.dataset.pinned !== 'true';
      await postJson(`/api/messages/${b.dataset.pinSeq}/pin`, { pinned: nextPin });
      showToast(nextPin ? 'Message pinned' : 'Message unpinned', 'success', 2000);
    }),
    '[data-start-edit]': (b) => {
      const seq = Number(b.dataset.startEdit);
      if (state.editingSeq != null && state.editingIn !== menuFeed) endEdit();
      Object.assign(state, { editingSeq: seq, editingIn: menuFeed });
      renderEditedFeed();
      const ta = editTextarea(seq);
      if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
    },
    '[data-cancel-edit]': endEdit,
    '[data-edit-as-new]': (b) => {
      const text = editTextarea(b.dataset.editAsNew)?.value || '';
      endEdit();
      const box = $('msgInput');
      box.value = box.value.trim() ? `${box.value.trim()}\n${text}` : text;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
      updateNotifyBar();
    },
    '[data-save-edit]': (b) => withToast(async () => {
      const seq = Number(b.dataset.saveEdit);
      const ta = editTextarea(seq);
      if (!ta) return;
      await patchJson(`/api/messages/${seq}`, { body: ta.value });
      endEdit();
      showToast(`Updated #${seq}`, 'success', 2000);
    }),
    '[data-delete-seq]': (b) => armDestructiveButton(b) && withToast(async () => {
      const seq = Number(b.dataset.deleteSeq);
      await delJson(`/api/messages/${seq}`);
      showToast(`Deleted #${seq}`, 'info', 2000);
    }),
  };
  delegate('messageList', messageRoutes);
  delegate(messageMenu.el, messageRoutes);
  on('messageList', 'click', (e) => {
    if (window.innerWidth > 780 || e.target.closest('button, a, input, textarea, select, summary, pre, code')) return;
    const row = e.target.closest('.msg-row');
    if (!row) return;
    const wasOpen = row.classList.contains('is-mobile-actions-open');
    $('messageList').querySelectorAll('.msg-row.is-mobile-actions-open').forEach((r) => r.classList.remove('is-mobile-actions-open'));
    if (!wasOpen) row.classList.add('is-mobile-actions-open');
  });

  // Thread drawer interactions & reply form
  delegate('threadMessages', {
    ...sharedMsgCardHandlers({ getChannel: () => state.threadData?.root?.channel || composerChannel(), getRootSeq: () => state.threadData?.root?.seq || 0 }),
    '[data-msg-menu]': (b) => openMessageMenu(b, { inThread: true }),
    '[data-review-answers]': () => handlePickCompareWinner(null, state.threadData?.root?.seq),
    '[data-compare-mode]': (b) => { state.threadCompareMode = b.dataset.compareMode; renderThreadDrawer(); applyRightPanelWidth({ expand: isCompareThreadWide() }); },
    '[data-jump-seq]': (b) => jumpToMessageInChannel(Number(b.dataset.jumpSeq), b.dataset.jumpCh || state.threadData?.root?.channel || null),
    '.mention-tag': (tag) => {
      const handle = tag.textContent.trim().replace(/^@/, '').toLowerCase();
      if (handle) appendMentionToBox('threadReplyInput', handle, 6, updateThreadNotifyBar);
    },
  });
  on('threadReplyInput', 'input', () => { syncComposerRows($('threadReplyInput'), 2, 6); updateThreadNotifyBar(); });
  on('threadReplyInput', 'paste', (e) => pasteScreenshot(e, 'thread'));
  on('threadReplyInput', 'keydown', (e) => { if (isSendKey(e)) { e.preventDefault(); $('threadReplyForm').requestSubmit(); } });
  onClick('removeThreadScreenshot', () => { clearScreenshot('thread'); $('threadReplyInput').focus(); });
  on('threadReplyForm', 'submit', async (e) => {
    e.preventDefault();
    if (sendingThread) return;
    const draft = screenshotDrafts.thread;
    if (draft?.items.some((i) => !i.url)) return showToast('Wait for the image previews before sending.', 'info');
    const submittedText = $('threadReplyInput').value;
    const body = submittedText.trim();
    if ((!body && !draft) || !state.threadData) return;
    const root = state.threadData.root;
    sendingThread = true;
    try {
      const handoff = parseHandoffSlashCommand(body);
      if (handoff) {
        if (isTeammateSession()) return showToast('Only the owner can use /handoff.', 'info');
        if (handoff.error || draft) return showToast(handoff.error || 'Remove images before handing off a thread.', 'error');
        if (!await executeThreadHandoff(handoff, { channel: root.channel, reply_to: root.seq })) return;
      } else {
        await api('/api/messages', {
          method: 'POST',
          ...(draft ? { headers: { 'Content-Type': 'application/json', 'X-Hub-Screenshot': '1' } } : {}),
          body: JSON.stringify({ channel: root.channel, sender: state.currentSender, reply_to: root.seq, body, ...screenshotPayload(draft), wake: true }),
        });
      }
      if (state.threadSeq === root.seq && $('threadReplyInput').value === submittedText) {
        $('threadReplyInput').value = '';
        syncComposerRows($('threadReplyInput'), 2, 6);
        updateThreadNotifyBar();
      } else if (threadDrafts.get(root.seq) === submittedText) threadDrafts.delete(root.seq);
      if (draft && screenshotDrafts.thread === draft) clearScreenshot('thread');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      sendingThread = false;
    }
  });

  // Composer controls, mention popup & drag-and-drop
  on('senderSelect', 'change', (e) => {
    if (isTeammateSession()) {
      const handle = String(currentActor()?.handle || '').trim();
      if (handle) { state.currentSender = handle; e.target.value = handle; }
      return;
    }
    state.currentSender = e.target.value;
    lsSet('ahub_sender', state.currentSender);
    populateAgentControls();
    updateNotifyBar();
    renderMessages({ stickToBottom: false });
    if (state.threadData) renderThreadDrawer();
  });
  onClick('toggleFilesBtn', () => { $('filesRow').classList.toggle('hidden'); if (!$('filesRow').classList.contains('hidden')) $('filesInput').focus(); });
  onClick('cancelReplyBtn', () => { state.replyTo = null; setHidden('replyBanner', true); });
  delegate('mentionChipBar', {
    '[data-mention]': (chip) => {
      const box = $('msgInput');
      box.value = `${box.value}${box.value && !box.value.endsWith(' ') ? ' ' : ''}${chip.dataset.mention} `;
      box.focus();
      syncComposerRows(box, 2, 8);
      persistCurrentDraft();
      updateNotifyBar();
      renderKitchenBarUI();
    },
  });
  on('mentionPopup', 'mousedown', (e) => e.preventDefault());
  document.addEventListener('pointerdown', (e) => { if ((state.popupMode || fileSearchTimer) && !e.target.closest('#mentionPopup, #msgInput')) hideMentionPopup(); });
  on('msgInput', 'click', updateMentionAutocomplete);
  delegate('mentionPopup', {
    '[data-pick-slash]': (opt) => {
      if (opt.dataset.zeroArg === '1') { $('msgInput').value = opt.dataset.pickSlash.trim(); hideMentionPopup(); sendCurrentMessage(); }
      else insertSlashCompletion(opt.dataset.pickSlash);
    },
    '[data-pick-file]': (opt) => insertFileCompletion(opt.dataset.pickFile),
    '[data-pick-mention]': (opt) => insertMentionCompletion(opt.dataset.pickMention),
  });
  onClick('sendBtn', sendCurrentMessage);
  on('msgInput', 'paste', (e) => pasteScreenshot(e, 'room'));
  delegate('fileAttachDraft', {
    '[data-remove-file-attach]': (rm) => { state.fileAttachments.splice(Number(rm.dataset.removeFileAttach), 1); renderFileAttachmentsDraft(); },
  });
  for (const [target, btnId, inputId] of [['room', 'attachImageBtn', 'screenshotFileInput'], ['thread', 'attachThreadImageBtn', 'threadImageInput']]) {
    const input = $(inputId);
    onClick(btnId, () => input.click());
    input.addEventListener('change', () => { attachAnyFiles(Array.from(input.files || []), target); input.value = ''; });
  }
  for (const dropZone of [$('composerWrap'), $('viewChat'), $('threadReplyForm')]) {
    let depth = 0;
    const target = dropZone.id === 'threadReplyForm' ? 'thread' : 'room';
    const highlight = target === 'thread' ? dropZone : $('composerWrap');
    const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
    dropZone.addEventListener('dragenter', (e) => { if (hasFiles(e)) { e.preventDefault(); depth++; highlight.classList.add('is-drop-target'); } });
    dropZone.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
    dropZone.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (depth === 0) highlight.classList.remove('is-drop-target'); });
    dropZone.addEventListener('drop', (e) => {
      depth = 0; highlight.classList.remove('is-drop-target');
      const dropped = Array.from(e.dataTransfer?.files || []);
      if (dropped.length) { e.preventDefault(); attachAnyFiles(dropped, target); }
    });
  }
  onClick('removeScreenshot', () => { clearScreenshot('room'); $('msgInput').focus(); });
  on('subjectInput', 'input', updateNotifyBar);
  on('msgInput', 'input', () => { state.mentionIdx = 0; syncComposerRows($('msgInput'), 2, 8); persistCurrentDraft(); updateMentionAutocomplete(); updateNotifyBar(); renderKitchenBarUI(); });
  on('postChannelSelect', 'change', () => {
    clearScreenshotForOtherChannel();
    state.rosterAddSectionOpen = state.rosterOfflineSectionOpen = false;
    $('rosterSearch').value = '';
    restoreChannelDraft(composerChannel());
    loadReachability().catch(() => {});
    loadChannelMembers().catch(() => {});
  });

  // Inline Composer Kitchen Bar
  const repaintKitchenBar = (select = null) => { resetHtmlCache('kitchenBar'); renderKitchenBarUI(select); };
  on('kitchenBar', 'change', async (e) => {
    const wtSel = e.target.closest('[data-channel-worktree-select]');
    if (wtSel) {
      const val = wtSel.value, ch = composerChannel();
      if (val === '__new__') { repaintKitchenBar(); return openNewWorktreeQuickDialog(); }
      try {
        if (!val) {
          await delJson(`/api/channels/${encodeURIComponent(ch)}/worktree`);
          delete state.channelWorktrees[ch];
          showToast(`#${channelLabel(ch)} now uses the main working folder`, 'info', 2200);
        } else {
          const wt = (state.worktrees || []).find((w) => String(w.id || w.slug || w.branch) === val);
          await putJson(`/api/channels/${encodeURIComponent(ch)}/worktree`, { workspace_id: state.workspaceId, worktree_id: val, worktree_path: wt?.path || '', branch: wt?.branch || '' });
          state.channelWorktrees[ch] = { worktree_id: val, worktree_path: wt?.path || '', branch: wt?.branch || val };
          showToast(`#${channelLabel(ch)} now works in ${wt?.branch || val}`, 'success', 2200);
        }
        await loadGitStatus();
        renderChannels();
      } catch (err) { showToast(err.message, 'error'); } finally { repaintKitchenBar(); }
      return;
    }
    const selChef = e.target.closest('[data-kitchen-select]');
    if (selChef) { state.selectedChefId = selChef.value; return repaintKitchenBar(selChef); }
    const fieldSel = e.target.closest('[data-kitchen-field]');
    if (!fieldSel) return;
    const { chefId, kitchenField: field } = fieldSel.dataset;
    const val = fieldSel.value;
    if (field === 'approvalMode' && val === 'yolo') {
      repaintKitchenBar();
      showToast(`Confirm timed full auto for @${chefId} in the agent dialog.`, 'info', 4000);
      return openAgentsModal(chefId);
    }
    await withToast(async () => { await patchManagedAgent(chefId, { [field]: val }); showToast(`@${chefId} · ${field} updated`, 'success', 2200); });
    repaintKitchenBar(fieldSel);
  });
  delegate('kitchenBar', {
    '[data-dismiss-kitchen-discovery]': () => { lsSet('ahub_kitchen_discovery_dismissed', '1'); repaintKitchenBar(); },
    '[data-open-agents]': () => openAgentsModal(),
    '[data-config-agent]': (b) => openAgentsModal(b.dataset.configAgent),
    '[data-open-usage]': () => openUsageDialog(),
    '[data-quick-add-provider]': (b) => openAgentsModal(null, b.dataset.quickAddProvider),
    '[data-inspect-agent]': (b) => openKitchenInspector(b.dataset.inspectAgent),
    '[data-toggle-plan-mode]': (b) => {
      const next = togglePlanMode(b.dataset.togglePlanMode, composerChannel());
      showToast(next ? 'Plan mode (read-only) enabled for this room' : 'Build mode enabled for this room', 'info', 2000);
      repaintKitchenBar(b);
    },
    '[data-context-agent]': (b) => openContextDetails(b.dataset.contextAgent),
    '[data-kitchen-reset]': (b) => withToast(async () => { await resetManagedAgent(b.dataset.kitchenReset, composerChannel()); showToast(`@${b.dataset.kitchenReset} will start a fresh session`, 'success'); }),
  });

  // Agent Kitchen Inspector Drawer
  delegate('kitchenBody', {
    '[data-open-file]': (b, e) => e.shiftKey ? copyToClipboard(b.dataset.openFile, `Copied ${b.dataset.openFile}`) : openFileInEditor(b.dataset.openFile),
    '[data-copy-text]': (b) => copyToClipboard(b.dataset.copyText, 'Copied'),
    '[data-insert-mention]': (b) => { switchView('chat'); appendParticipantMention(b.dataset.insertMention); },
    '[data-config-agent]': (b) => openAgentsModal(b.dataset.configAgent),
    '[data-remove-agent-channel]': (b) => armDestructiveButton(b) && withToast(() => removeExternalAgent(b.dataset.removeAgentChannel, b.dataset.channel || null)),
    '[data-restore-agent-channel]': (b) => withToast(() => restoreExternalAgent(b.dataset.restoreAgentChannel, b.dataset.channel || null)),
    '[data-remove-agent]': (b) => armDestructiveButton(b) && withToast(() => removeExternalAgent(b.dataset.removeAgent, null)),
    '[data-restore-agent]': (b) => withToast(() => restoreExternalAgent(b.dataset.restoreAgent, null)),
    '[data-kitchen-reset]': (b) => withToast(async () => { await resetManagedAgent(b.dataset.kitchenReset, composerChannel()); showToast(`@${b.dataset.kitchenReset} will start a fresh session`, 'success'); openKitchenInspector(b.dataset.kitchenReset); }),
    '[data-kitchen-stop]': (b) => withToast(async () => { await interruptManagedAgent(b.dataset.kitchenStop); showToast(`Interrupting @${b.dataset.kitchenStop}…`, 'info'); }),
    '[data-enable-user-mcp]': (b) => withBtnBusy(b, async () => { const aid = b.dataset.enableUserMcp; await patchManagedAgent(aid, { inheritUserMcp: true }); showToast(`@${aid} now loads your own MCP servers too`, 'success', 2600); await openKitchenInspector(aid); }),
    '[data-inspector-retry-run]': (b) => withBtnBusy(b, async () => { await retryFailedRun(b.dataset.inspectorRetryRun); if (state.inspectedAgentId) openKitchenInspector(state.inspectedAgentId); }),
    '[data-view-run-diff]': async (b) => {
      const id = b.dataset.viewRunDiff;
      if (state.inspectedData.diffRunId === id) { state.inspectedData.diffRunId = state.inspectedData.diff = null; return renderKitchenInspectorUI(); }
      await withToast(async () => {
        const res = await api(`/api/runner/runs/${encodeURIComponent(id)}/diff`);
        state.inspectedData.diffRunId = id;
        state.inspectedData.diff = res.diff || { files: [], added: 0, deleted: 0, patch: '' };
        renderKitchenInspectorUI();
      });
    },
    '[data-revert-blocked]': (b) => showToast(b.dataset.revertBlocked, 'info', 6000),
    '[data-revert-run-diff]': (b) => {
      const keepsNew = state.inspectedData.diff?.files?.some((f) => f.untracked) ? ' New files stay.' : '';
      if (!window.confirm(`Undo what changed in these files while this run was working?${keepsNew} If the same lines were changed again since, nothing is undone.`)) return;
      return withBtnBusy(b, async () => {
        const res = await postJson(`/api/runner/runs/${encodeURIComponent(b.dataset.revertRunDiff)}/revert`, { confirm: true });
        if (res.diff) state.inspectedData.diff = res.diff;
        showToast('Undid the changes in this diff', 'success', 2600);
        renderKitchenInspectorUI();
      });
    },
    '[data-view-run-output]': async (b) => {
      const id = b.dataset.viewRunOutput;
      if (state.inspectedData.outputRunId === id) { state.inspectedData.outputRunId = state.inspectedData.output = null; return renderKitchenInspectorUI(); }
      await withToast(async () => {
        const res = await api(`/api/runner/runs/${encodeURIComponent(id)}/output`);
        state.inspectedData.outputRunId = id;
        state.inspectedData.output = res.output || { chunks: [], truncated: false };
        renderKitchenInspectorUI();
      });
    },
    '[data-jump-seq]': (b) => { switchView('chat'); jumpToMessage(Number(b.dataset.jumpSeq)); },
    '[data-delete-rule]': (b) => withToast(async () => {
      const id = b.dataset.deleteRule;
      await delJson(`/api/runner/rules/${encodeURIComponent(id)}`);
      state.inspectedData.rules = (state.inspectedData.rules || []).filter((r) => r.id !== id);
      showToast('Approval rule revoked', 'info', 2200);
      renderKitchenInspectorUI();
    }),
    '[data-board-claim-status]': (b) => withToast(async () => {
      await postJson('/api/claims/release', { scope_key: b.dataset.key, status: b.dataset.boardClaimStatus });
      showToast(`Scope marked ${b.dataset.boardClaimStatus}`, 'success');
      if (state.inspectedAgentId) openKitchenInspector(state.inspectedAgentId);
    }),
  });
  on('kitchenBody', 'submit', async (e) => {
    const form = e.target.closest('[data-kitchen-mem-form]');
    if (!form) return;
    e.preventDefault();
    const id = form.dataset.kitchenMemForm;
    const input = form.querySelector('input[name="note"]');
    const content = input?.value?.trim();
    if (!content) return;
    await withToast(async () => {
      await postJson(`/api/runner/agents/${encodeURIComponent(id)}/memory`, { content, scope: 'private' });
      input.value = '';
      showToast(`Saved note for @${id}`, 'success');
      openKitchenInspector(id);
    });
  });

  // Command Board interactions
  delegate('viewBoard', {
    '[data-board-pause]': () => withToast(async () => { await togglePauseRunners(true); showToast('All agents paused. Queued messages are kept.', 'info'); renderBoard(); }),
    '[data-board-resume]': () => withToast(async () => { await togglePauseRunners(false); showToast('Agents resumed', 'success'); renderBoard(); }),
    '[data-open-agents]': () => openAgentsModal(),
    '[data-inspect-agent]': (b) => openKitchenInspector(b.dataset.inspectAgent),
    '[data-board-jump-approval]': (b) => jumpToApprovalById(b.dataset.boardJumpApproval),
    '[data-kitchen-stop]': (b) => withToast(async () => { await interruptManagedAgent(b.dataset.kitchenStop); showToast(`Interrupting @${b.dataset.kitchenStop}…`, 'info'); }),
    '[data-board-ping]': (b) => { switchView('chat'); appendParticipantMention(b.dataset.boardPing); },
    '[data-board-go-chat]': (b) => selectChannel(b.dataset.boardGoChat),
    '[data-board-jump-msg]': async (b) => {
      const ch = b.dataset.boardCh, seq = Number(b.dataset.boardJumpMsg);
      if (ch && (ch !== state.channel || state.chatNeedsRefresh)) {
        await selectChannel(ch);
        if (state.channel !== ch || state.view !== 'chat') return;
      } else switchView('chat');
      jumpToMessage(seq);
    },
    '[data-board-ack], [data-board-done]': (action) => withBtnBusy(action, async () => {
      const seq = Number(action.dataset.boardDone || action.dataset.boardAck);
      const reaction = action.dataset.boardDone ? 'done' : 'ack';
      const workspace = state.workspaceId;
      const prev = state.boardMessages.find((m) => m.seq === seq);
      const result = await postJson(`/api/messages/${seq}/reactions`, { agent: state.currentSender, reaction, add_only: true });
      if (workspace !== state.workspaceId) return;
      showToast(reaction === 'done' ? `Marked handoff #${seq} done` : `Acknowledged #${seq}`, 'success', 1800);
      if (prev && state.boardMessages.find((m) => m.seq === seq) !== prev) return;
      if (result.message?.seq === seq) {
        const bi = state.boardMessages.findIndex((m) => m.seq === seq);
        if (bi !== -1) state.boardMessages[bi] = result.message;
        const ci = state.messages.findIndex((m) => m.seq === seq);
        if (ci !== -1) { state.messages[ci] = result.message; renderMessages({ stickToBottom: false }); }
        renderBoard();
      } else await loadBoardData();
    }),
    '[data-board-claim-status]': (b) => withToast(async () => {
      await postJson('/api/claims/release', { scope_key: b.dataset.key, status: b.dataset.boardClaimStatus });
      showToast(`Scope marked ${b.dataset.boardClaimStatus}`, 'success');
      await Promise.all([loadBoardData(), loadOverview()]);
    }),
    '[data-board-toggle-job-form]': (b) => { state.boardJobFormOpen = b.dataset.boardToggleJobForm === '1'; renderBoard(); },
    '[data-job-logs]': async (b) => {
      const jid = b.dataset.jobLogs;
      if (state.boardJobLogsId === jid) { state.boardJobLogsId = state.boardJobLogs = null; return renderBoard(); }
      await withToast(async () => {
        const data = await api(`/api/runner/jobs/${encodeURIComponent(jid)}/logs`);
        state.boardJobLogsId = jid; state.boardJobLogs = data.logs || []; renderBoard();
      });
    },
    '[data-job-action]': (b) => withToast(async () => {
      const { jobAction: act, jobId: jid } = b.dataset;
      if (act === 'delete') {
        await delJson(`/api/runner/jobs/${encodeURIComponent(jid)}`);
        if (state.boardJobLogsId === jid) state.boardJobLogsId = state.boardJobLogs = null;
        showToast('Background job deleted', 'info');
      } else {
        await postJson(`/api/runner/jobs/${encodeURIComponent(jid)}/${encodeURIComponent(act)}`, {});
        showToast(`Job ${act} requested`, 'success');
      }
      await loadBoardData();
    }),
    '[data-board-action]': (b) => {
      const act = b.dataset.boardAction;
      if (act === 'claim') { switchView('claims'); setHidden('newClaimForm', false); $('claimTargetInput').focus(); }
      else if (act === 'memory') openMemoryDialog();
      else if (act === 'refresh') loadBoardData();
    },
  });
  on('viewBoard', 'submit', async (e) => {
    const form = e.target.closest('#boardJobForm');
    if (!form) return;
    e.preventDefault();
    const fd = new FormData(form);
    const argsRaw = String(fd.get('args') || '').trim();
    await withToast(async () => {
      await postJson('/api/runner/jobs', {
        name: String(fd.get('name') || '').trim(), command: String(fd.get('command') || '').trim(),
        args: argsRaw ? argsRaw.split(/\s+/) : [], cwd: String(fd.get('cwd') || '').trim(),
        restart_policy: String(fd.get('restart_policy') || 'on-failure'), interval_sec: Number(fd.get('interval_sec') || 0),
        auto_start: form.querySelector('[name="auto_start"]')?.checked === true,
        start: form.querySelector('[name="start"]')?.checked === true,
      });
      state.boardJobFormOpen = false;
      showToast('Background job created', 'success');
      await loadBoardData();
    });
  });

  // Notify bar & composer options
  on('composerWrap', 'mousedown', (e) => {
    if (e.button === 0 && document.activeElement === $('msgInput') && e.target.closest('#notifyBar button, .composer-editor-shell button') && window.matchMedia('(max-width: 780px) and (max-height: 440px)').matches) e.preventDefault();
  });
  const notifyBarActions = (boxId, refresh) => ({
    '[data-resume-agents]': () => withToast(async () => { await togglePauseRunners(false); showToast('Agents resumed', 'success'); await loadChannelMembers(); refresh(); $(boxId)?.focus(); }),
    '[data-add-agent]': async (b) => { await setChannelMember(b.dataset.addAgent, 'add', b.dataset.addChannel || composerChannel(), { triggerBtn: b }); refresh(); $(boxId)?.focus(); },
    '[data-open-room-roster]': (b) => openRoomRoster({ expandAdd: b.dataset.openRoomRoster === 'add' }),
    '[data-fix-token]': (b) => {
      const box = $(boxId), tok = b.dataset.fixToken, idx = box.value.toLowerCase().indexOf(tok.toLowerCase());
      if (idx >= 0) box.value = (box.value.slice(0, idx) + b.dataset.fixTo + box.value.slice(idx + tok.length)).replace(/ {2,}/g, ' ');
      box.focus();
      refresh();
    },
  });
  delegate('notifyBar', {
    ...notifyBarActions('msgInput', updateNotifyBar),
    '[data-insert-mention]': (b) => appendParticipantMention(b.dataset.insertMention),
    '[data-toggle-notify-list]': (b) => b.setAttribute('aria-expanded', String(b.getAttribute('aria-expanded') !== 'true')),
    '[data-toggle-blind-compose]': () => { state.blindCompose = !state.blindCompose; persistCurrentDraft(); updateNotifyBar(); $('msgInput')?.focus(); },
    '[data-quota-handoff]': (b) => openHandoffDialog({ channel: composerChannel(), from_agent: b.dataset.quotaHandoff || '' }),
  });
  delegate('threadNotifyBar', {
    ...notifyBarActions('threadReplyInput', updateThreadNotifyBar),
    '[data-insert-mention]': (b) => appendMentionToBox('threadReplyInput', b.dataset.insertMention, 6, updateThreadNotifyBar),
    '[data-open-room-roster]': async (b) => {
      const room = state.threadData.root.channel;
      if (room !== composerChannel()) {
        await selectChannel(room);
        await loadChannelMembers();
        if (room !== composerChannel()) return;
      }
      openRoomRoster({ expandAdd: b.dataset.openRoomRoster === 'add' });
    },
  });
  onClick('composerOptionsBtn', () => setComposerOptionsOpen($('composerOptions').classList.contains('hidden')));

  // Roster & participants
  on('autoWakeMasterToggle', 'change', (e) => updateAutoWakeConfig({ enabled: Boolean(e.target.checked) }));
  on('roomRestrictedToggle', 'change', (e) => setChannelRestrictedPolicy(Boolean(e.target.checked), composerChannel()));
  on('roomAutoNotifyToggle', 'change', (e) => setChannelAutoNotify(Boolean(e.target.checked), composerChannel()));
  onClick('rosterOnlyOnlineBtn', (e) => setChannelOnlyOnline(composerChannel(), { triggerBtn: e.currentTarget }));
  onClick('roomAddAiBtn', () => {
    if ($('rosterSearch').value) { $('rosterSearch').value = ''; renderRoster(); }
    const details = $('rosterAddSection');
    if (details) {
      state.rosterAddSectionOpen = true; details.open = true;
      details.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      details.querySelector('[data-add-agent]')?.focus({ preventScroll: true });
      return;
    }
    openAgentsModal();
  });
  on('rosterSearch', 'input', () => { renderRoster(); $('rosterList').scrollTop = 0; });
  on('rosterSearch', 'keydown', (e) => { if (e.key === 'Escape' && e.target.value && !e.isComposing) { e.preventDefault(); e.stopPropagation(); e.target.value = ''; renderRoster(); } });
  const rosterMenu = createActionMenu();
  const rosterRoutes = {
    '[data-person-menu]': (b) => {
      const id = b.dataset.personMenu;
      const ch = composerChannel();
      const buckets = computeRoomRosterBuckets(state.agents, managedAgentStates(), state.publicConfig.defaultHuman, {
        reachability: state.reachability, channel: ch, channelRoster: activeChannelRoster(ch),
      });
      const entry = [...buckets.inRoomAgents, ...buckets.inRoomClis, ...buckets.notInRoomAgents, ...buckets.notInRoomClis].find((r) => (r.agent || r.reach).id === id);
      if (!entry) return;
      rosterMenu.el.innerHTML = renderRosterMenu(entry, {
        roomLabel: buckets.roomScoped ? channelLabel(ch) : '', autoWakeOff: state.reachability?.auto_wake_enabled === false, uiMode: state.uiMode,
      });
      rosterMenu.open(b, `Actions for @${id}`, { alignEnd: true });
    },
    '[data-manage-invites]': () => openSettingsDialog('connections'),
    '[data-config-agent]': (b) => openAgentsModal(b.dataset.configAgent),
    '[data-set-autowake]': async (b) => {
      const id = b.dataset.setAutowake, on = b.dataset.on === '1';
      if (await updateAutoWakeConfig({ per_agent: { ...(state.autoWakePerAgent || {}), [id]: on } })) {
        showToast(on ? `@${id} wakes when it is @mentioned` : `@${id} no longer wakes on @mention`, 'info', 2600);
      }
    },
    '#rosterAddSection > summary': () => { const d = $('rosterAddSection'); if (d) { state.rosterAddSectionOpen = !d.open; resetHtmlCache('rosterList'); } },
    '#rosterOfflineSection > summary': () => { const d = $('rosterOfflineSection'); if (d) { state.rosterOfflineSectionOpen = !d.open; resetHtmlCache('rosterList'); } },
    '[data-kick-offline]': (b) => kickOfflineChannelMembers(composerChannel(), { triggerBtn: b }),
    '[data-cleanup-ghosts]': async (b) => {
      const managedMap = managedAgentStates(), defaultHuman = state.publicConfig.defaultHuman || 'human';
      const reachById = new Map((state.reachability?.agents || []).filter((r) => r?.id).map((r) => [String(r.id).toLowerCase(), r]));
      const ghosts = state.agents.filter((a) => {
        if (!a || a.id === defaultHuman || a.id === 'system' || a.metadata?.managed || managedMap[a.id] || a.metadata?.removed_at || a.metadata?.retired_at) return false;
        const r = reachById.get(String(a.id).toLowerCase());
        return (!r || (r.state !== 'listening' && r.state !== 'push')) && (!a.status || a.status === 'offline');
      });
      if (!ghosts.length) return showToast('No offline agents to remove.', 'info', 2200);
      const names = ghosts.slice(0, 6).map((a) => `@${a.id}`).join(', ') + (ghosts.length > 6 ? ` +${ghosts.length - 6} more` : '');
      if (!window.confirm(`Remove ${plural(ghosts.length, 'offline agent')} from Agent Hub? ${names}\n\nYou can restore them from “You and retired agents”.`)) return;
      await withBtnBusy(b, async () => {
        for (const g of ghosts) await delJson(`/api/agents/${encodeURIComponent(g.id)}`);
        await loadOverview();
        await loadReachability().catch(() => {});
        showToast(`Removed ${plural(ghosts.length, 'offline agent')} from Agent Hub`, 'success', 2800);
      });
    },
    '[data-kick-agent]': (b) => setChannelMember(b.dataset.kickAgent, 'kick', composerChannel(), { triggerBtn: b }),
    '[data-add-agent]': (b) => setChannelMember(b.dataset.addAgent, 'add', composerChannel(), { triggerBtn: b }),
    '[data-delete-runner]': (b) => armDestructiveButton(b) && deleteManagedRunner(b.dataset.deleteRunner, { triggerBtn: b }),
    '[data-wake-agent]': (b) => wakeAgentNow(b.dataset.wakeAgent, { channel: composerChannel(), triggerBtn: b }),
    '[data-roster-action]': (b) => { closeMobileDrawers(); if (b.dataset.rosterAction === 'connect') openConnectDialog(); else if (b.dataset.rosterAction === 'agents') openAgentsModal(); },
    '[data-inspect-agent]': (b) => openKitchenInspector(b.dataset.inspectAgent),
    '[data-remove-agent]': (b) => armDestructiveButton(b) && withToast(() => removeExternalAgent(b.dataset.removeAgent, null)),
    '[data-restore-agent]': (b) => withToast(() => restoreExternalAgent(b.dataset.restoreAgent, null)),
    '[data-insert-mention]': (b) => appendParticipantMention(b.dataset.insertMention),
  };
  delegate('rosterList', rosterRoutes);
  delegate(rosterMenu.el, rosterRoutes);
  on('roomParticipants', 'click', (e) => {
    const openBtn = e.target.closest('[data-open-room-roster]');
    if (openBtn) return openRoomRoster({ expandOffline: openBtn.dataset.openRoomRoster === 'offline', expandAdd: openBtn.dataset.openRoomRoster === 'add' });
    mentionParticipant(e);
  });

  // Composer keydown
  on('msgInput', 'keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape' && fileSearchTimer && !state.popupMode) { e.preventDefault(); return hideMentionPopup(); }
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) && (state.popupMode || fileSearchTimer)) hideMentionPopup();
    const combinedMentions = [
      ...(state.mentionMatches || []).map((m) => ({ kind: 'agent', value: m.id })),
      ...(state.fileMentionMatches || []).map((f) => ({ kind: 'file', value: typeof f === 'string' ? f : f.path })),
    ];
    const activeList = state.popupMode === 'slash' ? state.slashMatches : combinedMentions;
    if (!$('mentionPopup').classList.contains('hidden') && activeList.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        state.mentionIdx = (state.mentionIdx + (e.key === 'ArrowDown' ? 1 : -1) + activeList.length) % activeList.length;
        return selectPopupOption();
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        if (state.popupMode === 'slash') {
          const picked = state.slashMatches[state.mentionIdx];
          if (e.key === 'Enter' && picked?.zeroArg) { $('msgInput').value = picked.title; hideMentionPopup(); return sendCurrentMessage(); }
          insertSlashCompletion(picked.insert);
        } else {
          const picked = combinedMentions[state.mentionIdx];
          if (picked?.kind === 'file') insertFileCompletion(picked.value);
          else if (picked) insertMentionCompletion(picked.value);
        }
        return;
      }
      if (e.key === 'Escape') { e.preventDefault(); return hideMentionPopup(); }
    }
    if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && state.uiMode !== 'simple' && !isTeammateSession() && !$('msgInput').value.trim() && $('mentionPopup').classList.contains('hidden')) {
      const chef = resolveActiveChef('', { selectedChefId: state.selectedChefId, managedAgents: runnerSnapshot().agents });
      if (chef) {
        e.preventDefault();
        const next = togglePlanMode(chef.config.id, composerChannel());
        showToast(next ? 'Plan mode (read-only)' : 'Build mode', 'info', 1600);
        return repaintKitchenBar();
      }
    }
    if (e.key === 'ArrowUp' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !$('msgInput').value && $('mentionPopup').classList.contains('hidden')) {
      const lastSeq = findLastEditableSeq(state.messages, state.currentSender || state.publicConfig.defaultHuman);
      if (lastSeq != null) {
        e.preventDefault();
        if (state.editingSeq != null) endEdit();
        Object.assign(state, { editingSeq: lastSeq, editingIn: 'messageList' });
        renderMessages({ stickToBottom: false });
        const ta = $('messageList').querySelector(`[data-edit-textarea="${lastSeq}"]`);
        if (ta) { ta.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
        return;
      }
    }
    if (isSendKey(e)) { e.preventDefault(); sendCurrentMessage(); }
  });

  // Claims & Worktrees CRUD + Kanban DnD
  on('claimStatusFilter', 'change', loadClaims);
  on('claimProjectFilter', 'change', loadClaims);
  onClick('claimViewListBtn', () => setClaimsViewMode('list'));
  onClick('claimViewKanbanBtn', () => setClaimsViewMode('kanban'));
  onClick('claimViewWorktreesBtn', () => setClaimsViewMode('worktrees'));
  onClick('refreshWorktreesBtn', () => loadWorktrees());
  onClick('toggleWorktreeFormBtn', () => { $('newWorktreeForm')?.classList.toggle('hidden'); if (!$('newWorktreeForm')?.classList.contains('hidden')) $('wtAgentInput')?.focus(); });
  onClick('cancelWorktreeFormBtn', () => setHidden('newWorktreeForm', true));
  on('newWorktreeForm', 'submit', async (e) => {
    e.preventDefault();
    const agent = ($('wtAgentInput')?.value || '').trim().replace(/^@/, ''), slug = ($('wtSlugInput')?.value || '').trim(), base_branch = ($('wtBaseBranchInput')?.value || '').trim();
    if (!agent || !slug) return;
    await withBtnBusy($('wtSubmitBtn'), async () => {
      await postJson('/api/worktrees', { agent, slug, ...(base_branch ? { base_branch } : {}), workspace_id: state.workspaceId || 'default' });
      $('newWorktreeForm').reset();
      setHidden('newWorktreeForm', true);
      state.worktreeConflict = null;
      showToast(`Worktree created for @${agent} (${slug})`, 'success');
      await loadWorktrees();
    });
  });
  onClick('toggleClaimFormBtn', () => {
    $('newClaimForm').classList.toggle('hidden');
    setHidden('claimConflictBanner', true);
    if (!$('newClaimForm').classList.contains('hidden')) $('claimTargetInput').focus();
  });
  onClick('cancelClaimFormBtn', () => { setHidden('newClaimForm', true); setHidden('claimConflictBanner', true); });
  async function submitClaim(force = false) {
    const target = $('claimTargetInput').value.trim();
    if (!target) return;
    const ttlRaw = $('claimTtlInput').value.trim();
    const csv = (id) => ($(id)?.value || '').split(',').map((s) => s.trim()).filter(Boolean);
    const res = await api('/api/claims', {
      method: 'POST', allowConflict: true,
      body: JSON.stringify({
        project: $('claimProjectInput').value.trim(),
        workspace_id: state.workspaceId || 'default',
        target,
        owner: $('claimOwnerSelect').value,
        summary: $('claimSummaryInput').value.trim(),
        ttl_minutes: ttlRaw ? Number(ttlRaw) : null,
        paths: csv('claimPathsInput'),
        depends_on: csv('claimDependsInput'),
        force,
      }),
    });
    if (res.status === 409 && res.data?.conflict) {
      const overlaps = res.data.overlapping_paths?.length ? ` (overlap: ${res.data.overlapping_paths.join(', ')})` : '';
      setText('claimConflictText', `${res.data.message || 'Scope is already claimed by another agent.'}${overlaps}`);
      return setHidden('claimConflictBanner', false);
    }
    for (const id of ['claimTargetInput', 'claimSummaryInput', 'claimTtlInput', 'claimPathsInput', 'claimDependsInput']) if ($(id)) $(id).value = '';
    setHidden('claimConflictBanner', true);
    setHidden('newClaimForm', true);
    showToast('Scope claimed', 'success');
    await Promise.all([loadClaims(), loadOverview()]);
  }
  on('newClaimForm', 'submit', (e) => { e.preventDefault(); withToast(() => submitClaim(false)); });
  onClick('forceClaimBtn', () => withToast(() => submitClaim(true)));
  const claimMenu = createActionMenu();
  const claimRoutes = {
    '[data-run-claim-worktree]': (b) => handleRunClaimWorktree(b.dataset.runClaimWorktree),
    '[data-renew-claim]': (b) => renewClaimLease(b.dataset.renewClaim, b),
    '[data-claim-status]': (b) => moveClaimStatus(b.dataset.key, b.dataset.claimStatus),
    '[data-delete-claim]': (b) => armDestructiveButton(b) && withToast(async () => { await delJson(`/api/claims/${b.dataset.deleteClaim}`); showToast('Scope deleted', 'info'); await Promise.all([loadClaims(), loadOverview()]); }),
  };
  delegate(claimMenu.el, claimRoutes);
  delegate('claimsList', {
    ...claimRoutes,
    '[data-claim-menu]': (b) => {
      const claim = state.claims.find((c) => String(c.id) === b.dataset.claimMenu);
      if (!claim) return;
      claimMenu.el.innerHTML = renderClaimMenu(claim, { ...viewerRights(), board: state.claimsViewMode === 'kanban' });
      claimMenu.open(b, `Actions for ${claim.target}`, { alignEnd: true });
    },
    '[data-empty-action="claim-scope"]': () => { setHidden('newClaimForm', false); setHidden('claimConflictBanner', true); $('claimTargetInput').focus(); },
    '[data-empty-action="edit-workspace"]': () => openWorkspaceDialog('edit'),
    '[data-empty-action="new-worktree"]': () => { setHidden('newWorktreeForm', false); $('wtAgentInput')?.focus(); },
    '[data-copy-text]': (b) => copyToClipboard(b.dataset.copyText, `Copied ${b.dataset.copyText}`),
    '[data-wt-diff]': async (b) => {
      const id = b.dataset.wtDiff;
      if (state.selectedWorktreeDiffId === id) { state.selectedWorktreeDiffId = state.selectedWorktreeDiff = null; return renderClaims(); }
      await withBtnBusy(b, async () => {
        state.selectedWorktreeDiff = await api(`/api/worktrees/${encodeURIComponent(id)}/diff?workspace_id=${wsEnc()}`);
        state.selectedWorktreeDiffId = id;
        renderClaims();
      });
    },
    '[data-wt-merge]': (b) => withBtnBusy(b, async () => {
      const id = b.dataset.wtMerge, diffOpen = () => state.selectedWorktreeDiffId === id;
      const problem = await mergeWorktree(id, diffOpen() ? state.selectedWorktreeDiff.worktree : state.worktrees.find((w) => w.id === id));
      state.worktreeConflict = problem ? { id, message: problem } : null;
      if (problem) showToast(problem, 'error', 5500);
      if (problem && diffOpen()) {
        const diff = await api(`/api/worktrees/${encodeURIComponent(id)}/diff?workspace_id=${wsEnc()}`).catch(() => null);
        if (diff && diffOpen()) state.selectedWorktreeDiff = diff;
      }
      await loadWorktrees();
    }),
    '[data-wt-remove]': async (b) => {
      if (!armDestructiveButton(b)) return;
      const id = b.dataset.wtRemove, wsQs = wsEnc();
      const clearWt = async (force) => {
        await delJson(`/api/worktrees/${encodeURIComponent(id)}?workspace_id=${wsQs}&force=${force}`);
        if (state.selectedWorktreeDiffId === id) state.selectedWorktreeDiffId = state.selectedWorktreeDiff = null;
        if (state.worktreeConflict?.id === id) state.worktreeConflict = null;
        showToast(`Worktree "${id}" ${force ? 'force-' : ''}removed`, 'info', 2500);
        await loadWorktrees();
      };
      try { await clearWt(false); } catch (err) {
        if ((err.status === 409 || /dirty|unmerged|modified/i.test(err.message || '')) && window.confirm(`${err.message}\n\nForce-remove worktree "${id}" and discard uncommitted changes?`)) {
          await withToast(() => clearWt(true));
        } else showToast(err.message, 'error');
      }
    },
    '[data-expand-released]': () => { state.kanbanReleasedExpanded = !state.kanbanReleasedExpanded; renderClaims(); },
    '[data-open-wt-diff]': (b) => showGitChanges(b.dataset.openWtDiff),
  });

  const KANBAN_ORDER = ['active', 'blocked', 'done', 'released'];
  const clearKanbanDrops = () => $('claimsList')?.querySelectorAll('.kanban-col.is-drop-target').forEach((c) => c.classList.remove('is-drop-target'));
  on('claimsList', 'dragstart', (e) => {
    const card = e.target.closest?.('.kanban-card[data-scope-key]');
    if (!card) return;
    state.draggingScopeKey = card.dataset.scopeKey;
    card.classList.add('is-dragging');
    if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', state.draggingScopeKey); } catch { /* ignore */ } }
  });
  on('claimsList', 'dragend', () => { state.draggingScopeKey = null; $('claimsList')?.querySelectorAll('.kanban-card.is-dragging').forEach((c) => c.classList.remove('is-dragging')); clearKanbanDrops(); });
  on('claimsList', 'dragover', (e) => {
    if (!state.draggingScopeKey) return;
    const col = e.target.closest?.('.kanban-col[data-kanban-col]');
    if (!col) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    if (!col.classList.contains('is-drop-target')) { clearKanbanDrops(); col.classList.add('is-drop-target'); }
  });
  on('claimsList', 'dragleave', (e) => { const col = e.target.closest?.('.kanban-col[data-kanban-col]'); if (col && !col.contains(e.relatedTarget)) col.classList.remove('is-drop-target'); });
  on('claimsList', 'drop', async (e) => {
    const col = e.target.closest?.('.kanban-col[data-kanban-col]');
    clearKanbanDrops();
    const key = state.draggingScopeKey || e.dataTransfer?.getData('text/plain') || '';
    state.draggingScopeKey = null;
    if (col && key) { e.preventDefault(); await moveClaimStatus(key, col.dataset.kanbanCol); }
  });
  on('claimsList', 'keydown', async (e) => {
    if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    const card = e.target.closest?.('.kanban-card[data-scope-key]');
    if (!card) return;
    e.preventDefault();
    const curIdx = KANBAN_ORDER.indexOf(card.dataset.claimCurrentStatus || 'active');
    const nextIdx = e.key === 'ArrowRight' ? Math.min(KANBAN_ORDER.length - 1, curIdx + 1) : Math.max(0, curIdx - 1);
    if (nextIdx === curIdx || nextIdx < 0) return;
    const key = card.dataset.scopeKey;
    await moveClaimStatus(key, KANBAN_ORDER[nextIdx]);
    $('claimsList')?.querySelector(`.kanban-card[data-scope-key="${CSS.escape(key)}"]`)?.focus();
  });

  // Ledger / Findings / Memory / Secrets
  delegate('viewFindings', { '[data-ledger-tab]': (b) => setLedgerTab(b.dataset.ledgerTab) });
  onClick('ledgerAddMemoryBtn', () => openMemoryDialog());
  onClick('ledgerAddSecretBtn', () => {
    const form = $('newSecretForm');
    if (!form) return;
    const show = form.classList.contains('hidden');
    form.reset();
    if (show && $('secretNameInput')) $('secretNameInput').readOnly = false;
    form.classList.toggle('hidden', !show);
    if (show) $('secretNameInput')?.focus();
  });
  onClick('cancelSecretFormBtn', () => { $('newSecretForm')?.reset(); setHidden('newSecretForm', true); });
  on('newSecretForm', 'submit', async (e) => {
    e.preventDefault();
    const name = ($('secretNameInput')?.value || '').trim(), value = $('secretValueInput')?.value || '';
    if (!name || !value) return;
    await withBtnBusy($('secretSubmitBtn'), async () => {
      await postJson('/api/secrets', {
        name, value, description: ($('secretDescInput')?.value || '').trim(),
        allowed_agents: ($('secretAllowedInput')?.value || '').split(',').map((s) => s.trim().replace(/^@/, '').toLowerCase()).filter(Boolean),
      });
      $('newSecretForm').reset();
      setHidden('newSecretForm', true);
      clearRevealedSecrets(name);
      showToast(`Secret "${name}" saved in OS Keychain`, 'success');
      await loadLedgerSecrets();
      loadAboutInfo().catch(() => {});
    });
  });
  for (const id of ['findingProjectFilter', 'findingKindFilter', 'findingStatusFilter', 'findingSeverityFilter']) on(id, 'change', loadFindings);
  onClick('toggleFindingFormBtn', () => {
    const show = $('newFindingForm').classList.contains('hidden');
    resetFindingForm();
    setHidden('newFindingForm', !show);
    if (show) $('findingTitleInput').focus();
  });
  onClick('cancelFindingFormBtn', () => { resetFindingForm(); setHidden('newFindingForm', true); });
  on('newFindingForm', 'submit', async (e) => {
    e.preventDefault();
    const editId = $('findingEditIdInput')?.value?.trim() || '';
    const payload = {
      title: $('findingTitleInput').value.trim(), project: $('findingProjectInput').value.trim() || 'general', workspace_id: state.workspaceId || 'default',
      ext_id: $('findingExtIdInput').value.trim(), kind: $('findingKindInput').value, severity: $('findingSeverityInput').value,
      status: $('findingStatusInput').value, owner: $('findingOwnerSelect').value, summary: $('findingSummaryInput').value.trim(),
      references: $('findingRefsInput').value.trim(), tags: $('findingTagsInput').value.split(',').map((s) => s.trim()).filter(Boolean), notes: $('findingNotesInput').value.trim(),
    };
    await withToast(async () => {
      if (editId) await patchJson(`/api/findings/${encodeURIComponent(editId)}`, payload);
      else await postJson('/api/findings', payload);
      showToast(editId ? 'Ledger entry updated' : 'Ledger entry saved', 'success');
      resetFindingForm();
      setHidden('newFindingForm', true);
      await loadFindings();
    });
  });
  on('findingsList', 'change', async (e) => {
    const sel = e.target.closest('[data-finding-status-select]');
    if (!sel) return;
    await withToast(async () => {
      await patchJson(`/api/findings/${sel.dataset.findingStatusSelect}`, { status: sel.value });
      showToast(`Status updated to ${sel.value}`, 'success', 2000);
      await loadFindings();
    });
  });
  delegate('findingsList', {
    '[data-empty-action]': (b) => {
      const act = b.dataset.emptyAction;
      if (act === 'log-finding') { resetFindingForm(); setHidden('newFindingForm', false); $('findingTitleInput').focus(); }
      else if (act === 'add-memory') openMemoryDialog();
      else if (act === 'add-secret') { $('newSecretForm')?.reset(); setHidden('newSecretForm', false); $('secretNameInput')?.focus(); }
      else if (act === 'handoff-playbook') launchPlaybook('parallel-feature-split');
    },
    '[data-reveal-secret]': (b) => withBtnBusy(b, async () => {
      const name = b.dataset.revealSecret;
      const res = await postJson(`/api/secrets/${encodeURIComponent(name)}/reveal`, {});
      clearRevealedSecrets(name);
      const timerId = setTimeout(() => { clearRevealedSecrets(name); if (state.view === 'findings' && state.ledgerTab === 'secrets') renderFindings(); }, 15000);
      state.revealedSecrets.set(name, { value: String(res?.value ?? ''), timerId });
      renderFindings();
    }),
    '[data-hide-secret]': (b) => { clearRevealedSecrets(b.dataset.hideSecret); renderFindings(); },
    '[data-copy-secret]': async (b) => {
      const name = b.dataset.copySecret, existing = state.revealedSecrets.get(name);
      if (typeof existing?.value === 'string') return copyToClipboard(existing.value, `Copied secret "${name}"`);
      await withBtnBusy(b, async () => {
        const res = await postJson(`/api/secrets/${encodeURIComponent(name)}/reveal`, {});
        await copyToClipboard(String(res?.value ?? ''), `Copied secret "${name}"`);
      });
    },
    '[data-edit-secret]': (b) => {
      const sec = state.ledgerSecrets.find((s) => s.name === b.dataset.editSecret);
      if (!sec) return;
      $('secretNameInput').value = sec.name || '';
      $('secretValueInput').value = '';
      $('secretDescInput').value = sec.description || '';
      $('secretAllowedInput').value = (sec.allowed_agents || []).filter((a) => a && a !== '*').join(', ');
      setHidden('newSecretForm', false);
      $('newSecretForm')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      $('secretValueInput')?.focus();
    },
    '[data-delete-secret]': (b) => armDestructiveButton(b) && withToast(async () => {
      const name = b.dataset.deleteSecret;
      await delJson(`/api/secrets/${encodeURIComponent(name)}`);
      clearRevealedSecrets(name);
      showToast(`Secret "${name}" deleted`, 'info');
      await loadLedgerSecrets();
      loadAboutInfo().catch(() => {});
    }),
    '[data-jump-seq]': (b) => jumpToMessageInChannel(Number(b.dataset.jumpSeq), b.dataset.jumpCh || null),
    '[data-ledger-archive-mem]': (b) => withToast(async () => {
      const next = b.dataset.archived !== '1';
      await postJson(`/api/memory/${b.dataset.ledgerArchiveMem}/archive`, { archived: next });
      showToast(next ? 'Memory archived' : 'Memory restored', 'info', 2000);
      await loadLedgerMemory();
    }),
    '[data-ledger-del-mem]': (b) => armDestructiveButton(b) && withToast(async () => {
      await delJson(`/api/memory/${b.dataset.ledgerDelMem}`);
      showToast('Memory note deleted', 'info', 2000);
      await loadLedgerMemory();
    }),
    '[data-copy-text]': (b) => copyToClipboard(b.dataset.copyText, `Copied ${b.dataset.copyText}`),
    '[data-edit-finding]': (b) => openEditFindingForm(Number(b.dataset.editFinding)),
    '[data-delete-finding]': (b) => armDestructiveButton(b) && withToast(async () => { await delJson(`/api/findings/${b.dataset.deleteFinding}`); showToast('Entry deleted', 'info'); await loadFindings(); }),
  });

  // Agent registration & bus sync
  onClick('toggleAgentFormBtn', () => { $('agentForm').classList.toggle('hidden'); if (!$('agentForm').classList.contains('hidden')) $('agentIdInput').focus(); });
  onClick('cancelAgentFormBtn', () => setHidden('agentForm', true));
  on('agentForm', 'submit', async (e) => {
    e.preventDefault();
    await withToast(async () => {
      await postJson('/api/agents', {
        agent: $('agentIdInput').value.trim(), display_name: $('agentNameInput').value.trim() || undefined,
        model: $('agentModelInput').value.trim() || undefined, status: $('agentStatusInput').value, focus: $('agentFocusInput').value.trim(),
      });
      $('agentForm').reset();
      setHidden('agentForm', true);
      showToast('Agent updated', 'success');
      await loadOverview();
    });
  });
  onClick('syncBtn', () => withToast(async () => {
    const res = await postJson('/api/bridge/sync', {});
    showToast(`Bus sync complete (${res.imported} imported)`, 'success');
    await Promise.all([loadOverview(), loadMessages()]);
  }));

  // Connect Apps Dialog
  onClick('connectAppsBtn', openConnectDialog);
  onClick('closeConnectBtn', () => $('connectDialog').close());
  on('connectDialog', 'close', () => { clearMintedToken(); clearTimeout(connectPreviewTimer); });
  on('windowSetup', 'toggle', () => { if ($('windowSetup').open) refreshWindowSetup(); });
  on('windowSetupForm', 'input', (e) => { if (e.target.id === 'windowHandle') e.target.dataset.edited = 'true'; refreshWindowSetup(); });
  on('windowSetupForm', 'submit', async (e) => {
    e.preventDefault();
    $('windowHandle').dataset.edited = 'true';
    const result = refreshWindowSetup();
    if (result.error) return;
    if (!await copyToClipboard(result.text, `Copied setup for @${result.handle}`)) {
      const box = $('windowSetupText');
      box.value = result.text; box.classList.remove('hidden'); box.select();
    }
  });
  on('connectSearchInput', 'input', (e) => { state.connectQuery = e.target.value || ''; renderConnectBrowser(); });
  on('connectSearchInput', 'keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); const first = filterConnectApps(state.connectCategory, state.connectQuery)[0]; if (first) selectConnectClient(first.id); }
  });
  onClick('connectSearchClear', () => { state.connectQuery = ''; if ($('connectSearchInput')) { $('connectSearchInput').value = ''; $('connectSearchInput').focus(); } renderConnectBrowser(); });
  delegate('connectCategoryPills', {
    '[data-connect-cat]': (b) => { state.connectCategory = b.dataset.connectCat || 'popular'; state.connectQuery = ''; if ($('connectSearchInput')) $('connectSearchInput').value = ''; renderConnectBrowser(); },
  });
  delegate('connectAppGrid', {
    '[data-connect-reset]': () => { state.connectCategory = 'all'; state.connectQuery = ''; if ($('connectSearchInput')) $('connectSearchInput').value = ''; renderConnectBrowser(); },
    '[data-connect-cat]': (b) => { state.connectCategory = b.dataset.connectCat || 'all'; renderConnectBrowser(); },
    '[data-client]': (b) => selectConnectClient(b.dataset.client),
  });
  on('connectDetailCard', 'input', (e) => { if (e.target?.id === 'connectAgentName') updateConnectAgentInPlace(e.target.value); });
  on('connectDetailCard', 'toggle', (e) => { if (e.target?.id === 'connectManualDetails') state.connectManualOpen = Boolean(e.target.open); }, true);
  on('connectDetailCard', 'change', (e) => {
    const rewake = e.target?.closest('[data-hooks-rewake]');
    if (!rewake) return;
    state.hooksIncludeAsyncRewake = Boolean(rewake.checked);
    const cc = state.setupHooksData?.clients?.['claude-code'] || state.setupHooksData?.clients?.claude;
    if (cc?.installed && state.connectClient === 'claude') applySetupHooks('claude-code', 'install');
  });
  delegate('connectDetailCard', {
    '[data-toggle-chatgpt-origins]': () => toggleChatGPTOrigins(),
    '[data-setup-hooks-action]': (b) => applySetupHooks(b.dataset.hooksClient || '', b.dataset.setupHooksAction || 'install'),
    '[data-setup-apply]': (b) => applyConnectSetup(b.dataset.setupApply || 'connect'),
    '[data-setup-test-chat]': (b) => testConnectedAgentInChat(b.dataset.setupTestChat),
    '[data-copy-snippet], #copyConnectBtn': () => copyToClipboard($('connectSnippetCode')?.textContent || '', 'Config snippet copied'),
    '[data-copy-text]': (b) => copyToClipboard(b.dataset.copyText, b.dataset.copyLabel || 'Setup command copied'),
    '[data-open-byo-models]': () => { $('connectDialog').close(); openAgentsModal(null, 'openai-compat'); },
  });
  delegate('detectedClientsBar', {
    '[data-connect-all-detected]': () => applyConnectAllDetected(),
    '[data-detected-tab]': (b) => selectConnectClient(b.dataset.detectedTab, { ensureVisible: true }),
  });
  on('tokenMintForm', 'submit', async (e) => {
    e.preventDefault();
    setText('tokenErr', '');
    try {
      const res = await postJson('/api/tokens', { agent_id: cleanConnectAgent(), label: $('tokenLabelInput')?.value?.trim() || '' });
      state.mintedToken = { id: res.record.id, agent_id: res.record.agent_id, token: res.token };
      setText('mintedTokenBanner', `Token for @${res.record.agent_id} — shown once, copy now`);
      setText('mintedTokenValue', res.token);
      setHidden('mintedTokenBox', false);
      if ($('tokenLabelInput')) $('tokenLabelInput').value = '';
      renderConnectSnippet();
      await loadScopedTokens();
      showToast(`Token generated for @${res.record.agent_id}`, 'success');
    } catch (err) { setText('tokenErr', err.message); }
  });
  onClick('copyMintedTokenBtn', () => { if (state.mintedToken?.token) copyToClipboard(state.mintedToken.token, 'Token copied'); });
  onClick('dismissMintedTokenBtn', () => { clearMintedToken(); renderConnectSnippet(); });
  delegate('scopedTokenList', {
    '[data-revoke-token]': (b) => {
      const id = Number(b.dataset.revokeToken);
      if (!id) return;
      return withToast(async () => {
        await delJson(`/api/tokens/${id}`);
        if (state.mintedToken?.id === id) { clearMintedToken(); renderConnectSnippet(); }
        await loadScopedTokens();
        showToast('Token revoked', 'info');
      });
    },
  });

  // Command Palette
  onClick('cmdPaletteBtn', openPalette);
  setText('cmdPaletteKey', formatKeyCombo('mod+k'));
  on('paletteInput', 'input', () => { state.paletteIdx = 0; renderPalette(); });
  on('paletteInput', 'keydown', (e) => {
    const items = state.paletteItems || [];
    if (!items.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      state.paletteIdx = (state.paletteIdx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      renderPalette({ scrollSelected: true });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      $('paletteDialog').close();
      items[state.paletteIdx]?.run();
    }
  });
  delegate('paletteList', {
    '[data-palette-idx]': (b) => { $('paletteDialog').close(); (state.paletteItems || [])[Number(b.dataset.paletteIdx)]?.run(); },
  });

  // Auth Login Form
  async function signIn(tok) {
    setText('authErr', '');
    try {
      const res = await fetch('/api/auth/login', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: tok }) });
      if (res.status === 401) throw new Error('That token does not unlock this Hub. Choose the file for this copy of Agent Hub, or reopen its desktop shortcut.');
      if (!res.ok) throw new Error('Agent Hub could not sign you in. Please try again.');
      $('tokenInput').value = '';
      $('authDialog').close();
      await bootstrap();
    } catch (err) {
      setText('authErr', err instanceof TypeError ? 'Could not reach Agent Hub. Reopen the app and try again.' : err.message);
    }
  }
  onClick('authChooseFile', () => $('authFile').click());
  on('authFile', 'change', async () => {
    const file = $('authFile').files[0];
    $('authFile').value = '';
    if (!file) return;
    if (file.name.toLowerCase() !== 'secret.token' || file.size > 4096) return setText('authErr', 'Choose the file named secret.token in this Hub’s data folder.');
    try { await signIn((await file.text()).trim()); } catch { setText('authErr', 'Could not read that file. Choose it again or paste your token.'); }
  });
  on('authForm', 'submit', (e) => { e.preventDefault(); signIn($('tokenInput').value.trim()); });

  // Harness UI controls (Diff, Terminal, Split View, Prompt Queue, Automations, Needs You, Browser, Onboarding, Voice, Find, Popout)
  initRightPanelSplitter();
  bindDiffContainerEvents($('diffBody'));
  bindDiffContainerEvents($('splitPaneBody'));
  bindTerminalContainerEvents($('terminalDrawer'));
  bindTerminalContainerEvents($('splitPaneBody'));
  bindPromptQueueEvents();
  bindAutomationsEvents();
  bindNeedsYouAndRelayEvents();
  bindBrowserDrawerEvents();
  bindOnboardingWizardEvents();
  bindVoiceDictationEvents();
  bindFindInThreadEvents();
  onClick('popoutChannelBtn', openPopoutChannelWindow);
  window.addEventListener('beforeunload', stopReadAloud);
  delegate('workspaceGitBar', { '[data-open-diff-drawer]': () => openDiffDrawer() });
  onClick('diffToggleBtn', () => state.diffOpen ? closeDiffDrawer() : openDiffDrawer());
  onClick('closeDiffBtn', closeDiffDrawer);
  onClick('terminalToggleBtn', toggleTerminalDrawer);
  onClick('splitViewBtn', toggleSplitView);
  onClick('closeSplitBtn', () => setSplitMode('off'));
  delegate('splitPane', { '[data-split-tab]': (b) => setSplitMode(b.dataset.splitTab) });
  const splitRoomHandlers = {
    ...sharedMsgCardHandlers({
      copyMsg: (seq) => {
        const msg = state.splitMessages.find((m) => Number(m.seq) === seq);
        return msg ? copyToClipboard(msg.body || '', `Copied #${msg.seq}`) : copyMessageBySeq(seq);
      },
    }),
    ...Object.fromEntries(['[data-msg-menu]', '[data-cancel-edit]', '[data-edit-as-new]', '[data-save-edit]', '[data-rewind-seq]', '[data-toggle-handoff-fold]', '[data-switch-ch]']
      .map((sel) => [sel, messageRoutes[sel]])),
    // The message box writes to the first room, so a reply here goes through the thread.
    '[data-reply-seq]': async (b) => { await openThread(Number(b.dataset.replySeq)); $('threadReplyInput').focus(); },
    '[data-open-thread]': (b) => openThread(Number(b.dataset.openThread)),
    '[data-jump-seq]': (b) => jumpToMessageInChannel(Number(b.dataset.jumpSeq), b.dataset.jumpCh || state.splitChannel || null),
  };
  on('splitPaneBody', 'click', async (e) => {
    if (state.splitMode !== 'room') return;
    for (const [sel, fn] of Object.entries(splitRoomHandlers)) {
      const m = e.target.closest(sel);
      if (m) return fn(m, e);
    }
  });
  on('splitChannelSelect', 'change', (e) => { state.splitChannel = e.target.value; loadSplitRoomMessages(); });
  onClick('reconnectNowBtn', () => bootstrap());
  window.addEventListener('resize', () => applyRightPanelWidth());

  async function cycleActiveRunnerSetting(field) {
    if (state.uiMode === 'simple') return;
    const snap = runnerSnapshot();
    const chef = resolveActiveChef($('msgInput')?.value || '', { selectedChefId: state.selectedChefId, managedAgents: snap.agents });
    if (!chef) return showToast('No agent to change.', 'info', 1800);
    const prov = (snap.info?.providers || []).find((p) => p.id === chef.config.provider);
    let choices = [];
    if (field === 'model') {
      const preset = chef.config.provider === 'acp' && chef.config.preset ? (snap.info?.acpPresets || snap.info?.presets || []).find((x) => x.id === chef.config.preset) : null;
      const seen = new Set();
      for (const list of [chef.state?.available_models, preset?.liveModels, prov?.liveModels, chef.config.fallbackModels, preset?.models, prov?.models]) {
        for (const m of list || []) { const c = String(typeof m === 'string' ? m : m?.id || '').trim(); if (c) seen.add(c); }
      }
      choices = seen.size ? ['', ...seen] : [];
    } else if (field === 'effort') choices = prov?.efforts || ['', 'low', 'medium', 'high', 'xhigh'];
    else if (field === 'approvalMode') choices = (prov?.approvalModes || ['ask', 'auto_safe', 'auto-edits', 'plan', 'read-only']).filter((m) => m !== 'yolo');
    if (choices.length < 2) return;
    const next = choices[(choices.indexOf(String(chef.config[field] || '')) + 1) % choices.length];
    await withToast(async () => {
      await patchManagedAgent(chef.config.id, { [field]: next });
      showToast(`@${chef.config.id} · ${field} → ${next || 'default'}`, 'success', 2000);
      repaintKitchenBar();
    });
  }

  // Global keyboard cockpit via keys.js registry
  const noOpenDialog = () => !document.querySelector('dialog[open]');
  const fullOnly = () => noOpenDialog() && state.uiMode !== 'simple';
  const ownerFull = () => fullOnly() && !isTeammateSession();
  const keyRegistry = createKeyRegistry([
    { id: 'settings', combo: 'mod+,', label: 'Settings', category: 'Tools', allowInInput: true, when: () => !isTeammateSession(), run: () => $('settingsDialog').open ? $('settingsDialog').close() : openSettingsDialog('general') },
    { id: 'palette', combo: 'mod+k', label: 'Command palette', category: 'Navigation', allowInInput: true, run: () => $('paletteDialog').open ? $('paletteDialog').close() : openPalette() },
    { id: 'find-in-thread', combo: 'mod+shift+f', label: 'Find in this room', category: 'Navigation', allowInInput: true, when: noOpenDialog, run: () => openFindInThread() },
    { id: 'diff-drawer', combo: 'mod+shift+d', label: 'Git Diff', category: 'Tools', allowInInput: true, when: () => noOpenDialog() && !isTeammateSession(), run: () => state.uiMode === 'simple' ? showGitChanges() : (state.diffOpen ? closeDiffDrawer() : openDiffDrawer()) },
    { id: 'terminal-drawer', combo: ['mod+j', 'ctrl+`'], label: 'Terminal', category: 'Tools', allowInInput: true, when: ownerFull, run: () => toggleTerminalDrawer() },
    { id: 'split-view', combo: 'mod+\\', label: 'Split view', category: 'Navigation', allowInInput: true, when: fullOnly, run: () => toggleSplitView() },
    { id: 'next-blocked', combo: 'mod+shift+u', label: 'Go to the next agent waiting on you', category: 'Navigation', allowInInput: true, when: ownerFull, run: () => jumpToNextBlocked() },
    { id: 'cycle-model', combo: 'mod+shift+m', label: 'Next model', category: 'Composer', allowInInput: true, when: ownerFull, run: () => cycleActiveRunnerSetting('model') },
    { id: 'cycle-effort', combo: 'mod+shift+e', label: 'Next reasoning effort', category: 'Composer', allowInInput: true, when: ownerFull, run: () => cycleActiveRunnerSetting('effort') },
    { id: 'cycle-mode', combo: 'mod+shift+a', label: 'Next permission mode', category: 'Composer', allowInInput: true, when: ownerFull, run: () => cycleActiveRunnerSetting('approvalMode') },
    { id: 'inspector', combo: 'mod+shift+l', label: 'MCP Inspector', category: 'Tools', allowInInput: true, when: () => state.uiMode !== 'simple' && !isTeammateSession(), run: () => toggleInspectorDialog() },
    { id: 'sound', combo: 'mod+alt+m', label: 'Sounds', category: 'Tools', allowInInput: true, when: noOpenDialog, run: () => toggleSoundCues() },
    { id: 'stop-all', combo: 'mod+shift+x', label: 'Stop all agents', category: 'Tools', allowInInput: true, when: () => noOpenDialog() && !isTeammateSession(), run: () => stopAllRunningAgents() },
    { id: 'view-chat', combo: ['mod+1', 'alt+1'], label: 'Rooms', category: 'Navigation', allowInInput: true, when: noOpenDialog, run: () => switchView('chat') },
    { id: 'view-board', combo: ['mod+2', 'alt+2', 'alt+0'], label: 'Board', category: 'Navigation', allowInInput: true, when: fullOnly, run: () => switchView('board') },
    { id: 'view-claims', combo: ['mod+3', 'alt+3'], label: 'Scopes', category: 'Navigation', allowInInput: true, when: fullOnly, run: () => switchView('claims') },
    { id: 'view-findings', combo: ['mod+4', 'alt+4'], label: 'Ledger', category: 'Navigation', allowInInput: true, when: noOpenDialog, run: () => switchView('findings') },
    { id: 'view-radar', combo: ['mod+5', 'alt+5'], label: 'Radar', category: 'Navigation', allowInInput: true, when: fullOnly, run: () => switchView('radar') },
    { id: 'view-automations', combo: ['mod+6', 'alt+6'], label: 'Routines', category: 'Navigation', allowInInput: true, when: ownerFull, run: () => switchView('automations') },
    { id: 'shortcuts', combo: '?', label: 'Keyboard shortcuts', category: 'Help', when: noOpenDialog, run: () => openShortcutsDialog() },
    { id: 'search', combo: '/', label: 'Search', category: 'Navigation', when: noOpenDialog, run: () => { if (!$('searchBox').offsetWidth) $('mobileSearchToggle').click(); $('searchBox').focus(); $('searchBox').select(); } },
    { id: 'compose', combo: 'c', label: 'Write a message', category: 'Messaging', when: noOpenDialog, run: () => { if (state.view !== 'chat') switchView('chat'); $('msgInput')?.focus(); } },
    { id: 'voice-dictation', combo: 'alt+v', label: 'Voice dictation', category: 'Composer', allowInInput: true, when: () => noOpenDialog() && state.view === 'chat' && (state.voice.prefs?.mode !== 'ptt' || state.voice.prefs?.pttKey !== 'Alt+V'), run: () => toggleVoiceDictation() },
    {
      id: 'escape', combo: 'escape', label: 'Close or cancel', category: 'Navigation', allowInInput: true,
      when: () => noOpenDialog() && Boolean(
        state.speakingSeq != null || state.findInThread.open || state.voice.active || state.voice.wantActive || state.voice.stopping || state.editingSeq != null ||
        state.threadSeq != null || state.inspectedAgentId != null || state.diffOpen ||
        state.terminalOpen || state.browser.open || $('leftSidebar').classList.contains('open') ||
        $('rightPanel').classList.contains('open') || !$('mentionPopup').classList.contains('hidden') ||
        ($('mobileOverflowMenu') && !$('mobileOverflowMenu').classList.contains('hidden')),
      ),
      run: () => {
        if (state.speakingSeq != null) return stopReadAloud();
        if (state.findInThread.open) return closeFindInThread({ focusComposer: true });
        if (state.voice.active || state.voice.wantActive || state.voice.stopping) return stopVoiceDictation({ discard: true, immediate: true });
        if (!$('mentionPopup').classList.contains('hidden')) return hideMentionPopup();
        if (!$('mobileOverflowMenu').classList.contains('hidden')) { closeMobileOverflowMenu(); return $('mobileMoreBtn').focus(); }
        const drawer = $('rightPanel').classList.contains('open');
        if ($('leftSidebar').classList.contains('open')) { closeMobileDrawers(); return $('mobileMenuBtn').focus(); }
        if (state.browser.open && !drawer) return closeBrowserDrawer();
        if (state.threadSeq != null) return dismissThread();
        if (state.inspectedAgentId != null || state.diffOpen) {
          const backToPeople = !state.diffOpen && panelOpeners.detailsFromPeople;
          if (state.diffOpen) closeDiffDrawer(); else closeKitchenInspector();
          if (drawer && !backToPeople) closeMobileDrawers();
          return returnFocus();
        }
        if (drawer) { closeMobileDrawers(); return returnFocus($('rosterToggleBtn')); }
        if (state.terminalOpen) return closeTerminalDrawer();
        if (state.editingSeq != null) endEdit();
      },
    },
  ], { target: window });
  keyRegistry.attach(window);

  // Periodic presence, RAM Guard & live file-lease TTL refresh (every 30s)
  setInterval(() => {
    if (document.hidden) return;
    if (state.agents.length || state.view === 'radar') scheduleSseBurstPaint({ roster: state.agents.length > 0, radar: state.view === 'radar' });
    if (state.view === 'claims' && state.claimsViewMode !== 'worktrees' && state.claims.length > 0 && !state.draggingScopeKey && !$('claimsList')?.querySelector('.is-armed')) renderClaims();
    if ($('needsYouDrawer')?.open) renderNeedsYouDrawerUI();
    // The server sends no event when an agent goes offline, which is what ends the work on a claimed worktree.
    if (state.needsYou?.unmerged_worktrees?.some((wt) => wt.in_progress)) loadNeedsYou();
    if (!isTeammateSession()) loadRamSnapshot({ refresh: false }).catch(() => {});
  }, 30000);
}

// ---------------- Bootstrap ----------------

/** Older versions kept what the owner had read in this browser only. The hub learns it once, or read mentions would fill the inbox. */
async function handOverReadPositions() {
  if (isTeammateSession() || localStorage.getItem('ahub_read_handed_over')) return;
  await Promise.all(state.channels.map((c) => {
    const seq = getLastRead(state.lastReadByChannel, c.name, c.workspace_id || 'default');
    // A position beyond the newest message is from another data folder.
    return seq > 0 && seq <= state.latestSeq ? postJson('/api/attention/read', { channel: c.name, seq }) : null;
  }));
  lsSet('ahub_read_handed_over', '1');
}

async function bootstrap(attempt = 1) {
  const banner = $('reconnectBanner'), bannerText = $('reconnectBannerText');
  try {
    await loadPublicConfig();
    await loadOverview();
    await handOverReadPositions().catch(() => {});
    if (state.requestedInitialChannel) {
      const req = state.requestedInitialChannel;
      state.requestedInitialChannel = '';
      if (req === 'all') state.channel = 'all';
      else {
        const reqLow = req.toLowerCase(), wsChs = workspaceChannels();
        const matched = wsChs.find((c) => String(c.name || '').toLowerCase() === reqLow) || wsChs.find((c) => String(c.display_name || '').toLowerCase() === reqLow) || (state.channels || []).find((c) => String(c.name || '').toLowerCase() === reqLow);
        if (matched?.name) {
          const targetWs = matched.workspace_id || 'default';
          if (targetWs !== state.workspaceId && state.workspaces.some((w) => w.id === targetWs && !w.archived)) {
            state.workspaceId = saveActiveWorkspace(window.localStorage, targetWs);
            renderWorkspaceBar();
            populateChannelAndProjectSelects();
          }
          state.channel = matched.name;
        }
      }
      renderChannels();
      updateHeader();
    }
    await loadMessages();
    loadUnreadCounts().catch(() => {});
    banner?.classList.add('hidden');
    restoreChannelDraft(composerChannel());
    hydratePromptLinkFromUrl();
    loadAboutInfo();
    loadNeedsYou();
    loadUsageData();
    loadMcpTraces();
    loadWorkspaceRepos().then(() => loadGitStatus()).catch(() => {});
    loadWorkspaceSkills().catch(() => {});
    loadReachability().catch(() => {});
    loadChannelMembers().catch(() => {});
    loadRamSnapshot({ refresh: false }).catch(() => {});
    checkOnboardingAutoOpen().catch(() => {});
    connectSSE();
  } catch (err) {
    if (err?.status === 401) {
      banner?.classList.add('hidden');
      fetch('/health', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).then((h) => { if (h?.version) applyVersionBadge(h.version); }).catch(() => {});
      return;
    }
    if (attempt < 3) {
      if (banner && bannerText) { bannerText.textContent = `Connecting to local Agent Hub (attempt ${attempt + 1}/3)…`; banner.classList.remove('hidden'); }
      setTimeout(() => bootstrap(attempt + 1), 400 * Math.pow(2, attempt - 1));
    } else if (banner && bannerText) {
      bannerText.textContent = 'Could not reach local Agent Hub server. Make sure the server is running and retry.';
      banner.classList.remove('hidden');
      setConnectionState('offline', 'Server unreachable');
    }
  }
}

function initPwaSupport() {
  const isHttp = window.location.protocol === 'http:' || window.location.protocol === 'https:';
  if (isHttp && !isDesktopShell(window) && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  let deferredPrompt = null;
  const btn = $('installPwaBtn');
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; btn?.classList.remove('hidden'); });
  window.addEventListener('appinstalled', () => { deferredPrompt = null; btn?.classList.add('hidden'); showToast('Agent Hub installed as a standalone app', 'success'); });
  onClick(btn, async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    try { await deferredPrompt.userChoice; } catch { /* ignore */ }
    deferredPrompt = null;
    btn.classList.add('hidden');
  });
}

function initToastEnhancer() {
  const region = $('toastRegion');
  if (!region || typeof MutationObserver === 'undefined') return;
  const enhance = (node) => {
    if (!node || node.nodeType !== 1 || !node.classList.contains('toast') || node.dataset.toastEnhanced === '1') return;
    const rawMsg = (node.textContent || '').trim();
    const variant = node.classList.contains('toast-error') ? 'error' : node.classList.contains('toast-success') ? 'success' : 'info';
    const key = `${variant}:${rawMsg}`;
    for (const prev of [...region.querySelectorAll('.toast[data-toast-key]')]) if (prev !== node && prev.dataset.toastKey === key) prev.remove();
    node.dataset.toastEnhanced = '1';
    node.dataset.toastKey = key;
    const iconName = variant === 'error' ? 'xCircle' : variant === 'success' ? 'checkCircle' : 'bell';
    node.innerHTML = `<span class="toast-icon" aria-hidden="true">${iconSvg(iconName)}</span><span class="toast-body">${escHtml(rawMsg)}</span><button type="button" class="toast-close" aria-label="Dismiss notification">${iconSvg('close')}</button>`;
  };
  delegate(region, { '.toast-close': (b) => b.closest('.toast')?.remove() });
  new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) enhance(n); }).observe(region, { childList: true });
}

hydrateIcons();
initToastEnhancer();
initPopoutMode();
initTheme();
initWorkspaceMode();
syncSoundToggleBtn();
syncClaimsViewToggle();
initPwaSupport();
bindEvents();
try { if (localStorage.getItem('ahub_composer_options') === '1') setComposerOptionsOpen(true); } catch { /* ignore */ }
let runnersWerePaused = false;
initRunners({
  confirmFirst: armDestructiveButton, state, renderRoster, jumpToMessage, updateDocumentTitle, openDiffDrawer,
  refreshUsageTelemetry: () => { loadUsageData().catch(() => {}); },
  onBudgetExceeded(payload) {
    const aid = payload?.agent_id || payload?.agent || 'agent';
    const cap = Number(payload?.max_budget_usd ?? payload?.maxBudgetUsd ?? 0);
    playCue('alert');
    showToast(`@${aid} reached its ${cap > 0 ? `$${cap.toFixed(2)}` : 'budget'} cap and is paused`, 'error', 5500);
    loadUsageData().catch(() => {});
    loadNeedsYou();
    sendDesktopNotification('budget', payload || {}, () => payload?.seq ? jumpToMessageInChannel(Number(payload.seq), payload.channel || null) : openUsageDialog());
  },
  async openChannel(ch) {
    const workspace = channelWorkspaceId(ch);
    if (workspace !== state.workspaceId) await selectWorkspace(workspace);
    if (state.view !== 'chat' || (state.channel !== 'all' && state.channel !== ch)) await selectChannel(ch);
  },
  afterAgentsChanged: () => { loadOverview().catch(() => {}); loadNeedsYou(); },
  onRunnerStateChanged() {
    const snap = runnerSnapshot();
    for (const run of Array.isArray(snap?.liveRuns) ? snap.liveRuns : Array.isArray(snap?.live) ? snap.live : []) {
      if (run?.agent) clearWakeStatusForAgent(run.agent, run.channel || '', Infinity, { deferPaint: true });
    }
    syncStopAllPill();
    if (snap.paused !== runnersWerePaused) {
      runnersWerePaused = snap.paused;
      loadChannelMembers(); // who can answer in this room
    }
    scheduleSseBurstPaint({ kitchenBar: true, promptQueue: true, channels: true, board: true, radar: true, kitchenInspector: true, docTitle: true, wakeBarsAll: true });
  },
});
initWorkflows({
  currentChannel: () => composerChannel(),
  currentWorkspaceId: () => state.workspaceId || 'default',
  currentWorkspaceCwd: () => currentWorkspace()?.cwd || state.publicConfig.rootDir || '',
  roomLabel: channelLabel,
  freeRoomName(base) {
    const taken = new Set(workspaceChannels().map((c) => channelLabel(c)));
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
    return name;
  },
  confirmFirst: armDestructiveButton,
  isTeammate: () => isTeammateSession(),
  runnersEnabled: () => Boolean(state.publicConfig.runnersEnabled),
  async onWorkflowApplied(res) {
    await loadOverview().catch(() => {});
    if (!res?.channel) return;
    const messages = selectChannel(res.channel);
    if (!res.kickoff_seq && res.kickoff_draft) {
      // Text that already waits in this room becomes the task.
      const box = $('msgInput');
      if (!box.value.startsWith(res.kickoff_draft)) box.value = res.kickoff_draft + box.value;
      syncComposerRows(box);
      persistCurrentDraft();
      updateNotifyBar();
      renderKitchenBarUI();
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    }
    await messages;
  },
});
bootstrap();
