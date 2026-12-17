import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import type { SynthesizedPluginManifestV1 } from "@openagentsinc/shared/test-time-capabilities.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import {
  CODER_ROUTE_V3_SCHEMA,
  DEFAULT_DISK_FLOOR_MB,
  DEFAULT_HEAVY_RAM_FLOOR_MB,
  DEFAULT_MAX_CPU_LOAD_PCT,
  DEFAULT_RAM_FLOOR_MB,
  OpenAgentsCloudRouter,
  STATION_FRESH_MS,
  buildCloudRouteQuestionSet,
  desktopHostPresenceToStationFacts,
  evaluateStationEligibility,
  makeOpenAgentsCloudRouter,
  type CoderRouteV3Record,
  type DescribeStationFacts,
  type SystemOneLiveDoor
} from "../server/OpenAgentsCloudRouter.ts"
import { normalizeInferenceRequestBody } from "../server/routes/inferenceRoutes.ts"

const NOW_MS = 1_750_000_000_000

const makeStation = (overrides: Partial<DescribeStationFacts> = {}): DescribeStationFacts => ({
  stationId: "mac-studio",
  displayName: "Mac Studio",
  reportedAtMs: NOW_MS - 5_000,
  disk_free_mb: 180_000,
  ram_free_mb: 32_768,
  cpu_load_pct: 18,
  active_agents: 1,
  os_kind: "macos",
  has_gpu: true,
  keep_clear: false,
  account_capacity_ok: true,
  apple_builds: true,
  agent_q_ready: true,
  ...overrides
})

describe("OpenAgentsCloudRouter — DescribeStation eligibility & #authority parity (#14602)", () => {
  it("enforces freshness, keep_clear, account capacity, disk/RAM floors, CPU load, active agents, macOS and GPU needs", () => {
    const base = makeStation()
    const ok = evaluateStationEligibility(base, { weight: "medium", needs: "none", nowMs: NOW_MS })
    expect(ok).toEqual({ stationId: "mac-studio", eligible: true, blockingFact: null })

    expect(
      evaluateStationEligibility(makeStation({ reportedAtMs: NOW_MS - STATION_FRESH_MS - 1 }), {
        weight: "light",
        needs: "none",
        nowMs: NOW_MS
      }).blockingFact
    ).toBe("not_reachable")

    // Never dispatch light or heavy work to a keep_clear machine
    expect(
      evaluateStationEligibility(makeStation({ keep_clear: true }), {
        weight: "light",
        needs: "none",
        nowMs: NOW_MS
      }).blockingFact
    ).toBe("keep_clear")
    expect(
      evaluateStationEligibility(makeStation({ keep_clear: true }), {
        weight: "heavy",
        needs: "none",
        nowMs: NOW_MS
      }).blockingFact
    ).toBe("keep_clear")

    expect(
      evaluateStationEligibility(makeStation({ account_capacity_ok: false }), {
        weight: "light",
        needs: "none",
        nowMs: NOW_MS
      }).blockingFact
    ).toBe("account_capacity_exhausted")

    // Disk floor boundary (20480 MB)
    expect(
      evaluateStationEligibility(makeStation({ disk_free_mb: DEFAULT_DISK_FLOOR_MB - 1 }), {
        weight: "light",
        needs: "none",
        nowMs: NOW_MS
      }).blockingFact
    ).toBe("disk_below_floor")
    expect(
      evaluateStationEligibility(makeStation({ disk_free_mb: DEFAULT_DISK_FLOOR_MB }), {
        weight: "light",
        needs: "none",
        nowMs: NOW_MS
      }).eligible
    ).toBe(true)

    // RAM floor boundary (2048 MB ordinary, 4096 MB heavy)
    expect(
      evaluateStationEligibility(makeStation({ ram_free_mb: DEFAULT_RAM_FLOOR_MB - 1 }), {
        weight: "medium",
        needs: "none",
        nowMs: NOW_MS
      }).blockingFact
    ).toBe("ram_below_floor")
    expect(
      evaluateStationEligibility(makeStation({ ram_free_mb: DEFAULT_HEAVY_RAM_FLOOR_MB - 1 }), {
        weight: "heavy",
        needs: "none",
        nowMs: NOW_MS
      }).blockingFact
    ).toBe("ram_below_floor")
    expect(
      evaluateStationEligibility(makeStation({ ram_free_mb: DEFAULT_HEAVY_RAM_FLOOR_MB }), {
        weight: "heavy",
        needs: "none",
        nowMs: NOW_MS
      }).eligible
    ).toBe(true)

    // CPU ceiling boundary (95%)
    expect(
      evaluateStationEligibility(makeStation({ cpu_load_pct: DEFAULT_MAX_CPU_LOAD_PCT }), {
        weight: "light",
        needs: "none",
        nowMs: NOW_MS
      }).blockingFact
    ).toBe("cpu_overloaded")
    expect(
      evaluateStationEligibility(makeStation({ cpu_load_pct: DEFAULT_MAX_CPU_LOAD_PCT - 1 }), {
        weight: "light",
        needs: "none",
        nowMs: NOW_MS
      }).eligible
    ).toBe(true)

    // Agent limit & nothing_heavy
    expect(
      evaluateStationEligibility(makeStation({ max_agents: 2, active_agents: 2 }), {
        weight: "light",
        needs: "none",
        nowMs: NOW_MS
      }).blockingFact
    ).toBe("at_agent_limit")
    expect(
      evaluateStationEligibility(makeStation({ nothing_heavy: true }), {
        weight: "heavy",
        needs: "none",
        nowMs: NOW_MS
      }).blockingFact
    ).toBe("too_heavy_for_station")
    expect(
      evaluateStationEligibility(makeStation({ nothing_heavy: true }), {
        weight: "medium",
        needs: "none",
        nowMs: NOW_MS
      }).eligible
    ).toBe(true)

    // Mac-only tasks require macOS; GPU tasks require has_gpu
    expect(
      evaluateStationEligibility(makeStation({ os_kind: "linux", apple_builds: false }), {
        weight: "medium",
        needs: "apple",
        nowMs: NOW_MS
      }).blockingFact
    ).toBe("requires_macos")
    expect(
      evaluateStationEligibility(makeStation({ os_kind: "windows", apple_builds: false }), {
        weight: "medium",
        needs: "apple",
        nowMs: NOW_MS
      }).blockingFact
    ).toBe("requires_macos")
    expect(
      evaluateStationEligibility(makeStation({ has_gpu: false }), {
        weight: "medium",
        needs: "gpu",
        nowMs: NOW_MS
      }).blockingFact
    ).toBe("requires_gpu")
  })
})

describe("OpenAgentsCloudRouter — System One cascade, enrolled Agent Q dispatch, and coder.route.v3", () => {
  it("cascades gemini-decision-1 -> elephant-1 -> mammoth-1 and logs structured coder.route.v3 records", async () => {
    const visitedDoors: Array<SystemOneLiveDoor> = []
    const capturedRecords: Array<CoderRouteV3Record> = []

    const router = makeOpenAgentsCloudRouter({
      doorAdapter: (door) => {
        visitedDoors.push(door)
        if (door === "gemini-decision-1") {
          return Effect.fail({ reason: "gemini_rate_limited" })
        }
        if (door === "elephant-1") {
          return Effect.fail({ reason: "no_elephant_url" })
        }
        return Effect.succeed({
          modelIdentity: "mammoth-1",
          rawProbs: {
            station: { "mac-studio": 0.88, cloud_sandbox: 0.12 },
            engine: { "agent-q": 0.91, claude: 0.09 },
            effort: { high: 0.84, medium: 0.16 }
          },
          station: "mac-studio",
          stationProb: 0.88,
          engine: "agent-q",
          engineProb: 0.91,
          effort: "high",
          weight: "medium",
          needs: "apple",
          difficulty: 3,
          latencyMs: 142
        })
      },
      onRouteRecord: (_acct, rec) => capturedRecords.push(rec)
    })

    const mac = makeStation({ stationId: "mac-studio", displayName: "Mac Studio", os_kind: "macos" })
    const linux = makeStation({
      stationId: "linux-box",
      displayName: "Linux Box",
      os_kind: "linux",
      apple_builds: false,
      keep_clear: true
    })

    const decision = await Effect.runPromise(
      router.routeTurn("acct_1", {
        prompt: "Build the iOS app in Xcode and run tests",
        stations: [mac, linux],
        nowMs: NOW_MS
      })
    )

    expect(visitedDoors).toEqual(["gemini-decision-1", "elephant-1", "mammoth-1"])
    expect(decision.door).toBe("mammoth-1")
    expect(decision.chosenStation).toBe("mac-studio")
    expect(decision.chosenEngine).toBe("agent-q")
    expect(decision.chosenEffort).toBe("high")
    expect(decision.dispatchSubstrate).toBe("world.remote-host")
    expect(decision.receipt.line).toBe("Cloud · Routed -> Agent Q / Mac Studio")
    expect(decision.receipt.computeCostUsdMicros).toBe(0)
    expect(decision.receipt.fallbackReason).toContain("gemini-decision-1:gemini_rate_limited")
    expect(decision.blockedStations).toEqual([{ station_id: "linux-box", fact: "keep_clear" }])

    // coder.route.v3 verification for offline ReAnchor D2/D3 calibration
    expect(capturedRecords.length).toBe(1)
    const rec = capturedRecords[0]!
    expect(rec.schema).toBe(CODER_ROUTE_V3_SCHEMA)
    expect(rec.model_identity).toBe("mammoth-1")
    expect(rec.question_set_digest).toMatch(/^[0-9a-f]{64}$/)
    expect(rec.raw_probs["station"]?.["mac-studio"]).toBe(0.88)
    expect(rec.raw_probs["engine"]?.["agent-q"]).toBe(0.91)
    expect(rec.chosen_station).toBe("mac-studio")
    expect(rec.chosen_engine).toBe("agent-q")
    expect(rec.chosen_effort).toBe("high")
    expect(rec.latency_ms).toBe(142)
    expect(rec.user_override).toBeUndefined()
  })

  it("refuses ineligible stations even when System One names them, and supports Split Inference & user_override", async () => {
    const router = makeOpenAgentsCloudRouter({
      doorAdapter: (door) => {
        if (door === "gemini-decision-1") {
          return Effect.succeed({
            modelIdentity: "gemini-decision-1",
            rawProbs: {
              station: { "keep-clear-mac": 0.96, "rtx-split": 0.04 },
              engine: { "agent-q": 0.92 },
              effort: { high: 0.9 }
            },
            // Model tries to pick the keep_clear station! Policy MUST reject it.
            station: "keep-clear-mac",
            stationProb: 0.96,
            engine: "agent-q",
            engineProb: 0.92,
            effort: "high",
            weight: "heavy",
            needs: "gpu",
            difficulty: 4,
            latencyMs: 95
          })
        }
        return Effect.fail({ reason: "unused" })
      }
    })

    const keepClearMac = makeStation({
      stationId: "keep-clear-mac",
      displayName: "Keep Clear Mac",
      keep_clear: true
    })
    const rtxSplit = makeStation({
      stationId: "rtx-split",
      displayName: "RTX 4080 Rig",
      os_kind: "linux",
      apple_builds: false,
      has_gpu: true,
      split_inference_url: "https://rtx-rig.tailnet.ts.net/v1/split"
    })

    const decision = await Effect.runPromise(
      router.routeTurn("acct_split", {
        prompt: "Train a small LoRA adapter on GPU",
        stations: [keepClearMac, rtxSplit],
        userOverride: "rtx-split",
        nowMs: NOW_MS
      })
    )

    expect(decision.chosenStation).toBe("rtx-split")
    expect(decision.dispatchSubstrate).toBe("split_inference")
    expect(decision.splitInferenceUrl).toBe("https://rtx-rig.tailnet.ts.net/v1/split")
    expect(decision.receipt.line).toBe("Cloud · Routed -> Split Inference / RTX 4080 Rig")
    expect(decision.receipt.splitInference).toBe(true)
    expect(decision.routeRecord.user_override).toBe("rtx-split")
    expect(decision.blockedStations).toEqual([{ station_id: "keep-clear-mac", fact: "keep_clear" }])
  })

  it("fails closed when a Mac-only task has no eligible macOS station, and stops immediately on Gemini safety refusals", async () => {
    const router = makeOpenAgentsCloudRouter({
      doorAdapter: () =>
        Effect.succeed({
          modelIdentity: "gemini-decision-1",
          rawProbs: { needs: { apple: 0.97 } },
          needs: "apple",
          weight: "medium",
          effort: "medium",
          latencyMs: 60
        })
    })
    const linuxOnly = makeStation({
      stationId: "linux-only",
      os_kind: "linux",
      apple_builds: false
    })
    const macFailure = await Effect.runPromise(
      Effect.flip(
        router.routeTurn("acct_apple", {
          prompt: "Archive and sign the iOS TestFlight IPA",
          stations: [linuxOnly],
          nowMs: NOW_MS
        })
      )
    )
    expect(macFailure.code).toBe("no_eligible_target")
    expect(macFailure.status).toBe(422)

    // Final safety refusal from Gemini must NOT cascade to elephant-1 or mammoth-1
    const called: Array<string> = []
    const safetyRouter = makeOpenAgentsCloudRouter({
      doorAdapter: (door) => {
        called.push(door)
        return Effect.fail({ reason: "safety_block", final: true })
      }
    })
    const safetyErr = await Effect.runPromise(
      Effect.flip(
        safetyRouter.routeTurn("acct_safety", {
          prompt: "blocked prompt",
          nowMs: NOW_MS
        })
      )
    )
    expect(called).toEqual(["gemini-decision-1"])
    expect(safetyErr.code).toBe("refused_by_door")
    expect(safetyErr.status).toBe(400)
  })

  it("bridges live DesktopHostHub enrolled hosts into DescribeStation facts", async () => {
    const hub = DesktopHostHub.makeMemory()
    await Effect.runPromise(
      hub.registerHost("acct_hub", {
        hostId: "host_mbp_m4",
        label: "MBP M4 Max",
        hostname: "mbp-m4.local",
        platform: "darwin",
        arch: "arm64",
        workspaceRoots: ["/Users/dev/openagents"],
        capabilities: [
          "agent_q",
          "apple_builds",
          "gpu:Apple M4 Max",
          "cpus:16",
          "load1m:2.4",
          "memFreeGb:42",
          "memTotalGb:64"
        ]
      })
    )

    const listed = await Effect.runPromise(hub.listHosts("acct_hub"))
    expect(listed.hosts.length).toBe(1)
    const bridged = desktopHostPresenceToStationFacts(listed.hosts[0]!)
    expect(bridged.os_kind).toBe("macos")
    expect(bridged.has_gpu).toBe(true)
    expect(bridged.keep_clear).toBe(false)
    expect(bridged.account_capacity_ok).toBe(true)

    const router = makeOpenAgentsCloudRouter({
      desktopHub: hub,
      doorAdapter: () => Effect.fail({ reason: "offline_test" })
    })
    const routed = await Effect.runPromise(
      router.routeTurn("acct_hub", {
        prompt: "Build iOS app with Xcode",
        nowMs: Date.now()
      })
    )
    expect(routed.door).toBe("fallback")
    expect(routed.chosenStation).toBe("host_mbp_m4")
    expect(routed.receipt.line).toBe("Cloud · Routed -> Agent Q / MBP M4 Max")
  })
})

describe("Hosted /api/v1/inference gateway integration for model: \"openagents\"", () => {
  it("normalizes model: \"openagents\" and instantiates OpenAgentsCloudRouter.layerMemory", async () => {
    const normalized = normalizeInferenceRequestBody({
      model: "openagents",
      messages: [{ role: "user", content: "hello cloud" }]
    })
    expect(normalized.ok).toBe(true)
    if (normalized.ok) {
      expect(normalized.value.model).toBe("google/gemini-4-neon")
    }
    const records = await Effect.runPromise(
      Effect.gen(function*() {
        const router = yield* OpenAgentsCloudRouter
        return yield* router.listRouteRecords("acct_u2_test", 10)
      }).pipe(Effect.provide(OpenAgentsCloudRouter.layerMemory()))
    )
    expect(records).toEqual([])
  })
})

describe("OpenAgentsCloudRouter — Full Episode 289 Capability Routes & Live Plugin Dispatch (#14604)", () => {
  it("routes across all 7 Episode 289 capability routes and dynamically dispatches verified plugins", async () => {
    const router = makeOpenAgentsCloudRouter({
      doorAdapter: () => Effect.fail({ reason: "offline_289_route_test" })
    })

    const mac = makeStation({ stationId: "mac-studio", displayName: "Mac Studio" })

    const knowledge = await Effect.runPromise(
      router.routeTurn("acct_289", {
        prompt: "Search the knowledge base for the unified local-cloud spec",
        stations: [mac],
        nowMs: NOW_MS
      })
    )
    expect(knowledge.capabilityRoute).toBe("knowledge_rag")
    expect(knowledge.routeRecord.chosen_capability).toBe("knowledge_rag")

    const coder = await Effect.runPromise(
      router.routeTurn("acct_289", {
        prompt: "Refactor packages/shared/src/decision-settings.ts and run vitest",
        stations: [mac],
        nowMs: NOW_MS
      })
    )
    expect(coder.capabilityRoute).toBe("coder_repos")
    expect(coder.chosenStation).toBe("mac-studio")
    expect(coder.routeRecord.chosen_capability).toBe("coder_repos")

    const proProjects = await Effect.runPromise(
      router.routeTurn("acct_289", {
        prompt: "Open the Pro project work graph and render /surface for Q4 deliverables",
        nowMs: NOW_MS
      })
    )
    expect(proProjects.capabilityRoute).toBe("pro_projects")
    expect(proProjects.chosenEngine).toBe("pro-projects")
    expect(proProjects.receipt.line).toBe("Cloud · Routed -> Pro Projects & Surfaces")

    const companyOperator = await Effect.runPromise(
      router.routeTurn("acct_289", {
        prompt: "Have @OpenAgents triage the Slack channel company operator inbox",
        nowMs: NOW_MS
      })
    )
    expect(companyOperator.capabilityRoute).toBe("company_operator")
    expect(companyOperator.chosenEngine).toBe("company-operator")
    expect(companyOperator.receipt.line).toBe("Cloud · Routed -> Company Operator & Slack")

    const evalAuthor = await Effect.runPromise(
      router.routeTurn("acct_289", {
        prompt: "Draft an eval suite with holdout split and grading rubric for triage",
        nowMs: NOW_MS
      })
    )
    expect(evalAuthor.capabilityRoute).toBe("eval_authoring")
    expect(evalAuthor.chosenEngine).toBe("eval-author")
    expect(evalAuthor.receipt.line).toBe("Cloud · Routed -> Eval Authoring")

    const rsiTurn = await Effect.runPromise(
      router.routeTurn("acct_289", {
        prompt: "Recursively self-improve our support triage benchmark with an RSI loop",
        stations: [mac],
        nowMs: NOW_MS
      })
    )
    expect(rsiTurn.capabilityRoute).toBe("rsi_service")
    expect(rsiTurn.chosenEngine).toBe("rsi-service")
    expect(rsiTurn.receipt.line).toBe("Cloud · Routed -> RSI Service")
    expect(rsiTurn.receipt.onboardingDocPath).toBe("/agents/rsi.md")
    expect(rsiTurn.receipt.toolHints).toContain("openagents.rsi_chat.onboard")

    const missing = await Effect.runPromise(
      router.routeTurn("acct_289", {
        prompt: "Turn my meeting notes into Linear tickets",
        nowMs: NOW_MS
      })
    )
    expect(missing.capabilityRoute).toBe("missing_capability")
    expect(missing.dispatchSubstrate).toBe("test_time_synthesis")
    expect(missing.missingCapability?.missing).toBe(true)

    const registered = {
      schemaVersion: "synthesized_plugin_manifest_v1",
      pluginId: "meeting-notes-to-linear",
      name: "Meeting Notes to Linear Tickets",
      description: "Convert meeting notes into Linear tickets",
      triggerIntent: "meeting notes into linear tickets",
      keywords: ["meeting", "notes", "linear", "tickets"],
      createdAtMs: NOW_MS,
      updatedAtMs: NOW_MS,
      tools: [],
      evalCases: [],
      quarantineReceipt: {
        passed: true,
        totalCases: 2,
        passedCases: 2,
        holdoutPassed: true,
        evaluatedAtMs: NOW_MS,
        summary: "2/2 passed"
      }
    } as unknown as SynthesizedPluginManifestV1

    const qSet = buildCloudRouteQuestionSet(
      { prompt: "Turn my meeting notes into Linear tickets" },
      [mac],
      [registered]
    )
    expect(qSet.questions["capability"]).toBeDefined()
    expect(qSet.registeredPlugins?.map((p) => p.pluginId)).toEqual(["meeting-notes-to-linear"])

    const afterPlugin = await Effect.runPromise(
      router.routeTurn("acct_289", {
        prompt: "Turn my meeting notes into Linear tickets",
        registeredPlugins: [registered],
        nowMs: NOW_MS + 1_000
      })
    )
    expect(afterPlugin.capabilityRoute).toBe("registered_plugin")
    expect(afterPlugin.matchedPlugin?.pluginId).toBe("meeting-notes-to-linear")
    expect(afterPlugin.dispatchSubstrate).toBe("registered_plugin")
    expect(afterPlugin.receipt.line).toBe(
      "Cloud · Routed -> Plugin / Meeting Notes to Linear Tickets"
    )
    expect(afterPlugin.routeRecord.chosen_plugin_id).toBe("meeting-notes-to-linear")
  })
})
