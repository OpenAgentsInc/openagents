// @vitest-environment happy-dom
import fs from "node:fs/promises"
import http from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, McpTest } from "effect/ai"
import { HttpRouter, HttpServer } from "effect/http"
// @ts-expect-error ESM script module outside src/
import * as desktopBridgeMod from "../../scripts/desktop-host-bridge.mjs"
import {
  ALL_MCP_SCOPES,
  makeMcpAuthMiddleware,
  type McpAccountContext
} from "../mcp/OAuthServer.ts"
import { validateOutputAgainstSchema } from "../mcp/OutputSchemaValidator.ts"
import { ProgressiveGateway } from "../mcp/ProgressiveGateway.ts"
import {
  makeRuntimesToolkitHandlers,
  RuntimesMcpToolkit
} from "../mcp/RuntimesControlPlane.ts"
import { AcpRegistryService } from "../server/AcpRegistryService.ts"
import { AgentRuntimeStore } from "../server/AgentRuntimeStore.ts"
import { Auth, signNativeAccessToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import {
  evaluateFireLoopEvents,
  FireLoopMonitor,
  type FireLoopEvent
} from "../server/FireLoopMonitor.ts"
import { HybridOffloadRouter } from "../server/HybridOffloadRouter.ts"
import { MobilePushService } from "../server/MobilePushService.ts"
import { isValidRouteAuthScope } from "../server/routes/routeAuth.ts"
import { OFFLOAD_ROUTE_SPECS, RuntimeRoutes } from "../server/routes/runtimeRoutes.ts"
import { WorkerBackend, type AttachedWorkerSession } from "../server/SandboxBridge.ts"
import { loadAllConversationEvents, SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { defineWorkflow, step } from "../server/workflows/WorkflowPrimitives.ts"
import { WorkflowService } from "../server/workflows/WorkflowService.ts"
import {
  decodeFireLoopHaltCloudEvent,
  FIRE_LOOP_HALT_EVENT_TYPE,
  parseLocalModelCapabilityTags,
  type FireLoopVerdict,
  type LocalGpuRuntimeDiscovery
} from "@openagentsinc/shared/hybrid-offload.ts"
import type { WorkerEvent } from "@openagentsinc/shared/wire.ts"
import { FireLoopNotice } from "@openagentsinc/ui/ai/FireLoopNotice.ts"

const probeLocalOpenWeightModels = desktopBridgeMod.probeLocalOpenWeightModels as (
  opts?: Record<string, unknown>
) => Promise<{
  readonly gpuLabel: string
  readonly runtimes: ReadonlyArray<LocalGpuRuntimeDiscovery>
  readonly availableCount: number
  readonly capabilityTags: ReadonlyArray<string>
}>

const executeDesktopAcpRuntimeCommand = desktopBridgeMod.executeDesktopAcpRuntimeCommand as (
  command: string,
  opts?: Record<string, unknown>
) => Promise<{ readonly exitCode: number; readonly stdout: string } | null>

const createHostTelemetryCollector = desktopBridgeMod.createHostTelemetryCollector as (
  realRoots: ReadonlyArray<string>,
  maxRuns: number,
  opts?: Record<string, unknown>
) => ((activeRuns?: number) => ReadonlyArray<string>) & {
  readonly refreshLocalModels?: (
    opts?: Record<string, unknown>
  ) => Promise<{
    readonly gpuLabel: string
    readonly runtimes: ReadonlyArray<LocalGpuRuntimeDiscovery>
    readonly capabilityTags: ReadonlyArray<string>
  }>
}

const SESSION_SECRET = "ade6-test-session-secret-0123456789abcdef"

const makeAuth = () =>
  Auth.make({
    mode: "required",
    sessionSecret: SESSION_SECRET,
    apiTokens: new Map(),
    defaultDevAccount: "acct_ade6_dev"
  })

const makeAuthHeader = (accountId: string) =>
  `Bearer ${signNativeAccessToken(
    { accountId, kind: "person", label: accountId, email: `${accountId}@openagents.com` },
    SESSION_SECRET
  )}`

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

const makeAccountCtx = (
  accountId: string,
  scopes: ReadonlyArray<string> = ALL_MCP_SCOPES
): McpAccountContext => ({
  accountId,
  kind: "person",
  label: accountId,
  sessionId: `mcp_${accountId}`,
  scopes,
  origin: "https://openagents.com"
})

// ---- 1. Hybrid Frontier + Local Open-Weight Offloading & HTTP/MCP APIs ----

describe("ADE-6 Hybrid System-One Offload Router (Neon + Inkling / Ollama / Pylon)", () => {
  it.effect(
    "routes eligible System-One tasks to local Inkling/Ollama, falls back transparently when offline or over latency budget, and tracks accurate savings",
    () =>
      Effect.gen(function*() {
        const router = HybridOffloadRouter.make()
        const accountId = "acct_neon_inkling"

        // Record local Inkling + Ollama GPU discovery on paired workstation
        yield* router.recordDesktopLocalModels(accountId, "host_mac_studio", [
          {
            runtimeKind: "ollama",
            baseUrl: "http://127.0.0.1:11434",
            models: ["inkling-2-mini:latest", "qwen3-coder:7b"],
            gpuLabel: "Apple Silicon Metal (64GB)",
            available: true,
            latencyMs: 180
          }
        ])

        // Disabled by default -> routes to frontier without fallbackUsed
        const disabledDecision = yield* router.routeSubTask(accountId, {
          taskKind: "grep_briefing",
          primaryRuntimeId: "native:openagents",
          primaryModelLabel: "gemini-4-neon",
          estimatedTokens: 2_000
        })
        expect(disabledDecision.routedTo).toBe("frontier")
        expect(disabledDecision.fallbackUsed).toBe(false)
        expect(disabledDecision.estimatedSavedUsdMicros).toBe(0)

        // Enable hybrid offloading via policy update
        const policy = yield* router.updatePolicy(accountId, {
          enabled: true,
          preferredLocalRuntimeId: "ollama:inkling-2-mini:latest",
          maxLatencyMs: 1_500,
          frontierBaselineCostPer1kMicros: 20_000, // $0.02 / 1k tok
          localCostPer1kMicros: 0
        })
        expect(policy.enabled).toBe(true)
        expect(policy.maxLatencyMs).toBe(1_500)

        // Eligible System-One sub-tasks offload to local Inkling 2 Mini
        for (const kind of [
          "grep_briefing",
          "slop_score",
          "email_triage",
          "prompt_suggestion"
        ] as const) {
          const decision = yield* router.routeSubTask(accountId, {
            taskKind: kind,
            primaryRuntimeId: "native:openagents",
            primaryModelLabel: "gemini-4-neon",
            estimatedTokens: 2_500,
            desktopHostId: "host_mac_studio"
          })
          expect(decision.routedTo).toBe("local_open_weight")
          expect(decision.modelLabel).toBe("inkling-2-mini:latest")
          expect(decision.fallbackUsed).toBe(false)
          expect(decision.estimatedSavedUsdMicros).toBe(50_000) // 2.5k * $0.02 = $0.05 = 50,000 micros
          expect(decision.desktopHostId).toBe("host_mac_studio")
        }

        // Latency budget exceeded -> transparent fallback to frontier
        const overLatency = yield* router.routeSubTask(accountId, {
          taskKind: "summary_compress",
          primaryRuntimeId: "native:openagents",
          primaryModelLabel: "gemini-4-neon",
          estimatedTokens: 1_000,
          latencyMsOverride: 2_800
        })
        expect(overLatency.routedTo).toBe("frontier")
        expect(overLatency.fallbackUsed).toBe(true)
        expect(overLatency.estimatedSavedUsdMicros).toBe(0)
        expect(overLatency.reason).toContain("exceeded budget")

        // Local host goes offline -> transparent fallback to frontier
        yield* router.setDesktopHostAvailability(accountId, "host_mac_studio", false)
        const offlineFallback = yield* router.routeSubTask(accountId, {
          taskKind: "grep_briefing",
          primaryRuntimeId: "native:openagents",
          primaryModelLabel: "gemini-4-neon",
          estimatedTokens: 3_000
        })
        expect(offlineFallback.routedTo).toBe("frontier")
        expect(offlineFallback.fallbackUsed).toBe(true)
        expect(offlineFallback.targetRuntimeId).toBe("native:openagents")
        expect(offlineFallback.estimatedSavedUsdMicros).toBe(0)
        expect(offlineFallback.reason).toContain("offline")

        // Configure healthy Pylon GPU endpoint -> routes to Pylon when local host is offline
        yield* router.updatePolicy(accountId, {
          preferredPylonEndpoint: "https://pylon-gpu.openagents.com/v1"
        })
        yield* router.registerPylonHealth("https://pylon-gpu.openagents.com/v1", {
          healthy: true,
          modelLabel: "inkling-2-mini-pylon",
          latencyMs: 420,
          costPer1kMicros: 2_000
        })
        const pylonDecision = yield* router.routeSubTask(accountId, {
          taskKind: "intent_classify",
          primaryRuntimeId: "native:openagents",
          primaryModelLabel: "gemini-4-neon",
          estimatedTokens: 1_000
        })
        expect(pylonDecision.routedTo).toBe("pylon_gpu")
        expect(pylonDecision.modelLabel).toBe("inkling-2-mini-pylon")
        expect(pylonDecision.fallbackUsed).toBe(false)
        expect(pylonDecision.estimatedSavedUsdMicros).toBe(18_000) // (20k - 2k) * 1k

        // Verify savings summary accounting
        const savings = yield* router.getOffloadSavingsSummary(accountId)
        expect(savings.totalSubTasks).toBe(8)
        expect(savings.offloadedCalls).toBe(5)
        expect(savings.localOpenWeightCalls).toBe(4)
        expect(savings.pylonGpuCalls).toBe(1)
        expect(savings.frontierCalls).toBe(3)
        expect(savings.frontierFallbackCalls).toBe(2)
        expect(savings.totalTokensOffloaded).toBe(11_000)
        expect(savings.totalEstimatedSavedUsdMicros).toBe(218_000)
        expect(savings.offloadRatePct).toBe(62.5)
        const grepRow = savings.byTaskKind.find((r) => r.taskKind === "grep_briefing")
        expect(grepRow?.offloadedCalls).toBe(1)
        expect(grepRow?.frontierFallbackCalls).toBe(1)
        expect(grepRow?.savedUsdMicros).toBe(50_000)
      })
  )

  it.effect(
    "serves authenticated /api/runtimes/offload-policy & /api/runtimes/offload-savings (rejecting 401) and exposes openagents.runtimes.configure_offload via MCP & ProgressiveGateway",
    () =>
      Effect.gen(function*() {
        // Validate static RouteAuthScope specs for the 3 offload routes
        expect(OFFLOAD_ROUTE_SPECS).toHaveLength(3)
        for (const spec of OFFLOAD_ROUTE_SPECS) {
          expect(isValidRouteAuthScope(spec.authScope)).toBe(true)
          expect(spec.authScope).toBe("authenticated")
        }

        const auth = makeAuth()
        const acpRegistry = AcpRegistryService.make({ offlineOnly: true })
        const runtimeStore = AgentRuntimeStore.makeMemory({ registry: acpRegistry })
        const offloadRouter = HybridOffloadRouter.make({ runtimeStore })

        yield* offloadRouter.recordDesktopLocalModels("acct_alice", "host_alice_mac", [
          {
            runtimeKind: "inkling",
            baseUrl: "http://127.0.0.1:8080",
            models: ["inkling-2-mini"],
            gpuLabel: "Apple Silicon M4 Max (64GB)",
            available: true,
            latencyMs: 95
          }
        ])

        const routeLayer = Layer.mergeAll(
          Layer.succeed(Auth, auth),
          Layer.succeed(AcpRegistryService, acpRegistry),
          Layer.succeed(AgentRuntimeStore, runtimeStore),
          Layer.succeed(HybridOffloadRouter, offloadRouter),
          HttpServer.layerServices
        )

        const { handler, dispose } = HttpRouter.toWebHandler(
          RuntimeRoutes.pipe(Layer.provide(routeLayer))
        )

        try {
          // 1. Unauthenticated requests strictly fail with 401
          const unauthGet = yield* Effect.promise(() =>
            handler(new Request("http://localhost/api/runtimes/offload-policy"))
          )
          expect(unauthGet.status).toBe(401)

          const unauthPut = yield* Effect.promise(() =>
            handler(
              new Request("http://localhost/api/runtimes/offload-policy", {
                method: "PUT",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ enabled: true })
              })
            )
          )
          expect(unauthPut.status).toBe(401)

          const unauthSavings = yield* Effect.promise(() =>
            handler(new Request("http://localhost/api/runtimes/offload-savings"))
          )
          expect(unauthSavings.status).toBe(401)

          // 2. Authenticated PUT updates policy and GET returns policy + discovered local models
          const aliceAuth = makeAuthHeader("acct_alice")
          const putRes = yield* Effect.promise(() =>
            handler(
              new Request("http://localhost/api/runtimes/offload-policy", {
                method: "PUT",
                headers: {
                  authorization: aliceAuth,
                  "content-type": "application/json"
                },
                body: JSON.stringify({
                  enabled: true,
                  preferredLocalRuntimeId: "inkling:inkling-2-mini",
                  offloadTaskKinds: ["grep_briefing", "slop_score"],
                  maxLatencyMs: 1_200
                })
              })
            )
          )
          expect(putRes.status).toBe(200)
          const putBody = (yield* Effect.promise(() => putRes.json())) as {
            readonly ok: boolean
            readonly policy: { readonly enabled: boolean; readonly maxLatencyMs: number }
          }
          expect(putBody.ok).toBe(true)
          expect(putBody.policy.enabled).toBe(true)
          expect(putBody.policy.maxLatencyMs).toBe(1_200)

          // Route a sub-task so savings summary has data
          yield* offloadRouter.routeSubTask("acct_alice", {
            taskKind: "grep_briefing",
            primaryRuntimeId: "native:openagents",
            estimatedTokens: 4_000
          })

          const getPolicyRes = yield* Effect.promise(() =>
            handler(
              new Request("http://localhost/api/runtimes/offload-policy", {
                headers: { authorization: aliceAuth }
              })
            )
          )
          expect(getPolicyRes.status).toBe(200)
          const getPolicyBody = (yield* Effect.promise(() => getPolicyRes.json())) as {
            readonly policy: { readonly enabled: boolean; readonly offloadTaskKinds: Array<string> }
            readonly discoveredLocalModels: Array<LocalGpuRuntimeDiscovery>
          }
          expect(getPolicyBody.policy.enabled).toBe(true)
          expect(getPolicyBody.policy.offloadTaskKinds).toEqual(["grep_briefing", "slop_score"])
          expect(getPolicyBody.discoveredLocalModels).toHaveLength(1)
          expect(getPolicyBody.discoveredLocalModels[0]?.models).toContain("inkling-2-mini")

          const savingsRes = yield* Effect.promise(() =>
            handler(
              new Request("http://localhost/api/runtimes/offload-savings", {
                headers: { authorization: aliceAuth }
              })
            )
          )
          expect(savingsRes.status).toBe(200)
          const savingsBody = (yield* Effect.promise(() => savingsRes.json())) as {
            readonly savings: {
              readonly offloadedCalls: number
              readonly totalTokensOffloaded: number
              readonly totalEstimatedSavedUsdMicros: number
            }
            readonly recentDecisions: Array<{ readonly routedTo: string }>
          }
          expect(savingsBody.savings.offloadedCalls).toBe(1)
          expect(savingsBody.savings.totalTokensOffloaded).toBe(4_000)
          expect(savingsBody.savings.totalEstimatedSavedUsdMicros).toBe(60_000)
          expect(savingsBody.recentDecisions[0]?.routedTo).toBe("local_open_weight")

          // Account isolation: Bob does not see Alice's policy or savings
          const bobRes = yield* Effect.promise(() =>
            handler(
              new Request("http://localhost/api/runtimes/offload-policy", {
                headers: { authorization: makeAuthHeader("acct_bob") }
              })
            )
          )
          expect(bobRes.status).toBe(200)
          const bobBody = (yield* Effect.promise(() => bobRes.json())) as {
            readonly policy: { readonly enabled: boolean }
          }
          expect(bobBody.policy.enabled).toBe(false)
        } finally {
          yield* Effect.promise(() => dispose())
        }

        // 3. Conversational MCP tool `runtimes_configure_offload` + OutputSchemaValidator + ProgressiveGateway
        const handlers = makeRuntimesToolkitHandlers({
          runtimeStore,
          acpRegistry,
          hybridOffloadRouter: offloadRouter
        })
        const fullMw = makeMcpAuthMiddleware(auth, {
          fallbackAccount: makeAccountCtx("acct_alice", ALL_MCP_SCOPES)
        })
        const mcpClient = yield* McpTest.makeClient(
          McpServer.toolkit(RuntimesMcpToolkit).pipe(
            Layer.provide(handlers),
            Layer.provide(fullMw.layer)
          ),
          {
            protocols: [McpProtocol.v2026_07_28],
            name: "ade6-mcp-test",
            version: "1.0.0"
          }
        )
        const listed = yield* mcpClient.listTools()
        const cfgTool = listed.tools.find((t) => t.name === "runtimes_configure_offload")
        expect(cfgTool).toBeDefined()
        const callRes = yield* mcpClient.callTool({
          name: "runtimes_configure_offload",
          arguments: {
            enabled: true,
            offload_task_kinds: ["grep_briefing", "email_triage", "prompt_suggestion"],
            max_latency_ms: 900
          }
        })
        expect(callRes.isError).not.toBe(true)
        expect(validateOutputAgainstSchema(callRes.structuredContent, cfgTool?.outputSchema)).toEqual(
          []
        )
        const updatedPolicy = yield* offloadRouter.getPolicy("acct_alice")
        expect(updatedPolicy.maxLatencyMs).toBe(900)
        expect(updatedPolicy.offloadTaskKinds).toEqual([
          "grep_briefing",
          "email_triage",
          "prompt_suggestion"
        ])

        // ProgressiveGateway discovery under `openagents.runtimes.configure_offload`
        const gwBase = Layer.mergeAll(
          Layer.succeed(Auth, auth),
          SessionEventStore.layerMemory,
          WorkerBackend.layerUnattached(),
          DesktopHostHub.layerMemory,
          Layer.succeed(AgentRuntimeStore, runtimeStore),
          Layer.succeed(AcpRegistryService, acpRegistry),
          Layer.succeed(HybridOffloadRouter, offloadRouter)
        )
        const gwLayer = ProgressiveGateway.layer.pipe(
          Layer.provide(SessionHub.layer.pipe(Layer.provideMerge(gwBase)))
        )
        yield* Effect.gen(function*() {
          const gw = yield* ProgressiveGateway
          const search = yield* gw.search(makeAccountCtx("acct_alice", ALL_MCP_SCOPES), {
            query: "offload",
            limit: 10
          })
          expect(search.items.some((i) => i.path === "openagents.runtimes.configure_offload")).toBe(
            true
          )
        }).pipe(Effect.provide(gwLayer))
      })
  )
})

// ---- 2. Fire Loop Early Failure Stopping (Pure Detector + SessionHub + WorkflowService) ----

describe("ADE-6 Fire Loop Early Failure Stopping", () => {
  it("detects repeated identical tool failures, circular A-B-A-B cycles, zero-progress edit/test loops, and token burn spikes without false positives", () => {
    const t0 = 1_800_000_000_000

    // (a) Repeated identical tool failures
    const twoFailures: ReadonlyArray<FireLoopEvent> = [
      {
        kind: "tool_result",
        toolName: "Bash",
        toolArgs: "pnpm deploy --prod",
        output: "Error: Missing API token",
        failed: true,
        exitCode: 1,
        createdAtMs: t0
      },
      {
        kind: "tool_result",
        toolName: "Bash",
        toolArgs: "pnpm deploy --prod",
        output: "Error: Missing API token",
        failed: true,
        exitCode: 1,
        createdAtMs: t0 + 2_000
      }
    ]
    expect(evaluateFireLoopEvents(twoFailures).shouldHalt).toBe(false)

    const threeFailures: ReadonlyArray<FireLoopEvent> = [
      ...twoFailures,
      {
        kind: "usage",
        inputTokens: 3_000,
        outputTokens: 1_000,
        createdAtMs: t0 + 3_000
      },
      {
        kind: "tool_result",
        toolName: "Bash",
        toolArgs: "pnpm deploy --prod",
        output: "Error: Missing API token",
        failed: true,
        exitCode: 1,
        createdAtMs: t0 + 4_000
      }
    ]
    const failVerdict = evaluateFireLoopEvents(threeFailures)
    expect(failVerdict.shouldHalt).toBe(true)
    expect(failVerdict.triggerKind).toBe("repeated_tool_failure")
    expect(failVerdict.rootCause).toContain("Bash(pnpm deploy --prod)")
    expect(failVerdict.evidence.length).toBeGreaterThanOrEqual(3)
    expect(failVerdict.tokensBurned).toBe(4_000)
    expect(failVerdict.estimatedCostUsdMicros).toBe(60_000)

    // (b) Circular action cycles (A -> B -> A -> B -> A -> B)
    const circularEvents: ReadonlyArray<FireLoopEvent> = [
      { kind: "tool_result", toolName: "Read", toolArgs: "src/a.ts", failed: false, createdAtMs: t0 },
      { kind: "tool_result", toolName: "Bash", toolArgs: "git status", failed: false, createdAtMs: t0 + 1_000 },
      { kind: "tool_result", toolName: "Read", toolArgs: "src/a.ts", failed: false, createdAtMs: t0 + 2_000 },
      { kind: "tool_result", toolName: "Bash", toolArgs: "git status", failed: false, createdAtMs: t0 + 3_000 },
      { kind: "tool_result", toolName: "Read", toolArgs: "src/a.ts", failed: false, createdAtMs: t0 + 4_000 },
      { kind: "tool_result", toolName: "Bash", toolArgs: "git status", failed: false, createdAtMs: t0 + 5_000 }
    ]
    const circularVerdict = evaluateFireLoopEvents(circularEvents)
    expect(circularVerdict.shouldHalt).toBe(true)
    expect(circularVerdict.triggerKind).toBe("circular_actions")
    expect(circularVerdict.rootCause).toContain("Read(src/a.ts) -> Bash(git status)")
    expect(circularVerdict.evidence).toHaveLength(3)

    // (c) Zero-progress edit/test loop (4x edit -> same failing test error digest)
    const editTestLoop: Array<FireLoopEvent> = []
    for (let i = 1; i <= 4; i += 1) {
      editTestLoop.push(
        {
          kind: "tool_result",
          toolName: "edit_file",
          toolArgs: `src/parser.ts attempt ${i}`,
          failed: false,
          createdAtMs: t0 + i * 5_000
        },
        {
          kind: "tool_result",
          toolName: "Bash",
          toolArgs: "pnpm test parser.test.ts",
          output: "FAIL src/parser.test.ts\nTypeError: Cannot read properties of undefined (reading 'tokens')",
          failed: true,
          exitCode: 1,
          createdAtMs: t0 + i * 5_000 + 2_000
        }
      )
    }
    const zeroProgressVerdict = evaluateFireLoopEvents(editTestLoop)
    expect(zeroProgressVerdict.shouldHalt).toBe(true)
    expect(zeroProgressVerdict.triggerKind).toBe("zero_progress")
    expect(zeroProgressVerdict.rootCause).toContain("4 times")
    expect(zeroProgressVerdict.evidence).toHaveLength(4)

    // Productive passing test resets zero-progress loop
    const recoveredRun: ReadonlyArray<FireLoopEvent> = [
      ...editTestLoop.slice(0, 6),
      {
        kind: "tool_result",
        toolName: "Bash",
        toolArgs: "pnpm test parser.test.ts",
        output: "PASS src/parser.test.ts",
        failed: false,
        exitCode: 0,
        createdAtMs: t0 + 25_000
      }
    ]
    expect(evaluateFireLoopEvents(recoveredRun).shouldHalt).toBe(false)

    // (d) Token-burn velocity spike without tool progress
    const tokenSpike: ReadonlyArray<FireLoopEvent> = [
      { kind: "started", createdAtMs: t0 },
      { kind: "usage", inputTokens: 12_000, outputTokens: 4_000, createdAtMs: t0 + 10_000 },
      { kind: "usage", inputTokens: 10_000, outputTokens: 5_000, createdAtMs: t0 + 25_000 }
    ]
    const spikeVerdict = evaluateFireLoopEvents(tokenSpike, { maxTokenVelocityPerMin: 24_000 })
    expect(spikeVerdict.shouldHalt).toBe(true)
    expect(spikeVerdict.triggerKind).toBe("token_burn_spike")
    expect(spikeVerdict.tokensBurned).toBe(31_000)
    expect(spikeVerdict.estimatedCostUsdMicros).toBe(465_000)

    // Normal low-velocity turn does not false-positive
    const normalTurn: ReadonlyArray<FireLoopEvent> = [
      { kind: "started", createdAtMs: t0 },
      { kind: "usage", inputTokens: 2_000, outputTokens: 600, createdAtMs: t0 + 8_000 },
      { kind: "tool_result", toolName: "Read", toolArgs: "README.md", failed: false, createdAtMs: t0 + 9_000 }
    ]
    expect(evaluateFireLoopEvents(normalTurn).shouldHalt).toBe(false)

    // Regression: productive multi-file Write batch followed 1ms later by the step's
    // trailing usage/stats event (e.g. 9.65k or 18.1k output tokens) MUST NOT halt as a
    // 0ms token_burn_spike (root cause of conversation 220cf65b premature halts).
    const multiFileWriteBatch: ReadonlyArray<FireLoopEvent> = [
      { kind: "started", createdAtMs: t0 },
      { kind: "thinking_delta", output: "Planning core package files...", createdAtMs: t0 + 40_000 },
      {
        kind: "tool_result",
        toolName: "Bash",
        toolArgs: "Write /workspace/openagents/web/packages/effect-3d/src/errors.ts",
        output: "Created file successfully",
        failed: false,
        exitCode: 0,
        createdAtMs: t0 + 250_000
      },
      {
        kind: "tool_result",
        toolName: "Bash",
        toolArgs: "Write /workspace/openagents/web/packages/effect-3d/src/math.ts",
        output: "Created file successfully",
        failed: false,
        exitCode: 0,
        createdAtMs: t0 + 250_001
      },
      {
        kind: "tool_result",
        toolName: "Bash",
        toolArgs: "Write /workspace/openagents/web/packages/effect-3d/src/ecs.ts",
        output: "Created file successfully",
        failed: false,
        exitCode: 0,
        createdAtMs: t0 + 250_002
      },
      // Trailing stats event emitted right after the tool results of the same step
      { kind: "usage", outputTokens: 18_127, createdAtMs: t0 + 250_003 },
      // Follow-up concise assistant summary step
      { kind: "usage", outputTokens: 1_200, createdAtMs: t0 + 260_000 }
    ]
    expect(evaluateFireLoopEvents(multiFileWriteBatch, { maxTokenVelocityPerMin: 24_000 }).shouldHalt).toBe(
      false
    )

    // Regression: a single long reasoning/code-gen step with no second unproductive step
    // must not trigger a single-sample velocity spike.
    const singleLargeStep: ReadonlyArray<FireLoopEvent> = [
      { kind: "started", createdAtMs: t0 },
      { kind: "usage", outputTokens: 18_127, createdAtMs: t0 + 180_000 }
    ]
    expect(evaluateFireLoopEvents(singleLargeStep, { maxTokenVelocityPerMin: 24_000 }).shouldHalt).toBe(
      false
    )
  })

  it.effect(
    "halts a live SessionHub run on repeated failing commands, persists a canonical fire_loop_halt event, and dispatches MobilePushService.notifyStateTransition",
    () =>
      Effect.gen(function*() {
        const mobilePush = MobilePushService.makeMemory()
        const fireLoopMonitor = FireLoopMonitor.make({ maxRepeatedToolFailures: 3 })

        // Register a reachable mobile device so notifyStateTransition queues a transition
        yield* mobilePush.registerDevice("acct_fireloop", {
          deviceId: "ios_fireloop_1",
          platform: "ios",
          deviceName: "Chris iPhone",
          pushToken: "apns_token_fireloop_0123456789"
        })

        let emitWorkerEvent: ((ev: WorkerEvent) => void) | null = null
        const stopCalls: Array<{ readonly interrupt: boolean }> = []

        const mockBackend = WorkerBackend.of({
          mode: "local_worker",
          health: () =>
            Effect.succeed({
              mode: "local_worker",
              controlPlaneOk: true,
              worker: {
                binary: "mock-oa-worker",
                source: "mock",
                ready: true,
                label: "mock-fireloop-worker"
              }
            }),
          attach: (opts) =>
            Effect.sync(() => {
              emitWorkerEvent = opts.onEvent
              const attached: AttachedWorkerSession = {
                mode: "local_worker",
                pid: 4242,
                sandboxId: null,
                persistEvents: true,
                sendTask: () =>
                  Effect.sync(() => {
                    opts.onEvent({
                      kind: "turn",
                      id: "turn-1",
                      turn: 1,
                      text: "Fix deployment build",
                      source: "task"
                    })
                  }),
                sendAnswer: () => Effect.void,
                sendSteer: () => Effect.void,
                sendStop: (req) =>
                  Effect.sync(() => {
                    stopCalls.push({ interrupt: req?.interrupt === true })
                  })
              }
              return attached
            })
        })

        const baseLayer = Layer.mergeAll(
          SessionEventStore.layerMemory,
          Layer.succeed(WorkerBackend, mockBackend),
          Layer.succeed(MobilePushService, mobilePush),
          Layer.succeed(FireLoopMonitor, fireLoopMonitor)
        )
        const hubLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))

        yield* Effect.gen(function*() {
          const hub = yield* SessionHub
          const store = yield* SessionEventStore
          const sessionId = "ses_fireloop_live_1"
          yield* hub.startTurn(
            sessionId,
            { task: "Fix deployment build" },
            { accountId: "acct_fireloop", accountKind: "person" }
          )
          assert(emitWorkerEvent !== null)

          emitWorkerEvent({
            kind: "stats",
            ttftMs: 120,
            decodeMs: 400,
            outputTokens: 1_500
          })

          // Emit 3 identical failing Bash commands -> trips Fire Loop
          for (let i = 0; i < 3; i += 1) {
            emitWorkerEvent({
              kind: "command",
              command: "pnpm build:prod",
              exit: 1,
              timedOut: false,
              output: "Error: ENOENT missing .env.production"
            })
          }

          // Flush the asynchronous SessionHub persistChain promises (non-TestClock real microtask boundary)
          yield* Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 25)))

          // 1. Worker stop signal dispatched with interrupt: true
          expect(stopCalls).toEqual([{ interrupt: true }])

          // 2. Snapshot settled cleanly to ready with Fire Loop summary
          const snap = yield* hub.getSnapshot(sessionId, { accountId: "acct_fireloop" })
          expect(snap.status).toBe("ready")
          expect(snap.lastError).toContain("repeated identical tool failures")

          // 3. Canonical `fire_loop_halt` notice persisted in SessionEventStore
          const persisted = yield* loadAllConversationEvents(store, "acct_fireloop", sessionId)
          const haltRow = persisted.find((ev) => ev.stopReason === FIRE_LOOP_HALT_EVENT_TYPE)
          expect(haltRow).toBeDefined()
          const decodedVerdict = haltRow ? decodeFireLoopHaltCloudEvent(haltRow) : null
          expect(decodedVerdict?.shouldHalt).toBe(true)
          expect(decodedVerdict?.triggerKind).toBe("repeated_tool_failure")
          expect(decodedVerdict?.rootCause).toContain("pnpm build:prod")
          expect(decodedVerdict?.evidence.length).toBeGreaterThanOrEqual(3)

          // 4. MobilePushService received an immediate Fire Loop notification
          const pushes = yield* mobilePush.listRecordedTransitions("acct_fireloop", {
            conversationId: sessionId
          })
          expect(pushes.length).toBeGreaterThanOrEqual(1)
          const firePush = pushes.find((p) => (p.detail ?? "").includes("Fire Loop halted run"))
          expect(firePush).toBeDefined()
          expect(firePush?.triggerKind).toBe("turn_failed")
          expect(firePush?.deepLink).toContain(sessionId)
        }).pipe(Effect.provide(hubLayer))
      })
  )

  it.effect(
    "guards durable WorkflowService steps against runaway retry failure loops and halts early via Fire Loop",
    () =>
      Effect.gen(function*() {
        const fireLoopMonitor = FireLoopMonitor.make({ maxRepeatedToolFailures: 3 })
        const mobilePush = MobilePushService.makeMemory()
        yield* mobilePush.registerDevice("acct_wf_fire", {
          deviceId: "ios_wf_1",
          platform: "ios",
          pushToken: "apns_wf_token_0123456789"
        })

        let attemptsExecuted = 0
        const runawayWorkflow = defineWorkflow(
          "deploy-pipeline",
          {
            version: 1,
            description: "Runaway retry guard test",
            payload: Schema.Struct({ target: Schema.String }),
            returns: Schema.String
          },
          () =>
            Effect.gen(function*() {
              return yield* step(
                "push-release",
                {
                  returns: Schema.String,
                  retry: { times: 8 }
                },
                Effect.suspend(() => {
                  attemptsExecuted += 1
                  return Effect.fail(new Error("ECONNREFUSED registry.internal:443"))
                })
              )
            })
        )

        const wfLayer = WorkflowService.layerScoped({
          fireLoopMonitor,
          mobilePush
        })

        yield* Effect.gen(function*() {
          const wf = yield* WorkflowService
          const def = yield* wf.registerWorkflow({
            projectId: "proj_wf_fire",
            accountId: "acct_wf_fire",
            handle: runawayWorkflow
          })
          const started = yield* wf.startRun({
            projectId: "proj_wf_fire",
            accountId: "acct_wf_fire",
            workflowId: def.workflowId,
            payload: { target: "staging" }
          })
          const settled = yield* wf.awaitRun(started.runId)

          // Stopped early at 3 attempts instead of burning all 9 attempts (1 + 8 retries)!
          expect(attemptsExecuted).toBe(3)
          expect(settled.status).toBe("stopped")
          expect(settled.detail).toContain("Fire Loop halted workflow")
          expect(settled.steps[0]?.detail).toContain("[fire_loop_halt]")

          // Mobile push alert dispatched for the halted workflow
          const pushes = yield* mobilePush.listRecordedTransitions("acct_wf_fire", {
            conversationId: started.runId
          })
          expect(pushes.some((p) => (p.detail ?? "").includes("Fire Loop halted workflow"))).toBe(
            true
          )
        }).pipe(Effect.provide(wfLayer))
      })
  )
})

// ---- 3. Desktop Local GPU / Ollama / Inkling Auto-Discovery & Byte-Identical Bridge ----

describe("ADE-6 Desktop Local GPU / Ollama / Inkling Discovery & Bridge Parity", () => {
  it("probes mock local Ollama /api/tags and Inkling /v1/models, surfaces in __oa_acp_runtime__ & heartbeat capabilities, and verifies byte-identical bridge scripts", async () => {
    // 1. Start mock loopback Ollama & Inkling servers on ephemeral ports
    const ollamaServer = http.createServer((req, res) => {
      if (req.url === "/api/tags") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            models: [
              { name: "qwen3-coder:7b" },
              { name: "inkling-2-mini:latest" }
            ]
          })
        )
        return
      }
      res.writeHead(404)
      res.end()
    })

    const inklingServer = http.createServer((req, res) => {
      if (req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            object: "list",
            data: [{ id: "inkling-2-mini" }]
          })
        )
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve) => ollamaServer.listen(0, "127.0.0.1", resolve))
    await new Promise<void>((resolve) => inklingServer.listen(0, "127.0.0.1", resolve))

    try {
      const ollamaPort = (ollamaServer.address() as AddressInfo).port
      const inklingPort = (inklingServer.address() as AddressInfo).port
      const mockEndpoints = [
        { runtimeKind: "ollama", baseUrl: `http://127.0.0.1:${ollamaPort}`, probePath: "/api/tags" },
        { runtimeKind: "inkling", baseUrl: `http://127.0.0.1:${inklingPort}`, probePath: "/v1/models" }
      ]

      // Direct passive probe
      const probed = await probeLocalOpenWeightModels({
        fetchImpl: nodeLoopbackFetch,
        endpoints: mockEndpoints,
        gpuLabel: "Apple Silicon Metal (32GB)"
      })
      expect(probed.availableCount).toBe(2)
      expect(probed.gpuLabel).toBe("Apple Silicon Metal (32GB)")
      const ollamaEntry = probed.runtimes.find((r) => r.runtimeKind === "ollama")
      expect(ollamaEntry?.available).toBe(true)
      expect(ollamaEntry?.models).toEqual(["inkling-2-mini:latest", "qwen3-coder:7b"])
      const inklingEntry = probed.runtimes.find((r) => r.runtimeKind === "inkling")
      expect(inklingEntry?.available).toBe(true)
      expect(inklingEntry?.models).toEqual(["inkling-2-mini"])

      // Capability tag round-trip via shared parser
      const parsedCaps = parseLocalModelCapabilityTags(probed.capabilityTags, "host_mbp_1")
      expect(parsedCaps).toHaveLength(2)
      expect(parsedCaps[0]?.desktopHostId).toBe("host_mbp_1")
      expect(parsedCaps[0]?.models).toContain("inkling-2-mini:latest")

      // Exposed via `__oa_acp_runtime__` probe command
      const acpProbeRes = await executeDesktopAcpRuntimeCommand(
        '__oa_acp_runtime__ {"action":"probe"}',
        {
          fetchImpl: nodeLoopbackFetch,
          probeOpts: {
            pathEnv: "",
            localModelProbeOpts: {
              fetchImpl: nodeLoopbackFetch,
              endpoints: mockEndpoints,
              gpuLabel: "Apple Silicon Metal (32GB)"
            }
          }
        }
      )
      assert(acpProbeRes !== null)
      expect(acpProbeRes.exitCode).toBe(0)
      const acpJson = JSON.parse(acpProbeRes.stdout.trim()) as {
        readonly ok: boolean
        readonly localGpuLabel: string
        readonly localOpenWeightModels: ReadonlyArray<LocalGpuRuntimeDiscovery>
        readonly localCapabilityTags: ReadonlyArray<string>
      }
      expect(acpJson.ok).toBe(true)
      expect(acpJson.localGpuLabel).toBe("Apple Silicon Metal (32GB)")
      expect(acpJson.localOpenWeightModels.filter((r) => r.available)).toHaveLength(2)
      expect(acpJson.localCapabilityTags.length).toBe(2)

      // Exposed via heartbeat telemetry collector capabilities
      const collector = createHostTelemetryCollector([], 2, {
        localModelProbeOpts: {
          fetchImpl: nodeLoopbackFetch,
          endpoints: mockEndpoints,
          gpuLabel: "Apple Silicon Metal (32GB)"
        }
      })
      await collector.refreshLocalModels?.()
      const caps = collector(0)
      expect(caps.some((c) => c.startsWith("local_llm:v1:ollama|"))).toBe(true)
      expect(caps.some((c) => c.startsWith("local_llm:v1:inkling|"))).toBe(true)
    } finally {
      await new Promise<void>((resolve) => ollamaServer.close(() => resolve()))
      await new Promise<void>((resolve) => inklingServer.close(() => resolve()))
    }

    // 2. Assert scripts/desktop-host-bridge.mjs === public/desktop-host-bridge.mjs byte-for-byte
    const repoRoot = path.resolve(import.meta.dirname, "../..")
    const [scriptsBuf, publicBuf] = await Promise.all([
      fs.readFile(path.join(repoRoot, "scripts/desktop-host-bridge.mjs")),
      fs.readFile(path.join(repoRoot, "public/desktop-host-bridge.mjs"))
    ])
    expect(Buffer.compare(scriptsBuf, publicBuf)).toBe(0)
  })
})

// ---- 4. @effect/ui HtmlPlay Test for Quiet Monochrome FireLoopNotice ----

describe("ADE-6 Monochrome @effect/ui FireLoopNotice Component", () => {
  it.effect(
    "renders root cause, evidence, and cost/savings receipt in pure monochrome and emits Steer & Resume actions cleanly",
    () =>
      Effect.gen(function*() {
        const sampleVerdict: FireLoopVerdict = {
          shouldHalt: true,
          triggerKind: "repeated_tool_failure",
          summary: "Halted after 3 repeated identical tool failures (Bash(pnpm deploy)).",
          rootCause: 'Bash(pnpm deploy) failed 3 consecutive times with "missing token".',
          suggestedNextStep: "Provide the deploy token or inspect staging config before retrying.",
          evidence: [
            "Failure #1: Bash(pnpm deploy) -> missing token",
            "Failure #2: Bash(pnpm deploy) -> missing token",
            "Failure #3: Bash(pnpm deploy) -> missing token"
          ],
          tokensBurned: 12_400,
          estimatedCostUsdMicros: 186_000,
          estimatedSavedUsdMicros: 279_000
        }

        const emitted: Array<string> = []

        const HarnessMsg = UiSchema.TaggedEnum({
          Steered: { prompt: Schema.String },
          Resumed: {}
        })

        const Harness = Html.component({
          name: "FireLoopNoticeHarness",
          model: Schema.Struct({
            lastAction: Schema.String
          }),
          message: HarnessMsg
        }).make({
          init: () => ({ lastAction: "idle" }),
          update: {
            Steered: ($, { prompt }) => {
              emitted.push(`steer:${prompt}`)
              return $.evolve({ lastAction: `steered:${prompt}` })
            },
            Resumed: ($) => {
              emitted.push("resume")
              return $.evolve({ lastAction: "resumed" })
            }
          },
          view: (h, model) =>
            h.div.children(
              h.span.attrs({ "data-testid": "harness-last-action" }).children(model.lastAction),
              FireLoopNotice(h, {
                key: "notice-1",
                props: {
                  verdict: sampleVerdict,
                  sessionId: "ses_ui_1",
                  turnId: "trn_ui_1"
                },
                onEmit: {
                  RequestedSteer: ({ prompt }) => HarnessMsg.Steered({ prompt }),
                  RequestedResume: () => HarnessMsg.Resumed()
                }
              })
            )
        })

        const play = yield* HtmlPlay.make(Harness, {})
        yield* play.expect(Locator.testId("fire-loop-notice")).toExist()
        yield* play
          .expect(Locator.testId("fire-loop-notice-trigger"))
          .toHaveText("Repeated tool failure")
        yield* play
          .expect(Locator.testId("fire-loop-notice-root-cause"))
          .toHaveText('Bash(pnpm deploy) failed 3 consecutive times with "missing token".')
        yield* play
          .expect(Locator.testId("fire-loop-notice-cost"))
          .toHaveText("12.4k tok · $0.19 burned · ~$0.28 saved")
        yield* play.expect(Locator.testId("fire-loop-notice-evidence")).toExist()

        // Toggle evidence collapsed and back open
        yield* play.click(Locator.testId("fire-loop-notice-evidence-toggle"))
        yield* play.expect(Locator.testId("fire-loop-notice-evidence")).toBeAbsent()
        yield* play.click(Locator.testId("fire-loop-notice-evidence-toggle"))
        yield* play.expect(Locator.testId("fire-loop-notice-evidence")).toExist()

        // Click Steer & Resume buttons
        yield* play.click(Locator.testId("fire-loop-notice-steer-btn"))
        yield* play.click(Locator.testId("fire-loop-notice-resume-btn"))
        expect(emitted).toEqual([
          "steer:Provide the deploy token or inspect staging config before retrying.",
          "resume"
        ])
        yield* play.expect(Locator.testId("harness-last-action")).toHaveText("resumed")
      }).pipe(Effect.provide(TestHost.layer()))
  )
})
