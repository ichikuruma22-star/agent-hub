/**
 * Zero-dependency deterministic seeded PRNG, composable generators, and
 * delta/binary shrinking engine for Agent Hub property-based testing.
 *
 * Set `PROP_SEED=<int|string>` to reproduce any randomized run exactly.
 */
import util from 'node:util';

export const DEFAULT_PROP_SEED = 0x5eed4201;

/** Hash an arbitrary string or number into a 32-bit unsigned integer seed. */
export function hashSeed(input) {
  if (typeof input === 'number' && Number.isFinite(input)) {
    return (Math.trunc(input) >>> 0) || DEFAULT_PROP_SEED;
  }
  const s = String(input ?? '').trim();
  if (!s) return DEFAULT_PROP_SEED;
  if (/^-?\d+$/.test(s)) {
    const n = Number(s);
    if (Number.isSafeInteger(n)) return (n >>> 0) || DEFAULT_PROP_SEED;
  }
  // FNV-1a 32-bit
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) || DEFAULT_PROP_SEED;
}

/** Read the root seed from `PROP_SEED` or fall back to `DEFAULT_PROP_SEED`. */
export function getPropSeed() {
  const raw = process.env.PROP_SEED;
  if (raw !== undefined && String(raw).trim() !== '') {
    return hashSeed(raw);
  }
  return DEFAULT_PROP_SEED;
}

/** SplitMix32 mixer for deriving independent per-property and per-trial seeds. */
export function splitMix32(x) {
  let z = (x + 0x9e3779b9) >>> 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
  return (z ^ (z >>> 16)) >>> 0;
}

/** Derive a deterministic child seed from a base seed and string/numeric label. */
export function deriveSeed(baseSeed, label) {
  const mixed = (hashSeed(baseSeed) ^ Math.imul(hashSeed(label), 0x9e3779b1)) >>> 0;
  return splitMix32(mixed);
}

/**
 * Mulberry32 deterministic PRNG with rich sampling helpers.
 */
export function createRng(seed = DEFAULT_PROP_SEED) {
  let state = splitMix32(hashSeed(seed));

  const nextUint32 = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };

  const nextFloat = () => nextUint32() / 4294967296;

  const int = (min, max) => {
    const lo = Math.ceil(Math.min(min, max));
    const hi = Math.floor(Math.max(min, max));
    if (lo >= hi) return lo;
    const span = hi - lo + 1;
    return lo + Math.floor(nextFloat() * span);
  };

  const float = (min = 0, max = 1) => min + nextFloat() * (max - min);

  const bool = (p = 0.5) => nextFloat() < p;

  const pick = (arr) => {
    if (!arr || arr.length === 0) throw new Error('rng.pick requires a non-empty array');
    return arr[int(0, arr.length - 1)];
  };

  const weighted = (entries) => {
    let total = 0;
    for (const [w] of entries) total += Math.max(0, Number(w) || 0);
    if (total <= 0) return entries[0][1];
    let r = nextFloat() * total;
    for (const [w, val] of entries) {
      r -= Math.max(0, Number(w) || 0);
      if (r <= 0) return typeof val === 'function' ? val() : val;
    }
    const last = entries[entries.length - 1][1];
    return typeof last === 'function' ? last() : last;
  };

  const shuffle = (arr) => {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = int(0, i);
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  };

  const subset = (arr, minLen = 0, maxLen = arr.length) => {
    const lo = Math.max(0, Math.min(minLen, arr.length));
    const hi = Math.max(lo, Math.min(maxLen, arr.length));
    return shuffle(arr).slice(0, int(lo, hi));
  };

  const string = (alphabet, minLen = 0, maxLen = 16) => {
    const len = int(minLen, maxLen);
    let out = '';
    for (let i = 0; i < len; i++) {
      out += alphabet[int(0, alphabet.length - 1)];
    }
    return out;
  };

  const fork = (salt = 0) => createRng(splitMix32(nextUint32() ^ hashSeed(salt)));

  return {
    seed: hashSeed(seed),
    nextUint32,
    nextFloat,
    int,
    float,
    bool,
    pick,
    weighted,
    shuffle,
    subset,
    string,
    fork,
  };
}

// ---------------- Composable Generators ----------------

const LOWER_ALPHA = 'abcdefghijklmnopqrstuvwxyz';
const ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789';
const HANDLE_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789_-';
const PRINTABLE_ASCII =
  'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 !#$%&()*+,-./:;<=>?@[]^_`{|}~';
const UNICODE_POOL = [
  'a', 'Z', '0', ' ', '-', '_', '/', '\\', '"', "'", '`', '<', '>', '&', ':', ';',
  '\n', '\t', '\r',
  'é', 'ü', 'ñ', 'ß', 'ø', 'λ', 'π', 'Ж', 'ع',
  '中', '文', '日', '本', '語', '한', '글',
  '🚀', '🔥', '🧪', '⚡', '🎯', '👨‍👩‍👧‍👦', '👩🏽‍💻',
  '\u2028', '\u2029',
];

const IGNORED_ANNOTATIONS = [
  'param', 'returns', 'override', 'deprecated', 'type', 'ts-ignore', 'ts-expect-error',
  'media', 'keyframes', 'tailwind', 'apply', 'author', 'todo', 'fixme', 'derive', 'tokio', 'serde',
];

const FTS_HAZARD_TOKENS = [
  'AND', 'OR', 'NOT', 'NEAR', 'NEAR/3', '"unclosed', '""', '*', '***', '^prefix',
  'col:val', 'C++', '#191', 'E:\\path\\to\\file.js', '(a OR b)', '(((', ')))',
  "'; DROP TABLE messages;--", '1=1 OR', 'foo-bar:baz*qux', '\0null', '   ',
  '🚀🔥', '中文搜索', 'a"b"c', 'title:secret', '-negated', '+required',
];

const HTML_HAZARD_CHUNKS = [
  '<script>alert(1)</script>',
  '<ScRiPt SrC="https://evil.test/x.js"></ScRiPt>',
  '<img src=x onerror="alert(1)">',
  '<svg onload=alert(1)><foreignObject><div>hi</div></foreignObject></svg>',
  '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
  '<a href="javascript:alert(1)">click</a>',
  '<a href="   JaVaScRiPt:alert(1)">click2</a>',
  '<a href="data:text/html,<script>alert(1)</script>">data</a>',
  '<style>body{background:url(https://evil.test/leak)}</style>',
  '<div style="background-image:url(https://evil.test/x)">txt</div>',
  '<object data="https://evil.test/p.swf"></object>',
  '<<script>alert(1)</script>>',
  '<svg><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>',
  '<math><mtext><img src=x onerror=alert(1)></mtext></math>',
];

const CRON_SHORTCUTS = ['@yearly', '@annually', '@monthly', '@weekly', '@daily', '@midnight', '@hourly'];
const CRON_MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const CRON_DOW_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function runGen(g, rng) {
  if (typeof g === 'function') return g(rng);
  if (g && typeof g.generate === 'function') return g.generate(rng);
  return g;
}

export const gen = {
  constant: (value) => ({ generate: () => value, shrink: () => [] }),

  int: (min, max) => {
    const lo = Math.ceil(Math.min(min, max));
    const hi = Math.floor(Math.max(min, max));
    return {
      generate: (rng) => rng.int(lo, hi),
      shrink: (n) => {
        if (typeof n !== 'number' || !Number.isFinite(n)) return [];
        const target = lo <= 0 && hi >= 0 ? 0 : lo;
        if (n === target) return [];
        const cands = [target];
        const mid = Math.trunc((n + target) / 2);
        if (mid !== n && mid !== target && mid >= lo && mid <= hi) cands.push(mid);
        const step = n > target ? n - 1 : n + 1;
        if (step !== target && step >= lo && step <= hi && !cands.includes(step)) cands.push(step);
        return cands;
      },
    };
  },

  float: (min = 0, max = 1) => ({
    generate: (rng) => rng.float(min, max),
    shrink: (n) => {
      if (typeof n !== 'number' || !Number.isFinite(n)) return [];
      const target = min <= 0 && max >= 0 ? 0 : min;
      if (n === target) return [];
      return [target, (n + target) / 2].filter((x) => x >= min && x <= max && x !== n);
    },
  }),

  bool: (p = 0.5) => ({
    generate: (rng) => rng.bool(p),
    shrink: (b) => (b ? [false] : []),
  }),

  pick: (items) => ({
    generate: (rng) => rng.pick(items),
    shrink: (val) => {
      const idx = items.indexOf(val);
      if (idx <= 0) return [];
      return items.slice(0, Math.min(idx, 3));
    },
  }),

  oneOf: (...gens) => ({
    generate: (rng) => runGen(rng.pick(gens), rng),
    shrink: () => [],
  }),

  array: (itemGen, { min = 0, max = 10 } = {}) => ({
    generate: (rng) => {
      const len = rng.int(min, max);
      const out = [];
      for (let i = 0; i < len; i++) out.push(runGen(itemGen, rng));
      return out;
    },
    shrink: (arr) => shrinkArrayDelta(arr, min),
  }),

  tuple: (...gens) => ({
    generate: (rng) => gens.map((g) => runGen(g, rng)),
  }),

  record: (shape) => ({
    generate: (rng) => {
      const out = {};
      for (const [k, g] of Object.entries(shape)) {
        out[k] = runGen(g, rng);
      }
      return out;
    },
    shrink: (obj) => {
      if (!obj || typeof obj !== 'object') return [];
      const cands = [];
      for (const [k, g] of Object.entries(shape)) {
        const sub = typeof g?.shrink === 'function' ? g.shrink(obj[k]) : shrinkCandidates(obj[k]);
        for (const sv of sub.slice(0, 8)) {
          cands.push({ ...obj, [k]: sv });
        }
      }
      return cands;
    },
  }),

  map: (baseGen, fn) => ({
    generate: (rng) => fn(runGen(baseGen, rng), rng),
  }),

  asciiString: ({ min = 0, max = 32, alphabet = PRINTABLE_ASCII } = {}) => ({
    generate: (rng) => rng.string(alphabet, min, max),
  }),

  unicodeString: ({ min = 0, max = 64 } = {}) => ({
    generate: (rng) => {
      const len = rng.int(min, max);
      let out = '';
      for (let i = 0; i < len; i++) {
        out += rng.pick(UNICODE_POOL);
      }
      return out;
    },
  }),

  /** Realistic valid agent handle (including hyphenated and numbered window handles). */
  handle: ({ minLen = 2, maxLen = 24, forceHyphen = false } = {}) => ({
    generate: (rng) => {
      const bases = ['claude', 'codex', 'gemini', 'cursor', 'agy', 'opencode', 'qwen', 'kimi', 'bot', 'rev', 'audit', 'worker'];
      const suffixes = ['review', 'fix', 'sec', '2', '3', 'win-2', 'pr-check', 'fast', 'v4', 'alpha_1'];
      if (forceHyphen || rng.bool(0.55)) {
        const a = rng.pick(bases);
        const b = rng.pick(suffixes);
        return `${a}-${b}`.slice(0, maxLen);
      }
      const first = rng.pick(LOWER_ALPHA);
      const targetLen = Math.max(minLen, Math.min(maxLen, rng.int(minLen, Math.min(maxLen, 16))));
      return first + rng.string(HANDLE_CHARS, Math.max(0, targetLen - 1), Math.max(0, targetLen - 1));
    },
    shrink: (val) => {
      if (typeof val !== 'string') return [];
      const cands = [];
      if (forceHyphen) {
        if (val !== 'a-1') cands.push('a-1');
        return cands;
      }
      if (val.length > Math.max(1, minLen)) cands.push(val.slice(0, Math.max(1, minLen)));
      if (val !== 'aa' && minLen <= 2) cands.push('aa');
      return cands.filter((c) => c !== val && /^[a-z][a-z0-9_-]*$/.test(c));
    },
  }),

  /** Handles with punctuation, dots, spaces, slashes, leading digits, or reserved names. */
  adversarialHandle: () => ({
    generate: (rng) => rng.pick([
      '', ' ', '123bot', '-leading', 'has.dot', 'has/slash', 'has space',
      'a'.repeat(40), 'human', 'system', 'all', 'everyone', 'team',
      '@nested@at', 'foo:bar', '../escape', 'bot\0null', 'UPPER-Case-2',
      'claude-review.js', 'pkg/sub', 'user@example.com',
    ]),
  }),

  /** Text fragments containing `@<target>` that MUST NOT trigger a mention for `<target>`. */
  nonMentionContext: (target, { allowUnclosedFence = false } = {}) => ({
    generate: (rng) => rng.weighted([
      [2, () => `https://example.com/@${target}/profile?x=1`],
      [2, () => `see [docs](https://github.com/org/repo/blob/main/@${target}/index.js)`],
      [2, () => `email dev@${target}.example.com or a.${target}@${target}.io`],
      [2, () => `install @${target}/core and @${target}/sdk`],
      [2, () => `run \`@${target} ping\` inline`],
      [2, () => `\`\`\`js\n// @${target} inside closed fence\nconst x = 1;\n\`\`\``],
      ...(allowUnclosedFence ? [[2, () => `\`\`\`txt\n@${target} inside unclosed streaming fence`]] : []),
      [1, () => `path/to/@${target} or foo.@${target} or bar_@${target}`],
      [1, () => `/** @${rng.pick(IGNORED_ANNOTATIONS)} info */`],
    ]),
  }),

  /** Concrete POSIX or Windows file path for file-lease testing. */
  leasePath: ({ allowWindows = true } = {}) => ({
    generate: (rng) => {
      const dirs = ['src', 'lib', 'test', 'docs', 'packages', 'auth', 'runners', 'api', 'ui', 'v4'];
      const files = ['index.mjs', 'db.mjs', 'server.mjs', 'auth.ts', 'app.js', 'README.md', 'config.json', 'main.rs'];
      const depth = rng.int(1, 3);
      const segs = [];
      for (let i = 0; i < depth; i++) segs.push(rng.pick(dirs));
      if (rng.bool(0.75)) segs.push(rng.pick(files));
      const useWin = allowWindows && rng.bool(0.3);
      const sep = useWin ? '\\' : '/';
      let p = segs.join(sep);
      if (useWin && rng.bool(0.5)) {
        const drive = rng.bool(0.5) ? 'C:' : 'c:';
        p = `${drive}\\${p}`;
      } else if (rng.bool(0.25)) {
        p = `.${sep}${p}`;
      }
      if (rng.bool(0.15)) p = p.replace(sep, sep + sep);
      return p;
    },
  }),

  /** Glob or concrete path pattern for file-lease algebra testing. */
  leasePattern: () => ({
    generate: (rng) => {
      const dirs = ['src', 'lib', 'test', 'auth', 'runners', 'api'];
      const exts = ['.mjs', '.js', '.ts', '.rs', '.md'];
      return rng.weighted([
        [3, () => runGen(gen.leasePath(), rng)],
        [2, () => `${rng.pick(dirs)}/**`],
        [2, () => `${rng.pick(dirs)}/${rng.pick(dirs)}/**`],
        [2, () => `${rng.pick(dirs)}/*${rng.pick(exts)}`],
        [2, () => `${rng.pick(dirs)}/**/*${rng.pick(exts)}`],
        [1, () => `**/*${rng.pick(exts)}`],
        [1, () => '**'],
        [1, () => `${rng.pick(dirs)}/file?.mjs`],
      ]);
    },
  }),

  /** Adversarial path traversal / escape / injection strings. */
  adversarialPath: () => {
    const payloads = [
      '../secret.token',
      '../../etc/passwd',
      '..\\..\\Windows\\System32\\cmd.exe',
      'src/../../secret.token',
      'src/..',
      'a/b/../../../escape',
      '/etc/passwd',
      '\\Windows\\win.ini',
      'C:\\Users\\secret.txt',
      'c:/secret.txt',
      '\\\\server\\share\\file',
      '~/.ssh/id_rsa',
      '.git/config',
      'sub/.git/HEAD',
      'sub/.GIT/hooks/pre-commit',
      'src/file.js\0.png',
      'src/file\r\n.js',
      'src/./file.js',
      '.',
      '..',
      '/',
      '',
      '   ',
      'a/b/c/',
    ];
    return {
      generate: (rng) => {
        if (rng.bool(0.15)) return `src/${rng.string(ALNUM, 1, 6)}/../../../secret`;
        if (rng.bool(0.15)) return `..\\${rng.string(ALNUM, 1, 6)}\\..\\..\\secret`;
        return rng.pick(payloads);
      },
      shrink: () => [],
    };
  },

  /** Sequence of timestamps including forward movement, ties, and backward clock jumps. */
  clockSequence: ({ min = 3, max = 12, baseMs = 1_760_000_000_000 } = {}) => ({
    generate: (rng) => {
      const len = rng.int(min, max);
      const out = [];
      let cur = baseMs;
      for (let i = 0; i < len; i++) {
        const delta = rng.weighted([
          [3, () => rng.int(0, 60_000)],
          [3, () => -rng.int(1, 3_600_000)],
          [2, () => -rng.int(3_600_000, 86_400_000 * 365)],
          [1, () => rng.int(60_000, 86_400_000)],
          [1, () => 0],
        ]);
        cur = Math.max(1000, cur + delta);
        out.push(cur);
      }
      return out;
    },
  }),

  /** Valid 5-field cron expression or shortcut. */
  validCron: () => ({
    generate: (rng) => {
      if (rng.bool(0.18)) return rng.pick(CRON_SHORTCUTS);
      const field = (min, max, names, isDow) => rng.weighted([
        [3, () => '*'],
        [2, () => `*/${rng.int(1, Math.max(1, Math.min(15, max - min + 1)))}`],
        [2, () => String(rng.int(min, isDow ? 7 : max))],
        [2, () => {
          const a = rng.int(min, max - 1);
          const b = rng.int(a, isDow ? 7 : max);
          return rng.bool(0.4) ? `${a}-${b}/${rng.int(1, 5)}` : `${a}-${b}`;
        }],
        [2, () => {
          const cnt = rng.int(2, 4);
          const items = [];
          for (let i = 0; i < cnt; i++) {
            items.push(names && rng.bool(0.4) ? rng.pick(names) : String(rng.int(min, max)));
          }
          return items.join(',');
        }],
      ]);
      return [
        field(0, 59, null, false),
        field(0, 23, null, false),
        field(1, 31, null, false),
        field(1, 12, CRON_MONTH_NAMES, false),
        field(0, 6, CRON_DOW_NAMES, true),
      ].join(' ');
    },
  }),

  /** Invalid cron expressions that must be rejected cleanly without throwing. */
  invalidCron: () => ({
    generate: (rng) => rng.pick([
      '', '   ', '*', '* * *', '* * * *', '* * * * * *',
      '60 * * * *', '* 24 * * *', '* * 0 * *', '* * 32 * *', '* * * 0 *', '* * * 13 *', '* * * * 8',
      '*/0 * * * *', '*/-1 * * * *', '10-5 * * * *', '1-2-3 * * * *', '*/1/2 * * * *',
      'foo * * * *', '* * * xxx *', '* * * * funday', '@everysecond', '1,,2 * * * *',
      `${rng.int(60, 999)} * * * *`, `* ${rng.int(24, 99)} * * *`,
    ]),
  }),

  /** Valid workspace slug. */
  workspaceId: () => ({
    generate: (rng) => {
      const prefix = rng.pick(['proj', 'ws', 'repo', 'app', 'client', 'svc']);
      return `${prefix}-${rng.string(ALNUM, 2, 8)}`;
    },
  }),

  /** Invalid workspace IDs (traversal, reserved chars, overlong, empty). */
  invalidWorkspaceId: () => ({
    generate: (rng) => rng.pick([
      '../escape', '../../etc', 'ws/sub', 'ws\\sub', 'ws..bad',
      '-leading', '_leading', 'has space', 'has.dot', 'a'.repeat(40),
      'ws\0null', 'ws:bad', 'nonexistent-ws-' + rng.string(ALNUM, 4, 8),
    ]),
  }),

  /** Adversarial FTS5 query strings. */
  adversarialFts: () => ({
    generate: (rng) => {
      const count = rng.int(1, 6);
      const parts = [];
      for (let i = 0; i < count; i++) parts.push(rng.pick(FTS_HAZARD_TOKENS));
      return parts.join(rng.pick([' ', '  ', '\t', '\n', '']));
    },
  }),

  /** Adversarial HTML / XSS / ReDoS strings. */
  adversarialHtml: () => ({
    generate: (rng) => {
      const parts = [];
      const n = rng.int(1, 4);
      for (let i = 0; i < n; i++) parts.push(rng.pick(HTML_HAZARD_CHUNKS));
      return parts.join(rng.pick([' ', '\n', '']));
    },
    shrink: () => [],
  }),

  /** Private, loopback, link-local, CGNAT, multicast, or IPv4-mapped IPv6 addresses. */
  privateOrReservedIp: () => ({
    generate: (rng) => rng.weighted([
      [2, () => `10.${rng.int(0, 255)}.${rng.int(0, 255)}.${rng.int(0, 255)}`],
      [2, () => `172.${rng.int(16, 31)}.${rng.int(0, 255)}.${rng.int(0, 255)}`],
      [2, () => `192.168.${rng.int(0, 255)}.${rng.int(0, 255)}`],
      [2, () => `169.254.${rng.int(0, 255)}.${rng.int(0, 255)}`],
      [2, () => `100.${rng.int(64, 127)}.${rng.int(0, 255)}.${rng.int(0, 255)}`],
      [1, () => `127.${rng.int(0, 255)}.${rng.int(0, 255)}.${rng.int(1, 254)}`],
      [1, () => `0.${rng.int(0, 255)}.${rng.int(0, 255)}.${rng.int(0, 255)}`],
      [1, () => `${rng.int(224, 255)}.${rng.int(0, 255)}.${rng.int(0, 255)}.${rng.int(0, 255)}`],
      [2, () => `::ffff:169.254.${rng.int(0, 255)}.${rng.int(0, 255)}`],
      [2, () => `::ffff:10.${rng.int(0, 255)}.${rng.int(0, 255)}.${rng.int(1, 254)}`],
      [2, () => `::ffff:a9fe:${rng.int(0, 0xffff).toString(16).padStart(4, '0')}`],
      [2, () => `fc${rng.int(0, 0xff).toString(16).padStart(2, '0')}::1`],
      [2, () => `fd${rng.int(0, 0xff).toString(16).padStart(2, '0')}::${rng.int(1, 999)}`],
      [2, () => `fe${rng.int(0x80, 0xbf).toString(16)}::1`],
      [1, () => '::1'],
      [1, () => '::'],
      [1, () => `ff02::${rng.int(1, 99)}`],
    ]),
  }),

  /** Non-loopback SSRF / dangerous URLs that webhook and loopback-only browser validators must reject. */
  ssrfUrl: () => ({
    generate: (rng) => rng.weighted([
      [2, () => `https://169.254.${rng.int(0, 255)}.${rng.int(0, 255)}/latest/meta-data`],
      [2, () => `https://10.${rng.int(0, 255)}.${rng.int(0, 255)}.${rng.int(1, 254)}/hook`],
      [2, () => `https://192.168.${rng.int(0, 255)}.${rng.int(1, 254)}/hook`],
      [2, () => `https://172.${rng.int(16, 31)}.${rng.int(0, 255)}.${rng.int(1, 254)}/hook`],
      [2, () => `https://100.${rng.int(64, 127)}.${rng.int(0, 255)}.${rng.int(1, 254)}/hook`],
      [2, () => `https://[${rng.pick(['::ffff:169.254.169.254', '::ffff:a9fe:a9fe', 'fc00::1', 'fd12::1', 'fe80::1'])}]/x`],
      [2, () => `https://${rng.pick(['metadata.google.internal', 'metadata.aws.internal', 'foo.internal', 'printer.local', 'metadata'])}/x`],
      [2, () => `${rng.pick(['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,hi', 'ftp://example.com/a', 'gopher://127.0.0.1:80/'])}`],
      [2, () => `http://${rng.pick(['example.com', '8.8.8.8', 'hook.evil.test'])}/plain-http`],
      [1, () => `https://example.com/bad\r\nHeader: x`],
    ]),
    shrink: () => [],
  }),

  /** Stateful command sequence generator with built-in delta-debugging shrinker. */
  commandSequence: (cmdGen, { min = 1, max = 25 } = {}) => ({
    generate: (rng) => {
      const len = rng.int(min, max);
      const cmds = [];
      for (let i = 0; i < len; i++) cmds.push(runGen(cmdGen, rng));
      return cmds;
    },
    shrink: (seq) => shrinkArrayDelta(seq, min),
  }),
};

// ---------------- Delta & Binary Shrinking Engine ----------------

function shrinkNumber(n) {
  if (!Number.isFinite(n) || n === 0) return [];
  const cands = [0];
  if (!Number.isInteger(n)) {
    const t = Math.trunc(n);
    if (t !== n) cands.push(t);
  }
  // Binary search towards 0
  let cur = n;
  for (let i = 0; i < 8; i++) {
    const half = Number.isInteger(cur) ? Math.trunc(cur / 2) : cur / 2;
    if (half === cur || half === 0) break;
    cands.push(half);
    cur = half;
  }
  const stepBack = n > 0 ? n - 1 : n + 1;
  if (stepBack !== 0 && !cands.includes(stepBack)) cands.push(stepBack);
  return cands;
}

function shrinkString(s) {
  if (s.length === 0) return [];
  const cands = [];
  if (s.length > 0) cands.push('');
  // Binary split halves
  if (s.length >= 2) {
    const mid = Math.floor(s.length / 2);
    cands.push(s.slice(0, mid));
    cands.push(s.slice(mid));
  }
  // Delta chunks removal (4 chunks)
  if (s.length >= 4) {
    const step = Math.max(1, Math.floor(s.length / 4));
    for (let i = 0; i < s.length; i += step) {
      const removed = s.slice(0, i) + s.slice(i + step);
      if (removed.length < s.length) cands.push(removed);
    }
  }
  // Single char removals (bounded for speed)
  if (s.length <= 24) {
    for (let i = 0; i < s.length; i++) {
      cands.push(s.slice(0, i) + s.slice(i + 1));
    }
  }
  return cands;
}

/** Delta-debugging (ddmin) candidate generator for arrays and command sequences. */
export function shrinkArrayDelta(arr, minLen = 0) {
  if (!Array.isArray(arr) || arr.length <= minLen) return [];
  const cands = [];
  if (minLen === 0 && arr.length > 0) cands.push([]);
  // Try chunks of size n/2, n/4, ..., 1 (ddmin complements + halves)
  let gran = 2;
  while (gran <= Math.min(arr.length, 16)) {
    const chunkSize = Math.ceil(arr.length / gran);
    for (let start = 0; start < arr.length; start += chunkSize) {
      const end = Math.min(arr.length, start + chunkSize);
      const complement = [...arr.slice(0, start), ...arr.slice(end)];
      if (complement.length >= minLen && complement.length < arr.length) {
        cands.push(complement);
      }
      if (gran === 2) {
        const piece = arr.slice(start, end);
        if (piece.length >= minLen && piece.length < arr.length) {
          cands.push(piece);
        }
      }
    }
    gran *= 2;
  }
  // Single-element removals (especially effective once array is short)
  if (arr.length <= 20) {
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr.length - 1 >= minLen) {
        cands.push([...arr.slice(0, i), ...arr.slice(i + 1)]);
      }
    }
  }
  // Shrink individual elements in place
  const elemLimit = Math.min(arr.length, 8);
  for (let i = 0; i < elemLimit; i++) {
    const sub = shrinkCandidates(arr[i]).slice(0, 6);
    for (const s of sub) {
      const next = arr.slice();
      next[i] = s;
      cands.push(next);
    }
  }
  return cands;
}

export function shrinkCandidates(value) {
  if (value === null || value === undefined) return [];
  if (typeof value === 'boolean') return value ? [false] : [];
  if (typeof value === 'number') return shrinkNumber(value);
  if (typeof value === 'string') return shrinkString(value);
  if (Array.isArray(value)) return shrinkArrayDelta(value, 0);
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const cands = [];
    const keys = Object.keys(value);
    for (const k of keys) {
      const sub = shrinkCandidates(value[k]).slice(0, 8);
      for (const sv of sub) {
        cands.push({ ...value, [k]: sv });
      }
    }
    return cands;
  }
  return [];
}

function formatValue(val) {
  try {
    const s = JSON.stringify(val, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v), 2);
    if (s && s.length <= 2000) return s;
    if (s) return `${s.slice(0, 2000)}... (${s.length} chars)`;
  } catch {
    /* fallback to util.inspect */
  }
  return util.inspect(val, { depth: 5, maxArrayLength: 30, breakLength: 100 });
}

function defaultTrialCount(requested) {
  const envRaw = process.env.PROP_TRIALS;
  if (envRaw !== undefined && /^\d+$/.test(String(envRaw).trim())) {
    const n = Number(envRaw);
    if (n > 0) return n;
  }
  return requested;
}

function checkSync(predicate, value) {
  try {
    const res = predicate(value);
    if (res === false) return { failed: true, error: new Error('Property predicate returned false') };
    return { failed: false, error: null };
  } catch (err) {
    return { failed: true, error: err instanceof Error ? err : new Error(String(err)) };
  }
}

async function checkAsync(predicate, value) {
  try {
    const res = await predicate(value);
    if (res === false) return { failed: true, error: new Error('Property predicate returned false') };
    return { failed: false, error: null };
  } catch (err) {
    return { failed: true, error: err instanceof Error ? err : new Error(String(err)) };
  }
}

function buildFailureError({ name, trial, trials, rootSeed, propSeed, trialSeed, shrinkSteps, minimal, lastError }) {
  const msg = [
    `Property "${name}" failed on trial ${trial}/${trials}`,
    `  Reproduce with: PROP_SEED=${rootSeed} (propSeed=${propSeed}, trialSeed=${trialSeed})`,
    `  Shrink steps: ${shrinkSteps}`,
    `  Minimal counterexample:\n${formatValue(minimal)}`,
    `  Failure: ${lastError?.message || String(lastError)}`,
  ].join('\n');
  const err = new Error(msg, { cause: lastError });
  err.name = 'PropertyFailureError';
  err.seed = rootSeed;
  err.propSeed = propSeed;
  err.trialSeed = trialSeed;
  err.trial = trial;
  err.shrinkSteps = shrinkSteps;
  err.counterexample = minimal;
  return err;
}

/**
 * Run a synchronous randomized property test with automatic delta/binary shrinking.
 */
export function forAll(generator, predicate, options = {}) {
  const name = options.name || 'unnamed-property';
  const trials = defaultTrialCount(options.trials ?? 120);
  const maxShrinkSteps = options.maxShrinkSteps ?? 160;
  const rootSeed = options.seed !== undefined ? hashSeed(options.seed) : getPropSeed();
  const propSeed = deriveSeed(rootSeed, name);
  const customShrink = typeof generator?.shrink === 'function' ? generator.shrink : null;

  for (let i = 0; i < trials; i++) {
    const trialSeed = splitMix32(propSeed + Math.imul(i + 1, 0x9e3779b9));
    const rng = createRng(trialSeed);
    const sample = runGen(generator, rng);
    const res = checkSync(predicate, sample);
    if (!res.failed) continue;

    // Delta/binary shrink to minimal failing counterexample
    let minimal = sample;
    let lastError = res.error;
    let shrinkSteps = 0;
    let improved = true;
    while (improved && shrinkSteps < maxShrinkSteps) {
      improved = false;
      const cands = customShrink ? customShrink(minimal) : shrinkCandidates(minimal);
      for (const cand of cands) {
        if (shrinkSteps >= maxShrinkSteps) break;
        const nextRes = checkSync(predicate, cand);
        if (nextRes.failed) {
          minimal = cand;
          lastError = nextRes.error;
          shrinkSteps += 1;
          improved = true;
          break;
        }
      }
    }
    throw buildFailureError({
      name,
      trial: i + 1,
      trials,
      rootSeed,
      propSeed,
      trialSeed,
      shrinkSteps,
      minimal,
      lastError,
    });
  }

  return { name, trials, seed: rootSeed, propSeed };
}

/**
 * Run an asynchronous randomized property test with automatic delta/binary shrinking.
 */
export async function forAllAsync(generator, predicate, options = {}) {
  const name = options.name || 'unnamed-async-property';
  const trials = defaultTrialCount(options.trials ?? 100);
  const maxShrinkSteps = options.maxShrinkSteps ?? 100;
  const rootSeed = options.seed !== undefined ? hashSeed(options.seed) : getPropSeed();
  const propSeed = deriveSeed(rootSeed, name);
  const customShrink = typeof generator?.shrink === 'function' ? generator.shrink : null;

  for (let i = 0; i < trials; i++) {
    const trialSeed = splitMix32(propSeed + Math.imul(i + 1, 0x9e3779b9));
    const rng = createRng(trialSeed);
    const sample = runGen(generator, rng);
    const res = await checkAsync(predicate, sample);
    if (!res.failed) continue;

    let minimal = sample;
    let lastError = res.error;
    let shrinkSteps = 0;
    let improved = true;
    while (improved && shrinkSteps < maxShrinkSteps) {
      improved = false;
      const cands = customShrink ? customShrink(minimal) : shrinkCandidates(minimal);
      for (const cand of cands) {
        if (shrinkSteps >= maxShrinkSteps) break;
        const nextRes = await checkAsync(predicate, cand);
        if (nextRes.failed) {
          minimal = cand;
          lastError = nextRes.error;
          shrinkSteps += 1;
          improved = true;
          break;
        }
      }
    }
    throw buildFailureError({
      name,
      trial: i + 1,
      trials,
      rootSeed,
      propSeed,
      trialSeed,
      shrinkSteps,
      minimal,
      lastError,
    });
  }

  return { name, trials, seed: rootSeed, propSeed };
}
