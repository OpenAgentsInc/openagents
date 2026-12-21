/**
 * Listening sidecar process hygiene, ephemeral temp-binary detection, and graceful abort/drain shutdown.
 */
import { execFile } from "node:child_process"
import { setTimeout as delayMs } from "node:timers/promises"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import {
  DEFAULT_SIDECAR_ABORT_TIMEOUT_MS,
  DEFAULT_SIDECAR_DRAIN_POLL_MS,
  DEFAULT_SIDECAR_DRAIN_TIMEOUT_MS,
  DEFAULT_SIDECAR_SIGTERM_TIMEOUT_MS,
  gracefulStopSidecar,
  type GracefulStopSidecarResult
} from "@openagentsinc/agent/sidecars/HttpSidecarSupervisor.ts"
import { assertLocalPsionicEndpointUrl } from "../../runtime/localInferenceGuard.ts"
import { isServerHealthy } from "./probesAndHealthGenerate.ts"

const execFileAsync = promisify(execFile)

export interface ListeningProcessInfo {
  readonly pid: number
  readonly executablePath: string
  readonly existsOnDisk: boolean
}

export type StaleServerBinaryReason =
  | "ephemeral-temp-path"
  | "deleted-binary"
  | "binary-path-mismatch"

export interface StaleServerBinaryAssessment {
  readonly stale: boolean
  readonly reason?: StaleServerBinaryReason | undefined
  readonly detail?: string | undefined
  readonly runningPath: string | undefined
  readonly expectedPath: string
}

export interface LocalPsionicProcessProbeDeps {
  readonly execFile?:
    | ((
        command: string,
        args: ReadonlyArray<string>,
        options: { readonly timeout: number }
      ) => Promise<{ readonly stdout: string; readonly stderr?: string | undefined }>)
    | undefined
  readonly readlink?: ((filePath: string) => string) | undefined
  readonly existsSync?: ((filePath: string) => boolean) | undefined
  readonly realpathSync?: ((filePath: string) => string) | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly tmpDir?: string | undefined
}

const DELETED_SUFFIX = " (deleted)"

function stripDeletedSuffix(rawPath: string): { readonly path: string; readonly deleted: boolean } {
  const trimmed = rawPath.trim()
  if (trimmed.endsWith(DELETED_SUFFIX)) {
    return { path: trimmed.slice(0, -DELETED_SUFFIX.length).trim(), deleted: true }
  }
  return { path: trimmed, deleted: false }
}

function normalizePathPrefixForCompare(p: string, platform: NodeJS.Platform): string {
  const normalized =
    platform === "win32" ? p.replaceAll("/", "\\").toLowerCase() : p.replaceAll("\\", "/")
  return normalized.endsWith(platform === "win32" ? "\\" : "/")
    ? normalized
    : `${normalized}${platform === "win32" ? "\\" : "/"}`
}

function resolveCanonicalPath(filePath: string, realpathImpl: (p: string) => string): string {
  try {
    return realpathImpl(filePath)
  } catch {
    return path.resolve(filePath)
  }
}

/**
 * Return true if `filePath` resides inside an ephemeral OS temporary directory
 * (`/tmp/`, `/private/tmp/`, `/var/folders/`, `/private/var/folders/`, or `os.tmpdir()`).
 */
export function isEphemeralTempPath(
  filePath: string,
  deps: Pick<LocalPsionicProcessProbeDeps, "realpathSync" | "platform" | "tmpDir"> = {}
): boolean {
  const trimmed = stripDeletedSuffix(filePath).path
  if (!trimmed) return false
  const platform = deps.platform ?? process.platform
  const realpathImpl = deps.realpathSync ?? fs.realpathSync
  const tmpDir = deps.tmpDir ?? os.tmpdir()

  const tempRoots = new Set<string>()
  if (platform !== "win32") {
    tempRoots.add("/tmp")
    tempRoots.add("/private/tmp")
    tempRoots.add("/var/folders")
    tempRoots.add("/private/var/folders")
  }
  if (tmpDir && tmpDir.trim().length > 0) {
    tempRoots.add(tmpDir)
    try {
      tempRoots.add(realpathImpl(tmpDir))
    } catch {
      // ignore unresolvable tmpDir
    }
  }

  const candidates = new Set<string>([trimmed, path.resolve(trimmed)])
  try {
    candidates.add(realpathImpl(trimmed))
  } catch {
    // ignore missing/deleted path
  }

  for (const cand of candidates) {
    const normCand =
      platform === "win32" ? cand.replaceAll("/", "\\").toLowerCase() : cand.replaceAll("\\", "/")
    for (const root of tempRoots) {
      const prefix = normalizePathPrefixForCompare(root, platform)
      if (normCand.startsWith(prefix)) {
        return true
      }
    }
  }
  return false
}

function extractExecutableFromPsArgs(argsLine: string): string | undefined {
  const trimmed = argsLine.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('"')) {
    const endQuote = trimmed.indexOf('"', 1)
    if (endQuote > 1) return trimmed.slice(1, endQuote)
  }
  if (trimmed.startsWith("'")) {
    const endQuote = trimmed.indexOf("'", 1)
    if (endQuote > 1) return trimmed.slice(1, endQuote)
  }
  const flagIdx = trimmed.search(/\s--?[A-Za-z0-9]/)
  const head = flagIdx > 0 ? trimmed.slice(0, flagIdx).trim() : trimmed
  if (path.isAbsolute(head) && head.includes("psionic-")) {
    return head
  }
  const firstToken = trimmed.split(/\s+/)[0]
  return firstToken && firstToken.length > 0 ? firstToken : undefined
}

/**
 * Probe the listening process on loopback `port` and return its PID, resolved executable path,
 * and whether that executable currently exists on disk. Fails open (`undefined`) when `lsof`/`ps`
 * are unavailable or cannot resolve an absolute executable path.
 */
export async function probeListeningProcessExecutable(
  port: number,
  deps: LocalPsionicProcessProbeDeps = {}
): Promise<ListeningProcessInfo | undefined> {
  const platform = deps.platform ?? process.platform
  const execImpl =
    deps.execFile ??
    (async (
      cmd: string,
      args: ReadonlyArray<string>,
      opts: { readonly timeout: number }
    ): Promise<{ readonly stdout: string; readonly stderr?: string | undefined }> => {
      const res = await execFileAsync(cmd, [...args], {
        timeout: opts.timeout,
        encoding: "utf8",
        maxBuffer: 256 * 1024
      })
      return { stdout: String(res.stdout ?? ""), stderr: String(res.stderr ?? "") }
    })
  const readlinkImpl = deps.readlink ?? fs.readlinkSync
  const existsImpl = deps.existsSync ?? fs.existsSync

  let pids: Array<number> = []
  try {
    const { stdout } = await execImpl("lsof", ["-ti", `tcp:${port}`, "-sTCP:LISTEN"], {
      timeout: 3_000
    })
    pids = stdout
      .split(/\r?\n/)
      .map((line) => Number.parseInt(line.trim(), 10))
      .filter((pid) => Number.isInteger(pid) && pid > 1)
  } catch {
    if (platform === "linux") {
      try {
        const { stdout } = await execImpl("ss", ["-H", "-ltnp", `sport = :${port}`], {
          timeout: 3_000
        })
        const seen = new Set<number>()
        for (const m of stdout.matchAll(/\bpid=(\d+)\b/g)) {
          const pid = Number.parseInt(m[1] ?? "", 10)
          if (Number.isInteger(pid) && pid > 1) seen.add(pid)
        }
        pids = [...seen]
      } catch {
        return undefined
      }
    } else {
      return undefined
    }
  }
  if (pids.length === 0) return undefined

  for (const pid of pids) {
    if (platform === "linux") {
      try {
        const rawTarget = readlinkImpl(`/proc/${pid}/exe`)
        const { path: cleanPath, deleted } = stripDeletedSuffix(rawTarget)
        if (cleanPath && path.isAbsolute(cleanPath)) {
          return {
            pid,
            executablePath: cleanPath,
            existsOnDisk: !deleted && existsImpl(cleanPath)
          }
        }
      } catch {
        // fall through to ps
      }
    }

    try {
      const commRes = await execImpl("ps", ["-ww", "-p", String(pid), "-o", "comm="], {
        timeout: 2_000
      })
      const commRaw = commRes.stdout.split(/\r?\n/)[0] ?? ""
      const { path: commPath, deleted: commDeleted } = stripDeletedSuffix(commRaw)
      if (commPath && path.isAbsolute(commPath)) {
        return {
          pid,
          executablePath: commPath,
          existsOnDisk: !commDeleted && existsImpl(commPath)
        }
      }
    } catch {
      // fall through to ps args=
    }

    try {
      const argsRes = await execImpl("ps", ["-ww", "-p", String(pid), "-o", "args="], {
        timeout: 2_000
      })
      const argsLine = argsRes.stdout.split(/\r?\n/)[0] ?? ""
      const candidate = extractExecutableFromPsArgs(argsLine)
      if (candidate) {
        const { path: cleanPath, deleted } = stripDeletedSuffix(candidate)
        if (cleanPath && path.isAbsolute(cleanPath)) {
          return {
            pid,
            executablePath: cleanPath,
            existsOnDisk: !deleted && existsImpl(cleanPath)
          }
        }
      }
    } catch {
      // try next pid or fail open
    }
  }

  return undefined
}

/**
 * Assess whether a currently listening `psionic-qwen4-serve` binary should be restarted in favor
 * of `expectedBinPath`.
 *
 * Fail-open guarantees:
 * - If `runningBinPath` is unknown (`undefined` / empty), returns `{ stale: false }`.
 * - If `runningBinPath` resolves (`realpathSync`) to the exact same existing binary as
 *   `expectedBinPath` (e.g. explicit `PSIONIC_QWEN4_BIN` override), returns `{ stale: false }`.
 * - Otherwise, if `expectedBinPath` exists on disk, flags `deleted-binary`, `ephemeral-temp-path`
 *   (when `expectedBinPath` is non-temp), or `binary-path-mismatch` (when `expectedBinPath` is non-temp).
 */
export function isStaleOrEphemeralServerBinary(
  runningBinPath: string | undefined,
  expectedBinPath: string,
  deps: Pick<
    LocalPsionicProcessProbeDeps,
    "existsSync" | "realpathSync" | "platform" | "tmpDir"
  > & {
    readonly runningExistsOnDisk?: boolean | undefined
  } = {}
): StaleServerBinaryAssessment {
  const expectedClean = expectedBinPath.trim()
  if (!runningBinPath || runningBinPath.trim().length === 0) {
    return { stale: false, runningPath: undefined, expectedPath: expectedClean }
  }

  const existsImpl = deps.existsSync ?? fs.existsSync
  const realpathImpl = deps.realpathSync ?? fs.realpathSync
  const { path: cleanRunning, deleted: flaggedDeleted } = stripDeletedSuffix(runningBinPath)
  if (!cleanRunning) {
    return { stale: false, runningPath: undefined, expectedPath: expectedClean }
  }

  const runningExists = !flaggedDeleted && (deps.runningExistsOnDisk ?? existsImpl(cleanRunning))
  const expectedExists = expectedClean.length > 0 && existsImpl(expectedClean)

  if (!expectedExists) {
    return { stale: false, runningPath: cleanRunning, expectedPath: expectedClean }
  }

  const resolvedRunning = resolveCanonicalPath(cleanRunning, realpathImpl)
  const resolvedExpected = resolveCanonicalPath(expectedClean, realpathImpl)
  const expectedIsTemp = isEphemeralTempPath(resolvedExpected, deps)

  if (runningExists && resolvedRunning === resolvedExpected) {
    return { stale: false, runningPath: cleanRunning, expectedPath: expectedClean }
  }

  if (!runningExists) {
    return {
      stale: true,
      reason: "deleted-binary",
      detail: `running binary no longer exists on disk (${cleanRunning})`,
      runningPath: cleanRunning,
      expectedPath: expectedClean
    }
  }

  if (!expectedIsTemp && isEphemeralTempPath(cleanRunning, deps)) {
    return {
      stale: true,
      reason: "ephemeral-temp-path",
      detail: `running from ephemeral temp path (${cleanRunning}) instead of ${expectedClean}`,
      runningPath: cleanRunning,
      expectedPath: expectedClean
    }
  }

  if (!expectedIsTemp && resolvedRunning !== resolvedExpected) {
    return {
      stale: true,
      reason: "binary-path-mismatch",
      detail: `running binary (${cleanRunning}) differs from expected binary (${expectedClean})`,
      runningPath: cleanRunning,
      expectedPath: expectedClean
    }
  }

  return { stale: false, runningPath: cleanRunning, expectedPath: expectedClean }
}

export interface StopExistingPsionicOnPortOptions {
  readonly extraPids?: ReadonlyArray<number> | undefined
  readonly abortTimeoutMs?: number | undefined
  readonly drainTimeoutMs?: number | undefined
  readonly drainPollMs?: number | undefined
  readonly sigtermTimeoutMs?: number | undefined
  readonly sigkillWaitMs?: number | undefined
  readonly skipProcessScan?: boolean | undefined
}

/**
 * Gracefully drains and stops any existing local Psionic sidecar on `port` (`#14881`, `SYB-06`):
 *   1. `POST /v1/abort` (`{"abort_all": true}`, default `1.5s` timeout); if `404` / unreachable, skip drain.
 *   2. Poll `GET /health` until `in_flight_requests === 0` (or socket closes), bounded by `drainTimeoutMs` (`10s` default).
 *   3. Send `SIGTERM` (+ `accept()` wakeup) and wait up to `sigtermTimeoutMs` (`5s` default) for clean exit.
 *   4. Escalate to `SIGKILL` strictly as final fallback if wedged past `sigtermTimeoutMs`.
 */
export async function stopExistingPsionicOnPort(
  port: number,
  homeDir: string,
  fetchImpl: typeof fetch = fetch,
  options: StopExistingPsionicOnPortOptions = {}
): Promise<GracefulStopSidecarResult> {
  assertLocalPsionicEndpointUrl(`http://127.0.0.1:${port}`, {
    context: "localPsionic abort/drain",
    enforceLocalOnly: true
  })

  const pids = new Set<number>()
  if (options.extraPids) {
    for (const pid of options.extraPids) {
      if (Number.isInteger(pid) && pid > 1) pids.add(pid)
    }
  }
  const pidFile = path.join(homeDir, ".openagents", "psionic-code", "pids", `port-${port}.pid`)
  try {
    const raw = fs.readFileSync(pidFile, "utf8").trim()
    const parsed = Number.parseInt(raw, 10)
    if (Number.isInteger(parsed) && parsed > 1) pids.add(parsed)
  } catch {
    // ignore missing pid file
  }

  const skipProcessScan = options.skipProcessScan ?? fetchImpl !== fetch
  if (!skipProcessScan) {
    const candPids = new Set<number>()
    try {
      const { stdout } = await execFileAsync("lsof", ["-ti", `tcp:${port}`, "-sTCP:LISTEN"], {
        timeout: 3000
      })
      for (const line of stdout.split(/\r?\n/)) {
        const pid = Number.parseInt(line.trim(), 10)
        if (Number.isInteger(pid) && pid > 1) candPids.add(pid)
      }
    } catch {
      if (process.platform === "linux") {
        try {
          const { stdout } = await execFileAsync("ss", ["-H", "-ltnp", `sport = :${port}`], {
            timeout: 3000
          })
          for (const m of stdout.matchAll(/\bpid=(\d+)\b/g)) {
            const pid = Number.parseInt(m[1] ?? "", 10)
            if (Number.isInteger(pid) && pid > 1) candPids.add(pid)
          }
        } catch {
          // ss not available or port not listening
        }
      }
    }

    for (const pid of candPids) {
      try {
        const commRes = await execFileAsync("ps", ["-ww", "-p", String(pid), "-o", "args="], {
          timeout: 2000
        })
        const cmdline = commRes.stdout.trim()
        if (
          cmdline.includes("psionic-qwen4-serve") ||
          cmdline.includes("psionic-nemochonk-serve") ||
          cmdline.includes("psionic-glimmer-serve") ||
          cmdline.includes("psionic-inkling-serve") ||
          cmdline.includes("deepseek-serve")
        ) {
          pids.add(pid)
        }
      } catch {
        // ignore vanished pid
      }
    }
  }

  const isPidAlive = (pid: number): boolean => {
    if (pid <= 1 || pid === process.pid) return false
    try {
      process.kill(pid, 0)
    } catch {
      return false
    }
    if (process.platform === "linux") {
      try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8")
        const closeParen = stat.lastIndexOf(")")
        if (closeParen > 0) {
          const state = stat.slice(closeParen + 2, closeParen + 3)
          if (state === "Z" || state === "X") return false
        }
      } catch {
        return false
      }
    }
    return true
  }

  const removePidFile = (): void => {
    try {
      fs.unlinkSync(pidFile)
    } catch {
      // ignore missing pid file
    }
  }

  const sigtermTimeoutMs = options.sigtermTimeoutMs ?? DEFAULT_SIDECAR_SIGTERM_TIMEOUT_MS
  const result = await gracefulStopSidecar({
    name: `localPsionic(:${port})`,
    port,
    pids: [...pids],
    fetchFn: fetchImpl,
    abortTimeoutMs: options.abortTimeoutMs ?? DEFAULT_SIDECAR_ABORT_TIMEOUT_MS,
    drainTimeoutMs: options.drainTimeoutMs ?? DEFAULT_SIDECAR_DRAIN_TIMEOUT_MS,
    drainPollMs: options.drainPollMs ?? DEFAULT_SIDECAR_DRAIN_POLL_MS,
    sigtermTimeoutMs,
    sigkillWaitMs: options.sigkillWaitMs ?? 5_000,
    wakeAcceptOnSigterm: true,
    isPidAlive
  })

  if (pids.size > 0) {
    const portReleaseDeadline = Date.now() + Math.min(1_000, sigtermTimeoutMs)
    while (Date.now() < portReleaseDeadline && (await isServerHealthy(port, fetchImpl))) {
      await delayMs(50)
    }
    if (process.platform === "linux") {
      await delayMs(result.sigkillSent ? 400 : 250)
    }
  }
  removePidFile()
  return result
}
