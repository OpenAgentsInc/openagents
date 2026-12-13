import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  DesktopHostDrainStateSchema,
  DesktopHostSwarmSummarySchema,
  DesktopHostUpdateStatusSchema,
} from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    hostId: Schema.String,
    label: Schema.String,
    hostname: Schema.String,
    platform: Schema.String,
    arch: Schema.String,
    generation: Schema.Number,
    epoch: Schema.Number,
    workspaceRoots: Schema.Array(Schema.String),
    capabilities: Schema.Array(Schema.String),
    lastSeenMs: Schema.Number,
    updatedMs: Schema.Number,
    daemonVersion: Schema.optional(Schema.String),
    workerVersion: Schema.optional(Schema.String),
    stagedVersion: Schema.optional(Schema.String),
    drainState: Schema.optional(DesktopHostDrainStateSchema),
    diskFreeGb: Schema.optional(Schema.Number),
    uptimeMs: Schema.optional(Schema.Number),
    lastCrashSummary: Schema.optional(Schema.String),
    updateStatus: Schema.optional(DesktopHostUpdateStatusSchema),
    activeRuns: Schema.optional(Schema.Number),
    maxRuns: Schema.optional(Schema.Number),
    swarmSummary: Schema.optional(DesktopHostSwarmSummarySchema),
  }),
)
  .index("by_account_hostId", ["accountId", "hostId"])
  .index("by_account_seen", ["accountId", "lastSeenMs"])
  .index("by_hostId", ["hostId"])
  .index("by_lastSeenMs", ["lastSeenMs"]);
