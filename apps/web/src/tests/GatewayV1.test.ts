import http from "node:http"
import { Effect, Layer } from "effect"
import { HttpRouter } from "effect/http"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AgentReadyRoutes } from "../server/AgentReadyRoutes.ts"
import { Auth } from "../server/Auth.ts"
import type { ConvexAdminClientApi } from "../server/ConvexAdminClient.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GatewayV1Service } from "../server/GatewayV1Service.ts"
import { MeshService } from "../server/MeshService.ts"
import { SwarmXpRewardsService } from "../server/SwarmXpRewardsService.ts"
import { GatewayV1Routes } from "../server/routes/gatewayV1Routes.ts"
import { makeInferenceRoutes } from "../server/routes/inferenceRoutes.ts"

describe("OpenAgents Discount Inference Gateway E2E (GW-01..GW-07, #14712)", () => {
  let upstreamServer: http.Server
  let upstreamPort = 0
  let handler: (req: Request) => Promise<Response>
  let dispose: () => Promise<void>
  let fullKeySecret = ""
  let fullKeyId = ""
  let whiteLabelKeySecret = ""
  let inferenceOnlyKeySecret = ""
  let reportingOnlyKeySecret = ""

  beforeAll(async () => {
    // Real local OpenAI-compatible upstream HTTP server (buffered JSON + real SSE streaming)
    upstreamServer = http.createServer((req, res) => {
      let body = ""
      req.on("data", (c) => {
        body += c
      })
      req.on("end", () => {
        let parsed: Record<string, unknown> = {}
        try {
          parsed = JSON.parse(body) as Record<string, unknown>
        } catch {
          // ignore
        }
        // Verify gateway-only fields were stripped before reaching upstream
        const leakedGatewayKeys = [
          "min_discount_percent",
          "max_input_usd_per_million",
          "max_output_usd_per_million",
          "ranking",
          "zdr",
          "provider"
        ].filter((k) => k in parsed)

        if (leakedGatewayKeys.length > 0) {
          res.writeHead(400, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: `Leaked gateway keys: ${leakedGatewayKeys.join(",")}` }))
          return
        }

        const isStream = Boolean(parsed["stream"])
        const model = String(parsed["model"] ?? "qwen4-35b-a3b")

        if (isStream) {
          res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache"
          })
          if (Array.isArray(parsed["tools"]) && parsed["tools"].length > 0) {
            res.write(
              `data: ${JSON.stringify({ id: "cmpl_t1", object: "chat.completion.chunk", model, choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "Using Bash." }, finish_reason: null }] })}\n\n`
            )
            res.write(
              `data: ${JSON.stringify({ id: "cmpl_t1", object: "chat.completion.chunk", model, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_gw_0", type: "function", function: { name: "Bash", arguments: "{\"command\":\"echo ok\"}" } }] }, finish_reason: null }] })}\n\n`
            )
            res.write(
              `data: ${JSON.stringify({ id: "cmpl_t1", object: "chat.completion.chunk", model, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 1200, completion_tokens: 45, prompt_tokens_details: { cached_tokens: 900 } } })}\n\n`
            )
            res.write("data: [DONE]\n\n")
            res.end()
            return
          }
          res.write(
            `data: ${JSON.stringify({ id: "cmpl_s1", object: "chat.completion.chunk", model, choices: [{ index: 0, delta: { role: "assistant", content: "Hello " }, finish_reason: null }] })}\n\n`
          )
          res.write(
            `data: ${JSON.stringify({ id: "cmpl_s1", object: "chat.completion.chunk", model, choices: [{ index: 0, delta: { content: "from live 4-plane!" }, finish_reason: null }] })}\n\n`
          )
          res.write(
            `data: ${JSON.stringify({ id: "cmpl_s1", object: "chat.completion.chunk", model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 250, prompt_tokens_details: { cached_tokens: 400 } } })}\n\n`
          )
          res.write("data: [DONE]\n\n")
          res.end()
          return
        }

        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            id: "cmpl_1",
            object: "chat.completion",
            created: 1797200000,
            model,
            choices: [
              {
                index: 0,
                message: {
                  role: "assistant",
                  content: "Connected via real 4-plane gateway"
                },
                finish_reason: "stop"
              }
            ],
            usage: {
              prompt_tokens: 1000,
              completion_tokens: 200,
              total_tokens: 1200,
              prompt_tokens_details: { cached_tokens: 500 }
            }
          })
        )
      })
    })

    await new Promise<void>((resolve) => {
      upstreamServer.listen(0, "127.0.0.1", () => {
        const addr = upstreamServer.address()
        upstreamPort = typeof addr === "object" && addr ? addr.port : 0
        resolve()
      })
    })

    const upstreamBase = `http://127.0.0.1:${upstreamPort}`
    const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
    // Seed $50.00 prepaid USD credits for test account
    if (creditLedger.grantCredits) {
      await Effect.runPromise(
        creditLedger.grantCredits({
          accountId: "acct_gw_test",
          grantId: "topup_init_50",
          grantType: "stripe_topup",
          amountMicros: 50_000_000,
          expiresAtMs: Date.now() + 86_400_000 * 365
        })
      )
    }

    const desktopHostHub = DesktopHostHub.makeMemory()
    const swarmXp = SwarmXpRewardsService.make(creditLedger)
    const meshService = await Effect.runPromise(
      MeshService.makeEffect({ creditLedger, desktopHostHub, swarmXp })
    )
    const kFull = await Effect.runPromise(
      meshService.createApiKey("acct_gw_test", {
        label: "full-key",
        minTier: "auto",
        scopes: ["mesh:inference", "usage:read", "account:read", "mesh:read"]
      })
    )
    fullKeySecret = kFull.secret
    fullKeyId = kFull.key.keyId

    const kWl = await Effect.runPromise(
      meshService.createApiKey("acct_gw_test", {
        label: "whitelabel-key",
        minTier: "auto",
        scopes: ["mesh:inference"],
        whiteLabel: true
      })
    )
    whiteLabelKeySecret = kWl.secret

    const kInferOnly = await Effect.runPromise(
      meshService.createApiKey("acct_gw_test", {
        label: "infer-only",
        minTier: "auto",
        scopes: ["mesh:inference"]
      })
    )
    inferenceOnlyKeySecret = kInferOnly.secret

    const kReportOnly = await Effect.runPromise(
      meshService.createApiKey("acct_gw_test", {
        label: "report-only",
        minTier: "auto",
        scopes: ["usage:read", "account:read"]
      })
    )
    reportingOnlyKeySecret = kReportOnly.secret

    const gatewayV1 = await Effect.runPromise(GatewayV1Service.make({ creditLedger }))

    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: "test-session-secret-gw",
        apiTokens: new Map(),
        defaultDevAccount: "acct_dev",
        meshApiKeyVerifier: meshService.asApiKeyVerifier()
      })
    )

    const env: Record<string, string> = {
      OA_CONFIDENTIAL_QWEN4_URL: upstreamBase,
      OA_CONFIDENTIAL_QWEN4_TOKEN: "test-tok",
      OA_TPU_US_URL: upstreamBase,
      OA_TPU_TOKEN: "test-tok"
    }

    const serviceLayer = Layer.mergeAll(
      authLayer,
      Layer.succeed(CreditLedgerService, creditLedger),
      Layer.succeed(MeshService, meshService),
      Layer.succeed(GatewayV1Service, gatewayV1)
    )

    const appLayer = Layer.mergeAll(
      makeInferenceRoutes({ env, enableFleetHealthPolling: false }),
      GatewayV1Routes,
      AgentReadyRoutes
    ).pipe(Layer.provide(serviceLayer))

    const web = HttpRouter.toWebHandler(appLayer)
    handler = web.handler
    dispose = web.dispose
  })

  afterAll(async () => {
    if (dispose) await dispose()
    await new Promise<void>((resolve) => upstreamServer.close(() => resolve()))
  })

  it("GW-02: serves public /api/v1/models, /api/public/models, and /api/v1/pricing/changes", async () => {
    const res = await handler(new Request("https://openagents.com/api/v1/models"))
    expect(res.status).toBe(200)
    const body = (await res.json()) as Record<string, unknown>
    expect(body["base_url"]).toBe("https://openagents.com/api/v1")
    expect(String(body["pricing_version"])).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(Array.isArray(body["data"])).toBe(true)
    const rows = body["data"] as Array<Record<string, unknown>>
    const maya = rows.find((m) => m["id"] === "openagents/psionic-deepseek-v41-1214-maya-confidential")
    expect(maya?.["qz_card_sha256"]).toBe("934b104f1861365d6e2d58f4d04c25c35a5c637b74d1f13b1899c4c132da87ef")
    expect(maya?.["at_level"]).toBe(4)
    const uncensored = rows.find((m) => m["id"] === "openagents/psionic-deepseek-v41-1214-uncensored")
    expect(uncensored?.["context_length"]).toBe(1_048_576)
    expect(uncensored?.["zero_data_retention"]).toBe(false)
    expect(uncensored?.["at_level"]).toBe(1)

    const zdrRes = await handler(new Request("https://openagents.com/api/public/models?zdr=true"))
    expect(zdrRes.status).toBe(200)
    const zdrBody = (await zdrRes.json()) as { data: Array<{ zero_data_retention: boolean }> }
    expect(zdrBody.data.length).toBeGreaterThan(0)
    expect(zdrBody.data.every((m) => m.zero_data_retention)).toBe(true)

    const changesRes = await handler(
      new Request("https://openagents.com/api/v1/pricing/changes?since=2026-01-01T00:00:00Z", {
        headers: { "x-api-key": reportingOnlyKeySecret }
      })
    )
    expect(changesRes.status).toBe(200)
    const changesBody = (await changesRes.json()) as { object: string; data: Array<unknown> }
    expect(changesBody.object).toBe("pricing.changes")
    expect(changesBody.data.length).toBeGreaterThan(0)
  })

  it("GW-01 + GW-02: runs real 4-plane Chat Completions, Anthropic /api/v1/messages (buffered + SSE), count_tokens, and OpenAI /api/v1/responses (buffered + SSE) with receipts and white-label stripping", async () => {
    // 1. Buffered Chat Completions via x-api-key
    const chatRes = await handler(
      new Request("https://openagents.com/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "x-api-key": fullKeySecret,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          model: "confidential/psionic-qwen4",
          zdr: true,
          ranking: "discount",
          min_discount_percent: 50,
          provider: { quantizations: ["bf16", "fp8"] },
          messages: [{ role: "user", content: "Ping" }]
        })
      })
    )
    expect(chatRes.status).toBe(200)
    expect(chatRes.headers.get("x-oa-request-id")).toMatch(/^req_/)
    expect(chatRes.headers.get("x-oa-saved-usd")).toBeTruthy()
    const chatBody = (await chatRes.json()) as Record<string, unknown>
    expect(chatBody["request_id"]).toMatch(/^req_/)
    expect((chatBody["billing"] as Record<string, unknown>)["currency"]).toBe("USD")
    expect(Number((chatBody["billing"] as Record<string, unknown>)["saved_usd"])).toBeGreaterThan(0)

    // 2. White-label key strips x-oa-* headers and billing field
    const wlRes = await handler(
      new Request("https://openagents.com/api/v1/chat/completions", {
        method: "POST",
        headers: {
          authorization: `Bearer ${whiteLabelKeySecret}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          model: "confidential/psionic-qwen4",
          messages: [{ role: "user", content: "White label ping" }]
        })
      })
    )
    expect(wlRes.status).toBe(200)
    expect(wlRes.headers.get("x-request-id")).toMatch(/^req_/)
    expect(wlRes.headers.get("x-oa-request-id")).toBeNull()
    expect(wlRes.headers.get("x-oa-saved-usd")).toBeNull()
    const wlBody = (await wlRes.json()) as Record<string, unknown>
    expect(wlBody["billing"]).toBeUndefined()
    expect(wlBody["request_id"]).toMatch(/^req_/)

    // 3. Anthropic Messages buffered + count_tokens
    const countRes = await handler(
      new Request("https://openagents.com/api/v1/messages/count_tokens", {
        method: "POST",
        headers: { "x-api-key": fullKeySecret, "content-type": "application/json" },
        body: JSON.stringify({
          model: "confidential/psionic-qwen4",
          messages: [{ role: "user", content: "Hello Claude Code" }]
        })
      })
    )
    expect(countRes.status).toBe(200)
    expect(((await countRes.json()) as { input_tokens: number }).input_tokens).toBeGreaterThan(0)

    const msgRes = await handler(
      new Request("https://openagents.com/api/v1/messages", {
        method: "POST",
        headers: { "x-api-key": fullKeySecret, "content-type": "application/json" },
        body: JSON.stringify({
          model: "confidential/psionic-qwen4",
          max_tokens: 128,
          messages: [{ role: "user", content: "Hello from Claude Code" }]
        })
      })
    )
    expect(msgRes.status).toBe(200)
    const msgJson = (await msgRes.json()) as Record<string, unknown>
    expect(msgJson["type"]).toBe("message")
    expect(
      ((msgJson["content"] as Array<Record<string, unknown>>)[0] ?? {})["text"]
    ).toBe("Connected via real 4-plane gateway")
    expect(msgJson["billing"]).toBeDefined()

    // 4. Anthropic Messages live SSE streaming
    const msgStreamRes = await handler(
      new Request("https://openagents.com/api/v1/messages", {
        method: "POST",
        headers: { "x-api-key": fullKeySecret, "content-type": "application/json" },
        body: JSON.stringify({
          model: "confidential/psionic-qwen4",
          max_tokens: 128,
          stream: true,
          messages: [{ role: "user", content: "Stream Anthropic" }]
        })
      })
    )
    expect(msgStreamRes.status).toBe(200)
    const msgSseText = await msgStreamRes.text()
    expect(msgSseText).toContain("event: message_start")
    expect(msgSseText).toContain("from live 4-plane!")
    expect(msgSseText).toContain("event: message_delta")
    expect(msgSseText).toContain("event: message_stop")

    // 4b. Anthropic Messages live SSE streaming tool_use (Claude Code ?beta=true + session header)
    const msgToolStreamRes = await handler(
      new Request("https://openagents.com/api/v1/messages?beta=true", {
        method: "POST",
        headers: {
          authorization: `Bearer ${fullKeySecret}`,
          "x-claude-code-session-id": "cc-sess-e2e-1",
          "anthropic-version": "2023-06-01",
          "content-type": "application/json"
        },
        body: JSON.stringify({
          model: "openagents/pq4a-confidential",
          max_tokens: 256,
          stream: true,
          system: [{ type: "text", text: "You are a coding assistant." }],
          tools: [
            {
              name: "Bash",
              description: "Run a shell command",
              input_schema: {
                type: "object",
                properties: { command: { type: "string" } },
                required: ["command"]
              }
            }
          ],
          messages: [
            { role: "user", content: [{ type: "text", text: "Run echo ok" }] },
            { role: "system", content: [{ type: "text", text: "# Environment\nShell: zsh" }] }
          ]
        })
      })
    )
    expect(msgToolStreamRes.status).toBe(200)
    const msgToolSseText = await msgToolStreamRes.text()
    expect(msgToolSseText).toContain("\"type\":\"thinking_delta\"")
    expect(msgToolSseText).toContain("\"type\":\"tool_use\",\"id\":\"call_gw_0\",\"name\":\"Bash\",\"input\":{}")
    expect(msgToolSseText).toContain("\"type\":\"input_json_delta\"")
    expect(msgToolSseText).toContain("\"stop_reason\":\"tool_use\"")

    // 4c. Anthropic Messages error envelope formatting
    const msgErrRes = await handler(
      new Request("https://openagents.com/api/v1/messages", {
        method: "POST",
        headers: {
          authorization: `Bearer ${fullKeySecret}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          model: "openagents/pq4a-confidential",
          max_tokens: 128,
          messages: []
        })
      })
    )
    expect(msgErrRes.status).toBe(400)
    const msgErrJson = (await msgErrRes.json()) as Record<string, unknown>
    expect(msgErrJson["type"]).toBe("error")
    expect((msgErrJson["error"] as Record<string, unknown>)["type"]).toBe("invalid_request_error")

    // 5. OpenAI Responses buffered + live SSE streaming
    const respRes = await handler(
      new Request("https://openagents.com/api/v1/responses", {
        method: "POST",
        headers: { authorization: `Bearer ${fullKeySecret}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: "confidential/psionic-qwen4",
          input: "Hello from Codex"
        })
      })
    )
    expect(respRes.status).toBe(200)
    const respJson = (await respRes.json()) as Record<string, unknown>
    expect(respJson["object"]).toBe("response")
    expect(respJson["output_text"]).toBe("Connected via real 4-plane gateway")

    const respStreamRes = await handler(
      new Request("https://openagents.com/api/v1/responses", {
        method: "POST",
        headers: { authorization: `Bearer ${fullKeySecret}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: "confidential/psionic-qwen4",
          input: "Stream Codex",
          stream: true
        })
      })
    )
    expect(respStreamRes.status).toBe(200)
    const respSseText = await respStreamRes.text()
    expect(respSseText).toContain("event: response.created")
    expect(respSseText).toContain("event: response.output_text.delta")
    expect(respSseText).toContain("event: response.completed")
  })

  it("GW-03: enforces strict API key scopes and serves /account/balance, /account/auto-recharge, and /usage/*", async () => {
    // Reporting-only key is rejected (403) on inference
    const deniedInfer = await handler(
      new Request("https://openagents.com/api/v1/chat/completions", {
        method: "POST",
        headers: { "x-api-key": reportingOnlyKeySecret, "content-type": "application/json" },
        body: JSON.stringify({ model: "psionic-qwen4", messages: [{ role: "user", content: "hi" }] })
      })
    )
    expect(deniedInfer.status).toBe(403)

    // Inference-only key is rejected (403) on balance and usage
    const deniedBal = await handler(
      new Request("https://openagents.com/api/v1/account/balance", {
        headers: { "x-api-key": inferenceOnlyKeySecret }
      })
    )
    expect(deniedBal.status).toBe(403)

    const deniedUsage = await handler(
      new Request("https://openagents.com/api/v1/usage/daily", {
        headers: { "x-api-key": inferenceOnlyKeySecret }
      })
    )
    expect(deniedUsage.status).toBe(403)

    // Reporting key reads balance, configures auto-recharge, and reads requests/daily/team-savings
    const balRes = await handler(
      new Request("https://openagents.com/api/v1/account/balance", {
        headers: { "x-api-key": reportingOnlyKeySecret }
      })
    )
    expect(balRes.status).toBe(200)
    const balJson = (await balRes.json()) as { balance_usd: number; currency: string }
    expect(balJson.currency).toBe("USD")
    expect(balJson.balance_usd).toBeGreaterThan(0)

    const arRes = await handler(
      new Request("https://openagents.com/api/v1/account/auto-recharge", {
        method: "PUT",
        headers: { "x-api-key": reportingOnlyKeySecret, "content-type": "application/json" },
        body: JSON.stringify({ enabled: true, threshold_usd: 15, recharge_amount_usd: 50 })
      })
    )
    expect(arRes.status).toBe(200)
    expect(((await arRes.json()) as { enabled: boolean; recharge_amount_usd: number }).recharge_amount_usd).toBe(50)

    const reqsRes = await handler(
      new Request("https://openagents.com/api/v1/usage/requests?limit=10", {
        headers: { "x-api-key": reportingOnlyKeySecret }
      })
    )
    expect(reqsRes.status).toBe(200)
    const reqsJson = (await reqsRes.json()) as { data: Array<Record<string, unknown>> }
    expect(reqsJson.data.length).toBeGreaterThan(0)
    expect(reqsJson.data[0]?.["billed_cost_usd"]).toBeTruthy()

    const dailyRes = await handler(
      new Request("https://openagents.com/api/v1/usage/daily", {
        headers: { "x-api-key": reportingOnlyKeySecret }
      })
    )
    expect(dailyRes.status).toBe(200)
    const dailyJson = (await dailyRes.json()) as { settled_requests: number; daily_spend: Array<unknown> }
    expect(dailyJson.settled_requests).toBeGreaterThan(0)
    expect(dailyJson.daily_spend.length).toBeGreaterThanOrEqual(29)

    const savRes = await handler(
      new Request("https://openagents.com/api/v1/usage/team-savings", {
        headers: { "x-api-key": reportingOnlyKeySecret }
      })
    )
    expect(savRes.status).toBe(200)
    const savJson = (await savRes.json()) as { saved_usd: string; dedicated_slice_recommended: boolean }
    expect(Number(savJson.saved_usd)).toBeGreaterThan(0)
    expect(typeof savJson.dedicated_slice_recommended).toBe("boolean")
  })

  it("GW-04 + GW-06: fails closed on unmet price ceiling, unsupported quantization, unconfigured Plane 4, and serves /models/supply + /mesh/seller/earnings", async () => {
    const supplyRes = await handler(
      new Request(
        "https://openagents.com/api/v1/models/supply?model=confidential/psionic-qwen4&min_discount_percent=50&zdr=true",
        { headers: { "x-api-key": fullKeySecret } }
      )
    )
    expect(supplyRes.status).toBe(200)
    const supplyJson = (await supplyRes.json()) as { candidate_count: number; zdr: boolean }
    expect(supplyJson.candidate_count).toBeGreaterThan(0)
    expect(supplyJson.zdr).toBe(true)

    // Unmeetable 99% discount ceiling fails closed with 503
    const failDisc = await handler(
      new Request("https://openagents.com/api/v1/chat/completions", {
        method: "POST",
        headers: { "x-api-key": fullKeySecret, "content-type": "application/json" },
        body: JSON.stringify({
          model: "confidential/psionic-qwen4",
          min_discount_percent: 99,
          messages: [{ role: "user", content: "too cheap" }]
        })
      })
    )
    expect(failDisc.status).toBe(503)
    expect(((await failDisc.json()) as { code: string }).code).toBe("min_discount_unavailable")

    // Unverified quantization fails closed with 400
    const failQuant = await handler(
      new Request("https://openagents.com/api/v1/chat/completions", {
        method: "POST",
        headers: { "x-api-key": fullKeySecret, "content-type": "application/json" },
        body: JSON.stringify({
          model: "confidential/psionic-qwen4",
          provider: { quantizations: ["int4"] },
          messages: [{ role: "user", content: "bad quant" }]
        })
      })
    )
    expect(failQuant.status).toBe(400)
    expect(((await failQuant.json()) as { code: string }).code).toBe("no_capable_providers_available")

    // Unconfigured Plane 4 closed model fails closed with 503 (never grey-market resold!)
    const p4Unconf = await handler(
      new Request("https://openagents.com/api/v1/chat/completions", {
        method: "POST",
        headers: { "x-api-key": fullKeySecret, "content-type": "application/json" },
        body: JSON.stringify({
          model: "anthropic/claude-sonnet-5.5",
          messages: [{ role: "user", content: "hi" }]
        })
      })
    )
    expect(p4Unconf.status).toBe(503)
    expect(((await p4Unconf.json()) as { code: string }).code).toBe("plane4_provider_unconfigured")

    // Pylon seller earnings endpoint
    const earnRes = await handler(
      new Request("https://openagents.com/api/mesh/seller/earnings", {
        headers: { "x-api-key": reportingOnlyKeySecret }
      })
    )
    expect(earnRes.status).toBe(200)
    const earnJson = (await earnRes.json()) as { payout_model: string; currency: string }
    expect(earnJson.payout_model).toBe("verified_pylon_compute")
    expect(earnJson.currency).toBe("USD")
  })

  it("GW-07: enforces per-task USD budgets (402 on closed/exceeded) and sticky A/B experiments + feedback", async () => {
    const tbCreate = await handler(
      new Request(`https://openagents.com/api/v1/keys/${fullKeyId}/task-budgets`, {
        method: "POST",
        headers: { "x-api-key": fullKeySecret, "content-type": "application/json" },
        body: JSON.stringify({ label: "PR #123 fix", cap_usd: 1.0 })
      })
    )
    expect(tbCreate.status).toBe(201)
    const tb = (await tbCreate.json()) as { id: string }

    // Turn admitted under budget
    const okTurn = await handler(
      new Request("https://openagents.com/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "x-api-key": fullKeySecret,
          "x-oa-task-budget": tb.id,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          model: "confidential/psionic-qwen4",
          messages: [{ role: "user", content: "Under budget" }]
        })
      })
    )
    expect(okTurn.status).toBe(200)

    // Close budget -> next request returns 402 task_budget_exceeded
    const closeRes = await handler(
      new Request(`https://openagents.com/api/v1/keys/${fullKeyId}/task-budgets/${tb.id}/close`, {
        method: "POST",
        headers: { "x-api-key": fullKeySecret }
      })
    )
    expect(closeRes.status).toBe(200)

    const closedTurn = await handler(
      new Request("https://openagents.com/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "x-api-key": fullKeySecret,
          "x-oa-task-budget": tb.id,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          model: "confidential/psionic-qwen4",
          messages: [{ role: "user", content: "After close" }]
        })
      })
    )
    expect(closedTurn.status).toBe(402)
    expect(((await closedTurn.json()) as { code: string }).code).toBe("task_budget_exceeded")

    // Sticky A/B experiment + feedback
    const expRes = await handler(
      new Request("https://openagents.com/api/v1/experiments", {
        method: "POST",
        headers: { "x-api-key": fullKeySecret, "content-type": "application/json" },
        body: JSON.stringify({
          slug: "qwen4-cartridge-ab",
          variants: [
            { name: "control", weight: 50, model: "confidential/psionic-qwen4" },
            { name: "terse", weight: 50, model: "confidential/psionic-qwen4", systemPromptPrefix: "Be terse." }
          ]
        })
      })
    )
    expect(expRes.status).toBe(201)
    const exp = (await expRes.json()) as { id: string }

    const expTurn = await handler(
      new Request("https://openagents.com/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "x-api-key": fullKeySecret,
          "x-oa-experiment": "qwen4-cartridge-ab",
          "x-oa-end-user": "dev_99",
          "content-type": "application/json"
        },
        body: JSON.stringify({
          model: "confidential/psionic-qwen4",
          messages: [{ role: "user", content: "Run experiment" }]
        })
      })
    )
    expect(expTurn.status).toBe(200)
    const assignedVariant = expTurn.headers.get("x-oa-experiment-variant")
    expect(["control", "terse"]).toContain(assignedVariant)
    const expTurnBody = (await expTurn.json()) as { request_id: string }

    const fbRes = await handler(
      new Request("https://openagents.com/api/v1/feedback", {
        method: "POST",
        headers: { "x-api-key": fullKeySecret, "content-type": "application/json" },
        body: JSON.stringify({
          request_id: expTurnBody.request_id,
          score: 5,
          passed: true,
          comment: "Exact patch on first try"
        })
      })
    )
    expect(fbRes.status).toBe(201)

    const expInspect = await handler(
      new Request(`https://openagents.com/api/v1/experiments/${exp.id}`, {
        headers: { "x-api-key": fullKeySecret }
      })
    )
    expect(expInspect.status).toBe(200)
    const expStats = (await expInspect.json()) as {
      variants: Array<{ name: string; feedback_count: number; deterministic_pass_rate_pct: number | null }>
    }
    const winning = expStats.variants.find((v) => v.name === assignedVariant)
    expect(winning?.feedback_count).toBe(1)
    expect(winning?.deterministic_pass_rate_pct).toBe(100)
  })

  it("GW-05: serves /llms-full.txt, /docs/integrations/*.md, and /api/v1/openapi.json pointing to https://openagents.com/api/v1", async () => {
    const llmsFull = await handler(new Request("https://openagents.com/llms-full.txt"))
    expect(llmsFull.status).toBe(200)
    const llmsText = await llmsFull.text()
    expect(llmsText).toContain("https://openagents.com/api/v1")
    expect(llmsText).not.toContain("api.openagents.com")

    const ccGuide = await handler(
      new Request("https://openagents.com/docs/integrations/claude-code.md")
    )
    expect(ccGuide.status).toBe(200)
    const ccText = await ccGuide.text()
    expect(ccText).toContain("ANTHROPIC_BASE_URL=\"https://openagents.com/api/v1\"")

    const specRes = await handler(new Request("https://openagents.com/api/v1/openapi.json"))
    expect(specRes.status).toBe(200)
    const spec = (await specRes.json()) as { openapi: string; servers: Array<{ url: string }> }
    expect(spec.openapi).toBe("3.1.0")
    expect(spec.servers[0]?.url).toBe("https://openagents.com/api/v1")
  })

  it("GW-06: persists usage receipts, auto-recharge, task budgets, experiments, feedback, and Pylon seller earnings across cold restart via ConvexAdminClient", async () => {
    // Shared Convex-shaped backing store simulating persistent Convex tables across two fresh GatewayV1Service instances
    const receipts: Array<Record<string, unknown>> = []
    const autoRecharge = new Map<string, Record<string, unknown>>()
    const taskBudgets = new Map<string, Record<string, unknown>>()
    const experiments = new Map<string, Record<string, unknown>>()
    const feedback: Array<Record<string, unknown>> = []
    const sellerEarnings: Array<Record<string, unknown>> = []

    const fakeConvex: ConvexAdminClientApi = {
      url: "https://convex.test",
      query: <T>(path: string, args: Record<string, unknown> = {}) =>
        Effect.sync(() => {
          switch (path) {
            case "gateway:listUsageReceiptsByAccountInternal":
              return receipts.filter((r) => r["accountId"] === args["accountId"]) as unknown as T
            case "gateway:getAutoRechargeInternal":
              return (autoRecharge.get(String(args["accountId"])) ?? null) as unknown as T
            case "gateway:listTaskBudgetsInternal":
              return Array.from(taskBudgets.values()).filter(
                (b) =>
                  b["accountId"] === args["accountId"] &&
                  (args["keyId"] === undefined || b["keyId"] === args["keyId"])
              ) as unknown as T
            case "gateway:getTaskBudgetInternal":
              return (taskBudgets.get(String(args["budgetId"])) ?? null) as unknown as T
            case "gateway:listExperimentsInternal":
              return Array.from(experiments.values()).filter(
                (e) => e["accountId"] === args["accountId"]
              ) as unknown as T
            case "gateway:getExperimentInternal": {
              const idOrSlug = String(args["experimentIdOrSlug"])
              const byId = experiments.get(idOrSlug)
              if (byId && byId["accountId"] === args["accountId"]) return byId as unknown as T
              const bySlug = Array.from(experiments.values()).find(
                (e) => e["accountId"] === args["accountId"] && e["slug"] === idOrSlug
              )
              return (bySlug ?? null) as unknown as T
            }
            case "gateway:listFeedbackByAccountInternal":
              return feedback.filter((f) => f["accountId"] === args["accountId"]) as unknown as T
            case "gateway:listSellerEarningsInternal":
              return sellerEarnings.filter(
                (e) => e["sellerAccountId"] === args["sellerAccountId"]
              ) as unknown as T
            default:
              throw new Error(`Unexpected Convex query: ${path}`)
          }
        }),
      mutation: <T>(path: string, args: Record<string, unknown> = {}) =>
        Effect.sync(() => {
          switch (path) {
            case "gateway:recordUsageReceiptInternal": {
              receipts.unshift({ ...args })
              if (
                args["status"] === "settled" &&
                args["plane"] === 3 &&
                typeof args["sellerAccountId"] === "string" &&
                args["sellerAccountId"].length > 0 &&
                Number(args["billedCostUsdMicros"]) > 0
              ) {
                sellerEarnings.unshift({
                  earningId: String(args["earningId"] ?? `earn_${args["requestId"]}`),
                  sellerAccountId: args["sellerAccountId"],
                  requestId: args["requestId"],
                  model: args["model"],
                  modelMerkleRoot: args["modelMerkleRoot"],
                  tokensServed: Number(args["promptTokens"]) + Number(args["completionTokens"]),
                  earnedUsdMicros: Math.floor((Number(args["billedCostUsdMicros"]) * 80) / 100),
                  settledAtMs: args["completedAtMs"]
                })
              }
              return { ok: true } as unknown as T
            }
            case "gateway:upsertAutoRechargeInternal": {
              autoRecharge.set(String(args["accountId"]), { ...args })
              return { ...args } as unknown as T
            }
            case "gateway:createTaskBudgetInternal": {
              const doc = {
                ...args,
                spentUsdMicros: 0,
                reservedUsdMicros: 0,
                status: "open",
                updatedAtMs: args["createdAtMs"],
                closedAtMs: null
              }
              taskBudgets.set(String(args["budgetId"]), doc)
              return doc as unknown as T
            }
            case "gateway:holdTaskBudgetInternal": {
              const doc = taskBudgets.get(String(args["budgetId"]))
              if (!doc || doc["accountId"] !== args["accountId"]) {
                return { ok: false, code: "task_budget_not_found", holdMicros: 0 } as unknown as T
              }
              const est = Number(args["estMicros"])
              if (
                doc["status"] === "closed" ||
                Number(doc["spentUsdMicros"]) + Number(doc["reservedUsdMicros"]) + est >
                  Number(doc["capUsdMicros"])
              ) {
                return { ok: false, code: "task_budget_exceeded", holdMicros: 0 } as unknown as T
              }
              doc["reservedUsdMicros"] = Number(doc["reservedUsdMicros"]) + est
              return { ok: true, holdMicros: est } as unknown as T
            }
            case "gateway:settleTaskBudgetInternal": {
              const doc = taskBudgets.get(String(args["budgetId"]))
              if (doc && doc["accountId"] === args["accountId"]) {
                doc["spentUsdMicros"] = Number(doc["spentUsdMicros"]) + Number(args["actualMicros"])
                doc["reservedUsdMicros"] = Math.max(
                  0,
                  Number(doc["reservedUsdMicros"]) - Number(args["holdMicros"])
                )
              }
              return { ok: true } as unknown as T
            }
            case "gateway:createExperimentInternal": {
              const doc = {
                ...args,
                status: "running",
                createdAtMs: args["nowMs"],
                updatedAtMs: args["nowMs"]
              }
              experiments.set(String(args["experimentId"]), doc)
              return doc as unknown as T
            }
            case "gateway:recordFeedbackInternal": {
              const matched = receipts.find(
                (r) => r["accountId"] === args["accountId"] && r["requestId"] === args["requestId"]
              )
              const doc = {
                ...args,
                experimentSlug: matched?.["experimentSlug"] ?? null,
                experimentVariant: matched?.["experimentVariant"] ?? null
              }
              feedback.unshift(doc)
              return doc as unknown as T
            }
            default:
              throw new Error(`Unexpected Convex mutation: ${path}`)
          }
        }),
      action: () => Effect.die("unused"),
      watchDesktopExec: () => Effect.succeed(null)
    }

    // Instance 1 writes state before cold restart
    const gw1 = await Effect.runPromise(GatewayV1Service.make({ convexAdmin: fakeConvex }))
    await Effect.runPromise(
      gw1.updateAutoRecharge("acct_persist", {
        enabled: true,
        thresholdUsd: 12,
        rechargeAmountUsd: 40
      })
    )
    const budget = (await Effect.runPromise(
      gw1.createTaskBudget({
        accountId: "acct_persist",
        keyId: "key_1",
        label: "CI Nightly",
        capUsd: 2.0
      })
    )) as { id: string }
    const hold = await Effect.runPromise(
      gw1.holdTaskBudget({ accountId: "acct_persist", budgetId: budget.id, estMicros: 500_000 })
    )
    await Effect.runPromise(
      gw1.settleTaskBudgetHold({
        accountId: "acct_persist",
        budgetId: budget.id,
        holdMicros: hold.holdMicros,
        actualMicros: 250_000
      })
    )
    const exp = (await Effect.runPromise(
      gw1.createExperiment({
        accountId: "acct_persist",
        slug: "cold-restart-exp",
        name: "Cold Restart Exp",
        variants: [
          { name: "a", model: "psionic-qwen4", weight: 50 },
          { name: "b", model: "inkling-2-mini", weight: 50 }
        ]
      })
    )) as { id: string }
    await Effect.runPromise(
      gw1.recordUsageReceipt({
        requestId: "req_persist_1",
        accountId: "acct_persist",
        model: "psionic-qwen4",
        endpoint: "/api/v1/chat/completions",
        status: "settled",
        promptTokens: 1000,
        completionTokens: 500,
        cacheReadInputTokens: 200,
        cacheWriteInputTokens: 0,
        cacheReported: true,
        billedCostUsdMicros: 1_000_000,
        listCostUsdMicros: 2_000_000,
        savedUsdMicros: 1_000_000,
        plane: 3,
        atLevel: 4,
        modelMerkleRoot: "merkle_test_1",
        totalLatencyMs: 320,
        timeToFirstTokenMs: 90,
        routingOverheadMs: 12,
        experimentSlug: "cold-restart-exp",
        experimentVariant: "a",
        taskBudgetId: budget.id,
        sellerAccountId: "acct_seller_pylon",
        createdAtMs: 1_700_000_000_000,
        completedAtMs: 1_700_000_000_320
      })
    )
    await Effect.runPromise(
      gw1.recordFeedback({
        accountId: "acct_persist",
        requestId: "req_persist_1",
        score: 5,
        passed: true,
        comment: "Persisted across restart"
      })
    )

    // Cold restart: brand-new GatewayV1Service instance with zero shared RAM
    const gw2 = await Effect.runPromise(GatewayV1Service.make({ convexAdmin: fakeConvex }))
    const arAfter = (await Effect.runPromise(gw2.getAutoRecharge("acct_persist"))) as {
      enabled: boolean
      threshold_usd: number
      recharge_amount_usd: number
    }
    expect(arAfter.enabled).toBe(true)
    expect(arAfter.threshold_usd).toBe(12)
    expect(arAfter.recharge_amount_usd).toBe(40)

    const budgetAfter = (await Effect.runPromise(
      gw2.getTaskBudget({ accountId: "acct_persist", keyId: "self", budgetId: budget.id })
    )) as { spent_usd: string; reserved_usd: string }
    expect(budgetAfter.spent_usd).toBe("0.250000")
    expect(budgetAfter.reserved_usd).toBe("0.000000")

    const reqsAfter = (await Effect.runPromise(
      gw2.listUsageRequests({ accountId: "acct_persist" })
    )) as { data: Array<{ request_id: string }> }
    expect(reqsAfter.data.map((r) => r.request_id)).toEqual(["req_persist_1"])

    const expAfter = (await Effect.runPromise(
      gw2.getExperiment("acct_persist", exp.id)
    )) as {
      variants: Array<{ name: string; requests: number; feedback_count: number; avg_score: number | null }>
    }
    const varA = expAfter.variants.find((v) => v.name === "a")
    expect(varA?.requests).toBe(1)
    expect(varA?.feedback_count).toBe(1)
    expect(varA?.avg_score).toBe(5)

    const sellerAfter = (await Effect.runPromise(
      gw2.getSellerEarnings("acct_seller_pylon")
    )) as { total_requests: number; total_earned_usd: string }
    expect(sellerAfter.total_requests).toBe(1)
    expect(sellerAfter.total_earned_usd).toBe("0.800000")
  })
})
