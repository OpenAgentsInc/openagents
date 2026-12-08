// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Shared Loopback HTTP Sidecar Process Supervisor (`#14325`).
 *
 * Unifies localhost free-port probing, `/health` polling with `AbortController` timeouts,
 * single-flight boot deduplication, `proc.once("error")` + early-exit log-tail diagnostics,
 * PID/port runfile lifecycle, and `SIGTERM -> SIGKILL` graceful teardown across
 * `PsionicProcessSupervisor` (`psionic-inkling-serve`) and `ErgoLocalSupervisor`
 * (`psionic-ergo-metal`).
 */
import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import fsp from "node:fs/promises"
import net from "node:net"
import path from "node:path"

export interface FindFreePortOptions {
  readonly preferredPort?: number | null | undefined
  readonly rangeStart?: number | undefined
  readonly rangeEnd?: number | undefined
  readonly allowEphemeralFallback?: boolean | undefined
  readonly label?: string | undefined
}

export interface ProbeSidecarHealthOptions<THealth> {
  readonly timeoutMs?: number | undefined
  readonly fetchFn?: typeof fetch | undefined
  readonly parseHealth: (body: unknown) => THealth | null
}

export interface HttpSidecarSupervisorOptions<THealth> {
  readonly name: string
  readonly parseHealth: (body: unknown) => THealth | null
  readonly fetchFn?: typeof fetch | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly defaultPort?: number | undefined
  readonly portRangeStart?: number | undefined
  readonly portRangeEnd?: number | undefined
  readonly allowEphemeralPortFallback?: boolean | undefined
  readonly healthPollMs?: number | undefined
  readonly bootTimeoutMs?: number | undefined
  readonly stopTimeoutMs?: number | undefined
  readonly pidFilePath?: string | null | undefined
  readonly portFilePath?: string | null | undefined
}

export interface HttpSidecarSpawnSpec {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly port: number
  readonly logFilePath: string
  readonly runDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly logTailLines?: number | undefined
  readonly onSpawned?: ((child: ChildProcess) => void) | undefined
  readonly onLogLine?: ((line: string) => void) | undefined
  readonly onExitAfterReady?:
    | ((code: number | null, signal: NodeJS.Signals | null) => void)
    | undefined
}

export interface HttpSidecarBootResult<THealth> {
  readonly port: number
  readonly pid: number | null
  readonly health: THealth
  readonly child: ChildProcess
}

export function parseValidPort(raw: string | undefined | null): number | null {
  if (!raw) return null
  const n = Number.parseInt(raw.trim(), 10)
  if (!Number.isInteger(n) || n < 1 || n > 65535) return null
  return n
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return code === "EPERM"
  }
}

/**
 * Checks whether `127.0.0.1:<port>` is free by attempting an ephemeral TCP bind.
 */
export function isPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.unref()
    server.once("error", () => {
      resolve(false)
    })
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolve(true))
    })
  })
}

/**
 * Finds an available loopback port, checking `preferredPort` first, scanning an optional
 * `[rangeStart..rangeEnd]` window, or falling back to an OS-assigned ephemeral port (`0`).
 */
export async function findFreeLocalPort(opts: FindFreePortOptions = {}): Promise<number> {
  const preferred = opts.preferredPort ?? null
  if (preferred !== null && preferred >= 1 && preferred <= 65535 && (await isPortAvailable(preferred))) {
    return preferred
  }
  if (opts.rangeStart !== undefined && opts.rangeEnd !== undefined) {
    for (let port = opts.rangeStart; port <= opts.rangeEnd; port += 1) {
      if (await isPortAvailable(port)) {
        return port
      }
    }
    if (!opts.allowEphemeralFallback) {
      throw new Error(
        `No free localhost port available in range ${opts.rangeStart}..${opts.rangeEnd} for ${opts.label ?? "HTTP sidecar"}.`
      )
    }
  }
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address() as net.AddressInfo
      const port = addr.port
      srv.close(() => resolve(port))
    })
  })
}

/**
 * Reads the last `maxLines` non-empty lines from a sidecar log file.
 */
export async function readLogTail(logPath: string, maxLines = 5): Promise<Array<string>> {
  try {
    const content = await fsp.readFile(logPath, "utf8")
    const lines = content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
    return lines.slice(-maxLines)
  } catch {
    return []
  }
}

export async function probeSidecarHealth<THealth>(
  portOrUrl: number | string,
  opts: ProbeSidecarHealthOptions<THealth>
): Promise<THealth | null> {
  const fetchFn = opts.fetchFn ?? fetch
  const timeoutMs = opts.timeoutMs ?? 1500
  const baseUrl =
    typeof portOrUrl === "number"
      ? `http://127.0.0.1:${portOrUrl}`
      : portOrUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "")
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchFn(`${baseUrl}/health`, {
      method: "GET",
      signal: controller.signal
    })
    if (!res.ok) return null
    const body: unknown = await res.json()
    return opts.parseHealth(body)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export class HttpSidecarSupervisor<THealth = Record<string, unknown>> {
  readonly name: string
  readonly pidFilePath: string | null
  readonly portFilePath: string | null

  private readonly parseHealth: (body: unknown) => THealth | null
  private readonly fetchFn: typeof fetch
  private readonly platform: NodeJS.Platform
  private readonly defaultPort: number | undefined
  private readonly portRangeStart: number | undefined
  private readonly portRangeEnd: number | undefined
  private readonly allowEphemeralPortFallback: boolean
  private readonly healthPollMs: number
  private readonly bootTimeoutMs: number
  private readonly stopTimeoutMs: number

  private child: ChildProcess | null = null
  private inFlightBoot: Promise<unknown> | null = null
  private inFlightKey: string | null = null
  private stopping = false

  constructor(opts: HttpSidecarSupervisorOptions<THealth>) {
    this.name = opts.name
    this.parseHealth = opts.parseHealth
    this.fetchFn = opts.fetchFn ?? fetch
    this.platform = opts.platform ?? process.platform
    this.defaultPort = opts.defaultPort
    this.portRangeStart = opts.portRangeStart
    this.portRangeEnd = opts.portRangeEnd
    this.allowEphemeralPortFallback = opts.allowEphemeralPortFallback ?? false
    this.healthPollMs = opts.healthPollMs ?? 200
    this.bootTimeoutMs = opts.bootTimeoutMs ?? 60_000
    this.stopTimeoutMs = opts.stopTimeoutMs ?? 3_000
    this.pidFilePath = opts.pidFilePath ?? null
    this.portFilePath = opts.portFilePath ?? null
  }

  get childProcess(): ChildProcess | null {
    return this.child
  }

  get childPid(): number | null {
    return this.child?.pid ?? null
  }

  get isStopping(): boolean {
    return this.stopping
  }

  readSavedPid(): number | null {
    if (this.child?.pid) {
      return this.child.pid
    }
    if (!this.pidFilePath) return null
    try {
      const raw = fs.readFileSync(this.pidFilePath, "utf8").trim()
      const pid = Number.parseInt(raw, 10)
      return Number.isInteger(pid) && pid > 0 ? pid : null
    } catch {
      return null
    }
  }

  readSavedPort(): number | null {
    if (!this.portFilePath) return null
    try {
      return parseValidPort(fs.readFileSync(this.portFilePath, "utf8"))
    } catch {
      return null
    }
  }

  async probeHealth(portOrUrl: number | string, timeoutMs = 1500): Promise<THealth | null> {
    return await probeSidecarHealth(portOrUrl, {
      timeoutMs,
      fetchFn: this.fetchFn,
      parseHealth: this.parseHealth
    })
  }

  async findFreePort(preferredPort?: number | null): Promise<number> {
    return await findFreeLocalPort({
      preferredPort: preferredPort ?? this.defaultPort ?? null,
      rangeStart: this.portRangeStart,
      rangeEnd: this.portRangeEnd,
      allowEphemeralFallback: this.allowEphemeralPortFallback,
      label: this.name
    })
  }

  /**
   * Deduplicates concurrent boot calls sharing `key`, and awaits any in-flight boot
   * with a different `key` before starting the new boot sequence.
   */
  async runSingleFlight<TResult>(key: string, bootFn: () => Promise<TResult>): Promise<TResult> {
    if (this.inFlightBoot && this.inFlightKey === key) {
      return (await this.inFlightBoot) as TResult
    }
    if (this.inFlightBoot) {
      await this.inFlightBoot.catch(() => {})
    }
    const promise = bootFn().finally(() => {
      if (this.inFlightBoot === promise) {
        this.inFlightBoot = null
        this.inFlightKey = null
      }
    })
    this.inFlightBoot = promise
    this.inFlightKey = key
    return await promise
  }

  async spawnAndWaitForHealth(
    spec: HttpSidecarSpawnSpec
  ): Promise<HttpSidecarBootResult<THealth>> {
    if (spec.runDir) {
      await fsp.mkdir(spec.runDir, { recursive: true })
    }
    await fsp.mkdir(path.dirname(spec.logFilePath), { recursive: true })

    let child: ChildProcess
    let logStream: fs.WriteStream | null = null
    const recentOutputLines: Array<string> = []
    const pushRecentLine = (line: string): void => {
      const clean = line.trim()
      if (!clean) return
      recentOutputLines.push(clean)
      if (recentOutputLines.length > 64) {
        recentOutputLines.splice(0, recentOutputLines.length - 64)
      }
    }
    let childClosed = false
    let resolveChildClosed: (() => void) | null = null
    const childClosedPromise = new Promise<void>((resolve) => {
      resolveChildClosed = resolve
    })
    const pendingStreamBuffers: Array<() => void> = []
    if (spec.onLogLine) {
      logStream = fs.createWriteStream(spec.logFilePath, { flags: "a" })
      logStream.on("error", () => {})
      try {
        child = spawn(spec.command, [...spec.args], {
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
          ...(spec.env ? { env: spec.env } : {})
        })
      } catch (err) {
        logStream.end()
        throw new Error(
          `Failed to spawn ${this.name}: ${err instanceof Error ? err.message : String(err)}`
        )
      }
      const onLine = spec.onLogLine
      const attachStream = (stream: NodeJS.ReadableStream | null | undefined) => {
        if (!stream) return
        let buf = ""
        const flushTail = () => {
          const tail = buf.replace(/\r$/, "")
          buf = ""
          if (tail.length > 0) {
            pushRecentLine(tail)
            try {
              onLine(tail)
            } catch {
              // Ignore listener errors.
            }
          }
        }
        pendingStreamBuffers.push(flushTail)
        stream.on("data", (chunk: Buffer | string) => {
          const text = typeof chunk === "string" ? chunk : chunk.toString("utf8")
          logStream?.write(text)
          buf += text
          let nl = buf.indexOf("\n")
          while (nl !== -1) {
            const rawLine = buf.slice(0, nl).replace(/\r$/, "")
            buf = buf.slice(nl + 1)
            if (rawLine.length > 0) {
              pushRecentLine(rawLine)
              try {
                onLine(rawLine)
              } catch {
                // Never let log callback break child lifecycle.
              }
            }
            nl = buf.indexOf("\n")
          }
        })
        stream.on("end", flushTail)
      }
      attachStream(child.stdout)
      attachStream(child.stderr)
      child.once("close", () => {
        for (const flush of pendingStreamBuffers) flush()
        childClosed = true
        resolveChildClosed?.()
        logStream?.end()
        logStream = null
      })
    } else {
      const logFd = fs.openSync(spec.logFilePath, "a")
      try {
        child = spawn(spec.command, [...spec.args], {
          stdio: ["ignore", logFd, logFd],
          windowsHide: true,
          ...(spec.env ? { env: spec.env } : {})
        })
      } catch (err) {
        fs.closeSync(logFd)
        throw new Error(
          `Failed to spawn ${this.name}: ${err instanceof Error ? err.message : String(err)}`
        )
      }
      fs.closeSync(logFd)
      child.once("close", () => {
        childClosed = true
        resolveChildClosed?.()
      })
    }

    this.child = child
    spec.onSpawned?.(child)

    const pid = child.pid ?? null
    if (pid !== null) {
      if (this.pidFilePath) {
        await fsp.writeFile(this.pidFilePath, `${pid}\n`, "utf8").catch(() => {})
      }
      if (this.portFilePath) {
        await fsp.writeFile(this.portFilePath, `${spec.port}\n`, "utf8").catch(() => {})
      }
    }

    let exitedEarly = false
    let becameHealthy = false
    let exitCode: number | null = null
    let exitSignal: NodeJS.Signals | null = null
    let spawnErrMessage: string | null = null

    child.once("error", (err: Error) => {
      spawnErrMessage = err.message
      exitedEarly = true
    })

    child.once("exit", (code, sig) => {
      exitedEarly = true
      exitCode = code
      exitSignal = sig
      if (this.child === child) {
        this.child = null
      }
      if (this.stopping) {
        return
      }
      if (becameHealthy) {
        void this.cleanupRunFiles()
        spec.onExitAfterReady?.(code, sig)
      }
    })

    const collectTailLines = async (): Promise<ReadonlyArray<string>> => {
      if (!childClosed) {
        await Promise.race([childClosedPromise, sleep(150)])
      }
      for (const flush of pendingStreamBuffers) flush()
      if (recentOutputLines.length > 0) {
        return recentOutputLines.slice(-tailCount)
      }
      return await readLogTail(spec.logFilePath, tailCount)
    }

    const tailCount = spec.logTailLines ?? 5
    const deadline = Date.now() + this.bootTimeoutMs
    while (Date.now() < deadline) {
      if (exitedEarly) {
        await this.cleanupRunFiles()
        const tail = await collectTailLines()
        const detail =
          spawnErrMessage ??
          `exited with code=${exitCode ?? "null"}, signal=${exitSignal ?? "none"}`
        const logSummary = tail.length > 0 ? `\nLast log lines:\n${tail.join("\n")}` : ""
        throw new Error(`${this.name} failed during startup (${detail}).${logSummary}`)
      }

      const health = await this.probeHealth(spec.port, Math.min(1500, this.healthPollMs * 5))
      if (health !== null) {
        becameHealthy = true
        return {
          port: spec.port,
          pid: child.pid ?? null,
          health,
          child
        }
      }

      await sleep(this.healthPollMs)
    }

    await this.stopProcess()
    const tail = await collectTailLines()
    const logSummary = tail.length > 0 ? `\nLast log lines:\n${tail.join("\n")}` : ""
    throw new Error(
      `${this.name} did not become healthy within ${this.bootTimeoutMs} ms.${logSummary}`
    )
  }

  /**
   * Cleanly terminates the owned sidecar process (`SIGTERM -> stopTimeoutMs -> SIGKILL`)
   * and removes PID/port runfiles.
   */
  async stopProcess(opts?: { readonly externalPid?: number | null | undefined }): Promise<void> {
    this.stopping = true
    try {
      const child = this.child
      const pid = child?.pid ?? opts?.externalPid ?? this.readSavedPid()
      this.child = null

      if (pid !== null && isProcessAlive(pid)) {
        const exitPromise = child
          ? new Promise<void>((resolve) => {
              if (child.exitCode !== null || child.signalCode !== null) {
                resolve()
              } else {
                child.once("exit", () => resolve())
              }
            })
          : null

        try {
          if (this.platform === "win32") {
            process.kill(pid)
          } else {
            process.kill(pid, "SIGTERM")
          }
        } catch {
          // Already exited.
        }

        const deadline = Date.now() + this.stopTimeoutMs
        while (Date.now() < deadline && isProcessAlive(pid)) {
          if (exitPromise) {
            await Promise.race([exitPromise, sleep(50)])
          } else {
            await sleep(50)
          }
        }

        if (isProcessAlive(pid)) {
          try {
            process.kill(pid, "SIGKILL")
          } catch {
            // Already exited.
          }
          if (exitPromise) {
            await Promise.race([exitPromise, sleep(500)])
          }
        }
      }

      await this.cleanupRunFiles()
    } finally {
      this.stopping = false
    }
  }

  async cleanupRunFiles(): Promise<void> {
    if (this.pidFilePath) {
      await fsp.rm(this.pidFilePath, { force: true }).catch(() => {})
    }
    if (this.portFilePath) {
      await fsp.rm(this.portFilePath, { force: true }).catch(() => {})
    }
  }
}
