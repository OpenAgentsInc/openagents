/**
 * Layer 8 — Thin-Client RPC & SSE Attacher (`PsionicDaemonClient`) + CLI subcommand helpers.
 */
import http from "node:http"
import type { ToolApprovalDecision } from "../chat/permissions.ts"
import { assertLocalPsionicEndpointUrl } from "../runtime/localInferenceGuard.ts"
import {
  PsionicDaemonServer,
  readDaemonStateFile,
  resolveDefaultDaemonDir
} from "./server.ts"
import type {
  CreateManagedSessionInput,
  DaemonHealthResponse,
  DaemonLogsResponse,
  DaemonSessionEvent,
  ManagedSessionInfo,
  RemoveSessionResponse,
  RespondApprovalResponse,
  SendDaemonPromptInput,
  SendDaemonPromptResponse
} from "./types.ts"

export interface PsionicDaemonClientOptions {
  readonly url: string
  readonly token: string
}

export interface AttachStreamHandle extends AsyncIterable<DaemonSessionEvent> {
  readonly disconnect: () => void
  readonly closed: Promise<void>
}

export class DaemonClientError extends Error {
  readonly statusCode: number

  constructor(message: string, statusCode: number) {
    super(message)
    this.name = "DaemonClientError"
    this.statusCode = statusCode
  }
}

export class PsionicDaemonClient {
  readonly url: string
  private readonly baseUrl: URL
  private readonly token: string

  constructor(options: PsionicDaemonClientOptions) {
    this.url = assertLocalPsionicEndpointUrl(options.url.replace(/\/+$/, ""), {
      context: "PsionicDaemonClient",
      enforceLocalOnly: true
    })
    this.baseUrl = new URL(this.url)
    this.token = options.token
  }

  static fromStateFile(daemonDir: string = resolveDefaultDaemonDir()): PsionicDaemonClient | undefined {
    const state = readDaemonStateFile(daemonDir)
    if (!state) return undefined
    return new PsionicDaemonClient({ url: state.url, token: state.token })
  }

  private async requestJson<T>(
    method: string,
    pathname: string,
    body?: unknown
  ): Promise<T> {
    const payload = body !== undefined ? JSON.stringify(body) : undefined
    const port = this.baseUrl.port
      ? Number.parseInt(this.baseUrl.port, 10)
      : 80

    return new Promise<T>((resolve, reject) => {
      const headers: http.OutgoingHttpHeaders = {
        authorization: `Bearer ${this.token}`,
        accept: "application/json"
      }
      if (payload !== undefined) {
        headers["content-type"] = "application/json; charset=utf-8"
        headers["content-length"] = Buffer.byteLength(payload, "utf8")
      }

      const req = http.request(
        {
          hostname: this.baseUrl.hostname,
          port,
          method,
          path: pathname,
          headers
        },
        (res) => {
          const chunks: Array<Buffer> = []
          res.on("data", (chunk: Buffer | string) => {
            chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk)
          })
          res.on("end", () => {
            const rawText = Buffer.concat(chunks).toString("utf8")
            const status = res.statusCode ?? 500
            let parsed: unknown
            try {
              parsed = rawText.length > 0 ? JSON.parse(rawText) : {}
            } catch {
              parsed = { error: rawText }
            }
            if (status < 200 || status >= 300) {
              const errMsg =
                typeof parsed === "object" &&
                parsed !== null &&
                "error" in parsed &&
                typeof (parsed as { readonly error?: unknown }).error === "string"
                  ? (parsed as { readonly error: string }).error
                  : `Daemon RPC ${method} ${pathname} failed with HTTP ${status}`
              reject(new DaemonClientError(errMsg, status))
              return
            }
            resolve(parsed as T)
          })
          res.on("error", reject)
        }
      )

      req.on("error", reject)
      if (payload !== undefined) {
        req.write(payload)
      }
      req.end()
    })
  }

  health(): Promise<DaemonHealthResponse> {
    return this.requestJson<DaemonHealthResponse>("GET", "/health")
  }

  createSession(input: CreateManagedSessionInput = {}): Promise<ManagedSessionInfo> {
    return this.requestJson<ManagedSessionInfo>("POST", "/v1/sessions", input)
  }

  async listSessions(): Promise<ReadonlyArray<ManagedSessionInfo>> {
    const res = await this.requestJson<{ readonly sessions: ReadonlyArray<ManagedSessionInfo> }>(
      "GET",
      "/v1/sessions"
    )
    return res.sessions
  }

  getSession(sessionId: string): Promise<ManagedSessionInfo> {
    return this.requestJson<ManagedSessionInfo>(
      "GET",
      `/v1/sessions/${encodeURIComponent(sessionId)}`
    )
  }

  sendPrompt(
    sessionId: string,
    input: SendDaemonPromptInput
  ): Promise<SendDaemonPromptResponse> {
    return this.requestJson<SendDaemonPromptResponse>(
      "POST",
      `/v1/sessions/${encodeURIComponent(sessionId)}/prompt`,
      input
    )
  }

  respondApproval(
    sessionId: string,
    approvalId: string,
    decision: ToolApprovalDecision,
    source?: string
  ): Promise<RespondApprovalResponse> {
    return this.requestJson<RespondApprovalResponse>(
      "POST",
      `/v1/sessions/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(approvalId)}`,
      { decision, ...(source ? { source } : {}) }
    )
  }

  logs(
    sessionId: string,
    options: { readonly sinceSeq?: number | undefined; readonly limit?: number | undefined } = {}
  ): Promise<DaemonLogsResponse> {
    const params = new URLSearchParams()
    if (options.sinceSeq !== undefined) params.set("sinceSeq", String(options.sinceSeq))
    if (options.limit !== undefined) params.set("limit", String(options.limit))
    const query = params.toString()
    return this.requestJson<DaemonLogsResponse>(
      "GET",
      `/v1/sessions/${encodeURIComponent(sessionId)}/logs${query ? `?${query}` : ""}`
    )
  }

  stop(sessionId: string): Promise<ManagedSessionInfo> {
    return this.requestJson<ManagedSessionInfo>(
      "POST",
      `/v1/sessions/${encodeURIComponent(sessionId)}/stop`
    )
  }

  respawn(sessionId: string): Promise<ManagedSessionInfo> {
    return this.requestJson<ManagedSessionInfo>(
      "POST",
      `/v1/sessions/${encodeURIComponent(sessionId)}/respawn`
    )
  }

  remove(sessionId: string): Promise<RemoveSessionResponse> {
    return this.requestJson<RemoveSessionResponse>(
      "DELETE",
      `/v1/sessions/${encodeURIComponent(sessionId)}`
    )
  }

  shutdown(): Promise<{ readonly ok: true; readonly shuttingDown: true }> {
    return this.requestJson<{ readonly ok: true; readonly shuttingDown: true }>(
      "POST",
      "/v1/daemon/shutdown"
    )
  }

  /**
   * Attach to a managed session's live SSE event stream, seamlessly replaying buffered
   * events with `seq > sinceSeq` before continuing with live events.
   */
  attach(
    sessionId: string,
    options: { readonly sinceSeq?: number | undefined; readonly signal?: AbortSignal | undefined } = {}
  ): AttachStreamHandle {
    const sinceSeq = Math.max(0, options.sinceSeq ?? 0)
    const port = this.baseUrl.port ? Number.parseInt(this.baseUrl.port, 10) : 80
    const pathName = `/v1/sessions/${encodeURIComponent(sessionId)}/attach?sinceSeq=${sinceSeq}`

    const queue: Array<DaemonSessionEvent> = []
    const waiters: Array<(result: IteratorResult<DaemonSessionEvent>) => void> = []
    let ended = false
    let streamError: Error | undefined
    let req: http.ClientRequest | undefined
    let responseRef: http.IncomingMessage | undefined
    let resolveClosed!: () => void
    const closed = new Promise<void>((resolve) => {
      resolveClosed = resolve
    })

    const pushEvent = (event: DaemonSessionEvent): void => {
      if (ended) return
      const waiter = waiters.shift()
      if (waiter) {
        waiter({ value: event, done: false })
      } else {
        queue.push(event)
      }
    }

    const finish = (err?: Error): void => {
      if (ended) return
      ended = true
      if (err) streamError = err
      while (waiters.length > 0) {
        const waiter = waiters.shift()
        waiter?.({ value: undefined, done: true })
      }
      resolveClosed()
    }

    const disconnect = (): void => {
      if (!ended) {
        finish()
      }
      responseRef?.destroy()
      req?.destroy()
    }

    if (options.signal?.aborted) {
      finish()
    } else {
      options.signal?.addEventListener("abort", disconnect, { once: true })

      req = http.request(
        {
          hostname: this.baseUrl.hostname,
          port,
          method: "GET",
          path: pathName,
          headers: {
            authorization: `Bearer ${this.token}`,
            accept: "text/event-stream",
            "last-event-id": String(sinceSeq)
          }
        },
        (res) => {
          responseRef = res
          const status = res.statusCode ?? 500
          if (status !== 200) {
            const errChunks: Array<Buffer> = []
            res.on("data", (c: Buffer | string) => {
              errChunks.push(typeof c === "string" ? Buffer.from(c, "utf8") : c)
            })
            res.on("end", () => {
              const detail = Buffer.concat(errChunks).toString("utf8")
              finish(new DaemonClientError(`Attach failed (${status}): ${detail}`, status))
            })
            return
          }

          res.setEncoding("utf8")
          let buffer = ""
          res.on("data", (chunk: string) => {
            if (ended) return
            buffer += chunk
            for (;;) {
              const splitIdx = buffer.indexOf("\n\n")
              if (splitIdx === -1) break
              const rawFrame = buffer.slice(0, splitIdx)
              buffer = buffer.slice(splitIdx + 2)

              const dataLines: Array<string> = []
              for (const line of rawFrame.split(/\r?\n/)) {
                if (line.startsWith("data:")) {
                  dataLines.push(line.slice(5).trimStart())
                }
              }
              if (dataLines.length === 0) continue
              try {
                const parsed = JSON.parse(dataLines.join("\n")) as DaemonSessionEvent
                if (typeof parsed.seq === "number" && typeof parsed.type === "string") {
                  pushEvent(parsed)
                }
              } catch {
                // ignore malformed SSE data frame
              }
            }
          })

          res.on("end", () => finish())
          res.on("close", () => finish())
          res.on("error", (err) => {
            if (!ended) finish(err)
          })
        }
      )

      req.on("error", (err) => {
        if (!ended) finish(err)
      })
      req.end()
    }

    const iterator: AsyncIterator<DaemonSessionEvent> = {
      next: async (): Promise<IteratorResult<DaemonSessionEvent>> => {
        if (queue.length > 0) {
          const item = queue.shift()!
          return { value: item, done: false }
        }
        if (ended) {
          if (streamError) {
            const err = streamError
            streamError = undefined
            throw err
          }
          return { value: undefined, done: true }
        }
        return new Promise<IteratorResult<DaemonSessionEvent>>((resolve) => {
          waiters.push(resolve)
        })
      },
      return: async (): Promise<IteratorResult<DaemonSessionEvent>> => {
        disconnect()
        return { value: undefined, done: true }
      }
    }

    return {
      disconnect,
      closed,
      [Symbol.asyncIterator]: () => iterator
    }
  }
}

export async function runDaemonCliCommand(options: {
  readonly action: "start" | "status" | "stop" | "ps" | "attach" | "logs" | "stop-session" | "respawn" | "rm"
  readonly sessionId?: string | undefined
  readonly daemonDir?: string | undefined
  readonly port?: number | undefined
  readonly sinceSeq?: number | undefined
  readonly limit?: number | undefined
  readonly json?: boolean | undefined
}): Promise<number> {
  const daemonDir = options.daemonDir ?? resolveDefaultDaemonDir()

  if (options.action === "start") {
    const existing = PsionicDaemonClient.fromStateFile(daemonDir)
    if (existing) {
      try {
        const health = await existing.health()
        if (options.json) {
          process.stdout.write(`${JSON.stringify({ alreadyRunning: true, url: existing.url, health })}\n`)
        } else {
          process.stdout.write(
            `Psionic Code daemon is already running at ${existing.url} (pid ${health.pid}, ${health.sessionCount} session(s)).\n`
          )
        }
        return 0
      } catch {
        // stale state file; proceed to start fresh daemon
      }
    }

    const server = new PsionicDaemonServer({
      daemonDir,
      port: options.port ?? 0
    })
    const state = await server.start()
    if (options.json) {
      process.stdout.write(`${JSON.stringify({ started: true, url: state.url, pid: state.pid, stateFile: server.statePath })}\n`)
    } else {
      process.stdout.write(
        `Psionic Code daemon listening on ${state.url} (pid ${state.pid}, state: ${server.statePath}).\n`
      )
    }

    await new Promise<void>((resolve) => {
      const onSig = (): void => {
        void server.stop().finally(resolve)
      }
      process.once("SIGINT", onSig)
      process.once("SIGTERM", onSig)
    })
    return 0
  }

  const client = PsionicDaemonClient.fromStateFile(daemonDir)
  if (!client) {
    process.stderr.write(`No running Psionic Code daemon found (state dir: ${daemonDir}). Start with: psionic-code daemon start\n`)
    return 1
  }

  try {
    if (options.action === "status") {
      const health = await client.health()
      if (options.json) {
        process.stdout.write(`${JSON.stringify({ url: client.url, health })}\n`)
      } else {
        process.stdout.write(
          `Daemon running at ${client.url} (pid ${health.pid}, uptime ${Math.round(health.uptimeMs / 1000)}s, sessions=${health.sessionCount}, running=${health.runningSessionCount}).\n`
        )
      }
      return 0
    }

    if (options.action === "stop") {
      await client.shutdown()
      if (options.json) {
        process.stdout.write(`${JSON.stringify({ stopped: true, url: client.url })}\n`)
      } else {
        process.stdout.write(`Stopped Psionic Code daemon at ${client.url}.\n`)
      }
      return 0
    }

    if (options.action === "ps") {
      const sessions = await client.listSessions()
      if (options.json) {
        process.stdout.write(`${JSON.stringify({ sessions })}\n`)
      } else if (sessions.length === 0) {
        process.stdout.write("No managed sessions on daemon.\n")
      } else {
        for (const s of sessions) {
          process.stdout.write(
            `${s.id}\t${s.status}\t${s.model}\tturns=${s.turns}\tseq=${s.latestSeq}\t${s.cwd}\n`
          )
        }
      }
      return 0
    }

    const sid = options.sessionId?.trim()
    if (!sid) {
      process.stderr.write(`Missing session ID for '${options.action}'.\n`)
      return 2
    }

    if (options.action === "logs") {
      const res = await client.logs(sid, {
        sinceSeq: options.sinceSeq,
        limit: options.limit
      })
      if (options.json) {
        process.stdout.write(`${JSON.stringify(res)}\n`)
      } else {
        for (const ev of res.events) {
          process.stdout.write(`[#${ev.seq}] ${ev.type} ${JSON.stringify(ev.event ?? ev.prompt ?? ev.error ?? "")}\n`)
        }
      }
      return 0
    }

    if (options.action === "attach") {
      const stream = client.attach(sid, { sinceSeq: options.sinceSeq ?? 0 })
      const onSig = (): void => stream.disconnect()
      process.once("SIGINT", onSig)
      process.once("SIGTERM", onSig)
      try {
        for await (const ev of stream) {
          if (options.json) {
            process.stdout.write(`${JSON.stringify(ev)}\n`)
          } else if (ev.type === "turn_event" && ev.event?._tag === "Delta") {
            process.stdout.write(ev.event.text)
          } else {
            process.stdout.write(`[#${ev.seq}] ${ev.type}\n`)
          }
        }
      } finally {
        process.off("SIGINT", onSig)
        process.off("SIGTERM", onSig)
      }
      return 0
    }

    if (options.action === "stop-session") {
      const info = await client.stop(sid)
      process.stdout.write(
        options.json ? `${JSON.stringify(info)}\n` : `Stopped session ${info.id} (status=${info.status}).\n`
      )
      return 0
    }

    if (options.action === "respawn") {
      const info = await client.respawn(sid)
      process.stdout.write(
        options.json
          ? `${JSON.stringify(info)}\n`
          : `Respawned session ${info.id} (respawnCount=${info.respawnCount}).\n`
      )
      return 0
    }

    if (options.action === "rm") {
      const removed = await client.remove(sid)
      process.stdout.write(
        options.json ? `${JSON.stringify(removed)}\n` : `Removed session ${removed.sessionId}.\n`
      )
      return 0
    }

    return 2
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    return 1
  }
}
