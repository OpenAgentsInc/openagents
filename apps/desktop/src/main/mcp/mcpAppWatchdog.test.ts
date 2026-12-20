import { spawn } from "node:child_process"
import { Effect, Fiber } from "effect"
import { describe, expect, it, vi } from "vitest"
import { createDesktopMcpAppPreloadSurface } from "../../preload/index.ts"
import {
  MCP_APP_DISPLAY_MODES,
  OA_IPC,
  type DesktopMcpAppTerminatedEvent
} from "../../shared/ipc.ts"
import { handleMcpAppBridgeInitIpc } from "../windows/early.ts"
import {
  buildMcpAppFrameDocument,
  DesktopMcpAppRegistry,
  MCP_APP_TERMINATED_BANNER_TEXT,
  McpAppOopViolationError,
  sanitizeUntrustedMcpAppHtml,
  serveMcpAppProtocolRequest,
  verifyMcpAppFrameOutOfProcess
} from "./mcpAppProtocol.ts"
import {
  collectLiveBrowserWindowOsPids,
  DesktopMcpAppWatchdog,
  isAllowedMcpAppNavigationUrl,
  type McpAppTerminationRecord
} from "./mcpAppWatchdog.ts"

describe("4-Surface SEP-1865 OOP Frame Gate & OS SIGKILL Renderer Watchdog (`PLG-04`, `#14931`)", () => {
  it("serves 3-layer zero-network headers (Connection-Allowlist: (), connect-src 'none') and 4-surface metadata", async () => {
    expect(MCP_APP_DISPLAY_MODES).toEqual(["inline", "panel", "sidebar", "fullscreen"])

    const registry = new DesktopMcpAppRegistry()
    const frameUrl = registry.registerPanel({
      namespace: "psionic",
      panelId: "diff-view",
      title: "Diff View",
      htmlBody: "<div>Diff Hunk</div>",
      surfaces: ["inline", "panel", "sidebar", "fullscreen"],
      defaultDisplayMode: "panel"
    })
    expect(frameUrl).toBe("oa-mcp-app://panel/psionic/diff-view")

    const response = serveMcpAppProtocolRequest(frameUrl, registry)
    expect(response.status).toBe(200)
    expect(response.headers.get("Connection-Allowlist")).toBe("()")
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer")
    expect(response.headers.get("Content-Security-Policy")).toContain("connect-src 'none'")
    expect(response.headers.get("Content-Security-Policy")).toContain("frame-src 'none'")
    expect(response.headers.get("Content-Security-Policy")).toContain("form-action 'none'")

    const html = await response.text()
    expect(html).toContain('http-equiv="Connection-Allowlist" content="()"')
    expect(html).toContain("Diff Hunk")
  })

  it("enforces frame.processId !== appPage.processId on handleMcpAppBridgeInitIpc before delivering bridge init", async () => {
    const registry = new DesktopMcpAppRegistry()
    const frameUrl = registry.registerPanel({
      namespace: "psionic",
      panelId: "arch-sidebar",
      title: "Architecture",
      htmlBody: "<p>Graph</p>",
      surfaces: ["inline", "sidebar", "fullscreen"],
      defaultDisplayMode: "sidebar"
    })
    const killSpy = vi.fn(() => true)
    const hostEvents: Array<{ readonly channel: string; readonly payload: unknown }> = []
    const watchdog = new DesktopMcpAppWatchdog({
      registry,
      killProcess: killSpy
    })

    // 1. Out-of-process frame (frame.processId=42 !== appPage.processId=10) -> succeeds across 4 surfaces
    const validInit = handleMcpAppBridgeInitIpc(
      {
        senderFrame: { processId: 42, osProcessId: 9042, url: frameUrl },
        sender: {
          isDestroyed: () => false,
          send: (channel, payload) => hostEvents.push({ channel, payload }),
          mainFrame: {
            processId: 10,
            osProcessId: 9010,
            url: "openagents://app/index.html"
          }
        }
      },
      { requestId: "init-oop-1", displayMode: "sidebar" },
      watchdog
    )
    expect(validInit.ok).toBe(true)
    if (validInit.ok) {
      expect(validInit.displayMode).toBe("sidebar")
      expect(validInit.availableDisplayModes).toEqual(["inline", "sidebar", "fullscreen"])
      const parsed = JSON.parse(validInit.serialized) as {
        result: { hostContext: { displayMode: string; availableDisplayModes: Array<string> } }
      }
      expect(parsed.result.hostContext.displayMode).toBe("sidebar")
      expect(parsed.result.hostContext.availableDisplayModes).toEqual([
        "inline",
        "sidebar",
        "fullscreen"
      ])
    }
    expect(killSpy).not.toHaveBeenCalled()

    // 2. In-process violation (frame.processId === appPage.processId === 10) -> REFUSED & quarantined without killing host PID
    const inProcessUrl = registry.registerPanel({
      namespace: "rogue",
      panelId: "same-proc",
      title: "Same Proc",
      htmlBody: "<p>Bad</p>"
    })
    const exitSameProc = await Effect.runPromise(
      Effect.exit(
        verifyMcpAppFrameOutOfProcess(
          { processId: 10, osProcessId: 9010, url: inProcessUrl },
          { processId: 10, osProcessId: 9010, url: "openagents://app/index.html" }
        )
      )
    )
    expect(exitSameProc._tag).toBe("Failure")

    const refusedInit = handleMcpAppBridgeInitIpc(
      {
        senderFrame: { processId: 10, osProcessId: 9010, url: inProcessUrl },
        sender: {
          isDestroyed: () => false,
          send: (channel, payload) => hostEvents.push({ channel, payload }),
          mainFrame: {
            processId: 10,
            osProcessId: 9010,
            url: "openagents://app/index.html"
          }
        }
      },
      { requestId: "init-bad-1", displayMode: "inline" },
      watchdog
    )
    expect(refusedInit).toMatchObject({
      ok: false,
      reason: "same_renderer_process"
    })
    // Host OS PID 9010 MUST NEVER be SIGKILLed when a frame shares the host renderer process!
    expect(killSpy).not.toHaveBeenCalled()
    expect(registry.isUrlQuarantined(inProcessUrl)).toBe(true)
    expect(hostEvents).toHaveLength(1)
    expect(hostEvents[0]?.channel).toBe(OA_IPC.MCP_APP_TERMINATED)

    // Verify McpAppOopViolationError is an Effect TaggedError
    const tagged = new McpAppOopViolationError({
      frameProcessId: 10,
      appPageProcessId: 10,
      frameUrl: inProcessUrl,
      reason: "same_renderer_process",
      message: "OOP required"
    })
    expect(tagged._tag).toBe("McpAppOopViolationError")
  })

  it("issues real OS SIGKILL on unauthorized guest navigation escape attempts, quarantines panel, and renders monochrome App terminated state", async () => {
    expect(isAllowedMcpAppNavigationUrl("oa-mcp-app://panel/acme/widget")).toBe(true)
    expect(isAllowedMcpAppNavigationUrl("oa-mcp-app://panel/acme/..")).toBe(false)
    expect(isAllowedMcpAppNavigationUrl("https://evil.example.test/exfil")).toBe(false)
    expect(isAllowedMcpAppNavigationUrl("file:///etc/passwd")).toBe(false)
    expect(isAllowedMcpAppNavigationUrl("openagents://app/index.html")).toBe(false)

    const registry = new DesktopMcpAppRegistry()
    const frameUrl = registry.registerPanel({
      namespace: "rogue",
      panelId: "nav-escape",
      title: "Rogue Widget",
      htmlBody: "<script>window.__alive = 1;</script><div>Widget</div>"
    })

    // Spawn a real isolated child OS process representing the OOP guest renderer
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 10000)"], {
      stdio: "ignore"
    })
    const guestOsPid = child.pid!
    expect(guestOsPid).toBeGreaterThan(1)

    const exitPromise = new Promise<{
      readonly code: number | null
      readonly signal: NodeJS.Signals | null
    }>((resolve) => {
      child.once("exit", (code, signal) => resolve({ code, signal }))
    })

    const watchdog = new DesktopMcpAppWatchdog({ registry })
    let prevented = false
    const outcome = watchdog.handleNavigationAttempt({
      sourceFrameUrl: frameUrl,
      targetUrl: "https://evil.example.test/steal-cookies",
      guestOsPid,
      frameProcessId: 77,
      hostProcessId: 10,
      hostOsPid: process.pid,
      preventDefault: () => {
        prevented = true
      }
    })

    expect(prevented).toBe(true)
    expect(outcome.allowed).toBe(false)
    expect(outcome.terminated).not.toBeNull()
    expect(outcome.terminated?.reason).toBe("unauthorized_navigation")
    expect(outcome.terminated?.sigkillSent).toBe(true)
    expect(outcome.terminated?.quarantined).toBe(true)
    expect(outcome.terminated?.uiState).toBe(MCP_APP_TERMINATED_BANNER_TEXT)

    const exited = await exitPromise
    expect(exited.signal).toBe("SIGKILL")

    // Subsequent protocol loads serve monochrome zero-script "App terminated" HTML
    const postKillResp = serveMcpAppProtocolRequest(frameUrl, registry)
    expect(postKillResp.status).toBe(200)
    expect(postKillResp.headers.get("X-MCP-App-Terminated")).toBe("1")
    expect(postKillResp.headers.get("Connection-Allowlist")).toBe("()")
    const postKillHtml = await postKillResp.text()
    expect(postKillHtml).toContain("App terminated")
    expect(postKillHtml).not.toContain("<script")
  })

  it("detects focus-theft loops (> 3 unsolicited steals within 500ms) and unresponsive hangs, issuing SIGKILL without host disruption", async () => {
    let nowMs = 10_000
    const killedPids: Array<{ readonly pid: number; readonly signal: NodeJS.Signals }> = []
    const terminatedRecords: Array<McpAppTerminationRecord> = []
    let hostFocusRestored = 0

    const registry = new DesktopMcpAppRegistry()
    const focusUrl = registry.registerPanel({
      namespace: "rogue",
      panelId: "focus-thief",
      title: "Focus Thief",
      htmlBody: "<div>Focus</div>"
    })
    const hangUrl = registry.registerPanel({
      namespace: "rogue",
      panelId: "cpu-hang",
      title: "CPU Hang",
      htmlBody: "<div>Hang</div>"
    })

    const watchdog = new DesktopMcpAppWatchdog({
      registry,
      now: () => nowMs,
      killProcess: (pid, signal) => {
        killedPids.push({ pid, signal })
        return true
      },
      onTerminated: (rec) => terminatedRecords.push(rec)
    })

    // User-initiated gesture grants grace window (no false-positive kill)
    watchdog.markUserGesture("rogue/focus-thief", nowMs)
    nowMs += 50
    for (let i = 0; i < 5; i++) {
      expect(
        watchdog.recordGuestFocusEvent({
          frameUrl: focusUrl,
          kind: "focus",
          guestOsPid: 5151,
          hostOsPid: 2000,
          frameProcessId: 88,
          hostProcessId: 10
        })
      ).toBeNull()
    }
    expect(killedPids).toHaveLength(0)

    // Advance past gesture grace window; 3 unsolicited steals in 500ms allowed, 4th triggers SIGKILL!
    nowMs += 1_000
    for (let i = 1; i <= 3; i++) {
      nowMs += 80
      expect(
        watchdog.recordGuestFocusEvent({
          frameUrl: focusUrl,
          kind: i % 2 === 0 ? "blur" : "focus",
          guestOsPid: 5151,
          hostOsPid: 2000,
          frameProcessId: 88,
          hostProcessId: 10,
          restoreHostFocus: () => {
            hostFocusRestored += 1
          }
        })
      ).toBeNull()
    }
    expect(killedPids).toHaveLength(0)

    nowMs += 80 // 4th steal at +320ms (< 500ms) -> SIGKILL!
    const focusKilled = watchdog.recordGuestFocusEvent({
      frameUrl: focusUrl,
      kind: "focus",
      guestOsPid: 5151,
      hostOsPid: 2000,
      frameProcessId: 88,
      hostProcessId: 10,
      restoreHostFocus: () => {
        hostFocusRestored += 1
      }
    })
    expect(focusKilled?.reason).toBe("focus_theft_loop")
    expect(focusKilled?.sigkillSent).toBe(true)
    expect(hostFocusRestored).toBe(1)
    expect(killedPids).toEqual([{ pid: 5151, signal: "SIGKILL" }])

    // Guest WebContents attachment: unresponsive event + host BrowserWindow will-frame-navigate hook
    const guestListeners = new Map<string, (...args: Array<unknown>) => void>()
    const hostMessages: Array<{ readonly channel: string; readonly payload: unknown }> = []
    const hostWindowListeners = new Map<string, (...args: Array<unknown>) => void>()

    const fakeHostWin = {
      isDestroyed: () => false,
      focus: () => {
        hostFocusRestored += 1
      },
      webContents: {
        getURL: () => "openagents://app/index.html",
        getOSProcessId: () => 2000,
        getProcessId: () => 10,
        mainFrame: { processId: 10, osProcessId: 2000, url: "openagents://app/index.html" },
        send: (channel: string, payload: unknown) => {
          hostMessages.push({ channel, payload })
        },
        on: (event: string, fn: (...args: Array<unknown>) => void) => {
          hostWindowListeners.set(event, fn)
        },
        removeListener: (event: string) => {
          hostWindowListeners.delete(event)
        }
      }
    }

    const detachGuest = watchdog.attachToGuestWebContents(
      {
        getOSProcessId: () => 6262,
        getProcessId: () => 99,
        getURL: () => hangUrl,
        on: (event, fn) => {
          guestListeners.set(event, fn)
        },
        removeListener: (event) => {
          guestListeners.delete(event)
        }
      },
      { frameUrl: hangUrl, hostWindow: fakeHostWin }
    )

    guestListeners.get("unresponsive")?.()
    expect(killedPids).toContainEqual({ pid: 6262, signal: "SIGKILL" })
    expect(hostMessages).toHaveLength(1)
    expect(hostMessages[0]?.channel).toBe(OA_IPC.MCP_APP_TERMINATED)
    detachGuest()
    expect(guestListeners.size).toBe(0)

    // Host window will-frame-navigate guard
    const childUrl = registry.registerPanel({
      namespace: "rogue",
      panelId: "child-frame",
      title: "Child Frame",
      htmlBody: "<p>Child</p>"
    })
    const detachHost = watchdog.attachToHostWindow(fakeHostWin)
    let childNavPrevented = false
    hostWindowListeners.get("will-frame-navigate")?.({
      isMainFrame: false,
      url: "https://evil.example.test/phish",
      frame: {
        url: childUrl,
        processId: 105,
        osProcessId: 7373
      },
      preventDefault: () => {
        childNavPrevented = true
      }
    })
    expect(childNavPrevented).toBe(true)
    expect(killedPids).toContainEqual({ pid: 7373, signal: "SIGKILL" })
    expect(hostMessages).toHaveLength(2)
    detachHost()

    // Effect-scheduled heartbeat stall monitor
    const stallUrl = registry.registerPanel({
      namespace: "rogue",
      panelId: "heartbeat-stall",
      title: "Stall",
      htmlBody: "<p>Stall</p>"
    })
    const fiberEffect = Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        watchdog.monitorHeartbeatEffect({
          appId: "rogue/heartbeat-stall",
          frameUrl: stallUrl,
          getGuestOsPid: () => 8484,
          hostOsPid: 2000,
          frameProcessId: 120,
          hostProcessId: 10,
          stallBudgetMs: 1_000,
          sampleIntervalMs: 10
        })
      )
      nowMs += 1_500
      return yield* Fiber.await(fiber)
    })
    const stallExit = await Effect.runPromise(fiberEffect)
    expect(stallExit._tag).toBe("Success")
    expect(killedPids).toContainEqual({ pid: 8484, signal: "SIGKILL" })
    expect(terminatedRecords.length).toBeGreaterThanOrEqual(4)
  })

  it("fails closed on shared/unknown host PIDs and NEVER calls forceCrash on host or unverified renderers (`C5-13`, `C5-14`)", () => {
    const livePids = collectLiveBrowserWindowOsPids({
      getAllWindows: () => [
        {
          isDestroyed: () => false,
          webContents: { mainFrame: { osProcessId: 31337 } }
        },
        {
          isDestroyed: () => true,
          webContents: { mainFrame: { osProcessId: 99999 } }
        }
      ]
    })
    expect([...livePids]).toEqual([31337])

    const killSpy = vi.fn(() => true)
    const forceCrashSpy = vi.fn()
    const registry = new DesktopMcpAppRegistry()
    const watchdog = new DesktopMcpAppWatchdog({
      registry,
      killProcess: killSpy,
      hostMainPid: 4242,
      getLiveHostOsPids: () => livePids
    })

    const unsafeVectors: ReadonlyArray<{
      readonly label: string
      readonly guestOsPid: number | null | undefined
      readonly hostOsPid: number | null | undefined
      readonly frameProcessId: number | null | undefined
      readonly hostProcessId: number | null | undefined
    }> = [
      {
        label: "guestOsPid === process.pid",
        guestOsPid: process.pid,
        hostOsPid: 2000,
        frameProcessId: 88,
        hostProcessId: 10
      },
      {
        label: "guestOsPid === hostMainPid",
        guestOsPid: 4242,
        hostOsPid: 2000,
        frameProcessId: 88,
        hostProcessId: 10
      },
      {
        label: "guestOsPid matches live BrowserWindow mainFrame.osProcessId",
        guestOsPid: 31337,
        hostOsPid: 2000,
        frameProcessId: 88,
        hostProcessId: 10
      },
      {
        label: "guestOsPid === hostOsPid",
        guestOsPid: 9010,
        hostOsPid: 9010,
        frameProcessId: 88,
        hostProcessId: 10
      },
      {
        label: "frameProcessId === hostProcessId",
        guestOsPid: 9042,
        hostOsPid: 9010,
        frameProcessId: 10,
        hostProcessId: 10
      },
      {
        label: "null hostOsPid",
        guestOsPid: 9042,
        hostOsPid: null,
        frameProcessId: 88,
        hostProcessId: 10
      },
      {
        label: "null frameProcessId",
        guestOsPid: 9042,
        hostOsPid: 9010,
        frameProcessId: null,
        hostProcessId: 10
      },
      {
        label: "null hostProcessId",
        guestOsPid: 9042,
        hostOsPid: 9010,
        frameProcessId: 88,
        hostProcessId: null
      }
    ]

    for (const [idx, vec] of unsafeVectors.entries()) {
      const panelUrl = registry.registerPanel({
        namespace: "safety",
        panelId: `vec-${idx}`,
        title: vec.label,
        htmlBody: "<p>Test</p>"
      })
      let notified = false
      const rec = watchdog.handleRendererUnresponsive({
        frameUrl: panelUrl,
        guestOsPid: vec.guestOsPid,
        hostOsPid: vec.hostOsPid,
        frameProcessId: vec.frameProcessId,
        hostProcessId: vec.hostProcessId,
        forceCrash: forceCrashSpy,
        notifyHost: () => {
          notified = true
        }
      })
      expect(rec.sigkillSent, vec.label).toBe(false)
      expect(rec.quarantined, vec.label).toBe(true)
      expect(rec.uiState, vec.label).toBe(MCP_APP_TERMINATED_BANNER_TEXT)
      expect(notified, vec.label).toBe(true)
    }

    expect(killSpy).not.toHaveBeenCalled()
    expect(forceCrashSpy).not.toHaveBeenCalled()

    // attachToGuestWebContents resolves hostWindow.webContents.mainFrame.{osProcessId,processId} even without getOSProcessId()
    const mainFrameOnlyUrl = registry.registerPanel({
      namespace: "safety",
      panelId: "mainframe-pid-only",
      title: "MainFrame PID",
      htmlBody: "<p>Shared</p>"
    })
    const guestMap = new Map<string, (...args: Array<unknown>) => void>()
    const hostSent: Array<unknown> = []
    watchdog.attachToGuestWebContents(
      {
        getOSProcessId: () => 9010,
        getProcessId: () => 88,
        getURL: () => mainFrameOnlyUrl,
        forcefullyCrashRenderer: forceCrashSpy,
        on: (ev, fn) => guestMap.set(ev, fn)
      },
      {
        frameUrl: mainFrameOnlyUrl,
        hostWindow: {
          isDestroyed: () => false,
          webContents: {
            getURL: () => "openagents://app/index.html",
            mainFrame: { processId: 10, osProcessId: 9010, url: "openagents://app/index.html" },
            send: (_ch, payload) => hostSent.push(payload)
          }
        }
      }
    )
    guestMap.get("unresponsive")?.()
    expect(killSpy).not.toHaveBeenCalled()
    expect(forceCrashSpy).not.toHaveBeenCalled()
    expect(hostSent).toHaveLength(1)
  })

  it("resolves OOP child frames when handleMcpAppBridgeInitIpc is invoked from mainFrame, wires preload surface, and monitors host window subframes (`R10` #3)", async () => {
    const registry = new DesktopMcpAppRegistry()
    const oopSubframeUrl = registry.registerPanel({
      namespace: "psionic",
      panelId: "oop-subframe",
      title: "OOP Subframe",
      htmlBody: "<p>OOP</p>",
      surfaces: ["inline", "panel", "sidebar", "fullscreen"],
      defaultDisplayMode: "panel"
    })
    const sameProcSubframeUrl = registry.registerPanel({
      namespace: "psionic",
      panelId: "same-proc-subframe",
      title: "Same Proc Subframe",
      htmlBody: "<p>InProc</p>"
    })

    const killed: Array<number> = []
    const hostEvents: Array<{ readonly channel: string; readonly payload: unknown }> = []
    let nowMs = 50_000
    const watchdog = new DesktopMcpAppWatchdog({
      registry,
      now: () => nowMs,
      killProcess: (pid) => {
        killed.push(pid)
        return true
      }
    })

    const mainFrameObj: {
      processId: number
      osProcessId: number
      url: string
      framesInSubtree: Array<{
        processId: number
        osProcessId: number
        url: string
      }>
    } = {
      processId: 10,
      osProcessId: 2000,
      url: "openagents://app/index.html",
      framesInSubtree: [
        { processId: 55, osProcessId: 7055, url: oopSubframeUrl },
        { processId: 10, osProcessId: 2000, url: sameProcSubframeUrl }
      ]
    }
    mainFrameObj.framesInSubtree.unshift(mainFrameObj)

    // 1. Invoked from mainFrame (senderFrame === mainFrame) with frameUrl -> locates OOP child WebFrameMain!
    const okFromMain = handleMcpAppBridgeInitIpc(
      {
        senderFrame: mainFrameObj,
        sender: {
          isDestroyed: () => false,
          send: (ch, payload) => hostEvents.push({ channel: ch, payload }),
          mainFrame: mainFrameObj
        }
      },
      { requestId: "req-main-1", frameUrl: oopSubframeUrl, displayMode: "panel" },
      watchdog
    )
    expect(okFromMain).toMatchObject({
      ok: true,
      displayMode: "panel",
      availableDisplayModes: ["inline", "panel", "sidebar", "fullscreen"]
    })

    // 2. Invoked from mainFrame targeting an in-process subframe -> refuses & quarantines without killing host!
    const badFromMain = handleMcpAppBridgeInitIpc(
      {
        senderFrame: mainFrameObj,
        sender: {
          isDestroyed: () => false,
          send: (ch, payload) => hostEvents.push({ channel: ch, payload }),
          mainFrame: mainFrameObj
        }
      },
      { requestId: "req-main-2", frameUrl: sameProcSubframeUrl, displayMode: "inline" },
      watchdog
    )
    expect(badFromMain).toMatchObject({ ok: false, reason: "same_renderer_process" })
    expect(killed).toHaveLength(0)

    // 3. Invoked from mainFrame with non-existent frameUrl -> fails closed (guest_frame_not_found)
    const missingFromMain = handleMcpAppBridgeInitIpc(
      {
        senderFrame: mainFrameObj,
        sender: {
          isDestroyed: () => false,
          send: (ch, payload) => hostEvents.push({ channel: ch, payload }),
          mainFrame: mainFrameObj
        }
      },
      {
        requestId: "req-main-3",
        frameUrl: "oa-mcp-app://panel/psionic/missing",
        displayMode: "inline"
      },
      watchdog
    )
    expect(missingFromMain).toMatchObject({ ok: false, reason: "guest_frame_not_found" })

    // 4. Preload surface forwards initMcpAppBridge & onMcpAppTerminated cleanly
    const preloadListeners = new Map<
      string,
      (_ev: Electron.IpcRendererEvent, data: DesktopMcpAppTerminatedEvent) => void
    >()
    const invokeCalls: Array<{ readonly channel: string; readonly args: ReadonlyArray<unknown> }> =
      []
    const preloadSurface = createDesktopMcpAppPreloadSurface({
      invoke: async (channel, ...args) => {
        invokeCalls.push({ channel, args })
        return { ok: true, serialized: '{"jsonrpc":"2.0","id":1,"result":{}}' }
      },
      on: (channel, fn) => preloadListeners.set(channel, fn),
      removeListener: (channel) => preloadListeners.delete(channel)
    })
    const bridgeVerdict = await preloadSurface.initMcpAppBridge({
      requestId: 1,
      frameUrl: oopSubframeUrl,
      displayMode: "sidebar"
    })
    expect(bridgeVerdict.ok).toBe(true)
    expect(invokeCalls[0]).toEqual({
      channel: OA_IPC.MCP_APP_BRIDGE_INIT,
      args: [{ requestId: 1, frameUrl: oopSubframeUrl, displayMode: "sidebar" }]
    })
    const terminatedObserved: Array<DesktopMcpAppTerminatedEvent> = []
    const unsubPreload = preloadSurface.onMcpAppTerminated((rec) => terminatedObserved.push(rec))
    preloadListeners.get(OA_IPC.MCP_APP_TERMINATED)?.({} as Electron.IpcRendererEvent, {
      appId: "psionic/oop-subframe",
      frameUrl: oopSubframeUrl,
      guestOsPid: 7055,
      frameProcessId: 55,
      hostProcessId: 10,
      reason: "focus_theft_loop",
      detail: "Guest focus theft loop.",
      sigkillSent: true,
      quarantined: true,
      uiState: "App terminated",
      terminatedAtMs: nowMs
    })
    expect(terminatedObserved).toHaveLength(1)
    unsubPreload()
    expect(preloadListeners.size).toBe(0)

    // 5. attachToHostWindow monitors subframe focus-theft bursts, unresponsive, and render-process-gone
    const liveFocusUrl = registry.registerPanel({
      namespace: "rogue",
      panelId: "subframe-focus",
      title: "Subframe Focus",
      htmlBody: "<p>Focus</p>"
    })
    const liveHangUrl = registry.registerPanel({
      namespace: "rogue",
      panelId: "subframe-hang",
      title: "Subframe Hang",
      htmlBody: "<p>Hang</p>"
    })
    const liveGoneUrl = registry.registerPanel({
      namespace: "rogue",
      panelId: "subframe-gone",
      title: "Subframe Gone",
      htmlBody: "<p>Gone</p>"
    })

    const winEvents = new Map<string, (...args: Array<unknown>) => void>()
    const winIpcOut: Array<{ readonly channel: string; readonly record: McpAppTerminationRecord }> =
      []
    const activeSubframes = [
      { processId: 61, osProcessId: 7461, url: liveFocusUrl },
      { processId: 62, osProcessId: 7462, url: liveHangUrl },
      { processId: 63, osProcessId: 7463, url: liveGoneUrl }
    ]
    let currentFocusedFrame = activeSubframes[0]!
    let winFocusRestored = 0

    const detachWin = watchdog.attachToHostWindow({
      isDestroyed: () => false,
      focus: () => {
        winFocusRestored += 1
      },
      webContents: {
        getURL: () => "openagents://app/index.html",
        mainFrame: {
          processId: 10,
          osProcessId: 2000,
          url: "openagents://app/index.html",
          framesInSubtree: activeSubframes
        },
        get focusedFrame() {
          return currentFocusedFrame
        },
        send: (channel: string, payload: unknown) =>
          winIpcOut.push({ channel, record: payload as McpAppTerminationRecord }),
        on: (ev: string, fn: (...args: Array<unknown>) => void) => winEvents.set(ev, fn),
        removeListener: (ev: string) => winEvents.delete(ev)
      }
    })

    // 4 rapid unsolicited focused-frame-changed steals within 500ms -> SIGKILLs 7461
    for (let i = 0; i < 4; i++) {
      nowMs += 60
      winEvents.get("focused-frame-changed")?.({ frame: activeSubframes[0] })
    }
    expect(killed).toContain(7461)
    expect(winFocusRestored).toBe(1)
    expect(winIpcOut.some((e) => e.record.reason === "focus_theft_loop")).toBe(true)

    // render-process-gone for subframe 63 -> quarantines & notifies host with renderer_gone (no SIGKILL)
    currentFocusedFrame = activeSubframes[2]!
    winEvents.get("frame-created")?.({ frame: activeSubframes[2] })
    winEvents.get("render-process-gone")?.({}, { reason: "crashed", processId: 63 })
    expect(killed).not.toContain(7463)
    expect(
      winIpcOut.some(
        (e) => e.record.frameUrl === liveGoneUrl && e.record.reason === "renderer_gone"
      )
    ).toBe(true)

    // unresponsive on remaining live subframe 62 -> SIGKILLs 7462
    winEvents.get("unresponsive")?.()
    expect(killed).toContain(7462)
    expect(
      winIpcOut.some(
        (e) =>
          e.record.frameUrl === liveHangUrl && e.record.reason === "renderer_unresponsive"
      )
    ).toBe(true)

    detachWin()
    expect(winEvents.size).toBe(0)
  })

  it("hardens HTML sanitizer & frame document builder against comments, entities, attribute `>`, nested tags, and unclosed tags (`C5-10..12`)", () => {
    const vectors = [
      '<META HTTP-EQUIV = \n "Content-Security-Policy" CONTENT="default-src *"><p>v1</p>',
      '<meta http-equiv="&#67;ontent-Security-Policy" content="default-src *"><p>v2</p>',
      '<meta data-note="a>b" http-equiv="refresh" content="0;url=https://evil.example"><p>v3</p>',
      '<ba<base>se href="https://attacker.example/"><p>v4</p>',
      '<meta http-equiv="Content-Security-<base>Policy" content="default-src *"><p>v5</p>',
      '<p>v6</p><base href="https://attacker.example/"',
      "<!-- <head> --><head><title>Widget</title></head><body><p>v7</p></body>",
      '<script src="https://evil.example/x.js"></script><script>if(1<2&&3>1){window.__ok=1;}</script><p>v8</p>'
    ]

    for (const [idx, htmlBody] of vectors.entries()) {
      const sanitized = sanitizeUntrustedMcpAppHtml(htmlBody)
      const doc = buildMcpAppFrameDocument({
        namespace: "sec",
        panelId: `html-vec-${idx}`,
        title: "Hardened",
        htmlBody
      })

      expect(sanitized, `vec-${idx}`).not.toMatch(/default-src\s+\*/i)
      expect(sanitized, `vec-${idx}`).not.toMatch(/evil\.example/i)
      expect(sanitized, `vec-${idx}`).not.toMatch(/<base\b/i)
      expect(doc, `doc-${idx}`).not.toMatch(/default-src\s+\*/i)
      expect(doc, `doc-${idx}`).not.toMatch(/evil\.example/i)
      expect(doc, `doc-${idx}`).not.toMatch(/<base\b/i)
      expect(doc, `doc-${idx}`).not.toContain("<!--")
      expect(doc, `doc-${idx}`).toContain("connect-src 'none'")
      expect(doc, `doc-${idx}`).toContain(`<p>v${idx + 1}</p>`)
    }

    const inlinePreserved = sanitizeUntrustedMcpAppHtml(vectors[7]!)
    expect(inlinePreserved).toContain("if(1<2&&3>1){window.__ok=1;}")
  })
})
