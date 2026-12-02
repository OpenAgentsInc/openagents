import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  DesktopHostControlActionSchema,
  DesktopHostControlStatusSchema,
  DesktopHostDrainStateSchema,
  DesktopHostUpdateStatusSchema,
} from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    hostId: Schema.String,
    commandId: Schema.String,
    actor: Schema.String,
    action: DesktopHostControlActionSchema,
    reason: Schema.String,
    manifestJson: Schema.optional(Schema.String),
    manifestIsString: Schema.optional(Schema.Boolean),
    manifestUrl: Schema.optional(Schema.String),
    maxBytes: Schema.optional(Schema.Number),
    drainTimeoutMs: Schema.optional(Schema.Number),
    status: DesktopHostControlStatusSchema,
    requestedAt: Schema.Number,
    dispatchedAt: Schema.optional(Schema.Number),
    completedAt: Schema.optional(Schema.Number),
    ok: Schema.optional(Schema.Boolean),
    outcome: Schema.optional(Schema.String),
    daemonVersion: Schema.optional(Schema.String),
    stagedVersion: Schema.optional(Schema.String),
    drainState: Schema.optional(DesktopHostDrainStateSchema),
    updateStatus: Schema.optional(DesktopHostUpdateStatusSchema),
    lastCrashSummary: Schema.optional(Schema.String),
    logs: Schema.optional(Schema.String),
    error: Schema.optional(Schema.String),
    auditTs: Schema.optional(Schema.Number),
  }),
)
  .index("by_commandId", ["commandId"])
  .index("by_host_status", ["accountId", "hostId", "status", "requestedAt"])
  .index("by_host_requestedAt", ["accountId", "hostId", "requestedAt"]);
