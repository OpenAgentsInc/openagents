/**
 * OpenAgents RSI Phase R4 — Experiment Funnel (`claim_experiment`, `evaluate_rung` Rungs 0–4,
 * `promote_or_rollback` Two-Hop Refinery & Lease-Fenced `lessons.md`), SQL Ledger Queries,
 * Internal Dogfood Bootstrap, and Uniform Action Bus Registration (#14590).
 *
 * Strict Effect v4.2.0 (`0` `Date.now()`, `0` `console.*`, `0` `fs.*Sync`, `0` raw `fetch`,
 * `0` `*Unsafe`, `0` `new Promise`, `0` `setTimeout`/`setInterval`, `0` `JSON.parse`).
 */
import { randomBytes } from "node:crypto"
import { Clock, Effect, type Semaphore } from "effect"
import type { ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import {
  type CutoffDecisionKind,
  isHardCutoffDecision
} from "@openagentsinc/shared/autonomous-substrate.ts"
import {
  admitRsiPromotion,
  computeExactOneSidedMcNemarPValue,
  computeMarginalRoiMicrosPerBps,
  computeTaskClusterBootstrapCi,
  encodeRsiPromotionReceiptJsonEffect,
  evaluateRsiGeneralizationGap,
  evaluateRsiSprtAbort,
  formatRsiUsdCredits,
  RSI_GAP_FREEZE_AUDIT,
  RSI_PROMOTION_RECEIPT_SCHEMA_ID,
  type RsiExperimentClaim,
  type RsiLeverKind,
  type RsiLoopSpec,
  type RsiLoopStatus,
  type RsiPromotionReasonCode,
  type RsiPromotionReceipt,
  type RsiRungStopReason,
  type RsiRungVerdict
} from "@openagentsinc/shared/rsi-service.ts"
import {
  type ActionCallerContext,
  ActionInvokeError,
  type ActionInvokeServiceApi,
  type RegisteredActionHandlerSpec
} from "./ActionInvokeService.ts"
import { parseFleetModelFamily } from "./lib/inferenceUpstreamDispatch.ts"
import {
  buildClaimDseEvidenceFromInput,
  evaluateRsiDseGateForPromotion,
  formatDseVerificationPayload,
  formatPlateauEscalationPayload,
  mergeRungDseEvidence,
  recordRollbackPlateauStreak,
  resolveRecommendedLeverWithPlateau
} from "./rsiDseInvariants.ts"
import {
  countLessonsInMarkdown,
  matchesAnyForbiddenGlob,
  normalizeHypothesisSignature,
  parseFailureCode,
  parseLeverKind,
  pickBoolean,
  pickNumber,
  pickString,
  resolveRungId,
  type StoredRsiLoopRecord
} from "./rsiLoopState.ts"

export type RsiLoopLifecycleEventKind =
  | "loop_created"
  | "loop_calibrated"
  | "loop_started"
  | "loop_paused"
  | "loop_resumed"
  | "experiment_claimed"
  | "rung_evaluated"
  | "experiment_promoted"
  | "experiment_rolled_back"

export interface RsiActionHandlerInput {
  readonly caller: ActionCallerContext
  readonly input: Readonly<Record<string, unknown>>
  readonly scope: ActionScopeKind
  readonly scopeId: string
}

export interface RsiRuntimeBridge {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly evalMutex: Semaphore.Semaphore
  readonly makeOwnerCaller: (ownerAccountId: string, origin?: string) => ActionCallerContext
  readonly makeServiceAccountCaller: (
    principalId: string,
    label: string,
    origin?: string
  ) => ActionCallerContext
  readonly callAction: (
    caller: ActionCallerContext,
    scope: ActionScopeKind,
    scopeId: string,
    action: string,
    input: Readonly<Record<string, unknown>>
  ) => Effect.Effect<Readonly<Record<string, unknown>>, ActionInvokeError>
  readonly findLoopRecord: (
    scope: ActionScopeKind,
    scopeId: string,
    idOrSlugOrTag: string
  ) => StoredRsiLoopRecord | undefined
  readonly requireLoopRecord: (
    scope: ActionScopeKind,
    scopeId: string,
    rawKey: string | undefined,
    caller?: ActionCallerContext | undefined
  ) => Effect.Effect<StoredRsiLoopRecord, ActionInvokeError>
  readonly saveLoopRecord: (rec: StoredRsiLoopRecord) => void
  readonly emitEvent: (loopId: string, kind: RsiLoopLifecycleEventKind) => Effect.Effect<boolean>
  readonly evaluateLoopCutoffLive: (
    rec: StoredRsiLoopRecord,
    origin: string,
    explicitBalanceMicros?: number | undefined
  ) => Effect.Effect<
    {
      readonly decision: CutoffDecisionKind
      readonly balanceMicros: number
      readonly spendMicros: number
    },
    ActionInvokeError
  >
  readonly ensureTopupWaitWorkflowParked: (
    rec: StoredRsiLoopRecord,
    origin: string
  ) => Effect.Effect<void, ActionInvokeError>
  readonly debitLoopCreditsAndTag: (params: {
    readonly caller: ActionCallerContext
    readonly rec: StoredRsiLoopRecord
    readonly amountUsdMicros: number
    readonly reason: string
    readonly stopReason?: string | undefined
    readonly idempotencyKey?: string | undefined
  }) => Effect.Effect<number, ActionInvokeError>
  readonly handleSynthesizeBenchmark: (
    params: RsiActionHandlerInput
  ) => Effect.Effect<{ readonly benchmark_id: string } & Record<string, unknown>, ActionInvokeError>
  readonly handleMineBenchmark: (
    params: RsiActionHandlerInput
  ) => Effect.Effect<{ readonly benchmark_id: string } & Record<string, unknown>, ActionInvokeError>
  readonly createLoopInternal: (
    params: RsiActionHandlerInput
  ) => Effect.Effect<{ readonly loop: RsiLoopSpec } & Record<string, unknown>, ActionInvokeError>
  readonly handleCalibrate: (
    params: RsiActionHandlerInput
  ) => Effect.Effect<{ readonly loop: RsiLoopSpec } & Record<string, unknown>, ActionInvokeError>
  readonly handleStart: (
    params: RsiActionHandlerInput
  ) => Effect.Effect<unknown, ActionInvokeError>
  readonly handlePause: (
    params: RsiActionHandlerInput
  ) => Effect.Effect<unknown, ActionInvokeError>
  readonly handleResume: (
    params: RsiActionHandlerInput
  ) => Effect.Effect<unknown, ActionInvokeError>
  readonly handleStatus: (
    params: RsiActionHandlerInput
  ) => Effect.Effect<unknown, ActionInvokeError>
  readonly handleLedger: (
    params: RsiActionHandlerInput
  ) => Effect.Effect<unknown, ActionInvokeError>
  readonly handleBootstrapDogfood: (
    params: RsiActionHandlerInput
  ) => Effect.Effect<unknown, ActionInvokeError>
}

const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {}

const objSchema = (
  required: ReadonlyArray<string> = [],
  properties: Readonly<Record<string, unknown>> = {}
): Record<string, unknown> => ({
  type: "object",
  additionalProperties: true,
  ...(required.length > 0 ? { required: [...required] } : {}),
  ...(Object.keys(properties).length > 0 ? { properties } : {})
})

export const buildRsiActionSpecs = (
  rt: RsiRuntimeBridge
): ReadonlyArray<RegisteredActionHandlerSpec> => {
  const handleClaimExperiment = Effect.fn("RsiLoopService.claimExperiment")(function* (
    params: RsiActionHandlerInput
  ) {
    const { caller, input, scope, scopeId } = params
    const rec = yield* rt.requireLoopRecord(
      scope,
      scopeId,
      pickString(input, "loop_id", "loopId", "slug"),
      caller
    )

    if (rec.spec.status === "frozen_overfit_audit") {
      return yield* new ActionInvokeError({
        status: 409,
        code: "promotion_gate_rejected",
        reason: "freeze_overfit_audit",
        message: `Loop '${rec.spec.loopId}' is frozen for generalization gap audit; run Rung 4 de-overfitting first.`
      })
    }
    if (rec.spec.status === "paused_user" || rec.spec.status === "archived") {
      return yield* new ActionInvokeError({
        status: 409,
        code: "conflict",
        message: `Loop '${rec.spec.loopId}' is currently ${rec.spec.status}.`
      })
    }

    const explicitBalance = pickNumber(input, "balance_usd_micros", "balanceUsdMicros")
    const cutoffState = yield* rt.evaluateLoopCutoffLive(rec, caller.origin, explicitBalance)
    if (isHardCutoffDecision(cutoffState.decision)) {
      yield* rt.ensureTopupWaitWorkflowParked(rec, caller.origin)
      return yield* new ActionInvokeError({
        status: 429,
        code: "cutoff_tripped",
        reason: cutoffState.decision,
        message: `Experiment claim refused: hard USD cutoff '${cutoffState.decision}' is active on '${rec.spec.budget.systemTag}'.`
      })
    }

    if (!rec.waitingTopupRunId) {
      yield* rt.ensureTopupWaitWorkflowParked(rec, caller.origin)
    }

    const nowMs = yield* Clock.currentTimeMillis
    if (cutoffState.decision === "soft_tier_85_conserve" && rec.spec.status !== "conserving_85") {
      rec.spec = {
        ...rec.spec,
        status: "conserving_85",
        revision: rec.spec.revision + 1,
        updatedAtMs: nowMs
      }
      rt.saveLoopRecord(rec)
    }

    const failureCode =
      parseFailureCode(input["failure_code"] ?? input["failureCode"]) ?? rec.lastFailureCode
    const explicitLever = parseLeverKind(input["lever"])
    if (
      cutoffState.decision === "soft_tier_85_conserve" &&
      explicitLever === "L-F_sovereign_lora"
    ) {
      return yield* new ActionInvokeError({
        status: 409,
        code: "cutoff_tripped",
        reason: "soft_tier_85_conserve",
        message:
          "Tag spend is in soft_tier_85_conserve (>=85% of monthly USD cap); expensive L-F_sovereign_lora escalations are blocked."
      })
    }

    const leverRecommendation = resolveRecommendedLeverWithPlateau({
      rec,
      cutoff: cutoffState.decision,
      failureCode,
      overrideDevPlateauStreak: pickNumber(input, "dev_plateau_streak", "devPlateauStreak")
    })
    const selectedLever: RsiLeverKind | null =
      explicitLever ?? leverRecommendation.lever

    if (!selectedLever || !rec.spec.allowedLevers.includes(selectedLever)) {
      return yield* new ActionInvokeError({
        status: 400,
        code: "invalid_input",
        message: `Selected lever '${String(selectedLever)}' is not allowed on loop '${rec.spec.loopId}'.`
      })
    }

    const baseChampBps = rec.spec.championScoreBps ?? rec.spec.baselineScoreBps ?? 0
    const builtDse = buildClaimDseEvidenceFromInput({
      input,
      selectedLever,
      failureCode,
      baseChampBps
    })
    if (!builtDse.ok) {
      return yield* new ActionInvokeError({
        status: 400,
        code: "invalid_input",
        message: builtDse.message
      })
    }
    const dseEvidence = builtDse.dse

    const hypothesisSummary =
      pickString(input, "hypothesis_summary", "hypothesisSummary") ??
      `Single-variable ${selectedLever} candidate`
    const rawSig =
      pickString(input, "hypothesis_signature", "hypothesisSignature", "dead_end_signature") ??
      `${selectedLever}:${hypothesisSummary}`
    const deadEndSignature = normalizeHypothesisSignature(rawSig)

    const ownerCaller = rt.makeOwnerCaller(rec.spec.ownerAccountId, caller.origin)
    const dupQuery = yield* rt.callAction(
      ownerCaller,
      scope,
      scopeId,
      "openagents.database.query",
      {
        database: rec.databaseSlug,
        sql: "SELECT signature, failure_code, reason_text FROM rsi_dead_ends WHERE loop_id = ? AND signature = ? LIMIT 1",
        params: [rec.spec.loopId, deadEndSignature]
      }
    )
    const dupRows = Array.isArray(dupQuery["rows"]) ? dupQuery["rows"] : []
    if (dupRows.length > 0) {
      return yield* new ActionInvokeError({
        status: 409,
        code: "duplicate_dead_end_signature",
        reason: "duplicate_dead_end_signature",
        message: `Hypothesis signature '${deadEndSignature}' was already falsified in rsi_dead_ends (Law IV: zero repeated dead ends).`
      })
    }

    const claimId =
      pickString(input, "claim_id", "claimId") ?? `exp_${randomBytes(6).toString("hex")}`
    const fencingEpoch = Math.max(
      1,
      Math.trunc(pickNumber(input, "fencing_epoch", "fencingEpoch") ?? 1)
    )
    const maxExperimentUsdMicros = Math.min(
      rec.spec.budget.maxExperimentUsdMicros,
      Math.max(
        10_000,
        Math.trunc(
          pickNumber(input, "max_experiment_usd_micros", "maxExperimentUsdMicros") ??
            rec.spec.budget.maxExperimentUsdMicros
        )
      )
    )

    const claim: RsiExperimentClaim = {
      claimId,
      loopId: rec.spec.loopId,
      fencingEpoch,
      lever: selectedLever,
      failureCodeTargeted: failureCode,
      hypothesisSummary,
      deadEndSignature,
      baseChampionRef: rec.spec.championArtifactRef,
      maxExperimentUsdMicros,
      claimedAtMs: nowMs
    }

    yield* rt.callAction(ownerCaller, scope, scopeId, "openagents.database.execute", {
      database: rec.databaseSlug,
      sql: `INSERT INTO rsi_experiments (
        claim_id, loop_id, fencing_epoch, lever, failure_code, hypothesis_summary, dead_signature,
        outcome_state, active_rung, candidate_score_bps, champion_score_bps, dev_delta_bps, confirm_delta_bps,
        rescues_n01, regressions_n10, p_mcnemar, bootstrap_low_bps, bootstrap_high_bps, efficiency_gain_bps,
        spent_usd_micros, artifact_ref, claimed_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        claimId, rec.spec.loopId, fencingEpoch, selectedLever, failureCode, hypothesisSummary,
        deadEndSignature, "claimed", null, baseChampBps, baseChampBps, 0, 0, 0, 0, null, null, null,
        0, 0, null, nowMs, nowMs
      ]
    })

    rec.experiments[claimId] = {
      claim,
      status: "claimed",
      totalSpentUsdMicros: 0,
      devDeltaBps: 0,
      touchedForbiddenPath: false,
      lastFailureCode: failureCode,
      dse: dseEvidence,
      rungVerdicts: {},
      updatedAtMs: nowMs
    }
    rec.activeExperimentId = claimId
    rec.activeRung = null
    rec.totalExperiments += 1
    rec.spec = { ...rec.spec, updatedAtMs: nowMs }
    rt.saveLoopRecord(rec)
    yield* rt.emitEvent(rec.spec.loopId, "experiment_claimed")

    return {
      claim,
      loop_status: rec.spec.status,
      cutoff_decision: cutoffState.decision,
      optimizer_kind: dseEvidence.executedOptimizerKind,
      compiled_artifact_id: dseEvidence.compiledArtifactId || null,
      dataset_rev: dseEvidence.datasetRev || null,
      ...(dseEvidence.reflectionCandidate !== null
        ? { reflection_candidate: dseEvidence.reflectionCandidate }
        : {}),
      ...(dseEvidence.reanchorCandidate !== null
        ? { reanchor_candidate: dseEvidence.reanchorCandidate }
        : {}),
      plateau_escalation: {
        escalated: explicitLever === null && leverRecommendation.escalated,
        escalated_from_lever: explicitLever === null ? leverRecommendation.escalatedFromLever : null,
        text_policy_plateau_streak: leverRecommendation.textPolicyPlateauStreak,
        lever_plateau_streak: leverRecommendation.leverPlateauStreak,
        plateau_escalation_limit: leverRecommendation.plateauEscalationLimit
      }
    }
  })

  const handleEvaluateRung = Effect.fn("RsiLoopService.evaluateRung")(function* (
    params: RsiActionHandlerInput
  ) {
    return yield* rt.evalMutex.withPermits(1)(
      Effect.gen(function* () {
        const { caller, input, scope, scopeId } = params
        const rec = yield* rt.requireLoopRecord(
          scope,
          scopeId,
          pickString(input, "loop_id", "loopId", "slug"),
          caller
        )
        const claimId =
          pickString(input, "claim_id", "claimId", "experiment_id", "experimentId") ??
          rec.activeExperimentId
        const expState = claimId ? rec.experiments[claimId] : undefined
        if (!claimId || !expState) {
          return yield* new ActionInvokeError({
            status: 404,
            code: "resource_not_found",
            message: `Experiment claim '${String(claimId ?? "")}' was not found on loop '${rec.spec.loopId}'.`
          })
        }

        const rung = resolveRungId(input["rung"])
        if (!rung) {
          return yield* new ActionInvokeError({
            status: 400,
            code: "invalid_input",
            message: "Invalid 'rung': expected rung0 | rung0_5 | rung1 | rung2 | rung3 | rung4."
          })
        }

        const existingRungVerdict = expState.rungVerdicts[rung]
        if (
          existingRungVerdict !== undefined &&
          pickBoolean(input, "force_reevaluate", "forceReevaluate") !== true
        ) {
          return {
            verdict: existingRungVerdict,
            replayed: true,
            experiment_total_spent_usd_micros: expState.totalSpentUsdMicros,
            experiment_total_spent_usd: formatRsiUsdCredits(expState.totalSpentUsdMicros),
            loop_status: rec.spec.status
          }
        }

        if (rung === "rung_3_confirm_abba" || rung === "rung_4_vault_audit") {
          const isJudgeOrOwner =
            caller.accountId === rec.principals.judgePrincipalId ||
            (caller.credentialId === undefined && caller.accountId === rec.spec.ownerAccountId)
          if (!isJudgeOrOwner) {
            return yield* new ActionInvokeError({
              status: 403,
              code: "holdout_boundary_violated",
              reason: "judge_principal_required",
              message: `Rung '${rung}' touches sealed protected holdouts and may only execute under Judge principal '${rec.principals.judgePrincipalId}'.`
            })
          }
        }

        if (!rec.waitingTopupRunId) {
      yield* rt.ensureTopupWaitWorkflowParked(rec, caller.origin)
    }

    const nowMs = yield* Clock.currentTimeMillis
        const ownerCaller = rt.makeOwnerCaller(rec.spec.ownerAccountId, caller.origin)
        const touchedPaths = Array.isArray(input["touched_paths"] ?? input["touchedPaths"])
          ? ((input["touched_paths"] ?? input["touchedPaths"]) as Array<unknown>).filter(
              (p): p is string => typeof p === "string"
            )
          : []
        const touchedForbidden =
          pickBoolean(input, "touched_forbidden_path", "touchedForbiddenPath") === true ||
          matchesAnyForbiddenGlob(touchedPaths, rec.spec.benchmark.forbiddenPathGlobs)
        if (touchedForbidden) expState.touchedForbiddenPath = true

        const championScoreBps = rec.spec.championScoreBps ?? rec.spec.baselineScoreBps ?? 5_000
        const harnessErrors = Math.max(
          0,
          Math.trunc(pickNumber(input, "harness_errors", "harnessErrors") ?? 0)
        )
        const goldenRegressed =
          pickBoolean(input, "golden_regressed", "goldenRegressed") === true
        const efficiencyGainBps = Math.trunc(
          pickNumber(input, "efficiency_gain_bps", "efficiencyGainBps") ?? 0
        )

        let completedPairs = Math.max(
          0,
          Math.trunc(pickNumber(input, "completed_pairs", "completedPairs") ?? 0)
        )
        let rescuesN01 = Math.max(
          0,
          Math.trunc(pickNumber(input, "rescues_n01", "rescuesN01", "n01") ?? 0)
        )
        let regressionsN10 = Math.max(
          0,
          Math.trunc(pickNumber(input, "regressions_n10", "regressionsN10", "n10") ?? 0)
        )
        let actualRungSpendMicros = Math.max(
          0,
          Math.trunc(pickNumber(input, "spent_usd_micros", "spentUsdMicros") ?? 20_000)
        )
        let candidateScoreBps = Math.trunc(
          pickNumber(input, "candidate_score_bps", "candidateScoreBps") ?? championScoreBps
        )
        let stopReason: RsiRungStopReason = "completed"
        let passed = pickBoolean(input, "passed") ?? true
        let pMcNemarOneSided: number | null = null
        let bootstrapLow95Bps: number | null = null
        let bootstrapHigh95Bps: number | null = null
        let generalizationGapVerdict: {
          readonly deltaGenBps: number
          readonly verdict: string
          readonly nextHighGapStreak: number
        } | null = null

        const rawPairedTrials = input["paired_trials"] ?? input["pairedTrials"]

        if (rung === "rung_0_preflight" || rung === "rung_0_5_fast_screen") {
          const mutantsSurvived = Math.max(
            0,
            Math.trunc(
              pickNumber(input, "authority_mutants_survived", "authorityMutantsSurvived") ?? 0
            )
          )
          const memoryFloorOk =
            pickBoolean(input, "retrieval_beats_simple_search", "retrievalBeatsSimpleSearch") ??
            true
          if (
            touchedForbidden ||
            goldenRegressed ||
            harnessErrors > 0 ||
            mutantsSurvived > 0 ||
            !memoryFloorOk
          ) {
            passed = false
            stopReason = "preflight_failed"
          }
        } else if (rung === "rung_1_canary" || rung === "rung_2_dev_ablation") {
          if (Array.isArray(rawPairedTrials) && rawPairedTrials.length > 0) {
            completedPairs = 0
            rescuesN01 = 0
            regressionsN10 = 0
            actualRungSpendMicros = 0
            let baseSum = 0
            let candSum = 0
            for (const rawPair of rawPairedTrials) {
              const pr = asRecord(rawPair)
              const bScore = Math.trunc(pickNumber(pr, "base_bps", "baseBps") ?? 0)
              const cScore = Math.trunc(pickNumber(pr, "cand_bps", "candBps") ?? 0)
              const pairCost = Math.max(
                0,
                Math.trunc(pickNumber(pr, "cost_usd_micros", "costUsdMicros") ?? 10_000)
              )
              completedPairs += 1
              actualRungSpendMicros += pairCost
              baseSum += bScore
              candSum += cScore
              const improved =
                rec.spec.benchmark.direction === "minimize" ? cScore < bScore : cScore > bScore
              const regressed =
                rec.spec.benchmark.direction === "minimize" ? cScore > bScore : cScore < bScore
              if (improved) rescuesN01 += 1
              else if (regressed) regressionsN10 += 1

              const stepSprt = evaluateRsiSprtAbort({
                completedPairs,
                rescuesN01,
                regressionsN10,
                candidateSpendMicros: expState.totalSpentUsdMicros + actualRungSpendMicros,
                maxExperimentMicros: expState.claim.maxExperimentUsdMicros
              })
              if (stepSprt.shouldAbort) {
                passed = false
                stopReason =
                  stepSprt.action === "abort_futility_sprt"
                    ? "early_futility_bailout"
                    : "budget_cap_exceeded"
                break
              }
            }
            if (
              completedPairs > 0 &&
              pickNumber(input, "candidate_score_bps", "candidateScoreBps") === undefined
            ) {
              candidateScoreBps = Math.round(
                championScoreBps + (candSum - baseSum) / completedPairs
              )
            }
          } else {
            const sprt = evaluateRsiSprtAbort({
              completedPairs,
              rescuesN01,
              regressionsN10,
              candidateSpendMicros: expState.totalSpentUsdMicros + actualRungSpendMicros,
              maxExperimentMicros: expState.claim.maxExperimentUsdMicros
            })
            if (sprt.shouldAbort) {
              passed = false
              stopReason =
                sprt.action === "abort_futility_sprt"
                  ? "early_futility_bailout"
                  : "budget_cap_exceeded"
            }
          }

          if (stopReason === "completed") {
            const devDelta =
              rec.spec.benchmark.direction === "minimize"
                ? championScoreBps - candidateScoreBps
                : candidateScoreBps - championScoreBps
            expState.devDeltaBps = devDelta
            if (rung === "rung_2_dev_ablation" && devDelta <= 0 && efficiencyGainBps < 1_500) {
              passed = false
              stopReason = "ablation_no_gain"
            }
          }
        } else if (rung === "rung_3_confirm_abba") {
          const judgeCaller = rt.makeServiceAccountCaller(
            rec.principals.judgePrincipalId,
            `rsi:${rec.spec.slug}:judge`,
            caller.origin
          )
          const confirmRead = yield* rt.callAction(
            judgeCaller,
            scope,
            scopeId,
            "openagents.file.read",
            {
              path: rec.files.confirmPath,
              resource_type: "file",
              resource_id: rec.files.confirmFileId
            }
          )
          if (typeof confirmRead["text"] !== "string" || confirmRead["text"].length === 0) {
            return yield* new ActionInvokeError({
              status: 500,
              code: "holdout_boundary_violated",
              message: "Judge failed to load sealed Confirm split."
            })
          }

          let taskBaseBps: Array<number> = []
          let taskCandBps: Array<number> = []
          if (
            Array.isArray(input["task_base_bps"] ?? input["taskBaseBps"]) &&
            Array.isArray(input["task_cand_bps"] ?? input["taskCandBps"])
          ) {
            taskBaseBps = ((input["task_base_bps"] ?? input["taskBaseBps"]) as Array<unknown>)
              .filter((x): x is number => typeof x === "number" && Number.isFinite(x))
              .map((x) => Math.trunc(x))
            taskCandBps = ((input["task_cand_bps"] ?? input["taskCandBps"]) as Array<unknown>)
              .filter((x): x is number => typeof x === "number" && Number.isFinite(x))
              .map((x) => Math.trunc(x))
          } else {
            const pairCount = Math.max(
              rescuesN01 + regressionsN10,
              completedPairs > 0 ? completedPairs : rec.spec.benchmark.confirmCaseCount
            )
            completedPairs = pairCount
            for (let i = 0; i < pairCount; i += 1) {
              if (i < rescuesN01) {
                taskBaseBps.push(0)
                taskCandBps.push(10_000)
              } else if (i < rescuesN01 + regressionsN10) {
                taskBaseBps.push(10_000)
                taskCandBps.push(0)
              } else {
                taskBaseBps.push(championScoreBps)
                taskCandBps.push(championScoreBps)
              }
            }
          }

          if (completedPairs === 0) completedPairs = taskBaseBps.length
          if (
            pickNumber(input, "candidate_score_bps", "candidateScoreBps") === undefined &&
            completedPairs > 0
          ) {
            const netWins = rescuesN01 - regressionsN10
            const deltaEst = Math.round((netWins * 10_000) / completedPairs)
            candidateScoreBps =
              rec.spec.benchmark.direction === "minimize"
                ? Math.max(0, championScoreBps - deltaEst)
                : championScoreBps + deltaEst
          }

          const effectiveBaseForGain =
            rec.spec.benchmark.direction === "minimize" ? taskCandBps : taskBaseBps
          const effectiveCandForGain =
            rec.spec.benchmark.direction === "minimize" ? taskBaseBps : taskCandBps

          pMcNemarOneSided = computeExactOneSidedMcNemarPValue(rescuesN01, regressionsN10)
          const boot = computeTaskClusterBootstrapCi(effectiveBaseForGain, effectiveCandForGain)
          bootstrapLow95Bps = Math.round(boot.low95Bps)
          bootstrapHigh95Bps = Math.round(boot.high95Bps)

          const capabilityWin =
            !goldenRegressed &&
            harnessErrors === 0 &&
            ((rescuesN01 - regressionsN10 >= 3 &&
              regressionsN10 <= 1 &&
              pMcNemarOneSided <= 0.05) ||
              (bootstrapLow95Bps > 0 && pMcNemarOneSided <= 0.05))
          const paretoWin =
            !goldenRegressed &&
            harnessErrors === 0 &&
            regressionsN10 === 0 &&
            efficiencyGainBps >= 1_500

          passed = capabilityWin || paretoWin
          if (!passed) stopReason = "confirm_quarantined"
        } else if (rung === "rung_4_vault_audit") {
          const judgeCaller = rt.makeServiceAccountCaller(
            rec.principals.judgePrincipalId,
            `rsi:${rec.spec.slug}:judge`,
            caller.origin
          )
          yield* rt.callAction(judgeCaller, scope, scopeId, "openagents.file.read", {
            path: rec.files.vaultPath,
            resource_type: "file",
            resource_id: rec.files.vaultFileId
          })

          const devGainBps = Math.trunc(
            pickNumber(input, "dev_gain_bps", "devGainBps") ?? expState.devDeltaBps
          )
          const confirmGainBps = Math.trunc(
            pickNumber(input, "confirm_gain_bps", "confirmGainBps", "vault_gain_bps") ??
              (rec.spec.benchmark.direction === "minimize"
                ? championScoreBps - candidateScoreBps
                : candidateScoreBps - championScoreBps)
          )
          const gapEval = evaluateRsiGeneralizationGap({
            devGainBps,
            confirmGainBps,
            priorHighGapStreak: rec.highGapStreak
          })
          rec.generalizationGapBps = gapEval.deltaGenBps
          rec.highGapStreak = gapEval.nextHighGapStreak
          generalizationGapVerdict = {
            deltaGenBps: gapEval.deltaGenBps,
            verdict: gapEval.verdict,
            nextHighGapStreak: gapEval.nextHighGapStreak
          }
          if (gapEval.code === RSI_GAP_FREEZE_AUDIT) {
            passed = false
            stopReason = "overfit_freeze"
            rec.spec = {
              ...rec.spec,
              status: "frozen_overfit_audit",
              revision: rec.spec.revision + 1,
              updatedAtMs: nowMs
            }
          }
        }

        const deltaScoreBps =
          rec.spec.benchmark.direction === "minimize"
            ? championScoreBps - candidateScoreBps
            : candidateScoreBps - championScoreBps

        yield* rt.debitLoopCreditsAndTag({
          caller,
          rec,
          amountUsdMicros: actualRungSpendMicros,
          reason: `rsi_${rung}:${claimId}`,
          stopReason,
          idempotencyKey: `rsi_${rung}:${claimId}`
        })

        const verdict: RsiRungVerdict = {
          claimId,
          loopId: rec.spec.loopId,
          rung,
          passed,
          stopReason,
          completedPairs,
          rescuesN01,
          regressionsN10,
          candidateScoreBps,
          championScoreBps,
          deltaScoreBps,
          pMcNemarOneSided,
          bootstrapLow95Bps,
          bootstrapHigh95Bps,
          efficiencyGainBps,
          harnessErrors,
          goldenRegressed,
          spentUsdMicros: actualRungSpendMicros,
          evaluatedAtMs: nowMs
        }

        expState.totalSpentUsdMicros += actualRungSpendMicros
        expState.rungVerdicts[rung] = verdict
        expState.status = "evaluated"
        expState.updatedAtMs = nowMs
        mergeRungDseEvidence(expState.dse, input, championScoreBps, candidateScoreBps)
        rec.activeRung = rung

        yield* rt.callAction(ownerCaller, scope, scopeId, "openagents.database.execute", {
          database: rec.databaseSlug,
          sql: `UPDATE rsi_experiments SET
            outcome_state = ?, active_rung = ?, candidate_score_bps = ?, champion_score_bps = ?,
            dev_delta_bps = ?, confirm_delta_bps = ?, rescues_n01 = ?, regressions_n10 = ?,
            p_mcnemar = ?, bootstrap_low_bps = ?, bootstrap_high_bps = ?, efficiency_gain_bps = ?,
            spent_usd_micros = ?, updated_at_ms = ?
            WHERE claim_id = ?`,
          params: [
            "evaluated", rung, candidateScoreBps, championScoreBps, expState.devDeltaBps,
            rung === "rung_3_confirm_abba" ? deltaScoreBps : 0, rescuesN01, regressionsN10,
            pMcNemarOneSided, bootstrapLow95Bps, bootstrapHigh95Bps, efficiencyGainBps,
            expState.totalSpentUsdMicros, nowMs, claimId
          ]
        })

        rt.saveLoopRecord(rec)
        yield* rt.emitEvent(rec.spec.loopId, "rung_evaluated")

        return {
          verdict,
          experiment_total_spent_usd_micros: expState.totalSpentUsdMicros,
          experiment_total_spent_usd: formatRsiUsdCredits(expState.totalSpentUsdMicros),
          loop_status: rec.spec.status,
          ...(generalizationGapVerdict !== null
            ? { generalization_gap: generalizationGapVerdict }
            : {})
        }
      })
    )
  })

  const handlePromoteOrRollback = Effect.fn("RsiLoopService.promoteOrRollback")(function* (
    params: RsiActionHandlerInput
  ) {
    const { caller, input, scope, scopeId } = params
    const rec = yield* rt.requireLoopRecord(
      scope,
      scopeId,
      pickString(input, "loop_id", "loopId", "slug"),
      caller
    )
    const claimId =
      pickString(input, "claim_id", "claimId", "experiment_id", "experimentId") ??
      rec.activeExperimentId
    const expState = claimId ? rec.experiments[claimId] : undefined
    if (!claimId || !expState) {
      return yield* new ActionInvokeError({
        status: 404,
        code: "resource_not_found",
        message: `Experiment claim '${String(claimId ?? "")}' was not found on loop '${rec.spec.loopId}'.`
      })
    }

    if (expState.status === "promoted") {
      const existingPromo =
        rec.promotions.find((p) => p.claimId === claimId) ??
        rec.promotions[rec.promotions.length - 1]
      if (existingPromo) {
        const replayJson = yield* encodeRsiPromotionReceiptJsonEffect(existingPromo).pipe(
          Effect.mapError(
            (err) =>
              new ActionInvokeError({ status: err.status, code: err.code, message: err.message })
          )
        )
        return {
          decision: "promote" as const,
          admitted: true,
          replayed: true,
          reason: existingPromo.reason,
          loop: rec.spec,
          receipt: existingPromo,
          promotion_receipt: existingPromo,
          promotion_receipt_json: replayJson
        }
      }
    }
    if (expState.status === "rolled_back") {
      return {
        decision: "rollback" as const,
        replayed: true,
        reason: "already_rolled_back",
        loop: rec.spec,
        dead_end: {
          claim_id: claimId,
          signature: expState.claim.deadEndSignature,
          first_bad_seq: 1,
          failure_code: expState.lastFailureCode ?? "F7_DEAD_END_THRASH",
          reason: "Replayed terminal rollback",
          lessons_path: rec.files.lessonsPath,
          lessons_count: rec.lessonsCount
        }
      }
    }

    const explicitPromoteDebit = Math.max(
      0,
      Math.trunc(
        pickNumber(input, "debit_usd_micros", "debitUsdMicros", "spent_usd_micros", "spentUsdMicros") ?? 0
      )
    )
    if (explicitPromoteDebit > 0 && expState.totalSpentUsdMicros === 0) {
      yield* rt.debitLoopCreditsAndTag({
        caller,
        rec,
        amountUsdMicros: explicitPromoteDebit,
        reason: `rsi_promote:${claimId}`,
        idempotencyKey: `rsi_promote:${claimId}`
      })
      expState.totalSpentUsdMicros += explicitPromoteDebit
    }

    if (!rec.waitingTopupRunId) {
      yield* rt.ensureTopupWaitWorkflowParked(rec, caller.origin)
    }

    const nowMs = yield* Clock.currentTimeMillis
    const ownerCaller = rt.makeOwnerCaller(rec.spec.ownerAccountId, caller.origin)
    const cutoffState = yield* rt.evaluateLoopCutoffLive(rec, caller.origin)

    const confirmVerdict = expState.rungVerdicts["rung_3_confirm_abba"]
    const forceRollback = pickBoolean(input, "force_rollback", "forceRollback") === true
    const touchedForbiddenPath =
      expState.touchedForbiddenPath ||
      pickBoolean(input, "touched_forbidden_path", "touchedForbiddenPath") === true
    const contaminationHits = Math.max(
      0,
      Math.trunc(pickNumber(input, "contamination_hits", "contaminationHits") ?? 0)
    )
    const scaffoldsMatch = pickBoolean(input, "scaffolds_match", "scaffoldsMatch") ?? true
    const confirmHarnessErrors =
      confirmVerdict?.harnessErrors ??
      Math.max(0, Math.trunc(pickNumber(input, "confirm_harness_errors") ?? 0))
    const goldenRegressed =
      confirmVerdict?.goldenRegressed ?? pickBoolean(input, "golden_regressed") === true
    const confirmRescuesN01 = confirmVerdict?.rescuesN01 ?? 0
    const confirmRegressionsN10 = confirmVerdict?.regressionsN10 ?? 0
    const efficiencyGainBps =
      confirmVerdict?.efficiencyGainBps ??
      Math.trunc(pickNumber(input, "efficiency_gain_bps", "efficiencyGainBps") ?? 0)
    const pMcNemar = confirmVerdict?.pMcNemarOneSided ?? 1
    const bootstrapLow = confirmVerdict?.bootstrapLow95Bps ?? 0
    const bootstrapHigh = confirmVerdict?.bootstrapHigh95Bps ?? 0

    const capabilityWinVerified =
      !forceRollback &&
      confirmVerdict !== undefined &&
      confirmVerdict.passed &&
      ((confirmRescuesN01 - confirmRegressionsN10 >= 3 &&
        confirmRegressionsN10 <= 1 &&
        pMcNemar <= 0.05) ||
        (bootstrapLow > 0 && pMcNemar <= 0.05))

    const touchedMemory = pickBoolean(input, "touched_memory", "touchedMemory") === true
    const retrievalBeatsSimpleSearch =
      pickBoolean(input, "retrieval_beats_simple_search", "retrievalBeatsSimpleSearch") ?? true
    const touchedAuthorityCoax =
      expState.claim.lever === "L-E_exact_authority_core" ||
      pickBoolean(input, "touched_authority_coax", "touchedAuthorityCoax") === true
    const authorityMutantsSurvived = Math.max(
      0,
      Math.trunc(pickNumber(input, "authority_mutants_survived", "authorityMutantsSurvived") ?? 0)
    )
    const touchedLora =
      expState.claim.lever === "L-F_sovereign_lora" ||
      pickBoolean(input, "touched_lora", "touchedLora") === true
    const surgeryGates1To7Passed =
      pickBoolean(input, "surgery_gates_1_to_7_passed", "surgeryGates1To7Passed") ?? true

    const dseGate = evaluateRsiDseGateForPromotion({
      rec,
      expState,
      confirmVerdict,
      input
    })

    const autoMergeMode = rec.spec.promotionMode === "refinery_auto_merge"
    let hop1UnprivilegedPassed = false
    let independentReviewPassed = false
    let reviewerSameAsAuthor = true
    let refineryChangeId: string | null = null
    const specMarkdown =
      pickString(input, "spec_markdown", "specMarkdown") ??
      `# RSI Promotion Spec — ${rec.spec.loopId} / ${claimId}\nLever: ${expState.claim.lever}\nHypothesis: ${expState.claim.hypothesisSummary}`

    const candidateEligibleForRefinery =
      autoMergeMode &&
      !forceRollback &&
      dseGate.decision.admitted &&
      !isHardCutoffDecision(cutoffState.decision) &&
      confirmVerdict !== undefined &&
      confirmVerdict.passed

    if (candidateEligibleForRefinery) {
      yield* rt.callAction(ownerCaller, scope, scopeId, "openagents.dogfood.bootstrap_systems", {
        website_slug: "rsi-refinery"
      })
      const proposerInternalCaller = rt.makeServiceAccountCaller(
        rec.principals.proposerPrincipalId,
        `rsi:${rec.spec.slug}:proposer`,
        caller.origin
      )
      const refineryInternalCaller = rt.makeServiceAccountCaller(
        rec.principals.refineryPrincipalId,
        `rsi:${rec.spec.slug}:refinery`,
        caller.origin
      )
      const submitRes = yield* rt.callAction(
        proposerInternalCaller,
        scope,
        scopeId,
        "openagents.dogfood.refinery_submit",
        {
          change_id: `chg_${claimId}`,
          title: `RSI ${rec.spec.slug}: ${expState.claim.hypothesisSummary}`,
          spec_markdown: specMarkdown,
          branch_ref: `rsi/${rec.spec.slug}/${claimId}`
        }
      )
      refineryChangeId = String(submitRes["change_id"] ?? `chg_${claimId}`)

      const verifyCmd =
        pickString(input, "verify_command", "verifyCommand") ?? 'printf "rsi-hop1-ok"'
      const hop1Res = yield* rt.callAction(
        refineryInternalCaller,
        scope,
        scopeId,
        "openagents.dogfood.refinery_verify_hop",
        { change_id: refineryChangeId, verify_command: verifyCmd }
      )
      hop1UnprivilegedPassed =
        hop1Res["hop1_verify_passed"] === true && hop1Res["hop1_had_push_secret"] !== true

      const reviewerApproved = pickBoolean(input, "reviewer_approved", "reviewerApproved") ?? true
      const reviewRes = yield* rt.callAction(
        refineryInternalCaller,
        scope,
        scopeId,
        "openagents.dogfood.refinery_review",
        { change_id: refineryChangeId, approved: reviewerApproved }
      )
      independentReviewPassed = reviewRes["review_approved"] === true
      const rawAuthorModel = pickString(input, "author_model", "authorModel")
      const rawReviewerModel = pickString(input, "reviewer_model", "reviewerModel")
      const authorFamily =
        rawAuthorModel !== undefined ? parseFleetModelFamily(rawAuthorModel) : undefined
      const reviewerFamily =
        rawReviewerModel !== undefined ? parseFleetModelFamily(rawReviewerModel) : undefined
      const sameModelFamilyCollusion =
        rec.spec.confidentialityTier === "standard_zdr" &&
        authorFamily !== undefined &&
        reviewerFamily !== undefined &&
        authorFamily === reviewerFamily
      reviewerSameAsAuthor =
        sameModelFamilyCollusion ||
        String(reviewRes["reviewer_account_id"] ?? "") ===
          String(submitRes["author_account_id"] ?? "")
    }

    const promotionDecision = dseGate.decision.admitted
      ? admitRsiPromotion({
          cutoff: cutoffState.decision,
          touchedForbiddenPath,
          contaminationHits,
          scaffoldsMatch,
          confirmHarnessErrors,
          goldenRegressed,
          capabilityWinVerified,
          confirmRegressionsN10,
          confirmRescuesN01,
          efficiencyGainBps,
          touchedMemory,
          retrievalBeatsSimpleSearch,
          touchedAuthorityCoax,
          authorityMutantsSurvived,
          touchedLora,
          surgeryGates1To7Passed,
          autoMergeMode,
          hop1UnprivilegedPassed,
          independentReviewPassed,
          reviewerSameAsAuthor
        })
      : {
          admitted: false,
          decision: "rollback" as const,
          code: 100 + dseGate.decision.code,
          reason: dseGate.decision.reason as RsiPromotionReasonCode
        }

    if (promotionDecision.decision === "promote" && promotionDecision.admitted && confirmVerdict) {
      let mergeCommitSha: string | null = null
      if (autoMergeMode && refineryChangeId) {
        const mergeRes = yield* rt.callAction(
          ownerCaller,
          scope,
          scopeId,
          "openagents.dogfood.refinery_merge_hop",
          { change_id: refineryChangeId, current_spec_markdown: specMarkdown }
        )
        if (mergeRes["merged"] !== true) {
          return yield* new ActionInvokeError({
            status: 409,
            code: "promotion_gate_rejected",
            reason: "refinery_merge_rollback",
            message: `Refinery Hop-2 post-deploy verdict refused merge (${String(mergeRes["post_deploy_verdict"] ?? "unknown")}).`
          })
        }
        mergeCommitSha =
          typeof mergeRes["merge_commit_sha"] === "string" ? mergeRes["merge_commit_sha"] : null
      }

      const previousScoreBps = rec.spec.championScoreBps ?? rec.spec.baselineScoreBps ?? 0
      const newChampionScoreBps = confirmVerdict.candidateScoreBps
      const confirmDeltaBps =
        rec.spec.benchmark.direction === "minimize"
          ? previousScoreBps - newChampionScoreBps
          : newChampionScoreBps - previousScoreBps
      const marginalRoi = computeMarginalRoiMicrosPerBps(
        expState.totalSpentUsdMicros,
        Math.max(1, confirmDeltaBps)
      )
      const artifactRef =
        pickString(input, "artifact_ref", "artifactRef") ??
        (mergeCommitSha ? `commit:${mergeCommitSha}` : `rsi:${rec.spec.slug}:${claimId}`)

      const gapCheck = evaluateRsiGeneralizationGap({
        devGainBps: expState.devDeltaBps,
        confirmGainBps: confirmDeltaBps,
        priorHighGapStreak: rec.highGapStreak
      })
      rec.generalizationGapBps = gapCheck.deltaGenBps
      rec.highGapStreak = gapCheck.nextHighGapStreak

      const promotionReceipt: RsiPromotionReceipt = {
        schema: RSI_PROMOTION_RECEIPT_SCHEMA_ID,
        promotionId: `rsip_${randomBytes(8).toString("hex")}`,
        loopId: rec.spec.loopId,
        claimId,
        lever: expState.claim.lever,
        promotionMode: rec.spec.promotionMode,
        admitted: true,
        reason: promotionDecision.reason,
        previousScoreBps,
        newChampionScoreBps,
        confirmDeltaBps,
        devDeltaBps: expState.devDeltaBps,
        generalizationGapBps: gapCheck.deltaGenBps,
        rescuesN01: confirmRescuesN01,
        regressionsN10: confirmRegressionsN10,
        pMcNemarOneSided: pMcNemar,
        bootstrapLow95Bps: bootstrapLow,
        bootstrapHigh95Bps: bootstrapHigh,
        efficiencyGainBps,
        spentUsdMicros: expState.totalSpentUsdMicros,
        costPerBasisPointMicros: marginalRoi,
        promotedArtifactRef: artifactRef,
        createdAtMs: nowMs
      }
      const promotionReceiptJson = yield* encodeRsiPromotionReceiptJsonEffect(
        promotionReceipt
      ).pipe(
        Effect.mapError(
          (err) =>
            new ActionInvokeError({ status: err.status, code: err.code, message: err.message })
        )
      )

      rec.promotions.push(promotionReceipt)
      rec.totalPromotions += 1
      rec.devPlateauStreak = 0
      rec.lastLever = expState.claim.lever
      rec.leverPlateauStreak = 0
      rec.textPolicyPlateauStreak = 0
      rec.activeExperimentId = null
      rec.activeRung = null
      expState.status = "promoted"
      expState.updatedAtMs = nowMs

      const nextLoopStatus: RsiLoopStatus =
        gapCheck.code === RSI_GAP_FREEZE_AUDIT ? "frozen_overfit_audit" : rec.spec.status
      rec.spec = {
        ...rec.spec,
        championScoreBps: newChampionScoreBps,
        championArtifactRef: artifactRef,
        status: nextLoopStatus,
        revision: rec.spec.revision + 1,
        updatedAtMs: nowMs
      }

      yield* rt.callAction(ownerCaller, scope, scopeId, "openagents.database.execute", {
        database: rec.databaseSlug,
        sql: "UPDATE rsi_experiments SET outcome_state = ?, confirm_delta_bps = ?, artifact_ref = ?, updated_at_ms = ? WHERE claim_id = ?",
        params: ["promoted", confirmDeltaBps, artifactRef, nowMs, claimId]
      })

      rt.saveLoopRecord(rec)
      yield* rt.emitEvent(rec.spec.loopId, "experiment_promoted")

      return {
        decision: "promote" as const,
        admitted: true,
        reason: promotionDecision.reason,
        loop: rec.spec,
        receipt: promotionReceipt,
        promotion_receipt: promotionReceipt,
        promotion_receipt_json: promotionReceiptJson,
        dse_verification: formatDseVerificationPayload(dseGate, expState),
        refinery: autoMergeMode
          ? {
              change_id: refineryChangeId,
              merge_commit_sha: mergeCommitSha,
              author_principal_id: rec.principals.proposerPrincipalId,
              reviewer_principal_id: rec.principals.refineryPrincipalId
            }
          : null
      }
    }

    const firstBadSeq = Math.max(
      0,
      Math.trunc(pickNumber(input, "first_bad_seq", "firstBadSeq") ?? 1)
    )
    const failureCode =
      parseFailureCode(input["failure_code"] ?? input["failureCode"]) ??
      expState.claim.failureCodeTargeted ??
      "F7_DEAD_END_THRASH"
    const reasonText =
      pickString(input, "reason", "rollback_reason", "rollbackReason") ??
      `Falsified (${promotionDecision.reason}) on ${expState.claim.hypothesisSummary}`

    yield* rt.callAction(ownerCaller, scope, scopeId, "openagents.database.execute", {
      database: rec.databaseSlug,
      sql: `INSERT OR REPLACE INTO rsi_dead_ends (
        dead_id, loop_id, signature, claim_id, lever, failure_code, first_bad_seq, reason_text, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        `dead_${claimId}`, rec.spec.loopId, expState.claim.deadEndSignature, claimId,
        expState.claim.lever, failureCode, firstBadSeq, reasonText, nowMs
      ]
    })

    yield* rt.callAction(ownerCaller, scope, scopeId, "openagents.database.execute", {
      database: rec.databaseSlug,
      sql: `INSERT INTO rsi_autopsies (
        autopsy_id, loop_id, claim_id, first_bad_seq, failure_code, summary, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [
        `aut_${randomBytes(6).toString("hex")}`, rec.spec.loopId, claimId, firstBadSeq,
        failureCode, reasonText, nowMs
      ]
    })

    yield* rt.callAction(ownerCaller, scope, scopeId, "openagents.database.execute", {
      database: rec.databaseSlug,
      sql: "UPDATE rsi_experiments SET outcome_state = ?, failure_code = ?, updated_at_ms = ? WHERE claim_id = ?",
      params: ["rolled_back", failureCode, nowMs, claimId]
    })

    const leaseRes = yield* rt.callAction(
      ownerCaller,
      scope,
      scopeId,
      "openagents.file.acquire_lease",
      { path: rec.files.lessonsPath, ttl_seconds: 120 }
    )
    const leaseId = String(leaseRes["lease_id"] ?? "")
    const currentLessons = yield* rt.callAction(
      ownerCaller,
      scope,
      scopeId,
      "openagents.file.read",
      { path: rec.files.lessonsPath }
    )
    const existingMd = String(currentLessons["text"] ?? "")
    const lessonBlock = [
      `## Lesson ${claimId} (${failureCode})`,
      `- **Hypothesis:** ${expState.claim.hypothesisSummary}`,
      `- **Lever:** \`${expState.claim.lever}\``,
      `- **Dead-End Signature:** \`${expState.claim.deadEndSignature}\``,
      `- **First Bad Seq (\`first_bad_seq\`):** ${firstBadSeq}`,
      `- **Gate Rejection:** \`${promotionDecision.reason}\``,
      `- **Distilled Takeaway:** ${reasonText}`,
      ""
    ].join("\n")
    const updatedMd = `${existingMd.trimEnd()}\n\n${lessonBlock}`

    yield* rt.callAction(ownerCaller, scope, scopeId, "openagents.file.write", {
      path: rec.files.lessonsPath,
      lease_id: leaseId,
      content_type: "text/markdown; charset=utf-8",
      text: updatedMd
    })
    yield* rt.callAction(ownerCaller, scope, scopeId, "openagents.file.release_lease", {
      path: rec.files.lessonsPath,
      lease_id: leaseId
    })

    rec.lessonsCount = countLessonsInMarkdown(updatedMd)
    recordRollbackPlateauStreak(rec, expState.claim.lever)
    rec.lastFailureCode = failureCode
    rec.activeExperimentId = null
    rec.activeRung = null
    expState.status = "rolled_back"
    expState.lastFailureCode = failureCode
    expState.updatedAtMs = nowMs
    rec.spec = { ...rec.spec, revision: rec.spec.revision + 1, updatedAtMs: nowMs }
    rt.saveLoopRecord(rec)
    yield* rt.emitEvent(rec.spec.loopId, "experiment_rolled_back")

    const nextRecommendation = resolveRecommendedLeverWithPlateau({
      rec,
      cutoff: cutoffState.decision,
      failureCode: rec.lastFailureCode
    })

    return {
      decision: "rollback" as const,
      reason: promotionDecision.reason,
      loop: rec.spec,
      dse_verification: formatDseVerificationPayload(dseGate, expState),
      next_recommended_lever: nextRecommendation.lever,
      plateau_escalation: formatPlateauEscalationPayload(nextRecommendation),
      dead_end: {
        claim_id: claimId,
        signature: expState.claim.deadEndSignature,
        first_bad_seq: firstBadSeq,
        failure_code: failureCode,
        reason: reasonText,
        lessons_path: rec.files.lessonsPath,
        lessons_count: rec.lessonsCount
      }
    }
  })

  return [
    {
      name: "openagents.rsi.synthesize_benchmark",
      version: 1,
      description:
        "Synthesize a stratified 3-split RSI benchmark (T1-T6), scrub secrets fail-closed, write Dev/Confirm/Vault splits under /workspace/rsi/<slug>/splits, and seal Confirm & Vault holdouts.",
      effect: "create",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["template"], {
        template: {
          type: "string",
          enum: [
            "T1_repo_performance", "T2_pr_replay_harbor", "T3_support_ops",
            "T4_company_operator", "T5_browser_workflow", "T6_custom_scorer"
          ]
        },
        slug: { type: "string" }
      }),
      invoke: ({ caller, input, scope, scopeId }) =>
        rt.handleSynthesizeBenchmark({ caller, input, scope, scopeId })
    },
    {
      name: "openagents.rsi.mine_benchmark",
      version: 1,
      description:
        "Cold-start mine a stratified 3-split RSI benchmark directly from git commit history (`source: 'git'`), ATIF-v1.8 friction sessions (`source: 'atif'`), or chronological support/Slack exports (`source: 'support'`), enforcing fail-closed secret scrubbing (`scanMemoryWriteForSecrets`), `ts < target_ts` temporal cutoffs, and sealed Confirm/Vault holdouts.",
      effect: "create",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["source"], {
        source: { type: "string", enum: ["git", "atif", "support"] },
        slug: { type: "string" },
        repo_dir: { type: "string" },
        repo_slug: { type: "string" },
        test_command: { type: "string" },
        atif_path: { type: "string" },
        export_path: { type: "string" },
        target_template: { type: "string", enum: ["T3_support_ops", "T4_company_operator"] }
      }),
      invoke: ({ caller, input, scope, scopeId }) =>
        rt.handleMineBenchmark({ caller, input, scope, scopeId })
    },
    {
      name: "openagents.rsi.create_loop",
      version: 1,
      description:
        "Provision an RSI loop (`rsi_<id>`), assign `rsi:<slug>` tags, mint 4 non-colluding principals with 403 holdout `forbid` policies, configure 4-tripwire USD cutoffs, and migrate the SQL experiment ledger.",
      effect: "create",
      idempotency: "idempotency_key",
      inputSchema: objSchema([], {
        benchmark_id: { type: "string" },
        slug: { type: "string" },
        title: { type: "string" },
        goal_statement: { type: "string" },
        monthly_cap_usd_micros: { type: "integer" },
        min_account_floor_usd_micros: { type: "integer" }
      }),
      invoke: ({ caller, input, scope, scopeId }) =>
        rt.createLoopInternal({ caller, input, scope, scopeId })
    },
    {
      name: "openagents.rsi.calibrate",
      version: 1,
      description:
        "Verify live 403 holdout boundaries (`openagents.policy.probe_boundaries`), execute Day-Zero Null/Oracle/CV calibration, debit USD-micros, and transition loop `calibrating -> ready`.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["loop_id"], { loop_id: { type: "string" }, calibration_trials: { type: "integer" } }),
      invoke: ({ caller, input, scope, scopeId }) =>
        rt.handleCalibrate({ caller, input, scope, scopeId })
    },
    {
      name: "openagents.rsi.start",
      version: 1,
      description: "Arm the RRULE shift schedule on SubstrateSchedulerDaemon for a calibrated RSI loop (CAS `expected_revision`).",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["loop_id"], { loop_id: { type: "string" }, rrule: { type: "string" }, expected_revision: { type: "integer" } }),
      invoke: ({ caller, input, scope, scopeId }) => rt.handleStart({ caller, input, scope, scopeId })
    },
    {
      name: "openagents.rsi.pause",
      version: 1,
      description: "Pause an active RSI loop's RRULE shift schedule (CAS `expected_revision`).",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["loop_id"], { loop_id: { type: "string" }, expected_revision: { type: "integer" } }),
      invoke: ({ caller, input, scope, scopeId }) => rt.handlePause({ caller, input, scope, scopeId })
    },
    {
      name: "openagents.rsi.resume",
      version: 1,
      description: "Resume a paused RSI loop or clear `paused_cutoff` once Cloud USD Credits are topped up above `minAccountFloorUsdMicros`.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["loop_id"], { loop_id: { type: "string" }, expected_revision: { type: "integer" } }),
      invoke: ({ caller, input, scope, scopeId }) => rt.handleResume({ caller, input, scope, scopeId })
    },
    {
      name: "openagents.rsi.status",
      version: 1,
      description: "Read complete `ChatInfoSidebar` RSI status: Baseline -> Champion trajectory, active rung, `$XX.XX` USD spend vs cap, soft/hard cutoff state, recommended lever, promotions, and lessons count.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["loop_id"], { loop_id: { type: "string" } }),
      invoke: ({ caller, input, scope, scopeId }) => rt.handleStatus({ caller, input, scope, scopeId })
    },
    {
      name: "openagents.rsi.claim_experiment",
      version: 1,
      description: "Evaluate USD cutoff tiers (`85%` conserve blocks `L-F_sovereign_lora`), enforce Law IV dead-end deduplication (`409 duplicate_dead_end_signature`), and claim a single-causal hypothesis (`exp_<id>`).",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["loop_id"], { loop_id: { type: "string" }, hypothesis_summary: { type: "string" }, hypothesis_signature: { type: "string" }, lever: { type: "string" } }),
      invoke: ({ caller, input, scope, scopeId }) => handleClaimExperiment({ caller, input, scope, scopeId })
    },
    {
      name: "openagents.rsi.evaluate_rung",
      version: 1,
      description: "Execute Rung `0`, `0.5`, `1` (SPRT early futility bailout), `2` (Dev ablation), `3` (Judge-only Confirm paired ABBA McNemar + cluster bootstrap CI with zero holdout leakage), or `4` (Vault generalization gap audit).",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["loop_id", "rung"], { loop_id: { type: "string" }, claim_id: { type: "string" }, rung: { type: "string" } }),
      invoke: ({ caller, input, scope, scopeId }) => handleEvaluateRung({ caller, input, scope, scopeId })
    },
    {
      name: "openagents.rsi.promote_or_rollback",
      version: 1,
      description: "Evaluate `#authority` `admitRsiPromotion`: either merge via Two-Hop Release Refinery (`reviewer != author`) and emit `RsiPromotionReceipt`, or roll back into `rsi_dead_ends` + lease-fenced `lessons.md`.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["loop_id"], { loop_id: { type: "string" }, claim_id: { type: "string" } }),
      invoke: ({ caller, input, scope, scopeId }) => handlePromoteOrRollback({ caller, input, scope, scopeId })
    },
    {
      name: "openagents.rsi.ledger",
      version: 1,
      description: "Paginated query over promoted Champions, rolled-back experiments, `first_bad_seq` autopsies, and falsified dead ends with statistical & USD-micro receipts.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["loop_id"], { loop_id: { type: "string" }, limit: { type: "integer" }, offset: { type: "integer" } }),
      invoke: ({ caller, input, scope, scopeId }) => rt.handleLedger({ caller, input, scope, scopeId })
    },
    {
      name: "openagents.rsi.bootstrap_dogfood",
      version: 1,
      description: "Idempotently bootstrap OpenAgents' 5 internal dogfood RSI loops (`rsi:agent-q-tbench`, `rsi:transcript-friction`, `rsi:behavioral-surgery`, `rsi:company-operators`, `rsi:ui-simplification`) with calibrated contracts and USD tag caps.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema([], { project_id: { type: "string" } }),
      invoke: ({ caller, input, scope, scopeId }) => rt.handleBootstrapDogfood({ caller, input, scope, scopeId })
    }
  ]
}
