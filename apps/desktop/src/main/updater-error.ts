// Firm reason: 6 (Pure error sanitizer & #14189 channel-policy helpers for Electron auto-updater — Node/Electron only).
import fs from "node:fs"
import path from "node:path"
import {
  evaluateAppUpdate,
  formatAppVersionLabel
} from "../../../../web/src/shared/app-update.ts"

export interface SanitizedUpdaterError {
  readonly missingFeed: boolean
  readonly message: string
}

export interface DesktopBuildIdentity {
  readonly channel: "dev" | "production"
  readonly version: string
  readonly build: number
  readonly commit: string
  readonly shortCommit: string
  readonly platform: "macos" | "linux" | "windows"
  readonly arch: "arm64" | "x64"
}

export interface DesktopManifestPayload {
  readonly latest?: {
    readonly version?: string
    readonly build?: number
    readonly commit?: string
    readonly shortCommit?: string
    readonly summary?: string
  }
  readonly pollIntervalSec?: number
}

export interface DesktopManifestEvalResult {
  readonly decision: "available" | "up_to_date" | "invalid"
  readonly latestVersion: string
  readonly latestBuild: number
  readonly latestCommit: string
  readonly summary: string
}

/**
 * Reads build identity stamped into `resources/build-info.json` during packaging
 * (`#14189`), falling back cleanly to compile-time defines in local dev runs.
 */
export function readStampedBuildInfo(
  resourcesDir: string | undefined,
  fallback: {
    readonly channel: "dev" | "production"
    readonly version: string
    readonly build: number
    readonly commit: string
    readonly platform?: NodeJS.Platform
    readonly arch?: string
  }
): DesktopBuildIdentity {
  const plat: "macos" | "linux" | "windows" =
    (fallback.platform ?? process.platform) === "darwin"
      ? "macos"
      : (fallback.platform ?? process.platform) === "win32"
        ? "windows"
        : "linux"
  const arch: "arm64" | "x64" = (fallback.arch ?? process.arch) === "arm64" ? "arm64" : "x64"
  const fallbackCommit = fallback.commit.trim().toLowerCase()
  const base: DesktopBuildIdentity = {
    channel: fallback.channel,
    version: fallback.version,
    build: Math.max(0, Math.floor(fallback.build || 0)),
    commit: fallbackCommit,
    shortCommit: fallbackCommit.slice(0, 10),
    platform: plat,
    arch
  }
  if (!resourcesDir) return base
  const infoPath = path.join(resourcesDir, "build-info.json")
  try {
    if (!fs.existsSync(infoPath)) return base
    const parsed = JSON.parse(fs.readFileSync(infoPath, "utf8")) as Record<string, unknown>
    const ch = parsed["channel"] === "dev" ? "dev" : parsed["channel"] === "production" ? "production" : base.channel
    const version = typeof parsed["version"] === "string" && parsed["version"].trim() ? parsed["version"].trim() : base.version
    const build = typeof parsed["build"] === "number" && Number.isFinite(parsed["build"]) ? Math.max(0, Math.floor(parsed["build"])) : base.build
    const commit = typeof parsed["commit"] === "string" && parsed["commit"].trim() ? parsed["commit"].trim().toLowerCase() : base.commit
    const p = parsed["platform"] === "macos" || parsed["platform"] === "linux" || parsed["platform"] === "windows" ? parsed["platform"] : base.platform
    const a = parsed["arch"] === "arm64" || parsed["arch"] === "x64" ? parsed["arch"] : base.arch
    return {
      channel: ch,
      version,
      build,
      commit,
      shortCommit: commit.slice(0, 10),
      platform: p,
      arch: a
    }
  } catch {
    return base
  }
}

export function formatDesktopDisplayVersion(
  identity: Pick<DesktopBuildIdentity, "version" | "channel" | "commit">,
  isDevBuild: boolean
): string {
  return (
    formatAppVersionLabel({
      version: identity.version,
      channel: identity.channel,
      commit: identity.commit,
      isDevBuild
    }) ?? `v${identity.version}`
  )
}

/**
 * Evaluates a `/api/updates/manifest` response using the shared `#14189` decision core
 * (`web/src/shared/app-update.ts`, mirroring `#authority` `apps/desktop/core.coax`):
 *   - `dev`:        triggers when remote `origin/main` commit SHA differs from running commit.
 *   - `production`: triggers strictly on newer SemVer / build number (anti-downgrade; ignores untagged commits).
 */
export function evaluateDesktopManifestUpdate(
  identity: DesktopBuildIdentity,
  manifest: DesktopManifestPayload
): DesktopManifestEvalResult {
  const latest = manifest.latest ?? {}
  const remoteVersion = typeof latest.version === "string" ? latest.version.trim() : ""
  const remoteBuild = typeof latest.build === "number" && Number.isFinite(latest.build) ? Math.max(0, Math.floor(latest.build)) : 0
  const remoteCommit = typeof latest.commit === "string" ? latest.commit.trim().toLowerCase() : ""
  const shortCommit = (typeof latest.shortCommit === "string" && latest.shortCommit.trim()) || remoteCommit.slice(0, 10)
  const decision = evaluateAppUpdate({
    channel: identity.channel,
    currentVersion: identity.version,
    currentBuild: identity.build,
    currentCommit: identity.commit,
    remoteVersion,
    remoteBuild,
    remoteCommit
  })
  const rawSummary = typeof latest.summary === "string" ? latest.summary.trim() : ""
  const summary =
    identity.channel === "dev"
      ? shortCommit
        ? rawSummary
          ? `New main commit ${shortCommit}: ${rawSummary}`
          : `New main commit ${shortCommit} available.`
        : rawSummary
      : remoteVersion
        ? `OpenAgents ${remoteVersion} available.`
        : rawSummary
  return {
    decision,
    latestVersion: remoteVersion || identity.version,
    latestBuild: remoteBuild,
    latestCommit: remoteCommit,
    summary
  }
}

/**
 * Sanitizes raw `electron-updater` / `HttpError` errors so HTTP headers, URLs,
 * local filesystem paths, and JS stack traces never reach the desktop UI.
 */
export function formatUpdaterError(err: unknown): SanitizedUpdaterError {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : String(err ?? "")
  const normalized = raw.replace(/\r/g, "")

  if (
    /Cannot find channel\b/i.test(normalized) ||
    /\bHttpError:\s*404\b/i.test(normalized) ||
    /\b404\b/.test(normalized.split("\n")[0] ?? "")
  ) {
    return { missingFeed: true, message: "No update published for this channel yet." }
  }

  if (
    /\b(ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_REFUSED)\b/i.test(
      normalized
    )
  ) {
    return { missingFeed: false, message: "Unable to reach update server." }
  }

  const firstLine = normalized
    .split("\n")[0]!
    .split(/\s+Headers:\s*/i)[0]!
    .split(/\s+at\s+/)[0]!
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\s+/g, " ")
    .trim()

  if (!firstLine) {
    return { missingFeed: false, message: "Update check failed." }
  }

  return {
    missingFeed: false,
    message: firstLine.length > 96 ? `${firstLine.slice(0, 93).trimEnd()}...` : firstLine
  }
}
