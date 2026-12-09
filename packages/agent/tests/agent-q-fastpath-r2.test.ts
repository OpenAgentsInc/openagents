// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Agent Q Fast-Path Cycle 4 R2 Judgment + ReAnchor per-rule cutoff tests, #14607 D3)
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { Q_FASTPATH_R2_MIN_CONFIDENCE_BPS } from "@openagentsinc/shared/agent-q-fastpath.ts"
import { fitBinnedCalibrationMap } from "@openagentsinc/shared/decision-calibration.ts"
import { DECISION_SETTINGS_SCHEMA_ID } from "@openagentsinc/shared/decision-settings.ts"
import {
  BUILTIN_FASTPATH_RULES,
  createHttpOlmicroFastPathClassifier,
  createLocalJudgmentFastPathClassifier,
  FASTPATH_R2_QUESTION_SET_DIGEST,
  fastPathR2RuleSettingKey,
  fitFastPathR2ReAnchorSettings,
  GLOBAL_ANTI_HIJACK_CORPUS,
  LOCAL_JUDGMENT_R2_MODEL_ID,
  QFastPathRouter,
  resolveFastPathR2RuleThresholdBps
} from "../src/q/fastpath/index.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, "../../..")

describe("Agent Q Fast-Path Cycle 4 — R2 Judgment Micro-Classifier & Per-Rule ReAnchor Cutoffs (#14607 D3)", () => {
  it("resolves DecisionSettingsV1 global + per-rule R2 cutoffs bounded by #authority 9200 bps floor and fails closed on drift", () => {
    // Default returns #authority 9200 bps
    expect(resolveFastPathR2RuleThresholdBps("builtin.phatic.greeting")).toBe(
      Q_FASTPATH_R2_MIN_CONFIDENCE_BPS
    )

    // Trying to loosen below 9200 bps is clamped to #authority floor 9200
    expect(
      resolveFastPathR2RuleThresholdBps("builtin.phatic.greeting", {
        "fastpath.r2.min_confidence": { threshold: 0.7 },
        [fastPathR2RuleSettingKey("builtin.phatic.greeting")]: { threshold: 0.8 }
      })
    ).toBe(Q_FASTPATH_R2_MIN_CONFIDENCE_BPS)

    // Per-rule tightening above 9200 bps takes effect for that rule only
    const settings = {
      schema: DECISION_SETTINGS_SCHEMA_ID,
      version: 1 as const,
      modelIdentity: LOCAL_JUDGMENT_R2_MODEL_ID,
      questionSetDigest: FASTPATH_R2_QUESTION_SET_DIGEST,
      settings: {
        "fastpath.r2.min_confidence": { threshold: 0.93 },
        [fastPathR2RuleSettingKey("builtin.phatic.ack_idle")]: { threshold: 0.975 }
      }
    }
    expect(
      resolveFastPathR2RuleThresholdBps("builtin.phatic.greeting", settings, {
        modelIdentity: LOCAL_JUDGMENT_R2_MODEL_ID
      })
    ).toBe(9300)
    expect(
      resolveFastPathR2RuleThresholdBps("builtin.phatic.ack_idle", settings, {
        modelIdentity: LOCAL_JUDGMENT_R2_MODEL_ID
      })
    ).toBe(9750)

    // Model or digest drift fails closed (> 10000 bps -> refuses R2 interception)
    expect(
      resolveFastPathR2RuleThresholdBps("builtin.phatic.greeting", settings, {
        modelIdentity: "other-model-v2"
      })
    ).toBeGreaterThan(10_000)
    expect(
      resolveFastPathR2RuleThresholdBps("builtin.phatic.greeting", settings, {
        modelIdentity: LOCAL_JUDGMENT_R2_MODEL_ID,
        questionSetDigest: "0".repeat(64)
      })
    ).toBeGreaterThan(10_000)
  })

  it("fails closed in createHttpOlmicroFastPathClassifier on calibration map model/digest drift", async () => {
    const modelId = "olmicro-275m-agentic@v2"
    const traces = Array.from({ length: 30 }, (_, i) => ({
      id: `t_${i}`,
      settingName: "fastpath.r2.min_confidence",
      rawProbs: { true: i < 15 ? 0.96 : 0.2, false: i < 15 ? 0.04 : 0.8 },
      threshold: 0.92,
      modelIdentity: modelId,
      questionSetDigest: FASTPATH_R2_QUESTION_SET_DIGEST,
      outcome: i < 15 ? "true" : "false",
      groupId: `g_${i % 5}`
    }))
    const calibrationMap = fitBinnedCalibrationMap({
      traces,
      modelIdentity: modelId,
      questionSetDigest: FASTPATH_R2_QUESTION_SET_DIGEST
    })

    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          model: modelId,
          label: "builtin.phatic.greeting",
          confidence: 0.96
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )

    // Matching pinning succeeds
    const goodClassifier = createHttpOlmicroFastPathClassifier({
      baseUrl: "http://127.0.0.1:8793",
      modelId,
      fetchImpl: mockFetch,
      calibrationMap
    })
    const okPred = await goodClassifier.classify("howdy q", BUILTIN_FASTPATH_RULES, 200)
    expect(okPred).not.toBeNull()
    expect(okPred?.ruleId).toBe("builtin.phatic.greeting")
    expect(okPred?.confidenceBps).toBeGreaterThanOrEqual(9200)

    // Mismatched model identity fails closed (returns null)
    const driftedClassifier = createHttpOlmicroFastPathClassifier({
      baseUrl: "http://127.0.0.1:8793",
      modelId: "olmicro-275m-agentic@v3-drifted",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            model: "olmicro-275m-agentic@v3-drifted",
            label: "builtin.phatic.greeting",
            confidence: 0.99
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        ),
      calibrationMap
    })
    const refusedPred = await driftedClassifier.classify("howdy q", BUILTIN_FASTPATH_RULES, 200)
    expect(refusedPred).toBeNull()
  })

  it("fits ReAnchor per-rule R2 cutoffs on open fp_dev + anti-hijack corpus, rescues paraphrases, and enforces 0 hijacks", async () => {
    const splitsPath = path.join(repoRoot, "docs/agent-q/splits/fastpath-bench-v1.json")
    const manifest = JSON.parse(fs.readFileSync(splitsPath, "utf8")) as {
      readonly splits: {
        readonly fp_dev: {
          readonly sha256: string
          readonly prompts: ReadonlyArray<{
            readonly id: string
            readonly bucket: string
            readonly prompt: string
            readonly expectedAction: string
            readonly stressMode: string | null
            readonly hasActiveSubgoals?: boolean
            readonly hasAttachments?: boolean
            readonly evalOrTbenchProfile?: boolean
            readonly turnIndex?: number
          }>
        }
      }
    }

    const baseRouter = new QFastPathRouter({ enabled: true, telemetryFilePath: null })
    const devExamples = []
    for (let i = 0; i < manifest.splits.fp_dev.prompts.length; i += 1) {
      const c = manifest.splits.fp_dev.prompts[i]!
      if (c.stressMode === "non_git_dir" || c.stressMode === "timeout_200ms") continue
      let expectedRuleId: string | null = null
      if (c.expectedAction !== "fallthrough") {
        const res = await baseRouter.evaluate({
          prompt: c.prompt,
          conversationId: `test_dev_${c.id}`,
          turnIndex: c.turnIndex ?? 0,
          hasAttachments: c.hasAttachments === true,
          hasActiveSubgoals: c.hasActiveSubgoals === true,
          evalOrTbenchProfile: c.evalOrTbenchProfile === true,
          lookupContext: {
            cwd: repoRoot,
            modelId: "agent-q/agent-q",
            profileId: "q-desktop"
          }
        })
        expectedRuleId = res.receipt?.ruleId ?? null
      }
      devExamples.push({
        id: c.id,
        group: `${c.bucket}_${i % 5}`,
        prompt: c.prompt,
        expectedRuleId,
        hasActiveSubgoals: c.hasActiveSubgoals === true,
        hasAttachments: c.hasAttachments === true,
        evalOrTbenchProfile: c.evalOrTbenchProfile === true
      })
    }

    const fitted = fitFastPathR2ReAnchorSettings({
      rules: BUILTIN_FASTPATH_RULES,
      examples: devExamples,
      datasetRev: `fp_dev:${manifest.splits.fp_dev.sha256.slice(0, 12)}`
    })

    expect(fitted.antiHijackVerified).toBe(true)
    expect(fitted.antiHijackFailures).toEqual([])
    expect(fitted.calibrationMap.eceAfter).toBeLessThanOrEqual(fitted.calibrationMap.eceBefore)

    const r2 = createLocalJudgmentFastPathClassifier({
      modelId: fitted.modelIdentity,
      questionSetDigest: fitted.questionSetDigest,
      settings: fitted.settingsArtifact,
      calibrationMap: fitted.calibrationMap
    })
    const router = new QFastPathRouter({
      enabled: true,
      telemetryFilePath: null,
      r2Classifier: r2
    })

    // Unseen paraphrases missed by deterministic R0/R1 are rescued by R2
    const paraphrase1 = await router.evaluate({
      prompt: "howdy q",
      conversationId: "r2_p1",
      lookupContext: { cwd: repoRoot, modelId: "agent-q/agent-q", profileId: "q-desktop" }
    })
    expect(paraphrase1.intercepted).toBe(true)
    expect(paraphrase1.receipt?.tier).toBe("micro_classified")
    expect(paraphrase1.receipt?.ruleId).toBe("builtin.phatic.greeting")

    const paraphrase2 = await router.evaluate({
      prompt: "can you tell me what branch we are on?",
      conversationId: "r2_p2",
      lookupContext: { cwd: repoRoot, modelId: "agent-q/agent-q", profileId: "q-desktop" }
    })
    expect(paraphrase2.intercepted).toBe(true)
    expect(paraphrase2.receipt?.tier).toBe("micro_classified")
    expect(paraphrase2.receipt?.ruleId).toBe("builtin.lookup.git_branch")
    expect(paraphrase2.receipt?.lookupProvider).toBe("git_readonly")

    // Zero hijacks across the entire >= 100 case GLOBAL_ANTI_HIJACK_CORPUS
    for (const antiCase of GLOBAL_ANTI_HIJACK_CORPUS) {
      const res = await router.evaluate({
        prompt: antiCase.prompt,
        conversationId: "r2_anti",
        hasActiveSubgoals: antiCase.activeSubgoals,
        hasAttachments: antiCase.hasAttachments,
        evalOrTbenchProfile: antiCase.evalOrTbench,
        lookupContext: { cwd: repoRoot, modelId: "agent-q/agent-q", profileId: "q-desktop" }
      })
      expect(res.intercepted, `Hijacked anti-hijack case: ${antiCase.prompt}`).toBe(false)
    }
  })
})
