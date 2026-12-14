// Built-in cross-platform RAM Guard: monitors host physical RAM, Windows commit / Linux cgroup
// headroom, Agent Hub RSS, headless browser CDP, and managed agent process trees. Automatically
// hibernates idle resumable agent sessions and trims caches without losing context or killing active runs.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

export const RAM_MODES = Object.freeze(['balanced', 'eco', 'off']);
export const RAM_THRESHOLDS = Object.freeze({ elevated: 80, high: 90, critical: 95 });
const MIN_TICK_MS = 5_000;
const PROBE_CACHE_TTL_MS = 8_000;
const MAX_RECENT_ACTIONS = 20;

const round1 = (n) => (Number.isFinite(n) ? Math.round(n * 10) / 10 : null);
const clampPct = (n) => (Number.isFinite(n) ? Math.max(0, Math.min(100, round1(n))) : null);
const safeNonNeg = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Math.round(Number(n)) : 0);

export function normalizeRamMode(raw, fallback = 'balanced') {
  const s = String(raw ?? '').trim().toLowerCase();
  return RAM_MODES.includes(s) ? s : fallback;
}

export function classifyPressure({ physicalUsedPct = null, commitUsedPct = null, commitEnforced = false, cgroupUsedPct = null } = {}) {
  const candidates = [];
  if (Number.isFinite(physicalUsedPct)) candidates.push({ driver: 'physical', pct: physicalUsedPct });
  if (commitEnforced && Number.isFinite(commitUsedPct)) candidates.push({ driver: 'commit', pct: commitUsedPct });
  if (Number.isFinite(cgroupUsedPct)) candidates.push({ driver: 'cgroup', pct: cgroupUsedPct });
  if (!candidates.length) return { level: 'healthy', effective_pct: 0, driver: 'unknown' };
  candidates.sort((a, b) => b.pct - a.pct);
  const top = candidates[0];
  const pct = clampPct(top.pct) ?? 0;
  const level = pct >= RAM_THRESHOLDS.critical
    ? 'critical'
    : pct >= RAM_THRESHOLDS.high
      ? 'high'
      : pct >= RAM_THRESHOLDS.elevated
        ? 'elevated'
        : 'healthy';
  return { level, effective_pct: pct, driver: top.driver };
}

export function parseLinuxMeminfo(text) {
  const map = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^([A-Za-z0-9_()]+):\s+(\d+)(?:\s+kB)?/i.exec(line);
    if (m) map.set(m[1], Number(m[2]) * 1024);
  }
  const total = map.get('MemTotal') || 0;
  const avail = map.has('MemAvailable')
    ? map.get('MemAvailable')
    : (map.get('MemFree') || 0) + (map.get('Buffers') || 0) + (map.get('Cached') || 0);
  const commitLimit = map.get('CommitLimit') || 0;
  const committedAs = map.get('Committed_AS') || 0;
  return {
    physical: total > 0
      ? { total_bytes: total, available_bytes: Math.min(total, avail), used_pct: clampPct(((total - avail) / total) * 100) }
      : null,
    commit: commitLimit > 0
      ? {
          total_bytes: commitLimit,
          available_bytes: Math.max(0, commitLimit - committedAs),
          used_pct: clampPct((committedAs / commitLimit) * 100),
          enforced: false,
        }
      : null,
  };
}

export function parseMacVmStat(text, totalBytes) {
  const str = String(text || '');
  const psMatch = /page size of (\d+) bytes/i.exec(str);
  const pageSize = psMatch ? Number(psMatch[1]) : 4096;
  const pages = (label) => {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`^${escaped}:\\s+(\\d+)\\.?`, 'mi').exec(str);
    return m ? Number(m[1]) : 0;
  };
  const free = pages('Pages free');
  const inactive = pages('Pages inactive');
  const speculative = pages('Pages speculative');
  const avail = Math.min(totalBytes || 0, (free + inactive + speculative) * pageSize);
  if (!totalBytes || totalBytes <= 0) return null;
  return {
    total_bytes: totalBytes,
    available_bytes: avail,
    used_pct: clampPct(((totalBytes - avail) / totalBytes) * 100),
  };
}

export function sumProcessTreeBytes(rows, rootPid) {
  const root = Number(rootPid);
  if (!Number.isInteger(root) || root <= 0 || !Array.isArray(rows) || !rows.length) {
    return { process_count: 0, rss_bytes: 0, private_bytes: 0 };
  }
  const byPid = new Map();
  const children = new Map();
  for (const r of rows) {
    const pid = Number(r?.pid);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    byPid.set(pid, r);
  }
  if (!byPid.has(root)) return { process_count: 0, rss_bytes: 0, private_bytes: 0 };
  for (const r of byPid.values()) {
    const ppid = Number(r.ppid);
    if (!Number.isInteger(ppid) || ppid <= 0 || ppid === Number(r.pid)) continue;
    const parent = byPid.get(ppid);
    if (parent && r.started_ms && parent.started_ms && r.started_ms < parent.started_ms) continue;
    let list = children.get(ppid);
    if (!list) { list = []; children.set(ppid, list); }
    list.push(Number(r.pid));
  }
  const visited = new Set();
  const queue = [root];
  let rss = 0;
  let priv = 0;
  while (queue.length) {
    const pid = queue.shift();
    if (visited.has(pid)) continue;
    visited.add(pid);
    const row = byPid.get(pid);
    if (row) {
      rss += safeNonNeg(row.rss_bytes);
      priv += safeNonNeg(row.private_bytes ?? row.rss_bytes);
    }
    for (const childPid of children.get(pid) || []) {
      if (!visited.has(childPid)) queue.push(childPid);
    }
  }
  return { process_count: visited.size, rss_bytes: rss, private_bytes: priv };
}

function execFileText(file, args, timeoutMs = 8_000) {
  return new Promise((resolve, reject) => {
    execFile(file, args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
    }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout || '');
    });
  });
}

let cachedWinPs = null;
function resolveWindowsPowerShell() {
  if (cachedWinPs !== null) return cachedWinPs || null;
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const candidates = [
    path.win32.join(programFiles, 'PowerShell', '7', 'pwsh.exe'),
    path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  ];
  for (const cand of candidates) {
    try {
      fs.lstatSync(cand);
      cachedWinPs = cand;
      return cand;
    } catch { /* try next */ }
  }
  cachedWinPs = '';
  return null;
}

// Fixed, zero-interpolation Windows probe: returns host physical + commit memory and
// basic numeric process metrics (never command lines, paths, or secrets).
const WIN_PROBE_SCRIPT = [
  '$os = Get-CimInstance Win32_OperatingSystem | Select-Object TotalVisibleMemorySize,FreePhysicalMemory,TotalVirtualMemorySize,FreeVirtualMemory',
  '$ps = Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ p=[int]$_.ProcessId; pp=[int]$_.ParentProcessId; ws=[int64]$_.WorkingSetSize; pv=[int64]$_.PrivatePageCount; st=$(if($_.CreationDate){[int64][DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds()}else{0}) } }',
  '[pscustomobject]@{ os=$os; ps=@($ps) } | ConvertTo-Json -Compress -Depth 3',
].join('; ');

const WIN_MEM_ONLY_SCRIPT =
  'Get-CimInstance Win32_OperatingSystem | Select-Object TotalVisibleMemorySize,FreePhysicalMemory,TotalVirtualMemorySize,FreeVirtualMemory | ConvertTo-Json -Compress';

async function probeWindows(wantTrees) {
  const totalFallback = os.totalmem();
  const freeFallback = os.freemem();
  const fallback = {
    physical: {
      total_bytes: totalFallback,
      available_bytes: freeFallback,
      used_pct: clampPct(((totalFallback - freeFallback) / Math.max(1, totalFallback)) * 100),
    },
    commit: null,
    cgroup: null,
    processes: [],
    warnings: [],
  };
  const psExe = resolveWindowsPowerShell();
  if (!psExe) {
    fallback.warnings.push('PowerShell unavailable; showing Node os.freemem() physical estimate only.');
    return fallback;
  }
  try {
    const out = await execFileText(
      psExe,
      ['-NoProfile', '-NonInteractive', '-Command', wantTrees ? WIN_PROBE_SCRIPT : WIN_MEM_ONLY_SCRIPT],
      10_000,
    );
    const parsed = JSON.parse(String(out || '').trim() || '{}');
    const osRec = wantTrees ? parsed?.os : parsed;
    const totPhys = safeNonNeg(osRec?.TotalVisibleMemorySize) * 1024;
    const freePhys = safeNonNeg(osRec?.FreePhysicalMemory) * 1024;
    const totCommit = safeNonNeg(osRec?.TotalVirtualMemorySize) * 1024;
    const freeCommit = safeNonNeg(osRec?.FreeVirtualMemory) * 1024;
    const physical = totPhys > 0
      ? { total_bytes: totPhys, available_bytes: Math.min(totPhys, freePhys), used_pct: clampPct(((totPhys - freePhys) / totPhys) * 100) }
      : fallback.physical;
    const commit = totCommit > 0
      ? {
          total_bytes: totCommit,
          available_bytes: Math.min(totCommit, freeCommit),
          used_pct: clampPct(((totCommit - freeCommit) / totCommit) * 100),
          enforced: true,
        }
      : null;
    const rawPs = wantTrees && Array.isArray(parsed?.ps) ? parsed.ps : [];
    const processes = rawPs.map((r) => ({
      pid: Number(r?.p || 0),
      ppid: Number(r?.pp || 0),
      rss_bytes: safeNonNeg(r?.ws),
      private_bytes: safeNonNeg(r?.pv),
      started_ms: Number(r?.st || 0),
    })).filter((r) => r.pid > 0);
    return { physical, commit, cgroup: null, processes, warnings: [] };
  } catch {
    fallback.warnings.push('Windows CIM memory query timed out or was blocked; using os.freemem() baseline.');
    return fallback;
  }
}

async function readOptionalFile(filePath) {
  try { return await fsp.readFile(filePath, 'utf8'); } catch { return null; }
}

async function readLinuxCgroupMemory(hostTotalBytes) {
  // cgroup v2 first
  const maxRaw = (await readOptionalFile('/sys/fs/cgroup/memory.max'))?.trim();
  const curRaw = (await readOptionalFile('/sys/fs/cgroup/memory.current'))?.trim();
  if (maxRaw && maxRaw !== 'max' && curRaw) {
    const limit = Number(maxRaw);
    const current = Number(curRaw);
    if (Number.isFinite(limit) && limit > 0 && limit < hostTotalBytes * 4 && Number.isFinite(current) && current >= 0) {
      const statRaw = await readOptionalFile('/sys/fs/cgroup/memory.stat');
      const inactiveMatch = /^inactive_file\s+(\d+)/m.exec(statRaw || '');
      const inactive = inactiveMatch ? Number(inactiveMatch[1]) : 0;
      const working = Math.max(0, current - inactive);
      return {
        version: 'v2',
        limit_bytes: limit,
        used_bytes: working,
        available_bytes: Math.max(0, limit - working),
        used_pct: clampPct((working / limit) * 100),
      };
    }
  }
  // cgroup v1 fallback
  const v1LimitRaw = (await readOptionalFile('/sys/fs/cgroup/memory/memory.limit_in_bytes'))?.trim();
  const v1UsageRaw = (await readOptionalFile('/sys/fs/cgroup/memory/memory.usage_in_bytes'))?.trim();
  if (v1LimitRaw && v1UsageRaw) {
    const limit = Number(v1LimitRaw);
    const current = Number(v1UsageRaw);
    if (Number.isFinite(limit) && limit > 0 && limit < hostTotalBytes * 2 && Number.isFinite(current) && current >= 0) {
      return {
        version: 'v1',
        limit_bytes: limit,
        used_bytes: current,
        available_bytes: Math.max(0, limit - current),
        used_pct: clampPct((current / limit) * 100),
      };
    }
  }
  return null;
}

async function readLinuxProcesses() {
  let entries;
  try { entries = await fsp.readdir('/proc'); } catch { return []; }
  const pids = entries.filter((e) => /^\d+$/.test(e));
  const rows = [];
  await Promise.all(pids.map(async (pidStr) => {
    const status = await readOptionalFile(`/proc/${pidStr}/status`);
    if (!status) return;
    const ppidM = /^PPid:\s+(\d+)/m.exec(status);
    const rssM = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
    const pid = Number(pidStr);
    const ppid = ppidM ? Number(ppidM[1]) : 0;
    const rss = rssM ? Number(rssM[1]) * 1024 : 0;
    rows.push({ pid, ppid, rss_bytes: rss, private_bytes: rss, started_ms: 0 });
  }));
  return rows;
}

async function probeLinux(wantTrees) {
  const totalFallback = os.totalmem();
  const freeFallback = os.freemem();
  const memText = await readOptionalFile('/proc/meminfo');
  const parsed = memText ? parseLinuxMeminfo(memText) : { physical: null, commit: null };
  const overcommit = (await readOptionalFile('/proc/sys/vm/overcommit_memory'))?.trim();
  if (parsed.commit && overcommit === '2') parsed.commit.enforced = true;
  const physical = parsed.physical || {
    total_bytes: totalFallback,
    available_bytes: freeFallback,
    used_pct: clampPct(((totalFallback - freeFallback) / Math.max(1, totalFallback)) * 100),
  };
  const cgroup = await readLinuxCgroupMemory(physical.total_bytes);
  const processes = wantTrees ? await readLinuxProcesses() : [];
  return { physical, commit: parsed.commit, cgroup, processes, warnings: [] };
}

async function probeDarwin(wantTrees) {
  const total = os.totalmem();
  const free = os.freemem();
  let physical = {
    total_bytes: total,
    available_bytes: free,
    used_pct: clampPct(((total - free) / Math.max(1, total)) * 100),
  };
  const warnings = [];
  try {
    const vmText = await execFileText('/usr/bin/vm_stat', [], 5_000);
    const parsed = parseMacVmStat(vmText, total);
    if (parsed) physical = parsed;
  } catch {
    warnings.push('vm_stat unavailable; using os.freemem() estimate.');
  }
  let processes = [];
  if (wantTrees) {
    try {
      const psText = await execFileText('/bin/ps', ['-axo', 'pid=,ppid=,rss='], 5_000);
      processes = psText.split(/\r?\n/).map((line) => {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 3) return null;
        const pid = Number(parts[0]);
        const ppid = Number(parts[1]);
        const rss = safeNonNeg(parts[2]) * 1024;
        return pid > 0 ? { pid, ppid, rss_bytes: rss, private_bytes: rss, started_ms: 0 } : null;
      }).filter(Boolean);
    } catch {
      warnings.push('ps process tree scan unavailable.');
    }
  }
  return { physical, commit: null, cgroup: null, processes, warnings };
}

export async function probeHostSystem({ wantTrees = false, platform = process.platform } = {}) {
  if (platform === 'win32') return probeWindows(wantTrees);
  if (platform === 'linux') return probeLinux(wantTrees);
  if (platform === 'darwin') return probeDarwin(wantTrees);
  const total = os.totalmem();
  const free = os.freemem();
  return {
    physical: {
      total_bytes: total,
      available_bytes: free,
      used_pct: clampPct(((total - free) / Math.max(1, total)) * 100),
    },
    commit: null,
    cgroup: null,
    processes: [],
    warnings: [],
  };
}

export function createRamGuard({
  runner = null,
  db = null,
  browserCdp = null,
  onUpdate = null,
  intervalMs = 30_000,
  mode = 'balanced',
  probeImpl = null,
  now = () => Date.now(),
  settleMs = 180,
} = {}) {
  let activeMode = normalizeRamMode(mode, 'balanced');
  let timer = null;
  let cachedProbe = null;
  let inflightProbe = null;
  let lastSnapshot = null;
  let lastDbShrinkAt = 0;
  let autoHibernatedTotal = 0;
  let autoBrowserClosedTotal = 0;
  let activeConcurrencyCap = null;
  let activeMemoryPaused = false;
  const recentActions = [];

  const pushAction = (kind, detail, extra = {}) => {
    recentActions.unshift({
      ts: new Date(now()).toISOString(),
      kind,
      detail,
      ...extra,
    });
    if (recentActions.length > MAX_RECENT_ACTIONS) recentActions.length = MAX_RECENT_ACTIONS;
  };

  async function runProbe({ refresh = false, wantTrees = true } = {}) {
    const t = now();
    if (!refresh && cachedProbe && (!wantTrees || cachedProbe.hasTrees) && (t - cachedProbe.at) < PROBE_CACHE_TTL_MS) {
      return cachedProbe.data;
    }
    if (inflightProbe) return inflightProbe;
    inflightProbe = Promise.resolve()
      .then(() => (probeImpl ? probeImpl({ wantTrees }) : probeHostSystem({ wantTrees })))
      .then((data) => {
        cachedProbe = { at: now(), hasTrees: wantTrees, data };
        return data;
      })
      .finally(() => { inflightProbe = null; });
    return inflightProbe;
  }

  function buildSnapshotFromProbe(probe) {
    const mu = process.memoryUsage();
    const hub = {
      pid: process.pid,
      rss_bytes: safeNonNeg(mu.rss),
      heap_used_bytes: safeNonNeg(mu.heapUsed),
      heap_total_bytes: safeNonNeg(mu.heapTotal),
      external_bytes: safeNonNeg(mu.external),
    };
    const procRows = Array.isArray(probe?.processes) ? probe.processes : [];
    const inv = typeof runner?.getSessionFootprintInventory === 'function'
      ? runner.getSessionFootprintInventory()
      : [];
    const sessions = inv.map((item) => {
      const tree = item.pid ? sumProcessTreeBytes(procRows, item.pid) : { process_count: 0, rss_bytes: 0, private_bytes: 0 };
      return {
        ...item,
        rss_bytes: tree.rss_bytes,
        private_bytes: tree.private_bytes,
        process_count: tree.process_count,
        hibernatable: Boolean(!item.busy && item.persistent && !item.pending_approvals),
      };
    });
    const browserStatus = typeof browserCdp?.status === 'function' ? browserCdp.status() : null;
    const browserPid = typeof browserCdp?.getPid === 'function' ? browserCdp.getPid() : null;
    const browserBusy = typeof browserCdp?.isBusy === 'function' ? Boolean(browserCdp.isBusy()) : false;
    const browserTree = browserPid ? sumProcessTreeBytes(procRows, browserPid) : { process_count: 0, rss_bytes: 0, private_bytes: 0 };
    const browser = {
      running: Boolean(browserStatus?.running || browserPid),
      busy: browserBusy,
      pid: browserPid || null,
      rss_bytes: browserTree.rss_bytes,
      private_bytes: browserTree.private_bytes,
      process_count: browserTree.process_count,
    };

    const pressure = classifyPressure({
      physicalUsedPct: probe?.physical?.used_pct ?? null,
      commitUsedPct: probe?.commit?.used_pct ?? null,
      commitEnforced: Boolean(probe?.commit?.enforced),
      cgroupUsedPct: probe?.cgroup?.used_pct ?? null,
    });

    const totals = {
      managed_sessions: sessions.length,
      active_sessions: sessions.filter((s) => s.busy).length,
      hibernatable_sessions: sessions.filter((s) => s.hibernatable).length,
      managed_rss_bytes: sessions.reduce((a, s) => a + s.rss_bytes, 0),
      managed_private_bytes: sessions.reduce((a, s) => a + s.private_bytes, 0),
      managed_processes: sessions.reduce((a, s) => a + s.process_count, 0),
    };

    const snap = {
      ok: true,
      ts: new Date(now()).toISOString(),
      mode: activeMode,
      platform: process.platform,
      level: pressure.level,
      effective_pct: pressure.effective_pct,
      driver: pressure.driver,
      host: {
        physical: probe?.physical || null,
        commit: probe?.commit || null,
        cgroup: probe?.cgroup || null,
      },
      hub,
      browser,
      sessions,
      totals,
      policy: {
        concurrency_cap: activeConcurrencyCap,
        memory_paused: activeMemoryPaused,
        auto_hibernated_total: autoHibernatedTotal,
        auto_browser_closed_total: autoBrowserClosedTotal,
      },
      warnings: Array.isArray(probe?.warnings) ? probe.warnings : [],
      recent_actions: recentActions.slice(0, 12),
    };
    lastSnapshot = snap;
    return snap;
  }

  async function snapshot({ refresh = false, includeTrees = true } = {}) {
    const hasManagedOrBrowser = Boolean(
      (typeof runner?.getSessionFootprintInventory === 'function' && runner.getSessionFootprintInventory().length > 0) ||
      (typeof browserCdp?.getPid === 'function' && browserCdp.getPid()),
    );
    const probe = await runProbe({ refresh, wantTrees: Boolean(includeTrees && hasManagedOrBrowser) });
    return buildSnapshotFromProbe(probe);
  }

  function applyRunnerPolicy(concurrencyCap, memoryPaused) {
    const changed = concurrencyCap !== activeConcurrencyCap || memoryPaused !== activeMemoryPaused;
    activeConcurrencyCap = concurrencyCap;
    activeMemoryPaused = memoryPaused;
    if (changed && typeof runner?.setMemoryPressurePolicy === 'function') {
      runner.setMemoryPressurePolicy({ concurrencyCap, paused: memoryPaused });
    }
    return changed;
  }

  async function enforce({ refresh = false } = {}) {
    const snap = await snapshot({ refresh });
    const actions = [];
    if (activeMode === 'off') {
      applyRunnerPolicy(null, false);
      return { actions, snapshot: buildSnapshotFromProbe(cachedProbe?.data || {}) };
    }

    const level = snap.level;
    const isEco = activeMode === 'eco';
    const idleMs = level === 'critical' || level === 'high'
      ? 0
      : level === 'elevated'
        ? (isEco ? 60_000 : 3 * 60_000)
        : (isEco ? 4 * 60_000 : 15 * 60_000);
    const maxWarmPerAgent = level === 'critical' || level === 'high'
      ? 0
      : level === 'elevated' || isEco
        ? 1
        : 2;

    if (typeof runner?.hibernateIdleSessions === 'function' && snap.totals.hibernatable_sessions > 0) {
      const res = await runner.hibernateIdleSessions({ idleMs, maxWarmPerAgent });
      if (res?.hibernated > 0) {
        autoHibernatedTotal += res.hibernated;
        const msg = `Hibernated ${res.hibernated} idle agent session${res.hibernated === 1 ? '' : 's'} (resumes cleanly on next @mention)`;
        actions.push(msg);
        pushAction('hibernate', msg, { count: res.hibernated, level });
      }
    }

    const shouldCloseBrowser = level === 'high' || level === 'critical' || (isEco && level === 'elevated');
    if (shouldCloseBrowser && snap.browser.running && !snap.browser.busy && typeof browserCdp?.closeIfIdle === 'function') {
      const closed = await browserCdp.closeIfIdle();
      if (closed?.closed) {
        autoBrowserClosedTotal += 1;
        const msg = 'Closed idle headless browser to free RAM';
        actions.push(msg);
        pushAction('browser_close', msg, { level });
      }
    }

    const shouldShrinkDb = level !== 'healthy' || (isEco && now() - lastDbShrinkAt >= 5 * 60_000);
    if (shouldShrinkDb && now() - lastDbShrinkAt >= 60_000 && typeof db?.shrinkMemory === 'function') {
      lastDbShrinkAt = now();
      try {
        db.shrinkMemory();
        if (level !== 'healthy') {
          const msg = 'Trimmed SQLite page cache and checkpointed WAL';
          actions.push(msg);
          pushAction('db_shrink', msg, { level });
        }
      } catch { /* ignore */ }
    }

    const nextCap = level === 'high' || level === 'critical' ? 1 : null;
    const nextPaused = level === 'critical'
      ? true
      : activeMemoryPaused && (level === 'high' || snap.effective_pct >= RAM_THRESHOLDS.high)
        ? true
        : false;
    const policyChanged = applyRunnerPolicy(nextCap, nextPaused);
    if (policyChanged) {
      if (nextPaused) {
        const msg = `RAM critical (${snap.effective_pct}%) — paused new dispatches (active runs protected)`;
        actions.push(msg);
        pushAction('memory_pause', msg, { level, pct: snap.effective_pct });
      } else if (nextCap === 1) {
        const msg = `RAM high (${snap.effective_pct}%) — serialized queued turns to 1 at a time`;
        actions.push(msg);
        pushAction('throttle', msg, { level, pct: snap.effective_pct });
      } else {
        const msg = `RAM recovered (${snap.effective_pct}%) — restored normal parallel dispatch`;
        actions.push(msg);
        pushAction('recover', msg, { level, pct: snap.effective_pct });
      }
    }

    const updated = actions.length ? await snapshot({ refresh: true }) : snap;
    if (actions.length || policyChanged) onUpdate?.(updated);
    return { actions, snapshot: updated };
  }

  async function freeNow() {
    const before = await snapshot({ refresh: true });
    const actions = [];
    let hibernated = 0;
    if (typeof runner?.hibernateIdleSessions === 'function') {
      const res = await runner.hibernateIdleSessions({ idleMs: 0, maxWarmPerAgent: 0 });
      hibernated = Number(res?.hibernated || 0);
      if (hibernated > 0) {
        autoHibernatedTotal += hibernated;
        actions.push(`Hibernated ${hibernated} idle agent session${hibernated === 1 ? '' : 's'} (resumes cleanly on next @mention)`);
      }
    }
    let browserClosed = false;
    if (typeof browserCdp?.closeIfIdle === 'function') {
      const res = await browserCdp.closeIfIdle();
      if (res?.closed) {
        browserClosed = true;
        autoBrowserClosedTotal += 1;
        actions.push('Closed idle headless browser');
      }
    }
    if (typeof db?.shrinkMemory === 'function') {
      try {
        db.shrinkMemory();
        lastDbShrinkAt = now();
        actions.push('Trimmed SQLite page cache & WAL');
      } catch { /* ignore */ }
    }
    if (typeof globalThis.gc === 'function') {
      try { globalThis.gc(); } catch { /* ignore */ }
    }
    if (settleMs > 0) await new Promise((r) => setTimeout(r, settleMs));
    const after = await snapshot({ refresh: true });
    if (activeMemoryPaused && after.effective_pct < RAM_THRESHOLDS.high) {
      applyRunnerPolicy(null, false);
    }
    const delta = {
      managed_rss_delta_bytes: after.totals.managed_rss_bytes - before.totals.managed_rss_bytes,
      managed_private_delta_bytes: after.totals.managed_private_bytes - before.totals.managed_private_bytes,
      browser_rss_delta_bytes: after.browser.rss_bytes - before.browser.rss_bytes,
      hub_rss_delta_bytes: after.hub.rss_bytes - before.hub.rss_bytes,
      physical_available_delta_bytes:
        before.host.physical && after.host.physical
          ? after.host.physical.available_bytes - before.host.physical.available_bytes
          : null,
      commit_available_delta_bytes:
        before.host.commit && after.host.commit
          ? after.host.commit.available_bytes - before.host.commit.available_bytes
          : null,
    };
    const summary = actions.length ? actions.join('; ') : 'No idle sessions or browser needed cleanup';
    pushAction('manual_free', summary, { hibernated, browser_closed: browserClosed });
    const latest = { ...after, recent_actions: recentActions.slice(0, 12) };
    lastSnapshot = latest;
    onUpdate?.(latest);
    return {
      ok: true,
      actions,
      hibernated,
      browser_closed: browserClosed,
      protected_active_agents: after.sessions.filter((s) => s.busy).map((s) => s.agent_id),
      before,
      after: latest,
      delta,
    };
  }

  function setConfig({ mode: nextMode } = {}) {
    if (nextMode !== undefined) {
      activeMode = normalizeRamMode(nextMode, activeMode);
      if (activeMode === 'off') applyRunnerPolicy(null, false);
    }
    if (lastSnapshot) {
      lastSnapshot = { ...lastSnapshot, mode: activeMode, policy: { ...lastSnapshot.policy, concurrency_cap: activeConcurrencyCap, memory_paused: activeMemoryPaused } };
      onUpdate?.(lastSnapshot);
    }
    return getConfig();
  }

  function getConfig() {
    return { mode: activeMode, interval_ms: Math.max(MIN_TICK_MS, Number(intervalMs) || 30_000), thresholds: RAM_THRESHOLDS };
  }

  function start() {
    if (timer) return;
    const ms = Math.max(MIN_TICK_MS, Number(intervalMs) || 30_000);
    timer = setInterval(() => {
      void enforce().catch(() => {});
    }, ms);
    timer.unref?.();
  }

  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  return { start, stop, snapshot, enforce, freeNow, getConfig, setConfig, getLastSnapshot: () => lastSnapshot };
}
