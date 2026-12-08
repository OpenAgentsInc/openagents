import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import swarmXpSpec from "./swarmXp.spec";

const upsertIdentityLinkInternal = FunctionImpl.make(
  schema,
  swarmXpSpec,
  "upsertIdentityLinkInternal",
  ({
    accountId,
    seederPubkey,
    githubUserId,
    linkEventId,
    linkEventJson,
    linkedAtMs,
    maxKeysPerAccount,
  }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existingKey = yield* reader
        .table("xpIdentityLinks")
        .index("by_seederPubkey", (q) => q.eq("seederPubkey", seederPubkey))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existingKey)) {
        if (existingKey.value.accountId !== accountId) {
          return {
            ok: false,
            code: "already_linked_elsewhere",
            alreadyLinked: false,
          };
        }
        return { ok: true, alreadyLinked: true };
      }

      const cleanGh = githubUserId?.trim();
      if (cleanGh && cleanGh.length > 0) {
        const ghRows = yield* reader
          .table("xpIdentityLinks")
          .index("by_githubUserId", (q) => q.eq("githubUserId", cleanGh))
          .collect()
          .pipe(Effect.orDie);
        const ownedByOther = ghRows.some((r) => r.accountId !== accountId);
        if (ownedByOther) {
          return {
            ok: false,
            code: "sybil_limit_reached",
            alreadyLinked: false,
          };
        }
      }

      const acctRows = yield* reader
        .table("xpIdentityLinks")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .collect()
        .pipe(Effect.orDie);
      if (acctRows.length >= maxKeysPerAccount) {
        return {
          ok: false,
          code: "sybil_limit_reached",
          alreadyLinked: false,
        };
      }

      yield* writer
        .table("xpIdentityLinks")
        .insert({
          accountId,
          seederPubkey,
          ...(cleanGh && cleanGh.length > 0 ? { githubUserId: cleanGh } : {}),
          linkEventId,
          linkEventJson,
          linkedAtMs,
        })
        .pipe(Effect.orDie);

      return { ok: true, alreadyLinked: false };
    }),
);

const listIdentityLinksByAccountInternal = FunctionImpl.make(
  schema,
  swarmXpSpec,
  "listIdentityLinksByAccountInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("xpIdentityLinks")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .collect()
        .pipe(Effect.orDie);
    }),
);

const recordVerifiedAwardInternal = FunctionImpl.make(
  schema,
  swarmXpSpec,
  "recordVerifiedAwardInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const existingKey = yield* reader
        .table("xpVerifiedAwards")
        .index("by_uniquenessKey", (q) =>
          q.eq("uniquenessKey", args.uniquenessKey),
        )
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(existingKey)) {
        return { ok: true, alreadyRecorded: true };
      }

      const existingId = yield* reader
        .table("xpVerifiedAwards")
        .index("by_awardEventId", (q) =>
          q.eq("awardEventId", args.awardEventId),
        )
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(existingId)) {
        return { ok: true, alreadyRecorded: true };
      }

      yield* writer
        .table("xpVerifiedAwards")
        .insert({
          awardEventId: args.awardEventId,
          refereePubkey: args.refereePubkey,
          questId: args.questId,
          questCoordinate: args.questCoordinate,
          uniquenessKey: args.uniquenessKey,
          seederPubkey: args.seederPubkey,
          accountId: args.accountId,
          btmh: args.btmh,
          epoch: args.epoch,
          xp: args.xp,
          acceptedAtSec: args.acceptedAtSec,
          awardEventJson: args.awardEventJson,
          ...(args.xpClass !== undefined ? { xpClass: args.xpClass } : {}),
          ...(args.rule !== undefined ? { rule: args.rule } : {}),
          ...(args.atLevel !== undefined ? { atLevel: args.atLevel } : {}),
          ...(args.receiptId !== undefined ? { receiptId: args.receiptId } : {}),
          ...(args.verdictId !== undefined ? { verdictId: args.verdictId } : {}),
          ...(args.productId !== undefined ? { productId: args.productId } : {}),
          createdAtMs: args.createdAtMs,
        })
        .pipe(Effect.orDie);

      return { ok: true, alreadyRecorded: false };
    }),
);

const listVerifiedAwardsByAccountInternal = FunctionImpl.make(
  schema,
  swarmXpSpec,
  "listVerifiedAwardsByAccountInternal",
  ({ accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("xpVerifiedAwards")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .collect()
        .pipe(Effect.orDie);
    }),
);

const revokeVerifiedAwardInternal = FunctionImpl.make(
  schema,
  swarmXpSpec,
  "revokeVerifiedAwardInternal",
  ({ awardEventId, revocationEventId, revocationReason, revokedAtMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const found = yield* reader
        .table("xpVerifiedAwards")
        .index("by_awardEventId", (q) => q.eq("awardEventId", awardEventId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(found)) {
        return { ok: false };
      }

      yield* writer
        .table("xpVerifiedAwards")
        .patch(found.value._id, {
          revokedAtMs,
          revocationEventId,
          revocationReason,
        })
        .pipe(Effect.orDie);

      return { ok: true, accountId: found.value.accountId };
    }),
);

const revokeVerifiedAwardsByReceiptInternal = FunctionImpl.make(
  schema,
  swarmXpSpec,
  "revokeVerifiedAwardsByReceiptInternal",
  ({ receiptId, revocationEventId, revocationReason, revokedAtMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const matching = yield* reader
        .table("xpVerifiedAwards")
        .index("by_receiptId", (q) => q.eq("receiptId", receiptId))
        .collect()
        .pipe(Effect.orDie);

      if (matching.length === 0) {
        return { ok: false, revokedAwardIds: [] };
      }

      const revokedAwardIds: Array<string> = [];
      let accountId: string | undefined;
      for (const row of matching) {
        accountId ??= row.accountId;
        if (row.revokedAtMs === undefined) {
          yield* writer
            .table("xpVerifiedAwards")
            .patch(row._id, {
              revokedAtMs,
              revocationEventId,
              revocationReason,
            })
            .pipe(Effect.orDie);
        }
        revokedAwardIds.push(row.awardEventId);
      }

      return {
        ok: true,
        revokedAwardIds,
        ...(accountId !== undefined ? { accountId } : {}),
      };
    }),
);

const getRewardEpochInternal = FunctionImpl.make(
  schema,
  swarmXpSpec,
  "getRewardEpochInternal",
  ({ monthKey }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("swarmRewardEpochs")
        .index("by_monthKey", (q) => q.eq("monthKey", monthKey))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const reserveEpochBudgetInternal = FunctionImpl.make(
  schema,
  swarmXpSpec,
  "reserveEpochBudgetInternal",
  ({ monthKey, defaultBudgetMicros, deltaMicros, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;

      const found = yield* reader
        .table("swarmRewardEpochs")
        .index("by_monthKey", (q) => q.eq("monthKey", monthKey))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(found)) {
        const budget = Math.max(0, Math.trunc(defaultBudgetMicros));
        const delta = Math.max(0, Math.trunc(deltaMicros));
        if (delta > budget) {
          return {
            ok: false,
            code: "budget_pool_exhausted",
            budgetMicros: budget,
            disbursedMicros: 0,
            remainingMicros: budget,
          };
        }
        yield* writer
          .table("swarmRewardEpochs")
          .insert({
            monthKey,
            budgetMicros: budget,
            disbursedMicros: delta,
            grantCount: delta > 0 ? 1 : 0,
            status: "open",
            updatedMs: nowMs,
          })
          .pipe(Effect.orDie);
        return {
          ok: true,
          budgetMicros: budget,
          disbursedMicros: delta,
          remainingMicros: budget - delta,
        };
      }

      const row = found.value;
      if (row.status !== "open") {
        return {
          ok: false,
          code: "epoch_not_open",
          budgetMicros: row.budgetMicros,
          disbursedMicros: row.disbursedMicros,
          remainingMicros: Math.max(0, row.budgetMicros - row.disbursedMicros),
        };
      }

      const delta = Math.max(0, Math.trunc(deltaMicros));
      if (row.disbursedMicros + delta > row.budgetMicros) {
        return {
          ok: false,
          code: "budget_pool_exhausted",
          budgetMicros: row.budgetMicros,
          disbursedMicros: row.disbursedMicros,
          remainingMicros: Math.max(0, row.budgetMicros - row.disbursedMicros),
        };
      }

      const nextDisbursed = row.disbursedMicros + delta;
      yield* writer
        .table("swarmRewardEpochs")
        .patch(row._id, {
          disbursedMicros: nextDisbursed,
          grantCount: row.grantCount + (delta > 0 ? 1 : 0),
          updatedMs: nowMs,
        })
        .pipe(Effect.orDie);

      return {
        ok: true,
        budgetMicros: row.budgetMicros,
        disbursedMicros: nextDisbursed,
        remainingMicros: Math.max(0, row.budgetMicros - nextDisbursed),
      };
    }),
);

export default GroupImpl.make(schema, swarmXpSpec).pipe(
  Layer.provide(
    Layer.mergeAll(
      upsertIdentityLinkInternal,
      listIdentityLinksByAccountInternal,
      recordVerifiedAwardInternal,
      listVerifiedAwardsByAccountInternal,
      revokeVerifiedAwardInternal,
      revokeVerifiedAwardsByReceiptInternal,
      getRewardEpochInternal,
      reserveEpochBudgetInternal,
    ),
  ),
  GroupImpl.finalize,
);
