// Zero-dependency XSS-safe Markdown renderer for Agent Hub messages (strict CSP safe).
import { mentionPattern } from './mentions.js';

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

const anchor = (href, text) => `<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`;
const RE_HR = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const RE_HEAD = /^(#{1,3})\s+(.+)$/;
const RE_BQ = /^\s*>\s?/;
const RE_UL = /^\s*[-*]\s+/;
const RE_OL = /^\s*\d+\.\s+/;
const RE_TBL_SEP = /^\s*\|?[\s:-]+\|[\s|:-]*$/;
const BLOCK_STARTS = [RE_HR, RE_HEAD, RE_UL, RE_OL, RE_BQ];

// Strip trailing sentence punctuation from bare URLs while preserving balanced parens (O(n), ReDoS-free).
function splitBareUrlTrailing(raw) {
  let end = raw.length, surplus = null;
  while (end > 8) {
    const ch = raw[end - 1];
    if ('.,;:!?'.includes(ch)) { end--; continue; }
    if (ch !== ')') break;
    if (surplus === null) {
      surplus = 0;
      for (let i = 0; i < end; i++) surplus += raw[i] === ')' ? 1 : raw[i] === '(' ? -1 : 0;
    }
    if (surplus <= 0) break;
    surplus--;
    end--;
  }
  return { url: raw.slice(0, end), trail: raw.slice(end) };
}

// Linear-time O(n) Markdown link scanner for [label](https://...) with balanced parens.
function replaceMarkdownLinks(input, holdLink) {
  let out = '', pos = 0;
  while (pos < input.length) {
    const open = input.indexOf('[', pos);
    const close = open < 0 ? -1 : input.indexOf(']', open + 1);
    if (close < 0) return out + input.slice(pos);
    const label = input.slice(open + 1, close), after = close + 1;
    const scheme = label && input[after] === '('
      ? (input.startsWith('https://', after + 1) ? 8 : input.startsWith('http://', after + 1) ? 7 : 0) : 0;
    let urlEnd = -1;
    for (let j = after + 1 + scheme, depth = 0; scheme && j < input.length; j++) {
      const ch = input[j];
      if (' \t\n\r\f'.includes(ch)) break;
      if (ch === '(') depth++;
      else if (ch === ')') { if (!depth) { urlEnd = j; break; } depth--; }
    }
    if (urlEnd <= after + 1 + scheme) { out += input.slice(pos, after); pos = after; continue; }
    out += input.slice(pos, open) + holdLink(anchor(input.slice(after + 1, urlEnd), label));
    pos = urlEnd + 1;
  }
  return out;
}

function formatInline(raw, agentSet) {
  return String(raw ?? '').split(/(`[^`\n]+`)/g).map((seg, idx) => {
    if (idx % 2 === 1) return `<code>${escHtml(seg.slice(1, -1))}</code>`;
    const holders = [];
    const holdLink = (html) => `\x00LNK${holders.push(html) - 1}\x00`;
    const out = replaceMarkdownLinks(escHtml(seg), holdLink)
      .replace(/(^|[\s(])(https?:\/\/[^\s<]+)/g, (_m, lead, rawUrl) => {
        const { url, trail } = splitBareUrlTrailing(rawUrl);
        return !url || url === 'http://' || url === 'https://'
          ? `${lead}${rawUrl}` : `${lead}${holdLink(anchor(url, url))}${trail}`;
      })
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
      .replace(/(^|[\s(])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
      .replace(mentionPattern(), (match, id, qualifier) => {
        const qualified = qualifier && /[a-z]/i.test(qualifier);
        if (!agentSet.has((qualified ? qualifier : id).toLowerCase())) return match;
        const start = match.lastIndexOf('@');
        const end = qualifier && !qualified ? start + 1 + id.length : match.length;
        return `${match.slice(0, start)}<span class="mention-tag">${match.slice(start, end)}</span>${match.slice(end)}`;
      })
      .replace(/(^|[\s(])#(\d{1,7})\b/g, '$1<button type="button" class="seq-ref-btn" data-jump-seq="$2">#$2</button>');
    return holders.length ? out.replace(/\x00LNK(\d+)\x00/g, (_m, i) => holders[Number(i)] || '') : out;
  }).join('');
}

function renderTable(lines, agents) {
  const row = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const headers = row(lines[0]);
  const thead = `<thead><tr>${headers.map((h) => `<th>${formatInline(h, agents)}</th>`).join('')}</tr></thead>`;
  const tbody = lines.slice(2).map(row)
    .map((r) => `<tr>${headers.map((_, i) => `<td>${formatInline(r[i] || '', agents)}</td>`).join('')}</tr>`).join('');
  return `<div class="md-table-wrap"><table class="md-table">${thead}<tbody>${tbody}</tbody></table></div>`;
}

function renderBlocks(text, agents) {
  const lines = text.replace(/\r\n/g, '\n').split('\n'), html = [];
  let i = 0;
  const take = (pred) => { const buf = []; while (i < lines.length && pred(lines[i])) buf.push(lines[i++]); return buf; };

  while (i < lines.length) {
    const line = lines[i], h = RE_HEAD.exec(line);
    if (!line.trim()) { i++; }
    else if (RE_HR.test(line)) { html.push('<hr class="md-hr" />'); i++; }
    else if (h) { const lvl = Math.min(4, h[1].length + 1); html.push(`<h${lvl}>${formatInline(h[2], agents)}</h${lvl}>`); i++; }
    else if (line.includes('|') && i + 1 < lines.length && RE_TBL_SEP.test(lines[i + 1])) {
      html.push(renderTable([lines[i++], lines[i++], ...take((l) => l.includes('|') && l.trim())], agents));
    } else if (RE_BQ.test(line)) {
      html.push(`<blockquote>${take((l) => RE_BQ.test(l)).map((l) => formatInline(l.replace(RE_BQ, ''), agents)).join('<br />')}</blockquote>`);
    } else if (RE_UL.test(line)) {
      let hasTask = false;
      const items = take((l) => RE_UL.test(l)).map((l) => {
        const body = l.replace(RE_UL, ''), task = /^\[( |x|X)\]\s+(.*)$/.exec(body);
        if (!task) return `<li>${formatInline(body, agents)}</li>`;
        hasTask = true;
        const done = task[1].toLowerCase() === 'x';
        return `<li class="md-task${done ? ' is-done' : ''}"><span class="md-check" aria-hidden="true">${done ? '✓' : ''}</span><span class="md-task-text">${formatInline(task[2], agents)}</span></li>`;
      });
      html.push(`<ul${hasTask ? ' class="md-task-list"' : ''}>${items.join('')}</ul>`);
    } else if (RE_OL.test(line)) {
      html.push(`<ol>${take((l) => RE_OL.test(l)).map((l) => `<li>${formatInline(l.replace(RE_OL, ''), agents)}</li>`).join('')}</ol>`);
    } else {
      const p = take((l) => l.trim() && !BLOCK_STARTS.some((re) => re.test(l)));
      html.push(`<p>${p.map((l) => formatInline(l, agents)).join('<br />')}</p>`);
    }
  }
  return html.join('');
}

const renderCodeBlock = (lang, code) =>
  `<div class="code-block-wrap"><div class="code-block-head"><span>${escHtml((lang || 'text').trim())}</span>` +
  `<button type="button" class="msg-act-btn" data-copy-code="true">Copy</button></div>` +
  `<pre><code>${escHtml(String(code || '').replace(/\n$/, ''))}</code></pre></div>`;

export function renderMarkdown(rawText, knownAgents = []) {
  const agentSet = new Set(['all', 'everyone', 'team', ...knownAgents.map((a) => String(a).toLowerCase())]);
  const parts = String(rawText ?? '').split(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g), out = [];
  for (let i = 0; i < parts.length; i += 3) {
    const prose = parts[i];
    if (prose) {
      const open = i + 2 >= parts.length ? /(?:^|\n)```([a-zA-Z0-9_+-]*)\n?([\s\S]*)$/.exec(prose) : null;
      if (open) {
        if (open.index > 0) out.push(renderBlocks(prose.slice(0, open.index), agentSet));
        out.push(renderCodeBlock(open[1], open[2]));
      } else out.push(renderBlocks(prose, agentSet));
    }
    if (i + 2 < parts.length) out.push(renderCodeBlock(parts[i + 1], parts[i + 2]));
  }
  return out.join('');
}
