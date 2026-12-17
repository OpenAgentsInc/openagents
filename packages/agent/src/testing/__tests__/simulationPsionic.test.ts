import { describe, expect, it } from "vitest"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import { HttpClient, HttpClientError, HttpClientRequest } from "effect/http"
import {
  extractQwen4ToolParamTypes,
  parsePsionicQwen4SseStatusLine,
  wrapPsionicQwen4ResponseForToolCalls,
  type PsionicQwen4SseStatus
} from "../../providers/qwen4XmlToolCalls.ts"
import {
  CHAT_COMPLETIONS_PATH,
  DEFAULT_PSIONIC_BASE_URL,
  SimulatedPsionicSse,
  SimulationNetwork
} from "../index.ts"

async function readAllSseText(res: Response): Promise<string> {
  if (!res.body) return ""
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let out = ""
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) out += decoder.decode(value, { stream: true })
  }
  out += decoder.decode()
  return out
}

function parseSseJsonPayloads(rawSse: string): ReadonlyArray<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  for (const line of rawSse.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue
    const payload = line.slice(5).trim()
    if (payload.length === 0 || payload === "[DONE]") continue
    out.push(JSON.parse(payload) as Record<string, unknown>)
  }
  return out
}

describe("SimulationNetwork & SimulatedPsionicSse (#14799)", () => {
  it("logs Clock-stamped matched routes and denies unregistered HTTP destinations via TransportError", async () => {
    const fixedMillis = 1_765_000_123_456
    const fixedClock: Clock.Clock = {
      ...Clock.Clock.defaultValue(),
      currentTimeMillisUnsafe: () => fixedMillis,
      currentTimeMillis: Effect.succeed(fixedMillis),
      currentTimeNanosUnsafe: () => BigInt(fixedMillis) * 1_000_000n,
      currentTimeNanos: Effect.succeed(BigInt(fixedMillis) * 1_000_000n)
    }

    const program = Effect.gen(function* () {
      const run = yield* SimulationNetwork.make([
        SimulationNetwork.json("GET", `${DEFAULT_PSIONIC_BASE_URL}/models`, {
          object: "list",
          data: [{ id: "local/pq4a" }]
        })
      ])

      const okRes = yield* run.client.execute(
        HttpClientRequest.get(`${DEFAULT_PSIONIC_BASE_URL}/models`)
      )
      const okJson = yield* okRes.json

      const deniedExit = yield* Effect.exit(
        run.client.execute(HttpClientRequest.post("https://unregistered.invalid/v1/chat/completions"))
      )

      const entries = yield* run.log()
      return { okStatus: okRes.status, okJson, deniedExit, entries }
    }).pipe(Effect.provide(Layer.succeed(Clock.Clock, fixedClock)))

    const result = await Effect.runPromise(program)
    expect(result.okStatus).toBe(200)
    expect(result.okJson).toEqual({ object: "list", data: [{ id: "local/pq4a" }] })
    expect(Exit.isFailure(result.deniedExit)).toBe(true)

    if (Exit.isFailure(result.deniedExit)) {
      const pretty = String(result.deniedExit.cause)
      expect(pretty).toContain("Simulation denied unregistered network destination")
    }

    expect(result.entries).toHaveLength(2)
    expect(result.entries[0]).toMatchObject({
      time: fixedMillis,
      method: "GET",
      url: `${DEFAULT_PSIONIC_BASE_URL}/models`,
      matched: true
    })
    expect(result.entries[1]).toMatchObject({
      time: fixedMillis,
      method: "POST",
      url: "https://unregistered.invalid/v1/chat/completions",
      matched: false
    })

    // Verify Layer constructor and fetch bridge also reject unregistered URLs
    const sim = SimulationNetwork.makeSync([
      SimulationNetwork.json("GET", `${DEFAULT_PSIONIC_BASE_URL}/health`, { ok: true })
    ])
    const healthRes = await sim.fetch(`${DEFAULT_PSIONIC_BASE_URL}/health`)
    expect(healthRes.status).toBe(200)
    await expect(sim.fetch("http://127.0.0.1:9999/unregistered")).rejects.toThrow(
      /Simulation denied unregistered network destination/
    )

    const layerCheck = await Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient
        return yield* Effect.exit(client.get("http://127.0.0.1:9998/nope"))
      }).pipe(Effect.provide(SimulationNetwork.layer([])))
    )
    expect(Exit.isFailure(layerCheck)).toBe(true)
    expect(HttpClientError.isHttpClientError).toBeDefined()
  })

  it("streams OpenAI JSON deltas, : oa-status comments, and chunk-split <think> blocks over 127.0.0.1:8093/v1", async () => {
    const controller = SimulatedPsionicSse.createController()
    controller.enqueue({
      kind: "sse",
      events: [
        {
          type: "oaStatus",
          phase: "prefill",
          detail: "kv_reuse",
          promptTokens: 512,
          cachedTokens: 480,
          prefillDone: 480,
          prefillTotal: 512,
          prefillTps: 8400
        },
        {
          type: "thinkBlock",
          thinking: "Check prefix invariant and tool surface.",
          afterText: "Prefix verified.",
          chunkSize: 5
        },
        {
          type: "toolInputStart",
          index: 0,
          id: "call_read_1",
          name: "read"
        },
        {
          type: "toolInputDelta",
          index: 0,
          text: '{"filePath":'
        },
        {
          type: "toolInputDelta",
          index: 0,
          text: '"src/index.ts"}'
        },
        {
          type: "usage",
          promptTokens: 512,
          completionTokens: 42,
          cachedTokens: 480,
          decodeTokPerSec: 94.5,
          ttftMs: 68,
          avgAccept: 3.1
        },
        {
          type: "finish",
          reason: "tool-calls"
        }
      ]
    })

    const net = SimulationNetwork.makeSync(controller.routes())
    const observedStatuses: Array<PsionicQwen4SseStatus> = []

    const rawRes = await net.fetch(`${DEFAULT_PSIONIC_BASE_URL}${CHAT_COMPLETIONS_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "local/pq4a",
        stream: true,
        messages: [{ role: "user", content: "Inspect src/index.ts" }]
      })
    })
    expect(rawRes.status).toBe(200)

    const wrapped = wrapPsionicQwen4ResponseForToolCalls(rawRes, {
      onStatus: (st) => observedStatuses.push(st)
    })
    const sseText = await readAllSseText(wrapped)
    expect(sseText).toContain("data: [DONE]")
    expect(observedStatuses).toEqual([
      {
        phase: "prefill",
        detail: "kv_reuse",
        promptTokens: 512,
        cachedTokens: 480,
        prefillDone: 480,
        prefillTotal: 512,
        prefillTps: 8400
      }
    ])

    // Direct status comment parser check
    expect(
      parsePsionicQwen4SseStatusLine(': oa-status {"phase":"decode","cached_tokens":480}')
    ).toEqual({
      phase: "decode",
      cachedTokens: 480
    })

    const payloads = parseSseJsonPayloads(sseText)
    const reconstructedContent = payloads
      .map((p) => {
        const choices = p["choices"] as Array<{ delta?: { content?: string } }> | undefined
        return choices?.[0]?.delta?.content ?? ""
      })
      .join("")
    expect(reconstructedContent).toBe(
      "<think>Check prefix invariant and tool surface.</think>Prefix verified."
    )

    const toolFragments = payloads.flatMap((p) => {
      const choices = p["choices"] as
        | Array<{
            delta?: {
              tool_calls?: Array<{
                index: number
                id?: string
                function?: { name?: string; arguments?: string }
              }>
            }
          }>
        | undefined
      return choices?.[0]?.delta?.tool_calls ?? []
    })
    expect(toolFragments[0]?.id).toBe("call_read_1")
    expect(toolFragments[0]?.function?.name).toBe("read")
    expect(toolFragments.map((f) => f.function?.arguments ?? "").join("")).toBe(
      '{"filePath":"src/index.ts"}'
    )

    const drained = controller.drain()
    expect(drained).toHaveLength(1)
    expect(drained[0]?.body.model).toBe("local/pq4a")
  })

  it("normalizes chunk-split Qwen4 <tool_call> XML across arbitrary character and raw SSE byte boundaries", async () => {
    const toolsWire = [
      {
        type: "function",
        function: {
          name: "read",
          description: "Read a file",
          parameters: {
            type: "object",
            properties: {
              filePath: { type: "string" },
              offset: { type: "integer" },
              limit: { type: "integer" }
            },
            required: ["filePath"]
          }
        }
      }
    ]
    const paramTypes = extractQwen4ToolParamTypes(toolsWire)

    const controller = SimulatedPsionicSse.createController()
    controller.enqueue(
      SimulatedPsionicSse.xmlToolCallReply(
        [
          {
            name: "read",
            parameters: {
              filePath: "packages/agent/src/index.ts",
              offset: 1,
              limit: 50
            }
          }
        ],
        {
          leadingText: "Reading target file now.",
          chunkSize: 7,
          byteChunkSize: 13
        }
      )
    )

    const net = SimulationNetwork.makeSync(controller.routes())
    const rawRes = await net.fetch(`${DEFAULT_PSIONIC_BASE_URL}${CHAT_COMPLETIONS_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "local/pq4a",
        stream: true,
        tools: toolsWire,
        messages: [{ role: "user", content: "Read index.ts" }]
      })
    })

    const wrapped = wrapPsionicQwen4ResponseForToolCalls(rawRes, {
      toolParamTypes: paramTypes
    })
    const sseText = await readAllSseText(wrapped)
    expect(sseText).not.toContain("<tool_call>")
    expect(sseText).toContain("data: [DONE]")

    const payloads = parseSseJsonPayloads(sseText)
    const visibleContent = payloads
      .map((p) => {
        const choices = p["choices"] as Array<{ delta?: { content?: string } }> | undefined
        return choices?.[0]?.delta?.content ?? ""
      })
      .join("")
      .trim()
    expect(visibleContent).toBe("Reading target file now.")

    const extractedCalls = payloads.flatMap((p) => {
      const choices = p["choices"] as
        | Array<{
            delta?: {
              tool_calls?: Array<{
                id: string
                function: { name: string; arguments: string }
              }>
            }
          }>
        | undefined
      return choices?.[0]?.delta?.tool_calls ?? []
    })
    expect(extractedCalls).toHaveLength(1)
    expect(extractedCalls[0]?.function.name).toBe("read")
    expect(JSON.parse(extractedCalls[0]!.function.arguments)).toEqual({
      filePath: "packages/agent/src/index.ts",
      offset: 1,
      limit: 50
    })
  })

  it("supports HTTP 529 overload responses, non-streaming stream:false fallback, and secondary local port failover", async () => {
    const primaryController = SimulatedPsionicSse.createController({
      baseUrl: DEFAULT_PSIONIC_BASE_URL
    })
    const secondaryBaseUrl = "http://127.0.0.1:8095/v1"
    const secondaryController = SimulatedPsionicSse.createController({
      baseUrl: secondaryBaseUrl
    })

    // First attempt on :8093 returns HTTP 529 with Retry-After: 0; second attempt on :8093 (stream: false) succeeds
    primaryController.enqueue(
      SimulatedPsionicSse.http529("Metal slot saturated", { retryAfter: "0" }),
      SimulatedPsionicSse.textReply("Recovered via non-streaming JSON fallback")
    )
    secondaryController.enqueue(
      SimulatedPsionicSse.textReply("Recovered via secondary local Psionic port")
    )

    const net = SimulationNetwork.makeSync([
      ...primaryController.routes(),
      ...secondaryController.routes()
    ])

    const first = await net.fetch(`${DEFAULT_PSIONIC_BASE_URL}${CHAT_COMPLETIONS_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "local/pq4a",
        stream: true,
        messages: [{ role: "user", content: "ping" }]
      })
    })
    expect(first.status).toBe(529)
    expect(first.headers.get("retry-after")).toBe("0")

    // Non-streaming fallback (`stream: false`) on primary automatically synthesizes chat.completion JSON
    const nonStreamFallback = await net.fetch(
      `${DEFAULT_PSIONIC_BASE_URL}${CHAT_COMPLETIONS_PATH}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "local/pq4a",
          stream: false,
          messages: [{ role: "user", content: "ping" }]
        })
      }
    )
    expect(nonStreamFallback.status).toBe(200)
    const fallbackJson = (await nonStreamFallback.json()) as {
      choices: Array<{ message: { content: string } }>
    }
    expect(fallbackJson.choices[0]?.message.content).toBe(
      "Recovered via non-streaming JSON fallback"
    )

    // Secondary local port failover
    const failoverRes = await net.fetch(`${secondaryBaseUrl}${CHAT_COMPLETIONS_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "local/pq4a",
        stream: true,
        messages: [{ role: "user", content: "ping secondary" }]
      })
    })
    expect(failoverRes.status).toBe(200)
    const failoverText = await readAllSseText(failoverRes)
    expect(failoverText).toContain("Recovered via secondary local Psionic port")
  })

  it("propagates mid-stream SSE disconnects after emitting partial deltas without [DONE]", async () => {
    const controller = SimulatedPsionicSse.createController()
    controller.enqueue(
      SimulatedPsionicSse.disconnectAfter(
        [
          { type: "oaStatus", phase: "prefill", promptTokens: 128, cachedTokens: 96 },
          { type: "textDelta", text: "Partial answer before socket drop..." }
        ],
        "ECONNRESET: local Psionic stream dropped mid-turn"
      )
    )

    const net = SimulationNetwork.makeSync(controller.routes())
    const res = await net.fetch(`${DEFAULT_PSIONIC_BASE_URL}${CHAT_COMPLETIONS_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "local/pq4a",
        stream: true,
        messages: [{ role: "user", content: "stream until drop" }]
      })
    })
    expect(res.status).toBe(200)
    expect(res.body).not.toBeNull()

    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let collected = ""
    let caughtError: unknown

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) collected += decoder.decode(value, { stream: true })
      }
    } catch (err) {
      caughtError = err
    }

    expect(collected).toContain("Partial answer before socket drop...")
    expect(collected).not.toContain("[DONE]")
    expect(caughtError).toBeDefined()
    expect(String(caughtError)).toContain("ECONNRESET: local Psionic stream dropped mid-turn")
  })
})
