import { randomUUID } from "node:crypto"
import { Effect, Queue, Redacted, Stream } from "effect"
import { sanitizeProviderShortText } from "@openagentsinc/shared/provider-security.ts"
import {
  asJsonRecord,
  extractPullRequestLinksFromUnknown,
  makePullRequestArtifactEvent,
  RemoteRuntimeError,
  sanitizeCloudEventInputForStorage,
  validateRemoteRuntimeUrl,
  type ExtractedPullRequestLink,
  type RemoteEventSink,
  type ResolvedRemoteCredentials
} from "./common.ts"

/**
 * OpenClaw WebSocket Gateway RPC Adapter (#46 / ACP-5).
 *
 * Connects directly from the control plane to a user's `openclaw gateway`
 * WebSocket RPC endpoint over `wss://` (HTTPS / Tailscale) — OR tunneled via
 * `DesktopHostHub` for desktop-scoped loopback gateways:
 * - Handshake (`connect` -> `hello` with bearer token / device key, never logged)
 * - Agent brain & session key discovery (`agents.list`, `sessions.list`, `sessions.history`)
 * - Bidirectional streaming (`chat.send`, `chat.steer`, `chat.event`, and channel
 *   mirrors from Slack / Telegram / WhatsApp / Discord)
 * - Blocking tool/device approval round-trip (`approval.requested` -> canonical
 *   `approval` permit event + Mobile Push -> `approval.respond`)
 */

export interface OpenClawWebSocketLike {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: "open", listener: () => void): void
  addEventListener(type: "message", listener: (ev: { readonly data: unknown }) => void): void
  addEventListener(type: "error", listener: (ev: unknown) => void): void
  addEventListener(type: "close", listener: (ev: { readonly code?: number; readonly reason?: string }) => void): void
  removeEventListener?(type: string, listener: (...args: Array<any>) => void): void
}

export type OpenClawWebSocketFactory = (
  url: string,
  opts?: { readonly headers?: Readonly<Record<string, string>> | undefined }
) => OpenClawWebSocketLike

export const defaultOpenClawWebSocketFactory: OpenClawWebSocketFactory = (url) => {
  const WsCtor = globalThis.WebSocket as unknown as (new (u: string) => OpenClawWebSocketLike) | undefined
  if (!WsCtor) {
    throw new RemoteRuntimeError(
      "WebSocket global is unavailable in this runtime.",
      500,
      "connection_failed"
    )
  }
  return new WsCtor(url)
}

export interface OpenClawHandshakeInfo {
  readonly serverVersion: string
  readonly sessionId?: string | undefined
  readonly protocolVersion: number
  readonly capabilities: ReadonlyArray<string>
  readonly agentIds: ReadonlyArray<string>
}

export interface OpenClawAgentInfo {
  readonly agentId: string
  readonly name: string
  readonly model?: string | undefined
  readonly description?: string | undefined
  readonly channels: ReadonlyArray<string>
}

export interface OpenClawSessionInfo {
  readonly sessionKey: string
  readonly title: string
  readonly agentId?: string | undefined
  readonly channel?: string | undefined
  readonly status?: string | undefined
  readonly updatedAtMs: number
}

export interface OpenClawHistoryMessage {
  readonly id: string
  readonly role: "user" | "assistant" | "system"
  readonly text: string
  readonly channel?: string | undefined
  readonly createdAtMs: number
}

export interface OpenClawPendingApproval {
  readonly approvalId: string
  readonly ticket: number
  readonly sessionKey: string
  readonly title: string
  readonly command: string
  readonly toolName: string
  readonly options: ReadonlyArray<string>
  readonly createdAtMs: number
}

export interface OpenClawApprovalAck {
  readonly ok: boolean
  readonly approvalId: string
  readonly decision: string
}

export interface OpenClawTurnResult {
  readonly sessionKey: string
  readonly text: string
  readonly status: "completed" | "failed" | "cancelled"
  readonly pullRequests: ReadonlyArray<ExtractedPullRequestLink>
  readonly pendingApprovals: ReadonlyArray<OpenClawPendingApproval>
  readonly eventsEmitted: number
}

export interface OpenClawGatewayConfig {
  readonly baseUrl: string
  readonly credentials?: ResolvedRemoteCredentials | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly webSocketFactory?: OpenClawWebSocketFactory | undefined
  readonly timeoutMs?: number | undefined
  readonly allowLoopbackForTest?: boolean | undefined
  readonly allowDesktopBridgeLoopbackTunnel?: boolean | undefined
}

const DEFAULT_WS_TIMEOUT_MS = 30_000
const WS_OPEN = 1

export interface OpenClawGatewayClientApi {
  readonly connect: () => Effect.Effect<OpenClawHandshakeInfo, RemoteRuntimeError>
  readonly listAgents: () => Effect.Effect<ReadonlyArray<OpenClawAgentInfo>, RemoteRuntimeError>
  readonly listSessions: () => Effect.Effect<ReadonlyArray<OpenClawSessionInfo>, RemoteRuntimeError>
  readonly getSessionHistory: (
    sessionKey: string
  ) => Effect.Effect<ReadonlyArray<OpenClawHistoryMessage>, RemoteRuntimeError>
  readonly sendTurn: (input: {
    readonly sessionKey: string
    readonly message: string
    readonly agentId?: string | undefined
    readonly turnId?: string | undefined
    readonly threadTitle?: string | undefined
    readonly sink: RemoteEventSink
    readonly onApprovalRequested?: (approval: OpenClawPendingApproval) => void
    readonly signal?: AbortSignal | undefined
  }) => Effect.Effect<OpenClawTurnResult, RemoteRuntimeError>
  readonly steerTurn: (input: {
    readonly sessionKey: string
    readonly message: string
  }) => Effect.Effect<{ readonly ok: boolean }, RemoteRuntimeError>
  readonly respondApproval: (input: {
    readonly approvalId: string
    readonly ticket?: number | undefined
    readonly approved: boolean
    readonly option?: string | undefined
    readonly reason?: string | undefined
    readonly sink?: RemoteEventSink | undefined
  }) => Effect.Effect<OpenClawApprovalAck, RemoteRuntimeError>
  readonly close: () => Effect.Effect<void>
}

const normalizeWsMessageText = (raw: unknown): string => {
  if (typeof raw === "string") return raw
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString("utf8")
  if (ArrayBuffer.isView(raw)) {
    return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString("utf8")
  }
  return String(raw ?? "")
}

export const makeOpenClawGatewayClient = (
  config: OpenClawGatewayConfig
): OpenClawGatewayClientApi => {
  const wsFactory = config.webSocketFactory ?? defaultOpenClawWebSocketFactory
  const timeoutMs = config.timeoutMs ?? DEFAULT_WS_TIMEOUT_MS

  let socket: OpenClawWebSocketLike | null = null
  let handshakeInfo: OpenClawHandshakeInfo | null = null
  let nextTicket = 100
  const pendingRpc = new Map<
    string,
    {
      readonly resolve: (value: unknown) => void
      readonly reject: (err: RemoteRuntimeError) => void
      readonly timer: ReturnType<typeof setTimeout>
    }
  >()
  const eventListeners = new Set<(eventName: string, payload: Record<string, unknown>) => void>()

  const rejectAllPending = (reason: string) => {
    for (const [id, entry] of pendingRpc) {
      clearTimeout(entry.timer)
      pendingRpc.delete(id)
      entry.reject(new RemoteRuntimeError(reason, 502, "connection_failed"))
    }
  }

  const dispatchInboundFrame = (rawText: string) => {
    let parsed: Record<string, unknown> | null = null
    try {
      parsed = asJsonRecord(JSON.parse(rawText))
    } catch {
      return
    }
    if (!parsed) return

    const id = typeof parsed["id"] === "string" || typeof parsed["id"] === "number"
      ? String(parsed["id"])
      : undefined
    const frameType = typeof parsed["type"] === "string" ? parsed["type"].trim() : ""

    // Handle RPC response frames (`{ type: "res", id, ok, payload, error }` OR JSON-RPC `{ id, result, error }`)
    if (
      id !== undefined &&
      pendingRpc.has(id) &&
      (frameType === "res" ||
        frameType === "hello" ||
        frameType === "hello-ok" ||
        "result" in parsed ||
        "payload" in parsed ||
        "error" in parsed)
    ) {
      const pending = pendingRpc.get(id)!
      pendingRpc.delete(id)
      clearTimeout(pending.timer)
      if (parsed["ok"] === false || parsed["error"] !== undefined) {
        const errRec = asJsonRecord(parsed["error"])
        const errMsg =
          typeof parsed["error"] === "string"
            ? parsed["error"]
            : typeof errRec?.["message"] === "string"
              ? errRec["message"]
              : "OpenClaw gateway RPC error."
        const codeNum = typeof errRec?.["code"] === "number" ? errRec["code"] : 502
        const isAuth =
          codeNum === 401 ||
          codeNum === 403 ||
          /unauth|forbidden|invalid token|invalid device/i.test(errMsg)
        pending.reject(
          new RemoteRuntimeError(errMsg, isAuth ? 401 : 502, isAuth ? "auth_required" : "upstream_error")
        )
        return
      }
      pending.resolve(parsed["result"] ?? parsed["payload"] ?? parsed)
      return
    }

    // Handle server-pushed event frames (`{ type: "event", event, payload }` OR JSON-RPC notification `{ method, params }`)
    const eventName =
      typeof parsed["event"] === "string"
        ? parsed["event"].trim()
        : typeof parsed["method"] === "string"
          ? parsed["method"].trim()
          : frameType && frameType !== "res"
            ? frameType
            : ""
    if (eventName.length > 0) {
      const payload =
        asJsonRecord(parsed["payload"]) ?? asJsonRecord(parsed["params"]) ?? parsed
      for (const listener of eventListeners) {
        listener(eventName, payload)
      }
    }
  }

  const sendRpcRaw = <T>(
    ws: OpenClawWebSocketLike,
    method: string,
    params: Record<string, unknown>
  ): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const id = `oc_${randomUUID().slice(0, 12)}`
      const timer = setTimeout(() => {
        pendingRpc.delete(id)
        reject(
          new RemoteRuntimeError(
            `OpenClaw gateway RPC "${method}" timed out after ${timeoutMs}ms.`,
            504,
            "timeout"
          )
        )
      }, timeoutMs)
      pendingRpc.set(id, {
        resolve: (val) => resolve(val as T),
        reject,
        timer
      })
      try {
        ws.send(
          JSON.stringify({
            type: "req",
            jsonrpc: "2.0",
            id,
            method,
            params
          })
        )
      } catch (err) {
        clearTimeout(timer)
        pendingRpc.delete(id)
        reject(
          new RemoteRuntimeError(
            `Failed to send OpenClaw RPC "${method}": ${err instanceof Error ? err.message : String(err)}`,
            502,
            "connection_failed"
          )
        )
      }
    })

  const ensureConnected = (): Effect.Effect<
    { readonly ws: OpenClawWebSocketLike; readonly handshake: OpenClawHandshakeInfo },
    RemoteRuntimeError
  > =>
    Effect.gen(function*() {
      if (socket && socket.readyState === WS_OPEN && handshakeInfo) {
        return { ws: socket, handshake: handshakeInfo }
      }

      const validatedUrl = yield* validateRemoteRuntimeUrl(config.baseUrl, {
        protocolKind: "ws",
        allowLoopbackForTest: config.allowLoopbackForTest,
        allowDesktopBridgeLoopbackTunnel: config.allowDesktopBridgeLoopbackTunnel
      })

      const ws = yield* Effect.tryPromise({
        try: () =>
          new Promise<OpenClawWebSocketLike>((resolve, reject) => {
            const headers: Record<string, string> = {}
            if (config.extraHeaders) {
              for (const [k, v] of Object.entries(config.extraHeaders)) {
                if (v && v !== "[REDACTED]") headers[k] = v
              }
            }
            const bearer = config.credentials?.bearerToken ?? config.credentials?.apiKey
            if (bearer) {
              const raw = Redacted.value(bearer).trim()
              if (raw.length > 0) {
                headers["Authorization"] = raw.toLowerCase().startsWith("bearer ")
                  ? raw
                  : `Bearer ${raw}`
              }
            }

            let opened = false
            const instance = wsFactory(validatedUrl, { headers })
            const timer = setTimeout(() => {
              if (!opened) {
                try {
                  instance.close(1000, "connect_timeout")
                } catch {
                  // ignore
                }
                reject(
                  new RemoteRuntimeError(
                    `OpenClaw gateway connection timed out after ${timeoutMs}ms.`,
                    504,
                    "timeout"
                  )
                )
              }
            }, timeoutMs)

            instance.addEventListener("open", () => {
              opened = true
              clearTimeout(timer)
              resolve(instance)
            })
            instance.addEventListener("message", (ev) => {
              dispatchInboundFrame(normalizeWsMessageText(ev.data))
            })
            instance.addEventListener("error", () => {
              if (!opened) {
                clearTimeout(timer)
                reject(
                  new RemoteRuntimeError(
                    "OpenClaw gateway WebSocket connection error.",
                    502,
                    "connection_failed"
                  )
                )
              }
            })
            instance.addEventListener("close", (ev) => {
              if (socket === instance) {
                socket = null
                handshakeInfo = null
              }
              if (!opened) {
                clearTimeout(timer)
                reject(
                  new RemoteRuntimeError(
                    `OpenClaw gateway closed before handshake (code ${ev.code ?? 1006}).`,
                    502,
                    "connection_failed"
                  )
                )
              } else {
                rejectAllPending(`OpenClaw gateway WebSocket closed (code ${ev.code ?? 1006}).`)
              }
            })
          }),
        catch: (err) =>
          err instanceof RemoteRuntimeError
            ? err
            : new RemoteRuntimeError(
                `OpenClaw gateway connection failed: ${err instanceof Error ? err.message : String(err)}`,
                502,
                "connection_failed"
              )
      })

      socket = ws

      const authPayload: Record<string, string> = {}
      const token = config.credentials?.bearerToken ?? config.credentials?.apiKey
      if (token) {
        const val = Redacted.value(token).trim()
        if (val.length > 0) authPayload["token"] = val
      }
      if (config.credentials?.deviceKey) {
        const dk = Redacted.value(config.credentials.deviceKey).trim()
        if (dk.length > 0) authPayload["deviceKey"] = dk
      }

      const rawHello = yield* Effect.tryPromise({
        try: () =>
          sendRpcRaw<unknown>(ws, "connect", {
            protocolVersion: 1,
            client: {
              id: "openagents-control-plane",
              version: "1.0.0"
            },
            ...(Object.keys(authPayload).length > 0 ? { auth: authPayload } : {})
          }),
        catch: (err) =>
          err instanceof RemoteRuntimeError
            ? err
            : new RemoteRuntimeError(
                `OpenClaw handshake failed: ${err instanceof Error ? err.message : String(err)}`,
                502,
                "protocol_error"
              )
      })

      const helloRec = asJsonRecord(rawHello) ?? {}
      const info: OpenClawHandshakeInfo = {
        serverVersion: String(helloRec["serverVersion"] ?? helloRec["version"] ?? "openclaw"),
        ...(typeof helloRec["sessionId"] === "string" ? { sessionId: helloRec["sessionId"] } : {}),
        protocolVersion:
          typeof helloRec["protocolVersion"] === "number" ? helloRec["protocolVersion"] : 1,
        capabilities: Array.isArray(helloRec["capabilities"])
          ? helloRec["capabilities"].filter((c): c is string => typeof c === "string")
          : [],
        agentIds: Array.isArray(helloRec["agentIds"])
          ? helloRec["agentIds"].filter((c): c is string => typeof c === "string")
          : []
      }
      handshakeInfo = info
      return { ws, handshake: info }
    })

  const rpcCall = <T>(
    method: string,
    params: Record<string, unknown>
  ): Effect.Effect<T, RemoteRuntimeError> =>
    Effect.gen(function*() {
      const { ws } = yield* ensureConnected()
      return yield* Effect.tryPromise({
        try: () => sendRpcRaw<T>(ws, method, params),
        catch: (err) =>
          err instanceof RemoteRuntimeError
            ? err
            : new RemoteRuntimeError(
                `OpenClaw RPC "${method}" failed: ${err instanceof Error ? err.message : String(err)}`,
                502,
                "upstream_error"
              )
      })
    })

  return {
    connect: () => ensureConnected().pipe(Effect.map(({ handshake }) => handshake)),

    listAgents: () =>
      rpcCall<unknown>("agents.list", {}).pipe(
        Effect.map((raw) => {
          const rec = asJsonRecord(raw)
          const list = Array.isArray(raw)
            ? raw
            : Array.isArray(rec?.["agents"])
              ? rec["agents"]
              : []
          const out: Array<OpenClawAgentInfo> = []
          for (const item of list) {
            const a = asJsonRecord(item)
            if (!a) continue
            const agentId = String(a["agentId"] ?? a["id"] ?? "").trim()
            if (!agentId) continue
            const name = sanitizeProviderShortText(String(a["name"] ?? agentId), 120) || agentId
            const model =
              typeof a["model"] === "string" && a["model"].trim().length > 0
                ? a["model"].trim()
                : undefined
            const description =
              typeof a["description"] === "string" && a["description"].trim().length > 0
                ? sanitizeProviderShortText(a["description"], 300)
                : undefined
            const channels = Array.isArray(a["channels"])
              ? a["channels"].filter((c): c is string => typeof c === "string")
              : []
            out.push({
              agentId,
              name,
              ...(model !== undefined ? { model } : {}),
              ...(description !== undefined ? { description } : {}),
              channels
            })
          }
          return out
        })
      ),

    listSessions: () =>
      rpcCall<unknown>("sessions.list", {}).pipe(
        Effect.map((raw) => {
          const rec = asJsonRecord(raw)
          const list = Array.isArray(raw)
            ? raw
            : Array.isArray(rec?.["sessions"])
              ? rec["sessions"]
              : []
          const now = Date.now()
          const out: Array<OpenClawSessionInfo> = []
          for (const item of list) {
            const s = asJsonRecord(item)
            if (!s) continue
            const sessionKey = String(s["sessionKey"] ?? s["key"] ?? s["id"] ?? "").trim()
            if (!sessionKey) continue
            const title =
              sanitizeProviderShortText(String(s["title"] ?? s["label"] ?? sessionKey), 160) ||
              sessionKey
            const agentId =
              typeof s["agentId"] === "string" && s["agentId"].trim().length > 0
                ? s["agentId"].trim()
                : undefined
            const channel =
              typeof s["channel"] === "string" && s["channel"].trim().length > 0
                ? s["channel"].trim().toLowerCase()
                : undefined
            const status =
              typeof s["status"] === "string" && s["status"].trim().length > 0
                ? s["status"].trim()
                : undefined
            const updatedAtMs =
              typeof s["updatedAtMs"] === "number" && Number.isFinite(s["updatedAtMs"])
                ? s["updatedAtMs"]
                : typeof s["updatedAt"] === "string" && Number.isFinite(Date.parse(s["updatedAt"]))
                  ? Date.parse(s["updatedAt"])
                  : now
            out.push({
              sessionKey,
              title,
              ...(agentId !== undefined ? { agentId } : {}),
              ...(channel !== undefined ? { channel } : {}),
              ...(status !== undefined ? { status } : {}),
              updatedAtMs
            })
          }
          return out
        })
      ),

    getSessionHistory: (sessionKey) =>
      rpcCall<unknown>("sessions.history", { sessionKey }).pipe(
        Effect.catch(() => rpcCall<unknown>("chat.history", { sessionKey })),
        Effect.map((raw) => {
          const rec = asJsonRecord(raw)
          const list = Array.isArray(raw)
            ? raw
            : Array.isArray(rec?.["messages"])
              ? rec["messages"]
              : Array.isArray(rec?.["history"])
                ? rec["history"]
                : []
          const now = Date.now()
          const out: Array<OpenClawHistoryMessage> = []
          for (let i = 0; i < list.length; i += 1) {
            const m = asJsonRecord(list[i])
            if (!m) continue
            const text = String(m["text"] ?? m["content"] ?? "").trim()
            if (!text) continue
            const rawRole = String(m["role"] ?? "assistant").trim().toLowerCase()
            const role: "user" | "assistant" | "system" =
              rawRole === "user" ? "user" : rawRole === "system" ? "system" : "assistant"
            const channel =
              typeof m["channel"] === "string" && m["channel"].trim().length > 0
                ? m["channel"].trim().toLowerCase()
                : undefined
            const createdAtMs =
              typeof m["createdAtMs"] === "number" && Number.isFinite(m["createdAtMs"])
                ? m["createdAtMs"]
                : typeof m["timestamp"] === "number" && Number.isFinite(m["timestamp"])
                  ? m["timestamp"]
                  : now + i
            const id =
              typeof m["id"] === "string" && m["id"].trim().length > 0
                ? m["id"].trim()
                : `ocmsg_${i}_${createdAtMs}`
            out.push({
              id,
              role,
              text,
              ...(channel !== undefined ? { channel } : {}),
              createdAtMs
            })
          }
          return out
        })
      ),

    sendTurn: (input) =>
      Effect.gen(function*() {
        const { ws } = yield* ensureConnected()
        const sessionKey = input.sessionKey.trim()
        if (sessionKey.length === 0) {
          return yield* Effect.fail(
            new RemoteRuntimeError("OpenClaw sessionKey is required.", 400, "invalid_input")
          )
        }

        const pendingApprovals: Array<OpenClawPendingApproval> = []
        const pullRequests: Array<ExtractedPullRequestLink> = []
        const seenPrUrls = new Set<string>()
        let accumulatedText = ""
        let terminalStatus: "completed" | "failed" | "cancelled" = "completed"
        let terminalErrorText = ""
        let eventsEmitted = 0
        const defaultSource = "openclaw-gateway"
        const threadTitle = input.threadTitle ?? `OpenClaw ${sessionKey}`

        yield* input.sink.emitEvent(
          sanitizeCloudEventInputForStorage({
            kind: "started",
            text: `OpenClaw session ${sessionKey}`,
            stopReason: "phase:openclaw_streaming"
          }),
          { sourceDevice: defaultSource }
        )
        eventsEmitted += 1

        type StreamItem =
          | {
              readonly _tag: "event"
              readonly eventName: string
              readonly payload: Record<string, unknown>
            }
          | {
              readonly _tag: "error"
              readonly error: RemoteRuntimeError
            }

        const liveStream = Stream.callback<StreamItem>((queue) =>
          Effect.gen(function*() {
            const ctxServices = yield* Effect.context<never>()
            const runFork = Effect.runForkWith(ctxServices)
            yield* Effect.acquireRelease(
              Effect.sync(() => {
                let settled = false
                const finishQueue = (err?: RemoteRuntimeError, finalItem?: StreamItem) => {
                  if (settled) return
                  settled = true
                  clearTimeout(turnTimer)
                  eventListeners.delete(onEvent)
                  if (input.signal) {
                    input.signal.removeEventListener("abort", onAbort)
                  }
                  const offerFinal =
                    finalItem !== undefined
                      ? Queue.offer(queue, finalItem).pipe(Effect.asVoid)
                      : Effect.void
                  const offerErr =
                    err !== undefined
                      ? Queue.offer(queue, { _tag: "error", error: err }).pipe(Effect.asVoid)
                      : Effect.void
                  runFork(
                    offerFinal.pipe(Effect.andThen(offerErr), Effect.andThen(Queue.end(queue)))
                  )
                }

                const onAbort = () => {
                  terminalStatus = "cancelled"
                  finishQueue()
                }

                const turnTimer = setTimeout(() => {
                  finishQueue(
                    new RemoteRuntimeError(
                      `OpenClaw turn stream timed out after ${timeoutMs}ms.`,
                      504,
                      "timeout"
                    )
                  )
                }, timeoutMs)

                const onEvent = (eventName: string, payload: Record<string, unknown>) => {
                  const evSessionKey =
                    typeof payload["sessionKey"] === "string" ? payload["sessionKey"] : ""
                  if (evSessionKey.length > 0 && evSessionKey !== sessionKey) return

                  const item: StreamItem = { _tag: "event", eventName, payload }
                  const evKind = String(payload["kind"] ?? payload["type"] ?? eventName)
                    .trim()
                    .toLowerCase()
                  if (
                    evKind === "done" ||
                    evKind === "completed" ||
                    evKind === "final" ||
                    eventName === "chat.done"
                  ) {
                    const finalText = typeof payload["text"] === "string" ? payload["text"] : ""
                    if (finalText.length > 0 && accumulatedText.length === 0) {
                      accumulatedText = finalText
                    }
                    terminalStatus = "completed"
                    finishQueue(undefined, item)
                  } else if (evKind === "error" || evKind === "failed" || eventName === "chat.error") {
                    terminalStatus = "failed"
                    terminalErrorText = String(
                      payload["error"] ?? payload["message"] ?? "OpenClaw turn failed."
                    )
                    finishQueue(undefined, item)
                  } else if (evKind === "cancelled" || evKind === "aborted") {
                    terminalStatus = "cancelled"
                    finishQueue(undefined, item)
                  } else {
                    runFork(Queue.offer(queue, item))
                  }
                }

                if (input.signal) {
                  if (input.signal.aborted) {
                    terminalStatus = "cancelled"
                    finishQueue()
                    return () => {}
                  }
                  input.signal.addEventListener("abort", onAbort, { once: true })
                }

                eventListeners.add(onEvent)

                sendRpcRaw<unknown>(ws, "chat.send", {
                  sessionKey,
                  message: input.message,
                  ...(input.agentId ? { agentId: input.agentId } : {}),
                  ...(input.turnId ? { idempotencyKey: input.turnId } : {})
                })
                  .then((res) => {
                    const rec = asJsonRecord(res)
                    if (rec && rec["completed"] === true) {
                      const finalItem: StreamItem | undefined =
                        typeof rec["text"] === "string" && rec["text"].length > 0
                          ? {
                              _tag: "event",
                              eventName: "chat.event",
                              payload: { kind: "delta", text: rec["text"] }
                            }
                          : undefined
                      terminalStatus = "completed"
                      finishQueue(undefined, finalItem)
                    }
                  })
                  .catch((err) => {
                    finishQueue(
                      err instanceof RemoteRuntimeError
                        ? err
                        : new RemoteRuntimeError(String(err), 502, "upstream_error")
                    )
                  })

                return () => {
                  if (!settled) {
                    settled = true
                    clearTimeout(turnTimer)
                    eventListeners.delete(onEvent)
                    if (input.signal) {
                      input.signal.removeEventListener("abort", onAbort)
                    }
                  }
                }
              }),
              (cleanup) => Effect.sync(cleanup)
            )
          })
        )

        let streamError: RemoteRuntimeError | null = null

        yield* Stream.runForEach(liveStream, (item) =>
          Effect.gen(function*() {
            if (item._tag === "error") {
              streamError = item.error
              return
            }
            const { eventName, payload } = item
            const kind = String(payload["kind"] ?? payload["type"] ?? eventName)
              .trim()
              .toLowerCase()
            const channel =
              typeof payload["channel"] === "string" && payload["channel"].trim().length > 0
                ? payload["channel"].trim().toLowerCase()
                : undefined
            const sourceDevice = channel ? `openclaw:${channel}` : defaultSource

            const prs = extractPullRequestLinksFromUnknown(payload)
            for (const pr of prs) {
              if (!seenPrUrls.has(pr.url)) {
                seenPrUrls.add(pr.url)
                pullRequests.push(pr)
                yield* input.sink.emitEvent(makePullRequestArtifactEvent(pr), { sourceDevice })
                eventsEmitted += 1
              }
            }

            if (eventName === "approval.requested" || kind === "approval.requested") {
              nextTicket += 1
              const approvalId = String(
                payload["approvalId"] ?? payload["id"] ?? `oc_appr_${nextTicket}`
              ).trim()
              const title = sanitizeProviderShortText(
                String(payload["title"] ?? payload["prompt"] ?? "OpenClaw tool approval required"),
                240
              )
              const command = sanitizeProviderShortText(
                String(payload["command"] ?? payload["toolArgs"] ?? payload["summary"] ?? ""),
                512
              )
              const toolName = sanitizeProviderShortText(
                String(payload["toolName"] ?? payload["tool"] ?? "openclaw_tool"),
                120
              )
              const options = Array.isArray(payload["options"])
                ? payload["options"].filter(
                    (o): o is string => typeof o === "string" && o.trim().length > 0
                  )
                : ["Allow once", "Allow session", "Deny"]
              const appr: OpenClawPendingApproval = {
                approvalId,
                ticket: nextTicket,
                sessionKey,
                title,
                command,
                toolName,
                options,
                createdAtMs: Date.now()
              }
              pendingApprovals.push(appr)
              // Register pending approval and enqueue MobilePush BEFORE publishing the
              // canonical event to SessionEventStore so any live subscriber or UI clicking
              // ApprovalCard immediately finds the registered ticket/approvalId with zero race.
              input.onApprovalRequested?.(appr)
              if (input.sink.notifyPush) {
                yield* input.sink.notifyPush({
                  triggerKind: "approval_pending",
                  threadTitle,
                  detail: appr.command || appr.title,
                  ticket: appr.ticket,
                  discriminator: `openclaw:appr:${appr.approvalId}`
                })
              }
              yield* input.sink.emitEvent(
                sanitizeCloudEventInputForStorage({
                  kind: "approval",
                  approvalStatus: "requested",
                  text: appr.title,
                  toolName: appr.toolName,
                  toolArgs: appr.command,
                  ticket: appr.ticket,
                  question: false,
                  options: appr.options,
                  createdAtMs: appr.createdAtMs
                }),
                { sourceDevice }
              )
              eventsEmitted += 1
              return
            }

            if (kind === "thinking" || kind === "reasoning" || kind === "thinking_delta") {
              const text = String(payload["text"] ?? payload["delta"] ?? "")
              if (text.length > 0) {
                yield* input.sink.emitEvent(
                  sanitizeCloudEventInputForStorage({ kind: "thinking_delta", text }),
                  { sourceDevice }
                )
                eventsEmitted += 1
              }
              return
            }

            if (eventName === "channel.message" || kind === "channel_mirror") {
              const text = String(payload["text"] ?? payload["content"] ?? "")
              const role = String(payload["role"] ?? "user").toLowerCase()
              if (text.length > 0) {
                if (role !== "user") accumulatedText += text
                yield* input.sink.emitEvent(
                  sanitizeCloudEventInputForStorage({
                    kind: role === "user" ? "user_message" : "text_delta",
                    text
                  }),
                  { sourceDevice }
                )
                eventsEmitted += 1
              }
              return
            }

            if (
              kind === "delta" ||
              kind === "text" ||
              kind === "text_delta" ||
              kind === "assistant_message"
            ) {
              const text = String(payload["text"] ?? payload["delta"] ?? "")
              if (text.length > 0) {
                accumulatedText += text
                yield* input.sink.emitEvent(
                  sanitizeCloudEventInputForStorage({ kind: "text_delta", text }),
                  { sourceDevice }
                )
                eventsEmitted += 1
              }
              return
            }

            if (kind === "tool_call" || kind === "tool_start") {
              const toolName = String(payload["toolName"] ?? payload["name"] ?? "tool")
              const toolArgs =
                typeof payload["toolArgs"] === "string"
                  ? payload["toolArgs"]
                  : payload["args"] !== undefined
                    ? JSON.stringify(payload["args"])
                    : ""
              const toolId = typeof payload["toolId"] === "string" ? payload["toolId"] : undefined
              yield* input.sink.emitEvent(
                sanitizeCloudEventInputForStorage({
                  kind: "tool_call",
                  ...(toolId !== undefined ? { toolId } : {}),
                  toolName,
                  toolArgs
                }),
                { sourceDevice }
              )
              eventsEmitted += 1
              return
            }

            if (kind === "tool_result") {
              const toolName = String(payload["toolName"] ?? payload["name"] ?? "tool")
              const text = String(payload["output"] ?? payload["text"] ?? "")
              const failed = payload["failed"] === true || payload["isError"] === true
              const toolId = typeof payload["toolId"] === "string" ? payload["toolId"] : undefined
              yield* input.sink.emitEvent(
                sanitizeCloudEventInputForStorage({
                  kind: "tool_result",
                  ...(toolId !== undefined ? { toolId } : {}),
                  toolName,
                  text,
                  failed
                }),
                { sourceDevice }
              )
              eventsEmitted += 1
            }
          })
        )

        if (streamError !== null) {
          return yield* Effect.fail(streamError)
        }

        if (terminalStatus === "completed") {
          yield* input.sink.emitEvent(
            sanitizeCloudEventInputForStorage({
              kind: "completed",
              text: accumulatedText,
              stopReason: "finished"
            }),
            { sourceDevice: defaultSource }
          )
          eventsEmitted += 1
          if (input.sink.notifyPush) {
            yield* input.sink.notifyPush({
              triggerKind: "turn_completed",
              threadTitle,
              detail: accumulatedText.slice(0, 200) || "OpenClaw turn completed.",
              discriminator: `openclaw:done:${sessionKey}:${input.turnId ?? Date.now()}`
            })
          }
        } else if (terminalStatus === "failed") {
          const msg = terminalErrorText || "OpenClaw turn failed."
          yield* input.sink.emitEvent(
            sanitizeCloudEventInputForStorage({
              kind: "failed",
              text: msg,
              failed: true,
              stopReason: "failed"
            }),
            { sourceDevice: defaultSource }
          )
          eventsEmitted += 1
          if (input.sink.notifyPush) {
            yield* input.sink.notifyPush({
              triggerKind: "turn_failed",
              threadTitle,
              detail: msg,
              discriminator: `openclaw:failed:${sessionKey}:${input.turnId ?? Date.now()}`
            })
          }
        } else {
          yield* input.sink.emitEvent(
            sanitizeCloudEventInputForStorage({
              kind: "cancelled",
              text: "OpenClaw turn cancelled.",
              stopReason: "cancelled"
            }),
            { sourceDevice: defaultSource }
          )
          eventsEmitted += 1
        }

        return {
          sessionKey,
          text: accumulatedText,
          status: terminalStatus,
          pullRequests,
          pendingApprovals,
          eventsEmitted
        }
      }),

    steerTurn: (input) =>
      rpcCall<unknown>("chat.steer", {
        sessionKey: input.sessionKey.trim(),
        message: input.message
      }).pipe(Effect.map(() => ({ ok: true }))),

    respondApproval: (input) =>
      Effect.gen(function*() {
        const decision = input.approved ? (input.option?.trim() || "allow_once") : "deny"
        const raw = yield* rpcCall<unknown>("approval.respond", {
          approvalId: input.approvalId,
          approved: input.approved,
          decision,
          ...(input.reason ? { reason: input.reason } : {})
        })
        const rec = asJsonRecord(raw)
        if (input.sink) {
          yield* input.sink.emitEvent(
            sanitizeCloudEventInputForStorage({
              kind: "approval",
              approvalStatus: input.approved ? "approved" : "denied",
              ...(input.ticket !== undefined ? { ticket: input.ticket } : {}),
              text: input.reason ?? decision,
              toolArgs: input.approvalId
            }),
            { sourceDevice: "openclaw-gateway" }
          )
        }
        return {
          ok: rec?.["ok"] !== false,
          approvalId: input.approvalId,
          decision: typeof rec?.["decision"] === "string" ? rec["decision"] : decision
        }
      }),

    close: () =>
      Effect.sync(() => {
        rejectAllPending("OpenClaw gateway client closed.")
        eventListeners.clear()
        if (socket) {
          try {
            socket.close(1000, "client_close")
          } catch {
            // ignore
          }
          socket = null
          handshakeInfo = null
        }
      })
  }
}
