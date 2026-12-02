import crypto from "node:crypto"
import http from "node:http"
import type { AddressInfo } from "node:net"
import type { Duplex } from "node:stream"

import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"

import {
  ACP_CONNECTION_ID_HEADER,
  ACP_ERROR_CODES,
  ACP_SESSION_ID_HEADER,
  ACP_V1_METHODS,
  ACP_V1_VERSION,
  ACP_V2_METHODS,
  ACP_V2_VERSION,
  AGENT_METHODS,
  AcpAuthRequiredError,
  AcpCancelledError,
  AcpProtocolError,
  AcpSchemaV1,
  AcpSchemaV2,
  AcpTimeoutError,
  AcpTransportError,
  CLIENT_METHODS,
  PROTOCOL_METHODS,
  PROXY_METHODS,
  buildInitializeParams,
  createAcpEventNormalizer,
  encodeMcpServerForGeneration,
  encodeSetConfigOptionParams,
  envArrayToMap,
  envMapToArray,
  makeAcpClient,
  makeAcpHttpStreamTransport,
  makeAcpStdioTransport,
  makeAcpWebSocketTransport,
  makeMemoryAcpTransportPair,
  negotiateProtocolVersion,
  normalizeAcpSessionUpdate,
  normalizeInitializeResponse,
  normalizeNoticeUpdate,
  resolveAuthLoginMethod,
  resolveAuthLogoutMethod,
  type JsonRpcMessage,
  type JsonRpcRequest
} from "../acp/index.ts"
import {
  CC_EV_APPROVAL,
  CC_EV_CANCELLED,
  CC_EV_COMPLETED,
  CC_EV_FAILED,
  CC_EV_STARTED,
  CC_EV_TEXT_DELTA,
  CC_EV_THINKING_DELTA,
  CC_EV_TOOL_CALL,
  CC_EV_TOOL_PROGRESS,
  CC_EV_TOOL_RESULT,
  CC_EV_UNKNOWN,
  CC_EV_USAGE,
  CC_EV_USER_MESSAGE,
  PROVIDER_USAGE_LIMIT_TOOL_NAME
} from "@openagentsinc/shared/provider-adapter-core.ts"

// ---- RFC 6455 Minimal Local Test WebSocket Server Helpers ----

const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

const encodeWsFrame = (opcode: number, payload: Buffer): Buffer => {
  const len = payload.byteLength
  if (len < 126) {
    return Buffer.concat([Buffer.from([0x80 | opcode, len]), payload])
  }
  if (len < 65536) {
    const header = Buffer.alloc(4)
    header[0] = 0x80 | opcode
    header[1] = 126
    header.writeUInt16BE(len, 2)
    return Buffer.concat([header, payload])
  }
  const header = Buffer.alloc(10)
  header[0] = 0x80 | opcode
  header[1] = 127
  header.writeBigUInt64BE(BigInt(len), 2)
  return Buffer.concat([header, payload])
}

const sendWsText = (socket: Duplex, text: string): void => {
  socket.write(encodeWsFrame(0x1, Buffer.from(text, "utf8")))
}

const sendWsBinary = (socket: Duplex, data: Buffer): void => {
  socket.write(encodeWsFrame(0x2, data))
}

const createWsFrameParser = (
  onFrame: (opcode: number, payload: Buffer) => void
): ((chunk: Buffer) => void) => {
  let buf: Buffer = Buffer.alloc(0)
  return (chunk: Buffer) => {
    buf = buf.byteLength === 0 ? chunk : Buffer.concat([buf, chunk])
    while (buf.byteLength >= 2) {
      const b0 = buf[0]!
      const b1 = buf[1]!
      const opcode = b0 & 0x0f
      const masked = (b1 & 0x80) !== 0
      let payloadLen = b1 & 0x7f
      let offset = 2
      if (payloadLen === 126) {
        if (buf.byteLength < 4) return
        payloadLen = buf.readUInt16BE(2)
        offset = 4
      } else if (payloadLen === 127) {
        if (buf.byteLength < 10) return
        payloadLen = Number(buf.readBigUInt64BE(2))
        offset = 10
      }
      const maskBytes = masked ? 4 : 0
      if (buf.byteLength < offset + maskBytes + payloadLen) return
      let payload = Buffer.from(buf.subarray(offset + maskBytes, offset + maskBytes + payloadLen))
      if (masked) {
        const mask = buf.subarray(offset, offset + 4)
        for (let i = 0; i < payload.byteLength; i += 1) {
          payload[i] = payload[i]! ^ mask[i % 4]!
        }
      }
      buf = buf.subarray(offset + maskBytes + payloadLen)
      onFrame(opcode, payload)
    }
  }
}

const readHttpBody = (req: http.IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Array<Buffer> = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
  })

// =============================================================================
// 1. Codegen Verification & v1/v2 Schema Round-Trips + Compat Layer
// =============================================================================

describe("ACP v1 + v2 Codegen, Schemas, and Compat Layer", () => {
  it("exports complete official v1 and v2 method constants and versions", () => {
    expect(ACP_V1_VERSION).toBe(1)
    expect(ACP_V2_VERSION).toBe(2)

    expect(AGENT_METHODS.initialize).toBe("initialize")
    expect(AGENT_METHODS.authenticate).toBe("authenticate")
    expect(AGENT_METHODS.auth_login).toBe("auth/login")
    expect(AGENT_METHODS.logout).toBe("logout")
    expect(AGENT_METHODS.auth_logout).toBe("auth/logout")
    expect(AGENT_METHODS.auth_status).toBe("auth/status")
    expect(AGENT_METHODS.session_new).toBe("session/new")
    expect(AGENT_METHODS.session_load).toBe("session/load")
    expect(AGENT_METHODS.session_resume).toBe("session/resume")
    expect(AGENT_METHODS.session_list).toBe("session/list")
    expect(AGENT_METHODS.session_fork).toBe("session/fork")
    expect(AGENT_METHODS.session_archive).toBe("session/archive")
    expect(AGENT_METHODS.session_unarchive).toBe("session/unarchive")
    expect(AGENT_METHODS.session_delete).toBe("session/delete")
    expect(AGENT_METHODS.session_close).toBe("session/close")
    expect(AGENT_METHODS.session_set_title).toBe("session/set_title")
    expect(AGENT_METHODS.session_set_config_option).toBe("session/set_config_option")
    expect(AGENT_METHODS.session_prompt).toBe("session/prompt")
    expect(AGENT_METHODS.session_cancel).toBe("session/cancel")
    expect(AGENT_METHODS.tool_call_cancel).toBe("tool_call/cancel")

    expect(CLIENT_METHODS.session_request_permission).toBe("session/request_permission")
    expect(CLIENT_METHODS.session_update).toBe("session/update")
    expect(CLIENT_METHODS.elicitation_create).toBe("elicitation/create")
    expect(CLIENT_METHODS.elicitation_complete).toBe("elicitation/complete")
    expect(CLIENT_METHODS.mcp_message).toBe("mcp/message")
    expect(CLIENT_METHODS.fs_read_text_file).toBe("fs/read_text_file")
    expect(CLIENT_METHODS.fs_write_text_file).toBe("fs/write_text_file")
    expect(CLIENT_METHODS.terminal_create).toBe("terminal/create")

    expect(PROTOCOL_METHODS.cancel_request).toBe("$/cancel_request")
    expect(PROXY_METHODS.proxy_initialize).toBe("proxy/initialize")
    expect(PROXY_METHODS.proxy_successor).toBe("proxy/successor")

    expect(ACP_V1_METHODS.agent.authenticate).toBe("authenticate")
    expect(ACP_V2_METHODS.agent.auth_login).toBe("auth/login")
  })

  it("round-trip decodes and encodes ACP v1 schemas", () => {
    const initReq = Schema.decodeUnknownSync(AcpSchemaV1.InitializeRequest)({
      protocolVersion: 1,
      clientInfo: { name: "openagents", version: "1.0.0" },
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: true },
        terminal: true
      }
    })
    expect(Schema.encodeSync(AcpSchemaV1.InitializeRequest)(initReq)).toEqual(initReq)

    const authTerminal = Schema.decodeUnknownSync(AcpSchemaV1.AuthMethodTerminal)({
      id: "cli-login",
      name: "CLI Login",
      args: ["--login"],
      env: { API_BASE: "https://example.test" }
    })
    expect(authTerminal.env?.["API_BASE"]).toBe("https://example.test")

    const update = Schema.decodeUnknownSync(AcpSchemaV1.SessionUpdate)({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Hello from v1" }
    })
    expect(Schema.encodeSync(AcpSchemaV1.SessionUpdate)(update)).toEqual(update)

    const setSelect = Schema.decodeUnknownSync(AcpSchemaV1.SetSessionConfigOptionRequest)({
      sessionId: "sess-1",
      configId: "model",
      value: "sonnet"
    })
    expect(setSelect.value).toBe("sonnet")

    const setBool = Schema.decodeUnknownSync(AcpSchemaV1.SetSessionConfigOptionRequest)({
      sessionId: "sess-1",
      configId: "thinking",
      type: "boolean",
      value: true
    })
    expect(setBool.value).toBe(true)
  })

  it("round-trip decodes and encodes ACP v2 schemas including forward-compatible open unions", () => {
    const initReq = Schema.decodeUnknownSync(AcpSchemaV2.InitializeRequest)({
      protocolVersion: 2,
      info: { name: "openagents", version: "2.0.0" },
      capabilities: {
        auth: { terminal: {} }
      }
    })
    expect(Schema.encodeSync(AcpSchemaV2.InitializeRequest)(initReq)).toEqual(initReq)

    const authTerminal = Schema.decodeUnknownSync(AcpSchemaV2.AuthMethodTerminal)({
      methodId: "cli-login",
      name: "CLI Login",
      env: [{ name: "TOKEN", value: "abc" }]
    })
    expect(authTerminal.env?.[0]?.name).toBe("TOKEN")

    const knownUpdate = Schema.decodeUnknownSync(AcpSchemaV2.SessionUpdate)({
      sessionUpdate: "agent_message_chunk",
      messageId: "msg-1",
      content: { type: "text", text: "Hello from v2" }
    })
    expect(Schema.encodeSync(AcpSchemaV2.SessionUpdate)(knownUpdate)).toEqual(knownUpdate)

    // Forward-compatible unknown variant passes open union
    const futureUpdate = Schema.decodeUnknownSync(AcpSchemaV2.SessionUpdate)({
      sessionUpdate: "_vendor_future_event",
      customField: 42
    })
    expect(futureUpdate.sessionUpdate).toBe("_vendor_future_event")

    // Known discriminator missing required field (`messageId`) MUST NOT fall into "other"
    expect(() =>
      Schema.decodeUnknownSync(AcpSchemaV2.SessionUpdate)({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "missing messageId" }
      })
    ).toThrow()
  })

  it("normalizes v1 <-> v2 differences in compat.ts", () => {
    expect(resolveAuthLoginMethod(1)).toBe("authenticate")
    expect(resolveAuthLoginMethod(2)).toBe("auth/login")
    expect(resolveAuthLogoutMethod(1)).toBe("logout")
    expect(resolveAuthLogoutMethod(2)).toBe("auth/logout")

    expect(negotiateProtocolVersion(65535, [1, 2])).toBe(2)
    expect(negotiateProtocolVersion(1, [1, 2])).toBe(1)
    expect(negotiateProtocolVersion(0, [1, 2])).toBeNull()

    const arr = envMapToArray({ A: "1", B: "2" })
    expect(envArrayToMap(arr)).toEqual({ A: "1", B: "2" })

    const v1Init = normalizeInitializeResponse({
      protocolVersion: 1,
      agentInfo: { name: "legacy-agent", version: "0.9" },
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: true, audio: false, embeddedContext: true },
        mcpCapabilities: { http: true, sse: true, acp: false },
        sessionCapabilities: { list: {}, fork: {}, close: {}, delete: {} }
      },
      authMethods: [
        { type: "terminal", id: "term", name: "Term", env: { FOO: "bar" } }
      ]
    })
    expect(v1Init.generation).toBe(1)
    expect(v1Init.agentInfo?.name).toBe("legacy-agent")
    expect(v1Init.agentCapabilities.loadSession).toBe(true)
    expect(v1Init.agentCapabilities.prompt.image).toBe(true)
    expect(v1Init.agentCapabilities.session.fork).toBe(true)
    expect(v1Init.authMethods[0]?.type).toBe("terminal")
    if (v1Init.authMethods[0]?.type === "terminal") {
      expect(v1Init.authMethods[0].env).toEqual({ FOO: "bar" })
    }

    const v2Init = normalizeInitializeResponse({
      protocolVersion: 2,
      info: { name: "modern-agent", version: "2.0" },
      capabilities: {
        session: {
          prompt: { image: {}, embeddedContext: {} },
          mcp: { stdio: {}, http: {}, acp: {} },
          fork: {},
          archive: {},
          delete: {}
        },
        providers: {}
      },
      authMethods: [
        {
          type: "terminal",
          methodId: "term2",
          name: "Term v2",
          env: [{ name: "KEY", value: "VAL" }]
        }
      ]
    })
    expect(v2Init.generation).toBe(2)
    expect(v2Init.agentInfo?.name).toBe("modern-agent")
    expect(v2Init.agentCapabilities.session.archive).toBe(true)
    expect(v2Init.agentCapabilities.mcp.acp).toBe(true)
    expect(v2Init.agentCapabilities.providers).toBe(true)
    if (v2Init.authMethods[0]?.type === "terminal") {
      expect(v2Init.authMethods[0].id).toBe("term2")
      expect(v2Init.authMethods[0].env).toEqual({ KEY: "VAL" })
    }

    expect(buildInitializeParams({ protocolVersion: 1 }, 1)).not.toHaveProperty("info")
    expect(buildInitializeParams({ protocolVersion: 2 }, 2)).not.toHaveProperty("clientInfo")
    expect(encodeMcpServerForGeneration({ name: "m", command: "node", env: { X: "1" } }, 1)).not.toHaveProperty("type")
    expect(encodeMcpServerForGeneration({ name: "m", command: "node", env: { X: "1" } }, 2)["type"]).toBe("stdio")
    expect(encodeSetConfigOptionParams({ sessionId: "s", configId: "m", value: "fast" }, 1)).not.toHaveProperty("type")
    expect(encodeSetConfigOptionParams({ sessionId: "s", configId: "m", value: "fast" }, 2)["type"]).toBe("id")
    expect(normalizeNoticeUpdate({ sessionUpdate: "notice", severity: "warning", title: "Heads up" })).toEqual({
      sessionUpdate: "notice",
      severity: "warning",
      title: "Heads up"
    })
  })
})

// =============================================================================
// 2. AcpClient over Real AcpStdioTransport (Subprocess)
// =============================================================================

describe("AcpStdioTransport + AcpClient over real child process", () => {
  const MOCK_STDIO_AGENT = `
const readline = require("node:readline");
process.stderr.write("agent-boot-stderr-line\\n");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write("\\n   \\n"); // Blank lines must be ignored cleanly
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 2,
        info: { name: "stdio-mock", version: "2.0.0" },
        capabilities: { session: {} }
      }
    });
  } else if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess-stdio-1" } });
  } else if (msg.method === "session/prompt") {
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: msg.params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          messageId: "m1",
          content: { type: "text", text: "hello é中文 😀" }
        }
      }
    });
    send({ jsonrpc: "2.0", id: msg.id, result: { messageId: "m1" } });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: msg.params.sessionId,
        update: { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" }
      }
    });
  } else if (msg.method === "session/close") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method === "_test/oversized") {
    send({ jsonrpc: "2.0", id: msg.id, result: { pad: "x".repeat(4096) } });
  }
});
`

  it("runs initialize -> session.new -> promptUntilIdle -> close, captures stderr, and shuts down cleanly", async () => {
    const receivedUpdates: Array<string> = []
    let capturedStderr = ""

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const transport = yield* makeAcpStdioTransport({
            command: process.execPath,
            args: ["-e", MOCK_STDIO_AGENT],
            maxStderrBytes: 1024
          })
          expect(transport.pid).toBeTypeOf("number")

          const client = yield* makeAcpClient(transport, {
            onSessionUpdate: (ev) => {
              receivedUpdates.push(ev.update.sessionUpdate)
            }
          })

          const init = yield* client.initialize({
            clientInfo: { name: "oa-test", version: "1.0.0" }
          })
          expect(init.protocolVersion).toBe(2)
          expect(init.agentInfo?.name).toBe("stdio-mock")

          const sess = yield* client.session.new({ cwd: "/tmp" })
          expect(sess.sessionId).toBe("sess-stdio-1")

          const turn = yield* client.session.promptUntilIdle({
            sessionId: sess.sessionId,
            prompt: [{ type: "text", text: "hi" }]
          })
          expect(turn.messageId).toBe("m1")
          expect(turn.stopReason).toBe("end_turn")

          yield* client.session.close({ sessionId: sess.sessionId })
          capturedStderr = transport.getStderr()
        })
      )
    )

    expect(receivedUpdates).toContain("agent_message_chunk")
    expect(receivedUpdates).toContain("state_update")
    expect(capturedStderr).toContain("agent-boot-stderr-line")
  })

  it("enforces MAX_LINE_BYTES guard and rejects oversized frames cleanly", async () => {
    const exit = await Effect.runPromise(
      Effect.exit(
        Effect.scoped(
          Effect.gen(function* () {
            const transport = yield* makeAcpStdioTransport({
              command: process.execPath,
              args: ["-e", MOCK_STDIO_AGENT],
              maxLineBytes: 512
            })
            const client = yield* makeAcpClient(transport)
            yield* client.initialize()
            return yield* client.request("_test/oversized", {})
          })
        )
      )
    )

    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) {
      const err = exit.cause.reasons[0]
      expect(err?._tag).toBe("Fail")
      if (err?._tag === "Fail") {
        expect(err.error).toBeInstanceOf(AcpTransportError)
        expect(err.error.message).toContain("MAX_LINE_BYTES")
      }
    }
  })

  it("bounds stderr ring capture to maxStderrBytes", async () => {
    const stderrScript = `
      process.stderr.write("A".repeat(100) + "TAIL_MARKER");
      const rl = require("node:readline").createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        process.stdout.write(JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: { protocolVersion: 2, info: { name: "ring", version: "1.0" } }
        }) + "\\n");
      });
    `
    const captured = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const transport = yield* makeAcpStdioTransport({
            command: process.execPath,
            args: ["-e", stderrScript],
            maxStderrBytes: 32
          })
          const client = yield* makeAcpClient(transport)
          yield* client.initialize()
          return transport.getStderr()
        })
      )
    )
    expect(Buffer.byteLength(captured, "utf8")).toBeLessThanOrEqual(32)
    expect(captured).toContain("TAIL_MARKER")
  })
})

// =============================================================================
// 3. AcpClient over Real Local HTTP Server (AcpHttpStreamTransport)
// =============================================================================

describe("AcpHttpStreamTransport + AcpClient over real local HTTP server", () => {
  it("implements RFD POST 200/202, connection & session SSE, Cookie jar, Last-Event-ID resume, permission round-trip, and DELETE /acp", async () => {
    const connId = "conn-http-42"
    let connSseRes: http.ServerResponse | null = null
    let sessionSseRes: http.ServerResponse | null = null
    let sessionSseConnectCount = 0
    let observedLastEventId: string | undefined
    let deleteReceived = false
    let permissionResponseSessionHeader: string | undefined
    const observedCookies: Array<string | undefined> = []
    let pendingPermissionPromptId: string | number | null = null

    const server = http.createServer(async (req, res) => {
      if (req.url !== "/acp") {
        res.writeHead(404).end()
        return
      }

      if (req.method === "GET") {
        observedCookies.push(req.headers.cookie)
        expect(req.headers["accept"]).toContain("text/event-stream")
        expect(req.headers[ACP_CONNECTION_ID_HEADER.toLowerCase()]).toBe(connId)

        const sid = req.headers[ACP_SESSION_ID_HEADER.toLowerCase()]
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive"
        })
        res.write(": connected\n\n")

        if (typeof sid === "string" && sid.length > 0) {
          sessionSseConnectCount += 1
          sessionSseRes = res
          const lastId = req.headers["last-event-id"]
          if (typeof lastId === "string") {
            observedLastEventId = lastId
            // Replay missed event ev-2 + permission request after SSE reconnect!
            res.write(
              `id: ev-2\ndata: ${JSON.stringify({
                jsonrpc: "2.0",
                method: "session/update",
                params: {
                  sessionId: sid,
                  update: {
                    sessionUpdate: "agent_message_chunk",
                    messageId: "m-http",
                    content: { type: "text", text: " world" }
                  }
                }
              })}\n\n`
            )
            res.write(
              `id: ev-3\ndata: ${JSON.stringify({
                jsonrpc: "2.0",
                id: "perm-99",
                method: "session/request_permission",
                params: {
                  sessionId: sid,
                  title: "Run tests",
                  toolCall: { toolCallId: "tc-1", title: "pnpm test" },
                  options: [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }]
                }
              })}\n\n`
            )
          }
        } else {
          connSseRes = res
        }
        return
      }

      if (req.method === "DELETE") {
        observedCookies.push(req.headers.cookie)
        if (req.headers[ACP_CONNECTION_ID_HEADER.toLowerCase()] === connId) {
          deleteReceived = true
        }
        connSseRes?.end()
        sessionSseRes?.end()
        res.writeHead(202).end()
        return
      }

      if (req.method === "POST") {
        expect(req.headers["content-type"]).toContain("application/json")
        const raw = await readHttpBody(req)
        const msg = JSON.parse(raw) as Record<string, unknown>

        if (msg["method"] === "initialize") {
          expect(req.headers[ACP_CONNECTION_ID_HEADER.toLowerCase()]).toBeUndefined()
          res.writeHead(200, {
            "Content-Type": "application/json",
            [ACP_CONNECTION_ID_HEADER]: connId,
            "Set-Cookie": "acp_sticky=pod-7; Path=/; HttpOnly"
          })
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg["id"],
              result: {
                protocolVersion: 2,
                connectionId: connId,
                info: { name: "http-mock", version: "2.0.0" },
                capabilities: { session: {} }
              }
            })
          )
          return
        }

        observedCookies.push(req.headers.cookie)
        expect(req.headers[ACP_CONNECTION_ID_HEADER.toLowerCase()]).toBe(connId)

        // All subsequent POSTs return 202 Accepted immediately
        res.writeHead(202).end()

        if (msg["method"] === "session/new") {
          connSseRes?.write(
            `id: conn-1\ndata: ${JSON.stringify({
              jsonrpc: "2.0",
              id: msg["id"],
              result: { sessionId: "sess-http-1" }
            })}\n\n`
          )
          return
        }

        if (msg["method"] === "session/prompt") {
          expect(req.headers[ACP_SESSION_ID_HEADER.toLowerCase()]).toBe("sess-http-1")
          pendingPermissionPromptId = msg["id"] as string | number
          // Emit ev-1 and intentionally drop the session SSE connection to force Last-Event-ID resume!
          sessionSseRes?.write(
            `id: ev-1\ndata: ${JSON.stringify({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "sess-http-1",
                update: {
                  sessionUpdate: "agent_message_chunk",
                  messageId: "m-http",
                  content: { type: "text", text: "hello" }
                }
              }
            })}\n\n`
          )
          sessionSseRes?.end()
          return
        }

        // Incoming client response to server->client permission request
        if (!("method" in msg) && msg["id"] === "perm-99") {
          permissionResponseSessionHeader = req.headers[ACP_SESSION_ID_HEADER.toLowerCase()] as
            | string
            | undefined
          sessionSseRes?.write(
            `id: ev-4\ndata: ${JSON.stringify({
              jsonrpc: "2.0",
              id: pendingPermissionPromptId,
              result: { messageId: "m-http" }
            })}\n\n`
          )
          sessionSseRes?.write(
            `id: ev-5\ndata: ${JSON.stringify({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "sess-http-1",
                update: { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" }
              }
            })}\n\n`
          )
        }
      }
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const { port } = server.address() as AddressInfo

    const chunks: Array<string> = []
    let permissionSeen = false

    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const transport = yield* makeAcpHttpStreamTransport({
              url: `http://127.0.0.1:${port}/acp`,
              autoReconnectSse: true,
              reconnectDelayMs: 5
            })
            const client = yield* makeAcpClient(transport, {
              onSessionUpdate: (ev) => {
                if (ev.update.sessionUpdate === "agent_message_chunk") {
                  const content = ev.update["content"] as { readonly text?: string } | undefined
                  if (content?.text) chunks.push(content.text)
                }
              },
              clientHandlers: {
                requestPermission: () =>
                  Effect.sync(() => {
                    permissionSeen = true
                    return { outcome: { outcome: "selected", optionId: "allow_once" } }
                  })
              }
            })

            const init = yield* client.initialize()
            expect(init.protocolVersion).toBe(2)
            expect(transport.getConnectionId()).toBe(connId)
            expect(transport.getCookies()["acp_sticky"]).toBe("pod-7")

            const sess = yield* client.session.new({ cwd: "/workspace" })
            expect(sess.sessionId).toBe("sess-http-1")

            const turn = yield* client.session.promptUntilIdle({
              sessionId: sess.sessionId,
              prompt: [{ type: "text", text: "go" }]
            })
            expect(turn.messageId).toBe("m-http")
            expect(turn.stopReason).toBe("end_turn")
            expect(transport.getLastEventId("sess-http-1")).toBe("ev-5")
          })
        )
      )
    } finally {
      server.close()
    }

    expect(chunks.join("")).toBe("hello world")
    expect(sessionSseConnectCount).toBe(2)
    expect(observedLastEventId).toBe("ev-1")
    expect(permissionSeen).toBe(true)
    expect(permissionResponseSessionHeader).toBe("sess-http-1")
    expect(deleteReceived).toBe(true)
    expect(observedCookies.length).toBeGreaterThanOrEqual(4)
    for (const c of observedCookies) {
      expect(c).toContain("acp_sticky=pod-7")
    }
  })
})

// =============================================================================
// 4. AcpClient over Real Local RFC 6455 WebSocket Server (AcpWebSocketTransport)
// =============================================================================

describe("AcpWebSocketTransport + AcpClient over real local WebSocket server", () => {
  it("handles bidirectional RPC, notifications, binary frame ignoring, batch rejection, cookie forwarding, and reconnect", async () => {
    const seenUpgradeCookies: Array<string | undefined> = []
    const receivedBatchErrors: Array<Record<string, unknown>> = []
    let upgradeCount = 0

    const server = http.createServer()
    server.on("upgrade", (req, socket) => {
      upgradeCount += 1
      seenUpgradeCookies.push(req.headers.cookie)
      const key = req.headers["sec-websocket-key"]
      const accept = crypto
        .createHash("sha1")
        .update(`${key}${WS_MAGIC_GUID}`)
        .digest("base64")

      socket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${accept}`,
          "Acp-Connection-Id: conn-ws-1",
          "",
          ""
        ].join("\r\n")
      )

      const parse = createWsFrameParser((opcode, payload) => {
        if (opcode === 0x8) {
          socket.write(encodeWsFrame(0x8, Buffer.alloc(0)))
          socket.end()
          return
        }
        if (opcode !== 0x1) return
        const msg = JSON.parse(payload.toString("utf8")) as Record<string, unknown>
        if ("error" in msg && msg["id"] === null) {
          receivedBatchErrors.push(msg)
          return
        }
        if (msg["method"] === "initialize") {
          // Send a binary frame first — client MUST ignore binary frames per RFD
          sendWsBinary(socket, Buffer.from([0x01, 0x02, 0x03]))
          // Send a disallowed batch — client MUST reply with -32600 (id: null) and continue
          sendWsText(socket, JSON.stringify([{ jsonrpc: "2.0", id: 999, method: "nope" }]))
          sendWsText(
            socket,
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg["id"],
              result: {
                protocolVersion: 2,
                info: { name: "ws-mock", version: "2.0.0" },
                capabilities: { session: {} }
              }
            })
          )
        } else if (msg["method"] === "session/new") {
          sendWsText(
            socket,
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg["id"],
              result: { sessionId: `sess-ws-${upgradeCount}` }
            })
          )
        } else if (msg["method"] === "session/prompt") {
          // Server->client request before answering prompt
          sendWsText(
            socket,
            JSON.stringify({
              jsonrpc: "2.0",
              id: "ws-fs-1",
              method: "fs/read_text_file",
              params: { sessionId: (msg["params"] as Record<string, unknown>)["sessionId"], path: "/README.md" }
            })
          )
          // Save prompt id on socket to complete after client answers fs/read_text_file
          ;(socket as Duplex & { _promptId?: unknown; _sid?: unknown })._promptId = msg["id"]
          ;(socket as Duplex & { _promptId?: unknown; _sid?: unknown })._sid = (
            msg["params"] as Record<string, unknown>
          )["sessionId"]
        } else if (!("method" in msg) && msg["id"] === "ws-fs-1") {
          const s = socket as Duplex & { _promptId?: unknown; _sid?: unknown }
          const fileContent = ((msg["result"] as Record<string, unknown>)["content"] as string) ?? ""
          sendWsText(
            socket,
            JSON.stringify({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: s._sid,
                update: {
                  sessionUpdate: "agent_message_chunk",
                  messageId: "m-ws",
                  content: { type: "text", text: `read:${fileContent}` }
                }
              }
            })
          )
          sendWsText(
            socket,
            JSON.stringify({ jsonrpc: "2.0", id: s._promptId, result: { messageId: "m-ws" } })
          )
          sendWsText(
            socket,
            JSON.stringify({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: s._sid,
                update: { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" }
              }
            })
          )
        }
      })

      socket.on("data", parse)
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const { port } = server.address() as AddressInfo

    const texts: Array<string> = []

    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const transport = yield* makeAcpWebSocketTransport({
              url: `http://127.0.0.1:${port}/acp`,
              initialCookies: { session_cookie: "ws-sticky-1" }
            })
            const client = yield* makeAcpClient(transport, {
              onSessionUpdate: (ev) => {
                if (ev.update.sessionUpdate === "agent_message_chunk") {
                  const content = ev.update["content"] as { readonly text?: string } | undefined
                  if (content?.text) texts.push(content.text)
                }
              },
              clientHandlers: {
                fsReadTextFile: () => Effect.succeed({ content: "openagents-doc" })
              }
            })

            const init = yield* client.initialize()
            expect(init.agentInfo?.name).toBe("ws-mock")
            const sess1 = yield* client.session.new({ cwd: "/repo" })
            expect(sess1.sessionId).toBe("sess-ws-1")

            const turn = yield* client.session.promptUntilIdle({
              sessionId: sess1.sessionId,
              prompt: [{ type: "text", text: "read readme" }]
            })
            expect(turn.stopReason).toBe("end_turn")

            // Add another cookie and reconnect — verify both cookies persist on upgrade #2
            transport.setCookie("sticky_2=node-b; Path=/")
            yield* transport.reconnect
            const sess2 = yield* client.session.new({ cwd: "/repo" })
            expect(sess2.sessionId).toBe("sess-ws-2")
          })
        )
      )
    } finally {
      server.close()
    }

    expect(upgradeCount).toBe(2)
    expect(seenUpgradeCookies[0]).toContain("session_cookie=ws-sticky-1")
    expect(seenUpgradeCookies[1]).toContain("session_cookie=ws-sticky-1")
    expect(seenUpgradeCookies[1]).toContain("sticky_2=node-b")
    expect(receivedBatchErrors.length).toBe(1)
    expect((receivedBatchErrors[0]?.["error"] as Record<string, unknown>)?.["code"]).toBe(-32600)
    expect(texts).toEqual(["read:openagents-doc"])
  })
})

// =============================================================================
// 5. ACP TCK Conformance Scenarios (v1 & v2 Lifecycle, Errors, Cancellation)
// =============================================================================

describe("ACP TCK Conformance Suite (v1 & v2)", () => {
  const startMockTckAgent = (opts: {
    readonly supportedVersions: ReadonlyArray<number>
    readonly requireAuthBeforeSession?: boolean | undefined
    readonly onCancelRequest?: ((requestId: string | number) => void) | undefined
    readonly onSessionCancel?: ((sessionId: string) => void) | undefined
    readonly holdPrompt?: boolean | undefined
    readonly serverInitiatedRequests?: ReadonlyArray<{
      readonly id: string | number
      readonly method: string
      readonly params: Record<string, unknown>
    }>
  }) =>
    Effect.gen(function* () {
      const pair = yield* makeMemoryAcpTransportPair()
      let negotiatedVersion = Math.max(...opts.supportedVersions)
      let authenticated = !(opts.requireAuthBeforeSession ?? false)
      let sessionCounter = 0
      const sessions = new Map<
        string,
        { title: string; archived: boolean; config: Record<string, unknown> }
      >()
      const serverResponses = new Map<string, Deferred.Deferred<JsonRpcMessage>>()
      const receivedMethods: Array<string> = []

      const sendToClient = (msg: JsonRpcMessage) => pair.server.send(msg).pipe(Effect.ignore)

      const serverFiber = yield* Effect.forkScoped(
        Stream.runForEach(pair.server.incoming, (msg) =>
          Effect.gen(function* () {
            if (!("method" in msg)) {
              const d = serverResponses.get(String(msg.id))
              if (d) yield* Deferred.succeed(d, msg)
              return
            }

            receivedMethods.push(msg.method)

            // Notifications (no id)
            if (!("id" in msg)) {
              const params = (msg.params ?? {}) as Record<string, unknown>
              if (msg.method === "$/cancel_request") {
                const reqId = params["requestId"] as string | number
                opts.onCancelRequest?.(reqId)
              } else if (msg.method === "session/cancel") {
                const sid = String(params["sessionId"] ?? "")
                opts.onSessionCancel?.(sid)
              }
              return
            }

            const req = msg as JsonRpcRequest
            const params = (req.params ?? {}) as Record<string, unknown>
            const replyResult = (result: unknown) =>
              sendToClient({ jsonrpc: "2.0", id: req.id, result })
            const replyError = (code: number, message: string, data?: unknown) =>
              sendToClient({
                jsonrpc: "2.0",
                id: req.id,
                error: data !== undefined ? { code, message, data } : { code, message }
              })

            if (req.method === "initialize") {
              const requested = params["protocolVersion"]
              if (
                typeof requested !== "number" ||
                !Number.isInteger(requested) ||
                requested < 0 ||
                requested > 65535
              ) {
                yield* replyError(ACP_ERROR_CODES.INVALID_PARAMS, "Malformed protocolVersion")
                return
              }
              const selected = negotiateProtocolVersion(requested, opts.supportedVersions)
              if (selected === null) {
                yield* replyError(
                  ACP_ERROR_CODES.UNSUPPORTED_PROTOCOL_VERSION,
                  `Unsupported protocol version ${requested}`,
                  { requested, supported: opts.supportedVersions }
                )
                return
              }
              negotiatedVersion = selected
              if (selected === 1) {
                yield* replyResult({
                  protocolVersion: 1,
                  agentInfo: { name: "tck-agent-v1", version: "1.0.0" },
                  agentCapabilities: {
                    loadSession: true,
                    sessionCapabilities: { list: {}, fork: {}, close: {}, delete: {}, archive: {} },
                    auth: { logout: {}, status: {} }
                  },
                  authMethods: [{ type: "agent", id: "token", name: "Token" }]
                })
              } else {
                yield* replyResult({
                  protocolVersion: 2,
                  info: { name: "tck-agent-v2", version: "2.0.0" },
                  capabilities: {
                    session: { fork: {}, archive: {}, delete: {}, options: {} },
                    auth: { logout: {}, status: {} }
                  },
                  authMethods: [{ type: "agent", methodId: "token", name: "Token" }]
                })
              }
              return
            }

            if (req.method === "authenticate" || req.method === "auth/login") {
              authenticated = true
              yield* replyResult({})
              return
            }
            if (req.method === "logout" || req.method === "auth/logout") {
              authenticated = false
              yield* replyResult({})
              return
            }
            if (req.method === "auth/status") {
              yield* replyResult({ state: authenticated ? "authenticated" : "unauthenticated" })
              return
            }

            if (!authenticated && req.method.startsWith("session/")) {
              yield* replyError(ACP_ERROR_CODES.AUTH_REQUIRED, "Authentication required")
              return
            }

            if (req.method === "session/new") {
              const cwd = params["cwd"]
              if (typeof cwd !== "string" || !cwd.startsWith("/")) {
                yield* replyError(ACP_ERROR_CODES.INVALID_PARAMS, "cwd must be an absolute path")
                return
              }
              sessionCounter += 1
              const sessionId = `tck-sess-${sessionCounter}`
              sessions.set(sessionId, {
                title: "Untitled",
                archived: false,
                config: { model: "default", thinking: false }
              })
              yield* replyResult({
                sessionId,
                configOptions: [
                  negotiatedVersion === 2
                    ? { configId: "model", name: "Model", type: "select", currentValue: "default", options: [] }
                    : { id: "model", name: "Model", type: "select", currentValue: "default", options: [] }
                ]
              })
              return
            }

            if (req.method === "session/list") {
              const archivedFilter = params["archived"]
              const list = [...sessions.entries()]
                .filter(([, s]) => archivedFilter === undefined || s.archived === archivedFilter)
                .map(([sessionId, s]) => ({ sessionId, cwd: "/repo", title: s.title }))
              yield* replyResult({ sessions: list, nextCursor: null })
              return
            }

            if (req.method === "session/load" || req.method === "session/resume") {
              const sid = String(params["sessionId"] ?? "")
              if (!sessions.has(sid)) {
                yield* replyError(ACP_ERROR_CODES.RESOURCE_NOT_FOUND, "Unknown session", {
                  sessionId: sid
                })
                return
              }
              yield* replyResult({ configOptions: [] })
              return
            }

            if (req.method === "session/fork") {
              const sid = String(params["sessionId"] ?? "")
              if (!sessions.has(sid)) {
                yield* replyError(ACP_ERROR_CODES.RESOURCE_NOT_FOUND, "Unknown session", {
                  sessionId: sid
                })
                return
              }
              sessionCounter += 1
              const forkedId = `tck-sess-fork-${sessionCounter}`
              sessions.set(forkedId, { title: "Forked", archived: false, config: {} })
              yield* replyResult({ sessionId: forkedId })
              return
            }

            if (req.method === "session/archive") {
              const s = sessions.get(String(params["sessionId"] ?? ""))
              if (s) s.archived = true
              yield* replyResult({})
              return
            }

            if (req.method === "session/unarchive") {
              const s = sessions.get(String(params["sessionId"] ?? ""))
              if (s) s.archived = false
              yield* replyResult({})
              return
            }

            if (req.method === "session/set_title") {
              const s = sessions.get(String(params["sessionId"] ?? ""))
              const title = String(params["title"] ?? "")
              if (s) s.title = title
              yield* replyResult({ title })
              return
            }

            if (req.method === "session/set_config_option") {
              const sid = String(params["sessionId"] ?? "")
              const s = sessions.get(sid)
              if (!s) {
                yield* replyError(ACP_ERROR_CODES.RESOURCE_NOT_FOUND, "Unknown session", {
                  sessionId: sid
                })
                return
              }
              const configId = String(params["configId"] ?? "")
              s.config[configId] = params["value"]
              yield* replyResult({
                configOptions: [
                  negotiatedVersion === 2
                    ? { configId, name: configId, type: typeof params["value"] === "boolean" ? "boolean" : "select", currentValue: params["value"] }
                    : { id: configId, name: configId, type: typeof params["value"] === "boolean" ? "boolean" : "select", currentValue: params["value"] }
                ]
              })
              return
            }

            if (req.method === "session/set_mode") {
              yield* replyResult({})
              return
            }

            if (req.method === "tool_call/cancel") {
              yield* replyResult({})
              return
            }

            if (req.method === "session/close") {
              sessions.delete(String(params["sessionId"] ?? ""))
              yield* replyResult({})
              return
            }

            if (req.method === "session/delete") {
              sessions.delete(String(params["sessionId"] ?? ""))
              yield* replyResult({})
              return
            }

            if (req.method === "session/prompt") {
              const sid = String(params["sessionId"] ?? "")
              if (!sessions.has(sid)) {
                yield* replyError(ACP_ERROR_CODES.RESOURCE_NOT_FOUND, "Unknown session", {
                  sessionId: sid
                })
                return
              }
              if (opts.holdPrompt) {
                // Keep pending until cancelled or timed out
                return
              }
              if (opts.serverInitiatedRequests) {
                yield* Effect.forkScoped(
                  Effect.gen(function* () {
                    for (const sreq of opts.serverInitiatedRequests!) {
                      const d = yield* Deferred.make<JsonRpcMessage>()
                      serverResponses.set(String(sreq.id), d)
                      yield* sendToClient({
                        jsonrpc: "2.0",
                        id: sreq.id,
                        method: sreq.method,
                        params: { ...sreq.params, sessionId: sid }
                      })
                      yield* Deferred.await(d)
                    }
                    yield* sendToClient({
                      jsonrpc: "2.0",
                      method: "session/update",
                      params: {
                        sessionId: sid,
                        update: {
                          sessionUpdate: "agent_message_chunk",
                          ...(negotiatedVersion === 2 ? { messageId: "msg-tck" } : {}),
                          content: { type: "text", text: "tck-ok" }
                        }
                      }
                    })
                    if (negotiatedVersion === 1) {
                      yield* replyResult({ stopReason: "end_turn" })
                    } else {
                      yield* replyResult({ messageId: "msg-tck" })
                      yield* sendToClient({
                        jsonrpc: "2.0",
                        method: "session/update",
                        params: {
                          sessionId: sid,
                          update: {
                            sessionUpdate: "state_update",
                            state: "idle",
                            stopReason: "end_turn"
                          }
                        }
                      })
                    }
                  })
                )
                return
              }
              yield* sendToClient({
                jsonrpc: "2.0",
                method: "session/update",
                params: {
                  sessionId: sid,
                  update: {
                    sessionUpdate: "agent_message_chunk",
                    ...(negotiatedVersion === 2 ? { messageId: "msg-tck" } : {}),
                    content: { type: "text", text: "tck-ok" }
                  }
                }
              })
              if (negotiatedVersion === 1) {
                yield* replyResult({ stopReason: "end_turn" })
              } else {
                yield* replyResult({ messageId: "msg-tck" })
                yield* sendToClient({
                  jsonrpc: "2.0",
                  method: "session/update",
                  params: {
                    sessionId: sid,
                    update: { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" }
                  }
                })
              }
              return
            }

            yield* replyError(ACP_ERROR_CODES.METHOD_NOT_FOUND, `Method not found: ${req.method}`)
          })
        )
      )

      const client = yield* makeAcpClient(pair.client)
      return { client, pair, serverFiber, receivedMethods, sendToClient }
    })

  it("negotiates v1 and v2, enforces version bounds (-32022) & malformed versions (-32602), and echoes integer & string request IDs", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          // 1. v2-only agent: request 65535 selects 2 (ACP-INIT-003), request 1 fails with -32022 (ACP-INIT-205)
          const { client: cV2 } = yield* startMockTckAgent({ supportedVersions: [2] })
          const high = yield* cV2.initialize({ protocolVersion: 65535 }, { requestId: 424242 })
          expect(high.protocolVersion).toBe(2)
          expect(high.generation).toBe(2)

          const unsupported = yield* Effect.flip(
            cV2.initialize({ protocolVersion: 1 }, { mode: 1, requestId: "tck-str-id" })
          )
          expect(unsupported).toBeInstanceOf(AcpProtocolError)
          if (unsupported instanceof AcpProtocolError) {
            expect(unsupported.code).toBe(ACP_ERROR_CODES.UNSUPPORTED_PROTOCOL_VERSION)
            expect(unsupported.requestId).toBe("tck-str-id")
            expect(unsupported.data).toEqual({ requested: 1, supported: [2] })
          }

          // Malformed protocolVersion -> -32602 (ACP-INIT-206)
          const malformed = yield* Effect.flip(
            cV2.request("initialize", { protocolVersion: "2" })
          )
          expect(malformed).toBeInstanceOf(AcpProtocolError)
          if (malformed instanceof AcpProtocolError) {
            expect(malformed.code).toBe(ACP_ERROR_CODES.INVALID_PARAMS)
          }

          // 2. v1-only agent: negotiates down to 1, routes auth to `authenticate`/`logout` and load to `session/load`
          const { client: cV1, receivedMethods } = yield* startMockTckAgent({
            supportedVersions: [1],
            requireAuthBeforeSession: true
          })
          const init1 = yield* cV1.initialize({ protocolVersion: 2 })
          expect(init1.protocolVersion).toBe(1)
          expect(init1.generation).toBe(1)

          // Unauthenticated session/new -> AcpAuthRequiredError (-32000)
          const authErr = yield* Effect.flip(cV1.session.new({ cwd: "/repo" }))
          expect(authErr).toBeInstanceOf(AcpAuthRequiredError)

          yield* cV1.authenticate({ methodId: "token" })
          const s1 = yield* cV1.session.new({ cwd: "/repo" })
          yield* cV1.session.load({ sessionId: s1.sessionId, cwd: "/repo" })
          yield* cV1.session.setMode({ sessionId: s1.sessionId, modeId: "plan" })
          yield* cV1.logout()

          expect(receivedMethods).toContain("authenticate")
          expect(receivedMethods).toContain("session/load")
          expect(receivedMethods).toContain("session/set_mode")
          expect(receivedMethods).toContain("logout")
        })
      )
    )
  })

  it("exercises full v2 session lifecycle (new, load, resume, list, fork, archive, unarchive, setTitle, setConfigOption, prompt, cancelToolCall, delete, close)", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { client, receivedMethods } = yield* startMockTckAgent({
            supportedVersions: [1, 2],
            requireAuthBeforeSession: true
          })

          const init = yield* client.initialize({ protocolVersion: 2 })
          expect(init.generation).toBe(2)

          const statusBefore = yield* client.authStatus()
          expect(statusBefore.state).toBe("unauthenticated")
          yield* client.authenticate({ methodId: "token" })
          const statusAfter = yield* client.authStatus()
          expect(statusAfter.state).toBe("authenticated")

          // ACP-SESSION-204/209: relative cwd rejected with -32602
          const relErr = yield* Effect.flip(client.session.new({ cwd: "relative/dir" }))
          expect(relErr).toBeInstanceOf(AcpProtocolError)
          if (relErr instanceof AcpProtocolError) {
            expect(relErr.code).toBe(ACP_ERROR_CODES.INVALID_PARAMS)
          }

          // ACP-SESSION-001/002: unique non-empty sessionIds
          const s1 = yield* client.session.new({ cwd: "/repo" })
          const s2 = yield* client.session.new({ cwd: "/repo" })
          expect(s1.sessionId).not.toBe(s2.sessionId)

          // Full lifecycle methods
          yield* client.session.resume({ sessionId: s1.sessionId, cwd: "/repo" })
          yield* client.session.load({ sessionId: s1.sessionId, cwd: "/repo" })
          const titleRes = yield* client.session.setTitle({
            sessionId: s1.sessionId,
            title: "Build ACP Core"
          })
          expect(titleRes.title).toBe("Build ACP Core")

          const cfgSelect = yield* client.session.setConfigOption({
            sessionId: s1.sessionId,
            configId: "model",
            value: "gemini-2.5-pro"
          })
          expect(cfgSelect.configOptions[0]?.currentValue).toBe("gemini-2.5-pro")

          const cfgBool = yield* client.session.setConfigOption({
            sessionId: s1.sessionId,
            configId: "thinking",
            type: "boolean",
            value: true
          })
          expect(cfgBool.configOptions[0]?.currentValue).toBe(true)

          const forked = yield* client.session.fork({ sessionId: s1.sessionId, cwd: "/repo" })
          expect(forked.sessionId).not.toBe(s1.sessionId)

          yield* client.session.archive({ sessionId: s2.sessionId })
          const archivedList = yield* client.session.list({ archived: true })
          expect(archivedList.sessions.map((x) => x["sessionId"])).toContain(s2.sessionId)

          yield* client.session.unarchive({ sessionId: s2.sessionId })
          const activeList = yield* client.session.list({ archived: false })
          expect(activeList.sessions.map((x) => x["sessionId"])).toContain(s2.sessionId)

          // Subscribe to per-session filtered stream and run prompt turn
          const streamFiber = yield* Effect.forkScoped(
            Stream.runCollect(Stream.take(client.sessionUpdatesFor(s1.sessionId), 2))
          )
          yield* Effect.yieldNow
          const turn = yield* client.session.promptUntilIdle({
            sessionId: s1.sessionId,
            prompt: [{ type: "text", text: "hello" }],
            idempotencyKey: "idem-1"
          })
          expect(turn.stopReason).toBe("end_turn")
          const streamed = yield* Fiber.join(streamFiber)
          expect([...streamed].map((u) => u.update.sessionUpdate)).toEqual([
            "agent_message_chunk",
            "state_update"
          ])

          yield* client.session.cancelToolCall({ sessionId: s1.sessionId, toolCallId: "tc-9" })
          yield* client.session.delete({ sessionId: forked.sessionId })
          yield* client.session.close({ sessionId: s1.sessionId })

          // Unknown / closed session -> -32002 (ACP-ERROR-003)
          const notFound = yield* Effect.flip(
            client.session.prompt({
              sessionId: s1.sessionId,
              prompt: [{ type: "text", text: "after close" }]
            })
          )
          expect(notFound).toBeInstanceOf(AcpProtocolError)
          if (notFound instanceof AcpProtocolError) {
            expect(notFound.code).toBe(ACP_ERROR_CODES.RESOURCE_NOT_FOUND)
          }

          // Unknown method -> -32601 (ACP-JSONRPC-004)
          const methodErr = yield* Effect.flip(client.request("_tck/does_not_exist", {}))
          expect(methodErr).toBeInstanceOf(AcpProtocolError)
          if (methodErr instanceof AcpProtocolError) {
            expect(methodErr.code).toBe(ACP_ERROR_CODES.METHOD_NOT_FOUND)
          }

          expect(receivedMethods).toContain("auth/login")
          expect(receivedMethods).toContain("session/resume")
          expect(receivedMethods).toContain("tool_call/cancel")
        })
      )
    )
  })

  it("handles bidirectional client request handlers, session/cancel, $/cancel_request on interruption & timeout, and incoming cancellation", async () => {
    const cancelledOutIds: Array<string | number> = []
    const cancelledSessions: Array<string> = []
    const handledClientMethods: Array<string> = []

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          // 1. Bidirectional client handlers for all #43 hooks
          const { client: bidiClient } = yield* startMockTckAgent({
            supportedVersions: [2],
            serverInitiatedRequests: [
              { id: "c1", method: "session/request_permission", params: { title: "Allow?", options: [] } },
              { id: "c2", method: "elicitation/create", params: { message: "Enter token", mode: "form" } },
              { id: "c3", method: "mcp/message", params: { serverId: "srv1", requestId: "r1", method: "tools/list" } },
              { id: "c4", method: "fs/read_text_file", params: { path: "/a.txt" } },
              { id: "c5", method: "fs/write_text_file", params: { path: "/a.txt", content: "ok" } },
              { id: "c6", method: "terminal/create", params: { command: "echo hi" } },
              { id: "c7", method: "terminal/output", params: { terminalId: "t1" } },
              { id: "c8", method: "terminal/wait_for_exit", params: { terminalId: "t1" } },
              { id: "c9", method: "terminal/kill", params: { terminalId: "t1" } },
              { id: "c10", method: "terminal/release", params: { terminalId: "t1" } }
            ]
          })

          const rec = (name: string, resp: unknown) => () =>
            Effect.sync(() => {
              handledClientMethods.push(name)
              return resp
            })

          yield* bidiClient.registerClientHandlers({
            requestPermission: rec("permission", { outcome: { outcome: "selected", optionId: "allow" } }),
            elicitationCreate: rec("elicitation", { action: "accept", content: { token: "x" } }),
            mcpMessage: rec("mcp", { result: { tools: [] } }),
            fsReadTextFile: rec("fs.read", { content: "hello" }),
            fsWriteTextFile: rec("fs.write", {}),
            terminalCreate: rec("term.create", { terminalId: "t1" }),
            terminalOutput: rec("term.output", { output: "hi", truncated: false }),
            terminalWaitForExit: rec("term.wait", { exitCode: 0 }),
            terminalKill: rec("term.kill", {}),
            terminalRelease: rec("term.release", {})
          })

          yield* bidiClient.initialize()
          const s = yield* bidiClient.session.new({ cwd: "/repo" })
          const res = yield* bidiClient.session.promptUntilIdle({
            sessionId: s.sessionId,
            prompt: [{ type: "text", text: "exercise all handlers" }]
          })
          expect(res.stopReason).toBe("end_turn")

          // 2. Timeout + Fiber interruption -> automatic $/cancel_request & session/cancel notification
          const cancelReceived = yield* Deferred.make<string | number>()
          const { client: cancelClient, sendToClient } = yield* startMockTckAgent({
            supportedVersions: [2],
            holdPrompt: true,
            onCancelRequest: (id) => {
              cancelledOutIds.push(id)
              Deferred.doneUnsafe(cancelReceived, Exit.succeed(id))
            },
            onSessionCancel: (sid) => {
              cancelledSessions.push(sid)
            }
          })

          yield* cancelClient.initialize()
          const sHeld = yield* cancelClient.session.new({ cwd: "/repo" })

          // Timeout triggers AcpTimeoutError + $/cancel_request
          const timeoutErr = yield* Effect.flip(
            cancelClient.session.prompt(
              { sessionId: sHeld.sessionId, prompt: [{ type: "text", text: "slow" }] },
              { timeoutMs: 25, requestId: "req-timeout" }
            )
          )
          expect(timeoutErr).toBeInstanceOf(AcpTimeoutError)
          const cancelledId1 = yield* Deferred.await(cancelReceived)
          expect(cancelledId1).toBe("req-timeout")

          // Fiber interruption sends $/cancel_request
          const promptFiber = yield* Effect.forkScoped(
            cancelClient.session.prompt(
              { sessionId: sHeld.sessionId, prompt: [{ type: "text", text: "interrupt me" }] },
              { requestId: "req-interrupt" }
            )
          )
          yield* Effect.yieldNow
          yield* Fiber.interrupt(promptFiber)

          // Explicit session/cancel notification
          yield* cancelClient.session.cancel({ sessionId: sHeld.sessionId })

          // Incoming $/cancel_request for unknown ID is silently ignored (ACP-JSONRPC-006)
          yield* sendToClient({
            jsonrpc: "2.0",
            method: "$/cancel_request",
            params: { requestId: "_tck_never_sent" }
          })

          // -32800 server error maps cleanly to AcpCancelledError
          const cancelledDeferred = yield* Effect.forkScoped(
            Effect.flip(
              cancelClient.request("_test/cancelled", {}, { requestId: "req-32800" })
            )
          )
          yield* Effect.yieldNow
          yield* sendToClient({
            jsonrpc: "2.0",
            id: "req-32800",
            error: { code: ACP_ERROR_CODES.REQUEST_CANCELLED, message: "Aborted" }
          })
          const cancelErr = yield* Fiber.join(cancelledDeferred)
          expect(cancelErr).toBeInstanceOf(AcpCancelledError)
        })
      )
    )

    expect(handledClientMethods).toEqual([
      "permission",
      "elicitation",
      "mcp",
      "fs.read",
      "fs.write",
      "term.create",
      "term.output",
      "term.wait",
      "term.kill",
      "term.release"
    ])
    expect(cancelledOutIds).toContain("req-timeout")
    expect(cancelledOutIds).toContain("req-interrupt")
    expect(cancelledSessions.length).toBe(1)
  })

  it("interrupts an in-flight incoming client request on $/cancel_request (-32800) and replies -32601 for unhandled methods", async () => {
    const serverInbox: Array<JsonRpcMessage> = []
    let handlerInterrupted = false

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const pair = yield* makeMemoryAcpTransportPair()
          const blockedStarted = yield* Deferred.make<void>()
          const cancelReplyReceived = yield* Deferred.make<JsonRpcMessage>()
          const unknownReplyReceived = yield* Deferred.make<JsonRpcMessage>()

          yield* Effect.forkScoped(
            Stream.runForEach(pair.server.incoming, (msg) =>
              Effect.sync(() => {
                serverInbox.push(msg)
                if (!("method" in msg) && msg.id === "srv-cancel-1") {
                  Deferred.doneUnsafe(cancelReplyReceived, Exit.succeed(msg))
                }
                if (!("method" in msg) && msg.id === "srv-unknown-1") {
                  Deferred.doneUnsafe(unknownReplyReceived, Exit.succeed(msg))
                }
              })
            )
          )

          const client = yield* makeAcpClient(pair.client, {
            clientHandlers: {
              requestPermission: () =>
                Deferred.succeed(blockedStarted, undefined).pipe(
                  Effect.andThen(Effect.never),
                  Effect.onInterrupt(() =>
                    Effect.sync(() => {
                      handlerInterrupted = true
                    })
                  )
                )
            }
          })
          expect(client.getProtocolGeneration()).toBe(2)

          // 1. Send an unhandled client method -> client replies -32601
          yield* pair.server.send({
            jsonrpc: "2.0",
            id: "srv-unknown-1",
            method: "_vendor/unregistered_client_call",
            params: {}
          })
          const unknownReply = yield* Deferred.await(unknownReplyReceived)
          expect("error" in unknownReply && unknownReply.error.code).toBe(
            ACP_ERROR_CODES.METHOD_NOT_FOUND
          )

          // 2. Send a blocking permission request, wait until handler starts, then withdraw via $/cancel_request
          yield* pair.server.send({
            jsonrpc: "2.0",
            id: "srv-cancel-1",
            method: CLIENT_METHODS.session_request_permission,
            params: { sessionId: "s1", title: "Wait", toolCall: { toolCallId: "t1" }, options: [] }
          })
          yield* Deferred.await(blockedStarted)
          yield* pair.server.send({
            jsonrpc: "2.0",
            method: PROTOCOL_METHODS.cancel_request,
            params: { requestId: "srv-cancel-1" }
          })
          const cancelReply = yield* Deferred.await(cancelReplyReceived)
          expect("error" in cancelReply && cancelReply.error.code).toBe(
            ACP_ERROR_CODES.REQUEST_CANCELLED
          )
        })
      )
    )

    expect(handlerInterrupted).toBe(true)
    expect(serverInbox.length).toBeGreaterThanOrEqual(2)
  })
})

// =============================================================================
// 6. Lossless Canonical Event Normalizer (`openagents.chat.event.v2`)
// =============================================================================

describe("ACP -> openagents.chat.event.v2 Event Normalizer", () => {
  it("maps every v1 and v2 session/update variant losslessly", () => {
    const normalizer = createAcpEventNormalizer({ provider: "google", now: () => 1_700_000_000_000 })

    // 1. agent_thought_chunk
    expect(
      normalizer.normalizeUpdate({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "thinking..." }
      })
    ).toEqual([{ kind: CC_EV_THINKING_DELTA, text: "thinking...", createdAtMs: 1_700_000_000_000 }])

    // 2. agent_message_chunk
    expect(
      normalizer.normalizeUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "answer" }
      })
    ).toEqual([{ kind: CC_EV_TEXT_DELTA, text: "answer", createdAtMs: 1_700_000_000_000 }])

    // 3. user_message_chunk
    expect(
      normalizer.normalizeUpdate({
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "user prompt" }
      })
    ).toEqual([{ kind: CC_EV_USER_MESSAGE, text: "user prompt", createdAtMs: 1_700_000_000_000 }])

    // 4. tool_call + tool_call_update (in_progress -> completed with diff)
    const tcStart = normalizer.normalizeUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "tc-1",
      title: "Edit file",
      kind: "edit",
      rawInput: { path: "src/app.ts" }
    })
    expect(tcStart).toEqual([
      {
        kind: CC_EV_TOOL_CALL,
        toolId: "tc-1",
        toolName: "Edit",
        toolArgs: "src/app.ts",
        createdAtMs: 1_700_000_000_000
      }
    ])

    const tcProg = normalizer.normalizeUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "tc-1",
      status: "in_progress",
      content: [{ type: "content", content: { type: "text", text: "applying patch" } }]
    })
    expect(tcProg[0]?.kind).toBe(CC_EV_TOOL_PROGRESS)
    expect(tcProg[0]?.toolName).toBe("Edit")
    expect(tcProg[0]?.text).toBe("applying patch")

    const tcDone = normalizer.normalizeUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "tc-1",
      status: "completed",
      content: [
        { type: "content", content: { type: "text", text: "ok" } },
        { type: "diff", path: "src/app.ts", oldText: "a", newText: "b" }
      ]
    })
    expect(tcDone).toEqual([
      {
        kind: CC_EV_TOOL_RESULT,
        toolId: "tc-1",
        toolName: "Edit",
        toolArgs: "src/app.ts",
        text: "ok",
        diff: "b",
        failed: false,
        stopReason: "0",
        createdAtMs: 1_700_000_000_000
      }
    ])

    // 5. plan / plan_update / plan_removed
    const planEv = normalizer.normalizeUpdate({
      sessionUpdate: "plan",
      entries: [
        { content: "Design schema", priority: "high", status: "completed" },
        { content: "Write tests", priority: "medium", status: "in_progress" }
      ]
    })
    expect(planEv[0]?.kind).toBe(CC_EV_UNKNOWN)
    expect(planEv[0]?.toolName).toBe("acp.plan")
    expect(planEv[0]?.text).toContain("[x] Design schema")
    expect(planEv[0]?.text).toContain("[~] Write tests")

    // 6. config_option_update
    const cfgEv = normalizer.normalizeUpdate({
      sessionUpdate: "config_option_update",
      configOptions: [{ configId: "model", name: "Model", type: "select", currentValue: "pro" }]
    })
    expect(cfgEv[0]?.toolName).toBe("acp.config_option_update")
    expect(cfgEv[0]?.text).toContain("model=pro")

    // 7. available_commands_update
    const cmdEv = normalizer.normalizeUpdate({
      sessionUpdate: "available_commands_update",
      availableCommands: [{ name: "compact", description: "Compact context" }]
    })
    expect(cmdEv[0]?.toolName).toBe("acp.available_commands_update")
    expect(cmdEv[0]?.text).toBe("compact")

    // 8. current_mode_update
    const modeEv = normalizer.normalizeUpdate({
      sessionUpdate: "current_mode_update",
      currentModeId: "architect"
    })
    expect(modeEv[0]?.toolName).toBe("acp.current_mode_update")
    expect(modeEv[0]?.text).toBe("architect")

    // 9. session_info_update
    const infoEv = normalizer.normalizeUpdate({
      sessionUpdate: "session_info_update",
      title: "ACP Migration"
    })
    expect(infoEv[0]?.toolName).toBe("acp.session_info_update")
    expect(infoEv[0]?.text).toBe("ACP Migration")

    // 10. notice
    const noticeEv = normalizer.normalizeUpdate({
      sessionUpdate: "notice",
      severity: "error",
      title: "Context truncated",
      description: "Old messages dropped"
    })
    expect(noticeEv[0]?.toolName).toBe("acp.notice")
    expect(noticeEv[0]?.failed).toBe(true)
    expect(noticeEv[0]?.text).toBe("Context truncated: Old messages dropped")

    // 11. usage & usage_update
    const usageTokenEv = normalizer.normalizeUpdate({
      sessionUpdate: "usage",
      inputTokens: 120,
      outputTokens: 45,
      cachedReadTokens: 30,
      cachedWriteTokens: 10,
      thoughtTokens: 15
    })
    expect(usageTokenEv[0]?.kind).toBe(CC_EV_USAGE)
    expect(usageTokenEv[0]?.usage).toEqual({
      input: 120,
      output: 45,
      cacheRead: 30,
      cacheWrite: 10,
      reasoning: 15
    })

    const usageWindowEv = normalizer.normalizeUpdate({
      sessionUpdate: "usage_update",
      used: 8000,
      size: 200000,
      cost: { amount: 0.12, currency: "USD" }
    })
    expect(usageWindowEv[0]?.kind).toBe(CC_EV_USAGE)
    expect(usageWindowEv[0]?.usage?.input).toBe(8000)
    expect(usageWindowEv[0]?.toolArgs).toContain('"size":200000')

    // 12. state_update (running, idle end_turn with usage, idle cancelled, idle rate-limit error)
    expect(
      normalizer.normalizeUpdate({ sessionUpdate: "state_update", state: "running" })[0]?.kind
    ).toBe(CC_EV_STARTED)

    const idleOk = normalizer.normalizeUpdate({
      sessionUpdate: "state_update",
      state: "idle",
      stopReason: "end_turn",
      usage: { totalTokens: 50, inputTokens: 30, outputTokens: 20 }
    })
    expect(idleOk.map((e) => e.kind)).toEqual([CC_EV_USAGE, CC_EV_COMPLETED])

    const idleCancel = normalizer.normalizeUpdate({
      sessionUpdate: "state_update",
      state: "idle",
      stopReason: "cancelled"
    })
    expect(idleCancel[0]?.kind).toBe(CC_EV_CANCELLED)

    const idleRateLimit = normalizer.normalizeUpdate({
      sessionUpdate: "state_update",
      state: "idle",
      stopReason: "error",
      error: { code: 429, message: "HTTP 429 rate limit exceeded, retry in 30s" }
    })
    expect(idleRateLimit[0]?.kind).toBe(CC_EV_FAILED)
    expect(idleRateLimit[0]?.toolName).toBe(PROVIDER_USAGE_LIMIT_TOOL_NAME)

    // 13. permission request helper & one-shot unknown update
    const permEv = normalizer.normalizePermissionRequest(
      {
        title: "Run shell",
        toolCall: { toolCallId: "tc-2", rawInput: { command: "ls -la" } },
        options: [{ optionId: "allow_once", name: "Allow", kind: "allow_once" }]
      },
      7
    )
    expect(permEv.kind).toBe(CC_EV_APPROVAL)
    expect(permEv.ticket).toBe(7)
    expect(permEv.options).toEqual(["allow_once"])

    const unknownEv = normalizeAcpSessionUpdate({
      sessionUpdate: "_future_experimental",
      payload: { x: 1 }
    })
    expect(unknownEv[0]?.kind).toBe(CC_EV_UNKNOWN)
    expect(unknownEv[0]?.toolName).toBe("acp._future_experimental")
  })
})
