// Browser-module logic run under Node: the "Will notify" preview and the recent-folders picker.
import assert from 'node:assert/strict';
import test from 'node:test';
import { blindDraftPlan, renderNotifyBar, resolveRecipients } from '../src/public/assets/recipients.js';
import { ONBOARDING_STARTERS, starterDraft, starterParticipants } from '../src/public/assets/starters.js';
import { renderMarkdown } from '../src/public/assets/markdown.js';
import { CLI_TOOL_SPECS } from '../src/runners/cli-tools.mjs';
import { PROVIDERS } from '../src/runners/schema.mjs';
import { agentContext, mentionAtCursor, rankMentions, sessionInstructions, suggestWindowHandle } from '../src/public/assets/mentions.js';
import { buildFeedbackDraft, feedbackEnvironment } from '../src/public/assets/feedback.js';
import {
  APPROVAL_LABELS,
  CONNECT_APPS,
  EVERYDAY_STARTERS,
  MAX_SPEECH_CHARS,
  PINNED_CHANNELS_STORAGE_KEY,
  PLAYBOOK_TEMPLATES,
  PROVIDER_NAMES,
  SOUL_PROFILE_LIMIT,
  agentBadges,
  buildChannelPinMenuItem,
  buildConnectSnippet,
  buildPromptLinkUrl,
  combineQueuedPrompts,
  computeRoomRosterBuckets,
  filterConnectApps,
  findThreadMatches,
  formatDur,
  formatRelativeTime,
  formatSoulCharBudget,
  isGeneralChannel,
  loadPinnedChannels,
  mentionsOnlyInbox,
  parseClaimWorktree,
  parseHandoffSlashCommand,
  parsePromptLinkQuery,
  partitionChannelsByPinned,
  reachBadgeInfo,
  renderBrowserConsolePane,
  renderBrowserInspectorPane,
  renderChannelList,
  renderClaimMenu,
  renderClaimsList,
  renderCompareDeck,
  renderCompareGrid,
  renderConnectAppGrid,
  renderConnectDetails,
  renderFindingsList,
  renderInlineRelayCards,
  renderMessageFeed,
  renderMessageHtml,
  renderMessageWakeStrip,
  renderMissionCard,
  renderNeedsYouDrawer,
  renderOnboardingWizard,
  renderStarterParticipants,
  renderPlaybookCards,
  renderPromptQueueStrip,
  renderRoomStage,
  renderRosterList,
  renderMessageMenu,
  renderRosterMenu,
  renderScopedTokensList,
  renderScopesKanban,
  renderSoulProfileEditor,
  renderSpendBreakdown,
  renderVisualReplyCard,
  renderWorktreesList,
  savePinnedChannels,
  stripMarkdownForSpeech,
  summarizeNeedsYou,
} from '../src/public/assets/views.js';
import {
  DIFF_SCOPES,
  renderDiffDrawer,
  renderGitHubIssuesAndPrs,
  renderProjectScriptsBar,
  renderRepoSwitcherHtml,
} from '../src/public/assets/diff-drawer.js';
import {
  approveRelay,
  clickBrowserPreview,
  closeBrowserPreview,
  createInvite,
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
  setChannelRelayMode,
  startIssueWorktree,
  toggleComputerUse,
  typeBrowserPreview,
  updateRemoteOrigins,
} from '../src/public/assets/api.js';
import { buildChannelMenuItems } from '../src/public/assets/channel-menu.js';
import { isOwnerCommand, matchSlashCommands, parseSlashCommand } from '../src/public/assets/slash.js';
import {
  WORKSPACE_MODE_STORAGE_KEY,
  buildBlindCrosscheckPrompt,
  computeTextareaRows,
  countUnmutedUnread,
  findFirstUnreadSeq,
  findLastEditableSeq,
  formatLeaseExpiry,
  formatWindowTitle,
  getBlindRound,
  getChannelDraft,
  isBlindDraft,
  getCompareTargets,
  getLastRead,
  isChannelMuted,
  isEditableTarget,
  loadActiveWorkspace,
  loadDrafts,
  loadLastRead,
  loadMutedChannels,
  loadUnreadSince,
  loadWorkspaceMode,
  mergeBlindRoundIntoMessages,
  messageMentionsActor,
  normalizeChannelRoster,
  parseSeqJumpQuery,
  parseSlashCommand as parseSlashCommandFromUx,
  rankPaletteItems,
  saveActiveWorkspace,
  saveChannelDraft,
  saveLastRead,
  saveWorkspaceMode,
  scopeChannelKey,
  toggleMutedChannel,
} from '../src/public/assets/ux.js';
import { channelContext, contextReading } from '../src/public/assets/context-usage.js';
import { renderDetectedClients, renderKitchenBar, renderKitchenInspector, renderRunDiff, renderRunOutput, renderSetupDetectedBar, resolveActiveChef } from '../src/public/assets/kitchen.js';
import { buildBoardModel, renderBoardView, renderDiskAlert, renderJobsPanel, renderUsagePanel } from '../src/public/assets/board.js';
import { formatDesktopNotification, shouldNotifyDesktop } from '../src/public/assets/notifications.js';
import {
  formatBytes,
  renderComputerUseSection,
  renderConnectionsSettingsTab,
  renderDataSettingsTab,
  reachableHubUrl,
  renderRemoteAccessSection,
  renderSafetySettingsTab,
  renderSettingsNav,
  renderTeammateInvitesSection,
  renderToolsSettingsTab,
} from '../src/public/assets/settings.js';

const agent = (id, extra = {}) => ({ id, display_name: id, client: '', metadata: {}, ...extra });
const managedAgent = (id, role, extra = {}) =>
  agent(id, { metadata: { managed: true, provider: 'claude', role, instance_uid: `ins_${id}x0000000000` }, ...extra });
const inst = (id, role, config = {}) => ({
  config: { id, role, enabled: true, channels: [], trigger: 'mention', ...config },
  state: { run_id: null, queue: 0 },
});

test('Git changes keeps file boundaries, treats patches as text and labels worktrees', async () => {
  const { changeFiles, checkoutButton } = await import('../src/public/assets/git-changes.js');
  const { renderUnifiedDiffLines } = await import('../src/public/assets/views.js');
  const parts = changeFiles([
    'diff --git a/file one.txt b/file one.txt', '@@ -1 +1 @@', '-a', '+<script> & <SCRIPT>',
    '+diff --git a/pretend b/pretend', 'diff --git a/second b/second', '+b',
  ].join('\n'));
  assert.deepEqual(parts.map(part => part.file), ['file one.txt', 'second']);
  assert.match(parts[0].patch, /pretend/);
  const diff = renderUnifiedDiffLines(parts[0].patch);
  assert.ok(diff.includes('+&lt;script&gt; &amp; &lt;SCRIPT&gt;'));
  assert.doesNotMatch(diff, /<script\b/i);
  assert.deepEqual(changeFiles(''), []);
  const button = checkoutButton({ id: 'demo', branch: '<test>', agent: 'codex', dirty_count: 2, ahead: 1 }, true);
  assert.match(button, /@codex · 2 uncommitted · 1 ahead/);
  assert.match(button, /aria-pressed="true"/);
  assert.ok(button.includes('&lt;test&gt;'));
  assert.doesNotMatch(button, /<test\b/i);
  assert.match(checkoutButton({ id: 'missing', prunable: true }, false), /disabled/);
  assert.doesNotMatch(checkoutButton({ id: 'missing', prunable: true, ahead: 1 }, false), /disabled/, 'its commits can still be reviewed');
});

test('Thread library scopes bookmarks by workspace and escapes room contents', async () => {
  const { readSavedThreads, toggleSavedThread, threadRow } = await import('../src/public/assets/thread-library.js');
  const storage = { getItem: k => storage[k], setItem: (k, v) => { storage[k] = v; } };
  assert.equal(toggleSavedThread(storage, 'docs', 'one'), true);
  assert.deepEqual([...readSavedThreads(storage, 'docs')], ['one']);
  assert.deepEqual([...readSavedThreads(storage, 'website')], []);
  assert.equal(toggleSavedThread(storage, 'docs', 'one'), false);
  for (let n = 0; n < 100; n++) toggleSavedThread(storage, 'docs', String(n));
  assert.throws(() => toggleSavedThread(storage, 'docs', 'last'), /100 saved/);
  const html = threadRow({
    seq: 5, title: 'Fix <i>', sender: 'human', preview: '<img>', match_sender: 'claude', replies: 2,
    updated: '2026-12-01T16:00:00Z', pending: 1,
  }, true, '<test>');
  assert.ok(html.includes('Fix &lt;i&gt;'));
  assert.ok(html.includes('#&lt;test&gt;'));
  assert.ok(html.includes('&lt;img&gt;'));
  assert.doesNotMatch(html, /<(?:i|img|test)\b/i);
  assert.match(html, /Pending proposal/);
  assert.match(html, /aria-pressed="true"/);
});

test('Thread search keeps results still and only opens a fresh match for the current Enter key', async (t) => {
  const { createThreadLibrary } = await import('../src/public/assets/thread-library.js');
  const requests = [];
  const opened = [];
  const nodes = new Map();
  const elem = (id) => {
    if (!nodes.has(id)) nodes.set(id, {
      value: '', html: '',
      addEventListener(name, fn) { this[name] = fn; },
      setAttribute() {}, querySelectorAll: () => [],
      querySelector(selector) {
        return selector === '[data-open]' && this.html ? { click: () => opened.push(this.html) } : null;
      },
      showModal() { this.open = true; },
      focus() { document.activeElement = this; },
      replaceChildren() { this.html = ''; },
      insertAdjacentHTML(_, html) { this.html += html; },
    });
    return nodes.get(id);
  };
  const dialog = elem('threadsDialog');
  const search = elem('threadsSearch');
  const list = elem('threadResults');
  const replace = (key, value) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
    globalThis[key] = value;
  };
  replace('document', { getElementById: elem });
  replace('window', { localStorage: { getItem: () => null }, addEventListener() {} });
  replace('fetch', (url, { signal }) => new Promise(resolve => requests.push({ url, signal, resolve })));
  const deliver = async (idx, title) => {
    const row = { seq: idx + 1, id: String(idx), title, sender: 'human', replies: 0, updated: '2026-12-01T12:00:00Z' };
    requests[idx].resolve(Response.json({ threads: [row] }));
    await new Promise(resolve => setImmediate(resolve));
  };
  const enter = () => dialog.keydown({ target: search, key: 'Enter', preventDefault() {} });
  const library = createThreadLibrary({ workspace: () => ({ id: 'one' }), roomName: () => 'general', isOwner: () => true });
  library.show();
  await deliver(0, 'Previous');
  search.value = 'old';
  search.input({});
  assert.match(list.html, /Previous/);
  assert.equal(list.inert, true);
  enter();
  assert.match(requests[1].url, /q=old/);
  search.value = 'latest';
  search.input({});
  enter();
  assert.equal(requests[1].signal.aborted, true);
  await deliver(1, 'Outdated');
  assert.equal(opened.length, 0);
  assert.equal(list.inert, true);
  await deliver(2, 'Newest');
  assert.equal(list.inert, false);
  assert.equal(opened.length, 1);
  assert.match(opened[0], /Newest/);
  search.input({});
  enter();
  search.blur();
  await deliver(3, 'After blur');
  assert.equal(opened.length, 1);
  dialog.close();
});

test('Answer review masks authors, ignores sealed and deleted replies and detects stale choices', async () => {
  const { reviewAnswers, shuffledAnswers, sameReview, reviewCard } = await import('../src/public/assets/answer-review.js');
  const agents = ['codex', 'claude'];
  const root = { id: 'abc', seq: 1, body: 'How?', channel: 'general', meta: { compare: { agents } } };
  const reply = (seq, sender, extra) => ({
    seq, sender, body: 'Use <script> & <Script>', channel: 'general', reply_to: 1, meta: { model: 'private-model' }, ...extra,
  });
  const replies = [reply(2, 'codex'), reply(3, 'claude'), reply(4, 'codex'), reply(5, 'human'),
    reply(6, 'codex', { meta: { blind_sealed: true } }), reply(7, 'claude', { deleted_at: 'now' }),
    reply(8, 'claude', { channel: 'other' })];
  const thread = { root, replies };
  const answers = reviewAnswers(thread);
  assert.deepEqual(answers.map(a => a.seq), [4, 3]);
  assert.deepEqual(shuffledAnswers(answers, () => 0).map(a => a.seq), [3, 4]);
  const card = reviewCard(answers[0], 0, -1);
  assert.ok(card.includes('Use &lt;script&gt; &amp; &lt;Script&gt;'));
  assert.doesNotMatch(card, /<script\b/i);
  assert.doesNotMatch(card, /codex|private-model/);
  assert.match(card, /Answer A/);
  assert.match(reviewCard(answers[0], 0, 0), /@codex/);
  const peers = [agent('codex', { display_name: 'Atlas', role: 'Test engineer' })];
  assert.doesNotMatch(reviewCard(answers[0], 0, -1, peers), /Atlas|Test engineer|codex/);
  assert.match(reviewCard(answers[0], 0, 0, peers), /Atlas · @codex · Test engineer/);
  assert.equal(sameReview(thread, structuredClone(thread)), true);
  const changed = structuredClone(thread);
  changed.replies[2].body = 'Other answer';
  assert.equal(sameReview(thread, changed), false);
  assert.equal(sameReview(thread, { root, replies: [...replies, reply(9, 'codex')] }), false);
  const blind = { ...root, meta: { blind_round: { id: 'b', status: 'sealed', targets: agents } } };
  assert.deepEqual(reviewAnswers({ root: blind, replies }), []);
});

test('connected sessions show their exact mention handle, client and model together', () => {
  const connections = [
    agent('astra', { client: 'codex', model: 'GPT-6.2 Astra' }),
    agent('codex', { client: 'codex', model: 'Daybreak' }),
    agent('editor', { client: 'Editor', model: 'Editor' }),
    agent('other', { client: 'A&B' }),
  ];
  const html = renderRosterList(connections);
  const details = { astra: 'codex · GPT-6.2 Astra', codex: 'codex · Daybreak', editor: 'Editor', other: 'A&amp;B' };
  for (const { id } of connections) {
    const card = html.split('<article ').find((part) => part.includes(`data-agent-id="${id}"`));
    assert.ok(card.includes(`data-insert-mention="${id}"`) && card.includes(`<strong>@${id}</strong></button>`));
    assert.ok(card.includes(`>${details[id]}</span>`), card);
  }
});

test('copying a second window setup respects occupied handles and defaults to explicit identity', () => {
  const opts = { occupied: ['atlas', 'ATLAS-2'], aliases: { aide: 'agent' }, defaultHuman: 'owner' };
  assert.equal(suggestWindowHandle('atlas', opts), 'atlas-3');
  assert.equal(suggestWindowHandle('@Atlas-2'), 'atlas-3');
  assert.equal(suggestWindowHandle('a'.repeat(32)).length, 32);
  for (const handle of ['', '1test', 'a/b', 'a'.repeat(33), '@ATLAS', 'aide', 'agent', 'owner', 'human', 'system', 'everyone', 'all', 'team']) {
    assert.ok(sessionInstructions({ ...opts, handle }).error, handle);
  }
  const shared = sessionInstructions({ ...opts, handle: '@Atlas-QA', role: 'Review "UX"', token: 'private' });
  assert.match(shared.text, /"agent":"atlas-qa"/);
  assert.equal(JSON.parse(shared.text.split('with ')[1].split('.\n')[0]).role, 'Review "UX"');
  assert.doesNotMatch(shared.text, /use_for_session|private/);
  assert.match(shared.text, /from on posts, and owner on claims/);
  const dedicated = sessionInstructions({ handle: 'atlas-qa', dedicated: true });
  assert.match(dedicated.text, /"use_for_session":true/);
  assert.match(dedicated.text, /session_identity.scope/);
});

test('mention choices distinguish matching names, current work, provider and offline state', () => {
  const peers = [
    { id: 'atlas-old', label: 'Atlas', offline: true },
    { id: 'atlas-test', label: 'Atlas', role: 'QA', model: 'GPT-5.4', focus: 'Reviewing keyboard navigation', here: true },
    { id: 'atlas', label: 'Atlas', role: 'Design' },
    { id: 'atlas-dev', blocked: true },
    { id: 'delta', label: 'Atlas', aliases: ['docs'] },
    { id: 'all', group: true },
  ];
  const ids = (q) => rankMentions(peers, q).map((c) => c.id);
  assert.deepEqual(ids('atl'), ['atlas-test', 'atlas', 'delta', 'atlas-old', 'atlas-dev']);
  assert.equal(ids('atlas')[0], 'atlas');
  assert.equal(ids('atlas-old')[0], 'atlas-old');
  assert.deepEqual(ids('qa'), ['atlas-test']);
  assert.deepEqual(ids('keyboard'), ['atlas-test']);
  assert.deepEqual(ids('docs'), ['delta']);
  assert.deepEqual(ids('all'), ['all']);
  assert(!ids('a').includes('all'));
  assert.deepEqual(ids('README/'), []);
  assert.equal(rankMentions(peers, 'gpt')[0].matchedDetail, 'GPT-5.4');
  assert.equal(agentContext(peers[1]), 'QA · GPT-5.4 · Reviewing keyboard navigation');
  assert.deepEqual(mentionAtCursor('ask @atl-test please', 8), { query: 'atl', start: 4, end: 13 });
  assert.equal(mentionAtCursor('@review* docs', 4).end, 8);
  assert.equal(mentionAtCursor('@review#atlas-qa docs', 4).end, 16);
  assert.equal(mentionAtCursor('@atlas#42 docs', 4).end, 6);
  for (const draft of ['a@atlas', 'sample `use @atl', '```\ncheck @atlas']) {
    assert.equal(mentionAtCursor(draft, draft.length), null);
  }
  assert.equal(mentionAtCursor('`text` @atl', 11).query, 'atl');
});

test('room roster searches the exact handles, tasks and models across collapsed sections', () => {
  const peers = [
    agent('atlas', { display_name: 'Atlas', role: 'Design', status: 'online' }),
    agent('atlas-qa', { display_name: 'Atlas', role: 'QA', model: 'GPT-5.4', focus: 'Review keyboard', status: 'online' }),
    agent('delta', { display_name: 'Atlas', role: 'Docs', status: 'offline' }),
  ];
  const opts = { channel: 'general', channelRoster: { members: [], kicked: [], restricted: false } };
  const search = (query) => renderRosterList(peers, {}, 'human', { ...opts, query });
  const html = search('atlas');
  assert.match(html, /data-insert-mention="atlas-qa"/);
  assert.match(html, /QA · Review keyboard/);
  assert.match(html, /Offline/);
  assert.match(html, /data-agent-id="delta"/);
  assert.doesNotMatch(html, /data-kick-offline|data-cleanup-ghosts/);
  assert.doesNotMatch(search('@atlas-qa'), /data-agent-id="atlas"/);
  assert.match(search('keyboard gpt'), /data-agent-id="atlas-qa"/);
  assert.match(search('not found'), /No matches\. Try a handle or role\./);
  assert.match(search(''), /data-kick-offline/);
});

test('preview, Markdown and runner selection agree on the full recipient', () => {
  const agents = [agent('atlas'), agent('atlas-qa')];
  const text = '@atlas-qa, `@atlas` and @atlas-qa-new https://example.org/?q=@atlas @atlas/project';
  const result = resolveRecipients(text, { agents, sender: 'human', channel: 'general' });
  assert.deepEqual(result.recipients.map((r) => r.id), ['atlas-qa']);
  assert.deepEqual(result.problems.map((p) => p.token), ['@atlas-qa-new']);
  const tags = (s) => [...renderMarkdown(s, agents.map((a) => a.id)).matchAll(/<span class="mention-tag">([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(tags(text), ['@atlas-qa']);
  assert.deepEqual(tags('**@atlas-qa** @atlas#42, @review#atlas-qa'), ['@atlas-qa', '@atlas', '@review#atlas-qa']);
  const managedAgents = [inst('atlas', 'ops'), inst('atlas-qa', 'review')];
  const choose = (draft) => resolveActiveChef(draft, { managedAgents, selectedChefId: 'atlas' }).config.id;
  assert.equal(choose('`@atlas` @review#atlas-qa'), 'atlas-qa');
  assert.equal(choose('@wrong#atlas-qa'), 'atlas');
  assert.equal(choose('https://example.org/review/@atlas @atlas-qa'), 'atlas-qa');
});

test('room participants use exact handles, scoped runs and recent posts even when a search hides the feed', () => {
  const now = Date.now();
  const state = {
    channel: 'general', publicConfig: { defaultHuman: 'human' },
    agents: ['astra', 'codex', 'editor', 'other', 'old'].map((id) => agent(id)),
    recentAuthors: new Map([['general', new Map([['astra', now], ['old', now - 86401000]])], ['other-room', new Map([['codex', now]])]]),
  };
  const managed = {
    editor: { ...inst('editor', 'writer'), state: { status: 'running' } },
    other: inst('other', 'helper', { noChannels: true }),
  };
  const html = renderRoomStage(state, managed, []);
  assert.match(html, /data-insert-mention="astra"/);
  assert.match(html, /state-listening/);
  assert.doesNotMatch(html, /state-working|data-insert-mention="(?:other|old|codex)"/);
  const active = renderRoomStage(state, managed, [{ agent: 'editor', status: 'awaiting_approval' }]);
  assert.match(active, /state-awaiting_approval/);
  assert.match(active, /1 awaiting approval/);
});

test('message cards use recorded recipients and acknowledgement has only the reaction action', () => {
  const state = { channel:'general', agents:[], publicConfig:{defaultHuman:'human'} };
  const msg = { seq:32, sender:'editor', kind:'decision', subject:'[High] Adjust contrast', body:'Ready for review', to:['other'], mentions:['new'], delivered_to:[{ agent:'astra' }], files:['<mock>.md'] };
  const card = renderMessageHtml(msg, state);
  assert.match(card, /class="card-address"[^]*?@astra/);
  assert.doesNotMatch(card, /@other|@new|data-approve=/);
  assert.match(card, /class="tag-pill">High</);
  assert.match(card, /data-react-seq="32" data-reaction="ack" title="Acknowledge this message"/);
  assert.match(card, /data-copy-text="&lt;mock&gt;\.md"/);
  assert.match(card, /data-open-thread="32">Open thread/);
  assert.doesNotMatch(renderMessageHtml({ ...msg, kind:'chat' }, state), /class="card-address"/);
});

test('origin and capability badges reflect the configured adapter and hostname', () => {
  const a = agent('desk');
  assert.match(agentBadges(a, { provider:'openai-compat', baseUrl:'http://127.0.0.1:4040/v1' }), />Local<[^]*>Chat only</);
  assert.match(agentBadges(a, { provider:'openai-compat', baseUrl:'https://localhost.example.com/v1' }), />API<[^]*>Chat only</);
  assert.match(agentBadges(a, { provider:'codex' }), />Managed<[^]*>Tools</);
  assert.doesNotMatch(agentBadges(a), /Tools|Chat only/);
  assert.doesNotMatch(agentBadges(agent('external', { metadata: { provider:'openai-compat' } })), /API|Chat only/);
});

function room({ disabled = false, channels = [] } = {}) {
  return {
    agents: [agent('human'), agent('codex', { client: 'codex' }), managedAgent('astra', 'reviewer'), managedAgent('ops-bot', 'ops')],
    managed: {
      astra: inst('astra', 'reviewer', { enabled: !disabled }),
      'ops-bot': inst('ops-bot', 'ops', { channels }),
    },
    defaultHuman: 'human',
    sender: 'human',
    channel: 'general',
  };
}

test('a blind comparison needs distinct, deliberate recipients and never recruits a background listener', () => {
  const ctx = room();
  ctx.managed.astra.config.trigger = 'channel';
  const single = resolveRecipients('@codex @codex check this', ctx);
  assert.deepEqual(single.recipients.map((r) => r.id), ['codex', 'astra']);
  assert.deepEqual(blindDraftPlan(single).ids, ['codex']);
  assert.match(blindDraftPlan(single).hint, /one more AI/);
  const pair = resolveRecipients('@codex @ops-bot check this', ctx);
  assert.deepEqual(blindDraftPlan(pair), { ids: ['codex', 'ops-bot'], hint: '' });
  const group = resolveRecipients('@all compare', ctx);
  assert.deepEqual(blindDraftPlan(group).ids.sort(), ['astra', 'codex', 'ops-bot']);
  const restricted = resolveRecipients('@codex @ops-bot check this', {
    ...ctx, channelRoster: { restricted: true, members: ['codex'], kicked: ['ops-bot'] },
  });
  assert.match(blindDraftPlan(restricted).hint, /missing AI/);
});

test('preview: a disabled managed agent reaches its inbox but starts no run', () => {
  const r = resolveRecipients('please check @astra', room({ disabled: true }));
  const astra = r.recipients.find((x) => x.id === 'astra');
  assert.equal(astra.run, false, 'never promise a run the server will skip');
  assert.match(astra.note, /disabled.*inbox.*will not start a run/);
  // Its role with no enabled instance reaches nobody: say so instead of staying silent.
  const byRole = resolveRecipients('please check @reviewer', room({ disabled: true }));
  assert.equal(byRole.recipients.length, 0);
  assert.match(byRole.problems[0].message, /@reviewer starts no run here \(@astra is disabled\)/);
  // Enabled: a run.
  assert.equal(resolveRecipients('please check @astra', room()).recipients.find((x) => x.id === 'astra').run, true);
});

test('preview: a channel-restricted agent says it only listens elsewhere', () => {
  const here = resolveRecipients('status @ops-bot', room({ channels: ['ops'] }));
  const bot = here.recipients.find((x) => x.id === 'ops-bot');
  assert.equal(bot.run, false);
  assert.match(bot.note, /only listens in #ops/);
  const viaRole = resolveRecipients('status @ops', room({ channels: ['ops'] }));
  assert.match(viaRole.problems[0].message, /@ops starts no run here \(@ops-bot only listens in #ops\)/);
  assert.equal(viaRole.problems[0].fix, '@ops-bot');
  const inOps = resolveRecipients('status @ops-bot', { ...room({ channels: ['ops'] }), channel: 'ops' });
  assert.equal(inOps.recipients.find((x) => x.id === 'ops-bot').run, true, 'in #ops it does start');
});

test('preview: an agent in no room receives a direct mention without starting a run', () => {
  const ctx = room();
  Object.assign(ctx.managed.astra.config, { noChannels: true, trigger: 'channel' });
  const direct = resolveRecipients('@astra', ctx).recipients.find((r) => r.id === 'astra');
  assert.equal(direct.run, false);
  assert.match(direct.note, /listens in no room: reaches its inbox, will not start a run/);
  assert.equal(resolveRecipients('hello', ctx).recipients.length, 0);
  assert.match(resolveRecipients('@reviewer', ctx).problems[0].message, /no room/);
  assert.equal(resolveRecipients('@all', ctx).everyoneRuns, 1);
});

test('preview: a wrong-role qualified handle offers the exact handle, not just Remove', () => {
  const r = resolveRecipients('please @codex#astra take this', room());
  assert.equal(r.recipients.length, 0, 'nothing is delivered for the wrong role');
  assert.equal(r.problems.length, 1);
  assert.equal(r.problems[0].token, '@codex#astra');
  assert.equal(r.problems[0].fix, '@astra');
  assert.match(r.problems[0].message, /@astra exists but is in role @reviewer, not @codex/);
  // The correct role resolves normally.
  assert.deepEqual(resolveRecipients('@reviewer#astra go', room()).recipients.map((x) => x.id), ['astra']);
  // External agents stay external (woken only if listening): no run promise either way.
  assert.equal(resolveRecipients('@codex hi', room()).recipients[0].run, null);
});

// ---------------- Recent folders: prune on a successful check, keep on a failed one ----------------

function installDom(fetchImpl) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const classes = new Set(['hidden']);
  const select = {
    options: [],
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
    replaceChildren(...opts) {
      this.options = opts;
    },
    add(opt) {
      this.options.push(opt);
    },
  };
  globalThis.Option = class {
    constructor(text, value) {
      this.text = text;
      this.value = value;
    }
  };
  globalThis.document = { getElementById: (id) => (id === 'acRecentFolders' ? select : null) };
  globalThis.fetch = fetchImpl;
  return { store, select, hidden: () => classes.has('hidden') };
}

const checkReply = (folders) => async () =>
  new Response(JSON.stringify({ folders }), { status: 200, headers: { 'content-type': 'application/json' } });

test('recent folders: a successful check with nothing valid forgets the history and hides the picker', async () => {
  const { nextFolderHistory, refreshRecentFolders } = await import('../src/public/assets/recent-folders.js');
  assert.deepEqual(nextFolderHistory(['A', 'B'], null), { history: ['A', 'B'], show: [], changed: false });
  assert.deepEqual(nextFolderHistory(['A', 'B'], []), { history: [], show: [], changed: true });
  assert.deepEqual(nextFolderHistory(['A', 'B'], ['B']), { history: ['B'], show: ['B'], changed: true });

  const dom = installDom(checkReply([]));
  dom.store.set('ahub_recent_working_folders', JSON.stringify(['E:\\gone', 'E:\\also-gone']));
  await refreshRecentFolders();
  assert.equal(dom.store.has('ahub_recent_working_folders'), false, 'history forgotten');
  assert.equal(dom.hidden(), true, 'picker hidden, no lone "Clear" option');

  const partial = installDom(checkReply(['E:\\kept']));
  partial.store.set('ahub_recent_working_folders', JSON.stringify(['E:\\kept', 'E:\\gone']));
  await refreshRecentFolders();
  assert.deepEqual(JSON.parse(partial.store.get('ahub_recent_working_folders')), ['E:\\kept'], 'pruned to valid folders');
  assert.equal(partial.hidden(), false);
  assert.deepEqual(partial.select.options.map((o) => o.value), ['', 'E:\\kept', 'clear']);
});

test('recent folders: a failed check keeps the history untouched', async () => {
  const { refreshRecentFolders } = await import('../src/public/assets/recent-folders.js');
  const dom = installDom(async () => {
    throw new TypeError('fetch failed');
  });
  const saved = JSON.stringify(['E:\\work', 'E:\\other']);
  dom.store.set('ahub_recent_working_folders', saved);
  await refreshRecentFolders();
  assert.equal(dom.store.get('ahub_recent_working_folders'), saved, 'history kept when the hub cannot check');
  assert.equal(dom.hidden(), true, 'nothing unverified is offered');

  const serverError = installDom(async () => new Response(JSON.stringify({ error: 'boom' }), { status: 500, headers: { 'content-type': 'application/json' } }));
  serverError.store.set('ahub_recent_working_folders', saved);
  await refreshRecentFolders();
  assert.equal(serverError.store.get('ahub_recent_working_folders'), saved, 'an HTTP error is a failed check too');
});

test('grouped room messages keep the edited indicator', () => {
  const state = { agents: [{ id: 'human', metadata: {} }], channel: 'general', publicConfig: { defaultHuman: 'human' }, threadData: null, currentSender: 'human' };
  const msg = {
    seq: 7, channel: 'general', sender: 'human', to: [], mentions: [], reply_to: null, reply_count: 0, kind: 'chat', subject: '',
    body: 'second line in a group', files: [], meta: {}, pinned: false, reactions: {}, created_at: '2026-11-27T10:00:00Z',
    edited_at: '2026-11-27T10:05:00Z', delivered_to: [{ agent: 'codex', at: '2026-11-27T10:00:00Z', origin: 'send' }],
  };
  const grouped = renderMessageHtml(msg, state, { grouped: true });
  assert.match(grouped, /msg-edited-detail/, 'the disclosure survives grouping');
  assert.match(grouped, /notified @codex \(mention removed in edit\)/);
  const plainGrouped = renderMessageHtml({ ...msg, edited_at: null }, state, { grouped: true });
  assert.doesNotMatch(plainGrouped, /msg-head/, 'unedited grouped rows stay compact');
});

test('channel context menu protects #general and offers full actions for custom, unread, and archived channels', () => {
  const noop = () => {};
  const callbacks = {
    onMarkRead: noop,
    onEditTopic: noop,
    onToggleArchive: noop,
    onCopyName: noop,
    onSettings: noop,
    onDelete: noop,
  };
  assert.deepEqual(buildChannelMenuItems({ name: 'all' }, { callbacks }), []);

  const generalIds = buildChannelMenuItems({ name: 'general', archived: false }, { unread: 0, callbacks }).map((i) => i.id);
  assert.deepEqual(generalIds, ['copy-name', 'settings'], 'the owner finds the name and topic in Room settings');

  const customItems = buildChannelMenuItems({ name: 'morpho', archived: false }, { unread: 3, callbacks });
  assert.deepEqual(customItems.map((i) => i.id), ['mark-read', 'archive', 'copy-name', 'settings', 'delete']);
  const del = customItems.find((i) => i.id === 'delete');
  assert.equal(del.danger, true);
  assert.equal(del.separatorBefore, true);

  const archivedItems = buildChannelMenuItems({ name: 'old-room', archived: true }, { unread: 0, callbacks });
  assert.ok(archivedItems.some((i) => i.id === 'unarchive' && /Unarchive/.test(i.label)));

  const teammateIds = buildChannelMenuItems({ name: 'morpho', archived: false }, { unread: 3, callbacks, owner: false }).map((i) => i.id);
  assert.deepEqual(teammateIds, ['mark-read', 'topic', 'copy-name'], 'a teammate can only change the topic');
});

test('slash commands parse model/effort/speed/context/mode, refuse silent yolo, and ignore normal paths', () => {
  const ctx = { defaultAgentId: 'claude-1', managedIds: ['claude-1', 'codex-1'] };
  assert.equal(parseSlashCommand('hello world', ctx), null);
  assert.equal(parseSlashCommand('/api/messages', ctx), null, 'URL paths are not slash commands');
  assert.equal(parseSlashCommand('/unknown foo', ctx), null);

  assert.deepEqual(parseSlashCommand('/effort high', ctx).patch, { effort: 'high' });
  assert.equal(parseSlashCommand('/effort @codex-1 xhigh', ctx).agentId, 'codex-1');
  assert.deepEqual(parseSlashCommand('/model default', ctx).patch, { model: '' });
  assert.deepEqual(parseSlashCommand('/speed fast', ctx).patch, { speed: 'fast' });
  assert.deepEqual(parseSlashCommand('/context 1m', ctx).patch, { context: '1m' });
  assert.deepEqual(parseSlashCommand('/mode auto-edits', ctx).patch, { approvalMode: 'auto-edits' });

  const yolo = parseSlashCommand('/mode yolo', ctx);
  assert.equal(yolo.requiresConfirmation, true);
  assert.equal(yolo.patch, undefined, 'never silently grant yolo via slash command');

  assert.match(parseSlashCommand('/effort bogus', ctx).error, /Unknown effort/);
  assert.equal(parseSlashCommand('/board', ctx).command, 'board');
  assert.equal(parseSlashCommand('/memory remember pinned hash', ctx).value, 'remember pinned hash');

  const acCmds = matchSlashCommands('/ef');
  assert.deepEqual(acCmds.map((c) => c.title), ['/effort']);
  const acVals = matchSlashCommands('/effort @codex-1 x');
  assert.deepEqual(acVals.map((c) => c.insert), ['/effort @codex-1 xhigh']);
});

test('inline Kitchen Bar targets mentioned chef, gates controls by native harness, and surfaces detected CLIs', () => {
  const providerInfo = {
    providers: [
      { id: 'claude', label: 'Claude Code', command: 'claude', detected: { found: true }, models: ['', 'opus', 'sonnet'], efforts: ['', 'low', 'high'], speeds: ['standard', 'fast'], contexts: ['default', '1m'], approvalModes: ['ask', 'auto-edits', 'yolo'] },
      { id: 'codex', label: 'Codex CLI', command: 'codex', detected: { found: true }, models: [''], efforts: ['', 'minimal', 'xhigh'], speeds: ['standard'], contexts: ['default'], approvalModes: ['read-only', 'auto-edits'] },
    ],
  };

  // Empty state shows detected local CLIs
  const discovery = renderKitchenBar({ managedAgents: [], providerInfo, runnersEnabled: true });
  assert.match(discovery, /Detected CLIs/);
  assert.match(discovery, /data-quick-add-provider="claude"/);
  assert.match(discovery, /data-quick-add-provider="codex"/);

  const claudeChef = { config: { id: 'claude-1', provider: 'claude', model: 'opus', effort: 'high', speed: 'fast', context: '1m', approvalMode: 'ask', enabled: true }, state: { status: 'idle', session_id: 'ses_123' } };
  const codexChef = { config: { id: 'codex-1', provider: 'codex', model: '', effort: 'xhigh', speed: 'standard', context: 'default', approvalMode: 'auto-edits', enabled: true }, state: { status: 'idle', session_id: null } };

  const targeted = resolveActiveChef('hey @codex-1 check this', { selectedChefId: 'claude-1', managedAgents: [claudeChef, codexChef] });
  assert.equal(targeted.config.id, 'codex-1');

  const codexBar = renderKitchenBar({ chef: codexChef, managedAgents: [claudeChef, codexChef], providerInfo, runnersEnabled: true });
  assert.match(codexBar, /data-kitchen-field="effort"/);
  assert.doesNotMatch(codexBar, /data-kitchen-field="speed"/, 'Codex hides unsupported speed picker');
  assert.doesNotMatch(codexBar, /data-kitchen-field="context"/, 'Codex hides unsupported 1m context picker');

  const claudeBar = renderKitchenBar({ chef: claudeChef, managedAgents: [claudeChef, codexChef], providerInfo, runnersEnabled: true });
  assert.match(claudeBar, /data-kitchen-field="speed"/);
  assert.match(claudeBar, /data-kitchen-field="context"/);
  assert.match(claudeBar, /Timed full auto…/);
});

test('context meter distinguishes estimates from reported windows on streams, snapshots and replies', () => {
  const chef = { config: { id: 'writer', model: 'opus', provider: 'claude' }, state: {} };
  const live = { contextUsed: 223458, contextWindow: 200000, contextPct: 100, contextWindowSource: 'estimate' };
  const bar = (usage) => renderKitchenBar({ chef, managedAgents: [chef], runnersEnabled: true, liveRun: { usage_live: usage } });
  assert.match(bar(live), /tokens.*percentage is unavailable/);
  assert.doesNotMatch(bar(live), /112%|100%|is-warn|data-compact-agent/);
  assert.equal(contextReading({ ...live, contextWindowSource: 'provider' }).pct, null);
  assert.equal(contextReading({ ...live, contextUsed: 10000 }).pct, null);
  const confirmed = { ...live, contextWindow: 1000000, contextWindowSource: 'provider' };
  assert.match(bar(confirmed), /data-context-agent="writer"/);
  assert.match(bar(confirmed), /Last input 22%/);
  assert.match(bar(confirmed), /value="22\.3458/);
  assert.equal(contextReading({ usage_live: confirmed }).label, '22%');
  assert.equal(contextReading({ ...confirmed, contextWindowSource: 'configured' }).label, '≈22%');
  assert.equal(contextReading({ context_used: 200, context_window: 1000 }).label, '≈20%');
  assert.equal(contextReading({ pct: 112 }), null);
  assert.equal(contextReading({ pct: 40 }).label, '≈40%');
  assert.equal(contextReading({ contextUsed: 0, contextPct: 0 }), null);
  for (const [pct, tone] of [[69, ''], [70, 'is-warn'], [85, 'is-high'], [95, 'is-exceeded']]) {
    assert.equal(contextReading({ ...confirmed, contextUsed: pct * 10000 }).tone, tone);
  }
});

test('context boundaries use exact ratios and never round a partial window to full or empty', () => {
  const reading = contextUsed => contextReading({ contextUsed, contextWindow: 1000000, contextWindowSource: 'provider' });
  for (const [used, label, tone] of [
    [1, '<1%', ''], [695000, '70%', ''], [845000, '85%', 'is-warn'], [945000, '95%', 'is-high'],
    [995000, '>99%', 'is-exceeded'], [1000000, '100%', 'is-exceeded'],
  ]) {
    assert.equal(reading(used).label, label);
    assert.equal(reading(used).tone, tone);
  }
  assert.equal(reading(1000001).pct, null);
  for (const malformed of [0, -1, NaN, Infinity, '1.1', true, [1]]) assert.equal(reading(malformed), null);
  assert.equal(contextReading({ contextKind: 'window', contextUsed: 3, contextWindow: 10 }).kind, 'Context used');
});

test('composer takes only the matching session, never a historical message or a stale handle', () => {
  const agent = { id: 'writer', uid: 'writer-1', model: 'opus' };
  const saved = {
    agent_id: agent.id, instance_uid: agent.uid, channel: 'general', model: 'claude-opus-4-6',
    revision: 'turn-a', can_compact: true, usage_live: { contextPct: 23.9 },
  };
  const live = { agent: 'writer', channel: 'other', usage_live: { pct: 93 } };
  assert.equal(channelContext(agent, 'general', null, saved).revision, 'turn-a');
  assert.equal(channelContext(agent, 'general', live, saved).revision, null);
  assert.equal(channelContext(agent, 'other', live, saved).pct, 93);
  assert.equal(channelContext(agent, 'other', { ...live, instance_uid: 'retired' }, saved), null);
  assert.equal(channelContext(agent, 'other', { ...live, usage_live: null }, saved), null);
  assert.equal(channelContext(agent, 'other', null, saved), null);
  assert.equal(channelContext({ ...agent, uid: 'writer-2' }, 'general', null, saved), null);
  assert.equal(channelContext(agent, 'general', null, { ...saved, can_compact: false }).revision, null);
  assert.equal(channelContext(agent, 'general', null, [{ sender: 'writer', channel: 'general', meta: saved }]), null);
});

test('Agent Kitchen Inspector renders native harness telemetry for managed and external sessions safely', () => {
  const managedHtml = renderKitchenInspector({
    agent: agent('claude-1', { display_name: 'Solidity Reviewer', status: 'online' }),
    managed: {
      config: { id: 'claude-1', provider: 'claude', model: 'opus', effort: 'high', speed: 'fast', context: '1m', approvalMode: 'ask', cwd: 'E:\\work\\<repo>' },
      state: { status: 'idle', session_id: 'ses_abc123', mcp: { loads: ['agent-hub'] } },
    },
    claims: [{ scope_key: 'k1', target: 'Audit Vault', owner: 'claude-1', status: 'active', project: 'morpho', updated_at: new Date().toISOString() }],
    runs: [{ id: 'r1', status: 'done', channel: 'general', reply_seq: 42, cost_usd: 0.024, started_at: '2026-11-28T01:00:00Z', ended_at: '2026-11-28T01:00:12Z', created_at: '2026-11-28T01:00:00Z' }],
    memory: [{ id: 1, scope: 'private', content: 'Check <script> bounds' }],
  });
  assert.match(managedHtml, /kitchen-spec-val">Claude Code</);
  assert.match(managedHtml, /ses_abc123/);
  assert.match(managedHtml, /E:\\work\\&lt;repo&gt;/);
  assert.match(managedHtml, /Audit Vault/);
  assert.match(managedHtml, /#42/);
  assert.equal(managedHtml.toLowerCase().includes('<script'), false);

  const extHtml = renderKitchenInspector({
    agent: agent('astra', { display_name: 'Astra', client: 'codex', model: 'GPT-6.2', focus: 'Desktop shell', status: 'working' }),
    managed: null,
    recentMessages: [{ seq: 99, channel: 'general', sender: 'astra', body: 'Tests passed', created_at: '2026-11-28T01:00:00Z' }],
  });
  assert.match(extHtml, /<span class="kitchen-spec-key">App<\/span><span class="kitchen-spec-val">codex<\/span>/);
  assert.match(extHtml, /Desktop shell/);
  assert.match(extHtml, /#99/);
});

test('Routines explain server time, show actual triggers and keep failed output visible', async () => {
  const { renderAutomationsView, scheduleExpression } = await import('../src/public/assets/automations-ui.js');
  assert.equal(scheduleExpression('daily', '00:00'), '0 0 * * *');
  assert.equal(scheduleExpression('weekdays', '09:05'), '5 9 * * 1-5');
  assert.equal(scheduleExpression('monday', '23:59'), '59 23 * * 1');
  assert.equal(scheduleExpression('custom', '', ' @hourly '), '@hourly');
  assert.equal(scheduleExpression('daily', ''), '');
  assert.equal(scheduleExpression('daily', '24:60'), '');
  const options = {
    status: { cronActive: false, timeZone: 'Australia/Perth', watching: [], inFlight: ['manual'] },
    automations: [
      { name: 'Morning', id: 'week', trigger_type: 'cron', cron_expr: '5 9 * * 1-5', prompt: '<hello>' },
      { name: 'Manual', id: 'manual', trigger_type: 'manual' },
      { name: 'Watch', id: 'watch', trigger_type: 'file_watch', watch_glob: 'src/*.js' },
      { name: 'Incoming', id: 'web', trigger_type: 'webhook' },
    ],
    showCreateForm: true,
  };
  const html = renderAutomationsView(options);
  assert.match(html, /Weekdays at 09:05 · Australia\/Perth/);
  assert.match(html, /Scheduler off/);
  assert.match(html, /data-auto-run="manual" disabled/);
  assert.match(html, /Watch inactive/);
  assert.match(html, /Incoming webhook/);
  assert.match(html, /&lt;hello&gt;/);
  assert.doesNotMatch(html, /on_turn_done<|<hello>|>Active<.*>Morning</);
  const output = renderAutomationsView({
    activeTab: 'inbox',
    runs: [{ status: 'failed', output: 'a'.repeat(1400) + 'final line', error: 'Missing <link>', message_seq: 4, channel: 'release' }],
  });
  assert.match(output, /Missing &lt;link&gt;/);
  assert.match(output, /final line/);
  assert.match(output, /data-run-channel="release"/);
  assert.match(renderAutomationsView({ unavailable: ['routines'] }), /Couldn’t load/);
});

test('Routines mark pre-upgrade schedules as paused and offer an explicit choice', async () => {
  const { renderAutomationsView } = await import('../src/public/assets/automations-ui.js');
  const item = {
    id: 'old', name: 'Weekly', trigger_type: 'cron', cron_expr: '0 9 * * 1', next_run_at: '2026-01-01T00:00:00Z',
    action_type: 'command', command: 'review <example>', schedule_review_required: true, enabled: false,
  };
  const html = renderAutomationsView({ automations: [item] });
  assert.match(html, /Paused after upgrade/);
  assert.match(html, /review &lt;example&gt;/);
  assert.match(html, /data-enabled="0">Enable schedule/);
  assert.doesNotMatch(html, /next:|>Active</);
  const active = renderAutomationsView({ automations: [{ ...item, schedule_review_required: false, enabled: true }] });
  assert.doesNotMatch(active, /Paused after upgrade/);
  assert.match(active, /data-enabled="1">Pause/);
});

test('Board uses the current viewer’s receipts, room labels and an explicit completion action', async () => {
  const { renderAutomationsView } = await import('../src/public/assets/automations-ui.js');
  const channel = 'ws_beta__general';
  const handoff = {
    seq: 12, channel, sender: 'atlas', kind: 'handoff', body: 'Check navigation', to: ['atlas-qa'],
    reactions: {}, created_at: '2026-12-10T01:02:03Z',
  };
  const model = (m) => buildBoardModel({ agents: [agent('atlas')], messages: [m], viewer: 'atlas-qa' });
  const opts = { channelLabel: (name) => name === channel ? 'Review & ship' : name };
  const pending = model(handoff);
  assert.equal(pending.humanMentions.length, 1);
  const before = renderBoardView(pending, opts);
  assert.match(before, /data-board-ack="12" aria-label="Acknowledge handoff #12"/);
  assert.match(before, /aria-label="Mention @atlas"/);
  assert.match(before, /#Review &amp; ship/);
  assert.doesNotMatch(before, /#ws_beta__/);
  assert.match(before, /data-board-ch="ws_beta__general"/);
  assert.match(renderAutomationsView({
    channels: [{ name: channel, display_name: 'Review & ship' }],
    automations: [{ name: 'Daily', id: 'daily', channel, schedule: 'daily' }],
  }), /#Review &amp; ship/);

  for (const ack of [
    { acks: [{ agent_id: 'atlas-qa' }] }, { acks: ['atlas-qa'] }, { reactions: { ack: ['atlas-qa'] } },
  ]) {
    const received = model({ ...handoff, ...ack });
    assert.equal(received.humanMentions.length, 0);
    assert.equal(received.openHandoffs.length, 1, 'receipt alone does not complete a handoff');
    const after = renderBoardView(received, opts);
    assert.match(after, /Acknowledged by @atlas-qa/);
    assert.doesNotMatch(after, /data-board-ack="12"/);
    assert.match(after, /data-board-done="12"/);
  }
  const other = model({ ...handoff, acks: [{ agent_id: 'reviewer' }] });
  assert.equal(other.humanMentions.length, 1, 'another reader cannot dismiss my mention');
  const done = model({ ...handoff, reactions: { done: ['atlas-qa'] } });
  assert.equal(done.openHandoffs.length, 0);
  assert.equal(done.recentDone[0].owner, 'atlas-qa');
  assert.match(renderBoardView(done, opts), /Handoff done/);
});

test('Expired work and a failed model are reported consistently across activity views', async () => {
  const { renderSwarmGraph } = await import('../src/public/assets/graph.js');
  const atlas = managedAgent('atlas', 'Review', { status: 'online' });
  const entry = inst('atlas', 'Review', { provider: 'claude' });
  entry.state = { status: 'idle', last_error_kind: 'model_unavailable' };
  const managed = { atlas: entry };
  const claim = { owner: 'atlas', status: 'active', updated_at: new Date().toISOString() };
  const claims = [
    { ...claim, scope_key: 'past-flag', target: 'Old task', expired: true },
    { ...claim, scope_key: 'past-time', target: 'Ended task', expires_at: '2020-01-01T01:00:00Z' },
    { ...claim, scope_key: 'current', target: 'New task' },
  ];
  const model = buildBoardModel({ agents: [atlas], managed, claims });
  assert.equal(model.team[0].claimCount, 1);
  assert.deepEqual(model.activeWork.map((c) => c.scope_key), ['current']);
  assert.match(renderBoardView(model), /Model unavailable/);
  const inspector = renderKitchenInspector({ agent: atlas, managed: entry, claims });
  assert.match(inspector, /Model unavailable/);
  assert.match(inspector, /New task/);
  assert.doesNotMatch(inspector, /Old task|Ended task/);
  const radar = renderSwarmGraph({ agents: [atlas], managed, claims });
  assert.match(radar, /1 scope/);
  assert.match(radar, /Model unavailable/);
  assert.doesNotMatch(radar, /past-flag|past-time/);
  const render = () => renderRosterList([atlas], managed, 'human', { uiMode: 'simple' });
  assert.match(render(), /Model unavailable/);
  entry.state.status = 'running';
  assert.doesNotMatch(render(), /Model unavailable/);
  entry.state.status = 'idle';
  entry.state.last_error_kind = '';
  assert.doesNotMatch(render(), /Model unavailable/);
});

test('an agent that waits for approval is not shown as working, on Radar or in its details', async () => {
  const { renderSwarmGraph } = await import('../src/public/assets/graph.js');
  const builder = managedAgent('builder', 'claude', { status: 'awaiting_approval' });
  const entry = { config: { id: 'builder', provider: 'claude', enabled: true }, state: { status: 'awaiting_approval', mcp: { loads: ['agent-hub'], off: ['figma', 'linear'] } } };
  const radar = renderSwarmGraph({ agents: [builder, agent('neon', { status: 'working' })], managed: { builder: entry } });
  const under = (id) => radar.match(new RegExp(`data-radar-agent="${id}"[^]*?radar-node-sub"[^>]*>([^<]*)<`))[1];
  assert.match(radar, /radar-node[^"]*node-awaiting_approval/);
  assert.equal(under('builder'), 'Needs approval');
  assert.equal(under('neon'), 'Working');

  const live = { run_id: 'r1', agent: 'builder', channel: 'general', status: 'awaiting_approval', started_at: '2026-11-28T03:00:00Z', activity: [] };
  const details = renderKitchenInspector({ agent: builder, managed: entry, liveRun: live, runs: [{ id: 'r1', status: 'awaiting_approval', channel: 'general' }] });
  assert.match(details, /Waits for an approval in the room/);
  assert.doesNotMatch(details, />awaiting_approval<|Thinking…/);
  assert.match(details, /<summary>2 more MCP servers on this computer, not loaded<\/summary>/);
  const mcp = (state, config = {}) => renderKitchenInspector({ agent: builder, managed: { config: { id: 'builder', provider: 'claude', enabled: true, ...config }, state: { status: 'idle', mcp: { loads: ['agent-hub (this hub)'], ...state } } } });
  assert.doesNotMatch(mcp({ off: ['agent-hub (user; Agent Hub entry)'], suppressed_count: 0 }), /not loaded|data-enable-user-mcp/, 'the entry that Agent Hub replaces is not a missing server');
  assert.match(mcp({ off: ['agent-hub (user; Agent Hub entry)', 'figma (user)'], suppressed_count: 1 }), /1 more MCP server on this computer, not loaded[^]*data-enable-user-mcp/);
});

test('Board, Radar and the details give an agent the same status, and people are not called Idle', async () => {
  const { renderSwarmGraph } = await import('../src/public/assets/graph.js');
  const agents = [agent('human'), agent('codex', { client: 'codex', status: 'idle' }), agent('robin', { status: 'idle', metadata: { teammate: true } })];
  const reachability = { agents: [{ id: 'codex', state: 'manual', inbox_only: true }] };
  const radar = renderSwarmGraph({ agents, managed: {}, reachability });
  const under = (id, html = radar) => html.match(new RegExp(`data-radar-agent="${id}"[^]*?radar-node-sub"[^>]*>([^<]*)<`))[1];
  const pill = (html) => html.match(/presence-pill[^]*?<\/span><span>([^<]*)</)[1];
  const board = renderBoardView(buildBoardModel({ agents, reachability }), {});
  const tile = (id) => board.slice(board.indexOf(`data-board-agent="${id}"`));
  const details = (a) => renderKitchenInspector({ agent: a, reach: reachability.agents.find((r) => r.id === a.id) });
  for (const [a, label] of [[agents[1], 'Inbox'], [agents[2], 'Away']]) {
    assert.equal(under(a.id), label);
    assert.equal(pill(tile(a.id)), label);
    assert.equal(pill(details(a)), label);
  }
  // An app that is closed: one that an @mention starts is not shown as offline, one that only reads its inbox is.
  const closed = [agent('grok', { status: 'offline' }), agent('atlas', { status: 'offline' })];
  const reach = [{ id: 'grok', state: 'auto_wake', cli_id: 'grok' }, { id: 'atlas', state: 'manual', inbox_only: true }];
  const closedRadar = renderSwarmGraph({ agents: closed, managed: {}, reachability: { agents: reach } });
  const closedBoard = renderBoardView(buildBoardModel({ agents: closed, reachability: { agents: reach } }), {});
  const people = renderRosterList(closed, {}, 'human', { reachability: { agents: reach } });
  closed.forEach((a, i) => {
    const shown = pill(renderKitchenInspector({ agent: a, reach: reach[i] }));
    assert.equal(shown === 'Offline', a.id === 'atlas');
    assert.equal(under(a.id, closedRadar), shown);
    assert.equal(pill(closedBoard.slice(closedBoard.indexOf(`data-board-agent="${a.id}"`))), shown);
    assert.ok(visibleText(people).includes(shown), `People shows ${shown} for @${a.id}`);
  });
  // A turn goes on after its agent was switched off, so its status counts, not "Disabled".
  const [off, idle] = [agent('builder'), agent('tester')].map((a) => ({ ...a, status: 'offline', metadata: { managed: true } }));
  const run = { run_id: 'r1', agent: 'builder', channel: 'general', status: 'awaiting_approval', started_at: '2026-12-22T10:00:00Z' };
  const switchedOff = (id, live) => ({ config: { id, provider: 'claude', enabled: false }, state: { status: 'disabled' }, run: live });
  const managed = { builder: switchedOff('builder', run), tester: switchedOff('tester') };
  const offBoard = renderBoardView(buildBoardModel({ agents: [off, idle], managed, liveRuns: [run] }), {});
  for (const [a, label, liveRun] of [[off, 'Needs approval', run], [idle, 'Disabled', null]]) {
    assert.equal(pill(renderRosterList([a], managed, 'human')), label);
    assert.equal(under(a.id, renderSwarmGraph({ agents: [a], managed })), label);
    assert.equal(pill(offBoard.slice(offBoard.indexOf(`data-board-agent="${a.id}"`))), label);
    assert.equal(pill(renderKitchenInspector({ agent: a, managed: { ...managed[a.id], run: undefined }, liveRun })), label);
  }
  assert.equal(under('human'), 'You');
  assert.equal(pill(details(agents[0])), 'You');
  assert.match(visibleText(radar), /1 AI on/, 'an app with an inbox counts, people do not');
  const joined = renderSwarmGraph({ agents: [...agents.slice(0, 2), { ...agents[2], status: 'online' }], managed: {}, reachability });
  assert.match(visibleText(joined), /1 AI on/, 'nor does a teammate who is online');

  const forRobin = renderSwarmGraph({ agents, managed: {}, reachability, currentSender: 'robin' });
  assert.equal(under('human', forRobin), 'Owner');
  assert.equal(under('robin', forRobin), 'You');
});

test('Command Board prioritizes approvals, tracks unacked human mentions, and filters completed handoffs', () => {
  const model = buildBoardModel({
    agents: [
      agent('human'),
      agent('neon', { client: 'antigravity', status: 'working', focus: 'Building Board' }),
      managedAgent('claude-1', 'claude', { status: 'working' }),
    ],
    managed: { 'claude-1': inst('claude-1', 'claude') },
    liveRuns: [{ run_id: 'r1', agent: 'claude-1', channel: 'general', status: 'awaiting_approval', started_at: '2026-11-28T03:00:00Z' }],
    approvals: [{ id: 'ap1', run_id: 'r1', agent_id: 'claude-1', tool_name: 'Bash', summary: 'npm test', status: 'pending', created_at: '2026-11-28T03:01:00Z' }],
    claims: [
      { id: 1, scope_key: 's1', target: 'Frontend Board', owner: 'neon', status: 'active', project: 'hub', updated_at: '2026-11-28T03:02:00Z' },
      { id: 2, scope_key: 's2', target: 'Done task', owner: 'neon', status: 'done', project: 'hub', updated_at: '2026-11-28T02:00:00Z' },
    ],
    messages: [
      { seq: 10, channel: 'general', sender: 'neon', kind: 'chat', body: '@human review please', mentions: ['human'], to: [], reactions: {}, created_at: '2026-11-28T03:00:00Z' },
      { seq: 11, channel: 'general', sender: 'neon', kind: 'chat', body: '@human already acked', mentions: ['human'], to: [], reactions: { ack: ['human'] }, created_at: '2026-11-28T03:00:00Z' },
      { seq: 12, channel: 'general', sender: 'neon', kind: 'handoff', subject: 'Open handoff', body: 'Take this', to: ['claude-1'], mentions: [], reactions: {}, created_at: '2026-11-28T03:01:00Z' },
      { seq: 13, channel: 'general', sender: 'neon', kind: 'handoff', subject: 'Closed handoff', body: 'Done', to: ['claude-1'], mentions: [], reactions: { done: ['claude-1'] }, created_at: '2026-11-28T03:01:00Z' },
      { seq: 14, channel: 'general', sender: 'neon', kind: 'decision', subject: 'Pinned ADR', body: 'Use Tauri', pinned: true, reactions: {}, created_at: '2026-11-28T03:02:00Z' },
    ],
    defaultHuman: 'human',
  });
  assert.equal(model.team[0].agent.id, 'claude-1', 'agent awaiting approval sorts first');
  assert.deepEqual(model.humanMentions.map((m) => m.seq), [10], 'acked human mentions are cleared');
  assert.deepEqual(model.openHandoffs.map((m) => m.seq), [12], 'done handoffs leave Open Handoffs');
  assert.equal(model.activeWork.length, 1);
  assert.equal(model.pinnedMessages.length, 1);

  const html = renderBoardView(model, { defaultHuman: 'human', runnersEnabled: true });
  assert.match(html, /<h3>Agents<\/h3>/);
  assert.ok(html.indexOf('Coordination board') < html.indexOf('aria-label="Agents"'));
  const inbox = renderBoardView(buildBoardModel({
    agents: [agent('atlas', { status: 'online', display_name: 'Atlas' })],
    reachability: { agents: [{ id: 'atlas', state: 'manual', inbox_only: true }] },
  }));
  assert.match(inbox, /<strong title="@atlas">@atlas<\/strong>/);
  assert.match(inbox, /Inbox/);
  assert.doesNotMatch(inbox, /\bReady\b/);
  assert.match(html, /data-board-jump-approval="ap1"/);
  assert.match(html, /data-board-pause="1"/);
  assert.match(html, /Frontend Board/);
  assert.match(html, /Open handoff/);
  assert.match(html, /Pinned ADR/);

  const pausedHtml = renderBoardView(model, { defaultHuman: 'human', runnersEnabled: true, paused: true });
  assert.match(pausedHtml, /Agents paused/);
  assert.match(pausedHtml, /data-board-resume="1"/);
});

test('desktop notifications stay opt-in, fire only when hidden/unfocused, and never leak message text', () => {
  assert.equal(shouldNotifyDesktop({ enabled: false, permission: 'granted', hidden: true, focused: false }), false);
  assert.equal(shouldNotifyDesktop({ enabled: true, permission: 'denied', hidden: true, focused: false }), false);
  assert.equal(shouldNotifyDesktop({ enabled: true, permission: 'granted', hidden: false, focused: true }), false);
  assert.equal(shouldNotifyDesktop({ enabled: true, permission: 'granted', hidden: true, focused: false }), true);
  assert.equal(shouldNotifyDesktop({ enabled: true, permission: 'granted', hidden: false, focused: false }), true);

  const note = formatDesktopNotification('owner_mention', { seq: 1216, channel: 'general', sender: 'astra', body: 'SECRET_BODY' });
  assert.match(note.body, /@astra mentioned you in #general \(#1216\)/);
  assert.ok(!note.body.includes('SECRET_BODY'), 'OS notification never echoes message body text');
});

test('detected desktop clients strip handles unavailable, empty, and clickable client lists safely', () => {
  assert.equal(renderDetectedClients({ available: false, clients: [] }), '');
  assert.match(renderDetectedClients({ available: true, checked_at: '2026-11-28T03:32:00Z', clients: [] }), /found no supported AI clients/);
  const html = renderDetectedClients({
    available: true,
    checked_at: '2026-11-28T03:32:00Z',
    clients: ['Claude Code CLI', 'Codex desktop', 'Antigravity', 'Cursor', 'Oh My Pi <CLI>'],
  });
  assert.match(html, /data-detected-tab="claude"[^>]*>Claude Code CLI</);
  assert.match(html, /data-detected-tab="codex"[^>]*>Codex desktop</);
  assert.match(html, /data-detected-tab="antigravity"[^>]*>Antigravity</);
  assert.match(html, /data-detected-tab="cursor"[^>]*>Cursor</);
  assert.match(html, /data-detected-tab="cli"[^>]*>Oh My Pi &lt;CLI&gt;</);
});

test('Kitchen Inspector renders per-run diff toggle and escapes diff lines safely', () => {
  const diff = {
    source: 'codex',
    files: [{ path: 'src/<xss>.mjs', added: 1, deleted: 1 }],
    added: 1,
    deleted: 1,
    truncated: false,
    patch: 'diff --git a/src/<xss>.mjs b/src/<xss>.mjs\n@@ -1 +1 @@\n-old <img onerror=x>\n+new <script>alert(1)</script>',
  };
  const diffHtml = renderRunDiff(diff);
  assert.match(diffHtml, /1 file · \+1 -1/);
  assert.match(diffHtml, /diff-line add/);
  assert.match(diffHtml, /diff-line del/);
  assert.equal(diffHtml.toLowerCase().includes('<script'), false);
  assert.equal(diffHtml.toLowerCase().includes('<img '), false);
  assert.doesNotMatch(diffHtml, /style=/);

  const insp = renderKitchenInspector({
    agent: managedAgent('cx-1', 'codex'),
    managed: inst('cx-1', 'codex'),
    runs: [{ id: 'run_d1', status: 'done', channel: 'general', reply_seq: 55, has_diff: 1, created_at: '2026-11-28T03:50:00Z' }],
    selectedDiffRunId: 'run_d1',
    selectedDiff: diff,
  });
  assert.match(insp, /data-view-run-diff="run_d1"/);
  assert.match(insp, /Hide diff/);
  assert.match(insp, /kitchen-diff-code/);
});

test('structured hub_handoff cards render [SEVERITY · payout], safe source link, and taint/diff run meta safely', () => {
  const handoff = {
    kind: 'card',
    title: 'Dust repayment drain',
    severity: 'high',
    payout_range: '$5k–$25k',
    source_url: 'https://example.com/advisory/1',
    files: ['src/Engine.sol:88'],
    owner: 'claude',
    status: 'verified',
  };
  const msgHtml = renderMessageHtml(
    {
      seq: 500,
      channel: 'sherlock',
      sender: 'neon',
      kind: 'handoff',
      subject: handoff.title,
      body: 'Ready for filing',
      files: handoff.files,
      to: ['claude'],
      mentions: ['claude'],
      delivered_to: [{ agent: 'claude', at: '2026-11-28T04:10:00Z', origin: 'send' }],
      reactions: {},
      created_at: '2026-11-28T04:10:00Z',
      meta: { handoff, managed: true, run_id: 'run_500', provider: 'codex', model: 'gpt-daybreak', taint_guarded: true, diff_files: 2, diff_added: 14, diff_deleted: 3 },
    },
    { agents: [agent('neon'), agent('claude')], channel: 'sherlock', publicConfig: { defaultHuman: 'owner' }, messages: [] },
  );
  assert.match(msgHtml, /\[HIGH · \$5k–\$25k\]/);
  assert.match(msgHtml, /sev-high/);
  assert.match(msgHtml, /href="https:\/\/example\.com\/advisory\/1"/);
  assert.match(msgHtml, /auto-approval off \(not started by you\)/);
  assert.match(msgHtml, /2 files \(\+14 -3\)/);

  // Defense-in-depth: javascript: URLs never become clickable hrefs even if injected into stored meta
  const unsafeHtml = renderMessageHtml(
    {
      seq: 501,
      channel: 'general',
      sender: 'neon',
      kind: 'handoff',
      body: 'test',
      files: [],
      to: [],
      mentions: [],
      delivered_to: [],
      reactions: {},
      created_at: '2026-11-28T04:11:00Z',
      meta: { handoff: { kind: 'verdict', severity: 'critical', source_url: 'javascript:alert(1)' } },
    },
    { agents: [agent('neon')], channel: 'general', publicConfig: { defaultHuman: 'owner' }, messages: [] },
  );
  assert.doesNotMatch(unsafeHtml, /javascript:/);
});

test('Phase 3A: Kitchen Inspector renders read-only terminal output (live & persisted) and Command Board renders CSP-safe usage meters', () => {
  const output = {
    chunks: [
      { tool: 'exec_command', stream: 'stdout', text: 'PASS 12/12 <ok>\n' },
      { tool: 'exec_command', stream: 'stderr', text: 'warn: <script>x</script>\n' },
    ],
    truncated: true,
  };
  const termHtml = renderRunOutput(output, { live: true });
  assert.match(termHtml, /Live output \(cut short\)/);
  assert.match(termHtml, /term-stream-stderr/);
  assert.match(termHtml, /&lt;ok&gt;/);
  assert.equal(termHtml.toLowerCase().includes('<script'), false);
  assert.doesNotMatch(termHtml, /style=/);

  const usage = {
    days: 7,
    totals: { spent_usd: 1.45, runs: 14, input_tokens: 45200, output_tokens: 12300, today_usd: 0.85, today_runs: 6 },
    daily: [
      { date: '2026-11-22', spent_usd: 0, runs: 0 },
      { date: '2026-11-28', spent_usd: 0.85, runs: 6 },
    ],
    by_agent: [
      { agent_id: 'cx-1', spent_usd: 1.45, runs: 14, input_tokens: 45200, output_tokens: 12300, today_usd: 0.85, today_runs: 6, daily_budget_usd: 1.0, exceeded: false },
      { agent_id: 'cl-2', spent_usd: 2.1, runs: 5, input_tokens: 5000, output_tokens: 2000, today_usd: 2.1, today_runs: 5, daily_budget_usd: 2.0, exceeded: true },
    ],
  };

  const insp = renderKitchenInspector({
    agent: managedAgent('cx-1', 'codex'),
    managed: inst('cx-1', 'codex'),
    liveRun: { run_id: 'run_live', channel: 'general', status: 'running', started_at: '2026-11-28T05:00:00Z', activity: [], output_tail: output.chunks, output_truncated: false },
    runs: [{ id: 'run_o1', status: 'done', channel: 'general', reply_seq: 60, has_output: 1, input_tokens: 1500, output_tokens: 500, created_at: '2026-11-28T04:50:00Z' }],
    selectedOutputRunId: 'run_o1',
    selectedOutput: output,
    usage,
  });
  assert.match(insp, /Live output/);
  assert.match(insp, /data-view-run-output="run_o1"/);
  assert.match(insp, /Hide output/);
  assert.match(insp, /2\.0k tok/);
  assert.match(insp, /\$0\.85 of the \$1\.00 daily cap/);
  assert.doesNotMatch(insp, /style=/);

  const panel = renderUsagePanel(usage, { paused: false });
  assert.match(panel, /Cost &amp; Usage \(7d\)/);
  assert.match(panel, /57\.5k/);
  assert.match(panel, /class="usage-meter is-warn"/);
  assert.match(panel, /class="usage-meter is-exceeded"/);
  assert.match(panel, /Cap hit/);
  assert.doesNotMatch(panel, /style=/);
  assert.match(visibleText(panel), /11-22 \$0\.00 0 runs 11-28 \$0\.85 6 runs All sessions\./, 'the folded part shows each day');
});

test('Phase 3B: Kitchen Inspector surfaces worktree and pinned read-only folders, and Command Board shows low-disk warnings only when triggered', () => {
  assert.equal(renderDiskAlert({ status: 'ok', warnings: [] }), '');
  const warnHtml = renderDiskAlert({
    status: 'critical',
    warnings: [{ level: 'critical', message: 'E:\\ (Hub data) is low on disk space: 1.2 GiB free (1.0%)' }],
  });
  assert.match(warnHtml, /board-disk-alert is-critical/);
  assert.match(warnHtml, /Critical disk space/);
  assert.match(warnHtml, /1\.2 GiB free/);
  assert.doesNotMatch(warnHtml, /style=/);

  const insp = renderKitchenInspector({
    agent: managedAgent('wt-1', 'codex'),
    managed: {
      config: { id: 'wt-1', provider: 'codex', approvalMode: 'ask', cwd: 'E:\\repo', worktree: true, readOnlyDirs: ['E:\\pinned\\vault'] },
      state: { status: 'idle', worktree: { exists: true, path: 'E:\\data\\runners\\wt-1\\worktree', branch: 'ahub/wt-1', head: 'abc1234', dirty: true, files_changed: 2 } },
    },
  });
  assert.match(insp, /Git worktree/);
  assert.match(insp, /ahub\/wt-1 · 2 changed/);
  assert.match(insp, /Read-only folders/);
  assert.match(insp, /E:\\pinned\\vault/);
  assert.doesNotMatch(insp, /style=/);
});

test('Phase 3C: Kitchen Inspector lists saved hub approval rules with revoke controls and escapes patterns safely', () => {
  const insp = renderKitchenInspector({
    agent: managedAgent('cl-1', 'claude'),
    managed: inst('cl-1', 'claude'),
    rules: [
      { id: 'rul_abc1', agent_id: 'cl-1', tool_name: 'Bash', pattern: 'npm test <safe>*', cwd_prefix: 'E:\\repo' },
      { id: 'rul_abc2', agent_id: '*', tool_name: 'exec_command', pattern: 'forge test', cwd_prefix: '' },
    ],
  });
  assert.match(insp, /Saved approval rules/);
  assert.match(insp, /npm test &lt;safe&gt;\*/);
  assert.match(insp, /all agents/);
  assert.match(insp, /data-delete-rule="rul_abc1"/);
  assert.match(insp, /data-delete-rule="rul_abc2"/);
  assert.doesNotMatch(insp, /style=/);
});

test('Phase 3D: /compare slash command, side-by-side Compare Deck, ultra effort, and run diff Revert button render cleanly', () => {
  const ctx = { defaultAgentId: 'claude-1', managedIds: ['claude-1', 'codex-1'] };
  assert.deepEqual(parseSlashCommand('/effort @codex-1 ultra', ctx).patch, { effort: 'ultra' });

  const cmp = parseSlashCommand('/compare @claude-1 @codex-1 Check rounding edge case', ctx);
  assert.equal(cmp.command, 'compare');
  assert.deepEqual(cmp.agents, ['claude-1', 'codex-1']);
  assert.equal(cmp.value, 'Check rounding edge case');
  assert.match(parseSlashCommand('/compare @claude-1 only one agent', ctx).error, /Usage:/);

  const root = {
    seq: 800,
    channel: 'general',
    sender: 'owner',
    kind: 'chat',
    body: '@claude-1 @codex-1\n\nCheck rounding',
    meta: { compare: { id: 'cmp_1', agents: ['claude-1', 'codex-1'], prompt: 'Check rounding' } },
    reply_count: 1,
    reactions: {},
    files: [],
    created_at: '2026-11-28T05:25:00Z',
  };
  const state = { agents: [agent('owner'), agent('claude-1'), agent('codex-1')], channel: 'general', publicConfig: { defaultHuman: 'owner' }, messages: [] };
  const rootHtml = renderMessageHtml(root, state);
  assert.match(rootHtml, /Compare · 2 agents/);
  assert.match(rootHtml, /Compare replies \(1\/2\)/);

  const grid = renderCompareGrid(
    root,
    [{ seq: 801, sender: 'claude-1', body: 'Rounds down cleanly', created_at: '2026-11-28T05:25:10Z', meta: {} }],
    state,
  );
  assert.match(grid, /compare-grid/);
  assert.match(grid, /Rounds down cleanly/);
  assert.match(grid, /Waiting for @codex-1 to reply/);
  assert.doesNotMatch(grid, /style=/);

  const diff = { files: [{ path: 'a.js', added: 1, deleted: 0 }], added: 1, deleted: 0, truncated: false, patch: '--- a/a.js\n+++ b/a.js\n@@ -1 +1,2 @@\n x\n+y' };
  assert.match(renderRunDiff(diff, { runId: 'run_r1' }), /data-revert-run-diff="run_r1"/);
  assert.doesNotMatch(renderRunDiff({ ...diff, revert_blocked: 'Another agent worked here.' }, { runId: 'run_r1' }), /data-revert-run-diff/);
  assert.match(renderRunDiff({ ...diff, revert_blocked: 'Another agent worked here.' }, { runId: 'run_r1' }), /data-revert-blocked="Another agent worked here\."/);
  assert.match(renderRunDiff({ ...diff, reverted_at: '2026-11-28T05:26:00Z' }, { runId: 'run_r1' }), />Reverted</);
  assert.doesNotMatch(renderRunDiff({ ...diff, truncated: true }, { runId: 'run_r1' }), /data-revert-run-diff/, 'never offer automated revert on truncated patches');
});

test('Phase 4B: Connect Apps scoped token list escapes safely and buildConnectSnippet embeds scoped tokens cleanly', () => {
  const emptyHtml = renderScopedTokensList([]);
  assert.match(emptyHtml, /No per-app tokens/);

  const listHtml = renderScopedTokensList([
    { id: 7, agent_id: 'codex', label: 'Laptop <work>', token_prefix: 'ahub_ag_123456', created_at: '2026-11-28T05:00:00Z', last_used_at: '2026-11-28T05:30:00Z', active: true },
    { id: 8, agent_id: 'claude', label: 'Old key', token_prefix: 'ahub_ag_abcdef', created_at: '2026-11-27T05:00:00Z', revoked_at: '2026-11-28T01:00:00Z', active: false },
  ]);
  assert.match(listHtml, /@codex/);
  assert.match(listHtml, /Laptop &lt;work&gt;/);
  assert.match(listHtml, /data-revoke-token="7"/);
  assert.doesNotMatch(listHtml, /data-revoke-token="8"/, 'revoked tokens must not show Revoke button');
  assert.match(listHtml, /Revoked/);
  assert.doesNotMatch(listHtml, /style=/);

  const cfg = { rootDir: 'E:\\agent-hub', baseUrl: 'http://127.0.0.1:18790' };
  const plainClaude = buildConnectSnippet('claude', 'claude', cfg);
  assert.doesNotMatch(plainClaude.code, /AGENT_HUB_TOKEN/);
  const scopedClaude = buildConnectSnippet('claude', 'claude', cfg, 'ahub_ag_testtoken1234567890');
  assert.match(scopedClaude.code, /"AGENT_HUB_TOKEN": "ahub_ag_testtoken1234567890"/);
  const scopedCodex = buildConnectSnippet('codex', 'codex', cfg, 'ahub_ag_testtoken1234567890');
  assert.match(scopedCodex.code, /\[mcp_servers\.agent-hub\.env\]/);
  assert.match(scopedCodex.code, /AGENT_HUB_TOKEN = "ahub_ag_testtoken1234567890"/);
  const scopedHttp = buildConnectSnippet('http', 'codex', cfg, 'ahub_ag_testtoken1234567890');
  assert.match(scopedHttp.code, /Authorization: Bearer ahub_ag_testtoken1234567890/);

  // Phase 4C: BYO fallback_from run meta disclosure
  const fbMsg = {
    seq: 901,
    channel: 'general',
    sender: 'byo-1',
    kind: 'chat',
    body: 'Backup model replied',
    meta: { managed: true, run_id: 'run_fb1', provider: 'openai-compat', model: 'backup-m', fallback_from: 'primary-m' },
    reactions: {},
    files: [],
    created_at: '2026-11-28T05:55:00Z',
  };
  const fbHtml = renderMessageHtml(fbMsg, { agents: [agent('byo-1')], channel: 'general', publicConfig: { defaultHuman: 'owner' }, messages: [] });
  assert.match(fbHtml, /backup-m · fallback from primary-m/);
});

test('Phase 4D: Command Board renders supervised background jobs panel, status pills, logs, and escapes commands safely', () => {
  const html = renderJobsPanel(
    [
      { id: 'job_1', name: 'Test Watcher <v2>', command: 'npm', args: ['test'], restart_policy: 'on-failure', interval_sec: 0, status: 'running', pid: 4321, restart_count: 1, auto_start: true },
      { id: 'job_2', name: 'Daily Sync', command: 'node', args: ['sync.mjs'], restart_policy: 'never', interval_sec: 60, status: 'stopped', pid: null, last_exit_code: 0, restart_count: 0, auto_start: false },
    ],
    {
      selectedJobId: 'job_1',
      selectedJobLogs: [{ at: '2026-11-28T06:00:00Z', stream: 'stdout', text: 'Watching <files>...' }],
    },
  );
  assert.match(html, /<h3>Background Jobs<\/h3>/);
  assert.match(html, /Test Watcher &lt;v2&gt;/);
  assert.match(html, /pid 4321/);
  assert.match(html, /data-job-action="stop"/);
  assert.match(html, /data-job-action="start"/);
  assert.match(html, /Watching &lt;files&gt;\.\.\./);
  assert.doesNotMatch(html, /style=/);

  // Phase 4E: Content-hash stamped claim badge renders safely
  const claimsHtml = renderClaimsList([
    { id: 12, scope_key: 'repo:vault', project: 'demo', target: 'Vault.sol', owner: 'codex', status: 'active', file_path: 'E:\\repo\\<Vault>.sol', content_hash: 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890', updated_at: '2026-11-28T06:00:00Z' },
  ]);
  assert.match(claimsHtml, /sha256:abcdef12/);
  assert.match(claimsHtml, /&lt;Vault&gt;\.sol/);
  assert.doesNotMatch(claimsHtml, /style=/);
});

test('Phase 5C: Mobile bottom nav, PWA companion markup, and strict CSP compliance in index.html & sw.js', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const html = fs.readFileSync(path.join(root, 'src/public/index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(root, 'src/public/sw.js'), 'utf8');

  assert.match(html, /id="mobileBottomNav"/);
  assert.match(html, /id="installPwaBtn"/);
  assert.match(html, /id="updateAvailableBtn"/);
  assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/);
  assert.doesNotMatch(html, /\sstyle=/i, 'index.html must contain zero inline style attributes');
  assert.doesNotMatch(html, /\son[a-z]+=/i, 'index.html must contain zero inline event handlers');
  assert.match(sw, /isDynamicPath/);
  assert.match(sw, /ahub-shell-/);
});

test('draft storage preserves blind mode across reloads without changing ordinary drafts or other workspaces', () => {
  const memory = new Map();
  const storage = { getItem: (key) => memory.get(key), setItem: (key, val) => memory.set(key, val), removeItem: (key) => memory.delete(key) };
  saveChannelDraft(storage, 'general', '@atlas Work in progress', 'default', { blind: true });
  saveChannelDraft(storage, 'general', '@atlas Ordinary', 'other');
  const loaded = loadDrafts(storage);
  assert.equal(isBlindDraft(loaded, 'general'), true);
  assert.equal(getChannelDraft(loaded, 'general'), '@atlas Work in progress');
  assert.equal(getChannelDraft(loaded, 'general', 'other'), '@atlas Ordinary');
  assert.equal(isBlindDraft(loaded, 'general', 'other'), false);
  assert.equal(isBlindDraft(loaded, 'other'), false);
  saveChannelDraft(storage, 'general', 'Regular');
  assert.equal(isBlindDraft(loadDrafts(storage), 'general'), false);
  saveChannelDraft(storage, 'general', '', 'default', { blind: true });
  assert.equal(getChannelDraft(loadDrafts(storage), 'general'), '');
});

test('Phase 6B: Human daily-driver UX helpers (window title, drafts, auto-rows, ArrowUp edit, @mentions, #seq jump)', () => {
  assert.equal(formatWindowTitle({ hubName: 'Agent Hub', approvals: 0, unread: 0 }), 'Agent Hub');
  assert.equal(formatWindowTitle({ hubName: 'Agent Hub', approvals: 0, unread: 5 }), '(5) Agent Hub');
  assert.equal(formatWindowTitle({ hubName: 'Agent Hub', approvals: 2, unread: 0 }), '(!2) Agent Hub');
  assert.equal(formatWindowTitle({ hubName: 'Agent Hub', approvals: 2, unread: 5 }), '(!2 · 5) Agent Hub');

  const backing = new Map();
  const storage = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => backing.set(k, String(v)),
    removeItem: (k) => backing.delete(k),
  };
  assert.deepEqual(loadDrafts(storage), {});
  saveChannelDraft(storage, 'general', 'Hey @claude check #42');
  saveChannelDraft(storage, 'morpho', 'Draft note');
  assert.deepEqual(loadDrafts(storage), { general: 'Hey @claude check #42', morpho: 'Draft note' });
  saveChannelDraft(storage, 'general', '   ');
  assert.deepEqual(loadDrafts(storage), { morpho: 'Draft note' });
  saveChannelDraft(storage, 'morpho', '');
  assert.equal(backing.size, 0, 'clearing last draft cleans up storage key');

  assert.equal(computeTextareaRows(''), 2);
  assert.equal(computeTextareaRows('line1\nline2\nline3\nline4'), 4);
  assert.equal(computeTextareaRows('a\n'.repeat(20), { minRows: 2, maxRows: 8 }), 8);

  const msgs = [
    { seq: 10, sender: 'owner', body: 'first' },
    { seq: 11, sender: 'claude', body: 'reply' },
    { seq: 12, sender: 'owner', body: 'deleted one', deleted_at: '2026-11-28T00:00:00Z' },
    { seq: 13, sender: 'owner', body: 'latest' },
  ];
  assert.equal(findLastEditableSeq(msgs, 'owner'), 13);
  assert.equal(findLastEditableSeq(msgs.slice(0, 3), 'owner'), 10);
  assert.equal(findLastEditableSeq(msgs, 'nobody'), null);

  assert.equal(messageMentionsActor({ mentions: ['owner'], to: [], meta: {} }, 'owner'), true);
  assert.equal(messageMentionsActor({ mentions: [], to: ['owner'], meta: {} }, 'owner'), true);
  assert.equal(messageMentionsActor({ mentions: [], to: [], meta: { mention_all: true } }, 'owner'), true);
  assert.equal(messageMentionsActor({ mentions: ['claude'], to: [], meta: {} }, 'owner'), false);

  assert.equal(parseSeqJumpQuery('#1342'), 1342);
  assert.equal(parseSeqJumpQuery('# 42'), 42);
  assert.equal(parseSeqJumpQuery('general'), null);
  assert.equal(parseSeqJumpQuery('#abc'), null);

  assert.equal(isEditableTarget({ tagName: 'TEXTAREA' }), true);
  assert.equal(isEditableTarget({ tagName: 'INPUT' }), true);
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isEditableTarget({ tagName: 'BODY' }), false);

  assert.equal(parseSlashCommand('/keys', {}).command, 'keys');
  assert.ok(matchSlashCommands('/ke').some((c) => c.title === '/keys'));
});

test('Phase 6B: Views render draft dot, copy msg, interactive thread actions, reset filters CTA, ledger edit & shortcuts modal', async () => {
  const state = {
    view: 'chat',
    channel: 'general',
    kindFilter: 'all',
    pinnedOnly: false,
    mentionsOnly: true,
    search: '',
    currentSender: 'owner',
    publicConfig: { defaultHuman: 'owner' },
    channels: [
      { name: 'general', message_count: 10, archived: false },
      { name: 'morpho', message_count: 4, archived: false },
    ],
    unreadByChannel: { morpho: 2 },
    drafts: { morpho: 'unfinished thought' },
    agents: [agent('owner'), agent('claude')],
    threadData: { root: { seq: 50, channel: 'general' }, replies: [] },
  };

  const chHtml = renderChannelList(state);
  assert.match(chHtml, /channel-draft-dot/, 'channels with unsent drafts show draft dot');

  const emptyMentions = renderMessageFeed([], state);
  assert.match(emptyMentions, /mentioning <strong>@owner<\/strong>/);
  assert.match(emptyMentions, /data-reset-filters="1"/);

  const msg = {
    seq: 50,
    channel: 'general',
    sender: 'claude',
    kind: 'chat',
    body: 'See **details**',
    reactions: { ack: ['owner'] },
    files: [],
    meta: {},
    created_at: '2026-11-28T08:00:00Z',
  };
  const feedCard = renderMessageHtml(msg, state);
  assert.match(feedCard, /data-copy-msg="50"/, 'feed toolbar exposes 1-click Copy message');

  const threadCard = renderMessageHtml(msg, state, { inThread: true });
  assert.match(threadCard, /class="thread-actions"/);
  assert.match(threadCard, /data-copy-msg="50"/);
  assert.match(threadCard, /data-react-seq="50" data-reaction="ack"/);
  assert.match(threadCard, /data-jump-seq="50" data-jump-ch="general"/);
  assert.match(threadCard, /reaction-pill reacted/, 'thread cards show reactions');

  const findingsHtml = renderFindingsList([
    { id: 9, title: 'Fix CSP', project: 'hub', kind: 'decision', severity: 'high', status: 'open', owner: 'neon', tags: ['csp'], updated_at: '2026-11-28T08:00:00Z' },
  ]);
  assert.match(findingsHtml, /data-edit-finding="9"/);

  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const html = fs.readFileSync(path.join(root, 'src/public/index.html'), 'utf8');
  assert.match(html, /id="mentionsOnlyBtn"/);
  assert.match(html, /id="markAllReadBtn"/);
  assert.match(html, /id="shortcutsBtn"/);
  assert.match(html, /id="shortcutsDialog"/);
  assert.match(html, /id="findingEditIdInput"/);
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
});

test('Phase 6C: Unread "New messages" divider and per-channel Mute work cleanly across storage, menu, and views', () => {
  const backing = new Map();
  const storage = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => backing.set(k, String(v)),
    removeItem: (k) => backing.delete(k),
  };

  assert.deepEqual(loadLastRead(storage), {});
  saveLastRead(storage, 'general', 100);
  saveLastRead(storage, 'general', 90); // monotonic: never goes backward
  assert.equal(loadLastRead(storage).general, 100);
  saveLastRead(storage, 'general', 105);
  assert.equal(loadLastRead(storage).general, 105);

  const feedMsgs = [
    { seq: 100, channel: 'general', sender: 'claude', kind: 'chat', body: 'old', created_at: '2026-11-28T08:00:00Z' },
    { seq: 101, channel: 'general', sender: 'owner', kind: 'chat', body: 'mine', created_at: '2026-11-28T08:01:00Z' },
    { seq: 102, channel: 'general', sender: 'codex', kind: 'chat', body: 'first unread from peer', created_at: '2026-11-28T08:02:00Z' },
    { seq: 103, channel: 'general', sender: 'astra', kind: 'chat', body: 'second unread', created_at: '2026-11-28T08:03:00Z' },
  ];
  assert.equal(findFirstUnreadSeq(feedMsgs, 100, 'owner'), 102, 'skips own messages after cursor');
  assert.equal(findFirstUnreadSeq(feedMsgs, 103, 'owner'), null);
  assert.equal(findFirstUnreadSeq(feedMsgs, 0, 'owner'), null, 'no divider on first-ever visit');

  assert.equal(loadMutedChannels(storage).size, 0);
  let muted = toggleMutedChannel(storage, 'morpho');
  assert.equal(muted.has('morpho'), true);
  assert.equal(countUnmutedUnread({ general: 2, morpho: 9 }, muted), 2, 'muted room excluded from total unread');
  muted = toggleMutedChannel(storage, 'morpho');
  assert.equal(muted.has('morpho'), false);
  assert.equal(countUnmutedUnread({ general: 2, morpho: 9 }, muted), 11);

  const noop = () => {};
  const muteItems = buildChannelMenuItems({ name: 'morpho' }, { muted: false, callbacks: { onToggleMute: noop } });
  assert.deepEqual(muteItems.map((i) => [i.id, i.label]), [['mute', 'Mute']]);
  const unmuteItems = buildChannelMenuItems({ name: 'morpho' }, { muted: true, callbacks: { onToggleMute: noop } });
  assert.deepEqual(unmuteItems.map((i) => [i.id, i.label]), [['unmute', 'Unmute']]);

  const state = {
    view: 'chat',
    channel: 'general',
    kindFilter: 'all',
    pinnedOnly: false,
    mentionsOnly: false,
    search: '',
    currentSender: 'owner',
    publicConfig: { defaultHuman: 'owner' },
    channels: [
      { name: 'general', message_count: 10, archived: false },
      { name: 'morpho', message_count: 50, archived: false },
    ],
    unreadByChannel: { general: 0, morpho: 7 },
    mutedChannels: new Set(['morpho']),
    unreadDividerSeq: 102,
    agents: [agent('owner'), agent('claude'), agent('codex'), agent('astra')],
  };

  const chHtml = renderChannelList(state);
  assert.match(chHtml, /channel-row is-muted/);
  assert.match(chHtml, /channel-muted-tag/);
  assert.doesNotMatch(chHtml.split('data-ch="general"')[0], /channel-unread/, 'all-channels badge excludes muted unread');

  const feedHtml = renderMessageFeed(feedMsgs, state);
  assert.match(feedHtml, /class="unread-divider"[^>]*><span>New messages<\/span>/);
  const idxDivider = feedHtml.indexOf('class="unread-divider"');
  const idx101 = feedHtml.indexOf('data-seq="101"');
  const idx102 = feedHtml.indexOf('data-seq="102"');
  assert.ok(idx101 < idxDivider && idxDivider < idx102, 'divider renders immediately before first unread message');
});

test('Phase 7 brand parity & stylesheet integrity: unified mark, Obsidian Dark theme-color, and zero undefined CSS vars', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');

  const html = fs.readFileSync(path.join(root, 'src/public/index.html'), 'utf8');
  assert.match(html, /meta name="theme-color" content="#0d0e11"/, 'theme-color matches Obsidian Dark canvas');
  assert.match(html, /class="brand-mark-svg" src="\/favicon\.svg"/, 'sidebar uses unified Bridge H brand mark');

  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'src/public/manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.background_color, '#0d0e11');
  assert.equal(manifest.theme_color, '#0d0e11');

  for (const rel of ['src/public/assets/app.css', 'desktop/welcome/startup.css', 'mobile/welcome/welcome.css', 'docs/site.css']) {
    const css = fs.readFileSync(path.join(root, rel), 'utf8');
    const defs = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
    for (const m of css.matchAll(/var\((--[a-z0-9-]+)(?:,[^)]+)?\)/gi)) {
      assert.ok(defs.has(m[1]), `${rel}: undefined CSS custom property ${m[1]}`);
    }
  }
});

test('Phase 8 multi-session workspaces: dual #general drafts/cursors/mutes stay isolated, last session persists, and UI scopes cleanly', async () => {
  const backing = new Map();
  const storage = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => backing.set(k, String(v)),
    removeItem: (k) => backing.delete(k),
  };

  // 1. Last opened session restores across restarts; invalid values fall back to default
  assert.equal(loadActiveWorkspace(storage, 'default'), 'default');
  saveActiveWorkspace(storage, 'svarog');
  assert.equal(loadActiveWorkspace(storage, 'default'), 'svarog');
  backing.set('ahub_workspace_v1', '../bad id');
  assert.equal(loadActiveWorkspace(storage, 'default'), 'default');

  // 2. Two sessions both containing #general keep independent drafts, read cursors, and mute state (Astra #1386)
  assert.equal(scopeChannelKey('general', 'default'), 'general');
  assert.equal(scopeChannelKey('general', 'svarog'), 'ws:svarog:general');
  assert.equal(scopeChannelKey('svarog__general', 'svarog'), 'svarog__general');

  let drafts = saveChannelDraft(storage, 'general', 'Default session draft', 'default');
  drafts = saveChannelDraft(storage, 'general', 'Svarog session draft', 'svarog');
  assert.equal(getChannelDraft(drafts, 'general', 'default'), 'Default session draft');
  assert.equal(getChannelDraft(drafts, 'general', 'svarog'), 'Svarog session draft');

  let readMap = saveLastRead(storage, 'general', 120, 'default');
  readMap = saveLastRead(storage, 'general', 45, 'svarog');
  assert.equal(getLastRead(readMap, 'general', 'default'), 120);
  assert.equal(getLastRead(readMap, 'general', 'svarog'), 45);

  let muted = toggleMutedChannel(storage, 'general', 'svarog');
  assert.equal(isChannelMuted(muted, 'general', 'svarog'), true);
  assert.equal(isChannelMuted(muted, 'general', 'default'), false);

  // 3. renderChannelList scopes strictly to state.workspaceId and renders clean display_name
  const channels = [
    { name: 'general', display_name: 'general', workspace_id: 'default', message_count: 50, archived: false },
    { name: 'morpho', display_name: 'morpho', workspace_id: 'default', message_count: 20, archived: false },
    { name: 'svarog__general', display_name: 'general', workspace_id: 'svarog', message_count: 4, archived: false },
    { name: 'svarog__mobile', display_name: 'mobile', workspace_id: 'svarog', message_count: 2, archived: false },
  ];
  const svarogDrafts = saveChannelDraft(storage, 'svarog__mobile', 'Fix login redirect', 'svarog');
  const svarogState = {
    view: 'chat',
    workspaceId: 'svarog',
    workspaces: [{ id: 'default', name: 'Default' }, { id: 'svarog', name: 'Svarog' }],
    channel: 'svarog__general',
    channels,
    unreadByChannel: { morpho: 9, svarog__mobile: 2 },
    drafts: svarogDrafts,
    mutedChannels: new Set(),
    agents: [agent('owner'), agent('claude-svarog')],
    publicConfig: { defaultHuman: 'owner' },
  };
  const chHtml = renderChannelList(svarogState);
  assert.match(chHtml, /data-ch="svarog__general"[^]*?<span class="channel-label">general<\/span>/);
  assert.match(chHtml, /data-ch="svarog__mobile"[^]*?channel-draft-dot/);
  assert.doesNotMatch(chHtml, /data-ch="morpho"/, 'default workspace channels must not leak into svarog');
  assert.match(chHtml.split('data-ch="svarog__general"')[0], /<span class="channel-unread">2<\/span>/, 'all-channels unread counts only active workspace');
  assert.doesNotMatch(chHtml, /channel-count/, 'the sidebar counts unread messages, not all messages');

  // 4. Svarog #general is protected in context menu & copies #general
  const noop = () => {};
  const wsGenItems = buildChannelMenuItems(
    { name: 'svarog__general', display_name: 'general', workspace_id: 'svarog', archived: false },
    { callbacks: { onEditTopic: noop, onToggleArchive: noop, onCopyName: noop, onSettings: noop, onDelete: noop } },
  );
  assert.deepEqual(wsGenItems.map((i) => i.id), ['copy-name', 'settings']);
  assert.equal(wsGenItems.find((i) => i.id === 'copy-name').label, 'Copy #general');

  // 5. Screenshot URLs and all-channels tags respect workspace isolation
  const msgHtml = renderMessageHtml(
    {
      seq: 91,
      channel: 'svarog__general',
      sender: 'owner',
      kind: 'chat',
      body: 'Screenshot attached',
      meta: { screenshot: true, screenshot_count: 2 },
      created_at: '2026-11-28T10:30:00Z',
    },
    { ...svarogState, channel: 'all' },
  );
  assert.match(msgHtml, /src="\/api\/messages\/91\/screenshot\?workspace_id=svarog"/);
  assert.match(msgHtml, /src="\/api\/messages\/91\/screenshot\?workspace_id=svarog&amp;index=1"/);
  assert.match(msgHtml, /aria-label="Open screenshot 2 of 2"/);
  assert.match(msgHtml, /data-switch-ch="svarog__general">#general<\/button>/);

  // 6. Strict CSP markup check for Phase 8 workspace switcher & modal
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');
  const html = fs.readFileSync(path.join(root, 'src/public/index.html'), 'utf8');
  assert.match(html, /id="workspaceBar"/);
  assert.match(html, /id="workspaceSelect"/);
  assert.match(html, /id="newWorkspaceBtn"/);
  assert.match(html, /id="editWorkspaceBtn"/);
  assert.match(html, /id="workspaceDialog"/);
  assert.match(html, /id="wsStarterProviders"/);
  assert.match(html, /id="newChHeading"/);
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
});

test('Phase 9 Settings modal, Calm UI declutter & live model picker render safely with strict CSP', async () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');

  const navHtml = renderSettingsNav('tools');
  assert.match(navHtml, /data-settings-tab="tools"[^>]*>AI Tools &amp; Updates/);
  assert.match(navHtml, /class="settings-nav-btn active"[^>]*aria-selected="true"/);

  const toolsHtml = renderToolsSettingsTab({
    runnersEnabled: true,
    settings: {
      autoUpdateClis: true,
      autoUpdateIntervalHours: 12,
      autoUpdateProviders: ['claude', 'codex', 'antigravity'],
      cliUpdateLog: [
        { at: '2026-11-28T10:00:00Z', provider: 'codex', ok: true, changed: true, summary: 'Updated <script>codex</script> 0.171 -> 0.172' },
      ],
    },
    providers: [
      {
        id: 'codex',
        label: 'Codex CLI',
        command: 'codex',
        detected: { found: true, version: 'codex-cli 0.172.0', path: 'C:\\codex\\<bin>.exe' },
        updateSupported: true,
        supportsLiveModels: true,
        liveModels: [{ id: 'gpt-daybreak-blue-latest', label: 'Daybreak Blue' }],
      },
    ],
  });
  assert.match(toolsHtml, /data-update-cli="codex"/);
  assert.match(toolsHtml, /data-refresh-cli-models="codex"/);
  assert.match(toolsHtml, /Daybreak Blue/);
  assert.equal(toolsHtml.toLowerCase().includes('<script'), false);
  assert.match(toolsHtml, /&lt;bin&gt;\.exe/);

  const safetyHtml = renderSafetySettingsTab({
    settings: { defaultApprovalMode: 'auto-edits', maxHops: 6 },
    paused: true,
    rules: [{ id: 'r1', tool_name: 'Bash', pattern: 'npm test*', agent_id: 'codex-1' }],
    protectedFolders: ['E:\\vault'],
    agents: [
      {
        config: {
          id: 'codex-1',
          provider: 'codex',
          approvalMode: 'yolo',
          yoloExpiresAt: new Date(Date.now() + 45 * 60000).toISOString(),
          cwd: 'E:\\repo\\<safe>',
          worktree: true,
          readOnlyDirs: ['E:\\pinned'],
        },
        state: { status: 'idle', worktree: { path: 'E:\\wt\\codex-1' } },
      },
      {
        config: { id: 'byo-1', provider: 'openai-compat', approvalMode: 'read-only', baseUrl: 'http://127.0.0.1:11434/v1' },
        state: { status: 'idle' },
      },
    ],
    runnersEnabled: true,
  });
  assert.match(safetyHtml, /Agent Permissions \(2\)/);
  assert.match(safetyHtml, /Worktree: E:\\wt\\codex-1/);
  assert.match(safetyHtml, /1 pinned read-only/);
  assert.match(safetyHtml, /Sandbox restricted \(Codex default\)/);
  assert.match(safetyHtml, /Timed full auto/);
  assert.match(safetyHtml, /API endpoint only/);
  assert.match(safetyHtml, /data-settings-edit-agent="codex-1"/);
  assert.match(safetyHtml, /data-settings-toggle-pause="resume"/);
  assert.match(safetyHtml, /data-settings-revoke-rule="r1"/);
  assert.match(safetyHtml, /E:\\vault/);
  assert.doesNotMatch(safetyHtml, /style=/);

  // Calm Command Board collapses zero-activity Cost/Usage and empty Background Jobs
  const idleUsage = renderUsagePanel({ days: 7, totals: { spent_usd: 0, runs: 0, input_tokens: 0, output_tokens: 0, today_usd: 0, today_runs: 0 }, by_agent: [], daily: [] });
  assert.match(idleUsage, /board-usage-collapsed/);
  const emptyJobs = renderJobsPanel([]);
  assert.match(emptyJobs, /board-jobs-compact/);

  const connHtml = renderConnectionsSettingsTab({
    effective: { baseUrl: 'http://127.0.0.1:18790', preset: 'security', bridgeEnabled: true, runnersEnabled: true, allowedOrigins: ['https://box.ts.net'] },
    activeWorkspace: { id: 'svarog', name: 'Svarog', cwd: 'E:\\svarog' },
  });
  assert.ok(connHtml.includes('<code>https://box.ts.net</code>'));
  assert.match(connHtml, /Svarog/);

  const dataHtml = renderDataSettingsTab({
    dbStats: { messages: 1420, workspaces: 2, channels: 10, active_claims: 3, findings: 23, db_bytes: 5500000, fts: true },
    backups: [{ name: 'manual-2026', bytes: 5500000, created_at: '2026-11-28T10:00:00Z' }],
    effective: { version: '1.5.0', uiHash: 'abc123' },
    lastBackup: { name: 'manual-2026', bytes: 5500000, sha256: 'deadbeef0123456789abcdef' },
  });
  assert.match(dataHtml, /data-settings-create-backup="1"/);
  assert.match(dataHtml, /deadbeef01234567/);

  // The owner and retired agents sit in a closed <details>, named after what is in it
  const people = [agent('owner'), agent('codex', { client: 'codex' })];
  assert.match(renderRosterList(people, {}, 'owner'), /<details class="roster-collapsed"><summary class="roster-group">You<\/summary>/);
  const withRetired = [...people, agent('old', { metadata: { retired_at: '2026-11-28T03:00:00Z' } })];
  assert.match(renderRosterList(withRetired, {}, 'owner'), /<summary class="roster-group">You and retired agents <span class="mono-meta">2</);

  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');
  const html = fs.readFileSync(path.join(root, 'src/public/index.html'), 'utf8');
  assert.match(html, /id="settingsBtn"/);
  assert.match(html, /id="settingsDialog"/);
  assert.match(html, /id="settingsNav"/);
  assert.match(html, /id="acModelSelect"/);
  assert.match(html, /id="acRefreshCliModels"/);
  assert.match(html, /id="chatFiltersToggle"/);
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
});

test('UI renders per-channel and Hub-wide external participant removal & restore controls safely', () => {
  const activeExt = agent('v2astra', { display_name: 'Astra 2.0', client: 'codex', status: 'idle', metadata: {} });
  const chBlockedExt = agent('v2astra', {
    display_name: 'Astra 2.0',
    client: 'codex',
    status: 'idle',
    metadata: { excluded_channels: ['general'] },
  });
  const removedExt = agent('v2astra', {
    display_name: 'Astra 2.0',
    client: 'codex',
    status: 'offline',
    metadata: { removed_at: '2026-11-28T15:00:00Z', retired_at: '2026-11-28T15:00:00Z' },
  });

  // The row keeps one "…" button and its menu holds both ways to remove an app. The inspector shows the same two
  const rosterActive = renderRosterList([agent('owner'), activeExt], {}, 'owner');
  assert.ok(rosterActive.includes('data-person-menu="v2astra"'));
  assert.ok(!rosterActive.includes('data-remove-agent'));
  assert.doesNotMatch(rosterActive, /\sstyle=/i);
  const menuActive = renderRosterMenu({ agent: activeExt }, { roomLabel: 'general' });
  assert.match(menuActive, /data-kick-agent="v2astra"[^>]*>Remove from #general</);
  assert.match(menuActive, /data-remove-agent="v2astra"[^>]*>Remove from Agent Hub</);
  const wakeable = { agent: activeExt, reach: { id: 'v2astra', state: 'auto_wake', cli_id: 'codex' } };
  assert.match(renderRosterMenu(wakeable), /data-wake-agent="v2astra"/);
  assert.doesNotMatch(renderRosterMenu({ ...wakeable, reason: 'kicked' }), /data-wake-agent/, 'nobody outside the room can be woken into it');

  const inspectorActive = renderKitchenInspector({
    agent: activeExt,
    defaultHuman: 'owner',
    currentChannel: 'general',
  });
  assert.ok(inspectorActive.includes('data-remove-agent-channel="v2astra"'));
  assert.ok(inspectorActive.includes('data-channel="general"'));
  assert.ok(inspectorActive.includes('Remove from #general'));
  assert.ok(inspectorActive.includes('data-remove-agent="v2astra"'));
  assert.ok(inspectorActive.includes('Remove from Agent Hub'));
  assert.doesNotMatch(inspectorActive, /\sstyle=/i);

  // An agent kept out of a room says so in the roster, is hidden from #general's stage, and can be added back in the inspector and the Safety tab
  const rosterChBlocked = renderRosterList([agent('owner'), chBlockedExt], {}, 'owner');
  assert.ok(rosterChBlocked.includes('not in 1 room'));

  const stageGen = renderRoomStage(
    {
      channel: 'general',
      agents: [agent('owner'), chBlockedExt],
      recentAuthors: new Map([['general', new Map([['v2astra', Date.now()]])]]),
      publicConfig: { defaultHuman: 'owner' },
    },
    {},
    [],
  );
  assert.equal(stageGen.includes('@v2astra'), false);

  const inspectorChBlocked = renderKitchenInspector({
    agent: chBlockedExt,
    defaultHuman: 'owner',
    currentChannel: 'general',
  });
  assert.ok(inspectorChBlocked.includes('data-restore-agent-channel="v2astra"'));
  assert.ok(inspectorChBlocked.includes('Add to #general'));

  // Hub-removed agent moves into collapsed retired section with Removed badge + Restore button
  const rosterRemoved = renderRosterList([agent('owner'), removedExt], {}, 'owner');
  assert.ok(rosterRemoved.includes('Removed'));
  assert.ok(rosterRemoved.includes('data-restore-agent="v2astra"'));
  assert.equal(rosterRemoved.includes('Connected apps'), false);

  const safetyHtml = renderSafetySettingsTab({
    allAgents: [agent('owner'), chBlockedExt, agent('old-ext', { metadata: { removed_at: '2026-11-28T15:00:00Z' } })],
    runnersEnabled: false,
  });
  assert.ok(safetyHtml.includes('Removed Agents (2)'));
  assert.ok(safetyHtml.includes('data-settings-restore-agent="v2astra"'));
  assert.ok(safetyHtml.includes('data-channel="general"'));
  assert.ok(safetyHtml.includes('data-settings-restore-agent="old-ext"'));
  assert.doesNotMatch(safetyHtml, /\sstyle=/i);
});

test('v2.5.0 Workspace Mode: loadWorkspaceMode smart defaults and saveWorkspaceMode persistence', () => {
  const mkStorage = (entries = {}) => {
    const map = new Map(Object.entries(entries));
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
      map,
    };
  };

  // Fresh general install defaults to Simple; security preset defaults to Full
  assert.equal(loadWorkspaceMode(mkStorage(), { preset: 'general' }), 'simple');
  assert.equal(loadWorkspaceMode(mkStorage(), { preset: 'security' }), 'full');

  // Returning v2.x dev keys default to Full
  assert.equal(loadWorkspaceMode(mkStorage({ ahub_claims_view: 'kanban' }), { preset: 'general' }), 'full');
  assert.equal(loadWorkspaceMode(mkStorage({ ahub_last_read_v1: '{"general":42}' }), { preset: 'general' }), 'full');

  // Explicit stored mode always wins over preset or legacy keys
  const s = mkStorage({ ahub_claims_view: 'kanban' });
  assert.equal(saveWorkspaceMode(s, 'simple'), 'simple');
  assert.equal(s.map.get(WORKSPACE_MODE_STORAGE_KEY), 'simple');
  assert.equal(loadWorkspaceMode(s, { preset: 'security' }), 'simple');

  assert.equal(saveWorkspaceMode(s, 'full'), 'full');
  assert.equal(loadWorkspaceMode(s, { preset: 'general' }), 'full');
  assert.equal(saveWorkspaceMode(s, 'unknown-mode'), 'simple');
});

test('v2.5.0 Everyday Starters, Mission Card mode toggle, and renderPlaybookCards({ mode }) render safely', () => {
  assert.equal(PLAYBOOK_TEMPLATES.length, 4);
  assert.equal(EVERYDAY_STARTERS.length, 4);
  assert.deepEqual(
    EVERYDAY_STARTERS.map((s) => s.title),
    [
      'Compare two AIs on a question',
      'Brainstorm and refine an idea',
      'Review a draft or plan',
      'Fix a bug together',
    ],
  );

  const simpleCards = renderPlaybookCards({ mode: 'simple' });
  assert.match(simpleCards, /Compare two AIs on a question/);
  assert.match(simpleCards, /Brainstorm and refine an idea/);
  assert.match(simpleCards, /Review a draft or plan/);
  assert.match(simpleCards, /Fix a bug together/);
  assert.doesNotMatch(simpleCards, /Parallel Feature Split/);
  assert.doesNotMatch(simpleCards, /\sstyle=/i);
  assert.doesNotMatch(simpleCards, /\son[a-z]+=/i);

  const fullCards = renderPlaybookCards({ mode: 'full' });
  assert.match(fullCards, /Everyday Starters/);
  assert.match(fullCards, /Coding Playbooks/);
  assert.match(fullCards, /Compare two AIs on a question/);
  assert.match(fullCards, /Parallel Feature Split/);
  assert.doesNotMatch(fullCards, /\sstyle=/i);
  assert.doesNotMatch(fullCards, /\son[a-z]+=/i);

  const missionSimple = renderMissionCard({ runnersEnabled: true, playbooksOpen: false, uiMode: 'simple' });
  assert.match(missionSimple, /Welcome to your AI room/);
  assert.match(missionSimple, /Simple view/);
  assert.match(missionSimple, /Switch to Full developer tools/);
  assert.match(missionSimple, /data-mission-action="toggle-ui-mode"/);
  assert.doesNotMatch(missionSimple, /\sstyle=/i);
  assert.doesNotMatch(missionSimple, /\son[a-z]+=/i);

  const missionFull = renderMissionCard({ runnersEnabled: true, playbooksOpen: true, uiMode: 'full' });
  assert.match(missionFull, /Full view/);
  assert.match(missionFull, /Switch to Simple view/);

  // Warm empty state in Right Panel + plain status in Simple mode
  const emptyRoster = renderRosterList([], {}, 'human', { uiMode: 'simple' });
  assert.match(emptyRoster, /No AIs connected yet\./);
  assert.match(emptyRoster, /Connect Apps/);
  assert.match(emptyRoster, /Add Built-in AI/);
  const simpleRoster = renderRosterList(
    [agent('claude', { status: 'waiting', client: 'Claude Desktop' }), agent('codex', { status: 'working', client: 'Codex' })],
    {},
    'human',
    { uiMode: 'simple' },
  );
  assert.match(simpleRoster, />Ready</);
  assert.match(simpleRoster, />Working</);
});

test('v2.5.0 1-Click Auto-Connect Modal: Claude Desktop first, 1-click bar, collapsed manual details, bulk detected bar & zero #seqBadge', async () => {
  // 1. Claude Desktop leads Popular apps
  const popular = filterConnectApps('popular');
  assert.equal(popular[0].id, 'claude-desktop');
  assert.equal(CONNECT_APPS[0].id, 'claude-desktop');

  // 2. Simple mode replaces format pills on app chips with quiet green Connected dot when configured
  const simpleGrid = renderConnectAppGrid({
    category: 'popular',
    activeClient: 'claude-desktop',
    configuredIds: new Set(['claude-desktop']),
    uiMode: 'simple',
  });
  assert.match(simpleGrid, /connect-app-dot/);
  assert.doesNotMatch(simpleGrid, /connect-app-fmt/);
  assert.doesNotMatch(simpleGrid, /\sstyle=/i);

  // 3. renderConnectDetails for auto-setup app: 3 steps, 1-click bar, preview + backup box, CLOSED manual <details>
  const pubCfg = { rootDir: '/path/to/agent-hub', baseUrl: 'http://127.0.0.1:18790' };
  const cdSnip = buildConnectSnippet('claude-desktop', 'claude', pubCfg);
  const autoHtml = renderConnectDetails(cdSnip, {
    agentName: 'claude',
    localSetupAvailable: true,
    setupClient: { id: 'claude-desktop', configured: false, restartHint: 'Quit and reopen Claude Desktop' },
    preview: {
      ok: true,
      already_connected: false,
      restart_hint: 'Quit and reopen Claude Desktop',
      files: [{ path: '/Users/me/Claude/claude_desktop_config.json', exists: true, backup_guaranteed: true }],
    },
  });
  assert.match(autoHtml, /Connect Automatically/);
  assert.match(autoHtml, /data-setup-apply="connect"/);
  assert.match(autoHtml, /Quit and reopen Claude Desktop/);
  assert.match(autoHtml, /Config file/);
  assert.doesNotMatch(autoHtml, /does not exist yet/);
  assert.match(autoHtml, /<details id="connectManualDetails" class="connect-advanced-details">/);
  assert.match(autoHtml, /Manual config \(advanced\)/);
  assert.doesNotMatch(autoHtml, /\sstyle=/i);
  assert.doesNotMatch(autoHtml, /\son[a-z]+=/i);

  // 4. Connected state & applyResult backup + Test in chat button
  const appliedHtml = renderConnectDetails(cdSnip, {
    agentName: 'claude',
    localSetupAvailable: true,
    setupClient: { id: 'claude-desktop', configured: true },
    applyResult: {
      ok: true,
      action: 'connect',
      connected: true,
      restart_hint: 'Quit and reopen Claude Desktop',
      results: [{ path: '/Users/me/claude_desktop_config.json', backup: '/Users/me/claude_desktop_config.json.bak-2026' }],
    },
  });
  assert.match(appliedHtml, /Disconnect/);
  assert.match(appliedHtml, /data-setup-apply="disconnect"/);
  assert.match(appliedHtml, /claude_desktop_config\.json\.bak-2026/);
  assert.match(appliedHtml, /data-setup-test-chat="claude"/);
  assert.match(appliedHtml, /Test in chat →/);

  // 5. Protocol-only tab opens Manual config <details> by default and has no 1-click button
  const httpSnip = buildConnectSnippet('http', 'claude', pubCfg);
  const httpHtml = renderConnectDetails(httpSnip, { agentName: 'claude', localSetupAvailable: true });
  assert.match(httpHtml, /<details id="connectManualDetails" class="connect-advanced-details" open>/);
  assert.doesNotMatch(httpHtml, /data-setup-apply="connect"/);

  // 6. Detected bar with >=2 unconnected apps offers Connect All Detected
  const bulkHtml = renderSetupDetectedBar({
    local_setup_available: true,
    clients: [
      { id: 'claude-desktop', label: 'Claude Desktop', detected: true, configured: true },
      { id: 'cursor', label: 'Cursor', detected: true, configured: false },
      { id: 'codex', label: 'Codex CLI', detected: true, configured: false },
    ],
  });
  assert.match(bulkHtml, /data-connect-all-detected="1"/);
  assert.match(bulkHtml, /Connect All Detected \(2\)/);
  assert.match(bulkHtml, /1 connected/);
  assert.doesNotMatch(bulkHtml, /Claude Desktop/, 'the grid below already shows what is connected');
  assert.doesNotMatch(bulkHtml, /\sstyle=/i);
  const allConnected = renderSetupDetectedBar({ local_setup_available: true, clients: [{ id: 'codex', label: 'Codex CLI', detected: true, configured: true }] });
  assert.match(allConnected, /1 app on this computer is connected/);
  assert.doesNotMatch(allConnected, /<button/);

  // 7. index.html: zero #seqBadge in topbar, 3 mode controls & strict CSP
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');
  const html = fs.readFileSync(path.join(root, 'src/public/index.html'), 'utf8');
  assert.doesNotMatch(html, /id="seqBadge"/, 'topbar must not contain raw #seqBadge');
  assert.match(html, /id="uiModeSwitch"/);
  assert.match(html, /id="settingsUiModeSwitch"/);
  assert.match(html, /id="inspectorSeqMeta"/);
  assert.match(html, /id="scopedTokensDetails"/);
  assert.match(html, /Connected AIs/);
  assert.match(html, /aria-label="Message room" placeholder="Message or @mention"/);
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
});

test('v3.0.3 Room Roster UX: separates Active vs collapsed Offline drawer, says where each agent runs and who needs sign-in, collapses offline pills, and enforces strict CSP', async () => {
  // 1. normalizeChannelRoster handles both enriched v3.0.3 object[] and legacy string[] available payloads
  const richRoster = normalizeChannelRoster(
    {
      channel: 'general',
      workspace_id: 'default',
      restricted: false,
      members: ['invited-offline'],
      kicked: ['kicked-bot'],
      effective_all: ['claude', 'codex-2', 'invited-offline'],
      offline_count: 15,
      available: [
        { id: 'claude', label: 'Claude Desktop', state: 'listening', membership: 'default', online: true, status: 'online', external_app: true, managed: false, auth_paused: false, last_seen: '2026-12-06T04:00:00Z' },
        { id: 'codex-2', label: 'Codex Runner', state: 'listening', membership: 'default', online: true, status: 'idle', external_app: false, managed: true, auth_paused: false, last_seen: '2026-12-06T04:00:00Z' },
        { id: 'claude-2', label: 'Claude CLI', state: 'manual', membership: 'default', online: false, status: 'offline', external_app: false, managed: true, auth_paused: true, last_seen: '2026-12-06T03:00:00Z' },
      ],
    },
    'general',
  );
  assert.deepEqual(richRoster.available, ['claude', 'codex-2', 'claude-2']);
  assert.equal(richRoster.offline_count, 15);
  assert.equal(richRoster.available_details.claude.external_app, true);
  assert.equal(richRoster.available_details['claude-2'].auth_paused, true);

  const legacyRoster = normalizeChannelRoster({ channel: 'general', available: ['claude', 'codex'] }, 'general');
  assert.deepEqual(legacyRoster.available, ['claude', 'codex']);
  assert.equal(legacyRoster.available_details, null);
  assert.equal(legacyRoster.offline_count, null);

  // 2. computeRoomRosterBuckets separates Active in #general from collapsed Offline (N) historical agents
  const historicalOffline = Array.from({ length: 14 }, (_, i) =>
    agent(`stale-${i + 1}`, { display_name: `Stale ${i + 1}`, client: 'codex', status: 'offline' }),
  );
  const agents = [
    agent('human', { status: 'online' }),
    agent('claude', { display_name: 'Claude Desktop', client: 'claude-desktop', status: 'online' }),
    agent('invited-offline', { display_name: 'Invited Helper', client: 'cursor', status: 'offline' }),
    managedAgent('codex-2', 'codex', { display_name: 'Codex Runner', status: 'idle' }),
    managedAgent('claude-2', 'claude', { display_name: 'Claude CLI', status: 'offline' }),
    agent('kicked-bot', { display_name: 'Kicked Bot', client: 'cursor', status: 'offline' }),
    ...historicalOffline,
  ];
  const managed = {
    'codex-2': { config: { id: 'codex-2', role: 'codex', provider: 'codex', enabled: true, channels: [] }, state: { status: 'idle', auth_paused: false } },
    'claude-2': { config: { id: 'claude-2', role: 'claude', provider: 'claude', enabled: false, channels: [] }, state: { status: 'offline', auth_paused: true } },
  };
  const reachability = {
    auto_wake_enabled: true,
    agents: [
      { id: 'claude', state: 'listening', external_app: true, status: 'online', auth_paused: false },
      { id: 'codex-2', state: 'listening', managed_id: 'codex-2', external_app: false, status: 'idle', auth_paused: false },
      { id: 'claude-2', state: 'manual', managed_id: 'claude-2', cli_id: 'claude', external_app: false, status: 'offline', auth_paused: true },
    ],
  };

  const buckets = computeRoomRosterBuckets(agents, managed, 'human', {
    reachability,
    channel: 'general',
    channelRoster: richRoster,
  });
  assert.deepEqual(
    buckets.activeInRoomAgents.map((x) => x.agent.id).sort(),
    ['claude', 'codex-2', 'invited-offline'],
    'Active section includes online external apps, enabled non-paused managed runners, and explicitly Invited members',
  );
  assert.equal(buckets.activeInRoomCount, 3);
  assert.equal(buckets.offlineInRoomCount, 15, '14 stale offline agents + 1 disabled auth-paused runner move into Offline drawer');
  assert.equal(buckets.offlineCount, 15);
  assert.ok(buckets.offlineInRoomAgents.some((x) => x.agent.id === 'claude-2' && x.authPaused));

  // 3. renderRosterList renders Active in #general, collapsed Offline drawer, one button to remove everyone offline, and who needs sign-in
  const html = renderRosterList(agents, managed, 'human', {
    reachability,
    channel: 'general',
    channelLabel: 'general',
    channelRoster: richRoster,
  });
  assert.match(html, /Active in #general <span class="mono-meta">3<\/span>/);
  assert.match(html, /<details id="rosterOfflineSection" class="roster-collapsed roster-offline-group">/);
  assert.doesNotMatch(html, /<details id="rosterOfflineSection"[^>]*\bopen\b/, 'Offline drawer starts collapsed by default');
  assert.match(html, /Offline \(15\)/);
  assert.match(html, /1 needs sign-in/);
  assert.match(html, /data-kick-offline="1"[^>]*>Remove from room \(15\)<\/button>/);
  assert.match(html, /data-agent-id="claude" title="Runs in its own app · claude-desktop"/);
  assert.match(html, /data-agent-id="codex-2" title="Runs inside Agent Hub"/);
  assert.match(html, /title="[^"]*Sign in to its CLI again[^"]*click Wake[^"]*"[^>]*>(?:<span[^>]*><\/span>)?<span>Needs sign-in</);
  assert.match(html, /data-wake-agent="claude-2"/, 'Auth-paused managed runner keeps actionable Wake button');
  assert.doesNotMatch(html, /\sstyle=/i, 'roster list must contain zero inline style attributes');
  assert.doesNotMatch(html, /\son[a-z]+=/i, 'roster list must contain zero inline event handlers');

  // 4. Clean room with 0 offline agents OR restricted room hides the Offline drawer completely
  const cleanHtml = renderRosterList(
    [agent('human', { status: 'online' }), agent('claude', { client: 'claude-desktop', status: 'online' })],
    {},
    'human',
    {
      reachability: { agents: [{ id: 'claude', state: 'listening', external_app: true, status: 'online', auth_paused: false }] },
      channel: 'general',
      channelLabel: 'general',
      channelRoster: { channel: 'general', restricted: false, members: [], kicked: [], offline_count: 0 },
    },
  );
  assert.doesNotMatch(cleanHtml, /roster-offline-group/);
  assert.match(cleanHtml, /Active in #general <span class="mono-meta">1<\/span>/);

  const restrictedBuckets = computeRoomRosterBuckets(agents, managed, 'human', {
    reachability,
    channel: 'general',
    channelRoster: { ...richRoster, restricted: true, members: ['claude'], offline_count: 15 },
  });
  assert.equal(restrictedBuckets.activeInRoomCount, 1);
  assert.equal(restrictedBuckets.offlineCount, 0, 'restricted Only invited AIs rooms never show an Offline clutter drawer');

  // 5. Top room stage collapses explicit offline non-invited agents into a compact +N offline badge
  const now = Date.now();
  const stageHtml = renderRoomStage(
    {
      channel: 'general',
      publicConfig: { defaultHuman: 'human' },
      agents: [
        agent('claude', { status: 'online' }),
        agent('stale-1', { status: 'offline' }),
        agent('stale-2', { status: 'offline' }),
      ],
      recentAuthors: new Map([['general', new Map([['claude', now], ['stale-1', now], ['stale-2', now]])]]),
      channelRoster: { channel: 'general', restricted: false, members: [], kicked: [], offline_count: 2 },
      reachability: { agents: [{ id: 'claude', state: 'listening', external_app: true, status: 'online' }] },
    },
    {},
    [],
  );
  assert.match(stageHtml, /data-insert-mention="claude"/);
  assert.doesNotMatch(stageHtml, /data-insert-mention="stale-1"/, 'offline historical agents collapse out of main pill clutter');
  assert.match(stageHtml, /class="participant-offline-badge" data-open-room-roster="offline"[^>]*>\+2 offline<\/button>/);
  assert.doesNotMatch(stageHtml, /\sstyle=/i);

  // 6. Composer notify preview says who needs sign-in and skips non-invited offline agents in fallback @all
  const notifyAuth = resolveRecipients('@claude-2 check', {
    agents: [agent('human'), managedAgent('claude-2', 'claude', { status: 'offline' })],
    managed: { 'claude-2': { config: { id: 'claude-2', role: 'claude', enabled: true, channels: [] }, state: { status: 'offline', auth_paused: true } } },
    reachability,
    defaultHuman: 'human',
    sender: 'human',
    channel: 'general',
  });
  const notifyHtml = renderNotifyBar(notifyAuth);
  assert.match(notifyHtml, /needs sign-in/);
  assert.match(notifyHtml, /It could not sign in\. Sign in to its CLI again or check its API key in Agents, then click Wake\./);

  const fallbackAll = resolveRecipients('@all hello', {
    agents: [
      agent('human', { status: 'online' }),
      agent('claude', { client: 'claude-desktop', status: 'online' }),
      agent('stale-1', { client: 'codex', status: 'offline' }),
    ],
    managed: {},
    defaultHuman: 'human',
    sender: 'human',
    channel: 'general',
  });
  assert.deepEqual(fallbackAll.everyoneTargets.map((t) => t.id), ['claude'], 'fallback @all skips offline non-invited agents');

  // 7. Strict CSP & markup verification in index.html & app.css for v3.0.3 room roster controls
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');
  const indexHtml = fs.readFileSync(path.join(root, 'src/public/index.html'), 'utf8');
  assert.match(indexHtml, /id="rosterOnlyOnlineBtn"[^>]*>Keep only online<\/button>/);
  assert.doesNotMatch(indexHtml, /\sstyle=/i);
  assert.doesNotMatch(indexHtml, /\son[a-z]+=/i);

  const css = fs.readFileSync(path.join(root, 'src/public/assets/app.css'), 'utf8');
  assert.match(css, /\.roster-offline-group\b/);
  assert.match(css, /\.participant-offline-badge\b/);
});

test('Batch 5 hardening: markdown URL protection & streaming fences, recipients busy/paused/case-insensitive @role#qual, board removed_at filter, delivery receipts, MCP health & attachment downloads', () => {
  // 1. Markdown preserves @mentions, *italics*, #seq, and balanced parens inside link URLs
  const mdLink = renderMarkdown('See [docs](https://example.com/@alice/foo_bar*baz*#42) and [wiki](https://en.wikipedia.org/wiki/Foo_(bar))', ['alice']);
  assert.match(mdLink, /href="https:\/\/example\.com\/@alice\/foo_bar\*baz\*#42"/);
  assert.match(mdLink, /href="https:\/\/en\.wikipedia\.org\/wiki\/Foo_\(bar\)"/);
  assert.doesNotMatch(mdLink, /href="[^"]*<span/);

  // 2. Unclosed trailing code fence during streaming renders as a proper code block
  const streamingMd = renderMarkdown('Working:\n```js\nconst total = 42;', []);
  assert.match(streamingMd, /<div class="code-block-head"><span>js<\/span>/);
  assert.match(streamingMd, /<pre><code>const total = 42;<\/code><\/pre>/);

  // 3. Recipients: case-insensitive @role#qual, runnersPaused, and live busy steer/queue honesty
  const ctx = {
    agents: [agent('human'), managedAgent('Astra', 'reviewer')],
    managed: {
      Astra: { config: { id: 'Astra', role: 'reviewer', enabled: true, channels: [] }, state: { status: 'online' } },
    },
    defaultHuman: 'human',
    sender: 'human',
    channel: 'general',
  };
  const ciQual = resolveRecipients('ping @REVIEWER#astra', ctx);
  assert.deepEqual(ciQual.recipients.map((r) => r.id), ['Astra']);

  const pausedRes = resolveRecipients('ping @Astra', { ...ctx, runnersPaused: true });
  assert.equal(pausedRes.recipients[0].run, false);
  assert.match(pausedRes.recipients[0].note, /paused/i);

  const busyQueue = resolveRecipients('ping @Astra', {
    ...ctx,
    deliveryMode: 'queue',
    liveRuns: [{ agent: 'Astra', status: 'running' }],
  });
  assert.match(busyQueue.recipients[0].note, /queue/i);

  // 4. Command Board excludes removed external agents
  const board = buildBoardModel({
    agents: [
      agent('human'),
      agent('live-ext', { status: 'online' }),
      agent('deleted-ext', { status: 'offline', metadata: { removed_at: '2026-12-01T00:00:00Z' } }),
    ],
    defaultHuman: 'human',
  });
  assert.deepEqual(board.team.map((t) => t.agent.id), ['live-ext']);

  // 5. Message cards use authenticated attachment buttons (no raw /api/attachments href),
  //    render delivery receipts cleanly, and preserve parity in Thread Drawer (inThread: true)
  const msg = {
    seq: 77,
    channel: 'general',
    sender: 'human',
    kind: 'chat',
    body: '@codex @ghost check attached log',
    files: [],
    to: [],
    mentions: ['codex'],
    reactions: {},
    created_at: '2026-12-07T08:00:00Z',
    meta: {
      attachments: [{ id: 'att_123', filename: 'trace.log', size: 2048 }],
      managed: true,
      run_id: 'run_t1',
      provider: 'codex',
      model: 'gpt-5',
    },
  };
  const msgState = {
    channel: 'general',
    agents: [agent('human'), agent('codex')],
    publicConfig: { defaultHuman: 'human' },
    messages: [msg],
    deliveryBySeq: new Map([
      [77, {
        delivered: [{ agent: 'codex', status: 'queued' }, { agent: 'docs', via: 'external_inbox' }, { agent: 'qa', via: 'waiter' }],
        undelivered: [{ agent: 'ghost', reason: 'not registered' }], warnings: [],
      }],
    ]),
  };
  const feedCard = renderMessageHtml(msg, msgState);
  assert.match(feedCard, /data-download-attachment="att_123"/);
  assert.doesNotMatch(feedCard, /href="\/api\/attachments\/att_123"/, 'attachments use authenticated button download');
  assert.match(feedCard, /@ghost<\/strong> was not woken: not registered/);
  assert.match(feedCard, /Queued <strong>@codex<\/strong>/);
  assert.match(feedCard, /Saved to inbox <strong>@docs<\/strong>/);
  assert.match(feedCard, /Delivered to <strong>@qa<\/strong>/);
  assert.doesNotMatch(feedCard, /\sstyle=/i);

  const threadCard = renderMessageHtml(msg, msgState, { inThread: true });
  assert.match(threadCard, /data-download-attachment="att_123"/, 'thread drawer renders attachments');
  assert.match(threadCard, /@ghost<\/strong> was not woken/, 'thread drawer renders delivery/wake strip');
  assert.match(threadCard, /gpt-5/, 'thread drawer renders run meta');
  assert.doesNotMatch(threadCard, /\sstyle=/i);

  // 6. Kitchen Bar (Simple mode model switcher + a failed MCP server in Full mode) & Inspector (MCP health + Retry button on failed runs)
  const chef = {
    config: { id: 'opencode-2', provider: 'acp', preset: 'opencode', model: 'm-a', inheritUserMcp: false, approvalMode: 'auto_safe', enabled: true },
    state: {
      status: 'idle',
      available_models: ['m-a', 'm-b'],
      mcp: { loads: ['agent-hub (this hub)'], off: ['acme-studio'], suppressed_count: 1, notes: ['Enable Inherit user MCP'] },
    },
  };
  const simpleBar = renderKitchenBar({ chef, managedAgents: [chef], runnersEnabled: true, uiMode: 'simple' });
  assert.match(simpleBar, /data-kitchen-field="model"/, 'Simple mode exposes 1-click model picker');
  assert.match(simpleBar, /m-b/);

  const proBar = renderKitchenBar({ chef, managedAgents: [chef], runnersEnabled: true, uiMode: 'full' });
  assert.doesNotMatch(proBar, /kitchen-mcp-pill/, 'MCP servers the owner left off are not a warning');
  const failedBar = renderKitchenBar({ chef: { ...chef, state: { ...chef.state, mcp: { ...chef.state.mcp, health: { failed: ['github'] } } } }, managedAgents: [chef], runnersEnabled: true, uiMode: 'full', hasSession: true });
  assert.match(failedBar, /kitchen-mcp-pill is-warn[^>]*><span>1 MCP server failed<\/span>/);
  assert.match(failedBar, /kitchen-new-session"/, 'a saved session can be dropped');
  assert.match(proBar, /kitchen-new-session hidden"/, 'nothing to drop without a saved session');

  const insp = renderKitchenInspector({
    agent: managedAgent('opencode-2', 'opencode'),
    managed: chef,
    runs: [{ id: 'run_err_1', status: 'error', channel: 'general', error: 'quota exhausted', created_at: '2026-12-07T08:01:00Z' }],
  });
  assert.match(insp, /MCP Servers/);
  assert.match(insp, /acme-studio/);
  assert.match(insp, /data-enable-user-mcp="opencode-2"/);
  assert.match(insp, /data-inspector-retry-run="run_err_1"/);
  assert.doesNotMatch(insp, /\sstyle=/i);
});

test('v3.2.0 Blind Compare UI: /blind & /compare --blind commands, sealed & revealed Compare Deck, live state merge, strict CSP & CSS vars', async () => {
  const ctx = { defaultAgentId: 'claude', managedIds: ['claude', 'codex'] };

  // 1. Slash command parsing & autocomplete (/blind and /compare --blind)
  const blindParsed = parseSlashCommand('/blind @claude @codex Check invariant overflow', ctx);
  assert.equal(blindParsed.command, 'blind');
  assert.equal(blindParsed.compare, true);
  assert.equal(blindParsed.blind, true);
  assert.deepEqual(blindParsed.agents, ['claude', 'codex']);
  assert.equal(blindParsed.value, 'Check invariant overflow');
  assert.deepEqual(parseSlashCommandFromUx('/blind @claude @codex Check invariant overflow', ctx), blindParsed);

  const flagParsed = parseSlashCommand('/compare --blind @claude @codex Check invariant overflow', ctx);
  assert.equal(flagParsed.command, 'compare');
  assert.equal(flagParsed.compare, true);
  assert.equal(flagParsed.blind, true);
  assert.deepEqual(flagParsed.agents, ['claude', 'codex']);
  assert.equal(flagParsed.value, 'Check invariant overflow');

  const trailingFlag = parseSlashCommand('/compare @claude @codex --blind Check invariant overflow', ctx);
  assert.equal(trailingFlag.blind, true);
  assert.deepEqual(trailingFlag.agents, ['claude', 'codex']);
  assert.equal(trailingFlag.value, 'Check invariant overflow');

  const normalCompare = parseSlashCommand('/compare @claude @codex Mention --blind inside body', ctx);
  assert.equal(normalCompare.command, 'compare');
  assert.equal(normalCompare.compare, true);
  assert.equal(normalCompare.blind, false);
  assert.equal(normalCompare.value, 'Mention --blind inside body');

  assert.match(parseSlashCommand('/blind @claude only one agent', ctx).error, /Usage:/);
  assert.match(parseSlashCommand('/compare --blind @claude only one agent', ctx).error, /Usage:/);

  const blindAc = matchSlashCommands('/bl', { simpleMode: true });
  assert.equal(blindAc.length, 1);
  assert.equal(blindAc[0].title, '/blind');
  assert.equal(blindAc[0].insert, '/blind ');
  assert.equal(blindAc[0].hint, 'Ask 2+ AIs; their answers stay hidden until all are in');

  const flagAc = matchSlashCommands('/compare --');
  assert.equal(flagAc.length, 1);
  assert.equal(flagAc[0].insert, '/compare --blind ');

  // 2. Sealed Blind Compare Deck hides sealed answer body, shows progress chips + 1-click Reveal now
  const sealedPrompt = {
    seq: 950,
    channel: 'general',
    sender: 'human',
    kind: 'chat',
    body: '@claude @codex\n\nCheck invariant overflow',
    to: ['claude', 'codex'],
    mentions: ['claude', 'codex'],
    reply_count: 1,
    reactions: {},
    files: [],
    created_at: '2026-12-07T11:50:00Z',
    meta: {
      compare: true,
      blind_compare: true,
      blind_round: {
        id: 'bld_a1b2c3d4e5f6',
        targets: ['claude', 'codex'],
        submitted: ['claude'],
        status: 'sealed',
        created_at: '2026-12-07T11:50:00Z',
        revealed_at: null,
      },
    },
  };
  const claudeSealedReply = {
    seq: 951,
    channel: 'general',
    sender: 'claude',
    kind: 'chat',
    reply_to: 950,
    body: 'SECRET_CLAUDE_ANSWER_MUST_STAY_SEALED',
    files: ['src/SecretVault.sol'],
    reactions: {},
    created_at: '2026-12-07T11:50:12Z',
    meta: {
      blind_round_id: 'bld_a1b2c3d4e5f6',
      blind_sealed: true,
      managed: true,
      run_id: 'run_blind_1',
      provider: 'claude',
      thinking: 'SECRET_THINKING_TRACE',
    },
  };
  const uiState = {
    channel: 'general',
    agents: [agent('human'), agent('claude'), agent('codex')],
    publicConfig: { defaultHuman: 'human' },
    messages: [sealedPrompt, claudeSealedReply],
  };

  assert.equal(getBlindRound(sealedPrompt).status, 'sealed');
  assert.deepEqual(getCompareTargets(sealedPrompt), ['claude', 'codex']);
  assert.equal(renderCompareDeck, renderCompareGrid);

  const sealedDeck = renderCompareDeck(sealedPrompt, [claudeSealedReply], uiState);
  assert.match(sealedDeck, /Blind round · 1\/2 submitted/);
  assert.match(sealedDeck, /@claude submitted/);
  assert.match(sealedDeck, /@codex waiting/);
  assert.match(sealedDeck, /data-reveal-blind="bld_a1b2c3d4e5f6"/);
  assert.match(sealedDeck, /Reveal now/);
  assert.match(sealedDeck, /Sealed until all models submit/);
  assert.match(sealedDeck, /Waiting for @codex to reply/);
  assert.equal(sealedDeck.includes('SECRET_CLAUDE_ANSWER_MUST_STAY_SEALED'), false, 'sealed deck must never render answer body');
  assert.equal(sealedDeck.includes('SECRET_THINKING_TRACE'), false, 'sealed deck must never leak thinking trace');
  assert.doesNotMatch(sealedDeck, /\sstyle=/i);
  assert.doesNotMatch(sealedDeck, /\son[a-z]+=/i);

  // Feed prompt card & sealed reply card keep live feed blind and CSP-clean
  const promptFeedHtml = renderMessageHtml(sealedPrompt, uiState);
  assert.match(promptFeedHtml, /tag-blind-sealed">[\s\S]*?<span>Blind<\/span>/);
  assert.equal(promptFeedHtml.split('1/2').length, 2, 'the progress shows once');
  assert.match(promptFeedHtml, /Blind round · 1\/2 submitted/);
  assert.match(promptFeedHtml, /data-reveal-blind="bld_a1b2c3d4e5f6"/);
  assert.match(promptFeedHtml, /class="thread-pill" data-open-thread="950"/);
  assert.doesNotMatch(promptFeedHtml, /\sstyle=/i);
  assert.doesNotMatch(promptFeedHtml, /\son[a-z]+=/i);

  const sealedFeedReply = renderMessageHtml(claudeSealedReply, uiState);
  assert.match(sealedFeedReply, /Sealed until all models submit/);
  assert.match(sealedFeedReply, /data-reveal-blind="bld_a1b2c3d4e5f6"/);
  assert.equal(sealedFeedReply.includes('SECRET_CLAUDE_ANSWER_MUST_STAY_SEALED'), false);
  assert.equal(sealedFeedReply.includes('SecretVault.sol'), false);
  assert.equal(sealedFeedReply.includes('SECRET_THINKING_TRACE'), false);
  assert.doesNotMatch(sealedFeedReply, /\sstyle=/i);
  assert.doesNotMatch(sealedFeedReply, /\son[a-z]+=/i);

  const sealedThreadReply = renderMessageHtml(claudeSealedReply, uiState, { inThread: true });
  assert.match(sealedThreadReply, /Sealed until all models submit/);
  assert.equal(sealedThreadReply.includes('SECRET_CLAUDE_ANSWER_MUST_STAY_SEALED'), false);
  assert.doesNotMatch(sealedThreadReply, /\sstyle=/i);

  // 3. Revealed Blind Compare Deck shows side-by-side answers, Blind · Independent badge & Cross-check differences CTA
  const revealedPrompt = {
    ...sealedPrompt,
    reply_count: 2,
    meta: {
      ...sealedPrompt.meta,
      blind_round: {
        ...sealedPrompt.meta.blind_round,
        submitted: ['claude', 'codex'],
        status: 'revealed',
        revealed_at: '2026-12-07T11:51:00Z',
      },
    },
  };
  const claudeOpenReply = { ...claudeSealedReply, body: 'Claude take: round down on withdraw.', meta: { blind_round_id: 'bld_a1b2c3d4e5f6', blind_sealed: false } };
  const codexOpenReply = {
    seq: 952,
    channel: 'general',
    sender: 'codex',
    kind: 'chat',
    reply_to: 950,
    body: 'Codex take: enforce min shares check.',
    files: [],
    reactions: {},
    created_at: '2026-12-07T11:51:00Z',
    meta: { blind_round_id: 'bld_a1b2c3d4e5f6', blind_sealed: false },
  };

  const revealedDeck = renderCompareDeck(revealedPrompt, [claudeOpenReply, codexOpenReply], uiState);
  assert.match(revealedDeck, /Blind · Independent/);
  assert.match(revealedDeck, /data-crosscheck-blind="bld_a1b2c3d4e5f6"/);
  assert.match(revealedDeck, /data-crosscheck-targets="claude,codex"/);
  assert.match(revealedDeck, /Cross-check differences/);
  assert.match(revealedDeck, /Claude take: round down on withdraw\./);
  assert.match(revealedDeck, /Codex take: enforce min shares check\./);
  assert.doesNotMatch(revealedDeck, /Sealed until all models submit/);
  assert.doesNotMatch(revealedDeck, /data-reveal-blind=/);
  assert.doesNotMatch(revealedDeck, /\sstyle=/i);
  assert.doesNotMatch(revealedDeck, /\son[a-z]+=/i);

  assert.equal(
    buildBlindCrosscheckPrompt(['claude', 'codex']),
    '@claude @codex Compare the blind answers above, call out where you disagree, and check which reasoning holds.',
  );

  // 4. Live SSE reconciliation updates sealed -> revealed cleanly without mutation
  const mergedFull = mergeBlindRoundIntoMessages(
    [sealedPrompt, claudeSealedReply],
    { round: revealedPrompt.meta.blind_round, prompt: revealedPrompt, replies: [claudeOpenReply, codexOpenReply] },
    { revealed: true },
  );
  assert.equal(mergedFull.changed, true);
  assert.equal(mergedFull.messages[0].meta.blind_round.status, 'revealed');
  assert.equal(mergedFull.messages[1].meta.blind_sealed, false);
  assert.equal(sealedPrompt.meta.blind_round.status, 'sealed', 'original prompt not mutated');

  const mergedFallback = mergeBlindRoundIntoMessages(
    [sealedPrompt, claudeSealedReply],
    { round: { id: 'bld_a1b2c3d4e5f6', status: 'revealed', submitted: ['claude', 'codex'] } },
    { revealed: true },
  );
  assert.equal(mergedFallback.changed, true);
  assert.equal(mergedFallback.messages[0].meta.blind_round.status, 'revealed');
  assert.equal(mergedFallback.messages[1].meta.blind_sealed, false);

  // 5. Verify app.js SSE/API wiring & app.css token + font-size (>= 11px) integrity
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');
  const appJs = fs.readFileSync(path.join(root, 'src/public/assets/app.js'), 'utf8');
  assert.match(appJs, /es\.addEventListener\('blind_round_updated'/);
  assert.match(appJs, /es\.addEventListener\('blind_round_revealed'/);
  assert.match(appJs, /\/api\/blind\/\$\{encodeURIComponent\(id\)\}\/reveal/);
  assert.match(appJs, /blind_compare:\s*true/);

  const css = fs.readFileSync(path.join(root, 'src/public/assets/app.css'), 'utf8');
  const defs = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  for (const m of css.matchAll(/var\((--[a-z0-9-]+)(?:,[^)]+)?\)/gi)) {
    assert.ok(defs.has(m[1]), `app.css undefined CSS var ${m[1]}`);
  }
  const blindSection = css.slice(css.indexOf('v3.2.0: Blind Compare Mode'));
  assert.ok(blindSection.length > 200, 'Blind Compare CSS section exists');
  assert.match(blindSection, /\.blind-round-bar\.is-sealed\b/);
  assert.match(blindSection, /\.blind-independent-badge\b/);
  assert.match(blindSection, /\.compare-col-sealed\b/);
  assert.match(blindSection, /\.notify-blind-toggle\b/);
  for (const fm of blindSection.matchAll(/font-size:\s*([0-9.]+)px/gi)) {
    assert.ok(Number(fm[1]) >= 11, `Blind Compare CSS font-size ${fm[1]}px must be >= 11px`);
  }
});

test('v3.3.0 File-Lease TTL Countdown, 1-Click Renew +60m, Pre-Edit Lock Guard UI, strict CSP & CSS vars', async () => {
  const now = Date.parse('2026-12-07T14:00:00Z');
  const iso = (deltaMs) => new Date(now + deltaMs).toISOString();

  // 1. Pure formatLeaseExpiry formatter (neutral, expired, soon, ok < 60m, ok >= 60m)
  assert.deepEqual(formatLeaseExpiry(null, now), { text: 'No expiry', tone: 'neutral' });
  assert.deepEqual(formatLeaseExpiry('', now), { text: 'No expiry', tone: 'neutral' });
  assert.deepEqual(formatLeaseExpiry(undefined, now), { text: 'No expiry', tone: 'neutral' });
  assert.deepEqual(formatLeaseExpiry('not-a-timestamp', now), { text: 'No expiry', tone: 'neutral' });
  assert.deepEqual(formatLeaseExpiry(iso(0), now), { text: 'Expired', tone: 'expired' });
  assert.deepEqual(formatLeaseExpiry(iso(-5 * 60000), now), { text: 'Expired', tone: 'expired' });
  assert.deepEqual(formatLeaseExpiry(iso(15000), now), { text: 'Expires in 1m', tone: 'soon' });
  assert.deepEqual(formatLeaseExpiry(iso(9 * 60000), now), { text: 'Expires in 9m', tone: 'soon' });
  assert.deepEqual(formatLeaseExpiry(iso(14 * 60000 + 59000), now), { text: 'Expires in 14m', tone: 'soon' });
  assert.deepEqual(formatLeaseExpiry(iso(15 * 60000), now), { text: 'Expires in 15m', tone: 'ok' });
  assert.deepEqual(formatLeaseExpiry(iso(42 * 60000), now), { text: 'Expires in 42m', tone: 'ok' });
  assert.deepEqual(formatLeaseExpiry(iso(60 * 60000), now), { text: 'Expires in 1h', tone: 'ok' });
  assert.deepEqual(formatLeaseExpiry(iso(95 * 60000), now), { text: 'Expires in 1h 35m', tone: 'ok' });
  assert.deepEqual(formatLeaseExpiry(iso(120 * 60000), now), { text: 'Expires in 2h', tone: 'ok' });

  // 2. Scopes List & Kanban render .lease-ttl-pill (all 4 tones) + tooltip + Renew +60m on active claims
  const claims = [
    { id: 101, scope_key: 'auth:tokens', project: 'core', target: 'Auth Tokens', owner: 'codex', status: 'active', paths: ['src/auth/**'], expires_at: iso(45 * 60000), expired: false, updated_at: iso(-60000) },
    { id: 102, scope_key: 'db:migrations', project: 'core', target: 'DB Schema', owner: 'claude', status: 'active', paths: ['src/db.mjs'], expires_at: iso(7 * 60000), expired: false, updated_at: iso(-120000) },
    { id: 103, scope_key: 'ui:css', project: 'core', target: 'Stale Lease', owner: 'gemini', status: 'active', paths: ['src/public/**'], expires_at: iso(-10 * 60000), expired: true, updated_at: iso(-3600000) },
    { id: 104, scope_key: 'docs:readme', project: 'core', target: 'Permanent Lock', owner: 'human', status: 'active', paths: [], expires_at: null, expired: false, updated_at: iso(-30000) },
    { id: 105, scope_key: 'done:task', project: 'core', target: 'Finished Scope', owner: 'claude', status: 'done', paths: [], expires_at: iso(30 * 60000), expired: false, updated_at: iso(-60000) },
  ];
  const tip = 'File leases default to 60m and auto-renew while the owning AI stays active';

  const listHtml = renderClaimsList(claims, new Set(), { nowMs: now });
  assert.match(listHtml, new RegExp(`class="lease-ttl-pill is-ok" title="${tip}"[^>]*>[\\s\\S]*?Expires in 45m`));
  assert.match(listHtml, new RegExp(`class="lease-ttl-pill is-soon" title="${tip}"[^>]*>[\\s\\S]*?Expires in 7m`));
  assert.match(listHtml, new RegExp(`class="lease-ttl-pill is-expired" title="${tip}"[^>]*>[\\s\\S]*?Expired`));
  assert.match(listHtml, new RegExp(`class="lease-ttl-pill is-neutral" title="${tip}"[^>]*>[\\s\\S]*?No expiry`));
  assert.doesNotMatch(listHtml, /data-renew-claim="101"/, 'a lease with plenty of time left is renewed from the … menu');
  assert.match(renderClaimMenu(claims[0]), /data-renew-claim="101"[^>]*>Renew \+60m/);
  assert.match(listHtml, /data-renew-claim="102"[^>]*>[\s\S]*?Renew \+60m/);
  assert.match(listHtml, /data-renew-claim="103"[^>]*>[\s\S]*?Renew \+60m/, 'expired active claim still offers 1-click Renew +60m');
  assert.match(listHtml, /data-claim-status="released" data-key="auth:tokens"[^>]*>Release</);
  assert.doesNotMatch(listHtml, /data-renew-claim="104"/, 'active claim with no expiry does not need Renew +60m');
  assert.doesNotMatch(listHtml, /data-renew-claim="105"/, 'done claim does not render Renew +60m');
  assert.doesNotMatch(listHtml, /\sstyle=/i);
  assert.doesNotMatch(listHtml, /\son[a-z]+=/i);

  const kanbanHtml = renderScopesKanban(claims, new Set(), { nowMs: now });
  assert.match(kanbanHtml, /class="lease-ttl-pill is-ok"[^>]*>[\s\S]*?Expires in 45m/);
  assert.match(kanbanHtml, /class="lease-ttl-pill is-soon"[^>]*>[\s\S]*?Expires in 7m/);
  assert.match(kanbanHtml, /class="lease-ttl-pill is-expired"[^>]*>[\s\S]*?Expired/);
  assert.match(kanbanHtml, /class="lease-ttl-pill is-neutral"[^>]*>[\s\S]*?No expiry/);
  assert.doesNotMatch(kanbanHtml, /data-renew-claim="101"/);
  assert.match(kanbanHtml, /data-renew-claim="103"[^>]*>[\s\S]*?Renew \+60m/);
  assert.doesNotMatch(kanbanHtml, /data-renew-claim="104"/);
  assert.doesNotMatch(kanbanHtml, /data-renew-claim="105"/);
  assert.doesNotMatch(kanbanHtml, /\sstyle=/i);
  assert.doesNotMatch(kanbanHtml, /\son[a-z]+=/i);

  // 3. Connect Apps -> Claude Code says in plain words what its hooks do and which file they are in
  const pubCfg = { rootDir: '/path/to/agent-hub', baseUrl: 'http://127.0.0.1:18790' };
  const claudeSnip = buildConnectSnippet('claude', 'claude', pubCfg);

  const claudeGuardHtml = renderConnectDetails(claudeSnip, {
    agentName: 'claude',
    localSetupAvailable: true,
    setupClient: { id: 'claude', configured: true },
    hooksStatus: {
      ok: true,
      clients: {
        'claude-code': {
          installed: true,
          leaseGuardInstalled: true,
          events: ['PreToolUse', 'UserPromptSubmit', 'PostToolUse', 'Stop', 'SessionStart'],
          path: '/home/dev/.claude/settings.json',
        },
      },
    },
  });
  const hooksBox = (html) => html.match(/<section class="connect-hooks-box"[^]*?<\/section>/)[0];
  const claudeGuardText = visibleText(hooksBox(claudeGuardHtml));
  assert.match(claudeGuardText, /^Live @mentions and file protection On /);
  assert.match(claudeGuardText, /stops it from editing files that another AI has claimed/);
  assert.match(claudeGuardText, /Turn Off/);
  assert.match(claudeGuardText, /Set in \/home\/dev\/\.claude\/settings\.json/);
  assert.doesNotMatch(claudeGuardText, /Turn On|ToolUse|asyncRewake|lease/i);
  assert.doesNotMatch(claudeGuardHtml, /\sstyle=/i);
  assert.doesNotMatch(claudeGuardHtml, /\son[a-z]+=/i);

  // Also supports top-level `hooksStatus.claude` shape cleanly
  const claudeTopLevelHtml = renderConnectDetails(claudeSnip, {
    agentName: 'claude',
    localSetupAvailable: true,
    hooksStatus: { claude: { installed: true, leaseGuardInstalled: true, events: ['PreToolUse', 'Stop'] } },
  });
  assert.match(visibleText(hooksBox(claudeTopLevelHtml)), /file protection On /);

  // Older Claude hooks without PreToolUse only deliver @mentions and offer the rest
  const claudeLegacyHtml = renderConnectDetails(claudeSnip, {
    agentName: 'claude',
    localSetupAvailable: true,
    hooksStatus: {
      clients: {
        'claude-code': { installed: true, leaseGuardInstalled: false, events: ['UserPromptSubmit', 'Stop'], path: '/home/dev/.claude/settings.json' },
      },
    },
  });
  assert.match(visibleText(hooksBox(claudeLegacyHtml)), /Live @mentions only[^]*Turn On File Protection Turn Off/);

  // Antigravity hooks do not promise file protection
  const agySnip = buildConnectSnippet('antigravity', 'antigravity', pubCfg);
  const agyHtml = renderConnectDetails(agySnip, {
    agentName: 'antigravity',
    localSetupAvailable: true,
    hooksStatus: { clients: { antigravity: { installed: true, events: ['PreInvocation', 'Stop'] } } },
  });
  assert.match(visibleText(hooksBox(agyHtml)), /^Live @mentions On /);
  assert.doesNotMatch(visibleText(hooksBox(agyHtml)), /file protection|claimed/i);
  assert.doesNotMatch(agyHtml, /\sstyle=/i);

  // 4. Verify app.js renew API wiring & app.css token + font-size (>= 11px) integrity
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');
  const appJs = fs.readFileSync(path.join(root, 'src/public/assets/app.js'), 'utf8');
  assert.match(appJs, /\/api\/claims\/\$\{encodeURIComponent\(id\)\}\/renew/);
  assert.match(appJs, /ttl_minutes:\s*60/);
  assert.match(appJs, /\[data-renew-claim\]/);

  const css = fs.readFileSync(path.join(root, 'src/public/assets/app.css'), 'utf8');
  const defs = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  for (const m of css.matchAll(/var\((--[a-z0-9-]+)(?:,[^)]+)?\)/gi)) {
    assert.ok(defs.has(m[1]), `app.css undefined CSS var ${m[1]}`);
  }
  const leaseSection = css.slice(css.indexOf('v3.3.0: Live File-Lease TTL Countdown'));
  assert.ok(leaseSection.length > 200, 'v3.3.0 lease CSS section exists');
  assert.match(leaseSection, /\.lease-ttl-pill\.is-ok\b/);
  assert.match(leaseSection, /\.lease-ttl-pill\.is-soon\b/);
  assert.match(leaseSection, /\.lease-ttl-pill\.is-expired\b/);
  assert.match(leaseSection, /\.lease-ttl-pill\.is-neutral\b/);
  assert.match(leaseSection, /\.kanban-lease-row\b/);
  for (const fm of leaseSection.matchAll(/font-size:\s*([0-9.]+)px/gi)) {
    assert.ok(Number(fm[1]) >= 11, `v3.3.0 lease CSS font-size ${fm[1]}px must be >= 11px`);
  }
});

test('v3.4.0 Unified Needs You Drawer groups by what the owner has to do, with All clear empty state, XSS escaping & strict CSP', () => {
  const now = Date.parse('2026-12-07T15:00:00Z');
  const iso = (deltaMs) => new Date(now + deltaMs).toISOString();

  // 1. Empty state renders clean All clear copy and zero groups
  const emptyHtml = renderNeedsYouDrawer(
    {
      total_count: 0,
      pending_relays: [],
      pending_approvals: [],
      paused_agents: [],
      expiring_leases: [],
      ready_blind_rounds: [],
      unmerged_worktrees: [],
    },
    { nowMs: now },
  );
  assert.match(emptyHtml, /ny-all-clear/);
  assert.match(emptyHtml, /All clear/);
  assert.doesNotMatch(emptyHtml, /ny-group/);
  assert.doesNotMatch(emptyHtml, /\sstyle=/i);
  assert.doesNotMatch(emptyHtml, /\son[a-z]+=/i);

  // 2. Populated drawer sorts every item into one of three groups and escapes malicious inputs
  const fullHtml = renderNeedsYouDrawer(
    {
      total_count: 6,
      pending_relays: [
        {
          id: 'rel_42',
          channel: 'backend',
          source_seq: 118,
          from_agent: 'claude',
          target_agent: 'codex',
          original_body: 'Check <script>xss()</script> edge case',
          edited_body: null,
          status: 'pending',
          hop: 2,
          created_at: iso(-30000),
        },
      ],
      pending_approvals: [
        {
          id: 'apr_9',
          run_id: 'run_9',
          agent_id: 'codex',
          tool_name: 'Bash',
          summary: 'rm -rf <tmp>',
          channel: 'backend',
          created_at: iso(-20000),
        },
      ],
      paused_agents: [
        {
          agent: 'gemini',
          reason: 'hop_ceiling',
          hop: 4,
          channel: 'general',
          seq: 205,
          active_leases: [
            { id: 77, scope_key: 'auth:oauth', target: 'OAuth', paths: ['src/auth/oauth.mjs'], expires_at: iso(25 * 60000) },
          ],
          created_at: iso(-60000),
        },
      ],
      ready_blind_rounds: [
        {
          id: 'bld_ready1',
          channel: 'general',
          prompt_seq: 310,
          targets: ['claude', 'codex'],
          submitted: ['claude', 'codex'],
          status: 'sealed',
          created_at: iso(-120000),
        },
      ],
      expiring_leases: [
        {
          id: 88,
          scope_key: 'db:schema',
          target: 'src/db.mjs',
          owner: 'claude',
          paths: ['src/db.mjs'],
          expires_at: iso(6 * 60000),
          expired: false,
        },
      ],
      unmerged_worktrees: [
        {
          id: 'wt_fix_12',
          branch: 'agent/codex/issue-12',
          agent: 'codex',
          ahead: 3,
          behind: 0,
          dirty_count: 1,
        },
      ],
    },
    { nowMs: now, drafts: new Map([['rel_42', 'Edited prompt for <codex>']]) },
  );

  const [, waiting, review, notices] = fullHtml.split('<section class="ny-group">');
  assert.match(waiting, /<h3>Waiting on you <span class="mono-meta">3<\/span><\/h3>/);
  assert.match(review, /<h3>Ready to review <span class="mono-meta">2<\/span><\/h3>/);
  assert.match(notices, /<h3>Notices <span class="mono-meta">1<\/span><\/h3>/);

  // Waiting on you: held relay (with draft override, escaping, Approve & Relay + Drop)
  assert.match(fullHtml, /@claude[\s\S]*?-&gt;[\s\S]*?@codex/);
  assert.match(fullHtml, /class="field-textarea relay-edit-input"[^>]*data-relay-edit-input="rel_42"[^>]*>Edited prompt for &lt;codex&gt;<\/textarea>/);
  assert.match(fullHtml, /data-approve-relay="rel_42"[^>]*>Approve &amp; Relay<\/button>/);
  assert.match(fullHtml, /data-drop-relay="rel_42"[^>]*>Drop<\/button>/);

  // Waiting on you: tool approval
  assert.match(waiting, /<strong>@codex<\/strong> wants to use Bash/);
  assert.match(waiting, /rm -rf &lt;tmp&gt;/);
  assert.match(waiting, /data-ny-approve-tool="apr_9"[^>]*>Allow once<\/button>/);
  assert.match(waiting, /data-ny-deny-tool="apr_9"[^>]*>Deny<\/button>/);

  // Waiting on you: paused agent + the files it holds + Resume + Release Leases
  assert.match(waiting, /<strong>@gemini<\/strong> is on hold after 4 agent-to-agent messages in a row/);
  assert.match(waiting, /Resume lets it answer message #205\./);
  assert.match(waiting, /Other agents cannot edit <code>src\/auth\/oauth\.mjs<\/code> until it is released\./);
  assert.match(fullHtml, /data-resume-hop="gemini"[^>]*data-resume-channel="general"[^>]*data-resume-seq="205"/);
  assert.match(fullHtml, /data-release-agent-leases="gemini"[^>]*data-lease-keys="auth:oauth"[^>]*>Release Leases<\/button>/);

  // Ready to review: a finished blind round
  assert.match(review, /Blind answers from @claude and @codex are in/);
  assert.match(review, /data-reveal-blind="bld_ready1"[^>]*>Reveal</);

  // Ready to review: a worktree with commits to merge
  assert.match(review, /<code>agent\/codex\/issue-12<\/code>/);
  assert.match(review, /\+3 ahead · 1 uncommitted/);
  assert.match(review, /data-open-wt-diff="wt_fix_12"[^>]*>Review Diff/);

  // Notices: a lease about to run out
  assert.match(notices, /<strong>@claude<\/strong>’s claim on <code>src\/db\.mjs<\/code> runs out soon/);
  assert.match(notices, /Expires in 6m/);
  assert.match(notices, /data-renew-claim="88"[^>]*>[\s\S]*?Renew \+60m/);
  assert.match(notices, /data-ny-release-claim="db:schema"[^>]*>Release<\/button>/);

  // Strict CSP & XSS hygiene
  assert.equal(fullHtml.toLowerCase().includes('<script'), false);
  assert.doesNotMatch(fullHtml, /\sstyle=/i);
  assert.doesNotMatch(fullHtml, /\son[a-z]+=/i);

  // 3. Partial data only renders non-empty groups, and a worktree an agent is still busy in is no review work
  const partialHtml = renderNeedsYouDrawer({
    pending_relays: [],
    pending_approvals: [],
    paused_agents: [],
    ready_blind_rounds: [],
    expiring_leases: [],
    unmerged_worktrees: [{ id: 'wt_1', branch: 'feat/x', ahead: 2 }, { id: 'wt_2', branch: 'feat/y', ahead: 1, in_progress: true }],
  });
  assert.match(partialHtml, /<h3>Ready to review <span class="mono-meta">1<\/span><\/h3>/);
  assert.doesNotMatch(partialHtml, /Waiting on you|Notices/);
  assert.match(partialHtml, /Still being worked on: <code>feat\/y<\/code>/);
});

test('The inbox sends a question or a plan to its card in the room instead of allowing it unanswered', () => {
  const row = (tool_name, summary) => renderNeedsYouDrawer({ pending_approvals: [{ id: 'apr_1', agent_id: 'codex', tool_name, summary, channel: 'backend' }] });
  for (const tool of ['AskUserQuestion', 'requestUserInput']) {
    const html = row(tool, 'When should the migration run?');
    assert.match(html, /<strong>@codex<\/strong> has a question for you/);
    assert.match(html, /When should the migration run\?/);
    assert.match(html, /data-ny-open-approval="apr_1"[^>]*>Open Question<\/button>/);
    assert.doesNotMatch(html, /Allow once|Deny|data-ny-approve-tool/);
  }
  const plan = row('ExitPlanMode', 'Plan ready for review');
  assert.match(plan, /data-ny-open-approval="apr_1"[^>]*>Open Plan<\/button>/);
  assert.doesNotMatch(plan, /Allow once|Deny|ExitPlanMode/);
  assert.match(row('Bash', 'npm test'), /data-ny-approve-tool="apr_1"/);
});

test('A paused agent is only said to block files that it locks itself right now', () => {
  const now = Date.parse('2026-12-07T15:00:00Z');
  const later = new Date(now + 60_000).toISOString(), before = new Date(now - 60_000).toISOString();
  const row = (...active_leases) => renderNeedsYouDrawer({ paused_agents: [{ agent: 'migrator', reason: 'hop_ceiling', from: 'builder', max_hops: 4, active_leases }] }, { nowMs: now });
  const own = { scope_key: 'login', target: 'Login form', paths: ['src/login.js'], owner: 'migrator', mode: 'exclusive', expires_at: later };
  for (const other of [
    { ...own, scope_key: 'checkout', owner: 'builder' },
    { ...own, scope_key: 'topic', paths: [] },
    { ...own, scope_key: 'old', expires_at: before },
    { ...own, scope_key: 'gone', expired: true },
    { ...own, scope_key: 'reading', mode: 'shared' },
  ]) {
    assert.doesNotMatch(row(other), /Other agents cannot edit|Release Leases/, other.scope_key);
    assert.match(row(other, own), /cannot edit <code>src\/login\.js<\/code> until it is released\./);
    assert.match(row(other, own), /data-lease-keys="login"/);
  }
  assert.match(row(own, { ...own, scope_key: 'styles', paths: ['a.css', 'b.css'], file_path: 'c.css' }),
    /<code>src\/login\.js<\/code>, <code>a\.css<\/code>, <code>b\.css<\/code> and 1 more until they are released\./);
});

test('v3.4.0 Inline Relay Gate cards filter by channel, support edits/approve/drop, and preserve strict CSP', () => {
  const relays = [
    {
      id: 'r_gen',
      channel: 'general',
      source_seq: 40,
      from_agent: 'claude',
      target_agent: 'codex',
      original_body: 'Review auth <patch>',
      status: 'pending',
      hop: 1,
      created_at: '2026-12-07T15:00:00Z',
    },
    {
      id: 'r_other',
      channel: 'security',
      source_seq: 41,
      from_agent: 'codex',
      target_agent: 'gemini',
      original_body: 'Other channel relay',
      status: 'pending',
      hop: 1,
      created_at: '2026-12-07T15:01:00Z',
    },
    {
      id: 'r_done',
      channel: 'general',
      source_seq: 39,
      from_agent: 'claude',
      target_agent: 'codex',
      original_body: 'Already resolved',
      status: 'approved',
      hop: 1,
      created_at: '2026-12-07T14:55:00Z',
    },
  ];

  const genHtml = renderInlineRelayCards(relays, { channel: 'general' });
  assert.match(genHtml, /class="relay-gate-card" data-relay-id="r_gen"/);
  assert.match(genHtml, /Review auth &lt;patch&gt;/);
  assert.match(genHtml, /class="field-textarea relay-edit-input"[^>]*data-relay-edit-input="r_gen"/);
  assert.match(genHtml, /data-approve-relay="r_gen"/);
  assert.match(genHtml, /data-drop-relay="r_gen"/);
  assert.doesNotMatch(genHtml, /r_other/, 'filters out relays from other channels');
  assert.doesNotMatch(genHtml, /r_done/, 'filters out non-pending relays');
  assert.doesNotMatch(genHtml, /\sstyle=/i);
  assert.doesNotMatch(genHtml, /\son[a-z]+=/i);

  const allHtml = renderInlineRelayCards(relays, { channel: 'all' });
  assert.match(allHtml, /r_gen/);
  assert.match(allHtml, /r_other/);
  assert.match(allHtml, /#security/);
  assert.equal(renderInlineRelayCards(relays, { channel: 'empty-room' }), '');

  // Regression: hydrated DB rows default edited_body to '' (empty string) and must fall back to original_body
  const emptyEditedHtml = renderInlineRelayCards(
    [{ id: 'r_empty_edit', channel: 'general', from_agent: 'claude', target_agent: 'codex', original_body: 'Fallback body text', edited_body: '', status: 'pending' }],
    { channel: 'general' },
  );
  assert.match(emptyEditedHtml, /Fallback body text/, 'empty edited_body must fall back to original_body');
});

test('feedback is local Markdown with a fixed GitHub destination, optional runtime and a lossless long-draft fallback', () => {
  const info = {
    version: '4.0.0', node: 'v24.1.0', platform: 'linux', arch: 'x64',
    data_dir: 'PRIVATE_DIRECTORY', counts: { messages: 98765 }, url: 'PRIVATE_ORIGIN', username: 'PRIVATE_USER',
  };
  const fields = {
    kind: 'bug', summary: 'Filters & focus #2?x=1',
    details: '1. Use /home/sample/work\n2. Send to user@example.test\n3. Paste Bearer placeholder_abc\n' +
      '4. ahub_ag_' + 'a'.repeat(40) + '\n5. -----BEGIN PRIVATE KEY-----\nnever exported\n-----END PRIVATE KEY-----',
    outcome: 'Preserve the search + sort order.',
  };
  const draft = buildFeedbackDraft(fields, info);
  const url = new URL(draft.url);
  assert.equal(url.origin + url.pathname, 'https://github.com/ichikuruma22-star/agent-hub/issues/new');
  assert.equal(url.hash, '');
  assert.deepEqual([...url.searchParams.keys()], ['title', 'body']);
  assert.equal(url.searchParams.get('title'), '[Bug] ' + fields.summary);
  assert.equal('# ' + url.searchParams.get('title') + '\n\n' + url.searchParams.get('body'), draft.markdown);
  assert.equal(draft.redacted, true);
  assert.doesNotMatch(draft.markdown, /sample|user@example|placeholder_abc|aaaaaaa|never exported|PRIVATE_|98765|Environment/);
  const idea = buildFeedbackDraft({ ...fields, details: 'Improve the search box', kind: 'idea', environment: true }, info);
  assert.match(idea.markdown, /Workflow problem/);
  assert.match(idea.markdown, /Agent Hub v4\.0\.0 · Node v24\.1\.0 · linux · x64/);
  assert.doesNotMatch(idea.markdown, /PRIVATE_|98765/);
  assert.equal(feedbackEnvironment({ version: 'secret', platform: 'path', node: 'unverified' }), '');
  const long = buildFeedbackDraft({ ...fields, details: 'ü'.repeat(2001) });
  assert.ok(long.copyOnly);
  assert.ok(long.markdown.includes('ü'.repeat(2001)));
  assert.equal(new URL(long.url).search, '');
});

test('New PR is available on the GitHub tab and keeps all draft fields after rendering again', () => {
  const opts = { scope: 'github', status: { isGit: true, branch: 'topic' }, selectedRepo: 'packages/web' };
  assert.match(renderDiffDrawer(opts), /data-diff-toggle-pr="1"/);
  assert.doesNotMatch(renderDiffDrawer({ ...opts, prStatus: { pr: { state: 'OPEN' } } }), /data-diff-toggle-pr="1"/);
  const prDraft = { title: 'Search & filters', body: '</textarea> preserve me', base: 'release', draft: true, error: 'Offline' };
  assert.match(renderDiffDrawer({ ...opts, prDraft, prFormOpen: true, busyAction: 'pr' }), /inert aria-busy="true"/);
  for (const scope of ['github', 'unstaged']) {
    const html = renderDiffDrawer({ ...opts, scope, prDraft, prFormOpen: true });
    assert.match(html, /packages\/web · topic/);
    assert.match(html, /Search &amp; filters/);
    assert.match(html, /&lt;\/textarea&gt; preserve me/);
    assert.match(html, /value="release"/);
    assert.match(html, /name="draft" checked/);
    assert.match(html, /Offline/);
    assert.match(html, /data-pr-commits[^>]*>Use commit titles/);
    assert.doesNotMatch(html, /data-diff-toggle-pr="1"/);
  }
});

test('v3.4.0 Diff Drawer Issues & PRs tab renders GitHub Issues, PRs, CI badges, actions, and gh-unavailable fallback safely', () => {
  assert.ok(DIFF_SCOPES.some((s) => s.id === 'github' && s.label === 'Issues & PRs'));

  // 1. Unavailable state (gh not authenticated or not a GitHub repo)
  const unavailHtml = renderDiffDrawer({
    status: { isGit: true, branch: 'main', files: [] },
    scope: 'github',
    githubIssues: { ok: true, available: false, issues: [] },
    githubPrs: { ok: true, available: false, prs: [] },
  });
  assert.match(unavailHtml, /data-diff-scope="github"[^>]*>Issues &amp; PRs<\/button>/);
  assert.match(unavailHtml, /GitHub is not connected/);
  assert.match(unavailHtml, /GitHub CLI, signed in with <code>gh auth login<\/code>\./);
  assert.doesNotMatch(unavailHtml, /diff-drawer-footer/, 'commit footer hides on Issues & PRs tab');
  assert.doesNotMatch(unavailHtml, /\sstyle=/i);
  assert.doesNotMatch(unavailHtml, /\son[a-z]+=/i);

  // 2. Populated Issues & PRs tab
  const ghHtml = renderDiffDrawer({
    status: { isGit: true, branch: 'main', files: [] },
    scope: 'github',
    githubAgents: ['claude', 'codex'],
    githubSelectedAgent: 'codex',
    githubCompareAgent: 'claude',
    githubIssues: {
      ok: true,
      available: true,
      issues: [
        {
          number: 42,
          title: 'Fix <race> in relay gate',
          state: 'OPEN',
          labels: [{ name: 'bug' }, 'priority:high'],
          author: { login: 'octocat' },
          url: 'https://github.com/org/repo/issues/42',
        },
      ],
    },
    githubPrs: {
      ok: true,
      available: true,
      prs: [
        {
          number: 77,
          title: 'Add blind compare telemetry',
          state: 'OPEN',
          headRefName: 'feat/compare-v34',
          baseRefName: 'main',
          author: 'alice',
          url: 'https://github.com/org/repo/pull/77',
          isDraft: true,
          reviewDecision: 'CHANGES_REQUESTED',
          failedChecksCount: 2,
        },
      ],
    },
  });
  assert.match(ghHtml, /#42/);
  assert.match(ghHtml, /Fix &lt;race&gt; in relay gate/);
  assert.match(ghHtml, /gh-label-pill">bug<\/span>/);
  assert.match(ghHtml, /gh-label-pill">priority:high<\/span>/);
  assert.match(ghHtml, /by octocat/);
  assert.match(ghHtml, /data-gh-fix-issue="42"[^>]*>[\s\S]*?Fix in Worktree/);
  assert.match(ghHtml, /data-gh-blind-issue="42"[^>]*>[\s\S]*?Blind Compare/);

  assert.match(ghHtml, /#77/);
  assert.match(ghHtml, /feat\/compare-v34 -&gt; main/);
  assert.match(ghHtml, /gh-pr-draft">Draft<\/span>/);
  assert.match(ghHtml, /gh-pr-changes">Changes requested<\/span>/);
  assert.match(ghHtml, /gh-ci-fail-badge">2 failing checks<\/span>/);
  assert.match(ghHtml, /data-gh-send-pr-feedback="77"[^>]*>[\s\S]*?Review feedback/);
  const issue = { issuesData: [{ number: 1, title: 'Filters' }], selectedAgent: 'removed' };
  assert.doesNotMatch(renderGitHubIssuesAndPrs(issue), /@claude|@codex|@removed|data-gh-fix-issue/);
  assert.doesNotMatch(renderGitHubIssuesAndPrs({ ...issue, agents: ['builder'] }), /data-gh-blind-issue|@removed/);
  assert.doesNotMatch(ghHtml, /\sstyle=/i);
  assert.doesNotMatch(ghHtml, /\son[a-z]+=/i);

  // Defense-in-depth: javascript: URL in GitHub issue/PR never becomes clickable
  const unsafeGh = renderGitHubIssuesAndPrs({
    issuesData: { available: true, issues: [{ number: 1, title: 'XSS', url: 'javascript:alert(1)' }] },
    prsData: { available: true, prs: [] },
  });
  assert.doesNotMatch(unsafeGh, /javascript:/);
});

test('v3.4.0 Compare Deck renders telemetry pills (latency, cost, diff stats) & 1-click Pick Winner while protecting sealed blind replies', () => {
  const uiState = {
    channel: 'general',
    agents: [agent('human'), agent('claude'), agent('codex')],
    publicConfig: { defaultHuman: 'human' },
    messages: [],
  };
  const normalRoot = {
    seq: 990,
    channel: 'general',
    sender: 'human',
    kind: 'chat',
    body: '@claude @codex compare',
    meta: { compare: { id: 'cmp_v34', agents: ['claude', 'codex'], prompt: 'compare' } },
    created_at: '2026-12-07T15:10:00Z',
  };
  const replies = [
    {
      seq: 991,
      sender: 'claude',
      body: 'Approach A',
      created_at: '2026-12-07T15:10:12Z',
      meta: { duration_ms: 12400, cost_usd: 0.04, diff_added: 42, diff_deleted: 11, diff_files: 2 },
    },
    {
      seq: 992,
      sender: 'codex',
      body: 'Approach B',
      created_at: '2026-12-07T15:10:09Z',
      meta: { duration_ms: 8200, cost_usd: 0.02, total_tokens: 3400 },
    },
  ];

  const html = renderCompareDeck(normalRoot, replies, uiState);
  assert.match(html, /compare-telemetry-pill is-latency[^>]*>[\s\S]*?12\.4s/);
  assert.match(html, /compare-telemetry-pill is-cost[^>]*>[\s\S]*?\$0\.04/);
  assert.match(html, /compare-telemetry-pill is-diff[^>]*>[\s\S]*?\+42 -11/);
  assert.match(html, /compare-telemetry-pill is-latency[^>]*>[\s\S]*?8\.2s/);
  assert.match(html, /compare-telemetry-pill is-cost[^>]*>[\s\S]*?\$0\.02 · 3\.4k tok/);
  assert.match(html, /data-pick-compare-winner="claude" data-compare-root="990"[^>]*>[\s\S]*?Pick Winner/);
  assert.match(html, /data-pick-compare-winner="codex" data-compare-root="990"[^>]*>[\s\S]*?Pick Winner/);
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);

  // Sealed blind round must NOT leak telemetry pills or show Pick Winner before reveal
  const sealedRoot = {
    ...normalRoot,
    seq: 995,
    meta: {
      compare: true,
      blind_compare: true,
      blind_round: { id: 'bld_tel1', targets: ['claude', 'codex'], submitted: ['claude'], status: 'sealed' },
    },
  };
  const sealedReply = {
    seq: 996,
    sender: 'claude',
    body: 'HIDDEN',
    created_at: '2026-12-07T15:11:00Z',
    meta: { blind_round_id: 'bld_tel1', blind_sealed: true, duration_ms: 9999, cost_usd: 0.12, diff_added: 50, diff_deleted: 5 },
  };
  const sealedHtml = renderCompareDeck(sealedRoot, [sealedReply], uiState);
  assert.doesNotMatch(sealedHtml, /compare-col-telemetry/);
  assert.doesNotMatch(sealedHtml, /data-pick-compare-winner/);
});

test('v3.4.0 API helpers, index.html markup, app.js wiring, strict CSP, CSS vars & font-sizes (>= 11px)', async () => {
  // Verify URLs and payloads for the default helpers and the expanded inbox.
  const calls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    await setChannelRelayMode('general', 'review');
    await getPendingRelays({ channel: 'general' });
    await approveRelay('rel_1', 'Edited prompt');
    await dropRelay('rel_2');
    await resumeHopCeiling({ channel: 'general', seq: 55, agent: 'codex' });
    await getNeedsYou({ workspace_id: 'default' });
    await getGitHubIssues({ workspace: 'default' });
    await getGitHubPrs({ workspace: 'default' });
    await getPrFeedback(12, { workspace: 'default' });
    await startIssueWorktree(42, { agent: 'claude', blind: false, channel: 'general' });
    await sendPrFeedback(12, { agent: 'codex', channel: 'general' });
    await getNeedsYou({ workspace_id: 'default', refresh: true });
  } finally {
    globalThis.fetch = origFetch;
  }

  assert.equal(calls[0].method, 'PATCH');
  assert.equal(calls[0].url, '/api/channels/general/relay-mode');
  assert.deepEqual(calls[0].body, { relay_mode: 'review' });
  assert.equal(calls[1].url, '/api/relays?status=pending&channel=general');
  assert.equal(calls[2].url, '/api/relays/rel_1/approve');
  assert.deepEqual(calls[2].body, { edited_body: 'Edited prompt' });
  assert.equal(calls[3].url, '/api/relays/rel_2/drop');
  assert.equal(calls[4].url, '/api/runners/resume-hop');
  assert.deepEqual(calls[4].body, { channel: 'general', seq: 55, agent: 'codex' });
  assert.equal(calls[5].url, '/api/needs-you?workspace_id=default');
  assert.equal(calls[6].url, '/api/git/issues?workspace=default');
  assert.equal(calls[7].url, '/api/git/prs?workspace=default');
  assert.equal(calls[8].url, '/api/git/prs/12/feedback?workspace=default');
  assert.equal(calls[9].url, '/api/git/issues/42/worktree');
  assert.equal(calls[10].url, '/api/git/prs/12/send-feedback');
  assert.equal(calls[11].url, '/api/needs-you?workspace_id=default&refresh=true');

  // 2. Verify index.html v3.4.0 elements & strict CSP
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');
  const html = fs.readFileSync(path.join(root, 'src/public/index.html'), 'utf8');
  assert.match(html, /id="needsYouBtn" class="needs-you-pill hidden"/);
  for (const id of ['acMaxBudget', 'acDailyBudget']) assert.match(html, new RegExp(`id="${id}"[^>]* min="0.01"[^>]* step="0.01"`), 'a cap can be a whole amount');
  assert.match(html, /id="relayModeBtn"/);
  assert.match(html, /id="relayGateBanner"/);
  assert.match(html, /id="needsYouDrawer"/);
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);

  // 3. Verify app.js SSE listeners & winner posting wiring
  const appJs = fs.readFileSync(path.join(root, 'src/public/assets/app.js'), 'utf8');
  for (const evName of ['relay_pending', 'relay_resolved', 'hop_ceiling', 'channel_updated', 'claims_updated', 'blind_round_updated']) {
    assert.match(appJs, new RegExp(`es\\.addEventListener\\('${evName}'`), `app.js wires ${evName} SSE`);
  }
  assert.match(appJs, /openAnswerReview\(\{/);
  const reviewJs = fs.readFileSync(path.join(root, 'src/public/assets/answer-review.js'), 'utf8');
  assert.match(reviewJs, /data-post-choice>Post to room/);
  assert.match(reviewJs, /querySelector\('\[data-post-choice\]'\)\.onclick = async[\s\S]+comparison_revision: thread\.comparison_revision/);

  // 4. Verify app.css zero undefined vars & all v3.4.0 font-sizes >= 11px
  const css = fs.readFileSync(path.join(root, 'src/public/assets/app.css'), 'utf8');
  const defs = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  for (const m of css.matchAll(/var\((--[a-z0-9-]+)(?:,[^)]+)?\)/gi)) {
    assert.ok(defs.has(m[1]), `app.css undefined CSS var ${m[1]}`);
  }
  const v340Section = css.slice(css.indexOf('v3.4.0: Unified "Needs You" Inbox'));
  assert.ok(v340Section.length > 500, 'v3.4.0 CSS section exists');
  assert.match(v340Section, /\.needs-you-pill\b/);
  assert.match(v340Section, /\.relay-mode-pill\.is-review\b/);
  assert.match(v340Section, /\.relay-gate-card\b/);
  assert.match(v340Section, /\.compare-telemetry-pill\b/);
  assert.match(v340Section, /\.gh-ci-fail-badge\b/);
  for (const fm of v340Section.matchAll(/font-size:\s*([0-9.]+)px/gi)) {
    assert.ok(Number(fm[1]) >= 11, `v3.4.0 CSS font-size ${fm[1]}px must be >= 11px`);
  }
});

test('v3.5.0 Scopes List & Kanban render Run in Worktree vs stripped .scope-wt-pill + Diff button safely', () => {
  const now = Date.parse('2026-12-07T17:45:00Z');
  const iso = (deltaMs) => new Date(now + deltaMs).toISOString();

  assert.deepEqual(parseClaimWorktree('hub:claude-scope-12'), {
    raw: 'hub:claude-scope-12',
    id: 'claude-scope-12',
    label: 'claude-scope-12',
  });
  assert.deepEqual(parseClaimWorktree('runner:codex-9'), {
    raw: 'runner:codex-9',
    id: 'codex-9',
    label: 'codex-9',
  });
  assert.equal(parseClaimWorktree(''), null);

  const claims = [
    {
      id: 12,
      scope_key: 'ui:invites',
      project: 'hub',
      target: 'Teammate Invites UI',
      owner: 'claude',
      status: 'active',
      worktree: 'hub:claude-scope-12',
      expires_at: iso(40 * 60000),
      updated_at: iso(-60000),
    },
    {
      id: 13,
      scope_key: 'be:soul',
      project: 'hub',
      target: 'SOUL.md persistence',
      owner: 'codex',
      status: 'active',
      worktree: '',
      expires_at: iso(55 * 60000),
      updated_at: iso(-30000),
    },
    {
      id: 14,
      scope_key: 'qa:xss',
      project: 'hub',
      target: 'Escape <script>wt</script>',
      owner: 'gemini',
      status: 'active',
      worktree: 'runner:wt-<xss>',
      expires_at: null,
      updated_at: iso(-15000),
    },
    {
      id: 15,
      scope_key: 'done:clean',
      project: 'hub',
      target: 'Already Finished',
      owner: 'claude',
      status: 'done',
      worktree: '',
      expires_at: null,
      updated_at: iso(-120000),
    },
  ];

  // Scopes List assertions
  const listHtml = renderClaimsList(claims, new Set(), { nowMs: now });
  assert.match(listHtml, /class="scope-wt-pill"[^>]*>[\s\S]*?claude-scope-12<\/span><\/span>/);
  assert.doesNotMatch(listHtml, /class="scope-wt-pill"[^>]*>[\s\S]*?hub:claude-scope-12<\/span>/, 'leading hub: prefix stripped for display');
  assert.match(listHtml, /data-open-wt-diff="claude-scope-12"[^>]*>[\s\S]*?Diff<\/span><\/button>/);
  assert.doesNotMatch(listHtml, /data-run-claim-worktree="12"/, 'bound scope shows Diff instead of Run in Worktree');
  assert.match(listHtml, /data-claim-menu="13"/);
  const menu13 = renderClaimMenu(claims[1]);
  assert.match(menu13, /data-run-claim-worktree="13"[^>]*>Give @codex a worktree</);
  assert.match(menu13, /data-renew-claim="13"/, 'the menu holds both ways to keep a scope going');
  assert.doesNotMatch(renderClaimMenu(claims[0]), /data-run-claim-worktree/, 'a scope that has a worktree needs no second one');
  assert.doesNotMatch(renderClaimMenu(claims[3]), /data-run-claim-worktree/, 'a done scope has nothing to run');
  assert.match(listHtml, /data-open-wt-diff="wt-&lt;xss&gt;"/, 'runner: prefix stripped and escaped');
  assert.equal(listHtml.toLowerCase().includes('<script'), false);
  assert.doesNotMatch(listHtml, /\sstyle=/i);
  assert.doesNotMatch(listHtml, /\son[a-z]+=/i);

  // Scopes Kanban assertions
  const kanbanHtml = renderScopesKanban(claims, new Set(), { nowMs: now });
  assert.match(kanbanHtml, /class="scope-wt-pill"[^>]*>[\s\S]*?claude-scope-12<\/span><\/span>/);
  assert.match(kanbanHtml, /data-open-wt-diff="claude-scope-12"[^>]*>[\s\S]*?Diff<\/span><\/button>/);
  assert.doesNotMatch(kanbanHtml, /data-run-claim-worktree="12"/);
  assert.match(kanbanHtml, /data-claim-menu="13"/);
  assert.equal(kanbanHtml.toLowerCase().includes('<script'), false);
  assert.doesNotMatch(kanbanHtml, /\sstyle=/i);
  assert.doesNotMatch(kanbanHtml, /\son[a-z]+=/i);
});

test('v3.5.0 Settings Multiplayer Teammate Invites renders form, join link banner, active/revoked rows, XSS escaping & owner gating', () => {
  const now = Date.parse('2026-12-07T17:45:00Z');
  const iso = (deltaMs) => new Date(now + deltaMs).toISOString();

  // Hidden when not owner (teammate role)
  assert.equal(renderTeammateInvitesSection({ isOwner: false }), '');
  const teammateConnHtml = renderConnectionsSettingsTab({
    effective: { baseUrl: 'http://127.0.0.1:18790' },
    isOwner: false,
  });
  assert.doesNotMatch(teammateConnHtml, /Teammate Invites/);

  // Owner view with created join link banner + active, expired, and revoked invites
  const html = renderConnectionsSettingsTab({
    effective: { baseUrl: 'http://192.168.1.50:18790', preset: 'general', runnersEnabled: true },
    activeWorkspace: { id: 'default', name: 'Default Workspace' },
    isOwner: true,
    nowMs: now,
    createdInvite: {
      invite: { id: 'inv_new', handle: 'alex', display_name: 'Alex' },
      raw_token: 'ahub_inv_secret123',
      join_url: '/join?invite=ahub_inv_secret123',
    },
    invites: [
      {
        id: 'inv_1',
        handle: 'alex',
        display_name: 'Alex <Team>',
        created_by: 'human',
        created_at: now - 3600000,
        expires_at: now + 7 * 86400000,
        revoked_at: null,
        last_used_at: now - 600000,
      },
      {
        id: 'inv_2',
        handle: 'sam',
        display_name: 'Sam <script>alert(1)</script>',
        created_by: 'human',
        created_at: iso(-10 * 86400000),
        expires_at: null,
        revoked_at: iso(-3600000),
        last_used_at: null,
      },
    ],
  });

  // Create form fields & button
  assert.match(html, /<h3>[^]*?Teammate Invites<\/h3>/);
  assert.match(html, /data-invite-create-form="1"/);
  assert.match(html, /name="handle"[^>]*placeholder="alex"/);
  assert.match(html, /name="display_name"/);
  assert.match(html, /name="ttl_hours"/);
  assert.match(html, />24h<\/option>/);
  assert.match(html, />7 days<\/option>/);
  assert.match(html, />30 days<\/option>/);
  assert.match(html, />No expiry<\/option>/);
  assert.match(html, /data-create-invite="1"[^>]*>Create Invite Link<\/button>/);

  // Created join link box & plain helper text
  assert.match(html, /class="invite-link-box"/);
  assert.match(html, /http:\/\/192\.168\.1\.50:18790\/join\?invite=ahub_inv_secret123/);
  assert.match(html, /data-copy-invite-link="http:\/\/192\.168\.1\.50:18790\/join\?invite=ahub_inv_secret123"[^>]*>[\s\S]*?Copy Link/);
  assert.match(html, /Teammates chat under their own handle\. They cannot see secrets or owner settings\./);
  assert.match(html, /Send this to your teammate\. It is shown once\./);

  // Active & revoked list rows + XSS escaping (handles both numeric epoch ms and ISO timestamps)
  assert.match(html, /@alex/);
  assert.match(html, /Alex &lt;Team&gt;/);
  assert.match(html, /expires in 7d/);
  assert.match(html, /invite-status-active">Active<\/span>/);
  assert.match(html, /data-revoke-invite="inv_1"[^>]*>Revoke<\/button>/);
  assert.match(html, /@sam/);
  assert.match(html, /invite-status-revoked">Revoked<\/span>/);
  assert.doesNotMatch(html, /data-revoke-invite="inv_2"/, 'revoked invite must not render Revoke button');
  assert.equal(html.toLowerCase().includes('<script'), false);
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
});

test('v3.5.0 SOUL.md Room Persona editor renders live 4,000-char budget meter cleanly and safely', () => {
  assert.equal(SOUL_PROFILE_LIMIT, 4000);
  assert.equal(formatSoulCharBudget(0, 4000), '0 / 4,000 chars');
  assert.equal(formatSoulCharBudget(1234, 4000), '1,234 / 4,000 chars');

  const emptyHtml = renderSoulProfileEditor({ content: '' });
  assert.match(emptyHtml, /data-memory-profile-form="soul"/);
  assert.match(emptyHtml, /Room Persona &amp; Rules \(SOUL\.md\)/);
  assert.match(emptyHtml, /data-profile-count="soul">0 \/ 4,000 chars<\/span>/);
  assert.match(emptyHtml, /data-profile-meter="soul" value="0" max="100"/);
  assert.match(emptyHtml, /name="syncDisk" checked/);
  assert.doesNotMatch(emptyHtml, /\sstyle=/i);
  assert.doesNotMatch(emptyHtml, /\son[a-z]+=/i);

  const warnHtml = renderSoulProfileEditor({
    content: `${'x'.repeat(3500)}<script>xss</script>`,
    diskPath: '.agent-hub/SOUL.md',
    updatedAt: '2026-12-07T17:40:00Z',
  });
  assert.match(warnHtml, /soul-char-count is-warn/);
  assert.match(warnHtml, /usage-meter is-warn/);
  assert.match(warnHtml, /3,520 \/ 4,000 chars/);
  assert.match(warnHtml, /\.agent-hub\/SOUL\.md/);
  assert.equal(warnHtml.toLowerCase().includes('<script'), false);
  assert.doesNotMatch(warnHtml, /\sstyle=/i);
  assert.doesNotMatch(warnHtml, /\son[a-z]+=/i);
});

test('v3.5.0 API helpers, index.html markup, app.js wiring, strict CSP, CSS vars & font-sizes (>= 11px)', async () => {
  // 1. Verify all 4 new exported API helpers call exact locked contract endpoints & payloads
  const calls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    await listInvites();
    await createInvite({ handle: 'alex', display_name: 'Alex', ttl_hours: 168 });
    await createInvite({ handle: 'sam', ttl_hours: '' });
    await revokeInvite('inv_9');
    await runClaimInWorktree(12, { channel: 'general', agent: 'claude' });
  } finally {
    globalThis.fetch = origFetch;
  }

  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].url, '/api/invites');
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].url, '/api/invites');
  assert.deepEqual(calls[1].body, { handle: 'alex', display_name: 'Alex', ttl_hours: 168 });
  assert.equal(calls[2].method, 'POST');
  assert.equal(calls[2].url, '/api/invites');
  assert.deepEqual(calls[2].body, { handle: 'sam', ttl_hours: 0 });
  assert.equal(calls[3].method, 'DELETE');
  assert.equal(calls[3].url, '/api/invites/inv_9');
  assert.equal(calls[4].method, 'POST');
  assert.equal(calls[4].url, '/api/claims/12/worktree');
  assert.deepEqual(calls[4].body, { agent: 'claude', channel: 'general' });

  // 2. Verify index.html v3.5.0 markup (#teammateBadge & SOUL.md tab) & strict CSP
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');
  const html = fs.readFileSync(path.join(root, 'src/public/index.html'), 'utf8');
  assert.match(html, /id="teammateBadge" class="teammate-pill hidden"/);
  assert.match(html, /data-mem-tab="soul"[^>]*>Room Persona \(SOUL\.md\)<\/button>/);
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);

  // 3. Verify app.js v3.5.0 wiring (teammate session, Run in Worktree, invites, SOUL.md)
  const appJs = fs.readFileSync(path.join(root, 'src/public/assets/app.js'), 'utf8');
  assert.match(appJs, /state\.publicConfig\?\.currentActor/);
  assert.match(appJs, /currentActor\(\)\?\.role/);
  assert.match(appJs, /@\$?\{handle\} · Teammate/);
  assert.match(appJs, /\[data-run-claim-worktree\]/);
  assert.match(appJs, /runClaimInWorktree\(/);
  assert.match(appJs, /\[data-invite-create-form\]/);
  assert.match(appJs, /\[data-revoke-invite\]/);
  assert.match(appJs, /renderSoulProfileEditor\(/);
  assert.match(appJs, /Saved Room Persona \(SOUL\.md\)/);

  // 4. Verify app.css zero undefined CSS vars & all v3.5.0 font-sizes >= 11px
  const css = fs.readFileSync(path.join(root, 'src/public/assets/app.css'), 'utf8');
  const defs = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  for (const m of css.matchAll(/var\((--[a-z0-9-]+)(?:,[^)]+)?\)/gi)) {
    assert.ok(defs.has(m[1]), `app.css undefined CSS var ${m[1]}`);
  }
  const v350Idx = css.indexOf('v3.5.0: Multiplayer Teammate Invites');
  assert.ok(v350Idx > 0, 'v3.5.0 CSS section exists');
  const v350Section = css.slice(v350Idx);
  assert.match(v350Section, /\.teammate-pill\b/);
  assert.match(v350Section, /\.invite-link-box\b/);
  assert.match(v350Section, /\.scope-wt-pill\b/);
  assert.match(v350Section, /\.soul-char-count\b/);
  for (const fm of v350Section.matchAll(/font-size:\s*([0-9.]+)px/gi)) {
    assert.ok(Number(fm[1]) >= 11, `v3.5.0 CSS font-size ${fm[1]}px must be >= 11px`);
  }
});

test('v3.6.0 Connect Apps: Cursor file protection can be turned on and off (XSS & strict CSP)', () => {
  const pubCfg = { rootDir: '/path/to/agent-hub', baseUrl: 'http://127.0.0.1:18790' };
  const cursorSnip = buildConnectSnippet('cursor', 'cursor', pubCfg);

  // 1. Off: says what it does and which file it changes
  const uninstalledHtml = renderConnectDetails(cursorSnip, {
    agentName: 'cursor',
    localSetupAvailable: true,
    setupClient: { id: 'cursor', configured: true },
    hooksStatus: {
      ok: true,
      clients: {
        cursor: {
          id: 'cursor',
          name: 'Cursor',
          configPath: '/home/dev/.cursor/hooks.json',
          installed: false,
          leaseGuardInstalled: false,
          exists: false,
        },
      },
    },
  });
  assert.match(uninstalledHtml, /<strong>File protection<\/strong>/);
  assert.match(visibleText(uninstalledHtml), /Stops Cursor from editing files that another AI has claimed\./);
  assert.match(visibleText(uninstalledHtml), /Adds hooks to \/home\/dev\/\.cursor\/hooks\.json and saves a backup first/);
  assert.match(uninstalledHtml, /data-setup-hooks-action="install" data-hooks-client="cursor">Turn On</);
  assert.doesNotMatch(uninstalledHtml, /connect-hooks-pill/);
  assert.doesNotMatch(uninstalledHtml, /\sstyle=/i);
  assert.doesNotMatch(uninstalledHtml, /\son[a-z]+=/i);

  // 2. On: a pill, one button to turn it off & the escaped path
  const installedHtml = renderConnectDetails(cursorSnip, {
    agentName: 'cursor',
    localSetupAvailable: true,
    setupClient: { id: 'cursor', configured: true },
    hooksStatus: {
      ok: true,
      clients: {
        cursor: {
          id: 'cursor',
          name: 'Cursor',
          configPath: '/home/<script>dev</script>/.cursor/hooks.json',
          installed: true,
          leaseGuardInstalled: true,
          exists: true,
        },
      },
    },
  });
  assert.match(installedHtml, /class="connect-hooks-pill">[^]*?On<\/span>/);
  assert.match(installedHtml, /data-setup-hooks-action="uninstall" data-hooks-client="cursor">Turn Off</);
  assert.match(installedHtml, /\/home\/&lt;script&gt;dev&lt;\/script&gt;\/\.cursor\/hooks\.json/);
  assert.equal(installedHtml.toLowerCase().includes('<script'), false);
  assert.doesNotMatch(installedHtml, /\sstyle=/i);
  assert.doesNotMatch(installedHtml, /\son[a-z]+=/i);

  // 3. Apply result feedback renders backup path cleanly
  const appliedHtml = renderConnectDetails(cursorSnip, {
    agentName: 'cursor',
    localSetupAvailable: true,
    hooksStatus: { clients: { cursor: { installed: true, leaseGuardInstalled: true } } },
    hooksResult: { ok: true, client: 'cursor', action: 'install', backup: '/home/dev/.cursor/hooks.json.bak-1' },
  });
  assert.match(appliedHtml, /Turned on file protection\./);
  assert.match(appliedHtml, /hooks\.json\.bak-1/);
  assert.doesNotMatch(appliedHtml, /\sstyle=/i);
});

test('v3.6.0 Connect Apps: ChatGPT (Web & Desktop) connector card, snippet, origin toggle, XSS & strict CSP', () => {
  // 1. chatgpt is in CONNECT_APPS catalog & popular filter while Claude Desktop remains first
  assert.equal(CONNECT_APPS[0].id, 'claude-desktop');
  const chatgptEntry = CONNECT_APPS.find((a) => a.id === 'chatgpt');
  assert.ok(chatgptEntry, 'chatgpt client exists in CONNECT_APPS');
  assert.equal(chatgptEntry.label, 'ChatGPT (Web & Desktop)');
  assert.equal(chatgptEntry.cliClient, false);
  assert.ok(filterConnectApps('popular').some((a) => a.id === 'chatgpt'));

  // 2. Snippet includes /mcp?agent=chatgpt, Bearer token, tunnel commands & detected Tailscale URL
  const remoteAccess = {
    ok: true,
    port: 18790,
    localUrl: 'http://127.0.0.1:18790',
    lanUrls: ['http://192.168.1.44:18790'],
    tailscale: {
      installed: true,
      running: true,
      dnsName: 'devbox.tail99.ts.net',
      httpsUrl: 'https://devbox.tail99.ts.net',
      ip: '100.64.0.9',
    },
    allowedOrigins: [],
    chatgptOriginsEnabled: false,
    tunnelCommands: {
      tailscaleFunnel: 'tailscale funnel 18790',
      cloudflared: 'cloudflared tunnel --url http://127.0.0.1:18790',
    },
  };
  const snip = buildConnectSnippet('chatgpt', 'chatgpt', { baseUrl: 'http://127.0.0.1:18790', remoteAccess }, 'ahub_ag_chat123');
  assert.match(snip.code, /https:\/\/devbox\.tail99\.ts\.net\/mcp\?agent=chatgpt/);
  assert.match(snip.code, /Authorization: Bearer ahub_ag_chat123/);
  assert.match(snip.code, /tailscale funnel 18790/);
  assert.doesNotMatch(snip.code, /cloudflared tunnel --url/, 'the hub refuses the address of a tunnel that it did not start');

  // 3. renderConnectDetails renders ChatGPT connector box + 1-click Allow ChatGPT Origins shortcut & escapes XSS
  const disabledHtml = renderConnectDetails(snip, {
    agentName: 'chatgpt',
    localSetupAvailable: true,
    remoteAccess: {
      ...remoteAccess,
      tunnelCommands: {
        tailscaleFunnel: 'tailscale funnel 18790 #<script>bad()</script>',
        cloudflared: 'cloudflared tunnel --url http://127.0.0.1:18790',
      },
    },
  });
  assert.match(disabledHtml, /connect-chatgpt-box/);
  assert.doesNotMatch(disabledHtml, /cloudflared tunnel --url/);
  assert.match(disabledHtml, /data-toggle-chatgpt-origins="enable"[^>]*>[\s\S]*?<span>Allow chatgpt\.com<\/span>/);
  assert.match(disabledHtml, /https:\/\/devbox\.tail99\.ts\.net\/mcp\?agent=chatgpt/);
  assert.doesNotMatch(disabledHtml, /data-setup-apply="connect"/, 'remote ChatGPT connector has no local auto-connect button');
  assert.equal(disabledHtml.toLowerCase().includes('<script'), false);
  assert.doesNotMatch(disabledHtml, /\sstyle=/i);
  assert.doesNotMatch(disabledHtml, /\son[a-z]+=/i);

  const enabledHtml = renderConnectDetails(snip, {
    agentName: 'chatgpt',
    localSetupAvailable: true,
    remoteAccess: { ...remoteAccess, chatgptOriginsEnabled: true, allowedOrigins: ['https://chatgpt.com'] },
  });
  assert.match(enabledHtml, /chatgpt\.com allowed/);
  assert.match(enabledHtml, /data-toggle-chatgpt-origins="disable"[^>]*>[\s\S]*?<span>Stop Allowing chatgpt\.com<\/span>/);
  assert.doesNotMatch(enabledHtml, /\sstyle=/i);
});

test('v3.6.0 Settings Remote Access, Tailscale, ChatGPT Origins & Audit Log section renders cleanly with owner gating, XSS escaping & strict CSP', () => {
  // 1. Hidden for teammates (owner-only)
  assert.equal(renderRemoteAccessSection({ ok: true, lanUrls: ['http://10.0.0.2:18790'] }, { isOwner: false }), '');
  const teammateTab = renderConnectionsSettingsTab({
    effective: { baseUrl: 'http://127.0.0.1:18790' },
    isOwner: false,
    remoteAccess: { ok: true, lanUrls: ['http://10.0.0.2:18790'], chatgptOriginsEnabled: true },
  });
  assert.doesNotMatch(teammateTab, /data-toggle-chatgpt-origins/);
  assert.doesNotMatch(teammateTab, /data-export-audit-jsonl/);
  assert.doesNotMatch(teammateTab, /Remote Access|Audit Log/);

  // 2. Owner view with Tailscale running, LAN URLs, ChatGPT enabled, and malicious payloads
  const runningHtml = renderConnectionsSettingsTab({
    effective: { baseUrl: 'http://127.0.0.1:18790', preset: 'general', runnersEnabled: true },
    activeWorkspace: { id: 'default', name: 'Default Workspace' },
    isOwner: true,
    remoteAccess: {
      ok: true,
      port: 18790,
      localUrl: 'http://127.0.0.1:18790',
      lanUrls: ['http://192.168.1.50:18790', 'http://10.0.0.7:18790/<xss>'],
      tailscale: {
        installed: true,
        running: true,
        dnsName: 'hub.tail42.ts.net',
        httpsUrl: 'https://hub.tail42.ts.net',
        ip: '100.64.1.2',
      },
      allowedOrigins: ['https://chatgpt.com', 'https://chat.openai.com', 'https://hub.tail42.ts.net'],
      chatgptOriginsEnabled: true,
      tunnelCommands: {
        tailscaleFunnel: 'tailscale funnel 18790',
        cloudflared: 'cloudflared tunnel --url http://127.0.0.1:18790',
      },
    },
  });
  assert.match(runningHtml, /Phone &amp; LAN URLs/);
  assert.match(runningHtml, /Tailscale HTTPS/);
  assert.ok(runningHtml.includes('<code class="remote-url-code">https://hub.tail42.ts.net</code>'));
  assert.ok(runningHtml.includes('<code class="remote-url-code">http://192.168.1.50:18790</code>'));
  assert.ok(runningHtml.includes('<code class="remote-url-code">http://10.0.0.7:18790/&lt;xss&gt;</code>'));
  assert.ok(runningHtml.includes('chatgpt.com allowed'));
  assert.match(runningHtml, /tailscale funnel 18790/);
  assert.doesNotMatch(runningHtml, /cloudflared tunnel --url/);
  assert.match(visibleText(runningHtml), /The Tailscale address needs tailscale serve --bg http:\/\/127\.0\.0\.1:18790 on this computer\./);
  assert.match(runningHtml, /data-toggle-chatgpt-origins="disable"/);
  assert.match(runningHtml, /data-remote-origin="https:\/\/hub\.tail42\.ts\.net" data-remote-origin-action="remove"[^>]*>Stop Allowing Tailscale</);
  assert.match(runningHtml, /data-export-audit-jsonl="1"[^>]*>[\s\S]*?<span>Export Audit Log<\/span>/);
  assert.equal(runningHtml.toLowerCase().includes('<script'), false);
  assert.doesNotMatch(runningHtml, /\sstyle=/i);
  assert.doesNotMatch(runningHtml, /\son[a-z]+=/i);

  // 3. Tailscale absent + no LAN URLs + ChatGPT disabled
  const absentHtml = renderRemoteAccessSection({
    ok: true,
    port: 18790,
    localUrl: 'http://127.0.0.1:18790',
    lanUrls: [],
    tailscale: { installed: false, running: false, dnsName: null, httpsUrl: null, ip: null },
    allowedOrigins: [],
    chatgptOriginsEnabled: false,
    tunnelCommands: {
      tailscaleFunnel: 'tailscale funnel 18790',
      cloudflared: 'cloudflared tunnel --url http://127.0.0.1:18790',
    },
  });
  assert.match(absentHtml, /Right now this hub only answers on this computer\./);
  assert.match(absentHtml, /<strong>Tailscale<\/strong> was not found\./);
  assert.doesNotMatch(absentHtml, /data-remote-pair-qr|remote-url-row/, 'no address and no sign-in code before a phone can reach the hub');
  assert.match(absentHtml, /data-toggle-chatgpt-origins="enable"[^>]*>[\s\S]*?<span>Allow chatgpt\.com<\/span>/);
  assert.match(absentHtml, /data-export-audit-jsonl="1"/);
  assert.doesNotMatch(absentHtml, /\sstyle=/i);
  assert.doesNotMatch(absentHtml, /\son[a-z]+=/i);

  // 4. An HTTPS address of the owner's own counts as a way in; the ones for ChatGPT and a stopped Tailscale do not
  const access = (allowedOrigins, extra = {}) => ({ port: 18790, lanUrls: [], lanAddress: '192.168.1.42', tailscale: { installed: false, running: false }, allowedOrigins, ...extra });
  const own = access(['https://chatgpt.com', 'https://hub.example.com']);
  assert.equal(reachableHubUrl(own), 'https://hub.example.com');
  const ownHtml = renderRemoteAccessSection(own);
  assert.match(ownHtml, /<code class="remote-url-code">https:\/\/hub\.example\.com<\/code>[^]*data-remote-pair-qr/);
  assert.doesNotMatch(ownHtml, /only answers on this computer/);
  assert.equal(reachableHubUrl(access(['https://pc.tail1.ts.net'])), 'https://pc.tail1.ts.net', 'Tailscale runs, but the hub cannot see it');
  assert.equal(reachableHubUrl(access(['https://pc.tail1.ts.net'], { tailscale: { installed: true, running: false } })), '');
  assert.equal(reachableHubUrl(access(['https://chatgpt.com', 'http://127.0.0.1:5173'])), '');

  // "Only answers on this computer" needs the hub's answer, and is wrong on a page that was opened at another address
  assert.doesNotMatch(renderRemoteAccessSection(null), /only answers on this computer/);
  globalThis.location = { origin: 'http://hub.lan:18790' };
  try {
    assert.doesNotMatch(renderRemoteAccessSection(access(['http://hub.lan:18790'])), /only answers on this computer/);
  } finally {
    delete globalThis.location;
  }

  // 5. The same-network advice keeps 127.0.0.1 working, and the desktop app, which sets its own address, does not get it
  const sameNetwork = /Same network: restart the hub with AGENT_HUB_HOST=0\.0\.0\.0 and AGENT_HUB_ALLOWED_ORIGINS=http:\/\/192\.168\.1\.42:18790 \./;
  assert.match(visibleText(renderRemoteAccessSection(access([]))), sameNetwork);
  globalThis.window = { __TAURI__: {} };
  try {
    assert.doesNotMatch(visibleText(renderRemoteAccessSection(access([]))), /Same network/);
  } finally {
    delete globalThis.window;
  }
});

test('v3.6.0 Blocked wake chip for external_app_protected says why in plain words and offers to start its CLI as a second agent or enable Auto-Wake', () => {
  const msg = {
    seq: 412,
    channel: 'general',
    sender: 'human',
    kind: 'chat',
    body: '@grok check the tests',
    mentions: ['grok'],
    created_at: '2026-12-10T10:00:00Z',
  };

  // 1. phase === 'blocked' with external_app_protected shows readable copy and both ways to start it
  const blockedState = {
    channel: 'general',
    agents: [agent('human'), agent('grok')],
    publicConfig: { defaultHuman: 'human' },
    messages: [msg],
    wakeStatusBySeq: new Map([
      [412, new Map([['grok', { agent: 'grok', channel: 'general', seq: 412, phase: 'blocked', reason: 'external_app_protected' }]])],
    ]),
  };
  const chipHtml = renderMessageWakeStrip(msg, blockedState);
  assert.match(chipHtml, /<strong>@grok<\/strong> runs in its own app, so the hub did not start it/);
  assert.doesNotMatch(chipHtml.replace(/<[^>]+>/g, ' '), /external_app_protected/, 'raw machine code must not be shown');
  assert.match(chipHtml, /class="btn-secondary btn-xs msg-wake-btn" data-enable-auto-wake-agent="grok" data-wake-seq="412" data-wake-channel="general">Enable Auto-Wake<\/button>/);
  assert.match(chipHtml, /class="btn-secondary btn-xs msg-wake-btn" data-wake-agent="grok" data-wake-seq="412" data-wake-channel="general">Start its CLI as a second agent<\/button>/);
  assert.doesNotMatch(chipHtml, /\sstyle=/i);
  assert.doesNotMatch(chipHtml, /\son[a-z]+=/i);

  // 2. Other blocked reasons remain cleanly formatted and escaped
  const otherState = {
    ...blockedState,
    wakeStatusBySeq: new Map([
      [
        412,
        new Map([
          ['codex', { agent: 'codex', channel: 'general', seq: 412, phase: 'blocked', reason: 'hop_ceiling' }],
          ['bot<x>', { agent: 'bot<x>', channel: 'ch<1>', seq: 412, phase: 'blocked', reason: '<script>bad</script>' }],
        ]),
      ],
    ]),
  };
  const otherHtml = renderMessageWakeStrip(msg, otherState);
  assert.match(otherHtml, /<strong>@codex<\/strong> was not woken: too many agent-to-agent messages in a row/);
  assert.match(otherHtml, /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.equal(otherHtml.toLowerCase().includes('<script'), false);
  assert.doesNotMatch(otherHtml, /\sstyle=/i);

  // 3. delivery.undelivered with external_app_protected also surfaces human-readable copy + both buttons
  const deliveryState = {
    channel: 'general',
    agents: [agent('human'), agent('grok')],
    publicConfig: { defaultHuman: 'human' },
    messages: [msg],
    deliveryBySeq: new Map([
      [412, { delivered: [], undelivered: [{ agent: 'grok', reason: 'external_app_protected' }], warnings: [] }],
    ]),
  };
  const delivHtml = renderMessageWakeStrip(msg, deliveryState);
  assert.match(delivHtml, /runs in its own app, so the hub did not start it/);
  assert.match(delivHtml, /data-enable-auto-wake-agent="grok"/);
  assert.match(delivHtml, /data-wake-agent="grok"/);
  assert.doesNotMatch(delivHtml, /\sstyle=/i);
});

test('v3.6.0 API helpers, app.js Ctrl+K Jump Anywhere + teammate gating + audit export + auto-wake wiring, & CSS integrity', async () => {
  // 1. Verify getRemoteAccess & updateRemoteOrigins API helpers
  const calls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
    return new Response(JSON.stringify({ ok: true, allowedOrigins: ['https://chatgpt.com'], chatgptOriginsEnabled: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    await getRemoteAccess();
    await updateRemoteOrigins({ enableChatGPT: true });
    await updateRemoteOrigins({ enableChatGPT: false, addOrigin: 'https://demo.ts.net', removeOrigin: 'https://old.ts.net' });
  } finally {
    globalThis.fetch = origFetch;
  }
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].url, '/api/remote-access');
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].url, '/api/remote-access/origins');
  assert.deepEqual(calls[1].body, { enableChatGPT: true });
  assert.equal(calls[2].method, 'POST');
  assert.equal(calls[2].url, '/api/remote-access/origins');
  assert.deepEqual(calls[2].body, {
    enableChatGPT: false,
    addOrigin: 'https://demo.ts.net',
    removeOrigin: 'https://old.ts.net',
  });

  // 2. Verify app.js v3.6.0 wiring (Ctrl+K Jump Anywhere, teammate gating, audit-jsonl, ChatGPT toggle, Cursor hooks, Enable Auto-Wake)
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');
  const appJs = fs.readFileSync(path.join(root, 'src/public/assets/app.js'), 'utf8');

  assert.match(appJs, /const PALETTE_GROUPS\s*=\s*\[[\s\S]*?'Worktrees'[\s\S]*?'Scopes'[\s\S]*?'Findings'/);
  assert.match(appJs, /const isTeammate\s*=\s*isTeammateSession\(\)/);
  assert.match(appJs, /group:\s*'Worktrees'/);
  assert.match(appJs, /group:\s*'Scopes'/);
  assert.match(appJs, /group:\s*'Findings'/);
  assert.match(appJs, /Export audit log \(\.jsonl\)/);
  assert.match(appJs, /\/api\/export\?format=audit-jsonl/);
  assert.match(appJs, /agent-hub-audit\.jsonl/);
  assert.match(appJs, /\[data-toggle-chatgpt-origins\]/);
  assert.match(appJs, /\[data-export-audit-jsonl\]/);
  assert.match(appJs, /\[data-enable-auto-wake-agent\]/);
  assert.match(appJs, /enableAutoWakeForAgent\(/);
  assert.match(appJs, /Auto-Wake enabled for @\$\{cleanId\}/);
  assert.match(appJs, /changeRemoteOrigins\(\{ enableChatGPT \}/);
  assert.match(appJs, /HOOK_APPS\[clientKey\]/);

  // 3. Verify app.css zero undefined CSS custom properties & all v3.6.0 font-sizes >= 11px
  const css = fs.readFileSync(path.join(root, 'src/public/assets/app.css'), 'utf8');
  const defs = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  for (const m of css.matchAll(/var\((--[a-z0-9-]+)(?:,[^)]+)?\)/gi)) {
    assert.ok(defs.has(m[1]), `app.css undefined CSS var ${m[1]}`);
  }
  const v360Idx = css.indexOf('v3.6.0: Cursor Lock Guard');
  assert.ok(v360Idx > 0, 'v3.6.0 CSS section exists');
  const v360Section = css.slice(v360Idx);
  assert.match(v360Section, /\.connect-chatgpt-box\b/);
  assert.match(v360Section, /\.remote-access-card\b/);
  assert.match(v360Section, /\.remote-url-row\.is-tailscale\b/);
  assert.match(v360Section, /\.remote-audit-btn\b/);
  assert.match(v360Section, /\.msg-wake-chip\.is-external-protected\b/);
  for (const fm of v360Section.matchAll(/font-size:\s*([0-9.]+)px/gi)) {
    assert.ok(Number(fm[1]) >= 11, `v3.6.0 CSS font-size ${fm[1]}px must be >= 11px`);
  }
});

test('v3.7.0 renderBrowserInspectorPane & renderBrowserConsolePane cover all 4 modes, unavailable fallback, XSS escaping & strict CSP', () => {
  const validPngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  // 1. Without a page the stage says why, and there is nothing to work on. With one, every mode shows errors.
  for (const mode of ['inspect', 'annotate', 'interact', 'console']) {
    assert.equal(renderBrowserInspectorPane({ mode, status: { available: true, running: true }, error: 'Nothing answers' }), '', mode);
    const failedHtml = renderBrowserInspectorPane({ mode, screenshotDataUrl: validPngDataUrl, error: 'Nothing answers at <b>localhost</b>' });
    assert.match(failedHtml, /role="alert">Nothing answers at &lt;b&gt;localhost&lt;\/b&gt;</, mode);
  }

  // 2. Inspect mode (empty guidance)
  const emptyInspectHtml = renderBrowserInspectorPane({
    mode: 'inspect',
    screenshotDataUrl: validPngDataUrl,
    inspectedElement: null,
  });
  assert.match(emptyInspectHtml, /Click an element in the page to see its selector and styles, and to send it to an agent\./);
  assert.doesNotMatch(emptyInspectHtml, /\sstyle=/i);
  assert.doesNotMatch(emptyInspectHtml, /\son[a-z]+=/i);

  // 3. Inspect mode (populated element with styles, dimensions, crop, target quick-pick & XSS escaping)
  const inspectHtml = renderBrowserInspectorPane(
    {
      mode: 'inspect',
      screenshotDataUrl: validPngDataUrl,
      note: 'Increase padding & <contrast>',
      targetAgent: 'claude',
      cropDataUrl: validPngDataUrl,
      inspectedElement: {
        found: true,
        tag: 'button',
        selector: 'header > button.cta-<xss>',
        role: 'button',
        rect: { x: 24, y: 18, width: 142.4, height: 39.6 },
        styles: {
          fontSize: '14px',
          color: 'rgb(255, 255, 255)',
          backgroundColor: 'rgb(189, 67, 34)',
          padding: '8px 14px',
          display: 'inline-flex',
        },
        outerHtml: '<button class="cta" onclick="alert(1)"><script>xss()</script>Sign up</button>',
      },
    },
    { agents: ['claude', 'codex'] },
  );
  assert.match(inspectHtml, /&lt;button&gt;/);
  assert.match(inspectHtml, /header &gt; button\.cta-&lt;xss&gt;/);
  assert.match(inspectHtml, /142×40/);
  assert.match(inspectHtml, /fontSize[\s\S]*?14px/);
  assert.match(inspectHtml, /color[\s\S]*?rgb\(255, 255, 255\)/);
  assert.match(inspectHtml, /backgroundColor[\s\S]*?rgb\(189, 67, 34\)/);
  assert.match(inspectHtml, /padding[\s\S]*?8px 14px/);
  assert.match(inspectHtml, /display[\s\S]*?inline-flex/);
  assert.match(inspectHtml, /data-browser-note-input="1"/);
  assert.match(inspectHtml, /Increase padding &amp; &lt;contrast&gt;/);
  assert.match(inspectHtml, /data-browser-target="claude"[^>]*aria-pressed="true"/);
  assert.match(inspectHtml, /data-browser-target="codex"/);
  assert.match(inspectHtml, /data-browser-send="element"[^>]*>[\s\S]*?<span>Send Element<\/span>/);
  assert.match(inspectHtml, /class="browser-crop-thumb" src="data:image\/png;base64,/);
  assert.equal(inspectHtml.toLowerCase().includes('<script'), false, 'outerHtml script tags must be escaped');
  assert.match(inspectHtml, /&lt;button class=&quot;cta&quot; onclick=&quot;alert\(1\)&quot;&gt;/, 'outerHtml event handlers stay inert text');
  assert.doesNotMatch(inspectHtml, /<[^>]*\s(?:style|on[a-z]+)=/i, 'zero inline style or on* attributes on any rendered HTML tag');

  // Defense-in-depth: unsafe cropDataUrl scheme is dropped, and clean inspect output has zero style=/on*= anywhere
  const badCropHtml = renderBrowserInspectorPane({
    mode: 'inspect',
    screenshotDataUrl: validPngDataUrl,
    cropDataUrl: 'javascript:alert(1)',
    inspectedElement: { found: true, tag: 'div', selector: '#hero', rect: { x: 0, y: 0, width: 100, height: 50 }, styles: {} },
  });
  assert.doesNotMatch(badCropHtml, /javascript:/i);
  assert.doesNotMatch(badCropHtml, /browser-crop-thumb/);
  assert.doesNotMatch(badCropHtml, /\sstyle=/i);
  assert.doesNotMatch(badCropHtml, /\son[a-z]+=/i);

  // 4. Annotate mode (Pin vs Box toggle, Undo/Clear, numbered #1/#2 list + XSS escaping)
  const annotateHtml = renderBrowserInspectorPane(
    {
      mode: 'annotate',
      annotateTool: 'box',
      screenshotDataUrl: validPngDataUrl,
      targetAgent: 'codex',
      annotations: [
        { num: 1, kind: 'pin', x: 120, y: 80, note: 'Fix <alignment> here' },
        { num: 2, kind: 'box', x: 200, y: 150, w: 320, h: 110, note: 'Make card <script>safe</script>' },
      ],
    },
    { agents: ['claude', 'codex'] },
  );
  assert.match(annotateHtml, /data-annotate-tool="pin"[^>]*aria-pressed="false"[^>]*>Drop Pin<\/button>/);
  assert.match(annotateHtml, /data-annotate-tool="box"[^>]*aria-pressed="true"[^>]*>Draw Box<\/button>/);
  assert.match(annotateHtml, /data-annotate-undo="1"/);
  assert.match(annotateHtml, /data-annotate-clear="1"/);
  assert.match(annotateHtml, /#1<\/span>/);
  assert.match(annotateHtml, /#2<\/span>/);
  assert.match(annotateHtml, /data-annotation-note-idx="0"[^>]*value="Fix &lt;alignment&gt; here"/);
  assert.match(annotateHtml, /data-annotation-note-idx="1"[^>]*value="Make card &lt;script&gt;safe&lt;\/script&gt;"/);
  assert.match(annotateHtml, /data-annotation-remove-idx="0"/);
  assert.match(annotateHtml, /data-annotation-remove-idx="1"/);
  assert.match(annotateHtml, /data-browser-send="annotated"[^>]*>[\s\S]*?<span>Send Screenshot<\/span>/);
  assert.equal(annotateHtml.toLowerCase().includes('<script'), false);
  assert.doesNotMatch(annotateHtml, /\sstyle=/i);
  assert.doesNotMatch(annotateHtml, /\son[a-z]+=/i);

  // 5. Interact mode (click guidance + quick type form)
  const interactHtml = renderBrowserInspectorPane({
    mode: 'interact',
    screenshotDataUrl: validPngDataUrl,
    typeSelector: 'input[name="email"]',
    typeText: 'dev@example.com',
  });
  assert.match(interactHtml, /Clicks go to the live page\./);
  assert.match(interactHtml, /data-browser-type-form="1"/);
  assert.match(interactHtml, /name="selector"[^>]*value="input\[name=&quot;email&quot;\]"/);
  assert.match(interactHtml, /name="text"[^>]*value="dev@example\.com"/);
  assert.doesNotMatch(interactHtml, /\sstyle=/i);
  assert.doesNotMatch(interactHtml, /\son[a-z]+=/i);

  // 6. Console mode (JS exceptions, logs, HTTP >= 400 network errors, Send Errors to Chat & XSS escaping)
  const consoleHtml = renderBrowserInspectorPane(
    {
      mode: 'console',
      screenshotDataUrl: validPngDataUrl,
      consoleEntries: [
        { level: 'error', text: 'Uncaught TypeError: Cannot read <x>', url: 'http://localhost:3000/app.js', line: 42 },
        { level: 'warn', text: 'Deprecated prop used' },
        { level: 'log', text: 'Mounted <script>bad()</script>' },
      ],
      networkErrors: [
        { status: 500, method: 'POST', url: 'http://localhost:3000/api/checkout?x=<1>', error: 'Internal Server Error' },
      ],
    },
    { agents: ['claude', 'codex'] },
  );
  assert.match(consoleHtml, /Failed requests \(1\)/);
  assert.match(consoleHtml, /Console \(3\)/);
  assert.match(consoleHtml, /Uncaught TypeError: Cannot read &lt;x&gt;/);
  assert.match(consoleHtml, /http:\/\/localhost:3000\/api\/checkout\?x=&lt;1&gt;/);
  assert.match(consoleHtml, /data-browser-send="console"[^>]*>[\s\S]*?<span>Send Errors<\/span>/);
  assert.equal(consoleHtml.toLowerCase().includes('<script'), false);
  assert.doesNotMatch(consoleHtml, /\sstyle=/i);
  assert.doesNotMatch(consoleHtml, /\son[a-z]+=/i);

  // Direct renderBrowserConsolePane empty state
  const emptyConsoleHtml = renderBrowserConsolePane({ entries: [], network_errors: [] });
  assert.match(emptyConsoleHtml, /No logs or errors yet\./);
  assert.doesNotMatch(emptyConsoleHtml, /data-browser-send/, 'nothing to send yet');
  const logsOnlyHtml = renderBrowserConsolePane({ entries: [{ level: 'log', text: 'Mounted' }], network_errors: [] });
  assert.match(logsOnlyHtml, /<span>Send Logs<\/span>/);
  assert.doesNotMatch(emptyConsoleHtml, /\sstyle=/i);
});

test('v3.7.0 API helpers (all 9 endpoints), index.html strict CSP, app.js canvas/teammate/Ctrl+K wiring & CSS integrity', async () => {
  // 1. Verify all 9 browser API helpers hit exact locked backend routes & payloads
  const calls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    await getBrowserStatus();
    await openBrowserPreview({ url: 'http://localhost:3000', viewport: { width: 1280, height: 800 }, allowRemote: false });
    await inspectBrowserAt({ x: 320, y: 180 });
    await clickBrowserPreview({ x: 400, y: 210 });
    await typeBrowserPreview({ selector: '#email', text: 'hi@local', clear: true, submit: true });
    await getBrowserScreenshot();
    await getBrowserConsole();
    await sendBrowserToChat({
      channel: 'general',
      to: '@claude',
      note: 'Fix CTA contrast',
      includeScreenshot: true,
      annotations: [{ num: 1, kind: 'pin', x: 100, y: 60, note: 'Darken background' }],
      annotatedImageDataUrl: 'data:image/png;base64,AAAA',
    });
    await closeBrowserPreview();
  } finally {
    globalThis.fetch = origFetch;
  }

  assert.equal(calls.length, 9);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].url, '/api/browser/status');
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].url, '/api/browser/open');
  assert.deepEqual(calls[1].body, { url: 'http://localhost:3000', viewport: { width: 1280, height: 800 }, allowRemote: false });
  assert.equal(calls[2].method, 'POST');
  assert.equal(calls[2].url, '/api/browser/inspect');
  assert.deepEqual(calls[2].body, { x: 320, y: 180 });
  assert.equal(calls[3].method, 'POST');
  assert.equal(calls[3].url, '/api/browser/click');
  assert.deepEqual(calls[3].body, { x: 400, y: 210 });
  assert.equal(calls[4].method, 'POST');
  assert.equal(calls[4].url, '/api/browser/type');
  assert.deepEqual(calls[4].body, { selector: '#email', text: 'hi@local', clear: true, submit: true });
  assert.equal(calls[5].method, 'GET');
  assert.equal(calls[5].url, '/api/browser/screenshot');
  assert.equal(calls[6].method, 'GET');
  assert.equal(calls[6].url, '/api/browser/console');
  assert.equal(calls[7].method, 'POST');
  assert.equal(calls[7].url, '/api/browser/send-to-chat');
  assert.deepEqual(calls[7].body, {
    channel: 'general',
    to: 'claude',
    note: 'Fix CTA contrast',
    includeScreenshot: true,
    annotations: [{ num: 1, kind: 'pin', x: 100, y: 60, note: 'Darken background' }],
    annotatedImageDataUrl: 'data:image/png;base64,AAAA',
  });
  assert.equal(calls[8].method, 'POST');
  assert.equal(calls[8].url, '/api/browser/close');

  // 2. Verify index.html #browserDrawerBtn & #browserDrawer markup + strict CSP (0 inline style/on*)
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');
  const html = fs.readFileSync(path.join(root, 'src/public/index.html'), 'utf8');
  assert.match(html, /id="browserDrawerBtn"[^>]*class="topbar-ghost-btn\b/);
  assert.match(html, /id="browserDrawerBtn"[^>]*data-dev-only="1"/);
  assert.match(html, /<aside id="browserDrawer" class="browser-drawer"[^>]*hidden[^>]*aria-label="Browser Preview and Design Mode">/);
  assert.match(html, /id="closeBrowserDrawerBtn"/);
  assert.match(html, /id="browserUrlInput"[^>]*placeholder="http:\/\/localhost:3000"/);
  assert.match(html, /id="browserViewportSelect"/);
  assert.match(html, /Desktop 1280×800/);
  assert.match(html, /Tablet 768×1024/);
  assert.match(html, /Mobile 390×844/);
  assert.match(html, /<canvas id="browserCanvas"/);
  assert.match(html, /id="browserInspectorPane"/);
  assert.match(html, /data-browser-mode="inspect"/);
  assert.match(html, /data-browser-mode="annotate"/);
  assert.match(html, /data-browser-mode="interact"/);
  assert.match(html, /data-browser-mode="console"/);
  assert.doesNotMatch(html, /\sstyle=/i, 'index.html must contain zero inline style attributes');
  assert.doesNotMatch(html, /\son[a-z]+=/i, 'index.html must contain zero inline event handlers');

  // 3. Verify app.js v3.7.0 wiring (canvas draw, coordinate mapping, teammate gating, Ctrl+K, sendBrowserToChat)
  const appJs = fs.readFileSync(path.join(root, 'src/public/assets/app.js'), 'utf8');
  assert.match(appJs, /function mapBrowserCanvasCoords\(/);
  assert.match(appJs, /function drawBrowserCanvas\(/);
  assert.match(appJs, /#d9532f/);
  assert.match(appJs, /canvas\.toDataURL\('image\/png'\)/);
  assert.match(appJs, /sendBrowserToChat\(/);
  assert.match(html, /id="browserDrawerBtn" data-owner-only="1"/);
  assert.match(appJs, /if \(isTeammateSession\(\) \|\| state\.uiMode === 'simple'\) return;/);
  assert.match(appJs, /group:\s*'Tools',\s*icon:\s*'eye',\s*label:\s*'Browser'/);
  assert.match(appJs, /bindBrowserDrawerEvents\(\)/);

  // 4. Verify app.css zero undefined CSS custom properties & all v3.7.0 font-sizes >= 11px
  const css = fs.readFileSync(path.join(root, 'src/public/assets/app.css'), 'utf8');
  const defs = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  for (const m of css.matchAll(/var\((--[a-z0-9-]+)(?:,[^)]+)?\)/gi)) {
    assert.ok(defs.has(m[1]), `app.css undefined CSS var ${m[1]}`);
  }
  const v370Idx = css.indexOf('v3.7.0: Browser Preview, Design Mode & Screenshot Annotator');
  assert.ok(v370Idx > 0, 'v3.7.0 CSS section exists');
  const v370Section = css.slice(v370Idx);
  assert.match(v370Section, /\.browser-drawer\b/);
  assert.match(v370Section, /\.browser-drawer\[hidden\]\s*\{\s*display:\s*none;/);
  assert.match(v370Section, /\.browser-canvas\b/);
  assert.match(v370Section, /\.browser-ann-num\b/);
  assert.match(v370Section, /\.browser-selector-pill\b/);
  assert.match(v370Section, /\.browser-console-row\b/);
  assert.match(v370Section, /@media\s*\(max-width:\s*780px\)/);
  for (const fm of v370Section.matchAll(/font-size:\s*([0-9.]+)px/gi)) {
    assert.ok(Number(fm[1]) >= 11, `v3.7.0 CSS font-size ${fm[1]}px must be >= 11px`);
  }
});

test('starter drafts use selected room participants, preserve exact handles and reject stale choices', () => {
  const agentRow = (id, extra = {}) => ({ agent: agent(id, { role: 'A&B' }), ...extra });
  const activeInRoomAgents = [
    agentRow('atlas', { reach: { inbox_only: true } }), agentRow('atlas-qa'), agentRow('me'),
    agentRow('sleepy', { authPaused: true }),
    agentRow('unconfigured', { managed: inst('unconfigured', 'qa', { noChannels: true }) }),
    agentRow('elsewhere', { managed: inst('elsewhere', 'qa', { channels: ['other'] }) }),
    agentRow('disabled', { managed: inst('disabled', 'qa', { enabled: false }) }),
  ];
  const participants = starterParticipants({ activeInRoomAgents }, { sender: 'me', channel: 'general' });
  assert.deepEqual(participants.map((a) => a.id), ['atlas', 'atlas-qa']);
  const html = renderStarterParticipants(participants);
  assert.match(html, /value="atlas-qa"/);
  assert.match(html, /A&amp;B · inbox/);
  assert.doesNotMatch(html, / checked/);
  assert.match(renderStarterParticipants([]), /No AIs have joined/);
  assert.match(starterDraft('Compare', ['atlas'], participants, 2).error, /at least two/);
  assert.match(starterDraft('Compare', ['atlas', 'atlas'], participants, 2).error, /at least two/);
  assert.match(starterDraft('Compare', ['atlas', 'gone'], participants, 2).error, /room changed/);
  for (const prompt of ONBOARDING_STARTERS) {
    assert.doesNotMatch(prompt.prompt, /@/);
    const draft = starterDraft(prompt.prompt, ['atlas-qa', 'atlas'], participants, 2);
    assert.equal(draft.text, '@atlas-qa @atlas ' + prompt.prompt);
  }
});

test('v3.8.0 renderOnboardingWizard renders detected/connected/unconnected tools, lock-guard checkbox, 1-click setup, starter prompts, XSS escaping & strict CSP', () => {
  // 1. Default detected tools + lock guards checked + starter prompts + XSS payloads
  const wizardHtml = renderOnboardingWizard(
    {
      ok: true,
      dismissed: false,
      showWizard: true,
      isFreshRoom: true,
      unconnectedCount: 2,
      hooksAvailable: { claudeCode: true, cursor: true },
      detectedClients: [
        { id: 'claude', label: 'Claude Code', installed: true, configured: true, supportsAutoConnect: true },
        { id: 'codex', label: 'Codex CLI', installed: true, configured: false, supportsAutoConnect: true },
        { id: 'cursor', label: 'Cursor <IDE>', installed: true, configured: false, supportsAutoConnect: true },
        { id: 'zed', label: 'Zed', installed: false, configured: false, supportsAutoConnect: true },
      ],
      starterPrompts: [
        {
          id: 'blind-diff',
          label: 'Blind-compare my last diff with @claude and @codex',
          prompt: '/blind @claude @codex Audit <script>xss()</script> diff',
          blind: true,
        },
        {
          id: 'parallel',
          label: 'Split work in parallel',
          prompt: '@claude @codex Claim globs and build',
          blind: false,
        },
      ],
    },
    { includeLockGuards: true },
  );

  assert.match(wizardHtml, /Found on this computer/);
  assert.match(wizardHtml, /<details class="onboarding-prompts">/);
  assert.doesNotMatch(renderOnboardingWizard({ detectedClients: [] }), /data-onboarding-connect-all/);
  assert.match(wizardHtml, /Claude Code[\s\S]*?onboarding-client-status is-connected">Connected<\/span>/);
  assert.match(wizardHtml, /Codex CLI[\s\S]*?onboarding-client-status is-ready">Ready to connect<\/span>/);
  assert.match(wizardHtml, /Cursor &lt;IDE&gt;/);
  assert.doesNotMatch(wizardHtml, />Zed</, 'uninstalled tools are omitted from detected pills');
  assert.match(wizardHtml, /id="onboardingLockGuardsCheck"[^>]*checked/);
  assert.match(wizardHtml, /Protect files in Claude Code and Cursor/);
  assert.match(wizardHtml, /data-onboarding-connect-all="1"[^>]*>[\s\S]*?Connect all with file protection/);
  assert.match(wizardHtml, /data-onboarding-starter-prompt="\/blind @claude @codex Audit &lt;script&gt;xss\(\)&lt;\/script&gt; diff"[^>]*data-onboarding-starter-blind="1"/);
  assert.match(wizardHtml, /Blind-compare my last diff with @claude and @codex/);
  assert.match(wizardHtml, /data-onboarding-starter-prompt="@claude @codex Claim globs and build"[^>]*data-onboarding-starter-blind="0"/);
  assert.match(wizardHtml, /data-onboarding-dismiss="1"[^>]*>Skip for now<\/button>/);
  assert.equal(wizardHtml.toLowerCase().includes('<script'), false);
  assert.doesNotMatch(wizardHtml, /\sstyle=/i);
  assert.doesNotMatch(wizardHtml, /\son[a-z]+=/i);

  // 2. Live progress state and post-connect summary
  const connectingHtml = renderOnboardingWizard({ detectedClients: [] }, { connecting: true });
  assert.match(connectingHtml, /data-onboarding-connect-all="1"[^>]*disabled/);
  assert.match(connectingHtml, /onboarding-progress/);
  assert.doesNotMatch(connectingHtml, /\sstyle=/i);

  const doneHtml = renderOnboardingWizard(
    { detectedClients: [{ id: 'codex', label: 'Codex CLI', installed: true, configured: true, supportsAutoConnect: true }], unconnectedCount: 0 },
    {
      connectResult: {
        ok: true,
        connected: [{ id: 'codex' }],
        skipped: [],
        hooksInstalled: [{ client: 'claude-code' }],
        backups: ['/tmp/config.bak'],
        summary: 'Connected 1 tool & enabled <lock> guard',
      },
    },
  );
  assert.match(doneHtml, /onboarding-result-box is-success/);
  assert.match(doneHtml, /Restart the apps you configured/);
  assert.match(doneHtml, /data-onboarding-starter-blind="1" data-min-agents="2" disabled/);
  assert.match(doneHtml, /Connected 1 tool &amp; enabled &lt;lock&gt; guard/);
  assert.match(doneHtml, /1 backup saved/);

  // 3. Nothing left to connect: one line instead of a list, and Done is the main button
  const clients = ['codex', 'zed', 'cursor'].map((id) => ({ id, label: id, installed: true, configured: true, supportsAutoConnect: true }));
  const guard = { leaseGuardInstalled: true };
  const allSet = renderOnboardingWizard({ detectedClients: clients, unconnectedCount: 0, hooksAvailable: { cursor: true }, hooksStatus: { cursor: guard } });
  assert.match(visibleText(allSet), /^All 3 apps found on this computer are connected\./);
  assert.match(allSet, /btn-primary btn-sm" data-onboarding-dismiss="1">Done</);
  assert.doesNotMatch(allSet, /data-onboarding-connect-all|onboarding-client-pill|Skip for now/);
  const unprotected = renderOnboardingWizard({ detectedClients: clients, unconnectedCount: 0, hooksAvailable: { cursor: true }, hooksStatus: { cursor: { leaseGuardInstalled: false } } });
  assert.match(visibleText(unprotected), /Protect files in Cursor Stops it from editing files that another AI has claimed\. Turn On/);
  assert.match(unprotected, /data-onboarding-protect="1">Turn On</);
  assert.doesNotMatch(unprotected, /data-onboarding-connect-all/, 'Turn On does not connect the apps again');
  const notProtected = renderOnboardingWizard({ detectedClients: clients, unconnectedCount: 0 }, { connectResult: { ok: true, connected: clients, skipped: [{ client: 'chatgpt', reason: 'manual' }, { client: 'claude-code', reason: 'Invalid JSON in settings.json' }] } });
  assert.match(visibleText(notProtected), /File protection is not on in Claude Code: Invalid JSON in settings\.json/);
  assert.doesNotMatch(notProtected, /manual/);

  // 4. An app that could not be connected is named with its reason
  const partly = renderOnboardingWizard({ detectedClients: clients, unconnectedCount: 1 }, { connectResult: { ok: false, connected: [], errors: [{ client: 'zed', label: 'Zed', error: 'settings.json is not valid JSON' }] } });
  assert.match(visibleText(partly), /Not connected\. Zed: settings\.json is not valid JSON\. Choose apps to connect one by hand\./);
  assert.doesNotMatch(doneHtml, /\sstyle=/i);
  assert.doesNotMatch(doneHtml, /\son[a-z]+=/i);
});

test('An agent with only a lifetime cap gets one meter, and a zero daily limit draws none', () => {
  const html = renderSpendBreakdown({
    turns: 2,
    by_agent: [
      { agent_id: 'atlas', cost_usd: 16, turns: 1, max_budget_usd: 20, total_budget_cost_usd: 16, total_budget_pct: 80 },
      { agent_id: 'echo', cost_usd: 1, turns: 1, max_budget_usd: null, budget_pct: null, total_budget_pct: null },
    ],
  });
  assert.match(html, /is-warn" value="80" max="100" aria-label="Total budget usage for @atlas/);
  assert.match(html, /<strong>@echo<\/strong>[\s\S]*?No cap/);
  assert.equal((html.match(/<progress/g) || []).length, 1);
  assert.doesNotMatch(html, /cap reached|is-over/);
  const panel = renderUsagePanel({
    totals: { spent_usd: 1, runs: 1 },
    by_agent: [{ agent_id: 'echo', runs: 1, spent_usd: 1, daily_budget_usd: 0 }],
  });
  assert.doesNotMatch(panel, /\$0\.00 daily cap|<progress/);
});

test('Usage separates workspace spend from daily and lifetime limits without inventing global totals', () => {
  const html = renderSpendBreakdown({
    turns: 1,
    by_agent: [
      { agent_id: 'pixel', cost_usd: 0.45, turns: 1, max_budget_usd: 20, total_budget_cost_usd: 20.25, total_budget_reached: true,
        daily_budget_usd: 10, budget_today_cost_usd: 8.5, daily_budget_reached: false },
      { agent_id: 'echo', cost_usd: 0, turns: 0 },
      { agent_id: 'legacy', cost_usd: 17, max_budget_usd: 30 },
    ],
  });
  assert.match(html, /Agents with turns<\/span>\s*<strong>1<\/strong>/);
  assert.match(html, /\$0\.45/);
  assert.match(html, /\$20\.25 \/ \$20\.00/);
  assert.match(html, /Total cap reached/);
  assert.match(html, /is-warn" value="85" max="100" aria-label="Daily budget usage for @pixel across all sessions"/);
  assert.match(html, /is-over" value="100" max="100" aria-label="Total budget usage for @pixel across all sessions"/);
  assert.equal((html.match(/<progress/g) || []).length, 2);
  assert.doesNotMatch(html, /\$17\.00 \/ \$30\.00/);
  const near = renderSpendBreakdown({ by_agent: [{ agent_id: 'a', total_budget_cost_usd: 9.999, max_budget_usd: 10 }] });
  assert.match(near, /99\.9%/);
  assert.match(near, /\$9\.999 \/ \$10\.00/);
  assert.doesNotMatch(near, /cap reached|100%/);

  const alert = { agent_id: 'pixel', kind: 'budget_high', message: '@pixel reached its daily cap.', severity: 'critical' };
  const inbox = renderNeedsYouDrawer({ usage_alerts: [alert] });
  assert.doesNotMatch(inbox, /All clear/);
  assert.match(inbox, /<strong>@pixel<\/strong> reached its daily cap\./);
  assert.match(inbox, /data-open-usage="1"[^>]*>View Usage</);
  assert.equal((inbox.match(/@pixel/g) || []).length, 1);
  assert.match(renderNeedsYouDrawer({ usage_alerts: [] }), /All clear/);
});

test('The Usage dialog shows spend for the last 5 hours, today and 7 days beside the totals', () => {
  const usage = { turns: 3, total_cost_usd: 8.5, total_input_tokens: 210000, total_output_tokens: 90000, by_agent: [{ agent_id: 'codex-<xss>', cost_usd: 8.5, turns: 3 }] };
  const periods = {
    window_5h: { total_tokens: 16500, cost_usd: 0.42 },
    window_24h: { total_tokens: 66000, cost_usd: 1.85 },
    window_7d: { total_tokens: 300000, cost_usd: 8.5 },
  };
  const html = renderSpendBreakdown(usage, periods);
  const table = html.slice(html.indexOf('By period'), html.indexOf('By agent'));
  const rows = table.split('<tr>').slice(2).map((row) => row.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
  assert.deepEqual(rows, ['Last 5 hours 16.5k $0.42', 'Today (UTC) 66.0k $1.85', 'Last 7 days 300.0k $8.50']);
  assert.doesNotMatch(table, /[Tt]urns/, 'periods count every started run and the totals finished turns, so only the totals show a count');
  assert.match(html, /@codex-&lt;xss&gt;/);
  assert.doesNotMatch(renderSpendBreakdown(usage), /By period/, 'a teammate gets the totals only');
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
});

test('v3.8.0 renderComputerUseSection renders disabled default, enabled kill-switch, read-approval toggle, SHA-256 hash, owner gating & strict CSP', () => {
  // 1. Hidden for teammates (owner-only)
  assert.equal(renderComputerUseSection({ enabled: true }, { isOwner: false }), '');
  const teammateSafety = renderSafetySettingsTab({ isOwner: false, computerStatus: { enabled: true } });
  assert.doesNotMatch(teammateSafety, /data-toggle-computer-use/);

  // 2. Disabled safe default
  const offHtml = renderComputerUseSection(
    {
      ok: true,
      enabled: false,
      requireApprovalForRead: true,
      pendingCount: 0,
      auditCount: 0,
      auditRootHash: '',
      platform: 'win32',
    },
    { isOwner: true },
  );
  assert.match(offHtml, /computer-status-badge is-disabled">Off</);
  assert.match(offHtml, /data-toggle-computer-use="enable"[^>]*>[\s\S]*?<span>Turn On Computer Use<\/span>/);
  assert.match(offHtml, /data-toggle-computer-read-approval="1"[^>]*checked/);
  assert.match(offHtml, /Require approval for screenshots &amp; window lists too/);
  assert.match(offHtml, /data-export-computer-audit="1"[^>]*>[\s\S]*?Export Computer Audit/);
  assert.doesNotMatch(offHtml, /\sstyle=/i);
  assert.doesNotMatch(offHtml, /\son[a-z]+=/i);

  // 3. Turned on, with a way to turn it off, and an exported log whose hash chain was checked + XSS safety
  const onHtml = renderSafetySettingsTab({
    isOwner: true,
    computerStatus: {
      ok: true,
      enabled: true,
      requireApprovalForRead: false,
      pendingCount: 2,
      auditCount: 14,
      auditRootHash: 'a1b2c3d4e5f60708090a<xss>',
      platform: 'darwin',
    },
    computerAuditVerified: true,
  });
  assert.match(onHtml, /computer-status-badge is-enabled">On</);
  assert.match(onHtml, /Each action waits for your approval/);
  assert.match(onHtml, /data-toggle-computer-use="disable"[^>]*>[\s\S]*?<span>Turn Off Computer Use<\/span>/);
  assert.match(onHtml, /14 audit entries/);
  assert.match(onHtml, /2 pending/);
  assert.match(onHtml, /computer-hash-badge is-verified"[^>]*>[\s\S]*?<span>Log verified<\/span>/);
  const auditOf = (auditVerified) => renderComputerUseSection({ enabled: true, auditCount: 14, auditRootHash: 'a1b2' }, { auditVerified });
  assert.match(auditOf(false), /<span>Log was changed<\/span>/);
  assert.doesNotMatch(auditOf(null), /computer-hash-badge/, 'no claim about the log before anything checked it');
  assert.match(onHtml, /data-export-computer-audit="1"/);
  assert.doesNotMatch(onHtml, /<xss>/);
  assert.doesNotMatch(onHtml, /\sstyle=/i);
  assert.doesNotMatch(onHtml, /\son[a-z]+=/i);

  // 4. Settings -> Connections renders owner-only Open Setup Wizard button
  const ownerConn = renderConnectionsSettingsTab({ effective: { baseUrl: 'http://127.0.0.1:18790' }, isOwner: true });
  assert.match(ownerConn, /data-settings-open="onboarding"[^>]*>Open Setup Wizard<\/button>/);
  const teamConn = renderConnectionsSettingsTab({ effective: { baseUrl: 'http://127.0.0.1:18790' }, isOwner: false });
  assert.doesNotMatch(teamConn, /data-settings-open="onboarding"/);
});

test('v3.8.0 renderNeedsYouDrawer puts desktop approvals first, with a way to turn Computer Use off, and usage last', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const iso = (deltaMs) => new Date(now + deltaMs).toISOString();

  const html = renderNeedsYouDrawer(
    {
      total_count: 2,
      computer_approvals: [
        {
          id: 'ca_99',
          agent: 'claude',
          action: 'click',
          summary: 'Click Save button on <Settings>',
          params_redacted: { x: 420, y: 185 },
          created_at: iso(-15000),
          expires_at: iso(120000),
        },
      ],
      pending_relays: [
        {
          id: 'rel_7',
          channel: 'general',
          from_agent: 'claude',
          target_agent: 'codex',
          original_body: 'Check diff',
          status: 'pending',
        },
      ],
      pending_approvals: [],
      paused_agents: [],
      ready_blind_rounds: [],
      expiring_leases: [],
      unmerged_worktrees: [],
      usage_alerts: [{ agent_id: 'claude', kind: 'budget_warn', message: '85% daily cap used' }],
    },
    { nowMs: now },
  );

  const compIdx = html.indexOf('data-ny-computer-id="ca_99"');
  const relayIdx = html.indexOf('data-relay-id="rel_7"');
  const usageIdx = html.indexOf('data-ny-usage-agent="claude"');
  assert.ok(compIdx > 0 && relayIdx > compIdx, 'an action on the desktop comes before a held message');
  assert.ok(usageIdx > relayIdx, 'a usage notice comes after everything that waits for an answer');
  assert.match(html, /<strong>@claude<\/strong> wants to click \(420, 185\)/);
  assert.match(html, /title="Denied automatically if nobody answers by then">Expires (?:[A-Z][a-z]{2} )?\d\d:\d\d</);
  assert.match(html, /Click Save button on &lt;Settings&gt;/);
  assert.match(html, /data-computer-approve="ca_99"[^>]*>Allow once<\/button>/);
  assert.match(html, /data-computer-deny="ca_99"[^>]*>Deny<\/button>/);
  assert.match(html, /data-computer-killswitch="1"[^>]*>Turn Off Computer Use</);
  assert.match(html, /85% daily cap used/);
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
});

test('v3.8.0 API helpers (all 9 endpoints), index.html markup, app.js wizard/voice/usage/computer-use/SSE/teammate wiring & CSS integrity', async () => {
  // 1. Verify all 9 v3.8.0 API helpers hit exact locked backend contract routes & payloads
  const calls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    await getOnboardingStatus();
    await onboardingConnectAll({ includeLockGuards: true });
    await dismissOnboarding();
    await getUsageWindows();
    await getComputerUseStatus();
    await toggleComputerUse({ enabled: true, requireApprovalForRead: true });
    await getComputerApprovals();
    await decideComputerApproval('ca_42', { decision: 'approve', note: 'looks good' });
    await getComputerAudit();
  } finally {
    globalThis.fetch = origFetch;
  }

  assert.equal(calls.length, 9);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].url, '/api/onboarding/status');
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].url, '/api/onboarding/connect-all');
  assert.deepEqual(calls[1].body, { includeLockGuards: true });
  assert.equal(calls[2].method, 'POST');
  assert.equal(calls[2].url, '/api/onboarding/dismiss');
  assert.equal(calls[3].method, 'GET');
  assert.equal(calls[3].url, '/api/usage/windows');
  assert.equal(calls[4].method, 'GET');
  assert.equal(calls[4].url, '/api/computer/status');
  assert.equal(calls[5].method, 'POST');
  assert.equal(calls[5].url, '/api/computer/toggle');
  assert.deepEqual(calls[5].body, { enabled: true, requireApprovalForRead: true });
  assert.equal(calls[6].method, 'GET');
  assert.equal(calls[6].url, '/api/computer/approvals');
  assert.equal(calls[7].method, 'POST');
  assert.equal(calls[7].url, '/api/computer/approvals/ca_42');
  assert.deepEqual(calls[7].body, { decision: 'approve', note: 'looks good' });
  assert.equal(calls[8].method, 'GET');
  assert.equal(calls[8].url, '/api/computer/audit');

  // 2. Verify index.html v3.8.0 elements & strict CSP (zero inline style=/on*=)
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');
  const html = fs.readFileSync(path.join(root, 'src/public/index.html'), 'utf8');
  assert.match(html, /<dialog id="onboardingDialog" class="modal onboarding-modal" aria-labelledby="onboardingTitle">/);
  assert.match(html, /id="onboardingBody"/);
  assert.match(html, /<button type="button" id="voiceDictateBtn" class="icon-btn voice-btn" aria-label="Voice dictation \(Alt\+V\)" aria-pressed="false"/);
  assert.match(html, /<div id="voiceLivePill" class="voice-live-pill"[^>]*hidden>/);
  assert.doesNotMatch(html, /\sstyle=/i, 'index.html must contain zero inline style attributes');
  assert.doesNotMatch(html, /\son[a-z]+=/i, 'index.html must contain zero inline event handlers');

  // 3. Verify app.js v3.8.0 wiring (wizard, voice dictation, usage windows, computer use, SSE, teammate gating)
  const appJs = fs.readFileSync(path.join(root, 'src/public/assets/app.js'), 'utf8');
  assert.match(appJs, /function openOnboardingWizard\(/);
  assert.match(appJs, /function checkOnboardingAutoOpen\(/);
  assert.match(appJs, /label: 'Setup wizard'/);
  assert.match(appJs, /window\.SpeechRecognition \|\| window\.webkitSpeechRecognition/);
  assert.match(appJs, /function toggleVoiceDictation\(/);
  assert.match(appJs, /function stopVoiceDictation\(/);
  assert.match(appJs, /Voice dictation needs Chrome, Edge or the Windows desktop app/);
  assert.match(appJs, /combo:\s*'alt\+v'/);
  assert.match(appJs, /getUsageWindows\(\{ workspace_id: wsId \}\)/);
  assert.match(appJs, /function handleToggleComputerUse\(/);
  assert.match(appJs, /function handleDecideComputerApproval\(/);
  assert.match(appJs, /function handleExportComputerAudit\(/);
  assert.match(appJs, /es\.addEventListener\('computer_approval_updated'/);
  assert.match(appJs, /if \(\$?\('onboardingDialog'\)\?\.open\) \$\('onboardingDialog'\)\.close\(\)/);
  assert.match(appJs, /if \(isTeammateSession\(\) \|\| state\.onboardingAutoChecked\) return;/);

  // 4. Verify app.css zero undefined CSS custom properties & all v3.8.0 font-sizes >= 11px
  const css = fs.readFileSync(path.join(root, 'src/public/assets/app.css'), 'utf8');
  const defs = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  for (const m of css.matchAll(/var\((--[a-z0-9-]+)(?:,[^)]+)?\)/gi)) {
    assert.ok(defs.has(m[1]), `app.css undefined CSS var ${m[1]}`);
  }
  const v380Idx = css.indexOf('v3.8.0: First-Run Wizard, Voice Dictation, Usage Windows & Computer Use');
  assert.ok(v380Idx > 0, 'v3.8.0 CSS section exists');
  const v380Section = css.slice(v380Idx);
  assert.match(v380Section, /\.onboarding-modal\b/);
  assert.match(v380Section, /\.voice-btn\.is-recording\b/);
  assert.match(v380Section, /\.voice-live-pill\[hidden\]\s*\{\s*display:\s*none;/);
  assert.match(v380Section, /\.usage-meter-bar\b/);
  assert.match(v380Section, /\.usage-meter-bar\.is-warn\b/);
  assert.match(v380Section, /\.usage-meter-bar\.is-over\b/);
  assert.match(v380Section, /\.computer-use-card\b/);
  assert.match(v380Section, /@media\s*\(max-width:\s*780px\)/);
  for (const fm of v380Section.matchAll(/font-size:\s*([0-9.]+)px/gi)) {
    assert.ok(Number(fm[1]) >= 11, `v3.8.0 CSS font-size ${fm[1]}px must be >= 11px`);
  }
});

// ============================================================================
// v3.9.0: Multi-Repo Diff Switcher, Project Scripts, /handoff, Visual Replies & Prompt Links
// ============================================================================

test('v3.9.0 renderRepoSwitcherHtml omits single repo and renders multi-repo select with dirty badges, XSS escaping & strict CSP', () => {
  assert.equal(renderRepoSwitcherHtml([]), '');
  assert.equal(
    renderRepoSwitcherHtml([{ id: 'root', name: 'agent-hub', relPath: '.', branch: 'main', dirtyCount: 0, isRoot: true }]),
    '',
  );

  const repos = [
    { id: 'root', name: 'workspace-root', relPath: '.', branch: 'main', dirtyCount: 0, isRoot: true },
    { id: 'api', name: 'api<script>alert(1)</script>', relPath: 'apps/api', branch: 'feat/v39', dirtyCount: 4, isRoot: false },
    { id: 'web', name: 'web-client', relPath: 'apps/web', branch: 'dev', dirtyCount: 2, isRoot: false },
  ];
  const html = renderRepoSwitcherHtml(repos, 'apps/api');

  assert.match(html, /<select id="diffRepoSelect" class="field-select field-select-xs"[^>]*aria-label="Select repository">/);
  assert.match(html, /value="apps\/api" selected/);
  assert.match(html, /api&lt;script&gt;alert\(1\)&lt;\/script&gt; \(feat\/v39\) · 4 changed/);
  assert.match(html, /web-client \(dev\) · 2 changed/);
  assert.match(html, /class="tag-pill diff-repo-dirty-badge"[^>]*>4 changed<\/span>/);
  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);

  // Verify Diff Drawer header integrates repo switcher when repos.length > 1
  const drawerHtml = renderDiffDrawer({
    status: { isGit: true, branch: 'feat/v39', files: [] },
    diffData: { files: [], diff: '' },
    repos,
    selectedRepo: 'apps/api',
  });
  assert.match(drawerHtml, /id="diffRepoSelect"/);
});

test('v3.9.0 renderProjectScriptsBar renders script chips, previewUrl shortcuts, empty init CTA, XSS escaping & strict CSP', () => {
  // Missing / not-found config -> Create agent-hub.json CTA
  const emptyHtml = renderProjectScriptsBar({ ok: true, found: false, scripts: [] });
  assert.match(emptyHtml, /data-init-project-config="1"/);
  assert.match(emptyHtml, /Create agent-hub\.json/);
  assert.doesNotMatch(emptyHtml, /\sstyle=/i);
  assert.doesNotMatch(emptyHtml, /\son[a-z]+=/i);

  const nullHtml = renderProjectScriptsBar(null);
  assert.match(nullHtml, /Create agent-hub\.json/);
  const cleanStatus = { isGit: true, branch: 'main', files: [] };
  assert.doesNotMatch(renderDiffDrawer({ status: cleanStatus, projectConfig: { found: false, scripts: [] } }), /Create agent-hub\.json/);
  assert.match(renderDiffDrawer({ status: cleanStatus, projectConfig: { found: true, scripts: [{ name: 'Test', command: 'npm test' }] } }), /data-run-project-script="npm test"/);

  // Configured scripts with safe previewUrl + blocked javascript: URL + XSS name/command
  const scriptsHtml = renderProjectScriptsBar({
    ok: true,
    found: true,
    source: 'agent-hub.json',
    scripts: [
      { name: 'Setup', command: 'npm ci', runOnWorktreeCreate: true },
      { name: 'Dev', command: 'npm run dev', previewUrl: 'http://localhost:3000/app', autoOpenPreview: true },
      { name: 'Evil<img src=x>', command: 'echo "<b>hi</b>"', previewUrl: 'javascript:alert(1)' },
    ],
  });

  assert.match(scriptsHtml, /data-run-project-script="npm ci"/);
  assert.match(scriptsHtml, />Setup<\/span>/);
  assert.match(scriptsHtml, /data-run-project-script="npm run dev"/);
  assert.match(scriptsHtml, /data-project-script-auto-preview="1"/);
  assert.match(scriptsHtml, /data-open-preview-url="http:\/\/localhost:3000\/app"/);
  assert.match(scriptsHtml, /Evil&lt;img src=x&gt;/);
  assert.doesNotMatch(scriptsHtml, /javascript:/i);
  assert.doesNotMatch(scriptsHtml, /<img /i);
  assert.doesNotMatch(scriptsHtml, /\sstyle=/i);
  assert.doesNotMatch(scriptsHtml, /\son[a-z]+=/i);
});

test('v3.9.0 renderVisualReplyCard renders strict sandbox="" iframe, escaped title/kind, Expand button & integrates in renderMessageHtml', () => {
  assert.equal(renderVisualReplyCard(null), '');
  assert.equal(renderVisualReplyCard({ seq: 5, meta: {} }), '');
  assert.equal(renderVisualReplyCard({ seq: 5, deleted_at: '2026-12-10T00:00:00Z', meta: { has_visual: true } }), '');
  assert.equal(renderVisualReplyCard({ seq: 5, meta: { has_visual: true, blind_sealed: true } }), '');

  const chartMsg = {
    seq: 42,
    channel: 'general',
    sender: 'claude',
    kind: 'chat',
    body: 'Here is the latency breakdown.',
    created_at: '2026-12-10T10:00:00Z',
    meta: {
      has_visual: true,
      visual_title: 'P95 Latency <script>xss()</script>',
      visual_kind: 'chart',
    },
  };
  const cardHtml = renderVisualReplyCard(chartMsg);
  assert.match(cardHtml, /class="visual-reply-card"/);
  assert.match(cardHtml, /class="tag-pill visual-reply-kind">Chart<\/span>/);
  assert.match(cardHtml, /P95 Latency &lt;script&gt;xss\(\)&lt;\/script&gt;/);
  assert.match(cardHtml, /data-expand-visual-seq="42"/);
  assert.match(
    cardHtml,
    /<iframe class="visual-reply-frame" sandbox="" src="\/api\/messages\/42\/visual" title="P95 Latency &lt;script&gt;xss\(\)&lt;\/script&gt;" loading="lazy"><\/iframe>/,
  );
  assert.doesNotMatch(cardHtml, /<script>/i);
  assert.doesNotMatch(cardHtml, /\sstyle=/i);
  assert.doesNotMatch(cardHtml, /\son[a-z]+=/i);

  // SVG kind via visual_html flag
  const svgHtml = renderVisualReplyCard({
    seq: 43,
    meta: { visual_html: '<svg></svg>', visual_title: 'Architecture Flow', visual_kind: 'svg' },
  });
  assert.match(svgHtml, /class="tag-pill visual-reply-kind">SVG<\/span>/);
  assert.match(svgHtml, /src="\/api\/messages\/43\/visual"/);

  // Integrated in renderMessageHtml (both feed and thread), with the prompt link in the … menu
  const msgState = {
    agents: [{ id: 'claude', display_name: 'Claude' }],
    channels: [{ name: 'general' }],
    channel: 'general',
    publicConfig: { defaultHuman: 'human' },
    messages: [chartMsg],
  };
  const feedHtml = renderMessageHtml(chartMsg, msgState);
  assert.match(feedHtml, /class="visual-reply-card"/);
  assert.match(feedHtml, /data-msg-menu="42"/);
  assert.match(renderMessageMenu(chartMsg, msgState), /data-copy-prompt-link-seq="42"/);
  const threadHtml = renderMessageHtml(chartMsg, msgState, { inThread: true });
  assert.match(threadHtml, /class="visual-reply-card"/);
  assert.match(renderMessageMenu(chartMsg, msgState, { inThread: true }), /data-copy-prompt-link-seq="42"/);
});

test('v3.9.0 parsePromptLinkQuery, buildPromptLinkUrl & parseHandoffSlashCommand handle round-trips, clamps, blind mode & edge cases', () => {
  assert.equal(parsePromptLinkQuery(''), null);
  assert.equal(parsePromptLinkQuery('?channel=general&blind=1'), null);
  assert.equal(parsePromptLinkQuery('?prompt=   '), null);
  assert.equal(buildPromptLinkUrl('http://127.0.0.1:3737', { prompt: '   ' }), '');

  // Clean round-trip with channel + blind=1
  const built = buildPromptLinkUrl('http://127.0.0.1:3737/', {
    prompt: 'Review auth.mjs for race conditions\nInclude line numbers.',
    channel: 'security-audit',
    blind: true,
  });
  const parsedUrl = new URL(built);
  assert.equal(parsedUrl.origin, 'http://127.0.0.1:3737');
  assert.equal(parsedUrl.pathname, '/');
  assert.equal(parsedUrl.searchParams.get('channel'), 'security-audit');
  assert.equal(parsedUrl.searchParams.get('blind'), '1');

  const parsed = parsePromptLinkQuery(parsedUrl.search);
  assert.deepEqual(parsed, {
    prompt: 'Review auth.mjs for race conditions\nInclude line numbers.',
    channel: 'security-audit',
    blind: true,
  });

  // blind=true also accepted, invalid channel sanitized away, prompt clamped to <= 8000 chars
  const hugePrompt = 'A'.repeat(9500);
  const clamped = parsePromptLinkQuery(`?prompt=${hugePrompt}&channel=..%2Fevil%3Cscript%3E&blind=true`);
  assert.equal(clamped.prompt.length, 8000);
  assert.equal(clamped.channel, '');
  assert.equal(clamped.blind, true);

  // Channel 'all' omitted in buildPromptLinkUrl
  const noAllUrl = buildPromptLinkUrl('http://127.0.0.1:3737', { prompt: 'Hello team', channel: 'all', blind: false });
  const noAllParsed = new URL(noAllUrl);
  assert.equal(noAllParsed.searchParams.get('channel'), null);
  assert.equal(noAllParsed.searchParams.get('blind'), null);

  // /handoff slash command parsing
  assert.equal(parseHandoffSlashCommand('hello world'), null);
  assert.equal(parseHandoffSlashCommand('/diff'), null);
  assert.match(parseHandoffSlashCommand('/handoff').error, /Usage:/);
  assert.deepEqual(parseHandoffSlashCommand('/handoff @codex Finish the diff switcher tests'), {
    command: 'handoff',
    to_agent: 'codex',
    prompt: 'Finish the diff switcher tests',
  });
  assert.deepEqual(parseHandoffSlashCommand('/handoff gemini'), {
    command: 'handoff',
    to_agent: 'gemini',
    prompt: '',
  });
});

test('v3.9.0 API helpers, index.html strict CSP, app.js wiring & app.css integrity (>= 11px fonts, zero undefined vars)', async () => {
  // 1. Verify all 4 new API helpers + optional repo param on getGitStatus & getGitDiff
  const calls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    await getProjectConfig();
    await initProjectConfig({ dryRun: false, overwrite: false });
    await getWorkspaceRepos();
    await handoffAgentRun({ from_agent: '@claude', to_agent: '@codex', channel: 'general', prompt: 'Take over UI', max_chars: 12000 });
    await getGitStatus({ channel: 'general' });
    await getGitStatus({ channel: 'general', repo: 'apps/web' });
    await getGitDiff({ scope: 'unstaged' });
    await getGitDiff({ scope: 'staged', repo: 'apps/web', file: 'src/app.js' });
    await handoffAgentRun({ to_agent: '@codex', reply_to: 42, compact: true, include_work: false }, { preview: true });
    await handoffAgentRun({ to_agent: '@codex', reply_to: 42, context_id: 'reviewed' });
    await getGitHubIssues({ repo: 'apps/web' });
    await getGitHubPrs({ repo: 'apps/web' });
    await getPrFeedback(12, { repo: 'apps/web' });
  } finally {
    globalThis.fetch = origFetch;
  }

  assert.equal(calls.length, 13);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].url, '/api/project-config');
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].url, '/api/project-config/init');
  assert.deepEqual(calls[1].body, { dryRun: false, overwrite: false });
  assert.equal(calls[2].method, 'GET');
  assert.equal(calls[2].url, '/api/workspaces/repos');
  assert.equal(calls[3].method, 'POST');
  assert.equal(calls[3].url, '/api/runner/handoff');
  assert.deepEqual(calls[3].body, {
    from_agent: 'claude',
    to_agent: 'codex',
    channel: 'general',
    prompt: 'Take over UI',
    max_chars: 12000,
  });
  assert.equal(calls[4].url, '/api/git/status?channel=general');
  assert.equal(calls[5].url, '/api/git/status?channel=general&repo=apps%2Fweb');
  assert.equal(calls[6].url, '/api/git/diff?scope=unstaged');
  assert.equal(calls[7].url, '/api/git/diff?scope=staged&file=src%2Fapp.js&repo=apps%2Fweb');
  assert.deepEqual(calls[8], { method: 'POST', url: '/api/runner/handoff/preview',
    body: { to_agent: 'codex', reply_to: 42, compact: true, include_work: false } });
  assert.equal(calls[9].url, '/api/runner/handoff');
  assert.equal(calls[9].body.context_id, 'reviewed');
  assert.deepEqual(calls.slice(10).map(c => c.url), [
    '/api/git/issues?repo=apps%2Fweb', '/api/git/prs?repo=apps%2Fweb', '/api/git/prs/12/feedback?repo=apps%2Fweb',
  ]);

  // 2. Verify index.html v3.9.0 modal & strict CSP (zero inline style= or on*=)
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');
  const html = fs.readFileSync(path.join(root, 'src/public/index.html'), 'utf8');
  assert.match(html, /<dialog id="visualDialog" class="modal-dialog visual-modal-dialog"/);
  assert.match(html, /id="visualDialogBody"/);
  assert.match(html, /\/handoff @agent \[note\]/);
  assert.doesNotMatch(html, /\sstyle=/i, 'index.html must contain zero inline style attributes');
  assert.doesNotMatch(html, /\son[a-z]+=/i, 'index.html must contain zero inline event handlers');

  // 3. Verify app.js v3.9.0 wiring
  const appJs = fs.readFileSync(path.join(root, 'src/public/assets/app.js'), 'utf8');
  assert.match(appJs, /async function loadWorkspaceRepos\(/);
  assert.match(appJs, /async function loadProjectConfig\(/);
  assert.match(appJs, /#diffRepoSelect/);
  assert.match(appJs, /async function handleProjectScriptClick\(/);
  assert.match(appJs, /async function executeThreadHandoff\(/);
  assert.match(appJs, /if \(!result\?\.queued\) throw/);
  assert.match(appJs, /Handoff queued for @\$\{to_agent\}/);
  assert.match(appJs, /Hand off thread #\$\{reply_to\}/);
  assert.match(appJs, /\/handoff @agent \[note\]/);
  assert.match(appJs, /function openVisualReplyModal\(/);
  assert.match(appJs, /data-expand-visual-seq/);
  assert.match(appJs, /function hydratePromptLinkFromUrl\(/);
  assert.match(appJs, /The shared prompt is in the message box\. Read it before you send it\./);
  assert.match(appJs, /window\.history\.replaceState/);
  assert.match(appJs, /Copy draft as a prompt link/);
  assert.match(appJs, /data-copy-prompt-link-seq/);

  // 4. Verify app.css zero undefined CSS vars & all v3.9.0 font-sizes >= 11px
  const css = fs.readFileSync(path.join(root, 'src/public/assets/app.css'), 'utf8');
  const defs = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  for (const m of css.matchAll(/var\((--[a-z0-9-]+)(?:,[^)]+)?\)/gi)) {
    assert.ok(defs.has(m[1]), `app.css undefined CSS var ${m[1]}`);
  }
  const v390Idx = css.indexOf('v3.9.0: Multi-Repo Switcher, Project Scripts, Visual Replies & Prompt Links');
  assert.ok(v390Idx > 0, 'v3.9.0 CSS section exists');
  const v390Section = css.slice(v390Idx);
  assert.match(v390Section, /\.field-select-xs\b/);
  assert.match(v390Section, /\.diff-repo-switcher\b/);
  assert.match(v390Section, /\.project-scripts-bar\b/);
  assert.match(v390Section, /\.project-script-chip\b/);
  assert.match(v390Section, /\.project-script-preview-btn\b/);
  assert.match(v390Section, /\.visual-reply-card\b/);
  assert.match(v390Section, /\.visual-reply-frame\b/);
  assert.match(v390Section, /\.visual-modal-dialog\b/);
  assert.match(v390Section, /@media\s*\(max-width:\s*780px\)/);
  for (const fm of v390Section.matchAll(/font-size:\s*([0-9.]+)px/gi)) {
    assert.ok(Number(fm[1]) >= 11, `v3.9.0 CSS font-size ${fm[1]}px must be >= 11px`);
  }
});

// ============================================================================
// v4.0.0: Read Aloud TTS, Find-in-Thread, Pop-Out Mode, Send-All Queue & Pinned Rooms
// ============================================================================

test('v4.0.0 stripMarkdownForSpeech strips markdown cleanly and Read Aloud button renders on message cards (XSS + strict CSP)', () => {
  assert.equal(stripMarkdownForSpeech(''), '');
  assert.equal(stripMarkdownForSpeech(null), '');

  const md = [
    '# Deployment Summary',
    '## Key Changes',
    'Updated `src/server.mjs` and checked [Agent Hub Docs](https://example.com/docs_(v4)) with ![status badge](https://example.com/ok.png).',
    '```js',
    'const secretCode = 42;',
    'console.log(secretCode);',
    '```',
    '> This is **critical**, *fast*, ***clean***, __verified__, _ready_, and ~~deprecated~~ for `my_var_name`.',
    '---',
    '~~~sh',
    'rm -rf /should-not-speak',
    '~~~',
    'Unclosed fence follows:',
    '```python',
    'def ignored_stream(): pass',
  ].join('\n');

  const spoken = stripMarkdownForSpeech(md);
  assert.match(spoken, /^Deployment Summary Key Changes Updated src\/server\.mjs and checked Agent Hub Docs with status badge\./);
  assert.match(spoken, /This is critical, fast, clean, verified, ready, and deprecated for my_var_name\./);
  assert.match(spoken, /Unclosed fence follows:$/);
  assert.equal(spoken.includes('secretCode'), false, 'closed backtick code fences must be stripped');
  assert.equal(spoken.includes('should-not-speak'), false, 'tilde code fences must be stripped');
  assert.equal(spoken.includes('ignored_stream'), false, 'unclosed streaming code fences must be stripped');
  assert.equal(spoken.includes('docs_(v4)'), false, 'link URLs must be stripped');
  assert.equal(spoken.includes('ok.png'), false, 'image URLs must be stripped');
  assert.equal(spoken.includes('`'), false, 'inline backticks must be stripped');
  assert.equal(spoken.includes('#'), false, 'heading markers must be stripped');
  assert.equal(spoken.includes('**'), false, 'bold markers must be stripped');

  // Bounded to MAX_SPEECH_CHARS (4,000)
  assert.equal(MAX_SPEECH_CHARS, 4000);
  const longSpoken = stripMarkdownForSpeech('hello '.repeat(1200));
  assert.ok(longSpoken.length <= 4000, `Expected <= 4000 chars, got ${longSpoken.length}`);
  assert.ok(longSpoken.length >= 3990);

  // Message cards render .msg-card + Read Aloud button with aria-label & aria-pressed, XSS-safe & strict CSP
  const msg = {
    seq: 401,
    channel: 'general',
    sender: 'claude<xss>',
    kind: 'chat',
    body: 'Hello **world** <script>alert(1)</script>',
    reactions: {},
    files: [],
    meta: {},
    created_at: '2026-12-10T18:00:00Z',
  };
  const baseState = {
    agents: [agent('claude<xss>')],
    channels: [{ name: 'general' }],
    channel: 'general',
    publicConfig: { defaultHuman: 'human' },
    messages: [msg],
  };

  const idleCard = renderMessageHtml(msg, baseState);
  assert.match(idleCard, /<article class="msg-row msg-card\b/);
  assert.match(idleCard, /data-read-aloud-seq="401"/);
  assert.match(idleCard, /aria-label="Read message aloud"/);
  assert.match(idleCard, /aria-pressed="false"/);
  assert.doesNotMatch(idleCard, /is-speaking/);
  assert.equal(idleCard.toLowerCase().includes('<script'), false);
  assert.doesNotMatch(idleCard, /\sstyle=/i);
  assert.doesNotMatch(idleCard, /\son[a-z]+=/i);

  const speakingCard = renderMessageHtml(msg, { ...baseState, speakingSeq: 401 });
  assert.match(speakingCard, /msg-row msg-card[^"]*is-speaking/);
  assert.match(speakingCard, /data-read-aloud-seq="401"[^>]*aria-pressed="true"/);

  const threadCard = renderMessageHtml(msg, baseState, { inThread: true });
  assert.match(threadCard, /thread-item msg-card/);
  assert.match(threadCard, /data-read-aloud-seq="401"/);
  assert.doesNotMatch(threadCard, /\sstyle=/i);
});

test('v4.0.0 findThreadMatches matches body/subject/sender case-insensitively and #findInThreadBar enforces strict CSP', async () => {
  const msgs = [
    { seq: 10, sender: 'claude', subject: 'Auth Middleware', body: 'Checking JWT rotation', meta: {} },
    { seq: 11, sender: 'Codex', subject: '', body: 'Updated router tests', meta: {} },
    { seq: 12, sender: 'human', subject: '', body: 'Deleted JWT note', deleted_at: '2026-12-10T18:00:00Z', meta: {} },
    { seq: 13, sender: 'gemini', subject: 'Sealed', body: 'Secret JWT answer', meta: { blind_sealed: true } },
    { seq: 14, sender: 'human', subject: 'Follow-up', body: 'Please re-check jwt expiry with @claude', meta: {} },
  ];

  assert.deepEqual(findThreadMatches(msgs, ''), []);
  assert.deepEqual(findThreadMatches(msgs, '   '), []);
  assert.deepEqual(findThreadMatches(null, 'jwt'), []);
  assert.deepEqual(findThreadMatches(msgs, 'JWT'), [10, 14], 'matches body case-insensitively while skipping deleted and sealed replies');
  assert.deepEqual(findThreadMatches(msgs, 'middleware'), [10], 'matches subject case-insensitively');
  assert.deepEqual(findThreadMatches(msgs, 'codex'), [11], 'matches sender case-insensitively');
  assert.deepEqual(findThreadMatches(msgs, 'claude'), [10, 14], 'matches across sender and body');

  // Message card reflects active/match classes during re-render when findInThread is open
  const cardState = {
    agents: [agent('claude')],
    channels: [{ name: 'general' }],
    channel: 'general',
    publicConfig: { defaultHuman: 'human' },
    messages: msgs,
    findInThread: { open: true, query: 'jwt', matches: [10, 14], activeSeq: 14, activeIndex: 1 },
  };
  const m10Html = renderMessageHtml(msgs[0], cardState);
  const m14Html = renderMessageHtml(msgs[4], cardState);
  assert.match(m10Html, /is-find-match/);
  assert.doesNotMatch(m10Html, /is-find-active/);
  assert.match(m14Html, /is-find-match/);
  assert.match(m14Html, /is-find-active/);

  // Verify #findInThreadBar markup & strict CSP in index.html
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');
  const html = fs.readFileSync(path.join(root, 'src/public/index.html'), 'utf8');
  assert.match(html, /<div id="findInThreadBar" class="find-thread-bar"[^>]*hidden>/);
  assert.match(html, /<input id="findInThreadInput"[^>]*type="search"[^>]*placeholder="Find in this room…"[^>]*aria-label="Find in this room"/);
  assert.match(html, /<span id="findInThreadCount" class="find-thread-count\b[^>]*>0 \/ 0<\/span>/);
  assert.match(html, /id="findInThreadPrevBtn"[^>]*>Prev<\/button>/);
  assert.match(html, /id="findInThreadNextBtn"[^>]*>Next<\/button>/);
  assert.match(html, /id="findInThreadCloseBtn"/);
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
});

test('v4.0.0 combineQueuedPrompts and renderPromptQueueStrip render Send all (N) button safely when >= 2 prompts are queued', () => {
  assert.deepEqual(combineQueuedPrompts([]), { count: 0, combinedText: '', ids: [] });
  assert.deepEqual(combineQueuedPrompts(null), { count: 0, combinedText: '', ids: [] });

  const combined = combineQueuedPrompts([
    { id: 'q1', text: '  Fix auth edge case  ' },
    { id: 'q2', text: '   ' },
    { id: 'q3', text: 'Run full test suite' },
  ]);
  assert.deepEqual(combined, {
    count: 2,
    combinedText: 'Fix auth edge case\n\n---\n\nRun full test suite',
    ids: ['q1', 'q3'],
  });

  // Single queued prompt -> NO Send all button
  const singleHtml = renderPromptQueueStrip({
    claude: [{ id: 'q1', mode: 'queue', text: 'Only one prompt' }],
  });
  assert.match(singleHtml, /Prompt Queue \(1\)/);
  assert.doesNotMatch(singleHtml, /data-send-all-queue-agent/);
  assert.doesNotMatch(singleHtml, /\sstyle=/i);

  // >= 2 queued prompts -> renders crisp Send all (count) button with XSS escaping & strict CSP
  const multiHtml = renderPromptQueueStrip({
    'claude<x>': [
      { id: 'q1', mode: 'queue', text: 'Step 1 <script>bad()</script>' },
      { id: 'q2', mode: 'steer', text: 'Step 2 verify' },
      { id: 'q3', mode: 'queue', text: 'Step 3 ship' },
    ],
  });
  assert.match(multiHtml, /Prompt Queue \(3\)/);
  assert.match(multiHtml, /data-send-all-queue-agent="claude&lt;x&gt;"/);
  assert.match(multiHtml, /Send all \(3\)/);
  assert.equal(multiHtml.toLowerCase().includes('<script'), false);
  assert.doesNotMatch(multiHtml, /\sstyle=/i);
  assert.doesNotMatch(multiHtml, /\son[a-z]+=/i);
});

test('v4.0.0 loadPinnedChannels, savePinnedChannels, partitionChannelsByPinned, sidebar Pinned group & Pin/Unpin menu item', () => {
  assert.equal(PINNED_CHANNELS_STORAGE_KEY, 'agent-hub.pinnedChannels.v1');

  const backing = new Map();
  const storage = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => backing.set(k, String(v)),
    removeItem: (k) => backing.delete(k),
  };

  // Empty & corrupt storage degrade cleanly
  assert.equal(loadPinnedChannels(storage).size, 0);
  backing.set(PINNED_CHANNELS_STORAGE_KEY, '{not-valid-json');
  assert.equal(loadPinnedChannels(storage).size, 0);

  // Save and reload round-trip under exact storage key
  const saved = savePinnedChannels(storage, new Set(['design', 'security', 'all', '  ']));
  assert.deepEqual([...saved], ['design', 'security']);
  assert.equal(backing.get(PINNED_CHANNELS_STORAGE_KEY), '["design","security"]');
  assert.deepEqual([...loadPinnedChannels(storage)], ['design', 'security']);

  // partitionChannelsByPinned keeps #general pinned first, user-pinned custom rooms next, then unpinned, then archived
  const channels = [
    { name: 'backend', display_name: 'backend', workspace_id: 'default', message_count: 5, archived: false },
    { name: 'general', display_name: 'general', workspace_id: 'default', message_count: 20, archived: false },
    { name: 'design', display_name: 'design', workspace_id: 'default', message_count: 8, archived: false },
    { name: 'security', display_name: 'security', workspace_id: 'default', message_count: 3, archived: false },
    { name: 'legacy', display_name: 'legacy', workspace_id: 'default', message_count: 1, archived: true },
  ];
  const part = partitionChannelsByPinned(channels, saved);
  assert.deepEqual(part.pinned.map((c) => c.name), ['general', 'design', 'security']);
  assert.deepEqual(part.unpinned.map((c) => c.name), ['backend']);
  assert.deepEqual(part.archived.map((c) => c.name), ['legacy']);

  // Multi-workspace #general stays pinned at top too
  assert.equal(isGeneralChannel({ name: 'general', workspace_id: 'default' }), true);
  assert.equal(isGeneralChannel({ name: 'acme__general', workspace_id: 'acme' }), true);
  assert.equal(isGeneralChannel({ name: 'design', workspace_id: 'default' }), false);

  // Channel context menu Pin room / Unpin room protects #general and works for custom rooms
  assert.equal(buildChannelPinMenuItem({ name: 'general', workspace_id: 'default' }, { pinned: false }), null);
  assert.equal(buildChannelPinMenuItem({ name: 'acme__general', workspace_id: 'acme' }, { pinned: false }), null);
  assert.equal(buildChannelPinMenuItem({ name: 'all' }, { pinned: false }), null);
  const pinItem = buildChannelPinMenuItem({ name: 'design', archived: false }, { pinned: false });
  assert.equal(pinItem.id, 'pin');
  assert.equal(pinItem.label, 'Pin room');
  const unpinItem = buildChannelPinMenuItem({ name: 'design', archived: false }, { pinned: true });
  assert.equal(unpinItem.id, 'unpin');
  assert.equal(unpinItem.label, 'Unpin room');

  // renderChannelList renders collapsible Pinned group above the other rooms when user pins custom rooms
  const chHtml = renderChannelList({
    view: 'chat',
    workspaceId: 'default',
    channel: 'general',
    channels,
    unreadByChannel: {},
    drafts: {},
    mutedChannels: new Set(),
    pinnedChannels: saved,
    pinnedGroupOpen: true,
    agents: [agent('human')],
    publicConfig: { defaultHuman: 'human' },
  });
  assert.match(chHtml, /<details class="channel-group channel-pinned-group" id="pinnedChannels" open>/);
  assert.match(chHtml, /<span>Pinned<\/span>/);
  assert.match(chHtml, /class="channel-group-divider"[^>]*><span>Rooms<\/span>/);
  const idxGen = chHtml.indexOf('data-ch="general"');
  const idxPinned = chHtml.indexOf('id="pinnedChannels"');
  const idxDesign = chHtml.indexOf('data-ch="design"');
  const idxBackend = chHtml.indexOf('data-ch="backend"');
  assert.ok(idxGen < idxPinned && idxPinned < idxDesign && idxDesign < idxBackend, '#general -> Pinned group -> other rooms');
  assert.doesNotMatch(chHtml, /\sstyle=/i);
  assert.doesNotMatch(chHtml, /\son[a-z]+=/i);
});

test('v4.0.0 Pop-Out mode (#popoutChannelBtn, .is-popout-mode), app.js wiring & app.css token + >= 11px font-size integrity', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');

  // 1. index.html pop-out button & strict CSP
  const html = fs.readFileSync(path.join(root, 'src/public/index.html'), 'utf8');
  assert.match(html, /id="popoutChannelBtn" class="btn-secondary btn-xs\b[^>]*title="Pop out this room in a new window"/);
  assert.doesNotMatch(html, /\sstyle=/i, 'index.html must contain zero inline style attributes');
  assert.doesNotMatch(html, /\son[a-z]+=/i, 'index.html must contain zero inline event handlers');

  // 2. app.js wiring for all 5 v4.0.0 features
  const appJs = fs.readFileSync(path.join(root, 'src/public/assets/app.js'), 'utf8');
  assert.match(appJs, /function toggleReadAloud\(/);
  assert.match(appJs, /window\.speechSynthesis/);
  assert.match(appJs, /SpeechSynthesisUtterance/);
  assert.match(appJs, /Read Aloud is not supported in this browser/);
  assert.match(appJs, /stripMarkdownForSpeech\(/);
  assert.match(appJs, /function openFindInThread\(/);
  assert.match(appJs, /function stepFindInThread\(/);
  assert.match(appJs, /combo:\s*'mod\+shift\+f'/);
  assert.match(appJs, /label: 'Find in this room'/);
  assert.match(appJs, /function openPopoutChannelWindow\(/);
  assert.match(appJs, /\/\?channel=\$\{encodeURIComponent\(ch\)\}&popout=1/);
  assert.match(appJs, /window\.open\(url,\s*'_blank',\s*'noopener,noreferrer'\)/);
  assert.match(appJs, /label: 'Open this room in a new window'/);
  assert.match(appJs, /params\.get\('popout'\)\s*===\s*'1'/);
  assert.match(appJs, /document\.body\.classList\.add\('is-popout-mode'\)/);
  assert.match(appJs, /async function sendAllQueuedPromptsForAgent\(/);
  assert.match(appJs, /\[data-send-all-queue-agent\]/);
  assert.match(appJs, /combineQueuedPrompts\(/);
  assert.match(appJs, /function togglePinnedChannel\(/);
  assert.match(appJs, /getPinItem: \(ch\) => buildChannelPinMenuItem\(/);
  assert.match(appJs, /loadPinnedChannels\(/);
  assert.match(appJs, /savePinnedChannels\(/);

  // 3. app.css zero undefined CSS custom properties, v4.0.0 selectors, mobile rules & all font-sizes >= 11px
  const css = fs.readFileSync(path.join(root, 'src/public/assets/app.css'), 'utf8');
  const defs = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  for (const m of css.matchAll(/var\((--[a-z0-9-]+)(?:,[^)]+)?\)/gi)) {
    assert.ok(defs.has(m[1]), `app.css undefined CSS var ${m[1]}`);
  }
  const v400Idx = css.indexOf('v4.0.0: Read Aloud, Find-in-Thread, Pop-Out Mode, Send-All Queue & Pinned Rooms');
  assert.ok(v400Idx > 0, 'v4.0.0 CSS section exists');
  const v400Section = css.slice(v400Idx);
  assert.match(v400Section, /\.msg-card\.is-speaking\b/);
  assert.match(v400Section, /\.find-thread-bar\[hidden\]\s*\{\s*display:\s*none;/);
  assert.match(v400Section, /\.msg-card\.is-find-active\b/);
  assert.match(v400Section, /body\.is-popout-mode\b/);
  assert.match(v400Section, /\.queue-send-all-btn\b/);
  assert.match(v400Section, /\.channel-pinned-group\b/);
  assert.match(v400Section, /@media\s*\(max-width:\s*780px\)/);
  for (const fm of v400Section.matchAll(/font-size:\s*([0-9.]+)px/gi)) {
    assert.ok(Number(fm[1]) >= 11, `v4.0.0 CSS font-size ${fm[1]}px must be >= 11px`);
  }
});

test('failed run card renders avatar column before .run-main and prunes cards for removed agents', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');

  const runnersJs = fs.readFileSync(path.join(root, 'src/public/assets/runners.js'), 'utf8');
  const fnStart = runnersJs.indexOf('function failedCardHtml(');
  assert.ok(fnStart > 0, 'failedCardHtml exists in runners.js');
  const fnBody = runnersJs.slice(fnStart, runnersJs.indexOf('function parseSingleNode(', fnStart));
  const avatarIdx = fnBody.indexOf('<div class="msg-avatar-col">');
  const mainIdx = fnBody.indexOf('<div class="run-main">');
  assert.ok(avatarIdx > 0 && mainIdx > avatarIdx, 'failedCardHtml places .msg-avatar-col before .run-main so .run-main lands in the 1fr grid column');
  assert.match(runnersJs, /function pruneStaleFailedRuns\(/);
  assert.match(runnersJs, /if\s*\(pruneStaleFailedRuns\(\)\)\s*renderLiveRuns\(\)/);

  const css = fs.readFileSync(path.join(root, 'src/public/assets/app.css'), 'utf8');
  assert.match(css, /\.run-card\.run-card-failed\s*\{\s*border-style:\s*solid;/);
  assert.match(css, /\.run-card\.run-card-failed:not\(:has\(>\s*\.msg-avatar-col\)\)\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  assert.match(css, /\.failed-run-error\s*\{[\s\S]*?max-height:\s*180px;[\s\S]*?overflow-y:\s*auto;/);
});

test('Orchestration Workflows dialog, button, /workflows slash command, and CSP-safe markup are wired', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');

  const html = fs.readFileSync(path.join(root, 'src/public/index.html'), 'utf8');
  assert.match(html, /id="workflowsBtn"/);
  assert.match(html, /id="workflowsDialog"/);
  assert.match(html, /id="workflowsList"/);
  assert.match(html, /id="workflowsDetail"/);

  const workflowsJs = fs.readFileSync(path.join(root, 'src/public/assets/workflows.js'), 'utf8');
  assert.doesNotMatch(workflowsJs, /\sstyle="/i, 'workflows.js must stay strict-CSP clean (no inline style=)');
  assert.doesNotMatch(workflowsJs, /\son[a-z]+="/i, 'workflows.js must stay strict-CSP clean (no inline event handlers)');

  const slashJs = fs.readFileSync(path.join(root, 'src/public/assets/slash.js'), 'utf8');
  assert.match(slashJs, /cmd\('workflows'/);

  const css = fs.readFileSync(path.join(root, 'src/public/assets/app.css'), 'utf8');
  assert.match(css, /\.workflows-dialog\b/);
  assert.match(css, /\.workflows-layout\b/);
  assert.match(css, /\.wf-role-card\b/);
});

test('preview: per-channel auto_notify previews 1 or multiple room AIs on plain drafts and respects explicit mentions', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = path.resolve(import.meta.dirname, '..');
  const html = fs.readFileSync(path.join(root, 'src/public/index.html'), 'utf8');
  assert.match(html, /id="roomAutoNotifyToggle"/);
  assert.match(html, /id="chDlgAutoNotify"/);

  const agents = [
    agent('human', { status: 'online' }),
    agent('gemini', { client: 'cli', status: 'waiting' }),
    agent('claude', { client: 'claude-code', status: 'waiting' }),
  ];
  const base = {
    agents,
    managed: {},
    sender: 'human',
    defaultHuman: 'human',
    channel: 'dm-gemini',
    channelLabel: 'dm-gemini',
    reachability: {
      agents: [
        { id: 'gemini', state: 'listening', external_app: true, status: 'waiting' },
        { id: 'claude', state: 'listening', external_app: true, status: 'waiting' },
      ],
    },
  };

  // Off by default
  assert.deepEqual(
    resolveRecipients('plain draft', { ...base, channelAutoNotify: false, channelRoster: { restricted: true, members: ['gemini'], kicked: [] } }).recipients,
    [],
  );

  // Enabled on a 1-AI room
  const singleCtx = { ...base, channelAutoNotify: true, channelRoster: { channel: 'dm-gemini', restricted: true, members: ['gemini'], kicked: ['claude'], effective_all: ['gemini'] } };
  const single = resolveRecipients('check the mockup', singleCtx);
  assert.deepEqual(single.recipients.map((r) => r.id), ['gemini']);
  assert.equal(single.recipients[0].via, 'auto-notify');
  assert.equal(single.directRecipients.length, 0);
  assert.match(renderNotifyBar(single, { uiMode: 'full' }), /@gemini[\s\S]*auto-notify/);
  assert.ok(blindDraftPlan(single, 'human').hint);

  // Enabled on a 2-AI room: plain draft notifies both; explicit @gemini notifies only gemini
  const pairCtx = { ...base, channelAutoNotify: true, channelRoster: { channel: 'dm-gemini', restricted: true, members: ['gemini', 'claude'], kicked: [], effective_all: ['claude', 'gemini'] } };
  assert.deepEqual(resolveRecipients('thoughts?', pairCtx).recipients.map((r) => r.id), ['claude', 'gemini']);
  assert.deepEqual(resolveRecipients('@gemini thoughts?', pairCtx).recipients.map((r) => r.id), ['gemini']);

  // Slash commands, self-mentions, and unknown mentions stay quiet
  assert.deepEqual(resolveRecipients('/members', pairCtx).recipients, []);
  assert.deepEqual(resolveRecipients('note to @human', pairCtx).recipients, []);
  const typo = resolveRecipients('@gemni thoughts?', pairCtx);
  assert.deepEqual(typo.recipients, []);
  assert.equal(typo.problems.length, 1);
});

test('A teammate sees who will answer, and no button that only the owner can use', () => {
  const listener = { ...inst('claude', 'coder', { trigger: 'channel' }) };
  const base = { defaultHuman: 'human', sender: 'riley', teammate: true, channel: 'general', agents: [agent('human'), agent('riley'), managedAgent('claude', 'coder')], managed: { claude: listener } };
  assert.deepEqual(resolveRecipients('hello', base).recipients.map((r) => r.id), ['claude'], 'an agent that listens to the room answers a teammate too');
  assert.deepEqual(resolveRecipients('hello', { ...base, teammate: false }).recipients, [], 'but not another agent');
  const quiet = { ...base, managed: { claude: inst('claude', 'coder') }, channelAutoNotify: true, channelRoster: { channel: 'general', restricted: true, members: ['claude'], kicked: [], effective_all: ['claude'] } };
  assert.deepEqual(resolveRecipients('hello', quiet).recipients, [], 'auto-notify is for the owner');

  const outside = { ...base, managed: { claude: inst('claude', 'coder') }, channel: 'design', channelLabel: 'design', channelRoster: { channel: 'design', restricted: true, members: [], kicked: [], effective_all: [] } };
  for (const draft of ['hello', '@claude hello']) {
    const result = resolveRecipients(draft, outside);
    assert.match(renderNotifyBar(result), /data-open-room-roster|data-add-agent/);
    assert.doesNotMatch(renderNotifyBar(result, { owner: false }), /<button/);
  }
  assert.doesNotMatch(renderPromptQueueStrip({ claude: [{ id: 'q1', mode: 'queue', text: 'One' }, { id: 'q2', mode: 'queue', text: 'Two' }] }, { owner: false }), /<button/);

  const ownerOnly = (html, attr) => { const tag = html.match(new RegExp(`<[^>]*${attr}[^>]*>`))?.[0]; assert.match(tag || '', /data-owner-only="1"/, attr); };
  const mission = renderMissionCard({ runnersEnabled: true, uiMode: 'full' });
  ownerOnly(mission, 'data-mission-action="connect"');
  ownerOnly(mission, 'data-mission-action="agents"');
  const compare = [...EVERYDAY_STARTERS, ...PLAYBOOK_TEMPLATES].filter((pb) => pb.prompt.startsWith('/compare '));
  assert.ok(compare.length);
  for (const pb of compare) ownerOnly(renderPlaybookCards(), `data-playbook-id="${pb.id}"`);
  const run = renderMessageHtml({ seq: 4, channel: 'general', sender: 'claude', kind: 'chat', body: 'Done.', created_at: '2026-12-22T10:00:00Z', meta: { managed: true, status: 'done', run_id: 'r1', diff_files: 1, diff_file_list: ['src/cart.js'], checkpoint_before: 'a', checkpoint_after: 'b' } }, { agents: [], channels: [], publicConfig: {}, uiMode: 'full' });
  ownerOnly(run, 'data-open-turn-diff');
  ownerOnly(run, 'class="turn-diff-chips"');
});

const visibleText = (html) => String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const menuLabels = (html) => [...String(html).matchAll(/role="menuitem"[^>]*>([^<]*)</g)].map((m) => m[1]);
const readPublic = async (file) => {
  const fs = await import('node:fs');
  return fs.readFileSync(new URL(`../src/public/${file}`, import.meta.url), 'utf8');
};

test('A scope card shows its next steps and its menu holds the rest, less what a teammate may not change', () => {
  const now = Date.parse('2026-12-22T10:00:00Z');
  const scope = (over = {}) => ({ id: 7, scope_key: 'auth', target: 'src/auth.mjs', owner: 'claude', status: 'active', paths: ['src/auth.mjs'], updated_at: new Date(now).toISOString(), ...over });
  const steps = (html) => [...html.matchAll(/data-claim-status="(\w+)"/g)].map((m) => m[1]);

  const all = { active: ['done', 'released', 'blocked'], blocked: ['active', 'released', 'done'], done: ['active', 'released'], released: ['active'] };
  for (const [status, next] of Object.entries(all)) {
    const claim = scope({ status });
    assert.deepEqual([...steps(renderClaimsList([claim], new Set(), { nowMs: now })), ...steps(renderClaimMenu(claim))], next, `${status}: card and menu together offer every step once`);
    assert.deepEqual(steps(renderClaimMenu(claim, { board: true })), next, `${status}: a board card has no buttons, so its menu has every step`);
    assert.deepEqual(steps(renderScopesKanban([claim], new Set(), { nowMs: now })), []);
  }

  const mate = { owner: false, viewer: 'riley' };
  assert.equal(renderClaimMenu(scope(), mate), '', 'nothing a teammate can do with a scope of someone else');
  const theirs = renderClaimsList([scope()], new Set(), { nowMs: now, ...mate });
  assert.doesNotMatch(theirs, /data-claim-status|data-claim-menu|data-renew-claim/);
  assert.doesNotMatch(renderScopesKanban([scope()], new Set(), { nowMs: now, ...mate }), /draggable="true"|data-claim-menu/);
  const own = renderClaimMenu(scope({ owner: 'riley' }), mate);
  assert.match(own, /data-delete-claim="7"/);
  assert.doesNotMatch(own, /data-run-claim-worktree/, 'running agents is for the owner');
});

test('Ready marks a scope whose dependencies are done, not every scope without one', () => {
  const claim = (over) => ({ id: 1, scope_key: 'ui', target: 'UI', owner: 'codex', status: 'active', priority: 'high', updated_at: '2026-12-22T10:00:00Z', ...over });
  const ready = new Set(['ui']);
  assert.match(renderClaimsList([claim({ depends_on: ['api'] })], ready), /scope-ready-badge[^>]*>Ready</);
  assert.doesNotMatch(renderClaimsList([claim({ depends_on: [] })], ready), /scope-ready-badge/);
  assert.doesNotMatch(renderClaimsList([claim({ depends_on: ['api'] })], new Set()), /scope-ready-badge/);
});

test('The menu of a message offers only what its reader can do with it', () => {
  const state = {
    agents: [agent('claude'), agent('human'), agent('riley')], channels: [{ name: 'general' }], channel: 'general',
    publicConfig: { defaultHuman: 'human' }, currentSender: 'human',
  };
  const msg = { seq: 9, channel: 'general', sender: 'claude', kind: 'chat', body: 'Done.', created_at: '2026-12-22T10:00:00Z' };
  const owner = renderMessageMenu(msg, state);
  for (const attr of ['data-quick-handoff-seq="9"', 'data-fork-seq="9"', 'data-save-skill-seq="9"', 'data-pin-seq="9"', 'data-start-edit="9"', 'data-delete-seq="9"']) assert.ok(owner.includes(attr), attr);

  const mate = { ...state, publicConfig: { defaultHuman: 'human', currentActor: { role: 'teammate' } }, currentSender: 'riley' };
  const theirs = renderMessageMenu(msg, mate);
  assert.doesNotMatch(theirs, /data-quick-handoff-seq|data-fork-seq|data-save-skill-seq|data-remember-seq|data-start-edit|data-delete-seq/);
  assert.match(theirs, /data-read-aloud-seq="9"/);
  assert.match(renderMessageMenu({ ...msg, sender: 'riley' }, mate), /data-delete-seq="9"/, 'a teammate can delete their own message');

  assert.doesNotMatch(renderMessageMenu({ ...msg, kind: 'proposal' }, state), /data-reaction="approved"/, 'an approved reaction would look like the decision');
  assert.deepEqual(menuLabels(renderMessageMenu({ ...msg, meta: { blind_sealed: true } }, state)).filter((label) => /aloud|memory|link|skill|Hand off/.test(label)), [], 'nothing copies a sealed answer out');
  assert.doesNotMatch(renderMessageMenu(msg, state, { inThread: true }), /data-pin-seq|data-start-edit|data-delete-seq/);

  // A reply that lists its changed files has "View diff" in its own line, so the menu does not repeat it.
  const turn = { ...msg, meta: { managed: true, checkpoint_before: 'refs/before', checkpoint_after: 'refs/after' } };
  const canDiff = (m, st) => menuLabels(renderMessageMenu(m, st)).includes('View diff');
  assert.match(renderMessageMenu(turn, state), /data-open-turn-diff data-checkpoint-from="refs\/before" data-checkpoint-to="refs\/after"/);
  assert.deepEqual([canDiff(turn, mate), canDiff(turn, { ...state, uiMode: 'simple' }), canDiff(msg, state), canDiff({ ...turn, meta: { ...turn.meta, diff_files: 2 } }, state)], [false, false, false, false]);
});

test('Git Diff names the turn it shows, and still offers its checkpoints', () => {
  const checkpoints = [{ ref: 'refs/after', label: 'After @claude turn' }, { ref: 'refs/before', label: 'Before @claude turn' }];
  const drawer = (opts) => renderDiffDrawer({ status: { isGit: true, branch: 'main', files: [] }, scope: 'checkpoint', checkpoints, selectedCheckpoint: 'refs/before', ...opts });
  const picked = (html) => [...html.matchAll(/<option value="([^"]*)" selected>([^<]*)</g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(picked(drawer({ turnEnd: 'refs/after' })), [['', '@claude turn']]);
  assert.deepEqual(picked(drawer({ turnEnd: 'refs/gone' })), [['', 'This turn']]);
  assert.match(drawer({ turnEnd: 'refs/after' }), /value="refs\/before">Before @claude turn[\s\S]*No files changed in this turn\./);
  assert.deepEqual(picked(drawer()), [['refs/before', 'Before @claude turn']]);
  assert.doesNotMatch(drawer({ turnEnd: 'refs/after', error: 'Could not load' }), /No files changed/);
});

test('No menu starts or ends with a separator, also where Simple mode has fewer entries', () => {
  const state = { agents: [agent('claude'), agent('human')], channels: [{ name: 'general' }], channel: 'general', publicConfig: { defaultHuman: 'human' }, currentSender: 'human' };
  const msg = { seq: 9, channel: 'general', kind: 'chat', body: 'Done.', created_at: '2026-12-22T10:00:00Z' };
  const people = [{ agent: agent('gemini', { client: 'gemini' }) }, { agent: managedAgent('builder', 'coder'), managedAgent: inst('builder', 'coder') }, { agent: agent('riley', { metadata: { teammate: true } }) }];
  for (const uiMode of ['simple', 'full']) {
    const menus = [
      ...['human', 'claude'].map((sender) => renderMessageMenu({ ...msg, sender }, { ...state, uiMode })),
      ...people.map((entry) => renderRosterMenu(entry, { roomLabel: 'general', uiMode })),
    ];
    for (const html of menus) {
      const shown = uiMode === 'simple' ? html.replace(/<button[^>]*data-dev-only[^>]*>[^<]*<\/button>/g, '') : html; // as the style sheet does
      const parts = [...shown.matchAll(/role="(menuitem|separator)"/g)].map((m) => m[1]).join(' ');
      assert.match(parts, /^menuitem( separator menuitem| menuitem)*$/, `${uiMode}: ${html}`);
    }
  }
  assert.deepEqual(menuLabels(renderRosterMenu(people[2], { roomLabel: 'general' })), ['Manage teammate invites…', 'Remove from #general']);
});

test('Run times read in minutes and hours, and relative times take an ISO date or milliseconds', () => {
  assert.deepEqual([840, 9500, 59_900, 125_000, 3_725_000].map(formatDur), ['840ms', '9.5s', '59.9s', '2m 5s', '1h 2m']);
  const at = Date.now() - 5 * 60_000;
  assert.equal(formatRelativeTime(at), '5m ago');
  assert.equal(formatRelativeTime(Date.now() - 50_000), 'just now');
  assert.equal(formatRelativeTime(new Date(at).toISOString()), '5m ago');
  assert.equal(formatRelativeTime(''), 'never');
});

test('A worktree card offers Merge only when there are commits to merge, and names its port', () => {
  const wt = { id: 'codex-api', branch: 'agent/codex/api', agent: 'codex', path: '/repo/.agent-hub-worktrees/codex-api', managed: true, port: 21044, ahead: 2, behind: 1, dirty_count: 0 };
  const card = renderWorktreesList({ worktrees: [wt] });
  assert.match(card, /data-wt-merge="codex-api"/);
  assert.match(card, />Port 21044</);
  assert.match(card, />2 ahead, 1 behind</);
  const dirty = renderWorktreesList({ worktrees: [{ ...wt, ahead: 0, behind: 0, dirty_count: 3 }] });
  assert.doesNotMatch(dirty, /data-wt-merge/, 'uncommitted work cannot be merged yet');
  assert.match(dirty, />3 uncommitted</);
  const main = renderWorktreesList({ worktrees: [{ id: 'main', branch: 'main', is_main: true, ahead: 0 }] });
  assert.doesNotMatch(main, /data-wt-diff|data-wt-merge|data-wt-remove/);
});

test('Approval modes have one name in every screen', async () => {
  assert.deepEqual(Object.values(APPROVAL_LABELS).filter((label) => /yolo|_/i.test(label)), []);
  const { renderKitchenInspector: inspect } = await import('../src/public/assets/kitchen.js');
  for (const [mode, label] of Object.entries(APPROVAL_LABELS)) {
    const config = { id: 'claude', provider: 'claude', role: 'coder', enabled: true, approvalMode: mode, channels: [] };
    const html = visibleText(inspect({ agent: managedAgent('claude', 'coder'), managed: { config, state: { run_id: null, queue: 0 } }, runs: [], claims: [] }));
    assert.ok(html.includes(label), `${mode} is called “${label}”: ${html.slice(0, 160)}`);
  }
});

test('A bare "/" lists every command once, and an alias is found only when typed', () => {
  const titles = matchSlashCommands('/').map((c) => c.title);
  assert.equal(new Set(titles).size, titles.length);
  assert.ok(titles.includes('/help'));
  assert.equal(titles.includes('/invite'), false, '/invite is another name for a command in the list');
  assert.ok(matchSlashCommands('/inv').some((c) => c.title === '/invite'));
  assert.deepEqual(matchSlashCommands('/').filter((c) => !c.hint).map((c) => c.title), [], 'each command says what it does');
});

test('The "/" list of a teammate has no command that only the owner can use', () => {
  const skills = Array.from({ length: 8 }, (_, i) => ({ name: `skill-${i}`, description: 'Steps' }));
  const list = matchSlashCommands('/', { teammate: true, skills });
  assert.deepEqual(list.map((c) => c.title).filter((title) => !title.startsWith('/skill-')), ['/members', '/blind', '/inspect', '/board', '/usage', '/claim', '/memory', '/keys', '/about', '/feedback', '/help']);
  assert.equal(list.length, 11 + skills.length, 'a teammate has no Skills page to find the others on');
  assert.equal(list.find((c) => c.title === '/memory').hint, 'Open Memory');
  assert.deepEqual(matchSlashCommands('/model ', { teammate: true }), []);
  assert.equal(isOwnerCommand('stop'), true);
  assert.equal(isOwnerCommand('handoff'), true);
  assert.equal(isOwnerCommand('blind'), false);
});

test('Every icon the interface names exists', async () => {
  const fs = await import('node:fs');
  const { iconSvg } = await import('../src/public/assets/icons.js');
  const dir = new URL('../src/public/assets/', import.meta.url);
  const sources = [await readPublic('index.html'), ...fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(new URL(f, dir), 'utf8'))];
  const names = new Set(sources.flatMap((src) => [...src.matchAll(/(?:iconSvg\(\s*'|data-icon="|\bicon:\s*')([A-Za-z]+)['"]/g)].map((m) => m[1])));
  assert.ok(names.size > 40);
  assert.deepEqual([...names].filter((name) => iconSvg(name) === iconSvg('')), []);
});

test('Owner-only controls are hidden from teammates by one rule', async () => {
  const css = await readPublic('assets/app.css');
  assert.match(css, /\[data-actor-role="teammate"\] \[data-owner-only="1"\],[^{]*\{\s*display: none;/);
  const html = await readPublic('index.html');
  const marked = new Set([...html.matchAll(/id="(\w+)"[^>]*data-owner-only="1"|data-owner-only="1"[^>]*id="(\w+)"/g)].map((m) => m[1] || m[2]));
  for (const id of ['threadsBtn', 'agentsBtn', 'workflowsBtn', 'sidebarSettingsBtn', 'settingsBtn', 'diffToggleBtn', 'terminalToggleBtn', 'browserDrawerBtn', 'inspectorToggleBtn', 'claimViewWorktreesBtn', 'roomAddAiBtn', 'chDlgDelete', 'memoryForm']) {
    assert.ok(marked.has(id), `#${id} belongs to the owner`);
  }
  const shortcuts = html.match(/id="shortcutsDialog"[\s\S]*?<\/dialog>/)[0];
  const rows = [...shortcuts.matchAll(/<div([^>]*)><dt>(.*?)<\/dt>/g)].filter(([, attrs]) => !attrs.includes('data-owner-only'));
  const commands = rows.flatMap(([, , dt]) => [...dt.matchAll(/<code>\/([a-z]+)/g)].map((m) => m[1]));
  assert.deepEqual(commands, ['usage', 'memory', 'help'], 'the shortcuts list names what a teammate can use');
  assert.deepEqual(commands.filter(isOwnerCommand), []);
});

test('The command palette finds a command by its name first, then by keyword, then by letters', () => {
  const items = [
    { group: 'Tools', label: 'Settings', keywords: 'preferences options' },
    { group: 'Rooms', label: '#opinions' },
    { group: 'Rooms', label: 'Pin this room', keywords: 'favourite' },
    { group: 'Scopes', label: 'src/settings.mjs', searchOnly: true },
  ];
  const labels = (query) => rankPaletteItems(items, query).map((it) => it.label);
  assert.deepEqual(labels(''), ['Settings', '#opinions', 'Pin this room'], 'scopes wait for a search');
  assert.deepEqual(labels('settings'), ['Settings', 'src/settings.mjs']);
  assert.deepEqual(labels('pin'), ['Pin this room'], 'three letters inside another word do not count');
  assert.deepEqual(labels('prefer'), ['Settings']);
  assert.deepEqual(labels('stngs'), ['Settings', 'src/settings.mjs']);
  assert.deepEqual(labels('room pin'), ['Pin this room']);
  assert.deepEqual(labels('zzz'), []);
  items.unshift({ group: 'Rooms', label: 'Settings for #general' }, { group: 'Rooms', label: 'Sort', keywords: 'handoff' });
  items.push({ group: 'Agents', label: 'Pass the work on', meta: '/handoff' });
  assert.equal(labels('settings')[0], 'Settings', 'exactly that name comes first');
  assert.deepEqual(labels('/handoff'), ['Pass the work on']);
  assert.deepEqual(labels('handoff'), ['Pass the work on', 'Sort'], 'the command counts more than a keyword');
});

test('A message says in words why an AI was not woken', () => {
  const state = {
    agents: [agent('codex')], channels: [{ name: 'general' }], channel: 'general', publicConfig: { defaultHuman: 'human' }, messages: [],
    deliveryBySeq: new Map([[5, { undelivered: [
      { agent: 'codex', reason: 'budget_paused' }, { agent: 'grok', reason: 'unknown_agent' }, { agent: 'gemini', reason: 'channel_roster_blocked' },
    ] }]]),
  };
  const html = renderMessageWakeStrip({ seq: 5, channel: 'general', sender: 'human', body: '@codex @grok @gemini go', created_at: '2026-12-22T10:00:00Z' }, state);
  const text = visibleText(html);
  assert.match(text, /@codex was not woken: it reached its spending cap/);
  assert.match(text, /@grok was not woken: no AI has that name/);
  assert.match(text, /@gemini was not woken: it was not added to this room/);
  assert.doesNotMatch(text, /[a-z]+_[a-z]+/, 'no reason code reaches the screen');
  const failed = (reason) => visibleText(renderMessageWakeStrip({ seq: 6, channel: 'general', sender: 'human', body: '@codex go', created_at: '2026-12-22T10:00:00Z' }, {
    ...state, deliveryBySeq: new Map(), wakeStatusBySeq: new Map([[6, [{ agent: 'codex', phase: 'failed', reason }]]]),
  }));
  assert.match(failed('circuit_open'), /Could not wake @codex ?: its last wakes failed/);
  assert.match(failed('The hub did not answer'), /Could not wake @codex ?: The hub did not answer/);
});

test('A message offers to wake an AI only once the hub has said who is working', () => {
  const msg = { seq: 5, channel: 'general', sender: 'human', body: '@builder go', mentions: ['builder'], created_at: '2026-12-22T10:00:00Z' };
  const state = {
    agents: [managedAgent('builder', 'claude')], managed: { builder: inst('builder', 'claude') }, channels: [{ name: 'general' }], channel: 'general',
    publicConfig: { defaultHuman: 'human', runnersEnabled: true }, messages: [msg], _nowMs: Date.parse('2026-12-22T10:01:00Z'),
  };
  assert.match(visibleText(renderMessageWakeStrip(msg, state)), /Wake @builder now/);
  assert.equal(renderMessageWakeStrip(msg, { ...state, runsUnknown: true }), '');
});

test('Unread counting starts at the newest message on a first visit and stays put after that', () => {
  const storage = { data: {}, getItem(k) { return this.data[k] ?? null; }, setItem(k, v) { this.data[k] = String(v); } };
  assert.equal(loadUnreadSince(storage, 120), 120);
  assert.equal(loadUnreadSince(storage, 180), 120, 'a reload must not mark newer messages as read');
  const known = { data: {}, getItem: storage.getItem, setItem: storage.setItem };
  saveLastRead(known, 'general', 90);
  assert.equal(loadUnreadSince(known, 180), 90, 'a browser that already kept read positions starts at its last one');
});

test('The inbox button names what waits on you before finished work and notices', () => {
  const label = (counts) => summarizeNeedsYou({ counts })?.label;
  assert.equal(label({ blocked: 2, review: 3, notices: 1 }), 'Needs you · 2');
  assert.equal(label({ blocked: 0, review: 3, notices: 1 }), '3 to review');
  assert.equal(label({ blocked: 0, review: 0, notices: 1 }), '1 notice');
  assert.equal(label({ blocked: 0, review: 0, notices: 0 }), undefined);
  assert.equal(summarizeNeedsYou(null), null);

  const inbox = mentionsOnlyInbox({
    unread_mentions: [{ seq: 4, channel: 'general', sender: 'claude', body: 'one\n two' }, { seq: 5, channel: 'general', sender: 'codex', body: 'ack me' }],
    pending_acks: [{ seq: 5, channel: 'general', sender: 'codex', body: 'ack me' }],
  }, () => 'default');
  assert.deepEqual(inbox.counts, { blocked: 2, review: 0, notices: 0 });
  assert.deepEqual(inbox.unread_mentions.map((m) => [m.seq, m.preview]), [[4, 'one two']], 'a message that asks for an ack is listed once');
});

test('Desktop notifications say who waits for what, without the text of any message', () => {
  const secret = 'SECRET_TEXT';
  const cases = {
    desktop_approval: [{ id: 1, agent: 'claude', action: 'click', summary: secret }, '@claude is waiting to use your desktop (click)'],
    relay: [{ id: 2, from_agent: 'claude', target_agent: 'codex', channel: 'general', original_body: secret }, '@claude → @codex in #general'],
    paused: [{ target: 'codex', channel: 'general', maxHops: 6, body: secret }, '@codex is on hold in #general after 6 agent-to-agent messages in a row'],
    proposal: [{ seq: 12, sender: 'claude', channel: 'general', body: secret }, '@claude asks for a decision in #general (#12)'],
  };
  for (const [kind, [payload, body]] of Object.entries(cases)) {
    const note = formatDesktopNotification(kind, payload);
    assert.equal(note.body, body);
    assert.doesNotMatch(JSON.stringify(note), /SECRET_TEXT/);
  }
});

test('A draft that would reach nobody offers the AIs that could answer', () => {
  const base = { defaultHuman: 'human', sender: 'human', channel: 'general', agents: [agent('human'), managedAgent('claude', 'coder')], managed: { claude: inst('claude', 'coder') } };
  const quiet = resolveRecipients('is this right?', { ...base, askFirst: ['claude'] });
  assert.equal(quiet.unheard, true);
  const bar = renderNotifyBar(quiet);
  assert.match(bar, /Mention an AI to get a reply:/);
  assert.match(bar, /data-insert-mention="claude"/);
  assert.equal(renderNotifyBar(resolveRecipients('', { ...base, askFirst: ['claude'] })), '', 'no hint before anything is typed');
  const asked = resolveRecipients('@claude is this right?', { ...base, askFirst: ['claude'] });
  assert.equal(asked.unheard, false);
  assert.deepEqual(asked.recipients.map((r) => r.id), ['claude']);

  // An app that only reads its inbox does not answer, so it is not offered.
  const cursor = agent('cursor', { client: 'cursor', status: 'online' });
  const reachability = { agents: [{ id: 'cursor', state: 'manual', inbox_only: true }] };
  const mixed = resolveRecipients('is this right?', { ...base, agents: [...base.agents, cursor], reachability, askFirst: ['cursor'] });
  assert.deepEqual(mixed.askable, ['claude']);
  const inboxOnly = renderNotifyBar(resolveRecipients('is this right?', { ...base, agents: [agent('human'), cursor], managed: {}, reachability }));
  assert.match(visibleText(inboxOnly), /No AI in #general can answer right now/);
  assert.match(inboxOnly, /data-open-room-roster="add"/);
  const paused = renderNotifyBar(resolveRecipients('is this right?', { ...base, runnersPaused: true }));
  assert.match(visibleText(paused), /Agents paused/);
  assert.match(paused, /data-resume-agents="1"/);
  assert.doesNotMatch(paused, /data-insert-mention/);
});

test('Settings show the free space of the disk that holds the hub, or nothing when it is unknown', () => {
  const gb = 1024 ** 3;
  const system = { volumes: [{ labels: ['Session folder'], free_bytes: 5 * gb }, { labels: ['Hub data'], free_bytes: 12 * gb }] };
  assert.match(visibleText(renderDataSettingsTab({ dbStats: { messages: 3 }, system })), /12\.00 GB free on this disk/);
  assert.doesNotMatch(visibleText(renderDataSettingsTab({ dbStats: { messages: 3 }, system: null })), /free on this disk|—/);
});

test('A provider has the same name in the forms, in Settings and in the chat', () => {
  for (const [id, { label }] of [...Object.entries(PROVIDERS), ...Object.entries(CLI_TOOL_SPECS)]) assert.equal(label, PROVIDER_NAMES[id], id);
});

test('A paused AI is called Paused and gets no Wake button', () => {
  const label = (reach) => reachBadgeInfo({ state: 'manual', ...reach }).label;
  assert.equal(label({ agents_paused: true }), 'Paused');
  assert.equal(label({ budget_paused: true }), 'Budget paused');
  assert.equal(label({ circuit_open: true }), 'Wake paused');
  assert.equal(label({}), 'Manual');

  const row = (reach) => renderRosterList([agent('human'), agent('codex', { client: 'codex', status: 'offline' })], {}, 'human', {
    channel: 'general', offlineSectionOpen: true,
    reachability: { agents: [{ id: 'codex', cli_id: 'codex', state: 'manual', ...reach }] },
  });
  assert.match(row({}), /data-wake-agent="codex"/);
  assert.match(row({ agents_paused: true }), />Paused</);
  assert.doesNotMatch(row({ agents_paused: true }), /data-wake-agent/, 'waking it would do nothing until agents are resumed');

  // An agent that runs in its own app is not paused. Only its second agent could not start.
  const menu = (reach) => renderRosterMenu({ agent: agent('codex', { client: 'codex', status: 'offline' }), reach: { id: 'codex', cli_id: 'codex', state: 'manual', external_app: true, ...reach } });
  assert.match(menu({}), /data-wake-agent="codex"[^>]*>(?:<[^>]+>)*Start its CLI as a second agent/);
  assert.doesNotMatch(menu({ agents_paused: true }), /data-wake-agent/);
  assert.equal(label({ external_app: true, auto_wake: false, agents_paused: true }), 'Manual');
  assert.equal(label({ external_app: true, auto_wake: true, agents_paused: true }), 'Paused', 'with its own Auto-Wake on, the pause holds it back');
});
