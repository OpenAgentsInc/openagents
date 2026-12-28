import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { ZeratulTurnController } from "../src/psionic-engine/zeratul/controller.ts"
import {
  evaluateDayToDayProfileGate,
  loadDayToDayProfileSettings,
  loadPersistedDayToDayState,
  savePersistedDayToDayState
} from "../src/psionic-engine/zeratul/daytodayProfile.ts"
import {
  clearCartridgeEndpointSupportCacheForTests,
  triageDayToDayAgyRouteEffect
} from "../src/psionic-engine/zeratul/systemOneClient.ts"
import { ZeratulWorkingMemory } from "../src/psionic-engine/zeratul/workingMemory.ts"
import {
  buildZealotGateSpawnArgs,
  type ZeratulZealotDiskInspection
} from "../src/sidecars/zeratulZealotStack.ts"
import { ZEALOT_ROUTE_AGY_V2_CARTRIDGE_SPEC } from "../src/sidecars/catalogZealotV5.ts"

const tempDirs: Array<string> = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-daytoday-profile-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  clearCartridgeEndpointSupportCacheForTests()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("daytodayProfile ReAnchor gating & persistence", () => {
  const profilesDir = path.resolve(
    import.meta.dirname,
    "../../../apps/psionic-code/plugins/first-party/oa-daytoday-dev/profiles"
  )

  it("loads all 3 content-addressed DecisionSettingsArtifactV1 profiles from disk", () => {
    const frugal = loadDayToDayProfileSettings("frugal", { profilesDir })
    const balanced = loadDayToDayProfileSettings("balanced", { profilesDir })
    const maxSpeed = loadDayToDayProfileSettings("max-speed", { profilesDir })

    expect(frugal.source).toBe("artifact")
    expect(balanced.source).toBe("artifact")
    expect(maxSpeed.source).toBe("artifact")
    expect(frugal.artifactDigest).toMatch(/^[a-f0-9]{64}$/)
    expect(balanced.artifactDigest).toMatch(/^[a-f0-9]{64}$/)
    expect(maxSpeed.artifactDigest).toMatch(/^[a-f0-9]{64}$/)
    expect(frugal.escalateS2Threshold).toBeGreaterThan(balanced.escalateS2Threshold)
    expect(balanced.escalateS2Threshold).toBeGreaterThan(maxSpeed.escalateS2Threshold)
  })

  it("gates neural 4-way probabilities across frugal, balanced, and max-speed", () => {
    // Borderline turn: p(S2) = 0.50 -> frugal stays S1_LOCAL_FAST, balanced escalates to Neon, max-speed escalates
    const probs = {
      S1_LOCAL_FAST: 0.5,
      S1_SURVEY_THEN_S2_NEON: 0.35,
      S2_CARBON_DEEP: 0.1,
      S2_MULTI_WORKTREE_EPIC: 0.05
    }

    const frugalDecision = evaluateDayToDayProfileGate({
      configuredProfile: "frugal",
      budgetBand: "OK",
      neuralProbabilities: probs,
      fallbackClass: "neon_standard",
      profilesDir
    })
    expect(frugalDecision.source).toBe("zealot_neural")
    expect(frugalDecision.shouldEscalateS2).toBe(false)
    expect(frugalDecision.escalationClass).toBe("local_fast")

    const balancedDecision = evaluateDayToDayProfileGate({
      configuredProfile: "balanced",
      budgetBand: "OK",
      neuralProbabilities: probs,
      fallbackClass: "local_fast",
      profilesDir
    })
    expect(balancedDecision.source).toBe("zealot_neural")
    expect(balancedDecision.shouldEscalateS2).toBe(true)
    expect(balancedDecision.escalationClass).toBe("neon_standard")

    // Low-pS2 turn (pS2 = 0.20): frugal (0.78) & balanced (0.42) stay local, max-speed (0.089436) escalates
    const lowPs2Probs = {
      S1_LOCAL_FAST: 0.8,
      S1_SURVEY_THEN_S2_NEON: 0.12,
      S2_CARBON_DEEP: 0.06,
      S2_MULTI_WORKTREE_EPIC: 0.02
    }
    const balancedLow = evaluateDayToDayProfileGate({
      configuredProfile: "balanced",
      budgetBand: "OK",
      neuralProbabilities: lowPs2Probs,
      fallbackClass: "local_fast",
      profilesDir
    })
    expect(balancedLow.source).toBe("zealot_neural")
    expect(balancedLow.shouldEscalateS2).toBe(false)

    const maxSpeedLow = evaluateDayToDayProfileGate({
      configuredProfile: "max-speed",
      budgetBand: "OK",
      neuralProbabilities: lowPs2Probs,
      fallbackClass: "local_fast",
      profilesDir
    })
    expect(maxSpeedLow.source).toBe("zealot_neural")
    expect(maxSpeedLow.shouldEscalateS2).toBe(true)
    expect(maxSpeedLow.escalationClass).toBe("neon_standard")
  })

  it("auto-swaps max-speed -> frugal at SOFT_85_CONSERVE and hard-stops S2 at HARD_100_STOP", () => {
    const probs = {
      S1_LOCAL_FAST: 0.45,
      S1_SURVEY_THEN_S2_NEON: 0.4,
      S2_CARBON_DEEP: 0.1,
      S2_MULTI_WORKTREE_EPIC: 0.05
    }

    const conserved = evaluateDayToDayProfileGate({
      configuredProfile: "max-speed",
      budgetBand: "SOFT_85_CONSERVE",
      neuralProbabilities: probs,
      fallbackClass: "neon_standard",
      profilesDir
    })
    expect(conserved.effectiveProfile).toBe("frugal")
    expect(conserved.autoConserved).toBe(true)
    expect(conserved.shouldEscalateS2).toBe(false)

    const hardStop = evaluateDayToDayProfileGate({
      configuredProfile: "max-speed",
      budgetBand: "HARD_100_STOP",
      neuralProbabilities: {
        S1_LOCAL_FAST: 0.01,
        S1_SURVEY_THEN_S2_NEON: 0.1,
        S2_CARBON_DEEP: 0.89,
        S2_MULTI_WORKTREE_EPIC: 0.0
      },
      fallbackClass: "carbon_deep",
      profilesDir
    })
    expect(hardStop.source).toBe("budget_hard_stop")
    expect(hardStop.shouldEscalateS2).toBe(false)
    expect(hardStop.escalationClass).toBe("local_fast")
  })

  it("falls back deterministically when :8094 neural probabilities are unavailable", () => {
    const fallbackCarbon = evaluateDayToDayProfileGate({
      configuredProfile: "balanced",
      budgetBand: "OK",
      neuralProbabilities: undefined,
      fallbackClass: "carbon_deep",
      profilesDir
    })
    expect(fallbackCarbon.source).toBe("deterministic_fallback")
    expect(fallbackCarbon.shouldEscalateS2).toBe(true)
    expect(fallbackCarbon.escalationClass).toBe("carbon_deep")

    const fallbackLocal = evaluateDayToDayProfileGate({
      configuredProfile: "balanced",
      budgetBand: "OK",
      neuralProbabilities: undefined,
      fallbackClass: "local_fast",
      profilesDir
    })
    expect(fallbackLocal.source).toBe("deterministic_fallback")
    expect(fallbackLocal.shouldEscalateS2).toBe(false)
    expect(fallbackLocal.escalationClass).toBe("local_fast")
  })

  it("persists and reloads Day-to-Day profile & budget state atomically", () => {
    const homeDir = makeTempDir()
    const initial = loadPersistedDayToDayState({ homeDir })
    expect(initial.profile).toBe("balanced")
    expect(initial.budgetUsd).toBe(25)

    const saved = savePersistedDayToDayState(
      { profile: "max-speed", budgetUsd: 100.5 },
      { homeDir }
    )
    expect(saved.profile).toBe("max-speed")
    expect(saved.budgetUsd).toBe(100.5)

    const reloaded = loadPersistedDayToDayState({ homeDir })
    expect(reloaded.profile).toBe("max-speed")
    expect(reloaded.budgetUsd).toBe(100.5)
  })

  it("queries POST /v1/zealot/cartridge (oa.zealot.route-agy.v2) live across all 3 profiles and falls back only when offline or unmounted", async () => {
    const requests: Array<{ readonly url: string; readonly body?: Record<string, unknown> }> = []
    let activeProbs: Record<string, number> = {
      S1_LOCAL_FAST: 0.45,
      S1_SURVEY_THEN_S2_NEON: 0.4,
      S2_CARBON_DEEP: 0.1,
      S2_MULTI_WORKTREE_EPIC: 0.05
    }
    const mountedFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined
      requests.push({ url, ...(body ? { body } : {}) })
      if (url.endsWith("/health")) {
        return new Response(
          JSON.stringify({
            ok: true,
            status: "ok",
            backend: "metal-w8a8",
            cartridge_count: 9,
            cartridges: [
              "oa.zealot.route.v3.4c",
              "oa.zealot.verify.v3.4",
              "oa.zealot.flag-sec.v3.3",
              "oa.zealot.flag-bug.v3.3",
              "oa.zealot.evidence.v3",
              "oa.zealot.meta-attn.v3",
              "oa.zealot.exec-route.v3",
              "oa.zealot.select.v3",
              "oa.zealot.route-agy.v2"
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.endsWith("/v1/zealot/cartridge")) {
        return new Response(
          JSON.stringify({
            ok: true,
            cartridge: "oa.zealot.route-agy.v2",
            head_topo: "cls_4class",
            trunk: "zealot-base-96m-q8-v1",
            superposed_count: 1,
            tokens: 24,
            latency_ms: 1.62,
            label: "S1_SURVEY_THEN_S2_NEON",
            class_index: 1,
            confidence: activeProbs["S1_SURVEY_THEN_S2_NEON"],
            probabilities: activeProbs
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("not found", { status: 404 })
    }) as typeof fetch

    const endpoint = {
      baseUrl: "http://127.0.0.1:18194",
      model: "zealot-gate-96m-q8-v1",
      backend: "metal" as const,
      source: "local" as const
    }

    const probe = await Effect.runPromise(
      triageDayToDayAgyRouteEffect({
        prompt: "Refactor multi-file auth middleware and add integration tests",
        workingMemorySummary: "edits=0 verifies=0 readStreak=0",
        endpoint,
        fetchImpl: mountedFetch
      })
    )
    expect(probe).toBeDefined()
    expect(probe?.cartridgeId).toBe("oa.zealot.route-agy.v2")
    expect(probe?.latencyMs).toBeLessThan(5)
    expect(probe?.probabilities["S1_LOCAL_FAST"]).toBe(0.45)
    const cartReq = requests.find((r) => r.url.endsWith("/v1/zealot/cartridge"))
    expect(cartReq?.body?.["cartridge"]).toBe("oa.zealot.route-agy.v2")
    expect(cartReq?.body?.["superpose"]).toBe(false)

    // Controller E2E across frugal (stays local at pS2=0.55), balanced (escalates Neon), max-speed (escalates Neon at round 0)
    const makeController = (fetchImpl: typeof fetch, baseUrl = "http://127.0.0.1:18194") =>
      new ZeratulTurnController({
        sessionId: "sess-dt-test",
        turnId: "turn-1",
        turnNumber: 1,
        prompt: "Fix multi-file routing and add regression tests",
        memory: new ZeratulWorkingMemory(),
        explicitZealotEndpoint: { ...endpoint, baseUrl },
        autoBootZealot: false,
        fetchImpl
      })

    const baseRoute = {
      route: "THINK_LOCAL" as const,
      confidence: 0.8,
      recommendedEffort: "low" as const,
      thrashRisk: 0,
      latencyMs: 1.5,
      source: "cartridge" as const
    }

    // Frugal (threshold 0.78) at pS2 = 0.55 -> stays local (undefined)
    const frugalEsc = await Effect.runPromise(
      makeController(mountedFetch).evaluateProactiveSystem2EscalationEffect({
        roundIndex: 2,
        routeDecision: baseRoute,
        dayToDayHybridMode: true,
        dayToDayProfile: "frugal",
        dayToDayProfilesDir: profilesDir
      })
    )
    expect(frugalEsc).toBeUndefined()

    // Balanced (threshold 0.42) at pS2 = 0.55 -> escalates Neon with src=zealot_neural
    const balancedEsc = await Effect.runPromise(
      makeController(mountedFetch).evaluateProactiveSystem2EscalationEffect({
        roundIndex: 2,
        routeDecision: baseRoute,
        dayToDayHybridMode: true,
        dayToDayProfile: "balanced",
        dayToDayProfilesDir: profilesDir
      })
    )
    expect(balancedEsc?.trigger).toBe("proactive_daytoday_neon")
    expect(balancedEsc?.recommendedTier).toBe("neon")
    expect(balancedEsc?.reason).toContain("src=zealot_neural")
    expect(balancedEsc?.reason).toContain("pS2=0.55")

    // Max-Speed (threshold 0.089436) escalates Carbon immediately at round 0 on deep neural prob
    activeProbs = {
      S1_LOCAL_FAST: 0.05,
      S1_SURVEY_THEN_S2_NEON: 0.15,
      S2_CARBON_DEEP: 0.65,
      S2_MULTI_WORKTREE_EPIC: 0.15
    }
    const maxSpeedEsc = await Effect.runPromise(
      makeController(mountedFetch).evaluateProactiveSystem2EscalationEffect({
        roundIndex: 0,
        routeDecision: baseRoute,
        dayToDayHybridMode: true,
        dayToDayProfile: "max-speed",
        dayToDayProfilesDir: profilesDir
      })
    )
    expect(maxSpeedEsc?.trigger).toBe("proactive_daytoday_carbon")
    expect(maxSpeedEsc?.recommendedTier).toBe("carbon")
    expect(maxSpeedEsc?.reason).toContain("src=zealot_neural")
    expect(maxSpeedEsc?.reason).toContain("pS2=0.95")

    // Unmounted / offline fallback -> src=deterministic_fallback
    clearCartridgeEndpointSupportCacheForTests()
    const unmountedFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith("/health")) {
        return new Response(
          JSON.stringify({
            ok: true,
            cartridge_count: 8,
            cartridges: ["oa.zealot.route.v3.4c", "oa.zealot.verify.v3.4"]
          }),
          { status: 200 }
        )
      }
      return new Response(
        JSON.stringify({ ok: false, error: "cartridge_not_mounted", requested: "oa.zealot.route-agy.v2" }),
        { status: 200 }
      )
    }) as typeof fetch

    const fallbackEsc = await Effect.runPromise(
      makeController(unmountedFetch, "http://127.0.0.1:18195").evaluateProactiveSystem2EscalationEffect({
        roundIndex: 2,
        routeDecision: baseRoute,
        dayToDayHybridMode: true,
        dayToDayProfile: "balanced",
        dayToDayProfilesDir: profilesDir
      })
    )
    expect(fallbackEsc?.trigger).toBe("proactive_daytoday_neon")
    expect(fallbackEsc?.reason).toContain("src=deterministic_fallback")

    // Offline connection failure -> undefined probe, deterministic fallback
    clearCartridgeEndpointSupportCacheForTests()
    const offlineFetch = (async () => {
      throw new Error("ECONNREFUSED")
    }) as unknown as typeof fetch
    const offlineProbe = await Effect.runPromise(
      triageDayToDayAgyRouteEffect({
        prompt: "Fix multi-file routing",
        workingMemorySummary: "edits=0",
        endpoint: { ...endpoint, baseUrl: "http://127.0.0.1:18196" },
        fetchImpl: offlineFetch
      })
    )
    expect(offlineProbe).toBeUndefined()
  })

  it("includes verified oa.zealot.route-agy.v2.zct1 as the 9th --cartridge arg without altering the 8 coding cartridges", () => {
    const coding8 = Array.from({ length: 8 }, (_, idx) => ({
      id: `oa.zealot.head${idx}.v3.5`,
      fileName: `oa.zealot.head${idx}.v3.5.zct1`,
      path: `/tmp/models/cartridges-v3.5-active8/oa.zealot.head${idx}.v3.5.zct1`,
      bytes: 1_750_264,
      sha256: "a".repeat(64),
      verified: true
    }))
    const baseDisk: ZeratulZealotDiskInspection = {
      modelsRootDir: "/tmp/models",
      modelDir: "/tmp/models/zealot-gate-96m-q8-v1",
      binaryPath: "/tmp/bin/psionic-zealot-gate-serve",
      trunkPath: "/tmp/models/zealot-gate-96m-q8-v1/zealot-gate-96m-q8-v1.zq8",
      trunkSha256: "b".repeat(64),
      tokenizerPath: "/tmp/models/zealot-gate-96m-q8-v1/zealot-bpe-32k.zbpe",
      tokenizerSha256: "c".repeat(64),
      cartridgesDir: "/tmp/models/zealot-gate-96m-q8-v1/cartridges-v3.5-active8",
      cartridgePackGeneration: "v3.5",
      cartridges: coding8,
      missingItems: [],
      allArtifactsReady: true,
      trunkReady: true,
      routeAgyCartridge: {
        id: ZEALOT_ROUTE_AGY_V2_CARTRIDGE_SPEC.id,
        fileName: ZEALOT_ROUTE_AGY_V2_CARTRIDGE_SPEC.fileName,
        path: `/tmp/models/zealot-gate-96m-q8-v1/cartridges-daytoday/${ZEALOT_ROUTE_AGY_V2_CARTRIDGE_SPEC.fileName}`,
        bytes: ZEALOT_ROUTE_AGY_V2_CARTRIDGE_SPEC.expectedBytes,
        sha256: ZEALOT_ROUTE_AGY_V2_CARTRIDGE_SPEC.sha256,
        verified: true
      }
    }

    const withAgy = buildZealotGateSpawnArgs({ disk: baseDisk, port: 18194 })
    const cartFlags = withAgy.spawnArgs.filter((a) => a === "--cartridge")
    expect(cartFlags).toHaveLength(9)
    expect(withAgy.spawnArgs).toContain(baseDisk.routeAgyCartridge!.path)
    expect(baseDisk.cartridges).toHaveLength(8)

    const withoutAgy = buildZealotGateSpawnArgs({
      disk: { ...baseDisk, routeAgyCartridge: null },
      port: 18194
    })
    expect(withoutAgy.spawnArgs.filter((a) => a === "--cartridge")).toHaveLength(8)
  })
})
