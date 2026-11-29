import { Schema } from "effect"
import {
  WORKSPACE_DIFF_SOURCES,
  WORKSPACE_ERROR_CODES,
  WORKSPACE_GIT_ALL_ACTIONS,
  WORKSPACE_GIT_STACKED_ACTIONS,
  WORKSPACE_SOURCES
} from "./workspace-core.ts"

export {
  CHECKPOINT_BASELINE_TURN,
  CHECKPOINT_REF_PREFIX,
  DESKTOP_MAX_DIFF_BYTES,
  DESKTOP_MAX_FILE_BYTES,
  DESKTOP_MAX_RESPONSE_JSON_BYTES,
  DESKTOP_MAX_WRITE_BYTES,
  DESKTOP_WORKSPACE_CAPABILITY,
  DESKTOP_WORKSPACE_CHECKPOINT_CAPABILITY,
  DESKTOP_WORKSPACE_COMMAND_PREFIX,
  DESKTOP_WORKSPACE_GIT_CAPABILITY,
  DESKTOP_WORKSPACE_WRITE_CAPABILITY,
  GIT_EMPTY_TREE_HASH,
  WORKSPACE_DIFF_SOURCES,
  WORKSPACE_ERROR_CODES,
  WORKSPACE_GIT_ALL_ACTIONS,
  WORKSPACE_GIT_STACKED_ACTIONS,
  WORKSPACE_MAX_COMMITS,
  WORKSPACE_MAX_DIFF_BYTES,
  WORKSPACE_MAX_FILE_BYTES,
  WORKSPACE_MAX_REPOS,
  WORKSPACE_MAX_TREE_ENTRIES,
  WORKSPACE_MAX_UNTRACKED_FILE_BYTES,
  WORKSPACE_MAX_UNTRACKED_FILES,
  WORKSPACE_MAX_WRITE_BYTES,
  WORKSPACE_SKIP_DIRS,
  WORKSPACE_SOURCES,
  buildBaselineCheckpointRef,
  buildBinaryUntrackedPatch,
  buildCheckpointRef,
  buildCheckpointRefSafe,
  buildGitActionMenuItems,
  buildSyntheticUntrackedPatch,
  decodeBase64Url,
  encodeBase64Url,
  encodeDesktopWorkspaceCommand,
  formatDiffReviewCommentChipForPrompt,
  generateDeterministicCommitMessage,
  generateDeterministicPrDraft,
  hasGitMetadataPathSegment,
  inferLanguage,
  isGitMetadataName,
  isTestFilePath,
  isValidCheckpointSegment,
  isValidGitBranchOrRef,
  isValidGitCommitSha,
  isValidWorkspaceSessionId,
  isWorkspaceDiffSource,
  isWorkspaceErrorCode,
  isWorkspaceGitActionKind,
  parseCheckpointRef,
  parseDelimitedText,
  parseDesktopWorkspaceCommand,
  parseGitUnifiedDiff,
  prefixDiffPatch,
  requiresDefaultBranchConfirm,
  resolveGitQuickAction,
  validateWorkspaceRelativePath,
  type DesktopWorkspaceRequest,
  type DesktopWorkspaceResponse,
  type DiffReviewCommentChipCore,
  type GitActionMenuItemCore,
  type GitQuickActionCore,
  type ParsedDelimitedTable,
  type ParsedDesktopWorkspaceCommand,
  type WorkspaceCheckpointCaptureResultCore,
  type WorkspaceCheckpointRestoreResultCore,
  type WorkspaceCommitSummaryCore,
  type WorkspaceDiffFileCore,
  type WorkspaceDiffQueryOptionsCore,
  type WorkspaceDiffRepoSummaryCore,
  type WorkspaceDiffResponseCore,
  type WorkspaceDiffSource,
  type WorkspaceErrorCode,
  type WorkspaceFileResponseCore,
  type WorkspaceGenerateGitTextResultCore,
  type WorkspaceGitActionKind,
  type WorkspaceGitActionRequestCore,
  type WorkspaceGitActionResultCore,
  type WorkspaceGitBranchCore,
  type WorkspaceGitHookLineCore,
  type WorkspaceGitStackedAction,
  type WorkspaceGitStatusCore,
  type WorkspacePathValidationResult,
  type WorkspaceSource,
  type WorkspaceTreeEntryCore,
  type WorkspaceTreeResponseCore,
  type WorkspaceTurnCheckpointRepoCore,
  type WorkspaceTurnCheckpointSummaryCore,
  type WorkspaceWriteFileResultCore
} from "./workspace-core.ts"

export const WorkspaceErrorCodeSchema = Schema.Literals(WORKSPACE_ERROR_CODES)
export const WorkspaceSourceSchema = Schema.Literals(WORKSPACE_SOURCES)
export const WorkspaceDiffSourceSchema = Schema.Literals(WORKSPACE_DIFF_SOURCES)
export const WorkspaceGitStackedActionSchema = Schema.Literals(WORKSPACE_GIT_STACKED_ACTIONS)
export const WorkspaceGitActionKindSchema = Schema.Literals(WORKSPACE_GIT_ALL_ACTIONS)

export const WorkspaceTreeEntry = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  kind: Schema.Literals(["file", "dir"]),
  size: Schema.Number
})
export type WorkspaceTreeEntry = typeof WorkspaceTreeEntry.Type

export const WorkspaceTreeResponse = Schema.Struct({
  cwd: Schema.String,
  dir: Schema.String,
  entries: Schema.Array(WorkspaceTreeEntry),
  truncated: Schema.optional(Schema.Boolean),
  repos: Schema.optional(Schema.Array(Schema.String)),
  source: Schema.optional(WorkspaceSourceSchema),
  unavailableReason: Schema.optional(Schema.String)
})
export type WorkspaceTreeResponse = typeof WorkspaceTreeResponse.Type

export const WorkspaceFileResponse = Schema.Struct({
  path: Schema.String,
  content: Schema.String,
  truncated: Schema.Boolean,
  bytes: Schema.Number,
  language: Schema.String,
  source: Schema.optional(WorkspaceSourceSchema)
})
export type WorkspaceFileResponse = typeof WorkspaceFileResponse.Type

export const WorkspaceWriteFileRequest = Schema.Struct({
  sessionId: Schema.optional(Schema.String),
  path: Schema.String,
  content: Schema.String
})
export type WorkspaceWriteFileRequest = typeof WorkspaceWriteFileRequest.Type

export const WorkspaceWriteFileResponse = Schema.Struct({
  ok: Schema.Literal(true),
  path: Schema.String,
  bytes: Schema.Number,
  language: Schema.String,
  source: Schema.optional(WorkspaceSourceSchema)
})
export type WorkspaceWriteFileResponse = typeof WorkspaceWriteFileResponse.Type

export const WorkspaceDiffFile = Schema.Struct({
  path: Schema.String,
  status: Schema.Literals(["modified", "added", "deleted", "renamed", "untracked"]),
  additions: Schema.Number,
  deletions: Schema.Number,
  patch: Schema.String
})
export type WorkspaceDiffFile = typeof WorkspaceDiffFile.Type

export const WorkspaceDiffRepoSummary = Schema.Struct({
  dir: Schema.String,
  branch: Schema.String,
  clean: Schema.Boolean,
  fileCount: Schema.Number
})
export type WorkspaceDiffRepoSummary = typeof WorkspaceDiffRepoSummary.Type

export const WorkspaceCommitSummary = Schema.Struct({
  sha: Schema.String,
  shortSha: Schema.String,
  subject: Schema.String,
  authorName: Schema.String,
  authoredAtMs: Schema.Number
})
export type WorkspaceCommitSummary = typeof WorkspaceCommitSummary.Type

export const WorkspaceTurnCheckpointRepo = Schema.Struct({
  dir: Schema.String,
  ref: Schema.String,
  commitSha: Schema.String,
  headSha: Schema.String,
  branch: Schema.String,
  baselineRef: Schema.optional(Schema.String),
  fileCount: Schema.optional(Schema.Number),
  additions: Schema.optional(Schema.Number),
  deletions: Schema.optional(Schema.Number)
})
export type WorkspaceTurnCheckpointRepo = typeof WorkspaceTurnCheckpointRepo.Type

export const WorkspaceTurnCheckpointSummary = Schema.Struct({
  turnId: Schema.String,
  ordinal: Schema.Number,
  ref: Schema.String,
  baselineRef: Schema.optional(Schema.String),
  status: Schema.Literals(["ready", "missing", "stale", "error"]),
  capturedAtMs: Schema.Number,
  branch: Schema.optional(Schema.String),
  headSha: Schema.optional(Schema.String),
  fileCount: Schema.optional(Schema.Number),
  additions: Schema.optional(Schema.Number),
  deletions: Schema.optional(Schema.Number),
  promptPreview: Schema.optional(Schema.String),
  repos: Schema.optional(Schema.Array(WorkspaceTurnCheckpointRepo))
})
export type WorkspaceTurnCheckpointSummary = typeof WorkspaceTurnCheckpointSummary.Type

export const WorkspaceGitBranch = Schema.Struct({
  name: Schema.String,
  current: Schema.Boolean,
  isRemote: Schema.Boolean,
  isDefault: Schema.Boolean,
  upstream: Schema.optional(Schema.String),
  ahead: Schema.optional(Schema.Number),
  behind: Schema.optional(Schema.Number),
  worktreePath: Schema.optional(Schema.String)
})
export type WorkspaceGitBranch = typeof WorkspaceGitBranch.Type

export const WorkspaceGitStatus = Schema.Struct({
  cwd: Schema.String,
  isGitRepo: Schema.Boolean,
  branch: Schema.String,
  defaultBranch: Schema.String,
  upstream: Schema.optional(Schema.String),
  ahead: Schema.Number,
  behind: Schema.Number,
  aheadOfDefault: Schema.Number,
  clean: Schema.Boolean,
  hasWorkingTreeChanges: Schema.Boolean,
  hasPrimaryRemote: Schema.Boolean,
  isDefaultBranch: Schema.Boolean,
  isWorktree: Schema.Boolean,
  worktreePath: Schema.optional(Schema.String),
  openPrUrl: Schema.optional(Schema.String),
  openPrNumber: Schema.optional(Schema.Number),
  openPrState: Schema.optional(Schema.String),
  branches: Schema.Array(WorkspaceGitBranch),
  repos: Schema.optional(Schema.Array(WorkspaceDiffRepoSummary)),
  source: Schema.optional(WorkspaceSourceSchema)
})
export type WorkspaceGitStatus = typeof WorkspaceGitStatus.Type

export const WorkspaceGitHookLine = Schema.Struct({
  stream: Schema.Literals(["stdout", "stderr", "status"]),
  text: Schema.String,
  hookName: Schema.optional(Schema.String),
  timestampMs: Schema.Number
})
export type WorkspaceGitHookLine = typeof WorkspaceGitHookLine.Type

export const WorkspaceGitActionRequest = Schema.Struct({
  sessionId: Schema.optional(Schema.String),
  action: WorkspaceGitActionKindSchema,
  repoDir: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
  baseRef: Schema.optional(Schema.String),
  commitMessage: Schema.optional(Schema.String),
  prTitle: Schema.optional(Schema.String),
  prBody: Schema.optional(Schema.String),
  draft: Schema.optional(Schema.Boolean),
  filePaths: Schema.optional(Schema.Array(Schema.String)),
  useWorktree: Schema.optional(Schema.Boolean),
  featureBranch: Schema.optional(Schema.Boolean),
  threadId: Schema.optional(Schema.String)
})
export type WorkspaceGitActionRequest = typeof WorkspaceGitActionRequest.Type

export const WorkspaceGitActionResult = Schema.Struct({
  ok: Schema.Boolean,
  action: WorkspaceGitActionKindSchema,
  branch: Schema.optional(Schema.String),
  createdBranch: Schema.optional(Schema.Boolean),
  commitSha: Schema.optional(Schema.String),
  commitMessage: Schema.optional(Schema.String),
  pushed: Schema.optional(Schema.Boolean),
  upstream: Schema.optional(Schema.String),
  prUrl: Schema.optional(Schema.String),
  prNumber: Schema.optional(Schema.Number),
  prTitle: Schema.optional(Schema.String),
  worktreePath: Schema.optional(Schema.String),
  isWorktree: Schema.optional(Schema.Boolean),
  outputLines: Schema.Array(WorkspaceGitHookLine),
  status: Schema.optional(WorkspaceGitStatus),
  error: Schema.optional(Schema.String),
  code: Schema.optional(WorkspaceErrorCodeSchema)
})
export type WorkspaceGitActionResult = typeof WorkspaceGitActionResult.Type

export const WorkspaceGenerateGitTextResult = Schema.Struct({
  commitMessage: Schema.String,
  prTitle: Schema.String,
  prBody: Schema.String,
  fileCount: Schema.Number,
  additions: Schema.Number,
  deletions: Schema.Number
})
export type WorkspaceGenerateGitTextResult = typeof WorkspaceGenerateGitTextResult.Type

export const WorkspaceDiffResponse = Schema.Struct({
  cwd: Schema.String,
  isGitRepo: Schema.Boolean,
  branch: Schema.String,
  clean: Schema.Boolean,
  files: Schema.Array(WorkspaceDiffFile),
  rawDiff: Schema.String,
  truncated: Schema.optional(Schema.Boolean),
  repos: Schema.optional(Schema.Array(WorkspaceDiffRepoSummary)),
  source: Schema.optional(WorkspaceSourceSchema),
  unavailableReason: Schema.optional(Schema.String),
  diffSource: Schema.optional(WorkspaceDiffSourceSchema),
  baseRef: Schema.optional(Schema.String),
  availableBaseRefs: Schema.optional(Schema.Array(Schema.String)),
  commitSha: Schema.optional(Schema.String),
  commits: Schema.optional(Schema.Array(WorkspaceCommitSummary)),
  turnId: Schema.optional(Schema.String),
  turns: Schema.optional(Schema.Array(WorkspaceTurnCheckpointSummary)),
  ignoreWhitespace: Schema.optional(Schema.Boolean),
  activeRepoDir: Schema.optional(Schema.String),
  gitStatus: Schema.optional(WorkspaceGitStatus)
})
export type WorkspaceDiffResponse = typeof WorkspaceDiffResponse.Type

export const DiffReviewCommentChip = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  startLine: Schema.Number,
  endLine: Schema.Number,
  side: Schema.Literals(["old", "new"]),
  comment: Schema.String,
  codeSnippet: Schema.optional(Schema.String)
})
export type DiffReviewCommentChip = typeof DiffReviewCommentChip.Type

export const SessionRewindRequest = Schema.Struct({
  turnId: Schema.optional(Schema.String),
  targetOrdinal: Schema.optional(Schema.Number),
  restoreFiles: Schema.Boolean,
  createHandoffFork: Schema.optional(Schema.Boolean)
})
export type SessionRewindRequest = typeof SessionRewindRequest.Type

export const SessionRewindResponse = Schema.Struct({
  ok: Schema.Literal(true),
  sessionId: Schema.String,
  mode: Schema.Literals(["rewind", "handoff_fork"]),
  targetOrdinal: Schema.Number,
  targetTurnId: Schema.NullOr(Schema.String),
  restoredFiles: Schema.Boolean,
  restoredPrompt: Schema.optional(Schema.String),
  checkpointRef: Schema.optional(Schema.String),
  rolledBackTurnIds: Schema.Array(Schema.String),
  prunedRefs: Schema.optional(Schema.Array(Schema.String)),
  forkedSessionId: Schema.optional(Schema.String),
  harness: Schema.optional(Schema.String),
  supportsPortableHandoffFork: Schema.optional(Schema.Boolean)
})
export type SessionRewindResponse = typeof SessionRewindResponse.Type
