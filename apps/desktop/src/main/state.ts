// Firm reason: 6 (Electron persisted desktop working-directory state facade backed by SQLite desktop.db).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { getSharedDesktopStore } from "./storage.ts"

export interface DesktopCwdState {
  readonly cwd: string
  readonly recentCwds: ReadonlyArray<string>
}

export function openagentsConfigDir(): string {
  const xdg = process.env["XDG_CONFIG_HOME"]?.trim() ?? ""
  if (xdg.length > 0) return path.join(xdg, "openagents")
  return path.join(os.homedir(), ".config", "openagents")
}

export function canonicalExistingDirectory(rawPath: string | null | undefined): string | null {
  const trimmed = rawPath?.trim() ?? ""
  if (trimmed.length === 0) return null
  const expanded =
    trimmed === "~"
      ? os.homedir()
      : trimmed.startsWith("~/") || trimmed.startsWith("~\\")
        ? path.join(os.homedir(), trimmed.slice(2))
        : trimmed
  const resolved = path.resolve(expanded)
  try {
    const canonical = fs.realpathSync(resolved)
    return fs.statSync(canonical).isDirectory() ? canonical : null
  } catch {
    return null
  }
}

export function parseCliCwdArg(argv: ReadonlyArray<string> = process.argv): string | null {
  for (let i = 1; i < argv.length - 1; i++) {
    if (argv[i] === "--cwd" || argv[i] === "--folder") {
      return argv[i + 1] ?? null
    }
  }
  return null
}

export function loadPersistedCwdState(): DesktopCwdState {
  const store = getSharedDesktopStore()
  const saved = store.getWorkspaceState()
  const cliCwd = canonicalExistingDirectory(parseCliCwdArg())
  if (!cliCwd || cliCwd === saved.cwd) {
    return saved
  }
  const merged = store.saveWorkspaceState(cliCwd, [cliCwd, ...saved.recentCwds])
  return { cwd: cliCwd, recentCwds: merged }
}

export function savePersistedCwdState(cwd: string, recent: ReadonlyArray<string>): ReadonlyArray<string> {
  return getSharedDesktopStore().saveWorkspaceState(cwd, recent)
}
