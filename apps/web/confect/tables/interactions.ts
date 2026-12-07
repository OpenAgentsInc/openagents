import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  InteractionChoiceSchema,
  InteractionContextLinkSchema,
  InteractionExternalBindingSchema,
  InteractionKindSchema,
  InteractionResumeModeSchema,
  InteractionStateSchema,
  InteractionTargetKindSchema,
} from "../shared/protocolPrimitives";

/**
 * Unified durable suspension & human/external resolution primitive
 * (`openagents.session.v1.Interaction` + `WorkflowQuestionView`).
 */
export default Table.make(() =>
  Schema.Struct({
    interactionId: Schema.String,
    projectId: Schema.optional(Schema.String),
    teamId: Schema.optional(Schema.String),
    accountId: Schema.String,
    recipientAccountId: Schema.optional(Schema.String),
    recipientRef: Schema.optional(Schema.String),
    targetKind: InteractionTargetKindSchema,
    targetId: Schema.String,
    targetSubId: Schema.optional(Schema.String),
    kind: InteractionKindSchema,
    state: InteractionStateSchema,
    title: Schema.String,
    prompt: Schema.String,
    choices: Schema.Array(InteractionChoiceSchema),
    allowFreeform: Schema.Boolean,
    requireReason: Schema.optional(Schema.Boolean),
    contextLinks: Schema.optional(Schema.Array(InteractionContextLinkSchema)),
    draftPayloadJson: Schema.optional(Schema.String),
    contextArtifactId: Schema.optional(Schema.String),
    resumeMode: InteractionResumeModeSchema,
    externalBindings: Schema.Array(InteractionExternalBindingSchema),
    primaryReplyTokenDigest: Schema.optional(Schema.String),
    resolutionJson: Schema.optional(Schema.String),
    resolvedByAccountId: Schema.optional(Schema.String),
    resolvedByLabel: Schema.optional(Schema.String),
    deadlineMs: Schema.optional(Schema.Number),
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
    resolvedMs: Schema.optional(Schema.Number),
  }),
)
  .index("by_interactionId", ["interactionId"])
  .index("by_project_state", ["projectId", "state", "updatedMs"])
  .index("by_account_state", ["accountId", "state", "updatedMs"])
  .index("by_recipient_state", ["recipientAccountId", "state", "updatedMs"])
  .index("by_target", ["targetKind", "targetId", "createdMs"])
  .index("by_replyTokenDigest", ["primaryReplyTokenDigest"]);
