import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  ManagedStopReasonTypeSchema,
  ManagedThreadRoleSchema,
  ManagedThreadStatusSchema,
  ManagedUsageSchema,
} from "../shared/protocolPrimitives";

/**
 * Primary and child multiagent/advisor/workflow threads inside a Managed Session
 * (`sthr_`, `/v1/sessions/{id}/threads`).
 */
export default Table.make(() =>
  Schema.Struct({
    threadId: Schema.String,
    sessionId: Schema.String,
    parentThreadId: Schema.optional(Schema.String),
    workflowRunId: Schema.optional(Schema.String),
    role: ManagedThreadRoleSchema,
    status: ManagedThreadStatusSchema,
    stopReasonType: Schema.optional(ManagedStopReasonTypeSchema),
    agentSnapshotJson: Schema.String,
    usage: ManagedUsageSchema,
    lastEventSeq: Schema.Number,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
    archivedMs: Schema.optional(Schema.Number),
  }),
)
  .index("by_threadId", ["threadId"])
  .index("by_session_created", ["sessionId", "createdMs"])
  .index("by_session_status", ["sessionId", "status", "updatedMs"])
  .index("by_parentThreadId", ["parentThreadId", "createdMs"]);
