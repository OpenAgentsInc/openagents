import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import accountsSpec, { InvalidSessionRevocationError } from "./accounts.spec";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import {
  deductAccountCreditsInTx,
  executeCreditGrantInTx as executeCreditGrantCoreInTx,
  HELIUM_CREDITS_ALLOWED_MODELS,
  HELIUM_CREDITS_CANONICAL_MODEL,
  HELIUM_CREDITS_EXPIRY_MS,
  HELIUM_CREDITS_GITHUB_MIN_AGE_MS,
  HELIUM_CREDITS_GRANT_TYPE,
  HELIUM_CREDITS_MICROS,
  isModelScopedGrant,
  isStarterGrantType,
  LEGACY_STARTER_GRANT_TYPE,
  parseTeamCreditAccountId,
  resolveBillingAccountId,
  resolveGrantAllowedModels,
  STARTER_GRANT_TYPE,
  teamCreditAccountId,
} from "./shared/credits";
import { findTeamMembership } from "./shared/teamAccess";

const me = FunctionImpl.make(schema, accountsSpec, "me", () =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    const reader = yield* DatabaseReader;

    const existing = yield* reader
      .table("accounts")
      .index("by_accountId", (q) => q.eq("accountId", account.accountId))
      .first()
      .pipe(Effect.orDie);

    return {
      accountId: account.accountId,
      sid: account.sid,
      trust: account.trust,
      ...(account.email !== undefined ? { email: account.email } : {}),
      ...(account.orgId !== undefined ? { orgId: account.orgId } : {}),
      profile: Option.getOrNull(existing),
    };
  }),
);

const upsertProfile = FunctionImpl.make(
  schema,
  accountsSpec,
  "upsertProfile",
  ({ avatarUrl, displayName, email, preferences, workosOrgId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const existing = yield* reader
        .table("accounts")
        .index("by_accountId", (q) => q.eq("accountId", account.accountId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        yield* writer
          .table("accounts")
          .patch(existing.value._id, {
            ...(email !== undefined ? { email } : {}),
            ...(displayName !== undefined ? { displayName } : {}),
            ...(avatarUrl !== undefined ? { avatarUrl } : {}),
            ...(workosOrgId !== undefined ? { workosOrgId } : {}),
            ...(preferences !== undefined ? { preferences } : {}),
            updatedMs: now,
          })
          .pipe(Effect.orDie);

        return yield* reader
          .table("accounts")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("accounts")
        .insert({
          accountId: account.accountId,
          ...(email !== undefined
            ? { email }
            : account.email !== undefined
              ? { email: account.email }
              : {}),
          ...(displayName !== undefined ? { displayName } : {}),
          ...(avatarUrl !== undefined ? { avatarUrl } : {}),
          ...(workosOrgId !== undefined
            ? { workosOrgId }
            : account.orgId !== undefined
              ? { workosOrgId: account.orgId }
              : {}),
          ...(preferences !== undefined ? { preferences } : {}),
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader.table("accounts").get(id).pipe(Effect.orDie);
    }),
);

const registerDevice = FunctionImpl.make(
  schema,
  accountsSpec,
  "registerDevice",
  ({ deviceId, name, platform }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();

      const existing = yield* reader
        .table("devices")
        .index("by_account_device", (q) =>
          q.eq("accountId", account.accountId).eq("deviceId", deviceId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        yield* writer
          .table("devices")
          .patch(existing.value._id, {
            name,
            platform,
            lastSyncMs: now,
          })
          .pipe(Effect.orDie);
        return yield* reader
          .table("devices")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("devices")
        .insert({
          accountId: account.accountId,
          deviceId,
          name,
          platform,
          lastSyncMs: now,
          createdMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader.table("devices").get(id).pipe(Effect.orDie);
    }),
);

const listDevices = FunctionImpl.make(schema, accountsSpec, "listDevices", () =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    const reader = yield* DatabaseReader;

    return yield* reader
      .table("devices")
      .index("by_account", (q) => q.eq("accountId", account.accountId))
      .collect()
      .pipe(Effect.orDie);
  }),
);

const revokeSession = FunctionImpl.make(
  schema,
  accountsSpec,
  "revokeSession",
  ({ expiresAtMs, reason, sid }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const targetSid = (sid ?? account.sid).trim();

      if (targetSid.length === 0) {
        return yield* InvalidSessionRevocationError.make({
          reason: "session id (sid) must be non-empty",
        });
      }

      const existing = yield* reader
        .table("revokedSessions")
        .index("by_sid", (q) => q.eq("sid", targetSid))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        return {
          sid: existing.value.sid,
          revokedAtMs: existing.value.revokedAtMs,
        };
      }

      const now = Date.now();
      yield* writer
        .table("revokedSessions")
        .insert({
          sid: targetSid,
          accountId: account.accountId,
          revokedAtMs: now,
          ...(reason !== undefined ? { reason } : {}),
          ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
        })
        .pipe(Effect.orDie);

      return { sid: targetSid, revokedAtMs: now };
    }),
);

const STARTER_MAX_CLAIMS = 50;

const normalizeMaxClaims = (maxClaims: number | undefined): number =>
  typeof maxClaims === "number" && Number.isFinite(maxClaims) && maxClaims > 0
    ? Math.trunc(maxClaims)
    : STARTER_MAX_CLAIMS;

interface CreditGrantRow {
  readonly grantId: string;
  readonly grantType: string;
  readonly accountId: string;
  readonly allowedModels?: ReadonlyArray<string> | undefined;
  readonly githubUserId: string;
  readonly githubLogin: string;
  readonly initialMicros: number;
  readonly remainingMicros: number;
  readonly grantedAtMs: number;
  readonly expiresAtMs: number;
  readonly updatedMs: number;
}

interface BalanceRow {
  readonly promoMicros: number;
  readonly promoNearestExpiryMs: number | null;
  readonly updatedMs: number;
}

const computeCreditStatus = (
  accountId: string,
  balance: BalanceRow | null,
  grants: ReadonlyArray<CreditGrantRow>,
  nowMs: number,
  starterClaimsUsed: number,
  starterClaimsCap: number,
  heliumClaimsUsed = 0,
  heliumClaimsCap = starterClaimsCap,
) => {
  let activeTotal = 0;
  let nearestExpiryMs: number | null = null;
  let heliumCreditsUsdMicros = 0;
  let heliumCreditsExpiresAtMs: number | null = null;
  let updatedMs = balance?.updatedMs ?? 0;
  type GrantSnapshot = {
    readonly grantId: string;
    readonly githubUserId: string;
    readonly githubLogin: string;
    readonly initialMicros: number;
    readonly remainingMicros: number;
    readonly activeMicros: number;
    readonly grantedAtMs: number;
    readonly expiresAtMs: number;
    readonly expired: boolean;
    readonly exhausted: boolean;
  };
  let starterGrant: GrantSnapshot | null = null;
  let heliumGrant: GrantSnapshot | null = null;
  let heliumSelfClaimed = false;

  for (const grant of grants) {
    if (grant.updatedMs > updatedMs) updatedMs = grant.updatedMs;
    const remaining = Math.max(0, Math.trunc(grant.remainingMicros));
    const expired = nowMs >= grant.expiresAtMs;
    const activeMicros = expired ? 0 : remaining;
    const snap: GrantSnapshot = {
      grantId: grant.grantId,
      githubUserId: grant.githubUserId,
      githubLogin: grant.githubLogin,
      initialMicros: Math.max(0, Math.trunc(grant.initialMicros)),
      remainingMicros: remaining,
      activeMicros,
      grantedAtMs: grant.grantedAtMs,
      expiresAtMs: grant.expiresAtMs,
      expired,
      exhausted: !expired && remaining <= 0,
    };
    if (isStarterGrantType(grant.grantType) && starterGrant === null) {
      starterGrant = snap;
    }
    if (grant.grantType === HELIUM_CREDITS_GRANT_TYPE) {
      heliumSelfClaimed = true;
    }
    const allowedModels = resolveGrantAllowedModels(grant);
    const isScoped = allowedModels.length > 0;
    const isHeliumScoped = isScoped && allowedModels.includes(HELIUM_CREDITS_CANONICAL_MODEL);
    if (isHeliumScoped) {
      if (
        heliumGrant === null ||
        (activeMicros > 0 && heliumGrant.activeMicros <= 0) ||
        (activeMicros > 0 && grant.expiresAtMs < heliumGrant.expiresAtMs)
      ) {
        heliumGrant = snap;
      }
      if (activeMicros > 0) {
        heliumCreditsUsdMicros += activeMicros;
        if (heliumCreditsExpiresAtMs === null || grant.expiresAtMs < heliumCreditsExpiresAtMs) {
          heliumCreditsExpiresAtMs = grant.expiresAtMs;
        }
      }
      continue;
    }
    if (isScoped || isModelScopedGrant(grant)) {
      continue;
    }
    if (activeMicros > 0) {
      activeTotal += activeMicros;
      if (nearestExpiryMs === null || grant.expiresAtMs < nearestExpiryMs) {
        nearestExpiryMs = grant.expiresAtMs;
      }
    }
  }

  const starterCapReached = true;
  const heliumCreditsCapReached = heliumClaimsUsed >= heliumClaimsCap;

  if (grants.length === 0 && balance !== null) {
    const expiry = balance.promoNearestExpiryMs;
    const isExpired = expiry !== null && nowMs >= expiry;
    const activePromo = isExpired ? 0 : Math.max(0, Math.trunc(balance.promoMicros));
    return {
      accountId,
      balanceUsdMicros: activePromo,
      starterClaimed: false,
      starterGrant: null,
      starterClaimsUsed,
      starterClaimsCap,
      starterCapReached,
      heliumCreditsUsdMicros: 0,
      heliumCreditsExpiresAtMs: null,
      heliumCreditsClaimed: false,
      heliumGrant: null,
      heliumCreditsClaimsUsed: heliumClaimsUsed,
      heliumCreditsClaimsCap: heliumClaimsCap,
      heliumCreditsCapReached,
      nearestExpiryMs: expiry,
      updatedMs,
    };
  }

  if (nearestExpiryMs === null && starterGrant !== null) {
    nearestExpiryMs = starterGrant.expiresAtMs;
  }
  if (heliumCreditsExpiresAtMs === null && heliumGrant !== null) {
    heliumCreditsExpiresAtMs = heliumGrant.expiresAtMs;
  }

  return {
    accountId,
    balanceUsdMicros: activeTotal,
    starterClaimed: starterGrant !== null,
    starterGrant,
    starterClaimsUsed,
    starterClaimsCap,
    starterCapReached,
    heliumCreditsUsdMicros,
    heliumCreditsExpiresAtMs,
    heliumCreditsClaimed: heliumSelfClaimed || heliumGrant !== null,
    heliumGrant,
    heliumCreditsClaimsUsed: heliumClaimsUsed,
    heliumCreditsClaimsCap: heliumClaimsCap,
    heliumCreditsCapReached,
    nearestExpiryMs,
    updatedMs,
  };
};

const readStarterClaimsCount = () =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const [v100, v50] = yield* Effect.all([
      reader
        .table("creditGrants")
        .index("by_grantType", (q) => q.eq("grantType", STARTER_GRANT_TYPE))
        .collect()
        .pipe(Effect.orDie),
      reader
        .table("creditGrants")
        .index("by_grantType", (q) => q.eq("grantType", LEGACY_STARTER_GRANT_TYPE))
        .collect()
        .pipe(Effect.orDie),
    ]);
    return v100.length + v50.length;
  });

const readHeliumClaimsCount = () =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const rows = yield* reader
      .table("creditGrants")
      .index("by_grantType", (q) => q.eq("grantType", HELIUM_CREDITS_GRANT_TYPE))
      .collect()
      .pipe(Effect.orDie);
    return rows.length;
  });

const readAccountCreditStatus = (
  accountId: string,
  nowMs: number,
  maxClaims?: number,
) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const cap = normalizeMaxClaims(maxClaims);
    const balanceOpt = yield* reader
      .table("accountBalances")
      .index("by_accountId", (q) => q.eq("accountId", accountId))
      .first()
      .pipe(Effect.orDie);
    const grants = yield* reader
      .table("creditGrants")
      .index("by_accountId", (q) => q.eq("accountId", accountId))
      .collect()
      .pipe(Effect.orDie);
    const [starterClaimsUsed, heliumClaimsUsed] = yield* Effect.all([
      readStarterClaimsCount(),
      readHeliumClaimsCount(),
    ]);
    return computeCreditStatus(
      accountId,
      Option.getOrNull(balanceOpt),
      grants,
      nowMs,
      starterClaimsUsed,
      cap,
      heliumClaimsUsed,
      cap,
    );
  });

const executeCreditGrantInTx = (input: {
  readonly accountId: string;
  readonly grantId: string;
  readonly amountMicros: number;
  readonly expiresAtMs: number;
  readonly teamId?: string | undefined;
  readonly actorAccountId?: string | undefined;
  readonly grantType?: string | undefined;
  readonly allowedModels?: ReadonlyArray<string> | undefined;
  readonly reason?: string | undefined;
  readonly githubUserId?: string | undefined;
  readonly githubLogin?: string | undefined;
  readonly nowMs?: number | undefined;
}) =>
  Effect.gen(function* () {
    const core = yield* executeCreditGrantCoreInTx(input);
    const status = yield* readAccountCreditStatus(core.accountId, core.nowMs);
    return {
      ok: core.ok,
      alreadyGranted: core.alreadyGranted,
      grantId: core.grantId,
      amountMicros: core.amountMicros,
      expiresAtMs: core.expiresAtMs,
      ...(core.code !== undefined ? { code: core.code } : {}),
      ...(core.message !== undefined ? { message: core.message } : {}),
      status,
    };
  });

const getBalance = FunctionImpl.make(schema, accountsSpec, "getBalance", ({ teamId }) =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    const reader = yield* DatabaseReader;

    const cleanTeamId = (teamId ?? "").trim();
    let targetAccountId = account.accountId;
    if (cleanTeamId.length > 0) {
      const membership = yield* findTeamMembership(account.accountId, cleanTeamId);
      if (Option.isNone(membership)) {
        return null;
      }
      targetAccountId = teamCreditAccountId(cleanTeamId);
    }

    const existing = yield* reader
      .table("accountBalances")
      .index("by_accountId", (q) => q.eq("accountId", targetAccountId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isNone(existing)) {
      return null;
    }

    const grants = yield* reader
      .table("creditGrants")
      .index("by_accountId", (q) => q.eq("accountId", targetAccountId))
      .collect()
      .pipe(Effect.orDie);

    if (grants.length === 0) {
      return existing.value;
    }

    const nowMs = Date.now();
    let activePromo = 0;
    let nearestExpiryMs: number | null = null;
    for (const grant of grants) {
      if (nowMs >= grant.expiresAtMs) continue;
      const rem = Math.max(0, Math.trunc(grant.remainingMicros));
      if (rem > 0) {
        activePromo += rem;
        if (nearestExpiryMs === null || grant.expiresAtMs < nearestExpiryMs) {
          nearestExpiryMs = grant.expiresAtMs;
        }
      }
    }
    if (nearestExpiryMs === null) {
      nearestExpiryMs = existing.value.promoNearestExpiryMs;
    }

    return {
      ...existing.value,
      promoMicros: activePromo,
      promoNearestExpiryMs: nearestExpiryMs,
    };
  }),
);

const getCreditStatus = FunctionImpl.make(
  schema,
  accountsSpec,
  "getCreditStatus",
  ({ teamId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const cleanTeamId = (teamId ?? "").trim();
      const nowMs = Date.now();
      if (cleanTeamId.length > 0) {
        const membership = yield* findTeamMembership(account.accountId, cleanTeamId);
        if (Option.isNone(membership)) {
          return {
            accountId: teamCreditAccountId(cleanTeamId),
            balanceUsdMicros: 0,
            starterClaimed: false,
            starterGrant: null,
            starterClaimsUsed: 0,
            starterClaimsCap: STARTER_MAX_CLAIMS,
            starterCapReached: true,
            nearestExpiryMs: null,
            updatedMs: 0,
          };
        }
        return yield* readAccountCreditStatus(teamCreditAccountId(cleanTeamId), nowMs);
      }
      return yield* readAccountCreditStatus(account.accountId, nowMs);
    }),
);

const getCreditStatusInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "getCreditStatusInternal",
  ({ accountId, maxClaims, nowMs }) =>
    readAccountCreditStatus(accountId, nowMs ?? Date.now(), maxClaims),
);

const checkGitHubClaimedInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "checkGitHubClaimedInternal",
  ({ githubUserId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const cleanId = githubUserId.trim();
      if (cleanId.length === 0) {
        return { claimed: false, claimedByAccountId: null, githubLogin: null };
      }
      const existing = yield* reader
        .table("creditGrants")
        .index("by_githubUserId", (q) => q.eq("githubUserId", cleanId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(existing)) {
        return { claimed: false, claimedByAccountId: null, githubLogin: null };
      }
      return {
        claimed: true,
        claimedByAccountId: existing.value.accountId,
        githubLogin: existing.value.githubLogin,
      };
    }),
);

const checkGitHubHeliumClaimedInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "checkGitHubHeliumClaimedInternal",
  ({ githubUserId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const clean = githubUserId.trim();
      if (clean.length === 0) {
        return { claimed: false, claimedByAccountId: null, githubLogin: null };
      }
      const rows = yield* reader
        .table("creditGrants")
        .index("by_githubUserId", (q) => q.eq("githubUserId", clean))
        .collect()
        .pipe(Effect.orDie);
      const existing = rows.find((g) => g.grantType === HELIUM_CREDITS_GRANT_TYPE);
      if (existing === undefined) {
        return { claimed: false, claimedByAccountId: null, githubLogin: null };
      }
      return {
        claimed: true,
        claimedByAccountId: existing.accountId,
        githubLogin: existing.githubLogin,
      };
    }),
);

const claimGitHubHeliumCreditsInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "claimGitHubHeliumCreditsInternal",
  ({ accountId, githubCreatedAtMs, githubLogin, githubUserId, maxClaims, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const now = nowMs ?? Date.now();
      const cap = normalizeMaxClaims(maxClaims);
      const cleanAccount = accountId.trim();
      const cleanGhId = githubUserId.trim();
      const cleanGhLogin = githubLogin.trim();

      if (cleanAccount.length === 0 || cleanGhId.length === 0) {
        const status = yield* readAccountCreditStatus(cleanAccount, now, cap);
        return {
          ok: false,
          alreadyClaimedBySelf: false,
          code: "invalid_request",
          message: "Authenticated account and verified GitHub identity are required.",
          status,
        };
      }

      const acctGrants = yield* reader
        .table("creditGrants")
        .index("by_accountId", (q) => q.eq("accountId", cleanAccount))
        .collect()
        .pipe(Effect.orDie);
      const existingSelf = acctGrants.find((g) => g.grantType === HELIUM_CREDITS_GRANT_TYPE);
      if (existingSelf !== undefined) {
        const status = yield* readAccountCreditStatus(cleanAccount, now, cap);
        return {
          ok: true,
          alreadyClaimedBySelf: true,
          code: "already_claimed",
          message: "Helium Credits have already been claimed on this account.",
          status,
        };
      }

      const ghRows = yield* reader
        .table("creditGrants")
        .index("by_githubUserId", (q) => q.eq("githubUserId", cleanGhId))
        .collect()
        .pipe(Effect.orDie);
      const existingByGh = ghRows.find((g) => g.grantType === HELIUM_CREDITS_GRANT_TYPE);
      if (existingByGh !== undefined) {
        const status = yield* readAccountCreditStatus(cleanAccount, now, cap);
        return {
          ok: false,
          alreadyClaimedBySelf: false,
          code: "github_already_claimed",
          message: "This GitHub account has already claimed Helium Credits.",
          status,
        };
      }

      if (
        !Number.isFinite(githubCreatedAtMs) ||
        githubCreatedAtMs <= 0 ||
        now - githubCreatedAtMs < HELIUM_CREDITS_GITHUB_MIN_AGE_MS
      ) {
        const status = yield* readAccountCreditStatus(cleanAccount, now, cap);
        return {
          ok: false,
          alreadyClaimedBySelf: false,
          code: "github_account_too_new",
          message: "GitHub account must be at least 30 days old to claim Helium Credits.",
          status,
        };
      }

      const used = yield* readHeliumClaimsCount();
      if (used >= cap) {
        const status = yield* readAccountCreditStatus(cleanAccount, now, cap);
        return {
          ok: false,
          alreadyClaimedBySelf: false,
          code: "helium_credits_cap_reached",
          message: "All self-serve Helium Credits claims have been allocated.",
          status,
        };
      }

      const core = yield* executeCreditGrantCoreInTx({
        accountId: cleanAccount,
        grantId: `helium_credits_50_gh_${cleanGhId}`,
        amountMicros: HELIUM_CREDITS_MICROS,
        expiresAtMs: now + HELIUM_CREDITS_EXPIRY_MS,
        grantType: HELIUM_CREDITS_GRANT_TYPE,
        allowedModels: HELIUM_CREDITS_ALLOWED_MODELS,
        reason: `Helium Credits ($50.00 · 3d · Helium only) for @${cleanGhLogin || cleanGhId}`,
        githubUserId: cleanGhId,
        githubLogin: cleanGhLogin,
        nowMs: now,
      });

      const status = yield* readAccountCreditStatus(cleanAccount, now, cap);
      if (!core.ok) {
        return {
          ok: false,
          alreadyClaimedBySelf: false,
          code: core.code ?? "grant_failed",
          message: core.message ?? "Could not issue Helium Credits.",
          status,
        };
      }
      return {
        ok: true,
        alreadyClaimedBySelf: core.alreadyGranted,
        status,
      };
    }),
);

const claimGitHubStarterCreditsInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "claimGitHubStarterCreditsInternal",
  ({ accountId, maxClaims, nowMs }) =>
    Effect.gen(function* () {
      const now = nowMs ?? Date.now();
      const cap = normalizeMaxClaims(maxClaims);
      const cleanAccount = accountId.trim();
      const status = yield* readAccountCreditStatus(cleanAccount, now, cap);
      return {
        ok: false,
        alreadyClaimedBySelf: false,
        code: "starter_credits_disabled",
        message: "The free starter credits program has ended.",
        status,
      };
    }),
);

const bumpStarterCreditsTo100Internal = FunctionImpl.make(
  schema,
  accountsSpec,
  "bumpStarterCreditsTo100Internal",
  ({ dryRun }) =>
    Effect.succeed({
      dryRun: dryRun === true,
      totalStarterGrants: 0,
      upgradedCount: 0,
      alreadyAtTargetCount: 0,
      totalDeltaMicros: 0,
      upgradedAccounts: [],
    }),
);

const grantCreditsInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "grantCreditsInternal",
  ({
    accountId,
    actorAccountId,
    allowedModels,
    amountMicros,
    expiresAtMs,
    githubLogin,
    githubUserId,
    grantId,
    grantType,
    nowMs,
    reason,
    teamId,
  }) =>
    executeCreditGrantInTx({
      accountId,
      grantId,
      amountMicros,
      expiresAtMs,
      teamId,
      actorAccountId,
      grantType,
      allowedModels,
      reason,
      githubUserId,
      githubLogin,
      nowMs,
    }),
);

const grantTeamCreditsInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "grantTeamCreditsInternal",
  ({ actorAccountId, amountMicros, expiresAtMs, grantId, grantType, nowMs, reason, teamId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const cleanTeamId = teamId.trim();
      const team =
        cleanTeamId.length > 0
          ? yield* reader
              .table("teams")
              .index("by_teamId", (q) => q.eq("teamId", cleanTeamId))
              .first()
              .pipe(Effect.orDie)
          : Option.none();
      const res = yield* executeCreditGrantInTx({
        accountId: cleanTeamId.length > 0 ? teamCreditAccountId(cleanTeamId) : "",
        teamId: cleanTeamId,
        grantId,
        amountMicros,
        expiresAtMs,
        grantType: grantType ?? "team_grant",
        reason: reason ?? (Option.isSome(team) ? `Team credit grant (${team.value.name})` : "Team credit grant"),
        actorAccountId,
        nowMs,
      });
      return {
        ...res,
        teamId: cleanTeamId,
        teamName: Option.isSome(team) ? team.value.name : null,
      };
    }),
);

const deductCreditsInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "deductCreditsInternal",
  ({
    accountId,
    actorAccountId,
    amountMicros,
    cachedTokens,
    conversationId,
    inputTokens,
    model,
    nowMs,
    outputTokens,
    reason,
    reasoningTokens,
    stopReason,
    teamId,
    turnId,
  }) => {
    const cleanTeamId =
      (teamId && teamId.trim().length > 0 ? teamId.trim() : undefined) ??
      parseTeamCreditAccountId(accountId) ??
      undefined;
    const billingAccountId = resolveBillingAccountId(accountId, cleanTeamId);
    const cleanActorId =
      actorAccountId && actorAccountId.trim().length > 0
        ? actorAccountId.trim()
        : cleanTeamId !== undefined && parseTeamCreditAccountId(accountId) === null
          ? accountId.trim()
          : undefined;
    return deductAccountCreditsInTx(billingAccountId, amountMicros, nowMs ?? Date.now(), {
      teamId: cleanTeamId,
      actorAccountId: cleanActorId,
      reason,
      model,
      conversationId,
      turnId,
      stopReason,
      inputTokens,
      outputTokens,
      cachedTokens,
      reasoningTokens,
    });
  },
);

const listCreditLedgerInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "listCreditLedgerInternal",
  ({ accountId, beforeMs, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const cleanAccount = accountId.trim();
      const pageSize =
        typeof limit === "number" && Number.isFinite(limit) && limit > 0
          ? Math.min(200, Math.max(1, Math.trunc(limit)))
          : 50;

      if (cleanAccount.length === 0) {
        return {
          accountId: cleanAccount,
          entries: [],
          hasMore: false,
          nextBeforeMs: null,
        };
      }

      const rows = yield* reader
        .table("creditLedger")
        .index(
          "by_account_created",
          (q) => {
            const base = q.eq("accountId", cleanAccount);
            return beforeMs !== undefined ? base.lt("createdAtMs", beforeMs) : base;
          },
          "desc",
        )
        .take(pageSize + 1)
        .pipe(Effect.orDie);

      const seenGrantIds = new Set<string>();
      const mapped = rows.map((row) => {
        if (row.kind === "grant" && row.grantId) {
          seenGrantIds.add(row.grantId);
        }
        return {
          entryId: row.entryId,
          accountId: row.accountId,
          teamId: row.teamId ?? parseTeamCreditAccountId(row.accountId),
          actorAccountId: row.actorAccountId ?? null,
          kind: row.kind,
          deltaMicros: row.deltaMicros,
          amountMicros: row.amountMicros,
          balanceAfterMicros: row.balanceAfterMicros,
          reason: row.reason,
          model: row.model ?? null,
          conversationId: row.conversationId ?? null,
          turnId: row.turnId ?? null,
          grantId: row.grantId ?? null,
          stopReason: row.stopReason ?? null,
          inputTokens: row.inputTokens ?? 0,
          outputTokens: row.outputTokens ?? 0,
          cachedTokens: row.cachedTokens ?? 0,
          reasoningTokens: row.reasoningTokens ?? 0,
          createdAtMs: row.createdAtMs,
        };
      });

      // Backfill legacy starter credit grants created before the `creditLedger` table existed
      // so existing accounts see both their original grant and all new debits cleanly.
      const grants = yield* reader
        .table("creditGrants")
        .index("by_accountId", (q) => q.eq("accountId", cleanAccount))
        .collect()
        .pipe(Effect.orDie);

      for (const grant of grants) {
        if (seenGrantIds.has(grant.grantId)) continue;
        if (beforeMs !== undefined && grant.grantedAtMs >= beforeMs) continue;
        const initMicros = Math.max(0, Math.trunc(grant.initialMicros));
        if (initMicros <= 0) continue;
        mapped.push({
          entryId: `grant:${grant.grantId}`,
          accountId: grant.accountId,
          teamId: grant.teamId ?? parseTeamCreditAccountId(grant.accountId),
          actorAccountId: null,
          kind: "grant",
          deltaMicros: initMicros,
          amountMicros: initMicros,
          balanceAfterMicros: initMicros,
          reason: grant.grantType,
          model: null,
          conversationId: null,
          turnId: null,
          grantId: grant.grantId,
          stopReason: null,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          reasoningTokens: 0,
          createdAtMs: grant.grantedAtMs,
        });
      }

      mapped.sort((a, b) => b.createdAtMs - a.createdAtMs);
      const hasMore = mapped.length > pageSize;
      const entries = hasMore ? mapped.slice(0, pageSize) : mapped;
      const nextBeforeMs =
        hasMore && entries.length > 0
          ? entries[entries.length - 1]!.createdAtMs
          : null;

      return {
        accountId: cleanAccount,
        entries,
        hasMore,
        nextBeforeMs,
      };
    }),
);

const USAGE_HOUR_MS = 3_600_000;
const USAGE_HOURLY_BUCKETS = 24;
const USAGE_DAILY_BUCKETS = 90;
const DEFAULT_USAGE_TIME_ZONE = "America/Chicago";

const resolveSafeTimeZone = (raw: string | undefined): string => {
  const candidate = (raw ?? "").trim();
  if (candidate.length === 0 || candidate.toLowerCase() === "auto") {
    return DEFAULT_USAGE_TIME_ZONE;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: candidate }).format(0);
    return candidate;
  } catch {
    return DEFAULT_USAGE_TIME_ZONE;
  }
};

const pad2 = (n: number): string => String(n).padStart(2, "0");

const makeDateKey = (year: number, month: number, day: number): string =>
  `${year}-${pad2(month)}-${pad2(day)}`;

const makeZonedCalendarHelpers = (timeZone: string) => {
  const dateFmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const dateTimeFmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  const dateParts = (ms: number): { year: number; month: number; day: number } => {
    const parts = dateFmt.formatToParts(ms);
    let year = 1970;
    let month = 1;
    let day = 1;
    for (const p of parts) {
      if (p.type === "year") year = Number(p.value);
      else if (p.type === "month") month = Number(p.value);
      else if (p.type === "day") day = Number(p.value);
    }
    return { year, month, day };
  };

  const dayKey = (ms: number): string => {
    const p = dateParts(ms);
    return makeDateKey(p.year, p.month, p.day);
  };

  const offsetAt = (ms: number): number => {
    const parts = dateTimeFmt.formatToParts(ms);
    let year = 1970;
    let month = 1;
    let day = 1;
    let hour = 0;
    let minute = 0;
    let second = 0;
    for (const p of parts) {
      if (p.type === "year") year = Number(p.value);
      else if (p.type === "month") month = Number(p.value);
      else if (p.type === "day") day = Number(p.value);
      else if (p.type === "hour") hour = Number(p.value) % 24;
      else if (p.type === "minute") minute = Number(p.value);
      else if (p.type === "second") second = Number(p.value);
    }
    return Date.UTC(year, month - 1, day, hour, minute, second) - ms;
  };

  const midnightUtcMs = (year: number, month: number, day: number): number => {
    const guess = Date.UTC(year, month - 1, day, 0, 0, 0);
    const off1 = offsetAt(guess);
    const adjusted = guess - off1;
    const off2 = offsetAt(adjusted);
    return guess - off2;
  };

  return { dateParts, dayKey, midnightUtcMs };
};

const makeEmptyUsageSeries = (startMs: number, stepMs: number, count: number) =>
  Array.from({ length: count }, (_, idx) => ({
    bucketStartMs: startMs + idx * stepMs,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    requests: 0,
    usdMicros: 0,
  }));

interface UsageLedgerRowLike {
  readonly accountId: string;
  readonly kind: string;
  readonly amountMicros: number;
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly cachedTokens?: number | undefined;
  readonly reasoningTokens?: number | undefined;
  readonly createdAtMs: number;
}

const aggregateUsageLedgerRows = (
  rows: ReadonlyArray<UsageLedgerRowLike>,
  now: number,
  rawTimeZone?: string | undefined,
) => {
  const timeZone = resolveSafeTimeZone(rawTimeZone);
  const cal = makeZonedCalendarHelpers(timeZone);
  const todayParts = cal.dateParts(now);
  const todayKey = makeDateKey(todayParts.year, todayParts.month, todayParts.day);
  const monthPrefix = `${todayParts.year}-${pad2(todayParts.month)}`;

  const currentHourStartMs = Math.floor(now / USAGE_HOUR_MS) * USAGE_HOUR_MS;
  const hourlyWindowStartMs =
    currentHourStartMs - (USAGE_HOURLY_BUCKETS - 1) * USAGE_HOUR_MS;
  const hourlySeries = makeEmptyUsageSeries(
    hourlyWindowStartMs,
    USAGE_HOUR_MS,
    USAGE_HOURLY_BUCKETS,
  );

  const dailyIndexByKey = new Map<string, number>();
  const dailySeries = Array.from({ length: USAGE_DAILY_BUCKETS }, (_, idx) => {
    const daysAgo = USAGE_DAILY_BUCKETS - 1 - idx;
    const calDate = new Date(
      Date.UTC(todayParts.year, todayParts.month - 1, todayParts.day - daysAgo),
    );
    const y = calDate.getUTCFullYear();
    const m = calDate.getUTCMonth() + 1;
    const d = calDate.getUTCDate();
    dailyIndexByKey.set(makeDateKey(y, m, d), idx);
    return {
      bucketStartMs: cal.midnightUtcMs(y, m, d),
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      requests: 0,
      usdMicros: 0,
    };
  });

  let todayInputTokens = 0;
  let todayOutputTokens = 0;
  let todayCachedTokens = 0;
  let todayReasoningTokens = 0;
  let todayUsdMicros = 0;
  let monthUsdMicros = 0;
  let lifetimeInputTokens = 0;
  let lifetimeOutputTokens = 0;
  let lifetimeCachedTokens = 0;
  let lifetimeReasoningTokens = 0;
  let lifetimeRequests = 0;
  let lifetimeUsdMicros = 0;
  const activeAccounts = new Set<string>();

  for (const row of rows) {
    if (row.kind !== "debit") continue;
    if (row.accountId.trim().length > 0) activeAccounts.add(row.accountId.trim());
    const spend = Math.max(0, Math.trunc(row.amountMicros));
    const inp = Math.max(0, Math.trunc(row.inputTokens ?? 0));
    const reasoning = Math.max(0, Math.trunc(row.reasoningTokens ?? 0));
    const outAndReason = Math.max(0, Math.trunc(row.outputTokens ?? 0)) + reasoning;
    const cached = Math.max(0, Math.trunc(row.cachedTokens ?? 0));
    const total = inp + outAndReason;

    lifetimeInputTokens += inp;
    lifetimeOutputTokens += outAndReason;
    lifetimeCachedTokens += cached;
    lifetimeReasoningTokens += reasoning;
    lifetimeRequests += 1;
    lifetimeUsdMicros += spend;

    const hourIdx = Math.floor((row.createdAtMs - hourlyWindowStartMs) / USAGE_HOUR_MS);
    if (hourIdx >= 0 && hourIdx < USAGE_HOURLY_BUCKETS) {
      const b = hourlySeries[hourIdx]!;
      b.inputTokens += inp;
      b.outputTokens += outAndReason;
      b.cachedTokens += cached;
      b.reasoningTokens += reasoning;
      b.totalTokens += total;
      b.requests += 1;
      b.usdMicros += spend;
    }

    const rowDayKey = cal.dayKey(row.createdAtMs);
    const dayIdx = dailyIndexByKey.get(rowDayKey);
    if (dayIdx !== undefined) {
      const b = dailySeries[dayIdx]!;
      b.inputTokens += inp;
      b.outputTokens += outAndReason;
      b.cachedTokens += cached;
      b.reasoningTokens += reasoning;
      b.totalTokens += total;
      b.requests += 1;
      b.usdMicros += spend;
    }

    if (rowDayKey.startsWith(monthPrefix)) {
      monthUsdMicros += spend;
    }
    if (rowDayKey === todayKey) {
      todayUsdMicros += spend;
      todayInputTokens += inp;
      todayOutputTokens += outAndReason;
      todayCachedTokens += cached;
      todayReasoningTokens += reasoning;
    }
  }

  return {
    activeAccounts: activeAccounts.size,
    todayTokens: todayInputTokens + todayOutputTokens,
    todayInputTokens,
    todayOutputTokens,
    todayCachedTokens,
    todayReasoningTokens,
    todayUsdMicros,
    monthUsdMicros,
    lifetimeTokens: lifetimeInputTokens + lifetimeOutputTokens,
    lifetimeInputTokens,
    lifetimeOutputTokens,
    lifetimeCachedTokens,
    lifetimeReasoningTokens,
    lifetimeRequests,
    lifetimeUsdMicros,
    hourlySeries,
    dailySeries,
  };
};

const getUsageSummaryInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "getUsageSummaryInternal",
  ({ accountId, nowMs, timeZone }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const cleanAccount = accountId.trim();
      const now = nowMs ?? Date.now();
      if (cleanAccount.length === 0) {
        const { activeAccounts: _unused, ...empty } = aggregateUsageLedgerRows(
          [],
          now,
          timeZone,
        );
        return empty;
      }

      const rows = yield* reader
        .table("creditLedger")
        .index(
          "by_account_created",
          (q) => q.eq("accountId", cleanAccount),
          "asc",
        )
        .collect()
        .pipe(Effect.orDie);

      const { activeAccounts: _unused, ...summary } = aggregateUsageLedgerRows(
        rows,
        now,
        timeZone,
      );
      return summary;
    }),
);

const getNetworkUsageSummaryInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "getNetworkUsageSummaryInternal",
  ({ nowMs, timeZone }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const now = nowMs ?? Date.now();
      const rows = yield* reader
        .table("creditLedger")
        .index("by_creation_time")
        .collect()
        .pipe(Effect.orDie);
      return aggregateUsageLedgerRows(rows, now, timeZone);
    }),
);

const getUsageSummary = FunctionImpl.make(
  schema,
  accountsSpec,
  "getUsageSummary",
  ({ teamId, timeZone }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const now = Date.now();
      const cleanTeamId = (teamId ?? "").trim();
      let targetAccountId = account.accountId;
      if (cleanTeamId.length > 0) {
        const membership = yield* findTeamMembership(account.accountId, cleanTeamId);
        if (Option.isNone(membership)) {
          return null;
        }
        targetAccountId = teamCreditAccountId(cleanTeamId);
      }
      const [rows, creditStatus] = yield* Effect.all([
        reader
          .table("creditLedger")
          .index(
            "by_account_created",
            (q) => q.eq("accountId", targetAccountId),
            "asc",
          )
          .collect()
          .pipe(Effect.orDie),
        readAccountCreditStatus(targetAccountId, now),
      ]);
      const { activeAccounts: _unused, ...summary } = aggregateUsageLedgerRows(
        rows,
        now,
        timeZone,
      );
      return {
        updatedAtMs: now,
        ...summary,
        usdCreditsMicros: creditStatus.balanceUsdMicros,
        creditsExpiresAtMs: creditStatus.nearestExpiryMs,
        starterClaimed: creditStatus.starterClaimed,
        starterCapReached: creditStatus.starterCapReached,
      };
    }),
);

const getNetworkUsageSummary = FunctionImpl.make(
  schema,
  accountsSpec,
  "getNetworkUsageSummary",
  ({ timeZone }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const now = Date.now();
      const rows = yield* reader
        .table("creditLedger")
        .index("by_creation_time")
        .collect()
        .pipe(Effect.orDie);
      return aggregateUsageLedgerRows(rows, now, timeZone);
    }),
);

const getReferralStats = FunctionImpl.make(
  schema,
  accountsSpec,
  "getReferralStats",
  () =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const reader = yield* DatabaseReader;

      const existing = yield* reader
        .table("referralStats")
        .index("by_accountId", (q) => q.eq("accountId", account.accountId))
        .first()
        .pipe(Effect.orDie);

      return Option.getOrNull(existing);
    }),
);

const checkSessionRevoked = FunctionImpl.make(
  schema,
  accountsSpec,
  "checkSessionRevoked",
  ({ sid }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;

      const existing = yield* reader
        .table("revokedSessions")
        .index("by_sid", (q) => q.eq("sid", sid))
        .first()
        .pipe(Effect.orDie);

      return Option.isSome(existing) ? existing.value.revokedAtMs : null;
    }),
);

const revokeSessionInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "revokeSessionInternal",
  ({ accountId, expiresAtMs, reason, sid }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existing = yield* reader
        .table("revokedSessions")
        .index("by_sid", (q) => q.eq("sid", sid))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        return {
          sid: existing.value.sid,
          revokedAtMs: existing.value.revokedAtMs,
        };
      }

      const now = Date.now();
      yield* writer
        .table("revokedSessions")
        .insert({
          sid,
          accountId,
          revokedAtMs: now,
          ...(reason !== undefined ? { reason } : {}),
          ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
        })
        .pipe(Effect.orDie);

      return { sid, revokedAtMs: now };
    }),
);

const upsertBalanceInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "upsertBalanceInternal",
  ({ accountId, paidMsat, promoMicros, promoNearestExpiryMs, updatedMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = updatedMs ?? Date.now();

      const existing = yield* reader
        .table("accountBalances")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        if (existing.value.updatedMs > now) {
          return existing.value;
        }
        yield* writer
          .table("accountBalances")
          .patch(existing.value._id, {
            paidMsat,
            promoMicros,
            promoNearestExpiryMs,
            updatedMs: now,
          })
          .pipe(Effect.orDie);

        return yield* reader
          .table("accountBalances")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("accountBalances")
        .insert({
          accountId,
          paidMsat,
          promoMicros,
          promoNearestExpiryMs,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("accountBalances")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const upsertReferralStatsInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "upsertReferralStatsInternal",
  ({
    accountId,
    activatedCount,
    code,
    earnedMicros,
    kickbackMicros,
    pendingCount,
    updatedMs,
    vanityHandle,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = updatedMs ?? Date.now();

      const existing = yield* reader
        .table("referralStats")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        if (existing.value.updatedMs > now) {
          return existing.value;
        }
        yield* writer
          .table("referralStats")
          .patch(existing.value._id, {
            code,
            ...(vanityHandle !== undefined ? { vanityHandle } : {}),
            pendingCount,
            activatedCount,
            earnedMicros,
            kickbackMicros,
            updatedMs: now,
          })
          .pipe(Effect.orDie);

        return yield* reader
          .table("referralStats")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("referralStats")
        .insert({
          accountId,
          code,
          ...(vanityHandle !== undefined ? { vanityHandle } : {}),
          pendingCount,
          activatedCount,
          earnedMicros,
          kickbackMicros,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("referralStats")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const getAccountProfileInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "getAccountProfileInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("accounts")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const updateAccountBillingAndPrivacyInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "updateAccountBillingAndPrivacyInternal",
  ({
    accountId,
    email,
    displayName,
    billingEmail,
    billingAddress,
    stripeCustomerId,
    monthlyBudgetUsdMicros,
    zdrPreferred,
    encryptionTier,
    offlineSyncPreference,
    promptCacheMode,
    updatedMs,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = updatedMs ?? Date.now();

      const existing = yield* reader
        .table("accounts")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .first()
        .pipe(Effect.orDie);

      const patch = {
        ...(email !== undefined ? { email } : {}),
        ...(displayName !== undefined ? { displayName } : {}),
        ...(billingEmail !== undefined ? { billingEmail } : {}),
        ...(billingAddress !== undefined ? { billingAddress } : {}),
        ...(stripeCustomerId !== undefined ? { stripeCustomerId } : {}),
        ...(monthlyBudgetUsdMicros !== undefined ? { monthlyBudgetUsdMicros } : {}),
        ...(zdrPreferred !== undefined ? { zdrPreferred } : {}),
        ...(encryptionTier !== undefined ? { encryptionTier } : {}),
        ...(offlineSyncPreference !== undefined ? { offlineSyncPreference } : {}),
        ...(promptCacheMode !== undefined ? { promptCacheMode } : {}),
        updatedMs: now,
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("accounts")
          .patch(existing.value._id, patch)
          .pipe(Effect.orDie);
        return yield* reader
          .table("accounts")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("accounts")
        .insert({
          accountId,
          ...patch,
        })
        .pipe(Effect.orDie);
      return yield* reader.table("accounts").get(id).pipe(Effect.orDie);
    }),
);

const listCreditGrantsInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "listCreditGrantsInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const rows = yield* reader
        .table("creditGrants")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .collect()
        .pipe(Effect.orDie);
      return [...rows].sort((a, b) => b.grantedAtMs - a.grantedAtMs);
    }),
);

export default GroupImpl.make(schema, accountsSpec)
  .pipe(
    Layer.provide(me),
    Layer.provide(upsertProfile),
    Layer.provide(registerDevice),
    Layer.provide(listDevices),
    Layer.provide(revokeSession),
    Layer.provide(getBalance),
    Layer.provide(getCreditStatus),
    Layer.provide(getReferralStats),
    Layer.provide(getCreditStatusInternal),
    Layer.provide(checkGitHubClaimedInternal),
    Layer.provide(checkGitHubHeliumClaimedInternal),
  )
  .pipe(
    Layer.provide(claimGitHubHeliumCreditsInternal),
    Layer.provide(claimGitHubStarterCreditsInternal),
    Layer.provide(bumpStarterCreditsTo100Internal),
    Layer.provide(grantCreditsInternal),
    Layer.provide(grantTeamCreditsInternal),
    Layer.provide(deductCreditsInternal),
    Layer.provide(listCreditLedgerInternal),
    Layer.provide(getUsageSummary),
    Layer.provide(getNetworkUsageSummary),
    Layer.provide(getUsageSummaryInternal),
    Layer.provide(getNetworkUsageSummaryInternal),
    Layer.provide(checkSessionRevoked),
    Layer.provide(revokeSessionInternal),
    Layer.provide(upsertBalanceInternal),
    Layer.provide(upsertReferralStatsInternal),
    Layer.provide(getAccountProfileInternal),
    Layer.provide(updateAccountBillingAndPrivacyInternal),
    Layer.provide(listCreditGrantsInternal),
    Layer.provide(RequireAccount),
    GroupImpl.finalize,
  );
