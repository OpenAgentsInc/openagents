import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  PublicLinkSchema,
  TeamPlanSchema,
  TeamSettingsSchema,
  TeamStatusSchema,
  TeamVisibilitySchema,
} from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    teamId: Schema.String,
    name: Schema.String,
    slug: Schema.String,
    description: Schema.optional(Schema.String),
    publicDescription: Schema.optional(Schema.String),
    publicLinks: Schema.optional(Schema.Array(PublicLinkSchema)),
    logoUrl: Schema.optional(Schema.String),
    plan: TeamPlanSchema,
    status: TeamStatusSchema,
    visibility: Schema.optional(TeamVisibilitySchema),
    ownerAccountId: Schema.String,
    workosOrgId: Schema.optional(Schema.String),
    settings: Schema.optional(TeamSettingsSchema),
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_teamId", ["teamId"])
  .index("by_slug", ["slug"])
  .index("by_visibility_slug", ["visibility", "slug"])
  .index("by_owner", ["ownerAccountId", "updatedMs"]);
