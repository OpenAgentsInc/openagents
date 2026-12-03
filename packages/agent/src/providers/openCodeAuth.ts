// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Shared `~/.local/share/opencode/auth.json` (and `$XDG_DATA_HOME/opencode/auth.json`)
 * credential reader for BYOK providers (`fireworks`, `google`, etc., `#14325`).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export function resolveOpenCodeAuthFileCandidates(
  env: Record<string, string | undefined> = process.env,
  homeDir: string = os.homedir()
): ReadonlyArray<string> {
  const candidates: Array<string> = []
  const xdgData = env["XDG_DATA_HOME"]?.trim()
  if (xdgData) {
    candidates.push(path.join(xdgData, "opencode", "auth.json"))
  }
  candidates.push(path.join(homeDir, ".local", "share", "opencode", "auth.json"))
  return candidates
}

export function readOpenCodeAuthProviderKey(
  providerId: string,
  opts?: {
    readonly env?: Record<string, string | undefined> | undefined
    readonly homeDir?: string | undefined
  }
): string | null {
  const candidates = resolveOpenCodeAuthFileCandidates(
    opts?.env ?? process.env,
    opts?.homeDir ?? os.homedir()
  )
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>
      const entry = parsed[providerId]
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        const key = (entry as Record<string, unknown>)["key"]
        if (typeof key === "string" && key.trim().length > 0) {
          return key.trim()
        }
      }
    } catch {
      // Ignore unreadable or malformed auth files.
    }
  }
  return null
}

export function readOpenCodeFireworksApiKey(
  env: Record<string, string | undefined> = process.env,
  homeDir?: string
): string | null {
  return readOpenCodeAuthProviderKey("fireworks", { env, homeDir })
}

export function readOpenCodeGoogleApiKey(
  env: Record<string, string | undefined> = process.env,
  homeDir?: string
): string | null {
  return readOpenCodeAuthProviderKey("google", { env, homeDir })
}
