import crypto from "node:crypto"
import http from "node:http"
import http2 from "node:http2"
import { Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import {
  createPooledUpstreamClient,
  resetSharedUpstreamClientForTests,
  type InferenceSplitTiming,
  type PooledUpstreamClient
} from "../server/lib/upstreamPool.ts"
import {
  isPrincipalAuthorizedForInference,
  makeInferenceRoutes,
  normalizeInferenceRequestBody,
  resetInferenceTokenCacheForTests,
  resolveInferenceUpstreamUrls
} from "../server/routes/inferenceRoutes.ts"
import { generateNostrKeypair, signNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"

const createNip98AuthHeader = (opts: {
  readonly privateKeyHex: string
  readonly url: string
  readonly method: string
}): string => {
  const signed = signNostrEvent(
    {
      kind: 27235,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ["u", opts.url],
        ["method", opts.method.toUpperCase()]
      ],
      content: ""
    },
    opts.privateKeyHex
  )
  return `Nostr ${Buffer.from(JSON.stringify(signed), "utf8").toString("base64")}`
}

const SECRET = "test-inference-route-session-secret-0123456789"

const makeTestHandler = (opts: {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fetchImpl: typeof fetch
  readonly authMode?: "required" | "dev"
  readonly sseKeepaliveIntervalMs?: number
}) => {
  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: opts.authMode ?? "required",
      sessionSecret: SECRET,
      apiTokens: new Map(),
      defaultDevAccount: "dev_local"
    })
  )
  const router = Layer.mergeAll(
    makeInferenceRoutes({
      env: opts.env ?? {},
      fetchImpl: opts.fetchImpl,
      ...(opts.sseKeepaliveIntervalMs !== undefined
        ? { sseKeepaliveIntervalMs: opts.sseKeepaliveIntervalMs }
        : {})
    }),
    HttpServer.layerServices
  ).pipe(Layer.provide(authLayer))
  return HttpRouter.toWebHandler(router)
}

const makeWorkOsBearer = (accountId = "wos_user_01TEST") =>
  `Bearer ${signNativeAccessToken(
    {
      accountId,
      workosUserId: accountId,
      kind: "person",
      label: "Test User",
      email: "test@openagents.com"
    },
    SECRET
  )}`

afterEach(() => {
  resetInferenceTokenCacheForTests()
  resetSharedUpstreamClientForTests()
})

describe("POST /api/v1/inference hosted Vertex AI gateway", () => {
  it("normalizes models, clamps max_tokens, strips unsupported keys, and forces stream usage", () => {
    const ok = normalizeInferenceRequestBody({
      model: "gemini-4-neon",
      messages: [{ role: "user", content: "hello" }],
      max_completion_tokens: 999999,
      stream: true,
      store: true,
      user: "u_1",
      reasoning_effort: "high",
      tools: [{ type: "function", function: { name: "Read" } }]
    })
    expect(ok.ok).toBe(true)
    if (!ok.ok) return
    expect(ok.value.model).toBe("google/gemini-4-neon")
    expect(ok.value.stream).toBe(true)
    expect(ok.value.upstreamBody["model"]).toBe("google/gemini-4-neon")
    expect(ok.value.upstreamBody["max_tokens"]).toBe(65536)
    expect(ok.value.upstreamBody["store"]).toBeUndefined()
    expect(ok.value.upstreamBody["max_completion_tokens"]).toBeUndefined()
    expect(ok.value.upstreamBody["user"]).toBeUndefined()
    expect(ok.value.upstreamBody["reasoning_effort"]).toBeUndefined()
    expect(ok.value.upstreamBody["google"]).toEqual({
      thinking_config: {
        include_thoughts: true,
        thinking_level: "HIGH"
      }
    })
    expect(ok.value.upstreamBody["stream_options"]).toEqual({ include_usage: true })

    const defaultThoughts = normalizeInferenceRequestBody({
      model: "google/gemini-4-neon",
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: "done",
          reasoning_content: "internal thought from prior turn",
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "Read", arguments: "{}" },
              extra_content: { google: { thought_signature: "sig_abc" } }
            }
          ]
        },
        { role: "user", content: "next" }
      ]
    })
    expect(defaultThoughts.ok).toBe(true)
    if (defaultThoughts.ok) {
      expect(defaultThoughts.value.upstreamBody["google"]).toEqual({
        thinking_config: {
          include_thoughts: true,
          thinking_level: "MEDIUM"
        }
      })
      const msgs = defaultThoughts.value.upstreamBody["messages"] as Array<Record<string, unknown>>
      expect(msgs[1]?.["reasoning_content"]).toBeUndefined()
      expect(msgs[1]?.["tool_calls"]).toEqual([
        {
          id: "call_1",
          type: "function",
          function: { name: "Read", arguments: "{}" },
          extra_content: { google: { thought_signature: "sig_abc" } }
        }
      ])
    }

    const disabledThoughts = normalizeInferenceRequestBody({
      model: "google/gemini-4-neon",
      reasoning_effort: "none",
      messages: [{ role: "user", content: "hi" }]
    })
    expect(disabledThoughts.ok).toBe(true)
    if (disabledThoughts.ok) {
      expect(disabledThoughts.value.upstreamBody["reasoning_effort"]).toBeUndefined()
      expect(disabledThoughts.value.upstreamBody["google"]).toEqual({
        thinking_config: { include_thoughts: false }
      })
    }

    const agentQ = normalizeInferenceRequestBody({
      model: "agent-q/agent-q",
      messages: [{ role: "user", content: "hello" }]
    })
    expect(agentQ.ok).toBe(true)
    if (agentQ.ok) {
      expect(agentQ.value.model).toBe("google/gemini-4-neon")
      expect(agentQ.value.upstreamBody["model"]).toBe("google/gemini-4-neon")
    }

    const badModel = normalizeInferenceRequestBody({
      model: "unknown/model",
      messages: [{ role: "user", content: "hello" }]
    })
    expect(badModel.ok).toBe(false)
    if (!badModel.ok) expect(badModel.status).toBe(400)

    const emptyMsgs = normalizeInferenceRequestBody({
      model: "google/gemini-4-neon",
      messages: []
    })
    expect(emptyMsgs.ok).toBe(false)
    if (!emptyMsgs.ok) expect(emptyMsgs.status).toBe(400)
  })

  it("rejects unauthenticated requests with 401 and non-allowlisted NIP-98 keys with 403", async () => {
    const kp = generateNostrKeypair()
    const { handler, dispose } = makeTestHandler({
      env: {
        OA_INFERENCE_TOKEN: "tok_test",
        OA_INFERENCE_URL: "https://vertex.test/us"
      },
      fetchImpl: async () => new Response("{}", { status: 200 })
    })
    try {
      const unauth = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "google/gemini-4-neon",
            messages: [{ role: "user", content: "hi" }]
          })
        })
      )
      expect(unauth.status).toBe(401)

      const nip98 = createNip98AuthHeader({
        privateKeyHex: kp.privateKeyHex,
        url: "https://openagents.test/api/v1/inference",
        method: "POST"
      })
      const forbidden = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: nip98
          },
          body: JSON.stringify({
            model: "google/gemini-4-neon",
            messages: [{ role: "user", content: "hi" }]
          })
        })
      )
      expect(forbidden.status).toBe(403)
    } finally {
      await dispose()
    }
  })

  it("streams SSE responses for WorkOS Bearer tokens and falls back from primary to global on 503", async () => {
    const calls: Array<{ readonly url: string; readonly auth: string | null; readonly body: string }> = []
    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      calls.push({
        url,
        auth: headers.get("authorization"),
        body: typeof init?.body === "string" ? init.body : ""
      })
      if (url === "https://vertex.test/us") {
        return new Response(JSON.stringify({ error: "overloaded" }), {
          status: 503,
          headers: { "content-type": "application/json" }
        })
      }
      const enc = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n'))
          controller.enqueue(enc.encode("data: [DONE]\n\n"))
          controller.close()
        }
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" }
      })
    }

    const { handler, dispose } = makeTestHandler({
      env: {
        OA_INFERENCE_TOKEN: "vx_tok_123",
        OA_INFERENCE_URL: "https://vertex.test/us",
        OA_INFERENCE_FALLBACK_URL: "https://vertex.test/global"
      },
      fetchImpl: fetchMock
    })
    try {
      const res = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeWorkOsBearer()
          },
          body: JSON.stringify({
            model: "google/gemini-4-neon",
            stream: true,
            messages: [{ role: "user", content: "say hello" }]
          })
        })
      )
      expect(res.status).toBe(200)
      expect(res.headers.get("content-type")).toContain("text/event-stream")
      const text = await res.text()
      expect(text).toContain('"content":"Hello"')
      expect(text).toContain("data: [DONE]")
      expect(calls).toHaveLength(2)
      expect(calls[0]?.url).toBe("https://vertex.test/us")
      expect(calls[1]?.url).toBe("https://vertex.test/global")
      expect(calls[1]?.auth).toBe("Bearer vx_tok_123")
    } finally {
      await dispose()
    }
  })

  it("mints OAuth2 tokens from base64 service account JSON and allows allowlisted NIP-98 pubkeys", async () => {
    const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 })
    const saJson = JSON.stringify({
      client_email: "inference-test@example-project.iam.gserviceaccount.com",
      private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      project_id: "example-project",
      token_uri: "https://oauth2.test/token"
    })
    const saB64 = Buffer.from(saJson, "utf8").toString("base64")
    const kp = generateNostrKeypair()

    const seenUrls: Array<string> = []
    let tokenMints = 0
    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input)
      seenUrls.push(url)
      if (url === "https://oauth2.test/token") {
        tokenMints += 1
        return new Response(JSON.stringify({ access_token: `minted_tok_${tokenMints}` }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
      const headers = new Headers(init?.headers)
      expect(headers.get("authorization")).toBe("Bearer minted_tok_1")
      return new Response(
        JSON.stringify({
          id: "chatcmpl_1",
          choices: [{ message: { role: "assistant", content: "OK" } }]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    }

    const env = {
      OA_VERTEX_SERVICE_ACCOUNT_JSON: saB64,
      OA_INFERENCE_PUBKEYS: kp.pubkeyHex
    }
    expect(resolveInferenceUpstreamUrls(env)).toEqual([
      "https://aiplatform.us.rep.googleapis.com/v1/projects/example-project/locations/us/endpoints/openapi/chat/completions",
      "https://aiplatform.googleapis.com/v1/projects/example-project/locations/global/endpoints/openapi/chat/completions"
    ])
    expect(
      isPrincipalAuthorizedForInference(
        {
          accountId: "npub_test",
          kind: "person",
          authMethod: "nip98",
          label: "nostr:test",
          nostrPubkey: kp.pubkeyHex,
          sessionId: "s1"
        },
        env
      )
    ).toBe(true)

    const { handler, dispose } = makeTestHandler({ env, fetchImpl: fetchMock })
    try {
      const nip98 = createNip98AuthHeader({
        privateKeyHex: kp.privateKeyHex,
        url: "https://openagents.test/api/v1/inference",
        method: "POST"
      })
      const res = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: nip98
          },
          body: JSON.stringify({
            model: "google/gemini-4-neon",
            stream: false,
            messages: [{ role: "user", content: "ping" }]
          })
        })
      )
      expect(res.status).toBe(200)
      const json = (await res.json()) as { choices: Array<{ message: { content: string } }> }
      expect(json.choices[0]?.message.content).toBe("OK")
      expect(tokenMints).toBe(1)
      expect(seenUrls).toEqual([
        "https://oauth2.test/token",
        "https://aiplatform.us.rep.googleapis.com/v1/projects/example-project/locations/us/endpoints/openapi/chat/completions"
      ])
    } finally {
      await dispose()
    }
  })

  it("rewrites Vertex SSE extra_content.google.thought chunks to delta.reasoning_content while preserving thought_signature", async () => {
    let seenUpstreamBody = ""
    const fetchMock: typeof fetch = async (_input, init) => {
      seenUpstreamBody = typeof init?.body === "string" ? init.body : ""
      const enc = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            enc.encode(
              'data: {"choices":[{"delta":{"content":"**Planning**\\n\\nChecking files.","extra_content":{"google":{"thought":true}},"role":"assistant"},"index":0}]}\n\n'
            )
          )
          controller.enqueue(
            enc.encode(
              'data: {"choices":[{"delta":{"content":"Continuing thought.","extra_content":{"google":{"thought":true,"thought_signature":"sig_123"}},"role":"assistant"},"index":0}]}\n\n'
            )
          )
          controller.enqueue(
            enc.encode(
              'data: {"choices":[{"delta":{"content":"Final answer.","extra_content":{"google":{"thought_signature":"sig_456"}},"role":"assistant"},"index":0}]}\n\n'
            )
          )
          controller.enqueue(enc.encode("data: [DONE]\n\n"))
          controller.close()
        }
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" }
      })
    }

    const { handler, dispose } = makeTestHandler({
      env: {
        OA_INFERENCE_TOKEN: "vx_tok_thoughts",
        OA_INFERENCE_URL: "https://vertex.test/us"
      },
      fetchImpl: fetchMock
    })
    try {
      const res = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeWorkOsBearer()
          },
          body: JSON.stringify({
            model: "google/gemini-4-neon",
            stream: true,
            messages: [{ role: "user", content: "think and answer" }]
          })
        })
      )
      expect(res.status).toBe(200)
      const upstreamJson = JSON.parse(seenUpstreamBody) as Record<string, unknown>
      expect(upstreamJson["reasoning_effort"]).toBeUndefined()
      expect(upstreamJson["google"]).toEqual({
        thinking_config: { include_thoughts: true, thinking_level: "MEDIUM" }
      })

      const text = await res.text()
      const events = text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("data:") && line !== "data: [DONE]")
        .map((line) => JSON.parse(line.slice(5).trim()) as { choices: Array<{ delta: Record<string, unknown> }> })

      expect(events).toHaveLength(3)
      expect(events[0]?.choices[0]?.delta).toEqual({
        reasoning_content: "**Planning**\n\nChecking files.",
        role: "assistant"
      })
      expect(events[1]?.choices[0]?.delta).toEqual({
        reasoning_content: "Continuing thought.",
        extra_content: {
          google: {
            thought_signature: "sig_123",
            thoughtSignatureModelId: "google/gemini-4-neon"
          }
        },
        reasoning_details: [
          {
            type: "reasoning.encrypted",
            data: "sig_123",
            format: "vertex-thought-signature-v1",
            thoughtSignatureModelId: "google/gemini-4-neon"
          }
        ],
        role: "assistant"
      })
      expect(events[2]?.choices[0]?.delta).toEqual({
        content: "Final answer.",
        extra_content: {
          google: {
            thought_signature: "sig_456",
            thoughtSignatureModelId: "google/gemini-4-neon"
          }
        },
        reasoning_details: [
          {
            type: "reasoning.encrypted",
            data: "sig_456",
            format: "vertex-thought-signature-v1",
            thoughtSignatureModelId: "google/gemini-4-neon"
          }
        ],
        role: "assistant"
      })
    } finally {
      await dispose()
    }
  })

  it("emits stream_interrupted SSE error event when upstream stream closes prematurely without finish_reason or [DONE]", async () => {
    const fetchMock: typeof fetch = async () => {
      const enc = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            enc.encode(
              'data: {"choices":[{"index":0,"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_write_1","type":"function","function":{"name":"write","arguments":"{\\"path\\":\\"spec.md\\",\\"content\\":\\"# Heading"}}]},"finish_reason":null}]}\n\n'
            )
          )
          // Simulate Cloud Run / proxy 300s deadline closing stream without finish_reason or [DONE]
          controller.close()
        }
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" }
      })
    }

    const { handler, dispose } = makeTestHandler({
      env: {
        OA_INFERENCE_TOKEN: "vx_tok_premature_eof",
        OA_INFERENCE_URL: "https://vertex.test/us"
      },
      fetchImpl: fetchMock
    })
    try {
      const res = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeWorkOsBearer()
          },
          body: JSON.stringify({
            model: "google/gemini-4-carbon",
            stream: true,
            messages: [{ role: "user", content: "write full spec" }]
          })
        })
      )
      expect(res.status).toBe(200)
      const text = await res.text()
      const dataLines = text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("data:") && line !== "data: [DONE]")
        .map((line) => JSON.parse(line.slice(5).trim()) as Record<string, unknown>)

      expect(dataLines).toHaveLength(2)
      const errEvent = dataLines[1]?.["error"] as Record<string, unknown> | undefined
      expect(errEvent).toBeDefined()
      expect(errEvent?.["code"]).toBe("stream_interrupted")
      expect(errEvent?.["type"]).toBe("server_error")
      expect(String(errEvent?.["message"] ?? "")).toContain(
        "Upstream inference stream interrupted before completion"
      )
      expect(String(errEvent?.["message"] ?? "")).not.toContain("smaller incremental")
    } finally {
      await dispose()
    }
  })

  it("emits stream_interrupted SSE error event when upstream reader.read() rejects mid-stream without leaking half-JSON lines", async () => {
    const fetchMock: typeof fetch = async () => {
      const enc = new TextEncoder()
      let step = 0
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          step += 1
          if (step === 1) {
            controller.enqueue(
              enc.encode(
                'data: {"choices":[{"index":0,"delta":{"content":"Partial "},"finish_reason":null}]}\n'
              )
            )
            // Enqueue a half-truncated JSON line with no newline right before connection reset
            controller.enqueue(enc.encode('data: {"choices":[{"index":0,"delta":{"content":"unterminated'))
            return
          }
          controller.error(new Error("ECONNRESET: socket hang up"))
        }
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" }
      })
    }

    const { handler, dispose } = makeTestHandler({
      env: {
        OA_INFERENCE_TOKEN: "vx_tok_mid_reset",
        OA_INFERENCE_URL: "https://vertex.test/us"
      },
      fetchImpl: fetchMock
    })
    try {
      const res = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeWorkOsBearer()
          },
          body: JSON.stringify({
            model: "google/gemini-4-carbon",
            stream: true,
            messages: [{ role: "user", content: "stream something" }]
          })
        })
      )
      expect(res.status).toBe(200)
      const text = await res.text()
      // Every data: line must remain valid JSON so @opencode/ai SSE JSON decoding never crashes
      const dataPayloads = text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("data:") && line !== "data: [DONE]")
        .map((line) => JSON.parse(line.slice(5).trim()) as Record<string, unknown>)

      expect(dataPayloads).toHaveLength(2)
      expect((dataPayloads[1]?.["error"] as Record<string, unknown> | undefined)?.["code"]).toBe(
        "stream_interrupted"
      )
    } finally {
      await dispose()
    }
  })

  it("does not emit stream_interrupted when upstream stream completes with finish_reason: stop (with or without [DONE])", async () => {
    const fetchMock: typeof fetch = async () => {
      const enc = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            enc.encode(
              'data: {"choices":[{"index":0,"delta":{"content":"Complete answer."},"finish_reason":"stop"}]}\n\n'
            )
          )
          controller.enqueue(
            enc.encode('data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":4}}\n\n')
          )
          controller.close()
        }
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" }
      })
    }

    const { handler, dispose } = makeTestHandler({
      env: {
        OA_INFERENCE_TOKEN: "vx_tok_finish_stop",
        OA_INFERENCE_URL: "https://vertex.test/us"
      },
      fetchImpl: fetchMock
    })
    try {
      const res = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeWorkOsBearer()
          },
          body: JSON.stringify({
            model: "google/gemini-4-neon",
            stream: true,
            messages: [{ role: "user", content: "complete cleanly" }]
          })
        })
      )
      expect(res.status).toBe(200)
      const text = await res.text()
      expect(text).toContain('"finish_reason":"stop"')
      expect(text).not.toContain("stream_interrupted")
    } finally {
      await dispose()
    }
  })

  it("emits periodic ': keepalive' SSE comments during quiet upstream reasoning pauses and cleans up the timer on completion", async () => {
    const activeKeepaliveTimers = new Set<unknown>()
    let keepaliveFires = 0
    const origSetTimeout = globalThis.setTimeout
    const origClearTimeout = globalThis.clearTimeout
    const setSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      fn: (...args: Array<unknown>) => void,
      ms?: number,
      ...args: Array<unknown>
    ) => {
      const isKeepalive = ms === 18
      let timerId: ReturnType<typeof setTimeout>
      const wrapped = (...cbArgs: Array<unknown>) => {
        if (isKeepalive) {
          keepaliveFires += 1
          activeKeepaliveTimers.delete(timerId)
        }
        return fn(...cbArgs)
      }
      timerId = origSetTimeout(wrapped, ms, ...args)
      if (isKeepalive) activeKeepaliveTimers.add(timerId)
      return timerId
    }) as typeof setTimeout)
    const clearSpy = vi.spyOn(globalThis, "clearTimeout").mockImplementation(((id?: unknown) => {
      activeKeepaliveTimers.delete(id)
      return origClearTimeout(id as Parameters<typeof clearTimeout>[0])
    }) as typeof clearTimeout)

    const fetchMock: typeof fetch = async () => {
      const enc = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const waitDeadline = Date.now() + 500
          while (
            (keepaliveFires === 0 || activeKeepaliveTimers.size === 0) &&
            Date.now() < waitDeadline
          ) {
            await new Promise((resolve) => origSetTimeout(resolve, 5))
          }
          controller.enqueue(
            enc.encode(
              'data: {"choices":[{"index":0,"delta":{"content":"Done thinking"},"finish_reason":"stop"}]}\n\n'
            )
          )
          controller.enqueue(enc.encode("data: [DONE]\n\n"))
          controller.close()
        }
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" }
      })
    }

    const { handler, dispose } = makeTestHandler({
      env: {
        OA_INFERENCE_TOKEN: "vx_tok_keepalive",
        OA_INFERENCE_URL: "https://vertex.test/us"
      },
      fetchImpl: fetchMock,
      sseKeepaliveIntervalMs: 18
    })
    try {
      const res = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeWorkOsBearer()
          },
          body: JSON.stringify({
            model: "google/gemini-4-carbon",
            stream: true,
            messages: [{ role: "user", content: "think deeply" }]
          })
        })
      )
      expect(res.status).toBe(200)
      const text = await res.text()
      expect(text).toContain(": keepalive\n\n")
      expect(text).toContain('"content":"Done thinking"')
      expect(text).not.toContain("stream_interrupted")
      expect(setSpy).toHaveBeenCalled()
      expect(clearSpy).toHaveBeenCalled()
      expect(activeKeepaliveTimers.size).toBe(0)
    } finally {
      setSpy.mockRestore()
      clearSpy.mockRestore()
      await dispose()
    }
  })

  it("routes confidential/psionic-qwen4 to Confidential Cloud Psionic upstream with Intel TDX+CC headers, bearer token, VLM spatial tile cache forwarding, and USD credit metering", async () => {
    const capturedCalls: Array<{
      readonly url: string
      readonly auth: string | null
      readonly cacheSalt: string | null
      readonly body: Record<string, unknown>
    }> = []

    const fetchMock: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const headers = new Headers(init?.headers)
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      capturedCalls.push({
        url,
        auth: headers.get("authorization"),
        cacheSalt: headers.get("x-psionic-cache-salt"),
        body
      })
      const enc = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            enc.encode(
              `data: ${JSON.stringify({
                id: "chatcmpl-conf-1",
                object: "chat.completion.chunk",
                model: "qwen4-35b-a3b",
                choices: [{ index: 0, delta: { role: "assistant", content: "TDX verified." }, finish_reason: null }]
              })}\n\n`
            )
          )
          controller.enqueue(
            enc.encode(
              `data: ${JSON.stringify({
                id: "chatcmpl-conf-1",
                object: "chat.completion.chunk",
                model: "qwen4-35b-a3b",
                choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                usage: {
                  prompt_tokens: 1_000,
                  completion_tokens: 500,
                  prompt_tokens_details: { cached_tokens: 200 }
                }
              })}\n\n`
            )
          )
          controller.enqueue(enc.encode("data: [DONE]\n\n"))
          controller.close()
        }
      })
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" }
      })
    }

    // 1. Fail-closed 503 when OA_CONFIDENTIAL_QWEN4_URL is unset
    const unconfigured = makeTestHandler({
      env: {},
      fetchImpl: fetchMock
    })
    try {
      const res503 = await unconfigured.handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeWorkOsBearer()
          },
          body: JSON.stringify({
            model: "confidential/psionic-qwen4",
            stream: true,
            messages: [{ role: "user", content: "ping" }]
          })
        })
      )
      expect(res503.status).toBe(503)
      const body503 = (await res503.json()) as Record<string, unknown>
      expect(body503["code"]).toBe("inference_not_configured")
    } finally {
      await unconfigured.dispose()
    }

    // 2. Live Confidential Cloud dispatch with @tier:tee satisfied + credit metering
    const { handler, dispose } = makeTestHandler({
      env: {
        OA_CONFIDENTIAL_QWEN4_URL: "https://34-46-111-79.sslip.io",
        OA_CONFIDENTIAL_QWEN4_TOKEN: "oa_conf_test_secret"
      },
      fetchImpl: fetchMock
    })
    try {
      const res = await handler(
        new Request("https://openagents.test/api/v1/inference", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeWorkOsBearer(),
            "x-openagents-min-tier": "tee"
          },
          body: JSON.stringify({
            model: "confidential/psionic-qwen4@tier:tee",
            stream: true,
            max_tokens: 32_768,
            extra_body: { google: { thinking_config: { thinking_level: "HIGH" } } },
            messages: [
              {
                role: "user",
                content: [
                  { type: "text", text: "Check enclave" },
                  { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }
                ]
              }
            ]
          })
        })
      )
      expect(res.status).toBe(200)
      expect(res.headers.get("x-openagents-served-tier")).toBe("tee")
      expect(res.headers.get("x-openagents-tee")).toBe("intel-tdx+nvidia-h100-cc")
      expect(res.headers.get("x-oa-vlm-reuse-bps")).toBe("0")
      const sseText = await res.text()
      expect(sseText).toContain("TDX verified.")
      expect(capturedCalls).toHaveLength(1)
      expect(capturedCalls[0]?.url).toBe("https://34-46-111-79.sslip.io/v1/chat/completions")
      expect(capturedCalls[0]?.auth).toBe("Bearer oa_conf_test_secret")
      expect(capturedCalls[0]?.cacheSalt).toMatch(/^[a-f0-9]{64}$/)
      expect(capturedCalls[0]?.body["model"]).toBe("qwen4-35b-a3b")
      expect(capturedCalls[0]?.body["cache_prompt"]).toBe(true)
      expect(capturedCalls[0]?.body["max_tokens"]).toBe(16_384)
      expect(capturedCalls[0]?.body["extra_body"]).toBeUndefined()
      const forwardedMessages = capturedCalls[0]?.body["messages"] as Array<{
        role?: string
        content: Array<{ type: string; psionic_vlm_tile_cache?: Record<string, unknown> }>
      }>
      const forwardedUserMsg =
        forwardedMessages.find((m) => m.role === "user") ?? forwardedMessages[0]
      expect(forwardedUserMsg?.content[1]?.type).toBe("image_url")
      expect(forwardedUserMsg?.content[1]?.psionic_vlm_tile_cache?.["tile_px"]).toBe(40)
      expect(Array.isArray(capturedCalls[0]?.body["psionic_vlm_tile_cache"])).toBe(true)
    } finally {
      await dispose()
    }
  })

  it("reuses a single persistent HTTP/1.1 keep-alive TCP socket across 10 sequential requests on port 18501, emits split X-OA-Timing without PII, and prevents X-Psionic-Cache-Salt spoofing", async () => {
    let tcpConnections = 0
    const receivedSalts: Array<string> = []
    const receivedConnectionHeaders: Array<string> = []

    const mockUpstream = http.createServer((req, res) => {
      receivedSalts.push(String(req.headers["x-psionic-cache-salt"] ?? ""))
      receivedConnectionHeaders.push(String(req.headers["connection"] ?? ""))
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
        if (parsed["stream"] === true) {
          res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "x-psionic-queue-wait-ms": "1.4",
            connection: "keep-alive"
          })
          res.write(
            `data: ${JSON.stringify({
              id: "cmpl-ka",
              choices: [{ index: 0, delta: { content: "Tok1 " }, finish_reason: null }]
            })}\n\n`
          )
          res.write(
            `data: ${JSON.stringify({
              id: "cmpl-ka",
              choices: [{ index: 0, delta: { content: "Tok2" }, finish_reason: null }]
            })}\n\n`
          )
          res.write(
            `data: ${JSON.stringify({
              id: "cmpl-ka",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: {
                prompt_tokens: 512,
                completion_tokens: 2,
                prompt_tokens_details: { cached_tokens: 448 }
              }
            })}\n\n`
          )
          res.end("data: [DONE]\n\n")
        } else {
          res.writeHead(200, {
            "content-type": "application/json",
            "x-psionic-queue-wait-ms": "0.8",
            connection: "keep-alive"
          })
          res.end(
            JSON.stringify({
              id: "cmpl-json",
              choices: [{ index: 0, message: { role: "assistant", content: "Warm socket." }, finish_reason: "stop" }],
              usage: {
                prompt_tokens: 256,
                completion_tokens: 3,
                prompt_tokens_details: { cached_tokens: 192 }
              }
            })
          )
        }
      })
    })
    mockUpstream.on("connection", () => {
      tcpConnections += 1
    })

    await new Promise<void>((resolve, reject) => {
      mockUpstream.once("error", reject)
      mockUpstream.listen(19109, "127.0.0.1", () => resolve())
    })

    const pooledClient: PooledUpstreamClient = createPooledUpstreamClient({
      keepAliveMsecs: 60_000,
      maxSockets: 16
    })
    const timingSamples: Array<InferenceSplitTiming> = []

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
        env: {
          OA_CONFIDENTIAL_QWEN4_URL: "http://127.0.0.1:19109",
          OA_CONFIDENTIAL_QWEN4_TOKEN: "oa_conf_pool_tok",
          OA_PSIONIC_SALT_SECRET: "unit-test-hmac-secret"
        },
        pooledClient,
        onTimingSample: (sample) => timingSamples.push(sample)
      }),
      HttpServer.layerServices
    ).pipe(Layer.provide(authLayer))
    const { handler, dispose } = HttpRouter.toWebHandler(router)

    try {
      const secretPromptMarker = "SUPER_SECRET_ZDR_PROMPT_NEVER_LOG_ME_99182"
      for (let i = 0; i < 10; i++) {
        const isStream = i % 2 === 0
        const tenantId = i === 9 ? "wos_user_SECOND_TENANT" : "wos_user_FIRST_TENANT"
        const res = await handler(
          new Request("https://openagents.test/api/v1/inference", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: makeWorkOsBearer(tenantId),
              // Attempted cross-tenant salt spoof — gateway MUST overwrite with HMAC salt:
              "x-psionic-cache-salt": "spoofed_attacker_salt_0000"
            },
            body: JSON.stringify({
              model: "confidential/psionic-qwen4",
              stream: isStream,
              messages: [{ role: "user", content: `${secretPromptMarker} turn=${i}` }]
            })
          })
        )
        expect(res.status).toBe(200)
        const bodyText = await res.text()
        const timingHeader = res.headers.get("x-oa-timing") ?? ""
        expect(timingHeader).toContain("gateway=")
        expect(timingHeader).toContain("upstream_connect=")
        expect(timingHeader).toContain("queue_wait=")
        expect(timingHeader).toContain("ttft=")
        expect(timingHeader).toContain("itl_p50=")
        expect(timingHeader).toContain("itl_p99=")
        expect(timingHeader).toContain("plane=1,backend=oa-conf-h100-us-1")
        expect(timingHeader).not.toContain(secretPromptMarker)
        expect(timingHeader).not.toContain(tenantId)

        if (i === 0) {
          expect(res.headers.get("x-oa-upstream-socket-reused")).toBe("0")
        } else {
          expect(res.headers.get("x-oa-upstream-socket-reused")).toBe("1")
        }

        if (isStream) {
          expect(bodyText).toContain(": oa-timing gateway=")
          expect(bodyText).toContain("cached_tokens=448")
        }
      }

      // Exactly 1 TCP connection opened across all 10 sequential requests!
      expect(tcpConnections).toBe(1)
      const stats = pooledClient.getStats()
      expect(stats.totalRequests).toBe(10)
      expect(stats.reusedSocketRequests).toBe(9)
      expect(receivedConnectionHeaders.every((h) => h.toLowerCase().includes("keep-alive"))).toBe(true)

      // Steady-state warm socket upstream_connect_ms < 5 ms on requests 2..10
      expect(timingSamples).toHaveLength(10)
      for (let i = 1; i < 10; i++) {
        expect(timingSamples[i]?.socketReused).toBe(true)
        expect(timingSamples[i]?.upstreamConnectMs ?? 999).toBeLessThan(5)
      }
      expect(timingSamples[0]?.queueWaitMs).toBeCloseTo(1.4, 1)
      expect(timingSamples[1]?.queueWaitMs).toBeCloseTo(0.8, 1)

      // Spoofed salt was rejected; tenant 1 (reqs 0..8) got identical 64-hex HMAC salt,
      // and tenant 2 (req 9) got a distinct 64-hex HMAC salt!
      expect(receivedSalts[0]).toMatch(/^[a-f0-9]{64}$/)
      expect(receivedSalts[0]).not.toBe("spoofed_attacker_salt_0000")
      for (let i = 1; i < 9; i++) {
        expect(receivedSalts[i]).toBe(receivedSalts[0])
      }
      expect(receivedSalts[9]).toMatch(/^[a-f0-9]{64}$/)
      expect(receivedSalts[9]).not.toBe(receivedSalts[0])
    } finally {
      await dispose()
      pooledClient.close()
      await new Promise<void>((resolve) => mockUpstream.close(() => resolve()))
    }
  })

  it("multiplexes sequential requests over a single persistent HTTP/2 session on port 19109", async () => {
    let h2Sessions = 0
    const h2Server = http2.createServer((req, res) => {
      req.on("data", () => {})
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            id: "cmpl-h2",
            choices: [{ index: 0, message: { role: "assistant", content: "H2 multiplexed" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 64, completion_tokens: 2 }
          })
        )
      })
    })
    h2Server.on("session", () => {
      h2Sessions += 1
    })

    await new Promise<void>((resolve, reject) => {
      h2Server.once("error", reject)
      h2Server.listen(19109, "127.0.0.1", () => resolve())
    })

    const pooledClient = createPooledUpstreamClient({
      http2Origins: new Set(["http://127.0.0.1:19109"])
    })
    try {
      for (let i = 0; i < 5; i++) {
        const res = await pooledClient.fetch("http://127.0.0.1:19109/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "qwen4-35b-a3b", messages: [{ role: "user", content: "hi" }] })
        })
        expect(res.status).toBe(200)
        const json = (await res.json()) as Record<string, unknown>
        expect(json["id"]).toBe("cmpl-h2")
      }
      expect(h2Sessions).toBe(1)
      expect(pooledClient.getStats().totalRequests).toBe(5)
      expect(pooledClient.getStats().reusedSocketRequests).toBe(4)
    } finally {
      pooledClient.close()
      await new Promise<void>((resolve) => h2Server.close(() => resolve()))
    }
  })

  it("parses @private/@incognito/@tier:measured-bare-metal selectors and serves OPTIONS/POST on /api/mesh/v1/chat/completions", async () => {
    const priv = normalizeInferenceRequestBody({
      model: "psionic-qwen4@private@tier:measured-bare-metal",
      messages: [{ role: "user", content: "local diff" }]
    })
    expect(priv.ok).toBe(true)
    if (priv.ok) {
      expect(priv.value.isPrivate).toBe(true)
      expect(priv.value.minAtLevel).toBe(3)
      expect(priv.value.effectiveMinTier).toBe("bare-metal")
      expect(priv.value.upstreamTarget).toBe("psionic_fleet")
    }

    const { handler, dispose } = makeTestHandler({
      env: {
        OA_INFERENCE_TOKEN: "tok_mesh",
        OA_INFERENCE_URL: "https://vertex.test/us"
      },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            id: "cmpl-mesh-route",
            choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 16, completion_tokens: 2 }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
    })
    try {
      const optRes = await handler(
        new Request("https://openagents.test/api/mesh/v1/chat/completions", { method: "OPTIONS" })
      )
      expect(optRes.status).toBe(204)

      const postRes = await handler(
        new Request("https://openagents.test/api/mesh/v1/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: makeWorkOsBearer("wos_mesh_route")
          },
          body: JSON.stringify({
            model: "google/gemini-4-neon",
            messages: [{ role: "user", content: "hello mesh" }]
          })
        })
      )
      expect(postRes.status).toBe(200)
    } finally {
      await dispose()
    }
  })

  it("normalizes mesh-moa, @moa, @split, moa_fanout, and model_params_b selectors for Mode S2/S3 routing (OO-11)", () => {
    const moa = normalizeInferenceRequestBody({
      model: "mesh-moa",
      moa_fanout: 4,
      messages: [{ role: "user", content: "consensus query" }]
    })
    expect(moa.ok).toBe(true)
    if (moa.ok) {
      expect(moa.value.explicitSwarmMode).toBe("S3_moa")
      expect(moa.value.moaFanout).toBe(4)
      expect(moa.value.upstreamTarget).toBe("psionic_fleet")
      expect(moa.value.upstreamBody["moa_fanout"]).toBeUndefined()
    }

    const split70 = normalizeInferenceRequestBody({
      model: "psionic-qwen4@split@tier:measured-bare-metal",
      extra_body: { model_params_b: 70 },
      messages: [{ role: "user", content: "split query" }]
    })
    expect(split70.ok).toBe(true)
    if (split70.ok) {
      expect(split70.value.explicitSwarmMode).toBe("S2_split")
      expect(split70.value.modelParamsB).toBe(70)
      expect(split70.value.minAtLevel).toBe(3)
      expect(split70.value.upstreamTarget).toBe("psionic_fleet")
    }
  })

  it("serves internal USD-only 4-plane TCO & Standby Pylon wakeup status/evaluate routes fail-closed (OO-22 / #14664)", async () => {
    const unconfigured = makeTestHandler({
      env: {},
      fetchImpl: async () => new Response("{}", { status: 200 })
    })
    try {
      const r503 = await unconfigured.handler(
        new Request("https://openagents.test/api/internal/inference/tco-wakeup", { method: "GET" })
      )
      expect(r503.status).toBe(503)
    } finally {
      await unconfigured.dispose()
    }

    const adminSecret = "oa-tco-internal-secret-987654321"
    const configured = makeTestHandler({
      env: {
        OA_INFERENCE_TCO_ADMIN_SECRET: adminSecret,
        OA_FLEET_MODEL_MERKLE_ROOT: "merkle-v15-canonical-root"
      },
      fetchImpl: async () => new Response("{}", { status: 200 })
    })
    try {
      const r401 = await configured.handler(
        new Request("https://openagents.test/api/internal/inference/tco-wakeup", {
          method: "GET",
          headers: { authorization: "Bearer wrong-secret" }
        })
      )
      expect(r401.status).toBe(401)

      const evalRes = await configured.handler(
        new Request("https://openagents.test/api/internal/inference/tco-wakeup/evaluate", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-oa-internal-secret": adminSecret
          },
          body: JSON.stringify({
            verifiedWarmPylons: 3,
            weeklyCreditsBilledMicros: 5_000_000_000,
            overrideCloudUtilBps: 7800,
            overrideCloudQueueDepth: 3,
            nodes: [
              {
                nodeId: "owner-local-1",
                plane: "PLANE_0_OWNED",
                activeHours: 168,
                inputUncachedTokens: 10_000_000,
                inputCachedG1Tokens: 30_000_000,
                inputCachedG2Tokens: 5_000_000,
                outputTokens: 6_000_000,
                activeSlots: 2,
                maxSlots: 8,
                queueDepth: 0,
                ttftMs: { p50Ms: 90, p90Ms: 130, p95Ms: 170, p99Ms: 220 },
                itlMs: { p50Ms: 8, p90Ms: 10, p95Ms: 12, p99Ms: 15 }
              },
              {
                nodeId: "oa-serve-asia",
                plane: "PLANE_2_CLOUD_TPU",
                hardwareSku: "tpu-v6e-8",
                activeHours: 168,
                v2TrainingOffsetMicros: 3_000_000_000,
                inputUncachedTokens: 120_000_000,
                inputCachedG1Tokens: 500_000_000,
                inputCachedG2Tokens: 150_000_000,
                outputTokens: 100_000_000,
                activeSlots: 100,
                maxSlots: 128,
                queueDepth: 3,
                ttftMs: { p50Ms: 150, p90Ms: 280, p95Ms: 360, p99Ms: 650 },
                itlMs: { p50Ms: 10, p90Ms: 15, p95Ms: 19, p99Ms: 24 }
              },
              {
                nodeId: "pylon-swarm-pool",
                plane: "PLANE_3_PYLON_SWARM",
                hardwareSku: "pylon-swarm-node",
                activeHours: 168,
                grossSpendMicros: 80_000_000,
                inputUncachedTokens: 30_000_000,
                inputCachedG1Tokens: 60_000_000,
                inputCachedG2Tokens: 10_000_000,
                outputTokens: 60_000_000,
                activeSlots: 10,
                maxSlots: 32,
                queueDepth: 0,
                ttftMs: { p50Ms: 220, p90Ms: 390, p95Ms: 470, p99Ms: 560 },
                itlMs: { p50Ms: 11, p90Ms: 16, p95Ms: 20, p99Ms: 26 }
              }
            ]
          })
        })
      )
      expect(evalRes.status).toBe(200)
      const evalText = await evalRes.text()
      expect(evalText).not.toMatch(/\b(sats?|bitcoin|lightning|btc|msats?|wallet)\b/i)
      const evalJson = JSON.parse(evalText) as {
        currency: string
        wakeup: { action: string; armed: boolean; latestBeacon: { kind: number; signatureVerified: boolean } | null }
        burstCapacity: { decision: string; flexStartTriggered: boolean }
        report: { totals: { unattributedSpendMicros: number } }
      }
      expect(evalJson.currency).toBe("USD")
      expect(evalJson.wakeup.action).toBe("armed_emit")
      expect(evalJson.wakeup.armed).toBe(true)
      expect(evalJson.wakeup.latestBeacon?.kind).toBe(31991)
      expect(evalJson.wakeup.latestBeacon?.signatureVerified).toBe(true)
      expect(evalJson.burstCapacity.decision).toBe("wake_pylons_first")
      expect(evalJson.burstCapacity.flexStartTriggered).toBe(false)
      expect(evalJson.report.totals.unattributedSpendMicros).toBe(0)

      const statusRes = await configured.handler(
        new Request("https://openagents.test/api/internal/inference/tco-wakeup", {
          method: "GET",
          headers: { authorization: `Bearer ${adminSecret}` }
        })
      )
      expect(statusRes.status).toBe(200)
      const statusText = await statusRes.text()
      expect(statusText).not.toMatch(/\b(sats?|bitcoin|lightning|btc|msats?|wallet)\b/i)
      const statusJson = JSON.parse(statusText) as {
        currency: string
        wakeup: { armed: boolean; beaconEmitCount: number }
        report: { totals: { unattributedSpendMicros: number } } | null
      }
      expect(statusJson.currency).toBe("USD")
      expect(statusJson.wakeup.armed).toBe(true)
      expect(statusJson.wakeup.beaconEmitCount).toBe(1)
      expect(statusJson.report?.totals.unattributedSpendMicros).toBe(0)
    } finally {
      await configured.dispose()
    }
  })

  it("aborts in-flight upstream Vertex fetch when client disconnects before response headers (#14996)", async () => {
    let upstreamSignalAborted = false
    let notifyUpstreamStarted!: () => void
    const upstreamStarted = new Promise<void>((resolve) => {
      notifyUpstreamStarted = resolve
    })

    const fetchImpl: typeof fetch = (async (_input, init) => {
      notifyUpstreamStarted()
      return await new Promise<Response>((_resolve, reject) => {
        const sig = init?.signal
        if (sig?.aborted) {
          upstreamSignalAborted = true
          reject(new DOMException("The operation was aborted.", "AbortError"))
          return
        }
        sig?.addEventListener(
          "abort",
          () => {
            upstreamSignalAborted = true
            reject(new DOMException("The operation was aborted.", "AbortError"))
          },
          { once: true }
        )
      })
    }) as typeof fetch

    const configured = makeTestHandler({
      env: {
        OA_INFERENCE_URL:
          "https://aiplatform.us.rep.googleapis.com/v1/projects/test-proj/locations/us/endpoints/openapi/chat/completions",
        OA_INFERENCE_TOKEN: "vertex-static-test-token"
      },
      fetchImpl
    })

    try {
      const clientAbort = new AbortController()
      const responsePromise = configured.handler(
        new Request("https://openagents.test/api/v1/chat/completions", {
          method: "POST",
          headers: {
            authorization: makeWorkOsBearer(),
            "content-type": "application/json"
          },
          body: JSON.stringify({
            model: "google/gemini-4-carbon",
            reasoning_effort: "xhigh",
            stream: true,
            messages: [{ role: "user", content: "Synthesize plan." }]
          }),
          signal: clientAbort.signal
        })
      )
      responsePromise.catch(() => {})

      await upstreamStarted
      expect(upstreamSignalAborted).toBe(false)

      clientAbort.abort()
      await vi.waitFor(() => {
        expect(upstreamSignalAborted).toBe(true)
      })
    } finally {
      await configured.dispose()
    }
  })
})
