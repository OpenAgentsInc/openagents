import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  MetadataRecordSchema,
  ResourceOwnerScopeSchema,
} from "../shared/protocolPrimitives";

/**
 * User-scoped profiles (`usrp_`, `/v1/user_profiles`).
 */
export default Table.make(() =>
  Schema.Struct({
    profileId: Schema.String,
    ownerScope: ResourceOwnerScopeSchema,
    ownerId: Schema.String,
    externalUserId: Schema.optional(Schema.String),
    displayName: Schema.optional(Schema.String),
    traitsJson: Schema.String,
    preferencesJson: Schema.String,
    memoryStoreId: Schema.optional(Schema.String),
    metadata: Schema.optional(MetadataRecordSchema),
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_profileId", ["profileId"])
  .index("by_owner_updated", ["ownerScope", "ownerId", "updatedMs"])
  .index("by_owner_externalUser", ["ownerScope", "ownerId", "externalUserId"]);
