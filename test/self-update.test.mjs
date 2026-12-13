/**
 * Unit & E2E tests for 1-click GitHub self-update (`src/self-update.mjs`,
 * `GET /api/about`, `GET /api/about/check-update`, `POST /api/about/update`,
 * and About/Settings UI controls).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  detectSelfUpdateMode,
  parseSha256Sums,
  resolveInstallerAssetName,
  runGitExec,
} from '../src/self-update.mjs';
import { createHubServer } from '../src/server.mjs';
import { renderToolsSettingsTab } from '../src/public/assets/settings.js';

function mkTmp(prefix = 'ahub-selfupd-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    /* ignore late Windows handle release */
  }
}

function gitSync(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function makeLocalGitPair(tmpRoot) {
  const remoteDir = path.join(tmpRoot, 'remote.git');
  const seedDir = path.join(tmpRoot, 'seed');
  const cloneDir = path.join(tmpRoot, 'checkout');
  fs.mkdirSync(remoteDir, { recursive: true });
  fs.mkdirSync(seedDir, { recursive: true });

  gitSync(['init', '--bare', '-b', 'main'], remoteDir);
  gitSync(['init', '-b', 'main'], seedDir);
  gitSync(['config', 'user.email', 'test@agent-hub.local'], seedDir);
  gitSync(['config', 'user.name', 'Agent Hub Test'], seedDir);
  fs.writeFileSync(path.join(seedDir, 'package.json'), JSON.stringify({ name: 'agent-hub', version: '4.3.0' }, null, 2));
  fs.writeFileSync(path.join(seedDir, 'README.md'), '# Initial\n', 'utf8');
  gitSync(['add', '.'], seedDir);
  gitSync(['commit', '-m', 'Initial v4.3.0'], seedDir);
  gitSync(['remote', 'add', 'origin', remoteDir], seedDir);
  gitSync(['push', '-u', 'origin', 'main'], seedDir);

  gitSync(['clone', remoteDir, cloneDir], tmpRoot);
  gitSync(['config', 'user.email', 'test@agent-hub.local'], cloneDir);
  gitSync(['config', 'user.name', 'Agent Hub Test'], cloneDir);
  return { remoteDir, seedDir, cloneDir };
}

test('self-update helpers resolve platform installer names and parse SHA256SUMS.txt', () => {
  assert.equal(resolveInstallerAssetName('4.3.0', 'win32', 'x64'), 'Agent.Hub_4.3.0_x64-setup.exe');
  assert.equal(resolveInstallerAssetName('v4.3.0', 'darwin', 'arm64'), 'Agent.Hub_4.3.0_universal.dmg');
  assert.equal(resolveInstallerAssetName('4.3.0', 'linux', 'x64'), 'Agent.Hub_4.3.0_amd64.AppImage');
  assert.equal(resolveInstallerAssetName('bad-ver', 'win32', 'x64'), null);
  assert.equal(resolveInstallerAssetName('4.3.0', 'freebsd', 'x64'), null);

  const hashA = 'a'.repeat(64);
  const hashB = 'b'.repeat(64);
  const sums = parseSha256Sums(`# comment\n${hashA}  Agent.Hub_4.3.0_x64-setup.exe\n${hashB} *Agent.Hub_4.3.0_universal.dmg\ninvalid line\n`);
  assert.equal(sums.get('Agent.Hub_4.3.0_x64-setup.exe'), hashA);
  assert.equal(sums.get('Agent.Hub_4.3.0_universal.dmg'), hashB);
  assert.equal(sums.size, 2);
});

test('POST /api/about/update in Git mode backs up SQLite, fast-forwards safely, preserves untracked files, and blocks 403/dirty/diverged', async () => {
  const tmp = mkTmp('ahub-git-upd-');
  const dataDir = path.join(tmp, 'data');
  const { seedDir, cloneDir } = makeLocalGitPair(tmp);
  // Untracked local user script that must NEVER be touched by update
  const untrackedPath = path.join(cloneDir, 'watch_local.py');
  fs.writeFileSync(untrackedPath, 'print("keep me")\n', 'utf8');

  const token = 'ahub_selfupdate_test_token_001';
  let restartCalls = 0;
  const mockFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      tag_name: 'v4.3.0',
      html_url: 'https://github.com/ichikuruma22-star/agent-hub/releases/tag/v4.3.0',
      published_at: '2026-12-13T00:00:00Z',
    }),
  });

  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    token,
    runnersEnabled: false,
    automationsAutoStart: false,
    bridgeEnabled: false,
    fetchImpl: mockFetch,
    selfUpdateRootDir: cloneDir,
    selfUpdateBundled: false,
    selfUpdateGitRunner: runGitExec,
    onSelfRestart: () => { restartCalls += 1; },
  });
  const { url } = await hub.listen();

  try {
    const loginRes = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    assert.equal(loginRes.status, 200);
    const ownerCookie = String(loginRes.headers.get('set-cookie') || '').split(';')[0];
    const ownerHeaders = { Cookie: ownerCookie, 'Content-Type': 'application/json' };

    // 1. Auth boundaries: teammate & scoped token MUST be rejected with 403
    const invite = hub.db.createHumanInvite({ handle: 'guest-mate', display_name: 'Guest', ttl_hours: 24 });
    const scoped = hub.db.createParticipantToken({ agent_id: 'codex', label: 'scoped' });

    const teammateRes = await fetch(`${url}/api/about/update`, {
      method: 'POST',
      headers: { 'X-Invite-Token': invite.raw_token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ restart: true }),
    });
    assert.equal(teammateRes.status, 403);

    const scopedRes = await fetch(`${url}/api/about/update`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${scoped.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ restart: true }),
    });
    assert.equal(scopedRes.status, 403);

    // 2. GET /api/about reports git checkout mode cleanly
    const about = await (await fetch(`${url}/api/about`, { headers: ownerHeaders })).json();
    assert.equal(about.install_mode, 'git');
    assert.equal(about.can_self_update, true);
    assert.equal(about.git_branch, 'main');
    assert.equal(about.dirty_tracked_count, 0);

    // 3. Push a newer commit to remote and verify check-update detects it
    fs.writeFileSync(path.join(seedDir, 'package.json'), JSON.stringify({ name: 'agent-hub', version: '4.4.0' }, null, 2));
    fs.writeFileSync(path.join(seedDir, 'README.md'), '# Updated to 4.4.0\n', 'utf8');
    gitSync(['add', '.'], seedDir);
    gitSync(['commit', '-m', 'Bump to 4.4.0'], seedDir);
    gitSync(['push', 'origin', 'main'], seedDir);

    const chk = await (await fetch(`${url}/api/about/check-update`, { headers: ownerHeaders })).json();
    assert.equal(chk.ok, true);
    assert.equal(chk.install_mode, 'git');
    assert.equal(chk.git_update_available, true);
    assert.equal(chk.update_available, true);

    // 4. Dirty tracked file blocks update cleanly with 409
    fs.writeFileSync(path.join(cloneDir, 'README.md'), '# Local dirty edit\n', 'utf8');
    const dirtyRes = await fetch(`${url}/api/about/update`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ restart: true }),
    });
    assert.equal(dirtyRes.status, 409);
    const dirtyErr = await dirtyRes.json();
    assert.match(dirtyErr.error, /tracked files/i);
    assert.equal(restartCalls, 0);
    gitSync(['checkout', '--', 'README.md'], cloneDir);

    // 5. Clean pull succeeds, creates verified SQLite backup, preserves untracked file, schedules restart
    const updRes = await fetch(`${url}/api/about/update`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ restart: true }),
    });
    assert.equal(updRes.status, 200);
    const upd = await updRes.json();
    assert.equal(upd.ok, true);
    assert.equal(upd.mode, 'git');
    assert.equal(upd.updated, true);
    assert.equal(upd.commits_pulled, 1);
    assert.equal(upd.to_version, '4.4.0');
    assert.equal(upd.restarting, true);
    assert.equal(upd.backup?.integrity, 'ok');
    assert.equal(restartCalls, 1);
    assert.equal(fs.readFileSync(untrackedPath, 'utf8').trim(), 'print("keep me")');
    assert.equal(fs.readFileSync(path.join(cloneDir, 'README.md'), 'utf8').trim(), '# Updated to 4.4.0');

    // 6. Calling update again returns already_up_to_date without restarting
    const again = await (await fetch(`${url}/api/about/update`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ restart: true }),
    })).json();
    assert.equal(again.ok, true);
    assert.equal(again.updated, false);
    assert.equal(again.already_up_to_date, true);
    assert.equal(again.restarting, false);
    assert.equal(restartCalls, 1);

    // 7. Diverged branch is rejected cleanly with 409 (never force-overwrites)
    fs.writeFileSync(path.join(cloneDir, 'README.md'), '# Local commit\n', 'utf8');
    gitSync(['add', 'README.md'], cloneDir);
    gitSync(['commit', '-m', 'Local diverged commit'], cloneDir);
    fs.writeFileSync(path.join(seedDir, 'README.md'), '# Remote diverged commit\n', 'utf8');
    gitSync(['add', 'README.md'], seedDir);
    gitSync(['commit', '-m', 'Remote diverged commit'], seedDir);
    gitSync(['push', 'origin', 'main'], seedDir);

    const divRes = await fetch(`${url}/api/about/update`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ restart: true }),
    });
    assert.equal(divRes.status, 409);
    const divErr = await divRes.json();
    assert.match(divErr.error, /diverged/i);
  } finally {
    await hub.close();
    rmSafe(tmp);
  }
});

test('POST /api/about/update in bundled installer mode verifies SHA-256 against SHA256SUMS.txt and fails closed on mismatch', async () => {
  const tmp = mkTmp('ahub-inst-upd-');
  const dataDir = path.join(tmp, 'data');
  const outRoot = path.join(tmp, 'downloads');
  fs.mkdirSync(outRoot, { recursive: true });
  const token = 'ahub_installer_test_token_001';

  const goodBytes = Buffer.from('MZ-fake-signed-agent-hub-installer-payload-v9.9.9');
  const goodSha = crypto.createHash('sha256').update(goodBytes).digest('hex');
  const badBytes = Buffer.from('TAMPERED-PAYLOAD');
  let serveTampered = false;
  const launchedPaths = [];

  const mockFetch = async (targetUrl) => {
    const u = String(targetUrl);
    if (u.endsWith('/releases/latest')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          tag_name: 'v9.9.9',
          html_url: 'https://github.com/ichikuruma22-star/agent-hub/releases/tag/v9.9.9',
          published_at: '2026-12-13T00:00:00Z',
        }),
      };
    }
    if (u.endsWith('/v9.9.9/SHA256SUMS.txt')) {
      return {
        ok: true,
        status: 200,
        text: async () => `${goodSha}  Agent.Hub_9.9.9_x64-setup.exe\n`,
      };
    }
    if (u.endsWith('/v9.9.9/Agent.Hub_9.9.9_x64-setup.exe')) {
      const payload = serveTampered ? badBytes : goodBytes;
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength),
      };
    }
    return { ok: false, status: 404, text: async () => 'not found' };
  };

  const hub = createHubServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    token,
    runnersEnabled: false,
    automationsAutoStart: false,
    bridgeEnabled: false,
    fetchImpl: mockFetch,
    selfUpdateBundled: true,
    selfUpdatePlatform: 'win32',
    selfUpdateArch: 'x64',
    selfUpdateTempRoot: outRoot,
    selfUpdateLaunchInstaller: (filePath) => {
      launchedPaths.push(filePath);
      return true;
    },
  });
  const { url } = await hub.listen();

  try {
    const loginRes = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    const ownerCookie = String(loginRes.headers.get('set-cookie') || '').split(';')[0];
    const ownerHeaders = { Cookie: ownerCookie, 'Content-Type': 'application/json' };

    // 1. Tampered payload MUST fail closed with 502 and never launch
    serveTampered = true;
    const badRes = await fetch(`${url}/api/about/update`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(badRes.status, 502);
    const badErr = await badRes.json();
    assert.match(badErr.error, /SHA-256 verification failed/i);
    assert.equal(launchedPaths.length, 0);

    // 2. Valid SHA-256 succeeds, creates SQLite backup, writes file, and launches installer
    serveTampered = false;
    const okRes = await fetch(`${url}/api/about/update`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(okRes.status, 200);
    const body = await okRes.json();
    assert.equal(body.ok, true);
    assert.equal(body.mode, 'installer');
    assert.equal(body.updated, true);
    assert.equal(body.to_version, '9.9.9');
    assert.equal(body.sha256, goodSha);
    assert.equal(body.launched, true);
    assert.equal(body.backup?.integrity, 'ok');
    assert.equal(launchedPaths.length, 1);
    assert.ok(fs.existsSync(launchedPaths[0]));
  } finally {
    await hub.close();
    rmSafe(tmp);
  }
});

test('Settings Tools & Updates tab renders Agent Hub Update from GitHub card for owner only and preserves strict CSP', async () => {
  const ownerHtml = renderToolsSettingsTab({
    runnersEnabled: false,
    hubVersion: '4.3.0',
    aboutInfo: { version: '4.3.0', install_mode: 'git', git_branch: 'main', git_head: 'cfeb88f' },
    isOwner: true,
  });
  assert.ok(ownerHtml.includes('data-hub-check-update="1"'));
  assert.ok(ownerHtml.includes('data-hub-apply-update="1"'));
  assert.ok(ownerHtml.includes('Update from GitHub'));
  assert.ok(ownerHtml.includes('Git checkout (main @ cfeb88f)'));
  assert.ok(!/\son[a-z]+=/i.test(ownerHtml));
  assert.ok(!/\sstyle=/i.test(ownerHtml));

  const mateHtml = renderToolsSettingsTab({ runnersEnabled: false, hubVersion: '4.3.0', isOwner: false });
  assert.ok(!mateHtml.includes('data-hub-apply-update'));

  const mode = await detectSelfUpdateMode('', { isBundledRuntime: true, platform: 'win32', arch: 'x64' });
  assert.equal(mode.mode, 'installer');
  assert.equal(mode.supported, true);
});
