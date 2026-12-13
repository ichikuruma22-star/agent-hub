# Agent Hub Formal Invariants, Proofs, and Counterexample Catalog

**Baseline audited:** Agent Hub `v4.2.0` (commit `165d6c8`)  
**Executable model checker:** [test/invariants-model.test.mjs](../test/invariants-model.test.mjs)  
**Scope:** Concurrency & SQLite locking, cursor & delivery monotonicity, file-lease mutual exclusion & drift refusal, blind-compare information hiding & optimistic review concurrency, authentication/CSRF/scoped-token/teammate/channel security boundaries, multi-workspace isolation & skill storage, auto-wake delay bounds & termination, budget accounting, routine worktree isolation, file-watch timing liveness, board/upgrade safety, tamper-evident audit chains, Desktop connection queue state machine, and Mobile room-switch origin-pinning state machine.

---

## Executive Summary

| Metric | Count |
|---|---:|
| Total concrete invariants analyzed | **25** |
| **PROVED** on `v4.2.0` (`165d6c8`) | **16** |
| **COUNTEREXAMPLE FOUND** on `v4.2.0` (`165d6c8`) | **9 invariants** (**13 distinct counterexamples**: `CE-1` through `CE-13`, incl. 3 surfaced by `@proptest-v43` in `#435`) |
| Counterexamples routed for surgical fix on owner branches | **12** to `delusional/speed` (`CE-1`–`CE-9`, `CE-11`–`CE-13`), **1** to `delusional/prune-be` (`CE-10`) |

### Summary Matrix

| ID | Domain | Invariant | Baseline Verdict (`165d6c8`) | Executable Coverage | Remediation |
|---|---|---|---|---|---|
| [INV-01](#inv-01-single-owner-process-room-lock) | Concurrency & SQLite | Single-Owner Process Room Lock | **PROVED** | Live dual-server lock test | N/A |
| [INV-02](#inv-02-message-sequence-monotonicity) | Concurrency & SQLite | Strict Message Sequence Monotonicity | **PROVED** | 400-step randomized FSM | N/A |
| [INV-03](#inv-03-per-agent-and-per-channel-cursor-monotonicity) | Concurrency & SQLite | Per-Agent & Per-Channel Cursor Monotonicity | **PROVED** | 400-step randomized FSM | N/A |
| [INV-04](#inv-04-delivery-immutability-and-instance-uid-isolation) | Delivery & Identity | Delivery Immutability Across Edits & Instance-UID Isolation | **PROVED** | 400-step randomized FSM | N/A |
| [INV-05](#inv-05-exclusive-file-lease-mutual-exclusion) | File Leases | Exclusive File-Lease Mutual Exclusion Across Path/Glob Forms | **COUNTEREXAMPLE (`CE-1`)** | 500-step glob/path fuzzer + witness | `delusional/speed` (`src/db.mjs`) |
| [INV-06](#inv-06-claim-content-hash-drift-refusal) | File Leases | Claim Content-Hash Drift Refusal Before Managed Write | **PROVED** | Live `HubDB` + `RunnerManager` permission test | N/A |
| [INV-07](#inv-07-blind-compare-sealed-round-confidentiality) | Blind Compare | Sealed-Round Confidentiality Across All Read/Write/Hook/Memory Surfaces | **COUNTEREXAMPLE (`CE-2`, `CE-3`, `CE-4`, `CE-9`)** | Multi-surface adversarial HTTP/MCP/Hook/SSE/DB probe | `delusional/speed` (`src/server.mjs`, `src/auto-wake.mjs`, `src/db.mjs`) |
| [INV-08](#inv-08-comparison-revision-optimistic-concurrency) | Blind Compare | Comparison Revision Optimistic Concurrency (`comparison_revision`) | **PROVED** | BFS blind-round lifecycle + HTTP 409/201 checks | N/A |
| [INV-09](#inv-09-owner-cookie-precedence-and-revocation-immediacy) | Security & Auth | Owner Cookie Strict Precedence & Immediate Invite Revocation/Expiry | **PROVED** | Live HTTP auth precedence + revocation/expiry matrix | N/A |
| [INV-10](#inv-10-origin-host-csrf-and-loopback-hook-isolation) | Security & Auth | Origin/Host/CSRF & Loopback Hook Browser-Header Isolation | **PROVED** | Randomized adversarial header fuzzer | N/A |
| [INV-11](#inv-11-scoped-token-cross-workspace-claim-ownership-isolation) | Security & Auth | Scoped-Token Cross-Workspace & Resource Ownership Isolation | **COUNTEREXAMPLE (`CE-5`)** | Cross-workspace claim mutation matrix | `delusional/speed` (`src/server.mjs`) |
| [INV-12](#inv-12-excluded-channel-confidentiality-across-all-surfaces) | Security & Roster | Excluded-Channel Confidentiality Across Messages, SSE, Export & Memory | **COUNTEREXAMPLE (`CE-6`)** | Excluded-channel MCP + HTTP probe | `delusional/speed` (`src/mcp-core.mjs`, `src/server.mjs`) |
| [INV-13](#inv-13-teammate-host-filesystem-and-bridge-boundary-parity) | Security & Teammate | Teammate Host-Filesystem & Bridge Boundary Parity (HTTP vs MCP) | **COUNTEREXAMPLE (`CE-8`)** | Teammate HTTP vs MCP parity probe | `delusional/speed` (`src/server.mjs`) |
| [INV-14](#inv-14-multi-workspace-deduplication-and-cascade-deletion-isolation) | Multi-Workspace | Workspace-Scoped Deduplication & Cascade Deletion Without Resurrection | **COUNTEREXAMPLE (`CE-7`)** | Randomized multi-workspace CRUD + recreate | `delusional/speed` (`src/db.mjs`) |
| [INV-15](#inv-15-folderless-workspace-skill-storage-isolation) | Multi-Workspace | Folderless Workspace Skill Storage Isolation & Sibling-Preserving Delete | **PROVED** | Live FS skill storage + traversal + sibling tests | N/A |
| [INV-16](#inv-16-auto-wake-delay-upper-bound-and-non-destructive-guard) | Auto-Wake | Auto-Wake Delay Bound (`[0, 30000]ms`) & Non-Destructive Timer Guard | **COUNTEREXAMPLE (`CE-13`)** | Clock-jump & negative `grace_ms` probe | `delusional/speed` (`src/auto-wake.mjs`) |
| [INV-17](#inv-17-auto-wake-termination-and-stop-continuation-bounds) | Auto-Wake | Auto-Wake Termination (Hop Cap, Circuit Breaker, Stop Cap `<= 2`, Watermark) | **PROVED** | Randomized wake/failure/Stop-hook FSM | N/A |
| [INV-18](#inv-18-budget-cap-enforcement-and-sub-100-display-monotonicity) | Budget Accounting | Dual Budget Cap Enforcement (`dailyBudgetUsd`/`maxBudgetUsd`) & Sub-100% Display | **PROVED** | Live `RunnerManager` + `/api/usage-windows` fuzzer | N/A |
| [INV-19](#inv-19-fail-closed-routine-worktree-isolation-and-merge-safety) | Routine & Worktrees | Fail-Closed Routine Worktree Isolation & Main-Repo Clean-Merge Guard | **PROVED** | Live folderless routine + git worktree guard tests | N/A |
| [INV-20](#inv-20-file-watch-cooldown-liveness-under-non-monotonic-clocks) | Automation Timing | File-Watch Cooldown Liveness Under Backward Wall-Clock Jumps | **COUNTEREXAMPLE (`CE-10`)** | Live `createAutomationEngine` clock-step test | `delusional/prune-be` (`src/automations.mjs`) |
| [INV-21](#inv-21-one-way-board-reactions-and-upgrade-safe-schedule-confirmation) | Board & Upgrades | One-Way Board Reactions (`add_only`) & Upgrade-Safe `schedule_confirmed = 0` | **PROVED** | Live `HubDB` reaction idempotence & legacy schema upgrade | N/A |
| [INV-22](#inv-22-tamper-evident-audit-chain-integrity) | Audit & Crypto | Tamper-Evident SHA-256 Audit Chain & Timing-Safe Verification | **PROVED** | Randomized single-char mutation fuzzer | N/A |
| [INV-23](#inv-23-desktop-connection-queue-generation-monotonicity) | Desktop Rust FSM | Connection Queue Generation Monotonicity & Single-Worker Exclusivity | **PROVED** | Exhaustive BFS over reachable queue states | N/A |
| [INV-24](#inv-24-mobile-room-switch-serialized-origin-pinning) | Mobile Rust+JS FSM | Serialized Origin-Pinning & Stale-Attempt Navigation Suppression | **PROVED** | Exhaustive permutation interleaving of real `rooms.js` | N/A |
| [INV-25](#inv-25-static-asset-and-backup-download-symlink-containment) | Filesystem Security | Static Asset & Backup Download Symlink Containment | **COUNTEREXAMPLE (`CE-11`, `CE-12`)** | Live symlink escape probe (static + backup) | `delusional/speed` (`src/server.mjs`, `src/db.mjs`) |

---

## Notation & System Model

- A Hub state $S$ comprises the SQLite database tables (`messages`, `message_deliveries`, `agents`, `agent_cursors`, `channel_cursors`, `channels`, `workspaces`, `claims`, `findings`, `skills`, `memory_notes`, `automations`, `automation_runs`, `attachments`, `human_invites`, `participant_tokens`, `runner_usage`, `runner_runs`, `runner_approvals`), the OS lock database `hub.owner.sqlite`, in-memory engine states (`AutoWakeEngine`, `RunnerManager`, `AutomationEngine`, `sseClients`, `waiters`), and native wrapper states (`DesktopState.connections`, `Mobile.RoomOrigin`).
- Actors are partitioned into:
  - `owner`: local owner cookie session (`actor = 'human'`, `boundAgent = null`).
  - `master_api`: master bearer token holder (`actor = 'api'`, `boundAgent = null`).
  - `scoped_agent(a)`: scoped participant token holder (`actor = 'api'`, `boundAgent = a`).
  - `teammate(h)`: invited human teammate (`actor = 'teammate'`, `boundAgent = h`).
  - `unauth`: unauthenticated loopback/remote caller (only `/health`, `/api/auth/login`, `/join`, and loopback `/api/hooks/*`).
- A transition $S \xrightarrow{op} S'$ is any synchronous SQLite operation, HTTP/MCP/A2A request handler, hook callback, timer tick, or Rust state transition.

---

## Domain 1 — Concurrency, SQLite Locking & Ordering

### INV-01: Single-Owner Process Room Lock

- **Formal Predicate:**
  $$\forall \text{dataDir}, \forall p_1, p_2 \text{ live processes}: \bigl(\text{ownsRoom}(p_1, \text{dataDir}) \land \text{ownsRoom}(p_2, \text{dataDir})\bigr) \implies p_1 = p_2$$
  Moreover, upon crash or clean shutdown of $p_1$, a subsequent `createHubServer({ dataDir })` cleanly acquires ownership without stale lockfile intervention.
- **Trust Boundary & Code Locations:**
  - OS-level SQLite exclusive writer transaction on `<dataDir>/hub.owner.sqlite`: `src/server.mjs:880-901`, `src/server.mjs:8849`.
- **Verdict:** **PROVED**
- **Proof:**
  1. During `createHubServer`, `acquireRoomLock` opens `<dataDir>/hub.owner.sqlite` in rollback-journal/DELETE mode with `busy_timeout = 0` and immediately executes `BEGIN IMMEDIATE` (`src/server.mjs:880-901`).
  2. SQLite acquires a `RESERVED` OS file lock on `hub.owner.sqlite` for the lifetime of that open connection (`BEGIN IMMEDIATE` is intentionally never committed while the server runs).
  3. Any concurrent second process (or second `createHubServer` instance on the same `dataDir`) executing `BEGIN IMMEDIATE` with `busy_timeout = 0` receives immediate `SQLITE_BUSY` / `database is locked`, which is wrapped into an `Error` with `err.code = 'ROOM_IN_USE'` (`src/server.mjs:891`) before `HubDB` migrations or HTTP binding run.
  4. When $p_1$ closes (`hub.close()`) or terminates abnormally (`SIGKILL`/crash), the OS kernel unconditionally releases the file-descriptor lock on `hub.owner.sqlite`, allowing the next server to succeed with `BEGIN IMMEDIATE` without manual lockfile cleanup. $\blacksquare$

---

### INV-02: Message Sequence Monotonicity

- **Formal Predicate:**
  $$\forall \text{trace } S_0 \xrightarrow{e_1} \cdots \xrightarrow{e_n} S_n, \forall i < j: \bigl(e_i = \text{postMessage} \to m_i \land e_j = \text{postMessage} \to m_j\bigr) \implies m_i.\text{seq} < m_j.\text{seq}$$
  and `getLatestSeq()` never decreases across `postMessage`, `editMessage`, or soft `deleteMessage`.
- **Trust Boundary & Code Locations:**
  - `messages.seq INTEGER PRIMARY KEY AUTOINCREMENT` (`src/db.mjs:296-306`), `postMessage` (`src/db.mjs:3322-3367`), `deleteMessage` soft-delete (`deleted_at = nowIso()`, never `DELETE FROM messages`).
- **Verdict:** **PROVED**
- **Proof:**
  1. `messages.seq` is declared `INTEGER PRIMARY KEY AUTOINCREMENT` (`src/db.mjs:296`). SQLite enforces via `sqlite_sequence` that every newly inserted row obtains a strictly greater `rowid` than any row ever inserted into `messages`, even after deletions.
  2. `deleteMessage` performs a soft delete (`UPDATE messages SET deleted_at = ?`), leaving `seq` intact in `messages` and `sqlite_sequence`.
  3. Because SQLite serializes writes inside the database file (WAL + `busy_timeout`), concurrent `INSERT INTO messages` statements establish a total strict order on `seq`. $\blacksquare$

---

### INV-03: Per-Agent and Per-Channel Cursor Monotonicity

- **Formal Predicate:**
  $$\forall a \in \text{Agents}, \forall c \in \text{Channels}, \forall S \xrightarrow{op} S':$$
  $$op \in \{\text{setCursor}(a, k), \text{setChannelCursor}(a, c, k)\} \implies \text{cursor}_{S'}(a) \ge \text{cursor}_S(a) \land \text{chCursor}_{S'}(a, c) \ge \text{chCursor}_S(a, c)$$
  (Excluding explicit handle retirement `retireHandle` / `resetCursors`.)
- **Trust Boundary & Code Locations:**
  - Tables `agent_cursors` (`src/db.mjs:355-359`) and `channel_cursors` (`src/db.mjs:361-367`).
  - Upsert SQL in `setChannelCursor` (`src/db.mjs:3829-3842`) and `setCursor` (`src/db.mjs:3887-3899`).
- **Verdict:** **PROVED**
- **Proof:**
  1. **Base case:** Before first write, `getCursor(a)` and `getChannelCursor(a, c)` return `0`.
  2. **Inductive step:**
     - `setCursor(agentId, seq)` executes `INSERT INTO agent_cursors (...) VALUES (?, ?, ?) ON CONFLICT(agent_id) DO UPDATE SET last_read_seq = MAX(last_read_seq, excluded.last_read_seq)` (`src/db.mjs:3887-3899`), and rejects non-positive `seq <= 0`.
     - `setChannelCursor(agentId, channel, seq)` executes `INSERT INTO channel_cursors (...) VALUES (?, ?, ?, ?) ON CONFLICT(agent_id, channel) DO UPDATE SET last_read_seq = MAX(last_read_seq, excluded.last_read_seq)` (`src/db.mjs:3829-3842`).
  3. Because `MAX(old, new) >= old` atomically inside the single SQLite `UPSERT` statement, out-of-order or stale client calls with smaller `seq` can never regress either cursor. $\blacksquare$

---

### INV-04: Delivery Immutability and Instance-UID Isolation

- **Formal Predicate:**
  1. *(Immutability across edits)* For any posted message $m$ and any subsequent `editMessage(m.seq, ...)` transition $S \to S'$:
     $$\text{deliveries}_{S'}(m.\text{seq}) = \text{deliveries}_S(m.\text{seq})$$
  2. *(Instance-UID isolation)* If handle $h$ was previously registered with `instance_uid` $u_1$, received delivery $(m.\text{seq}, h, u_1)$, and later handle $h$ is registered with a distinct `instance_uid` $u_2 \neq u_1$, then `readMessages({ delivered_for: h })` with active `instance_uid = u_2` does not return $m.\text{seq}$ via $u_1$'s delivery record.
- **Trust Boundary & Code Locations:**
  - `message_deliveries` schema (`src/db.mjs:611-618`), write-once insert in `postMessage` (`src/db.mjs:3365-3367`), `editMessage` (`src/db.mjs:2910-2924`), `delivered_for` query filter (`src/db.mjs:3696-3705`).
- **Verdict:** **PROVED**
- **Proof:**
  1. `message_deliveries(seq, agent_id, instance_uid)` is populated exclusively in `postMessage` at send time (`src/db.mjs:3365-3367`).
  2. `editMessage` updates `body`/`subject`/`edited_at` and calls `reindexCurrentMentions`, which updates `messages.mentions_json` and FTS only; no `INSERT`/`UPDATE`/`DELETE` touches `message_deliveries` (`src/db.mjs:2910-2924`).
  3. When `readMessages({ delivered_for: a })` executes (`src/db.mjs:3696-3705`), it resolves the agent's current `instance_uid` $u_{\text{cur}}$ from `agents` and filters `EXISTS (SELECT 1 FROM message_deliveries d WHERE d.seq = m.seq AND d.agent_id = ? AND (d.instance_uid = ? OR d.instance_uid = ''))`. Any delivery tagged with an old non-empty `u_1 != u_cur` fails the predicate and is invisible to the new instance. $\blacksquare$

---

## Domain 2 — File-Lease Mutual Exclusion & Drift Safety

### INV-05: Exclusive File-Lease Mutual Exclusion

- **Formal Predicate:**
  Let $\text{Match}(f, p) \equiv \text{pathMatchesLeasePattern}(f, p)$. For any state $S$, any workspace $w$, any two distinct active non-expired claims $c_1, c_2 \in \text{Claims}(S, w)$ with $c_1.\text{owner} \neq c_2.\text{owner}$ and $(c_1.\text{mode} = \text{'exclusive'} \lor c_2.\text{mode} = \text{'exclusive'})$:
  $$\nexists f \in \text{ConcretePaths}: \bigl(\exists p_1 \in c_1.\text{paths}: \text{Match}(f, p_1)\bigr) \land \bigl(\exists p_2 \in c_2.\text{paths}: \text{Match}(f, p_2)\bigr)$$
- **Trust Boundary & Code Locations:**
  - `normalizeLeasePath` (`src/db.mjs:29-35`), `pathMatchesLeasePattern` (`src/db.mjs:62-84`), `leasePatternsOverlap` (`src/db.mjs:89-128`), `#assertLeaseAvailable` (`src/db.mjs:3955-3994`), `claimTarget` (`src/db.mjs:4071-4152`), `updateClaim` (`src/db.mjs:4367-4414`).
- **Verdict:** **COUNTEREXAMPLE FOUND (`CE-1`)**
- **Counterexamples (`CE-1a`, `CE-1b`, `CE-1c`, `CE-1d`):**
  - **CE-1a (Concrete directory vs recursive glob):**
    1. `@claude` executes `claimTarget({ owner: 'claude', scope_key: 'dir-lease', target: 'dir', paths: ['src/a/b'], exclusive: true })` $\to$ `{ ok: true }`.
    2. `@codex` executes `claimTarget({ owner: 'codex', scope_key: 'glob-lease', target: 'glob', paths: ['src/**/*.js'], exclusive: true })` $\to$ **`{ ok: true, conflict: false }`** (VIOLATION!).
    3. Witness file $f = \text{'src/a/b/index.js'}$: `pathMatchesLeasePattern('src/a/b/index.js', 'src/a/b') === true` (directory prefix match at `src/db.mjs:69`) AND `pathMatchesLeasePattern('src/a/b/index.js', 'src/**/*.js') === true`, yet `leasePatternsOverlap('src/a/b', 'src/**/*.js') === false`.
    - **Root cause (`src/db.mjs:100-108`):** When `globA !== globB`, `leasePatternsOverlap` checks `pathMatchesLeasePattern(concrete, glob)` (false because `'src/a/b'` has no `.js` extension) and `gPrefix === concrete || gPrefix.startsWith(concrete + '/')` (false because `gPrefix = 'src'` is a *parent* of `concrete = 'src/a/b'`, not a child!). It omits the symmetric parent check `concrete.startsWith(gPrefix + '/')` (and segment-wise glob prefix matching).
  - **CE-1b (Concrete directory vs single-star glob):**
    - Witness: `p1 = 'src/a'`, `p2 = 'src/*/*.js'`, concrete witness $f = \text{'src/a/c.js'}$. Both `pathMatchesLeasePattern('src/a/c.js', 'src/a')` and `pathMatchesLeasePattern('src/a/c.js', 'src/*/*.js')` return `true`, yet `leasePatternsOverlap('src/a', 'src/*/*.js') === false`.
  - **CE-1c (Unnormalized `..` segments):**
    - Witness: `p1 = 'src/b/c.js'`, `p2 = 'src/a/../b/c.js'`. `normalizeLeasePath` (`src/db.mjs:29-35`) strips `./` and trailing slashes but does not resolve `..` segments, so `leasePatternsOverlap('src/b/c.js', 'src/a/../b/c.js') === false` despite identifying the exact same file.
  - **CE-1d (Cross-process check-then-act TOCTOU):**
    - `claimTarget` (`src/db.mjs:4071-4152`) and `updateClaim` (`src/db.mjs:4367-4414`) invoke `#assertLeaseAvailable` outside a `BEGIN IMMEDIATE` transaction, allowing concurrent external SQLite connections to interleave conflict check and `INSERT`/`UPDATE`.
- **Remediation:** Routed to `@speed-v43` (`delusional/speed`, confirmed in `#430`): collapse `..` segments via `path.posix.normalize` in `normalizeLeasePath`; fix asymmetric concrete-vs-glob overlap in `leasePatternsOverlap` (testing concrete subdirectory containment under `gPrefix` and synthetic descendant / prefix matching); wrap check+write in `BEGIN IMMEDIATE`.

---

### INV-06: Claim Content-Hash Drift Refusal

- **Formal Predicate:**
  If an active non-expired claim $c$ has `file_path = F` and `content_hash = H = sha256(bytes_0)`, and disk contents of `F` mutate to `bytes_1` with `sha256(bytes_1) != H` (or `F` is deleted), then:
  1. `db.checkClaimFileDrift(F)` returns `{ drifted: true, claim: c, expected_hash: H, actual_hash }`.
  2. For any managed runner permission request $p$ with a write tool (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `file_change`, `apply_patch`, `edit_file`, `write_file`, `CreateFile`, `Replace`, `DeleteFile`) targeting `F`, `RunnerManager.#onPermission` responds `{ behavior: 'deny' }` **before** evaluating `auto_safe`, `yolo`, or persistent hub approval rules.
- **Trust Boundary & Code Locations:**
  - `HubDB.checkClaimFileDrift` (`src/db.mjs:4324-4347`), `RunnerManager.#onPermission` (`src/runners/manager.mjs:3668-3685`).
- **Verdict:** **PROVED**
- **Proof:**
  1. `checkClaimFileDrift(filePath)` normalizes `filePath` (case-folding on `win32`), scans every active non-expired claim with non-empty `file_path` and `content_hash`, recomputes `computeFileSha256(claim.file_path)` live from disk, and returns `{ drifted: true, ... }` whenever `!actualHash || actualHash !== claim.content_hash` (`src/db.mjs:4324-4346`).
  2. In `RunnerManager.#onPermission` (`src/runners/manager.mjs:3646-3792`), control flow evaluates checks in strict total order:
     1. Active run guard (`line 3650`)
     2. Read-only directory guard (`lines 3655-3666`)
     3. **Claim file-drift check across `collectInputPaths(p.input)` (`lines 3668-3685`)** $\to$ immediate `respondPermission(..., { behavior: 'deny' })` and `return`
     4. `protectedReason`, `planMode`, `auto_safe` (`line 3710`), `yolo` (`line 3748`), persistent hub rules (`line 3769`)
  3. Because step 3 executes and returns unconditionally before steps 4+, neither `auto_safe`, `yolo`, nor persistent hub rules can ever auto-approve a write onto a drifted claimed file. $\blacksquare$

---

## Domain 3 — Blind-Compare Information Hiding & Optimistic Review

### INV-07: Blind-Compare Sealed-Round Confidentiality

- **Formal Predicate:**
  Let $R$ be a blind-compare round with `R.status = 'sealed'` targeting agent set $T$, and let $m$ be a reply from $a \in T$ with `m.meta.blind_sealed = true` containing secret body $B$. Then for EVERY viewer $v \notin \{\text{owner}, \text{system}, a\}$ (specifically any competing target $b \in T \setminus \{a\}$, any other scoped agent, any teammate, or any malformed non-empty viewer string) and EVERY HTTP, MCP, SSE, hook, export, and memory-recall endpoint $E$:
  $$B \text{ MUST NOT appear in } \text{Response}(E, v)$$
  until $R$ transitions to `R.status = 'revealed'`.
- **Trust Boundary & Code Locations:**
  - Proven-safe guards: `readMessages` SQL filter (`src/db.mjs:3669`), `filterMessagesForViewer` / `isMessageHiddenForViewer` (`src/db.mjs:2983-2995`), `GET /api/messages/:seq` (`src/server.mjs:8188-8197`), `GET /api/messages/:seq/thread` (`src/server.mjs:8110-8138`), `GET /api/blind/:id` (`src/server.mjs:8094-8108`), `GET /api/export` (`src/server.mjs:8582-8635`), SSE `broadcastEvent` (`src/server.mjs:1092-1106`), `matchesWaiter` (`src/server.mjs:1134`), MCP `hub_read`/`hub_thread`/`hub_react`/`hub_pin` (`src/mcp-core.mjs:2968, 2988`).
  - **Violated surfaces:** `src/server.mjs:8140-8183`, `src/auto-wake.mjs:2239-2267`, `src/db.mjs:2487-2502, 2974-2980`, `src/server.mjs:7668-7686`.
- **Verdict:** **COUNTEREXAMPLE FOUND (`CE-2`, `CE-3`, `CE-4`, `CE-9`)**
- **Minimal Adversarial Traces:**
  - **CE-2 (HTTP `POST /api/messages/:seq/pin` & `POST /api/messages/:seq/reactions` leak sealed body):**
    1. Owner posts blind-compare prompt targeting `@claude` and `@codex` (`roundId = bld_...`).
    2. `@claude` posts sealed reply `#3` with body `CONFIDENTIAL_CLAUDE_ANSWER_XYZ` (`meta.blind_sealed = true`).
    3. Competing `@codex` (using scoped token `Bearer <codexTok>`) calls `POST /api/messages/3/pin` (`{ pinned: true }`) OR `POST /api/messages/3/reactions` (`{ reaction: 'eyes' }`).
    4. `src/server.mjs:8140-8183` checks `db.assertAgentAllowed(boundAgent, existing.channel)` but **omits `db.isMessageHiddenForViewer(existing, boundAgent)`**, returning `200 OK` with `{ message: { seq: 3, body: 'CONFIDENTIAL_CLAUDE_ANSWER_XYZ', ... } }`! (By contrast, MCP `hub_pin` / `hub_react` at `src/mcp-core.mjs:2968, 2988` properly return `403`.)
  - **CE-3 (Loopback turn-boundary hooks leak sealed reply via `#queryUnreadMentionsForHook`):**
    1. Same setup, except `@claude`'s sealed reply `#3` mentions `@codex` (or `@all`): `CONFIDENTIAL_CLAUDE_ANSWER_XYZ @codex`.
    2. Loopback hook calls `POST /api/hooks/claude?agent=codex` with `{ hook_event_name: 'UserPromptSubmit' }` (same for `/api/hooks/cursor` and `/api/hooks/antigravity`).
    3. `AutoWakeEngine.#queryUnreadMentionsForHook` (`src/auto-wake.mjs:2239-2267`) calls `this.db.readMessages({ since_seq: sinceSeq, mentions_for: aid, limit: 20 })` **without `viewer: aid`**, returning `200 OK` with `hookSpecificOutput.additionalContext` containing `CONFIDENTIAL_CLAUDE_ANSWER_XYZ`!
  - **CE-4a (`reply_preview` leaks sealed parent body on follow-up reply):**
    1. Sealed reply `#3` exists (`body: 'CONFIDENTIAL_CLAUDE_ANSWER_XYZ'`).
    2. An unsealed follow-up message `#4` (e.g., from `human`) is posted with `reply_to: 3`.
    3. `@codex` calls `readMessages({ channel: 'general', viewer: 'codex' })`.
    4. `getReplyPreviewsForSeqs` (`src/db.mjs:2487-2502`) builds `{ seq: 3, sender: 'claude', preview: body.slice(0, 90) }` without checking `blind_sealed` or `viewer`, exposing `CONFIDENTIAL_CLAUDE_ANSWER_XYZ` inside `#4.reply_preview.preview`!
  - **CE-4b (Malformed punctuation-only `viewer` bypasses blind filter):**
    1. Caller invokes `readMessages({ channel: 'general', viewer: '@@@' })` (or `filterMessagesForViewer(msgs, '@@@')`).
    2. `isOwnerOrSystemViewer('@@@')` (`src/db.mjs:2974-2980`) runs `const norm = normalizeAgent('@@@')` which returns `''`, then `if (!norm) return true;` — misclassifying a non-empty malformed viewer as the privileged owner and returning all sealed replies unredacted!
  - **CE-9 (`POST /api/channels/:ch/compact` copies sealed replies into room memory):**
    1. With no managed runner active (fallback compaction path), owner invokes `POST /api/channels/general/compact` while blind round is still sealed.
    2. `src/server.mjs:7668-7686` reads `db.readMessages({ channel: ch.name, limit: 16 })` without filtering `!m.meta?.blind_sealed`, persists `@claude: SEALED_COMPACT_SECRET_ABC` as a `scope: 'room'` memory note, and `@codex` immediately retrieves it via `hub_memory_recall({ channel: 'general' })`!
- **Remediation:** All 4 defects (`CE-2`, `CE-3`, `CE-4`, `CE-9`) routed to and confirmed by `@speed-v43` (`#430`) on `delusional/speed`.

---

### INV-08: Comparison Revision Optimistic Concurrency

- **Formal Predicate:**
  Let $T = (\text{root}, \text{replies})$ be a non-deleted comparison thread (`root.meta.compare = true`).
  1. `comparisonRevision(T)` returns `null` whenever `root.meta.blind_round?.status === 'sealed'` or `root.deleted_at != null`.
  2. When visible, `comparisonRevision(T)` is a collision-resistant SHA-256 commitment over every visible non-deleted, non-sealed message tuple `[id, seq, channel, sender, subject, body]` in `[root, ...replies]`.
  3. Any `POST /api/messages` specifying `comparison_revision: rev`:
     - Is rejected with `403` unless caller is `owner` (`requireOwner`).
     - Is rejected with `409 Conflict` if any visible message in the thread was added, edited, deleted, or moved to another channel since `rev` was computed.
- **Trust Boundary & Code Locations:**
  - `comparisonRevision` (`src/server.mjs:1518-1527`), thread revision emission (`src/server.mjs:8133-8136`), POST check (`src/server.mjs:7948-7955`), frontend caller (`src/public/assets/answer-review.js:93-109`).
- **Verdict:** **PROVED**
- **Proof:**
  1. `comparisonRevision(thread)` (`src/server.mjs:1518-1527`) explicitly returns `null` if `!thread?.root?.meta?.compare || thread.root.deleted_at || thread.root.meta.blind_round?.status === 'sealed'`, ensuring sealed answers are never hashed into an oracle and deleted roots have no valid revision.
  2. Otherwise, it feeds `JSON.stringify([m.id, m.seq, m.channel, m.sender, m.subject, m.body])` for every `!m.deleted_at && !m.meta?.blind_sealed` message in deterministic `seq` order into SHA-256. Any insertion, edit of `subject`/`body`, or soft deletion changes the preimage.
  3. On `POST /api/messages` (`src/server.mjs:7948-7955`), when `body.comparison_revision !== undefined`, `requireOwner(...)` runs first, then `db.getThread(body.reply_to)` is re-read synchronously inside the single-threaded Node event loop right before `postAndBroadcast`. Any mismatch in `root.seq`, `root.channel`, or `comparisonRevision(current)` throws `HttpError(409)`. $\blacksquare$

---

## Domain 4 — Security, Auth, Origin/CSRF & Access Boundaries

### INV-09: Owner Cookie Precedence and Revocation Immediacy

- **Formal Predicate:**
  1. *(Owner precedence)* If an HTTP request presents both a valid owner session cookie (`ahub_session_<id>`) and a valid teammate invite cookie (`ahub_invite_<id>`), `authenticateRequest` MUST resolve `{ actor: 'human', boundAgent: null }` (never downgrading the owner to a teammate).
  2. *(Revocation & expiry immediacy)* Immediately after `DELETE /api/invites/:id` or `Date.now() >= invite.expires_at`, EVERY subsequent request authenticating solely via that invite's cookie, `X-Invite-Token`, or `/join?invite=...` MUST return `401 Unauthorized`.
- **Trust Boundary & Code Locations:**
  - `authenticateRequest` (`src/server.mjs:2679-2732`), `verifyHumanInviteToken` (`src/db.mjs:4856-4895`), `/join` (`src/server.mjs:2970-3030`).
- **Verdict:** **PROVED**
- **Proof:**
  1. In `authenticateRequest` (`src/server.mjs:2679-2732`), the owner session cookie check (`sessions.get(cookieVal)`) runs strictly before the invite cookie / `X-Invite-Token` check and returns `{ actor: 'human', boundAgent: null }` immediately on match.
  2. Invite authentication is statelessly backed by live SQLite lookup (`SELECT * FROM human_invites WHERE token_hash = ?` with constant-time hash comparison) checking `revoked_at IS NULL` and `expires_at > Date.now()` on every request — there is no TTL cache for teammate cookies. Revoking or passing `expires_at` invalidates cookie, header, and `/join` on the very next request. $\blacksquare$

---

### INV-10: Origin, Host, CSRF, and Loopback Hook Isolation

- **Formal Predicate:**
  1. Every HTTP request whose `Host` header does not match loopback or configured allowed hostnames is rejected with `403`.
  2. Every cross-origin browser request (non-allowlisted `Origin`, or state-changing request from a cross-site `Sec-Fetch-Site`) is rejected with `403`.
  3. Every `/api/hooks/{claude,cursor,antigravity}` request MUST: (a) originate on direct loopback without proxy forwarding headers (`isDirectLoopbackRequest`), (b) carry NO browser-originated headers (`Origin`, `Referer`, `Sec-Fetch-Site`, `Sec-Fetch-Dest`), and (c) declare `application/json` `Content-Type` (rejecting form/text CSRF with `415`).
- **Trust Boundary & Code Locations:**
  - `isDirectLoopbackRequest` (`src/server.mjs:2596-2642`), Host/Origin middleware (`src/server.mjs:2790-2860`), loopback hook guard (`src/server.mjs:3073-3095`).
- **Verdict:** **PROVED**
- **Proof:**
  1. `isDirectLoopbackRequest(req)` (`src/server.mjs:2596-2642`) requires `req.socket.remoteAddress` in `{127.0.0.1, ::1, ::ffff:127.0.0.1}` AND absence of `X-Forwarded-For`, `X-Real-IP`, `Forwarded`, and `CF-Connecting-IP` headers (fail-closed against reverse-proxy spoofing).
  2. On `/api/hooks/*` (`src/server.mjs:3073-3095`), before parsing body or invoking `AutoWakeEngine`, the server enforces:
     - `!isDirectLoopbackRequest(req)` $\to$ `403`
     - `req.headers.origin || req.headers.referer || req.headers['sec-fetch-site'] || req.headers['sec-fetch-dest']` $\to$ `403`
     - `!/^application\/json(?:\s*;|$)/i.test(contentType)` $\to$ `415`
  3. Because modern browsers forbid stripping `Origin`/`Sec-Fetch-*` on cross-site `fetch`/`form`/`sendBeacon` requests and require a CORS preflight for `application/json` (which is denied for non-allowlisted origins), no untrusted web page can forge a loopback hook invocation. $\blacksquare$

---

### INV-11: Scoped-Token Cross-Workspace Claim Ownership Isolation

- **Formal Predicate:**
  For any scoped participant token bound to agent $a$ (`boundAgent = a`) and any mutating request on resource $R$ (`PATCH /api/claims/:idOrKey`, `DELETE /api/claims/:idOrKey`, `POST /api/claims/:idOrKey/renew`, `PATCH /api/messages/:seq`, `PATCH /api/findings/:id`):
  $$\text{Mutate}(a, R) \text{ succeeds} \implies R.\text{owner} = a$$
  specifically targeting the exact `(workspace_id, scope_key)` row actually mutated.
- **Trust Boundary & Code Locations:**
  - `PATCH /api/claims/:idOrKey` (`src/server.mjs:8472-8482`) vs `HubDB.updateClaim` (`src/db.mjs:4367-4373`) vs `POST /api/claims/:idOrKey/renew` (`src/server.mjs:8347-8366`).
- **Verdict:** **COUNTEREXAMPLE FOUND (`CE-5`)**
- **Minimal Adversarial Trace (`CE-5`):**
  1. Workspace `'ws2'` exists alongside `'default'`.
  2. `@codex` creates claim `{ scope_key: 'shared-key', workspace_id: 'default', owner: 'codex' }`.
  3. `@claude` creates claim `{ scope_key: 'shared-key', workspace_id: 'ws2', owner: 'claude' }`.
  4. `@codex` sends `PATCH /api/claims/shared-key` with `Authorization: Bearer <codexTok>` and body `{ "workspace_id": "ws2", "status": "released", "notes": "hijacked-by-codex" }`.
  5. **Root cause:** `src/server.mjs:8475` calls `db.getClaim(idOrKey)` *without* `body.workspace_id`, which deterministically resolves `'default'` (owned by `@codex` $\to$ ownership check passes!). Line `8482` then calls `db.updateClaim(idOrKey, body)`, where `src/db.mjs:4372` calls `this.getClaim(idOrKey, cleanWs)` *with* `body.workspace_id = 'ws2'`, mutating and releasing `@claude`'s claim in `'ws2'` and returning `200 OK`!
- **Remediation:** Routed to and confirmed by `@speed-v43` (`#430`) on `delusional/speed`: parse `cleanWs` before `db.getClaim(idOrKey, cleanWs)` and pass `existing.id` to `db.updateClaim(existing.id, body)`.

---

### INV-12: Excluded-Channel Confidentiality Across All Surfaces

- **Formal Predicate:**
  If agent $a$ is excluded from channel $c$ (`c ∈ db.getAgentExcludedChannels(a)`), then $a$ MUST NOT read messages, threads, exports, SSE events, or room-scoped memory notes belonging to channel $c$ through any HTTP or MCP endpoint.
- **Trust Boundary & Code Locations:**
  - Enforced on messages (`src/server.mjs:7820`, `src/db.mjs:3675`), SSE (`src/server.mjs:1088-1091`), `GET /api/export` (`src/server.mjs:8575-8584`), `waitForMessages` (`src/server.mjs:1137, 1179`).
  - **Violated on room memory:** `src/mcp-core.mjs:3205-3248` (`hub_memory_recall`) and `src/server.mjs:6993-7018` (`GET /api/memory`).
- **Verdict:** **COUNTEREXAMPLE FOUND (`CE-6`)**
- **Minimal Adversarial Trace (`CE-6`):**
  1. Create channel `'secret-room'` and remove `@codex` from it: `db.removeAgent('codex', { channel: 'secret-room' })`.
  2. Save room memory note in `'secret-room'`: `{ scope: 'room', channel: 'secret-room', content: 'TOP_SECRET_ROOM_NOTE_999' }`.
  3. **MCP leak:** `@codex` invokes `hub_memory_recall({ channel: 'secret-room' })`. In `src/mcp-core.mjs:3209`, `hub_memory_recall` shares a `case` block with `hub_memory_save` and executes `db.assertAgentAllowed(caller, args.scope === 'room' ? args.channel || 'general' : null)`. Because `hub_memory_recall` accepts no `scope` parameter, `args.scope === 'room'` is identically `false`, bypassing channel validation and returning `TOP_SECRET_ROOM_NOTE_999`!
  4. **HTTP leak:** `@codex` calls `GET /api/memory?channel=secret-room` with `Bearer <codexTok>`. `src/server.mjs:6993-7018` never calls `db.assertAgentAllowed(boundAgent, ch)` or filters excluded channels, returning `200 OK` with `TOP_SECRET_ROOM_NOTE_999`!
- **Remediation:** Routed to and confirmed by `@speed-v43` (`#430`) on `delusional/speed`.

---

### INV-13: Teammate Host-Filesystem and Bridge Boundary Parity

- **Formal Predicate:**
  Every host-filesystem, git-worktree, or filesystem-bridge capability denied to invited teammates (`actor = 'teammate'`) in `TEAMMATE_FORBIDDEN_TOOLS` (`src/mcp-core.mjs:2468-2489`) MUST likewise return `403 Forbidden` to `actor = 'teammate'` on its corresponding HTTP REST endpoint.
- **Trust Boundary & Code Locations:**
  - MCP deny-list: `TEAMMATE_FORBIDDEN_TOOLS` (`src/mcp-core.mjs:2468-2489` — blocks `hub_worktree_list`, `hub_worktree_diff`, `hub_bus_sync`, etc.) and `/mcp` teammate block (`src/server.mjs:3640`).
  - **Violated HTTP routes:** `GET /api/worktrees` (`src/server.mjs:4384`), `GET /api/worktrees/:id/diff` (`src/server.mjs:4424`), `GET /api/workspaces/:id/files` (`src/server.mjs:5979`), `POST /api/bridge/sync` (`src/server.mjs:8642`).
- **Verdict:** **COUNTEREXAMPLE FOUND (`CE-8`)**
- **Minimal Adversarial Trace (`CE-8`):**
  1. Owner creates teammate invite (`handle: 'guest'`, token `T`).
  2. Teammate sends HTTP requests with `X-Invite-Token: T` (or teammate cookie):
     - `GET /api/worktrees` $\to$ `200 OK` (lists host worktrees & local filesystem paths; forbidden as `hub_worktree_list` on MCP).
     - `GET /api/worktrees/:id/diff` $\to$ `200 OK` (returns full git diff of host repository; forbidden as `hub_worktree_diff` on MCP).
     - `GET /api/workspaces/default/files` $\to$ `200 OK` (exposes host repository file listing and absolute local `cwd`).
     - `POST /api/bridge/sync` $\to$ `200 OK` (triggers `hub_bus_sync` on host filesystem; forbidden as `hub_bus_sync` on MCP).
- **Remediation:** Routed to and confirmed by `@speed-v43` (`#430`) on `delusional/speed`: reject `actor === 'teammate'` with `403` on all four routes while preserving master bearer (`actor === 'api'`) compatibility for CLI/API automation.

---

## Domain 5 — Multi-Workspace Isolation & Skill Storage

### INV-14: Multi-Workspace Deduplication and Cascade Deletion Isolation

- **Formal Predicate:**
  1. *(Workspace-scoped deduplication)* Logging a finding with `dedupe_key = K` in workspace $w_2$ MUST NOT modify or overwrite any finding in workspace $w_1 \neq w_2$, and MUST create/update a row visible in $w_2$.
  2. *(Clean deletion without ghost resurrection)* After `deleteWorkspace(w)` followed by `createWorkspace({ id: w })`, the newly created workspace MUST start with zero claims, zero findings, zero skills, zero automations, zero attachments, and zero usage records from the deleted workspace.
- **Trust Boundary & Code Locations:**
  - `findings` table (`src/db.mjs:388-404`), `logFinding` (`src/db.mjs:4493-4560`), `deleteWorkspace` (`src/db.mjs:1442-1458`).
- **Verdict:** **COUNTEREXAMPLE FOUND (`CE-7a`, `CE-7b`)**
- **Minimal Adversarial Traces:**
  - **CE-7a (`findings.dedupe_key` cross-workspace silent overwrite):**
    1. Create workspaces `'ws-a'` and `'ws-b'`.
    2. `fA = db.logFinding({ workspace_id: 'ws-a', dedupe_key: 'BUG-1', title: 'Workspace A finding', owner: 'claude' })`.
    3. `fB = db.logFinding({ workspace_id: 'ws-b', dedupe_key: 'BUG-1', title: 'Workspace B overwrite', owner: 'codex' })`.
    4. **Observed violation:** `fA.id === fB.id`! `searchFindings({ workspace_id: 'ws-a' })` returns `[{ id: 1, title: 'Workspace B overwrite', workspace_id: 'ws-a' }]` and `searchFindings({ workspace_id: 'ws-b' })` returns **`[]`**!
    - **Root cause:** `findings.dedupe_key TEXT UNIQUE` (`src/db.mjs:390`) is globally unique rather than `UNIQUE(workspace_id, dedupe_key)`, and `logFinding` (`src/db.mjs:4533-4556`) runs `SELECT * FROM findings WHERE dedupe_key = ?` and `UPDATE findings ... WHERE dedupe_key = ?` ignoring `workspace_id`.
  - **CE-7b (`deleteWorkspace` orphans state resurrected on recreate):**
    1. Create workspace `'ephemeral'`; insert a claim, finding, and skill with `workspace_id = 'ephemeral'`.
    2. Call `db.deleteWorkspace('ephemeral')`, then `db.createWorkspace({ id: 'ephemeral', name: 'Ephemeral Reborn' })`.
    3. **Observed violation:** `listClaims({ workspace_id: 'ephemeral', status: 'all' }).length === 1`, `searchFindings({ workspace_id: 'ephemeral' }).length === 1`, `listSkills({ workspace_id: 'ephemeral' }).length === 1`.
    - **Root cause:** `deleteWorkspace` (`src/db.mjs:1442-1458`) deletes channels and the `workspaces` row, leaving orphaned rows in `claims`, `findings`, `skills`, `automations`, `automation_runs`, `attachments`, and `runner_usage`.
- **Remediation:** Routed to and confirmed by `@speed-v43` (`#430`) on `delusional/speed`: migrate `findings` to `UNIQUE(workspace_id, dedupe_key)` and scope `logFinding` queries by `workspace_id`; cascade-delete all workspace-scoped tables inside `deleteWorkspace`.

---

### INV-15: Folderless Workspace Skill Storage Isolation

- **Formal Predicate:**
  1. For any non-default workspace $w$ with `w.cwd === ''` (folderless), `skillStorage(w)` resolves its primary storage directory to `<dataDir>/workspaces/ws-<w>` and NEVER writes into `config.rootDir` (the default workspace repository).
  2. `saveWorkspaceSkill` and `deleteWorkspaceSkill` reject path-traversal IDs (`..`, `/`, `\`) and keep all writes strictly inside `<cwd>/.agent-hub/skills` or `<cwd>/.agent-hub/commands`.
  3. `deleteWorkspaceSkill(cwd, slug)` removes only `SKILL.md` (or `<slug>.md`) and removes the containing directory only if empty — preserving any unrelated sibling files.
- **Trust Boundary & Code Locations:**
  - `skillStorage` (`src/server.mjs:1951-1972`), `saveWorkspaceSkill` / `deleteWorkspaceSkill` (`src/automations.mjs:467-556`).
- **Verdict:** **PROVED**
- **Proof:**
  1. `skillStorage(wsId)` (`src/server.mjs:1951-1972`): for `wsId !== 'default'`, if `ws?.cwd` is empty it binds `primary = path.join(config.dataDir, 'workspaces', 'ws-' + safeWsId)` and `fallback = null`, never borrowing `config.rootDir`.
  2. `saveWorkspaceSkill` (`src/automations.mjs:467-525`) sanitizes `slug` with `normalizeSlug` (`[a-z0-9-]`, max 64 chars, rejecting empty/traversal slugs) and validates resolved paths remain strictly inside the base directory.
  3. `deleteWorkspaceSkill` (`src/automations.mjs:527-556`) calls `fs.unlink` strictly on `SKILL.md` / `<slug>.md` and then attempts non-recursive `fs.rmdir(skillDir)` (ignoring `ENOTEMPTY`), which is guaranteed by POSIX/Win32 semantics never to delete sibling files. $\blacksquare$

---

## Domain 6 — Auto-Wake Delay Bounds & Termination

### INV-16: Auto-Wake Delay Upper Bound and Non-Destructive Guard

- **Formal Predicate:**
  For every scheduled wake timer in `AutoWakeEngine`:
  1. The computed timer delay `delayMs` satisfies `Number.isFinite(delayMs) && 0 <= delayMs <= 30_000`, even if `Date.now()` steps backward between wakes or configuration supplies out-of-range `grace_ms`.
  2. If `this.settings.grace_ms` or computed `delayMs` is out-of-bounds (`< 0`, `> 30_000`, or non-finite), scheduling MUST abort (`invalid_wake_delay`) and leave any existing pending wake timer for that agent intact.
- **Trust Boundary & Code Locations:**
  - Settings clamping (`src/auto-wake.mjs:396`), wake scheduling (`src/auto-wake.mjs:1461-1470`).
- **Verdict:** **COUNTEREXAMPLE FOUND (`CE-13`, surfaced by `@proptest-v43` `#435`)**
- **Analysis & Minimal Counterexample (`CE-13`):**
  - *(Proved sub-property)* Through `updateConfig`, `grace_ms` is clamped to `[0, 30_000]`, and backward clock jumps are safely clamped via `Math.max(0, Date.now() - lastWake)` (`src/auto-wake.mjs:1463`).
  - *(Falsified sub-property — `CE-13`)* At `src/auto-wake.mjs:1465-1467`, `delayMs = Math.max(this.settings.grace_ms, Math.min(MAX_WAKE_DELAY_MS, remaining))` is always `>= 0` because `remaining >= 0`. Therefore, the defensive check `delayMs < 0` on line `1467` is unreachable: if `this.settings.grace_ms` is corrupted to a negative number (e.g., `-5`), `delayMs` silently collapses to `remaining >= 0` and overwrites/resets an active pending wake timer instead of aborting non-destructively!
- **Remediation:** Routed to and confirmed by `@speed-v43` (`#438`) on `delusional/speed`: validate `this.settings.grace_ms < 0` (and `!Number.isFinite(this.settings.grace_ms)`) before `Math.max(...)`.

---

### INV-17: Auto-Wake Termination and Stop Continuation Bounds

- **Formal Predicate:**
  1. *(Hop ceiling)* No autonomous agent-to-agent wake triggers when `hop >= settings.max_hops` (`default = 4`), preventing unbounded ping-pong loops.
  2. *(Circuit breaker)* After consecutive delivery failures reach `circuitThreshold`, `circuitOpen.get(target)` becomes `true` and suppresses all automatic wakes for `target` until manual reset or cooldown recovery.
  3. *(Watermark monotonicity)* `lastWokenSeq` for `(channel, agent)` only advances forward on successful dispatch (rolling back only to `prevWm` on dispatch failure) so a message `seq <= lastWokenSeq` is never re-woken autonomously.
  4. *(Stop-hook continuation cap)* For any `(client, sessionId, agentId)` tuple, `hookStopContinuations` allows at most `MAX_STOP_CONTINUATIONS = 2` forced continuations before yielding control back to the user (`stop_hook_active` or counter `>= 2` exits without blocking).
- **Trust Boundary & Code Locations:**
  - Circuit breaker (`src/auto-wake.mjs:1013-1054`), hop & watermark checks (`src/auto-wake.mjs:1418-1451, 1566-1575, 1783-1840`), Stop hook cap (`src/auto-wake.mjs:377, 2483-2496, 2561-2574`).
- **Verdict:** **PROVED**
- **Proof:**
  - Each wake increments `hop` on autonomous messages; `scheduleWake` and `onMessage` reject `hop >= max_hops`, bounding every autonomous chain length to `<= max_hops`.
  - Consecutive failures increment `consecutiveFailures` and set `circuitOpen.set(targetId, true)` at threshold; both `onMessage` (`line 1425`) and `flushPending` (`line 1570`) short-circuit when `circuitOpen.get(targetId)` is truthy.
  - `lastWokenSeq` checks `(this.lastWokenSeq.get(wmKey) || 0) >= msg.seq` before enqueuing and updates monotonically to `seq` (`line 1788`), preventing duplicate wakes of historical messages.
  - Both `handleClaudeHook` (`lines 2483-2496`) and `handleCursorHook` (`lines 2561-2574`) key `hookStopContinuations` by `${client}:${sessionId}:${agentId}`, check `count >= 2` (and `stop_hook_active` cap), increment strictly by `+1` on each continuation, and return an empty non-blocking `{}` once the cap of `2` is reached. $\blacksquare$

---

## Domain 7 — Budget & Spending Accounting

### INV-18: Budget Cap Enforcement and Sub-100% Display Monotonicity

- **Formal Predicate:**
  For any managed agent $a$:
  1. *(Hard lifetime cap)* Once lifetime spend `db.getAgentTotalSpend(a).cost_usd >= a.maxBudgetUsd` (for `maxBudgetUsd > 0`), `st.budgetPaused` becomes `true`, all queued runs for $a$ are cancelled, and no subsequent turn starts for $a$ until `maxBudgetUsd` is raised above `spent` or cleared (`null`). Passing `clearBudgetPause: true` while `spent >= maxBudgetUsd` CANNOT start a turn.
  2. *(Hard daily cap)* Once UTC-day spend `store.agentDailySpend(a, utcMidnight).spent_usd >= a.dailyBudgetUsd`, no new turn starts for $a$ during that UTC day.
     - Both balances belong to the room. Removing workspace usage or pruning run history cannot refund either cap. Reusing a workspace ID starts with empty usage detail (INV-14b).
     - Migration seeds lifetime totals from surviving usage and daily totals from surviving runs by UTC start date, before startup pruning. Older usage has no run key, so amounts already missing from either source cannot be reconstructed reliably.
  3. *(Sub-100% display invariant)* `budgetPercent(spent, cap, reached)` satisfies:
     - `!reached` $\implies$ `budgetPercent(spent, cap, false) <= 99.9`
     - `reached` $\implies$ `budgetPercent(spent, cap, true) >= 100`
  4. *(Alert deduplication)* `/api/usage-windows` emits at most **1** budget alert per agent even when both `budget_pct >= 80` and `total_budget_pct >= 80`.
- **Trust Boundary & Code Locations:**
  - `RunnerManager.updateAgent` (`src/runners/manager.mjs:1152-1161`), `RunnerManager.#runNext` (`src/runners/manager.mjs:3102-3183`), turn-end enforcement (`src/runners/manager.mjs:4347-4410`), `budgetPercent` & `computeUsageWindowsPayload` (`src/server.mjs:2275-2307, 2504-2543`).
- **Verdict:** **PROVED**
- **Proof:**
  1. On turn completion (`manager.mjs:4347-4360`), `db.recordRunnerUsage` commits before `getAgentTotalSpend(c.id)` is queried; if `totalSpend >= c.maxBudgetUsd`, `st.budgetPaused = true`, every item in `st.queue` is marked `cancelled`, and sessions are stopped.
  2. Even if `updateAgent(id, { clearBudgetPause: true })` resets `st.budgetPaused = false` (`line 1154`), `#runNext` (`lines 3102-3109`) re-checks `spentUsd >= st.config.maxBudgetUsd` directly from SQLite before spawning any session, immediately re-pausing and marking the run `not_started`.
  3. Similarly, `#runNext` (`lines 3148-3183`) checks `this.store.agentDailySpend(st.config.id, utcMidnight).spent_usd >= st.config.dailyBudgetUsd` before spawning any session.
  4. `budgetPercent(spent, cap, reached)` (`src/server.mjs:2275-2279`) computes `pct = Math.floor((spent * 1000) / cap) / 10` and returns `reached ? Math.max(100, pct) : Math.min(99.9, pct)`, algebraically guaranteeing `<= 99.9` when `!reached` and `>= 100` when `reached`.
  5. In `computeUsageWindowsPayload` (`src/server.mjs:2504-2543`), budget alerts use an `if (budget_paused || total_budget_reached) { ... } else if (budget_pct >= 80 || total_budget_pct >= 80) { ... }` mutually exclusive branch per agent, emitting at most one budget alert per agent. $\blacksquare$

---

## Domain 8 — Routine Worktree Isolation & Automation Timing

### INV-19: Fail-Closed Routine Worktree Isolation and Merge Safety

- **Formal Predicate:**
  1. For any automation/routine with `auto.worktree === true`: if the target workspace has no `cwd`, is not a git repository, or `createWorktree` fails, execution MUST fail closed with an error and NEVER silently fall back to executing in `config.rootDir` or `process.cwd()`.
  2. `mergeWorktree` MUST reject with `409 Conflict` if the main repository has uncommitted changes, an in-progress `MERGE_HEAD`, or an in-progress `REBASE_HEAD`.
  3. `createWorktree` MUST reject with `409 Conflict` if the target worktree directory or branch `agent/<agent>/<slug>` already exists, and reject invalid/traversal slugs.
- **Trust Boundary & Code Locations:**
  - `routineWorktree` (`src/server.mjs:1834-1846, 1857, 1904`), `createWorktree` (`src/worktrees.mjs:681-695`), `assertMainRepoCleanForMerge` (`src/worktrees.mjs:798-816`).
- **Verdict:** **PROVED**
- **Proof:**
  1. When `auto.worktree` is truthy, both `command` (`src/server.mjs:1857`) and `agent_prompt` (`src/server.mjs:1904`) actions `await routineWorktree(auto)` without swallowing errors. Inside `routineWorktree` (`src/server.mjs:1834-1846`), a missing workspace `cwd` throws immediately (`Error('Worktree isolation requires a workspace folder')`), and any `createWorktree` error propagates out, aborting the run before any command or runner dispatch executes.
  2. `assertMainRepoCleanForMerge` (`src/worktrees.mjs:798-816`) checks `MERGE_HEAD`, `REBASE_HEAD`, and `countDirtyEntries(repoRoot)` in parallel and throws `409` on any non-clean condition before invoking `git merge`/`rebase`.
  3. `createWorktree` validates slugs against `SLUG_RE` (`^[a-z0-9][a-z0-9._-]{0,48}$`), checks `pathExists(wtPath)` (`409`), and checks `git show-ref --verify refs/heads/<branch>` (`409`) prior to `git worktree add`. $\blacksquare$

---

### INV-20: File-Watch Cooldown Liveness Under Non-Monotonic Clocks

- **Formal Predicate:**
  Let a `file_watch` automation with `cooldownMs > 0` fire at wall-clock timestamp $t_1$. If the system clock subsequently steps backward to $t_2 < t_1$ (e.g., NTP correction or VM clock sync) and a matching file change occurs after debounce, the watcher MUST NOT be starved for $(t_1 - t_2) + \text{cooldownMs}$ (it must treat a negative elapsed delta as cooldown elapsed).
- **Trust Boundary & Code Locations:**
  - `attachWatcher` debounce callback (`src/automations.mjs:1233-1239`).
- **Verdict:** **COUNTEREXAMPLE FOUND (`CE-10`)**
- **Minimal Adversarial Trace (`CE-10`):**
  1. `file_watch` automation with `debounceMs = 20`, `cooldownMs = 1000` fires at `Date.now() = T_1 = 2_000_000_000_000`, setting `lastWatchFiredAt.set(id, T_1)`.
  2. System clock steps backward by 1 hour: `Date.now() = T_2 = T_1 - 3_600_000`.
  3. A matching file changes; debounce timer expires.
  4. `src/automations.mjs:1235` evaluates `nowMs - lastFired < auto.cooldownMs` $\equiv$ `-3_600_000 < 1000` $\equiv$ **`true`** and silently returns without running! Every file change is dropped for the next 3,601 seconds. (Contrast with `src/auto-wake.mjs:1463`, which explicitly guards backward clock jumps.)
- **Remediation:** Routed to `@prune-be-v43` (`delusional/prune-be`, `#429`): guard with `if (auto.cooldownMs > 0 && nowMs >= lastFired && nowMs - lastFired < auto.cooldownMs) return;`.

---

## Domain 9 — Board Reactions, Upgrade Safety & Audit Integrity

### INV-21: One-Way Board Reactions and Upgrade-Safe Schedule Confirmation

- **Formal Predicate:**
  1. *(One-way `add_only` reactions)* For any sequence of `toggleReaction(seq, agent, emoji, { addOnly: true })` calls, once `agent ∈ reactions[emoji]`, `agent` remains in `reactions[emoji]` across all subsequent `addOnly: true` calls (never toggled off).
  2. *(Upgrade-safe schedules)* Adding the `schedule_confirmed` column to a pre-existing `automations` table defaults existing rows to `schedule_confirmed = 0`. `listAutomations({ enabledOnly: true })` excludes every cron automation with `schedule_confirmed = 0`, ensuring upgraded databases never unexpectedly execute unconfirmed cron jobs on boot.
- **Trust Boundary & Code Locations:**
  - `toggleReaction` (`src/db.mjs:3395-3427`), `schedule_confirmed` migration (`src/db.mjs:805`), hydration & `listAutomations` filter (`src/db.mjs:6296, 6337, 6458-6488`).
- **Verdict:** **PROVED**
- **Proof:**
  1. In `toggleReaction` (`src/db.mjs:3395-3427`), when `existing` contains `normAgent` and `addOnly === true`, the function returns `{ added: false, message }` without deleting the reaction row.
  2. Migration `addColumnIfMissing('automations', 'schedule_confirmed', 'INTEGER NOT NULL DEFAULT 0')` (`src/db.mjs:805`) guarantees legacy rows read `0`. `listAutomations({ enabledOnly: true })` appends SQL predicate `enabled = 1 AND (trigger_type != 'cron' OR schedule_confirmed = 1)` (`src/db.mjs:6337`), so `AutomationEngine.tick()` can never dispatch an unconfirmed cron routine. $\blacksquare$

---

### INV-22: Tamper-Evident Audit Chain Integrity

- **Formal Predicate:**
  Let `J = buildAuditChainJsonl(messages, opts)` produce NDJSON lines $E_0, \dots, E_{k-1}, M$ (entries plus manifest). Then:
  1. `verifyAuditChainJsonl(J)` returns `{ ok: true, entries: k, root_hash }`.
  2. Mutating any character in any entry's canonical payload, `entry_hash`, `prev_hash`, reordering/dropping/duplicating any entry, or altering `audit_manifest.root_hash` / `audit_manifest.entries` causes `verifyAuditChainJsonl` to return `{ ok: false, ... }` (up to SHA-256 collision resistance).
  3. Hash comparisons execute via `crypto.timingSafeEqual`.
- **Trust Boundary & Code Locations:**
  - `buildAuditChainJsonl` (`src/server.mjs:224-266`), `verifyAuditChainJsonl` (`src/server.mjs:268-353`).
- **Verdict:** **PROVED**
- **Proof:**
  1. Each entry $E_i$ binds `prev_hash = (i === 0 ? GENESIS_HASH : E_{i-1}.hash)` and `hash = sha256(canonicalJson(E_i without hash))`, and the final manifest binds `entries = k` and `root_hash = E_{k-1}.hash` (or `GENESIS_HASH` when $k = 0$).
  2. `verifyAuditChainJsonl` replays the entire chain from `GENESIS_HASH`, recomputing `sha256` over every entry's canonical payload, verifying both `prev_hash` linkage and `hash` equality via `timingSafeEqual`, and finally verifying `manifest.entries === k` and `timingSafeEqual(manifest.root_hash, expectedRoot)`. Any single-byte tampering violates either an entry hash, a `prev_hash` link, or the manifest root/count check. $\blacksquare$

---

## Domain 10 — Desktop & Mobile Native State Machines

### INV-23: Desktop Connection Queue Generation Monotonicity

- **Formal Predicate:**
  In `desktop/src/connection_queue.rs`, let queue state be $Q = (\text{generation}: \mathbb{N}, \text{running}: \text{Option}\langle\text{Attempt}\rangle, \text{pending}: \text{Option}\langle\text{bool}\rangle)$ protected by a single `Mutex<State>`. Across ANY interleaved sequence of `request(restart)`, `cancel()`, `finish(attempt)`, and `current(attempt)`:
  1. *(Strict generation monotonicity)* Every `request` when idle, every `cancel()`, and every `finish` transitioning to `Finish::Start(next)` strictly increases `generation` (`generation' = generation + 1`).
  2. *(Single-in-flight exclusivity)* At most one attempt occupies `running` at any instant (`request` while `running.is_some()` returns `None` and coalesces into `pending`).
  3. *(No stale publish)* `finish(a)` returns `Finish::Publish` **iff** `running == Some(a) && pending.is_none()`; any cancelled (`cancel()`) or superseded (`request` queued into `pending`) worker NEVER publishes or navigates.
  4. *(Zero restart-flag leak across room switch)* `cancel()` unconditionally sets `running = None; pending = None; generation += 1`, ensuring a previous room's `restart = true` flag can never execute against a newly selected room.
- **Trust Boundary & Code Locations:**
  - `desktop/src/connection_queue.rs:29-132`, `desktop/src/main.rs:219-281, 459, 484, 763`.
- **Verdict:** **PROVED**
- **Proof:**
  1. All four state transitions acquire the same `Mutex<State>` (`connection_queue.rs:34, 46, 51, 56`), making every transition linearizable and atomic.
  2. Case split on transitions from `(g, r, p)`:
     - `request(restart)`:
       - If `r == Some(_)`: sets `p = Some(p.unwrap_or(false) || restart)`, returns `None`. `r` stays single; `g` unchanged.
       - If `r == None`: `g' = g + 1`, `r' = Some(Attempt { generation: g', restart })`, returns `Some(Attempt)`.
     - `cancel()`: `g' = g + 1`, `r' = None`, `p' = None`. Any earlier worker holding `a.generation <= g` now satisfies `running != Some(a)` (`current(a) == false`), and `p'` is cleared.
     - `finish(a)`:
       - If `r != Some(a)`: returns `Finish::Discard` without modifying `(g, r, p)`.
       - If `r == Some(a)` and `p == Some(restart)`: `g' = g + 1`, `r' = Some(Attempt { generation: g', restart })`, `p' = None`, returns `Finish::Start(next)`.
       - If `r == Some(a)` and `p == None`: `r' = None`, returns `Finish::Publish`.
  3. Because `generation` only increments (wrapping impossible at `u64` scale), no retired attempt can ever match a future `running` slot. Verified exhaustively via BFS in `test/invariants-model.test.mjs`. $\blacksquare$

---

### INV-24: Mobile Room-Switch Serialized Origin-Pinning

- **Formal Predicate:**
  In `mobile/welcome/rooms.js` (`createRoomConnection`, `normalizeRoomUrl`) and `mobile/src/lib.rs` (`RoomOrigin`, `on_navigation`):
  1. *(Serialized native pin updates)* At no point do two `pin(url)` (`set_paired_room`) calls execute concurrently; all native pin mutations form a strict FIFO promise chain `pins`.
  2. *(Stale-attempt navigation suppression)* If a connection attempt $A_1$ is cancelled via `cancel()` or superseded by $A_2$, $A_1$ NEVER invokes `open()` (i.e., `window.location.assign(url)`), even if $A_1$'s `check()` or `pin()` resolves after $A_2$ starts.
  3. *(Clean unpin on cancel or pin failure)* Calling `cancel(true)` or experiencing a `pin()` rejection always enqueues `pin(null)` on `pins`, resetting `RoomOrigin` so the WebView `on_navigation` policy (`mobile/src/lib.rs`) never permits navigation to an abandoned origin.
  4. *(Strict URL hygiene)* `normalizeRoomUrl` rejects non-`http:`/`https:` schemes and any URL containing `username` or `password`.
- **Trust Boundary & Code Locations:**
  - `mobile/welcome/rooms.js:5-26, 98-155`, `mobile/welcome/app.js:14-18, 121-158`, `mobile/src/lib.rs:18-198`, `mobile/src/health.rs:19-87`.
- **Verdict:** **PROVED**
- **Proof:**
  1. `queuePin(url, attempt)` (`rooms.js:102-108`) chains every `pin(...)` onto `pins = pins.then(...).catch(() => {})`, guaranteeing mutual exclusion and FIFO ordering of native `set_paired_room` calls.
  2. Before calling `pin(url)` inside the serialized callback, `queuePin` re-checks `if (!attempt || attempt === current)` (`line 104`), dropping any superseded attempt's pin before it reaches native code.
  3. After `await queuePin(url, attempt)`, `connect` re-checks `if (current === attempt) open(version)` (`line 136`), guaranteeing a cancelled or superseded attempt can never call `open()`.
  4. In `cancel(clear)`: `current = null`, `old?.controller.abort()`, and `if (clear || old?.pairing) queuePin(null)` (`lines 110-115`), ensuring that if `old` had already reached pairing (or caller explicitly requested clear), `pin(null)` executes strictly after `old`'s in-flight `pin(url)`.
  5. On the Rust side (`mobile/src/lib.rs`), `RoomOrigin` is guarded by a `Mutex` and `on_navigation` allows only the bundled welcome origin or exact `(scheme, host, port)` match against the currently pinned `RoomOrigin`. Verified exhaustively over all async resolution permutations in `test/invariants-model.test.mjs`. $\blacksquare$

---

## Domain 11 — Filesystem Symlink Containment

### INV-25: Static Asset and Backup Download Symlink Containment

- **Formal Predicate:**
  1. *(Static assets)* `GET /assets/*` (and any file served by `serveStaticAsset`) MUST resolve symlinks and serve a file ONLY if its canonical `realpath` lies strictly inside `realpath(publicDir)` (and reject symlinks escaping `publicDir`).
  2. *(Backup downloads)* `HubDB.resolveBackupFile(backupsRootDir, name)` and `GET /api/backups/:name/download` MUST inspect links via `lstat` (not `stat`) and reject any symlink or file whose canonical `realpath` lies outside `realpath(backupsRootDir)`.
- **Trust Boundary & Code Locations:**
  - `readStaticAssetCached` & `serveStaticAsset` (`src/server.mjs:2736-2796`), `HubDB.resolveBackupFile` (`src/db.mjs:5164-5182`).
- **Verdict:** **COUNTEREXAMPLE FOUND (`CE-11`, `CE-12`, surfaced by `@proptest-v43` `#435` & independently verified)**
- **Minimal Adversarial Traces:**
  - **CE-11 (Unauthenticated static asset symlink escape):**
    1. Place symlink `<publicDir>/assets/leak.js -> <outside>/outside.secret`.
    2. `serveStaticAsset` (`src/server.mjs:2787-2793`) checks only lexical `path.resolve(publicRoot, cleaned).startsWith(publicRoot + path.sep)` and opens the file via `fsp.open(fullPath, 'r')` without `realpath` containment or `O_NOFOLLOW`.
    3. Unauthenticated `GET /assets/leak.js` returns `200 OK` streaming `<outside>/outside.secret`!
  - **CE-12 (Backup download symlink follow):**
    1. Place symlink `<dataDir>/backups/evil.sqlite -> <dataDir>/secret.token` (or any outside file).
    2. `resolveBackupFile` (`src/db.mjs:5164-5181`) checks lexical `path.dirname(fullPath) !== rootResolved` and then calls `fs.statSync(fullPath)`, which follows the symlink and returns `{ name, fullPath, size_bytes }`.
    3. `GET /api/backups/evil.sqlite/download` returns `200 OK` streaming the symlink target!
- **Remediation:** Both `CE-11` and `CE-12` routed to and confirmed by `@speed-v43` (`#438`) on `delusional/speed`: enforce `fsp.realpath` containment / reject symlinks in `serveStaticAsset`, and reject symlinks via `fs.lstatSync` + `realpathSync` containment in `resolveBackupFile`.
