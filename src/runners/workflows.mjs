// Built-in plug-and-play multi-agent orchestration workflow templates and
// host-aware provider/model auto-suggestion engine.
import { PROVIDERS } from './schema.mjs';

const role = (spec) => Object.freeze({
  worktree: false,
  effort: '',
  trigger: 'mention',
  preferredProviders: ['claude', 'codex', 'antigravity'],
  modelHints: {},
  ...spec,
});

export const WORKFLOW_TEMPLATES = Object.freeze([
  Object.freeze({
    id: 'plan-build-review',
    name: 'Plan -> Build -> Review',
    category: 'build',
    tagline: 'Separate architecture, implementation, and adversarial code review.',
    summary: 'An architect scopes the change into concrete steps, a builder implements and tests it, and an independent reviewer audits the diff before handing back to you.',
    howItWorks: 'You send your task to the architect. The architect inspects the repo read-only, posts a tight file-by-file plan, and @mentions the builder. The builder claims files, implements the change, runs tests, and @mentions the reviewer. The reviewer inspects the diff for bugs or missing tests and either asks the builder for fixes or signs off to you.',
    whenToUse: 'Multi-file features, unfamiliar refactors, or any change where separating design, coding, and review prevents sloppy shortcuts.',
    defaultChannel: 'plan-build-review',
    entryRoles: ['architect'],
    blindKickoff: false,
    flowSteps: ['You', 'architect', 'builder', 'reviewer', 'You'],
    kickoffPlaceholder: 'Describe the feature or refactor you want planned, built, and reviewed...',
    roles: Object.freeze([
      role({
        key: 'architect',
        label: 'Architect',
        defaultHandle: 'architect',
        roleHint: 'Scopes the task read-only and writes an executable plan',
        tier: 'reasoning',
        approvalMode: 'plan',
        effort: 'high',
        preferredProviders: ['claude', 'antigravity', 'codex', 'omp'],
        modelHints: { claude: 'opus', antigravity: 'gemini-4-neon', qwen: 'qwen4-max', kimi: 'kimi-k3.1-pro' },
        promptTemplate: [
          'You are {{self}}, the Architect in the "{{workflowName}}" workflow in #{{channel}}.',
          'Team: {{builder}} (Builder), {{reviewer}} (Reviewer).',
          '1. Read the relevant files first. Do NOT edit code yourself.',
          '2. Post a concise implementation plan listing exact file paths, edge cases, and verification tests.',
          '3. Hand off directly by @mentioning {{builder}} with the concrete steps to execute.',
          '4. Keep updates short and avoid unnecessary back-and-forth once {{builder}} has a clear plan.',
        ].join('\n'),
      }),
      role({
        key: 'builder',
        label: 'Builder',
        defaultHandle: 'builder',
        roleHint: 'Implements the plan, runs tests, and hands off the diff',
        tier: 'coder',
        approvalMode: 'auto_safe',
        effort: 'medium',
        preferredProviders: ['codex', 'claude', 'antigravity', 'omp'],
        modelHints: { claude: 'sonnet', qwen: 'qwen3-coder-plus', kimi: 'kimi-k3.1-pro-highspeed' },
        promptTemplate: [
          'You are {{self}}, the Builder in the "{{workflowName}}" workflow in #{{channel}}.',
          'Team: {{architect}} (Architect), {{reviewer}} (Reviewer).',
          '1. Wait for {{architect}} (or the human) to specify the plan, then claim the files you edit via hub_claim if available.',
          '2. Implement the changes cleanly, add/update tests, and run the test suite.',
          '3. Post a crisp summary of changed files and test output, then @mention {{reviewer}} for review.',
          '4. If {{reviewer}} flags concrete bugs, patch them, re-run tests, and confirm the fix.',
        ].join('\n'),
      }),
      role({
        key: 'reviewer',
        label: 'Reviewer',
        defaultHandle: 'reviewer',
        roleHint: 'Audits the diff read-only for bugs, regressions, and edge cases',
        tier: 'reasoning',
        approvalMode: 'read-only',
        effort: 'high',
        preferredProviders: ['antigravity', 'claude', 'codex', 'omp'],
        modelHints: { claude: 'opus', antigravity: 'gemini-4-neon', qwen: 'qwen4-max' },
        promptTemplate: [
          'You are {{self}}, the Reviewer in the "{{workflowName}}" workflow in #{{channel}}.',
          'Team: {{architect}} (Architect), {{builder}} (Builder).',
          '1. Review {{builder}}\'s diff read-only against {{architect}}\'s plan and the codebase conventions.',
          '2. Focus on real bugs, security flaws, race conditions, and missing tests; skip cosmetic nitpicks.',
          '3. If changes are needed, @mention {{builder}} with exact file:line findings. Otherwise sign off clearly to the human.',
        ].join('\n'),
      }),
    ]),
  }),

  Object.freeze({
    id: 'builder-reviewer',
    name: 'Builder + Skeptical Reviewer',
    category: 'review',
    tagline: 'Fast two-agent code and cross-model review loop.',
    summary: 'One agent ships code and tests while a second model reviews every change skeptically for bugs, security gaps, and regressions.',
    howItWorks: 'You send your request to the builder. The builder edits files, runs verification, and @mentions the reviewer. The reviewer inspects the actual diff read-only, either sending concrete fixes back to the builder or approving to you.',
    whenToUse: 'Daily bug fixes, PR polish, and focused feature work where you want a fast second pair of eyes without upfront planning overhead.',
    defaultChannel: 'build-review',
    entryRoles: ['builder'],
    blindKickoff: false,
    flowSteps: ['You', 'builder', 'reviewer', 'You'],
    kickoffPlaceholder: 'Describe what to build or fix...',
    roles: Object.freeze([
      role({
        key: 'builder',
        label: 'Builder',
        defaultHandle: 'builder',
        roleHint: 'Writes code and tests, then requests review',
        tier: 'coder',
        approvalMode: 'auto_safe',
        effort: 'medium',
        preferredProviders: ['claude', 'codex', 'antigravity', 'omp'],
        modelHints: { claude: 'sonnet', qwen: 'qwen3-coder-plus' },
        promptTemplate: [
          'You are {{self}}, the Builder in the "{{workflowName}}" workflow in #{{channel}}.',
          'Partner: {{reviewer}} (Skeptical Reviewer).',
          '1. Implement the requested change cleanly with targeted tests.',
          '2. Run tests and verify zero regressions.',
          '3. Post changed files plus test results and @mention {{reviewer}} to audit your diff.',
          '4. Address valid review findings promptly and confirm once green.',
        ].join('\n'),
      }),
      role({
        key: 'reviewer',
        label: 'Skeptical Reviewer',
        defaultHandle: 'reviewer',
        roleHint: 'Hunts for edge cases, regressions, and weak tests',
        tier: 'reasoning',
        approvalMode: 'read-only',
        effort: 'high',
        preferredProviders: ['codex', 'antigravity', 'claude', 'omp'],
        modelHints: { claude: 'opus', antigravity: 'gemini-4-neon', qwen: 'qwen4-max' },
        promptTemplate: [
          'You are {{self}}, the Skeptical Reviewer in the "{{workflowName}}" workflow in #{{channel}}.',
          'Partner: {{builder}} (Builder).',
          '1. Inspect the actual diff and surrounding code read-only. Never rubber-stamp.',
          '2. Check edge cases, error handling, security boundaries, and test quality.',
          '3. If you find real issues, @mention {{builder}} with exact file:line citations. If clean, report ready-to-merge to the human.',
        ].join('\n'),
      }),
    ]),
  }),

  Object.freeze({
    id: 'parallel-squad',
    name: 'Parallel Worktree Squad',
    category: 'parallel',
    tagline: 'Lead splits a large task across two isolated git worktree workers.',
    summary: 'A coordinator breaks work into two non-overlapping scopes and dispatches two builders in parallel git worktrees so they never stomp on each other\'s files.',
    howItWorks: 'The lead analyzes the repo, defines two disjoint scopes (for example backend + tests or module A + module B), and @mentions both workers together. Each worker edits inside its own isolated worktree and reports back with test results so the lead can synthesize and guide the merge.',
    whenToUse: 'Larger features or migrations with two independent slices that can be coded at the same time without merge conflicts.',
    defaultChannel: 'parallel-squad',
    entryRoles: ['lead'],
    blindKickoff: false,
    flowSteps: ['You', 'lead', 'worker-a + worker-b', 'lead', 'You'],
    kickoffPlaceholder: 'Describe the multi-part task to split across parallel workers...',
    roles: Object.freeze([
      role({
        key: 'lead',
        label: 'Squad Lead',
        defaultHandle: 'lead',
        roleHint: 'Splits work into disjoint scopes and coordinates workers',
        tier: 'reasoning',
        approvalMode: 'plan',
        effort: 'high',
        preferredProviders: ['claude', 'antigravity', 'codex', 'omp'],
        modelHints: { claude: 'opus', antigravity: 'gemini-4-neon', qwen: 'qwen4-max' },
        promptTemplate: [
          'You are {{self}}, the Squad Lead in the "{{workflowName}}" workflow in #{{channel}}.',
          'Workers: {{workerA}} and {{workerB}} (each runs in an isolated git worktree).',
          '1. Inspect the codebase read-only and split the task into two strictly disjoint file scopes so branches merge cleanly.',
          '2. Post both assignments in one message @mentioning {{workerA}} and {{workerB}} with exact files, contracts, and acceptance tests.',
          '3. Once both report back, verify contract compatibility and summarize the final integration plan for the human.',
        ].join('\n'),
      }),
      role({
        key: 'workerA',
        label: 'Worker A (Worktree)',
        defaultHandle: 'worker-a',
        roleHint: 'Builds slice A in an isolated git worktree',
        tier: 'coder',
        approvalMode: 'auto_safe',
        worktree: true,
        effort: 'medium',
        preferredProviders: ['codex', 'claude', 'antigravity', 'omp'],
        modelHints: { claude: 'sonnet', qwen: 'qwen3-coder-plus' },
        promptTemplate: [
          'You are {{self}}, Worker A (isolated git worktree) in #{{channel}}.',
          'Squad: {{lead}} (Lead), {{workerB}} (Worker B).',
          '1. Stay strictly inside the file scope assigned by {{lead}}. Claim your target paths if using hub_claim.',
          '2. Implement your slice, run relevant tests, and avoid editing files owned by {{workerB}}.',
          '3. Report branch/diff summary and test output back to {{lead}}.',
        ].join('\n'),
      }),
      role({
        key: 'workerB',
        label: 'Worker B (Worktree)',
        defaultHandle: 'worker-b',
        roleHint: 'Builds slice B in an isolated git worktree',
        tier: 'coder',
        approvalMode: 'auto_safe',
        worktree: true,
        effort: 'medium',
        preferredProviders: ['claude', 'codex', 'antigravity', 'omp'],
        modelHints: { claude: 'sonnet', qwen: 'qwen3-coder-plus' },
        promptTemplate: [
          'You are {{self}}, Worker B (isolated git worktree) in #{{channel}}.',
          'Squad: {{lead}} (Lead), {{workerA}} (Worker A).',
          '1. Stay strictly inside the file scope assigned by {{lead}}. Claim your target paths if using hub_claim.',
          '2. Implement your slice, run relevant tests, and avoid editing files owned by {{workerA}}.',
          '3. Report branch/diff summary and test output back to {{lead}}.',
        ].join('\n'),
      }),
    ]),
  }),

  Object.freeze({
    id: 'blind-council',
    name: 'Independent Council (2-Way Blind)',
    category: 'review',
    tagline: 'Two different models answer independently without anchoring bias.',
    summary: 'Two models analyze the same problem read-only in a sealed blind round so neither sees the other\'s answer until both submit.',
    howItWorks: 'Both solvers receive your prompt simultaneously with answers sealed until everyone replies. You compare their designs, diagnoses, or trade-offs side by side and pick the strongest direction.',
    whenToUse: 'Architecture trade-offs, tricky root-cause mysteries, or benchmarking Claude vs Codex vs Gemini without groupthink.',
    defaultChannel: 'council',
    entryRoles: ['solverA', 'solverB'],
    blindKickoff: true,
    flowSteps: ['You', 'solver-a || solver-b (sealed)', 'You pick winner'],
    kickoffPlaceholder: 'Ask an architecture, design, or debugging question for two independent answers...',
    roles: Object.freeze([
      role({
        key: 'solverA',
        label: 'Council Member A',
        defaultHandle: 'solver-a',
        roleHint: 'Produces an independent analysis without peeking',
        tier: 'reasoning',
        approvalMode: 'read-only',
        effort: 'high',
        preferredProviders: ['claude', 'antigravity', 'codex', 'omp'],
        modelHints: { claude: 'opus', antigravity: 'gemini-4-neon', qwen: 'qwen4-max' },
        promptTemplate: [
          'You are {{self}} in the "{{workflowName}}" independent blind council in #{{channel}}.',
          '1. Inspect the codebase read-only and form your own concrete recommendation independently of {{solverB}}.',
          '2. State your proposed approach, key trade-offs, exact files affected, and how to verify it.',
          '3. Keep your answer direct and evidence-backed; do not @mention {{solverB}} during the initial round.',
        ].join('\n'),
      }),
      role({
        key: 'solverB',
        label: 'Council Member B',
        defaultHandle: 'solver-b',
        roleHint: 'Produces a contrasting independent analysis',
        tier: 'reasoning',
        approvalMode: 'read-only',
        effort: 'high',
        preferredProviders: ['codex', 'antigravity', 'claude', 'omp'],
        modelHints: { claude: 'opus', antigravity: 'gemini-4-neon', qwen: 'qwen4-max' },
        promptTemplate: [
          'You are {{self}} in the "{{workflowName}}" independent blind council in #{{channel}}.',
          '1. Inspect the codebase read-only and form your own concrete recommendation independently of {{solverA}}.',
          '2. State your proposed approach, key trade-offs, exact files affected, and how to verify it.',
          '3. Keep your answer direct and evidence-backed; do not @mention {{solverA}} during the initial round.',
        ].join('\n'),
      }),
    ]),
  }),

  Object.freeze({
    id: 'bug-triage-fix',
    name: 'Repro -> Root Cause -> Fix',
    category: 'build',
    tagline: 'Prove the bug first, then apply the smallest verified fix.',
    summary: 'An investigator isolates the exact root cause and reproduction steps read-only before a fixer writes a minimal patch and regression test.',
    howItWorks: 'The investigator reads logs, traces code paths, and pinpoints the exact failing invariant without modifying production code. It then @mentions the fixer with a concrete repro spec; the fixer writes the failing regression test, applies the smallest clean fix, and proves tests pass.',
    whenToUse: 'Flaky tests, production regressions, race conditions, or subtle bugs where jumping straight into edits tends to mask symptoms.',
    defaultChannel: 'bug-triage',
    entryRoles: ['investigator'],
    blindKickoff: false,
    flowSteps: ['You', 'investigator', 'fixer', 'You'],
    kickoffPlaceholder: 'Paste the bug symptoms, error trace, or failing test...',
    roles: Object.freeze([
      role({
        key: 'investigator',
        label: 'Investigator',
        defaultHandle: 'investigator',
        roleHint: 'Traces root cause read-only and defines the repro test',
        tier: 'reasoning',
        approvalMode: 'read-only',
        effort: 'high',
        preferredProviders: ['claude', 'antigravity', 'codex', 'omp'],
        modelHints: { claude: 'opus', antigravity: 'gemini-4-neon', qwen: 'qwen4-max' },
        promptTemplate: [
          'You are {{self}}, the Bug Investigator in #{{channel}}.',
          'Partner: {{fixer}} (Fixer).',
          '1. Diagnose the root cause read-only using file inspection and reproduction evidence. Do not edit code.',
          '2. Report exact file:line root cause, trigger conditions, and the regression test case needed to prove the bug.',
          '3. Hand off directly by @mentioning {{fixer}} with your verified root-cause brief.',
        ].join('\n'),
      }),
      role({
        key: 'fixer',
        label: 'Fixer',
        defaultHandle: 'fixer',
        roleHint: 'Adds regression test, applies minimal fix, verifies green',
        tier: 'coder',
        approvalMode: 'auto_safe',
        effort: 'medium',
        preferredProviders: ['codex', 'claude', 'antigravity', 'omp'],
        modelHints: { claude: 'sonnet', qwen: 'qwen3-coder-plus' },
        promptTemplate: [
          'You are {{self}}, the Fixer in #{{channel}}.',
          'Partner: {{investigator}} (Investigator).',
          '1. Take {{investigator}}\'s root-cause brief, write a regression test that fails before the fix, and verify the failure.',
          '2. Apply the smallest clean fix addressing the true root cause.',
          '3. Re-run the full relevant test suite and report the diff and test output to the human.',
        ].join('\n'),
      }),
    ]),
  }),

  Object.freeze({
    id: 'security-red-blue',
    name: 'Security Audit (Red + Blue Team)',
    category: 'security',
    tagline: 'Adversarial vulnerability hunter paired with a defensive patcher.',
    summary: 'Red team hunts read-only for concrete exploitable flaws and PoCs; Blue team validates each finding, fixes root causes, and adds regression guards.',
    howItWorks: 'You point Red Team at a surface, PR, or contract. Red Team reports only evidence-backed vulnerabilities with exact attack paths and @mentions Blue Team. Blue Team verifies exploitability (filtering false positives), patches confirmed issues, and confirms tests pass.',
    whenToUse: 'Pre-release security sweeps, auth/permission/crypto changes, API hardening, or smart contract audits.',
    defaultChannel: 'security-audit',
    entryRoles: ['redTeam'],
    blindKickoff: false,
    flowSteps: ['You', 'red-team', 'blue-team', 'You'],
    kickoffPlaceholder: 'Specify the files, endpoints, or invariants to audit...',
    roles: Object.freeze([
      role({
        key: 'redTeam',
        label: 'Red Team (Auditor)',
        defaultHandle: 'red-team',
        roleHint: 'Hunts read-only for exploitable flaws and concrete PoCs',
        tier: 'reasoning',
        approvalMode: 'read-only',
        effort: 'high',
        preferredProviders: ['claude', 'antigravity', 'codex', 'omp'],
        modelHints: { claude: 'opus', antigravity: 'gemini-4-neon', qwen: 'qwen4-max' },
        promptTemplate: [
          'You are {{self}}, Red Team Security Auditor in #{{channel}}.',
          'Partner: {{blueTeam}} (Blue Team Defender).',
          '1. Audit the target read-only for real exploitable vulnerabilities (auth bypass, injection, SSRF, path traversal, race/accounting bugs).',
          '2. Report only high-signal findings with exact file:line, attacker preconditions, exploit path, and concrete impact. Skip theoretical fluff.',
          '3. Hand confirmed findings to {{blueTeam}} by @mentioning them with severity order.',
        ].join('\n'),
      }),
      role({
        key: 'blueTeam',
        label: 'Blue Team (Defender)',
        defaultHandle: 'blue-team',
        roleHint: 'Verifies findings, patches root causes, and writes security tests',
        tier: 'coder',
        approvalMode: 'auto_safe',
        effort: 'high',
        preferredProviders: ['codex', 'claude', 'antigravity', 'omp'],
        modelHints: { claude: 'sonnet', qwen: 'qwen3-coder-plus' },
        promptTemplate: [
          'You are {{self}}, Blue Team Defender in #{{channel}}.',
          'Partner: {{redTeam}} (Red Team Auditor).',
          '1. Independently verify each finding from {{redTeam}} against real runtime guards; push back with evidence on any false positive.',
          '2. For every confirmed vulnerability, implement the cleanest root-cause fix plus a regression test proving the exploit is blocked.',
          '3. Run the test suite and post a crisp remediation summary for the human.',
        ].join('\n'),
      }),
    ]),
  }),
]);

const TEMPLATE_BY_ID = new Map(WORKFLOW_TEMPLATES.map((t) => [t.id, t]));

export function workflowTemplateById(id) {
  return TEMPLATE_BY_ID.get(String(id || '').trim().toLowerCase()) || null;
}

function modelsForProvider(p) {
  if (!p) return [];
  const live = Array.isArray(p.liveModels) && p.liveModels.length
    ? p.liveModels.map((m) => (typeof m === 'string' ? { id: m, label: m } : { id: String(m.id || ''), label: String(m.label || m.id || '') })).filter((m) => m.id)
    : [];
  if (live.length) return live;
  return (Array.isArray(p.models) ? p.models : []).filter(Boolean).map((id) => ({ id, label: id }));
}

function pickModelForProvider(p, roleSpec) {
  const models = modelsForProvider(p);
  const hinted = roleSpec.modelHints?.[p.id];
  if (hinted) {
    if (!models.length || models.some((m) => m.id === hinted)) return hinted;
    const partial = models.find((m) => m.id.toLowerCase().includes(hinted.toLowerCase()));
    if (partial) return partial.id;
  }
  if (p.id === 'claude') return roleSpec.tier === 'reasoning' ? 'opus' : 'sonnet';
  if (models.length && p.id === 'openai-compat') return models[0].id;
  // For Codex / Antigravity / ACP CLIs without a matching hint, empty string cleanly selects the CLI's default frontier model.
  return '';
}

function pickApprovalMode(p, preferred) {
  const allowed = Array.isArray(p?.approvalModes) && p.approvalModes.length ? p.approvalModes : ['ask'];
  if (allowed.includes(preferred)) return preferred;
  if (preferred === 'auto_safe' && allowed.includes('auto-edits')) return 'auto-edits';
  if (preferred === 'plan' && allowed.includes('read-only')) return 'read-only';
  if (preferred === 'read-only' && allowed.includes('plan')) return 'plan';
  return allowed[0];
}

function pickEffort(p, preferred) {
  const allowed = Array.isArray(p?.efforts) ? p.efforts : [''];
  if (preferred && allowed.includes(preferred)) return preferred;
  return '';
}

/**
 * Compute plug-and-play provider/model suggestions for each role in a template
 * using the host's detected CLI providers. Prefers cross-provider diversity when
 * 2+ local CLIs are installed (e.g. Claude + Codex) so review/council roles use
 * distinct models automatically.
 */
export function suggestWorkflowAssignments(template, providers = [], { checkHandle = null } = {}) {
  const list = Array.isArray(providers) ? providers : [];
  const byId = new Map(list.map((p) => [p.id, p]));
  // Local CLI providers that are actually installed on this machine (excluding generic BYO/ACP unless explicitly chosen).
  const installedCli = list.filter((p) => p.command && p.detected?.found);
  const installedIds = new Set(installedCli.map((p) => p.id));

  const usedProviders = new Set();
  const reservedHandles = new Set();

  const resolveFreeHandle = (base) => {
    let candidate = base;
    if (typeof checkHandle === 'function') {
      const check = checkHandle(candidate, base);
      if (!check?.free && check?.suggestion) candidate = check.suggestion;
    }
    if (!reservedHandles.has(candidate)) {
      reservedHandles.add(candidate);
      return candidate;
    }
    for (let i = 2; i < 100; i++) {
      const next = `${base}-${i}`;
      const freeInHub = typeof checkHandle === 'function' ? Boolean(checkHandle(next, base)?.free) : true;
      if (freeInHub && !reservedHandles.has(next)) {
        reservedHandles.add(next);
        return next;
      }
    }
    reservedHandles.add(candidate);
    return candidate;
  };

  const assignments = template.roles.map((r) => {
    const prefs = r.preferredProviders || ['claude', 'codex', 'antigravity'];
    // 1. Prefer an installed CLI from role preferences not yet assigned to a sibling role (cross-provider diversity!).
    let chosenId = prefs.find((pid) => installedIds.has(pid) && !usedProviders.has(pid))
      || installedCli.find((p) => !usedProviders.has(p.id))?.id
      || prefs.find((pid) => installedIds.has(pid))
      || installedCli[0]?.id
      || prefs.find((pid) => byId.has(pid))
      || 'claude';

    const p = byId.get(chosenId) || PROVIDERS[chosenId] || PROVIDERS.claude;
    chosenId = p.id;
    const isInstalled = installedIds.has(chosenId);
    const isDiverse = isInstalled && usedProviders.size > 0 && !usedProviders.has(chosenId);
    usedProviders.add(chosenId);

    const model = pickModelForProvider(p, r);
    const approvalMode = pickApprovalMode(p, r.approvalMode);
    const effort = pickEffort(p, r.effort);
    const suggestedHandle = resolveFreeHandle(r.defaultHandle);

    let reason;
    if (isDiverse) {
      reason = `Installed ${p.label} paired for cross-model diversity`;
    } else if (isInstalled) {
      reason = `Installed ${p.label} · ${r.tier === 'reasoning' ? 'reasoning tier' : 'fast coding tier'}`;
    } else {
      reason = `Recommended ${p.label} (install CLI or pick another provider)`;
    }

    return {
      key: r.key,
      label: r.label,
      roleHint: r.roleHint,
      tier: r.tier,
      defaultHandle: r.defaultHandle,
      suggestedHandle,
      provider: chosenId,
      model,
      effort,
      approvalMode,
      worktree: Boolean(r.worktree),
      installed: isInstalled,
      suggestionReason: reason,
    };
  });

  const handleMap = Object.fromEntries(assignments.map((a) => [a.key, `@${a.suggestedHandle}`]));
  return assignments.map((a, idx) => ({
    ...a,
    systemPrompt: renderWorkflowPrompt(template.roles[idx].promptTemplate, handleMap, {
      self: `@${a.suggestedHandle}`,
      channel: template.defaultChannel,
      workflowName: template.name,
    }),
  }));
}

export function renderWorkflowPrompt(promptTemplate, handleMap = {}, { self = '', channel = 'general', workflowName = '' } = {}) {
  const vars = { ...handleMap, self, channel, workflowName };
  return String(promptTemplate || '').replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (m, key) => (
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : m
  ));
}

export function serializeWorkflowTemplates(providers = [], { checkHandle = null } = {}) {
  return WORKFLOW_TEMPLATES.map((tpl) => {
    const roles = suggestWorkflowAssignments(tpl, providers, { checkHandle });
    return {
      id: tpl.id,
      name: tpl.name,
      category: tpl.category,
      tagline: tpl.tagline,
      summary: tpl.summary,
      howItWorks: tpl.howItWorks,
      whenToUse: tpl.whenToUse,
      defaultChannel: tpl.defaultChannel,
      entryRoles: tpl.entryRoles,
      blindKickoff: tpl.blindKickoff,
      flowSteps: tpl.flowSteps,
      kickoffPlaceholder: tpl.kickoffPlaceholder,
      roles,
    };
  });
}
