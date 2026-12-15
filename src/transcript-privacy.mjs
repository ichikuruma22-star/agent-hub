import { createHmac, randomBytes } from 'node:crypto';

// Patterns select the sensitive span only. Keep labels and punctuation useful
// for reading configuration snippets. Bound searches on arbitrary chat text.
const credentials = [
  ['private_key', /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----|$)/g],
  ['private', /<private>[\s\S]*?(?:<\/private>|$)/gi],
  ['hub_token', /(?<![a-zA-Z0-9])(?:ahub_(?:ag_)?|ahinv_)[a-f0-9]{24,}/gi],
  ['api_key', /(?<![a-zA-Z0-9])(?:sk-[\w-]{16,}|sk-ant-[\w-]{8,}|AIza[\w-]{30,}|xai-[\w-]{20,}|[rs]k_(?:live|test)_[A-Za-z0-9]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16})/g],
  ['token', /(?<![a-zA-Z0-9])(?:gh[pousr]_|github_pat_|glpat-|npm_|pypi-|hf_|xox[baprs]-)[\w-]{16,}/g],
  ['api_key', /\bSG\.[\w-]{16,}\.[\w-]{32,}/g],
  ['token', /\b(?:ya29\.[\w.-]{20,}|[0-9]{7,12}:[\w-]{32,})/g],
  ['jwt', /\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]+/g],
  ['authorization', /\b(?:bearer|basic)[ \t]+([\w.+/~=-]{8,})/gi],
  ['authorization', /\b(?:authorization|x-api-key)["']?[ \t]*[:=][ \t]*["']?(?!bearer\b|basic\b)([\w.+/~=-]{8,})/gi],
  ['url_password', /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^/\s:@]{1,256}:([^/\s@]+)@/gi],
  ['password', /\b(?:sshpass\s+-p|curl\s+-u\s+[^\s:]+:)\s*["']?([^\s"']+)/gi],
  ['cookie', /\b(?:cookie|set-cookie)[ \t]*:[ \t]*([^\r\n]+)/gi],
];

// Also match "client_secret": "..." in structured data and --token VALUE.
// A fixed prefix limit prevents pathological scans of long identifiers.
const assignments = /\b(?:[\w-]{1,80}[_-])?(password|passwd|passphrase|pwd|(?:api|access|private|secret|auth|encryption)[ _-]?key|(?:client[ _-]?)?secret|(?:access[ _-]?|refresh[ _-]?|auth[ _-]?|session[ _-]?)?token|sessionid|accountkey|recovery[ _-]?code|license[ _-]?key|signature)["']?\s*[:=]\s*|--(password|passwd|token|api-?key|secret|client-secret|access-key|secret-key)[ \t]+/gi;
const valuePattern = /"((?:[^"\\\r\n]|\\.)*)"?|'([^'\r\n]*)'?|\x60([^\x60\r\n]*)\x60?|([^\s"',;&\x60<>(){}[\]]+)/y;
const email = /(?<![\w.+%-])[\w.+%-]{1,128}@[a-z0-9.-]{1,253}\.[a-z]{2,63}\b/gi;
const localPath = /(?:^|[\s("'=\x60:])((?:[a-z]:[\\/]|\\\\[^\\\s]+\\|~\/|\/(?:Users|home|root|private|tmp|var|etc|opt|usr|Volumes|mnt|srv|Applications|Library)\/)[^\s"'\x60<>|,;)\]]+)/gi;

// Inspect JSON escapes without reserializing the original text. Map each
// decoded character back to its source so untouched bytes stay untouched.
function decoded(text) {
  let view = '', offset = 0;
  const positions = [];
  for (const match of text.matchAll(/\\(?:u[\da-fA-F]{4}|["\\/])/g)) {
    view += text.slice(offset, match.index);
    for (; offset < match.index; offset++) positions.push(offset);
    positions.push(offset);
    view += JSON.parse('"' + match[0] + '"');
    offset += match[0].length;
  }
  if (!offset) return null;
  view += text.slice(offset);
  for (; offset <= text.length; offset++) positions.push(offset);
  return { view, positions };
}

function credentialSpans(text, add) {
  for (const [type, pattern] of credentials) {
    for (const m of text.matchAll(pattern)) {
      const secret = m[1] ?? m[0];
      add(m.index + m[0].lastIndexOf(secret), secret.length, type);
    }
  }
  for (const m of text.matchAll(assignments)) {
    valuePattern.lastIndex = m.index + m[0].length;
    const v = valuePattern.exec(text);
    if (!v) continue;
    const secret = v[1] ?? v[2] ?? v[3] ?? v[4];
    if (v[4] && /^(?:bearer|basic)$/i.test(secret) && /^\s+\S/.test(text.slice(valuePattern.lastIndex))) continue;
    if (!secret || /^(?:true|false|null|undefined|\*+|\$\w+)$/i.test(secret)) continue;
    const name = m[1] || m[2];
    const type = /pass|pwd/i.test(name) ? 'password' : /key/i.test(name) ? 'api_key' : /token/i.test(name) ? 'token' : 'secret';
    add(v.index + (v[4] == null ? 1 : 0), secret.length, type);
  }
}

export function transcriptPrivacy(options, participants) {
  const { redact, anonymise, paths, emails } = options;
  const key = randomBytes(32);
  const aliases = new Map(participants.map(({ id }, i) => [id, 'participant-' + (i + 1)]));
  const report = {
    enabled: redact, policy: 'agent-hub/redaction/v1', anonymise, paths, emails,
    replacements: 0, categories: {},
  };

  function replacement(type, value, alias) {
    report.replacements++;
    report.categories[type] = (report.categories[type] || 0) + 1;
    if (type === 'participant') return '@' + alias;
    const digest = createHmac('sha256', key).update(value).digest('hex').slice(0, 8);
    return '[REDACTED:' + type.toUpperCase() + ':' + digest + ']';
  }

  function scan(text, add) {
    if (redact) {
      credentialSpans(text, add);
    }
    if (emails) for (const m of text.matchAll(email)) add(m.index, m[0].length, 'email');
    if (paths) for (const m of text.matchAll(localPath)) {
      const start = m.index + m[0].length - m[1].length;
      const quote = text[start - 1];
      let end = start + m[1].length;
      if (/^["'\x60]$/.test(quote)) {
        const close = text.slice(end, end + 4096).search(/["'\x60\r\n]/);
        if (close >= 0 && text[end + close] === quote) end += close;
      }
      add(start, end - start, 'path');
    }
    if (anonymise) {
      for (const m of text.matchAll(/(?<![\w.+%-])@([\w-]+)/g)) {
        const alias = aliases.get(m[1].toLowerCase());
        if (alias) add(m.index, m[0].length, 'participant', alias);
      }
    }
  }

  function spans(text) {
    const hits = [];
    let positions;
    // JSON strings inside tool output can themselves contain serialized JSON.
    for (let depth = 0; depth <= 3; depth++) {
      scan(text, (start, length, type, alias) => hits.push({
        start: positions ? positions[start] : start,
        end: positions ? positions[start + length] : start + length,
        type, alias,
      }));
      if (!text.includes('\\') || depth === 3) break;
      const next = decoded(text);
      if (!next) break;
      positions = positions ? next.positions.map(i => positions[i]) : next.positions;
      text = next.view;
    }
    // Resolve overlaps before emitting anything, including nested credentials.
    const merged = [];
    for (const hit of hits.sort((a, b) => a.start - b.start || b.end - a.end)) {
      const prev = merged.at(-1);
      if (prev && prev.end > hit.start) prev.end = Math.max(prev.end, hit.end);
      else merged.push(hit);
    }
    return merged;
  }

  // Scan command text as a stream, then distribute replacements back into
  // the original chunks so no prefix or suffix survives a chunk boundary.
  function clean(parts) {
    if (!redact && !anonymise && !emails && !paths) return parts;
    const text = parts.join('');
    const hits = spans(text);
    if (!hits.length) return parts;
    let offset = 0, index = 0;
    return parts.map(part => {
      const end = offset + part.length;
      let out = '', cursor = offset;
      while (index < hits.length && hits[index].start < end) {
        const hit = hits[index];
        if (hit.start >= offset) {
          out += text.slice(cursor, hit.start) + replacement(hit.type, text.slice(hit.start, hit.end), hit.alias);
        }
        cursor = hit.end;
        if (cursor > end) break;
        index++;
      }
      offset = end;
      return out + text.slice(cursor, end);
    });
  }

  function sanitize(obj) {
    for (const [field, value] of Object.entries(obj)) {
      if (typeof value === 'string') obj[field] = clean([value])[0];
      else if (value && typeof value === 'object') sanitize(value);
    }
  }

  function participant(id) {
    return anonymise ? replacement('participant', id, aliases.get(id)).slice(1) : clean([id])[0];
  }

  return {
    report,
    header(h) {
      for (const field of ['channel', 'workspace', 'workspace_id']) h[field] = clean([h[field]])[0];
      for (const p of h.participants) p.id = participant(p.id);
    },
    message(m) {
      const { sender, command_output, ...fields } = m;
      sanitize(fields);
      if (command_output) {
        // A tool's stdout and stderr can arrive interleaved with other calls.
        const streams = new Map();
        for (const [i, c] of command_output.entries()) {
          const id = JSON.stringify([c.id, c.tool, c.stream]);
          if (!streams.has(id)) streams.set(id, []);
          streams.get(id).push(i);
        }
        const texts = [];
        for (const indices of streams.values()) {
          const masked = clean(indices.map(i => command_output[i].text));
          indices.forEach((i, j) => { texts[i] = masked[j]; });
        }
        fields.command_output = command_output.map(({ tool, stream, timestamp }, i) => {
          const info = { tool, stream, timestamp };
          sanitize(info);
          return { ...info, text: texts[i] };
        });
      }
      return { ...fields, sender: participant(sender) };
    },
  };
}
