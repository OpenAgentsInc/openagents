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
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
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
  formatAppUpdateYml,
  getConfig,
  getPublishConfig,
  resolveUpdaterCacheDirName,
  writeAppUpdateYml,
  writeBuildInfoJson
} from "../../electron-builder.config.ts"
import type { LocalModelSnapshot } from "../shared/ipc.ts"
import {
  LOCAL_MODEL_OPTION_ID,
  buildDesktopModelsList,
  createLocalModelController,
  isLocalModelSelection,
  shouldBypassCloudAuthForSubmit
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
  formatUpdaterError,
  readStampedBuildInfo
} from "./updater-error.ts"
import { INSTITUTE_NOIR_BG } from "./windows/defaults.ts"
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
})
