// Firm reason: 6 (Login shell environment resolver modeled on OpenCode packages/desktop/src/main/service/shell-env.ts).
import { spawn } from "node:child_process"
import { userInfo } from "node:os"
import path from "node:path"

const PROBE_TIMEOUT_MS = 2_000

export function resolveUserShell(
  envShell: string | undefined,
  loginShell: string | null | undefined
): string {
  const cleanEnv = envShell?.trim()
  const cleanLogin = loginShell && loginShell !== "unknown" ? loginShell.trim() : ""
  return cleanEnv || cleanLogin || "/bin/sh"
}

export function getUserShell(): string {
  if (process.platform === "win32") {
    return process.env["COMSPEC"] || "powershell.exe"
  }
  try {
    return resolveUserShell(process.env["SHELL"], userInfo().shell)
  } catch {
    return resolveUserShell(process.env["SHELL"], undefined)
  }
}

export function isNushell(shellPath: string): boolean {
  const base = path.basename(shellPath).toLowerCase()
  const lower = shellPath.toLowerCase()
  return base === "nu" || base === "nu.exe" || lower.endsWith("\\nu.exe")
}

export function parseShellEnv(out: Buffer): Record<string, string> {
  const env: Record<string, string> = {}
  for (const entry of out.toString("utf8").split("\0")) {
    if (!entry) continue
    const idx = entry.indexOf("=")
    if (idx <= 0) continue
    env[entry.slice(0, idx)] = entry.slice(idx + 1)
  }
  return env
}

function runShellEnvProbe(shell: string, mode: "-il" | "-l"): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    let settled = false
    const done = (val: Record<string, string> | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(val)
    }

    const child = spawn(shell, [mode, "-c", "env -0"], {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true
    })

    const chunks: Array<Buffer> = []
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk))
    child.on("error", () => done(null))
    child.on("close", (code) => {
      if (code !== 0) {
        done(null)
        return
      }
      const parsed = parseShellEnv(Buffer.concat(chunks))
      done(Object.keys(parsed).length > 0 ? parsed : null)
    })

    const timer = setTimeout(() => {
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
      } catch {
        // ignore kill races
      }
      done(null)
    }, PROBE_TIMEOUT_MS)
  })
}

let cachedShellEnv: Record<string, string> | null = null
let shellEnvPromise: Promise<Record<string, string>> | null = null

/**
 * Resolves the user's login shell environment asynchronously (so macOS/Linux Finder-launched
 * Electron apps inherit user toolchains like git, node, pnpm, cargo, and coax in `$PATH`).
 */
export async function resolveLoginShellEnv(): Promise<Record<string, string>> {
  if (cachedShellEnv) return cachedShellEnv
  if (shellEnvPromise) return shellEnvPromise

  shellEnvPromise = (async () => {
    const base: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v === "string") base[k] = v
    }

    if (process.platform === "win32" || process.env["OA_SMOKE_EXIT"] === "1") {
      cachedShellEnv = base
      return base
    }

    const shell = getUserShell()
    if (isNushell(shell)) {
      cachedShellEnv = base
      return base
    }

    const loaded = (await runShellEnvProbe(shell, "-l")) ?? (await runShellEnvProbe(shell, "-il"))
    if (loaded) {
      const merged: Record<string, string> = { ...loaded, ...base }
      if (loaded["PATH"]) {
        // Prefer the login shell's richer PATH while keeping any existing segments.
        const seen = new Set<string>()
        const parts: Array<string> = []
        for (const seg of [...loaded["PATH"].split(":"), ...(base["PATH"] ?? "").split(":")]) {
          const clean = seg.trim()
          if (clean && !seen.has(clean)) {
            seen.add(clean)
            parts.push(clean)
          }
        }
        merged["PATH"] = parts.join(":")
        process.env["PATH"] = merged["PATH"]
      }
      cachedShellEnv = merged
      return merged
    }

    cachedShellEnv = base
    return base
  })()

  return shellEnvPromise
}
