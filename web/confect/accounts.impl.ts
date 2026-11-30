import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import accountsSpec, { InvalidSessionRevocationError } from "./accounts.spec";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";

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

const STARTER_GRANT_TYPE = "github_starter_50";
const STARTER_CREDIT_MICROS = 50_000_000;
const STARTER_CREDIT_EXPIRY_MS = 3 * 24 * 60 * 60 * 1000;
const STARTER_GITHUB_MIN_AGE_DAYS = 30;
const STARTER_GITHUB_MIN_AGE_MS = STARTER_GITHUB_MIN_AGE_DAYS * 24 * 60 * 60 * 1000;

interface CreditGrantRow {
  readonly grantId: string;
  readonly grantType: string;
  readonly accountId: string;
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
) => {
  let activeTotal = 0;
  let nearestExpiryMs: number | null = null;
  let updatedMs = balance?.updatedMs ?? 0;
  let starterGrant: {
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
  } | null = null;

  for (const grant of grants) {
    if (grant.updatedMs > updatedMs) updatedMs = grant.updatedMs;
    const remaining = Math.max(0, Math.trunc(grant.remainingMicros));
    const expired = nowMs >= grant.expiresAtMs;
    const activeMicros = expired ? 0 : remaining;
    if (grant.grantType === STARTER_GRANT_TYPE && starterGrant === null) {
      starterGrant = {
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
    }
    if (activeMicros > 0) {
      activeTotal += activeMicros;
      if (nearestExpiryMs === null || grant.expiresAtMs < nearestExpiryMs) {
        nearestExpiryMs = grant.expiresAtMs;
      }
    }
  }

  if (grants.length === 0 && balance !== null) {
    const expiry = balance.promoNearestExpiryMs;
    const isExpired = expiry !== null && nowMs >= expiry;
    const activePromo = isExpired ? 0 : Math.max(0, Math.trunc(balance.promoMicros));
    return {
      accountId,
      balanceUsdMicros: activePromo,
      starterClaimed: false,
      starterGrant: null,
      nearestExpiryMs: expiry,
      updatedMs,
    };
  }

  if (nearestExpiryMs === null && starterGrant !== null) {
    nearestExpiryMs = starterGrant.expiresAtMs;
  }

  return {
    accountId,
    balanceUsdMicros: activeTotal,
    starterClaimed: starterGrant !== null,
    starterGrant,
    nearestExpiryMs,
    updatedMs,
  };
};

const readAccountCreditStatus = (accountId: string, nowMs: number) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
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
    return computeCreditStatus(
      accountId,
      Option.getOrNull(balanceOpt),
      grants,
      nowMs,
    );
  });

const syncAccountBalanceFromGrants = (accountId: string, nowMs: number) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const grants = yield* reader
      .table("creditGrants")
      .index("by_accountId", (q) => q.eq("accountId", accountId))
      .collect()
      .pipe(Effect.orDie);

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
    if (nearestExpiryMs === null && grants.length > 0) {
      nearestExpiryMs = grants[0]!.expiresAtMs;
    }

    const existing = yield* reader
      .table("accountBalances")
      .index("by_accountId", (q) => q.eq("accountId", accountId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isSome(existing)) {
      yield* writer
        .table("accountBalances")
        .patch(existing.value._id, {
          promoMicros: activePromo,
          promoNearestExpiryMs: nearestExpiryMs,
          updatedMs: Math.max(nowMs, existing.value.updatedMs + 1),
        })
        .pipe(Effect.orDie);
    } else {
      yield* writer
        .table("accountBalances")
        .insert({
          accountId,
          paidMsat: 0,
          promoMicros: activePromo,
          promoNearestExpiryMs: nearestExpiryMs,
          updatedMs: nowMs,
        })
        .pipe(Effect.orDie);
    }

    return { activePromo, nearestExpiryMs };
  });

const getBalance = FunctionImpl.make(schema, accountsSpec, "getBalance", () =>
  Effect.gen(function* () {
    const account = yield* CurrentAccount;
    const reader = yield* DatabaseReader;

    const existing = yield* reader
      .table("accountBalances")
      .index("by_accountId", (q) => q.eq("accountId", account.accountId))
      .first()
      .pipe(Effect.orDie);

    return Option.getOrNull(existing);
  }),
);

const getCreditStatus = FunctionImpl.make(
  schema,
  accountsSpec,
  "getCreditStatus",
  () =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* readAccountCreditStatus(account.accountId, Date.now());
    }),
);

const getCreditStatusInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "getCreditStatusInternal",
  ({ accountId, nowMs }) => readAccountCreditStatus(accountId, nowMs ?? Date.now()),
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

const claimGitHubStarterCreditsInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "claimGitHubStarterCreditsInternal",
  ({ accountId, githubCreatedAtMs, githubLogin, githubUserId, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = nowMs ?? Date.now();
      const cleanAccount = accountId.trim();
      const cleanGhId = githubUserId.trim();
      const cleanGhLogin = githubLogin.trim();

      if (!cleanAccount || !cleanGhId) {
        const status = yield* readAccountCreditStatus(cleanAccount, now);
        return {
          ok: false,
          alreadyClaimedBySelf: false,
          code: "github_required",
          message: "A verified GitHub account is required to claim $50 of credits.",
          status,
        };
      }

      const byGithub = yield* reader
        .table("creditGrants")
        .index("by_githubUserId", (q) => q.eq("githubUserId", cleanGhId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(byGithub)) {
        if (byGithub.value.accountId === cleanAccount) {
          const status = yield* readAccountCreditStatus(cleanAccount, now);
          return {
            ok: true,
            alreadyClaimedBySelf: true,
            status,
          };
        }
        const status = yield* readAccountCreditStatus(cleanAccount, now);
        return {
          ok: false,
          alreadyClaimedBySelf: false,
          code: "github_already_claimed",
          message: `GitHub account @${cleanGhLogin || byGithub.value.githubLogin} has already claimed its $50 credit batch.`,
          status,
        };
      }

      const byAccount = yield* reader
        .table("creditGrants")
        .index("by_accountId", (q) => q.eq("accountId", cleanAccount))
        .collect()
        .pipe(Effect.orDie);

      const existingStarter = byAccount.find((g) => g.grantType === STARTER_GRANT_TYPE);
      if (existingStarter !== undefined) {
        const status = yield* readAccountCreditStatus(cleanAccount, now);
        return {
          ok: true,
          alreadyClaimedBySelf: true,
          status,
        };
      }

      if (
        !Number.isFinite(githubCreatedAtMs) ||
        githubCreatedAtMs <= 0 ||
        now - githubCreatedAtMs < STARTER_GITHUB_MIN_AGE_MS
      ) {
        const ageDays =
          Number.isFinite(githubCreatedAtMs) && githubCreatedAtMs > 0
            ? Math.max(0, Math.floor((now - githubCreatedAtMs) / (24 * 60 * 60 * 1000)))
            : null;
        const status = yield* readAccountCreditStatus(cleanAccount, now);
        return {
          ok: false,
          alreadyClaimedBySelf: false,
          code: "github_account_too_new",
          message:
            ageDays !== null
              ? `GitHub account @${cleanGhLogin || cleanGhId} is ${ageDays} day${ageDays === 1 ? "" : "s"} old. Your GitHub account must be at least ${STARTER_GITHUB_MIN_AGE_DAYS} days old to claim $50 of credits.`
              : `Your GitHub account must be at least ${STARTER_GITHUB_MIN_AGE_DAYS} days old to claim $50 of credits.`,
          status,
        };
      }

      const grantId = `${STARTER_GRANT_TYPE}:${cleanGhId}`;
      const expiresAtMs = now + STARTER_CREDIT_EXPIRY_MS;

      yield* writer
        .table("creditGrants")
        .insert({
          grantId,
          grantType: STARTER_GRANT_TYPE,
          accountId: cleanAccount,
          githubUserId: cleanGhId,
          githubLogin: cleanGhLogin || cleanGhId,
          initialMicros: STARTER_CREDIT_MICROS,
          remainingMicros: STARTER_CREDIT_MICROS,
          grantedAtMs: now,
          expiresAtMs,
          updatedMs: now,
        })
        .pipe(Effect.orDie);

      yield* syncAccountBalanceFromGrants(cleanAccount, now);
      const status = yield* readAccountCreditStatus(cleanAccount, now);

      return {
        ok: true,
        alreadyClaimedBySelf: false,
        status,
      };
    }),
);

const deductCreditsInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "deductCreditsInternal",
  ({ accountId, amountMicros, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = nowMs ?? Date.now();
      const requested = Math.max(0, Math.trunc(Number.isFinite(amountMicros) ? amountMicros : 0));

      const grants = yield* reader
        .table("creditGrants")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .collect()
        .pipe(Effect.orDie);

      // Spend soonest-expiring active grants first.
      const activeGrants = grants
        .filter((g) => now < g.expiresAtMs && g.remainingMicros > 0)
        .sort((a, b) => a.expiresAtMs - b.expiresAtMs);

      let toDeduct = requested;
      let deducted = 0;

      for (const grant of activeGrants) {
        if (toDeduct <= 0) break;
        const available = Math.max(0, Math.trunc(grant.remainingMicros));
        const take = Math.min(available, toDeduct);
        if (take > 0) {
          yield* writer
            .table("creditGrants")
            .patch(grant._id, {
              remainingMicros: available - take,
              updatedMs: now,
            })
            .pipe(Effect.orDie);
          toDeduct -= take;
          deducted += take;
        }
      }

      if (grants.length > 0) {
        const synced = yield* syncAccountBalanceFromGrants(accountId, now);
        return {
          ok: true,
          deductedMicros: deducted,
          balanceUsdMicros: synced.activePromo,
          nearestExpiryMs: synced.nearestExpiryMs,
        };
      }

      // Legacy fallback: deduct directly from accountBalances if no grant rows exist.
      const existing = yield* reader
        .table("accountBalances")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existing)) {
        return {
          ok: true,
          deductedMicros: 0,
          balanceUsdMicros: 0,
          nearestExpiryMs: null,
        };
      }

      const expiry = existing.value.promoNearestExpiryMs;
      const expired = expiry !== null && now >= expiry;
      const currentPromo = expired ? 0 : Math.max(0, Math.trunc(existing.value.promoMicros));
      const take = Math.min(currentPromo, requested);
      const nextPromo = Math.max(0, currentPromo - take);

      yield* writer
        .table("accountBalances")
        .patch(existing.value._id, {
          promoMicros: nextPromo,
          updatedMs: Math.max(now, existing.value.updatedMs + 1),
        })
        .pipe(Effect.orDie);

      return {
        ok: true,
        deductedMicros: take,
        balanceUsdMicros: nextPromo,
        nearestExpiryMs: expiry,
      };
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

export default GroupImpl.make(schema, accountsSpec).pipe(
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
  Layer.provide(claimGitHubStarterCreditsInternal),
  Layer.provide(deductCreditsInternal),
  Layer.provide(checkSessionRevoked),
  Layer.provide(revokeSessionInternal),
  Layer.provide(upsertBalanceInternal),
  Layer.provide(upsertReferralStatsInternal),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);
