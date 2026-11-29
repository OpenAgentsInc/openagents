import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { DesktopExecOpKindSchema } from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    hostId: Schema.String,
    requestId: Schema.String,
    op: DesktopExecOpKindSchema,
    grantId: Schema.String,
    epoch: Schema.Number,
    status: Schema.Literals(["pending", "claimed", "completed"]),
    command: Schema.optional(Schema.String),
    cwd: Schema.optional(Schema.String),
    timeoutMs: Schema.optional(Schema.Number),
    handle: Schema.optional(Schema.String),
    cursor: Schema.optional(Schema.Number),
    stderrCursor: Schema.optional(Schema.Number),
    maxBytes: Schema.optional(Schema.Number),
    createdMs: Schema.Number,
    claimedMs: Schema.optional(Schema.Number),
    completedMs: Schema.optional(Schema.Number),
    resultOk: Schema.optional(Schema.Boolean),
    resultHandle: Schema.optional(Schema.String),
    resultStatus: Schema.optional(Schema.String),
    resultRunning: Schema.optional(Schema.Boolean),
    resultExitCode: Schema.optional(Schema.NullOr(Schema.Number)),
    resultStdout: Schema.optional(Schema.String),
    resultStderr: Schema.optional(Schema.String),
    resultCursor: Schema.optional(Schema.Number),
    resultStderrCursor: Schema.optional(Schema.Number),
    resultLogHead: Schema.optional(Schema.Number),
    resultStderrHead: Schema.optional(Schema.Number),
    resultHasMore: Schema.optional(Schema.Boolean),
    resultEof: Schema.optional(Schema.Boolean),
    resultReset: Schema.optional(Schema.Boolean),
    resultPid: Schema.optional(Schema.Number),
    resultStartedAtMs: Schema.optional(Schema.Number),
    resultEndedAtMs: Schema.optional(Schema.Number),
    resultDurationMs: Schema.optional(Schema.Number),
    resultRefusalCode: Schema.optional(Schema.NullOr(Schema.String)),
    resultError: Schema.optional(Schema.NullOr(Schema.String)),
  }),
)
  .index("by_requestId", ["requestId"])
  .index("by_host_status", ["accountId", "hostId", "status", "createdMs"]);
