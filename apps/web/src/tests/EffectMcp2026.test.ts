import http from "node:http"
import { describe, it } from "@effect/vitest"
import { Context, Duration, Effect, Exit, Fiber, Layer, Schema } from "effect"
import { McpClient, McpProtocol, McpTest } from "effect/ai"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import { TestClock } from "effect/testing"
import { assert } from "vitest"
import {
  McpCacheStore,
  type McpCacheKey
} from "../mcp/CacheStore.ts"
import {
  makeControlPlaneRegistrations,
  OPENAGENTS_CONTROL_PLANE_SKILL_URI
} from "../mcp/ControlPlaneServer.ts"
import { formatTurnTaskId, MCP_TASKS_EXTENSION_ID } from "../mcp/ext/Tasks.ts"
import { McpHttpRoutes } from "../mcp/HttpRoutes.ts"
import {
  assertSecureMcpEndpoint,
  canonicalizeResourceUri,
  formatWwwAuthenticateBearer,
  hasRequiredScopes,
  mergeScopes,
  parseWwwAuthenticateBearer,
  protectedResourceMetadataUrls,
  validateAuthorizationServerMetadata,
  validateClientIdMetadataDocument,
  validateProtectedResourceMetadata
} from "../mcp/OAuthPolicy.ts"
import { ALL_MCP_SCOPES, signMcpAccessToken } from "../mcp/OAuthServer.ts"
import {
  MCP_REQUEST_STATE_EXPIRED_CODE,
  MCP_REQUEST_STATE_INVALID_CODE,
  McpRequestState
} from "../mcp/RequestState.ts"
import { extractW3cTraceMeta, injectW3cTraceMeta, redactMcpMeta } from "../mcp/Telemetry.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

describe("Phase 0: Effect MCP 2026-07-28 Primitives", () => {
  it.effect("OAuthPolicy enforces HTTPS/loopback, RFC 8707 canonicalization, PRM/AS/CIMD validation, and WWW-Authenticate parsing", () =>
    Effect.gen(function*() {
      // HTTPS and loopback endpoints pass; plain remote HTTP fails
      const httpsUrl = yield* assertSecureMcpEndpoint("https://openagents.com/mcp")
      assert.strictEqual(httpsUrl.hostname, "openagents.com")
      const loopbackUrl = yield* assertSecureMcpEndpoint("http://127.0.0.1:4774/mcp")
      assert.strictEqual(loopbackUrl.port, "4774")

      const insecureExit = yield* Effect.exit(assertSecureMcpEndpoint("http://mcp.example.com/mcp"))
      assert.isTrue(Exit.isFailure(insecureExit))

      const fragmentExit = yield* Effect.exit(assertSecureMcpEndpoint("https://openagents.com/mcp#frag"))
      assert.isTrue(Exit.isFailure(fragmentExit))

      // RFC 8707 canonicalization
      const canon = yield* canonicalizeResourceUri("HTTPS://OpenAgents.COM:443/mcp/")
      assert.strictEqual(canon, "https://openagents.com/mcp")

      const discoveryUrls = yield* protectedResourceMetadataUrls("https://openagents.com/mcp")
      assert.deepStrictEqual(discoveryUrls, [
        "https://openagents.com/.well-known/oauth-protected-resource/mcp",
        "https://openagents.com/.well-known/oauth-protected-resource"
      ])

      // PRM validation catches audience mismatch
      const goodPrm = yield* validateProtectedResourceMetadata(
        {
          resource: "https://openagents.com/mcp",
          authorization_servers: ["https://auth.openagents.com"],
          scopes_supported: ["mcp:read", "mcp:write"]
        },
        "https://openagents.com/mcp"
      )
      assert.strictEqual(goodPrm.resource, "https://openagents.com/mcp")

      const badAudience = yield* Effect.exit(
        validateProtectedResourceMetadata(
          {
            resource: "https://other.example/mcp",
            authorization_servers: ["https://auth.openagents.com"]
          },
          "https://openagents.com/mcp"
        )
      )
      assert.isTrue(Exit.isFailure(badAudience))

      // AS metadata enforces PKCE S256
      const badAs = yield* Effect.exit(
        validateAuthorizationServerMetadata({
          issuer: "https://auth.openagents.com",
          authorization_endpoint: "https://auth.openagents.com/authorize",
          token_endpoint: "https://auth.openagents.com/token",
          code_challenge_methods_supported: ["plain"]
        })
      )
      assert.isTrue(Exit.isFailure(badAs))

      // CIMD enforces non-root path & no shared secret
      const badCimdRoot = yield* Effect.exit(
        validateClientIdMetadataDocument({
          client_id: "https://openagents.com/",
          client_name: "OpenAgents",
          redirect_uris: ["https://openagents.com/cb"]
        })
      )
      assert.isTrue(Exit.isFailure(badCimdRoot))

      const badCimdAuth = yield* Effect.exit(
        validateClientIdMetadataDocument({
          client_id: "https://openagents.com/.well-known/oauth-client.json",
          client_name: "OpenAgents",
          redirect_uris: ["https://openagents.com/cb"],
          token_endpoint_auth_method: "client_secret_basic"
        })
      )
      assert.isTrue(Exit.isFailure(badCimdAuth))

      // WWW-Authenticate round-trip + scope union
      const header = formatWwwAuthenticateBearer({
        realm: "openagents-mcp",
        resourceMetadata: "https://openagents.com/.well-known/oauth-protected-resource/mcp",
        scope: ["mcp:read", "mcp:desktop"],
        error: "insufficient_scope",
        errorDescription: "Desktop execution requires mcp:desktop"
      })
      const parsed = parseWwwAuthenticateBearer(header)
      assert.isNotNull(parsed)
      assert.strictEqual(parsed!.resourceMetadata, "https://openagents.com/.well-known/oauth-protected-resource/mcp")
      assert.strictEqual(parsed!.error, "insufficient_scope")
      assert.deepStrictEqual(parsed!.scopes, ["mcp:read", "mcp:desktop"])

      const merged = mergeScopes(["mcp:read"], ["mcp:read", "mcp:desktop"])
      assert.deepStrictEqual(merged, ["mcp:read", "mcp:desktop"])
      assert.isTrue(hasRequiredScopes(merged, ["mcp:desktop"]))
      assert.isFalse(hasRequiredScopes(["mcp:read"], ["mcp:desktop"]))
    })
  )

  it.effect("McpRequestState encrypts/binds tokens, blocks single-use replay (-32020), and rejects cross-account/tampered tokens (-32022)", () =>
    Effect.gen(function*() {
      const state = yield* McpRequestState
      const PayloadSchema = Schema.Struct({
        step: Schema.String,
        conversationId: Schema.String
      })
      const aliceBinding = { accountId: "acct_alice", toolName: "desktop_exec" }
      const bobBinding = { accountId: "acct_bob", toolName: "desktop_exec" }
      const otherToolBinding = { accountId: "acct_alice", toolName: "send_message" }

      const token = yield* state.seal(
        aliceBinding,
        { step: "confirm_cwd", conversationId: "conv_123" },
        { ttlMs: 30_000, singleUse: true }
      )
      assert.isTrue(token.startsWith("oa1."))

      // Cross-account replay rejected with -32022
      const wrongAccount = yield* state.open(bobBinding, token, PayloadSchema).pipe(Effect.flip)
      assert.strictEqual(wrongAccount.code, MCP_REQUEST_STATE_INVALID_CODE)

      // Cross-tool replay rejected with -32022
      const wrongTool = yield* state.open(otherToolBinding, token, PayloadSchema).pipe(Effect.flip)
      assert.strictEqual(wrongTool.code, MCP_REQUEST_STATE_INVALID_CODE)

      // Tampered token rejected with -32022
      const tampered = `${token.slice(0, -2)}AA`
      const tamperedErr = yield* state.open(aliceBinding, tampered, PayloadSchema).pipe(Effect.flip)
      assert.strictEqual(tamperedErr.code, MCP_REQUEST_STATE_INVALID_CODE)

      // First consume succeeds
      const opened = yield* state.consume(aliceBinding, token, PayloadSchema)
      assert.deepStrictEqual(opened.payload, { step: "confirm_cwd", conversationId: "conv_123" })

      // Second consume (replay) fails with -32020
      const replayErr = yield* state.consume(aliceBinding, token, PayloadSchema).pipe(Effect.flip)
      assert.strictEqual(replayErr.code, MCP_REQUEST_STATE_EXPIRED_CODE)

      // TTL expiry under TestClock fails with -32020
      const expiringToken = yield* state.seal(
        aliceBinding,
        { step: "ttl_test", conversationId: "conv_456" },
        { ttlMs: 10_000 }
      )
      yield* TestClock.adjust(Duration.seconds(11))
      const expiredErr = yield* state.open(aliceBinding, expiringToken, PayloadSchema).pipe(Effect.flip)
      assert.strictEqual(expiredErr.code, MCP_REQUEST_STATE_EXPIRED_CODE)
    }).pipe(
      Effect.provide(McpRequestState.layer({ secret: "unit-test-request-state-secret-key" }))
    )
  )

  it.effect("McpCacheStore isolates private entries per principal, shares public entries, ignores ttlMs=0, and honors TestClock expiry", () =>
    Effect.gen(function*() {
      const cache = yield* McpCacheStore

      const aliceKey: McpCacheKey = {
        serverUrl: "https://openagents.com/mcp",
        principalKey: "acct_alice",
        method: "tools/list"
      }
      const bobKey: McpCacheKey = {
        serverUrl: "https://openagents.com/mcp",
        principalKey: "acct_bob",
        method: "tools/list"
      }

      // ttlMs === 0 MUST NOT be cached
      const storedZero = yield* cache.set(aliceKey, ["a"], { ttlMs: 0, cacheScope: "private" })
      assert.isFalse(storedZero)
      assert.isUndefined(yield* cache.get(aliceKey))

      // Private cache entry MUST NOT bleed from Alice to Bob
      const storedPriv = yield* cache.set(aliceKey, ["alice-secret-tool"], {
        ttlMs: 30_000,
        cacheScope: "private"
      })
      assert.isTrue(storedPriv)
      assert.deepStrictEqual(yield* cache.get<ReadonlyArray<string>>(aliceKey), ["alice-secret-tool"])
      assert.isUndefined(yield* cache.get<ReadonlyArray<string>>(bobKey))

      // Public cache entry IS shared across principals
      const pubAliceKey: McpCacheKey = { ...aliceKey, method: "server/discover" }
      const pubBobKey: McpCacheKey = { ...bobKey, method: "server/discover" }
      let fetchCalls = 0
      const first = yield* cache.getOrFetch(
        pubAliceKey,
        Effect.sync(() => {
          fetchCalls += 1
          return {
            value: { server: "openagents-mcp" },
            cacheHint: { ttlMs: 15_000, cacheScope: "public" as const }
          }
        })
      )
      assert.isFalse(first.fromCache)
      const second = yield* cache.getOrFetch(
        pubBobKey,
        Effect.sync(() => {
          fetchCalls += 1
          return {
            value: { server: "should-not-run" },
            cacheHint: { ttlMs: 15_000, cacheScope: "public" as const }
          }
        })
      )
      assert.isTrue(second.fromCache)
      assert.deepStrictEqual(second.value, { server: "openagents-mcp" })
      assert.strictEqual(fetchCalls, 1)

      // Advance TestClock past TTL -> expires cleanly
      yield* TestClock.adjust(Duration.seconds(16))
      assert.isUndefined(yield* cache.get(pubBobKey))
      // Private entry with 30s TTL is still alive at t=16s, expires at t=31s
      assert.deepStrictEqual(yield* cache.get<ReadonlyArray<string>>(aliceKey), ["alice-secret-tool"])
      yield* TestClock.adjust(Duration.seconds(15))
      assert.isUndefined(yield* cache.get(aliceKey))
    }).pipe(Effect.provide(McpCacheStore.layerMemory()))
  )

  it("Telemetry extracts W3C traceparent and redacts sensitive fields", () => {
    const validTp = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
    const meta = extractW3cTraceMeta({
      traceparent: validTp,
      tracestate: "oa=1",
      baggage: "env=prod"
    })
    assert.strictEqual(meta.traceparent, validTp)
    assert.strictEqual(meta.tracestate, "oa=1")
    const injected = injectW3cTraceMeta({ progressToken: "p1" }, meta)
    assert.strictEqual(injected["traceparent"], validTp)
    assert.strictEqual(injected["progressToken"], "p1")

    const redacted = redactMcpMeta({
      authorization: "Bearer super-secret",
      apiKey: "sk-12345",
      nested: { sessionToken: "tok", safeField: "ok" }
    }) as Record<string, any>
    assert.strictEqual(redacted["authorization"], "[REDACTED]")
    assert.strictEqual(redacted["apiKey"], "[REDACTED]")
    assert.strictEqual(redacted["nested"]["sessionToken"], "[REDACTED]")
    assert.strictEqual(redacted["nested"]["safeField"], "ok")
  })
})

describe("Phase 1: Effect MCP 2026-07-28 Server (McpTest + Live HTTP + McpClient + Skills + Tasks)", () => {
  it.effect("McpTest drives tools, structuredContent, resources, templates, completions, and prompts on v2026_07_28", () =>
    Effect.scoped(Effect.gen(function*() {
      const storesLayer = Layer.mergeAll(
        Auth.layerDev("acct_test_alice"),
        SessionEventStore.layerMemory,
        WorkerBackend.layerUnattached(),
        DesktopHostHub.layerMemory
      )
      const controlPlaneLayer = SessionHub.layer.pipe(Layer.provideMerge(storesLayer))
      const registrations = makeControlPlaneRegistrations({
        fallbackAccount: {
          accountId: "acct_test_alice",
          kind: "person",
          label: "Alice",
          sessionId: "sess_alice",
          scopes: ALL_MCP_SCOPES,
          origin: "https://openagents.com"
        },
        fallbackOrigin: "https://openagents.com"
      }).pipe(Layer.provide(controlPlaneLayer))

      const client = yield* McpTest.makeClient(registrations, {
        protocols: [McpProtocol.v2026_07_28],
        name: "openagents-mcp",
        version: "2.0.0"
      })

      assert.strictEqual(client.protocolVersion, "2026-07-28")

      // 1. tools/list emits all 94 tools (8 core + 31 Projects v2 + 6 Traces + 9 Preview/HtmlRender + 12 Runtimes + 6 Capabilities + 5 Browser + 3 Web/Reader + 9 Personal Connectors + 5 Briefings) with outputSchema & MCP annotations
      const toolsRes = yield* client.listTools()
      const byName = new Map(toolsRes.tools.map((t) => [t.name, t]))
      assert.strictEqual(byName.size, 94)
      assert.isDefined(byName.get("list_conversations")?.outputSchema)
      assert.strictEqual(byName.get("list_conversations")?.annotations?.readOnlyHint, true)
      assert.strictEqual(byName.get("desktop_exec")?.annotations?.destructiveHint, true)

      // 2. create_conversation -> list_conversations -> get_conversation with structuredContent
      const createdRes = yield* client.callTool({
        name: "create_conversation",
        arguments: { title: "Effect MCP 2026 Test" }
      })
      assert.isNotTrue(createdRes.isError)
      const created = createdRes.structuredContent as {
        conversation: { id: string; title: string }
        url: string
      }
      assert.strictEqual(created.conversation.title, "Effect MCP 2026 Test")
      assert.include(created.url, `/chat/${created.conversation.id}`)

      // 3. Resources + resource template + completion
      const resources = yield* client.listResources()
      const uris = resources.resources.map((r) => r.uri)
      assert.include(uris, "openagents://conversations")
      assert.include(uris, "openagents://hosts")

      const detailRead = yield* client.readResource({
        uri: `openagents://conversations/${created.conversation.id}`
      })
      assert.isTrue(detailRead.contents.length > 0)
      const detailText = (detailRead.contents[0] as { text?: string }).text ?? ""
      assert.include(detailText, "Effect MCP 2026 Test")

      const completedIds = yield* client.complete({
        ref: { type: "ref/resource", uri: "openagents://conversations/{conversationId}" },
        argument: { name: "conversationId", value: created.conversation.id.slice(0, 4) }
      })
      assert.include(completedIds.completion.values, created.conversation.id)

      // 4. Prompts
      const prompts = yield* client.listPrompts()
      assert.includeMembers(
        prompts.prompts.map((p) => p.name),
        ["delegate_task", "debug_desktop_host"]
      )
      const promptRes = yield* client.getPrompt({
        name: "delegate_task",
        arguments: { goal: "Ship MCP 2026-07-28", repo: "OpenAgentsInc/openagents.com" }
      })
      assert.strictEqual(promptRes.messages.length, 1)
    }))
  )

  it("serves live POST /mcp with RFC 9728 401/403, CIMD, 405, Origin guard, McpClient v2026_07_28 + SEP-2640 Skills + io.modelcontextprotocol/tasks", async () => {
    const secret = "effect-mcp-http-test-secret-9876543210!"
    const storeCtx = await Effect.runPromise(Effect.scoped(Layer.build(SessionEventStore.layerMemory)))
    const storeInstance = Context.get(storeCtx, SessionEventStore)
    const authInstance = Auth.make({
      mode: "required",
      sessionSecret: secret,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
    const baseStores = Layer.mergeAll(
      Layer.succeed(Auth, authInstance),
      Layer.succeed(SessionEventStore, storeInstance),
      WorkerBackend.layerUnattached(),
      DesktopHostHub.layerMemory,
      WorkspaceService.layerFromEnv
    )
    const controlPlane = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
    const serverLayer = Layer.mergeAll(McpHttpRoutes, HttpServer.layerServices).pipe(
      Layer.provide(controlPlane),
      Layer.provide(HttpServer.layerServices)
    )

    const { handler, dispose } = HttpRouter.toWebHandler(serverLayer)
    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.from(c))
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
      const addr = server.address() as { port: number }
      const init: RequestInit = {
        method: req.method ?? "GET",
        headers: req.headers as Record<string, string>,
        ...(req.method !== "GET" && req.method !== "HEAD" && body !== undefined
          ? { body: new Uint8Array(body) }
          : {})
      }
      const webReq = new Request(`http://127.0.0.1:${addr.port}${req.url || "/"}`, init)
      const webRes = await handler(webReq)
      res.statusCode = webRes.status
      webRes.headers.forEach((v, k) => res.setHeader(k, v))
      res.end(Buffer.from(await webRes.arrayBuffer()))
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    try {
      const addr = server.address() as { port: number }
      const origin = `http://127.0.0.1:${addr.port}`
      const mcpUrl = `${origin}/mcp`

      // 1. RFC 9728 Protected Resource Metadata + CIMD
      const prmRes = await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`)
      assert.strictEqual(prmRes.status, 200)
      const prmJson = await prmRes.json()
      const validatedPrm = await Effect.runPromise(
        validateProtectedResourceMetadata(prmJson, mcpUrl)
      )
      assert.strictEqual(validatedPrm.resource, mcpUrl)

      const cimdRes = await fetch(`${origin}/.well-known/oauth-client.json`)
      assert.strictEqual(cimdRes.status, 200)
      const cimdJson = await cimdRes.json()
      const validatedCimd = await Effect.runPromise(
        validateClientIdMetadataDocument(cimdJson, `${origin}/.well-known/oauth-client.json`)
      )
      assert.strictEqual(validatedCimd.client_name, "OpenAgents")

      // 2. GET /mcp and DELETE /mcp return strict 405 Method Not Allowed
      const getRes = await fetch(mcpUrl, { method: "GET" })
      assert.strictEqual(getRes.status, 405)
      assert.include(getRes.headers.get("allow") ?? "", "POST")

      const delRes = await fetch(mcpUrl, { method: "DELETE" })
      assert.strictEqual(delRes.status, 405)

      // 3. Untrusted browser Origin rejected with 403
      const evilOriginRes = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.attacker.example"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover" })
      })
      assert.strictEqual(evilOriginRes.status, 403)

      // 4. Unauthenticated POST /mcp returns HTTP 401 with RFC 9728 WWW-Authenticate
      const unauthRes = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "server/discover"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover" })
      })
      assert.strictEqual(unauthRes.status, 401)
      const challenge = parseWwwAuthenticateBearer(unauthRes.headers.get("www-authenticate"))
      assert.isNotNull(challenge)
      assert.strictEqual(challenge!.resourceMetadata, `${origin}/.well-known/oauth-protected-resource/mcp`)

      // 5. Wrong-audience RFC 8707 token rejected with 401 invalid_token
      const wrongAudToken = signMcpAccessToken(
        {
          accountId: "acct_alice",
          aud: "https://some-other-server.example/mcp",
          scopes: ALL_MCP_SCOPES
        },
        secret
      )
      const wrongAudRes = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${wrongAudToken}`,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/list"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })
      })
      assert.strictEqual(wrongAudRes.status, 401)
      const wrongAudChallenge = parseWwwAuthenticateBearer(wrongAudRes.headers.get("www-authenticate"))
      assert.strictEqual(wrongAudChallenge?.error, "invalid_token")

      // 6. Narrow-scope token calling desktop_exec triggers HTTP 403 insufficient_scope step-up
      const readOnlyToken = signMcpAccessToken(
        {
          accountId: "acct_alice",
          aud: mcpUrl,
          scopes: ["mcp:read"]
        },
        secret
      )
      const stepUpRes = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${readOnlyToken}`,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": "desktop_exec"
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "desktop_exec", arguments: { command: "uname -a" } }
        })
      })
      assert.strictEqual(stepUpRes.status, 403)
      const stepUpChallenge = parseWwwAuthenticateBearer(stepUpRes.headers.get("www-authenticate"))
      assert.strictEqual(stepUpChallenge?.error, "insufficient_scope")
      assert.include(stepUpChallenge?.scopes ?? [], "mcp:desktop")

      // 7. Full effect@4.1.7 McpClient.layerHttp({ protocol: McpProtocol.v2026_07_28, extensions: { skills: true } })
      const bearerToken = signSessionToken(
        { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
        secret
      )

      const clientResult = await Effect.runPromise(
        Effect.gen(function*() {
          const client = yield* McpClient.McpClient
          assert.strictEqual(client.protocolVersion, "2026-07-28")
          assert.isDefined(client.capabilities.extensions?.[MCP_TASKS_EXTENSION_ID])

          // listToolsWithCacheHint returns tools + 2026-07-28 CacheableResult hint
          const { tools, cacheHint } = yield* client.listToolsWithCacheHint()
          assert.strictEqual(tools.length, 94)
          assert.isDefined(cacheHint)
          assert.strictEqual(cacheHint!.ttlMs, 30_000)
          assert.strictEqual(cacheHint!.cacheScope, "private")

          // Call create_conversation + list_conversations over live HTTP POST /mcp
          const createTool = tools.find((t) => t.name === "create_conversation")!
          const created = yield* client.callTool({
            tool: createTool,
            arguments: { title: "Live HTTP MCP 2026 Chat" }
          })
          assert.isNotTrue(created.isError)
          const createdData = created.structuredContent as {
            conversation: { id: string; title: string }
            url: string
          }
          assert.strictEqual(createdData.conversation.title, "Live HTTP MCP 2026 Chat")

          // SEP-2640 Skills: listSkills + getSkill + readSkillResource (verifies SHA-256 + byte size + frontmatter!)
          const skills = yield* client.listSkills()
          assert.isTrue(skills.some((s) => s.uri === OPENAGENTS_CONTROL_PLANE_SKILL_URI))
          const skill = yield* client.getSkill({ uri: OPENAGENTS_CONTROL_PLANE_SKILL_URI })
          assert.strictEqual(skill.frontmatter.name, "control-plane")
          const skillDoc = yield* client.readSkillResource({
            skill,
            uri: OPENAGENTS_CONTROL_PLANE_SKILL_URI
          })
          assert.isTrue(skillDoc.contents.length === 1)
          const refDoc = yield* client.readSkillResource({
            skill,
            uri: "skill://openagents/control-plane/references/workflows.md"
          })
          assert.isTrue(refDoc.contents.length === 1)

          return createdData.conversation.id
        }).pipe(
          Effect.provide(
            McpClient.layerHttp({
              name: "openagents-test-client",
              version: "1.0.0",
              protocol: McpProtocol.v2026_07_28,
              url: mcpUrl,
              headers: { authorization: `Bearer ${bearerToken}` },
              extensions: { skills: true }
            }).pipe(Layer.provide(FetchHttpClient.layer))
          )
        )
      )

      // 8. io.modelcontextprotocol/tasks (SEP-2663): tasks/get -> tasks/cancel over POST /mcp
      await Effect.runPromise(
        storeInstance.recordTurnStart("acct_alice", {
          id: "turn_durable_1",
          conversation: clientResult,
          request: { task: "Run verification", cwd: "/workspace" },
          compute: "sandbox",
          model: "google/gemini-4-neon"
        })
      )
      const taskId = formatTurnTaskId(clientResult, "turn_durable_1")

      const taskGetRes = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bearerToken}`,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tasks/get"
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 10,
          method: "tasks/get",
          params: { taskId }
        })
      })
      assert.strictEqual(taskGetRes.status, 200)
      const taskGetBody = (await taskGetRes.json()) as {
        result: { taskId: string; status: string; pollInterval?: number }
      }
      assert.strictEqual(taskGetBody.result.taskId, taskId)
      assert.strictEqual(taskGetBody.result.status, "working")
      assert.isNumber(taskGetBody.result.pollInterval)

      const taskCancelRes = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bearerToken}`,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tasks/cancel"
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 11,
          method: "tasks/cancel",
          params: { taskId, reason: "user_cancelled_in_test" }
        })
      })
      assert.strictEqual(taskCancelRes.status, 200)
      const taskCancelBody = (await taskCancelRes.json()) as {
        result: { taskId: string; status: string; result?: { conversationId: string } }
      }
      assert.strictEqual(taskCancelBody.result.status, "cancelled")
      assert.strictEqual(taskCancelBody.result.result?.conversationId, clientResult)
    } finally {
      server.close()
      await dispose()
    }
  })

  it.effect("McpCacheStore coalesces concurrent in-flight misses cleanly", () =>
    Effect.gen(function*() {
      const cache = yield* McpCacheStore
      let calls = 0
      const key: McpCacheKey = {
        serverUrl: "https://openagents.com/mcp",
        principalKey: "acct_singleflight",
        method: "tools/list"
      }
      const fetchEffect = Effect.gen(function*() {
        calls += 1
        yield* Effect.sleep(Duration.millis(50))
        return {
          value: "shared-result",
          cacheHint: { ttlMs: 30_000, cacheScope: "private" as const }
        }
      })

      const f1 = yield* Effect.forkChild(cache.getOrFetch(key, fetchEffect))
      const f2 = yield* Effect.forkChild(cache.getOrFetch(key, fetchEffect))
      yield* TestClock.adjust(Duration.millis(60))
      const r1 = yield* Fiber.join(f1)
      const r2 = yield* Fiber.join(f2)
      assert.strictEqual(r1.value, "shared-result")
      assert.strictEqual(r2.value, "shared-result")
      assert.strictEqual(calls, 1)
    }).pipe(Effect.provide(McpCacheStore.layerMemory()))
  )
})
