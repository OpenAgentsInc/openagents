/**
 * Layer 3 — Thin Psionic Code re-export over canonical `@openagentsinc/agent/tools/executeBatch.ts` (#14780).
 *
 * Zero duplicate batch tool or disallowed-tool list implementation: delegates 100% to
 * `@openagentsinc/agent/tools/executeBatch.ts` while preserving all Psionic Code exports.
 */
export {
  BATCH_DISALLOWED_TOOL_NAMES,
  clampExecuteBatchTimeoutMs,
  createExecuteBatchWorkspaceTool,
  EXECUTE_BATCH_DEFAULT_TIMEOUT_MS,
  EXECUTE_BATCH_DESCRIPTION,
  EXECUTE_BATCH_MAX_TIMEOUT_MS,
  EXECUTE_BATCH_MAX_TOOL_CALLS,
  EXECUTE_BATCH_SPILL_BUDGET,
  EXECUTE_BATCH_TOOL_NAME,
  isCodeModeEnvEnabled,
  isExecuteBatchTool,
  validateExecuteBatchCode,
  type CreateExecuteBatchToolOptions,
  type ExecuteBatchInnerToolInvoker,
  type ExecuteBatchWorkspaceTool
} from "@openagentsinc/agent/tools/executeBatch.ts"
