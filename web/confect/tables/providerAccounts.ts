import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  ProviderAccountStatusSchema,
  ProviderAuthKindSchema,
  ProviderBackendSchema,
  ProviderExecutionScopeSchema,
  ProviderKindSchema,
  ProviderModelInfoSchema,
} from "../shared/schemas";

/**
 * Client-readable connected provider account metadata table (#27).
 * Scoped by `accountId` + optional `teamId`. NEVER stores raw keys, OAuth tokens,
 * setup tokens, or encrypted secrets — all secrets live exclusively in
 * `providerAccountSecrets` (server-internal).
 */
export default Table.make(() =>
  Schema.Struct({
    providerAccountId: Schema.String,
    accountId: Schema.String,
    teamId: Schema.optional(Schema.String),
    provider: ProviderKindSchema,
    label: Schema.String,
    authKind: ProviderAuthKindSchema,
    backend: Schema.optional(ProviderBackendSchema),
    executionScope: ProviderExecutionScopeSchema,
    desktopHostId: Schema.optional(Schema.String),
    identitySummary: Schema.String,
    availableModels: Schema.Array(ProviderModelInfoSchema),
    status: ProviderAccountStatusSchema,
    statusDetail: Schema.optional(Schema.String),
    resetAtMs: Schema.optional(Schema.Number),
    updatedMs: Schema.Number,
  }),
)
  .index("by_accountId", ["accountId", "updatedMs"])
  .index("by_providerAccountId", ["providerAccountId"])
  .index("by_account_providerAccountId", ["accountId", "providerAccountId"])
  .index("by_account_desktopHostId", ["accountId", "desktopHostId"])
  .index("by_desktopHostId", ["desktopHostId"])
  .index("by_teamId", ["teamId", "updatedMs"]);
