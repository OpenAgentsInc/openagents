# OpenAgents Desktop: Thin Electron Web-Wrapper Architecture Audit & Spec

**Date:** 2026-12-02  
**Status:** Proposed Architecture Specification  
**Reference Audits:** [docs/research/linear/](../research/linear/README.md) (Linear `1.32.8` thin Electron shell), [docs/web/2026-12-02-openagentsinc-ui-package-spec.md](../web/2026-12-02-openagentsinc-ui-package-spec.md) (`@openagentsinc/ui` consolidation)

---

## 1. Executive Summary

Linear Desktop (`1.32.8`, `/Applications/Linear.app`) achieves instant web-velocity iteration with native macOS polish by treating Electron as a **thin native shell** (`app.asar` contains zero web UI bundle) that loads the canonical web app (`https://linear.app/auth/desktop`, backed by Chromium's HTTP cache & Service Worker) and injects a strictly origin-gated `window.ElectronBridge` for native desktop additions (window chrome, dynamic traffic lights, `nativeTheme`, menus, multi-window/tab navigation, haptics, global shortcuts, and terminal launching).

OpenAgents already has a strong Electron foundation in [`apps/desktop/`](../../apps/desktop/), including `titleBarStyle: "hidden"`, opaque `backgroundColor` (zero vibrancy), `contextIsolation: true / sandbox: true`, local `@opencode/sdk/effect` agent execution, local filesystem/git/PTY IDE services, and local Psionic inference. However, today **`apps/desktop/` compiles and bundles a separate fork of the UI (`BareApp.ts`) into `openagents://app/`**, bridged by fragile `window.__oaBare*` globals and an async `initialState` IPC round-trip.

This document audits everything we currently have, identifies **7 concrete architectural gaps**, and specifies a **Hybrid Thin-Wrapper Architecture** tailored for OpenAgents:

1. **One canonical web app (`web/`)** served live from `https://openagents.com` (cached via Chromium HTTP Cache + Service Worker) so UI/UX changes ship instantaneously without cutting an Electron `.dmg` release.
2. **Offline-first packaged fallback (`openagents://app/`)** retained specifically for offline local coding with Psionic / Inkling (`apps/desktop/src/main/psionic/`), automatically used only when the live origin is unreachable or `OA_DESKTOP_OFFLINE=1` is set.
3. **One typed, versioned, origin-gated `window.OpenAgentsDesktop` bridge** (`ElectronBridge`) consumed directly by `web/` via an Effect `DesktopHost` service—eliminating `apps/desktop/src/renderer/main.ts` and `window.__oaBare*` shims.
4. **Linear-class native desktop additions**: synchronous `--oa-desktop-state=` `argv` bootstrap (zero first-frame flicker), dynamic `setWindowButtonPosition`, live `nativeTheme` / High-Contrast push, clean opt-in drag regions, macOS `AppleActionOnDoubleClick`, dock badges, suspend/resume hooks, and optional rate-limited haptics.

---

## 2. Audit of Current OpenAgents Desktop & Web Architecture

Audited against `origin/main` (`30bd2cd3ad`):

### 2.1 What Already Aligns Well with Linear's Model

| Area | Current Files | Status |
| --- | --- | --- |
| **Window Frame & Chrome** | [`apps/desktop/src/main/windows/defaults.ts`](../../apps/desktop/src/main/windows/defaults.ts), [`early.ts`](../../apps/desktop/src/main/windows/early.ts) | Already uses `titleBarStyle: "hidden"`, `trafficLightPosition: { x: 16, y: 16 }` on macOS, `titleBarOverlay` on Windows, `autoHideMenuBar` on Linux, opaque `backgroundColor`, **zero vibrancy**, and persisted window bounds (`window-state.ts`). |
| **Security Sandbox** | [`apps/desktop/src/main/windows/early.ts`](../../apps/desktop/src/main/windows/early.ts), [`csp.ts`](../../apps/desktop/src/main/windows/csp.ts), [`scheme.ts`](../../apps/desktop/src/main/windows/scheme.ts) | `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, strict CSP (`frame-ancestors 'none'`, `object-src 'none'`), `isTrustedIpcSender` check, external links routed to `shell.openExternal`. |
| **Window-First Lazy Boot** | [`apps/desktop/src/main/index.ts`](../../apps/desktop/src/main/index.ts), [`protocol.ts`](../../apps/desktop/src/main/windows/protocol.ts) | Creates `earlyWindow` immediately on `app.whenReady()`, defers heavy `desktop.ts` graph import until initial renderer assets settle, buffers early `IDE_INVOKE` calls. |
| **Native OS Ergonomics** | [`apps/desktop/src/main/menu.ts`](../../apps/desktop/src/main/menu.ts), [`native.ts`](../../apps/desktop/src/main/native.ts), [`updater.ts`](../../apps/desktop/src/main/updater.ts) | Native macOS/Windows app menus, editable/link context menus, background `Notification`s, Finder reveal (`shell.showItemInFolder`), diagnostics export, `electron-updater`. |
| **Local Coding-Agent Additions** | [`apps/desktop/src/main/desktop.ts`](../../apps/desktop/src/main/desktop.ts), [`ide/files.ts`](../../apps/desktop/src/main/ide/files.ts), [`ide/git.ts`](../../apps/desktop/src/main/ide/git.ts), [`ide/terminal.ts`](../../apps/desktop/src/main/ide/terminal.ts), [`psionic/`](../../apps/desktop/src/main/psionic/index.ts) | Full local workspace filesystem, git/worktree operations, PTY terminal manager, local `@opencode/sdk/effect` engine, WorkOS PKCE auth (`auth.ts`), login shell env (`shell-env.ts`), and local Psionic Metal/CUDA inference supervisor. |

### 2.2 Seven Concrete Gaps & Divergences to Fix

#### Gap 1 — Two Divergent Web Apps (`App.ts` vs. `BareApp.ts`) & Bundled-Only Renderer
- **Today:** `web/` has two distinct client apps:
  - [`web/src/client/App.ts`](../../web/src/client/App.ts) (`7,355` lines, built by [`web/vite.config.ts`](../../web/vite.config.ts) with SSR `entry.server.ts`) for OpenAgents Web.
  - [`web/src/client/BareApp.ts`](../../web/src/client/BareApp.ts) (built by [`web/vite.bare.config.ts`](../../web/vite.bare.config.ts) and re-bundled a **second time** by [`apps/desktop/electron.vite.config.ts`](../../apps/desktop/electron.vite.config.ts) into `apps/desktop/out/renderer/`).
- **Problem:** Every UI fix to Desktop requires rebuilding and shipping a new signed Electron `.dmg`/`.zip` binary. Desktop and Web UIs drift over time, and `apps/desktop/package.json` duplicates Tailwind/Vite/renderer build tooling.

#### Gap 2 — Fragile Renderer Glue Shim (`apps/desktop/src/renderer/main.ts`) & Global `window.__oaBare*` Hooks
- **Today:** [`apps/desktop/src/renderer/main.ts`](../../apps/desktop/src/renderer/main.ts) (`137` lines) bridges `window.electron` onto 8 untyped window globals (`__oaDesktopPostMessage`, `__oaBareEvent`, `__oaBareAck`, `__oaBareRpc`, `__oaBareFocus`, `__oaBareInitialCwd`, `__oaBareInitialAppVersion`, `__oaBareInitialColorTheme`) before dynamically importing `web/src/client/entry.bare.ts`.
- **Problem:** Because this glue lives inside `apps/desktop/src/renderer/` rather than `web/`, loading the live hosted web app directly in Electron cannot wire IPC events, shortcuts, or initial state.

#### Gap 3 — Async `initialState` IPC Round-Trip Causes Startup Flicker
- **Today:** [`apps/desktop/src/preload/index.ts`](../../apps/desktop/src/preload/index.ts#L10-L18) calls `ipcRenderer.invoke(OA_IPC.GET_INITIAL_STATE)` asynchronously, and `renderer/main.ts` mutates `data-desktop-os`, `colorTheme`, and `cwd` only after the Promise resolves.
- **Linear's Pattern:** Main process passes a compact JSON state snapshot synchronously via `webPreferences.additionalArguments` (`--oa-desktop-state=<encoded>`). Preload parses `process.argv` synchronously before any script runs, guaranteeing zero theme/chrome flicker on frame 0.

#### Gap 4 — Duplicate Hardcoded Theme Table in `apps/desktop/src/main/windows/defaults.ts` (Already Drifted)
- **Today:** [`apps/desktop/src/main/windows/defaults.ts`](../../apps/desktop/src/main/windows/defaults.ts#L14-L73) maintains a hardcoded `DESKTOP_THEME_WINDOW_COLORS` map of 7 themes that is **missing `institute-noir`** (defaulting to `dark` = `#191919` instead of `#09090a`).
- **Linear's Pattern:** Main process does not hardcode theme tables. The renderer pushes `{ isDarkMode, backgroundColor, symbolColor }` over IPC (`clientThemeChange`) whenever the theme changes; main persists `{ theme.darkMode, theme.backgroundColor, theme.symbolColor }` in SQLite/JSON and applies it directly on next launch.

#### Gap 5 — Brittle 35-Selector `no-drag` CSS + Duplicate 20-Selector `mousedown` Drag Handler
- **Today:** Window dragging is implemented in **two** conflicting places:
  1. [`apps/desktop/src/renderer/electron.css`](../../apps/desktop/src/renderer/electron.css) marks headers `-webkit-app-region: drag` and maintains a 35-selector `no-drag` exclusion list.
  2. [`web/src/client/entry.bare.ts`](../../web/src/client/entry.bare.ts#L33-L68) attaches a global `mousedown` listener with a separate 20-selector exclusion list calling `startNativeWindowDrag()`.
- **Linear's Pattern:** Zero JS `mousedown` drag hacks. In CSS (`@layer base`), `:where(html.electron) * { -webkit-app-region: initial }`, explicit opt-in `html.electron:not(.electron-disable-drag) [data-electron-drag] { -webkit-app-region: drag }`, and `[data-electron-no-drag]` / interactive elements inside drag regions set `-webkit-app-region: no-drag`. Toggling `html.electron-disable-drag` cleanly suspends window drag during resize/DnD/popover interactions.

#### Gap 6 — No Origin-Gated Live-Web Loader or Hybrid Offline Fallback
- **Today:** [`apps/desktop/src/main/windows/scheme.ts`](../../apps/desktop/src/main/windows/scheme.ts) only trusts `openagents://app` (plus `ELECTRON_RENDERER_URL` in unpackaged dev builds). There is no production live-web loader, no website/marketing-route exclusion list, and no offline fallback state machine.

#### Gap 7 — Missing Linear-Class Native Desktop Additions
Comparing [`apps/desktop/src/shared/ipc.ts`](../../apps/desktop/src/shared/ipc.ts) against Linear's `ElectronBridge`:
- No `updateTrafficLightPosition({ x, y })` → `win.setWindowButtonPosition(...)` for dynamic header/tab chrome.
- No `nativeTheme.on("updated")` push (`shouldUseDarkColors`, `shouldUseHighContrastColors`, `shouldDifferentiateWithoutColor`).
- No `titlebarDoubleClick` respecting macOS `systemPreferences.getUserDefault("AppleActionOnDoubleClick", "string")` (`Minimize` vs. `Maximize`).
- No `setDockBadge(text)` (`app.dock.setBadge`), `systemSuspend` / `systemResume` (`powerMonitor`), or `goBack` / `goForward` / `navigationStateChange` events.
- No optional macOS haptic feedback (`50ms` cooldown).

---

## 3. Target Architecture: Hybrid Thin-Wrapper Electron Shell

```mermaid
flowchart TD
  subgraph Main["apps/desktop/src/main (Thin Native Shell + Local Agent Host)"]
    Boot["index.ts + early.ts<br/>BrowserWindow (hidden titleBar, persisted bgColor)<br/>additionalArguments: --oa-desktop-state=..."]
    Origin["Origin & Route Guard<br/>Trusted app origins only<br/>Marketing/auth routes excluded"]
    Offline["Hybrid Loader<br/>1. Live https://openagents.com/app (HTTP Cache + SW)<br/>2. Offline fallback -> openagents://app/"]
    Local["Local Coding-Agent Services<br/>@opencode/sdk/effect, ide/{files,git,terminal}<br/>psionic/, auth.ts, updater.ts, native.ts"]
    Boot --> Origin
    Origin --> Offline
    Main --> Local
  end

  subgraph Preload["apps/desktop/src/preload/index.cjs"]
    Bridge["Origin-verified window.OpenAgentsDesktop<br/>Sync initialState from process.argv<br/>Versioned capability API (bridgeVersion: 1)"]
  end

  subgraph Web["Canonical Web App (web/ + @openagentsinc/ui)"]
    Host["DesktopHost Effect Layer<br/>Detects window.OpenAgentsDesktop<br/>Falls back to WebIdeBridge in plain browser"]
    UI["Single Unified App Shell<br/>Works identically in Browser, Electron, iOS WKWebView"]
    Host --> UI
  end

  Main <--> Preload
  Preload <--> Web
```

### 3.1 Hybrid Loading & Offline Fallback Policy

Unlike Linear (which cannot function without Linear's cloud API), OpenAgents Desktop supports **offline local coding with Psionic / Inkling**. Therefore, our shell uses a **Live-First, Offline-Fallback** strategy:

| Mode | Loaded URL | When Used |
| --- | --- | --- |
| **Development (`pnpm --dir apps/desktop dev`)** | `OA_WEB_ORIGIN` (default `http://localhost:5173`) | Unpackaged dev builds point directly at `web/`'s Vite dev server for instant HMR. |
| **Production Live (Default)** | `https://openagents.com/app` *(overridable in dev/staging via `OA_WEB_ORIGIN`)* | Normal packaged launch. Chromium's HTTP Cache (`Cache_Data`) + Service Worker serve hashed JS/CSS assets locally in `< 100ms`, while new web deploys roll out automatically on next reload/update check—zero `.dmg` rebuild needed for UI changes. |
| **Production Offline Fallback** | `openagents://app/index.html` | Automatically activated if the live origin fails `did-fail-load` (network offline / DNS failure) or if the user enables `OA_DESKTOP_OFFLINE=1`. Serves the last-known-good `web/dist/bare` snapshot packaged inside `app.asar` so local Psionic models & local workspaces always work on airplanes. |
| **Web Update Banner** | In-app reload prompt | When the live web app detects a newer asset manifest (via `WebUpdateWatcher`), clicking "Reload" refreshes the web view cleanly without restarting the Electron main process or dropping local PTY/Psionic sessions. |

### 3.2 Origin & Route Security Boundary (Modeled on Linear `out/preload/index.js`)

Exposing local filesystem, git, PTY, and Psionic IPC to a remote HTTPS origin requires **airtight origin and route gating**:

1. **Exact Allowed App Origins (`ALLOWED_APP_ORIGINS`):**
   - Production: `https://openagents.com` and `openagents://app` (offline fallback).
   - Staging/Dev (non-prod channels only): `https://staging.openagents.com`, `http://localhost:*`, `http://127.0.0.1:*`.
   - Packaged prod builds **ignore** arbitrary `ELECTRON_RENDERER_URL` / `OA_WEB_ORIGIN` environment injection unless explicitly signed for `dev` channel.
2. **Main-Frame + Route Exclusion (`isTrustedAppUrl(url)`):**
   - Preload **only** exposes `window.OpenAgentsDesktop` when `process.isMainFrame === true` AND `isTrustedAppUrl(window.location.href)` is true.
   - Marketing/public routes (`/`, `/pricing`, `/blog`, `/docs`, `/changelog`, `/privacy`, `/terms`, `/api/*`, `/auth/*`) are explicitly excluded from bridge exposure, matching Linear's `websiteRouterMatchers` + `NON_ORGANIZATION_ROOT_PATHS`.
3. **Every `ipcMain.handle` / `ipcMain.on` verifies `isTrustedIpcSender(event)`** against `event.senderFrame.url` using the exact same `isTrustedAppUrl` predicate.
4. **CSP Enforcement:** Keep `installDesktopCspHeaders()` (`script-src 'self' 'wasm-unsafe-eval'`, `object-src 'none'`, `frame-ancestors 'none'`) scoped to both `openagents://app/*` and the live app origin's HTML responses.
5. **External Navigation Lock:** `will-navigate` and `setWindowOpenHandler` deny any non-app origin and delegate `https:`/`http:`/`mailto:` to `shell.openExternal` (with an explicit allowlist exception only for OAuth popup windows that run with `preload: undefined`).

### 3.3 Synchronous Zero-Flash Bootstrap (`--oa-desktop-state=`)

Before creating each `BrowserWindow`, `early.ts` serializes a small, validated bootstrap object into `webPreferences.additionalArguments`:

```ts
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

- `preload/index.cjs` parses `--oa-desktop-state=<encodeURIComponent(JSON)>` **synchronously** on startup (only if `process.isMainFrame && window.origin === parsed.origin`), exposing it immediately as `window.OpenAgentsDesktop.initialState` (no `Promise`!).
- The web app stamps `data-desktop-host="electron"`, `data-desktop-os`, and the initial theme class synchronously before first paint—zero white/gray flash.

### 3.4 Versioned `window.OpenAgentsDesktop` Contract

Replace `window.electron` + `window.__oaBare*` globals with a single versioned, capability-grouped bridge exposed by `apps/desktop/src/preload/index.cjs` and typed in a shared contract package (`web/src/shared/desktop-bridge.ts`):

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

  // 1. Window & Chrome (Linear-inspired)
  readonly window: {
    readonly updateTrafficLightPosition: (pos: { x: number; y: number }) => void
    readonly titlebarDoubleClick: () => void
    readonly setFullScreen: (fullScreen: boolean) => void
    readonly openNewWindow: () => void
    readonly setDockBadge: (text: string) => void
    readonly onFocus: (cb: () => void) => () => void
    readonly onFullScreenChange: (cb: (isFullScreen: boolean) => void) => () => void
  }

  // 2. Theme & OS Accessibility
  readonly theme: {
    readonly reportThemeChange: (theme: {
      id: string
      isDark: boolean
      backgroundColor: string
      symbolColor: string
    }) => void
    readonly onNativeThemeChange: (
      cb: (t: DesktopBootstrapState["nativeTheme"]) => void
    ) => () => void
  }

  // 3. Navigation & Shortcuts
  readonly navigation: {
    readonly goBack: () => void
    readonly goForward: () => void
    readonly onNavigationStateChange: (
      cb: (s: { canGoBack: boolean; canGoForward: boolean }) => void
    ) => () => void
    readonly onShortcut: (cb: (action: string) => void) => () => void
    readonly onDeepLink: (cb: (url: string) => void) => () => void
  }

  // 4. System Lifecycle & Native OS Ergonomics
  readonly native: {
    readonly revealInFileManager: (targetPath: string) => Promise<boolean>
    readonly getPathForFile: (file: File) => string
    readonly performHaptic?: (type: "generic" | "alignment" | "levelChange") => void
    readonly onSystemSuspend: (cb: () => void) => () => void
    readonly onSystemResume: (cb: () => void) => () => void
  }

  // 5. OpenAgents Local Coding-Agent & IDE Superpowers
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

**Backward-compatibility rule:** Because a live web app may occasionally talk to an older installed Electron binary (or vice versa), `web/` ALWAYS feature-detects via `bridge.capabilities` and optional chaining (`bridge.window?.updateTrafficLightPosition?.(...)`), never assuming a newer IPC channel exists without checking `bridgeVersion` or method presence.

### 3.5 Clean Electron Drag-Region Contract

Delete both [`apps/desktop/src/renderer/electron.css`](../../apps/desktop/src/renderer/electron.css) (35-selector `no-drag` list) and `installBackgroundWindowDrag()` in [`web/src/client/entry.bare.ts`](../../web/src/client/entry.bare.ts) (20-selector `mousedown` hack). Replace with 15 lines in `web/src/styles/`:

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

Any top-layer popover, dialog, or drag-and-drop operation simply toggles `document.documentElement.classList.toggle("electron-disable-drag", active)`—completely eliminating macOS `NSWindow` click-swallowing bugs.

---

## 4. Phased Migration Plan (Zero Big-Bang Rewrite)

Each phase ships independently to `main` and leaves `/Applications/OpenAgents.app` working end-to-end at every step:

### Phase 1 — Synchronous Bootstrap, Theme Persistence & Drag Cleanup (`apps/desktop/` + `web/`)
- Add `--oa-desktop-state=` synchronous `additionalArguments` serialization in `apps/desktop/src/main/windows/early.ts` and synchronous parsing in `apps/desktop/src/preload/index.ts`.
- Remove hardcoded `DESKTOP_THEME_WINDOW_COLORS` drift in `apps/desktop/src/main/windows/defaults.ts` (fix missing `institute-noir` `#09090a` immediately) and persist `{ id, isDark, backgroundColor, symbolColor }` pushed from `web/src/ui/Theme.ts`.
- Add `updateTrafficLightPosition`, `titlebarDoubleClick` (`AppleActionOnDoubleClick`), `nativeTheme.on("updated")` push, `setDockBadge`, and `powerMonitor` suspend/resume IPC channels.
- Replace the 35-selector `electron.css` + 20-selector `mousedown` drag handler with `[data-electron-drag]` + `html.electron-disable-drag`.

### Phase 2 — Typed `window.OpenAgentsDesktop` Bridge Inside `web/`
- Define `OpenAgentsDesktopBridge` in `web/src/shared/desktop-bridge.ts`.
- Expose `window.OpenAgentsDesktop` in `apps/desktop/src/preload/index.ts` (keeping `window.electron` as a temporary alias during transition).
- Create a `DesktopHost` Effect service in `web/src/client/services/DesktopHost.ts` that reads `window.OpenAgentsDesktop` when present and cleanly no-ops / delegates to `WebIdeBridge` when running in a standard browser.
- Move the remaining `apps/desktop/src/renderer/main.ts` glue into `web/` so `apps/desktop/src/renderer/` becomes a 5-line entrypoint (or disappears entirely in Phase 4).

### Phase 3 — Unify `App.ts` and `BareApp.ts` Into One Canonical Web App
- Audit the remaining differences between [`web/src/client/App.ts`](../../web/src/client/App.ts) and [`web/src/client/BareApp.ts`](../../web/src/client/BareApp.ts) (routing, auth chrome, sidebar, composer, IDE workbench).
- Converge onto a single canonical client shell in `web/` (consuming `@openagentsinc/ui` per [2026-12-02-openagentsinc-ui-package-spec.md](../web/2026-12-02-openagentsinc-ui-package-spec.md)) that adapts cleanly to `browser`, `electron`, and `ios-wkwebview` host environments via `DesktopHost` / `MobileHost` layers.

### Phase 4 — Live-Web Wrapping (`https://openagents.com/app`) + Offline Fallback
- Implement `isTrustedAppUrl(url)` origin + route allowlist in `apps/desktop/src/main/windows/scheme.ts` and `apps/desktop/src/preload/index.ts`.
- Update `loadRendererWindow()` in `apps/desktop/src/main/windows/early.ts` to load `https://openagents.com/app` (or `OA_WEB_ORIGIN` in dev) first, with automatic fallback to packaged `openagents://app/index.html` on `did-fail-load` or `OA_DESKTOP_OFFLINE=1`.
- Add Service Worker precaching for hashed `@effect/ui` JS/CSS bundles in `web/` so repeat Electron launches load from local cache in `< 100ms` with instant background updates.
- Remove duplicate renderer bundling from `apps/desktop/electron.vite.config.ts` (copying `web/dist/bare` as the offline fallback snapshot during `apps/desktop/script/build.ts` instead of running a second Vite/Tailwind build).

### Phase 5 — Optional Native macOS Tactile Polish
- Add a tiny rate-limited (`50ms` cooldown) macOS haptics bridge (`NSHapticFeedbackManager`) for list snapping / drag-and-drop / agent completion cues.
- Add global macOS floating Command Palette shortcut window (`openCommandMenu` IPC) for instant prompt dispatch from any app.

---

## 5. Verification Gates

Before closing any implementation phase:

1. **Typecheck & unit tests:** `pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test` and `pnpm --dir web verify`.
2. **Real packaged build:** `apps/desktop/build.sh` producing `/Applications/OpenAgents.app` (or `apps/desktop/dist/`), verifying:
   - Zero first-frame white/gray flash on cold launch (Institute Noir `#09090a` frame 0).
   - Live web load + Chromium cache hit on warm launch.
   - Offline launch (Wi-Fi disabled) seamlessly falling back to `openagents://app/` with local Psionic model + local workspace files/git/terminal working end-to-end.
   - Security probe: navigating to a non-app origin or marketing route never exposes `window.OpenAgentsDesktop` and rejects IPC calls via `isTrustedIpcSender`.
   - Real clicks on popovers/selects/dialogs inside macOS titlebar drag regions never swallow clicks.
