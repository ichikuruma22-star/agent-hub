// Supervised background jobs & watchers (shell: false, protected-action guards, secret redaction).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { nowIso } from '../config.mjs';
import { buildChildEnv, killTree, resolveCommand } from './env.mjs';
import { protectedReason } from './protected.mjs';
import { looksLikeSecret, redactSecrets } from './schema.mjs';
import { worktreeEnv } from '../worktrees.mjs';

const VALID_POLICIES = new Set(['never', 'on-failure', 'always']);
const MAX_LOG_CHUNKS = 100;
const MAX_LOG_BYTES = 32 * 1024;
const MAX_CRASH_WINDOW_MS = 60_000;
const MAX_FAST_CRASHES = 5;

export function normalizeJobConfig(input = {}, { defaultCwd = '' } = {}) {
  const name = String(input.name || '').trim().slice(0, 80);
  if (!name) throw new Error('job name is required');
  if (looksLikeSecret(name)) throw new Error('job name looks like a secret');

  const command = String(input.command || '').trim();
  if (!command || command.length > 260 || /[\0\r\n]/.test(command)) throw new Error('job command must be a valid executable path or name');
  if (looksLikeSecret(command)) throw new Error('job command looks like a secret');

  const rawArgs = Array.isArray(input.args)
    ? input.args
    : typeof input.args === 'string' && input.args.trim()
      ? input.args.trim().split(/\s+/)
      : [];
  const args = rawArgs.map((a) => String(a ?? '')).slice(0, 32);
  for (const a of args) {
    if (a.length > 1000 || a.includes('\0')) throw new Error('invalid job argument');
    if (looksLikeSecret(a)) throw new Error('job args look like a secret; pass via environment instead');
  }

  const blocked = protectedReason('Bash', { command: [command, ...args].join(' ') });
  if (blocked) throw new Error(`job command refused (${blocked}): protected actions cannot run unattended`);

  const cwd = String(input.cwd ?? '').trim().slice(0, 500) || defaultCwd;
  if (cwd && /[\0\r\n]/.test(cwd)) throw new Error('invalid job working folder');
  if (cwd && !fs.existsSync(cwd)) throw new Error(`job working folder does not exist: ${cwd}`);

  const restart_policy = String(input.restart_policy || 'on-failure').trim();
  if (!VALID_POLICIES.has(restart_policy)) throw new Error("restart_policy must be 'never', 'on-failure', or 'always'");

  const intervalRaw = Number(input.interval_sec ?? 0);
  const interval_sec = Number.isFinite(intervalRaw) && intervalRaw > 0 ? Math.min(Math.round(intervalRaw), 86400) : 0;
  return { name, command, args, cwd, restart_policy, interval_sec, auto_start: Boolean(input.auto_start) };
}

export class JobSupervisor {
  constructor(store, { defaultCwd = '', baseEnv = process.env, broadcast = () => {}, backoffBaseMs = 400 } = {}) {
    this.store = store;
    this.defaultCwd = defaultCwd;
    this.baseEnv = baseEnv;
    this.broadcast = broadcast;
    this.backoffBaseMs = Math.max(50, Number(backoffBaseMs) || 400);
    this.live = new Map();
    this.closed = false;
  }

  startAutoJobs() {
    if (this.closed) return;
    for (const job of this.store.listJobs()) {
      if (job.auto_start && job.status !== 'running') {
        try { this.startJob(job.id); } catch { /* recorded on job */ }
      }
    }
  }

  listJobs() {
    return this.store.listJobs().map((j) => ({ ...j, pid: this.live.get(j.id)?.child?.pid ?? j.pid ?? null }));
  }

  getJobLogs(id) {
    const job = this.store.getJob(id);
    if (!job) return null;
    const rt = this.live.get(id);
    return { id: job.id, name: job.name, status: job.status, logs: rt ? rt.logs.slice() : this.store.getJobLogs(id) };
  }

  createJob(input, { createdBy = 'owner', start = false } = {}) {
    const norm = normalizeJobConfig(input, { defaultCwd: this.defaultCwd });
    const job = this.store.createJob({ ...norm, created_by: createdBy });
    this.broadcast('job_updated', { job });
    return start || norm.auto_start ? this.startJob(job.id) : job;
  }

  startJob(id) {
    if (this.closed) throw new Error('hub is shutting down');
    const job = this.store.getJob(id);
    if (!job) return null;
    let rt = this.live.get(id);
    if (rt?.child) return job;
    if (rt) this.#clearTimer(rt);
    const logs = rt ? rt.logs : this.store.getJobLogs(id);
    const bytes = logs.reduce((n, l) => n + String(l.text || '').length, 0);
    rt = { child: null, timer: null, stopping: false, crashTimes: rt?.crashTimes || [], logs, bytes };
    this.live.set(id, rt);
    this.#spawn(job, rt);
    return this.store.getJob(id);
  }

  async stopJob(id) {
    if (!this.store.getJob(id)) return null;
    const rt = this.live.get(id);
    if (rt) {
      rt.stopping = true;
      this.#clearTimer(rt);
      if (rt.child) await this.#stopChild(rt.child);
      this.#flushLogs(id, rt);
      this.live.delete(id);
    }
    return this.#setState(id, { status: 'stopped', pid: null, last_stopped_at: nowIso() });
  }

  async restartJob(id) {
    if (!this.store.getJob(id)) return null;
    await this.stopJob(id);
    return this.startJob(id);
  }

  async deleteJob(id) {
    if (!this.store.getJob(id)) return false;
    await this.stopJob(id);
    const ok = this.store.deleteJob(id);
    if (ok) this.broadcast('job_updated', { id, deleted: true });
    return ok;
  }

  async close() {
    this.closed = true;
    await Promise.all([...this.live.keys()].map((id) => this.stopJob(id).catch(() => {})));
  }

  #stopChild(child) {
    return new Promise((resolve) => {
      let settled = false;
      const done = () => { if (!settled) { settled = true; clearTimeout(fallback); resolve(); } };
      const fallback = setTimeout(done, 2500);
      child.once('close', done);
      if (child.pid) killTree(child, { graceMs: 1500 });
    });
  }

  #clearTimer(rt) {
    if (rt.timer) { clearTimeout(rt.timer); rt.timer = null; }
  }

  #setState(id, patch) {
    const job = this.store.updateJob(id, patch);
    this.broadcast('job_updated', { job });
    return job;
  }

  #scheduleRespawn(id, rt, delayMs, bumpRestart = false) {
    rt.timer = setTimeout(() => {
      rt.timer = null;
      if (this.closed || rt.stopping) return;
      const fresh = this.store.getJob(id);
      if (!fresh) return;
      if (bumpRestart) this.store.updateJob(id, { restart_count: (fresh.restart_count || 0) + 1 });
      this.#spawn(fresh, rt);
    }, delayMs);
    rt.timer.unref?.();
  }

  #appendLog(id, rt, stream, rawText) {
    const text = redactSecrets(String(rawText || '')).slice(0, 4096);
    if (!text) return;
    const entry = { at: nowIso(), stream, text };
    rt.logs.push(entry);
    rt.bytes += text.length;
    while (rt.logs.length > MAX_LOG_CHUNKS || rt.bytes > MAX_LOG_BYTES) {
      const dropped = rt.logs.shift();
      if (!dropped) break;
      rt.bytes = Math.max(0, rt.bytes - String(dropped.text || '').length);
    }
    this.broadcast('job_log', { job_id: id, ...entry }, true);
  }

  #flushLogs(id, rt) {
    try { this.store.updateJob(id, { logs_json: JSON.stringify(rt.logs) }); } catch { /* deleted/closed */ }
  }

  #spawn(job, rt) {
    if (this.closed || rt.stopping) return;
    let child;
    try {
      const resolved = resolveCommand(job.command, { env: this.baseEnv });
      const file = resolved ? resolved.file : job.command;
      const spawnArgs = resolved ? [...resolved.prefixArgs, ...(job.args || [])] : job.args || [];
      const cwd = job.cwd || this.defaultCwd || process.cwd();
      child = spawn(file, spawnArgs, {
        cwd,
        env: buildChildEnv(worktreeEnv(cwd, this.baseEnv), this.baseEnv),
        shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      this.#appendLog(job.id, rt, 'system', `Failed to start: ${err.message}`);
      this.#flushLogs(job.id, rt);
      this.#setState(job.id, { status: 'failed', pid: null, last_stopped_at: nowIso() });
      return;
    }

    rt.child = child;
    this.#setState(job.id, { status: 'running', pid: child.pid ?? null, last_started_at: nowIso() });

    let settled = false;
    const onFinish = (code) => {
      if (settled) return;
      settled = true;
      if (rt.child === child) rt.child = null;
      const exitCode = Number.isInteger(code) ? code : 1;
      this.#flushLogs(job.id, rt);
      if (this.closed || rt.stopping) return;

      const latest = this.store.getJob(job.id);
      if (!latest) return;
      const baseStop = { pid: null, last_exit_code: exitCode, last_stopped_at: nowIso() };

      if (latest.interval_sec > 0) {
        this.#setState(job.id, { ...baseStop, status: 'scheduled' });
        return this.#scheduleRespawn(job.id, rt, latest.interval_sec * 1000, true);
      }

      if (!(latest.restart_policy === 'always' || (latest.restart_policy === 'on-failure' && exitCode !== 0))) {
        this.live.delete(job.id);
        return this.#setState(job.id, { ...baseStop, status: exitCode === 0 ? 'stopped' : 'failed' });
      }

      const now = Date.now();
      rt.crashTimes = rt.crashTimes.filter((t) => now - t < MAX_CRASH_WINDOW_MS);
      rt.crashTimes.push(now);
      if (rt.crashTimes.length > MAX_FAST_CRASHES) {
        this.#appendLog(job.id, rt, 'system', `Crash loop detected (${rt.crashTimes.length} restarts in 60s); pausing job.`);
        this.#flushLogs(job.id, rt);
        this.live.delete(job.id);
        return this.#setState(job.id, { ...baseStop, status: 'crashed' });
      }

      const nextCount = (latest.restart_count || 0) + 1;
      const delayMs = Math.min(this.backoffBaseMs * Math.pow(2, Math.min(rt.crashTimes.length - 1, 5)), 30_000);
      this.#appendLog(job.id, rt, 'system', `Exited with code ${exitCode}; restarting in ${delayMs}ms (attempt #${nextCount}).`);
      this.#flushLogs(job.id, rt);
      this.#setState(job.id, { ...baseStop, status: 'scheduled', restart_count: nextCount });
      this.#scheduleRespawn(job.id, rt, delayMs, false);
    };

    child.stdout?.on('data', (chunk) => this.#appendLog(job.id, rt, 'stdout', chunk.toString('utf8')));
    child.stderr?.on('data', (chunk) => this.#appendLog(job.id, rt, 'stderr', chunk.toString('utf8')));
    child.on('error', (err) => { this.#appendLog(job.id, rt, 'system', `Process error: ${err.message}`); onFinish(1); });
    child.once('close', onFinish);
  }
}
