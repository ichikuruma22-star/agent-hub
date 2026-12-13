/**
 * Security, auth, traversal, SSRF, injection, sanitizer & room-lock property
 * tests mined from Agent Hub's bug-fix history (v1.0.0 through v4.2.0, PRs #1-#43).
 *
 * Run standalone:  node --no-warnings --test test/property-security.test.mjs
 * Reproduce seed:  PROP_SEED=<seed> node --no-warnings --test test/property-security.test.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { forAll, forAllAsync, gen } from './helpers/prng.mjs';
import { parseAllowedOrigins } from '../src/config.mjs';
import { buildSafeFtsQuery, HubDB } from '../src/db.mjs';
import { RunnerStore } from '../src/runners/store.mjs';
import { sanitizeSafeRelativePath } from '../src/project-config.mjs';
import {
  resolveSafeRepoPath,
  validateBranchName,
  validateGitRef,
} from '../src/git.mjs';
import {
  validateBaseBranch,
  validateSlug,
  validateWorktreeId,
} from '../src/worktrees.mjs';
import { isInsideDir } from '../src/runners/workspace.mjs';
import {
  isPrivateOrReservedIp,
  validateWebhookUrl,
} from '../src/notify.mjs';
import { validateBrowserUrl } from '../src/browser-cdp.mjs';
import { renderSafeVisualHtml } from '../src/mcp-core.mjs';
import {
  buildAuditChainJsonl,
  createHubServer,
  verifyAuditChainJsonl,
} from '../src/server.mjs';
import {
  evaluateAutoSafe,
  planModeBlockReason,
  protectedReason,
  unwrapWindowsShellCommand,
} from '../src/runners/protected.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `ahub-sec-${prefix}-`));
}

function rmDirSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore Windows handle release race */
  }
}

describe('Bug Class #18: Path traversal, symlink escape & git/worktree argument validation (f95fe3a, d89e505, 1781846)', () => {
  it('sanitizeSafeRelativePath rejects all traversal, drive letters, UNC, NUL, CR/LF and .git paths', () => {
    forAll(
      gen.adversarialPath(),
      (bad) => {
        const res = sanitizeSafeRelativePath(bad, { allowWildcards: false, allowTrailingSlash: false });
        assert.equal(res, null, `adversarial path '${JSON.stringify(bad)}' was accepted as '${res}'`);
      },
      { name: 'sanitize-safe-rel-path-adversarial', trials: 200 },
    );

    // Valid safe relative paths round-trip cleanly and idempotently
    forAll(
      gen.record({
        seg1: gen.pick(['src', 'lib', 'docs', 'packages', 'config']),
        seg2: gen.pick(['auth', 'runners', 'public', 'assets', 'utils']),
        file: gen.pick(['index.mjs', 'app.js', 'schema.json', 'README.md']),
      }),
      ({ seg1, seg2, file }) => {
        const p = `${seg1}/${seg2}/${file}`;
        const norm = sanitizeSafeRelativePath(p);
        assert.equal(norm, p);
        assert.equal(sanitizeSafeRelativePath(norm), norm);
      },
      { name: 'sanitize-safe-rel-path-valid', trials: 100 },
    );
  });

  it('resolveSafeRepoPath and isInsideDir block traversal and real symlink escapes outside root', async () => {
    const tmp = makeTempDir('symlink');
    const repoRoot = path.join(tmp, 'repo');
    const outsideDir = path.join(tmp, 'outside');
    fs.mkdirSync(path.join(repoRoot, 'src'), { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    const outsideFile = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(outsideFile, 'TOP_SECRET', 'utf8');
    fs.writeFileSync(path.join(repoRoot, 'src', 'ok.mjs'), 'export const ok = 1;\n', 'utf8');

    const linkDir = path.join(repoRoot, 'src', 'escape-dir');
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outsideDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }

    try {
      await forAllAsync(
        gen.adversarialPath(),
        async (bad) => {
          // `~/` is a shell expansion and `a/b/c/` is a valid relative subdir inside repoRoot.
          if (String(bad).startsWith('~') || bad === 'a/b/c/' || bad === 'src/./file.js' || bad === '.') return;
          await assert.rejects(
            () => resolveSafeRepoPath(repoRoot, bad),
            `resolveSafeRepoPath accepted adversarial path: ${JSON.stringify(bad)}`,
          );
        },
        { name: 'resolve-safe-repo-path-traversal', trials: 12 },
      );

      if (symlinkCreated) {
        assert.equal(isInsideDir(path.join(linkDir, 'secret.txt'), repoRoot, repoRoot), false, 'isInsideDir followed symlink escape');
        await assert.rejects(
          () => resolveSafeRepoPath(repoRoot, 'src/escape-dir/secret.txt'),
          'resolveSafeRepoPath followed symlink escape outside repoRoot',
        );
      }
      assert.equal(isInsideDir(path.join(repoRoot, 'src', 'ok.mjs'), repoRoot, repoRoot), true);
      assert.equal(isInsideDir(outsideFile, repoRoot, repoRoot), false);
    } finally {
      rmDirSafe(tmp);
    }
  });

  it('rejects git flag injection, traversal & shell metacharacters in ref/branch/slug/worktree validators', () => {
    const badGitGen = gen.pick([
      '', ' ', '-foo', '--upload-pack=evil', '--exec=sh', 'a..b', 'refs/../HEAD',
      'branch@{0}', 'bad~1', 'bad^2', 'bad:ref', 'has space', 'semi;cmd',
      'pipe|cmd', 'sub$(id)', 'back`id`', 'null\0byte', 'line\nbreak',
      'trailing.lock', 'a//b', '.hidden', 'a\\b',
    ]);

    forAll(
      badGitGen,
      (bad) => {
        if (bad !== 'trailing.lock') {
          assert.throws(() => validateSlug(bad), 'validateSlug accepted bad input');
          assert.throws(() => validateWorktreeId(bad), 'validateWorktreeId accepted bad input');
        }
        // base_branch is optional (empty/whitespace returns '')
        if (bad.trim()) {
          assert.throws(() => validateBaseBranch(bad), 'validateBaseBranch accepted bad input');
        } else {
          assert.equal(validateBaseBranch(bad), '');
        }
        // validateGitRef intentionally permits valid rev-spec operators (~ and ^) and leading dot
        if (!['.hidden', 'bad~1', 'bad^2'].includes(bad)) {
          assert.throws(() => validateGitRef(bad), 'validateGitRef accepted bad input');
        }
        assert.throws(() => validateBranchName(bad), 'validateBranchName accepted bad input');
      },
      { name: 'git-and-worktree-arg-validation', trials: 120 },
    );
  });
});

describe('Bug Class #19 & #20: Origin/Host/CSRF checks, teammate 403 isolation, anti-spoofing, backups & cookie prototype safety', () => {
  it('parseAllowedOrigins strictly drops wildcards, credentials, paths, queries and non-http(s) schemes', () => {
    const badOriginGen = gen.pick([
      'https://*.example.com',
      'http://*',
      'https://user:pass@example.com',
      'https://example.com/path',
      'https://example.com?q=1',
      'https://example.com#hash',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'ftp://example.com',
      'not-a-url',
      '',
    ]);

    forAll(
      gen.record({
        bad: gen.array(badOriginGen, { min: 1, max: 5 }),
        good: gen.pick(['https://hub.tailnet.ts.net', 'https://chatgpt.com', 'http://127.0.0.1:8080']),
      }),
      ({ bad, good }) => {
        const parsed = parseAllowedOrigins([...bad, good, `${good}/`]);
        assert.deepEqual(parsed, [new URL(good).origin]);
      },
      { name: 'parse-allowed-origins-strict', trials: 120 },
    );
  });

  it('enforces Origin/Host 403, static/backup traversal guards, teammate 403 isolation, scoped anti-spoofing, ?token= denial & cookie safety over live HTTP', async () => {
    const tmp = makeTempDir('http-sec');
    const token = 'ahub_proptest_sec_fixture_token_001';
    const hub = createHubServer({
      port: 0,
      dataDir: tmp,
      token,
      runnersEnabled: false,
      automationsAutoStart: false,
    });
    const { url: baseUrl, port: hubPort } = await hub.listen();

    try {
      const ownerBearer = { Authorization: `Bearer ${token}` };

      // Login as owner to obtain session cookie
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      assert.equal(loginRes.status, 200);
      const ownerCookie = String(loginRes.headers.get('set-cookie') || '').split(';')[0];
      assert.ok(ownerCookie.includes('='));

      // Create a teammate invite and a scoped agent token
      const createdInvite = hub.db.createHumanInvite({ handle: 'alice-mate', display_name: 'Alice', ttl_hours: 24 });
      const inviteToken = createdInvite.raw_token;
      const inviteId = createdInvite.invite.id;
      const scoped = hub.db.createParticipantToken({ agent_id: 'codex', label: 'scoped-test' });

      // 1. Cross-origin Origin headers ALWAYS rejected with 403
      const evilOriginGen = gen.pick([
        'https://evil.example',
        'http://evil.example',
        `http://127.0.0.1:${hubPort === 18799 ? 18798 : 18799}`,
        'http://127.0.0.1.evil.test',
        'https://localhost.attacker.com',
        'null',
        'file://',
        'javascript:alert(1)',
        'http://[::1]:1',
      ]);

      await forAllAsync(
        gen.record({
          origin: evilOriginGen,
          endpoint: gen.pick(['/health', '/api/overview', '/api/messages']),
        }),
        async ({ origin, endpoint }) => {
          const r = await fetch(`${baseUrl}${endpoint}`, {
            headers: { ...ownerBearer, Origin: origin },
          });
          assert.equal(r.status, 403, `evil Origin '${origin}' on ${endpoint} returned ${r.status}`);
        },
        { name: 'http-csrf-origin-rejection', trials: 60 },
      );

      // 2. Teammate & scoped tokens ALWAYS get 403 on owner-only endpoints
      const ownerOnlyRoutes = [
        ['GET', '/api/invites'],
        ['POST', '/api/secrets'],
        ['GET', '/api/usage/windows'],
        ['GET', '/api/needs-you'],
        ['GET', '/api/remote-access'],
        ['GET', '/api/browser/status'],
        ['GET', '/api/computer/status'],
        ['GET', '/api/backups'],
        ['POST', '/api/invites'],
        ['POST', '/api/workspaces'],
        ['POST', '/api/skills'],
        ['PUT', '/api/webhooks'],
      ];

      await forAllAsync(
        gen.record({
          route: gen.pick(ownerOnlyRoutes),
          useScoped: gen.bool(0.5),
          spoofSender: gen.pick(['human', 'claude', 'admin', 'system']),
        }),
        async ({ route: [method, pathname], useScoped, spoofSender }) => {
          const authHeader = useScoped
            ? { Authorization: `Bearer ${scoped.token}` }
            : { 'X-Invite-Token': inviteToken };
          const r = await fetch(`${baseUrl}${pathname}`, {
            method,
            headers: { ...authHeader, 'Content-Type': 'application/json' },
            ...(method !== 'GET' ? { body: JSON.stringify({ name: 'x', handle: 'x', prompt: 'x', value: 'v' }) } : {}),
          });
          assert.equal(
            r.status,
            403,
            `${useScoped ? 'scoped token' : 'teammate'} must get 403 on ${method} ${pathname}, got ${r.status}`,
          );

          // Anti-spoofing on POST /api/messages:
          // - Scoped agent token attempting to spoof a different sender is rejected with 403!
          // - Teammate post is unconditionally bound to invited handle with meta.human_teammate=true!
          const postRes = await fetch(`${baseUrl}/api/messages`, {
            method: 'POST',
            headers: { ...authHeader, 'Content-Type': 'application/json' },
            body: JSON.stringify({ channel: 'general', sender: spoofSender, from: spoofSender, body: 'spoof attempt' }),
          });
          if (useScoped) {
            assert.equal(postRes.status, 403, `scoped token spoofing '${spoofSender}' must be rejected with 403`);
          } else {
            assert.equal(postRes.status, 201);
            const posted = await postRes.json();
            assert.equal(posted.message.sender, 'alice-mate', `sender spoofed to ${posted.message.sender}`);
            assert.equal(posted.message.meta?.human_teammate, true);
          }
        },
        { name: 'http-teammate-and-scoped-403-antispoof', trials: 60 },
      );

      // 3. Static asset & backup path traversal ALWAYS blocked
      const staticTraversalGen = gen.pick([
        '/assets/../index.html',
        '/assets/../../secret.token',
        '/assets/%2e%2e/%2e%2e/secret.token',
        '/assets/..%5c..%5csecret.token',
        '/assets/app.js%00.png',
        '/assets/%c0%ae%c0%ae/secret.token',
      ]);
      await forAllAsync(
        staticTraversalGen,
        async (badPath) => {
          const r = await fetch(`${baseUrl}${badPath}`);
          assert.ok([400, 401, 403, 404].includes(r.status), `static traversal ${badPath} returned ${r.status}`);
          const text = await r.text();
          assert.ok(!text.includes(token), 'static traversal leaked hub token!');
        },
        { name: 'http-static-traversal', trials: 40 },
      );

      const backupTraversalGen = gen.pick([
        '../secret.token',
        '..%2fsecret.token',
        'foo/bar.sqlite',
        'bad..name.sqlite',
        'not-sqlite.txt',
      ]);
      await forAllAsync(
        backupTraversalGen,
        async (badName) => {
          const r = await fetch(`${baseUrl}/api/backups/${encodeURIComponent(badName)}/download`, {
            headers: { Cookie: ownerCookie },
          });
          assert.ok([400, 403, 404].includes(r.status), `backup traversal ${badName} returned ${r.status}`);
        },
        { name: 'http-backup-traversal', trials: 30 },
      );

      // 4. ?token= query string NEVER authenticates /api/* endpoints
      const qTokRes = await fetch(`${baseUrl}/api/overview?token=${encodeURIComponent(token)}`);
      assert.equal(qTokRes.status, 401, '?token= must never authenticate /api/* routes');

      // 5. Owner cookie ALWAYS takes precedence over simultaneous teammate invite cookie + prototype-safe cookies
      const precRes = await fetch(`${baseUrl}/api/invites`, {
        headers: {
          Cookie: `__proto__=polluted; constructor=bad; prototype=evil; ${ownerCookie}`,
          'X-Invite-Token': inviteToken,
        },
      });
      assert.equal(precRes.status, 200, 'owner cookie must take precedence over teammate invite');
      assert.equal(({}).polluted, undefined, 'cookie parsing polluted Object.prototype!');

      // 6. Revoked invite token immediately returns 401
      hub.db.revokeHumanInvite(inviteId);
      const revokedRes = await fetch(`${baseUrl}/api/overview`, {
        headers: { 'X-Invite-Token': inviteToken },
      });
      assert.equal(revokedRes.status, 401, 'revoked teammate invite must return 401');
    } finally {
      await hub.close();
      rmDirSafe(tmp);
    }
  });

  it('blocks static asset symlink escapes outside publicDir (CE-11)', async () => {
    const tmp = makeTempDir('static-symlink');
    const token = 'ahub_proptest_static_fixture_token_001';
    const hub = createHubServer({
      port: 0,
      dataDir: tmp,
      token,
      runnersEnabled: false,
      automationsAutoStart: false,
    });
    const { url: baseUrl } = await hub.listen();
    const createdLinks = [];
    const origPublicDir = hub.config.publicDir;

    try {
      const outsideDir = path.join(tmp, 'outside-secret');
      fs.mkdirSync(outsideDir, { recursive: true });
      const outsideFile = path.join(outsideDir, 'outside.secret');
      const canary = `STATIC_SYMLINK_CANARY_${token}`;
      fs.writeFileSync(outsideFile, canary, 'utf8');

      // Prefer an isolated temp publicDir when serveStaticAsset reads config.publicDir dynamically;
      // fall back to uniquely-named temp symlinks inside origPublicDir/assets if publicRoot was hoisted.
      const tempPublic = path.join(tmp, 'temp-public');
      fs.mkdirSync(path.join(tempPublic, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(tempPublic, 'assets', 'probe.js'), '/* probe */\n', 'utf8');
      hub.config.publicDir = tempPublic;
      const probeRes = await fetch(`${baseUrl}/assets/probe.js`);
      let activePublicDir = tempPublic;
      if (probeRes.status !== 200) {
        hub.config.publicDir = origPublicDir;
        activePublicDir = origPublicDir;
      }

      const tag = `_proptest_ce11_${process.pid}_${Date.now()}`;
      const assetsDir = path.join(activePublicDir, 'assets');
      const cases = [];

      const fileLinkName = `${tag}_leak.js`;
      const fileLinkPath = path.join(assetsDir, fileLinkName);
      try {
        fs.symlinkSync(outsideFile, fileLinkPath, 'file');
        createdLinks.push(fileLinkPath);
        cases.push(`/assets/${fileLinkName}`);
      } catch {
        /* unprivileged Windows cannot create file symlinks */
      }

      const dirLinkName = `${tag}_dir`;
      const dirLinkPath = path.join(assetsDir, dirLinkName);
      try {
        fs.symlinkSync(outsideDir, dirLinkPath, process.platform === 'win32' ? 'junction' : 'dir');
        createdLinks.push(dirLinkPath);
        cases.push(`/assets/${dirLinkName}/outside.secret`);
      } catch {
        /* skip if symlinks/junctions are disallowed */
      }

      if (cases.length > 0) {
        await forAllAsync(
          gen.pick(cases),
          async (symlinkUrl) => {
            const r = await fetch(`${baseUrl}${symlinkUrl}`);
            const body = await r.text();
            assert.ok(
              [400, 403, 404].includes(r.status),
              `static symlink escape ${symlinkUrl} returned HTTP ${r.status}`,
            );
            assert.ok(!body.includes(canary), `static symlink escape ${symlinkUrl} leaked outside file contents`);
          },
          { name: 'http-static-symlink-escape-ce11', trials: 20 },
        );
      }
    } finally {
      hub.config.publicDir = origPublicDir;
      for (const p of createdLinks) {
        try {
          fs.rmSync(p, { force: true, recursive: true });
        } catch {
          /* ignore */
        }
      }
      await hub.close();
      rmDirSafe(tmp);
    }
  });

  it('blocks symlinked backup files in resolveBackupFile and /api/backups/:name/download (CE-12)', async () => {
    const tmp = makeTempDir('backup-symlink');
    const token = 'ahub_proptest_backup_fixture_token_001';
    const hub = createHubServer({
      port: 0,
      dataDir: tmp,
      token,
      runnersEnabled: false,
      automationsAutoStart: false,
    });
    const { url: baseUrl } = await hub.listen();

    try {
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      assert.equal(loginRes.status, 200);
      const ownerCookie = String(loginRes.headers.get('set-cookie') || '').split(';')[0];

      const backupsDir = path.join(tmp, 'backups');
      fs.mkdirSync(backupsDir, { recursive: true });
      const secretTokenPath = path.join(tmp, 'secret.token');
      if (!fs.existsSync(secretTokenPath)) fs.writeFileSync(secretTokenPath, `${token}\n`, 'utf8');
      assert.ok(fs.existsSync(secretTokenPath), 'expected secret.token in hub dataDir');

      const linkNames = ['evil.sqlite', 'leak-1.sqlite', 'backup_sym.sqlite'];
      const createdNames = [];
      for (const name of linkNames) {
        try {
          fs.symlinkSync(secretTokenPath, path.join(backupsDir, name), 'file');
          createdNames.push(name);
        } catch {
          /* skip if unprivileged Windows forbids file symlinks */
        }
      }

      if (createdNames.length > 0) {
        await forAllAsync(
          gen.pick(createdNames),
          async (symName) => {
            let resolved = null;
            let threw = false;
            try {
              resolved = hub.db.resolveBackupFile(backupsDir, symName);
            } catch {
              threw = true;
            }
            assert.ok(
              threw || resolved === null,
              `resolveBackupFile followed symlink '${symName}' -> ${JSON.stringify(resolved)}`,
            );

            const dlRes = await fetch(`${baseUrl}/api/backups/${encodeURIComponent(symName)}/download`, {
              headers: { Cookie: ownerCookie },
            });
            const body = await dlRes.text();
            assert.ok(
              [400, 403, 404].includes(dlRes.status),
              `backup symlink download '${symName}' returned HTTP ${dlRes.status}`,
            );
            assert.ok(!body.includes(token), `backup symlink download '${symName}' leaked secret.token!`);
          },
          { name: 'http-backup-symlink-escape-ce12', trials: 20 },
        );
      }
    } finally {
      await hub.close();
      rmDirSafe(tmp);
    }
  });
});

describe('Bug Class #21: FTS5 query injection & malformed query resilience (src/db.mjs, src/runners/store.mjs)', () => {
  it('buildSafeFtsQuery, searchMessages, searchFindings, recallMemory & RunnerStore.listMemory never throw on adversarial FTS5/SQL queries', () => {
    const db = new HubDB(':memory:');
    const store = new RunnerStore(db);
    try {
      db.postMessage({ channel: 'general', sender: 'human', body: 'Hello C++ #191 E:\\path\\file.js 中文搜索 🚀' });
      db.logFinding({ contest: 'audit', title: 'Reentrancy in vault', root_cause: 'Missing guard' });
      db.saveMemory({ owner: 'claude', scope: 'shared', content: 'Remember to check C++ templates' });
      store.addMemory({ agent_id: 'claude', owner_uid: 'uid_1', scope: 'shared', content: 'FTS5 safety test note' });

      const countBefore = db.db.prepare('SELECT COUNT(*) AS c FROM messages').get().c;

      forAll(
        gen.oneOf(gen.adversarialFts(), gen.unicodeString({ min: 0, max: 120 })),
        (query) => {
          const safe = buildSafeFtsQuery(query);
          assert.equal(typeof safe, 'string');

          const msgs = db.readMessages({ query, limit: 10 });
          assert.ok(Array.isArray(msgs));

          const findings = db.searchFindings({ query, limit: 10 });
          assert.ok(Array.isArray(findings));

          const mems = db.recallMemory({ agent: 'claude', query, limit: 10 });
          assert.ok(Array.isArray(mems));

          const rMems = store.listMemory('uid_1', { query, limit: 10 });
          assert.ok(Array.isArray(rMems));
        },
        { name: 'fts5-injection-and-malformed-queries', trials: 150 },
      );

      const countAfter = db.db.prepare('SELECT COUNT(*) AS c FROM messages').get().c;
      assert.equal(countAfter, countBefore, 'adversarial query must never mutate or drop messages table');
    } finally {
      db.close();
    }
  });
});

describe('Bug Class #22: Room ownership lock prevents startup recovery interference (#36, bb321a2, 5c214de)', () => {
  it('blocks a second server on the same dataDir with ROOM_IN_USE before startup recovery touches pending approvals or active runs', async () => {
    const tmp = makeTempDir('roomlock');
    const hub1 = createHubServer({
      port: 0,
      dataDir: tmp,
      runnersEnabled: true,
      automationsAutoStart: false,
    });
    await hub1.listen();

    try {
      const store1 = hub1.runtime.runner.store;
      // Seed an active run and a pending approval owned by hub1
      const run = store1.createRun({ agent_id: 'claude', channel: 'general', trigger_seq: 1, hop: 0 });
      store1.updateRun(run.id, { status: 'running' });
      const appr = store1.createApproval({
        id: 'apr_live_lock_test',
        run_id: run.id,
        agent_id: 'claude',
        tool_name: 'Bash',
        summary: 'echo hi',
        input: { command: 'echo hi' },
      });
      assert.equal(appr.status, 'pending');

      // Repeated duplicate startup attempts MUST all fail with ROOM_IN_USE and NEVER mutate hub1's live DB state!
      for (let attempt = 0; attempt < 15; attempt++) {
        assert.throws(
          () => createHubServer({ port: 0, dataDir: tmp, runnersEnabled: true, automationsAutoStart: false }),
          (err) => err?.code === 'ROOM_IN_USE',
          `attempt ${attempt} must fail with ROOM_IN_USE`,
        );
        assert.equal(store1.getRun(run.id).status, 'running', 'duplicate startup interrupted active run!');
        assert.equal(store1.getApproval(appr.id).status, 'pending', 'duplicate startup expired pending approval!');
      }
    } finally {
      await hub1.close();
    }

    // Once hub1 stops, a restarted server acquires ownership cleanly and runs startup recovery
    const hub2 = createHubServer({ port: 0, dataDir: tmp, runnersEnabled: true, automationsAutoStart: false });
    await hub2.listen();
    try {
      assert.equal(hub2.runtime.runner.store.getApproval('apr_live_lock_test').status, 'expired');
    } finally {
      await hub2.close();
      rmDirSafe(tmp);
    }
  });
});

describe('Bug Class #23: SSRF guards, visual HTML sanitizer, SHA-256 audit chain & protected shell guard', () => {
  it('isPrivateOrReservedIp, validateWebhookUrl & validateBrowserUrl block all private/link-local/metadata/non-http(s) SSRF targets', () => {
    forAll(
      gen.privateOrReservedIp(),
      (ip) => {
        assert.equal(isPrivateOrReservedIp(ip), true, `private/reserved IP '${ip}' was not flagged`);
      },
      { name: 'ssrf-private-ip-detection', trials: 200 },
    );

    forAll(
      gen.ssrfUrl(),
      (url) => {
        assert.throws(() => validateWebhookUrl(url), `validateWebhookUrl accepted SSRF URL: ${url}`);
        // Default loopback-only browser mode blocks ALL non-loopback / private / dangerous URLs
        assert.throws(() => validateBrowserUrl(url, { allowRemote: false }), `validateBrowserUrl(local) accepted URL: ${url}`);
      },
      { name: 'ssrf-url-rejection', trials: 180 },
    );

    // Even with allowRemote: true, cloud metadata, link-local, 0.0.0.0, credentials and non-http(s) remain unconditionally blocked
    forAll(
      gen.pick([
        'http://169.254.169.254/latest/meta-data',
        'https://169.254.170.2/v2/credentials',
        'http://0.0.0.0:8080/',
        'https://metadata.google.internal/computeMetadata/v1/',
        'http://[fe80::1]/x',
        'http://[::ffff:169.254.169.254]/x',
        'file:///etc/passwd',
        'javascript:alert(1)',
        'data:text/html,hi',
        'chrome://settings',
        'https://user:pass@example.com/',
      ]),
      (url) => {
        assert.throws(() => validateBrowserUrl(url, { allowRemote: true }), `validateBrowserUrl(remote) accepted blocked URL: ${url}`);
      },
      { name: 'browser-url-unconditional-blocks', trials: 100 },
    );
  });

  it('renderSafeVisualHtml strips all scripts, event handlers, iframes, objects, foreignObjects and javascript:/external URLs', () => {
    forAll(
      gen.record({
        payload: gen.adversarialHtml(),
        asSvg: gen.bool(0.5),
        title: gen.adversarialHtml(),
      }),
      ({ payload, asSvg, title }) => {
        const html = renderSafeVisualHtml(asSvg ? { title, svg: payload } : { title, html: payload });
        // Inspect the rendered body (after the static trusted <style> block)
        const bodyStart = html.indexOf('<body>');
        assert.ok(bodyStart > 0);
        const body = html.slice(bodyStart);
        for (const m of body.matchAll(/<\/?([a-zA-Z0-9:-]+)([^>]*)>/g)) {
          const tag = m[1].toLowerCase();
          const attrs = m[2] || '';
          assert.ok(
            !['script', 'iframe', 'object', 'embed', 'foreignobject', 'link', 'meta', 'base'].includes(tag),
            `dangerous tag <${tag}> survived visual sanitizer in: ${body}`,
          );
          assert.ok(!/\son[a-z]+\s*=/i.test(attrs), `event handler attribute survived in <${tag}${attrs}>`);
          assert.ok(!/(?:javascript|vbscript|data\s*:\s*text\/html)/i.test(attrs), `dangerous URI survived in <${tag}${attrs}>`);
          assert.ok(!/https?:\/\//i.test(attrs), `external URL attribute survived in <${tag}${attrs}>`);
        }
        // Any sanitized <style> block inside body must have external url(...) / @import stripped
        for (const sm of body.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) {
          assert.ok(!/url\s*\(/i.test(sm[1]), `external url() survived inside <style>: ${sm[1]}`);
          assert.ok(!/@import/i.test(sm[1]), `@import survived inside <style>: ${sm[1]}`);
        }
      },
      { name: 'visual-html-sanitizer', trials: 150 },
    );
  });

  it('buildAuditChainJsonl redacts secrets, verifies intact chains, and detects any tampering or dropped record', () => {
    const SECRET_SAMPLES = [
      'sk-ant-api03-1234567890abcdefghijklmnopqrstuvwxyz123456',
      'ghp_1234567890abcdefghijklmnopqrstuvwxyz1234',
      'sk-proj-abcdefghijklmnopqrstuvwxyz1234567890',
    ];

    forAll(
      gen.record({
        count: gen.int(1, 12),
        secret: gen.pick(SECRET_SAMPLES),
        tamperIdx: gen.int(0, 11),
      }),
      ({ count, secret, tamperIdx }) => {
        const messages = [];
        for (let i = 0; i < count; i++) {
          messages.push({
            seq: i + 1,
            channel: 'general',
            sender: i % 2 === 0 ? 'human' : 'claude',
            kind: 'chat',
            subject: `s-${i}`,
            body: i === 0 ? `token leaked: ${secret}` : `message body ${i}`,
            created_at: `2026-12-13T00:00:${String(i).padStart(2, '0')}Z`,
          });
        }
        const jsonl = buildAuditChainJsonl(messages, { hubName: 'Test', workspaceId: 'default', redact: true });
        assert.ok(!jsonl.includes(secret), 'audit chain failed to redact secret');

        const verified = verifyAuditChainJsonl(jsonl);
        assert.equal(verified.ok, true, `valid audit chain failed verification: ${verified.error}`);
        assert.equal(verified.entries, count);

        // Tamper one message line -> verification MUST fail (manifest is the final line)
        const lines = jsonl.trim().split('\n');
        const msgLineIdx = Math.min(tamperIdx, count - 1);
        const obj = JSON.parse(lines[msgLineIdx]);
        obj.body = `${obj.body} TAMPERED`;
        lines[msgLineIdx] = JSON.stringify(obj);
        const tampered = verifyAuditChainJsonl(`${lines.join('\n')}\n`);
        assert.equal(tampered.ok, false, 'tampered audit chain was accepted as valid');
      },
      { name: 'audit-chain-redaction-and-tamper-detection', trials: 100 },
    );
  });

  it('protectedReason, planModeBlockReason & evaluateAutoSafe block dangerous/mutating commands even through Windows shell wrappers', () => {
    const protectedCmds = [
      'git push origin main',
      'git push --force',
      'npm publish',
      'cargo publish',
      'gh pr merge 42',
    ];
    const wrappers = [
      (c) => c,
      (c) => `pwsh.exe -NoProfile -Command "${c}"`,
      (c) => `powershell -Command "${c}"`,
      (c) => `cmd.exe /c ${c}`,
      (c) => `echo ok && ${c}`,
      (c) => `ls; ${c}`,
    ];

    forAll(
      gen.record({
        cmd: gen.pick(protectedCmds),
        wrap: gen.pick(wrappers),
        tool: gen.pick(['Bash', 'PowerShell', 'shell', 'run_command']),
      }),
      ({ cmd, wrap, tool }) => {
        const wrapped = wrap(cmd);
        assert.equal(typeof unwrapWindowsShellCommand(wrapped), 'string');
        assert.ok(protectedReason(tool, { command: wrapped }), `protectedReason missed '${wrapped}'`);
        assert.ok(planModeBlockReason(tool, { command: wrapped }), `planModeBlockReason missed '${wrapped}'`);
        const decision = evaluateAutoSafe(tool, { command: wrapped }, { allowedRoots: ['/repo'], cwd: '/repo' });
        assert.notEqual(decision.decision, 'allow', `auto_safe allowed protected command '${wrapped}'`);
      },
      { name: 'protected-shell-command-guard', trials: 120 },
    );
  });
});
