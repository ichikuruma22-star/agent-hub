// Live MCP Protocol Trace Inspector & Attention Inbox Strip (strict CSP safe).
import { iconSvg } from './icons.js';
import { escHtml } from './markdown.js';
import { agentHueClass, formatTime } from './views.js';

const fmtMs = (ms) => (ms >= 100 ? `${Math.round(ms)} ms` : `${ms.toFixed(1)} ms`);
const latencyBucket = (ms) => (ms < 50 ? 'trace-latency-fast' : ms < 300 ? 'trace-latency-mid' : 'trace-latency-slow');
const asList = (a, b) => (Array.isArray(a) ? a : Array.isArray(b) ? b : []);
const shortSnippet = (text, max = 56) => {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
const formatPayloadBytes = (bytes) => {
  const n = Number(bytes);
  return !Number.isFinite(n) || n < 0 ? '—' : n < 1024 ? `${Math.round(n)} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`;
};

function normalizeTrace(raw) {
  const t = raw && typeof raw === 'object' ? raw : {};
  const method = String(t.method || ''), tool = String(t.tool || t.tool_name || '');
  const latency = Number(t.latency_ms ?? t.duration_ms ?? t.ms ?? 0);
  return {
    at: t.at || t.timestamp || t.ts || t.created_at || '',
    agent: String(t.agent || t.agent_id || 'anonymous'),
    transport: String(t.transport || 'http').toLowerCase() || 'http',
    method, tool,
    label: tool ? `${tool}${method && method !== 'tools/call' ? ` (${method})` : ''}` : method || 'mcp',
    latencyMs: Number.isFinite(latency) && latency >= 0 ? latency : 0,
    isError: t.ok === false || t.status === 'error' || t.status === 'err' || Boolean(t.error),
    errorText: typeof t.error === 'string' ? t.error : t.error?.message || '',
    bytes: t.bytes ?? t.payload_bytes ?? t.size_bytes ?? null,
  };
}

export function renderMcpInspector(traces = [], filter = { query: '', agent: 'all' }) {
  const list = asList(traces).map(normalizeTrace);
  const activeAgent = String(filter?.agent || 'all'), activeLower = activeAgent.toLowerCase();
  const query = String(filter?.query || '').trim(), qLower = query.toLowerCase();
  const agents = [...new Set(list.map((t) => t.agent).filter(Boolean))].sort((a, b) => a.localeCompare(b));

  const ordered = list
    .filter((t) => (activeAgent === 'all' || !activeAgent || t.agent.toLowerCase() === activeLower) &&
      (!qLower || `${t.agent} ${t.transport} ${t.method} ${t.tool} ${t.isError ? 'err error' : 'ok'} ${t.errorText}`.toLowerCase().includes(qLower)))
    .map((item, idx) => ({ item, idx, ms: Date.parse(item.at || '') || 0 }))
    .sort((a, b) => (b.ms !== a.ms ? b.ms - a.ms : b.idx - a.idx))
    .map((x) => x.item);

  const totalCalls = ordered.length;
  const errCount = ordered.filter((t) => t.isError).length;
  const avgMs = totalCalls ? ordered.reduce((sum, t) => sum + t.latencyMs, 0) / totalCalls : 0;
  const agentOptions = [
    `<option value="all"${activeAgent === 'all' ? ' selected' : ''}>All agents (${agents.length})</option>`,
    ...agents.map((id) => `<option value="${escHtml(id)}"${activeLower === id.toLowerCase() ? ' selected' : ''}>@${escHtml(id)}</option>`),
  ].join('');

  const rowsHtml = ordered.slice(0, 200).map((t) => {
    const title = t.isError ? t.errorText || 'Error response' : 'Success';
    const err = t.isError && t.errorText ? `<span class="trace-err-detail" title="${escHtml(t.errorText)}">${escHtml(t.errorText.slice(0, 80))}</span>` : '';
    return `<tr class="mcp-trace-row${t.isError ? ' is-error' : ''}">` +
      `<td class="mono-meta trace-col-time">${escHtml(formatTime(t.at) || '—')}</td>` +
      `<td class="trace-col-agent"><span class="trace-agent-pill ${agentHueClass(t.agent)}">@${escHtml(t.agent)}</span></td>` +
      `<td class="trace-col-transport"><span class="tag-pill trace-transport trace-transport-${escHtml(t.transport)}">${escHtml(t.transport)}</span></td>` +
      `<td class="trace-col-method"><code class="trace-method">${escHtml(t.label)}</code>${err}</td>` +
      `<td class="trace-col-latency"><span class="trace-latency-pill ${latencyBucket(t.latencyMs)}">${escHtml(fmtMs(t.latencyMs))}</span></td>` +
      `<td class="trace-col-status"><span class="tag-pill ${t.isError ? 'trace-status-err' : 'trace-status-ok'}" title="${escHtml(title)}">${t.isError ? 'err' : 'ok'}</span></td>` +
      `<td class="mono-meta trace-col-bytes">${escHtml(formatPayloadBytes(t.bytes))}</td></tr>`;
  }).join('');

  const headers = ['Time', 'Agent', 'Transport', 'Tool / Method', 'Latency', 'Status', 'Bytes'].map((h) => `<th scope="col">${h}</th>`).join('');
  const tableBlock = totalCalls
    ? `<div class="mcp-trace-table-wrap"><table class="mcp-trace-table"><thead><tr>${headers}</tr></thead><tbody>${rowsHtml}</tbody></table></div>`
    : `<div class="empty-state compact"><p>${list.length ? 'No MCP traces match your current filter.' : 'No live MCP or A2A calls recorded yet. Connected apps over stdio, HTTP, or A2A stream here in real time.'}</p></div>`;
  const metrics = [['Total calls', totalCalls, ''], ['Avg latency', escHtml(fmtMs(avgMs)), ''], ['Errors', errCount, errCount > 0 ? ' is-error' : '']]
    .map(([l, v, c]) => `<div class="mcp-metric${c}"><span class="mcp-metric-label">${l}</span><strong class="mcp-metric-value">${v}</strong></div>`).join('');

  return `<div class="mcp-inspector">
    <div class="mcp-inspector-summary">${metrics}</div>
    <div class="mcp-inspector-toolbar">
      <select class="field-select compact" data-trace-agent="1" aria-label="Filter traces by agent">${agentOptions}</select>
      <input type="search" class="field-input compact flex-1" data-trace-query="1" value="${escHtml(query)}" placeholder="Filter tool, method, transport, error…" aria-label="Filter MCP traces" />
      <button type="button" class="btn-secondary btn-xs" data-trace-clear="1" title="Clear filters or traces">Clear</button>
    </div>
    ${tableBlock}
  </div>`;
}

export function renderAttentionStrip(attention, { expanded = false } = {}) {
  const count = Number(attention?.count || 0);
  if (!attention || !(count > 0)) return '';

  const items = [];
  const add = (cls, kind, attrs, title, textHtml) => items.push(
    `<button type="button" class="attention-item attention-${cls}" ${attrs} title="${escHtml(title)}">` +
    `<span class="att-dot" aria-hidden="true"></span><span class="attention-kind">${kind}</span>` +
    `<span class="attention-item-text">${textHtml}</span></button>`,
  );
  const jump = (x) => `data-jump-seq="${Number(x.seq)}" data-jump-ch="${escHtml(x.channel || '')}"`;

  for (const p of asList(attention.proposals)) if (p?.seq != null) {
    const who = p.sender || 'agent', snip = shortSnippet(p.subject || p.body, 40);
    add('proposal', 'Proposal', jump(p), `Review proposal #${Number(p.seq)} from @${who}`, `#${Number(p.seq)} @${escHtml(who)}${snip ? ` · ${escHtml(snip)}` : ''}`);
  }
  for (const ap of asList(attention.approvals, attention.runner_approvals)) if (ap) {
    add('approval', 'Approval', `data-open-board="1" data-board-jump-approval="${escHtml(ap.id || '')}"`,
      'Open Command Board to decide approval', `@${escHtml(ap.agent_id || ap.agent || 'agent')} · ${escHtml(ap.tool_name || 'action')}`);
  }
  for (const m of asList(attention.unread_mentions, attention.mentions)) if (m?.seq != null) {
    const snip = shortSnippet(m.subject || m.body, 36);
    add('mention', 'Mention', jump(m), `Jump to mention #${Number(m.seq)}`, `@${escHtml(m.sender || 'agent')} #${Number(m.seq)}${snip ? ` · ${escHtml(snip)}` : ''}`);
  }
  for (const a of asList(attention.pending_acks)) if (a?.seq != null) {
    add('ack', 'Ack', jump(a), `Acknowledge #${Number(a.seq)}`, `#${Number(a.seq)} @${escHtml(a.sender || 'agent')}`);
  }
  for (const c of asList(attention.blocked_claims)) if (c) {
    add('blocked', 'Blocked', `data-open-claims="1" data-scope-key="${escHtml(c.scope_key || '')}"`,
      `Open Scopes view to unblock ${c.target || c.scope_key || 'scope'}`,
      `${escHtml(shortSnippet(c.target || c.scope_key, 36))}${c.owner ? ` (@${escHtml(c.owner)})` : ''}`);
  }

  const visible = items.slice(0, 3), overflow = Math.max(0, items.length - visible.length);
  const overflowBtn = overflow > 0
    ? `<button type="button" class="attention-item attention-more" data-attention-toggle="1" aria-expanded="${expanded}" aria-controls="attentionPopover">+${overflow} more</button>` : '';
  const fallback = !visible.length
    ? `<button type="button" class="attention-item attention-approval" data-open-board="1"><span class="attention-item-text">Review ${count} pending ${count === 1 ? 'item' : 'items'}</span></button>` : '';
  const popover = overflow > 0 && expanded
    ? `<div id="attentionPopover" class="attention-popover" role="region" aria-label="All attention items">` +
      `<div class="attention-popover-head"><span class="mono-meta">All ${items.length} attention items</span>` +
      `<button type="button" class="ghost-icon-btn attention-popover-close" data-attention-toggle="1" aria-label="Collapse attention popover">${iconSvg('close')}</button></div>` +
      `<div class="attention-popover-list">${items.join('')}</div></div>` : '';

  return `<div class="attention-strip${expanded && overflow > 0 ? ' is-expanded' : ''}" role="region" aria-label="Attention inbox">
    <div class="attention-bar-row">
      <div class="attention-head"><span class="attention-icon">${iconSvg('bell')}</span><strong class="attention-title">Attention</strong><span class="attention-count-pill">${count}</span></div>
      <div class="attention-items">${visible.join('')}${fallback}</div>
      <div class="attention-bar-actions">${overflowBtn}<button type="button" class="btn-ghost-xs attention-read-btn" data-attention-mark-read="1" title="Mark unread attention items read">${iconSvg('check')}<span>Mark all read</span></button></div>
    </div>
    ${popover}
  </div>`;
}
