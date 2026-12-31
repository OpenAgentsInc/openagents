import type { RawCreditGrantRecord } from "@openagentsinc/shared/credits.ts"
import {
  Db,
  type DbApi,
  LiveQueryInvalidator,
  type LiveQueryInvalidatorApi
} from "@openagentsinc/server-core/server"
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
import type { TreasuryAllocationPolicyConfig } from "./explorer/explorerChannel1Hooks.ts"
import {
  ExplorerLedgerService,
  type ExplorerLedgerServiceApi
} from "./explorer/ExplorerLedgerService.ts"
import {
  createConvexCreditLedgerWithSubscriptions,
  type CreditSubscriptionRpcTransport
} from "./lib/creditSubscriptionConvexAdapter.ts"
import { makeEffuseCreditLedgerWithSubscriptions } from "./lib/creditSubscriptionEffuseAdapter.ts"
import {
  buildPublicCreditStatus,
  isHeliumFreePromoEnabled,
  resolveHeliumDailyNetworkCapMicros,
  resolveStarterMaxClaims,
  type AccountBillingProfileRecord,
  type AccountCreditSummary,
  type AccountSubscriptionRecord,
  type ApplySubscriptionWebhookResult,
  type AutoTopUpTriggerEvent,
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
  type AccountSubscriptionRecord,
  type ApplySubscriptionWebhookResult,
  type AutoTopUpTriggerEvent,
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
  readonly treasuryPolicy?: TreasuryAllocationPolicyConfig | undefined
  readonly onAutoTopUp?: ((event: AutoTopUpTriggerEvent) => void) | undefined
}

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
    return makeEffuseCreditLedgerWithSubscriptions({
      mode,
      accountsRepo,
      creditsRepo,
      explorerLedger: opts.explorerLedger,
      treasuryPolicy: opts.treasuryPolicy,
      onAutoTopUp: opts.onAutoTopUp
    })
  }

  static readonly makeConvex = (
    rpc: CreditSubscriptionRpcTransport,
    opts?: {
      readonly enforceBalance?: boolean | undefined
      readonly maxStarterClaims?: number | undefined
      readonly explorerLedger?: ExplorerLedgerServiceApi | undefined
      readonly treasuryPolicy?: TreasuryAllocationPolicyConfig | undefined
    }
  ): CreditLedgerServiceApi =>
    createConvexCreditLedgerWithSubscriptions(rpc, {
      ...opts,
      defaultStarterMaxClaims: resolveStarterMaxClaims()
    })

  static readonly makeMemory = (opts?: {
    readonly enforceBalance?: boolean | undefined
    readonly maxStarterClaims?: number | undefined
    readonly initialGrants?: ReadonlyArray<RawCreditGrantRecord> | undefined
    readonly explorerLedger?: ExplorerLedgerServiceApi | undefined
    readonly treasuryPolicy?: TreasuryAllocationPolicyConfig | undefined
    readonly onAutoTopUp?: ((event: AutoTopUpTriggerEvent) => void) | undefined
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
      treasuryPolicy: opts?.treasuryPolicy,
      onAutoTopUp: opts?.onAutoTopUp,
      liveQueryInvalidator: opts?.liveQueryInvalidator
    })
  }

  static readonly layerMemory = (opts?: {
    readonly enforceBalance?: boolean | undefined
    readonly maxStarterClaims?: number | undefined
    readonly initialGrants?: ReadonlyArray<RawCreditGrantRecord> | undefined
    readonly explorerLedger?: ExplorerLedgerServiceApi | undefined
    readonly treasuryPolicy?: TreasuryAllocationPolicyConfig | undefined
    readonly onAutoTopUp?: ((event: AutoTopUpTriggerEvent) => void) | undefined
  }): Layer.Layer<CreditLedgerService> =>
    Layer.sync(CreditLedgerService, () => CreditLedgerService.makeMemory(opts))

  static readonly layerEffuseDb = (opts?: {
    readonly enforceBalance?: boolean | undefined
    readonly maxStarterClaims?: number | undefined
    readonly requireExistingTeam?: boolean | undefined
    readonly treasuryPolicy?: TreasuryAllocationPolicyConfig | undefined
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
          requireExistingTeam: opts?.requireExistingTeam,
          treasuryPolicy: opts?.treasuryPolicy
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
