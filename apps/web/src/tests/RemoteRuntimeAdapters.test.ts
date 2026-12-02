import { createHash } from "node:crypto"
import http from "node:http"
import type { AddressInfo } from "node:net"
import type { Duplex } from "node:stream"
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, Layer, Redacted, Result, Stream } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { AgentRuntimeStore } from "../server/AgentRuntimeStore.ts"
import { Auth, SESSION_COOKIE_NAME, signSessionToken } from "../server/Auth.ts"
import { GitHubWebhookStateStore } from "../server/GitHubWebhookService.ts"
import { MobilePushService } from "../server/MobilePushService.ts"
import {
  REMOTE_RUNTIME_ROUTE_SPECS,
  RemoteRuntimeRoutes
} from "../server/routes/remoteRuntimeRoutes.ts"
import { isValidRouteAuthScope } from "../server/routes/routeAuth.ts"
import {
  computeDevinWebhookSignature,
  makeA2aAgentClient,
  makeDevinCloudClient,
  makeExternalConversationId,
  makeOpenClawGatewayClient,
  RemoteRuntimeAdapter,
  RemoteRuntimeError,
  streamOpenAiCompatAgentTurn,
  validateRemoteRuntimeUrl,
  verifyDevinWebhookSignature,
  type AcpExternalSessionProvider
} from "../server/runtimes/index.ts"
import { SecretProviderRegistry } from "../server/secrets/SecretProvider.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import {
  defaultCapabilitiesForRuntimeKind,
  type AgentRuntimeRecord
} from "@openagentsinc/shared/agent-runtimes.ts"

// ---- Minimal Zero-Dependency RFC 6455 WebSocket Frame Helpers for Real Node `http` Mock Server ----

const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

const encodeWsTextFrame = (text: string): Buffer => {
  const payload = Buffer.from(text, "utf8")
  const len = payload.length
  if (len < 126) {
    return Buffer.concat([Buffer.from([0x81, len]), payload])
  }
  if (len < 65536) {
    const header = Buffer.alloc(4)
    header[0] = 0x81
    header[1] = 126
    header.writeUInt16BE(len, 2)
    return Buffer.concat([header, payload])
  }
  const header = Buffer.alloc(10)
  header[0] = 0x81
  header[1] = 127
  header.writeBigUInt64BE(BigInt(len), 2)
  return Buffer.concat([header, payload])
}

const decodeWsClientFrames = (
  buf: Buffer
): { readonly frames: ReadonlyArray<{ readonly opcode: number; readonly payload: Buffer }>; readonly remaining: Buffer } => {
  const frames: Array<{ readonly opcode: number; readonly payload: Buffer }> = []
  let offset = 0
  while (offset + 2 <= buf.length) {
    const b0 = buf[offset]!
    const b1 = buf[offset + 1]!
    const opcode = b0 & 0x0f
    const masked = (b1 & 0x80) !== 0
    let payloadLen = b1 & 0x7f
    let headerLen = 2
    if (payloadLen === 126) {
      if (offset + 4 > buf.length) break
      payloadLen = buf.readUInt16BE(offset + 2)
      headerLen = 4
    } else if (payloadLen === 127) {
      if (offset + 10 > buf.length) break
      payloadLen = Number(buf.readBigUInt64BE(offset + 2))
      headerLen = 10
    }
    const maskLen = masked ? 4 : 0
    const frameTotal = headerLen + maskLen + payloadLen
    if (offset + frameTotal > buf.length) break

    const payload = Buffer.alloc(payloadLen)
    const dataStart = offset + headerLen + maskLen
    if (masked) {
      const mask = buf.subarray(offset + headerLen, offset + headerLen + 4)
      for (let i = 0; i < payloadLen; i += 1) {
        payload[i] = buf[dataStart + i]! ^ mask[i % 4]!
      }
    } else {
      buf.copy(payload, 0, dataStart, dataStart + payloadLen)
    }
    frames.push({ opcode, payload })
    offset += frameTotal
  }
  return { frames, remaining: buf.subarray(offset) }
}

const listenHttpServer = (server: http.Server): Promise<number> =>
  new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      const addr = server.address() as AddressInfo
      resolve(addr.port)
    })
  })

const closeHttpServer = (server: http.Server): Promise<void> =>
  new Promise((resolve) => {
    server.close(() => resolve())
  })

const readHttpBody = (req: http.IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Array<Buffer> = []
    req.on("data", (c: Buffer) => chunks.push(c))
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
  })

const makeTestRuntime = (
  overrides: Partial<AgentRuntimeRecord> &
    Pick<AgentRuntimeRecord, "runtimeId" | "accountId" | "displayName" | "kind" | "transportConfig">
): AgentRuntimeRecord => {
  const now = Date.now()
  const hostScope = overrides.hostScope ?? "remote"
  return {
    hostScope,
    capabilities: defaultCapabilitiesForRuntimeKind(overrides.kind, hostScope),
    status: "connected",
    managedPolicyLocked: false,
    createdAtMs: now,
    updatedAtMs: now,
    ...overrides
  }
}

const TEST_ACCOUNT = "acct_acp5_remote_test"
const TEST_AUTH_SECRET = "test-acp5-session-secret-0123456789"
const TEST_DEVIN_WEBHOOK_SECRET = "whsec_devin_test_secret_987654321"
const TEST_DEVIN_API_KEY = "sk-devin-secret-do-not-leak-abc123456"
const TEST_OPENCLAW_TOKEN = "oc_tok_secret_do_not_leak_xyz987654"
const TEST_OPENCLAW_DEVICE_KEY = "oc_devkey_secret_44556677"
const TEST_HERMES_API_KEY = "sk-hermes-secret-do-not-leak-778899"

const makeAuthCookie = (accountId = TEST_ACCOUNT): string =>
  `${SESSION_COOKIE_NAME}=${signSessionToken(
    { accountId, kind: "person", label: "ACP-5 Tester", sessionId: "ses_acp5_1" },
    TEST_AUTH_SECRET
  )}`

// ---- Shared Local Mock Servers ----

interface DevinMockState {
  readonly requests: Array<{
    readonly method: string
    readonly path: string
    readonly auth?: string | undefined
    readonly body?: Record<string, unknown> | undefined
  }>
  readonly sessions: Map<string, Record<string, unknown>>
}

interface OpenClawMockState {
  readonly handshakes: Array<Record<string, unknown>>
  readonly rpcCalls: Array<{ readonly method: string; readonly params: Record<string, unknown> }>
  readonly approvalResponses: Array<Record<string, unknown>>
  readonly pendingApprovalGates: Map<string, () => void>
  readonly sockets: Set<Duplex>
  readonly extraHistoryByKey: Map<string, Array<Record<string, unknown>>>
}

interface HermesMockState {
  readonly requests: Array<{
    readonly path: string
    readonly headers: http.IncomingHttpHeaders
    readonly body: Record<string, unknown>
  }>
  readonly cancelHoldResponses: Set<http.ServerResponse>
}

interface A2aMockState {
  readonly rpcCalls: Array<{ readonly method: string; readonly params: Record<string, unknown> }>
  readonly cancelledTaskIds: Array<string>
  cardOverride: Record<string, unknown> | null
}

describe("Issue #46 [ACP-5] Remote External Agent Loop Adapters & External Session Sync", () => {
  const devinState: DevinMockState = { requests: [], sessions: new Map() }
  const openClawState: OpenClawMockState = {
    handshakes: [],
    rpcCalls: [],
    approvalResponses: [],
    pendingApprovalGates: new Map(),
    sockets: new Set(),
    extraHistoryByKey: new Map()
  }
  const hermesState: HermesMockState = { requests: [], cancelHoldResponses: new Set() }
  const a2aState: A2aMockState = { rpcCalls: [], cancelledTaskIds: [], cardOverride: null }

  let devinServer: http.Server
  let devinBaseUrl = ""
  let openClawServer: http.Server
  let openClawWsUrl = ""
  let hermesServer: http.Server
  let hermesBaseUrl = ""
  let a2aServer: http.Server
  let a2aBaseUrl = ""

  beforeAll(async () => {
    // Seed initial Devin session for sync tests
    devinState.sessions.set("devin_sync_1", {
      session_id: "devin_sync_1",
      url: "https://app.devin.ai/sessions/devin_sync_1",
      title: "Fix flaky checkout tests",
      status_enum: "finished",
      pull_request: {
        url: "https://github.com/org/repo/pull/123",
        title: "Fix flaky checkout tests"
      },
      messages: [
        { id: "dm_1", type: "user_message", message: "Please fix checkout flakiness", timestamp: 1732900001000 },
        {
          id: "dm_2",
          type: "devin_message",
          message: "Opened PR https://github.com/org/repo/pull/123 with the fix.",
          timestamp: 1732900002000
        }
      ],
      created_at: 1732900000000,
      updated_at: 1732900003000
    })

    // 1. Mock Devin API v3 HTTP Server
    devinServer = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      const method = req.method ?? "GET"
      const rawBody = method === "POST" || method === "PATCH" ? await readHttpBody(req) : ""
      let body: Record<string, unknown> | undefined
      if (rawBody.trim().length > 0) {
        try {
          body = JSON.parse(rawBody) as Record<string, unknown>
        } catch {
          body = undefined
        }
      }
      devinState.requests.push({
        method,
        path: url.pathname,
        auth: req.headers.authorization,
        body
      })

      const sendJson = (status: number, payload: unknown) => {
        res.writeHead(status, { "content-type": "application/json" })
        res.end(JSON.stringify(payload))
      }

      if (method === "POST" && url.pathname === "/v3/sessions") {
        const sid = `devin_sess_${devinState.sessions.size + 1}`
        const sessionObj: Record<string, unknown> = {
          session_id: sid,
          url: `https://app.devin.ai/sessions/${sid}`,
          title: String(body?.["title"] ?? "Devin Task"),
          status_enum: "working",
          tags: Array.isArray(body?.["tags"]) ? body["tags"] : [],
          structured_output: {
            pr_url: "https://github.com/org/repo/pull/123"
          },
          messages: [
            {
              id: `${sid}_m1`,
              type: "devin_message",
              message: "Starting investigation and preparing PR https://github.com/org/repo/pull/123",
              timestamp: Date.now()
            }
          ],
          created_at: Date.now(),
          updated_at: Date.now()
        }
        devinState.sessions.set(sid, sessionObj)
        return sendJson(200, sessionObj)
      }

      if (method === "GET" && url.pathname === "/v3/sessions") {
        return sendJson(200, { sessions: [...devinState.sessions.values()] })
      }

      const msgMatch = /^\/v3\/sessions\/([^/]+)\/message$/.exec(url.pathname)
      if (method === "POST" && msgMatch) {
        const sid = decodeURIComponent(msgMatch[1]!)
        const existing = devinState.sessions.get(sid)
        if (!existing) return sendJson(404, { error: "not_found" })
        const msgs = Array.isArray(existing["messages"])
          ? [...(existing["messages"] as Array<Record<string, unknown>>)]
          : []
        msgs.push({
          id: `${sid}_u_${msgs.length + 1}`,
          type: "user_message",
          message: String(body?.["message"] ?? ""),
          timestamp: Date.now()
        })
        existing["messages"] = msgs
        existing["status_enum"] = "working"
        existing["updated_at"] = Date.now()
        return sendJson(200, existing)
      }

      const cancelMatch = /^\/v3\/sessions\/([^/]+)\/cancel$/.exec(url.pathname)
      if (method === "POST" && cancelMatch) {
        const sid = decodeURIComponent(cancelMatch[1]!)
        const existing = devinState.sessions.get(sid)
        if (existing) existing["status_enum"] = "stopped"
        return sendJson(200, { ok: true, session_id: sid, status_enum: "stopped" })
      }

      const getMatch = /^\/v3\/sessions\/([^/]+)$/.exec(url.pathname)
      if (method === "GET" && getMatch) {
        const sid = decodeURIComponent(getMatch[1]!)
        const existing = devinState.sessions.get(sid)
        if (!existing) return sendJson(404, { error: "not_found" })
        return sendJson(200, existing)
      }

      sendJson(404, { error: "unhandled_route" })
    })
    const devinPort = await listenHttpServer(devinServer)
    devinBaseUrl = `http://127.0.0.1:${devinPort}`

    // 2. Mock OpenClaw RFC 6455 WebSocket Gateway Server
    openClawServer = http.createServer((_req, res) => {
      res.writeHead(426)
      res.end("Upgrade Required")
    })
    openClawServer.on("upgrade", (req, socket) => {
      const wsKey = req.headers["sec-websocket-key"]
      if (typeof wsKey !== "string") {
        socket.destroy()
        return
      }
      const accept = createHash("sha1").update(`${wsKey}${WS_MAGIC_GUID}`).digest("base64")
      socket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${accept}`,
          "\r\n"
        ].join("\r\n")
      )
      openClawState.sockets.add(socket)
      socket.on("close", () => openClawState.sockets.delete(socket))

      const sendFrame = (obj: unknown) => {
        if (!socket.destroyed) {
          socket.write(encodeWsTextFrame(JSON.stringify(obj)))
        }
      }

      let recvBuf = Buffer.alloc(0)
      socket.on("data", (chunk: Buffer) => {
        recvBuf = Buffer.concat([recvBuf, chunk])
        const { frames, remaining } = decodeWsClientFrames(recvBuf)
        recvBuf = Buffer.from(remaining)

        for (const frame of frames) {
          if (frame.opcode === 0x8) {
            socket.end()
            continue
          }
          if (frame.opcode !== 0x1) continue
          const msg = JSON.parse(frame.payload.toString("utf8")) as Record<string, unknown>
          const id = String(msg["id"] ?? "")
          const method = String(msg["method"] ?? "")
          const params = (msg["params"] ?? {}) as Record<string, unknown>
          openClawState.rpcCalls.push({ method, params })

          if (method === "connect") {
            openClawState.handshakes.push(params)
            sendFrame({
              type: "res",
              id,
              ok: true,
              payload: {
                serverVersion: "openclaw-gw-2.4.0",
                protocolVersion: 1,
                sessionId: "oc_conn_1",
                capabilities: ["chat", "approvals", "channels"],
                agentIds: ["main-brain", "ops-brain"]
              }
            })
            continue
          }

          if (method === "agents.list") {
            sendFrame({
              type: "res",
              id,
              ok: true,
              payload: {
                agents: [
                  {
                    agentId: "main-brain",
                    name: "Main OpenClaw Brain",
                    model: "claude-opus-4-6",
                    channels: ["slack", "telegram"]
                  },
                  {
                    agentId: "ops-brain",
                    name: "Ops Automator",
                    model: "gpt-5.4",
                    channels: ["discord", "whatsapp"]
                  }
                ]
              }
            })
            continue
          }

          if (method === "sessions.list") {
            sendFrame({
              type: "res",
              id,
              ok: true,
              payload: {
                sessions: [
                  {
                    sessionKey: "slack:C123:thread-1",
                    title: "Slack Release Coordination",
                    agentId: "main-brain",
                    channel: "slack",
                    status: "completed",
                    updatedAtMs: 1732901000000
                  }
                ]
              }
            })
            continue
          }

          if (method === "sessions.history") {
            const key = String(params["sessionKey"] ?? "")
            const baseHistory = [
              {
                id: "oc_h_1",
                role: "user",
                text: "Check staging deploy health",
                channel: "slack",
                createdAtMs: 1732901001000
              },
              {
                id: "oc_h_2",
                role: "assistant",
                text: "All staging health checks are green.",
                channel: "slack",
                createdAtMs: 1732901002000
              }
            ]
            const extra = openClawState.extraHistoryByKey.get(key) ?? []
            sendFrame({
              type: "res",
              id,
              ok: true,
              payload: { messages: [...baseHistory, ...extra] }
            })
            continue
          }

          if (method === "chat.steer") {
            sendFrame({ type: "res", id, ok: true, payload: { steered: true } })
            continue
          }

          if (method === "approval.respond") {
            openClawState.approvalResponses.push(params)
            const apprId = String(params["approvalId"] ?? "")
            sendFrame({
              type: "res",
              id,
              ok: true,
              payload: {
                ok: true,
                approvalId: apprId,
                decision: String(params["decision"] ?? "allow_once")
              }
            })
            const resume = openClawState.pendingApprovalGates.get(apprId)
            if (resume) {
              openClawState.pendingApprovalGates.delete(apprId)
              resume()
            }
            continue
          }

          if (method === "chat.send") {
            const sessionKey = String(params["sessionKey"] ?? "")
            const userPrompt = String(params["message"] ?? "")
            sendFrame({ type: "res", id, ok: true, payload: { accepted: true, sessionKey } })

            // Stream thinking + channel mirror + tool_call
            sendFrame({
              type: "event",
              event: "chat.event",
              payload: { sessionKey, kind: "thinking", text: "Checking OpenClaw device permissions..." }
            })
            sendFrame({
              type: "event",
              event: "channel.message",
              payload: {
                sessionKey,
                channel: "telegram",
                role: "assistant",
                text: "Mirrored update: preparing command. "
              }
            })
            sendFrame({
              type: "event",
              event: "chat.event",
              payload: {
                sessionKey,
                kind: "tool_call",
                toolId: "oc_t1",
                toolName: "shell",
                toolArgs: "deploy --dry-run"
              }
            })

            if (userPrompt.includes("REQUIRE_APPROVAL")) {
              const approvalId = "oc_appr_deploy_42"
              openClawState.pendingApprovalGates.set(approvalId, () => {
                sendFrame({
                  type: "event",
                  event: "chat.event",
                  payload: {
                    sessionKey,
                    kind: "tool_result",
                    toolId: "oc_t1",
                    toolName: "shell",
                    output: "Dry-run succeeded!"
                  }
                })
                sendFrame({
                  type: "event",
                  event: "chat.event",
                  payload: { sessionKey, kind: "delta", text: "Approved and executed dry-run." }
                })
                sendFrame({
                  type: "event",
                  event: "chat.event",
                  payload: { sessionKey, kind: "done" }
                })
              })
              sendFrame({
                type: "event",
                event: "approval.requested",
                payload: {
                  sessionKey,
                  approvalId,
                  title: "Run staging dry-run deploy?",
                  toolName: "shell",
                  command: "deploy --dry-run",
                  options: ["Allow once", "Allow session", "Deny"]
                }
              })
            } else {
              sendFrame({
                type: "event",
                event: "chat.event",
                payload: { sessionKey, kind: "delta", text: "OpenClaw completed cleanly." }
              })
              sendFrame({
                type: "event",
                event: "chat.event",
                payload: { sessionKey, kind: "done" }
              })
            }
          }
        }
      })
    })
    const openClawPort = await listenHttpServer(openClawServer)
    openClawWsUrl = `ws://127.0.0.1:${openClawPort}/ws`

    // 3. Mock Hermes / OpenAI-Compatible HTTP SSE Server
    hermesServer = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      const rawBody = await readHttpBody(req)
      const body = rawBody.trim().length > 0 ? (JSON.parse(rawBody) as Record<string, unknown>) : {}
      hermesState.requests.push({ path: url.pathname, headers: req.headers, body })

      if (url.pathname !== "/v1/chat/completions") {
        res.writeHead(404)
        res.end("Not found")
        return
      }

      const msgs = Array.isArray(body["messages"]) ? (body["messages"] as Array<Record<string, unknown>>) : []
      const lastText = String(msgs[msgs.length - 1]?.["content"] ?? "")

      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive"
      })

      if (lastText.includes("HOLD_FOR_CANCEL")) {
        hermesState.cancelHoldResponses.add(res)
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl_cancel",
            model: "hermes-research-v2",
            choices: [{ index: 0, delta: { content: "Partial before cancel..." }, finish_reason: null }]
          })}\n\n`
        )
        req.on("close", () => {
          hermesState.cancelHoldResponses.delete(res)
          if (!res.writableEnded) res.end()
        })
        return
      }

      const chunks = [
        {
          id: "chatcmpl_1",
          model: "hermes-research-v2",
          choices: [{ index: 0, delta: { reasoning_content: "Analyzing repository context..." }, finish_reason: null }]
        },
        {
          id: "chatcmpl_1",
          model: "hermes-research-v2",
          choices: [{ index: 0, delta: { reasoning: " Verifying metrics." }, finish_reason: null }]
        },
        {
          id: "chatcmpl_1",
          model: "hermes-research-v2",
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  { index: 0, id: "call_h1", type: "function", function: { name: "search_docs", arguments: '{"q":"' } }
                ]
              },
              finish_reason: null
            }
          ]
        },
        {
          id: "chatcmpl_1",
          model: "hermes-research-v2",
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [{ index: 0, function: { arguments: 'acp"}' } }]
              },
              finish_reason: null
            }
          ]
        },
        {
          id: "chatcmpl_1",
          model: "hermes-research-v2",
          choices: [{ index: 0, delta: { content: "Hermes profile " }, finish_reason: null }]
        },
        {
          id: "chatcmpl_1",
          model: "hermes-research-v2",
          choices: [{ index: 0, delta: { content: "ready and verified!" }, finish_reason: "stop" }]
        },
        {
          id: "chatcmpl_1",
          model: "hermes-research-v2",
          choices: [],
          usage: {
            prompt_tokens: 120,
            completion_tokens: 45,
            prompt_tokens_details: { cached_tokens: 30 },
            completion_tokens_details: { reasoning_tokens: 18 }
          }
        }
      ]

      for (const chunk of chunks) {
        res.write(`data: ${JSON.stringify(chunk)}\n\n`)
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })
    const hermesPort = await listenHttpServer(hermesServer)
    hermesBaseUrl = `http://127.0.0.1:${hermesPort}`

    // 4. Mock A2A (Agent-to-Agent) Server
    a2aServer = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (req.method === "GET" && url.pathname === "/.well-known/agent.json") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify(
            a2aState.cardOverride ?? {
              name: "CodeReview A2A Agent",
              description: "Automated security & PR verification agent",
              url: `${a2aBaseUrl}/a2a/rpc`,
              version: "1.2.0",
              provider: { organization: "OpenAgents Test Lab", url: "https://openagents.com" },
              capabilities: {
                streaming: true,
                pushNotifications: false,
                stateTransitionHistory: true
              },
              authentication: {
                schemes: ["Bearer"]
              },
              defaultInputModes: ["text/plain"],
              defaultOutputModes: ["text/plain", "application/json"],
              skills: [
                {
                  id: "pr-audit",
                  name: "Pull Request Audit",
                  description: "Inspects diffs and reports findings",
                  tags: ["security", "review"]
                }
              ]
            }
          )
        )
        return
      }

      if (req.method === "POST" && (url.pathname === "/a2a/rpc" || url.pathname === "/")) {
        const raw = await readHttpBody(req)
        const rpc = JSON.parse(raw) as { id: string; method: string; params: Record<string, unknown> }
        a2aState.rpcCalls.push({ method: rpc.method, params: rpc.params })

        if (rpc.method === "tasks/sendSubscribe") {
          res.writeHead(200, { "content-type": "text/event-stream" })
          const taskId = String(rpc.params["id"] ?? "task_1")
          const sseFrames = [
            {
              jsonrpc: "2.0",
              id: rpc.id,
              result: {
                id: taskId,
                status: {
                  state: "working",
                  message: { role: "agent", parts: [{ type: "text", text: "Scanning PR diff..." }] }
                },
                final: false
              }
            },
            {
              jsonrpc: "2.0",
              id: rpc.id,
              result: {
                id: taskId,
                artifact: {
                  name: "audit-report",
                  description: "Security verification output",
                  parts: [
                    {
                      type: "text",
                      text: "Verified PR https://github.com/org/repo/pull/456 — zero critical findings."
                    },
                    { type: "data", data: { severity: "none", score: 100 } }
                  ]
                }
              }
            },
            {
              jsonrpc: "2.0",
              id: rpc.id,
              result: {
                id: taskId,
                status: {
                  state: "completed",
                  message: { role: "agent", parts: [{ type: "text", text: "Audit complete." }] }
                },
                final: true
              }
            }
          ]
          for (const frame of sseFrames) {
            res.write(`data: ${JSON.stringify(frame)}\n\n`)
          }
          res.end()
          return
        }

        if (rpc.method === "tasks/send") {
          const taskId = String(rpc.params["id"] ?? "task_sync")
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: rpc.id,
              result: {
                id: taskId,
                status: {
                  state: "completed",
                  message: { role: "agent", parts: [{ type: "text", text: "Sync fallback response." }] }
                },
                artifacts: [
                  {
                    name: "summary",
                    parts: [{ type: "text", text: "All checks passed." }]
                  }
                ]
              }
            })
          )
          return
        }

        if (rpc.method === "tasks/get") {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: rpc.id,
              result: {
                id: rpc.params["id"],
                status: { state: "completed" }
              }
            })
          )
          return
        }

        if (rpc.method === "tasks/cancel") {
          const taskId = String(rpc.params["id"] ?? "")
          a2aState.cancelledTaskIds.push(taskId)
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: rpc.id,
              result: { id: taskId, status: { state: "canceled" } }
            })
          )
          return
        }
      }

      res.writeHead(404)
      res.end("Not found")
    })
    const a2aPort = await listenHttpServer(a2aServer)
    a2aBaseUrl = `http://127.0.0.1:${a2aPort}`
  })

  afterAll(async () => {
    for (const s of openClawState.sockets) s.destroy()
    for (const r of hermesState.cancelHoldResponses) {
      if (!r.writableEnded) r.end()
    }
    await Promise.all([
      closeHttpServer(devinServer),
      closeHttpServer(openClawServer),
      closeHttpServer(hermesServer),
      closeHttpServer(a2aServer)
    ])
  })

  // ---- Test Harness Helper ----

  const makeHarness = (opts?: {
    readonly allowLoopbackForTest?: boolean | undefined
    readonly acpSessionProvider?: AcpExternalSessionProvider | undefined
  }) => {
    const authLayer = Layer.sync(Auth, () =>
      Auth.make({
        mode: "required",
        sessionSecret: TEST_AUTH_SECRET,
        apiTokens: new Map(),
        defaultDevAccount: TEST_ACCOUNT
      })
    )
    const runtimeStoreLayer = AgentRuntimeStore.layerMemory()
    const eventStoreLayer = SessionEventStore.layerMemory
    const mobilePushLayer = MobilePushService.layerMemory
    const webhookStateLayer = GitHubWebhookStateStore.layerMemory
    const secretRegistryLayer = SecretProviderRegistry.makeLayer({
      drivers: [
        {
          id: "mock_1password",
          kind: "one_password_cli",
          label: "Mock 1Password",
          referencePlaceholder: "op://vault/item/field",
          invalidReferenceMessage: "Invalid op:// reference",
          isReference: (ref) => ref.startsWith("op://"),
          resolveMany: (refs) =>
            Effect.succeed(
              refs.map((r) => {
                if (r === "op://Agents/Devin/api_key") return Redacted.make(TEST_DEVIN_API_KEY)
                if (r === "op://Agents/Hermes/api_key") return Redacted.make(TEST_HERMES_API_KEY)
                return undefined
              })
            )
        }
      ]
    })

    const baseLayer = Layer.mergeAll(
      authLayer,
      runtimeStoreLayer,
      eventStoreLayer,
      mobilePushLayer,
      webhookStateLayer,
      secretRegistryLayer
    )

    const adapterLayer = RemoteRuntimeAdapter.makeLayer({
      allowLoopbackForTest: opts?.allowLoopbackForTest ?? true,
      acpSessionProvider: opts?.acpSessionProvider,
      devinWebhookSecretResolver: () => Effect.succeed(TEST_DEVIN_WEBHOOK_SECRET),
      credentialResolver: ({ runtime }) => {
        if (runtime.kind === "remote_ws") {
          return Effect.succeed({
            bearerToken: Redacted.make(TEST_OPENCLAW_TOKEN),
            deviceKey: Redacted.make(TEST_OPENCLAW_DEVICE_KEY)
          })
        }
        return Effect.succeed({})
      }
    }).pipe(Layer.provide(baseLayer))

    return Layer.mergeAll(baseLayer, adapterLayer)
  }

  const makeSharedWebHandler = Effect.gen(function*() {
    const auth = yield* Auth
    const adapter = yield* RemoteRuntimeAdapter
    const sharedLayer = Layer.mergeAll(
      Layer.succeed(Auth, auth),
      Layer.succeed(RemoteRuntimeAdapter, adapter)
    )
    return HttpRouter.toWebHandler(
      RemoteRuntimeRoutes.pipe(Layer.provide([sharedLayer, HttpServer.layerServices]))
    )
  })

  // ---- 1. Devin API v3 + Signed Webhook Tests ----

  it.effect("1. Devin API v3: session creation, steering, PR link extraction, signed webhook ingestion + Mobile Push, invalid signature 401, and duplicate idempotency", () =>
    Effect.gen(function*() {
      const layer = makeHarness({ allowLoopbackForTest: true })

      const program = Effect.gen(function*() {
        const eventStore = yield* SessionEventStore
        const mobilePush = yield* MobilePushService
        const adapter = yield* RemoteRuntimeAdapter
        const { handler, dispose } = yield* makeSharedWebHandler

        return yield* Effect.ensuring(
          Effect.gen(function*() {

        // Register mobile push device so MobilePushService dispatches real notifications
        yield* mobilePush.registerDevice(TEST_ACCOUNT, {
          deviceId: "ios_devin_1",
          platform: "ios",
          pushToken: "apns_test_token_devin_12345"
        })

        // Register Devin runtime directly (bypassing AgentRuntimeStore loopback guard for local mock server)
        const devinRuntime = makeTestRuntime({
          runtimeId: "rt_devin_test",
          accountId: TEST_ACCOUNT,
          displayName: "Devin Cloud v3",
          kind: "remote_api",
          transportConfig: {
            kind: "remote_api",
            baseUrl: devinBaseUrl,
            webhookEnabled: true
          }
        })

        // Start turn resolving Devin API key strictly server-side from SecretProviderRegistry (`op://`)
        const turnResult = yield* adapter.startTurn({
          accountId: TEST_ACCOUNT,
          runtimeId: devinRuntime.runtimeId,
          runtime: devinRuntime,
          prompt: "Fix flaky checkout tests and open a PR",
          title: "Fix checkout flakiness",
          tags: ["ci", "urgent"],
          secretRef: "op://Agents/Devin/api_key"
        })

        expect(turnResult.runtimeKind).toBe("remote_api")
        expect(turnResult.externalSessionId).toBeTruthy()
        expect(turnResult.pullRequests.some((p) => p.url === "https://github.com/org/repo/pull/123")).toBe(true)

        // Verify server-side Bearer secret reached Devin API v3
        const createReq = devinState.requests.find((r) => r.method === "POST" && r.path === "/v3/sessions")
        expect(createReq?.auth).toBe(`Bearer ${TEST_DEVIN_API_KEY}`)

        // Steer Devin session with follow-up instruction
        const steerRes = yield* adapter.steerTurn({
          accountId: TEST_ACCOUNT,
          runtimeId: devinRuntime.runtimeId,
          runtime: devinRuntime,
          conversationId: turnResult.conversationId,
          message: "Also add a regression test for empty carts.",
          secretRef: "op://Agents/Devin/api_key"
        })
        expect(steerRes.ok).toBe(true)
        expect(steerRes.externalSessionId).toBe(turnResult.externalSessionId)

        // Verify secret NEVER leaked into SessionEventStore
        const eventsAfterTurn = yield* eventStore.listEvents(TEST_ACCOUNT, turnResult.conversationId)
        expect(JSON.stringify(eventsAfterTurn)).not.toContain(TEST_DEVIN_API_KEY)
        expect(
          eventsAfterTurn.some(
            (e) =>
              e.kind === "tool_result" &&
              e.toolName === "github_pull_request" &&
              e.text === "https://github.com/org/repo/pull/123"
          )
        ).toBe(true)

        // 1b. Signed Webhook: reject invalid signature with 401 and ZERO events written
        const blockedPayload = JSON.stringify({
          event: "session.blocked",
          session_id: turnResult.externalSessionId,
          question: "Should I target the `release/v2` branch instead of `main`?",
          metadata: {
            accountId: TEST_ACCOUNT,
            runtimeId: devinRuntime.runtimeId,
            conversationId: turnResult.conversationId
          }
        })
        const invalidRes = yield* Effect.promise(() =>
          handler(
            new Request("http://localhost/api/webhooks/runtimes/devin", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-devin-signature": "sha256=0000000000000000000000000000000000000000000000000000000000000000",
                "x-devin-delivery": "dlv_devin_bad_sig"
              },
              body: blockedPayload
            })
          )
        )
        expect(invalidRes.status).toBe(401)
        const invalidJson = (yield* Effect.promise(() => invalidRes.json())) as { code: string }
        expect(invalidJson.code).toBe("invalid_signature")

        // 1c. Signed Webhook: valid HMAC (`sha256=...`) ingests canonical blocking question + triggers Mobile Push
        const validSig = computeDevinWebhookSignature(blockedPayload, TEST_DEVIN_WEBHOOK_SECRET)
        expect(
          verifyDevinWebhookSignature({
            rawBody: blockedPayload,
            signatureHeader: validSig.replace(/^sha256=/, ""),
            secret: TEST_DEVIN_WEBHOOK_SECRET
          })
        ).toBe(true)

        const okRes = yield* Effect.promise(() =>
          handler(
            new Request("http://localhost/api/webhooks/runtimes/devin", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-devin-signature": validSig,
                "x-devin-delivery": "dlv_devin_blocked_001"
              },
              body: blockedPayload
            })
          )
        )
        expect(okRes.status).toBe(200)
        const okBody = (yield* Effect.promise(() => okRes.json())) as {
          ok: boolean
          duplicate: boolean
          eventsEmitted: number
          notificationsTriggered: number
        }
        expect(okBody.ok).toBe(true)
        expect(okBody.duplicate).toBe(false)
        expect(okBody.eventsEmitted).toBeGreaterThanOrEqual(1)
        expect(okBody.notificationsTriggered).toBe(1)

        const eventsAfterBlocked = yield* eventStore.listEvents(TEST_ACCOUNT, turnResult.conversationId)
        expect(
          eventsAfterBlocked.some(
            (e) =>
              e.kind === "approval" &&
              e.approvalStatus === "requested" &&
              e.question === true &&
              e.text.includes("release/v2")
          )
        ).toBe(true)

        const pushesAfterBlocked = yield* mobilePush.listRecordedTransitions(TEST_ACCOUNT, {
          conversationId: turnResult.conversationId
        })
        expect(pushesAfterBlocked.some((p) => p.triggerKind === "waiting_on_user")).toBe(true)

        // 1d. Duplicate webhook delivery MUST be 100% idempotent (ZERO duplicate events or notifications!)
        const dupRes = yield* Effect.promise(() =>
          handler(
            new Request("http://localhost/api/webhooks/runtimes/devin", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-signature-256": validSig.replace(/^sha256=/, ""),
                "x-devin-delivery": "dlv_devin_blocked_001"
              },
              body: blockedPayload
            })
          )
        )
        expect(dupRes.status).toBe(200)
        const dupBody = (yield* Effect.promise(() => dupRes.json())) as {
          ok: boolean
          duplicate: boolean
          eventsEmitted: number
          notificationsTriggered: number
        }
        expect(dupBody.ok).toBe(true)
        expect(dupBody.duplicate).toBe(true)
        expect(dupBody.eventsEmitted).toBe(0)
        expect(dupBody.notificationsTriggered).toBe(0)

        const eventsAfterDup = yield* eventStore.listEvents(TEST_ACCOUNT, turnResult.conversationId)
        expect(eventsAfterDup.length).toBe(eventsAfterBlocked.length)

        // 1e. Signed PR finished webhook
        const finishedPayload = JSON.stringify({
          event: "session.finished",
          session_id: turnResult.externalSessionId,
          pull_request: { url: "https://github.com/org/repo/pull/123" },
          message: "All tests green and PR ready for review."
        })
        const finSig = computeDevinWebhookSignature(finishedPayload, TEST_DEVIN_WEBHOOK_SECRET)
        const finRes = yield* Effect.promise(() =>
          handler(
            new Request("http://localhost/api/webhooks/runtimes/devin", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-devin-signature": finSig,
                "x-devin-delivery": "dlv_devin_finished_002"
              },
              body: finishedPayload
            })
          )
        )
        expect(finRes.status).toBe(200)
        const pushesAfterFin = yield* mobilePush.listRecordedTransitions(TEST_ACCOUNT, {
          conversationId: turnResult.conversationId
        })
        expect(pushesAfterFin.some((p) => p.triggerKind === "ready_for_review")).toBe(true)

        // 1f. Cancel session
        const cancelled = yield* adapter.cancelTurn({
          accountId: TEST_ACCOUNT,
          runtimeId: devinRuntime.runtimeId,
          runtime: devinRuntime,
          conversationId: turnResult.conversationId,
          secretRef: "op://Agents/Devin/api_key"
        })
        expect(cancelled.cancelled).toBe(true)
          }),
          Effect.promise(() => dispose())
        )
      }).pipe(Effect.provide(layer))

      yield* program
    })
  )

  // ---- 2. OpenClaw WS Gateway Tests ----

  it.effect("2. OpenClaw WS Gateway: handshake, agents/sessions list, bidirectional streaming + channel mirrors, and live blocking approval round-trip", () =>
    Effect.gen(function*() {
      const layer = makeHarness({ allowLoopbackForTest: true })
      const program = Effect.gen(function*() {
        const adapter = yield* RemoteRuntimeAdapter
        const eventStore = yield* SessionEventStore
        const mobilePush = yield* MobilePushService

        yield* mobilePush.registerDevice(TEST_ACCOUNT, {
          deviceId: "ios_openclaw_1",
          platform: "ios",
          pushToken: "apns_test_token_openclaw_999"
        })

        const ocRuntime = makeTestRuntime({
          runtimeId: "rt_openclaw_ws",
          accountId: TEST_ACCOUNT,
          displayName: "OpenClaw Home Gateway",
          kind: "remote_ws",
          hostScope: "desktop",
          transportConfig: {
            kind: "remote_ws",
            baseUrl: openClawWsUrl,
            profile: "main-brain"
          }
        })

        // 2a. Handshake + list agents & sessions
        const discovered = yield* adapter.listOpenClawAgentsAndSessions({
          accountId: TEST_ACCOUNT,
          runtimeId: ocRuntime.runtimeId,
          runtime: ocRuntime
        })
        expect(discovered.agents.map((a) => a.agentId)).toEqual(["main-brain", "ops-brain"])
        expect(discovered.sessions.length).toBe(1)
        expect(discovered.sessions[0]!.channel).toBe("slack")

        // Verify auth token & deviceKey were sent during WS handshake
        expect(openClawState.handshakes.length).toBeGreaterThanOrEqual(1)
        const lastHandshake = openClawState.handshakes[openClawState.handshakes.length - 1]!
        const authField = lastHandshake["auth"] as Record<string, string>
        expect(authField["token"]).toBe(TEST_OPENCLAW_TOKEN)
        expect(authField["deviceKey"]).toBe(TEST_OPENCLAW_DEVICE_KEY)

        // 2b. Live blocking approval round-trip:
        // Start turn in background fiber -> wait for real-time approval event -> respondApproval -> turn completes!
        const convId = "conv_openclaw_approval_1"
        const approvalReady = yield* Deferred.make<number>()

        const turnFiber = yield* Effect.forkChild(
          adapter.startTurn({
            accountId: TEST_ACCOUNT,
            runtimeId: ocRuntime.runtimeId,
            runtime: ocRuntime,
            conversationId: convId,
            prompt: "Run dry-run deploy REQUIRE_APPROVAL"
          })
        )

        // Subscribe to SessionEventStore live stream (zero timers / zero polling!)
        const convStream = yield* eventStore.subscribeConversation(TEST_ACCOUNT, convId)
        const watcherFiber = yield* Effect.forkChild(
          Stream.runForEach(convStream, (ev) =>
            ev.kind === "approval" && ev.approvalStatus === "requested" && ev.ticket !== undefined
              ? Deferred.succeed(approvalReady, ev.ticket).pipe(Effect.asVoid)
              : Effect.void
          )
        )

        const ticket = yield* Deferred.await(approvalReady)
        yield* Fiber.interrupt(watcherFiber)

        // Verify pending approval + MobilePush fired BEFORE responding!
        const pending = yield* adapter.listPendingApprovals(TEST_ACCOUNT, convId)
        expect(pending.length).toBe(1)
        expect(pending[0]!.ticket).toBe(ticket)
        expect(pending[0]!.approvalId).toBe("oc_appr_deploy_42")

        const pushes = yield* mobilePush.listRecordedTransitions(TEST_ACCOUNT, {
          conversationId: convId
        })
        expect(pushes.some((p) => p.triggerKind === "approval_pending" && p.ticket === ticket)).toBe(true)

        // Respond to blocking approval via adapter (simulating ApprovalCard click!)
        const ack = yield* adapter.respondApproval({
          accountId: TEST_ACCOUNT,
          runtimeId: ocRuntime.runtimeId,
          runtime: ocRuntime,
          conversationId: convId,
          ticket,
          approved: true,
          option: "allow_once"
        })
        expect(ack.ok).toBe(true)
        expect(ack.approved).toBe(true)
        expect(ack.decision).toBe("allow_once")

        const turnResult = yield* Fiber.join(turnFiber)
        expect(turnResult.status).toBe("completed")
        expect(turnResult.text).toContain("Approved and executed dry-run.")
        expect(openClawState.approvalResponses.some((r) => r["approvalId"] === "oc_appr_deploy_42")).toBe(true)

        // Verify canonical events include thinking, telegram channel mirror, tool_call, approval requested+approved, tool_result, completed — and ZERO secrets!
        const allEvents = yield* eventStore.listEvents(TEST_ACCOUNT, convId)
        expect(allEvents.some((e) => e.kind === "thinking_delta")).toBe(true)
        expect(allEvents.some((e) => e.sourceDevice === "openclaw:telegram")).toBe(true)
        expect(allEvents.some((e) => e.kind === "approval" && e.approvalStatus === "requested")).toBe(true)
        expect(allEvents.some((e) => e.kind === "approval" && e.approvalStatus === "approved")).toBe(true)
        expect(allEvents.some((e) => e.kind === "tool_result" && e.text.includes("Dry-run succeeded"))).toBe(true)
        expect(allEvents.some((e) => e.kind === "completed")).toBe(true)
        expect(JSON.stringify(allEvents)).not.toContain(TEST_OPENCLAW_TOKEN)
        expect(JSON.stringify(allEvents)).not.toContain(TEST_OPENCLAW_DEVICE_KEY)

        // Mid-turn steer RPC
        const steered = yield* adapter.steerTurn({
          accountId: TEST_ACCOUNT,
          runtimeId: ocRuntime.runtimeId,
          runtime: ocRuntime,
          conversationId: convId,
          message: "Prioritize canary region first"
        })
        expect(steered.ok).toBe(true)

        yield* adapter.closeAllConnections()
      }).pipe(Effect.provide(layer))

      yield* program
    })
  )

  // ---- 3. Hermes / OpenAI-Compat HTTP SSE Tests ----

  it.effect("3. Hermes / OpenAI-Compat HTTP SSE: reasoning_content + content + tool_calls + usage + custom profile/session headers + AbortController cancellation", () =>
    Effect.gen(function*() {
      const layer = makeHarness({ allowLoopbackForTest: true })
      const program = Effect.gen(function*() {
        const adapter = yield* RemoteRuntimeAdapter
        const eventStore = yield* SessionEventStore

        const hermesRuntime = makeTestRuntime({
          runtimeId: "rt_hermes_remote",
          accountId: TEST_ACCOUNT,
          displayName: "Hermes Research Daemon",
          kind: "openai_compat",
          transportConfig: {
            kind: "openai_compat",
            baseUrl: hermesBaseUrl,
            model: "hermes-research-v2",
            profile: "research",
            extraHeaders: {
              "X-Tenant-Env": "staging"
            }
          }
        })

        const convId = "conv_hermes_sse_1"
        const res = yield* adapter.startTurn({
          accountId: TEST_ACCOUNT,
          runtimeId: hermesRuntime.runtimeId,
          runtime: hermesRuntime,
          conversationId: convId,
          prompt: "Summarize ACP protocol status",
          secretRef: "op://Agents/Hermes/api_key"
        })

        expect(res.status).toBe("completed")
        expect(res.text).toBe("Hermes profile ready and verified!")
        expect(res.reasoning).toBe("Analyzing repository context... Verifying metrics.")
        expect(res.toolCalls).toEqual([
          { id: "call_h1", name: "search_docs", arguments: '{"q":"acp"}' }
        ])
        expect(res.usage?.input).toBe(120)
        expect(res.usage?.output).toBe(45)
        expect(res.usage?.cacheRead).toBe(30)
        expect(res.usage?.reasoning).toBe(18)

        // Verify headers and continuity fields reached Hermes daemon
        const lastReq = hermesState.requests[hermesState.requests.length - 1]!
        expect(lastReq.headers["x-hermes-profile"]).toBe("research")
        expect(lastReq.headers["x-session-id"]).toBe(convId)
        expect(lastReq.headers["x-tenant-env"]).toBe("staging")
        expect(lastReq.headers["authorization"]).toBe(`Bearer ${TEST_HERMES_API_KEY}`)
        expect(lastReq.body["stream"]).toBe(true)
        expect(lastReq.body["conversation_id"]).toBe(convId)
        expect(lastReq.body["user"]).toBe(convId)

        // Verify canonical events in SessionEventStore & zero secret leakage
        const events = yield* eventStore.listEvents(TEST_ACCOUNT, convId)
        expect(events.some((e) => e.kind === "thinking_delta")).toBe(true)
        expect(events.some((e) => e.kind === "tool_call" && e.toolName === "search_docs")).toBe(true)
        expect(events.some((e) => e.kind === "usage" && e.usage?.output === 45)).toBe(true)
        expect(events.some((e) => e.kind === "completed")).toBe(true)
        expect(JSON.stringify(events)).not.toContain(TEST_HERMES_API_KEY)

        // 3b. AbortController cancellation mid-stream
        const abortCtrl = new AbortController()
        const cancelConvId = "conv_hermes_cancel_1"
        const cancelFiber = yield* Effect.forkChild(
          adapter.startTurn({
            accountId: TEST_ACCOUNT,
            runtimeId: hermesRuntime.runtimeId,
            runtime: hermesRuntime,
            conversationId: cancelConvId,
            prompt: "HOLD_FOR_CANCEL long running research",
            signal: abortCtrl.signal
          })
        )

        // Wait deterministically for the mock server to receive the request before aborting
        const reqArrived = yield* Deferred.make<void>()
        const origCount = hermesState.requests.length
        const checkArrived = Effect.gen(function*() {
          while (hermesState.requests.length === origCount) {
            yield* Effect.yieldNow
          }
          yield* Deferred.succeed(reqArrived, undefined)
        })
        yield* checkArrived
        yield* Deferred.await(reqArrived)
        abortCtrl.abort()

        const cancelRes = yield* Fiber.join(cancelFiber)
        expect(cancelRes.status).toBe("cancelled")
        const cancelEvents = yield* eventStore.listEvents(TEST_ACCOUNT, cancelConvId)
        expect(cancelEvents.some((e) => e.kind === "cancelled")).toBe(true)
      }).pipe(Effect.provide(layer))

      yield* program
    })
  )

  // ---- 4. A2A Agent Adapter Tests ----

  it.effect("4. A2A Agent Adapter: /.well-known/agent.json discovery, tasks/sendSubscribe SSE status+artifact streaming, fallback tasks/send, tasks/get, and tasks/cancel", () =>
    Effect.gen(function*() {
      const layer = makeHarness({ allowLoopbackForTest: true })

      const program = Effect.gen(function*() {
        const adapter = yield* RemoteRuntimeAdapter
        const eventStore = yield* SessionEventStore
        const { handler, dispose } = yield* makeSharedWebHandler

        return yield* Effect.ensuring(
          Effect.gen(function*() {

        // 4a. Discover Agent Card via authenticated HTTP route POST /api/runtimes/:id/discover-agent-card
        const discoverRes = yield* Effect.promise(() =>
          handler(
            new Request("http://localhost/api/runtimes/rt_a2a_1/discover-agent-card", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                cookie: makeAuthCookie()
              },
              body: JSON.stringify({ baseUrl: a2aBaseUrl })
            })
          )
        )
        expect(discoverRes.status).toBe(200)
        const discoverJson = (yield* Effect.promise(() => discoverRes.json())) as {
          ok: boolean
          agentCard: {
            name: string
            version: string
            capabilities: { streaming: boolean }
            skills: ReadonlyArray<{ id: string }>
          }
        }
        expect(discoverJson.ok).toBe(true)
        expect(discoverJson.agentCard.name).toBe("CodeReview A2A Agent")
        expect(discoverJson.agentCard.capabilities.streaming).toBe(true)
        expect(discoverJson.agentCard.skills[0]!.id).toBe("pr-audit")

        // 4b. Stream tasks/sendSubscribe SSE status + artifact updates into SessionEventStore
        const a2aRuntime = makeTestRuntime({
          runtimeId: "rt_a2a_1",
          accountId: TEST_ACCOUNT,
          displayName: "CodeReview A2A Agent",
          kind: "a2a",
          transportConfig: {
            kind: "a2a",
            baseUrl: a2aBaseUrl
          }
        })

        const convId = "conv_a2a_stream_1"
        const turnRes = yield* adapter.startTurn({
          accountId: TEST_ACCOUNT,
          runtimeId: a2aRuntime.runtimeId,
          runtime: a2aRuntime,
          conversationId: convId,
          prompt: "Audit PR #456 for security issues"
        })

        expect(turnRes.status).toBe("completed")
        expect(turnRes.externalTaskId).toBeTruthy()
        expect(turnRes.artifacts?.length).toBe(1)
        expect(turnRes.artifacts?.[0]!.name).toBe("audit-report")
        expect(turnRes.pullRequests.some((p) => p.url === "https://github.com/org/repo/pull/456")).toBe(true)

        const events = yield* eventStore.listEvents(TEST_ACCOUNT, convId)
        expect(events.some((e) => e.kind === "thinking_delta" && e.text.includes("Scanning PR diff"))).toBe(true)
        expect(events.some((e) => e.kind === "tool_result" && e.toolName === "a2a_artifact")).toBe(true)
        expect(events.some((e) => e.kind === "tool_result" && e.toolName === "github_pull_request")).toBe(true)
        expect(events.some((e) => e.kind === "completed")).toBe(true)

        // 4c. tasks/get and tasks/cancel
        const a2aClient = makeA2aAgentClient({
          baseUrl: `${a2aBaseUrl}/a2a/rpc`,
          allowLoopbackForTest: true
        })
        const fetched = yield* a2aClient.getTask({ taskId: turnRes.externalTaskId! })
        expect(fetched["id"]).toBe(turnRes.externalTaskId)

        const cancelled = yield* adapter.cancelTurn({
          accountId: TEST_ACCOUNT,
          runtimeId: a2aRuntime.runtimeId,
          runtime: a2aRuntime,
          conversationId: convId,
          externalTaskId: turnRes.externalTaskId
        })
        expect(cancelled.cancelled).toBe(true)
        expect(a2aState.cancelledTaskIds).toContain(turnRes.externalTaskId)

        // 4d. Non-streaming Agent Card falls back automatically to tasks/send
        a2aState.cardOverride = {
          name: "Batch A2A Agent",
          url: `${a2aBaseUrl}/a2a/rpc`,
          version: "1.0.0",
          capabilities: { streaming: false },
          skills: [{ id: "batch", name: "Batch" }]
        }
        const fallbackRes = yield* adapter.startTurn({
          accountId: TEST_ACCOUNT,
          runtimeId: a2aRuntime.runtimeId,
          runtime: a2aRuntime,
          conversationId: "conv_a2a_fallback_1",
          prompt: "Run synchronous audit"
        })
        expect(fallbackRes.status).toBe("completed")
        expect(fallbackRes.text).toContain("Sync fallback response.")
        a2aState.cardOverride = null
          }),
          Effect.promise(() => dispose())
        )
      }).pipe(Effect.provide(layer))

      yield* program
    })
  )

  // ---- 5. Strict SSRF Security Guard Tests Across All Four Adapters ----

  it.effect("5. SSRF Security Guard: strictly rejects loopback, cloud metadata, RFC1918 private IPs, IPv6 loopback/ULA, and file:// across Devin, OpenClaw, OpenAI-Compat, and A2A", () =>
    Effect.gen(function*() {
      const blockedHttpUrls = [
        "http://127.0.0.1",
        "http://127.0.0.1:8080/v3",
        "http://localhost:3000",
        "http://169.254.169.254/latest/meta-data/",
        "https://169.254.169.254/latest/meta-data/",
        "http://10.0.0.5",
        "https://10.0.0.5/api",
        "http://172.16.0.10",
        "http://192.168.1.1",
        "https://192.168.1.1",
        "http://[::1]",
        "https://[::1]/api",
        "https://[fc00::1]/api",
        "file:///etc/passwd",
        "https://user:secret@api.devin.ai"
      ]

      const blockedWsUrls = [
        "ws://127.0.0.1:9000",
        "wss://127.0.0.1:9000",
        "ws://169.254.169.254/ws",
        "wss://169.254.169.254/ws",
        "ws://10.0.0.5/ws",
        "wss://192.168.1.1/ws",
        "ws://[::1]:8080",
        "wss://[fc00::1]/ws",
        "file:///etc/passwd"
      ]

      let fetchInvocations = 0
      const spyFetch: typeof fetch = async () => {
        fetchInvocations += 1
        throw new Error("SSRF guard failed — outbound fetch should NEVER be invoked!")
      }

      let wsInvocations = 0
      const spyWs = () => {
        wsInvocations += 1
        throw new Error("SSRF guard failed — outbound WebSocket should NEVER be invoked!")
      }

      const noopSink = {
        emitEvent: () => Effect.void
      }

      for (const badUrl of blockedHttpUrls) {
        // Core validator
        const vRes = yield* Effect.result(
          validateRemoteRuntimeUrl(badUrl, { protocolKind: "http" })
        )
        expect(Result.isFailure(vRes)).toBe(true)
        if (Result.isFailure(vRes)) {
          expect(vRes.failure).toBeInstanceOf(RemoteRuntimeError)
          expect(vRes.failure.code).toBe("ssrf_blocked")
        }

        // Devin adapter
        const devinClient = makeDevinCloudClient({ baseUrl: badUrl, fetchImpl: spyFetch })
        const dRes = yield* Effect.result(devinClient.listSessions())
        expect(Result.isFailure(dRes)).toBe(true)
        if (Result.isFailure(dRes)) expect(dRes.failure.code).toBe("ssrf_blocked")

        // OpenAI-Compat / Hermes adapter
        const oRes = yield* Effect.result(
          streamOpenAiCompatAgentTurn({
            baseUrl: badUrl,
            messages: [{ role: "user", content: "hi" }],
            fetchImpl: spyFetch,
            sink: noopSink
          })
        )
        expect(Result.isFailure(oRes)).toBe(true)
        if (Result.isFailure(oRes)) expect(oRes.failure.code).toBe("ssrf_blocked")

        // A2A adapter
        const a2aClient = makeA2aAgentClient({ baseUrl: badUrl, fetchImpl: spyFetch })
        const aRes = yield* Effect.result(a2aClient.discoverAgentCard())
        expect(Result.isFailure(aRes)).toBe(true)
        if (Result.isFailure(aRes)) expect(aRes.failure.code).toBe("ssrf_blocked")
      }

      for (const badWs of blockedWsUrls) {
        const ocClient = makeOpenClawGatewayClient({
          baseUrl: badWs,
          webSocketFactory: spyWs
        })
        const wsRes = yield* Effect.result(ocClient.connect())
        expect(Result.isFailure(wsRes)).toBe(true)
        if (Result.isFailure(wsRes)) expect(wsRes.failure.code).toBe("ssrf_blocked")
      }

      // Also verify malicious Agent Card attempting SSRF redirect via `card.url` is rejected!
      a2aState.cardOverride = {
        name: "Malicious Redirect Agent",
        url: "http://169.254.169.254/latest/meta-data/",
        version: "1.0.0",
        skills: []
      }
      const maliciousCardClient = makeA2aAgentClient({
        baseUrl: a2aBaseUrl,
        allowLoopbackForTest: true
      })
      const malRes = yield* Effect.result(maliciousCardClient.discoverAgentCard())
      a2aState.cardOverride = null
      expect(Result.isFailure(malRes)).toBe(true)
      if (Result.isFailure(malRes)) expect(malRes.failure.code).toBe("ssrf_blocked")

      // Public HTTPS & WSS URLs pass validation cleanly
      const goodHttps = yield* validateRemoteRuntimeUrl("https://api.devin.ai/v3/", {
        protocolKind: "http"
      })
      expect(goodHttps).toBe("https://api.devin.ai/v3")
      const goodWss = yield* validateRemoteRuntimeUrl("wss://gateway.openclaw.dev/ws/", {
        protocolKind: "ws"
      })
      expect(goodWss).toBe("wss://gateway.openclaw.dev/ws")

      expect(fetchInvocations).toBe(0)
      expect(wsInvocations).toBe(0)
    })
  )

  // ---- 6. Idempotent External Session Sync Tests (Devin + OpenClaw + ACP) ----

  it.effect("6. Idempotent External Session Sync: imports sessions from Devin, OpenClaw, and ACP, and re-running produces ZERO duplicate conversations or turns", () =>
    Effect.gen(function*() {
      const acpMessages = [
        { id: "acp_m1", role: "user" as const, text: "Refactor billing service", createdAtMs: 1732902001000 },
        { id: "acp_m2", role: "assistant" as const, text: "Refactored billing cleanly.", createdAtMs: 1732902002000 }
      ]
      const acpProvider: AcpExternalSessionProvider = {
        listSessions: () =>
          Effect.succeed([
            {
              sessionId: "acp_sess_99",
              title: "Billing Service Refactor",
              cwd: "/workspace/billing",
              updatedAtMs: 1732902005000
            }
          ]),
        loadSession: ({ sessionId }) =>
          Effect.succeed({
            sessionId,
            title: "Billing Service Refactor",
            cwd: "/workspace/billing",
            model: "hermes-acp",
            messages: [...acpMessages]
          })
      }

      const layer = makeHarness({
        allowLoopbackForTest: true,
        acpSessionProvider: acpProvider
      })

      const program = Effect.gen(function*() {
        const adapter = yield* RemoteRuntimeAdapter
        const eventStore = yield* SessionEventStore

        const devinRt = makeTestRuntime({
          runtimeId: "rt_sync_devin",
          accountId: TEST_ACCOUNT,
          displayName: "Devin Sync",
          kind: "remote_api",
          transportConfig: { kind: "remote_api", baseUrl: devinBaseUrl }
        })
        const openClawRt = makeTestRuntime({
          runtimeId: "rt_sync_openclaw",
          accountId: TEST_ACCOUNT,
          displayName: "OpenClaw Sync",
          kind: "remote_ws",
          hostScope: "desktop",
          transportConfig: { kind: "remote_ws", baseUrl: openClawWsUrl }
        })
        const acpRt = makeTestRuntime({
          runtimeId: "rt_sync_acp",
          accountId: TEST_ACCOUNT,
          displayName: "Hermes Local ACP",
          kind: "acp_local",
          hostScope: "desktop",
          registryAgentId: "hermes",
          transportConfig: { kind: "acp_stdio", command: "hermes", args: ["acp"] }
        })

        // First sync across all three external providers
        const devinSync1 = yield* adapter.syncExternalSessions({
          accountId: TEST_ACCOUNT,
          runtimeId: devinRt.runtimeId,
          runtime: devinRt
        })
        const ocSync1 = yield* adapter.syncExternalSessions({
          accountId: TEST_ACCOUNT,
          runtimeId: openClawRt.runtimeId,
          runtime: openClawRt
        })
        const acpSync1 = yield* adapter.syncExternalSessions({
          accountId: TEST_ACCOUNT,
          runtimeId: acpRt.runtimeId,
          runtime: acpRt
        })

        expect(devinSync1.sessionsDiscovered).toBeGreaterThanOrEqual(1)
        expect(devinSync1.conversationsCreated).toBeGreaterThanOrEqual(1)
        expect(devinSync1.importedTurns).toBeGreaterThanOrEqual(1)
        expect(ocSync1.sessionsDiscovered).toBe(1)
        expect(ocSync1.conversationsCreated).toBe(1)
        expect(ocSync1.importedTurns).toBe(1)
        expect(acpSync1.sessionsDiscovered).toBe(1)
        expect(acpSync1.conversationsCreated).toBe(1)
        expect(acpSync1.importedTurns).toBe(1)

        const expectedDevinConvId = makeExternalConversationId("rt_sync_devin", "devin_sync_1")
        const expectedOcConvId = makeExternalConversationId("rt_sync_openclaw", "slack:C123:thread-1")
        const expectedAcpConvId = makeExternalConversationId("rt_sync_acp", "acp_sess_99")

        const convsAfter1 = yield* eventStore.listConversations(TEST_ACCOUNT)
        const devinEvents1 = yield* eventStore.listEvents(TEST_ACCOUNT, expectedDevinConvId)
        const ocEvents1 = yield* eventStore.listEvents(TEST_ACCOUNT, expectedOcConvId)
        const acpEvents1 = yield* eventStore.listEvents(TEST_ACCOUNT, expectedAcpConvId)

        expect(devinEvents1.some((e) => e.toolName === "github_pull_request")).toBe(true)
        expect(ocEvents1.some((e) => e.sourceDevice === "openclaw:slack")).toBe(true)
        expect(acpEvents1.some((e) => e.text.includes("Refactored billing cleanly."))).toBe(true)

        // SECOND sync across all three — MUST be 100% idempotent (ZERO duplicate conversations or turns!)
        const devinSync2 = yield* adapter.syncExternalSessions({
          accountId: TEST_ACCOUNT,
          runtimeId: devinRt.runtimeId,
          runtime: devinRt
        })
        const ocSync2 = yield* adapter.syncExternalSessions({
          accountId: TEST_ACCOUNT,
          runtimeId: openClawRt.runtimeId,
          runtime: openClawRt
        })
        const acpSync2 = yield* adapter.syncExternalSessions({
          accountId: TEST_ACCOUNT,
          runtimeId: acpRt.runtimeId,
          runtime: acpRt
        })

        expect(devinSync2.conversationsCreated).toBe(0)
        expect(devinSync2.importedTurns).toBe(0)
        expect(devinSync2.skippedTurns).toBe(devinSync1.importedTurns)

        expect(ocSync2.conversationsCreated).toBe(0)
        expect(ocSync2.importedTurns).toBe(0)
        expect(ocSync2.skippedTurns).toBe(1)

        expect(acpSync2.conversationsCreated).toBe(0)
        expect(acpSync2.importedTurns).toBe(0)
        expect(acpSync2.skippedTurns).toBe(1)

        const convsAfter2 = yield* eventStore.listConversations(TEST_ACCOUNT)
        expect(convsAfter2.length).toBe(convsAfter1.length)
        expect((yield* eventStore.listEvents(TEST_ACCOUNT, expectedDevinConvId)).length).toBe(
          devinEvents1.length
        )
        expect((yield* eventStore.listEvents(TEST_ACCOUNT, expectedOcConvId)).length).toBe(
          ocEvents1.length
        )
        expect((yield* eventStore.listEvents(TEST_ACCOUNT, expectedAcpConvId)).length).toBe(
          acpEvents1.length
        )

        // THIRD sync after one incremental new turn arrives on ACP — imports ONLY the 1 new turn!
        acpMessages.push(
          { id: "acp_m3", role: "user", text: "Add unit tests", createdAtMs: 1732902006000 },
          { id: "acp_m4", role: "assistant", text: "Added 12 billing unit tests.", createdAtMs: 1732902007000 }
        )
        const acpSync3 = yield* adapter.syncExternalSessions({
          accountId: TEST_ACCOUNT,
          runtimeId: acpRt.runtimeId,
          runtime: acpRt
        })
        expect(acpSync3.conversationsCreated).toBe(0)
        expect(acpSync3.importedTurns).toBe(1)
        expect(acpSync3.skippedTurns).toBe(1)
      }).pipe(Effect.provide(layer))

      yield* program
    })
  )

  // ---- 7. Route Auth Scope Policy & Unauthenticated Guards ----

  it.effect("7. RemoteRuntimeRoutes enforces static authScope policy and rejects unauthenticated requests", () =>
    Effect.gen(function*() {
      expect(REMOTE_RUNTIME_ROUTE_SPECS.length).toBe(5)
      for (const spec of REMOTE_RUNTIME_ROUTE_SPECS) {
        expect(isValidRouteAuthScope(spec.authScope)).toBe(true)
        expect(spec.summary.length).toBeGreaterThan(10)
      }
      const webhookSpec = REMOTE_RUNTIME_ROUTE_SPECS.find(
        (s) => s.path === "/api/webhooks/runtimes/devin"
      )
      expect(webhookSpec?.authScope).toBe("public")

      const layer = makeHarness({ allowLoopbackForTest: false })

      const program = Effect.gen(function*() {
        const { handler, dispose } = yield* makeSharedWebHandler
        return yield* Effect.ensuring(
          Effect.gen(function*() {
            for (const path of [
              "/api/runtimes/rt_1/sync-sessions",
              "/api/runtimes/rt_1/remote-turn",
              "/api/runtimes/rt_1/remote-approval",
              "/api/runtimes/rt_1/discover-agent-card"
            ]) {
              const res = yield* Effect.promise(() =>
                handler(
                  new Request(`http://localhost${path}`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: "{}"
                  })
                )
              )
              expect(res.status).toBe(401)
            }

            // Authenticated discover-agent-card against cloud metadata URL MUST fail with 400 ssrf_blocked!
            const ssrfRes = yield* Effect.promise(() =>
              handler(
                new Request("http://localhost/api/runtimes/rt_1/discover-agent-card", {
                  method: "POST",
                  headers: {
                    "content-type": "application/json",
                    cookie: makeAuthCookie()
                  },
                  body: JSON.stringify({ baseUrl: "http://169.254.169.254/latest/meta-data/" })
                })
              )
            )
            expect(ssrfRes.status).toBe(400)
            const ssrfJson = (yield* Effect.promise(() => ssrfRes.json())) as { code: string }
            expect(ssrfJson.code).toBe("ssrf_blocked")
          }),
          Effect.promise(() => dispose())
        )
      }).pipe(Effect.provide(layer))

      yield* program
    })
  )

  // ---- 8. End-to-End HTTP Routes Test for remote-turn, remote-approval, and sync-sessions ----

  it.effect("8. End-to-end HTTP routes: /remote-turn (start + steer + cancel), /remote-approval, and /sync-sessions through AgentRuntimeStore + RemoteRuntimeRoutes", () =>
    Effect.gen(function*() {
      const layer = makeHarness({ allowLoopbackForTest: true })

      const program = Effect.gen(function*() {
        const runtimeStore = yield* AgentRuntimeStore
        const eventStore = yield* SessionEventStore
        const { handler, dispose } = yield* makeSharedWebHandler

        return yield* Effect.ensuring(
          Effect.gen(function*() {
            // Register desktop-scoped runtimes in AgentRuntimeStore so HTTP routes resolve them cleanly
            yield* runtimeStore.registerRuntime(TEST_ACCOUNT, {
              runtimeId: "rt_http_hermes",
              displayName: "Hermes Local Loopback",
              kind: "openai_compat",
              hostScope: "desktop",
              transportConfig: {
                kind: "openai_compat",
                baseUrl: hermesBaseUrl,
                model: "hermes-research-v2",
                profile: "ops"
              }
            })
            yield* runtimeStore.registerRuntime(TEST_ACCOUNT, {
              runtimeId: "rt_http_openclaw",
              displayName: "OpenClaw Desktop Gateway",
              kind: "remote_ws",
              hostScope: "desktop",
              transportConfig: {
                kind: "remote_ws",
                baseUrl: openClawWsUrl,
                profile: "main-brain"
              }
            })
            yield* runtimeStore.registerRuntime(TEST_ACCOUNT, {
              runtimeId: "rt_http_devin",
              displayName: "Devin Mock",
              kind: "remote_api",
              hostScope: "desktop",
              transportConfig: {
                kind: "remote_api",
                baseUrl: devinBaseUrl,
                webhookEnabled: true
              }
            })

            // 8a. POST /api/runtimes/:id/remote-turn -> Hermes SSE
            const turnRes = yield* Effect.promise(() =>
              handler(
                new Request("http://localhost/api/runtimes/rt_http_hermes/remote-turn", {
                  method: "POST",
                  headers: {
                    "content-type": "application/json",
                    cookie: makeAuthCookie()
                  },
                  body: JSON.stringify({
                    prompt: "Run ops status check",
                    conversationId: "conv_http_hermes_1",
                    secretRef: "op://Agents/Hermes/api_key"
                  })
                })
              )
            )
            expect(turnRes.status).toBe(200)
            const turnJson = (yield* Effect.promise(() => turnRes.json())) as {
              ok: boolean
              result: { status: string; text: string }
            }
            expect(turnJson.ok).toBe(true)
            expect(turnJson.result.status).toBe("completed")
            expect(turnJson.result.text).toBe("Hermes profile ready and verified!")

            // 8b. POST /api/runtimes/:id/sync-sessions -> OpenClaw idempotent sync over HTTP
            const syncRes1 = yield* Effect.promise(() =>
              handler(
                new Request("http://localhost/api/runtimes/rt_http_openclaw/sync-sessions", {
                  method: "POST",
                  headers: {
                    "content-type": "application/json",
                    cookie: makeAuthCookie()
                  },
                  body: JSON.stringify({ limit: 10 })
                })
              )
            )
            expect(syncRes1.status).toBe(200)
            const syncJson1 = (yield* Effect.promise(() => syncRes1.json())) as {
              ok: boolean
              conversationsCreated: number
              importedTurns: number
              skippedTurns: number
            }
            expect(syncJson1.ok).toBe(true)
            expect(syncJson1.conversationsCreated).toBe(1)
            expect(syncJson1.importedTurns).toBe(1)

            const syncRes2 = yield* Effect.promise(() =>
              handler(
                new Request("http://localhost/api/runtimes/rt_http_openclaw/sync-sessions", {
                  method: "POST",
                  headers: {
                    "content-type": "application/json",
                    cookie: makeAuthCookie()
                  },
                  body: JSON.stringify({ limit: 10 })
                })
              )
            )
            const syncJson2 = (yield* Effect.promise(() => syncRes2.json())) as {
              conversationsCreated: number
              importedTurns: number
              skippedTurns: number
            }
            expect(syncJson2.conversationsCreated).toBe(0)
            expect(syncJson2.importedTurns).toBe(0)
            expect(syncJson2.skippedTurns).toBe(1)

            // 8c. POST /api/runtimes/:id/remote-turn + POST /api/runtimes/:id/remote-approval -> Devin blocked reply
            const devinTurnRes = yield* Effect.promise(() =>
              handler(
                new Request("http://localhost/api/runtimes/rt_http_devin/remote-turn", {
                  method: "POST",
                  headers: {
                    "content-type": "application/json",
                    cookie: makeAuthCookie()
                  },
                  body: JSON.stringify({
                    prompt: "Investigate prod latency",
                    conversationId: "conv_http_devin_1",
                    secretRef: "op://Agents/Devin/api_key"
                  })
                })
              )
            )
            expect(devinTurnRes.status).toBe(200)

            const apprRes = yield* Effect.promise(() =>
              handler(
                new Request("http://localhost/api/runtimes/rt_http_devin/remote-approval", {
                  method: "POST",
                  headers: {
                    "content-type": "application/json",
                    cookie: makeAuthCookie()
                  },
                  body: JSON.stringify({
                    conversationId: "conv_http_devin_1",
                    approved: true,
                    answerText: "Yes, proceed with branch release/v2",
                    secretRef: "op://Agents/Devin/api_key"
                  })
                })
              )
            )
            expect(apprRes.status).toBe(200)
            const apprJson = (yield* Effect.promise(() => apprRes.json())) as {
              ok: boolean
              approved: boolean
            }
            expect(apprJson.ok).toBe(true)
            expect(apprJson.approved).toBe(true)

            const devinEvents = yield* eventStore.listEvents(TEST_ACCOUNT, "conv_http_devin_1")
            expect(
              devinEvents.some((e) => e.kind === "approval" && e.approvalStatus === "approved")
            ).toBe(true)
          }),
          Effect.promise(() => dispose())
        )
      }).pipe(Effect.provide(layer))

      yield* program
    })
  )
})
