import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import githubStatusTable from "./_generated/tables/githubStatus";
import githubTokensTable from "./_generated/tables/githubTokens";
import RequireAccount from "./middleware/RequireAccount.spec";

export default GroupSpec.make()
  .addFunction(
    FunctionSpec.publicQuery({
      name: "getStatus",
      returns: () => Schema.NullOr(githubStatusTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "disconnect",
      returns: () => Schema.Null,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "setConnectionInternal",
      args: () => ({
        accountId: Schema.String,
        connected: Schema.Boolean,
        login: Schema.optional(Schema.String),
        scopes: Schema.Array(Schema.String),
        needsReauth: Schema.optional(Schema.Boolean),
        tokenEnc: Schema.String,
        keyVersion: Schema.String,
        expiresAtMs: Schema.optional(Schema.Number),
      }),
      returns: () => githubStatusTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getTokenInternal",
      args: () => ({ accountId: Schema.String }),
      returns: () => Schema.NullOr(githubTokensTable.Doc),
    }),
  );
