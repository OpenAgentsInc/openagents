import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    docId: Schema.String,
    version: Schema.Number,
    stepJson: Schema.String,
    clientId: Schema.String,
    accountId: Schema.String,
    actorKind: Schema.optional(Schema.Literals(["human", "agent"])),
    actorLabel: Schema.optional(Schema.String),
    agentRunId: Schema.optional(Schema.String),
    createdMs: Schema.Number,
  }),
).index("by_doc_version", ["docId", "version"]);
