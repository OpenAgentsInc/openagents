import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Immutable revision snapshots (`artv_`) for Project Library artifacts and
 * interactive `io.modelcontextprotocol/ui` (`text/html;profile=mcp-app`) surfaces
 * (`openagents.workspace.v1.DocumentReplacement`).
 */
export default Table.make(() =>
  Schema.Struct({
    revisionId: Schema.String,
    itemId: Schema.String,
    projectId: Schema.String,
    revision: Schema.Number,
    title: Schema.String,
    mimeType: Schema.String,
    content: Schema.String,
    storageId: Schema.optional(Schema.String),
    sha256: Schema.String,
    byteLength: Schema.Number,
    mcpAppMetaJson: Schema.optional(Schema.String),
    bridgeActionSummary: Schema.optional(Schema.String),
    sourceConversationId: Schema.optional(Schema.String),
    sourceTurnId: Schema.optional(Schema.String),
    sourceWorkflowRunId: Schema.optional(Schema.String),
    createdByAccountId: Schema.String,
    createdMs: Schema.Number,
  }),
)
  .index("by_revisionId", ["revisionId"])
  .index("by_item_revision", ["itemId", "revision"])
  .index("by_project_created", ["projectId", "createdMs"]);
