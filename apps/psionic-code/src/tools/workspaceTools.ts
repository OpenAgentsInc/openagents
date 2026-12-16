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
  createWorkspaceTools,
  isReadOnlyShellCommand,
  resolveHostShellSandboxStatus,
  resolveToolPath,
  resolveWorkspacePath,
  toWireToolDefinitions,
  validateToolParameters,
  type CreateWorkspaceToolsOptions,
  type HostShellSandboxAuditReceipt,
  type HostShellSandboxStatus,
  type ToolWireDefinition,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolJsonProperty,
  type WorkspaceToolJsonSchemaType,
  type WorkspaceToolOrigin,
  type WorkspaceToolOutput,
  type WorkspaceToolParameters,
  type WorkspaceToolSandboxOptions,
  type WorkspaceToolValidationResult
} from "@openagentsinc/agent/tools/workspaceTools.ts"
import { assembleToolPool } from "../contracts/tool.ts"

export {
<<<<<<< HEAD
  isReadOnlyShellCommand,
  resolveHostShellSandboxStatus,
=======
  FileStateCache,
  resolveToolPath,
>>>>>>> 6e50f86334 (feat(psionic-code): add LRU FileStateCache, read-before-edit guards, and coherent /rewind rollback)
  resolveWorkspacePath,
  toWireToolDefinitions,
  validateToolParameters,
  type CreateWorkspaceToolsOptions,
  type FileStateCacheOptions,
  type FileStateEntry,
  type HostShellSandboxAuditReceipt,
  type HostShellSandboxStatus,
  type ToolWireDefinition,
  type WorkspaceTool,
  type WorkspaceToolContext,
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
