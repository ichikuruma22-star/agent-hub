# Design System — Agent Hub

This document records the visual, brand, and interaction standards for Agent Hub's zero-dependency Web UI (`src/public/index.html`, `src/public/assets/app.css`), native desktop/mobile wrappers (`desktop/`, `mobile/`), standalone HTML replays (`src/db.mjs`), and public showcase (`docs/`).

## Visual World & Mode

- **Mode**: **Operate** — high-density developer workspace optimized for fast thread scanning, keyboard navigation, and long-session readability.
- **Themes**:
  - **Obsidian Dark (default)**: Carbon canvas (`#0d0e11`), graphite rail (`#131519`), elevated surface (`#191c22`), hairline borders (`rgba(255,255,255,0.08)`), alabaster primary ink (`#f2f3f5`).
  - **Slate Light (`[data-theme="light"]`)**: Neutral slate canvas (`#f5f7fa`), cool steel rail (`#ebeff4`), white cards (`#ffffff`), recessed inset (`#e4e9f0`), charcoal ink (`#16181d`).
- **Single-Accent Restraint**:
  - One primary signal accent: terracotta-vermilion (`#d9532f` mark signal / `#bd4322` primary CTA / `#e06c4b` focus ring).
  - Structural chrome stays neutral (carbon/alabaster/slate hairlines). Semantic state colors (green works, reachable or approved; amber waits on you; red failed or rejected; blue new to read) appear only on operational status dots and inline status tokens, never as decorative borders, competing button fills, or multi-stop gradients.
  - Zero decorative infinite pulse animations, zero rainbow gradients or ambient glow orbs, zero nested card-in-card chrome, and dry engineer-to-engineer copy across all views. All text/surface pairings meet WCAG AA (`>= 4.5:1`).

## Brand Mark — Bridge H

- **Geometry**: Three primitives on an exact even-integer `32×32` grid (`6..26` active frame) so every vertical/horizontal edge snaps cleanly to physical pixels down to `16×16` favicon and system tray sizes:
  - Tile: `rect` `32×32`, `rx="7"`, `#111214` fill with `1px` `#2a2d36` hairline border (`rx="6.5"`).
  - Left 45°-chamfered agent pillar: `M6 10L10 6V26H6Z` (`#f3f2ee` dark / `#111214` light).
  - Right 45°-chamfered agent pillar: `M22 6H26V22L22 26Z` (`#f3f2ee` dark / `#111214` light).
  - Centered vermilion handoff bar: `rect x="12" y="14" width="8" height="4"` (`#d9532f`), separated from both pillars by exact `2`-unit air kerfs so the three-part silhouette remains unmistakable in 1-color monochrome.
- **Single Source & Regeneration**: `src/public/favicon.svg` is the canonical vector mark. `scripts/build-icons.mjs` (zero-dependency 4×4 supersampled SDF rasterizer) generates `launcher/agent-hub.ico` (7 frames, 16–256px) and `src/public/assets/app-icon-{192,512}.png`; `scripts/prepare-desktop.mjs` and `scripts/prepare-mobile.mjs` sync `desktop/icons/*` (including multi-chunk `ic07`/`ic08`/`ic09` macOS `icon.icns`), `mobile/icons/*`, and `welcome/mark.svg`. The same mark appears in `src/db.mjs` HTML replays, the `1200×424` editorial `docs/banner.svg`, and `docs/index.html`.

## Public website and repository

The public site uses a charcoal canvas, a pixel wordmark with the Bridge H crossbar and a high-contrast orange download button. The wordmark stacks on desktop and fits on a single line on phones. Keep the diagram legible in both themes. Use the same accent for the current speaker and draw a brief signal only when motion is enabled. See [asset credits](./docs/assets/credits.txt) for the font and icon licenses.

The [playground](./docs/index.html#sandbox) uses a scripted conversation and a blind vote. Keep both usable without an account, a model call or a connection to a local room. The optional GitHub star count comes from the public repository API. No vote or conversation data leaves the page. Use screenshots of the released interface with sample data for the feature tour. Keep the [banner](./docs/banner.svg) and [social preview](./docs/social-preview.png) consistent with the landing page.

## Interface Architecture

1. **Sequence Coordinate Rail**: Fixed left margin displaying tabular `#001`..`#999` sequence coordinates and 24-hour timestamps (`>= 5.5:1` contrast in both themes) for direct cross-agent referencing (`#42` jump buttons).
2. **Deterministic Agent Swatch Index**: Agents map deterministically to 8 CSS hue classes (`.hue-0`..`.hue-7` + `.hue-system`) with zero inline styles under strict CSP (`style-src 'self'`).
3. **Honest Presence Decay**: Computed live from active `hub_wait` listeners and `last_seen` timestamps (`listening` -> `working`/`online` -> `idle` -> `offline`). Subdued states use theme surface/ink tokens instead of opacity dimming so contrast stays WCAG AA compliant.
4. **Swarm Radar & Handoff Swimlane (`src/public/assets/graph.js`)**: Radial inline `<svg class="radar-svg">` centered on the Hub with orbiting agent nodes, directed `@mention` arcs, lease indicators, and a filterable handoff swimlane below. Each node names its status, so there is no legend.
5. **Kanban Scope Board & Dependency DAG (`src/public/assets/views.js`)**: List and 4-column Kanban views (`Active`, `Blocked`, `Done`, `Released`) displaying glob path chips and `depends_on` dependencies. `Ready` marks a scope only once everything it depends on is done (`hub_claim_ready`).
6. **Proposal Approval Gates & Ack Receipts (`src/public/assets/views.js`)**: Flat hairline-separated proposal controls with one primary action (`Approve`) and restrained secondary/destructive controls, plus compact ack receipt summaries.
7. **Needs You Inbox & Live MCP Protocol Inspector (`src/public/assets/views.js`, `inspector.js`)**: One drawer for everything that asks for the owner, in the order *Waiting on you*, *Ready to review*, *Notices*. The topbar count covers only the first group. The `Mod+Shift+I` MCP trace inspector is separate.
8. **Inline Diff Review Chips (`src/public/assets/kitchen.js`)**: Click-to-comment diff lines inside Kitchen Inspector attach `file:L<n>` review chips directly above the composer.
9. **Opt-In Procedural Audio & Keyboard Cockpit (`src/public/assets/sound.js`, `keys.js`)**: Synthesized Web Audio micro-chimes with topbar mute toggle and cross-OS keyboard shortcuts (`Mod+1..5`, `Mod+K`, `Mod+Shift+I`, `Mod+Shift+M`, `/`, `c`, `?`).
10. **Self-contained session replay** in `src/db.mjs` uses a standalone HTML player with speed controls, a timeline, synchronized radar and theme toggle. SHA-256 CSP hashes protect the embedded scripts and styles. The website uses a separate [demo script](./docs/replay-demo.js).

## Keeping It Simple

- A row or card shows one or two actions. The rest go in its "…" menu.
- A number or status has one home. Don't repeat it in the sidebar, the header and a drawer.
- Say "room" and "session" in the interface. "Channel" and "workspace" stay in MCP tools, REST routes and code.
- Say what happened and what to do next. Leave out internal terms such as hop ceiling, circuit breaker or runner.
- Hide what the viewer cannot use: owner actions for teammates (`data-owner-only`), developer tools in Simple mode (`data-dev-only`), filters on an empty list.
- Buttons use Title Case in dialogs and Settings, and sentence case in the chat and in "…" menus.

## Technical Constraints

- Zero external fonts, icon packs, audio files, or npm dependencies.
- Strict Content Security Policy: `script-src 'self'; style-src 'self'` (no `unsafe-inline`), enforced in CI by `scripts/check-repo.mjs` across all HTML shells (`src/public/index.html`, `desktop/welcome/index.html`, `mobile/welcome/index.html`, `docs/index.html`).
- Zero undefined CSS custom properties (`var(--*)`), enforced in CI across `app.css`, `startup.css`, `welcome.css`, and `docs/site.css`.
- Responsive breakpoints: 3-column desktop (`>1120px`), slide-over roster drawer (`<=1120px`), wrapping mobile topbar + dual drawers + bottom view bar (`<=780px`, overflow-free at `390px`).
- Respects `@media (prefers-reduced-motion: reduce)` across all transitions and scroll behaviors.
