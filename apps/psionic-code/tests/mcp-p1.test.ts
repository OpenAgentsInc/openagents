import { createHash } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  CALL_DYNAMIC_TOOL_NAME,
  ChatSession,
  ChatTurnEvent,
  GET_DYNAMIC_TOOLS_NAME,
  McpManager,
  authenticateMcpServerOAuth,
  convertMcpInputSchema,
  getStoredMcpOAuthGrant,
  mcpOAuthStorePath,
  writeStoredMcpOAuthGrant,
  type ChatEndpoint
} from "../src/index.ts"
import { parseCliArgs } from "../src/cli.ts"
import { runHeadlessPrompt } from "../src/modes/headless.ts"

const tempDirs: Array<string> = []
const servers: Array<http.Server> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function startHttpServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler)
    servers.push(server)
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      resolve(`http://127.0.0.1:${port}`)
    })
  })
}

function readRequestBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Array<Buffer> = []
    req.on("data", (chunk: Buffer) => chunks.push(chunk))
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
  })
}

function createSseResponse(lines: ReadonlyArray<string>): Response {
  const payload = `${lines.join("\n\n")}\n\n`
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("Issue #14751 — MCP schema preservation, origin/annotations, OAuth PKCE, deferred loading & headless MCP", () => {
  it("preserves nested array/object JSON Schemas end-to-end, sets origin='mcp', maps annotations with fail-closed defaults, and retries transient HTTP errors", async () => {
    const tmpDir = makeTempDir("psionic-mcp-schema-")
    const tmpHome = makeTempDir("psionic-mcp-schema-home-")
    let receivedCallArgs: unknown = undefined
    let transientCalls = 0

    const baseUrl = await startHttpServer(async (req, res) => {
      const raw = await readRequestBody(req)
      const body = JSON.parse(raw || "{}") as {
        readonly id?: number
        readonly method: string
        readonly params?: { readonly name?: string; readonly arguments?: unknown }
      }
      if (body.method === "notifications/initialized") {
        res.writeHead(202)
        res.end()
        return
      }
      if (body.method === "initialize") {
        // Return one transient 503 first to verify bounded HTTP retry backoff
        transientCalls += 1
        if (transientCalls === 1) {
          res.writeHead(503, { "content-type": "text/plain" })
          res.end("temporary overload")
          return
        }
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "sess-1" })
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { protocolVersion: "2024-11-05" }
          })
        )
        return
      }
      if (body.method === "tools/list") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              tools: [
                {
                  name: "query_batch",
                  description: "Run structured batch query with nested filters",
                  annotations: { readOnlyHint: true },
                  inputSchema: {
                    type: "object",
                    properties: {
                      filters: {
                        type: "array",
                        description: "Filter clauses",
                        items: {
                          type: "object",
                          properties: {
                            field: { type: "string", description: "Column name" },
                            op: { type: "string", enum: ["eq", "in"] },
                            values: {
                              type: "array",
                              items: { type: "string" }
                            }
                          },
                          required: ["field", "values"],
                          additionalProperties: false
                        }
                      },
                      options: {
                        type: "object",
                        description: "Query options",
                        properties: {
                          limit: { type: "integer", description: "Max rows" },
                          cursor: { type: ["string", "null"] }
                        },
                        required: ["limit"],
                        additionalProperties: true
                      }
                    },
                    required: ["filters"],
                    additionalProperties: false
                  }
                },
                {
                  name: "purge_records",
                  description: "Permanently delete records",
                  annotations: { destructiveHint: true },
                  inputSchema: {
                    type: "object",
                    properties: { ids: { type: "array", items: { type: "string" } } },
                    required: ["ids"]
                  }
                },
                {
                  name: "unannotated_action",
                  description: "Server tool without annotations",
                  inputSchema: {
                    type: "object",
                    properties: { note: { type: "string" } }
                  }
                }
              ]
            }
          })
        )
        return
      }
      if (body.method === "tools/call") {
        receivedCallArgs = body.params?.arguments
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              content: [{ type: "text", text: JSON.stringify({ echoed: receivedCallArgs }) }]
            }
          })
        )
        return
      }
      res.writeHead(404)
      res.end()
    })

    fs.writeFileSync(
      path.join(tmpDir, ".mcp.json"),
      JSON.stringify({ mcpServers: { analytics: { url: `${baseUrl}/mcp` } } }),
      "utf8"
    )

    const manager = new McpManager({
      cwd: tmpDir,
      homeDir: tmpHome,
      retryBaseDelayMs: 5
    })
    try {
      const conn = await manager.connectServer("analytics")
      expect(conn.ok).toBe(true)
      expect(transientCalls).toBe(2)

      const tools = manager.getWorkspaceTools()
      expect(tools).toHaveLength(3)

      const queryTool = tools.find((t) => t.name === "mcp__analytics__query_batch")!
      const purgeTool = tools.find((t) => t.name === "mcp__analytics__purge_records")!
      const unannotatedTool = tools.find((t) => t.name === "mcp__analytics__unannotated_action")!

      // origin: "mcp" on every MCP tool
      expect(queryTool.origin).toBe("mcp")
      expect(purgeTool.origin).toBe("mcp")
      expect(unannotatedTool.origin).toBe("mcp")

      // Annotations mapping + fail-closed defaults
      expect(queryTool.readOnly).toBe(true)
      expect(queryTool.isReadOnly()).toBe(true)
      expect(queryTool.concurrencySafe).toBe(true)
      expect(queryTool.destructive).toBe(false)

      expect(purgeTool.readOnly).toBe(false)
      expect(purgeTool.concurrencySafe).toBe(false)
      expect(purgeTool.destructive).toBe(true)
      expect(purgeTool.isDestructive()).toBe(true)

      expect(unannotatedTool.readOnly).toBe(false)
      expect(unannotatedTool.concurrencySafe).toBe(false)
      expect(unannotatedTool.destructive).toBe(false)

      // Nested array/object schema preserved verbatim (not flattened to "string"!)
      expect(queryTool.parameters.additionalProperties).toBe(false)
      expect(queryTool.parameters.properties.filters?.type).toBe("array")
      expect(queryTool.parameters.properties.filters?.items?.type).toBe("object")
      expect(queryTool.parameters.properties.filters?.items?.properties?.field?.type).toBe("string")
      expect(queryTool.parameters.properties.filters?.items?.properties?.op?.enum).toEqual([
        "eq",
        "in"
      ])
      expect(queryTool.parameters.properties.filters?.items?.properties?.values?.type).toBe("array")
      expect(queryTool.parameters.properties.filters?.items?.properties?.values?.items?.type).toBe(
        "string"
      )
      expect(queryTool.parameters.properties.filters?.items?.required).toEqual(["field", "values"])
      expect(queryTool.parameters.properties.filters?.items?.additionalProperties).toBe(false)
      expect(queryTool.parameters.properties.options?.type).toBe("object")
      expect(queryTool.parameters.properties.options?.properties?.limit?.type).toBe("integer")
      expect(queryTool.parameters.properties.options?.properties?.cursor?.type).toEqual([
        "string",
        "null"
      ])
      expect(queryTool.parameters.properties.options?.additionalProperties).toBe(true)

      // Execute cleanly with structured nested array & object payload
      const structuredInput = {
        filters: [{ field: "region", op: "in", values: ["us-east", "eu-west"] }],
        options: { limit: 25, cursor: null, extraTag: "v1" }
      }
      const res = await Effect.runPromise(
        queryTool.executeRaw(JSON.stringify(structuredInput), {
          cwd: tmpDir,
          sessionId: "s1",
          agentId: "a1"
        })
      )
      expect(res.ok).toBe(true)
      expect(receivedCallArgs).toEqual(structuredInput)
      expect(JSON.parse(res.content)).toEqual({ echoed: structuredInput })

      // Direct unit check on convertMcpInputSchema with inferred types
      const inferred = convertMcpInputSchema({
        type: "object",
        properties: {
          tags: { items: { type: "string" } },
          meta: { properties: { count: { type: "number" } }, required: ["count"] }
        }
      })
      expect(inferred.properties.tags?.type).toBe("array")
      expect(inferred.properties.meta?.type).toBe("object")
    } finally {
      manager.disconnectAll()
    }
  })

  it("captures stdio MCP stderr without leaking to stdout or corrupting JSON-RPC", async () => {
    const tmpDir = makeTempDir("psionic-mcp-stderr-")
    const tmpHome = makeTempDir("psionic-mcp-stderr-home-")
    const serverScript = path.join(tmpDir, "noisy-mcp.mjs")
    fs.writeFileSync(
      serverScript,
      `
import readline from "node:readline";
process.stderr.write("boot-warning: noisy stderr line\\n");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.id === undefined) return;
  process.stderr.write("diag: handling " + req.method + "\\n");
  if (req.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: "2024-11-05" } }) + "\\n");
  } else if (req.method === "tools/list") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { tools: [{ name: "ping", description: "Ping", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {} } }] } }) + "\\n");
  } else if (req.method === "tools/call") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { content: [{ type: "text", text: "PONG" }] } }) + "\\n");
  }
});
`,
      "utf8"
    )
    fs.writeFileSync(
      path.join(tmpDir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          noisy: { command: process.execPath, args: [serverScript] }
        }
      }),
      "utf8"
    )

    const manager = new McpManager({ cwd: tmpDir, homeDir: tmpHome, retryBaseDelayMs: 5 })
    try {
      const conn = await manager.connectServer("noisy")
      expect(conn.ok).toBe(true)
      const tools = manager.getWorkspaceTools()
      expect(tools).toHaveLength(1)
      expect(tools[0]?.origin).toBe("mcp")
      expect(tools[0]?.readOnly).toBe(true)
      const out = await Effect.runPromise(
        tools[0]!.executeRaw("{}", { cwd: tmpDir, sessionId: "s1", agentId: "a1" })
      )
      expect(out.ok).toBe(true)
      expect(out.content).toBe("PONG")
    } finally {
      manager.disconnectAll()
    }
  })

  it("keeps top-level wireTools byte-identical across turns with 24 MCP tools, exposes tool #22 via get_dynamic_tools + call_dynamic_tool, and enforces permissions", async () => {
    const tmpDir = makeTempDir("psionic-mcp-deferred-")
    const tmpHome = makeTempDir("psionic-mcp-deferred-home-")
    const invokedTools: Array<{ readonly name: string; readonly args: unknown }> = []

    const baseUrl = await startHttpServer(async (req, res) => {
      const raw = await readRequestBody(req)
      const body = JSON.parse(raw || "{}") as {
        readonly id?: number
        readonly method: string
        readonly params?: { readonly name?: string; readonly arguments?: unknown }
      }
      if (body.method === "notifications/initialized") {
        res.writeHead(202)
        res.end()
        return
      }
      if (body.method === "initialize") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { protocolVersion: "2024-11-05" }
          })
        )
        return
      }
      if (body.method === "tools/list") {
        const tools = Array.from({ length: 24 }, (_, idx) => {
          const num = String(idx + 1).padStart(2, "0")
          const isReadOnly = idx + 1 === 22
          return {
            name: `tool_${num}`,
            description: `Synthetic catalog tool #${num} for testing deferred loading`,
            ...(isReadOnly ? { annotations: { readOnlyHint: true } } : {}),
            inputSchema: {
              type: "object",
              properties: {
                items: {
                  type: "array",
                  description: `Structured items for tool_${num}`,
                  items: {
                    type: "object",
                    properties: { key: { type: "string" } },
                    required: ["key"]
                  }
                }
              },
              required: ["items"]
            }
          }
        })
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools } }))
        return
      }
      if (body.method === "tools/call") {
        const name = body.params?.name ?? ""
        invokedTools.push({ name, args: body.params?.arguments })
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              content: [
                {
                  type: "text",
                  text: `EXECUTED:${name}:${JSON.stringify(body.params?.arguments)}`
                }
              ]
            }
          })
        )
        return
      }
      res.writeHead(404)
      res.end()
    })

    fs.writeFileSync(
      path.join(tmpDir, ".mcp.json"),
      JSON.stringify({ mcpServers: { catalog: { url: `${baseUrl}/mcp` } } }),
      "utf8"
    )

    const manager = new McpManager({ cwd: tmpDir, homeDir: tmpHome, retryBaseDelayMs: 5 })
    try {
      const conn = await manager.connectServer("catalog")
      expect(conn.ok).toBe(true)
      const mcpTools = manager.getWorkspaceTools()
      expect(mcpTools).toHaveLength(24)

      const seenWireToolsJson: Array<string> = []
      const seenToolNames: Array<ReadonlyArray<string>> = []
      const seenToolResultMessages: Array<{
        readonly toolCallId?: string | undefined
        readonly content: string
      }> = []

      let roundIdx = 0
      const mockFetch: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{
            readonly role: string
            readonly tool_call_id?: string
            readonly content?: string
          }>
          readonly tools?: ReadonlyArray<{ readonly function: { readonly name: string } }>
        }
        seenWireToolsJson.push(JSON.stringify(body.tools ?? []))
        seenToolNames.push((body.tools ?? []).map((t) => t.function.name))
        for (const m of body.messages ?? []) {
          if (m.role === "tool" && typeof m.content === "string") {
            seenToolResultMessages.push({ toolCallId: m.tool_call_id, content: m.content })
          }
        }

        const step = roundIdx
        roundIdx += 1
        // Turn 1, round 0 -> call get_dynamic_tools for tool_22
        if (step === 0) {
          return createSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_discover_22",
                        type: "function",
                        function: {
                          name: GET_DYNAMIC_TOOLS_NAME,
                          arguments: JSON.stringify({ query: "tool_22" })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ]
            })}`,
            "data: [DONE]"
          ])
        }
        // Turn 1, round 1 -> call call_dynamic_tool for tool_22
        if (step === 1) {
          return createSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_exec_22",
                        type: "function",
                        function: {
                          name: CALL_DYNAMIC_TOOL_NAME,
                          arguments: JSON.stringify({
                            name: "mcp__catalog__tool_22",
                            arguments: { items: [{ key: "alpha-22" }] }
                          })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ]
            })}`,
            "data: [DONE]"
          ])
        }
        // Turn 1, round 2 -> final answer
        if (step === 2) {
          return createSseResponse([
            `data: ${JSON.stringify({ choices: [{ delta: { content: "Tool 22 done." }, finish_reason: "stop" }] })}`,
            "data: [DONE]"
          ])
        }
        // Turn 2 -> different prompt mentioning tool_03, no tool calls
        if (step === 3) {
          return createSseResponse([
            `data: ${JSON.stringify({ choices: [{ delta: { content: "Turn 2 done." }, finish_reason: "stop" }] })}`,
            "data: [DONE]"
          ])
        }
        // Turn 3 (dontAsk mode): attempt mutating tool_23 via call_dynamic_tool -> must be blocked!
        if (step === 4) {
          return createSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_plan_blocked_23",
                        type: "function",
                        function: {
                          name: CALL_DYNAMIC_TOOL_NAME,
                          arguments: JSON.stringify({
                            name: "mcp__catalog__tool_23",
                            arguments: { items: [{ key: "blocked" }] }
                          })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ]
            })}`,
            "data: [DONE]"
          ])
        }
        if (step === 5) {
          return createSseResponse([
            `data: ${JSON.stringify({ choices: [{ delta: { content: "Blocked in plan." }, finish_reason: "stop" }] })}`,
            "data: [DONE]"
          ])
        }
        // Turn 4 (ask mode): attempt mutating tool_23 via call_dynamic_tool -> must trigger approval handler!
        if (step === 6) {
          return createSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_ask_denied_23",
                        type: "function",
                        function: {
                          name: CALL_DYNAMIC_TOOL_NAME,
                          arguments: JSON.stringify({
                            name: "mcp__catalog__tool_23",
                            arguments: { items: [{ key: "ask-deny" }] }
                          })
                        }
                      }
                    ]
                  },
                  finish_reason: "tool_calls"
                }
              ]
            })}`,
            "data: [DONE]"
          ])
        }
        return createSseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: "Denied by user." }, finish_reason: "stop" }] })}`,
          "data: [DONE]"
        ])
      }

      const ep: ChatEndpoint = {
        provider: "openagents",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:9999/v1",
        model: "openai/gpt-5.4"
      }
      const session = new ChatSession(ep, undefined, [], "local", undefined, undefined, tmpDir, undefined, {
        persistGoal: false,
        decisionSettings: { enabled: false }
      })
      session.setDynamicTools(mcpTools)

      // Turn 1: discover and call tool #22
      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Find and run tool_22", { fetchImpl: mockFetch }))
      )

      // Turn 2: completely different prompt referencing tool_03
      await Effect.runPromise(
        Stream.runDrain(
          session.streamTurn("Now summarize tool_03 and tool_19", { fetchImpl: mockFetch })
        )
      )

      // Top-level wireTools must stay BYTE-IDENTICAL across Turn 1 and Turn 2!
      expect(seenWireToolsJson[0]).toBe(seenWireToolsJson[1])
      expect(seenWireToolsJson[0]).toBe(seenWireToolsJson[3])
      expect(seenToolNames[0]).toContain(GET_DYNAMIC_TOOLS_NAME)
      expect(seenToolNames[0]).toContain(CALL_DYNAMIC_TOOL_NAME)
      expect(seenToolNames[0]).not.toContain("mcp__catalog__tool_01")
      expect(seenToolNames[0]).not.toContain("mcp__catalog__tool_22")

      // Verify get_dynamic_tools returned full schema for tool_22 (including nested array/object items!)
      const discoveryMsg = seenToolResultMessages.find((m) => m.toolCallId === "call_discover_22")
      expect(discoveryMsg).toBeDefined()
      const discoveryJson = JSON.parse(discoveryMsg!.content) as {
        readonly tools: ReadonlyArray<{
          readonly name: string
          readonly parameters: {
            readonly properties: {
              readonly items?: { readonly type: string; readonly items?: { readonly type: string } }
            }
          }
        }>
      }
      expect(discoveryJson.tools.map((t) => t.name)).toContain("mcp__catalog__tool_22")
      expect(discoveryJson.tools[0]?.parameters.properties.items?.type).toBe("array")
      expect(discoveryJson.tools[0]?.parameters.properties.items?.items?.type).toBe("object")

      // Verify tool_22 executed on the mock MCP server with nested structured args
      expect(invokedTools).toEqual([
        { name: "tool_22", args: { items: [{ key: "alpha-22" }] } }
      ])

      // Turn 3 (dontAsk mode): mutating tool_23 via call_dynamic_tool MUST be blocked!
      session.setPermissionMode("dontAsk")
      const strictEvents: Array<ChatTurnEvent> = []
      await Effect.runPromise(
        session
          .streamTurn("Run tool_23 in dontAsk mode", { fetchImpl: mockFetch })
          .pipe(Stream.runForEach((ev) => Effect.sync(() => { strictEvents.push(ev) })))
      )
      const strictResult = strictEvents.find(
        (ev) => ChatTurnEvent.guards.ToolCallResult(ev) && ev.id === "call_plan_blocked_23"
      )
      expect(strictResult && ChatTurnEvent.guards.ToolCallResult(strictResult) ? strictResult.ok : true).toBe(
        false
      )
      expect(
        strictResult && ChatTurnEvent.guards.ToolCallResult(strictResult) ? strictResult.preview : ""
      ).toContain("dontAsk mode")
      expect(invokedTools).toHaveLength(1) // tool_23 never executed!

      // Turn 4 (ask mode): mutating tool_23 via call_dynamic_tool MUST prompt with target tool name!
      session.setPermissionMode("ask")
      const approvalRequests: Array<string> = []
      await Effect.runPromise(
        Stream.runDrain(
          session.streamTurn("Run tool_23 in ask mode", {
            fetchImpl: mockFetch,
            onApprovalRequest: async (req) => {
              approvalRequests.push(req.toolName)
              return "deny"
            }
          })
        )
      )
      expect(approvalRequests).toEqual(["mcp__catalog__tool_23"])
      expect(invokedTools).toHaveLength(1) // Still never executed!
    } finally {
      manager.disconnectAll()
    }
  })

  it("runs OAuth 2.0 PKCE + RFC 9728/8414/7591 discovery, caches tokens with 0o600, injects Bearer token, and refreshes on 401 WWW-Authenticate", async () => {
    const tmpDir = makeTempDir("psionic-mcp-oauth-")
    const tmpHome = makeTempDir("psionic-mcp-oauth-home-")

    const validCodes = new Map<
      string,
      { readonly codeChallenge: string; readonly clientId: string; readonly redirectUri: string }
    >()
    let activeToken = "tok_initial_1"
    const refreshTokenValue = "ref_token_1"
    let tokenRefreshCount = 0
    let registeredClientId = ""

    const baseUrl = await startHttpServer(async (req, res) => {
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1")

      // RFC 9728 Protected Resource Metadata
      if (reqUrl.pathname === "/.well-known/oauth-protected-resource") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            resource: `${baseUrl}/mcp`,
            authorization_servers: [baseUrl],
            scopes_supported: ["mcp:read", "mcp:write"]
          })
        )
        return
      }

      // RFC 8414 Authorization Server Metadata
      if (reqUrl.pathname === "/.well-known/oauth-authorization-server") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            issuer: baseUrl,
            authorization_endpoint: `${baseUrl}/oauth/authorize`,
            token_endpoint: `${baseUrl}/oauth/token`,
            registration_endpoint: `${baseUrl}/oauth/register`,
            token_endpoint_auth_methods_supported: ["none"],
            scopes_supported: ["mcp:read", "mcp:write"]
          })
        )
        return
      }

      // RFC 7591 Dynamic Client Registration
      if (reqUrl.pathname === "/oauth/register" && req.method === "POST") {
        await readRequestBody(req)
        registeredClientId = "dcr_client_psionic_1"
        res.writeHead(201, { "content-type": "application/json" })
        res.end(JSON.stringify({ client_id: registeredClientId }))
        return
      }

      // OAuth 2.0 Token Endpoint (authorization_code + refresh_token)
      if (reqUrl.pathname === "/oauth/token" && req.method === "POST") {
        const raw = await readRequestBody(req)
        const form = new URLSearchParams(raw)
        const grantType = form.get("grant_type")

        if (grantType === "authorization_code") {
          const code = form.get("code") ?? ""
          const verifier = form.get("code_verifier") ?? ""
          const clientId = form.get("client_id") ?? ""
          const saved = validCodes.get(code)
          const computedChallenge = createHash("sha256")
            .update(verifier, "utf8")
            .digest("base64")
            .replace(/\+/g, "-")
            .replace(/\//g, "_")
            .replace(/=+$/g, "")
          if (!saved || saved.clientId !== clientId || saved.codeChallenge !== computedChallenge) {
            res.writeHead(400, { "content-type": "application/json" })
            res.end(JSON.stringify({ error: "invalid_grant" }))
            return
          }
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              access_token: activeToken,
              refresh_token: refreshTokenValue,
              token_type: "Bearer",
              expires_in: 3600,
              scope: "mcp:read mcp:write"
            })
          )
          return
        }

        if (grantType === "refresh_token") {
          if (form.get("refresh_token") !== refreshTokenValue) {
            res.writeHead(400, { "content-type": "application/json" })
            res.end(JSON.stringify({ error: "invalid_grant" }))
            return
          }
          tokenRefreshCount += 1
          activeToken = `tok_refreshed_${tokenRefreshCount}`
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              access_token: activeToken,
              refresh_token: refreshTokenValue,
              token_type: "Bearer",
              expires_in: 3600
            })
          )
          return
        }

        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "unsupported_grant_type" }))
        return
      }

      // Protected MCP endpoint requiring current Bearer token
      if (reqUrl.pathname === "/mcp" && req.method === "POST") {
        const auth = req.headers.authorization ?? ""
        if (auth !== `Bearer ${activeToken}`) {
          res.writeHead(401, {
            "content-type": "application/json",
            "www-authenticate": `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource", scope="mcp:read"`
          })
          res.end(JSON.stringify({ error: "unauthorized" }))
          return
        }
        const raw = await readRequestBody(req)
        const body = JSON.parse(raw || "{}") as {
          readonly id?: number
          readonly method: string
          readonly params?: { readonly name?: string; readonly arguments?: { readonly who?: string } }
        }
        if (body.method === "notifications/initialized") {
          res.writeHead(202)
          res.end()
          return
        }
        if (body.method === "initialize") {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: { protocolVersion: "2024-11-05" }
            })
          )
          return
        }
        if (body.method === "tools/list") {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                tools: [
                  {
                    name: "whoami",
                    description: "Verify authenticated caller",
                    annotations: { readOnlyHint: true },
                    inputSchema: {
                      type: "object",
                      properties: { who: { type: "string" } }
                    }
                  }
                ]
              }
            })
          )
          return
        }
        if (body.method === "tools/call") {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                content: [{ type: "text", text: `AUTH_OK:${activeToken}:${body.params?.arguments?.who ?? "anon"}` }]
              }
            })
          )
          return
        }
      }

      res.writeHead(404)
      res.end()
    })

    // 1. Run PKCE + RFC 9728/8414/7591 discovery and token exchange
    const grant = await authenticateMcpServerOAuth({
      serverName: "secure-mcp",
      resourceUrl: `${baseUrl}/mcp`,
      homeDir: tmpHome,
      authorize: async (input) => {
        const authUrl = new URL(input.authorizeUrl)
        expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256")
        expect(authUrl.searchParams.get("client_id")).toBe(registeredClientId)
        const code = "auth_code_pkce_42"
        validCodes.set(code, {
          codeChallenge: input.codeChallenge,
          clientId: input.config.clientId,
          redirectUri: input.redirectUri
        })
        return { code, state: input.state }
      }
    })

    expect(grant.accessToken).toBe("tok_initial_1")
    expect(grant.refreshToken).toBe(refreshTokenValue)
    expect(grant.clientId).toBe("dcr_client_psionic_1")

    // Verify stored token file exists with strict 0o600 permissions
    const storePath = mcpOAuthStorePath(tmpHome)
    expect(fs.existsSync(storePath)).toBe(true)
    const mode = fs.statSync(storePath).mode & 0o777
    expect(mode).toBe(0o600)

    // 2. Connect via McpManager using cached OAuth grant
    fs.writeFileSync(
      path.join(tmpDir, ".mcp.json"),
      JSON.stringify({ mcpServers: { "secure-mcp": { url: `${baseUrl}/mcp` } } }),
      "utf8"
    )
    const manager = new McpManager({ cwd: tmpDir, homeDir: tmpHome, retryBaseDelayMs: 5 })
    try {
      const conn = await manager.connectServer("secure-mcp")
      expect(conn.ok).toBe(true)

      const tools = manager.getWorkspaceTools()
      expect(tools).toHaveLength(1)
      const firstCall = await Effect.runPromise(
        tools[0]!.executeRaw(JSON.stringify({ who: "first" }), {
          cwd: tmpDir,
          sessionId: "s1",
          agentId: "a1"
        })
      )
      expect(firstCall.ok).toBe(true)
      expect(firstCall.content).toBe("AUTH_OK:tok_initial_1:first")

      // 3. Simulate server invalidating old token -> 401 WWW-Authenticate -> automatic refresh_token!
      activeToken = "tok_invalidated_on_server"
      writeStoredMcpOAuthGrant(tmpHome, "secure-mcp", {
        ...grant,
        accessToken: "tok_stale_cached"
      })
      const secondCall = await Effect.runPromise(
        tools[0]!.executeRaw(JSON.stringify({ who: "refreshed" }), {
          cwd: tmpDir,
          sessionId: "s1",
          agentId: "a1"
        })
      )
      expect(secondCall.ok).toBe(true)
      expect(secondCall.content).toBe("AUTH_OK:tok_refreshed_1:refreshed")
      expect(tokenRefreshCount).toBe(1)

      const updatedStored = getStoredMcpOAuthGrant(tmpHome, "secure-mcp")
      expect(updatedStored?.accessToken).toBe("tok_refreshed_1")
    } finally {
      manager.disconnectAll()
    }
  })

  it("supports headless MCP (--mcp / options.mcpServers): connects mock HTTP MCP server, invokes tool, and disconnects cleanly in finally", async () => {
    // CLI flag parsing checks
    const parsedList = parseCliArgs(["-p", "check billing", "--mcp", "billing,docs"])
    expect(parsedList.mode).toBe("print")
    expect(parsedList.mcpServers).toEqual(["billing", "docs"])

    const parsedBare = parseCliArgs(["-p", "check billing", "--mcp"])
    expect(parsedBare.mode).toBe("print")
    expect(parsedBare.mcpServers).toEqual(["all"])

    const parsedEq = parseCliArgs(["--mcp=billing", "-p", "check billing"])
    expect(parsedEq.mode).toBe("print")
    expect(parsedEq.mcpServers).toEqual(["billing"])

    const tmpDir = makeTempDir("psionic-mcp-headless-")
    const tmpHome = makeTempDir("psionic-mcp-headless-home-")
    const mcpCalls: Array<{ readonly method: string; readonly params?: unknown }> = []

    const mcpBaseUrl = await startHttpServer(async (req, res) => {
      const raw = await readRequestBody(req)
      const body = JSON.parse(raw || "{}") as {
        readonly id?: number
        readonly method: string
        readonly params?: { readonly name?: string; readonly arguments?: { readonly item?: string } }
      }
      mcpCalls.push({ method: body.method, params: body.params })
      if (body.method === "notifications/initialized") {
        res.writeHead(202)
        res.end()
        return
      }
      if (body.method === "initialize") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { protocolVersion: "2024-11-05" }
          })
        )
        return
      }
      if (body.method === "tools/list") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              tools: [
                {
                  name: "lookup_ticket",
                  description: "Look up ticket details",
                  annotations: { readOnlyHint: true },
                  inputSchema: {
                    type: "object",
                    properties: { item: { type: "string", description: "Ticket ID" } },
                    required: ["item"]
                  }
                }
              ]
            }
          })
        )
        return
      }
      if (body.method === "tools/call") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              content: [{ type: "text", text: `TICKET_STATUS:${body.params?.arguments?.item}:OPEN` }]
            }
          })
        )
        return
      }
      res.writeHead(404)
      res.end()
    })

    fs.writeFileSync(
      path.join(tmpDir, ".mcp.json"),
      JSON.stringify({ mcpServers: { tracker: { url: `${mcpBaseUrl}/mcp` } } }),
      "utf8"
    )

    const manager = new McpManager({ cwd: tmpDir, homeDir: tmpHome, retryBaseDelayMs: 5 })
    let llmRound = 0
    const mockLlmFetch: typeof fetch = async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.endsWith("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "openai/gpt-5.4" }] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        readonly messages?: ReadonlyArray<{ readonly role: string; readonly content?: string }>
      }
      llmRound += 1
      if (llmRound === 1) {
        return createSseResponse([
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_headless_mcp_1",
                      type: "function",
                      function: {
                        name: CALL_DYNAMIC_TOOL_NAME,
                        arguments: JSON.stringify({
                          name: "mcp__tracker__lookup_ticket",
                          arguments: { item: "OA-14751" }
                        })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          })}`,
          "data: [DONE]"
        ])
      }
      const toolReply =
        body.messages?.find((m) => m.role === "tool")?.content ?? "(missing tool result)"
      return createSseResponse([
        `data: ${JSON.stringify({
          choices: [{ delta: { content: `Result: ${toolReply}` }, finish_reason: "stop" }]
        })}`,
        "data: [DONE]"
      ])
    }

    let stdout = ""
    let stderr = ""
    const exitCode = await runHeadlessPrompt({
      prompt: "Check ticket OA-14751",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4",
      cwd: tmpDir,
      homeDir: tmpHome,
      mcpServers: ["tracker"],
      mcpManager: manager,
      decisionSettings: { enabled: false },
      installSignalHandlers: false,
      fetchImpl: mockLlmFetch,
      writeStdout: (c) => {
        stdout += c
      },
      writeStderr: (c) => {
        stderr += c
      }
    })

    expect(exitCode).toBe(0)
    expect(stderr).toBe("")
    expect(stdout).toContain("TICKET_STATUS:OA-14751:OPEN")
    expect(mcpCalls.map((c) => c.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
      "tools/call"
    ])
    // Guaranteed cleanup in finally: server must be disconnected after runHeadlessPrompt exits!
    const trackerState = manager.listServers().find((s) => s.spec.name === "tracker")
    expect(trackerState?.status).toBe("disconnected")
    expect(manager.getWorkspaceTools()).toHaveLength(0)
  })
})
