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

const getIdentityLinkByPubkeyInternal = FunctionImpl.make(
  schema,
  swarmXpSpec,
  "getIdentityLinkByPubkeyInternal",
  ({ seederPubkey }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("xpIdentityLinks")
        .index("by_seederPubkey", (q) => q.eq("seederPubkey", seederPubkey))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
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

const listVerifiedAwardsByPubkeyInternal = FunctionImpl.make(
  schema,
  swarmXpSpec,
  "listVerifiedAwardsByPubkeyInternal",
  ({ seederPubkey }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("xpVerifiedAwards")
        .index("by_seederPubkey", (q) => q.eq("seederPubkey", seederPubkey))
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

const recordPeerStrikeInternal = FunctionImpl.make(
  schema,
  swarmXpSpec,
  "recordPeerStrikeInternal",
  ({ providerPubkey, nowMs, cooldownMs, reason, verdictId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("xpPeerStrikeCooldowns")
        .index("by_providerPubkey", (q) => q.eq("providerPubkey", providerPubkey))
        .first()
        .pipe(Effect.orDie);

      const cooldownUntilMs = nowMs + Math.max(0, Math.trunc(cooldownMs));
      if (Option.isSome(existing)) {
        const activePrev =
          existing.value.cooldownUntilMs > nowMs ? existing.value.strikes : 0;
        yield* writer
          .table("xpPeerStrikeCooldowns")
          .patch(existing.value._id, {
            strikes: activePrev + 1,
            lastStrikeAtMs: nowMs,
            cooldownUntilMs,
            lastReason: reason,
            lastVerdictId: verdictId,
          })
          .pipe(Effect.orDie);
        return yield* reader
          .table("xpPeerStrikeCooldowns")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("xpPeerStrikeCooldowns")
        .insert({
          providerPubkey,
          strikes: 1,
          lastStrikeAtMs: nowMs,
          cooldownUntilMs,
          lastReason: reason,
          lastVerdictId: verdictId,
        })
        .pipe(Effect.orDie);
      return yield* reader
        .table("xpPeerStrikeCooldowns")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const getPeerStrikeCooldownInternal = FunctionImpl.make(
  schema,
  swarmXpSpec,
  "getPeerStrikeCooldownInternal",
  ({ providerPubkey }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("xpPeerStrikeCooldowns")
        .index("by_providerPubkey", (q) => q.eq("providerPubkey", providerPubkey))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const registerBlindCanaryEpochInternal = FunctionImpl.make(
  schema,
  swarmXpSpec,
  "registerBlindCanaryEpochInternal",
  ({ epochId, promptDigests, createdAtMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("xpBlindCanaryEpochs")
        .index("by_epochId", (q) => q.eq("epochId", epochId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        return {
          ok: false,
          code: "already_exists",
          epoch: existing.value,
        };
      }

      const id = yield* writer
        .table("xpBlindCanaryEpochs")
        .insert({
          epochId,
          status: "active",
          createdAtMs,
          retiredAtMs: null,
          promptDigests: [...promptDigests],
          epochSecret: null,
          prompts: null,
        })
        .pipe(Effect.orDie);

      const saved = yield* reader
        .table("xpBlindCanaryEpochs")
        .get(id)
        .pipe(Effect.orDie);
      return { ok: true, epoch: saved };
    }),
);

const getBlindCanaryEpochInternal = FunctionImpl.make(
  schema,
  swarmXpSpec,
  "getBlindCanaryEpochInternal",
  ({ epochId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("xpBlindCanaryEpochs")
        .index("by_epochId", (q) => q.eq("epochId", epochId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const retireBlindCanaryEpochInternal = FunctionImpl.make(
  schema,
  swarmXpSpec,
  "retireBlindCanaryEpochInternal",
  ({ epochId, retiredAtMs, epochSecret, prompts }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("xpBlindCanaryEpochs")
        .index("by_epochId", (q) => q.eq("epochId", epochId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existing)) {
        return { ok: false, code: "not_found", epoch: null };
      }
      if (existing.value.status === "retired") {
        return { ok: true, epoch: existing.value };
      }

      yield* writer
        .table("xpBlindCanaryEpochs")
        .patch(existing.value._id, {
          status: "retired",
          retiredAtMs,
          epochSecret,
          prompts: [...prompts],
        })
        .pipe(Effect.orDie);

      const updated = yield* reader
        .table("xpBlindCanaryEpochs")
        .get(existing.value._id)
        .pipe(Effect.orDie);
      return { ok: true, epoch: updated };
    }),
);

const createPendingChallengeInternal = FunctionImpl.make(
  schema,
  swarmXpSpec,
  "createPendingChallengeInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const id = yield* writer
        .table("xpPendingChallenges")
        .insert({
          challengeId: args.challengeId,
          challengeNonce: args.challengeNonce,
          accountId: args.accountId,
          seederPubkey: args.seederPubkey,
          btmh: args.btmh,
          piecesRoot: args.piecesRoot,
          totalBlocks: args.totalBlocks,
          blockIndices: [...args.blockIndices],
          epoch: args.epoch,
          issuedAtMs: args.issuedAtMs,
          expiresAtMs: args.expiresAtMs,
          consumed: false,
        })
        .pipe(Effect.orDie);
      return yield* reader
        .table("xpPendingChallenges")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const consumePendingChallengeInternal = FunctionImpl.make(
  schema,
  swarmXpSpec,
  "consumePendingChallengeInternal",
  ({ challengeId, accountId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("xpPendingChallenges")
        .index("by_challengeId", (q) => q.eq("challengeId", challengeId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isNone(existing) || existing.value.accountId !== accountId) {
        return { ok: false, code: "not_found", challenge: null };
      }
      if (existing.value.consumed) {
        return { ok: false, code: "already_consumed", challenge: existing.value };
      }

      yield* writer
        .table("xpPendingChallenges")
        .patch(existing.value._id, { consumed: true })
        .pipe(Effect.orDie);

      const updated = yield* reader
        .table("xpPendingChallenges")
        .get(existing.value._id)
        .pipe(Effect.orDie);
      return { ok: true, challenge: updated };
    }),
);

export default GroupImpl.make(schema, swarmXpSpec).pipe(
  Layer.provide(
    Layer.mergeAll(
      upsertIdentityLinkInternal,
      listIdentityLinksByAccountInternal,
      getIdentityLinkByPubkeyInternal,
      recordVerifiedAwardInternal,
      listVerifiedAwardsByAccountInternal,
      listVerifiedAwardsByPubkeyInternal,
      revokeVerifiedAwardInternal,
      revokeVerifiedAwardsByReceiptInternal,
      getRewardEpochInternal,
      reserveEpochBudgetInternal,
      recordPeerStrikeInternal,
      getPeerStrikeCooldownInternal,
      registerBlindCanaryEpochInternal,
      getBlindCanaryEpochInternal,
      retireBlindCanaryEpochInternal,
      createPendingChallengeInternal,
      consumePendingChallengeInternal,
    ),
  ),
  GroupImpl.finalize,
);
