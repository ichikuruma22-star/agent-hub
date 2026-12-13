// Swarm Radar 2.0 — live interactive SVG collaboration graph, node/edge inspector,
// mobile topology cards, and mention/handoff swimlane.
// Zero external dependencies, strict CSP compliant (CSS classes and delegated events only).
import { escHtml } from './markdown.js';
import { agentHueClass, formatRelativeTime, formatTime, presence, statusText } from './views.js';
import { isActiveClaim } from './ux.js';

const G = { w: 880, h: 404, cx: 440, cy: 202, rx: 310, ry: 132, r: 22, hubR: 56, haloR: 65 };
const STATUS_ALIAS = { running: 'working', awaiting_approval: 'working', busy: 'working', waiting: 'listening' };
const STATUS_RANK = { working: 0, listening: 1, online: 2, idle: 3, offline: 4 };
const EXTRA_STATUSES = new Set(['model_unavailable', 'budget_paused', 'auth_paused', 'disabled']);
const SIGNAL_KINDS = new Set(['handoff', 'proposal', 'decision', 'alert']);
const KIND_MARKER = { proposal: 'radarArrowProposal', handoff: 'radarArrowHandoff', alert: 'radarArrowAlert' };
const MARKER_DEFS = [['radarArrow', ''], ['radarArrowHandoff', ' marker-handoff'], ['radarArrowProposal', ' marker-proposal'], ['radarArrowAlert', ' marker-alert']];
const BACKDROP_RINGS = [['outer', G.rx, G.ry], ['mid', 224, 102], ['inner', 136, 74]];
const HOVER_SEL = '.radar-svg [data-radar-agent], .radar-svg [data-arc-from]';
const INTERACTIVE_SEL = '[data-radar-agent], [data-radar-mobile-agent], [data-arc-from], .radar-lock-item[data-filter-agent]';

const BOUND_HANDLERS = new WeakMap();
const RENDER_SNAPSHOTS = new Map();
let nextRenderId = 1;

const low = (v, fb = '') => String(v || fb).toLowerCase();
const arr = (v) => (Array.isArray(v) ? v : []);
const fc = (n) => Number(n).toFixed(1);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clipText = (s, max) => (String(s).length > max ? `${String(s).slice(0, max - 1)}…` : String(s));
const qAll = (root, sel, fn) => root?.querySelectorAll?.(sel).forEach(fn);
const pushMap = (map, k, v) => (map.has(k) ? map.get(k) : map.set(k, []).get(k)).push(v);

function svgEl(tag, attrs = {}, inner = null) {
  let out = `<${tag}`;
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null && v !== false) out += ` ${k}="${escHtml(String(v))}"`;
  }
  return inner === null ? `${out} />` : `${out}>${inner}</${tag}>`;
}

const svgCircle = (cls, cx, cy, r) => svgEl('circle', { class: cls, cx: fc(cx), cy: fc(cy), r });
const svgText = (cls, x, y, text) => svgEl('text', { class: cls, x: fc(x), y: fc(y), 'text-anchor': 'middle' }, text);
const btn = (cls, attrs, label) => svgEl('button', { type: 'button', class: cls, ...attrs }, label);
const chip = (txt) => `<code class="scope-path-chip">${escHtml(txt)}</code>`;
const statusPill = (cls, st) => `<span class="${cls} node-${escHtml(st)}"><span class="radar-dot node-${escHtml(st)}" aria-hidden="true"></span><span>${escHtml(statusText(st))}</span></span>`;
const agentHeaderHtml = (n, p, grpCls, subCls) =>
  `<span class="${p}-avatar ${n.hue}" aria-hidden="true">${escHtml(n.glyph)}</span>` +
  `<div class="${p}-${grpCls}"><div class="${p}-name">${escHtml(n.displayName)}</div>` +
  `<div class="${p}-${subCls} mono-meta">@${escHtml(n.id)}${n.metaSummary ? escHtml(` · ${n.metaSummary}`) : ''}</div></div>` +
  statusPill(`${p}-status`, n.status);
const popoverShell = (ident, body, actions) =>
  `<div class="radar-popover-head"><div class="radar-popover-ident">${ident}</div>` +
  `${btn('ghost-icon-btn radar-popover-close', { 'data-radar-action': 'close-popover', 'aria-label': 'Close inspector' }, '&times;')}</div>` +
  `<div class="radar-popover-body">${body}</div><div class="radar-popover-actions">${actions}</div>`;

function saveRenderSnapshot(snapshot) {
  const id = String(nextRenderId++);
  RENDER_SNAPSHOTS.set(id, snapshot);
  if (RENDER_SNAPSHOTS.size > 32) RENDER_SNAPSHOTS.delete(RENDER_SNAPSHOTS.keys().next().value);
  return id;
}
const getRenderSnapshot = (c) => {
  const id = (c?.querySelector?.('[data-radar-render-id]') || c)?.dataset?.radarRenderId;
  return id ? RENDER_SNAPSHOTS.get(id) || null : null;
};
const normalizeNodeStatus = (agent, entry) => {
  const raw = low(presence(agent, entry));
  const norm = STATUS_ALIAS[raw] || raw;
  return norm in STATUS_RANK || EXTRA_STATUSES.has(norm) ? norm : 'offline';
};
const nodeGlyph = (agent) => {
  const id = String(agent?.id || '?').trim();
  const parts = id.split(/[-_\s]+/).filter(Boolean);
  return (parts.length >= 2 ? parts[0][0] + parts[1][0] : id.slice(0, 2)).toUpperCase();
};

function collectRecentMessages(state) {
  const bySeq = new Map();
  for (const m of [...arr(state?.boardMessages), ...arr(state?.messages)]) {
    if (m && !m.deleted_at && m.seq != null) bySeq.set(Number(m.seq), m);
  }
  return [...bySeq.values()].sort((a, b) => Number(a.seq) - Number(b.seq));
}

function extractTargets(msg) {
  const sender = low(msg?.sender);
  const out = new Set();
  for (const id of [...arr(msg?.to), ...arr(msg?.mentions), ...arr(msg?.delivered_to).map((d) => d?.agent)]) {
    const norm = String(id || '').trim().toLowerCase();
    if (norm && norm !== '*' && norm !== 'all' && norm !== sender) out.add(norm);
  }
  return [...out];
}

function parseClaimPaths(c) {
  if (Array.isArray(c?.paths)) return c.paths.filter(Boolean);
  if (typeof c?.paths_json !== 'string' || !c.paths_json.trim()) return [];
  try { return arr(JSON.parse(c.paths_json)).filter(Boolean); } catch { return []; }
}

function formatInlinePreview(rawText, maxLen = 136) {
  const collapsed = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!collapsed) return '(no text)';
  let clipped = collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1).trimEnd()}…` : collapsed;
  if (((clipped.match(/`/g) || []).length) % 2 === 1) {
    const idx = clipped.lastIndexOf('`');
    clipped = clipped.slice(0, idx) + clipped.slice(idx + 1);
  }
  return clipped.split(/(`[^`]+`)/g).map((seg, idx) =>
    idx % 2 === 1
      ? `<code class="radar-inline-code">${escHtml(seg.slice(1, -1))}</code>`
      : escHtml(seg).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>'),
  ).join('');
}

function renderNodePopoverInner(node) {
  const leasesHtml = node.locks.length
    ? `<div class="radar-popover-leases">${node.locks.slice(0, 6).map((cl) => {
        const paths = parseClaimPaths(cl);
        const mode = low(cl.mode, 'exclusive') === 'shared' ? 'shared' : 'exclusive';
        const fb = cl.file_path || cl.scope_key;
        const chips = paths.length
          ? paths.slice(0, 4).map(chip).join('') + (paths.length > 4 ? `<span class="mono-meta">+${paths.length - 4} more</span>` : '')
          : fb ? chip(fb) : '';
        return `<div class="radar-popover-lease-row"><div class="radar-popover-lease-target"><span class="tag-pill scope-mode-${mode}">${mode}</span>` +
          `<span>${escHtml(cl.target || cl.scope_key || 'Scoped lease')}</span></div>${chips ? `<div class="radar-popover-lease-paths">${chips}</div>` : ''}</div>`;
      }).join('')}</div>`
    : `<div class="radar-popover-leases mono-meta">No active glob leases</div>`;
  const stats = [[node.handoffCount, 'recent handoff'], [node.edgeCount, 'active arc'], [node.locks.length, 'active lock']]
    .map(([n, label]) => `<span class="radar-popover-stat"><strong>${n}</strong> ${n === 1 ? label : `${label}s`}</span>`).join('');
  return popoverShell(
    agentHeaderHtml(node, 'radar-popover', 'title-group', 'handle'),
    `<div class="radar-popover-focus">${formatInlinePreview(node.focus || 'No active focus reported', 160)}</div><div class="radar-popover-stats">${stats}</div>${leasesHtml}`,
    btn('btn-primary btn-xs', { 'data-radar-action': 'mention', 'data-radar-target': node.id, 'data-insert-mention': node.id }, '@mention in chat') +
      btn('btn-secondary btn-xs', { 'data-radar-action': 'inspect', 'data-radar-target': node.id, 'data-inspect-agent': node.id }, 'Inspect Runner') +
      btn('btn-secondary btn-xs', { 'data-radar-action': 'clear-filter' }, 'Clear filter'),
  );
}

function renderEdgePopoverInner(edge) {
  const seq = Number(edge.latestSeq);
  const [fromEsc, toEsc, kindEsc] = [escHtml(edge.from), escHtml(edge.to), escHtml(edge.kind)];
  const rel = edge.createdAt ? ` · ${formatRelativeTime(edge.createdAt)}` : '';
  return popoverShell(
    `<div class="radar-popover-title-group"><div class="radar-popover-name">` +
      `<span class="swimlane-agent-btn ${agentHueClass(edge.from)}">@${fromEsc}</span><span class="swimlane-arrow" aria-hidden="true">→</span>` +
      `<span class="swimlane-agent-btn ${agentHueClass(edge.to)}">@${toEsc}</span></div>` +
      `<div class="radar-popover-handle mono-meta">#${seq} · ${escHtml(edge.channel ? `#${edge.channel}` : '#general')}${escHtml(rel)}</div></div>` +
      `<span class="tag-pill tag-kind-${kindEsc}">${kindEsc}</span>`,
    `<div class="radar-popover-stats"><span class="radar-popover-stat"><strong>${edge.count}</strong> ${edge.count === 1 ? 'recent signal' : 'recent signals'}</span>` +
      `<span class="radar-popover-stat">Latest <strong>#${seq}</strong></span></div>` +
      `<div class="radar-popover-preview">${formatInlinePreview(edge.latestPreview, 180)}</div>`,
    btn('btn-primary btn-xs', { 'data-jump-seq': seq, 'data-jump-ch': edge.channel || '' }, `Jump to #${seq}`) +
      btn('btn-secondary btn-xs', { 'data-radar-action': 'select-agent', 'data-radar-target': edge.from }, `Inspect @${fromEsc}`) +
      btn('btn-secondary btn-xs', { 'data-radar-action': 'select-agent', 'data-radar-target': edge.to }, `Inspect @${toEsc}`),
  );
}

function renderRadarSvg(nodes, edges, nodeMap, latestEdgeSeq, activeFilter, hubShort, hubSub) {
  const markers = MARKER_DEFS.map(([id, extra]) =>
    svgEl('marker', { id, viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' },
      svgEl('path', { class: `radar-marker-path${extra}`, d: 'M 0 1 L 10 5 L 0 9 z' })),
  ).join('');
  const backdrop = BACKDROP_RINGS.map(([name, rx, ry]) => svgEl('ellipse', { class: `radar-ring radar-ring-${name}`, cx: G.cx, cy: G.cy, rx, ry })).join('') +
    svgEl('line', { class: 'radar-axis', x1: 76, y1: G.cy, x2: 804, y2: G.cy }) +
    svgEl('line', { class: 'radar-axis', x1: G.cx, y1: 22, x2: G.cx, y2: 382 });
  const spokes = nodes.map((n) => svgEl('line', {
    class: `radar-spoke ${STATUS_RANK[n.status] <= 2 ? 'spoke-active' : 'spoke-idle'}${activeFilter !== 'all' && activeFilter !== n.idLower ? ' is-dimmed' : ''}`,
    x1: G.cx, y1: G.cy, x2: fc(n.x), y2: fc(n.y), 'data-spoke-agent': n.id,
  })).join('');
  const arcs = edges.map((e) => {
    const [src, dst] = [nodeMap.get(e.from), nodeMap.get(e.to)];
    if (!src || !dst) return '';
    const [dx, dy] = [dst.x - src.x, dst.y - src.y];
    const dist = Math.hypot(dx, dy) || 1;
    const [ux, uy] = [dx / dist, dy / dist];
    const [x1, y1, x2, y2] = [src.x + ux * (G.r + 5), src.y + uy * (G.r + 5), dst.x - ux * (G.r + 9), dst.y - uy * (G.r + 9)];
    const bow = Math.min(64, Math.max(24, dist * 0.18));
    const d = `M ${fc(x1)} ${fc(y1)} Q ${fc((x1 + x2) / 2 - uy * bow)} ${fc((y1 + y2) / 2 + ux * bow)} ${fc(x2)} ${fc(y2)}`;
    const isRecent = latestEdgeSeq - e.latestSeq <= 6;
    const isFlow = isRecent || e.kind === 'handoff';
    const matches = activeFilter === 'all' || e.from === activeFilter || e.to === activeFilter;
    const title = `@${e.from} → @${e.to} · #${e.latestSeq} (${e.kind}${e.count > 1 ? `, ${e.count}x` : ''})`;
    return svgEl('g', {
      class: `radar-arc-group ${agentHueClass(e.from)} arc-kind-${e.kind}${isRecent ? ' is-recent' : ''}${matches ? '' : ' is-dimmed'}`,
      'data-arc-key': e.key, 'data-arc-from': e.from, 'data-arc-to': e.to, 'data-arc-seq': e.latestSeq, 'data-arc-ch': e.channel,
      role: 'button', tabindex: 0, 'aria-label': title,
    }, svgEl('path', { class: 'radar-arc-hit', d }) + (isFlow ? svgEl('path', { class: 'radar-arc-track', d }) : '') +
      svgEl('path', { class: `radar-arc${isFlow ? ' radar-edge-flow' : ''}`, d, 'marker-end': `url(#${KIND_MARKER[e.kind] || 'radarArrow'})` }) +
      svgEl('title', {}, escHtml(title)));
  }).join('');
  const nodesSvg = nodes.map((n) => {
    const isSelected = activeFilter === n.idLower;
    const isDimmed = activeFilter !== 'all' && !isSelected;
    const labelY = n.y >= G.cy ? n.y + G.r + 22 : n.y - G.r - 30;
    const lc = n.locks.length;
    const w = lc >= 10 ? 58 : 52;
    const [lx, ly] = [Math.cos(n.angle) < -0.2 ? n.x - G.r - 10 - w : n.x + G.r + 10, Math.sin(n.angle) < -0.7 ? n.y - 19 : n.y + 10];
    const lockBadge = lc
      ? svgEl('g', { class: 'radar-lock-badge', 'aria-label': `${lc} active scope ${lc === 1 ? 'lock' : 'locks'}` },
          svgEl('rect', { class: 'radar-lock-pill', x: fc(lx), y: fc(ly), width: w, height: 17, rx: '8.5' }) +
          svgText('radar-lock-text', lx + w / 2, ly + 12, escHtml(plural(lc, 'lock'))))
      : '';
    const aria = `@${n.id} (${statusText(n.status)}${lc ? `, ${lc} scope locks` : ''})`;
    return svgEl('g', {
      class: `radar-node ${n.hue} node-${n.status}${isSelected ? ' is-selected' : ''}${isDimmed ? ' is-dimmed' : ''}`,
      'data-radar-agent': n.id, role: 'button', tabindex: 0, 'aria-pressed': String(isSelected), 'aria-label': aria,
    }, svgCircle('radar-node-halo', n.x, n.y, 29) + svgCircle('radar-node-core', n.x, n.y, G.r) +
      svgText('radar-node-glyph', n.x, n.y + 4, escHtml(n.glyph)) + svgCircle('radar-node-dot', n.x + 15, n.y + 15, '4.5') +
      svgText('radar-node-label', n.x, labelY, `@${escHtml(n.id)}`) + svgText('radar-node-sub', n.x, labelY + 15, escHtml(n.subLabel)) +
      lockBadge + svgEl('title', {}, escHtml(aria)));
  }).join('');
  const hub = svgCircle('radar-hub-halo', G.cx, G.cy, G.haloR) + svgCircle('radar-hub-core', G.cx, G.cy, G.hubR) +
    svgText('radar-hub-title', G.cx, G.cy - 5, escHtml(hubShort)) + svgText('radar-hub-sub', G.cx, G.cy + 13, escHtml(hubSub));
  return svgEl('svg', { class: 'radar-svg', viewBox: `0 0 ${G.w} ${G.h}`, role: 'img', 'aria-label': 'Swarm Radar live collaboration graph' },
    svgEl('defs', {}, markers) + svgEl('g', { class: 'radar-backdrop', 'aria-hidden': 'true' }, backdrop) +
    svgEl('g', { class: 'radar-spokes' }, spokes) + svgEl('g', { class: 'radar-arcs' }, arcs) +
    svgEl('g', { class: 'radar-hub-node' }, hub) + svgEl('g', { class: 'radar-nodes' }, nodesSvg));
}

function renderMobileCards(nodes, edgesByAgent, activeFilter, hubTitle, hubSub) {
  if (!nodes.length) return '';
  const cards = nodes.map((n) => {
    const isSelected = activeFilter === n.idLower;
    const isDimmed = activeFilter !== 'all' && !isSelected;
    const agentEdges = (edgesByAgent.get(n.idLower) || []).slice(-3).reverse();
    const lockPills = n.locks.length
      ? `<div class="radar-mobile-locks"><span class="radar-mobile-lock-badge">${plural(n.locks.length, 'lock')}</span>` +
        n.locks.slice(0, 2).map((cl) => chip(parseClaimPaths(cl)[0] || cl.target || cl.scope_key || 'lease')).join('') + `</div>`
      : '';
    const flowsHtml = agentEdges.length
      ? `<div class="radar-mobile-flows">${agentEdges.map((e) => {
          const out = e.from === n.idLower;
          return `<span class="radar-mobile-arrow kind-${escHtml(e.kind)}">${out ? '→' : '←'} @${escHtml(out ? e.to : e.from)} <span class="mono-meta">${escHtml(e.kind)}${e.count > 1 ? ` ×${e.count}` : ''}</span></span>`;
        }).join('')}</div>`
      : '';
    return `<div class="radar-mobile-card ${n.hue} node-${escHtml(n.status)}${isSelected ? ' is-selected' : ''}${isDimmed ? ' is-dimmed' : ''}" ` +
      `data-radar-mobile-agent="${escHtml(n.id)}" role="button" tabindex="0" aria-pressed="${isSelected}">` +
      `<div class="radar-mobile-card-head">${agentHeaderHtml(n, 'radar-mobile', 'ident', 'meta')}</div>${lockPills}${flowsHtml}</div>`;
  }).join('');
  return `<div class="radar-mobile-cards" role="list" aria-label="Connected agents topology">` +
    `<div class="radar-mobile-hub-bar"><span class="radar-mobile-hub-title">${escHtml(hubTitle)}</span><span class="mono-meta">${escHtml(hubSub)}</span></div>${cards}</div>`;
}

function renderLocksStrip(activeClaims) {
  if (!activeClaims.length) return '';
  const items = activeClaims.slice(0, 8).map((c) => {
    const paths = parseClaimPaths(c);
    const targetLabel = String(c.target || c.scope_key || '').trim();
    const pathText = paths.length ? `${paths.slice(0, 2).join(', ')}${paths.length > 2 ? ` +${paths.length - 2}` : ''}` : '';
    const summary = targetLabel && pathText ? `${targetLabel} · ${pathText}` : targetLabel || pathText || 'active lock';
    return `<span class="radar-lock-item ${agentHueClass(c.owner)}" data-filter-agent="${escHtml(c.owner)}" role="button" tabindex="0" ` +
      `title="${escHtml(c.scope_key || c.target || summary)}"><strong>@${escHtml(c.owner)}</strong><span>${escHtml(summary)}</span></span>`;
  }).join('');
  return `<div class="radar-locks-strip" role="region" aria-label="Active scope locks"><span class="radar-strip-label">Active locks</span><div class="radar-locks-list">${items}</div></div>`;
}

function renderSwimlaneRows(latestSwimlane, activeFilter) {
  if (!latestSwimlane.length) {
    return `<div class="empty-state compact"><p>No recent cross-agent mentions, handoffs, or proposals yet. Mention an <code>@agent</code> in any channel to light up the radar.</p></div>`;
  }
  return latestSwimlane.map(({ msg: m, sender, targets, kind }) => {
    const hue = agentHueClass(sender);
    const matches = activeFilter === 'all' || sender === activeFilter || targets.includes(activeFilter);
    const seq = Number(m.seq);
    const targetHtml = targets.length
      ? `<span class="swimlane-arrow" aria-hidden="true">→</span><span class="swimlane-targets">` +
        targets.map((t) => btn(`swimlane-agent-btn ${agentHueClass(t)}`, { 'data-filter-agent': t }, `@${escHtml(t)}`)).join(' ') + `</span>`
      : '';
    const proposalBadge = kind === 'proposal' && m.proposal_status
      ? `<span class="tag-pill proposal-pill proposal-pill-${escHtml(m.proposal_status)}">${escHtml(String(m.proposal_status).replace(/_/g, ' '))}</span>`
      : '';
    return `<article class="swimlane-row ${hue} kind-${escHtml(kind)}${matches ? '' : ' hidden'}" data-swimlane-agents="${escHtml([sender, ...targets].join(','))}">` +
      `<div class="swimlane-row-left">` +
      btn('tag-pill clickable swimlane-seq', { 'data-jump-seq': seq, 'data-jump-ch': m.channel || '', title: `Jump to #${seq}` }, `#${seq}`) +
      btn(`swimlane-agent-btn ${hue}`, { 'data-filter-agent': sender }, `@${escHtml(sender)}`) +
      `${targetHtml}<span class="tag-pill tag-kind-${escHtml(kind)}">${escHtml(kind)}</span>${proposalBadge}</div>` +
      `<div class="swimlane-preview">${formatInlinePreview(m.subject || m.body || '', 136)}</div>` +
      `<div class="swimlane-time mono-meta" title="${escHtml(formatTime(m.created_at))}">${escHtml(formatRelativeTime(m.created_at))}</div></article>`;
  }).join('');
}

/** Render the interactive Swarm Radar 2.0 SVG graph, inspector popover, mobile cards, locks strip, and swimlane. */
export function renderSwarmGraph(state = {}) {
  const managed = state.managed || {};
  const defaultHuman = low(state.publicConfig?.defaultHuman, 'human');
  const hubTitle = String(state.publicConfig?.hubName || 'Agent Hub');
  const activeFilter = low(state.radarFilterAgent, 'all');
  const activeClaims = arr(state.claims).filter(isActiveClaim);

  const claimsByOwner = new Map();
  for (const cl of activeClaims) if (low(cl.owner)) pushMap(claimsByOwner, low(cl.owner), cl);

  const visible = arr(state.agents)
    .filter((a) => a?.id && a.id !== 'system' && !a.metadata?.removed_at && !a.metadata?.retired_at)
    .map((a) => ({ a, id: String(a.id), idLower: low(a.id), m: managed[String(a.id)] || null, status: normalizeNodeStatus(a, managed[String(a.id)] || null) }))
    .sort((a, b) => (STATUS_RANK[a.status] ?? 5) - (STATUS_RANK[b.status] ?? 5) ||
      (a.idLower === defaultHuman ? -1 : b.idLower === defaultHuman ? 1 : a.idLower.localeCompare(b.idLower)))
    .slice(0, 12);

  const nodeMap = new Map();
  const nodes = visible.map(({ a, id, idLower, m, status }, idx) => {
    const angle = visible.length === 1 ? -Math.PI / 2 : -Math.PI / 2 + (2 * Math.PI * idx) / visible.length;
    const placed = {
      id, idLower, status, x: G.cx + Math.cos(angle) * G.rx, y: G.cy + Math.sin(angle) * G.ry, angle,
      displayName: String(a.display_name || a.name || id).trim() || id,
      glyph: nodeGlyph(a), hue: agentHueClass(id),
      subLabel: clipText(a.client || a.model || statusText(status), 18),
      focus: String(a.focus || m?.state?.focus || m?.state?.activity?.[0]?.summary || a.role || '').trim(),
      metaSummary: [...new Set([a.client, a.model].map((s) => String(s || '').trim()).filter(Boolean))].join(' · '),
      locks: claimsByOwner.get(idLower) || [], handoffCount: 0, edgeCount: 0,
    };
    nodeMap.set(idLower, placed);
    return placed;
  });

  const [edgeMap, handoffCounts, swimlaneItems] = [new Map(), new Map(), []];
  for (const m of collectRecentMessages(state).slice(-48)) {
    const [sender, kind, targets] = [low(m.sender), low(m.kind, 'chat'), extractTargets(m)];
    if (kind === 'handoff') {
      for (const p of [sender, ...targets]) if (p) handoffCounts.set(p, (handoffCounts.get(p) || 0) + 1);
    }
    if (SIGNAL_KINDS.has(kind) || targets.length > 0 || Boolean(m.ack_required)) swimlaneItems.push({ msg: m, sender, targets, kind });
    if (!nodeMap.has(sender)) continue;
    const [preview, seq] = [(m.subject || m.body || '').replace(/\s+/g, ' ').trim(), Number(m.seq)];
    for (const target of targets) {
      if (!nodeMap.has(target)) continue;
      const key = `${sender}->${target}`;
      const cur = edgeMap.get(key) || { key, from: sender, to: target, count: 0, latestSeq: -1, channel: '', kind, createdAt: '', latestPreview: '' };
      cur.count += 1;
      if (seq >= cur.latestSeq) Object.assign(cur, { latestSeq: seq, channel: m.channel || cur.channel, kind, createdAt: m.created_at || cur.createdAt, latestPreview: preview || cur.latestPreview });
      edgeMap.set(key, cur);
    }
  }

  const edges = [...edgeMap.values()].sort((a, b) => a.latestSeq - b.latestSeq).slice(-24);
  const latestEdgeSeq = edges.length ? edges[edges.length - 1].latestSeq : 0;
  const [edgesByAgent, edgeSnapshotMap] = [new Map(), new Map()];
  for (const e of edges) {
    edgeSnapshotMap.set(e.key, e);
    pushMap(edgesByAgent, e.from, e);
    pushMap(edgesByAgent, e.to, e);
  }
  for (const n of nodes) {
    n.handoffCount = handoffCounts.get(n.idLower) || 0;
    n.edgeCount = (edgesByAgent.get(n.idLower) || []).length;
  }

  const renderId = saveRenderSnapshot({ nodes: nodeMap, edges: edgeSnapshotMap });
  const hubSub = `${nodes.filter((n) => STATUS_RANK[n.status] <= 2).length} active · ${plural(activeClaims.length, 'lock')}`;
  const selectedSnap = activeFilter !== 'all' ? nodeMap.get(activeFilter) || null : null;
  const latestSwimlane = swimlaneItems.slice(-20).reverse();
  const legendHtml = Object.keys(STATUS_RANK).map((st) => `<span class="radar-legend-item"><span class="radar-dot node-${st}"></span>${st}</span>`).join('');
  const filterChips = [
    btn(`pill-filter radar-filter-chip${activeFilter === 'all' ? ' active' : ''}`, { 'data-filter-agent': 'all' }, 'All agents'),
    ...nodes.map((n) => btn(`pill-filter radar-filter-chip ${n.hue}${activeFilter === n.idLower ? ' active' : ''}`, { 'data-filter-agent': n.id }, `@${escHtml(n.id)}`)),
  ].join('');
  const popoverHtml = selectedSnap
    ? `<aside class="radar-popover ${selectedSnap.hue}" data-radar-popover data-popover-type="node" data-popover-key="${escHtml(selectedSnap.idLower)}" ` +
      `role="region" aria-label="Agent inspector for @${escHtml(selectedSnap.id)}">${renderNodePopoverInner(selectedSnap)}</aside>`
    : `<aside class="radar-popover hidden" data-radar-popover role="region" aria-label="Swarm inspector" aria-hidden="true"></aside>`;
  const emptyStateHtml = !nodes.length
    ? `<div class="radar-empty-cta" role="status"><p class="radar-empty-copy">Connect Claude Code, Codex, Gemini CLI, or Cursor to watch live wakeups, directed @mention arcs, and exclusive scope locks.</p>` +
      `${btn('btn-primary btn-sm', { 'data-radar-action': 'connect' }, 'Connect Apps')}</div>`
    : '';

  return `<div class="radar-shell" data-radar-root="1" data-radar-render-id="${renderId}" data-radar-active-filter="${escHtml(activeFilter)}">` +
    `<div class="radar-header"><p class="radar-subtitle mono-meta">Live agent presence, directed @mention &amp; handoff arcs, and exclusive scope locks.</p>` +
    `<div class="radar-legend" aria-label="Presence legend">${legendHtml}</div></div>` +
    `<div class="radar-canvas-card"><div class="radar-stage">` +
    `${renderRadarSvg(nodes, edges, nodeMap, latestEdgeSeq, activeFilter, clipText(hubTitle, 14), hubSub)}` +
    `${renderMobileCards(nodes, edgesByAgent, activeFilter, hubTitle, hubSub)}${emptyStateHtml}${popoverHtml}</div>${renderLocksStrip(activeClaims)}</div>` +
    `<section class="radar-swimlane" aria-label="Handoff and mention swimlane"><div class="radar-swimlane-head">` +
    `<h3>Handoff &amp; Mention Swimlane <span class="mono-meta">${latestSwimlane.length}</span></h3>` +
    `<div class="radar-filter-bar" role="group" aria-label="Filter radar by agent">${filterChips}</div></div>` +
    `<div class="swimlane-list">${renderSwimlaneRows(latestSwimlane, activeFilter)}</div></section></div>`;
}

const getCurrentFilter = (c) => low(c?.querySelector?.('[data-radar-root]')?.dataset?.radarActiveFilter, 'all');
const arcKeyOf = (el) => low(el?.dataset?.arcKey || `${el?.dataset?.arcFrom || ''}->${el?.dataset?.arcTo || ''}`);
const isPopoverOpen = (pop) => Boolean(pop && !pop.classList.contains('hidden'));

function updatePopover(container, opts) {
  const pop = container?.querySelector?.('[data-radar-popover]');
  qAll(container, '[data-arc-from].is-selected', (arc) => arc.classList.remove('is-selected'));
  if (!pop) return;
  for (const cls of [...(pop.classList || [])]) if (cls.startsWith('hue-')) pop.classList.remove(cls);
  pop.classList.toggle('hidden', !opts);
  pop.setAttribute('aria-hidden', String(!opts));
  pop.innerHTML = opts ? opts.html : '';
  if (!opts) {
    pop.removeAttribute('data-popover-type');
    pop.removeAttribute('data-popover-key');
    return;
  }
  opts.selectedArc?.classList.add('is-selected');
  pop.classList.add(opts.hue);
  pop.setAttribute('aria-label', opts.label);
  Object.assign(pop.dataset, { popoverType: opts.type, popoverKey: opts.key });
}

function openPopover(container, type, target) {
  if (type === 'node') {
    const idLower = low(target);
    if (!idLower || idLower === 'all') return updatePopover(container, null);
    const node = getRenderSnapshot(container)?.nodes?.get(idLower) || {
      id: target, idLower, displayName: target, glyph: nodeGlyph({ id: target }),
      hue: agentHueClass(target), status: 'offline', focus: '', metaSummary: '', locks: [], handoffCount: 0, edgeCount: 0,
    };
    return updatePopover(container, { type, key: idLower, hue: node.hue, label: `Agent inspector for @${node.id}`, html: renderNodePopoverInner(node) });
  }
  if (!target) return;
  const [from, to, key] = [low(target.dataset.arcFrom), low(target.dataset.arcTo), arcKeyOf(target)];
  const edge = getRenderSnapshot(container)?.edges?.get(key) || {
    key, from, to, count: 1, latestSeq: Number(target.dataset.arcSeq || 0),
    channel: target.dataset.arcCh || '', kind: 'chat', createdAt: '', latestPreview: '',
  };
  updatePopover(container, {
    type: 'edge', key, hue: agentHueClass(edge.from), label: `Edge inspector for @${edge.from} to @${edge.to}`,
    html: renderEdgePopoverInner(edge), selectedArc: target,
  });
}

function applyLocalAgentFilter(container, agentId) {
  const norm = low(agentId, 'all');
  const root = container.querySelector('[data-radar-root]');
  if (root) root.dataset.radarActiveFilter = norm;
  const on = norm !== 'all';
  qAll(container, '[data-filter-agent]', (el) => el.classList.toggle('active', low(el.dataset.filterAgent) === norm));
  qAll(container, '[data-radar-agent], [data-radar-mobile-agent]', (el) => {
    const val = low(el.dataset.radarAgent || el.dataset.radarMobileAgent);
    const sel = on && val === norm;
    el.classList.toggle('is-selected', sel);
    el.classList.toggle('is-dimmed', on && val !== norm);
    el.setAttribute('aria-pressed', String(sel));
  });
  qAll(container, '[data-spoke-agent]', (el) => el.classList.toggle('is-dimmed', on && low(el.dataset.spokeAgent) !== norm));
  qAll(container, '[data-arc-from]', (el) => {
    el.classList.remove('is-selected');
    el.classList.toggle('is-dimmed', on && low(el.dataset.arcFrom) !== norm && low(el.dataset.arcTo) !== norm);
  });
  qAll(container, '[data-swimlane-agents]', (el) => el.classList.toggle('hidden', on && !low(el.dataset.swimlaneAgents).split(',').includes(norm)));
}

function setHoverFocus(container, targetEl) {
  const svg = container?.querySelector?.('.radar-svg');
  if (!svg) return;
  const [isNode, isArc] = [Boolean(targetEl?.dataset?.radarAgent), Boolean(targetEl?.dataset?.arcFrom)];
  if (!targetEl || !svg.contains(targetEl) || (!isNode && !isArc)) {
    svg.classList.remove('has-radar-hover');
    return qAll(svg, '.radar-highlighted, .radar-dimmed', (el) => el.classList.remove('radar-highlighted', 'radar-dimmed'));
  }
  svg.classList.add('has-radar-hover');
  const mark = (el, on) => {
    el.classList.toggle('radar-highlighted', on);
    el.classList.toggle('radar-dimmed', !on);
  };
  const [targetAgent, targetArcKey] = [isNode ? low(targetEl.dataset.radarAgent) : '', isArc ? arcKeyOf(targetEl) : ''];
  const peers = new Set(isNode ? [targetAgent] : [low(targetEl.dataset.arcFrom), low(targetEl.dataset.arcTo)]);
  qAll(svg, '[data-arc-from]', (arc) => {
    const [from, to] = [low(arc.dataset.arcFrom), low(arc.dataset.arcTo)];
    const match = isNode ? from === targetAgent || to === targetAgent : arcKeyOf(arc) === targetArcKey;
    if (isNode && match) {
      peers.add(from);
      peers.add(to);
    }
    mark(arc, match);
  });
  qAll(svg, '[data-radar-agent], [data-spoke-agent]', (el) => mark(el, peers.has(low(el.dataset.radarAgent || el.dataset.spokeAgent))));
}

/** Bind click, hover, and keyboard events on a rendered Swarm Radar container via delegation. */
export function bindSwarmGraphEvents(container, { onSelectAgent, onJumpSeq, onMentionAgent, onInspectAgent, onConnect } = {}) {
  if (!container || typeof container.addEventListener !== 'function') return () => {};
  BOUND_HANDLERS.get(container)?.();

  let currentHoverEl = null;
  const findIn = (el, sel) => {
    const match = el?.closest?.(sel);
    return match && container.contains(match) ? match : null;
  };
  const setHover = (next) => {
    if (next === currentHoverEl) return;
    currentHoverEl = next;
    setHoverFocus(container, next);
  };
  const emitJump = (seqVal, ch = '') => {
    const seq = Number(seqVal);
    if (Number.isFinite(seq) && seq > 0 && typeof onJumpSeq === 'function') onJumpSeq(seq, ch);
  };
  const applyFilter = (next, source, verifyInSnap = false) => {
    const isAll = low(next) === 'all';
    applyLocalAgentFilter(container, next);
    if (isAll) updatePopover(container, null);
    else if (!verifyInSnap || !getRenderSnapshot(container) || getRenderSnapshot(container).nodes.has(low(next))) openPopover(container, 'node', next);
    if (typeof onSelectAgent === 'function') onSelectAgent(isAll ? null : next, { source });
  };
  const ACTIONS = {
    connect: () => (typeof onConnect === 'function' ? onConnect() : typeof document !== 'undefined' && document.getElementById('connectAppsBtn')?.click?.()),
    'close-popover': () => updatePopover(container, null),
    'clear-filter': () => applyFilter('all', 'popover'),
    mention: (a) => a && typeof onMentionAgent === 'function' && onMentionAgent(a),
    inspect: (a) => a && typeof onInspectAgent === 'function' && onInspectAgent(a),
    'select-agent': (a) => a && applyFilter(a, 'popover'),
  };
  const handleActivate = (target) => {
    const actionEl = findIn(target, '[data-radar-action]');
    if (actionEl) return ACTIONS[actionEl.dataset.radarAction]?.(String(actionEl.dataset.radarTarget || ''));
    const jumpEl = findIn(target, '[data-jump-seq]');
    if (jumpEl) return emitJump(jumpEl.dataset.jumpSeq, jumpEl.dataset.jumpCh || '');
    const arcEl = findIn(target, '[data-arc-from]');
    if (arcEl) {
      const pop = container.querySelector('[data-radar-popover]');
      const same = isPopoverOpen(pop) && pop.dataset.popoverType === 'edge' && pop.dataset.popoverKey === arcKeyOf(arcEl);
      return same ? updatePopover(container, null) : openPopover(container, 'edge', arcEl);
    }
    const filterEl = findIn(target, '[data-filter-agent]');
    if (filterEl) {
      const agent = String(filterEl.dataset.filterAgent || 'all');
      return applyFilter(low(agent) !== 'all' && getCurrentFilter(container) === low(agent) ? 'all' : agent, 'filter', true);
    }
    const nodeEl = findIn(target, '[data-radar-agent], [data-radar-mobile-agent]');
    if (nodeEl) {
      const agent = String(nodeEl.dataset.radarAgent || nodeEl.dataset.radarMobileAgent || '');
      if (agent) applyFilter(nodeEl.classList.contains('is-selected') || getCurrentFilter(container) === low(agent) ? 'all' : agent, 'node');
    }
  };

  const listeners = [
    ['click', (e) => handleActivate(e.target)],
    ['dblclick', (e) => { const a = findIn(e.target, '[data-arc-from]'); if (a) emitJump(a.dataset.arcSeq, a.dataset.arcCh || ''); }],
    ['mouseover', (e) => setHover(findIn(e.target, HOVER_SEL))],
    ['mouseout', (e) => currentHoverEl && setHover(findIn(e.relatedTarget, HOVER_SEL))],
    ['mouseleave', () => setHover(null)],
    ['focusin', (e) => { const item = findIn(e.target, HOVER_SEL); if (item) setHover(item); }],
    ['focusout', (e) => setHover(findIn(e.relatedTarget, HOVER_SEL))],
    ['keydown', (e) => {
      if (e.key === 'Escape') {
        if (!isPopoverOpen(container.querySelector('[data-radar-popover]'))) return;
        e.preventDefault();
        return updatePopover(container, null);
      }
      if ((e.key !== 'Enter' && e.key !== ' ') || e.target?.tagName === 'BUTTON') return;
      const el = findIn(e.target, INTERACTIVE_SEL);
      if (el) {
        e.preventDefault();
        handleActivate(el);
      }
    }],
  ];

  for (const [ev, fn] of listeners) container.addEventListener(ev, fn);
  const cleanup = () => {
    for (const [ev, fn] of listeners) container.removeEventListener(ev, fn);
    setHoverFocus(container, null);
    BOUND_HANDLERS.delete(container);
  };
  BOUND_HANDLERS.set(container, cleanup);
  return cleanup;
}
