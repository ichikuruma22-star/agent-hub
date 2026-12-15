import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { setImmediate } from 'node:timers/promises';
import { blindVisibleSql, statusError } from './db.mjs';
import { transcriptPrivacy } from './transcript-privacy.mjs';

const privacyDefaults = { redact: true, anonymise: false, paths: false, emails: false };
const defaults = { timestamps: true, replies: true, system: true, attachments: true, tools: false, usage: false };

function options(sp) {
  for (const key of sp.keys()) {
    if (!['channel', 'workspace_id', 'format', ...Object.keys(defaults), ...Object.keys(privacyDefaults)].includes(key) || sp.getAll(key).length !== 1) {
      throw statusError(400, 'Invalid transcript parameters');
    }
  }
  const includes = { ...defaults, ...privacyDefaults };
  for (const key of Object.keys(includes)) {
    if (!sp.has(key)) continue;
    if (!['0', '1'].includes(sp.get(key))) throw statusError(400, 'Invalid transcript option');
    includes[key] = sp.get(key) === '1';
  }
  return includes;
}

const array = value => Array.isArray(value) ? value : [];
const str = value => typeof value === 'string' ? value : undefined;
function parse(value) {
  try { return JSON.parse(value) ?? {}; } catch { return {}; }
}

// Only deliberately selected, portable fields leave the room. Never spread
// message metadata, tool inputs, private thinking or provider sessions.
function message(row, includes, outputFor) {
  const meta = parse(row.meta_json);
  const record = {
    seq: row.seq, sender: row.sender, type: row.kind, subject: row.subject || undefined,
    body: row.body, provider: str(meta.provider), model: str(meta.model),
    proposal_status: row.proposal_status || undefined,
  };
  if (includes.timestamps) {
    record.timestamp = row.created_at;
    if (row.edited_at) record.edited_at = row.edited_at;
  }
  if (includes.replies && row.reply_to != null) {
    if (row.parent_seq != null) record.reply_to = row.parent_seq;
    else record.reply_unavailable = true;
  }
  if (includes.attachments) {
    record.attachments = array(meta.attachments).filter(Boolean).map(a => ({
      id: str(a.id), filename: str(a.filename) || str(a.name) || 'attachment',
      size: Number.isSafeInteger(a.size) ? a.size : undefined,
    }));
    for (const file of array(parse(row.files_json))) {
      if (str(file)) record.attachments.push({ filename: file });
    }
    if (meta.screenshot) record.screenshot_count = Number.isSafeInteger(meta.screenshot_count) ? meta.screenshot_count : 1;
  }
  if (includes.tools) {
    const timeline = array(meta.timeline).filter(item => item?.type === 'tool');
    record.tools = (timeline.length ? timeline : array(meta.tools)).filter(Boolean).map(t => ({
      name: str(t.name), summary: str(t.summary), status: str(t.status), output: str(t.output),
    }));
    if (outputFor && str(meta.run_id)) {
      const data = outputFor.get(meta.run_id, row.seq, row.channel, row.sender);
      if (data?.output_json) {
        const output = parse(data.output_json);
        record.command_output = array(output.chunks).filter(c => str(c?.text)).map(c => ({
          id: str(c.id), tool: str(c.tool), stream: str(c.stream), text: c.text, timestamp: includes.timestamps ? str(c.at) : undefined,
        }));
        record.output_truncated = Boolean(output.truncated);
      }
    }
  }
  if (includes.usage) {
    const usage = meta.usage_live || {};
    const fields = { input_tokens: usage.inputTokens ?? meta.usage?.input_tokens, output_tokens: usage.outputTokens ?? meta.usage?.output_tokens,
      cached_tokens: usage.cachedTokens, cost_usd: meta.cost_usd ?? usage.costUsd };
    record.usage = Object.fromEntries(Object.entries(fields).filter(([, v]) => Number.isFinite(v)));
  }
  return record;
}

// Keep conversation text verbatim, including code fences and apparent headings.
function block(text) {
  let width = 3;
  for (const match of text.matchAll(/`+/g)) width = Math.max(width, match[0].length + 1);
  const fence = '`'.repeat(width);
  return fence + '\n' + text + '\n' + fence + '\n';
}

// Message kinds and workspace names may be supplied by room clients.
const inline = value => String(value).replace(/[\r\n]+/g, ' ').replace(/[\\`*<>[\]#!|]/g, '\\$&');

function markdownHeader(h) {
  const people = h.participants.map(p => '- @' + p.id + ' (' + p.role + ')').join('\n');
  const enabled = Object.keys(h.includes).filter(k => h.includes[k]).join(', ') || 'none';
  return `# Channel transcript — #${h.channel}

- Workspace: ${inline(h.workspace)}
- Exported: ${h.exported_at}
- Messages: ${h.message_count}
- Participants: ${h.participants.length}
- Options: ${enabled}

## Participants

${people}

## Conversation
`;
}

function markdown(m) {
  const title = ['#' + m.seq, '@' + m.sender, inline(m.type), m.timestamp && inline(m.timestamp)].filter(Boolean).join(' · ');
  let text = '\n### ' + title + '\n\n';
  if (m.reply_to) text += '> Replying to #' + m.reply_to + '\n\n';
  if (m.reply_unavailable) text += '> Replying to an unavailable message\n\n';
  const details = [m.provider, m.model, m.proposal_status, m.edited_at && 'Edited ' + m.edited_at].filter(Boolean);
  if (details.length) text += details.map(inline).join(' · ') + '\n\n';
  if (m.subject) text += '**Subject** ' + inline(m.subject) + '\n\n';
  text += block(m.body);
  for (const a of m.attachments || []) {
    const ref = [a.filename, a.id, a.size != null && a.size + ' bytes'].filter(Boolean);
    text += '\n- **Attachment** ' + ref.map(inline).join(' · ') + '\n';
  }
  if (m.screenshot_count) text += '\nScreenshots: ' + m.screenshot_count + '\n';
  for (const tool of m.tools || []) text += '\nTool\n\n' + block([tool.name, tool.status, tool.summary, tool.output].filter(Boolean).join('\n'));
  for (const c of m.command_output || []) text += '\nCommand output\n\n' + block([c.timestamp, c.tool, c.stream, c.text].filter(Boolean).join('\n'));
  if (m.output_truncated) text += '\nCommand output truncated at source.\n';
  const usage = Object.entries(m.usage || {}).map(([key, value]) => key === 'cost_usd' ? '$' + value + ' USD' : value + ' ' + key.replace('_', ' '));
  if (usage.length) text += '\n**Usage** ' + usage.join(' · ') + '\n';
  return text;
}

function markdownReport(report) {
  const enabled = ['anonymise', 'paths', 'emails'].filter(k => report[k]).join(', ') || 'none';
  const counts = Object.entries(report.categories).map(([name, count]) => '- ' + name + ': ' + count);
  return [
    '', '## Redaction report', '',
    'Policy: ' + report.policy, 'Credential redaction: ' + (report.enabled ? 'on' : 'off'),
    'Additional filters: ' + enabled, 'Replacements: ' + report.replacements, '', ...counts, '',
  ].join('\n');
}

async function* render(header, rows, outputFor, json, privacy) {
  yield json ? JSON.stringify(header).slice(0, -1) + ',"messages":[\n' : markdownHeader(header);
  let count = 0;
  for (const row of rows) {
    const m = privacy.message(message(row, header.includes, outputFor));
    yield json ? (count ? ',\n' : '') + JSON.stringify(m) : markdown(m);
    if (++count % 64 === 0) await setImmediate();
  }
  if (count !== header.message_count) throw new Error('Incomplete transcript');
  yield json ? '\n],"redaction":' + JSON.stringify(privacy.report) + '}\n' : markdownReport(privacy.report);
}

export async function exportTranscript(db, c, headers) {
  const { sp, boundAgent, res } = c;
  const channel = sp.get('channel');
  const format = sp.get('format') ?? 'md';
  const { redact, anonymise, paths, emails, ...includes } = options(sp);
  if (!/^[a-z0-9_-]{1,64}$/.test(channel || '') || channel === 'all' || !['md', 'json', 'preview'].includes(format)) {
    throw statusError(400, 'Choose one channel and a valid transcript format');
  }
  if (includes.tools) c.requireOwner('Only the room owner can export command output');
  if (boundAgent) {
    db.assertAgentAllowed(boundAgent, channel);
    if (!db.isAgentAllowedInChannel(channel, boundAgent)) throw statusError(403, 'Channel access denied');
  }
  // A separate WAL reader keeps edits, replies, deletions and counts consistent
  // without holding a transaction on the connection serving the live room.
  const reader = new DatabaseSync(db.dbPath, { readOnly: true });
  try {
    reader.exec('BEGIN');
    const workspace = reader.prepare('SELECT w.id, w.name FROM channels c JOIN workspaces w ON w.id=c.workspace_id WHERE c.name=?').get(channel);
    if (!workspace || (sp.has('workspace_id') && sp.get('workspace_id') !== workspace.id)) throw statusError(404, 'Channel not found');
    const scoped = boundAgent && !db.isOwnerOrSystemViewer(boundAgent);
    const visible = alias => [
      alias + '.deleted_at IS NULL',
      scoped && `(${alias}.sender = $viewer OR ${blindVisibleSql(alias)})`,
      !includes.system && `${alias}.sender <> 'system' AND ${alias}.kind NOT IN ('system','status')`,
    ].filter(Boolean).join(' AND ');
    const params = { $channel: channel, ...(scoped ? { $viewer: boundAgent } : {}) };
    const where = `m.channel = $channel AND ${visible('m')}`;
    const people = reader.prepare(`SELECT m.sender, count(*) AS n,
        max(CASE WHEN json_valid(m.meta_json) THEN json_extract(m.meta_json, '$.human_teammate') = 1 END) AS teammate
      FROM messages m WHERE ${where} GROUP BY m.sender ORDER BY min(m.seq)`).all(params);
    const header = {
      schema: 'agent-hub/channel-transcript/v1', channel, workspace: workspace.name, workspace_id: workspace.id,
      exported_at: new Date().toISOString(), message_count: people.reduce((n, p) => n + p.n, 0),
      participant_count: people.length,
      participants: people.map(({ sender: id, teammate }) => ({
        id, role: id === 'system' ? 'system' : teammate || db.isOwnerOrSystemViewer(id) ? 'human' : 'agent',
      })),
      includes,
    };
    if (format === 'preview') return { message_count: header.message_count, participant_count: header.participant_count };
    const rows = reader.prepare(`SELECT m.seq,m.sender,m.channel,m.kind,m.subject,m.body,m.meta_json,m.files_json,
      m.created_at,m.edited_at,m.proposal_status,m.reply_to,p.seq AS parent_seq
      FROM messages m LEFT JOIN messages p ON p.seq=m.reply_to AND p.channel=m.channel AND ${visible('p')}
      WHERE ${where} ORDER BY m.seq`);
    const outputFor = includes.tools && reader.prepare("SELECT 1 FROM pragma_table_info('runner_runs') WHERE name='output_json'").get()
      ? reader.prepare('SELECT output_json FROM runner_runs WHERE id=? AND reply_seq=? AND channel=? AND agent_id=?') : null;
    const privacy = transcriptPrivacy({ redact, anonymise, paths, emails }, header.participants);
    privacy.header(header);
    const filename = header.channel === channel && !anonymise ? channel : 'transcript';
    const json = format === 'json';
    const stamp = header.exported_at.replace(/[-:]/g, '').slice(0, 15);
    res.writeHead(200, { ...headers, 'Cache-Control': 'no-store',
      'Content-Type': (json ? 'application/json' : 'text/markdown') + '; charset=utf-8',
      'Content-Disposition': `attachment; filename="agent-hub-${filename}-${stamp}.${format}"`,
    });
    await pipeline(render(header, rows.iterate(params), outputFor, json, privacy), res);
  } catch (err) {
    if (!res.headersSent) throw err;
    res.destroy();
  } finally {
    reader.close();
  }
}
