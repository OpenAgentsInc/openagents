import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  ResourceOwnerScopeSchema,
  WebhookEndpointStatusSchema,
} from "../shared/protocolPrimitives";

/**
 * Strictly server-internal outbound webhook endpoint subscriptions (`whk_`,
 * `/v1/webhook_endpoints`). `secretEnc` is AES-256-GCM encrypted and NEVER exposed publicly.
 */
export default Table.make(() =>
  Schema.Struct({
    webhookEndpointId: Schema.String,
    ownerScope: ResourceOwnerScopeSchema,
    ownerId: Schema.String,
    projectId: Schema.optional(Schema.String),
    teamId: Schema.optional(Schema.String),
    url: Schema.String,
    eventTypes: Schema.Array(Schema.String),
    secretEnc: Schema.String,
    secretDigest: Schema.String,
    keyVersion: Schema.String,
    status: WebhookEndpointStatusSchema,
    disabledReason: Schema.optional(Schema.String),
    createdByAccountId: Schema.String,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_webhookEndpointId", ["webhookEndpointId"])
  .index("by_owner_status", ["ownerScope", "ownerId", "status", "updatedMs"])
  .index("by_project", ["projectId", "updatedMs"]);
