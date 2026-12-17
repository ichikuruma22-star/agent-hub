// Built-in plug-and-play multi-agent orchestration workflow templates,
// guided custom workflow blueprints, live health coach, and host-aware model suggestions.
import { PROVIDERS, looksLikeSecret } from './schema.mjs';

const VALID_CATEGORIES = new Set(['build', 'review', 'parallel', 'security', 'custom']);
const VALID_CUSTOM_APPROVALS = new Set(['ask', 'auto_safe', 'auto-edits', 'auto', 'plan', 'read-only']);
const VALID_EFFORTS = new Set(['', 'low', 'medium', 'high', 'xhigh', 'ultra', 'max', 'minimal']);
const WRITE_MODES = new Set(['auto_safe', 'auto-edits', 'auto', 'yolo']);
const RESERVED_HANDLES = new Set(['human', 'owner', 'system', 'all', 'everyone', 'here', 'admin', 'bot']);
const HANDLE_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const REVIEW_ROLE_RE = /\b(review|audit|architect|plan|investigat|red[- ]?team|scout|analyst|council|critic|qa\b)/i;

export const WORKFLOW_PATTERNS = Object.freeze([
  Object.freeze({
    id: 'sequential',
    name: 'Sequential Pipeline',
    tagline: 'A hands off to B, who reports back to you. Lowest token burn, zero file collisions.',
    bestFor: 'Feature delivery, migrations, doc-to-code, or step-by-step pipelines.',
    defaultCategory: 'build',
    blindKickoff: false,
    guidance: [
      'Keep 1 clear writer (or isolate extra writers in git worktrees).',
      'End each role\'s instructions with who to @mention next, and tell the final role to stop and report to the human.',
    ],
    starterRoles: Object.freeze([
      {
        key: 'planner',
        label: 'Planner',
        defaultHandle: 'planner',
        roleHint: 'Reads the codebase and writes a concrete step-by-step plan',
        tier: 'reasoning',
        approvalMode: 'plan',
        effort: 'high',
        worktree: false,
        promptTemplate: [
          'You are {{self}}, the Planner in the "{{workflowName}}" workflow in #{{channel}}.',
          'Partner: {{builder}} (Builder).',
          '1. Inspect the relevant files read-only. Do not edit code directly.',
          '2. Post a tight plan listing exact file paths, edge cases, and tests to run.',
          '3. Hand off directly by @mentioning {{builder}} with the steps to execute.',
        ].join('\n'),
      },
      {
        key: 'builder',
        label: 'Builder',
        defaultHandle: 'builder',
        roleHint: 'Implements the plan, runs tests, and reports back to the human',
        tier: 'coder',
        approvalMode: 'auto_safe',
        effort: 'medium',
        worktree: false,
        promptTemplate: [
          'You are {{self}}, the Builder in the "{{workflowName}}" workflow in #{{channel}}.',
          'Partner: {{planner}} (Planner).',
          '1. Execute {{planner}}\'s plan cleanly and run relevant tests.',
          '2. Stop once tests pass and post a concise summary of changed files and test output for the human.',
        ].join('\n'),
      },
    ]),
  }),
  Object.freeze({
    id: 'review-loop',
    name: 'Builder + Reviewer Loop',
    tagline: 'One agent implements, a read-only skeptic checks the diff before sign-off.',
    bestFor: 'PR hardening, bug fixes, refactors, or security-sensitive edits.',
    defaultCategory: 'review',
    blindKickoff: false,
    guidance: [
      'Keep the reviewer read-only so it never races with the builder on files.',
      'Pair different models (for example Claude + Codex) so review catches blind spots.',
    ],
    starterRoles: Object.freeze([
      {
        key: 'builder',
        label: 'Builder',
        defaultHandle: 'builder',
        roleHint: 'Implements the change, adds tests, and sends the diff for review',
        tier: 'coder',
        approvalMode: 'auto_safe',
        effort: 'medium',
        worktree: false,
        promptTemplate: [
          'You are {{self}}, the Builder in the "{{workflowName}}" workflow in #{{channel}}.',
          'Reviewer: {{reviewer}}.',
          '1. Implement the requested change, add tests, and run the test suite.',
          '2. Post changed files and test output, then @mention {{reviewer}} for review.',
          '3. Address confirmed issues from {{reviewer}}, re-run tests, and report the final result to the human.',
        ].join('\n'),
      },
      {
        key: 'reviewer',
        label: 'Reviewer',
        defaultHandle: 'reviewer',
        roleHint: 'Audits the diff read-only for bugs, regressions, and missing tests',
        tier: 'reasoning',
        approvalMode: 'read-only',
        effort: 'high',
        worktree: false,
        promptTemplate: [
          'You are {{self}}, the Skeptical Reviewer in the "{{workflowName}}" workflow in #{{channel}}.',
          'Builder: {{builder}}.',
          '1. Inspect {{builder}}\'s diff read-only for bugs, edge cases, security issues, and test gaps.',
          '2. If you find concrete defects, @mention {{builder}} with exact file:line feedback. Do not nitpick style.',
          '3. Once solid, post APPROVED with a short verification summary for the human and stop.',
        ].join('\n'),
      },
    ]),
  }),
  Object.freeze({
    id: 'parallel-worktree',
    name: 'Parallel Worktree Squad',
    tagline: 'A coordinator splits independent work across isolated git worktree workers.',
    bestFor: 'Multi-module features, frontend + backend splits, or parallel test suites.',
    defaultCategory: 'parallel',
    blindKickoff: false,
    guidance: [
      'Keep isolated git worktrees ON for every worker so parallel edits never collide.',
      'Give the lead non-overlapping file scopes to assign and a final integration check.',
    ],
    starterRoles: Object.freeze([
      {
        key: 'lead',
        label: 'Squad Lead',
        defaultHandle: 'squad-lead',
        roleHint: 'Splits task into non-overlapping slices and summarizes completion',
        tier: 'reasoning',
        approvalMode: 'plan',
        effort: 'high',
        worktree: false,
        promptTemplate: [
          'You are {{self}}, Squad Lead in the "{{workflowName}}" workflow in #{{channel}}.',
          'Workers: {{workerA}} (Worker A), {{workerB}} (Worker B).',
          '1. Break the task into two disjoint file scopes with zero overlapping edits.',
          '2. @mention {{workerA}} and {{workerB}} in one message with each worker\'s exact files and tests.',
          '3. Once both finish, synthesize results and merge guidance for the human.',
        ].join('\n'),
      },
      {
        key: 'workerA',
        label: 'Worker A',
        defaultHandle: 'worker-a',
        roleHint: 'Owns slice A in an isolated git worktree',
        tier: 'coder',
        approvalMode: 'auto_safe',
        effort: 'medium',
        worktree: true,
        promptTemplate: [
          'You are {{self}}, Worker A (isolated worktree) in #{{channel}}.',
          'Team: {{lead}} (Lead), {{workerB}} (Worker B).',
          '1. Stay strictly inside the file slice assigned by {{lead}}.',
          '2. Implement, test, and report your branch/diff summary back to {{lead}}.',
        ].join('\n'),
      },
      {
        key: 'workerB',
        label: 'Worker B',
        defaultHandle: 'worker-b',
        roleHint: 'Owns slice B in an isolated git worktree',
        tier: 'coder',
        approvalMode: 'auto_safe',
        effort: 'medium',
        worktree: true,
        promptTemplate: [
          'You are {{self}}, Worker B (isolated worktree) in #{{channel}}.',
          'Team: {{lead}} (Lead), {{workerA}} (Worker A).',
          '1. Stay strictly inside the file slice assigned by {{lead}}.',
          '2. Implement, test, and report your branch/diff summary back to {{lead}}.',
        ].join('\n'),
      },
    ]),
  }),
  Object.freeze({
    id: 'blind-council',
    name: 'Blind Council',
    tagline: '2+ read-only models answer independently before seeing each other\'s replies.',
    bestFor: 'Architecture decisions, tricky debugging hypotheses, or model comparisons.',
    defaultCategory: 'review',
    blindKickoff: true,
    guidance: [
      'Keep council members read-only so sealed answers never conflict on disk.',
      'Pair distinct providers/models so you get genuinely independent takes.',
    ],
    starterRoles: Object.freeze([
      {
        key: 'analystA',
        label: 'Analyst A',
        defaultHandle: 'analyst-a',
        roleHint: 'Produces an independent evidence-backed answer without peeking',
        tier: 'reasoning',
        approvalMode: 'read-only',
        effort: 'high',
        worktree: false,
        promptTemplate: [
          'You are {{self}} in the "{{workflowName}}" blind council in #{{channel}}.',
          '1. Inspect the codebase read-only and form your own recommendation independently of {{analystB}}.',
          '2. State trade-offs, exact files affected, and verification steps for the human. Do not @mention {{analystB}}.',
        ].join('\n'),
      },
      {
        key: 'analystB',
        label: 'Analyst B',
        defaultHandle: 'analyst-b',
        roleHint: 'Produces a contrasting independent analysis',
        tier: 'reasoning',
        approvalMode: 'read-only',
        effort: 'high',
        worktree: false,
        promptTemplate: [
          'You are {{self}} in the "{{workflowName}}" blind council in #{{channel}}.',
          '1. Inspect the codebase read-only and form your own recommendation independently of {{analystA}}.',
          '2. State trade-offs, exact files affected, and verification steps for the human. Do not @mention {{analystA}}.',
        ].join('\n'),
      },
    ]),
  }),
]);

const PATTERN_BY_ID = new Map(WORKFLOW_PATTERNS.map((p) => [p.id, p]));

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

export function workflowTemplateById(id, customTemplates = []) {
  const key = String(id || '').trim().toLowerCase();
  if (!key) return null;
  const builtIn = TEMPLATE_BY_ID.get(key);
  if (builtIn) return builtIn;
  if (Array.isArray(customTemplates)) {
    return customTemplates.find((t) => String(t?.id || '').toLowerCase() === key) || null;
  }
  return null;
}

export function isBuiltInWorkflowId(id) {
  return TEMPLATE_BY_ID.has(String(id || '').trim().toLowerCase());
}

function slugify(text, fallback = 'workflow', maxLen = 48) {
  const s = String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen);
  return s || fallback;
}

function assertNoSecretText(label, text) {
  if (text && looksLikeSecret(text)) {
    throw new Error(`${label} looks like a secret or API key and cannot be saved in a workflow template`);
  }
}

export function normalizeCustomWorkflow(raw = {}, { existingId = null } = {}) {
  if (!raw || typeof raw !== 'object') throw new Error('workflow payload must be an object');
  const name = String(raw.name || '').trim();
  if (name.length < 2 || name.length > 64) throw new Error('workflow name must be 2 to 64 characters');
  assertNoSecretText('workflow name', name);

  const patternRaw = String(raw.pattern || (raw.blindKickoff ? 'blind-council' : 'sequential')).trim().toLowerCase();
  const pattern = PATTERN_BY_ID.has(patternRaw) ? patternRaw : 'sequential';

  const categoryRaw = String(raw.category || PATTERN_BY_ID.get(pattern)?.defaultCategory || 'custom').trim().toLowerCase();
  const category = VALID_CATEGORIES.has(categoryRaw) ? categoryRaw : 'custom';

  const tagline = String(raw.tagline || '').trim().slice(0, 140) || `Custom ${PATTERN_BY_ID.get(pattern)?.name || 'orchestration'} workflow.`;
  const summary = String(raw.summary || tagline).trim().slice(0, 400);
  const howItWorks = String(raw.howItWorks || PATTERN_BY_ID.get(pattern)?.tagline || '').trim().slice(0, 1000);
  const whenToUse = String(raw.whenToUse || PATTERN_BY_ID.get(pattern)?.bestFor || '').trim().slice(0, 600);
  const kickoffPlaceholder = String(raw.kickoffPlaceholder || 'Describe the task for this workflow team...').trim().slice(0, 200);
  for (const [label, val] of [
    ['tagline', tagline],
    ['summary', summary],
    ['howItWorks', howItWorks],
    ['whenToUse', whenToUse],
    ['kickoffPlaceholder', kickoffPlaceholder],
  ]) {
    assertNoSecretText(label, val);
  }

  let id;
  if (existingId) {
    id = String(existingId).trim().toLowerCase();
    if (isBuiltInWorkflowId(id)) throw new Error('built-in workflow templates cannot be overwritten');
    if (!/^custom-[a-z0-9][a-z0-9_-]{0,55}$/.test(id)) throw new Error('invalid custom workflow id');
  } else {
    const requested = raw.id ? slugify(raw.id, '', 50) : slugify(name, 'team', 44);
    const base = requested.startsWith('custom-') ? requested : `custom-${requested || 'team'}`;
    id = base.slice(0, 56);
    if (isBuiltInWorkflowId(id)) id = `custom-${id}`.slice(0, 56);
  }

  const rawRoles = Array.isArray(raw.roles) ? raw.roles : [];
  if (rawRoles.length < 2) throw new Error('a workflow needs at least 2 agents (use Agents for a single assistant)');
  if (rawRoles.length > 6) throw new Error('workflows are capped at 6 agents to prevent circular chatter');

  const seenKeys = new Set();
  const seenHandles = new Set();
  const roles = rawRoles.map((r, idx) => {
    if (!r || typeof r !== 'object') throw new Error(`role #${idx + 1} must be an object`);
    const label = String(r.label || '').trim();
    if (!label || label.length > 48) throw new Error(`role #${idx + 1} label must be 1 to 48 characters`);
    assertNoSecretText(`role '${label}' label`, label);

    const handleRaw = String(r.defaultHandle || r.handle || r.id || label)
      .trim()
      .toLowerCase()
      .replace(/^@/, '')
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
    const defaultHandle = HANDLE_RE.test(handleRaw) ? handleRaw : `agent-${idx + 1}`;
    if (RESERVED_HANDLES.has(defaultHandle)) throw new Error(`handle '@${defaultHandle}' is reserved`);
    if (seenHandles.has(defaultHandle)) throw new Error(`duplicate agent handle '@${defaultHandle}' in workflow`);
    seenHandles.add(defaultHandle);

    let key = String(r.key || defaultHandle.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase())).replace(/[^a-zA-Z0-9_]/g, '').slice(0, 32);
    if (!key || !/^[a-zA-Z]/.test(key)) key = `role${idx + 1}`;
    while (seenKeys.has(key)) key = `${key}${idx + 1}`.slice(0, 32);
    seenKeys.add(key);

    const roleHint = String(r.roleHint || '').trim().slice(0, 120) || `${label} agent`;
    const tier = r.tier === 'coder' || r.tier === 'coding' ? 'coder' : 'reasoning';
    const approvalRaw = String(r.approvalMode || (tier === 'reasoning' ? 'read-only' : 'auto_safe')).trim();
    if (!VALID_CUSTOM_APPROVALS.has(approvalRaw)) {
      throw new Error(`invalid permissions '${approvalRaw}' for ${label} (timed full-auto cannot be saved into reusable templates)`);
    }
    const effortRaw = String(r.effort || '').trim().toLowerCase();
    const effort = VALID_EFFORTS.has(effortRaw) ? effortRaw : '';
    const worktree = Boolean(r.worktree);

    const prefProvider = String(r.preferredProvider || r.provider || '').trim().toLowerCase();
    const preferredProviders = prefProvider && PROVIDERS[prefProvider]
      ? [prefProvider, ...['claude', 'codex', 'antigravity', 'omp'].filter((x) => x !== prefProvider)]
      : (Array.isArray(r.preferredProviders) && r.preferredProviders.filter((x) => PROVIDERS[x]).length
        ? r.preferredProviders.filter((x) => PROVIDERS[x]).slice(0, 6)
        : (tier === 'reasoning' ? ['claude', 'antigravity', 'codex', 'omp'] : ['codex', 'claude', 'antigravity', 'omp']));

    const preferredModel = String(r.preferredModel ?? r.model ?? '').trim().slice(0, 80);
    assertNoSecretText(`role '${label}' model`, preferredModel);

    const promptTemplate = String(r.promptTemplate ?? r.systemPrompt ?? '').trim();
    if (promptTemplate.length < 20) {
      throw new Error(`instructions for '${label}' must be at least 20 characters so the agent knows its job and handoff rule`);
    }
    if (promptTemplate.length > 4000) throw new Error(`instructions for '${label}' exceed 4000 characters`);
    assertNoSecretText(`instructions for '${label}'`, promptTemplate);

    const modelHints = preferredModel && prefProvider && PROVIDERS[prefProvider]
      ? { [prefProvider]: preferredModel }
      : {};

    return {
      key,
      label,
      defaultHandle,
      roleHint,
      tier,
      approvalMode: approvalRaw,
      effort,
      worktree,
      trigger: 'mention',
      preferredProviders,
      ...(prefProvider && PROVIDERS[prefProvider] ? { preferredProvider: prefProvider } : {}),
      ...(preferredModel ? { preferredModel } : {}),
      modelHints,
      promptTemplate,
    };
  });

  const blindKickoff = Boolean(raw.blindKickoff || pattern === 'blind-council');
  const validRoleKeys = new Set(roles.map((r) => r.key));
  let entryRoles = Array.isArray(raw.entryRoles)
    ? [...new Set(raw.entryRoles.map((k) => String(k || '').trim()).filter((k) => validRoleKeys.has(k)))]
    : [];
  if (blindKickoff) {
    if (entryRoles.length < 2) entryRoles = roles.map((r) => r.key);
  } else if (!entryRoles.length) {
    entryRoles = [roles[0].key];
  }

  let flowSteps;
  if (Array.isArray(raw.flowSteps) && raw.flowSteps.length >= 2) {
    flowSteps = raw.flowSteps.map((s) => String(s || '').trim().slice(0, 80)).filter(Boolean).slice(0, 10);
  } else if (blindKickoff) {
    flowSteps = ['You', `${roles.map((r) => r.defaultHandle).join(' || ')} (sealed)`, 'You pick winner'];
  } else if (pattern === 'parallel-worktree' && roles.length >= 3) {
    flowSteps = ['You', roles[0].defaultHandle, `${roles.slice(1).map((r) => r.defaultHandle).join(' || ')} (worktrees)`, roles[0].defaultHandle, 'You'];
  } else {
    flowSteps = ['You', ...roles.map((r) => r.defaultHandle), 'You'];
  }

  const defaultChannel = slugify(raw.defaultChannel || name, 'custom-workflow', 48);

  return {
    id,
    name,
    category,
    pattern,
    custom: true,
    tagline,
    summary,
    howItWorks,
    whenToUse,
    defaultChannel,
    entryRoles,
    blindKickoff,
    flowSteps,
    kickoffPlaceholder,
    roles,
  };
}

/**
 * Deterministic Workflow Health Coach: evaluates a workflow design for common
 * multi-agent failure modes (file write collisions, missing handoffs/exit rules,
 * unsafe blind writes, echo-chamber models, vague instructions, role bloat) and
 * surfaces actionable tips + 1-click auto-fix identifiers.
 */
export function analyzeWorkflowHealth(spec, providers = []) {
  const roles = Array.isArray(spec?.roles) ? spec.roles : [];
  const pattern = String(spec?.pattern || (spec?.blindKickoff ? 'blind-council' : 'sequential'));
  const blindKickoff = Boolean(spec?.blindKickoff);
  const checks = [];
  let score = 100;

  const add = (check, penalty = 0) => {
    checks.push(check);
    score = Math.max(0, score - penalty);
  };

  // 1. Role count guard
  if (roles.length < 2) {
    add({
      id: 'too-few-roles',
      severity: 'error',
      title: 'Add at least 2 agents',
      detail: 'Orchestration workflows coordinate 2 to 4 specialized agents. For a single assistant, use the Agents modal.',
    }, 40);
  } else if (roles.length > 4) {
    add({
      id: 'role-count-bloat',
      severity: 'warn',
      title: `${roles.length} agents can cause circular chatter`,
      detail: 'Teams of 2 to 4 focused roles finish faster and burn fewer tokens than sprawling squads.',
    }, 15);
  }

  // 2. Multi-writer file collision guard
  const writers = roles.filter((r) => WRITE_MODES.has(r.approvalMode));
  const unisolatedWriters = writers.filter((r) => !r.worktree);
  if (writers.length >= 2 && unisolatedWriters.length > 0) {
    const isParallel = pattern === 'parallel-worktree' || spec?.category === 'parallel';
    add({
      id: 'multi-writer-collision',
      severity: isParallel ? 'error' : 'warn',
      title: `${writers.length} agents can edit files without worktree isolation`,
      detail: 'When multiple agents have edit permissions in the same folder, they can overwrite each other\'s diffs. Enable isolated git worktrees on writers or keep only one writer.',
      fixId: 'isolate-worktrees',
      fixLabel: 'Enable worktrees on writers',
    }, isParallel ? 30 : 18);
  }

  // 3. Blind council safety guard
  if (blindKickoff) {
    const writableCouncil = roles.filter((r) => WRITE_MODES.has(r.approvalMode));
    if (writableCouncil.length > 0) {
      add({
        id: 'blind-council-writes',
        severity: 'error',
        title: 'Blind council agents should be read-only',
        detail: 'In a sealed blind round, models run concurrently without seeing each other. Read-only permissions prevent conflicting file edits.',
        fixId: 'make-council-readonly',
        fixLabel: 'Set council to read-only',
      }, 25);
    }
  }

  // 4. Reviewer / Architect / Auditor write-permission guard
  const writableReviewers = roles.filter((r) => (
    WRITE_MODES.has(r.approvalMode) && REVIEW_ROLE_RE.test(`${r.label || ''} ${r.defaultHandle || ''} ${r.roleHint || ''}`)
  ));
  if (writableReviewers.length > 0 && !blindKickoff) {
    add({
      id: 'reviewer-has-write',
      severity: 'warn',
      title: `Review/planning role (${writableReviewers.map((r) => r.label).join(', ')}) has file-edit access`,
      detail: 'Planners, reviewers, and auditors work best read-only so they critique cleanly without hijacking edits.',
      fixId: 'readonly-reviewers',
      fixLabel: 'Make review roles read-only',
    }, 12);
  }

  // 5. Missing handoff or exit condition guard (prevents aimless loops)
  if (!blindKickoff && roles.length >= 2) {
    const keysAndHandles = roles.map((r) => ({
      key: String(r.key || ''),
      handle: String(r.defaultHandle || r.id || '').toLowerCase(),
    }));
    const hasSiblingHandoff = roles.some((r, idx) => {
      const txt = String(r.promptTemplate ?? r.systemPrompt ?? '');
      return keysAndHandles.some((other, oIdx) => (
        oIdx !== idx && (
          (other.key && txt.includes(`{{${other.key}}}`))
          || (other.handle && txt.toLowerCase().includes(`@${other.handle}`))
        )
      ));
    });
    const hasHumanExit = roles.some((r) => /\b(human|user|sign[- ]?off|approved|report.*back|stop|final summary)\b/i.test(String(r.promptTemplate ?? r.systemPrompt ?? '')));
    if (!hasSiblingHandoff || !hasHumanExit) {
      add({
        id: 'missing-handoff-exit',
        severity: 'warn',
        title: !hasSiblingHandoff ? 'No explicit @mention handoff between roles' : 'No clear stop / report-to-human exit rule',
        detail: 'Tell each agent which sibling handle to @mention next and tell the final role when to stop and report back to you so the team never stalls or loops.',
        fixId: 'add-handoff-rules',
        fixLabel: 'Add handoff & exit rules',
      }, 15);
    }
  }

  // 6. Vague / short instructions check
  const shortRoles = roles.filter((r) => String(r.promptTemplate ?? r.systemPrompt ?? '').trim().length < 40);
  if (shortRoles.length > 0) {
    add({
      id: 'weak-instructions',
      severity: 'warn',
      title: `Short instructions on ${shortRoles.map((r) => r.label || r.defaultHandle).join(', ')}`,
      detail: 'Give each role 2-4 crisp bullet rules covering scope, tools/permissions, and handoff target.',
    }, 15);
  }

  // 7. Cross-model diversity tip when 2+ local CLIs are installed
  const installedCli = (Array.isArray(providers) ? providers : []).filter((p) => p.command && p.detected?.found);
  const chosenProviders = roles.map((r) => r.provider || r.preferredProvider || '').filter(Boolean);
  const chosenModels = roles.map((r) => `${r.provider || r.preferredProvider || ''}:${r.model || r.preferredModel || ''}`).filter((x) => x !== ':');
  if (installedCli.length >= 2 && chosenProviders.length >= 2 && new Set(chosenModels).size === 1) {
    add({
      id: 'single-model-echo',
      severity: 'tip',
      title: 'All roles use the same provider & model',
      detail: `You have ${installedCli.length} CLIs installed. Pairing distinct models across builder/reviewer or council roles catches blind spots.`,
      fixId: 'diversify-models',
      fixLabel: 'Auto-pair installed providers',
    }, 8);
  }

  if (!checks.length) {
    checks.push({
      id: 'all-good',
      severity: 'ok',
      title: 'Well-structured workflow',
      detail: 'Clear handoffs, safe file boundaries, and a focused team size. Ready to save and launch.',
    });
  }

  const hasError = checks.some((c) => c.severity === 'error');
  const level = hasError || score < 60 ? 'risky' : score < 85 ? 'needs_tweaks' : 'strong';
  const summary = level === 'strong'
    ? 'Strong setup'
    : level === 'needs_tweaks'
      ? 'Good start, a few tweaks recommended'
      : 'Fix risky setup issues before launching';

  return { score, level, summary, checks };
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
    let chosenId;
    if (r.preferredProvider && (installedIds.has(r.preferredProvider) || byId.has(r.preferredProvider))) {
      chosenId = r.preferredProvider;
    } else {
      // 1. Prefer an installed CLI from role preferences not yet assigned to a sibling role (cross-provider diversity!).
      chosenId = prefs.find((pid) => installedIds.has(pid) && !usedProviders.has(pid))
        || installedCli.find((p) => !usedProviders.has(p.id))?.id
        || prefs.find((pid) => installedIds.has(pid))
        || installedCli[0]?.id
        || prefs.find((pid) => byId.has(pid))
        || 'claude';
    }

    const p = byId.get(chosenId) || PROVIDERS[chosenId] || PROVIDERS.claude;
    chosenId = p.id;
    const isInstalled = installedIds.has(chosenId);
    const isDiverse = isInstalled && usedProviders.size > 0 && !usedProviders.has(chosenId);
    usedProviders.add(chosenId);

    const model = r.preferredModel && (!r.preferredProvider || r.preferredProvider === chosenId)
      ? r.preferredModel
      : pickModelForProvider(p, r);
    const approvalMode = pickApprovalMode(p, r.approvalMode);
    const effort = pickEffort(p, r.effort);
    const suggestedHandle = resolveFreeHandle(r.defaultHandle);

    let reason;
    if (r.preferredProvider && r.preferredProvider === chosenId) {
      reason = `Saved preference: ${p.label}${model ? ` (${model})` : ''}${isInstalled ? '' : ' — install CLI or switch'}`;
    } else if (isDiverse) {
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
    promptTemplate: template.roles[idx].promptTemplate,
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

export function serializeWorkflowTemplates(providers = [], { checkHandle = null, customTemplates = [] } = {}) {
  const all = [
    ...WORKFLOW_TEMPLATES.map((t) => ({ ...t, custom: false })),
    ...(Array.isArray(customTemplates) ? customTemplates.map((t) => ({ ...t, custom: true })) : []),
  ];
  return all.map((tpl) => {
    const roles = suggestWorkflowAssignments(tpl, providers, { checkHandle });
    const health = analyzeWorkflowHealth({ ...tpl, roles }, providers);
    return {
      id: tpl.id,
      name: tpl.name,
      category: tpl.category,
      pattern: tpl.pattern || (tpl.blindKickoff ? 'blind-council' : tpl.category === 'parallel' ? 'parallel-worktree' : 'sequential'),
      custom: Boolean(tpl.custom),
      tagline: tpl.tagline,
      summary: tpl.summary,
      howItWorks: tpl.howItWorks,
      whenToUse: tpl.whenToUse,
      defaultChannel: tpl.defaultChannel,
      entryRoles: tpl.entryRoles,
      blindKickoff: Boolean(tpl.blindKickoff),
      flowSteps: tpl.flowSteps,
      kickoffPlaceholder: tpl.kickoffPlaceholder,
      roles,
      health,
    };
  });
}
