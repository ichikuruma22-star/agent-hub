// Opt-in, approval-gated Computer Use engine (strictly OFF by default, SHA-256 hash-chained audit log,
// fail-closed approvals, secret redaction, zero npm deps, shell: false, windowsHide: true).
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nowIso, timingSafeTokenEqual } from './config.mjs';
import { statusError } from './db.mjs';
import { redactSecrets } from './runners/schema.mjs';

export const COMPUTER_META_KEY = 'computer_use_v1';
export const COMPUTER_AUDIT_META_KEY = 'computer_use_audit_v1';
export const COMPUTER_AUDIT_GENESIS_HASH = '0'.repeat(64);
export const MAX_SCREEN_X = 7680;
export const MAX_SCREEN_Y = 4320;
export const MAX_TYPE_TEXT_LEN = 500;
export const MAX_REASON_LEN = 300;
export const MAX_AUDIT_ENTRIES = 500;
export const DEFAULT_APPROVAL_TIMEOUT_MS = 120_000;

const NATIVE_CMD_TIMEOUT_MS = 8000;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const KILL_SWITCH_DENY_REASON = 'Computer Use disabled via global kill-switch';
const DISABLED_ERROR_MSG = 'Computer Use is disabled (opt-in required in Settings -> Safety)';

// Key allowlist -> [Windows SendKeys, macOS keyCode | [keystroke, modifier], Linux xdotool]
const KEY_SPECS = Object.freeze({
  Enter: ['{ENTER}', 36, 'Return'],
  Tab: ['{TAB}', 48, 'Tab'],
  Escape: ['{ESC}', 53, 'Escape'],
  Backspace: ['{BACKSPACE}', 51, 'BackSpace'],
  Space: [' ', 49, 'space'],
  ArrowUp: ['{UP}', 126, 'Up'],
  ArrowDown: ['{DOWN}', 125, 'Down'],
  ArrowLeft: ['{LEFT}', 123, 'Left'],
  ArrowRight: ['{RIGHT}', 124, 'Right'],
  'Ctrl+C': ['^c', ['c', 'control down'], 'ctrl+c'],
  'Ctrl+V': ['^v', ['v', 'control down'], 'ctrl+v'],
  'Ctrl+A': ['^a', ['a', 'control down'], 'ctrl+a'],
  'Cmd+C': ['^c', ['c', 'command down'], 'super+c'],
  'Cmd+V': ['^v', ['v', 'command down'], 'super+v'],
  'Cmd+A': ['^a', ['a', 'command down'], 'super+a'],
});

export const ALLOWED_CLICK_BUTTONS = Object.freeze(['left', 'right', 'double']);
export const ALLOWED_KEYS = Object.freeze(Object.keys(KEY_SPECS));
const ALLOWED_CLICK_BUTTON_SET = new Set(ALLOWED_CLICK_BUTTONS);
const ALLOWED_KEY_SET = new Set(ALLOWED_KEYS);

const assertPlainObject = (val, label) => {
  if (!val || typeof val !== 'object' || Array.isArray(val)) throw statusError(400, `${label} must be an object`);
};

const assertCoord = (val, name, max) => {
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 0 || val > max) {
    throw statusError(400, `${name} must be an integer between 0 and ${max}`);
  }
};

const assertCleanString = (raw, name) => {
  if (typeof raw !== 'string') throw statusError(400, `${name} must be a string`);
  if (raw.includes('\0')) throw statusError(400, `${name} must not contain null bytes`);
  return raw;
};

const normalizeReason = (raw) =>
  raw === undefined || raw === null ? '' : assertCleanString(raw, 'reason').trim().slice(0, MAX_REASON_LEN);

export function validateClickArgs(args = {}) {
  assertPlainObject(args, 'Click arguments');
  assertCoord(args.x, 'x', MAX_SCREEN_X);
  assertCoord(args.y, 'y', MAX_SCREEN_Y);
  const button = args.button == null || args.button === '' ? 'left' : String(args.button).trim().toLowerCase();
  if (!ALLOWED_CLICK_BUTTON_SET.has(button)) {
    throw statusError(400, `button must be one of: ${ALLOWED_CLICK_BUTTONS.join(', ')}`);
  }
  return { x: args.x, y: args.y, button, reason: normalizeReason(args.reason) };
}

export function validateTypeArgs(args = {}) {
  assertPlainObject(args, 'Type arguments');
  let text = '';
  if (args.text !== undefined && args.text !== null) {
    text = assertCleanString(args.text, 'text');
    if (text.length > MAX_TYPE_TEXT_LEN) {
      throw statusError(400, `text exceeds maximum length of ${MAX_TYPE_TEXT_LEN} characters`);
    }
  }
  let key = '';
  if (args.key !== undefined && args.key !== null && args.key !== '') {
    if (typeof args.key !== 'string') throw statusError(400, 'key must be a string');
    if (!ALLOWED_KEY_SET.has(args.key)) throw statusError(400, `key must be one of: ${ALLOWED_KEYS.join(', ')}`);
    key = args.key;
  }
  if (!text && !key) throw statusError(400, 'Either text or key is required');
  return { text, key, reason: normalizeReason(args.reason) };
}

const canonicalAuditPayload = (rec) => ({
  index: rec.index,
  timestamp: String(rec.timestamp ?? ''),
  event: String(rec.event ?? ''),
  agent: String(rec.agent ?? ''),
  action: String(rec.action ?? ''),
  approval_id: rec.approval_id ?? null,
  params_redacted: rec.params_redacted ?? null,
  decided_by: rec.decided_by ?? null,
  note: String(rec.note ?? ''),
  error: String(rec.error ?? ''),
});

const hashAuditRecord = (prevHash, canonical) =>
  crypto.createHash('sha256').update(`${prevHash}\n${JSON.stringify(canonical)}`).digest('hex');

export function verifyComputerAuditChain(entries) {
  const fail = (count, error) => ({ ok: false, count, root_hash: null, error });
  if (!Array.isArray(entries)) return fail(0, 'Audit entries must be an array');
  let prevHash = COMPUTER_AUDIT_GENESIS_HASH;
  for (let i = 0; i < entries.length; i++) {
    const rec = entries[i];
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return fail(i, `Invalid audit record at index ${i}`);
    if (typeof rec.prev_hash !== 'string' || rec.prev_hash !== prevHash) {
      return fail(i, `Hash chain broken (prev_hash mismatch) at index ${i}`);
    }
    if (typeof rec.entry_hash !== 'string' || !SHA256_HEX_RE.test(rec.entry_hash)) {
      return fail(i, `Invalid entry_hash at index ${i}`);
    }
    const expectedHash = hashAuditRecord(prevHash, canonicalAuditPayload(rec));
    if (!timingSafeTokenEqual(rec.entry_hash, expectedHash)) {
      return fail(i, `Tamper detected (entry_hash mismatch) at index ${i}`);
    }
    prevHash = expectedHash;
  }
  return { ok: true, count: entries.length, root_hash: prevHash };
}

const rawSqlite = (db) => (typeof db?.db?.prepare === 'function' ? db.db : typeof db?.prepare === 'function' ? db : null);

function readMetaJson(db, key) {
  if (!db) return null;
  try {
    const raw =
      typeof db.getMeta === 'function'
        ? db.getMeta(key)
        : rawSqlite(db)?.prepare('SELECT value FROM hub_meta WHERE key = ?').get(key)?.value;
    if (raw === undefined || raw === null) return null;
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
}

function writeHubMeta(db, key, value) {
  if (!db) return false;
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  try {
    if (typeof db.setMeta === 'function') {
      db.setMeta(key, serialized);
      return true;
    }
    const rawDb = rawSqlite(db);
    if (!rawDb) return false;
    rawDb
      .prepare('INSERT INTO hub_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, serialized);
    return true;
  } catch {
    return false;
  }
}

function wrapNativeErr(err, missingMsg, failMsg, fallback = 'unknown error') {
  if (err?.status) throw err;
  if (missingMsg && err?.code === 'ENOENT') throw statusError(501, missingMsg);
  throw statusError(503, `${failMsg}: ${err?.message || fallback}`);
}

const runNative = async (fn, missingMsg, failMsg, fallback) => {
  try { return await fn(); } catch (err) { wrapNativeErr(err, missingMsg, failMsg, fallback); }
};

const WIN_SCREENSHOT_PS = [
  'Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing',
  '$b = [System.Windows.Forms.SystemInformation]::VirtualScreen',
  '$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)',
  '$g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)',
  '$ms = New-Object System.IO.MemoryStream; $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)',
  '$g.Dispose(); $bmp.Dispose(); $b64 = [Convert]::ToBase64String($ms.ToArray()); $ms.Dispose()',
  'Write-Output "$($b.Width)x$($b.Height):$b64"',
].join('\n');

const WIN_WINDOWS_PS = `Add-Type @"
using System; using System.Runtime.InteropServices;
public struct AhubRect { public int Left, Top, Right, Bottom; }
public class AhubWin32 { [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out AhubRect rect); }
"@
$list = @()
Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object {
  $r = New-Object AhubRect; $ok = [AhubWin32]::GetWindowRect($_.MainWindowHandle, [ref]$r)
  $bounds = if ($ok) { @{ x = $r.Left; y = $r.Top; width = [Math]::Max(0, $r.Right - $r.Left); height = [Math]::Max(0, $r.Bottom - $r.Top) } } else { $null }
  $list += [PSCustomObject]@{ title = $_.MainWindowTitle; app = $_.ProcessName; bounds = $bounds }
}
ConvertTo-Json -InputObject $list -Depth 4 -Compress`;

const MAC_WINDOWS_AS = `tell application "System Events"
  set outLines to {}
  repeat with p in (application processes whose visible is true)
    set appName to name of p
    repeat with w in (windows of p)
      set wTitle to ""
      try
        set wTitle to name of w
      end try
      set end of outLines to appName & tab & wTitle
    end repeat
  end repeat
  set AppleScript's text item delimiters to linefeed
  return outLines as text
end tell`;

function buildWinClickPs(ix, iy, button) {
  const [down, up] = button === 'right' ? ['0x0008', '0x0010'] : ['0x0002', '0x0004'];
  return `Add-Type @"
using System; using System.Runtime.InteropServices;
public class AhubMouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
}
"@
[AhubMouse]::SetCursorPos(${ix}, ${iy}) | Out-Null
for ($i = 0; $i -lt ${button === 'double' ? 2 : 1}; $i++) {
  [AhubMouse]::mouse_event(${down}, 0, 0, 0, [UIntPtr]::Zero); [AhubMouse]::mouse_event(${up}, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 30
}`;
}

export function createNativeComputerDriver({ platform = process.platform, execFileImpl = null } = {}) {
  const runner = execFileImpl || execFile;
  const execFn = (file, args, opts = {}) =>
    new Promise((resolve, reject) => {
      runner(
        file,
        args,
        { shell: false, windowsHide: true, timeout: opts.timeout ?? NATIVE_CMD_TIMEOUT_MS, maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024, env: opts.env ?? process.env },
        (err, stdout, stderr) => {
          if (err) {
            if (!execFileImpl) Object.assign(err, { stdout, stderr });
            return reject(err);
          }
          resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
        },
      );
    });
  const psFn = (script, opts = {}) =>
    execFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], opts);

  const byPlatform = (label, handlers) => {
    const fn = handlers[platform];
    if (!fn) throw statusError(501, `Native desktop ${label} is not supported on platform '${platform}'`);
    return fn();
  };

  async function captureTempPng(makeTools, missingMsg, failMsg, fallback) {
    const tmpFile = path.join(os.tmpdir(), `ahub-cu-${crypto.randomBytes(8).toString('hex')}.png`);
    let lastErr = null;
    try {
      for (const [bin, args] of makeTools(tmpFile)) {
        try {
          await execFn(bin, args);
          const buf = fs.readFileSync(tmpFile);
          return { base64: buf.toString('base64'), mimeType: 'image/png', bytes: buf.length, width: null, height: null };
        } catch (err) {
          lastErr = err;
          if (err?.code !== 'ENOENT') break;
        }
      }
      wrapNativeErr(lastErr, missingMsg, failMsg, fallback);
    } finally {
      try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch { /* ignore */ }
    }
  }

  const parseLines = (stdout, mapLine) => ({ windows: stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map(mapLine) });

  return {
    screenshot: () =>
      byPlatform('screenshot', {
        win32: () =>
          runNative(async () => {
            const trimmed = (await psFn(WIN_SCREENSHOT_PS)).stdout.trim();
            const sep = trimmed.indexOf(':');
            if (sep <= 0) throw statusError(503, 'Windows desktop screenshot returned empty output');
            const [w, h] = trimmed.slice(0, sep).split('x');
            const base64 = trimmed.slice(sep + 1).replace(/\s+/g, '');
            return { base64, mimeType: 'image/png', bytes: Buffer.from(base64, 'base64').length, width: Number(w) || null, height: Number(h) || null };
          }, null, 'Windows desktop screenshot failed', 'PowerShell unavailable'),
        darwin: () => captureTempPng((f) => [['screencapture', ['-x', '-t', 'png', f]]], 'macOS screenshot requires the built-in screencapture utility', 'macOS screenshot failed'),
        linux: () =>
          captureTempPng(
            (f) => [['scrot', [f]], ['gnome-screenshot', ['-f', f]]],
            'Linux desktop screenshot requires scrot or gnome-screenshot to be installed',
            'Linux screenshot failed',
            'display unavailable',
          ),
      }),

    windows: () =>
      byPlatform('window listing', {
        win32: () =>
          runNative(async () => {
            const raw = (await psFn(WIN_WINDOWS_PS)).stdout.trim();
            if (!raw) return { windows: [] };
            const parsed = JSON.parse(raw);
            return { windows: Array.isArray(parsed) ? parsed : [parsed] };
          }, null, 'Windows desktop window listing failed', 'PowerShell unavailable'),
        darwin: () =>
          runNative(async () => {
            const { stdout } = await execFn('osascript', ['-e', MAC_WINDOWS_AS]);
            return parseLines(stdout, (line) => { const [app = '', title = ''] = line.split('\t'); return { title, app, bounds: null }; });
          }, 'macOS window listing requires osascript', 'macOS window listing failed (check Accessibility permissions)'),
        linux: () =>
          runNative(async () => {
            const { stdout } = await execFn('wmctrl', ['-lG', '-x']);
            return parseLines(stdout, (line) => {
              const p = line.split(/\s+/);
              return { title: p.slice(8).join(' '), app: p[6] || '', bounds: { x: Number(p[2]) || 0, y: Number(p[3]) || 0, width: Number(p[4]) || 0, height: Number(p[5]) || 0 } };
            });
          }, 'Linux window listing requires wmctrl to be installed', 'Linux window listing failed', 'display unavailable'),
      }),

    click({ x, y, button = 'left' }) {
      const valid = validateClickArgs({ x, y, button });
      const [ix, iy] = [Math.trunc(valid.x), Math.trunc(valid.y)];
      const result = { x: ix, y: iy, button: valid.button };
      return byPlatform('click', {
        win32: () => runNative(async () => { await psFn(buildWinClickPs(ix, iy, valid.button)); return result; }, null, 'Windows desktop click failed', 'PowerShell unavailable'),
        darwin: () => {
          const op = `${valid.button === 'right' ? 'rc' : valid.button === 'double' ? 'dc' : 'c'}:${ix},${iy}`;
          return runNative(
            async () => { await execFn('cliclick', [op]); return result; },
            'macOS click requires cliclick (install via: brew install cliclick)',
            'macOS click failed',
          );
        },
        linux: () => {
          const tail = valid.button === 'double' ? ['--repeat', '2', '1'] : [valid.button === 'right' ? '3' : '1'];
          return runNative(
            async () => { await execFn('xdotool', ['mousemove', '--sync', String(ix), String(iy), 'click', ...tail]); return result; },
            'Linux click requires xdotool to be installed',
            'Linux click failed',
            'display unavailable',
          );
        },
      });
    },

    type({ text = '', key = '' }) {
      const valid = validateTypeArgs({ text, key });
      const spec = valid.key ? KEY_SPECS[valid.key] : null;
      const result = { typed_length: valid.text.length, key: valid.key || null };
      return byPlatform('type', {
        win32: () =>
          runNative(async () => {
            // Base64-encode text so raw characters are NEVER interpolated into PowerShell syntax.
            const lines = ['Add-Type -AssemblyName System.Windows.Forms'];
            if (valid.text) {
              const textB64 = Buffer.from(valid.text, 'utf8').toString('base64');
              lines.push(
                `$raw = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${textB64}'))`,
                '$escaped = [Regex]::Replace($raw, "[+^%~(){}\\[\\]]", "{$0}")',
                '[System.Windows.Forms.SendKeys]::SendWait($escaped)',
              );
            }
            if (spec?.[0]) lines.push(`[System.Windows.Forms.SendKeys]::SendWait('${spec[0]}')`);
            await psFn(lines.join('\n'));
            return result;
          }, null, 'Windows desktop type failed', 'PowerShell unavailable'),
        darwin: () =>
          runNative(async () => {
            if (valid.text) {
              await execFn('osascript', ['-e', 'on run argv\ntell application "System Events" to keystroke (item 1 of argv)\nend run', '--', valid.text]);
            }
            if (spec?.[1] !== undefined) {
              const stmt = typeof spec[1] === 'number'
                ? `tell application "System Events" to key code ${spec[1]}`
                : `tell application "System Events" to keystroke "${spec[1][0]}" using {${spec[1][1]}}`;
              await execFn('osascript', ['-e', stmt]);
            }
            return result;
          }, 'macOS type requires osascript', 'macOS type failed'),
        linux: () =>
          runNative(async () => {
            if (valid.text) await execFn('xdotool', ['type', '--clearmodifiers', '--delay', '12', '--', valid.text]);
            if (spec?.[2]) await execFn('xdotool', ['key', '--clearmodifiers', spec[2]]);
            return result;
          }, 'Linux type requires xdotool to be installed', 'Linux type failed', 'display unavailable'),
      });
    },
  };
}

const clonePlain = (obj) => {
  if (obj === null || obj === undefined || typeof obj !== 'object') return obj;
  try { return structuredClone(obj); } catch { return JSON.parse(JSON.stringify(obj)); }
};

const safeNotify = (fn, arg) => {
  if (typeof fn === 'function') { try { fn(arg); } catch { /* ignore observer errors */ } }
};

export function createComputerUseManager({
  db = null,
  onApprovalChanged = null,
  onAuditEntry = null,
  driver = null,
  approvalTimeoutMs = DEFAULT_APPROVAL_TIMEOUT_MS,
} = {}) {
  const timeoutMs = Number.isFinite(Number(approvalTimeoutMs)) && Number(approvalTimeoutMs) >= 50
    ? Math.min(Math.round(Number(approvalTimeoutMs)), 600_000)
    : DEFAULT_APPROVAL_TIMEOUT_MS;
  const activeDriver = driver || createNativeComputerDriver();

  let state = { enabled: false, requireApprovalForRead: false, updated_at: null };
  const savedCfg = readMetaJson(db, COMPUTER_META_KEY);
  if (savedCfg && typeof savedCfg === 'object' && !Array.isArray(savedCfg)) {
    state = {
      enabled: savedCfg.enabled === true,
      requireApprovalForRead: savedCfg.requireApprovalForRead === true,
      updated_at: typeof savedCfg.updated_at === 'string' ? savedCfg.updated_at : null,
    };
  }

  const auditLog = [];
  let lastAuditHash = COMPUTER_AUDIT_GENESIS_HASH;
  let nextAuditIndex = 0;
  const savedAudit = readMetaJson(db, COMPUTER_AUDIT_META_KEY);
  if (Array.isArray(savedAudit) && savedAudit.length > 0) {
    const check = verifyComputerAuditChain(savedAudit);
    if (check.ok) {
      for (const rec of savedAudit.slice(-MAX_AUDIT_ENTRIES)) auditLog.push(clonePlain(rec));
      lastAuditHash = check.root_hash;
      nextAuditIndex = Number(auditLog[auditLog.length - 1].index) + 1;
    }
  }

  const pendingApprovals = new Map();
  const resolvedApprovals = new Map();
  const MAX_RESOLVED_HISTORY = 200;

  function appendAudit({ event, agent = 'system', action = '', approvalId = null, paramsRedacted = null, decidedBy = null, note = '', error = '' }) {
    const canonical = canonicalAuditPayload({
      index: nextAuditIndex++,
      timestamp: nowIso(),
      event: String(event || 'event'),
      agent: String(agent || 'system').slice(0, 64),
      action: String(action || '').slice(0, 64),
      approval_id: approvalId ? String(approvalId) : null,
      params_redacted: paramsRedacted ? clonePlain(paramsRedacted) : null,
      decided_by: decidedBy ? String(decidedBy).slice(0, 64) : null,
      note: redactSecrets(String(note || '')).slice(0, 500),
      error: redactSecrets(String(error || '')).slice(0, 500),
    });
    const entryHash = hashAuditRecord(lastAuditHash, canonical);
    const entry = { ...canonical, prev_hash: lastAuditHash, entry_hash: entryHash };
    lastAuditHash = entryHash;
    auditLog.push(entry);
    if (auditLog.length > MAX_AUDIT_ENTRIES) auditLog.splice(0, auditLog.length - MAX_AUDIT_ENTRIES);
    writeHubMeta(db, COMPUTER_AUDIT_META_KEY, auditLog);
    safeNotify(onAuditEntry, clonePlain(entry));
    return entry;
  }

  const auditForRecord = (rec, event, extra = {}) =>
    appendAudit({ event, agent: rec.agent, action: rec.action, approvalId: rec.id, paramsRedacted: rec.params_redacted, ...extra });

  function finalizeRecord(rec, audit, notify = true) {
    rec.audit_hash = audit.entry_hash;
    resolvedApprovals.set(rec.id, clonePlain(rec));
    if (resolvedApprovals.size > MAX_RESOLVED_HISTORY) {
      const oldest = resolvedApprovals.keys().next().value;
      if (oldest !== undefined) resolvedApprovals.delete(oldest);
    }
    if (notify) safeNotify(onApprovalChanged, { action: 'resolved', approval: clonePlain(rec) });
  }

  function detachPending(pending) {
    pendingApprovals.delete(pending.record.id);
    clearTimeout(pending.timer);
    if (pending.signal && pending.onAbort) pending.signal.removeEventListener('abort', pending.onAbort);
  }

  const approvalOutcome = (ok, status, action, publicMeta, auditHash, extra = {}) => ({
    ok, approved: ok, status, action, ...publicMeta, ...extra, audit_hash: auditHash,
  });

  function resolveRejected(pending, { status, auditEvent, decidedBy = null, reason, flagKey = null, notify = true }) {
    detachPending(pending);
    const rec = pending.record;
    rec.status = status;
    if (decidedBy !== null) rec.decided_by = String(decidedBy || 'human').slice(0, 64);
    rec.decided_at = nowIso();
    rec.note = reason;
    const audit = auditForRecord(rec, auditEvent, { decidedBy, note: reason });
    finalizeRecord(rec, audit, notify);
    pending.resolve(approvalOutcome(false, status, rec.action, pending.publicMeta, audit.entry_hash, {
      ...(flagKey ? { [flagKey]: true } : {}),
      approval_id: rec.id,
      reason,
    }));
    return rec;
  }

  const status = () => ({
    ok: true,
    enabled: state.enabled,
    requireApprovalForRead: state.requireApprovalForRead,
    pendingCount: pendingApprovals.size,
    auditCount: auditLog.length,
    auditRootHash: lastAuditHash,
    platform: process.platform,
    updated_at: state.updated_at,
  });

  function assertEnabled(agent, action) {
    if (!state.enabled) {
      appendAudit({ event: 'blocked_disabled', agent, action, paramsRedacted: {}, note: 'Blocked while Computer Use is disabled' });
      throw statusError(403, DISABLED_ERROR_MSG);
    }
  }

  function setEnabled(enabled, { requireApprovalForRead, actor = 'human' } = {}) {
    if (typeof enabled !== 'boolean') throw statusError(400, 'enabled must be a boolean');
    if (requireApprovalForRead !== undefined && typeof requireApprovalForRead !== 'boolean') {
      throw statusError(400, 'requireApprovalForRead must be a boolean');
    }
    const prevEnabled = state.enabled;
    state = { enabled, requireApprovalForRead: requireApprovalForRead ?? state.requireApprovalForRead, updated_at: nowIso() };
    writeHubMeta(db, COMPUTER_META_KEY, state);

    const cancelledIds = [];
    if (!enabled) {
      for (const pending of [...pendingApprovals.values()]) {
        resolveRejected(pending, { status: 'denied', auditEvent: 'denied', decidedBy: actor, reason: KILL_SWITCH_DENY_REASON, flagKey: 'killed', notify: false });
        cancelledIds.push(pending.record.id);
      }
    }
    appendAudit({
      event: enabled ? 'enabled' : 'kill_switch',
      agent: String(actor || 'human'),
      action: 'toggle',
      paramsRedacted: enabled
        ? { enabled: true, requireApprovalForRead: state.requireApprovalForRead }
        : { enabled: false, previously_enabled: prevEnabled, cancelled_approvals: cancelledIds },
      decidedBy: actor,
      note: enabled ? 'Computer Use opted in by owner' : KILL_SWITCH_DENY_REASON,
    });
    if (cancelledIds.length > 0) safeNotify(onApprovalChanged, { action: 'resolved' });
    return status();
  }

  function parkForApproval({ agent, action, summary, paramsRedacted, publicMeta = {}, signal = null, executeFn }) {
    if (signal?.aborted) {
      const abortAudit = appendAudit({ event: 'aborted', agent, action, paramsRedacted, note: 'Request aborted before approval could be queued' });
      return Promise.resolve(approvalOutcome(false, 'aborted', action, publicMeta, abortAudit.entry_hash, { aborted: true, reason: 'Request aborted before approval' }));
    }
    const id = `cu_${crypto.randomBytes(6).toString('hex')}`;
    const createdMs = Date.now();
    const record = {
      id,
      agent: String(agent || 'mcp').slice(0, 64),
      action: String(action),
      summary: redactSecrets(String(summary || action)).slice(0, 300),
      params_redacted: clonePlain(paramsRedacted),
      status: 'pending',
      created_at: new Date(createdMs).toISOString(),
      expires_at: new Date(createdMs + timeoutMs).toISOString(),
    };
    auditForRecord(record, 'approval_requested', { note: record.summary });

    return new Promise((resolve, reject) => {
      const entry = { record, publicMeta, executeFn, resolve, reject, timer: null, signal, onAbort: null };
      const rejectIfPending = (opts) => { if (pendingApprovals.has(id)) resolveRejected(entry, opts); };
      entry.timer = setTimeout(
        () => rejectIfPending({ status: 'timed_out', auditEvent: 'timed_out', reason: 'Approval timed out (fail-closed)', flagKey: 'timed_out' }),
        timeoutMs,
      );
      if (signal) {
        entry.onAbort = () => rejectIfPending({ status: 'aborted', auditEvent: 'aborted', reason: 'Request aborted before approval', flagKey: 'aborted' });
        signal.addEventListener('abort', entry.onAbort, { once: true });
      }
      pendingApprovals.set(id, entry);
      safeNotify(onApprovalChanged, { action: 'requested', approval: clonePlain(record) });
    });
  }

  async function decideApproval(id, { decision, decidedBy = 'human', note = '' } = {}) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw statusError(400, 'Approval id is required');
    const cleanDecision = String(decision || '').trim().toLowerCase();
    if (cleanDecision !== 'approve' && cleanDecision !== 'deny') throw statusError(400, "decision must be 'approve' or 'deny'");
    const pending = pendingApprovals.get(cleanId);
    if (!pending) {
      const prior = resolvedApprovals.get(cleanId);
      if (prior) throw statusError(409, `Computer Use approval '${cleanId}' is already '${prior.status}'`);
      throw statusError(404, `Computer Use approval '${cleanId}' not found`);
    }

    const decider = String(decidedBy || 'human').slice(0, 64);
    const safeNote = redactSecrets(String(note || '').trim()).slice(0, 500);
    if (cleanDecision === 'deny' || !state.enabled) {
      const reason = !state.enabled ? KILL_SWITCH_DENY_REASON : safeNote || 'Denied by human owner';
      return clonePlain(resolveRejected(pending, { status: 'denied', auditEvent: 'denied', decidedBy: decider, reason }));
    }

    detachPending(pending);
    const rec = Object.assign(pending.record, { decided_by: decider, decided_at: nowIso(), note: safeNote, status: 'approved' });
    try {
      const execResult = await pending.executeFn();
      const execAudit = auditForRecord(rec, 'executed', { decidedBy: decider, note: safeNote || 'Approved by human owner' });
      finalizeRecord(rec, execAudit);
      pending.resolve(approvalOutcome(true, 'approved', rec.action, pending.publicMeta, execAudit.entry_hash, { ...(execResult || {}), approval_id: rec.id }));
      return clonePlain(rec);
    } catch (err) {
      const errMsg = redactSecrets(String(err?.message || 'Computer Use execution failed')).slice(0, 500);
      Object.assign(rec, { status: 'failed', error: errMsg });
      finalizeRecord(rec, auditForRecord(rec, 'error', { decidedBy: decider, error: errMsg }));
      const wrapped = statusError(Number.isInteger(err?.status) ? err.status : 500, errMsg);
      pending.reject(wrapped);
      throw wrapped;
    }
  }

  function normalizeScreenshotOutput(raw) {
    if (!raw || typeof raw !== 'object') throw statusError(503, 'Computer Use driver returned an invalid screenshot result');
    const base64 = (typeof raw.base64 === 'string' && raw.base64)
      || (typeof raw.data === 'string' && raw.data)
      || (Buffer.isBuffer(raw.buffer) && raw.buffer.length ? raw.buffer.toString('base64') : '');
    if (!base64) throw statusError(503, 'Computer Use driver returned empty screenshot data');
    return {
      base64,
      mimeType: typeof raw.mimeType === 'string' && raw.mimeType ? raw.mimeType : 'image/png',
      bytes: Number.isInteger(raw.bytes) && raw.bytes >= 0 ? raw.bytes : Buffer.from(base64, 'base64').length,
      width: Number.isInteger(raw.width) && raw.width > 0 ? raw.width : null,
      height: Number.isInteger(raw.height) && raw.height > 0 ? raw.height : null,
    };
  }

  function normalizeWindowsOutput(raw) {
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.windows) ? raw.windows : [];
    const windows = list.slice(0, 200).map((w) => ({
      title: redactSecrets(String(w?.title ?? '')).slice(0, 300),
      app: String(w?.app ?? '').slice(0, 120),
      bounds: w?.bounds && typeof w.bounds === 'object'
        ? { x: Number(w.bounds.x) || 0, y: Number(w.bounds.y) || 0, width: Math.max(0, Number(w.bounds.width) || 0), height: Math.max(0, Number(w.bounds.height) || 0) }
        : null,
    }));
    return { count: windows.length, windows };
  }

  async function runReadAction({ action, agent, signal, summary, executeFn, auditParams, defaultErr }) {
    assertEnabled(agent, action);
    if (state.requireApprovalForRead) {
      return parkForApproval({ agent, action, summary, paramsRedacted: {}, signal, executeFn });
    }
    try {
      const res = await executeFn();
      const entry = appendAudit({ event: 'executed', agent, action, paramsRedacted: auditParams(res) });
      return { ok: true, approved: true, action, ...res, audit_hash: entry.entry_hash };
    } catch (err) {
      const errMsg = redactSecrets(String(err?.message || defaultErr)).slice(0, 500);
      appendAudit({ event: 'error', agent, action, paramsRedacted: {}, error: errMsg });
      throw statusError(Number.isInteger(err?.status) ? err.status : 500, errMsg);
    }
  }

  const withReason = (base, r) => (r ? `${base} — ${r}` : base);

  async function click(args = {}, { agent = 'mcp', signal = null } = {}) {
    assertEnabled(agent, 'click');
    const valid = validateClickArgs(args);
    const safeReason = valid.reason ? redactSecrets(valid.reason) : '';
    const coords = { x: valid.x, y: valid.y, button: valid.button };
    return parkForApproval({
      agent,
      action: 'click',
      summary: withReason(`@${agent} wants to ${valid.button}-click (${valid.x}, ${valid.y})`, safeReason),
      paramsRedacted: { ...coords, ...(safeReason ? { reason: safeReason } : {}) },
      publicMeta: coords,
      signal,
      executeFn: async () => { await activeDriver.click(coords); return coords; },
    });
  }

  async function type(args = {}, { agent = 'mcp', signal = null } = {}) {
    assertEnabled(agent, 'type');
    const valid = validateTypeArgs(args);
    const safeReason = valid.reason ? redactSecrets(valid.reason) : '';
    const redactedText = valid.text ? redactSecrets(valid.text) : '';
    const parts = [];
    if (valid.text) {
      const snippet = redactedText.length > 60 ? `${redactedText.slice(0, 60)}…` : redactedText;
      parts.push(`type "${snippet}" (${valid.text.length} chars)`);
    }
    if (valid.key) parts.push(`press ${valid.key}`);
    const publicMeta = { typed_length: valid.text.length, key: valid.key || null };
    return parkForApproval({
      agent,
      action: 'type',
      summary: withReason(`@${agent} wants to ${parts.join(' + ')}`, safeReason),
      paramsRedacted: {
        ...(valid.text ? { text: redactedText, text_length: valid.text.length, redacted: redactedText !== valid.text } : {}),
        ...(valid.key ? { key: valid.key } : {}),
        ...(safeReason ? { reason: safeReason } : {}),
      },
      publicMeta,
      signal,
      executeFn: async () => { await activeDriver.type({ text: valid.text, key: valid.key }); return publicMeta; },
    });
  }

  function close() {
    for (const pending of [...pendingApprovals.values()]) {
      detachPending(pending);
      Object.assign(pending.record, { status: 'closed', decided_at: nowIso() });
      pending.resolve(approvalOutcome(false, 'closed', pending.record.action, pending.publicMeta, lastAuditHash, {
        closed: true,
        approval_id: pending.record.id,
        reason: 'Hub server closing',
      }));
    }
  }

  return {
    status,
    setEnabled,
    listPendingApprovals: () => [...pendingApprovals.values()].map((p) => clonePlain(p.record)),
    decideApproval,
    getAuditLog: () => auditLog.map((e) => clonePlain(e)),
    screenshot: ({ agent = 'mcp', signal = null } = {}) =>
      runReadAction({
        action: 'screenshot',
        agent,
        signal,
        summary: `@${agent} wants to capture a desktop screenshot`,
        executeFn: async () => normalizeScreenshotOutput(await activeDriver.screenshot()),
        auditParams: (s) => ({ bytes: s.bytes, mimeType: s.mimeType }),
        defaultErr: 'Screenshot failed',
      }),
    windows: ({ agent = 'mcp', signal = null } = {}) =>
      runReadAction({
        action: 'windows',
        agent,
        signal,
        summary: `@${agent} wants to list visible desktop windows`,
        executeFn: async () => normalizeWindowsOutput(await activeDriver.windows()),
        auditParams: (r) => ({ count: r.count }),
        defaultErr: 'Listing windows failed',
      }),
    click,
    type,
    close,
  };
}
