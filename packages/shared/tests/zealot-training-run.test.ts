import { describe, expect, it } from "vitest"
import {
  CANONICAL_ZEALOT_TRAINING_RUN,
  mergeLiveZealotGcsMetrics,
  parseZealotMetricsJsonl
} from "../src/zealot-training-run.ts"

describe("zealot-training-run schema & live GCS metrics merger (#15025)", () => {
  it("parses JSONL step metrics and eval events while ignoring trailing partial lines", () => {
    const raw = [
      JSON.stringify({
        step: 1,
        tokensBillion: 0.0021,
        loss: 0.646,
        emaLoss: 0.646,
        gradNorm: 1.45,
        lrMuon: 0.0197,
        stepMs: 4898.9,
        tokensPerSec: 428086,
        skippedSteps: 0
      }),
      JSON.stringify({
        event: "eval",
        step: 2000,
        code1kNll: 0.21,
        code1kBpc: 0.088,
        cli1kNll: 1.05,
        cli1kBpc: 0.44
      }),
      "{\"step\":2050,\"partial"
    ].join("\n")

    const parsed = parseZealotMetricsJsonl(raw)
    expect(parsed.steps).toHaveLength(1)
    expect(parsed.steps[0]?.step).toBe(1)
    expect(parsed.evals).toHaveLength(1)
    expect(parsed.evals[0]?.code1kBpc).toBe(0.088)
  })

  it("overlays live Stage-2 checkpoints and promotes to trunk_frozen when SHA256SUMS arrives", () => {
    const stage2Jsonl = [
      JSON.stringify({
        step: 1,
        tokensBillion: 0.0021,
        loss: 0.646,
        emaLoss: 0.646,
        gradNorm: 1.45,
        lrMuon: 0.0197,
        stepMs: 4898.9,
        tokensPerSec: 428086,
        skippedSteps: 0
      }),
      JSON.stringify({
        step: 2000,
        tokensBillion: 4.1943,
        loss: 0.312,
        emaLoss: 0.3195,
        gradNorm: 0.052,
        lrMuon: 0.0094,
        stepMs: 4342.1,
        tokensPerSec: 482980,
        skippedSteps: 0
      })
    ].join("\n")

    const active = mergeLiveZealotGcsMetrics({
      stage2MetricsJsonl: stage2Jsonl,
      stage2LatestTag: "step-002000",
      stage2LatestManifestJson: JSON.stringify({
        step: 2000,
        emaLoss: 0.3195,
        stateSha256: "1111222233334444555566667777888899990000aaaabbbbccccddddeeeeffff"
      }),
      fetchedAtIso: "2026-12-22T20:00:00Z"
    })
    expect(active.liveGcsSynced).toBe(true)
    expect(active.status).toBe("stage2_active")
    expect(active.stage2CurrentStep).toBe(2000)
    expect(active.stage2LatestEmaLoss).toBe(0.3195)
    expect(active.checkpoints.find((c) => c.id === "stage2-latest")?.sha256).toBe(
      "1111222233334444555566667777888899990000aaaabbbbccccddddeeeeffff"
    )

    const frozen = mergeLiveZealotGcsMetrics({
      stage2MetricsJsonl: stage2Jsonl,
      stage2LatestTag: "step-007153",
      frozenSha256Sums:
        "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789  model.safetensors\n",
      fetchedAtIso: "2026-12-23T02:15:00Z"
    })
    expect(frozen.status).toBe("trunk_frozen")
    expect(frozen.checkpoints.find((c) => c.id === "zealot-base-v1")?.status).toBe("completed")
    expect(CANONICAL_ZEALOT_TRAINING_RUN.stage1CompletedSteps).toBe(47684)
  })
})
