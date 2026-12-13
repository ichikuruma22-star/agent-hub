// Bring-your-own API keys in the OS secret store (zero npm deps):
// Windows Credential Manager (stdin), macOS Keychain (`security`), Linux Secret Service (`secret-tool`, stdin).
import { spawn, spawnSync } from 'node:child_process';
import { killTree } from './env.mjs';

export const KEY_NAME_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const TARGET = (name) => `agent-hub:${name}`;

const WIN_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class AhCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct CREDENTIAL {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist;
    public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredWriteW(ref CREDENTIAL c, int flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredReadW(string target, int type, int flags, out IntPtr cred);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredDeleteW(string target, int type, int flags);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr p);
  public static void Write(string target, string secret) {
    byte[] b = Encoding.Unicode.GetBytes(secret);
    CREDENTIAL c = new CREDENTIAL { Type = 1, TargetName = target, UserName = "agent-hub", Persist = 2, CredentialBlobSize = b.Length, CredentialBlob = Marshal.AllocHGlobal(b.Length) };
    Marshal.Copy(b, 0, c.CredentialBlob, b.Length);
    try { if (!CredWriteW(ref c, 0)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error()); } finally { Marshal.FreeHGlobal(c.CredentialBlob); }
  }
  public static string Read(string target) {
    IntPtr p; if (!CredReadW(target, 1, 0, out p)) return null;
    try { CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL)); byte[] b = new byte[c.CredentialBlobSize]; Marshal.Copy(c.CredentialBlob, b, 0, b.Length); return Encoding.Unicode.GetString(b); }
    finally { CredFree(p); }
  }
  public static bool Delete(string target) { return CredDeleteW(target, 1, 0); }
}
'@
$op = $env:AH_OP; $target = $env:AH_TARGET
if ($op -eq 'set') { [AhCred]::Write($target, [Console]::In.ReadToEnd()); 'ok' }
elseif ($op -eq 'get') { $s = [AhCred]::Read($target); if ($null -eq $s) { exit 3 } else { [Console]::Out.Write($s) } }
elseif ($op -eq 'del') { if ([AhCred]::Delete($target)) { 'ok' } else { exit 3 } }
`;

const WIN_SCRIPT_B64 = Buffer.from(WIN_SCRIPT, 'utf16le').toString('base64');

function runSync(cmd, args, { input = '', env = {} } = {}) {
  const r = spawnSync(cmd, args, { input, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 30000, windowsHide: true });
  if (r.error) throw new Error(`${cmd}: ${r.error.message}`);
  return r;
}

function runAsync(cmd, args, { input = '', env = {}, timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let child;
    const finish = (fn, val) => { if (!settled) { settled = true; clearTimeout(timer); fn(val); } };
    const timer = setTimeout(() => { if (child) killTree(child); finish(reject, new Error(`${cmd}: timed out after ${Math.round(timeoutMs / 1000)}s`)); }, timeoutMs);
    timer.unref?.();
    try {
      child = spawn(cmd, args, { env: { ...process.env, ...env }, windowsHide: true, detached: process.platform !== 'win32', shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      return finish(reject, new Error(`${cmd}: ${err.message}`));
    }
    child.stdout?.on('data', (d) => (stdout += d.toString('utf8')));
    child.stderr?.on('data', (d) => (stderr += d.toString('utf8')));
    child.on('error', (err) => finish(reject, new Error(`${cmd}: ${err.message}`)));
    child.on('close', (status) => finish(resolve, { status, stdout, stderr }));
    child.stdin?.on('error', () => {});
    if (input) child.stdin?.end(String(input), 'utf8');
    else child.stdin?.end();
  });
}

function parsePosix(op, label, requireOutput) {
  return (r) => {
    if (op === 'set') {
      if (r.status !== 0) throw new Error(`${label}: ${String(r.stderr).trim() || `exit ${r.status}`}`);
      return true;
    }
    if (op === 'get') return r.status === 0 && (!requireOutput || r.stdout) ? r.stdout.replace(/\n$/, '') : null;
    return r.status === 0 ? true : null;
  };
}

function backendSpec(platform, op, name, secret = '') {
  if (platform === 'win32') {
    return {
      cmd: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', WIN_SCRIPT_B64],
      opts: { input: secret, env: { AH_OP: op, AH_TARGET: TARGET(name) } },
      parse(r) {
        if (r.status === 3) return null;
        if (r.status !== 0) throw new Error(`Credential Manager: ${String(r.stderr || '').split(/\r?\n/).find((l) => l.trim()) || `exit ${r.status}`}`);
        return op === 'get' ? r.stdout : true;
      },
    };
  }
  if (platform === 'darwin') {
    const base = ['-a', 'agent-hub', '-s', TARGET(name)];
    const args = op === 'set' ? ['add-generic-password', '-U', ...base, '-w', secret] : op === 'get' ? ['find-generic-password', ...base, '-w'] : ['delete-generic-password', ...base];
    return { cmd: 'security', args, opts: {}, parse: parsePosix(op, 'Keychain', false) };
  }
  const attrs = ['service', 'agent-hub', 'key', name];
  return {
    cmd: 'secret-tool',
    args: op === 'set' ? ['store', `--label=Agent Hub: ${name}`, ...attrs] : [op === 'get' ? 'lookup' : 'clear', ...attrs],
    opts: op === 'set' ? { input: secret } : {},
    parse: parsePosix(op, 'Secret Service', true),
  };
}

const makeOsBackend = (platform, asyncMode) => (op, name, secret = '') => {
  const { cmd, args, opts, parse } = backendSpec(platform, op, name, secret);
  return asyncMode ? runAsync(cmd, args, opts).then(parse) : parse(runSync(cmd, args, opts));
};

export class Keychain {
  constructor({ platform = process.platform, backend = null, asyncBackend = null } = {}) {
    this.platform = platform;
    this.backend = backend || makeOsBackend(platform, false);
    this.asyncBackend = asyncBackend || (backend ? async (op, name, secret) => backend(op, name, secret) : makeOsBackend(platform, true));
    this.cache = new Map();
    this.inflightGets = new Map();
  }

  get storeName() {
    return this.platform === 'win32' ? 'Windows Credential Manager' : this.platform === 'darwin' ? 'macOS Keychain' : 'Secret Service (secret-tool)';
  }

  #validateWrite(name, secret) {
    if (!KEY_NAME_RE.test(name)) throw new Error('key names use a-z, 0-9, ., - and _ (up to 64)');
    const value = String(secret ?? '');
    if (!value.trim()) throw new Error('the key is empty');
    if (value.length > 8192) throw new Error('the key is too long');
    return value;
  }

  #cacheWrite(name, value) {
    this.cache.set(name, value);
    this.inflightGets.delete(name);
    return true;
  }

  set(name, secret) {
    const v = this.#validateWrite(name, secret);
    this.backend('set', name, v);
    return this.#cacheWrite(name, v);
  }

  async setAsync(name, secret) {
    const v = this.#validateWrite(name, secret);
    await this.asyncBackend('set', name, v);
    return this.#cacheWrite(name, v);
  }

  get(name) {
    if (!KEY_NAME_RE.test(name)) return null;
    if (this.cache.has(name)) return this.cache.get(name);
    const v = this.backend('get', name);
    if (v != null) this.cache.set(name, v);
    return v ?? null;
  }

  async getAsync(name) {
    if (!KEY_NAME_RE.test(name)) return null;
    if (this.cache.has(name)) return this.cache.get(name);
    const existing = this.inflightGets.get(name);
    if (existing) return existing;
    const p = Promise.resolve(this.asyncBackend('get', name))
      .then((v) => { if (v != null) this.cache.set(name, v); return v ?? null; })
      .finally(() => { if (this.inflightGets.get(name) === p) this.inflightGets.delete(name); });
    this.inflightGets.set(name, p);
    return p;
  }

  delete(name) {
    this.invalidate(name);
    return KEY_NAME_RE.test(name) ? Boolean(this.backend('del', name)) : false;
  }

  async deleteAsync(name) {
    this.invalidate(name);
    return KEY_NAME_RE.test(name) ? Boolean(await this.asyncBackend('del', name)) : false;
  }

  invalidate(name = null) {
    if (name == null) {
      this.cache.clear();
      this.inflightGets.clear();
    } else {
      this.cache.delete(name);
      this.inflightGets.delete(name);
    }
  }
}

/** In-memory backend for tests and for platforms without a store. */
export function memoryBackend() {
  const m = new Map();
  return (op, name, secret) => (op === 'set' ? m.set(name, secret) && true : op === 'get' ? (m.has(name) ? m.get(name) : null) : m.delete(name) || null);
}
