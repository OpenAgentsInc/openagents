/**
 * Layer 4 — Self-updater (`psi update`) for Psionic Code native binaries.
 *
 * Fetches a release manifest JSON, compares SemVer against the running version,
 * downloads the platform-matched binary artifact, verifies the exact SHA-256
 * digest (failing closed on any mismatch without touching the active binary),
 * decompresses `gzip`/`zstd` if needed, writes a sibling `0o755` temp file,
 * backs up the current binary, and atomically replaces via `fs.renameSync`
 * with rollback on failure.
 */
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import zlib from "node:zlib"
import { compareSemver } from "../policy/managedPolicy.ts"
import { resolveNetworkFetch } from "../runtime/network.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"

export type ReleaseCompression = "none" | "gzip" | "zstd"

export interface ReleaseAssetEntry {
  readonly url: string
  readonly sha256: string
  readonly compression?: ReleaseCompression | undefined
  readonly sizeBytes?: number | undefined
}

export interface ReleaseManifest {
  readonly version: string
  readonly publishedAt?: string | undefined
  readonly releaseNotesUrl?: string | undefined
  readonly assets: Readonly<Record<string, ReleaseAssetEntry>>
}

export const DEFAULT_UPDATE_MANIFEST_URL =
  "https://releases.openagents.com/psionic-code/latest.json"

export interface CheckForUpdateOptions {
  readonly currentVersion?: string | undefined
  readonly targetVersion?: string | undefined
  readonly releaseUrl?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly arch?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

export interface UpdateCheckResult {
  readonly ok: boolean
  readonly currentVersion: string
  readonly latestVersion?: string | undefined
  readonly updateAvailable: boolean
  readonly targetSlug: string
  readonly manifestUrl: string
  readonly asset?: ReleaseAssetEntry | undefined
  readonly manifest?: ReleaseManifest | undefined
  readonly error?: string | undefined
}

export interface ApplyBinaryUpdateOptions {
  readonly asset: ReleaseAssetEntry
  readonly targetBinaryPath: string
  readonly newVersion: string
  readonly previousVersion?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly renameSyncImpl?: typeof fs.renameSync | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}

export type ApplyBinaryUpdateErrorCode =
  | "download_failed"
  | "checksum_mismatch"
  | "invalid_checksum"
  | "decompress_failed"
  | "replace_failed"

export type ApplyBinaryUpdateResult =
  | {
      readonly ok: true
      readonly targetPath: string
      readonly previousVersion: string
      readonly newVersion: string
      readonly sha256: string
      readonly bytesWritten: number
    }
  | {
      readonly ok: false
      readonly code: ApplyBinaryUpdateErrorCode
      readonly error: string
      readonly expectedSha256?: string | undefined
      readonly actualSha256?: string | undefined
      readonly rolledBack?: boolean | undefined
    }

export interface RunSelfUpdateOptions extends CheckForUpdateOptions {
  readonly checkOnly?: boolean | undefined
  readonly targetBinaryPath?: string | undefined
  readonly renameSyncImpl?: typeof fs.renameSync | undefined
}

export interface SelfUpdateResult {
  readonly ok: boolean
  readonly updated: boolean
  readonly checkOnly: boolean
  readonly currentVersion: string
  readonly latestVersion?: string | undefined
  readonly targetSlug: string
  readonly targetPath?: string | undefined
  readonly sha256?: string | undefined
  readonly bytesWritten?: number | undefined
  readonly code?: ApplyBinaryUpdateErrorCode | "manifest_error" | "missing_asset" | "version_mismatch" | undefined
  readonly message: string
}

export function resolvePlatformTargetSlug(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  return `${platform}-${arch}`
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function parseReleaseManifest(raw: unknown): ReleaseManifest | undefined {
  if (!isPlainObject(raw)) return undefined
  if (typeof raw["version"] !== "string" || raw["version"].trim().length === 0) return undefined
  if (!isPlainObject(raw["assets"])) return undefined

  const assets: Record<string, ReleaseAssetEntry> = {}
  for (const [slug, val] of Object.entries(raw["assets"])) {
    if (!isPlainObject(val)) continue
    if (typeof val["url"] !== "string" || val["url"].trim().length === 0) continue
    if (typeof val["sha256"] !== "string" || val["sha256"].trim().length === 0) continue
    const rawComp = typeof val["compression"] === "string" ? val["compression"].trim().toLowerCase() : "none"
    const compression: ReleaseCompression =
      rawComp === "gzip" || rawComp === "zstd" ? rawComp : "none"
    assets[slug] = {
      url: val["url"].trim(),
      sha256: val["sha256"].trim().toLowerCase(),
      compression,
      ...(typeof val["sizeBytes"] === "number" && Number.isFinite(val["sizeBytes"])
        ? { sizeBytes: val["sizeBytes"] }
        : {})
    }
  }

  return {
    version: raw["version"].trim(),
    ...(typeof raw["publishedAt"] === "string" ? { publishedAt: raw["publishedAt"] } : {}),
    ...(typeof raw["releaseNotesUrl"] === "string"
      ? { releaseNotesUrl: raw["releaseNotesUrl"] }
      : {}),
    assets
  }
}

export function computeBufferSha256(buf: Uint8Array): string {
  return crypto.createHash("sha256").update(buf).digest("hex")
}

function timingSafeHexEquals(expectedHex: string, actualHex: string): boolean {
  if (expectedHex.length !== 64 || actualHex.length !== 64) return false
  if (!/^[0-9a-f]{64}$/.test(expectedHex) || !/^[0-9a-f]{64}$/.test(actualHex)) return false
  const a = Buffer.from(expectedHex, "hex")
  const b = Buffer.from(actualHex, "hex")
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

export function decompressArtifact(data: Buffer, compression: ReleaseCompression = "none"): Buffer {
  if (compression === "none") return data
  if (compression === "gzip") {
    return zlib.gunzipSync(data)
  }
  // zstd: prefer native Node/Bun `zlib.zstdDecompressSync` when present, fallback to `zstd` CLI
  const maybeZstd = (zlib as unknown as { zstdDecompressSync?: (buf: Buffer) => Buffer })
    .zstdDecompressSync
  if (typeof maybeZstd === "function") {
    return Buffer.from(maybeZstd(data))
  }
  return Buffer.from(
    execFileSync("zstd", ["-dc"], {
      input: data,
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 256 * 1024 * 1024
    })
  )
}

export async function checkForUpdate(
  options: CheckForUpdateOptions = {}
): Promise<UpdateCheckResult> {
  const env = options.env ?? process.env
  const currentVersion = options.currentVersion ?? PSIONIC_CODE_VERSION
  const targetSlug = resolvePlatformTargetSlug(options.platform, options.arch)
  const rawBaseUrl =
    options.releaseUrl?.trim() ||
    env["PSIONIC_UPDATE_MANIFEST_URL"]?.trim() ||
    DEFAULT_UPDATE_MANIFEST_URL
  const manifestUrl =
    options.targetVersion && rawBaseUrl.includes("{version}")
      ? rawBaseUrl.replaceAll("{version}", encodeURIComponent(options.targetVersion.trim()))
      : rawBaseUrl

  const fetchImpl = options.fetchImpl ?? resolveNetworkFetch(env)
  const timeoutMs = Math.max(1_000, options.timeoutMs ?? 15_000)

  let response: Response
  try {
    response = await fetchImpl(manifestUrl, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs)
    })
  } catch (err) {
    return {
      ok: false,
      currentVersion,
      updateAvailable: false,
      targetSlug,
      manifestUrl,
      error: `Failed to fetch release manifest from '${manifestUrl}': ${err instanceof Error ? err.message : String(err)}`
    }
  }

  if (!response.ok) {
    return {
      ok: false,
      currentVersion,
      updateAvailable: false,
      targetSlug,
      manifestUrl,
      error: `Release manifest fetch failed with HTTP ${response.status} from '${manifestUrl}'.`
    }
  }

  let rawJson: unknown
  try {
    rawJson = await response.json()
  } catch (err) {
    return {
      ok: false,
      currentVersion,
      updateAvailable: false,
      targetSlug,
      manifestUrl,
      error: `Release manifest from '${manifestUrl}' was not valid JSON: ${err instanceof Error ? err.message : String(err)}`
    }
  }

  const manifest = parseReleaseManifest(rawJson)
  if (!manifest) {
    return {
      ok: false,
      currentVersion,
      updateAvailable: false,
      targetSlug,
      manifestUrl,
      error: `Release manifest from '${manifestUrl}' is missing required 'version' or 'assets' fields.`
    }
  }

  if (
    options.targetVersion &&
    compareSemver(manifest.version, options.targetVersion.trim()) !== 0
  ) {
    return {
      ok: false,
      currentVersion,
      latestVersion: manifest.version,
      updateAvailable: false,
      targetSlug,
      manifestUrl,
      manifest,
      error: `Requested version ${options.targetVersion.trim()} does not match manifest version ${manifest.version}.`
    }
  }

  const asset = manifest.assets[targetSlug]
  const updateAvailable = options.targetVersion
    ? compareSemver(manifest.version, currentVersion) !== 0
    : compareSemver(manifest.version, currentVersion) > 0

  return {
    ok: true,
    currentVersion,
    latestVersion: manifest.version,
    updateAvailable,
    targetSlug,
    manifestUrl,
    ...(asset !== undefined ? { asset } : {}),
    manifest
  }
}

export async function applyVerifiedBinaryUpdate(
  options: ApplyBinaryUpdateOptions
): Promise<ApplyBinaryUpdateResult> {
  const expectedSha = options.asset.sha256.trim().toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(expectedSha)) {
    return {
      ok: false,
      code: "invalid_checksum",
      expectedSha256: expectedSha,
      error: `Invalid expected SHA-256 digest in release manifest: '${options.asset.sha256}'.`
    }
  }

  const env = options.env ?? process.env
  const fetchImpl = options.fetchImpl ?? resolveNetworkFetch(env)
  const timeoutMs = Math.max(2_000, options.timeoutMs ?? 60_000)

  let downloadedBytes: Buffer
  try {
    const res = await fetchImpl(options.asset.url, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!res.ok) {
      return {
        ok: false,
        code: "download_failed",
        error: `Failed to download binary artifact '${options.asset.url}' (HTTP ${res.status}).`
      }
    }
    downloadedBytes = Buffer.from(await res.arrayBuffer())
  } catch (err) {
    return {
      ok: false,
      code: "download_failed",
      error: `Failed to download binary artifact '${options.asset.url}': ${err instanceof Error ? err.message : String(err)}`
    }
  }

  const actualSha = computeBufferSha256(downloadedBytes)
  if (!timingSafeHexEquals(expectedSha, actualSha)) {
    // Fail closed — never create temp files or touch the active binary.
    return {
      ok: false,
      code: "checksum_mismatch",
      expectedSha256: expectedSha,
      actualSha256: actualSha,
      error: `SHA-256 checksum mismatch for '${options.asset.url}' (expected ${expectedSha}, got ${actualSha}). Active binary left untouched.`
    }
  }

  const compression: ReleaseCompression = options.asset.compression ?? "none"
  let binaryPayload: Buffer
  try {
    binaryPayload = decompressArtifact(downloadedBytes, compression)
  } catch (err) {
    return {
      ok: false,
      code: "decompress_failed",
      error: `Failed to decompress (${compression}) update artifact: ${err instanceof Error ? err.message : String(err)}`
    }
  }

  if (binaryPayload.length === 0) {
    return {
      ok: false,
      code: "decompress_failed",
      error: "Decompressed update artifact was empty. Active binary left untouched."
    }
  }

  const targetPath = path.resolve(options.targetBinaryPath)
  const targetDir = path.dirname(targetPath)
  const baseName = path.basename(targetPath)
  const nonce = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`
  const tmpPath = path.join(targetDir, `.${baseName}.update-${nonce}.tmp`)
  const backupPath = path.join(targetDir, `.${baseName}.bak-${nonce}`)
  const platform = options.platform ?? process.platform
  const renameImpl = options.renameSyncImpl ?? fs.renameSync

  let createdBackup = false
  try {
    fs.mkdirSync(targetDir, { recursive: true })
    fs.writeFileSync(tmpPath, binaryPayload, { mode: 0o755 })
    if (platform !== "win32") {
      fs.chmodSync(tmpPath, 0o755)
    }

    if (fs.existsSync(targetPath)) {
      fs.copyFileSync(targetPath, backupPath)
      if (platform !== "win32") {
        try {
          const prevMode = fs.statSync(targetPath).mode & 0o777
          fs.chmodSync(backupPath, prevMode || 0o755)
        } catch {
          // best effort
        }
      }
      createdBackup = true
    }

    renameImpl(tmpPath, targetPath)

    if (createdBackup) {
      try {
        fs.rmSync(backupPath, { force: true })
      } catch {
        // non-fatal backup cleanup
      }
    }

    return {
      ok: true,
      targetPath,
      previousVersion: options.previousVersion ?? PSIONIC_CODE_VERSION,
      newVersion: options.newVersion,
      sha256: actualSha,
      bytesWritten: binaryPayload.length
    }
  } catch (err) {
    let rolledBack = false
    try {
      fs.rmSync(tmpPath, { force: true })
    } catch {
      // ignore
    }
    if (createdBackup && fs.existsSync(backupPath)) {
      try {
        fs.renameSync(backupPath, targetPath)
        rolledBack = true
      } catch {
        try {
          fs.copyFileSync(backupPath, targetPath)
          fs.rmSync(backupPath, { force: true })
          rolledBack = true
        } catch {
          // best effort rollback
        }
      }
    }
    return {
      ok: false,
      code: "replace_failed",
      rolledBack,
      error: `Failed to atomically replace binary at '${targetPath}': ${err instanceof Error ? err.message : String(err)}`
    }
  }
}

export async function runSelfUpdate(
  options: RunSelfUpdateOptions = {}
): Promise<SelfUpdateResult> {
  const checkOnly = options.checkOnly === true
  const check = await checkForUpdate(options)
  if (!check.ok) {
    return {
      ok: false,
      updated: false,
      checkOnly,
      currentVersion: check.currentVersion,
      ...(check.latestVersion !== undefined ? { latestVersion: check.latestVersion } : {}),
      targetSlug: check.targetSlug,
      code: options.targetVersion && check.latestVersion ? "version_mismatch" : "manifest_error",
      message: check.error ?? "Update check failed."
    }
  }

  if (!check.updateAvailable) {
    return {
      ok: true,
      updated: false,
      checkOnly,
      currentVersion: check.currentVersion,
      latestVersion: check.latestVersion,
      targetSlug: check.targetSlug,
      message: `Psionic Code is already up to date (v${check.currentVersion}).`
    }
  }

  if (!check.asset) {
    return {
      ok: false,
      updated: false,
      checkOnly,
      currentVersion: check.currentVersion,
      latestVersion: check.latestVersion,
      targetSlug: check.targetSlug,
      code: "missing_asset",
      message: `No release binary asset found for platform '${check.targetSlug}' in manifest v${check.latestVersion}.`
    }
  }

  if (checkOnly) {
    return {
      ok: true,
      updated: false,
      checkOnly: true,
      currentVersion: check.currentVersion,
      latestVersion: check.latestVersion,
      targetSlug: check.targetSlug,
      sha256: check.asset.sha256,
      message: `Update available: v${check.currentVersion} -> v${check.latestVersion} (${check.targetSlug}). Run \`psi update\` to install.`
    }
  }

  const targetBinaryPath = options.targetBinaryPath ?? process.execPath
  const applied = await applyVerifiedBinaryUpdate({
    asset: check.asset,
    targetBinaryPath,
    newVersion: check.latestVersion ?? check.currentVersion,
    previousVersion: check.currentVersion,
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
    renameSyncImpl: options.renameSyncImpl,
    platform: options.platform,
    env: options.env
  })

  if (!applied.ok) {
    return {
      ok: false,
      updated: false,
      checkOnly: false,
      currentVersion: check.currentVersion,
      latestVersion: check.latestVersion,
      targetSlug: check.targetSlug,
      targetPath: targetBinaryPath,
      code: applied.code,
      message: applied.error
    }
  }

  return {
    ok: true,
    updated: true,
    checkOnly: false,
    currentVersion: check.currentVersion,
    latestVersion: applied.newVersion,
    targetSlug: check.targetSlug,
    targetPath: applied.targetPath,
    sha256: applied.sha256,
    bytesWritten: applied.bytesWritten,
    message: `Updated Psionic Code v${applied.previousVersion} -> v${applied.newVersion} at ${applied.targetPath} (sha256:${applied.sha256.slice(0, 12)}…, ${applied.bytesWritten} bytes).`
  }
}

export interface RunUpdateCliOptions extends RunSelfUpdateOptions {
  readonly json?: boolean | undefined
}

export async function runUpdateCli(options: RunUpdateCliOptions = {}): Promise<number> {
  const result = await runSelfUpdate(options)
  if (options.json) {
    process.stdout.write(`${JSON.stringify(result)}\n`)
  } else {
    const stream = result.ok ? process.stdout : process.stderr
    stream.write(`${result.message}\n`)
  }
  return result.ok ? 0 : 1
}
