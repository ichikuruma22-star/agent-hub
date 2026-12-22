// Integrated Worktree Terminal Drawer: strict-CSP ANSI-to-CSS renderer & command history.
import { iconSvg } from './icons.js';
import { escHtml } from './markdown.js';

const TERM_HISTORY_KEY = 'ahub_term_history_v1';
const MAX_HISTORY = 50;
const ANSI_COLORS = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];

export function parseAnsiLocal(raw) {
  const clean = String(raw || '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[A-LN-Za-ln-z]/g, '');
  const tokens = [], re = /\x1b\[([0-9;]*)m/g;
  let last = 0, bold = false, dim = false, fg = '', bg = '', m;
  const cls = () => [bold && 'ansi-bold', dim && 'ansi-dim', fg, bg].filter(Boolean).join(' ');

  while ((m = re.exec(clean)) !== null) {
    if (m.index > last) tokens.push({ text: clean.slice(last, m.index), cls: cls() });
    for (const c of (m[1] || '0').split(';').map((x) => Number(x || 0))) {
      if (c === 0) { bold = false; dim = false; fg = ''; bg = ''; }
      else if (c === 1) bold = true;
      else if (c === 2) dim = true;
      else if (c === 22) { bold = false; dim = false; }
      else if (c === 39) fg = '';
      else if (c === 49) bg = '';
      else if (c >= 30 && c <= 37) fg = `ansi-fg-${ANSI_COLORS[c - 30]}`;
      else if (c >= 90 && c <= 97) fg = `ansi-fg-bright-${ANSI_COLORS[c - 90]}`;
      else if (c >= 40 && c <= 47) bg = `ansi-bg-${ANSI_COLORS[c - 40]}`;
    }
    last = re.lastIndex;
  }
  if (last < clean.length) tokens.push({ text: clean.slice(last), cls: cls() });
  return tokens;
}

const sanitizeAnsiClass = (raw) => String(raw || '').split(/\s+/).filter((c) => /^ansi-[a-z0-9-]+$/i.test(c)).join(' ');

export function renderAnsiChunks(chunks = []) {
  if (!Array.isArray(chunks) || !chunks.length) {
    return '<span class="mono-meta term-drawer-empty">Nothing has run yet. Pick a command above or type one below.</span>';
  }
  return chunks.slice(-300).map((chunk) => {
    const segs = Array.isArray(chunk.segments) && chunk.segments.length ? chunk.segments : parseAnsiLocal(chunk.text || '');
    const inner = segs.map((s) => {
      const cls = sanitizeAnsiClass(s.cls), safe = escHtml(s.text || '');
      return cls ? `<span class="${cls}">${safe}</span>` : safe;
    }).join('');
    return `<span class="term-drawer-chunk ${chunk.stream === 'stderr' ? 'term-stream-stderr' : 'term-stream-stdout'}">${inner}</span>`;
  }).join('');
}

export function loadTerminalHistory(storage) {
  if (typeof storage?.getItem !== 'function') return [];
  try {
    const parsed = JSON.parse(storage.getItem(TERM_HISTORY_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string' && x.trim()).slice(-MAX_HISTORY) : [];
  } catch { return []; }
}

export function pushTerminalHistory(storage, command) {
  const cmd = String(command || '').trim(), list = loadTerminalHistory(storage);
  if (!cmd) return list;
  const next = [...list.filter((c) => c !== cmd), cmd].slice(-MAX_HISTORY);
  try { storage?.setItem?.(TERM_HISTORY_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  return next;
}

const chunksForRun = (run) =>
  !run ? [] : run.cleared || (Array.isArray(run.chunks) && run.chunks.length) ? run.chunks || []
    : Array.isArray(run.segments) && run.segments.length ? [{ stream: 'stdout', segments: run.segments, text: run.output || '' }]
      : typeof run.output === 'string' && run.output.length ? [{ stream: 'stdout', text: run.output }] : [];

export function buildSendOutputPrompt(run, targetAgent = '') {
  if (!run) return '';
  const plain = chunksForRun(run)
    .map((c) => (Array.isArray(c.segments) ? c.segments.map((s) => s.text || '').join('') : String(c.text || '')))
    .join('').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim();
  const tail = plain.length > 3500 ? `...(truncated)\n${plain.slice(-3500)}` : plain;
  const exitInfo = run.exitCode != null ? ` (exit ${run.exitCode})` : '';
  return `${targetAgent ? `@${targetAgent} ` : ''}Command \`${run.command || 'terminal'}\`${exitInfo} output:\n\`\`\`text\n${tail || (run.cleared ? '(output cleared)' : '(no output)')}\n\`\`\`\n`;
}

export function renderTerminalDrawer({ cwd = '', branch = '', presets = [], runs = [], activeRunId = null, activeAgent = '' } = {}) {
  const activeRun = (runs || []).find((r) => r.id === activeRunId) || (runs || [])[0] || null;
  const isRunning = activeRun?.status === 'running';
  const chunks = chunksForRun(activeRun);
  const stopped = activeRun?.status === 'killed' || activeRun?.status === 'stopped';
  const exitLabel = stopped ? 'stopped' : activeRun?.status === 'timed_out' ? 'timed out' : `exit ${activeRun?.exitCode ?? 0}`;
  const exitBadge = isRunning ? '<span class="tag-pill st-working">running</span>' : activeRun
    ? `<span class="tag-pill ${Number(activeRun.exitCode) === 0 && !stopped && activeRun.status !== 'timed_out' ? 'st-active' : 'sev-high'}">${exitLabel}</span>` : '';
  const presetsHtml = (presets || []).slice(0, 6).map((p) => {
    const label = escHtml(p.label || p.id);
    return `<button type="button" class="term-preset-chip" data-term-preset="${escHtml(p.command)}" data-term-label="${label}" title="${escHtml(p.command)}">${label}</button>`;
  }).join('');
  const runsSelectHtml = runs?.length > 1
    ? `<select class="field-select compact term-run-select" data-term-select-run="1" aria-label="Recent terminal runs">${runs.slice(0, 15).map((r) =>
      `<option value="${escHtml(r.id)}"${r.id === activeRun?.id ? ' selected' : ''}>${escHtml(`${r.label || r.command || r.id} (${r.status === 'running' ? 'running' : `exit ${r.exitCode ?? 0}`})`)}</option>`).join('')}</select>` : '';

  return `<div class="term-drawer-inner">
    <div class="term-drawer-head">
      <div class="term-drawer-title">${iconSvg('terminal')}<strong>Terminal</strong>${branch ? `<span class="tag-pill mono-meta">${escHtml(branch)}</span>` : ''}${cwd ? `<span class="mono-meta term-cwd" title="${escHtml(cwd)}">${escHtml(cwd)}</span>` : ''}${exitBadge}</div>
      <div class="term-drawer-actions">
        ${runsSelectHtml}
        ${activeRun ? `<button type="button" class="btn-secondary btn-xs" data-term-send-agent="1" title="Insert recent terminal output into composer">${iconSvg('send')}<span>${escHtml(activeAgent ? `Send to @${activeAgent}` : 'Send to chat')}</span></button>` : ''}
        ${isRunning ? `<button type="button" class="btn-danger btn-xs" data-term-stop="${escHtml(activeRun.id)}">${iconSvg('stop')}<span>Stop</span></button>` : ''}
        ${activeRun ? '<button type="button" class="btn-secondary btn-xs" data-term-clear="1">Clear</button>' : ''}
        <button type="button" class="ghost-icon-btn" data-term-close="1" title="Close terminal (Ctrl+J)" aria-label="Close terminal drawer">${iconSvg('close')}</button>
      </div>
    </div>
    ${presetsHtml ? `<div class="term-preset-row" role="group" aria-label="Common commands">${presetsHtml}</div>` : ''}
    <pre class="term-drawer-output" id="termDrawerOutput" data-term-output="1" role="log" aria-live="polite">${activeRun && !chunks.length ? `<span class="mono-meta term-drawer-empty">${activeRun.cleared ? 'Cleared.' : isRunning ? 'No output yet.' : 'No output.'}</span>` : renderAnsiChunks(chunks)}</pre>
    <form class="term-drawer-form" data-term-form="1" autocomplete="off">
      <span class="term-prompt-sigil mono-meta" aria-hidden="true">$</span>
      <input id="termCmdInput" type="text" class="field-input compact mono-input flex-1" name="command" placeholder="Type a command (↑/↓ for earlier ones)" aria-label="Terminal command" />
      <button type="submit" class="btn-primary btn-xs">Run</button>
    </form>
  </div>`;
}
