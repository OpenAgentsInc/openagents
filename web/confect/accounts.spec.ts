import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import accountBalancesTable from "./_generated/tables/accountBalances";
import accountsTable from "./_generated/tables/accounts";
import devicesTable from "./_generated/tables/devices";
import referralStatsTable from "./_generated/tables/referralStats";
import RequireAccount from "./middleware/RequireAccount.spec";
import { AccountPreferencesSchema } from "./shared/schemas";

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
      returns: () => Schema.NullOr(accountBalancesTable.Doc),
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
  );
