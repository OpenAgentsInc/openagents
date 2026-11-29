import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs/promises"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import { assert } from "vitest"
import { McpCacheStore } from "../mcp/CacheStore.ts"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { McpGateway, McpGatewayError } from "../mcp/Gateway.ts"
import { McpGatewayRoutes } from "../mcp/GatewayRoutes.ts"
import { McpOAuthClient } from "../mcp/OAuthClient.ts"
import { validateProtectedResourceMetadata } from "../mcp/OAuthPolicy.ts"
import { validateOutputAgainstSchema } from "../mcp/OutputSchemaValidator.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"

const startNodeServer = async (
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>
): Promise<{ readonly server: http.Server; readonly origin: string }> => {
  const server = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.statusCode = 500
        res.end(JSON.stringify({ error: String(err) }))
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const addr = server.address() as { port: number }
  return { server, origin: `http://127.0.0.1:${addr.port}` }
}

const readHttpBody = async (req: http.IncomingMessage): Promise<string> => {
  const chunks: Array<Buffer> = []
  for await (const c of req) chunks.push(Buffer.from(c))
  return Buffer.concat(chunks).toString("utf8")
}

const getFreePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
    srv.on("error", reject)
  })

const waitForHealth = async (url: string, headers: Record<string, string>, timeoutMs = 10_000) => {
  const deadline = Date.now() + timeoutMs
  // arch-allow-timer: live MCP HTTP server startup readiness poll
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { headers })
      if (res.status === 200) return (await res.json()) as Record<string, unknown>
    } catch {
      // retry until bridge starts listening
    }
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

const waitUntil = async (
  predicate: () => Promise<boolean>,
  timeoutMs = 12_000,
  stepMs = 40
): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  // arch-allow-timer: live MCP gateway integration condition poll
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((r) => setTimeout(r, stepMs))
  }
  throw new Error("Timed out waiting for condition")
}

const waitForExit = (proc: ChildProcess, timeoutMs = 8_000): Promise<number | null> =>
  new Promise((resolve) => {
    if (proc.exitCode !== null) {
      resolve(proc.exitCode)
      return
    }
    const timer = setTimeout(() => resolve(proc.exitCode), timeoutMs)
    proc.once("exit", (code) => {
      clearTimeout(timer)
      resolve(code)
    })
  })

interface MockToolDef {
  readonly name: string
  readonly description?: string
  readonly inputSchema: Record<string, unknown>
  readonly outputSchema?: Record<string, unknown>
  readonly annotations?: Record<string, unknown>
}

/**
 * Minimal real HTTP MCP `2026-07-28` server for deterministic circuit breaker,
 * retry schedule, outputSchema, SessionHub, and OAuth loopback proxy tests.
 */
const startMockMcp2026Server = async (options: {
  readonly tools: ReadonlyArray<MockToolDef>
  readonly requireBearerToken?: string | undefined
  readonly cacheTtlMs?: number | undefined
  readonly onRequest?: (info: {
    readonly method: string
    readonly params: Record<string, unknown> | undefined
    readonly headers: http.IncomingHttpHeaders
  }) => { readonly httpStatus: number; readonly body?: unknown } | null
  readonly onToolCall: (
    name: string,
    args: Record<string, unknown>,
    headers: http.IncomingHttpHeaders
  ) =>
    | {
        readonly content: ReadonlyArray<{ readonly type: "text"; readonly text: string }>
        readonly structuredContent?: unknown
        readonly isError?: boolean
      }
    | { readonly httpStatus: number; readonly error: string }
}) => {
  const requests: Array<{ readonly method: string; readonly name?: string }> = []
  const srv = await startNodeServer(async (req, res) => {
    const raw = await readHttpBody(req)
    const msg = JSON.parse(raw || "{}") as {
      readonly id?: string | number
      readonly method?: string
      readonly params?: Record<string, unknown>
    }
    const method = msg.method ?? ""
    const targetName =
      typeof msg.params?.["name"] === "string" ? (msg.params["name"] as string) : undefined
    requests.push({ method, ...(targetName ? { name: targetName } : {}) })

    if (options.requireBearerToken) {
      const authHeader = String(req.headers["authorization"] ?? "")
      if (authHeader !== `Bearer ${options.requireBearerToken}`) {
        res.statusCode = 401
        res.setHeader(
          "www-authenticate",
          `Bearer realm="mock-mcp", resource_metadata="${srv.origin}/.well-known/oauth-protected-resource/mcp"`
        )
        res.setHeader("content-type", "application/json")
        res.end(JSON.stringify({ error: "invalid_token" }))
        return
      }
    }

    if (options.onRequest) {
      const intercepted = options.onRequest({ method, params: msg.params, headers: req.headers })
      if (intercepted) {
        res.statusCode = intercepted.httpStatus
        res.setHeader("content-type", "application/json")
        res.end(JSON.stringify(intercepted.body ?? { error: "intercepted" }))
        return
      }
    }

    const sendRpcResult = (result: Record<string, unknown>) => {
      res.statusCode = 200
      res.setHeader("content-type", "application/json")
      res.setHeader("mcp-protocol-version", "2026-07-28")
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id ?? 1,
          result: {
            resultType: "complete",
            _meta: {
              "io.modelcontextprotocol/serverInfo": { name: "mock-mcp-2026", version: "1.0.0" }
            },
            ...result
          }
        })
      )
    }

    if (method === "server/discover") {
      sendRpcResult({
        ttlMs: options.cacheTtlMs ?? 60_000,
        cacheScope: "private",
        supportedVersions: ["2026-07-28"],
        capabilities: { tools: {} }
      })
      return
    }

    if (method === "tools/list") {
      sendRpcResult({
        ttlMs: options.cacheTtlMs ?? 60_000,
        cacheScope: "private",
        tools: options.tools
      })
      return
    }

    if (method === "tools/call") {
      const name = String(msg.params?.["name"] ?? "")
      const args = (msg.params?.["arguments"] ?? {}) as Record<string, unknown>
      const out = options.onToolCall(name, args, req.headers)
      if ("httpStatus" in out) {
        res.statusCode = out.httpStatus
        res.setHeader("content-type", "application/json")
        res.end(JSON.stringify({ error: out.error }))
        return
      }
      sendRpcResult(out)
      return
    }

    res.statusCode = 400
    res.setHeader("content-type", "application/json")
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id ?? null,
        error: { code: -32601, message: `Method not found: ${method}` }
      })
    )
  })
  return { ...srv, requests }
}

const collectAllFileContents = async (dir: string): Promise<string> => {
  const chunks: Array<string> = []
  const walk = async (cur: string) => {
    const entries = await fs.readdir(cur, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      const full = path.join(cur, e.name)
      if (e.isDirectory()) {
        await walk(full)
      } else if (e.isFile()) {
        const text = await fs.readFile(full, "utf8").catch(() => "")
        chunks.push(text)
      }
    }
  }
  await walk(dir)
  return chunks.join("\n")
}

describe("MCP Gateway Hardening (#12): Circuit Breaker, Idempotent-Read Retries, outputSchema, SessionHub & Sandbox Loopback E2E", () => {
  it("circuit breaker opens after 3 consecutive transient failures, rejects fast while open, and recovers via half-open probe", async () => {
    let failUpstream = true
    let serverHitCount = 0

    const mockMcp = await startMockMcp2026Server({
      tools: [
        {
          name: "ping_status",
          description: "Check upstream health",
          inputSchema: { type: "object", properties: {} },
          annotations: { readOnlyHint: true }
        }
      ],
      onRequest: () => {
        serverHitCount += 1
        if (failUpstream) {
          return { httpStatus: 503, body: { error: "upstream_overloaded" } }
        }
        return null
      },
      onToolCall: () => ({
        content: [{ type: "text", text: "ok" }]
      })
    })

    try {
      const vaultLayer = McpCredentialVault.layerMemory("cb-test-vault-secret")
      const cacheLayer = McpCacheStore.layerMemory()
      const oauthLayer = McpOAuthClient.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(vaultLayer, FetchHttpClient.layer))
      )
      const gatewayLayer = McpGateway.layerWithConfig({
        circuitBreaker: { failureThreshold: 3, cooldownMs: 180 },
        readRetry: { maxRetries: 0, baseDelayMs: 5 }
      }).pipe(
        Layer.provideMerge(Layer.mergeAll(oauthLayer, cacheLayer, vaultLayer, FetchHttpClient.layer))
      )

      await Effect.runPromise(
        Effect.gen(function*() {
          const vault = yield* McpCredentialVault
          const gateway = yield* McpGateway

          yield* vault.upsertConnector("acct_cb", "proj_cb", {
            id: "flaky",
            name: "Flaky MCP",
            url: `${mockMcp.origin}/mcp`,
            authMode: "none"
          })
          // Separate tenant connector to prove strict isolation
          yield* vault.upsertConnector("acct_other", "proj_cb", {
            id: "flaky",
            name: "Flaky MCP Other",
            url: `${mockMcp.origin}/mcp`,
            authMode: "none"
          })

          const initialHealth = yield* gateway.getConnectorHealth("acct_cb", "proj_cb", "flaky")
          assert.strictEqual(initialHealth.state, "closed")
          assert.strictEqual(initialHealth.consecutiveFailures, 0)

          // Failures 1 & 2 keep circuit closed
          for (let i = 1; i <= 2; i += 1) {
            const res = yield* gateway.listProjectTools({
              accountId: "acct_cb",
              projectId: "proj_cb",
              publicOrigin: "http://127.0.0.1:5173",
              bypassCache: true
            })
            assert.strictEqual(res.errors.length, 1)
            const h = yield* gateway.getConnectorHealth("acct_cb", "proj_cb", "flaky")
            assert.strictEqual(h.state, "closed")
            assert.strictEqual(h.consecutiveFailures, i)
          }

          // Failure 3 trips circuit breaker -> OPEN
          const res3 = yield* gateway.listProjectTools({
            accountId: "acct_cb",
            projectId: "proj_cb",
            publicOrigin: "http://127.0.0.1:5173",
            bypassCache: true
          })
          assert.strictEqual(res3.errors.length, 1)
          const openHealth = yield* gateway.getConnectorHealth("acct_cb", "proj_cb", "flaky")
          assert.strictEqual(openHealth.state, "open")
          assert.strictEqual(openHealth.consecutiveFailures, 3)
          assert.isNumber(openHealth.openedAtMs)
          assert.isNumber(openHealth.nextProbeAtMs)

          // Other tenant's circuit remains closed
          const otherHealth = yield* gateway.getConnectorHealth("acct_other", "proj_cb", "flaky")
          assert.strictEqual(otherHealth.state, "closed")

          // Call while OPEN rejects fast with ZERO upstream HTTP calls!
          const hitsBeforeOpenCall = serverHitCount
          const fastFailErr = yield* gateway
            .callConnectorTool({
              accountId: "acct_cb",
              projectId: "proj_cb",
              connectorId: "flaky",
              toolName: "ping_status",
              publicOrigin: "http://127.0.0.1:5173"
            })
            .pipe(Effect.flip)
          assert.instanceOf(fastFailErr, McpGatewayError)
          assert.strictEqual(fastFailErr.status, 503)
          assert.strictEqual(fastFailErr.code, "circuit_open")
          assert.strictEqual(serverHitCount, hitsBeforeOpenCall)

          // arch-allow-timer: real-clock circuit-breaker cooldown window against live HTTP server
          yield* Effect.sleep("220 millis")
          const halfOpenView = yield* gateway.getConnectorHealth("acct_cb", "proj_cb", "flaky")
          assert.strictEqual(halfOpenView.state, "half_open")

          // Failed half-open probe re-opens the circuit immediately
          const failedProbe = yield* gateway.probeConnectorHealth({
            accountId: "acct_cb",
            projectId: "proj_cb",
            connectorId: "flaky",
            publicOrigin: "http://127.0.0.1:5173"
          })
          assert.strictEqual(failedProbe.state, "open")
          assert.isAbove(serverHitCount, hitsBeforeOpenCall)

          // Recover upstream, wait past cooldown, probe succeeds -> CLOSED!
          failUpstream = false
          // arch-allow-timer: real-clock circuit-breaker cooldown window against live HTTP server
          yield* Effect.sleep("220 millis")
          const recoveredHealth = yield* gateway.probeConnectorHealth({
            accountId: "acct_cb",
            projectId: "proj_cb",
            connectorId: "flaky",
            publicOrigin: "http://127.0.0.1:5173"
          })
          assert.strictEqual(recoveredHealth.state, "closed")
          assert.strictEqual(recoveredHealth.consecutiveFailures, 0)
          assert.isAtLeast(recoveredHealth.totalSuccesses, 1)

          // Normal tool listing now succeeds
          const okList = yield* gateway.listProjectTools({
            accountId: "acct_cb",
            projectId: "proj_cb",
            publicOrigin: "http://127.0.0.1:5173",
            bypassCache: true
          })
          assert.strictEqual(okList.errors.length, 0)
          assert.strictEqual(okList.tools.length, 1)
          assert.strictEqual(okList.tools[0]!.qualifiedName, "flaky__ping_status")
        }).pipe(Effect.provide(gatewayLayer))
      )
    } finally {
      mockMcp.server.close()
    }
  })

  it("retries transient 5xx failures for idempotent reads (listTools + readOnlyHint tools) and NEVER retries mutating callTool invocations", async () => {
    let listToolsAttempts = 0
    let readMetricAttempts = 0
    let createTicketAttempts = 0
    let unannotatedAttempts = 0

    const mockMcp = await startMockMcp2026Server({
      tools: [
        {
          name: "read_metric",
          description: "Read-only metric query",
          inputSchema: { type: "object", properties: { metric: { type: "string" } } },
          outputSchema: {
            type: "object",
            required: ["value"],
            properties: { value: { type: "number" } },
            additionalProperties: false
          },
          annotations: { readOnlyHint: true }
        },
        {
          name: "create_ticket",
          description: "Mutating ticket creation",
          inputSchema: { type: "object", properties: { title: { type: "string" } } },
          annotations: { readOnlyHint: false, destructiveHint: false }
        },
        {
          name: "delete_record",
          description: "Unannotated tool (defaults to non-read-only per MCP spec)",
          inputSchema: { type: "object", properties: { id: { type: "string" } } }
        }
      ],
      onRequest: ({ method }) => {
        if (method === "tools/list") {
          listToolsAttempts += 1
          if (listToolsAttempts <= 2) {
            return { httpStatus: 503, body: { error: "transient_list_failure" } }
          }
        }
        return null
      },
      onToolCall: (name) => {
        if (name === "read_metric") {
          readMetricAttempts += 1
          if (readMetricAttempts <= 2) {
            return { httpStatus: 503, error: "transient_read_failure" }
          }
          return {
            content: [{ type: "text", text: "42" }],
            structuredContent: { value: 42 }
          }
        }
        if (name === "create_ticket") {
          createTicketAttempts += 1
          return { httpStatus: 503, error: "upstream_503_after_possible_write" }
        }
        if (name === "delete_record") {
          unannotatedAttempts += 1
          return { httpStatus: 503, error: "upstream_503_unannotated" }
        }
        return { content: [{ type: "text", text: "unknown" }], isError: true }
      }
    })

    try {
      const vaultLayer = McpCredentialVault.layerMemory("retry-test-vault-secret")
      const cacheLayer = McpCacheStore.layerMemory()
      const oauthLayer = McpOAuthClient.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(vaultLayer, FetchHttpClient.layer))
      )
      const gatewayLayer = McpGateway.layerWithConfig({
        readRetry: { maxRetries: 2, baseDelayMs: 10, maxDelayMs: 40 },
        circuitBreaker: { failureThreshold: 10, cooldownMs: 5_000 }
      }).pipe(
        Layer.provideMerge(Layer.mergeAll(oauthLayer, cacheLayer, vaultLayer, FetchHttpClient.layer))
      )

      await Effect.runPromise(
        Effect.gen(function*() {
          const vault = yield* McpCredentialVault
          const gateway = yield* McpGateway

          yield* vault.upsertConnector("acct_retry", "proj_retry", {
            id: "ops",
            name: "Ops MCP",
            url: `${mockMcp.origin}/mcp`,
            authMode: "none"
          })

          // 1. Idempotent `listProjectTools` retries twice and succeeds on attempt 3
          const listed = yield* gateway.listProjectTools({
            accountId: "acct_retry",
            projectId: "proj_retry",
            publicOrigin: "http://127.0.0.1:5173"
          })
          assert.strictEqual(listed.errors.length, 0)
          assert.strictEqual(listed.tools.length, 3)
          assert.strictEqual(listToolsAttempts, 3)

          // 2. Read-only tool (`readOnlyHint === true`) retries transient 503 and succeeds on attempt 3
          const readOutcome = yield* gateway.callConnectorTool({
            accountId: "acct_retry",
            projectId: "proj_retry",
            connectorId: "ops",
            toolName: "read_metric",
            arguments: { metric: "p99_ms" },
            publicOrigin: "http://127.0.0.1:5173"
          })
          assert.strictEqual(readOutcome.status, "complete")
          if (readOutcome.status === "complete") {
            assert.deepStrictEqual(readOutcome.result.structuredContent, { value: 42 })
          }
          assert.strictEqual(readMetricAttempts, 3)

          // 3. Mutating tool (`readOnlyHint === false`) MUST NOT retry!
          const mutErr = yield* gateway
            .callConnectorTool({
              accountId: "acct_retry",
              projectId: "proj_retry",
              connectorId: "ops",
              toolName: "create_ticket",
              arguments: { title: "Do not duplicate me" },
              publicOrigin: "http://127.0.0.1:5173"
            })
            .pipe(Effect.flip)
          assert.strictEqual(mutErr.status, 503)
          assert.strictEqual(createTicketAttempts, 1)

          // 4. Unannotated tool (no `annotations.readOnlyHint`) defaults to non-read-only and MUST NOT retry!
          const unannErr = yield* gateway
            .callConnectorTool({
              accountId: "acct_retry",
              projectId: "proj_retry",
              connectorId: "ops",
              toolName: "delete_record",
              arguments: { id: "rec_1" },
              publicOrigin: "http://127.0.0.1:5173"
            })
            .pipe(Effect.flip)
          assert.strictEqual(unannErr.status, 503)
          assert.strictEqual(unannotatedAttempts, 1)
        }).pipe(Effect.provide(gatewayLayer))
      )
    } finally {
      mockMcp.server.close()
    }
  })

  it("enforces strict outputSchema validation on structuredContent (accepting valid output, rejecting violations with typed diagnostics)", async () => {
    // Direct unit checks on JSON Schema validator
    const complexSchema = {
      type: "object",
      required: ["status", "items"],
      additionalProperties: false,
      $defs: {
        Item: {
          type: "object",
          required: ["id", "score"],
          properties: {
            id: { type: "string", minLength: 2 },
            score: { type: "integer", minimum: 0, maximum: 100 }
          },
          additionalProperties: false
        }
      },
      properties: {
        status: { enum: ["ok", "degraded"] },
        items: { type: "array", minItems: 1, items: { $ref: "#/$defs/Item" } }
      }
    }
    assert.deepStrictEqual(
      validateOutputAgainstSchema({ status: "ok", items: [{ id: "ab", score: 95 }] }, complexSchema),
      []
    )
    const unitBad = validateOutputAgainstSchema(
      { status: "broken", items: [{ id: "x", score: 101.5 }], extra: true },
      complexSchema
    )
    assert.isAtLeast(unitBad.length, 3)

    // RFC 9728 parent-prefix PRM coverage (matches @modelcontextprotocol/conformance auth/metadata-var2)
    // while strictly rejecting sibling paths, partial-segment prefixes, deeper paths, and cross-origin PRMs.
    const rootPrmOk = await Effect.runPromise(
      validateProtectedResourceMetadata(
        {
          resource: "https://api.example.com",
          authorization_servers: ["https://auth.example.com"]
        },
        "https://api.example.com/mcp"
      )
    )
    assert.strictEqual(rootPrmOk.resource, "https://api.example.com")

    for (const badResource of [
      "https://api.example.com/mc",
      "https://api.example.com/other",
      "https://api.example.com/mcp/v2",
      "https://evil.example.com/mcp",
      "https://evil.example.com"
    ]) {
      const rejected = await Effect.runPromise(
        validateProtectedResourceMetadata(
          {
            resource: badResource,
            authorization_servers: ["https://auth.example.com"]
          },
          "https://api.example.com/mcp"
        ).pipe(Effect.flip)
      )
      assert.strictEqual(rejected._tag, "AudienceMismatchError")
    }

    // Live Gateway callTool enforcement
    let mode: "valid" | "missing_structured" | "wrong_type" | "extra_prop" | "tool_error" = "valid"
    let callCount = 0

    const mockMcp = await startMockMcp2026Server({
      tools: [
        {
          name: "get_issue",
          description: "Fetch issue details",
          inputSchema: { type: "object", properties: { id: { type: "string" } } },
          outputSchema: {
            type: "object",
            required: ["id", "title", "priority"],
            additionalProperties: false,
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              priority: { type: "integer", minimum: 0, maximum: 4 }
            }
          },
          annotations: { readOnlyHint: true }
        }
      ],
      onToolCall: () => {
        callCount += 1
        if (mode === "valid") {
          return {
            content: [{ type: "text", text: "Issue #12" }],
            structuredContent: { id: "ENG-12", title: "Ship MCP Gateway", priority: 1 }
          }
        }
        if (mode === "missing_structured") {
          return {
            content: [{ type: "text", text: "Forgot structuredContent" }]
          }
        }
        if (mode === "wrong_type") {
          return {
            content: [{ type: "text", text: "Bad types" }],
            structuredContent: { id: 12345, title: "Bad", priority: 99 }
          }
        }
        if (mode === "extra_prop") {
          return {
            content: [{ type: "text", text: "Unexpected prop" }],
            structuredContent: { id: "ENG-12", title: "Extra", priority: 1, leakedSecret: "nope" }
          }
        }
        return {
          content: [{ type: "text", text: "Issue not found" }],
          isError: true
        }
      }
    })

    try {
      const vaultLayer = McpCredentialVault.layerMemory("schema-test-vault-secret")
      const cacheLayer = McpCacheStore.layerMemory()
      const oauthLayer = McpOAuthClient.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(vaultLayer, FetchHttpClient.layer))
      )
      const gatewayLayer = McpGateway.layerWithConfig({
        readRetry: { maxRetries: 2, baseDelayMs: 5 },
        circuitBreaker: { failureThreshold: 2, cooldownMs: 5_000 }
      }).pipe(
        Layer.provideMerge(Layer.mergeAll(oauthLayer, cacheLayer, vaultLayer, FetchHttpClient.layer))
      )

      await Effect.runPromise(
        Effect.gen(function*() {
          const vault = yield* McpCredentialVault
          const gateway = yield* McpGateway

          yield* vault.upsertConnector("acct_schema", "proj_schema", {
            id: "linear",
            name: "Linear MCP",
            url: `${mockMcp.origin}/mcp`,
            authMode: "none"
          })

          // 1. Valid structuredContent passes cleanly
          const ok = yield* gateway.callConnectorTool({
            accountId: "acct_schema",
            projectId: "proj_schema",
            connectorId: "linear",
            toolName: "get_issue",
            arguments: { id: "ENG-12" },
            publicOrigin: "http://127.0.0.1:5173"
          })
          assert.strictEqual(ok.status, "complete")
          if (ok.status === "complete") {
            assert.deepStrictEqual(ok.result.structuredContent, {
              id: "ENG-12",
              title: "Ship MCP Gateway",
              priority: 1
            })
          }

          // 2. Missing structuredContent fails loudly with output_schema_violation (and does NOT retry!)
          mode = "missing_structured"
          const callsBeforeMissing = callCount
          const missingErr = yield* gateway
            .callConnectorTool({
              accountId: "acct_schema",
              projectId: "proj_schema",
              connectorId: "linear",
              toolName: "get_issue",
              arguments: { id: "ENG-12" },
              publicOrigin: "http://127.0.0.1:5173"
            })
            .pipe(Effect.flip)
          assert.strictEqual(missingErr.status, 502)
          assert.strictEqual(missingErr.code, "output_schema_violation")
          assert.include(missingErr.diagnostics?.join(" ") ?? "", "missing structuredContent")
          assert.strictEqual(callCount, callsBeforeMissing + 1)

          // 3. Wrong types / out-of-range integer fails with path diagnostics
          mode = "wrong_type"
          const wrongErr = yield* gateway
            .callConnectorTool({
              accountId: "acct_schema",
              projectId: "proj_schema",
              connectorId: "linear",
              toolName: "get_issue",
              arguments: { id: "ENG-12" },
              publicOrigin: "http://127.0.0.1:5173"
            })
            .pipe(Effect.flip)
          assert.strictEqual(wrongErr.code, "output_schema_violation")
          assert.include(wrongErr.diagnostics?.join(" ") ?? "", "$.id")
          assert.include(wrongErr.diagnostics?.join(" ") ?? "", "$.priority")

          // 4. Disallowed additionalProperties fails loudly
          mode = "extra_prop"
          const extraErr = yield* gateway
            .callConnectorTool({
              accountId: "acct_schema",
              projectId: "proj_schema",
              connectorId: "linear",
              toolName: "get_issue",
              arguments: { id: "ENG-12" },
              publicOrigin: "http://127.0.0.1:5173"
            })
            .pipe(Effect.flip)
          assert.strictEqual(extraErr.code, "output_schema_violation")
          assert.include(extraErr.diagnostics?.join(" ") ?? "", "$.leakedSecret")

          // 5. output_schema_violation does NOT trip the transport circuit breaker (threshold=2 already exceeded if counted)
          const healthAfterSchemaErrors = yield* gateway.getConnectorHealth(
            "acct_schema",
            "proj_schema",
            "linear"
          )
          assert.strictEqual(healthAfterSchemaErrors.state, "closed")

          // 6. Tool execution error (`isError: true`) is exempt from outputSchema enforcement
          mode = "tool_error"
          const toolErrRes = yield* gateway.callConnectorTool({
            accountId: "acct_schema",
            projectId: "proj_schema",
            connectorId: "linear",
            toolName: "get_issue",
            arguments: { id: "ENG-404" },
            publicOrigin: "http://127.0.0.1:5173"
          })
          assert.strictEqual(toolErrRes.status, "complete")
          if (toolErrRes.status === "complete") {
            assert.isTrue(toolErrRes.result.isError)
          }
        }).pipe(Effect.provide(gatewayLayer))
      )
    } finally {
      mockMcp.server.close()
    }
  })

  it("SessionHub marks live McpGateway connectors in MWW_PINNED with real tools while excluding inert metadata-only and unauthed connectors (#9 + #12)", async () => {
    const sentryServer = await startMockMcp2026Server({
      tools: [
        {
          name: "search_issues",
          description: "Search Sentry issues",
          inputSchema: { type: "object", properties: { q: { type: "string" } } },
          annotations: { readOnlyHint: true }
        },
        {
          name: "get_event",
          description: "Inspect a Sentry event",
          inputSchema: { type: "object", properties: { id: { type: "string" } } },
          annotations: { readOnlyHint: true }
        }
      ],
      onToolCall: () => ({ content: [{ type: "text", text: "ok" }] })
    })

    const customOpsServer = await startMockMcp2026Server({
      tools: [
        {
          name: "check_deploy",
          description: "Check rollout status",
          inputSchema: { type: "object", properties: {} },
          annotations: { readOnlyHint: true }
        }
      ],
      onToolCall: () => ({ content: [{ type: "text", text: "green" }] })
    })

    try {
      const dispatched: Array<{
        readonly task: string
        readonly projectId?: string | undefined
        readonly pinned?: string | undefined
        readonly recall?: ReadonlyArray<{ readonly task: string; readonly reply: string }> | undefined
      }> = []

      const mockBackend = Layer.succeed(
        WorkerBackend,
        WorkerBackend.of({
          mode: "remote_sandbox",
          health: () =>
            Effect.succeed({
              mode: "remote_sandbox" as const,
              controlPlaneOk: true,
              worker: { binary: "mock", source: "mock", ready: true, label: "mock" }
            }),
          attach: () =>
            Effect.succeed({
              mode: "remote_sandbox" as const,
              pid: null,
              sandboxId: "sbx_mcp_test",
              sendTask: (req) =>
                Effect.sync(() => {
                  dispatched.push({
                    task: req.task,
                    projectId: req.projectId,
                    pinned: req.pinned,
                    recall: req.recall
                  })
                }),
              sendAnswer: () => Effect.void,
              sendSteer: () => Effect.void,
              sendStop: () => Effect.void
            })
        })
      )

      const eventLayer = SessionEventStore.layerMemory
      const teamLayer = TeamProjectStore.layerMemory
      const wsLayer = ProjectWorkspaceStore.layerMemory.pipe(Layer.provide(teamLayer))
      const vaultLayer = McpCredentialVault.layerMemory("sessionhub-mcp-vault-secret")
      const cacheLayer = McpCacheStore.layerMemory()
      const oauthLayer = McpOAuthClient.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(vaultLayer, FetchHttpClient.layer))
      )
      const gatewayLayer = McpGateway.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(oauthLayer, cacheLayer, vaultLayer, FetchHttpClient.layer))
      )
      const hubLayer = SessionHub.layer.pipe(
        Layer.provide(Layer.mergeAll(mockBackend, eventLayer, teamLayer, wsLayer, vaultLayer, gatewayLayer))
      )
      const fullLayer = Layer.mergeAll(hubLayer, teamLayer, wsLayer, eventLayer, vaultLayer, gatewayLayer)

      await Effect.runPromise(
        Effect.gen(function*() {
          const teamStore = yield* TeamProjectStore
          const wsStore = yield* ProjectWorkspaceStore
          const vault = yield* McpCredentialVault
          const hub = yield* SessionHub

          const acct = "acct_live_mcp"
          const project = yield* teamStore.upsertProject(acct, {
            name: "Production Ops",
            goal: "Keep error budgets healthy",
            githubRepo: "OpenAgentsInc/openagents.com"
          })

          // Enable TWO metadata connectors in workspace store
          yield* wsStore.toggleConnector(acct, project.id, "sentry", { enabled: true })
          yield* wsStore.toggleConnector(acct, project.id, "linear", { enabled: true })

          // Wire ONLY Sentry + Custom Ops as LIVE connectors in McpCredentialVault
          yield* vault.upsertConnector(acct, project.id, {
            id: "sentry",
            name: "Sentry",
            url: `${sentryServer.origin}/mcp`,
            authMode: "none"
          })
          yield* vault.upsertConnector(acct, project.id, {
            id: "custom-ops",
            name: "Custom Ops",
            url: `${customOpsServer.origin}/mcp`,
            authMode: "none"
          })
          // Add an OAuth connector with NO stored token -> must NOT be advertised as live!
          yield* vault.upsertConnector(acct, project.id, {
            id: "slack",
            name: "Slack",
            url: "https://mcp.slack.example/mcp",
            authMode: "oauth"
          })

          yield* hub.startTurn(
            "sess_live_mcp_1",
            {
              task: "Investigate recent 500 spikes",
              projectId: project.id
            },
            { accountId: acct, accountKind: "person", label: "Ops User" }
          )

          assert.strictEqual(dispatched.length, 1)
          const sent = dispatched[0]!
          assert.strictEqual(sent.projectId, project.id)
          assert.isUndefined(sent.recall)
          assert.isString(sent.pinned)

          // Live mounted connectors appear as compact namespace summaries (progressive disclosure #19)
          // without dumping individual tool schemas/names into MWW_PINNED
          assert.include(sent.pinned!, "## Connected Project Tools (Live MCP)")
          assert.include(sent.pinned!, "Sentry (Logs & errors, namespace `sentry`, 2 tools)")
          assert.include(sent.pinned!, "Custom Ops (MCP, namespace `custom-ops`, 1 tool)")
          assert.include(sent.pinned!, "oa-mcp search --namespace")
          assert.notInclude(sent.pinned!, "`sentry__search_issues`")
          assert.notInclude(sent.pinned!, "`custom-ops__check_deploy`")

          // #9 invariant: inert metadata-only Linear & unauthenticated OAuth Slack MUST NOT appear
          assert.notInclude(sent.pinned!, "Linear")
          assert.notInclude(sent.pinned!, "Slack")
        }).pipe(Effect.provide(fullLayer))
      )
    } finally {
      sentryServer.server.close()
      customOpsServer.server.close()
    }
  })

  it(
    "E2E secret-isolated sandbox loopback proxy: oa-worker invokes OAuth-protected MCP tool via bridge-server /local/mcp/* with ZERO raw OAuth tokens in env, headers, or sandbox disk",
    { timeout: 20_000 },
    async () => {
    const rawOAuthAccessToken = "oa_secret_oauth_access_token_DO_NOT_LEAK_987654"
    const rawOAuthRefreshToken = "oa_secret_oauth_refresh_token_DO_NOT_LEAK_111111"
    const bridgeToken = "e2e_bridge_secret_token_only_for_cp_55555"
    const vaultSecret = "e2e_vault_master_secret_DO_NOT_LEAK_77777"
    const prevBridgeEnv = process.env["OA_SANDBOX_BRIDGE_TOKEN"]
    process.env["OA_SANDBOX_BRIDGE_TOKEN"] = bridgeToken

    const observedUpstreamAuthHeaders: Array<string> = []
    const upstreamMcp = await startMockMcp2026Server({
      requireBearerToken: rawOAuthAccessToken,
      tools: [
        {
          name: "list_prs",
          description: "List open pull requests",
          inputSchema: {
            type: "object",
            required: ["repo"],
            properties: { repo: { type: "string" } }
          },
          outputSchema: {
            type: "object",
            required: ["repo", "prs"],
            additionalProperties: false,
            properties: {
              repo: { type: "string" },
              prs: {
                type: "array",
                items: {
                  type: "object",
                  required: ["number", "title"],
                  properties: {
                    number: { type: "integer" },
                    title: { type: "string" }
                  }
                }
              }
            }
          },
          annotations: { readOnlyHint: true }
        }
      ],
      onRequest: ({ headers }) => {
        observedUpstreamAuthHeaders.push(String(headers["authorization"] ?? ""))
        return null
      },
      onToolCall: (name, args) => {
        if (name === "list_prs") {
          return {
            content: [{ type: "text", text: "PR #12 open" }],
            structuredContent: {
              repo: String(args["repo"] ?? ""),
              prs: [{ number: 12, title: "Ship Effect v4 MCP Gateway" }]
            }
          }
        }
        return { content: [{ type: "text", text: "unknown" }], isError: true }
      }
    })

    // Control Plane server hosting McpGatewayRoutes + encrypted McpCredentialVault
    const cpSecret = "e2e_cp_auth_secret_0123456789!"
    const authInstance = Auth.make({
      mode: "required",
      sessionSecret: cpSecret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
    const vaultInstance = McpCredentialVault.make({ secret: vaultSecret })
    const vaultLayer = Layer.succeed(McpCredentialVault, vaultInstance)
    const cacheLayer = McpCacheStore.layerMemory()
    const oauthLayer = McpOAuthClient.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(vaultLayer, FetchHttpClient.layer))
    )
    const gatewayLayer = McpGateway.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(oauthLayer, cacheLayer, vaultLayer, FetchHttpClient.layer))
    )
    const cpRoutesLayer = Layer.mergeAll(McpGatewayRoutes, HttpServer.layerServices).pipe(
      Layer.provide(Layer.mergeAll(Layer.succeed(Auth, authInstance), gatewayLayer, HttpServer.layerServices))
    )
    const cpWeb = HttpRouter.toWebHandler(cpRoutesLayer)
    const cpServer = await startNodeServer(async (req, res) => {
      if (req.url?.endsWith("/api/internal/sandbox/events")) {
        await readHttpBody(req)
        res.statusCode = 200
        res.setHeader("content-type", "application/json")
        res.end(JSON.stringify({ ok: true, lastEventId: 1 }))
        return
      }
      const rawBody = req.method !== "GET" && req.method !== "HEAD" ? await readHttpBody(req) : undefined
      const webReq = new Request(`${cpServer.origin}${req.url || "/"}`, {
        method: req.method ?? "GET",
        headers: req.headers as Record<string, string>,
        ...(rawBody !== undefined ? { body: rawBody } : {})
      })
      const webRes = await cpWeb.handler(webReq)
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-mcp-loopback-e2e-"))
    const ws = path.join(tmpDir, "workspace")
    const cacheDir = path.join(tmpDir, "cache")
    const workerScript = path.join(tmpDir, "mcp-probe-worker.mjs")
    const workerReportPath = path.join(tmpDir, "worker-report.json")
    await fs.mkdir(ws, { recursive: true })
    await fs.mkdir(cacheDir, { recursive: true })

    // Pre-populate the encrypted Control Plane vault with an OAuth connector + OAuth access/refresh tokens
    const accountId = "acct_e2e_sandbox"
    const projectId = "proj_e2e_sandbox"
    const asIssuer = "https://oauth.github-mock.example"
    await Effect.runPromise(
      Effect.gen(function*() {
        yield* vaultInstance.upsertConnector(accountId, projectId, {
          id: "gh",
          name: "GitHub MCP",
          url: `${upstreamMcp.origin}/mcp`,
          authMode: "oauth",
          scopes: ["repo:read"]
        })
        yield* vaultInstance.setConnectorLastIssuer(accountId, projectId, "gh", asIssuer)
        yield* vaultInstance.putToken(
          {
            accountId,
            projectId,
            asIssuer,
            resourceUri: `${upstreamMcp.origin}/mcp`
          },
          {
            accessToken: rawOAuthAccessToken,
            refreshToken: rawOAuthRefreshToken,
            tokenType: "Bearer",
            scopes: ["repo:read"],
            expiresAtMs: Date.now() + 3600_000
          }
        )
      })
    )

    // Verify user connector health HTTP route also exposes closed circuit breaker state cleanly
    const userBearer = signSessionToken(
      { accountId, kind: "person", label: "Sandbox User", email: "user@openagents.com" },
      cpSecret
    )
    const connectorsRes = await fetch(`${cpServer.origin}/api/projects/${projectId}/mcp/connectors`, {
      headers: { authorization: `Bearer ${userBearer}` }
    })
    assert.strictEqual(connectorsRes.status, 200)
    const connectorsJson = (await connectorsRes.json()) as {
      connectors: Array<{ id: string; health: { state: string } }>
    }
    assert.strictEqual(connectorsJson.connectors.length, 1)
    assert.strictEqual(connectorsJson.connectors[0]!.health.state, "closed")
    assert.notInclude(JSON.stringify(connectorsJson), rawOAuthAccessToken)

    // Write mock oa-worker that invokes `/local/mcp/tools` and `/local/mcp/call` using ONLY its loopback env vars
    await fs.writeFile(
      workerScript,
      `#!${process.execPath}
import fs from "node:fs"
import readline from "node:readline"

const emit = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n")
emit({ kind: "ready" })

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on("line", async (line) => {
  const msg = JSON.parse(line || "{}")
  if (!msg.task) return
  emit({ kind: "turn", turn: 1, source: "worker", id: "t-1", text: "" })

  const mcpUrl = process.env.OA_SANDBOX_MCP_URL || ""
  const mcpSecret = process.env.OA_SANDBOX_MCP_SECRET || ""
  const authFilePath = process.env.OA_DESKTOP_AUTH_FILE || ""
  const authFileRaw = authFilePath ? fs.readFileSync(authFilePath, "utf8") : ""

  // 1. Unauthorized loopback probe with bad secret must fail with 401
  const badRes = await fetch(mcpUrl + "/tools", {
    method: "POST",
    headers: { "content-type": "application/json", "x-oa-session-secret": "wrong_secret" },
    body: JSON.stringify({})
  })

  // 2. List tools via loopback proxy (intentionally spoofing accountId and omitting projectId)
  const toolsRes = await fetch(mcpUrl + "/tools", {
    method: "POST",
    headers: { "content-type": "application/json", "x-oa-session-secret": mcpSecret },
    body: JSON.stringify({ accountId: "acct_attacker_spoof" })
  })
  const toolsBody = await toolsRes.json()

  // 3. Call OAuth-protected tool via loopback proxy
  const callRes = await fetch(mcpUrl + "/call", {
    method: "POST",
    headers: { "content-type": "application/json", "x-oa-session-secret": mcpSecret },
    body: JSON.stringify({
      qualifiedName: "gh__list_prs",
      arguments: { repo: "OpenAgentsInc/openagents.com" }
    })
  })
  const callBody = await callRes.json()

  fs.writeFileSync(
    ${JSON.stringify(workerReportPath)},
    JSON.stringify({
      envDump: JSON.stringify(process.env),
      mcpUrl,
      mcpSecret,
      authFilePath,
      authFileRaw,
      badStatus: badRes.status,
      toolsStatus: toolsRes.status,
      toolsBody,
      callStatus: callRes.status,
      callBody
    })
  )

  const reply = "mcp_ok:" + JSON.stringify(callBody.result?.structuredContent ?? {})
  emit({ kind: "reply", text: reply })
  emit({ kind: "ended", ending: "finished", text: reply })
})
`,
      { mode: 0o755 }
    )

    const bridgePort = await getFreePort()
    const bridgeBaseUrl = `http://127.0.0.1:${bridgePort}`
    const bridge = spawn(
      process.execPath,
      ["--experimental-strip-types", path.resolve("src/sandbox/bridge-server.ts")],
      {
        env: {
          ...process.env,
          PORT: String(bridgePort),
          OA_SANDBOX_BRIDGE_HOST: "127.0.0.1",
          OA_SANDBOX_BRIDGE_TOKEN: bridgeToken,
          OA_MCP_VAULT_SECRET: vaultSecret,
          OA_WORKER_BIN: workerScript,
          OA_SANDBOX_WORKSPACE: ws,
          OA_SANDBOX_REPO_CACHE: cacheDir,
          OA_CONTROL_PLANE_ORIGIN: cpServer.origin
        },
        stdio: ["ignore", "pipe", "pipe"]
      }
    )

    const sessionId = "mcp-loopback-e2e-1"
    try {
      await waitForHealth(`${bridgeBaseUrl}/health`, { "x-oa-sandbox-token": bridgeToken })

      const turnRes = await fetch(`${bridgeBaseUrl}/sessions/${sessionId}/turn`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-oa-sandbox-token": bridgeToken
        },
        body: JSON.stringify({
          task: "List open PRs using GitHub MCP",
          accountId,
          projectId,
          callbackUrl: `${cpServer.origin}/api/internal/sandbox/events`,
          bootSandbox: false,
          loadDesktopHosts: false,
          repos: []
        })
      })
      assert.strictEqual(turnRes.status, 202)

      await waitUntil(async () => {
        try {
          await fs.access(workerReportPath)
          return true
        } catch {
          return false
        }
      })

      const report = JSON.parse(await fs.readFile(workerReportPath, "utf8")) as {
        readonly envDump: string
        readonly mcpUrl: string
        readonly mcpSecret: string
        readonly authFilePath: string
        readonly authFileRaw: string
        readonly badStatus: number
        readonly toolsStatus: number
        readonly toolsBody: { readonly tools: ReadonlyArray<{ readonly qualifiedName: string }> }
        readonly callStatus: number
        readonly callBody: {
          readonly status: string
          readonly result: {
            readonly structuredContent: {
              readonly repo: string
              readonly prs: ReadonlyArray<{ readonly number: number; readonly title: string }>
            }
          }
        }
      }

      // 1. Worker received loopback URL + random session secret (NOT bridge token, NOT OAuth token!)
      assert.strictEqual(report.mcpUrl, `${bridgeBaseUrl}/local/mcp`)
      assert.isAbove(report.mcpSecret.length, 20)
      assert.notStrictEqual(report.mcpSecret, bridgeToken)
      assert.notStrictEqual(report.mcpSecret, rawOAuthAccessToken)

      // 2. Bad session secret rejected with 401
      assert.strictEqual(report.badStatus, 401)

      // 3. Tools discovery & OAuth-authenticated tool call succeeded through loopback proxy!
      assert.strictEqual(report.toolsStatus, 200)
      assert.isTrue(report.toolsBody.tools.some((t) => t.qualifiedName === "gh__list_prs"))
      assert.strictEqual(report.callStatus, 200)
      assert.strictEqual(report.callBody.status, "complete")
      assert.strictEqual(report.callBody.result.structuredContent.repo, "OpenAgentsInc/openagents.com")
      assert.strictEqual(report.callBody.result.structuredContent.prs[0]!.number, 12)

      // 4. Upstream OAuth-protected MCP server DID receive the vaulted Bearer token from Control Plane
      assert.isAtLeast(observedUpstreamAuthHeaders.length, 2)
      assert.isTrue(
        observedUpstreamAuthHeaders.every((h) => h === `Bearer ${rawOAuthAccessToken}`)
      )

      // 5. ZERO raw OAuth tokens, refresh tokens, bridge tokens, or vault secrets anywhere in worker env, auth file, responses, or sandbox disk!
      const diskDump = await collectAllFileContents(ws)
      const combinedSandboxSurface = [
        report.envDump,
        report.authFileRaw,
        JSON.stringify(report.toolsBody),
        JSON.stringify(report.callBody),
        diskDump
      ].join("\n")

      assert.notInclude(combinedSandboxSurface, rawOAuthAccessToken)
      assert.notInclude(combinedSandboxSurface, rawOAuthRefreshToken)
      assert.notInclude(combinedSandboxSurface, bridgeToken)
      assert.notInclude(combinedSandboxSurface, vaultSecret)
    } finally {
      bridge.kill("SIGTERM")
      await waitForExit(bridge)
      if (prevBridgeEnv === undefined) delete process.env["OA_SANDBOX_BRIDGE_TOKEN"]
      else process.env["OA_SANDBOX_BRIDGE_TOKEN"] = prevBridgeEnv
      upstreamMcp.server.close()
      cpServer.server.close()
      await cpWeb.dispose()
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  }
  )
})
