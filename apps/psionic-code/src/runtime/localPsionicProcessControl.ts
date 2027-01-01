/**
 * Local Psionic sidecar process hygiene, `(pid, startTimeToken)` verified signaling,
 * pinning registry, and graceful idle sidecar unload (`#14881`, `#15044`).
 *
 * Pure `src/runtime/` module — `0` `src/chat/` or `src/delegates/` imports, `0` `Effect.run*` calls.
 */
import { execFile, type ChildProcess } from "node:child_process"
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
  extractSidecarInFlightRequests,
  gracefulStopSidecar,
  type GracefulStopSidecarResult
} from "@openagentsinc/agent/sidecars/HttpSidecarSupervisor.ts"
import {
  captureProcessIdentity,
  isVerifiedProcessAlive,
  killVerifiedProcess,
  readProcessIdentityFileSync,
  writeProcessIdentityFileSync,
  type ProcessIdentity,
  type ProcessIdentityProbeDeps
} from "@openagentsinc/shared/node/processIdentity.ts"
import {
  CloudEndpointBlockedError,
  assertLocalPsionicEndpointUrl
} from "./localInferenceGuard.ts"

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

async function isLoopbackSidecarPortHealthy(
  port: number,
  fetchImpl: typeof fetch
): Promise<boolean> {
  const healthUrl = `http://127.0.0.1:${port}/health`
  const modelsUrl = `http://127.0.0.1:${port}/v1/models`
  assertLocalPsionicEndpointUrl(healthUrl, {
    context: "localPsionic health probe",
    enforceLocalOnly: true
  })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 800)
  timer.unref?.()
  try {
    const res = await fetchImpl(healthUrl, { signal: controller.signal })
    if (res.ok) return true
    assertLocalPsionicEndpointUrl(modelsUrl, {
      context: "localPsionic models probe",
      enforceLocalOnly: true
    })
    const models = await fetchImpl(modelsUrl, { signal: controller.signal })
    return models.ok
  } catch (err) {
    if (err instanceof CloudEndpointBlockedError) throw err
    return false
  } finally {
    clearTimeout(timer)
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

    let commFallback: ListeningProcessInfo | undefined
    try {
      const commRes = await execImpl("ps", ["-ww", "-p", String(pid), "-o", "comm="], {
        timeout: 2_000
      })
      const commRaw = commRes.stdout.split(/\r?\n/)[0] ?? ""
      const { path: commPath, deleted: commDeleted } = stripDeletedSuffix(commRaw)
      if (commPath && path.isAbsolute(commPath)) {
        const commExists = !commDeleted && existsImpl(commPath)
        // On macOS, `ps -o comm=` can truncate to 16 chars (e.g. "/Users/christoph" or
        // "/Users/alice/bin"), either failing `existsSync` or matching a parent directory.
        // Fall through to `ps -ww -o args=` whenever `comm=` looks truncated or missing on disk.
        const likelyTruncatedDarwinComm = platform === "darwin" && commPath.length <= 16
        if (commExists && !likelyTruncatedDarwinComm) {
          return {
            pid,
            executablePath: commPath,
            existsOnDisk: true
          }
        }
        commFallback = {
          pid,
          executablePath: commPath,
          existsOnDisk: commExists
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
      // fall through to commFallback or next pid
    }

    if (commFallback) {
      return commFallback
    }
  }

  return undefined
}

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

export function resolvePsionicPortIdentityPath(homeDir: string, port: number): string {
  return path.join(homeDir, ".openagents", "psionic-code", "pids", `port-${port}.identity.json`)
}

export interface StopExistingPsionicOnPortOptions {
  readonly extraPids?: ReadonlyArray<number> | undefined
  readonly expectedIdentities?: ReadonlyMap<number, ProcessIdentity> | undefined
  readonly processIdentityDeps?: ProcessIdentityProbeDeps | undefined
  readonly abortTimeoutMs?: number | undefined
  readonly drainTimeoutMs?: number | undefined
  readonly drainPollMs?: number | undefined
  readonly sigtermTimeoutMs?: number | undefined
  readonly sigkillWaitMs?: number | undefined
  readonly skipProcessScan?: boolean | undefined
}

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

  const identityDeps = options.processIdentityDeps
  const identityByPid = new Map<number, ProcessIdentity>()
  if (options.expectedIdentities) {
    for (const [pid, id] of options.expectedIdentities.entries()) {
      identityByPid.set(pid, id)
    }
  }
  const pidFile = path.join(homeDir, ".openagents", "psionic-code", "pids", `port-${port}.pid`)
  const identityFile = resolvePsionicPortIdentityPath(homeDir, port)
  const savedIdentity = readProcessIdentityFileSync(identityFile)
  if (savedIdentity && !identityByPid.has(savedIdentity.pid)) {
    identityByPid.set(savedIdentity.pid, savedIdentity)
  }

  const pids = new Set<number>()
  if (options.extraPids) {
    for (const pid of options.extraPids) {
      if (Number.isInteger(pid) && pid > 1) pids.add(pid)
    }
  }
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
          if (!identityByPid.has(pid)) {
            const captured = captureProcessIdentity(pid, identityDeps)
            if (captured) {
              identityByPid.set(pid, captured)
            }
          }
        }
      } catch {
        // ignore vanished pid
      }
    }
  }

  const isPidAlive = (pid: number): boolean => {
    if (pid <= 1 || pid === process.pid) return false
    const expected = identityByPid.get(pid)
    if (expected) {
      return isVerifiedProcessAlive(expected, identityDeps)
    }
    if (identityDeps?.kill) {
      try {
        identityDeps.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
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

  const sendVerifiedSidecarSignal = (pid: number, signal: "SIGTERM" | "SIGKILL"): void => {
    if (pid <= 1 || pid === process.pid) return
    const expected = identityByPid.get(pid)
    if (expected) {
      killVerifiedProcess(expected, signal, identityDeps)
      return
    }
    if (identityDeps?.kill) {
      identityDeps.kill(pid, signal)
      return
    }
    if (signal === "SIGTERM" && process.platform === "win32") {
      process.kill(pid)
    } else {
      process.kill(pid, signal)
    }
  }

  const removePidFile = (): void => {
    try {
      fs.unlinkSync(pidFile)
    } catch {
      // ignore missing pid file
    }
    try {
      fs.unlinkSync(identityFile)
    } catch {
      // ignore missing identity file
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
    isPidAlive,
    sendSignal: sendVerifiedSidecarSignal
  })

  if (pids.size > 0) {
    const portReleaseDeadline = Date.now() + Math.min(1_000, sigtermTimeoutMs)
    while (
      Date.now() < portReleaseDeadline &&
      (await isLoopbackSidecarPortHealthy(port, fetchImpl))
    ) {
      await delayMs(50)
    }
    if (process.platform === "linux") {
      await delayMs(result.sigkillSent ? 400 : 250)
    }
  }
  removePidFile()
  return result
}

// ---------------------------------------------------------------------------
// Managed Sidecar Registry, Pinning, & Idle Sidecar Unload (`#15044`)
// ---------------------------------------------------------------------------

const managedChildren = new Map<string, ChildProcess>()
const managedIdentities = new Map<string, ProcessIdentity>()
const pinnedSidecarPorts = new Set<number>()

function normalizeSidecarPortKey(portOrModelId: number | string): number | undefined {
  if (typeof portOrModelId === "number" && Number.isInteger(portOrModelId) && portOrModelId > 0) {
    return portOrModelId
  }
  const key = String(portOrModelId).trim()
  if (key === "local/pq4a" || key === "8093") return 8093
  if (key === "local/mistral-5-nano" || key === "8095") return 8095
  if (key === "local/muse-glimmer-1.5" || key === "8096") return 8096
  const parsed = Number.parseInt(key, 10)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
}

export function registerManagedPsionicChild(input: {
  readonly modelId: string
  readonly child: ChildProcess
  readonly pidDir: string
  readonly homeDir: string
  readonly port: number
  readonly binaryPath: string
}): ProcessIdentity | undefined {
  managedChildren.set(input.modelId, input.child)
  let childIdentity: ProcessIdentity | undefined
  if (input.child.pid !== undefined) {
    childIdentity = captureProcessIdentity(input.child.pid)
    if (childIdentity) {
      managedIdentities.set(input.modelId, childIdentity)
    }
    try {
      fs.writeFileSync(path.join(input.pidDir, `port-${input.port}.pid`), `${input.child.pid}\n`, {
        mode: 0o600
      })
      if (childIdentity) {
        writeProcessIdentityFileSync(resolvePsionicPortIdentityPath(input.homeDir, input.port), {
          ...childIdentity,
          executablePath: input.binaryPath
        })
      }
    } catch {
      // non-fatal
    }
  }
  return childIdentity
}

export function forgetManagedPsionicChild(modelId: string): void {
  managedChildren.delete(modelId)
  managedIdentities.delete(modelId)
}

export function terminateManagedPsionicChildAttempt(
  modelId: string,
  child: ChildProcess,
  childIdentity: ProcessIdentity | undefined
): void {
  if (childIdentity) {
    killVerifiedProcess(childIdentity, "SIGTERM")
  } else {
    child.kill("SIGTERM")
  }
  managedChildren.delete(modelId)
  managedIdentities.delete(modelId)
}

export function pinLocalPsionicSidecar(portOrModelId: number | string): void {
  const port = normalizeSidecarPortKey(portOrModelId)
  if (port !== undefined) {
    pinnedSidecarPorts.add(port)
  }
}

export function unpinLocalPsionicSidecar(portOrModelId: number | string): void {
  const port = normalizeSidecarPortKey(portOrModelId)
  if (port !== undefined) {
    pinnedSidecarPorts.delete(port)
  }
}

export function isLocalPsionicSidecarPinned(
  portOrModelId: number | string,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (env["OA_PIN_LOCAL_SIDECAR"] === "1") return true
  const port = normalizeSidecarPortKey(portOrModelId)
  return port !== undefined && pinnedSidecarPorts.has(port)
}

export function listActiveLocalPsionicPids(homeDir: string = os.homedir()): ReadonlyArray<number> {
  const out = new Set<number>()
  for (const [key, child] of managedChildren.entries()) {
    if (child.exitCode === null && child.pid !== undefined) {
      const id = managedIdentities.get(key)
      if (!id || isVerifiedProcessAlive(id)) {
        out.add(child.pid)
      }
    }
  }
  for (const port of [8093, 8095, 8096]) {
    const saved = readProcessIdentityFileSync(resolvePsionicPortIdentityPath(homeDir, port))
    if (saved && isVerifiedProcessAlive(saved)) {
      out.add(saved.pid)
    }
  }
  return [...out]
}

export async function stopLocalPsionicServerOnPort(
  port: number,
  homeDir: string = os.homedir(),
  fetchImpl: typeof fetch = fetch,
  options: StopExistingPsionicOnPortOptions = {}
): Promise<GracefulStopSidecarResult> {
  const managedPids: Array<number> = []
  const expectedIdentities = new Map<number, ProcessIdentity>(options.expectedIdentities)
  for (const [key, child] of managedChildren.entries()) {
    if (
      (port === 8093 && key === "local/pq4a") ||
      (port === 8095 && key === "local/mistral-5-nano") ||
      (port === 8096 && key === "local/muse-glimmer-1.5")
    ) {
      const recordedIdentity = managedIdentities.get(key)
      if (child.exitCode === null && child.pid !== undefined) {
        managedPids.push(child.pid)
        if (recordedIdentity) {
          expectedIdentities.set(child.pid, recordedIdentity)
        }
      }
      managedChildren.delete(key)
      managedIdentities.delete(key)
    }
  }
  // Port 8095 is shared with lightweight System 1.5 Dragoon (`psionic-dragoon-serve`).
  // Never probe-drain or stop Dragoon when loading/unloading heavy local LLM models.
  if (port === 8095 && managedPids.length === 0 && (options.extraPids?.length ?? 0) === 0) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 400)
    timer.unref?.()
    try {
      const res = await fetchImpl(`http://127.0.0.1:${port}/health`, {
        method: "GET",
        headers: { accept: "application/json" },
        signal: ctrl.signal
      })
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
        const svc = typeof body?.["service"] === "string" ? body["service"].toLowerCase() : ""
        if (svc === "psionic-dragoon-serve" || svc.includes("dragoon")) {
          return {
            abortOutcome: "skipped",
            abortedRequests: 0,
            drained: false,
            drainTimedOut: false,
            drainElapsedMs: 0,
            sigtermSent: false,
            sigkillSent: false,
            totalElapsedMs: 0,
            lastInFlightRequests: null,
            residency: null
          }
        }
      } else {
        await res.body?.cancel().catch(() => {})
      }
    } catch {
      // unreachable or timed out -> proceed to normal stop path
    } finally {
      clearTimeout(timer)
    }
  }
  const extraPids = [...(options.extraPids ?? []), ...managedPids]
  const res = await stopExistingPsionicOnPort(port, homeDir, fetchImpl, {
    ...options,
    ...(extraPids.length > 0 ? { extraPids } : {}),
    ...(expectedIdentities.size > 0 ? { expectedIdentities } : {})
  })
  const pidFile = path.join(homeDir, ".openagents", "psionic-code", "pids", `port-${port}.pid`)
  const identityFile = resolvePsionicPortIdentityPath(homeDir, port)
  try {
    fs.unlinkSync(pidFile)
  } catch {
    // ignore missing pid file
  }
  try {
    fs.unlinkSync(identityFile)
  } catch {
    // ignore missing identity file
  }
  return res
}

export interface UnloadIdleLocalSidecarsOptions {
  readonly ports?: ReadonlyArray<number> | undefined
  readonly homeDir?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly isPortActivelyInUse?: ((port: number) => boolean) | undefined
  readonly stopOptions?: StopExistingPsionicOnPortOptions | undefined
}

export interface UnloadIdleLocalSidecarsResult {
  readonly unloadedPorts: ReadonlyArray<number>
  readonly skippedPinnedPorts: ReadonlyArray<number>
  readonly skippedBusyPorts: ReadonlyArray<number>
}

export async function unloadIdleUnpinnedLocalPsionicSidecars(
  options: UnloadIdleLocalSidecarsOptions = {}
): Promise<UnloadIdleLocalSidecarsResult> {
  const ports = options.ports ?? [8093, 8095, 8096]
  const homeDir = options.homeDir ?? os.homedir()
  const fetchImpl = options.fetchImpl ?? fetch
  const env = options.env ?? process.env

  const unloadedPorts: Array<number> = []
  const skippedPinnedPorts: Array<number> = []
  const skippedBusyPorts: Array<number> = []

  for (const port of ports) {
    if (isLocalPsionicSidecarPinned(port, env)) {
      skippedPinnedPorts.push(port)
      continue
    }
    if (options.isPortActivelyInUse?.(port) === true) {
      skippedBusyPorts.push(port)
      continue
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 800)
    timer.unref?.()
    let healthBody: unknown
    let reachable = false
    try {
      const res = await fetchImpl(`http://127.0.0.1:${port}/health`, {
        method: "GET",
        headers: { accept: "application/json" },
        signal: controller.signal
      })
      if (res.ok) {
        reachable = true
        healthBody = await res.json().catch(() => ({}))
      } else {
        await res.body?.cancel().catch(() => {})
      }
    } catch {
      reachable = false
    } finally {
      clearTimeout(timer)
    }

    if (!reachable) {
      continue
    }

    const inFlight = extractSidecarInFlightRequests(healthBody)
    const rec =
      typeof healthBody === "object" && healthBody !== null && !Array.isArray(healthBody)
        ? (healthBody as Record<string, unknown>)
        : {}
    // Never unload lightweight System 1.5 Dragoon (`psionic-dragoon-serve`) on :8095 as a heavy >=4 GiB LLM sidecar.
    if (rec["service"] === "psionic-dragoon-serve") {
      skippedPinnedPorts.push(port)
      continue
    }
    if ((inFlight !== undefined && inFlight > 0) || rec["busy"] === true || rec["engine_busy"] === true || rec["draining"] === true) {
      skippedBusyPorts.push(port)
      continue
    }

    await stopLocalPsionicServerOnPort(port, homeDir, fetchImpl, options.stopOptions)
    unloadedPorts.push(port)
  }

  return {
    unloadedPorts,
    skippedPinnedPorts,
    skippedBusyPorts
  }
}

export function stopManagedPsionicServers(): void {
  for (const [key, child] of managedChildren.entries()) {
    if (child.exitCode === null) {
      const id = managedIdentities.get(key)
      if (id) {
        killVerifiedProcess(id, "SIGTERM")
      } else {
        child.kill("SIGTERM")
      }
    }
  }
  managedChildren.clear()
  managedIdentities.clear()
}

export interface HeavyMetalLockHolder {
  readonly pid: number
  readonly cmd?: string | undefined
  readonly binaryName?: string | undefined
  readonly listeningPort?: number | undefined
}

export interface HeavyMetalLockBusyDiagnosis {
  readonly message: string
  readonly holder?: HeavyMetalLockHolder | undefined
}

export function parseHeavyMetalLockBusy(
  logContent: string,
  lockFileContent?: string | undefined
): HeavyMetalLockHolder | undefined {
  const isMetalLockError =
    /\bheavy Metal lock busy\b|\bpsionic-metal-heavy\.lock\b/i.test(logContent)
  if (!isMetalLockError) return undefined

  const extractFields = (text: string): { pid?: number; cmd?: string } => {
    const pidMatch = /\bpid=(\d+)\b/.exec(text)
    const cmdMatch = /\bcmd=([^\s;)]+)/.exec(text)
    const pid = pidMatch ? Number.parseInt(pidMatch[1] ?? "", 10) : undefined
    const cmd = cmdMatch?.[1]?.trim() || undefined
    return {
      ...(pid !== undefined && Number.isInteger(pid) && pid > 1 ? { pid } : {}),
      ...(cmd ? { cmd } : {})
    }
  }

  const parenMatch = /heavy Metal lock busy\s*\(([^)]*)\)/i.exec(logContent)
  const fromLog = extractFields(parenMatch?.[1] ?? logContent)
  const fromLock = lockFileContent ? extractFields(lockFileContent) : {}
  const pid = fromLog.pid ?? fromLock.pid
  const cmd = fromLog.cmd ?? fromLock.cmd
  if (pid === undefined) return undefined
  const binaryName = cmd ? path.basename(cmd) : undefined
  return {
    pid,
    ...(cmd ? { cmd } : {}),
    ...(binaryName ? { binaryName } : {})
  }
}

export async function probeListeningPortForPid(
  pid: number,
  deps: Pick<LocalPsionicProcessProbeDeps, "execFile"> = {}
): Promise<number | undefined> {
  if (!Number.isInteger(pid) || pid <= 1) return undefined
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

  try {
    const res = await execImpl("lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN"], {
      timeout: 1_500
    })
    for (const line of res.stdout.split(/\r?\n/)) {
      const m = /:(\d+)\s+\(LISTEN\)/.exec(line)
      if (m) {
        const port = Number.parseInt(m[1] ?? "", 10)
        if (Number.isInteger(port) && port > 0 && port <= 65535) return port
      }
    }
  } catch {
    // fall through to ps args
  }

  try {
    const res = await execImpl("ps", ["-ww", "-p", String(pid), "-o", "args="], {
      timeout: 1_500
    })
    const m = /(?:^|\s)--port(?:=|\s+)(\d+)\b/.exec(res.stdout)
    if (m) {
      const port = Number.parseInt(m[1] ?? "", 10)
      if (Number.isInteger(port) && port > 0 && port <= 65535) return port
    }
  } catch {
    // fail open
  }
  return undefined
}

export async function inspectHeavyMetalLockBusy(
  logContent: string,
  deps: Pick<LocalPsionicProcessProbeDeps, "execFile"> & {
    readonly readLockFile?: (() => string | undefined) | undefined
  } = {}
): Promise<HeavyMetalLockBusyDiagnosis | undefined> {
  if (!/\bheavy Metal lock busy\b|\bpsionic-metal-heavy\.lock\b/i.test(logContent)) {
    return undefined
  }
  let lockFileContent: string | undefined
  if (deps.readLockFile) {
    lockFileContent = deps.readLockFile()
  } else {
    try {
      lockFileContent = fs.readFileSync("/tmp/psionic-metal-heavy.lock", "utf8")
    } catch {
      lockFileContent = undefined
    }
  }
  const parsed = parseHeavyMetalLockBusy(logContent, lockFileContent)
  if (!parsed) {
    return {
      message:
        "Local Metal GPU busy: another heavy local model already holds the Metal slot. Wait for it to finish or run /mode cloud."
    }
  }
  const listeningPort = await probeListeningPortForPid(parsed.pid, deps)
  const holder: HeavyMetalLockHolder = {
    ...parsed,
    ...(listeningPort !== undefined ? { listeningPort } : {})
  }
  const procName = holder.binaryName ?? "another local model"
  const message =
    listeningPort !== undefined
      ? `Local Metal GPU busy: ${procName} (pid ${holder.pid}) is using the single heavy-model slot on :${listeningPort}. Wait for it to finish, stop pid ${holder.pid}, share it via --base-url http://127.0.0.1:${listeningPort}, or run /mode cloud.`
      : `Local Metal GPU busy: ${procName} (pid ${holder.pid}) is using the single heavy-model slot. Wait for it to finish, stop pid ${holder.pid}, or run /mode cloud.`
  return { message, holder }
}

export async function formatHeavyMetalLockBusyError(
  logContent: string,
  deps: Pick<LocalPsionicProcessProbeDeps, "execFile"> & {
    readonly readLockFile?: (() => string | undefined) | undefined
  } = {}
): Promise<string | undefined> {
  const diag = await inspectHeavyMetalLockBusy(logContent, deps)
  return diag?.message
}
