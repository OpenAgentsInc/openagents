import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    uploadId: Schema.String,
    accountId: Schema.String,
    chunkIndex: Schema.Number,
    sha256: Schema.String,
    data: Schema.String,
    byteLength: Schema.Number,
    createdMs: Schema.Number,
  }),
)
  .index("by_upload", ["uploadId"])
  .index("by_account_upload_chunk", ["accountId", "uploadId", "chunkIndex"]);
