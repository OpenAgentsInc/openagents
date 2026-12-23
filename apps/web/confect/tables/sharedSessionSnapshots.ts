import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { Id } from "../_generated/id";

export const SharedSessionVisibilitySchema = Schema.Literals(["e2ee", "public"]);

export default Table.make(() =>
  Schema.Struct({
    shareId: Schema.String,
    ownerAccountId: Schema.optional(Schema.String),
    visibility: SharedSessionVisibilitySchema,
    encryptionAlg: Schema.optional(Schema.String),
    ivBase64Url: Schema.optional(Schema.String),
    inlineCiphertext: Schema.optional(Schema.String),
    inlinePlaintext: Schema.optional(Schema.String),
    blobStorageId: Schema.optional(Id("_storage")),
    byteLength: Schema.Number,
    payloadSha256: Schema.String,
    revokeSalt: Schema.String,
    revokeTokenHash: Schema.String,
    publicTitle: Schema.optional(Schema.String),
    publicProject: Schema.optional(Schema.String),
    publicStepCount: Schema.optional(Schema.Number),
    publicTurnCount: Schema.optional(Schema.Number),
    publicModelNames: Schema.optional(Schema.Array(Schema.String)),
    createdAtMs: Schema.Number,
    expiresAtMs: Schema.optional(Schema.Number),
    revokedAtMs: Schema.optional(Schema.Number),
  }),
)
  .index("by_share_id", ["shareId"])
  .index("by_owner_created", ["ownerAccountId", "createdAtMs"])
  .index("by_expires_at", ["expiresAtMs"]);
