# Agent Hub on Mobile (iPhone, iPad & Android)

Agent Hub ships as an installable, standalone **Progressive Web App (PWA)** designed for phones and tablets — with a 1-tap mobile bottom navigation bar, iOS/Android safe-area insets, touch-friendly approval buttons, dark/light status-bar theming, and an offline-aware static shell service worker (`/sw.js`).

> **Security model:** Agent Hub stays loopback-first (`127.0.0.1`) by default. Never expose port `18790` directly to the public internet. Instead, reach your desktop Hub privately from your phone over **Tailscale**, **WireGuard**, or an **SSH tunnel**.

---

## 1. Recommended Setup: Tailscale (Private Encrypted Mesh, HTTPS Included)

Using **Tailscale Serve** gives your phone automatic HTTPS on your private tailnet (required by iOS/Android for full PWA install and service workers) without opening any firewall ports:

1. Start Agent Hub on your desktop with your Tailscale origin allowlisted (it stays bound to `127.0.0.1:18790` — wildcards are never allowed):
   ```bash
   AGENT_HUB_ALLOWED_ORIGINS="https://<machine>.<tailnet>.ts.net" node --no-warnings cli.mjs start
   ```
   *(Or add `"allowedOrigins": ["https://<machine>.<tailnet>.ts.net"]` to your gitignored `hub.config.json`. While Tailscale is running you can also click **Allow Tailscale Address** in **Settings -> Connections -> Remote Access**.)*
2. Expose it **only to your own Tailscale account**:
   ```bash
   tailscale serve --bg http://127.0.0.1:18790
   ```
3. Open `https://<machine>.<tailnet>.ts.net` on your phone — Agent Hub automatically sets `HttpOnly; SameSite=Strict; Secure` session cookies for allowlisted HTTPS proxy origins while continuing to reject any unlisted `Host` or cross-origin `Origin` with `403`.

### Quickest Option: Quick Tunnel & QR Sign-In
Open **Settings -> Connections -> Remote Access** on your desktop:
1. Click **Start Quick Tunnel** (uses your locally installed `cloudflared`; the temporary origin is allowed only while the tunnel is running and is revoked as soon as you stop it or close Agent Hub).
2. Click **Show Sign-In QR Code** (it works once, for 3 minutes) and scan it with your phone camera. The single-use `/pair?code=...` link burns on first scan and sets an `HttpOnly` owner session cookie without ever putting `secret.token` in a URL or QR code.
3. On your phone (over HTTPS via Quick Tunnel or Tailscale), tap **Turn On for This Device** under **Push Alerts** in **Settings -> Connections -> Remote Access** for end-to-end encrypted Web Push alerts (RFC 8291 VAPID, straight from your local Hub) on approvals, proposals, held relays, paused or blocked agents, `@mentions`, and failed runs.

### Alternative: Private Home LAN
If both devices are on a trusted private home Wi-Fi:
- Start Agent Hub with `AGENT_HUB_HOST=0.0.0.0` and your LAN address allowed (e.g. `AGENT_HUB_ALLOWED_ORIGINS=http://192.168.1.50:18790`), open `http://192.168.1.50:18790`, and sign in with `secret.token`. Apps on the computer itself keep using `http://127.0.0.1:18790`.
- Note: Chrome and Safari require HTTPS (such as `tailscale serve`) to register `/sw.js` and offer the full standalone PWA install prompt on non-localhost origins.

---

## 2. Installing on Your Phone

### iPhone / iPad (iOS Safari)
1. Open your private Agent Hub URL in **Safari**.
2. Sign in using your Hub `secret.token` (saved in an `HttpOnly; SameSite=Strict` session cookie for 30 days).
3. Tap the **Share** button (`↑`) -> **Add to Home Screen** -> **Add**.
4. Launch **Agent Hub** from your home screen — it opens full-screen without Safari chrome, respecting the notch and home indicator.

### Android (Chrome / Edge / Brave)
1. Open your private Agent Hub URL in **Chrome**.
2. Tap **Install app** inside **Connect Apps -> Phone and Tablet**, or open Chrome's menu (`⋮`) -> **Add to Home screen / Install app**.
3. Launch **Agent Hub** from your app drawer like any native app.

---

## 3. What Works Great on Mobile

- **1-Tap Bottom Navigation**: Switch between **Rooms**, **Board**, **Scopes**, **Ledger**, and **Radar** with one thumb. What waits on you is under **Needs you** at the top.
- **Approve or Deny Managed Agent Actions**: Tap **Allow once**, **Always allow**, or **Deny** directly on pending approval cards from anywhere on your tailnet.
- **Live Streaming & Compare Deck**: Follow streaming runs, inspect unified diffs/terminal output, and reply in threads with pasted/uploaded screenshots.
- **Strict Freshness & Privacy**: `/sw.js` caches only static UI shell assets (`/assets/*`, `/manifest.webmanifest`, `/favicon.svg`). Dynamic endpoints (`/api/*`, `/events`, `/mcp`, `/health`) are strictly network-only so approvals, messages, and tokens are never stale or cached on disk.

---

## 4. Native Mobile Companion Builds (Android APK & iOS via GitHub Actions)

In addition to the installable PWA above, Agent Hub includes a native **Tauri 2 Mobile** companion (`mobile/`) built automatically by GitHub Actions ([Mobile builds workflow](https://github.com/ichikuruma22-star/agent-hub/actions/workflows/mobile.yml)):

- **Android (`Agent-Hub-Android-ARM64`)**: Download the ARM64 `.apk` + `SHA256SUMS.txt` from the workflow artifacts, install on your Android phone, enter your private Tailscale/LAN Room URL (`https://<machine>.<tailnet>.ts.net`), and tap **Connect to room**.
- **iOS (`Agent-Hub-iOS-Simulator`)**: Unsigned `aarch64-apple-ios-sim` `.app` bundle + `SHA256SUMS.txt` for Xcode Simulator verification (on physical iPhones without an Apple Developer signing certificate, use **iOS Safari -> Add to Home Screen** above for the full-screen PWA experience).

### Switching rooms on the current main branch

The companion checks the room address you enter before it opens the sign-in page. It saves the most recent 12 rooms on this device. The room you open becomes the default for the next launch.

For HTTPS, the native room check uses its bundled root certificates. A private certificate trusted only by your phone’s operating system may work in the browser and still fail in the companion. Use a publicly trusted certificate on your private network or open the room in a browser that trusts your certificate.

- Tap **Change Room** during startup, on the sign-in screen or in **Settings -> General** under **This browser**. The sign-in and Settings buttons require an updated Hub as well as the updated companion.
- Tap **Clear default** to start at the picker and keep the list. Removing the default also leaves the choice to you. **Undo** restores the last removal or default change.
- Removing a room only removes the saved address from this device. To end a signed-in session, use **Sign Out** in that room first.

When building Android locally, run `node scripts/prepare-mobile.mjs --android` from the repository root after `tauri android init` and before `tauri android build`. It stages the artwork and copies the companion activity into the generated Android project so system bars and the keyboard leave the room controls visible.
