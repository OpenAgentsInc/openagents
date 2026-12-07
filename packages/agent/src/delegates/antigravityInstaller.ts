// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import { execFile, execFileSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import type { ReadableStream as NodeReadableStream } from "node:stream/web"
import { promisify } from "node:util"
import zlib from "node:zlib"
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
    if (fs.existsSync("/etc/alpine-release")) return true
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
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          if (process.platform !== "win32") {
            fs.accessSync(candidate, fs.constants.X_OK)
          }
          return candidate
        }
      } catch {
        // continue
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

export function setDirectoryReadOnlyRecursive(dirPath: string): void {
  if (process.platform === "win32") return
  const entries = fs.readdirSync(dirPath, { withFileTypes: true })
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      setDirectoryReadOnlyRecursive(full)
      fs.chmodSync(full, 0o555)
    } else if (entry.isFile()) {
      const st = fs.statSync(full)
      const isExec = (st.mode & 0o111) !== 0
      fs.chmodSync(full, isExec ? 0o555 : 0o444)
    }
  }
  fs.chmodSync(dirPath, 0o555)
}

export function setDirectoryOwnerWritableRecursive(dirPath: string): void {
  if (process.platform === "win32" || !fs.existsSync(dirPath)) return
  fs.chmodSync(dirPath, 0o755)
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      setDirectoryOwnerWritableRecursive(full)
    } else if (entry.isFile()) {
      const st = fs.statSync(full)
      const isExec = (st.mode & 0o111) !== 0
      fs.chmodSync(full, isExec ? 0o755 : 0o644)
    }
  }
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
  fs.rmSync(opts.stagingDir, { recursive: true, force: true })
  fs.mkdirSync(opts.stagingDir, { recursive: true, mode: 0o700 })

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

  const drain = (): void => {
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
        fs.mkdirSync(dest, { recursive: true, mode: 0o755 })
      } else if (cur.type === 0x30 || cur.type === 0x00) {
        fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o755 })
        fs.writeFileSync(dest, data, { mode: cur.mode & 0o777 })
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
      drain()
    }
    await new Promise<void>((resolve, reject) => {
      gunzip.once("end", resolve)
      gunzip.once("error", reject)
      gunzip.end()
    })
    if (gzErr) throw gzErr
    drain()
    if (pending !== null) throw new Error("Truncated Antigravity CLI archive")

    const actualSha512 = hasher.digest("hex").toLowerCase()
    if (actualSha512 !== opts.expectedSha512.trim().toLowerCase()) {
      throw new Error(
        `checksum_mismatch: expected SHA-512 ${opts.expectedSha512.slice(0, 16)}…, got ${actualSha512.slice(0, 16)}…`
      )
    }
    return actualSha512
  } catch (err) {
    fs.rmSync(opts.stagingDir, { recursive: true, force: true })
    throw err
  }
}

function findExtractedAntigravityBinary(dir: string): string | null {
  const candidates =
    process.platform === "win32"
      ? ["antigravity.exe", "agy.exe"]
      : ["antigravity", "agy"]
  for (const name of candidates) {
    const direct = path.join(dir, name)
    if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return direct
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    for (const name of candidates) {
      const nested = path.join(dir, entry.name, name)
      if (fs.existsSync(nested) && fs.statSync(nested).isFile()) return nested
    }
  }
  return null
}

function acquireInstallLock(runtimesDir: string): () => void {
  fs.mkdirSync(runtimesDir, { recursive: true, mode: 0o700 })
  const lockPath = path.join(runtimesDir, ".install.lock")
  if (fs.existsSync(lockPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(lockPath, "utf8")) as {
        readonly pid?: number
        readonly createdAtMs?: number
      }
      const isStale =
        !existing.pid ||
        !defaultIsProcessAlive(existing.pid) ||
        Date.now() - (existing.createdAtMs ?? 0) > INSTALL_LOCK_STALE_MS
      if (isStale) {
        fs.rmSync(lockPath, { force: true })
      } else {
        throw new Error("Another Antigravity CLI installation is already in progress.")
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("already in progress")) throw err
      fs.rmSync(lockPath, { force: true })
    }
  }
  fs.writeFileSync(
    lockPath,
    JSON.stringify({ pid: process.pid, createdAtMs: Date.now() }),
    { flag: "wx", mode: 0o600 }
  )
  return () => {
    try {
      fs.rmSync(lockPath, { force: true })
    } catch {
      // ignore
    }
  }
}

export function readManagedActiveRecord(
  runtimesDir: string = defaultAntigravityRuntimesDir()
): ManagedAntigravityActiveRecord | null {
  const activePath = path.join(runtimesDir, "active.json")
  try {
    if (!fs.existsSync(activePath)) return null
    return JSON.parse(fs.readFileSync(activePath, "utf8")) as ManagedAntigravityActiveRecord
  } catch {
    return null
  }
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
  const runtimesDir = path.resolve(opts?.runtimesDir ?? defaultAntigravityRuntimesDir())
  const fetchFn = opts?.fetchImpl ?? fetch
  const releaseLock = acquireInstallLock(runtimesDir)

  try {
    opts?.onProgress?.({ phase: "manifest", downloadedBytes: 0, totalBytes: null })
    const manifest = await fetchAntigravityReleaseManifest({
      ...(opts?.target ? { target: opts.target } : {}),
      ...(opts?.manifestBaseUrl ? { manifestBaseUrl: opts.manifestBaseUrl } : {}),
      fetchImpl: fetchFn
    })

    if (!opts?.skipOriginCheckForTest && !opts?.manifestBaseUrl) {
      validateAntigravityArtifactUrl(manifest.url)
    }

    const currentActive = readManagedActiveRecord(runtimesDir)
    if (
      currentActive &&
      !opts?.forceDowngrade &&
      compareAntigravitySemver(manifest.version, currentActive.version) < 0
    ) {
      throw new Error(
        `Refusing accidental Antigravity CLI downgrade (${currentActive.version} -> ${manifest.version}).`
      )
    }

    const versionDir = path.join(runtimesDir, manifest.version)
    if (fs.existsSync(versionDir)) {
      const existingBin = findExtractedAntigravityBinary(versionDir)
      if (existingBin) {
        const verifiedVer = await probeAntigravityBinaryVersion(existingBin)
        if (verifiedVer === manifest.version) {
          const aliasPath =
            process.platform === "win32"
              ? existingBin
              : path.join(path.dirname(existingBin), "agy")
          const record: ManagedAntigravityActiveRecord = {
            version: manifest.version,
            binaryPath: existingBin,
            agyAliasPath: fs.existsSync(aliasPath) ? aliasPath : existingBin,
            sha512: manifest.sha512,
            installedAtMs: Date.now()
          }
          const activeTmp = path.join(runtimesDir, `active.json.tmp-${randomUUID().slice(0, 8)}`)
          fs.writeFileSync(activeTmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
          fs.renameSync(activeTmp, path.join(runtimesDir, "active.json"))
          opts?.onProgress?.({
            phase: "ready",
            version: manifest.version,
            downloadedBytes: 0,
            totalBytes: 0
          })
          return record
        }
      }
      setDirectoryOwnerWritableRecursive(versionDir)
      fs.rmSync(versionDir, { recursive: true, force: true })
    }

    const resp = await fetchFn(manifest.url, {
      redirect: "error",
      signal: AbortSignal.timeout(5 * 60 * 1000)
    })
    if (!resp.ok || !resp.body) {
      throw new Error(`Antigravity CLI download failed (HTTP ${resp.status})`)
    }
    const totalHeader = resp.headers.get("content-length")
    const totalBytes = totalHeader ? Number.parseInt(totalHeader, 10) || null : null

    const stagingDir = path.join(runtimesDir, `${manifest.version}.staging-${randomUUID().slice(0, 8)}`)
    const stream = Readable.fromWeb(resp.body as unknown as NodeReadableStream<Uint8Array>)

    await streamSha512AndExtractTarGz({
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
    })

    opts?.onProgress?.({
      phase: "verifying",
      version: manifest.version,
      downloadedBytes: totalBytes ?? 0,
      totalBytes
    })

    const stagedBin = findExtractedAntigravityBinary(stagingDir)
    if (!stagedBin) {
      fs.rmSync(stagingDir, { recursive: true, force: true })
      throw new Error("Unpacked Antigravity archive did not contain an 'antigravity' executable.")
    }

    if (process.platform !== "win32") {
      fs.chmodSync(stagedBin, 0o755)
      const siblingAgy = path.join(path.dirname(stagedBin), "agy")
      if (!fs.existsSync(siblingAgy)) {
        fs.symlinkSync(path.basename(stagedBin), siblingAgy)
      }
    }

    fs.renameSync(stagingDir, versionDir)
    const finalBin = path.join(versionDir, path.relative(stagingDir, stagedBin))
    const finalAlias =
      process.platform === "win32" ? finalBin : path.join(path.dirname(finalBin), "agy")

    // Lock the managed version directory read-only (`chmod -R a-w`) so `agy`'s internal
    // self-updater can never overwrite or mutate the verified binary.
    setDirectoryReadOnlyRecursive(versionDir)

    const record: ManagedAntigravityActiveRecord = {
      version: manifest.version,
      binaryPath: finalBin,
      agyAliasPath: fs.existsSync(finalAlias) ? finalAlias : finalBin,
      sha512: manifest.sha512,
      installedAtMs: Date.now()
    }

    const activeTmp = path.join(runtimesDir, `active.json.tmp-${randomUUID().slice(0, 8)}`)
    fs.writeFileSync(activeTmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
    fs.renameSync(activeTmp, path.join(runtimesDir, "active.json"))

    pruneUnusedAntigravityVersions({ runtimesDir })

    opts?.onProgress?.({
      phase: "ready",
      version: manifest.version,
      downloadedBytes: totalBytes ?? 0,
      totalBytes
    })
    return record
  } finally {
    releaseLock()
  }
}

export function acquireAntigravityRuntimeLease(opts: {
  readonly pid: number
  readonly version: string
  readonly runtimesDir?: string | undefined
}): string {
  const runtimesDir = path.resolve(opts.runtimesDir ?? defaultAntigravityRuntimesDir())
  const leasesDir = path.join(runtimesDir, "leases")
  fs.mkdirSync(leasesDir, { recursive: true, mode: 0o700 })
  const leasePath = path.join(leasesDir, `${opts.pid}.json`)
  fs.writeFileSync(
    leasePath,
    `${JSON.stringify({ pid: opts.pid, version: opts.version, startedAtMs: Date.now() })}\n`,
    { mode: 0o600 }
  )
  return leasePath
}

export function releaseAntigravityRuntimeLease(leasePath: string | null | undefined): void {
  if (!leasePath) return
  try {
    fs.rmSync(leasePath, { force: true })
  } catch {
    // ignore
  }
}

export function pruneUnusedAntigravityVersions(opts?: {
  readonly runtimesDir?: string | undefined
  readonly isPidAlive?: ((pid: number) => boolean) | undefined
}): ReadonlyArray<string> {
  const runtimesDir = path.resolve(opts?.runtimesDir ?? defaultAntigravityRuntimesDir())
  if (!fs.existsSync(runtimesDir)) return []
  const isAlive = opts?.isPidAlive ?? defaultIsProcessAlive
  const active = readManagedActiveRecord(runtimesDir)

  const leasedVersions = new Set<string>()
  const leasesDir = path.join(runtimesDir, "leases")
  if (fs.existsSync(leasesDir)) {
    for (const f of fs.readdirSync(leasesDir)) {
      if (!f.endsWith(".json")) continue
      const full = path.join(leasesDir, f)
      try {
        const parsed = JSON.parse(fs.readFileSync(full, "utf8")) as {
          readonly pid?: number
          readonly version?: string
        }
        if (parsed.pid && isAlive(parsed.pid) && parsed.version) {
          leasedVersions.add(parsed.version)
        } else {
          fs.rmSync(full, { force: true })
        }
      } catch {
        fs.rmSync(full, { force: true })
      }
    }
  }

  const versionDirs = fs
    .readdirSync(runtimesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && parseAntigravitySemver(d.name) !== null)
    .map((d) => d.name)
    .sort((a, b) => compareAntigravitySemver(b, a))

  // Keep active version + 1 most recent rollback version + any version with a live PID lease
  const keep = new Set<string>(leasedVersions)
  if (active?.version) keep.add(active.version)
  for (const v of versionDirs) {
    if (keep.size < (active?.version ? 2 : 1) + leasedVersions.size) {
      keep.add(v)
    }
  }

  const removed: Array<string> = []
  for (const v of versionDirs) {
    if (keep.has(v)) continue
    const dir = path.join(runtimesDir, v)
    try {
      setDirectoryOwnerWritableRecursive(dir)
      fs.rmSync(dir, { recursive: true, force: true })
      removed.push(v)
    } catch {
      // ignore
    }
  }
  return removed
}

function expandHomePath(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === "~") return os.homedir()
  if (trimmed.startsWith("~/")) return path.join(os.homedir(), trimmed.slice(2))
  return trimmed
}

function isExecutableFile(candidate: string): boolean {
  try {
    if (!fs.existsSync(candidate)) return false
    const st = fs.statSync(candidate)
    if (!st.isFile()) return false
    if (process.platform !== "win32") {
      fs.accessSync(candidate, fs.constants.X_OK)
    }
    return true
  } catch {
    return false
  }
}

export async function resolveAntigravityBinaryPath(opts?: {
  readonly customBinaryPath?: string | undefined
  readonly runtimesDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly preferManaged?: boolean | undefined
}): Promise<ResolvedAntigravityBinary> {
  const runtimesDir = path.resolve(opts?.runtimesDir ?? defaultAntigravityRuntimesDir())
  const explicitEnv = opts?.env

  const safeCanonical = (p: string): string => {
    try {
      return fs.realpathSync(p)
    } catch {
      return path.resolve(p)
    }
  }
  const canonRuntimesDir = safeCanonical(runtimesDir)
  const isInsideManagedDir = (candidate: string): boolean => {
    const canon = safeCanonical(candidate)
    return canon === canonRuntimesDir || canon.startsWith(`${canonRuntimesDir}${path.sep}`)
  }

  // 1. Explicit custom binary path (fail closed if configured)
  const custom = opts?.customBinaryPath?.trim() ?? ""
  if (custom.length > 0) {
    const resolvedCustom = path.resolve(expandHomePath(custom))
    if (!isExecutableFile(resolvedCustom)) {
      return {
        binaryPath: resolvedCustom,
        source: "custom",
        detectedVersion: null,
        minVersionMet: false,
        error: `Configured Antigravity binary is missing or not executable: ${resolvedCustom}`
      }
    }
    let ver: string | null = null
    try {
      ver = await probeAntigravityBinaryVersion(resolvedCustom, explicitEnv)
    } catch (err) {
      return {
        binaryPath: resolvedCustom,
        source: "custom",
        detectedVersion: null,
        minVersionMet: false,
        error: normalizeAntigravityRuntimeError(err, "Antigravity CLI")
      }
    }
    const supported = isAntigravityVersionSupported(ver)
    return {
      binaryPath: resolvedCustom,
      source: "custom",
      detectedVersion: ver,
      minVersionMet: supported,
      error: supported
        ? null
        : `Antigravity CLI ${ver ?? "unknown"} is incompatible (requires >= ${MIN_ANTIGRAVITY_ACP_VERSION} < 2.0.0; >= ${RECOMMENDED_ANTIGRAVITY_ACP_VERSION} recommended).`
    }
  }

  const resolveManagedCandidate = async (): Promise<ResolvedAntigravityBinary | null> => {
    const active = readManagedActiveRecord(runtimesDir)
    if (!active || !isExecutableFile(active.binaryPath)) return null
    let ver: string | null = null
    try {
      ver = await probeAntigravityBinaryVersion(active.binaryPath, explicitEnv)
    } catch (err) {
      return {
        binaryPath: active.binaryPath,
        source: "managed",
        detectedVersion: null,
        minVersionMet: false,
        error: normalizeAntigravityRuntimeError(err, "Antigravity CLI")
      }
    }
    if (ver === active.version && isAntigravityVersionSupported(ver)) {
      return {
        binaryPath: active.binaryPath,
        source: "managed",
        detectedVersion: ver,
        minVersionMet: true,
        error: null
      }
    }
    // Managed binary drifted or was corrupted -> unlock & remove so next install is clean
    const verDir = path.join(runtimesDir, active.version)
    if (verDir.startsWith(`${runtimesDir}${path.sep}`)) {
      setDirectoryOwnerWritableRecursive(verDir)
      fs.rmSync(verDir, { recursive: true, force: true })
    }
    return null
  }

  if (opts?.preferManaged === true) {
    const managedFirst = await resolveManagedCandidate()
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
          path.join(cleanDir, "agy.exe"),
          path.join(cleanDir, "agy.cmd"),
          path.join(cleanDir, "antigravity.exe")
        )
      } else {
        systemCandidates.push(path.join(cleanDir, "agy"), path.join(cleanDir, "antigravity"))
      }
    }
  } else {
    const shellEnv = await resolveLoginShellEnv().catch(() => getFastFallbackShellEnv())
    const augmentedPath = buildAugmentedDeveloperPath(shellEnv["PATH"])
    const home = os.homedir()
    for (const dir of augmentedPath.split(path.delimiter)) {
      if (!dir) continue
      if (process.platform === "win32") {
        systemCandidates.push(path.join(dir, "agy.exe"), path.join(dir, "antigravity.exe"))
      } else {
        systemCandidates.push(path.join(dir, "agy"), path.join(dir, "antigravity"))
      }
    }
    if (process.platform === "win32") {
      systemCandidates.push(
        path.join(process.env["LOCALAPPDATA"] ?? "", "agy", "bin", "agy.exe"),
        path.join(home, ".gemini", "bin", "agy.exe")
      )
    } else {
      systemCandidates.push(
        path.join(home, ".local", "bin", "agy"),
        path.join(home, ".gemini", "bin", "agy"),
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
    if (!isExecutableFile(candidate)) continue
    if (isInsideManagedDir(candidate)) continue
    let ver: string | null = null
    try {
      ver = await probeAntigravityBinaryVersion(candidate, explicitEnv)
    } catch (err) {
      incompatibleSystem ??= {
        binaryPath: candidate,
        source: "system",
        detectedVersion: null,
        minVersionMet: false,
        error: normalizeAntigravityRuntimeError(err, "Antigravity CLI")
      }
      continue
    }
    if (isAntigravityVersionSupported(ver)) {
      return {
        binaryPath: candidate,
        source: "system",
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
    const managedFallback = await resolveManagedCandidate()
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
}
