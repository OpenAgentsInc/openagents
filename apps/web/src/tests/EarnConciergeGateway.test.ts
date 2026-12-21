import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import {
  EARN_CONCIERGE_MODEL_ID,
  EARN_CONCIERGE_SURFACE_HEADER,
  EARN_CONCIERGE_SURFACE_VALUE,
  EARN_CONCIERGE_SYSTEM_PROMPT_V1
} from "@openagentsinc/shared/earn-concierge.ts"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import { resetSharedUpstreamClientForTests } from "../server/lib/upstreamPool.ts"
import {
  makeInferenceRoutes,
  resetInferenceTokenCacheForTests
} from "../server/routes/inferenceRoutes.ts"

const SECRET = "test-earn-concierge-gateway-secret-0123456789"

const makeWorkOsBearer = (accountId = "wos_earn_zero_balance_user") =>
  `Bearer ${signNativeAccessToken(
    {
      accountId,
      workosUserId: accountId,
      kind: "person",
      label: "Zero Balance User",
      email: "earn@openagents.com"
    },
    SECRET
  )}`

const makeGatewayHandler = (opts: {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fetchImpl: typeof fetch
}) => {
  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: "required",
      sessionSecret: SECRET,
      apiTokens: new Map(),
      defaultDevAccount: "dev_local"
    })
  )
  const router = Layer.mergeAll(
    makeInferenceRoutes({
      env: opts.env ?? {
        OA_INFERENCE_TOKEN: "vx_tok_earn_test",
        OA_INFERENCE_URL: "https://vertex.test/us"
      },
      fetchImpl: opts.fetchImpl
    }),
    HttpServer.layerServices
  ).pipe(Layer.provide(authLayer))
  return HttpRouter.toWebHandler(router)
}

afterEach(() => {
  resetInferenceTokenCacheForTests()
  resetSharedUpstreamClientForTests()
})

describe("POST /api/v1/chat/completions · X-OpenAgents-Surface: earn-concierge (#14977)", () => {
  it("serves $0.00-balance users on google/gemini-helium with 0 credit debit", async () => {
    let debitCalls = 0
    const fetchMock: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.includes("debit") || url.includes("convex")) {
        debitCalls += 1
        return new Response(JSON.stringify({ status: "error", errorMessage: "Insufficient balance" }), {
          status: 402
        })
      }
      return new Response(
        JSON.stringify({
          id: "chatcmpl_helium_earn_1",
          object: "chat.completion",
          model: EARN_CONCIERGE_MODEL_ID,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: "Welcome to Earn Mode! You can sell scrubbed ATIF-v2.0 traces for 0-fee Spark sats."
              },
              finish_reason: "stop"
            }
          ],
          usage: { prompt_tokens: 180, completion_tokens: 24, total_tokens: 204 }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const { handler, dispose } = makeGatewayHandler({
      env: {
        OA_INFERENCE_TOKEN: "vx_tok_earn_test",
        OA_INFERENCE_URL: "https://vertex.test/us",
        CONVEX_URL: "https://convex.test",
        CONVEX_SERVER_SECRET: "cvx_secret"
      },
      fetchImpl: fetchMock
    })

    try {
      const res = await handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeWorkOsBearer(),
            [EARN_CONCIERGE_SURFACE_HEADER]: EARN_CONCIERGE_SURFACE_VALUE
          },
          body: JSON.stringify({
            model: EARN_CONCIERGE_MODEL_ID,
            stream: false,
            max_tokens: 1024,
            messages: [
              { role: "system", content: EARN_CONCIERGE_SYSTEM_PROMPT_V1 },
              { role: "user", content: "What can I sell right now?" }
            ],
            tools: [{ type: "function", function: { name: "earn_get_overview", parameters: { type: "object" } } }]
          })
        })
      )
      expect(res.status).toBe(200)
      expect(debitCalls).toBe(0)
      const body = (await res.json()) as {
        readonly choices?: ReadonlyArray<{ readonly message?: { readonly content?: string } }>
      }
      expect(body.choices?.[0]?.message?.content).toContain("Earn Mode")
    } finally {
      await dispose()
    }
  })

  it("fails closed with HTTP 400 on non-Helium model, disallowed tools, oversized max_tokens, or missing concierge system prompt", async () => {
    let upstreamHitCount = 0
    const fetchMock: typeof fetch = async () => {
      upstreamHitCount += 1
      return new Response("{}", { status: 200 })
    }

    const { handler, dispose } = makeGatewayHandler({ fetchImpl: fetchMock })
    try {
      const post = (payload: Record<string, unknown>) =>
        handler(
          new Request("https://openagents.test/api/v1/chat/completions", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: makeWorkOsBearer(),
              [EARN_CONCIERGE_SURFACE_HEADER]: EARN_CONCIERGE_SURFACE_VALUE
            },
            body: JSON.stringify(payload)
          })
        )

      // 1. Non-Helium model
      const badModelRes = await post({
        model: "google/gemini-4-neon",
        max_tokens: 512,
        messages: [
          { role: "system", content: EARN_CONCIERGE_SYSTEM_PROMPT_V1 },
          { role: "user", content: "hi" }
        ]
      })
      expect(badModelRes.status).toBe(400)
      expect(await badModelRes.text()).toContain("earn_concierge_invalid_model")

      // 2. Disallowed coding tool (`bash`)
      const badToolRes = await post({
        model: EARN_CONCIERGE_MODEL_ID,
        max_tokens: 512,
        messages: [
          { role: "system", content: EARN_CONCIERGE_SYSTEM_PROMPT_V1 },
          { role: "user", content: "hi" }
        ],
        tools: [{ type: "function", function: { name: "bash" } }]
      })
      expect(badToolRes.status).toBe(400)
      expect(await badToolRes.text()).toContain("earn_concierge_disallowed_tool_schema")

      // 3. Oversized max_tokens
      const badTokensRes = await post({
        model: EARN_CONCIERGE_MODEL_ID,
        max_tokens: 4096,
        messages: [
          { role: "system", content: EARN_CONCIERGE_SYSTEM_PROMPT_V1 },
          { role: "user", content: "hi" }
        ]
      })
      expect(badTokensRes.status).toBe(400)
      expect(await badTokensRes.text()).toContain("earn_concierge_max_tokens_exceeded")

      // 4. Missing canonical Earn Mode system prompt
      const badPromptRes = await post({
        model: EARN_CONCIERGE_MODEL_ID,
        max_tokens: 512,
        messages: [
          { role: "system", content: "You are a general coding assistant." },
          { role: "user", content: "refactor my app" }
        ]
      })
      expect(badPromptRes.status).toBe(400)
      expect(await badPromptRes.text()).toContain("earn_concierge_missing_concierge_system_prompt")

      expect(upstreamHitCount).toBe(0)
    } finally {
      await dispose()
    }
  })
})
