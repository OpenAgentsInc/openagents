import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  EffortLevelSchema,
  EncryptionTierSchema,
  ProviderCapabilitiesSchema,
  ProviderHarnessSchema,
  ThreadExecutionTargetSchema,
  ThreadRoleSchema,
  ThreadTriageStateSchema,
} from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    externalId: Schema.String,
    teamId: Schema.optional(Schema.String),
    projectId: Schema.optional(Schema.String),
    threadRole: Schema.optional(ThreadRoleSchema),
    parentCoordinatorId: Schema.optional(Schema.String),
    branchName: Schema.optional(Schema.String),
    executionTarget: Schema.optional(ThreadExecutionTargetSchema),
    desktopHostId: Schema.optional(Schema.String),
    triageState: Schema.optional(ThreadTriageStateSchema),
    triageSummary: Schema.optional(Schema.String),
    blockedQuestion: Schema.optional(Schema.String),
    progressDone: Schema.optional(Schema.Number),
    progressTotal: Schema.optional(Schema.Number),
    threadModel: Schema.optional(Schema.String),
    threadEffort: Schema.optional(EffortLevelSchema),
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(ProviderHarnessSchema),
    providerCapabilities: Schema.optional(ProviderCapabilitiesSchema),
    unread: Schema.optional(Schema.Boolean),
    lastReadAtMs: Schema.optional(Schema.Number),
    snoozedUntilMs: Schema.optional(Schema.Number),
    settledAtMs: Schema.optional(Schema.Number),
    autoSettleOptOut: Schema.optional(Schema.Boolean),
    forkedFromConversationId: Schema.optional(Schema.String),
    forkedAtTurnId: Schema.optional(Schema.String),
    archivedAtMs: Schema.optional(Schema.Number),
    parentSessionId: Schema.optional(Schema.String),
    isSideChat: Schema.optional(Schema.Boolean),
    isShared: Schema.optional(Schema.Boolean),
    title: Schema.String,
    pinned: Schema.Boolean,
    archived: Schema.Boolean,
    revision: Schema.Number,
    sourceDevice: Schema.String,
    workspace: Schema.String,
    lastEventSeq: Schema.Number,
    activeTurnId: Schema.optional(Schema.String),
    openInteractionCount: Schema.optional(Schema.Number),
    activeInteractionIds: Schema.optional(Schema.Array(Schema.String)),
    deleting: Schema.optional(Schema.Boolean),
    encryptionTier: Schema.optional(EncryptionTierSchema),
    keyEpoch: Schema.optional(Schema.Number),
    ciphertextEnvelope: Schema.optional(Schema.String),
    deviceId: Schema.optional(Schema.String),
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_account_externalId", ["accountId", "externalId"])
  .index("by_account_sidebar", ["accountId", "archived", "pinned", "updatedMs"])
  .index("by_team_sidebar", ["teamId", "archived", "pinned", "updatedMs"])
  .index("by_project", ["projectId", "updatedMs"])
  .index("by_externalId", ["externalId"]);
