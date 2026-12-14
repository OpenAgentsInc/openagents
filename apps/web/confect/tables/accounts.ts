import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  AccountPlanSchema,
  AccountPreferencesSchema,
  BillingAddressSchema,
  EncryptionTierSchema,
  OfflineSyncPreferenceSchema,
} from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    email: Schema.optional(Schema.String),
    displayName: Schema.optional(Schema.String),
    avatarUrl: Schema.optional(Schema.String),
    workosOrgId: Schema.optional(Schema.String),
    plan: Schema.optional(AccountPlanSchema),
    offlineSyncPreference: Schema.optional(OfflineSyncPreferenceSchema),
    preferences: Schema.optional(AccountPreferencesSchema),
    billingEmail: Schema.optional(Schema.NullOr(Schema.String)),
    billingAddress: Schema.optional(Schema.NullOr(BillingAddressSchema)),
    stripeCustomerId: Schema.optional(Schema.String),
    monthlyBudgetUsdMicros: Schema.optional(Schema.NullOr(Schema.Number)),
    zdrPreferred: Schema.optional(Schema.Boolean),
    encryptionTier: Schema.optional(EncryptionTierSchema),
    promptCacheMode: Schema.optional(
      Schema.Literals(["passthrough", "on", "off", "require"]),
    ),
    updatedMs: Schema.Number,
  }),
)
  .index("by_accountId", ["accountId"])
  .index("by_email", ["email"]);
