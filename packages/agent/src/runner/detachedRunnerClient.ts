// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import { spawn } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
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

const STARTUP_TIMEOUT_MS = 10_000
const RPC_TIMEOUT_MS = 10_000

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
    try {
      const st = fs.statSync(candidate)
      if (st.isFile() && st.size > 0) return candidate
    } catch (err) { recordNonFatalError("detachedRunnerClient", err) }
  }
  return process.execPath
}

function writeJsonSecure(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  const tmp = `${filePath}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(tmp, filePath)
}

function readJsonSecure<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T
  } catch {
    return null
  }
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
    {
      readonly resolve: (value: unknown) => void
      readonly reject: (err: Error) => void
      readonly timer: ReturnType<typeof setTimeout>
    }
  >()

  constructor(opts: DetachedAgentRunnerClientOptions) {
    this.opts = opts
    this.stateRootDir = path.resolve(
      opts.stateRootDir ?? path.join(os.homedir(), ".openagents", "runner")
    )
    fs.mkdirSync(this.stateRootDir, { recursive: true, mode: 0o700 })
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
      const resp = await fetch(`http://127.0.0.1:${record.descriptor.httpPort}/v1/health`, {
        headers: { Authorization: `Bearer ${record.bearerToken}` },
        signal: AbortSignal.timeout(2_500)
      })
      if (!resp.ok) return null
      return (await resp.json()) as RunnerHealthSnapshot
    } catch {
      return null
    }
  }

  private async supersedeRunner(record: StoredActiveRunnerRecord): Promise<void> {
    try {
      await fetch(`http://127.0.0.1:${record.descriptor.httpPort}/v1/supersede`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${record.bearerToken}`,
          "Content-Type": "application/json"
        },
        body: "{}",
        signal: AbortSignal.timeout(2_500)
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

    const descriptor = await new Promise<RunnerDescriptor>((resolve, reject) => {
      let stderrBuf = ""
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL")
        } catch (err) { recordNonFatalError("detachedRunnerClient", err) }
        reject(new Error(`Detached runner failed to report readiness within ${STARTUP_TIMEOUT_MS}ms: ${stderrBuf}`))
      }, STARTUP_TIMEOUT_MS)

      const outRl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })
      outRl.on("line", (line) => {
        if (line.startsWith("RUNNER_READY=")) {
          clearTimeout(timer)
          outRl.close()
          child.stdout.destroy()
          child.stderr.destroy()
          child.unref()
          try {
            resolve(JSON.parse(line.slice("RUNNER_READY=".length)) as RunnerDescriptor)
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)))
          }
        }
      })

      child.stderr.on("data", (chunk: Buffer) => {
        stderrBuf += chunk.toString("utf8")
      })

      child.once("error", (err) => {
        clearTimeout(timer)
        reject(err)
      })

      child.once("exit", (code, sig) => {
        clearTimeout(timer)
        reject(new Error(`Detached runner exited during startup (code=${code}, signal=${sig}): ${stderrBuf}`))
      })
    })

    return { descriptor, bearerToken }
  }

  private async authenticateSocket(socketPath: string, bearerToken: string): Promise<net.Socket> {
    return new Promise<net.Socket>((resolve, reject) => {
      const sock = net.createConnection(socketPath)
      const timer = setTimeout(() => {
        sock.destroy()
        reject(new Error(`Timed out authenticating runner socket ${socketPath}`))
      }, 4_000)

      let authed = false
      let buf = ""

      const onData = (chunk: Buffer) => {
        buf += chunk.toString("utf8")
        const lines = buf.split("\n")
        buf = lines.pop() ?? ""
        for (const raw of lines) {
          const trimmed = raw.trim()
          if (!trimmed) continue
          const msg = JSON.parse(trimmed) as { readonly type?: string }
          if (!authed) {
            if (msg.type === "auth_ok") {
              authed = true
              clearTimeout(timer)
              sock.off("data", onData)
              resolve(sock)
              if (buf.length > 0) {
                sock.unshift(Buffer.from(`${buf}\n`, "utf8"))
              }
              return
            }
            clearTimeout(timer)
            sock.destroy()
            reject(new Error("Runner socket rejected bearer token"))
            return
          }
        }
      }

      sock.on("data", onData)
      sock.once("error", (err) => {
        clearTimeout(timer)
        reject(err)
      })
      sock.once("connect", () => {
        sock.write(`${JSON.stringify({ type: "auth", bearerToken })}\n`)
      })
    })
  }

  private async openSockets(record: StoredActiveRunnerRecord): Promise<void> {
    this.closeLocalSockets()
    const [rSock, fSock] = await Promise.all([
      this.authenticateSocket(record.descriptor.runnerSocketPath, record.bearerToken),
      this.authenticateSocket(record.descriptor.frontendSocketPath, record.bearerToken)
    ])
    this.runnerSocket = rSock
    this.frontendSocket = fSock

    let rBuf = ""
    rSock.on("data", (chunk: Buffer) => {
      rBuf += chunk.toString("utf8")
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
              clearTimeout(pending.timer)
              if (msg.ok) pending.resolve(msg.result)
              else pending.reject(new Error(msg.error ?? "Runner RPC failed"))
            }
          }
        } catch (err) { recordNonFatalError("detachedRunnerClient", err) }
      }
    })

    rSock.on("close", () => {
      for (const [, p] of this.pendingInvokes) {
        clearTimeout(p.timer)
        p.reject(new Error("Runner socket closed"))
      }
      this.pendingInvokes.clear()
      if (this.runnerSocket === rSock) this.runnerSocket = null
    })

    let fBuf = ""
    fSock.on("data", (chunk: Buffer) => {
      fBuf += chunk.toString("utf8")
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
    })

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
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingInvokes.delete(id)
        reject(new Error(`Runner command ${cmd} timed out after ${RPC_TIMEOUT_MS}ms`))
      }, RPC_TIMEOUT_MS)
      this.pendingInvokes.set(id, {
        resolve: (val) => resolve(val as T),
        reject,
        timer
      })
      sock.write(`${JSON.stringify({ type: "invoke", id, cmd, args })}\n`)
    })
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
      await fetch(`http://127.0.0.1:${record.descriptor.httpPort}/v1/shutdown`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${record.bearerToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ scope: opts.scope }),
        signal: AbortSignal.timeout(3_000)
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
      try {
        fs.rmSync(this.activeRecordPath, { force: true })
      } catch (err) { recordNonFatalError("detachedRunnerClient", err) }
    } else {
      this.activeRecord = null
    }
  }
}
