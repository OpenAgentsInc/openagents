// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — One Router coder.route.v3 ReAnchor calibration tests, #14607 D3)
import { describe, expect, it } from "vitest"
import { computeQuestionSetDigest } from "./decision-settings.ts"
import {
  CODER_ROUTE_V3_SCHEMA_ID,
  ONE_ROUTER_DECISION_QUESTIONS,
  ONE_ROUTER_QUESTION_SET_DIGEST,
  calibrateOneRouterFromRouteRecords,
  deriveRouterFallbackLabel,
  evaluateOneRouterDecision,
  parseCoderRouteV3Jsonl,
  parseCoderRouteV3Line,
  parseRouterUserOverridePhrase,
  resolveRouterFallbackThreshold,
  type CoderRouteV3Record
} from "./router-calibration.ts"

const hashUnit = (a: number, b: number): number => {
  let x = (Math.imul(a + 1, 0x9e3779b1) ^ Math.imul(b + 1, 0x85ebca77)) >>> 0
  x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) >>> 0
  x = Math.imul(x ^ (x >>> 12), 0x297a2d39) >>> 0
  return ((x ^ (x >>> 15)) >>> 0) / 4294967296
}

/**
 * Deterministic multi-group synthetic `coder.route.v3` trace generator simulating
 * an overconfident decision model (e.g. `gemini-decision-1` reporting raw probabilities
 * spanning 0.12–0.98 where mid-band 0.50–0.79 routes are overconfident and trigger
 * `"use Codex"` / `"think harder"` overrides ~42% of the time, while >= 0.82 routes
 * succeed ~92% of the time).
 */
const buildRealisticRouteTraces = (opts: {
  readonly modelIdentity: string
  readonly groupOffset: number
  readonly groupCount: number
  readonly perGroup: number
}): ReadonlyArray<CoderRouteV3Record> => {
  const out: Array<CoderRouteV3Record> = []
  let seq = 0
  for (let g = 0; g < opts.groupCount; g += 1) {
    const groupId = `sess_${opts.groupOffset + g}`
    for (let j = 0; j < opts.perGroup; j += 1) {
      seq += 1
      const bucket = j % 10
      const u = hashUnit(opts.groupOffset + g, j)

      let probability: number
      let trueAcceptProb: number
      let engine: "claude" | "codex" | "micro" | "psionic" = "claude"
      let effort: "low" | "medium" | "high" = "medium"
      let userOverridePhrase: string | undefined
      let outcome: "accepted" | "overridden" = "accepted"
      let engineProbs: Record<string, number>
      let effortProbs: Record<string, number>

      if (bucket <= 1) {
        // Low confidence: raw 0.14..0.36, true ~0.10
        probability = Number((0.14 + bucket * 0.15 + u * 0.07).toFixed(3))
        trueAcceptProb = 0.1
        engine = "micro"
        engineProbs = { claude: 0.38, codex: 0.2, micro: 0.4, psionic: 0.02 }
        effortProbs = { low: 0.6, medium: 0.3, high: 0.1 }
      } else if (bucket <= 6) {
        // Overconfident mid-band: raw 0.52..0.79, true ~0.52 (below Bayes optimal 2.5/3.5 = 0.714)
        probability = Number((0.52 + (bucket - 2) * 0.055 + u * 0.03).toFixed(3))
        trueAcceptProb = 0.52
        if (bucket % 2 === 0) {
          engine = "claude"
          engineProbs = { claude: 0.56, codex: 0.36, micro: 0.05, psionic: 0.03 }
          effortProbs = { low: 0.15, medium: 0.7, high: 0.15 }
        } else {
          engine = "codex"
          effort = "low"
          engineProbs = { claude: 0.32, codex: 0.58, micro: 0.05, psionic: 0.05 }
          effortProbs = { low: 0.55, medium: 0.2, high: 0.25 }
        }
      } else {
        // High confidence: raw 0.82..0.97, true ~0.92
        probability = Number((0.82 + (bucket - 7) * 0.05 + u * 0.04).toFixed(3))
        trueAcceptProb = 0.92
        engine = bucket % 2 === 0 ? "claude" : "codex"
        effort = engine === "claude" ? "high" : "low"
        engineProbs =
          engine === "claude"
            ? { claude: 0.88, codex: 0.08, micro: 0.02, psionic: 0.02 }
            : { claude: 0.09, codex: 0.85, micro: 0.04, psionic: 0.02 }
        effortProbs =
          effort === "high"
            ? { low: 0.05, medium: 0.15, high: 0.8 }
            : { low: 0.82, medium: 0.12, high: 0.06 }
      }

      const isCorrect = hashUnit(opts.groupOffset + g + 1000, j * 13 + bucket) < trueAcceptProb
      if (!isCorrect) {
        outcome = "overridden"
        if (engine === "claude") userOverridePhrase = "use Codex"
        else if (engine === "codex" && effort === "low") userOverridePhrase = "think harder"
        else userOverridePhrase = "switch to Claude"
      }

      const line = JSON.stringify({
        kind: "route",
        schema: CODER_ROUTE_V3_SCHEMA_ID,
        ok: true,
        source: opts.modelIdentity,
        model_identity: opts.modelIdentity,
        engine,
        default_engine: "claude",
        probability,
        difficulty: effort === "high" ? 3 : effort === "low" ? 1 : 2,
        effort,
        eligible_mask: 15,
        blocked_mask: 0,
        allowed_mask: 15,
        ran: engine,
        probabilities: {
          engine: engineProbs,
          effort: effortProbs
        },
        ...(userOverridePhrase ? { user_override: userOverridePhrase } : {}),
        outcome,
        group_id: groupId,
        task_id: `task_${opts.groupOffset + g}_${j}`,
        timestamp_ms: 1_760_000_000_000 + seq * 1000
      })

      const parsed = parseCoderRouteV3Line(line, seq)
      if (!parsed) {
        throw new Error(`Failed to parse synthetic route record ${seq}`)
      }
      out.push(parsed)
    }
  }
  return out
}

describe("One Router coder.route.v3 ReAnchor Calibration (#14607 D3)", () => {
  it("parses coder.route.v3 JSONL records and normalizes user_override corrections", () => {
    expect(parseRouterUserOverridePhrase("use Codex")).toEqual({
      kind: "engine",
      requestedEngine: "codex",
      phrase: "use Codex"
    })
    expect(parseRouterUserOverridePhrase("think harder")).toEqual({
      kind: "effort",
      requestedEffort: "high",
      requestedDifficulty: 4,
      phrase: "think harder"
    })
    expect(parseRouterUserOverridePhrase("keep it local")).toEqual({
      kind: "engine",
      requestedEngine: "psionic",
      phrase: "keep it local"
    })

    const jsonl = [
      JSON.stringify({
        kind: "route",
        schema: "coder.route.v3",
        ok: true,
        source: "gemini-decision-1",
        engine: "claude",
        probability: 0.62,
        difficulty: 2,
        effort: "medium",
        eligible_mask: 15,
        blocked_mask: 0,
        allowed_mask: 15,
        user_override: "use Codex",
        group_id: "g1"
      }),
      JSON.stringify({
        kind: "route",
        schema: "coder.route.v2",
        ok: true,
        source: "local-elephant",
        engine: "codex",
        probability: 0.91,
        difficulty: 1,
        effort: "low",
        eligible_mask: 3,
        blocked_mask: 0,
        allowed_mask: 3,
        ran: "codex",
        group_id: "g2"
      }),
      JSON.stringify({ kind: "text", text: "ignored non-route line" }),
      "not json at all"
    ].join("\n")

    const records = parseCoderRouteV3Jsonl(jsonl)
    expect(records).toHaveLength(2)
    expect(records[0]!.userOverride?.kind).toBe("engine")
    expect(records[0]!.userOverride?.requestedEngine).toBe("codex")
    expect(deriveRouterFallbackLabel(records[0]!)).toBe(false)
    expect(records[1]!.schema).toBe("coder.route.v2")
    expect(deriveRouterFallbackLabel(records[1]!)).toBe(true)
  })

  it("keeps ONE_ROUTER_QUESTION_SET_DIGEST byte-identical when thresholds change", () => {
    const mutated = ONE_ROUTER_DECISION_QUESTIONS.map((q) =>
      q.id === "router.fallback" ? { ...q, decision: { threshold: 0.81 } } : q
    )
    expect(computeQuestionSetDigest(mutated)).toBe(ONE_ROUTER_QUESTION_SET_DIGEST)
  })

  it("fits ReAnchor router.fallback threshold and pinned binned calibration map, improving held-out ECE, F1, and expected loss", () => {
    const modelIdentity = "gemini-decision-1@2026-12"
    const fitRecords = buildRealisticRouteTraces({
      modelIdentity,
      groupOffset: 0,
      groupCount: 12,
      perGroup: 10
    })
    const holdoutRecords = buildRealisticRouteTraces({
      modelIdentity,
      groupOffset: 100,
      groupCount: 10,
      perGroup: 10
    })

    const result = calibrateOneRouterFromRouteRecords({
      fitRecords,
      holdoutRecords,
      modelIdentity,
      datasetRev: "coder.route.v3@2026-12-09",
      fpCost: 2.5,
      fnCost: 1.0,
      fitEngineWeights: true,
      fitEffortWeights: true
    })

    expect(result.baselineThreshold).toBe(0.5)
    expect(result.fittedThreshold).toBeGreaterThan(0.6)
    expect(result.settingsArtifact.cvSummary.acceptedSteps).toBeGreaterThanOrEqual(1)
    expect(result.settingsArtifact.cvSummary.cvAfter).toBeGreaterThan(
      result.settingsArtifact.cvSummary.cvBefore
    )

    // Held-out ECE & Brier must drop sharply after binned calibration
    expect(result.holdoutMetricsBefore).toBeDefined()
    expect(result.holdoutMetricsAfter).toBeDefined()
    expect(result.holdoutMetricsAfter!.ece).toBeLessThan(result.holdoutMetricsBefore!.ece)
    expect(result.holdoutMetricsAfter!.brier).toBeLessThan(result.holdoutMetricsBefore!.brier)

    // Held-out cost-weighted expected loss must drop substantially & precision must rise
    expect(result.holdoutMetricsAfter!.expectedLoss).toBeLessThan(
      result.holdoutMetricsBefore!.expectedLoss
    )
    const precisionBefore =
      result.holdoutMetricsBefore!.tally.truePositive /
      Math.max(1, result.holdoutMetricsBefore!.tally.truePositive + result.holdoutMetricsBefore!.tally.falsePositive)
    const precisionAfter =
      result.holdoutMetricsAfter!.tally.truePositive /
      Math.max(1, result.holdoutMetricsAfter!.tally.truePositive + result.holdoutMetricsAfter!.tally.falsePositive)
    expect(precisionAfter).toBeGreaterThan(precisionBefore)

    // Also verify F1 optimization mode improves held-out F1 directly when recall is under-thresholded
    const f1Result = calibrateOneRouterFromRouteRecords({
      fitRecords: fitRecords.map((r) => ({
        ...r,
        probability: Number(Math.max(0.05, r.probability - 0.35).toFixed(3))
      })),
      holdoutRecords: holdoutRecords.map((r) => ({
        ...r,
        probability: Number(Math.max(0.05, r.probability - 0.35).toFixed(3))
      })),
      modelIdentity,
      datasetRev: "coder.route.v3@f1-check",
      metric: { metric: "f1", positive: "true" }
    })
    expect(f1Result.holdoutMetricsAfter!.f1).toBeGreaterThan(f1Result.holdoutMetricsBefore!.f1)

    // Choice-weight artifacts for engine & effort were also fitted cleanly
    expect(result.engineWeightsArtifact).toBeDefined()
    expect(result.effortWeightsArtifact).toBeDefined()
  })

  it("fails closed on modelIdentity or questionSetDigest drift when evaluating live routes", () => {
    const modelIdentity = "gemini-decision-1@2026-12"
    const fitRecords = buildRealisticRouteTraces({
      modelIdentity,
      groupOffset: 0,
      groupCount: 10,
      perGroup: 8
    })
    const result = calibrateOneRouterFromRouteRecords({
      fitRecords,
      modelIdentity,
      datasetRev: "coder.route.v3@drift-test",
      fpCost: 2.5,
      fnCost: 1.0
    })

    // Matching pinning uses fitted threshold & calibrated probability
    const resolvedOk = resolveRouterFallbackThreshold(result.settingsArtifact, {
      modelIdentity
    })
    expect(resolvedOk.usedArtifact).toBe(true)
    expect(resolvedOk.threshold).toBe(result.fittedThreshold)

    const liveHigh = evaluateOneRouterDecision({
      rawProbability: 0.91,
      modelIdentity,
      settingsArtifact: result.settingsArtifact,
      calibrationMap: result.calibrationMap
    })
    expect(liveHigh.decision).toBe("accept")
    expect(liveHigh.calibrationApplied).toBe(true)
    expect(liveHigh.settingsApplied).toBe(true)

    // Overconfident mid-band (0.62) now falls back instead of accepting under static 0.5
    const liveOverconfident = evaluateOneRouterDecision({
      rawProbability: 0.62,
      modelIdentity,
      settingsArtifact: result.settingsArtifact,
      calibrationMap: result.calibrationMap
    })
    expect(liveOverconfident.decision).toBe("fallback")
    expect(liveOverconfident.calibrationApplied).toBe(true)

    // Model drift -> fails closed to fallback & refuses calibration map and settings artifact
    const driftedModel = evaluateOneRouterDecision({
      rawProbability: 0.95,
      modelIdentity: "elephant-1@different-rev",
      settingsArtifact: result.settingsArtifact,
      calibrationMap: result.calibrationMap
    })
    expect(driftedModel.decision).toBe("fallback")
    expect(driftedModel.calibrationApplied).toBe(false)
    expect(driftedModel.settingsApplied).toBe(false)
    expect(driftedModel.refusalReason).toBe("identity_mismatch")

    // Digest drift -> fails closed
    const driftedDigest = evaluateOneRouterDecision({
      rawProbability: 0.95,
      modelIdentity,
      questionSetDigest: "deadbeef".repeat(8),
      settingsArtifact: result.settingsArtifact,
      calibrationMap: result.calibrationMap
    })
    expect(driftedDigest.decision).toBe("fallback")
    expect(driftedDigest.calibrationApplied).toBe(false)
    expect(driftedDigest.refusalReason).toBe("digest_mismatch")
  })
})
