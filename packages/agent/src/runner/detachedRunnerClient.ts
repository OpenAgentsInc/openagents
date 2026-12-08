// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import { spawn } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
import { Data, Deferred, Duration, Effect, FileSystem, Layer, ManagedRuntime, Option, Path } from "effect"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { syncPersistenceRuntime } from "../syncPersistenceLayer.ts"
import { ensureDetachedRunnerDaemonScript } from "./detachedRunnerDaemon.ts"
import type {
  QuitScope,
  RunnerBootstrapHandshake,
  RunnerDescriptor,
  RunnerHealthSnapshot,
  RunnerOutboxEvent,
  RunnerPendingRequest,
  RunnerSessionLiveState,
  SpawnRunnerSessionRequest
} from "./runnerTypes.ts"
import { defaultIsProcessAlive } from "./sessionEventOutbox.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

class DetachedRunnerClientError extends Data.TaggedError("DetachedRunnerClientError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const toRunnerClientError = (err: unknown): DetachedRunnerClientError =>
  err instanceof DetachedRunnerClientError
    ? err
    : new DetachedRunnerClientError({
        message: err instanceof Error ? err.message : String(err),
        cause: err
      })

const STARTUP_TIMEOUT_MS = 10_000
const RPC_TIMEOUT_MS = 10_000
const runnerClientRuntime = ManagedRuntime.make(Layer.empty)

interface StoredActiveRunnerRecord {
  readonly descriptor: RunnerDescriptor
  readonly bearerToken: string
}

export interface DetachedAgentRunnerClientOptions {
  readonly version: string
  readonly stateRootDir?: string | undefined
  readonly socketDir?: string | undefined
  readonly warmIdleTimeoutMs?: number | undefined
  readonly undrivenIdleTimeoutMs?: number | undefined
  readonly maxWarmProcesses?: number | undefined
  readonly onEvent?: ((event: RunnerOutboxEvent) => void) | undefined
  readonly autoAckEvents?: boolean | undefined
}

function resolveRunnerNodeExecutable(): string {
  // Packaged Electron sets `electronFuses.runAsNode = false`, so `process.execPath` is a GUI binary
  // that ignores `ELECTRON_RUN_AS_NODE=1`. Prefer a real `node` binary on PATH / standard dirs when
  // running inside Electron.
  if (!("electron" in process.versions)) {
    return process.execPath
  }
  const pathDirs = (process.env["PATH"] ?? "")
    .split(path.delimiter)
    .map((d) => d.trim())
    .filter(Boolean)
  const exeName = process.platform === "win32" ? "node.exe" : "node"
  const extraDirs =
    process.platform === "win32"
      ? []
      : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]
  for (const dir of [...pathDirs, ...extraDirs]) {
    const candidate = path.join(dir, exeName)
    const st = syncPersistenceRuntime.runSync(
      Effect.flatMap(FileSystem.FileSystem, (fileSys) => fileSys.stat(candidate)).pipe(
        Effect.catch((err) => {
          recordNonFatalError("detachedRunnerClient", err)
          return Effect.succeed(null)
        })
      )
    )
    if (st && st.type === "File" && Number(st.size) > 0) return candidate
  }
  return process.execPath
}

function writeJsonSecure(filePath: string, data: unknown): void {
  syncPersistenceRuntime.runSync(
    Effect.gen(function* () {
      const fileSys = yield* FileSystem.FileSystem
      const p = yield* Path.Path
      yield* fileSys.makeDirectory(p.dirname(filePath), { recursive: true, mode: 0o700 })
      const tmp = `${filePath}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`
      yield* fileSys.writeFileString(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })
      yield* fileSys.rename(tmp, filePath)
    })
  )
}

function readJsonSecure<T>(filePath: string): T | null {
  return syncPersistenceRuntime.runSync(
    Effect.gen(function* () {
      const fileSys = yield* FileSystem.FileSystem
      if (!(yield* fileSys.exists(filePath).pipe(Effect.orElseSucceed(() => false)))) return null
      const raw = yield* fileSys.readFileString(filePath, "utf8").pipe(
        Effect.catch((err) => {
          recordNonFatalError("detachedRunnerClient", err, "read-json-secure")
          return Effect.succeed<string | null>(null)
        })
      )
      if (raw === null) return null
      try {
        return JSON.parse(raw) as T
      } catch (err) {
        recordNonFatalError("detachedRunnerClient", err, "parse-json-secure")
        return null
      }
    })
  )
}

export class DetachedAgentRunnerClient {
  private readonly opts: DetachedAgentRunnerClientOptions
  private readonly stateRootDir: string
  private readonly activeRecordPath: string
  private connecting: Promise<RunnerDescriptor> | null = null
  private activeRecord: StoredActiveRunnerRecord | null = null
  private runnerSocket: net.Socket | null = null
  private frontendSocket: net.Socket | null = null
  private nextInvokeId = 1
  private readonly pendingInvokes = new Map<
    number,
    Deferred.Deferred<unknown, DetachedRunnerClientError>
  >()

  constructor(opts: DetachedAgentRunnerClientOptions) {
    this.opts = opts
    this.stateRootDir = path.resolve(
      opts.stateRootDir ?? path.join(os.homedir(), ".openagents", "runner")
    )
    syncPersistenceRuntime.runSync(
      Effect.flatMap(FileSystem.FileSystem, (fileSys) =>
        fileSys.makeDirectory(this.stateRootDir, { recursive: true, mode: 0o700 })
      )
    )
    this.activeRecordPath = path.join(this.stateRootDir, "active-runner.json")
  }

  async ensureConnected(): Promise<RunnerDescriptor> {
    if (this.activeRecord && this.runnerSocket && !this.runnerSocket.destroyed) {
      return this.activeRecord.descriptor
    }
    this.connecting ??= this.connectOrSpawn().finally(() => {
      this.connecting = null
    })
    return this.connecting
  }

  private async probeHealth(record: StoredActiveRunnerRecord): Promise<RunnerHealthSnapshot | null> {
    if (!defaultIsProcessAlive(record.descriptor.pid)) return null
    try {
      const resp = await defaultApiHttpBoundary.request({
        method: "GET",
        url: `http://127.0.0.1:${record.descriptor.httpPort}/v1/health`,
        headers: { Authorization: `Bearer ${record.bearerToken}` },
        timeoutMs: 2_500
      })
      if (!resp.ok) return null
      return resp.json<RunnerHealthSnapshot>()
    } catch {
      return null
    }
  }

  private async supersedeRunner(record: StoredActiveRunnerRecord): Promise<void> {
    try {
      await defaultApiHttpBoundary.request({
        method: "POST",
        url: `http://127.0.0.1:${record.descriptor.httpPort}/v1/supersede`,
        headers: {
          Authorization: `Bearer ${record.bearerToken}`,
          "Content-Type": "application/json"
        },
        textBody: "{}",
        timeoutMs: 2_500
      })
    } catch (err) { recordNonFatalError("detachedRunnerClient", err) }
  }

  private async connectOrSpawn(): Promise<RunnerDescriptor> {
    const saved = readJsonSecure<StoredActiveRunnerRecord>(this.activeRecordPath)
    if (saved) {
      const health = await this.probeHealth(saved)
      if (health && health.supersededAtMs === null && health.stoppingAtMs === null) {
        if (health.version === this.opts.version) {
          await this.openSockets(saved)
          this.activeRecord = saved
          await this.invoke("mergeAdoptedOutboxes", {}).catch((err) => { recordNonFatalError("detachedRunnerClient", err); })
          return saved.descriptor
        }
        // Version changed across an update: supersede the old runner so its in-flight
        // turns finish draining in the background while we boot the new version.
        await this.supersedeRunner(saved)
      }
    }

    const spawned = await this.spawnFreshRunner()
    await this.openSockets(spawned)
    this.activeRecord = spawned
    writeJsonSecure(this.activeRecordPath, spawned)
    return spawned.descriptor
  }

  private async spawnFreshRunner(): Promise<StoredActiveRunnerRecord> {
    const scriptPath = ensureDetachedRunnerDaemonScript(this.stateRootDir)
    const bearerToken = randomBytes(32).toString("base64url")
    const runnerId = `runner-${Date.now()}-${randomBytes(4).toString("hex")}`

    const handshake: RunnerBootstrapHandshake = {
      protocol: "runner-bootstrap-v1",
      bearerToken,
      runnerId,
      version: this.opts.version,
      stateRootDir: this.stateRootDir,
      ...(this.opts.socketDir ? { socketDir: this.opts.socketDir } : {}),
      ...(this.opts.warmIdleTimeoutMs !== undefined
        ? { warmIdleTimeoutMs: this.opts.warmIdleTimeoutMs }
        : {}),
      ...(this.opts.undrivenIdleTimeoutMs !== undefined
        ? { undrivenIdleTimeoutMs: this.opts.undrivenIdleTimeoutMs }
        : {}),
      ...(this.opts.maxWarmProcesses !== undefined
        ? { maxWarmProcesses: this.opts.maxWarmProcesses }
        : {})
    }

    const child = spawn(resolveRunnerNodeExecutable(), [scriptPath], {
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1"
      }
    })

    child.stdin.end(`${JSON.stringify(handshake)}\n`)

    let stderrBuf = ""
    const descriptorEffect = Effect.callback<RunnerDescriptor, DetachedRunnerClientError>((resume) => {
      let settled = false
      const outRl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })
      const onLine = (line: string) => {
        if (settled || !line.startsWith("RUNNER_READY=")) return
        settled = true
        outRl.close()
        child.stdout.destroy()
        child.stderr.destroy()
        child.unref()
        try {
          resume(Effect.succeed(JSON.parse(line.slice("RUNNER_READY=".length)) as RunnerDescriptor))
        } catch (err) {
          resume(Effect.fail(toRunnerClientError(err)))
        }
      }
      const onStderr = (chunk: Buffer) => {
        stderrBuf += chunk.toString("utf8")
      }
      const onError = (err: Error) => {
        if (settled) return
        settled = true
        outRl.close()
        resume(Effect.fail(toRunnerClientError(err)))
      }
      const onExit = (code: number | null, sig: NodeJS.Signals | null) => {
        if (settled) return
        settled = true
        outRl.close()
        resume(
          Effect.fail(
            new DetachedRunnerClientError({
              message: `Detached runner exited during startup (code=${code}, signal=${sig}): ${stderrBuf}`
            })
          )
        )
      }
      outRl.on("line", onLine)
      child.stderr.on("data", onStderr)
      child.once("error", onError)
      child.once("exit", onExit)

      return Effect.sync(() => {
        if (!settled) {
          settled = true
          outRl.close()
          child.stderr.off("data", onStderr)
          child.off("error", onError)
          child.off("exit", onExit)
          try {
            child.kill("SIGKILL")
          } catch (err) {
            recordNonFatalError("detachedRunnerClient", err)
          }
        }
      })
    }).pipe(
      Effect.timeoutOption(Duration.millis(STARTUP_TIMEOUT_MS)),
      Effect.flatMap((opt) =>
        Option.isSome(opt)
          ? Effect.succeed(opt.value)
          : Effect.fail(
              new DetachedRunnerClientError({
                message: `Detached runner failed to report readiness within ${STARTUP_TIMEOUT_MS}ms: ${stderrBuf}`
              })
            )
      )
    )

    const descriptor = await runnerClientRuntime.runPromise(descriptorEffect)

    return { descriptor, bearerToken }
  }

  private async authenticateSocket(
    socketPath: string,
    bearerToken: string
  ): Promise<{ readonly sock: net.Socket; readonly trailing: string }> {
    const authEffect = Effect.callback<
      { readonly sock: net.Socket; readonly trailing: string },
      DetachedRunnerClientError
    >((resume) => {
      const sock = net.createConnection(socketPath)
      let settled = false
      let authed = false
      let buf = ""

      const onData = (chunk: Buffer) => {
        buf += chunk.toString("utf8")
        const lines = buf.split("\n")
        buf = lines.pop() ?? ""
        for (let i = 0; i < lines.length; i += 1) {
          const trimmed = lines[i]!.trim()
          if (!trimmed) continue
          let msg: { readonly type?: string }
          try {
            msg = JSON.parse(trimmed) as { readonly type?: string }
          } catch (err) {
            if (!settled) {
              settled = true
              sock.destroy()
              resume(Effect.fail(toRunnerClientError(err)))
            }
            return
          }
          if (!authed) {
            if (msg.type === "auth_ok") {
              authed = true
              settled = true
              const remainingLines = lines.slice(i + 1)
              const trailing =
                remainingLines.length > 0
                  ? `${remainingLines.join("\n")}\n${buf}`
                  : buf
              sock.off("data", onData)
              sock.off("error", onError)
              resume(Effect.succeed({ sock, trailing }))
              return
            }
            if (!settled) {
              settled = true
              sock.destroy()
              resume(
                Effect.fail(
                  new DetachedRunnerClientError({ message: "Runner socket rejected bearer token" })
                )
              )
            }
            return
          }
        }
      }

      const onError = (err: Error) => {
        if (settled) return
        settled = true
        resume(Effect.fail(toRunnerClientError(err)))
      }

      const onConnect = () => {
        sock.write(`${JSON.stringify({ type: "auth", bearerToken })}\n`)
      }

      sock.on("data", onData)
      sock.once("error", onError)
      sock.once("connect", onConnect)

      return Effect.sync(() => {
        if (!settled) {
          settled = true
          sock.off("data", onData)
          sock.off("error", onError)
          sock.off("connect", onConnect)
          sock.destroy()
        }
      })
    }).pipe(
      Effect.timeoutOption(Duration.millis(4_000)),
      Effect.flatMap((opt) =>
        Option.isSome(opt)
          ? Effect.succeed(opt.value)
          : Effect.fail(
              new DetachedRunnerClientError({
                message: `Timed out authenticating runner socket ${socketPath}`
              })
            )
      )
    )

    return runnerClientRuntime.runPromise(authEffect)
  }

  private async openSockets(record: StoredActiveRunnerRecord): Promise<void> {
    this.closeLocalSockets()
    const [rAuth, fAuth] = await Promise.all([
      this.authenticateSocket(record.descriptor.runnerSocketPath, record.bearerToken),
      this.authenticateSocket(record.descriptor.frontendSocketPath, record.bearerToken)
    ])
    const rSock = rAuth.sock
    const fSock = fAuth.sock
    this.runnerSocket = rSock
    this.frontendSocket = fSock

    let rBuf = rAuth.trailing
    const drainRunnerBuf = () => {
      const lines = rBuf.split("\n")
      rBuf = lines.pop() ?? ""
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const msg = JSON.parse(trimmed) as {
            readonly type?: string
            readonly id?: number
            readonly ok?: boolean
            readonly result?: unknown
            readonly error?: string
          }
          if (msg.type === "reply" && typeof msg.id === "number") {
            const pending = this.pendingInvokes.get(msg.id)
            if (pending) {
              this.pendingInvokes.delete(msg.id)
              if (msg.ok) {
                runnerClientRuntime.runSync(Deferred.succeed(pending, msg.result))
              } else {
                runnerClientRuntime.runSync(
                  Deferred.fail(
                    pending,
                    new DetachedRunnerClientError({ message: msg.error ?? "Runner RPC failed" })
                  )
                )
              }
            }
          }
        } catch (err) { recordNonFatalError("detachedRunnerClient", err) }
      }
    }
    rSock.on("data", (chunk: Buffer) => {
      rBuf += chunk.toString("utf8")
      drainRunnerBuf()
    })
    if (rBuf.length > 0) drainRunnerBuf()

    rSock.on("close", () => {
      for (const [, p] of this.pendingInvokes) {
        runnerClientRuntime.runSync(
          Deferred.fail(p, new DetachedRunnerClientError({ message: "Runner socket closed" }))
        )
      }
      this.pendingInvokes.clear()
      if (this.runnerSocket === rSock) this.runnerSocket = null
    })

    let fBuf = fAuth.trailing
    const drainFrontendBuf = () => {
      const lines = fBuf.split("\n")
      fBuf = lines.pop() ?? ""
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const msg = JSON.parse(trimmed) as {
            readonly type?: string
            readonly event?: RunnerOutboxEvent
          }
          if (msg.type === "event" && msg.event) {
            this.opts.onEvent?.(msg.event)
            if (this.opts.autoAckEvents !== false) {
              fSock.write(`${JSON.stringify({ type: "ack", seq: msg.event.seq })}\n`)
            }
          }
        } catch (err) { recordNonFatalError("detachedRunnerClient", err) }
      }
    }
    fSock.on("data", (chunk: Buffer) => {
      fBuf += chunk.toString("utf8")
      drainFrontendBuf()
    })
    if (fBuf.length > 0) drainFrontendBuf()

    fSock.on("close", () => {
      if (this.frontendSocket === fSock) this.frontendSocket = null
    })
  }

  private closeLocalSockets(): void {
    try {
      this.runnerSocket?.destroy()
    } catch (err) { recordNonFatalError("detachedRunnerClient", err) }
    try {
      this.frontendSocket?.destroy()
    } catch (err) { recordNonFatalError("detachedRunnerClient", err) }
    this.runnerSocket = null
    this.frontendSocket = null
  }

  async invoke<T = unknown>(cmd: string, args: Readonly<Record<string, unknown>> = {}): Promise<T> {
    await this.ensureConnected()
    const sock = this.runnerSocket
    if (!sock || sock.destroyed) {
      throw new Error("Runner socket is not connected")
    }
    const id = this.nextInvokeId++
    const invokeEffect = Effect.gen({ self: this }, function* () {
      const deferred = yield* Deferred.make<unknown, DetachedRunnerClientError>()
      this.pendingInvokes.set(id, deferred)
      sock.write(`${JSON.stringify({ type: "invoke", id, cmd, args })}\n`)
      const awaited = yield* Deferred.await(deferred).pipe(
        Effect.timeoutOption(Duration.millis(RPC_TIMEOUT_MS)),
        Effect.ensuring(
          Effect.sync(() => {
            this.pendingInvokes.delete(id)
          })
        )
      )
      if (Option.isNone(awaited)) {
        return yield* Effect.fail(
          new DetachedRunnerClientError({
            message: `Runner command ${cmd} timed out after ${RPC_TIMEOUT_MS}ms`
          })
        )
      }
      return awaited.value as T
    })
    return runnerClientRuntime.runPromise(invokeEffect)
  }

  async getHealth(): Promise<RunnerHealthSnapshot> {
    return this.invoke<RunnerHealthSnapshot>("health")
  }

  async getSessionLiveStates(): Promise<ReadonlyArray<RunnerSessionLiveState>> {
    const res = await this.invoke<{ readonly sessions: ReadonlyArray<RunnerSessionLiveState> }>(
      "getSessionLiveStates"
    )
    return res.sessions
  }

  async spawnSession(
    req: SpawnRunnerSessionRequest
  ): Promise<{ readonly deduplicated: boolean; readonly pid: number | null }> {
    return this.invoke("spawnSession", req as unknown as Record<string, unknown>)
  }

  async sendSessionInput(params: {
    readonly sessionId: string
    readonly data: string
    readonly messageId?: string | undefined
    readonly markIdle?: boolean | undefined
  }): Promise<{ readonly deduplicated: boolean }> {
    return this.invoke("sendSessionInput", params)
  }

  async registerPendingRequest(params: {
    readonly requestId?: string | undefined
    readonly sessionId: string
    readonly kind: "toolApproval" | "question"
    readonly payload: Readonly<Record<string, unknown>>
  }): Promise<RunnerPendingRequest> {
    return this.invoke<RunnerPendingRequest>("registerPendingRequest", params)
  }

  async resolvePendingRequest(params: {
    readonly requestId: string
    readonly decision: string
    readonly responsePayload?: Readonly<Record<string, unknown>> | undefined
    readonly stdinReply?: string | undefined
  }): Promise<{ readonly resolved: boolean; readonly sessionId?: string | undefined }> {
    return this.invoke("resolvePendingRequest", params)
  }

  async cancelSession(sessionId: string): Promise<{ readonly cancelled: boolean }> {
    return this.invoke("cancelSession", { sessionId })
  }

  async replayUnackedEvents(sessionId?: string): Promise<ReadonlyArray<RunnerOutboxEvent>> {
    await this.invoke("mergeAdoptedOutboxes", {})
    const res = await this.invoke<{ readonly events: ReadonlyArray<RunnerOutboxEvent> }>(
      "getUnackedEvents",
      sessionId ? { sessionId } : {}
    )
    return res.events
  }

  async ackEvents(seq: number): Promise<void> {
    await this.invoke("ackEvents", { seq })
  }

  async stop(opts: { readonly scope: QuitScope }): Promise<void> {
    const record = this.activeRecord ?? readJsonSecure<StoredActiveRunnerRecord>(this.activeRecordPath)
    this.closeLocalSockets()
    if (!record) return
    try {
      await defaultApiHttpBoundary.request({
        method: "POST",
        url: `http://127.0.0.1:${record.descriptor.httpPort}/v1/shutdown`,
        headers: {
          Authorization: `Bearer ${record.bearerToken}`,
          "Content-Type": "application/json"
        },
        jsonBody: { scope: opts.scope },
        timeoutMs: 3_000
      })
    } catch {
      if (opts.scope === "quit" && defaultIsProcessAlive(record.descriptor.pid)) {
        try {
          process.kill(record.descriptor.pid, "SIGTERM")
        } catch (err) { recordNonFatalError("detachedRunnerClient", err) }
      }
    }
    if (opts.scope === "quit") {
      this.activeRecord = null
      syncPersistenceRuntime.runSync(
        Effect.flatMap(FileSystem.FileSystem, (fileSys) =>
          fileSys.remove(this.activeRecordPath, { force: true })
        ).pipe(
          Effect.catch((err) => {
            recordNonFatalError("detachedRunnerClient", err)
            return Effect.void
          })
        )
      )
    } else {
      this.activeRecord = null
    }
  }
}
