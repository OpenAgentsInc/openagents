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
import {
  DESKTOP_BRIDGE_VERSION,
  createHapticCooldownGate,
  isTrustedAppUrl,
  parseDesktopBootstrapArg,
  serializeDesktopBootstrapArg,
  type DesktopBootstrapState
} from "@openagentsinc/shared/electron-bridge.ts"
import { resolveInitialRendererUrl } from "./windows/scheme.ts"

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
  clipboard: { writeText: () => {} },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true }),
    showMessageBox: vi.fn(async () => ({ response: 0, checkboxChecked: false }))
  },
  ipcMain: { handle: () => {}, removeHandler: () => {}, on: () => {} },
  Menu: { buildFromTemplate: () => ({ popup: () => {} }), setApplicationMenu: () => {} },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  nativeTheme: { themeSource: "dark" as "system" | "light" | "dark", shouldUseHighContrastColors: false },
  Notification: { isSupported: () => false },
  powerMonitor: { on: () => {} },
  systemPreferences: { getColor: () => "#ffffff" },
  safeStorage: {
    isEncryptionAvailable: () => true,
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
  type LocalModelHardwareSnapshot,
  type LocalModelSnapshot
} from "../shared/ipc.ts"
import { app, session, type BrowserWindow } from "electron"
import { DesktopAuthManager, type DesktopAuthSession } from "./auth.ts"
import {
  ERGO_MODEL_OPTION_ID,
  FIREWORKS_API_KEY_SECRET_NAME,
  FIREWORKS_MODEL_OPTION_ID,
  LOCAL_MODEL_OPTION_ID,
  SUBQ_API_KEY_SECRET_NAME,
  SUBQ_MODEL_OPTION_ID,
  buildDesktopModelsList,
  buildWorkingDirectoryConfirmDialogOptions,
  createLocalModelController,
  createTrustedIpcHandlers,
  createWorkingDirectorySwitcher,
  evaluatePackagedPsionicSmoke,
  isErgoModelSelection,
  isFireworksModelSelection,
  isLocalModelSelection,
  isSubqModelSelection,
  isTextOnlyModelSelection,
  probeErgoEndpoint,
  probeFireworksEndpoint,
  probeSubqEndpoint,
  resolveFireworksApiKey,
  shouldBypassCloudAuthForSubmit,
  shouldEnterOfflineLocalOnlyMode
} from "./desktop.ts"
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
  PsionicLocalModelManager,
  type PsionicModelVariant
} from "./psionic/index.ts"
import { isNushell, parseShellEnv, resolveUserShell } from "./shell-env.ts"
import { canonicalExistingDirectory, parseCliCwdArg } from "./state.ts"
import {
  DEFAULT_DESKTOP_PREFS,
  createDesktopSecretStorage,
  createDesktopStore,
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
import {
  DARKLIT_GROUND,
  DARKLIT_SYMBOL,
  applyColorThemeToBrowserWindow,
  isValidDesktopColorTheme,
  normalizeDesktopColorTheme,
  resolveDesktopThemeWindowColors
} from "./windows/defaults.ts"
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

    expect(resolveUpdaterCacheDirName("@openagentsinc/desktop")).toBe("@openagentsincdesktop-updater")
    expect(formatAppUpdateYml(getPublishConfig("prod"), "@openagentsincdesktop-updater")).toBe(
      [
        "provider: generic",
        "url: https://openagents.com/update/api/latest/desktop/openagents/",
        "channel: latest",
        "updaterCacheDirName: '@openagentsincdesktop-updater'"
      ].join("\n") + "\n"
    )

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-afterpack-"))
    try {
      const directPath = await writeAppUpdateYml(tmp, "beta", "@openagentsinc/desktop")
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
          formatAppUpdateYml(getPublishConfig(tc.channel), "@openagentsincdesktop-updater")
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

  it("uses the Darklit #000000 ground and clamps off-screen window bounds", () => {
    expect(DARKLIT_GROUND).toBe("#000000")
    expect(DARKLIT_SYMBOL).toBe("#f5f5f7")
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
      expect(resolveDesktopVersion(desktopRoot, {})).toBe("1.0.0-rc11")
      expect(resolveDesktopVersion(desktopRoot, { OA_VERSION: "v1.0.0-rc11" })).toBe("1.0.0-rc11")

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

  it("lists, searches, reads, and safely writes workspace files while blocking traversal outside root", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ide-files-"))
    try {
      fs.mkdirSync(path.join(tmp, "src"))
      fs.mkdirSync(path.join(tmp, "node_modules"))
      fs.writeFileSync(path.join(tmp, "README.md"), "# OpenAgents\nLine 2\n")
      fs.writeFileSync(path.join(tmp, "src/index.ts"), "export const x = 1\n")
      fs.writeFileSync(path.join(tmp, "node_modules/ignored.js"), "ignored")

      expect((await listWorkspaceDirectory(tmp, "")).entries.map((e) => e.name)).toEqual(["src", "README.md"])
      expect(await searchWorkspaceFiles(tmp, "index")).toEqual(["src/index.ts"])

      const saved = await writeWorkspaceFile(tmp, "README.md", "# OpenAgents Updated\nLine 2\n")
      expect(saved.ok).toBe(true)
      expect((await readWorkspaceFile(tmp, "README.md")).content).toContain("OpenAgents Updated")

      expect((await readWorkspaceFile(tmp, "../etc/passwd")).ok).toBe(false)
      expect((await writeWorkspaceFile(tmp, "../escape.txt", "nope")).ok).toBe(false)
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

  it("collapses large untracked directories in getGitReviewSnapshot and avoids sync fs I/O in git.ts", async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ide-git-untracked-"))
    try {
      expect((await initGitRepository(repo)).ok).toBe(true)
      execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: repo, stdio: "ignore" })
      execFileSync("git", ["config", "user.name", "OpenAgents Test"], { cwd: repo, stdio: "ignore" })
      fs.writeFileSync(path.join(repo, "tracked.txt"), "ok\n")
      expect((await stageAllGitFiles(repo)).ok).toBe(true)
      expect((await commitGitChanges(repo, "init")).ok).toBe(true)

      const bigUntracked = path.join(repo, "big-untracked")
      fs.mkdirSync(bigUntracked)
      for (let i = 0; i < 400; i++) {
        fs.writeFileSync(path.join(bigUntracked, `file-${i}.txt`), `line-${i}\n`)
      }
      fs.writeFileSync(path.join(repo, "single-untracked.md"), "one\ntwo\n")

      const snap = await getGitReviewSnapshot(repo)
      expect(snap.isGitRepo).toBe(true)
      expect(snap.files.some((f) => f.path === "big-untracked/" && f.status === "untracked")).toBe(true)
      expect(snap.files.some((f) => f.path === "single-untracked.md" && f.additions === 3)).toBe(true)
      // Must NOT expand all 400 nested untracked files.
      expect(snap.files.length).toBeLessThan(10)

      const gitSrc = fs.readFileSync(path.join(import.meta.dirname, "ide/git.ts"), "utf8")
      expect(gitSrc).not.toContain("readFileSync")
      expect(gitSrc).not.toContain("statSync")
      expect(gitSrc).not.toContain("-uall")
    } finally {
      fs.rmSync(repo, { recursive: true, force: true })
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
      await term.kill()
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
        expect(migrated.selectedModel).toBe("agent-q/agent-q")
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
        expect(reopened.getPrefs().selectedModel).toBe("agent-q/agent-q")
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
    expect(headerCsp).toContain("wss://generativelanguage.googleapis.com")
    expect(headerCsp).toContain("https://generativelanguage.googleapis.com")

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

      const mainFrame = { url: "openagents://app/index.html" }
      const untrustedEvents = [
        { senderFrame: { url: "https://evil.example/index.html" }, sender: { mainFrame } },
        { senderFrame: { url: "openagents://evil/index.html" }, sender: { mainFrame } },
        { senderFrame: { url: "file:///etc/passwd" }, sender: { mainFrame } },
        { senderFrame: { url: "about:blank" }, sender: { mainFrame } },
        { senderFrame: { url: "blob:openagents://app/123" }, sender: { mainFrame } },
        // Subframe spoofing: senderFrame has trusted URL string, but !== sender.mainFrame
        {
          senderFrame: { url: "openagents://app/index.html" },
          sender: { mainFrame: { url: "openagents://app/index.html" } }
        },
        // Missing sender.mainFrame
        { senderFrame: { url: "openagents://app/index.html" } },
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

      const trustedEvent = { senderFrame: mainFrame, sender: { mainFrame } }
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
      const seedSession: DesktopAuthSession = {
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
      const manager = new DesktopAuthManager({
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
      const gatedFetchManager = new DesktopAuthManager({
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
      const raceManager = new DesktopAuthManager({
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
      const offlineManager = new DesktopAuthManager({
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
      // Zero-gate Desktop boot defaults to Local mode + Agent Q (#14459 Wave T1)
      expect(store1.getPrefs().localOnlyMode).toBe(true)
      expect(store1.getPrefs().selectedModel).toBe("agent-q/agent-q")
      expect(store1.getPrefs().runtimeTrack).toBe("local")

      const cleared = store1.savePrefs({ localOnlyMode: false, runtimeTrack: "pro" })
      expect(cleared.localOnlyMode).toBe(false)
      expect(cleared.runtimeTrack).toBe("pro")
      store1.close()

      const store2 = createDesktopStore(dbPath)
      expect(store2.getPrefs().localOnlyMode).toBe(false)
      expect(store2.getPrefs().runtimeTrack).toBe("pro")

      const updated = store2.savePrefs({ localOnlyMode: true, runtimeTrack: "local" })
      expect(updated.localOnlyMode).toBe(true)
      expect(updated.runtimeTrack).toBe("local")
      store2.close()

      const store3 = createDesktopStore(dbPath)
      expect(store3.getPrefs().localOnlyMode).toBe(true)
      expect(store3.getPrefs().runtimeTrack).toBe("local")
      store3.close()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("excludes top-layer popovers, dropdown options, and modal blockers from Electron window drag regions", () => {
    const desktopChromeCssPath = path.resolve(__dirname, "../../../../packages/ui/styles/desktop-chrome.css")
    const desktopChromeCss = fs.readFileSync(desktopChromeCssPath, "utf8")
    expect(desktopChromeCss).toContain("[data-electron-drag]")
    expect(desktopChromeCss).toContain("electron-disable-drag")
    const controlsStartIdx = desktopChromeCss.indexOf('html[data-desktop-host="electron"] [data-electron-no-drag]')
    expect(controlsStartIdx).toBeGreaterThan(-1)
    const noDragBlockIdx = desktopChromeCss.indexOf("-webkit-app-region: no-drag", controlsStartIdx)
    expect(noDragBlockIdx).toBeGreaterThan(controlsStartIdx)
    const noDragSection = desktopChromeCss.slice(controlsStartIdx, noDragBlockIdx)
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

    const componentsCssPath = path.resolve(__dirname, "../../../../packages/ui/styles/components.css")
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
      expect(store2.getPrefs().selectedModel).toBe("agent-q/agent-q")
      store2.close()
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("wires subq/subq-savant-latest into Desktop models, bypasses cloud auth, persists secret API key, and probes /v1/models", async () => {
    expect(isSubqModelSelection(SUBQ_MODEL_OPTION_ID)).toBe(true)
    expect(isLocalModelSelection(SUBQ_MODEL_OPTION_ID)).toBe(false)
    expect(isErgoModelSelection(SUBQ_MODEL_OPTION_ID)).toBe(false)
    expect(shouldBypassCloudAuthForSubmit(SUBQ_MODEL_OPTION_ID)).toBe(true)

    let seenAuth = ""
    const server = http.createServer((req, res) => {
      if (req.url === "/v1/models") {
        seenAuth = String(req.headers.authorization ?? "")
        if (seenAuth !== "Bearer subq-test-key") {
          res.writeHead(401, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: { message: "unauthorized" } }))
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            object: "list",
            data: [
              { id: "subq-savant-1.4", object: "model" },
              { id: "subq-savant-latest", object: "model" }
            ]
          })
        )
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address() as net.AddressInfo
    const baseUrl = `http://127.0.0.1:${addr.port}/v1`

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-subq-"))
    try {
      const unconfigured = await probeSubqEndpoint("", baseUrl)
      expect(unconfigured.configured).toBe(false)
      expect(unconfigured.reachable).toBe(false)

      const rejected = await probeSubqEndpoint("bad-key", baseUrl)
      expect(rejected.configured).toBe(true)
      expect(rejected.reachable).toBe(false)
      expect(rejected.error).toContain("401")

      const okStatus = await probeSubqEndpoint("subq-test-key", baseUrl)
      expect(seenAuth).toBe("Bearer subq-test-key")
      expect(okStatus.configured).toBe(true)
      expect(okStatus.reachable).toBe(true)
      expect(okStatus.model).toBe("subq-savant-latest")

      const models = buildDesktopModelsList(null, null, okStatus)
      expect(models.some((m) => m.id === "google/gemini-4-argon")).toBe(false)
      expect(models.some((m) => m.id === "google/gemini-3.8-flash")).toBe(false)
      const subqOpt = models.find((m) => m.id === SUBQ_MODEL_OPTION_ID)
      expect(subqOpt).toBeDefined()
      expect(subqOpt?.ready).toBe(true)
      expect(subqOpt?.contextLimit).toBe(4_000_000)
      expect(subqOpt?.outputLimit).toBe(128_000)

      const mockCipher = {
        isEncryptionAvailable: () => true,
        encryptString: (plain: string) => Buffer.from(`enc:${plain}`, "utf8"),
        decryptString: (buf: Buffer) => buf.toString("utf8").replace(/^enc:/, "")
      }
      const dbPath = path.join(tmp, "desktop.sqlite")
      const store1 = createDesktopStore(dbPath)
      store1.setSecret(SUBQ_API_KEY_SECRET_NAME, "subq-test-key", mockCipher)
      store1.savePrefs({ selectedModel: SUBQ_MODEL_OPTION_ID })
      store1.close()

      const store2 = createDesktopStore(dbPath)
      expect(store2.getSecret(SUBQ_API_KEY_SECRET_NAME, mockCipher)).toBe("subq-test-key")
      expect(store2.getPrefs().selectedModel).toBe("agent-q/agent-q")
      store2.close()
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("wires fireworks/deepseek-v4p1-flash-1017-ultrafast into Desktop models, bypasses cloud auth, keeps image support, persists secret, and probes /models", async () => {
    expect(isFireworksModelSelection(FIREWORKS_MODEL_OPTION_ID)).toBe(true)
    expect(isLocalModelSelection(FIREWORKS_MODEL_OPTION_ID)).toBe(false)
    expect(isErgoModelSelection(FIREWORKS_MODEL_OPTION_ID)).toBe(false)
    expect(isTextOnlyModelSelection(FIREWORKS_MODEL_OPTION_ID)).toBe(false)
    expect(shouldBypassCloudAuthForSubmit(FIREWORKS_MODEL_OPTION_ID)).toBe(true)

    const server = http.createServer((req, res) => {
      if (req.url === "/inference/v1/models") {
        if (req.headers["authorization"] === "Bearer fw_test_valid_key") {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              data: [
                {
                  id: "accounts/fireworks/models/deepseek-v4p1-flash",
                  context_length: 1_048_576
                }
              ]
            })
          )
          return
        }
        res.writeHead(401, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: { message: "Unauthorized" } }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address() as net.AddressInfo
    const baseUrl = `http://127.0.0.1:${addr.port}/inference/v1`

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-fireworks-"))
    try {
      const okStatus = await probeFireworksEndpoint({
        baseUrl,
        apiKey: "fw_test_valid_key",
        keySource: "desktop_secret"
      })
      expect(okStatus.configured).toBe(true)
      expect(okStatus.reachable).toBe(true)
      expect(okStatus.maxCtx).toBe(1_048_576)
      expect(okStatus.error).toBeNull()

      const badStatus = await probeFireworksEndpoint({
        baseUrl,
        apiKey: "fw_test_invalid_key",
        keySource: "desktop_secret"
      })
      expect(badStatus.configured).toBe(true)
      expect(badStatus.reachable).toBe(false)
      expect(badStatus.error).toContain("401")

      const models = buildDesktopModelsList(null, null, null, okStatus)
      const fwOpt = models.find((m) => m.id === FIREWORKS_MODEL_OPTION_ID)
      expect(fwOpt).toBeDefined()
      expect(fwOpt?.ready).toBe(true)
      expect(fwOpt?.contextLimit).toBe(1_048_576)
      expect(fwOpt?.outputLimit).toBe(16_000)

      const mockCipher = {
        isEncryptionAvailable: () => true,
        encryptString: (plain: string) => Buffer.from(`enc:${plain}`, "utf8"),
        decryptString: (buf: Buffer) => buf.toString("utf8").replace(/^enc:/, "")
      }
      const dbPath = path.join(tmp, "desktop.sqlite")
      const store1 = createDesktopStore(dbPath)
      store1.setSecret(FIREWORKS_API_KEY_SECRET_NAME, "fw_test_valid_key", mockCipher)
      store1.savePrefs({ selectedModel: FIREWORKS_MODEL_OPTION_ID })
      store1.close()

      const store2 = createDesktopStore(dbPath)
      const resolved = resolveFireworksApiKey(store2, mockCipher, {})
      expect(resolved).toEqual({ apiKey: "fw_test_valid_key", source: "desktop_secret" })
      expect(store2.getPrefs().selectedModel).toBe("agent-q/agent-q")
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
      await term.kill()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("stores only the Darklit theme id in DesktopStore and resolves every retired id to Darklit window chrome", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-themes-"))
    const store = createDesktopStore(path.join(tmp, "desktop.db"))
    try {
      expect(DEFAULT_DESKTOP_PREFS.colorTheme).toBe("darklit")
      expect(store.getPrefs().colorTheme).toBe("darklit")
      const darklit = {
        id: "darklit",
        polarity: "dark",
        backgroundColor: "#000000",
        symbolColor: "#f5f5f7"
      }
      expect(resolveDesktopThemeWindowColors()).toEqual(darklit)
      expect(isValidDesktopColorTheme("darklit")).toBe(true)
      expect(store.savePrefs({ colorTheme: "darklit" }).colorTheme).toBe("darklit")

      // Darklit is the only theme. A retired id is no longer valid: it is never stored and it
      // resolves to the Darklit window colours.
      const retiredThemes = [
        "institute-noir",
        "dark",
        "dark-midnight",
        "dark-high-contrast",
        "dark-colorblind",
        "light",
        "light-high-contrast",
        "light-colorblind"
      ]

      for (const retired of retiredThemes) {
        expect(isValidDesktopColorTheme(retired)).toBe(false)
        expect(normalizeDesktopColorTheme(retired)).toBe("darklit")
        const saved = store.savePrefs({ colorTheme: retired as never })
        expect(saved.colorTheme).toBe("darklit")
        expect(store.getPrefs().colorTheme).toBe("darklit")
        expect(resolveDesktopThemeWindowColors(retired)).toEqual(darklit)
      }

      expect(isValidDesktopColorTheme("cursor-dark")).toBe(false)
      expect(normalizeDesktopColorTheme("invalid-theme")).toBe("darklit")

      const bgCalls: Array<string> = []
      const overlayCalls: Array<{ color: string; symbolColor: string; height?: number }> = []
      const fakeWindow = {
        isDestroyed: () => false,
        setBackgroundColor: (bg: string) => bgCalls.push(bg),
        setTitleBarOverlay: (opts: { color: string; symbolColor: string; height?: number }) => overlayCalls.push(opts)
      } as unknown as BrowserWindow

      applyColorThemeToBrowserWindow(fakeWindow, "institute-noir")
      applyColorThemeToBrowserWindow(fakeWindow, "dark-midnight")
      // A light override from an older renderer is accepted and ignored.
      applyColorThemeToBrowserWindow(fakeWindow, "light-high-contrast", {
        isDark: false,
        backgroundColor: "#fcfcfc",
        symbolColor: "#0f0f0f"
      })
      expect(bgCalls).toEqual(["#000000", "#000000", "#000000"])
      if (process.platform === "win32") {
        expect(overlayCalls).toEqual([
          { color: "#00000000", symbolColor: "#f5f5f7", height: 44 },
          { color: "#00000000", symbolColor: "#f5f5f7", height: 44 },
          { color: "#00000000", symbolColor: "#f5f5f7", height: 44 }
        ])
      }
    } finally {
      store.close()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("serializes/parses --oa-desktop-state= synchronously, enforces origin & route trust, rate-limits haptics, and persists theme snapshots", () => {
    const sampleState: DesktopBootstrapState = {
      bridgeVersion: DESKTOP_BRIDGE_VERSION,
      origin: "openagents://app",
      os: "macos",
      version: "1.0.0",
      channel: "prod",
      commit: "abcdef1234",
      isDevBuild: false,
      appVersionLabel: "1.0.0",
      cwd: "/tmp/project",
      recentCwds: ["/tmp/project"],
      theme: {
        id: "institute-noir",
        isDark: true,
        backgroundColor: "#09090a",
        symbolColor: "#f3f2ee"
      },
      nativeTheme: {
        shouldUseDarkColors: true,
        shouldUseHighContrastColors: false,
        shouldDifferentiateWithoutColor: false
      },
      navigation: {
        canGoBack: false,
        canGoForward: false
      },
      systemLocale: "en-US"
    }

    const arg = serializeDesktopBootstrapArg(sampleState)
    expect(parseDesktopBootstrapArg(["electron", arg])).toEqual(sampleState)
    expect(parseDesktopBootstrapArg(["electron", "--oa-desktop-state=not-json"])).toBeNull()
    expect(parseDesktopBootstrapArg(["electron", arg, arg])).toBeNull()

    // Origin & route security boundary
    expect(isTrustedAppUrl("openagents://app/index.html", { isPackaged: true })).toBe(true)
    expect(isTrustedAppUrl("https://openagents.com/app", { isPackaged: true })).toBe(true)
    expect(isTrustedAppUrl("https://openagents.com/app/threads/123", { isPackaged: true })).toBe(true)
    expect(isTrustedAppUrl("https://openagents.com/", { isPackaged: true })).toBe(false)
    expect(isTrustedAppUrl("https://openagents.com/pricing", { isPackaged: true })).toBe(false)
    expect(isTrustedAppUrl("https://openagents.com/auth/login", { isPackaged: true })).toBe(false)
    expect(isTrustedAppUrl("https://openagents.com/api/v1/health", { isPackaged: true })).toBe(false)
    expect(isTrustedAppUrl("https://evil.example/app", { isPackaged: true })).toBe(false)
    expect(isTrustedAppUrl("http://localhost:5173/app", { isPackaged: true })).toBe(false)
    expect(isTrustedAppUrl("http://localhost:5173/app", { isPackaged: false })).toBe(true)
    expect(isTrustedAppUrl("https://staging.openagents.com/app", { isPackaged: true, channel: "prod" })).toBe(false)
    expect(isTrustedAppUrl("https://staging.openagents.com/app", { isPackaged: true, channel: "beta" })).toBe(true)

    // 50ms haptic cooldown gate
    const gate = createHapticCooldownGate(50)
    expect(gate.accept("invalid", 1000)).toBe(false)
    expect(gate.accept("generic", 1000)).toBe(true)
    expect(gate.accept("alignment", 1020)).toBe(false)
    expect(gate.accept("levelChange", 1050)).toBe(true)

    // Hybrid live-web / offline fallback URL resolver
    const prevLive = process.env["OA_DESKTOP_LIVE_WEB"]
    const prevOffline = process.env["OA_DESKTOP_OFFLINE"]
    const prevSmoke = process.env["OA_SMOKE_EXIT"]
    try {
      delete process.env["OA_SMOKE_EXIT"]
      delete process.env["OA_DESKTOP_OFFLINE"]
      process.env["OA_DESKTOP_LIVE_WEB"] = "1"
      expect(resolveInitialRendererUrl("index.html")).toBe("https://openagents.com/app")

      process.env["OA_DESKTOP_OFFLINE"] = "1"
      expect(resolveInitialRendererUrl("index.html")).toBe("openagents://app/index.html")
    } finally {
      if (prevLive === undefined) delete process.env["OA_DESKTOP_LIVE_WEB"]
      else process.env["OA_DESKTOP_LIVE_WEB"] = prevLive
      if (prevOffline === undefined) delete process.env["OA_DESKTOP_OFFLINE"]
      else process.env["OA_DESKTOP_OFFLINE"] = prevOffline
      if (prevSmoke === undefined) delete process.env["OA_SMOKE_EXIT"]
      else process.env["OA_SMOKE_EXIT"] = prevSmoke
    }

    // SQLite persisted theme snapshot round-trip
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-theme-snap-"))
    const store = createDesktopStore(path.join(tmp, "desktop.db"))
    try {
      expect(store.getThemeSnapshot?.()).toBeNull()
      store.saveThemeSnapshot?.({
        id: "institute-noir",
        isDark: true,
        backgroundColor: "#09090a",
        symbolColor: "#f3f2ee"
      })
      expect(store.getThemeSnapshot?.()).toEqual({
        id: "institute-noir",
        isDark: true,
        backgroundColor: "#09090a",
        symbolColor: "#f3f2ee"
      })
    } finally {
      store.close()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
