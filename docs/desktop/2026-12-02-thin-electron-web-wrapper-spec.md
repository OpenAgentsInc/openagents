# OpenAgents Desktop: Thin Electron Web-Wrapper Architecture Audit & Spec

**Date:** 2026-12-02  
**Status:** Proposed Architecture Specification *(updated for post-[#14277](https://github.com/OpenAgentsInc/openagents/issues/14277) unified monorepo layout)*  
**Assumed Prerequisites:**
- [#14260](https://github.com/OpenAgentsInc/openagents/issues/14260) completed (legacy Coax desktop `apps/openagents-desktop/`, `apps/openagents-macos/`, and legacy WKWebView desktop shims deleted).
- [#14277](https://github.com/OpenAgentsInc/openagents/issues/14277) completed: single root `pnpm-workspace.yaml`, top-level `packages/` (`@openagentsinc/shared`, `@openagentsinc/ui`, `@openagentsinc/agent`, `@openagentsinc/effect-acp`, `@openagentsinc/effect-3d`), normalized `apps/` (`apps/web/`, `apps/desktop/`, `apps/ios/`, `apps/android/`, `apps/cli/`), and `tools-check` exempting `packages/`, `apps/web/`, and `apps/desktop/`.
- **Reference Audits:** [docs/research/linear/](../research/linear/README.md) (Linear `1.32.8` thin Electron shell), [docs/web/2026-12-02-openagentsinc-ui-package-spec.md](../web/2026-12-02-openagentsinc-ui-package-spec.md).

---

## 1. Executive Summary

Linear Desktop (`1.32.8`, `/Applications/Linear.app`) achieves instant web-velocity iteration with native macOS polish by treating Electron as a **thin native shell** (`app.asar` contains zero web UI bundle) that loads the canonical web app (`https://linear.app/auth/desktop`, backed by Chromium's HTTP cache & Service Worker) and injects a strictly origin-gated `window.ElectronBridge` for native desktop additions (window chrome, dynamic traffic lights, `nativeTheme`, menus, multi-window/tab navigation, haptics, global shortcuts, and terminal launching).

With [#14277](https://github.com/OpenAgentsInc/openagents/issues/14277) in place, OpenAgents now has a clean root pnpm workspace (`packages/{shared,ui,agent,effect-acp,effect-3d}` + `apps/{web,desktop,ios,android,cli}`) with zero `../../../../web/src/...` relative imports and zero legacy Coax/WKWebView desktop clutter. That gives us the exact foundation needed to turn `apps/desktop/` into a **Hybrid Thin-Wrapper Electron Shell** around `apps/web/`:

1. **One canonical web app (`apps/web/`)** served live from `https://openagents.com/app` (cached via Chromium HTTP Cache + Service Worker) so UI/UX changes ship instantaneously without cutting an Electron `.dmg`/`.zip` release.
2. **Offline-first packaged fallback (`openagents://app/`)** retained specifically for offline local coding with Psionic / Inkling (`apps/desktop/src/main/psionic/`), automatically used only when the live origin is unreachable or `OA_DESKTOP_OFFLINE=1` is set—consuming `apps/web/dist/bare` directly rather than running a duplicate Vite/Tailwind renderer build in `apps/desktop/`.
3. **One typed, versioned, origin-gated `window.OpenAgentsDesktop` bridge** defined in **`packages/shared/src/desktop-bridge.ts`** (`@openagentsinc/shared`) and consumed directly by `apps/web/` via an Effect `DesktopHost` service—eliminating `apps/desktop/src/renderer/main.ts` and `window.__oaBare*` shims.
4. **Linear-class native desktop additions**: synchronous `--oa-desktop-state=` `argv` bootstrap (zero first-frame flicker), dynamic `setWindowButtonPosition`, live `nativeTheme` / High-Contrast push, clean opt-in `[data-electron-drag]` in `packages/ui/`, macOS `AppleActionOnDoubleClick`, dock badges, suspend/resume hooks, and optional rate-limited haptics.

---

## 2. Post-#14277 Audit: What We Have vs. What Still Needs to Change

### 2.1 What Is Already Done & Aligned with Linear's Model

| Area | Location (Post-#14277) | Status |
| --- | --- | --- |
| **Unified Workspace & Clean Package Boundaries** | Root `pnpm-workspace.yaml`, `packages/{shared,ui,agent}`, `apps/{web,desktop}` | Single lockfile, single `effect@4.2.0` / `@opencode/*@2.4.3` override table, zero deep relative imports into `web/`, and `tools-check` exempts `packages/`, `apps/web/`, and `apps/desktop/`. |
| **Window Frame & Chrome** | `apps/desktop/src/main/windows/{defaults,early,window-state}.ts` | Already uses `titleBarStyle: "hidden"`, `trafficLightPosition: { x: 16, y: 16 }` on macOS, `titleBarOverlay` on Windows, `autoHideMenuBar` on Linux, opaque `backgroundColor`, **zero vibrancy**, and persisted window bounds. |
| **Security Sandbox** | `apps/desktop/src/main/windows/{early,csp,scheme}.ts` | `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, strict CSP (`frame-ancestors 'none'`, `object-src 'none'`), `isTrustedIpcSender` check, external links routed to `shell.openExternal`. |
| **Window-First Lazy Boot** | `apps/desktop/src/main/index.ts`, `apps/desktop/src/main/windows/protocol.ts` | Creates `earlyWindow` immediately on `app.whenReady()`, defers heavy `desktop.ts` graph import until initial renderer assets settle, buffers early `IDE_INVOKE` calls. |
| **Native OS Ergonomics** | `apps/desktop/src/main/{menu,native,updater}.ts` | Native macOS/Windows app menus, editable/link context menus, background `Notification`s, Finder reveal (`shell.showItemInFolder`), diagnostics export, `electron-updater`. |
| **Local Coding-Agent Additions** | `apps/desktop/src/main/{desktop,auth,shell-env}.ts`, `ide/{files,git,terminal}.ts`, `psionic/` + `@openagentsinc/agent` | Full local workspace filesystem, git/worktree operations, PTY terminal manager, local `@opencode/sdk/effect` engine (imported cleanly from `@openagentsinc/agent`), WorkOS PKCE auth, login shell env, and local Psionic Metal/CUDA inference supervisor. |

### 2.2 Remaining Architectural Gaps to Close

Even after `#14277` cleans up the repo layout, **7 desktop-specific gaps** remain between our current `apps/desktop/` and Linear's thin-wrapper architecture:

1. **Split Web Apps (`apps/web/src/client/App.ts` vs. `BareApp.ts`) & Duplicate Renderer Build:**
   - `apps/web/` still ships two separate client apps: `App.ts` (`7,355` lines, SSR `vite.config.ts`) for browser web vs. `BareApp.ts` (`entry.bare.ts`, `vite.bare.config.ts`) for Desktop & Mobile.
   - `apps/desktop/electron.vite.config.ts` still compiles its own copy of `BareApp.ts` into `apps/desktop/out/renderer/` and serves it exclusively from `openagents://app/`. Shipping any UI change to Desktop still requires cutting a new Electron release.
2. **Fragile Renderer Glue Shim (`apps/desktop/src/renderer/main.ts`) & `window.__oaBare*` Globals:**
   - `apps/desktop/src/renderer/main.ts` (`137` lines) bridges `window.electron` onto 8 untyped window globals (`__oaDesktopPostMessage`, `__oaBareEvent`, `__oaBareAck`, `__oaBareRpc`, `__oaBareFocus`, `__oaBareInitialCwd`, `__oaBareInitialAppVersion`, `__oaBareInitialColorTheme`) before importing `entry.bare.ts`.
   - Because this glue lives inside `apps/desktop/src/renderer/`, loading the live hosted `apps/web/` URL directly in Electron cannot wire IPC events, shortcuts, or initial state.
3. **Async `initialState` IPC Round-Trip Causes Startup Flicker:**
   - `apps/desktop/src/preload/index.ts` fetches `initialState` asynchronously via `ipcRenderer.invoke(OA_IPC.GET_INITIAL_STATE)`.
   - Linear passes initial state synchronously via `webPreferences.additionalArguments` (`--oa-desktop-state=<encoded>`), parsed from `process.argv` in preload before frame 0.
4. **Hardcoded Duplicate Theme Table in `apps/desktop/src/main/windows/defaults.ts` (Already Drifted):**
   - `DESKTOP_THEME_WINDOW_COLORS` hardcodes 7 theme backgrounds and is **missing `institute-noir`** (defaulting to `dark` = `#191919` instead of `#09090a`).
   - Main should never duplicate `packages/ui` theme tables—instead, the renderer pushes `{ id, isDark, backgroundColor, symbolColor }` over IPC on theme change, and main persists and replays it on next launch.
5. **Brittle 35-Selector `no-drag` CSS (`apps/desktop/src/renderer/electron.css`) + Duplicate 20-Selector `mousedown` Drag Handler (`apps/web/src/client/entry.bare.ts`):**
   - Should be replaced by a single opt-in CSS contract in `packages/ui/`: `:where(html[data-desktop-host="electron"]) * { -webkit-app-region: initial }`, `[data-electron-drag]`, `[data-electron-no-drag]`, and `html.electron-disable-drag`.
6. **No Origin-Gated Live-Web Loader or Hybrid Offline Fallback:**
   - `apps/desktop/src/main/windows/scheme.ts` currently only trusts `openagents://app` (plus `ELECTRON_RENDERER_URL` in unpackaged dev). There is no production `https://openagents.com/app` loader, no website/marketing-route exclusion list, and no automatic offline fallback to `openagents://app/`.
7. **Missing Linear-Class Native Desktop Additions:**
   - Missing `updateTrafficLightPosition` (`win.setWindowButtonPosition`), `nativeTheme.on("updated")` push (`shouldUseHighContrastColors`, `shouldDifferentiateWithoutColor`), `titlebarDoubleClick` (`AppleActionOnDoubleClick`), `setDockBadge`, `powerMonitor` suspend/resume, `goBack`/`goForward`/`navigationStateChange`, and optional `50ms` rate-limited macOS haptics.

---

## 3. Target Architecture: Hybrid Thin-Wrapper Electron Shell

```mermaid
flowchart TD
  subgraph Main["apps/desktop/src/main (Thin Native Shell + Local Agent Host)"]
    Boot["index.ts + early.ts<br/>BrowserWindow (hidden titleBar, persisted bgColor)<br/>additionalArguments: --oa-desktop-state=..."]
    Origin["Origin & Route Guard<br/>Trusted app origins only<br/>Marketing/auth routes excluded"]
    Offline["Hybrid Loader<br/>1. Live https://openagents.com/app (HTTP Cache + SW)<br/>2. Offline fallback -> openagents://app/ (apps/web/dist/bare)"]
    Local["Local Coding-Agent Services<br/>@openagentsinc/agent, ide/{files,git,terminal}<br/>psionic/, auth.ts, updater.ts, native.ts"]
    Boot --> Origin
    Origin --> Offline
    Main --> Local
  end

  subgraph Shared["packages/shared + packages/ui"]
    Contract["@openagentsinc/shared/desktop-bridge<br/>OpenAgentsDesktopBridge (v1) + DesktopBootstrapState"]
    UiChrome["@openagentsinc/ui<br/>[data-electron-drag] + html.electron-disable-drag<br/>Theme tokens + live theme reporter"]
  end

  subgraph Preload["apps/desktop/src/preload/index.cjs"]
    Bridge["Origin-verified window.OpenAgentsDesktop<br/>Sync initialState from process.argv"]
  end

  subgraph Web["apps/web/ (Single Canonical Web App)"]
    Host["DesktopHost Effect Layer<br/>Detects window.OpenAgentsDesktop<br/>Falls back to WebIdeBridge in plain browser"]
    UI["Unified App Shell (Browser, Electron, apps/ios, apps/android)"]
    Host --> UI
  end

  Contract -.-> Main
  Contract -.-> Preload
  Contract -.-> Web
  UiChrome -.-> Web
  Main <--> Preload
  Preload <--> Web
```

### 3.1 Hybrid Loading & Offline Fallback Policy

Unlike Linear (pure SaaS), OpenAgents Desktop supports **offline local coding with Psionic / Inkling**. Therefore, `apps/desktop/` uses a **Live-First, Offline-Fallback** loader:

| Mode | Loaded URL | Behavior |
| --- | --- | --- |
| **Development (`pnpm --filter @openagentsinc/desktop dev`)** | `OA_WEB_ORIGIN` (default `http://localhost:5173`) | Points Electron directly at `apps/web/`'s Vite dev server for instant HMR. |
| **Production Live (Default)** | `https://openagents.com/app` *(staging builds: `https://staging.openagents.com/app`)* | Chromium's HTTP Cache (`Cache_Data`) + Service Worker serve hashed assets locally in `< 100ms`, while web deploys roll out automatically on reload without shipping a new `.dmg`. |
| **Production Offline Fallback** | `openagents://app/index.html` | Automatically activates on `did-fail-load` (offline / DNS failure) or `OA_DESKTOP_OFFLINE=1`. Serves the packaged `apps/web/dist/bare` snapshot copied into `app.asar` during `apps/desktop/script/build.ts` (zero duplicate Vite/Tailwind build in `apps/desktop/`). |
| **Web Update Banner** | In-app reload prompt | When `WebUpdateWatcher` detects a newer web manifest, reloading refreshes the web view cleanly without restarting the Electron main process or dropping local PTY/Psionic sessions. |

### 3.2 Origin & Route Security Boundary (Modeled on Linear `out/preload/index.js`)

Exposing local filesystem, git, PTY, and Psionic IPC to a remote HTTPS origin requires airtight gating:

1. **Allowed App Origins (`ALLOWED_APP_ORIGINS`):**
   - Production: `https://openagents.com` and `openagents://app` (offline fallback).
   - Non-prod channels only: `https://staging.openagents.com`, `http://localhost:*`, `http://127.0.0.1:*`.
   - Packaged prod builds ignore arbitrary `OA_WEB_ORIGIN` / `ELECTRON_RENDERER_URL` env injection.
2. **Main-Frame + Route Exclusion (`isTrustedAppUrl(url)` in `packages/shared/src/desktop-bridge.ts`):**
   - Preload **only** exposes `window.OpenAgentsDesktop` when `process.isMainFrame === true` AND `isTrustedAppUrl(window.location.href)` is true.
   - Public/marketing/auth routes (`/`, `/pricing`, `/blog`, `/docs`, `/changelog`, `/privacy`, `/terms`, `/api/*`, `/auth/*`) are explicitly excluded from bridge exposure (mirroring Linear's `websiteRouterMatchers` + `NON_ORGANIZATION_ROOT_PATHS`).
3. **IPC Main Verification:** Every `ipcMain.handle` / `ipcMain.on` verifies `isTrustedIpcSender(event)` using the exact same `isTrustedAppUrl(event.senderFrame?.url)` predicate.
4. **CSP & External Navigation Lock:** `installDesktopCspHeaders()` enforces strict CSP (`frame-ancestors 'none'`, `object-src 'none'`) on both `openagents://app/*` and live app HTML responses. `will-navigate` and `setWindowOpenHandler` deny non-app origins and open `https:`/`http:`/`mailto:` in `shell.openExternal` (OAuth popups run with `preload: undefined`).

### 3.3 Synchronous Zero-Flash Bootstrap (`--oa-desktop-state=`)

Before creating each `BrowserWindow`, `apps/desktop/src/main/windows/early.ts` serializes a compact snapshot into `webPreferences.additionalArguments`:

```ts
// packages/shared/src/desktop-bridge.ts
export interface DesktopBootstrapState {
  readonly bridgeVersion: 1
  readonly origin: string
  readonly os: "macos" | "windows" | "linux"
  readonly version: string
  readonly channel: "dev" | "beta" | "prod"
  readonly commit: string
  readonly isDevBuild: boolean
  readonly appVersionLabel: string
  readonly cwd: string
  readonly recentCwds: ReadonlyArray<string>
  readonly theme: {
    readonly id: string
    readonly isDark: boolean
    readonly backgroundColor: string
    readonly symbolColor: string
  }
  readonly nativeTheme: {
    readonly shouldUseDarkColors: boolean
    readonly shouldUseHighContrastColors: boolean
    readonly shouldDifferentiateWithoutColor: boolean
  }
  readonly navigation: {
    readonly canGoBack: boolean
    readonly canGoForward: boolean
  }
  readonly systemLocale: string
}
```

`apps/desktop/src/preload/index.ts` parses `--oa-desktop-state=<encodeURIComponent(JSON)>` **synchronously** (only when `process.isMainFrame && window.origin === parsed.origin`) and exposes it as `window.OpenAgentsDesktop.initialState` before first paint—zero async IPC flash.

### 3.4 Versioned `window.OpenAgentsDesktop` Contract (`@openagentsinc/shared/desktop-bridge`)

Defined once in `packages/shared/src/desktop-bridge.ts` and imported by `apps/desktop/src/main/`, `apps/desktop/src/preload/`, and `apps/web/src/client/`:

```ts
export interface OpenAgentsDesktopBridge {
  readonly bridgeVersion: 1
  readonly initialState: DesktopBootstrapState
  readonly capabilities: {
    readonly localAgent: boolean
    readonly localIde: boolean
    readonly localPsionic: boolean
    readonly haptics: boolean
    readonly autoUpdater: boolean
  }
  readonly window: {
    readonly updateTrafficLightPosition: (pos: { x: number; y: number }) => void
    readonly titlebarDoubleClick: () => void
    readonly setFullScreen: (fullScreen: boolean) => void
    readonly openNewWindow: () => void
    readonly setDockBadge: (text: string) => void
    readonly onFocus: (cb: () => void) => () => void
    readonly onFullScreenChange: (cb: (isFullScreen: boolean) => void) => () => void
  }
  readonly theme: {
    readonly reportThemeChange: (theme: DesktopBootstrapState["theme"]) => void
    readonly onNativeThemeChange: (
      cb: (t: DesktopBootstrapState["nativeTheme"]) => void
    ) => () => void
  }
  readonly navigation: {
    readonly goBack: () => void
    readonly goForward: () => void
    readonly onNavigationStateChange: (
      cb: (s: DesktopBootstrapState["navigation"]) => void
    ) => () => void
    readonly onShortcut: (cb: (action: string) => void) => () => void
    readonly onDeepLink: (cb: (url: string) => void) => () => void
  }
  readonly native: {
    readonly revealInFileManager: (targetPath: string) => Promise<boolean>
    readonly getPathForFile: (file: File) => string
    readonly performHaptic?: (type: "generic" | "alignment" | "levelChange") => void
    readonly onSystemSuspend: (cb: () => void) => () => void
    readonly onSystemResume: (cb: () => void) => () => void
  }
  readonly agent: {
    readonly postMessage: (payload: unknown) => void
    readonly onEvent: (cb: (event: unknown) => void) => () => void
    readonly onAck: (cb: (payload: DesktopAckPayload) => void) => () => void
    readonly onRpc: (cb: (payload: DesktopRpcPayload) => void) => () => void
  }
  readonly ide: {
    readonly invoke: <T = Record<string, unknown>>(
      method: string,
      params?: Record<string, unknown>
    ) => Promise<T>
    readonly onEvent: (cb: (event: unknown) => void) => () => void
  }
}
```

**Version skew rule:** Because a live `apps/web/` deploy can talk to an older installed Electron binary (or vice versa), `apps/web/` always checks `bridge.capabilities` and optional-chains newer methods (`bridge.window?.updateTrafficLightPosition?.(...)`).

### 3.5 Clean Drag-Region Contract (`packages/ui/`)

Delete `apps/desktop/src/renderer/electron.css` (35-selector `no-drag` list) and `installBackgroundWindowDrag()` in `apps/web/src/client/entry.bare.ts` (20-selector `mousedown` hack). Replace with one declarative contract in `packages/ui/src/styles/desktop-chrome.css`:

```css
@layer base {
  :where(html[data-desktop-host="electron"]) *,
  :where(html[data-desktop-host="electron"]) ::before,
  :where(html[data-desktop-host="electron"]) ::after {
    -webkit-app-region: initial;
  }
}

html[data-desktop-host="electron"]:not(.electron-disable-drag) [data-electron-drag] {
  -webkit-app-region: drag;
  app-region: drag;
}

html[data-desktop-host="electron"] [data-electron-drag] :where(
  button, a, input, textarea, select, [role="button"], [data-electron-no-drag]
) {
  -webkit-app-region: no-drag;
  app-region: no-drag;
}
```

Top-layer popovers, dialogs, and resize/DnD operations toggle `document.documentElement.classList.toggle("electron-disable-drag", active)`, eliminating macOS `NSWindow` click-swallowing bugs.

---

## 4. Phased Migration Plan (Post-#14277)

Because `#14277` already extracted `packages/{shared,ui,agent}` and unified the root pnpm workspace, the thin-wrapper migration reduces cleanly to **4 focused phases** (no workspace reshuffling required):

### Phase 1 — Shared Bridge Contract, Sync Bootstrap & Drag Cleanup
- Add `packages/shared/src/desktop-bridge.ts` (`OpenAgentsDesktopBridge`, `DesktopBootstrapState`, `isTrustedAppUrl`).
- Wire `--oa-desktop-state=` synchronous `additionalArguments` in `apps/desktop/src/main/windows/early.ts` and synchronous `process.argv` parsing in `apps/desktop/src/preload/index.ts`.
- Remove hardcoded `DESKTOP_THEME_WINDOW_COLORS` drift in `apps/desktop/src/main/windows/defaults.ts` (fixing missing `institute-noir` `#09090a`) and persist `{ id, isDark, backgroundColor, symbolColor }` reported by `packages/ui` theme changes.
- Add `updateTrafficLightPosition`, `titlebarDoubleClick` (`AppleActionOnDoubleClick`), `nativeTheme.on("updated")`, `setDockBadge`, and `powerMonitor` suspend/resume IPC channels.
- Move drag-region CSS into `packages/ui/src/styles/desktop-chrome.css` (`[data-electron-drag]` + `html.electron-disable-drag`), deleting `apps/desktop/src/renderer/electron.css` and `installBackgroundWindowDrag()`.

### Phase 2 — `DesktopHost` Effect Service in `apps/web/` & Retire `apps/desktop/src/renderer/main.ts`
- Implement `apps/web/src/client/services/DesktopHost.ts` consuming `window.OpenAgentsDesktop` (falling back cleanly to `WebIdeBridge` / browser stubs on plain web).
- Migrate `apps/desktop/src/renderer/main.ts` shortcut/event/initialState wiring into `DesktopHost.ts` and delete the `window.__oaBare*` global shims.
- Remove the duplicate Vite/Tailwind renderer build from `apps/desktop/electron.vite.config.ts` (instead copy `apps/web/dist/bare` into `apps/desktop/out/renderer/` as the offline fallback snapshot in `apps/desktop/script/build.ts`).

### Phase 3 — Unify `App.ts` and `BareApp.ts` + Enable Live-Web Wrapping with Offline Fallback
- Converge `apps/web/src/client/App.ts` and `BareApp.ts` into one canonical client shell consuming `@openagentsinc/ui`, adapting to `browser`, `electron`, and `ios`/`android` WebViews via `DesktopHost` / `MobileHost` layers.
- Switch `loadRendererWindow()` in `apps/desktop/src/main/windows/early.ts` to load `https://openagents.com/app` (or `OA_WEB_ORIGIN` in dev) first, falling back to `openagents://app/index.html` on `did-fail-load` or `OA_DESKTOP_OFFLINE=1`.
- Add Service Worker precaching for hashed `apps/web/` JS/CSS bundles so warm launches hit local cache in `< 100ms` with zero-restart background updates.

### Phase 4 — Optional Native macOS Tactile Polish
- Add a rate-limited (`50ms` cooldown) macOS haptics bridge (`NSHapticFeedbackManager`) for list snapping / drag-and-drop / agent turn completion.
- Add global macOS floating Command Palette shortcut window (`openCommandMenu` IPC).

---

## 5. Verification Gates

Before closing any phase:

1. **Workspace checks:** `pnpm --filter @openagentsinc/desktop typecheck && pnpm --filter @openagentsinc/desktop test` and `pnpm --filter @openagentsinc/web verify`.
2. **Real packaged build (`apps/desktop/build.sh`):**
   - Cold launch renders Institute Noir `#09090a` on frame 0 with zero white/gray flash.
   - Warm launch loads live `https://openagents.com/app` from Chromium cache/SW in `< 100ms`.
   - Offline launch (network disabled) automatically falls back to `openagents://app/` with local Psionic models and local workspace files/git/PTY working end-to-end.
   - Security probe: navigating to a non-app origin or marketing route never exposes `window.OpenAgentsDesktop` and rejects IPC calls via `isTrustedIpcSender`.
   - Real clicks on popovers/selects/dialogs inside macOS titlebar drag regions never swallow clicks.
