// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: acp-runtimes, #14322).
import { execFile } from "node:child_process"
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { inflateRawSync } from "node:zlib"
import { errCode, isObj } from "./bridge-types.ts"
import type { AccessSyncFn, ExistsSyncFn, StatSyncFn } from "./cli-and-chats.ts"
import {
  DESKTOP_ACP_RUNTIME_COMMAND_PREFIX,
  type ProbeLocalOpenWeightModelsOptions,
  formatHostGpuLabel,
  probeHostGpu,
  probeLocalOpenWeightModels,
  redactDesktopSecrets
} from "./constants-and-env.ts"

interface KnownAcpLocalBinary {
  readonly id: string
  readonly name: string
  readonly command: string
  readonly defaultArgs: ReadonlyArray<string>
  readonly defaultEnv?: Readonly<Record<string, string>> | undefined
}

const ACP_KNOWN_LOCAL_BINARIES: ReadonlyArray<KnownAcpLocalBinary> = [
  { id: "hermes", name: "Hermes Agent", command: "hermes", defaultArgs: ["acp"] },
  { id: "openclaw", name: "OpenClaw", command: "openclaw", defaultArgs: ["acp"] },
  { id: "devin", name: "Devin", command: "devin", defaultArgs: ["acp"] },
  {
    id: "muse-code",
    name: "Muse Code",
    command: "muse",
    defaultArgs: ["acp"],
    defaultEnv: { MUSE_EXPERIMENTAL_ACP: "on" }
  },
  { id: "opencode", name: "OpenCode", command: "opencode", defaultArgs: ["acp"] },
  { id: "cursor", name: "Cursor", command: "cursor-agent", defaultArgs: ["acp"] },
  { id: "goose", name: "goose", command: "goose", defaultArgs: ["acp"] },
  { id: "kiro", name: "Kiro CLI", command: "kiro-cli", defaultArgs: ["acp"] },
  { id: "gemini", name: "Gemini CLI", command: "gemini", defaultArgs: ["--acp"] }
]

const DESKTOP_ACP_MAX_ARCHIVE_BYTES = 512 * 1024 * 1024

const DESKTOP_ACP_MAX_EXTRACTED_ENTRIES = 4096

export const detectDesktopAcpPlatformTarget = (
  platform: string = process.platform,
  arch: string = process.arch,
  musl: boolean | undefined = undefined
): string => {
  const isArm = arch === "arm64" || arch === "aarch64"
  if (platform === "darwin") return isArm ? "darwin-aarch64" : "darwin-x86_64"
  if (platform === "win32") return isArm ? "windows-aarch64" : "windows-x86_64"
  let isMusl: boolean | undefined = musl
  if (isMusl === undefined && platform === "linux") {
    try {
      const report: unknown = process.report?.getReport?.()
      if (isObj(report) && isObj(report["header"])) {
        isMusl = !report["header"]["glibcVersionRuntime"]
      }
    } catch {
      isMusl = false
    }
  }
  if (isArm) return isMusl ? "linux-aarch64-musl" : "linux-aarch64"
  return isMusl ? "linux-x86_64-musl" : "linux-x86_64"
}

export const verifyDesktopArchiveSha256 = (
  bytes: Uint8Array,
  expectedSha256: string
): { readonly ok: boolean; readonly actualSha256: string; readonly expectedSha256: string } => {
  const actual = createHash("sha256").update(bytes).digest("hex")
  const expected = String(expectedSha256 || "").trim().toLowerCase()
  const a = Buffer.from(actual, "utf8")
  const b = Buffer.from(expected, "utf8")
  const ok = a.length === 64 && b.length === 64 && timingSafeEqual(a, b)
  return { ok, actualSha256: actual, expectedSha256: expected }
}

const isSafeDesktopArchiveEntry = (rawEntry: unknown): boolean => {
  if (!rawEntry || typeof rawEntry !== "string" || rawEntry.includes("\0")) return false
  const norm = rawEntry.replaceAll("\\", "/")
  if (norm.startsWith("/") || /^[a-zA-Z]:/.test(norm)) return false
  return norm.split("/").every((seg) => seg !== "..")
}

const resolveSafeDesktopExtractPath = (baseDir: string, relPath: string): string | null => {
  const cleanRel = String(relPath || "").replaceAll("\\", "/").replace(/^\.\//, "")
  if (!isSafeDesktopArchiveEntry(cleanRel)) return null
  const baseResolved = path.resolve(baseDir)
  const targetResolved = path.resolve(baseResolved, cleanRel)
  if (targetResolved === baseResolved || !targetResolved.startsWith(`${baseResolved}${path.sep}`)) {
    return null
  }
  return targetResolved
}

const execFileAsync = promisify(execFile)

const isFileAsync = async (targetPath: string): Promise<boolean> => {
  try {
    return (await fsp.stat(targetPath)).isFile()
  } catch {
    return false
  }
}

const extractDesktopZipSafely = async (zipBuf: Buffer, destDir: string): Promise<void> => {
  const minEocd = 22
  const maxSearch = Math.min(zipBuf.length, 65_557)
  let eocdOffset = -1
  for (let i = zipBuf.length - minEocd; i >= zipBuf.length - maxSearch; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) {
    throw Object.assign(new Error("Invalid ZIP archive: missing EOCD signature."), {
      code: "extraction_failed"
    })
  }
  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10)
  const cdSize = zipBuf.readUInt32LE(eocdOffset + 12)
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16)
  if (totalEntries > DESKTOP_ACP_MAX_EXTRACTED_ENTRIES || cdOffset + cdSize > zipBuf.length) {
    throw Object.assign(new Error("Invalid or oversized ZIP central directory."), {
      code: "unsafe_archive_path"
    })
  }
  let offset = cdOffset
  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > zipBuf.length || zipBuf.readUInt32LE(offset) !== 0x02014b50) {
      throw Object.assign(new Error("Invalid ZIP central directory entry."), {
        code: "extraction_failed"
      })
    }
    const method = zipBuf.readUInt16LE(offset + 10)
    const compSize = zipBuf.readUInt32LE(offset + 20)
    const nameLen = zipBuf.readUInt16LE(offset + 28)
    const extraLen = zipBuf.readUInt16LE(offset + 30)
    const commentLen = zipBuf.readUInt16LE(offset + 32)
    const extAttrs = zipBuf.readUInt32LE(offset + 38)
    const localOffset = zipBuf.readUInt32LE(offset + 42)
    const fileName = zipBuf.subarray(offset + 46, offset + 46 + nameLen).toString("utf8")
    offset += 46 + nameLen + extraLen + commentLen

    const unixMode = (extAttrs >>> 16) & 0xffff
    if ((unixMode & 0o170000) === 0o120000 || !isSafeDesktopArchiveEntry(fileName)) {
      throw Object.assign(new Error(`Unsafe ZIP archive entry blocked: ${fileName}`), {
        code: "unsafe_archive_path"
      })
    }
    const cleanName = fileName.replaceAll("\\", "/")
    if (cleanName.endsWith("/")) {
      const dirPath = resolveSafeDesktopExtractPath(destDir, cleanName.slice(0, -1))
      if (!dirPath) {
        throw Object.assign(new Error(`ZIP directory escapes target: ${fileName}`), {
          code: "unsafe_archive_path"
        })
      }
      await fsp.mkdir(dirPath, { recursive: true })
      continue
    }
    const targetPath = resolveSafeDesktopExtractPath(destDir, cleanName)
    if (!targetPath) {
      throw Object.assign(new Error(`ZIP file escapes target: ${fileName}`), {
        code: "unsafe_archive_path"
      })
    }
    if (localOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw Object.assign(new Error("Invalid ZIP local header."), { code: "extraction_failed" })
    }
    const localNameLen = zipBuf.readUInt16LE(localOffset + 26)
    const localExtraLen = zipBuf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const slice = zipBuf.subarray(dataStart, dataStart + compSize)
    let outBytes: Buffer
    if (method === 0) outBytes = slice
    else if (method === 8) outBytes = inflateRawSync(slice)
    else {
      throw Object.assign(new Error(`Unsupported ZIP method ${method}.`), {
        code: "extraction_failed"
      })
    }
    await fsp.mkdir(path.dirname(targetPath), { recursive: true })
    await fsp.writeFile(targetPath, outBytes)
    if (process.platform !== "win32" && unixMode !== 0) {
      const perms = unixMode & 0o777
      if (perms !== 0) {
        try {
          await fsp.chmod(targetPath, perms)
        } catch {
          // ignore
        }
      }
    }
  }
}

const detectDesktopArchiveFormat = (archiveUrl: string): "tar.gz" | "tar.bz2" | "zip" | "raw" => {
  let pathname = String(archiveUrl || "")
  try {
    pathname = new URL(pathname).pathname
  } catch {
    // ignore
  }
  const lower = pathname.toLowerCase()
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return "tar.gz"
  if (lower.endsWith(".tar.bz2") || lower.endsWith(".tbz2")) return "tar.bz2"
  if (lower.endsWith(".zip")) return "zip"
  return "raw"
}

export interface ProbeLocalAcpRuntimesOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly homeDir?: string | undefined
  readonly pathEnv?: string | undefined
  readonly existsSync?: ExistsSyncFn | undefined
  readonly statSync?: StatSyncFn | undefined
  readonly accessSync?: AccessSyncFn | undefined
  readonly skipLocalModels?: boolean | undefined
  readonly localModelProbeOpts?: ProbeLocalOpenWeightModelsOptions | undefined
}

export interface DiscoveredLocalAcpRuntime {
  readonly id: string
  readonly name: string
  readonly command: string
  readonly resolvedPath: string
  readonly args: ReadonlyArray<string>
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly installed: true
}

export const probeLocalAcpRuntimes = (
  probeOpts: ProbeLocalAcpRuntimesOptions = {}
): { readonly platform: string; readonly runtimes: ReadonlyArray<DiscoveredLocalAcpRuntime> } => {
  const env = probeOpts.env ?? process.env
  const homeDir = probeOpts.homeDir !== undefined ? String(probeOpts.homeDir) : os.homedir()
  const pathEnv = probeOpts.pathEnv !== undefined ? probeOpts.pathEnv : (env["PATH"] || "")
  const existsFn: ExistsSyncFn | undefined = probeOpts.existsSync
  const statFn: StatSyncFn = probeOpts.statSync ?? ((p) => fs.statSync(p))
  const accessFn: AccessSyncFn = probeOpts.accessSync ?? ((p, mode) => fs.accessSync(p, mode))
  const dirs = String(pathEnv || "")
    .split(path.delimiter)
    .filter(Boolean)

  const findExecutable = (cmd: string): string | null => {
    const candidates = [
      ...dirs.map((d) => path.join(d, cmd)),
      ...(homeDir ? [path.join(homeDir, ".local", "bin", cmd)] : []),
      `/opt/homebrew/bin/${cmd}`,
      `/usr/local/bin/${cmd}`
    ]
    for (const c of candidates) {
      try {
        if (existsFn && !existsFn(c)) continue
        const st = statFn(c)
        if (st && typeof st.isFile === "function" && !st.isFile()) continue
        if (typeof accessFn === "function") accessFn(c, fs.constants.X_OK)
        return c
      } catch {
        // continue
      }
    }
    return null
  }

  const discovered: Array<DiscoveredLocalAcpRuntime> = []
  for (const entry of ACP_KNOWN_LOCAL_BINARIES) {
    const foundPath = findExecutable(entry.command)
    if (foundPath) {
      discovered.push({
        id: entry.id,
        name: entry.name,
        command: entry.command,
        resolvedPath: foundPath,
        args: [...entry.defaultArgs],
        ...(entry.defaultEnv ? { env: { ...entry.defaultEnv } } : {}),
        installed: true
      })
    }
  }
  return {
    platform: detectDesktopAcpPlatformTarget(),
    runtimes: discovered
  }
}

export const probeLocalAcpRuntimesAsync = async (
  probeOpts: ProbeLocalAcpRuntimesOptions = {}
): Promise<{ readonly platform: string; readonly runtimes: ReadonlyArray<DiscoveredLocalAcpRuntime> }> => {
  if (probeOpts.existsSync || probeOpts.statSync || probeOpts.accessSync) {
    return probeLocalAcpRuntimes(probeOpts)
  }
  const env = probeOpts.env ?? process.env
  const homeDir = probeOpts.homeDir !== undefined ? String(probeOpts.homeDir) : os.homedir()
  const pathEnv = probeOpts.pathEnv !== undefined ? probeOpts.pathEnv : (env["PATH"] || "")
  const dirs = String(pathEnv || "")
    .split(path.delimiter)
    .filter(Boolean)

  const findExecutable = async (cmd: string): Promise<string | null> => {
    const candidates = [
      ...dirs.map((d) => path.join(d, cmd)),
      ...(homeDir ? [path.join(homeDir, ".local", "bin", cmd)] : []),
      `/opt/homebrew/bin/${cmd}`,
      `/usr/local/bin/${cmd}`
    ]
    for (const c of candidates) {
      try {
        const st = await fsp.stat(c)
        if (!st.isFile()) continue
        await fsp.access(c, fs.constants.X_OK)
        return c
      } catch {
        // continue
      }
    }
    return null
  }

  const discovered: Array<DiscoveredLocalAcpRuntime> = []
  for (const entry of ACP_KNOWN_LOCAL_BINARIES) {
    const foundPath = await findExecutable(entry.command)
    if (foundPath) {
      discovered.push({
        id: entry.id,
        name: entry.name,
        command: entry.command,
        resolvedPath: foundPath,
        args: [...entry.defaultArgs],
        ...(entry.defaultEnv ? { env: { ...entry.defaultEnv } } : {}),
        installed: true
      })
    }
  }
  return {
    platform: detectDesktopAcpPlatformTarget(),
    runtimes: discovered
  }
}

export interface InstallDesktopAcpDistributionOptions {
  readonly installRoot?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly platform?: string | undefined
}

export interface InstalledDesktopAcpDistribution {
  readonly ok: true
  readonly distributionKind: "npx" | "uvx" | "local" | "binary"
  readonly command: string | null
  readonly args: ReadonlyArray<string>
  readonly cwd?: string | undefined
  readonly env: Readonly<Record<string, string>>
  readonly installedPath: string | null
  readonly verifiedSha256: string | null
  readonly fromCache: boolean
}

export const installDesktopAcpDistribution = async (
  specRaw: unknown,
  {
    installRoot = path.join(os.homedir(), ".openagents", "acp-runtimes"),
    fetchImpl = fetch,
    platform = detectDesktopAcpPlatformTarget()
  }: InstallDesktopAcpDistributionOptions = {}
): Promise<InstalledDesktopAcpDistribution> => {
  const spec = isObj(specRaw) ? specRaw : {}
  const kind = String(spec["kind"] || spec["distributionKind"] || "binary")
  const extraArgs = Array.isArray(spec["args"]) ? spec["args"].map(String) : []
  const env: Record<string, string> = isObj(spec["env"])
    ? Object.fromEntries(Object.entries(spec["env"]).map(([k, v]) => [String(k), String(v)]))
    : {}

  if (kind === "npx") {
    const pkg = String(spec["package"] || spec["packageSpec"] || "").trim()
    if (!pkg) {
      throw Object.assign(new Error("Missing npx package name."), { code: "invalid_request" })
    }
    return {
      ok: true,
      distributionKind: "npx",
      command: "npx",
      args: ["-y", pkg, ...extraArgs],
      env,
      installedPath: null,
      verifiedSha256: null,
      fromCache: false
    }
  }

  if (kind === "uvx") {
    const pkg = String(spec["package"] || spec["packageSpec"] || "").trim()
    if (!pkg) {
      throw Object.assign(new Error("Missing uvx package name."), { code: "invalid_request" })
    }
    return {
      ok: true,
      distributionKind: "uvx",
      command: "uvx",
      args: [pkg, ...extraArgs],
      env,
      installedPath: null,
      verifiedSha256: null,
      fromCache: false
    }
  }

  if (kind === "local") {
    const cmd = String(spec["command"] || "").trim()
    if (!cmd || cmd.includes("\0") || /[\r\n]/.test(cmd)) {
      throw Object.assign(new Error("Invalid local ACP command."), { code: "invalid_request" })
    }
    return {
      ok: true,
      distributionKind: "local",
      command: cmd,
      args: extraArgs,
      ...(spec["cwd"] ? { cwd: String(spec["cwd"]) } : {}),
      env,
      installedPath: null,
      verifiedSha256: null,
      fromCache: false
    }
  }

  const agentId = String(spec["agentId"] || spec["id"] || "")
    .trim()
    .toLowerCase()
  const version = String(spec["version"] || "latest").trim()
  const archiveUrl = String(spec["archive"] || spec["archiveUrl"] || "").trim()
  const relativeCmd = String(spec["cmd"] || spec["relativeCmd"] || "").trim()
  const expectedSha256 = spec["sha256"] ? String(spec["sha256"]).trim().toLowerCase() : undefined
  if (!agentId || !/^[a-z0-9._-]+$/.test(agentId) || !archiveUrl || !relativeCmd) {
    throw Object.assign(
      new Error("Binary ACP distribution requires valid agentId, archiveUrl, and cmd."),
      { code: "invalid_request" }
    )
  }

  const resolvedRoot = path.resolve(installRoot)
  const finalDir = path.join(resolvedRoot, agentId, version, platform)
  const cachedExec = resolveSafeDesktopExtractPath(finalDir, relativeCmd)
  if (!cachedExec) {
    throw Object.assign(new Error(`Unsafe binary cmd path: ${relativeCmd}`), {
      code: "unsafe_archive_path"
    })
  }
  if (await isFileAsync(cachedExec)) {
    return {
      ok: true,
      distributionKind: "binary",
      command: cachedExec,
      args: extraArgs,
      env,
      installedPath: cachedExec,
      verifiedSha256: expectedSha256 || null,
      fromCache: true
    }
  }

  await fsp.mkdir(resolvedRoot, { recursive: true })
  const stagingDir = path.join(
    resolvedRoot,
    `.staging-${agentId}-${randomBytes(6).toString("hex")}`
  )
  const extractDir = path.join(stagingDir, "extract")
  await fsp.mkdir(extractDir, { recursive: true })

  try {
    const res = await fetchImpl(archiveUrl, { method: "GET" })
    if (!res.ok) {
      throw Object.assign(
        new Error(`Failed to download ACP binary archive (HTTP ${res.status}).`),
        { code: "download_failed" }
      )
    }
    const arrBuf = await res.arrayBuffer()
    if (arrBuf.byteLength === 0 || arrBuf.byteLength > DESKTOP_ACP_MAX_ARCHIVE_BYTES) {
      throw Object.assign(new Error("Downloaded ACP archive size is out of allowed bounds."), {
        code: "download_failed"
      })
    }
    const archiveBytes = Buffer.from(arrBuf)
    let verifiedSha256 = createHash("sha256").update(archiveBytes).digest("hex")

    if (expectedSha256) {
      const check = verifyDesktopArchiveSha256(archiveBytes, expectedSha256)
      if (!check.ok) {
        throw Object.assign(
          new Error(
            `SHA-256 checksum mismatch for "${agentId}": expected ${check.expectedSha256}, got ${check.actualSha256}.`
          ),
          {
            code: "checksum_mismatch",
            expectedSha256: check.expectedSha256,
            actualSha256: check.actualSha256
          }
        )
      }
      verifiedSha256 = check.actualSha256
    }

    const fmt = detectDesktopArchiveFormat(archiveUrl)
    if (fmt === "zip") {
      await extractDesktopZipSafely(archiveBytes, extractDir)
    } else if (fmt === "tar.gz" || fmt === "tar.bz2") {
      const ext = fmt === "tar.bz2" ? ".tar.bz2" : ".tar.gz"
      const tmpArchive = path.join(stagingDir, `archive${ext}`)
      await fsp.writeFile(tmpArchive, archiveBytes)
      const listFlag = fmt === "tar.bz2" ? "-tjf" : "-tzf"
      const extractFlag = fmt === "tar.bz2" ? "-xjf" : "-xzf"
      const { stdout: listed } = await execFileAsync("tar", [listFlag, tmpArchive], {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024
      })
      const entries = listed
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
      if (entries.length > DESKTOP_ACP_MAX_EXTRACTED_ENTRIES) {
        throw Object.assign(new Error("Tar archive exceeds max entry count."), {
          code: "unsafe_archive_path"
        })
      }
      for (const entry of entries) {
        if (!isSafeDesktopArchiveEntry(entry)) {
          throw Object.assign(new Error(`Unsafe tar entry blocked: ${entry}`), {
            code: "unsafe_archive_path"
          })
        }
      }
      await execFileAsync("tar", [extractFlag, tmpArchive, "-C", extractDir], {
        maxBuffer: 16 * 1024 * 1024
      })
    } else {
      const rawTarget = resolveSafeDesktopExtractPath(extractDir, relativeCmd)
      if (!rawTarget) {
        throw Object.assign(new Error(`Unsafe raw binary path: ${relativeCmd}`), {
          code: "unsafe_archive_path"
        })
      }
      await fsp.mkdir(path.dirname(rawTarget), { recursive: true })
      await fsp.writeFile(rawTarget, archiveBytes)
    }

    const stagedExec = resolveSafeDesktopExtractPath(extractDir, relativeCmd)
    if (!stagedExec || !(await isFileAsync(stagedExec))) {
      throw Object.assign(
        new Error(`Extracted ACP archive did not contain expected binary "${relativeCmd}".`),
        { code: "extraction_failed" }
      )
    }
    const realExtract = await fsp.realpath(extractDir)
    const realExec = await fsp.realpath(stagedExec)
    if (!realExec.startsWith(`${realExtract}${path.sep}`)) {
      throw Object.assign(new Error("Extracted binary escapes extraction directory."), {
        code: "unsafe_archive_path"
      })
    }
    if (process.platform !== "win32") {
      await fsp.chmod(stagedExec, 0o755)
    }

    await fsp.mkdir(path.dirname(finalDir), { recursive: true })
    await fsp.rm(finalDir, { recursive: true, force: true })
    await fsp.rename(extractDir, finalDir)
    const finalExec = resolveSafeDesktopExtractPath(finalDir, relativeCmd)
    return {
      ok: true,
      distributionKind: "binary",
      command: finalExec,
      args: extraArgs,
      env,
      installedPath: finalExec,
      verifiedSha256,
      fromCache: false
    }
  } finally {
    try {
      await fsp.rm(stagingDir, { recursive: true, force: true })
    } catch {
      // ignore cleanup error
    }
  }
}

export interface ExecuteDesktopAcpRuntimeCommandOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly installRoot?: string | undefined
  readonly probeOpts?: ProbeLocalAcpRuntimesOptions | undefined
}

export const executeDesktopAcpRuntimeCommand = async (
  command: string,
  {
    fetchImpl = fetch,
    installRoot = undefined,
    probeOpts = undefined
  }: ExecuteDesktopAcpRuntimeCommandOptions = {}
) => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_ACP_RUNTIME_COMMAND_PREFIX)) {
    return null
  }
  const startedAt = Date.now()
  let payloadRaw: unknown
  try {
    payloadRaw = JSON.parse(command.slice(DESKTOP_ACP_RUNTIME_COMMAND_PREFIX.length).trim())
  } catch {
    return {
      refused: false,
      status: "completed" as const,
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify({ ok: false, code: "invalid_request", error: "Malformed JSON for __oa_acp_runtime__." })}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }
  const payload = isObj(payloadRaw) ? payloadRaw : {}
  const action = String(payload["action"] || "probe").trim()
  try {
    if (action === "probe") {
      const probed = await probeLocalAcpRuntimesAsync(probeOpts)
      const localModelsOpts = isObj(payload["localModels"])
        ? (payload["localModels"] as ProbeLocalOpenWeightModelsOptions)
        : {}
      const localModels =
        probeOpts?.skipLocalModels === true
          ? {
              gpuLabel: formatHostGpuLabel(probeHostGpu()),
              runtimes: [],
              availableCount: 0,
              capabilityTags: []
            }
          : await probeLocalOpenWeightModels({
              fetchImpl,
              ...(probeOpts?.localModelProbeOpts ?? {}),
              ...localModelsOpts
            })
      return {
        refused: false,
        status: "completed" as const,
        exitCode: 0,
        signal: null,
        stdout: `${JSON.stringify({
          ok: true,
          ...probed,
          localGpuLabel: localModels.gpuLabel,
          localOpenWeightModels: localModels.runtimes,
          localCapabilityTags: localModels.capabilityTags
        })}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
    if (action === "probe_local_models") {
      const localModelsOpts = isObj(payload["localModels"])
        ? (payload["localModels"] as ProbeLocalOpenWeightModelsOptions)
        : {}
      const localModels = await probeLocalOpenWeightModels({
        fetchImpl,
        ...(probeOpts?.localModelProbeOpts ?? {}),
        ...localModelsOpts
      })
      return {
        refused: false,
        status: "completed" as const,
        exitCode: 0,
        signal: null,
        stdout: `${JSON.stringify({ ok: true, ...localModels })}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
    if (action === "install" || action === "resolve") {
      const installed = await installDesktopAcpDistribution(payload["spec"] || payload, {
        ...(installRoot !== undefined ? { installRoot } : {}),
        fetchImpl
      })
      return {
        refused: false,
        status: "completed" as const,
        exitCode: 0,
        signal: null,
        stdout: `${JSON.stringify(installed)}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
    return {
      refused: false,
      status: "completed" as const,
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify({ ok: false, code: "invalid_request", error: `Unsupported __oa_acp_runtime__ action: ${action}` })}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  } catch (err) {
    return {
      refused: false,
      status: "completed" as const,
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify({
        ok: false,
        code: errCode(err) || "acp_runtime_error",
        error: redactDesktopSecrets(err instanceof Error ? err.message : String(err))
      })}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }
}

export interface ActiveProviderTurnHandle {
  readonly steer: (text: string) => void
  readonly approve: (decision: string, requestId?: string | number | undefined) => void
  readonly cancel: () => void
}

export const activeDesktopProviderTurns = new Map<string, ActiveProviderTurnHandle>()
