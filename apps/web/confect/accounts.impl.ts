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
  parseTeamCreditAccountId,
  recordCreditLedgerEntryInTx,
  resolveBillingAccountId,
  syncAccountBalanceFromGrantsInTx,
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

const STARTER_GRANT_TYPE = "github_starter_100";
const LEGACY_STARTER_GRANT_TYPE = "github_starter_50";
const STARTER_MAX_CLAIMS = 50;

const isStarterGrantType = (grantType: string): boolean =>
  grantType === STARTER_GRANT_TYPE || grantType === LEGACY_STARTER_GRANT_TYPE;

const normalizeMaxClaims = (maxClaims: number | undefined): number =>
  typeof maxClaims === "number" && Number.isFinite(maxClaims) && maxClaims > 0
    ? Math.trunc(maxClaims)
    : STARTER_MAX_CLAIMS;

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
  starterClaimsUsed: number,
  starterClaimsCap: number,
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
    if (isStarterGrantType(grant.grantType) && starterGrant === null) {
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

  const starterCapReached = true;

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
    starterClaimsUsed,
    starterClaimsCap,
    starterCapReached,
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
    const starterClaimsUsed = yield* readStarterClaimsCount();
    return computeCreditStatus(
      accountId,
      Option.getOrNull(balanceOpt),
      grants,
      nowMs,
      starterClaimsUsed,
      cap,
    );
  });

const syncAccountBalanceFromGrants = syncAccountBalanceFromGrantsInTx;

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

const executeCreditGrantInTx = (input: {
  readonly accountId: string;
  readonly grantId: string;
  readonly amountMicros: number;
  readonly expiresAtMs: number;
  readonly teamId?: string | undefined;
  readonly actorAccountId?: string | undefined;
  readonly grantType?: string | undefined;
  readonly reason?: string | undefined;
  readonly nowMs?: number | undefined;
}) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const now = input.nowMs ?? Date.now();
    const explicitTeamId = (input.teamId ?? "").trim();
    const parsedTeamId = parseTeamCreditAccountId(input.accountId);
    const resolvedTeamId = explicitTeamId.length > 0 ? explicitTeamId : (parsedTeamId ?? "");
    const cleanAccount =
      resolvedTeamId.length > 0
        ? teamCreditAccountId(resolvedTeamId)
        : input.accountId.trim();
    const cleanGrantId = input.grantId.trim();
    const micros = Number.isFinite(input.amountMicros) ? Math.trunc(input.amountMicros) : 0;
    const expiry = Number.isFinite(input.expiresAtMs) ? Math.trunc(input.expiresAtMs) : 0;
    const cleanGrantType = (input.grantType ?? "").trim() || "manual_grant";
    const cleanReason = (input.reason ?? "").trim() || cleanGrantType;
    const cleanActorId = (input.actorAccountId ?? "").trim() || undefined;

    if (!cleanAccount || !cleanGrantId || micros <= 0 || expiry <= now) {
      const status = yield* readAccountCreditStatus(cleanAccount, now);
      return {
        ok: false,
        alreadyGranted: false,
        grantId: cleanGrantId,
        amountMicros: Math.max(0, micros),
        expiresAtMs: Math.max(0, expiry),
        code: "invalid_grant",
        message:
          "accountId, grantId, positive amountMicros, and future expiresAtMs are required.",
        status,
      };
    }

    if (isStarterGrantType(cleanGrantType)) {
      const status = yield* readAccountCreditStatus(cleanAccount, now);
      return {
        ok: false,
        alreadyGranted: false,
        grantId: cleanGrantId,
        amountMicros: micros,
        expiresAtMs: expiry,
        code: "reserved_grant_type",
        message: "Starter credit grants are disabled.",
        status,
      };
    }

    if (resolvedTeamId.length > 0) {
      const team = yield* reader
        .table("teams")
        .index("by_teamId", (q) => q.eq("teamId", resolvedTeamId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(team)) {
        const status = yield* readAccountCreditStatus(cleanAccount, now);
        return {
          ok: false,
          alreadyGranted: false,
          grantId: cleanGrantId,
          amountMicros: micros,
          expiresAtMs: expiry,
          code: "team_not_found",
          message: `Team ${resolvedTeamId} was not found.`,
          status,
        };
      }
    }

    const existing = yield* reader
      .table("creditGrants")
      .index("by_grantId", (q) => q.eq("grantId", cleanGrantId))
      .first()
      .pipe(Effect.orDie);

    if (Option.isSome(existing)) {
      const status = yield* readAccountCreditStatus(cleanAccount, now);
      if (existing.value.accountId !== cleanAccount) {
        return {
          ok: false,
          alreadyGranted: false,
          grantId: cleanGrantId,
          amountMicros: existing.value.initialMicros,
          expiresAtMs: existing.value.expiresAtMs,
          code: "grant_id_conflict",
          message: `grantId ${cleanGrantId} is already assigned to another account.`,
          status,
        };
      }
      return {
        ok: true,
        alreadyGranted: true,
        grantId: existing.value.grantId,
        amountMicros: existing.value.initialMicros,
        expiresAtMs: existing.value.expiresAtMs,
        status,
      };
    }

    yield* writer
      .table("creditGrants")
      .insert({
        grantId: cleanGrantId,
        grantType: cleanGrantType,
        accountId: cleanAccount,
        ...(resolvedTeamId.length > 0 ? { teamId: resolvedTeamId } : {}),
        githubUserId: "",
        githubLogin: "",
        initialMicros: micros,
        remainingMicros: micros,
        grantedAtMs: now,
        expiresAtMs: expiry,
        updatedMs: now,
      })
      .pipe(Effect.orDie);

    const synced = yield* syncAccountBalanceFromGrants(cleanAccount, now);
    yield* recordCreditLedgerEntryInTx({
      entryId: `grant:${cleanGrantId}`,
      accountId: cleanAccount,
      ...(resolvedTeamId.length > 0 ? { teamId: resolvedTeamId } : {}),
      ...(cleanActorId !== undefined ? { actorAccountId: cleanActorId } : {}),
      kind: "grant",
      amountMicros: micros,
      balanceAfterMicros: synced.activePromo,
      reason: cleanReason,
      grantId: cleanGrantId,
      createdAtMs: now,
    });

    const status = yield* readAccountCreditStatus(cleanAccount, now);
    return {
      ok: true,
      alreadyGranted: false,
      grantId: cleanGrantId,
      amountMicros: micros,
      expiresAtMs: expiry,
      status,
    };
  });

const grantCreditsInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "grantCreditsInternal",
  ({ accountId, actorAccountId, amountMicros, expiresAtMs, grantId, grantType, nowMs, reason, teamId }) =>
    executeCreditGrantInTx({
      accountId,
      grantId,
      amountMicros,
      expiresAtMs,
      teamId,
      actorAccountId,
      grantType,
      reason,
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

const getUsageSummaryInternal = FunctionImpl.make(
  schema,
  accountsSpec,
  "getUsageSummaryInternal",
  ({ accountId, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const cleanAccount = accountId.trim();
      if (cleanAccount.length === 0) {
        return {
          todayTokens: 0,
          todayInputTokens: 0,
          todayOutputTokens: 0,
          todayCachedTokens: 0,
          todayUsdMicros: 0,
          monthUsdMicros: 0,
        };
      }

      const now = nowMs ?? Date.now();
      const d = new Date(now);
      const todayStartMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
      const monthStartMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);

      const rows = yield* reader
        .table("creditLedger")
        .index(
          "by_account_created",
          (q) => q.eq("accountId", cleanAccount).gte("createdAtMs", monthStartMs),
          "asc",
        )
        .collect()
        .pipe(Effect.orDie);

      let todayInputTokens = 0;
      let todayOutputTokens = 0;
      let todayCachedTokens = 0;
      let todayUsdMicros = 0;
      let monthUsdMicros = 0;

      for (const row of rows) {
        if (row.kind !== "debit") continue;
        const spend = Math.max(0, Math.trunc(row.amountMicros));
        monthUsdMicros += spend;
        if (row.createdAtMs >= todayStartMs) {
          todayUsdMicros += spend;
          const inp = Math.max(0, Math.trunc(row.inputTokens ?? 0));
          const out =
            Math.max(0, Math.trunc(row.outputTokens ?? 0)) +
            Math.max(0, Math.trunc(row.reasoningTokens ?? 0));
          const cached = Math.max(0, Math.trunc(row.cachedTokens ?? 0));
          todayInputTokens += inp;
          todayOutputTokens += out;
          todayCachedTokens += cached;
        }
      }

      return {
        todayTokens: todayInputTokens + todayOutputTokens,
        todayInputTokens,
        todayOutputTokens,
        todayCachedTokens,
        todayUsdMicros,
        monthUsdMicros,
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
  )
  .pipe(
    Layer.provide(claimGitHubStarterCreditsInternal),
    Layer.provide(bumpStarterCreditsTo100Internal),
    Layer.provide(grantCreditsInternal),
    Layer.provide(grantTeamCreditsInternal),
    Layer.provide(deductCreditsInternal),
    Layer.provide(listCreditLedgerInternal),
    Layer.provide(getUsageSummaryInternal),
    Layer.provide(checkSessionRevoked),
    Layer.provide(revokeSessionInternal),
    Layer.provide(upsertBalanceInternal),
    Layer.provide(upsertReferralStatsInternal),
    Layer.provide(RequireAccount),
    GroupImpl.finalize,
  );
