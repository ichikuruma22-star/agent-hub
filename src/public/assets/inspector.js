// Live MCP Protocol Trace Inspector (strict CSP safe).
import { escHtml } from './markdown.js';
import { agentHueClass, formatTime, plural } from './views.js';

const fmtMs = (ms) => (ms < 1 ? '<1 ms' : ms >= 100 || Number.isInteger(ms) ? `${Math.round(ms)} ms` : `${ms.toFixed(1)} ms`);
const latencyBucket = (ms) => (ms < 50 ? 'trace-latency-fast' : ms < 300 ? 'trace-latency-mid' : 'trace-latency-slow');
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
  const list = (Array.isArray(traces) ? traces : []).map(normalizeTrace);
  if (!list.length) return '<div class="empty-state compact"><p>No calls yet. Every call a connected app makes to Agent Hub shows up here.</p></div>';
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

  const headers = ['Time', 'Agent', 'Transport', 'Tool / Method', 'Latency', 'Status', 'Size'].map((h) => `<th scope="col">${h}</th>`).join('');
  const tableBlock = totalCalls
    ? `<div class="mcp-trace-table-wrap"><table class="mcp-trace-table"><thead><tr>${headers}</tr></thead><tbody>${rowsHtml}</tbody></table></div>`
    : '<div class="empty-state compact"><p>No calls match this filter.</p></div>';
  const summary = totalCalls
    ? `<p class="mono-meta mcp-inspector-summary">${plural(totalCalls, 'call')} · ${escHtml(fmtMs(avgMs))} on average · ${errCount ? `<span class="is-error">${plural(errCount, 'error')}</span>` : 'no errors'}</p>` : '';
  const filtered = Boolean(query) || (activeAgent && activeAgent !== 'all');

  return `<div class="mcp-inspector">
    <div class="mcp-inspector-toolbar">
      <select class="field-select compact" data-trace-agent="1" aria-label="Filter calls by agent">${agentOptions}</select>
      <input type="search" class="field-input compact flex-1" data-trace-query="1" value="${escHtml(query)}" placeholder="Filter by tool, transport or error" aria-label="Filter calls" />
      <button type="button" class="btn-secondary btn-xs" data-trace-clear="1">${filtered ? 'Clear Filter' : 'Clear List'}</button>
    </div>
    ${summary}
    ${tableBlock}
  </div>`;
}
