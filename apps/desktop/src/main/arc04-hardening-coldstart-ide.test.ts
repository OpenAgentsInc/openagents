// Firm reason: 6 (Comprehensive Vitest verification suite for #14947 ARC-04 desktop sandbox watchdog, artifact CSPRNG CSP nonces, FuseV1/cold-start gates, utilityProcess updater, 28 IDE targets, and batched ideGitDiffAll).
import { EventEmitter } from "node:events"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import vm from "node:vm"
import { afterEach, describe, expect, it, vi } from "vitest"

const { mockWindows, mockIpcHandlers, MockBrowserWindow } = vi.hoisted(() => {
  const mockWindows: Array<MockWin> = []
  const mockIpcHandlers = new Map<string, (...args: Array<unknown>) => unknown>()

  class MockWin {
    static getAllWindows(): Array<MockWin> {
      return mockWindows.filter((w) => !w.destroyed)
    }
    static fromWebContents(): MockWin | null {
      return mockWindows[0] ?? null
    }

    readonly opts: Record<string, unknown>
    destroyed = false
    showCount = 0
    maximizeCount = 0
    private readonly handlers = new Map<string, Array<(...args: Array<unknown>) => void>>()
    private readonly wcHandlers = new Map<string, Array<(...args: Array<unknown>) => void>>()

    readonly webContents = {
      mainFrame: { processId: 10, osProcessId: 2010, url: "openagents://app/index.html" },
      isDestroyed: () => this.destroyed,
      getURL: () => "openagents://app/index.html",
      send: () => {},
      on: (ev: string, fn: (...args: Array<unknown>) => void) => {
        const list = this.wcHandlers.get(ev) ?? []
        list.push(fn)
        this.wcHandlers.set(ev, list)
      },
      removeListener: (ev: string, fn: (...args: Array<unknown>) => void) => {
        const list = this.wcHandlers.get(ev) ?? []
        this.wcHandlers.set(
          ev,
          list.filter((item) => item !== fn)
        )
      },
      setWindowOpenHandler: () => {},
      navigationHistory: { canGoBack: () => false, canGoForward: () => false }
    }

    constructor(opts: Record<string, unknown> = {}) {
      this.opts = opts
      mockWindows.push(this)
    }

    on(ev: string, fn: (...args: Array<unknown>) => void): this {
      const list = this.handlers.get(ev) ?? []
      list.push(fn)
      this.handlers.set(ev, list)
      return this
    }

    once(ev: string, fn: (...args: Array<unknown>) => void): this {
      const wrap = (...args: Array<unknown>) => {
        const list = this.handlers.get(ev) ?? []
        this.handlers.set(
          ev,
          list.filter((item) => item !== wrap)
        )
        fn(...args)
      }
      return this.on(ev, wrap)
    }

    emit(ev: string, ...args: Array<unknown>): void {
      for (const fn of [...(this.handlers.get(ev) ?? [])]) fn(...args)
    }

    show(): void {
      this.showCount += 1
    }

    maximize(): void {
      this.maximizeCount += 1
    }

    isDestroyed(): boolean {
      return this.destroyed
    }

    isMaximized(): boolean {
      return false
    }

    isFullScreen(): boolean {
      return false
    }

    getBounds(): { x: number; y: number; width: number; height: number } {
      return { x: 0, y: 0, width: 1280, height: 800 }
    }

    setBackgroundColor(): void {}
    setTitleBarOverlay(): void {}
    loadURL(): Promise<void> {
      return Promise.resolve()
    }

    destroy(): void {
      this.destroyed = true
      this.emit("closed")
    }
  }

  return { mockWindows, mockIpcHandlers, MockBrowserWindow: MockWin }
})

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getVersion: () => "1.0.0",
    getName: () => "OpenAgents",
    getLocale: () => "en-US",
    getPath: () => os.tmpdir(),
    on: () => {},
    quit: () => {},
    exit: () => {}
  },
  BrowserWindow: MockBrowserWindow,
  clipboard: { writeText: () => {} },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true }),
    showMessageBox: async () => ({ response: 0, checkboxChecked: false })
  },
  globalShortcut: { register: () => true, unregister: () => {} },
  ipcMain: {
    handle: (ch: string, fn: (...args: Array<unknown>) => unknown) => {
      mockIpcHandlers.set(ch, fn)
    },
    removeHandler: (ch: string) => {
      mockIpcHandlers.delete(ch)
    },
    on: () => {}
  },
  Menu: { buildFromTemplate: () => ({ popup: () => {} }), setApplicationMenu: () => {} },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  nativeTheme: {
    themeSource: "dark" as "system" | "light" | "dark",
    shouldUseDarkColors: true,
    shouldUseHighContrastColors: false,
    on: () => {}
  },
  Notification: { isSupported: () => false },
  powerMonitor: { on: () => {} },
  protocol: {
    handle: () => {},
    isProtocolHandled: () => false,
    registerSchemesAsPrivileged: () => {}
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, "utf8"),
    decryptString: (b: Buffer) => b.toString("utf8")
  },
  screen: {
    getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1440, height: 900 } }],
    getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }),
    getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } })
  },
  session: { defaultSession: { webRequest: { onHeadersReceived: vi.fn() } } },
  shell: { openExternal: async () => {}, openPath: async () => "", showItemInFolder: () => {} },
  systemPreferences: { getColor: () => "#ffffff", getUserDefault: () => "Maximize" }
}))

vi.mock("electron-updater", () => ({
  default: {
    autoUpdater: {
      autoDownload: false,
      autoInstallOnAppQuit: false,
      on: () => {},
      checkForUpdates: async () => null,
      quitAndInstall: () => {}
    }
  }
}))

import { getConfig as getElectronBuilderConfig } from "../../electron-builder.config.ts"
import electronViteConfig, { shouldEnableDesktopBytecode } from "../../electron.vite.config.ts"
import { createDesktopMcpAppPreloadSurface } from "../preload/index.ts"
import { OA_IPC } from "../shared/ipc.ts"
import {
  buildArtifactSandboxCsp,
  DesktopArtifactStore,
  generateArtifactCspNonce,
  sanitizeUntrustedArtifactHtml,
  serveArtifactProtocolRequest,
  serveWorkspaceContextArtifactRequest
} from "./artifacts/artifactProtocol.ts"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import {
  buildExternalAppLaunchPlan,
  detectInstalledExternalApps,
  EXTERNAL_APP_CATALOG,
  findNearestXcodeProjectOrWorkspace
} from "./files/apps.ts"
import {
  commitGitChanges,
  getGitDiffAll,
  initGitRepository,
  MAX_GIT_DIFF_ALL_CONCURRENCY,
  parseUnifiedMultiFileDiff,
  stageGitFile
} from "./ide/git.ts"
import { handleIdeInvokeWithContext } from "./ipc/ideInvokeHandlers.ts"
import {
  DesktopMcpAppRegistry,
  getSharedDesktopMcpAppRegistry,
  serveMcpAppProtocolRequest
} from "./mcp/mcpAppProtocol.ts"
import {
  DesktopMcpAppWatchdog,
  isAllowedArtifactNavigationUrl,
  isMcpAppSourceUrl,
  type McpAppTerminationRecord
} from "./mcp/mcpAppWatchdog.ts"
import { packDirectoryToTarGz } from "./updater/streamingArchive.ts"
import {
  downloadAndUnpackAppUpdate,
  resolveStreamingUpdaterWorkerPath,
  type UtilityProcessApiLike
} from "./updater/streamingUpdater.ts"
import {
  createEarlyWindow,
  EARLY_WINDOW_READY_TO_SHOW_FALLBACK_MS,
  handleGrantMcpSubframeGestureIpc,
  handleRegisterInlineMcpAppHtmlIpc,
  resetEarlyWindowsForTests
} from "./windows/early.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  mockWindows.length = 0
  mockIpcHandlers.clear()
  resetEarlyWindowsForTests()
  getSharedDesktopMcpAppRegistry().clear()
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("ARC-04 Desktop Hardening, Cold-Start Gates, UtilityProcess Updater & 28-IDE Handoffs (#14947)", () => {
  it("prevents host typing from disarming focus-theft detection, kills >4 unactivated guest keystrokes, and registers inline MCP HTML as oa-mcp-app://", async () => {
    let nowMs = 1_000
    const killedPids: Array<number> = []
    const registry = new DesktopMcpAppRegistry()
    const focusUrl = registry.registerPanel({
      namespace: "sandbox",
      panelId: "focus-rogue",
      title: "Rogue Focus",
      htmlBody: "<div>Focus</div>"
    })
    const keyloggerUrl = registry.registerPanel({
      namespace: "sandbox",
      panelId: "keystroke-thief",
      title: "Keystroke Thief",
      htmlBody: "<input />"
    })

    const watchdog = new DesktopMcpAppWatchdog({
      registry,
      now: () => nowMs,
      killProcess: (pid) => {
        killedPids.push(pid)
        return true
      }
    })

    const wcEvents = new Map<string, (...args: Array<unknown>) => void>()
    const ipcSent: Array<McpAppTerminationRecord> = []
    const mainFrame = {
      processId: 10,
      osProcessId: 2010,
      url: "openagents://app/index.html",
      framesInSubtree: [
        { processId: 71, osProcessId: 9071, url: focusUrl },
        { processId: 72, osProcessId: 9072, url: keyloggerUrl }
      ]
    }
    let focusedFrame: { processId: number; osProcessId: number; url: string } = mainFrame

    const detach = watchdog.attachToHostWindow({
      isDestroyed: () => false,
      focus: () => {},
      webContents: {
        getURL: () => "openagents://app/index.html",
        mainFrame,
        get focusedFrame() {
          return focusedFrame
        },
        send: (_ch: string, payload: unknown) => ipcSent.push(payload as McpAppTerminationRecord),
        on: (ev: string, fn: (...args: Array<unknown>) => void) => wcEvents.set(ev, fn),
        removeListener: (ev: string) => wcEvents.delete(ev)
      }
    })

    // 1. User types continuously in host mainFrame: MUST NOT grant user-gesture grace to MCP subframes!
    for (let i = 0; i < 4; i++) {
      nowMs += 40
      focusedFrame = mainFrame
      wcEvents.get("before-input-event")?.({}, { type: "keyDown" })
      wcEvents.get("input-event")?.({}, { type: "rawKeyDown" })
      focusedFrame = mainFrame.framesInSubtree[0]!
      wcEvents.get("focused-frame-changed")?.({ frame: focusedFrame })
    }
    expect(killedPids).toContain(9071)
    expect(ipcSent.some((r) => r.reason === "focus_theft_loop")).toBe(true)

    // 2. Single unsolicited focus steal (1 <= 3) followed by >4 unactivated keyDown events -> immediate SIGKILL!
    nowMs += 1_000
    focusedFrame = mainFrame.framesInSubtree[1]!
    wcEvents.get("focused-frame-changed")?.({ frame: focusedFrame })
    expect(killedPids).not.toContain(9072)

    for (let k = 1; k <= 4; k++) {
      nowMs += 30
      wcEvents.get("input-event")?.({}, { type: "keyDown", frame: focusedFrame })
    }
    expect(killedPids).not.toContain(9072)

    nowMs += 30 // 5th unactivated keystroke -> SIGKILL + quarantine!
    wcEvents.get("input-event")?.({}, { type: "keyDown", frame: focusedFrame })
    expect(killedPids).toContain(9072)
    expect(
      ipcSent.some(
        (r) =>
          r.frameUrl === keyloggerUrl &&
          r.reason === "unactivated_keystroke_capture" &&
          r.sigkillSent === true &&
          r.quarantined === true
      )
    ).toBe(true)

    // 3. Explicit pointer gesture IPC grants 250ms grace & activates typing without false-positive kill
    const legitUrl = registry.registerPanel({
      namespace: "sandbox",
      panelId: "legit-input",
      title: "Legit Input",
      htmlBody: "<input />"
    })
    const legitFrame = { processId: 73, osProcessId: 9073, url: legitUrl }
    mainFrame.framesInSubtree.push(legitFrame)

    const trustedEvent = { senderFrame: mainFrame, sender: { mainFrame } }
    const untrustedEvent = { senderFrame: legitFrame, sender: { mainFrame } }
    expect(handleGrantMcpSubframeGestureIpc(untrustedEvent, legitUrl, watchdog).ok).toBe(false)
    expect(handleGrantMcpSubframeGestureIpc(trustedEvent, legitUrl, watchdog).ok).toBe(true)

    nowMs += 50
    focusedFrame = legitFrame
    wcEvents.get("focused-frame-changed")?.({ frame: legitFrame })
    for (let k = 0; k < 12; k++) {
      nowMs += 100
      wcEvents.get("input-event")?.({}, { type: "keyDown", frame: legitFrame })
    }
    expect(killedPids).not.toContain(9073)
    detach()

    // 4. registerInlineMcpAppHtml registers inline HTML as OOP oa-mcp-app:// URL (never about:srcdoc)
    expect(
      handleRegisterInlineMcpAppHtmlIpc(untrustedEvent, { html: "<p>bad</p>" }, registry).ok
    ).toBe(false)
    const regRes = handleRegisterInlineMcpAppHtmlIpc(
      trustedEvent,
      { namespace: "widgets", panelId: "chart-1", title: "Chart", html: "<div>Chart</div>" },
      registry
    )
    expect(regRes).toEqual({
      ok: true,
      url: "oa-mcp-app://panel/widgets/chart-1",
      frameUrl: "oa-mcp-app://panel/widgets/chart-1",
      namespace: "widgets",
      panelId: "chart-1"
    })
    const servedInline = serveMcpAppProtocolRequest(regRes.url!, registry)
    expect(servedInline.status).toBe(200)
    expect(await servedInline.text()).toContain("<div>Chart</div>")

    const invokedChannels: Array<string> = []
    const preload = createDesktopMcpAppPreloadSurface({
      invoke: async (ch, arg) => {
        invokedChannels.push(ch)
        return ch === OA_IPC.REGISTER_INLINE_MCP_APP_HTML
          ? handleRegisterInlineMcpAppHtmlIpc(trustedEvent, arg, registry)
          : handleGrantMcpSubframeGestureIpc(trustedEvent, arg, watchdog)
      },
      on: () => {},
      removeListener: () => {}
    })
    const viaPreload = await preload.registerInlineMcpAppHtml({ html: "<b>Inline</b>" })
    expect(viaPreload.ok).toBe(true)
    expect(viaPreload.url?.startsWith("oa-mcp-app://panel/inline/")).toBe(true)
    await preload.grantMcpSubframeGesture("widgets/chart-1")
    expect(invokedChannels).toEqual([
      OA_IPC.REGISTER_INLINE_MCP_APP_HTML,
      OA_IPC.MCP_APP_GRANT_SUBFRAME_GESTURE
    ])
  })

  it("hardens oa-artifact:// with 128-bit CSPRNG script nonces, zero-network headers, 12-pass scrubber, OOP SIGKILL watchdog, and secret-input taint observer", async () => {
    const n1 = generateArtifactCspNonce()
    const n2 = generateArtifactCspNonce()
    expect(Buffer.from(n1, "base64").length).toBe(16)
    expect(n1).not.toBe(n2)

    const csp = buildArtifactSandboxCsp({ forMeta: false, nonce: n1 })
    expect(csp).toContain(`script-src 'nonce-${n1}'`)
    expect(csp).not.toContain("script-src 'unsafe-inline'")

    // 12-pass quote/entity-aware scrubber defeats nested tag reconstruction & entity-encoded attributes
    const nestedAttack = [
      '<ba<base>se href="https://attacker.example.test/">',
      '<meta http&#x2d;equiv="Content-Security-Policy" content="default-src *">',
      '<script sr&#x63;="https://evil.example.test/b.js"></script>',
      '<div data-angle=">"><iframe src="https://evil.example.test/frame"></iframe></div>',
      "<p>Safe Content</p>"
    ].join("")
    const scrubbed = sanitizeUntrustedArtifactHtml(nestedAttack)
    expect(scrubbed).not.toMatch(/<(?:base|meta|script|iframe)\b/i)
    expect(scrubbed).not.toContain("http-equiv")
    expect(scrubbed).not.toContain("evil.example.test")
    expect(scrubbed).toContain("<p>Safe Content</p>")

    const store = new DesktopArtifactStore()
    try {
      const created = await store.createOrUpdate({
        id: "demo-widget",
        title: "Widget",
        kind: "html",
        rawSource:
          '<script nonce="attacker-spoof" type="module">window.__ok = 1;</script><input type="password" name="user_secret" />'
      })

      expect(created.version.rewrittenHtml).toContain(
        `<script nonce="${created.version.cspNonce}" type="module">window.__ok = 1;</script>`
      )
      expect(created.version.rewrittenHtml).not.toContain("attacker-spoof")
      expect(created.version.rewrittenHtml).toContain(
        '<meta http-equiv="Connection-Allowlist" content="()" />'
      )
      expect(created.version.rewrittenHtml).toContain('<meta name="referrer" content="no-referrer" />')

      // Same-process frame metadata is rejected with 403 via verifyArtifactFrameProcessIsolation
      const deniedSameProc = serveArtifactProtocolRequest(created.previewUrl, store, {
        frameProcessId: 10,
        appPageProcessId: 10
      })
      expect(deniedSameProc.status).toBe(403)
      expect(deniedSameProc.headers.get("Connection-Allowlist")).toBe("()")
      expect(deniedSameProc.headers.get("Referrer-Policy")).toBe("no-referrer")

      // Out-of-process frame metadata succeeds with matching CSPRNG nonce header
      const res = serveArtifactProtocolRequest(created.previewUrl, store, {
        frameProcessId: 88,
        appPageProcessId: 10
      })
      expect(res.status).toBe(200)
      expect(res.headers.get("Connection-Allowlist")).toBe("()")
      expect(res.headers.get("Referrer-Policy")).toBe("no-referrer")
      expect(res.headers.get("Content-Security-Policy")).toContain(
        `script-src 'nonce-${created.version.cspNonce}'`
      )

      //Workspace context artifact also emits Connection-Allowlist + Referrer-Policy + per-render nonce
      const wsDir = makeTempDir("oa-arc04-ws-")
      const artDir = path.join(wsDir, ".context", "artifacts", "card")
      fs.mkdirSync(artDir, { recursive: true })
      fs.writeFileSync(path.join(artDir, "index.html"), "<script>1+1</script><p>Card</p>", "utf8")
      const wsRes = await serveWorkspaceContextArtifactRequest({
        frameProcessId: 91,
        appPageProcessId: 10,
        workspaceDir: wsDir,
        artifactSubpath: "card/index.html"
      })
      expect(wsRes.status).toBe(200)
      expect(wsRes.headers.get("Connection-Allowlist")).toBe("()")
      expect(wsRes.headers.get("Referrer-Policy")).toBe("no-referrer")
      expect(wsRes.headers.get("Content-Security-Policy")).not.toContain("script-src 'unsafe-inline'")

      // Execute the injected bootstrap script in a simulated DOM to verify secret-input taint postMessage
      const bootstrapMatch = /<script nonce="[^"]+">(\(function\(\)\{try\{[\s\S]*?\}\)\(\);)<\/script>/.exec(
        created.version.rewrittenHtml
      )
      expect(bootstrapMatch?.[1]).toBeTruthy()

      const postedMessages: Array<unknown> = []
      let observerCb: ((records: Array<unknown>) => void) | undefined
      const makeInputNode = (attrs: Record<string, string>) => ({
        nodeType: 1,
        tagName: "INPUT",
        getAttribute: (k: string) => attrs[k] ?? null
      })
      const docRoot = {
        attrs: {} as Record<string, string>,
        setAttribute(k: string, v: string) {
          this.attrs[k] = v
        },
        querySelectorAll: () => [] as Array<unknown>
      }
      const sandboxWin: Record<string, unknown> = {
        parent: {
          postMessage: (msg: unknown) => postedMessages.push(msg)
        },
        document: {
          readyState: "complete",
          documentElement: docRoot,
          addEventListener: () => {}
        },
        MutationObserver: class {
          constructor(cb: (records: Array<unknown>) => void) {
            observerCb = cb
          }
          observe() {}
          disconnect() {}
        }
      }
      sandboxWin["window"] = sandboxWin
      vm.runInNewContext(bootstrapMatch![1]!, sandboxWin)
      expect(postedMessages).toHaveLength(0)

      const fireObserver = observerCb as ((records: Array<unknown>) => void) | undefined
      fireObserver?.([
        {
          type: "childList",
          addedNodes: [makeInputNode({ type: "text", name: "secret_api_key" })]
        }
      ])
      expect(postedMessages).toEqual([{ type: "oa:secret-input-taint", tainted: true }])
      expect(docRoot.attrs["data-oa-secret-input-taint"]).toBe("true")

      // Watchdog covers oa-artifact:// subframes with OOP SIGKILL + quarantine
      expect(isMcpAppSourceUrl(created.previewUrl)).toBe(true)
      expect(isAllowedArtifactNavigationUrl("oa-artifact://preview/demo-widget?v=2")).toBe(true)
      expect(isAllowedArtifactNavigationUrl("https://evil.example.test/exfil")).toBe(false)

      const killedArtifactPids: Array<number> = []
      const watchdog = new DesktopMcpAppWatchdog({
        killProcess: (pid) => {
          killedArtifactPids.push(pid)
          return true
        }
      })
      expect(
        watchdog.handleNavigationAttempt({
          sourceFrameUrl: created.previewUrl,
          targetUrl: "oa-artifact://preview/demo-widget?v=2",
          guestOsPid: 9555,
          frameProcessId: 95,
          hostProcessId: 10,
          hostOsPid: 2010
        }).allowed
      ).toBe(true)

      const escapeAttempt = watchdog.handleNavigationAttempt({
        sourceFrameUrl: created.previewUrl,
        targetUrl: "https://evil.example.test/exfil",
        guestOsPid: 9555,
        frameProcessId: 95,
        hostProcessId: 10,
        hostOsPid: 2010
      })
      expect(escapeAttempt.allowed).toBe(false)
      expect(escapeAttempt.terminated?.sigkillSent).toBe(true)
      expect(killedArtifactPids).toEqual([9555])

      const postQuarantineRes = serveArtifactProtocolRequest(created.previewUrl, store)
      expect(postQuarantineRes.headers.get("X-MCP-App-Terminated")).toBe("1")
    } finally {
      await store.dispose()
    }
  })

  it("enforces FuseV1 bits, V8 bytecodePlugin gating, ready-to-show + 300ms window reveal, and utilityProcess streamingUpdater", async () => {
    const prevChannel = process.env["OA_CHANNEL"]
    const prevNodeEnv = process.env["NODE_ENV"]
    const prevBytecode = process.env["OA_DESKTOP_BYTECODE"]
    try {
      process.env["OA_CHANNEL"] = "prod"
      const builderCfg = getElectronBuilderConfig()
      expect(builderCfg.electronFuses).toMatchObject({
        enableCookieEncryption: true,
        runAsNode: false,
        enableNodeOptionsEnvironmentVariable: false,
        enableNodeCliInspectArguments: false,
        enableEmbeddedAsarIntegrityValidation: true,
        onlyLoadAppFromAsar: true
      })

      // V8 bytecode plugin enabled in production builds, disabled in dev/test or OA_DESKTOP_BYTECODE=0
      expect(
        shouldEnableDesktopBytecode({
          command: "build",
          isDevBuild: false,
          env: { NODE_ENV: "production" }
        })
      ).toBe(true)
      expect(
        shouldEnableDesktopBytecode({
          command: "build",
          isDevBuild: false,
          env: { NODE_ENV: "production", OA_DESKTOP_BYTECODE: "0" }
        })
      ).toBe(false)
      expect(
        shouldEnableDesktopBytecode({
          command: "serve",
          isDevBuild: true,
          env: { NODE_ENV: "development" }
        })
      ).toBe(false)

      process.env["NODE_ENV"] = "production"
      delete process.env["OA_DESKTOP_BYTECODE"]
      const prodVite = (electronViteConfig as (env: { command: "build" | "serve"; mode: string }) => {
        main?: { plugins?: ReadonlyArray<{ name?: string }>; build?: { sourcemap?: unknown } }
        preload?: { plugins?: ReadonlyArray<{ name?: string }>; build?: { sourcemap?: unknown } }
      })({ command: "build", mode: "production" })
      expect(prodVite.preload?.plugins?.some((p) => p?.name === "vite:bytecode")).toBe(true)
      expect(prodVite.main?.plugins?.some((p) => p?.name === "vite:bytecode")).toBe(true)
      expect(prodVite.preload?.build?.sourcemap).toBe(false)

      process.env["OA_DESKTOP_BYTECODE"] = "0"
      const noBytecodeVite = (electronViteConfig as (env: { command: "build" | "serve"; mode: string }) => {
        preload?: { plugins?: ReadonlyArray<{ name?: string }>; build?: { sourcemap?: unknown } }
      })({ command: "build", mode: "production" })
      expect(noBytecodeVite.preload?.plugins?.some((p) => p?.name === "vite:bytecode")).toBe(false)
      expect(noBytecodeVite.preload?.build?.sourcemap).toBe(true)
    } finally {
      if (prevChannel === undefined) delete process.env["OA_CHANNEL"]
      else process.env["OA_CHANNEL"] = prevChannel
      if (prevNodeEnv === undefined) delete process.env["NODE_ENV"]
      else process.env["NODE_ENV"] = prevNodeEnv
      if (prevBytecode === undefined) delete process.env["OA_DESKTOP_BYTECODE"]
      else process.env["OA_DESKTOP_BYTECODE"] = prevBytecode
    }

    // ready-to-show atomic reveal + bounded 300ms safety fallback
    vi.useFakeTimers()
    try {
      const winA = createEarlyWindow() as unknown as InstanceType<typeof MockBrowserWindow>
      expect(winA.opts["show"]).toBe(false)
      expect(winA.opts["paintWhenInitiallyHidden"]).toBe(true)
      expect(winA.opts["backgroundColor"]).toBe("#000000")
      expect(winA.showCount).toBe(0)

      winA.emit("ready-to-show")
      expect(winA.showCount).toBe(1)
      vi.advanceTimersByTime(EARLY_WINDOW_READY_TO_SHOW_FALLBACK_MS + 100)
      expect(winA.showCount).toBe(1) // atomic: never calls show() twice

      resetEarlyWindowsForTests()
      const winB = createEarlyWindow() as unknown as InstanceType<typeof MockBrowserWindow>
      expect(winB.showCount).toBe(0)
      vi.advanceTimersByTime(EARLY_WINDOW_READY_TO_SHOW_FALLBACK_MS)
      expect(winB.showCount).toBe(1) // 300ms safety fallback reveals headless/mock windows cleanly
    } finally {
      vi.useRealTimers()
    }

    // Worker path resolution prefers compiled .js before .ts
    const fakeDistDir = makeTempDir("oa-worker-res-")
    const jsWorker = path.join(fakeDistDir, "streamingUpdateWorker.js")
    fs.writeFileSync(jsWorker, "// compiled", "utf8")
    const resolvedJs = resolveStreamingUpdaterWorkerPath(
      new URL(`file://${path.join(fakeDistDir, "index.js")}`).href
    )
    expect(resolvedJs).toEqual({ workerPath: jsWorker, isTypeScript: false })
    const resolvedTs = resolveStreamingUpdaterWorkerPath()
    expect(resolvedTs?.workerPath.endsWith("streamingUpdateWorker.ts")).toBe(true)
    expect(resolvedTs?.isTypeScript).toBe(true)

    // utilityProcess.fork streamingUpdater strips ELECTRON_RUN_AS_NODE & NODE_OPTIONS + pure Node fallback
    const forkCalls: Array<{
      modulePath: string
      args?: Array<string>
      options?: Record<string, unknown>
    }> = []
    const mockUtilityProcess: UtilityProcessApiLike = {
      fork: (modulePath, args, options) => {
        forkCalls.push({ modulePath, args, options: options as Record<string, unknown> })
        const emitter = new EventEmitter()
        queueMicrotask(() => {
          emitter.emit("message", {
            type: "progress",
            progress: { downloadedBytes: 512, contentLength: 1024 }
          })
          emitter.emit("message", {
            type: "done",
            result: {
              extractedAppDir: "/tmp/staged/app",
              downloadedBytes: 1024,
              sha256Hex: "a".repeat(64),
              extractedFiles: 3
            }
          })
          emitter.emit("exit", 0)
        })
        return emitter
      }
    }

    const prevRunAsNode = process.env["ELECTRON_RUN_AS_NODE"]
    const prevNodeOpts = process.env["NODE_OPTIONS"]
    process.env["ELECTRON_RUN_AS_NODE"] = "1"
    process.env["NODE_OPTIONS"] = "--inspect"
    try {
      const progressBytes: Array<number> = []
      const forkedResult = await downloadAndUnpackAppUpdate({
        archiveUrl: "https://updates.openagents.com/OpenAgents.app.tar.gz",
        stagingDir: "/tmp/staged",
        expectedSha256Hex: "a".repeat(64),
        runInSubprocess: true,
        utilityProcessImpl: mockUtilityProcess,
        onProgress: ({ downloadedBytes }) => progressBytes.push(downloadedBytes)
      })
      expect(forkedResult.extractedFiles).toBe(3)
      expect(progressBytes).toEqual([512])
      expect(forkCalls).toHaveLength(1)
      const forkedEnv = forkCalls[0]?.options?.["env"] as Record<string, unknown>
      expect(forkedEnv["ELECTRON_RUN_AS_NODE"]).toBeUndefined()
      expect(forkedEnv["NODE_OPTIONS"]).toBeUndefined()
    } finally {
      if (prevRunAsNode === undefined) delete process.env["ELECTRON_RUN_AS_NODE"]
      else process.env["ELECTRON_RUN_AS_NODE"] = prevRunAsNode
      if (prevNodeOpts === undefined) delete process.env["NODE_OPTIONS"]
      else process.env["NODE_OPTIONS"] = prevNodeOpts
    }
  })

  it("detects 28 IDE/terminal targets across OSes, formats :line:col & .xcworkspace handoffs, and batches ideGitDiffAll with <=6 concurrency", async () => {
    const http = await import("node:http")

    // Pure Node fallback when utilityProcess is absent
    const srcApp = path.join(makeTempDir("oa-arc04-app-"), "OpenAgents.app")
    fs.mkdirSync(srcApp, { recursive: true })
    fs.writeFileSync(path.join(srcApp, "Info.plist"), "<plist/>", "utf8")
    const packed = await packDirectoryToTarGz({ sourceDir: srcApp, archiveRootName: "OpenAgents.app" })
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/gzip" })
      res.end(packed.buffer)
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as { port: number }).port
    try {
      const staging = makeTempDir("oa-arc04-stage-")
      const fallbackRes = await downloadAndUnpackAppUpdate({
        archiveUrl: `http://127.0.0.1:${port}/OpenAgents.app.tar.gz`,
        stagingDir: staging,
        expectedSha256Hex: packed.sha256Hex,
        runInSubprocess: true,
        utilityProcessImpl: null
      })
      expect(fallbackRes.sha256Hex).toBe(packed.sha256Hex)
      expect(fs.existsSync(path.join(fallbackRes.extractedAppDir, "Info.plist"))).toBe(true)
    } finally {
      server.close()
    }

    // 28+ developer targets across macOS, Linux, and Windows
    expect(EXTERNAL_APP_CATALOG.length).toBeGreaterThanOrEqual(28)
    const macDetected = detectInstalledExternalApps({
      platform: "darwin",
      existsSyncImpl: () => true,
      env: { PATH: "" }
    })
    expect(macDetected.length).toBe(28)
    for (const requiredId of [
      "cursor", "vscode", "vscode-insiders", "vscodium", "zed", "windsurf",
      "xcode", "sublime", "nova", "bbedit", "fleet", "idea", "webstorm",
      "pycharm", "goland", "rustrover", "clion", "android-studio", "neovide",
      "ghostty", "iterm", "warp", "kitty", "alacritty", "wezterm", "terminal", "finder"
    ]) {
      expect(macDetected.some((a) => a.id === requiredId), `missing ${requiredId}`).toBe(true)
    }

    const linuxDetected = detectInstalledExternalApps({
      platform: "linux",
      env: { PATH: "/usr/bin" },
      accessSyncImpl: () => undefined
    })
    expect(linuxDetected.length).toBeGreaterThanOrEqual(20)
    expect(linuxDetected.some((a) => a.id === "files")).toBe(true)

    const winDetected = detectInstalledExternalApps({
      platform: "win32",
      env: { PATH: "C:\\bin" },
      accessSyncImpl: () => undefined
    })
    expect(winDetected.some((a) => a.id === "explorer")).toBe(true)
    expect(winDetected.some((a) => a.id === "vscode-insiders")).toBe(true)

    // :line:col goto formatting across editor families
    const ws = makeTempDir("oa-arc04-ide-")
    const iosDir = path.join(ws, "ios")
    const swiftSrc = path.join(iosDir, "Sources", "Feature.swift")
    fs.mkdirSync(path.dirname(swiftSrc), { recursive: true })
    fs.mkdirSync(path.join(iosDir, "Demo.xcodeproj"), { recursive: true })
    fs.mkdirSync(path.join(iosDir, "Demo.xcworkspace"), { recursive: true })
    fs.writeFileSync(swiftSrc, "struct Feature {}\n", "utf8")

    const linuxOpts = {
      line: 42,
      column: 9,
      workspaceRoot: ws,
      platform: "linux" as const,
      env: { PATH: "/usr/bin" },
      accessSyncImpl: () => undefined
    }
    for (const [id, bin] of [
      ["vscode", "/usr/bin/code"],
      ["code-insiders", "/usr/bin/code-insiders"],
      ["codium", "/usr/bin/codium"],
      ["cursor", "/usr/bin/cursor"],
      ["windsurf", "/usr/bin/windsurf"]
    ] as const) {
      const plan = buildExternalAppLaunchPlan(id, swiftSrc, linuxOpts)
      expect(plan).toEqual({
        ok: true,
        steps: [{ command: bin, args: ["--goto", `${swiftSrc}:42:9`] }]
      })
    }

    expect(buildExternalAppLaunchPlan("zed", swiftSrc, linuxOpts)).toEqual({
      ok: true,
      steps: [{ command: "/usr/bin/zed", args: [`${swiftSrc}:42:9`] }]
    })
    expect(buildExternalAppLaunchPlan("subl", swiftSrc, linuxOpts)).toEqual({
      ok: true,
      steps: [{ command: "/usr/bin/subl", args: [`${swiftSrc}:42:9`] }]
    })
    for (const jb of ["idea", "webstorm", "goland", "rustrover", "pycharm", "clion"] as const) {
      expect(buildExternalAppLaunchPlan(jb, swiftSrc, linuxOpts)).toEqual({
        ok: true,
        steps: [{ command: `/usr/bin/${jb}`, args: ["--line", "42", swiftSrc] }]
      })
    }

    // Xcode walks ancestors up to workspaceRoot, prefers .xcworkspace over .xcodeproj, then runs xed --line
    expect(findNearestXcodeProjectOrWorkspace(swiftSrc, ws)).toBe(
      path.join(iosDir, "Demo.xcworkspace")
    )
    const xcodePlan = buildExternalAppLaunchPlan("xcode", swiftSrc, {
      line: 42,
      workspaceRoot: ws,
      platform: "darwin"
    })
    expect(xcodePlan).toEqual({
      ok: true,
      steps: [
        { command: "open", args: ["-a", "Xcode", path.join(iosDir, "Demo.xcworkspace")] },
        { command: "xed", args: ["--line", "42", swiftSrc] }
      ]
    })

    // Batched ideGitDiffAll: single git diff parse + bounded concurrency <= 6 for untracked files
    const repo = makeTempDir("oa-arc04-git-")
    expect((await initGitRepository(repo)).ok).toBe(true)
    fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 1\n", "utf8")
    fs.writeFileSync(path.join(repo, "b.ts"), "export const b = 1\n", "utf8")
    await stageGitFile(repo, "a.ts")
    await stageGitFile(repo, "b.ts")
    fs.writeFileSync(path.join(repo, ".git/config"), `${fs.readFileSync(path.join(repo, ".git/config"), "utf8")}\n[user]\n\tname = Test\n\temail = test@openagents.com\n`)
    expect((await commitGitChanges(repo, "initial")).ok).toBe(true)

    fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 2\n", "utf8")
    fs.writeFileSync(path.join(repo, "b.ts"), "export const b = 3\n", "utf8")
    await stageGitFile(repo, "b.ts")
    for (let u = 0; u < 18; u++) {
      fs.writeFileSync(path.join(repo, `untracked-${u}.ts`), `export const u = ${u}\n`, "utf8")
    }

    let inFlight = 0
    let peakConcurrency = 0
    const realDiffAll = await getGitDiffAll(repo, {
      readUntrackedPatchImpl: async (_root, rel) => {
        inFlight += 1
        peakConcurrency = Math.max(peakConcurrency, inFlight)
        await new Promise((r) => setTimeout(r, 5))
        inFlight -= 1
        return `diff --git a/${rel} b/${rel}\n+++ b/${rel}\n+untracked\n`
      }
    })
    expect(realDiffAll.ok).toBe(true)
    expect(peakConcurrency).toBeLessThanOrEqual(MAX_GIT_DIFF_ALL_CONCURRENCY)
    expect(peakConcurrency).toBeGreaterThan(1)
    expect(realDiffAll.diffs["a.ts"]).toContain("+export const a = 2")
    expect(realDiffAll.diffs["b.ts"]).toContain("+export const b = 3")
    expect(Object.keys(realDiffAll.diffs).length).toBe(20)

    // Verify git process count stays <= 3 (never 250) and ideGitDiffAll routes via handleIdeInvokeWithContext
    let gitSpawnCount = 0
    const counted = await getGitDiffAll(repo, {
      runGitImpl: async (_cwd, args) => {
        gitSpawnCount += 1
        if (args[1] === "diff" && !args.includes("--cached")) {
          return {
            ok: true,
            stdout: Array.from(
              { length: 250 },
              (_, i) => `diff --git a/f${i}.ts b/f${i}.ts\n--- a/f${i}.ts\n+++ b/f${i}.ts\n@@ -1 +1 @@\n-old\n+new${i}\n`
            ).join(""),
            stderr: ""
          }
        }
        return { ok: true, stdout: "", stderr: "" }
      }
    })
    expect(gitSpawnCount).toBeLessThanOrEqual(3)
    expect(Object.keys(counted.diffs).length).toBe(250)
    expect(parseUnifiedMultiFileDiff('diff --git "a/sp ace.ts" "b/sp ace.ts"\n--- "a/sp ace.ts"\n+++ "b/sp ace.ts"\n@@ -1 +1 @@\n-1\n+2\n')["sp ace.ts"]).toContain("+2")

    const fakeRt = {
      activeCwd: repo,
      prefs: { preferredEditor: "vscode" },
      localModels: { handleInvoke: async () => null }
    } as unknown as DesktopRuntime
    const ipcDiffAll = await handleIdeInvokeWithContext(
      {
        ensureRuntime: () => fakeRt,
        pushIdeEventToWeb: () => {},
        refreshGitStatusAndPush: async () => ({
          isGitRepo: true,
          cwd: repo,
          branch: "main",
          totalAdditions: 0,
          totalDeletions: 0,
          files: []
        }),
        applyWorkingDirectory: () => true,
        pickWorkingDirectory: async () => {},
        handleExportDiagnostics: async () => ({ ok: true }),
        attachWindowListeners: () => {}
      },
      { method: "ideGitDiffAll", params: { mode: "working" } }
    )
    expect(ipcDiffAll["ok"]).toBe(true)
    const ipcDiffMap = ipcDiffAll["diffs"] as Record<string, string>
    expect(ipcDiffMap["a.ts"]).toContain("+export const a = 2")
    expect(ipcDiffMap["untracked-0.ts"]).toContain("+export const u = 0")
  })
})
