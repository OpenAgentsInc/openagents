import http from "node:http"
import { Effect, Stream } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import type { SelectedFleetCandidate } from "./inferenceUpstreamDispatch.ts"
import {
  arbitrateMoaCandidates,
  buildMoaCompletionJsonPayload,
  buildMoaSseByteStream,
  executeMeshMoaTurnEffect,
  formatMoaOaTimingHeader,
  normalizeMoaAnswerForConsensus,
  scoreMoaCandidate,
  verifyMoaCandidate
} from "./meshMoaCoordinator.ts"

interface MockMoaServer {
  readonly port: number
  readonly url: string
  delayMs: number
  replyContent: string
  statusCode: number
  requestsHandled: number
  lastBody: string
  readonly server: http.Server
}

const activeServers: Array<http.Server> = []

const startMockMoaServer = async (opts: {
  readonly port: number
  readonly delayMs: number
  readonly replyContent: string
  readonly statusCode?: number
}): Promise<MockMoaServer> => {
  const ctrl: MockMoaServer = {
    port: opts.port,
    url: `http://127.0.0.1:${opts.port}/v1/chat/completions`,
    delayMs: opts.delayMs,
    replyContent: opts.replyContent,
    statusCode: opts.statusCode ?? 200,
    requestsHandled: 0,
    lastBody: "",
    server: null as unknown as http.Server
  }

  const server = http.createServer((req, res) => {
    let raw = ""
    req.setEncoding("utf8")
    req.on("data", (chunk: string) => {
      raw += chunk
    })
    req.on("end", () => {
      ctrl.requestsHandled += 1
      ctrl.lastBody = raw
      const respond = () => {
        if (res.writableEnded || res.destroyed) return
        if (ctrl.statusCode !== 200) {
          res.writeHead(ctrl.statusCode, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: "mock_error" }))
          return
        }
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            id: `cmpl-moa-${opts.port}-${ctrl.requestsHandled}`,
            model: "qwen4-35b-a3b",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: ctrl.replyContent },
                finish_reason: "stop"
              }
            ],
            usage: {
              prompt_tokens: 64,
              completion_tokens: 16,
              prompt_tokens_details: { cached_tokens: 32 }
            }
          })
        )
      }
      if (ctrl.delayMs > 0) {
        const timer = setTimeout(respond, ctrl.delayMs)
        res.on("close", () => {
          if (!res.writableFinished) clearTimeout(timer)
        })
      } else {
        respond()
      }
    })
  })

  ;(ctrl as { server: http.Server }).server = server
  activeServers.push(server)
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(opts.port, "127.0.0.1", () => resolve())
  })
  return ctrl
}

const makeCandidate = (opts: {
  readonly id: string
  readonly url: string
  readonly plane: 2 | 3
  readonly xpLevel: number
  readonly rttMs: number
}): SelectedFleetCandidate => ({
  plane: opts.plane,
  backend: {
    id: opts.id,
    tier: opts.plane === 2 ? "tpu_us" : "pylon_swarm",
    chatCompletionsUrl: opts.url,
    healthUrl: opts.url,
    metricsUrl: opts.url,
    token: "",
    zone: "wan-global",
    canaryWeight: 100,
    maxSlots: 32,
    prefillTps: 1_500,
    decodeSlotWeightMs: 16,
    queuePenaltyMs: 30,
    ...(opts.plane === 3
      ? {
          pylonMeta: {
            pylonId: opts.id,
            endpointUrl: opts.url,
            region: "wan-global",
            healthy: true,
            atLevel: 1,
            zdrCapable: false,
            pylonXpLevel: opts.xpLevel,
            strikes: 0,
            maxCtxTokens: 65_536,
            productMask: 1,
            swarmMode: "S1_whole",
            rttMs: opts.rttMs,
            estimatedTtftMs: opts.rttMs + 80,
            modelMerkleRoot: "deadbeef"
          }
        }
      : {})
  },
  servedTier: "private",
  teeHeaderValue: null,
  tokenLoadRatio: 0.1,
  estimatedWaitMs: opts.rttMs,
  stickyHit: false,
  routeReason: "pylon_explicit_mode"
})

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!
    srv.closeAllConnections()
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
})

describe("Mode S3 WAN mesh-moa Coordinator (OO-11 / psionic#1242)", () => {
  it("mirrors #authority hsm_arbitrate_moa deterministic verification, quorum short-circuit, XP tie-break, and conflict escalation", () => {
    // Deterministic <tool_call> and <exec_call> verification
    expect(
      verifyMoaCandidate({
        content: 'Run tool: <tool_call>{"name":"read_file","arguments":{"path":"a.ts"}}</tool_call>',
        toolCalls: []
      }).toolSchemaValid
    ).toBe(true)
    expect(
      verifyMoaCandidate({
        content: "Broken tool: <tool_call>{bad json</tool_call>",
        toolCalls: []
      }).toolSchemaValid
    ).toBe(false)
    expect(
      verifyMoaCandidate({
        content: "Unclosed exec: <exec_call>print(1)",
        toolCalls: []
      }).execExactOk
    ).toBe(false)

    // Normalization collapses whitespace/case/trailing punctuation for exact consensus
    expect(normalizeMoaAnswerForConsensus("  42.  ", [])).toBe(
      normalizeMoaAnswerForConsensus("42", [])
    )

    // Score ordering: exec (+400) > schema (+200) > XP
    expect(
      scoreMoaCandidate({ valid: true, execExactOk: true, toolSchemaValid: true, pylonXpLevel: 10 })
    ).toBe(1640)
    expect(
      scoreMoaCandidate({ valid: false, execExactOk: true, toolSchemaValid: true, pylonXpLevel: 10 })
    ).toBe(0)

    // 2-of-3 consensus picks higher-XP passing candidate
    const agree = arbitrateMoaCandidates([
      { valid: true, execExactOk: true, toolSchemaValid: true, clusterId: 1, pylonXpLevel: 2 },
      { valid: true, execExactOk: true, toolSchemaValid: true, clusterId: 2, pylonXpLevel: 9 },
      { valid: true, execExactOk: true, toolSchemaValid: true, clusterId: 1, pylonXpLevel: 6 }
    ])
    expect(agree).toEqual({
      verdict: "short_circuit_winner",
      quorum: 2,
      winnerIndex: 2,
      agreeCount: 2,
      reducerPrimaryIndex: -1,
      reducerHedgeIndex: -1
    })

    // High-XP candidate with failed toolSchemaValid breaks 2-of-3 quorum -> escalate
    const brokenQuorum = arbitrateMoaCandidates([
      { valid: true, execExactOk: true, toolSchemaValid: false, clusterId: 1, pylonXpLevel: 10 },
      { valid: true, execExactOk: true, toolSchemaValid: true, clusterId: 2, pylonXpLevel: 4 },
      { valid: true, execExactOk: true, toolSchemaValid: true, clusterId: 1, pylonXpLevel: 5 }
    ])
    expect(brokenQuorum.verdict).toBe("escalate_reducer")
    expect(brokenQuorum.reducerPrimaryIndex).toBe(2)
    expect(brokenQuorum.reducerHedgeIndex).toBe(1)
  })

  it(
    "fans out concurrently across 3 simulated 150ms-RTT WAN Pylons (ports 19502-19505): short-circuits on 2-of-3 consensus with 0 reducer calls, and escalates conflicts to hedged Cloud TPU reducer",
    async () => {
      const pylon1 = await startMockMoaServer({
        port: 19502,
        delayMs: 150,
        replyContent: "The answer is 42."
      })
      const pylon2 = await startMockMoaServer({
        port: 19503,
        delayMs: 150,
        replyContent: "The answer is 99."
      })
      const pylon3 = await startMockMoaServer({
        port: 19504,
        delayMs: 150,
        replyContent: "  the answer is 42  "
      })
      const reducerTpu = await startMockMoaServer({
        port: 19505,
        delayMs: 25,
        replyContent: "Synthesized resolution: 42"
      })

      const fanout = [
        makeCandidate({ id: "pylon-wan-1", url: pylon1.url, plane: 3, xpLevel: 2, rttMs: 150 }),
        makeCandidate({ id: "pylon-wan-2", url: pylon2.url, plane: 3, xpLevel: 8, rttMs: 150 }),
        makeCandidate({ id: "pylon-wan-3", url: pylon3.url, plane: 3, xpLevel: 5, rttMs: 150 })
      ]
      const reducers = [
        makeCandidate({ id: "oa-serve-us", url: reducerTpu.url, plane: 2, xpLevel: 10, rttMs: 20 }),
        fanout[1]!
      ]

      // 1. 2-of-3 consensus short-circuit (parallel 150ms WAN fan-out, 0 reducer calls!)
      const t0 = performance.now()
      const consensusRes = await Effect.runPromise(
        executeMeshMoaTurnEffect({
          fanoutCandidates: fanout,
          reducerCandidates: reducers,
          upstreamBody: {
            model: "qwen4-35b-a3b",
            messages: [{ role: "user", content: "What is 6 * 7?" }]
          },
          modelId: "mesh-moa",
          stream: false,
          fetchImpl: fetch,
          signal: new AbortController().signal,
          cacheSalt: "test-salt"
        })
      )
      const wallMs = performance.now() - t0

      expect(consensusRes.arbiter).toBe("consensus")
      expect(consensusRes.fanoutCount).toBe(3)
      expect(consensusRes.agreeCount).toBe(2)
      expect(consensusRes.quorum).toBe(2)
      expect(consensusRes.winnerBackendId).toBe("pylon-wan-3") // XP 5 > XP 2
      expect(consensusRes.reducerBackendId).toBeNull()
      expect(reducerTpu.requestsHandled).toBe(0)
      expect(pylon1.requestsHandled).toBe(1)
      expect(pylon2.requestsHandled).toBe(1)
      expect(pylon3.requestsHandled).toBe(1)
      // Proves concurrent parallel fan-out (~150ms, strictly < 380ms vs >= 450ms sequential)
      expect(wallMs).toBeLessThan(380)

      // Verify timing header & SSE / JSON payload builders
      const timing = formatMoaOaTimingHeader({
        baseTimingHeader: "plane=3,backend=pylon-wan-3",
        fanoutCount: consensusRes.fanoutCount,
        arbiter: consensusRes.arbiter
      })
      expect(timing).toContain("mode=mesh-moa,fanout=3,arbiter=consensus")
      const jsonPayload = buildMoaCompletionJsonPayload(consensusRes, "chatcmpl-test-1")
      expect(jsonPayload["mesh_moa"]).toMatchObject({ arbiter: "consensus", fanout: 3 })
      const sseChunks = await Effect.runPromise(
        Stream.runCollect(
          buildMoaSseByteStream({
            result: consensusRes,
            completionId: "chatcmpl-test-1",
            timingHeader: timing
          })
        )
      )
      const sseText = Buffer.concat([...sseChunks]).toString("utf8")
      expect(sseText).toContain("mode=mesh-moa,fanout=3,arbiter=consensus")
      expect(sseText).toContain("data: [DONE]")

      // 2. 3-way disagreement -> escalates to Cloud TPU reducer!
      pylon3.replyContent = "The answer is 17."
      const conflictRes = await Effect.runPromise(
        executeMeshMoaTurnEffect({
          fanoutCandidates: fanout,
          reducerCandidates: reducers,
          upstreamBody: {
            model: "qwen4-35b-a3b",
            messages: [{ role: "user", content: "Resolve the conflict" }]
          },
          modelId: "mesh-moa",
          stream: false,
          fetchImpl: fetch,
          signal: new AbortController().signal,
          cacheSalt: "test-salt",
          hedgeDelayMs: 200
        })
      )
      expect(conflictRes.arbiter).toBe("reducer")
      expect(conflictRes.reducerBackendId).toBe("oa-serve-us")
      expect(conflictRes.content).toBe("Synthesized resolution: 42")
      expect(reducerTpu.requestsHandled).toBe(1)
      expect(reducerTpu.lastBody).toContain("Candidate 1")
      expect(reducerTpu.lastBody).toContain("Candidate 2")
      expect(reducerTpu.lastBody).toContain("Candidate 3")

      // 3. Hedged reducer takeover: primary TPU stalls (500ms), hedge Pylon (150ms + 30ms hedge delay) wins!
      reducerTpu.delayMs = 600
      pylon2.delayMs = 40
      pylon2.replyContent = "Hedged top-XP Pylon synthesis"
      pylon1.delayMs = 40
      pylon3.delayMs = 40
      const hedgedRes = await Effect.runPromise(
        executeMeshMoaTurnEffect({
          fanoutCandidates: fanout,
          reducerCandidates: reducers,
          upstreamBody: {
            model: "qwen4-35b-a3b",
            messages: [{ role: "user", content: "Trigger hedged reducer" }]
          },
          modelId: "mesh-moa",
          stream: false,
          fetchImpl: fetch,
          signal: new AbortController().signal,
          cacheSalt: "test-salt",
          hedgeDelayMs: 30
        })
      )
      expect(hedgedRes.arbiter).toBe("reducer")
      expect(hedgedRes.reducerBackendId).toBe("pylon-wan-2")
      expect(hedgedRes.content).toBe("Hedged top-XP Pylon synthesis")
    },
    15_000
  )
})
