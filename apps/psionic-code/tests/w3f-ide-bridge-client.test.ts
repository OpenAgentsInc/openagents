import http from "node:http"
import type { AddressInfo, Socket } from "node:net"
import { afterEach, describe, expect, it } from "vitest"
import {
  IDE_AUTH_HEADER_COMPAT,
  IDE_AUTH_HEADER_PRIMARY,
  IdeBridgeClient,
  IdeBridgeLoopbackError,
  computeWebSocketAcceptKey,
  type IdeFileDiagnostics,
  type IdeSelection
} from "../src/ide/ideBridgeClient.ts"

interface TestWsServer {
  readonly port: number
  readonly receivedHeaders: Array<http.IncomingHttpHeaders>
  readonly receivedRequests: Array<{ method: string; params: unknown }>
  readonly broadcastNotification: (method: string, params: unknown) => void
  readonly broadcastFragmentedText: (text: string) => void
  readonly sendPing: (payload: string) => void
  readonly dropClients: () => void
  readonly close: () => Promise<void>
}

interface TestSseServer {
  readonly port: number
  readonly receivedHeaders: Array<http.IncomingHttpHeaders>
  readonly receivedRequests: Array<{ method: string; params: unknown }>
  readonly pushNotification: (method: string, params: unknown) => void
  readonly close: () => Promise<void>
}

function encodeServerWsFrame(
  opcode: number,
  payload: Buffer,
  fin = true
): Buffer {
  const len = payload.length
  let headerLen = 2
  if (len >= 126 && len <= 0xffff) headerLen += 2
  else if (len > 0xffff) headerLen += 8
  const out = Buffer.allocUnsafe(headerLen + len)
  out[0] = (fin ? 0x80 : 0x00) | (opcode & 0x0f)
  let offset = 2
  if (len < 126) {
    out[1] = len
  } else if (len <= 0xffff) {
    out[1] = 126
    out.writeUInt16BE(len, 2)
    offset = 4
  } else {
    out[1] = 127
    out.writeBigUInt64BE(BigInt(len), 2)
    offset = 10
  }
  payload.copy(out, offset)
  return out
}

function decodeClientWsFrames(
  buf: Buffer
): { frames: Array<{ opcode: number; payload: Buffer }>; rest: Buffer } {
  const frames: Array<{ opcode: number; payload: Buffer }> = []
  let cursor = 0
  while (cursor + 2 <= buf.length) {
    const b0 = buf[cursor]!
    const b1 = buf[cursor + 1]!
    const opcode = b0 & 0x0f
    const masked = (b1 & 0x80) !== 0
    let len = b1 & 0x7f
    let offset = cursor + 2
    if (len === 126) {
      if (cursor + 4 > buf.length) break
      len = buf.readUInt16BE(cursor + 2)
      offset = cursor + 4
    } else if (len === 127) {
      if (cursor + 10 > buf.length) break
      len = Number(buf.readBigUInt64BE(cursor + 2))
      offset = cursor + 10
    }
    const need = offset + (masked ? 4 : 0) + len
    if (buf.length < need) break
    let payload: Buffer
    if (masked) {
      const mask = buf.subarray(offset, offset + 4)
      const dataStart = offset + 4
      payload = Buffer.allocUnsafe(len)
      for (let i = 0; i < len; i += 1) {
        payload[i] = buf[dataStart + i]! ^ mask[i & 3]!
      }
    } else {
      payload = Buffer.from(buf.subarray(offset, offset + len))
    }
    frames.push({ opcode, payload })
    cursor = need
  }
  return { frames, rest: buf.subarray(cursor) }
}

function handleIdeRpc(
  method: string,
  params: unknown,
  state: { openDiffDecision: "accepted" | "rejected" }
): { result?: unknown; error?: { code: number; message: string } } {
  if (method === "initialize") {
    return {
      result: {
        protocolVersion: "2024-11-05",
        serverInfo: { name: "test-ide-companion", version: "1.0.0" },
        capabilities: { tools: {} }
      }
    }
  }

  let toolName = method
  let toolArgs: Record<string, unknown> = (params as Record<string, unknown>) ?? {}
  let wrapAsMcp = false

  if (method === "tools/call") {
    const rec = (params ?? {}) as { name?: string; arguments?: Record<string, unknown> }
    toolName = rec.name ?? ""
    toolArgs = rec.arguments ?? {}
    wrapAsMcp = true
  }

  const wrap = (obj: unknown): { result: unknown } =>
    wrapAsMcp
      ? {
          result: {
            content: [{ type: "text", text: JSON.stringify(obj) }]
          }
        }
      : { result: obj }

  switch (toolName) {
    case "getCurrentSelection":
      return wrap({
        filePath: "/workspace/src/app.ts",
        text: "const answer = 42",
        selection: {
          start: { line: 10, character: 1 },
          end: { line: 10, character: 18 }
        },
        languageId: "typescript"
      })
    case "getOpenEditors":
      return wrap({
        tabs: [
          { filePath: "/workspace/src/app.ts", isActive: true, isDirty: true, languageId: "typescript" },
          { filePath: "/workspace/README.md", isActive: false, isDirty: false, languageId: "markdown" }
        ]
      })
    case "getDiagnostics":
      return wrap([
        {
          uri: "file:///workspace/src/app.ts",
          diagnostics: [
            {
              message: "Cannot find name 'foo'",
              severity: 1,
              source: "ts",
              code: 2304,
              range: { start: { line: 0, character: 6 }, end: { line: 0, character: 9 } }
            }
          ]
        }
      ])
    case "openFile":
      return wrap({
        success: true,
        message: `Opened ${String(toolArgs.filePath ?? "")}`
      })
    case "openDiff":
      return wrap({
        status: state.openDiffDecision,
        tabName: String(toolArgs.tab_name ?? "Diff"),
        finalContents:
          state.openDiffDecision === "accepted"
            ? `${String(toolArgs.new_file_contents ?? "")}\n// user tweaked`
            : undefined
      })
    case "closeDiff":
    case "closeAllDiffTabs":
      return wrap({
        success: true,
        closed: 1
      })
    default:
      return { error: { code: -32601, message: `Method not found: ${toolName}` } }
  }
}

const activeServers: Array<{ close: () => Promise<void> }> = []
const activeClients: Array<IdeBridgeClient> = []

afterEach(async () => {
  while (activeClients.length > 0) {
    activeClients.pop()!.dispose()
  }
  while (activeServers.length > 0) {
    await activeServers.pop()!.close()
  }
})

async function startTestWsServer(options: {
  readonly expectedToken: string
  readonly openDiffDecision?: "accepted" | "rejected"
  readonly onPong?: (payload: string) => void
}): Promise<TestWsServer> {
  const sockets = new Set<Socket>()
  const receivedHeaders: Array<http.IncomingHttpHeaders> = []
  const receivedRequests: Array<{ method: string; params: unknown }> = []
  const rpcState = { openDiffDecision: options.openDiffDecision ?? ("accepted" as const) }

  const server = http.createServer((_req, res) => {
    res.writeHead(426, { "Content-Type": "text/plain" })
    res.end("Upgrade Required")
  })

  server.on("upgrade", (req, socket: Socket) => {
    receivedHeaders.push(req.headers)
    const token =
      req.headers[IDE_AUTH_HEADER_PRIMARY] ?? req.headers[IDE_AUTH_HEADER_COMPAT]
    if (token !== options.expectedToken) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n")
      socket.destroy()
      return
    }

    const key = String(req.headers["sec-websocket-key"] ?? "")
    const accept = computeWebSocketAcceptKey(key)
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "\r\n"
      ].join("\r\n")
    )

    sockets.add(socket)
    let buf: Buffer = Buffer.alloc(0)

    socket.on("data", (chunk: Buffer) => {
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk])
      const decoded = decodeClientWsFrames(buf)
      buf = Buffer.from(decoded.rest)
      for (const frame of decoded.frames) {
        if (frame.opcode === 0xa) {
          options.onPong?.(frame.payload.toString("utf8"))
          continue
        }
        if (frame.opcode === 0x8) {
          socket.end()
          sockets.delete(socket)
          return
        }
        if (frame.opcode !== 0x1) continue
        const msg = JSON.parse(frame.payload.toString("utf8")) as {
          id?: number
          method?: string
          params?: unknown
        }
        if (msg.method) {
          receivedRequests.push({ method: msg.method, params: msg.params })
        }
        if (msg.id !== undefined && msg.method) {
          const outcome = handleIdeRpc(msg.method, msg.params, rpcState)
          const reply = outcome.error
            ? { jsonrpc: "2.0", id: msg.id, error: outcome.error }
            : { jsonrpc: "2.0", id: msg.id, result: outcome.result }
          socket.write(
            encodeServerWsFrame(0x1, Buffer.from(JSON.stringify(reply), "utf8"))
          )
        }
      }
    })

    socket.on("close", () => {
      sockets.delete(socket)
    })
  })

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const port = (server.address() as AddressInfo).port

  const handle: TestWsServer = {
    port,
    receivedHeaders,
    receivedRequests,
    broadcastNotification(method, params) {
      const payload = Buffer.from(
        JSON.stringify({ jsonrpc: "2.0", method, params }),
        "utf8"
      )
      const frame = encodeServerWsFrame(0x1, payload)
      for (const sock of sockets) {
        if (!sock.destroyed) sock.write(frame)
      }
    },
    broadcastFragmentedText(text) {
      const raw = Buffer.from(text, "utf8")
      const mid = Math.floor(raw.length / 2)
      const first = encodeServerWsFrame(0x1, raw.subarray(0, mid), false)
      const second = encodeServerWsFrame(0x0, raw.subarray(mid), true)
      for (const sock of sockets) {
        if (!sock.destroyed) {
          sock.write(first)
          sock.write(second)
        }
      }
    },
    sendPing(payload) {
      const frame = encodeServerWsFrame(0x9, Buffer.from(payload, "utf8"))
      for (const sock of sockets) {
        if (!sock.destroyed) sock.write(frame)
      }
    },
    dropClients() {
      for (const sock of [...sockets]) {
        sock.destroy()
        sockets.delete(sock)
      }
    },
    async close() {
      for (const sock of [...sockets]) {
        sock.destroy()
      }
      sockets.clear()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }

  activeServers.push(handle)
  return handle
}

async function startTestSseServer(options: {
  readonly expectedToken: string
}): Promise<TestSseServer> {
  const sseStreams = new Set<http.ServerResponse>()
  const receivedHeaders: Array<http.IncomingHttpHeaders> = []
  const receivedRequests: Array<{ method: string; params: unknown }> = []
  const rpcState = { openDiffDecision: "accepted" as const }

  const server = http.createServer((req, res) => {
    receivedHeaders.push(req.headers)
    const token =
      req.headers[IDE_AUTH_HEADER_PRIMARY] ?? req.headers[IDE_AUTH_HEADER_COMPAT]
    if (token !== options.expectedToken) {
      res.writeHead(401)
      res.end("Unauthorized")
      return
    }

    if (req.method === "GET" && req.url === "/sse") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive"
      })
      res.write("event: endpoint\ndata: /rpc-post\n\n")
      sseStreams.add(res)
      req.on("close", () => {
        sseStreams.delete(res)
      })
      return
    }

    if (req.method === "POST" && req.url === "/rpc-post") {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const msg = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          id?: number
          method?: string
          params?: unknown
        }
        if (msg.method) {
          receivedRequests.push({ method: msg.method, params: msg.params })
        }
        if (msg.id !== undefined && msg.method) {
          const outcome = handleIdeRpc(msg.method, msg.params, rpcState)
          const reply = outcome.error
            ? { jsonrpc: "2.0", id: msg.id, error: outcome.error }
            : { jsonrpc: "2.0", id: msg.id, result: outcome.result }
          // Deliver asynchronously over SSE stream
          res.writeHead(202)
          res.end()
          for (const stream of sseStreams) {
            stream.write(`event: message\ndata: ${JSON.stringify(reply)}\n\n`)
          }
        } else {
          res.writeHead(202)
          res.end()
        }
      })
      return
    }

    res.writeHead(404)
    res.end("Not found")
  })

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const port = (server.address() as AddressInfo).port

  const handle: TestSseServer = {
    port,
    receivedHeaders,
    receivedRequests,
    pushNotification(method, params) {
      const payload = JSON.stringify({ jsonrpc: "2.0", method, params })
      for (const stream of sseStreams) {
        stream.write(`event: message\ndata: ${payload}\n\n`)
      }
    },
    async close() {
      for (const stream of [...sseStreams]) {
        stream.end()
      }
      sseStreams.clear()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }

  activeServers.push(handle)
  return handle
}

describe("Wave 3F — Loopback WS/SSE IDE Bridge Client", () => {
  it("refuses non-loopback endpoints immediately before opening any socket", () => {
    expect(
      () =>
        new IdeBridgeClient({
          target: {
            host: "192.168.1.42",
            port: 54321,
            authToken: "tok"
          }
        })
    ).toThrow(IdeBridgeLoopbackError)

    expect(
      () =>
        new IdeBridgeClient({
          target: {
            wsUrl: "wss://remote.example.com:54321/",
            authToken: "tok"
          }
        })
    ).toThrow(IdeBridgeLoopbackError)

    expect(
      () =>
        new IdeBridgeClient({
          target: {
            sseUrl: "http://0.0.0.0:54321/sse",
            authToken: "tok"
          }
        })
    ).toThrow(IdeBridgeLoopbackError)
  })

  it("connects over loopback WS with auth headers, executes all IDE RPC methods, and receives live notifications", async () => {
    let pongReceived = ""
    const server = await startTestWsServer({
      expectedToken: "loopback-secret-42",
      openDiffDecision: "accepted",
      onPong: (payload) => {
        pongReceived = payload
      }
    })

    const client = new IdeBridgeClient({
      target: {
        host: "127.0.0.1",
        port: server.port,
        transport: "ws",
        authToken: "loopback-secret-42"
      },
      autoReconnect: false
    })
    activeClients.push(client)

    await client.connect()
    expect(client.isConnected()).toBe(true)
    expect(client.getActiveTransport()).toBe("ws")

    // Verify both primary and compat auth headers were sent
    expect(server.receivedHeaders[0]![IDE_AUTH_HEADER_PRIMARY]).toBe("loopback-secret-42")
    expect(server.receivedHeaders[0]![IDE_AUTH_HEADER_COMPAT]).toBe("loopback-secret-42")

    // 1. getCurrentSelection
    const selection = await client.getCurrentSelection()
    expect(selection?.filePath).toBe("/workspace/src/app.ts")
    expect(selection?.text).toBe("const answer = 42")
    expect(selection?.range?.start.line).toBe(10)

    // 2. getOpenEditors
    const editors = await client.getOpenEditors()
    expect(editors).toHaveLength(2)
    expect(editors[0]!.isActive).toBe(true)
    expect(editors[0]!.isDirty).toBe(true)

    // 3. getDiagnostics (normalizes 0-based LSP line/char to 1-based)
    const diagnostics = await client.getDiagnostics()
    expect(diagnostics).toHaveLength(1)
    expect(diagnostics[0]!.filePath).toBe("/workspace/src/app.ts")
    expect(diagnostics[0]!.diagnostics[0]!.severity).toBe("error")
    expect(diagnostics[0]!.diagnostics[0]!.line).toBe(1)
    expect(diagnostics[0]!.diagnostics[0]!.code).toBe("2304")

    // 4. openFile
    const opened = await client.openFile({
      filePath: "/workspace/src/app.ts",
      startLine: 10,
      endLine: 12
    })
    expect(opened.ok).toBe(true)

    // 5. openDiff (returns accepted + user-edited finalContents)
    const diff = await client.openDiff({
      oldFilePath: "/workspace/src/app.ts",
      newFileContents: "const answer = 43",
      tabName: "Review app.ts"
    })
    expect(diff.status).toBe("accepted")
    expect(diff.finalContents).toContain("// user tweaked")

    // 6. closeDiff
    const closed = await client.closeDiff({ tabName: "Review app.ts" })
    expect(closed.ok).toBe(true)
    expect(closed.closed).toBe(1)

    // 7. Live notifications (including fragmented WebSocket frame!)
    const receivedSelections: Array<IdeSelection> = []
    const receivedDiagnostics: Array<ReadonlyArray<IdeFileDiagnostics>> = []
    client.onSelectionChanged((sel) => receivedSelections.push(sel))
    client.onDiagnosticsChanged((diag) => receivedDiagnostics.push(diag))

    server.broadcastNotification("selection_changed", {
      filePath: "/workspace/src/index.ts",
      text: "export const live = true",
      selection: { start: { line: 4, character: 1 }, end: { line: 4, character: 25 } }
    })

    const fragmentedPayload = JSON.stringify({
      jsonrpc: "2.0",
      method: "diagnostics_changed",
      params: [
        {
          filePath: "/workspace/src/index.ts",
          diagnostics: [{ message: "Unused variable 'x'", severity: "warning", line: 7, character: 7 }]
        }
      ]
    })
    server.broadcastFragmentedText(fragmentedPayload)

    // 8. Ping -> Pong response
    server.sendPing("heartbeat-1")

    await new Promise((r) => setTimeout(r, 80))

    expect(receivedSelections).toHaveLength(1)
    expect(receivedSelections[0]!.text).toBe("export const live = true")
    expect(client.getLastSelection()?.filePath).toBe("/workspace/src/index.ts")

    expect(receivedDiagnostics).toHaveLength(1)
    expect(receivedDiagnostics[0]![0]!.diagnostics[0]!.message).toContain("Unused variable")
    expect(pongReceived).toBe("heartbeat-1")

    client.disconnect()
    expect(client.getState()).toBe("disconnected")
  })

  it("supports SSE + HTTP POST transport and auto-fallback from non-WS server", async () => {
    const server = await startTestSseServer({ expectedToken: "sse-secret-99" })

    const client = new IdeBridgeClient({
      target: {
        host: "127.0.0.1",
        port: server.port,
        transport: "auto",
        authToken: "sse-secret-99"
      },
      autoReconnect: false
    })
    activeClients.push(client)

    await client.connect()
    expect(client.isConnected()).toBe(true)
    expect(client.getActiveTransport()).toBe("sse")

    const editors = await client.getOpenEditors()
    expect(editors).toHaveLength(2)

    const pushed: Array<IdeSelection> = []
    client.onSelectionChanged((sel) => pushed.push(sel))
    server.pushNotification("selection_changed", {
      filePath: "/workspace/sse.ts",
      text: "fromSse()"
    })

    await new Promise((r) => setTimeout(r, 60))
    expect(pushed).toHaveLength(1)
    expect(pushed[0]!.text).toBe("fromSse()")

    client.dispose()
    expect(client.getState()).toBe("disposed")
  })

  it("reconnects cleanly after unexpected socket drop and stops on dispose()", async () => {
    const server = await startTestWsServer({ expectedToken: "reconn-token" })

    const client = new IdeBridgeClient({
      target: {
        host: "127.0.0.1",
        port: server.port,
        transport: "ws",
        authToken: "reconn-token"
      },
      autoReconnect: true,
      reconnectBaseDelayMs: 50,
      reconnectMaxDelayMs: 100,
      maxReconnectAttempts: 4
    })
    activeClients.push(client)

    const states: Array<string> = []
    client.onStateChange((e) => states.push(e.state))

    await client.connect()
    expect(client.isConnected()).toBe(true)

    // Simulate server dropping socket
    server.dropClients()

    // Wait for automatic reconnect
    await new Promise((r) => setTimeout(r, 220))

    expect(states).toContain("reconnecting")
    expect(client.isConnected()).toBe(true)

    // Confirm RPC still works after reconnect
    const sel = await client.getCurrentSelection()
    expect(sel?.filePath).toBe("/workspace/src/app.ts")

    client.dispose()
    expect(client.getState()).toBe("disposed")
    // Idempotent second dispose
    client.dispose()
    expect(client.getState()).toBe("disposed")
  })
})
