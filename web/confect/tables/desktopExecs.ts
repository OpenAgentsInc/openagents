import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { Id } from "../_generated/id";
import {
  DesktopExecStatusSchema,
  DesktopRefusalCodeSchema,
} from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    hostId: Schema.String,
    execId: Schema.String,
    grantId: Schema.String,
    epoch: Schema.Number,
    status: DesktopExecStatusSchema,
    command: Schema.String,
    cwd: Schema.String,
    timeoutMs: Schema.Number,
    claimedBy: Schema.optional(Schema.String),
    claimedMs: Schema.optional(Schema.Number),
    exitCode: Schema.NullOr(Schema.Number),
    signal: Schema.NullOr(Schema.String),
    stdout: Schema.String,
    stdoutStorageId: Schema.optional(Id("_storage")),
    stderr: Schema.String,
    truncated: Schema.Boolean,
    durationMs: Schema.optional(Schema.Number),
    refusalCode: Schema.optional(DesktopRefusalCodeSchema),
    error: Schema.optional(Schema.String),
    createdMs: Schema.Number,
    completedMs: Schema.optional(Schema.Number),
  }),
)
  .index("by_host_status", ["accountId", "hostId", "status", "createdMs"])
  .index("by_execId", ["execId"]);
