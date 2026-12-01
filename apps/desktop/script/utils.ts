// Firm reason: 5 (Electron desktop target/channel resolution helper for build and pack scripts).
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

export type DesktopChannel = "dev" | "beta" | "prod"

export interface DesktopTarget {
  readonly target: string
  readonly os: "darwin" | "linux" | "win32"
  readonly cpu: "arm64" | "x64"
}

export const DESKTOP_TARGETS: ReadonlyArray<DesktopTarget> = [
  { target: "darwin-arm64", os: "darwin", cpu: "arm64" },
  { target: "darwin-x64", os: "darwin", cpu: "x64" },
  { target: "linux-x64", os: "linux", cpu: "x64" },
  { target: "linux-arm64", os: "linux", cpu: "arm64" },
  { target: "win32-x64", os: "win32", cpu: "x64" },
  { target: "win32-arm64", os: "win32", cpu: "arm64" }
]

export function resolveChannel(): DesktopChannel {
  const raw = process.env["OA_CHANNEL"]
  if (raw === "dev" || raw === "beta" || raw === "prod") return raw
  if (raw === "latest") return "prod"
  return "prod"
}

export function resolveDesktopVersion(
  packageDir: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const envVersion = (env["OA_VERSION"] ?? "").trim().replace(/^[vV]/, "")
  if (envVersion.length > 0) return envVersion
  try {
    const fileVersion = fs
      .readFileSync(path.join(packageDir, "VERSION"), "utf8")
      .trim()
      .replace(/^[vV]/, "")
    if (fileVersion.length > 0) return fileVersion
  } catch {
    // fallback below
  }
  return "1.0.0"
}

export function resolveGitCommitSha(
  cwd: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const envCommit = (env["OA_COMMIT"] ?? "").trim().toLowerCase()
  if (/^[0-9a-f]{7,40}$/.test(envCommit)) return envCommit
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    })
      .trim()
      .toLowerCase()
  } catch {
    return ""
  }
}

export function isExactReleaseGitTag(cwd: string): boolean {
  try {
    const tag = execFileSync("git", ["describe", "--tags", "--exact-match", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim()
    return /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)
  } catch {
    return false
  }
}

export function resolveIsDevBuild(opts: {
  readonly channel: string
  readonly command?: "serve" | "build"
  readonly cwd: string
  readonly env?: NodeJS.ProcessEnv
  readonly exactReleaseTag?: boolean
}): boolean {
  if (opts.command === "serve") return true
  const ch = opts.channel.trim().toLowerCase()
  if (ch === "dev" || ch === "local") return true
  const env = opts.env ?? process.env
  const explicitVersion = (env["OA_VERSION"] ?? "").trim()
  if (explicitVersion.length > 0) {
    return /(?:^|-)dev(?:\.|$)/i.test(explicitVersion)
  }
  if ((env["OA_RELEASE_BUILD"] ?? "").trim() === "1") return false
  const exactTag = opts.exactReleaseTag ?? isExactReleaseGitTag(opts.cwd)
  return !exactTag
}

export function getCurrentTarget(): DesktopTarget {
  const requested = process.env["OA_TARGET"]?.trim()
  if (requested) {
    const normalized = requested.replace(/^windows-/, "win32-")
    const found = DESKTOP_TARGETS.find((t) => t.target === normalized)
    if (!found) {
      throw new Error(
        `Unsupported OA_TARGET "${requested}". Expected one of: ${DESKTOP_TARGETS.map((t) => t.target).join(", ")}`
      )
    }
    return found
  }

  const osName =
    process.platform === "darwin" || process.platform === "win32" ? process.platform : "linux"
  const cpuName = process.arch === "arm64" ? "arm64" : "x64"
  return DESKTOP_TARGETS.find((t) => t.os === osName && t.cpu === cpuName) ?? DESKTOP_TARGETS[0]!
}
