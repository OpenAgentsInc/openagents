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
import {
  inlineNonRecursiveJsonSchemaDefs,
  type InlineJsonSchemaOptions
} from "./inlineJsonSchema.ts"
import {
  makeKeyedMutex,
  makeUnsafeKeyedMutex,
  type KeyedMutex
} from "./keyedMutex.ts"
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
} from "./toolInputRepair.ts"
import { bashTool } from "./workspace/bashTool.ts"
import { execVmTool } from "./workspace/execVmTool.ts"
import {
  alignLines,
  detectImageMediaType,
  editTool,
  envInfoTool,
  fileMutationMutex,
  hasUtf8Bom,
  isUtf8,
  joinUtf8Bom,
  listTool,
  matchEditView,
  missHint,
  normalizeForMatch,
  readImageDimensionsFromBuffer,
  readTool,
  splitUtf8Bom,
  withRegionEndings,
  writeTool,
  type EditRegionMatch,
  type ImageDimensions,
  type SupportedImageMediaType
} from "./workspace/fileTools.ts"
import {
  applyHashlineEdits,
  buildRefreshedAnchorWindowForEdits,
  computeLineHash,
  CROCKFORD_BASE32_ALPHABET,
  formatHashline,
  formatHashlineSlice,
  HASHLINE_ERROR_WINDOW_RADIUS,
  HASHLINE_SEARCH_RADIUS,
  parseHashlineAnchor,
  resolveHashlineAnchor,
  stripEchoedHashlinePrefixes,
  type ApplyHashlineEditsOptions,
  type ApplyHashlineEditsResult,
  type HashlineEditInput,
  type HashlineEditOp,
  type ParsedHashlineAnchor,
  type ResolvedHashlineAnchorResult,
  type ResolveHashlineAnchorOptions
} from "./workspace/hashline.ts"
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
import {
  around,
  byteBoundary,
  globTool,
  globToRegExp,
  graphemeTailStart,
  grepTool,
  MAX_GREP_LINE_CHARS,
  previewRipgrepLineText
} from "./workspace/searchTools.ts"
import { isReadOnlyShellCommand } from "./workspace/shellReadOnly.ts"
import {
  stripAnsiAndControlNoise,
  type StripAnsiAndControlOptions
} from "./workspace/ansiClean.ts"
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
  type ToolReplaySafety,
  type ToolWireDefinition,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolImageAttachment,
  type WorkspaceToolJsonProperty,
  type WorkspaceToolJsonSchemaType,
  type WorkspaceToolModelOutput,
  type WorkspaceToolOrigin,
  type WorkspaceToolOutput,
  type WorkspaceToolParameters,
  type WorkspaceToolsOptions,
  type WorkspaceToolSandboxOptions,
  type WorkspaceToolValidationResult
} from "./workspace/types.ts"

export {
  alignLines,
  applyHashlineEdits,
  around,
  buildRefreshedAnchorWindowForEdits,
  byteBoundary,
  captureLoginShellEnvSnapshot,
  clearLoginShellEnvSnapshotCache,
  computeLineHash,
  confineToAllowedRoots,
  confineToRoot,
  CROCKFORD_BASE32_ALPHABET,
  DEFAULT_BASH_TIMEOUT_MS,
  DEFAULT_GREP_HEAD_LIMIT,
  DEFAULT_TOOL_NAME_ALIASES,
  DEFAULT_TOOL_REPAIR_MAX_DEPTH,
  detectImageMediaType,
  fileMutationMutex,
  formatHashline,
  formatHashlineSlice,
  formatToolRepairNote,
  getCachedLoginShellEnvSnapshot,
  getSessionBashCwd,
  globToRegExp,
  graphemeTailStart,
  HASHLINE_ERROR_WINDOW_RADIUS,
  HASHLINE_SEARCH_RADIUS,
  hasUtf8Bom,
  inlineNonRecursiveJsonSchemaDefs,
  isReadOnlyShellCommand,
  isRepairableWorkspaceTool,
  isUtf8,
  joinUtf8Bom,
  makeKeyedMutex,
  makeUnsafeKeyedMutex,
  matchEditView,
  MAX_BASH_TIMEOUT_MS,
  MAX_GREP_LINE_CHARS,
  MAX_READ_IMAGE_BYTES,
  MAX_READ_IMAGE_DIMENSION,
  missHint,
  normalizeForMatch,
  parseHashlineAnchor,
  previewRipgrepLineText,
  readImageDimensionsFromBuffer,
  readPwdFileNoFollow,
  repairRawToolArgs,
  repairToolInput,
  repairToolInputEffect,
  resetSessionBashCwd,
  resolveHashlineAnchor,
  resolveHostShellSandboxStatus,
  resolveToolNameAlias,
  resolveToolPath,
  resolveWorkspacePath,
  setSessionBashCwd,
  splitUtf8Bom,
  stripAnsiAndControlNoise,
  stripEchoedHashlinePrefixes,
  toWireToolDefinitions,
  validateToolParameters,
  withRegionEndings,
  withToolInputRepair,
  type AllowedRootsOption,
  type ApplyHashlineEditsOptions,
  type ApplyHashlineEditsResult,
  type BackgroundBashLaunchResult,
  type BackgroundBashRequest,
  type CreateWorkspaceToolsOptions,
  type EditRegionMatch,
  type ForegroundBashHandle,
  type ForegroundBashPromotionTarget,
  type HashlineEditInput,
  type HashlineEditOp,
  type HostShellSandboxAuditReceipt,
  type HostShellSandboxStatus,
  type ImageDimensions,
  type InlineJsonSchemaOptions,
  type JsonSchemaLike,
  type KeyedMutex,
  type LoginShellEnvSnapshotOptions,
  type ParsedHashlineAnchor,
  type RawToolArgsRepairResult,
  type RepairableWorkspaceToolShape,
  type RepairToolInputOptions,
  type ResolvedHashlineAnchorResult,
  type ResolveHashlineAnchorOptions,
  type StripAnsiAndControlOptions,
  type SupportedImageMediaType,
  type ToolInputRepairResult,
  type ToolNameAliasResolution,
  type ToolReplaySafety,
  type ToolWireDefinition,
  type WorkspaceTool,
  type WorkspaceToolContext,
  type WorkspaceToolImageAttachment,
  type WorkspaceToolJsonProperty,
  type WorkspaceToolJsonSchemaType,
  type WorkspaceToolModelOutput,
  type WorkspaceToolOrigin,
  type WorkspaceToolOutput,
  type WorkspaceToolParameters,
  type WorkspaceToolsOptions,
  type WorkspaceToolSandboxOptions,
  type WorkspaceToolValidationResult
}

const READ_ONLY_TOOLS: ReadonlyArray<WorkspaceTool> = [
  envInfoTool,
  execVmTool,
  globTool,
  grepTool,
  listTool,
  readTool
]

const WRITE_AND_SHELL_TOOLS: ReadonlyArray<WorkspaceTool> = [bashTool, editTool, writeTool]

const validateJsonSchemaShim = (
  schema: JsonSchemaLike,
  input: unknown
): WorkspaceToolValidationResult =>
  validateToolParameters(schema as unknown as WorkspaceToolParameters, input)

/**
 * Return the canonical, deterministically sorted OpenAgents workspace tool pool.
 */
export function createWorkspaceTools(
  options: CreateWorkspaceToolsOptions = {}
): ReadonlyArray<WorkspaceTool> {
  const baseList = options.readOnly
    ? [...READ_ONLY_TOOLS]
    : [...READ_ONLY_TOOLS, ...WRITE_AND_SHELL_TOOLS]
  const sorted = baseList
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((tool) => withToolInputRepair(tool, validateJsonSchemaShim))
  if (
    typeof options.confineWorkspace !== "boolean" &&
    options.allowedRoots === undefined &&
    options.sandbox === undefined &&
    typeof options.scrubEnv !== "boolean" &&
    options.envAllowlist === undefined &&
    typeof options.enableHashlines !== "boolean"
  ) {
    return sorted
  }
  const defaultConfine = options.confineWorkspace
  const defaultAllowedRoots = options.allowedRoots
  const defaultSandbox = options.sandbox
  const defaultScrubEnv = options.scrubEnv
  const defaultEnvAllowlist = options.envAllowlist
  const defaultEnableHashlines = options.enableHashlines
  return sorted.map((tool) =>
    withToolInputRepair(
      {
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
              : {}),
            ...(defaultEnableHashlines !== undefined
              ? { enableHashlines: ctx.enableHashlines ?? defaultEnableHashlines }
              : {})
          })
        }
      },
      validateJsonSchemaShim
    )
  )
}
