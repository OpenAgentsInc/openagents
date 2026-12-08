import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  NotificationActivityPhaseSchema,
  NotificationDispatchStatusSchema,
  NotificationTriggerKindSchema,
} from "../shared/notifications";

export default Table.make(() =>
  Schema.Struct({
    dispatchId: Schema.String,
    accountId: Schema.String,
    conversationId: Schema.String,
    projectId: Schema.optional(Schema.String),
    turnId: Schema.optional(Schema.String),
    ticket: Schema.optional(Schema.Number),
    threadTitle: Schema.String,
    projectTitle: Schema.optional(Schema.String),
    triggerKind: NotificationTriggerKindSchema,
    phase: NotificationActivityPhaseSchema,
    dedupeKey: Schema.String,
    deepLink: Schema.String,
    title: Schema.String,
    body: Schema.String,
    deliveryMode: Schema.optional(Schema.Literals(["standard", "opaque_wake"])),
    eventSeq: Schema.optional(Schema.Number),
    opaquePayloadJson: Schema.optional(Schema.String),
    status: NotificationDispatchStatusSchema,
    suppressionReason: Schema.optional(Schema.String),
    coalescedCount: Schema.Number,
    workId: Schema.optional(Schema.String),
    deliveriesJson: Schema.optional(Schema.String),
    alertCount: Schema.Number,
    liveActivityCount: Schema.Number,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
    dispatchedMs: Schema.optional(Schema.Number),
  }),
)
  .index("by_dispatchId", ["dispatchId"])
  .index("by_account_conv", ["accountId", "conversationId", "updatedMs"])
  .index("by_dedupeKey", ["dedupeKey"])
  .index("by_account_status", ["accountId", "status", "updatedMs"])
  .index("by_updatedMs", ["updatedMs"]);
