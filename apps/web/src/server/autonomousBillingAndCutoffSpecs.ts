import { Effect } from "effect"
import type { ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import {
  type CutoffDecisionKind,
  evaluateCreditBalanceTransition,
  evaluateFourTripwireCutoff,
  formatUsdMicrosDecimal,
  isHardCutoffDecision
} from "@openagentsinc/shared/autonomous-substrate.ts"
import {
  type ActionCallerContext,
  ActionInvokeError,
  type RegisteredActionHandlerSpec
} from "./actionInvokeTypes.ts"
import type {
  makeAutonomousSubstrateStore,
  StoredCutoffConfig
} from "./autonomousSubstrateState.ts"
import type { CreditLedgerServiceApi } from "./CreditLedgerService.ts"

export const buildBillingAndCutoffActionSpecs = (deps: {
  readonly st: ReturnType<typeof makeAutonomousSubstrateStore>
  readonly creditLedger?: CreditLedgerServiceApi | undefined
  readonly pauseTaggedSubscriptions: (
    scope: ActionScopeKind,
    scopeId: string,
    tag: string
  ) => Array<string>
  readonly dispatchInternalBillingEvent: (params: {
    readonly caller: ActionCallerContext
    readonly scope: ActionScopeKind
    readonly scopeId: string
    readonly eventType:
      | "billing.credit_exhausted"
      | "billing.credit_low"
      | "billing.credit_topped_up"
    readonly data: Readonly<Record<string, unknown>>
  }) => Effect.Effect<{ readonly occurrence_id: string }, ActionInvokeError>
}): {
  readonly specs: ReadonlyArray<RegisteredActionHandlerSpec>
  readonly evaluateScopeCutoffTier: (scope: ActionScopeKind, scopeId: string) => CutoffDecisionKind
} => {
  const { st, creditLedger, pauseTaggedSubscriptions, dispatchInternalBillingEvent } = deps

  const objSchema = (required: ReadonlyArray<string> = []) => ({
    type: "object",
    ...(required.length > 0 ? { required } : {})
  })

  const evaluateScopeCutoffTier = (
    scope: ActionScopeKind,
    scopeId: string
  ): CutoffDecisionKind => {
    let highest: CutoffDecisionKind = "ok"
    for (const cfg of st.cutoffConfigs.values()) {
      if (cfg.scope !== scope || cfg.scopeId !== scopeId) continue
      if (cfg.trippedReason && isHardCutoffDecision(cfg.trippedReason as CutoffDecisionKind)) {
        return cfg.trippedReason as CutoffDecisionKind
      }
      const spend = st.tagSpendMicros.get(`${scope}:${scopeId}:${cfg.tag}`) ?? 0
      const dec = evaluateFourTripwireCutoff({
        creditEventTripped: cfg.creditEventTripped,
        balanceUsdMicros: 20_000_000,
        minBalanceFloorMicros: cfg.minBalanceFloorMicros,
        tagPeriodSpendMicros: spend,
        tagMonthlyCapMicros: cfg.tagMonthlyCapMicros,
        consecutiveLaneFailures: 0,
        maxConsecutiveFailures: cfg.maxConsecutiveFailures
      })
      if (isHardCutoffDecision(dec)) return dec
      if (dec === "soft_tier_85_conserve") highest = "soft_tier_85_conserve"
      else if (dec === "soft_tier_70_warn" && highest === "ok") highest = "soft_tier_70_warn"
    }
    return highest
  }

  const specs: ReadonlyArray<RegisteredActionHandlerSpec> = [
    {
      name: "openagents.billing.record_tag_usage",
      version: 1,
      description: "Record metered USD microdollar usage against a workspace system tag.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["tag", "amount_usd_micros"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const tag = typeof input["tag"] === "string" ? input["tag"].trim() : ""
          const micros =
            typeof input["amount_usd_micros"] === "number"
              ? Math.trunc(input["amount_usd_micros"])
              : -1
          if (tag.length === 0 || micros < 0) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "Requires non-empty 'tag' and non-negative integer 'amount_usd_micros'."
            })
          }
          const key = `${scope}:${scopeId}:${tag}`
          const next = (st.tagSpendMicros.get(key) ?? 0) + micros
          st.tagSpendMicros.set(key, next)
          return {
            tag,
            period_spend_usd_micros: next,
            period_spend_usd: formatUsdMicrosDecimal(next)
          }
        })
    },
    {
      name: "openagents.billing.summarize_tag_usage",
      version: 1,
      description: "Summarize USD credit balance and period USD spend for one or all tags in a workspace scope.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function*() {
          const tag = typeof input["tag"] === "string" ? input["tag"].trim() : ""
          const summary = creditLedger
            ? yield* creditLedger.getAccountSummary(caller.accountId)
            : null
          const balanceMicros =
            typeof input["override_balance_usd_micros"] === "number"
              ? Math.trunc(input["override_balance_usd_micros"])
              : (summary?.balanceUsdMicros ?? 20_000_000)

          if (tag.length === 0) {
            const prefix = `${scope}:${scopeId}:`
            const tagNames = new Set<string>()
            for (const k of st.tagSpendMicros.keys()) {
              if (k.startsWith(prefix)) tagNames.add(k.slice(prefix.length))
            }
            for (const k of st.cutoffConfigs.keys()) {
              if (k.startsWith(prefix)) tagNames.add(k.slice(prefix.length))
            }
            let totalMicros = 0
            const rows = Array.from(tagNames)
              .sort()
              .map((t) => {
                const spend = st.tagSpendMicros.get(`${prefix}${t}`) ?? 0
                totalMicros += spend
                const cfg = st.cutoffConfigs.get(`${prefix}${t}`)
                return {
                  tag: t,
                  month_spend_usd_micros: spend,
                  period_spend_usd: formatUsdMicrosDecimal(spend),
                  tag_monthly_cap_usd_micros: cfg ? cfg.tagMonthlyCapMicros : null,
                  cutoff_decision: cfg?.trippedReason ?? "ok"
                }
              })
            return {
              currency: "USD",
              balance_usd_micros: balanceMicros,
              balance_usd: formatUsdMicrosDecimal(balanceMicros),
              total_month_spend_usd_micros: totalMicros,
              total_month_spend_usd: formatUsdMicrosDecimal(totalMicros),
              tags: rows
            }
          }

          const spendMicros = st.tagSpendMicros.get(`${scope}:${scopeId}:${tag}`) ?? 0
          return {
            tag,
            currency: "USD",
            balance_usd_micros: balanceMicros,
            balance_usd: formatUsdMicrosDecimal(balanceMicros),
            period_spend_usd_micros: spendMicros,
            period_spend_usd: formatUsdMicrosDecimal(spendMicros)
          }
        })
    },
    {
      name: "openagents.billing.sync_credit_balance",
      version: 1,
      description:
        "Synchronize USD credit balance for a workspace scope and emit reactive `billing.credit_low`, `billing.credit_exhausted`, or `billing.credit_topped_up` events.",
      effect: "write",
      idempotency: "non_idempotent",
      inputSchema: objSchema(),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function*() {
          const floorKey = `${scope}:${scopeId}:${caller.accountId}`
          const prevEntry = st.creditBalanceFloors.get(floorKey)
          const liveSummary = creditLedger
            ? yield* creditLedger.getAccountSummary(caller.accountId)
            : null
          const nextMicros =
            typeof input["next_balance_usd_micros"] === "number"
              ? Math.trunc(input["next_balance_usd_micros"])
              : (liveSummary?.balanceUsdMicros ?? 0)
          const prevMicros =
            typeof input["prev_balance_usd_micros"] === "number"
              ? Math.trunc(input["prev_balance_usd_micros"])
              : (prevEntry?.lastBalanceMicros ?? nextMicros)
          const lowFloorMicros =
            typeof input["low_floor_usd_micros"] === "number"
              ? Math.max(0, Math.trunc(input["low_floor_usd_micros"]))
              : (prevEntry?.lowFloorMicros ?? 2_000_000)

          st.creditBalanceFloors.set(floorKey, {
            lastBalanceMicros: nextMicros,
            lowFloorMicros
          })

          const transition = evaluateCreditBalanceTransition({
            prevMicros,
            nextMicros,
            lowFloorMicros
          })

          let occurrenceId: string | null = null
          if (transition !== "none") {
            if (transition === "billing.credit_topped_up" && nextMicros > lowFloorMicros) {
              for (const cfg of st.cutoffConfigs.values()) {
                if (
                  cfg.scope === scope &&
                  cfg.scopeId === scopeId &&
                  cfg.trippedReason === "cutoff_credit_event"
                ) {
                  cfg.creditEventTripped = false
                  cfg.trippedReason = null
                }
              }
            }
            const dispatched = yield* dispatchInternalBillingEvent({
              caller,
              scope,
              scopeId,
              eventType: transition,
              data: {
                currency: "USD",
                prev_balance_usd_micros: prevMicros,
                prev_balance_usd: formatUsdMicrosDecimal(Math.max(0, prevMicros)),
                balance_usd_micros: nextMicros,
                balance_usd: formatUsdMicrosDecimal(Math.max(0, nextMicros)),
                low_floor_usd_micros: lowFloorMicros,
                low_floor_usd: formatUsdMicrosDecimal(lowFloorMicros)
              }
            })
            occurrenceId = dispatched.occurrence_id
          }

          return {
            currency: "USD",
            emitted_event: transition === "none" ? null : transition,
            occurrence_id: occurrenceId,
            balance_usd_micros: nextMicros,
            balance_usd: formatUsdMicrosDecimal(Math.max(0, nextMicros))
          }
        })
    },
    {
      name: "openagents.guard.configure_cutoff",
      version: 1,
      description:
        "Configure the zero-LLM 4-tripwire USD spend & failure cutoff guard for a tagged workspace system.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["tag"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const tag = typeof input["tag"] === "string" ? input["tag"].trim() : ""
          if (tag.length === 0) {
            throw new ActionInvokeError({
              status: 400,
              code: "invalid_input",
              message: "'tag' is required."
            })
          }
          const key = `${scope}:${scopeId}:${tag}`
          const cfg: StoredCutoffConfig = {
            tag,
            scope,
            scopeId,
            minBalanceFloorMicros:
              typeof input["min_balance_floor_usd_micros"] === "number"
                ? Math.max(0, Math.trunc(input["min_balance_floor_usd_micros"]))
                : 0,
            tagMonthlyCapMicros:
              typeof input["tag_monthly_cap_usd_micros"] === "number"
                ? Math.max(0, Math.trunc(input["tag_monthly_cap_usd_micros"]))
                : 0,
            maxConsecutiveFailures:
              typeof input["max_consecutive_failures"] === "number"
                ? Math.max(1, Math.trunc(input["max_consecutive_failures"]))
                : 3,
            creditEventTripped:
              input["reset"] === true ? false : (st.cutoffConfigs.get(key)?.creditEventTripped ?? false),
            consecutiveFailuresByLane:
              input["reset"] === true
                ? new Map()
                : (st.cutoffConfigs.get(key)?.consecutiveFailuresByLane ?? new Map()),
            trippedReason:
              input["reset"] === true ? null : (st.cutoffConfigs.get(key)?.trippedReason ?? null),
            updatedAtMs: Date.now()
          }
          st.cutoffConfigs.set(key, cfg)
          return {
            tag: cfg.tag,
            min_balance_floor_usd: formatUsdMicrosDecimal(cfg.minBalanceFloorMicros),
            tag_monthly_cap_usd: formatUsdMicrosDecimal(cfg.tagMonthlyCapMicros),
            max_consecutive_failures: cfg.maxConsecutiveFailures,
            tripped_reason: cfg.trippedReason
          }
        })
    },
    {
      name: "openagents.guard.record_outcome",
      version: 1,
      description: "Record a lane run success or failure for the 3-strike failure-streak tripwire.",
      effect: "write",
      idempotency: "non_idempotent",
      inputSchema: objSchema(["tag", "lane", "succeeded"]),
      invoke: ({ input, scope, scopeId }) =>
        Effect.sync(() => {
          const tag = typeof input["tag"] === "string" ? input["tag"].trim() : ""
          const lane = typeof input["lane"] === "string" ? input["lane"].trim() : "default"
          const succeeded = Boolean(input["succeeded"])
          const cfg = st.cutoffConfigs.get(`${scope}:${scopeId}:${tag}`)
          if (!cfg) {
            throw new ActionInvokeError({
              status: 404,
              code: "resource_not_found",
              message: `Cutoff config for tag '${tag}' not found.`
            })
          }
          const prev = cfg.consecutiveFailuresByLane.get(lane) ?? 0
          const next = succeeded ? 0 : prev + 1
          cfg.consecutiveFailuresByLane.set(lane, next)
          return { tag, lane, consecutive_failures: next }
        })
    },
    {
      name: "openagents.guard.evaluate_cutoff",
      version: 1,
      description:
        "Evaluate all 4 auto-recharge-safe USD cutoff tripwires + 70%/85% soft tiers, automatically pausing tagged subscriptions on hard trip.",
      effect: "use",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["tag"]),
      invoke: ({ caller, input, scope, scopeId }) =>
        Effect.gen(function*() {
          const tag = typeof input["tag"] === "string" ? input["tag"].trim() : ""
          const lane = typeof input["lane"] === "string" ? input["lane"].trim() : "default"
          const cfg = st.cutoffConfigs.get(`${scope}:${scopeId}:${tag}`)
          if (!cfg) {
            return yield* Effect.fail(
              new ActionInvokeError({
                status: 404,
                code: "resource_not_found",
                message: `Cutoff config for tag '${tag}' not found.`
              })
            )
          }
          const spendMicros = st.tagSpendMicros.get(`${scope}:${scopeId}:${tag}`) ?? 0
          const summary = creditLedger
            ? yield* creditLedger.getAccountSummary(caller.accountId)
            : null
          const balanceMicros =
            typeof input["balance_usd_micros"] === "number"
              ? Math.trunc(input["balance_usd_micros"])
              : (summary?.balanceUsdMicros ?? 20_000_000)
          const laneFailures = cfg.consecutiveFailuresByLane.get(lane) ?? 0

          const decision = evaluateFourTripwireCutoff({
            creditEventTripped: cfg.creditEventTripped || input["credit_event_tripped"] === true,
            balanceUsdMicros: balanceMicros,
            minBalanceFloorMicros: cfg.minBalanceFloorMicros,
            tagPeriodSpendMicros: spendMicros,
            tagMonthlyCapMicros: cfg.tagMonthlyCapMicros,
            consecutiveLaneFailures: laneFailures,
            maxConsecutiveFailures: cfg.maxConsecutiveFailures
          })

          let pausedSubscriptions: Array<string> = []
          if (isHardCutoffDecision(decision)) {
            cfg.trippedReason = decision
            pausedSubscriptions = pauseTaggedSubscriptions(scope, scopeId, tag)
          }

          return {
            tag,
            decision,
            hard_cutoff: isHardCutoffDecision(decision),
            paused_subscriptions: pausedSubscriptions,
            balance_usd: formatUsdMicrosDecimal(balanceMicros),
            period_spend_usd: formatUsdMicrosDecimal(spendMicros)
          }
        })
    }
  ]

  return { specs, evaluateScopeCutoffTier }
}
