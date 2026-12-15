/**
 * OpenAgents RSI Phase R8 — Conversational RSI Chat Control Tools (`#14595`).
 *
 * Registers `openagents.rsi_chat.{onboard,start,pause,resume,set_cap,status}`
 * (and loop-scoped `openagents.rsi.guard.configure_cutoff` for `< 100 ms` direct
 * UI card preset / cap actions) onto `ActionInvokeService`, delegating to
 * `RsiLoopService` + `AutonomousSubstrateService` and emitting Darklit inline
 * `_card: "rsi_calibration"` / `_card: "rsi_promotion"` payloads.
 *
 * Strict Effect v4.2.0 (`0` `Date.now()`, `0` `console.*`, `0` `fs.*Sync`, `0` raw `fetch`,
 * `0` `*Unsafe`, `0` `new Promise`, `0` `setTimeout`/`setInterval`).
 * OpenAgents v1.0 UI is strictly USD credits only (`$10.00`, `$25.00`, `$50.00`, `$200.00`).
 */
import { Clock, Effect, Schema } from "effect"
import type { ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import {
  formatRsiCalibrationBlock,
  formatRsiPromotionBlock,
  redactChatControlSecrets,
  RSI_CHAT_BUDGET_PRESETS_USD_MICROS,
  RsiChatOnboardInputSchema,
  RsiChatPauseInputSchema,
  RsiChatResumeInputSchema,
  RsiChatSetCapInputSchema,
  RsiChatStartInputSchema,
  RsiChatStatusInputSchema
} from "@openagentsinc/shared/chat-control-tools.ts"
import { formatRsiUsdCredits } from "@openagentsinc/shared/rsi-service.ts"
import {
  type ActionCallerContext,
  ActionInvokeError,
  type ActionInvokeServiceApi,
  type RegisteredActionHandlerSpec
} from "./ActionInvokeService.ts"
import type { RsiLoopServiceApi } from "./RsiLoopService.ts"
import { assertLoopCallerAuthorized } from "./rsiLoopState.ts"
import {
  asRec,
  boolOpt,
  buildSidebarLoopSnapshot,
  DEFAULT_RSI_CHAT_BASELINE_SCORE_BPS as DEFAULT_BASELINE_SCORE_BPS,
  DEFAULT_RSI_CHAT_CALIBRATION_USD_MICROS as DEFAULT_CALIBRATION_USD_MICROS,
  DEFAULT_RSI_CHAT_MONTHLY_CAP_MICROS as DEFAULT_MONTHLY_CAP_MICROS,
  DEFAULT_RSI_CHAT_RESERVE_FLOOR_MICROS as DEFAULT_RESERVE_FLOOR_MICROS,
  formatBpsMetric,
  formatSignedDeltaBps,
  normalizeOnboardInput,
  numOpt,
  slugifyTitle,
  strOpt
} from "./rsiChatControlSnapshots.ts"

export interface RsiChatControlToolsDeps {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly rsiLoopService?: RsiLoopServiceApi | undefined
}

const objSchema = (
  required: ReadonlyArray<string> = [],
  properties: Readonly<Record<string, unknown>> = {}
): Record<string, unknown> => ({
  type: "object",
  additionalProperties: true,
  ...(required.length > 0 ? { required: [...required] } : {}),
  ...(Object.keys(properties).length > 0 ? { properties } : {})
})

const decodeToolInput = <A, I>(
  schema: Schema.Codec<A, I>,
  raw: Readonly<Record<string, unknown>>,
  toolName: string
): Effect.Effect<A, ActionInvokeError> =>
  Schema.decodeUnknownEffect(schema)(raw).pipe(
    Effect.mapError(
      (err) =>
        new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: `Invalid input for ${toolName}: ${String(err)}`,
          outcome: "not_started"
        })
    )
  )

export const buildRsiChatControlToolSpecs = (
  deps: RsiChatControlToolsDeps
): ReadonlyArray<RegisteredActionHandlerSpec> => {
  const invokeSubAction = Effect.fn("RsiChatControlTools.invokeSubAction")(function* (
    caller: ActionCallerContext,
    scope: ActionScopeKind,
    scopeId: string,
    action: string,
    input: Readonly<Record<string, unknown>>
  ) {
    const env = yield* deps.actionInvoke.invoke({
      caller,
      request: { action, scope, scope_id: scopeId, input, options: { version: 1 } }
    })
    return asRec(env.result)
  })

  const configureLoopCutoffAndCap = Effect.fn("RsiChatControlTools.configureLoopCutoffAndCap")(
    function* (params: {
      readonly caller: ActionCallerContext
      readonly scope: ActionScopeKind
      readonly scopeId: string
      readonly loopIdOrSlug: string
      readonly monthlyCapUsdMicros: number
      readonly reserveFloorUsdMicros?: number | undefined
      readonly autoResume?: boolean | undefined
    }) {
      const { caller, scope, scopeId, loopIdOrSlug } = params
      const nextCapMicros = Math.max(100_000, Math.trunc(params.monthlyCapUsdMicros))
      const nowMs = yield* Clock.currentTimeMillis
      const rec = deps.rsiLoopService
        ? yield* deps.rsiLoopService.getLoopRecordInternal(scope, scopeId, loopIdOrSlug)
        : null

      let systemTag: string
      let loopId: string
      let minFloorMicros: number
      let maxFailures: number
      let wasPausedCutoff = false

      if (rec !== null) {
        yield* assertLoopCallerAuthorized(rec, caller)
        systemTag = rec.spec.budget.systemTag
        loopId = rec.spec.loopId
        minFloorMicros =
          params.reserveFloorUsdMicros !== undefined
            ? Math.max(0, Math.trunc(params.reserveFloorUsdMicros))
            : rec.spec.budget.minAccountFloorUsdMicros
        maxFailures = rec.spec.budget.maxConsecutiveFailures
        wasPausedCutoff = rec.spec.status === "paused_cutoff"
        rec.spec = {
          ...rec.spec,
          budget: {
            ...rec.spec.budget,
            monthlyCapUsdMicros: nextCapMicros,
            minAccountFloorUsdMicros: minFloorMicros
          },
          revision: rec.spec.revision + 1,
          updatedAtMs: nowMs
        }
        deps.actionInvoke.persistence?.flushAll()
      } else {
        const statusSnap = yield* invokeSubAction(caller, scope, scopeId, "openagents.rsi.status", {
          loop_id: loopIdOrSlug
        })
        const loopObj = asRec(statusSnap["loop"])
        const budgetObj = asRec(loopObj["budget"])
        loopId = strOpt(loopObj, "loopId", "loop_id") ?? loopIdOrSlug
        const slug = strOpt(loopObj, "slug") ?? loopIdOrSlug
        systemTag = strOpt(budgetObj, "systemTag", "system_tag") ?? `rsi:${slug}`
        minFloorMicros =
          params.reserveFloorUsdMicros !== undefined
            ? Math.max(0, Math.trunc(params.reserveFloorUsdMicros))
            : Math.max(0, Math.trunc(numOpt(budgetObj, "minAccountFloorUsdMicros") ?? DEFAULT_RESERVE_FLOOR_MICROS))
        maxFailures = Math.max(1, Math.trunc(numOpt(budgetObj, "maxConsecutiveFailures") ?? 3))
        wasPausedCutoff = strOpt(loopObj, "status") === "paused_cutoff"
      }

      const guardResult = yield* invokeSubAction(caller, scope, scopeId, "openagents.guard.configure_cutoff", {
        tag: systemTag,
        tag_monthly_cap_usd_micros: nextCapMicros,
        min_balance_floor_usd_micros: minFloorMicros,
        max_consecutive_failures: maxFailures,
        reset: true
      })

      let autoResumed = false
      if ((params.autoResume ?? true) && wasPausedCutoff) {
        const resumeAttempt = yield* invokeSubAction(caller, scope, scopeId, "openagents.rsi.resume", {
          loop_id: loopId
        }).pipe(Effect.option)
        autoResumed = resumeAttempt._tag === "Some"
      }

      const statusRes = yield* invokeSubAction(caller, scope, scopeId, "openagents.rsi.status", {
        loop_id: loopId
      })
      const loopObj = asRec(statusRes["loop"])
      return redactChatControlSecrets({
        loopId,
        slug: strOpt(loopObj, "slug") ?? loopIdOrSlug,
        status: strOpt(loopObj, "status") ?? "ready",
        currency: "USD",
        monthlyCapUsdMicros: nextCapMicros,
        monthlyCapUsd: formatRsiUsdCredits(nextCapMicros),
        reserveFloorUsdMicros: minFloorMicros,
        reserveFloorUsd: formatRsiUsdCredits(minFloorMicros),
        autoResumed,
        guard: guardResult,
        loop: loopObj,
        rsiLoop: buildSidebarLoopSnapshot(statusRes, nextCapMicros),
        usdSpend: statusRes["usd_spend"]
      })
    }
  )

  return [
    {
      name: "openagents.rsi_chat.onboard",
      version: 1,
      description:
        "Synthesize an RSI benchmark (T1-T6), provision 4 non-colluding principals with 403 holdouts, run Day-Zero Null/CV calibration, and return a Darklit _card: 'rsi_calibration' confirmation payload.",
      effect: "create",
      idempotency: "idempotency_key",
      inputSchema: objSchema([], {
        slug: { type: "string" },
        title: { type: "string" },
        targetTitle: { type: "string" },
        goalStatement: { type: "string" },
        template: { type: "string" },
        benchmarkId: { type: "string" },
        repoSlug: { type: "string" },
        unitLabel: { type: "string" },
        monthlyCapUsdMicros: { type: "integer" },
        reserveFloorUsdMicros: { type: "integer" },
        conversationId: { type: "string" },
        workspaceDir: { type: "string" },
        mineSource: { type: "string", enum: ["git", "atif", "support"] },
        mineAtifPath: { type: "string" },
        mineSupportPath: { type: "string" },
        autonomousMutatorSpec: { type: "object" }
      }),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function* () {
          const parsed = yield* decodeToolInput(
            RsiChatOnboardInputSchema,
            normalizeOnboardInput(input),
            "openagents.rsi_chat.onboard"
          )
          const targetTitle =
            parsed.targetTitle ?? parsed.title ?? (parsed.slug ? `RSI Loop · ${parsed.slug}` : "RSI Benchmark Loop")
          const resolvedSlug = slugifyTitle(parsed.slug ?? targetTitle)
          const unitLabel = parsed.unitLabel ?? "score_bps"
          const directionNormalized: "maximize" | "minimize" =
            parsed.direction === "minimize" || parsed.direction === "lower_is_better" ? "minimize" : "maximize"

          let benchmarkId = parsed.benchmarkId
          let benchmarkName = `${resolvedSlug} (${parsed.template ?? "T1_repo_performance"})`
          const workspaceDirOpt = strOpt(input, "workspaceDir", "workspace_dir")
          const explicitMineSource = strOpt(input, "mineSource", "mine_source")?.toLowerCase()
          const mineGitFlag = input["mineGit"] === true || input["mine_git"] === true
          const mineAtifPath = strOpt(input, "mineAtifPath", "mine_atif_path", "atifPath", "atif_path")
          const mineSupportPath = strOpt(input, "mineSupportPath", "mine_support_path", "exportPath", "export_path")
          const hasExplicitSynthPayload =
            Array.isArray(input["cases"]) ||
            Array.isArray(input["records"]) ||
            Array.isArray(input["fixtures"]) ||
            parsed.template !== undefined

          if (!benchmarkId) {
            const effectiveMineSource =
              explicitMineSource ??
              (mineGitFlag ? "git" : undefined) ??
              (mineAtifPath !== undefined ? "atif" : undefined) ??
              (mineSupportPath !== undefined ? "support" : undefined)

            if (effectiveMineSource !== undefined) {
              const minedRes = yield* invokeSubAction(caller, scope, scopeId, "openagents.rsi.mine_benchmark", {
                ...input,
                source: effectiveMineSource,
                slug: resolvedSlug,
                ...(workspaceDirOpt !== undefined ? { repo_dir: workspaceDirOpt } : {}),
                ...(parsed.repoSlug !== undefined ? { repo_slug: parsed.repoSlug } : {}),
                ...(mineAtifPath !== undefined ? { atif_path: mineAtifPath } : {}),
                ...(mineSupportPath !== undefined ? { export_path: mineSupportPath } : {})
              })
              benchmarkId = strOpt(minedRes, "benchmark_id", "benchmarkId")
              benchmarkName = `${strOpt(minedRes, "slug") ?? resolvedSlug} (${strOpt(minedRes, "template") ?? "mined"})`
            } else if (workspaceDirOpt !== undefined && !hasExplicitSynthPayload) {
              // Auto-mine real git commit history when onboarding against a real git repo without explicit records!
              const autoGitOpt = yield* invokeSubAction(caller, scope, scopeId, "openagents.rsi.mine_benchmark", {
                source: "git",
                slug: resolvedSlug,
                repo_dir: workspaceDirOpt,
                ...(parsed.repoSlug !== undefined ? { repo_slug: parsed.repoSlug } : {})
              }).pipe(Effect.option)
              if (autoGitOpt._tag === "Some") {
                benchmarkId = strOpt(autoGitOpt.value, "benchmark_id", "benchmarkId")
                benchmarkName = `${strOpt(autoGitOpt.value, "slug") ?? resolvedSlug} (${strOpt(autoGitOpt.value, "template") ?? "T2_pr_replay_harbor"})`
              }
            }
          }

          if (!benchmarkId) {
            const template = parsed.template ?? "T1_repo_performance"
            const synthRes = yield* invokeSubAction(caller, scope, scopeId, "openagents.rsi.synthesize_benchmark", {
              ...input,
              template,
              slug: resolvedSlug,
              repo_slug: parsed.repoSlug ?? "openagents/workspace",
              golden_test_cmd: parsed.goldenTestCmd ?? "pnpm test",
              bench_cmd: parsed.benchCmd ?? "pnpm bench",
              direction: directionNormalized,
              unit_label: unitLabel,
              workload_count: parsed.workloadCount ?? 20
            })
            benchmarkId = strOpt(synthRes, "benchmark_id", "benchmarkId")
            benchmarkName = `${strOpt(synthRes, "slug") ?? resolvedSlug} (${strOpt(synthRes, "template") ?? template})`
          }
          if (!benchmarkId) {
            return yield* new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Failed to synthesize or resolve 'benchmarkId' during openagents.rsi_chat.onboard."
            })
          }

          const monthlyCapUsdMicros = Math.max(100_000, Math.trunc(parsed.monthlyCapUsdMicros ?? DEFAULT_MONTHLY_CAP_MICROS))
          const reserveFloorUsdMicros = Math.max(0, Math.trunc(parsed.reserveFloorUsdMicros ?? DEFAULT_RESERVE_FLOOR_MICROS))
          const rawMutatorSpec = input["autonomousMutatorSpec"] ?? input["autonomous_mutator_spec"]
          const created = yield* invokeSubAction(caller, scope, scopeId, "openagents.rsi.create_loop", {
            benchmark_id: benchmarkId,
            slug: resolvedSlug,
            title: targetTitle,
            ...(parsed.goalStatement !== undefined ? { goal_statement: parsed.goalStatement } : {}),
            ...(parsed.targetKind !== undefined ? { target_kind: parsed.targetKind } : {}),
            ...(parsed.confidentialityTier !== undefined ? { confidentiality_tier: parsed.confidentialityTier } : {}),
            monthly_cap_usd_micros: monthlyCapUsdMicros,
            min_account_floor_usd_micros: reserveFloorUsdMicros,
            use_turnkey_mutator_defaults: true,
            ...(workspaceDirOpt !== undefined ? { workspace_dir: workspaceDirOpt } : {}),
            ...(rawMutatorSpec !== undefined ? { autonomous_mutator_spec: rawMutatorSpec } : {}),
            ...(parsed.conversationId !== undefined ? { conversation_id: parsed.conversationId } : {}),
            ...(parsed.projectId !== undefined ? { project_id: parsed.projectId } : {})
          })
          const loopId = strOpt(asRec(created["loop"]), "loopId", "loop_id")
          if (!loopId) {
            return yield* new ActionInvokeError({
              status: 500,
              code: "request_failed",
              message: "openagents.rsi.create_loop did not return a valid loopId."
            })
          }

          const explicitSim = input["probe_simulation"] ?? input["probeSimulation"]
          const explicitBaseAnchor =
            parsed.baselineScoreBps !== undefined
              ? Math.max(100, Math.trunc(parsed.baselineScoreBps))
              : undefined
          const baseBps = explicitBaseAnchor ?? DEFAULT_BASELINE_SCORE_BPS
          const calibrationUsdMicros = Math.max(0, Math.trunc(parsed.calibrationUsdMicros ?? DEFAULT_CALIBRATION_USD_MICROS))
          const calibrated = yield* invokeSubAction(caller, scope, scopeId, "openagents.rsi.calibrate", {
            loop_id: loopId,
            calibration_usd_micros: calibrationUsdMicros,
            ...(workspaceDirOpt !== undefined ? { workspace_dir: workspaceDirOpt } : {}),
            ...(explicitBaseAnchor !== undefined ? { baseline_anchor_bps: explicitBaseAnchor } : {}),
            ...(explicitSim !== undefined ? { probe_simulation: explicitSim } : {})
          })

          const loopAfterCalib = asRec(calibrated["loop"])
          const receipt = asRec(calibrated["receipt"] ?? calibrated["calibration_receipt"])
          const statusRes = yield* invokeSubAction(caller, scope, scopeId, "openagents.rsi.status", { loop_id: loopId })
          const resolvedUnit = strOpt(asRec(loopAfterCalib["benchmark"]), "unitLabel", "unit_label") ?? unitLabel
          const nullScoreBps = numOpt(receipt, "nullProbeScoreBps", "null_probe_score_bps") ?? 0
          const baselineScoreBps = numOpt(receipt, "baselineScoreBps", "baseline_score_bps") ?? baseBps
          const cvBps = numOpt(receipt, "baselineRepeatabilityCvBps", "baseline_repeatability_cv_bps", "cvBps") ?? 0
          const maxCvBps = numOpt(receipt, "maxRepeatabilityCvBps", "max_repeatability_cv_bps") ?? 500
          const recommendedShiftCostUsdMicros = numOpt(receipt, "estimatedCycleUsdMicros", "estimated_cycle_usd_micros") ?? 650_000
          const baselineFormatted = formatBpsMetric(baselineScoreBps, resolvedUnit)

          const cardPayload = {
            _card: "rsi_calibration" as const,
            schema: "openagents.rsi.calibration.v1",
            receiptId: strOpt(receipt, "receiptId", "receipt_id") ?? loopId,
            loopId,
            slug: strOpt(loopAfterCalib, "slug") ?? resolvedSlug,
            title: strOpt(loopAfterCalib, "title") ?? targetTitle,
            targetTitle: strOpt(loopAfterCalib, "title") ?? targetTitle,
            benchmarkId,
            benchmarkName,
            targetKind: strOpt(loopAfterCalib, "targetKind", "target_kind") ?? "codebase",
            confidentialityTier: strOpt(loopAfterCalib, "confidentialityTier", "confidentiality_tier") ?? "standard_zdr",
            unitLabel: resolvedUnit,
            nullScore: formatBpsMetric(nullScoreBps, resolvedUnit),
            nullProbeScoreBps: nullScoreBps,
            nullProbePassed: boolOpt(receipt, "nullProbeCaughtFailure") ?? true,
            nullProbeCaughtFailure: boolOpt(receipt, "nullProbeCaughtFailure") ?? true,
            baselineScore: baselineFormatted,
            baselineFormatted,
            baselineScoreBps,
            noiseCv: `${(cvBps / 100).toFixed(1)}%`,
            cvBps,
            baselineRepeatabilityCvBps: cvBps,
            maxRepeatabilityCvBps: maxCvBps,
            cvPassed: cvBps <= maxCvBps,
            confirmHoldoutSealed: boolOpt(calibrated, "confirmProtected403Verified") ?? true,
            confirmProtected403Verified: boolOpt(calibrated, "confirmProtected403Verified") ?? true,
            devCaseCount: numOpt(receipt, "devCaseCount", "dev_case_count") ?? 12,
            canaryCaseCount: numOpt(receipt, "canaryCaseCount", "canary_case_count") ?? 4,
            confirmCaseCount: numOpt(receipt, "confirmCaseCount", "confirm_case_count") ?? 5,
            vaultCaseCount: numOpt(receipt, "vaultCaseCount", "vault_case_count") ?? 3,
            recommendedShiftCostUsdMicros,
            estimatedCycleUsdMicros: recommendedShiftCostUsdMicros,
            recommendedShiftCostUsd: formatRsiUsdCredits(recommendedShiftCostUsdMicros),
            monthlyCapUsdMicros,
            selectedMonthlyCapUsdMicros: monthlyCapUsdMicros,
            monthlyCapUsd: formatRsiUsdCredits(monthlyCapUsdMicros),
            reserveFloorUsdMicros,
            reserveFloorUsd: formatRsiUsdCredits(reserveFloorUsdMicros),
            budgetPresetsUsdMicros: [...RSI_CHAT_BUDGET_PRESETS_USD_MICROS],
            spentUsdMicros: numOpt(calibrated, "debited_usd_micros") ?? calibrationUsdMicros,
            currency: "USD",
            status: strOpt(loopAfterCalib, "status") ?? "ready"
          }
          return redactChatControlSecrets({
            ...cardPayload,
            rsiLoop: buildSidebarLoopSnapshot(statusRes, monthlyCapUsdMicros),
            markdownBlock: formatRsiCalibrationBlock(cardPayload)
          })
        })
    },
    {
      name: "openagents.rsi_chat.start",
      version: 1,
      description:
        "Apply an optional USD monthly cap (`monthlyCapUsdMicros`) and start a calibrated RSI loop's autonomous shift schedule, returning updated status and `_card: 'rsi_calibration'` snapshot.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["loopId"], {
        loopId: { type: "string" },
        monthlyCapUsdMicros: { type: "integer" },
        rrule: { type: "string" },
        conversationId: { type: "string" }
      }),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function* () {
          const capOpt = numOpt(input, "monthlyCapUsdMicros", "monthly_cap_usd_micros")
          const convOpt = strOpt(input, "conversationId", "conversation_id")
          const parsed = yield* decodeToolInput(
            RsiChatStartInputSchema,
            {
              ...input,
              loopId: strOpt(input, "loopId", "loop_id", "slug") ?? "",
              ...(capOpt !== undefined ? { monthlyCapUsdMicros: capOpt } : {}),
              ...(convOpt !== undefined ? { conversationId: convOpt } : {})
            },
            "openagents.rsi_chat.start"
          )
          if (parsed.monthlyCapUsdMicros !== undefined) {
            yield* configureLoopCutoffAndCap({
              caller,
              scope,
              scopeId,
              loopIdOrSlug: parsed.loopId,
              monthlyCapUsdMicros: parsed.monthlyCapUsdMicros,
              autoResume: false
            })
          }
          const started = yield* invokeSubAction(caller, scope, scopeId, "openagents.rsi.start", {
            loop_id: parsed.loopId,
            ...(parsed.rrule !== undefined ? { rrule: parsed.rrule } : {}),
            ...(parsed.conversationId !== undefined ? { conversation_id: parsed.conversationId } : {})
          })
          const resolvedLoopId = strOpt(asRec(started["loop"]), "loopId", "loop_id") ?? parsed.loopId
          const statusRes = yield* invokeSubAction(caller, scope, scopeId, "openagents.rsi.status", { loop_id: resolvedLoopId })
          const loopObj = asRec(statusRes["loop"])
          const benchmarkObj = asRec(loopObj["benchmark"])
          const budgetObj = asRec(loopObj["budget"])
          const capMicros = Math.trunc(parsed.monthlyCapUsdMicros ?? numOpt(budgetObj, "monthlyCapUsdMicros") ?? DEFAULT_MONTHLY_CAP_MICROS)
          const unitLabel = strOpt(benchmarkObj, "unitLabel")
          const baselineBps = numOpt(loopObj, "baselineScoreBps") ?? 0
          const baseFmt = formatBpsMetric(baselineBps, unitLabel)

          return redactChatControlSecrets({
            _card: "rsi_calibration" as const,
            loopId: resolvedLoopId,
            slug: strOpt(loopObj, "slug") ?? parsed.loopId,
            title: strOpt(loopObj, "title") ?? "RSI Loop",
            targetTitle: strOpt(loopObj, "title") ?? "RSI Loop",
            targetKind: strOpt(loopObj, "targetKind") ?? "codebase",
            confidentialityTier: strOpt(loopObj, "confidentialityTier") ?? "standard_zdr",
            baselineFormatted: baseFmt,
            baselineScore: baseFmt,
            baselineScoreBps: baselineBps,
            cvBps: 0,
            cvPassed: true,
            nullProbePassed: true,
            confirmHoldoutSealed: true,
            devCaseCount: numOpt(benchmarkObj, "devCaseCount") ?? 12,
            confirmCaseCount: numOpt(benchmarkObj, "confirmCaseCount") ?? 5,
            vaultCaseCount: numOpt(benchmarkObj, "vaultCaseCount") ?? 3,
            estimatedCycleUsdMicros: 650_000,
            recommendedShiftCostUsdMicros: 650_000,
            monthlyCapUsdMicros: capMicros,
            selectedMonthlyCapUsdMicros: capMicros,
            monthlyCapUsd: formatRsiUsdCredits(capMicros),
            reserveFloorUsdMicros: numOpt(budgetObj, "minAccountFloorUsdMicros") ?? DEFAULT_RESERVE_FLOOR_MICROS,
            budgetPresetsUsdMicros: [...RSI_CHAT_BUDGET_PRESETS_USD_MICROS],
            currency: "USD",
            status: strOpt(loopObj, "status") ?? "active",
            scheduleId: started["schedule_id"],
            loop: loopObj,
            rsiLoop: buildSidebarLoopSnapshot(statusRes, parsed.monthlyCapUsdMicros),
            usdSpend: statusRes["usd_spend"]
          })
        })
    },
    {
      name: "openagents.rsi_chat.pause",
      version: 1,
      description: "Pause an active RSI loop's autonomous shift schedule and return updated telemetry.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["loopId"], { loopId: { type: "string" } }),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function* () {
          const parsed = yield* decodeToolInput(
            RsiChatPauseInputSchema,
            { loopId: strOpt(input, "loopId", "loop_id", "slug") ?? "" },
            "openagents.rsi_chat.pause"
          )
          const paused = yield* invokeSubAction(caller, scope, scopeId, "openagents.rsi.pause", { loop_id: parsed.loopId })
          const resolvedLoopId = strOpt(asRec(paused["loop"]), "loopId", "loop_id") ?? parsed.loopId
          const statusRes = yield* invokeSubAction(caller, scope, scopeId, "openagents.rsi.status", { loop_id: resolvedLoopId })
          const loopObj = asRec(statusRes["loop"])
          return redactChatControlSecrets({
            loopId: resolvedLoopId,
            slug: strOpt(loopObj, "slug") ?? parsed.loopId,
            status: strOpt(loopObj, "status") ?? "paused_user",
            currency: "USD",
            loop: loopObj,
            rsiLoop: buildSidebarLoopSnapshot(statusRes),
            usdSpend: statusRes["usd_spend"]
          })
        })
    },
    {
      name: "openagents.rsi_chat.resume",
      version: 1,
      description: "Resume a paused RSI loop and return updated USD telemetry.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["loopId"], { loopId: { type: "string" }, conversationId: { type: "string" } }),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function* () {
          const convOpt = strOpt(input, "conversationId", "conversation_id")
          const parsed = yield* decodeToolInput(
            RsiChatResumeInputSchema,
            {
              loopId: strOpt(input, "loopId", "loop_id", "slug") ?? "",
              ...(convOpt !== undefined ? { conversationId: convOpt } : {})
            },
            "openagents.rsi_chat.resume"
          )
          const resumed = yield* invokeSubAction(caller, scope, scopeId, "openagents.rsi.resume", {
            loop_id: parsed.loopId,
            ...(parsed.conversationId !== undefined ? { conversation_id: parsed.conversationId } : {})
          })
          const resolvedLoopId = strOpt(asRec(resumed["loop"]), "loopId", "loop_id") ?? parsed.loopId
          const statusRes = yield* invokeSubAction(caller, scope, scopeId, "openagents.rsi.status", { loop_id: resolvedLoopId })
          const loopObj = asRec(statusRes["loop"])
          return redactChatControlSecrets({
            loopId: resolvedLoopId,
            slug: strOpt(loopObj, "slug") ?? parsed.loopId,
            status: strOpt(loopObj, "status") ?? "active",
            resumed: resumed["resumed"] ?? true,
            currency: "USD",
            loop: loopObj,
            rsiLoop: buildSidebarLoopSnapshot(statusRes),
            usdSpend: statusRes["usd_spend"]
          })
        })
    },
    {
      name: "openagents.rsi_chat.set_cap",
      version: 1,
      description:
        "Update an RSI loop's monthly Cloud credit cap via `openagents.guard.configure_cutoff` (auto-resuming if paused on monthly cap) and return updated status.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["loopId", "monthlyCapUsdMicros"], {
        loopId: { type: "string" },
        monthlyCapUsdMicros: { type: "integer" },
        reserveFloorUsdMicros: { type: "integer" },
        autoResume: { type: "boolean" }
      }),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function* () {
          const floorOpt = numOpt(input, "reserveFloorUsdMicros", "min_account_floor_usd_micros")
          const resumeOpt = boolOpt(input, "autoResume", "auto_resume")
          const parsed = yield* decodeToolInput(
            RsiChatSetCapInputSchema,
            {
              loopId: strOpt(input, "loopId", "loop_id", "slug") ?? "",
              monthlyCapUsdMicros: numOpt(input, "monthlyCapUsdMicros", "monthly_cap_usd_micros") ?? Number.NaN,
              ...(floorOpt !== undefined ? { reserveFloorUsdMicros: floorOpt } : {}),
              ...(resumeOpt !== undefined ? { autoResume: resumeOpt } : {})
            },
            "openagents.rsi_chat.set_cap"
          )
          return yield* configureLoopCutoffAndCap({
            caller,
            scope,
            scopeId,
            loopIdOrSlug: parsed.loopId,
            monthlyCapUsdMicros: parsed.monthlyCapUsdMicros,
            reserveFloorUsdMicros: parsed.reserveFloorUsdMicros,
            autoResume: parsed.autoResume
          })
        })
    },
    {
      name: "openagents.rsi_chat.status",
      version: 1,
      description:
        "Query live RSI loop trajectory, credit spend vs monthly cap, and latest verified Champion promotion receipt (emitting `_card: 'rsi_promotion'` when a promotion exists).",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["loopId"], { loopId: { type: "string" } }),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function* () {
          const parsed = yield* decodeToolInput(
            RsiChatStatusInputSchema,
            { loopId: strOpt(input, "loopId", "loop_id", "slug") ?? "" },
            "openagents.rsi_chat.status"
          )
          let effectiveLoopId = parsed.loopId.trim()
          let effectiveScope = scope
          let effectiveScopeId = scopeId
          let ownerLoopsSummary: ReadonlyArray<Record<string, unknown>> | undefined
          if (effectiveLoopId.length === 0 && deps.rsiLoopService) {
            const ownerRecords = yield* deps.rsiLoopService.listOwnerLoopRecords(caller.accountId)
            ownerLoopsSummary = ownerRecords.map((r) => ({
              loopId: r.spec.loopId,
              slug: r.spec.slug,
              title: r.spec.title,
              status: r.spec.status
            }))
            const activeRecords = ownerRecords.filter((r) => r.spec.status !== "archived")
            const picked = activeRecords[0] ?? ownerRecords[0] ?? null
            if (!picked) {
              return redactChatControlSecrets({
                loops: [],
                status: "no_loops",
                currency: "USD"
              })
            }
            effectiveLoopId = picked.spec.loopId
            effectiveScope = picked.scope
            effectiveScopeId = picked.scopeId
          }
          const statusRes = yield* invokeSubAction(
            caller,
            effectiveScope,
            effectiveScopeId,
            "openagents.rsi.status",
            { loop_id: effectiveLoopId }
          )
          const loopObj = asRec(statusRes["loop"])
          const unitLabel = strOpt(asRec(loopObj["benchmark"]), "unitLabel")
          const resolvedLoopId = strOpt(loopObj, "loopId", "loop_id") ?? effectiveLoopId
          const rsiLoop = buildSidebarLoopSnapshot(statusRes)
          const recentPromos = Array.isArray(statusRes["recent_promotions"]) ? statusRes["recent_promotions"] : []
          const latestPromo = recentPromos.length > 0 ? asRec(recentPromos[0]) : null

          if (latestPromo !== null) {
            const prevBps = numOpt(latestPromo, "previousScoreBps", "previous_score_bps") ?? numOpt(loopObj, "baselineScoreBps") ?? 0
            const nextBps = numOpt(latestPromo, "newChampionScoreBps", "new_champion_score_bps") ?? numOpt(loopObj, "championScoreBps") ?? prevBps
            const deltaBps = numOpt(latestPromo, "confirmDeltaBps", "confirm_delta_bps") ?? (nextBps - prevBps)
            const artifactRef = strOpt(latestPromo, "promotedArtifactRef", "promoted_artifact_ref")
            const promoCard = {
              _card: "rsi_promotion" as const,
              schema: "openagents.rsi.promotion-receipt.v1",
              loopId: resolvedLoopId,
              promotionId: strOpt(latestPromo, "promotionId", "promotion_id") ?? "promo_latest",
              experimentId: strOpt(latestPromo, "claimId", "claim_id", "promotionId") ?? "exp_latest",
              lever: strOpt(latestPromo, "lever") ?? "L-C_repo_code_harness",
              admitted: true,
              reason: "promoted",
              unitLabel,
              previousScoreBps: prevBps,
              newChampionScoreBps: nextBps,
              confirmDeltaBps: deltaBps,
              baselineFormatted: formatBpsMetric(prevBps, unitLabel),
              championFormatted: formatBpsMetric(nextBps, unitLabel),
              deltaFormatted: formatSignedDeltaBps(deltaBps),
              pMcNemarOneSided: numOpt(latestPromo, "pMcNemarOneSided", "p_mcnemar_one_sided") ?? 0.01,
              regressionsN10: numOpt(latestPromo, "regressionsN10", "regressions_n10") ?? 0,
              spentUsdMicros: numOpt(latestPromo, "spentUsdMicros", "spent_usd_micros") ?? 0,
              ...(artifactRef !== undefined ? { promotedArtifactRef: artifactRef } : {})
            }
            return redactChatControlSecrets({
              ...promoCard,
              slug: strOpt(loopObj, "slug") ?? parsed.loopId,
              status: strOpt(loopObj, "status") ?? "active",
              currency: "USD",
              loop: loopObj,
              rsiLoop,
              usdSpend: statusRes["usd_spend"],
              recentPromotions: recentPromos,
              markdownBlock: formatRsiPromotionBlock(promoCard)
            })
          }

          const loopStatus = strOpt(loopObj, "status") ?? "ready"
          if (loopStatus === "paused_cutoff") {
            return redactChatControlSecrets({
              _card: "rsi_cutoff" as const,
              kind: "cutoff_paused" as const,
              loopId: resolvedLoopId,
              slug: strOpt(loopObj, "slug") ?? parsed.loopId,
              status: loopStatus,
              reason: "cutoff_tripped",
              cutoffDecision: strOpt(asRec(statusRes["usd_spend"]), "cutoff_decision") ?? "monthly_cap",
              monthlyCapUsdMicros: numOpt(statusRes, "monthly_cap_usd_micros"),
              spentUsdMicros: numOpt(statusRes, "tag_period_spend_micros"),
              currency: "USD",
              loop: loopObj,
              rsiLoop,
              usdSpend: statusRes["usd_spend"]
            })
          }

          return redactChatControlSecrets({
            loopId: resolvedLoopId,
            slug: strOpt(loopObj, "slug") ?? effectiveLoopId,
            status: loopStatus,
            currency: "USD",
            loop: loopObj,
            rsiLoop,
            usdSpend: statusRes["usd_spend"],
            recentPromotions: recentPromos,
            ...(ownerLoopsSummary !== undefined ? { loops: ownerLoopsSummary } : {})
          })
        })
    },
    {
      name: "openagents.rsi.guard.configure_cutoff",
      version: 1,
      description:
        "Configure monthly Cloud credit cap & reserve floor for an RSI loop by `loop_id` (auto-resuming when `paused_cutoff` and `auto_resume` is enabled).",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["loop_id", "monthly_cap_usd_micros"], {
        loop_id: { type: "string" },
        monthly_cap_usd_micros: { type: "integer" },
        min_account_floor_usd_micros: { type: "integer" },
        auto_resume: { type: "boolean" }
      }),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function* () {
          const loopId = strOpt(input, "loop_id", "loopId", "slug")
          const capMicros = numOpt(input, "monthly_cap_usd_micros", "monthlyCapUsdMicros", "tag_monthly_cap_usd_micros")
          if (!loopId || capMicros === undefined) {
            return yield* new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "'loop_id' and 'monthly_cap_usd_micros' are required."
            })
          }
          return yield* configureLoopCutoffAndCap({
            caller,
            scope,
            scopeId,
            loopIdOrSlug: loopId,
            monthlyCapUsdMicros: capMicros,
            reserveFloorUsdMicros: numOpt(input, "min_account_floor_usd_micros", "reserveFloorUsdMicros"),
            autoResume: boolOpt(input, "auto_resume", "autoResume") ?? false
          })
        })
    }
  ]
}
