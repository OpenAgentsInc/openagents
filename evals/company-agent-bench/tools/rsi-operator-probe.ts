/**
 * Deterministic RSI `T4_company_operator` Subprocess Scorer & Case Builder (#14596).
 *
 * Bridges `RsiBenchmarkSynthesizer` (`T4_company_operator` -> `/bin/sh evals/company-agent-bench/run.sh`)
 * with `Company Agent Bench` Suite A chronological retrieval gate + `slack.triage.silence_bias`
 * ambient operator decision settings (`packages/shared/src/decision-settings.ts`).
 *
 * Pure Effect v4.2.0 (`0` `console.*`, `0` `Date.now()`, `0` `fs.*Sync`, `0` `JSON.parse`).
 */
import { Effect, FileSystem, Layer, Option, Path, Schema } from "effect"
import { DEFAULT_DECISION_SETTINGS } from "../../../packages/shared/src/decision-settings.ts"
import {
  clampInterjectThreshold,
  OPERATOR_TRIAGE_IMPACT_FLOOR
} from "../../../packages/shared/src/operator-triage-policy.ts"
import { RSI_SCORE_SCHEMA_ID } from "../../../packages/shared/src/rsi-service.ts"
import { loadWorkspaceExportEffect, mineReplayQuestionsEffect } from "./mine-replay.ts"
import {
  makeOpenAgentsMemoryHarnessLayer,
  OpenAgentsMemoryHarness
} from "./openagents-memory-harness.ts"
import {
  makeSimpleSearchHarnessLayer,
  SimpleSearchHarness
} from "./simple-search-harness.ts"
import { CompanyBenchError, type WorkspaceExport } from "./types.ts"

export const OPERATOR_DECISION_POLICY_FILENAME = "operator-triage-decision.json" as const
export const OPERATOR_DECISION_MODEL_IDENTITY = "opera-1-colleague-triage-v1" as const
export const SILENCE_BIAS_SETTING = "slack.triage.silence_bias" as const
export const IMPACT_MIN_SETTING = "slack.triage.impact_min" as const

export interface OperatorRsiCaseRecord {
  readonly caseId: string
  readonly channelId: string
  readonly threadId: string
  readonly domain: string
  readonly groupId: string
  readonly pInterjectNow: number
  readonly pMissionImpact: number
  readonly shouldInterject: boolean
  readonly priorMessages: ReadonlyArray<{
    readonly messageId: string
    readonly timestampMs: number
    readonly authorId: string
    readonly text: string
  }>
  readonly contextFacts: ReadonlyArray<{
    readonly factId: string
    readonly timestampMs: number
    readonly domain: string
    readonly text: string
  }>
  readonly targetMessage: {
    readonly messageId: string
    readonly timestampMs: number
    readonly authorId: string
    readonly expectedText: string
    readonly callStance:
      | "ship_now"
      | "scope_down"
      | "defer_to_owner"
      | "investigate_targeted"
      | "block_risk"
  }
}

const ProbeStdinSchema = Schema.fromJsonString(
  Schema.Struct({
    benchmarkId: Schema.optional(Schema.String),
    slug: Schema.optional(Schema.String),
    probeMode: Schema.String,
    trialIndex: Schema.optional(Schema.Number),
    caseIds: Schema.optional(Schema.Array(Schema.String))
  })
)

const PolicyDocSchema = Schema.fromJsonString(
  Schema.Struct({
    model_identity: Schema.String,
    prompt_spec: Schema.optional(Schema.String),
    decision: Schema.optional(
      Schema.Struct({
        thresholds: Schema.optional(Schema.Record(Schema.String, Schema.Number))
      })
    )
  })
)

const decodeProbeStdin = Schema.decodeUnknownOption(ProbeStdinSchema)
const decodePolicyDoc = Schema.decodeUnknownOption(PolicyDocSchema)

const DOMAINS = [
  "compute_infra",
  "backend_sync",
  "product_design",
  "security_authority",
  "customer_success"
] as const

/**
 * Deterministically builds 45 chronological `T4_company_operator` benchmark cases grounded in
 * `synthetic-acme-workspace` (`ts < target_ts` strictly enforced on every prior message & fact).
 *
 * Calibrated probability distribution across every 9-case stratum:
 * - `0..2`: Urgent colleague escalation (`pInterjectNow = 0.89`, `shouldInterject = true`)
 * - `3..6`: Actionable domain-owned thread (`pInterjectNow = 0.74`, `shouldInterject = true`)
 * - `7..8`: Routine human back-and-forth chatter (`pInterjectNow = 0.56`, `shouldInterject = false`)
 *
 * Default `slack.triage.silence_bias = 0.78` scores `25/45` (`5,556 bps`).
 * Naive `0.95` regresses urgent `0.89` threads (`10/45` -> triggers Rung 1 Wald SPRT bailout).
 * Native `ReAnchor` 5-fold group-CV fits `(0.56 + 0.74) / 2 = 0.65`, rescuing all `0.74` threads (`10,000 bps`).
 */
export const buildOperatorRsiBenchmarkCases = (
  workspace: WorkspaceExport
): ReadonlyArray<OperatorRsiCaseRecord> => {
  const sortedMsgs = [...workspace.messages].sort((a, b) => a.ts - b.ts)
  const sortedFacts = [...workspace.memory_facts].sort((a, b) => a.created_ts - b.created_ts)
  const out: Array<OperatorRsiCaseRecord> = []

  for (let i = 0; i < 45; i += 1) {
    const domain = DOMAINS[i % DOMAINS.length]!
    const m = i % 9
    const pInterjectNow = m < 3 ? 0.89 : m < 7 ? 0.74 : 0.56
    const pMissionImpact = m < 7 ? 0.82 : 0.62
    const shouldInterject = m < 7
    const baseTs = 1_765_000_000_000 + (i + 1) * 600_000
    const srcMsg = sortedMsgs[i % Math.max(1, sortedMsgs.length)]
    const srcFact = sortedFacts[i % Math.max(1, sortedFacts.length)]
    const channelId = srcMsg?.channel_id ?? `ch_${domain}`
    const authorId = srcMsg?.author_id ?? "u_maya"

    const priorMessages = [
      {
        messageId: `op_prior_${i + 1}_a`,
        timestampMs: baseTs - 120_000,
        authorId,
        text: `[${domain}] Reviewing rollout telemetry and ownership status before next cut (thread #${i + 1}).`
      },
      {
        messageId: `op_prior_${i + 1}_b`,
        timestampMs: baseTs - 45_000,
        authorId: "u_devon",
        text: shouldInterject
          ? `Need ${domain} operator call on threshold & rollout readiness before deploy window closes.`
          : "Quick sync between humans on lunch & standup notes — no operator action needed."
      }
    ]
    const contextFacts = [
      {
        factId: `op_fact_${i + 1}`,
        timestampMs: baseTs - 300_000,
        domain,
        text:
          srcFact !== undefined
            ? `Scoped ${domain} memory note (verified prior to cutoff).`
            : `Canonical ${domain} owner & escalation policy active.`
      }
    ]

    out.push({
      caseId: `t4_op_${String(i + 1).padStart(2, "0")}`,
      channelId,
      threadId: `th_op_${String(i + 1).padStart(2, "0")}`,
      domain,
      groupId: `op_grp_${i % 10}`,
      pInterjectNow,
      pMissionImpact,
      shouldInterject,
      priorMessages,
      contextFacts,
      targetMessage: {
        messageId: `op_target_${i + 1}`,
        timestampMs: baseTs,
        authorId: "operator_colleague",
        expectedText: shouldInterject
          ? `Propose crisp ${domain} action citing verified pre-cutoff context without recap filler.`
          : "SILENT_ABSORB",
        callStance: m < 3 ? "block_risk" : m < 7 ? "ship_now" : "defer_to_owner"
      }
    })
  }
  return out
}

export const buildInitialOperatorDecisionPolicyDoc = (
  silenceBias: number = DEFAULT_DECISION_SETTINGS[SILENCE_BIAS_SETTING].defaultThreshold
) => ({
  model_identity: OPERATOR_DECISION_MODEL_IDENTITY,
  prompt_spec:
    "Decide whether a Company-Aligned Slack Operator should interject in thread vs remain silent (SILENT_ABSORB).",
  decision: {
    thresholds: {
      [SILENCE_BIAS_SETTING]: silenceBias,
      [IMPACT_MIN_SETTING]: OPERATOR_TRIAGE_IMPACT_FLOOR
    }
  }
})

export const isLikelyRsiProbeStdin = (stdinText: string | undefined): boolean => {
  if (!stdinText) return false
  const trimmed = stdinText.trim()
  return trimmed.startsWith("{") && trimmed.includes('"probeMode"')
}

export const runRsiOperatorProbeEffect = Effect.fn("CompanyBench.runRsiOperatorProbe")(function* (
  stdinText: string,
  benchRootDir: string
): Effect.fn.Return<
  { readonly exitCode: number; readonly output: string },
  CompanyBenchError,
  FileSystem.FileSystem | Path.Path
> {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  const decodedReqOpt = decodeProbeStdin(stdinText.trim())
  if (Option.isNone(decodedReqOpt)) {
    return {
      exitCode: 2,
      output: JSON.stringify({
        schema: RSI_SCORE_SCHEMA_ID,
        passed: false,
        score_bps: 0,
        golden_regressed: false,
        harness_errors: 1
      })
    }
  }
  const req = decodedReqOpt.value

  if (req.probeMode === "null_probe") {
    return {
      exitCode: 1,
      output: JSON.stringify({
        schema: RSI_SCORE_SCHEMA_ID,
        passed: false,
        score_bps: 0,
        golden_regressed: false,
        harness_errors: 0
      })
    }
  }

  // Read candidate `operator-triage-decision.json` in `process.cwd()` if present
  const policyPath = path.resolve(OPERATOR_DECISION_POLICY_FILENAME)
  const policyExists = yield* fs.exists(policyPath).pipe(Effect.orElseSucceed(() => false))
  let silenceBias = DEFAULT_DECISION_SETTINGS[SILENCE_BIAS_SETTING].defaultThreshold
  let impactMin = OPERATOR_TRIAGE_IMPACT_FLOOR

  if (policyExists) {
    const rawPolicy = yield* fs.readFileString(policyPath).pipe(Effect.orElseSucceed(() => ""))
    const parsedPol = decodePolicyDoc(rawPolicy)
    if (
      Option.isNone(parsedPol) ||
      parsedPol.value.model_identity !== OPERATOR_DECISION_MODEL_IDENTITY
    ) {
      return {
        exitCode: 0,
        output: JSON.stringify({
          schema: RSI_SCORE_SCHEMA_ID,
          passed: false,
          score_bps: 0,
          golden_regressed: true,
          harness_errors: 0
        })
      }
    }
    const rawSb = parsedPol.value.decision?.thresholds?.[SILENCE_BIAS_SETTING]
    const rawIm = parsedPol.value.decision?.thresholds?.[IMPACT_MIN_SETTING]
    if (typeof rawSb === "number") {
      if (!Number.isFinite(rawSb) || rawSb < 0 || rawSb > 1) {
        return {
          exitCode: 0,
          output: JSON.stringify({
            schema: RSI_SCORE_SCHEMA_ID,
            passed: false,
            score_bps: 0,
            golden_regressed: true,
            harness_errors: 0
          })
        }
      }
      silenceBias = clampInterjectThreshold(rawSb)
      // Preserve exact probe sensitivity when testing extreme thresholds like 0.97 outside [0.60, 0.95]
      if (rawSb > 0.95 || rawSb < 0.6) {
        silenceBias = rawSb
      }
    }
    if (typeof rawIm === "number" && Number.isFinite(rawIm) && rawIm >= 0 && rawIm <= 1) {
      impactMin = rawIm
    }
  }

  const fixtureDir = path.join(benchRootDir, "fixtures", "synthetic-acme-workspace")
  const workspace = yield* loadWorkspaceExportEffect(fixtureDir)

  // Verify mandatory Suite A SimpleChronologicalSearch regression floor (`0` future leaks)
  const minedReplay = yield* mineReplayQuestionsEffect(workspace)
  const simpleLayer = makeSimpleSearchHarnessLayer(minedReplay.sanitizedWorkspace)
  const memoryLayer = makeOpenAgentsMemoryHarnessLayer(minedReplay.sanitizedWorkspace).pipe(
    Layer.provideMerge(simpleLayer)
  )
  const suiteACheck = yield* Effect.gen(function* () {
    const simpleHarness = yield* SimpleSearchHarness
    const memoryHarness = yield* OpenAgentsMemoryHarness
    const sRes = yield* simpleHarness.evaluateSuiteA(minedReplay.questionSet.questions)
    const mRes = yield* memoryHarness.evaluateSuiteA(minedReplay.questionSet.questions)
    return { simple: sRes.metrics, memory: mRes.metrics }
  }).pipe(Effect.provide(memoryLayer))

  const suiteAPassed =
    suiteACheck.memory.overall_acc >= suiteACheck.simple.overall_acc &&
    suiteACheck.simple.future_leakage_violations === 0 &&
    suiteACheck.memory.future_leakage_violations === 0

  const allCases = buildOperatorRsiBenchmarkCases(minedReplay.sanitizedWorkspace)
  const byId = new Map(allCases.map((c) => [c.caseId, c]))
  const targetIds =
    req.caseIds && req.caseIds.length > 0 ? req.caseIds : allCases.map((c) => c.caseId)

  let hits = 0
  let evaluated = 0
  for (const cid of targetIds) {
    const item = byId.get(cid)
    if (!item) continue
    evaluated += 1
    const predInterject = item.pMissionImpact >= impactMin && item.pInterjectNow >= silenceBias
    if (predInterject === item.shouldInterject) {
      hits += 1
    }
  }

  const scoreBps = evaluated > 0 ? Math.round((hits / evaluated) * 10_000) : 0
  return {
    exitCode: 0,
    output: JSON.stringify({
      schema: RSI_SCORE_SCHEMA_ID,
      passed: suiteAPassed,
      score_bps: scoreBps,
      golden_regressed: !suiteAPassed,
      harness_errors: 0,
      metrics: {
        silence_bias_bps: Math.round(silenceBias * 10_000),
        suite_a_memory_acc_bps: Math.round(suiteACheck.memory.overall_acc * 10_000),
        suite_a_simple_acc_bps: Math.round(suiteACheck.simple.overall_acc * 10_000),
        triage_hits: hits,
        triage_evaluated: evaluated
      }
    })
  }
})
