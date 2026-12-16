// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Background Shell Output Disk-Size Watchdog (#14270).
 *
 * Enforces a hard disk-size ceiling (`<= 2 GiB` default, configurable for tests) across
 * OpenCode backgrounded shell `.out` files and tracked child PIDs so runaway stdout/stderr
 * append loops are terminated via `SIGKILL` (`-pid` process group + `pid`) and truncated
 * before exhausting host disk space.
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Context, Duration, Effect, Fiber, Layer, ManagedRuntime, Schedule } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { DEFAULT_MAX_SHELL_OUTPUT_BYTES } from "./hostShellSandbox.ts"

export interface ShellOutputWatchdogCapEvent {
  readonly filePath: string
  readonly bytesObserved: number
  readonly killedPids: ReadonlyArray<number>
}

export interface ShellOutputWatchdogOptions {
  readonly maxOutputBytes?: number | undefined
  readonly pollIntervalMs?: number | undefined
  readonly shellOutputDirs?: ReadonlyArray<string> | undefined
  readonly onCapExceeded?: ((event: ShellOutputWatchdogCapEvent) => void) | undefined
}

const resolveDefaultOpenCodeShellDirs = (): ReadonlyArray<string> => {
  const dirs = new Set<string>()
  const xdgData = process.env["XDG_DATA_HOME"]?.trim()
  if (xdgData) {
    dirs.add(path.join(xdgData, "opencode", "shell"))
  }
  dirs.add(path.join(os.homedir(), ".local", "share", "opencode", "shell"))
  if (process.platform === "darwin") {
    dirs.add(path.join(os.homedir(), "Library", "Application Support", "opencode", "shell"))
  }
  return [...dirs]
}

const killProcessGroupAndPid = (pid: number): boolean => {
  if (!Number.isFinite(pid) || pid <= 1) return false
  let signaled = false
  if (process.platform !== "win32") {
    try {
      execFileSync("pkill", ["-KILL", "-P", String(pid)], {
        stdio: "ignore",
        timeout: 1_000
      })
      signaled = true
    } catch (err) { recordNonFatalError("agent/shell-watchdog", err, "pkill-children") }
    try {
      process.kill(-pid, "SIGKILL")
      signaled = true
    } catch (err) { recordNonFatalError("agent/shell-watchdog", err, "kill-process-group") }
  }
  try {
    process.kill(pid, "SIGKILL")
    signaled = true
  } catch (err) { recordNonFatalError("agent/shell-watchdog", err, "kill-pid") }
  return signaled
}

export class ShellOutputWatchdog {
  private readonly maxOutputBytes: number
  private readonly pollIntervalMs: number
  private readonly hasExplicitShellDirs: boolean
  private readonly watchedShellRoots = new Set<string>()
  private readonly trackedOutputs = new Map<string, number | null>()
  private readonly perFileCallbacks = new Map<
    string,
    (event: ShellOutputWatchdogCapEvent) => void
  >()
  private readonly pidFiles = new Set<string>()
  private readonly handledFiles = new Set<string>()
  private readonly onCapExceeded: ShellOutputWatchdogOptions["onCapExceeded"]
  private readonly runtime = ManagedRuntime.make(Layer.empty)
  private pollFiber: Fiber.Fiber<unknown, never> | null = null
  private disposed = false

  constructor(opts?: ShellOutputWatchdogOptions) {
    this.maxOutputBytes = Math.max(
      4096,
      opts?.maxOutputBytes ?? DEFAULT_MAX_SHELL_OUTPUT_BYTES
    )
    this.pollIntervalMs = Math.max(40, opts?.pollIntervalMs ?? 150)
    this.onCapExceeded = opts?.onCapExceeded
    this.hasExplicitShellDirs = opts?.shellOutputDirs !== undefined
    for (const dir of opts?.shellOutputDirs ?? resolveDefaultOpenCodeShellDirs()) {
      this.watchedShellRoots.add(dir)
    }
  }

  getMaxOutputBytes(): number {
    return this.maxOutputBytes
  }

  addShellOutputRoot(dirPath: string): void {
    if (dirPath.trim().length > 0) {
      this.watchedShellRoots.add(path.resolve(dirPath))
      this.ensureStarted()
    }
  }

  registerPidFile(pidFilePath: string): void {
    if (pidFilePath.trim().length > 0) {
      this.pidFiles.add(pidFilePath)
      this.ensureStarted()
    }
  }

  unregisterPidFile(pidFilePath: string): void {
    if (pidFilePath.trim().length > 0) {
      this.pidFiles.delete(pidFilePath)
      this.stopPollingIfIdle()
    }
  }

  registerOutputFile(
    filePath: string,
    pid: number | null,
    onCapExceeded?: (event: ShellOutputWatchdogCapEvent) => void
  ): void {
    const clean = filePath.trim()
    if (!clean) return
    const resolved = path.resolve(clean)
    this.trackedOutputs.set(resolved, pid)
    this.handledFiles.delete(resolved)
    if (onCapExceeded) {
      this.perFileCallbacks.set(resolved, onCapExceeded)
    } else {
      this.perFileCallbacks.delete(resolved)
    }
    this.ensureStarted()
  }

  unregisterOutputFile(filePath: string): void {
    const clean = filePath.trim()
    if (!clean) return
    const resolved = path.resolve(clean)
    this.trackedOutputs.delete(resolved)
    this.handledFiles.delete(resolved)
    this.perFileCallbacks.delete(resolved)
    this.stopPollingIfIdle()
  }

  private stopPollingIfIdle(): void {
    if (
      this.disposed ||
      this.pollFiber === null ||
      this.trackedOutputs.size > 0 ||
      this.pidFiles.size > 0 ||
      this.watchedShellRoots.size > 0
    ) {
      return
    }
    const fiber = this.pollFiber
    this.pollFiber = null
    this.runtime.runFork(Fiber.interrupt(fiber))
  }

  private ensureStarted(): void {
    if (this.disposed || this.pollFiber !== null) return
    const pollLoop = Effect.sync(() => {
      this.scanOnce()
    }).pipe(
      Effect.repeat(Schedule.spaced(Duration.millis(this.pollIntervalMs))),
      Effect.ignore
    )
    this.pollFiber = this.runtime.runFork(pollLoop)
  }

  private collectActiveSandboxPids(): ReadonlyArray<number> {
    const pids: Array<number> = []
    for (const pf of [...this.pidFiles]) {
      try {
        if (!fs.existsSync(pf)) continue
        const raw = fs.readFileSync(pf, "utf8").trim()
        const pid = Number.parseInt(raw, 10)
        if (Number.isFinite(pid) && pid > 1) {
          try {
            process.kill(pid, 0)
            pids.push(pid)
          } catch {
            this.pidFiles.delete(pf)
            try {
              fs.rmSync(pf, { force: true })
            } catch (err) { recordNonFatalError("agent/shell-watchdog", err, "rm-pid-file") }
          }
        }
      } catch (err) { recordNonFatalError("agent/shell-watchdog", err, "read-pid-file") }
    }
    return pids
  }

  scanOnce(): void {
    if (this.disposed) return

    if (!this.hasExplicitShellDirs) {
      for (const dir of resolveDefaultOpenCodeShellDirs()) {
        this.watchedShellRoots.add(dir)
      }
    }

    const candidateFiles = new Map<string, number | null>(this.trackedOutputs)
    for (const root of this.watchedShellRoots) {
      if (!fs.existsSync(root)) continue
      try {
        for (const projEntry of fs.readdirSync(root, { withFileTypes: true })) {
          const full = path.join(root, projEntry.name)
          if (projEntry.isFile() && projEntry.name.endsWith(".out")) {
            if (!candidateFiles.has(full)) candidateFiles.set(full, null)
          } else if (projEntry.isDirectory()) {
            for (const sub of fs.readdirSync(full)) {
              if (sub.endsWith(".out")) {
                const subFull = path.join(full, sub)
                if (!candidateFiles.has(subFull)) candidateFiles.set(subFull, null)
              }
            }
          }
        }
      } catch (err) { recordNonFatalError("agent/shell-watchdog", err, "scan-shell-output-dir") }
    }

    for (const [filePath, knownPid] of candidateFiles.entries()) {
      if (this.handledFiles.has(filePath)) continue
      let size = 0
      try {
        const st = fs.statSync(filePath)
        if (!st.isFile()) continue
        size = st.size
      } catch {
        continue
      }
      if (size <= this.maxOutputBytes) continue

      this.handledFiles.add(filePath)
      const killedPids: Array<number> = []
      if (knownPid !== null) {
        if (killProcessGroupAndPid(knownPid)) {
          killedPids.push(knownPid)
        }
      } else {
        for (const activePid of this.collectActiveSandboxPids()) {
          if (!killedPids.includes(activePid) && killProcessGroupAndPid(activePid)) {
            killedPids.push(activePid)
          }
        }
      }

      const notice = `\n[ShellOutputWatchdog: output capped at ${this.maxOutputBytes} bytes and runaway process terminated.]\n`
      const keepBytes = Math.max(0, this.maxOutputBytes - Buffer.byteLength(notice, "utf8"))
      try {
        fs.truncateSync(filePath, keepBytes)
        fs.appendFileSync(filePath, notice, "utf8")
      } catch (err) { recordNonFatalError("agent/shell-watchdog", err, "truncate-output-file") }

      const event: ShellOutputWatchdogCapEvent = {
        filePath,
        bytesObserved: size,
        killedPids
      }
      try {
        this.onCapExceeded?.(event)
      } catch (err) { recordNonFatalError("agent/shell-watchdog", err, "on-cap-exceeded-callback") }
      const perFileCb = this.perFileCallbacks.get(filePath)
      if (perFileCb) {
        try {
          perFileCb(event)
        } catch (err) { recordNonFatalError("agent/shell-watchdog", err, "per-file-cap-exceeded-callback") }
      }
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const fiber = this.pollFiber
    this.pollFiber = null
    if (fiber !== null) {
      this.runtime.runFork(Fiber.interrupt(fiber))
    }
    void this.runtime.dispose().catch((err) => {
      recordNonFatalError("agent/shell-watchdog", err, "runtime-dispose")
    })
    this.trackedOutputs.clear()
    this.perFileCallbacks.clear()
    this.pidFiles.clear()
  }
}

export class ShellOutputWatchdogService extends Context.Service<
  ShellOutputWatchdogService,
  ShellOutputWatchdog
>()("@openagentsinc/agent/ShellOutputWatchdogService") {}

export const makeShellOutputWatchdogLayer = (
  opts?: ShellOutputWatchdogOptions
): Layer.Layer<ShellOutputWatchdogService> =>
  Layer.effect(
    ShellOutputWatchdogService,
    Effect.acquireRelease(
      Effect.sync(() => new ShellOutputWatchdog(opts)),
      (watchdog) => Effect.sync(() => watchdog.dispose())
    )
  )
