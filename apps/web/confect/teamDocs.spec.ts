/**
 * Team docs (docs/team-docs/README.md): pages a team writes together. Every
 * public function has an `*Internal` twin taking `accountId`, for the HTTP
 * server.
 */
import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import { Id } from "./_generated/id";
import RequireAccount from "./middleware/RequireAccount.spec";
import { TeamDocAccessSchema } from "./shared/schemas";

/** The doc does not exist, or the caller cannot see it. */
export class TeamDocNotFoundError extends Schema.TaggedError<
  TeamDocNotFoundError,
  { readonly brand: unique symbol }
>()("TeamDocNotFoundError", {
  docId: Schema.String,
}) {}

/** The caller can see the doc or team but may not change it. */
export class TeamDocAccessDeniedError extends Schema.TaggedError<
  TeamDocAccessDeniedError,
  { readonly brand: unique symbol }
>()("TeamDocAccessDeniedError", {
  reason: Schema.String,
}) {}

export class InvalidTeamDocError extends Schema.TaggedError<
  InvalidTeamDocError,
  { readonly brand: unique symbol }
>()("InvalidTeamDocError", {
  reason: Schema.String,
}) {}

export const TeamDocErrorUnion = Schema.Union([
  TeamDocNotFoundError,
  TeamDocAccessDeniedError,
  InvalidTeamDocError,
]);

const summaryFields = {
  docId: Schema.String,
  teamId: Schema.String,
  title: Schema.String,
  access: TeamDocAccessSchema,
  updatedMs: Schema.Number,
  updatedByName: Schema.NullOr(Schema.String),
};

export const TeamDocSummaryResult = Schema.Struct(summaryFields);
export type TeamDocSummaryResult = typeof TeamDocSummaryResult.Type;

export const TeamDocImageResult = Schema.Struct({
  imageId: Schema.String,
  url: Schema.String,
  mimeType: Schema.String,
});
export type TeamDocImageResult = typeof TeamDocImageResult.Type;

export const TeamDocDetailResult = Schema.Struct({
  ...summaryFields,
  memberAccountIds: Schema.Array(Schema.String),
  docJson: Schema.String,
  version: Schema.Number,
  canWrite: Schema.Boolean,
  archived: Schema.Boolean,
  createdByAccountId: Schema.String,
  images: Schema.Array(TeamDocImageResult),
});
export type TeamDocDetailResult = typeof TeamDocDetailResult.Type;

export const TeamDocActorKindSchema = Schema.Literals(["human", "agent"]);

export const TeamDocStepResult = Schema.Struct({
  version: Schema.Number,
  stepJson: Schema.String,
  clientId: Schema.String,
  actorKind: Schema.optional(TeamDocActorKindSchema),
  actorLabel: Schema.optional(Schema.String),
  agentRunId: Schema.optional(Schema.String),
});
export type TeamDocStepResult = typeof TeamDocStepResult.Type;

export const TeamDocStepsSinceResult = Schema.Struct({
  version: Schema.Number,
  steps: Schema.Array(TeamDocStepResult),
});
export type TeamDocStepsSinceResult = typeof TeamDocStepsSinceResult.Type;

export const TeamDocPushResult = Schema.Struct({
  ok: Schema.Boolean,
  version: Schema.Number,
});
export type TeamDocPushResult = typeof TeamDocPushResult.Type;

export const TeamDocApplyEditResult = Schema.Struct({
  ok: Schema.Boolean,
  version: Schema.Number,
  stepsApplied: Schema.Number,
});
export type TeamDocApplyEditResult = typeof TeamDocApplyEditResult.Type;

const OkResult = Schema.Struct({ ok: Schema.Boolean });
const CreatedResult = Schema.Struct({ docId: Schema.String });
const UploadUrlResult = Schema.Struct({ uploadUrl: Schema.String });
const AttachedImageResult = Schema.Struct({
  imageId: Schema.String,
  url: Schema.String,
});

const account = { accountId: Schema.String };

const listArgs = { teamId: Schema.String };
const docArgs = { docId: Schema.String };
const stepsSinceArgs = { docId: Schema.String, version: Schema.Number };
const pushStepsArgs = {
  docId: Schema.String,
  version: Schema.Number,
  steps: Schema.Array(Schema.String),
  clientId: Schema.String,
  actorKind: Schema.optional(TeamDocActorKindSchema),
  actorLabel: Schema.optional(Schema.String),
  agentRunId: Schema.optional(Schema.String),
};
const applyEditArgs = {
  docId: Schema.String,
  docJson: Schema.String,
  clientId: Schema.optional(Schema.String),
  actorKind: Schema.optional(TeamDocActorKindSchema),
  actorLabel: Schema.optional(Schema.String),
  agentRunId: Schema.optional(Schema.String),
};
const createArgs = {
  teamId: Schema.String,
  title: Schema.String,
  access: TeamDocAccessSchema,
  memberAccountIds: Schema.Array(Schema.String),
};
const updateArgs = {
  docId: Schema.String,
  title: Schema.optional(Schema.String),
  access: Schema.optional(TeamDocAccessSchema),
  memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
  archived: Schema.optional(Schema.Boolean),
};
const replaceContentArgs = { docId: Schema.String, docJson: Schema.String };
const attachImageArgs = {
  docId: Schema.String,
  storageId: Id("_storage"),
  mimeType: Schema.String,
  byteLength: Schema.Number,
};

export default GroupSpec.make()
  // ---- Public, for signed-in clients ----
  .addFunction(
    FunctionSpec.publicQuery({
      name: "list",
      args: () => listArgs,
      returns: () => Schema.Array(TeamDocSummaryResult),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "get",
      args: () => docArgs,
      returns: () => Schema.NullOr(TeamDocDetailResult),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "stepsSince",
      args: () => stepsSinceArgs,
      returns: () => TeamDocStepsSinceResult,
      error: () => TeamDocErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "pushSteps",
      args: () => pushStepsArgs,
      returns: () => TeamDocPushResult,
      error: () => TeamDocErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "create",
      args: () => createArgs,
      returns: () => CreatedResult,
      error: () => TeamDocErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "update",
      args: () => updateArgs,
      returns: () => OkResult,
      error: () => TeamDocErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "replaceContent",
      args: () => replaceContentArgs,
      returns: () => TeamDocPushResult,
      error: () => TeamDocErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "applyEdit",
      args: () => applyEditArgs,
      returns: () => TeamDocApplyEditResult,
      error: () => TeamDocErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "generateImageUploadUrl",
      args: () => docArgs,
      returns: () => UploadUrlResult,
      error: () => TeamDocErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "attachImage",
      args: () => attachImageArgs,
      returns: () => AttachedImageResult,
      error: () => TeamDocErrorUnion,
    }).middleware(RequireAccount),
  )
  // ---- Internal twins, for the HTTP server ----
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listInternal",
      args: () => ({ ...account, ...listArgs }),
      returns: () => Schema.Array(TeamDocSummaryResult),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getInternal",
      args: () => ({ ...account, ...docArgs }),
      returns: () => Schema.NullOr(TeamDocDetailResult),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "stepsSinceInternal",
      args: () => ({ ...account, ...stepsSinceArgs }),
      returns: () => TeamDocStepsSinceResult,
      error: () => TeamDocErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "pushStepsInternal",
      args: () => ({ ...account, ...pushStepsArgs }),
      returns: () => TeamDocPushResult,
      error: () => TeamDocErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "createInternal",
      // `docJson` and optional pre-generated `docId` (for KMS recordId AAD binding) live on the server twin.
      args: () => ({
        ...account,
        ...createArgs,
        docId: Schema.optional(Schema.String),
        docJson: Schema.optional(Schema.String),
      }),
      returns: () => CreatedResult,
      error: () => TeamDocErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "commitEncryptedStepsInternal",
      args: () => ({
        ...account,
        docId: Schema.String,
        expectedVersion: Schema.Number,
        newDocJson: Schema.String,
        encryptedSteps: Schema.Array(Schema.String),
        clientId: Schema.String,
        actorKind: Schema.optional(TeamDocActorKindSchema),
        actorLabel: Schema.optional(Schema.String),
        agentRunId: Schema.optional(Schema.String),
      }),
      returns: () => TeamDocPushResult,
      error: () => TeamDocErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "updateInternal",
      args: () => ({ ...account, ...updateArgs }),
      returns: () => OkResult,
      error: () => TeamDocErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "replaceContentInternal",
      args: () => ({ ...account, ...replaceContentArgs }),
      returns: () => TeamDocPushResult,
      error: () => TeamDocErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "applyEditInternal",
      args: () => ({ ...account, ...applyEditArgs }),
      returns: () => TeamDocApplyEditResult,
      error: () => TeamDocErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "generateImageUploadUrlInternal",
      args: () => ({ ...account, ...docArgs }),
      returns: () => UploadUrlResult,
      error: () => TeamDocErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "attachImageInternal",
      args: () => ({ ...account, ...attachImageArgs }),
      returns: () => AttachedImageResult,
      error: () => TeamDocErrorUnion,
    }),
  );
