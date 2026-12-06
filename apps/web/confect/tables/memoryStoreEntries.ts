import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { ResourceOwnerScopeSchema } from "../shared/protocolPrimitives";

/**
 * Path-addressed text documents (`mem_`, `/v1/memory_stores/{id}/memories`)
 * mounted into Cloud/Self-Hosted Managed Sessions at `/mnt/memory/<store-name>/`.
 */
export default Table.make(() =>
  Schema.Struct({
    memoryId: Schema.String,
    memoryStoreId: Schema.String,
    ownerScope: ResourceOwnerScopeSchema,
    ownerId: Schema.String,
    path: Schema.String,
    content: Schema.String,
    contentSha256: Schema.String,
    sizeBytes: Schema.Number,
    currentVersionId: Schema.String,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_memoryId", ["memoryId"])
  .index("by_store_path", ["memoryStoreId", "path"])
  .index("by_store_updated", ["memoryStoreId", "updatedMs"]);
