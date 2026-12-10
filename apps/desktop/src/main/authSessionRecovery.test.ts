// Firm reason: 6 (Unit and integration tests for Desktop unrecoverable 401 session-lost handling, coordinator recovery, and idle token refresh #14332).
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { describe, expect, it, vi } from "vitest"
import {
  OpenAgentsEngine,
  SESSION_EXPIRED_ERROR_MESSAGE,
  type OpenAgentsEngineEvent
} from "@openagentsinc/agent"

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getVersion: () => "1.0.0",
    getName: () => "OpenAgents",
    getPath: () => os.tmpdir(),
    on: () => {},
    quit: () => {},
    exit: () => {}
  },
  BrowserWindow: class {
    static getAllWindows(): Array<unknown> {
      return []
    }
  },
  Notification: { isSupported: () => false },
  powerMonitor: { on: () => {} },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s, "utf8"),
    decryptString: (b: Buffer) => b.toString("utf8")
  },
  shell: { openExternal: async () => {}, openPath: async () => "", showItemInFolder: () => {} }
}))

import { DesktopAuthManager, type DesktopAuthSession } from "./auth.ts"
import {
  createAuthModeCoordinator,
  DEFAULT_FOCUS_REVERIFY_INTERVAL_MS
} from "./authModeCoordinator.ts"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import { createDesktopEngineEventHandler } from "./engineEventBridge.ts"
import { handleDesktopAuthMessage } from "./ipc/auth.ts"
import { DesktopLogger } from "./logging.ts"
import { DEFAULT_DESKTOP_PREFS, type DesktopPrefs } from "./storage.ts"
import type { DesktopWindowBus } from "./windows/windowBus.ts"

function writeSeedSession(
  authFile: string,
  origin: string,
  nowMs: number,
  overrides?: Partial<DesktopAuthSession>
): DesktopAuthSession {
  const session: DesktopAuthSession = {
    origin,
    accountId: "acct_14332",
    email: "alice@openagents.com",
    label: "Alice",
    workosUserId: "user_14332",
    accessToken: "oa_at_initial",
    refreshToken: "oa_rt_initial",
    expiresAtMs: nowMs + 3_600_000,
    ...overrides
  }
  fs.writeFileSync(authFile, JSON.stringify(session), "utf8")
  return session
}

function makeFakeWindowBus(events: Array<Record<string, unknown>>): DesktopWindowBus {
  return {
    primaryWindow: () => null,
    sendToAllRenderers: () => {},
    sendToFocusedRenderer: () => {},
    pushEventToWeb: (ev) => events.push(ev),
    pushIdeEventToWeb: () => {},
    pushRpcReplyToWeb: () => {},
    pushSubmitAckToWeb: () => {},
    focusWebInput: () => {},
    pushCwdStateToWeb: () => {},
    refreshGitStatusAndPush: async () => ({
      isGitRepo: false,
      cwd: process.cwd(),
      branch: "",
      totalAdditions: 0,
      totalDeletions: 0,
      files: []
    }),
    attachWindowListeners: () => {}
  }
}

describe("Desktop auth session-lost & recovery (#14332)", () => {
  it("clears session on 401 refresh rejection, notifies listener with null, pushes signed_out, interrupts engine, and logs session lost", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-14332-refresh-401-"))
    try {
      const origin = "http://127.0.0.1:41999"
      const authFile = path.join(tmp, "desktop-auth.json")
      let now = 1_765_000_000_000
      writeSeedSession(authFile, origin, now)

      const fetchStub: typeof fetch = async (input) => {
        const url = String(input)
        if (url.endsWith("/api/auth/refresh")) {
          return new Response(JSON.stringify({ ok: false, error: "invalid_grant" }), {
            status: 401,
            headers: { "content-type": "application/json" }
          })
        }
        return new Response(JSON.stringify({ error: "Authentication required" }), {
          status: 401,
          headers: { "content-type": "application/json" }
        })
      }

      const observedSessions: Array<DesktopAuthSession | null> = []
      const authManager = new DesktopAuthManager({
        apiOrigin: origin,
        authFilePath: authFile,
        fetchImpl: fetchStub,
        nowMs: () => now,
        onSessionChange: (s) => observedSessions.push(s)
      })

      const webEvents: Array<Record<string, unknown>> = []
      const windowBus = makeFakeWindowBus(webEvents)
      const logger = new DesktopLogger(":memory:")
      const accessTokens: Array<string | null> = []
      let interruptAllCalls = 0
      let rt!: DesktopRuntime

      const authCoordinator = createAuthModeCoordinator({
        ensureRuntime: () => rt,
        getRuntime: () => rt,
        windowBus,
        authManager,
        nowMs: () => now
      })

      let prefs: DesktopPrefs = { ...DEFAULT_DESKTOP_PREFS }
      rt = {
        logger,
        store: {
          savePrefs: (patch: Partial<DesktopPrefs>) => {
            prefs = { ...prefs, ...patch }
            return prefs
          }
        },
        windowBus,
        authCoordinator,
        authManager,
        engine: {
          setAccessToken: (token: string | null) => accessTokens.push(token),
          interruptAll: async () => {
            interruptAllCalls += 1
          },
          isTurnActive: () => false,
          start: async () => ({}),
          hydrateJobsForConversation: async () => []
        },
        prefs,
        authVerified: true,
        localOnlyMode: false,
        authCheckInFlight: false,
        replyPreviewByConv: new Map([["conv-1", "preview"]]),
        pendingApprovalIds: new Set<string>()
      } as unknown as DesktopRuntime

      // Forced refresh rejected with 401 -> single session-lost path clears session & notifies coordinator
      const header = await authManager.getFreshAuthHeader({ force: true })
      expect(header).toBeNull()
      expect(authManager.currentSession).toBeNull()
      expect(fs.existsSync(authFile)).toBe(false)
      expect(observedSessions).toEqual([null])
      expect(rt.authVerified).toBe(false)
      expect(accessTokens).toEqual([null])
      expect(interruptAllCalls).toBe(1)
      expect(rt.replyPreviewByConv.size).toBe(0)
      expect(webEvents).toContainEqual({
        kind: "auth",
        state: "signed_out",
        accountId: "",
        email: "",
        label: ""
      })
      expect(
        logger
          .getRecentEntries()
          .some((e) => e.scope === "auth" && e.message === "Session lost (refresh rejected)")
      ).toBe(true)

      // Also verify authorizedJson (getCreditsStatus) and getSyncToken trigger the same session-lost path on 401 refresh rejection
      writeSeedSession(authFile, origin, now)
      const mgr2 = new DesktopAuthManager({
        apiOrigin: origin,
        authFilePath: authFile,
        fetchImpl: fetchStub,
        nowMs: () => now
      })
      const mgr2Events: Array<DesktopAuthSession | null> = []
      mgr2.onSessionChange((s) => mgr2Events.push(s))
      const credits = await mgr2.getCreditsStatus()
      expect(credits["ok"]).toBe(false)
      expect(mgr2.currentSession).toBeNull()
      expect(mgr2Events).toEqual([null])

      writeSeedSession(authFile, origin, now)
      const mgr3 = new DesktopAuthManager({
        apiOrigin: origin,
        authFilePath: authFile,
        fetchImpl: fetchStub,
        nowMs: () => now
      })
      const mgr3Events: Array<DesktopAuthSession | null> = []
      mgr3.onSessionChange((s) => mgr3Events.push(s))
      const syncRes = await mgr3.getSyncToken(true)
      expect(syncRes["ok"]).toBe(false)
      expect(mgr3.currentSession).toBeNull()
      expect(mgr3Events).toEqual([null])
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("preserves stored session when refresh returns status 0 (offline) or transient 503, and does not sign out on offline background recovery", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-14332-offline-"))
    try {
      const origin = "http://127.0.0.1:41998"
      const authFile = path.join(tmp, "desktop-auth.json")
      let now = 1_765_000_000_000
      writeSeedSession(authFile, origin, now, { expiresAtMs: now + 30_000 })

      let mode: "offline" | "server_503" = "offline"
      const fetchStub: typeof fetch = async () => {
        if (mode === "offline") {
          throw new TypeError("fetch failed: ENOTFOUND openagents.com")
        }
        return new Response(JSON.stringify({ error: "Service unavailable" }), {
          status: 503,
          headers: { "content-type": "application/json" }
        })
      }

      const observed: Array<DesktopAuthSession | null> = []
      const authManager = new DesktopAuthManager({
        apiOrigin: origin,
        authFilePath: authFile,
        fetchImpl: fetchStub,
        nowMs: () => now,
        onSessionChange: (s) => observed.push(s)
      })

      const webEvents: Array<Record<string, unknown>> = []
      const windowBus = makeFakeWindowBus(webEvents)
      const logger = new DesktopLogger(":memory:")
      let rt!: DesktopRuntime
      const authCoordinator = createAuthModeCoordinator({
        ensureRuntime: () => rt,
        getRuntime: () => rt,
        windowBus,
        authManager,
        nowMs: () => now
      })
      rt = {
        logger,
        windowBus,
        authCoordinator,
        authManager,
        engine: {
          setAccessToken: () => {},
          interruptAll: async () => {},
          isTurnActive: () => false
        },
        prefs: { ...DEFAULT_DESKTOP_PREFS },
        authVerified: true,
        localOnlyMode: false,
        authCheckInFlight: false,
        replyPreviewByConv: new Map()
      } as unknown as DesktopRuntime

      // Offline proactive refresh keeps session and falls back to valid token before expiry
      expect(await authManager.getFreshAuthHeader({ force: false })).toBe("Bearer oa_at_initial")
      expect(await authManager.getFreshAuthHeader({ force: true })).toBeNull()
      expect(authManager.currentSession?.accessToken).toBe("oa_at_initial")
      expect(observed).toEqual([])
      expect(rt.authVerified).toBe(true)

      // Wake from sleep while Wi-Fi is still reconnecting (offline) must NOT sign out verified user
      await authCoordinator.verifyAuthStateOnRecovery("resume")
      expect(authManager.currentSession?.accessToken).toBe("oa_at_initial")
      expect(rt.authVerified).toBe(true)
      expect(webEvents).toEqual([])

      // Transient 503 on refresh must also preserve session
      mode = "server_503"
      expect(await authManager.getFreshAuthHeader({ force: true })).toBeNull()
      expect(authManager.currentSession?.accessToken).toBe("oa_at_initial")
      expect(observed).toEqual([])
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("rate-limits focus re-verification to 5 minutes, immediately re-verifies on resume and networkOnline, and skips when local-only or signed out", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-14332-recovery-"))
    try {
      const origin = "http://127.0.0.1:41997"
      const authFile = path.join(tmp, "desktop-auth.json")
      let now = 1_765_000_000_000
      writeSeedSession(authFile, origin, now)

      let accountCalls = 0
      let accountStatus = 200
      let refreshStatus = 200
      const fetchStub: typeof fetch = async (input) => {
        const url = String(input)
        if (url.endsWith("/api/auth/account")) {
          accountCalls += 1
          if (accountStatus === 200) {
            return new Response(
              JSON.stringify({
                logged_in: true,
                account: "acct_14332",
                email: "alice@openagents.com",
                label: "Alice"
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          return new Response(JSON.stringify({ logged_in: false }), {
            status: accountStatus,
            headers: { "content-type": "application/json" }
          })
        }
        if (url.endsWith("/api/auth/refresh")) {
          if (refreshStatus === 200) {
            return new Response(
              JSON.stringify({
                access_token: "oa_at_rotated",
                refresh_token: "oa_rt_rotated",
                expires_in: 3600
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          return new Response(JSON.stringify({ error: "invalid_grant" }), {
            status: refreshStatus,
            headers: { "content-type": "application/json" }
          })
        }
        return new Response("{}", { status: 404 })
      }

      const authManager = new DesktopAuthManager({
        apiOrigin: origin,
        authFilePath: authFile,
        fetchImpl: fetchStub,
        nowMs: () => now
      })

      const webEvents: Array<Record<string, unknown>> = []
      const windowBus = makeFakeWindowBus(webEvents)
      const logger = new DesktopLogger(":memory:")
      let rt!: DesktopRuntime
      const authCoordinator = createAuthModeCoordinator({
        ensureRuntime: () => rt,
        getRuntime: () => rt,
        windowBus,
        authManager,
        nowMs: () => now
      })
      rt = {
        logger,
        store: {
          savePrefs: (patch: Partial<DesktopPrefs>) => {
            rt.prefs = { ...rt.prefs, ...patch }
            return rt.prefs
          }
        },
        windowBus,
        authCoordinator,
        authManager,
        engine: {
          setAccessToken: () => {},
          interruptAll: async () => {},
          isTurnActive: () => false,
          start: async () => ({}),
          hydrateJobsForConversation: async () => []
        },
        prefs: { ...DEFAULT_DESKTOP_PREFS },
        authVerified: false,
        localOnlyMode: false,
        authCheckInFlight: false,
        replyPreviewByConv: new Map()
      } as unknown as DesktopRuntime

      // Initial boot verify succeeds
      await authCoordinator.verifyAuthStateAsync()
      expect(rt.authVerified).toBe(true)
      expect(accountCalls).toBe(1)

      // Focus within 5 minutes is rate-limited (skipped)
      now += 60_000
      await authCoordinator.verifyAuthStateOnRecovery("focus")
      expect(accountCalls).toBe(1)

      // Focus after 5 minutes triggers re-verification
      now += DEFAULT_FOCUS_REVERIFY_INTERVAL_MS
      await authCoordinator.verifyAuthStateOnRecovery("focus")
      expect(accountCalls).toBe(2)

      // Resume bypasses the 5-minute rate limit immediately
      now += 5_000
      await authCoordinator.verifyAuthStateOnRecovery("resume")
      expect(accountCalls).toBe(3)

      // Renderer `networkOnline` IPC message triggers immediate re-verification and signs out if session was revoked
      now += 5_000
      accountStatus = 401
      refreshStatus = 401
      const handled = handleDesktopAuthMessage(
        {
          ensureRuntime: () => rt,
          primaryWindow: () => null,
          pushEventToWeb: windowBus.pushEventToWeb,
          pushIdeEventToWeb: windowBus.pushIdeEventToWeb,
          pushRpcReplyToWeb: () => {},
          pushSubmitAckToWeb: () => {},
          pushAuthLocalOnlyToWeb: authCoordinator.pushAuthLocalOnlyToWeb,
          pushAuthStateToWeb: authCoordinator.pushAuthStateToWeb,
          pushCwdStateToWeb: () => {},
          verifyAuthStateAsync: authCoordinator.verifyAuthStateAsync,
          pickWorkingDirectory: async () => {},
          performLogout: authCoordinator.performLogout
        },
        "networkOnline",
        "",
        { method: "networkOnline" },
        () => {}
      )
      expect(handled).toBe(true)
      await vi.waitFor(() => {
        expect(rt.authVerified).toBe(false)
      })
      expect(authManager.currentSession).toBeNull()
      expect(webEvents.at(-1)).toEqual({
        kind: "auth",
        state: "signed_out",
        accountId: "",
        email: "",
        label: ""
      })

      // Once signed out with no stored session, focus must NOT spam signed_out (preserves in-progress login code entry)
      const eventCountAfterSignOut = webEvents.length
      now += DEFAULT_FOCUS_REVERIFY_INTERVAL_MS + 1_000
      await authCoordinator.verifyAuthStateOnRecovery("focus")
      expect(webEvents.length).toBe(eventCountAfterSignOut)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("inference 401 -> forced refresh fails -> shows sign-in screen and reports session-expired turn error instead of raw server text", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-14332-e2e-401-"))
    const workspace = path.join(tmp, "ws")
    const cfgDir = path.join(tmp, "cfg")
    const dbPath = path.join(tmp, "opencode.db")
    const authFile = path.join(tmp, "desktop-auth.json")
    fs.mkdirSync(workspace, { recursive: true })
    fs.mkdirSync(cfgDir, { recursive: true })

    let refreshHits = 0
    let inferenceHits = 0
    const server = http.createServer(async (req, res) => {
      for await (const _chunk of req) {
        // drain
      }
      if (req.url === "/api/auth/refresh") {
        refreshHits += 1
        res.writeHead(401, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "invalid_grant" }))
        return
      }
      if (req.url === "/api/auth/account") {
        res.writeHead(401, { "content-type": "application/json" })
        res.end(JSON.stringify({ logged_in: false, error: "Authentication required" }))
        return
      }
      if (req.url === "/api/v1/inference") {
        inferenceHits += 1
        res.writeHead(401, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "Authentication required" }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port
    const origin = `http://127.0.0.1:${port}`

    let now = 1_765_000_000_000
    writeSeedSession(authFile, origin, now)

    const authManager = new DesktopAuthManager({
      apiOrigin: origin,
      authFilePath: authFile,
      nowMs: () => now
    })
    const webEvents: Array<Record<string, unknown>> = []
    const windowBus = makeFakeWindowBus(webEvents)
    const logger = new DesktopLogger(":memory:")
    const rawEngineEvents: Array<OpenAgentsEngineEvent> = []
    let rt: DesktopRuntime | null = null
    let engineRef: OpenAgentsEngine | null = null

    const authCoordinator = createAuthModeCoordinator({
      ensureRuntime: () => rt!,
      getRuntime: () => rt,
      windowBus,
      authManager,
      nowMs: () => now
    })
    const desktopEventHandler = createDesktopEngineEventHandler({
      logger,
      windowBus,
      getRuntime: () => rt,
      getEngine: () => engineRef
    })

    const engine = new OpenAgentsEngine({
      cwd: workspace,
      apiOrigin: origin,
      configDir: cfgDir,
      databasePath: dbPath,
      requireAuth: true,
      initialAuthHeader: `Bearer ${authManager.currentSession!.accessToken}`,
      refreshAuthHeader: ({ force }) => authManager.getFreshAuthHeader({ force }),
      onEvent: (ev) => {
        rawEngineEvents.push(ev)
        desktopEventHandler(ev)
      }
    })
    engineRef = engine

    rt = {
      logger,
      windowBus,
      authCoordinator,
      authManager,
      terminalManager: { syncAllMirrors: () => {} },
      engine,
      prefs: { ...DEFAULT_DESKTOP_PREFS, notificationsEnabled: false },
      authVerified: true,
      localOnlyMode: false,
      authCheckInFlight: false,
      replyPreviewByConv: new Map(),
      pendingApprovalIds: new Set<string>()
    } as unknown as DesktopRuntime

    try {
      engine.setConversation("conv-14332-401")
      await engine.sendPrompt("hi", { conversationId: "conv-14332-401" })
      await engine.waitForIdle()

      expect(inferenceHits).toBe(1)
      expect(refreshHits).toBeGreaterThanOrEqual(1)
      expect(authManager.currentSession).toBeNull()
      expect(rt.authVerified).toBe(false)

      // Sign-in screen shown to renderer
      expect(
        webEvents.some((e) => e["kind"] === "auth" && e["state"] === "signed_out")
      ).toBe(true)

      // Engine emitted auth_lost and ended with friendly session-expired text (never raw "Authentication required")
      expect(rawEngineEvents.some((e) => e.kind === "auth_lost" && e.status === 401)).toBe(true)
      const ended = rawEngineEvents.find(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "ended" }> => e.kind === "ended"
      )
      expect(ended?.ending).toBe("auth_required")
      expect(ended?.text).toBe(SESSION_EXPIRED_ERROR_MESSAGE)
      expect(ended?.text).not.toContain("Authentication required")
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }, 30_000)

  it("inference 401 after a successful forced refresh re-verifies via auth_lost and returns to sign-in", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-14332-e2e-retry-401-"))
    const workspace = path.join(tmp, "ws")
    const cfgDir = path.join(tmp, "cfg")
    const dbPath = path.join(tmp, "opencode.db")
    const authFile = path.join(tmp, "desktop-auth.json")
    fs.mkdirSync(workspace, { recursive: true })
    fs.mkdirSync(cfgDir, { recursive: true })

    let accountHits = 0
    const seenInferenceHeaders: Array<string> = []
    const server = http.createServer(async (req, res) => {
      for await (const _chunk of req) {
        // drain
      }
      if (req.url === "/api/auth/refresh") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            access_token: "oa_at_still_rejected",
            refresh_token: "oa_rt_2",
            expires_in: 3600
          })
        )
        return
      }
      if (req.url === "/api/auth/account") {
        accountHits += 1
        res.writeHead(401, { "content-type": "application/json" })
        res.end(JSON.stringify({ logged_in: false, error: "Authentication required" }))
        return
      }
      if (req.url === "/api/v1/inference") {
        seenInferenceHeaders.push(String(req.headers.authorization ?? ""))
        res.writeHead(401, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "Authentication required" }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port
    const origin = `http://127.0.0.1:${port}`

    const now = 1_765_000_000_000
    writeSeedSession(authFile, origin, now)

    const authManager = new DesktopAuthManager({
      apiOrigin: origin,
      authFilePath: authFile,
      nowMs: () => now
    })
    const webEvents: Array<Record<string, unknown>> = []
    const windowBus = makeFakeWindowBus(webEvents)
    const logger = new DesktopLogger(":memory:")
    const rawEngineEvents: Array<OpenAgentsEngineEvent> = []
    let rt: DesktopRuntime | null = null
    let engineRef: OpenAgentsEngine | null = null

    const authCoordinator = createAuthModeCoordinator({
      ensureRuntime: () => rt!,
      getRuntime: () => rt,
      windowBus,
      authManager,
      nowMs: () => now
    })
    const desktopEventHandler = createDesktopEngineEventHandler({
      logger,
      windowBus,
      getRuntime: () => rt,
      getEngine: () => engineRef
    })

    const engine = new OpenAgentsEngine({
      cwd: workspace,
      apiOrigin: origin,
      configDir: cfgDir,
      databasePath: dbPath,
      requireAuth: true,
      initialAuthHeader: `Bearer ${authManager.currentSession!.accessToken}`,
      refreshAuthHeader: ({ force }) => authManager.getFreshAuthHeader({ force }),
      onEvent: (ev) => {
        rawEngineEvents.push(ev)
        desktopEventHandler(ev)
      }
    })
    engineRef = engine

    rt = {
      logger,
      windowBus,
      authCoordinator,
      authManager,
      terminalManager: { syncAllMirrors: () => {} },
      engine,
      prefs: { ...DEFAULT_DESKTOP_PREFS, notificationsEnabled: false },
      authVerified: true,
      localOnlyMode: false,
      authCheckInFlight: false,
      replyPreviewByConv: new Map(),
      pendingApprovalIds: new Set<string>()
    } as unknown as DesktopRuntime

    try {
      engine.setConversation("conv-14332-retry-401")
      await engine.sendPrompt("hi", { conversationId: "conv-14332-retry-401" })
      await engine.waitForIdle()

      await vi.waitFor(() => {
        expect(rt!.authVerified).toBe(false)
      })
      expect(seenInferenceHeaders).toEqual(["Bearer oa_at_initial", "Bearer oa_at_still_rejected"])
      expect(accountHits).toBeGreaterThanOrEqual(1)
      expect(authManager.currentSession).toBeNull()
      expect(webEvents.some((e) => e["kind"] === "auth" && e["state"] === "signed_out")).toBe(true)
      const ended = rawEngineEvents.find(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "ended" }> => e.kind === "ended"
      )
      expect(ended?.ending).toBe("auth_required")
      expect(ended?.text).toBe(SESSION_EXPIRED_ERROR_MESSAGE)
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }, 30_000)

  it("refreshes a 1-hour expired access token automatically on the next send after being idle (#14236 regression guard)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-14332-idle-refresh-"))
    const workspace = path.join(tmp, "ws")
    const cfgDir = path.join(tmp, "cfg")
    const dbPath = path.join(tmp, "opencode.db")
    const authFile = path.join(tmp, "desktop-auth.json")
    fs.mkdirSync(workspace, { recursive: true })
    fs.mkdirSync(cfgDir, { recursive: true })

    let refreshHits = 0
    const seenInferenceHeaders: Array<string> = []
    const server = http.createServer(async (req, res) => {
      for await (const _chunk of req) {
        // drain
      }
      if (req.url === "/api/auth/refresh") {
        refreshHits += 1
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            account: "acct_14332",
            access_token: "oa_at_fresh_after_1h",
            refresh_token: "oa_rt_fresh_after_1h",
            expires_in: 3600
          })
        )
        return
      }
      if (req.url === "/api/v1/inference") {
        const auth = String(req.headers.authorization ?? "")
        seenInferenceHeaders.push(auth)
        if (auth !== "Bearer oa_at_fresh_after_1h") {
          res.writeHead(401, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: "Authentication required" }))
          return
        }
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        res.write(
          `data: ${JSON.stringify({
            id: "cmpl-idle-ok",
            object: "chat.completion.chunk",
            created: 1,
            model: "google/gemini-4-neon",
            choices: [
              { index: 0, delta: { role: "assistant", content: "IDLE_REFRESH_OK" }, finish_reason: null }
            ]
          })}\n\n`
        )
        res.write(
          `data: ${JSON.stringify({
            id: "cmpl-idle-ok",
            object: "chat.completion.chunk",
            created: 1,
            model: "google/gemini-4-neon",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
          })}\n\n`
        )
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port
    const origin = `http://127.0.0.1:${port}`

    let now = 1_765_000_000_000
    writeSeedSession(authFile, origin, now)

    const authManager = new DesktopAuthManager({
      apiOrigin: origin,
      authFilePath: authFile,
      nowMs: () => now
    })
    const events: Array<OpenAgentsEngineEvent> = []
    const engine = new OpenAgentsEngine({
      cwd: workspace,
      apiOrigin: origin,
      configDir: cfgDir,
      databasePath: dbPath,
      requireAuth: true,
      initialAuthHeader: `Bearer ${authManager.currentSession!.accessToken}`,
      refreshAuthHeader: ({ force }) => authManager.getFreshAuthHeader({ force }),
      onEvent: (ev) => events.push(ev)
    })

    try {
      // Simulate app sitting idle past the 1-hour access token expiry
      now += 3_900_000

      engine.setConversation("conv-14332-idle")
      await engine.sendPrompt("still here?", { conversationId: "conv-14332-idle" })
      await engine.waitForIdle()

      expect(refreshHits).toBe(1)
      expect(seenInferenceHeaders).toEqual(["Bearer oa_at_fresh_after_1h"])
      expect(authManager.currentSession?.accessToken).toBe("oa_at_fresh_after_1h")
      const reply = events
        .filter((e): e is Extract<OpenAgentsEngineEvent, { kind: "reply" }> => e.kind === "reply")
        .map((e) => e.text)
        .join("")
      expect(reply).toContain("IDLE_REFRESH_OK")
      const ended = events.find(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "ended" }> => e.kind === "ended"
      )
      expect(ended?.ending).toBe("finished")
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }, 30_000)

  it("ignores onSessionChange(null) while in local_only mode and suppresses session-lost log on intentional logout", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-14332-local-logout-"))
    try {
      const origin = "http://127.0.0.1:41996"
      const authFile = path.join(tmp, "desktop-auth.json")
      const now = 1_765_000_000_000
      writeSeedSession(authFile, origin, now)

      const fetchStub: typeof fetch = async (input) => {
        const url = String(input)
        if (url.endsWith("/api/auth/logout")) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        return new Response(JSON.stringify({ error: "invalid_grant" }), {
          status: 401,
          headers: { "content-type": "application/json" }
        })
      }

      const authManager = new DesktopAuthManager({
        apiOrigin: origin,
        authFilePath: authFile,
        fetchImpl: fetchStub,
        nowMs: () => now
      })

      const webEvents: Array<Record<string, unknown>> = []
      const windowBus = makeFakeWindowBus(webEvents)
      const logger = new DesktopLogger(":memory:")
      let interruptCalls = 0
      let rt!: DesktopRuntime
      const authCoordinator = createAuthModeCoordinator({
        ensureRuntime: () => rt,
        getRuntime: () => rt,
        windowBus,
        authManager,
        nowMs: () => now
      })
      rt = {
        logger,
        store: {
          savePrefs: (patch: Partial<DesktopPrefs>) => {
            rt.prefs = { ...rt.prefs, ...patch }
            return rt.prefs
          }
        },
        windowBus,
        authCoordinator,
        authManager,
        engine: {
          setAccessToken: () => {},
          interruptAll: async () => {
            interruptCalls += 1
          },
          isTurnActive: () => false
        },
        prefs: { ...DEFAULT_DESKTOP_PREFS, localOnlyMode: true },
        authVerified: false,
        localOnlyMode: true,
        authCheckInFlight: false,
        replyPreviewByConv: new Map()
      } as unknown as DesktopRuntime

      // In localOnlyMode, refresh rejection clears the stale cloud token without evicting local_only or interrupting local turns
      await authManager.getFreshAuthHeader({ force: true })
      expect(authManager.currentSession).toBeNull()
      expect(rt.localOnlyMode).toBe(true)
      expect(interruptCalls).toBe(0)
      expect(webEvents).toEqual([])
      expect(
        logger.getRecentEntries().some((e) => e.message === "Session lost (refresh rejected)")
      ).toBe(false)

      // Intentional performLogout must log "Logged out" and NOT "Session lost (refresh rejected)"
      writeSeedSession(authFile, origin, now)
      const authManager2 = new DesktopAuthManager({
        apiOrigin: origin,
        authFilePath: authFile,
        fetchImpl: fetchStub,
        nowMs: () => now
      })
      const logger2 = new DesktopLogger(":memory:")
      let rt2!: DesktopRuntime
      const coord2 = createAuthModeCoordinator({
        ensureRuntime: () => rt2,
        getRuntime: () => rt2,
        windowBus,
        authManager: authManager2,
        nowMs: () => now
      })
      rt2 = {
        ...rt,
        logger: logger2,
        authCoordinator: coord2,
        authManager: authManager2,
        prefs: { ...DEFAULT_DESKTOP_PREFS, localOnlyMode: false },
        authVerified: true,
        localOnlyMode: false
      } as unknown as DesktopRuntime

      await coord2.performLogout()
      expect(authManager2.currentSession).toBeNull()
      expect(rt2.authVerified).toBe(false)
      expect(rt2.localOnlyMode).toBe(true)
      expect(rt2.prefs.runtimeTrack).toBe("local")
      expect(logger2.getRecentEntries().some((e) => e.message === "Logged out")).toBe(true)
      expect(
        logger2.getRecentEntries().some((e) => e.message === "Session lost (refresh rejected)")
      ).toBe(false)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("proactive refresh 401 after 1-hour idle clears session, shows sign-in, and ends turn with session-expired error", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-14332-idle-401-"))
    const workspace = path.join(tmp, "ws")
    const cfgDir = path.join(tmp, "cfg")
    const dbPath = path.join(tmp, "opencode.db")
    const authFile = path.join(tmp, "desktop-auth.json")
    fs.mkdirSync(workspace, { recursive: true })
    fs.mkdirSync(cfgDir, { recursive: true })

    let inferenceHits = 0
    const server = http.createServer(async (req, res) => {
      for await (const _chunk of req) {
        // drain
      }
      if (req.url === "/api/auth/refresh") {
        res.writeHead(401, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "invalid_grant" }))
        return
      }
      if (req.url === "/api/v1/inference") {
        inferenceHits += 1
        res.writeHead(401, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "Authentication required" }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port
    const origin = `http://127.0.0.1:${port}`

    let now = 1_765_000_000_000
    writeSeedSession(authFile, origin, now)

    const authManager = new DesktopAuthManager({
      apiOrigin: origin,
      authFilePath: authFile,
      nowMs: () => now
    })
    const webEvents: Array<Record<string, unknown>> = []
    const windowBus = makeFakeWindowBus(webEvents)
    const logger = new DesktopLogger(":memory:")
    const rawEngineEvents: Array<OpenAgentsEngineEvent> = []
    let rt: DesktopRuntime | null = null
    let engineRef: OpenAgentsEngine | null = null

    const authCoordinator = createAuthModeCoordinator({
      ensureRuntime: () => rt!,
      getRuntime: () => rt,
      windowBus,
      authManager,
      nowMs: () => now
    })
    const desktopEventHandler = createDesktopEngineEventHandler({
      logger,
      windowBus,
      getRuntime: () => rt,
      getEngine: () => engineRef
    })
    const engine = new OpenAgentsEngine({
      cwd: workspace,
      apiOrigin: origin,
      configDir: cfgDir,
      databasePath: dbPath,
      requireAuth: true,
      initialAuthHeader: `Bearer ${authManager.currentSession!.accessToken}`,
      refreshAuthHeader: ({ force }) => authManager.getFreshAuthHeader({ force }),
      onEvent: (ev) => {
        rawEngineEvents.push(ev)
        desktopEventHandler(ev)
      }
    })
    engineRef = engine

    rt = {
      logger,
      windowBus,
      authCoordinator,
      authManager,
      terminalManager: { syncAllMirrors: () => {} },
      engine,
      prefs: { ...DEFAULT_DESKTOP_PREFS, notificationsEnabled: false },
      authVerified: true,
      localOnlyMode: false,
      authCheckInFlight: false,
      replyPreviewByConv: new Map(),
      pendingApprovalIds: new Set<string>()
    } as unknown as DesktopRuntime

    try {
      now += 3_900_000
      engine.setConversation("conv-14332-idle-401")
      await engine.sendPrompt("hi after outage", { conversationId: "conv-14332-idle-401" })
      await engine.waitForIdle()

      expect(inferenceHits).toBe(0)
      expect(authManager.currentSession).toBeNull()
      expect(rt.authVerified).toBe(false)
      expect(webEvents.some((e) => e["kind"] === "auth" && e["state"] === "signed_out")).toBe(true)
      const ended = rawEngineEvents.find(
        (e): e is Extract<OpenAgentsEngineEvent, { kind: "ended" }> => e.kind === "ended"
      )
      expect(ended?.ending).toBe("auth_required")
      expect(ended?.text).toBe(SESSION_EXPIRED_ERROR_MESSAGE)
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }, 30_000)

  it("toggling Local -> Cloud while signed in restores the verified session without forcing re-login", () => {
    const webEvents: Array<Record<string, unknown>> = []
    const windowBus = makeFakeWindowBus(webEvents)
    const logger = new DesktopLogger(":memory:")
    const session = {
      accessToken: "tok_verified_cloud",
      refreshToken: "ref_verified_cloud",
      accountId: "wos_jordan",
      email: "jordan@arenahall.io",
      label: "Jordan",
      expiresAtMs: Date.now() + 3_600_000
    }
    let savedPrefs: DesktopPrefs = {
      ...DEFAULT_DESKTOP_PREFS,
      localOnlyMode: false,
      openagentsMode: "cloud",
      runtimeTrack: "pro",
      selectedModel: "google/gemini-4-neon"
    }
    const tokensSet: Array<string | null> = []
    let rt: DesktopRuntime | null = null
    const authCoordinator = createAuthModeCoordinator({
      ensureRuntime: () => rt!,
      getRuntime: () => rt,
      windowBus
    })
    rt = {
      logger,
      windowBus,
      authCoordinator,
      authManager: {
        currentSession: session,
        onSessionChange: () => () => {}
      },
      store: {
        savePrefs: (patch: Partial<DesktopPrefs>) => {
          savedPrefs = { ...savedPrefs, ...patch }
          return savedPrefs
        }
      },
      engine: {
        start: async () => {},
        hydrateJobsForConversation: async () => {},
        setAccessToken: (t: string | null) => {
          tokensSet.push(t)
        },
        setBillingTeamId: () => {},
        setModel: () => {},
        isTurnActive: () => false
      },
      localModels: {
        handlePrefsChanged: () => {},
        probeAndPrewarmIfConfigured: async () => {}
      },
      qwen4Local: {
        getServerSnapshot: () => ({ state: "idle" })
      },
      prefs: savedPrefs,
      authVerified: true,
      localOnlyMode: false,
      authCheckInFlight: false,
      replyPreviewByConv: new Map(),
      pendingApprovalIds: new Set<string>()
    } as unknown as DesktopRuntime

    authCoordinator.enterLocalOnlyMode()
    expect(rt.localOnlyMode).toBe(true)
    expect(webEvents.at(-1)).toMatchObject({ kind: "auth", state: "local_only" })

    authCoordinator.exitLocalOnlyMode()
    expect(rt.localOnlyMode).toBe(false)
    expect(rt.authVerified).toBe(true)
    expect(savedPrefs.openagentsMode).toBe("cloud")
    expect(savedPrefs.localOnlyMode).toBe(false)
    expect(tokensSet.at(-1)).toBe(session.accessToken)
    expect(webEvents.at(-1)).toMatchObject({
      kind: "auth",
      state: "signed_in",
      accountId: "wos_jordan",
      email: "jordan@arenahall.io"
    })
    expect(webEvents.some((e) => e["kind"] === "auth" && e["state"] === "signed_out")).toBe(false)
  })
})
