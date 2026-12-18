import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import accountBalancesTable from "./_generated/tables/accountBalances";
import accountsTable from "./_generated/tables/accounts";
import creditGrantsTable from "./_generated/tables/creditGrants";
import devicesTable from "./_generated/tables/devices";
import referralStatsTable from "./_generated/tables/referralStats";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  AccountPreferencesSchema,
  BillingAddressSchema,
  EncryptionTierSchema,
  OfflineSyncPreferenceSchema,
} from "./shared/schemas";

export class InvalidSessionRevocationError extends Schema.TaggedError<
  InvalidSessionRevocationError,
  { readonly brand: unique symbol }
>()("InvalidSessionRevocationError", {
  reason: Schema.String,
}) {}

export const AccountMeResult = Schema.Struct({
  accountId: Schema.String,
  sid: Schema.String,
  trust: Schema.String,
  email: Schema.optional(Schema.String),
  orgId: Schema.optional(Schema.String),
  profile: Schema.NullOr(accountsTable.Doc),
});

export const RevokeSessionResult = Schema.Struct({
  sid: Schema.String,
  revokedAtMs: Schema.Number,
});

export const StarterCreditGrantView = Schema.Struct({
  grantId: Schema.String,
  githubUserId: Schema.String,
  githubLogin: Schema.String,
  initialMicros: Schema.Number,
  remainingMicros: Schema.Number,
  activeMicros: Schema.Number,
  grantedAtMs: Schema.Number,
  expiresAtMs: Schema.Number,
  expired: Schema.Boolean,
  exhausted: Schema.Boolean,
});

export const AccountCreditStatusResult = Schema.Struct({
  accountId: Schema.String,
  balanceUsdMicros: Schema.Number,
  starterClaimed: Schema.Boolean,
  starterGrant: Schema.NullOr(StarterCreditGrantView),
  starterClaimsUsed: Schema.Number,
  starterClaimsCap: Schema.Number,
  starterCapReached: Schema.Boolean,
  heliumCreditsUsdMicros: Schema.optional(Schema.Number),
  heliumCreditsExpiresAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
  heliumCreditsClaimed: Schema.optional(Schema.Boolean),
  heliumGrant: Schema.optional(Schema.NullOr(StarterCreditGrantView)),
  heliumCreditsClaimsUsed: Schema.optional(Schema.Number),
  heliumCreditsClaimsCap: Schema.optional(Schema.Number),
  heliumCreditsCapReached: Schema.optional(Schema.Boolean),
  nearestExpiryMs: Schema.NullOr(Schema.Number),
  updatedMs: Schema.Number,
});

export const BumpStarterCreditsAccountResult = Schema.Struct({
  accountId: Schema.String,
  githubLogin: Schema.String,
  previousInitialMicros: Schema.Number,
  newInitialMicros: Schema.Number,
  previousRemainingMicros: Schema.Number,
  newRemainingMicros: Schema.Number,
  deltaMicros: Schema.Number,
});

export const BumpStarterCreditsResult = Schema.Struct({
  dryRun: Schema.Boolean,
  totalStarterGrants: Schema.Number,
  upgradedCount: Schema.Number,
  alreadyAtTargetCount: Schema.Number,
  totalDeltaMicros: Schema.Number,
  upgradedAccounts: Schema.Array(BumpStarterCreditsAccountResult),
});

export const GitHubClaimCheckResult = Schema.Struct({
  claimed: Schema.Boolean,
  claimedByAccountId: Schema.NullOr(Schema.String),
  githubLogin: Schema.NullOr(Schema.String),
});

export const ClaimGitHubStarterResult = Schema.Struct({
  ok: Schema.Boolean,
  alreadyClaimedBySelf: Schema.Boolean,
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  status: AccountCreditStatusResult,
});

export const GrantCreditsResult = Schema.Struct({
  ok: Schema.Boolean,
  alreadyGranted: Schema.Boolean,
  grantId: Schema.String,
  amountMicros: Schema.Number,
  expiresAtMs: Schema.Number,
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  status: AccountCreditStatusResult,
});

export const GrantTeamCreditsResult = Schema.Struct({
  ok: Schema.Boolean,
  alreadyGranted: Schema.Boolean,
  teamId: Schema.String,
  teamName: Schema.NullOr(Schema.String),
  grantId: Schema.String,
  amountMicros: Schema.Number,
  expiresAtMs: Schema.Number,
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  status: AccountCreditStatusResult,
});

export const DeductCreditsResult = Schema.Struct({
  ok: Schema.Boolean,
  deductedMicros: Schema.Number,
  alreadyDeducted: Schema.optional(Schema.Boolean),
  balanceUsdMicros: Schema.Number,
  nearestExpiryMs: Schema.NullOr(Schema.Number),
});

export const CreditLedgerEntryView = Schema.Struct({
  entryId: Schema.String,
  accountId: Schema.String,
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  actorAccountId: Schema.optional(Schema.NullOr(Schema.String)),
  kind: Schema.Literals(["grant", "debit"]),
  deltaMicros: Schema.Number,
  amountMicros: Schema.Number,
  balanceAfterMicros: Schema.Number,
  reason: Schema.String,
  model: Schema.NullOr(Schema.String),
  conversationId: Schema.NullOr(Schema.String),
  turnId: Schema.NullOr(Schema.String),
  grantId: Schema.NullOr(Schema.String),
  stopReason: Schema.NullOr(Schema.String),
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cachedTokens: Schema.Number,
  reasoningTokens: Schema.Number,
  createdAtMs: Schema.Number,
});

export const CreditLedgerPageResult = Schema.Struct({
  accountId: Schema.String,
  entries: Schema.Array(CreditLedgerEntryView),
  hasMore: Schema.Boolean,
  nextBeforeMs: Schema.NullOr(Schema.Number),
});

export const UsageTimeBucketResult = Schema.Struct({
  bucketStartMs: Schema.Number,
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cachedTokens: Schema.Number,
  reasoningTokens: Schema.Number,
  totalTokens: Schema.Number,
  requests: Schema.Number,
  usdMicros: Schema.Number,
});

export const AccountUsageSummaryResult = Schema.Struct({
  todayTokens: Schema.Number,
  todayInputTokens: Schema.Number,
  todayOutputTokens: Schema.Number,
  todayCachedTokens: Schema.Number,
  todayReasoningTokens: Schema.Number,
  todayUsdMicros: Schema.Number,
  monthUsdMicros: Schema.Number,
  lifetimeTokens: Schema.Number,
  lifetimeInputTokens: Schema.Number,
  lifetimeOutputTokens: Schema.Number,
  lifetimeCachedTokens: Schema.Number,
  lifetimeReasoningTokens: Schema.Number,
  lifetimeRequests: Schema.Number,
  lifetimeUsdMicros: Schema.Number,
  hourlySeries: Schema.Array(UsageTimeBucketResult),
  dailySeries: Schema.Array(UsageTimeBucketResult),
});

export const PublicUsageSummaryResult = Schema.Struct({
  updatedAtMs: Schema.Number,
  todayTokens: Schema.Number,
  todayInputTokens: Schema.Number,
  todayOutputTokens: Schema.Number,
  todayCachedTokens: Schema.Number,
  todayReasoningTokens: Schema.Number,
  todayUsdMicros: Schema.Number,
  monthUsdMicros: Schema.Number,
  lifetimeTokens: Schema.Number,
  lifetimeInputTokens: Schema.Number,
  lifetimeOutputTokens: Schema.Number,
  lifetimeCachedTokens: Schema.Number,
  lifetimeReasoningTokens: Schema.Number,
  lifetimeRequests: Schema.Number,
  lifetimeUsdMicros: Schema.Number,
  hourlySeries: Schema.Array(UsageTimeBucketResult),
  dailySeries: Schema.Array(UsageTimeBucketResult),
  usdCreditsMicros: Schema.Number,
  creditsExpiresAtMs: Schema.NullOr(Schema.Number),
  starterClaimed: Schema.Boolean,
  starterCapReached: Schema.Boolean,
});

export const NetworkUsageSummaryResult = Schema.Struct({
  activeAccounts: Schema.Number,
  todayTokens: Schema.Number,
  todayInputTokens: Schema.Number,
  todayOutputTokens: Schema.Number,
  todayCachedTokens: Schema.Number,
  todayReasoningTokens: Schema.Number,
  todayUsdMicros: Schema.Number,
  monthUsdMicros: Schema.Number,
  lifetimeTokens: Schema.Number,
  lifetimeInputTokens: Schema.Number,
  lifetimeOutputTokens: Schema.Number,
  lifetimeCachedTokens: Schema.Number,
  lifetimeReasoningTokens: Schema.Number,
  lifetimeRequests: Schema.Number,
  lifetimeUsdMicros: Schema.Number,
  hourlySeries: Schema.Array(UsageTimeBucketResult),
  dailySeries: Schema.Array(UsageTimeBucketResult),
});

export default GroupSpec.make()
  .addFunction(
    FunctionSpec.publicQuery({
      name: "me",
      returns: () => AccountMeResult,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "upsertProfile",
      args: () => ({
        email: Schema.optional(Schema.String),
        displayName: Schema.optional(Schema.String),
        avatarUrl: Schema.optional(Schema.String),
        workosOrgId: Schema.optional(Schema.String),
        preferences: Schema.optional(AccountPreferencesSchema),
      }),
      returns: () => accountsTable.Doc,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "registerDevice",
      args: () => ({
        deviceId: Schema.String,
        name: Schema.String,
        platform: Schema.String,
      }),
      returns: () => devicesTable.Doc,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listDevices",
      returns: () => Schema.Array(devicesTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "revokeSession",
      args: () => ({
        sid: Schema.optional(Schema.String),
        reason: Schema.optional(Schema.String),
        expiresAtMs: Schema.optional(Schema.Number),
      }),
      returns: () => RevokeSessionResult,
      error: () => InvalidSessionRevocationError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "getBalance",
      args: () => ({
        teamId: Schema.optional(Schema.String),
      }),
      returns: () => Schema.NullOr(accountBalancesTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "getCreditStatus",
      args: () => ({
        teamId: Schema.optional(Schema.String),
      }),
      returns: () => AccountCreditStatusResult,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "getReferralStats",
      returns: () => Schema.NullOr(referralStatsTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getCreditStatusInternal",
      args: () => ({
        accountId: Schema.String,
        nowMs: Schema.optional(Schema.Number),
        maxClaims: Schema.optional(Schema.Number),
      }),
      returns: () => AccountCreditStatusResult,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "checkGitHubClaimedInternal",
      args: () => ({
        githubUserId: Schema.String,
      }),
      returns: () => GitHubClaimCheckResult,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "checkGitHubHeliumClaimedInternal",
      args: () => ({
        githubUserId: Schema.String,
      }),
      returns: () => GitHubClaimCheckResult,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "claimGitHubHeliumCreditsInternal",
      args: () => ({
        accountId: Schema.String,
        githubUserId: Schema.String,
        githubLogin: Schema.String,
        githubCreatedAtMs: Schema.Number,
        nowMs: Schema.optional(Schema.Number),
        maxClaims: Schema.optional(Schema.Number),
      }),
      returns: () => ClaimGitHubStarterResult,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "claimGitHubStarterCreditsInternal",
      args: () => ({
        accountId: Schema.String,
        githubUserId: Schema.String,
        githubLogin: Schema.String,
        githubCreatedAtMs: Schema.Number,
        nowMs: Schema.optional(Schema.Number),
        maxClaims: Schema.optional(Schema.Number),
      }),
      returns: () => ClaimGitHubStarterResult,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "bumpStarterCreditsTo100Internal",
      args: () => ({
        dryRun: Schema.optional(Schema.Boolean),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => BumpStarterCreditsResult,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "grantCreditsInternal",
      args: () => ({
        accountId: Schema.String,
        grantId: Schema.String,
        amountMicros: Schema.Number,
        expiresAtMs: Schema.Number,
        teamId: Schema.optional(Schema.String),
        actorAccountId: Schema.optional(Schema.String),
        grantType: Schema.optional(Schema.String),
        allowedModels: Schema.optional(Schema.Array(Schema.String)),
        reason: Schema.optional(Schema.String),
        githubUserId: Schema.optional(Schema.String),
        githubLogin: Schema.optional(Schema.String),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => GrantCreditsResult,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "grantTeamCreditsInternal",
      args: () => ({
        teamId: Schema.String,
        grantId: Schema.String,
        amountMicros: Schema.Number,
        expiresAtMs: Schema.Number,
        grantType: Schema.optional(Schema.String),
        reason: Schema.optional(Schema.String),
        actorAccountId: Schema.optional(Schema.String),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => GrantTeamCreditsResult,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "deductCreditsInternal",
      args: () => ({
        accountId: Schema.String,
        amountMicros: Schema.Number,
        reason: Schema.String,
        teamId: Schema.optional(Schema.String),
        actorAccountId: Schema.optional(Schema.String),
        nowMs: Schema.optional(Schema.Number),
        model: Schema.optional(Schema.String),
        conversationId: Schema.optional(Schema.String),
        turnId: Schema.optional(Schema.String),
        stopReason: Schema.optional(Schema.String),
        inputTokens: Schema.optional(Schema.Number),
        outputTokens: Schema.optional(Schema.Number),
        cachedTokens: Schema.optional(Schema.Number),
        reasoningTokens: Schema.optional(Schema.Number),
      }),
      returns: () => DeductCreditsResult,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listCreditLedgerInternal",
      args: () => ({
        accountId: Schema.String,
        limit: Schema.optional(Schema.Number),
        beforeMs: Schema.optional(Schema.Number),
      }),
      returns: () => CreditLedgerPageResult,
    }),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "getUsageSummary",
      args: () => ({
        teamId: Schema.optional(Schema.String),
        timeZone: Schema.optional(Schema.String),
      }),
      returns: () => Schema.NullOr(PublicUsageSummaryResult),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "getNetworkUsageSummary",
      args: () => ({
        timeZone: Schema.optional(Schema.String),
      }),
      returns: () => NetworkUsageSummaryResult,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getUsageSummaryInternal",
      args: () => ({
        accountId: Schema.String,
        nowMs: Schema.optional(Schema.Number),
        timeZone: Schema.optional(Schema.String),
      }),
      returns: () => AccountUsageSummaryResult,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getNetworkUsageSummaryInternal",
      args: () => ({
        nowMs: Schema.optional(Schema.Number),
        timeZone: Schema.optional(Schema.String),
      }),
      returns: () => NetworkUsageSummaryResult,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "checkSessionRevoked",
      args: () => ({ sid: Schema.String }),
      returns: () => Schema.NullOr(Schema.Number),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "revokeSessionInternal",
      args: () => ({
        accountId: Schema.String,
        sid: Schema.String,
        reason: Schema.optional(Schema.String),
        expiresAtMs: Schema.optional(Schema.Number),
      }),
      returns: () => RevokeSessionResult,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertBalanceInternal",
      args: () => ({
        accountId: Schema.String,
        paidMsat: Schema.Number,
        promoMicros: Schema.Number,
        promoNearestExpiryMs: Schema.NullOr(Schema.Number),
        updatedMs: Schema.optional(Schema.Number),
      }),
      returns: () => accountBalancesTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertReferralStatsInternal",
      args: () => ({
        accountId: Schema.String,
        code: Schema.String,
        vanityHandle: Schema.optional(Schema.String),
        pendingCount: Schema.Number,
        activatedCount: Schema.Number,
        earnedMicros: Schema.Number,
        kickbackMicros: Schema.Number,
        updatedMs: Schema.optional(Schema.Number),
      }),
      returns: () => referralStatsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getAccountProfileInternal",
      args: () => ({
        accountId: Schema.String,
      }),
      returns: () => Schema.NullOr(accountsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "updateAccountBillingAndPrivacyInternal",
      args: () => ({
        accountId: Schema.String,
        email: Schema.optional(Schema.String),
        displayName: Schema.optional(Schema.String),
        billingEmail: Schema.optional(Schema.NullOr(Schema.String)),
        billingAddress: Schema.optional(Schema.NullOr(BillingAddressSchema)),
        stripeCustomerId: Schema.optional(Schema.String),
        monthlyBudgetUsdMicros: Schema.optional(Schema.NullOr(Schema.Number)),
        zdrPreferred: Schema.optional(Schema.Boolean),
        encryptionTier: Schema.optional(EncryptionTierSchema),
        offlineSyncPreference: Schema.optional(OfflineSyncPreferenceSchema),
        promptCacheMode: Schema.optional(
          Schema.Literals(["passthrough", "on", "off", "require"]),
        ),
        updatedMs: Schema.optional(Schema.Number),
      }),
      returns: () => accountsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listCreditGrantsInternal",
      args: () => ({
        accountId: Schema.String,
      }),
      returns: () => Schema.Array(creditGrantsTable.Doc),
    }),
  );
