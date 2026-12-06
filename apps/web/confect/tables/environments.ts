import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { EnvironmentKindSchema } from "../shared/protocolPrimitives";
import { EnvironmentRepoSchema } from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    envId: Schema.String,
    teamId: Schema.optional(Schema.String),
    projectId: Schema.optional(Schema.String),
    envKind: Schema.optional(EnvironmentKindSchema),
    name: Schema.String,
    description: Schema.String,
    image: Schema.String,
    repos: Schema.Array(EnvironmentRepoSchema),
    setupCommand: Schema.String,
    networkingJson: Schema.optional(Schema.String),
    packagesJson: Schema.optional(Schema.String),
    envKeyDigest: Schema.optional(Schema.String),
    archivedAtMs: Schema.optional(Schema.Number),
    isDefault: Schema.Boolean,
    updatedMs: Schema.Number,
  }),
)
  .index("by_account_envId", ["accountId", "envId"])
  .index("by_account_default", ["accountId", "isDefault"])
  .index("by_team", ["teamId", "updatedMs"]);
