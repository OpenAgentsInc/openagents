// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import { execFile, execFileSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import type { ReadableStream as NodeReadableStream } from "node:stream/web"
import { promisify } from "node:util"
import zlib from "node:zlib"
import { ByteSize, Data, Effect, FileSystem, Layer, Option, Path, PlatformError } from "effect"

export class AntigravityInstallerError extends Data.TaggedError("AntigravityInstallerError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const toInstallerError = (err: unknown): AntigravityInstallerError =>
  err instanceof AntigravityInstallerError
    ? err
    : new AntigravityInstallerError({
        message: err instanceof Error ? err.message : String(err),
        cause: err
      })

const fsExists = (fileSys: FileSystem.FileSystem, p: string): Effect.Effect<boolean> =>
  fileSys.exists(p).pipe(Effect.orElseSucceed(() => false))
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import { defaultIsProcessAlive } from "../runner/sessionEventOutbox.ts"
import {
  MIN_ANTIGRAVITY_ACP_VERSION,
  RECOMMENDED_ANTIGRAVITY_ACP_VERSION
} from "./antigravityDelegateTypes.ts"
import {
  buildAugmentedDeveloperPath,
  getFastFallbackShellEnv,
  resolveLoginShellEnv
} from "./shellEnv.ts"

const execFileAsync = promisify(execFile)

const toSyncFsError = (method: string, pathOrDescriptor: string, cause: unknown): PlatformError.PlatformError =>
  PlatformError.systemError({
    _tag: (cause as { readonly code?: string } | null)?.code === "ENOENT" ? "NotFound" : "Unknown",
    module: "FileSystem",
    method,
    pathOrDescriptor,
    description: cause instanceof Error ? cause.message : String(cause),
    cause
  })

const syncStatOrNull = (p: string): fs.Stats | null => {
  try {
    return fs.statSync(p)
  } catch {
    return null
  }
}

const syncAccessExec = (p: string): boolean => {
  try {
    fs.accessSync(p, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

const syncReaddirEntries = (dirPath: string): Array<fs.Dirent> =>
  fs.readdirSync(dirPath, { withFileTypes: true })

const syncChmod = (p: string, mode: number): void => {
  fs.chmodSync(p, mode)
}

const syncRemove = (p: string, options?: { readonly recursive?: boolean; readonly force?: boolean }): void => {
  fs.rmSync(p, options)
}

const syncNodeFileSystem: FileSystem.FileSystem = FileSystem.makeNoop({
  exists: (p) => Effect.sync(() => syncStatOrNull(p) !== null),
  stat: (p) =>
    Effect.suspend(() => {
      const st = syncStatOrNull(p)
      if (!st) return Effect.fail(toSyncFsError("stat", p, new Error(`ENOENT: ${p}`)))
      const type: FileSystem.File.Type = st.isDirectory()
        ? "Directory"
        : st.isSymbolicLink()
          ? "SymbolicLink"
          : "File"
      return Effect.succeed({
        type,
        mtime: Option.some(new Date(st.mtimeMs)),
        atime: Option.some(new Date(st.atimeMs)),
        birthtime: Option.some(new Date(st.birthtimeMs)),
        dev: 0n,
        ino: Option.none(),
        mode: st.mode,
        nlink: Option.some(BigInt(st.nlink)),
        uid: Option.none(),
        gid: Option.none(),
        rdev: Option.none(),
        size: ByteSize.bytes(st.size),
        blksize: Option.none(),
        blocks: Option.none()
      })
    }),
  readFileString: (p) =>
    Effect.try({
      try: () => fs.readFileSync(p, "utf8"),
      catch: (cause) => toSyncFsError("readFileString", p, cause)
    }),
  writeFileString: (p, data, options) =>
    Effect.try({
      try: () => {
        fs.writeFileSync(p, data, {
          encoding: "utf8",
          ...(options?.mode !== undefined ? { mode: options.mode } : {})
        })
      },
      catch: (cause) => toSyncFsError("writeFileString", p, cause)
    }),
  makeDirectory: (p, options) =>
    Effect.try({
      try: () => {
        fs.mkdirSync(p, {
          recursive: options?.recursive ?? false,
          ...(options?.mode !== undefined ? { mode: options.mode } : {})
        })
      },
      catch: (cause) => toSyncFsError("makeDirectory", p, cause)
    }),
  readDirectory: (p) =>
    Effect.try({
      try: () => syncReaddirEntries(p).map((e) => e.name),
      catch: (cause) => toSyncFsError("readDirectory", p, cause)
    }),
  remove: (p, options) =>
    Effect.try({
      try: () =>
        syncRemove(p, {
          recursive: options?.recursive ?? false,
          force: options?.force ?? false
        }),
      catch: (cause) => toSyncFsError("remove", p, cause)
    })
})

const SyncCompatPersistenceLayer: Layer.Layer<FileSystem.FileSystem | Path.Path> = Layer.mergeAll(
  Layer.succeed(FileSystem.FileSystem, syncNodeFileSystem),
  Path.layer
)

export const ANTIGRAVITY_MANIFEST_BASE_URL =
  "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests" as const
export const ANTIGRAVITY_ALLOWED_ARTIFACT_HOST = "storage.googleapis.com" as const
export const ANTIGRAVITY_ALLOWED_ARTIFACT_PATH_PREFIX = "/antigravity-public/antigravity-cli/" as const

const INSTALL_LOCK_STALE_MS = 5 * 60 * 1000
const VERSION_PROBE_TIMEOUT_MS = 8_000

export type AntigravityManifestTarget =
  | "darwin_arm64"
  | "darwin_amd64"
  | "linux_amd64"
  | "linux_arm64"
  | "linux_amd64_musl"
  | "linux_arm64_musl"
  | "windows_amd64"
  | "windows_arm64"

export interface AntigravityReleaseManifest {
  readonly version: string
  readonly url: string
  readonly sha512: string
}

export interface ManagedAntigravityActiveRecord {
  readonly version: string
  readonly binaryPath: string
  readonly agyAliasPath: string
  readonly sha512: string
  readonly installedAtMs: number
}

export interface ResolvedAntigravityBinary {
  readonly binaryPath: string | null
  readonly source: "custom" | "managed" | "system" | null
  readonly detectedVersion: string | null
  readonly minVersionMet: boolean
  readonly error: string | null
}

export interface AntigravityInstallProgress {
  readonly phase: "manifest" | "downloading" | "verifying" | "ready"
  readonly version?: string | undefined
  readonly downloadedBytes: number
  readonly totalBytes: number | null
}

export function defaultAntigravityRuntimesDir(): string {
  return path.join(os.homedir(), ".openagents", "runtimes", "antigravity")
}

function detectLinuxMusl(): boolean {
  try {
    if (syncStatOrNull("/etc/alpine-release") !== null) return true
    const out = execFileSync("ldd", ["--version"], {
      encoding: "utf8",
      timeout: 1_500,
      stdio: ["ignore", "pipe", "pipe"]
    })
    return out.toLowerCase().includes("musl")
  } catch (err) {
    const combined =
      err && typeof err === "object"
        ? `${"stdout" in err ? String(err.stdout ?? "") : ""} ${"stderr" in err ? String(err.stderr ?? "") : ""}`
        : ""
    return combined.toLowerCase().includes("musl")
  }
}

export function detectAntigravityManifestTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  isMusl?: boolean
): AntigravityManifestTarget {
  if (platform === "darwin") {
    return arch === "arm64" ? "darwin_arm64" : "darwin_amd64"
  }
  if (platform === "win32") {
    return arch === "arm64" ? "windows_arm64" : "windows_amd64"
  }
  if (platform === "linux") {
    const musl = isMusl ?? detectLinuxMusl()
    if (arch === "arm64") return musl ? "linux_arm64_musl" : "linux_arm64"
    return musl ? "linux_amd64_musl" : "linux_amd64"
  }
  throw new Error(`Unsupported platform/arch for Antigravity CLI: ${platform}/${arch}`)
}

export function parseAntigravitySemver(raw: string): readonly [number, number, number] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(raw.trim())
  if (!m) return null
  const major = Number.parseInt(m[1]!, 10)
  const minor = Number.parseInt(m[2]!, 10)
  const patch = Number.parseInt(m[3]!, 10)
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) return null
  return [major, minor, patch]
}

export function compareAntigravitySemver(a: string, b: string): number {
  const pa = parseAntigravitySemver(a)
  const pb = parseAntigravitySemver(b)
  if (!pa || !pb) return a.localeCompare(b)
  if (pa[0] !== pb[0]) return pa[0] - pb[0]
  if (pa[1] !== pb[1]) return pa[1] - pb[1]
  return pa[2] - pb[2]
}

export function isAntigravityVersionSupported(
  detectedVersion: string | null | undefined,
  minVersion: string = MIN_ANTIGRAVITY_ACP_VERSION
): boolean {
  if (!detectedVersion) return false
  const trimmed = detectedVersion.trim()
  // Allow internal date-stamped RC builds (`agy_acp_server_YYYYMMDD_*`)
  if (/^agy_acp_server_\d{8}_/.test(trimmed)) return true
  const parsed = parseAntigravitySemver(trimmed)
  const floor = parseAntigravitySemver(minVersion)
  if (!parsed || !floor) return false
  // Enforce `>= minVersion < 2.0.0`, explicitly rejecting broken `1.5.0` and `>= 2.0.0` (#43087)
  if (parsed[0] >= 2 || parsed[0] < floor[0]) return false
  if (parsed[0] !== floor[0]) return parsed[0] > floor[0]
  if (parsed[1] !== floor[1]) return parsed[1] > floor[1]
  return parsed[2] >= floor[2]
}

export function isMissingNodeRuntimeError(errOrText: unknown): boolean {
  if (!errOrText) return false
  if (typeof errOrText === "object") {
    const rec = errOrText as Record<string, unknown>
    const code = typeof rec["code"] === "string" ? rec["code"] : ""
    const syscall = typeof rec["syscall"] === "string" ? rec["syscall"] : ""
    const errPath = typeof rec["path"] === "string" ? rec["path"] : ""
    if (
      code === "ENOENT" &&
      (/\bnode(?:\.exe)?$/i.test(errPath) || /\bspawn\s+node(?:\.exe)?\b/i.test(syscall))
    ) {
      return true
    }
    if ("cause" in rec && rec["cause"] && isMissingNodeRuntimeError(rec["cause"])) {
      return true
    }
    if ("stderr" in rec && typeof rec["stderr"] === "string" && isMissingNodeRuntimeError(rec["stderr"])) {
      return true
    }
  }
  const msg = errOrText instanceof Error ? `${errOrText.message}\n${String((errOrText as { stderr?: unknown }).stderr ?? "")}` : String(errOrText)
  return (
    /\bspawn\s+node(?:\.exe)?\s+ENOENT\b/i.test(msg) ||
    /\benv:\s*['"]?node['"]?:\s*No such file or directory\b/i.test(msg) ||
    /\bnode:\s*(?:command not found|not found)\b/i.test(msg) ||
    /'node'\s+is\s+not\s+recognized\s+as\s+an\s+internal\s+or\s+external\s+command/i.test(msg)
  )
}

export function formatAntigravityMissingNodeError(context = "Antigravity"): string {
  return `Node.js is required on PATH to run ${context}. Install Node.js and ensure 'node' is available on PATH.`
}

export function normalizeAntigravityRuntimeError(err: unknown, context = "Antigravity"): string {
  if (isMissingNodeRuntimeError(err)) {
    return formatAntigravityMissingNodeError(context)
  }
  return err instanceof Error ? err.message : String(err)
}

export function resolveNodeExecutableOnPathEffect(
  env: NodeJS.ProcessEnv = process.env,
  opts?: { readonly skipPosixExecCheck?: boolean | undefined }
): Effect.Effect<string | null, never, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const pathVal =
      process.platform === "win32"
        ? Object.entries(env).find(([k]) => k.toUpperCase() === "PATH")?.[1] ?? ""
        : env["PATH"] ?? ""
    const names = process.platform === "win32" ? ["node.exe", "node.cmd", "node"] : ["node"]
    for (const dir of pathVal.split(path.delimiter)) {
      const trimmed = dir.trim()
      if (!trimmed) continue
      for (const name of names) {
        const candidate = pathSvc.join(trimmed, name)
        const stOpt = yield* fileSys.stat(candidate).pipe(Effect.option)
        if (Option.isSome(stOpt) && stOpt.value.type === "File") {
          if (process.platform !== "win32" && opts?.skipPosixExecCheck !== true) {
            const ok = yield* Effect.tryPromise(() => fsp.access(candidate, fs.constants.X_OK)).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false)
            )
            if (!ok) continue
          }
          return candidate
        }
      }
    }
    return null
  })
}

export function resolveNodeExecutableOnPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const pathVal =
    process.platform === "win32"
      ? Object.entries(env).find(([k]) => k.toUpperCase() === "PATH")?.[1] ?? ""
      : env["PATH"] ?? ""
  const names = process.platform === "win32" ? ["node.exe", "node.cmd", "node"] : ["node"]
  for (const dir of pathVal.split(path.delimiter)) {
    const trimmed = dir.trim()
    if (!trimmed) continue
    for (const name of names) {
      const candidate = path.join(trimmed, name)
      const st = syncStatOrNull(candidate)
      if (st?.isFile() && (process.platform === "win32" || syncAccessExec(candidate))) {
        return candidate
      }
    }
  }
  return null
}

export function validateAntigravityArtifactUrl(rawUrl: string): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(`Invalid Antigravity artifact URL: ${JSON.stringify(rawUrl)}`)
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`Antigravity artifact URL must use HTTPS: ${parsed.origin}`)
  }
  if (
    parsed.hostname !== ANTIGRAVITY_ALLOWED_ARTIFACT_HOST ||
    !parsed.pathname.startsWith(ANTIGRAVITY_ALLOWED_ARTIFACT_PATH_PREFIX)
  ) {
    throw new Error(
      `Disallowed Antigravity artifact origin/path: ${parsed.hostname}${parsed.pathname}`
    )
  }
  return parsed
}

export async function fetchAntigravityReleaseManifest(opts?: {
  readonly target?: AntigravityManifestTarget | undefined
  readonly manifestBaseUrl?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<AntigravityReleaseManifest> {
  const target = opts?.target ?? detectAntigravityManifestTarget()
  const baseUrl = (opts?.manifestBaseUrl ?? ANTIGRAVITY_MANIFEST_BASE_URL).replace(/\/+$/, "")
  const fetchFn = opts?.fetchImpl ?? fetch

  const resp = await fetchFn(`${baseUrl}/${target}.json`, {
    headers: { accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(15_000)
  })
  if (!resp.ok) {
    throw new Error(`Antigravity manifest HTTP ${resp.status} for target ${target}`)
  }
  const body = (await resp.json()) as Record<string, unknown>
  const version = typeof body["version"] === "string" ? body["version"].trim() : ""
  const url = typeof body["url"] === "string" ? body["url"].trim() : ""
  const sha512 = typeof body["sha512"] === "string" ? body["sha512"].trim().toLowerCase() : ""

  if (!parseAntigravitySemver(version)) {
    throw new Error(`Invalid version in Antigravity manifest: ${JSON.stringify(version)}`)
  }
  if (!/^[0-9a-f]{128}$/.test(sha512)) {
    throw new Error("Invalid SHA-512 digest in Antigravity manifest")
  }
  if (!opts?.manifestBaseUrl) {
    validateAntigravityArtifactUrl(url)
  }
  return { version, url, sha512 }
}

export async function probeAntigravityBinaryVersion(
  binaryPath: string,
  envOverride?: NodeJS.ProcessEnv
): Promise<string | null> {
  const base = envOverride ?? process.env
  try {
    const { stdout, stderr } = await execFileAsync(binaryPath, ["--version"], {
      timeout: VERSION_PROBE_TIMEOUT_MS,
      windowsHide: true,
      env: {
        ...base,
        SSH_CONNECTION: "1",
        GIT_TERMINAL_PROMPT: "0",
        AGY_CLI_DISABLE_AUTO_UPDATE: "true",
        NO_COLOR: "1"
      }
    })
    const combined = `${String(stdout ?? "").trim()} ${String(stderr ?? "").trim()}`.trim()
    const rcMatch = /(agy_acp_server_\d{8}_[A-Za-z0-9_.-]+)/.exec(combined)
    if (rcMatch) return rcMatch[1]!
    const match = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(combined)
    return match ? match[1]! : null
  } catch (err) {
    if (isMissingNodeRuntimeError(err)) {
      throw new Error(formatAntigravityMissingNodeError("Antigravity CLI"))
    }
    return null
  }
}

function setDirectoryModeRecursiveSync(dirPath: string, writable: boolean): void {
  if (process.platform === "win32") return
  if (writable) {
    if (syncStatOrNull(dirPath) === null) return
    syncChmod(dirPath, 0o755)
  }
  for (const entry of syncReaddirEntries(dirPath)) {
    const full = path.join(dirPath, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      setDirectoryModeRecursiveSync(full, writable)
      if (!writable) syncChmod(full, 0o555)
    } else if (entry.isFile()) {
      const st = syncStatOrNull(full)
      if (!st) continue
      const isExec = (st.mode & 0o111) !== 0
      syncChmod(full, writable ? (isExec ? 0o755 : 0o644) : isExec ? 0o555 : 0o444)
    }
  }
  if (!writable) syncChmod(dirPath, 0o555)
}

async function setDirectoryModeRecursiveAsync(dirPath: string, writable: boolean): Promise<void> {
  if (process.platform === "win32") return
  if (writable) {
    const exists = await fsp.stat(dirPath).then(() => true, () => false)
    if (!exists) return
    await fsp.chmod(dirPath, 0o755)
  }
  const entries = await fsp.readdir(dirPath, { withFileTypes: true })
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      await setDirectoryModeRecursiveAsync(full, writable)
      if (!writable) await fsp.chmod(full, 0o555)
    } else if (entry.isFile()) {
      const st = await fsp.stat(full)
      const isExec = (st.mode & 0o111) !== 0
      await fsp.chmod(full, writable ? (isExec ? 0o755 : 0o644) : isExec ? 0o555 : 0o444)
    }
  }
  if (!writable) await fsp.chmod(dirPath, 0o555)
}

export function setDirectoryReadOnlyRecursive(dirPath: string): void {
  setDirectoryModeRecursiveSync(dirPath, false)
}

export function setDirectoryOwnerWritableRecursive(dirPath: string): void {
  setDirectoryModeRecursiveSync(dirPath, true)
}

const TAR_BLOCK = 512

function readOctalField(field: Buffer): number {
  if ((field[0]! & 0x80) !== 0) {
    let acc = 0n
    for (const byte of field.subarray(Math.max(1, field.length - 8))) {
      acc = (acc << 8n) | BigInt(byte)
    }
    return Number(acc)
  }
  const end = field.indexOf(0)
  const text = field
    .subarray(0, end === -1 ? field.length : end)
    .toString("latin1")
    .trim()
  return text && /^[0-7]+$/.test(text) ? Number.parseInt(text, 8) : 0
}

function readCString(field: Buffer): string {
  const end = field.indexOf(0)
  return field.subarray(0, end === -1 ? field.length : end).toString("utf8")
}

async function streamSha512AndExtractTarGz(opts: {
  readonly body: AsyncIterable<Uint8Array>
  readonly stagingDir: string
  readonly expectedSha512: string
  readonly onProgress?: ((downloadedBytes: number) => void) | undefined
}): Promise<string> {
  await fsp.rm(opts.stagingDir, { recursive: true, force: true })
  await fsp.mkdir(opts.stagingDir, { recursive: true, mode: 0o700 })

  const hasher = createHash("sha512")
  const gunzip = zlib.createGunzip()
  let downloadedBytes = 0

  const tarChunks: Array<Buffer> = []
  let buffered = 0
  const take = (n: number): Buffer => {
    const out = Buffer.allocUnsafe(n)
    let copied = 0
    while (copied < n) {
      const head = tarChunks[0]!
      const need = n - copied
      if (head.length <= need) {
        head.copy(out, copied)
        copied += head.length
        tarChunks.shift()
      } else {
        head.copy(out, copied, 0, need)
        tarChunks[0] = head.subarray(need)
        copied += need
      }
    }
    buffered -= n
    return out
  }

  let pending: {
    readonly name: string
    readonly mode: number
    readonly size: number
    readonly padded: number
    readonly type: number
  } | null = null
  let nextLongName: string | null = null
  let eof = false

  const drain = async (): Promise<void> => {
    while (!eof) {
      if (!pending) {
        if (buffered < TAR_BLOCK) return
        const hdr = take(TAR_BLOCK)
        if (hdr.every((b) => b === 0)) {
          eof = true
          return
        }
        const prefix = readCString(hdr.subarray(345, 500))
        const base = readCString(hdr.subarray(0, 100))
        const size = readOctalField(hdr.subarray(124, 136))
        const pad = (TAR_BLOCK - (size % TAR_BLOCK)) % TAR_BLOCK
        pending = {
          name: nextLongName ?? (prefix ? `${prefix}/${base}` : base),
          mode: readOctalField(hdr.subarray(100, 108)) || 0o644,
          size,
          padded: size + pad,
          type: hdr[156]!
        }
        if (pending.type !== 0x4c) nextLongName = null
      }
      if (buffered < pending.padded) return
      const cur = pending
      pending = null
      const block = cur.padded > 0 ? take(cur.padded) : Buffer.alloc(0)
      const data = block.subarray(0, cur.size)

      if (cur.type === 0x4c) {
        nextLongName = readCString(data)
        continue
      }
      if (cur.type === 0x78 || cur.type === 0x67) {
        continue
      }

      const norm = cur.name.replace(/\\/g, "/").replace(/^\/+/, "")
      const segs = norm.split("/").filter((s) => s.length > 0 && s !== ".")
      if (segs.length === 0 || segs.includes("..")) {
        if (segs.includes("..")) throw new Error(`Unsafe tar entry: ${cur.name}`)
        continue
      }
      const dest = path.resolve(opts.stagingDir, ...segs)
      const root = path.resolve(opts.stagingDir)
      if (dest !== root && !dest.startsWith(`${root}${path.sep}`)) {
        throw new Error(`Tar entry escaped staging dir: ${cur.name}`)
      }
      if (cur.type === 0x35) {
        await fsp.mkdir(dest, { recursive: true, mode: 0o755 })
      } else if (cur.type === 0x30 || cur.type === 0x00) {
        await fsp.mkdir(path.dirname(dest), { recursive: true, mode: 0o755 })
        await fsp.writeFile(dest, data, { mode: cur.mode & 0o777 })
      }
    }
  }

  let gzErr: Error | null = null
  gunzip.on("data", (chunk: Buffer) => {
    tarChunks.push(chunk)
    buffered += chunk.length
  })
  gunzip.on("error", (err) => {
    gzErr = err
  })

  try {
    for await (const raw of opts.body) {
      const buf = Buffer.from(raw)
      downloadedBytes += buf.length
      hasher.update(buf)
      opts.onProgress?.(downloadedBytes)
      if (!gunzip.write(buf)) {
        await new Promise<void>((r) => gunzip.once("drain", r))
      }
      if (gzErr) throw gzErr
      await drain()
    }
    await new Promise<void>((resolve, reject) => {
      gunzip.once("end", resolve)
      gunzip.once("error", reject)
      gunzip.end()
    })
    if (gzErr) throw gzErr
    await drain()
    if (pending !== null) throw new Error("Truncated Antigravity CLI archive")

    const actualSha512 = hasher.digest("hex").toLowerCase()
    if (actualSha512 !== opts.expectedSha512.trim().toLowerCase()) {
      throw new Error(
        `checksum_mismatch: expected SHA-512 ${opts.expectedSha512.slice(0, 16)}…, got ${actualSha512.slice(0, 16)}…`
      )
    }
    return actualSha512
  } catch (err) {
    await fsp.rm(opts.stagingDir, { recursive: true, force: true }).catch(() => undefined)
    throw err
  }
}

export function findExtractedAntigravityBinaryEffect(
  dir: string
): Effect.Effect<string | null, never, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const candidates =
      process.platform === "win32"
        ? ["antigravity.exe", "agy.exe"]
        : ["antigravity", "agy"]
    for (const name of candidates) {
      const direct = pathSvc.join(dir, name)
      const stOpt = yield* fileSys.stat(direct).pipe(Effect.option)
      if (Option.isSome(stOpt) && stOpt.value.type === "File") return direct
    }
    const entriesOpt = yield* fileSys.readDirectory(dir).pipe(Effect.option)
    if (Option.isNone(entriesOpt)) return null
    for (const entryName of entriesOpt.value) {
      const entryPath = pathSvc.join(dir, entryName)
      const entryStat = yield* fileSys.stat(entryPath).pipe(Effect.option)
      if (Option.isNone(entryStat) || entryStat.value.type !== "Directory") continue
      for (const name of candidates) {
        const nested = pathSvc.join(entryPath, name)
        const nestedStat = yield* fileSys.stat(nested).pipe(Effect.option)
        if (Option.isSome(nestedStat) && nestedStat.value.type === "File") return nested
      }
    }
    return null
  })
}

function acquireInstallLockEffect(
  runtimesDir: string
): Effect.Effect<
  Effect.Effect<void>,
  AntigravityInstallerError,
  FileSystem.FileSystem | Path.Path
> {
  return Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    yield* fileSys.makeDirectory(runtimesDir, { recursive: true, mode: 0o700 }).pipe(
      Effect.mapError(toInstallerError)
    )
    const lockPath = pathSvc.join(runtimesDir, ".install.lock")
    if (yield* fsExists(fileSys, lockPath)) {
      const rawOpt = yield* fileSys.readFileString(lockPath).pipe(Effect.option)
      if (Option.isSome(rawOpt)) {
        let existing: { readonly pid?: number; readonly createdAtMs?: number } | null = null
        try {
          existing = JSON.parse(rawOpt.value) as {
            readonly pid?: number
            readonly createdAtMs?: number
          }
        } catch {
          existing = null
        }
        const isStale =
          !existing ||
          !existing.pid ||
          !defaultIsProcessAlive(existing.pid) ||
          Date.now() - (existing.createdAtMs ?? 0) > INSTALL_LOCK_STALE_MS
        if (isStale) {
          yield* fileSys.remove(lockPath, { force: true }).pipe(Effect.ignore)
        } else {
          return yield* Effect.fail(
            new AntigravityInstallerError({
              message: "Another Antigravity CLI installation is already in progress."
            })
          )
        }
      } else {
        yield* fileSys.remove(lockPath, { force: true }).pipe(Effect.ignore)
      }
    }
    yield* Effect.tryPromise({
      try: () =>
        fsp.writeFile(
          lockPath,
          JSON.stringify({ pid: process.pid, createdAtMs: Date.now() }),
          { flag: "wx", mode: 0o600 }
        ),
      catch: toInstallerError
    })
    return fileSys.remove(lockPath, { force: true }).pipe(Effect.ignore)
  })
}

export function readManagedActiveRecordEffect(
  runtimesDir: string = defaultAntigravityRuntimesDir()
): Effect.Effect<ManagedAntigravityActiveRecord | null, never, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const activePath = pathSvc.join(runtimesDir, "active.json")
    const exists = yield* fsExists(fileSys, activePath)
    if (!exists) return null
    const rawOpt = yield* fileSys.readFileString(activePath).pipe(Effect.option)
    if (Option.isNone(rawOpt)) return null
    try {
      return JSON.parse(rawOpt.value) as ManagedAntigravityActiveRecord
    } catch {
      return null
    }
  })
}

export function readManagedActiveRecord(
  runtimesDir: string = defaultAntigravityRuntimesDir()
): ManagedAntigravityActiveRecord | null {
  return Effect.runSync(
    readManagedActiveRecordEffect(runtimesDir).pipe(Effect.provide(SyncCompatPersistenceLayer))
  )
}

/**
 * Effect-native installer: downloads, SHA-512-verifies, unpacks (`antigravity` + `agy` symlink),
 * locks read-only (`chmod -R a-w`), and activates the latest Google Antigravity CLI release.
 */
export function installOrUpdateAntigravityCliEffect(opts?: {
  readonly runtimesDir?: string | undefined
  readonly target?: AntigravityManifestTarget | undefined
  readonly manifestBaseUrl?: string | undefined
  readonly forceDowngrade?: boolean | undefined
  readonly skipOriginCheckForTest?: boolean | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onProgress?: ((progress: AntigravityInstallProgress) => void) | undefined
}): Effect.Effect<
  ManagedAntigravityActiveRecord,
  AntigravityInstallerError,
  FileSystem.FileSystem | Path.Path
> {
  return Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const runtimesDir = pathSvc.resolve(opts?.runtimesDir ?? defaultAntigravityRuntimesDir())
    const fetchFn = opts?.fetchImpl ?? fetch
    const releaseLock = yield* acquireInstallLockEffect(runtimesDir)

    return yield* Effect.gen(function*() {
      opts?.onProgress?.({ phase: "manifest", downloadedBytes: 0, totalBytes: null })
      const manifest = yield* Effect.tryPromise({
        try: () =>
          fetchAntigravityReleaseManifest({
            ...(opts?.target ? { target: opts.target } : {}),
            ...(opts?.manifestBaseUrl ? { manifestBaseUrl: opts.manifestBaseUrl } : {}),
            fetchImpl: fetchFn
          }),
        catch: toInstallerError
      })

      if (!opts?.skipOriginCheckForTest && !opts?.manifestBaseUrl) {
        validateAntigravityArtifactUrl(manifest.url)
      }

      const currentActive = yield* readManagedActiveRecordEffect(runtimesDir)
      if (
        currentActive &&
        !opts?.forceDowngrade &&
        compareAntigravitySemver(manifest.version, currentActive.version) < 0
      ) {
        return yield* Effect.fail(
          new AntigravityInstallerError({
            message: `Refusing accidental Antigravity CLI downgrade (${currentActive.version} -> ${manifest.version}).`
          })
        )
      }

      const versionDir = pathSvc.join(runtimesDir, manifest.version)
      if (yield* fsExists(fileSys, versionDir)) {
        const existingBin = yield* findExtractedAntigravityBinaryEffect(versionDir)
        if (existingBin) {
          const verifiedVer = yield* Effect.tryPromise({
            try: () => probeAntigravityBinaryVersion(existingBin),
            catch: toInstallerError
          })
          if (verifiedVer === manifest.version) {
            const aliasPath =
              process.platform === "win32"
                ? existingBin
                : pathSvc.join(pathSvc.dirname(existingBin), "agy")
            const aliasExists = yield* fsExists(fileSys, aliasPath)
            const record: ManagedAntigravityActiveRecord = {
              version: manifest.version,
              binaryPath: existingBin,
              agyAliasPath: aliasExists ? aliasPath : existingBin,
              sha512: manifest.sha512,
              installedAtMs: Date.now()
            }
            const activeTmp = pathSvc.join(runtimesDir, `active.json.tmp-${randomUUID().slice(0, 8)}`)
            yield* fileSys
              .writeFileString(activeTmp, `${JSON.stringify(record, null, 2)}\n`)
              .pipe(Effect.mapError(toInstallerError))
            yield* Effect.tryPromise(() => fsp.chmod(activeTmp, 0o600)).pipe(Effect.ignore)
            yield* fileSys
              .rename(activeTmp, pathSvc.join(runtimesDir, "active.json"))
              .pipe(Effect.mapError(toInstallerError))
            opts?.onProgress?.({
              phase: "ready",
              version: manifest.version,
              downloadedBytes: 0,
              totalBytes: 0
            })
            return record
          }
        }
        yield* Effect.tryPromise(() => setDirectoryModeRecursiveAsync(versionDir, true)).pipe(
          Effect.ignore
        )
        yield* fileSys
          .remove(versionDir, { recursive: true, force: true })
          .pipe(Effect.mapError(toInstallerError))
      }

      const resp = yield* Effect.tryPromise({
        try: () =>
          fetchFn(manifest.url, {
            redirect: "error",
            signal: AbortSignal.timeout(5 * 60 * 1000)
          }),
        catch: toInstallerError
      })
      if (!resp.ok || !resp.body) {
        return yield* Effect.fail(
          new AntigravityInstallerError({
            message: `Antigravity CLI download failed (HTTP ${resp.status})`
          })
        )
      }
      const totalHeader = resp.headers.get("content-length")
      const totalBytes = totalHeader ? Number.parseInt(totalHeader, 10) || null : null

      const stagingDir = pathSvc.join(
        runtimesDir,
        `${manifest.version}.staging-${randomUUID().slice(0, 8)}`
      )
      const stream = Readable.fromWeb(resp.body as unknown as NodeReadableStream<Uint8Array>)

      yield* Effect.tryPromise({
        try: () =>
          streamSha512AndExtractTarGz({
            body: stream,
            stagingDir,
            expectedSha512: manifest.sha512,
            onProgress: (downloadedBytes) => {
              opts?.onProgress?.({
                phase: "downloading",
                version: manifest.version,
                downloadedBytes,
                totalBytes
              })
            }
          }),
        catch: toInstallerError
      })

      opts?.onProgress?.({
        phase: "verifying",
        version: manifest.version,
        downloadedBytes: totalBytes ?? 0,
        totalBytes
      })

      const stagedBin = yield* findExtractedAntigravityBinaryEffect(stagingDir)
      if (!stagedBin) {
        yield* fileSys.remove(stagingDir, { recursive: true, force: true }).pipe(Effect.ignore)
        return yield* Effect.fail(
          new AntigravityInstallerError({
            message: "Unpacked Antigravity archive did not contain an 'antigravity' executable."
          })
        )
      }

      if (process.platform !== "win32") {
        yield* Effect.tryPromise({
          try: () => fsp.chmod(stagedBin, 0o755),
          catch: toInstallerError
        })
        const siblingAgy = pathSvc.join(pathSvc.dirname(stagedBin), "agy")
        if (!(yield* fsExists(fileSys, siblingAgy))) {
          yield* Effect.tryPromise({
            try: () => fsp.symlink(pathSvc.basename(stagedBin), siblingAgy),
            catch: toInstallerError
          })
        }
      }

      yield* fileSys.rename(stagingDir, versionDir).pipe(Effect.mapError(toInstallerError))
      const finalBin = pathSvc.join(versionDir, pathSvc.relative(stagingDir, stagedBin))
      const finalAlias =
        process.platform === "win32" ? finalBin : pathSvc.join(pathSvc.dirname(finalBin), "agy")

      // Lock the managed version directory read-only (`chmod -R a-w`) so `agy`'s internal
      // self-updater can never overwrite or mutate the verified binary.
      yield* Effect.tryPromise({
        try: () => setDirectoryModeRecursiveAsync(versionDir, false),
        catch: toInstallerError
      })

      const finalAliasExists = yield* fsExists(fileSys, finalAlias)
      const record: ManagedAntigravityActiveRecord = {
        version: manifest.version,
        binaryPath: finalBin,
        agyAliasPath: finalAliasExists ? finalAlias : finalBin,
        sha512: manifest.sha512,
        installedAtMs: Date.now()
      }

      const activeTmp = pathSvc.join(runtimesDir, `active.json.tmp-${randomUUID().slice(0, 8)}`)
      yield* fileSys
        .writeFileString(activeTmp, `${JSON.stringify(record, null, 2)}\n`)
        .pipe(Effect.mapError(toInstallerError))
      yield* Effect.tryPromise(() => fsp.chmod(activeTmp, 0o600)).pipe(Effect.ignore)
      yield* fileSys
        .rename(activeTmp, pathSvc.join(runtimesDir, "active.json"))
        .pipe(Effect.mapError(toInstallerError))

      yield* pruneUnusedAntigravityVersionsEffect({ runtimesDir })

      opts?.onProgress?.({
        phase: "ready",
        version: manifest.version,
        downloadedBytes: totalBytes ?? 0,
        totalBytes
      })
      return record
    }).pipe(Effect.ensuring(releaseLock))
  })
}

/**
 * Downloads, SHA-512-verifies, unpacks (`antigravity` + `agy` symlink), locks read-only
 * (`chmod -R a-w`), and activates the latest Google Antigravity CLI release.
 */
export async function installOrUpdateAntigravityCli(opts?: {
  readonly runtimesDir?: string | undefined
  readonly target?: AntigravityManifestTarget | undefined
  readonly manifestBaseUrl?: string | undefined
  readonly forceDowngrade?: boolean | undefined
  readonly skipOriginCheckForTest?: boolean | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onProgress?: ((progress: AntigravityInstallProgress) => void) | undefined
}): Promise<ManagedAntigravityActiveRecord> {
  return Effect.runPromise(
    installOrUpdateAntigravityCliEffect(opts).pipe(Effect.provide(NodePersistenceLayer))
  )
}

export function acquireAntigravityRuntimeLeaseEffect(opts: {
  readonly pid: number
  readonly version: string
  readonly runtimesDir?: string | undefined
}): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const runtimesDir = pathSvc.resolve(opts.runtimesDir ?? defaultAntigravityRuntimesDir())
    const leasesDir = pathSvc.join(runtimesDir, "leases")
    yield* fileSys.makeDirectory(leasesDir, { recursive: true, mode: 0o700 })
    const leasePath = pathSvc.join(leasesDir, `${opts.pid}.json`)
    yield* fileSys.writeFileString(
      leasePath,
      `${JSON.stringify({ pid: opts.pid, version: opts.version, startedAtMs: Date.now() })}\n`,
      { mode: 0o600 }
    )
    return leasePath
  })
}

export function acquireAntigravityRuntimeLease(opts: {
  readonly pid: number
  readonly version: string
  readonly runtimesDir?: string | undefined
}): string {
  return Effect.runSync(
    acquireAntigravityRuntimeLeaseEffect(opts).pipe(Effect.provide(SyncCompatPersistenceLayer))
  )
}

export function releaseAntigravityRuntimeLeaseEffect(
  leasePath: string | null | undefined
): Effect.Effect<void, never, FileSystem.FileSystem> {
  if (!leasePath) return Effect.void
  return Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    yield* fileSys.remove(leasePath, { force: true }).pipe(Effect.ignore)
  })
}

export function releaseAntigravityRuntimeLease(leasePath: string | null | undefined): void {
  if (!leasePath) return
  try {
    syncRemove(leasePath, { force: true })
  } catch {
    // ignore
  }
}

export function pruneUnusedAntigravityVersionsEffect(opts?: {
  readonly runtimesDir?: string | undefined
  readonly isPidAlive?: ((pid: number) => boolean) | undefined
  readonly unlockDir?: ((dirPath: string) => Effect.Effect<void>) | undefined
}): Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const runtimesDir = pathSvc.resolve(opts?.runtimesDir ?? defaultAntigravityRuntimesDir())
    if (!(yield* fsExists(fileSys, runtimesDir))) return []
    const isAlive = opts?.isPidAlive ?? defaultIsProcessAlive
    const active = yield* readManagedActiveRecordEffect(runtimesDir)

    const leasedVersions = new Set<string>()
    const leasesDir = pathSvc.join(runtimesDir, "leases")
    if (yield* fsExists(fileSys, leasesDir)) {
      const leaseEntries = yield* fileSys.readDirectory(leasesDir).pipe(
        Effect.orElseSucceed(() => [] as ReadonlyArray<string>)
      )
      for (const f of leaseEntries) {
        if (!f.endsWith(".json")) continue
        const full = pathSvc.join(leasesDir, f)
        const rawOpt = yield* fileSys.readFileString(full).pipe(Effect.option)
        if (Option.isNone(rawOpt)) {
          yield* fileSys.remove(full, { force: true }).pipe(Effect.ignore)
          continue
        }
        try {
          const parsed = JSON.parse(rawOpt.value) as {
            readonly pid?: number
            readonly version?: string
          }
          if (parsed.pid && isAlive(parsed.pid) && parsed.version) {
            leasedVersions.add(parsed.version)
          } else {
            yield* fileSys.remove(full, { force: true }).pipe(Effect.ignore)
          }
        } catch {
          yield* fileSys.remove(full, { force: true }).pipe(Effect.ignore)
        }
      }
    }

    const rootEntries = yield* fileSys.readDirectory(runtimesDir).pipe(
      Effect.orElseSucceed(() => [] as ReadonlyArray<string>)
    )
    const versionDirs: Array<string> = []
    for (const name of rootEntries) {
      if (parseAntigravitySemver(name) === null) continue
      const stOpt = yield* fileSys.stat(pathSvc.join(runtimesDir, name)).pipe(Effect.option)
      if (Option.isSome(stOpt) && stOpt.value.type === "Directory") {
        versionDirs.push(name)
      }
    }
    versionDirs.sort((a, b) => compareAntigravitySemver(b, a))

    // Keep active version + 1 most recent rollback version + any version with a live PID lease
    const keep = new Set<string>(leasedVersions)
    if (active?.version) keep.add(active.version)
    for (const v of versionDirs) {
      if (keep.size < (active?.version ? 2 : 1) + leasedVersions.size) {
        keep.add(v)
      }
    }

    const unlockDir =
      opts?.unlockDir ??
      ((dirPath: string) =>
        Effect.tryPromise(() => setDirectoryModeRecursiveAsync(dirPath, true)).pipe(Effect.ignore))

    const removed: Array<string> = []
    for (const v of versionDirs) {
      if (keep.has(v)) continue
      const dir = pathSvc.join(runtimesDir, v)
      yield* unlockDir(dir)
      const rmRes = yield* fileSys.remove(dir, { recursive: true, force: true }).pipe(Effect.option)
      if (Option.isSome(rmRes)) {
        removed.push(v)
      }
    }
    return removed
  })
}

export function pruneUnusedAntigravityVersions(opts?: {
  readonly runtimesDir?: string | undefined
  readonly isPidAlive?: ((pid: number) => boolean) | undefined
}): ReadonlyArray<string> {
  return Effect.runSync(
    pruneUnusedAntigravityVersionsEffect({
      ...opts,
      unlockDir: (dirPath) =>
        Effect.sync(() => {
          try {
            setDirectoryModeRecursiveSync(dirPath, true)
          } catch {
            // ignore
          }
        })
    }).pipe(Effect.provide(SyncCompatPersistenceLayer))
  )
}

function expandHomePath(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === "~") return os.homedir()
  if (trimmed.startsWith("~/")) return path.join(os.homedir(), trimmed.slice(2))
  return trimmed
}

function isExecutableFileEffect(
  candidate: string,
  skipPosixExecCheck = false
): Effect.Effect<boolean, never, FileSystem.FileSystem> {
  return Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    if (!(yield* fsExists(fileSys, candidate))) return false
    const stOpt = yield* fileSys.stat(candidate).pipe(Effect.option)
    if (Option.isNone(stOpt) || stOpt.value.type !== "File") return false
    if (process.platform !== "win32" && !skipPosixExecCheck) {
      return yield* Effect.tryPromise(() => fsp.access(candidate, fs.constants.X_OK)).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false)
      )
    }
    return true
  })
}

export function resolveAntigravityBinaryPathEffect(opts?: {
  readonly customBinaryPath?: string | undefined
  readonly runtimesDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly preferManaged?: boolean | undefined
  readonly probeVersionImpl?:
    | ((binaryPath: string, envOverride?: NodeJS.ProcessEnv) => Promise<string | null>)
    | undefined
  readonly skipPosixExecCheck?: boolean | undefined
}): Effect.Effect<ResolvedAntigravityBinary, never, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const runtimesDir = pathSvc.resolve(opts?.runtimesDir ?? defaultAntigravityRuntimesDir())
    const explicitEnv = opts?.env
    const probeFn = opts?.probeVersionImpl ?? probeAntigravityBinaryVersion
    const skipExecCheck = opts?.skipPosixExecCheck === true

    const safeCanonical = (p: string): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> =>
      fileSys.realPath(p).pipe(Effect.orElseSucceed(() => pathSvc.resolve(p)))

    const canonRuntimesDir = yield* safeCanonical(runtimesDir)
    const isInsideManagedDir = (
      candidate: string
    ): Effect.Effect<boolean, never, FileSystem.FileSystem | Path.Path> =>
      safeCanonical(candidate).pipe(
        Effect.map(
          (canon) => canon === canonRuntimesDir || canon.startsWith(`${canonRuntimesDir}${pathSvc.sep}`)
        )
      )

    // 1. Explicit custom binary path (fail closed if configured)
    const custom = opts?.customBinaryPath?.trim() ?? ""
    if (custom.length > 0) {
      const resolvedCustom = pathSvc.resolve(expandHomePath(custom))
      if (!(yield* isExecutableFileEffect(resolvedCustom, skipExecCheck))) {
        return {
          binaryPath: resolvedCustom,
          source: "custom" as const,
          detectedVersion: null,
          minVersionMet: false,
          error: `Configured Antigravity binary is missing or not executable: ${resolvedCustom}`
        }
      }
      const probeRes = yield* Effect.tryPromise({
        try: () => probeFn(resolvedCustom, explicitEnv),
        catch: toInstallerError
      }).pipe(
        Effect.match({
          onFailure: (err) => ({ ok: false as const, err: err.cause ?? err }),
          onSuccess: (ver) => ({ ok: true as const, ver })
        })
      )
      if (!probeRes.ok) {
        return {
          binaryPath: resolvedCustom,
          source: "custom" as const,
          detectedVersion: null,
          minVersionMet: false,
          error: normalizeAntigravityRuntimeError(probeRes.err, "Antigravity CLI")
        }
      }
      const ver = probeRes.ver
      const supported = isAntigravityVersionSupported(ver)
      return {
        binaryPath: resolvedCustom,
        source: "custom" as const,
        detectedVersion: ver,
        minVersionMet: supported,
        error: supported
          ? null
          : `Antigravity CLI ${ver ?? "unknown"} is incompatible (requires >= ${MIN_ANTIGRAVITY_ACP_VERSION} < 2.0.0; >= ${RECOMMENDED_ANTIGRAVITY_ACP_VERSION} recommended).`
      }
    }

    const resolveManagedCandidate = (): Effect.Effect<
      ResolvedAntigravityBinary | null,
      never,
      FileSystem.FileSystem | Path.Path
    > =>
      Effect.gen(function*() {
        const active = yield* readManagedActiveRecordEffect(runtimesDir)
        if (!active || !(yield* isExecutableFileEffect(active.binaryPath, skipExecCheck))) return null
        const probeRes = yield* Effect.tryPromise({
          try: () => probeFn(active.binaryPath, explicitEnv),
          catch: toInstallerError
        }).pipe(
          Effect.match({
            onFailure: (err) => ({ ok: false as const, err: err.cause ?? err }),
            onSuccess: (ver) => ({ ok: true as const, ver })
          })
        )
        if (!probeRes.ok) {
          return {
            binaryPath: active.binaryPath,
            source: "managed" as const,
            detectedVersion: null,
            minVersionMet: false,
            error: normalizeAntigravityRuntimeError(probeRes.err, "Antigravity CLI")
          }
        }
        const ver = probeRes.ver
        if (ver === active.version && isAntigravityVersionSupported(ver)) {
          return {
            binaryPath: active.binaryPath,
            source: "managed" as const,
            detectedVersion: ver,
            minVersionMet: true,
            error: null
          }
        }
        // Managed binary drifted or was corrupted -> unlock & remove so next install is clean
        const verDir = pathSvc.join(runtimesDir, active.version)
        if (verDir.startsWith(`${runtimesDir}${pathSvc.sep}`)) {
          yield* Effect.tryPromise(() => setDirectoryModeRecursiveAsync(verDir, true)).pipe(
            Effect.ignore
          )
          yield* fileSys.remove(verDir, { recursive: true, force: true }).pipe(Effect.ignore)
        }
        return null
      })

    if (opts?.preferManaged === true) {
      const managedFirst = yield* resolveManagedCandidate()
      if (managedFirst) return managedFirst
    }

    // 2. PATH-first resolution (#47244): prefer a healthy `>= 1.5.1 < 2` `agy` on PATH,
    // falling back automatically to OpenAgents' SHA-512 managed runtime if PATH is missing or incompatible.
    const systemCandidates: Array<string> = []
    if (explicitEnv !== undefined) {
      const rawPath =
        process.platform === "win32"
          ? Object.entries(explicitEnv).find(([k]) => k.toUpperCase() === "PATH")?.[1] ?? ""
          : explicitEnv["PATH"] ?? ""
      for (const dir of rawPath.split(path.delimiter)) {
        const cleanDir = dir.trim()
        if (!cleanDir) continue
        if (process.platform === "win32") {
          systemCandidates.push(
            pathSvc.join(cleanDir, "agy.exe"),
            pathSvc.join(cleanDir, "agy.cmd"),
            pathSvc.join(cleanDir, "antigravity.exe")
          )
        } else {
          systemCandidates.push(
            pathSvc.join(cleanDir, "agy"),
            pathSvc.join(cleanDir, "antigravity")
          )
        }
      }
    } else {
      const shellEnv = yield* Effect.tryPromise(() =>
        resolveLoginShellEnv().catch(() => getFastFallbackShellEnv())
      ).pipe(Effect.orElseSucceed(() => getFastFallbackShellEnv()))
      const augmentedPath = buildAugmentedDeveloperPath(shellEnv["PATH"])
      const home = os.homedir()
      for (const dir of augmentedPath.split(path.delimiter)) {
        if (!dir) continue
        if (process.platform === "win32") {
          systemCandidates.push(
            pathSvc.join(dir, "agy.exe"),
            pathSvc.join(dir, "antigravity.exe")
          )
        } else {
          systemCandidates.push(pathSvc.join(dir, "agy"), pathSvc.join(dir, "antigravity"))
        }
      }
      if (process.platform === "win32") {
        systemCandidates.push(
          pathSvc.join(process.env["LOCALAPPDATA"] ?? "", "agy", "bin", "agy.exe"),
          pathSvc.join(home, ".gemini", "bin", "agy.exe")
        )
      } else {
        systemCandidates.push(
          pathSvc.join(home, ".local", "bin", "agy"),
          pathSvc.join(home, ".gemini", "bin", "agy"),
          "/opt/homebrew/bin/agy",
          "/usr/local/bin/agy"
        )
      }
    }

    let incompatibleSystem: ResolvedAntigravityBinary | null = null
    const seen = new Set<string>()
    for (const candidate of systemCandidates) {
      if (!candidate || seen.has(candidate)) continue
      seen.add(candidate)
      if (!(yield* isExecutableFileEffect(candidate, skipExecCheck))) continue
      if (yield* isInsideManagedDir(candidate)) continue
      const probeRes = yield* Effect.tryPromise({
        try: () => probeFn(candidate, explicitEnv),
        catch: toInstallerError
      }).pipe(
        Effect.match({
          onFailure: (err) => ({ ok: false as const, err: err.cause ?? err }),
          onSuccess: (ver) => ({ ok: true as const, ver })
        })
      )
      if (!probeRes.ok) {
        incompatibleSystem ??= {
          binaryPath: candidate,
          source: "system",
          detectedVersion: null,
          minVersionMet: false,
          error: normalizeAntigravityRuntimeError(probeRes.err, "Antigravity CLI")
        }
        continue
      }
      const ver = probeRes.ver
      if (isAntigravityVersionSupported(ver)) {
        return {
          binaryPath: candidate,
          source: "system" as const,
          detectedVersion: ver,
          minVersionMet: true,
          error: null
        }
      }
      incompatibleSystem ??= {
        binaryPath: candidate,
        source: "system",
        detectedVersion: ver,
        minVersionMet: false,
        error: `Detected system Antigravity CLI (${ver ?? "unknown"}) is incompatible (requires >= ${MIN_ANTIGRAVITY_ACP_VERSION} < 2.0.0; >= ${RECOMMENDED_ANTIGRAVITY_ACP_VERSION} recommended). Click Install/Update CLI in Settings.`
      }
    }

    // 3. Fallback to OpenAgents' SHA-512 managed active binary (#47244)
    if (opts?.preferManaged !== true) {
      const managedFallback = yield* resolveManagedCandidate()
      if (managedFallback) return managedFallback
    }

    if (incompatibleSystem) {
      return incompatibleSystem
    }

    return {
      binaryPath: null,
      source: null,
      detectedVersion: null,
      minVersionMet: false,
      error: null
    }
  })
}

export async function resolveAntigravityBinaryPath(opts?: {
  readonly customBinaryPath?: string | undefined
  readonly runtimesDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly preferManaged?: boolean | undefined
}): Promise<ResolvedAntigravityBinary> {
  return Effect.runPromise(
    resolveAntigravityBinaryPathEffect(opts).pipe(Effect.provide(NodePersistenceLayer))
  )
}
