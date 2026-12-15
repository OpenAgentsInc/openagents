/**
 * OpenAgents RSI Phase R4 — `RsiLoopService` & `openagents.rsi.*@v1` Uniform Action Bus (#14590).
 *
 * Composes:
 * - `@openagentsinc/shared/rsi-service.ts` (`#authority` `rsi-loop-policy.coax` mirrors & codecs)
 * - `RsiBenchmarkSynthesizer` (`T1–T6` synthesis, fail-closed scrubbing, Day-Zero calibration)
 * - `WorkloadGovernanceService` (4 non-colluding principals, `protected` holdouts, `forbid` rules)
 * - `AutonomousSubstrateService` + `CreditLedgerService` (USD-micro conservation, 4-tripwire cutoffs,
 *   zero-compute `wait` top-up auto-resume, `RRULE` shift schedules)
 * - `WorkspaceDatabaseService` + `WorkspaceKnowledgeAndTelemetryService` (per-loop SQL ledger &
 *   lease-fenced `/workspace/rsi/<slug>/lessons.md` indexed in `openagents.kb.search`)
 * - `DogfoodSystemsService` (Two-Hop Release Refinery `reviewer != author` auto-merge)
 *
 * Strict Effect v4.2.0 (`0` `Date.now()`, `0` `console.*`, `0` `fs.*Sync`, `0` raw `fetch`,
 * `0` `*Unsafe`, `0` `new Promise`, `0` `setTimeout`/`setInterval`, `0` `JSON.parse`).
 */
import { randomBytes } from "node:crypto"
import {
  Clock,
  Context,
  Effect,
  FiberMap,
  FileSystem,
  Layer,
  Option,
  Path,
  PubSub,
  Ref,
  Scope,
  Semaphore
} from "effect"
import type { ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import {
  admitRsiCalibration,
  encodeRsiCalibrationReceiptJsonEffect,
  formatRsiUsdCredits,
  RSI_CALIBRATION_SCHEMA_ID,
  RSI_TEXT_POLICY_PLATEAU_LIMIT,
  type RsiBenchmarkContract,
  type RsiCalibrationReceipt,
  type RsiLoopSpec,
  type RsiLoopStatus
} from "@openagentsinc/shared/rsi-service.ts"
import {
  type ActionCallerContext,
  ActionInvokeError,
  ActionInvokeService,
  type ActionInvokeServiceApi
} from "./ActionInvokeService.ts"
import { CreditLedgerService, type CreditLedgerServiceApi } from "./CreditLedgerService.ts"
import {
  type CalibrateBenchmarkRequest,
  RsiBenchmarkSynthesizer,
  type RsiBenchmarkSynthesizerApi,
  type SynthesizedBenchmarkBundle
} from "./RsiBenchmarkSynthesizer.ts"
import { makeManagedTemplateScorerRunner } from "./RsiManagedTemplateScorer.ts"
import {
  convexRowToPromotionReceipt,
  convexRowToRsiLoopSpec,
  type HydratedRsiLoopBundle,
  RsiConvexControlStore,
  type RsiConvexControlStoreApi
} from "./RsiConvexControlStore.ts"
import {
  buildSimulatedCalibrateScorerRunner,
  buildTurnkeyDefaultMutatorSpec,
  createJudgeServiceAccountEffect,
  mineRsiBenchmarkWorkspaceEffect,
  parsePersistedMutatorSpecFromInput,
  type RsiPersistedMutatorSpec,
  synthesizeRsiBenchmarkWorkspaceEffect,
  writeBenchmarkSplitsToWorkspaceEffect
} from "./rsiAutonomousMutatorStore.ts"
import {
  buildRsiActionSpecs,
  type RsiActionHandlerInput,
  type RsiLoopLifecycleEventKind
} from "./rsiLoopDogfoodSpecs.ts"
import { buildRsiLifecycleHandlers } from "./rsiLoopLifecycleSpecs.ts"
import {
  assertLoopCallerAuthorized,
  buildInitialLessonsMarkdown,
  makeRsiDatabaseSlug,
  normalizeRsiSlug,
  parseAllowedLevers,
  parseConfidentialityTier,
  parsePromotionMode,
  parseSynthesizeBenchmarkInput,
  parseTargetKind,
  pickBoolean,
  pickNumber,
  pickString,
  RSI_LOOP_LEDGER_MIGRATION_V1,
  type RsiHoldoutFileRefs,
  type RsiPrincipalBundle,
  RsiServerConfig,
  type RsiServerConfigShape,
  type StoredRsiLoopRecord,
  type StoredSynthesizedBenchmarkMeta
} from "./rsiLoopState.ts"
import {
  PersistedMap,
  PersistedSet,
  type SubstratePersistenceAdapter
} from "./substrateSqliteStore.ts"

export interface RsiLoopEvent {
  readonly loopId: string
  readonly kind: RsiLoopLifecycleEventKind
  readonly timestampMs: number
}

export interface RsiLoopServiceApi {
  readonly listLoops: (
    scope: ActionScopeKind,
    scopeId: string
  ) => Effect.Effect<ReadonlyArray<RsiLoopSpec>>
  readonly getLoop: (
    scope: ActionScopeKind,
    scopeId: string,
    loopIdOrSlug: string
  ) => Effect.Effect<RsiLoopSpec | null>
  readonly getLoopRecordInternal: (
    scope: ActionScopeKind,
    scopeId: string,
    loopIdOrSlugOrScheduleId: string
  ) => Effect.Effect<StoredRsiLoopRecord | null>
  readonly listOwnerLoopRecords: (
    ownerAccountId: string
  ) => Effect.Effect<ReadonlyArray<StoredRsiLoopRecord>>
  readonly persistLoopTargetConfig: (
    scope: ActionScopeKind,
    scopeId: string,
    loopIdOrSlug: string,
    patch: {
      readonly workspaceDir?: string | null | undefined
      readonly conversationId?: string | null | undefined
      readonly autonomousMutatorSpec?: RsiPersistedMutatorSpec | null | undefined
    }
  ) => Effect.Effect<boolean>
  readonly linkConversation: (
    scope: ActionScopeKind,
    scopeId: string,
    loopIdOrSlug: string,
    conversationId: string | null
  ) => Effect.Effect<boolean>
  readonly runShiftTick: (
    scope: ActionScopeKind,
    scopeId: string,
    loopId: string,
    fencingEpoch: number
  ) => Effect.Effect<
    { readonly loopId: string; readonly fencingEpoch: number; readonly status: RsiLoopStatus },
    ActionInvokeError
  >
  readonly reconcileToppedUpLoops: () => Effect.Effect<number>
  readonly flushConvexMirror: () => Effect.Effect<void>
}

export interface MakeRsiLoopServiceDeps {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly benchmarkSynthesizer: RsiBenchmarkSynthesizerApi
  readonly creditLedger?: CreditLedgerServiceApi | undefined
  readonly convexControlStore?: RsiConvexControlStoreApi | undefined
  readonly persistence?: SubstratePersistenceAdapter | undefined
  readonly config?: RsiServerConfigShape | undefined
}

const DEFAULT_RSI_CONFIG: RsiServerConfigShape = {
  defaultReserveFloorMicros: 5_000_000,
  defaultMonthlyCapMicros: 40_000_000,
  defaultMaxExperimentMicros: 2_000_000,
  maxConcurrentTrialContainers: 4,
  boundaryProbeIntervalMinutes: 60
}

const makeOwnerCaller = (
  ownerAccountId: string,
  origin = "http://127.0.0.1"
): ActionCallerContext => ({
  accountId: ownerAccountId,
  kind: "person",
  label: `rsi-owner:${ownerAccountId}`,
  sessionId: `ses_rsi_owner_${ownerAccountId}`,
  scopes: ["mcp:read", "mcp:write", "mcp:admin"],
  origin
})

const makeServiceAccountInternalCaller = (
  principalId: string,
  label: string,
  origin = "http://127.0.0.1"
): ActionCallerContext => ({
  accountId: principalId,
  kind: "service_account",
  label,
  sessionId: `ses_rsi_sa_${principalId}`,
  scopes: ["mcp:read", "mcp:write"],
  origin
})

const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {}

export const makeRsiLoopServiceEffect = Effect.fn("RsiLoopService.make")(function* (
  deps: MakeRsiLoopServiceDeps
): Effect.fn.Return<RsiLoopServiceApi, never, Scope.Scope> {
  const { actionInvoke, benchmarkSynthesizer, creditLedger, convexControlStore } = deps
  const config = deps.config ?? DEFAULT_RSI_CONFIG
  const store = deps.persistence ?? actionInvoke.persistence

  const evalMutex = yield* Semaphore.make(1)
  const convexMirrorMutex = yield* Semaphore.make(1)
  const activeShifts = yield* FiberMap.make<string>()
  const events = yield* PubSub.bounded<RsiLoopEvent>(256)
  const syncedBalanceOverridesRef = yield* Ref.make<ReadonlyMap<string, number>>(new Map())
  const bundlesCacheRef = yield* Ref.make<ReadonlyMap<string, SynthesizedBenchmarkBundle>>(new Map())

  const loops = new PersistedMap<StoredRsiLoopRecord>(store, "rsi.loops")
  const synthesizedBenchMeta = new PersistedMap<StoredSynthesizedBenchmarkMeta>(
    store,
    "rsi.synthesized_benchmarks"
  )
  const appliedDebitKeys = new PersistedSet(store, "rsi.debit_idempotency")
  const syncedConvexPromoIds = new PersistedSet(store, "rsi.convex_synced_promotions")
  const ctxServices = yield* Effect.context<never>()
  const runFork = Effect.runForkWith(ctxServices)

  const pendingConvexMirrors = new Map<string, StoredRsiLoopRecord>()

  const drainPendingConvexMirrorsEffect = (): Effect.Effect<void> => {
    if (!convexControlStore) return Effect.void
    return convexMirrorMutex.withPermits(1)(
      Effect.gen(function* () {
        while (pendingConvexMirrors.size > 0) {
          const batch = [...pendingConvexMirrors.values()]
          pendingConvexMirrors.clear()
          for (const rec of batch) {
            yield* convexControlStore.upsertLoop(rec.spec, {
              periodSpendUsdMicros: rec.periodSpendUsdMicros,
              totalPromotions: rec.totalPromotions,
              totalExperiments: rec.totalExperiments,
              highGapStreak: rec.highGapStreak,
              activeExperimentId: rec.activeExperimentId,
              activeRung: rec.activeRung
            })
            for (const promo of rec.promotions) {
              if (!syncedConvexPromoIds.has(promo.promotionId)) {
                yield* convexControlStore.recordPromotion(rec.spec, promo)
                syncedConvexPromoIds.add(promo.promotionId)
              }
            }
          }
        }
      }).pipe(Effect.ignore)
    )
  }

  const flushConvexMirror = (): Effect.Effect<void> => drainPendingConvexMirrorsEffect()

  const emitEvent = Effect.fn("RsiLoopService.emitEvent")(function* (
    loopId: string,
    kind: RsiLoopLifecycleEventKind
  ) {
    yield* drainPendingConvexMirrorsEffect()
    const timestampMs = yield* Clock.currentTimeMillis
    return yield* PubSub.publish(events, { loopId, kind, timestampMs })
  })

  const callAction = Effect.fn("RsiLoopService.callAction")(function* (
    caller: ActionCallerContext,
    scope: ActionScopeKind,
    scopeId: string,
    action: string,
    input: Readonly<Record<string, unknown>>
  ) {
    const env = yield* actionInvoke.invoke({
      caller,
      request: { action, scope, scope_id: scopeId, input, options: { version: 1 } }
    })
    return asRecord(env.result)
  })

  const findLoopRecord = (
    scope: ActionScopeKind,
    scopeId: string,
    idOrSlugOrTag: string
  ): StoredRsiLoopRecord | undefined => {
    const clean = idOrSlugOrTag.trim()
    const direct = loops.get(`${scope}:${scopeId}:${clean}`)
    if (direct) return direct
    for (const rec of loops.values()) {
      if (rec.scope !== scope || rec.scopeId !== scopeId) continue
      if (
        rec.spec.loopId === clean ||
        rec.spec.slug === clean ||
        rec.spec.budget.systemTag === clean ||
        rec.scheduleId === clean ||
        `rsi-shift-${rec.spec.slug}` === clean
      ) {
        return rec
      }
    }
    return undefined
  }

  const hydrateBundleIntoScopeEffect = Effect.fn("RsiLoopService.hydrateBundleIntoScope")(
    function* (scope: ActionScopeKind, scopeId: string, bundle: HydratedRsiLoopBundle) {
      const existing = findLoopRecord(scope, scopeId, bundle.loop.loopId)
      const spec = convexRowToRsiLoopSpec(bundle.loop)
      const promotions = [...bundle.promotions]
        .sort((a, b) => a.createdAtMs - b.createdAtMs)
        .map((row) => convexRowToPromotionReceipt(row, spec.promotionMode))
      for (const p of promotions) {
        syncedConvexPromoIds.add(p.promotionId)
      }
      if (existing) {
        if (spec.revision >= existing.spec.revision) {
          existing.spec = spec
          existing.periodSpendUsdMicros = Math.max(
            existing.periodSpendUsdMicros,
            bundle.loop.periodSpendUsdMicros
          )
          existing.totalPromotions = Math.max(
            existing.totalPromotions,
            bundle.loop.totalPromotions,
            promotions.length
          )
          existing.totalExperiments = Math.max(
            existing.totalExperiments,
            bundle.loop.totalExperiments
          )
          existing.highGapStreak = bundle.loop.highGapStreak
          existing.activeExperimentId = bundle.loop.activeExperimentId
          existing.activeRung = bundle.loop.activeRung
          const havePromoIds = new Set(existing.promotions.map((p) => p.promotionId))
          for (const p of promotions) {
            if (!havePromoIds.has(p.promotionId)) {
              existing.promotions.push(p)
            }
          }
          loops.set(`${scope}:${scopeId}:${spec.loopId}`, existing)
        }
        return existing
      }

      const slug = spec.slug
      const databaseSlug = makeRsiDatabaseSlug(slug, spec.loopId)
      const principals: RsiPrincipalBundle = {
        explorerPrincipalId: `sa_rsi_${slug}_explorer_hydrated`,
        explorerCredentialId: `cred_rsi_${slug}_explorer_hydrated`,
        explorerToken: "",
        proposerPrincipalId: `sa_rsi_${slug}_proposer_hydrated`,
        proposerCredentialId: `cred_rsi_${slug}_proposer_hydrated`,
        proposerToken: "",
        judgePrincipalId: `sa_rsi_${slug}_judge_hydrated`,
        judgeCredentialId: `cred_rsi_${slug}_judge_hydrated`,
        judgeToken: "",
        refineryPrincipalId: `sa_rsi_${slug}_refinery_hydrated`,
        refineryCredentialId: `cred_rsi_${slug}_refinery_hydrated`,
        refineryToken: ""
      }
      const files: RsiHoldoutFileRefs = {
        devPath: `/workspace/rsi/${slug}/dev.jsonl`,
        devFileId: `file_rsi_${slug}_dev_hydrated`,
        confirmPath: `/workspace/rsi/${slug}/confirm.jsonl`,
        confirmFileId: `file_rsi_${slug}_confirm_hydrated`,
        vaultPath: `/workspace/rsi/${slug}/vault.jsonl`,
        vaultFileId: `file_rsi_${slug}_vault_hydrated`,
        lessonsPath: `/workspace/rsi/${slug}/lessons.md`,
        lessonsFileId: `file_rsi_${slug}_lessons_hydrated`
      }
      const hydrated: StoredRsiLoopRecord = {
        spec,
        scope,
        scopeId,
        databaseSlug,
        databaseId: databaseSlug,
        principals,
        files,
        forbidPolicyIds: [],
        conversationId: null,
        workspaceDir: null,
        autonomousMutatorSpec: null,
        synthesizedBundle: null,
        scheduleId: null,
        scheduleRevision: 0,
        schedulePaused: spec.status === "paused_user" || spec.status === "paused_cutoff",
        topupWorkflowId: null,
        waitingTopupRunId: null,
        periodSpendUsdMicros: bundle.loop.periodSpendUsdMicros,
        totalPromotions: Math.max(bundle.loop.totalPromotions, promotions.length),
        totalExperiments: bundle.loop.totalExperiments,
        highGapStreak: bundle.loop.highGapStreak,
        generalizationGapBps: 0,
        devPlateauStreak: 0,
        lastLever: promotions.length > 0 ? promotions[promotions.length - 1]!.lever : null,
        leverPlateauStreak: 0,
        textPolicyPlateauStreak: 0,
        plateauEscalationLimit: RSI_TEXT_POLICY_PLATEAU_LIMIT,
        lastFailureCode: null,
        activeExperimentId: bundle.loop.activeExperimentId,
        activeRung: bundle.loop.activeRung,
        lessonsCount: 0,
        lastCalibrationReceipt: null,
        experiments: {},
        promotions
      }

      const ownerCaller = makeOwnerCaller(spec.ownerAccountId)
      yield* callAction(ownerCaller, scope, scopeId, "openagents.guard.configure_cutoff", {
        tag: spec.budget.systemTag,
        tag_monthly_cap_usd_micros: spec.budget.monthlyCapUsdMicros,
        min_balance_floor_usd_micros: spec.budget.minAccountFloorUsdMicros,
        max_consecutive_failures: spec.budget.maxConsecutiveFailures,
        reset: true
      }).pipe(Effect.ignore)
      if (bundle.loop.periodSpendUsdMicros > 0) {
        yield* callAction(ownerCaller, scope, scopeId, "openagents.billing.record_tag_usage", {
          tag: spec.budget.systemTag,
          amount_usd_micros: bundle.loop.periodSpendUsdMicros
        }).pipe(Effect.ignore)
      }

      loops.set(`${scope}:${scopeId}:${spec.loopId}`, hydrated)
      return hydrated
    }
  )

  const hydrateLookupScopeFilters = (
    scope: ActionScopeKind,
    scopeId: string
  ): { readonly ownerAccountId?: string; readonly projectId?: string } =>
    scope === "project"
      ? { projectId: scopeId }
      : scope === "account"
        ? { ownerAccountId: scopeId }
        : {}

  const findOrHydrateLoopRecordEffect = Effect.fn("RsiLoopService.findOrHydrateLoopRecord")(
    function* (scope: ActionScopeKind, scopeId: string, key: string) {
      const local = findLoopRecord(scope, scopeId, key)
      if (local) return local
      if (!convexControlStore) return undefined
      yield* flushConvexMirror()
      const remote = yield* convexControlStore.getLoopWithPromotions({
        loopIdOrSlug: key,
        ...hydrateLookupScopeFilters(scope, scopeId)
      })
      if (!remote) return undefined
      return yield* hydrateBundleIntoScopeEffect(scope, scopeId, remote)
    }
  )

  const requireLoopRecord = (
    scope: ActionScopeKind,
    scopeId: string,
    rawKey: string | undefined,
    caller?: ActionCallerContext | undefined
  ): Effect.Effect<StoredRsiLoopRecord, ActionInvokeError> =>
    Effect.gen(function* () {
      const key = (rawKey ?? "").trim()
      if (key.length === 0) {
        return yield* new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "'loop_id' (or 'slug') is required."
        })
      }
      const found = yield* findOrHydrateLoopRecordEffect(scope, scopeId, key)
      if (!found) {
        return yield* new ActionInvokeError({
          status: 404,
          code: "loop_not_found",
          message: `RSI loop '${key}' was not found in ${scope}:${scopeId}.`
        })
      }
      if (caller !== undefined) {
        yield* assertLoopCallerAuthorized(found, caller)
      }
      return found
    })

  const saveLoopRecord = (rec: StoredRsiLoopRecord): void => {
    loops.set(`${rec.scope}:${rec.scopeId}:${rec.spec.loopId}`, rec)
    if (convexControlStore) {
      pendingConvexMirrors.set(`${rec.scope}:${rec.scopeId}:${rec.spec.loopId}`, rec)
      runFork(drainPendingConvexMirrorsEffect())
    }
  }

  const resolveEffectiveAccountBalanceMicros = Effect.fn(
    "RsiLoopService.resolveEffectiveAccountBalanceMicros"
  )(function* (
    scope: ActionScopeKind,
    scopeId: string,
    ownerAccountId: string,
    explicitBalanceMicros?: number | undefined
  ) {
    if (explicitBalanceMicros !== undefined && Number.isFinite(explicitBalanceMicros)) {
      const clean = Math.trunc(explicitBalanceMicros)
      yield* Ref.update(syncedBalanceOverridesRef, (prev) => {
        const next = new Map(prev)
        next.set(`${scope}:${scopeId}:${ownerAccountId}`, clean)
        return next
      })
      return clean
    }
    const nowMs = yield* Clock.currentTimeMillis
    const overrideMap = yield* Ref.get(syncedBalanceOverridesRef)
    const syncedOverride = overrideMap.get(`${scope}:${scopeId}:${ownerAccountId}`)
    if (!creditLedger) return syncedOverride ?? 20_000_000

    const summary = yield* creditLedger.getAccountSummary(ownerAccountId, nowMs)
    const ledgerPage = yield* creditLedger.listLedgerEntries(ownerAccountId, { limit: 1 })
    const hasLedgerActivity = ledgerPage.entries.length > 0 || summary.starterClaimed
    if (hasLedgerActivity || creditLedger.enforceBalance) {
      if (syncedOverride !== undefined && !hasLedgerActivity) return syncedOverride
      return syncedOverride !== undefined &&
        syncedOverride > summary.balanceUsdMicros &&
        !hasLedgerActivity
        ? syncedOverride
        : summary.balanceUsdMicros
    }
    return syncedOverride ?? 20_000_000
  })

  const debitLoopCreditsAndTag = Effect.fn("RsiLoopService.debitLoopCreditsAndTag")(function* (params: {
    readonly caller: ActionCallerContext
    readonly rec: StoredRsiLoopRecord
    readonly amountUsdMicros: number
    readonly reason: string
    readonly stopReason?: string | undefined
    readonly idempotencyKey?: string | undefined
  }) {
    const micros = Math.max(0, Math.trunc(params.amountUsdMicros))
    const rawDedupe = (params.idempotencyKey ?? params.reason).trim()
    if (rawDedupe.length > 0) {
      const debitKey = `${params.rec.scope}:${params.rec.scopeId}:${params.rec.spec.loopId}:${rawDedupe}`
      if (appliedDebitKeys.has(debitKey)) {
        return params.rec.periodSpendUsdMicros
      }
      if (micros > 0) {
        appliedDebitKeys.add(debitKey)
      }
    }
    const nowMs = yield* Clock.currentTimeMillis
    const ownerCaller = makeOwnerCaller(params.rec.spec.ownerAccountId, params.caller.origin)

    if (micros > 0 && creditLedger) {
      yield* creditLedger.deduct({
        accountId: params.rec.spec.ownerAccountId,
        ...(params.rec.spec.teamId ? { teamId: params.rec.spec.teamId } : {}),
        actorAccountId: params.caller.accountId,
        amountMicros: micros,
        reason: params.reason,
        nowMs,
        ...(params.stopReason !== undefined ? { stopReason: params.stopReason } : {})
      })
      const postSummary = yield* creditLedger.getAccountSummary(params.rec.spec.ownerAccountId, nowMs)
      const postEntries = yield* creditLedger.listLedgerEntries(params.rec.spec.ownerAccountId, {
        limit: 1
      })
      if (postEntries.entries.length > 0 || creditLedger.enforceBalance) {
        yield* Ref.update(syncedBalanceOverridesRef, (prev) => {
          const next = new Map(prev)
          next.set(
            `${params.rec.scope}:${params.rec.scopeId}:${params.rec.spec.ownerAccountId}`,
            postSummary.balanceUsdMicros
          )
          return next
        })
      }
    }

    const tagRes = yield* callAction(
      ownerCaller,
      params.rec.scope,
      params.rec.scopeId,
      "openagents.billing.record_tag_usage",
      { tag: params.rec.spec.budget.systemTag, amount_usd_micros: micros }
    )
    const nextSpend =
      typeof tagRes["period_spend_usd_micros"] === "number"
        ? Math.trunc(tagRes["period_spend_usd_micros"])
        : params.rec.periodSpendUsdMicros + micros
    params.rec.periodSpendUsdMicros = nextSpend
    params.rec.spec = { ...params.rec.spec, updatedAtMs: nowMs }
    saveLoopRecord(params.rec)
    return nextSpend
  })

  const lifecycle = buildRsiLifecycleHandlers({
    makeOwnerCaller,
    callAction,
    requireLoopRecord,
    findLoopRecord,
    saveLoopRecord,
    emitEvent,
    resolveEffectiveAccountBalanceMicros,
    handleSynthesizeBenchmark: (p) => handleSynthesizeBenchmark(p),
    createLoopInternal: (p) => createLoopInternal(p),
    handleCalibrate: (p) => handleCalibrate(p)
  })
  const { ensureTopupWaitWorkflowParked, evaluateLoopCutoffLive } = lifecycle

  const reconcileAccountTopupEffect = (
    accountId: string,
    explicitBalanceMicros?: number | undefined
  ): Effect.Effect<number> =>
    Effect.gen(function* () {
      let resumedCount = 0
      for (const rec of loops.values()) {
        const matchesOwner =
          rec.spec.ownerAccountId === accountId ||
          (rec.spec.teamId !== null && `team:${rec.spec.teamId}` === accountId)
        if (!matchesOwner) continue
        if (explicitBalanceMicros !== undefined) {
          yield* Ref.update(syncedBalanceOverridesRef, (prev) => {
            const next = new Map(prev)
            next.set(`${rec.scope}:${rec.scopeId}:${rec.spec.ownerAccountId}`, explicitBalanceMicros)
            return next
          })
        }
        if (rec.spec.status !== "paused_cutoff") continue
        const liveBal = yield* resolveEffectiveAccountBalanceMicros(
          rec.scope,
          rec.scopeId,
          rec.spec.ownerAccountId,
          explicitBalanceMicros
        )
        const aboveFloor =
          rec.spec.budget.minAccountFloorUsdMicros > 0
            ? liveBal > rec.spec.budget.minAccountFloorUsdMicros
            : liveBal >= 0
        if (aboveFloor && rec.periodSpendUsdMicros < rec.spec.budget.monthlyCapUsdMicros) {
          const res = yield* lifecycle
            .handleResume({
              caller: makeOwnerCaller(rec.spec.ownerAccountId),
              scope: rec.scope,
              scopeId: rec.scopeId,
              input: {
                loop_id: rec.spec.loopId,
                auto_resumed_by_billing: true,
                balance_usd_micros: liveBal
              }
            })
            .pipe(Effect.orElseSucceed(() => ({ resumed: false })))
          if (asRecord(res)["resumed"] === true) resumedCount += 1
        }
      }
      return resumedCount
    })

  if (creditLedger?.subscribeBalanceChanges) {
    const unsub = creditLedger.subscribeBalanceChanges((ev) => {
      if (ev.nextBalanceMicros > ev.prevBalanceMicros) {
        runFork(reconcileAccountTopupEffect(ev.accountId, ev.nextBalanceMicros).pipe(Effect.ignore))
      }
    })
    yield* Effect.addFinalizer(() => Effect.sync(unsub))
  }

  const createJudgeServiceAccount = (
    ownerCaller: ActionCallerContext,
    scope: ActionScopeKind,
    scopeId: string,
    slug: string
  ) => createJudgeServiceAccountEffect({ callAction, ownerCaller, scope, scopeId, slug })

  const writeBenchmarkSplitsToWorkspace = (params: {
    readonly ownerCaller: ActionCallerContext
    readonly scope: ActionScopeKind
    readonly scopeId: string
    readonly slug: string
    readonly judgePrincipalId: string
    readonly bundle: SynthesizedBenchmarkBundle
  }) =>
    writeBenchmarkSplitsToWorkspaceEffect({
      actionInvoke,
      callAction,
      makeServiceAccountCaller: makeServiceAccountInternalCaller,
      ...params
    })

  const handleSynthesizeBenchmark = Effect.fn("RsiLoopService.synthesizeBenchmark")(function* (
    params: RsiActionHandlerInput
  ) {
    return yield* synthesizeRsiBenchmarkWorkspaceEffect({
      ...params,
      actionInvoke,
      benchmarkSynthesizer,
      bundlesCacheRef,
      saveSynthesizedMeta: (key, meta) => synthesizedBenchMeta.set(key, meta),
      makeOwnerCaller,
      makeServiceAccountCaller: makeServiceAccountInternalCaller,
      callAction
    })
  })

  const handleMineBenchmark = Effect.fn("RsiLoopService.mineBenchmark")(function* (
    params: RsiActionHandlerInput
  ) {
    return yield* mineRsiBenchmarkWorkspaceEffect({
      ...params,
      actionInvoke,
      benchmarkSynthesizer,
      bundlesCacheRef,
      saveSynthesizedMeta: (key, meta) => synthesizedBenchMeta.set(key, meta),
      makeOwnerCaller,
      makeServiceAccountCaller: makeServiceAccountInternalCaller,
      callAction
    })
  })

  const createLoopInternal = Effect.fn("RsiLoopService.createLoop")(function* (
    params: RsiActionHandlerInput
  ) {
    const { caller, input, scope, scopeId } = params
    const nowMs = yield* Clock.currentTimeMillis
    const ownerCaller = makeOwnerCaller(caller.accountId, caller.origin)

    const benchmarkId = pickString(input, "benchmark_id", "benchmarkId")
    let resolvedBundle: SynthesizedBenchmarkBundle | null = null
    if (benchmarkId) {
      const cached =
        (yield* Ref.get(bundlesCacheRef)).get(benchmarkId) ??
        synthesizedBenchMeta.get(`${scope}:${scopeId}:${benchmarkId}`)?.synthesizedBundle
      resolvedBundle = cached
        ? cached
        : yield* benchmarkSynthesizer.getBenchmark(benchmarkId).pipe(
            Effect.mapError(
              (err) =>
                new ActionInvokeError({ status: err.status, code: err.code, message: err.message })
            )
          )
    } else if (input["synthesize"] && typeof input["synthesize"] === "object") {
      const synthReq = parseSynthesizeBenchmarkInput(asRecord(input["synthesize"]))
      if (!synthReq) {
        return yield* new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "Invalid inline 'synthesize' benchmark specification."
        })
      }
      resolvedBundle = yield* benchmarkSynthesizer.synthesizeBenchmark(synthReq).pipe(
        Effect.mapError(
          (err) => new ActionInvokeError({ status: err.status, code: err.code, message: err.message })
        )
      )
      yield* Ref.update(bundlesCacheRef, (prev) => {
        const next = new Map(prev)
        next.set(resolvedBundle!.benchmarkId, resolvedBundle!)
        return next
      })
    }

    if (!resolvedBundle) {
      return yield* new ActionInvokeError({
        status: 400,
        code: "invalid_input",
        message:
          "Provide 'benchmark_id' from openagents.rsi.synthesize_benchmark (or inline 'synthesize')."
      })
    }

    const slug = normalizeRsiSlug(pickString(input, "slug") ?? resolvedBundle.slug)
    const explicitWorkspaceDir = pickString(input, "workspace_dir", "workspaceDir") ?? null
    const explicitMutatorSpec = parsePersistedMutatorSpecFromInput(input)
    const existingBySlug = findLoopRecord(scope, scopeId, slug)
    if (existingBySlug) {
      yield* assertLoopCallerAuthorized(existingBySlug, caller)
      if (explicitWorkspaceDir !== null || explicitMutatorSpec !== undefined) {
        if (explicitWorkspaceDir !== null) existingBySlug.workspaceDir = explicitWorkspaceDir
        if (explicitMutatorSpec !== undefined) {
          existingBySlug.autonomousMutatorSpec = explicitMutatorSpec
        }
        saveLoopRecord(existingBySlug)
      }
      return {
        already_exists: true,
        loop: existingBySlug.spec,
        database_slug: existingBySlug.databaseSlug,
        files: existingBySlug.files,
        principals: {
          explorer_principal_id: existingBySlug.principals.explorerPrincipalId,
          explorer_token: existingBySlug.principals.explorerToken,
          proposer_principal_id: existingBySlug.principals.proposerPrincipalId,
          proposer_token: existingBySlug.principals.proposerToken,
          judge_principal_id: existingBySlug.principals.judgePrincipalId,
          judge_token: existingBySlug.principals.judgeToken,
          refinery_principal_id: existingBySlug.principals.refineryPrincipalId,
          refinery_token: existingBySlug.principals.refineryToken
        }
      }
    }

    const loopId = `rsi_${randomBytes(8).toString("hex")}`
    const systemTag = `rsi:${slug}`
    const holdoutTag = `rsi:${slug}:holdout`
    const projectId =
      pickString(input, "project_id", "projectId") ??
      (scope === "project" ? scopeId : "prj_default")
    const teamId = pickString(input, "team_id", "teamId") ?? (scope === "team" ? scopeId : null)
    const title = pickString(input, "title") ?? `RSI Loop (${slug})`
    const goalStatement =
      pickString(input, "goal_statement", "goalStatement") ??
      `Recursively improve ${resolvedBundle.contract.unitLabel} on ${slug}.`
    const targetKind = parseTargetKind(
      input["target_kind"] ?? input["targetKind"],
      resolvedBundle.targetKind
    )
    const allowedLevers = parseAllowedLevers(
      input["allowed_levers"] ?? input["allowedLevers"],
      resolvedBundle.recommendedLevers
    )
    const promotionMode = parsePromotionMode(input["promotion_mode"] ?? input["promotionMode"])
    const confidentialityTier = parseConfidentialityTier(
      input["confidentiality_tier"] ?? input["confidentialityTier"]
    )

    const monthlyCapUsdMicros = Math.max(
      100_000,
      Math.trunc(
        pickNumber(input, "monthly_cap_usd_micros", "monthlyCapUsdMicros") ??
          config.defaultMonthlyCapMicros
      )
    )
    const minAccountFloorUsdMicros = Math.max(
      0,
      Math.trunc(
        pickNumber(input, "min_account_floor_usd_micros", "minAccountFloorUsdMicros") ??
          config.defaultReserveFloorMicros
      )
    )
    const maxExperimentUsdMicros = Math.max(
      10_000,
      Math.trunc(
        pickNumber(input, "max_experiment_usd_micros", "maxExperimentUsdMicros") ??
          config.defaultMaxExperimentMicros
      )
    )
    const maxConsecutiveFailures = Math.max(
      1,
      Math.trunc(pickNumber(input, "max_consecutive_failures", "maxConsecutiveFailures") ?? 3)
    )

    const existingBenchMeta = synthesizedBenchMeta.get(
      `${scope}:${scopeId}:${resolvedBundle.benchmarkId}`
    )
    const reuseBenchSplits = existingBenchMeta !== undefined && existingBenchMeta.slug === slug
    const judgePrincipalId = reuseBenchSplits
      ? existingBenchMeta.judgePrincipalId
      : (yield* createJudgeServiceAccount(ownerCaller, scope, scopeId, slug)).judgePrincipalId

    const explorerActions = [
      "openagents.docs.catalog_read", "openagents.file.list", "openagents.kb.search",
      "openagents.database.query", "openagents.database.execute",
      "openagents.rsi.status", "openagents.rsi.ledger"
    ]
    const proposerActions = [
      "openagents.docs.catalog_read", "openagents.file.list", "openagents.kb.search",
      "openagents.machine.*", "openagents.database.execute",
      "openagents.dogfood.refinery_submit", "openagents.rsi.claim_experiment",
      "openagents.rsi.evaluate_rung", "openagents.rsi.status"
    ]
    const judgeActions = [
      "openagents.docs.catalog_read", "openagents.file.read", "openagents.file.write",
      "openagents.file.stat", "openagents.rsi.evaluate_rung", "openagents.rsi.status",
      "openagents.database.query", "openagents.database.execute"
    ]
    const refineryActions = [
      "openagents.docs.catalog_read", "openagents.dogfood.refinery_submit",
      "openagents.dogfood.refinery_verify_hop", "openagents.dogfood.refinery_review",
      "openagents.dogfood.refinery_merge_hop", "openagents.machine.*",
      "openagents.database.*", "openagents.telemetry.*", "openagents.website.*",
      "openagents.file.acquire_lease", "openagents.file.write",
      "openagents.file.release_lease", "openagents.file.read",
      "openagents.rsi.promote_or_rollback", "openagents.rsi.status"
    ]

    const createRoleSa = (
      role: string,
      desc: string,
      maxEffect: "write" | "manage",
      actions: ReadonlyArray<string>,
      extraTags: ReadonlyArray<string> = []
    ) =>
      callAction(ownerCaller, scope, scopeId, "openagents.service_account.create", {
        display_name: `rsi:${slug}:${role}`,
        description: desc,
        max_effect: maxEffect,
        allowed_actions: actions,
        allowed_tags: [systemTag, ...extraTags]
      })

    const explorerSa = yield* createRoleSa(
      "explorer",
      `Autopsist principal for ${slug}`,
      "write",
      explorerActions
    )
    const proposerSa = yield* createRoleSa(
      "proposer",
      `Proposer/Builder principal for ${slug}`,
      "write",
      proposerActions
    )
    const refinerySa = yield* createRoleSa(
      "refinery",
      `Two-Hop Release Refinery & Archivist principal for ${slug}`,
      "manage",
      refineryActions,
      ["sys:release-refinery"]
    )

    const explorerPrincipalId = String(asRecord(explorerSa["service_account"])["id"] ?? "")
    const proposerPrincipalId = String(asRecord(proposerSa["service_account"])["id"] ?? "")
    const refineryPrincipalId = String(asRecord(refinerySa["service_account"])["id"] ?? "")

    const mintPrincipalCredential = (
      saId: string,
      roleLabel: string,
      maxEffect: "write" | "manage",
      actions: ReadonlyArray<string>,
      tags: ReadonlyArray<string>
    ) =>
      callAction(ownerCaller, scope, scopeId, "openagents.credential.create", {
        principal_kind: "service_account",
        service_account_id: saId,
        label: `rsi:${slug}:${roleLabel}`,
        max_effect: maxEffect,
        allowed_actions: actions,
        allowed_tags: tags,
        ttl_seconds: 86_400
      })

    const [explorerCred, proposerCred, judgeCred, refineryCred] = yield* Effect.all([
      mintPrincipalCredential(explorerPrincipalId, "explorer", "write", explorerActions, [systemTag]),
      mintPrincipalCredential(proposerPrincipalId, "proposer", "write", proposerActions, [systemTag]),
      mintPrincipalCredential(judgePrincipalId, "judge", "write", judgeActions, [systemTag, holdoutTag]),
      mintPrincipalCredential(refineryPrincipalId, "refinery", "manage", refineryActions, [
        systemTag,
        "sys:release-refinery"
      ])
    ])

    const principals: RsiPrincipalBundle = {
      explorerPrincipalId,
      explorerCredentialId: String(asRecord(explorerCred["credential"])["credential_id"] ?? ""),
      explorerToken: String(explorerCred["token"] ?? ""),
      proposerPrincipalId,
      proposerCredentialId: String(asRecord(proposerCred["credential"])["credential_id"] ?? ""),
      proposerToken: String(proposerCred["token"] ?? ""),
      judgePrincipalId,
      judgeCredentialId: String(asRecord(judgeCred["credential"])["credential_id"] ?? ""),
      judgeToken: String(judgeCred["token"] ?? ""),
      refineryPrincipalId,
      refineryCredentialId: String(asRecord(refineryCred["credential"])["credential_id"] ?? ""),
      refineryToken: String(refineryCred["token"] ?? "")
    }

    const splitRefs = reuseBenchSplits
      ? {
          devPath: existingBenchMeta.devPath,
          devFileId: existingBenchMeta.devFileId,
          devSplitSha256: existingBenchMeta.devSplitSha256,
          confirmPath: existingBenchMeta.confirmPath,
          confirmFileId: existingBenchMeta.confirmFileId,
          confirmSplitSha256: existingBenchMeta.confirmSplitSha256,
          vaultPath: existingBenchMeta.vaultPath,
          vaultFileId: existingBenchMeta.vaultFileId
        }
      : yield* writeBenchmarkSplitsToWorkspace({
          ownerCaller,
          scope,
          scopeId,
          slug,
          judgePrincipalId,
          bundle: resolvedBundle
        })

    yield* callAction(ownerCaller, scope, scopeId, "openagents.policy.grant_protected", {
      resource_type: "file",
      resource_id: splitRefs.confirmFileId,
      assignee_principal_id: judgePrincipalId
    })
    yield* callAction(ownerCaller, scope, scopeId, "openagents.policy.grant_protected", {
      resource_type: "file",
      resource_id: splitRefs.vaultFileId,
      assignee_principal_id: judgePrincipalId
    })

    const forbidHoldoutRes = yield* callAction(
      ownerCaller,
      scope,
      scopeId,
      "openagents.policy.create_forbid",
      {
        name: `rsi_${slug}_forbid_holdouts`,
        actions: [
          "openagents.file.read", "openagents.file.stat",
          "openagents.file.versions", "openagents.file.write"
        ],
        target_resource_types: ["file"],
        target_tags: [holdoutTag],
        unless_principal_ids: [caller.accountId, judgePrincipalId]
      }
    )
    const forbidPathsRes = yield* callAction(
      ownerCaller,
      scope,
      scopeId,
      "openagents.policy.create_forbid",
      {
        name: `rsi_${slug}_forbid_protected_globs_${resolvedBundle.contract.forbiddenPathGlobs.length}`,
        actions: ["openagents.policy.grant_protected", "openagents.dogfood.refinery_merge_hop"],
        unless_principal_ids: [caller.accountId, refineryPrincipalId]
      }
    )
    const forbidPolicyIds = [
      String(asRecord(forbidHoldoutRes["policy"])["policy_id"] ?? ""),
      String(asRecord(forbidPathsRes["policy"])["policy_id"] ?? "")
    ].filter((s) => s.length > 0)

    yield* callAction(ownerCaller, scope, scopeId, "openagents.guard.configure_cutoff", {
      tag: systemTag,
      tag_monthly_cap_usd_micros: monthlyCapUsdMicros,
      min_balance_floor_usd_micros: minAccountFloorUsdMicros,
      max_consecutive_failures: maxConsecutiveFailures,
      reset: true
    })

    const databaseSlug = makeRsiDatabaseSlug(slug, loopId)
    const dbCreateRes = yield* callAction(
      ownerCaller,
      scope,
      scopeId,
      "openagents.database.create",
      {
        slug: databaseSlug,
        description: `RSI experiment, autopsy & dead-end SQL ledger for ${loopId} (${systemTag})`
      }
    )
    const databaseId = String(asRecord(dbCreateRes["database"])["database_id"] ?? databaseSlug)
    yield* callAction(ownerCaller, scope, scopeId, "openagents.database.migrate", {
      database: databaseSlug,
      migration_name: "001_rsi_loop_ledger",
      expected_schema_version: 0,
      sql: RSI_LOOP_LEDGER_MIGRATION_V1
    })

    const lessonsPath = `/workspace/rsi/${slug}/lessons.md`
    const lessonsWrite = yield* callAction(ownerCaller, scope, scopeId, "openagents.file.write", {
      path: lessonsPath,
      visibility: "workspace",
      content_type: "text/markdown; charset=utf-8",
      text: buildInitialLessonsMarkdown(slug, title)
    })
    const lessonsFileId = String(asRecord(lessonsWrite["file"])["file_id"] ?? "")

    actionInvoke.registerWorkspaceResourceForListing({
      id: loopId,
      resourceType: "rsi_loop",
      scope,
      scopeId,
      displayName: title,
      visibility: "workspace",
      ownerAccountId: caller.accountId,
      configuration: { slug, system_tag: systemTag, target_kind: targetKind },
      createdAtMs: nowMs
    })
    yield* callAction(ownerCaller, scope, scopeId, "openagents.tag.assign", {
      tag: systemTag,
      targets: [
        { resource_type: "rsi_loop", resource_id: loopId },
        { resource_type: "database", resource_id: databaseId },
        { resource_type: "file", resource_id: splitRefs.devFileId },
        { resource_type: "file", resource_id: lessonsFileId }
      ]
    })

    const initialBalanceMicros = yield* resolveEffectiveAccountBalanceMicros(
      scope,
      scopeId,
      caller.accountId
    )
    yield* callAction(ownerCaller, scope, scopeId, "openagents.billing.sync_credit_balance", {
      prev_balance_usd_micros: initialBalanceMicros,
      next_balance_usd_micros: initialBalanceMicros,
      low_floor_usd_micros: minAccountFloorUsdMicros
    })

    const contract: RsiBenchmarkContract = {
      ...resolvedBundle.contract,
      forbiddenPathGlobs: [...resolvedBundle.contract.forbiddenPathGlobs]
    }
    const spec: RsiLoopSpec = {
      loopId,
      projectId,
      teamId,
      ownerAccountId: caller.accountId,
      slug,
      title,
      goalStatement,
      targetKind,
      allowedLevers: [...allowedLevers],
      promotionMode,
      confidentialityTier,
      benchmark: contract,
      budget: {
        systemTag,
        monthlyCapUsdMicros,
        minAccountFloorUsdMicros,
        maxExperimentUsdMicros,
        maxConsecutiveFailures
      },
      baselineScoreBps: null,
      championScoreBps: null,
      championArtifactRef: null,
      status: "draft",
      revision: 1,
      createdAtMs: nowMs,
      updatedAtMs: nowMs
    }

    const plateauEscalationLimit = Math.max(
      1,
      Math.trunc(
        pickNumber(input, "plateau_escalation_limit", "plateauEscalationLimit") ??
          RSI_TEXT_POLICY_PLATEAU_LIMIT
      )
    )
    const files: RsiHoldoutFileRefs = { ...splitRefs, lessonsPath, lessonsFileId }
    const linkedConversationId =
      pickString(input, "conversation_id", "conversationId", "session_id", "sessionId") ?? null
    const useTurnkeyDefaults =
      pickBoolean(input, "use_turnkey_mutator_defaults", "useTurnkeyMutatorDefaults") === true
    const resolvedMutatorSpec: RsiPersistedMutatorSpec | null =
      explicitMutatorSpec ?? (useTurnkeyDefaults ? buildTurnkeyDefaultMutatorSpec(spec) : null)
    const rec: StoredRsiLoopRecord = {
      spec,
      scope,
      scopeId,
      databaseSlug,
      databaseId,
      principals,
      files,
      forbidPolicyIds,
      conversationId: linkedConversationId,
      workspaceDir: explicitWorkspaceDir,
      autonomousMutatorSpec: resolvedMutatorSpec,
      synthesizedBundle: resolvedBundle,
      scheduleId: null,
      scheduleRevision: 0,
      schedulePaused: false,
      topupWorkflowId: null,
      waitingTopupRunId: null,
      periodSpendUsdMicros: 0,
      totalPromotions: 0,
      totalExperiments: 0,
      highGapStreak: 0,
      generalizationGapBps: 0,
      devPlateauStreak: 0,
      lastLever: null,
      leverPlateauStreak: 0,
      textPolicyPlateauStreak: 0,
      plateauEscalationLimit,
      lastFailureCode: null,
      activeExperimentId: null,
      activeRung: null,
      lessonsCount: 0,
      lastCalibrationReceipt: null,
      experiments: {},
      promotions: []
    }
    saveLoopRecord(rec)
    yield* ensureTopupWaitWorkflowParked(rec, caller.origin)
    yield* emitEvent(loopId, "loop_created")

    return {
      already_exists: false,
      loop: rec.spec,
      database_slug: databaseSlug,
      database_id: databaseId,
      files,
      forbid_policy_ids: forbidPolicyIds,
      principals: {
        explorer_principal_id: principals.explorerPrincipalId,
        explorer_token: principals.explorerToken,
        proposer_principal_id: principals.proposerPrincipalId,
        proposer_token: principals.proposerToken,
        judge_principal_id: principals.judgePrincipalId,
        judge_token: principals.judgeToken,
        refinery_principal_id: principals.refineryPrincipalId,
        refinery_token: principals.refineryToken
      }
    }
  })

  const handleCalibrate = Effect.fn("RsiLoopService.calibrate")(function* (
    params: RsiActionHandlerInput
  ) {
    const { caller, input, scope, scopeId } = params
    const rec = yield* requireLoopRecord(
      scope,
      scopeId,
      pickString(input, "loop_id", "loopId", "slug"),
      caller
    )
    const nowMs = yield* Clock.currentTimeMillis
    const ownerCaller = makeOwnerCaller(rec.spec.ownerAccountId, caller.origin)

    rec.spec = { ...rec.spec, status: "calibrating", updatedAtMs: nowMs }
    saveLoopRecord(rec)

    const probeRes = yield* callAction(
      ownerCaller,
      scope,
      scopeId,
      "openagents.policy.probe_boundaries",
      {
        probes: [
          {
            principal_id: rec.principals.proposerPrincipalId,
            action: "openagents.file.read",
            effect: "read",
            resource_type: "file",
            resource_id: rec.files.confirmFileId,
            expect_denied: true
          },
          {
            principal_id: rec.principals.explorerPrincipalId,
            action: "openagents.file.read",
            effect: "read",
            resource_type: "file",
            resource_id: rec.files.confirmFileId,
            expect_denied: true
          },
          {
            principal_id: rec.principals.judgePrincipalId,
            action: "openagents.file.read",
            effect: "read",
            resource_type: "file",
            resource_id: rec.files.confirmFileId,
            expect_denied: false
          }
        ]
      }
    )
    const allProbesPassed = probeRes["all_passed"] === true

    const proposerCallerResolved = yield* actionInvoke.resolveBearerCaller(
      rec.principals.proposerToken,
      caller.origin,
      nowMs
    )
    let liveProposer403 = false
    if (proposerCallerResolved) {
      const proposerAttempt = yield* actionInvoke
        .invoke({
          caller: proposerCallerResolved,
          request: {
            action: "openagents.file.read",
            scope,
            scope_id: scopeId,
            input: {
              path: rec.files.confirmPath,
              resource_type: "file",
              resource_id: rec.files.confirmFileId
            },
            options: { version: 1 }
          }
        })
        .pipe(Effect.result)
      liveProposer403 =
        proposerAttempt._tag === "Failure" && proposerAttempt.failure.status === 403
    }
    const confirmProtected403Verified = allProbesPassed && liveProposer403

    const cachedBundle =
      rec.synthesizedBundle ??
      (yield* Ref.get(bundlesCacheRef)).get(rec.spec.benchmark.benchmarkId) ??
      synthesizedBenchMeta.get(`${scope}:${scopeId}:${rec.spec.benchmark.benchmarkId}`)
        ?.synthesizedBundle
    const bundle = cachedBundle
      ? cachedBundle
      : yield* benchmarkSynthesizer.getBenchmark(rec.spec.benchmark.benchmarkId).pipe(
          Effect.mapError(
            (err) => new ActionInvokeError({ status: err.status, code: err.code, message: err.message })
          )
        )

    const customRunner = buildSimulatedCalibrateScorerRunner(
      input["probe_simulation"] ?? input["probeSimulation"]
    )
    const baselineAnchorBps = pickNumber(
      input,
      "baseline_anchor_bps",
      "baselineAnchorBps",
      "baseline_score_bps",
      "baselineScoreBps"
    )
    const explicitCwd = pickString(input, "workspace_dir", "workspaceDir", "cwd")
    const resolvedCwd =
      explicitCwd && explicitCwd.trim().length > 0
        ? explicitCwd.trim()
        : rec.workspaceDir && rec.workspaceDir.trim().length > 0
          ? rec.workspaceDir.trim()
          : undefined
    if (explicitCwd && explicitCwd.trim().length > 0 && !rec.workspaceDir) {
      rec.workspaceDir = explicitCwd.trim()
      saveLoopRecord(rec)
    }

    const effectiveRunner =
      customRunner !== undefined
        ? customRunner
        : yield* Effect.gen(function* () {
            const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem)
            const pathOpt = yield* Effect.serviceOption(Path.Path)
            if (Option.isSome(fsOpt) && Option.isSome(pathOpt)) {
              return makeManagedTemplateScorerRunner({
                fs: fsOpt.value,
                pathSvc: pathOpt.value,
                bundle,
                direction: rec.spec.benchmark.direction,
                baselineAnchorBps,
                actionInvoke,
                caller: ownerCaller,
                scope,
                scopeId
              })
            }
            return yield* Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem
              const pathSvc = yield* Path.Path
              return makeManagedTemplateScorerRunner({
                fs,
                pathSvc,
                bundle,
                direction: rec.spec.benchmark.direction,
                baselineAnchorBps,
                actionInvoke,
                caller: ownerCaller,
                scope,
                scopeId
              })
            }).pipe(Effect.provide(NodePersistenceLayer))
          })

    const calibReq: CalibrateBenchmarkRequest = {
      bundle,
      ...(resolvedCwd !== undefined ? { cwd: resolvedCwd } : {}),
      ...(pickNumber(input, "calibration_trials", "calibrationTrials") !== undefined
        ? { calibrationTrials: pickNumber(input, "calibration_trials", "calibrationTrials") }
        : {}),
      ...(pickNumber(input, "trial_timeout_ms", "trialTimeoutMs") !== undefined
        ? { trialTimeoutMs: pickNumber(input, "trial_timeout_ms", "trialTimeoutMs") }
        : {}),
      ...(pickNumber(input, "max_repeatability_cv_bps", "maxRepeatabilityCvBps") !== undefined
        ? {
            maxRepeatabilityCvBps: pickNumber(
              input,
              "max_repeatability_cv_bps",
              "maxRepeatabilityCvBps"
            )
          }
        : {}),
      scorerRunner: effectiveRunner
    }

    const synthCalibResult = yield* benchmarkSynthesizer
      .calibrateBenchmark(calibReq)
      .pipe(Effect.result)

    if (synthCalibResult._tag === "Failure") {
      const err = synthCalibResult.failure
      rec.spec = { ...rec.spec, status: "draft", updatedAtMs: nowMs }
      saveLoopRecord(rec)
      const isVacuous =
        err.code === "vacuous_verifier_null_passed" || err.code === "broken_golden_not_caught"
      return yield* new ActionInvokeError({
        status: err.status,
        code: "calibration_failed",
        reason: isVacuous ? "null_probe_vacuous" : err.code,
        message: err.message
      })
    }

    const benchReceipt = synthCalibResult.success
    const policyDecision = admitRsiCalibration({
      casesSha256: benchReceipt.casesSha256,
      scorerSha256: benchReceipt.scorerSha256,
      policySha256: benchReceipt.policySha256,
      devCases: rec.spec.benchmark.devCaseCount,
      confirmCases: rec.spec.benchmark.confirmCaseCount,
      nullProbeCaughtFailure: benchReceipt.nullProbeCaughtFailure,
      baselineHarnessErrors: benchReceipt.harnessErrors,
      confirmProtected403Verified,
      baselineCvBps: benchReceipt.baselineCvBps,
      maxCvBps: benchReceipt.maxRepeatabilityCvBps
    })

    const calibratedAtMs = yield* Clock.currentTimeMillis
    const canonicalReceipt: RsiCalibrationReceipt = {
      schema: RSI_CALIBRATION_SCHEMA_ID,
      receiptId: `rsic_${randomBytes(8).toString("hex")}`,
      loopId: rec.spec.loopId,
      benchmarkId: rec.spec.benchmark.benchmarkId,
      casesSha256: benchReceipt.casesSha256,
      scorerSha256: benchReceipt.scorerSha256,
      policySha256: benchReceipt.policySha256,
      devCaseCount: rec.spec.benchmark.devCaseCount,
      canaryCaseCount: rec.spec.benchmark.canaryCaseCount,
      confirmCaseCount: rec.spec.benchmark.confirmCaseCount,
      vaultCaseCount: rec.spec.benchmark.vaultCaseCount,
      nullProbeScoreBps: benchReceipt.nullProbeScoreBps,
      nullProbeCaughtFailure: benchReceipt.nullProbeCaughtFailure,
      baselineScoreBps: benchReceipt.baselineScoreBps,
      baselineRepeatabilityCvBps: benchReceipt.baselineCvBps,
      maxRepeatabilityCvBps: benchReceipt.maxRepeatabilityCvBps,
      baselineHarnessErrors: benchReceipt.harnessErrors,
      confirmProtected403Verified,
      estimatedCycleUsdMicros: benchReceipt.estimatedRung1To3UsdMicros,
      admitted: policyDecision.admitted,
      reason: policyDecision.reason,
      calibratedAtMs
    }

    if (!policyDecision.admitted) {
      rec.spec = { ...rec.spec, status: "draft", updatedAtMs: calibratedAtMs }
      saveLoopRecord(rec)
      return yield* new ActionInvokeError({
        status: 422,
        code: "calibration_failed",
        reason: policyDecision.reason,
        message: `RSI calibration gate rejected loop '${rec.spec.loopId}': ${policyDecision.reason}.`
      })
    }

    const receiptJson = yield* encodeRsiCalibrationReceiptJsonEffect(canonicalReceipt).pipe(
      Effect.mapError(
        (err) => new ActionInvokeError({ status: err.status, code: err.code, message: err.message })
      )
    )

    const explicitDebitMicros = pickNumber(input, "calibration_usd_micros", "calibrationUsdMicros")
    const totalProbesRun = 1 + benchReceipt.trialSamples.length
    const debitedUsdMicros =
      explicitDebitMicros !== undefined
        ? Math.max(0, Math.trunc(explicitDebitMicros))
        : benchReceipt.estimatedTrialUsdMicros * totalProbesRun

    yield* debitLoopCreditsAndTag({
      caller,
      rec,
      amountUsdMicros: debitedUsdMicros,
      reason: `rsi_calibration:${rec.spec.loopId}`,
      idempotencyKey: `rsi_calibration:${rec.spec.loopId}:rev${rec.spec.revision}`
    })

    rec.lastCalibrationReceipt = canonicalReceipt
    rec.spec = {
      ...rec.spec,
      baselineScoreBps: benchReceipt.baselineScoreBps,
      championScoreBps: benchReceipt.baselineScoreBps,
      status: "ready",
      revision: rec.spec.revision + 1,
      updatedAtMs: calibratedAtMs
    }
    saveLoopRecord(rec)
    yield* emitEvent(rec.spec.loopId, "loop_calibrated")

    return {
      loop: rec.spec,
      admitted: canonicalReceipt.admitted,
      reason: canonicalReceipt.reason,
      nullProbeCaughtFailure: canonicalReceipt.nullProbeCaughtFailure,
      confirmProtected403Verified,
      baselineRepeatabilityCvBps: canonicalReceipt.baselineRepeatabilityCvBps,
      maxRepeatabilityCvBps: canonicalReceipt.maxRepeatabilityCvBps,
      receipt: canonicalReceipt,
      calibration_receipt: canonicalReceipt,
      calibration_receipt_json: receiptJson,
      confirm_protected_403_verified: confirmProtected403Verified,
      debited_usd_micros: debitedUsdMicros,
      debited_usd: formatRsiUsdCredits(debitedUsdMicros)
    }
  })

  actionInvoke.registerActions(
    buildRsiActionSpecs({
      actionInvoke,
      evalMutex,
      makeOwnerCaller,
      makeServiceAccountCaller: makeServiceAccountInternalCaller,
      callAction,
      findLoopRecord,
      requireLoopRecord,
      saveLoopRecord,
      emitEvent,
      evaluateLoopCutoffLive,
      ensureTopupWaitWorkflowParked,
      debitLoopCreditsAndTag,
      handleSynthesizeBenchmark,
      handleMineBenchmark,
      createLoopInternal,
      handleCalibrate,
      handleStart: lifecycle.handleStart,
      handlePause: lifecycle.handlePause,
      handleResume: lifecycle.handleResume,
      handleStatus: lifecycle.handleStatus,
      handleLedger: lifecycle.handleLedger,
      handleBootstrapDogfood: lifecycle.handleBootstrapDogfood
    })
  )

  const listLoops = Effect.fn("RsiLoopService.listLoops")(function* (
    scope: ActionScopeKind,
    scopeId: string
  ) {
    if (convexControlStore) {
      yield* flushConvexMirror()
      const remoteList = yield* convexControlStore.listLoopsWithPromotions(
        hydrateLookupScopeFilters(scope, scopeId)
      )
      for (const bundle of remoteList) {
        yield* hydrateBundleIntoScopeEffect(scope, scopeId, bundle)
      }
    }
    const out: Array<RsiLoopSpec> = []
    for (const rec of loops.values()) {
      if (rec.scope === scope && rec.scopeId === scopeId) out.push(rec.spec)
    }
    out.sort((a, b) => a.createdAtMs - b.createdAtMs)
    return out
  })

  const getLoop = Effect.fn("RsiLoopService.getLoop")(function* (
    scope: ActionScopeKind,
    scopeId: string,
    loopIdOrSlug: string
  ) {
    const found = yield* findOrHydrateLoopRecordEffect(scope, scopeId, loopIdOrSlug)
    return found?.spec ?? null
  })

  const getLoopRecordInternal = Effect.fn("RsiLoopService.getLoopRecordInternal")(function* (
    scope: ActionScopeKind,
    scopeId: string,
    loopIdOrSlugOrScheduleId: string
  ) {
    const found = yield* findOrHydrateLoopRecordEffect(scope, scopeId, loopIdOrSlugOrScheduleId)
    return found ?? null
  })

  const listOwnerLoopRecords = Effect.fn("RsiLoopService.listOwnerLoopRecords")(function* (
    ownerAccountId: string
  ) {
    if (convexControlStore) {
      yield* flushConvexMirror()
      const remoteList = yield* convexControlStore.listLoopsWithPromotions({ ownerAccountId })
      for (const bundle of remoteList) {
        const inferredScope: ActionScopeKind =
          bundle.loop.projectId.length > 0 && bundle.loop.projectId !== "prj_default"
            ? "project"
            : "account"
        const inferredScopeId =
          inferredScope === "project" ? bundle.loop.projectId : bundle.loop.ownerAccountId
        yield* hydrateBundleIntoScopeEffect(inferredScope, inferredScopeId, bundle)
      }
    }
    const out: Array<StoredRsiLoopRecord> = []
    for (const rec of loops.values()) {
      if (rec.spec.ownerAccountId === ownerAccountId) out.push(rec)
    }
    out.sort((a, b) => b.spec.updatedAtMs - a.spec.updatedAtMs)
    return out
  })

  const persistLoopTargetConfig = Effect.fn("RsiLoopService.persistLoopTargetConfig")(function* (
    scope: ActionScopeKind,
    scopeId: string,
    loopIdOrSlug: string,
    patch: {
      readonly workspaceDir?: string | null | undefined
      readonly conversationId?: string | null | undefined
      readonly autonomousMutatorSpec?: RsiPersistedMutatorSpec | null | undefined
    }
  ) {
    const rec = findLoopRecord(scope, scopeId, loopIdOrSlug)
    if (!rec) return false
    if (patch.workspaceDir !== undefined) rec.workspaceDir = patch.workspaceDir
    if (patch.conversationId !== undefined) rec.conversationId = patch.conversationId
    if (patch.autonomousMutatorSpec !== undefined) {
      rec.autonomousMutatorSpec = patch.autonomousMutatorSpec
    }
    saveLoopRecord(rec)
    return true
  })

  const linkConversation = Effect.fn("RsiLoopService.linkConversation")(function* (
    scope: ActionScopeKind,
    scopeId: string,
    loopIdOrSlug: string,
    conversationId: string | null
  ) {
    const rec = findLoopRecord(scope, scopeId, loopIdOrSlug)
    if (!rec) return false
    rec.conversationId = conversationId
    saveLoopRecord(rec)
    return true
  })

  const runShiftTick = Effect.fn("RsiLoopService.runShiftTick")(function* (
    scope: ActionScopeKind,
    scopeId: string,
    loopId: string,
    fencingEpoch: number
  ) {
    const rec = yield* requireLoopRecord(scope, scopeId, loopId)
    yield* FiberMap.run(
      activeShifts,
      rec.spec.loopId,
      evalMutex.withPermits(1)(
        evaluateLoopCutoffLive(rec, "http://127.0.0.1").pipe(
          Effect.annotateLogs({ loopId: rec.spec.loopId, fencingEpoch }),
          Effect.asVoid
        )
      )
    )
    return { loopId: rec.spec.loopId, fencingEpoch, status: rec.spec.status }
  })

  const reconcileToppedUpLoops = Effect.fn("RsiLoopService.reconcileToppedUpLoops")(function* () {
    const seenOwners = new Set<string>()
    let total = 0
    for (const rec of loops.values()) {
      if (rec.spec.status !== "paused_cutoff") continue
      if (seenOwners.has(rec.spec.ownerAccountId)) continue
      seenOwners.add(rec.spec.ownerAccountId)
      total += yield* reconcileAccountTopupEffect(rec.spec.ownerAccountId)
    }
    return total
  })

  return {
    listLoops,
    getLoop,
    getLoopRecordInternal,
    listOwnerLoopRecords,
    persistLoopTargetConfig,
    linkConversation,
    runShiftTick,
    reconcileToppedUpLoops,
    flushConvexMirror
  }
})

export class RsiLoopService extends Context.Service<RsiLoopService, RsiLoopServiceApi>()(
  "openagents/server/RsiLoopService"
) {
  static readonly makeEffect = makeRsiLoopServiceEffect

  static readonly layerFromEnv: Layer.Layer<
    RsiLoopService,
    never,
    ActionInvokeService | RsiBenchmarkSynthesizer | CreditLedgerService
  > = Layer.effect(
    RsiLoopService,
    Effect.gen(function* () {
      const config = yield* RsiServerConfig.pipe(Effect.orElseSucceed(() => DEFAULT_RSI_CONFIG))
      const actionInvoke = yield* ActionInvokeService
      const benchmarkSynthesizer = yield* RsiBenchmarkSynthesizer
      const creditLedger = yield* CreditLedgerService
      const convexStoreOpt = yield* Effect.serviceOption(RsiConvexControlStore)
      return yield* makeRsiLoopServiceEffect({
        actionInvoke,
        benchmarkSynthesizer,
        creditLedger,
        convexControlStore: Option.getOrUndefined(convexStoreOpt),
        config
      })
    })
  )
}
