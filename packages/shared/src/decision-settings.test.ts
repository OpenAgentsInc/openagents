import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  DECISION_SETTING_NAMES,
  DECISION_SETTINGS_SCHEMA_ID,
  DEFAULT_DECISION_SETTINGS,
  DecisionBundleV1,
  DecisionSettingsV1,
  applyDecisionBlock,
  computeQuestionSetDigest,
  createJudgmentAdapter,
  evaluateBoolThreshold,
  evaluateChoiceWeights,
  evaluateScoreCuts,
  resolveDecisionThreshold,
  resolveDecisionThresholdBps,
  splitQuestionSettings,
  validateChoiceWeights,
  validateCuts,
  type DecisionQuestionSpec,
  type DecisionSignature,
  type JudgmentBackendProvider
} from "./decision-settings.ts"

describe("decision-settings (Issue #14605 D1)", () => {
  it("exposes all 11 canonical named thresholds matching runtime/agent/decision_settings.coax", () => {
    expect(DECISION_SETTING_NAMES).toHaveLength(11)
    const expected: Record<string, [number, number]> = {
      "router.fallback": [5000, 0.5],
      "fastpath.r2.min_confidence": [9200, 0.92],
      "slack.triage.impact_min": [4500, 0.45],
      "slack.triage.silence_bias": [7800, 0.78],
      "slack.triage.urgent_override": [9200, 0.92],
      "guardian.allow_cutoff": [8500, 0.85],
      "guardian.deny_cutoff": [8000, 0.8],
      "voice.ambient.wake": [8500, 0.85],
      "memory.predicate.generalize": [7000, 0.7],
      "delegate.escalate.confidence": [7800, 0.78],
      "judge.cascade.confidence": [7800, 0.78]
    }
    for (const [name, [bps, prob]] of Object.entries(expected)) {
      expect(DEFAULT_DECISION_SETTINGS[name as keyof typeof DEFAULT_DECISION_SETTINGS].defaultBps).toBe(bps)
      expect(resolveDecisionThreshold(name)).toBe(prob)
      expect(resolveDecisionThresholdBps(name)).toBe(bps)
    }
  })

  it("resolves valid overrides and fails closed on unknown names or out-of-range overrides", () => {
    expect(resolveDecisionThreshold("router.fallback", { "router.fallback": 0.24 })).toBe(0.24)
    expect(resolveDecisionThreshold("router.fallback", { "router.fallback": { threshold: 0.75 } })).toBe(0.75)
    expect(resolveDecisionThresholdBps("router.fallback", { "router.fallback": 2400 })).toBe(2400)

    expect(() => resolveDecisionThreshold("nonexistent.setting")).toThrow(/Unknown decision setting/)
    expect(() => resolveDecisionThreshold("router.fallback", { "router.fallback": -0.01 })).toThrow()
    expect(() => resolveDecisionThreshold("router.fallback", { "router.fallback": 1.01 })).toThrow()
    expect(() => resolveDecisionThreshold("router.fallback", { "router.fallback": Number.NaN })).toThrow()
    expect(() => resolveDecisionThresholdBps("router.fallback", { "router.fallback": 10001 })).toThrow()
    expect(() => resolveDecisionThresholdBps("router.fallback", { "router.fallback": 5000.5 })).toThrow()
  })

  it("golden invariant: changing thresholds, cuts, or choice weights leaves questionSetDigest byte-identical", () => {
    const baseQuestions: Array<DecisionQuestionSpec> = [
      {
        id: "triage.reply",
        kind: "bool",
        instructions: "Does the message require a reply?",
        inputFields: ["sender", "body"],
        decision: { threshold: 0.5 }
      },
      {
        id: "quality.score",
        kind: "score",
        instructions: "Rate response quality from 0 to 2.",
        levels: [0, 1, 2],
        criteria: ["poor", "ok", "great"],
        decision: { cuts: [0.5, 1.5] }
      },
      {
        id: "route.tier",
        kind: "choice",
        instructions: "Pick the execution tier.",
        options: ["local", "cloud"],
        decision: { weights: { local: 1.0, cloud: 1.0 } }
      }
    ]

    const movedQuestions: Array<DecisionQuestionSpec> = [
      { ...baseQuestions[0]!, decision: { threshold: 0.24 } },
      { ...baseQuestions[1]!, decision: { cuts: [0.65, 1.72] } },
      { ...baseQuestions[2]!, decision: { weights: { local: 0.75, cloud: 2.3 } } }
    ]

    const noDecisionQuestions: Array<DecisionQuestionSpec> = baseQuestions.map(({ decision: _d, ...rest }) => rest)

    const digestBase = computeQuestionSetDigest(baseQuestions)
    const digestMoved = computeQuestionSetDigest(movedQuestions)
    const digestNone = computeQuestionSetDigest(noDecisionQuestions)

    expect(digestBase).toMatch(/^[0-9a-f]{64}$/)
    expect(digestMoved).toBe(digestBase)
    expect(digestNone).toBe(digestBase)

    // splitQuestionSettings also yields the exact same digest and extracts settings cleanly
    const splitA = splitQuestionSettings({ questions: baseQuestions })
    const splitB = splitQuestionSettings({
      questions: noDecisionQuestions,
      settings: {
        "triage.reply": { threshold: 0.91 },
        "quality.score": { cuts: [0.4, 1.8] },
        "route.tier": { weights: { cloud: 4.0 } }
      }
    })
    expect(splitA.questionSetDigest).toBe(digestBase)
    expect(splitB.questionSetDigest).toBe(digestBase)
    expect(splitA.settings["triage.reply"]?.threshold).toBe(0.5)
    expect(splitB.settings["triage.reply"]?.threshold).toBe(0.91)
    expect((splitA.questions[0] as Record<string, unknown>).decision).toBeUndefined()

    // Changing wording MUST change the digest
    const reworded: Array<DecisionQuestionSpec> = [
      { ...baseQuestions[0]!, instructions: "Does the customer request a refund?" },
      baseQuestions[1]!,
      baseQuestions[2]!
    ]
    expect(computeQuestionSetDigest(reworded)).not.toBe(digestBase)
  })

  it("validates cuts, choice weights, and applies bool/score/choice decisions faithfully", () => {
    expect(validateCuts([])).not.toBeNull()
    expect(validateCuts([1.0, 1.0])).not.toBeNull()
    expect(validateCuts([1.5, 0.8])).not.toBeNull()
    expect(validateCuts([0.8, 1.5])).toBeNull()

    expect(validateChoiceWeights({})).not.toBeNull()
    expect(validateChoiceWeights({ a: 0 })).not.toBeNull()
    expect(validateChoiceWeights({ a: 20 })).not.toBeNull()
    expect(validateChoiceWeights({ a: 0.0625, b: 16 })).toBeNull()

    expect(evaluateBoolThreshold(0.5, 0.5)).toBe(true)
    expect(evaluateBoolThreshold(0.49, 0.5)).toBe(false)
    expect(evaluateBoolThreshold(-0.1, 0.5)).toBe(false)

    const scoreAnswer = {
      kind: "score" as const,
      score: 1.0,
      levels: [0, 1, 2],
      probabilities: { "0": 0.1, "1": 0.3, "2": 0.6 } // weighted mean = 1.5
    }
    expect(evaluateScoreCuts(scoreAnswer, [0.8, 1.5])).toBe(2)
    expect(evaluateScoreCuts(scoreAnswer, [0.8, 1.51])).toBe(1)

    const choiceAnswer = {
      kind: "choice" as const,
      choice: "common",
      probabilities: { common: 0.65, rare: 0.35 }
    }
    expect(evaluateChoiceWeights(choiceAnswer, { common: 1, rare: 2.5 })).toBe("rare")
    expect(evaluateChoiceWeights(choiceAnswer, { common: 1, rare: 1 })).toBe("common")
    expect(applyDecisionBlock(choiceAnswer, { weights: { rare: 2.5 } })).toBe("rare")

    // Reject mismatched setting kind in splitQuestionSettings
    expect(() =>
      splitQuestionSettings({
        questions: [
          {
            id: "bad",
            kind: "choice",
            instructions: "pick",
            options: ["a", "b"],
            decision: { threshold: 0.5 }
          }
        ]
      })
    ).toThrow(/threshold applies only to a bool/)
  })

  it("validates Effect.Schema roundtrips for DecisionSettingsV1 and DecisionBundleV1", () => {
    const decodeSettings = Schema.decodeUnknownSync(DecisionSettingsV1)
    const decodeBundle = Schema.decodeUnknownSync(DecisionBundleV1)

    const settings = decodeSettings({
      schema: DECISION_SETTINGS_SCHEMA_ID,
      version: 1,
      modelIdentity: "local:elephant-1@b3f8a934",
      questionSetDigest: "a".repeat(64),
      settings: {
        "router.fallback": { threshold: 0.62 }
      }
    })
    expect(settings.settings["router.fallback"]?.threshold).toBe(0.62)

    const bundle = decodeBundle({
      schema: DECISION_SETTINGS_SCHEMA_ID,
      version: 1,
      questions: [
        {
          id: "router.fallback",
          kind: "bool",
          instructions: "Should this route fall back to cloud?",
          decision: { threshold: 0.5 }
        }
      ]
    })
    expect(bundle.questions).toHaveLength(1)
  })

  it("supports 1-line backend swapping across local and cloud providers via JudgmentAdapter", async () => {
    const seenQuestions: Array<Record<string, unknown>> = []
    const makeProvider = (
      id: JudgmentBackendProvider["id"],
      modelIdentity: string,
      prob: number
    ): JudgmentBackendProvider => ({
      id,
      modelIdentity,
      evaluateRaw: (question) => {
        seenQuestions.push(question as unknown as Record<string, unknown>)
        return Effect.succeed({ kind: "bool", probability: prob })
      }
    })

    const adapter = createJudgmentAdapter([
      makeProvider("local:olmicro", "olmicro-275m-agentic-cpt", 0.94),
      makeProvider("local:elephant-1", "elephant-1@b3f8a934", 0.91),
      makeProvider("cloud:gemini-decision-1", "gemini-decision-1@2026-11", 0.95),
      makeProvider("cloud:mammoth-1", "mammoth-1@61cec44c", 0.88)
    ])

    const sig: DecisionSignature<{ prompt: string }> = {
      settingName: "fastpath.r2.min_confidence",
      question: {
        id: "fastpath.r2.min_confidence",
        kind: "bool",
        instructions: "Is this turn a safe fast-path reflex?",
        inputFields: ["prompt"],
        decision: { threshold: 0.92 }
      }
    }

    const rLocal = await Effect.runPromise(adapter.evaluate(sig, { prompt: "hi" }, "local:olmicro"))
    const rElephant = await Effect.runPromise(adapter.evaluate(sig, { prompt: "hi" }, "local:elephant-1"))
    const rGemini = await Effect.runPromise(adapter.evaluate(sig, { prompt: "hi" }, "cloud:gemini-decision-1"))
    const rMammoth = await Effect.runPromise(adapter.evaluate(sig, { prompt: "hi" }, "cloud:mammoth-1"))

    expect(rLocal.decision).toBe("true")
    expect(rElephant.decision).toBe("false") // 0.91 < 0.92
    expect(rGemini.decision).toBe("true")
    expect(rMammoth.decision).toBe("false") // 0.88 < 0.92

    // Identical questionSetDigest across all 4 backends, and `decision` was never sent to any backend!
    expect(rElephant.questionSetDigest).toBe(rLocal.questionSetDigest)
    expect(rGemini.questionSetDigest).toBe(rLocal.questionSetDigest)
    expect(rMammoth.questionSetDigest).toBe(rLocal.questionSetDigest)
    for (const q of seenQuestions) {
      expect(q.decision).toBeUndefined()
    }

    // Override threshold locally without re-wording the signature
    const rOverridden = await Effect.runPromise(
      adapter.evaluate(sig, { prompt: "hi" }, "local:elephant-1", { threshold: 0.9 })
    )
    expect(rOverridden.decision).toBe("true")
    expect(rOverridden.questionSetDigest).toBe(rLocal.questionSetDigest)
  })
})
