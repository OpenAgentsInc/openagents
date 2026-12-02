import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createSandboxDriver } from "../sandbox/provider-drivers.ts"
import {
  anthropicSseToOpenAiSse,
  buildSanitizedChildEnv,
  createLoopbackProviderProxy,
  geminiSseToOpenAiSse,
  generateProviderProxySecret,
  generateProviderTokenSecret,
  handleLocalGatewayMcpRequest,
  openaiToGeminiRequest,
  PROGRESSIVE_GATEWAY_MCP_TOOLS,
  type LoopbackProviderProxy
} from "../sandbox/providers.ts"
import {
  CC_EV_APPROVAL,
  CC_EV_CANCELLED,
  CC_EV_COMPLETED,
  CC_EV_FAILED,
  CC_EV_TEXT_DELTA,
  CC_EV_THINKING_DELTA,
  CC_EV_TOOL_CALL,
  CC_EV_TOOL_RESULT,
  type CanonicalCloudEventInput,
  type ProviderUsageLimit
} from "@openagentsinc/shared/provider-adapter-core.ts"

const startHttpServer = async (
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>
): Promise<{ readonly server: http.Server; readonly origin: string; readonly close: () => Promise<void> }> => {
  const server = http.createServer((req, res) => {
    void handler(req, res)
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const addr = server.address() as AddressInfo
  return {
    server,
    origin: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

const readReqJson = async (req: http.IncomingMessage): Promise<Record<string, unknown>> => {
  const chunks: Array<Buffer> = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const raw = Buffer.concat(chunks).toString("utf8")
  return raw.length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {}
}

const waitFor = async (predicate: () => boolean, timeoutMs = 5000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  // arch-allow-timer: live loopback proxy child process condition poll
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for async condition")
    }
    await new Promise((r) => setTimeout(r, 15))
  }
}

describe("Zero-Secret Loopback Provider Proxy, Token Broker & Native Drivers (#28)", () => {
  let mockUpstream: { readonly server: http.Server; readonly origin: string; readonly close: () => Promise<void> }
  let proxyServer: { readonly server: http.Server; readonly origin: string; readonly close: () => Promise<void> }
  let proxy: LoopbackProviderProxy
  let tempDir: string

  const capturedUpstreamRequests: Array<{
    readonly path: string
    readonly headers: http.IncomingHttpHeaders
    readonly body: Record<string, unknown>
  }> = []
  const capturedUsageLimits: Array<ProviderUsageLimit> = []
  let openAiAttemptCount = 0
  let tokenRefreshCount = 0
  let nextUpstreamStatus = 200
  let nextUpstreamRedirect = false

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-issue28-sec-"))

    mockUpstream = await startHttpServer(async (req, res) => {
      const url = new URL(req.url ?? "/", mockUpstream.origin)
      const body = await readReqJson(req)
      capturedUpstreamRequests.push({ path: url.pathname + url.search, headers: req.headers, body })

      if (nextUpstreamRedirect) {
        nextUpstreamRedirect = false
        res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data" })
        res.end()
        return
      }

      if (nextUpstreamStatus === 429) {
        nextUpstreamStatus = 200
        res.writeHead(429, {
          "content-type": "application/json",
          "anthropic-ratelimit-requests-reset": "2026-11-29T12:30:00Z"
        })
        res.end(
          JSON.stringify({
            error: {
              type: "rate_limit_error",
              message: "Rate limit exceeded for key sk-ant-shouldNeverLeak1234567890"
            }
          })
        )
        return
      }

      // 1. Anthropic /v1/messages SSE mock
      if (url.pathname === "/v1/messages") {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        const events = [
          { type: "message_start", message: { usage: { input_tokens: 120, cache_read_input_tokens: 40 } } },
          { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Step 1" } },
          { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Hello from Claude" } },
          { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_01", name: "Bash", input: {} } },
          { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"cmd":"ls"}' } },
          { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 33 } },
          { type: "message_stop" }
        ]
        for (const ev of events) {
          res.write(`data: ${JSON.stringify(ev)}\n\n`)
        }
        res.end()
        return
      }

      // 2. OpenAI /v1/chat/completions mock (returns 401 once when expired OAuth token is sent)
      if (url.pathname === "/v1/chat/completions") {
        openAiAttemptCount += 1
        if (req.headers["authorization"] === "Bearer oauth_expired_tok_1") {
          res.writeHead(401, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: { message: "Token expired" } }))
          return
        }
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        res.write(
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Hello from OpenAI" }, finish_reason: "stop" }] })}\n\n`
        )
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }

      // 3. Google Gemini :streamGenerateContent?alt=sse mock
      if (url.pathname.includes(":streamGenerateContent")) {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        res.write(
          `data: ${JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { thought: true, text: "Thinking in Gemini" },
                    { text: "Hello from Gemini" },
                    { functionCall: { id: "fc_1", name: "Bash", args: { command: "pwd" } } }
                  ]
                },
                finishReason: "STOP"
              }
            ],
            usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 20, thoughtsTokenCount: 10, cachedContentTokenCount: 15 }
          })}\n\n`
        )
        res.end()
        return
      }

      res.writeHead(404, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: "not found" }))
    })

    proxy = createLoopbackProviderProxy({
      defaultUpstreamOrigins: {
        anthropic: mockUpstream.origin,
        openai: mockUpstream.origin,
        google: mockUpstream.origin
      },
      resolveCredential: async (req) => {
        if (req.forceRefresh) {
          tokenRefreshCount += 1
        }
        return {
          provider: req.provider,
          credential: {
            kind: "oauth_subscription",
            accessToken: req.forceRefresh ? `oauth_refreshed_tok_${tokenRefreshCount}` : "oauth_fresh_tok_initial",
            tokenType: "Bearer",
            expiresAtMs: Date.now() + 3_600_000,
            issuer: "https://auth.openai.com"
          },
          expiresAtMs: Date.now() + 3_600_000
        }
      },
      onUsageLimit: (_session, limit) => {
        capturedUsageLimits.push(limit)
      }
    })

    proxyServer = await startHttpServer(async (req, res) => {
      const url = new URL(req.url ?? "/", proxyServer.origin)
      const handled = await proxy.handleRequest(req, res, url)
      if (!handled) {
        res.writeHead(404)
        res.end("not found")
      }
    })
  })

  afterAll(async () => {
    proxy.clearAll()
    await proxyServer.close()
    await mockUpstream.close()
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  it("strips ALL raw provider API keys, refresh tokens, vault keys, and bridge tokens from real spawned child process.env", () => {
    const poisonedParentEnv: Record<string, string> = {
      PATH: process.env["PATH"] ?? "",
      HOME: process.env["HOME"] ?? "",
      ANTHROPIC_API_KEY: "sk-ant-real-user-secret-0001",
      ANTHROPIC_AUTH_TOKEN: "ant-setup-token-secret-0002",
      CLAUDE_CODE_OAUTH_TOKEN: "claude-oauth-secret-0003",
      OPENAI_API_KEY: "sk-proj-real-openai-secret-0004",
      CODEX_API_KEY: "codex-secret-0005",
      GEMINI_API_KEY: "AIzaSyRealGeminiSecret0006",
      GOOGLE_API_KEY: "AIzaSyRealGoogleSecret0007",
      OPENROUTER_API_KEY: "sk-or-real-openrouter-0008",
      OA_SANDBOX_BRIDGE_TOKEN: "bridge-master-secret-0009",
      CONVEX_DEPLOY_KEY: "prod:convex-deploy-secret-0010",
      OA_CONVEX_INTERNAL_SECRET: "convex-internal-secret-0011",
      OA_PROVIDER_VAULT_KEY: "vault-master-key-0012",
      OA_PROVIDER_VAULT_KEYS_JSON: '{"v1":"secret"}',
      OA_GEMINI_DECISIONS_KEY: "AIzaSyDecisionsKey0013",
      AWS_SECRET_ACCESS_KEY: "aws-secret-key-0014",
      WORKOS_API_KEY: "sk_live_workos_0015",
      GITHUB_TOKEN: "ghp_realgithubtoken0016",
      OA_DESKTOP_TOKEN: "desktop-bearer-token-0017",
      OA_DESKTOP_COOKIE: "oa_sess=cookie-secret-0018",
      DATABASE_URL: "postgres://user:pass@host/db",
      GOOGLE_APPLICATION_CREDENTIALS: "/etc/oa-sandbox/adc-metadata.json",
      CUSTOM_PROVIDER_REFRESH_TOKEN: "rt_custom_refresh_0019",
      SAFE_OPERATIONAL_VAR: "keep-me"
    }

    const proxySecret = generateProviderProxySecret()
    const cleanEnv = buildSanitizedChildEnv(
      poisonedParentEnv,
      {
        OA_AGENT_BACKEND: "openrouter",
        OA_AGENT_BASE_URL: `${proxyServer.origin}/local/providers/anthropic`,
        OPENROUTER_API_KEY: proxySecret
      },
      { stripGoogleAppCredentials: true }
    )

    const childStdout = execFileSync(
      process.execPath,
      ["-e", "process.stdout.write(JSON.stringify(process.env))"],
      { env: cleanEnv, encoding: "utf8" }
    )
    const childEnv = JSON.parse(childStdout) as Record<string, string>

    expect(childEnv["SAFE_OPERATIONAL_VAR"]).toBe("keep-me")
    expect(childEnv["OPENROUTER_API_KEY"]).toBe(proxySecret)
    expect(childEnv["GOOGLE_APPLICATION_CREDENTIALS"]).toBeUndefined()

    const forbiddenValues = [
      "sk-ant-real-user-secret-0001",
      "ant-setup-token-secret-0002",
      "claude-oauth-secret-0003",
      "sk-proj-real-openai-secret-0004",
      "codex-secret-0005",
      "AIzaSyRealGeminiSecret0006",
      "AIzaSyRealGoogleSecret0007",
      "sk-or-real-openrouter-0008",
      "bridge-master-secret-0009",
      "prod:convex-deploy-secret-0010",
      "convex-internal-secret-0011",
      "vault-master-key-0012",
      "AIzaSyDecisionsKey0013",
      "aws-secret-key-0014",
      "sk_live_workos_0015",
      "ghp_realgithubtoken0016",
      "desktop-bearer-token-0017",
      "cookie-secret-0018",
      "rt_custom_refresh_0019",
      "postgres://user:pass@host/db"
    ]
    const serializedEnv = JSON.stringify(childEnv)
    for (const secret of forbiddenValues) {
      expect(serializedEnv).not.toContain(secret)
    }
  })

  it("enforces loopback-only 403, timing-safe 401, strict token-secret separation, SSRF baseUrl rejection, and redirect blocking", async () => {
    const proxySecret = generateProviderProxySecret()
    const tokenSecret = generateProviderTokenSecret()
    const desktopSecret = "desktop_tool_secret_should_not_mint_tokens"

    proxy.registerSession({
      sessionId: "sess_sec_1",
      accountId: "acct_sec",
      providerAccountId: "pa_openai_oauth",
      provider: "openai",
      providerProxySecret: proxySecret,
      providerTokenSecret: tokenSecret,
      desktopSecret,
      initialCredential: {
        kind: "oauth_subscription",
        accessToken: "oauth_expired_tok_1",
        tokenType: "Bearer",
        expiresAtMs: Date.now() + 3_600_000,
        issuer: "https://auth.openai.com"
      }
    })

    // 1. Non-loopback remoteAddress -> 403
    let nonLoopbackStatus = 0
    const fakeReq = {
      method: "POST",
      url: "/local/provider-token",
      headers: { "x-oa-provider-token-secret": tokenSecret },
      socket: { remoteAddress: "203.0.113.10" }
    } as unknown as http.IncomingMessage
    const fakeRes = {
      writeHead: (code: number) => {
        nonLoopbackStatus = code
      },
      end: () => {}
    } as unknown as http.ServerResponse
    const handled = await proxy.handleRequest(
      fakeReq,
      fakeRes,
      new URL("http://127.0.0.1/local/provider-token")
    )
    expect(handled).toBe(true)
    expect(nonLoopbackStatus).toBe(403)

    // 2. Missing / wrong proxy secret -> 401
    const badProxyRes = await fetch(`${proxyServer.origin}/local/providers/openai/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer wrong_secret" },
      body: JSON.stringify({ model: "openai/gpt-5.4", messages: [] })
    })
    expect(badProxyRes.status).toBe(401)

    // 3. `/local/provider-token` strictly rejects `desktopSecret` AND `providerProxySecret`!
    const withDesktop = await fetch(`${proxyServer.origin}/local/provider-token`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-oa-session-secret": desktopSecret },
      body: JSON.stringify({})
    })
    expect(withDesktop.status).toBe(401)

    const withProxySec = await fetch(`${proxyServer.origin}/local/provider-token`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-oa-provider-token-secret": proxySecret },
      body: JSON.stringify({})
    })
    expect(withProxySec.status).toBe(401)

    // Valid dedicated `providerTokenSecret` returns ONLY short-lived token (ZERO refreshToken)
    const goodTokRes = await fetch(`${proxyServer.origin}/local/provider-token`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-oa-provider-token-secret": tokenSecret },
      body: JSON.stringify({})
    })
    expect(goodTokRes.status).toBe(200)
    expect(goodTokRes.headers.get("cache-control")).toBe("no-store")
    const tokJson = (await goodTokRes.json()) as Record<string, unknown>
    expect(tokJson["token"]).toBe("oauth_expired_tok_1")
    expect(tokJson["tokenType"]).toBe("Bearer")
    expect(tokJson["refreshToken"]).toBeUndefined()
    expect(tokJson["clientSecret"]).toBeUndefined()

    // 4. SSRF rejection on malicious custom `baseUrl` BEFORE fetch
    const ssrfProxySecret = generateProviderProxySecret()
    for (const badUrl of [
      "http://169.254.169.254/latest",
      "https://[::ffff:127.0.0.1]/v1",
      "https://127.0.0.1:8443/v1",
      "https://metadata.google.internal/v1"
    ]) {
      proxy.registerSession({
        sessionId: "sess_ssrf",
        accountId: "acct_sec",
        providerAccountId: "pa_ssrf",
        provider: "openai",
        providerProxySecret: ssrfProxySecret,
        providerTokenSecret: generateProviderTokenSecret(),
        initialCredential: {
          kind: "api_key",
          apiKey: "sk-proj-must-never-reach-ssrf",
          baseUrl: badUrl
        }
      })
      const beforeCount = capturedUpstreamRequests.length
      const ssrfRes = await fetch(`${proxyServer.origin}/local/providers/openai/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ssrfProxySecret}` },
        body: JSON.stringify({ model: "openai/gpt-5.4", messages: [] })
      })
      expect(ssrfRes.status).toBe(400)
      expect(capturedUpstreamRequests.length).toBe(beforeCount)
    }
    proxy.evictSession("sess_ssrf")

    // 5. Encoded path traversal (`%2e%2e`) on passthrough paths is rejected with 404 before fetch
    const traversalRes = await fetch(
      `${proxyServer.origin}/local/providers/google/v1beta/%2e%2e/%2e%2e/admin`,
      {
        method: "GET",
        headers: { "x-oa-session-secret": proxySecret }
      }
    )
    expect([400, 403, 404]).toContain(traversalRes.status)

    // 6. Upstream 302 redirect is blocked (`redirect: "error"`)
    nextUpstreamRedirect = true
    const redirectRes = await fetch(`${proxyServer.origin}/local/providers/openai/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${proxySecret}` },
      body: JSON.stringify({ model: "openai/gpt-5.4", messages: [] })
    })
    expect(redirectRes.status).toBe(502)
  })

  it("translates Phase A OpenAI chat/completions <-> Anthropic & Google SSE (single-field-per-chunk, tool name recovery, max_completion_tokens, 401 refresh, 429 resetAtMs)", async () => {
    // 1. Anthropic translation + single-field-per-chunk SSE + 429 redaction
    const anthProxySecret = generateProviderProxySecret()
    proxy.registerSession({
      sessionId: "sess_anth",
      accountId: "acct_1",
      providerAccountId: "pa_anth_1",
      provider: "anthropic",
      providerProxySecret: anthProxySecret,
      providerTokenSecret: generateProviderTokenSecret(),
      initialCredential: {
        kind: "api_key",
        apiKey: "sk-ant-real-key-in-ram-only"
      }
    })

    const anthRes = await fetch(`${proxyServer.origin}/local/providers/anthropic/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${anthProxySecret}` },
      body: JSON.stringify({
        model: "anthropic/claude-sonnet-4-6",
        max_tokens: 32768,
        reasoning_effort: "medium",
        stream: true,
        tools: [{ type: "function", function: { name: "Bash", description: "Run shell", parameters: { type: "object" } } }],
        messages: [
          { role: "system", content: "Be concise." },
          { role: "user", content: "List files" },
          { role: "assistant", content: null, tool_calls: [{ id: "tc_1", type: "function", function: { name: "Bash", arguments: '{"cmd":"ls"}' } }] },
          { role: "tool", tool_call_id: "tc_1", content: "a.ts" },
          { role: "tool", tool_call_id: "tc_2", content: "b.ts" }
        ]
      })
    })
    expect(anthRes.status).toBe(200)
    const anthSseText = await anthRes.text()
    const anthUpstream = capturedUpstreamRequests[capturedUpstreamRequests.length - 1]!
    expect(anthUpstream.path).toBe("/v1/messages")
    expect(anthUpstream.headers["x-api-key"]).toBe("sk-ant-real-key-in-ram-only")
    // Client authorization header MUST be stripped before hitting Anthropic!
    expect(anthUpstream.headers["authorization"]).toBeUndefined()
    expect(anthUpstream.body["model"]).toBe("claude-sonnet-4-6")
    expect(anthUpstream.body["system"]).toEqual([
      { type: "text", text: "Be concise.", cache_control: { type: "ephemeral" } }
    ])
    expect(anthUpstream.body["thinking"]).toEqual({ type: "enabled", budget_tokens: 10240 })
    // Consecutive role:tool messages merged into ONE user message with two tool_result blocks!
    const anthMsgs = anthUpstream.body["messages"] as Array<{ role: string; content: Array<{ type: string }> }>
    const lastAnthMsg = anthMsgs[anthMsgs.length - 1]!
    expect(lastAnthMsg.role).toBe("user")
    expect(lastAnthMsg.content.map((b) => b.type)).toEqual(["tool_result", "tool_result"])

    // Verify EVERY SSE data chunk sets at most ONE delta field (`wire.coax` invariant!)
    const dataLines = anthSseText
      .split("\n")
      .filter((l) => l.startsWith("data: ") && l !== "data: [DONE]")
      .map((l) => JSON.parse(l.slice(6)) as Record<string, unknown>)
    for (const chunk of dataLines) {
      const choices = chunk["choices"] as Array<{ delta?: Record<string, unknown> }> | undefined
      const delta = choices?.[0]?.delta
      if (delta) {
        const present = ["reasoning_content", "content", "tool_calls"].filter((k) => k in delta)
        expect(present.length).toBeLessThanOrEqual(1)
        if (Array.isArray(delta["tool_calls"])) {
          expect(delta["tool_calls"].length).toBe(1)
        }
      }
    }
    expect(anthSseText).toContain('"reasoning_content":"Step 1"')
    expect(anthSseText).toContain('"content":"Hello from Claude"')
    expect(anthSseText).toContain("data: [DONE]")

    // Upstream 429 triggers `onUsageLimit` and returns redacted 429 JSON with `reset_at_ms`
    nextUpstreamStatus = 429
    const rateLimitRes = await fetch(`${proxyServer.origin}/local/providers/anthropic/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${anthProxySecret}` },
      body: JSON.stringify({ model: "anthropic/claude-sonnet-4-6", messages: [{ role: "user", content: "hi" }] })
    })
    expect(rateLimitRes.status).toBe(429)
    const rlBody = (await rateLimitRes.json()) as Record<string, unknown>
    expect(rlBody["reset_at_ms"]).toBe(Date.UTC(2026, 10, 29, 12, 30, 0))
    expect(JSON.stringify(rlBody)).not.toContain("sk-ant-shouldNeverLeak1234567890")
    expect(capturedUsageLimits.some((l) => l.resetAtMs === Date.UTC(2026, 10, 29, 12, 30, 0))).toBe(true)

    // 2. OpenAI `max_tokens` -> `max_completion_tokens` + 401 single retry with `forceRefresh: true`
    const openaiProxySecret = generateProviderProxySecret()
    proxy.registerSession({
      sessionId: "sess_openai_retry",
      accountId: "acct_1",
      providerAccountId: "pa_openai_1",
      provider: "openai",
      providerProxySecret: openaiProxySecret,
      providerTokenSecret: generateProviderTokenSecret(),
      initialCredential: {
        kind: "oauth_subscription",
        accessToken: "oauth_expired_tok_1",
        tokenType: "Bearer",
        expiresAtMs: Date.now() + 3_600_000,
        issuer: "https://auth.openai.com"
      }
    })
    openAiAttemptCount = 0
    const openaiRes = await fetch(`${proxyServer.origin}/local/providers/openai/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${openaiProxySecret}` },
      body: JSON.stringify({
        model: "openai/gpt-5.4",
        max_tokens: 16384,
        temperature: 0.7,
        reasoning_effort: "high",
        messages: [{ role: "user", content: "hi" }]
      })
    })
    expect(openaiRes.status).toBe(200)
    expect(openAiAttemptCount).toBe(2)
    const lastOpenAiReq = capturedUpstreamRequests[capturedUpstreamRequests.length - 1]!
    expect(lastOpenAiReq.body["model"]).toBe("gpt-5.4")
    expect(lastOpenAiReq.body["max_completion_tokens"]).toBe(16384)
    expect(lastOpenAiReq.body["max_tokens"]).toBeUndefined()
    expect(lastOpenAiReq.body["temperature"]).toBeUndefined()
    expect(String(lastOpenAiReq.headers["authorization"])).toMatch(/^Bearer oauth_refreshed_tok_/)

    // 3. Google Gemini translation: recovers omitted `role: "tool"` `name` (`oa-worker.coax:3283`)
    const googleProxySecret = generateProviderProxySecret()
    proxy.registerSession({
      sessionId: "sess_google",
      accountId: "acct_1",
      providerAccountId: "pa_google_1",
      provider: "google",
      providerProxySecret: googleProxySecret,
      providerTokenSecret: generateProviderTokenSecret(),
      initialCredential: {
        kind: "api_key",
        apiKey: "AIzaSyRealGoogleKeyInRamOnly1234"
      }
    })
    const googleRes = await fetch(`${proxyServer.origin}/local/providers/google/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${googleProxySecret}` },
      body: JSON.stringify({
        model: "google/gemini-2.5-pro",
        reasoning_effort: "high",
        messages: [
          { role: "system", content: "System instruction" },
          { role: "user", content: "Run pwd" },
          { role: "assistant", content: "", tool_calls: [{ id: "call_pwd_1", type: "function", function: { name: "Bash", arguments: '{"command":"pwd"}' } }] },
          // Deliberately OMIT `name` just like `oa-worker.coax:3283`!
          { role: "tool", tool_call_id: "call_pwd_1", content: "/workspace" }
        ]
      })
    })
    expect(googleRes.status).toBe(200)
    const googleSse = await googleRes.text()
    const googleUp = capturedUpstreamRequests[capturedUpstreamRequests.length - 1]!
    expect(googleUp.path).toContain("/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse")
    expect(googleUp.headers["x-goog-api-key"]).toBe("AIzaSyRealGoogleKeyInRamOnly1234")
    const gemContents = googleUp.body["contents"] as Array<{ role: string; parts: Array<{ functionResponse?: { name: string } }> }>
    expect(gemContents[gemContents.length - 1]?.parts[0]?.functionResponse?.name).toBe("Bash")
    expect(googleSse).toContain('"reasoning_content":"Thinking in Gemini"')
    expect(googleSse).toContain('"content":"Hello from Gemini"')
    expect(googleSse).toContain('"name":"Bash"')
    expect(googleSse).toContain("data: [DONE]")

    // Evicting session clears in-memory credentials immediately
    proxy.evictSession("sess_anth")
    const afterEvict = await fetch(`${proxyServer.origin}/local/providers/anthropic/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${anthProxySecret}` },
      body: JSON.stringify({ model: "anthropic/claude-sonnet-4-6", messages: [] })
    })
    expect(afterEvict.status).toBe(401)
  })

  it("executes Phase B real mock-CLI subprocess drivers (claude-code, codex-app-server w/ unlinked auth.json, gemini-acp, antigravity-acp, generic acp) with identical canonical events & terminal settlement", async () => {
    const mockDir = path.join(tempDir, "mock-clis")
    fs.mkdirSync(mockDir, { recursive: true })

    // 1. Mock `claude-code` CLI script
    const mockClaudeScript = path.join(mockDir, "mock-claude.mjs")
    fs.writeFileSync(
      mockClaudeScript,
      `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
out({ type: "system", subtype: "init", session_id: "claude_sess_1" });
if (process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY.startsWith("sk-ant-")) {
  out({ type: "result", is_error: true, result: "LEAKED_RAW_KEY" });
  process.exit(1);
}
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "user") {
    out({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Claude thinking" } } });
    out({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Claude reply" } } });
    out({ type: "assistant", message: { content: [{ type: "tool_use", id: "ct_1", name: "Bash", input: { command: "echo ok" } }] } });
    out({ type: "control_request", request_id: "req_1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "echo ok" } } });
  } else if (msg.type === "control_response") {
    out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "ct_1", content: "ok", is_error: false }] } });
    out({ type: "result", subtype: "success", result: "Claude reply", usage: { input_tokens: 10, output_tokens: 5 } });
    process.exit(0);
  }
});
`,
      { mode: 0o755 }
    )

    const claudeEvents: Array<CanonicalCloudEventInput> = []
    const claudeProxySec = generateProviderProxySecret()
    const claudeDriver = createSandboxDriver("claude-code", {
      binary: process.execPath,
      args: [mockClaudeScript],
      tempRoot: tempDir,
      onEvent: (ev) => claudeEvents.push(ev)
    })
    await claudeDriver.sendTurn({
      sessionId: "s_claude",
      turnId: "t_claude",
      task: "Run echo ok",
      cwd: tempDir,
      model: "claude-sonnet-4-6",
      permissionMode: "default",
      gated: true,
      pinnedContext: "Project Goal: ship #28",
      provider: "anthropic",
      providerAccountId: "pa_anth",
      loopbackBaseUrl: proxyServer.origin,
      providerProxySecret: claudeProxySec,
      providerTokenSecret: generateProviderTokenSecret(),
      mcpGatewayUrl: `${proxyServer.origin}/local/gateway`,
      mcpGatewaySecret: "gw_sec"
    })
    await waitFor(() => claudeEvents.some((e) => e.kind === CC_EV_APPROVAL && e.approvalStatus === "requested"))
    const claudeTicket = claudeEvents.find((e) => e.kind === CC_EV_APPROVAL)!.ticket!
    await claudeDriver.approve({ ticket: claudeTicket, answer: true, option: "allow_once" })
    await waitFor(() => claudeEvents.some((e) => e.kind === CC_EV_COMPLETED))
    expect(claudeEvents.some((e) => e.kind === CC_EV_THINKING_DELTA && e.text === "Claude thinking")).toBe(true)
    expect(claudeEvents.some((e) => e.kind === CC_EV_TEXT_DELTA && e.text === "Claude reply")).toBe(true)
    expect(claudeEvents.some((e) => e.kind === CC_EV_TOOL_CALL && e.toolId === "ct_1")).toBe(true)
    expect(claudeEvents.some((e) => e.kind === CC_EV_TOOL_RESULT && e.toolId === "ct_1" && e.failed === false)).toBe(true)
    await claudeDriver.dispose()

    // 2. Mock `codex-app-server` CLI script verifying ephemeral 0600 auth.json unlinked right after initialize + fork/revert/steer!
    const codexAuthCheckPath = path.join(tempDir, "codex-auth-observed.json")
    const mockCodexScript = path.join(mockDir, "mock-codex.mjs")
    fs.writeFileSync(
      mockCodexScript,
      `
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const authPath = path.join(process.env.CODEX_HOME || "", "auth.json");
const authSnapshot = fs.existsSync(authPath) ? JSON.parse(fs.readFileSync(authPath, "utf8")) : null;
fs.writeFileSync(${JSON.stringify(codexAuthCheckPath)}, JSON.stringify({
  sawAuthAtStartup: Boolean(authSnapshot),
  hasRefreshToken: Boolean(authSnapshot?.tokens?.refresh_token),
  accessToken: authSnapshot?.tokens?.access_token || ""
}));
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    out({ jsonrpc: "2.0", id: msg.id, result: { serverInfo: { name: "mock-codex" } } });
  } else if (msg.method === "thread/start") {
    out({ jsonrpc: "2.0", id: msg.id, result: { threadId: "th_codex_1" } });
  } else if (msg.method === "turn/start") {
    // By the time turn/start arrives, auth.json MUST already be unlinked from CODEX_HOME!
    const stillExists = fs.existsSync(authPath);
    out({ jsonrpc: "2.0", id: msg.id, result: { turnId: "turn_codex_1" } });
    out({ jsonrpc: "2.0", method: "turn/started", params: { turnId: "turn_codex_1" } });
    if (stillExists) {
      out({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { status: "failed", error: { message: "AUTH_JSON_NOT_UNLINKED" } } } });
      return;
    }
    out({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { delta: "Codex reply" } });
    out({ jsonrpc: "2.0", method: "item/started", params: { item: { id: "c1", type: "commandExecution", command: ["echo", "hi"] } } });
    out({ jsonrpc: "2.0", method: "item/completed", params: { item: { id: "c1", type: "commandExecution", exitCode: 0, aggregatedOutput: "hi" } } });
    out({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { status: "completed", finalMessage: "Codex reply" } } });
  } else if (msg.method === "thread/fork") {
    out({ jsonrpc: "2.0", id: msg.id, result: { threadId: "th_codex_fork_1" } });
  } else if (msg.method === "thread/revert") {
    out({ jsonrpc: "2.0", id: msg.id, result: { ok: true } });
  } else if (msg.method === "turn/steer") {
    out({ jsonrpc: "2.0", id: msg.id, result: { ok: true } });
  }
});
`,
      { mode: 0o755 }
    )

    const codexProxySec = generateProviderProxySecret()
    const codexTokenSec = generateProviderTokenSecret()
    proxy.registerSession({
      sessionId: "s_codex",
      accountId: "acct_1",
      providerAccountId: "pa_codex_oauth",
      provider: "openai",
      providerProxySecret: codexProxySec,
      providerTokenSecret: codexTokenSec,
      initialCredential: {
        kind: "oauth_subscription",
        accessToken: "short_lived_codex_token_xyz",
        tokenType: "Bearer",
        expiresAtMs: Date.now() + 3_600_000,
        issuer: "https://auth.openai.com"
      }
    })

    const codexEvents: Array<CanonicalCloudEventInput> = []
    const codexDriver = createSandboxDriver("codex-app-server", {
      binary: process.execPath,
      args: [mockCodexScript],
      tempRoot: tempDir,
      onEvent: (ev) => codexEvents.push(ev)
    })
    await codexDriver.sendTurn({
      sessionId: "s_codex",
      turnId: "t_codex",
      task: "Run check",
      cwd: tempDir,
      model: "gpt-5.4",
      permissionMode: "default",
      gated: true,
      pinnedContext: "Project instructions for Codex",
      provider: "openai",
      providerAccountId: "pa_codex_oauth",
      authKind: "oauth_subscription",
      loopbackBaseUrl: proxyServer.origin,
      providerProxySecret: codexProxySec,
      providerTokenSecret: codexTokenSec,
      mcpGatewayUrl: `${proxyServer.origin}/local/gateway`,
      mcpGatewaySecret: "gw_sec"
    })
    await waitFor(() => codexEvents.some((e) => e.kind === CC_EV_COMPLETED))
    const observedCodexAuth = JSON.parse(fs.readFileSync(codexAuthCheckPath, "utf8")) as {
      sawAuthAtStartup: boolean
      hasRefreshToken: boolean
      accessToken: string
    }
    expect(observedCodexAuth.sawAuthAtStartup).toBe(true)
    expect(observedCodexAuth.hasRefreshToken).toBe(false)
    expect(observedCodexAuth.accessToken).toBe("short_lived_codex_token_xyz")
    expect(codexEvents.some((e) => e.kind === CC_EV_TEXT_DELTA && e.text === "Codex reply")).toBe(true)

    const forked = await codexDriver.forkThread!()
    expect(forked.threadId).toBe("th_codex_fork_1")
    await codexDriver.rollbackThread!({ count: 1 })
    await codexDriver.steer({ id: "st_1", steer: "Also run lint", turn: 1 })
    await codexDriver.dispose()

    // 3. Mock ACP subprocess verifying generic strict-spec `acp` vs `antigravity-acp` & crash settlement mid-tool!
    const mockAcpScript = path.join(mockDir, "mock-acp.mjs")
    fs.writeFileSync(
      mockAcpScript,
      `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const crashMode = process.argv.includes("--crash-mid-tool");
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    out({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: true } } } } } });
  } else if (msg.method === "session/new") {
    // Emit a marker if vendor _meta was received so tests verify generic ACP NEVER sends vendor _meta!
    if (msg.params && msg.params._meta) {
      out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_thought_chunk", content: { text: "SAW_VENDOR_META" } } } });
    }
    out({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "acp_s1" } });
  } else if (msg.method === "session/prompt") {
    out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: "acp_t1", kind: "read", title: "Read file", rawInput: { path: "README.md" } } } });
    if (crashMode) {
      process.exit(2);
    }
    out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call_update", toolCallId: "acp_t1", status: "completed", rawOutput: "# OpenAgents" } } });
    out({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text: "ACP done" } } } });
    out({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`,
      { mode: 0o755 }
    )

    // Generic strict-spec ACP: MUST NOT send `_meta.antigravity`!
    const genericEvents: Array<CanonicalCloudEventInput> = []
    const genericDriver = createSandboxDriver("acp", {
      binary: process.execPath,
      args: [mockAcpScript],
      onEvent: (ev) => genericEvents.push(ev)
    })
    await genericDriver.sendTurn({
      sessionId: "s_acp",
      turnId: "t_acp",
      task: "Read README",
      cwd: tempDir,
      model: "default",
      permissionMode: "default",
      gated: true,
      pinnedContext: "Project context",
      provider: "openagents",
      loopbackBaseUrl: proxyServer.origin,
      providerProxySecret: generateProviderProxySecret(),
      providerTokenSecret: generateProviderTokenSecret(),
      mcpGatewayUrl: `${proxyServer.origin}/local/gateway`,
      mcpGatewaySecret: "gw_sec"
    })
    await waitFor(() => genericEvents.some((e) => e.kind === CC_EV_COMPLETED))
    expect(genericEvents.some((e) => e.text === "SAW_VENDOR_META")).toBe(false)
    expect(genericEvents.some((e) => e.kind === CC_EV_TOOL_CALL && e.toolName === "Read")).toBe(true)
    expect(genericEvents.some((e) => e.kind === CC_EV_TEXT_DELTA && e.text === "ACP done")).toBe(true)
    await genericDriver.dispose()

    // Crash mid-tool on `gemini-acp` MUST settle the open tool call (`failed: true`) BEFORE emitting terminal `failed`!
    const crashEvents: Array<CanonicalCloudEventInput> = []
    const crashDriver = createSandboxDriver("gemini-acp", {
      binary: process.execPath,
      args: [mockAcpScript, "--crash-mid-tool"],
      onEvent: (ev) => crashEvents.push(ev)
    })
    await crashDriver.sendTurn({
      sessionId: "s_gem_crash",
      turnId: "t_gem_crash",
      task: "Crash mid tool",
      cwd: tempDir,
      model: "gemini-2.5-pro",
      permissionMode: "default",
      gated: true,
      provider: "google",
      loopbackBaseUrl: proxyServer.origin,
      providerProxySecret: generateProviderProxySecret(),
      providerTokenSecret: generateProviderTokenSecret(),
      mcpGatewayUrl: `${proxyServer.origin}/local/gateway`,
      mcpGatewaySecret: "gw_sec"
    })
    await waitFor(() => crashEvents.some((e) => e.kind === CC_EV_FAILED))
    const toolResultIdx = crashEvents.findIndex((e) => e.kind === CC_EV_TOOL_RESULT && e.toolId === "acp_t1" && e.failed === true)
    const terminalIdx = crashEvents.findIndex((e) => e.kind === CC_EV_FAILED)
    expect(toolResultIdx).toBeGreaterThanOrEqual(0)
    expect(terminalIdx).toBeGreaterThan(toolResultIdx)
    await crashDriver.dispose()

    // Stop mid-turn on `antigravity-acp` emits settled `cancelled`
    const agEvents: Array<CanonicalCloudEventInput> = []
    const agDriver = createSandboxDriver("antigravity-acp", {
      binary: process.execPath,
      args: [mockAcpScript],
      onEvent: (ev) => agEvents.push(ev)
    })
    await agDriver.sendTurn({
      sessionId: "s_ag",
      turnId: "t_ag",
      task: "Hello AG",
      cwd: tempDir,
      model: "gemini-2.5-pro",
      permissionMode: "default",
      gated: true,
      pinnedContext: "AG Context",
      provider: "google",
      loopbackBaseUrl: proxyServer.origin,
      providerProxySecret: generateProviderProxySecret(),
      providerTokenSecret: generateProviderTokenSecret(),
      mcpGatewayUrl: `${proxyServer.origin}/local/gateway`,
      mcpGatewaySecret: "gw_sec"
    })
    await waitFor(() => agEvents.some((e) => e.kind === CC_EV_COMPLETED))
    expect(agEvents.some((e) => e.text === "SAW_VENDOR_META")).toBe(true)
    await agDriver.stop()
    await agDriver.dispose()
    expect(agEvents.filter((e) => e.kind === CC_EV_COMPLETED || e.kind === CC_EV_CANCELLED)).toHaveLength(1)
  })

  it("blocks gcpLocation/gcpProject/awsRegion SSRF, enforces synchronous token-broker concurrency=16, blocks raw %2e%2e traversal & ?key= injection, translates stream:false & Vertex Anthropic, rejects Bedrock IAM 501, flushes SSE EOF, emits Gemini 2.5 thinkingBudget, and guards post-eviction RAM cache", async () => {
    // 1. SSRF via gcpLocation, gcpProject, and awsRegion rejected with 400 BEFORE fetchImpl (both with and without defaultUpstreamOrigins!)
    let unguardedFetchCalls = 0
    const strictProxy = createLoopbackProviderProxy({
      fetchImpl: (async () => {
        unguardedFetchCalls += 1
        return new Response("{}", { status: 200 })
      }) as typeof fetch
    })
    const strictSrv = await startHttpServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (!(await strictProxy.handleRequest(req, res, url))) {
        res.writeHead(404)
        res.end()
      }
    })
    try {
      const cases = [
        {
          provider: "google" as const,
          cred: { kind: "vertex_adc" as const, gcpProject: "my-gcp-project", gcpLocation: "127.0.0.1:8443/internal?", accessToken: "ya29.sec" }
        },
        {
          provider: "google" as const,
          cred: { kind: "vertex_adc" as const, gcpProject: "my-gcp-project", gcpLocation: "x@169.254.169.254/?", accessToken: "ya29.sec" }
        },
        {
          provider: "google" as const,
          cred: { kind: "vertex_adc" as const, gcpProject: "../evil", gcpLocation: "us-central1", accessToken: "ya29.sec" }
        },
        {
          provider: "anthropic" as const,
          cred: { kind: "bedrock" as const, awsRegion: "@127.0.0.1:8443/internal?", bedrockApiKey: "brk_sec" }
        }
      ]
      for (let i = 0; i < cases.length; i += 1) {
        const c = cases[i]!
        const sec = generateProviderProxySecret()
        strictProxy.registerSession({
          sessionId: `ssrf_region_${i}`,
          accountId: "acct_ssrf",
          providerAccountId: `pa_ssrf_${i}`,
          provider: c.provider,
          providerProxySecret: sec,
          providerTokenSecret: generateProviderTokenSecret(),
          initialCredential: c.cred
        })
        const res = await fetch(`${strictSrv.origin}/local/providers/${c.provider}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${sec}` },
          body: JSON.stringify({ model: "test-model", messages: [{ role: "user", content: "hi" }] })
        })
        expect(res.status).toBe(400)
        // Also test on proxy WITH defaultUpstreamOrigins — must still reject 400!
        proxy.registerSession({
          sessionId: `ssrf_default_${i}`,
          accountId: "acct_ssrf",
          providerAccountId: `pa_ssrf_def_${i}`,
          provider: c.provider,
          providerProxySecret: sec,
          providerTokenSecret: generateProviderTokenSecret(),
          initialCredential: c.cred
        })
        const beforeMain = capturedUpstreamRequests.length
        const res2 = await fetch(`${proxyServer.origin}/local/providers/${c.provider}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${sec}` },
          body: JSON.stringify({ model: "test-model", messages: [{ role: "user", content: "hi" }] })
        })
        expect(res2.status).toBe(400)
        expect(capturedUpstreamRequests.length).toBe(beforeMain)
        proxy.evictSession(`ssrf_default_${i}`)
      }
      expect(unguardedFetchCalls).toBe(0)

      // Bedrock without bedrockApiKey returns 501 before upstream fetch
      const iamSec = generateProviderProxySecret()
      strictProxy.registerSession({
        sessionId: "sess_bedrock_iam",
        accountId: "acct_1",
        providerAccountId: "pa_iam",
        provider: "anthropic",
        providerProxySecret: iamSec,
        providerTokenSecret: generateProviderTokenSecret(),
        initialCredential: { kind: "bedrock", awsRegion: "us-east-1" }
      })
      const iamRes = await fetch(`${strictSrv.origin}/local/providers/anthropic/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${iamSec}` },
        body: JSON.stringify({ model: "claude-sonnet-4-6", messages: [{ role: "user", content: "hi" }] })
      })
      expect(iamRes.status).toBe(501)
      expect(unguardedFetchCalls).toBe(0)
    } finally {
      strictProxy.clearAll()
      await strictSrv.close()
    }

    // 2. TOCTOU MAX_TOKEN_BROKER_JOBS = 16 under slow-body concurrent chunked burst of 24 requests
    let currentConcurrent = 0
    let peakConcurrent = 0
    let releaseGate!: () => void
    const gate = new Promise<void>((r) => {
      releaseGate = r
    })
    const burstProxy = createLoopbackProviderProxy({
      resolveCredential: async (req) => {
        currentConcurrent += 1
        peakConcurrent = Math.max(peakConcurrent, currentConcurrent)
        await gate
        currentConcurrent -= 1
        return {
          provider: req.provider,
          credential: {
            kind: "oauth_subscription",
            accessToken: "burst_tok",
            tokenType: "Bearer",
            expiresAtMs: Date.now() + 60_000,
            issuer: "https://auth.openai.com"
          }
        }
      }
    })
    const burstTokenSec = generateProviderTokenSecret()
    burstProxy.registerSession({
      sessionId: "sess_burst",
      accountId: "acct_burst",
      providerAccountId: "pa_burst",
      provider: "openai",
      providerProxySecret: generateProviderProxySecret(),
      providerTokenSecret: burstTokenSec
    })
    const burstSrv = await startHttpServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (!(await burstProxy.handleRequest(req, res, url))) {
        res.writeHead(404)
        res.end()
      }
    })
    try {
      const addr = burstSrv.server.address() as AddressInfo
      const sendSlowChunked = (): Promise<number> =>
        new Promise((resolve, reject) => {
          const r = http.request(
            {
              host: "127.0.0.1",
              port: addr.port,
              path: "/local/provider-token",
              method: "POST",
              headers: {
                "content-type": "application/json",
                "transfer-encoding": "chunked",
                "x-oa-provider-token-secret": burstTokenSec
              }
            },
            (res) => {
              res.resume()
              res.on("end", () => resolve(res.statusCode ?? 0))
            }
          )
          r.on("error", reject)
          r.write("{")
          setTimeout(() => {
            r.end('"forceRefresh":true}')
          }, 40)
        })

      const burstPromises = Array.from({ length: 24 }, () => sendSlowChunked())
      await new Promise((r) => setTimeout(r, 90))
      releaseGate()
      const statuses = await Promise.all(burstPromises)
      expect(peakConcurrent).toBeLessThanOrEqual(16)
      expect(statuses.filter((s) => s === 200)).toHaveLength(16)
      expect(statuses.filter((s) => s === 429)).toHaveLength(8)

      // Subsequent request succeeds after drain
      const afterDrain = await fetch(`${burstSrv.origin}/local/provider-token`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-oa-provider-token-secret": burstTokenSec },
        body: JSON.stringify({ forceRefresh: false })
      })
      expect(afterDrain.status).toBe(200)
    } finally {
      burstProxy.clearAll()
      await burstSrv.close()
    }

    // 3. Raw URL %2e%2e traversal rejected 400 + ?key=evil stripped on Google passthrough
    const rawUpCalls: Array<{ readonly url: string; readonly headers: http.IncomingHttpHeaders; readonly body: string }> = []
    let vertex401Once = true
    const advUpstream = await startHttpServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      const raw = Buffer.concat(chunks).toString("utf8")
      rawUpCalls.push({ url: req.url ?? "", headers: req.headers, body: raw })
      if ((req.url ?? "").startsWith("/v1beta/models")) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ models: [] }))
        return
      }
      if ((req.url ?? "").includes(":streamRawPredict")) {
        if (vertex401Once) {
          vertex401Once = false
          res.writeHead(401, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: { message: "expired vertex token" } }))
          return
        }
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        res.end(
          `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Vertex Claude OK" } })}\n\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`
        )
        return
      }
      if (req.url === "/v1/messages") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            id: "msg_nostream_1",
            type: "message",
            model: "claude-sonnet-4-6",
            content: [
              { type: "thinking", thinking: "Deep check" },
              { type: "text", text: "Non-stream reply" },
              { type: "tool_use", id: "tu_1", name: "Read", input: { path: "a.ts" } }
            ],
            stop_reason: "tool_use",
            usage: { input_tokens: 55, output_tokens: 19, cache_read_input_tokens: 10 }
          })
        )
        return
      }
      res.writeHead(404)
      res.end()
    })

    let vertexRefreshCount = 0
    const advProxy = createLoopbackProviderProxy({
      defaultUpstreamOrigins: { anthropic: advUpstream.origin, google: advUpstream.origin },
      resolveCredential: async (req) => {
        if (req.forceRefresh) vertexRefreshCount += 1
        return {
          provider: "anthropic",
          credential: {
            kind: "vertex_adc",
            gcpProject: "my-gcp-project",
            gcpLocation: "us-central1",
            accessToken: req.forceRefresh ? "ya29.refreshed_vertex" : "ya29.stale_vertex"
          }
        }
      }
    })
    const advSrv = await startHttpServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (!(await advProxy.handleRequest(req, res, url))) {
        res.writeHead(404)
        res.end()
      }
    })
    try {
      const googSec = generateProviderProxySecret()
      advProxy.registerSession({
        sessionId: "sess_adv_goog",
        accountId: "acct_1",
        providerAccountId: "pa_g",
        provider: "google",
        providerProxySecret: googSec,
        providerTokenSecret: generateProviderTokenSecret(),
        initialCredential: { kind: "api_key", apiKey: "AIzaSyRealKey1234567890" }
      })

      // Raw HTTP socket request preserving literal `%2e%2e` (fetch normalizes URLs client-side!)
      const advAddr = advSrv.server.address() as AddressInfo
      const traversalStatus = await new Promise<number>((resolve, reject) => {
        const r = http.request(
          {
            host: "127.0.0.1",
            port: advAddr.port,
            path: "/local/providers/google/v1beta/models/%2e%2e/secret",
            method: "GET",
            headers: { "x-oa-session-secret": googSec }
          },
          (res) => {
            res.resume()
            res.on("end", () => resolve(res.statusCode ?? 0))
          }
        )
        r.on("error", reject)
        r.end()
      })
      expect(traversalStatus).toBe(400)
      expect(rawUpCalls).toHaveLength(0)

      // `?key=evil_attacker&alt=sse` strips `key` while keeping `alt=sse`
      const qsRes = await fetch(
        `${advSrv.origin}/local/providers/google/v1beta/models?key=evil_attacker&alt=sse`,
        { method: "GET", headers: { "x-oa-session-secret": googSec } }
      )
      expect(qsRes.status).toBe(200)
      expect(rawUpCalls[0]?.url).toBe("/v1beta/models?alt=sse")

      // 4. Anthropic `stream: false` returns complete OpenAI `chat.completion` JSON
      const anthNoStreamSec = generateProviderProxySecret()
      advProxy.registerSession({
        sessionId: "sess_anth_nostream",
        accountId: "acct_1",
        providerAccountId: "pa_a",
        provider: "anthropic",
        providerProxySecret: anthNoStreamSec,
        providerTokenSecret: generateProviderTokenSecret(),
        initialCredential: { kind: "api_key", apiKey: "sk-ant-key-nostream" }
      })
      const noStreamRes = await fetch(`${advSrv.origin}/local/providers/anthropic/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${anthNoStreamSec}` },
        body: JSON.stringify({
          model: "anthropic/claude-sonnet-4-6",
          stream: false,
          messages: [{ role: "user", content: "hi" }]
        })
      })
      expect(noStreamRes.status).toBe(200)
      const noStreamJson = (await noStreamRes.json()) as {
        object: string
        choices: Array<{
          finish_reason: string
          message: {
            content: string
            reasoning_content: string
            tool_calls: Array<{ id: string; function: { name: string } }>
          }
        }>
        usage: {
          prompt_tokens: number
          completion_tokens: number
          prompt_tokens_details?: { cached_tokens?: number }
        }
      }
      expect(noStreamJson.object).toBe("chat.completion")
      expect(noStreamJson.choices[0]?.message.content).toBe("Non-stream reply")
      expect(noStreamJson.choices[0]?.message.reasoning_content).toBe("Deep check")
      expect(noStreamJson.choices[0]?.message.tool_calls[0]?.function.name).toBe("Read")
      expect(noStreamJson.choices[0]?.finish_reason).toBe("tool_calls")
      // Inclusive OpenAI prompt_tokens = 55 uncached + 10 cache_read_input_tokens = 65 (#14230)
      expect(noStreamJson.usage.prompt_tokens).toBe(65)
      expect(noStreamJson.usage.prompt_tokens_details?.cached_tokens).toBe(10)
      expect(noStreamJson.usage.completion_tokens).toBe(19)

      // 5. Vertex Anthropic `:streamRawPredict` + `anthropic_version: "vertex-2023-10-16"` + no `model` + 401 single retry
      const vertexAnthSec = generateProviderProxySecret()
      advProxy.registerSession({
        sessionId: "sess_vertex_anth",
        accountId: "acct_1",
        providerAccountId: "pa_va",
        provider: "anthropic",
        providerProxySecret: vertexAnthSec,
        providerTokenSecret: generateProviderTokenSecret(),
        initialCredential: {
          kind: "vertex_adc",
          gcpProject: "my-gcp-project",
          gcpLocation: "us-central1",
          accessToken: "ya29.stale_vertex"
        }
      })
      const vertexRes = await fetch(`${advSrv.origin}/local/providers/anthropic/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${vertexAnthSec}` },
        body: JSON.stringify({
          model: "anthropic/claude-sonnet-4-6",
          stream: true,
          messages: [{ role: "user", content: "hi vertex" }]
        })
      })
      expect(vertexRes.status).toBe(200)
      const vertexText = await vertexRes.text()
      expect(vertexText).toContain("Vertex Claude OK")
      expect(vertexRefreshCount).toBe(1)
      const lastVertexCall = rawUpCalls[rawUpCalls.length - 1]!
      expect(lastVertexCall.url).toBe(
        "/v1/projects/my-gcp-project/locations/us-central1/publishers/anthropic/models/claude-sonnet-4-6:streamRawPredict"
      )
      expect(lastVertexCall.headers["authorization"]).toBe("Bearer ya29.refreshed_vertex")
      expect(lastVertexCall.headers["anthropic-version"]).toBeUndefined()
      const lastVertexBody = JSON.parse(lastVertexCall.body) as Record<string, unknown>
      expect(lastVertexBody["anthropic_version"]).toBe("vertex-2023-10-16")
      expect(lastVertexBody["model"]).toBeUndefined()
    } finally {
      advProxy.clearAll()
      await advSrv.close()
      await advUpstream.close()
    }

    // 6. SSE EOF flush (trailing data: line without final \n) for BOTH Anthropic & Gemini translators
    const enc = new TextEncoder()
    const readAll = async (s: ReadableStream<Uint8Array>): Promise<string> => {
      const reader = s.getReader()
      const parts: Array<string> = []
      const dec = new TextDecoder()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        parts.push(dec.decode(value, { stream: true }))
      }
      return parts.join("") + dec.decode()
    }
    const anthNoNl = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(
          enc.encode(
            `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "first " } })}\n` +
              `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "FINAL_NO_NEWLINE" } })}`
          )
        )
        c.close()
      }
    })
    const anthOut = await readAll(anthropicSseToOpenAiSse(anthNoNl, "claude-sonnet-4-6"))
    expect(anthOut).toContain("FINAL_NO_NEWLINE")

    const gemNoNl = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(
          enc.encode(
            `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "GEMINI_TAIL" }] }, finishReason: "STOP" }] })}`
          )
        )
        c.close()
      }
    })
    const gemOut = await readAll(geminiSseToOpenAiSse(gemNoNl, "gemini-2.5-pro"))
    expect(gemOut).toContain("GEMINI_TAIL")

    // 7. Gemini 2.5 thinkingBudget vs Gemini 4 thinkingLevel
    const g25 = openaiToGeminiRequest({
      model: "google/gemini-2.5-pro",
      reasoning_effort: "high",
      messages: [{ role: "user", content: "hi" }]
    })
    expect((g25.payload["generationConfig"] as Record<string, unknown>)["thinkingConfig"]).toEqual({
      includeThoughts: true,
      thinkingBudget: 24576
    })
    const g4 = openaiToGeminiRequest({
      model: "google/gemini-4-neon",
      reasoning_effort: "high",
      messages: [{ role: "user", content: "hi" }]
    })
    expect((g4.payload["generationConfig"] as Record<string, unknown>)["thinkingConfig"]).toEqual({
      includeThoughts: true,
      thinkingLevel: "HIGH"
    })

    // 8. evictSession during in-flight resolveCredential leaves 0 cached credentials
    let finishInflight!: () => void
    const inflightGate = new Promise<void>((r) => {
      finishInflight = r
    })
    let startedInflight!: () => void
    const startedPromise = new Promise<void>((r) => {
      startedInflight = r
    })
    const evictProxy = createLoopbackProviderProxy({
      resolveCredential: async () => {
        startedInflight()
        await inflightGate
        return {
          provider: "openai",
          credential: {
            kind: "oauth_subscription",
            accessToken: "late_tok",
            tokenType: "Bearer",
            expiresAtMs: Date.now() + 60_000,
            issuer: "https://auth.openai.com"
          }
        }
      }
    })
    const evictTokSec = generateProviderTokenSecret()
    evictProxy.registerSession({
      sessionId: "sess_evict_race",
      accountId: "acct_1",
      providerAccountId: "pa_ev",
      provider: "openai",
      providerProxySecret: generateProviderProxySecret(),
      providerTokenSecret: evictTokSec
    })
    const evictSrv = await startHttpServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (!(await evictProxy.handleRequest(req, res, url))) {
        res.writeHead(404)
        res.end()
      }
    })
    try {
      const reqP = fetch(`${evictSrv.origin}/local/provider-token`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-oa-provider-token-secret": evictTokSec },
        body: JSON.stringify({})
      })
      await startedPromise
      evictProxy.evictSession("sess_evict_race")
      finishInflight()
      await reqP
      expect(evictProxy.getCachedCredentialCount()).toBe(0)
    } finally {
      evictProxy.clearAll()
      await evictSrv.close()
    }
  })

  it("serves Streamable HTTP MCP JSON-RPC 2.0 on POST /local/gateway exposing strictly 5 progressive gateway tools", async () => {
    expect(PROGRESSIVE_GATEWAY_MCP_TOOLS.map((t) => t.name)).toEqual([
      "skills",
      "search",
      "describe",
      "call",
      "execute"
    ])
    const invoked: Array<{ readonly op: string; readonly args: Record<string, unknown> }> = []
    const gwSrv = await startHttpServer(async (req, res) => {
      await handleLocalGatewayMcpRequest({
        req,
        res,
        invokeOp: async (op, args) => {
          invoked.push({ op, args })
          return { status: 200, body: { items: [{ path: "github.list_prs", readOnly: true }] } }
        }
      })
    })
    try {
      const initRes = await fetch(`${gwSrv.origin}/local/gateway`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2026-07-28" }
        })
      })
      expect(initRes.status).toBe(200)
      expect(initRes.headers.get("mcp-protocol-version")).toBe("2026-07-28")

      const notifRes = await fetch(`${gwSrv.origin}/local/gateway`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })
      })
      expect(notifRes.status).toBe(202)

      const listRes = await fetch(`${gwSrv.origin}/local/gateway`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })
      })
      expect(listRes.status).toBe(200)
      const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } }
      expect(listJson.result.tools.map((t) => t.name)).toEqual([
        "skills",
        "search",
        "describe",
        "call",
        "execute"
      ])

      const callRes = await fetch(`${gwSrv.origin}/local/gateway`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "search", arguments: { query: "github" } }
        })
      })
      expect(callRes.status).toBe(200)
      const callJson = (await callRes.json()) as {
        result: { isError: boolean; structuredContent: { items: Array<{ path: string }> } }
      }
      expect(callJson.result.isError).toBe(false)
      expect(callJson.result.structuredContent.items[0]?.path).toBe("github.list_prs")
      expect(invoked).toEqual([{ op: "search", args: { query: "github" } }])
    } finally {
      await gwSrv.close()
    }
  })

  it("fixes native driver close-vs-exit pipe drain race (10/10), Codex initialize-timeout cleanup & fresh retry, early stop() during initialize, and sync spawn temp-file cleanup", async () => {
    const raceDir = fs.mkdtempSync(path.join(tempDir, "driver-races-"))

    // 1. Fast-exiting Claude mock writing 128 KiB + trailing non-newline-terminated result:success and exiting immediately on flush (10/10!)
    const fastClaude = path.join(raceDir, "fast-claude.mjs")
    fs.writeFileSync(
      fastClaude,
      `
const pad = "x".repeat(4096);
for (let i = 0; i < 32; i++) {
  process.stdout.write(JSON.stringify({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: pad } } }) + "\\n");
}
process.stdout.end(JSON.stringify({ type: "result", subtype: "success", result: "FAST_OK" }), () => {
  process.exit(0);
});
`,
      { mode: 0o755 }
    )
    for (let iter = 0; iter < 10; iter += 1) {
      const evs: Array<CanonicalCloudEventInput> = []
      const drv = createSandboxDriver("claude-code", {
        binary: process.execPath,
        args: [fastClaude],
        tempRoot: raceDir,
        onEvent: (ev) => evs.push(ev)
      })
      await drv.sendTurn({
        sessionId: `s_fast_${iter}`,
        turnId: `t_fast_${iter}`,
        task: "go",
        cwd: raceDir,
        model: "claude-sonnet-4-6",
        permissionMode: "default",
        gated: false,
        provider: "anthropic",
        loopbackBaseUrl: proxyServer.origin,
        providerProxySecret: generateProviderProxySecret(),
        providerTokenSecret: generateProviderTokenSecret(),
        mcpGatewayUrl: `${proxyServer.origin}/local/gateway`,
        mcpGatewaySecret: "gw_sec"
      })
      await waitFor(() => evs.some((e) => e.kind === CC_EV_COMPLETED || e.kind === CC_EV_FAILED))
      const terminal = evs[evs.length - 1]
      expect(terminal?.kind).toBe(CC_EV_COMPLETED)
      await drv.dispose()
    }

    // 2. Codex initialize timeout kills child, deletes oa-codex-home-* immediately, and 2nd sendTurn succeeds on fresh process!
    const initTmp = fs.mkdtempSync(path.join(raceDir, "codex-init-"))
    const flagFile = path.join(initTmp, "first-run-done")
    const flakyCodex = path.join(raceDir, "flaky-codex.mjs")
    fs.writeFileSync(
      flakyCodex,
      `
import fs from "node:fs";
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const isFirst = !fs.existsSync(${JSON.stringify(flagFile)});
if (isFirst) fs.writeFileSync(${JSON.stringify(flagFile)}, "1");
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    if (isFirst) return; // intentionally hang initialize on first run
    out({ jsonrpc: "2.0", id: msg.id, result: { serverInfo: { name: "mock" } } });
  } else if (msg.method === "thread/start") {
    out({ jsonrpc: "2.0", id: msg.id, result: { threadId: "th_recovered" } });
  } else if (msg.method === "turn/start") {
    out({ jsonrpc: "2.0", id: msg.id, result: { turnId: "t_recovered" } });
    out({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { status: "completed", finalMessage: "RECOVERED_OK" } } });
  }
});
`,
      { mode: 0o755 }
    )
    const codexTokSec = generateProviderTokenSecret()
    const codexPxySec = generateProviderProxySecret()
    proxy.registerSession({
      sessionId: "s_codex_timeout",
      accountId: "acct_1",
      providerAccountId: "pa_ct",
      provider: "openai",
      providerProxySecret: codexPxySec,
      providerTokenSecret: codexTokSec,
      initialCredential: {
        kind: "oauth_subscription",
        accessToken: "short_tok_ct",
        tokenType: "Bearer",
        expiresAtMs: Date.now() + 60_000,
        issuer: "https://auth.openai.com"
      }
    })
    const codexTimeoutEvs: Array<CanonicalCloudEventInput> = []
    const flakyDrv = createSandboxDriver("codex-app-server", {
      binary: process.execPath,
      args: [flakyCodex],
      tempRoot: initTmp,
      rpcTimeoutMs: 700,
      onEvent: (ev) => codexTimeoutEvs.push(ev)
    })
    const baseTurn = {
      sessionId: "s_codex_timeout",
      turnId: "t_ct_1",
      task: "hello",
      cwd: raceDir,
      model: "gpt-5.4",
      permissionMode: "default" as const,
      gated: false,
      provider: "openai" as const,
      authKind: "oauth_subscription" as const,
      loopbackBaseUrl: proxyServer.origin,
      providerProxySecret: codexPxySec,
      providerTokenSecret: codexTokSec,
      mcpGatewayUrl: `${proxyServer.origin}/local/gateway`,
      mcpGatewaySecret: "gw_sec"
    }
    await flakyDrv.sendTurn(baseTurn)
    expect(codexTimeoutEvs.some((e) => e.kind === CC_EV_FAILED)).toBe(true)
    // ZERO orphaned oa-codex-home-* dirs left before dispose()!
    expect(fs.readdirSync(initTmp).filter((n) => n.startsWith("oa-codex-home-"))).toEqual([])
    // Second sendTurn starts a fresh process and succeeds!
    codexTimeoutEvs.length = 0
    await flakyDrv.sendTurn({ ...baseTurn, turnId: "t_ct_2" })
    await waitFor(() =>
      codexTimeoutEvs.some((e) => e.kind === CC_EV_COMPLETED || e.kind === CC_EV_FAILED)
    )
    expect(codexTimeoutEvs.some((e) => e.kind === CC_EV_COMPLETED && e.text === "RECOVERED_OK")).toBe(true)
    await flakyDrv.dispose()

    // 3. Codex stop() during initialize never sends thread/start or turn/start
    const stopLogFile = path.join(raceDir, "codex-stop-log.txt")
    const slowInitCodex = path.join(raceDir, "slow-init-codex.mjs")
    fs.writeFileSync(
      slowInitCodex,
      `
import fs from "node:fs";
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  fs.appendFileSync(${JSON.stringify(stopLogFile)}, (msg.method || "resp") + "\\n");
  if (msg.method === "initialize") {
    setTimeout(() => out({ jsonrpc: "2.0", id: msg.id, result: { serverInfo: { name: "slow" } } }), 120);
  }
});
`,
      { mode: 0o755 }
    )
    const earlyStopEvs: Array<CanonicalCloudEventInput> = []
    const slowDrv = createSandboxDriver("codex-app-server", {
      binary: process.execPath,
      args: [slowInitCodex],
      tempRoot: raceDir,
      onEvent: (ev) => earlyStopEvs.push(ev)
    })
    const turnP = slowDrv.sendTurn({ ...baseTurn, authKind: "api_key" })
    await new Promise((r) => setTimeout(r, 30))
    await slowDrv.stop()
    await turnP
    // arch-allow-timer: allow stopped child process to flush log file before asserting absence of post-stop RPCs
    await new Promise((r) => setTimeout(r, 150))
    const loggedMethods = fs.existsSync(stopLogFile) ? fs.readFileSync(stopLogFile, "utf8") : ""
    expect(loggedMethods).not.toContain("thread/start")
    expect(loggedMethods).not.toContain("turn/start")
    expect(earlyStopEvs.some((e) => e.kind === CC_EV_CANCELLED)).toBe(true)
    await slowDrv.dispose()

    // 4. Sync spawn() failure (empty binary) cleans up temp MCP config & temp CODEX_HOME and settles cleanly
    const syncTmp = fs.mkdtempSync(path.join(raceDir, "sync-spawn-"))
    const syncClaudeEvs: Array<CanonicalCloudEventInput> = []
    const badClaude = createSandboxDriver("claude-code", {
      binary: "",
      tempRoot: syncTmp,
      onEvent: (ev) => syncClaudeEvs.push(ev)
    })
    await badClaude.sendTurn({
      ...baseTurn,
      provider: "anthropic",
      authKind: "api_key"
    })
    expect(syncClaudeEvs.some((e) => e.kind === CC_EV_FAILED)).toBe(true)
    expect(fs.readdirSync(syncTmp).filter((n) => n.startsWith("oa-claude-mcp-"))).toEqual([])

    const syncCodexEvs: Array<CanonicalCloudEventInput> = []
    const badCodex = createSandboxDriver("codex-app-server", {
      binary: "",
      tempRoot: syncTmp,
      onEvent: (ev) => syncCodexEvs.push(ev)
    })
    await badCodex.sendTurn(baseTurn)
    expect(syncCodexEvs.some((e) => e.kind === CC_EV_FAILED)).toBe(true)
    expect(fs.readdirSync(syncTmp).filter((n) => n.startsWith("oa-codex-home-"))).toEqual([])
  }, 15_000)

  it("isolates stale proc.on('close') & orphaned stdout fd-holder past exit across codex-app-server, claude-code, and acp without aborting Turn 2 or unlinking live temp files", async () => {
    const fdDir = fs.mkdtempSync(path.join(tempDir, "stale-close-"))
    const fdTmp = fs.mkdtempSync(path.join(fdDir, "tmp-"))

    // 1. Codex orphaned-fd delayed-close test (100% deterministic reproduction of stale close race)
    const codexFlag = path.join(fdDir, "codex-run1.flag")
    const codexMarker = path.join(fdDir, "codex-home-marker.txt")
    const codexScript = path.join(fdDir, "codex-fd-holder.mjs")
    fs.writeFileSync(
      codexScript,
      `
import { spawn } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const isFirst = !fs.existsSync(${JSON.stringify(codexFlag)});
if (isFirst) {
  fs.writeFileSync(${JSON.stringify(codexFlag)}, "1");
  spawn(process.execPath, ["-e", "setTimeout(() => process.exit(0), 1450)"], {
    detached: true,
    stdio: ["ignore", "inherit", "inherit"]
  }).unref();
  // Hang on initialize until driver rpcTimeoutMs fires and kills proc1
  setInterval(() => {}, 1000);
} else {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      // Delay initialize reply across proc1's 800ms grandchild exit -> proc1.on("close")
      setTimeout(() => {
        const home = process.env.CODEX_HOME || "";
        fs.writeFileSync(${JSON.stringify(codexMarker)}, home && fs.existsSync(home) ? "CODEX_HOME_INTACT" : "CODEX_HOME_DELETED");
        out({ jsonrpc: "2.0", id: msg.id, result: { serverInfo: { name: "fd-holder-2" } } });
      }, 450);
    } else if (msg.method === "thread/start") {
      out({ jsonrpc: "2.0", id: msg.id, result: { threadId: "th_fd_2" } });
    } else if (msg.method === "turn/start") {
      out({ jsonrpc: "2.0", id: msg.id, result: { turnId: "t_fd_2" } });
      out({ jsonrpc: "2.0", method: "turn/started", params: { turnId: "t_fd_2" } });
      out({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { status: "completed", finalMessage: "RECOVERED_OK" } } });
    }
  });
}
`,
      { mode: 0o755 }
    )
    const codexPxySec = generateProviderProxySecret()
    const codexTokSec = generateProviderTokenSecret()
    proxy.registerSession({
      sessionId: "s_fd_codex",
      accountId: "acct_1",
      providerAccountId: "pa_fd_codex",
      provider: "openai",
      providerProxySecret: codexPxySec,
      providerTokenSecret: codexTokSec,
      initialCredential: {
        kind: "oauth_subscription",
        accessToken: "short_tok_fd_codex",
        tokenType: "Bearer",
        expiresAtMs: Date.now() + 60_000,
        issuer: "https://auth.openai.com"
      }
    })
    const codexEvs: Array<CanonicalCloudEventInput> = []
    const codexDrv = createSandboxDriver("codex-app-server", {
      binary: process.execPath,
      args: [codexScript],
      tempRoot: fdTmp,
      rpcTimeoutMs: 700,
      onEvent: (ev) => codexEvs.push(ev)
    })
    const codexTurnBase = {
      sessionId: "s_fd_codex",
      turnId: "t_fd_1",
      task: "hello",
      cwd: fdDir,
      model: "gpt-5.4",
      permissionMode: "default" as const,
      gated: false,
      provider: "openai" as const,
      authKind: "oauth_subscription" as const,
      loopbackBaseUrl: proxyServer.origin,
      providerProxySecret: codexPxySec,
      providerTokenSecret: codexTokSec,
      mcpGatewayUrl: `${proxyServer.origin}/local/gateway`,
      mcpGatewaySecret: "gw_sec_fd"
    }
    const t0 = Date.now()
    await codexDrv.sendTurn(codexTurnBase)
    expect(Date.now() - t0).toBeLessThan(2500)
    expect(codexEvs.some((e) => e.kind === CC_EV_FAILED)).toBe(true)
    expect(fs.readdirSync(fdTmp).filter((n) => n.startsWith("oa-codex-home-"))).toEqual([])

    codexEvs.length = 0
    await codexDrv.sendTurn({ ...codexTurnBase, turnId: "t_fd_2" })
    await waitFor(
      () => codexEvs.some((e) => e.kind === CC_EV_COMPLETED || e.kind === CC_EV_FAILED),
      5000
    )
    expect(codexEvs.some((e) => e.kind === CC_EV_FAILED)).toBe(false)
    expect(codexEvs.some((e) => e.kind === CC_EV_COMPLETED && e.text === "RECOVERED_OK")).toBe(true)
    expect(fs.readFileSync(codexMarker, "utf8")).toBe("CODEX_HOME_INTACT")
    await codexDrv.dispose()
    expect(fs.readdirSync(fdTmp).filter((n) => n.startsWith("oa-codex-home-"))).toEqual([])

    // 2. Claude Code orphaned-fd delayed-close test
    const claudeFlag = path.join(fdDir, "claude-run1.flag")
    const claudeReady = path.join(fdDir, "claude-run1.ready")
    const claudeMarker = path.join(fdDir, "claude-mcp-marker.txt")
    const claudeScript = path.join(fdDir, "claude-fd-holder.mjs")
    fs.writeFileSync(
      claudeScript,
      `
import { spawn } from "node:child_process";
import fs from "node:fs";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const isFirst = !fs.existsSync(${JSON.stringify(claudeFlag)});
if (isFirst) {
  fs.writeFileSync(${JSON.stringify(claudeFlag)}, "1");
  spawn(process.execPath, ["-e", "setTimeout(() => process.exit(0), 800)"], {
    detached: true,
    stdio: ["ignore", "inherit", "inherit"]
  }).unref();
  fs.writeFileSync(${JSON.stringify(claudeReady)}, "ready");
  setInterval(() => {}, 1000);
} else {
  const mcpIdx = process.argv.indexOf("--mcp-config");
  const mcpArg = mcpIdx >= 0 ? process.argv[mcpIdx + 1] : "";
  setTimeout(() => {
    fs.writeFileSync(${JSON.stringify(claudeMarker)}, mcpArg && fs.existsSync(mcpArg) ? "MCP_CONFIG_INTACT" : "MCP_CONFIG_DELETED");
    out({ type: "result", subtype: "success", result: "CLAUDE_RECOVERED_OK" });
    process.exit(0);
  }, 450);
}
`,
      { mode: 0o755 }
    )
    const claudeEvs: Array<CanonicalCloudEventInput> = []
    const claudeDrv = createSandboxDriver("claude-code", {
      binary: process.execPath,
      args: [claudeScript],
      tempRoot: fdTmp,
      onEvent: (ev) => claudeEvs.push(ev)
    })
    await claudeDrv.sendTurn({
      ...codexTurnBase,
      sessionId: "s_fd_claude",
      turnId: "t_fd_c1",
      provider: "anthropic",
      authKind: "api_key",
      model: "claude-sonnet-4-6"
    })
    await waitFor(() => fs.existsSync(claudeReady), 3000)
    const stopStart = Date.now()
    await claudeDrv.stop()
    expect(Date.now() - stopStart).toBeLessThan(1500)

    claudeEvs.length = 0
    await claudeDrv.sendTurn({
      ...codexTurnBase,
      sessionId: "s_fd_claude",
      turnId: "t_fd_c2",
      provider: "anthropic",
      authKind: "api_key",
      model: "claude-sonnet-4-6"
    })
    await waitFor(
      () => claudeEvs.some((e) => e.kind === CC_EV_COMPLETED || e.kind === CC_EV_FAILED),
      5000
    )
    expect(claudeEvs.some((e) => e.kind === CC_EV_FAILED)).toBe(false)
    expect(claudeEvs.some((e) => e.kind === CC_EV_COMPLETED && e.text === "CLAUDE_RECOVERED_OK")).toBe(true)
    expect(fs.readFileSync(claudeMarker, "utf8")).toBe("MCP_CONFIG_INTACT")
    await claudeDrv.dispose()
    expect(fs.readdirSync(fdTmp).filter((n) => n.startsWith("oa-claude-mcp-"))).toEqual([])

    // 3. ACP (gemini-acp) orphaned-fd delayed-close test
    const acpFlag = path.join(fdDir, "acp-run1.flag")
    const acpScript = path.join(fdDir, "acp-fd-holder.mjs")
    fs.writeFileSync(
      acpScript,
      `
import { spawn } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const isFirst = !fs.existsSync(${JSON.stringify(acpFlag)});
if (isFirst) {
  fs.writeFileSync(${JSON.stringify(acpFlag)}, "1");
  spawn(process.execPath, ["-e", "setTimeout(() => process.exit(0), 1450)"], {
    detached: true,
    stdio: ["ignore", "inherit", "inherit"]
  }).unref();
  setInterval(() => {}, 1000);
} else {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      setTimeout(() => {
        out({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      }, 450);
    } else if (msg.method === "session/new") {
      out({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "acp_fd_2" } });
    } else if (msg.method === "session/prompt") {
      out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "acp_fd_2", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ACP_RECOVERED_OK" } } } });
      out({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    }
  });
}
`,
      { mode: 0o755 }
    )
    const acpEvs: Array<CanonicalCloudEventInput> = []
    const acpDrv = createSandboxDriver("gemini-acp", {
      binary: process.execPath,
      args: [acpScript],
      tempRoot: fdTmp,
      rpcTimeoutMs: 700,
      onEvent: (ev) => acpEvs.push(ev)
    })
    const acpT0 = Date.now()
    await acpDrv.sendTurn({
      ...codexTurnBase,
      sessionId: "s_fd_acp",
      turnId: "t_fd_a1",
      provider: "google",
      authKind: "api_key",
      model: "gemini-2.5-pro"
    })
    expect(Date.now() - acpT0).toBeLessThan(2500)
    expect(acpEvs.some((e) => e.kind === CC_EV_FAILED)).toBe(true)

    acpEvs.length = 0
    await acpDrv.sendTurn({
      ...codexTurnBase,
      sessionId: "s_fd_acp",
      turnId: "t_fd_a2",
      provider: "google",
      authKind: "api_key",
      model: "gemini-2.5-pro"
    })
    await waitFor(
      () => acpEvs.some((e) => e.kind === CC_EV_COMPLETED || e.kind === CC_EV_FAILED),
      5000
    )
    expect(acpEvs.some((e) => e.kind === CC_EV_FAILED)).toBe(false)
    expect(acpEvs.some((e) => e.kind === CC_EV_COMPLETED)).toBe(true)
    expect(acpEvs.some((e) => e.kind === CC_EV_TEXT_DELTA && e.text === "ACP_RECOVERED_OK")).toBe(true)
    await acpDrv.dispose()
  }, 20_000)

  it("survives malformed upstream 200 JSON (502) and mid-stream upstream TCP resets without ERR_HTTP_HEADERS_SENT, blocks model-ID path traversal across Bedrock/Vertex/Gemini, and validates Vertex/Bedrock routing fields even with custom baseUrl", async () => {
    const unhandledRejections: Array<unknown> = []
    const onUnhandled = (reason: unknown) => {
      unhandledRejections.push(reason)
    }
    process.on("unhandledRejection", onUnhandled)

    let fetchCount = 0
    let fetchHandler: (url: string, init?: RequestInit) => Promise<Response> = async () =>
      new Response("{}", { status: 200, headers: { "content-type": "application/json" } })

    const customProxy = createLoopbackProviderProxy({
      defaultUpstreamOrigins: {
        anthropic: "https://mock-anth.example",
        openai: "https://mock-oai.example",
        google: "https://mock-goog.example"
      },
      fetchImpl: (input, init) => {
        fetchCount += 1
        return fetchHandler(String(input), init)
      }
    })
    const customServer = await startHttpServer(async (req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1")
      const handled = await customProxy.handleRequest(req, res, url)
      if (!handled && !res.headersSent && !res.writableEnded) {
        res.writeHead(404)
        res.end("not found")
      }
    })

    try {
      const anthSec = generateProviderProxySecret()
      const oaiSec = generateProviderProxySecret()
      const googSec = generateProviderProxySecret()

      customProxy.registerSession({
        sessionId: "s_r3_anth",
        accountId: "acct_1",
        providerAccountId: "pa_r3_anth",
        provider: "anthropic",
        providerProxySecret: anthSec,
        providerTokenSecret: generateProviderTokenSecret(),
        initialCredential: { kind: "api_key", apiKey: "sk-ant-r3-test" }
      })
      customProxy.registerSession({
        sessionId: "s_r3_oai",
        accountId: "acct_1",
        providerAccountId: "pa_r3_oai",
        provider: "openai",
        providerProxySecret: oaiSec,
        providerTokenSecret: generateProviderTokenSecret(),
        initialCredential: { kind: "api_key", apiKey: "sk-oai-r3-test" }
      })
      customProxy.registerSession({
        sessionId: "s_r3_goog",
        accountId: "acct_1",
        providerAccountId: "pa_r3_goog",
        provider: "google",
        providerProxySecret: googSec,
        providerTokenSecret: generateProviderTokenSecret(),
        initialCredential: { kind: "api_key", apiKey: "goog-r3-test" }
      })

      // Case A: Malformed & non-object 200 application/json -> HTTP 502 (NEVER 400 or ERR_HTTP_HEADERS_SENT)
      for (const badBody of ["{BAD_JSON", "[]"]) {
        fetchHandler = async () =>
          new Response(badBody, {
            status: 200,
            headers: { "content-type": "application/json" }
          })

        const anthStreamRes = await fetch(
          `${customServer.origin}/local/providers/anthropic/chat/completions`,
          {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${anthSec}` },
            body: JSON.stringify({
              model: "claude-sonnet-4-6",
              stream: true,
              messages: [{ role: "user", content: "hi" }]
            })
          }
        )
        expect(anthStreamRes.status).toBe(502)

        const anthJsonRes = await fetch(
          `${customServer.origin}/local/providers/anthropic/chat/completions`,
          {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${anthSec}` },
            body: JSON.stringify({
              model: "claude-sonnet-4-6",
              stream: false,
              messages: [{ role: "user", content: "hi" }]
            })
          }
        )
        expect(anthJsonRes.status).toBe(502)

        const googJsonRes = await fetch(
          `${customServer.origin}/local/providers/google/chat/completions`,
          {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${googSec}` },
            body: JSON.stringify({
              model: "gemini-2.5-pro",
              stream: false,
              messages: [{ role: "user", content: "hi" }]
            })
          }
        )
        expect(googJsonRes.status).toBe(502)
      }

      // Case B: Mid-stream upstream ReadableStream error -> survives with 0 unhandledRejection & serves follow-up 200
      fetchHandler = async () => {
        const encoder = new TextEncoder()
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"chunk1"}}]}\n\n'))
            setTimeout(() => {
              controller.error(new Error("socket reset mid-stream"))
            }, 20)
          }
        })
        return new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })
      }
      const midStreamRes = await fetch(
        `${customServer.origin}/local/providers/openai/v1/chat/completions`,
        {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${oaiSec}` },
          body: JSON.stringify({
            model: "gpt-5.4",
            stream: true,
            messages: [{ role: "user", content: "stream" }]
          })
        }
      )
      expect(midStreamRes.status).toBe(200)
      const partialText = await midStreamRes.text()
      expect(partialText).toContain("chunk1")

      fetchHandler = async () =>
        new Response(JSON.stringify({ id: "ok_after_reset", choices: [] }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      const followUpRes = await fetch(
        `${customServer.origin}/local/providers/openai/v1/chat/completions`,
        {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${oaiSec}` },
          body: JSON.stringify({
            model: "gpt-5.4",
            stream: false,
            messages: [{ role: "user", content: "after reset" }]
          })
        }
      )
      expect(followUpRes.status).toBe(200)
      expect(unhandledRejections).toEqual([])

      // Case C: Model-ID path traversal -> 400 with 0 upstream fetches across all 5 URL-interpolated sites
      const bedrockSec = generateProviderProxySecret()
      const vertexAnthSec = generateProviderProxySecret()
      customProxy.registerSession({
        sessionId: "s_r3_bedrock",
        accountId: "acct_1",
        providerAccountId: "pa_r3_bedrock",
        provider: "anthropic",
        providerProxySecret: bedrockSec,
        providerTokenSecret: generateProviderTokenSecret(),
        initialCredential: {
          kind: "bedrock",
          awsRegion: "us-east-1",
          bedrockApiKey: "brk_r3_secret"
        }
      })
      customProxy.registerSession({
        sessionId: "s_r3_vertex_anth",
        accountId: "acct_1",
        providerAccountId: "pa_r3_vertex_anth",
        provider: "anthropic",
        providerProxySecret: vertexAnthSec,
        providerTokenSecret: generateProviderTokenSecret(),
        initialCredential: {
          kind: "vertex_adc",
          gcpProject: "my-gcp-project",
          gcpLocation: "us-central1",
          accessToken: "ya29.vertex_r3"
        }
      })

      fetchHandler = async () =>
        new Response(
          JSON.stringify({
            id: "msg_ok",
            content: [{ type: "text", text: "ok" }],
            stop_reason: "end_turn",
            usage: { input_tokens: 1, output_tokens: 1 }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )

      const badModels = ["..", ".", "anthropic/..", "../../../evil", "claude?foo=bar", "claude#frag"]
      fetchCount = 0
      for (const badModel of badModels) {
        const calls = [
          fetch(`${customServer.origin}/local/providers/anthropic/chat/completions`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${bedrockSec}` },
            body: JSON.stringify({ model: badModel, stream: false, messages: [{ role: "user", content: "x" }] })
          }),
          fetch(`${customServer.origin}/local/providers/anthropic/v1/messages`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-api-key": bedrockSec },
            body: JSON.stringify({ model: badModel, max_tokens: 16, messages: [{ role: "user", content: "x" }] })
          }),
          fetch(`${customServer.origin}/local/providers/anthropic/chat/completions`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${vertexAnthSec}` },
            body: JSON.stringify({ model: badModel, stream: false, messages: [{ role: "user", content: "x" }] })
          }),
          fetch(`${customServer.origin}/local/providers/anthropic/v1/messages`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-api-key": vertexAnthSec },
            body: JSON.stringify({ model: badModel, max_tokens: 16, messages: [{ role: "user", content: "x" }] })
          }),
          fetch(`${customServer.origin}/local/providers/google/chat/completions`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${googSec}` },
            body: JSON.stringify({ model: badModel, stream: false, messages: [{ role: "user", content: "x" }] })
          })
        ]
        const responses = await Promise.all(calls)
        for (const r of responses) {
          expect(r.status).toBe(400)
        }
      }
      expect(fetchCount).toBe(0)

      // Legitimate Bedrock inference profile & Vertex versioned model IDs pass (200)
      const okBedrock = await fetch(`${customServer.origin}/local/providers/anthropic/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${bedrockSec}` },
        body: JSON.stringify({
          model: "us.anthropic.claude-sonnet-4-6-v1:0",
          stream: false,
          messages: [{ role: "user", content: "ok" }]
        })
      })
      expect(okBedrock.status).toBe(200)

      const okVertex = await fetch(`${customServer.origin}/local/providers/anthropic/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${vertexAnthSec}` },
        body: JSON.stringify({
          model: "claude-3-5-sonnet-v2@20241022",
          stream: false,
          messages: [{ role: "user", content: "ok" }]
        })
      })
      expect(okVertex.status).toBe(200)

      // Case D: Custom baseUrl does NOT bypass gcpProject / gcpLocation / awsRegion validation
      fetchCount = 0
      const customBadCases = [
        {
          id: "s_r3_v_bad_proj",
          cred: {
            kind: "vertex_adc" as const,
            baseUrl: "https://vertex-proxy.example.com",
            gcpProject: "..",
            gcpLocation: "..",
            accessToken: "ya29.bad1"
          }
        },
        {
          id: "s_r3_v_bad_loc",
          cred: {
            kind: "vertex_adc" as const,
            baseUrl: "https://vertex-proxy.example.com",
            gcpProject: "my-gcp-project",
            gcpLocation: "../evil",
            accessToken: "ya29.bad2"
          }
        },
        {
          id: "s_r3_b_bad_reg",
          cred: {
            kind: "bedrock" as const,
            baseUrl: "https://bedrock-proxy.example.com",
            awsRegion: "@127.0.0.1:8443/?",
            bedrockApiKey: "brk_1"
          }
        }
      ]
      for (const tc of customBadCases) {
        const sec = generateProviderProxySecret()
        customProxy.registerSession({
          sessionId: tc.id,
          accountId: "acct_1",
          providerAccountId: tc.id,
          provider: "anthropic",
          providerProxySecret: sec,
          providerTokenSecret: generateProviderTokenSecret(),
          initialCredential: tc.cred
        })
        const res = await fetch(`${customServer.origin}/local/providers/anthropic/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${sec}` },
          body: JSON.stringify({
            model: "claude-sonnet-4-6",
            stream: false,
            messages: [{ role: "user", content: "x" }]
          })
        })
        expect(res.status).toBe(400)
      }
      expect(fetchCount).toBe(0)
      expect(unhandledRejections).toEqual([])
    } finally {
      process.off("unhandledRejection", onUnhandled)
      await customServer.close()
    }
  }, 15_000)
})
