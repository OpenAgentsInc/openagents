// Firm reason: 6 (Electron desktop packaging, SQLite store, Psionic local model IPC, shell-env, Git/worktrees, Files/save, multi-tab Terminal, logger, apps, and updater tests).
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Arch, type AfterPackContext } from "electron-builder"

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
  BrowserWindow: class {},
  clipboard: { writeText: () => {} },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true }),
    showMessageBox: vi.fn(async () => ({ response: 0, checkboxChecked: false }))
  },
  ipcMain: { handle: () => {}, removeHandler: () => {}, on: () => {} },
  Menu: { buildFromTemplate: () => ({ popup: () => {} }), setApplicationMenu: () => {} },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  Notification: { isSupported: () => false },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, "utf8"),
    decryptString: (b: Buffer) => b.toString("utf8")
  },
  screen: { getAllDisplays: () => [], getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 800 } }), getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 800 } }) },
  session: { defaultSession: { webRequest: { onHeadersReceived: vi.fn() } } },
  shell: { openExternal: async () => {}, openPath: async () => "", showItemInFolder: () => {} }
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

import {
  buildMacSidecarCodesignArgs,
  formatAppUpdateYml,
  getConfig,
  getPublishConfig,
  resolveMacSigningIdentity,
  resolvePsionicExtraResources,
  resolveUpdaterCacheDirName,
  signMacPsionicSidecar,
  writeAppUpdateYml,
  writeBuildInfoJson
} from "../../electron-builder.config.ts"
import {
  findCoaxBinary,
  resolveCudaKernelPolicy,
  resolveStagePlan,
  stagePsionic,
  validateBinaryHeader
} from "../../script/stage-psionic.ts"
import {
  DESKTOP_TARGETS,
  resolveDesktopVersion,
  resolveIsDevBuild,
  type DesktopChannel
} from "../../script/utils.ts"
import {
  OA_IPC,
  type InferenceTelemetryFrame,
  type InferenceViewerPrefs,
  type LocalModelHardwareSnapshot,
  type LocalModelSnapshot
} from "../shared/ipc.ts"
import { app, session, type BrowserWindow } from "electron"
import { BareAuthManager, type BareAuthSession } from "./auth.ts"
import {
  ERGO_MODEL_OPTION_ID,
  LOCAL_MODEL_OPTION_ID,
  buildDesktopModelsList,
  buildDiagnosticsInferenceTraceSidecar,
  buildWorkingDirectoryConfirmDialogOptions,
  createInferenceViewerController,
  createLocalModelController,
  createTrustedIpcHandlers,
  createWorkingDirectorySwitcher,
  evaluatePackagedPsionicSmoke,
  isErgoModelSelection,
  isLocalModelSelection,
  probeErgoEndpoint,
  shouldBypassCloudAuthForSubmit,
  shouldEnterOfflineLocalOnlyMode
} from "./desktop.ts"
import { installApplicationMenu } from "./menu.ts"
import { exportDiagnosticsBundle } from "./native.ts"
import {
  InferenceHudWindowManager,
  type InferenceHudPopoutWindowLike
} from "./windows/inference-hud-window.ts"
import {
  INFERENCE_TRACE_MAX_BYTES,
  decodeInferenceTraceCaptureSync
} from "../../../../web/src/shared/inference-telemetry.ts"
import { detectInstalledExternalApps } from "./files/apps.ts"
import {
  listWorkspaceDirectory,
  readWorkspaceFile,
  searchWorkspaceFiles,
  writeWorkspaceFile
} from "./ide/files.ts"
import {
  commitGitChanges,
  createGitWorktree,
  discardGitFile,
  getGitFileDiff,
  getGitReviewSnapshot,
  initGitRepository,
  listGitWorktreesAndBranches,
  stageAllGitFiles,
  stageGitFile,
  unstageGitFile
} from "./ide/git.ts"
import { DesktopTerminalManager, stripTerminalAnsi } from "./ide/terminal.ts"
import { DesktopLogger } from "./logging.ts"
import {
  DSPARK_MTP_COMPANION,
  INKLING_2_MINI_CUSTOM,
  INKLING_2_MINI_IQ4_NL,
  InferenceTelemetryHub,
  PsionicLocalModelManager,
  buildPsionicTelemetryStreamUrl,
  createPsionicTensorProbeSourceFactory,
  parsePsionicPrometheusMetrics,
  parsePsionicTelemetryLine,
  type PsionicModelVariant
} from "./psionic/index.ts"
import { isNushell, parseShellEnv, resolveUserShell } from "./shell-env.ts"
import { canonicalExistingDirectory, parseCliCwdArg } from "./state.ts"
import {
  DEFAULT_DESKTOP_PREFS,
  createDesktopSecretStorage,
  createDesktopStore,
  extractInferenceViewerPrefs,
  type DesktopSecretCipher
} from "./storage.ts"
import {
  evaluateDesktopManifestUpdate,
  formatDesktopDisplayVersion,
  formatUpdaterError,
  readStampedBuildInfo
} from "./updater-error.ts"
import {
  buildDesktopRendererCsp,
  installDesktopCspHeaders,
  resetDesktopCspHeadersForTests
} from "./windows/csp.ts"
import { INSTITUTE_NOIR_BG } from "./windows/defaults.ts"
import {
  getDevRendererUrl,
  isRendererUrl,
  isTrustedIpcSender,
  loadRendererWindow
} from "./windows/scheme.ts"
import { resolveWindowState } from "./windows/window-state.ts"

const prevChannel = process.env["OA_CHANNEL"]
const prevTarget = process.env["OA_TARGET"]

afterEach(() => {
  if (prevChannel === undefined) delete process.env["OA_CHANNEL"]
  else process.env["OA_CHANNEL"] = prevChannel
  if (prevTarget === undefined) delete process.env["OA_TARGET"]
  else process.env["OA_TARGET"] = prevTarget
})

describe("OpenAgents Electron Desktop full parity suite", () => {
  it("preserves OpenAgents branding, icons, openagents:// protocol, and security fuses across channels", () => {
    process.env["OA_CHANNEL"] = "prod"
    const prod = getConfig()
    expect(prod.appId).toBe("com.openagents.desktop")
    expect(prod.productName).toBe("OpenAgents")
    expect(prod.mac?.icon).toBe("resources/icons/icon.icns")
    expect(prod.win?.icon).toBe("resources/icons/icon.ico")
    expect(prod.linux?.icon).toBe("resources/icons")
    expect(prod.linux?.executableName).toBe("com.openagents")
    expect(prod.electronFuses?.enableCookieEncryption).toBe(true)
    expect(prod.electronFuses?.runAsNode).toBe(false)
    expect(prod.electronFuses?.enableNodeCliInspectArguments).toBe(false)

    process.env["OA_CHANNEL"] = "beta"
    const beta = getConfig()
    expect(beta.appId).toBe("com.openagents.desktop.beta")
    expect(beta.electronFuses?.enableNodeCliInspectArguments).toBe(true)

    process.env["OA_CHANNEL"] = "dev"
    const dev = getConfig()
    expect(dev.appId).toBe("com.openagents.desktop.dev")
  })

  it("embeds app-update.yml in afterPack before signing/packaging across macOS, Windows, and Linux", async () => {
    expect(getPublishConfig("prod")).toEqual({
      provider: "generic",
      url: "https://openagents.com/update/api/latest/desktop/openagents/",
      channel: "latest"
    })
    expect(getPublishConfig("beta")).toEqual({
      provider: "generic",
      url: "https://openagents.com/update/api/beta/desktop/openagents/",
      channel: "latest"
    })
    expect(getPublishConfig("dev")).toEqual({
      provider: "generic",
      url: "https://openagents.com/update/api/dev/desktop/openagents/",
      channel: "latest"
    })

    expect(resolveUpdaterCacheDirName("@openagents/desktop")).toBe("@openagentsdesktop-updater")
    expect(formatAppUpdateYml(getPublishConfig("prod"), "@openagentsdesktop-updater")).toBe(
      [
        "provider: generic",
        "url: https://openagents.com/update/api/latest/desktop/openagents/",
        "channel: latest",
        "updaterCacheDirName: '@openagentsdesktop-updater'"
      ].join("\n") + "\n"
    )

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-afterpack-"))
    try {
      const directPath = await writeAppUpdateYml(tmp, "beta", "@openagents/desktop")
      expect(fs.readFileSync(directPath, "utf8")).toContain(
        "url: https://openagents.com/update/api/beta/desktop/openagents/"
      )

      const cases = [
        {
          channel: "prod" as const,
          target: "darwin-arm64",
          platform: "darwin",
          arch: Arch.arm64,
          expectedUrl: "https://openagents.com/update/api/latest/desktop/openagents/"
        },
        {
          channel: "beta" as const,
          target: "win32-x64",
          platform: "win32",
          arch: Arch.x64,
          expectedUrl: "https://openagents.com/update/api/beta/desktop/openagents/"
        },
        {
          channel: "dev" as const,
          target: "linux-x64",
          platform: "linux",
          arch: Arch.x64,
          expectedUrl: "https://openagents.com/update/api/dev/desktop/openagents/"
        }
      ]

      for (const tc of cases) {
        process.env["OA_CHANNEL"] = tc.channel
        process.env["OA_TARGET"] = tc.target
        const cfg = getConfig()
        expect(cfg.publish).toEqual(getPublishConfig(tc.channel))
        const afterPack = cfg.afterPack
        expect(typeof afterPack).toBe("function")
        if (typeof afterPack !== "function") {
          throw new Error("Expected cfg.afterPack to be a function")
        }

        const resourcesDir = path.join(tmp, tc.target, "resources")
        fs.mkdirSync(resourcesDir, { recursive: true })

        const mockContext = {
          appOutDir: path.join(tmp, tc.target),
          outDir: tmp,
          arch: tc.arch,
          electronPlatformName: tc.platform,
          targets: [],
          packager: {
            getResourcesDir: () => resourcesDir
          }
        } as unknown as AfterPackContext

        await afterPack(mockContext)

        const yml = fs.readFileSync(path.join(resourcesDir, "app-update.yml"), "utf8")
        expect(yml).toBe(
          formatAppUpdateYml(getPublishConfig(tc.channel), "@openagentsdesktop-updater")
        )
        expect(yml).toContain(`url: ${tc.expectedUrl}`)
        if (tc.platform === "darwin") {
          expect(fs.existsSync(path.join(resourcesDir, "icon.icns"))).toBe(true)
        }
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("uses OpenAgents Institute Noir background color and clamps off-screen window bounds", () => {
    expect(INSTITUTE_NOIR_BG).toBe("#09090a")
    const display = { x: 0, y: 0, width: 1728, height: 1080 }
    const provider = {
      all: () => [display],
      primary: () => display,
      matching: () => display
    }

    const fresh = resolveWindowState(null, provider)
    expect(fresh.width).toBeGreaterThanOrEqual(960)
    expect(fresh.height).toBeGreaterThanOrEqual(680)

    const offscreen = resolveWindowState(
      { x: 5000, y: 5000, width: 1200, height: 800, isMaximized: false },
      provider
    )
    expect(offscreen.x).toBeUndefined()
    expect(offscreen.y).toBeUndefined()
  })

  it("parses --cwd / --folder arguments and canonicalizes directories", () => {
    expect(parseCliCwdArg(["OpenAgents", "--cwd", "/tmp"])).toBe("/tmp")
    expect(parseCliCwdArg(["OpenAgents", "--folder", "/var"])).toBe("/var")
    expect(parseCliCwdArg(["OpenAgents"])).toBeNull()

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-cwd-"))
    try {
      expect(canonicalExistingDirectory(tmp)).toBe(fs.realpathSync(tmp))
      expect(canonicalExistingDirectory(path.join(tmp, "missing-dir"))).toBeNull()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("sanitizes electron-updater HttpError 404s and stack traces so raw headers never hit the UI", () => {
    const raw404 = new Error(
      'Cannot find channel "latest-mac.yml" update info: HttpError: 404 "method: GET url: https://openagents.com/update/api/prod/desktop/openagents/latest-mac.yml"\nHeaders: { "server": "Vercel" }\n    at createHttpError (/app.asar/httpExecutor.js:53:12)'
    )
    const parsed404 = formatUpdaterError(raw404)
    expect(parsed404.missingFeed).toBe(true)
    expect(parsed404.message).not.toContain("Headers:")

    const netErr = formatUpdaterError(new Error("net::ERR_INTERNET_DISCONNECTED"))
    expect(netErr.message).toBe("Unable to reach update server.")
  })

  it("stamps build-info.json and enforces strict #14189 dev commit vs production SemVer channel policy", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-build-info-"))
    try {
      const infoPath = await writeBuildInfoJson(tmp, {
        channel: "dev",
        version: "1.0.0",
        build: 42,
        commit: "41921cb6fcc25d18166c7a837325d3e0a1fc4a3d",
        platform: "darwin",
        arch: "arm64"
      })
      expect(fs.existsSync(infoPath)).toBe(true)

      const devId = readStampedBuildInfo(tmp, {
        channel: "production",
        version: "0.0.0",
        build: 0,
        commit: ""
      })
      expect(devId.channel).toBe("dev")
      expect(devId.commit).toBe("41921cb6fcc25d18166c7a837325d3e0a1fc4a3d")
      expect(devId.shortCommit).toBe("41921cb6fc")
      expect(devId.platform).toBe("macos")
      expect(devId.arch).toBe("arm64")

      // dev channel: triggers on remote main SHA change, ignores identical SHA
      expect(
        evaluateDesktopManifestUpdate(devId, {
          latest: { version: "1.0.0", build: 42, commit: "41921cb6fcc25d18166c7a837325d3e0a1fc4a3d" }
        }).decision
      ).toBe("up_to_date")
      const devAvail = evaluateDesktopManifestUpdate(devId, {
        latest: {
          version: "1.0.0",
          build: 42,
          commit: "deadbeef1234567890abcdef1234567890abcdef",
          summary: "feat: next main commit"
        }
      })
      expect(devAvail.decision).toBe("available")
      expect(devAvail.summary).toContain("deadbeef12")

      // production channel: ignores untagged main commit diffs, enforces anti-downgrade, accepts SemVer bump
      const prodId = { ...devId, channel: "production" as const, version: "1.0.0-rc2", build: 2 }
      expect(
        evaluateDesktopManifestUpdate(prodId, {
          latest: {
            version: "1.0.0-rc2",
            build: 2,
            commit: "deadbeef1234567890abcdef1234567890abcdef"
          }
        }).decision
      ).toBe("up_to_date")
      expect(
        evaluateDesktopManifestUpdate(prodId, {
          latest: { version: "0.9.9", build: 99, commit: "deadbeef12" }
        }).decision
      ).toBe("up_to_date")
      expect(
        evaluateDesktopManifestUpdate(prodId, {
          latest: { version: "1.0.0", build: 3, commit: "deadbeef12" }
        }).decision
      ).toBe("available")

      // Release vs dev display version formatting for the bottom-left account popover.
      const desktopRoot = path.resolve(import.meta.dirname, "../..")
      expect(resolveDesktopVersion(desktopRoot, {})).toBe("1.0.0-rc6")
      expect(resolveDesktopVersion(desktopRoot, { OA_VERSION: "v1.0.0-rc7" })).toBe("1.0.0-rc7")

      expect(
        resolveIsDevBuild({
          channel: "prod",
          command: "build",
          cwd: desktopRoot,
          env: { OA_VERSION: "1.0.0-rc5" },
          exactReleaseTag: false
        })
      ).toBe(false)
      expect(
        resolveIsDevBuild({
          channel: "prod",
          command: "build",
          cwd: desktopRoot,
          env: {},
          exactReleaseTag: true
        })
      ).toBe(false)
      expect(
        resolveIsDevBuild({
          channel: "prod",
          command: "build",
          cwd: desktopRoot,
          env: {},
          exactReleaseTag: false
        })
      ).toBe(true)
      expect(
        resolveIsDevBuild({
          channel: "dev",
          command: "build",
          cwd: desktopRoot,
          env: { OA_VERSION: "1.0.0-rc5" },
          exactReleaseTag: true
        })
      ).toBe(true)
      expect(
        resolveIsDevBuild({
          channel: "prod",
          command: "serve",
          cwd: desktopRoot,
          env: { OA_VERSION: "1.0.0-rc5" },
          exactReleaseTag: true
        })
      ).toBe(true)

      expect(
        formatDesktopDisplayVersion(
          {
            version: "1.0.0-rc5",
            channel: "production",
            commit: "68d411734ab44eb692342ab033e8a205c84b0261"
          },
          false
        )
      ).toBe("v1.0.0-rc5")
      expect(
        formatDesktopDisplayVersion(
          {
            version: "1.0.0-rc5",
            channel: "production",
            commit: "74efe1639f01ee235a8ec6fc6b515ace85c4e49f"
          },
          true
        )
      ).toBe("v1.0.0-rc5-dev.74efe16")
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("persists window bounds, recent workspaces, editor & font prefs in node:sqlite desktop store", () => {
    const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), "oa-store-a-"))
    const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), "oa-store-b-"))
    const store = createDesktopStore(":memory:")
    try {
      store.saveWindowState({ x: 100, y: 120, width: 1280, height: 820, isMaximized: false })
      expect(store.getWindowState()?.width).toBe(1280)

      const recents = store.saveWorkspaceState(tmpA, [tmpA, tmpB])
      expect(recents[0]).toBe(fs.realpathSync(tmpA))

      const updated = store.savePrefs({
        panelOpen: true,
        activePanelTab: "terminal",
        selectedModel: "google/gemini-4-carbon",
        panelWidth: 9999,
        notificationsEnabled: false,
        preferredEditor: "zed",
        fontSize: 15
      })
      expect(updated.panelWidth).toBe(760)
      expect(updated.preferredEditor).toBe("zed")
      expect(updated.fontSize).toBe(15)
      expect(store.getPrefs()).toEqual(updated)
    } finally {
      store.close()
      fs.rmSync(tmpA, { recursive: true, force: true })
      fs.rmSync(tmpB, { recursive: true, force: true })
    }
  })

  it("resolves user shell, detects installed external apps, and logs rotating diagnostics", () => {
    expect(resolveUserShell("/bin/zsh", "/bin/bash")).toBe("/bin/zsh")
    expect(isNushell("/opt/homebrew/bin/nu")).toBe(true)
    expect(parseShellEnv(Buffer.from("PATH=/usr/local/bin\0KEY=a=b\0"))).toEqual({
      PATH: "/usr/local/bin",
      KEY: "a=b"
    })

    const apps = detectInstalledExternalApps()
    expect(Array.isArray(apps)).toBe(true)
    if (process.platform === "darwin") {
      expect(apps.some((a) => a.id === "finder")).toBe(true)
    }

    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-log-"))
    try {
      const log = new DesktopLogger(path.join(logDir, "desktop.log"))
      log.info("test", "hello log")
      expect(log.getRecentEntries().length).toBe(1)
      expect(fs.readFileSync(log.getLogFilePath(), "utf8")).toContain("hello log")
    } finally {
      fs.rmSync(logDir, { recursive: true, force: true })
    }
  })

  it("lists, searches, reads, and safely writes workspace files while blocking traversal outside root", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ide-files-"))
    try {
      fs.mkdirSync(path.join(tmp, "src"))
      fs.mkdirSync(path.join(tmp, "node_modules"))
      fs.writeFileSync(path.join(tmp, "README.md"), "# OpenAgents\nLine 2\n")
      fs.writeFileSync(path.join(tmp, "src/index.ts"), "export const x = 1\n")
      fs.writeFileSync(path.join(tmp, "node_modules/ignored.js"), "ignored")

      expect(listWorkspaceDirectory(tmp, "").entries.map((e) => e.name)).toEqual(["src", "README.md"])
      expect(searchWorkspaceFiles(tmp, "index")).toEqual(["src/index.ts"])

      const saved = writeWorkspaceFile(tmp, "README.md", "# OpenAgents Updated\nLine 2\n")
      expect(saved.ok).toBe(true)
      expect(readWorkspaceFile(tmp, "README.md").content).toContain("OpenAgents Updated")

      expect(readWorkspaceFile(tmp, "../etc/passwd").ok).toBe(false)
      expect(writeWorkspaceFile(tmp, "../escape.txt", "nope").ok).toBe(false)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("supports Git init, status, diff, stage/unstage/discard, commit, and worktree creation", async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ide-git-parent-"))
    const repo = path.join(parent, "repo")
    fs.mkdirSync(repo)
    try {
      expect((await initGitRepository(repo)).ok).toBe(true)
      execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: repo, stdio: "ignore" })
      execFileSync("git", ["config", "user.name", "OpenAgents Test"], { cwd: repo, stdio: "ignore" })
      fs.writeFileSync(path.join(repo, "hello.txt"), "line1\nline2\n")
      expect((await stageAllGitFiles(repo)).ok).toBe(true)
      expect((await commitGitChanges(repo, "initial commit")).ok).toBe(true)

      fs.writeFileSync(path.join(repo, "hello.txt"), "line1\nline2-edited\n")
      fs.writeFileSync(path.join(repo, "temp.md"), "scratch\n")

      const snap = await getGitReviewSnapshot(repo)
      expect(snap.isGitRepo).toBe(true)
      expect(snap.files.some((f) => f.path === "hello.txt" && f.status === "modified")).toBe(true)
      expect((await getGitFileDiff(repo, "hello.txt", "working")).patch).toContain("+line2-edited")

      expect((await stageGitFile(repo, "hello.txt")).ok).toBe(true)
      expect((await unstageGitFile(repo, "hello.txt")).ok).toBe(true)
      expect((await discardGitFile(repo, "temp.md", "untracked")).ok).toBe(true)
      expect((await discardGitFile(repo, "hello.txt", "modified")).ok).toBe(true)
      expect((await getGitReviewSnapshot(repo)).files.length).toBe(0)

      const wt = await createGitWorktree(repo, "feat-demo")
      expect(wt.ok).toBe(true)
      expect(wt.path && fs.existsSync(wt.path)).toBe(true)
      const list = await listGitWorktreesAndBranches(repo)
      expect(list.worktrees.length).toBe(2)
      expect(list.branches).toContain("feat-demo")
    } finally {
      fs.rmSync(parent, { recursive: true, force: true })
    }
  })

  it("supports multi-tab interactive terminal create, rename, command execution, and close", async () => {
    expect(stripTerminalAnsi("\x1b[32mhello\x1b[0m\r\n")).toBe("hello\n")

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ide-term-"))
    let output = ""
    let resolveMarker: (() => void) | null = null
    const sawMarker = new Promise<void>((resolve) => {
      resolveMarker = resolve
    })
    const term = new DesktopTerminalManager(tmp, {
      onData: (chunk) => {
        output += chunk
        if (output.includes("OA_MULTI_TERM_OK")) resolveMarker?.()
      },
      onStatus: () => undefined
    })
    try {
      const tab1 = await term.createTab(tmp, "Build")
      const tab2 = await term.createTab(tmp, "Test")
      expect(term.listTabs().length).toBe(2)
      expect(term.renameTab(tab2.id, "Logs")).toBe(true)
      expect(term.listTabs().find((t) => t.id === tab2.id)?.name).toBe("Logs")

      await term.write("echo OA_MULTI_TERM_OK\n", tab1.id)
      await Promise.race([
        sawMarker,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Terminal marker timed out")), 10_000)
        )
      ])
      expect(output).toContain("OA_MULTI_TERM_OK")

      expect(term.closeTab(tab2.id)).toBe(true)
      expect(term.listTabs().length).toBe(1)
    } finally {
      term.kill()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("migrates legacy SQLite DesktopPrefs, round-trips localModel* prefs with clamping, and encrypts secrets", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-prefs-local-"))
    const dbPath = path.join(tmp, "desktop.db")
    try {
      // Seed a legacy desktop.prefs row containing zero localModel* keys.
      const rawDb = new DatabaseSync(dbPath)
      rawDb.exec(`
        CREATE TABLE IF NOT EXISTS kv (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_ms INTEGER NOT NULL
        );
      `)
      rawDb
        .prepare("INSERT INTO kv (key, value, updated_ms) VALUES (?, ?, ?)")
        .run(
          "desktop.prefs",
          JSON.stringify({
            selectedModel: "google/gemini-4-carbon",
            panelOpen: true,
            activePanelTab: "files",
            panelWidth: 500,
            notificationsEnabled: false,
            preferredEditor: "cursor",
            fontSize: 14
          }),
          Date.now()
        )
      rawDb.close()

      const store = createDesktopStore(dbPath)
      try {
        const migrated = store.getPrefs()
        expect(migrated.selectedModel).toBe("google/gemini-4-carbon")
        expect(migrated.localModelVariantId).toBe(DEFAULT_DESKTOP_PREFS.localModelVariantId)
        expect(migrated.localModelContextTokens).toBe(0)
        expect(migrated.localModelReasoningEffort).toBe("medium")
        expect(migrated.localModelPrewarm).toBe(true)
        expect(migrated.localModelDsparkEnabled).toBe(true)

        // Round-trip explicit overrides + clamping
        const saved = store.savePrefs({
          selectedModel: LOCAL_MODEL_OPTION_ID,
          localModelVariantId: "inkling-2-mini-uncensored-lora",
          localModelContextTokens: 16384,
          localModelReasoningEffort: "high",
          localModelPrewarm: false,
          localModelDsparkEnabled: false
        })
        expect(saved.localModelVariantId).toBe("inkling-2-mini-uncensored-lora")
        expect(saved.localModelContextTokens).toBe(16384)
        expect(saved.localModelReasoningEffort).toBe("high")
        expect(saved.localModelPrewarm).toBe(false)
        expect(saved.localModelDsparkEnabled).toBe(false)
        expect(store.getPrefs()).toEqual(saved)

        // Clamp negative -> 0 (auto), small positive -> 4096, oversized -> 65536, empty variantId -> ""
        expect(store.savePrefs({ localModelContextTokens: -100 }).localModelContextTokens).toBe(0)
        expect(store.savePrefs({ localModelContextTokens: 512 }).localModelContextTokens).toBe(4096)
        expect(store.savePrefs({ localModelContextTokens: 999_999 }).localModelContextTokens).toBe(65536)
        expect(store.savePrefs({ localModelVariantId: "" }).localModelVariantId).toBe("")

        // Encrypted secret storage via DesktopSecretCipher (mirrors Electron safeStorage)
        const mockCipher: DesktopSecretCipher = {
          isEncryptionAvailable: () => true,
          encryptString: (plain) => Buffer.from(`ENC:${plain}`, "utf8"),
          decryptString: (buf) => buf.toString("utf8").replace(/^ENC:/, "")
        }
        const secretStore = createDesktopSecretStorage(store, "psionic.hf_token", mockCipher)
        expect(await secretStore.load()).toBeNull()
        await secretStore.save("hf_test_secret_123")
        expect(store.hasSecret("psionic.hf_token")).toBe(true)
        expect(await secretStore.load()).toBe("hf_test_secret_123")
        await secretStore.clear()
        expect(store.hasSecret("psionic.hf_token")).toBe(false)
        expect(await secretStore.load()).toBeNull()
      } finally {
        store.close()
      }

      // Re-open SQLite file from disk to verify persistence across process restarts
      const reopened = createDesktopStore(dbPath)
      try {
        expect(reopened.getPrefs().selectedModel).toBe(LOCAL_MODEL_OPTION_ID)
        expect(reopened.getPrefs().localModelReasoningEffort).toBe("high")
        expect(reopened.getPrefs().localModelPrewarm).toBe(false)
        expect(reopened.getPrefs().localModelDsparkEnabled).toBe(false)
      } finally {
        reopened.close()
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("wires localModel* IPC handlers, model list enrichment, local auth bypass, download/verify/import/server lifecycle, and diagnostics", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-local-ipc-"))
    const store = createDesktopStore(":memory:")

    const makeGguf = (extra = 2048): Buffer => {
      const buf = Buffer.alloc(128 + extra, 0x42)
      buf.write("GGUF", 0, "ascii")
      buf.writeUInt32LE(3, 4)
      buf.write("general.architecture\0inkling2_loop", 24, "utf8")
      return buf
    }

    const payload = makeGguf(8192)
    const digest = crypto.createHash("sha256").update(payload).digest("hex")
    const httpServer = http.createServer((_req, res) => {
      res.writeHead(200, { "content-length": String(payload.length) })
      res.end(payload)
    })
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()))
    const httpPort = (httpServer.address() as net.AddressInfo).port

    const freePort = await new Promise<number>((resolve, reject) => {
      const s = net.createServer()
      s.once("error", reject)
      s.listen(0, "127.0.0.1", () => {
        const p = (s.address() as net.AddressInfo).port
        s.close(() => resolve(p))
      })
    })

    const mockServeScript = path.join(tmp, "mock-serve.mjs")
    fs.writeFileSync(
      mockServeScript,
      `
import http from "node:http";
import path from "node:path";
const args = process.argv.slice(2);
const flag = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : ""; };
const port = Number(flag("--port"));
const model = path.basename(flag("--model"));
const lora = flag("--lora") ? path.basename(flag("--lora")) : "";
const ctx = Number(flag("--ctx") || "32768");
console.log("mock psionic-inkling-serve booting ctx=" + ctx);
const srv = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "ok", engine: "psionic-metal", ctx, lora: lora.length > 0, busy: false, model, lora_file: lora }));
    return;
  }
  res.writeHead(404);
  res.end();
});
srv.listen(port, "127.0.0.1");
process.on("SIGTERM", () => srv.close(() => process.exit(0)));
`,
      "utf8"
    )

    const testVariant: PsionicModelVariant = {
      ...INKLING_2_MINI_IQ4_NL,
      downloadURL: `http://127.0.0.1:${httpPort}/model.gguf`,
      expectedBytes: payload.length,
      sha256: digest,
      diskHeadroomBytes: 1024
    }

    const customGgufPath = path.join(tmp, "imported-inkling.gguf")
    fs.writeFileSync(customGgufPath, makeGguf(1024))

    let turnActive = false
    let revealedDir = ""
    let openedLogPath = ""
    const broadcasts: Array<LocalModelSnapshot> = []
    let currentPrefs = store.getPrefs()

    const mockCipher: DesktopSecretCipher = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`SEALED:${s}`, "utf8"),
      decryptString: (b) => b.toString("utf8").replace(/^SEALED:/, "")
    }

    const psionic = new PsionicLocalModelManager({
      defaultVariantId: testVariant.id,
      store: {
        homeDir: tmp,
        env: {},
        rootDir: path.join(tmp, "models"),
        catalog: [testVariant, INKLING_2_MINI_CUSTOM],
        secretStorage: createDesktopSecretStorage(store, "psionic.hf_token", mockCipher),
        progressIntervalMs: 10
      },
      hardware: {
        platform: "darwin",
        arch: "arm64",
        env: { OA_PSIONIC_BIN: mockServeScript },
        existsSync: (p) => p === mockServeScript || fs.existsSync(p),
        execFileFn: async () => ({
          stdout: JSON.stringify({
            ok: true,
            backend: "metal",
            device_name: "Apple M5 Max",
            unified_memory: true,
            system_ram_mb: 131072,
            working_set_mb: 98304,
            apple_family: 10,
            gpu_vram_total_mb: 0,
            gpu_vram_free_mb: 0,
            sm_major: 0,
            sm_minor: 0,
            has_nvrtc: false,
            has_ptx: false,
            recommended_ctx: 32768,
            error: null
          }),
          stderr: ""
        })
      },
      supervisor: {
        homeDir: tmp,
        runDir: path.join(tmp, "run"),
        logFilePath: path.join(tmp, "logs", "psionic-inkling-serve.log"),
        defaultPort: freePort,
        portRangeStart: freePort,
        portRangeEnd: freePort + 15,
        healthPollMs: 30,
        bootTimeoutMs: 4000,
        stopTimeoutMs: 1500,
        spawnCommand: { command: process.execPath, prefixArgs: [mockServeScript] }
      },
      getContextOverride: () => currentPrefs.localModelContextTokens
    })

    const controller = createLocalModelController({
      psionic,
      getPrefs: () => currentPrefs,
      savePrefs: (patch) => {
        currentPrefs = store.savePrefs(patch)
        return currentPrefs
      },
      isTurnActive: () => turnActive,
      broadcastLocalModel: (snap) => broadcasts.push(snap),
      pickGgufFile: async () => customGgufPath,
      revealDir: (d) => {
        revealedDir = d
        return true
      },
      openLog: async (p) => {
        openedLogPath = p
        return fs.existsSync(p)
      },
      throttleMs: 10
    })

    try {
      // Auth bypass contract
      expect(isLocalModelSelection("psionic/inkling-2-mini")).toBe(true)
      expect(shouldBypassCloudAuthForSubmit("psionic/inkling-2-mini")).toBe(true)
      expect(shouldBypassCloudAuthForSubmit("google/gemini-4-neon")).toBe(false)

      // 1. localModelGetState probes hardware and enriches models[]
      const stateRes = await controller.handleInvoke("localModelGetState", {})
      expect(stateRes?.["ok"]).toBe(true)
      const initialSnap = stateRes?.["snapshot"] as LocalModelSnapshot
      expect(initialSnap.hardware.supported).toBe(true)
      expect(initialSnap.hardware.deviceName).toBe("Apple M5 Max")
      expect(initialSnap.hardware.systemRamGB).toBe(128)
      expect(initialSnap.variants).toHaveLength(2)

      const modelsBefore = buildDesktopModelsList(initialSnap)
      const localOptBefore = modelsBefore.find((m) => m.id === LOCAL_MODEL_OPTION_ID)
      expect(localOptBefore?.name).toBe("Inkling 2 Mini (Local · $0)")
      expect(localOptBefore?.local).toBe(true)
      expect(localOptBefore?.ready).toBe(false)

      // 2. HF token set / clear
      const setTok = await controller.handleInvoke("localModelSetHfToken", { token: "hf_abc123" })
      expect(setTok?.["ok"]).toBe(true)
      expect((setTok?.["snapshot"] as LocalModelSnapshot).hfTokenConfigured).toBe(true)
      const clearTok = await controller.handleInvoke("localModelClearHfToken", {})
      expect(clearTok?.["ok"]).toBe(true)
      expect((clearTok?.["snapshot"] as LocalModelSnapshot).hfTokenConfigured).toBe(false)

      // 3. Start download and wait for verified completion broadcast
      const dlRes = await controller.handleInvoke("localModelStartDownload", {
        variantId: testVariant.id,
        includeDspark: true
      })
      expect(dlRes?.["ok"]).toBe(true)
      expect(dlRes?.["started"]).toBe(true)

      const deadline = Date.now() + 5000
      while (!psionic.store.isInstalled(testVariant.id) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25))
      }
      expect(psionic.store.isInstalled(testVariant.id)).toBe(true)
      expect(broadcasts.length).toBeGreaterThan(0)

      const modelsAfter = buildDesktopModelsList(controller.buildSnapshot())
      expect(modelsAfter.find((m) => m.id === LOCAL_MODEL_OPTION_ID)?.ready).toBe(true)

      // 4. Verify existing weights on disk via localModelVerify
      const verifyRes = await controller.handleInvoke("localModelVerify", {
        variantId: testVariant.id
      })
      expect(verifyRes?.["ok"]).toBe(true)

      // 5. Override context to 16384 and start server -> verify /v1 baseUrl & live ctx
      currentPrefs = store.savePrefs({ localModelContextTokens: 16384 })
      const startRes = await controller.handleInvoke("localModelServerStart", {})
      expect(startRes?.["ok"]).toBe(true)
      const runningSnap = startRes?.["snapshot"] as LocalModelSnapshot
      expect(runningSnap.server.state).toBe("ready")
      expect(runningSnap.server.engine).toBe("psionic-metal")
      expect(runningSnap.server.ctx).toBe(16384)
      expect(await controller.ensureServerBaseUrl()).toBe(`http://127.0.0.1:${runningSnap.server.port}/v1`)

      // 6. Diagnostics includes snapshot & log tail; revealDir & openLog work
      const diag = await controller.getDiagnostics()
      expect(Array.isArray(diag["logTail"])).toBe(true)
      expect((diag["logTail"] as string[]).join("\n")).toContain("ctx=16384")
      expect((await controller.handleInvoke("localModelRevealDir", {}))?.["ok"]).toBe(true)
      expect(revealedDir).toBe(psionic.store.rootDir)
      expect((await controller.handleInvoke("localModelOpenLog", {}))?.["ok"]).toBe(true)
      expect(openedLogPath).toBe(psionic.supervisor.logFilePath)

      // 7. Delete refused while turn is active, succeeds when idle & stops server
      turnActive = true
      const refusedDel = await controller.handleInvoke("localModelDelete", {
        variantId: testVariant.id
      })
      expect(refusedDel?.["ok"]).toBe(false)
      expect(String(refusedDel?.["error"])).toMatch(/turn is active/i)

      turnActive = false
      const okDel = await controller.handleInvoke("localModelDelete", {
        variantId: testVariant.id
      })
      expect(okDel?.["ok"]).toBe(true)
      expect(psionic.store.isInstalled(testVariant.id)).toBe(false)
      expect(psionic.getSupervisorSnapshot().state).toBe("idle")

      // 8. Import custom GGUF selects inkling-2-mini-custom and verifies it
      const impRes = await controller.handleInvoke("localModelImportGguf", {})
      expect(impRes?.["ok"]).toBe(true)
      expect((impRes?.["snapshot"] as LocalModelSnapshot).activeVariantId).toBe(INKLING_2_MINI_CUSTOM.id)
      expect(psionic.store.isInstalled(INKLING_2_MINI_CUSTOM.id)).toBe(true)

      // 9. Select variant back & stop server
      const selRes = await controller.handleInvoke("localModelSelectVariant", {
        variantId: testVariant.id
      })
      expect(selRes?.["ok"]).toBe(true)
      expect(currentPrefs.localModelVariantId).toBe(testVariant.id)
      expect((await controller.handleInvoke("localModelServerStop", {}))?.["ok"]).toBe(true)
    } finally {
      await controller.dispose()
      store.close()
      await new Promise<void>((resolve) => httpServer.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("configures target-scoped Psionic extraResources across all 6 Electron targets and all channels", () => {
    const channels: ReadonlyArray<DesktopChannel> = ["dev", "beta", "prod"]
    for (const channel of channels) {
      for (const target of DESKTOP_TARGETS) {
        process.env["OA_CHANNEL"] = channel
        process.env["OA_TARGET"] = target.target
        const cfg = getConfig()
        const expected = resolvePsionicExtraResources(target)
        expect(expected).toEqual([
          {
            from: `resources/psionic/${target.os}-${target.cpu}`,
            to: "psionic",
            filter: ["**/*"]
          }
        ])
        expect(cfg.extraResources).toEqual(expected)
        // Windows NSIS and Linux AppImage/deb/rpm packaging targets stay intact with extraResources.
        expect(cfg.win?.target).toEqual(["nsis"])
        expect(cfg.linux?.target).toEqual(["AppImage", "deb", "rpm"])
        expect(cfg.mac?.hardenedRuntime).toBe(true)
      }
    }
  })

  it("resolves macOS Hardened Runtime signing identity and signs nested Contents/Resources/psionic/psionic-inkling-serve", async () => {
    expect(resolveMacSigningIdentity(null, { CSC_NAME: "OpenAgents, Inc. (HQWSG26L43)" })).toBeNull()
    expect(resolveMacSigningIdentity(undefined, {})).toBeNull()
    expect(resolveMacSigningIdentity(undefined, { CSC_NAME: "OpenAgents, Inc. (HQWSG26L43)" })).toBe(
      "Developer ID Application: OpenAgents, Inc. (HQWSG26L43)"
    )
    expect(
      resolveMacSigningIdentity(undefined, {
        CSC_NAME: "Developer ID Application: OpenAgents, Inc. (HQWSG26L43)"
      })
    ).toBe("Developer ID Application: OpenAgents, Inc. (HQWSG26L43)")
    expect(
      resolveMacSigningIdentity(undefined, {
        CSC_NAME: "CB658F78907606459E5765A05E936A1D6C8917EF"
      })
    ).toBe("CB658F78907606459E5765A05E936A1D6C8917EF")
    expect(resolveMacSigningIdentity("-", {})).toBe("-")

    const devIdArgs = buildMacSidecarCodesignArgs(
      "/app/Contents/Resources/psionic/psionic-inkling-serve",
      "Developer ID Application: OpenAgents, Inc. (HQWSG26L43)",
      "/repo/resources/mac/entitlements.mac.plist"
    )
    expect(devIdArgs).toEqual([
      "--force",
      "--options",
      "runtime",
      "--timestamp",
      "--entitlements",
      "/repo/resources/mac/entitlements.mac.plist",
      "--sign",
      "Developer ID Application: OpenAgents, Inc. (HQWSG26L43)",
      "/app/Contents/Resources/psionic/psionic-inkling-serve"
    ])
    const adHocArgs = buildMacSidecarCodesignArgs(
      "/app/Contents/Resources/psionic/psionic-inkling-serve",
      "-",
      "/repo/resources/mac/entitlements.mac.plist"
    )
    expect(adHocArgs).not.toContain("--timestamp")

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-mac-sign-"))
    try {
      const calls: Array<{ cmd: string; args: ReadonlyArray<string> }> = []
      const mockExec = ((cmd: string, args: ReadonlyArray<string>) => {
        calls.push({ cmd, args })
        return Buffer.alloc(0)
      }) as unknown as typeof execFileSync

      // Absent sidecar (darwin-x64 / OA_SKIP_PSIONIC=1): skips cleanly
      expect(
        await signMacPsionicSidecar(tmp, "Developer ID Application: OpenAgents, Inc. (HQWSG26L43)", {
          execFileSyncFn: mockExec
        })
      ).toBe(false)
      expect(calls).toHaveLength(0)

      // Present sidecar: chmods executable and signs with Hardened Runtime + timestamp + entitlements
      const psionicDir = path.join(tmp, "psionic")
      fs.mkdirSync(psionicDir, { recursive: true })
      const sidecar = path.join(psionicDir, "psionic-inkling-serve")
      fs.writeFileSync(sidecar, Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), { mode: 0o644 })

      expect(
        await signMacPsionicSidecar(tmp, "Developer ID Application: OpenAgents, Inc. (HQWSG26L43)", {
          execFileSyncFn: mockExec
        })
      ).toBe(true)
      expect(calls).toHaveLength(1)
      expect(calls[0]?.cmd).toBe("codesign")
      expect(calls[0]?.args).toContain("--options")
      expect(calls[0]?.args).toContain("runtime")
      expect(calls[0]?.args).toContain("--timestamp")
      expect(calls[0]?.args).toContain("--entitlements")
      expect(calls[0]?.args[calls[0].args.length - 1]).toBe(sidecar)
      if (process.platform !== "win32") {
        expect(fs.statSync(sidecar).mode & 0o111).toBe(0o111)
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("plans, validates, cleans, and stages Psionic sidecars across all 6 targets and CUDA PTX fallback rules", () => {
    // 1. Target plans for all 6 Electron targets
    const plans = Object.fromEntries(DESKTOP_TARGETS.map((t) => [t.target, resolveStagePlan(t)]))
    expect(plans["darwin-arm64"]).toMatchObject({
      supported: true,
      backend: "metal",
      binaryName: "psionic-inkling-serve",
      binaryFormat: "macho-arm64",
      primaryKernel: "inkling-kernels.metal",
      stagingRelDir: "resources/psionic/darwin-arm64"
    })
    expect(plans["win32-x64"]).toMatchObject({
      supported: true,
      backend: "cuda",
      binaryName: "psionic-inkling-serve.exe",
      binaryFormat: "pe-x64",
      primaryKernel: "inkling-kernels-cuda.ptxb",
      fallbackKernel: "inkling-kernels-cuda.cu",
      cudaTarget: "windows",
      stagingRelDir: "resources/psionic/win32-x64"
    })
    expect(plans["linux-x64"]).toMatchObject({
      supported: true,
      backend: "cuda",
      binaryName: "psionic-inkling-serve",
      binaryFormat: "elf-x64",
      primaryKernel: "inkling-kernels-cuda.ptxb",
      fallbackKernel: "inkling-kernels-cuda.cu",
      cudaTarget: "linux",
      stagingRelDir: "resources/psionic/linux-x64"
    })
    expect(plans["linux-arm64"]).toMatchObject({
      supported: true,
      backend: "cuda",
      binaryName: "psionic-inkling-serve",
      binaryFormat: "elf-arm64",
      primaryKernel: "inkling-kernels-cuda.ptxb",
      fallbackKernel: "inkling-kernels-cuda.cu",
      cudaTarget: "linux",
      stagingRelDir: "resources/psionic/linux-arm64"
    })
    expect(plans["darwin-x64"]).toMatchObject({
      supported: false,
      backend: "none",
      binaryName: null,
      stagingRelDir: "resources/psionic/darwin-x64"
    })
    expect(plans["win32-arm64"]).toMatchObject({
      supported: false,
      backend: "none",
      binaryName: null,
      stagingRelDir: "resources/psionic/win32-arm64"
    })

    // 2. Binary header validators (Mach-O arm64, PE32+ x64, ELF x64, ELF arm64)
    const makeMachO = (cpuType: number): Buffer => {
      const b = Buffer.alloc(32)
      b.writeUInt32LE(0xfeedfacf, 0)
      b.writeUInt32LE(cpuType, 4)
      return b
    }
    const makePe = (machine: number): Buffer => {
      const b = Buffer.alloc(128)
      b[0] = 0x4d
      b[1] = 0x5a
      b.writeUInt32LE(0x40, 0x3c)
      b.write("PE\0\0", 0x40, "ascii")
      b.writeUInt16LE(machine, 0x44)
      return b
    }
    const makeElf = (machine: number): Buffer => {
      const b = Buffer.alloc(64)
      b[0] = 0x7f
      b.write("ELF", 1, "ascii")
      b[4] = 2 // 64-bit
      b[5] = 1 // little-endian
      b.writeUInt16LE(machine, 18)
      return b
    }
    const makePtxb = (): Buffer => {
      const b = Buffer.alloc(32)
      b.write("PSPTX1", 0, "ascii")
      b.writeUInt16LE(1, 6)
      return b
    }

    expect(validateBinaryHeader(makeMachO(0x0100000c), "macho-arm64").ok).toBe(true)
    expect(validateBinaryHeader(makeMachO(0x01000007), "macho-arm64").ok).toBe(false)
    expect(validateBinaryHeader(makePe(0x8664), "pe-x64").ok).toBe(true)
    expect(validateBinaryHeader(makePe(0xaa64), "pe-x64").ok).toBe(false)
    expect(validateBinaryHeader(makeElf(62), "elf-x64").ok).toBe(true)
    expect(validateBinaryHeader(makeElf(183), "elf-x64").ok).toBe(false)
    expect(validateBinaryHeader(makeElf(183), "elf-arm64").ok).toBe(true)
    expect(validateBinaryHeader(makeElf(62), "elf-arm64").ok).toBe(false)

    // 3. CUDA .ptxb vs .cu fallback policy
    expect(
      resolveCudaKernelPolicy({ channel: "prod", env: {}, hasPtxb: true, hasCu: true })
    ).toEqual({ ok: true, kernelFile: "inkling-kernels-cuda.ptxb", warning: null })
    expect(
      resolveCudaKernelPolicy({ channel: "dev", env: {}, hasPtxb: false, hasCu: true }).ok
    ).toBe(false)
    expect(
      resolveCudaKernelPolicy({
        channel: "prod",
        env: { OA_ALLOW_CUDA_CU_FALLBACK: "1" },
        hasPtxb: false,
        hasCu: true
      }).ok
    ).toBe(false)
    const devFallback = resolveCudaKernelPolicy({
      channel: "dev",
      env: { OA_ALLOW_CUDA_CU_FALLBACK: "1" },
      hasPtxb: false,
      hasCu: true
    })
    expect(devFallback.ok).toBe(true)
    if (devFallback.ok) {
      expect(devFallback.kernelFile).toBe("inkling-kernels-cuda.cu")
      expect(devFallback.warning).toMatch(/NVRTC/i)
    }

    // 4. End-to-end staging directory cleanup + prebuilt staging across targets
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-stage-psionic-"))
    try {
      const desktopDir = path.join(tmp, "desktop")
      const prebuiltDir = path.join(tmp, "prebuilt")

      // Seed stale file and verify darwin-x64 & win32-arm64 wipe it and create empty dirs
      for (const unsup of DESKTOP_TARGETS.filter(
        (t) => t.target === "darwin-x64" || t.target === "win32-arm64"
      )) {
        const dir = path.join(desktopDir, "resources", "psionic", unsup.target)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, "stale-binary"), "stale")
        const res = stagePsionic({
          desktopDir,
          target: unsup,
          channel: "prod",
          env: {},
          log: () => {}
        })
        expect(res.supported).toBe(false)
        expect(res.stagedFiles).toEqual([])
        expect(fs.readdirSync(res.stagingDir)).toEqual([])
      }

      // OA_SKIP_PSIONIC=1 wipes stale files and leaves empty staging dir
      const armTarget = DESKTOP_TARGETS.find((t) => t.target === "darwin-arm64")!
      const armStageDir = path.join(desktopDir, "resources", "psionic", "darwin-arm64")
      fs.mkdirSync(armStageDir, { recursive: true })
      fs.writeFileSync(path.join(armStageDir, "stale-metal"), "stale")
      const skipped = stagePsionic({
        desktopDir,
        target: armTarget,
        channel: "prod",
        env: { OA_SKIP_PSIONIC: "1" },
        log: () => {}
      })
      expect(skipped.skipped).toBe(true)
      expect(fs.readdirSync(skipped.stagingDir)).toEqual([])

      // Prebuilt darwin-arm64 staging (with mocked lipo/file)
      const macPre = path.join(prebuiltDir, "darwin-arm64")
      fs.mkdirSync(macPre, { recursive: true })
      fs.writeFileSync(path.join(macPre, "psionic-inkling-serve"), makeMachO(0x0100000c))
      fs.writeFileSync(path.join(macPre, "inkling-kernels.metal"), "kernel void k() {}\n")
      const macMockExec = ((cmd: string) => {
        if (cmd === "lipo") return "arm64\n"
        if (cmd === "file") return "Mach-O 64-bit executable arm64\n"
        return ""
      }) as unknown as typeof execFileSync
      const macRes = stagePsionic({
        desktopDir,
        target: armTarget,
        channel: "prod",
        env: { OA_PSIONIC_PREBUILT_DIR: prebuiltDir },
        hostPlatform: "darwin",
        execFileSyncFn: macMockExec,
        log: () => {}
      })
      expect(macRes.source).toBe("prebuilt")
      expect(macRes.stagedFiles).toEqual(["psionic-inkling-serve", "inkling-kernels.metal"])
      expect(fs.existsSync(path.join(macRes.stagingDir, "psionic-inkling-serve"))).toBe(true)
      expect(fs.existsSync(path.join(macRes.stagingDir, "inkling-kernels.metal"))).toBe(true)

      // Prebuilt win32-x64, linux-x64, linux-arm64 staging with .ptxb
      const cudaCases = [
        {
          target: DESKTOP_TARGETS.find((t) => t.target === "win32-x64")!,
          binName: "psionic-inkling-serve.exe",
          binBytes: makePe(0x8664)
        },
        {
          target: DESKTOP_TARGETS.find((t) => t.target === "linux-x64")!,
          binName: "psionic-inkling-serve",
          binBytes: makeElf(62)
        },
        {
          target: DESKTOP_TARGETS.find((t) => t.target === "linux-arm64")!,
          binName: "psionic-inkling-serve",
          binBytes: makeElf(183)
        }
      ]
      for (const tc of cudaCases) {
        const pre = path.join(prebuiltDir, tc.target.target)
        fs.mkdirSync(pre, { recursive: true })
        fs.writeFileSync(path.join(pre, tc.binName), tc.binBytes)
        fs.writeFileSync(path.join(pre, "inkling-kernels-cuda.ptxb"), makePtxb())
        const res = stagePsionic({
          desktopDir,
          target: tc.target,
          channel: "prod",
          env: { OA_PSIONIC_PREBUILT_DIR: prebuiltDir },
          log: () => {}
        })
        expect(res.source).toBe("prebuilt")
        expect(res.stagedFiles).toEqual([tc.binName, "inkling-kernels-cuda.ptxb"])
        expect(res.warning).toBeNull()
      }

      // Prebuilt win32-x64 with only .cu fails in prod and warns+succeeds in dev with OA_ALLOW_CUDA_CU_FALLBACK=1
      const cuOnlyPre = path.join(tmp, "prebuilt-cu-only")
      fs.mkdirSync(cuOnlyPre, { recursive: true })
      fs.writeFileSync(path.join(cuOnlyPre, "psionic-inkling-serve.exe"), makePe(0x8664))
      fs.writeFileSync(path.join(cuOnlyPre, "inkling-kernels-cuda.cu"), "__global__ void k(){}\n")
      const winTarget = DESKTOP_TARGETS.find((t) => t.target === "win32-x64")!
      expect(() =>
        stagePsionic({
          desktopDir,
          target: winTarget,
          channel: "prod",
          env: { OA_PSIONIC_PREBUILT_DIR: cuOnlyPre, OA_ALLOW_CUDA_CU_FALLBACK: "1" },
          log: () => {}
        })
      ).toThrow(/inkling-kernels-cuda\.ptxb/i)

      const warnings: Array<string> = []
      const devCuRes = stagePsionic({
        desktopDir,
        target: winTarget,
        channel: "dev",
        env: { OA_PSIONIC_PREBUILT_DIR: cuOnlyPre, OA_ALLOW_CUDA_CU_FALLBACK: "1" },
        log: () => {},
        warn: (w) => warnings.push(w)
      })
      expect(devCuRes.stagedFiles).toEqual([
        "psionic-inkling-serve.exe",
        "inkling-kernels-cuda.cu"
      ])
      expect(warnings.length).toBe(1)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("evaluates OA_SMOKE_EXIT Psionic sidecar & --probe-hw assertions strictly on packaged darwin-arm64", () => {
    const resourcesPath = "/Applications/OpenAgents.app/Contents/Resources"
    const bundledBin = path.join(resourcesPath, "psionic", "psionic-inkling-serve")
    const bundledKernels = path.join(resourcesPath, "psionic", "inkling-kernels.metal")
    const snapHw: LocalModelHardwareSnapshot = {
      probed: true,
      supported: true,
      verdict: "LM_HW_OK",
      reason: "Apple Silicon Metal ready (64 GB unified memory).",
      backend: "metal",
      deviceName: "Apple M4 Max",
      unifiedMemory: true,
      systemRamGB: 64,
      gpuVramTotalGB: 0,
      appleFamily: 9,
      smMajor: 0,
      smMinor: 0,
      recommendedCtx: 32768,
      recommendedVariantId: "inkling-2-mini",
      freeDiskBytes: 100_000_000_000,
      binaryAvailable: true,
      probeError: null
    }
    const hwReport = {
      ok: true,
      platform: "darwin" as const,
      arch: "arm64",
      binaryPath: bundledBin,
      backend: "metal" as const,
      deviceName: "Apple M4 Max",
      unifiedMemory: true,
      systemRamMB: 65536,
      systemRamGB: 64,
      workingSetMB: 49152,
      appleFamily: 9,
      gpuVramTotalMB: 0,
      gpuVramTotalGB: 0,
      gpuVramFreeMB: 0,
      smMajor: 0,
      smMinor: 0,
      hasNvrtc: false,
      hasPtx: false,
      recommendedCtx: 32768 as const,
      freeDiskBytes: 100_000_000_000,
      probeError: null
    }

    const pass = evaluatePackagedPsionicSmoke({
      isPackaged: true,
      platform: "darwin",
      arch: "arm64",
      resourcesPath,
      skipPsionic: false,
      localModelPresent: true,
      localModelInModels: true,
      localModelHardware: snapHw,
      hardwareReport: hwReport,
      resolvedBinaryPath: bundledBin,
      isNonEmptyFile: (p) => p === bundledBin || p === bundledKernels
    })
    expect(pass.ok).toBe(true)
    expect(pass.psionicSidecarPresent).toBe(true)
    expect(pass.psionicProbeOk).toBe(true)

    // Missing bundled kernels fails packaged darwin-arm64 smoke check
    const missingKernel = evaluatePackagedPsionicSmoke({
      isPackaged: true,
      platform: "darwin",
      arch: "arm64",
      resourcesPath,
      skipPsionic: false,
      localModelPresent: true,
      localModelInModels: true,
      localModelHardware: snapHw,
      hardwareReport: hwReport,
      resolvedBinaryPath: bundledBin,
      isNonEmptyFile: (p) => p === bundledBin
    })
    expect(missingKernel.ok).toBe(false)
    expect(missingKernel.psionicSidecarPresent).toBe(false)

    // Fallback binary outside Contents/Resources/psionic fails packaged darwin-arm64 probe check
    const strayBin = "/Users/dev/.openagents/bin/psionic-inkling-serve"
    const wrongBin = evaluatePackagedPsionicSmoke({
      isPackaged: true,
      platform: "darwin",
      arch: "arm64",
      resourcesPath,
      skipPsionic: false,
      localModelPresent: true,
      localModelInModels: true,
      localModelHardware: snapHw,
      hardwareReport: { ...hwReport, binaryPath: strayBin },
      resolvedBinaryPath: strayBin,
      isNonEmptyFile: (p) => p === bundledBin || p === bundledKernels
    })
    expect(wrongBin.ok).toBe(false)
    expect(wrongBin.psionicProbeOk).toBe(false)

    // Unsupported platform (darwin-x64) passes without sidecar as long as localModel snapshot & model option exist
    const intelMac = evaluatePackagedPsionicSmoke({
      isPackaged: true,
      platform: "darwin",
      arch: "x64",
      resourcesPath,
      skipPsionic: false,
      localModelPresent: true,
      localModelInModels: true,
      localModelHardware: { ...snapHw, supported: false, backend: "none", binaryAvailable: false },
      hardwareReport: null,
      resolvedBinaryPath: null,
      isNonEmptyFile: () => false
    })
    expect(intelMac.ok).toBe(true)
    expect(intelMac.requiredSidecar).toBe(false)
  })

  it("supports 1-click DSpark toggle/download/remove, telemetry diagnostics export, local Psionic endpoint bridge, and offline local_only gating", async () => {
    // 1. Offline local_only admission policy
    expect(
      shouldEnterOfflineLocalOnlyMode({
        offline: true,
        selectedModel: "google/gemini-4-neon",
        hasInstalledLocalWeights: true
      })
    ).toBe(true)
    expect(
      shouldEnterOfflineLocalOnlyMode({
        offline: true,
        selectedModel: "psionic/inkling-2-mini",
        hasInstalledLocalWeights: false
      })
    ).toBe(true)
    expect(
      shouldEnterOfflineLocalOnlyMode({
        offline: true,
        selectedModel: "google/gemini-4-neon",
        hasInstalledLocalWeights: false
      })
    ).toBe(false)
    expect(
      shouldEnterOfflineLocalOnlyMode({
        offline: false,
        selectedModel: "psionic/inkling-2-mini",
        hasInstalledLocalWeights: true
      })
    ).toBe(false)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-dspark-"))
    const store = createDesktopStore(path.join(tmp, "desktop.sqlite"))
    const makeGguf = (extra = 2048): Buffer => {
      const buf = Buffer.alloc(128 + extra, 0x42)
      buf.write("GGUF", 0, "ascii")
      buf.writeUInt32LE(3, 4)
      buf.write("general.architecture\0inkling2_loop", 24, "utf8")
      return buf
    }
    const basePayload = makeGguf(8 * 1024)
    const baseDigest = crypto.createHash("sha256").update(basePayload).digest("hex")
    const mtpPayload = Buffer.alloc(16 * 1024, 0x77)
    const mtpDigest = crypto.createHash("sha256").update(mtpPayload).digest("hex")
    const envLogPath = path.join(tmp, "env-log.jsonl")

    const httpServer = http.createServer((req, res) => {
      if (req.url === "/model.gguf") {
        res.writeHead(200, { "content-length": String(basePayload.length) })
        res.end(basePayload)
        return
      }
      if (req.url === "/mtp.safetensors") {
        res.writeHead(200, { "content-length": String(mtpPayload.length) })
        res.end(mtpPayload)
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()))
    const httpPort = (httpServer.address() as net.AddressInfo).port
    const freePort = await new Promise<number>((resolve, reject) => {
      const s = net.createServer()
      s.once("error", reject)
      s.listen(0, "127.0.0.1", () => {
        const p = (s.address() as net.AddressInfo).port
        s.close(() => resolve(p))
      })
    })

    const mockServeScript = path.join(tmp, "mock-dspark-serve.mjs")
    fs.writeFileSync(
      mockServeScript,
      `
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
const args = process.argv.slice(2);
const flag = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : ""; };
const port = Number(flag("--port"));
const model = path.basename(flag("--model"));
const ctx = Number(flag("--ctx") || "32768");
fs.appendFileSync(${JSON.stringify(envLogPath)}, JSON.stringify({ INK_DSPARK: process.env.INK_DSPARK ?? null }) + "\\n");
const srv = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "ok", engine: "psionic-metal", ctx, lora: false, busy: false, model }));
    return;
  }
  res.writeHead(404);
  res.end();
});
srv.listen(port, "127.0.0.1");
process.on("SIGTERM", () => srv.close(() => process.exit(0)));
`,
      "utf8"
    )

    const testVariant: PsionicModelVariant = {
      ...INKLING_2_MINI_IQ4_NL,
      downloadURL: `http://127.0.0.1:${httpPort}/model.gguf`,
      expectedBytes: basePayload.length,
      sha256: baseDigest,
      diskHeadroomBytes: 1024
    }

    let currentPrefs = store.savePrefs({ localModelDsparkEnabled: false })
    const broadcasts: Array<LocalModelSnapshot> = []

    const psionic = new PsionicLocalModelManager({
      defaultVariantId: testVariant.id,
      store: {
        homeDir: tmp,
        env: {},
        rootDir: path.join(tmp, "models"),
        catalog: [testVariant],
        companion: {
          ...DSPARK_MTP_COMPANION,
          downloadURL: `http://127.0.0.1:${httpPort}/mtp.safetensors`,
          bytes: mtpPayload.length,
          expectedBytes: mtpPayload.length,
          sha256: mtpDigest,
          diskHeadroomBytes: 1024
        },
        progressIntervalMs: 10
      },
      hardware: {
        platform: "darwin",
        arch: "arm64",
        env: { OA_PSIONIC_BIN: mockServeScript },
        existsSync: (p) => p === mockServeScript || fs.existsSync(p),
        execFileFn: async () => ({
          stdout: JSON.stringify({
            ok: true,
            backend: "metal",
            device_name: "Apple M5 Max",
            unified_memory: true,
            system_ram_mb: 131072,
            working_set_mb: 98304,
            apple_family: 10,
            gpu_vram_total_mb: 0,
            gpu_vram_free_mb: 0,
            sm_major: 0,
            sm_minor: 0,
            has_nvrtc: false,
            has_ptx: false,
            recommended_ctx: 32768,
            error: null
          }),
          stderr: ""
        })
      },
      supervisor: {
        homeDir: tmp,
        runDir: path.join(tmp, "run"),
        logFilePath: path.join(tmp, "logs", "psionic-dspark.log"),
        defaultPort: freePort,
        portRangeStart: freePort,
        portRangeEnd: freePort + 15,
        healthPollMs: 25,
        bootTimeoutMs: 4000,
        stopTimeoutMs: 1500,
        spawnCommand: { command: process.execPath, prefixArgs: [mockServeScript] }
      },
      getContextOverride: () => currentPrefs.localModelContextTokens,
      getDsparkEnabled: () => currentPrefs.localModelDsparkEnabled
    })

    const controller = createLocalModelController({
      psionic,
      getPrefs: () => currentPrefs,
      savePrefs: (patch) => {
        currentPrefs = store.savePrefs(patch)
        return currentPrefs
      },
      isTurnActive: () => false,
      broadcastLocalModel: (snap) => broadcasts.push(snap),
      pickGgufFile: async () => null,
      revealDir: () => true,
      openLog: async () => true,
      throttleMs: 10
    })

    try {
      expect(controller.getLocalPsionicEndpoint()).toBeNull()
      await psionic.download(testVariant.id)
      expect(controller.hasAnyInstalledVariant()).toBe(true)

      // Start server with DSpark disabled -> passes INK_DSPARK=0
      const startRes = await controller.handleInvoke("localModelServerStart", {})
      expect(startRes?.["ok"]).toBe(true)
      const runningNoDspark = startRes?.["snapshot"] as LocalModelSnapshot
      expect(runningNoDspark.server.state).toBe("ready")
      expect(runningNoDspark.server.dsparkActive).toBe(false)
      expect(runningNoDspark.dspark.installed).toBe(false)
      expect(controller.isDsparkActive()).toBe(false)

      const endpoint = controller.getLocalPsionicEndpoint()
      expect(endpoint).not.toBeNull()
      expect(endpoint?.baseUrl).toBe(`http://127.0.0.1:${runningNoDspark.server.port}`)
      expect(endpoint?.psionicLocalModels).toBe(true)

      // Toggle DSpark ON -> auto-downloads + SHA-256 verifies mtp.safetensors & restarts server
      const toggleOn = await controller.handleInvoke("localModelToggleDspark", { enabled: true })
      expect(toggleOn?.["ok"]).toBe(true)
      const deadline = Date.now() + 5000
      while (
        (!psionic.store.hasCompanionFile() || !controller.isDsparkActive()) &&
        Date.now() < deadline
      ) {
        await new Promise((r) => setTimeout(r, 25))
      }
      expect(psionic.store.hasCompanionFile()).toBe(true)
      expect(controller.isDsparkActive()).toBe(true)
      const snapWithDspark = controller.buildSnapshot()
      expect(snapWithDspark.dspark.installed).toBe(true)
      expect(snapWithDspark.dspark.active).toBe(true)
      expect(snapWithDspark.server.dsparkActive).toBe(true)

      // Record live inference telemetry -> appears in snapshot broadcast & diagnostics export
      controller.recordTelemetry({
        decodeTokPerSec: 158.4,
        promptTokens: 1200,
        cachedTokens: 1128,
        cacheHitRate: 0.94,
        completionTokens: 210,
        reasoningTokens: 84,
        prefillMs: 110,
        decodeMs: 1325,
        elapsedMs: 1435,
        dsparkActive: true,
        costUsd: 0,
        atMs: 1_796_050_000_000
      })
      const latestSnap = broadcasts[broadcasts.length - 1]
      expect(latestSnap?.telemetry?.decodeTokPerSec).toBe(158.4)
      expect(latestSnap?.telemetry?.cacheHitRate).toBe(0.94)
      expect(latestSnap?.telemetry?.costUsd).toBe(0)
      const diag = await controller.getDiagnostics()
      expect((diag["telemetry"] as Record<string, unknown> | null)?.["decodeTokPerSec"]).toBe(158.4)
      expect((diag["localPsionicEndpoint"] as Record<string, unknown> | null)?.["baseUrl"]).toBe(
        `http://127.0.0.1:${snapWithDspark.server.port}`
      )

      // Toggle DSpark OFF -> restarts running server with INK_DSPARK=0 without deleting file
      const toggleOff = await controller.handleInvoke("localModelToggleDspark", { enabled: false })
      expect(toggleOff?.["ok"]).toBe(true)
      expect(psionic.store.hasCompanionFile()).toBe(true)
      expect(controller.isDsparkActive()).toBe(false)
      expect((toggleOff?.["snapshot"] as LocalModelSnapshot).server.dsparkActive).toBe(false)

      const spawnEnvs = fs
        .readFileSync(envLogPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { INK_DSPARK: string | null })
      expect(spawnEnvs.map((e) => e.INK_DSPARK)).toEqual(["0", null, "0"])

      // Remove DSpark -> deletes mtp.safetensors without touching base GGUF weights
      const delDspark = await controller.handleInvoke("localModelDeleteDspark", {})
      expect(delDspark?.["ok"]).toBe(true)
      expect(psionic.store.hasCompanionFile()).toBe(false)
      expect(psionic.store.isInstalled(testVariant.id)).toBe(true)

      // Stop server -> local Psionic endpoint returns null
      await controller.handleInvoke("localModelServerStop", {})
      expect(controller.getLocalPsionicEndpoint()).toBeNull()
    } finally {
      await controller.dispose()
      store.close()
      await new Promise<void>((resolve) => httpServer.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("builds a strict Desktop renderer CSP and excludes source maps from packaged app.asar (#14206)", () => {
    const headerCsp = buildDesktopRendererCsp({ forMeta: false })
    expect(headerCsp).toContain("default-src 'self'")
    expect(headerCsp).toContain("script-src 'self' 'wasm-unsafe-eval'")
    expect(headerCsp).not.toContain("script-src 'self' 'unsafe-inline'")
    expect(headerCsp).toContain("object-src 'none'")
    expect(headerCsp).toContain("base-uri 'self'")
    expect(headerCsp).toContain("frame-ancestors 'none'")
    expect(headerCsp).toContain("https://openagents.com")

    const metaCsp = buildDesktopRendererCsp({ forMeta: true })
    expect(metaCsp).toContain("default-src 'self'")
    expect(metaCsp).not.toContain("frame-ancestors")

    const customCsp = buildDesktopRendererCsp({
      extraConnectOrigins: ["https://preview.openagents.example"]
    })
    expect(customCsp).toContain("https://preview.openagents.example")
    expect(customCsp).toContain("wss://preview.openagents.example")

    const builderCfg = getConfig()
    const files = Array.isArray(builderCfg.files) ? builderCfg.files : []
    expect(files).toContain("!out/**/*.map")
  })

  it("persists and clamps inferenceViewer* SQLite prefs with backward-compatible defaults (#14216)", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-viewer-prefs-"))
    const dbPath = path.join(tmp, "desktop.db")
    try {
      // Seed a legacy desktop.db without any inferenceViewer* fields
      const legacyStore = createDesktopStore(dbPath)
      legacyStore.savePrefs({ selectedModel: "google/gemini-4-neon", panelWidth: 420 })
      legacyStore.close()

      const rawDb = new DatabaseSync(dbPath)
      rawDb
        .prepare("UPDATE kv SET value = ? WHERE key = 'desktop.prefs'")
        .run(
          JSON.stringify({
            selectedModel: "google/gemini-4-neon",
            panelOpen: false,
            activePanelTab: "review",
            panelWidth: 420,
            notificationsEnabled: true,
            preferredEditor: "cursor",
            fontSize: 13
          })
        )
      rawDb.close()

      const store = createDesktopStore(dbPath)
      try {
        const migrated = store.getPrefs()
        expect(migrated.inferenceViewerMode).toBe("manual")
        expect(migrated.inferenceViewerWidthPx).toBe(460)
        expect(migrated.inferenceViewerAccent).toBe("cyan")
        expect(migrated.inferenceViewerDefaultTier).toBe(1)
        expect(extractInferenceViewerPrefs(migrated)).toEqual({
          mode: "manual",
          widthPx: 460,
          accentMode: "cyan",
          defaultTier: 1
        })

        // Clamp width (340..900) and defaultTier (1..5), persist mode/accent
        const saved = store.savePrefs({
          inferenceViewerMode: "auto_on_stream",
          inferenceViewerWidthPx: 1400,
          inferenceViewerAccent: "mono",
          inferenceViewerDefaultTier: 9 as unknown as 1
        })
        expect(saved.inferenceViewerMode).toBe("auto_on_stream")
        expect(saved.inferenceViewerWidthPx).toBe(900)
        expect(saved.inferenceViewerAccent).toBe("mono")
        expect(saved.inferenceViewerDefaultTier).toBe(5)

        expect(store.savePrefs({ inferenceViewerWidthPx: 120 }).inferenceViewerWidthPx).toBe(340)
        expect(
          store.savePrefs({ inferenceViewerDefaultTier: 0 as unknown as 1 })
            .inferenceViewerDefaultTier
        ).toBe(1)

        const roundTripped = store.savePrefs({
          inferenceViewerMode: "manual",
          inferenceViewerWidthPx: 540,
          inferenceViewerAccent: "cyan",
          inferenceViewerDefaultTier: 3
        })
        expect(store.getPrefs()).toEqual(roundTripped)
      } finally {
        store.close()
      }

      const reopened = createDesktopStore(dbPath)
      try {
        expect(reopened.getPrefs().inferenceViewerMode).toBe("manual")
        expect(reopened.getPrefs().inferenceViewerWidthPx).toBe(540)
        expect(reopened.getPrefs().inferenceViewerAccent).toBe("cyan")
        expect(reopened.getPrefs().inferenceViewerDefaultTier).toBe(3)
      } finally {
        reopened.close()
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("parses real inkling-serve.c Prometheus /metrics output and psionic_* aliases (#14216)", () => {
    const sampleVllmMetrics = [
      "# TYPE vllm:prompt_tokens_total counter",
      'vllm:prompt_tokens_total{model_name="inkling-2-mini"} 2400',
      "# TYPE vllm:generation_tokens_total counter",
      'vllm:generation_tokens_total{model_name="inkling-2-mini"} 480',
      "# TYPE vllm:prefix_cache_hits_total counter",
      'vllm:prefix_cache_hits_total{model_name="inkling-2-mini"} 2160',
      "# TYPE vllm:prefix_cache_queries_total counter",
      'vllm:prefix_cache_queries_total{model_name="inkling-2-mini"} 2400',
      "# TYPE vllm:request_success_total counter",
      'vllm:request_success_total{model_name="inkling-2-mini"} 4',
      "# TYPE vllm:spec_decode_num_draft_tokens_total counter",
      'vllm:spec_decode_num_draft_tokens_total{model_name="inkling-2-mini"} 312',
      "# TYPE vllm:num_requests_running gauge",
      'vllm:num_requests_running{model_name="inkling-2-mini"} 1',
      "# TYPE vllm:num_requests_waiting gauge",
      'vllm:num_requests_waiting{model_name="inkling-2-mini"} 0',
      "# TYPE vllm:cache_config_info gauge",
      'vllm:cache_config_info{enable_prefix_caching="True",engine="psionic-metal",max_model_len="32768"} 1',
      "# TYPE vllm:inter_token_latency_seconds histogram",
      'vllm:inter_token_latency_seconds_bucket{model_name="inkling-2-mini",le="0.005"} 100',
      'vllm:inter_token_latency_seconds_bucket{model_name="inkling-2-mini",le="0.01"} 300',
      'vllm:inter_token_latency_seconds_bucket{model_name="inkling-2-mini",le="0.025"} 480',
      'vllm:inter_token_latency_seconds_bucket{model_name="inkling-2-mini",le="+Inf"} 480',
      'vllm:inter_token_latency_seconds_count{model_name="inkling-2-mini"} 480',
      'vllm:inter_token_latency_seconds_sum{model_name="inkling-2-mini"} 3.840000'
    ].join("\n")

    const parsed = parsePsionicPrometheusMetrics(sampleVllmMetrics)
    expect(parsed.promptTokensTotal).toBe(2400)
    expect(parsed.generationTokensTotal).toBe(480)
    expect(parsed.prefixCacheHitsTotal).toBe(2160)
    expect(parsed.prefixCacheQueriesTotal).toBe(2400)
    expect(parsed.requestSuccessTotal).toBe(4)
    expect(parsed.specDraftTokensTotal).toBe(312)
    expect(parsed.numRequestsRunning).toBe(1)
    expect(parsed.numRequestsWaiting).toBe(0)
    expect(parsed.engine).toBe("psionic-metal")
    expect(parsed.maxModelLen).toBe(32768)
    expect(parsed.itlCount).toBe(480)
    expect(parsed.itlAvgMs).toBe(8)
    expect(parsed.itlP50Ms).not.toBeNull()
    expect(parsed.itlP50Ms!).toBeGreaterThanOrEqual(5)
    expect(parsed.itlP50Ms!).toBeLessThanOrEqual(10)

    const aliasParsed = parsePsionicPrometheusMetrics(
      [
        "psionic_prefix_cache_hits_total 900",
        "psionic_prefix_cache_queries_total 1000",
        "psionic_spec_draft_tokens_total 128"
      ].join("\n")
    )
    expect(aliasParsed.prefixCacheHitsTotal).toBe(900)
    expect(aliasParsed.prefixCacheQueriesTotal).toBe(1000)
    expect(aliasParsed.specDraftTokensTotal).toBe(128)
  })

  it("enforces zero overhead when unsubscribed, <=30 Hz coalescing, 2 Hz /metrics polling, tensor-probe hook, and IPC handlers (#14216)", async () => {
    expect(OA_IPC.INFERENCE_TELEMETRY).toBe("oa:desktop:inference-telemetry")

    let metricsRequests = 0
    let currentHits = 900
    let currentQueries = 1000
    let currentItlCount = 100
    let currentItlSum = 0.7

    const metricsServer = http.createServer((req, res) => {
      if (req.url === "/metrics") {
        metricsRequests += 1
        res.writeHead(200, { "content-type": "text/plain; version=0.0.4; charset=utf-8" })
        res.end(
          [
            `vllm:prefix_cache_hits_total{model_name="inkling-2-mini"} ${currentHits}`,
            `vllm:prefix_cache_queries_total{model_name="inkling-2-mini"} ${currentQueries}`,
            `vllm:spec_decode_num_draft_tokens_total{model_name="inkling-2-mini"} 240`,
            `vllm:cache_config_info{enable_prefix_caching="True",engine="psionic-metal",max_model_len="32768"} 1`,
            `vllm:inter_token_latency_seconds_count{model_name="inkling-2-mini"} ${currentItlCount}`,
            `vllm:inter_token_latency_seconds_sum{model_name="inkling-2-mini"} ${currentItlSum.toFixed(6)}`
          ].join("\n")
        )
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => metricsServer.listen(0, "127.0.0.1", () => resolve()))
    const metricsPort = (metricsServer.address() as net.AddressInfo).port

    const readyLocalSnapshot: LocalModelSnapshot = {
      hardware: {
        probed: true,
        supported: true,
        verdict: "LM_HW_OK",
        reason: "ok",
        backend: "metal",
        deviceName: "Apple M5 Max",
        unifiedMemory: true,
        systemRamGB: 128,
        gpuVramTotalGB: 0,
        appleFamily: 10,
        smMajor: 0,
        smMinor: 0,
        recommendedCtx: 32768,
        recommendedVariantId: INKLING_2_MINI_IQ4_NL.id,
        freeDiskBytes: 100 * 1024 * 1024 * 1024,
        binaryAvailable: true,
        probeError: null
      },
      activeVariantId: INKLING_2_MINI_IQ4_NL.id,
      selectedVariantId: INKLING_2_MINI_IQ4_NL.id,
      contextTokens: 32768,
      effectiveContextTokens: 32768,
      reasoningEffort: "medium",
      prewarm: true,
      variants: [
        {
          id: INKLING_2_MINI_IQ4_NL.id,
          name: INKLING_2_MINI_IQ4_NL.name,
          shortLabel: INKLING_2_MINI_IQ4_NL.shortLabel,
          quantization: INKLING_2_MINI_IQ4_NL.quantization,
          fileName: INKLING_2_MINI_IQ4_NL.fileName,
          expectedBytes: INKLING_2_MINI_IQ4_NL.expectedBytes,
          minRamGB: INKLING_2_MINI_IQ4_NL.minRamGB,
          minVramGB: INKLING_2_MINI_IQ4_NL.minVramGB,
          isCustom: false,
          baseVariantId: null,
          requiresHFToken: false,
          overlayKind: null,
          state: "ready",
          installed: true,
          supportedOnHardware: true,
          hardwareReason: "ok",
          downloadedBytes: INKLING_2_MINI_IQ4_NL.expectedBytes,
          totalBytes: INKLING_2_MINI_IQ4_NL.expectedBytes,
          verifyPct: 100,
          error: null
        }
      ],
      download: {
        active: false,
        variantId: null,
        phase: "idle",
        downloadedBytes: 0,
        totalBytes: 0,
        pct: 0,
        bytesPerSec: 0,
        etaSeconds: null,
        verifyPct: 100
      },
      verifyPct: 100,
      dspark: {
        enabled: true,
        installed: true,
        active: true,
        state: "ready",
        fileName: DSPARK_MTP_COMPANION.fileName,
        expectedBytes: DSPARK_MTP_COMPANION.expectedBytes,
        downloadedBytes: DSPARK_MTP_COMPANION.expectedBytes,
        verifyPct: 100,
        sha256: DSPARK_MTP_COMPANION.sha256,
        description: DSPARK_MTP_COMPANION.description,
        error: null
      },
      server: {
        state: "ready",
        port: metricsPort,
        baseUrl: `http://127.0.0.1:${metricsPort}`,
        engine: "psionic-metal",
        ctx: 32768,
        modelId: INKLING_2_MINI_IQ4_NL.id,
        modelFile: INKLING_2_MINI_IQ4_NL.fileName,
        loraFile: "",
        dsparkActive: true,
        error: null
      },
      telemetry: null,
      logPath: "",
      modelsRootDir: "",
      hfTokenConfigured: false
    }

    const store = createDesktopStore(":memory:")
    let currentPrefs = store.savePrefs({ selectedModel: LOCAL_MODEL_OPTION_ID })
    const emittedFrames: Array<InferenceTelemetryFrame> = []
    const viewerPrefsBroadcasts: Array<InferenceViewerPrefs> = []

    let fakeNowMs = 1_796_050_000_000
    const hub = new InferenceTelemetryHub({
      emitFrame: (frame) => emittedFrames.push(frame),
      getLocalModelSnapshot: () => readyLocalSnapshot,
      getSelectedModel: () => currentPrefs.selectedModel,
      getConversationId: () => "conv-hub-1",
      minPushIntervalMs: 34,
      metricsPollIntervalMs: 80,
      ringCapacity: 600,
      nowMs: () => fakeNowMs
    })

    const controller = createInferenceViewerController({
      hub,
      getPrefs: () => currentPrefs,
      savePrefs: (patch) => {
        currentPrefs = store.savePrefs(patch)
        return currentPrefs
      },
      broadcastInferenceViewerPrefs: (p) => viewerPrefsBroadcasts.push(p)
    })

    try {
      // 1. Unsubscribed baseline: 0 frames, 0 /metrics polls, 0 timers even during active traffic
      expect(hub.isSubscribed()).toBe(false)
      expect(hub.hasActiveTimers()).toBe(false)

      hub.ingestLocalModelSnapshot(readyLocalSnapshot)
      hub.ingestStreamTick({
        phase: "streaming",
        activeChannel: "text",
        instantTokPerSec: 140,
        lastItlMs: 7.1,
        completionTokensSoFar: 42,
        reasoningTokensSoFar: 12,
        prefillMs: 85,
        lastTokenPreview: "hello",
        dsparkActive: true,
        atMs: fakeNowMs
      })
      hub.recordOffloadDecision({
        taskKind: "conversation_title",
        routedTo: "local_open_weight",
        targetRuntimeId: "local:inkling:inkling-2-mini",
        modelLabel: "inkling-2-mini",
        reason: "local",
        fallbackUsed: false,
        estimatedTokens: 200,
        estimatedSavedUsdMicros: 3000,
        decidedAtMs: fakeNowMs
      })
      hub.recordOffloadDecision({
        taskKind: "grep_briefing",
        routedTo: "frontier",
        targetRuntimeId: "google/gemini-4-neon",
        modelLabel: "google/gemini-4-neon",
        reason: "fallback",
        fallbackUsed: true,
        estimatedTokens: 300,
        estimatedSavedUsdMicros: 0,
        decidedAtMs: fakeNowMs
      })

      await new Promise((r) => setTimeout(r, 120))
      expect(emittedFrames).toHaveLength(0)
      expect(metricsRequests).toBe(0)
      expect(hub.hasActiveTimers()).toBe(false)

      // 2. Subscribe via IPC handler -> immediate snapshot frame + /metrics polling starts
      const subRes = controller.handleInvoke("inferenceViewerSetSubscribed", {
        subscribed: true,
        wantTensorProbe: false
      })
      expect(subRes?.["ok"]).toBe(true)
      expect(subRes?.["subscribed"]).toBe(true)
      expect(subRes?.["wantTensorProbe"]).toBe(false)
      expect(emittedFrames).toHaveLength(1)
      expect(emittedFrames[0]?.schemaVersion).toBe(1)
      expect(emittedFrames[0]?.provenance).toBe("live_runtime_telemetry")
      expect(emittedFrames[0]?.tensorProbe).toBeNull()
      expect(emittedFrames[0]?.providerId).toBe("psionic")
      expect(emittedFrames[0]?.hardware.archetype).toBe("unified")
      expect(emittedFrames[0]?.hardware.weightsMb).toBeGreaterThan(15_000)
      expect(emittedFrames[0]?.runtime.costUsd).toBe(0)
      expect(emittedFrames[0]?.pipeline.hybridOffload).toEqual({
        localOffloadCount: 1,
        cloudFallbackCount: 1,
        lastRoute: "cloud"
      })

      // Wait for at least 1 real /metrics poll from the loopback server
      const pollDeadline = Date.now() + 1000
      while (metricsRequests < 1 && Date.now() < pollDeadline) {
        await new Promise((r) => setTimeout(r, 15))
      }
      expect(metricsRequests).toBeGreaterThanOrEqual(1)
      expect(hub.getMetricsSnapshot()?.prefixCacheHitsTotal).toBe(900)
      expect(hub.getMetricsSnapshot()?.specDraftTokensTotal).toBe(240)

      // 3. Burst coalescing <= 30 Hz (20 rapid updates in 10ms -> at most 1 immediate + 1 trailing flush)
      const countBeforeBurst = emittedFrames.length
      fakeNowMs += 50
      for (let i = 0; i < 20; i += 1) {
        fakeNowMs += 1
        hub.ingestStreamTick({
          phase: "streaming",
          activeChannel: "text",
          instantTokPerSec: 140 + i,
          lastItlMs: 7.0,
          completionTokensSoFar: 50 + i,
          reasoningTokensSoFar: 12,
          prefillMs: 85,
          lastTokenPreview: `tok${i}`,
          dsparkActive: true,
          atMs: fakeNowMs
        })
      }
      // During the 20ms burst (< 34ms), only the 1st tick emitted immediately; the rest coalesce into 1 timer
      expect(emittedFrames.length - countBeforeBurst).toBe(1)
      fakeNowMs += 40
      await new Promise((r) => setTimeout(r, 50))
      expect(emittedFrames.length - countBeforeBurst).toBeLessThanOrEqual(3)
      expect(emittedFrames[emittedFrames.length - 1]?.runtime.completionTokens).toBe(69)

      // 4. Phase 3 Tensor Probe hook: attaches only when wantTensorProbe === true & flips provenance cleanly
      let probeAttachCount = 0
      let probeStopCount = 0
      let pushProbeSample: ((s: NonNullable<InferenceTelemetryFrame["tensorProbe"]>) => void) | null = null
      hub.attachTensorProbeSource(({ onSample }) => {
        probeAttachCount += 1
        pushProbeSample = onSample
        return {
          stop: () => {
            probeStopCount += 1
          }
        }
      })
      // Still wantTensorProbe === false -> must not attach yet
      expect(probeAttachCount).toBe(0)

      controller.handleInvoke("inferenceViewerSetSubscribed", {
        subscribed: true,
        wantTensorProbe: true
      })
      expect(probeAttachCount).toBe(1)
      expect(pushProbeSample).not.toBeNull()

      fakeNowMs += 50
      pushProbeSample!({
        stepPos: 512,
        tokenId: 42,
        tokenPiece: "const",
        loopCount: 3,
        slotCount: 48,
        activeSlot: 12,
        slotDeltaNorms: [0.5, 0.8, 1.1],
        moeSample: {
          slot: 12,
          pass: 1,
          expertIds: [0, 5, 11, 22, 33, 44, 55, 66],
          expertWeights: [0.2, 0.15, 0.15, 0.1, 0.1, 0.1, 0.1, 0.1]
        },
        dsparkStep: {
          draftedIds: [42, 43, 44],
          acceptedCount: 2,
          draftMs: 1.8,
          verifyMs: 5.2
        },
        logitsTopK: {
          entropyBits: 0.95,
          candidates: [{ tokenId: 42, piece: "const", prob: 0.74, chosen: true }]
        },
        kernelUs: {
          embedUs: 50,
          attnUs: 1200,
          moeRouterUs: 200,
          moeFfnUs: 2100,
          lmHeadUs: 350,
          dsparkUs: 400
        }
      })

      const probeFrame = emittedFrames[emittedFrames.length - 1]!
      expect(probeFrame.provenance).toBe("live_tensor_probe")
      expect(probeFrame.tensorProbe?.tokenPiece).toBe("const")
      expect(probeFrame.pipeline.stageLatencyMs.gpuStepMs).toBeCloseTo(4.3, 2)

      // Ring buffer tracks recent frames in chronological seq order and enforces bounded capacity
      const ring = hub.getRecentFrames()
      expect(ring.length).toBeGreaterThanOrEqual(2)
      expect(ring[ring.length - 1]?.seq).toBe(probeFrame.seq)

      let ringClock = 1000
      const tinyRingHub = new InferenceTelemetryHub({
        emitFrame: () => {},
        ringCapacity: 4,
        minPushIntervalMs: 1,
        nowMs: () => ringClock
      })
      tinyRingHub.setSubscribed({ subscribed: true, wantTensorProbe: false })
      for (let k = 0; k < 8; k += 1) {
        ringClock += 10
        tinyRingHub.setConversationId(`conv-ring-${k}`)
      }
      const tinyFrames = tinyRingHub.getRecentFrames()
      expect(tinyFrames).toHaveLength(4)
      expect(tinyFrames.map((f) => f.seq)).toEqual([6, 7, 8, 9])
      tinyRingHub.dispose()

      // 5. inferenceViewerSetPrefs updates SQLite and setting mode="off" immediately stops polling & probes
      const prefRes = controller.handleInvoke("inferenceViewerSetPrefs", {
        mode: "auto_on_stream",
        widthPx: 620,
        accentMode: "mono",
        defaultTier: 3
      })
      expect(prefRes?.["ok"]).toBe(true)
      expect(prefRes?.["inferenceViewer"]).toEqual({
        mode: "auto_on_stream",
        widthPx: 620,
        accentMode: "mono",
        defaultTier: 3
      })
      expect(viewerPrefsBroadcasts[viewerPrefsBroadcasts.length - 1]).toEqual(
        prefRes?.["inferenceViewer"]
      )

      const offRes = controller.handleInvoke("inferenceViewerSetPrefs", { mode: "off" })
      expect(offRes?.["ok"]).toBe(true)
      expect(hub.isSubscribed()).toBe(false)
      expect(hub.hasActiveTimers()).toBe(false)
      expect(probeStopCount).toBe(1)

      // Attempting to subscribe while mode === "off" remains disabled with zero work
      const blockedSub = controller.handleInvoke("inferenceViewerSetSubscribed", {
        subscribed: true,
        wantTensorProbe: true
      })
      expect(blockedSub?.["subscribed"]).toBe(false)
      expect(blockedSub?.["disabledByMode"]).toBe(true)

      const metricsAfterOff = metricsRequests
      const framesAfterOff = emittedFrames.length
      currentHits = 1500
      currentQueries = 1600
      currentItlCount = 200
      currentItlSum = 1.5
      await new Promise((r) => setTimeout(r, 150))
      expect(metricsRequests).toBe(metricsAfterOff)
      expect(emittedFrames.length).toBe(framesAfterOff)
    } finally {
      controller.dispose()
      store.close()
      await new Promise<void>((resolve) => metricsServer.close(() => resolve()))
    }
  })

  it("registers View -> Toggle 3D Inference HUD (CmdOrCtrl+Shift+I) and Pop Out 3D Inference HUD (CmdOrCtrl+Shift+Alt+I) in application menu (#14217, #14220)", async () => {
    const { Menu } = await import("electron")
    const buildSpy = vi.spyOn(Menu, "buildFromTemplate")
    let toggleInferenceCount = 0
    let popOutInferenceCount = 0
    const noop = () => {}
    try {
      installApplicationMenu({
        newChat: noop,
        newWindow: noop,
        chooseModel: noop,
        openSettings: noop,
        openBtw: noop,
        toggleSidebar: noop,
        toggleInferenceHud: () => {
          toggleInferenceCount += 1
        },
        popOutInferenceHud: () => {
          popOutInferenceCount += 1
        },
        togglePanel: noop,
        openPanelTab: noop,
        openCommandPalette: noop,
        pickFolder: noop,
        revealFolder: noop,
        exportDiagnostics: noop,
        checkForUpdates: noop,
        logout: noop
      })
      expect(buildSpy).toHaveBeenCalled()
      const template = buildSpy.mock.calls[buildSpy.mock.calls.length - 1]?.[0] as ReadonlyArray<{
        readonly label?: string
        readonly submenu?: ReadonlyArray<{
          readonly label?: string
          readonly accelerator?: string
          readonly click?: () => void
        }>
      }>
      const viewMenu = template.find((item) => item.label === "View")
      expect(viewMenu).toBeDefined()
      const hudItem = viewMenu?.submenu?.find((item) => item.label === "Toggle 3D Inference HUD")
      expect(hudItem).toBeDefined()
      expect(hudItem?.accelerator).toBe("CmdOrCtrl+Shift+I")
      hudItem?.click?.()
      expect(toggleInferenceCount).toBe(1)

      const popoutItem = viewMenu?.submenu?.find((item) => item.label === "Pop Out 3D Inference HUD")
      expect(popoutItem).toBeDefined()
      expect(popoutItem?.accelerator).toBe("CmdOrCtrl+Shift+Alt+I")
      popoutItem?.click?.()
      expect(popOutInferenceCount).toBe(1)
    } finally {
      buildSpy.mockRestore()
    }
  })

  it("parses Psionic /v1/telemetry/stream header, prefill, and step NDJSON payloads and enforces loopback-only URLs (#14219)", () => {
    expect(buildPsionicTelemetryStreamUrl("http://127.0.0.1:41234")).toBe(
      "http://127.0.0.1:41234/v1/telemetry/stream?stride=4&max_hz=20"
    )
    expect(
      buildPsionicTelemetryStreamUrl("http://127.0.0.1:41234/", { stride: 0, maxHz: 120 })
    ).toBe("http://127.0.0.1:41234/v1/telemetry/stream?stride=1&max_hz=60")
    expect(buildPsionicTelemetryStreamUrl("http://localhost:8080", { stride: 8, maxHz: 15 })).toBe(
      "http://localhost:8080/v1/telemetry/stream?stride=8&max_hz=15"
    )
    expect(buildPsionicTelemetryStreamUrl("http://[::1]:8080")).toBe(
      "http://[::1]:8080/v1/telemetry/stream?stride=4&max_hz=20"
    )

    // Strictly refuse non-loopback hosts, HTTPS, credentials, and malformed URLs
    expect(buildPsionicTelemetryStreamUrl("http://192.168.1.42:8080")).toBeNull()
    expect(buildPsionicTelemetryStreamUrl("http://10.0.0.5:8080")).toBeNull()
    expect(buildPsionicTelemetryStreamUrl("http://0.0.0.0:8080")).toBeNull()
    expect(buildPsionicTelemetryStreamUrl("http://127.0.0.2:8080")).toBeNull()
    expect(buildPsionicTelemetryStreamUrl("http://example.com:8080")).toBeNull()
    expect(buildPsionicTelemetryStreamUrl("https://127.0.0.1:8080")).toBeNull()
    expect(buildPsionicTelemetryStreamUrl("http://user:pass@127.0.0.1:8080")).toBeNull()
    expect(buildPsionicTelemetryStreamUrl("not-a-url")).toBeNull()
    expect(buildPsionicTelemetryStreamUrl("")).toBeNull()

    // Direct factory invocation refuses non-loopback baseUrl without calling fetch
    let fetchCalls = 0
    let capturedErr: unknown = null
    const factory = createPsionicTensorProbeSourceFactory({
      fetchFn: (async () => {
        fetchCalls += 1
        throw new Error("should not be called")
      }) as typeof fetch
    })
    const refusedHandle = factory({
      baseUrl: "http://192.168.1.99:8080",
      onSample: () => {},
      onError: (err) => {
        capturedErr = err
      }
    })
    expect(fetchCalls).toBe(0)
    expect(capturedErr).toBeInstanceOf(Error)
    if ("stop" in refusedHandle) refusedHandle.stop()

    // Exact inkling-serve.c "header" payload
    const headerEvent = parsePsionicTelemetryLine(
      JSON.stringify({
        schema_version: 1,
        kind: "header",
        seq: 0,
        ts_ms: 1_796_050_000_000,
        engine: "psionic-metal",
        model_id: "inkling-2-mini",
        stride: 4,
        max_hz: 20,
        memory_budget: {
          device_ram_mb: 131_072,
          os_reserve_mb: 4_096,
          weights_mb: 17_510,
          kv_cache_mb: 1_280,
          scratchpad_mb: 512,
          total_mb: 23_398,
          headroom_mb: 107_674,
          max_context_len: 32_768,
          full_slots: 8,
          swa_slots: 40
        },
        topology: {
          n_phys: 24,
          n_slot: 48,
          loop_start: 6,
          loop_end: 18,
          loop_count: 3,
          n_expert: 128,
          n_expert_used: 8,
          swa: 1024,
          is_swa: [1, 1, 1, 1, 1, 0]
        }
      })
    )
    expect(headerEvent?.kind).toBe("header")
    if (headerEvent?.kind === "header") {
      expect(headerEvent.engine).toBe("psionic-metal")
      expect(headerEvent.memoryBudget.weightsMb).toBe(17_510)
      expect(headerEvent.memoryBudget.kvCacheMb).toBe(1_280)
      expect(headerEvent.memoryBudget.scratchMb).toBe(512)
      expect(headerEvent.memoryBudget.totalMb).toBe(131_072)
      expect(headerEvent.memoryBudget.allocatedMb).toBe(23_398)
      expect(headerEvent.memoryBudget.headroomMb).toBe(107_674)
      expect(headerEvent.topology?.nSlot).toBe(48)
      expect(headerEvent.topology?.isSwa).toEqual([true, true, true, true, true, false])
    }

    // Exact inkling-serve.c "prefill" payload
    const prefillEvent = parsePsionicTelemetryLine(
      JSON.stringify({
        schema_version: 1,
        kind: "prefill",
        seq: 1,
        ts_ms: 1_796_050_000_100,
        req_seq: 7,
        chunk_start: 2048,
        chunk_len: 512,
        prefill_b: 3072,
        cached_tokens: 2048,
        elapsed_us: 42_560.4
      })
    )
    expect(prefillEvent?.kind).toBe("prefill")
    if (prefillEvent?.kind === "prefill") {
      expect(prefillEvent.prefill.reqSeq).toBe(7)
      expect(prefillEvent.prefill.prefillMs).toBeCloseTo(42.56, 2)
      expect(prefillEvent.prefill.cachedTokens).toBe(2048)
    }

    // Exact inkling-serve.c "step" payload (with unnormalized MoE weights & extra logit field)
    const stepEvent = parsePsionicTelemetryLine(
      JSON.stringify({
        schema_version: 1,
        kind: "step",
        seq: 2,
        ts_ms: 1_796_050_000_200,
        req_seq: 7,
        step_pos: 2561,
        token_id: 12844,
        token_piece: "function",
        active_channel: "tool_call",
        slot_count: 48,
        loop_count: 3,
        slot_delta_norms: [0.42, 0.85, 1.13],
        moe_sample: {
          slot: 17,
          pass: 2,
          expert_ids: [3, 14, 29, 44],
          expert_weights: [1.0, 0.5, 0.25, 0.25]
        },
        dspark_step: {
          drafted_ids: [12844, 220, 914],
          accepted_count: 2,
          draft_ms: 1.75,
          verify_ms: 4.85
        },
        logits_top_k: {
          entropy_bits: 1.12,
          candidates: [
            { token_id: 12844, piece: "function", logit: 15.2, prob: 0.72, chosen: true },
            { token_id: 9102, piece: "const", logit: 13.8, prob: 0.18, chosen: false }
          ]
        },
        kernel_us: {
          embed_us: 70,
          attn_us: 1450,
          moe_router_us: 210,
          moe_ffn_us: 2350,
          lm_head_us: 420,
          dspark_us: 500,
          total_us: 5000
        }
      })
    )
    expect(stepEvent?.kind).toBe("step")
    if (stepEvent?.kind === "step") {
      expect(stepEvent.activeChannel).toBe("tool_json")
      expect(stepEvent.sample.stepPos).toBe(2561)
      expect(stepEvent.sample.activeSlot).toBe(17)
      expect(stepEvent.sample.moeSample?.expertWeights).toEqual([0.5, 0.25, 0.125, 0.125])
      expect(stepEvent.sample.dsparkStep?.acceptedCount).toBe(2)
      expect(stepEvent.sample.logitsTopK?.candidates).toEqual([
        { tokenId: 12844, piece: "function", prob: 0.72, chosen: true },
        { tokenId: 9102, piece: "const", prob: 0.18, chosen: false }
      ])
      expect(stepEvent.sample.kernelUs.moeFfnUs).toBe(2350)
    }

    // Rejects invalid schema_version, unknown kinds, malformed JSON
    expect(parsePsionicTelemetryLine("")).toBeNull()
    expect(parsePsionicTelemetryLine("{broken")).toBeNull()
    expect(parsePsionicTelemetryLine(JSON.stringify({ schema_version: 2, kind: "header" }))).toBeNull()
    expect(parsePsionicTelemetryLine(JSON.stringify({ schema_version: 1, kind: "unknown" }))).toBeNull()
  })

  it("streams real /v1/telemetry/stream NDJSON from loopback HTTP server into InferenceTelemetryHub with partial chunks, reconnect, port switch, and clean abort (#14219)", async () => {
    const makeReadySnapshot = (port: number): LocalModelSnapshot => ({
      hardware: {
        probed: true,
        supported: true,
        verdict: "LM_HW_OK",
        reason: "ok",
        backend: "metal",
        deviceName: "Apple M5 Max",
        unifiedMemory: true,
        systemRamGB: 128,
        gpuVramTotalGB: 0,
        appleFamily: 10,
        smMajor: 0,
        smMinor: 0,
        recommendedCtx: 32768,
        recommendedVariantId: INKLING_2_MINI_IQ4_NL.id,
        freeDiskBytes: 100 * 1024 * 1024 * 1024,
        binaryAvailable: true,
        probeError: null
      },
      activeVariantId: INKLING_2_MINI_IQ4_NL.id,
      selectedVariantId: INKLING_2_MINI_IQ4_NL.id,
      contextTokens: 32768,
      effectiveContextTokens: 32768,
      reasoningEffort: "medium",
      prewarm: true,
      variants: [
        {
          id: INKLING_2_MINI_IQ4_NL.id,
          name: INKLING_2_MINI_IQ4_NL.name,
          shortLabel: INKLING_2_MINI_IQ4_NL.shortLabel,
          quantization: INKLING_2_MINI_IQ4_NL.quantization,
          fileName: INKLING_2_MINI_IQ4_NL.fileName,
          expectedBytes: INKLING_2_MINI_IQ4_NL.expectedBytes,
          minRamGB: INKLING_2_MINI_IQ4_NL.minRamGB,
          minVramGB: INKLING_2_MINI_IQ4_NL.minVramGB,
          isCustom: false,
          baseVariantId: null,
          requiresHFToken: false,
          overlayKind: null,
          state: "ready",
          installed: true,
          supportedOnHardware: true,
          hardwareReason: "ok",
          downloadedBytes: INKLING_2_MINI_IQ4_NL.expectedBytes,
          totalBytes: INKLING_2_MINI_IQ4_NL.expectedBytes,
          verifyPct: 100,
          error: null
        }
      ],
      download: {
        active: false,
        variantId: null,
        phase: "idle",
        downloadedBytes: 0,
        totalBytes: 0,
        pct: 0,
        bytesPerSec: 0,
        etaSeconds: null,
        verifyPct: 100
      },
      verifyPct: 100,
      dspark: {
        enabled: true,
        installed: true,
        active: true,
        state: "ready",
        fileName: DSPARK_MTP_COMPANION.fileName,
        expectedBytes: DSPARK_MTP_COMPANION.expectedBytes,
        downloadedBytes: DSPARK_MTP_COMPANION.expectedBytes,
        verifyPct: 100,
        sha256: DSPARK_MTP_COMPANION.sha256,
        description: DSPARK_MTP_COMPANION.description,
        error: null
      },
      server: {
        state: "ready",
        port,
        baseUrl: `http://127.0.0.1:${port}`,
        engine: "psionic-metal",
        ctx: 32768,
        modelId: INKLING_2_MINI_IQ4_NL.id,
        modelFile: INKLING_2_MINI_IQ4_NL.fileName,
        loraFile: "",
        dsparkActive: true,
        error: null
      },
      telemetry: null,
      logPath: "",
      modelsRootDir: "",
      hfTokenConfigured: false
    })

    const waitUntil = async (predicate: () => boolean, timeoutMs: number = 2500): Promise<void> => {
      const deadline = Date.now() + timeoutMs
      while (!predicate() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 15))
      }
      expect(predicate()).toBe(true)
    }

    let server1Connections = 0
    let server1ClosedCount = 0
    const server1Urls: Array<string> = []
    const server1State: { activeRes: http.ServerResponse | null } = { activeRes: null }

    const server1 = http.createServer((req, res) => {
      if (req.url === "/metrics") {
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" })
        res.end("")
        return
      }
      if (req.url?.startsWith("/v1/telemetry/stream")) {
        server1Connections += 1
        server1Urls.push(req.url)
        server1State.activeRes = res
        req.on("close", () => {
          server1ClosedCount += 1
          if (server1State.activeRes === res) server1State.activeRes = null
        })
        res.writeHead(200, {
          "content-type": "application/x-ndjson; charset=utf-8",
          "cache-control": "no-cache",
          connection: "close"
        })
        res.flushHeaders()

        const connNum = server1Connections
        const headerLine =
          JSON.stringify({
            schema_version: 1,
            kind: "header",
            seq: 0,
            ts_ms: Date.now(),
            engine: "psionic-metal",
            model_id: "inkling-2-mini",
            stride: 4,
            max_hz: 20,
            memory_budget: {
              device_ram_mb: 131_072,
              os_reserve_mb: 4_096,
              weights_mb: 18_111,
              kv_cache_mb: 1_536,
              scratchpad_mb: 448,
              total_mb: 24_191,
              headroom_mb: 106_881,
              max_context_len: 32_768,
              full_slots: 8,
              swa_slots: 40
            },
            topology: {
              n_phys: 24,
              n_slot: 48,
              loop_start: 6,
              loop_end: 18,
              loop_count: 3,
              n_expert: 128,
              n_expert_used: 8,
              swa: 1024,
              is_swa: [1, 1, 1, 1, 1, 0]
            }
          }) + "\n"

        const prefillLine =
          JSON.stringify({
            schema_version: 1,
            kind: "prefill",
            seq: connNum * 10 + 1,
            ts_ms: Date.now(),
            req_seq: connNum,
            chunk_start: 1024,
            chunk_len: 512,
            prefill_b: 3072,
            cached_tokens: 1024,
            elapsed_us: 31_250.0
          }) + "\n"

        const stepLine =
          JSON.stringify({
            schema_version: 1,
            kind: "step",
            seq: connNum * 10 + 2,
            ts_ms: Date.now(),
            req_seq: connNum,
            step_pos: connNum === 1 ? 1536 : 1600,
            token_id: connNum === 1 ? 777 : 888,
            token_piece: connNum === 1 ? "π_tok" : "reconn",
            active_channel: "text",
            slot_count: 48,
            loop_count: 3,
            slot_delta_norms: [0.35, 0.62, 0.91],
            moe_sample: {
              slot: connNum === 1 ? 14 : 21,
              pass: 1,
              expert_ids: [1, 4, 9, 16, 25, 36, 49, 64],
              expert_weights: [0.22, 0.18, 0.15, 0.13, 0.11, 0.09, 0.07, 0.05]
            },
            dspark_step: {
              drafted_ids: [777, 778, 779],
              accepted_count: 2,
              draft_ms: 1.5,
              verify_ms: 4.1
            },
            logits_top_k: {
              entropy_bits: 0.88,
              candidates: [
                {
                  token_id: connNum === 1 ? 777 : 888,
                  piece: connNum === 1 ? "π_tok" : "reconn",
                  logit: 14.5,
                  prob: 0.81,
                  chosen: true
                }
              ]
            },
            kernel_us: {
              embed_us: 60,
              attn_us: 1300,
              moe_router_us: 190,
              moe_ffn_us: 2200,
              lm_head_us: 350,
              dspark_us: 400,
              total_us: 4500
            }
          }) + "\n"

        // Deliberately split NDJSON frames across chunk & multi-byte UTF-8 boundaries
        const combined = Buffer.from(headerLine + prefillLine + stepLine, "utf8")
        const splitA = Math.floor(headerLine.length + 18)
        const splitB = Math.floor(headerLine.length + prefillLine.length + stepLine.indexOf("π") + 1)
        res.write(combined.subarray(0, splitA))
        setTimeout(() => {
          if (!res.destroyed) res.write(combined.subarray(splitA, splitB))
        }, 12)
        setTimeout(() => {
          if (!res.destroyed) res.write(combined.subarray(splitB))
        }, 24)
        return
      }
      res.writeHead(404)
      res.end()
    })

    let server2Connections = 0
    let server2ClosedCount = 0
    const server2 = http.createServer((req, res) => {
      if (req.url === "/metrics") {
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" })
        res.end("")
        return
      }
      if (req.url?.startsWith("/v1/telemetry/stream")) {
        server2Connections += 1
        req.on("close", () => {
          server2ClosedCount += 1
        })
        res.writeHead(200, {
          "content-type": "application/x-ndjson; charset=utf-8",
          "cache-control": "no-cache",
          connection: "close"
        })
        res.flushHeaders()
        res.write(
          JSON.stringify({
            schema_version: 1,
            kind: "header",
            seq: 0,
            ts_ms: Date.now(),
            engine: "psionic-metal",
            model_id: "inkling-2-mini",
            stride: 4,
            max_hz: 20,
            memory_budget: {
              device_ram_mb: 131_072,
              os_reserve_mb: 4_096,
              weights_mb: 19_222,
              kv_cache_mb: 2_048,
              scratchpad_mb: 512,
              total_mb: 25_878,
              headroom_mb: 105_194,
              max_context_len: 32_768,
              full_slots: 8,
              swa_slots: 40
            },
            topology: null
          }) + "\n"
        )
        res.write(
          JSON.stringify({
            schema_version: 1,
            kind: "step",
            seq: 1,
            ts_ms: Date.now(),
            req_seq: 9,
            step_pos: 2048,
            token_id: 999,
            token_piece: "port2",
            active_channel: "thinking",
            slot_count: 48,
            loop_count: 3,
            slot_delta_norms: [0.5, 0.7],
            moe_sample: {
              slot: 30,
              pass: 3,
              expert_ids: [2, 8],
              expert_weights: [0.6, 0.4]
            },
            dspark_step: null,
            logits_top_k: null,
            kernel_us: {
              embed_us: 50,
              attn_us: 1000,
              moe_router_us: 150,
              moe_ffn_us: 1800,
              lm_head_us: 300,
              dspark_us: 0,
              total_us: 3300
            }
          }) + "\n"
        )
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve) => server1.listen(0, "127.0.0.1", () => resolve()))
    await new Promise<void>((resolve) => server2.listen(0, "127.0.0.1", () => resolve()))
    const port1 = (server1.address() as net.AddressInfo).port
    const port2 = (server2.address() as net.AddressInfo).port

    let currentSnapshot = makeReadySnapshot(port1)
    const emittedFrames: Array<InferenceTelemetryFrame> = []

    const hub = new InferenceTelemetryHub({
      emitFrame: (frame) => emittedFrames.push(frame),
      getLocalModelSnapshot: () => currentSnapshot,
      getSelectedModel: () => LOCAL_MODEL_OPTION_ID,
      getConversationId: () => "conv-probe-live",
      minPushIntervalMs: 5,
      metricsPollIntervalMs: 5000,
      tensorProbeSourceFactory: createPsionicTensorProbeSourceFactory({
        initialReconnectDelayMs: 40,
        maxReconnectDelayMs: 120
      })
    })

    try {
      // 1. Unsubscribed: must NOT connect to /v1/telemetry/stream
      hub.ingestLocalModelSnapshot(currentSnapshot)
      await new Promise((r) => setTimeout(r, 80))
      expect(server1Connections).toBe(0)
      expect(emittedFrames).toHaveLength(0)
      expect(hub.hasActiveTensorProbe()).toBe(false)

      // 2. Subscribe with wantTensorProbe: true -> connects, ingests header + split prefill + split step
      hub.setSubscribed({ subscribed: true, wantTensorProbe: true })
      await waitUntil(() => {
        const last = emittedFrames[emittedFrames.length - 1]
        return last?.provenance === "live_tensor_probe" && last.tensorProbe?.stepPos === 1536
      })

      expect(server1Connections).toBe(1)
      expect(server1Urls[0]).toBe("/v1/telemetry/stream?stride=4&max_hz=20")
      const frame1 = emittedFrames[emittedFrames.length - 1]!
      expect(frame1.provenance).toBe("live_tensor_probe")
      expect(frame1.hardware.weightsMb).toBe(18_111)
      expect(frame1.hardware.kvCacheMb).toBe(1_536)
      expect(frame1.hardware.scratchMb).toBe(448)
      expect(frame1.hardware.totalMb).toBe(131_072)
      expect(frame1.hardware.headroomMb).toBe(106_881)
      expect(frame1.runtime.prefillMs).toBeCloseTo(31.25, 2)
      expect(frame1.runtime.cachedTokens).toBe(1024)
      expect(frame1.tensorProbe?.tokenPiece).toBe("π_tok")
      expect(frame1.tensorProbe?.activeSlot).toBe(14)
      expect(frame1.pipeline.stageLatencyMs.gpuStepMs).toBeCloseTo(4.5, 2)

      // 3. Transient server EOF -> drops back to live_runtime_telemetry then reconnects automatically
      server1State.activeRes?.end()
      await waitUntil(() => server1Connections >= 2)
      await waitUntil(() => {
        const last = emittedFrames[emittedFrames.length - 1]
        return last?.provenance === "live_tensor_probe" && last.tensorProbe?.stepPos === 1600
      })
      const frameReconn = emittedFrames[emittedFrames.length - 1]!
      expect(frameReconn.tensorProbe?.tokenPiece).toBe("reconn")
      expect(frameReconn.tensorProbe?.activeSlot).toBe(21)

      // 4. Supervisor restarts Psionic on a new port -> aborts server 1 and connects to server 2
      const closedBeforeSwitch = server1ClosedCount
      currentSnapshot = makeReadySnapshot(port2)
      hub.ingestLocalModelSnapshot(currentSnapshot)
      await waitUntil(() => {
        const last = emittedFrames[emittedFrames.length - 1]
        return (
          last?.provenance === "live_tensor_probe" &&
          last.tensorProbe?.stepPos === 2048 &&
          last.hardware.weightsMb === 19_222
        )
      })
      await waitUntil(() => server1ClosedCount > closedBeforeSwitch)
      const framePort2 = emittedFrames[emittedFrames.length - 1]!
      expect(server2Connections).toBe(1)
      expect(framePort2.hardware.weightsMb).toBe(19_222)
      expect(framePort2.hardware.kvCacheMb).toBe(2_048)
      expect(framePort2.hardware.scratchMb).toBe(512)
      expect(framePort2.hardware.headroomMb).toBe(105_194)
      expect(framePort2.tensorProbe?.tokenPiece).toBe("port2")
      expect(framePort2.runtime.activeChannel).toBe("thinking")

      // 5. Unsubscribe -> immediately aborts stream with zero leaked connections or reconnect timers
      hub.setSubscribed({ subscribed: false })
      expect(hub.hasActiveTensorProbe()).toBe(false)
      expect(hub.hasActiveTimers()).toBe(false)
      await waitUntil(() => server2ClosedCount >= 1)

      const s1AfterUnsub = server1Connections
      const s2AfterUnsub = server2Connections
      const framesAfterUnsub = emittedFrames.length
      await new Promise((r) => setTimeout(r, 150))
      expect(server1Connections).toBe(s1AfterUnsub)
      expect(server2Connections).toBe(s2AfterUnsub)
      expect(emittedFrames.length).toBe(framesAfterUnsub)
    } finally {
      hub.dispose()
      server1.closeAllConnections?.()
      server2.closeAllConnections?.()
      await Promise.all([
        new Promise<void>((resolve) => server1.close(() => resolve())),
        new Promise<void>((resolve) => server2.close(() => resolve()))
      ])
    }
  })

  it("rejects stale local or main-worktree coax binaries and picks the provenance-verified release cache entry", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-coax-prov-"))
    try {
      const repoRoot = path.join(tmp, "wt")
      const mainRoot = path.join(tmp, "main")
      const homeDir = path.join(tmp, "home")
      const fp = "deadbeef0123456789"
      const staleDir = path.join(repoRoot, "coax", "bin")
      const staleMainDir = path.join(mainRoot, "coax", "bin")
      const goodCacheDir = path.join(homeDir, ".cache", "coax-release", fp)

      for (const d of [staleDir, staleMainDir, goodCacheDir]) {
        fs.mkdirSync(d, { recursive: true })
        fs.writeFileSync(path.join(d, "coax"), "#!/bin/sh\n", { mode: 0o755 })
        fs.writeFileSync(path.join(d, "provenance-check"), "#!/bin/sh\n", { mode: 0o755 })
        fs.writeFileSync(path.join(d, "provenance.record"), "coax-provenance-v1\n")
      }
      const provScript = path.join(repoRoot, "coax", "provenance.sh")
      fs.writeFileSync(provScript, "#!/bin/sh\n", { mode: 0o755 })

      const goodBin = path.join(goodCacheDir, "coax")
      const mockExec = ((cmd: string, args?: ReadonlyArray<string>) => {
        if (cmd === "bash" && args?.[0] === provScript) {
          if (args[1] === "fingerprint") return `${fp}\n`
          if (args[1] === "verify") {
            if (args[3] === goodBin) return ""
            throw new Error("stale compiler provenance mismatch")
          }
        }
        if (cmd === "git") return `worktree ${mainRoot}\n`
        throw new Error(`unexpected command: ${cmd}`)
      }) as unknown as typeof execFileSync

      const resolved = findCoaxBinary(repoRoot, {}, { homeDir, execFileSyncFn: mockExec })
      expect(resolved).toBe(goodBin)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("manages detached pop-out HUD lifecycle, 50 dock/pop-out soak cycles with 0 leaked subscribers, sanitized .oa-trace.json export, and diagnostics trace bundling (#14220)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-14220-popout-"))
    const dbPath = path.join(tmp, "desktop.db")
    const store = createDesktopStore(dbPath)
    let currentPrefs = store.getPrefs()
    let now = 1_796_050_500_000
    const mainEmitted: Array<InferenceTelemetryFrame> = []
    const popoutEvents: Array<{ readonly poppedOut: boolean; readonly redock: boolean }> = []
    const popoutMessages: Array<{ readonly channel: string; readonly payload: unknown }> = []

    const createFakePopoutWindow = (): InferenceHudPopoutWindowLike => {
      let destroyed = false
      const closedListeners: Array<() => void> = []
      return {
        isDestroyed: () => destroyed,
        show: () => {},
        focus: () => {},
        close: () => {
          if (destroyed) return
          destroyed = true
          for (const listener of closedListeners.splice(0, closedListeners.length)) {
            listener()
          }
        },
        send: (channel, payload) => {
          if (!destroyed) {
            popoutMessages.push({ channel, payload })
          }
        },
        onClosed: (listener) => {
          closedListeners.push(listener)
        }
      }
    }

    let controllerRef: ReturnType<typeof createInferenceViewerController> | null = null
    const hub = new InferenceTelemetryHub({
      emitFrame: (frame) => {
        mainEmitted.push(frame)
        controllerRef?.popout?.sendTelemetry(OA_IPC.INFERENCE_TELEMETRY, frame)
      },
      getSelectedModel: () => currentPrefs.selectedModel,
      getConversationId: () => "conv-secret-sk-abcdef123456",
      minPushIntervalMs: 1,
      ringCapacity: 600,
      nowMs: () => now
    })

    const controller = createInferenceViewerController({
      hub,
      getPrefs: () => currentPrefs,
      savePrefs: (patch) => {
        currentPrefs = store.savePrefs(patch)
        return currentPrefs
      },
      createPopoutWindow: createFakePopoutWindow,
      broadcastPopoutState: (ev) => {
        popoutEvents.push(ev)
      },
      getAppVersion: () => "1.4.0"
    })
    controllerRef = controller

    try {
      // 0. Standalone InferenceHudWindowManager sanity
      const standaloneEvents: Array<{ readonly poppedOut: boolean; readonly redock: boolean }> = []
      const standaloneMgr = new InferenceHudWindowManager({
        createWindow: createFakePopoutWindow,
        onPopoutStateChanged: (ev) => standaloneEvents.push(ev)
      })
      expect(standaloneMgr.isPoppedOut()).toBe(false)
      standaloneMgr.openPopout()
      expect(standaloneMgr.isPoppedOut()).toBe(true)
      expect(standaloneMgr.sendTelemetry(OA_IPC.INFERENCE_TELEMETRY, { ping: 1 })).toBe(true)
      standaloneMgr.closePopout({ redock: true })
      expect(standaloneMgr.isPoppedOut()).toBe(false)
      expect(standaloneEvents).toEqual([
        { poppedOut: true, redock: false },
        { poppedOut: false, redock: true }
      ])
      standaloneMgr.dispose()

      // 1. Empty hub -> diagnostics bundle MUST omit inferenceTracePath and NOT write inference-trace.oa-trace.json
      const emptyDiagPath = path.join(tmp, "empty-diag", "diagnostics.json")
      fs.mkdirSync(path.dirname(emptyDiagPath), { recursive: true })
      const emptySidecar = buildDiagnosticsInferenceTraceSidecar(hub, "1.4.0", currentPrefs.selectedModel)
      expect(emptySidecar).toBeNull()
      const emptyDiagRes = await exportDiagnosticsBundle(null, () => ({ test: true }), {
        outputPath: emptyDiagPath,
        inferenceTrace: emptySidecar,
        reveal: false
      })
      expect(emptyDiagRes.ok).toBe(true)
      expect(emptyDiagRes.inferenceTracePath).toBeUndefined()
      expect(fs.existsSync(path.join(path.dirname(emptyDiagPath), "inference-trace.oa-trace.json"))).toBe(false)

      // 2. Docked subscribe -> pop out -> single active canvas invariant -> telemetry flows to pop-out
      controller.handleInvoke("inferenceViewerSetSubscribed", {
        subscribed: true,
        wantTensorProbe: true,
        owner: "docked"
      })
      expect(controller.getActiveSubscriberCount()).toBe(1)
      expect(hub.isSubscribed()).toBe(true)

      const popRes = controller.handleInvoke("inferenceViewerSetPopout", { poppedOut: true })
      expect(popRes?.["ok"]).toBe(true)
      expect(popRes?.["poppedOut"]).toBe(true)
      expect(controller.isPoppedOut()).toBe(true)
      // Docked owner was immediately released when popout took over -> still strictly 1 owner
      expect(controller.getActiveSubscriberCount()).toBe(1)
      expect(popoutEvents[popoutEvents.length - 1]).toEqual({ poppedOut: true, redock: false })

      // Emit frames containing secret patterns into hub -> popout window receives them
      now += 10
      hub.ingestStreamTick({
        phase: "streaming",
        activeChannel: "text",
        instantTokPerSec: 152.5,
        lastItlMs: 6.5,
        completionTokensSoFar: 25,
        reasoningTokensSoFar: 8,
        prefillMs: 110,
        lastTokenPreview: "sk-secret123456",
        dsparkActive: true,
        atMs: now
      })
      expect(popoutMessages.some((m) => m.channel === OA_IPC.INFERENCE_TELEMETRY)).toBe(true)
      expect(hub.getReplaySnapshot().length).toBeGreaterThanOrEqual(2)

      // 3. inferenceViewerExportTrace writes strictly sanitized <= 2 MB .oa-trace.json
      const traceOutPath = path.join(tmp, "exported", "session.oa-trace.json")
      const exportRes = await controller.handleInvokeAsync("inferenceViewerExportTrace", {
        outputPath: traceOutPath
      })
      expect(exportRes?.["ok"]).toBe(true)
      expect(exportRes?.["path"]).toBe(traceOutPath)
      expect(Number(exportRes?.["frameCount"])).toBeGreaterThanOrEqual(2)
      expect(Number(exportRes?.["bytes"])).toBeLessThanOrEqual(INFERENCE_TRACE_MAX_BYTES)

      const traceRaw = fs.readFileSync(traceOutPath, "utf8")
      expect(traceRaw).not.toContain("sk-secret")
      expect(traceRaw).not.toContain("sk-abcdef")
      const decodedTrace = decodeInferenceTraceCaptureSync(JSON.parse(traceRaw))
      expect(decodedTrace.schemaVersion).toBe(1)
      expect(decodedTrace.appVersion).toBe("1.4.0")
      expect(decodedTrace.frames.length).toBe(Number(exportRes?.["frameCount"]))

      // 4. Diagnostics bundle automatically writes sanitized inference-trace.oa-trace.json when hub has frames
      const activeDiagPath = path.join(tmp, "active-diag", "diagnostics.json")
      fs.mkdirSync(path.dirname(activeDiagPath), { recursive: true })
      const activeSidecar = buildDiagnosticsInferenceTraceSidecar(hub, "1.4.0", currentPrefs.selectedModel)
      expect(activeSidecar).not.toBeNull()
      const activeDiagRes = await exportDiagnosticsBundle(null, () => ({ active: true }), {
        outputPath: activeDiagPath,
        inferenceTrace: activeSidecar,
        reveal: false
      })
      expect(activeDiagRes.ok).toBe(true)
      expect(activeDiagRes.inferenceTracePath).toBe(
        path.join(path.dirname(activeDiagPath), "inference-trace.oa-trace.json")
      )
      expect(activeDiagRes.inferenceTraceFrames).toBe(decodedTrace.frames.length)
      const sidecarRaw = fs.readFileSync(activeDiagRes.inferenceTracePath!, "utf8")
      expect(sidecarRaw).not.toContain("sk-secret")
      expect(decodeInferenceTraceCaptureSync(JSON.parse(sidecarRaw)).frames.length).toBe(
        decodedTrace.frames.length
      )

      // 5. 50 dock/pop-out soak cycles -> closing without redock drops active subscribers to 0!
      for (let cycle = 0; cycle < 50; cycle += 1) {
        // Re-dock
        controller.handleInvoke("inferenceViewerSetPopout", { poppedOut: false, redock: true })
        expect(controller.isPoppedOut()).toBe(false)
        controller.handleInvoke("inferenceViewerSetSubscribed", {
          subscribed: true,
          wantTensorProbe: true,
          owner: "docked"
        })
        expect(controller.getActiveSubscriberCount()).toBe(1)

        // Pop out again
        controller.handleInvoke("inferenceViewerSetPopout", { poppedOut: true })
        expect(controller.isPoppedOut()).toBe(true)
        // Docked unmount reports subscribed:false for owner:"docked" — must NOT cancel popout!
        controller.handleInvoke("inferenceViewerSetSubscribed", {
          subscribed: false,
          wantTensorProbe: false,
          owner: "docked"
        })
        expect(controller.getActiveSubscriberCount()).toBe(1)
        expect(hub.isSubscribed()).toBe(true)
      }

      // Close pop-out without redocking -> 0 subscribers, 0 timers!
      controller.handleInvoke("inferenceViewerSetPopout", { poppedOut: false, redock: false })
      expect(controller.isPoppedOut()).toBe(false)
      expect(controller.getActiveSubscriberCount()).toBe(0)
      expect(hub.isSubscribed()).toBe(false)
      expect(hub.hasActiveTimers()).toBe(false)
    } finally {
      controller.dispose()
      store.close()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("rejects untrusted IPC senderFrames on GET_INITIAL_STATE, IDE_INVOKE, and MESSAGE (#14228 H1)", async () => {
    const prevRendererUrl = process.env["ELECTRON_RENDERER_URL"]
    const mutableApp = app as unknown as { isPackaged: boolean }
    const prevPackaged = mutableApp.isPackaged
    delete process.env["ELECTRON_RENDERER_URL"]
    mutableApp.isPackaged = true

    try {
      const getInitialState = vi.fn(() => ({
        os: "macos" as const,
        cwd: "/tmp",
        recentCwds: ["/tmp"],
        version: "1.0.0",
        channel: "prod"
      }))
      const handleIdeInvoke = vi.fn(async () => ({ ok: true, value: 42 }))
      const handleMessage = vi.fn()
      const rejected: Array<{ channel: string; url: string | null | undefined }> = []

      const handlers = createTrustedIpcHandlers({
        getInitialState,
        handleIdeInvoke,
        handleMessage,
        onUntrustedSender: (channel, url) => rejected.push({ channel, url })
      })

      const untrustedEvents = [
        { senderFrame: { url: "https://evil.example/index.html" } },
        { senderFrame: { url: "openagents://evil/index.html" } },
        { senderFrame: { url: "file:///etc/passwd" } },
        { senderFrame: { url: "about:blank" } },
        { senderFrame: { url: "blob:openagents://app/123" } },
        { senderFrame: null },
        {}
      ]

      for (const ev of untrustedEvents) {
        expect(() => handlers.getInitialState(ev)).toThrow("Untrusted sender.")
        expect(await handlers.ideInvoke(ev, { method: "ideReadFile", params: { relPath: "a" } })).toEqual({
          ok: false,
          error: "Untrusted sender."
        })
        handlers.message(ev, { method: "setCwd", path: "/" })
      }

      expect(getInitialState).not.toHaveBeenCalled()
      expect(handleIdeInvoke).not.toHaveBeenCalled()
      expect(handleMessage).not.toHaveBeenCalled()
      expect(rejected.length).toBe(untrustedEvents.length * 3)

      const trustedEvent = { senderFrame: { url: "openagents://app/index.html" } }
      expect(handlers.getInitialState(trustedEvent).version).toBe("1.0.0")
      expect(await handlers.ideInvoke(trustedEvent, { method: "ideLogs" })).toEqual({
        ok: true,
        value: 42
      })
      handlers.message(trustedEvent, { method: "getCwd" })

      expect(getInitialState).toHaveBeenCalledTimes(1)
      expect(handleIdeInvoke).toHaveBeenCalledTimes(1)
      expect(handleMessage).toHaveBeenCalledTimes(1)
    } finally {
      mutableApp.isPackaged = prevPackaged
      if (prevRendererUrl === undefined) delete process.env["ELECTRON_RENDERER_URL"]
      else process.env["ELECTRON_RENDERER_URL"] = prevRendererUrl
    }
  })

  it("ignores ELECTRON_RENDERER_URL in packaged builds and enforces CSP headers (#14228 M8)", () => {
    const prevRendererUrl = process.env["ELECTRON_RENDERER_URL"]
    const mutableApp = app as unknown as { isPackaged: boolean }
    const prevPackaged = mutableApp.isPackaged
    const onHeadersReceived = session.defaultSession.webRequest.onHeadersReceived as unknown as ReturnType<
      typeof vi.fn
    >
    onHeadersReceived.mockClear()
    resetDesktopCspHeadersForTests()

    try {
      process.env["ELECTRON_RENDERER_URL"] = "https://evil.example"

      // Unpackaged dev build honors ELECTRON_RENDERER_URL and skips packaged CSP hook
      mutableApp.isPackaged = false
      expect(getDevRendererUrl()).toBe("https://evil.example")
      expect(isRendererUrl("https://evil.example/index.html")).toBe(true)
      const devWin = { loadURL: vi.fn() } as unknown as BrowserWindow
      loadRendererWindow(devWin, "index.html")
      expect(devWin.loadURL).toHaveBeenCalledWith("https://evil.example/index.html")
      installDesktopCspHeaders()
      expect(onHeadersReceived).not.toHaveBeenCalled()

      // Packaged build MUST ignore ELECTRON_RENDERER_URL across scheme, sender validation, loadURL, and CSP
      resetDesktopCspHeadersForTests()
      mutableApp.isPackaged = true
      expect(getDevRendererUrl()).toBeUndefined()
      expect(isRendererUrl("https://evil.example/index.html")).toBe(false)
      expect(isTrustedIpcSender({ senderFrame: { url: "https://evil.example/index.html" } })).toBe(
        false
      )
      expect(isRendererUrl("openagents://app/index.html")).toBe(true)

      const prodWin = { loadURL: vi.fn() } as unknown as BrowserWindow
      loadRendererWindow(prodWin, "index.html")
      expect(prodWin.loadURL).toHaveBeenCalledWith("openagents://app/index.html")

      installDesktopCspHeaders()
      expect(onHeadersReceived).toHaveBeenCalledTimes(1)
      const [filter, listener] = onHeadersReceived.mock.calls[0]!
      expect(filter).toEqual({ urls: ["openagents://app/*"] })
      let capturedHeaders: Record<string, string | Array<string>> | undefined
      listener({ responseHeaders: {} }, (res: { responseHeaders: Record<string, string | Array<string>> }) => {
        capturedHeaders = res.responseHeaders
      })
      expect(capturedHeaders?.["Content-Security-Policy"]).toEqual([
        buildDesktopRendererCsp({ forMeta: false })
      ])
      expect(capturedHeaders?.["X-Content-Type-Options"]).toEqual(["nosniff"])
    } finally {
      resetDesktopCspHeadersForTests()
      mutableApp.isPackaged = prevPackaged
      if (prevRendererUrl === undefined) delete process.env["ELECTRON_RENDERER_URL"]
      else process.env["ELECTRON_RENDERER_URL"] = prevRendererUrl
    }
  })

  it("allows recent/trusted cwds seamlessly and requires confirmation before re-rooting setCwd to arbitrary paths (#14228 H2)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-setcwd-guard-"))
    const dirActive = fs.realpathSync(fs.mkdirSync(path.join(tmp, "active"), { recursive: true })!)
    const dirRecent = fs.realpathSync(fs.mkdirSync(path.join(tmp, "recent"), { recursive: true })!)
    const dirApproved = fs.realpathSync(
      fs.mkdirSync(path.join(tmp, "new-approved"), { recursive: true })!
    )
    const dirDenied = fs.realpathSync(
      fs.mkdirSync(path.join(tmp, "new-denied"), { recursive: true })!
    )
    const symlinkToDenied = path.join(tmp, "innocent-link")
    fs.symlinkSync(dirDenied, symlinkToDenied)

    try {
      let activeCwd = dirActive
      let recentCwds: ReadonlyArray<string> = [dirActive, dirRecent]
      const trustedCwds = new Set<string>([dirActive, dirRecent])
      const applied: Array<string> = []
      const rejected: Array<{ path: string; reason: string }> = []
      let confirmDecision = false
      const confirmPrompts: Array<string> = []

      const switcher = createWorkingDirectorySwitcher({
        getActiveCwd: () => activeCwd,
        getRecentCwds: () => recentCwds,
        trustedCwds,
        confirmNewDirectory: async (canonicalPath) => {
          confirmPrompts.push(canonicalPath)
          return confirmDecision
        },
        applyDirectory: (canonicalPath) => {
          activeCwd = canonicalPath
          recentCwds = [canonicalPath, ...recentCwds.filter((p) => p !== canonicalPath)]
          applied.push(canonicalPath)
          return true
        },
        onRejected: (p, reason) => rejected.push({ path: p, reason })
      })

      // 1. Existing recent workspace switches seamlessly with zero prompts
      const recentRes = await switcher.requestSwitch(dirRecent)
      expect(recentRes).toEqual({ ok: true, prompted: false, cwd: dirRecent })
      expect(confirmPrompts).toEqual([])
      expect(activeCwd).toBe(dirRecent)

      // 2. Arbitrary new path (even disguised behind a symlink) prompts with canonical path and cancels safely
      confirmDecision = false
      const deniedRes = await switcher.requestSwitch(symlinkToDenied)
      expect(deniedRes).toEqual({ ok: false, reason: "canceled" })
      expect(confirmPrompts).toEqual([dirDenied])
      expect(activeCwd).toBe(dirRecent)
      expect(rejected).toContainEqual({ path: dirDenied, reason: "canceled" })

      // 3. Confirmation dialog defaults to Cancel and displays the exact canonical path
      const dialogOpts = buildWorkingDirectoryConfirmDialogOptions(dirDenied)
      expect(dialogOpts.defaultId).toBe(0)
      expect(dialogOpts.cancelId).toBe(0)
      expect(dialogOpts.buttons?.[0]).toBe("Cancel")
      expect(dialogOpts.detail).toContain(dirDenied)

      // 4. Nonexistent directory is rejected without prompting
      const missingRes = await switcher.requestSwitch(path.join(tmp, "does-not-exist"))
      expect(missingRes).toEqual({ ok: false, reason: "invalid" })
      expect(confirmPrompts.length).toBe(1)

      // 5. User approving an arbitrary new path switches and remembers it as trusted
      confirmDecision = true
      const approvedRes = await switcher.requestSwitch(dirApproved)
      expect(approvedRes).toEqual({ ok: true, prompted: true, cwd: dirApproved })
      expect(confirmPrompts).toEqual([dirDenied, dirApproved])
      expect(activeCwd).toBe(dirApproved)

      // 6. Switching back to already-approved path does not prompt again even if evicted from recentCwds
      recentCwds = [dirActive]
      const reApprovedRes = await switcher.requestSwitch(dirApproved)
      expect(reApprovedRes).toEqual({ ok: true, prompted: false, cwd: dirApproved })
      expect(confirmPrompts.length).toBe(2)

      // 7. Concurrent re-root request while a confirmation dialog is open is rejected as busy
      let resolveGate: ((ok: boolean) => void) | null = null
      const dirOtherA = fs.realpathSync(fs.mkdirSync(path.join(tmp, "other-a"), { recursive: true })!)
      const dirOtherB = fs.realpathSync(fs.mkdirSync(path.join(tmp, "other-b"), { recursive: true })!)
      const gatedSwitcher = createWorkingDirectorySwitcher({
        getActiveCwd: () => dirActive,
        getRecentCwds: () => [dirActive],
        trustedCwds: new Set([dirActive]),
        confirmNewDirectory: () =>
          new Promise<boolean>((resolve) => {
            resolveGate = resolve
          }),
        applyDirectory: () => true
      })
      const firstPromise = gatedSwitcher.requestSwitch(dirOtherA)
      const secondRes = await gatedSwitcher.requestSwitch(dirOtherB)
      expect(secondRes).toEqual({ ok: false, reason: "busy" })
      resolveGate!(false)
      expect(await firstPromise).toEqual({ ok: false, reason: "canceled" })
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("refreshes expiring or 401-rejected access tokens with single-flight coalescing and propagates updates (#14236)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-auth-refresh-"))
    const authFile = path.join(tmp, "desktop-auth.json")
    try {
      const origin = "https://openagents.com"
      let now = 1_800_000_000_000
      const seedSession: BareAuthSession = {
        origin,
        accountId: "wos_user_test_refresh",
        email: "dev@example.test",
        label: "dev@example.test",
        accessToken: "oa_at_initial",
        refreshToken: "oa_rt_initial",
        expiresAtMs: now + 3_600_000
      }
      fs.writeFileSync(authFile, JSON.stringify(seedSession), "utf8")

      let refreshCalls = 0
      let releaseRefresh: (() => void) | null = null
      let nextRefreshResponse: { status: number; body: Record<string, unknown> } = {
        status: 200,
        body: {
          ok: true,
          account: seedSession.accountId,
          access_token: "oa_at_refreshed_1",
          refresh_token: "oa_rt_refreshed_1",
          expires_in: 3600
        }
      }
      let throwOffline = false

      const fetchStub: typeof fetch = async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        if (url.endsWith("/api/auth/refresh")) {
          refreshCalls += 1
          if (throwOffline) {
            throw new Error("network down")
          }
          if (releaseRefresh) {
            await new Promise<void>((resolve) => {
              const prev = releaseRefresh
              releaseRefresh = () => {
                prev?.()
                resolve()
              }
            })
          }
          return new Response(JSON.stringify(nextRefreshResponse.body), {
            status: nextRefreshResponse.status,
            headers: { "content-type": "application/json" }
          })
        }
        return new Response(JSON.stringify({ ok: false }), { status: 404 })
      }

      const observedTokens: Array<string | null> = []
      const manager = new BareAuthManager({
        apiOrigin: origin,
        authFilePath: authFile,
        fetchImpl: fetchStub,
        nowMs: () => now,
        onSessionChange: (s) => {
          observedTokens.push(s?.accessToken ?? null)
        }
      })

      // 1. Healthy token returns cached header without calling /api/auth/refresh
      expect(await manager.getFreshAuthHeader({ force: false })).toBe("Bearer oa_at_initial")
      expect(refreshCalls).toBe(0)

      // 2. Near-expiry proactive refresh (<= 90s remaining) updates session and notifies listeners
      now += 3_550_000
      expect(await manager.getFreshAuthHeader({ force: false })).toBe("Bearer oa_at_refreshed_1")
      expect(refreshCalls).toBe(1)
      expect(observedTokens).toEqual(["oa_at_refreshed_1"])
      expect(manager.currentSession?.accessToken).toBe("oa_at_refreshed_1")
      expect(manager.currentSession?.refreshToken).toBe("oa_rt_refreshed_1")

      // 3. Concurrent forced refreshes coalesce into a single POST /api/auth/refresh
      nextRefreshResponse = {
        status: 200,
        body: {
          ok: true,
          account: seedSession.accountId,
          access_token: "oa_at_refreshed_2",
          refresh_token: "oa_rt_refreshed_2",
          expires_in: 3600
        }
      }
      let unblock!: () => void
      const gate = new Promise<void>((resolve) => {
        unblock = resolve
      })
      releaseRefresh = () => undefined
      const gatedFetchManager = new BareAuthManager({
        apiOrigin: origin,
        authFilePath: authFile,
        nowMs: () => now,
        fetchImpl: async () => {
          refreshCalls += 1
          await gate
          return new Response(JSON.stringify(nextRefreshResponse.body), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
      })
      const p1 = gatedFetchManager.getFreshAuthHeader({ force: true })
      const p2 = gatedFetchManager.getFreshAuthHeader({ force: true })
      unblock()
      const [h1, h2] = await Promise.all([p1, p2])
      expect(h1).toBe("Bearer oa_at_refreshed_2")
      expect(h2).toBe("Bearer oa_at_refreshed_2")
      expect(refreshCalls).toBe(2)

      // 4. Logout / clearSession during an in-flight refresh does not resurrect the cleared session
      let unblockLogoutRace!: () => void
      const logoutGate = new Promise<void>((resolve) => {
        unblockLogoutRace = resolve
      })
      const raceTokens: Array<string | null> = []
      const raceManager = new BareAuthManager({
        apiOrigin: origin,
        authFilePath: authFile,
        nowMs: () => now,
        onSessionChange: (s) => {
          raceTokens.push(s?.accessToken ?? null)
        },
        fetchImpl: async () => {
          await logoutGate
          return new Response(
            JSON.stringify({
              ok: true,
              account: seedSession.accountId,
              access_token: "oa_at_stale_ghost",
              refresh_token: "oa_rt_stale_ghost",
              expires_in: 3600
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
      })
      const inflight = raceManager.getFreshAuthHeader({ force: true })
      raceManager.clearSession()
      unblockLogoutRace()
      expect(await inflight).toBeNull()
      expect(raceManager.currentSession).toBeNull()
      expect(raceTokens).toEqual([null])

      // 5. Offline proactive refresh before true expiry falls back to existing token; forced 401 returns null
      fs.writeFileSync(
        authFile,
        JSON.stringify({
          ...seedSession,
          accessToken: "oa_at_offline_valid",
          expiresAtMs: now + 30_000
        }),
        "utf8"
      )
      throwOffline = true
      releaseRefresh = null
      const offlineManager = new BareAuthManager({
        apiOrigin: origin,
        authFilePath: authFile,
        fetchImpl: fetchStub,
        nowMs: () => now
      })
      expect(await offlineManager.getFreshAuthHeader({ force: false })).toBe("Bearer oa_at_offline_valid")
      expect(await offlineManager.getFreshAuthHeader({ force: true })).toBeNull()

      // 6. Verify desktop.ts wires refreshAuthHeader and onSessionChange to OpenAgentsEngine
      const desktopSrc = fs.readFileSync(path.join(import.meta.dirname, "desktop.ts"), "utf8")
      expect(desktopSrc).toContain("refreshAuthHeader: ({ force }) => authManager.getFreshAuthHeader({ force })")
      expect(desktopSrc).toContain("authManager.onSessionChange((session) => {")
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("persists localOnlyMode in DesktopPrefs across SQLite store reopen", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-local-only-pref-"))
    try {
      const dbPath = path.join(tmp, "desktop.sqlite")
      const store1 = createDesktopStore(dbPath)
      expect(store1.getPrefs().localOnlyMode).toBe(false)

      const updated = store1.savePrefs({ localOnlyMode: true })
      expect(updated.localOnlyMode).toBe(true)
      store1.close()

      const store2 = createDesktopStore(dbPath)
      expect(store2.getPrefs().localOnlyMode).toBe(true)

      const cleared = store2.savePrefs({ localOnlyMode: false })
      expect(cleared.localOnlyMode).toBe(false)
      store2.close()

      const store3 = createDesktopStore(dbPath)
      expect(store3.getPrefs().localOnlyMode).toBe(false)
      store3.close()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("excludes top-layer popovers, dropdown options, and modal blockers from Electron window drag regions", () => {
    const electronCssPath = path.resolve(__dirname, "../renderer/electron.css")
    const electronCss = fs.readFileSync(electronCssPath, "utf8")
    const noDragBlockIdx = electronCss.indexOf("-webkit-app-region: no-drag")
    expect(noDragBlockIdx).toBeGreaterThan(-1)
    const noDragSection = electronCss.slice(electronCss.indexOf("html[data-desktop-host=\"electron\"] button"), noDragBlockIdx)
    for (const selector of [
      "[popover]",
      "[popover] *",
      ".oa-positioner",
      ".oa-positioner *",
      "[data-select-blocker]",
      "[data-menu-blocker]",
      "[data-dialog-blocker]",
      "[data-combobox-blocker]",
      '[role="option"]',
      '[role="listbox"]',
      '[role="menuitem"]'
    ]) {
      expect(noDragSection).toContain(selector)
    }

    const componentsCssPath = path.resolve(__dirname, "../../../../web/src/styles/components.css")
    const componentsCss = fs.readFileSync(componentsCssPath, "utf8")
    expect(componentsCss).toContain(".oa-positioner")
    expect(componentsCss).toContain("-webkit-app-region: no-drag")
  })

  it("wires psionic/ergo-1.1t into Desktop models, bypasses cloud auth without triggering Inkling local prewarm, persists ergoEndpointUrl, and probes live /health", async () => {
    expect(isErgoModelSelection(ERGO_MODEL_OPTION_ID)).toBe(true)
    expect(isLocalModelSelection(ERGO_MODEL_OPTION_ID)).toBe(false)
    expect(shouldBypassCloudAuthForSubmit(ERGO_MODEL_OPTION_ID)).toBe(true)

    const server = http.createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            ok: true,
            model: "ergo-1.1t",
            backend: "psionic-cuda-tp16-dspark",
            gpus: 16,
            spec_k: 7,
            max_ctx: 32768
          })
        )
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address() as net.AddressInfo
    const endpointUrl = `http://127.0.0.1:${addr.port}/v1`

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-ergo-"))
    try {
      const status = await probeErgoEndpoint(endpointUrl)
      expect(status.configured).toBe(true)
      expect(status.reachable).toBe(true)
      expect(status.model).toBe("ergo-1.1t")
      expect(status.backend).toBe("psionic-cuda-tp16-dspark")
      expect(status.gpus).toBe(16)
      expect(status.specK).toBe(7)
      expect(status.maxCtx).toBe(32768)

      const models = buildDesktopModelsList(null, status)
      const ergoOpt = models.find((m) => m.id === ERGO_MODEL_OPTION_ID)
      expect(ergoOpt).toBeDefined()
      expect(ergoOpt?.ready).toBe(true)
      expect(ergoOpt?.contextLimit).toBe(32768)

      const dbPath = path.join(tmp, "desktop.sqlite")
      const store1 = createDesktopStore(dbPath)
      expect(store1.getPrefs().ergoEndpointUrl).toBe("")
      store1.savePrefs({ ergoEndpointUrl: endpointUrl, selectedModel: ERGO_MODEL_OPTION_ID })
      store1.close()

      const store2 = createDesktopStore(dbPath)
      expect(store2.getPrefs().ergoEndpointUrl).toBe(endpointUrl)
      expect(store2.getPrefs().selectedModel).toBe(ERGO_MODEL_OPTION_ID)
      store2.close()
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("maintains live terminals/<shellId>.txt YAML header + scrollback mirrors across Desktop PTY commands and session switches (#14255)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-term-mirror-"))
    const sessionsDir = path.join(tmp, "sessions")
    const wsDir = path.join(tmp, "workspace")
    const subDir = path.join(wsDir, "subpkg")
    fs.mkdirSync(subDir, { recursive: true })

    let activeSessionId = "sess-desktop-1"
    let collected = ""
    let onDoneMarker: (() => void) | null = null
    const donePromise = new Promise<void>((resolve) => {
      onDoneMarker = resolve
    })

    const term = new DesktopTerminalManager(
      wsDir,
      {
        onData: (chunk) => {
          collected += chunk
          if (collected.includes("MIRROR_DONE_MARKER")) {
            onDoneMarker?.()
          }
        },
        onStatus: () => undefined
      },
      {
        getSessionId: () => activeSessionId,
        sessionsDir
      }
    )

    try {
      const tab = await term.createTab(wsDir, "DevShell")
      const mirrorPath1 = path.join(sessionsDir, "sess-desktop-1", "terminals", `${tab.id}.txt`)
      expect(fs.existsSync(mirrorPath1)).toBe(true)
      if (process.platform !== "win32") {
        expect(fs.statSync(mirrorPath1).mode & 0o777).toBe(0o600)
      }

      const initialMirror = fs.readFileSync(mirrorPath1, "utf8")
      expect(initialMirror.startsWith("---\n")).toBe(true)
      expect(initialMirror).toContain(`shell_id: "${tab.id}"`)
      expect(initialMirror).toContain("active: true")
      expect(initialMirror).toContain("last_exit_code: null")

      // Execute a non-zero exit subcommand followed by cd + echo marker
      await term.write("(exit 17)\n", tab.id)
      await term.write(`cd ${JSON.stringify(subDir)} && echo MIRROR_DONE_MARKER\n`, tab.id)
      await Promise.race([
        donePromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Timed out waiting for MIRROR_DONE_MARKER")), 10_000)
        )
      ])

      // Allow OSC 777 trailing telemetry chunk to flush
      await new Promise((r) => setTimeout(r, 60))

      const updatedMirror = fs.readFileSync(mirrorPath1, "utf8")
      expect(updatedMirror).toContain("active: true")
      expect(updatedMirror).toContain("last_exit_code: 0")
      expect(updatedMirror).toContain("MIRROR_DONE_MARKER")
      expect(updatedMirror).not.toContain("777;oa_rc=")
      expect(updatedMirror).toContain("subpkg")

      // Sync mirrors onto a newly started session (`sess-desktop-2`) and verify closeTab removes mirror
      activeSessionId = "sess-desktop-2"
      term.syncAllMirrors("sess-desktop-2")
      const mirrorPath2 = path.join(sessionsDir, "sess-desktop-2", "terminals", `${tab.id}.txt`)
      expect(fs.existsSync(mirrorPath2)).toBe(true)
      expect(fs.readFileSync(mirrorPath2, "utf8")).toContain("MIRROR_DONE_MARKER")

      expect(term.closeTab(tab.id)).toBe(true)
      expect(fs.existsSync(mirrorPath2)).toBe(false)
    } finally {
      term.kill()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
