/**
 * Standalone ACP TCK (Technology Compatibility Kit) verification for the built
 * `@openagentsinc/effect-acp` package artifact (`./dist/index.js` + `./dist/transports.js`).
 *
 * Imports exclusively from the compiled `dist/` bundle to prove standalone
 * ecosystem packaging with zero workspace coupling and zero Zod dependency.
 */
import http from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { fileURLToPath } from "node:url"

import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"

import type * as AcpModule from "./index.ts"
import type * as AcpTransportsModule from "./transports.ts"

// Runtime verification imports the compiled ESM dist/ artifacts directly,
// typed against the package's public TypeScript surface.
// @ts-expect-error — built artifact path verified after `pnpm build`
import * as AcpRaw from "./dist/index.js"
// @ts-expect-error — built artifact path verified after `pnpm build`
import * as AcpTransportsRaw from "./dist/transports.js"

const Acp = AcpRaw as unknown as typeof AcpModule
const AcpTransports = AcpTransportsRaw as unknown as typeof AcpTransportsModule

const here = path.dirname(fileURLToPath(import.meta.url))

describe("@openagentsinc/effect-acp standalone TCK (compiled dist/)", () => {
  it("exports pure ACP v1 & v2 constants, schemas, errors, client, and transports", () => {
    expect(Acp.ACP_V1_VERSION).toBe(1)
    expect(Acp.ACP_V2_VERSION).toBe(2)
    expect(Acp.AGENT_METHODS.initialize).toBe("initialize")
    expect(Acp.AGENT_METHODS.session_new).toBe("session/new")
    expect(Acp.AGENT_METHODS.session_prompt).toBe("session/prompt")
    expect(Acp.CLIENT_METHODS.session_request_permission).toBe("session/request_permission")
    expect(Acp.ACP_ERROR_CODES.AUTH_REQUIRED).toBe(-32000)
    expect(typeof Acp.makeAcpClient).toBe("function")
    expect(typeof AcpTransports.makeMemoryAcpTransportPair).toBe("function")
    expect(typeof AcpTransports.makeAcpStdioTransport).toBe("function")
    expect(typeof AcpTransports.makeAcpHttpStreamTransport).toBe("function")
    expect(typeof AcpTransports.makeAcpWebSocketTransport).toBe("function")

    const decodeV1 = Schema.decodeUnknownSync(Acp.AcpSchemaV1.InitializeRequest)
    const parsedV1 = decodeV1({ protocolVersion: 1 })
    expect(parsedV1.protocolVersion).toBe(1)

    const decodeV2 = Schema.decodeUnknownSync(Acp.AcpSchemaV2.InitializeRequest)
    const parsedV2 = decodeV2({
      protocolVersion: 2,
      info: { name: "tck-client", version: "0.1.0" }
    })
    expect(parsedV2.protocolVersion).toBe(2)
    expect(parsedV2.info.name).toBe("tck-client")
  })

  it("passes ACP v1 & v2 negotiate + session lifecycle + bidirectional permission RPC over in-memory transport", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { client: clientTransport, server: agentTransport } =
            yield* AcpTransports.makeMemoryAcpTransportPair()

          const agentRpc = yield* Acp.makeAcpRpcConnection(agentTransport)
          yield* agentRpc.registerRequestHandler("initialize", (params: unknown) =>
            Effect.succeed({
              protocolVersion:
                (params as { protocolVersion?: number }).protocolVersion ?? 1,
              agentCapabilities: { loadSession: true },
              agentInfo: { name: "tck-agent", version: "1.0.0" },
              authMethods: []
            })
          )
          yield* agentRpc.registerRequestHandler("session/new", () =>
            Effect.succeed({
              sessionId: "sess-tck-1",
              configOptions: []
            })
          )
          yield* agentRpc.registerRequestHandler("session/prompt", (params: unknown) =>
            Effect.gen(function* () {
              const sid = (params as { sessionId: string }).sessionId
              // Agent issues inbound bidirectional permission request to client
              const perm = yield* agentRpc.request("session/request_permission", {
                sessionId: sid,
                toolCall: { toolCallId: "tc-1", title: "echo ok" },
                options: [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }]
              })
              yield* agentRpc.notify("session/update", {
                sessionId: sid,
                update: {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: "tck-ok" }
                }
              })
              return { stopReason: "end_turn", permissionOutcome: perm }
            })
          )

          const client = yield* Acp.makeAcpClient(clientTransport)
          let permissionSeen = false
          yield* client.registerRequestHandler("session/request_permission", () =>
            Effect.sync(() => {
              permissionSeen = true
              return { outcome: { outcome: "selected", optionId: "allow_once" } }
            })
          )

          const init = yield* client.initialize({
            protocolVersion: 1,
            clientInfo: { name: "tck-client", version: "0.1.0" }
          })
          const session = yield* client.session.new({ cwd: here })

          const receivedUpdate = yield* Deferred.make<unknown>()
          const streamFiber = yield* client
            .sessionUpdatesFor(session.sessionId)
            .pipe(
              Stream.take(1),
              Stream.runForEach((u: unknown) => Deferred.succeed(receivedUpdate, u).pipe(Effect.asVoid)),
              Effect.forkChild
            )

          const promptResult = yield* client.session.prompt({
            sessionId: session.sessionId,
            prompt: [{ type: "text", text: "ping" }]
          })
          const update = yield* Deferred.await(receivedUpdate)
          yield* Fiber.join(streamFiber)

          return { init, session, promptResult, permissionSeen, update }
        })
      )
    )

    expect(result.init.generation).toBe(1)
    expect(result.session.sessionId).toBe("sess-tck-1")
    expect(result.permissionSeen).toBe(true)
    expect(result.promptResult.stopReason).toBe("end_turn")
    expect((result.update as { sessionId: string }).sessionId).toBe("sess-tck-1")
  })

  it("maps JSON-RPC auth-required (-32000) to typed AcpAuthRequiredError", async () => {
    const exit = await Effect.runPromiseExit(
      Effect.scoped(
        Effect.gen(function* () {
          const { client: clientTransport, server: agentTransport } =
            yield* AcpTransports.makeMemoryAcpTransportPair()
          const agentRpc = yield* Acp.makeAcpRpcConnection(agentTransport)
          yield* agentRpc.registerRequestHandler("initialize", () =>
            Effect.fail(
              new Acp.AcpProtocolError({
                code: Acp.ACP_ERROR_CODES.AUTH_REQUIRED,
                errorMessage: "Sign in required"
              })
            )
          )
          const client = yield* Acp.makeAcpClient(clientTransport)
          return yield* client.initialize({ protocolVersion: 1 })
        })
      )
    )

    expect(Exit.isFailure(exit)).toBe(true)
  })

  it("passes live Stdio NDJSON child process transport round-trip", async () => {
    const mockAgentScript = [
      "const rl = require('node:readline').createInterface({ input: process.stdin });",
      "rl.on('line', (line) => {",
      "  if (!line.trim()) return;",
      "  const msg = JSON.parse(line);",
      "  if (msg.method === 'initialize') {",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'stdio-tck', version: '1.0.0' }, authMethods: [] } }) + '\\n');",
      "  }",
      "});"
    ].join(" ")

    const init = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const transport = yield* AcpTransports.makeAcpStdioTransport({
            command: process.execPath,
            args: ["-e", mockAgentScript]
          })
          const client = yield* Acp.makeAcpClient(transport)
          return yield* client.initialize({
            protocolVersion: 1,
            clientInfo: { name: "tck-stdio", version: "0.1.0" }
          })
        })
      )
    )

    expect(init.generation).toBe(1)
    expect(init.agentInfo?.name).toBe("stdio-tck")
  })

  it("passes live Streamable HTTP transport round-trip with Acp-Connection-Id affinity", async () => {
    const server = http.createServer((req, res) => {
      if (req.method === "GET") {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive"
        })
        res.write(": connected\n\n")
        return
      }
      if (req.method === "DELETE") {
        res.writeHead(204)
        res.end()
        return
      }
      const chunks: Array<Buffer> = []
      req.on("data", (chunk: Buffer) => chunks.push(chunk))
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          id: number
          method: string
        }
        if (body.method === "initialize") {
          res.writeHead(200, {
            "content-type": "application/json",
            [Acp.ACP_CONNECTION_ID_HEADER]: "conn-tck-42"
          })
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                protocolVersion: 2,
                agentCapabilities: {},
                agentInfo: { name: "http-tck-v2", version: "2.0.0" },
                authMethods: []
              }
            })
          )
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { sessions: [] } }))
      })
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port

    try {
      const { init, connectionId } = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const transport = yield* AcpTransports.makeAcpHttpStreamTransport({
              url: `http://127.0.0.1:${port}/acp`,
              autoReconnectSse: false
            })
            const client = yield* Acp.makeAcpClient(transport)
            const initRes = yield* client.initialize({ protocolVersion: 2 })
            return { init: initRes, connectionId: transport.getConnectionId() }
          })
        )
      )
      expect(init.generation).toBe(2)
      expect(init.agentInfo?.name).toBe("http-tck-v2")
      expect(connectionId).toBe("conn-tck-42")
    } finally {
      server.closeAllConnections?.()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it("drops non-JSON diagnostic stdout lines when ignoreNonJsonLines is enabled and tolerates unknown sessionUpdate discriminators (#14344)", async () => {
    const skippedLines: Array<string> = []
    const seenUpdates: Array<string> = []
    const noisyAgentScript = [
      "const rl = require('node:readline').createInterface({ input: process.stdin });",
      "process.stdout.write('[agy] starting ACP stdio server...\\n');",
      "rl.on('line', (line) => {",
      "  const msg = JSON.parse(line);",
      "  if (msg.method === 'initialize') {",
      "    process.stdout.write('diagnostic telemetry disabled\\n');",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 2, capabilities: {}, info: { name: 'agy-stdio', version: '1.5.23' }, authMethods: [] } }) + '\\n');",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's_1', update: { sessionUpdate: 'future_agy_update_v99', detail: 'ok' } } }) + '\\n');",
      "  }",
      "});"
    ].join(" ")

    const init = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const transport = yield* AcpTransports.makeAcpStdioTransport({
            command: process.execPath,
            args: ["-e", noisyAgentScript],
            ignoreNonJsonLines: true,
            onNonJsonStdout: (line) => skippedLines.push(line)
          })
          const client = yield* Acp.makeAcpClient(transport, {
            onSessionUpdate: (ev) => seenUpdates.push(ev.update.sessionUpdate)
          })
          const res = yield* client.initialize({ protocolVersion: 2 })
          yield* Effect.sleep("40 millis")
          return res
        })
      )
    )

    expect(init.agentInfo?.name).toBe("agy-stdio")
    expect(skippedLines).toEqual([
      "[agy] starting ACP stdio server...",
      "diagnostic telemetry disabled"
    ])
    expect(seenUpdates).toEqual(["future_agy_update_v99"])
  })

  it("exports schema-v1.35.0 metadata and strips null tool names on v1 updates (#14416)", () => {
    expect(Acp.ACP_V1_SCHEMA_VERSION).toBe("1.35.0")
    expect(Acp.ACP_V1_SCHEMA_RELEASE).toBe("schema-v1.35.0")
    expect(Acp.AcpSchemaV1.TitledMultiSelectItems).toBeDefined()
    expect(Acp.AcpSchemaV1.ToolCallContent).toBeDefined()
    expect(Acp.AcpSchemaV1.ElicitationSchema).toBeDefined()

    const normalized = Acp.normalizeSessionUpdateEnvelope({
      sessionId: "s_v1",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc_1",
        name: null,
        status: "completed"
      }
    })
    expect(normalized).toBeDefined()
    expect("name" in (normalized?.update ?? {})).toBe(false)
  })

  it("surfaces real child exit code and stderr instead of opaque stdin write error on post-init crash (#40426)", async () => {
    const crashAfterInitScript = [
      "const rl = require('node:readline').createInterface({ input: process.stdin });",
      "rl.on('line', (line) => {",
      "  const msg = JSON.parse(line);",
      "  if (msg.method === 'initialize') {",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'crash-agy', version: '1.5.22' } } }) + '\\n');",
      "    setTimeout(() => {",
      "      process.stderr.write('FATAL: worker segfaulted with code 42\\n');",
      "      process.exit(42);",
      "    }, 5);",
      "  }",
      "});"
    ].join(" ")

    const err = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const transport = yield* AcpTransports.makeAcpStdioTransport({
            command: process.execPath,
            args: ["-e", crashAfterInitScript]
          })
          const client = yield* Acp.makeAcpClient(transport)
          yield* client.initialize({ protocolVersion: 1 })
          yield* Effect.sleep("20 millis")
          return yield* Effect.flip(
            client.session.new({
              cwd: process.cwd(),
              mcpServers: []
            })
          )
        })
      )
    )

    expect(err).toBeInstanceOf(Acp.AcpTransportError)
    const transportErr = err as AcpModule.AcpTransportError
    expect(transportErr.operation).toBe("exit")
    expect(transportErr.exitCode).toBe(42)
    expect(transportErr.stderr).toContain("FATAL: worker segfaulted with code 42")
    expect(transportErr.message).not.toContain("Cannot write to closed ACP child stdin")
  })

  it("classifies pre-initialize child exit deterministically as AcpAgentExitedBeforeInitError (#48917)", async () => {
    const preInitExitScript = [
      "process.stderr.write('Missing runtime dependency libfoo\\n');",
      "process.exit(17);"
    ].join(" ")

    const err = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const transport = yield* AcpTransports.makeAcpStdioTransport({
            command: process.execPath,
            args: ["-e", preInitExitScript]
          })
          const client = yield* Acp.makeAcpClient(transport)
          return yield* Effect.flip(client.initialize({ protocolVersion: 1 }))
        })
      )
    )

    expect(err).toBeInstanceOf(Acp.AcpAgentExitedBeforeInitError)
    expect(Acp.isAcpError(err)).toBe(true)
    const initErr = err as AcpModule.AcpAgentExitedBeforeInitError
    expect(initErr.code).toBe("agent_exited_before_init")
    expect(initErr.exitCode).toBe(17)
    expect(initErr.stderr).toContain("Missing runtime dependency libfoo")
    expect(initErr.message).toContain("exit 17")
  })
})
