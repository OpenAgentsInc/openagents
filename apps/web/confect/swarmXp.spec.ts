import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import swarmRewardEpochsTable from "./_generated/tables/swarmRewardEpochs";
import xpIdentityLinksTable from "./_generated/tables/xpIdentityLinks";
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
  );
