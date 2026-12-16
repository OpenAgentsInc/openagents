import { describe, expect, it } from "vitest"
import { Effect, Stream } from "effect"
import {
  buildPlaygroundCodeSnippet,
  resolvePlaygroundModelSelector,
  type PlaygroundModelSpec
} from "@openagentsinc/ui/showcase"
import {
  createInlineThinkSplitter,
  fetchPlaygroundCheckpoints,
  formatPlaygroundPlaneLabel,
  mapCheckpointRecordToModelSpec,
  mergePlaygroundCheckpoints,
  parsePlaygroundCompletionsSseLine,
  parsePlaygroundSseLine,
  parsePlaygroundTimingHeader,
  streamLivePlaygroundCompletion,
  streamPlaygroundChat,
  streamPlaygroundCompletions,
  type LivePlaygroundStreamEvent
} from "../client/lib/playgroundStream.ts"
import playgroundContent from "../client/content/playground.json" with { type: "json" }
import { INFERENCE_MODEL_MAP } from "../server/routes/inferenceRoutes.ts"
import { parsePlaygroundUrlQuery } from "../client/pages/PlaygroundPage.ts"

describe("playgroundStream", () => {
  it("parses Psionic Qwen 4 reasoning_content, content, usage, and [DONE] SSE lines", () => {
    expect(parsePlaygroundSseLine("")).toBeNull()
    expect(parsePlaygroundSseLine(": keepalive")).toBeNull()
    expect(parsePlaygroundSseLine("data: [DONE]")).toEqual({ done: true })

    const think = parsePlaygroundSseLine(
      'data: {"id":"c1","model":"qwen4-35b-a3b","choices":[{"index":0,"delta":{"reasoning_content":"Step 1."}}]}'
    )
    expect(think).toEqual({ model: "qwen4-35b-a3b", reasoning: "Step 1." })

    const answer = parsePlaygroundSseLine(
      'data: {"id":"c1","model":"qwen4-35b-a3b","choices":[{"index":0,"delta":{"content":"Hello!"}}],"usage":{"prompt_tokens":12,"completion_tokens":4}}'
    )
    expect(answer).toEqual({
      model: "qwen4-35b-a3b",
      content: "Hello!",
      promptTokens: 12,
      completionTokens: 4
    })
  })

  it("parses /v1/completions SSE text deltas and per-token logprobs (legacy and content shapes)", () => {
    const legacy = parsePlaygroundCompletionsSseLine(
      'data: {"id":"cmpl-1","model":"inkling-2-mini-base","choices":[{"index":0,"text":"fn main","logprobs":{"tokens":["fn"," main"],"token_logprobs":[-0.12,-0.05],"top_logprobs":[{"fn":-0.12,"pub":-2.1},{" main":-0.05}]}}]}'
    )
    expect(legacy).toEqual({
      model: "inkling-2-mini-base",
      content: "fn main",
      logprobs: [
        {
          token: "fn",
          logprob: -0.12,
          topLogprobs: [
            { token: "fn", logprob: -0.12 },
            { token: "pub", logprob: -2.1 }
          ]
        },
        {
          token: " main",
          logprob: -0.05,
          topLogprobs: [{ token: " main", logprob: -0.05 }]
        }
      ]
    })

    const newer = parsePlaygroundCompletionsSseLine(
      'data: {"id":"cmpl-2","model":"inkling-2-mini-base","choices":[{"index":0,"text":"()","logprobs":{"content":[{"token":"()","logprob":-0.01,"top_logprobs":[{"token":"()","logprob":-0.01}]}]}}],"usage":{"prompt_tokens":4,"completion_tokens":3}}'
    )
    expect(newer).toEqual({
      model: "inkling-2-mini-base",
      content: "()",
      logprobs: [
        {
          token: "()",
          logprob: -0.01,
          topLogprobs: [{ token: "()", logprob: -0.01 }]
        }
      ],
      promptTokens: 4,
      completionTokens: 3
    })
  })

  it("streams live SSE deltas, web_search, multimodal image_url, and X-OA-Playground-ZDR header from /api/v1/chat/completions", async () => {
    const encoder = new TextEncoder()
    const sseChunks = [
      'data: {"id":"1","model":"qwen4-35b-a3b","choices":[{"index":0,"delta":{"reasoning_content":"Think"}}]}\n\n',
      'data: {"id":"1","model":"qwen4-35b-a3b","choices":[{"index":0,"delta":{"content":"Hello "}}]}\n\n',
      'data: {"id":"1","model":"qwen4-35b-a3b","choices":[{"index":0,"delta":{"content":"world"}}],"usage":{"prompt_tokens":8,"completion_tokens":6}}\n\n',
      "data: [DONE]\n\n"
    ]

    let capturedBody: Record<string, unknown> | null = null
    let capturedHeaders: Record<string, string> | null = null
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of sseChunks) {
            controller.enqueue(encoder.encode(chunk))
          }
          controller.close()
        }
      })
      return new Response(body, {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "x-oa-backend": "oa-conf-h100-us-1",
          "x-openagents-tee": "tdx+h100-cc",
          "x-openagents-served-tier": "tee",
          "x-oa-playground-zdr": "1"
        }
      })
    }

    const events = await Effect.runPromise(
      Stream.runCollect(
        streamPlaygroundChat({
          model: "inkling-2-mini-64k",
          reasoningEffort: "high",
          maxTokens: 4096,
          webSearch: true,
          messages: [
            { role: "system", content: "Be concise." },
            {
              role: "user",
              content: [
                { type: "text", text: "Describe this screenshot." },
                { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }
              ]
            }
          ],
          fetchImpl: mockFetch
        })
      )
    )

    const bodyObj = capturedBody as Record<string, unknown> | null
    const headersObj = capturedHeaders as Record<string, string> | null
    expect(headersObj?.["x-oa-playground-zdr"]).toBe("1")
    expect(headersObj?.["x-openagents-zdr"]).toBe("1")
    expect(bodyObj).toMatchObject({
      model: "inkling-2-mini-64k",
      reasoning_effort: "high",
      max_tokens: 4096,
      web_search: true,
      stream: true,
      store: false,
      zdr: true,
      cache_prompt: false
    })
    const sentMessages = bodyObj?.["messages"] as ReadonlyArray<{ content: unknown }> | undefined
    expect(Array.isArray(sentMessages?.[1]?.content)).toBe(true)

    const arr = Array.from(events) as ReadonlyArray<LivePlaygroundStreamEvent>
    expect(arr[0]).toEqual({
      _tag: "Headers",
      backendId: "oa-conf-h100-us-1",
      tee: true,
      planeLabel: "Plane 1 TEE",
      servedTier: "tee"
    })
    const reasoning = arr
      .filter((e): e is Extract<LivePlaygroundStreamEvent, { _tag: "Delta" }> => e._tag === "Delta")
      .map((e) => e.reasoning ?? "")
      .join("")
    const content = arr
      .filter((e): e is Extract<LivePlaygroundStreamEvent, { _tag: "Delta" }> => e._tag === "Delta")
      .map((e) => e.content ?? "")
      .join("")
    expect(reasoning).toBe("Think")
    expect(content).toBe("Hello world")

    const done = arr.find((e) => e._tag === "Done")
    expect(done?._tag).toBe("Done")
    if (done?._tag === "Done") {
      expect(done.tee).toBe(true)
      expect(done.backendId).toBe("oa-conf-h100-us-1")
      expect(done.completionTokens).toBe(6)
    }
  })

  it("streams /api/v1/completions SSE deltas, logprobs, sampling params, and X-OA-Playground-ZDR header", async () => {
    const encoder = new TextEncoder()
    const sseChunks = [
      'data: {"id":"cmpl-1","model":"inkling-2-mini-base","choices":[{"index":0,"text":"int main(","logprobs":{"tokens":["int"," main("],"token_logprobs":[-0.08,-0.02]}}]}\n\n',
      'data: {"id":"cmpl-1","model":"inkling-2-mini-base","choices":[{"index":0,"text":"void) {}"}],"usage":{"prompt_tokens":6,"completion_tokens":5}}\n\n',
      "data: [DONE]\n\n"
    ]

    let capturedUrl = ""
    let capturedBody: Record<string, unknown> | null = null
    let capturedHeaders: Record<string, string> | null = null
    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input)
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of sseChunks) {
            controller.enqueue(encoder.encode(chunk))
          }
          controller.close()
        }
      })
      return new Response(body, {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "x-oa-backend": "oa-inkling-base-1"
        }
      })
    }

    const events = await Effect.runPromise(
      Stream.runCollect(
        streamPlaygroundCompletions({
          model: "inkling-2-mini-base",
          prompt: "// C11 hello world\n",
          temperature: 0.4,
          topP: 0.9,
          maxTokens: 1024,
          stop: ["\n\n", "EOF"],
          logprobs: 5,
          fetchImpl: mockFetch
        })
      )
    )

    expect(capturedUrl).toBe("/api/v1/completions")
    const cmplHeaders = capturedHeaders as Record<string, string> | null
    expect(cmplHeaders?.["x-oa-playground-zdr"]).toBe("1")
    expect(cmplHeaders?.["x-openagents-zdr"]).toBe("1")
    expect(capturedBody).toMatchObject({
      model: "inkling-2-mini-base",
      prompt: "// C11 hello world\n",
      stream: true,
      store: false,
      zdr: true,
      cache_prompt: false,
      temperature: 0.4,
      top_p: 0.9,
      max_tokens: 1024,
      stop: ["\n\n", "EOF"],
      logprobs: 5
    })

    const arr = Array.from(events) as ReadonlyArray<LivePlaygroundStreamEvent>
    const deltas = arr.filter(
      (e): e is Extract<LivePlaygroundStreamEvent, { _tag: "Delta" }> => e._tag === "Delta"
    )
    expect(deltas.map((d) => d.content ?? "").join("")).toBe("int main(void) {}")
    expect(deltas[0]?.logprobs).toEqual([
      { token: "int", logprob: -0.08 },
      { token: " main(", logprob: -0.02 }
    ])
  })

  it("maps HTTP 401 and 402 (balance_required / credits_exhausted_or_expired) responses to structured error events", async () => {
    const runWithStatus = async (status: number, body: object) => {
      const mockFetch: typeof fetch = async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" }
        })
      const events = await Effect.runPromise(
        Stream.runCollect(
          streamLivePlaygroundCompletion({
            model: "confidential/psionic-qwen4",
            messages: [{ role: "user", content: "hi" }],
            fetchImpl: mockFetch
          })
        )
      )
      return Array.from(events)
    }

    const unauth = await runWithStatus(401, { error: "Unauthorized", code: "unauthenticated" })
    expect(unauth).toEqual([
      {
        _tag: "Failed",
        status: 401,
        code: "unauthenticated",
        message: "Log in to run live model inference.",
        actionLabel: "Log in",
        actionHref: "/login"
      }
    ])

    const depleted = await runWithStatus(402, {
      error: "Your OpenAgents credit balance is $0.00.",
      code: "balance_required"
    })
    expect(depleted).toEqual([
      {
        _tag: "Failed",
        status: 402,
        code: "balance_required",
        message: "Your OpenAgents credit balance is $0.00.",
        actionLabel: "Add credits",
        actionHref: "/settings/billing"
      }
    ])
  })

  it("fetches, maps, and merges live GET /api/v1/checkpoints while preserving defaults when offline", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          orgId: "org_123",
          checkpoints: [
            {
              id: "ckpt:inkling2-agent-q-preview",
              orgId: "stock",
              name: "Inkling-2-Mini Agent Q Preview",
              baseModel: "inkling-2-mini",
              modelFamily: "inkling2_mini",
              mode: "chat",
              rank: 32,
              quarantineStatus: "verified",
              source: "stock"
            },
            {
              id: "ckpt:inkling2-base-coax-sft",
              orgId: "org_123",
              name: "Coax Base SFT",
              baseModel: "inkling-2-mini-base",
              modelFamily: "inkling2_mini_base",
              mode: "completions",
              rank: 16,
              quarantineStatus: "verified",
              source: "org_registered"
            },
            {
              id: "ckpt:blocked",
              orgId: "org_123",
              name: "Quarantined Adapter",
              baseModel: "inkling-2-mini",
              mode: "chat",
              rank: 8,
              quarantineStatus: "quarantined",
              source: "org_registered"
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )

    const live = await Effect.runPromise(fetchPlaygroundCheckpoints({ fetchImpl: mockFetch }))
    expect(live).toHaveLength(2)
    expect(live[0]).toMatchObject({
      id: "ckpt:inkling2-agent-q-preview",
      source: "checkpoint",
      mode: "chat",
      provider: "OpenAgents Checkpoint",
      subtitle: "inkling-2-mini · r32",
      supportsReasoning: true
    })
    expect(live[1]).toMatchObject({
      id: "ckpt:inkling2-base-coax-sft",
      source: "checkpoint",
      mode: "completions",
      provider: "Org Checkpoint",
      context: "512K",
      supportsReasoning: false
    })

    const defaults: ReadonlyArray<PlaygroundModelSpec> = [
      {
        id: "inkling-2-mini-64k",
        name: "Inkling 2 Mini",
        source: "base",
        mode: "chat",
        provider: "OpenAgents Cloud",
        subtitle: "64K · Free",
        context: "64K",
        price: "Free",
        inputs: "Text · Image",
        speed: "185 tok/s",
        supportsReasoning: true
      },
      {
        id: "qwen4-35b-a3b-q4km",
        name: "Qwen4 Local",
        source: "checkpoint",
        provider: "Local",
        subtitle: "32.9 GB",
        context: "256K",
        price: "$0.00",
        inputs: "Text",
        speed: "60 tok/s",
        supportsReasoning: true
      }
    ]

    const merged = mergePlaygroundCheckpoints(defaults, live)
    expect(merged.map((m) => m.id)).toEqual([
      "inkling-2-mini-64k",
      "ckpt:inkling2-agent-q-preview",
      "ckpt:inkling2-base-coax-sft",
      "qwen4-35b-a3b-q4km"
    ])

    const offline = await Effect.runPromise(
      fetchPlaygroundCheckpoints({
        fetchImpl: async () => new Response("Unauthorized", { status: 401 })
      })
    )
    expect(offline).toEqual([])
    expect(mergePlaygroundCheckpoints(defaults, offline).map((m) => m.id)).toEqual([
      "inkling-2-mini-64k",
      "qwen4-35b-a3b-q4km"
    ])

    const mapped = mapCheckpointRecordToModelSpec({
      id: "ckpt:custom",
      name: "Custom",
      baseModel: "psionic-qwen4",
      mode: "chat",
      rank: 64,
      source: "company_alignment"
    })
    expect(mapped.provider).toBe("Company Alignment LoRA")
  })

  it("generates mode-aware View code snippets for /api/v1/completions and /api/v1/chat/completions with ZDR header", () => {
    const completionsCurl = buildPlaygroundCodeSnippet({
      lang: "curl",
      modelId: "ckpt:inkling2-base-coax-sft",
      mode: "completions",
      supportsReasoning: false,
      systemPrompt: "",
      reasoningIdx: 4,
      maxTokensIdx: 1,
      webSearch: false,
      temperature: 0.4,
      topP: 0.9,
      stopSequences: "\\n\\n, END",
      logprobsEnabled: true,
      lastUserText: "fn fib(n: u32) -> u32 {"
    })
    expect(completionsCurl.code).toContain("https://openagents.com/api/v1/completions")
    expect(completionsCurl.code).toContain('X-OA-Playground-ZDR: 1')
    expect(completionsCurl.code).toContain('"model": "ckpt:inkling2-base-coax-sft"')
    expect(completionsCurl.code).toContain('"temperature": 0.4')
    expect(completionsCurl.code).toContain('"top_p": 0.9')
    expect(completionsCurl.code).toContain('"max_tokens": 4096')
    expect(completionsCurl.code).toContain('"logprobs": 5')

    const chatTs = buildPlaygroundCodeSnippet({
      lang: "ts",
      modelId: "inkling-2-mini-64k",
      mode: "chat",
      supportsReasoning: true,
      systemPrompt: "Be brief.",
      reasoningIdx: 4,
      maxTokensIdx: 0,
      webSearch: true,
      temperature: 0.7,
      topP: 0.95,
      stopSequences: "",
      logprobsEnabled: false,
      lastUserText: "Latest news"
    })
    expect(chatTs.code).toContain("client.chat.completions.create")
    expect(chatTs.code).toContain('"X-OA-Playground-ZDR": "1"')
    expect(chatTs.code).toContain('model: "inkling-2-mini-64k"')
    expect(chatTs.code).toContain('reasoning_effort: "high"')
    expect(chatTs.code).toContain("web_search: true")

    const teeCurl = buildPlaygroundCodeSnippet({
      lang: "curl",
      modelId: "psionic-qwen4",
      plane: "tee",
      mode: "chat",
      supportsReasoning: true,
      systemPrompt: "",
      reasoningIdx: 4,
      maxTokensIdx: 4,
      webSearch: false,
      temperature: 0.7,
      topP: 0.95,
      stopSequences: "",
      logprobsEnabled: false,
      lastUserText: "Verify TEE"
    })
    expect(teeCurl.code).toContain('"model": "psionic-qwen4@tier:tee"')
  })

  it("parses X-OA-Timing headers and routes 4-plane selectors (@private, @tier:tee, @tier:tpu, @tier:swarm, @moa)", async () => {
    expect(resolvePlaygroundModelSelector("psionic-qwen4", "auto")).toBe("psionic-qwen4")
    expect(resolvePlaygroundModelSelector("psionic-qwen4", "private")).toBe("psionic-qwen4@private")
    expect(resolvePlaygroundModelSelector("psionic-qwen4", "tee")).toBe("psionic-qwen4@tier:tee")
    expect(resolvePlaygroundModelSelector("psionic-qwen4", "tpu")).toBe("psionic-qwen4@tier:tpu")
    expect(resolvePlaygroundModelSelector("psionic-qwen4", "swarm")).toBe("psionic-qwen4@tier:swarm")
    expect(resolvePlaygroundModelSelector("psionic-qwen4", "moa")).toBe("psionic-qwen4@moa")

    expect(
      parsePlaygroundTimingHeader("plane=3,backend=pylon-rtx6000-1,suite=0x0301,tier=tee-gpu")
    ).toEqual({
      plane: 3,
      backendId: "pylon-rtx6000-1",
      tier: "tee-gpu"
    })
    expect(
      formatPlaygroundPlaneLabel({ plane: 0, tee: false })
    ).toBe("Plane 0 Local")
    expect(
      formatPlaygroundPlaneLabel({ plane: 2, tee: false })
    ).toBe("Plane 2 TPU")
    expect(
      formatPlaygroundPlaneLabel({ plane: 3, tee: false, mode: "mesh-moa" })
    ).toBe("Plane 3 MoA")

    let sentModel = ""
    let sentMinTier: string | undefined
    const mockFetch: typeof fetch = async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      sentModel = String(parsed["model"] ?? "")
      const headers = (init?.headers ?? {}) as Record<string, string>
      sentMinTier = headers["x-openagents-min-tier"]
      return new Response(
        JSON.stringify({
          id: "c-plane3",
          model: "psionic-qwen4",
          choices: [{ index: 0, message: { role: "assistant", content: "Verified." } }],
          usage: { prompt_tokens: 4, completion_tokens: 2 }
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-oa-timing": "plane=3,backend=pylon-attested-at3,mode=mesh-moa",
            "x-openagents-served-tier": "bare-metal"
          }
        }
      )
    }

    const moaEvents = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          streamPlaygroundChat({
            model: "psionic-qwen4",
            plane: "moa",
            messages: [{ role: "user", content: "Consensus check" }],
            fetchImpl: mockFetch
          })
        )
      )
    )
    expect(sentModel).toBe("psionic-qwen4@moa")
    expect(sentMinTier).toBeUndefined()
    expect(moaEvents[0]).toEqual({
      _tag: "Headers",
      backendId: "pylon-attested-at3",
      tee: false,
      plane: 3,
      planeLabel: "Plane 3 MoA",
      servedTier: "bare-metal"
    })

    await Effect.runPromise(
      Stream.runCollect(
        streamPlaygroundChat({
          model: "psionic-qwen4",
          plane: "tee",
          messages: [{ role: "user", content: "TEE check" }],
          fetchImpl: mockFetch
        })
      )
    )
    expect(sentModel).toBe("psionic-qwen4@tier:tee")
    expect(sentMinTier).toBe("tee")
  })

  it("hydrates ?model= and ?tier= URL query parameters for Forge and swarm deep links", () => {
    const models: ReadonlyArray<PlaygroundModelSpec> = [
      {
        id: "confidential/psionic-qwen4",
        name: "Psionic Qwen 4",
        source: "base",
        provider: "OpenAgents",
        subtitle: "1M",
        context: "1M",
        price: "Standard",
        inputs: "Text",
        speed: "111 tok/s",
        supportsReasoning: true
      },
      {
        id: "qwen4-35b-a3b-q4km",
        name: "Qwen4 Local",
        source: "checkpoint",
        provider: "Local",
        subtitle: "32.9 GB",
        context: "256K",
        price: "$0.00",
        inputs: "Text",
        speed: "60 tok/s",
        supportsReasoning: true
      }
    ]

    expect(parsePlaygroundUrlQuery("?model=ckpt:abc&tier=tee", models)).toEqual({
      sourceTab: "checkpoint",
      selectedModelId: "ckpt:abc",
      plane: "tee"
    })
    expect(parsePlaygroundUrlQuery("?model=qwen4-35b-a3b-q4km&tier=private", models)).toEqual({
      sourceTab: "checkpoint",
      selectedModelId: "qwen4-35b-a3b-q4km",
      plane: "private"
    })
    expect(parsePlaygroundUrlQuery("?tier=moa", models)).toEqual({
      sourceTab: "base",
      selectedModelId: "confidential/psionic-qwen4",
      plane: "moa"
    })
    expect(parsePlaygroundUrlQuery("?model=parakeet-tdt-0.6b-v3", models)).toEqual({
      sourceTab: "base",
      selectedModelId: "confidential/psionic-qwen4",
      plane: "auto"
    })
  })

  it("ensures every model in playground.json is routable in INFERENCE_MODEL_MAP with truthful Text / Text · Image modality badges and zero ASR-only chat entries", () => {
    const models = playgroundContent.models as ReadonlyArray<PlaygroundModelSpec>
    const checkpoints = models.filter((m) => m.source === "checkpoint")
    expect(checkpoints.length).toBeGreaterThanOrEqual(4)
    expect(checkpoints[0]?.id).toBe("qwen4-35b-a3b-q4km")

    expect(
      models.some((m) => m.id === "openagents/psionic-deepseek-v41-1214-uncensored")
    ).toBe(true)

    for (const m of models) {
      expect(m.inputs.toLowerCase()).not.toBe("audio")
      expect(m.id).not.toBe("parakeet-tdt-0.6b-v3")
      if (m.id.startsWith("opencode/")) {
        expect(m.provider).toBe("OpenCode API")
        expect(m.supportsReasoning).toBe(true)
        expect(m.inputs).toBe("Text · Image")
        continue
      }
      expect(INFERENCE_MODEL_MAP[m.id.toLowerCase()]).toBeDefined()
      if (
        m.mode === "completions" ||
        m.id === "inkling-2-mini-base" ||
        m.id === "openagents/psionic-deepseek-v41-1214" ||
        m.id === "openagents/psionic-deepseek-v41-1214-uncensored" ||
        m.id === "openagents/psionic-deepseek-v41-1214-confidential" ||
        m.id === "openagents/psionic-deepseek-v41-1214-maya-confidential" ||
        m.id === "psionic-deepseek-v41-1214" ||
        m.id === "psionic-deepseek-v41-1214-uncensored" ||
        m.id === "openagents/psionic-deepseek-v41" ||
        m.id === "psionic-deepseek-v41"
      ) {
        expect(m.inputs).toBe("Text")
      } else {
        expect(m.inputs).toBe("Text · Image")
      }
    }
  })

  it("routes opencode/* models through /api/playground/opencode/chat/completions with x-opencode-api-key and bare wire model ID", async () => {
    let capturedUrl = ""
    let capturedHeaders: Record<string, string> = {}
    let capturedBody: Record<string, unknown> = {}

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input)
      const h = new Headers(init?.headers)
      capturedHeaders = Object.fromEntries(h.entries())
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      const encoder = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'data: {"choices":[{"delta":{"reasoning_content":"fast plan","content":"ULTRA_OK"}}]}\n\ndata: [DONE]\n\n'
            )
          )
          controller.close()
        }
      })
      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/event-stream",
          "x-oa-backend": "opencode"
        }
      })
    }

    const events = await Effect.runPromise(
      Stream.runCollect(
        streamPlaygroundChat({
          model: "opencode/deepseek-v4.1-flash-ultra-fast",
          opencodeApiKey: "oc_sk_unit_test_key",
          sessionId: "ses_pg_test_1",
          reasoningEffort: "high",
          messages: [{ role: "user", content: "hi" }],
          fetchImpl: mockFetch
        })
      )
    )

    expect(capturedUrl).toBe("/api/playground/opencode/chat/completions")
    expect(capturedHeaders["x-opencode-api-key"]).toBe("oc_sk_unit_test_key")
    expect(capturedHeaders["x-opencode-session"]).toBe("ses_pg_test_1")
    expect(capturedBody["model"]).toBe("deepseek-v4.1-flash-ultra-fast")
    expect(capturedBody["reasoning_effort"]).toBe("high")

    const list = Array.from(events)
    expect(list.some((e) => e._tag === "Headers" && e.backendId === "opencode")).toBe(true)
    expect(
      list.some((e) => e._tag === "Delta" && e.content === "ULTRA_OK" && e.reasoning === "fast plan")
    ).toBe(true)
    expect(list.some((e) => e._tag === "Done")).toBe(true)

    const authFailEvents = await Effect.runPromise(
      Stream.runCollect(
        streamPlaygroundChat({
          model: "opencode/deepseek-v4.1-flash-ultra-fast",
          opencodeApiKey: "oc_sk_bad",
          messages: [{ role: "user", content: "hi" }],
          fetchImpl: async () =>
            new Response(
              JSON.stringify({ error: "Invalid API key", code: "invalid_opencode_api_key" }),
              { status: 401, headers: { "content-type": "application/json" } }
            )
        })
      )
    )
    const failed = Array.from(authFailEvents).find((e) => e._tag === "Failed")
    expect(failed?._tag).toBe("Failed")
    if (failed?._tag === "Failed") {
      expect(failed.message).toBe("Invalid OpenCode API key.")
      expect(failed.actionHref).toBeUndefined()
    }

    const models = playgroundContent.models as ReadonlyArray<PlaygroundModelSpec>
    expect(parsePlaygroundUrlQuery("?model=deepseek-v4.1-flash-ultra-fast", models)).toMatchObject({
      sourceTab: "base",
      selectedModelId: "opencode/deepseek-v4.1-flash-ultra-fast"
    })
    expect(parsePlaygroundUrlQuery("?model=flash-ultra", models)).toMatchObject({
      sourceTab: "base",
      selectedModelId: "opencode/deepseek-v4.1-flash-ultra-fast"
    })

    const snippet = buildPlaygroundCodeSnippet({
      lang: "ts",
      modelId: "opencode/deepseek-v4.1-flash-ultra-fast",
      mode: "chat",
      supportsReasoning: true,
      systemPrompt: "",
      reasoningIdx: 3,
      maxTokensIdx: 4,
      webSearch: false,
      temperature: 0.7,
      topP: 0.95,
      stopSequences: "",
      logprobsEnabled: false,
      lastUserText: "hello"
    })
    expect(snippet.code).toContain("https://opencode.ai/inference/openai/v1")
    expect(snippet.code).toContain("OPENCODE_API_KEY")
    expect(snippet.code).toContain('"deepseek-v4.1-flash-ultra-fast"')
  })

  it("streams inline <think>...</think> tokens live into reasoning across arbitrary chunk splits", () => {
    const splitter = createInlineThinkSplitter()
    const chunks = ["<thi", "nk>Step ", "1: check ", "repos.</th", "ink>Here ", "are your repos."]
    const reasoningDeltas: Array<string> = []
    const contentDeltas: Array<string> = []
    for (const c of chunks) {
      const out = splitter.push(c)
      if (out.reasoning.length > 0) reasoningDeltas.push(out.reasoning)
      if (out.content.length > 0) contentDeltas.push(out.content)
    }
    const tail = splitter.flush()
    if (tail.reasoning.length > 0) reasoningDeltas.push(tail.reasoning)
    if (tail.content.length > 0) contentDeltas.push(tail.content)

    expect(reasoningDeltas.length).toBeGreaterThanOrEqual(3)
    expect(reasoningDeltas.join("")).toBe("Step 1: check repos.")
    expect(contentDeltas.join("")).toBe("Here are your repos.")
  })
})
