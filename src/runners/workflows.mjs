// Workflows: ready-made teams of agents, the patterns your own ones start from,
// the checks that advise on them, and which installed model suits each role.
import { PROVIDERS, looksLikeSecret } from './schema.mjs';

const VALID_CATEGORIES = new Set(['build', 'review', 'parallel', 'security', 'custom']);
const VALID_CUSTOM_APPROVALS = new Set(['ask', 'auto_safe', 'auto-edits', 'auto', 'plan', 'read-only']);
const VALID_EFFORTS = new Set(['', 'low', 'medium', 'high', 'xhigh', 'ultra', 'max', 'minimal']);
const WRITE_MODES = new Set(['auto_safe', 'auto-edits', 'auto', 'yolo']);
const RESERVED_HANDLES = new Set(['human', 'owner', 'system', 'all', 'everyone', 'here', 'admin', 'bot']);
const HANDLE_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const REVIEW_ROLE_RE = /\b(review|audit|architect|plan|investigat|red[- ]?team|scout|analyst|council|critic|qa\b)/i;
// Judge a role by its name and by what its description starts with: "Implements the plan" is a builder.
const isReviewRole = (r) => REVIEW_ROLE_RE.test(`${r.label || ''} ${r.defaultHandle || ''}`)
  || /^\s*(review|audit|plan|investigat|critiqu)/i.test(String(r.roleHint || ''));

export const WORKFLOW_PATTERNS = Object.freeze([
  Object.freeze({
    id: 'sequential',
    name: 'One After Another',
    tagline: 'Each agent does its part and hands over to the next. The last one reports to you.',
    bestFor: 'Features, migrations, or any task with clear steps.',
    defaultCategory: 'build',
    blindKickoff: false,
    guidance: [
      'Let one agent edit files, or give every editor its own git worktree.',
      'End each agent\'s instructions with who to @mention next. Tell the last one to stop and report to the human.',
    ],
    starterRoles: Object.freeze([
      {
        key: 'planner',
        label: 'Planner',
        defaultHandle: 'planner',
        roleHint: 'Reads the code and writes the plan',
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
        roleHint: 'Makes the change, runs the tests and reports to you',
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
    name: 'Build and Review',
    tagline: 'One agent makes the change, a second one checks it.',
    bestFor: 'Bug fixes, refactors, or any change that deserves a second look.',
    defaultCategory: 'review',
    blindKickoff: false,
    guidance: [
      'Keep the reviewer read-only, so only the builder edits files.',
      'Use a different model for the review. It catches other mistakes.',
    ],
    starterRoles: Object.freeze([
      {
        key: 'builder',
        label: 'Builder',
        defaultHandle: 'builder',
        roleHint: 'Makes the change, adds tests and asks for a review',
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
        roleHint: 'Checks the diff for bugs and missing tests',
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
    name: 'Split the Work',
    tagline: 'A lead splits the task between agents that work at the same time, each in its own git worktree.',
    bestFor: 'Bigger features with parts that do not share files.',
    defaultCategory: 'parallel',
    blindKickoff: false,
    guidance: [
      'Give every worker its own git worktree, so edits cannot clash.',
      'Have the lead hand out parts that do not share files, and check the result at the end.',
    ],
    starterRoles: Object.freeze([
      {
        key: 'lead',
        label: 'Lead',
        defaultHandle: 'lead',
        roleHint: 'Splits the task and sums up the result',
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
        roleHint: 'Does part A in its own worktree',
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
        roleHint: 'Does part B in its own worktree',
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
    name: 'Blind Round',
    tagline: 'Two or more agents answer without seeing each other. You get the answers together.',
    bestFor: 'Design decisions, hard bugs, or comparing models.',
    defaultCategory: 'review',
    blindKickoff: true,
    guidance: [
      'Keep every agent read-only. They work at the same time.',
      'Use different models, so the answers are really independent.',
    ],
    starterRoles: Object.freeze([
      {
        key: 'analystA',
        label: 'Analyst A',
        defaultHandle: 'analyst-a',
        roleHint: 'Answers on its own, without editing files',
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
        roleHint: 'Answers on its own, without editing files',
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
    name: 'Plan, Build, Review',
    category: 'build',
    tagline: 'One agent plans, one builds, one reviews.',
    summary: 'An architect plans the change, a builder makes it and runs the tests, and a reviewer checks the diff before it comes back to you.',
    howItWorks: 'The architect reads the code and writes a plan. The builder follows it, runs the tests and asks for a review. The reviewer sends problems back to the builder, or tells you it is ready.',
    whenToUse: 'Features that touch several files, or code you do not know well.',
    defaultChannel: 'plan-build-review',
    entryRoles: ['architect'],
    blindKickoff: false,
    flowSteps: ['You', 'architect', 'builder', 'reviewer', 'You'],
    kickoffPlaceholder: 'What should be built or changed?',
    roles: Object.freeze([
      role({
        key: 'architect',
        label: 'Architect',
        defaultHandle: 'architect',
        roleHint: 'Reads the code and writes the plan',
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
        roleHint: 'Makes the change and runs the tests',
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
        roleHint: 'Checks the diff for bugs and missing tests',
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
    name: 'Build and Review',
    category: 'review',
    tagline: 'One agent makes the change, a second one checks it.',
    summary: 'A builder makes the change and runs the tests, and a reviewer on a different model checks the diff before it comes back to you.',
    howItWorks: 'The builder makes the change, runs the tests and asks for a review. The reviewer reads the diff without editing, then sends problems back to the builder or tells you it is ready.',
    whenToUse: 'Everyday fixes and small features that deserve a second look.',
    defaultChannel: 'build-review',
    entryRoles: ['builder'],
    blindKickoff: false,
    flowSteps: ['You', 'builder', 'reviewer', 'You'],
    kickoffPlaceholder: 'What should be built or fixed?',
    roles: Object.freeze([
      role({
        key: 'builder',
        label: 'Builder',
        defaultHandle: 'builder',
        roleHint: 'Makes the change and runs the tests',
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
        label: 'Reviewer',
        defaultHandle: 'reviewer',
        roleHint: 'Checks the diff for bugs and weak tests',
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
    name: 'Split the Work',
    category: 'parallel',
    tagline: 'A lead splits a big task between two agents that work at the same time.',
    summary: 'A lead splits the task into two parts that do not share files, and two workers do them at the same time in their own git worktrees.',
    howItWorks: 'The lead reads the code and splits the task into two parts that do not share files. Each worker does its part in its own git worktree and reports back with test results. The lead then tells you how to merge them.',
    whenToUse: 'Bigger features or migrations with two parts that can be done side by side.',
    defaultChannel: 'parallel-squad',
    entryRoles: ['lead'],
    blindKickoff: false,
    flowSteps: ['You', 'lead', 'worker-a + worker-b', 'lead', 'You'],
    kickoffPlaceholder: 'What should be built? Mention the parts that can be done separately.',
    roles: Object.freeze([
      role({
        key: 'lead',
        label: 'Lead',
        defaultHandle: 'lead',
        roleHint: 'Splits the task and sums up the result',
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
        label: 'Worker A',
        defaultHandle: 'worker-a',
        roleHint: 'Does part A in its own worktree',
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
        label: 'Worker B',
        defaultHandle: 'worker-b',
        roleHint: 'Does part B in its own worktree',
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
    name: 'Blind Round',
    category: 'review',
    tagline: 'Two models answer the same question without seeing each other.',
    summary: 'Two models read the code and answer the same question. Neither sees the other\'s answer until both are in.',
    howItWorks: 'Both agents get your question at the same time and read the code without editing. Their answers stay hidden until both are in, then you compare them.',
    whenToUse: 'Design decisions, hard bugs, or comparing two models on the same question.',
    defaultChannel: 'council',
    entryRoles: ['solverA', 'solverB'],
    blindKickoff: true,
    flowSteps: ['You', 'solver-a + solver-b (blind)', 'You compare'],
    kickoffPlaceholder: 'Ask one question, such as: should the job queue use SQLite or Postgres?',
    roles: Object.freeze([
      role({
        key: 'solverA',
        label: 'Solver A',
        defaultHandle: 'solver-a',
        roleHint: 'Answers on its own, without editing files',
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
        label: 'Solver B',
        defaultHandle: 'solver-b',
        roleHint: 'Answers on its own, without editing files',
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
    name: 'Find and Fix a Bug',
    category: 'build',
    tagline: 'One agent finds the cause, the other fixes it.',
    summary: 'An investigator finds the cause and how to trigger the bug, then a fixer writes a test for it and makes the smallest fix.',
    howItWorks: 'The investigator reads the code and logs without editing, and writes down the cause and how to trigger the bug. The fixer writes a test that fails because of it, makes the smallest fix and runs the tests again.',
    whenToUse: 'Flaky tests, regressions, and bugs where the cause is not clear yet.',
    defaultChannel: 'bug-triage',
    entryRoles: ['investigator'],
    blindKickoff: false,
    flowSteps: ['You', 'investigator', 'fixer', 'You'],
    kickoffPlaceholder: 'Paste the error or the failing test, or describe what goes wrong.',
    roles: Object.freeze([
      role({
        key: 'investigator',
        label: 'Investigator',
        defaultHandle: 'investigator',
        roleHint: 'Finds the cause, without editing files',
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
        roleHint: 'Writes a test for the bug and fixes it',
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
    name: 'Security Check',
    category: 'security',
    tagline: 'One agent looks for security holes, the other closes them.',
    summary: 'A red team agent looks for flaws that can really be exploited, and a blue team agent checks each one, fixes it and adds a test.',
    howItWorks: 'The red team agent looks for flaws that can really be exploited and lists them with file and line. The blue team agent checks each one, fixes the real ones and adds a test for every fix.',
    whenToUse: 'Before a release, or after changes to sign-in, permissions, payments or an API.',
    defaultChannel: 'security-audit',
    entryRoles: ['redTeam'],
    blindKickoff: false,
    flowSteps: ['You', 'red-team', 'blue-team', 'You'],
    kickoffPlaceholder: 'Which files, endpoints or rules should be checked?',
    roles: Object.freeze([
      role({
        key: 'redTeam',
        label: 'Red Team',
        defaultHandle: 'red-team',
        roleHint: 'Looks for flaws, without editing files',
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
        label: 'Blue Team',
        defaultHandle: 'blue-team',
        roleHint: 'Checks each finding, fixes it and adds a test',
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
    throw new Error(`The ${label} may contain a secret or API key, so the workflow was not saved`);
  }
}

export function normalizeCustomWorkflow(raw = {}, { existingId = null } = {}) {
  if (!raw || typeof raw !== 'object') throw new Error('workflow payload must be an object');
  const name = String(raw.name || '').trim();
  if (name.length < 2 || name.length > 64) throw new Error('Give the workflow a name of 2 to 64 characters');
  assertNoSecretText('name', name);

  const patternRaw = String(raw.pattern || (raw.blindKickoff ? 'blind-council' : 'sequential')).trim().toLowerCase();
  const pattern = PATTERN_BY_ID.has(patternRaw) ? patternRaw : 'sequential';

  const categoryRaw = String(raw.category || PATTERN_BY_ID.get(pattern)?.defaultCategory || 'custom').trim().toLowerCase();
  const category = VALID_CATEGORIES.has(categoryRaw) ? categoryRaw : 'custom';

  const tagline = (String(raw.tagline || '').trim() || PATTERN_BY_ID.get(pattern).tagline).slice(0, 140);
  const summary = String(raw.summary || tagline).trim().slice(0, 400);
  const howItWorks = String(raw.howItWorks || PATTERN_BY_ID.get(pattern)?.tagline || '').trim().slice(0, 1000);
  const whenToUse = String(raw.whenToUse || PATTERN_BY_ID.get(pattern)?.bestFor || '').trim().slice(0, 600);
  const kickoffPlaceholder = String(raw.kickoffPlaceholder || 'What should this team do?').trim().slice(0, 200);
  for (const [label, val] of [
    ['short description', tagline],
    ['summary', summary],
    ['"How it works" text', howItWorks],
    ['"When to use it" text', whenToUse],
    ['task hint', kickoffPlaceholder],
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
  if (rawRoles.length < 2) throw new Error('A workflow needs at least 2 agents. To run just one, open Agents.');
  if (rawRoles.length > 6) throw new Error('Workflows are capped at 6 agents');

  const seenKeys = new Set();
  const seenHandles = new Set();
  const roles = rawRoles.map((r, idx) => {
    if (!r || typeof r !== 'object') throw new Error(`role #${idx + 1} must be an object`);
    const label = String(r.label || '').trim();
    if (!label || label.length > 48) throw new Error(`Give agent ${idx + 1} a role name of up to 48 characters`);
    assertNoSecretText(`role name '${label}'`, label);

    const handleRaw = String(r.defaultHandle || r.handle || r.id || label)
      .trim()
      .toLowerCase()
      .replace(/^@/, '')
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
    const defaultHandle = HANDLE_RE.test(handleRaw) ? handleRaw : `agent-${idx + 1}`;
    if (RESERVED_HANDLES.has(defaultHandle)) throw new Error(`@${defaultHandle} is reserved. Choose another handle.`);
    if (seenHandles.has(defaultHandle)) throw new Error(`@${defaultHandle} is a duplicate. Give each agent its own handle.`);
    seenHandles.add(defaultHandle);

    let key = String(r.key || defaultHandle.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase())).replace(/[^a-zA-Z0-9_]/g, '').slice(0, 32);
    if (!key || !/^[a-zA-Z]/.test(key)) key = `role${idx + 1}`;
    while (seenKeys.has(key)) key = `${key}${idx + 1}`.slice(0, 32);
    seenKeys.add(key);

    const roleHint = String(r.roleHint || '').trim().slice(0, 120);
    const tier = r.tier === 'coder' || r.tier === 'coding' ? 'coder' : 'reasoning';
    const approvalRaw = String(r.approvalMode || (tier === 'reasoning' ? 'read-only' : 'auto_safe')).trim();
    if (!VALID_CUSTOM_APPROVALS.has(approvalRaw)) {
      throw new Error(`${label} has invalid permissions ('${approvalRaw}'). Timed full auto cannot be saved in a workflow.`);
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

    const chosenModel = r.preferredModel ?? r.model;
    const preferredModel = String(chosenModel ?? '').trim().slice(0, 80);
    assertNoSecretText(`model of '${label}'`, preferredModel);

    const promptTemplate = String(r.promptTemplate ?? r.systemPrompt ?? '').trim();
    if (promptTemplate.length < 20) {
      throw new Error(`Write at least 20 characters of instructions for ${label}`);
    }
    if (promptTemplate.length > 4000) throw new Error(`The instructions for ${label} are longer than 4000 characters`);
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
      // An empty string is a choice too: "use the tool's default".
      ...(chosenModel === undefined || chosenModel === null ? {} : { preferredModel }),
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
    flowSteps = ['You', `${roles.map((r) => r.defaultHandle).join(' + ')} (blind)`, 'You compare'];
  } else if (pattern === 'parallel-worktree' && roles.length >= 3) {
    flowSteps = ['You', roles[0].defaultHandle, roles.slice(1).map((r) => r.defaultHandle).join(' + '), roles[0].defaultHandle, 'You'];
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
 * Check a team for the mistakes that cost the most: agents that can overwrite each
 * other's files, an agent nobody hands over to, no rule for when to stop, a reviewer
 * that edits. `fixId` names the change the dialog can make for you, `roles` the
 * agents it applies to.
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
  const textOf = (r) => String(r.promptTemplate ?? r.systemPrompt ?? '');
  const nameOf = (r) => r.label || r.defaultHandle || r.id || r.key;
  const names = (list) => list.map(nameOf).join(', ');
  const keys = (list) => list.map((r) => String(r.key || ''));

  if (roles.length < 2) {
    add({
      id: 'too-few-roles',
      severity: 'error',
      title: 'Add at least 2 agents',
      detail: 'A workflow needs 2 to 4 agents. To run just one, open Agents.',
    }, 40);
  } else if (roles.length > 4) {
    add({
      id: 'role-count-bloat',
      severity: 'warn',
      title: `${roles.length} agents is a lot for one workflow`,
      detail: '2 to 4 agents finish faster and use fewer tokens.',
    }, 15);
  }

  const writers = roles.filter((r) => WRITE_MODES.has(r.approvalMode));
  const sharing = writers.filter((r) => !r.worktree);
  // Agents that take turns belong in one folder: with a worktree each, the next one would not see the change.
  const sameTime = pattern === 'parallel-worktree' || spec?.category === 'parallel' || spec?.entryRoles?.length > 1;
  if (!blindKickoff && sameTime && writers.length >= 2 && sharing.length > 0) {
    add({
      id: 'multi-writer-collision',
      severity: 'error',
      title: `${writers.length} agents can edit the same files at once`,
      detail: 'They could overwrite each other. Give each its own git worktree, or let only one edit.',
      fixId: 'isolate-worktrees',
      fixLabel: 'Use worktrees',
      roles: keys(sharing),
    }, 30);
  }

  if (blindKickoff && writers.length > 0) {
    add({
      id: 'blind-council-writes',
      severity: 'error',
      title: 'Agents in a blind round should be read-only',
      detail: 'They work at the same time without seeing each other, so their edits could clash.',
      fixId: 'make-council-readonly',
      fixLabel: 'Make read-only',
      roles: keys(writers),
    }, 25);
  }

  const editingReviewers = writers.filter(isReviewRole);
  if (!blindKickoff && editingReviewers.length > 0) {
    add({
      id: 'reviewer-has-write',
      severity: 'warn',
      title: `${names(editingReviewers)} can edit files`,
      detail: 'An agent that plans or reviews should leave the edits to the others.',
      fixId: 'readonly-reviewers',
      fixLabel: 'Make read-only',
      roles: keys(editingReviewers),
    }, 12);
  }

  if (!blindKickoff && roles.length >= 2) {
    // The first agent (or the given entry roles) gets the task from you. Every other one waits for a mention.
    const starts = new Set(Array.isArray(spec?.entryRoles) && spec.entryRoles.length ? spec.entryRoles : [roles[0].key]);
    const calls = (from, to) => {
      const text = textOf(from);
      const handle = String(to.defaultHandle || to.id || '').toLowerCase();
      return Boolean((to.key && text.includes(`{{${to.key}}}`)) || (handle && text.toLowerCase().includes(`@${handle}`)));
    };
    const waiting = roles.filter((r) => !starts.has(r.key) && !roles.some((other) => other !== r && calls(other, r)));
    const canStop = roles.some((r) => /\b(human|user|sign[- ]?off|approved|report.*back|stop|final summary)\b/i.test(textOf(r)));
    if (waiting.length || !canStop) {
      add({
        id: 'missing-handoff-exit',
        severity: 'warn',
        title: waiting.length ? `Nobody hands over to ${names(waiting)}` : 'No agent is told when to stop',
        detail: 'Tell each agent who to @mention when it is done, and the last one to stop and report to you.',
        fixId: 'add-handoff-rules',
        fixLabel: 'Add the missing lines',
      }, 15);
    }
  }

  const short = roles.filter((r) => textOf(r).trim().length < 40);
  if (short.length > 0) {
    add({
      id: 'weak-instructions',
      severity: 'warn',
      title: `Short instructions for ${names(short)}`,
      detail: 'Say what the agent should do, what it may change and who comes next.',
    }, 15);
  }

  const installedCli = (Array.isArray(providers) ? providers : []).filter((p) => p.command && p.detected?.found);
  const chosenProviders = roles.map((r) => r.provider || r.preferredProvider || '').filter(Boolean);
  const chosenModels = roles.map((r) => `${r.provider || r.preferredProvider || ''}:${r.model || r.preferredModel || ''}`).filter((x) => x !== ':');
  if (installedCli.length >= 2 && chosenProviders.length >= 2 && new Set(chosenModels).size === 1) {
    add({
      id: 'single-model-echo',
      severity: 'tip',
      title: 'Every agent uses the same model',
      detail: 'Different models catch different mistakes.',
      fixId: 'diversify-models',
      fixLabel: 'Mix models',
    }, 8);
  }

  if (!checks.length) {
    checks.push({ id: 'all-good', severity: 'ok', title: 'Nothing to fix', detail: 'Every agent knows its job and who comes next.' });
  }

  const hasError = checks.some((c) => c.severity === 'error');
  const level = hasError || score < 60 ? 'risky' : score < 85 ? 'needs_tweaks' : 'strong';
  const summary = level === 'strong'
    ? 'Ready to use'
    : level === 'needs_tweaks'
      ? 'Works, with suggestions'
      : 'Fix the problems first';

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
 * Pick a provider and model for each role from the CLIs installed on this computer.
 * With two or more installed, roles get different ones, so a review is done by
 * another model than the one that wrote the code.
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

    const model = r.preferredModel !== undefined && (!r.preferredProvider || r.preferredProvider === chosenId)
      ? r.preferredModel
      : pickModelForProvider(p, r);
    const approvalMode = pickApprovalMode(p, r.approvalMode);
    const effort = pickEffort(p, r.effort);
    const suggestedHandle = resolveFreeHandle(r.defaultHandle);

    let reason;
    if (r.preferredProvider && r.preferredProvider === chosenId) {
      reason = `Saved with this workflow: ${p.label}${model ? ` (${model})` : ''}${isInstalled ? '' : ', not installed here'}`;
    } else if (isDiverse) {
      reason = `${p.label} is installed, and a different provider catches other mistakes`;
    } else if (isInstalled) {
      reason = `${p.label} is installed`;
    } else {
      reason = `${p.label} is recommended but not installed here. Install it or choose another.`;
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
