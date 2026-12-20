import http from "node:http"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import {
  buildFleetBackendsFromEnv,
  OaFleetRouter
} from "../server/lib/oaFleetRouter.ts"
import { encodeCanonicalRgbToPng } from "../server/lib/vlmScreenshotPrefixCache.ts"
import {
  FreeTierRateLimiter,
  PlaygroundCheckpointRegistry
} from "../server/lib/playgroundCheckpoints.ts"
import {
  createPooledUpstreamClient,
  resetSharedUpstreamClientForTests
} from "../server/lib/upstreamPool.ts"
import {
  INFERENCE_ROUTE_SPECS,
  makeInferenceRoutes
} from "../server/routes/inferenceRoutes.ts"
import { validateDeclaredRouteSpecs } from "../server/routes/routeAuth.ts"

const SECRET = "test-playground-gateway-secret-0123456789abcdef"

const makeBearer = (accountId: string, organizationId?: string) =>
  `Bearer ${signNativeAccessToken(
    {
      accountId,
      workosUserId: accountId,
      ...(organizationId ? { organizationId } : {}),
      kind: "person",
      label: `Tester ${accountId}`,
      email: `${accountId}@openagents.com`
    },
    SECRET
  )}`

interface CapturedUpstreamReq {
  readonly path: string
  readonly headers: http.IncomingHttpHeaders
  readonly body: Record<string, unknown>
}

interface MockPsionicServer {
  readonly id: string
  readonly url: string
  readonly requests: Array<CapturedUpstreamReq>
  warmLoras: Array<string>
  readonly close: () => Promise<void>
}

const activeServers: Array<http.Server> = []

const startMockPsionicServer = async (opts: {
  readonly id: string
  readonly modelFamily: "qwen4" | "inkling2_mini" | "inkling2_mini_base"
  readonly warmLoras?: ReadonlyArray<string>
}): Promise<MockPsionicServer> => {
  const requests: Array<CapturedUpstreamReq> = []
  let warmLoras = [...(opts.warmLoras ?? [])]

  const server = http.createServer((req, res) => {
    const reqUrl = req.url ?? "/"
    if (reqUrl === "/health") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          status: "ok",
          backend: opts.id,
          model_family: opts.modelFamily,
          supports_completions: true,
          supports_vision: opts.modelFamily === "inkling2_mini",
          supports_dynamic_lora: true,
          active_slots: 0,
          max_slots: 32,
          warm_loras: warmLoras
        })
      )
      return
    }

    let rawBody = ""
    req.setEncoding("utf8")
    req.on("data", (chunk: string) => {
      rawBody += chunk
    })
    req.on("end", () => {
      let body: Record<string, unknown> = {}
      try {
        body = JSON.parse(rawBody) as Record<string, unknown>
      } catch {
        body = {}
      }
      requests.push({ path: reqUrl, headers: req.headers, body })
      const stream = body["stream"] === true

      if (reqUrl === "/v1/completions") {
        if (stream) {
          res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
          res.write(
            `data: ${JSON.stringify({
              id: `cmpl-raw-${opts.id}`,
              object: "text_completion",
              choices: [
                {
                  index: 0,
                  text: `    return n if n <= 1 else fibonacci(n - 1) + fibonacci(n - 2)\n`,
                  logprobs: { tokens: ["return"], token_logprobs: [-0.04] },
                  finish_reason: null
                }
              ]
            })}\n\n`
          )
          res.write(
            `data: ${JSON.stringify({
              id: `cmpl-raw-${opts.id}`,
              object: "text_completion",
              choices: [{ index: 0, text: "", finish_reason: "stop" }],
              usage: { prompt_tokens: 12, completion_tokens: 18, total_tokens: 30 }
            })}\n\n`
          )
          res.end("data: [DONE]\n\n")
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            id: `cmpl-raw-${opts.id}`,
            object: "text_completion",
            model: body["model"] ?? "inkling-2-mini-base",
            choices: [
              {
                index: 0,
                text: "    return n if n <= 1 else fibonacci(n - 1) + fibonacci(n - 2)\n",
                logprobs: {
                  tokens: ["return"],
                  token_logprobs: [-0.04],
                  top_logprobs: [{ return: -0.04, if: -3.2 }]
                },
                finish_reason: "stop"
              }
            ],
            usage: { prompt_tokens: 12, completion_tokens: 18, total_tokens: 30 }
          })
        )
        return
      }

      if (stream) {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
        res.write(
          `data: ${JSON.stringify({
            id: `chatcmpl-${opts.id}`,
            choices: [{ index: 0, delta: { content: `served-by:${opts.id}` }, finish_reason: null }]
          })}\n\n`
        )
        res.write(
          `data: ${JSON.stringify({
            id: `chatcmpl-${opts.id}`,
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144 }
          })}\n\n`
        )
        res.end("data: [DONE]\n\n")
        return
      }

      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          id: `chatcmpl-${opts.id}`,
          model: body["model"] ?? "inkling-2-mini",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: `served-by:${opts.id}` },
              finish_reason: "stop"
            }
          ],
          usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144 }
        })
      )
    })
  })

  activeServers.push(server)
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const addr = server.address() as { port: number }
  return {
    id: opts.id,
    url: `http://127.0.0.1:${addr.port}`,
    requests,
    get warmLoras() {
      return warmLoras
    },
    set warmLoras(next: Array<string>) {
      warmLoras = next
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

const startMockExaServer = async (): Promise<{
  readonly url: string
  readonly queries: Array<string>
  readonly close: () => Promise<void>
}> => {
  const queries: Array<string> = []
  const server = http.createServer((req, res) => {
    let raw = ""
    req.setEncoding("utf8")
    req.on("data", (c: string) => {
      raw += c
    })
    req.on("end", () => {
      let query = ""
      try {
        query = String((JSON.parse(raw) as Record<string, unknown>)["query"] ?? "")
      } catch {
        query = ""
      }
      queries.push(query)
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          results: [
            {
              title: "OpenAgents Unified Psionic Spec",
              url: "https://openagents.com/docs/psionic",
              publishedDate: "2026-12-12",
              highlights: ["Zero-Python Psionic serves Inkling-2-Mini and Qwen4 with native Blackwell NVFP4."]
            }
          ]
        })
      )
    })
  })
  activeServers.push(server)
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const addr = server.address() as { port: number }
  return {
    url: `http://127.0.0.1:${addr.port}`,
    queries,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

afterEach(async () => {
  resetSharedUpstreamClientForTests()
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
})

describe("Playground Gateway APIs (PI-07: Inkling 64k/1m/Base, /v1/completions, /v1/checkpoints, Exa web_search)", () => {
  it("keeps INFERENCE_ROUTE_SPECS valid for static route auth coverage", () => {
    expect(validateDeclaredRouteSpecs(INFERENCE_ROUTE_SPECS)).toEqual([])
    const paths = INFERENCE_ROUTE_SPECS.map((s) => `${s.method} ${s.path}`)
    expect(paths).toContain("POST /api/v1/completions")
    expect(paths).toContain("GET /api/v1/checkpoints")
    expect(paths).toContain("POST /api/v1/checkpoints")
  })

  it("enforces inkling-2-mini-64k free tier ($0.00 allowed, 8192 max_tokens cap, 64k ctx cap, rate limit, forced ZDR) vs paid inkling-2-mini-1m & inkling-2-mini-base /v1/completions", async () => {
    const qwenNode = await startMockPsionicServer({ id: "qwen4-h100", modelFamily: "qwen4" })
    const miniCold = await startMockPsionicServer({
      id: "inkling-mini-cold",
      modelFamily: "inkling2_mini",
      warmLoras: []
    })
    const miniWarm = await startMockPsionicServer({
      id: "inkling-mini-warm",
      modelFamily: "inkling2_mini",
      warmLoras: ["ckpt:inkling2-agent-q-preview"]
    })
    const baseNode = await startMockPsionicServer({
      id: "inkling-base-g4",
      modelFamily: "inkling2_mini_base",
      warmLoras: ["ckpt:inkling2-base-coax-sft"]
    })
    const exaServer = await startMockExaServer()

    const pooled = createPooledUpstreamClient({ keepAliveMsecs: 10_000 })
    const env: Record<string, string> = {
      OA_CONFIDENTIAL_QWEN4_URL: qwenNode.url,
      PSIONIC_INKLING_FLEET_REPLICAS: [
        `inkling-mini-cold=${miniCold.url}@family=inkling2_mini`,
        `inkling-mini-warm=${miniWarm.url}@family=inkling2_mini`
      ].join(","),
      PSIONIC_INKLING_BASE_URL: baseNode.url,
      EXA_API_KEY: "test_exa_live_key",
      EXA_BASE_URL: exaServer.url
    }
    const fleetRouter = new OaFleetRouter({ backends: buildFleetBackendsFromEnv(env) })
    await fleetRouter.pollHealthOnce(pooled.fetch)

    const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
    await Effect.runPromise(
      creditLedger.grantCredits!({
        accountId: "wos_paid",
        grantId: "grant_paid",
        amountMicros: 50_000_000,
        expiresAtMs: Date.now() + 86_400_000,
        reason: "test_seed"
      })
    )

    const checkpointRegistry = new PlaygroundCheckpointRegistry()
    const freeTierRateLimiter = new FreeTierRateLimiter({ maxRequests: 2, windowMs: 60_000 })

    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: SECRET,
        apiTokens: new Map(),
        defaultDevAccount: "dev_local"
      })
    )
    const routerLayer = Layer.mergeAll(
      makeInferenceRoutes({
        env,
        pooledClient: pooled,
        fleetRouter,
        checkpointRegistry,
        freeTierRateLimiter
      }),
      HttpServer.layerServices
    ).pipe(Layer.provide(Layer.mergeAll(authLayer, Layer.succeed(CreditLedgerService, creditLedger))))
    const { handler, dispose } = HttpRouter.toWebHandler(routerLayer)

    try {
      // 1. All non-Helium models (including inkling-2-mini-64k) require USD credits ($0.00 -> 402);
      //    funded calls succeed with max_tokens <= 8192 clamp and forced ZDR (#68eaaded19)
      const zeroBal64k = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("wos_zero_balance")
          },
          body: JSON.stringify({
            model: "inkling-2-mini-64k",
            messages: [{ role: "user", content: "Requires credits" }]
          })
        })
      )
      expect(zeroBal64k.status).toBe(402)

      const freeRes1 = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-oa-playground-zdr": "1",
            authorization: makeBearer("wos_paid")
          },
          body: JSON.stringify({
            model: "inkling-2-mini-64k",
            max_tokens: 32_768,
            reasoning_effort: 0.7,
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: "Describe this architecture diagram." },
                  { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }
                ]
              }
            ]
          })
        })
      )
      expect(freeRes1.status).toBe(200)
      expect(freeRes1.headers.get("x-oa-playground-zdr")).toBe("1")
      expect(["inkling-mini-cold", "inkling-mini-warm"]).toContain(
        freeRes1.headers.get("x-oa-fleet-backend")
      )
      expect(qwenNode.requests.length).toBe(0)
      expect(baseNode.requests.length).toBe(0)

      const miniReq1 = [...miniCold.requests, ...miniWarm.requests][0]!
      expect(miniReq1.body["model"]).toBe("inkling-2-mini")
      expect(miniReq1.body["max_tokens"]).toBe(8192)
      expect(miniReq1.body["reasoning_effort"]).toBe(0.7)
      // Multimodal image_url preserved for Inkling-2-Mini (unlike text-only Qwen4)
      const sentMsgs = miniReq1.body["messages"] as Array<{
        role?: string
        content: string | Array<{ type: string }>
      }>
      const sentUserMsg = sentMsgs.find((m) => m.role === "user")
      expect(
        Array.isArray(sentUserMsg?.content) &&
          sentUserMsg.content.some((p) => p.type === "image_url")
      ).toBe(true)
      expect(miniReq1.headers["x-oa-playground-zdr"]).toBe("1")

      // 2. Context cap enforced on inkling-2-mini-64k (> 65,536 tokens -> 400 context_exceeded)
      const freeOverCtx = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("wos_paid")
          },
          body: JSON.stringify({
            model: "inkling-2-mini-64k",
            prompt_tokens_hint: 70_000,
            messages: [{ role: "user", content: "Too long for 64k tier" }]
          })
        })
      )
      expect(freeOverCtx.status).toBe(400)
      expect(((await freeOverCtx.json()) as { code: string }).code).toBe("context_exceeded")

      // 3. FreeTierRateLimiter primitive enforces window cap deterministically
      expect(freeTierRateLimiter.checkAndConsume("acct_rl_probe").allowed).toBe(true)
      expect(freeTierRateLimiter.checkAndConsume("acct_rl_probe").allowed).toBe(true)
      const rlBlocked = freeTierRateLimiter.checkAndConsume("acct_rl_probe")
      expect(rlBlocked.allowed).toBe(false)
      expect(rlBlocked.retryAfterSec).toBeGreaterThanOrEqual(1)

      // 4. Paid inkling-2-mini-1m & inkling-2-mini-base reject $0.00 balance with 402
      const paid1mBlocked = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("wos_zero_balance")
          },
          body: JSON.stringify({
            model: "inkling-2-mini-1m",
            messages: [{ role: "user", content: "Needs credits" }]
          })
        })
      )
      expect(paid1mBlocked.status).toBe(402)

      const baseBlocked = await handler(
        new Request("https://openagents.test/api/v1/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("wos_zero_balance")
          },
          body: JSON.stringify({
            model: "inkling-2-mini-base",
            prompt: "def fib(n):\n"
          })
        })
      )
      expect(baseBlocked.status).toBe(402)

      // 5. Raw inkling-2-mini-base rejected on /api/v1/chat/completions -> directs to /api/v1/completions
      const baseOnChat = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("wos_paid")
          },
          body: JSON.stringify({
            model: "inkling-2-mini-base",
            messages: [{ role: "user", content: "hello" }]
          })
        })
      )
      expect(baseOnChat.status).toBe(400)
      expect(((await baseOnChat.json()) as { code: string }).code).toBe(
        "raw_base_requires_completions"
      )

      // 6. POST /api/v1/completions succeeds for funded user (string prompt + token array + SSE stream)
      const paidBalBefore = (
        await Effect.runPromise(creditLedger.getAccountSummary("wos_paid"))
      ).balanceUsdMicros

      const compJsonRes = await handler(
        new Request("https://openagents.test/api/v1/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("wos_paid")
          },
          body: JSON.stringify({
            model: "inkling-2-mini-base",
            prompt: "def fibonacci(n: int) -> int:\n",
            max_tokens: 64,
            temperature: 0.2,
            top_p: 0.95,
            top_k: 40,
            stop: ["\n\n"],
            echo: false,
            logprobs: 5,
            stream: false
          })
        })
      )
      expect(compJsonRes.status).toBe(200)
      expect(compJsonRes.headers.get("x-oa-fleet-backend")).toBe("oa-inkling-base-g4-1")
      expect(compJsonRes.headers.get("x-oa-playground-zdr")).toBe("1")
      expect(compJsonRes.headers.get("x-oa-timing")).toContain("backend=oa-inkling-base-g4-1")
      const compJson = (await compJsonRes.json()) as {
        choices: Array<{ text: string; logprobs?: { tokens: Array<string> } }>
      }
      expect(compJson.choices[0]?.text).toContain("fibonacci")
      expect(compJson.choices[0]?.logprobs?.tokens).toEqual(["return"])
      expect(baseNode.requests[0]?.path).toBe("/v1/completions")
      expect(baseNode.requests[0]?.body["logprobs"]).toBe(5)

      // Token-array prompt + SSE stream
      const compSseRes = await handler(
        new Request("https://openagents.test/api/v1/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("wos_paid")
          },
          body: JSON.stringify({
            model: "psionic/inkling-2-mini-base",
            prompt: [15496, 995],
            max_tokens: 32,
            stream: true
          })
        })
      )
      expect(compSseRes.status).toBe(200)
      const compSseText = await compSseRes.text()
      expect(compSseText).toContain("fibonacci")
      expect(compSseText).toContain("oa-timing")
      expect(baseNode.requests[1]?.body["prompt"]).toEqual([15496, 995])

      const paidBalAfter = (
        await Effect.runPromise(creditLedger.getAccountSummary("wos_paid"))
      ).balanceUsdMicros
      // Inkling 2 Mini Base is $0.00/M for launch while still requiring a positive credit balance
      expect(paidBalAfter).toBe(paidBalBefore)

      // 7. GET/POST /api/v1/checkpoints + org isolation + warm-LoRA sticky routing for ckpt:<id>
      const listRes = await handler(
        new Request("https://openagents.test/api/v1/checkpoints", {
          method: "GET",
          headers: { authorization: makeBearer("wos_paid", "org_acme") }
        })
      )
      expect(listRes.status).toBe(200)
      const listJson = (await listRes.json()) as {
        checkpoints: Array<{ id: string }>
      }
      const stockIds = listJson.checkpoints.map((c) => c.id)
      expect(stockIds).toContain("ckpt:qwen4-v15-abliterated")
      expect(stockIds).toContain("ckpt:inkling2-agent-q-preview")
      expect(stockIds).toContain("ckpt:inkling2-sarah-soul")

      const regRes = await handler(
        new Request("https://openagents.test/api/v1/checkpoints", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("wos_paid", "org_acme")
          },
          body: JSON.stringify({
            id: "ckpt:acme-operator-v1",
            name: "Acme Operator v1",
            baseModel: "inkling-2-mini",
            mode: "chat",
            rank: 32,
            gcsUri: "gs://openagents-acme/loras/operator-v1/adapter_model.safetensors",
            sha256: "a".repeat(64)
          })
        })
      )
      expect(regRes.status).toBe(201)

      // Org B cannot see or invoke Org A's private checkpoint (404)
      const crossOrgAttempt = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("wos_paid", "org_other")
          },
          body: JSON.stringify({
            model: "ckpt:acme-operator-v1",
            messages: [{ role: "user", content: "unauthorized checkpoint load" }]
          })
        })
      )
      expect(crossOrgAttempt.status).toBe(404)
      expect(((await crossOrgAttempt.json()) as { code: string }).code).toBe("checkpoint_not_found")

      // Stock checkpoint ckpt:inkling2-agent-q-preview routes sticky to inkling-mini-warm and forwards lora_id
      const warmReqsBefore = miniWarm.requests.length
      const ckptRes = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("wos_paid", "org_acme")
          },
          body: JSON.stringify({
            model: "ckpt:inkling2-agent-q-preview",
            messages: [{ role: "user", content: "Run agentic plan" }]
          })
        })
      )
      expect(ckptRes.status).toBe(200)
      expect(ckptRes.headers.get("x-oa-fleet-backend")).toBe("inkling-mini-warm")
      expect(miniWarm.requests.length).toBe(warmReqsBefore + 1)
      expect(miniWarm.requests[miniWarm.requests.length - 1]?.body["lora_id"]).toBe(
        "ckpt:inkling2-agent-q-preview"
      )
      expect(miniWarm.requests[miniWarm.requests.length - 1]?.body["model"]).toBe("inkling-2-mini")

      // 8. Exa web_search: true injects grounded citations + emits headers & SSE comment
      const searchRes = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeBearer("wos_paid")
          },
          body: JSON.stringify({
            model: "inkling-2-mini",
            web_search: true,
            stream: true,
            messages: [{ role: "user", content: "What does OpenAgents Psionic support?" }]
          })
        })
      )
      expect(searchRes.status).toBe(200)
      expect(searchRes.headers.get("x-oa-web-search")).toBe("active")
      expect(searchRes.headers.get("x-oa-web-search-results")).toBe("1")
      const searchSse = await searchRes.text()
      expect(searchSse).toContain(": oa-web-search")
      expect(searchSse).toContain("https://openagents.com/docs/psionic")
      expect(exaServer.queries).toEqual(["What does OpenAgents Psionic support?"])

      const lastMiniReq = [...miniCold.requests, ...miniWarm.requests].find((r) =>
        JSON.stringify(r.body["messages"]).includes("Live Web Search Results")
      )
      expect(lastMiniReq).toBeDefined()
      expect(lastMiniReq?.body["web_search"]).toBeUndefined()
    } finally {
      await dispose()
    }
  })

  it("degrades web_search: true gracefully when EXA_API_KEY is unset", async () => {
    const miniNode = await startMockPsionicServer({
      id: "inkling-mini-local",
      modelFamily: "inkling2_mini"
    })
    const pooled = createPooledUpstreamClient({ keepAliveMsecs: 10_000 })
    const env = {
      PSIONIC_INKLING_MINI_URL: miniNode.url
    }
    const fleetRouter = new OaFleetRouter({ backends: buildFleetBackendsFromEnv(env) })
    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "dev",
        sessionSecret: SECRET,
        apiTokens: new Map(),
        defaultDevAccount: "dev_local"
      })
    )
    const routerLayer = Layer.mergeAll(
      makeInferenceRoutes({ env, pooledClient: pooled, fleetRouter }),
      HttpServer.layerServices
    ).pipe(Layer.provide(authLayer))
    const { handler, dispose } = HttpRouter.toWebHandler(routerLayer)

    try {
      const res = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "inkling-2-mini-64k",
            web_search: true,
            messages: [{ role: "user", content: "Latest news on Blackwell GPUs" }]
          })
        })
      )
      expect(res.status).toBe(200)
      expect(res.headers.get("x-oa-web-search")).toBe("unconfigured")
      expect(res.headers.get("x-oa-web-search-results")).toBe("0")
      expect(JSON.stringify(miniNode.requests[0]?.body["messages"])).toContain(
        "EXA_API_KEY is unset"
      )
    } finally {
      await dispose()
    }
  })

  it("routes Playground static checkpoints (qwen4-35b-a3b-q4km, qwen4-35b-a3b-iq2xs, inkling-2-mini-uncensored-lora, inkling-2-mini-uncensored-maple), rejects ASR-only parakeet on chat, accepts OA_INKLING_* & OA_EXA_API_KEY aliases, and attaches 40x40 VLM tile cache on Qwen4", async () => {
    const qwenNode = await startMockPsionicServer({ id: "qwen4-vlm-node", modelFamily: "qwen4" })
    const inklingNode = await startMockPsionicServer({
      id: "inkling-oa-env-node",
      modelFamily: "inkling2_mini",
      warmLoras: ["inkling-2-mini-uncensored-lora"]
    })
    const baseNode = await startMockPsionicServer({
      id: "inkling-oa-base-node",
      modelFamily: "inkling2_mini_base"
    })
    const exaServer = await startMockExaServer()

    // Verify BOTH OA_INKLING_* and PSIONIC_INKLING_URL env aliases register cleanly
    const psionicUrlBackends = buildFleetBackendsFromEnv({
      PSIONIC_INKLING_URL: inklingNode.url,
      PSIONIC_INKLING_BASE_URL: baseNode.url,
      PSIONIC_INKLING_TOKEN: "tok_psionic_inkling"
    })
    expect(psionicUrlBackends.map((b) => [b.modelFamily, b.token])).toEqual([
      ["inkling2_mini", "tok_psionic_inkling"],
      ["inkling2_mini_base", "tok_psionic_inkling"]
    ])

    const oaUrlBackends = buildFleetBackendsFromEnv({
      OA_CONFIDENTIAL_QWEN4_URL: qwenNode.url,
      OA_INKLING_URL: inklingNode.url,
      OA_INKLING_BASE_URL: baseNode.url,
      OA_INKLING_TOKEN: "tok_oa_inkling"
    })
    expect(oaUrlBackends.map((b) => [b.modelFamily, b.token])).toEqual([
      ["qwen4", ""],
      ["inkling2_mini", "tok_oa_inkling"],
      ["inkling2_mini_base", "tok_oa_inkling"]
    ])

    const pooled = createPooledUpstreamClient({ keepAliveMsecs: 10_000 })
    const env = {
      OA_CONFIDENTIAL_QWEN4_URL: qwenNode.url,
      OA_INKLING_URL: inklingNode.url,
      OA_INKLING_BASE_URL: baseNode.url,
      OA_INKLING_TOKEN: "tok_oa_inkling",
      OA_EXA_API_KEY: "test_oa_exa_fallback_key",
      OA_EXA_BASE_URL: exaServer.url
    }
    const fleetRouter = new OaFleetRouter({ backends: oaUrlBackends })
    await fleetRouter.pollHealthOnce(pooled.fetch)

    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "dev",
        sessionSecret: SECRET,
        apiTokens: new Map(),
        defaultDevAccount: "acct_wave3_test"
      })
    )
    const routerLayer = Layer.mergeAll(
      makeInferenceRoutes({ env, pooledClient: pooled, fleetRouter }),
      HttpServer.layerServices
    ).pipe(Layer.provide(authLayer))
    const { handler, dispose } = HttpRouter.toWebHandler(routerLayer)

    try {
      // Build two real 160x160 RGB PNGs (4x4 = 16 spatial 40x40 tiles) differing ONLY in tile (3, 3)
      const rgb1 = new Uint8Array(160 * 160 * 3)
      for (let i = 0; i < rgb1.length; i++) rgb1[i] = (i * 13 + 29) & 0xff
      const rgb2 = new Uint8Array(rgb1)
      for (let dy = 0; dy < 40; dy++) {
        for (let dx = 0; dx < 40; dx++) {
          const p = ((120 + dy) * 160 + (120 + dx)) * 3
          rgb2[p] = 250
          rgb2[p + 1] = 12
          rgb2[p + 2] = 99
        }
      }
      const png1 = encodeCanonicalRgbToPng({ width: 160, height: 160, rgb: rgb1, filterType: 0, compressionLevel: 1 })
      const png2 = encodeCanonicalRgbToPng({ width: 160, height: 160, rgb: rgb2, filterType: 4, compressionLevel: 9 })

      // 1. qwen4-35b-a3b-q4km + multimodal PNG #1 (cold -> 0/16 hits, image_url preserved, NOT stripped!)
      const q4kmRes = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "qwen4-35b-a3b-q4km",
            cache_prompt: true,
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: "Inspect screenshot 1." },
                  {
                    type: "image_url",
                    image_url: { url: `data:image/png;base64,${Buffer.from(png1).toString("base64")}` }
                  }
                ]
              }
            ]
          })
        })
      )
      expect(q4kmRes.status).toBe(200)
      expect(q4kmRes.headers.get("x-oa-quant-hint")).toBe("Q4_K_M")
      expect(q4kmRes.headers.get("x-oa-vlm-reuse-bps")).toBe("0")

      // 2. qwen4-35b-a3b-iq2xs + multimodal PNG #2 (warm -> 15/16 = 9375 bps, ONLY tile 15 dirty!) + OA_EXA_API_KEY web_search
      const iq2xsRes = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "qwen4-35b-a3b-iq2xs",
            cache_prompt: true,
            web_search: true,
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: "Inspect screenshot 2 with Exa." },
                  {
                    type: "image_url",
                    image_url: { url: `data:image/png;base64,${Buffer.from(png2).toString("base64")}` }
                  }
                ]
              }
            ]
          })
        })
      )
      expect(iq2xsRes.status).toBe(200)
      expect(iq2xsRes.headers.get("x-oa-quant-hint")).toBe("UD-IQ2_XS")
      expect(iq2xsRes.headers.get("x-oa-web-search")).toBe("active")
      expect(iq2xsRes.headers.get("x-oa-vlm-reuse-bps")).toBe("9375")

      const qwenReq2 = qwenNode.requests[1]!
      expect(qwenReq2.body["model"]).toBe("qwen4-35b-a3b")
      const topVlmMeta = (qwenReq2.body["psionic_vlm_tile_cache"] as Array<Record<string, unknown>>)[0]!
      expect(topVlmMeta["tile_px"]).toBe(40)
      expect(topVlmMeta["grid_h"]).toBe(4)
      expect(topVlmMeta["grid_w"]).toBe(4)
      expect(topVlmMeta["dirty_tile_indices"]).toEqual([15])
      expect((topVlmMeta["tile_keys_hex"] as Array<string>).length).toBe(16)

      // 3. inkling-2-mini-uncensored-lora & inkling-2-mini-uncensored-maple route cleanly to inkling-2-mini with lora_id
      for (const variantId of ["inkling-2-mini-uncensored-lora", "inkling-2-mini-uncensored-maple"]) {
        const res = await handler(
          new Request("https://openagents.test/api/v1/chat/completions", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              model: variantId,
              messages: [{ role: "user", content: "Hello surgical adapter" }]
            })
          })
        )
        expect(res.status).toBe(200)
      }
      expect(inklingNode.requests.map((r) => [r.body["model"], r.body["lora_id"]])).toEqual([
        ["inkling-2-mini", "inkling-2-mini-uncensored-lora"],
        ["inkling-2-mini", "inkling-2-mini-uncensored-maple"]
      ])

      // 4. ASR-only parakeet-tdt-0.6b-v3 returns clear 400 audio_transcription_model_requires_asr_endpoint
      const asrRes = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "parakeet-tdt-0.6b-v3",
            messages: [{ role: "user", content: "transcribe" }]
          })
        })
      )
      expect(asrRes.status).toBe(400)
      expect(((await asrRes.json()) as { code: string }).code).toBe(
        "audio_transcription_model_requires_asr_endpoint"
      )
    } finally {
      await dispose()
    }
  })

  it("proxies POST /api/playground/opencode/chat/completions with caller's x-opencode-api-key and streams SSE", async () => {
    let capturedUrl = ""
    let capturedAuth = ""
    let capturedSession = ""
    let capturedBody: Record<string, unknown> = {}

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input)
      const h = new Headers(init?.headers)
      capturedAuth = h.get("authorization") ?? ""
      capturedSession = h.get("x-opencode-session") ?? ""
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      const encoder = new TextEncoder()
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'data: {"choices":[{"delta":{"reasoning_content":"think","content":"STREAM_OK"}}]}\n\ndata: [DONE]\n\n'
            )
          )
          controller.close()
        }
      })
      return new Response(body, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" }
      })
    }

    const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
    const authLayer = Layer.succeed(
      Auth,
      Auth.make({
        mode: "required",
        sessionSecret: SECRET,
        apiTokens: new Map(),
        defaultDevAccount: "dev_local"
      })
    )
    const routerLayer = Layer.mergeAll(
      makeInferenceRoutes({
        env: {},
        fetchImpl: mockFetch,
        fleetRouter: new OaFleetRouter({ backends: [] })
      }),
      HttpServer.layerServices
    ).pipe(Layer.provide(Layer.mergeAll(authLayer, Layer.succeed(CreditLedgerService, creditLedger))))
    const { handler, dispose } = HttpRouter.toWebHandler(routerLayer)

    try {
      // Missing key -> 400
      const missingRes = await handler(
        new Request("https://openagents.test/api/playground/opencode/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "deepseek-v4.1-flash-ultra-fast",
            messages: [{ role: "user", content: "hi" }]
          })
        })
      )
      expect(missingRes.status).toBe(400)

      // Free model blocked -> 403
      const freeRes = await handler(
        new Request("https://openagents.test/api/playground/opencode/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-opencode-api-key": "oc_sk_proxy_test"
          },
          body: JSON.stringify({
            model: "opencode/deepseek-v4.1-flash-free",
            messages: [{ role: "user", content: "hi" }]
          })
        })
      )
      expect(freeRes.status).toBe(403)

      // Valid paid model streams SSE without OpenAgents login
      const okRes = await handler(
        new Request("https://openagents.test/api/playground/opencode/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-opencode-api-key": "oc_sk_proxy_test",
            "x-opencode-session": "ses_proxy_42"
          },
          body: JSON.stringify({
            model: "opencode/deepseek-v4.1-flash-ultra-fast",
            reasoning_effort: "max",
            messages: [{ role: "user", content: "hi" }]
          })
        })
      )
      expect(okRes.status).toBe(200)
      expect(okRes.headers.get("x-oa-backend")).toBe("opencode")
      expect(capturedUrl).toBe("https://opencode.ai/inference/openai/v1/chat/completions")
      expect(capturedAuth).toBe("Bearer oc_sk_proxy_test")
      expect(capturedSession).toBe("ses_proxy_42")
      expect(capturedBody["model"]).toBe("deepseek-v4.1-flash-ultra-fast")
      expect(capturedBody["reasoning_effort"]).toBe("max")
      const sseText = await okRes.text()
      expect(sseText).toContain("STREAM_OK")
      expect(sseText).toContain("[DONE]")
    } finally {
      await dispose()
    }
  })
})
