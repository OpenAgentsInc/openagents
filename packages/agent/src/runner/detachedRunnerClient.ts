/**
 * `DetachedAgentRunnerClient` — Compatibility client delegating to `PsionicClient` &
 * `ServerConnection.resolve` over `<stateRootDir>/service.json` (`Wave 4B` / `#14810`).
 *
 * Zero `openagents-runner-daemon.cjs` spawning and zero Unix domain sockets.
 */
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type { ServerHealthInfo } from "../protocol/session.ts"
import { readServiceRegistrationSync } from "../server/serverProcess.ts"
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
    try {
      const st = fs.statSync(candidate)
      if (st.isFile() && st.size > 0) return candidate
    } catch {
      // ignore missing candidate
    }
  }
  return process.execPath
}

interface ActiveRunnerEndpoint {
  readonly url: string
  readonly token?: string | undefined
  readonly health: ServerHealthInfo
}

async function probeDaemonHealth(
  url: string,
  token: string | undefined,
  directory: string
): Promise<ServerHealthInfo | null> {
  try {
    const resp = await fetch(`${url.replace(/\/+$/, "")}/api/health`, {
      method: "GET",
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        "x-psionic-directory": directory
      },
      signal: AbortSignal.timeout(1_500)
    })
    if (!resp.ok) return null
    return (await resp.json()) as ServerHealthInfo
  } catch {
    return null
  }
}

async function sleepUnrefMs(ms: number): Promise<void> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

export class DetachedAgentRunnerClient {
  private readonly opts: DetachedAgentRunnerClientOptions
  private readonly stateRootDir: string
  private readonly serviceFilePath: string
  private connecting: Promise<RunnerDescriptor> | null = null
  private connection: ActiveRunnerEndpoint | null = null
  private descriptor: RunnerDescriptor | null = null
  private eventStreamAbort: AbortController | null = null
  private eventStreamPromise: Promise<void> | null = null
  private readonly seenSeqs = new Set<number>()

  constructor(opts: DetachedAgentRunnerClientOptions) {
    this.opts = opts
    this.stateRootDir = path.resolve(
      opts.stateRootDir ?? path.join(os.homedir(), ".openagents", "runner")
    )
    fs.mkdirSync(this.stateRootDir, { recursive: true, mode: 0o700 })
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

  private async resolveOrSpawnDaemon(): Promise<ActiveRunnerEndpoint> {
    const existingReg = readServiceRegistrationSync(this.serviceFilePath)
    if (existingReg) {
      const probed = await probeDaemonHealth(existingReg.url, existingReg.token, this.stateRootDir)
      if (probed) {
        if (probed.version === this.opts.version) {
          return {
            url: existingReg.url,
            token: existingReg.token,
            health: probed
          }
        }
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
        await fetch(`${existingReg.url}/api/shutdown`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${existingReg.token}`,
            "content-type": "application/json"
          },
          body: "{}",
          signal: AbortSignal.timeout(1_500)
        }).catch(() => undefined)
      }
    }

    const child = spawn(
      resolveRunnerNodeExecutable(),
      [HOST_ENTRY_PATH, this.stateRootDir, this.opts.version],
      {
        cwd: this.stateRootDir,
        detached: true,
        stdio: "ignore",
        env: {
          ...process.env,
          SSH_CONNECTION: "1",
          PSIONIC_SERVICE_FILE: this.serviceFilePath
        }
      }
    )
    child.unref()

    const deadline = Date.now() + 5_000
    while (Date.now() < deadline) {
      const reg = readServiceRegistrationSync(this.serviceFilePath)
      if (reg && reg.version === this.opts.version) {
        const health = await probeDaemonHealth(reg.url, reg.token, this.stateRootDir)
        if (health) {
          return {
            url: reg.url,
            token: reg.token,
            health
          }
        }
      }
      await sleepUnrefMs(40)
    }

    throw new Error(
      `Timed out waiting for detached Psionic daemon to register ${this.serviceFilePath}`
    )
  }

  private startEventStreamLoop(conn: ActiveRunnerEndpoint): void {
    this.eventStreamAbort?.abort()
    const abortCtrl = new AbortController()
    this.eventStreamAbort = abortCtrl
    this.eventStreamPromise = (async () => {
      try {
        const resp = await fetch(`${conn.url.replace(/\/+$/, "")}/api/event?types=session.log`, {
          method: "GET",
          headers: {
            ...(conn.token ? { authorization: `Bearer ${conn.token}` } : {}),
            accept: "text/event-stream",
            "x-psionic-directory": this.stateRootDir
          },
          signal: abortCtrl.signal
        })
        if (!resp.ok || !resp.body) return
        const reader = resp.body.getReader()
        const decoder = new TextDecoder()
        let sseBuf = ""
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            sseBuf += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n")
            for (;;) {
              const sep = sseBuf.indexOf("\n\n")
              if (sep === -1) break
              const rawFrame = sseBuf.slice(0, sep)
              sseBuf = sseBuf.slice(sep + 2)
              const dataLines: Array<string> = []
              for (const line of rawFrame.split("\n")) {
                if (line.startsWith("data:")) {
                  dataLines.push(line.slice(5).trimStart())
                }
              }
              if (dataLines.length === 0) continue
              try {
                const parsed = JSON.parse(dataLines.join("\n")) as {
                  readonly type?: string
                  readonly data?: { readonly runnerEvent?: RunnerOutboxEvent }
                }
                if (parsed.type === "session.log" && parsed.data?.runnerEvent) {
                  this.deliverEvent(parsed.data.runnerEvent)
                }
              } catch {
                // Ignore non-JSON or heartbeat frames
              }
            }
          }
        } finally {
          await reader.cancel().catch(() => undefined)
        }
      } catch {
        // Expected on stop() abort or daemon exit
      }
    })()
  }

  private async connectOverServiceJson(): Promise<RunnerDescriptor> {
    const conn = await this.resolveOrSpawnDaemon()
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

    this.startEventStreamLoop(conn)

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

  async invoke<T = unknown>(cmd: string, args: Readonly<Record<string, unknown>> = {}): Promise<T> {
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
    const abortCtrl = this.eventStreamAbort
    const streamDone = this.eventStreamPromise
    this.eventStreamAbort = null
    this.eventStreamPromise = null
    abortCtrl?.abort()
    if (streamDone) {
      await streamDone.catch(() => undefined)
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
  }
}
