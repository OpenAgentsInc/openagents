/**
 * `DetachedAgentRunnerClient` — Compatibility client delegating to `PsionicClient` &
 * `ServerConnection.resolve` over `<stateRootDir>/service.json` (`Wave 4B` / `#14810`).
 *
 * Zero `openagents-runner-daemon.cjs` spawning and zero Unix domain sockets.
 */
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as FileSystem from "effect/FileSystem"
import * as Fiber from "effect/Fiber"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  resolve as resolveServerConnection,
  type ResolvedServerConnection
} from "../client/serverConnection.ts"
import { readServiceRegistrationSync } from "../server/serverProcess.ts"
import { syncPersistenceRuntime } from "../syncPersistenceLayer.ts"
import type {
  QuitScope,
  RunnerDescriptor,
  RunnerHealthSnapshot,
  RunnerOutboxEvent,
  RunnerPendingRequest,
  RunnerSessionLiveState,
  SpawnRunnerSessionRequest
} from "./runnerTypes.ts"
import { defaultIsProcessAlive } from "./sessionEventOutbox.ts"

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

const HOST_ENTRY_PATH = fileURLToPath(new URL("./psionicRunnerHost.ts", import.meta.url))

function resolveRunnerNodeExecutable(): string {
  if (!("electron" in process.versions)) {
    return process.execPath
  }
  const pathDirs = (process.env["PATH"] ?? "")
    .split(path.delimiter)
    .map((d) => d.trim())
    .filter(Boolean)
  const exeName = process.platform === "win32" ? "node.exe" : "node"
  const extraDirs =
    process.platform === "win32" ? [] : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]
  for (const dir of [...pathDirs, ...extraDirs]) {
    const candidate = path.join(dir, exeName)
    const st = syncPersistenceRuntime.runSync(
      Effect.flatMap(FileSystem.FileSystem, (fsSvc) => fsSvc.stat(candidate)).pipe(
        Effect.catch(() => Effect.succeed(null))
      )
    )
    if (st && st.type === "File" && Number(st.size) > 0) return candidate
  }
  return process.execPath
}

export class DetachedAgentRunnerClient {
  private readonly opts: DetachedAgentRunnerClientOptions
  private readonly stateRootDir: string
  private readonly serviceFilePath: string
  private connecting: Promise<RunnerDescriptor> | null = null
  private connection: ResolvedServerConnection | null = null
  private descriptor: RunnerDescriptor | null = null
  private clientScope: Scope.Closeable | null = null
  private eventStreamFiber: Fiber.Fiber<void, unknown> | null = null
  private readonly seenSeqs = new Set<number>()

  constructor(opts: DetachedAgentRunnerClientOptions) {
    this.opts = opts
    this.stateRootDir = path.resolve(
      opts.stateRootDir ?? path.join(os.homedir(), ".openagents", "runner")
    )
    syncPersistenceRuntime.runSync(
      Effect.flatMap(FileSystem.FileSystem, (fsSvc) =>
        fsSvc.makeDirectory(this.stateRootDir, { recursive: true, mode: 0o700 })
      )
    )
    this.serviceFilePath = path.join(this.stateRootDir, "service.json")
  }

  async ensureConnected(): Promise<RunnerDescriptor> {
    if (this.connection && this.descriptor && defaultIsProcessAlive(this.descriptor.pid)) {
      return this.descriptor
    }
    this.connecting ??= this.connectOverServiceJson().finally(() => {
      this.connecting = null
    })
    return this.connecting
  }

  private async connectOverServiceJson(): Promise<RunnerDescriptor> {
    // If an older version `service.json` daemon is running, supersede it gracefully
    // so its active subprocesses finish draining before exiting (`#14342`).
    const existingReg = readServiceRegistrationSync(this.serviceFilePath)
    if (
      existingReg &&
      existingReg.version !== this.opts.version &&
      defaultIsProcessAlive(existingReg.pid)
    ) {
      await fetch(`${existingReg.url}/v1/runner/supersede`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${existingReg.token}`,
          "content-type": "application/json"
        },
        body: "{}",
        signal: AbortSignal.timeout(2_500)
      }).catch((err) => {
        recordNonFatalError("detachedRunnerClient", err, "supersede-old-service")
      })
    }

    const { scope, conn } = await syncPersistenceRuntime.runPromise(
      Effect.gen(
        { self: this },
        function* () {
          const nextScope = yield* Scope.make()
          const nextConn = yield* resolveServerConnection({
            autostart: true,
            mismatch: "replace",
            version: this.opts.version,
            directory: this.stateRootDir,
            serviceFile: this.serviceFilePath,
            detachedDaemonCommand: [
              resolveRunnerNodeExecutable(),
              HOST_ENTRY_PATH,
              this.stateRootDir,
              this.opts.version
            ]
          }).pipe(Scope.provide(nextScope))
          return { scope: nextScope, conn: nextConn }
        }
      )
    )
    this.clientScope = scope
    this.connection = conn

    const parsedPort = Number.parseInt(new URL(conn.url).port, 10) || 0
    const desc: RunnerDescriptor = {
      runnerId: conn.health.id,
      pid: conn.health.pid,
      version: conn.health.version,
      runnerSocketPath: this.serviceFilePath,
      frontendSocketPath: this.serviceFilePath,
      stateRootDir: this.stateRootDir,
      httpPort: parsedPort,
      startedAtMs: Date.parse(conn.health.startedAt) || Date.now(),
      supersededAtMs: null,
      stoppingAtMs: null
    }
    this.descriptor = desc

    await this.rawInvoke("mergeAdoptedOutboxes", {}).catch(() => undefined)

    // Replay unacknowledged events before subscribing to live SSE stream
    const unacked = await this.rawInvoke<{ readonly events: ReadonlyArray<RunnerOutboxEvent> }>(
      "getUnackedEvents",
      {}
    ).catch(() => ({ events: [] as ReadonlyArray<RunnerOutboxEvent> }))
    for (const ev of unacked.events) {
      this.deliverEvent(ev)
    }

    this.eventStreamFiber = await syncPersistenceRuntime.runPromise(
      Effect.forkIn(
        conn.client
          .subscribeEvents({ types: ["session.log"] })
          .pipe(
            Stream.runForEach((ev) =>
              Effect.sync(() => {
                const runnerEv = (ev.data as { runnerEvent?: RunnerOutboxEvent } | undefined)
                  ?.runnerEvent
                if (runnerEv) {
                  this.deliverEvent(runnerEv)
                }
              })
            ),
            Effect.ignore
          ),
        scope
      )
    )

    return desc
  }

  private deliverEvent(ev: RunnerOutboxEvent): void {
    if (this.seenSeqs.has(ev.seq)) return
    this.seenSeqs.add(ev.seq)
    this.opts.onEvent?.(ev)
    if (this.opts.autoAckEvents !== false) {
      void this.rawInvoke("ackEvents", { seq: ev.seq }).catch(() => undefined)
    }
  }

  private async rawInvoke<T = unknown>(
    cmd: string,
    args: Readonly<Record<string, unknown>> = {}
  ): Promise<T> {
    const conn = this.connection
    if (!conn) throw new Error("Psionic service.json runner is not connected")
    const resp = await fetch(`${conn.url}/v1/runner/invoke`, {
      method: "POST",
      headers: {
        ...(conn.token ? { authorization: `Bearer ${conn.token}` } : {}),
        "content-type": "application/json"
      },
      body: JSON.stringify({ cmd, args }),
      signal: AbortSignal.timeout(10_000)
    })
    if (!resp.ok) {
      const txt = await resp.text().catch(() => "")
      throw new Error(txt || `Runner HTTP ${resp.status}`)
    }
    const data = (await resp.json()) as { readonly ok: boolean; readonly result: T }
    return data.result
  }

  async invoke<T = unknown>(
    cmd: string,
    args: Readonly<Record<string, unknown>> = {}
  ): Promise<T> {
    await this.ensureConnected()
    return this.rawInvoke<T>(cmd, args)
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
    const conn = this.connection
    const reg = readServiceRegistrationSync(this.serviceFilePath)
    const fiber = this.eventStreamFiber
    this.eventStreamFiber = null
    if (fiber) {
      await syncPersistenceRuntime.runPromise(Fiber.interrupt(fiber).pipe(Effect.ignore))
    }
    const targetUrl = conn?.url ?? reg?.url
    const targetToken = conn?.token ?? reg?.token
    if (targetUrl && opts.scope === "quit") {
      await fetch(`${targetUrl}/v1/runner/shutdown`, {
        method: "POST",
        headers: {
          ...(targetToken ? { authorization: `Bearer ${targetToken}` } : {}),
          "content-type": "application/json"
        },
        body: JSON.stringify({ scope: "quit" }),
        signal: AbortSignal.timeout(3_000)
      }).catch(() => {
        if (reg && defaultIsProcessAlive(reg.pid)) {
          try {
            process.kill(reg.pid, "SIGTERM")
          } catch {
            // Ignore
          }
        }
      })
    }
    this.connection = null
    this.descriptor = null
    const scope = this.clientScope
    this.clientScope = null
    if (scope) {
      await syncPersistenceRuntime.runPromise(Scope.close(scope, Exit.void).pipe(Effect.ignore))
    }
  }
}
