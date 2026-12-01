/**
 * Unified Cross-Platform Auto-Updater shared contract & decision engine (#14189).
 *
 * Bit-for-bit TypeScript mirror of `#authority` `oa_bare_check_update` in
 * `apps/desktop/core.coax`:
 *   - `dev` channel:        monitors remote pushes to `origin/main` (normalized 7..40-char hex SHA diff)
 *   - `production` channel: monitors strictly newer SemVer + positive build-number bumps (anti-downgrade)
 */
import { Schema } from "effect"

export const AppUpdateChannel = Schema.Literals(["dev", "production"])
export type AppUpdateChannel = typeof AppUpdateChannel.Type

export const AppUpdateAppKind = Schema.Literals([
  "desktop-bare",
  "desktop",
  "web",
  "ios",
  "cli",
  "daemon"
])
export type AppUpdateAppKind = typeof AppUpdateAppKind.Type

export const AppUpdatePlatform = Schema.Literals(["macos", "linux", "windows", "web", "ios"])
export type AppUpdatePlatform = typeof AppUpdatePlatform.Type

export const AppUpdateArch = Schema.Literals(["arm64", "x64", "noarch"])
export type AppUpdateArch = typeof AppUpdateArch.Type

export const AppUpdateStatus = Schema.Literals([
  "idle",
  "checking",
  "up_to_date",
  "available",
  "updating",
  "ready",
  "error"
])
export type AppUpdateStatus = typeof AppUpdateStatus.Type

export const AppUpdateApplyMode = Schema.Literals([
  "rebuild",
  "download",
  "reload",
  "external_store",
  "none"
])
export type AppUpdateApplyMode = typeof AppUpdateApplyMode.Type

export const AppBuildInfo = Schema.Struct({
  schema: Schema.optional(Schema.String),
  app: AppUpdateAppKind,
  channel: AppUpdateChannel,
  version: Schema.String,
  build: Schema.Number,
  commit: Schema.String,
  shortCommit: Schema.String,
  builtAt: Schema.optional(Schema.String),
  platform: AppUpdatePlatform,
  arch: AppUpdateArch,
  repoPath: Schema.optional(Schema.String)
})
export type AppBuildInfo = typeof AppBuildInfo.Type

export const AppUpdateArtifact = Schema.Struct({
  url: Schema.String,
  sha256: Schema.String,
  size: Schema.Number,
  format: Schema.Literals(["zip", "tar.gz", "dmg", "appimage", "ipa", "none"]),
  signedEnvelopeUrl: Schema.NullOr(Schema.String)
})
export type AppUpdateArtifact = typeof AppUpdateArtifact.Type

export const AppUpdateManifest = Schema.Struct({
  schema: Schema.Literal("openagents.update.v2"),
  app: AppUpdateAppKind,
  channel: AppUpdateChannel,
  platform: AppUpdatePlatform,
  arch: AppUpdateArch,
  checkedAt: Schema.String,
  latest: Schema.Struct({
    version: Schema.String,
    build: Schema.Number,
    commit: Schema.String,
    shortCommit: Schema.String,
    summary: Schema.String,
    publishedAt: Schema.String,
    source: Schema.String
  }),
  artifact: Schema.NullOr(AppUpdateArtifact),
  strategy: Schema.Literals(["download_or_rebuild", "download", "reload", "external_store"]),
  pollIntervalSec: Schema.Number
})
export type AppUpdateManifest = typeof AppUpdateManifest.Type

export const AppUpdateState = Schema.Struct({
  status: AppUpdateStatus,
  channel: AppUpdateChannel,
  currentVersion: Schema.String,
  currentBuild: Schema.Number,
  currentCommit: Schema.String,
  latestVersion: Schema.String,
  latestBuild: Schema.Number,
  latestCommit: Schema.String,
  summary: Schema.String,
  canAutoApply: Schema.Boolean,
  autoApplyMode: AppUpdateApplyMode,
  detail: Schema.String
})
export type AppUpdateState = typeof AppUpdateState.Type

export interface ParsedSemVer {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: string
}

const HEX_COMMIT_RE = /^[0-9a-f]{7,40}$/
const NONNEG_INT_RE = /^[0-9]{1,12}$/

export const normalizeCommitSha = (raw: string): string | null => {
  const trimmed = raw.trim().toLowerCase()
  return HEX_COMMIT_RE.test(trimmed) ? trimmed : null
}

export const parseSemVer = (raw: string): ParsedSemVer | null => {
  let s = raw.trim()
  if (s.length === 0) return null
  if (s.startsWith("v") || s.startsWith("V")) s = s.slice(1)
  const plusIdx = s.indexOf("+")
  if (plusIdx >= 0) s = s.slice(0, plusIdx)
  const dashIdx = s.indexOf("-")
  const core = dashIdx >= 0 ? s.slice(0, dashIdx) : s
  const prerelease = dashIdx >= 0 && dashIdx + 1 < s.length ? s.slice(dashIdx + 1) : ""
  const parts = core.split(".")
  if (parts.length < 2 || parts.length > 3) return null
  if (!NONNEG_INT_RE.test(parts[0]!) || !NONNEG_INT_RE.test(parts[1]!)) return null
  if (parts.length === 3 && !NONNEG_INT_RE.test(parts[2]!)) return null
  return {
    major: Number(parts[0]),
    minor: Number(parts[1]),
    patch: parts.length === 3 ? Number(parts[2]) : 0,
    prerelease
  }
}

export const compareSemVer = (a: ParsedSemVer, b: ParsedSemVer): -1 | 0 | 1 => {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1
  const aPre = a.prerelease.length > 0
  const bPre = b.prerelease.length > 0
  if (!aPre && !bPre) return 0
  if (aPre && !bPre) return -1
  if (!aPre && bPre) return 1
  if (a.prerelease < b.prerelease) return -1
  if (a.prerelease > b.prerelease) return 1
  return 0
}

export type AppUpdateDecision = "available" | "up_to_date" | "invalid"

/**
 * Mirrors `oa_bare_check_update` in `apps/desktop/core.coax` exactly:
 *   - `dev`:        compares normalized 7..40-char commit SHAs (min-prefix match)
 *   - `production`: compares SemVer (with positive build-number tie-break)
 */
export const evaluateAppUpdate = (input: {
  readonly channel: string
  readonly currentVersion: string
  readonly currentBuild: number
  readonly currentCommit: string
  readonly remoteVersion: string
  readonly remoteBuild: number
  readonly remoteCommit: string
}): AppUpdateDecision => {
  const ch = input.channel.trim()
  if (ch === "dev") {
    const cur = normalizeCommitSha(input.currentCommit)
    const rem = normalizeCommitSha(input.remoteCommit)
    if (!cur || !rem) return "invalid"
    const lim = Math.min(cur.length, rem.length)
    return cur.slice(0, lim) === rem.slice(0, lim) ? "up_to_date" : "available"
  }
  if (ch === "production") {
    const cv = parseSemVer(input.currentVersion)
    const rv = parseSemVer(input.remoteVersion)
    if (!cv || !rv) return "invalid"
    const cmp = compareSemVer(cv, rv)
    if (cmp < 0) return "available"
    if (cmp > 0) return "up_to_date"
    if (input.currentBuild > 0 && input.remoteBuild > input.currentBuild) {
      return "available"
    }
    return "up_to_date"
  }
  return "invalid"
}

export const defaultUpdateState = (
  channel: AppUpdateChannel = "dev"
): AppUpdateState => ({
  status: "idle",
  channel,
  currentVersion: "",
  currentBuild: 0,
  currentCommit: "",
  latestVersion: "",
  latestBuild: 0,
  latestCommit: "",
  summary: "",
  canAutoApply: false,
  autoApplyMode: "none",
  detail: ""
})

const PLACEHOLDER_VERSION_STRINGS = new Set([
  "web",
  "ssr",
  "desktop",
  "mobile",
  "unknown"
])

export interface FormatAppVersionInput {
  readonly version?: string | null | undefined
  readonly channel?: string | null | undefined
  readonly commit?: string | null | undefined
  readonly isDevBuild?: boolean | undefined
}

/**
 * Formats the version string displayed in the expanded bottom-left account menu:
 *   - Release build: `v1.0.0-rc5` (and nothing else)
 *   - Dev build:     `v1.0.0-rc5-dev.<shortSha>` (or `v1.0.0-rc5-dev` if commit unavailable)
 */
export const formatAppVersionLabel = (input: FormatAppVersionInput): string | null => {
  const rawVersion = (input.version ?? "").trim()
  const lowerVersion = rawVersion.toLowerCase()
  const cleanVersion =
    rawVersion.length > 0 && !PLACEHOLDER_VERSION_STRINGS.has(lowerVersion)
      ? rawVersion.replace(/^[vV]/, "")
      : ""

  const normalizedCommit = normalizeCommitSha(input.commit ?? "")
  const shortCommit = normalizedCommit ? normalizedCommit.slice(0, 7) : null

  const ch = (input.channel ?? "").trim().toLowerCase()
  const isDev = input.isDevBuild === true || ch === "dev" || ch === "local"

  if (cleanVersion.length === 0) {
    return isDev && shortCommit ? `dev.${shortCommit}` : null
  }

  if (!isDev) {
    return `v${cleanVersion}`
  }

  if (/(?:^|-)dev\.[0-9a-f]{7,40}$/i.test(cleanVersion)) {
    return `v${cleanVersion}`
  }
  if (/(?:^|-)dev$/i.test(cleanVersion)) {
    return shortCommit ? `v${cleanVersion}.${shortCommit}` : `v${cleanVersion}`
  }
  return shortCommit ? `v${cleanVersion}-dev.${shortCommit}` : `v${cleanVersion}-dev`
}
