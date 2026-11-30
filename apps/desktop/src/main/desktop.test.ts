// Firm reason: 6 (Electron desktop packaging, SQLite store, shell-env, Git, Files, Terminal, and updater tests).
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { getConfig } from "../../electron-builder.config.ts"
import {
  listWorkspaceDirectory,
  readWorkspaceFile,
  searchWorkspaceFiles
} from "./ide/files.ts"
import {
  getGitFileDiff,
  getGitReviewSnapshot,
  stageGitFile,
  unstageGitFile
} from "./ide/git.ts"
import { DesktopTerminalManager, stripTerminalAnsi } from "./ide/terminal.ts"
import { isNushell, parseShellEnv, resolveUserShell } from "./shell-env.ts"
import { canonicalExistingDirectory, parseCliCwdArg } from "./state.ts"
import { createDesktopStore } from "./storage.ts"
import { formatUpdaterError } from "./updater-error.ts"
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

describe("OpenAgents Electron packaging & setup", () => {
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
    expect(beta.productName).toBe("OpenAgents Beta")
    expect(beta.electronFuses?.enableNodeCliInspectArguments).toBe(true)

    process.env["OA_CHANNEL"] = "dev"
    const dev = getConfig()
    expect(dev.appId).toBe("com.openagents.desktop.dev")
    expect(dev.productName).toBe("OpenAgents Dev")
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
    expect(fresh.isMaximized).toBe(false)

    const offscreen = resolveWindowState(
      { x: 5000, y: 5000, width: 1200, height: 800, isMaximized: false },
      provider
    )
    expect(offscreen.x).toBeUndefined()
    expect(offscreen.y).toBeUndefined()
    expect(offscreen.width).toBe(1200)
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
    expect(parsed404.message).not.toContain("httpExecutor")

    const netErr = formatUpdaterError(new Error("net::ERR_INTERNET_DISCONNECTED"))
    expect(netErr.missingFeed).toBe(false)
    expect(netErr.message).toBe("Unable to reach update server.")

    const stackErr = formatUpdaterError(
      new Error('Checksum mismatch Headers: {"x":1} at foo (/tmp/a.js:1:1)')
    )
    expect(stackErr.missingFeed).toBe(false)
    expect(stackErr.message).toBe("Checksum mismatch")
  })

  it("persists window bounds, recent workspaces, and IDE prefs in node:sqlite desktop store", () => {
    const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), "oa-store-a-"))
    const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), "oa-store-b-"))
    const store = createDesktopStore(":memory:")
    try {
      store.saveWindowState({ x: 100, y: 120, width: 1280, height: 820, isMaximized: false })
      expect(store.getWindowState()).toEqual({
        x: 100,
        y: 120,
        width: 1280,
        height: 820,
        isMaximized: false
      })

      const recents = store.saveWorkspaceState(tmpA, [tmpA, tmpB])
      expect(recents[0]).toBe(fs.realpathSync(tmpA))
      expect(recents).toContain(fs.realpathSync(tmpB))
      expect(store.getWorkspaceState().cwd).toBe(fs.realpathSync(tmpA))

      const updated = store.savePrefs({
        panelOpen: true,
        activePanelTab: "terminal",
        selectedModel: "google/gemini-4-carbon",
        panelWidth: 9999,
        notificationsEnabled: false
      })
      expect(updated.panelOpen).toBe(true)
      expect(updated.activePanelTab).toBe("terminal")
      expect(updated.selectedModel).toBe("google/gemini-4-carbon")
      expect(updated.panelWidth).toBe(760)
      expect(updated.notificationsEnabled).toBe(false)
      expect(store.getPrefs()).toEqual(updated)
    } finally {
      store.close()
      fs.rmSync(tmpA, { recursive: true, force: true })
      fs.rmSync(tmpB, { recursive: true, force: true })
    }
  })

  it("resolves user shell and parses NUL-delimited login shell environments", () => {
    expect(resolveUserShell("/bin/zsh", "/bin/bash")).toBe("/bin/zsh")
    expect(resolveUserShell(undefined, "unknown")).toBe("/bin/sh")
    expect(isNushell("/opt/homebrew/bin/nu")).toBe(true)
    expect(isNushell("/bin/zsh")).toBe(false)
    expect(parseShellEnv(Buffer.from("PATH=/usr/local/bin:/usr/bin\0FOO=bar=baz\0"))).toEqual({
      PATH: "/usr/local/bin:/usr/bin",
      FOO: "bar=baz"
    })
  })

  it("lists, searches, and safely reads workspace files while blocking traversal outside root", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ide-files-"))
    try {
      fs.mkdirSync(path.join(tmp, "src"))
      fs.mkdirSync(path.join(tmp, "node_modules"))
      fs.writeFileSync(path.join(tmp, "README.md"), "# OpenAgents\nLine 2\n")
      fs.writeFileSync(path.join(tmp, "src/index.ts"), "export const x = 1\n")
      fs.writeFileSync(path.join(tmp, "node_modules/ignored.js"), "ignored")

      const rootList = listWorkspaceDirectory(tmp, "")
      expect(rootList.ok).toBe(true)
      expect(rootList.entries.map((e) => e.name)).toEqual(["src", "README.md"])

      const found = searchWorkspaceFiles(tmp, "index")
      expect(found).toEqual(["src/index.ts"])

      const read = readWorkspaceFile(tmp, "README.md")
      expect(read.ok).toBe(true)
      expect(read.content).toContain("# OpenAgents")
      expect(read.lineCount).toBe(3)

      const escaped = readWorkspaceFile(tmp, "../etc/passwd")
      expect(escaped.ok).toBe(false)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("computes real Git status, unified diffs, and stage/unstage operations", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ide-git-"))
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: tmp, stdio: "ignore" })
      execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: tmp, stdio: "ignore" })
      execFileSync("git", ["config", "user.name", "OpenAgents Test"], { cwd: tmp, stdio: "ignore" })
      fs.writeFileSync(path.join(tmp, "hello.txt"), "line1\nline2\n")
      execFileSync("git", ["add", "hello.txt"], { cwd: tmp, stdio: "ignore" })
      execFileSync("git", ["commit", "-m", "init"], { cwd: tmp, stdio: "ignore" })

      fs.writeFileSync(path.join(tmp, "hello.txt"), "line1\nline2-edited\nline3\n")
      fs.writeFileSync(path.join(tmp, "notes.md"), "untracked note\n")

      const snap = await getGitReviewSnapshot(tmp)
      expect(snap.isGitRepo).toBe(true)
      expect(snap.branch).toBe("main")
      expect(snap.files.some((f) => f.path === "hello.txt" && f.status === "modified")).toBe(true)
      expect(snap.files.some((f) => f.path === "notes.md" && f.status === "untracked")).toBe(true)

      const diff = await getGitFileDiff(tmp, "hello.txt", "working")
      expect(diff.ok).toBe(true)
      expect(diff.patch).toContain("+line2-edited")

      const untrackedDiff = await getGitFileDiff(tmp, "notes.md", "working")
      expect(untrackedDiff.ok).toBe(true)
      expect(untrackedDiff.patch).toContain("+untracked note")

      const staged = await stageGitFile(tmp, "hello.txt")
      expect(staged.ok).toBe(true)
      const stagedSnap = await getGitReviewSnapshot(tmp)
      expect(stagedSnap.files.find((f) => f.path === "hello.txt")?.staged).toBe(true)

      const unstaged = await unstageGitFile(tmp, "hello.txt")
      expect(unstaged.ok).toBe(true)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("strips ANSI escapes and runs a real command in DesktopTerminalManager", async () => {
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
        if (output.includes("OA_TERM_VERIFIED_OK")) resolveMarker?.()
      },
      onStatus: () => undefined
    })
    try {
      await term.ensureStarted(tmp)
      await term.write("echo OA_TERM_VERIFIED_OK\n")
      await Promise.race([
        sawMarker,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Terminal marker timed out")), 10_000)
        )
      ])
      expect(output).toContain("OA_TERM_VERIFIED_OK")
    } finally {
      term.kill()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
