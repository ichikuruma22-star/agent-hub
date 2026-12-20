// Zero-dependency OS Keep-Awake helper for active agent runs.
// Acquires OS sleep prevention ONLY while enabled AND at least 1 run is active,
// and releases automatically when idle, disabled, or when the Hub process exits.
import { spawn } from 'node:child_process';

const WIN_KEEP_AWAKE_PS = [
  'Add-Type -Namespace Ahub -Name Power -MemberDefinition \'[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);\';',
  '[void][Ahub.Power]::SetThreadExecutionState(0x80000001);',
  'try { while ($null -ne [Console]::In.ReadLine()) {} } finally { [void][Ahub.Power]::SetThreadExecutionState(0x80000000); }',
].join(' ');

export function buildKeepAwakeCommand(platform = process.platform, pid = process.pid) {
  if (platform === 'darwin') {
    return { bin: 'caffeinate', args: ['-i', '-w', String(pid)] };
  }
  if (platform === 'win32') {
    return {
      bin: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', WIN_KEEP_AWAKE_PS],
    };
  }
  if (platform === 'linux') {
    return {
      bin: 'systemd-inhibit',
      args: ['--what=idle:sleep', '--who=AgentHub', '--why=Active AI agent runs', '--mode=block', 'cat'],
    };
  }
  return null;
}

export function createKeepAwake({
  runner = null,
  enabled = false,
  platform = process.platform,
  pid = process.pid,
  spawnImpl = null,
  onUpdate = null,
} = {}) {
  const spawnFn = spawnImpl || spawn;
  let isEnabled = Boolean(enabled);
  let supported = Boolean(buildKeepAwakeCommand(platform, pid));
  let activeRuns = 0;
  let child = null;
  let holding = false;
  let lastError = '';
  let closed = false;

  const currentStatus = () => ({
    enabled: isEnabled,
    holding: Boolean(holding && child),
    active_runs: activeRuns,
    platform,
    supported,
    ...(lastError ? { error: lastError } : {}),
  });

  const emitUpdate = () => {
    try { onUpdate?.(currentStatus()); } catch { /* ignore listener errors */ }
  };

  const countRuns = (override = null) => {
    if (typeof override === 'number' && Number.isFinite(override)) return Math.max(0, Math.floor(override));
    try {
      const live = runner?.liveRuns?.();
      return Array.isArray(live) ? live.length : 0;
    } catch {
      return 0;
    }
  };

  const release = () => {
    const proc = child;
    child = null;
    const wasHolding = holding;
    holding = false;
    if (proc) {
      try { proc.stdin?.end?.(); } catch { /* ignore */ }
      try { proc.kill(); } catch { /* ignore */ }
    }
    if (wasHolding) emitUpdate();
  };

  const acquire = () => {
    if (closed || !supported || child) return;
    const spec = buildKeepAwakeCommand(platform, pid);
    if (!spec) { supported = false; return; }
    try {
      const proc = spawnFn(spec.bin, spec.args, {
        stdio: ['pipe', 'ignore', 'ignore'],
        windowsHide: true,
      });
      proc.unref?.();
      child = proc;
      holding = true;
      lastError = '';
      proc.on?.('error', (err) => {
        if (child === proc) {
          child = null;
          holding = false;
          if (err?.code === 'ENOENT') supported = false;
          lastError = String(err?.message || err?.code || 'keep-awake failed').slice(0, 160);
          emitUpdate();
        }
      });
      proc.on?.('exit', () => {
        if (child === proc) {
          child = null;
          holding = false;
          emitUpdate();
        }
      });
      emitUpdate();
    } catch (err) {
      child = null;
      holding = false;
      if (err?.code === 'ENOENT') supported = false;
      lastError = String(err?.message || 'keep-awake failed').slice(0, 160);
      emitUpdate();
    }
  };

  const sync = (activeOverride = null) => {
    if (closed) return currentStatus();
    activeRuns = countRuns(activeOverride);
    if (isEnabled && activeRuns > 0 && supported) {
      acquire();
    } else if (child || holding) {
      release();
    }
    return currentStatus();
  };

  const setEnabled = (next) => {
    const clean = Boolean(next);
    const changed = clean !== isEnabled;
    isEnabled = clean;
    if (clean) lastError = '';
    sync();
    if (changed) emitUpdate();
    return currentStatus();
  };

  const close = () => {
    closed = true;
    release();
  };

  return {
    status: currentStatus,
    setEnabled,
    sync,
    close,
  };
}
