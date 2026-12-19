/**
 * Layer 3 — Thin Psionic Code adapter over the canonical `@openagentsinc/agent` workspace tools.
 *
 * Zero duplicate file/search/shell tool implementations: re-exports the canonical OpenAgents
 * Desktop tool suite (`read`, `list`, `glob`, `grep`, `env_info`, `write`, `edit`, `bash`)
 * ordered through Layer 1 `assembleToolPool()`.
 */
import {
  FileStateCache,
  type FileStateCacheOptions,
  type FileStateEntry
} from "@openagentsinc/agent/tools/fileStateCache.ts"
import {
  makeKeyedMutex,
  makeUnsafeKeyedMutex,
  type KeyedMutex
} from "@openagentsinc/agent/tools/keyedMutex.ts"
import {
  DEFAULT_TOOL_NAME_ALIASES,
  DEFAULT_TOOL_REPAIR_MAX_DEPTH,
  formatToolRepairNote,
  isRepairableWorkspaceTool,
  repairRawToolArgs,
  repairToolInput,
  repairToolInputEffect,
  resolveToolNameAlias,
  withToolInputRepair,
  type JsonSchemaLike,
  type RawToolArgsRepairResult,
  type RepairableWorkspaceToolShape,
  type RepairToolInputOptions,
  type ToolInputRepairResult,
  type ToolNameAliasResolution
} from "@openagentsinc/agent/tools/toolInputRepair.ts"
import {
  createWorkspaceTools,
  isReadOnlyShellCommand,
  resolveHostShellSandboxStatus,
  resolveToolPath,
  resolveWorkspacePath,
  stripAnsiAndControlNoise,
  toWireToolDefinitions,
  validateToolParameters as validateToolParametersStrict,
  type BackgroundBashLaunchResult,
  type BackgroundBashRequest,
  type CreateWorkspaceToolsOptions,
  type ForegroundBashHandle,
  type ForegroundBashPromotionTarget,
  type HostShellSandboxAuditReceipt,
  type HostShellSandboxStatus,
  type StripAnsiAndControlOptions,
  type ToolWireDefinition as BaseToolWireDefinition,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolImageAttachment,
  type WorkspaceToolJsonProperty,
  type WorkspaceToolJsonSchemaType,
  type WorkspaceToolOrigin,
  type WorkspaceToolOutput,
  type WorkspaceToolParameters,
  type WorkspaceToolSandboxOptions,
  type WorkspaceToolValidationResult
} from "@openagentsinc/agent/tools/workspaceTools.ts"
import { assembleToolPool } from "../contracts/tool.ts"

/**
 * Repair common LLM parameter encoding mistakes against `parameters` before running
 * fail-closed JSON-Schema validation.
 */
export function validateToolParameters(
  parameters: WorkspaceToolParameters,
  input: unknown
): WorkspaceToolValidationResult {
  const repaired = repairToolInput(input, parameters as unknown as JsonSchemaLike)
  return validateToolParametersStrict(parameters, repaired.value)
}

export interface ToolWireDefinition extends BaseToolWireDefinition {
  readonly kind?: "function" | "custom" | undefined
  readonly format?: Readonly<Record<string, unknown>> | undefined
  readonly strict?: boolean | undefined
}

export {
  DEFAULT_TOOL_NAME_ALIASES,
  DEFAULT_TOOL_REPAIR_MAX_DEPTH,
  FileStateCache,
  formatToolRepairNote,
  isReadOnlyShellCommand,
  isRepairableWorkspaceTool,
  makeKeyedMutex,
  makeUnsafeKeyedMutex,
  repairRawToolArgs,
  repairToolInput,
  repairToolInputEffect,
  resolveHostShellSandboxStatus,
  resolveToolNameAlias,
  resolveToolPath,
  resolveWorkspacePath,
  stripAnsiAndControlNoise,
  toWireToolDefinitions,
  validateToolParametersStrict,
  withToolInputRepair,
  type BackgroundBashLaunchResult,
  type BackgroundBashRequest,
  type BaseToolWireDefinition,
  type CreateWorkspaceToolsOptions,
  type FileStateCacheOptions,
  type FileStateEntry,
  type ForegroundBashHandle,
  type ForegroundBashPromotionTarget,
  type HostShellSandboxAuditReceipt,
  type HostShellSandboxStatus,
  type JsonSchemaLike,
  type KeyedMutex,
  type RawToolArgsRepairResult,
  type RepairableWorkspaceToolShape,
  type RepairToolInputOptions,
  type StripAnsiAndControlOptions,
  type ToolInputRepairResult,
  type ToolNameAliasResolution,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolImageAttachment,
  type WorkspaceToolJsonProperty,
  type WorkspaceToolJsonSchemaType,
  type WorkspaceToolOrigin,
  type WorkspaceToolOutput,
  type WorkspaceToolParameters,
  type WorkspaceToolSandboxOptions,
  type WorkspaceToolValidationResult
}

/**
 * Deterministic, prompt-cache-stable workspace tool pool synced with OpenAgents Desktop.
 */
export function createDefaultWorkspaceTools(
  options: CreateWorkspaceToolsOptions = {}
): ReadonlyArray<WorkspaceTool> {
  return assembleToolPool(createWorkspaceTools(options))
}
