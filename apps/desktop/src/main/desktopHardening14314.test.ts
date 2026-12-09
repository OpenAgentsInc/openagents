// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"

const {
  ipcListeners,
  ipcInvokeHandlers,
  createdMockWindows,
  dialogState,
  saveDialogCalls,
  externalUrls,
  externalState,
  MockBrowserWindow
} = vi.hoisted(() => {
  const ipcListeners = new Map<string, (...args: Array<unknown>) => unknown>()
  const ipcInvokeHandlers = new Map<string, (...args: Array<unknown>) => unknown>()
  const createdMockWindows: Array<MockBrowserWindowImpl> = []
  const dialogState: { result: { canceled: boolean; filePath?: string } } = {
    result: { canceled: true }
  }
  const saveDialogCalls: Array<unknown> = []
  const externalUrls: Array<string> = []
  const externalState: { hook: ((url: string) => Promise<void> | void) | null } = { hook: null }

  class MockBrowserWindowImpl {
    static getAllWindows(): Array<MockBrowserWindowImpl> {
      return createdMockWindows.filter((w) => !w.destroyed)
    }
    static fromWebContents(): MockBrowserWindowImpl | null {
      return createdMockWindows[0] ?? null
    }

    readonly opts: Record<string, unknown>
    private destroyed = false
    private readonly handlers = new Map<string, Array<(...args: Array<unknown>) => void>>()
    private readonly wcHandlers = new Map<string, Array<(...args: Array<unknown>) => void>>()
    readonly sentMessages: Array<{ channel: string; payload: unknown }> = []

    readonly webContents = {
      mainFrame: { url: "openagents://app/index.html" },
      isDestroyed: () => this.destroyed,
      getURL: () => "openagents://app/index.html",
      send: (channel: string, payload?: unknown) => {
        this.sentMessages.push({ channel, payload })
      },
      on: (ev: string, fn: (...args: Array<unknown>) => void) => {
        const list = this.wcHandlers.get(ev) ?? []
        list.push(fn)
        this.wcHandlers.set(ev, list)
      },
      setWindowOpenHandler: () => {},
      navigationHistory: {
        canGoBack: () => false,
        canGoForward: () => false
      }
    }

    constructor(opts: Record<string, unknown> = {}) {
      this.opts = opts
      createdMockWindows.push(this)
    }

    on(ev: string, fn: (...args: Array<unknown>) => void): this {
      const list = this.handlers.get(ev) ?? []
      list.push(fn)
      this.handlers.set(ev, list)
      return this
    }

    once(ev: string, fn: (...args: Array<unknown>) => void): this {
      const wrapper = (...args: Array<unknown>) => {
        const list = this.handlers.get(ev) ?? []
        this.handlers.set(
          ev,
          list.filter((f) => f !== wrapper)
        )
        fn(...args)
      }
      return this.on(ev, wrapper)
    }

    emit(ev: string, ...args: Array<unknown>): void {
      for (const fn of [...(this.handlers.get(ev) ?? [])]) {
        fn(...args)
      }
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
      return { x: 100, y: 100, width: 1200, height: 800 }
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

  return {
    ipcListeners,
    ipcInvokeHandlers,
    createdMockWindows,
    dialogState,
    saveDialogCalls,
    externalUrls,
    externalState,
    MockBrowserWindow: MockBrowserWindowImpl
  }
})

type MockBrowserWindow = InstanceType<typeof MockBrowserWindow>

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
    showSaveDialog: vi.fn(async (...args: Array<unknown>) => {
      saveDialogCalls.push(args)
      return dialogState.result
    }),
    showMessageBox: vi.fn(async () => ({ response: 0, checkboxChecked: false }))
  },
  globalShortcut: {
    register: () => true,
    unregister: () => {}
  },
  ipcMain: {
    handle: (ch: string, fn: (...args: Array<unknown>) => unknown) => {
      ipcInvokeHandlers.set(ch, fn)
    },
    removeHandler: (ch: string) => {
      ipcInvokeHandlers.delete(ch)
    },
    on: (ch: string, fn: (...args: Array<unknown>) => void) => {
      ipcListeners.set(ch, fn)
    }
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
  shell: {
    openExternal: vi.fn(async (url: string) => {
      externalUrls.push(url)
      if (externalState.hook) {
        await externalState.hook(url)
      }
    }),
    openPath: async () => "",
    showItemInFolder: vi.fn()
  },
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

import { app } from "electron"
import {
  OA_IPC,
  validateComputerUseEvaluateParams,
  type DesktopIdeInvokeRequest
} from "../shared/ipc.ts"
import {
  DesktopAuthManager,
  WORKOS_ACCESS_TOKEN_SECRET_NAME,
  WORKOS_REFRESH_TOKEN_SECRET_NAME,
  type DesktopAuthSession
} from "./auth.ts"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import {
  listWorkspaceDirectory,
  readWorkspaceFile,
  resolveWorkspaceAbsolutePath,
  searchWorkspaceFiles,
  writeWorkspaceFile
} from "./ide/files.ts"
import {
  commitGitChanges,
  createGitWorktree,
  initGitRepository,
  stageAllGitFiles,
  switchGitBranch
} from "./ide/git.ts"
import { handleDesktopMessageWithContext } from "./ipc/desktopMessageRouter.ts"
import { handleIdeInvokeWithContext } from "./ipc/ideInvokeHandlers.ts"
import { exportDiagnosticsBundle } from "./native.ts"
import { ErgoLocalSupervisor } from "./psionic/ergo-local.ts"
import { createDesktopStore, type DesktopSecretCipher } from "./storage.ts"
import { buildDesktopRendererCsp, resetDesktopCspHeadersForTests } from "./windows/csp.ts"
import {
  createAppBrowserWindow,
  createEarlyWindow,
  resetEarlyWindowsForTests,
  setAppWindowCreatedListener
} from "./windows/early.ts"
import { DesktopWindowRegistry } from "./windows/registry.ts"
import {
  getLiveWebAppUrl,
  isRendererUrl,
  isTrustedIpcSender
} from "./windows/scheme.ts"
import { createTrustedIpcHandlers } from "./workspace/workingDirSwitcher.ts"

const cleanupDirs: Array<string> = []
const prevChannel = process.env["OA_CHANNEL"]
const prevCloudOrigin = process.env["OA_CLOUD_ORIGIN"]
const prevLiveWeb = process.env["OA_DESKTOP_LIVE_WEB"]

function makeTempDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(d)
  return d
}

function makeTestAesCipher(): DesktopSecretCipher {
  const key = crypto.createHash("sha256").update("oa-test-keychain-master-key").digest()
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plainText: string) => {
      const iv = crypto.randomBytes(12)
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv)
      const enc = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()])
      const tag = cipher.getAuthTag()
      return Buffer.concat([iv, tag, enc])
    },
    decryptString: (buf: Buffer) => {
      const iv = buf.subarray(0, 12)
      const tag = buf.subarray(12, 28)
      const enc = buf.subarray(28)
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv)
      decipher.setAuthTag(tag)
      return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8")
    }
  }
}

afterEach(() => {
  externalState.hook = null
  externalUrls.length = 0
  saveDialogCalls.length = 0
  dialogState.result = { canceled: true }
  createdMockWindows.length = 0
  ipcListeners.clear()
  ipcInvokeHandlers.clear()
  resetEarlyWindowsForTests()
  resetDesktopCspHeadersForTests()
  ;(app as unknown as { isPackaged: boolean }).isPackaged = false
  if (prevChannel === undefined) delete process.env["OA_CHANNEL"]
  else process.env["OA_CHANNEL"] = prevChannel
  if (prevCloudOrigin === undefined) delete process.env["OA_CLOUD_ORIGIN"]
  else process.env["OA_CLOUD_ORIGIN"] = prevCloudOrigin
  if (prevLiveWeb === undefined) delete process.env["OA_DESKTOP_LIVE_WEB"]
  else process.env["OA_DESKTOP_LIVE_WEB"] = prevLiveWeb
  while (cleanupDirs.length > 0) {
    fs.rmSync(cleanupDirs.pop()!, { recursive: true, force: true })
  }
})

describe("Desktop security & process hardening (#14314)", () => {
  it("enforces post-boot Effect Schema validation on OA_IPC.IDE_INVOKE & computerUseEvaluate and requires event.senderFrame === event.sender.mainFrame", async () => {
    const mainFrame = { url: "openagents://app/index.html" }
    const trustedEvent = { senderFrame: mainFrame, sender: { mainFrame } }
    const subframeSpoofEvent = {
      senderFrame: { url: "openagents://app/index.html" },
      sender: { mainFrame }
    }

    expect(isTrustedIpcSender(trustedEvent)).toBe(true)
    expect(isTrustedIpcSender(subframeSpoofEvent)).toBe(false)
    expect(isTrustedIpcSender({ senderFrame: mainFrame })).toBe(false)

    const invokedPayloads: Array<DesktopIdeInvokeRequest> = []
    const handlers = createTrustedIpcHandlers({
      getInitialState: () => ({
        os: "macos",
        cwd: "/tmp",
        recentCwds: ["/tmp"],
        version: "1.0.0",
        channel: "prod"
      }),
      handleIdeInvoke: async (req) => {
        invokedPayloads.push(req)
        return { ok: true, method: req.method }
      },
      handleMessage: () => {}
    })

    for (const invalid of [
      null,
      undefined,
      "ideGetState",
      42,
      {},
      { method: "" },
      { method: "   " },
      { method: "x".repeat(129) },
      { method: 123 },
      { method: "ideGetState", params: "not-a-record" },
      { method: "ideGetState", params: [1, 2, 3] }
    ]) {
      const res = await handlers.ideInvoke(trustedEvent, invalid)
      expect(res["ok"]).toBe(false)
    }
    expect(invokedPayloads).toHaveLength(0)

    const validRes = await handlers.ideInvoke(trustedEvent, {
      method: "  ideLogs  ",
      params: { limit: 10 }
    })
    expect(validRes).toEqual({ ok: true, method: "ideLogs" })
    expect(invokedPayloads).toEqual([{ method: "ideLogs", params: { limit: 10 } }])

    // Verify Effect Schema validation on `computerUseEvaluate` inside `handleIdeInvokeWithContext`
    const fakeRuntime = {
      localModels: { handleInvoke: async () => null }
    } as unknown as DesktopRuntime
    const invokeCtx = {
      ensureRuntime: () => fakeRuntime,
      pushIdeEventToWeb: () => {},
      refreshGitStatusAndPush: async () => ({
        isGitRepo: false,
        cwd: "/tmp",
        branch: "",
        ahead: 0,
        behind: 0,
        totalAdditions: 0,
        totalDeletions: 0,
        files: []
      }),
      applyWorkingDirectory: () => true,
      pickWorkingDirectory: async () => {},
      handleExportDiagnostics: async () => ({ ok: true }),
      attachWindowListeners: () => {}
    }

    for (const badCuParams of [
      {},
      { proposal: { sessionId: "s1", action: "invalid_action", targetPid: 100 }, snapshot: {} },
      {
        proposal: { sessionId: "", action: "click", targetPid: 100, x: 10, y: 10 },
        snapshot: {
          secureEventInputEnabled: false,
          lastHumanHidAgeMs: 1200,
          windowsFrontToBack: []
        }
      },
      {
        proposal: { sessionId: "s1", action: "click", targetPid: -5, x: 10, y: 10 },
        snapshot: {
          secureEventInputEnabled: false,
          lastHumanHidAgeMs: 1200,
          windowsFrontToBack: []
        }
      },
      {
        proposal: { sessionId: "s1", action: "click", targetPid: 100, x: Number.NaN, y: 10 },
        snapshot: {
          secureEventInputEnabled: false,
          lastHumanHidAgeMs: 1200,
          windowsFrontToBack: []
        }
      }
    ]) {
      expect(validateComputerUseEvaluateParams(badCuParams).ok).toBe(false)
      const rejected = await handleIdeInvokeWithContext(invokeCtx, {
        method: "computerUseEvaluate",
        params: badCuParams as Record<string, unknown>
      })
      expect(rejected["ok"]).toBe(false)
    }

    const validCu = await handleIdeInvokeWithContext(invokeCtx, {
      method: "computerUseEvaluate",
      params: {
        proposal: { sessionId: "cu-sec", action: "click", targetPid: 4242, x: 150, y: 150 },
        snapshot: {
          secureEventInputEnabled: false,
          focusedElementRole: "AXButton",
          lastHumanHidAgeMs: 2_000,
          windowsFrontToBack: [
            {
              windowId: 10,
              ownerPid: 4242,
              ownerName: "Editor",
              zOrder: 0,
              bounds: { x: 100, y: 100, width: 400, height: 300 },
              onActiveSpace: true
            }
          ]
        },
        grantedPids: [4242],
        sessionHaloActive: true
      }
    })
    expect(validCu).toEqual({
      ok: true,
      decision: { allowed: true, targetPid: 4242, hitWindowId: 10 }
    })
  })

  it("strips caller-supplied outputPath in renderer ideExportDiagnostics and always prompts via showSaveDialog", async () => {
    const tmp = makeTempDir("oa-diag-strip-")
    const attackerTarget = path.join(tmp, "arbitrary-overwrite.json")
    const userApprovedTarget = path.join(tmp, "user-confirmed-diag.json")
    const smokeInternalTarget = path.join(tmp, "internal-smoke-diag.json")

    let receivedArgsCount = -1
    const fakeRuntime = {
      localModels: { handleInvoke: async () => null }
    } as unknown as DesktopRuntime
    const invokeCtx = {
      ensureRuntime: () => fakeRuntime,
      pushIdeEventToWeb: () => {},
      refreshGitStatusAndPush: async () => ({
        isGitRepo: false,
        cwd: "/tmp",
        branch: "",
        ahead: 0,
        behind: 0,
        totalAdditions: 0,
        totalDeletions: 0,
        files: []
      }),
      applyWorkingDirectory: () => true,
      pickWorkingDirectory: async () => {},
      handleExportDiagnostics: async (...args: Array<unknown>) => {
        receivedArgsCount = args.length
        const res = await exportDiagnosticsBundle(null, () => ({ probe: "ok" }))
        return res as unknown as Record<string, unknown>
      },
      attachWindowListeners: () => {}
    }

    // 1. User cancels save dialog -> attacker's `outputPath` is stripped and never written
    dialogState.result = { canceled: true }
    const canceledRes = await handleIdeInvokeWithContext(invokeCtx, {
      method: "ideExportDiagnostics",
      params: { outputPath: attackerTarget }
    })
    expect(receivedArgsCount).toBe(0)
    expect(saveDialogCalls).toHaveLength(1)
    expect(canceledRes).toEqual({ ok: false, canceled: true })
    expect(fs.existsSync(attackerTarget)).toBe(false)

    // 2. User confirms save dialog -> writes ONLY to `showSaveDialog` chosen path, never `params.outputPath`
    dialogState.result = { canceled: false, filePath: userApprovedTarget }
    const savedRes = await handleIdeInvokeWithContext(invokeCtx, {
      method: "ideExportDiagnostics",
      params: { outputPath: attackerTarget }
    })
    expect(saveDialogCalls).toHaveLength(2)
    expect(savedRes).toEqual({ ok: true, path: userApprovedTarget })
    expect(fs.existsSync(attackerTarget)).toBe(false)
    expect(JSON.parse(fs.readFileSync(userApprovedTarget, "utf8"))["probe"]).toBe("ok")

    // 3. Internal main-process programmatic export still works for headless smoke verification
    const internalRes = await exportDiagnosticsBundle(
      null,
      () => ({ smoke: true }),
      { outputPath: smokeInternalTarget, reveal: false }
    )
    expect(internalRes).toEqual({ ok: true, path: smokeInternalTarget })
    expect(saveDialogCalls).toHaveLength(2)
    expect(JSON.parse(fs.readFileSync(smokeInternalTarget, "utf8"))["smoke"]).toBe(true)
  })

  it("encrypts WorkOS accessToken & refreshToken via DesktopStore safeStorage, migrates/scrubs legacy plaintext desktop-auth.json, and ignores stray loopback OAuth requests", async () => {
    const tmp = makeTempDir("oa-auth-safestorage-")
    const authFile = path.join(tmp, "desktop-auth.json")
    const dbFile = path.join(tmp, "desktop.db")
    const store = createDesktopStore(dbFile)
    const cipher = makeTestAesCipher()
    const origin = "https://openagents.com"
    const now = 1_850_000_000_000

    try {
      // 1. Seed a legacy plaintext `desktop-auth.json` and verify seamless migration + disk scrubbing
      const legacyPlaintext: DesktopAuthSession = {
        origin,
        accountId: "acc_legacy_1",
        email: "alice@openagents.com",
        label: "Alice",
        workosUserId: "user_01",
        accessToken: "wos_secret_access_plaintext_v1",
        refreshToken: "wos_secret_refresh_plaintext_v1",
        expiresAtMs: now + 3_600_000
      }
      fs.writeFileSync(authFile, JSON.stringify(legacyPlaintext, null, 2), "utf8")

      const migratedMgr = new DesktopAuthManager({
        apiOrigin: origin,
        authFilePath: authFile,
        store,
        cipher,
        nowMs: () => now
      })
      expect(migratedMgr.currentSession?.accessToken).toBe("wos_secret_access_plaintext_v1")
      expect(migratedMgr.currentSession?.refreshToken).toBe("wos_secret_refresh_plaintext_v1")

      // `desktop-auth.json` MUST be scrubbed of `accessToken` and `refreshToken` on disk!
      const scrubbedJsonText = fs.readFileSync(authFile, "utf8")
      expect(scrubbedJsonText).not.toContain("wos_secret_access_plaintext_v1")
      expect(scrubbedJsonText).not.toContain("wos_secret_refresh_plaintext_v1")
      const scrubbedParsed = JSON.parse(scrubbedJsonText) as Record<string, unknown>
      expect("accessToken" in scrubbedParsed).toBe(false)
      expect("refreshToken" in scrubbedParsed).toBe(false)
      expect(scrubbedParsed["accountId"]).toBe("acc_legacy_1")

      // SQLite store MUST hold AES-GCM ciphertext, NOT UTF-8 or base64 plaintext!
      const rawSqliteBytes = fs.readFileSync(dbFile).toString("utf8")
      expect(rawSqliteBytes).not.toContain("wos_secret_access_plaintext_v1")
      expect(rawSqliteBytes).not.toContain(
        Buffer.from("wos_secret_access_plaintext_v1", "utf8").toString("base64")
      )
      expect(store.getSecret(WORKOS_ACCESS_TOKEN_SECRET_NAME, cipher)).toBe(
        "wos_secret_access_plaintext_v1"
      )
      expect(store.getSecret(WORKOS_REFRESH_TOKEN_SECRET_NAME, cipher)).toBe(
        "wos_secret_refresh_plaintext_v1"
      )

      // Reloading from scrubbed `desktop-auth.json` + encrypted `DesktopStore` restores full session
      const reloadedMgr = new DesktopAuthManager({
        apiOrigin: origin,
        authFilePath: authFile,
        store,
        cipher,
        nowMs: () => now
      })
      expect(reloadedMgr.currentSession).toEqual(legacyPlaintext)

      // 2. Loopback OAuth server ignores `/favicon.ico`, wrong paths, and callbacks missing `code`/`error`
      let strayResponses: Array<number> = []
      externalState.hook = async (authorizeUrlStr: string) => {
        const authUrl = new URL(authorizeUrlStr)
        const state = authUrl.searchParams.get("state") ?? ""
        const match = /^oa_loopback:(\d+):/.exec(state)
        expect(match).not.toBeNull()
        const port = Number(match![1])

        const rFavicon = await fetch(`http://127.0.0.1:${port}/favicon.ico`)
        const rWrongPath = await fetch(`http://127.0.0.1:${port}/other?code=premature&state=${encodeURIComponent(state)}`)
        const rMissingCode = await fetch(`http://127.0.0.1:${port}/auth/callback?state=${encodeURIComponent(state)}`)
        strayResponses = [rFavicon.status, rWrongPath.status, rMissingCode.status]

        // Now deliver the real WorkOS loopback callback
        const rValid = await fetch(
          `http://127.0.0.1:${port}/auth/callback?code=wos_oauth_code_99&state=${encodeURIComponent(state)}`
        )
        expect(rValid.status).toBe(200)
      }

      const oauthMgr = new DesktopAuthManager({
        apiOrigin: origin,
        authFilePath: authFile,
        store,
        cipher,
        nowMs: () => now,
        fetchImpl: async (input) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
          if (url.endsWith("/api/auth/workos/config")) {
            return new Response(JSON.stringify({ enabled: true, client_id: "client_test_123" }), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }
          if (url.endsWith("/api/auth/workos/exchange")) {
            return new Response(
              JSON.stringify({
                access_token: "wos_oauth_encrypted_at",
                refresh_token: "wos_oauth_encrypted_rt",
                account: "acc_oauth_2",
                expires_in: 3600,
                user: { id: "user_02", email: "bob@openagents.com", label: "Bob" }
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          return new Response("{}", { status: 404 })
        }
      })

      const oauthOutcome = await oauthMgr.startOAuth("GoogleOAuth", "bob@openagents.com")
      expect(strayResponses).toEqual([204, 400, 400])
      expect(oauthOutcome.ack).toEqual({
        ok: true,
        accountId: "acc_oauth_2",
        email: "bob@openagents.com",
        label: "Bob"
      })
      expect(fs.readFileSync(authFile, "utf8")).not.toContain("wos_oauth_encrypted_at")
      expect(store.getSecret(WORKOS_ACCESS_TOKEN_SECRET_NAME, cipher)).toBe("wos_oauth_encrypted_at")

      oauthMgr.clearSession()
      expect(store.hasSecret(WORKOS_ACCESS_TOKEN_SECRET_NAME)).toBe(false)
      expect(store.hasSecret(WORKOS_REFRESH_TOKEN_SECRET_NAME)).toBe(false)
      expect(fs.existsSync(authFile)).toBe(false)
    } finally {
      store.close()
    }
  })

  it("rejects leading '-' git branch/worktree flags, ignores OA_CLOUD_ORIGIN & OA_DESKTOP_LIVE_WEB on packaged prod, and derives build.ts CSP from buildDesktopRendererCsp", async () => {
    const parent = makeTempDir("oa-git-flag-guard-")
    const repo = path.join(parent, "repo")
    fs.mkdirSync(repo)
    expect((await initGitRepository(repo)).ok).toBe(true)
    execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: repo, stdio: "ignore" })
    execFileSync("git", ["config", "user.name", "OpenAgents Test"], { cwd: repo, stdio: "ignore" })
    fs.writeFileSync(path.join(repo, "file.txt"), "v1\n")
    expect((await stageAllGitFiles(repo)).ok).toBe(true)
    expect((await commitGitChanges(repo, "init")).ok).toBe(true)

    for (const malicious of ["-b", "--orphan=pwn", "--detach", " -f ", "-c"]) {
      const sw = await switchGitBranch(repo, malicious)
      expect(sw.ok).toBe(false)
      expect(sw.error).toContain("'-'")

      const wt = await createGitWorktree(repo, malicious)
      expect(wt.ok).toBe(false)
      expect(wt.error).toContain("'-'")
    }

    // Valid worktree creation + branch switch with `--` separators succeed
    const goodWt = await createGitWorktree(repo, "feature/safe-branch")
    expect(goodWt.ok).toBe(true)
    expect(goodWt.path && fs.existsSync(goodWt.path)).toBe(true)
    execFileSync("git", ["branch", "safe-target"], { cwd: repo, stdio: "ignore" })
    expect((await switchGitBranch(repo, "safe-target")).ok).toBe(true)

    // Packaged `prod` channel MUST ignore `OA_DESKTOP_LIVE_WEB` and `OA_CLOUD_ORIGIN`
    process.env["OA_DESKTOP_LIVE_WEB"] = "1"
    process.env["OA_CLOUD_ORIGIN"] = "https://attacker-cloud.example"
    process.env["OA_CHANNEL"] = "prod"
    ;(app as unknown as { isPackaged: boolean }).isPackaged = true

    expect(getLiveWebAppUrl()).toBeUndefined()
    expect(isRendererUrl("https://attacker-cloud.example/app")).toBe(false)
    expect(buildDesktopRendererCsp({ forMeta: false })).not.toContain("attacker-cloud.example")

    // Non-prod channel (`beta`) or unpackaged dev continues to honor overrides
    process.env["OA_CHANNEL"] = "beta"
    expect(getLiveWebAppUrl()).toBe("https://staging.openagents.com/app")
    expect(isRendererUrl("https://attacker-cloud.example/app")).toBe(true)
    expect(buildDesktopRendererCsp({ forMeta: false })).toContain("https://attacker-cloud.example")

    // Verify `script/build.ts` derives `PRODUCTION_RENDERER_CSP_META` directly from `buildDesktopRendererCsp({ forMeta: true })`
    const buildScriptSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, "../../script/build.ts"),
      "utf8"
    )
    expect(buildScriptSrc).toContain("buildDesktopRendererCsp({ forMeta: true })")
    expect(buildScriptSrc).not.toContain("default-src 'self'")
  })

  it("registers OA_IPC.OPEN_NEW_WINDOW via unified createAppBrowserWindow, targets event.sender on RPC/ACK replies, and catches all 8 async auth/cloud handlers", async () => {
    const registry = new DesktopWindowRegistry()
    setAppWindowCreatedListener((win) => {
      registry.register(win)
    })

    const primary = createEarlyWindow()
    expect(registry.all()).toHaveLength(1)
    expect(registry.getPrimary()).toBe(primary)

    const openNewWinHandler = ipcListeners.get(OA_IPC.OPEN_NEW_WINDOW)
    expect(openNewWinHandler).toBeDefined()

    const primaryMock = primary as unknown as MockBrowserWindow
    const trustedEvent = {
      senderFrame: primaryMock.webContents.mainFrame,
      sender: primaryMock.webContents
    }

    // Untrusted frame cannot spawn a window
    openNewWinHandler?.({ senderFrame: { url: "https://evil.example" }, sender: { mainFrame: {} } })
    expect(registry.all()).toHaveLength(1)

    // Trusted `OA_IPC.OPEN_NEW_WINDOW` creates via `createAppBrowserWindow` and registers in `DesktopWindowRegistry`
    openNewWinHandler?.(trustedEvent)
    expect(registry.all()).toHaveLength(2)

    const directExtra = createAppBrowserWindow({ kind: "additional" })
    expect(registry.all()).toHaveLength(3)

    // Fullscreen events emit `OA_IPC.FULL_SCREEN_CHANGE` without `executeJavaScript` DOM mutation in `desktop.ts`
    ;(directExtra as unknown as MockBrowserWindow).emit("enter-full-screen")
    expect((directExtra as unknown as MockBrowserWindow).sentMessages).toContainEqual({
      channel: OA_IPC.FULL_SCREEN_CHANGE,
      payload: true
    })
    const desktopSrc = fs.readFileSync(path.join(import.meta.dirname, "desktop.ts"), "utf8")
    expect(desktopSrc).not.toContain('setAttribute("data-desktop-fullscreen"')

    // Verify RPC & submit-ACK replies target ONLY calling `event.sender` (never broadcast to sibling windows)
    const senderAOut: Array<{ channel: string; payload: unknown }> = []
    const senderBOut: Array<{ channel: string; payload: unknown }> = []
    const broadcastFallbackCalls: Array<unknown> = []

    const senderA = {
      isDestroyed: () => false,
      send: (channel: string, payload?: unknown) => {
        senderAOut.push({ channel, payload })
      }
    }
    const senderB = {
      isDestroyed: () => false,
      send: (channel: string, payload?: unknown) => {
        senderBOut.push({ channel, payload })
      }
    }

    const failingAuthManager = {
      isAuthenticated: true,
      currentSession: null,
      startMagicAuth: async () => {
        throw new Error("magic_start_boom")
      },
      verifyMagicAuth: async () => {
        throw new Error("magic_verify_boom")
      },
      startOAuth: async () => {
        throw new Error("oauth_boom")
      },
      getSyncToken: async () => {
        throw new Error("sync_token_boom")
      },
      getCreditsStatus: async () => {
        throw new Error("credits_status_boom")
      },
      startGitHubConnect: async () => {
        throw new Error("github_connect_boom")
      },
      cloudApiRequest: async () => {
        throw new Error("cloud_api_boom")
      }
    }

    const mockRt = {
      authVerified: true,
      localOnlyMode: false,
      prefs: {
        selectedModel: "google/gemini-4-neon",
        localOnlyMode: false,
        claudeDelegateEnabled: false
      },
      store: { savePrefs: (p: Record<string, unknown>) => p },
      logger: { warn: () => {}, info: () => {} },
      authManager: failingAuthManager,
      replyPreviewByConv: new Map<string, string>(),
      engine: {
        sendPrompt: async () => {},
        start: async () => {}
      }
    } as unknown as DesktopRuntime

    const msgCtx = {
      ensureRuntime: () => mockRt,
      primaryWindow: () => null,
      pushEventToWeb: () => {},
      pushIdeEventToWeb: () => {},
      pushRpcReplyToWeb: (id: string, result: Record<string, unknown>) => {
        broadcastFallbackCalls.push({ id, result })
      },
      pushSubmitAckToWeb: (id: string, accepted: boolean) => {
        broadcastFallbackCalls.push({ id, accepted })
      },
      pushAuthLocalOnlyToWeb: () => {},
      pushAuthStateToWeb: () => {},
      pushCwdStateToWeb: () => {},
      verifyAuthStateAsync: async () => {},
      pickWorkingDirectory: async () => {},
      performLogout: async () => {
        throw new Error("logout_boom")
      }
    }

    // Submit empty text from `senderA` -> `OA_IPC.ACK` goes ONLY to `senderA`, never `senderB` or broadcast
    handleDesktopMessageWithContext(msgCtx, { id: "ack_1", method: "submit", text: "   " }, senderA)
    expect(senderAOut).toEqual([{ channel: OA_IPC.ACK, payload: { id: "ack_1", accepted: false } }])
    expect(senderBOut).toEqual([])
    expect(broadcastFallbackCalls).toEqual([])
    senderAOut.length = 0

    // Exercise all 8 rejecting `authManager` calls + `authLogout` from `senderA`
    const rejectingCalls: ReadonlyArray<{ id: string; method: string; expectedErr: string }> = [
      { id: "r1", method: "authMagicStart", expectedErr: "magic_start_boom" },
      { id: "r2", method: "authMagicVerify", expectedErr: "magic_verify_boom" },
      { id: "r3", method: "authOAuth", expectedErr: "oauth_boom" },
      { id: "r4", method: "authSyncToken", expectedErr: "sync_token_boom" },
      { id: "r5", method: "creditsStatus", expectedErr: "credits_status_boom" },
      { id: "r7", method: "connectGitHub", expectedErr: "github_connect_boom" },
      { id: "r8", method: "cloudApi", expectedErr: "cloud_api_boom" },
      { id: "r9", method: "authLogout", expectedErr: "logout_boom" }
    ]

    for (const c of rejectingCalls) {
      handleDesktopMessageWithContext(msgCtx, { id: c.id, method: c.method }, senderA)
    }

    await new Promise((r) => setTimeout(r, 30))

    expect(senderBOut).toEqual([])
    expect(broadcastFallbackCalls).toEqual([])
    expect(senderAOut).toHaveLength(rejectingCalls.length)
    for (const c of rejectingCalls) {
      const hit = senderAOut.find(
        (m) => m.channel === OA_IPC.RPC && (m.payload as { id: string }).id === c.id
      )
      expect(hit).toBeDefined()
      const result = (hit!.payload as { result: Record<string, unknown> }).result
      expect(result["ok"]).toBe(false)
      expect(result["error"]).toBe(c.expectedErr)
      expect(result["message"]).toBe(c.expectedErr)
    }
  })

  it("handles ergo-local spawn errors and walks files via fs.promises", async () => {
    // 1. Verify `ErgoLocalSupervisor` attaches `proc.once("error")` and rejects cleanly without uncaught error
    if (process.platform === "darwin" && process.arch === "arm64") {
      const ergoTmp = makeTempDir("oa-ergo-spawn-err-")
      const binDir = path.join(ergoTmp, "resources", "psionic", "darwin-arm64")
      const modelDir = path.join(ergoTmp, "home", ".openagents", "models", "ergo-e32-maya-s")
      fs.mkdirSync(binDir, { recursive: true })
      fs.mkdirSync(modelDir, { recursive: true })
      // Non-executable file (`0o644`) triggers `spawn` EACCES `'error'` event immediately
      fs.writeFileSync(path.join(binDir, "psionic-ergo-metal"), "not-executable", { mode: 0o644 })
      fs.chmodSync(path.join(binDir, "psionic-ergo-metal"), 0o644)
      fs.writeFileSync(path.join(binDir, "ergo-kernels.metal"), "// metal\n")
      fs.writeFileSync(path.join(modelDir, "shard-00.qpack"), "QPK1")

      const ergoSup = new ErgoLocalSupervisor({
        resourcesPath: path.join(ergoTmp, "resources"),
        homeDir: path.join(ergoTmp, "home"),
        platform: "darwin",
        arch: "arm64",
        env: {}
      })
      await expect(ergoSup.ensureServerBaseUrl()).rejects.toThrow(/psionic-ergo-metal/)
      await ergoSup.dispose()
    }

    // 2. Verify `ide/files.ts` uses async `fs.promises` with zero synchronous `*Sync` FS calls
    const filesSrc = fs.readFileSync(path.join(import.meta.dirname, "ide/files.ts"), "utf8")
    expect(filesSrc).toContain('from "node:fs/promises"')
    expect(filesSrc).not.toMatch(/\b(readdirSync|statSync|realpathSync|openSync|readSync|writeFileSync|renameSync)\b/)

    const ws = makeTempDir("oa-files-ws-")
    fs.mkdirSync(path.join(ws, "nested"), { recursive: true })
    fs.writeFileSync(path.join(ws, "nested", "hello.ts"), "export const ok = true\n")
    const listed = await listWorkspaceDirectory(ws, "nested")
    expect(listed.ok).toBe(true)
    expect(listed.entries.map((e) => e.name)).toEqual(["hello.ts"])
    expect(await searchWorkspaceFiles(ws, "hello")).toEqual(["nested/hello.ts"])
    expect(await resolveWorkspaceAbsolutePath(ws, "nested/hello.ts")).toContain("nested/hello.ts")
    expect((await writeWorkspaceFile(ws, "nested/hello.ts", "export const ok = 2\n")).ok).toBe(true)
    expect((await readWorkspaceFile(ws, "nested/hello.ts")).content).toBe("export const ok = 2\n")
  })

  it("allows /api/v1/conversations and /api/v1/conversations/:id through cloudApiRequest for KMS hydration", async () => {
    const tmp = makeTempDir("oa-cloudapi-kms-")
    const seenUrls: Array<string> = []
    const authFile = path.join(tmp, "auth.json")
    const dbFile = path.join(tmp, "desktop.db")
    const store = createDesktopStore(dbFile)
    const cipher = makeTestAesCipher()
    fs.writeFileSync(
      authFile,
      JSON.stringify({
        origin: "https://openagents.test",
        accessToken: "tok_kms_test",
        refreshToken: "ref_kms_test",
        expiresAtMs: Date.now() + 3600_000,
        accountId: "acct_kms_1",
        email: "kms@openagents.com",
        label: "KMS User"
      }),
      "utf8"
    )
    const mgr = new DesktopAuthManager({
      store,
      cipher,
      authFilePath: authFile,
      apiOrigin: "https://openagents.test",
      fetchImpl: (async (input, init) => {
        const url = String(input)
        seenUrls.push(url)
        const headers = new Headers(init?.headers)
        expect(headers.get("authorization")).toBe("Bearer tok_kms_test")
        if (url.includes("/api/v1/conversations?")) {
          return new Response(
            JSON.stringify({ conversations: [{ id: "conv_1", title: "Plaintext Title" }] }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.endsWith("/api/v1/conversations/conv_1")) {
          return new Response(
            JSON.stringify({
              conversation: { id: "conv_1", title: "Plaintext Title" },
              events: [{ sequence: 1, text: "Hello decrypted" }]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(JSON.stringify({ error: "not_found" }), { status: 404 })
      }) as typeof fetch
    })

    const listRes = await mgr.cloudApiRequest("GET", "/api/v1/conversations?limit=50")
    expect(listRes["ok"]).toBe(true)
    expect((listRes["data"] as { conversations: Array<{ title: string }> }).conversations[0]?.title).toBe(
      "Plaintext Title"
    )

    const detailRes = await mgr.cloudApiRequest("GET", "/api/v1/conversations/conv_1")
    expect(detailRes["ok"]).toBe(true)
    expect((detailRes["data"] as { events: Array<{ text: string }> }).events[0]?.text).toBe(
      "Hello decrypted"
    )

    const disallowed = await mgr.cloudApiRequest("GET", "/api/admin/secret")
    expect(disallowed["ok"]).toBe(false)
    expect(disallowed["status"]).toBe(400)
    expect(seenUrls).toEqual([
      "https://openagents.test/api/v1/conversations?limit=50",
      "https://openagents.test/api/v1/conversations/conv_1"
    ])
  })

  it("allows Mesh, Swarm XP, Credits, Pair, and Playground completions paths through cloudApiRequest while rejecting disallowed paths", async () => {
    const tmp = makeTempDir("oa-cloudapi-mesh-")
    const seenRequests: Array<{ readonly method: string; readonly url: string }> = []
    const authFile = path.join(tmp, "auth.json")
    const dbFile = path.join(tmp, "desktop.db")
    const store = createDesktopStore(dbFile)
    const cipher = makeTestAesCipher()
    fs.writeFileSync(
      authFile,
      JSON.stringify({
        origin: "https://openagents.test",
        accessToken: "tok_mesh_test",
        refreshToken: "ref_mesh_test",
        expiresAtMs: Date.now() + 3600_000,
        accountId: "acct_mesh_1",
        email: "mesh@openagents.com",
        label: "Mesh User"
      }),
      "utf8"
    )
    try {
      const mgr = new DesktopAuthManager({
        store,
        cipher,
        authFilePath: authFile,
        apiOrigin: "https://openagents.test",
        fetchImpl: (async (input, init) => {
          const url = String(input)
          const method = String(init?.method ?? "GET").toUpperCase()
          seenRequests.push({ method, url })
          return new Response(JSON.stringify({ ok: true, echoedPath: url }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }) as typeof fetch
      })

      const allowedCases: ReadonlyArray<{
        readonly method: "GET" | "POST" | "PATCH" | "DELETE"
        readonly path: string
        readonly body?: Record<string, unknown>
      }> = [
        { method: "GET", path: "/api/mesh" },
        { method: "GET", path: "/api/mesh?tab=earn" },
        { method: "GET", path: "/api/mesh/overview" },
        { method: "GET", path: "/api/mesh/earn/status" },
        { method: "POST", path: "/api/mesh/earn/preferences", body: { enabled: true } },
        { method: "GET", path: "/api/mesh/topology" },
        { method: "GET", path: "/api/mesh/forge/jobs" },
        { method: "PATCH", path: "/api/mesh/api-keys/key_1", body: { minTier: "private" } },
        { method: "DELETE", path: "/api/mesh/api-keys/key_1" },
        { method: "POST", path: "/api/xp/swarm/claim", body: {} },
        { method: "GET", path: "/api/credits/status" },
        { method: "POST", path: "/api/credits/checkout", body: { amountUsd: 10 } },
        { method: "GET", path: "/api/v1/credits/ledger?limit=24" },
        { method: "POST", path: "/api/desktop/pair/init", body: {} },
        {
          method: "POST",
          path: "/api/v1/chat/completions",
          body: { model: "openagents", stream: false, messages: [{ role: "user", content: "hi" }] }
        }
      ]

      for (const c of allowedCases) {
        const res = await mgr.cloudApiRequest(c.method, c.path, c.body)
        expect(res["ok"], `expected ${c.method} ${c.path} to succeed`).toBe(true)
        expect(res["status"]).toBe(200)
      }

      const disallowedPaths = [
        "/api/admin/secret",
        "/api/mesh/../admin/secret",
        "//evil.example/api/mesh/overview",
        "/api/mesh/overview?foo=bar baz",
        "/api/mesh/overview\nX-Injected: 1",
        "/api/v1/chat/completions/extra",
        "/api/internal/secrets"
      ]

      for (const badPath of disallowedPaths) {
        const res = await mgr.cloudApiRequest("GET", badPath)
        expect(res["ok"], `expected ${badPath} to be rejected`).toBe(false)
        expect(res["status"]).toBe(400)
        expect(res["error"]).toBe("Disallowed API path.")
      }

      expect(seenRequests).toHaveLength(allowedCases.length)
      expect(seenRequests.map((r) => r.url)).toEqual(
        allowedCases.map((c) => `https://openagents.test${c.path}`)
      )
    } finally {
      store.close()
    }
  })
})
