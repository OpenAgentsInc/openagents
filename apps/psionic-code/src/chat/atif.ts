/**
 * Layer 2 — Canonical Harbor ATIF v2.0 (`ATIF-v2.0`) trajectory exporter,
 * stream converter, lossless v1->v2 upgrader, and `/resume` importer facade.
 *
 * Decomposed into topical modules under `./atif/`:
 * - `typesAndArgs.ts` — constants, types, git branch detection, `/export` argument parser
 * - `semanticAndSecurityMetadata.ts` — semantic edges, raw wire tool args, SHA-256 security chain
 * - `documentBuilder.ts` — consolidated ATIF v2.0 + subagent trajectory + event stream builder
 * - `exportAndImport.ts` — validation, owner-only file export, v1->v2 path upgrade, `/resume` import
 */
export {
  ATIF_SCHEMA_VERSION,
  ATIF_AGENT_NAME,
  ATIF_SUBAGENT_NAME,
  ATIF_RAW_ARGS_KEY,
  ATIF_SEMANTIC_EDGES_SCHEMA,
  ATIF_EXT_OPENAGENTS_SECURITY,
  ATIF_SECURITY_EVENTS_SCHEMA,
  ATIF_SEMANTIC_EDGE_KINDS,
  resolveExportsDir,
  detectGitBranch,
  inferExportFormatFromPath,
  parseExportArgs,
  type AtifSecurityEvent,
  type AtifSemanticEdgeKind,
  type AtifSemanticEdge,
  type AtifStepSemanticMetadata,
  type AtifActionWithRawArgs,
  type ImportedAtifSession,
  type ExportFormat,
  type ParsedExportArgs,
  type AtifV2DocumentBundle,
  type AtifDocument,
  type BuildAtifDocumentOptions,
  type ExportSessionOptions,
  type ExportedSessionResult,
  type UpgradeAtifResult,
  type SubagentBuildOptions
} from "./atif/typesAndArgs.ts"

export {
  extractActionRawArguments,
  extractAtifRawArgumentsMap,
  extractAtifStepSemanticMetadata,
  extractAtifSemanticEdges,
  stampAtifHostSandboxAuditedOffEvent,
  verifyAtifSecurityEventsChain,
  extractAtifSecurityEvents
} from "./atif/semanticAndSecurityMetadata.ts"

export {
  buildSubagentTrajectoryUnit,
  buildSubagentAtifDocument,
  buildAtifDocument,
  buildAtifEventStreamJsonl
} from "./atif/documentBuilder.ts"

export {
  validateAndSerializeAtif,
  exportSession,
  exportSubagentAtif,
  upgradeAtifPathToV2,
  resolveAtifFilePath,
  importAtifFile,
  copyPathToClipboard,
  formatExportNotice
} from "./atif/exportAndImport.ts"
