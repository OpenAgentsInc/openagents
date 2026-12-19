/**
 * Layer 3 — Thin Psionic Code re-export over canonical `@openagentsinc/agent/tools/executeBatch.ts` (#14780).
 *
 * Zero duplicate batch tool or disallowed-tool list implementation: delegates 100% to
 * `@openagentsinc/agent/tools/executeBatch.ts` while preserving all Psionic Code exports.
 */
export {
  BATCH_DISALLOWED_TOOL_NAMES,
  clampExecuteBatchTimeoutMs,
  createBatchSessionStore,
  createExecuteBatchWorkspaceTool,
  createTaintValue,
  dryRunPreflightBatchProgram,
  EXECUTE_BATCH_DEFAULT_TIMEOUT_MS,
  EXECUTE_BATCH_DESCRIPTION,
  EXECUTE_BATCH_MAX_CHECKPOINTS,
  EXECUTE_BATCH_MAX_CONSECUTIVE_IDENTICAL_CALLS,
  EXECUTE_BATCH_MAX_SESSION_STORE_BYTES,
  EXECUTE_BATCH_MAX_TIMEOUT_MS,
  EXECUTE_BATCH_MAX_TOOL_CALLS,
  EXECUTE_BATCH_PREFLIGHT_TIMEOUT_MS,
  EXECUTE_BATCH_SEQUENTIAL_READ_WARN_THRESHOLD,
  EXECUTE_BATCH_SPILL_BUDGET,
  EXECUTE_BATCH_TOOL_NAME,
  executeBatchProgram,
  formatBatchFailureText,
  isCodeModeEnvEnabled,
  isExecuteBatchTool,
  isTaintedSymbol,
  isTaintedValue,
  preflightBatchScript,
  stripBatchTypeScriptSyntax,
  TAINT_SENTINEL,
  validateExecuteBatchCode,
  type BatchCheckpoint,
  type BatchPreflightCall,
  type BatchPreflightResult,
  type BatchPreflightValidationDecision,
  type BatchPreflightValidator,
  type BatchProgramToolSpec,
  type BatchSessionStore,
  type CreateExecuteBatchToolOptions,
  type ExecuteBatchInnerToolInvoker,
  type ExecuteBatchProgramInput,
  type ExecuteBatchProgramOutcome,
  type ExecuteBatchWorkspaceTool,
  type StripBatchTypeScriptResult
} from "@openagentsinc/agent/tools/executeBatch.ts"
