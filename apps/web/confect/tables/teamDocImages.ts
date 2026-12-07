import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    imageId: Schema.String,
    docId: Schema.String,
    teamId: Schema.String,
    storageId: Schema.String,
    mimeType: Schema.String,
    byteLength: Schema.Number,
    createdByAccountId: Schema.String,
    createdMs: Schema.Number,
  }),
).index("by_doc", ["docId"]);
