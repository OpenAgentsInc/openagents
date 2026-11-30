// Firm reason: 6 (External editor/terminal detector and launcher modeled on OpenCode packages/desktop/src/main/files/apps.ts).
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export interface ExternalAppInfo {
  readonly id: string
  readonly name: string
  readonly kind: "editor" | "terminal" | "file-manager"
}

interface MacAppCandidate extends ExternalAppInfo {
  readonly appPaths: ReadonlyArray<string>
  readonly appName: string
}

const MAC_CANDIDATES: ReadonlyArray<MacAppCandidate> = [
  {
    id: "cursor",
    name: "Cursor",
    kind: "editor",
    appName: "Cursor",
    appPaths: ["/Applications/Cursor.app", path.join(os.homedir(), "Applications/Cursor.app")]
  },
  {
    id: "vscode",
    name: "VS Code",
    kind: "editor",
    appName: "Visual Studio Code",
    appPaths: [
      "/Applications/Visual Studio Code.app",
      path.join(os.homedir(), "Applications/Visual Studio Code.app")
    ]
  },
  {
    id: "zed",
    name: "Zed",
    kind: "editor",
    appName: "Zed",
    appPaths: ["/Applications/Zed.app", path.join(os.homedir(), "Applications/Zed.app")]
  },
  {
    id: "xcode",
    name: "Xcode",
    kind: "editor",
    appName: "Xcode",
    appPaths: ["/Applications/Xcode.app"]
  },
  {
    id: "ghostty",
    name: "Ghostty",
    kind: "terminal",
    appName: "Ghostty",
    appPaths: ["/Applications/Ghostty.app", path.join(os.homedir(), "Applications/Ghostty.app")]
  },
  {
    id: "iterm",
    name: "iTerm",
    kind: "terminal",
    appName: "iTerm",
    appPaths: ["/Applications/iTerm.app", path.join(os.homedir(), "Applications/iTerm.app")]
  },
  {
    id: "terminal",
    name: "Terminal",
    kind: "terminal",
    appName: "Terminal",
    appPaths: ["/System/Applications/Utilities/Terminal.app"]
  },
  {
    id: "finder",
    name: "Finder",
    kind: "file-manager",
    appName: "Finder",
    appPaths: ["/System/Library/CoreServices/Finder.app"]
  }
]

function commandExistsOnPath(cmd: string): boolean {
  const pathEnv = process.env["PATH"] ?? ""
  const sep = process.platform === "win32" ? ";" : ":"
  for (const dir of pathEnv.split(sep)) {
    if (!dir) continue
    const full = path.join(dir, cmd)
    try {
      fs.accessSync(full, fs.constants.X_OK)
      return true
    } catch {
      // continue
    }
  }
  return false
}

export function detectInstalledExternalApps(): ReadonlyArray<ExternalAppInfo> {
  if (process.platform === "darwin") {
    const found: Array<ExternalAppInfo> = []
    for (const cand of MAC_CANDIDATES) {
      if (cand.appPaths.some((p) => fs.existsSync(p))) {
        found.push({ id: cand.id, name: cand.name, kind: cand.kind })
      }
    }
    return found
  }

  if (process.platform === "win32") {
    const found: Array<ExternalAppInfo> = [
      { id: "explorer", name: "File Explorer", kind: "file-manager" }
    ]
    if (commandExistsOnPath("cursor.cmd") || commandExistsOnPath("cursor.exe")) {
      found.unshift({ id: "cursor", name: "Cursor", kind: "editor" })
    }
    if (commandExistsOnPath("code.cmd") || commandExistsOnPath("code.exe")) {
      found.unshift({ id: "vscode", name: "VS Code", kind: "editor" })
    }
    return found
  }

  const found: Array<ExternalAppInfo> = []
  if (commandExistsOnPath("cursor")) found.push({ id: "cursor", name: "Cursor", kind: "editor" })
  if (commandExistsOnPath("code")) found.push({ id: "vscode", name: "VS Code", kind: "editor" })
  if (commandExistsOnPath("zed")) found.push({ id: "zed", name: "Zed", kind: "editor" })
  if (commandExistsOnPath("xdg-open")) {
    found.push({ id: "files", name: "File Manager", kind: "file-manager" })
  }
  return found
}

export function openPathInExternalApp(
  appId: string,
  targetPath: string
): { readonly ok: boolean; readonly error?: string } {
  const clean = targetPath.trim()
  if (!clean || !fs.existsSync(clean)) {
    return { ok: false, error: "Target path does not exist." }
  }

  try {
    if (process.platform === "darwin") {
      const cand = MAC_CANDIDATES.find((c) => c.id === appId)
      if (!cand) return { ok: false, error: `Unknown app: ${appId}` }
      if (cand.id === "finder") {
        const args = fs.statSync(clean).isDirectory() ? [clean] : ["-R", clean]
        spawn("open", args, { detached: true, stdio: "ignore" }).unref()
        return { ok: true }
      }
      spawn("open", ["-a", cand.appName, clean], { detached: true, stdio: "ignore" }).unref()
      return { ok: true }
    }

    if (process.platform === "win32") {
      const cmd =
        appId === "vscode"
          ? "code"
          : appId === "cursor"
            ? "cursor"
            : "explorer.exe"
      spawn(cmd, [clean], { detached: true, stdio: "ignore", windowsHide: true }).unref()
      return { ok: true }
    }

    const cmd =
      appId === "vscode"
        ? "code"
        : appId === "cursor"
          ? "cursor"
          : appId === "zed"
            ? "zed"
            : "xdg-open"
    spawn(cmd, [clean], { detached: true, stdio: "ignore" }).unref()
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
