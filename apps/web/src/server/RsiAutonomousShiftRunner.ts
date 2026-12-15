/**
 * OpenAgents RSI Phase R7 — Self-Driving `RsiAutonomousShiftRunner` (`#14594`).
 *
 * Coordinates per-loop `Semaphore.make(1)` serialization, single-leader `fencingEpoch` due-schedule
 * execution from `SubstrateSchedulerDaemon`, `openagents.rsi.run_shift@v1` Action Bus dispatch,
 * and Stages 1–5 of each autonomous hillclimbing shift (delegating Rung 0..3 & Refinery/Chat
 * streaming to `./rsiShiftStages.ts`).
 *
 * Strict Effect v4.2.0 (`0` `console.*`, `0` `Date.now()`, `0` `fs.*Sync`, `0` raw `fetch`,
 * `0` `*Unsafe`, `0` `new Promise`, `0` `setTimeout`/`setInterval`, `0` `JSON.parse`).
 */
import os from "node:os"
import {
  Clock,
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Semaphore
} from "effect"
import {
  type ActionScopeKind,
  RSI_CONFIGURE_MUTATOR_ACTION,
  RSI_RUN_SHIFT_ACTION
} from "@openagentsinc/shared/action-catalog.ts"
import type { CutoffDecisionKind } from "@openagentsinc/shared/autonomous-substrate.ts"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import {
  admitRsiCandidateMutation,
  evaluateRsiBudgetGate,
  type RsiFailureCode,
  type RsiLeverKind
} from "@openagentsinc/shared/rsi-service.ts"
import {
  type ActionCallerContext,
  ActionInvokeError,
  ActionInvokeService,
  type ActionInvokeServiceApi
} from "./ActionInvokeService.ts"
import {
  BehavioralSurgeryMarketplaceService,
  type BehavioralSurgeryMarketplaceServiceApi
} from "./BehavioralSurgeryMarketplaceService.ts"
import {
  type OaFleetRouter,
  SharedOaFleetRouterService
} from "./lib/oaFleetRouter.ts"
import { CreditLedgerService, type CreditLedgerServiceApi } from "./CreditLedgerService.ts"
import {
  canonicalJsonString,
  RsiBenchmarkSynthesizer,
  type RsiBenchmarkSynthesizerApi,
  type RsiScorerRunnerApi,
  type RsiSynthesizedCase,
  sha256Hex
} from "./RsiBenchmarkSynthesizer.ts"
import {
  RsiLlmPrincipalEngine,
  type RsiLlmPrincipalEngineApi,
  resolveRsiModelFamily
} from "./RsiLlmPrincipalEngine.ts"
import {
  makeManagedTemplateScorerRunner,
  type RsiLlmRubricJudgeHook
} from "./RsiManagedTemplateScorer.ts"
import { RsiLoopService, type RsiLoopServiceApi } from "./RsiLoopService.ts"
import {
  parsePersistedMutatorSpecFromInput,
  reconstructTargetConfigFromLoopRecord,
  targetConfigToPersistedMutatorSpec,
  toRuntimeLoraEscalation
} from "./rsiAutonomousMutatorStore.ts"
import { resolveRecommendedLeverWithPlateau } from "./rsiDseInvariants.ts"
import {
  assertLoopCallerAuthorized,
  pickBoolean,
  pickNumber,
  pickString,
  type StoredRsiLoopRecord
} from "./rsiLoopState.ts"
import { validateDseCandidateInvariants } from "./rsiReanchorFitter.ts"
import {
  makeDefaultRsiCandidateMutator,
  restoreWorkspaceSnapshot,
  type RsiCandidateMutator,
  type RsiLoopShiftTargetConfig,
  RsiShiftMutationError
} from "./rsiShiftMutators.ts"
import {
  appendCutoffChatTurnOnceEffect,
  decodeCaseArrayOption,
  executeShiftStages4And5Effect,
  parseInlineCandidateRecipes,
  type RsiShiftOutcomeKind,
  type RsiShiftRunReport
} from "./rsiShiftStages.ts"
import { SessionEventStore, type SessionEventStoreApi } from "./SessionEventStore.ts"

export type { RsiShiftOutcomeKind, RsiShiftRunReport }

const DEFAULT_SHIFT_TIMEOUT_MS = 120_000
const MAX_SHIFT_TIMEOUT_MS = 900_000

export interface RsiRunShiftRequest {
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly loopIdOrSlug: string
  readonly caller?: ActionCallerContext | undefined
  readonly shiftIdempotencyKey?: string | undefined
  readonly fencingEpoch?: number | undefined
  readonly conversationId?: string | undefined
  readonly workspaceDir?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly callerOrigin?: string | undefined
  readonly suppressAutoChatTurn?: boolean | undefined
  readonly explicitRefineryReviewerModel?: string | undefined
  readonly githubRepo?: string | undefined
  readonly targetConfigOverride?: Partial<RsiLoopShiftTargetConfig> | undefined
}

export interface RsiAutonomousShiftRunnerApi {
  readonly configureLoopTarget: (
    scope: ActionScopeKind,
    scopeId: string,
    loopIdOrSlug: string,
    config: RsiLoopShiftTargetConfig
  ) => Effect.Effect<void>
  readonly runShift: (
    request: RsiRunShiftRequest
  ) => Effect.Effect<RsiShiftRunReport, ActionInvokeError>
  readonly runDueScheduleIfRsi: (params: {
    readonly scope: ActionScopeKind
    readonly scopeId: string
    readonly scheduleId: string
    readonly scheduleName: string
    readonly fencingEpoch: number
  }) => Effect.Effect<RsiShiftRunReport | null>
  readonly reconcileToppedUpLoops?: () => Effect.Effect<number>
}

export interface MakeRsiAutonomousShiftRunnerDeps {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly rsiLoops: RsiLoopServiceApi
  readonly benchmarkSynthesizer: RsiBenchmarkSynthesizerApi
  readonly fs: FileSystem.FileSystem
  readonly pathSvc: Path.Path
  readonly creditLedger?: CreditLedgerServiceApi | undefined
  readonly sessionEvents?: SessionEventStoreApi | undefined
  readonly surgeryMarketplace?: BehavioralSurgeryMarketplaceServiceApi | undefined
  readonly fleetRouter?: OaFleetRouter | undefined
  readonly scorerRunner?: RsiScorerRunnerApi | undefined
  readonly llmRubricJudge?: RsiLlmRubricJudgeHook | undefined
  readonly llmPrincipalEngine?: RsiLlmPrincipalEngineApi | undefined
  readonly defaultMutator?: RsiCandidateMutator | undefined
  readonly maxConcurrentEvalShifts?: number | undefined
}

const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {}

const makeOwnerCaller = (ownerAccountId: string, origin = "http://127.0.0.1"): ActionCallerContext => ({
  accountId: ownerAccountId,
  kind: "person",
  label: `rsi-shift-owner:${ownerAccountId}`,
  sessionId: `ses_rsi_shift_owner_${ownerAccountId}`,
  scopes: ["mcp:read", "mcp:write", "mcp:admin"],
  origin
})

const makeServiceAccountFallbackCaller = (
  principalId: string,
  label: string,
  origin = "http://127.0.0.1"
): ActionCallerContext => ({
  accountId: principalId,
  kind: "service_account",
  label,
  sessionId: `ses_rsi_shift_sa_${principalId}`,
  scopes: ["mcp:read", "mcp:write"],
  origin
})

const inferExplorerFailureTaxonomy = (
  rec: StoredRsiLoopRecord,
  deadEndRows: ReadonlyArray<Readonly<Record<string, unknown>>>
): { readonly failureCode: RsiFailureCode; readonly firstBadSeq: number } => {
  if (rec.lastFailureCode !== null) {
    const latestSeq =
      typeof deadEndRows[0]?.["first_bad_seq"] === "number"
        ? Math.max(1, Math.trunc(deadEndRows[0]["first_bad_seq"] as number))
        : 1
    return { failureCode: rec.lastFailureCode, firstBadSeq: latestSeq }
  }
  switch (rec.spec.targetKind) {
    case "codebase":
      return { failureCode: "F4_TOOL_GRAMMAR_TRUNC", firstBadSeq: 1 }
    case "company_operator":
    case "support_ops":
      return { failureCode: "F1_PREMISE_DRIFT", firstBadSeq: 1 }
    case "browser_workflow":
      return { failureCode: "F9_DOMAIN_TOOLCHAIN_GAP", firstBadSeq: 1 }
    case "model_surgery":
      return { failureCode: "F3_EXACT_CALC_CFG", firstBadSeq: 1 }
    default:
      return { failureCode: "F5_EPOCH_MEMORY_LOSS", firstBadSeq: 1 }
  }
}

const IGNORED_WORKSPACE_SCAN_DIRS = new Set([
  ".git",
  "node_modules",
  ".openagents",
  "dist",
  "build",
  "coverage",
  ".next",
  ".turbo"
])

const discoverEditableWorkspaceRelPathsEffect = (params: {
  readonly fs: FileSystem.FileSystem
  readonly pathSvc: Path.Path
  readonly workspaceDir: string
  readonly allowedLevers: ReadonlyArray<RsiLeverKind>
  readonly forbiddenPathGlobs: ReadonlyArray<string>
}): Effect.Effect<ReadonlyArray<string>> =>
  Effect.gen(function* () {
    const { fs, pathSvc, workspaceDir, allowedLevers, forbiddenPathGlobs } = params
    const rootAbs = pathSvc.resolve(workspaceDir)
    const found: Array<string> = []

    const walk = (absDir: string, depth: number): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (depth > 3 || found.length >= 20) return
        const entries = yield* fs
          .readDirectory(absDir)
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>))
        const sorted = [...entries].sort((a, b) => a.localeCompare(b))
        for (const name of sorted) {
          if (found.length >= 20) return
          if (IGNORED_WORKSPACE_SCAN_DIRS.has(name)) continue
          const childAbs = pathSvc.join(absDir, name)
          const infoOpt = yield* fs.stat(childAbs).pipe(Effect.option)
          if (Option.isNone(infoOpt)) continue
          if (infoOpt.value.type === "Directory") {
            yield* walk(childAbs, depth + 1)
          } else if (infoOpt.value.type === "File" && Number(infoOpt.value.size) <= 65_536) {
            const rel = pathSvc.relative(rootAbs, childAbs).replace(/\\/g, "/")
            if (
              rel.length > 0 &&
              !rel.startsWith("..") &&
              allowedLevers.some(
                (lever) =>
                  admitRsiCandidateMutation({
                    lever,
                    touchedPaths: [rel],
                    forbiddenPathGlobs
                  }).admitted
              )
            ) {
              found.push(rel)
            }
          }
        }
      })

    yield* walk(rootAbs, 0)
    const rankRelPath = (rel: string): number => {
      if (rel === "package.json" || rel === "tsconfig.json" || rel.endsWith(".lock")) return 30
      if (rel.startsWith("tests/") || rel.startsWith("test/") || /\.test\.|\.spec\./i.test(rel)) {
        return 20
      }
      if (rel.startsWith("src/") || rel.startsWith("lib/") || rel.startsWith("app/")) return 0
      return 10
    }
    return [...found].sort((a, b) => {
      const rankDiff = rankRelPath(a) - rankRelPath(b)
      return rankDiff !== 0 ? rankDiff : a.localeCompare(b)
    })
  })

export const makeRsiAutonomousShiftRunnerEffect = Effect.fn("RsiAutonomousShiftRunner.make")(
  function* (deps: MakeRsiAutonomousShiftRunnerDeps): Effect.fn.Return<RsiAutonomousShiftRunnerApi> {
    const {
      actionInvoke,
      rsiLoops,
      benchmarkSynthesizer,
      fs,
      pathSvc,
      creditLedger,
      sessionEvents,
      surgeryMarketplace
    } = deps
    const explicitScorerRunner = deps.scorerRunner
    const llmPrincipalEngine = deps.llmPrincipalEngine
    const defaultMutator =
      deps.defaultMutator ?? makeDefaultRsiCandidateMutator(fs, pathSvc, llmPrincipalEngine)
    const globalEvalSemaphore = yield* Semaphore.make(
      Math.max(1, Math.trunc(deps.maxConcurrentEvalShifts ?? 4))
    )
    const loopSemaphoresRef = yield* Ref.make<ReadonlyMap<string, Semaphore.Semaphore>>(new Map())
    const targetConfigsRef = yield* Ref.make<ReadonlyMap<string, RsiLoopShiftTargetConfig>>(
      new Map()
    )
    const emittedCutoffTurnKeysRef = yield* Ref.make<ReadonlySet<string>>(new Set())
    const completedShiftsByIdempRef = yield* Ref.make<ReadonlyMap<string, RsiShiftRunReport>>(
      new Map()
    )

    const getOrCreateLoopSemaphore = Effect.fn("RsiAutonomousShiftRunner.getLoopSemaphore")(
      function* (loopId: string) {
        const existing = (yield* Ref.get(loopSemaphoresRef)).get(loopId)
        if (existing) return existing
        const created = yield* Semaphore.make(1)
        return yield* Ref.modify(loopSemaphoresRef, (map) => {
          const raceWinner = map.get(loopId)
          if (raceWinner) return [raceWinner, map]
          const next = new Map(map)
          next.set(loopId, created)
          return [created, next]
        })
      }
    )

    const configureLoopTarget = Effect.fn("RsiAutonomousShiftRunner.configureLoopTarget")(
      function* (
        scope: ActionScopeKind,
        scopeId: string,
        loopIdOrSlug: string,
        config: RsiLoopShiftTargetConfig
      ) {
        const rec = yield* rsiLoops.getLoopRecordInternal(scope, scopeId, loopIdOrSlug)
        yield* Ref.update(targetConfigsRef, (prev) => {
          const next = new Map(prev)
          next.set(`${scope}:${scopeId}:${loopIdOrSlug.trim()}`, config)
          if (rec) {
            next.set(`${scope}:${scopeId}:${rec.spec.loopId}`, config)
            next.set(`${scope}:${scopeId}:${rec.spec.slug}`, config)
          }
          return next
        })
        if (rec) {
          const nextPersistedSpec = targetConfigToPersistedMutatorSpec(
            config,
            rec.autonomousMutatorSpec
          )
          yield* rsiLoops.persistLoopTargetConfig(scope, scopeId, rec.spec.loopId, {
            ...(config.workspaceDir !== undefined ? { workspaceDir: config.workspaceDir } : {}),
            ...(config.conversationId !== undefined
              ? { conversationId: config.conversationId }
              : {}),
            autonomousMutatorSpec: nextPersistedSpec
          })
        } else if (config.conversationId) {
          yield* rsiLoops.linkConversation(scope, scopeId, loopIdOrSlug, config.conversationId)
        }
      }
    )

    const callAction = Effect.fn("RsiAutonomousShiftRunner.callAction")(function* (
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

    const resolveRoleCaller = (
      token: string,
      principalId: string,
      label: string,
      origin: string,
      nowMs: number
    ): Effect.Effect<ActionCallerContext> =>
      actionInvoke
        .resolveBearerCaller(token, origin, nowMs)
        .pipe(
          Effect.map(
            (resolved) => resolved ?? makeServiceAccountFallbackCaller(principalId, label, origin)
          )
        )

    const resolveLiveBalanceMicros = Effect.fn("RsiAutonomousShiftRunner.resolveLiveBalance")(
      function* (ownerAccountId: string, nowMs: number) {
        if (!creditLedger) return undefined
        const summary = yield* creditLedger.getAccountSummary(ownerAccountId, nowMs)
        const entries = yield* creditLedger.listLedgerEntries(ownerAccountId, { limit: 1 })
        if (entries.entries.length > 0 || summary.starterClaimed || creditLedger.enforceBalance) {
          return summary.balanceUsdMicros
        }
        return undefined
      }
    )

    const executeLockedShift = Effect.fn("RsiAutonomousShiftRunner.executeLockedShift")(function* (
      rec: StoredRsiLoopRecord,
      request: RsiRunShiftRequest
    ): Effect.fn.Return<RsiShiftRunReport, ActionInvokeError> {
      const { scope, scopeId } = request
      const origin = request.callerOrigin ?? "http://127.0.0.1"
      const fencingEpoch = Math.max(1, Math.trunc(request.fencingEpoch ?? 1))
      const nowMs = yield* Clock.currentTimeMillis
      const ownerCaller = makeOwnerCaller(rec.spec.ownerAccountId, origin)

      if (request.conversationId && request.conversationId.trim().length > 0) {
        yield* rsiLoops.linkConversation(
          scope,
          scopeId,
          rec.spec.loopId,
          request.conversationId.trim()
        )
      }

      const cfgMap = yield* Ref.get(targetConfigsRef)
      const storedCfg =
        cfgMap.get(`${scope}:${scopeId}:${rec.spec.loopId}`) ??
        cfgMap.get(`${scope}:${scopeId}:${rec.spec.slug}`) ??
        {}
      const persistedCfg = reconstructTargetConfigFromLoopRecord(rec)
      const rawMergedCfg: RsiLoopShiftTargetConfig = {
        ...persistedCfg,
        ...storedCfg,
        ...request.targetConfigOverride,
        ...(request.workspaceDir !== undefined ? { workspaceDir: request.workspaceDir } : {}),
        ...(request.conversationId !== undefined ? { conversationId: request.conversationId } : {})
      }
      const mergedTargetCfg: RsiLoopShiftTargetConfig =
        surgeryMarketplace !== undefined &&
        (rawMergedCfg.loraEscalation?.reviewerPubkeys === undefined ||
          rawMergedCfg.loraEscalation.reviewerPubkeys.length === 0)
          ? {
              ...rawMergedCfg,
              loraEscalation: {
                ...rawMergedCfg.loraEscalation,
                reviewerPubkeys: [surgeryMarketplace.getDefaultRolePubkeys().checkerPubkey]
              }
            }
          : rawMergedCfg
      const effectiveConversationId =
        mergedTargetCfg.conversationId ?? rec.conversationId ?? null
      const workspaceDir =
        mergedTargetCfg.workspaceDir && mergedTargetCfg.workspaceDir.trim().length > 0
          ? mergedTargetCfg.workspaceDir
          : pathSvc.join(os.tmpdir(), "openagents-rsi-workspaces", rec.spec.loopId)
      yield* fs.makeDirectory(workspaceDir, { recursive: true }).pipe(Effect.ignore)

      if (rec.spec.status === "draft" || rec.spec.status === "calibrating") {
        return yield* new ActionInvokeError({
          status: 409,
          code: "calibration_failed",
          message: `Loop '${rec.spec.loopId}' must complete Day-Zero calibration before running shifts.`
        })
      }

      if (
        rec.spec.status === "paused_user" ||
        rec.spec.status === "archived" ||
        rec.spec.status === "frozen_overfit_audit"
      ) {
        return {
          loopId: rec.spec.loopId,
          slug: rec.spec.slug,
          fencingEpoch,
          outcome: "skipped_inactive",
          shiftState: rec.spec.status,
          promoted: false,
          claimId: null,
          lever: null,
          optimizerId: null,
          failureCodeAutopsied: null,
          firstBadSeq: 0,
          cutoffDecision: "ok",
          conserving85: false,
          scheduleCadenceMultiplier: 1,
          canaryPairsEvaluated: 0,
          canaryTotalCases: rec.spec.benchmark.canaryCaseCount,
          sprtBailedOutEarly: false,
          confirmAbbaPairsEvaluated: 0,
          debitedUsdMicros: 0,
          debitedUsd: "$0.00",
          compiledArtifact: null,
          reanchorFit: null,
          surgeryJobSpec: null,
          promotionReceipt: null,
          chatEventAppended: false,
          errorReason: `loop_${rec.spec.status}`
        }
      }

      // Stage 1 — 4-Tripwire USD Budget & Conservation Gate
      const liveBalanceOpt = yield* resolveLiveBalanceMicros(rec.spec.ownerAccountId, nowMs)
      const aboveReserveFloor =
        liveBalanceOpt !== undefined &&
        (rec.spec.budget.minAccountFloorUsdMicros > 0
          ? liveBalanceOpt > rec.spec.budget.minAccountFloorUsdMicros
          : liveBalanceOpt >= 0)
      if (
        rec.spec.status === "paused_cutoff" &&
        aboveReserveFloor &&
        rec.periodSpendUsdMicros < rec.spec.budget.monthlyCapUsdMicros
      ) {
        yield* callAction(ownerCaller, scope, scopeId, "openagents.rsi.resume", {
          loop_id: rec.spec.loopId,
          auto_resumed_by_billing: true,
          balance_usd_micros: liveBalanceOpt
        }).pipe(Effect.ignore)
      }
      const statusSnap = yield* callAction(ownerCaller, scope, scopeId, "openagents.rsi.status", {
        loop_id: rec.spec.loopId,
        ...(liveBalanceOpt !== undefined ? { balance_usd_micros: liveBalanceOpt } : {})
      })
      const usdSpendObj = asRecord(statusSnap["usd_spend"])
      const rawCutoff = (
        typeof usdSpendObj["cutoff_decision"] === "string"
          ? usdSpendObj["cutoff_decision"]
          : "ok"
      ) as CutoffDecisionKind
      const periodSpendMicros =
        typeof usdSpendObj["period_spend_usd_micros"] === "number"
          ? Math.trunc(usdSpendObj["period_spend_usd_micros"])
          : rec.periodSpendUsdMicros
      const accountBalanceMicros =
        liveBalanceOpt ??
        (typeof usdSpendObj["account_balance_usd_micros"] === "number"
          ? Math.trunc(usdSpendObj["account_balance_usd_micros"])
          : 20_000_000)

      const budgetGate = evaluateRsiBudgetGate({
        cutoff: rawCutoff,
        monthlyCapUsdMicros: rec.spec.budget.monthlyCapUsdMicros,
        minAccountFloorUsdMicros: rec.spec.budget.minAccountFloorUsdMicros,
        periodSpendUsdMicros: periodSpendMicros,
        accountBalanceUsdMicros: accountBalanceMicros
      })

      if (budgetGate.halted) {
        yield* actionInvoke
          .invoke({
            caller: ownerCaller,
            request: {
              action: "openagents.rsi.claim_experiment",
              scope,
              scope_id: scopeId,
              input: {
                loop_id: rec.spec.loopId,
                balance_usd_micros: accountBalanceMicros,
                hypothesis_summary: "budget_gate_probe"
              },
              options: { version: 1 }
            }
          })
          .pipe(Effect.ignore)

        const chatSent = effectiveConversationId
          ? yield* appendCutoffChatTurnOnceEffect({
              sessionEvents,
              emittedCutoffTurnKeysRef,
              rec,
              conversationId: effectiveConversationId,
              cutoffDecision: budgetGate.cutoff,
              spentUsdMicros: periodSpendMicros
            })
          : false

        return {
          loopId: rec.spec.loopId,
          slug: rec.spec.slug,
          fencingEpoch,
          outcome: "halted_budget_cutoff",
          shiftState: "awaiting_budget_topup",
          promoted: false,
          claimId: null,
          lever: null,
          optimizerId: null,
          failureCodeAutopsied: null,
          firstBadSeq: 0,
          cutoffDecision: budgetGate.cutoff,
          conserving85: false,
          scheduleCadenceMultiplier: 1,
          canaryPairsEvaluated: 0,
          canaryTotalCases: rec.spec.benchmark.canaryCaseCount,
          sprtBailedOutEarly: false,
          confirmAbbaPairsEvaluated: 0,
          debitedUsdMicros: 0,
          debitedUsd: "$0.00",
          compiledArtifact: null,
          reanchorFit: null,
          surgeryJobSpec: null,
          promotionReceipt: null,
          chatEventAppended: chatSent,
          errorReason: budgetGate.cutoff
        }
      }

      // Stage 2 — `Explorer` Autopsy (`first_bad_seq`, `F1–F10`) & Lever Selection
      const [explorerCaller, proposerCaller, judgeCaller] = yield* Effect.all([
        resolveRoleCaller(
          rec.principals.explorerToken,
          rec.principals.explorerPrincipalId,
          `rsi:${rec.spec.slug}:explorer`,
          origin,
          nowMs
        ),
        resolveRoleCaller(
          rec.principals.proposerToken,
          rec.principals.proposerPrincipalId,
          `rsi:${rec.spec.slug}:proposer`,
          origin,
          nowMs
        ),
        resolveRoleCaller(
          rec.principals.judgeToken,
          rec.principals.judgePrincipalId,
          `rsi:${rec.spec.slug}:judge`,
          origin,
          nowMs
        )
      ])

      const [explorerConfirmAttempt, proposerConfirmAttempt] = yield* Effect.all([
        actionInvoke
          .invoke({
            caller: explorerCaller,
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
          .pipe(Effect.result),
        actionInvoke
          .invoke({
            caller: proposerCaller,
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
      ])

      if (explorerConfirmAttempt._tag === "Success" || proposerConfirmAttempt._tag === "Success") {
        return yield* new ActionInvokeError({
          status: 403,
          code: "holdout_boundary_violated",
          reason: "cutoff_security_boundary",
          message: "Security boundary breach: Explorer or Proposer read sealed Confirm split."
        })
      }

      const [devFileRes, lessonsFileRes, deadEndsQuery] = yield* Effect.all([
        callAction(ownerCaller, scope, scopeId, "openagents.file.read", {
          path: rec.files.devPath
        }),
        callAction(ownerCaller, scope, scopeId, "openagents.file.read", {
          path: rec.files.lessonsPath
        }),
        callAction(explorerCaller, scope, scopeId, "openagents.database.query", {
          database: rec.databaseSlug,
          sql: "SELECT signature, lever, failure_code, first_bad_seq, reason_text FROM rsi_dead_ends WHERE loop_id = ? ORDER BY created_at_ms DESC",
          params: [rec.spec.loopId]
        })
      ])

      const devSplitRaw = String(devFileRes["text"] ?? "[]")
      const devCasesOpt = decodeCaseArrayOption(devSplitRaw)
      const devCases: ReadonlyArray<RsiSynthesizedCase> = Option.isSome(devCasesOpt)
        ? devCasesOpt.value
        : []
      const lessonsMarkdown = String(lessonsFileRes["text"] ?? "")
      const deadEndRows = (Array.isArray(deadEndsQuery["rows"]) ? deadEndsQuery["rows"] : []).map(
        asRecord
      )
      const deadEndSignatures = new Set<string>(
        deadEndRows
          .map((r) => (typeof r["signature"] === "string" ? r["signature"] : ""))
          .filter((s) => s.length > 0)
      )

      const bundle = rec.synthesizedBundle
        ? rec.synthesizedBundle
        : yield* benchmarkSynthesizer
            .getBenchmark(rec.spec.benchmark.benchmarkId)
            .pipe(
              Effect.mapError(
                (err) =>
                  new ActionInvokeError({
                    status: err.status,
                    code: err.code,
                    message: err.message
                  })
              )
            )

      const scorerRelGlobs: Array<string> = [...(mergedTargetCfg.scorerExecutablePaths ?? [])]
      if (workspaceDir) {
        const wsRoot = pathSvc.resolve(workspaceDir)
        for (const arg of [bundle.scorerSpec.executable, ...bundle.scorerSpec.args]) {
          if (arg.startsWith(wsRoot)) {
            const rel = pathSvc.relative(wsRoot, arg).replace(/\\/g, "/")
            if (rel.length > 0) scorerRelGlobs.push(rel)
          }
        }
      }

      const combinedForbiddenGlobs = [
        ...rec.spec.benchmark.forbiddenPathGlobs,
        ...scorerRelGlobs
      ]
      const discoveredWorkspaceRelPaths = workspaceDir
        ? yield* discoverEditableWorkspaceRelPathsEffect({
            fs,
            pathSvc,
            workspaceDir,
            allowedLevers: rec.spec.allowedLevers,
            forbiddenPathGlobs: combinedForbiddenGlobs
          })
        : []
      const includePlaybookFallback =
        rec.spec.allowedLevers.includes("L-A_prompt_context") ||
        discoveredWorkspaceRelPaths.length === 0
      const workspaceCandidateRelPaths = [
        ...new Set([
          ...(mergedTargetCfg.boundedReflection?.targetRelPath
            ? [mergedTargetCfg.boundedReflection.targetRelPath]
            : []),
          ...(mergedTargetCfg.reanchor?.targetRelPath
            ? [mergedTargetCfg.reanchor.targetRelPath]
            : []),
          ...discoveredWorkspaceRelPaths,
          ...(includePlaybookFallback ? [`.openagents/rsi/${rec.spec.slug}-playbook.md`] : [])
        ])
      ]

      const fallbackAutopsy = inferExplorerFailureTaxonomy(rec, deadEndRows)
      const llmAutopsyOpt = llmPrincipalEngine?.enabled
        ? yield* llmPrincipalEngine
            .autopsyFailures({
              loopSpec: rec.spec,
              devCases,
              lessonsMarkdown,
              deadEndRows,
              workspaceCandidateRelPaths
            })
            .pipe(Effect.option)
        : Option.none()

      const autopsy = Option.isSome(llmAutopsyOpt)
        ? {
            failureCode: llmAutopsyOpt.value.failureCode,
            firstBadSeq: llmAutopsyOpt.value.firstBadSeq
          }
        : fallbackAutopsy
      const leverDecision = resolveRecommendedLeverWithPlateau({
        rec,
        cutoff: budgetGate.blockLora ? "soft_tier_85_conserve" : budgetGate.cutoff,
        failureCode: autopsy.failureCode
      })

      const nonLoraFallback =
        rec.spec.allowedLevers.find((l) => l !== "L-F_sovereign_lora") ??
        rec.spec.allowedLevers[0] ??
        "L-A_prompt_context"
      const preferredLever =
        Option.isSome(llmAutopsyOpt) &&
        rec.spec.allowedLevers.includes(llmAutopsyOpt.value.recommendedLever) &&
        !leverDecision.escalated
          ? llmAutopsyOpt.value.recommendedLever
          : leverDecision.lever
      const selectedLever: RsiLeverKind =
        preferredLever !== null &&
        rec.spec.allowedLevers.includes(preferredLever) &&
        !(budgetGate.blockLora && preferredLever === "L-F_sovereign_lora")
          ? preferredLever
          : nonLoraFallback

      // Stage 3 — `Proposer` Single-Causal Candidate Generation & DSE Invariants

      const readWorkspaceFileAsProposer = (
        targetPath: string,
        fileId?: string
      ): Effect.Effect<string, RsiShiftMutationError> =>
        actionInvoke
          .invoke({
            caller: proposerCaller,
            request: {
              action: "openagents.file.read",
              scope,
              scope_id: scopeId,
              input: {
                path: targetPath,
                ...(fileId !== undefined ? { resource_type: "file", resource_id: fileId } : {})
              },
              options: { version: 1 }
            }
          })
          .pipe(
            Effect.map((env) => String(asRecord(env.result)["text"] ?? "")),
            Effect.mapError(
              (err) =>
                new RsiShiftMutationError({
                  code:
                    err.status === 403 ? "holdout_boundary_violated" : "forbidden_path_modified",
                  status: err.status,
                  message: `Proposer read denied (${err.status}): ${err.message}`,
                  attemptedPaths: [targetPath]
                })
            )
          )

      const mutator = mergedTargetCfg.customMutator ?? defaultMutator
      const appliedResult = yield* mutator
        .proposeAndApply({
          loopSpec: rec.spec,
          selectedLever,
          failureCode: autopsy.failureCode,
          firstBadSeq: autopsy.firstBadSeq,
          devCases,
          lessonsMarkdown,
          deadEndSignatures,
          workspaceDir: workspaceDir ?? null,
          targetConfig: mergedTargetCfg,
          extraForbiddenGlobs: scorerRelGlobs,
          discoveredWorkspaceRelPaths,
          ...(Option.isSome(llmAutopsyOpt)
            ? {
                autopsyHypothesisSummary: llmAutopsyOpt.value.hypothesisSummary,
                autopsyTargetRelPaths: llmAutopsyOpt.value.targetRelPaths,
                priorUsageSteps: [llmAutopsyOpt.value.usageStep]
              }
            : {}),
          plateauStreak: rec.devPlateauStreak + (rec.textPolicyPlateauStreak ?? 0),
          readWorkspaceFileAsProposer
        })
        .pipe(Effect.result)

      if (appliedResult._tag === "Failure") {
        const mutErr = appliedResult.failure
        return {
          loopId: rec.spec.loopId,
          slug: rec.spec.slug,
          fencingEpoch,
          outcome: "rejected_boundary_or_forbidden",
          shiftState: budgetGate.conserving85 ? "conserving_85" : rec.spec.status,
          promoted: false,
          claimId: null,
          lever: selectedLever,
          optimizerId: null,
          failureCodeAutopsied: autopsy.failureCode,
          firstBadSeq: autopsy.firstBadSeq,
          cutoffDecision: budgetGate.cutoff,
          conserving85: budgetGate.conserving85,
          scheduleCadenceMultiplier: budgetGate.scheduleCadenceMultiplier,
          canaryPairsEvaluated: 0,
          canaryTotalCases: rec.spec.benchmark.canaryCaseCount,
          sprtBailedOutEarly: false,
          confirmAbbaPairsEvaluated: 0,
          debitedUsdMicros: 0,
          debitedUsd: "$0.00",
          compiledArtifact: null,
          reanchorFit: null,
          surgeryJobSpec: null,
          promotionReceipt: null,
          chatEventAppended: false,
          errorReason: `${mutErr.code}: ${mutErr.message}`
        }
      }

      const applied = appliedResult.success
      const devSplitSha256 = sha256Hex(devSplitRaw)

      const dseCheck = yield* validateDseCandidateInvariants({
        optimizerId: applied.optimizerId,
        artifactPayloadDigest: applied.artifactPayloadDigest,
        settingsOrPatchDigest: applied.settingsOrPatchDigest,
        casesSha256: rec.spec.benchmark.casesSha256,
        scorerSha256: rec.spec.benchmark.scorerSha256,
        policySha256: rec.spec.benchmark.policySha256,
        devCaseIds: devCases.map((c) => c.caseId),
        confirmCaseCount: rec.spec.benchmark.confirmCaseCount,
        confirmSplitPresent:
          rec.files.confirmFileId.length > 0 && rec.spec.benchmark.confirmCaseCount >= 1,
        devSplitSha256,
        estimatedCostUsdMicros: applied.proposerCostUsdMicros,
        maxBudgetUsdMicros: rec.spec.budget.maxExperimentUsdMicros
      }).pipe(Effect.result)

      if (dseCheck._tag === "Failure") {
        yield* restoreWorkspaceSnapshot(fs, pathSvc, applied.championSnapshot).pipe(Effect.ignore)
        return {
          loopId: rec.spec.loopId,
          slug: rec.spec.slug,
          fencingEpoch,
          outcome: "rejected_boundary_or_forbidden",
          shiftState: budgetGate.conserving85 ? "conserving_85" : rec.spec.status,
          promoted: false,
          claimId: null,
          lever: applied.lever,
          optimizerId: applied.optimizerId,
          failureCodeAutopsied: autopsy.failureCode,
          firstBadSeq: autopsy.firstBadSeq,
          cutoffDecision: budgetGate.cutoff,
          conserving85: budgetGate.conserving85,
          scheduleCadenceMultiplier: budgetGate.scheduleCadenceMultiplier,
          canaryPairsEvaluated: 0,
          canaryTotalCases: rec.spec.benchmark.canaryCaseCount,
          sprtBailedOutEarly: false,
          confirmAbbaPairsEvaluated: 0,
          debitedUsdMicros: 0,
          debitedUsd: "$0.00",
          compiledArtifact: null,
          reanchorFit: applied.reanchorFit,
          surgeryJobSpec: applied.surgeryJobSpec,
          promotionReceipt: null,
          chatEventAppended: false,
          errorReason: `${dseCheck.failure.code}: ${dseCheck.failure.message}`
        }
      }
      const compiledArtifact = dseCheck.success

      const claimRes = yield* callAction(
        proposerCaller,
        scope,
        scopeId,
        "openagents.rsi.claim_experiment",
        {
          loop_id: rec.spec.loopId,
          fencing_epoch: fencingEpoch,
          lever: applied.lever,
          failure_code: applied.failureCode,
          hypothesis_summary: applied.hypothesisSummary,
          hypothesis_signature: applied.rawSignatureKey,
          ...(liveBalanceOpt !== undefined ? { balance_usd_micros: liveBalanceOpt } : {})
        }
      )
      const claimId = String(asRecord(claimRes["claim"])["claimId"] ?? "")

      if (applied.surgeryJobSpec !== null) {
        yield* callAction(ownerCaller, scope, scopeId, "openagents.file.write", {
          path: `/workspace/rsi/${rec.spec.slug}/surgery/${claimId}.json`,
          visibility: "workspace",
          content_type: "application/json; charset=utf-8",
          text: canonicalJsonString(applied.surgeryJobSpec)
        }).pipe(Effect.ignore)
      }

      const authorFam =
        applied.authorFamily ??
        (applied.authorModel !== undefined ? resolveRsiModelFamily(applied.authorModel) : "qwen4")
      const canaryJudgeHook =
        deps.llmRubricJudge ??
        (llmPrincipalEngine?.enabled
          ? llmPrincipalEngine.makeRubricJudgeHook({
              loopSpec: rec.spec,
              phase: "canary_or_dev",
              authorFamily: authorFam
            })
          : undefined)

      // Delegate Stages 4 & 5 (`Rung 0..3` + `promote_or_rollback` + live chat delivery)
      return yield* executeShiftStages4And5Effect({
        scope,
        scopeId,
        fencingEpoch,
        rec,
        bundle,
        claimId,
        applied,
        compiledArtifact,
        budgetGate,
        autopsy,
        devCases,
        devSplitSha256,
        workspaceDir,
        goldenGateCmd: mergedTargetCfg.goldenGateCmd,
        effectiveConversationId,
        suppressAutoChatTurn: request.suppressAutoChatTurn,
        ownerCaller,
        proposerCaller,
        judgeCaller,
        fs,
        pathSvc,
        scorerRunner:
          explicitScorerRunner ??
          makeManagedTemplateScorerRunner({
            fs,
            pathSvc,
            bundle,
            extraCases: devCases,
            direction: rec.spec.benchmark.direction,
            actionInvoke,
            caller: judgeCaller,
            scope,
            scopeId,
            llmRubricJudge: canaryJudgeHook
          }),
        ...(explicitScorerRunner === undefined
          ? {
              buildConfirmScorerRunner: (confirmCases) =>
                makeManagedTemplateScorerRunner({
                  fs,
                  pathSvc,
                  bundle,
                  extraCases: [...devCases, ...confirmCases],
                  direction: rec.spec.benchmark.direction,
                  actionInvoke,
                  caller: judgeCaller,
                  scope,
                  scopeId,
                  llmRubricJudge:
                    deps.llmRubricJudge ??
                    (llmPrincipalEngine?.enabled
                      ? llmPrincipalEngine.makeRubricJudgeHook({
                          loopSpec: rec.spec,
                          phase: "confirm_abba",
                          authorFamily: authorFam
                        })
                      : undefined)
                })
            }
          : {}),
        llmPrincipalEngine,
        explicitRefineryReviewerModel: request.explicitRefineryReviewerModel,
        githubRepo: request.githubRepo,
        sessionEvents,
        surgeryMarketplace,
        fleetRouter: deps.fleetRouter,
        loraEscalation: mergedTargetCfg.loraEscalation,
        callAction
      })
    })

    const runShift = Effect.fn("RsiAutonomousShiftRunner.runShift")(function* (
      request: RsiRunShiftRequest
    ) {
      const rec = yield* rsiLoops.getLoopRecordInternal(
        request.scope,
        request.scopeId,
        request.loopIdOrSlug
      )
      if (!rec) {
        return yield* new ActionInvokeError({
          status: 404,
          code: "loop_not_found",
          message: `RSI loop '${request.loopIdOrSlug}' was not found in ${request.scope}:${request.scopeId}.`
        })
      }
      if (request.caller !== undefined) {
        yield* assertLoopCallerAuthorized(rec, request.caller)
      }
      const cleanShiftIdemp = request.shiftIdempotencyKey?.trim()
      if (cleanShiftIdemp && cleanShiftIdemp.length > 0) {
        const cached = (yield* Ref.get(completedShiftsByIdempRef)).get(
          `${rec.spec.loopId}:${cleanShiftIdemp}`
        )
        if (cached) return cached
      }

      const loopSem = yield* getOrCreateLoopSemaphore(rec.spec.loopId)
      const boundedTimeoutMs = Math.min(
        MAX_SHIFT_TIMEOUT_MS,
        Math.max(500, Math.trunc(request.timeoutMs ?? DEFAULT_SHIFT_TIMEOUT_MS))
      )

      const maybeReport = yield* loopSem
        .withPermits(1)(globalEvalSemaphore.withPermits(1)(executeLockedShift(rec, request)))
        .pipe(Effect.timeoutOption(Duration.millis(boundedTimeoutMs)))

      if (Option.isNone(maybeReport)) {
        return yield* new ActionInvokeError({
          status: 504,
          code: "shift_timeout",
          message: `Autonomous RSI shift on '${rec.spec.slug}' timed out after ${boundedTimeoutMs}ms.`
        })
      }
      if (cleanShiftIdemp && cleanShiftIdemp.length > 0) {
        yield* Ref.update(completedShiftsByIdempRef, (prev) => {
          const next = new Map(prev)
          next.set(`${rec.spec.loopId}:${cleanShiftIdemp}`, maybeReport.value)
          return next
        })
      }
      return maybeReport.value
    })

    const runDueScheduleIfRsi = Effect.fn("RsiAutonomousShiftRunner.runDueScheduleIfRsi")(
      function* (params: {
        readonly scope: ActionScopeKind
        readonly scopeId: string
        readonly scheduleId: string
        readonly scheduleName: string
        readonly fencingEpoch: number
      }) {
        const bySchedule = yield* rsiLoops.getLoopRecordInternal(
          params.scope,
          params.scopeId,
          params.scheduleId
        )
        const byName =
          bySchedule ??
          (params.scheduleName.startsWith("rsi-shift-") || params.scheduleName.startsWith("rsi:")
            ? yield* rsiLoops.getLoopRecordInternal(
                params.scope,
                params.scopeId,
                params.scheduleName.startsWith("rsi-shift-")
                  ? params.scheduleName.slice("rsi-shift-".length)
                  : params.scheduleName
              )
            : null)
        if (!byName) return null

        return yield* runShift({
          scope: params.scope,
          scopeId: params.scopeId,
          loopIdOrSlug: byName.spec.loopId,
          fencingEpoch: params.fencingEpoch
        }).pipe(
          Effect.tapError((err) =>
            Effect.logWarning("RsiAutonomousShiftRunner due schedule shift failed", {
              loopId: byName.spec.loopId,
              fencingEpoch: params.fencingEpoch,
              code: err.code,
              message: err.message
            })
          ),
          Effect.orElseSucceed(() => null)
        )
      }
    )

    actionInvoke.registerActions([
      {
        name: RSI_CONFIGURE_MUTATOR_ACTION,
        version: 1,
        description:
          "Persist restart-safe declarative `autonomousMutatorSpec` (`reanchorPolicy`, `boundedReflection`, `patchRecipes`, `loraEscalation`) and `workspaceDir` on an RSI loop in SQLite.",
        effect: "manage",
        idempotency: "idempotency_key",
        inputSchema: {
          type: "object",
          additionalProperties: true,
          required: ["loop_id"],
          properties: {
            loop_id: { type: "string" },
            workspace_dir: { type: "string" },
            conversation_id: { type: "string" },
            golden_gate_cmd: { type: "string" },
            autonomous_mutator_spec: { type: "object" }
          }
        },
        invoke: ({ caller, input, scope, scopeId }) =>
          Effect.gen(function* () {
            const loopId = pickString(input, "loop_id", "loopId", "slug")
            if (!loopId) {
              return yield* new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: "'loop_id' (or 'slug') is required for openagents.rsi.configure_mutator."
              })
            }
            const rec = yield* rsiLoops.getLoopRecordInternal(scope, scopeId, loopId)
            if (!rec) {
              return yield* new ActionInvokeError({
                status: 404,
                code: "loop_not_found",
                message: `RSI loop '${loopId}' was not found in ${scope}:${scopeId}.`
              })
            }
            yield* assertLoopCallerAuthorized(rec, caller)
            const parsedSpec = parsePersistedMutatorSpecFromInput(input)
            const workspaceDir = pickString(input, "workspace_dir", "workspaceDir")
            const conversationId = pickString(
              input,
              "conversation_id",
              "conversationId",
              "session_id",
              "sessionId"
            )
            const nextSpec = {
              ...(rec.autonomousMutatorSpec ?? {}),
              ...(parsedSpec ?? {})
            }
            yield* rsiLoops.persistLoopTargetConfig(scope, scopeId, rec.spec.loopId, {
              ...(workspaceDir !== undefined ? { workspaceDir } : {}),
              ...(conversationId !== undefined ? { conversationId } : {}),
              autonomousMutatorSpec: nextSpec
            })
            const nextTargetCfg = reconstructTargetConfigFromLoopRecord({
              ...rec,
              ...(workspaceDir !== undefined ? { workspaceDir } : {}),
              ...(conversationId !== undefined ? { conversationId } : {}),
              autonomousMutatorSpec: nextSpec
            })
            yield* configureLoopTarget(scope, scopeId, rec.spec.loopId, nextTargetCfg)
            return {
              loop_id: rec.spec.loopId,
              slug: rec.spec.slug,
              workspace_dir: workspaceDir ?? rec.workspaceDir ?? null,
              autonomous_mutator_spec: nextSpec
            }
          })
      },
      {
        name: RSI_RUN_SHIFT_ACTION,
        version: 1,
        description:
          "Execute one bounded 5-stage self-driving RSI shift (`Budget Gate -> Explorer Autopsy -> Proposer Single-Causal Mutation -> Rung 0..3 Scorer/Judge -> Refinery Promote or Rollback`) under single-leader fencing epoch.",
        effect: "write",
        idempotency: "idempotency_key",
        inputSchema: {
          type: "object",
          additionalProperties: true,
          required: ["loop_id"],
          properties: {
            loop_id: { type: "string" },
            fencing_epoch: { type: "integer" },
            conversation_id: { type: "string" },
            workspace_dir: { type: "string" },
            timeout_ms: { type: "integer" }
          }
        },
        invoke: ({ caller, input, scope, scopeId }) =>
          Effect.gen(function* () {
            const loopId = pickString(input, "loop_id", "loopId", "slug")
            if (!loopId) {
              return yield* new ActionInvokeError({
                status: 400,
                code: "invalid_input",
                message: "'loop_id' (or 'slug') is required for openagents.rsi.run_shift."
              })
            }
            const targetRec = yield* rsiLoops.getLoopRecordInternal(scope, scopeId, loopId)
            if (!targetRec) {
              return yield* new ActionInvokeError({
                status: 404,
                code: "loop_not_found",
                message: `RSI loop '${loopId}' was not found in ${scope}:${scopeId}.`
              })
            }
            yield* assertLoopCallerAuthorized(targetRec, caller)
            const inlineRecipes = parseInlineCandidateRecipes(
              input["candidate_recipes"] ?? input["candidateRecipes"]
            )
            const inlinePersistedSpec = parsePersistedMutatorSpecFromInput(input)
            const goldenGateCmd = pickString(input, "golden_gate_cmd", "goldenGateCmd")
            const fencingEpoch = pickNumber(input, "fencing_epoch", "fencingEpoch")
            const shiftIdempotencyKey = pickString(
              input,
              "shift_idempotency_key",
              "shiftIdempotencyKey",
              "idempotency_key",
              "idempotencyKey"
            )
            const conversationId = pickString(
              input,
              "conversation_id",
              "conversationId",
              "session_id",
              "sessionId"
            )
            const workspaceDir = pickString(input, "workspace_dir", "workspaceDir")
            const timeoutMs = pickNumber(input, "timeout_ms", "timeoutMs")
            const suppressAutoChatTurn =
              pickBoolean(input, "suppress_auto_chat_turn", "suppressAutoChatTurn") === true
            if (inlinePersistedSpec !== undefined || workspaceDir !== undefined) {
              yield* rsiLoops.persistLoopTargetConfig(scope, scopeId, targetRec.spec.loopId, {
                ...(workspaceDir !== undefined ? { workspaceDir } : {}),
                ...(conversationId !== undefined ? { conversationId } : {}),
                ...(inlinePersistedSpec !== undefined
                  ? { autonomousMutatorSpec: inlinePersistedSpec }
                  : {})
              })
            }
            const report = yield* runShift({
              scope,
              scopeId,
              loopIdOrSlug: targetRec.spec.loopId,
              caller,
              ...(shiftIdempotencyKey !== undefined ? { shiftIdempotencyKey } : {}),
              ...(fencingEpoch !== undefined ? { fencingEpoch } : {}),
              ...(conversationId !== undefined ? { conversationId } : {}),
              ...(workspaceDir !== undefined ? { workspaceDir } : {}),
              ...(timeoutMs !== undefined ? { timeoutMs } : {}),
              suppressAutoChatTurn,
              callerOrigin: caller.origin,
              ...(inlineRecipes !== undefined ||
              goldenGateCmd !== undefined ||
              inlinePersistedSpec !== undefined
                ? {
                    targetConfigOverride: {
                      ...(inlinePersistedSpec?.reanchorPolicy !== undefined
                        ? { reanchor: inlinePersistedSpec.reanchorPolicy }
                        : {}),
                      ...(inlinePersistedSpec?.boundedReflection !== undefined
                        ? { boundedReflection: inlinePersistedSpec.boundedReflection }
                        : {}),
                      ...(inlinePersistedSpec?.patchRecipes !== undefined
                        ? { candidateRecipes: inlinePersistedSpec.patchRecipes }
                        : inlineRecipes !== undefined
                          ? { candidateRecipes: inlineRecipes }
                          : {}),
                      ...(inlinePersistedSpec?.loraEscalation !== undefined
                        ? { loraEscalation: toRuntimeLoraEscalation(inlinePersistedSpec.loraEscalation) }
                        : {}),
                      ...(goldenGateCmd !== undefined ? { goldenGateCmd } : {})
                    }
                  }
                : {})
            })
            return { shift: report }
          })
      }
    ])

    return {
      configureLoopTarget,
      runShift,
      runDueScheduleIfRsi,
      reconcileToppedUpLoops: () => rsiLoops.reconcileToppedUpLoops()
    }
  }
)

export class RsiAutonomousShiftRunner extends Context.Service<
  RsiAutonomousShiftRunner,
  RsiAutonomousShiftRunnerApi
>()("openagents/server/RsiAutonomousShiftRunner") {
  static readonly makeEffect = makeRsiAutonomousShiftRunnerEffect

  static readonly makeLayer = (opts?: {
    readonly scorerRunner?: RsiScorerRunnerApi | undefined
    readonly defaultMutator?: RsiCandidateMutator | undefined
    readonly maxConcurrentEvalShifts?: number | undefined
    readonly fleetRouter?: OaFleetRouter | undefined
  }): Layer.Layer<
    RsiAutonomousShiftRunner,
    never,
    | ActionInvokeService
    | RsiLoopService
    | RsiBenchmarkSynthesizer
    | FileSystem.FileSystem
    | Path.Path
  > =>
    Layer.effect(
      RsiAutonomousShiftRunner,
      Effect.gen(function* () {
        const actionInvoke = yield* ActionInvokeService
        const rsiLoops = yield* RsiLoopService
        const benchmarkSynthesizer = yield* RsiBenchmarkSynthesizer
        const fs = yield* FileSystem.FileSystem
        const pathSvc = yield* Path.Path
        const creditLedgerOpt = yield* Effect.serviceOption(CreditLedgerService)
        const sessionEventsOpt = yield* Effect.serviceOption(SessionEventStore)
        const surgeryMarketplaceOpt = yield* Effect.serviceOption(
          BehavioralSurgeryMarketplaceService
        )
        const llmEngineOpt = yield* Effect.serviceOption(RsiLlmPrincipalEngine)
        const fleetRouterOpt = yield* Effect.serviceOption(SharedOaFleetRouterService)
        const resolvedFleetRouter = opts?.fleetRouter ?? Option.getOrUndefined(fleetRouterOpt)
        return yield* makeRsiAutonomousShiftRunnerEffect({
          actionInvoke,
          rsiLoops,
          benchmarkSynthesizer,
          fs,
          pathSvc,
          creditLedger: Option.getOrUndefined(creditLedgerOpt),
          sessionEvents: Option.getOrUndefined(sessionEventsOpt),
          surgeryMarketplace: Option.getOrUndefined(surgeryMarketplaceOpt),
          llmPrincipalEngine: Option.getOrUndefined(llmEngineOpt),
          ...(resolvedFleetRouter !== undefined ? { fleetRouter: resolvedFleetRouter } : {}),
          ...(opts?.scorerRunner !== undefined ? { scorerRunner: opts.scorerRunner } : {}),
          ...(opts?.defaultMutator !== undefined ? { defaultMutator: opts.defaultMutator } : {}),
          ...(opts?.maxConcurrentEvalShifts !== undefined
            ? { maxConcurrentEvalShifts: opts.maxConcurrentEvalShifts }
            : {})
        })
      })
    )

  static readonly layerFromEnv: Layer.Layer<
    RsiAutonomousShiftRunner,
    never,
    ActionInvokeService | RsiLoopService | RsiBenchmarkSynthesizer
  > = RsiAutonomousShiftRunner.makeLayer().pipe(Layer.provide(NodePersistenceLayer))
}
