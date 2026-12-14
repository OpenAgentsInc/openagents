import { execFile } from "node:child_process"
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { inflateRawSync } from "node:zlib"
import { Data, Context, Effect, Layer, Schema } from "effect"
import {
  ACP_REGISTRY_PLATFORM_TARGETS,
  AcpRegistryCatalog,
  BUILTIN_RUNTIME_PRESETS,
  KNOWN_AGENT_EXTENSIONS,
  resolveKnownAgentExtension,
  type AcpDistributionKind,
  type AcpRegistryAgent,
  type AcpRegistryBinaryTarget,
  type AcpRegistryDiffAgentSummary,
  type AcpRegistryDistribution,
  type AcpRegistryPlatformTarget,
  type AcpRegistryVersionUpdate,
  type AcpRegistryWhatsNewResult,
  type AcpReleaseChannel,
  type AcpStdioTransportConfig,
  type BuiltinRuntimePreset,
  type ResolvedKnownAgentExtension
} from "@openagentsinc/shared/agent-runtimes.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { redactProviderSecrets, validateProviderBaseUrl } from "@openagentsinc/shared/provider-security.ts"
import bundledSnapshotRaw from "./acp-registry-snapshot.json"
import { buildChildProcessEnv } from "./ServerEnvConfig.ts"

const execFileAsync = promisify(execFile)

export const OFFICIAL_ACP_REGISTRY_URL =
  "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json"

const DEFAULT_CATALOG_TTL_MS = 15 * 60_000
const DEFAULT_FETCH_TIMEOUT_MS = 12_000
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024 // 512 MiB
const MAX_EXTRACTED_ENTRIES = 4096
const MAX_EXTRACTED_TOTAL_BYTES = 768 * 1024 * 1024 // 768 MiB

export type AcpRegistryErrorCode =
  | "fetch_failed"
  | "invalid_catalog"
  | "agent_not_found"
  | "unsupported_platform"
  | "unsafe_archive_url"
  | "download_failed"
  | "extraction_failed"
  | "unsafe_archive_path"
  | "invalid_local_command"

export class AcpRegistryError extends Data.TaggedError("AcpRegistryError")<{
  readonly code: AcpRegistryErrorCode
  readonly status: number
  readonly message: string
}> {
  constructor(message: string, code: AcpRegistryErrorCode = "fetch_failed", status = 500) {
    super({ message, code, status })
  }
}

export class AcpRegistryChecksumError extends Data.TaggedError("AcpRegistryChecksumError")<{
  readonly code: "checksum_mismatch"
  readonly status: 422
  readonly agentId: string
  readonly archiveUrl: string
  readonly expectedSha256: string
  readonly actualSha256: string
  readonly message: string
}> {
  constructor(opts: {
    readonly agentId: string
    readonly archiveUrl: string
    readonly expectedSha256: string
    readonly actualSha256: string
  }) {
    super({
      ...opts,
      code: "checksum_mismatch",
      status: 422,
      message: `SHA-256 checksum mismatch for ACP agent "${opts.agentId}": expected ${opts.expectedSha256}, got ${opts.actualSha256}.`
    })
  }
}

export type AcpRegistryInstallError = AcpRegistryError | AcpRegistryChecksumError

export interface AcpRegistryCatalogResult {
  readonly catalog: AcpRegistryCatalog
  readonly source: "cdn" | "snapshot"
  readonly fetchedAtMs: number
}

export interface ResolveDistributionOptions {
  readonly platformKey?: AcpRegistryPlatformTarget | undefined
  readonly preferDistribution?: AcpDistributionKind | undefined
  readonly channel?: AcpReleaseChannel | undefined
  readonly extraArgs?: ReadonlyArray<string> | undefined
  readonly extraEnv?: Readonly<Record<string, string>> | undefined
  readonly profile?: string | undefined
}

export interface ResolvedAcpDistributionPlan {
  readonly agentId: string
  readonly version: string
  readonly channel: AcpReleaseChannel
  readonly kind: AcpDistributionKind
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly env: Readonly<Record<string, string>>
  readonly platformKey?: AcpRegistryPlatformTarget | undefined
  readonly archiveUrl?: string | undefined
  readonly sha256?: string | undefined
  readonly relativeCmd?: string | undefined
  readonly packageSpec?: string | undefined
  readonly requiresInstall: boolean
  readonly extension?: ResolvedKnownAgentExtension | undefined
}

export interface InstallDistributionOptions extends ResolveDistributionOptions {
  readonly installRoot?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly allowInsecureTestUrls?: boolean | undefined
  readonly secretResolver?: ((key: string) => Effect.Effect<string | undefined>) | undefined
  readonly envSecretKeys?: ReadonlyArray<string> | undefined
}

export interface InstalledAcpLaunchSpec {
  readonly agentId: string
  readonly version: string
  readonly distributionKind: AcpDistributionKind
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly env: Readonly<Record<string, string>>
  readonly installedPath: string | null
  readonly verifiedSha256: string | null
  readonly fromCache: boolean
  readonly extension?: ResolvedKnownAgentExtension | undefined
}

export interface ResolvedLocalAcpLaunchSpec {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd?: string | undefined
  readonly env: Readonly<Record<string, string>>
  readonly unresolvedSecretKeys: ReadonlyArray<string>
  readonly extension?: ResolvedKnownAgentExtension | undefined
}

export interface AcpRegistryServiceConfig {
  readonly registryUrl?: string | undefined
  readonly ttlMs?: number | undefined
  readonly fetchTimeoutMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly offlineOnly?: boolean | undefined
  readonly defaultInstallRoot?: string | undefined
  readonly allowInsecureTestUrls?: boolean | undefined
}

export interface AcpRegistryServiceApi {
  readonly getCatalog: (opts?: {
    readonly forceRefresh?: boolean | undefined
  }) => Effect.Effect<AcpRegistryCatalogResult>
  readonly listAgents: (opts?: {
    readonly forceRefresh?: boolean | undefined
  }) => Effect.Effect<ReadonlyArray<AcpRegistryAgent>>
  readonly searchAgents: (
    query: string,
    opts?: { readonly forceRefresh?: boolean | undefined }
  ) => Effect.Effect<ReadonlyArray<AcpRegistryAgent>>
  readonly getAgent: (
    id: string,
    opts?: { readonly forceRefresh?: boolean | undefined }
  ) => Effect.Effect<AcpRegistryAgent | null>
  readonly listPresets: () => ReadonlyArray<BuiltinRuntimePreset>
  readonly resolveDistributionForPlatform: (
    agent: AcpRegistryAgent,
    opts?: ResolveDistributionOptions
  ) => Effect.Effect<ResolvedAcpDistributionPlan, AcpRegistryError>
  readonly installDistribution: (
    agent: AcpRegistryAgent,
    opts?: InstallDistributionOptions
  ) => Effect.Effect<InstalledAcpLaunchSpec, AcpRegistryInstallError>
  readonly resolveLocalAcpLaunch: (
    config: AcpStdioTransportConfig,
    opts?: {
      readonly profile?: string | undefined
      readonly presetId?: string | undefined
      readonly secretResolver?: ((key: string) => Effect.Effect<string | undefined>) | undefined
    }
  ) => Effect.Effect<ResolvedLocalAcpLaunchSpec, AcpRegistryError>
  readonly checkWhatsNew: (opts?: {
    readonly accountId?: string | undefined
    readonly forceRefresh?: boolean | undefined
    readonly candidateCatalog?: AcpRegistryCatalog | undefined
    readonly baselineCatalog?: AcpRegistryCatalog | undefined
    readonly recordSeen?: boolean | undefined
  }) => Effect.Effect<AcpRegistryWhatsNewResult, AcpRegistryError>
}

// ---- Deterministic ACP Registry Diff Helpers (#56 / ADE-8) ----

export const computeAcpRegistryCatalogDigest = (catalog: AcpRegistryCatalog): string => {
  const canonical = [...catalog.agents]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((a) => `${a.id}@${a.version}`)
    .join("\n")
  return createHash("sha256").update(`acp-registry-v1:${canonical}`, "utf8").digest("hex")
}

export const diffAcpRegistryCatalogs = (
  baseline: AcpRegistryCatalog,
  latest: AcpRegistryCatalog
): {
  readonly addedAgents: Array<AcpRegistryDiffAgentSummary>
  readonly updatedVersions: Array<AcpRegistryVersionUpdate>
  readonly removedAgents: Array<AcpRegistryDiffAgentSummary>
  readonly totalCount: number
  readonly baselineDigest: string
  readonly latestDigest: string
  readonly upToDate: boolean
} => {
  const baselineById = new Map<string, AcpRegistryAgent>()
  for (const agent of baseline.agents) {
    baselineById.set(agent.id, agent)
  }
  const latestById = new Map<string, AcpRegistryAgent>()
  for (const agent of latest.agents) {
    latestById.set(agent.id, agent)
  }

  const addedAgents: Array<AcpRegistryDiffAgentSummary> = []
  const updatedVersions: Array<AcpRegistryVersionUpdate> = []
  const removedAgents: Array<AcpRegistryDiffAgentSummary> = []

  for (const [id, nextAgent] of latestById.entries()) {
    const prev = baselineById.get(id)
    if (!prev) {
      addedAgents.push({
        id: nextAgent.id,
        name: nextAgent.name,
        version: nextAgent.version,
        description: nextAgent.description
      })
    } else if (prev.version !== nextAgent.version) {
      updatedVersions.push({
        id: nextAgent.id,
        name: nextAgent.name,
        previousVersion: prev.version,
        nextVersion: nextAgent.version
      })
    }
  }

  for (const [id, prevAgent] of baselineById.entries()) {
    if (!latestById.has(id)) {
      removedAgents.push({
        id: prevAgent.id,
        name: prevAgent.name,
        version: prevAgent.version,
        description: prevAgent.description
      })
    }
  }

  addedAgents.sort((a, b) => a.id.localeCompare(b.id))
  updatedVersions.sort((a, b) => a.id.localeCompare(b.id))
  removedAgents.sort((a, b) => a.id.localeCompare(b.id))

  const baselineDigest = computeAcpRegistryCatalogDigest(baseline)
  const latestDigest = computeAcpRegistryCatalogDigest(latest)
  const upToDate =
    addedAgents.length === 0 &&
    updatedVersions.length === 0 &&
    removedAgents.length === 0

  return {
    addedAgents,
    updatedVersions,
    removedAgents,
    totalCount: latestById.size,
    baselineDigest,
    latestDigest,
    upToDate
  }
}

// ---- Pure Platform & Integrity Helpers ----

const isLinuxMusl = (): boolean => {
  if (process.platform !== "linux") return false
  try {
    const report = process.report?.getReport?.() as
      | { readonly header?: { readonly glibcVersionRuntime?: unknown } }
      | undefined
    if (report && report.header) {
      return !report.header.glibcVersionRuntime
    }
  } catch (err) {
    recordNonFatalError("AcpRegistryService", err, "process-report-musl")
  }
  try {
    const libs = fsSync.readdirSync("/lib")
    return libs.some((f) => f.startsWith("ld-musl-"))
  } catch {
    return false
  }
}

export const detectHostPlatformTarget = (
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  musl?: boolean
): AcpRegistryPlatformTarget => {
  const isArm = arch === "arm64" || arch === "aarch64"
  if (platform === "darwin") {
    return isArm ? "darwin-aarch64" : "darwin-x86_64"
  }
  if (platform === "win32") {
    return isArm ? "windows-aarch64" : "windows-x86_64"
  }
  const useMusl = musl !== undefined ? musl : isLinuxMusl()
  if (isArm) {
    return useMusl ? "linux-aarch64-musl" : "linux-aarch64"
  }
  return useMusl ? "linux-x86_64-musl" : "linux-x86_64"
}

export const computeSha256Hex = (data: Uint8Array): string =>
  createHash("sha256").update(data).digest("hex")

export const verifySha256Hex = (actualHex: string, expectedHex: string): boolean => {
  const a = Buffer.from(actualHex.trim().toLowerCase(), "utf8")
  const b = Buffer.from(expectedHex.trim().toLowerCase(), "utf8")
  if (a.length !== 64 || b.length !== 64) return false
  return timingSafeEqual(a, b)
}

const isSafeArchiveEntryPath = (rawEntry: string): boolean => {
  if (!rawEntry || rawEntry.includes("\0")) return false
  const normalized = rawEntry.replaceAll("\\", "/")
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) return false
  const segments = normalized.split("/")
  for (const seg of segments) {
    if (seg === "..") return false
  }
  return true
}

const resolveSafeChildPath = (baseDir: string, relativePath: string): string | null => {
  const cleanRel = relativePath.replaceAll("\\", "/").replace(/^\.\//, "")
  if (!isSafeArchiveEntryPath(cleanRel)) return null
  const baseResolved = path.resolve(baseDir)
  const targetResolved = path.resolve(baseResolved, cleanRel)
  if (targetResolved === baseResolved || !targetResolved.startsWith(`${baseResolved}${path.sep}`)) {
    return null
  }
  return targetResolved
}

const assertNoEscapingSymlinks = async (rootDir: string): Promise<void> => {
  const realRoot = await fs.realpath(rootDir)
  const stack: Array<string> = [realRoot]
  let count = 0
  while (stack.length > 0) {
    const dir = stack.pop()!
    const entries = await fs.readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      count += 1
      if (count > MAX_EXTRACTED_ENTRIES * 2) {
        throw new AcpRegistryError("Archive exceeds maximum entry count.", "unsafe_archive_path", 422)
      }
      const full = path.join(dir, entry.name)
      const st = await fs.lstat(full)
      if (st.isSymbolicLink()) {
        const realTarget = await fs.realpath(full).catch(() => "")
        if (
          !realTarget ||
          (realTarget !== realRoot && !realTarget.startsWith(`${realRoot}${path.sep}`))
        ) {
          throw new AcpRegistryError(
            `Archive contains symlink escaping extraction directory: ${entry.name}`,
            "unsafe_archive_path",
            422
          )
        }
      } else if (st.isDirectory()) {
        stack.push(full)
      }
    }
  }
}

/**
 * Pure-Node safe ZIP extractor (supports stored=0 & deflate=8 entries, rejects
 * zip-slip path traversal, symlinks, and oversized archives).
 */
const extractZipSafely = async (zipBuf: Buffer, destDir: string): Promise<void> => {
  // Locate End of Central Directory record (0x06054b50) from the tail
  const minEocdSize = 22
  const maxSearch = Math.min(zipBuf.length, 65_557)
  let eocdOffset = -1
  for (let i = zipBuf.length - minEocdSize; i >= zipBuf.length - maxSearch; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) {
    throw new AcpRegistryError("Invalid ZIP archive: missing EOCD signature.", "extraction_failed", 422)
  }

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10)
  const cdSize = zipBuf.readUInt32LE(eocdOffset + 12)
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16)
  if (totalEntries > MAX_EXTRACTED_ENTRIES) {
    throw new AcpRegistryError("ZIP archive exceeds maximum entry limit.", "unsafe_archive_path", 422)
  }
  if (cdOffset + cdSize > zipBuf.length) {
    throw new AcpRegistryError("Invalid ZIP archive: corrupt central directory.", "extraction_failed", 422)
  }

  let offset = cdOffset
  let totalExtractedBytes = 0

  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > zipBuf.length || zipBuf.readUInt32LE(offset) !== 0x02014b50) {
      throw new AcpRegistryError("Invalid ZIP central directory entry.", "extraction_failed", 422)
    }
    const compressionMethod = zipBuf.readUInt16LE(offset + 10)
    const compressedSize = zipBuf.readUInt32LE(offset + 20)
    const uncompressedSize = zipBuf.readUInt32LE(offset + 24)
    const fileNameLen = zipBuf.readUInt16LE(offset + 28)
    const extraLen = zipBuf.readUInt16LE(offset + 30)
    const commentLen = zipBuf.readUInt16LE(offset + 32)
    const externalAttrs = zipBuf.readUInt32LE(offset + 38)
    const localHeaderOffset = zipBuf.readUInt32LE(offset + 42)
    const fileName = zipBuf.subarray(offset + 46, offset + 46 + fileNameLen).toString("utf8")
    offset += 46 + fileNameLen + extraLen + commentLen

    // Reject symlinks in ZIP (POSIX mode bits in upper 16 bits of external attributes)
    const unixMode = (externalAttrs >>> 16) & 0xffff
    if ((unixMode & 0o170000) === 0o120000) {
      throw new AcpRegistryError(
        `ZIP archive contains disallowed symlink entry: ${fileName}`,
        "unsafe_archive_path",
        422
      )
    }

    if (!isSafeArchiveEntryPath(fileName)) {
      throw new AcpRegistryError(
        `ZIP archive contains unsafe entry path (zip-slip blocked): ${fileName}`,
        "unsafe_archive_path",
        422
      )
    }

    const cleanName = fileName.replaceAll("\\", "/")
    if (cleanName.endsWith("/")) {
      const dirTarget = resolveSafeChildPath(destDir, cleanName.slice(0, -1))
      if (!dirTarget) {
        throw new AcpRegistryError(
          `ZIP archive directory escapes target root: ${fileName}`,
          "unsafe_archive_path",
          422
        )
      }
      await fs.mkdir(dirTarget, { recursive: true })
      continue
    }

    const targetPath = resolveSafeChildPath(destDir, cleanName)
    if (!targetPath) {
      throw new AcpRegistryError(
        `ZIP archive entry escapes target root: ${fileName}`,
        "unsafe_archive_path",
        422
      )
    }

    if (
      localHeaderOffset + 30 > zipBuf.length ||
      zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50
    ) {
      throw new AcpRegistryError("Invalid ZIP local file header.", "extraction_failed", 422)
    }
    const localNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > zipBuf.length) {
      throw new AcpRegistryError("Truncated ZIP entry payload.", "extraction_failed", 422)
    }

    totalExtractedBytes += uncompressedSize
    if (totalExtractedBytes > MAX_EXTRACTED_TOTAL_BYTES) {
      throw new AcpRegistryError("ZIP archive exceeds maximum extracted size.", "extraction_failed", 422)
    }

    const rawSlice = zipBuf.subarray(dataStart, dataEnd)
    let fileBytes: Buffer
    if (compressionMethod === 0) {
      fileBytes = rawSlice
    } else if (compressionMethod === 8) {
      fileBytes = inflateRawSync(rawSlice)
    } else {
      throw new AcpRegistryError(
        `Unsupported ZIP compression method ${compressionMethod} for entry ${fileName}.`,
        "extraction_failed",
        422
      )
    }

    await fs.mkdir(path.dirname(targetPath), { recursive: true })
    await fs.writeFile(targetPath, fileBytes)
    if (process.platform !== "win32" && unixMode !== 0) {
      const perms = unixMode & 0o777
      if (perms !== 0) {
        await fs.chmod(targetPath, perms).catch((err) => {
          recordNonFatalError("AcpRegistryService", err, "zip-chmod")
        })
      }
    }
  }
}

const detectArchiveFormat = (
  archiveUrl: string
): "tar.gz" | "tar.bz2" | "zip" | "raw" => {
  let pathname = archiveUrl
  try {
    pathname = new URL(archiveUrl).pathname
  } catch (err) {
    recordNonFatalError("AcpRegistryService", err, "detectArchiveFormat-url")
  }
  const lower = pathname.toLowerCase()
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return "tar.gz"
  if (lower.endsWith(".tar.bz2") || lower.endsWith(".tbz2")) return "tar.bz2"
  if (lower.endsWith(".zip")) return "zip"
  return "raw"
}

const extractTarSafely = async (
  archivePath: string,
  destDir: string,
  format: "tar.gz" | "tar.bz2"
): Promise<void> => {
  const listFlag = format === "tar.bz2" ? "-tjf" : "-tzf"
  const extractFlag = format === "tar.bz2" ? "-xjf" : "-xzf"

  const { stdout } = await execFileAsync("tar", [listFlag, archivePath], {
    maxBuffer: 16 * 1024 * 1024
  })
  const entries = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  if (entries.length > MAX_EXTRACTED_ENTRIES) {
    throw new AcpRegistryError("Tar archive exceeds maximum entry count.", "unsafe_archive_path", 422)
  }
  for (const entry of entries) {
    if (!isSafeArchiveEntryPath(entry)) {
      throw new AcpRegistryError(
        `Tar archive contains unsafe entry path (path traversal blocked): ${entry}`,
        "unsafe_archive_path",
        422
      )
    }
  }

  await execFileAsync("tar", [extractFlag, archivePath, "-C", destDir], {
    maxBuffer: 16 * 1024 * 1024
  })
  await assertNoEscapingSymlinks(destDir)
}

const validateArchiveDownloadUrl = (
  archiveUrl: string,
  allowInsecureTestUrls: boolean
): void => {
  if (allowInsecureTestUrls) {
    let parsed: URL
    try {
      parsed = new URL(archiveUrl)
    } catch {
      throw new AcpRegistryError(`Invalid archive URL: ${archiveUrl}`, "unsafe_archive_url", 400)
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new AcpRegistryError(
        `Archive URL must use http or https: ${archiveUrl}`,
        "unsafe_archive_url",
        400
      )
    }
    return
  }
  let parsed: URL
  try {
    parsed = new URL(archiveUrl)
  } catch {
    throw new AcpRegistryError(`Invalid archive URL: ${archiveUrl}`, "unsafe_archive_url", 400)
  }
  // Allow query strings on official CDN/lookaside URLs (e.g. Muse Code lookaside.facebook.com?...)
  // while strictly checking public HTTPS host via validateProviderBaseUrl on origin + pathname.
  const checked = validateProviderBaseUrl(`${parsed.origin}${parsed.pathname}`)
  if (!checked.ok) {
    throw new AcpRegistryError(
      `Archive URL rejected by SSRF guard: ${checked.message}`,
      "unsafe_archive_url",
      400
    )
  }
}

const decodeBundledCatalog = (): AcpRegistryCatalog => {
  const decoded = Schema.decodeUnknownSync(AcpRegistryCatalog)(bundledSnapshotRaw)
  return decoded
}

export const BUNDLED_ACP_REGISTRY_CATALOG: AcpRegistryCatalog = decodeBundledCatalog()

const selectDistribution = (
  agent: AcpRegistryAgent,
  opts?: ResolveDistributionOptions
): {
  readonly version: string
  readonly channel: AcpReleaseChannel
  readonly distribution: AcpRegistryDistribution
} => {
  if (opts?.channel === "preview" && agent.preview !== undefined) {
    return {
      version: agent.preview.version,
      channel: "preview",
      distribution: agent.preview.distribution
    }
  }
  return {
    version: agent.version,
    channel: "stable",
    distribution: agent.distribution
  }
}

export const resolveAgentDistributionPlan = (
  agent: AcpRegistryAgent,
  opts?: ResolveDistributionOptions
): Effect.Effect<ResolvedAcpDistributionPlan, AcpRegistryError> =>
  Effect.gen(function*() {
    const platformKey = opts?.platformKey ?? detectHostPlatformTarget()
    if (!ACP_REGISTRY_PLATFORM_TARGETS.includes(platformKey)) {
      return yield* Effect.fail(
        new AcpRegistryError(
          `Unsupported platform target "${String(platformKey)}".`,
          "unsupported_platform",
          400
        )
      )
    }

    const { channel, distribution, version } = selectDistribution(agent, opts)
    const binaryTarget: AcpRegistryBinaryTarget | undefined = distribution.binary?.[platformKey]
    const npxTarget = distribution.npx
    const uvxTarget = distribution.uvx

    const order: Array<AcpDistributionKind> =
      opts?.preferDistribution === "npx"
        ? ["npx", "binary", "uvx"]
        : opts?.preferDistribution === "uvx"
          ? ["uvx", "binary", "npx"]
          : opts?.preferDistribution === "binary"
            ? ["binary", "npx", "uvx"]
            : ["binary", "npx", "uvx"]

    let chosen: AcpDistributionKind | null = null
    for (const candidate of order) {
      if (candidate === "binary" && binaryTarget !== undefined) {
        chosen = "binary"
        break
      }
      if (candidate === "npx" && npxTarget !== undefined) {
        chosen = "npx"
        break
      }
      if (candidate === "uvx" && uvxTarget !== undefined) {
        chosen = "uvx"
        break
      }
    }

    if (chosen === null) {
      return yield* Effect.fail(
        new AcpRegistryError(
          `ACP Registry agent "${agent.id}" has no supported distribution for platform "${platformKey}".`,
          "unsupported_platform",
          422
        )
      )
    }

    if (chosen === "binary" && binaryTarget !== undefined) {
      const ext = resolveKnownAgentExtension(agent.id, {
        profile: opts?.profile,
        baseArgs: binaryTarget.args,
        extraArgs: opts?.extraArgs,
        baseEnv: binaryTarget.env,
        extraEnv: opts?.extraEnv
      })
      const args = ext
        ? [...ext.args]
        : [...(binaryTarget.args ?? []), ...(opts?.extraArgs ?? [])]
      const env: Record<string, string> = ext
        ? { ...ext.env }
        : { ...(binaryTarget.env ?? {}), ...(opts?.extraEnv ?? {}) }

      return {
        agentId: agent.id,
        version,
        channel,
        kind: "binary",
        command: binaryTarget.cmd,
        args,
        env,
        platformKey,
        archiveUrl: binaryTarget.archive,
        ...(binaryTarget.sha256 !== undefined ? { sha256: binaryTarget.sha256 } : {}),
        relativeCmd: binaryTarget.cmd,
        requiresInstall: true,
        ...(ext !== null ? { extension: ext } : {})
      }
    }

    if (chosen === "npx" && npxTarget !== undefined) {
      const ext = resolveKnownAgentExtension(agent.id, {
        profile: opts?.profile,
        baseArgs: npxTarget.args,
        extraArgs: opts?.extraArgs,
        baseEnv: npxTarget.env,
        extraEnv: opts?.extraEnv
      })
      const trailingArgs = ext
        ? [...ext.args]
        : [...(npxTarget.args ?? []), ...(opts?.extraArgs ?? [])]
      const env: Record<string, string> = ext
        ? { ...ext.env }
        : { ...(npxTarget.env ?? {}), ...(opts?.extraEnv ?? {}) }

      return {
        agentId: agent.id,
        version,
        channel,
        kind: "npx",
        command: "npx",
        args: ["-y", npxTarget.package, ...trailingArgs],
        env,
        platformKey,
        packageSpec: npxTarget.package,
        requiresInstall: false,
        ...(ext !== null ? { extension: ext } : {})
      }
    }

    if (chosen === "uvx" && uvxTarget !== undefined) {
      const ext = resolveKnownAgentExtension(agent.id, {
        profile: opts?.profile,
        baseArgs: uvxTarget.args,
        extraArgs: opts?.extraArgs,
        baseEnv: uvxTarget.env,
        extraEnv: opts?.extraEnv
      })
      const trailingArgs = ext
        ? [...ext.args]
        : [...(uvxTarget.args ?? []), ...(opts?.extraArgs ?? [])]
      const env: Record<string, string> = ext
        ? { ...ext.env }
        : { ...(uvxTarget.env ?? {}), ...(opts?.extraEnv ?? {}) }

      return {
        agentId: agent.id,
        version,
        channel,
        kind: "uvx",
        command: "uvx",
        args: [uvxTarget.package, ...trailingArgs],
        env,
        platformKey,
        packageSpec: uvxTarget.package,
        requiresInstall: false,
        ...(ext !== null ? { extension: ext } : {})
      }
    }

    return yield* Effect.fail(
      new AcpRegistryError(
        `Unable to resolve distribution for ACP Registry agent "${agent.id}".`,
        "unsupported_platform",
        422
      )
    )
  })

const resolveSecretsIntoEnv = (
  baseEnv: Readonly<Record<string, string>>,
  secretKeys: ReadonlyArray<string> | undefined,
  secretResolver: ((key: string) => Effect.Effect<string | undefined>) | undefined
): Effect.Effect<{
  readonly env: Record<string, string>
  readonly unresolvedSecretKeys: Array<string>
}> =>
  Effect.gen(function*() {
    const env: Record<string, string> = { ...baseEnv }
    const unresolvedSecretKeys: Array<string> = []
    if (!secretKeys || secretKeys.length === 0) {
      return { env, unresolvedSecretKeys }
    }
    for (const key of secretKeys) {
      const cleanKey = key.trim()
      if (!cleanKey) continue
      if (secretResolver) {
        const resolved = yield* secretResolver(cleanKey)
        if (typeof resolved === "string" && resolved.length > 0) {
          env[cleanKey] = resolved
          continue
        }
      }
      unresolvedSecretKeys.push(cleanKey)
    }
    return { env, unresolvedSecretKeys }
  })

const fetchWithTimeout = async (
  fetchFn: typeof fetch,
  url: string,
  timeoutMs: number
): Promise<Response> =>
  await fetchFn(url, {
    method: "GET",
    headers: { accept: "application/json, application/octet-stream, */*" },
    signal: AbortSignal.timeout(timeoutMs)
  })

const buildService = (config: AcpRegistryServiceConfig = {}): AcpRegistryServiceApi => {
  const registryUrl = (config.registryUrl ?? OFFICIAL_ACP_REGISTRY_URL).trim()
  const ttlMs = config.ttlMs ?? DEFAULT_CATALOG_TTL_MS
  const fetchTimeoutMs = config.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS
  const fetchFn = config.fetchImpl ?? globalThis.fetch
  const offlineOnly = config.offlineOnly === true
  const defaultInstallRoot =
    config.defaultInstallRoot ?? path.join(os.homedir(), ".openagents", "acp-runtimes")
  const allowInsecureTestUrls = config.allowInsecureTestUrls === true

  let cached: AcpRegistryCatalogResult | null = null
  const lastSeenCatalogByAccount = new Map<string, AcpRegistryCatalog>()

  const getCatalog: AcpRegistryServiceApi["getCatalog"] = (opts) =>
    Effect.gen(function*() {
      const now = Date.now()
      if (
        !opts?.forceRefresh &&
        cached !== null &&
        now - cached.fetchedAtMs < ttlMs
      ) {
        return cached
      }

      if (offlineOnly) {
        const snap: AcpRegistryCatalogResult = {
          catalog: BUNDLED_ACP_REGISTRY_CATALOG,
          source: "snapshot",
          fetchedAtMs: now
        }
        cached = snap
        return snap
      }

      const liveRes = yield* Effect.tryPromise({
        try: async () => {
          const res = await fetchWithTimeout(fetchFn, registryUrl, fetchTimeoutMs)
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`)
          }
          return (await res.json()) as unknown
        },
        catch: (err) => (err instanceof Error ? err.message : String(err))
      }).pipe(
        Effect.flatMap((raw) => Schema.decodeUnknownEffect(AcpRegistryCatalog)(raw)),
        Effect.result
      )

      if (liveRes._tag === "Success") {
        const liveResult: AcpRegistryCatalogResult = {
          catalog: liveRes.success,
          source: "cdn",
          fetchedAtMs: Date.now()
        }
        cached = liveResult
        return liveResult
      }

      const fallback: AcpRegistryCatalogResult = {
        catalog: BUNDLED_ACP_REGISTRY_CATALOG,
        source: "snapshot",
        fetchedAtMs: Date.now()
      }
      cached = fallback
      return fallback
    })

  const listAgents: AcpRegistryServiceApi["listAgents"] = (opts) =>
    getCatalog(opts).pipe(Effect.map((res) => res.catalog.agents))

  const searchAgents: AcpRegistryServiceApi["searchAgents"] = (query, opts) =>
    Effect.gen(function*() {
      const agents = yield* listAgents(opts)
      const q = query.trim().toLowerCase()
      if (q.length === 0) return agents
      return agents.filter((a) => {
        if (a.id.toLowerCase().includes(q)) return true
        if (a.name.toLowerCase().includes(q)) return true
        if (a.description.toLowerCase().includes(q)) return true
        if (a.authors?.some((author) => author.toLowerCase().includes(q))) return true
        return false
      })
    })

  const getAgent: AcpRegistryServiceApi["getAgent"] = (id, opts) =>
    Effect.gen(function*() {
      const cleanId = id.trim().toLowerCase()
      if (!cleanId) return null
      const agents = yield* listAgents(opts)
      return agents.find((a) => a.id.toLowerCase() === cleanId) ?? null
    })

  const installDistribution: AcpRegistryServiceApi["installDistribution"] = (agent, opts) =>
    Effect.gen(function*() {
      const plan = yield* resolveAgentDistributionPlan(agent, opts)
      const { env: mergedEnv } = yield* resolveSecretsIntoEnv(
        plan.env,
        opts?.envSecretKeys,
        opts?.secretResolver
      )

      if (plan.kind === "npx" || plan.kind === "uvx") {
        return {
          agentId: plan.agentId,
          version: plan.version,
          distributionKind: plan.kind,
          command: plan.command,
          args: plan.args,
          env: mergedEnv,
          installedPath: null,
          verifiedSha256: null,
          fromCache: false,
          ...(plan.extension !== undefined ? { extension: plan.extension } : {})
        }
      }

      const archiveUrl = plan.archiveUrl
      const relativeCmd = plan.relativeCmd
      const platformKey = plan.platformKey
      if (!archiveUrl || !relativeCmd || !platformKey) {
        return yield* Effect.fail(
          new AcpRegistryError(
            `Incomplete binary distribution metadata for "${agent.id}".`,
            "unsupported_platform",
            422
          )
        )
      }

      const installRoot = path.resolve(opts?.installRoot ?? defaultInstallRoot)
      const activeFetch = opts?.fetchImpl ?? fetchFn
      const allowInsecure = opts?.allowInsecureTestUrls ?? allowInsecureTestUrls

      const finalDir = path.join(installRoot, plan.agentId, plan.version, platformKey)
      const cachedExecutable = resolveSafeChildPath(finalDir, relativeCmd)
      if (!cachedExecutable) {
        return yield* Effect.fail(
          new AcpRegistryError(
            `Unsafe executable path "${relativeCmd}" for ACP agent "${agent.id}".`,
            "unsafe_archive_path",
            422
          )
        )
      }

      // Check existing verified install cache first
      const cacheHit = yield* Effect.tryPromise({
        try: async () => {
          const st = await fs.stat(cachedExecutable)
          return st.isFile()
        },
        catch: () => false
      }).pipe(Effect.orElseSucceed(() => false))

      if (cacheHit) {
        return {
          agentId: plan.agentId,
          version: plan.version,
          distributionKind: "binary",
          command: cachedExecutable,
          args: plan.args,
          env: mergedEnv,
          installedPath: cachedExecutable,
          verifiedSha256: plan.sha256 ? plan.sha256.toLowerCase() : null,
          fromCache: true,
          ...(plan.extension !== undefined ? { extension: plan.extension } : {})
        }
      }

      // Download, verify SHA-256 strictly, extract safely into staging, then atomically promote
      return yield* Effect.tryPromise({
        try: async (): Promise<InstalledAcpLaunchSpec> => {
          validateArchiveDownloadUrl(archiveUrl, allowInsecure)
          await fs.mkdir(installRoot, { recursive: true })
          const stagingId = `.staging-${plan.agentId}-${randomBytes(6).toString("hex")}`
          const stagingDir = path.join(installRoot, stagingId)
          const extractDir = path.join(stagingDir, "extract")
          await fs.mkdir(extractDir, { recursive: true })

          try {
            const res = await fetchWithTimeout(activeFetch, archiveUrl, Math.max(fetchTimeoutMs, 60_000))
            if (!res.ok) {
              throw new AcpRegistryError(
                redactProviderSecrets(
                  `Failed to download ACP binary for "${plan.agentId}" (HTTP ${res.status}).`
                ),
                "download_failed",
                502
              )
            }
            const arrBuf = await res.arrayBuffer()
            if (arrBuf.byteLength === 0 || arrBuf.byteLength > MAX_ARCHIVE_BYTES) {
              throw new AcpRegistryError(
                `Downloaded archive size (${arrBuf.byteLength} bytes) is out of allowed bounds.`,
                "download_failed",
                422
              )
            }
            const archiveBytes = Buffer.from(arrBuf)
            const actualSha256 = computeSha256Hex(archiveBytes)

            // Mandatory SHA-256 verification whenever specified in the registry manifest!
            if (plan.sha256 !== undefined) {
              if (!verifySha256Hex(actualSha256, plan.sha256)) {
                throw new AcpRegistryChecksumError({
                  agentId: plan.agentId,
                  archiveUrl,
                  expectedSha256: plan.sha256.toLowerCase(),
                  actualSha256
                })
              }
            }

            const format = detectArchiveFormat(archiveUrl)
            if (format === "zip") {
              await extractZipSafely(archiveBytes, extractDir)
            } else if (format === "tar.gz" || format === "tar.bz2") {
              const ext = format === "tar.bz2" ? ".tar.bz2" : ".tar.gz"
              const tmpArchivePath = path.join(stagingDir, `archive${ext}`)
              await fs.writeFile(tmpArchivePath, archiveBytes)
              await extractTarSafely(tmpArchivePath, extractDir, format)
              await fs.rm(tmpArchivePath, { force: true }).catch((err) => {
                recordNonFatalError("AcpRegistryService", err, "rm-tmp-archive")
              })
            } else {
              // Raw executable binary (e.g. Muse Code)
              const rawTarget = resolveSafeChildPath(extractDir, relativeCmd)
              if (!rawTarget) {
                throw new AcpRegistryError(
                  `Unsafe raw binary path "${relativeCmd}" for "${plan.agentId}".`,
                  "unsafe_archive_path",
                  422
                )
              }
              await fs.mkdir(path.dirname(rawTarget), { recursive: true })
              await fs.writeFile(rawTarget, archiveBytes)
            }

            const stagedExec = resolveSafeChildPath(extractDir, relativeCmd)
            if (!stagedExec) {
              throw new AcpRegistryError(
                `Executable "${relativeCmd}" escapes staging directory.`,
                "unsafe_archive_path",
                422
              )
            }
            const execStat = await fs.stat(stagedExec).catch((err) => {
              recordNonFatalError("AcpRegistryService", err, "stat-staged-exec")
              return null
            })
            if (!execStat || !execStat.isFile()) {
              throw new AcpRegistryError(
                `Extracted archive for "${plan.agentId}" did not contain expected executable "${relativeCmd}".`,
                "extraction_failed",
                422
              )
            }
            const realExtractRoot = await fs.realpath(extractDir)
            const realStagedExec = await fs.realpath(stagedExec)
            if (!realStagedExec.startsWith(`${realExtractRoot}${path.sep}`)) {
              throw new AcpRegistryError(
                `Resolved executable escapes extraction directory.`,
                "unsafe_archive_path",
                422
              )
            }

            if (process.platform !== "win32") {
              await fs.chmod(stagedExec, 0o755)
            }

            await fs.mkdir(path.dirname(finalDir), { recursive: true })
            await fs.rm(finalDir, { recursive: true, force: true }).catch((err) => {
              recordNonFatalError("AcpRegistryService", err, "rm-existing-finalDir")
            })
            await fs.rename(extractDir, finalDir)

            const finalExec = resolveSafeChildPath(finalDir, relativeCmd)!
            return {
              agentId: plan.agentId,
              version: plan.version,
              distributionKind: "binary",
              command: finalExec,
              args: plan.args,
              env: mergedEnv,
              installedPath: finalExec,
              verifiedSha256: plan.sha256 ? plan.sha256.toLowerCase() : actualSha256,
              fromCache: false,
              ...(plan.extension !== undefined ? { extension: plan.extension } : {})
            }
          } finally {
            await fs.rm(stagingDir, { recursive: true, force: true }).catch((err) => {
              recordNonFatalError("AcpRegistryService", err, "rm-stagingDir")
            })
          }
        },
        catch: (err): AcpRegistryInstallError => {
          if (err instanceof AcpRegistryChecksumError || err instanceof AcpRegistryError) {
            return err
          }
          return new AcpRegistryError(
            redactProviderSecrets(
              `ACP binary install failed for "${plan.agentId}": ${err instanceof Error ? err.message : String(err)}`
            ),
            "extraction_failed",
            500
          )
        }
      })
    })

  const resolveLocalAcpLaunch: AcpRegistryServiceApi["resolveLocalAcpLaunch"] = (
    localConfig,
    opts
  ) =>
    Effect.gen(function*() {
      const command = localConfig.command.trim()
      if (command.length === 0 || command.includes("\0") || /[\r\n]/.test(command)) {
        return yield* Effect.fail(
          new AcpRegistryError(
            "Local ACP command must be a non-empty executable path or binary name.",
            "invalid_local_command",
            400
          )
        )
      }
      const presetKey = (opts?.presetId ?? path.basename(command)).trim().toLowerCase()
      const ext =
        presetKey in KNOWN_AGENT_EXTENSIONS
          ? resolveKnownAgentExtension(presetKey, {
              profile: opts?.profile,
              baseArgs: localConfig.args.length > 0 ? localConfig.args : undefined,
              baseEnv: localConfig.env
            })
          : null

      const args = ext ? [...ext.args] : [...localConfig.args]
      const baseEnv: Record<string, string> = ext
        ? { ...ext.env }
        : { ...(localConfig.env ?? {}) }

      const { env, unresolvedSecretKeys } = yield* resolveSecretsIntoEnv(
        baseEnv,
        localConfig.envSecretKeys,
        opts?.secretResolver
      )
      const cwd = localConfig.cwd?.trim() || undefined

      return {
        command,
        args,
        ...(cwd !== undefined ? { cwd } : {}),
        env,
        unresolvedSecretKeys,
        ...(ext !== null ? { extension: ext } : {})
      }
    })

  const checkWhatsNew: AcpRegistryServiceApi["checkWhatsNew"] = (opts) =>
    Effect.gen(function*() {
      const accountKey = (opts?.accountId ?? "__default__").trim() || "__default__"
      const baseline =
        opts?.baselineCatalog ??
        lastSeenCatalogByAccount.get(accountKey) ??
        BUNDLED_ACP_REGISTRY_CATALOG

      let latest: AcpRegistryCatalog
      let source: "cdn" | "snapshot" | "candidate"
      if (opts?.candidateCatalog !== undefined) {
        latest = opts.candidateCatalog
        source = "candidate"
      } else {
        const fetched = yield* getCatalog({ forceRefresh: opts?.forceRefresh !== false })
        latest = fetched.catalog
        source = fetched.source
      }

      const diff = diffAcpRegistryCatalogs(baseline, latest)
      if (opts?.recordSeen !== false) {
        lastSeenCatalogByAccount.set(accountKey, latest)
      }

      const checkedAtMs = Date.now()
      const summary = diff.upToDate
        ? `ACP Registry is up to date (${diff.totalCount} agents, digest ${diff.latestDigest.slice(0, 12)}).`
        : `ACP Registry delta: ${diff.addedAgents.length} added, ${diff.updatedVersions.length} updated, ${diff.removedAgents.length} removed (${diff.totalCount} total agents).`

      return {
        addedAgents: diff.addedAgents,
        updatedVersions: diff.updatedVersions,
        removedAgents: diff.removedAgents,
        totalCount: diff.totalCount,
        checkedAtMs,
        upToDate: diff.upToDate,
        baselineDigest: diff.baselineDigest,
        latestDigest: diff.latestDigest,
        source,
        summary
      }
    })

  return {
    getCatalog,
    listAgents,
    searchAgents,
    getAgent,
    listPresets: () => BUILTIN_RUNTIME_PRESETS,
    resolveDistributionForPlatform: resolveAgentDistributionPlan,
    installDistribution,
    resolveLocalAcpLaunch,
    checkWhatsNew
  }
}

export class AcpRegistryService extends Context.Service<
  AcpRegistryService,
  AcpRegistryServiceApi
>()("openagents/AcpRegistryService") {
  static readonly make = (config: AcpRegistryServiceConfig = {}): AcpRegistryServiceApi =>
    buildService(config)

  static readonly layer = (
    config: AcpRegistryServiceConfig = {}
  ): Layer.Layer<AcpRegistryService> =>
    Layer.sync(AcpRegistryService, () => AcpRegistryService.make(config))

  static readonly layerBundled: Layer.Layer<AcpRegistryService> = Layer.sync(
    AcpRegistryService,
    () => AcpRegistryService.make({ offlineOnly: true })
  )

  static readonly layerFromEnv: Layer.Layer<AcpRegistryService> = Layer.sync(
    AcpRegistryService,
    () => {
      const env = buildChildProcessEnv()
      const envUrl = (env["OA_ACP_REGISTRY_URL"] ?? "").trim()
      const offline =
        env["OA_ACP_REGISTRY_OFFLINE"] === "1" || env["OA_ACP_REGISTRY_OFFLINE"] === "true"
      return AcpRegistryService.make({
        ...(envUrl.length > 0 ? { registryUrl: envUrl } : {}),
        offlineOnly: offline
      })
    }
  )
}
