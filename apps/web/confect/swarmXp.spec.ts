import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import swarmRewardEpochsTable from "./_generated/tables/swarmRewardEpochs";
import xpBlindCanaryEpochsTable from "./_generated/tables/xpBlindCanaryEpochs";
import xpIdentityLinksTable from "./_generated/tables/xpIdentityLinks";
import xpPeerStrikeCooldownsTable from "./_generated/tables/xpPeerStrikeCooldowns";
import xpPendingChallengesTable from "./_generated/tables/xpPendingChallenges";
import xpVerifiedAwardsTable from "./_generated/tables/xpVerifiedAwards";

export const UpsertIdentityLinkResultSchema = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.optional(Schema.String),
  alreadyLinked: Schema.Boolean,
});

export const RecordVerifiedAwardResultSchema = Schema.Struct({
  ok: Schema.Boolean,
  alreadyRecorded: Schema.Boolean,
});

export const RevokeVerifiedAwardResultSchema = Schema.Struct({
  ok: Schema.Boolean,
  accountId: Schema.optional(Schema.String),
});

export const ReserveEpochBudgetResultSchema = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.optional(Schema.String),
  budgetMicros: Schema.Number,
  disbursedMicros: Schema.Number,
  remainingMicros: Schema.Number,
});

export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertIdentityLinkInternal",
      args: () => ({
        accountId: Schema.String,
        seederPubkey: Schema.String,
        githubUserId: Schema.optional(Schema.String),
        linkEventId: Schema.String,
        linkEventJson: Schema.String,
        linkedAtMs: Schema.Number,
        maxKeysPerAccount: Schema.Number,
      }),
      returns: () => UpsertIdentityLinkResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listIdentityLinksByAccountInternal",
      args: () => ({ accountId: Schema.String }),
      returns: () => Schema.Array(xpIdentityLinksTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getIdentityLinkByPubkeyInternal",
      args: () => ({ seederPubkey: Schema.String }),
      returns: () => Schema.NullOr(xpIdentityLinksTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "recordVerifiedAwardInternal",
      args: () => ({
        awardEventId: Schema.String,
        refereePubkey: Schema.String,
        questId: Schema.String,
        questCoordinate: Schema.String,
        uniquenessKey: Schema.String,
        seederPubkey: Schema.String,
        accountId: Schema.String,
        btmh: Schema.String,
        epoch: Schema.String,
        xp: Schema.Number,
        acceptedAtSec: Schema.Number,
        awardEventJson: Schema.String,
        xpClass: Schema.optional(
          Schema.Literals(["pirate", "pylon", "wizard", "rogue", "builder"]),
        ),
        rule: Schema.optional(Schema.String),
        atLevel: Schema.optional(Schema.String),
        receiptId: Schema.optional(Schema.String),
        verdictId: Schema.optional(Schema.String),
        productId: Schema.optional(Schema.String),
        createdAtMs: Schema.Number,
      }),
      returns: () => RecordVerifiedAwardResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listVerifiedAwardsByAccountInternal",
      args: () => ({ accountId: Schema.String }),
      returns: () => Schema.Array(xpVerifiedAwardsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listVerifiedAwardsByPubkeyInternal",
      args: () => ({ seederPubkey: Schema.String }),
      returns: () => Schema.Array(xpVerifiedAwardsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "revokeVerifiedAwardInternal",
      args: () => ({
        awardEventId: Schema.String,
        revocationEventId: Schema.String,
        revocationReason: Schema.String,
        revokedAtMs: Schema.Number,
      }),
      returns: () => RevokeVerifiedAwardResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "revokeVerifiedAwardsByReceiptInternal",
      args: () => ({
        receiptId: Schema.String,
        revocationEventId: Schema.String,
        revocationReason: Schema.String,
        revokedAtMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          revokedAwardIds: Schema.Array(Schema.String),
          accountId: Schema.optional(Schema.String),
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getRewardEpochInternal",
      args: () => ({ monthKey: Schema.String }),
      returns: () => Schema.NullOr(swarmRewardEpochsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "reserveEpochBudgetInternal",
      args: () => ({
        monthKey: Schema.String,
        defaultBudgetMicros: Schema.Number,
        deltaMicros: Schema.Number,
        nowMs: Schema.Number,
      }),
      returns: () => ReserveEpochBudgetResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "recordPeerStrikeInternal",
      args: () => ({
        providerPubkey: Schema.String,
        nowMs: Schema.Number,
        cooldownMs: Schema.Number,
        reason: Schema.String,
        verdictId: Schema.String,
      }),
      returns: () => xpPeerStrikeCooldownsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getPeerStrikeCooldownInternal",
      args: () => ({
        providerPubkey: Schema.String,
      }),
      returns: () => Schema.NullOr(xpPeerStrikeCooldownsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "registerBlindCanaryEpochInternal",
      args: () => ({
        epochId: Schema.String,
        promptDigests: Schema.Array(Schema.String),
        createdAtMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          code: Schema.optional(Schema.String),
          epoch: Schema.NullOr(xpBlindCanaryEpochsTable.Doc),
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getBlindCanaryEpochInternal",
      args: () => ({ epochId: Schema.String }),
      returns: () => Schema.NullOr(xpBlindCanaryEpochsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "retireBlindCanaryEpochInternal",
      args: () => ({
        epochId: Schema.String,
        retiredAtMs: Schema.Number,
        epochSecret: Schema.String,
        prompts: Schema.Array(Schema.String),
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          code: Schema.optional(Schema.String),
          epoch: Schema.NullOr(xpBlindCanaryEpochsTable.Doc),
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "createPendingChallengeInternal",
      args: () => ({
        challengeId: Schema.String,
        challengeNonce: Schema.String,
        accountId: Schema.String,
        seederPubkey: Schema.String,
        btmh: Schema.String,
        piecesRoot: Schema.String,
        totalBlocks: Schema.Number,
        blockIndices: Schema.Array(Schema.Number),
        epoch: Schema.String,
        issuedAtMs: Schema.Number,
        expiresAtMs: Schema.Number,
      }),
      returns: () => xpPendingChallengesTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "consumePendingChallengeInternal",
      args: () => ({
        challengeId: Schema.String,
        accountId: Schema.String,
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          code: Schema.optional(Schema.String),
          challenge: Schema.NullOr(xpPendingChallengesTable.Doc),
        }),
    }),
  );
