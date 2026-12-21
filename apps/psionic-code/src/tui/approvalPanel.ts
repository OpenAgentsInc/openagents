/**
 * Layer 7 — Queued non-blocking permission approval modal controller, rich per-tool
 * preview formatter, and OpenTUI panel renderer facade.
 *
 * Decomposed into topical modules under `./approval/`:
 * - `previewAndAnalysis.ts` — types, shell AST destructive risk detector, rule suggestion, preview formatter
 * - `queueController.ts` — `ApprovalQueueController` FIFO queue, focus arbitration, and keyboard handler
 * - `panelRenderer.ts` — `renderApprovalPanel` OpenTUI widget renderer
 */
export {
  DEFAULT_TYPING_GUARD_WINDOW_MS,
  TYPING_GUARD_HINT_TEXT,
  PERSISTENT_RULE_SCOPES,
  formatRuleScopeLabel,
  classifyApprovalToolDialog,
  detectDestructiveShellWarnings,
  analyzeBashCommandForApproval,
  suggestPatternRuleSpec,
  buildSessionPatternRule,
  buildApprovalExplainerLines,
  buildApprovalDebugLines,
  formatApprovalPreview,
  type ApprovalChoiceAction,
  type ApprovalToolDialogKind,
  type ApprovalPreviewLineKind,
  type ApprovalPreviewLine,
  type ApprovalChoiceOption,
  type DestructiveCommandWarning,
  type ApprovalSubcommandSummary,
  type BashApprovalAnalysis,
  type ApprovalPreview,
  type FormatApprovalPreviewOptions,
  type QueuedApprovalEntry,
  type ApprovalDecisionResolution,
  type ApprovalKeyInput,
  type ApprovalKeyResult,
  type ApprovalKeyOptions,
  type ApprovalQueueControllerOptions
} from "./approval/previewAndAnalysis.ts"

export { ApprovalQueueController } from "./approval/queueController.ts"

export { renderApprovalPanel } from "./approval/panelRenderer.ts"
