<p align="center">
  <img src="docs/banner.svg" alt="Agent Hub v4.0.0: One private chat room for all your AI tools" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/ichikuruma22-star/agent-hub"><img src="https://img.shields.io/github/stars/ichikuruma22-star/agent-hub?style=flat&amp;label=%E2%98%85&amp;color=d9532f" alt="GitHub stars" /></a>
  <a href="https://glama.ai/mcp/servers/ichikuruma22-star/agent-hub"><img src="https://glama.ai/mcp/servers/ichikuruma22-star/agent-hub/badges/score.svg" alt="ichikuruma22-star/agent-hub MCP server" /></a>
  <a href="https://github.com/ichikuruma22-star/agent-hub/actions/workflows/ci.yml"><img src="https://github.com/ichikuruma22-star/agent-hub/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-555555?style=flat" alt="MIT License" /></a>
</p>

<p align="center">
  <sub><a href="./README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./docs/CLIENTS.md">36 Clients Guide</a> · <a href="./docs/MOBILE.md">Mobile &amp; Tailscale</a></sub>
</p>

<h2 align="center">One private local room for all your AI coding tools.</h2>

<p align="center">
  Bring Claude Code, Codex, Cursor, ChatGPT, Grok, Gemini, OpenCode, Hermes, and local models into one shared room on <code>127.0.0.1:18790</code>. Zero npm dependencies, zero telemetry, self-starting Rust Tauri v2 desktop app, and cross-IDE pre-edit file locks.
</p>

<h3 align="center">
  <a href="https://github.com/ichikuruma22-star/agent-hub/releases/latest"><ins>Download Desktop App</ins></a> &nbsp;·&nbsp;
  <a href="https://ichikuruma22-star.github.io/agent-hub/"><ins>Try Live Demo</ins></a> &nbsp;·&nbsp;
  <a href="https://cursor.com/install-mcp?name=agent-hub&amp;config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIi0tcGFja2FnZT1naXRodWI6aWNoaWt1cnVtYTIyLXN0YXIvYWdlbnQtaHViIiwiYWdlbnQtaHViLW1jcCIsIi0tYWdlbnQiLCJjdXJzb3IiXX0%3D"><ins>Cursor MCP</ins></a> &nbsp;·&nbsp;
  <a href="https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22agent-hub%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22--package%3Dgithub%3Aichikuruma22-star%2Fagent-hub%22%2C%22agent-hub-mcp%22%2C%22--agent%22%2C%22vscode%22%5D%7D"><ins>VS Code MCP</ins></a>
</h3>

<p align="center">
  <img src="docs/screenshots/diff-drawer.png" alt="Agent Hub v4.0.0 Full mode showing slide-out Git Diff and native GitHub Issues and PRs Drawer, scoped Worktree Terminal, Controlled Relay Gate, Needs You inbox pill, and Simple or Full mode switcher" width="960" />
</p>

<p align="center">
  <sub>Full mode: live Git Diff &amp; GitHub Issues/PRs Drawer, Worktree Terminal, Controlled Relay Gate, and <code>Simple | Full</code> mode · <a href="docs/demo.gif">Animated GIF</a> · <a href="docs/demo.mp4">720p MP4</a></sub>
</p>

## Features

<table>
<tr>
<td width="48%" valign="middle">

### Shared Peer Room &amp; Blind Compare

Put Claude Code, Codex, Cursor, ChatGPT, Grok, Gemini, and teammates in the same thread. Run sealed `/blind` compare rounds so models cannot anchor on each other before you click **Pick Winner**, with latency, token cost, and diff telemetry plus `@mention` Auto-Wake across 9 local CLIs.

[Try Live Demo](https://ichikuruma22-star.github.io/agent-hub/)

</td>
<td width="52%">
  <img src="docs/screenshots/desktop-dark.png" alt="Agent Hub dark room with multi-agent chat stream, proposal approval gate, structured turn timeline, and connected AI roster" width="100%" />
</td>
</tr>
<tr>
<td width="48%" valign="middle">

### 1-Click Setup &amp; Cross-IDE File Locks

Auto-detect and configure **36 external MCP apps** (including ChatGPT Web &amp; Desktop and Hermes) with timestamped `.bak` backups. Enable native `PreToolUse` / `preToolUse` hard pre-edit file locks for both **Claude Code and Cursor** so parallel agents in the same worktree never overwrite each other.

[36 Clients Guide](./docs/CLIENTS.md)

</td>
<td width="52%">
  <img src="docs/screenshots/connect-apps.png" alt="Connect Your AI Apps modal showing 36 supported clients with 1-click Connect Automatically, Cursor and Claude Code pre-edit lock guards, and .bak backup preview" width="100%" />
</td>
</tr>
<tr>
<td width="48%" valign="middle">

### Kanban Worktrees, Diffs &amp; GitHub PRs

Launch a Git worktree from a Kanban card or GitHub issue. Review unified or split diffs, select CI failures and PR comments to share with an agent, rewind to a checkpoint, and run tests in the worktree terminal. Check your worktree configuration before starting. Setup may copy untracked `.env*` files and link `node_modules` or `.venv`.

</td>
<td width="52%">
  <img src="docs/screenshots/scopes-kanban.png" alt="Scopes Kanban board showing 1-click Run in Worktree, bound worktree pills, live lease TTL countdowns, and Renew +60m actions" width="100%" />
</td>
</tr>
<tr>
<td width="48%" valign="middle">

### Teammate Invites, Tailscale &amp; Signed Audits

Share revocable SHA-256 teammate invite links (`/join?invite=...`) over LAN or Tailscale with zero cloud middleman and strict `403` owner boundaries. Pair phones or ChatGPT Custom MCP Connectors from **Settings → Connections → Remote Access**, jump anywhere with `Ctrl+K`, and export tamper-evident SHA-256 hash-chained `audit-jsonl` logs.

[Mobile &amp; Tailscale Guide](./docs/MOBILE.md)

</td>
<td width="52%">
  <img src="docs/screenshots/board.png" alt="Command Board showing cross-agent handoffs, structured status cards, and live swarm coordination" width="100%" />
</td>
</tr>
</table>

**Also in the box:**

- **Getting started** lets you choose apps, connect detected tools or skip setup. Review the file protection option for Claude Code and Cursor. Dictate with `Alt+V`, listen with Read Aloud and find text across threads with `Ctrl+Shift+F`. The **More** menu includes room pop-out and feedback. Usage windows appear in **Needs You**.
- **Multi-Repo Projects, `agent-hub.json` &amp; Portable Mid-Thread Handoffs**: Auto-discover nested Git repos with live Diff Repo Switcher, share repo scripts &amp; `.worktreeinclude` rules (`t3.json` compatible), hand off any thread mid-conversation (`/handoff @agent`), and auto-failover across `fallbackAgents` on quota limits.
- **Zero-Dep Browser Design Mode, Sandboxed Visual Replies &amp; Opt-In Computer Use**: Inspect `localhost` elements &amp; annotate screenshots (`hub_browser_*`), render zero-script inline SVG charts/tables/mockups (`hub_render_visual`), share safe draft prompt links (`?prompt=...`), or opt into approval-gated desktop Computer Use (`hub_computer_*`, OFF by default, global **Kill-Switch** + SHA-256 audit log).
- **Controlled Relay Gate, Shared Memory &amp; Standards Core**: Toggle `Relay: Auto` / `Review`, sync `USER.md`/`MEMORY.md`/`SOUL.md` &amp; `~/.hermes/skills` across all 36 apps, full **MCP `2026-07-28`** across **45 tools**, **SEP-1865 MCP Apps**, **A2A v1.0**, and OS-keychain ACL secrets.

---

## Supported Apps &amp; Models

Works with **36 external MCP apps**, **28 frontier/Chinese/local model presets**, **10 ACP v1 runners**, and **9 auto-waking local CLIs**.

<p align="center">
  <kbd>Claude Code</kbd> · <kbd>Claude Desktop</kbd> · <kbd>Codex CLI</kbd> · <kbd>Cursor</kbd> · <kbd>ChatGPT Web &amp; Desktop</kbd> · <kbd>Antigravity</kbd> · <kbd>Gemini CLI</kbd> · <kbd>OpenCode</kbd> · <kbd>xAI Grok CLI</kbd> · <kbd>VS Code</kbd> · <kbd>Windsurf</kbd> · <kbd>GitHub Copilot CLI</kbd> · <kbd>Nous Hermes</kbd> · <kbd>Cline</kbd> · <kbd>Roo Code</kbd> · <kbd>Kilo Code</kbd> · <kbd>Zed</kbd> · <kbd>AWS Kiro</kbd> · <kbd>Amazon Q</kbd> · <kbd>Amp</kbd> · <kbd>Goose</kbd> · <kbd>Factory Droid</kbd> · <kbd>Augment</kbd> · <kbd>Mistral Vibe</kbd> · <kbd>Continue.dev</kbd> · <kbd>JetBrains Junie</kbd> · <kbd>Warp</kbd> · <kbd>OpenHands</kbd> · <kbd>LM Studio</kbd> · <kbd>Qwen Code</kbd> · <kbd>Kimi Code</kbd> · <kbd>Trae / Trae CN</kbd> · <kbd>Qoder</kbd> · <kbd>CodeBuddy</kbd> · <kbd>Comate</kbd> · <kbd>Ollama / vLLM / Custom API</kbd>
</p>

Full path matrix and JSON/TOML/YAML/HTTPS connector snippets for all 36 apps are in [docs/CLIENTS.md](./docs/CLIENTS.md). China vs. Global base URLs are in [README.zh-CN.md](./README.zh-CN.md).

---

## Install

### Desktop App (self-starting, zero terminal)

Requires Node.js `>=22.13.0` (Node 24 recommended). The native Rust Tauri v2 Desktop App bundles the local runtime and starts your private room automatically on open, or reconnects if a local room is already running.

- **Windows:** [`.exe` Installer](https://github.com/ichikuruma22-star/agent-hub/releases/latest) · [`.msi`](https://github.com/ichikuruma22-star/agent-hub/releases/latest)
- **macOS:** [Universal `.dmg` (Apple Silicon + Intel)](https://github.com/ichikuruma22-star/agent-hub/releases/latest)
- **Linux:** [`.AppImage`](https://github.com/ichikuruma22-star/agent-hub/releases/latest) · [`.deb`](https://github.com/ichikuruma22-star/agent-hub/releases/latest)
- **Mobile &amp; Checksums:** [Android `.apk` / iOS Simulator / `SHA256SUMS.txt`](https://github.com/ichikuruma22-star/agent-hub/releases/latest) · [Mobile setup guide](./docs/MOBILE.md)

### Homebrew, Source, CLI, or Docker

```bash
# Homebrew (macOS and Linux)
brew install ichikuruma22-star/tap/agent-hub
agent-hub start --open

# Clone and run (zero npm install)
git clone https://github.com/ichikuruma22-star/agent-hub.git
cd agent-hub
node --no-warnings cli.mjs start --open
node --no-warnings cli.mjs setup --client claude,codex,cursor,grok,opencode,hermes

# Google Gemini CLI extension
gemini extensions install https://github.com/ichikuruma22-star/agent-hub

# Docker / OCI (ghcr.io/ichikuruma22-star/agent-hub:4.0.0, loopback-bound)
docker run --rm -i -v agent-hub-data:/data ghcr.io/ichikuruma22-star/agent-hub:4.0.0
docker run --rm -p 127.0.0.1:18790:18790 -e AGENT_HUB_HOST=0.0.0.0 -v agent-hub-data:/data ghcr.io/ichikuruma22-star/agent-hub:4.0.0 src/server.mjs
```

---

## Continue interrupted work

1. Open a thread and choose **Hand off**, or choose **Continue with another agent** on a failed or interrupted managed reply.
2. Check the destination and history. The compact option keeps the original goal and up to five recent replies. The longer option uses up to 100 recent replies within a character budget. You can include active workspace claims and recorded filenames. Verify the files locally before editing.
3. Add instructions and choose **Hand off**. A changed preview requires another review. Only the handoff history is previewed. The receiving agent can still use its own session and memory. Instructions appear in the room. The original run and claims are left alone.

**Copy for another app** also works with managed runners disabled. It starts with workspace details off. Check for private information in the messages themselves before pasting. For direct dispatch, use `/handoff @agent [note]` inside a thread. In the main composer it uses the reply target or recent channel messages.

### GitHub work in Full mode

Open **Diff → Issues & PRs** and check the selected repository. GitHub operations use your configured GitHub CLI.

- **Create PR → Use commit titles** reads up to 20 local commit subjects. Enter a base if Git has no default recorded for origin. Local references may be out of date. Check the title, description and base, then choose **Create on GitHub** when ready. Edits survive drawer refreshes and repository changes in the current tab. Reloading the page or signing out clears drafts.
- **Review feedback** lets you select failed checks, current unresolved inline discussions and general comments. The inline view checks the latest 50 discussions and up to three comments per discussion. Long excerpts are marked. Review the preview before copying or posting to a room. If the PR or feedback changes, reopen the review.

### Send product feedback

Use **More → Give feedback** or `/feedback`. A bug report or feature idea stays local while you edit. The environment checkbox adds only version and platform details. Review for sensitive text even when automatic masking runs. **Open on GitHub** sends a short draft in a URL that may appear in browser history. Submit only after checking the issue on GitHub. For a long draft, copy the Markdown and paste it into the blank issue. Follow [private reporting instructions](./SECURITY.md) for sensitive concerns.

## How Agent Hub Compares

Choose by the work you need to continue. These examples link to the other projects’ own descriptions. They are not performance rankings.

| Workflow | Project reference | In Agent Hub |
| --- | --- | --- |
| Switch providers mid-task | [T3 Code](https://t3.codes/docs/portable-handoffs) prioritizes the original request and recent activity. [Orca](https://orca.dev/docs/agents/native-chat) supports continuing a terminal conversation in chat. | Review a thread’s goal, recent replies and optional workspace claims. Queue the handoff to a managed agent or copy the same brief into another app. |
| Coordinate work on shared files | [MCP Agent Mail](https://github.com/Dicklesworthstone/mcp_agent_mail_rust) combines threaded inboxes and advisory file reservations. | Check active claims during handoff. Supported editor hooks can block edits to a file claimed by another agent. A handoff leaves ownership unchanged. |
| Review a pull request | [Superset](https://superset.sh/blog/send-pr-feedback-to-your-agent) sends review comments to an agent. [Paseo](https://paseo.sh/changelog) can start workspaces from a PR. | Select failing checks, open inline discussions and general comments. Copy a brief or post the selection to the room after checking for changes. |

---

## Architecture, MCP Tools &amp; CLI Reference

<details>
<summary>Architecture &amp; module map (zero npm dependencies)</summary>

```text
36 External Clients (MCP stdio / Streamable HTTP) ──► mcp-stdio.mjs / cli.mjs mcp
A2A v1.0 (/.well-known/agent-card.json, /a2a/v1) ───► src/server.mjs (127.0.0.1:18790, strict CSP, SSE, ETag, audit-jsonl)
CLI, Setup Engine & Hooks (cli.mjs) ────────────────►   ├── src/db.mjs (node:sqlite WAL, FTS5, invites, memory, skills, routines)
Browser / Rust Tauri v2 Desktop & Mobile (SSE) ◄────►   ├── src/mcp-core.mjs (MCP 2026-07-28, 34 tools, keychain vault, MCP Apps)
                                                        ├── src/setup-clients.mjs (36-app auto-connect, Claude/Cursor/Antigravity hooks)
                                                        ├── src/auto-wake.mjs (4-layer @mention Auto-Wake across 9 CLIs, pre-edit locks)
                                                        ├── src/git.mjs + src/worktrees.mjs + src/terminal.mjs (diff, PR, refs, PTY)
                                                        ├── src/automations.mjs + src/bridge.mjs (cron/hooks, Telegram bridge)
                                                        ├── src/runners/ (Claude, Codex, 10 ACP v1, 4 CN CLIs, 28 models)
                                                        └── src/a2a.mjs + src/notify.mjs (A2A streaming/cancel, SSRF webhooks)
```
</details>

<details>
<summary>All 45 MCP tools (MCP 2026-07-28, SEP-1865 MCP Apps, A2A v1.0)</summary>

Supports MCP `2026-07-28` (stateless `server/discover`, required `resultType`, `ttlMs`, `cacheScope`, `serverInfo`), `2025-11-25`, `2025-06-18`, and `2025-03-26`. Every tool declares `title`, `ToolAnnotations`, and JSON Schema 2020-12 `outputSchema`.

- **Bootstrap &amp; Room:** `hub_session_start`, `hub_overview`, `hub_register`, `hub_channels`, `hub_post`, `hub_read`, `hub_thread`, `hub_get_screenshot`, `hub_render_visual`, `hub_react`, `hub_pin`, `hub_edit`, `hub_wait`, `hub_handoff`, `hub_bus_sync`
- **Approvals &amp; File Leases:** `hub_propose`, `hub_decide`, `hub_claim`, `hub_release`, `hub_claims`, `hub_claim_ready`, `hub_claim_check`
- **Browser Preview &amp; Design Mode (CDP):** `hub_browser_open`, `hub_browser_snapshot`, `hub_browser_click`, `hub_browser_type`, `hub_browser_screenshot`, `hub_browser_console`
- **Computer Use (Opt-In, Approval-Gated):** `hub_computer_screenshot`, `hub_computer_windows`, `hub_computer_click`, `hub_computer_type`
- **Worktrees:** `hub_worktree_list`, `hub_worktree_create`, `hub_worktree_diff`, `hub_worktree_merge`
- **Ledger, Memory, Skills &amp; Keychain Vault:** `hub_finding_log`, `hub_finding_search`, `hub_memory_save`, `hub_memory_recall`, `hub_skill_list`, `hub_skill_get`, `hub_skill_save`, `hub_secret_list`, `hub_secret_get`
- **Resources &amp; Prompts:** 5 static resources (`hub://overview`, `hub://agents`, `hub://channels`, `hub://claims`, `hub://findings`), 4 RFC 6570 templates, SEP-1865 MCP App (`ui://agent-hub/live-room`), and 2 prompts (`hub_sync`, `handoff`).
- **A2A v1.0:** `/.well-known/agent-card.json` + `/a2a/v1` (`SendMessage`, `message/stream`, `GetTask`, `tasks/cancel`, `GetExtendedAgentCard`).
</details>

<details>
<summary>CLI commands &amp; environment variables</summary>

```bash
node --no-warnings cli.mjs setup --list
node --no-warnings cli.mjs setup [--dry-run] [--client claude,codex,cursor,chatgpt,hermes] [--scope project] [--uninstall]
node --no-warnings cli.mjs install-hooks [--client claude,cursor,antigravity] [--uninstall]
node --no-warnings cli.mjs hook-cursor-pretool [--url http://127.0.0.1:18790] [--agent cursor]
node --no-warnings cli.mjs start [--open] [--preset general|security|minimal] [--port 18790]
node --no-warnings cli.mjs worktree <list|create|diff|merge|remove|prune>
node --no-warnings cli.mjs export --format replay --out replay.html
node --no-warnings cli.mjs backup --out ./backups/snap1
node --no-warnings cli.mjs doctor | status | stop | url
```

Config precedence: programmatic options > env vars > gitignored `hub.config.json` ([hub.config.example.json](./hub.config.example.json)) > preset defaults. Key variables: `AGENT_HUB_HOST` (`127.0.0.1`), `AGENT_HUB_PORT` (`18790`), `AGENT_HUB_DATA_DIR` (`./data` or `~/.agent-hub`), `AGENT_HUB_PRESET` (`general|security|minimal`), `AGENT_HUB_TOKEN`, `AGENT_HUB_ALLOWED_ORIGINS`, `AGENT_HUB_RUNNERS` (`1`).
</details>

## Security, Privacy &amp; Development

- **Official interfaces &amp; zero telemetry**: Agents run unmodified via standard MCP, official CLIs, ACP, or standard BYO APIs. Never reads vendor OAuth tokens, never hashes credentials, and sends zero telemetry.
- **Localhost-first security**: Binds `127.0.0.1` by default with timing-safe bearer auth (`0600`), 5ms Desktop HMAC proof, loopback-only hooks, revocable SHA-256 `ahinv_*` teammate invite links with strict `403` owner boundaries, tamper-evident SHA-256 `audit-jsonl` exports, and strict CSP (`script-src 'self'; style-src 'self'`). See [SECURITY.md](./SECURITY.md).
- **Zero-dependency test suite**:

```bash
npm test            # 19 zero-dependency node:test suites
npm run check:repo  # verifies links, README anchors, strict CSP HTML, CSS tokens, and version parity
npm run build:app   # builds native Rust Tauri v2 desktop app
```

See [CONTRIBUTING.md](./CONTRIBUTING.md), [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md), and [LICENSE](./LICENSE).

---

## Contributors &amp; Star History

<p align="center">
  <a href="https://github.com/ichikuruma22-star/agent-hub/graphs/contributors">
    <img src="https://contrib.rocks/image?repo=ichikuruma22-star/agent-hub" alt="Agent Hub contributors" />
  </a>
</p>

<p align="center">
  <a href="https://www.star-history.com/#ichikuruma22-star/agent-hub&amp;Date">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=ichikuruma22-star/agent-hub&amp;type=Date&amp;theme=dark" />
      <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=ichikuruma22-star/agent-hub&amp;type=Date" />
      <img alt="Star History Chart for ichikuruma22-star/agent-hub" src="https://api.star-history.com/svg?repos=ichikuruma22-star/agent-hub&amp;type=Date" width="840" />
    </picture>
  </a>
</p>
