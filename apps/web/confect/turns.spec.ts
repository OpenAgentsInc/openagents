import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import { Id } from "./_generated/id";
import turnsTable from "./_generated/tables/turns";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  ComputeKind,
  DurableTurnRequestSchema,
  TurnGitCheckpointSchema,
  WorkspaceCheckpointSchema,
} from "./shared/schemas";

export class TurnNotFoundError extends Schema.TaggedError<
  TurnNotFoundError,
  { readonly brand: unique symbol }
>()("TurnNotFoundError", {
  turnId: Schema.String,
}) {}

export class TurnConversationNotFoundError extends Schema.TaggedError<
  TurnConversationNotFoundError,
  { readonly brand: unique symbol }
>()("TurnConversationNotFoundError", {
  conversationId: Schema.String,
}) {}

export class InvalidComputeCostError extends Schema.TaggedError<
  InvalidComputeCostError,
  { readonly brand: unique symbol }
>()("InvalidComputeCostError", {
  compute: ComputeKind,
  costMsat: Schema.Number,
  reason: Schema.String,
}) {}

export class CheckpointPayloadTooLargeError extends Schema.TaggedError<
  CheckpointPayloadTooLargeError,
  { readonly brand: unique symbol }
>()("CheckpointPayloadTooLargeError", {
  byteLength: Schema.Number,
  maxBytes: Schema.Number,
}) {}

export const ClaimResumeReason = Schema.Literals([
  "claimed",
  "not_found",
  "not_running",
  "stop_requested",
  "local_compute",
  "max_attempts_reached",
  "cooldown_active",
]);
export type ClaimResumeReason = typeof ClaimResumeReason.Type;

export const ClaimTurnForResumeResult = Schema.Struct({
  claimed: Schema.Boolean,
  reason: ClaimResumeReason,
  attempt: Schema.Number,
  turn: Schema.NullOr(turnsTable.Doc),
});

export default GroupSpec.make()
  .addFunction(
    FunctionSpec.publicMutation({
      name: "recordStart",
      args: () => ({
        turnId: Schema.String,
        conversationId: Schema.String,
        ordinal: Schema.optional(Schema.Number),
        operation: Schema.optional(Schema.String),
        digest: Schema.optional(Schema.String),
        request: DurableTurnRequestSchema,
        model: Schema.String,
        compute: ComputeKind,
        costMsat: Schema.optional(Schema.Number),
        workspace: Schema.optional(Schema.String),
      }),
      returns: () => turnsTable.Doc,
      error: () =>
        Schema.Union([InvalidComputeCostError, TurnConversationNotFoundError]),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "get",
      args: () => ({ turnId: Schema.String }),
      returns: () => Schema.NullOr(turnsTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listByConversation",
      args: () => ({ conversationId: Schema.String }),
      returns: () => Schema.Array(turnsTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "requestStop",
      args: () => ({
        turnId: Schema.String,
        reason: Schema.optional(Schema.String),
      }),
      returns: () => turnsTable.Doc,
      error: () => TurnNotFoundError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "updateCheckpoint",
      args: () => ({
        turnId: Schema.String,
        workspace: Schema.optional(WorkspaceCheckpointSchema),
        checkpointRef: Schema.optional(Schema.String),
        gitCheckpoint: Schema.optional(TurnGitCheckpointSchema),
        checkpointStorageId: Schema.optional(Id("_storage")),
      }),
      returns: () => turnsTable.Doc,
      error: () =>
        Schema.Union([TurnNotFoundError, CheckpointPayloadTooLargeError]),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listRecoverable",
      args: () => ({
        maxAttempts: Schema.optional(Schema.Number),
        maxAgeMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(turnsTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "claimTurnForResume",
      args: () => ({
        turnId: Schema.String,
        reason: Schema.optional(Schema.String),
        maxAttempts: Schema.optional(Schema.Number),
        cooldownMs: Schema.optional(Schema.Number),
      }),
      returns: () => ClaimTurnForResumeResult,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listRecoverableInternal",
      args: () => ({
        maxAttempts: Schema.optional(Schema.Number),
        maxAgeMs: Schema.optional(Schema.Number),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(turnsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "claimTurnForResumeInternal",
      args: () => ({
        accountId: Schema.String,
        turnId: Schema.String,
        reason: Schema.optional(Schema.String),
        maxAttempts: Schema.optional(Schema.Number),
        cooldownMs: Schema.optional(Schema.Number),
      }),
      returns: () => ClaimTurnForResumeResult,
    }),
  );
