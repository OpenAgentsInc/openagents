import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Strictly server-internal table holding AES-256-GCM encrypted provider credentials
 * and short-lived encrypted pending PKCE OAuth transactions (`oauth_pending:<flowId>`).
 * NEVER exposed via any public Convex query or mutation.
 */
export default Table.make(() =>
  Schema.Struct({
    providerAccountId: Schema.String,
    accountId: Schema.String,
    recordKind: Schema.optional(Schema.Literals(["credential", "pending_oauth"])),
    secretEnc: Schema.String,
    keyVersion: Schema.String,
    expiresAtMs: Schema.optional(Schema.Number),
    refreshLockUntilMs: Schema.optional(Schema.Number),
    updatedMs: Schema.Number,
  }),
)
  .index("by_providerAccountId", ["providerAccountId"])
  .index("by_account_providerAccountId", ["accountId", "providerAccountId"])
  .index("by_accountId", ["accountId"])
  .index("by_expiresAtMs", ["expiresAtMs"])
  .index("by_recordKind_expiresAtMs", ["recordKind", "expiresAtMs"]);
