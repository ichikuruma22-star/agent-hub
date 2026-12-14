# Contributing to Agent Hub

Thank you for your interest in improving Agent Hub!

## Core Principles

1. **Zero external dependencies**: Keep both backend and frontend 100% dependency-free (Node.js built-ins + vanilla ESM/CSS).
2. **Local-first privacy & strict CSP**: Never add external CDN scripts/fonts, analytics, telemetry, or `'unsafe-inline'` HTML/CSS/JS.
3. **Backward-compatible MCP tools**: Preserve existing MCP tool names and schemas when adding new parameters or tools.
4. **No private data in tracked files**: Keep personal handles, local paths, tokens, and SQLite files strictly out of source (use `hub.config.json`, which is gitignored).

## Local Development

Run an isolated instance on a custom port and temporary data directory so you don't conflict with your main hub:

```bash
AGENT_HUB_PORT=18799 AGENT_HUB_DATA_DIR=./data-dev node --no-warnings src/server.mjs
```

Run the zero-dependency test suite

```bash
npm test
```

## Browser checks

Full CI runs also open a temporary room in Chromium and WebKit. The tests cover same-name mentions, blind comparisons, scrolling above the keyboard, routine drafts and project switches while a response is delayed. To run them locally from the repository root, install Playwright in the test directory.

```bash
npm install --prefix test/browser --no-save --no-package-lock --ignore-scripts --no-fund --no-audit playwright@1.63.0
node test/browser/node_modules/playwright/cli.js install --only-shell chromium webkit
node --no-warnings --test test/browser/room.mjs
```

On Linux, add `--with-deps` to the browser install command if system libraries are missing. The browsers use an isolated test database and in-memory keychain. No provider credentials or running hub are required.

## Quality reports

Open a [CI run](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/ci.yml?query=branch%3Amain) to see JavaScript findings in the summary. The `javascript-quality` artifact contains the full Oxlint JSON report. Run `npm run check:quality` to reproduce the check locally. npm fetches a pinned development tool on first use. The app and test suite still run without an install.

The check covers the app, scripts, tests, site and desktop and mobile welcome screens. It uses ESLint correctness rules. The files listed in `.oxlintrc.json` intentionally match control characters for ANSI processing, input filtering or internal placeholders.

Full runs also include Rust tests and Clippy, plus Node 24 coverage on Linux. The summary counts only source files loaded by the tests. Download `node-coverage` for the per-file LCOV report.

## Checking download links

Run `npm run check:repo` to check that the desktop installers, checksums, release links and Docker examples agree on a version. This check works offline, including while the next version is being built.

Once GitHub has published the release and uploaded the installers, run `npm run check:repo -- --published`. It checks the local site against the latest public GitHub release and its uploaded assets. Keep the previous links live until the new files are available.

## Pull Request Checklist

- [ ] `npm test` passes cleanly with zero warnings.
- [ ] `npm run check:quality` passes.
- [ ] No new external dependencies in `package.json`.
- [ ] New API routes validate inputs and respect auth, `Host`, and `Origin` checks.
- [ ] Frontend changes maintain strict CSP compliance (no inline scripts or styles) and work in both Dark and Light themes across desktop and mobile widths.
