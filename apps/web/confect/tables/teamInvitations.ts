import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  TeamInvitationStatusSchema,
  TeamRoleSchema,
} from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    inviteId: Schema.String,
    teamId: Schema.String,
    email: Schema.String,
    role: TeamRoleSchema,
    invitedByAccountId: Schema.String,
    status: TeamInvitationStatusSchema,
    createdMs: Schema.Number,
    expiresMs: Schema.Number,
    acceptedMs: Schema.optional(Schema.Number),
  }),
)
  .index("by_inviteId", ["inviteId"])
  .index("by_team_status", ["teamId", "status", "createdMs"])
  .index("by_email_status", ["email", "status", "createdMs"]);
