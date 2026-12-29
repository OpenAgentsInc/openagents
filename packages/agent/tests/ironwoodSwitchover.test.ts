import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  DRAGOON_APPLY_300M_V47_CLEANSHORT_2048CTX_SPEC,
  DRAGOON_COMPACT_300M_V64_SERVEALIGNED_2048CTX_SPEC,
  DRAGOON_TASSADAR_300M_V68_FULL40_SPEC,
  QWEN4_PQ4A_V72_ORTH_A070_LORA_BYTES,
  QWEN4_PQ4A_V72_ORTH_A070_LORA_REL_PATH,
  QWEN4_PQ4A_V72_ORTH_A070_LORA_SHA256
} from "../src/sidecars/catalog.ts"
import {
  DRAGOON_APPLY_300M_V47_DIR,
  DRAGOON_APPLY_300M_V47_FILE,
  DRAGOON_APPLY_300M_V48_DIR,
  DRAGOON_APPLY_300M_V48_FILE,
  DRAGOON_COMPACT_300M_V64_DIR,
  DRAGOON_COMPACT_300M_V64_FILE,
  DRAGOON_TASSADAR_300M_V68_DIR,
  DRAGOON_TASSADAR_300M_V68_FILE,
  inspectDragoonStackOnDisk,
  probeDragoonHealth
} from "../src/sidecars/dragoonStack.ts"
import { ZeratulTurnController } from "../src/psionic-engine/zeratul/controller.ts"
import { clearCartridgeEndpointSupportCacheForTests } from "../src/psionic-engine/zeratul/systemOneClient.ts"
import { ZeratulWorkingMemory } from "../src/psionic-engine/zeratul/workingMemory.ts"

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  clearCartridgeEndpointSupportCacheForTests()
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("Ironwood champion catalog, Dragoon v6.4/v4.7/v6.8 discovery & read-only Neon routing", () => {
  it("pins PQ4A v72 orth_v35_a070 and Dragoon v6.4/v4.7/v6.8 specs with valid SHA-256s", () => {
    const hex64 = /^[0-9a-f]{64}$/
    expect(QWEN4_PQ4A_V72_ORTH_A070_LORA_REL_PATH).toBe(
      "psionic-surgical-lora-v72-orth-a070/adapter_model.safetensors"
    )
    expect(QWEN4_PQ4A_V72_ORTH_A070_LORA_BYTES).toBe(90_470_232)
    expect(QWEN4_PQ4A_V72_ORTH_A070_LORA_SHA256).toBe(
      "5514d891e254be94636ee9e5b9cf81e65feeb600605adc5cb75916821681fcf3"
    )

    for (const spec of [
      DRAGOON_COMPACT_300M_V64_SERVEALIGNED_2048CTX_SPEC,
      DRAGOON_APPLY_300M_V47_CLEANSHORT_2048CTX_SPEC,
      DRAGOON_TASSADAR_300M_V68_FULL40_SPEC
    ]) {
      expect(spec.shards).toHaveLength(1)
      expect(spec.shards[0]!.bytes).toBe(spec.totalBytes)
      expect(spec.shards[0]!.sha256).toMatch(hex64)
      expect(spec.tokenizerSha256).toMatch(hex64)
    }
  })

  it("auto-discovers Dragoon Compact v6.4, Apply v4.8 > v4.7, and Tassadar v6.8 on disk and parses tassadarLoaded", async () => {
    const homeDir = makeTempDir("oa-dragoon-v64-v68-")
    const binPath = path.join(homeDir, ".openagents", "bin", "psionic-dragoon-serve")
    const modelsRoot = path.join(homeDir, ".openagents", "models")
    const tokPath = path.join(modelsRoot, "zealot-gate-96m-q8-v1", "zealot-bpe-32k.zbpe")
    const compactV64 = path.join(modelsRoot, DRAGOON_COMPACT_300M_V64_DIR, DRAGOON_COMPACT_300M_V64_FILE)
    const applyV47 = path.join(modelsRoot, DRAGOON_APPLY_300M_V47_DIR, DRAGOON_APPLY_300M_V47_FILE)
    const applyV48 = path.join(modelsRoot, DRAGOON_APPLY_300M_V48_DIR, DRAGOON_APPLY_300M_V48_FILE)
    const tassadarV68 = path.join(modelsRoot, DRAGOON_TASSADAR_300M_V68_DIR, DRAGOON_TASSADAR_300M_V68_FILE)

    for (const p of [binPath, tokPath, compactV64, applyV47, tassadarV68]) {
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, "stub")
    }
    fs.chmodSync(binPath, 0o755)

    const disk1 = inspectDragoonStackOnDisk({ homeDir, env: {} })
    expect(disk1.allModelsReady).toBe(true)
    expect(disk1.compactModelPath).toBe(compactV64)
    expect(disk1.applyModelPath).toBe(applyV47)
    expect(disk1.tassadarModelPath).toBe(tassadarV68)

    fs.mkdirSync(path.dirname(applyV48), { recursive: true })
    fs.writeFileSync(applyV48, "stub-v48")
    const disk2 = inspectDragoonStackOnDisk({ homeDir, env: {} })
    expect(disk2.applyModelPath).toBe(applyV48)

    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          ok: true,
          status: "ok",
          service: "psionic-dragoon-serve",
          backend: "metal4-w8a8-mpp",
          ffnWidth: 1408,
          rssMb: 921.9,
          tassadar: true,
          models: {
            compact: { loaded: true, sha256: "2926d056" },
            apply: { loaded: true, sha256: "71d05225" },
            tassadar: { loaded: true, sha256: "48f31875" }
          }
        }),
        { status: 200 }
      )) as unknown as typeof fetch
    const probe = await probeDragoonHealth("http://127.0.0.1:18095", fakeFetch)
    expect(probe.healthy).toBe(true)
    expect(probe.compactLoaded).toBe(true)
    expect(probe.applyLoaded).toBe(true)
    expect(probe.tassadarLoaded).toBe(true)
  })

  it("downgrades read-only multi-file architecture audits with negated 'Do not edit files' from Carbon to Neon", async () => {
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith("/health")) {
        return new Response(
          JSON.stringify({
            ok: true,
            cartridge_count: 9,
            cartridges: ["oa.zealot.route.v3.4c", "oa.zealot.route-agy.v2"]
          }),
          { status: 200 }
        )
      }
      return new Response(
        JSON.stringify({
          ok: true,
          cartridge: "oa.zealot.route-agy.v2",
          latency_ms: 2.1,
          label: "S2_MULTI_WORKTREE_EPIC",
          probabilities: {
            S1_LOCAL_FAST: 0.02,
            S1_SURVEY_THEN_S2_NEON: 0.28,
            S2_CARBON_DEEP: 0.16,
            S2_MULTI_WORKTREE_EPIC: 0.54
          }
        }),
        { status: 200 }
      )
    }) as unknown as typeof fetch

    const controller = new ZeratulTurnController({
      sessionId: "ses_ro_neon_test",
      turnId: "ses_ro_neon_test:turn_1",
      turnNumber: 1,
      prompt:
        "Multi-worktree architecture epic: Audit controller.ts and sessionDriver.ts. Design a cross-package invariant plan. Do not edit files; deliver a concise spec.",
      memory: new ZeratulWorkingMemory(),
      explicitZealotEndpoint: {
        baseUrl: "http://127.0.0.1:18194",
        model: "zealot-gate-96m-q8-v1",
        backend: "metal" as const,
        source: "local" as const
      },
      autoBootZealot: false,
      fetchImpl: fakeFetch
    })

    const baseRoute = {
      route: "THINK_LOCAL" as const,
      confidence: 0.8,
      recommendedEffort: "low" as const,
      thrashRisk: 0,
      latencyMs: 2,
      source: "cartridge" as const
    }

    const esc = await Effect.runPromise(
      controller.evaluateProactiveSystem2EscalationEffect({
        roundIndex: 1,
        routeDecision: baseRoute,
        dayToDayHybridMode: true,
        dayToDayProfile: "max-speed"
      })
    )
    expect(esc).toBeDefined()
    expect(esc?.trigger).toBe("proactive_daytoday_neon")
    expect(esc?.recommendedTier).toBe("neon")
  })
})
