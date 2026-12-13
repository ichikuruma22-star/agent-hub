/**
 * Core randomized property-based tests mined from Agent Hub's bug-fix history
 * (v1.0.0 through v4.2.0, PRs #1-#43).
 *
 * Run standalone:  node --no-warnings --test test/property-core.test.mjs
 * Reproduce seed:  PROP_SEED=<seed> node --no-warnings --test test/property-core.test.mjs
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { forAll, gen, createRng } from './helpers/prng.mjs';
import {
  compareSemver,
  extractMentions,
  normalizeAgent,
  normalizeChannel,
} from '../src/config.mjs';
import {
  HubDB,
  leasePatternsOverlap,
  normalizeLeasePath,
  pathMatchesLeasePattern,
} from '../src/db.mjs';
import { truncateUtf8Bytes as gitTruncateUtf8Bytes } from '../src/git.mjs';
import { truncateUtf8Bytes as diffTruncateUtf8Bytes } from '../src/runners/diff.mjs';
import { RunnerStore } from '../src/runners/store.mjs';
import { buildChildEnv } from '../src/runners/env.mjs';
import { stripWindowsVerbatimPrefix } from '../src/server.mjs';
import {
  expandSkillPrompt,
  matchesCron,
  matchesWatchGlob,
  validateCron,
} from '../src/automations.mjs';
import {
  mentionAtCursor,
  mentionPattern,
  rankMentions,
  sessionInstructions,
  suggestWindowHandle,
} from '../src/public/assets/mentions.js';
import { renderMarkdown } from '../src/public/assets/markdown.js';
import { blindDraftPlan, resolveRecipients } from '../src/public/assets/recipients.js';

describe('Property Harness: PRNG determinism & delta/binary shrinking', () => {
  it('replays identical sequences for the same seed and shrinks failing counterexamples to minimal', () => {
    const a = createRng(123456);
    const b = createRng(123456);
    const c = createRng(654321);
    const seqA = Array.from({ length: 32 }, () => a.nextUint32());
    const seqB = Array.from({ length: 32 }, () => b.nextUint32());
    const seqC = Array.from({ length: 32 }, () => c.nextUint32());
    assert.deepEqual(seqA, seqB);
    assert.notDeepEqual(seqA, seqC);

    // Binary shrink on integer threshold
    let numErr = null;
    try {
      forAll(gen.int(0, 10_000), (n) => n < 42, { name: 'meta-int-shrink', seed: 77, trials: 100 });
    } catch (err) {
      numErr = err;
    }
    assert.ok(numErr, 'expected property failure');
    assert.equal(numErr.counterexample, 42, 'binary shrink must find exact boundary 42');
    assert.match(numErr.message, /PROP_SEED=77/);

    // Delta shrink on stateful command sequence with a 2-step bug pattern ('A' followed later by 'B')
    let seqErr = null;
    const cmdSeqGen = gen.commandSequence(gen.pick(['X', 'Y', 'Z', 'A', 'B']), { min: 2, max: 24 });
    try {
      forAll(
        cmdSeqGen,
        (cmds) => {
          let sawA = false;
          for (const step of cmds) {
            if (step === 'A') sawA = true;
            else if (step === 'B' && sawA) return false;
          }
          return true;
        },
        { name: 'meta-ddmin-shrink', seed: 99, trials: 100 },
      );
    } catch (err) {
      seqErr = err;
    }
    assert.ok(seqErr, 'expected sequence property failure');
    assert.deepEqual(seqErr.counterexample, ['A', 'B'], 'delta shrinking must reduce to minimal 2-step sequence');
  });
});

describe('Bug Class #1: Mention grammar, hyphenated handles, non-mention exclusions & window handles (8c0456e, 74ada1c)', () => {
  it('never truncates hyphenated handles into shorter registered prefixes across extractMentions & renderMarkdown', () => {
    const sampleGen = gen.record({
      prefix: gen.pick(['claude', 'codex', 'gemini', 'cursor', 'bot', 'rev']),
      suffix: gen.pick(['review', 'fix-2', 'sec', 'win-2', 'v4-fast', 'alpha_1']),
      lead: gen.pick(['', 'Hey ', '(', '\n', 'Please check with ']),
      trail: gen.pick(['', '!', '.', ',', ')', ' please review', '\nnext line']),
    });

    forAll(
      sampleGen,
      ({ prefix, suffix, lead, trail }) => {
        const full = `${prefix}-${suffix}`;
        const text = `${lead}@${full}${trail}`;
        const known = [prefix, full];
        const res = extractMentions(text, [], { knownAgents: known, aliases: {} });
        assert.deepEqual(res.mentions, [full], `expected only @${full}, got ${JSON.stringify(res.mentions)}`);
        assert.ok(!res.mentions.includes(prefix), `prefix @${prefix} must not be matched`);
        assert.deepEqual(res.unknown, []);

        const html = renderMarkdown(text, known);
        assert.ok(
          html.includes(`<span class="mention-tag">@${full}</span>`),
          `markdown must wrap whole @${full}: ${html}`,
        );
        assert.ok(
          !html.includes(`<span class="mention-tag">@${prefix}</span>`),
          `markdown must not split @${full} into @${prefix}: ${html}`,
        );
      },
      { name: 'mention-hyphenated-handles', trials: 150 },
    );
  });

  it('never triggers mentions or unknown warnings from URLs, emails, npm scopes, code blocks or annotations', () => {
    const caseGen = {
      generate: (rng) => {
        const target = gen.handle({ forceHyphen: false }).generate(rng);
        const count = rng.int(1, 4);
        const closedGen = gen.nonMentionContext(target, { allowUnclosedFence: false });
        const parts = Array.from({ length: count }, () => closedGen.generate(rng));
        if (rng.bool(0.35)) {
          parts.push(`\`\`\`txt\n@${target} inside unclosed trailing streaming fence`);
        }
        return { target, parts };
      },
      shrink: ({ target, parts }) => {
        const cands = [];
        for (let i = 0; i < parts.length; i++) {
          if (parts.length > 1) {
            cands.push({ target, parts: [...parts.slice(0, i), ...parts.slice(i + 1)] });
          }
        }
        return cands;
      },
    };

    forAll(
      caseGen,
      ({ target, parts }) => {
        const text = parts.join('\n');
        const res = extractMentions(text, [], { knownAgents: [target], aliases: {} });
        assert.ok(!res.mentions.includes(target), `non-mention context falsely pinged @${target} in: ${text}`);
        assert.ok(!res.unknown.includes(target), `non-mention context falsely flagged unknown @${target} in: ${text}`);
      },
      { name: 'mention-non-target-exclusions', trials: 200 },
    );
  });

  it('enforces strict qualified @role#instance resolution without role fallback, while keeping @handle#123 seq refs', () => {
    const caseGen = gen.record({
      role: gen.pick(['claude', 'codex', 'reviewer', 'auditor']),
      handle: gen.handle({ forceHyphen: true }),
      wrongQual: gen.pick(['typo-9', 'other-win', 'ins_deadbeef']),
      seqNum: gen.int(1, 99999),
    });

    forAll(
      caseGen,
      ({ role, handle, wrongQual, seqNum }) => {
        const uid = `ins_${seqNum.toString(16)}`;
        const knownAgents = [
          { id: role, metadata: { role } },
          { id: handle, metadata: { role, instance_uid: uid } },
        ];

        // Exact qualified handle matches ONLY handle
        const okByHandle = extractMentions(`@${role}#${handle} check`, [], { knownAgents, aliases: {} });
        assert.deepEqual(okByHandle.mentions, [handle]);
        assert.deepEqual(okByHandle.unresolved, []);

        // Exact qualified instance_uid matches ONLY handle
        const okByUid = extractMentions(`@${role}#${uid} check`, [], { knownAgents, aliases: {} });
        assert.deepEqual(okByUid.mentions, [handle]);

        // Mismatched qualifier NEVER falls back to @role
        if (wrongQual !== handle && wrongQual !== uid && wrongQual !== role) {
          const bad = extractMentions(`@${role}#${wrongQual} check`, [], { knownAgents, aliases: {} });
          assert.ok(!bad.mentions.includes(role), 'bad qualifier must never fall back to @role');
          assert.ok(!bad.mentions.includes(handle));
          assert.ok(bad.unresolved.includes(`${role}#${wrongQual}`));
        }

        // Numeric #seq stays a message reference, targeting @handle normally
        const seqRef = extractMentions(`@${handle}#${seqNum} see above`, [], { knownAgents, aliases: {} });
        assert.deepEqual(seqRef.mentions, [handle]);
        assert.deepEqual(seqRef.unresolved, []);
      },
      { name: 'mention-qualified-instance', trials: 120 },
    );
  });

  it('suggestWindowHandle always produces a valid unoccupied handle and rankMentions preserves exact matches', () => {
    const caseGen = gen.record({
      base: gen.oneOf(gen.handle(), gen.adversarialHandle()),
      occupied: gen.array(gen.handle(), { min: 0, max: 12 }),
    });

    forAll(
      caseGen,
      ({ base, occupied }) => {
        const aliases = { claude: 'claude', agy: 'gemini' };
        const suggested = suggestWindowHandle(base, { occupied, aliases, defaultHuman: 'human' });
        assert.match(suggested, /^[a-z][a-z0-9_-]{0,31}$/);
        const lowerOcc = new Set(occupied.map((o) => o.toLowerCase()));
        assert.ok(!lowerOcc.has(suggested), `suggested handle ${suggested} collided with occupied`);
        assert.ok(!['human', 'system', 'all', 'everyone', 'team', 'claude', 'agy', 'gemini'].includes(suggested));

        const instr = sessionInstructions({ handle: suggested, dedicated: true, occupied, aliases });
        assert.equal(instr.error, undefined);
        assert.equal(instr.handle, suggested);
        assert.ok(instr.text.includes('"use_for_session":true'));

        // Exact handle wins in rankMentions even when offline; partial query never matches @all or '/'
        const cands = [
          { id: 'all', group: true, here: true },
          { id: `${suggested}-online`, here: true, offline: false },
          { id: suggested, here: false, offline: true },
        ];
        const rankedExact = rankMentions(cands, suggested);
        assert.equal(rankedExact[0]?.id, suggested, 'exact handle must rank first even when offline');
        const rankedPartial = rankMentions(cands, 'al');
        assert.ok(!rankedPartial.some((c) => c.id === 'all'), 'partial query must not turn into @all broadcast');
        assert.deepEqual(rankMentions(cands, `${suggested}/pkg`), []);
      },
      { name: 'mention-window-handle-and-ranking', trials: 150 },
    );
  });

  it('mentionAtCursor ignores inline code and fenced code blocks and never consumes numeric #seq refs', () => {
    forAll(
      gen.record({
        handle: gen.handle({ forceHyphen: true }),
        seqNum: gen.int(1, 9999),
      }),
      ({ handle, seqNum }) => {
        const inInline = `run \`@${handle}\``;
        assert.equal(mentionAtCursor(inInline, 6 + handle.length), null);

        const inFence = `\`\`\`js\n@${handle}`;
        assert.equal(mentionAtCursor(inFence, inFence.length), null);

        const withSeq = `hi @${handle}#${seqNum} next`;
        const hit = mentionAtCursor(withSeq, 4 + handle.length);
        assert.ok(hit);
        assert.equal(hit.start, 3);
        assert.equal(hit.end, 4 + handle.length, 'must leave numeric #seq untouched');
        assert.equal(mentionPattern().test(`@${handle}`), true);
      },
      { name: 'mention-at-cursor', trials: 120 },
    );
  });
});

describe('Bug Class #2: File lease path normalization & glob overlap algebra (4059a1f, a751945)', () => {
  it('normalizeLeasePath is idempotent and normalizes separators, ./ prefixes, and trailing slashes', () => {
    forAll(
      gen.oneOf(gen.leasePath(), gen.leasePattern()),
      (raw) => {
        const once = normalizeLeasePath(raw);
        const twice = normalizeLeasePath(once);
        assert.equal(twice, once, 'normalizeLeasePath must be idempotent');
        assert.ok(!once.includes('\\'), 'must convert backslashes');
        assert.ok(!once.includes('//'), 'must collapse duplicate slashes');
        assert.ok(!once.startsWith('./'), 'must strip leading ./');
        if (once.length > 1) assert.ok(!once.endsWith('/'), 'must strip trailing /');
      },
      { name: 'lease-path-idempotence', trials: 200 },
    );
  });

  it('leasePatternsOverlap is symmetric, reflexive, drive-case-insensitive and consistent with pathMatchesLeasePattern', () => {
    forAll(
      gen.record({
        a: gen.leasePattern(),
        b: gen.leasePattern(),
        concrete: gen.leasePath(),
      }),
      ({ a, b, concrete }) => {
        const na = normalizeLeasePath(a);
        if (na) assert.equal(leasePatternsOverlap(a, a), true, `reflexivity failed for ${a}`);
        assert.equal(
          leasePatternsOverlap(a, b),
          leasePatternsOverlap(b, a),
          `symmetry failed for (${a}, ${b})`,
        );

        // Universal glob ** always overlaps any non-empty path
        if (na) {
          assert.equal(leasePatternsOverlap(a, '**'), true);
          assert.equal(leasePatternsOverlap('**/*', a), true);
        }

        // If concrete path matches pattern, they MUST overlap
        if (pathMatchesLeasePattern(concrete, a)) {
          assert.equal(leasePatternsOverlap(concrete, a), true);
          assert.equal(leasePatternsOverlap(a, concrete), true);
        }

        // Windows drive-letter case insensitivity & slash normalization
        const upperWin = `C:\\repo\\${concrete.replace(/^[a-zA-Z]:[\\/]+/, '').replace(/\//g, '\\')}`;
        const lowerPosix = `c:/repo/${concrete.replace(/^[a-zA-Z]:[\\/]+/, '').replace(/\\/g, '/')}`;
        assert.equal(leasePatternsOverlap(upperWin, lowerPosix), true);
        assert.equal(pathMatchesLeasePattern(upperWin, lowerPosix), true);
      },
      { name: 'lease-glob-algebra', trials: 250 },
    );
  });

  it('keeps disjoint prefixes and disjoint literal extensions non-overlapping', () => {
    forAll(
      gen.record({
        extPair: gen.pick([['.mjs', '.rs'], ['.ts', '.md'], ['.json', '.js'], ['.py', '.go']]),
        dirPair: gen.pick([['src', 'docs'], ['lib', 'test'], ['desktop', 'mobile'], ['auth', 'billing']]),
      }),
      ({ extPair: [e1, e2], dirPair: [d1, d2] }) => {
        assert.equal(leasePatternsOverlap(`${d1}/**`, `${d2}/**`), false);
        assert.equal(leasePatternsOverlap(`${d1}/a${e1}`, `${d2}/a${e1}`), false);
        assert.equal(leasePatternsOverlap(`${d1}/*${e1}`, `${d1}/*${e2}`), false);
        assert.equal(leasePatternsOverlap(`${d1}/**/*${e1}`, `${d1}/**/*${e2}`), false);
      },
      { name: 'lease-glob-disjoint', trials: 120 },
    );
  });
});

describe('Bug Class #3: UTF-8 byte truncation & 128 KiB / 2 MiB JSON preservation (c317862 #38)', () => {
  it('truncateUtf8Bytes (git.mjs & diff.mjs) never exceeds maxBytes, never emits U+FFFD, and preserves valid UTF-8 prefixes', () => {
    forAll(
      gen.record({
        input: gen.unicodeString({ min: 0, max: 120 }),
        maxBytes: gen.int(0, 260),
      }),
      ({ input, maxBytes }) => {
        const inputBytes = Buffer.byteLength(input, 'utf8');
        for (const fn of [gitTruncateUtf8Bytes, diffTruncateUtf8Bytes]) {
          const res = fn(input, maxBytes);
          const outBytes = Buffer.byteLength(res.text, 'utf8');
          assert.ok(outBytes <= maxBytes, `outBytes ${outBytes} > maxBytes ${maxBytes}`);
          assert.equal(res.truncated, inputBytes > maxBytes);
          assert.ok(input.startsWith(res.text), 'truncated output must be an exact prefix of input');
          if (!input.includes('\uFFFD')) {
            assert.ok(!res.text.includes('\uFFFD'), 'must never synthesize U+FFFD replacement character');
          }
          if (res.truncated && maxBytes > 0) {
            assert.ok(maxBytes - outBytes <= 3, `wasted >3 bytes (${maxBytes - outBytes}) on UTF-8 boundary`);
          }
        }
      },
      { name: 'utf8-byte-truncation', trials: 250 },
    );
  });

  it('RunnerStore.appendRunEvent (128 KiB) & createApproval (2 MiB) always store complete valid JSON', () => {
    const db = new HubDB(':memory:');
    const store = new RunnerStore(db);
    const run = store.createRun({ agent_id: 'claude', channel: 'general', trigger_seq: 1, hop: 0 });
    let seq = 1;

    try {
      // Turn events around and beyond 128 KiB with unicode + heavy JSON escaping
      forAll(
        gen.record({
          chunk: gen.unicodeString({ min: 4, max: 24 }),
          targetBytes: gen.pick([100, 4096, 65_536, 127_000, 130_500, 145_000, 220_000]),
        }),
        ({ chunk, targetBytes }) => {
          const safeChunk = chunk || 'x';
          const repeats = Math.max(1, Math.ceil(targetBytes / Math.max(1, Buffer.byteLength(safeChunk, 'utf8'))));
          const text = safeChunk.repeat(repeats).slice(0, repeats * safeChunk.length);
          const payload = { kind: 'plan', note: text, items: [safeChunk, '"quoted\\slash\nline"'] };
          const rawJson = JSON.stringify(payload);
          const rawBytes = Buffer.byteLength(rawJson, 'utf8');
          const curSeq = seq++;

          store.appendRunEvent(run.id, curSeq, 'plan', payload);
          const row = db.db
            .prepare('SELECT payload_json FROM runner_turn_events WHERE run_id = ? AND seq = ?')
            .get(run.id, curSeq);
          assert.ok(row, 'event row must be persisted');
          assert.ok(Buffer.byteLength(row.payload_json, 'utf8') <= 128 * 1024, 'stored JSON must not exceed 128 KiB');
          const parsed = JSON.parse(row.payload_json); // MUST ALWAYS BE VALID JSON!
          if (rawBytes <= 128 * 1024) {
            assert.deepEqual(parsed, payload, 'within 128 KiB payload must round-trip losslessly');
          } else {
            assert.equal(parsed.payload_omitted, true, 'oversized payload must be explicitly marked omitted');
            assert.equal(parsed.payload_bytes, rawBytes);
          }
        },
        { name: 'store-turn-event-128kib-json', trials: 100 },
      );

      // Legacy malformed event row hydrates cleanly with payload_invalid: true
      db.db
        .prepare('INSERT INTO runner_turn_events (run_id, seq, type, payload_json, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(run.id, 999999, 'plan', '{"truncated": "broken', new Date().toISOString());
      const events = store.getRunEvents(run.id, { limit: 1 });
      assert.equal(events[0].payload_invalid, true);

      // Approvals: <= 2 MiB round-trips completely; > 2 MiB returns null (never truncated into invalid JSON)
      let apprIdx = 0;
      forAll(
        gen.record({
          unit: gen.pick(['a', 'é', '中', '🚀', '"\\']),
          oversized: gen.bool(0.45),
        }),
        ({ unit, oversized }) => {
          const target = oversized ? 2 * 1024 * 1024 + 4096 : 128 * 1024;
          const unitBytes = Buffer.byteLength(JSON.stringify(unit), 'utf8') - 2;
          const body = unit.repeat(Math.ceil(target / Math.max(1, unitBytes)));
          const input = { command: body };
          const id = `apr_prop_${apprIdx++}`;
          const created = store.createApproval({
            id,
            run_id: run.id,
            agent_id: 'claude',
            tool_name: 'Write',
            summary: 'test',
            input,
          });
          if (Buffer.byteLength(JSON.stringify(input), 'utf8') > 2 * 1024 * 1024) {
            assert.equal(created, null, 'approval > 2 MiB must be declined rather than truncated');
          } else {
            assert.ok(created, 'approval <= 2 MiB must be stored');
            assert.equal(created.input.command, body);
          }
        },
        { name: 'store-approval-2mib-json', trials: 40 },
      );
    } finally {
      db.close();
    }
  });
});

describe('Bug Class #4 & #5: Cron parser, watch globs & single-pass skill prompt expansion (37bc62c, 7098ea4)', () => {
  it('validates all generated valid crons, respects dow=7 == Sun and POSIX dom/dow OR semantics, and rejects invalid crons', () => {
    forAll(
      gen.record({
        expr: gen.validCron(),
        ts: gen.int(1_700_000_000, 1_800_000_000),
      }),
      ({ expr, ts }) => {
        const v = validateCron(expr);
        assert.equal(v.ok, true, `expected valid cron '${expr}' to pass, got: ${v.error}`);
        const d = new Date(ts * 1000);
        const m = matchesCron(expr, d, { utc: true });
        assert.equal(typeof m, 'boolean');
        assert.equal(matchesCron(expr, new Date('invalid-date'), { utc: true }), false);
      },
      { name: 'cron-valid-expressions', trials: 200 },
    );

    // dow=7 equivalence to dow=0 & POSIX OR semantics when both dom and dow are non-wildcard
    forAll(
      gen.record({
        minute: gen.int(0, 59),
        hour: gen.int(0, 23),
        dom: gen.int(1, 28),
        dow: gen.int(0, 6),
      }),
      ({ minute, hour, dom, dow }) => {
        const sun7 = `${minute} ${hour} * * 7`;
        const sun0 = `${minute} ${hour} * * 0`;
        const sundayDate = new Date(Date.UTC(2026, 11, 13, hour, minute)); // Dec 13, 2026 is Sunday
        assert.equal(matchesCron(sun7, sundayDate, { utc: true }), true);
        assert.equal(matchesCron(sun0, sundayDate, { utc: true }), true);

        // Both dom and dow specified -> matches if EITHER matches
        const both = `${minute} ${hour} ${dom} * ${dow}`;
        const domDate = new Date(Date.UTC(2026, 0, dom, hour, minute));
        assert.equal(matchesCron(both, domDate, { utc: true }), true, 'dom match must satisfy POSIX OR');
      },
      { name: 'cron-dow7-and-or-semantics', trials: 120 },
    );

    forAll(
      gen.invalidCron(),
      (bad) => {
        const v = validateCron(bad);
        assert.equal(v.ok, false, `invalid cron '${bad}' must be rejected`);
        assert.equal(matchesCron(bad, new Date()), false);
      },
      { name: 'cron-invalid-rejection', trials: 120 },
    );
  });

  it('matchesWatchGlob always excludes ignored dirs (.git/node_modules) and expandSkillPrompt is strictly single-pass', () => {
    forAll(
      gen.record({
        ignoredDir: gen.pick(['.git', 'node_modules', 'dist', 'build', 'target']),
        rel: gen.leasePath({ allowWindows: false }),
        glob: gen.pick(['**/*', '**/*.js', 'src/**', '*.mjs']),
      }),
      ({ ignoredDir, rel, glob }) => {
        assert.equal(matchesWatchGlob(`${ignoredDir}/${rel}`, glob), false);
        assert.equal(matchesWatchGlob(`sub/${ignoredDir}/${rel}`, glob), false);
      },
      { name: 'watch-glob-ignored-dirs', trials: 120 },
    );

    // Single-pass expansion: values containing $1/$2/$ARGUMENTS must never recursively re-expand
    forAll(
      gen.record({
        arg1: gen.pick(['$2', '$ARGUMENTS', 'foo$1bar', '"$2 $3"', 'normal']),
        arg2: gen.pick(['SECRET_2', '$1', 'val2']),
      }),
      ({ arg1, arg2 }) => {
        const expanded = expandSkillPrompt('first=$1 second=$2 all=$ARGUMENTS', `${arg1} ${arg2}`);
        assert.ok(expanded.includes('first='), 'template preserved');
        if (arg1 === '$2' && arg2 === 'SECRET_2') {
          assert.equal(expanded, 'first=$2 second=SECRET_2 all=$2 SECRET_2');
        }
        if (arg1 === '$ARGUMENTS') {
          assert.ok(expanded.startsWith('first=$ARGUMENTS '), `must not re-expand $ARGUMENTS inside $1: ${expanded}`);
        }
      },
      { name: 'skill-prompt-single-pass', trials: 120 },
    );
  });
});

describe('Bug Class #6, #7, #8, #9: Markdown XSS/ReDoS, blindDraftPlan, Windows paths/env & semver', () => {
  it('renderMarkdown escapes all raw HTML/XSS, protects URLs from mention mangling, and stays linear-time', () => {
    const ALLOWED_MD_TAGS = new Set([
      'p', 'br', 'hr', 'h2', 'h3', 'h4', 'blockquote', 'ul', 'ol', 'li',
      'span', 'strong', 'em', 'del', 'code', 'pre', 'div', 'button', 'a',
      'table', 'thead', 'tbody', 'tr', 'th', 'td',
    ]);
    forAll(
      gen.record({
        xss: gen.adversarialHtml(),
        handle: gen.handle({ forceHyphen: true }),
      }),
      ({ xss, handle }) => {
        const out = renderMarkdown(xss, [handle]);
        // Inspect every emitted HTML tag (escaped text nodes use &lt;...&gt;)
        for (const m of out.matchAll(/<\/?([a-zA-Z0-9-]+)([^>]*)>/g)) {
          const tag = m[1].toLowerCase();
          const attrs = m[2] || '';
          assert.ok(ALLOWED_MD_TAGS.has(tag), `disallowed HTML tag <${tag}> emitted in: ${out}`);
          assert.ok(!/\son[a-z]+\s*=/i.test(attrs), `inline event handler in <${tag}${attrs}>`);
          assert.ok(!/href\s*=\s*"\s*(?:javascript|data):/i.test(attrs), `dangerous href in <${tag}${attrs}>`);
        }

        // URL with @handle and balanced parens stays intact
        const url = `https://en.wikipedia.org/wiki/@${handle}_(foo)`;
        const md = renderMarkdown(`See ${url}.`, [handle]);
        assert.ok(md.includes(`href="${url}"`), `URL mangled: ${md}`);
        assert.ok(!md.includes(`<span class="mention-tag">@${handle}</span>`), `URL mention mangled: ${md}`);
      },
      { name: 'markdown-xss-and-url-safety', trials: 150 },
    );

    // Linear-time ReDoS stress check
    const start = performance.now();
    const evil = `${'[a](https://example.com/'.repeat(600)}${'('.repeat(1500)}${'a'.repeat(1500)}`;
    const html = renderMarkdown(evil, ['claude']);
    const elapsed = performance.now() - start;
    assert.ok(html.length > 0);
    assert.ok(elapsed < 5000, `renderMarkdown took ${elapsed.toFixed(1)}ms on adversarial input (possible ReDoS)`);
  });

  it('blindDraftPlan rejects duplicate recipients and requires >= 2 distinct non-human AIs (2cfa38a)', () => {
    forAll(
      gen.record({
        a: gen.handle({ forceHyphen: true }),
        b: gen.handle({ forceHyphen: true }),
        blocked: gen.bool(0.3),
      }),
      ({ a, b, blocked }) => {
        const agents = [
          { id: 'human', status: 'online' },
          { id: a, status: 'online' },
          { id: b, status: 'online' },
        ];
        const roster = blocked ? { channel: 'general', restricted: false, members: [], kicked: [b] } : null;

        // Duplicate mention of the same AI -> only 1 distinct recipient -> must show hint!
        const dupRes = resolveRecipients(`@${a} @${a} compare`, {
          agents,
          managed: {},
          channel: 'general',
          defaultHuman: 'human',
          channelRoster: roster,
        });
        const dupPlan = blindDraftPlan(dupRes, 'human');
        if (blocked && a === b) {
          assert.deepEqual(dupPlan.ids, []);
          assert.ok(dupPlan.hint.length > 0);
        } else {
          assert.deepEqual(dupPlan.ids, [a]);
          assert.ok(dupPlan.hint.length > 0, 'duplicate single AI must require one more distinct AI');
        }

        // Two distinct mentions
        if (a !== b) {
          const pairRes = resolveRecipients(`@${a} @${b} compare`, {
            agents,
            managed: {},
            channel: 'general',
            defaultHuman: 'human',
            channelRoster: roster,
          });
          const pairPlan = blindDraftPlan(pairRes, 'human');
          assert.equal(new Set(pairPlan.ids).size, pairPlan.ids.length, 'ids must be deduplicated');
          if (blocked) {
            assert.ok(pairPlan.hint.length > 0, 'blocked recipient must produce a hint');
          } else {
            assert.equal(pairPlan.ids.length, 2);
            assert.equal(pairPlan.hint, '');
          }
        }
      },
      { name: 'blind-draft-duplicate-rejection', trials: 120 },
    );
  });

  it('stripWindowsVerbatimPrefix is idempotent & buildChildEnv deduplicates case-insensitive Windows keys (#27, v4.0.0)', () => {
    forAll(
      gen.record({
        drive: gen.pick(['C', 'D', 'E', 'c']),
        rest: gen.leasePath({ allowWindows: false }),
        isUnc: gen.bool(0.35),
      }),
      ({ drive, rest, isUnc }) => {
        const winRest = rest.replace(/\//g, '\\');
        const input = isUnc ? `\\\\?\\UNC\\server\\share\\${winRest}` : `\\\\?\\${drive}:\\${winRest}`;
        const stripped = stripWindowsVerbatimPrefix(input);
        assert.equal(stripWindowsVerbatimPrefix(stripped), stripped, 'must be idempotent');
        assert.ok(!stripped.startsWith('\\\\?\\'), `verbatim prefix remained: ${stripped}`);
        if (isUnc) assert.ok(stripped.startsWith('\\\\server\\share\\'));
        else assert.ok(stripped.startsWith(`${drive}:\\`));
      },
      { name: 'windows-verbatim-prefix', trials: 120 },
    );

    forAll(
      gen.record({
        baseVariants: gen.pick([
          { Path: 'C:\\a', PATH: 'C:\\b', pAtH: 'C:\\c', Foo: '1', FOO: '2' },
          { PATH: 'C:\\x', path: 'C:\\y', TEMP: 'C:\\t1', Temp: 'C:\\t2' },
          { ComSpec: 'cmd', COMSPEC: 'cmd2', Path: 'C:\\orig' },
        ]),
        overrideKey: gen.pick(['PATH', 'Path', 'FOO', 'Temp']),
        deleteKey: gen.bool(0.4),
      }),
      ({ baseVariants, overrideKey, deleteKey }) => {
        const extra = { [overrideKey]: deleteKey ? undefined : 'C:\\override' };
        const out = buildChildEnv(extra, baseVariants, { platform: 'win32' });
        const lowerKeys = Object.keys(out).map((k) => k.toLowerCase());
        const targetLower = overrideKey.toLowerCase();
        const matches = lowerKeys.filter((k) => k === targetLower);
        if (deleteKey) {
          assert.equal(matches.length, 0, `deleted key ${overrideKey} survived in another case: ${JSON.stringify(out)}`);
        } else {
          assert.equal(matches.length, 1, `duplicate case-variant key for ${overrideKey}: ${JSON.stringify(out)}`);
          assert.equal(out[overrideKey], 'C:\\override');
        }
      },
      { name: 'windows-child-env-dedup', trials: 120 },
    );
  });

  it('compareSemver defines a strict weak order and normalizeChannel/normalizeAgent are idempotent', () => {
    const semverGen = gen.map(
      gen.tuple(gen.int(0, 12), gen.int(0, 20), gen.int(0, 30)),
      ([maj, min, pat], rng) => `${rng.bool(0.25) ? 'v' : ''}${maj}.${min}.${pat}`,
    );

    forAll(
      gen.tuple(semverGen, semverGen, semverGen),
      ([a, b, c]) => {
        assert.equal(compareSemver(a, a), 0);
        assert.equal(compareSemver(a, b), -compareSemver(b, a));
        if (compareSemver(a, b) <= 0 && compareSemver(b, c) <= 0) {
          assert.ok(compareSemver(a, c) <= 0, `transitivity failed for ${a}, ${b}, ${c}`);
        }
      },
      { name: 'semver-weak-order', trials: 150 },
    );

    forAll(
      gen.unicodeString({ min: 0, max: 80 }),
      (raw) => {
        const ch1 = normalizeChannel(raw);
        const ch2 = normalizeChannel(ch1);
        assert.equal(ch2, ch1);
        assert.match(ch1, /^[a-z0-9_-]{1,64}$/);

        const ag1 = normalizeAgent(raw, {});
        const ag2 = normalizeAgent(ag1, {});
        assert.equal(ag2, ag1);
        assert.match(ag1, /^[a-z0-9_-]*$/);
      },
      { name: 'channel-and-agent-normalization', trials: 150 },
    );
  });
});
