import crypto from "node:crypto"
import http from "node:http"
import type { AddressInfo } from "node:net"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  ChatTurnEvent,
  clearPsionicPrefixSeedCacheForTests,
  probeEndpointServerInfo,
  probeServerInfoEndpoints,
  requestNonStreamingChatTurn,
  streamChatTurn,
  supportsResponsesCompactEndpoint,
  supportsResponsesStoreEndpoint,
  type ChatEndpoint,
  type ChatMessage
} from "../src/chat/provider.ts"
import { clearPsionicServerProbeCachesForTests } from "../src/chat/localPsionic.ts"
import type { ToolWireDefinition } from "../src/tools/workspaceTools.ts"

interface StoredResponseRecord {
  readonly id: string
  readonly saltKey: string
  readonly instructions: string | undefined
  readonly expandedInput: ReadonlyArray<Record<string, unknown>>
  readonly outputItems: ReadonlyArray<Record<string, unknown>>
}

interface CapturedResponsesPost {
  readonly rawBytes: number
  readonly body: Record<string, unknown>
  readonly reconstructedConversation: ReadonlyArray<Record<string, unknown>>
  readonly effectiveInstructions: string | undefined
  readonly status: number
}

const STEP_TOOL: ToolWireDefinition = {
  name: "inspect_shard",
  description: "Inspect diagnostic shard payload for a round",
  parameters: {
    type: "object",
    properties: {
      round: { type: "number", description: "1-based round number" }
    },
    required: ["round"],
    additionalProperties: false
  }
}

async function startLoopbackResponsesServer(options: {
  zdr?: boolean
  storeEnabled?: boolean
}) {
  let zdr = options.zdr === true
  let storeEnabled = zdr ? false : options.storeEnabled !== false
  const store = new Map<string, StoredResponseRecord>()
  const capturedPosts: Array<CapturedResponsesPost> = []

  const deriveSaltKey = (req: http.IncomingMessage): string => {
    const auth = String(req.headers["authorization"] ?? "")
    const salt = String(req.headers["x-psionic-cache-salt"] ?? "")
    return `${auth}|${salt}`
  }

  const server = http.createServer((req, res) => {
    const url = req.url ?? "/"
    if (req.method === "GET" && (url === "/props" || url === "/server_info")) {
      const body = JSON.stringify({
        ok: true,
        status: "ok",
        engine_build: "psionic-qwen4-v2",
        backend: "psionic-metal",
        active_backend: "metal",
        model: "local/pq4a",
        model_id: "local/pq4a",
        max_ctx: 131072,
        max_slots: 4,
        zdr,
        responses_store: !zdr && storeEnabled,
        responses_compact: !zdr && storeEnabled,
        responses_store_mib: !zdr && storeEnabled ? 64 : 0,
        capabilities: {
          strict_tools: true,
          structural_tag: true,
          external_corpus: true,
          max_new_tokens_zero: true,
          responses_api: true,
          responses_store: !zdr && storeEnabled,
          responses_compact: !zdr && storeEnabled,
          health_generate: false,
          tiered_cache_telemetry: true,
          vision: false,
          speculative_decoding: true
        }
      })
      res.writeHead(200, { "content-type": "application/json" })
      res.end(body)
      return
    }

    if (req.method === "POST" && (url === "/v1/responses" || url === "/responses")) {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        const rawBuf = Buffer.concat(chunks)
        const payload = JSON.parse(rawBuf.toString("utf8")) as Record<string, unknown>
        const saltKey = deriveSaltKey(req)
        const wantsStore = payload["store"] === true
        const prevId =
          typeof payload["previous_response_id"] === "string" &&
          payload["previous_response_id"].length > 0
            ? payload["previous_response_id"]
            : undefined

        if (zdr && (wantsStore || prevId !== undefined)) {
          capturedPosts.push({
            rawBytes: rawBuf.byteLength,
            body: payload,
            reconstructedConversation: [],
            effectiveInstructions: undefined,
            status: 400
          })
          res.writeHead(400, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              error: {
                message: "--zdr disallows /v1/responses storage and chaining",
                type: "invalid_request_error",
                param: prevId ? "previous_response_id" : "store",
                code: "zdr_disallows_response_store"
              }
            })
          )
          return
        }

        let priorItems: Array<Record<string, unknown>> = []
        let inheritedInstructions: string | undefined
        if (prevId !== undefined) {
          const found = storeEnabled ? store.get(prevId) : undefined
          if (!found || found.saltKey !== saltKey) {
            capturedPosts.push({
              rawBytes: rawBuf.byteLength,
              body: payload,
              reconstructedConversation: [],
              effectiveInstructions: undefined,
              status: 404
            })
            res.writeHead(404, { "content-type": "application/json" })
            res.end(
              JSON.stringify({
                error: {
                  message: `Response '${prevId}' was not found or expired`,
                  type: "not_found_error",
                  param: "previous_response_id",
                  code: "response_not_found"
                }
              })
            )
            return
          }
          priorItems = [...found.expandedInput, ...found.outputItems]
          inheritedInstructions = found.instructions
        }

        const rawInput = Array.isArray(payload["input"])
          ? (payload["input"] as Array<Record<string, unknown>>)
          : typeof payload["input"] === "string"
            ? [{ type: "message", role: "user", content: payload["input"] }]
            : []
        const expandedInput = [...priorItems, ...rawInput]
        const effectiveInstructions =
          typeof payload["instructions"] === "string"
            ? payload["instructions"]
            : inheritedInstructions

        // Count completed tool outputs in reconstructed conversation to drive deterministic 10-round policy
        const toolOutputs = expandedInput.filter(
          (item) => item["type"] === "function_call_output"
        )
        const round = toolOutputs.length + 1
        const respHex = crypto.randomBytes(16).toString("hex")
        const respId = `resp_${respHex}`
        const callId = `call_${respHex}_0`
        const reasoningText = `Analyzing round ${round} (${toolOutputs.length} prior outputs).`

        const isFinalRound = round >= 10
        const fnArgs = JSON.stringify({ round })
        const finalAnswer = `Completed all 10 rounds; last shard digest=${String(toolOutputs.at(-1)?.["output"] ?? "").slice(0, 24)}`

        const outputItems: Array<Record<string, unknown>> = [
          {
            id: `rs_${respHex}`,
            type: "reasoning",
            status: "completed",
            summary: [{ type: "summary_text", text: reasoningText }]
          },
          ...(isFinalRound
            ? [
                {
                  id: `msg_${respHex}`,
                  type: "message",
                  role: "assistant",
                  status: "completed",
                  content: [{ type: "output_text", text: finalAnswer }]
                }
              ]
            : [
                {
                  id: `fc_${respHex}_0`,
                  type: "function_call",
                  status: "completed",
                  call_id: callId,
                  name: "inspect_shard",
                  arguments: fnArgs
                }
              ])
        ]

        if (wantsStore && storeEnabled && !zdr) {
          store.set(respId, {
            id: respId,
            saltKey,
            instructions: effectiveInstructions,
            expandedInput,
            outputItems
          })
        }

        capturedPosts.push({
          rawBytes: rawBuf.byteLength,
          body: payload,
          reconstructedConversation: expandedInput,
          effectiveInstructions,
          status: 200
        })

        const usage = {
          input_tokens: 120 + round * 40,
          input_tokens_details: {
            cached_tokens: round > 1 ? 100 + (round - 1) * 40 : 0,
            cached_tokens_details: {
              device: round > 1 ? 100 + (round - 1) * 40 : 0,
              host: 0,
              l3: 0
            }
          },
          output_tokens: 24,
          output_tokens_details: { reasoning_tokens: 8 },
          total_tokens: 144 + round * 40
        }

        if (payload["stream"] === true) {
          res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache",
            connection: "close"
          })
          const sendEv = (event: string, data: unknown) => {
            res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          }
          sendEv("response.created", {
            type: "response.created",
            response: { id: respId, object: "response", status: "in_progress", model: payload["model"] }
          })
          sendEv("response.reasoning_summary_text.delta", {
            type: "response.reasoning_summary_text.delta",
            delta: reasoningText
          })
          if (isFinalRound) {
            sendEv("response.output_text.delta", {
              type: "response.output_text.delta",
              delta: finalAnswer
            })
          } else {
            sendEv("response.function_call_arguments.done", {
              type: "response.function_call_arguments.done",
              call_id: callId,
              name: "inspect_shard",
              arguments: fnArgs
            })
          }
          sendEv("response.completed", {
            type: "response.completed",
            response: {
              id: respId,
              object: "response",
              status: "completed",
              model: payload["model"],
              store: wantsStore && storeEnabled && !zdr,
              output: outputItems,
              usage
            }
          })
          res.write("data: [DONE]\n\n")
          res.end()
        } else {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              id: respId,
              object: "response",
              status: "completed",
              model: payload["model"],
              store: wantsStore && storeEnabled && !zdr,
              output: outputItems,
              output_text: isFinalRound ? finalAnswer : "",
              usage
            })
          )
        }
      })
      return
    }

    res.writeHead(404, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: { message: "unknown route" } }))
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as AddressInfo).port
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    capturedPosts,
    wipeStore: () => store.clear(),
    setZdr: (next: boolean) => {
      zdr = next
      if (next) {
        storeEnabled = false
        store.clear()
      }
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
  }
}

/** Normalizes random `call_<hex>_0` IDs inside reconstructed items so chained vs stateless inputs can be compared structurally. */
function canonicalizeReconstructedItems(
  items: ReadonlyArray<Record<string, unknown>>
): ReadonlyArray<Record<string, unknown>> {
  const callIdMap = new Map<string, string>()
  const mapCallId = (raw: unknown): string => {
    const s = String(raw ?? "")
    let mapped = callIdMap.get(s)
    if (!mapped) {
      mapped = `call_norm_${callIdMap.size}`
      callIdMap.set(s, mapped)
    }
    return mapped
  }
  return items.map((item) => {
    const tp = item["type"]
    if (tp === "reasoning") {
      return {
        type: "reasoning",
        summary: item["summary"]
      }
    }
    if (tp === "function_call") {
      return {
        type: "function_call",
        call_id: mapCallId(item["call_id"]),
        name: item["name"],
        arguments: item["arguments"]
      }
    }
    if (tp === "function_call_output") {
      return {
        type: "function_call_output",
        call_id: mapCallId(item["call_id"]),
        output: item["output"]
      }
    }
    return {
      type: item["type"] ?? "message",
      role: item["role"],
      content: item["content"]
    }
  })
}

async function runTenRoundAgentLoop(endpoint: ChatEndpoint, sessionId: string) {
  const history: Array<ChatMessage> = [
    {
      role: "system",
      content:
        "You are Psionic Code diagnostic runner. Inspect all 9 shards sequentially before summarizing.\n" +
        "Static instructions padding: " +
        "S".repeat(2048)
    },
    {
      role: "user",
      content: "Run the 10-round shard audit."
    }
  ]

  const roundOutputs: Array<{
    readonly text: string
    readonly reasoning: string
    readonly toolNames: ReadonlyArray<string>
    readonly toolArgs: ReadonlyArray<string>
  }> = []

  for (let round = 1; round <= 10; round += 1) {
    const eventsChunk = await Effect.runPromise(
      Stream.runCollect(
        streamChatTurn(endpoint, history, {
          tools: [STEP_TOOL],
          reasoningEffort: "medium",
          sessionId
        })
      )
    )
    const events = Array.from(eventsChunk)
    const done = events.find(ChatTurnEvent.guards.Done)
    expect(done).toBeDefined()
    expect(done?.truncated).toBeUndefined()

    const calls = done?.toolCalls ?? []
    roundOutputs.push({
      text: done?.text ?? "",
      reasoning: done?.reasoning ?? "",
      toolNames: calls.map((c) => c.name),
      toolArgs: calls.map((c) => c.arguments)
    })

    history.push({
      role: "assistant",
      content: done?.text ?? "",
      ...(done?.reasoning ? { reasoningContent: done.reasoning } : {}),
      ...(done?.reasoningItemId ? { reasoningItemId: done.reasoningItemId } : {}),
      ...(calls.length > 0 ? { toolCalls: calls } : {})
    })

    if (calls.length > 0) {
      for (const tc of calls) {
        const shardPayload = `SHARD_${round}_OK:${"D".repeat(1536)}`
        history.push({
          role: "tool",
          toolCallId: tc.id,
          toolName: tc.name,
          content: shardPayload
        })
      }
    }
  }

  return roundOutputs
}

describe("AC-08 /v1/responses bounded store delta chaining & 404 recovery", () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    clearPsionicPrefixSeedCacheForTests()
    clearPsionicServerProbeCachesForTests()
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!
      await fn()
    }
  })

  it("discovers responses_store & responses_compact from /props and enforces --zdr lockout", async () => {
    const normalSrv = await startLoopbackResponsesServer({ zdr: false, storeEnabled: true })
    cleanups.push(normalSrv.close)

    const summary = await probeEndpointServerInfo(normalSrv.baseUrl, undefined)
    expect(summary?.zdr).toBe(false)
    expect(summary?.capabilities?.responsesStore).toBe(true)
    expect(summary?.capabilities?.responsesCompact).toBe(true)

    const normalEp: ChatEndpoint = {
      provider: "local-psionic",
      protocol: "openai-responses",
      baseUrl: normalSrv.baseUrl,
      model: "local/pq4a"
    }
    expect(supportsResponsesStoreEndpoint(normalEp)).toBe(true)
    expect(supportsResponsesCompactEndpoint(normalEp)).toBe(true)

    const zdrSrv = await startLoopbackResponsesServer({ zdr: true })
    cleanups.push(zdrSrv.close)
    const zdrSummary = await probeServerInfoEndpoints(zdrSrv.baseUrl)
    expect(zdrSummary?.zdr).toBe(true)
    expect(zdrSummary?.capabilities?.responsesStore).toBe(false)
    expect(zdrSummary?.capabilities?.responsesCompact).toBe(false)

    const zdrEp: ChatEndpoint = {
      provider: "local-psionic",
      protocol: "openai-responses",
      baseUrl: zdrSrv.baseUrl,
      model: "local/pq4a"
    }
    expect(supportsResponsesStoreEndpoint(zdrEp)).toBe(false)
    expect(supportsResponsesCompactEndpoint(zdrEp)).toBe(false)
  })

  it("transmits O(dL) delta items on turns 2..10 and produces 100% identical model inputs & outputs to stateless replay", async () => {
    const chainedSrv = await startLoopbackResponsesServer({ storeEnabled: true })
    cleanups.push(chainedSrv.close)
    const statelessSrv = await startLoopbackResponsesServer({ storeEnabled: false })
    cleanups.push(statelessSrv.close)

    await probeEndpointServerInfo(chainedSrv.baseUrl, undefined)
    await probeEndpointServerInfo(statelessSrv.baseUrl, undefined)

    const chainedEp: ChatEndpoint = {
      provider: "local-psionic",
      protocol: "openai-responses",
      baseUrl: chainedSrv.baseUrl,
      model: "local/pq4a"
    }
    const statelessEp: ChatEndpoint = {
      provider: "local-psionic",
      protocol: "openai-responses",
      baseUrl: statelessSrv.baseUrl,
      model: "local/pq4a"
    }

    const chainedOutputs = await runTenRoundAgentLoop(chainedEp, "ses_ac08_chained")
    const statelessOutputs = await runTenRoundAgentLoop(statelessEp, "ses_ac08_stateless")

    // 1. Exact output parity across all 10 rounds
    expect(chainedOutputs).toEqual(statelessOutputs)
    expect(chainedOutputs[9]?.text).toContain("Completed all 10 rounds")

    // 2. Verify turns 2..10 on chained endpoint transmitted delta items ONLY (1 function_call_output item per turn)
    expect(chainedSrv.capturedPosts).toHaveLength(10)
    expect(statelessSrv.capturedPosts).toHaveLength(10)

    expect(chainedSrv.capturedPosts[0]?.body["store"]).toBe(true)
    expect(chainedSrv.capturedPosts[0]?.body["previous_response_id"]).toBeUndefined()

    for (let i = 1; i < 10; i += 1) {
      const cPost = chainedSrv.capturedPosts[i]!
      const sPost = statelessSrv.capturedPosts[i]!
      expect(cPost.body["store"]).toBe(true)
      expect(typeof cPost.body["previous_response_id"]).toBe("string")
      expect(String(cPost.body["previous_response_id"])).toMatch(/^resp_[0-9a-f]{32}$/)
      expect(cPost.body["instructions"]).toBeUndefined()

      const cInput = cPost.body["input"] as ReadonlyArray<Record<string, unknown>>
      const sInput = sPost.body["input"] as ReadonlyArray<Record<string, unknown>>
      expect(cInput).toHaveLength(1)
      expect(cInput[0]?.["type"]).toBe("function_call_output")
      expect(sInput.length).toBeGreaterThan(cInput.length)

      // 3. 100% identical server-side reconstructed model inputs & instructions on every round
      expect(cPost.effectiveInstructions).toBe(sPost.effectiveInstructions)
      expect(canonicalizeReconstructedItems(cPost.reconstructedConversation)).toEqual(
        canonicalizeReconstructedItems(sPost.reconstructedConversation)
      )
    }

    // 4. Prove O(dL) vs O(T*L) wire byte scaling: round 10 delta request is >5x smaller than stateless round 10
    const chainedTotalBytes = chainedSrv.capturedPosts.reduce((acc, p) => acc + p.rawBytes, 0)
    const statelessTotalBytes = statelessSrv.capturedPosts.reduce((acc, p) => acc + p.rawBytes, 0)
    expect(chainedSrv.capturedPosts[9]!.rawBytes * 5).toBeLessThan(
      statelessSrv.capturedPosts[9]!.rawBytes
    )
    expect(chainedTotalBytes * 2).toBeLessThan(statelessTotalBytes)
  })

  it("transparently recovers from mid-session 404 response_not_found (server restart) via single full replay and resumes chaining", async () => {
    const srv = await startLoopbackResponsesServer({ storeEnabled: true })
    cleanups.push(srv.close)
    await probeEndpointServerInfo(srv.baseUrl, undefined)

    const ep: ChatEndpoint = {
      provider: "local-psionic",
      protocol: "openai-responses",
      baseUrl: srv.baseUrl,
      model: "local/pq4a"
    }

    const history: Array<ChatMessage> = [
      { role: "system", content: "Resilience test system prompt." },
      { role: "user", content: "Start multi-turn session." }
    ]

    // Turns 1..3 (streaming): establish delta chain
    for (let turn = 1; turn <= 3; turn += 1) {
      const evs = Array.from(
        await Effect.runPromise(
          Stream.runCollect(
            streamChatTurn(ep, history, {
              tools: [STEP_TOOL],
              sessionId: "ses_restart_stream"
            })
          )
        )
      )
      const done = evs.find(ChatTurnEvent.guards.Done)!
      expect(done.toolCalls).toHaveLength(1)
      const tc = done.toolCalls![0]!
      history.push({
        role: "assistant",
        content: done.text,
        reasoningContent: done.reasoning,
        toolCalls: [tc]
      })
      history.push({
        role: "tool",
        toolCallId: tc.id,
        toolName: tc.name,
        content: `out_${turn}`
      })
    }

    expect(srv.capturedPosts).toHaveLength(3)
    expect((srv.capturedPosts[2]!.body["input"] as Array<unknown>)).toHaveLength(1)

    // Simulate mid-session server restart / LRU eviction before Turn 4!
    srv.wipeStore()

    // Turn 4 (streaming): first attempt gets 404 -> retries ONCE with full history -> succeeds seamlessly!
    const turn4Events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          streamChatTurn(ep, history, {
            tools: [STEP_TOOL],
            sessionId: "ses_restart_stream"
          })
        )
      )
    )
    const turn4Done = turn4Events.find(ChatTurnEvent.guards.Done)!
    expect(turn4Done.truncated).toBeUndefined()
    expect(turn4Done.toolCalls).toHaveLength(1)
    expect(JSON.parse(turn4Done.toolCalls![0]!.arguments)).toEqual({ round: 4 })

    expect(srv.capturedPosts).toHaveLength(5)
    expect(srv.capturedPosts[3]!.status).toBe(404)
    expect((srv.capturedPosts[3]!.body["input"] as Array<unknown>)).toHaveLength(1)
    expect(srv.capturedPosts[4]!.status).toBe(200)
    expect(srv.capturedPosts[4]!.body["previous_response_id"]).toBeUndefined()
    expect(srv.capturedPosts[4]!.body["store"]).toBe(true)
    expect((srv.capturedPosts[4]!.body["input"] as Array<unknown>).length).toBeGreaterThan(5)

    // Turn 5 (streaming) & Turn 6 (non-streaming with another wipe): verify chaining resumed on Turn 5!
    const tc4 = turn4Done.toolCalls![0]!
    history.push({
      role: "assistant",
      content: turn4Done.text,
      reasoningContent: turn4Done.reasoning,
      toolCalls: [tc4]
    })
    history.push({
      role: "tool",
      toolCallId: tc4.id,
      toolName: tc4.name,
      content: "out_4"
    })

    const turn5Events = Array.from(
      await Effect.runPromise(
        Stream.runCollect(
          streamChatTurn(ep, history, {
            tools: [STEP_TOOL],
            sessionId: "ses_restart_stream"
          })
        )
      )
    )
    const turn5Done = turn5Events.find(ChatTurnEvent.guards.Done)!
    expect(turn5Done.toolCalls).toHaveLength(1)
    expect(srv.capturedPosts).toHaveLength(6)
    expect(srv.capturedPosts[5]!.status).toBe(200)
    expect(typeof srv.capturedPosts[5]!.body["previous_response_id"]).toBe("string")
    expect((srv.capturedPosts[5]!.body["input"] as Array<unknown>)).toHaveLength(1)

    // Also verify non-streaming `requestNonStreamingChatTurn` 404 -> single full-replay retry!
    const tc5 = turn5Done.toolCalls![0]!
    history.push({
      role: "assistant",
      content: turn5Done.text,
      reasoningContent: turn5Done.reasoning,
      toolCalls: [tc5]
    })
    history.push({
      role: "tool",
      toolCallId: tc5.id,
      toolName: tc5.name,
      content: "out_5"
    })
    srv.wipeStore()

    const turn6NonStream = await Effect.runPromise(
      requestNonStreamingChatTurn(ep, history, {
        tools: [STEP_TOOL],
        sessionId: "ses_restart_stream"
      })
    )
    expect(turn6NonStream.toolCalls).toHaveLength(1)
    expect(JSON.parse(turn6NonStream.toolCalls[0]!.arguments)).toEqual({ round: 6 })
    expect(srv.capturedPosts).toHaveLength(8)
    expect(srv.capturedPosts[6]!.status).toBe(404)
    expect(srv.capturedPosts[7]!.status).toBe(200)
    expect(srv.capturedPosts[7]!.body["previous_response_id"]).toBeUndefined()

    // And runtime --zdr switch mid-session falls back cleanly to store:false
    const tc6 = turn6NonStream.toolCalls[0]!
    history.push({
      role: "assistant",
      content: turn6NonStream.text,
      reasoningContent: turn6NonStream.reasoning,
      toolCalls: [tc6]
    })
    history.push({
      role: "tool",
      toolCallId: tc6.id,
      toolName: tc6.name,
      content: "out_6"
    })
    srv.setZdr(true)

    const turn7ZdrFallback = await Effect.runPromise(
      requestNonStreamingChatTurn(ep, history, {
        tools: [STEP_TOOL],
        sessionId: "ses_restart_stream"
      })
    )
    expect(turn7ZdrFallback.toolCalls).toHaveLength(1)
    expect(JSON.parse(turn7ZdrFallback.toolCalls[0]!.arguments)).toEqual({ round: 7 })
    expect(srv.capturedPosts.at(-1)?.status).toBe(200)
    expect(srv.capturedPosts.at(-1)?.body["store"]).toBe(false)
    expect(srv.capturedPosts.at(-1)?.body["previous_response_id"]).toBeUndefined()
  })
})
