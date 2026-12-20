// Firm reason: 6 (Cross-platform 28-target external IDE/terminal detector, :line:col goto launcher & .xcworkspace walker #14947).
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export interface ExternalAppInfo {
  readonly id: string
  readonly name: string
  readonly kind: "editor" | "terminal" | "file-manager"
}

export type ExternalAppGotoStyle =
  | "vscode-goto"
  | "colon-line-col"
  | "jetbrains-line"
  | "xcode"
  | "bbedit"
  | "nova"
  | "neovide"
  | "none"

export interface ExternalAppCatalogEntry extends ExternalAppInfo {
  readonly aliases?: ReadonlyArray<string> | undefined
  readonly platforms?: ReadonlyArray<NodeJS.Platform> | undefined
  readonly macAppName?: string | undefined
  readonly macAppPaths?: ReadonlyArray<string> | undefined
  readonly macCliSubpath?: string | undefined
  readonly cliCommands?: ReadonlyArray<string> | undefined
  readonly winCommands?: ReadonlyArray<string> | undefined
  readonly gotoStyle: ExternalAppGotoStyle
}

const homeApp = (bundle: string): ReadonlyArray<string> => [
  `/Applications/${bundle}`,
  path.join(os.homedir(), "Applications", bundle)
]

export const EXTERNAL_APP_CATALOG: ReadonlyArray<ExternalAppCatalogEntry> = [
  { id: "cursor", name: "Cursor", kind: "editor", macAppName: "Cursor", macAppPaths: homeApp("Cursor.app"), macCliSubpath: "Contents/Resources/app/bin/cursor", cliCommands: ["cursor"], winCommands: ["cursor.cmd", "cursor.exe"], gotoStyle: "vscode-goto" },
  { id: "vscode", aliases: ["code"], name: "VS Code", kind: "editor", macAppName: "Visual Studio Code", macAppPaths: homeApp("Visual Studio Code.app"), macCliSubpath: "Contents/Resources/app/bin/code", cliCommands: ["code"], winCommands: ["code.cmd", "code.exe"], gotoStyle: "vscode-goto" },
  { id: "vscode-insiders", aliases: ["code-insiders"], name: "VS Code Insiders", kind: "editor", macAppName: "Visual Studio Code - Insiders", macAppPaths: homeApp("Visual Studio Code - Insiders.app"), macCliSubpath: "Contents/Resources/app/bin/code-insiders", cliCommands: ["code-insiders"], winCommands: ["code-insiders.cmd", "code-insiders.exe"], gotoStyle: "vscode-goto" },
  { id: "vscodium", aliases: ["codium"], name: "VSCodium", kind: "editor", macAppName: "VSCodium", macAppPaths: homeApp("VSCodium.app"), macCliSubpath: "Contents/Resources/app/bin/codium", cliCommands: ["codium"], winCommands: ["codium.cmd", "codium.exe"], gotoStyle: "vscode-goto" },
  { id: "zed", name: "Zed", kind: "editor", macAppName: "Zed", macAppPaths: homeApp("Zed.app"), macCliSubpath: "Contents/MacOS/cli", cliCommands: ["zed", "zeditor"], winCommands: ["zed.exe"], gotoStyle: "colon-line-col" },
  { id: "windsurf", name: "Windsurf", kind: "editor", macAppName: "Windsurf", macAppPaths: homeApp("Windsurf.app"), macCliSubpath: "Contents/Resources/app/bin/windsurf", cliCommands: ["windsurf"], winCommands: ["windsurf.cmd", "windsurf.exe"], gotoStyle: "vscode-goto" },
  { id: "xcode", aliases: ["xed"], name: "Xcode", kind: "editor", platforms: ["darwin"], macAppName: "Xcode", macAppPaths: ["/Applications/Xcode.app", "/Applications/Xcode-beta.app"], cliCommands: ["xed"], gotoStyle: "xcode" },
  { id: "sublime", aliases: ["subl", "sublime-text"], name: "Sublime Text", kind: "editor", macAppName: "Sublime Text", macAppPaths: homeApp("Sublime Text.app"), macCliSubpath: "Contents/SharedSupport/bin/subl", cliCommands: ["subl"], winCommands: ["subl.exe"], gotoStyle: "colon-line-col" },
  { id: "nova", name: "Nova", kind: "editor", platforms: ["darwin"], macAppName: "Nova", macAppPaths: homeApp("Nova.app"), cliCommands: ["nova"], gotoStyle: "nova" },
  { id: "bbedit", name: "BBEdit", kind: "editor", platforms: ["darwin"], macAppName: "BBEdit", macAppPaths: homeApp("BBEdit.app"), cliCommands: ["bbedit"], gotoStyle: "bbedit" },
  { id: "fleet", name: "Fleet", kind: "editor", macAppName: "Fleet", macAppPaths: [...homeApp("Fleet.app"), path.join(os.homedir(), "Library/Application Support/JetBrains/Toolbox/apps/Fleet/ch-0/Fleet.app")], cliCommands: ["fleet"], winCommands: ["fleet.cmd", "fleet.exe"], gotoStyle: "vscode-goto" },
  { id: "idea", name: "IntelliJ IDEA", kind: "editor", macAppName: "IntelliJ IDEA", macAppPaths: [...homeApp("IntelliJ IDEA.app"), ...homeApp("IntelliJ IDEA CE.app"), ...homeApp("IntelliJ IDEA Ultimate.app")], cliCommands: ["idea", "intellij-idea-ultimate", "intellij-idea-community"], winCommands: ["idea64.exe", "idea.cmd"], gotoStyle: "jetbrains-line" },
  { id: "webstorm", name: "WebStorm", kind: "editor", macAppName: "WebStorm", macAppPaths: homeApp("WebStorm.app"), cliCommands: ["webstorm"], winCommands: ["webstorm64.exe", "webstorm.cmd"], gotoStyle: "jetbrains-line" },
  { id: "pycharm", name: "PyCharm", kind: "editor", macAppName: "PyCharm", macAppPaths: [...homeApp("PyCharm.app"), ...homeApp("PyCharm CE.app")], cliCommands: ["pycharm", "charm"], winCommands: ["pycharm64.exe", "pycharm.cmd"], gotoStyle: "jetbrains-line" },
  { id: "goland", name: "GoLand", kind: "editor", macAppName: "GoLand", macAppPaths: homeApp("GoLand.app"), cliCommands: ["goland"], winCommands: ["goland64.exe", "goland.cmd"], gotoStyle: "jetbrains-line" },
  { id: "rustrover", name: "RustRover", kind: "editor", macAppName: "RustRover", macAppPaths: homeApp("RustRover.app"), cliCommands: ["rustrover"], winCommands: ["rustrover64.exe", "rustrover.cmd"], gotoStyle: "jetbrains-line" },
  { id: "clion", name: "CLion", kind: "editor", macAppName: "CLion", macAppPaths: homeApp("CLion.app"), cliCommands: ["clion"], winCommands: ["clion64.exe", "clion.cmd"], gotoStyle: "jetbrains-line" },
  { id: "android-studio", aliases: ["studio"], name: "Android Studio", kind: "editor", macAppName: "Android Studio", macAppPaths: homeApp("Android Studio.app"), cliCommands: ["studio", "android-studio"], winCommands: ["studio64.exe", "studio.cmd"], gotoStyle: "jetbrains-line" },
  { id: "rider", name: "Rider", kind: "editor", macAppName: "Rider", macAppPaths: homeApp("Rider.app"), cliCommands: ["rider"], winCommands: ["rider64.exe", "rider.cmd"], gotoStyle: "jetbrains-line" },
  { id: "neovide", name: "Neovide", kind: "editor", macAppName: "Neovide", macAppPaths: homeApp("Neovide.app"), cliCommands: ["neovide"], winCommands: ["neovide.exe"], gotoStyle: "neovide" },
  { id: "ghostty", name: "Ghostty", kind: "terminal", macAppName: "Ghostty", macAppPaths: homeApp("Ghostty.app"), cliCommands: ["ghostty"], gotoStyle: "none" },
  { id: "iterm", aliases: ["iterm2"], name: "iTerm2", kind: "terminal", platforms: ["darwin"], macAppName: "iTerm", macAppPaths: homeApp("iTerm.app"), gotoStyle: "none" },
  { id: "warp", name: "Warp", kind: "terminal", macAppName: "Warp", macAppPaths: homeApp("Warp.app"), cliCommands: ["warp-terminal", "warp"], winCommands: ["warp.exe"], gotoStyle: "none" },
  { id: "kitty", name: "Kitty", kind: "terminal", macAppName: "kitty", macAppPaths: homeApp("kitty.app"), cliCommands: ["kitty"], gotoStyle: "none" },
  { id: "alacritty", name: "Alacritty", kind: "terminal", macAppName: "Alacritty", macAppPaths: homeApp("Alacritty.app"), cliCommands: ["alacritty"], winCommands: ["alacritty.exe"], gotoStyle: "none" },
  { id: "wezterm", name: "WezTerm", kind: "terminal", macAppName: "WezTerm", macAppPaths: homeApp("WezTerm.app"), cliCommands: ["wezterm"], winCommands: ["wezterm-gui.exe", "wezterm.exe"], gotoStyle: "none" },
  { id: "terminal", name: "Terminal", kind: "terminal", macAppName: "Terminal", macAppPaths: ["/System/Applications/Utilities/Terminal.app"], cliCommands: ["x-terminal-emulator", "gnome-terminal", "konsole", "xfce4-terminal"], winCommands: ["wt.exe", "powershell.exe"], gotoStyle: "none" },
  { id: "finder", name: "Finder", kind: "file-manager", platforms: ["darwin"], macAppName: "Finder", macAppPaths: ["/System/Library/CoreServices/Finder.app"], gotoStyle: "none" },
  { id: "explorer", name: "File Explorer", kind: "file-manager", platforms: ["win32"], winCommands: ["explorer.exe"], gotoStyle: "none" },
  { id: "files", aliases: ["xdg-open"], name: "File Manager", kind: "file-manager", platforms: ["linux"], cliCommands: ["xdg-open"], gotoStyle: "none" }
]

export function resolveExternalAppCatalogEntry(appId: string): ExternalAppCatalogEntry | null {
  const key = appId.trim().toLowerCase()
  if (!key) return null
  return (
    EXTERNAL_APP_CATALOG.find(
      (entry) => entry.id === key || entry.aliases?.some((alias) => alias.toLowerCase() === key)
    ) ?? null
  )
}

function resolveCommandOnPath(
  commands: ReadonlyArray<string>,
  options?: {
    readonly platform?: NodeJS.Platform | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly accessSyncImpl?: ((p: string, mode?: number) => void) | undefined
  }
): string | null {
  const platform = options?.platform ?? process.platform
  const pathEnv = (options?.env ?? process.env)["PATH"] ?? ""
  const sep = platform === "win32" ? ";" : ":"
  const accessFn = options?.accessSyncImpl ?? ((p: string) => fs.accessSync(p, fs.constants.X_OK))
  for (const cmd of commands) {
    for (const dir of pathEnv.split(sep)) {
      if (!dir) continue
      const full = path.join(dir, cmd)
      try {
        accessFn(full, fs.constants.X_OK)
        return full
      } catch {
        // continue
      }
    }
  }
  return null
}

export interface DetectExternalAppsOptions {
  readonly platform?: NodeJS.Platform | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly existsSyncImpl?: ((p: string) => boolean) | undefined
  readonly accessSyncImpl?: ((p: string, mode?: number) => void) | undefined
}

export function detectInstalledExternalApps(
  options?: DetectExternalAppsOptions
): ReadonlyArray<ExternalAppInfo> {
  const platform = options?.platform ?? process.platform
  const existsFn = options?.existsSyncImpl ?? fs.existsSync
  const found: Array<ExternalAppInfo> = []

  for (const entry of EXTERNAL_APP_CATALOG) {
    if (entry.platforms && !entry.platforms.includes(platform)) continue
    if (platform === "darwin") {
      const hasMacBundle = entry.macAppPaths?.some((p) => existsFn(p)) === true
      const hasCli =
        entry.cliCommands !== undefined &&
        resolveCommandOnPath(entry.cliCommands, {
          platform,
          env: options?.env,
          accessSyncImpl: options?.accessSyncImpl
        }) !== null
      if (hasMacBundle || hasCli) {
        found.push({ id: entry.id, name: entry.name, kind: entry.kind })
      }
    } else if (platform === "win32") {
      if (entry.id === "explorer") {
        found.push({ id: entry.id, name: entry.name, kind: entry.kind })
        continue
      }
      const cmds = entry.winCommands ?? entry.cliCommands ?? []
      if (
        cmds.length > 0 &&
        resolveCommandOnPath(cmds, {
          platform,
          env: options?.env,
          accessSyncImpl: options?.accessSyncImpl
        }) !== null
      ) {
        found.push({ id: entry.id, name: entry.name, kind: entry.kind })
      }
    } else {
      const cmds = entry.cliCommands ?? []
      if (
        cmds.length > 0 &&
        resolveCommandOnPath(cmds, {
          platform,
          env: options?.env,
          accessSyncImpl: options?.accessSyncImpl
        }) !== null
      ) {
        found.push({ id: entry.id, name: entry.name, kind: entry.kind })
      }
    }
  }
  return found
}

export function findNearestXcodeProjectOrWorkspace(
  targetPath: string,
  workspaceRoot?: string | undefined,
  fsHooks?: {
    readonly statSyncImpl?: ((p: string) => { isDirectory(): boolean }) | undefined
    readonly readdirSyncImpl?: ((p: string) => ReadonlyArray<string>) | undefined
  }
): string | null {
  const statFn = fsHooks?.statSyncImpl ?? ((p: string) => fs.statSync(p))
  const readdirFn = fsHooks?.readdirSyncImpl ?? ((p: string) => fs.readdirSync(p))
  const absTarget = path.resolve(targetPath)
  let curDir: string
  try {
    curDir = statFn(absTarget).isDirectory() ? absTarget : path.dirname(absTarget)
  } catch {
    curDir = path.dirname(absTarget)
  }
  const resolvedStop = workspaceRoot ? path.resolve(workspaceRoot) : path.parse(curDir).root
  const withinStop =
    curDir === resolvedStop || curDir.startsWith(`${resolvedStop}${path.sep}`)
  const stopDir = withinStop ? resolvedStop : curDir

  while (true) {
    try {
      const entries = [...readdirFn(curDir)].sort()
      const xcworkspace = entries.find(
        (name) => name.endsWith(".xcworkspace") && name !== "project.xcworkspace"
      )
      if (xcworkspace) return path.join(curDir, xcworkspace)
      const xcodeproj = entries.find((name) => name.endsWith(".xcodeproj"))
      if (xcodeproj) return path.join(curDir, xcodeproj)
    } catch {
      // ignore unreadable ancestor
    }
    if (curDir === stopDir) break
    const parent = path.dirname(curDir)
    if (parent === curDir) break
    curDir = parent
  }
  return null
}

export interface ExternalSpawnStep {
  readonly command: string
  readonly args: ReadonlyArray<string>
}

export interface OpenPathInExternalAppOptions {
  readonly line?: number | undefined
  readonly column?: number | undefined
  readonly workspaceRoot?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly existsSyncImpl?: ((p: string) => boolean) | undefined
  readonly statSyncImpl?: ((p: string) => { isDirectory(): boolean }) | undefined
  readonly readdirSyncImpl?: ((p: string) => ReadonlyArray<string>) | undefined
  readonly accessSyncImpl?: ((p: string, mode?: number) => void) | undefined
  readonly spawnImpl?: ((cmd: string, args: ReadonlyArray<string>, opts: { detached: boolean; stdio: "ignore"; windowsHide?: boolean }) => { unref?: () => void }) | undefined
}

export function buildExternalAppLaunchPlan(
  appId: string,
  targetPath: string,
  options?: OpenPathInExternalAppOptions
): { readonly ok: true; readonly steps: ReadonlyArray<ExternalSpawnStep> } | { readonly ok: false; readonly error: string } {
  const entry = resolveExternalAppCatalogEntry(appId)
  if (!entry) return { ok: false, error: `Unknown app: ${appId}` }

  const platform = options?.platform ?? process.platform
  const existsFn = options?.existsSyncImpl ?? fs.existsSync
  const statFn = options?.statSyncImpl ?? ((p: string) => fs.statSync(p))
  const clean = targetPath.trim()
  if (!clean || !existsFn(clean)) {
    return { ok: false, error: "Target path does not exist." }
  }

  const isDir = statFn(clean).isDirectory()
  const line =
    !isDir && typeof options?.line === "number" && Number.isFinite(options.line) && options.line >= 1
      ? Math.floor(options.line)
      : undefined
  const col =
    line !== undefined && typeof options?.column === "number" && Number.isFinite(options.column) && options.column >= 1
      ? Math.floor(options.column)
      : 1

  if (entry.id === "finder") {
    return { ok: true, steps: [{ command: "open", args: isDir ? [clean] : ["-R", clean] }] }
  }
  if (entry.id === "explorer") {
    return { ok: true, steps: [{ command: "explorer.exe", args: isDir ? [clean] : [`/select,${clean}`] }] }
  }
  if (entry.id === "files") {
    return { ok: true, steps: [{ command: "xdg-open", args: [isDir ? clean : path.dirname(clean)] }] }
  }

  if (entry.gotoStyle === "xcode") {
    const xcContainer = findNearestXcodeProjectOrWorkspace(clean, options?.workspaceRoot, {
      statSyncImpl: statFn,
      readdirSyncImpl: options?.readdirSyncImpl
    })
    const steps: Array<ExternalSpawnStep> = []
    if (xcContainer) {
      steps.push({ command: "open", args: ["-a", entry.macAppName ?? "Xcode", xcContainer] })
      if (line !== undefined) {
        steps.push({ command: "xed", args: ["--line", String(line), clean] })
      } else if (!isDir && path.resolve(clean) !== path.resolve(xcContainer)) {
        steps.push({ command: "xed", args: [clean] })
      }
      return { ok: true, steps }
    }
    if (line !== undefined) {
      return { ok: true, steps: [{ command: "xed", args: ["--line", String(line), clean] }] }
    }
    return { ok: true, steps: [{ command: "open", args: ["-a", entry.macAppName ?? "Xcode", clean] }] }
  }

  const cliList = platform === "win32" ? (entry.winCommands ?? entry.cliCommands ?? []) : (entry.cliCommands ?? [])
  let resolvedCli = resolveCommandOnPath(cliList, {
    platform,
    env: options?.env,
    accessSyncImpl: options?.accessSyncImpl
  })
  if (!resolvedCli && platform === "darwin" && entry.macCliSubpath && entry.macAppPaths) {
    for (const bundlePath of entry.macAppPaths) {
      const candidateBin = path.join(bundlePath, entry.macCliSubpath)
      if (existsFn(candidateBin)) {
        resolvedCli = candidateBin
        break
      }
    }
  }
  const fallbackCli = resolvedCli ?? cliList[0] ?? entry.id

  if (line !== undefined) {
    if (entry.gotoStyle === "vscode-goto") {
      const gotoSpec = `${clean}:${line}:${col}`
      if (resolvedCli || platform !== "darwin") {
        return { ok: true, steps: [{ command: fallbackCli, args: ["--goto", gotoSpec] }] }
      }
      return { ok: true, steps: [{ command: "open", args: ["-a", entry.macAppName!, "--args", "--goto", gotoSpec] }] }
    }
    if (entry.gotoStyle === "colon-line-col") {
      const locSpec = `${clean}:${line}:${col}`
      if (resolvedCli || platform !== "darwin") {
        return { ok: true, steps: [{ command: fallbackCli, args: [locSpec] }] }
      }
      return { ok: true, steps: [{ command: "open", args: ["-a", entry.macAppName!, "--args", locSpec] }] }
    }
    if (entry.gotoStyle === "jetbrains-line") {
      if (resolvedCli || platform !== "darwin") {
        return { ok: true, steps: [{ command: fallbackCli, args: ["--line", String(line), clean] }] }
      }
      return { ok: true, steps: [{ command: "open", args: ["-na", entry.macAppName!, "--args", "--line", String(line), clean] }] }
    }
    if (entry.gotoStyle === "bbedit") {
      return { ok: true, steps: [{ command: resolvedCli ?? "bbedit", args: [`+${line}:${col}`, clean] }] }
    }
    if (entry.gotoStyle === "nova") {
      return { ok: true, steps: [{ command: resolvedCli ?? "nova", args: ["open", clean, "-l", `${line}:${col}`] }] }
    }
    if (entry.gotoStyle === "neovide") {
      return { ok: true, steps: [{ command: fallbackCli, args: [`+${line}`, clean] }] }
    }
  }

  const targetArg = entry.kind === "terminal" && !isDir ? path.dirname(clean) : clean
  if (platform === "darwin" && entry.macAppName) {
    return { ok: true, steps: [{ command: "open", args: ["-a", entry.macAppName, targetArg] }] }
  }
  return { ok: true, steps: [{ command: fallbackCli, args: [targetArg] }] }
}

export function openPathInExternalApp(
  appId: string,
  targetPath: string,
  options?: OpenPathInExternalAppOptions
): { readonly ok: boolean; readonly error?: string } {
  const plan = buildExternalAppLaunchPlan(appId, targetPath, options)
  if (!plan.ok) return plan
  const platform = options?.platform ?? process.platform
  const spawnFn =
    options?.spawnImpl ??
    ((cmd: string, args: ReadonlyArray<string>, opts: { detached: boolean; stdio: "ignore"; windowsHide?: boolean }) =>
      spawn(cmd, [...args], opts))
  try {
    for (const step of plan.steps) {
      spawnFn(step.command, step.args, {
        detached: true,
        stdio: "ignore",
        ...(platform === "win32" ? { windowsHide: true } : {})
      }).unref?.()
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}
