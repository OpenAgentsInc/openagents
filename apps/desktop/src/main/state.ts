// Firm reason: 6 (Electron persisted desktop working-directory state store).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const MAX_RECENT_CWDS = 8

export interface DesktopCwdState {
  readonly cwd: string
  readonly recentCwds: ReadonlyArray<string>
}

export function openagentsConfigDir(): string {
  const xdg = process.env["XDG_CONFIG_HOME"]?.trim() ?? ""
  if (xdg.length > 0) return path.join(xdg, "openagents")
  return path.join(os.homedir(), ".config", "openagents")
}

export function desktopStateFilePath(): string {
  return path.join(openagentsConfigDir(), "desktop-state.json")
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
  const filePath = desktopStateFilePath()
  let savedCwd: string | null = null
  let savedRecent: Array<string> = []

  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>
    if (typeof parsed["cwd"] === "string") savedCwd = parsed["cwd"]
    if (Array.isArray(parsed["recentCwds"])) {
      savedRecent = parsed["recentCwds"].filter((v): v is string => typeof v === "string")
    }
  } catch {
    // first launch
  }

  const cliCwd = canonicalExistingDirectory(parseCliCwdArg())
  const resolvedCwd =
    cliCwd ??
    canonicalExistingDirectory(savedCwd) ??
    canonicalExistingDirectory(os.homedir()) ??
    process.cwd()

  const recent: Array<string> = [resolvedCwd]
  for (const item of savedRecent) {
    const canonical = canonicalExistingDirectory(item)
    if (canonical && !recent.includes(canonical)) {
      recent.push(canonical)
      if (recent.length >= MAX_RECENT_CWDS) break
    }
  }

  return { cwd: resolvedCwd, recentCwds: recent }
}

export function savePersistedCwdState(cwd: string, recent: ReadonlyArray<string>): ReadonlyArray<string> {
  const canonical = canonicalExistingDirectory(cwd) ?? cwd
  const merged: Array<string> = [canonical]

  // Merge existing on-disk recents so concurrent windows never clobber history.
  const filePath = desktopStateFilePath()
  const onDisk: Array<string> = []
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>
    if (Array.isArray(parsed["recentCwds"])) {
      for (const item of parsed["recentCwds"]) {
        if (typeof item === "string") onDisk.push(item)
      }
    }
  } catch {
    // ignore missing file
  }

  for (const item of [...recent, ...onDisk]) {
    const canon = canonicalExistingDirectory(item)
    if (canon && !merged.includes(canon)) {
      merged.push(canon)
      if (merged.length >= MAX_RECENT_CWDS) break
    }
  }

  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    const tmp = `${filePath}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ cwd: canonical, recentCwds: merged }, null, 2), "utf8")
    fs.renameSync(tmp, filePath)
  } catch {
    try {
      fs.writeFileSync(filePath, JSON.stringify({ cwd: canonical, recentCwds: merged }, null, 2), "utf8")
    } catch {
      // ignore persistence failure
    }
  }

  return merged
}
