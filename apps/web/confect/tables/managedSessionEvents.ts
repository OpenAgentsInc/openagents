import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { EvaluatedPermissionSchema } from "../shared/protocolPrimitives";

/**
 * Ordered Managed Session & Thread event log (`sevt_`, `/v1/sessions/{id}/events` &
 * `openagents.agent.managed.v1.SessionEvent`).
 */
export default Table.make(() =>
  Schema.Struct({
    eventId: Schema.String,
    sessionId: Schema.String,
    threadId: Schema.String,
    seq: Schema.Number,
    eventType: Schema.String,
    payloadJson: Schema.String,
    evaluatedPermission: Schema.optional(EvaluatedPermissionSchema),
    evaluationReasonCode: Schema.optional(Schema.String),
    interactionId: Schema.optional(Schema.String),
    isSettleEvent: Schema.Boolean,
    processedAtMs: Schema.Number,
  }),
)
  .index("by_eventId", ["eventId"])
  .index("by_session_seq", ["sessionId", "seq"])
  .index("by_thread_seq", ["threadId", "seq"])
  .index("by_session_type", ["sessionId", "eventType", "seq"]);
