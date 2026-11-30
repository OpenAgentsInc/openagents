# Unified Cross-Platform Auto-Updater Specification (`dev` vs `production`)

**Date:** 2026-11-30
**Status:** Active Specification & Implementation Plan
**Scope:** All OpenAgents client & runtime surfaces — macOS Desktop, Linux Desktop, Windows Desktop, Web (`openagents.com`), iOS (`apps/openagents-ios`), and CLI / Host Daemons.

---

## 1. Problem & Goals

OpenAgents ships a unified coding-agent experience across macOS, Linux, Windows, Web, iOS, and local daemons, all sharing a single Coax runtime (`oa-worker`) and `@effect/ui` frontend (`web/`). Today update behavior is fragmented:

- `apps/openagents-desktop/` (macOS) and `openagents/daemon/host-update.coax` verify Ed25519-signed SemVer feeds (`coax/lib/agent/desktop/update.coax`, schema `openagents.desktop.update.v1`), which only trigger on version bumps.
- `apps/desktop/{macos,linux,windows}/` (the bare cross-platform Desktop app) stamps no build identity (`channel`, `version`, `commit`, `build`) and has no self-updater, forcing manual rebuilds on macOS/Linux and manual Taildrop zips on Windows.
- `openagents.com` (Web) has no update manifest or silent stale-tab reload notification.
- `apps/openagents-ios/` has no unified update-check bridge distinguishing Debug (`dev`) vs TestFlight/App Store (`production`) builds.

### Core Channel Contract (Non-Negotiable)

Every OpenAgents app MUST stamp its build channel at build time and enforce strict channel semantics:

| Build Channel | Trigger Rule | Ignores | Verification Gate |
|---|---|---|---|
| **`dev`** | **Monitors remote pushes to `origin/main`.** An update is available whenever the remote `main` commit SHA differs from the running build's commit SHA (normalized hex prefix comparison, >= 7 chars). | SemVer equality (two builds on `1.0.0` at different `main` commits MUST update). | Local git rebuild from clean detached `origin/main` worktree, OR HTTPS `dev-latest` release artifact verified by SHA-256 against the manifest. |
| **`production`** | **Monitors new version bumps ONLY.** An update is available strictly when `(remote.version, remote.build) > (current.version, current.build)` under canonical SemVer (`major.minor.patch[-prerelease]`, prerelease < release; tie-broken by positive integer `build`). | Bare commits pushed to `main` that do not bump version/build; equal or lower versions (strict anti-downgrade). | Ed25519 signature over raw manifest payload (`coax/lib/agent/desktop/update.coax`) + SHA-256 archive digest + platform code-signature verification. |

### UX & Safety Invariants

1. **Quiet when up-to-date:** Zero idle version badges, pills, or top-bar telemetry. Update UI surfaces **only** when an update is `available`, `updating`, `ready`, or `error`.
2. **Never interrupt an active turn:** If `oa-worker` is mid-turn (`turn_active == true`), updates may be downloaded/staged in the background, but swap & relaunch are strictly deferred until the turn finishes or the user triggers **Update & Restart**.
3. **Atomic swap & rollback:** Staging happens into `<target>.staging` (never in-place mutation). Before swapping, `<target>` moves to `<target>.old`, `<target>.staging` moves to `<target>`, and rollback restores `<target>.old` on swap or startup health failure.
4. **No secrets on clients:** Update checks use public metadata (`GET /api/updates/manifest`) or read-only `git ls-remote`; signing keys stay strictly off client machines.
5. **Single `#authority` decision core:** Update eligibility (`dev` commit comparison vs `production` SemVer/build anti-downgrade) is implemented in `#authority` Coax (`apps/desktop/core.coax`) with 100% mutation coverage and mirrored bit-for-bit in `web/src/shared/app-update.ts` for TypeScript surfaces.

---

## 2. Build Identity Contract (`build-info.json`)

Every built app embeds an immutable build descriptor generated at build time from canonical `apps/desktop/VERSION` (SemVer) and `git rev-parse HEAD` / `git rev-list --count HEAD`:

```json
{
  "schema": "openagents.build-info.v1",
  "app": "desktop-bare",
  "channel": "dev",
  "version": "1.0.0",
  "build": 35120,
  "commit": "795d93c0f8c109a7cb53ede34ec2f07ea45c94b5",
  "shortCommit": "795d93c0f8",
  "builtAt": "2026-11-30T06:00:00Z",
  "platform": "windows",
  "arch": "x64",
  "repoPath": ""
}
```

### Channel Selection Rules

| Surface | `dev` Channel | `production` Channel |
|---|---|---|
| Desktop (`apps/desktop/{macos,linux,windows}/build.sh`) | Default (`OA_BUILD_CHANNEL=dev`) | Explicit `OA_BUILD_CHANNEL=production` / `--production` or signed release pipeline |
| Desktop Canonical (`apps/openagents-desktop/`) | Local `install.sh` source builds | Notarized GitHub Release builds (`release.sh`) |
| Web (`openagents.com`) | `vite dev` / Vercel Preview / `OA_BUILD_CHANNEL=dev` | Vercel Production (`VERCEL_ENV=production`) unless overridden to `dev` |
| iOS (`apps/openagents-ios/`) | `#if DEBUG` builds | Release / TestFlight / App Store builds |
| CLI & Host Daemons (`openagents`, `openagents-environment`) | Local source builds | Signed release binaries (`release-host-binary.sh`) |

### Storage Locations

- **macOS Desktop:** `<App>.app/Contents/Resources/build-info.json` (and mirrored keys `OAChannel`, `OACommit`, `OABuild`, `OARepoRoot` in `Info.plist`)
- **Linux Desktop:** `<install-dir>/resources/build-info.json`
- **Windows Desktop:** `<install-dir>\resources\build-info.json`
- **Web (`openagents.com`):** Embedded into SSR HTML/window config (`__OA_BUILD_INFO__`) and exposed via `GET /api/updates/manifest`
- **iOS:** `Info.plist` keys (`OABuildChannel`, `OABuildCommit`, `CFBundleShortVersionString`, `CFBundleVersion`)

---

## 3. Control Plane Update Manifest API (`GET /api/updates/manifest`)

Hosted on `openagents.com` (`web/src/server/routes/updateRoutes.ts`, `authScope: "public"`):

### Request

```http
GET /api/updates/manifest?app=desktop-bare&channel=dev&platform=windows&arch=x64
```

Query parameters:
- `app`: `desktop-bare` | `desktop` | `web` | `ios` | `cli` | `daemon` (default: `desktop-bare`)
- `channel`: `dev` | `production` (default: `production`)
- `platform`: `macos` | `linux` | `windows` | `web` | `ios` (default: `web`)
- `arch`: `arm64` | `x64` | `noarch` (default: `noarch`)

### Response (`schema: "openagents.update.v2"`)

```json
{
  "schema": "openagents.update.v2",
  "app": "desktop-bare",
  "channel": "dev",
  "platform": "windows",
  "arch": "x64",
  "checkedAt": "2026-11-30T06:15:00.000Z",
  "latest": {
    "version": "1.0.0",
    "build": 35120,
    "commit": "795d93c0f8c109a7cb53ede34ec2f07ea45c94b5",
    "shortCommit": "795d93c0f8",
    "summary": "feat(inference): add POST /api/v1/inference Vertex gateway",
    "publishedAt": "2026-11-30T05:51:00Z",
    "source": "github_main"
  },
  "artifact": {
    "url": "https://github.com/OpenAgentsInc/openagents/releases/download/dev-latest/OpenAgents-windows-x64.zip",
    "sha256": "<64-hex>",
    "size": 1435811,
    "format": "zip",
    "signedEnvelopeUrl": null
  },
  "strategy": "download_or_rebuild",
  "pollIntervalSec": 60
}
```

### Upstream Data Sources & Caching

1. **`channel=dev` (remote `main` push monitoring):**
   - Queries GitHub Commits API for `OpenAgentsInc/openagents` `main` (and `OpenAgentsInc/openagents.com` `main` when `app=web`), using conditional `If-None-Match` (ETag) with a 30-second server cache TTL so remote pushes to `main` are visible within <= 30s without tripping GitHub API rate limits.
   - Optionally reads the `dev-latest` GitHub Release asset metadata (`dev-manifest.json` containing per-platform `url`, `sha256`, `size`, `commit`) cached with the same 30s ETag window, so machines without local build toolchains (notably Windows `rapping-pikachu`) get verified HTTPS zip downloads automatically.
   - Supports deterministic env overrides (`OA_DEV_MAIN_COMMIT`, `OA_DEV_MANIFEST_URL`) for tests and private mirrors.
2. **`channel=production` (version bump monitoring):**
   - Queries the latest tagged GitHub Release (`releases/latest`) and/or signed `openagents.desktop.update.v1` feed (`OA_PROD_UPDATE_FEED_URL`), plus `OPENAGENTS_PROD_VERSION` / `OPENAGENTS_PROD_BUILD` server config for Web and iOS.
   - Returns strictly release-tagged SemVer + build numbers and signed artifact envelopes — never returns untagged `main` commits as production updates.

---

## 4. Shared `#authority` Coax Decision Engine (`apps/desktop/core.coax`)

Exported over the C ABI (`apps/desktop/Bridge.h`) so macOS (Swift), Linux (C), and Windows (C) execute the exact same pure, I/O-free eligibility rule:

```c
// Channels:
//   1 = dev (monitors remote pushes to main by commit SHA)
//   2 = production (monitors SemVer + build number bumps only)
// Return values:
//   1 = update available
//   0 = up to date (or downgrade rejected)
//  -1 = invalid input (malformed commit in dev, or malformed SemVer in production)
int64_t oa_bare_check_update(
    coax_s channel,
    coax_s current_version,
    int64_t current_build,
    coax_s current_commit,
    coax_s remote_version,
    int64_t remote_build,
    coax_s remote_commit);
```

### Decision Matrix

- **`channel == "dev"`:**
  - Normalize both `current_commit` and `remote_commit` (trim whitespace, lowercase ASCII, validate 7..40 hex chars).
  - If either is invalid -> `-1`.
  - Compare up to `min(len(current), len(remote))` (guaranteed >= 7): if identical -> `0` (up to date); if different -> `1` (update available).
- **`channel == "production"`:**
  - Parse `current_version` and `remote_version` as SemVer `major.minor.patch[-prerelease]` (optional leading `v`/`V`, ignore `+buildmeta`).
  - If either fails SemVer parse -> `-1`.
  - Compare `(major, minor, patch, prerelease)` where absent prerelease > any prerelease (e.g. `1.0.0 > 1.0.0-rc.1`).
  - If `remote > current` -> `1`.
  - If `remote < current` -> `0` (anti-downgrade).
  - If `remote == current` -> `1` iff `remote_build > 0 && current_build > 0 && remote_build > current_build`, else `0`.
- **Unknown channel** -> `-1`.

`web/src/shared/app-update.ts` implements the exact mirror function `evaluateAppUpdate(...)` tested against identical vectors in Vitest.

---

## 5. Native Bridge & UI Contract (Desktop, Web, iOS)

### Native Bridge Methods (`BareApp.ts` / `MobileBridgeHost.swift`)

- **Web -> Host:**
  - `{ method: "getUpdateState" }` — returns current build identity and update status immediately.
  - `{ method: "checkForUpdate" }` — forces an immediate manifest check.
  - `{ method: "applyUpdate" }` — begins download/rebuild, atomic swap, and relaunch (or opens TestFlight/App Store on iOS; hard-reloads on Web).
- **Host -> Web (`window.__oaBareEvent`):**
  ```json
  {
    "kind": "update",
    "status": "idle" | "checking" | "up_to_date" | "available" | "updating" | "ready" | "error",
    "channel": "dev" | "production",
    "currentVersion": "1.0.0",
    "currentBuild": 35120,
    "currentCommit": "795d93c0f8",
    "latestVersion": "1.0.0",
    "latestBuild": 35121,
    "latestCommit": "a1b2c3d4e5",
    "summary": "feat: ...",
    "canAutoApply": true,
    "autoApplyMode": "rebuild" | "download" | "reload" | "external_store",
    "detail": ""
  }
  ```

### Quiet UI Surface

- **When `status` is `idle`, `checking`, or `up_to_date`:** render **nothing** (zero idle badges or header chrome).
- **When `status` is `available`, `updating`, `ready`, or `error`:** render a compact monochrome notice in the sidebar footer (using only `src/ui/` components) showing the target commit (`dev`) or target version (`production`), plus a single **"Update & Restart"** (or **"Reload"** on Web) button. While a turn is streaming, show `"Will update after turn"` and defer restart until idle.

---

## 6. Per-Platform Execution Mechanics

### 6.1 macOS Desktop (`apps/desktop/macos/main.swift`)
- Reads `Contents/Resources/build-info.json` on launch.
- Polls `GET <apiOrigin>/api/updates/manifest?app=desktop-bare&channel=<ch>&platform=macos&arch=<arch>` every 60 seconds (and on app activation if > 30s since last check).
- Evaluates eligibility via Coax `oa_bare_check_update(...)`.
- **`applyUpdate`:**
  - **`dev` with valid `repoPath`:** launches a detached `/bin/bash` helper that fetches `origin/main`, creates a temporary detached worktree at `origin/main`, runs `OA_DESKTOP_BUILD=<app_parent> OA_BUILD_CHANNEL=dev apps/desktop/build.sh` (which already stages `.staging` and atomically swaps `.app`), cleans up the temporary worktree, terminates the old PID cleanly once idle, and launches `open -n <app>`.
  - **`production` (or `dev` without local repo):** downloads archive over HTTPS, verifies SHA-256 (and Ed25519 signature in `production` via `coax/lib/agent/desktop/update.coax`), extracts `.staging`, atomically swaps `.app` keeping `.old`, and relaunches.

### 6.2 Linux Desktop (`apps/desktop/linux/main.c`)
- Reads `resources/build-info.json` next to `OpenAgents.bin`.
- Polls `/api/updates/manifest?app=desktop-bare&channel=<ch>&platform=linux&arch=<arch>` via `libsoup-3.0` on a GLib 60-second timer.
- Evaluates eligibility via Coax `oa_bare_check_update(...)`.
- **`applyUpdate`:**
  - **`dev` with valid `repoPath`:** spawns a detached shell helper (`setsid`) that fetches `origin/main`, builds in a temporary detached worktree with `OA_DESKTOP_BUILD=<install_dir> OA_BUILD_CHANNEL=dev apps/desktop/linux/build.sh --install`, cleans up the worktree, stops the old PID, and re-execs `<install_dir>/OpenAgents` (preserving `WAYLAND_DISPLAY` / `DISPLAY` / `XDG_RUNTIME_DIR`).
  - **`production` (or `dev` download):** downloads tarball over HTTPS, verifies SHA-256 (+ Ed25519 in `production`), extracts to `.staging`, atomically swaps, and re-execs.

### 6.3 Windows Desktop (`apps/desktop/windows/main.c`)
- Reads `resources\build-info.json` beside `OpenAgents.exe`.
- Polls `/api/updates/manifest?app=desktop-bare&channel=<ch>&platform=windows&arch=<arch>` via WinHTTP on a 60-second Win32 timer.
- Evaluates eligibility via Coax `oa_bare_check_update(...)`.
- **`applyUpdate`:**
  - Downloads `artifact.url` (`OpenAgents-windows-x64.zip`) into `%LOCALAPPDATA%\OpenAgents\updates\`, verifies SHA-256 matches `artifact.sha256` (and Ed25519 signature in `production`), then launches a detached PowerShell updater script that waits for the current `OpenAgents.exe` PID to exit, unblocks the zip, extracts to a staging folder, atomically swaps `%USERPROFILE%\OpenAgents` (preserving `.old` backup for rollback), unblocks extracted files, and starts the new `OpenAgents.exe`.
  - If `dev` has a local WSL repo checkout and no downloadable artifact, invokes `wsl.exe` to fetch `origin/main` and run `apps/desktop/windows/build.sh --out <win_dir> --open`.
  - Companion publisher `apps/desktop/publish-dev-release.sh` cross-builds the Windows `x64` bundle, computes SHA-256, writes `dev-manifest.json`, and uploads both to the `dev-latest` GitHub Release so Windows machines on Tailscale or anywhere else self-update automatically over HTTPS without Taildrop.

### 6.4 Web App (`openagents.com`)
- Build stamps `channel` (`dev` on localhost/preview, `production` on production), `version`, and `commit` (`VERCEL_GIT_COMMIT_SHA`) into the app shell.
- Client polls `/api/updates/manifest?app=web&channel=<ch>&platform=web&arch=noarch` every 60 seconds and on `visibilitychange` -> visible.
- Uses `evaluateAppUpdate(...)`: in `dev`, triggers on a new `main` commit; in `production`, triggers on a new version/build bump.
- Surfaces a quiet reload notice when idle; clicking **Reload** refreshes the tab to pick up the new assets.

### 6.5 iOS App (`apps/openagents-ios/`)
- Stamps `OABuildChannel` (`dev` in `DEBUG`, `production` in `Release`) and `OABuildCommit` at archive/build time alongside `CFBundleShortVersionString` and `CFBundleVersion`.
- `MobileBridgeHost.swift` exposes `getUpdateState`, `checkForUpdate`, and `applyUpdate` polling `/api/updates/manifest?app=ios&channel=<ch>&platform=ios&arch=arm64`.
- In `production`, detects newer TestFlight / App Store SemVer/build versions and opens TestFlight (`itms-beta://`) / App Store on tap (and supports signed WebUI OTA refresh where applicable). In `dev`, detects newer `main` commits for developer awareness and Xcode rebuilds.

### 6.6 CLI & Host Daemons (`openagents`, `openagents-environment`)
- Reuses `openagents/daemon/host-update.coax` + `coax/lib/agent/desktop/update.coax` for `production` signed SemVer feeds with 60s health-check auto-rollback (`UP_EXIT_RESTART = 75`).
- Adds `dev` channel check against `/api/updates/manifest?app=daemon&channel=dev` so dev workstations can keep `openagents-environment` and `oa-desktop` synchronized with `origin/main`.

---

## 7. Security Model

1. **Production Authenticity:** Production binary updates MUST verify an Ed25519 signature over raw manifest bytes using pinned keys in `coax/lib/agent/desktop/update.coax`, plus SHA-256 digest verification of the downloaded archive and strict anti-downgrade SemVer enforcement.
2. **Dev Integrity:** Dev artifact downloads MUST come from HTTPS (`github.com/OpenAgentsInc/openagents` or configured trusted origin) and MUST match the manifest's 64-hex SHA-256 digest before extraction. Local dev rebuilds run strictly in a clean detached worktree at `origin/main`, never mutating uncommitted edits in the developer's main checkout.
3. **Code Signing Note (Windows Smart App Control):** Transferring unsigned `.exe` files over HTTPS remains subject to Smart App Control until Azure Trusted Signing / EV Authenticode is provisioned (tracked in `NEEDS_OWNER.md`). Unblocking downloaded archives (`Unblock-File`) handles SmartScreen on standard Windows setups; WSL local rebuild avoids Mark-of-the-Web altogether.

---

## 8. Rollout & Verification Plan

1. Commit and push this specification (`docs/architecture/2026-11-30-unified-auto-updater.md`).
2. Open a GitHub tracking issue on `OpenAgentsInc/openagents` referencing this spec.
3. Implement:
   - `apps/desktop/VERSION` + `build-info.json` stamping in `apps/desktop/{macos,linux,windows}/build.sh`
   - `#authority` Coax `oa_bare_check_update` in `apps/desktop/core.coax` + `apps/desktop/Bridge.h` (with `#test` + `coax mutate` zero survivors)
   - `web/src/shared/app-update.ts` + `web/src/server/routes/updateRoutes.ts` (`GET /api/updates/manifest`) + `web/src/tests/UpdateRoute.test.ts`
   - Native auto-updater wiring in `apps/desktop/macos/main.swift`, `apps/desktop/linux/main.c`, `apps/desktop/windows/main.c`, `apps/openagents-ios/Sources/MobileBridgeHost.swift`, and `web/src/client/BareApp.ts`
   - `apps/desktop/publish-dev-release.sh` for publishing Windows `dev-latest` release artifacts
4. Verify (`coax test`, `coax mutate`, `pnpm verify`), push to `OpenAgentsInc/openagents` and `OpenAgentsInc/openagents.com`, redeploy Vercel, publish `dev-latest`, and verify live auto-update detection & apply on connected devices (macOS, Linux `coderos-4080`, Windows `rapping-pikachu`, and live `openagents.com`).
