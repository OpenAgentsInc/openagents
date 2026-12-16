/**
 * Layer 3 — Thin Psionic Code adapter over the canonical `@openagentsinc/agent` workspace tools.
 *
 * Zero duplicate file/search/shell tool implementations: re-exports the canonical OpenAgents
 * Desktop tool suite (`read`, `list`, `glob`, `grep`, `env_info`, `write`, `edit`, `bash`)
 * ordered through Layer 1 `assembleToolPool()`.
 */
import {
  createWorkspaceTools,
  isReadOnlyShellCommand,
  resolveWorkspacePath,
  toWireToolDefinitions,
  validateToolParameters,
  type CreateWorkspaceToolsOptions,
  type ToolWireDefinition,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolJsonProperty,
  type WorkspaceToolJsonSchemaType,
  type WorkspaceToolOrigin,
  type WorkspaceToolOutput,
  type WorkspaceToolParameters,
  type WorkspaceToolValidationResult
} from "@openagentsinc/agent/tools/workspaceTools.ts"
import { assembleToolPool } from "../contracts/tool.ts"

export {
  isReadOnlyShellCommand,
  resolveWorkspacePath,
  toWireToolDefinitions,
  validateToolParameters,
  type CreateWorkspaceToolsOptions,
  type ToolWireDefinition,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolJsonProperty,
  type WorkspaceToolJsonSchemaType,
  type WorkspaceToolOrigin,
  type WorkspaceToolOutput,
  type WorkspaceToolParameters,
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
