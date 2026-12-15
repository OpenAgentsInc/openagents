/**
 * OpenAgents RSI Phase R4 — Cutoff Evaluation, Zero-Compute `wait` Top-Up Auto-Resume,
 * Shift Schedule Lifecycle (`start`, `pause`, `resume`), `status`, and SQL `ledger` (#14590).
 *
 * Strict Effect v4.2.0 (`0` `Date.now()`, `0` `console.*`, `0` `fs.*Sync`, `0` raw `fetch`,
 * `0` `*Unsafe`, `0` `new Promise`, `0` `setTimeout`/`setInterval`, `0` `JSON.parse`).
 */
import { Clock, Effect, Option } from "effect"
import {
  type ActionScopeKind,
  admitCasRevision
} from "@openagentsinc/shared/action-catalog.ts"
import {
  type CutoffDecisionKind,
  isHardCutoffDecision
} from "@openagentsinc/shared/autonomous-substrate.ts"
import {
  formatRsiUsdCredits,
  type RsiLoopSpec,
  type RsiLoopStatus
} from "@openagentsinc/shared/rsi-service.ts"
import {
  type ActionCallerContext,
  ActionInvokeError
} from "./ActionInvokeService.ts"
import { resolveRecommendedLeverWithPlateau } from "./rsiDseInvariants.ts"
import {
  assertLoopCallerAuthorized,
  DOGFOOD_RSI_LOOP_PRESETS,
  formatNetGainBps,
  pickBoolean,
  pickNumber,
  pickString,
  type StoredRsiLoopRecord
} from "./rsiLoopState.ts"

export interface RsiLifecycleActionInput {
  readonly caller: ActionCallerContext
  readonly input: Readonly<Record<string, unknown>>
  readonly scope: ActionScopeKind
  readonly scopeId: string
}

export interface RsiLifecycleDeps {
  readonly makeOwnerCaller: (ownerAccountId: string, origin?: string) => ActionCallerContext
  readonly callAction: (
    caller: ActionCallerContext,
    scope: ActionScopeKind,
    scopeId: string,
    action: string,
    input: Readonly<Record<string, unknown>>
  ) => Effect.Effect<Readonly<Record<string, unknown>>, ActionInvokeError>
  readonly requireLoopRecord: (
    scope: ActionScopeKind,
    scopeId: string,
    rawKey: string | undefined,
    caller?: ActionCallerContext | undefined
  ) => Effect.Effect<StoredRsiLoopRecord, ActionInvokeError>
  readonly findLoopRecord: (
    scope: ActionScopeKind,
    scopeId: string,
    idOrSlugOrTag: string
  ) => StoredRsiLoopRecord | undefined
  readonly saveLoopRecord: (rec: StoredRsiLoopRecord) => void
  readonly emitEvent: (
    loopId: string,
    kind: "loop_started" | "loop_paused" | "loop_resumed"
  ) => Effect.Effect<boolean>
  readonly resolveEffectiveAccountBalanceMicros: (
    scope: ActionScopeKind,
    scopeId: string,
    ownerAccountId: string,
    explicitBalanceMicros?: number | undefined
  ) => Effect.Effect<number>
  readonly handleSynthesizeBenchmark?: (
    params: RsiLifecycleActionInput
  ) => Effect.Effect<{ readonly benchmark_id: string } & Record<string, unknown>, ActionInvokeError>
  readonly createLoopInternal?: (
    params: RsiLifecycleActionInput
  ) => Effect.Effect<{ readonly loop: RsiLoopSpec } & Record<string, unknown>, ActionInvokeError>
  readonly handleCalibrate?: (
    params: RsiLifecycleActionInput
  ) => Effect.Effect<{ readonly loop: RsiLoopSpec } & Record<string, unknown>, ActionInvokeError>
}

const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {}

export const buildRsiLifecycleHandlers = (deps: RsiLifecycleDeps) => {
  const ensureTopupWaitWorkflowParked = Effect.fn(
    "RsiLoopService.ensureTopupWaitWorkflowParked"
  )(function* (rec: StoredRsiLoopRecord, origin: string) {
    const ownerCaller = deps.makeOwnerCaller(rec.spec.ownerAccountId, origin)
    if (!rec.topupWorkflowId) {
      const wfCreated = yield* deps.callAction(
        ownerCaller,
        rec.scope,
        rec.scopeId,
        "openagents.workflow.create",
        {
          name: `rsi_topup_watch_${rec.spec.slug}`,
          description: `Zero-compute wait workflow resuming ${rec.spec.loopId} on billing.credit_topped_up`
        }
      )
      const wfId = String(asRecord(wfCreated["workflow"])["workflow_id"] ?? "")
      if (wfId.length > 0) {
        yield* deps.callAction(ownerCaller, rec.scope, rec.scopeId, "openagents.workflow.publish", {
          workflow_id: wfId,
          activate: true,
          steps: [
            { id: "wait_credit_topup", kind: "wait", event_type: "billing.credit_topped_up" },
            {
              id: "auto_resume_rsi_loop",
              kind: "call.action",
              action: "openagents.rsi.resume",
              input: {
                loop_id: rec.spec.loopId,
                auto_resumed_by_billing: true,
                balance_usd_micros: "{{event.balance_usd_micros}}"
              }
            }
          ]
        })
        rec.topupWorkflowId = wfId
      }
    }

    if (rec.topupWorkflowId && !rec.waitingTopupRunId) {
      const invoked = yield* deps
        .callAction(ownerCaller, rec.scope, rec.scopeId, "openagents.workflow.invoke", {
          workflow_id: rec.topupWorkflowId,
          input: { loop_id: rec.spec.loopId }
        })
        .pipe(Effect.option)
      if (Option.isSome(invoked)) {
        const runId = asRecord(invoked.value["run"])["run_id"]
        if (typeof runId === "string") rec.waitingTopupRunId = runId
      }
    }
    deps.saveLoopRecord(rec)
  })

  const evaluateLoopCutoffLive = Effect.fn("RsiLoopService.evaluateLoopCutoffLive")(function* (
    rec: StoredRsiLoopRecord,
    origin: string,
    explicitBalanceMicros?: number | undefined
  ) {
    const ownerCaller = deps.makeOwnerCaller(rec.spec.ownerAccountId, origin)
    const balanceMicros = yield* deps.resolveEffectiveAccountBalanceMicros(
      rec.scope,
      rec.scopeId,
      rec.spec.ownerAccountId,
      explicitBalanceMicros
    )
    const evalRes = yield* deps.callAction(
      ownerCaller,
      rec.scope,
      rec.scopeId,
      "openagents.guard.evaluate_cutoff",
      { tag: rec.spec.budget.systemTag, balance_usd_micros: balanceMicros }
    )
    const rawDecision = (
      typeof evalRes["decision"] === "string" ? evalRes["decision"] : "ok"
    ) as CutoffDecisionKind
    const reserveFloorExhausted =
      rec.spec.budget.minAccountFloorUsdMicros > 0 &&
      balanceMicros <= rec.spec.budget.minAccountFloorUsdMicros
    const decision: CutoffDecisionKind = isHardCutoffDecision(rawDecision)
      ? rawDecision
      : reserveFloorExhausted
        ? "cutoff_balance_floor"
        : rawDecision

    const sumRes = yield* deps.callAction(
      ownerCaller,
      rec.scope,
      rec.scopeId,
      "openagents.billing.summarize_tag_usage",
      { tag: rec.spec.budget.systemTag, override_balance_usd_micros: balanceMicros }
    )
    const spendMicros =
      typeof sumRes["period_spend_usd_micros"] === "number"
        ? Math.max(rec.periodSpendUsdMicros, Math.trunc(sumRes["period_spend_usd_micros"]))
        : rec.periodSpendUsdMicros
    rec.periodSpendUsdMicros = spendMicros

    if (isHardCutoffDecision(decision)) {
      const nowMs = yield* Clock.currentTimeMillis
      if (decision === "cutoff_balance_floor" || decision === "cutoff_credit_event") {
        yield* deps.callAction(
          ownerCaller,
          rec.scope,
          rec.scopeId,
          "openagents.billing.sync_credit_balance",
          {
            prev_balance_usd_micros: balanceMicros,
            next_balance_usd_micros: balanceMicros,
            low_floor_usd_micros: rec.spec.budget.minAccountFloorUsdMicros
          }
        )
      }
      if (rec.scheduleId && !rec.schedulePaused) {
        const pausedRes = yield* deps
          .callAction(ownerCaller, rec.scope, rec.scopeId, "openagents.schedule.pause", {
            schedule_id: rec.scheduleId,
            expected_revision: rec.scheduleRevision
          })
          .pipe(Effect.option)
        if (Option.isSome(pausedRes)) {
          rec.schedulePaused = true
          if (typeof pausedRes.value["revision"] === "number") {
            rec.scheduleRevision = Math.trunc(pausedRes.value["revision"])
          }
        }
      }
      rec.spec = {
        ...rec.spec,
        status: "paused_cutoff",
        revision: rec.spec.revision + 1,
        updatedAtMs: nowMs
      }
      deps.saveLoopRecord(rec)
    }
    return { decision, balanceMicros, spendMicros }
  })

  const verifyOptionalLoopCas = (
    rec: StoredRsiLoopRecord,
    input: Readonly<Record<string, unknown>>
  ): Effect.Effect<void, ActionInvokeError> => {
    const expectedRev = pickNumber(input, "expected_revision", "expectedRevision")
    if (expectedRev === undefined) return Effect.void
    const cas = admitCasRevision(true, Math.trunc(expectedRev), rec.spec.revision)
    if (cas !== "ok") {
      return Effect.fail(
        new ActionInvokeError({
          status: 409,
          code: "cas_revision_conflict",
          message: `Loop revision mismatch (expected ${Math.trunc(expectedRev)}, current ${rec.spec.revision}).`,
          currentRevision: rec.spec.revision
        })
      )
    }
    return Effect.void
  }

  const handleStart = Effect.fn("RsiLoopService.start")(function* (
    params: RsiLifecycleActionInput
  ) {
    const { caller, input, scope, scopeId } = params
    const rec = yield* deps.requireLoopRecord(
      scope,
      scopeId,
      pickString(input, "loop_id", "loopId", "slug"),
      caller
    )
    yield* verifyOptionalLoopCas(rec, input)

    if (rec.spec.status === "draft" || rec.spec.status === "calibrating") {
      return yield* new ActionInvokeError({
        status: 409,
        code: "calibration_failed",
        message: `Loop '${rec.spec.loopId}' must complete openagents.rsi.calibrate before starting.`
      })
    }

    const cutoffState = yield* evaluateLoopCutoffLive(rec, caller.origin)
    if (isHardCutoffDecision(cutoffState.decision)) {
      yield* ensureTopupWaitWorkflowParked(rec, caller.origin)
      return yield* new ActionInvokeError({
        status: 429,
        code: "cutoff_tripped",
        reason: cutoffState.decision,
        message: `Cannot start RSI loop '${rec.spec.loopId}': USD cutoff '${cutoffState.decision}' is active.`
      })
    }

    const ownerCaller = deps.makeOwnerCaller(rec.spec.ownerAccountId, caller.origin)
    const rrule = pickString(input, "rrule") ?? "FREQ=MINUTELY;INTERVAL=15"
    const timezone = pickString(input, "timezone") ?? "UTC"

    if (!rec.scheduleId) {
      const schedRes = yield* deps.callAction(
        ownerCaller,
        scope,
        scopeId,
        "openagents.schedule.create",
        {
          name: `rsi-shift-${rec.spec.slug}`,
          rrule,
          timezone,
          payload: { loop_id: rec.spec.loopId, system_tag: rec.spec.budget.systemTag }
        }
      )
      const schedObj = asRecord(schedRes["schedule"])
      rec.scheduleId = String(schedObj["schedule_id"] ?? "")
      rec.scheduleRevision =
        typeof schedObj["revision"] === "number" ? Math.trunc(schedObj["revision"]) : 1
      rec.schedulePaused = false
      if (rec.scheduleId.length > 0) {
        yield* deps.callAction(ownerCaller, scope, scopeId, "openagents.tag.assign", {
          tag: rec.spec.budget.systemTag,
          targets: [{ resource_type: "schedule", resource_id: rec.scheduleId }]
        })
      }
    } else if (rec.schedulePaused) {
      const resumed = yield* deps.callAction(
        ownerCaller,
        scope,
        scopeId,
        "openagents.schedule.resume",
        { schedule_id: rec.scheduleId, expected_revision: rec.scheduleRevision }
      )
      rec.schedulePaused = false
      if (typeof resumed["revision"] === "number") {
        rec.scheduleRevision = Math.trunc(resumed["revision"])
      }
    }

    const nowMs = yield* Clock.currentTimeMillis
    const linkedConv = pickString(
      input,
      "conversation_id",
      "conversationId",
      "session_id",
      "sessionId"
    )
    if (linkedConv !== undefined) {
      rec.conversationId = linkedConv
    }
    const nextStatus: RsiLoopStatus =
      cutoffState.decision === "soft_tier_85_conserve" ? "conserving_85" : "active"
    rec.spec = {
      ...rec.spec,
      status: nextStatus,
      revision: rec.spec.revision + 1,
      updatedAtMs: nowMs
    }
    deps.saveLoopRecord(rec)
    yield* deps.emitEvent(rec.spec.loopId, "loop_started")

    return {
      loop: rec.spec,
      schedule_id: rec.scheduleId,
      schedule_paused: rec.schedulePaused,
      cutoff_decision: cutoffState.decision
    }
  })

  const handlePause = Effect.fn("RsiLoopService.pause")(function* (
    params: RsiLifecycleActionInput
  ) {
    const { caller, input, scope, scopeId } = params
    const rec = yield* deps.requireLoopRecord(
      scope,
      scopeId,
      pickString(input, "loop_id", "loopId", "slug"),
      caller
    )
    yield* verifyOptionalLoopCas(rec, input)

    const ownerCaller = deps.makeOwnerCaller(rec.spec.ownerAccountId, caller.origin)
    if (rec.scheduleId && !rec.schedulePaused) {
      const paused = yield* deps.callAction(
        ownerCaller,
        scope,
        scopeId,
        "openagents.schedule.pause",
        { schedule_id: rec.scheduleId, expected_revision: rec.scheduleRevision }
      )
      rec.schedulePaused = true
      if (typeof paused["revision"] === "number") {
        rec.scheduleRevision = Math.trunc(paused["revision"])
      }
    }

    const nowMs = yield* Clock.currentTimeMillis
    rec.spec = {
      ...rec.spec,
      status: "paused_user",
      revision: rec.spec.revision + 1,
      updatedAtMs: nowMs
    }
    deps.saveLoopRecord(rec)
    yield* deps.emitEvent(rec.spec.loopId, "loop_paused")

    return { loop: rec.spec, schedule_id: rec.scheduleId, schedule_paused: rec.schedulePaused }
  })

  const handleResume = Effect.fn("RsiLoopService.resume")(function* (
    params: RsiLifecycleActionInput
  ) {
    const { caller, input, scope, scopeId } = params
    const rec = yield* deps.requireLoopRecord(
      scope,
      scopeId,
      pickString(input, "loop_id", "loopId", "slug"),
      caller
    )
    const autoResumedByBilling = pickBoolean(input, "auto_resumed_by_billing") === true
    if (!autoResumedByBilling) yield* verifyOptionalLoopCas(rec, input)

    const rawBal = input["balance_usd_micros"]
    const parsedExplicitBalance =
      typeof rawBal === "number" && Number.isFinite(rawBal)
        ? Math.trunc(rawBal)
        : typeof rawBal === "string" &&
            rawBal.trim().length > 0 &&
            Number.isFinite(Number(rawBal))
          ? Math.trunc(Number(rawBal))
          : undefined

    const ownerCaller = deps.makeOwnerCaller(rec.spec.ownerAccountId, caller.origin)
    const liveBalanceMicros = yield* deps.resolveEffectiveAccountBalanceMicros(
      scope,
      scopeId,
      rec.spec.ownerAccountId,
      parsedExplicitBalance
    )

    const belowOrAtFloor =
      rec.spec.budget.minAccountFloorUsdMicros > 0
        ? liveBalanceMicros <= rec.spec.budget.minAccountFloorUsdMicros
        : liveBalanceMicros < 0

    if (autoResumedByBilling) {
      rec.waitingTopupRunId = null
      if (rec.spec.status !== "paused_cutoff") {
        deps.saveLoopRecord(rec)
        return { loop: rec.spec, resumed: false, reason: "not_paused_by_cutoff" }
      }
      if (belowOrAtFloor) {
        deps.saveLoopRecord(rec)
        return { loop: rec.spec, resumed: false, reason: "balance_still_below_floor" }
      }
    }

    if (
      !belowOrAtFloor &&
      rec.periodSpendUsdMicros < rec.spec.budget.monthlyCapUsdMicros
    ) {
      yield* deps.callAction(ownerCaller, scope, scopeId, "openagents.guard.configure_cutoff", {
        tag: rec.spec.budget.systemTag,
        tag_monthly_cap_usd_micros: rec.spec.budget.monthlyCapUsdMicros,
        min_balance_floor_usd_micros: rec.spec.budget.minAccountFloorUsdMicros,
        max_consecutive_failures: rec.spec.budget.maxConsecutiveFailures,
        reset: true
      })
    }

    const cutoffState = yield* evaluateLoopCutoffLive(rec, caller.origin, liveBalanceMicros)
    if (isHardCutoffDecision(cutoffState.decision)) {
      if (autoResumedByBilling) {
        yield* ensureTopupWaitWorkflowParked(rec, caller.origin)
        deps.saveLoopRecord(rec)
        return { loop: rec.spec, resumed: false, cutoff_decision: cutoffState.decision }
      }
      yield* ensureTopupWaitWorkflowParked(rec, caller.origin)
      return yield* new ActionInvokeError({
        status: 429,
        code: "cutoff_tripped",
        reason: cutoffState.decision,
        message: `Cannot resume RSI loop '${rec.spec.loopId}': USD cutoff '${cutoffState.decision}' remains active.`
      })
    }

    if (rec.scheduleId && rec.schedulePaused) {
      const resumed = yield* deps.callAction(
        ownerCaller,
        scope,
        scopeId,
        "openagents.schedule.resume",
        { schedule_id: rec.scheduleId, expected_revision: rec.scheduleRevision }
      )
      rec.schedulePaused = false
      if (typeof resumed["revision"] === "number") {
        rec.scheduleRevision = Math.trunc(resumed["revision"])
      }
    }

    const nowMs = yield* Clock.currentTimeMillis
    const linkedConv = pickString(
      input,
      "conversation_id",
      "conversationId",
      "session_id",
      "sessionId"
    )
    if (linkedConv !== undefined) {
      rec.conversationId = linkedConv
    }
    const nextStatus: RsiLoopStatus =
      cutoffState.decision === "soft_tier_85_conserve" ? "conserving_85" : "active"
    rec.spec = {
      ...rec.spec,
      status: nextStatus,
      revision: rec.spec.revision + 1,
      updatedAtMs: nowMs
    }
    deps.saveLoopRecord(rec)
    yield* ensureTopupWaitWorkflowParked(rec, caller.origin)
    yield* deps.emitEvent(rec.spec.loopId, "loop_resumed")

    return {
      loop: rec.spec,
      resumed: true,
      schedule_id: rec.scheduleId,
      schedule_paused: rec.schedulePaused,
      cutoff_decision: cutoffState.decision
    }
  })

  const handleStatus = Effect.fn("RsiLoopService.status")(function* (
    params: RsiLifecycleActionInput
  ) {
    const { caller, input, scope, scopeId } = params
    const rec = yield* deps.requireLoopRecord(
      scope,
      scopeId,
      pickString(input, "loop_id", "loopId", "slug", "system_tag", "systemTag"),
      caller
    )
    const ownerCaller = deps.makeOwnerCaller(rec.spec.ownerAccountId, caller.origin)
    const explicitBalance = pickNumber(input, "balance_usd_micros", "balanceUsdMicros")
    const balanceMicros = yield* deps.resolveEffectiveAccountBalanceMicros(
      scope,
      scopeId,
      rec.spec.ownerAccountId,
      explicitBalance
    )

    const cutoffEval = yield* deps.callAction(
      ownerCaller,
      scope,
      scopeId,
      "openagents.guard.evaluate_cutoff",
      { tag: rec.spec.budget.systemTag, balance_usd_micros: balanceMicros }
    )
    const rawCutoffDecision = (
      typeof cutoffEval["decision"] === "string" ? cutoffEval["decision"] : "ok"
    ) as CutoffDecisionKind
    const reserveExhausted =
      rec.spec.budget.minAccountFloorUsdMicros > 0 &&
      balanceMicros <= rec.spec.budget.minAccountFloorUsdMicros
    const cutoffDecision: CutoffDecisionKind = isHardCutoffDecision(rawCutoffDecision)
      ? rawCutoffDecision
      : reserveExhausted
        ? "cutoff_balance_floor"
        : rawCutoffDecision

    const sumRes = yield* deps.callAction(
      ownerCaller,
      scope,
      scopeId,
      "openagents.billing.summarize_tag_usage",
      { tag: rec.spec.budget.systemTag, override_balance_usd_micros: balanceMicros }
    )
    const spendMicros =
      typeof sumRes["period_spend_usd_micros"] === "number"
        ? Math.max(rec.periodSpendUsdMicros, Math.trunc(sumRes["period_spend_usd_micros"]))
        : rec.periodSpendUsdMicros
    rec.periodSpendUsdMicros = spendMicros

    const leverRecommendation = resolveRecommendedLeverWithPlateau({
      rec,
      cutoff: cutoffDecision,
      failureCode: rec.lastFailureCode
    })
    const nextRecommendedLever = leverRecommendation.lever

    const activeExperiment =
      rec.activeExperimentId !== null
        ? (rec.experiments[rec.activeExperimentId]?.claim ?? null)
        : null
    const recentPromotions = [...rec.promotions]
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
      .slice(0, 10)

    const activeShift =
      activeExperiment !== null && rec.activeRung !== null
        ? {
            rung: rec.activeRung,
            experiment_id: activeExperiment.claimId,
            lever: activeExperiment.lever,
            summary: activeExperiment.hypothesisSummary
          }
        : null

    return {
      loop: rec.spec,
      baseline_score_bps: rec.spec.baselineScoreBps,
      champion_score_bps: rec.spec.championScoreBps,
      net_gain_bps: formatNetGainBps(
        rec.spec.benchmark.direction,
        rec.spec.baselineScoreBps,
        rec.spec.championScoreBps
      ),
      promotions_count: rec.totalPromotions,
      experiments_count: rec.totalExperiments,
      total_runs_count: rec.totalExperiments,
      active_experiment: activeExperiment,
      active_rung: rec.activeRung,
      active_shift: activeShift,
      tag_period_spend_micros: spendMicros,
      monthly_cap_usd_micros: rec.spec.budget.monthlyCapUsdMicros,
      generalization_gap_bps: rec.generalizationGapBps,
      high_gap_streak: rec.highGapStreak,
      usd_spend: {
        currency: "USD",
        period_spend_usd_micros: spendMicros,
        period_spend_usd: formatRsiUsdCredits(spendMicros),
        monthly_cap_usd_micros: rec.spec.budget.monthlyCapUsdMicros,
        monthly_cap_usd: formatRsiUsdCredits(rec.spec.budget.monthlyCapUsdMicros),
        min_account_floor_usd_micros: rec.spec.budget.minAccountFloorUsdMicros,
        min_account_floor_usd: formatRsiUsdCredits(rec.spec.budget.minAccountFloorUsdMicros),
        account_balance_usd_micros: balanceMicros,
        account_balance_usd: formatRsiUsdCredits(balanceMicros),
        cutoff_decision: cutoffDecision
      },
      next_recommended_lever: nextRecommendedLever,
      plateau_escalation: {
        last_lever: leverRecommendation.lastLever,
        text_policy_plateau_streak: leverRecommendation.textPolicyPlateauStreak,
        lever_plateau_streak: leverRecommendation.leverPlateauStreak,
        plateau_escalation_limit: leverRecommendation.plateauEscalationLimit,
        escalated: leverRecommendation.escalated,
        escalated_from_lever: leverRecommendation.escalatedFromLever
      },
      recent_promotions: recentPromotions,
      lessons_count: rec.lessonsCount
    }
  })

  const handleLedger = Effect.fn("RsiLoopService.ledger")(function* (
    params: RsiLifecycleActionInput
  ) {
    const { caller, input, scope, scopeId } = params
    const rec = yield* deps.requireLoopRecord(
      scope,
      scopeId,
      pickString(input, "loop_id", "loopId", "slug"),
      caller
    )
    const limit = Math.max(1, Math.min(200, Math.trunc(pickNumber(input, "limit") ?? 50)))
    const offset = Math.max(0, Math.trunc(pickNumber(input, "offset") ?? 0))
    const ownerCaller = deps.makeOwnerCaller(rec.spec.ownerAccountId, caller.origin)

    const expQuery = yield* deps.callAction(
      ownerCaller,
      scope,
      scopeId,
      "openagents.database.query",
      {
        database: rec.databaseSlug,
        sql: "SELECT * FROM rsi_experiments WHERE loop_id = ? ORDER BY updated_at_ms DESC, claimed_at_ms DESC LIMIT ? OFFSET ?",
        params: [rec.spec.loopId, limit, offset]
      }
    )
    const deadQuery = yield* deps.callAction(
      ownerCaller,
      scope,
      scopeId,
      "openagents.database.query",
      {
        database: rec.databaseSlug,
        sql: "SELECT * FROM rsi_dead_ends WHERE loop_id = ? ORDER BY created_at_ms DESC LIMIT ? OFFSET ?",
        params: [rec.spec.loopId, limit, offset]
      }
    )
    const autQuery = yield* deps.callAction(
      ownerCaller,
      scope,
      scopeId,
      "openagents.database.query",
      {
        database: rec.databaseSlug,
        sql: "SELECT * FROM rsi_autopsies WHERE loop_id = ? ORDER BY created_at_ms DESC LIMIT ? OFFSET ?",
        params: [rec.spec.loopId, limit, offset]
      }
    )

    const experiments = (Array.isArray(expQuery["rows"]) ? expQuery["rows"] : []).map((raw) => {
      const row = asRecord(raw)
      const spent =
        typeof row["spent_usd_micros"] === "number" ? Math.trunc(row["spent_usd_micros"]) : 0
      return { ...row, spent_usd: formatRsiUsdCredits(spent) }
    })
    const deadEnds = Array.isArray(deadQuery["rows"]) ? deadQuery["rows"] : []
    const autopsies = Array.isArray(autQuery["rows"]) ? autQuery["rows"] : []
    const promotions = [...rec.promotions]
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
      .slice(offset, offset + limit)

    return {
      loop_id: rec.spec.loopId,
      system_tag: rec.spec.budget.systemTag,
      currency: "USD",
      experiments,
      promotions,
      dead_ends: deadEnds,
      autopsies,
      pagination: {
        limit,
        offset,
        total_experiments: rec.totalExperiments,
        total_promotions: rec.totalPromotions,
        total_dead_ends: deadEnds.length
      }
    }
  })

  const handleBootstrapDogfood = Effect.fn("RsiLoopService.bootstrapDogfood")(function* (
    params: RsiLifecycleActionInput
  ) {
    const { caller, input, scope, scopeId } = params
    if (!deps.handleSynthesizeBenchmark || !deps.createLoopInternal || !deps.handleCalibrate) {
      return yield* new ActionInvokeError({
        status: 500,
        code: "request_failed",
        message: "Dogfood bootstrap handlers are not attached."
      })
    }
    const projectId =
      pickString(input, "project_id", "projectId") ??
      (scope === "project" ? scopeId : "prj_openagents_dogfood")

    const results: Array<{
      readonly loop_id: string
      readonly slug: string
      readonly system_tag: string
      readonly status: RsiLoopStatus
      readonly already_bootstrapped: boolean
      readonly monthly_cap_usd: string
      readonly baseline_score_bps: number | null
      readonly champion_score_bps: number | null
    }> = []

    for (const preset of DOGFOOD_RSI_LOOP_PRESETS) {
      const existing = deps.findLoopRecord(scope, scopeId, preset.slug)
      if (existing) {
        yield* assertLoopCallerAuthorized(existing, caller)
        results.push({
          loop_id: existing.spec.loopId,
          slug: existing.spec.slug,
          system_tag: existing.spec.budget.systemTag,
          status: existing.spec.status,
          already_bootstrapped: true,
          monthly_cap_usd: formatRsiUsdCredits(existing.spec.budget.monthlyCapUsdMicros),
          baseline_score_bps: existing.spec.baselineScoreBps,
          champion_score_bps: existing.spec.championScoreBps
        })
        continue
      }

      const synthRes = yield* deps.handleSynthesizeBenchmark({
        caller,
        scope,
        scopeId,
        input: {
          template: "T1_repo_performance",
          slug: preset.slug,
          repo_slug: preset.repoSlug,
          golden_test_cmd: preset.goldenTestCmd,
          bench_cmd: preset.benchCmd,
          direction: preset.direction,
          unit_label: preset.unitLabel,
          workload_count: 20
        }
      })

      const created = yield* deps.createLoopInternal({
        caller,
        scope,
        scopeId,
        input: {
          slug: preset.slug,
          project_id: projectId,
          title: preset.title,
          goal_statement: preset.goalStatement,
          target_kind: preset.targetKind,
          allowed_levers: preset.allowedLevers,
          promotion_mode: preset.promotionMode,
          benchmark_id: synthRes.benchmark_id,
          monthly_cap_usd_micros: preset.monthlyCapUsdMicros,
          min_account_floor_usd_micros: preset.minAccountFloorUsdMicros,
          max_experiment_usd_micros: preset.maxExperimentUsdMicros
        }
      })

      const calibrated = yield* deps.handleCalibrate({
        caller,
        scope,
        scopeId,
        input: {
          loop_id: created.loop.loopId,
          calibration_usd_micros: 0,
          probe_simulation: {
            null_passed: false,
            broken_golden_caught: true,
            trial_scores_bps: [
              preset.baselineScoreBps,
              preset.baselineScoreBps,
              preset.baselineScoreBps
            ],
            trial_cost_usd_micros: 0
          }
        }
      })

      results.push({
        loop_id: calibrated.loop.loopId,
        slug: calibrated.loop.slug,
        system_tag: calibrated.loop.budget.systemTag,
        status: calibrated.loop.status,
        already_bootstrapped: false,
        monthly_cap_usd: formatRsiUsdCredits(calibrated.loop.budget.monthlyCapUsdMicros),
        baseline_score_bps: calibrated.loop.baselineScoreBps,
        champion_score_bps: calibrated.loop.championScoreBps
      })
    }

    return { currency: "USD", count: results.length, loops: results }
  })

  return {
    ensureTopupWaitWorkflowParked,
    evaluateLoopCutoffLive,
    handleStart,
    handlePause,
    handleResume,
    handleStatus,
    handleLedger,
    handleBootstrapDogfood
  }
}
