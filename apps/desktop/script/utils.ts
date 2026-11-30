// Firm reason: 5 (Electron desktop target/channel resolution helper for build and pack scripts).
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
