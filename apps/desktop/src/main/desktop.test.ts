// Firm reason: 6 (Electron desktop packaging, SQLite store, shell-env, Git/worktrees, Files/save, multi-tab Terminal, logger, apps, and updater tests).
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { Arch, type AfterPackContext } from "electron-builder"
import {
  formatAppUpdateYml,
  getConfig,
  getPublishConfig,
  resolveUpdaterCacheDirName,
  writeAppUpdateYml,
  writeBuildInfoJson
} from "../../electron-builder.config.ts"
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
import { isNushell, parseShellEnv, resolveUserShell } from "./shell-env.ts"
import { canonicalExistingDirectory, parseCliCwdArg } from "./state.ts"
import { createDesktopStore } from "./storage.ts"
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
})
