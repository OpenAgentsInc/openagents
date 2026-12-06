import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  ManagedSessionResourceKindSchema,
  SessionResourceAccessModeSchema,
} from "../shared/protocolPrimitives";

/**
 * Attached files, GitHub repositories, memory stores, and connector mounts on a
 * Managed Session (`sres_`, `/v1/sessions/{id}/resources`).
 */
export default Table.make(() =>
  Schema.Struct({
    resourceId: Schema.String,
    sessionId: Schema.String,
    kind: ManagedSessionResourceKindSchema,
    sourceRefId: Schema.String,
    mountPath: Schema.String,
    accessMode: SessionResourceAccessModeSchema,
    repoRef: Schema.optional(Schema.String),
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_resourceId", ["resourceId"])
  .index("by_session", ["sessionId", "createdMs"]);
