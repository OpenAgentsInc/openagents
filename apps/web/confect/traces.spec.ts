import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import { Id } from "./_generated/id";
import atifTracesTable from "./_generated/tables/atifTraces";
import atifTraceUploadsTable from "./_generated/tables/atifTraceUploads";
import RequireAccount from "./middleware/RequireAccount.spec";
import { ConversationAccessSchema } from "./shared/schemas";
import { AtifTraceSourceSchema, AtifTraceStateSchema } from "./shared/traces";

export class TraceNotFoundError extends Schema.TaggedError<
  TraceNotFoundError,
  { readonly brand: unique symbol }
>()("TraceNotFoundError", {
  traceId: Schema.String,
}) {}

export class TraceUploadNotFoundError extends Schema.TaggedError<
  TraceUploadNotFoundError,
  { readonly brand: unique symbol }
>()("TraceUploadNotFoundError", {
  uploadId: Schema.String,
}) {}

export class InvalidTraceInputError extends Schema.TaggedError<
  InvalidTraceInputError,
  { readonly brand: unique symbol }
>()("InvalidTraceInputError", {
  code: Schema.String,
  reason: Schema.String,
}) {}

export const TraceErrorUnion = Schema.Union([
  TraceNotFoundError,
  TraceUploadNotFoundError,
  InvalidTraceInputError,
]);

const upsertTraceArgs = {
  traceId: Schema.String,
  teamId: Schema.optional(Schema.String),
  access: Schema.optional(ConversationAccessSchema),
  memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
  schemaVersion: Schema.String,
  trajectoryId: Schema.String,
  externalSessionId: Schema.String,
  sourceHarness: AtifTraceSourceSchema,
  title: Schema.String,
  project: Schema.String,
  cwd: Schema.optional(Schema.String),
  gitBranch: Schema.optional(Schema.String),
  agentName: Schema.String,
  modelNames: Schema.Array(Schema.String),
  toolNames: Schema.Array(Schema.String),
  tags: Schema.Array(Schema.String),
  state: AtifTraceStateSchema,
  stepCount: Schema.Number,
  turnCount: Schema.Number,
  toolCallCount: Schema.Number,
  failedToolCallCount: Schema.Number,
  promptTokens: Schema.Number,
  completionTokens: Schema.Number,
  cachedTokens: Schema.Number,
  costUsdMicros: Schema.Number,
  byteLength: Schema.Number,
  artifactSha256: Schema.String,
  stepsDigest: Schema.String,
  startedAt: Schema.optional(Schema.String),
  endedAt: Schema.optional(Schema.String),
  searchText: Schema.String,
  rawAtif: Schema.optional(Schema.String),
  blobStorageId: Schema.optional(Id("_storage")),
  nowMs: Schema.optional(Schema.Number),
};

export const UpsertTraceResultSchema = Schema.Struct({
  created: Schema.Boolean,
  doc: atifTracesTable.Doc,
});

export const DigestMatchSchema = Schema.Struct({
  artifactSha256: Schema.String,
  traceId: Schema.String,
});

export const UploadChunkOutSchema = Schema.Struct({
  chunkIndex: Schema.Number,
  sha256: Schema.String,
  data: Schema.String,
  byteLength: Schema.Number,
});

export const CollectedUploadSchema = Schema.Struct({
  upload: atifTraceUploadsTable.Doc,
  chunks: Schema.Array(UploadChunkOutSchema),
});

export default GroupSpec.make()
  // ---- Public authenticated queries ----
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listTraces",
      args: () => ({
        sourceHarness: Schema.optional(AtifTraceSourceSchema),
        teamId: Schema.optional(Schema.String),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(atifTracesTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "getTrace",
      args: () => ({
        traceId: Schema.String,
      }),
      returns: () => Schema.NullOr(atifTracesTable.Doc),
    }).middleware(RequireAccount),
  )
  // ---- Internal server bridge for REST & MCP ----
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertTraceInternal",
      args: () => ({
        accountId: Schema.String,
        ...upsertTraceArgs,
      }),
      returns: () => UpsertTraceResultSchema,
      error: () => TraceErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "checkDigestsInternal",
      args: () => ({
        accountId: Schema.String,
        digests: Schema.Array(Schema.String),
      }),
      returns: () => Schema.Array(DigestMatchSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listTracesInternal",
      args: () => ({
        accountId: Schema.String,
        teamId: Schema.optional(Schema.String),
        sourceHarness: Schema.optional(AtifTraceSourceSchema),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(atifTracesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getTraceInternal",
      args: () => ({
        accountId: Schema.String,
        traceId: Schema.String,
      }),
      returns: () => Schema.NullOr(atifTracesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "deleteTraceInternal",
      args: () => ({
        accountId: Schema.String,
        traceId: Schema.String,
      }),
      returns: () => Schema.Struct({ deleted: Schema.Boolean }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "generateTraceUploadUrlInternal",
      args: () => ({
        accountId: Schema.String,
      }),
      returns: () => Schema.String,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getTraceBlobUrlInternal",
      args: () => ({
        accountId: Schema.String,
        storageId: Id("_storage"),
      }),
      returns: () => Schema.NullOr(Schema.String),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "startChunkUploadInternal",
      args: () => ({
        accountId: Schema.String,
        uploadId: Schema.String,
        teamId: Schema.optional(Schema.String),
        access: Schema.optional(ConversationAccessSchema),
        memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
        sourceHarness: Schema.optional(AtifTraceSourceSchema),
        externalSessionId: Schema.optional(Schema.String),
        project: Schema.optional(Schema.String),
        title: Schema.optional(Schema.String),
        tags: Schema.Array(Schema.String),
        totalChunks: Schema.Number,
        totalBytes: Schema.Number,
        expectedSha256: Schema.String,
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => atifTraceUploadsTable.Doc,
      error: () => TraceErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "putUploadChunkInternal",
      args: () => ({
        accountId: Schema.String,
        uploadId: Schema.String,
        chunkIndex: Schema.Number,
        sha256: Schema.String,
        data: Schema.String,
        byteLength: Schema.Number,
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Struct({ ok: Schema.Literal(true), chunkIndex: Schema.Number }),
      error: () => TraceErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getChunkUploadInternal",
      args: () => ({
        accountId: Schema.String,
        uploadId: Schema.String,
      }),
      returns: () => Schema.NullOr(CollectedUploadSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "cleanupChunkUploadInternal",
      args: () => ({
        accountId: Schema.String,
        uploadId: Schema.String,
      }),
      returns: () => Schema.Null,
    }),
  );
