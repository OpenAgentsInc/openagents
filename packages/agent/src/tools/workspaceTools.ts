/**
 * Canonical shared workspace tools (`read`, `list`, `glob`, `grep`, `env_info`, `write`, `edit`, `bash`)
 * for OpenAgents agents (Desktop & Psionic Code).
 *
 * Decomposed into cohesive submodules under `./workspace/`:
 * - `types.ts`: JSON-Schema parameter types, validation, output budgets, and tool builder
 * - `pathConfinement.ts`: canonical `allowedRoots` / symlink-escape workspace confinement
 * - `shellReadOnly.ts`: fail-closed read-only shell command classifier (`isReadOnlyShellCommand`)
 * - `osSandbox.ts`: Seatbelt/bwrap status, process-group runner, persistent `O_NOFOLLOW` `cwd` & login env
 * - `fileTools.ts`: `read` (UTF-8 + multimodal PNG/JPEG/GIF/WebP), `list`, `env_info`, `write`, `edit`
 * - `searchTools.ts`: `glob` (ripgrep + `.gitignore` fallback + recursive brace expansion) and `grep`
 * - `bashTool.ts`: `bash` (host OS sandbox, persistent `pwd -P` inside sandbox, `ShellOutputWatchdog`)
 */
import { bashTool } from "./workspace/bashTool.ts"
import {
  detectImageMediaType,
  editTool,
  envInfoTool,
  listTool,
  readImageDimensionsFromBuffer,
  readTool,
  writeTool,
  type ImageDimensions,
  type SupportedImageMediaType
} from "./workspace/fileTools.ts"
import {
  captureLoginShellEnvSnapshot,
  clearLoginShellEnvSnapshotCache,
  getCachedLoginShellEnvSnapshot,
  getSessionBashCwd,
  readPwdFileNoFollow,
  resetSessionBashCwd,
  resolveHostShellSandboxStatus,
  setSessionBashCwd,
  type LoginShellEnvSnapshotOptions
} from "./workspace/osSandbox.ts"
import {
  confineToAllowedRoots,
  confineToRoot,
  resolveAllowedRootsList,
  resolveToolPath,
  resolveWorkspacePath
} from "./workspace/pathConfinement.ts"
import { globTool, globToRegExp, grepTool } from "./workspace/searchTools.ts"
import { isReadOnlyShellCommand } from "./workspace/shellReadOnly.ts"
import {
  DEFAULT_BASH_TIMEOUT_MS,
  DEFAULT_GREP_HEAD_LIMIT,
  MAX_BASH_TIMEOUT_MS,
  MAX_READ_IMAGE_BYTES,
  MAX_READ_IMAGE_DIMENSION,
  toWireToolDefinitions,
  validateToolParameters,
  type AllowedRootsOption,
  type BackgroundBashLaunchResult,
  type BackgroundBashRequest,
  type CreateWorkspaceToolsOptions,
  type ForegroundBashHandle,
  type ForegroundBashPromotionTarget,
  type HostShellSandboxAuditReceipt,
  type HostShellSandboxStatus,
  type ToolWireDefinition,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolImageAttachment,
  type WorkspaceToolJsonProperty,
  type WorkspaceToolJsonSchemaType,
  type WorkspaceToolOrigin,
  type WorkspaceToolOutput,
  type WorkspaceToolParameters,
  type WorkspaceToolsOptions,
  type WorkspaceToolSandboxOptions,
  type WorkspaceToolValidationResult
} from "./workspace/types.ts"

export {
  captureLoginShellEnvSnapshot,
  clearLoginShellEnvSnapshotCache,
  confineToAllowedRoots,
  confineToRoot,
  DEFAULT_BASH_TIMEOUT_MS,
  DEFAULT_GREP_HEAD_LIMIT,
  detectImageMediaType,
  getCachedLoginShellEnvSnapshot,
  getSessionBashCwd,
  globToRegExp,
  isReadOnlyShellCommand,
  MAX_BASH_TIMEOUT_MS,
  MAX_READ_IMAGE_BYTES,
  MAX_READ_IMAGE_DIMENSION,
  readImageDimensionsFromBuffer,
  readPwdFileNoFollow,
  resetSessionBashCwd,
  resolveHostShellSandboxStatus,
  resolveToolPath,
  resolveWorkspacePath,
  setSessionBashCwd,
  toWireToolDefinitions,
  validateToolParameters,
  type AllowedRootsOption,
  type BackgroundBashLaunchResult,
  type BackgroundBashRequest,
  type CreateWorkspaceToolsOptions,
  type ForegroundBashHandle,
  type ForegroundBashPromotionTarget,
  type HostShellSandboxAuditReceipt,
  type HostShellSandboxStatus,
  type ImageDimensions,
  type LoginShellEnvSnapshotOptions,
  type SupportedImageMediaType,
  type ToolWireDefinition,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolImageAttachment,
  type WorkspaceToolJsonProperty,
  type WorkspaceToolJsonSchemaType,
  type WorkspaceToolOrigin,
  type WorkspaceToolOutput,
  type WorkspaceToolParameters,
  type WorkspaceToolsOptions,
  type WorkspaceToolSandboxOptions,
  type WorkspaceToolValidationResult
}

const READ_ONLY_TOOLS: ReadonlyArray<WorkspaceTool> = [
  envInfoTool,
  globTool,
  grepTool,
  listTool,
  readTool
]

const WRITE_AND_SHELL_TOOLS: ReadonlyArray<WorkspaceTool> = [bashTool, editTool, writeTool]

/**
 * Return the canonical, deterministically sorted OpenAgents workspace tool pool.
 */
export function createWorkspaceTools(
  options: CreateWorkspaceToolsOptions = {}
): ReadonlyArray<WorkspaceTool> {
  const baseList = options.readOnly
    ? [...READ_ONLY_TOOLS]
    : [...READ_ONLY_TOOLS, ...WRITE_AND_SHELL_TOOLS]
  const sorted = baseList.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  if (
    typeof options.confineWorkspace !== "boolean" &&
    options.allowedRoots === undefined &&
    options.sandbox === undefined &&
    typeof options.scrubEnv !== "boolean" &&
    options.envAllowlist === undefined
  ) {
    return sorted
  }
  const defaultConfine = options.confineWorkspace
  const defaultAllowedRoots = options.allowedRoots
  const defaultSandbox = options.sandbox
  const defaultScrubEnv = options.scrubEnv
  const defaultEnvAllowlist = options.envAllowlist
  return sorted.map((tool) => ({
    ...tool,
    executeRaw(rawArgs: string, ctx: WorkspaceToolContext) {
      const mergedSandbox =
        defaultSandbox !== undefined || ctx.sandbox !== undefined
          ? { ...defaultSandbox, ...ctx.sandbox }
          : undefined
      const mergedAllowedRoots: AllowedRootsOption | undefined =
        defaultAllowedRoots !== undefined && ctx.allowedRoots !== undefined
          ? () => [
              ...resolveAllowedRootsList(defaultAllowedRoots),
              ...resolveAllowedRootsList(ctx.allowedRoots)
            ]
          : (ctx.allowedRoots ?? defaultAllowedRoots)
      return tool.executeRaw(rawArgs, {
        ...ctx,
        ...(defaultConfine !== undefined
          ? { confineWorkspace: ctx.confineWorkspace ?? defaultConfine }
          : {}),
        ...(mergedAllowedRoots !== undefined ? { allowedRoots: mergedAllowedRoots } : {}),
        ...(mergedSandbox !== undefined ? { sandbox: mergedSandbox } : {}),
        ...(defaultScrubEnv !== undefined
          ? { scrubEnv: ctx.scrubEnv ?? defaultScrubEnv }
          : {}),
        ...(defaultEnvAllowlist !== undefined
          ? { envAllowlist: ctx.envAllowlist ?? defaultEnvAllowlist }
          : {})
      })
    }
  }))
}
