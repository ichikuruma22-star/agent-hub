/**
 * Stateful and multi-step randomized property tests mined from Agent Hub's
 * bug-fix history (v1.0.0 through v4.2.0, PRs #1-#43).
 *
 * Run standalone:  node --no-warnings --test test/property-stateful.test.mjs
 * Reproduce seed:  PROP_SEED=<seed> node --no-warnings --test test/property-stateful.test.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { forAll, forAllAsync, gen } from './helpers/prng.mjs';
import {
  HubDB,
  leasePatternsOverlap,
} from '../src/db.mjs';
import { AutoWakeEngine } from '../src/auto-wake.mjs';
import {
  createAutomationEngine,
  deleteWorkspaceSkill,
  loadWorkspaceSkills,
  saveWorkspaceSkill,
} from '../src/automations.mjs';
import { RunnerStore } from '../src/runners/store.mjs';
import { handleA2aRpc } from '../src/a2a.mjs';
import { executeTool, handleMcpRpc } from '../src/mcp-core.mjs';
import { createHubServer } from '../src/server.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `ahub-prop-${prefix}-`));
}

function rmDirSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore cleanup race on Windows */
  }
}

function resetMessagesAndClaims(db) {
  db.db.exec(`
    DELETE FROM message_deliveries;
    DELETE FROM message_mentions;
    DELETE FROM message_reactions;
    DELETE FROM message_acks;
    DELETE FROM messages;
    DELETE FROM channel_cursors;
    DELETE FROM agent_cursors;
    DELETE FROM claims;
    DELETE FROM automations;
    DELETE FROM automation_runs;
    DELETE FROM skills;
  `);
}

describe('Bug Class #10: Exclusive file leases state machine, worktree locks & workspace-scoped prerequisites (#39, #43, eda8493)', () => {
  const AGENTS = ['claude', 'codex', 'gemini'];
  const WORKSPACES = ['default', 'ws-alpha'];
  const SCOPES = ['scope-a', 'scope-b', 'scope-c', 'scope-d'];
  const PATH_POOL = [
    ['src/auth/**'],
    ['src/auth/jwt.mjs'],
    ['src/db.mjs'],
    ['src/*.mjs'],
    ['docs/README.md'],
    ['src/auth/jwt.mjs', 'docs/README.md'],
  ];

  const leaseCmdGen = gen.oneOf(
    gen.record({
      op: gen.constant('claim'),
      ws: gen.pick(WORKSPACES),
      scope: gen.pick(SCOPES),
      owner: gen.pick(AGENTS),
      mode: gen.pick(['exclusive', 'shared']),
      paths: gen.pick(PATH_POOL),
    }),
    gen.record({
      op: gen.constant('update'),
      ws: gen.pick(WORKSPACES),
      scope: gen.pick(SCOPES),
      owner: gen.pick(AGENTS),
      mode: gen.pick(['exclusive', 'shared']),
      paths: gen.pick(PATH_POOL),
      status: gen.pick(['active', 'done', 'released', 'blocked']),
    }),
    gen.record({
      op: gen.constant('release'),
      ws: gen.pick(WORKSPACES),
      scope: gen.pick(SCOPES),
      status: gen.pick(['done', 'released', 'blocked', 'active']),
    }),
    gen.record({
      op: gen.constant('expire'),
      ws: gen.pick(WORKSPACES),
      scope: gen.pick(SCOPES),
    }),
    gen.record({
      op: gen.constant('renew'),
      ws: gen.pick(WORKSPACES),
      scope: gen.pick(SCOPES),
      ttl: gen.pick([0, 30, 60]),
    }),
  );

  function assertNoExclusiveOverlap(db, ws) {
    const active = db.listClaims({ status: 'active', workspace_id: ws });
    for (const c of active) {
      assert.equal(c.expired, false, `active claim ${c.scope_key} is expired`);
    }
    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        const a = active[i];
        const b = active[j];
        if (a.owner === b.owner) continue;
        if (a.mode !== 'exclusive' && b.mode !== 'exclusive') continue;
        for (const pa of a.paths) {
          for (const pb of b.paths) {
            assert.equal(
              leasePatternsOverlap(pa, pb),
              false,
              `exclusive lease violation in ${ws}: ${a.scope_key}(@${a.owner},${a.mode},${pa}) overlaps ${b.scope_key}(@${b.owner},${b.mode},${pb})`,
            );
          }
        }
      }
    }
  }

  it('preserves exclusive file-lease mutual exclusion across claim, edit, release, reactivate, expiry and renewal', () => {
    const db = new HubDB(':memory:');
    db.createWorkspace({ id: 'ws-alpha', name: 'Alpha' });
    for (const a of AGENTS) db.touchAgent(a, 'online', 'test');
    try {
      forAll(
        gen.commandSequence(leaseCmdGen, { min: 4, max: 18 }),
        (cmds) => {
          db.db.exec('DELETE FROM claims');
          for (const cmd of cmds) {
            if (cmd.op === 'claim') {
              db.claimTarget({
                scope_key: cmd.scope,
                target: cmd.scope,
                workspace_id: cmd.ws,
                owner: cmd.owner,
                mode: cmd.mode,
                paths: cmd.paths,
                force: false,
              });
            } else if (cmd.op === 'update') {
              try {
                db.updateClaim(cmd.scope, {
                  workspace_id: cmd.ws,
                  owner: cmd.owner,
                  mode: cmd.mode,
                  paths: cmd.paths,
                  status: cmd.status,
                });
              } catch (err) {
                if (err?.status !== 409) throw err;
              }
            } else if (cmd.op === 'release') {
              try {
                db.releaseClaim({
                  scope_key: cmd.scope,
                  workspace_id: cmd.ws,
                  status: cmd.status,
                });
              } catch (err) {
                if (err?.status !== 409) throw err;
              }
            } else if (cmd.op === 'expire') {
              const past = new Date(Date.now() - 120_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
              db.db
                .prepare("UPDATE claims SET expires_at = ? WHERE scope_key = ? AND workspace_id = ? AND status = 'active'")
                .run(past, cmd.scope, cmd.ws);
            } else if (cmd.op === 'renew') {
              try {
                db.renewClaim(cmd.scope, { workspace_id: cmd.ws, ttl_minutes: cmd.ttl });
              } catch (err) {
                if (err?.status !== 409) throw err;
              }
            }

            for (const ws of WORKSPACES) {
              assertNoExclusiveOverlap(db, ws);
            }
          }

          const allActive = db.listClaims({ status: 'active', workspace_id: 'default', include_expired: true });
          const liveActive = db.listClaims({ status: 'active', workspace_id: 'default' });
          assert.ok(allActive.length >= liveActive.length);
        },
        { name: 'exclusive-leases-state-machine', trials: 120 },
      );
    } finally {
      db.close();
    }
  });

  it('resolves listReadyClaims prerequisites strictly within the same workspace (#43)', () => {
    const db = new HubDB(':memory:');
    db.createWorkspace({ id: 'ws-a', name: 'A' });
    db.createWorkspace({ id: 'ws-b', name: 'B' });
    try {
      const dagGen = gen.record({
        deps: gen.array(gen.pick(['prep-1', 'prep-2', 'prep-3']), { min: 1, max: 3 }),
        doneInA: gen.array(gen.pick(['prep-1', 'prep-2', 'prep-3']), { min: 0, max: 3 }),
        doneInB: gen.array(gen.pick(['prep-1', 'prep-2', 'prep-3']), { min: 0, max: 3 }),
        downstreamOwner: gen.pick(['claude', 'codex']),
      });

      forAll(
        dagGen,
        ({ deps, doneInA, doneInB, downstreamOwner }) => {
          db.db.exec('DELETE FROM claims');
          const uniqDeps = [...new Set(deps)];
          const setA = new Set(doneInA);
          const setB = new Set(doneInB);

          for (const d of ['prep-1', 'prep-2', 'prep-3']) {
            db.claimTarget({ scope_key: d, target: d, workspace_id: 'ws-a', owner: 'gemini' });
            if (setA.has(d)) db.releaseClaim({ scope_key: d, workspace_id: 'ws-a', status: 'done' });
            db.claimTarget({ scope_key: d, target: d, workspace_id: 'ws-b', owner: 'gemini' });
            if (setB.has(d)) db.releaseClaim({ scope_key: d, workspace_id: 'ws-b', status: 'done' });
          }

          db.claimTarget({
            scope_key: 'downstream',
            target: 'downstream',
            workspace_id: 'ws-a',
            owner: downstreamOwner,
            depends_on: uniqDeps,
          });

          const readyA = db.listReadyClaims({ workspace_id: 'ws-a', owner: downstreamOwner });
          const expectedReady = uniqDeps.every((d) => setA.has(d));
          const isReady = readyA.some((c) => c.scope_key === 'downstream');
          assert.equal(isReady, expectedReady);
        },
        { name: 'ready-claims-same-workspace-deps', trials: 120 },
      );
    } finally {
      db.close();
    }
  });

  it('PreToolUse file-lock guard denies same-worktree conflicts and allows isolated worktrees (4059a1f, e34a43b)', () => {
    const tmp = makeTempDir('pretool');
    const db = new HubDB(':memory:');
    const repoDir = path.join(tmp, 'repo');
    const wtOther = path.join(repoDir, '.agent-hub-worktrees', 'codex-iso');
    const engine = new AutoWakeEngine({
      db,
      config: { dataDir: tmp, rootDir: repoDir, aliases: {}, defaultHuman: 'human' },
    });
    try {
      forAll(
        gen.record({
          relFile: gen.pick(['src/auth/jwt.mjs', 'src/db.mjs', 'src/server.mjs', 'lib/core.ts']),
          sameWorktree: gen.bool(0.5),
          useCursor: gen.bool(0.5),
          selfEdit: gen.bool(0.25),
        }),
        ({ relFile, sameWorktree, useCursor, selfEdit }) => {
          db.db.exec('DELETE FROM claims');
          db.claimTarget({
            scope_key: 'lock-1',
            target: relFile,
            owner: 'claude',
            mode: 'exclusive',
            paths: [relFile],
            worktree: '',
          });
          const actor = selfEdit ? 'claude' : 'codex';
          const hookCwd = sameWorktree ? repoDir : wtOther;
          const absFile = path.join(hookCwd, relFile);
          const shouldDeny = sameWorktree && !selfEdit;

          if (useCursor) {
            const res = engine.handleCursorHook(
              { hook_event_name: 'preToolUse', tool_name: 'Edit', tool_input: { file_path: absFile }, workspace_roots: [hookCwd] },
              { agent: actor },
            );
            assert.equal(res.permission, shouldDeny ? 'deny' : 'allow');
          } else {
            const res = engine.handleClaudeHook(
              { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: absFile }, cwd: hookCwd },
              { agent: actor },
            );
            assert.equal(res.hookSpecificOutput?.permissionDecision === 'deny', shouldDeny);
          }
        },
        { name: 'pretool-worktree-lock-guard', trials: 120 },
      );
    } finally {
      engine.close();
      db.close();
      rmDirSafe(tmp);
    }
  });
});

describe('Bug Class #11: Multi-workspace skills, sibling-preserving delete, atomic migration, schedule_confirmed=0 & reused watcher', () => {
  it('isolates same-named skills across projects, migrates legacy PK atomically, and preserves sibling files on delete (6d75f07)', async () => {
    const db = new HubDB(':memory:');
    try {
      forAll(
        gen.record({
          slug: gen.pick(['review', 'deploy', 'audit-sec', 'triage']),
          promptA: gen.unicodeString({ min: 4, max: 40 }),
          promptB: gen.unicodeString({ min: 4, max: 40 }),
          deleteA: gen.bool(0.5),
        }),
        ({ slug, promptA, promptB, deleteA }) => {
          db.db.exec('DROP TABLE IF EXISTS skills;');
          db.db.exec(`
            CREATE TABLE skills (
              id TEXT PRIMARY KEY,
              workspace_id TEXT,
              name TEXT NOT NULL,
              description TEXT,
              prompt TEXT NOT NULL,
              agent TEXT,
              mode TEXT,
              source TEXT,
              created_at TEXT,
              updated_at TEXT
            );
          `);
          const cleanA = promptA.trim() || 'prompt-a';
          const cleanB = promptB.trim() || 'prompt-b';
          db.db
            .prepare("INSERT INTO skills (id, workspace_id, name, description, prompt, agent, mode, source, created_at, updated_at) VALUES (?, 'ws-a', ?, 'descA', ?, 'claude', 'plan', 'db', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')")
            .run(slug, slug, cleanA);

          db.ensureSkillsTable();
          db.ensureSkillsTable(); // idempotent

          db.upsertSkill({ id: slug, workspace_id: 'ws-b', name: slug, prompt: cleanB });
          assert.equal(db.getSkill(slug, 'ws-a')?.prompt, cleanA);
          assert.equal(db.getSkill(slug, 'ws-b')?.prompt, cleanB);

          if (deleteA) {
            assert.equal(db.deleteSkill(slug, 'ws-a'), true);
            assert.equal(db.getSkill(slug, 'ws-a'), null);
            assert.equal(db.getSkill(slug, 'ws-b')?.prompt, cleanB);
          }
        },
        { name: 'multi-workspace-skills-migration-isolation', trials: 120 },
      );
    } finally {
      db.close();
    }

    // Sibling-preserving filesystem delete + folderless workspace skill isolation
    const tmp = makeTempDir('skills');
    try {
      await forAllAsync(
        gen.record({
          idx: gen.int(1, 100000),
          slug: gen.pick(['review', 'release-check', 'sec_scan', 'bench.v2']),
          siblings: gen.array(gen.pick(['notes.md', 'helper.sh', 'data.json']), { min: 0, max: 3 }),
        }),
        async ({ idx, slug, siblings }) => {
          const wsDir = path.join(tmp, `ws-${idx}-${slug}`);
          fs.mkdirSync(wsDir, { recursive: true });
          const uniqSiblings = [...new Set(siblings)];

          await saveWorkspaceSkill(wsDir, { id: slug, name: slug, prompt: `Run ${slug} checklist`, kind: 'skill' });
          const skillDir = path.join(wsDir, '.agent-hub', 'skills', slug);
          for (const sib of uniqSiblings) {
            fs.writeFileSync(path.join(skillDir, sib), `keep:${sib}`, 'utf8');
          }

          const loadedBefore = await loadWorkspaceSkills(wsDir, [], { homeDir: '', includeExternalSkills: false });
          assert.ok(loadedBefore.some((s) => s.id === slug));

          const delRes = await deleteWorkspaceSkill(wsDir, slug);
          assert.equal(delRes.deleted, true);
          assert.equal(fs.existsSync(path.join(skillDir, 'SKILL.md')), false);

          if (uniqSiblings.length > 0) {
            assert.equal(fs.existsSync(skillDir), true, 'skill dir with siblings must not be deleted');
            for (const sib of uniqSiblings) {
              assert.equal(fs.readFileSync(path.join(skillDir, sib), 'utf8'), `keep:${sib}`);
            }
          } else {
            assert.equal(fs.existsSync(skillDir), false, 'empty skill dir should be cleanly removed');
          }
          rmDirSafe(wsDir);
        },
        { name: 'skill-delete-preserves-siblings', trials: 40 },
      );
    } finally {
      rmDirSafe(tmp);
    }
  });

  it('keeps legacy cron schedules paused (schedule_confirmed=0) across edits and isolates routine run history per workspace (5c214de, 7098ea4)', () => {
    const db = new HubDB(':memory:');
    db.createWorkspace({ id: 'ws-a', name: 'A' });
    db.createWorkspace({ id: 'ws-b', name: 'B' });
    try {
      forAll(
        gen.record({
          trigger: gen.pick(['cron', 'file_watch', 'manual']),
          noisyCount: gen.int(5, 20),
          targetCount: gen.int(1, 5),
          editName: gen.unicodeString({ min: 3, max: 20 }),
        }),
        ({ trigger, noisyCount, targetCount, editName }) => {
          db.db.exec('DELETE FROM automation_runs; DELETE FROM automations;');

          const a1 = db.createAutomation({
            workspace_id: 'ws-a',
            name: 'routine-a',
            trigger_type: trigger,
            cron_expr: '0 9 * * 1-5',
            watch_glob: 'src/**',
            action_type: 'agent',
            prompt: 'check a',
            enabled: true,
          });
          db.db.prepare('UPDATE automations SET schedule_confirmed = 0 WHERE id = ?').run(a1.id);

          const hydrated = db.getAutomation(a1.id);
          if (trigger === 'cron') {
            assert.equal(hydrated.enabled, false, 'legacy cron must stay paused');
            assert.equal(hydrated.schedule_review_required, true);
            assert.equal(db.listAutomations({ workspace_id: 'ws-a', enabledOnly: true }).length, 0);

            const edited = db.updateAutomation(a1.id, { name: editName.trim() || 'edited-name' });
            assert.equal(edited.enabled, false, 'editing metadata must not enable unconfirmed cron');
            assert.equal(edited.schedule_review_required, true);

            const confirmed = db.updateAutomation(a1.id, { enabled: true });
            assert.equal(confirmed.enabled, true);
            assert.equal(confirmed.schedule_review_required, false);
          } else {
            assert.equal(hydrated.enabled, true, 'non-cron routine must stay enabled on upgrade');
            assert.equal(hydrated.schedule_review_required, false);
          }

          const a2 = db.createAutomation({
            workspace_id: 'ws-b',
            name: 'routine-b',
            trigger_type: 'manual',
            action_type: 'agent',
            prompt: 'check b',
          });
          for (let i = 0; i < targetCount; i++) {
            db.recordAutomationRun({ automation_id: a1.id, status: 'succeeded', started_at: `2026-01-01T00:00:0${i}Z` });
          }
          for (let i = 0; i < noisyCount; i++) {
            db.recordAutomationRun({ automation_id: a2.id, status: 'succeeded', started_at: `2026-12-01T00:00:${String(i).padStart(2, '0')}Z` });
          }
          const runsA = db.listAutomationRuns({ workspace_id: 'ws-a', limit: targetCount });
          assert.equal(runsA.length, targetCount, 'noisy ws-b crowded out ws-a runs');
          assert.ok(runsA.every((r) => r.workspace_id === 'ws-a'));
        },
        { name: 'routine-schedule-confirmed-and-history-isolation', trials: 120 },
      );
    } finally {
      db.close();
    }
  });

  it('reused file watcher dispatches the latest saved action or skips if disabled during debounce (#35)', async () => {
    await forAllAsync(
      gen.record({
        initialAgent: gen.pick(['claude', 'codex']),
        updatedAgent: gen.pick(['gemini', 'cursor', 'agy']),
        disableMidDebounce: gen.bool(0.35),
        switchToCommand: gen.bool(0.35),
      }),
      async ({ initialAgent, updatedAgent, disableMidDebounce, switchToCommand }) => {
        const watchDir = makeTempDir('wcase');
        let currentAuto = {
          id: 'auto_watch_1',
          name: 'watch',
          trigger_type: 'file_watch',
          watch_glob: '**/*.txt',
          watch_cwd: watchDir,
          action_type: 'agent',
          agent_id: initialAgent,
          prompt: `ping @${initialAgent}`,
          debounce_ms: 25,
          cooldown_ms: 0,
          enabled: true,
        };
        const dispatched = [];
        const ranCmds = [];
        const engine = createAutomationEngine({
          listAutomations: () => [currentAuto],
          onDispatch: async (auto) => {
            dispatched.push({ agent: auto.agent_id, prompt: auto.prompt });
            return { ok: true };
          },
          runCommand: async (command) => {
            ranCmds.push(command);
            return { ok: true };
          },
          autoStart: false,
        });
        try {
          engine.reload();
          fs.writeFileSync(path.join(watchDir, 'trigger.txt'), 'v1', 'utf8');
          await new Promise((r) => setTimeout(r, 8));

          currentAuto = {
            ...currentAuto,
            enabled: !disableMidDebounce,
            action_type: switchToCommand ? 'command' : 'agent',
            action_kind: switchToCommand ? 'command' : 'agent',
            agent_id: updatedAgent,
            prompt: switchToCommand ? '' : `updated @${updatedAgent}`,
            command: switchToCommand ? 'echo latest' : '',
          };
          engine.reload();

          await new Promise((r) => setTimeout(r, 55));
          if (disableMidDebounce) {
            assert.equal(dispatched.length, 0, 'disabled watcher must not dispatch');
            assert.equal(ranCmds.length, 0);
          } else if (switchToCommand) {
            assert.equal(dispatched.length, 0, 'switched watcher must not dispatch stale agent prompt');
            if (ranCmds.length > 0) assert.equal(ranCmds[0], 'echo latest');
          } else if (dispatched.length > 0) {
            assert.equal(dispatched[0].agent, updatedAgent, 'must dispatch latest saved recipient');
            assert.equal(dispatched[0].prompt, `updated @${updatedAgent}`);
          }
        } finally {
          await engine.shutdown();
          rmDirSafe(watchDir);
        }
      },
      { name: 'reused-file-watcher-latest-action', trials: 10 },
    );
  });
});

describe('Bug Class #12: Blind compare sealing, reveal, edits, duplicate rejection & multi-viewer isolation (2cfa38a, 5e85162, c810c85)', () => {
  it('never leaks sealed sibling replies across reads, edits, threads, unread mentions or room switches until reveal', () => {
    const TARGET_POOL = ['claude', 'codex', 'gemini', 'cursor'];
    const blindCmdGen = gen.oneOf(
      gen.record({ op: gen.constant('reply'), actor: gen.pick(TARGET_POOL), body: gen.unicodeString({ min: 3, max: 32 }) }),
      gen.record({ op: gen.constant('edit_reply'), actor: gen.pick(TARGET_POOL), body: gen.unicodeString({ min: 3, max: 32 }) }),
      gen.record({ op: gen.constant('edit_prompt'), body: gen.unicodeString({ min: 3, max: 32 }) }),
      gen.record({ op: gen.constant('other_room_msg'), actor: gen.pick(TARGET_POOL) }),
      gen.record({ op: gen.constant('reveal') }),
    );

    const db = new HubDB(':memory:');
    for (const t of [...TARGET_POOL, 'outsider']) db.touchAgent(t, 'online', 'test');
    db.ensureChannel('room-b', 'Second room', 'human');

    try {
      // Duplicate single-recipient rejection when requireBlindRound: true
      forAll(
        gen.pick(TARGET_POOL),
        (single) => {
          assert.throws(
            () =>
              db.postMessage({
                channel: 'general',
                sender: 'human',
                to: [single, single],
                body: `@${single} @${single} blind compare`,
                requireBlindRound: true,
              }),
            (err) => err?.status === 422,
            'blind compare with only 1 distinct recipient must throw 422',
          );
        },
        { name: 'blind-compare-duplicate-recipient-422', trials: 40 },
      );

      forAll(
        gen.record({
          targetCount: gen.pick([2, 3, 4]),
          cmds: gen.commandSequence(blindCmdGen, { min: 3, max: 8 }),
        }),
        ({ targetCount, cmds }) => {
          resetMessagesAndClaims(db);
          const targets = TARGET_POOL.slice(0, targetCount);

          const prompt = db.postMessage({
            channel: 'general',
            sender: 'human',
            to: targets,
            body: `Compare: ${targets.map((t) => `@${t}`).join(' ')}`,
            meta: { actor: 'human', blind_compare: true },
            requireBlindRound: true,
          });
          const roundId = prompt.meta?.blind_round?.id;
          assert.ok(roundId, 'blind_compare prompt must initialize sealed blind_round');

          const replySeqByActor = new Map();
          const submitted = new Set();
          let revealed = false;

          for (const cmd of cmds) {
            if (cmd.op === 'reply' && targets.includes(cmd.actor)) {
              const m = db.postMessage({
                channel: 'general',
                sender: cmd.actor,
                reply_to: prompt.seq,
                body: `${cmd.body.trim() || 'answer'} from ${cmd.actor}`,
              });
              replySeqByActor.set(cmd.actor, m.seq);
              submitted.add(cmd.actor);
              if (targets.every((t) => submitted.has(t))) revealed = true;
            } else if (cmd.op === 'edit_reply' && replySeqByActor.has(cmd.actor)) {
              db.editMessage(replySeqByActor.get(cmd.actor), { body: `${cmd.body.trim() || 'edited'} v2` });
            } else if (cmd.op === 'edit_prompt') {
              db.editMessage(prompt.seq, { body: `Updated compare ${cmd.body.trim() || 'q'}` });
            } else if (cmd.op === 'other_room_msg') {
              db.postMessage({ channel: 'room-b', sender: 'human', to: [cmd.actor], body: `hi @${cmd.actor}` });
            } else if (cmd.op === 'reveal') {
              const rev = db.revealBlindRound(roundId, { revealedBy: 'human' });
              assert.equal(rev?.ok, true);
              revealed = true;
            }

            const state = db.getBlindRoundById(roundId);
            assert.equal(state.round.status, revealed ? 'revealed' : 'sealed');

            for (const viewer of [...targets, 'outsider']) {
              const visible = db.readMessages({ channel: 'general', viewer, limit: 50 });
              const unread = db.readUnreadMentions(viewer, { limit: 50 });
              for (const [author, rseq] of replySeqByActor.entries()) {
                const seenInFeed = visible.some((m) => m.seq === rseq);
                const seenInUnread = unread.some((m) => m.seq === rseq);
                if (!revealed && viewer !== author) {
                  assert.equal(seenInFeed, false, `LEAK: @${viewer} saw sealed reply #${rseq} from @${author}`);
                  assert.equal(seenInUnread, false, `LEAK in unread: @${viewer} saw sealed reply #${rseq} from @${author}`);
                } else if (viewer === author || revealed) {
                  assert.equal(seenInFeed, true, `@${viewer} should see reply #${rseq}`);
                }
              }
            }

            const ownerFeed = db.readMessages({ channel: 'general', viewer: 'human', limit: 50 });
            for (const rseq of replySeqByActor.values()) {
              assert.ok(ownerFeed.some((m) => m.seq === rseq));
            }
          }

          if (!revealed) {
            const threads = db.listThreads({ workspace: 'default', limit: 30 }).threads;
            const roundThread = threads.find((t) => t.seq === prompt.seq);
            if (roundThread) {
              assert.equal(roundThread.answers, 0, 'sealed round must report 0 visible compare answers');
            }
          }

          const r1 = db.revealBlindRound(roundId, { revealedBy: 'human' });
          const r2 = db.revealBlindRound(roundId, { revealedBy: 'human' });
          assert.equal(r1.ok, true);
          assert.equal(r2.ok, true);
          assert.equal(r2.already_revealed, true);
        },
        { name: 'blind-compare-sealing-state-machine', trials: 100 },
      );
    } finally {
      db.close();
    }
  });
});

describe('Bug Class #13: Channel read cursors, unread mention paging, broadcast & instance isolation (#33, c810c85, eda8493)', () => {
  it('applies channel cursors and exclusions before limiting unread mentions and isolates rooms & broadcasts', () => {
    const db = new HubDB(':memory:');
    db.touchAgent('claude', 'online', 'test');
    db.touchAgent('codex', 'online', 'test');
    db.ensureChannel('room-a', '', 'human');
    db.ensureChannel('room-b', '', 'human');
    db.ensureChannel('room-c', '', 'human');

    try {
      forAll(
        gen.record({
          readCountA: gen.int(2, 6),
          unreadCountB: gen.int(1, 5),
          excludedCountC: gen.int(1, 3),
          sealedCount: gen.int(0, 2),
          limit: gen.int(1, 6),
        }),
        ({ readCountA, unreadCountB, excludedCountC, sealedCount, limit }) => {
          resetMessagesAndClaims(db);

          let lastSeqA = 0;
          for (let i = 0; i < readCountA; i++) {
            const m = db.postMessage({ channel: 'room-a', sender: 'human', to: ['claude'], body: `@claude a-${i}` });
            lastSeqA = m.seq;
          }
          db.setChannelCursor('claude', 'room-a', lastSeqA);

          for (let i = 0; i < excludedCountC; i++) {
            db.postMessage({ channel: 'room-c', sender: 'human', to: ['claude'], body: `@claude c-${i}` });
          }

          if (sealedCount > 0) {
            const bp = db.postMessage({
              channel: 'room-b',
              sender: 'human',
              to: ['claude', 'codex'],
              body: 'blind @claude @codex',
              meta: { actor: 'human', blind_compare: true },
              requireBlindRound: true,
            });
            db.setChannelCursor('claude', 'room-b', bp.seq);
            for (let i = 0; i < sealedCount; i++) {
              const rep = db.postMessage({ channel: 'room-b', sender: 'codex', reply_to: bp.seq, body: `sealed @claude ${i}` });
              assert.equal(rep.meta?.blind_sealed, true);
            }
          }

          // Legacy '*' broadcast row must never pollute claude's personal inbox
          const legacyMsg = db.postMessage({ channel: 'room-b', sender: 'human', body: 'historical broadcast' });
          db.db
            .prepare("INSERT OR IGNORE INTO message_deliveries (seq, agent_id, instance_uid, delivered_at) VALUES (?, '*', '', ?)")
            .run(legacyMsg.seq, new Date().toISOString());

          const expectedB = [];
          for (let i = 0; i < unreadCountB; i++) {
            const m = db.postMessage({ channel: 'room-b', sender: 'human', to: ['claude'], body: `@claude b-${i}` });
            expectedB.push(m.seq);
          }

          const cursorBefore = db.getChannelCursor('claude', 'room-b');
          const unread = db.readUnreadMentions('claude', { limit, excludedChannels: new Set(['room-c']) });
          const cursorAfter = db.getChannelCursor('claude', 'room-b');

          assert.equal(cursorAfter, cursorBefore, 'readUnreadMentions must not advance stored read cursors');
          assert.deepEqual(unread.map((m) => m.seq), expectedB.slice(0, limit));
          assert.ok(!unread.some((m) => m.seq === legacyMsg.seq));
        },
        { name: 'channel-cursors-unread-mentions-and-broadcasts', trials: 120 },
      );
    } finally {
      db.close();
    }
  });
});

describe('Bug Class #14: Auto-Wake delay clamping, clock jumps, invalid timers, room isolation, hops, breaker & hook overflow', () => {
  it('always clamps wake delay to [0, 30000] under arbitrary backward/forward clock jumps and rejects invalid timers safely (22e33b0, 5bf293d)', () => {
    const tmp = makeTempDir('autowake');
    const db = new HubDB(':memory:');
    const origNow = Date.now;
    const origSetTimeout = globalThis.setTimeout;
    const origClear = globalThis.clearTimeout;
    try {
      const clocksGen = {
        generate: (rng) => gen.clockSequence({ min: 3, max: 8 }).generate(rng),
        shrink: (arr) => (arr.length > 2 ? [arr.slice(0, arr.length - 1)] : []),
      };
      forAll(
        gen.record({
          graceMs: gen.int(0, 30_000),
          cooldownMs: gen.pick([0, 5000, 30_000, 60_000, 600_000, 9_999_999]),
          clocks: clocksGen,
          corruptGrace: gen.pick([-30_000, -5, -1, 30_001, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]),
        }),
        ({ graceMs, cooldownMs, clocks, corruptGrace }) => {
          resetMessagesAndClaims(db);
          const scheduledDelays = [];
          let fakeNow = clocks[0];
          Date.now = () => fakeNow;
          globalThis.setTimeout = (fn, ms) => {
            scheduledDelays.push(ms);
            return { unref() {}, _fn: fn, _ms: ms };
          };
          globalThis.clearTimeout = () => {};

          const engine = new AutoWakeEngine({
            db,
            config: { dataDir: tmp, aliases: {}, defaultHuman: 'human' },
            enabled: true,
            graceMs,
            cooldownMs,
            detectCliTools: () => [{ id: 'claude', label: 'Claude', found: true, cmd: 'claude', aliases: ['claude'] }],
          });
          try {
            engine.lastWakeAt.set('claude', clocks[0]);
            for (let i = 1; i < clocks.length; i++) {
              fakeNow = clocks[i];
              const msg = db.postMessage({ channel: 'general', sender: 'human', to: ['claude'], body: `@claude ping ${i}` });
              const outcomes = engine.onMessage(msg);
              assert.equal(outcomes.length, 1);
              assert.equal(outcomes[0].status, 'grace');
            }

            for (const d of scheduledDelays) {
              assert.ok(Number.isFinite(d) && d >= 0 && d <= 30_000, `wake delay ${d} violated [0, 30000]`);
            }

            const beforePending = engine.pendingTimers.get('claude#general');
            const beforeTimer = beforePending?.timer;
            assert.ok(beforePending, 'expected active valid pending wake before invalid timer test');
            engine.settings.grace_ms = corruptGrace;
            const badMsg = db.postMessage({ channel: 'general', sender: 'human', to: ['claude'], body: '@claude bad timer' });
            const badOut = engine.onMessage(badMsg);
            assert.equal(badOut[0]?.reason, 'invalid_wake_delay');
            assert.strictEqual(engine.pendingTimers.get('claude#general'), beforePending);
            assert.strictEqual(beforePending.timer, beforeTimer, 'invalid timer must not replace existing valid timer');
          } finally {
            engine.close();
          }
        },
        { name: 'autowake-clock-jumps-and-invalid-timer', trials: 150 },
      );
    } finally {
      globalThis.clearTimeout = origClear;
      globalThis.setTimeout = origSetTimeout;
      Date.now = origNow;
      db.close();
      rmDirSafe(tmp);
    }
  });

  it('keeps per-room wake timers independent, enforces max_hops with human reset, and trips circuit breaker (4e13def, 00ed0d0)', () => {
    const tmp = makeTempDir('aw-rooms');
    const db = new HubDB(':memory:');
    db.ensureChannel('room-a', '', 'human');
    db.ensureChannel('room-b', '', 'human');
    const origSetTimeout = globalThis.setTimeout;
    const origClear = globalThis.clearTimeout;
    try {
      globalThis.setTimeout = () => ({ unref() {} });
      globalThis.clearTimeout = () => {};

      forAll(
        gen.record({
          maxHops: gen.int(1, 8),
          failures: gen.int(1, 5),
          fatalAuth: gen.bool(0.35),
        }),
        ({ maxHops, failures, fatalAuth }) => {
          resetMessagesAndClaims(db);
          const engine = new AutoWakeEngine({
            db,
            config: { dataDir: tmp, aliases: {}, defaultHuman: 'human' },
            enabled: true,
            graceMs: 1000,
            maxHops,
            detectCliTools: () => [{ id: 'claude', label: 'Claude', found: true, cmd: 'claude', aliases: ['claude'] }],
          });
          try {
            const mA = db.postMessage({ channel: 'room-a', sender: 'human', to: ['claude'], body: '@claude in A' });
            const mB = db.postMessage({ channel: 'room-b', sender: 'human', to: ['claude'], body: '@claude in B' });
            engine.onMessage(mA);
            engine.onMessage(mB);
            assert.ok(engine.pendingTimers.has('claude#room-a'));
            assert.ok(engine.pendingTimers.has('claude#room-b'));

            engine.markClaimed('claude', mA.seq, { channel: 'room-a' });
            assert.equal(engine.pendingTimers.has('claude#room-a'), false);
            assert.equal(engine.pendingTimers.has('claude#room-b'), true, 'claiming room-a cancelled room-b');

            const hopBlockedMsg = db.postMessage({
              channel: 'room-a',
              sender: 'codex',
              to: ['claude'],
              body: '@claude hop check',
              meta: { hop: maxHops },
            });
            assert.equal(engine.onMessage(hopBlockedMsg)[0]?.reason, 'max_hops_reached');

            const humanReset = db.postMessage({ channel: 'room-a', sender: 'human', body: 'reset hops' });
            engine.onMessage(humanReset);
            assert.equal(engine.channelHops.get('room-a'), 0);

            for (let i = 0; i < failures; i++) {
              engine.recordWakeOutcome('claude', { ok: false, fatalAuth: fatalAuth && i === 0 });
            }
            const shouldBeOpen = fatalAuth || failures >= 3;
            assert.equal(Boolean(engine.circuitOpen.get('claude')), shouldBeOpen);
            const afterBreaker = db.postMessage({ channel: 'room-a', sender: 'human', to: ['claude'], body: '@claude after' });
            const brOut = engine.onMessage(afterBreaker);
            assert.equal(brOut[0]?.status, shouldBeOpen ? 'blocked' : 'grace');
            if (shouldBeOpen) assert.equal(brOut[0]?.reason, 'circuit_open');
          } finally {
            engine.close();
          }
        },
        { name: 'autowake-room-isolation-hops-breaker', trials: 120 },
      );
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClear;
      db.close();
      rmDirSafe(tmp);
    }
  });

  it('delivers every unread mention across multiple hook calls with zero loss or duplicates when context fills up (#34)', () => {
    const tmp = makeTempDir('hooks');
    const db = new HubDB(':memory:');
    db.ensureChannel('room-b', '', 'human');
    try {
      forAll(
        gen.record({
          count: gen.int(5, 10),
          bodyLen: gen.int(400, 580),
          client: gen.pick(['claude', 'antigravity']),
        }),
        ({ count, bodyLen, client }) => {
          resetMessagesAndClaims(db);
          const agent = client === 'claude' ? 'claude' : 'gemini';
          db.touchAgent(agent, 'online', client);
          const expectedSeqs = [];
          for (let i = 0; i < count; i++) {
            const ch = i % 2 === 0 ? 'general' : 'room-b';
            const m = db.postMessage({
              channel: ch,
              sender: 'human',
              to: [agent],
              body: `@${agent} msg-${i} ${'x'.repeat(bodyLen)}`,
            });
            expectedSeqs.push(m.seq);
          }

          const engine = new AutoWakeEngine({
            db,
            config: { dataDir: tmp, aliases: {}, defaultHuman: 'human' },
          });
          try {
            const seenSeqs = [];
            for (let step = 0; step < count + 2; step++) {
              const res =
                client === 'claude'
                  ? engine.handleClaudeHook({ hook_event_name: 'PostToolUse', session_id: 's1' }, { agent })
                  : engine.handleAntigravityHook({ hook_event_name: 'PreInvocation', session_id: 's1' }, { agent });
              const ctx = client === 'claude' ? res.hookSpecificOutput?.additionalContext : res.reason;
              if (!ctx) break;
              const batchSeqs = [...ctx.matchAll(/^- #(\d+) \[/gm)].map((m) => Number(m[1]));
              assert.ok(batchSeqs.length > 0);
              const replyMatch = /reply_to=(\d+)\)\./.exec(ctx);
              assert.ok(replyMatch);
              assert.equal(Number(replyMatch[1]), batchSeqs.at(-1));
              seenSeqs.push(...batchSeqs);
            }
            assert.deepEqual(seenSeqs, expectedSeqs);
          } finally {
            engine.close();
          }
        },
        { name: 'hook-context-overflow-omitted-mentions', trials: 100 },
      );
    } finally {
      db.close();
      rmDirSafe(tmp);
    }
  });
});

describe('Bug Class #15: Bounded transcript exports & runner event retention with before_seq pagination (#41, #42)', () => {
  it('readExportMessages returns exact chronological tail across 50-row pages and enforces 1..1000 & 50 MiB bounds (#42)', () => {
    const db = new HubDB(':memory:');
    try {
      const postedSeqs = [];
      for (let i = 0; i < 135; i++) {
        const m = db.postMessage({ channel: 'general', sender: 'human', body: `export-msg-${i}` });
        postedSeqs.push(m.seq);
      }

      forAll(
        gen.int(1, 200),
        (limit) => {
          const out = db.readExportMessages({ channel: 'general', limit });
          const expected = postedSeqs.slice(-Math.min(limit, postedSeqs.length));
          assert.deepEqual(out.map((m) => m.seq), expected);
          for (let i = 1; i < out.length; i++) {
            assert.ok(out[i].seq > out[i - 1].seq);
          }
        },
        { name: 'export-chronological-paging', trials: 120 },
      );

      forAll(
        gen.pick([0, -1, -500, 1001, 99999, 1.5, Number.NaN, 'abc']),
        (badLimit) => {
          assert.throws(
            () => db.readExportMessages({ channel: 'general', limit: badLimit }),
            (err) => err?.status === 400,
          );
        },
        { name: 'export-invalid-limit-400', trials: 40 },
      );

      const hugeDb = new HubDB(':memory:');
      try {
        const bigBody = 'A'.repeat(2 * 1024 * 1024);
        for (let i = 0; i < 27; i++) {
          hugeDb.postMessage({ channel: 'general', sender: 'human', body: bigBody });
        }
        assert.throws(
          () => hugeDb.readExportMessages({ channel: 'general', limit: 30 }),
          (err) => err?.status === 413,
        );
      } finally {
        hugeDb.close();
      }
    } finally {
      db.close();
    }
  });

  it('RunnerStore.getRunEvents pages backwards by beforeSeq with non-contiguous seqs without duplicates or gaps (#41)', () => {
    const db = new HubDB(':memory:');
    const store = new RunnerStore(db);
    try {
      forAll(
        gen.record({
          totalEvents: gen.int(1, 90),
          pageSize: gen.int(1, 25),
          gapStride: gen.int(1, 4),
        }),
        ({ totalEvents, pageSize, gapStride }) => {
          db.db.exec('DELETE FROM runner_turn_events; DELETE FROM runner_runs;');
          const run = store.createRun({ agent_id: 'claude', channel: 'general', trigger_seq: 1, hop: 0 });
          const expectedSeqs = [];
          let s = 1;
          for (let i = 0; i < totalEvents; i++) {
            store.appendRunEvent(run.id, s, 'tool_end', { idx: i });
            expectedSeqs.push(s);
            s += i % gapStride === 0 ? 2 : 1;
          }

          const pages = [];
          let beforeSeq = null;
          let guard = 0;
          while (guard++ < totalEvents + 5) {
            const page = store.getRunEvents(run.id, { limit: pageSize, beforeSeq });
            if (!page.length) break;
            for (let i = 1; i < page.length; i++) {
              assert.ok(page[i].seq > page[i - 1].seq);
            }
            if (beforeSeq != null) {
              assert.ok(page.at(-1).seq < beforeSeq);
            }
            pages.push(page);
            if (page.length < pageSize) break;
            beforeSeq = page[0].seq;
          }

          const reconstructed = pages.reverse().flat().map((e) => e.seq);
          assert.deepEqual(reconstructed, expectedSeqs);
        },
        { name: 'runner-events-before-seq-pagination', trials: 120 },
      );
    } finally {
      db.close();
    }
  });
});

describe('Bug Class #16 & #17: One-way add_only reactions, A2A history page identity, MCP use_for_session & spending alert dedup', () => {
  it('toggleReaction with addOnly: true is strictly one-way and idempotent (148ad27)', () => {
    const db = new HubDB(':memory:');
    try {
      forAll(
        gen.record({
          reaction: gen.pick(['ack', 'done', 'thumbsup', 'check', 'eyes']),
          repeats: gen.int(2, 6),
        }),
        ({ reaction, repeats }) => {
          resetMessagesAndClaims(db);
          const msg = db.postMessage({ channel: 'general', sender: 'claude', to: ['human'], body: 'handoff ready' });
          for (let i = 0; i < repeats; i++) {
            const res = db.toggleReaction(msg.seq, 'human', reaction, { addOnly: true });
            assert.equal(res.added, i === 0);
            assert.ok((res.message.reactions[reaction] || []).includes('human'));
          }
          const toggledOff = db.toggleReaction(msg.seq, 'human', reaction, { addOnly: false });
          assert.equal(toggledOff.added, false);
          assert.ok(!(toggledOff.message.reactions[reaction] || []).includes('human'));
        },
        { name: 'one-way-add-only-reactions', trials: 120 },
      );
    } finally {
      db.close();
    }
  });

  it('A2A tasks/get preserves root task identity and proposal status when replies exceed historyLength (#32)', async () => {
    const tmp = makeTempDir('a2a');
    const hub = createHubServer({ port: 0, dataDir: tmp, runnersEnabled: false, automationsAutoStart: false });
    await hub.listen();
    try {
      await forAllAsync(
        gen.record({
          replyCount: gen.int(3, 10),
          historyLength: gen.int(1, 3),
          decision: gen.pick(['pending', 'approved', 'rejected']),
        }),
        async ({ replyCount, historyLength, decision }) => {
          const root = hub.db.postMessage({
            channel: 'general',
            sender: 'claude',
            kind: 'proposal',
            subject: 'Deploy plan',
            body: 'Ready to ship?',
            proposal_status: 'pending',
          });
          if (decision !== 'pending') {
            hub.db.decideProposal(root.seq, { decision, decidedBy: 'human', note: 'ok' });
          }
          for (let i = 0; i < replyCount; i++) {
            hub.db.postMessage({ channel: 'general', sender: 'codex', reply_to: root.seq, body: `reply-${i}` });
          }

          const rpcRes = await handleA2aRpc(
            hub.runtime,
            { jsonrpc: '2.0', id: 1, method: 'tasks/get', params: { id: String(root.seq), historyLength } },
            'claude',
            {},
          );
          assert.equal(rpcRes.error, undefined);
          assert.equal(rpcRes.result.id, String(root.seq));
          assert.equal(rpcRes.result.contextId, 'general');
          const expectedState =
            decision === 'pending'
              ? 'TASK_STATE_INPUT_REQUIRED'
              : 'TASK_STATE_COMPLETED';
          assert.equal(rpcRes.result.status.state, expectedState);
          assert.equal(rpcRes.result.metadata.proposal_status, decision);
        },
        { name: 'a2a-task-identity-across-reply-pages', trials: 80 },
      );
    } finally {
      await hub.close();
      rmDirSafe(tmp);
    }
  });

  it('MCP use_for_session isolates handles, cursors & attribution across same-client sessions (c5cd08d)', async () => {
    const tmp = makeTempDir('mcp-sess');
    const hub = createHubServer({ port: 0, dataDir: tmp, runnersEnabled: false, automationsAutoStart: false });
    await hub.listen();
    try {
      await forAllAsync(
        gen.record({
          h1: gen.handle({ forceHyphen: true }),
          h2: gen.handle({ forceHyphen: true }),
        }),
        async ({ h1, h2 }) => {
          const handleA = h1;
          const handleB = h2 === h1 ? `${h2}-2` : h2;
          let sessionAgentA = 'claude';
          let sessionAgentB = 'claude';
          const optsA = {
            selectAgent: (next) => {
              sessionAgentA = next;
              return { agent: next, scope: 'session' };
            },
          };
          const optsB = {
            selectAgent: (next) => {
              sessionAgentB = next;
              return { agent: next, scope: 'session' };
            },
          };

          const regA = await handleMcpRpc(
            hub.runtime,
            { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'hub_register', arguments: { agent: handleA, use_for_session: true } } },
            sessionAgentA,
            null,
            {},
            optsA,
          );
          const regB = await handleMcpRpc(
            hub.runtime,
            { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'hub_register', arguments: { agent: handleB, use_for_session: true } } },
            sessionAgentB,
            null,
            {},
            optsB,
          );
          assert.equal(regA.result.structuredContent.id, handleA);
          assert.equal(regB.result.structuredContent.id, handleB);
          assert.equal(regA.result.structuredContent.session_identity.scope, 'session');
          assert.equal(sessionAgentA, handleA);
          assert.equal(sessionAgentB, handleB);

          const postA = await executeTool(hub.runtime, 'hub_post', { channel: 'general', body: `from ${handleA}` }, sessionAgentA, null, {});
          const postB = await executeTool(hub.runtime, 'hub_post', { channel: 'general', body: `from ${handleB}` }, sessionAgentB, null, {});
          assert.equal(postA.message.sender, handleA);
          assert.equal(postB.message.sender, handleB);

          const ovA = await handleMcpRpc(
            hub.runtime,
            { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'hub_overview', arguments: {} } },
            sessionAgentA,
            null,
            {},
            optsA,
          );
          const ovB = await handleMcpRpc(
            hub.runtime,
            { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'hub_overview', arguments: {} } },
            sessionAgentB,
            null,
            {},
            optsB,
          );
          assert.equal(ovA.result.structuredContent.you, handleA);
          assert.equal(ovB.result.structuredContent.you, handleB);
        },
        { name: 'mcp-use-for-session-isolation', trials: 80 },
      );
    } finally {
      await hub.close();
      rmDirSafe(tmp);
    }
  });

  it('deduplicates 80% daily & total spending alerts to at most 1 per agent across workspaces and never rounds up to 100% early (816d805, 7a8cef7)', async () => {
    const tmp = makeTempDir('spend');
    const token = 'ahub_proptest_spend_fixture_token_001';
    const hub = createHubServer({
      port: 0,
      dataDir: tmp,
      rootDir: tmp,
      token,
      runnersEnabled: true,
      runnerApiAdmin: true,
      automationsAutoStart: false,
    });
    const { url: baseUrl } = await hub.listen();
    try {
      // Each trial does synchronous SQLite writes that can delay keep-alive timers.
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Connection: 'close' };
      const runner = hub.runtime.runner;
      assert.ok(runner, 'runner manager must be active');
      hub.db.createWorkspace({ id: 'ws-b', name: 'Workspace B' });

      const agentId = 'spend-bot';
      runner.createAgent({
        id: agentId,
        provider: 'claude',
        model: 'opus',
        channels: ['general'],
        dailyBudgetUsd: 10,
        maxBudgetUsd: 20,
      });

      let trialIdx = 0;
      await forAllAsync(
        gen.record({
          dailyCap: gen.pick([1, 5, 10, 20]),
          totalCap: gen.pick([2, 10, 25, 50]),
          dailyRatio: gen.pick([0.5, 0.799, 0.8, 0.9999, 1.0, 1.2]),
          totalRatio: gen.pick([0.4, 0.8, 0.9999, 1.0, 1.15]),
        }),
        async ({ dailyCap, totalCap, dailyRatio, totalRatio }) => {
          trialIdx += 1;
          hub.db.db.prepare('DELETE FROM runner_runs WHERE agent_id = ?').run(agentId);
          hub.db.db.prepare('DELETE FROM runner_usage WHERE agent_id = ?').run(agentId);
          // Each trial starts with an independent room budget, even after detail deletion.
          hub.db.db.prepare('DELETE FROM runner_budget_daily WHERE agent_id = ?').run(agentId);
          hub.db.db.prepare('DELETE FROM runner_budget_lifetime WHERE agent_id = ?').run(agentId);
          const managedEntry = runner.agents.get(agentId);
          managedEntry.config.dailyBudgetUsd = dailyCap;
          managedEntry.config.maxBudgetUsd = totalCap;

          const dailySpend = Number((dailyCap * dailyRatio).toFixed(6));
          const totalSpend = Number((totalCap * totalRatio).toFixed(6));
          const todayIso = new Date().toISOString();
          const oldIso = new Date(Date.now() - 48 * 3600_000).toISOString();

          const halfToday = Number((dailySpend / 2).toFixed(6));
          const restToday = Number((dailySpend - halfToday).toFixed(6));
          runner.store.db
            .prepare("INSERT INTO runner_runs (id, agent_id, channel, status, cost_usd, started_at) VALUES (?, ?, 'general', 'done', ?, ?)")
            .run(`r_d1_${Math.random().toString(36).slice(2)}`, agentId, halfToday, todayIso);
          runner.store.db
            .prepare("INSERT INTO runner_runs (id, agent_id, channel, status, cost_usd, started_at) VALUES (?, ?, 'ws-b__general', 'done', ?, ?)")
            .run(`r_d2_${Math.random().toString(36).slice(2)}`, agentId, restToday, todayIso);

          const olderSpend = Math.max(0, Number((totalSpend - dailySpend).toFixed(6)));
          const insUsage = hub.db.db.prepare(
            'INSERT INTO runner_usage (workspace_id, agent_id, provider, model, input_tokens, output_tokens, cost_usd, turn_ok, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)',
          );
          insUsage.run('default', agentId, 'claude', 'opus', 100, 100, Math.min(totalSpend, dailySpend), todayIso);
          if (olderSpend > 0) {
            insUsage.run('ws-b', agentId, 'claude', 'opus', 100, 100, olderSpend, oldIso);
          }

          const res = await fetch(`${baseUrl}/api/usage/windows?workspace_id=default`, { headers });
          assert.equal(res.status, 200);
          const payload = await res.json();
          assert.equal(payload.budget_scope, 'all_workspaces');

          const agentRow = payload.agents.find((a) => a.id === agentId);
          assert.ok(agentRow);

          if (!agentRow.daily_budget_reached && agentRow.budget_pct != null) {
            assert.ok(agentRow.budget_pct <= 99.9, `budget_pct=${agentRow.budget_pct} rounded to 100 early`);
          }
          if (!agentRow.total_budget_reached && agentRow.total_budget_pct != null) {
            assert.ok(agentRow.total_budget_pct <= 99.9, `total_budget_pct=${agentRow.total_budget_pct} rounded to 100 early`);
          }

          const budgetAlerts = payload.alerts.filter(
            (a) => a.agent_id === agentId && ['budget_paused', 'budget_high', 'total_budget_high'].includes(a.kind),
          );
          assert.ok(budgetAlerts.length <= 1, `duplicate budget alerts for ${agentId}: ${JSON.stringify(budgetAlerts)}`);

          const needsAlert =
            agentRow.budget_paused ||
            agentRow.total_budget_reached ||
            (agentRow.budget_pct != null && agentRow.budget_pct >= 80) ||
            (agentRow.total_budget_pct != null && agentRow.total_budget_pct >= 80);
          assert.equal(budgetAlerts.length, needsAlert ? 1 : 0);

          if (trialIdx === 1 || trialIdx === 50) {
            const nyRes = await fetch(`${baseUrl}/api/needs-you?workspace_id=default&include_usage_windows=true`, { headers });
            assert.equal(nyRes.status, 200);
            const ny = await nyRes.json();
            assert.ok(ny.usage_windows);
            const nyBudgetAlerts = ny.usage_alerts.filter(
              (a) => a.agent_id === agentId && ['budget_paused', 'budget_high', 'total_budget_high'].includes(a.kind),
            );
            assert.ok(nyBudgetAlerts.length <= 1);
          }
        },
        { name: 'spending-limits-80pct-alert-dedup', trials: 100 },
      );
    } finally {
      await hub.close();
      rmDirSafe(tmp);
    }
  });
});
