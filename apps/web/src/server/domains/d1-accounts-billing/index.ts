/**
 * Domain D1 (`d1-accounts-billing`) Public Module Barrel.
 */
export {
  D1AccountAccessError,
  deriveDefaultReferralCode,
  makeD1AccountsRepository,
  type AccountBalanceSnapshot,
  type AccountRowDoc,
  type D1AccountPlan,
  type D1AccountsRepository,
  type DeviceRowDoc,
  type ReferralStatsRowDoc
} from "./accountsRepository.ts"
export {
  makeD1AuthRepository,
  normalizeClientRateLimitKey,
  type AuthRateLimitBucketDoc,
  type D1AuthRepository,
  type RevokedSessionDoc,
  type SqlRateLimitDecision,
  type SqlRateLimitPolicy
} from "./authRepository.ts"
export {
  makeD1CreditsRepository,
  type D1CreditsRepository,
  type RefundCreditsResult,
  type ReserveCreditsResult,
  type SettleReservationResult
} from "./creditsRepository.ts"
export {
  D1DatabaseConfigError,
  d1Topics,
  decodeCatalogRow,
  isStrictPersistentEnv,
  makeLazySqliteMemoryDb,
  readD1EnvConfigEffect,
  resolveD1DbRuntimeFromEnv,
  scheduleAfterCommitInvalidation,
  type ResolvedD1DbRuntime
} from "./dbRuntime.ts"
export {
  accountsGetCreditStatusLiveQuery,
  accountsMeLiveQuery,
  D1_LIVE_QUERIES,
  publicProjectsGetLiveQuery,
  teamsGetDetailsLiveQuery,
  teamsListLiveQuery
} from "./liveQueries.ts"
export {
  PublicProjectPolicy,
  TeamPolicy,
  toD1PolicyActor,
  type D1PolicyActor,
  type PublicProjectPolicyResource,
  type TeamPolicyResource
} from "./policies.ts"
export {
  buildDebitRollupDeltas,
  buildGrantRollupDeltas,
  formatUtcDay,
  queryAccountUsageSummary,
  queryModelDailyNetworkSpend,
  queryNetworkUsageSummary,
  upsertRollupDeltasInTx,
  type RollupDeltaRow
} from "./rollupHelpers.ts"
export { makeD1TeamsRepository } from "./teamsRepository.ts"
