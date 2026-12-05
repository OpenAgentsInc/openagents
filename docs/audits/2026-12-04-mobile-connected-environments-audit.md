# Mobile Connected Environments & Desktop Machines Audit

**Date:** 2026-12-04  
**Scope:** `apps/ios`, `apps/android`, `apps/web/src/client` (`entry.mobile.ts`, `OpenAgentsApp.ts`, `AppEnvironments.ts`), `apps/web/src/server` (`DesktopHostHub.ts`, `desktopHostRoutes.ts`, `sessionStartTurn.ts`)  
**Baseline:** `origin/main` (`6299696535`)

---

## 1. Executive Summary

OpenAgents already has a complete server-side control plane for connecting personal computers (Mac and Linux workstations) via **NIP-HOST / NIP-WS / NIP-REACH / NIP-TERM** (`DesktopHostHub.ts`, `desktopHostRoutes.ts`, `sessionStartTurn.ts`), and the unified `@effect/ui` mobile WebView shell (`entry.mobile.ts` -> `OpenAgentsApp.ts` -> `AppEnvironments.ts`) already ships a first-pass **Environments & Machines** screen.

However, end-to-end support for connecting, managing, and targeting personal computers from the mobile apps is **incomplete**:

| Surface | List / Mint / Revoke Machines | Persist & Route `desktopHostId` on Turns | Chat Target Indicator / Quick Switcher | Mobile-Native Pairing (Share / QR) | Live Presence & Controls |
| --- | --- | --- | --- | --- | --- |
| **Web (`App.ts` + `EnvironmentsPage.ts`)** | Working | Working | Working (composer + topology map) | CLI one-liner | Telemetry + drain state |
| **iOS (`apps/ios`)** | Working (via `cloudApiRequest`) | Partial (`startCloudTurn` yes; `createCloudConversation` hardcodes `cloud`) | Missing in header & composer | Missing (CopyButton only; no Share Sheet / QR) | Missing (manual refresh only) |
| **Android (`apps/android`)** | **Broken** (`/api/desktop/*` blocked by allowlist) | **Broken** (`setEnvironment` unhandled; turns hardcode `cloud`) | Missing in header & composer | Missing (CopyButton only; no Share Sheet / QR) | Missing (manual refresh only) |

---

## 2. Current Architecture Inventory

### 2.1 Server & Protocol Layer (Already Implemented)
- **Desktop Host Hub:** `apps/web/src/server/DesktopHostHub.ts`
  - Manages host registration, NIP-HOST capability grants (`terminal`, workspace roots, TTLs), heartbeats + telemetry (`parseDesktopHostTelemetry`), long-poll exec, detached resumable exec (`start`/`poll`/`kill`), audited remote control commands, and instant revocation (epoch bump).
- **HTTP Routes:** `apps/web/src/server/routes/desktopHostRoutes.ts`
  - `GET /api/desktop/hosts` — list enrolled machines, online status, workspace roots, active grants, and telemetry.
  - `GET /api/chat/environments/v1` — mobile/chat-friendly projection of hosts and workspaces (`host_pubkey`, `display_name`, `os`, `online`, `workspaces[]`).
  - `POST /api/desktop/token` — mints a 14-day workstation bridge token and returns the bootstrap shell command (`desktop-host-bridge.mjs` + `oa-desktop`).
  - `POST /api/desktop/hosts/:id/revoke` — revokes grants and bumps revocation epoch.
  - `POST /api/desktop/hosts/:id/grants` — issues capability grants.
  - `POST /api/desktop/hosts/:id/control` & `GET /api/desktop/hosts/:id/control-audit` — dispatches and audits remote host control actions.
- **Turn Routing:** `apps/web/src/server/session/sessionStartTurn.ts` (lines 217-246, 338-344, 638-675, 1070-1077)
  - Accepts `executionTarget: "cloud" | "desktop"` and `desktopHostId` on `POST /api/sessions/:id/turn`.
  - When `executionTarget === "desktop"` (or `desktopHostId` is set), routes execution to `executionRoute = "connected_device"`, skips cloud sandbox boot (`bootSandbox = false`), and resolves the matched host from `DesktopHostHub`.
- **Session Handoff:** `apps/web/src/server/session/sessionTargetHandoff.ts`
  - Supports migrating an active conversation between `cloud` and `desktop` (or between hosts) via `/api/sessions/:id/handoff`.

### 2.2 Shared Mobile WebView UI (`apps/web/src/client`)
- **Bootstrap:** `apps/web/src/client/entry.mobile.ts` (lines 418-425)
  - Reads persisted environment prefs from `localStorage` (`oa.bare.environment.prefs.v1`) and posts `{ method: "setEnvironment", environmentId, executionTarget, desktopHostId }` to the native bridge on launch.
  - Subscribes to `mobile.openEnvironments` -> `dispatchAppOpenEnvironments()`.
- **State & Commands:**
  - `apps/web/src/client/components/AppEnvironments.ts` — renders **Cloud Sandboxes** and **Machines** tabs, active target summary card, sandbox CRUD form, "Generate Command" button (`POST /api/desktop/token`), host cards with online/offline badge, "Use Machine", and "Revoke".
  - `apps/web/src/client/app/environmentCommands.ts` — calls `GET /api/environments`, `GET /api/desktop/hosts`, `POST /api/environments`, `DELETE /api/environments/:id`, `POST /api/desktop/token`, and `POST /api/desktop/hosts/:id/revoke` through `callAppCloudApi(invokeNativeRpc, ...)` (`cloudApi` native RPC).
  - `apps/web/src/client/app/update/environmentsHandlers.ts` — syncs target selection back to native via `postNativeMessage({ method: "setEnvironment", ... })`.
- **Navigation Entry Points:**
  - Sidebar button (`apps/web/src/client/app/views/sidebarView.ts:105-118`, `testId: "app-sidebar-environments-btn"`).
  - Settings pane row (`apps/web/src/client/app/views/settingsPaneView.ts:180-195`).
  - Initial fetch triggered on auth hydrate (`apps/web/src/client/app/update/authAndConversationHandlers.ts:702`).

### 2.3 Native Shells
- **iOS (`apps/ios/Sources/`):**
  - `MobileBridgeHost.swift:426-435` handles `setEnvironment` and forwards to `sessionBridge.setEnvironment(...)`.
  - `MobileCloudSessionBridge.swift:793-813` persists `activeEnvironmentId`, `activeExecutionTarget`, and `activeDesktopHostId` in `UserDefaults`.
  - `MobileCloudSessionBridge.swift:1174-1182` (`cloudApiRequest`) allowlists `/api/environments`, `/api/desktop/hosts`, `/api/desktop/token`, `/api/sessions`.
  - `MobileCloudSessionBridge.swift:1569-1578` (`startCloudTurn`) sends `executionTarget` plus either `desktopHostId` (when `"desktop"`) or `environmentId` (when `"cloud"`).
- **Android (`apps/android/app/src/main/java/com/openagents/app/`):**
  - `MobileBridgeHost.kt:322` routes `account.openSheet("environments")` -> `mobile.openEnvironments`.
  - **Everything else for connected machines is missing or blocked** (detailed below).

---

## 3. Detailed Gap Analysis

### P0 — Critical Functional Bugs (Must Fix First)

#### 1. Android `cloudApiRequest` blocks all `/api/desktop/*` endpoints
- **Where:** `apps/android/app/src/main/java/com/openagents/app/MobileCloudSessionBridge.kt:423`
- **Finding:**
  ```kotlin
  val allowedPrefixes = listOf("/api/teams", "/api/projects", "/api/environments", "/api/sessions")
  ```
  `/api/desktop/hosts` and `/api/desktop/token` are absent from `allowedPrefixes`. Every call from `environmentCommands.ts` (`GET /api/desktop/hosts`, `POST /api/desktop/token`, `POST /api/desktop/hosts/:id/revoke`) is rejected locally with `400 Disallowed API path.`.
- **Fix:** Add `"/api/desktop/hosts"`, `"/api/desktop/token"`, and `"/api/chat/environments/v1"` to `allowedPrefixes` (matching iOS).

#### 2. Android does not handle `setEnvironment` or route turns to a selected machine/environment
- **Where:**
  - `apps/android/app/src/main/java/com/openagents/app/MobileBridgeHost.kt` (around line 229, alongside `setConversation`, `setModel`, `setGated`)
  - `apps/android/app/src/main/java/com/openagents/app/MobileCloudSessionBridge.kt:705, 749`
- **Finding:**
  - `MobileBridgeHost.kt` ignores `"setEnvironment"` messages posted by `entry.mobile.ts` and `environmentsHandlers.ts`.
  - `MobileCloudSessionBridge.kt` has no `activeEnvironmentId`, `activeExecutionTarget`, or `activeDesktopHostId` state or `SharedPreferences` persistence.
  - Both `createCloudConversation()` (line 705) and `startCloudTurn()` (line 749) hardcode `.put("executionTarget", "cloud")` and never attach `desktopHostId` or `environmentId`.
- **Fix:** Mirror iOS `setEnvironment(...)` in `MobileBridgeHost.kt` and `MobileCloudSessionBridge.kt` (with `SharedPreferences` persistence) and include `executionTarget`, `desktopHostId`, and `environmentId` on both conversation creation and turn submission.

#### 3. iOS `createCloudConversation()` hardcodes `executionTarget: "cloud"`
- **Where:** `apps/ios/Sources/MobileCloudSessionBridge.swift:1508-1511`
- **Finding:**
  ```swift
  let bodyDict: [String: Any] = [
      "sourceDevice": "ios",
      "executionTarget": "cloud",
  ]
  ```
  Even when a user has selected a Mac/Linux machine before starting a new chat, the conversation is created with `executionTarget: "cloud"` and no `desktopHostId`/`environmentId`. Only `startCloudTurn()` sends the actual target.
- **Fix:** Pass `activeExecutionTarget` and `activeDesktopHostId` (or `activeEnvironmentId`) in `createCloudConversation()` on both iOS and Android.

---

### P1 — High-Impact Mobile UX & Discoverability Gaps

#### 4. No active target indicator or quick switcher in Mobile Chat Header / Composer
- **Where:** `apps/web/src/client/app/views/mainShellView.ts:190-275, 1161-1175, 1321-1434`
- **Finding:**
  - In `OpenAgentsApp.ts` (mounted by `entry.mobile.ts`), the chat header (`oa-app-header`) shows only Sidebar, Voice, and active-job pills — **no indicator** of whether turns are running in a Cloud Sandbox or on a connected Mac/Linux machine.
  - `RichComposer` (`mainShellView.ts:1321-1365`) does not receive `environments`, `desktopHosts`, `activeEnvironmentId`, or `activeDesktopHostId` props.
  - The user must open the sidebar (or Settings) and navigate to **Environments -> Machines** just to see or switch their active target. This directly causes confusion about whether a mobile session has access to a user's Mac.
- **Fix:**
  - Add a compact target pill in the mobile chat header / composer bar (e.g., `Cloud · Empty Workspace` or `MacBook Pro · Online` / `MacBook Pro · Offline`) with a tap action that opens a quick target picker bottom sheet or jumps to `AppEnvironments`.
  - Show an inline warning banner above the composer when `activeTargetKind === "desktop"` and the selected host is `offline` (offering 1-tap switch to Cloud Sandbox or another online machine).

#### 5. Pairing a computer from a phone is high-friction (bash one-liner only)
- **Where:** `apps/web/src/client/components/AppEnvironments.ts:716-770`
- **Finding:**
  - "Generate Command" outputs a long `mkdir -p ... && curl ... && node ... --token "..."` shell command with only a `CopyButton`.
  - On iOS/Android, users cannot run that command locally and must transfer it to their Mac.
  - Native `mobile.shareText` RPC is **already implemented** on both iOS (`MobileBridgeHost.swift`) and Android (`MobileBridgeHost.kt:340-349`), yet `AppEnvironments.ts` does not expose a **Share Command** button (AirDrop / Messages / Notes / Mail).
  - There is no **QR code scanner** or **short-lived 6-digit pairing code** flow (where the Mac runs `oa-desktop pair` or displays a QR code in OpenAgents Desktop and the phone scans/approves it).
- **Fix:**
  - **Quick win:** Add a "Share to Computer" button in `AppEnvironments.ts` that calls `invokeMobileRpc("mobile.shareText", { text: state.connectCommand })` when `isMobileHost()` is true.
  - **Native pairing (Phase 2):** Add a short-lived pairing code / QR handshake endpoint (e.g. `POST /api/desktop/pair/init` + `POST /api/desktop/pair/approve`) and camera QR scan RPC on iOS/Android so users can pair a Mac in 2 taps without copying tokens.

#### 6. No Workspace Root selection for connected machines
- **Where:** `apps/web/src/client/components/AppEnvironments.ts:832-836`, `apps/web/src/client/app/update/environmentsHandlers.ts:139-159`
- **Finding:**
  - A connected machine typically exposes multiple admitted NIP-WS `workspaceRoots` (e.g. `/Users/<user>/work/openagents`, `/Users/<user>/work/openagents.com`).
  - `AppEnvironments.ts` only renders `host.workspaceRoots[0]` as static text and provides no way to inspect all roots or select which workspace root a mobile chat should target.
  - `GET /api/chat/environments/v1` already projects each host's `workspaceRoots` into structured `workspaces[]` entries, but mobile does not consume it.
- **Fix:** Allow expanding a connected machine card to view all admitted `workspaceRoots` and select a default/session workspace root (`cwd`) to pass along with `desktopHostId`.

#### 7. Stale Online/Offline Presence (no polling or foreground refresh)
- **Where:** `apps/web/src/client/app/subscriptions.ts`, `apps/web/src/client/app/update/environmentsHandlers.ts`
- **Finding:**
  - `fetchAppEnvironmentsCmd` runs on sign-in and when opening/refreshing the Environments view, but there is no periodic heartbeat refresh while viewing Machines or on app foreground resume (`visibilitychange` / iOS `sceneDidBecomeActive` / Android `onResume`).
  - A Mac that wakes up or goes to sleep looks stale until the user manually taps Refresh.
- **Fix:** Trigger `fetchAppEnvironmentsCmd` on app foreground resume and poll every 15-30s while `activeView === "environments"` (or subscribe via SSE/Convex live query for host presence).

---

### P2 — Parity with Web & Operational Polish

#### 8. Mid-conversation target handoff not wired on mobile
- **Where:** `apps/web/src/client/app/update/environmentsHandlers.ts:121-159`, `apps/web/src/server/session/sessionTargetHandoff.ts`
- **Finding:** Selecting a different machine/sandbox in `AppEnvironments` only changes future `setEnvironment` defaults and does not call `POST /api/sessions/:id/handoff` when an active conversation already exists.
- **Fix:** When switching target with an active conversation, prompt/trigger `/api/sessions/:id/handoff` (or clearly indicate "applies to next turn / new chat") and surface handoff status.

#### 9. Missing Host Telemetry, Drain State, Grant Expiry & Remote Controls
- **Where:** `apps/web/src/client/components/AppEnvironments.ts:218-247, 785-859` vs `apps/web/src/client/pages/EnvironmentsPage.ts:172-200, 988-1025`
- **Finding:**
  - `parseAppDesktopHostItem` drops `capabilities` telemetry (GPU/VRAM/model readiness), `drainState`, `epoch`, and per-grant `expiresAtMs`.
  - Mobile cannot see when a host's NIP-HOST grant is expiring, cannot issue/renew a grant (`POST /api/desktop/hosts/:id/grants`), and cannot dispatch audited remote controls (`POST /api/desktop/hosts/:id/control`) or inspect control audit logs.
- **Fix:** Parse and display GPU/telemetry badges, grant expiry countdowns, and a "Manage" drawer for grant renewal and safe remote controls (drain/resume/logs).

#### 10. Deep Links, Demo Mode Parity & Push Notifications
- **Where:** `apps/ios/Sources/MobileBridgeHost.swift:781`, `apps/android/app/src/main/java/com/openagents/app/MobileBridgeHost.kt:455`, `packages/shared/mobile-notifications.ts`
- **Finding:**
  - Demo/offline mock handlers in both `MobileBridgeHost.swift` and `MobileBridgeHost.kt` stub `/api/environments` but do not stub `/api/desktop/hosts`.
  - No deep-link route (`openagents://environments` / `openagents://machines/:id`) or push notification trigger when a selected machine disconnects mid-task or a host grant expires.
- **Fix:** Add `/api/desktop/hosts` demo fixtures for UI tests, wire `openagents://environments` deep link routing, and optionally notify mobile push devices on host disconnect/exec approval.

---

## 4. Recommended Implementation Plan

### Phase 1 — Make Connected Machines Actually Work End-to-End on iOS & Android (Small, High-Impact)
1. **Android bridge parity (`apps/android`):**
   - Allow `/api/desktop/hosts`, `/api/desktop/token`, `/api/chat/environments/v1` in `MobileCloudSessionBridge.kt:cloudApiRequest`.
   - Add `setEnvironment` handler in `MobileBridgeHost.kt` and persist `activeEnvironmentId`, `activeExecutionTarget`, `activeDesktopHostId` in `MobileCloudSessionBridge.kt`.
   - Forward `executionTarget`, `desktopHostId`, and `environmentId` in `createCloudConversation()` and `startCloudTurn()`.
2. **iOS conversation creation fix (`apps/ios`):**
   - Update `createCloudConversation()` in `MobileCloudSessionBridge.swift` to send `activeExecutionTarget` and `activeDesktopHostId`/`activeEnvironmentId` instead of hardcoded `"cloud"`.
3. **Unit tests:**
   - Add assertions in `apps/android/app/src/test/java/com/openagents/app/MobileCoreTests.kt` and `apps/ios/Tests/MobileCoreTests.swift` verifying `cloudApiRequest` allowlist for `/api/desktop/*` and `setEnvironment` payload propagation.

### Phase 2 — Make Connected Machines Discoverable & Usable on Mobile (Shared `@effect/ui`)
4. **Chat target pill & offline banner (`mainShellView.ts`):**
   - Render active target badge (`Cloud` vs. `<Machine Label> · Online/Offline`) in the mobile chat header/composer with 1-tap switcher.
   - Show an offline-host warning banner above the composer before turn submission.
5. **Mobile-friendly sharing (`AppEnvironments.ts`):**
   - Add "Share Command" action using `mobile.shareText` RPC on iOS/Android so users can AirDrop/send the bootstrap command to their Mac.
6. **Workspace root picker & foreground presence refresh:**
   - Let users pick among a host's admitted `workspaceRoots`.
   - Refresh `fetchAppEnvironmentsCmd` on foreground resume and periodically while viewing Machines.

### Phase 3 — Native Pairing & Full Web Parity
7. **QR / 6-digit pairing flow:** Pair a Mac running `oa-desktop` or OpenAgents Desktop by scanning a QR code from iOS/Android (no shell copy-paste).
8. **Mid-conversation handoff & host controls:** Wire `/api/sessions/:id/handoff`, grant renewal, telemetry badges, and audited host controls (`drain`, `logs`).
