import http from "node:http"
import type { AddressInfo } from "node:net"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  HybridOffloadRouter,
  isLoopbackPsionicUrl,
  normalizeLoopbackPsionicBaseUrl,
  probeLocalPsionicHealth,
  type LocalPsionicEndpointInfo
} from "../server/HybridOffloadRouter.ts"

const nodeLoopbackFetch = (input: string | URL | Request): Promise<Response> =>
  new Promise((resolve, reject) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    const req = http.get(urlStr, (res) => {
      const chunks: Array<Buffer> = []
      res.on("data", (chunk: Buffer) => chunks.push(chunk))
      res.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8")
        resolve(
          new Response(body, {
            status: res.statusCode ?? 200,
            headers: { "content-type": String(res.headers["content-type"] ?? "application/json") }
          })
        )
      })
    })
    req.on("error", reject)
  })

describe("HybridOffloadRouter local Psionic loopback bridge", () => {
  it("validates loopback-only Psionic URLs and normalizes /v1 suffix", () => {
    expect(isLoopbackPsionicUrl("http://127.0.0.1:18794")).toBe(true)
    expect(isLoopbackPsionicUrl("http://localhost:18794/v1")).toBe(true)
    expect(isLoopbackPsionicUrl("https://127.0.0.1:18794")).toBe(false)
    expect(isLoopbackPsionicUrl("http://192.168.1.50:18794")).toBe(false)
    expect(isLoopbackPsionicUrl("https://openagents.com/v1")).toBe(false)

    expect(normalizeLoopbackPsionicBaseUrl("http://127.0.0.1:18794/v1/")).toBe(
      "http://127.0.0.1:18794"
    )
    expect(normalizeLoopbackPsionicBaseUrl("http://localhost:18794")).toBe(
      "http://localhost:18794"
    )
    expect(normalizeLoopbackPsionicBaseUrl("http://10.0.0.5:18794")).toBeNull()
  })

  it.effect(
    "routes System-One tasks to idle local Psionic at $0.00 and falls back to Cloud Neon when busy, stopped, or unreachable",
    () =>
      Effect.gen(function* () {
        let serverBusy = false
        let serverHealthy = true
        let healthChecks = 0

        const mockServer = http.createServer((req, res) => {
          if (req.url === "/health") {
            healthChecks += 1
            if (!serverHealthy) {
              res.writeHead(503, { "content-type": "application/json" })
              res.end(JSON.stringify({ status: "error" }))
              return
            }
            res.writeHead(200, { "content-type": "application/json" })
            res.end(
              JSON.stringify({
                status: "ok",
                engine: "psionic-metal",
                ctx: 32768,
                lora: false,
                busy: serverBusy,
                model: "Inkling-2-Mini-IQ4_NL.gguf"
              })
            )
            return
          }
          res.writeHead(404)
          res.end()
        })

        yield* Effect.promise(
          () => new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()))
        )

        const port = (mockServer.address() as AddressInfo).port
        const baseUrl = `http://127.0.0.1:${port}`

        let activeEndpoint: LocalPsionicEndpointInfo | null = {
          baseUrl: `${baseUrl}/v1`,
          modelLabel: "inkling-2-mini",
          gpuLabel: "Apple M5 Max (128 GB unified)",
          psionicLocalModels: true,
          desktopHostId: "electron-local"
        }

        const router = HybridOffloadRouter.make({
          getLocalPsionicEndpoint: () => activeEndpoint,
          fetchFn: nodeLoopbackFetch,
          psionicHealthTimeoutMs: 500
        })

        const accountId = "acct_psionic_bridge"

        try {
          // Direct /health probe check
          const directHealth = yield* Effect.promise(() =>
            probeLocalPsionicHealth(`${baseUrl}/v1`, { fetchFn: nodeLoopbackFetch, timeoutMs: 500 })
          )
          expect(directHealth.ok).toBe(true)
          expect(directHealth.busy).toBe(false)
          expect(directHealth.engine).toBe("psionic-metal")

          // Enable hybrid offloading
          yield* router.updatePolicy(accountId, {
            enabled: true,
            maxLatencyMs: 2_000,
            frontierBaselineCostPer1kMicros: 20_000,
            localCostPer1kMicros: 0
          })

          // 1. Live idle Psionic server is discovered as runtimeKind: "inkling"
          const discovered = yield* router.listDiscoveredLocalModels(accountId)
          expect(discovered).toHaveLength(1)
          expect(discovered[0]?.runtimeKind).toBe("inkling")
          expect(discovered[0]?.baseUrl).toBe(baseUrl)
          expect(discovered[0]?.available).toBe(true)
          expect(discovered[0]?.models).toContain("inkling-2-mini")

          // 2. System-One lightweight tasks route locally to Inkling 2 Mini at $0.00
          for (const taskKind of [
            "conversation_title",
            "btw_question",
            "grep_briefing",
            "prompt_suggestion"
          ] as const) {
            const decision = yield* router.routeSubTask(accountId, {
              taskKind,
              primaryRuntimeId: "native:openagents",
              primaryModelLabel: "gemini-4-neon",
              estimatedTokens: 1_500
            })
            expect(decision.routedTo).toBe("local_open_weight")
            expect(decision.targetRuntimeId).toBe("local:inkling:inkling-2-mini")
            expect(decision.baseUrl).toBe(baseUrl)
            expect(decision.fallbackUsed).toBe(false)
            expect(decision.estimatedSavedUsdMicros).toBe(30_000) // 1.5k * $0.02 = $0.03
          }
          expect(healthChecks).toBeGreaterThanOrEqual(5)

          // 3. Local Psionic busy === true -> immediate transparent fallback to Cloud Neon
          serverBusy = true
          const busyDiscovered = yield* router.listDiscoveredLocalModels(accountId)
          expect(busyDiscovered[0]?.available).toBe(false)

          const busyFallback = yield* router.routeSubTask(accountId, {
            taskKind: "conversation_title",
            primaryRuntimeId: "native:openagents",
            primaryModelLabel: "gemini-4-neon",
            estimatedTokens: 1_000
          })
          expect(busyFallback.routedTo).toBe("frontier")
          expect(busyFallback.fallbackUsed).toBe(true)
          expect(busyFallback.targetRuntimeId).toBe("native:openagents")
          expect(busyFallback.modelLabel).toBe("gemini-4-neon")
          expect(busyFallback.estimatedSavedUsdMicros).toBe(0)
          expect(busyFallback.reason).toMatch(/busy/i)

          // 4. Local Psionic stopped (getLocalPsionicEndpoint returns null) -> fallback to Cloud Neon
          serverBusy = false
          activeEndpoint = null
          const stoppedFallback = yield* router.routeSubTask(accountId, {
            taskKind: "btw_question",
            primaryRuntimeId: "native:openagents",
            primaryModelLabel: "gemini-4-neon",
            estimatedTokens: 1_000
          })
          expect(stoppedFallback.routedTo).toBe("frontier")
          expect(stoppedFallback.fallbackUsed).toBe(true)
          expect(stoppedFallback.estimatedSavedUsdMicros).toBe(0)

          // 5. Local Psionic unreachable (HTTP 503 or dead port) -> fallback to Cloud Neon
          activeEndpoint = {
            baseUrl,
            modelLabel: "inkling-2-mini",
            gpuLabel: "Apple M5 Max",
            psionicLocalModels: true
          }
          serverHealthy = false
          const unhealthyFallback = yield* router.routeSubTask(accountId, {
            taskKind: "grep_briefing",
            primaryRuntimeId: "native:openagents",
            primaryModelLabel: "gemini-4-neon",
            estimatedTokens: 1_000
          })
          expect(unhealthyFallback.routedTo).toBe("frontier")
          expect(unhealthyFallback.fallbackUsed).toBe(true)
          expect(unhealthyFallback.estimatedSavedUsdMicros).toBe(0)

          // Close server to test ECONNREFUSED dead-port fallback
          yield* Effect.promise(() => new Promise<void>((resolve) => mockServer.close(() => resolve())))
          const closedFallback = yield* router.routeSubTask(accountId, {
            taskKind: "prompt_suggestion",
            primaryRuntimeId: "native:openagents",
            primaryModelLabel: "gemini-4-neon",
            estimatedTokens: 1_000
          })
          expect(closedFallback.routedTo).toBe("frontier")
          expect(closedFallback.fallbackUsed).toBe(true)
          expect(closedFallback.estimatedSavedUsdMicros).toBe(0)
          expect(closedFallback.reason).toMatch(/unreachable/i)

          // Verify savings telemetry accounted for 4 local offloads + 4 transparent fallbacks
          const savings = yield* router.getOffloadSavingsSummary(accountId)
          expect(savings.totalSubTasks).toBe(8)
          expect(savings.localOpenWeightCalls).toBe(4)
          expect(savings.frontierFallbackCalls).toBe(4)
          expect(savings.totalEstimatedSavedUsdMicros).toBe(120_000)
        } finally {
          if (mockServer.listening) {
            yield* Effect.promise(() => new Promise<void>((resolve) => mockServer.close(() => resolve())))
          }
        }
      })
  )
})
