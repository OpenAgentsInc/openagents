import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  AgentDeviceAuthStatusSchema,
  ConversationAccessSchema,
} from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    deviceCodeHash: Schema.String,
    userCode: Schema.String,
    clientName: Schema.String,
    requestedScopes: Schema.Array(Schema.String),
    teamHint: Schema.optional(Schema.String),
    projectHint: Schema.optional(Schema.String),
    accessHint: Schema.optional(ConversationAccessSchema),
    status: AgentDeviceAuthStatusSchema,
    approvedByAccountId: Schema.optional(Schema.String),
    approvedTeamId: Schema.optional(Schema.String),
    approvedProjectId: Schema.optional(Schema.String),
    approvedDefaultAccess: Schema.optional(ConversationAccessSchema),
    approvedScopes: Schema.optional(Schema.Array(Schema.String)),
    tokenSessionId: Schema.optional(Schema.String),
    encryptedToken: Schema.optional(Schema.String),
    tokenExpiresAtMs: Schema.optional(Schema.Number),
    approvedAtMs: Schema.optional(Schema.Number),
    consumedAtMs: Schema.optional(Schema.Number),
    revokedAtMs: Schema.optional(Schema.Number),
    lastPolledAtMs: Schema.optional(Schema.Number),
    createdMs: Schema.Number,
    expiresAtMs: Schema.Number,
  }),
)
  .index("by_deviceCodeHash", ["deviceCodeHash"])
  .index("by_userCode", ["userCode"])
  .index("by_account_created", ["approvedByAccountId", "createdMs"])
  .index("by_tokenSessionId", ["tokenSessionId"])
  .index("by_expiresAt", ["expiresAtMs"]);
