/**
 * Phase DC-1 Declaude Initiative — Pure Effect `Schema` contracts for
 * `psi declaude audit` and `psi declaude migrate`.
 *
 * Compatible with both `--local` (zero cloud bytes) and Cloud builds.
 */
import * as Schema from "effect/Schema"

import {
  DECLAUDE_AUDIT_SCHEMA_ID,
  DECLAUDE_CONFIG_SCHEMA_ID,
  DECLAUDE_MIGRATE_SCHEMA_ID
} from "@openagentsinc/shared/psionic-code-wire.ts"
export { DECLAUDE_AUDIT_SCHEMA_ID, DECLAUDE_CONFIG_SCHEMA_ID, DECLAUDE_MIGRATE_SCHEMA_ID }


export const DeclaudeStatus = Schema.Literals([
  "ready-native",
  "auto-migratable",
  "manual-review"
])
export type DeclaudeStatus = typeof DeclaudeStatus.Type

export const DeclaudeCategory = Schema.Literals([
  "instructions",
  "agents",
  "rules",
  "commands",
  "settings",
  "mcp",
  "skills"
])
export type DeclaudeCategory = typeof DeclaudeCategory.Type

export const DeclaudeAuditItemSchema = Schema.Struct({
  path: Schema.String,
  category: DeclaudeCategory,
  status: DeclaudeStatus,
  summary: Schema.String,
  detail: Schema.String,
  action: Schema.String,
  flags: Schema.Array(Schema.String)
})
export type DeclaudeAuditItem = typeof DeclaudeAuditItemSchema.Type

export const DeclaudeAuditSummarySchema = Schema.Struct({
  totalItems: Schema.Number,
  readyNative: Schema.Number,
  autoMigratable: Schema.Number,
  manualReview: Schema.Number,
  readinessScore: Schema.Number,
  nextCommand: Schema.String
})
export type DeclaudeAuditSummary = typeof DeclaudeAuditSummarySchema.Type

export const DeclaudeMcpServerSummarySchema = Schema.Struct({
  name: Schema.String,
  sourcePath: Schema.String,
  transport: Schema.Literals(["stdio", "http", "sse", "unknown"]),
  command: Schema.optionalKey(Schema.String),
  args: Schema.optionalKey(Schema.Array(Schema.String)),
  url: Schema.optionalKey(Schema.String),
  envRefs: Schema.Array(Schema.String),
  envRequired: Schema.Array(Schema.String),
  disabled: Schema.Boolean
})
export type DeclaudeMcpServerSummary = typeof DeclaudeMcpServerSummarySchema.Type

export const DeclaudeAuditReportSchema = Schema.Struct({
  schema: Schema.Literal(DECLAUDE_AUDIT_SCHEMA_ID),
  targetDir: Schema.String,
  items: Schema.Array(DeclaudeAuditItemSchema),
  mcpServers: Schema.Array(DeclaudeMcpServerSummarySchema),
  summary: DeclaudeAuditSummarySchema,
  warnings: Schema.Array(Schema.String)
})
export type DeclaudeAuditReport = typeof DeclaudeAuditReportSchema.Type

export const DeclaudeMigrateActionKind = Schema.Literals([
  "create",
  "update",
  "skip"
])
export type DeclaudeMigrateActionKind = typeof DeclaudeMigrateActionKind.Type

export const DeclaudeMigrateActionSchema = Schema.Struct({
  kind: DeclaudeMigrateActionKind,
  relativePath: Schema.String,
  summary: Schema.String,
  reason: Schema.String,
  changed: Schema.Boolean
})
export type DeclaudeMigrateAction = typeof DeclaudeMigrateActionSchema.Type

export const DeclaudeMigrateReportSchema = Schema.Struct({
  schema: Schema.Literal(DECLAUDE_MIGRATE_SCHEMA_ID),
  targetDir: Schema.String,
  dryRun: Schema.Boolean,
  applied: Schema.Boolean,
  force: Schema.Boolean,
  actions: Schema.Array(DeclaudeMigrateActionSchema),
  auditSummary: DeclaudeAuditSummarySchema,
  warnings: Schema.Array(Schema.String)
})
export type DeclaudeMigrateReport = typeof DeclaudeMigrateReportSchema.Type

export class DeclaudeTargetError extends Schema.TaggedError<DeclaudeTargetError>()(
  "DeclaudeTargetError",
  {
    targetDir: Schema.String,
    reason: Schema.String
  }
) {}
