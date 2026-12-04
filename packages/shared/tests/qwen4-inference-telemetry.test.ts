// Firm reason: 6 (Unit tests for strict Qwen4-only gating, 6-subsystem math descriptors, and telemetry derivations).
import { describe, expect, it } from "vitest"
import {
  QWEN4_ARCH_CONSTANTS,
  QWEN4_CANONICAL_MODEL_ID,
  QWEN4_FOCUS_IDS,
  QWEN4_SUBSYSTEM_SPECS,
  computeQwen4DerivedMathMetrics,
  decodeQwen4TelemetryFrameOption,
  describeQwen4Layer,
  isQwen4InferenceVizEligible,
  isQwen4ModelId,
  isQwen4QsaLayer,
  makeIdleQwen4TelemetryFrame
} from "../src/qwen4-inference-telemetry.ts"
import { Option } from "effect"

describe("Qwen4-35B-A3B 3D Inference Telemetry & Strict Gating", () => {
  it("matches only Qwen4 model identifiers and rejects Inkling, Ergo, Claude, GPT, and Gemini", () => {
    expect(isQwen4ModelId("psionic/qwen4-35b-a3b")).toBe(true)
    expect(isQwen4ModelId("qwen4-35b-a3b")).toBe(true)
    expect(isQwen4ModelId("qwen/qwen4-35b-a3b")).toBe(true)
    expect(isQwen4ModelId("oa:qwen4")).toBe(true)
    expect(isQwen4ModelId("psionic/qwen4-35b-q4km")).toBe(true)

    for (const nonQwen of [
      "",
      "psionic/inkling-2-mini",
      "inkling-2-mini",
      "psionic/ergo-1.1t",
      "psionic/ergo-e32-maya-s",
      "google/gemini-4-neon",
      "google/gemini-4-carbon",
      "anthropic/claude-sonnet-4-5",
      "openai/gpt-5",
      "subq/subq-savant-latest",
      "fireworks/deepseek-v4p1-flash-1017-ultrafast"
    ]) {
      expect(isQwen4ModelId(nonQwen)).toBe(false)
    }
  })

  it("enforces strict Qwen4-only HUD eligibility across active selection, streaming turns, and model switches", () => {
    // Active Qwen4 selection -> eligible
    expect(
      isQwen4InferenceVizEligible({
        selectedModel: QWEN4_CANONICAL_MODEL_ID,
        sessionModelExplicitlyChanged: true
      })
    ).toBe(true)

    // Non-Qwen4 selection with no Qwen4 session -> ineligible
    for (const other of [
      "psionic/inkling-2-mini",
      "psionic/ergo-1.1t",
      "psionic/ergo-e32-maya-s",
      "google/gemini-4-neon",
      "anthropic/claude-sonnet-4-5",
      "openai/gpt-5"
    ]) {
      expect(
        isQwen4InferenceVizEligible({
          selectedModel: other,
          sessionModelExplicitlyChanged: false,
          activeStreamingModel: null,
          latestAssistantTurnModel: null
        })
      ).toBe(false)
    }

    // Viewing an existing Qwen4 local session before switching model -> eligible
    expect(
      isQwen4InferenceVizEligible({
        selectedModel: "google/gemini-4-neon",
        sessionModelExplicitlyChanged: false,
        latestAssistantTurnModel: "psionic/qwen4-35b-a3b"
      })
    ).toBe(true)

    // Explicitly switching model away from Qwen4 to Inkling/Gemini -> immediately ineligible
    expect(
      isQwen4InferenceVizEligible({
        selectedModel: "psionic/inkling-2-mini",
        sessionModelExplicitlyChanged: true,
        latestAssistantTurnModel: "psionic/qwen4-35b-a3b"
      })
    ).toBe(false)
  })

  it("encodes exact Qwen4-35B-A3B 40-layer hybrid pattern (30 GDN + 10 QSA + blk.1 PLE + blk.40.nextn)", () => {
    let gdnCount = 0
    let qsaCount = 0
    for (let l = 0; l < QWEN4_ARCH_CONSTANTS.trunkLayers; l += 1) {
      if (isQwen4QsaLayer(l)) qsaCount += 1
      else gdnCount += 1
    }
    expect(gdnCount).toBe(30)
    expect(qsaCount).toBe(10)
    expect(describeQwen4Layer(1).archetype).toBe("gdn_ple")
    expect(describeQwen4Layer(1).memoryNote).toContain("0 MB GPU VRAM")
    expect(describeQwen4Layer(3).archetype).toBe("qsa")
    expect(describeQwen4Layer(39).archetype).toBe("qsa")
    expect(describeQwen4Layer(40).archetype).toBe("mtp_nextn")

    for (const id of QWEN4_FOCUS_IDS) {
      const spec = QWEN4_SUBSYSTEM_SPECS[id]
      expect(spec.equationPrimary.length).toBeGreaterThan(16)
      expect(spec.whyUnique.length).toBeGreaterThan(20)
    }
  })

  it("computes QSA Top-512 sparsity, PLE 8KB/tok gather, MTP speedup, and strict $0.00 USD cost", () => {
    const metrics = computeQwen4DerivedMathMetrics({
      promptTokens: 16_384,
      cachedTokens: 12_288,
      completionTokens: 512,
      reasoningTokens: 192,
      decodeTokPerSec: 68.4,
      ttftMs: 142,
      mtpEnabled: true,
      mtpActive: true,
      draftK: 3,
      avgAccept: 2.15,
      visionReady: true,
      visionTokens: 512,
      imageCount: 2,
      toolCallCount: 1,
      activeToolName: "read_file",
      latestTokenPreview: "return result;"
    })

    expect(metrics.cacheHitRate).toBe(0.75)
    expect(metrics.qsaActiveBlocks).toBe(512)
    expect(metrics.qsaBudgetTokens).toBe(2048)
    expect(metrics.qsaSparsityPct).toBeGreaterThan(85)
    expect(metrics.pleStreamedKb).toBe((16_384 + 512) * 8)
    expect(metrics.activeRoutedExperts).toBe(8)
    expect(metrics.sharedExperts).toBe(1)
    expect(metrics.speculativeSpeedup).toBe(3.15)
    expect(metrics.visionTokens).toBe(512)
    expect(metrics.costUsd).toBe(0)

    const idle = makeIdleQwen4TelemetryFrame({ quantization: "Q4_K_M", mtpActive: true })
    const decoded = decodeQwen4TelemetryFrameOption(idle)
    expect(Option.isSome(decoded)).toBe(true)
  })
})
