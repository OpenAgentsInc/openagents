import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import environmentsTable from "./_generated/tables/environments";
import RequireAccount from "./middleware/RequireAccount.spec";
import { EnvironmentRepoSchema } from "./shared/schemas";

export class InvalidEnvironmentError extends Schema.TaggedError<
  InvalidEnvironmentError,
  { readonly brand: unique symbol }
>()("InvalidEnvironmentError", {
  reason: Schema.String,
}) {}

export class EnvironmentNotFoundError extends Schema.TaggedError<
  EnvironmentNotFoundError,
  { readonly brand: unique symbol }
>()("EnvironmentNotFoundError", {
  envId: Schema.String,
}) {}

export default GroupSpec.make()
  .middleware(RequireAccount)
  .addFunction(
    FunctionSpec.publicQuery({
      name: "list",
      returns: () => Schema.Array(environmentsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "get",
      args: () => ({ envId: Schema.String }),
      returns: () => Schema.NullOr(environmentsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "upsert",
      args: () => ({
        envId: Schema.optional(Schema.String),
        teamId: Schema.optional(Schema.String),
        name: Schema.String,
        description: Schema.optional(Schema.String),
        image: Schema.optional(Schema.String),
        repos: Schema.Array(EnvironmentRepoSchema),
        setupCommand: Schema.optional(Schema.String),
        isDefault: Schema.optional(Schema.Boolean),
      }),
      returns: () => environmentsTable.Doc,
      error: () => InvalidEnvironmentError,
    }),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "remove",
      args: () => ({ envId: Schema.String }),
      returns: () => Schema.Null,
      error: () => EnvironmentNotFoundError,
    }),
  );
