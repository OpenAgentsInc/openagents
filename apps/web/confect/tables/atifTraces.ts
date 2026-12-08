import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { Id } from "../_generated/id";
import { ConversationAccessSchema } from "../shared/schemas";
import { AtifTraceSourceSchema, AtifTraceStateSchema } from "../shared/traces";

export default Table.make(() =>
  Schema.Struct({
    traceId: Schema.String,
    accountId: Schema.String,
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
    uploadedMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_account_trace_id", ["accountId", "traceId"])
  .index("by_account_digest", ["accountId", "artifactSha256"])
  .index("by_account_uploaded", ["accountId", "uploadedMs"])
  .index("by_account_source_uploaded", [
    "accountId",
    "sourceHarness",
    "uploadedMs",
  ])
  .index("by_account_external", [
    "accountId",
    "sourceHarness",
    "externalSessionId",
  ])
  .index("by_trace_id", ["traceId"])
  .index("by_team_uploaded", ["teamId", "uploadedMs"]);
