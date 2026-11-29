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
  Layer.provide(getReferralStats),
  Layer.provide(checkSessionRevoked),
  Layer.provide(revokeSessionInternal),
  Layer.provide(upsertBalanceInternal),
  Layer.provide(upsertReferralStatsInternal),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);
