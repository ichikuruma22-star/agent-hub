/**
 * Zero-dependency 1-click self-update engine for Agent Hub.
 *
 * Supports two installation modes cleanly:
 *   1. Git checkout (`mode: 'git'`):
 *      - Requires a named branch + `origin` remote and clean tracked files
 *        (untracked user scripts and `data/` are strictly preserved).
 *      - Takes a verified online SQLite backup (`VACUUM INTO`) before pulling.
 *      - Runs `git fetch origin --tags` + fast-forward check + `git pull --ff-only`.
 *      - Optionally schedules a clean detached restart so the room reloads on the new code.
 *   2. Bundled Desktop / non-git install (`mode: 'installer'`):
 *      - Takes a verified online SQLite backup before downloading.
 *      - Downloads the official GitHub Release installer + `SHA256SUMS.txt`.
 *      - Strictly verifies SHA-256 before launching or exposing the installer.
 */
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const RELEASE_DOWNLOAD_BASE = 'https://github.com/ichikuruma22-star/agent-hub/releases/download';
const VALID_BRANCH_RE = /^[A-Za-z0-9._][A-Za-z0-9._/-]{0,119}$/;
const VALID_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA256_LINE_RE = /^([0-9a-f]{64})\s+\*?(\S+)$/i;
const MAX_INSTALLER_BYTES = 200 * 1024 * 1024;

function statusErr(status, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  Object.assign(err, extra);
  return err;
}

export function runGitExec(args, { cwd, timeoutMs = 20_000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
      },
      (err, stdout, stderr) => {
        if (err) {
          const e = new Error(String(stderr || err.message || 'git command failed').trim());
          e.code = err.code;
          e.stdout = String(stdout || '');
          e.stderr = String(stderr || '');
          reject(e);
          return;
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      },
    );
  });
}

export function resolveInstallerAssetName(version, platform = process.platform, arch = process.arch) {
  const cleanVer = String(version || '').trim().replace(/^v/i, '');
  if (!VALID_SEMVER_RE.test(cleanVer)) return null;
  if (platform === 'win32' && arch === 'x64') return `Agent.Hub_${cleanVer}_x64-setup.exe`;
  if (platform === 'darwin') return `Agent.Hub_${cleanVer}_universal.dmg`;
  if (platform === 'linux' && arch === 'x64') return `Agent.Hub_${cleanVer}_amd64.AppImage`;
  return null;
}

export function parseSha256Sums(text) {
  const map = new Map();
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = SHA256_LINE_RE.exec(line);
    if (m) map.set(m[2], m[1].toLowerCase());
  }
  return map;
}

function readPackageVersion(rootDir) {
  try {
    const raw = fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return typeof parsed?.version === 'string' ? parsed.version.trim() : '';
  } catch {
    return '';
  }
}

function isSafeBranchName(branch) {
  return Boolean(
    branch &&
    VALID_BRANCH_RE.test(branch) &&
    !branch.includes('..') &&
    !branch.startsWith('-') &&
    !branch.endsWith('/') &&
    !branch.endsWith('.lock'),
  );
}

export async function detectSelfUpdateMode(
  rootDir,
  { isBundledRuntime = false, platform = process.platform, arch = process.arch, gitRunner = runGitExec } = {},
) {
  if (!isBundledRuntime && rootDir) {
    try {
      const inside = await gitRunner(['rev-parse', '--is-inside-work-tree'], { cwd: rootDir, timeoutMs: 4000 });
      if (inside.stdout.trim() === 'true') {
        const headRes = await gitRunner(['rev-parse', 'HEAD'], { cwd: rootDir, timeoutMs: 4000 });
        const head = headRes.stdout.trim();
        let branch = '';
        try {
          branch = (await gitRunner(['symbolic-ref', '--short', 'HEAD'], { cwd: rootDir, timeoutMs: 4000 })).stdout.trim();
        } catch {
          branch = '';
        }
        let remoteUrl = '';
        try {
          remoteUrl = (await gitRunner(['config', '--get', 'remote.origin.url'], { cwd: rootDir, timeoutMs: 4000 })).stdout.trim();
        } catch {
          remoteUrl = '';
        }
        let dirtyFiles = [];
        try {
          const st = await gitRunner(['status', '--porcelain', '--untracked-files=no'], { cwd: rootDir, timeoutMs: 4000 });
          dirtyFiles = st.stdout
            .split(/\r?\n/)
            .map((l) => l.trimEnd())
            .filter(Boolean)
            .map((l) => l.slice(3).trim())
            .slice(0, 20);
        } catch {
          dirtyFiles = [];
        }
        const safeBranch = isSafeBranchName(branch);
        return {
          mode: 'git',
          supported: Boolean(safeBranch && remoteUrl),
          branch: safeBranch ? branch : null,
          head,
          short_head: head.slice(0, 7),
          remote_url: remoteUrl || null,
          dirty_tracked_count: dirtyFiles.length,
          dirty_tracked_files: dirtyFiles,
          reason: !safeBranch
            ? 'Repository is on a detached HEAD; switch to a branch (for example main) to update from GitHub.'
            : !remoteUrl
              ? 'No origin remote is configured for this checkout.'
              : null,
        };
      }
    } catch {
      /* Not a git checkout; fall through to installer mode */
    }
  }

  const probeAsset = resolveInstallerAssetName('0.0.0', platform, arch);
  return {
    mode: probeAsset ? 'installer' : 'manual',
    supported: Boolean(probeAsset),
    platform,
    arch,
    reason: probeAsset ? null : `Automatic installer download is not configured for ${platform}/${arch}.`,
  };
}

export async function checkRemoteGitHead(rootDir, branch, { gitRunner = runGitExec } = {}) {
  if (!rootDir || !isSafeBranchName(branch)) return null;
  try {
    const res = await gitRunner(['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], {
      cwd: rootDir,
      timeoutMs: 4500,
    });
    const first = res.stdout.trim().split(/\s+/)[0] || '';
    if (!/^[0-9a-f]{40}$/i.test(first)) return null;
    return first.toLowerCase();
  } catch {
    return null;
  }
}

export async function performGitSelfUpdate({
  rootDir,
  currentVersion = '',
  gitRunner = runGitExec,
  createBackup,
} = {}) {
  const info = await detectSelfUpdateMode(rootDir, { isBundledRuntime: false, gitRunner });
  if (info.mode !== 'git') {
    throw statusErr(400, 'This installation is not a Git checkout.');
  }
  if (!info.supported || !info.branch) {
    throw statusErr(409, info.reason || 'Git checkout is not ready for automatic updates.');
  }
  if (info.dirty_tracked_count > 0) {
    const preview = info.dirty_tracked_files.slice(0, 5).join(', ');
    throw statusErr(
      409,
      `Commit or stash local changes in tracked files before updating (${info.dirty_tracked_count}: ${preview}). Untracked scripts and data/ are preserved automatically.`,
      { dirty_files: info.dirty_tracked_files },
    );
  }

  let backup = null;
  if (typeof createBackup === 'function') {
    backup = createBackup();
    if (!backup || backup.integrity !== 'ok') {
      throw statusErr(500, 'Pre-update SQLite backup failed integrity check; aborting update.');
    }
  }

  const branch = info.branch;
  const fromSha = info.head;
  const fromVersion = readPackageVersion(rootDir) || currentVersion;

  try {
    await gitRunner(['fetch', 'origin', '--tags'], { cwd: rootDir, timeoutMs: 25_000 });
  } catch (err) {
    throw statusErr(502, `Could not fetch from GitHub origin: ${err.message || 'network error'}`);
  }

  const remoteRef = `refs/remotes/origin/${branch}`;
  let remoteSha = '';
  try {
    remoteSha = (await gitRunner(['rev-parse', '--verify', remoteRef], { cwd: rootDir, timeoutMs: 5000 })).stdout.trim();
  } catch {
    throw statusErr(409, `Remote branch origin/${branch} was not found on GitHub.`);
  }

  if (remoteSha === fromSha) {
    return {
      ok: true,
      mode: 'git',
      updated: false,
      already_up_to_date: true,
      branch,
      from_version: fromVersion,
      to_version: fromVersion,
      from_sha: fromSha.slice(0, 7),
      to_sha: fromSha.slice(0, 7),
      commits_pulled: 0,
      commits: [],
      backup,
    };
  }

  let canFastForward = false;
  try {
    await gitRunner(['merge-base', '--is-ancestor', fromSha, remoteSha], { cwd: rootDir, timeoutMs: 5000 });
    canFastForward = true;
  } catch {
    canFastForward = false;
  }
  if (!canFastForward) {
    throw statusErr(
      409,
      `Local branch '${branch}' has diverged from origin/${branch}. Merge or rebase manually so local commits are never overwritten.`,
    );
  }

  let commitsPulled = 0;
  let commits = [];
  try {
    const countRes = await gitRunner(['rev-list', '--count', `${fromSha}..${remoteSha}`], { cwd: rootDir, timeoutMs: 5000 });
    commitsPulled = Math.max(0, Number.parseInt(countRes.stdout.trim(), 10) || 0);
    const logRes = await gitRunner(['log', '--oneline', '-n', '10', `${fromSha}..${remoteSha}`], { cwd: rootDir, timeoutMs: 5000 });
    commits = logRes.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  } catch {
    /* non-fatal metadata */
  }

  try {
    await gitRunner(['pull', '--ff-only', 'origin', branch], { cwd: rootDir, timeoutMs: 25_000 });
  } catch (err) {
    throw statusErr(409, `Fast-forward pull failed: ${err.message || 'check git status'}`);
  }

  const toSha = (await gitRunner(['rev-parse', 'HEAD'], { cwd: rootDir, timeoutMs: 5000 })).stdout.trim();
  const toVersion = readPackageVersion(rootDir) || fromVersion;

  return {
    ok: true,
    mode: 'git',
    updated: toSha !== fromSha,
    already_up_to_date: toSha === fromSha,
    branch,
    from_version: fromVersion,
    to_version: toVersion,
    from_sha: fromSha.slice(0, 7),
    to_sha: toSha.slice(0, 7),
    commits_pulled: commitsPulled,
    commits,
    backup,
  };
}

function defaultLaunchInstaller(filePath, { platform = process.platform } = {}) {
  if (platform === 'win32') {
    const child = spawn(filePath, [], { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    return true;
  }
  if (platform === 'darwin') {
    const child = spawn('open', [filePath], { detached: true, stdio: 'ignore' });
    child.unref();
    return true;
  }
  return false;
}

export async function performInstallerSelfUpdate({
  version,
  currentVersion = '',
  platform = process.platform,
  arch = process.arch,
  fetchImpl = globalThis.fetch,
  downloadBaseUrl = RELEASE_DOWNLOAD_BASE,
  createBackup,
  launchInstaller = defaultLaunchInstaller,
  tempRoot = os.tmpdir(),
} = {}) {
  const cleanVer = String(version || '').trim().replace(/^v/i, '');
  if (!VALID_SEMVER_RE.test(cleanVer)) {
    throw statusErr(400, 'Invalid target release version.');
  }
  const assetName = resolveInstallerAssetName(cleanVer, platform, arch);
  if (!assetName) {
    throw statusErr(400, `No automatic desktop installer is available for ${platform}/${arch}.`);
  }

  let backup = null;
  if (typeof createBackup === 'function') {
    backup = createBackup();
    if (!backup || backup.integrity !== 'ok') {
      throw statusErr(500, 'Pre-update SQLite backup failed integrity check; aborting update.');
    }
  }

  const base = `${String(downloadBaseUrl || RELEASE_DOWNLOAD_BASE).replace(/\/+$/, '')}/v${cleanVer}`;
  const sumsUrl = `${base}/SHA256SUMS.txt`;
  const assetUrl = `${base}/${assetName}`;

  const sumsRes = await fetchImpl(sumsUrl, {
    method: 'GET',
    headers: { 'User-Agent': `agent-hub/${currentVersion || '0.0.0'}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!sumsRes.ok) {
    throw statusErr(502, `Could not download SHA256SUMS.txt for v${cleanVer} (HTTP ${sumsRes.status}).`);
  }
  const sumsMap = parseSha256Sums(await sumsRes.text());
  const expectedSha = sumsMap.get(assetName);
  if (!expectedSha) {
    throw statusErr(502, `SHA256SUMS.txt for v${cleanVer} does not list ${assetName}.`);
  }

  const assetRes = await fetchImpl(assetUrl, {
    method: 'GET',
    headers: { 'User-Agent': `agent-hub/${currentVersion || '0.0.0'}` },
    signal: AbortSignal.timeout(60_000),
  });
  if (!assetRes.ok) {
    throw statusErr(502, `Could not download ${assetName} (HTTP ${assetRes.status}).`);
  }
  const buf = Buffer.from(await assetRes.arrayBuffer());
  if (buf.length === 0 || buf.length > MAX_INSTALLER_BYTES) {
    throw statusErr(502, `Downloaded installer size (${buf.length} bytes) is out of bounds.`);
  }
  const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
  if (actualSha !== expectedSha) {
    throw statusErr(502, `SHA-256 verification failed for ${assetName}; aborted without running installer.`);
  }

  const outDir = fs.mkdtempSync(path.join(tempRoot, `agent-hub-v${cleanVer}-`));
  const outPath = path.join(outDir, assetName);
  fs.writeFileSync(outPath, buf, { mode: platform === 'linux' ? 0o755 : 0o600 });

  let launched = false;
  if (typeof launchInstaller === 'function') {
    launched = Boolean(await launchInstaller(outPath, { platform, arch, version: cleanVer }));
  }

  return {
    ok: true,
    mode: 'installer',
    updated: true,
    already_up_to_date: false,
    from_version: currentVersion,
    to_version: cleanVer,
    asset_name: assetName,
    installer_path: outPath,
    sha256: actualSha,
    launched,
    backup,
  };
}

export function scheduleSelfRestart({
  rootDir,
  dataDir,
  port,
  host = '127.0.0.1',
  nodePath = process.execPath,
  closeServer,
  delayMs = 350,
} = {}) {
  const cliPath = path.join(rootDir, 'cli.mjs');
  const helperCode = [
    'const { spawn } = require("node:child_process");',
    'setTimeout(() => {',
    '  const args = ["--no-warnings", process.env.AHUB_RESTART_CLI, "start", "--port", process.env.AHUB_RESTART_PORT, "--data-dir", process.env.AHUB_RESTART_DATA];',
    '  const c = spawn(process.execPath, args, { detached: true, stdio: "ignore", windowsHide: true, env: process.env });',
    '  c.unref();',
    '}, 850);',
  ].join(' ');
  const child = spawn(nodePath, ['--no-warnings', '-e', helperCode], {
    cwd: rootDir,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      AGENT_HUB_HOST: host,
      AHUB_RESTART_CLI: cliPath,
      AHUB_RESTART_PORT: String(port),
      AHUB_RESTART_DATA: String(dataDir),
    },
  });
  child.unref();

  const t = setTimeout(() => {
    Promise.resolve()
      .then(() => (typeof closeServer === 'function' ? closeServer() : undefined))
      .catch(() => {})
      .finally(() => process.exit(0));
  }, delayMs);
  t.unref?.();
  return true;
}
