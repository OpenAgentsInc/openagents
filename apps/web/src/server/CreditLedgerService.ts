import {
  parseTeamCreditAccountId,
  type RawCreditGrantRecord,
  resolveBillingAccountId,
  STARTER_CREDIT_MICROS,
  STARTER_GRANT_TYPE,
  starterGitHubGrantId,
  teamCreditAccountId,
  utcDayStartMs
} from "@openagentsinc/shared/credits.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  Db,
  type DbApi,
  LiveQueryInvalidator,
  type LiveQueryInvalidatorApi
} from "@openagentsinc/effuse/server"
import { Context, Effect, Layer } from "effect"
import {
  makeD1AccountsRepository,
  makeD1CreditsRepository,
  makeLazySqliteMemoryDb,
  resolveD1DbRuntimeFromEnv,
  readD1EnvConfigEffect,
  type D1AccountsRepository,
  type D1CreditsRepository,
  type RefundCreditsResult,
  type ReserveCreditsResult,
  type SettleReservationResult
} from "./domains/d1-accounts-billing/index.ts"
import {
  recordCreditDebitInExplorer,
  recordCreditGrantInExplorer
} from "./explorer/explorerChannel1Hooks.ts"
import {
  ExplorerLedgerService,
  type ExplorerLedgerServiceApi
} from "./explorer/ExplorerLedgerService.ts"
import {
  buildPublicCreditStatus,
  emptyAccountCreditSummary as emptySummary,
  isHeliumFreePromoEnabled,
  resolveHeliumDailyNetworkCapMicros,
  resolveStarterMaxClaims,
  type AccountBillingProfileRecord,
  type AccountCreditSummary,
  type BumpStarterCreditsAccountResult,
  type BumpStarterCreditsResult,
  type ClaimGitHubStarterResult,
  type CreditBalanceChangeEvent,
  type CreditBalanceChangeListener,
  type CreditLedgerServiceApi,
  type DeductCreditsResult,
  type GitHubClaimCheck,
  type GrantCreditsResult,
  type GrantTeamCreditsResult,
  type ModelDailyNetworkSpendSnapshot,
  type UpdateAccountBillingProfileInput
} from "./lib/creditLedgerTypes.ts"

export {
  buildPublicCreditStatus,
  isHeliumFreePromoEnabled,
  resolveHeliumDailyNetworkCapMicros,
  resolveStarterMaxClaims,
  type AccountBillingProfileRecord,
  type AccountCreditSummary,
  type BumpStarterCreditsAccountResult,
  type BumpStarterCreditsResult,
  type ClaimGitHubStarterResult,
  type CreditBalanceChangeEvent,
  type CreditBalanceChangeListener,
  type CreditLedgerServiceApi,
  type DeductCreditsResult,
  type GitHubClaimCheck,
  type GrantCreditsResult,
  type GrantTeamCreditsResult,
  type ModelDailyNetworkSpendSnapshot,
  type RefundCreditsResult,
  type ReserveCreditsResult,
  type SettleReservationResult,
  type UpdateAccountBillingProfileInput
}

export interface EffuseCreditLedgerServiceApi extends CreditLedgerServiceApi {
  readonly reserveCredits: D1CreditsRepository["reserveCredits"]
  readonly settleReservation: D1CreditsRepository["settleReservation"]
  readonly refundCredits: D1CreditsRepository["refundCredits"]
  readonly accounts: D1AccountsRepository
}

export interface CreditLedgerEffuseDbOptions {
  readonly db: DbApi
  readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
  readonly mode?: CreditLedgerServiceApi["mode"] | undefined
  readonly enforceBalance?: boolean | undefined
  readonly maxStarterClaims?: number | undefined
  readonly requireExistingTeam?: boolean | undefined
  readonly explorerLedger?: ExplorerLedgerServiceApi | undefined
}

const logAndRecoverDbError = <A>(
  scope: string,
  fallback: () => A
) =>
  (err: unknown): Effect.Effect<A> =>
    Effect.sync(() => {
      recordNonFatalError(scope, err)
      return fallback()
    })

export class CreditLedgerService extends Context.Service<
  CreditLedgerService,
  CreditLedgerServiceApi
>()("openagents/CreditLedgerService") {
  static readonly makeEffuseDb = (
    opts: CreditLedgerEffuseDbOptions
  ): EffuseCreditLedgerServiceApi => {
    const mode: CreditLedgerServiceApi["mode"] = opts.mode ?? "convex"
    const accountsRepo = makeD1AccountsRepository({
      db: opts.db,
      liveQueryInvalidator: opts.liveQueryInvalidator
    })
    const creditsRepo = makeD1CreditsRepository({
      db: opts.db,
      liveQueryInvalidator: opts.liveQueryInvalidator,
      enforceBalance: opts.enforceBalance,
      maxStarterClaims: opts.maxStarterClaims,
      requireExistingTeam: opts.requireExistingTeam ?? mode !== "memory"
    })

    const loadProfileOrUndefined = (accountId: string) =>
      accountsRepo
        .getAccountProfile(accountId)
        .pipe(Effect.map((p) => p ?? undefined), Effect.orElseSucceed(() => undefined))

    return {
      mode,
      enforceBalance: creditsRepo.enforceBalance,
      maxStarterClaims: creditsRepo.maxStarterClaims,
      subscribeBalanceChanges: creditsRepo.subscribeBalanceChanges,
      accounts: accountsRepo,

      getAccountSummary: (accountId, nowMs) =>
        creditsRepo
          .getAccountSummary(accountId, nowMs)
          .pipe(
            Effect.catch(
              logAndRecoverDbError("CreditLedgerService.getAccountSummary", () =>
                emptySummary(accountId, creditsRepo.maxStarterClaims)
              )
            )
          ),

      checkGitHubClaimed: (githubUserId) =>
        creditsRepo
          .checkGitHubClaimed(githubUserId)
          .pipe(
            Effect.catch(
              logAndRecoverDbError("CreditLedgerService.checkGitHubClaimed", () => ({
                claimed: false,
                claimedByAccountId: null,
                githubLogin: null
              }))
            )
          ),

      claimGitHubStarter: (input) =>
        creditsRepo.claimGitHubStarter(input).pipe(
          Effect.tap((res) =>
            res.ok && !res.alreadyClaimedBySelf
              ? loadProfileOrUndefined(input.accountId.trim()).pipe(
                  Effect.flatMap((profile) =>
                    recordCreditGrantInExplorer(opts.explorerLedger, {
                      entryId: `cr_${starterGitHubGrantId(input.githubUserId.trim())}`,
                      accountId: input.accountId.trim(),
                      amountMicros: STARTER_CREDIT_MICROS,
                      grantType: STARTER_GRANT_TYPE,
                      reason: STARTER_GRANT_TYPE,
                      nowMs: input.nowMs ?? res.status.updatedMs,
                      profile
                    })
                  )
                )
              : Effect.void
          ),
          Effect.catch((err) =>
            Effect.sync(() => {
              recordNonFatalError("CreditLedgerService.claimGitHubStarter", err)
              return {
                ok: false,
                alreadyClaimedBySelf: false,
                code: "ledger_unavailable",
                message: err instanceof Error ? err.message : String(err),
                status: emptySummary(input.accountId, creditsRepo.maxStarterClaims)
              } satisfies ClaimGitHubStarterResult
            })
          )
        ),

      bumpStarterCreditsTo100: (input) =>
        creditsRepo.bumpStarterCreditsTo100(input).pipe(
          Effect.catch(
            logAndRecoverDbError("CreditLedgerService.bumpStarterCreditsTo100", () => ({
              dryRun: input?.dryRun === true,
              totalStarterGrants: 0,
              upgradedCount: 0,
              alreadyAtTargetCount: 0,
              totalDeltaMicros: 0,
              upgradedAccounts: []
            }))
          )
        ),

      grantCredits: (input) =>
        creditsRepo.grantCredits(input).pipe(
          Effect.tap((res) => {
            if (!res.ok || res.alreadyGranted || res.amountMicros <= 0) return Effect.void
            const billingId = resolveBillingAccountId(input.accountId, input.teamId)
            return loadProfileOrUndefined(billingId).pipe(
              Effect.flatMap((profile) =>
                recordCreditGrantInExplorer(opts.explorerLedger, {
                  entryId: `cr_${res.grantId}`,
                  accountId: billingId,
                  amountMicros: res.amountMicros,
                  grantType: input.grantType?.trim() || "manual_grant",
                  reason: input.reason?.trim() || input.grantType?.trim() || "manual_grant",
                  nowMs: input.nowMs ?? res.status.updatedMs,
                  profile
                })
              )
            )
          }),
          Effect.catch((err) =>
            Effect.sync(() => {
              recordNonFatalError("CreditLedgerService.grantCredits", err)
              return {
                ok: false,
                alreadyGranted: false,
                grantId: input.grantId,
                amountMicros: input.amountMicros,
                expiresAtMs: input.expiresAtMs,
                code: "ledger_unavailable",
                message: err instanceof Error ? err.message : String(err),
                status: emptySummary(input.accountId, creditsRepo.maxStarterClaims)
              } satisfies GrantCreditsResult
            })
          )
        ),

      grantTeamCredits: (input) =>
        creditsRepo.grantTeamCredits(input).pipe(
          Effect.tap((res) => {
            if (!res.ok || res.alreadyGranted || res.amountMicros <= 0) return Effect.void
            const billingId = teamCreditAccountId(res.teamId)
            return loadProfileOrUndefined(billingId).pipe(
              Effect.flatMap((profile) =>
                recordCreditGrantInExplorer(opts.explorerLedger, {
                  entryId: `cr_${res.grantId}`,
                  accountId: billingId,
                  amountMicros: res.amountMicros,
                  grantType: input.grantType?.trim() || "team_grant",
                  reason: input.reason?.trim() || input.grantType?.trim() || "team_grant",
                  nowMs: input.nowMs ?? res.status.updatedMs,
                  profile
                })
              )
            )
          }),
          Effect.catch((err) =>
            Effect.sync(() => {
              recordNonFatalError("CreditLedgerService.grantTeamCredits", err)
              return {
                ok: false,
                alreadyGranted: false,
                teamId: input.teamId,
                teamName: null,
                grantId: input.grantId,
                amountMicros: input.amountMicros,
                expiresAtMs: input.expiresAtMs,
                code: "ledger_unavailable",
                message: err instanceof Error ? err.message : String(err),
                status: emptySummary(
                  teamCreditAccountId(input.teamId.trim()),
                  creditsRepo.maxStarterClaims
                )
              } satisfies GrantTeamCreditsResult
            })
          )
        ),

      deduct: (input) =>
        creditsRepo.deduct(input).pipe(
          Effect.tap((res) => {
            if (!res.ok || res.alreadyDeducted || res.deductedMicros <= 0) return Effect.void
            const resolvedTeamId =
              (input.teamId ?? "").trim() || (parseTeamCreditAccountId(input.accountId) ?? "")
            const billingId = resolveBillingAccountId(
              input.accountId,
              resolvedTeamId || undefined
            )
            const cleanKey = input.idempotencyKey?.trim() ?? ""
            const entryId =
              cleanKey.length > 0
                ? `debit:${billingId}:${cleanKey}`
                : `debit:${billingId}:${input.turnId || input.reason}:${input.nowMs ?? 0}`
            const safeInt = (v: number | undefined): number =>
              typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0
            return loadProfileOrUndefined(billingId).pipe(
              Effect.flatMap((profile) =>
                recordCreditDebitInExplorer(opts.explorerLedger, {
                  entryId,
                  accountId: billingId,
                  amountMicros: res.deductedMicros,
                  model: input.model?.trim() || null,
                  reason: input.reason,
                  inputTokens: safeInt(input.inputTokens),
                  outputTokens: safeInt(input.outputTokens) + safeInt(input.reasoningTokens),
                  cachedTokens: safeInt(input.cachedTokens),
                  nowMs: input.nowMs ?? 0,
                  profile
                })
              )
            )
          }),
          Effect.catch(
            logAndRecoverDbError("CreditLedgerService.deduct", () => ({
              ok: false,
              deductedMicros: 0,
              balanceUsdMicros: 0,
              nearestExpiryMs: null
            }))
          )
        ),

      reserveCredits: creditsRepo.reserveCredits,
      settleReservation: creditsRepo.settleReservation,
      refundCredits: creditsRepo.refundCredits,

      listGrants: (accountId) =>
        creditsRepo
          .listGrants(accountId)
          .pipe(
            Effect.catch(
              logAndRecoverDbError(
                "CreditLedgerService.listGrants",
                (): ReadonlyArray<RawCreditGrantRecord> => []
              )
            )
          ),

      listLedgerEntries: (accountId, listOpts) =>
        creditsRepo
          .listLedgerEntries(accountId, listOpts)
          .pipe(
            Effect.catch(
              logAndRecoverDbError("CreditLedgerService.listLedgerEntries", () => ({
                accountId: accountId.trim(),
                entries: [],
                hasMore: false,
                nextBeforeMs: null
              }))
            )
          ),

      getUsageSummary: (accountId, nowMs, timeZone) =>
        creditsRepo.getUsageSummary(accountId, nowMs, timeZone).pipe(
          Effect.catch(
            logAndRecoverDbError("CreditLedgerService.getUsageSummary", () => ({
              todayTokens: 0,
              todayInputTokens: 0,
              todayOutputTokens: 0,
              todayCachedTokens: 0,
              todayReasoningTokens: 0,
              todayUsdMicros: 0,
              monthUsdMicros: 0,
              lifetimeTokens: 0,
              lifetimeInputTokens: 0,
              lifetimeOutputTokens: 0,
              lifetimeCachedTokens: 0,
              lifetimeReasoningTokens: 0,
              lifetimeRequests: 0,
              lifetimeUsdMicros: 0,
              hourlySeries: [],
              dailySeries: []
            }))
          )
        ),

      getNetworkUsageSummary: (nowMs, timeZone) =>
        creditsRepo.getNetworkUsageSummary(nowMs, timeZone).pipe(
          Effect.catch(
            logAndRecoverDbError("CreditLedgerService.getNetworkUsageSummary", () => ({
              todayTokens: 0,
              todayInputTokens: 0,
              todayOutputTokens: 0,
              todayCachedTokens: 0,
              todayReasoningTokens: 0,
              todayUsdMicros: 0,
              monthUsdMicros: 0,
              lifetimeTokens: 0,
              lifetimeInputTokens: 0,
              lifetimeOutputTokens: 0,
              lifetimeCachedTokens: 0,
              lifetimeReasoningTokens: 0,
              lifetimeRequests: 0,
              lifetimeUsdMicros: 0,
              activeAccounts: 0,
              hourlySeries: [],
              dailySeries: []
            }))
          )
        ),

      getModelDailyNetworkSpend: (model, nowMs) =>
        creditsRepo.getModelDailyNetworkSpend(model, nowMs).pipe(
          Effect.catch(
            logAndRecoverDbError("CreditLedgerService.getModelDailyNetworkSpend", () => ({
              model: model.trim().toLowerCase(),
              dayStartMs: utcDayStartMs(nowMs ?? Date.now()),
              spendUsdMicros: 0,
              requests: 0
            }))
          )
        ),

      getAccountProfile: (accountId) =>
        accountsRepo
          .getAccountProfile(accountId)
          .pipe(
            Effect.catch(
              logAndRecoverDbError("CreditLedgerService.getAccountProfile", () => null)
            )
          ),

      updateAccountProfile: (input) =>
        accountsRepo.updateAccountProfile(input).pipe(
          Effect.catch(
            logAndRecoverDbError("CreditLedgerService.updateAccountProfile", () => ({
              accountId: input.accountId,
              updatedMs: input.updatedMs ?? 0
            }))
          )
        )
    }
  }

  static readonly makeMemory = (opts?: {
    readonly enforceBalance?: boolean | undefined
    readonly maxStarterClaims?: number | undefined
    readonly initialGrants?: ReadonlyArray<RawCreditGrantRecord> | undefined
    readonly explorerLedger?: ExplorerLedgerServiceApi | undefined
    readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
  }): EffuseCreditLedgerServiceApi => {
    const initialGrants = opts?.initialGrants
    const db = makeLazySqliteMemoryDb(
      initialGrants && initialGrants.length > 0
        ? (readyDb) =>
            makeD1CreditsRepository({
              db: readyDb,
              enforceBalance: opts?.enforceBalance,
              maxStarterClaims: opts?.maxStarterClaims,
              requireExistingTeam: false
            }).seedInitialGrants(initialGrants)
        : undefined
    )
    return CreditLedgerService.makeEffuseDb({
      db,
      mode: "memory",
      requireExistingTeam: false,
      enforceBalance: opts?.enforceBalance,
      maxStarterClaims: opts?.maxStarterClaims,
      explorerLedger: opts?.explorerLedger,
      liveQueryInvalidator: opts?.liveQueryInvalidator
    })
  }

  static readonly layerMemory = (opts?: {
    readonly enforceBalance?: boolean | undefined
    readonly maxStarterClaims?: number | undefined
    readonly initialGrants?: ReadonlyArray<RawCreditGrantRecord> | undefined
    readonly explorerLedger?: ExplorerLedgerServiceApi | undefined
  }): Layer.Layer<CreditLedgerService> =>
    Layer.sync(CreditLedgerService, () => CreditLedgerService.makeMemory(opts))

  static readonly layerEffuseDb = (opts?: {
    readonly enforceBalance?: boolean | undefined
    readonly maxStarterClaims?: number | undefined
    readonly requireExistingTeam?: boolean | undefined
  }): Layer.Layer<CreditLedgerService, never, Db> =>
    Layer.effect(
      CreditLedgerService,
      Effect.gen(function* () {
        const db = yield* Db
        const invalidatorOpt = yield* Effect.serviceOption(LiveQueryInvalidator)
        const explorerOpt = yield* Effect.serviceOption(ExplorerLedgerService)
        return CreditLedgerService.makeEffuseDb({
          db,
          mode: db.dialect === "sqlite" ? "memory" : "convex",
          liveQueryInvalidator:
            invalidatorOpt._tag === "Some" ? invalidatorOpt.value : undefined,
          explorerLedger: explorerOpt._tag === "Some" ? explorerOpt.value : undefined,
          enforceBalance: opts?.enforceBalance,
          maxStarterClaims: opts?.maxStarterClaims,
          requireExistingTeam: opts?.requireExistingTeam
        })
      })
    )

  static readonly layerFromEnv: Layer.Layer<CreditLedgerService> = Layer.effect(
    CreditLedgerService,
    Effect.gen(function* () {
      const explorerOpt = yield* Effect.serviceOption(ExplorerLedgerService)
      const invalidatorOpt = yield* Effect.serviceOption(LiveQueryInvalidator)
      const explorerLedger = explorerOpt._tag === "Some" ? explorerOpt.value : undefined
      const liveQueryInvalidator =
        invalidatorOpt._tag === "Some" ? invalidatorOpt.value : undefined

      const envCfg = yield* readD1EnvConfigEffect.pipe(
        Effect.orElseSucceed(() => ({
          databaseUrl: "",
          effectiveEnv: "development",
          oaEnforceCredits: "",
          oaStarterMaxClaims: ""
        }))
      )
      const resolved = yield* resolveD1DbRuntimeFromEnv.pipe(Effect.orDie)
      const maxStarterClaims = resolveStarterMaxClaims({
        OA_STARTER_MAX_CLAIMS: envCfg.oaStarterMaxClaims
      })
      const enforce =
        envCfg.oaEnforceCredits === "0" || envCfg.oaEnforceCredits === "false"
          ? false
          : envCfg.oaEnforceCredits === "1" || envCfg.oaEnforceCredits === "true"
            ? true
            : resolved.isPersistent

      return CreditLedgerService.makeEffuseDb({
        db: resolved.db,
        mode: resolved.mode === "memory" ? "memory" : "convex",
        requireExistingTeam: resolved.isPersistent,
        enforceBalance: enforce,
        maxStarterClaims,
        explorerLedger,
        liveQueryInvalidator
      })
    })
  )
}
