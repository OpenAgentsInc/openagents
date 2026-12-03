import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Synced file index for scoped connector mounts (e.g. Google Drive folders).
 * Stored once per mountId so a Team mount is synced once and projected across
 * all projects in that team without duplicate API calls or storage.
 */
export default Table.make(() =>
  Schema.Struct({
    syncKey: Schema.String,             // `${mountId}::${externalFileId}`
    mountId: Schema.String,
    externalFileId: Schema.String,
    parentExternalId: Schema.optional(Schema.String),
    name: Schema.String,
    relativePath: Schema.String,
    mimeType: Schema.String,
    sizeBytes: Schema.optional(Schema.Number),
    modifiedTime: Schema.optional(Schema.String),
    md5Checksum: Schema.optional(Schema.String),
    webViewLink: Schema.optional(Schema.String),
    isFolder: Schema.Boolean,
    contentPreview: Schema.optional(Schema.String),
    deleted: Schema.Boolean,
    syncedMs: Schema.Number,
  }),
)
  .index("by_syncKey", ["syncKey"])
  .index("by_mount", ["mountId", "syncedMs"])
  .index("by_mount_file", ["mountId", "externalFileId"]);
