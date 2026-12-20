import { execFile, spawn } from "node:child_process"
import fs from "node:fs"
import fsp from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  DEFAULT_MAX_SHELL_OUTPUT_BYTES,
  detectHostShellSandboxBackend
} from "../../sandbox/hostShellSandbox.ts"
import {
  PROCESS_GROUP_SIGKILL_DELAY_MS,
  SESSION_BASH_CWD_MAX_ENTRIES,
  type ForegroundBashPromotionTarget,
  type HostShellSandboxStatus,
  type WorkspaceToolSandboxOptions
} from "./types.ts"

const execFileAsync = promisify(execFile)

export interface ResolvedHostBashShell {
  readonly shellBin: string
  readonly shellArgs: ReadonlyArray<string>
  readonly shellFlag: string
}

export interface ResolveHostBashShellOptions {
  readonly platform?: NodeJS.Platform | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fileExists?: ((candidatePath: string) => boolean) | undefined
}

const isWslSystemBashPath = (candidatePath: string): boolean => {
  const normalized = candidatePath.replace(/\//g, "\\").toLowerCase()
  return (
    normalized.includes("\\windows\\system32\\bash.exe") ||
    normalized.includes("\\windows\\sysnative\\bash.exe") ||
    normalized.includes("\\windowsapps\\bash.exe")
  )
}

const readCaseInsensitiveEnv = (
  env: Readonly<Record<string, string | undefined>>,
  targetKey: string
): string | undefined => {
  const direct = env[targetKey]
  if (typeof direct === "string" && direct.trim().length > 0) return direct.trim()
  const lower = targetKey.toLowerCase()
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lower && typeof v === "string" && v.trim().length > 0) {
      return v.trim()
    }
  }
  return undefined
}

/**
 * Resolve the host shell binary and invocation arguments for the `bash` workspace tool.
 *
 * - macOS: `/bin/zsh -c`
 * - Linux/POSIX: `/bin/sh -c`
 * - Windows: prefers Git Bash (`bash.exe -c`, skipping WSL `System32\bash.exe` stubs) and
 *   falls back to `ComSpec` / `cmd.exe /d /s /c`.
 */
export function resolveHostBashShell(
  options: ResolveHostBashShellOptions = {}
): ResolvedHostBashShell {
  const platform = options.platform ?? process.platform
  if (platform === "darwin") {
    return { shellBin: "/bin/zsh", shellArgs: ["-c"], shellFlag: "-c" }
  }
  if (platform !== "win32") {
    return { shellBin: "/bin/sh", shellArgs: ["-c"], shellFlag: "-c" }
  }

  const env = options.env ?? process.env
  const fileExists =
    options.fileExists ??
    ((p: string) => {
      try {
        return fs.statSync(p).isFile()
      } catch {
        return false
      }
    })

  for (const overrideKey of ["OA_WINDOWS_BASH_PATH", "CLAUDE_CODE_GIT_BASH_PATH"]) {
    const override = readCaseInsensitiveEnv(env, overrideKey)
    if (override && fileExists(override)) {
      return { shellBin: override, shellArgs: ["-c"], shellFlag: "-c" }
    }
  }

  const candidates: Array<string> = []
  const seen = new Set<string>()
  const pushCandidate = (candidate: string | undefined): void => {
    if (!candidate) return
    const trimmed = candidate.trim()
    if (!trimmed || isWslSystemBashPath(trimmed)) return
    const key = trimmed.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    candidates.push(trimmed)
  }

  const programFiles = readCaseInsensitiveEnv(env, "ProgramFiles") || "C:\\Program Files"
  const programFilesX86 =
    readCaseInsensitiveEnv(env, "ProgramFiles(x86)") || "C:\\Program Files (x86)"
  const localAppData = readCaseInsensitiveEnv(env, "LOCALAPPDATA")

  pushCandidate(path.win32.join(programFiles, "Git", "bin", "bash.exe"))
  pushCandidate(path.win32.join(programFiles, "Git", "usr", "bin", "bash.exe"))
  pushCandidate(path.win32.join(programFilesX86, "Git", "bin", "bash.exe"))
  pushCandidate(path.win32.join(programFilesX86, "Git", "usr", "bin", "bash.exe"))
  if (localAppData) {
    pushCandidate(path.win32.join(localAppData, "Programs", "Git", "bin", "bash.exe"))
    pushCandidate(path.win32.join(localAppData, "Programs", "Git", "usr", "bin", "bash.exe"))
  }

  const pathEnv = readCaseInsensitiveEnv(env, "PATH")
  if (pathEnv) {
    for (const rawDir of pathEnv.split(";")) {
      const dir = rawDir.trim().replace(/^"(.*)"$/, "$1")
      if (!dir) continue
      pushCandidate(path.win32.join(dir, "bash.exe"))
      if (fileExists(path.win32.join(dir, "git.exe"))) {
        const parent = path.win32.dirname(dir)
        pushCandidate(path.win32.join(parent, "bin", "bash.exe"))
        pushCandidate(path.win32.join(parent, "usr", "bin", "bash.exe"))
      }
    }
  }

  for (const candidate of candidates) {
    if (fileExists(candidate)) {
      return { shellBin: candidate, shellArgs: ["-c"], shellFlag: "-c" }
    }
  }

  const comSpec = readCaseInsensitiveEnv(env, "ComSpec") || "cmd.exe"
  return { shellBin: comSpec, shellArgs: ["/d", "/s", "/c"], shellFlag: "/c" }
}

export function resolveHostShellSandboxStatus(
  options?: WorkspaceToolSandboxOptions
): HostShellSandboxStatus {
  if (options?.hostSandboxPolicy === "audited_off") return "off"
  const procEnv = process.env
  const envSandboxNet =
    procEnv["PSIONIC_SANDBOX_NET"]?.trim().toLowerCase() ??
    procEnv["OA_SANDBOX_NETWORK"]?.trim().toLowerCase()
  const forceIsolated =
    options?.sandboxNetwork === "isolated" ||
    options?.sandboxNetworkPolicy === "isolated" ||
    options?.untrustedWorkspace === true ||
    options?.webCloudSandbox === true ||
    envSandboxNet === "isolated"
  const enabled = forceIsolated ? true : (options?.enabled ?? true)
  if (!enabled) return "off"
  return detectHostShellSandboxBackend({
    platform: options?.platform,
    sandboxExecPath: options?.sandboxExecPath,
    bwrapPath: options?.bwrapPath
  })
}

export function resolveMaxShellOutputBytes(options?: WorkspaceToolSandboxOptions): number {
  if (
    typeof options?.maxOutputBytes === "number" &&
    Number.isFinite(options.maxOutputBytes) &&
    options.maxOutputBytes > 0
  ) {
    return Math.max(4096, Math.floor(options.maxOutputBytes))
  }
  const envRaw = process.env["OA_MAX_SHELL_OUTPUT_BYTES"]?.trim()
  if (envRaw) {
    const parsed = Number.parseInt(envRaw, 10)
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.max(4096, parsed)
    }
  }
  return DEFAULT_MAX_SHELL_OUTPUT_BYTES
}

export interface SpawnProcessGroupOptions {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly timeoutMs: number
  readonly maxBufferBytes: number
  readonly killOnMaxBuffer?: boolean | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly signal?: AbortSignal | undefined
  readonly onSpawn?: ((pid: number) => void) | undefined
  readonly onOutputChunk?: ((chunk: Buffer) => void) | undefined
  readonly onPromotionReady?:
    | ((promote: (target: ForegroundBashPromotionTarget) => void) => void)
    | undefined
}

export interface SpawnProcessGroupResult {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number | null
  readonly signal: NodeJS.Signals | null
  readonly timedOut: boolean
  readonly aborted: boolean
  readonly maxBufferExceeded: boolean
  readonly promoted?: boolean | undefined
  readonly error?: Error | undefined
}

const spawnWithProcessGroupCb = promisify(
  (
    options: SpawnProcessGroupOptions,
    cb: (err: Error | null, res: SpawnProcessGroupResult) => void
  ): void => {
    const resolve = (res: SpawnProcessGroupResult): void => {
      cb(null, res)
    }
    const useProcessGroup = process.platform !== "win32"
    const child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: options.env,
      detached: useProcessGroup,
      stdio: ["ignore", "pipe", "pipe"]
    })
    if (child.pid !== undefined) {
      options.onSpawn?.(child.pid)
    }

    const stdoutChunks: Array<Buffer> = []
    const stderrChunks: Array<Buffer> = []
    let collectedBytes = 0
    let settled = false
    let promoted = false
    let promotedTarget: ForegroundBashPromotionTarget | undefined
    let childExited = false
    let timedOut = false
    let aborted = false
    let maxBufferExceeded = false
    let killEscalationTimer: ReturnType<typeof setTimeout> | undefined
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined

    const sendGroupSignal = (sig: NodeJS.Signals): void => {
      const pid = child.pid
      if (pid === undefined) return
      if (useProcessGroup) {
        try {
          process.kill(-pid, sig)
          return
        } catch (err) {
          recordNonFatalError("osSandbox.killGroup", err)
        }
      }
      try {
        child.kill(sig)
      } catch (err) {
        recordNonFatalError("osSandbox.killChild", err)
      }
    }

    const terminateProcessGroup = (): void => {
      sendGroupSignal("SIGTERM")
      if (!killEscalationTimer) {
        killEscalationTimer = setTimeout(() => {
          killEscalationTimer = undefined
          sendGroupSignal("SIGKILL")
        }, PROCESS_GROUP_SIGKILL_DELAY_MS)
        killEscalationTimer.unref?.()
      }
    }

    const clearForegroundListeners = (): void => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer)
        timeoutTimer = undefined
      }
      if (options.signal) {
        options.signal.removeEventListener("abort", onAbort)
      }
    }

    const cleanup = (): void => {
      clearForegroundListeners()
      if (killEscalationTimer) {
        clearTimeout(killEscalationTimer)
        killEscalationTimer = undefined
      }
    }

    const finish = (
      exitCode: number | null,
      exitSignal: NodeJS.Signals | null,
      error?: Error
    ): void => {
      childExited = true
      if (promoted && promotedTarget) {
        if (killEscalationTimer) {
          clearTimeout(killEscalationTimer)
          killEscalationTimer = undefined
        }
        promotedTarget.onProcessComplete({
          exitCode,
          signal: exitSignal,
          ...(error ? { error: error.message } : {})
        })
        return
      }
      if (settled) return
      settled = true
      cleanup()
      resolve({
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        exitCode,
        signal: exitSignal,
        timedOut,
        aborted,
        maxBufferExceeded,
        ...(error ? { error } : {})
      })
    }

    const onAbort = (): void => {
      if (settled || promoted || aborted) return
      aborted = true
      terminateProcessGroup()
    }

    const promoteToBackground = (target: ForegroundBashPromotionTarget): void => {
      if (settled || promoted || childExited) return
      promoted = true
      settled = true
      promotedTarget = target
      clearForegroundListeners()
      const bufferedOut = Buffer.concat(stdoutChunks)
      const bufferedErr = Buffer.concat(stderrChunks)
      stdoutChunks.length = 0
      stderrChunks.length = 0
      if (bufferedOut.byteLength > 0) {
        target.appendOutput(bufferedOut)
      }
      if (bufferedErr.byteLength > 0) {
        target.appendOutput(bufferedErr)
      }
      target.registerProcessControl({
        pid: child.pid,
        terminate: terminateProcessGroup
      })
      resolve({
        stdout: "",
        stderr: "",
        exitCode: null,
        signal: null,
        timedOut: false,
        aborted: false,
        maxBufferExceeded: false,
        promoted: true
      })
    }

    options.onPromotionReady?.(promoteToBackground)

    const appendChunk = (target: Array<Buffer>, chunk: Buffer): void => {
      if (promoted && promotedTarget) {
        promotedTarget.appendOutput(chunk)
        return
      }
      options.onOutputChunk?.(chunk)
      if (maxBufferExceeded) return
      const remaining = options.maxBufferBytes - collectedBytes
      if (remaining <= 0) {
        maxBufferExceeded = true
        if (options.killOnMaxBuffer !== false) {
          terminateProcessGroup()
        }
        return
      }
      if (chunk.byteLength > remaining) {
        target.push(chunk.subarray(0, remaining))
        collectedBytes += remaining
        maxBufferExceeded = true
        if (options.killOnMaxBuffer !== false) {
          terminateProcessGroup()
        }
        return
      }
      target.push(chunk)
      collectedBytes += chunk.byteLength
    }

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort()
      } else {
        options.signal.addEventListener("abort", onAbort, { once: true })
      }
    }

    timeoutTimer = setTimeout(() => {
      if (settled || promoted) return
      timedOut = true
      terminateProcessGroup()
    }, options.timeoutMs)
    timeoutTimer.unref?.()

    child.stdout?.on("data", (chunk: Buffer | string) => {
      appendChunk(stdoutChunks, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })

    child.stderr?.on("data", (chunk: Buffer | string) => {
      appendChunk(stderrChunks, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })

    child.on("error", (err) => {
      finish(null, null, err)
    })

    child.on("close", (code, sig) => {
      finish(code, sig)
    })
  }
)

export function spawnWithProcessGroup(
  options: SpawnProcessGroupOptions
): Promise<SpawnProcessGroupResult> {
  if (options.signal?.aborted) {
    return Promise.resolve({
      stdout: "",
      stderr: "",
      exitCode: null,
      signal: null,
      timedOut: false,
      aborted: true,
      maxBufferExceeded: false
    })
  }
  return spawnWithProcessGroupCb(options)
}

// --- Persistent Session Bash CWD & Optional Startup Login-Shell Env Snapshot ---

const sessionBashCwds = new Map<string, string>()

function makeSessionBashCwdKey(sessionId: string, initialCwd: string): string {
  let canonical = initialCwd
  try {
    canonical = fs.realpathSync(initialCwd)
  } catch {
    canonical = path.resolve(initialCwd)
  }
  return `${sessionId}::${canonical}`
}

export function getSessionBashCwd(sessionId: string, initialCwd: string): string {
  const key = makeSessionBashCwdKey(sessionId, initialCwd)
  const stored = sessionBashCwds.get(key)
  if (stored !== undefined) {
    try {
      if (fs.statSync(stored).isDirectory()) {
        // Refresh LRU order
        sessionBashCwds.delete(key)
        sessionBashCwds.set(key, stored)
        return stored
      }
    } catch {
      sessionBashCwds.delete(key)
    }
  }
  try {
    return fs.realpathSync(initialCwd)
  } catch {
    return path.resolve(initialCwd)
  }
}

export function setSessionBashCwd(sessionId: string, initialCwd: string, nextCwd: string): void {
  const key = makeSessionBashCwdKey(sessionId, initialCwd)
  let resolved = nextCwd
  try {
    resolved = fs.realpathSync(nextCwd)
  } catch {
    resolved = path.resolve(nextCwd)
  }
  if (sessionBashCwds.has(key)) {
    sessionBashCwds.delete(key)
  } else if (sessionBashCwds.size >= SESSION_BASH_CWD_MAX_ENTRIES) {
    const oldestKey = sessionBashCwds.keys().next().value
    if (oldestKey !== undefined) {
      sessionBashCwds.delete(oldestKey)
    }
  }
  sessionBashCwds.set(key, resolved)
}

export function resetSessionBashCwd(sessionId: string, initialCwd?: string): void {
  if (initialCwd !== undefined) {
    sessionBashCwds.delete(makeSessionBashCwdKey(sessionId, initialCwd))
    return
  }
  const prefix = `${sessionId}::`
  for (const key of [...sessionBashCwds.keys()]) {
    if (key.startsWith(prefix)) {
      sessionBashCwds.delete(key)
    }
  }
}

/**
 * Safely read a session pwd-capture file using `O_NOFOLLOW` to defeat symlink-swap attacks,
 * falling back cleanly to an `lstatSync().isSymbolicLink()` check on platforms lacking `O_NOFOLLOW`.
 */
export function readPwdFileNoFollow(filePath: string): string | undefined {
  let fd: number | undefined
  try {
    const oNoFollow = typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0
    try {
      fd = fs.openSync(filePath, fs.constants.O_RDONLY | oNoFollow)
    } catch (err) {
      const code =
        err && typeof err === "object" && "code" in err
          ? String((err as { readonly code?: unknown }).code)
          : ""
      if (code === "ELOOP" || code === "EMLINK") {
        return undefined
      }
      if (oNoFollow !== 0 && (code === "EINVAL" || code === "ENOSYS")) {
        const lstat = fs.lstatSync(filePath)
        if (lstat.isSymbolicLink() || !lstat.isFile()) return undefined
        fd = fs.openSync(filePath, fs.constants.O_RDONLY)
      } else {
        return undefined
      }
    }
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size <= 0 || stat.size > 4096) {
      return undefined
    }
    const buf = Buffer.alloc(stat.size)
    const bytesRead = fs.readSync(fd, buf, 0, stat.size, 0)
    const raw = buf.subarray(0, bytesRead).toString("utf8").trim()
    return raw.length > 0 ? raw : undefined
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch (err) {
        recordNonFatalError("osSandbox.closePwdFd", err)
      }
    }
  }
}

export async function readPwdFileNoFollowAsync(filePath: string): Promise<string | undefined> {
  let handle: fsp.FileHandle | undefined
  try {
    const oNoFollow = typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0
    try {
      handle = await fsp.open(filePath, fs.constants.O_RDONLY | oNoFollow)
    } catch (err) {
      const code =
        err && typeof err === "object" && "code" in err
          ? String((err as { readonly code?: unknown }).code)
          : ""
      if (code === "ELOOP" || code === "EMLINK") {
        return undefined
      }
      if (oNoFollow !== 0 && (code === "EINVAL" || code === "ENOSYS")) {
        const lstat = await fsp.lstat(filePath)
        if (lstat.isSymbolicLink() || !lstat.isFile()) return undefined
        handle = await fsp.open(filePath, fs.constants.O_RDONLY)
      } else {
        return undefined
      }
    }
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size <= 0 || stat.size > 4096) {
      return undefined
    }
    const buf = Buffer.alloc(stat.size)
    const { bytesRead } = await handle.read(buf, 0, stat.size, 0)
    const raw = buf.subarray(0, bytesRead).toString("utf8").trim()
    return raw.length > 0 ? raw : undefined
  } catch (err) {
    recordNonFatalError("osSandbox.readPwdFileNoFollowAsync", err)
    return undefined
  } finally {
    if (handle !== undefined) {
      await handle.close().catch((err) => {
        recordNonFatalError("osSandbox.closePwdHandle", err)
      })
    }
  }
}

export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export function wrapCommandWithPwdCapture(command: string, pwdFilePath: string): string {
  const partFilePath = `${pwdFilePath}.part`
  const qPart = shellSingleQuote(partFilePath)
  const qTarget = shellSingleQuote(pwdFilePath)
  const trapBody = `__oa_ec=$?; trap - EXIT; (pwd -P >| ${qPart} && /bin/mv -f ${qPart} ${qTarget}) 2>/dev/null || pwd -P >| ${qTarget} 2>/dev/null || true; exit $__oa_ec`
  return `trap ${shellSingleQuote(trapBody)} EXIT\n${command}`
}

export interface LoginShellEnvSnapshotOptions {
  /** Override shell binary (defaults to `$SHELL` or `/bin/zsh` on macOS / `/bin/sh` on Linux). */
  readonly shell?: string | undefined
  /** Timeout in milliseconds for capturing the login shell env (default: `3000`). */
  readonly timeoutMs?: number | undefined
}

const TRANSIENT_LOGIN_ENV_KEYS = new Set([
  "_",
  "SHLVL",
  "PWD",
  "OLDPWD",
  "PS1",
  "PS2",
  "PROMPT",
  "RPROMPT",
  "RANDOM",
  "SECONDS",
  "LINENO"
])

function parseNullDelimitedEnv(raw: string): Record<string, string> {
  const result: Record<string, string> = {}
  const entries = raw.includes("\0") ? raw.split("\0") : raw.split(/\r?\n/)
  for (const entry of entries) {
    if (!entry) continue
    const eqIdx = entry.indexOf("=")
    if (eqIdx <= 0) continue
    const key = entry.slice(0, eqIdx)
    const val = entry.slice(eqIdx + 1)
    if (
      TRANSIENT_LOGIN_ENV_KEYS.has(key) ||
      key.startsWith("BASH_FUNC_") ||
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)
    ) {
      continue
    }
    result[key] = val
  }
  return result
}

let cachedLoginShellEnvSnapshot: Readonly<Record<string, string>> | undefined

/**
 * Capture a one-time snapshot of the user's login-shell environment (PATH, Homebrew, nvm, cargo,
 * etc.) with a bounded timeout and fail-safe empty fallback.
 */
export async function captureLoginShellEnvSnapshot(
  options?: LoginShellEnvSnapshotOptions
): Promise<Readonly<Record<string, string>>> {
  if (process.platform === "win32") return {}
  const shell =
    options?.shell?.trim() ||
    process.env["SHELL"]?.trim() ||
    (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh")
  const timeoutMs = Math.max(500, Math.min(10_000, Math.floor(options?.timeoutMs ?? 3_000)))
  try {
    const { stdout } = await execFileAsync(shell, ["-l", "-c", "env -0 2>/dev/null || env"], {
      timeout: timeoutMs,
      maxBuffer: 512 * 1024,
      env: { ...process.env, TERM: process.env["TERM"] ?? "dumb" }
    })
    return parseNullDelimitedEnv(stdout)
  } catch {
    return {}
  }
}

export async function getCachedLoginShellEnvSnapshot(
  options?: LoginShellEnvSnapshotOptions
): Promise<Readonly<Record<string, string>>> {
  if (cachedLoginShellEnvSnapshot !== undefined && !options?.shell) {
    return cachedLoginShellEnvSnapshot
  }
  const captured = await captureLoginShellEnvSnapshot(options)
  if (!options?.shell) {
    cachedLoginShellEnvSnapshot = captured
  }
  return captured
}

export function clearLoginShellEnvSnapshotCache(): void {
  cachedLoginShellEnvSnapshot = undefined
}

export function mergeLoginShellEnv(
  snapshot: Readonly<Record<string, string>>,
  baseEnv: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...snapshot, ...baseEnv }
  const basePath = baseEnv["PATH"] ?? ""
  const snapPath = snapshot["PATH"] ?? ""
  if (basePath && snapPath && basePath !== snapPath) {
    const sep = path.delimiter
    const seen = new Set<string>()
    const combined: Array<string> = []
    for (const seg of [...basePath.split(sep), ...snapPath.split(sep)]) {
      if (seg && !seen.has(seg)) {
        seen.add(seg)
        combined.push(seg)
      }
    }
    merged["PATH"] = combined.join(sep)
  }
  return merged
}
