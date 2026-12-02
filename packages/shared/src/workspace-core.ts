/**
 * Zero-dependency workspace inspection types, path security validators,
 * unified diff helpers, and Desktop Host Bridge `__oa_workspace__` wire codec.
 *
 * IMPORTANT: This module MUST NOT import `effect` or any third-party packages
 * because it is imported directly by `src/sandbox/workspace.ts` inside
 * `Dockerfile.sandbox` under `node --experimental-strip-types` (where only
 * `convex` is installed).
 */

export const WORKSPACE_ERROR_CODES = [
  "invalid_path",
  "path_forbidden",
  "symlink_escape",
  "not_found",
  "not_a_file",
  "not_a_directory",
  "binary_file",
  "file_too_large",
  "workspace_not_ready",
  "session_required",
  "session_not_found",
  "authentication_required",
  "forbidden",
  "read_only",
  "conflict",
  "rollback_unsupported",
  "shared_workspace",
  "turn_in_progress",
  "checkpoint_not_found",
  "git_error",
  "desktop_host_offline",
  "desktop_host_timeout",
  "desktop_host_upgrade_required",
  "sandbox_unavailable",
  "workspace_unattached",
  "upstream_error"
] as const

export type WorkspaceErrorCode = (typeof WORKSPACE_ERROR_CODES)[number]

const WORKSPACE_ERROR_CODE_SET: ReadonlySet<string> = new Set(WORKSPACE_ERROR_CODES)

export const isWorkspaceErrorCode = (value: unknown): value is WorkspaceErrorCode =>
  typeof value === "string" && WORKSPACE_ERROR_CODE_SET.has(value)

export const WORKSPACE_SOURCES = ["local", "cloud_sandbox", "desktop_host"] as const
export type WorkspaceSource = (typeof WORKSPACE_SOURCES)[number]

export const WORKSPACE_SKIP_DIRS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  ".vercel",
  ".vite",
  "dist",
  ".next",
  "target"
])

export const WORKSPACE_MAX_FILE_BYTES = 256 * 1024
export const WORKSPACE_MAX_WRITE_BYTES = 512 * 1024
export const WORKSPACE_MAX_TREE_ENTRIES = 200
export const WORKSPACE_MAX_DIFF_BYTES = 512 * 1024
export const WORKSPACE_MAX_UNTRACKED_FILES = 100
export const WORKSPACE_MAX_UNTRACKED_FILE_BYTES = 64 * 1024
export const WORKSPACE_MAX_REPOS = 16
export const WORKSPACE_MAX_COMMITS = 100

// Inline-safe budgets for Desktop Host Bridge relay (keeps JSON response < 256 KiB inline cap)
export const DESKTOP_MAX_FILE_BYTES = 160 * 1024
export const DESKTOP_MAX_WRITE_BYTES = 160 * 1024
export const DESKTOP_MAX_DIFF_BYTES = 192 * 1024
export const DESKTOP_MAX_RESPONSE_JSON_BYTES = 240 * 1024

export const DESKTOP_WORKSPACE_CAPABILITY = "workspace_read"
export const DESKTOP_WORKSPACE_WRITE_CAPABILITY = "workspace_write"
export const DESKTOP_WORKSPACE_GIT_CAPABILITY = "workspace_git"
export const DESKTOP_WORKSPACE_CHECKPOINT_CAPABILITY = "workspace_checkpoints"
export const DESKTOP_WORKSPACE_COMMAND_PREFIX = "__oa_workspace__ "

export const CHECKPOINT_REF_PREFIX = "refs/openagents/checkpoints/"
export const CHECKPOINT_BASELINE_TURN = "baseline"

export const WORKSPACE_DIFF_SOURCES = ["turn", "uncommitted", "branch", "commit"] as const
export type WorkspaceDiffSource = (typeof WORKSPACE_DIFF_SOURCES)[number]

export const WORKSPACE_GIT_STACKED_ACTIONS = [
  "commit",
  "push",
  "create_pr",
  "commit_push",
  "commit_push_pr"
] as const
export type WorkspaceGitStackedAction = (typeof WORKSPACE_GIT_STACKED_ACTIONS)[number]

export const WORKSPACE_GIT_ALL_ACTIONS = [
  ...WORKSPACE_GIT_STACKED_ACTIONS,
  "switch_branch",
  "create_branch",
  "toggle_worktree",
  "pull"
] as const
export type WorkspaceGitActionKind = (typeof WORKSPACE_GIT_ALL_ACTIONS)[number]

export const GIT_EMPTY_TREE_HASH = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"

export interface WorkspaceTreeEntryCore {
  readonly name: string
  readonly path: string
  readonly kind: "file" | "dir"
  readonly size: number
}

export interface WorkspaceTreeResponseCore {
  readonly cwd: string
  readonly dir: string
  readonly entries: ReadonlyArray<WorkspaceTreeEntryCore>
  readonly truncated?: boolean | undefined
  readonly repos?: ReadonlyArray<string> | undefined
  readonly source?: WorkspaceSource | undefined
  readonly unavailableReason?: string | undefined
}

export interface WorkspaceFileResponseCore {
  readonly path: string
  readonly content: string
  readonly truncated: boolean
  readonly bytes: number
  readonly language: string
  readonly source?: WorkspaceSource | undefined
}

export interface WorkspaceDiffFileCore {
  readonly path: string
  readonly status: "modified" | "added" | "deleted" | "renamed" | "untracked"
  readonly additions: number
  readonly deletions: number
  readonly patch: string
}

export interface WorkspaceDiffRepoSummaryCore {
  readonly dir: string
  readonly branch: string
  readonly clean: boolean
  readonly fileCount: number
}

export interface WorkspaceCommitSummaryCore {
  readonly sha: string
  readonly shortSha: string
  readonly subject: string
  readonly authorName: string
  readonly authoredAtMs: number
}

export interface WorkspaceTurnCheckpointRepoCore {
  readonly dir: string
  readonly ref: string
  readonly commitSha: string
  readonly headSha: string
  readonly branch: string
  readonly baselineRef?: string | undefined
  readonly fileCount?: number | undefined
  readonly additions?: number | undefined
  readonly deletions?: number | undefined
}

export interface WorkspaceTurnCheckpointSummaryCore {
  readonly turnId: string
  readonly ordinal: number
  readonly ref: string
  readonly baselineRef?: string | undefined
  readonly status: "ready" | "missing" | "stale" | "error"
  readonly capturedAtMs: number
  readonly branch?: string | undefined
  readonly headSha?: string | undefined
  readonly fileCount?: number | undefined
  readonly additions?: number | undefined
  readonly deletions?: number | undefined
  readonly promptPreview?: string | undefined
  readonly repos?: ReadonlyArray<WorkspaceTurnCheckpointRepoCore> | undefined
}

export interface WorkspaceGitBranchCore {
  readonly name: string
  readonly current: boolean
  readonly isRemote: boolean
  readonly isDefault: boolean
  readonly upstream?: string | undefined
  readonly ahead?: number | undefined
  readonly behind?: number | undefined
  readonly worktreePath?: string | undefined
}

export interface WorkspaceGitStatusCore {
  readonly cwd: string
  readonly isGitRepo: boolean
  readonly branch: string
  readonly defaultBranch: string
  readonly upstream?: string | undefined
  readonly ahead: number
  readonly behind: number
  readonly aheadOfDefault: number
  readonly clean: boolean
  readonly hasWorkingTreeChanges: boolean
  readonly hasPrimaryRemote: boolean
  readonly isDefaultBranch: boolean
  readonly isWorktree: boolean
  readonly worktreePath?: string | undefined
  readonly openPrUrl?: string | undefined
  readonly openPrNumber?: number | undefined
  readonly openPrState?: string | undefined
  readonly branches: ReadonlyArray<WorkspaceGitBranchCore>
  readonly repos?: ReadonlyArray<WorkspaceDiffRepoSummaryCore> | undefined
  readonly source?: WorkspaceSource | undefined
}

export interface WorkspaceGitHookLineCore {
  readonly stream: "stdout" | "stderr" | "status"
  readonly text: string
  readonly hookName?: string | undefined
  readonly timestampMs: number
}

export interface WorkspaceGitActionRequestCore {
  readonly action: WorkspaceGitActionKind
  readonly repoDir?: string | undefined
  readonly branch?: string | undefined
  readonly baseRef?: string | undefined
  readonly commitMessage?: string | undefined
  readonly prTitle?: string | undefined
  readonly prBody?: string | undefined
  readonly draft?: boolean | undefined
  readonly filePaths?: ReadonlyArray<string> | undefined
  readonly useWorktree?: boolean | undefined
  readonly featureBranch?: boolean | undefined
  readonly threadId?: string | undefined
}

export interface WorkspaceGitActionResultCore {
  readonly ok: boolean
  readonly action: WorkspaceGitActionKind
  readonly branch?: string | undefined
  readonly createdBranch?: boolean | undefined
  readonly commitSha?: string | undefined
  readonly commitMessage?: string | undefined
  readonly pushed?: boolean | undefined
  readonly upstream?: string | undefined
  readonly prUrl?: string | undefined
  readonly prNumber?: number | undefined
  readonly prTitle?: string | undefined
  readonly worktreePath?: string | undefined
  readonly isWorktree?: boolean | undefined
  readonly outputLines: ReadonlyArray<WorkspaceGitHookLineCore>
  readonly status?: WorkspaceGitStatusCore | undefined
  readonly error?: string | undefined
  readonly code?: WorkspaceErrorCode | undefined
}

export interface WorkspaceWriteFileResultCore {
  readonly ok: true
  readonly path: string
  readonly bytes: number
  readonly language: string
  readonly source?: WorkspaceSource | undefined
}

export interface WorkspaceGenerateGitTextResultCore {
  readonly commitMessage: string
  readonly prTitle: string
  readonly prBody: string
  readonly fileCount: number
  readonly additions: number
  readonly deletions: number
}

export interface WorkspaceCheckpointCaptureResultCore {
  readonly threadId: string
  readonly turnId: string
  readonly ref: string
  readonly baselineRef?: string | undefined
  readonly capturedAtMs: number
  readonly status: "ready" | "missing" | "error"
  readonly source: WorkspaceSource
  readonly repos: ReadonlyArray<WorkspaceTurnCheckpointRepoCore>
  readonly error?: string | undefined
}

export interface WorkspaceCheckpointRestoreResultCore {
  readonly ok: boolean
  readonly threadId: string
  readonly turnId: string
  readonly ref: string
  readonly restoredRepos: ReadonlyArray<string>
  readonly prunedRefs: ReadonlyArray<string>
  readonly source: WorkspaceSource
}

export interface WorkspaceDiffQueryOptionsCore {
  readonly source?: WorkspaceDiffSource | undefined
  readonly baseRef?: string | undefined
  readonly commitSha?: string | undefined
  readonly fromRef?: string | undefined
  readonly toRef?: string | undefined
  readonly turnId?: string | undefined
  readonly ignoreWhitespace?: boolean | undefined
  readonly repoDir?: string | undefined
}

export interface WorkspaceDiffResponseCore {
  readonly cwd: string
  readonly isGitRepo: boolean
  readonly branch: string
  readonly clean: boolean
  readonly files: ReadonlyArray<WorkspaceDiffFileCore>
  readonly rawDiff: string
  readonly truncated?: boolean | undefined
  readonly repos?: ReadonlyArray<WorkspaceDiffRepoSummaryCore> | undefined
  readonly source?: WorkspaceSource | undefined
  readonly unavailableReason?: string | undefined
  readonly diffSource?: WorkspaceDiffSource | undefined
  readonly baseRef?: string | undefined
  readonly availableBaseRefs?: ReadonlyArray<string> | undefined
  readonly commitSha?: string | undefined
  readonly commits?: ReadonlyArray<WorkspaceCommitSummaryCore> | undefined
  readonly turnId?: string | undefined
  readonly turns?: ReadonlyArray<WorkspaceTurnCheckpointSummaryCore> | undefined
  readonly ignoreWhitespace?: boolean | undefined
  readonly activeRepoDir?: string | undefined
  readonly gitStatus?: WorkspaceGitStatusCore | undefined
}

export type DesktopWorkspaceRequest =
  | {
    readonly action: "tree"
    readonly threadId: string
    readonly dir?: string | undefined
    readonly cwd?: string | undefined
  }
  | {
    readonly action: "file"
    readonly threadId: string
    readonly path: string
    readonly cwd?: string | undefined
  }
  | {
    readonly action: "write_file"
    readonly threadId: string
    readonly path: string
    readonly content: string
    readonly cwd?: string | undefined
  }
  | {
    readonly action: "diff"
    readonly threadId: string
    readonly cwd?: string | undefined
    readonly source?: WorkspaceDiffSource | undefined
    readonly baseRef?: string | undefined
    readonly commitSha?: string | undefined
    readonly fromRef?: string | undefined
    readonly toRef?: string | undefined
    readonly turnId?: string | undefined
    readonly ignoreWhitespace?: boolean | undefined
    readonly repoDir?: string | undefined
  }
  | {
    readonly action: "git_status"
    readonly threadId: string
    readonly repoDir?: string | undefined
    readonly cwd?: string | undefined
  }
  | {
    readonly action: "git_action"
    readonly threadId: string
    readonly request: WorkspaceGitActionRequestCore
    readonly cwd?: string | undefined
  }
  | {
    readonly action: "git_generate_text"
    readonly threadId: string
    readonly repoDir?: string | undefined
    readonly baseRef?: string | undefined
    readonly cwd?: string | undefined
  }
  | {
    readonly action: "checkpoint_capture"
    readonly threadId: string
    readonly turnId: string
    readonly isBaseline?: boolean | undefined
    readonly cwd?: string | undefined
  }
  | {
    readonly action: "checkpoint_list"
    readonly threadId: string
    readonly cwd?: string | undefined
  }
  | {
    readonly action: "checkpoint_restore"
    readonly threadId: string
    readonly turnId: string
    readonly ref: string
    readonly pruneRefs?: ReadonlyArray<string> | undefined
    readonly requireIsolatedWorktree?: boolean | undefined
    readonly cwd?: string | undefined
  }

export type DesktopWorkspaceResponse =
  | { readonly ok: true; readonly action: "tree"; readonly data: WorkspaceTreeResponseCore }
  | { readonly ok: true; readonly action: "file"; readonly data: WorkspaceFileResponseCore }
  | { readonly ok: true; readonly action: "write_file"; readonly data: WorkspaceWriteFileResultCore }
  | { readonly ok: true; readonly action: "diff"; readonly data: WorkspaceDiffResponseCore }
  | { readonly ok: true; readonly action: "git_status"; readonly data: WorkspaceGitStatusCore }
  | { readonly ok: true; readonly action: "git_action"; readonly data: WorkspaceGitActionResultCore }
  | { readonly ok: true; readonly action: "git_generate_text"; readonly data: WorkspaceGenerateGitTextResultCore }
  | { readonly ok: true; readonly action: "checkpoint_capture"; readonly data: WorkspaceCheckpointCaptureResultCore }
  | {
    readonly ok: true
    readonly action: "checkpoint_list"
    readonly data: { readonly checkpoints: ReadonlyArray<WorkspaceTurnCheckpointSummaryCore> }
  }
  | { readonly ok: true; readonly action: "checkpoint_restore"; readonly data: WorkspaceCheckpointRestoreResultCore }
  | {
    readonly ok: false
    readonly code: WorkspaceErrorCode
    readonly status: number
    readonly error: string
  }

const SESSION_ID_RE = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,63}$/

/**
 * Strict session ID validator rejecting ".", "..", any ".." substring,
 * slashes, NULs, and characters outside `[a-zA-Z0-9._-]`.
 */
export const isValidWorkspaceSessionId = (raw: string): boolean =>
  typeof raw === "string" && SESSION_ID_RE.test(raw) && !raw.includes("..")

/**
 * Matches `.git` metadata directory names, including Windows/NTFS variants
 * with trailing dots/spaces, stream suffixes (`:`), and 8.3 short name `GIT~1`.
 */
export const isGitMetadataName = (segment: string): boolean => {
  const name = (segment.split(":")[0] ?? "").replace(/[. ]+$/, "").toUpperCase()
  return name === ".GIT" || name === "GIT~1"
}

export const hasGitMetadataPathSegment = (posixRelPath: string): boolean => {
  if (!posixRelPath) return false
  for (const seg of posixRelPath.split("/")) {
    if (seg.length > 0 && isGitMetadataName(seg)) return true
  }
  return false
}

export type WorkspacePathValidationResult =
  | { readonly ok: true; readonly path: string }
  | {
    readonly ok: false
    readonly status: number
    readonly code: WorkspaceErrorCode
    readonly error: string
  }

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
const DRIVE_PREFIX_RE = /^[a-zA-Z]:/

const tryDecodeUriOnce = (value: string): string | null => {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

const checkRawPathViolations = (
  candidate: string
): Exclude<WorkspacePathValidationResult, { readonly ok: true }> | null => {
  if (candidate.includes("\0") || CONTROL_CHAR_RE.test(candidate)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_path",
      error: "Path contains invalid control characters"
    }
  }
  if (candidate.includes("\\")) {
    return {
      ok: false,
      status: 400,
      code: "invalid_path",
      error: "Backslashes are not permitted in workspace paths"
    }
  }
  if (
    candidate.startsWith("/") ||
    DRIVE_PREFIX_RE.test(candidate) ||
    candidate === "~" ||
    candidate.startsWith("~/")
  ) {
    return {
      ok: false,
      status: 403,
      code: "path_forbidden",
      error: "Absolute or home-relative paths are forbidden"
    }
  }
  const segments = candidate.split("/")
  for (const seg of segments) {
    if (seg === "..") {
      return {
        ok: false,
        status: 403,
        code: "path_forbidden",
        error: "Path traversal ('..') is forbidden"
      }
    }
    if (seg.length > 0 && isGitMetadataName(seg)) {
      return {
        ok: false,
        status: 403,
        code: "path_forbidden",
        error: "Access to .git metadata is forbidden"
      }
    }
  }
  return null
}

/**
 * Validates a workspace-relative POSIX path lexically before any filesystem call.
 *
 * Security invariants:
 * - Never strips leading `/` (rejects absolute paths with 403 `path_forbidden`).
 * - Rejects NUL/control characters and backslashes with 400 `invalid_path`.
 * - Rejects `..`, drive prefixes (`C:...`), `~/`, and `.git` metadata segments
 *   with 403 `path_forbidden`.
 * - Pre-checks one URI-decoded pass for encoded traversal/control payloads
 *   (e.g., `%2e%2e`, `%2f`, `%5c`, `%00`) without ever using the decoded string
 *   as the normalized filesystem path.
 */
export const validateWorkspaceRelativePath = (
  raw: string,
  opts?: { readonly allowEmpty?: boolean | undefined }
): WorkspacePathValidationResult => {
  const allowEmpty = opts?.allowEmpty === true
  if (typeof raw !== "string") {
    return { ok: false, status: 400, code: "invalid_path", error: "Path must be a string" }
  }
  if (raw.includes("\0") || CONTROL_CHAR_RE.test(raw)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_path",
      error: "Path contains invalid control characters"
    }
  }
  if (raw.includes("\\")) {
    return {
      ok: false,
      status: 400,
      code: "invalid_path",
      error: "Backslashes are not permitted in workspace paths"
    }
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    if (allowEmpty) return { ok: true, path: "" }
    return { ok: false, status: 400, code: "invalid_path", error: "File path is required" }
  }

  const directErr = checkRawPathViolations(trimmed)
  if (directErr !== null) return directErr

  if (trimmed.includes("%")) {
    const decoded = tryDecodeUriOnce(trimmed)
    if (decoded !== null && decoded !== trimmed) {
      const decodedErr = checkRawPathViolations(decoded)
      if (decodedErr !== null) return decodedErr
    }
  }

  const normalizedSegments = trimmed
    .split("/")
    .filter((seg) => seg.length > 0 && seg !== ".")

  if (normalizedSegments.length === 0) {
    if (allowEmpty) return { ok: true, path: "" }
    return { ok: false, status: 400, code: "invalid_path", error: "File path is required" }
  }

  return { ok: true, path: normalizedSegments.join("/") }
}

export const inferLanguage = (filePath: string): string => {
  const lastSlash = filePath.lastIndexOf("/")
  const base = lastSlash >= 0 ? filePath.slice(lastSlash + 1) : filePath
  const dot = base.lastIndexOf(".")
  const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : ""
  switch (ext) {
    case "ts":
    case "mts":
    case "cts":
      return "typescript"
    case "js":
    case "mjs":
    case "cjs":
      return "javascript"
    case "json":
      return "json"
    case "css":
      return "css"
    case "html":
      return "html"
    case "md":
    case "mdx":
      return "markdown"
    case "sql":
      return "sql"
    case "sh":
    case "zsh":
      return "bash"
    case "coax":
      return "coax"
    case "yml":
    case "yaml":
      return "yaml"
    case "toml":
      return "toml"
    default:
      return ext || "text"
  }
}

export const parseGitUnifiedDiff = (raw: string): ReadonlyArray<WorkspaceDiffFileCore> => {
  const files: Array<WorkspaceDiffFileCore> = []
  const chunks = raw.split(/^diff --git /m).filter((c) => c.trim().length > 0)
  for (const chunk of chunks) {
    const fullPatch = `diff --git ${chunk}`.trimEnd()
    const lines = fullPatch.split("\n")
    const header = lines[0] ?? ""
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(header)
    let filePath = m ? m[2]! : "unknown"
    let status: WorkspaceDiffFileCore["status"] = "modified"
    if (fullPatch.includes("\nnew file mode ")) status = "added"
    else if (fullPatch.includes("\ndeleted file mode ")) status = "deleted"
    else if (fullPatch.includes("\nrename from ")) status = "renamed"

    let plusPath: string | null = null
    let minusPath: string | null = null
    let renameToPath: string | null = null
    let additions = 0
    let deletions = 0
    for (const line of lines) {
      if (line.startsWith("+++ b/")) {
        plusPath = line.slice(6)
      } else if (line.startsWith("--- a/")) {
        minusPath = line.slice(6)
      } else if (line.startsWith("rename to ")) {
        renameToPath = line.slice(10)
      } else if (line.startsWith("+") && !line.startsWith("+++")) {
        additions += 1
      } else if (line.startsWith("-") && !line.startsWith("---")) {
        deletions += 1
      }
    }
    if (status === "renamed" && renameToPath) {
      filePath = renameToPath
    } else if (status === "deleted" && minusPath) {
      filePath = minusPath
    } else if (plusPath) {
      filePath = plusPath
    }
    files.push({ path: filePath, status, additions, deletions, patch: fullPatch })
  }
  return files
}

export interface GitNumstatEntry {
  readonly path: string
  readonly status: WorkspaceDiffFileCore["status"]
  readonly additions: number
  readonly deletions: number
}

/**
 * Parses `git diff --name-status -z` output into a map from destination file path
 * to normalized WorkspaceDiffFileCore status (`added | deleted | renamed | modified`).
 */
export const parseGitNameStatusZ = (
  raw: string,
  truncated = false
): Map<string, WorkspaceDiffFileCore["status"]> => {
  const out = new Map<string, WorkspaceDiffFileCore["status"]>()
  if (!raw) return out
  const tokens = raw.split("\0")
  // Always drop the trailing element after the final NUL (or partial record if truncated)
  if (tokens.length > 0) tokens.pop()
  if (truncated && tokens.length > 0) {
    // Discard any potentially partial record at the end
    tokens.pop()
  }
  let i = 0
  while (i < tokens.length) {
    const code = tokens[i] ?? ""
    i += 1
    if (!code) continue
    if (code.startsWith("R") || code.startsWith("C")) {
      const oldPath = tokens[i]
      const newPath = tokens[i + 1]
      i += 2
      if (oldPath !== undefined && newPath) {
        out.set(newPath, code.startsWith("R") ? "renamed" : "added")
      }
    } else {
      const filePath = tokens[i]
      i += 1
      if (filePath) {
        if (code === "A") out.set(filePath, "added")
        else if (code === "D") out.set(filePath, "deleted")
        else out.set(filePath, "modified")
      }
    }
  }
  return out
}

/**
 * Parses `git diff --numstat -z` output (including NUL-delimited rename triples
 * `<add>\t<del>\t\0<oldPath>\0<newPath>\0`).
 */
export const parseGitNumstatZ = (
  raw: string,
  opts?: {
    readonly truncated?: boolean | undefined
    readonly statusByPath?: ReadonlyMap<string, WorkspaceDiffFileCore["status"]> | undefined
  }
): ReadonlyArray<GitNumstatEntry> => {
  const out: Array<GitNumstatEntry> = []
  if (!raw) return out
  const tokens = raw.split("\0")
  if (tokens.length > 0) tokens.pop()
  if (opts?.truncated && tokens.length > 0) {
    tokens.pop()
  }
  let i = 0
  while (i < tokens.length) {
    const token = tokens[i] ?? ""
    i += 1
    const firstTab = token.indexOf("\t")
    if (firstTab < 0) continue
    const secondTab = token.indexOf("\t", firstTab + 1)
    if (secondTab < 0) continue
    const addRaw = token.slice(0, firstTab)
    const delRaw = token.slice(firstTab + 1, secondTab)
    const rest = token.slice(secondTab + 1)
    const additions = addRaw === "-" ? 0 : Number.parseInt(addRaw, 10) || 0
    const deletions = delRaw === "-" ? 0 : Number.parseInt(delRaw, 10) || 0
    if (rest.length > 0) {
      const status = opts?.statusByPath?.get(rest) ?? "modified"
      out.push({ path: rest, status, additions, deletions })
    } else {
      const oldPath = tokens[i]
      const newPath = tokens[i + 1]
      i += 2
      if (oldPath !== undefined && newPath) {
        const status = opts?.statusByPath?.get(newPath) ?? "renamed"
        out.push({ path: newPath, status, additions, deletions })
      }
    }
  }
  return out
}

export const buildSyntheticUntrackedPatch = (
  relPath: string,
  content: string,
  truncated = false
): { readonly additions: number; readonly patch: string } => {
  const normalized = content.replace(/\r\n/g, "\n")
  if (normalized.length === 0) {
    return {
      additions: 0,
      patch: [
        `diff --git a/${relPath} b/${relPath}`,
        "new file mode 100644",
        "--- /dev/null",
        `+++ b/${relPath}`
      ].join("\n")
    }
  }
  const hasTrailingNewline = normalized.endsWith("\n")
  const rawLines = hasTrailingNewline
    ? normalized.slice(0, -1).split("\n")
    : normalized.split("\n")
  const header = [
    `diff --git a/${relPath} b/${relPath}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${relPath}`,
    `@@ -0,0 +1,${rawLines.length} @@`
  ]
  const body = rawLines.map((line) => `+${line}`)
  if (!hasTrailingNewline && !truncated) {
    body.push("\\ No newline at end of file")
  }
  return {
    additions: rawLines.length,
    patch: [...header, ...body].join("\n")
  }
}

export const buildBinaryUntrackedPatch = (relPath: string): string =>
  [
    `diff --git a/${relPath} b/${relPath}`,
    "new file mode 100644",
    `Binary files /dev/null and b/${relPath} differ`
  ].join("\n")

export const prefixDiffPatch = (repoDir: string, patch: string): string => {
  if (!repoDir) return patch
  const prefix = `${repoDir}/`
  const lines = patch.split("\n")
  const out = lines.map((line) => {
    if (line.startsWith("diff --git a/")) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line)
      if (m) {
        return `diff --git a/${prefix}${m[1]!} b/${prefix}${m[2]!}`
      }
      return line
    }
    if (line.startsWith("--- a/")) {
      return `--- a/${prefix}${line.slice(6)}`
    }
    if (line.startsWith("+++ b/")) {
      return `+++ b/${prefix}${line.slice(6)}`
    }
    if (line.startsWith("rename from ")) {
      return `rename from ${prefix}${line.slice(12)}`
    }
    if (line.startsWith("rename to ")) {
      return `rename to ${prefix}${line.slice(10)}`
    }
    if (line.startsWith("Binary files ")) {
      const m = /^Binary files (\/dev\/null|a\/.+?) and (\/dev\/null|b\/.+?) differ$/.exec(line)
      if (m) {
        const left = m[1]!.startsWith("a/") ? `a/${prefix}${m[1]!.slice(2)}` : m[1]!
        const right = m[2]!.startsWith("b/") ? `b/${prefix}${m[2]!.slice(2)}` : m[2]!
        return `Binary files ${left} and ${right} differ`
      }
    }
    return line
  })
  return out.join("\n")
}

// ---- Shell-metacharacter-free base64url encoder/decoder (zero Node/Buffer imports) ----

const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder("utf-8", { fatal: true })

export const encodeBase64Url = (input: string): string => {
  const bytes = utf8Encoder.encode(input)
  let binary = ""
  const chunkSize = 8192
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const end = Math.min(i + chunkSize, bytes.length)
    let chunk = ""
    for (let j = i; j < end; j += 1) {
      chunk += String.fromCharCode(bytes[j]!)
    }
    binary += chunk
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

export const decodeBase64Url = (encoded: string): string | null => {
  if (!/^[A-Za-z0-9_-]*$/.test(encoded)) return null
  const pad = encoded.length % 4 === 0 ? "" : "=".repeat(4 - (encoded.length % 4))
  const std = encoded.replace(/-/g, "+").replace(/_/g, "/") + pad
  try {
    const binary = atob(std)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    return utf8Decoder.decode(bytes)
  } catch {
    return null
  }
}

/**
 * Encodes a `DesktopWorkspaceRequest` into a shell-metacharacter-free
 * `__oa_workspace__ b64:<base64url>` command string.
 */
export const encodeDesktopWorkspaceCommand = (req: DesktopWorkspaceRequest): string =>
  `${DESKTOP_WORKSPACE_COMMAND_PREFIX}b64:${encodeBase64Url(JSON.stringify(req))}`

export type ParsedDesktopWorkspaceCommand =
  | { readonly matched: false }
  | { readonly matched: true; readonly ok: true; readonly request: DesktopWorkspaceRequest }
  | { readonly matched: true; readonly ok: false; readonly error: string }

/**
 * Parses an `__oa_workspace__` command string (supporting both `b64:<base64url>`
 * wire format and plain JSON for unit tests).
 */
export const parseDesktopWorkspaceCommand = (command: string): ParsedDesktopWorkspaceCommand => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_WORKSPACE_COMMAND_PREFIX)) {
    return { matched: false }
  }
  const rest = command.slice(DESKTOP_WORKSPACE_COMMAND_PREFIX.length).trim()
  let rawJson: string
  if (rest.startsWith("b64:")) {
    const decoded = decodeBase64Url(rest.slice(4))
    if (decoded === null) {
      return { matched: true, ok: false, error: "Malformed base64url payload for __oa_workspace__ command." }
    }
    rawJson = decoded
  } else {
    rawJson = rest
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return { matched: true, ok: false, error: "Malformed JSON payload for __oa_workspace__ command." }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { matched: true, ok: false, error: "Expected JSON object payload for __oa_workspace__ command." }
  }
  const rec = parsed as Record<string, unknown>
  const action = rec["action"]
  const threadId = typeof rec["threadId"] === "string" ? rec["threadId"].trim() : ""
  const cwd = typeof rec["cwd"] === "string" && rec["cwd"].trim().length > 0 ? rec["cwd"].trim() : undefined
  if (action === "tree") {
    const dir = typeof rec["dir"] === "string" ? rec["dir"] : ""
    return {
      matched: true,
      ok: true,
      request: { action: "tree", threadId, dir, ...(cwd !== undefined ? { cwd } : {}) }
    }
  }
  if (action === "file") {
    const filePath = typeof rec["path"] === "string" ? rec["path"] : ""
    return {
      matched: true,
      ok: true,
      request: { action: "file", threadId, path: filePath, ...(cwd !== undefined ? { cwd } : {}) }
    }
  }
  if (action === "write_file") {
    const filePath = typeof rec["path"] === "string" ? rec["path"] : ""
    const content = typeof rec["content"] === "string" ? rec["content"] : ""
    return {
      matched: true,
      ok: true,
      request: {
        action: "write_file",
        threadId,
        path: filePath,
        content,
        ...(cwd !== undefined ? { cwd } : {})
      }
    }
  }
  if (action === "diff") {
    const rawSource = rec["source"]
    const source: WorkspaceDiffSource | undefined =
      rawSource === "turn" ||
      rawSource === "uncommitted" ||
      rawSource === "branch" ||
      rawSource === "commit"
        ? rawSource
        : undefined
    const baseRef = typeof rec["baseRef"] === "string" && rec["baseRef"].trim().length > 0 ? rec["baseRef"].trim() : undefined
    const commitSha = typeof rec["commitSha"] === "string" && rec["commitSha"].trim().length > 0 ? rec["commitSha"].trim() : undefined
    const fromRef = typeof rec["fromRef"] === "string" && rec["fromRef"].trim().length > 0 ? rec["fromRef"].trim() : undefined
    const toRef = typeof rec["toRef"] === "string" && rec["toRef"].trim().length > 0 ? rec["toRef"].trim() : undefined
    const turnId = typeof rec["turnId"] === "string" && rec["turnId"].trim().length > 0 ? rec["turnId"].trim() : undefined
    const ignoreWhitespace = rec["ignoreWhitespace"] === true ? true : undefined
    const repoDir = typeof rec["repoDir"] === "string" && rec["repoDir"].trim().length > 0 ? rec["repoDir"].trim() : undefined
    return {
      matched: true,
      ok: true,
      request: {
        action: "diff",
        threadId,
        ...(cwd !== undefined ? { cwd } : {}),
        ...(source !== undefined ? { source } : {}),
        ...(baseRef !== undefined ? { baseRef } : {}),
        ...(commitSha !== undefined ? { commitSha } : {}),
        ...(fromRef !== undefined ? { fromRef } : {}),
        ...(toRef !== undefined ? { toRef } : {}),
        ...(turnId !== undefined ? { turnId } : {}),
        ...(ignoreWhitespace !== undefined ? { ignoreWhitespace } : {}),
        ...(repoDir !== undefined ? { repoDir } : {})
      }
    }
  }
  if (action === "git_status") {
    const repoDir = typeof rec["repoDir"] === "string" && rec["repoDir"].trim().length > 0 ? rec["repoDir"].trim() : undefined
    return {
      matched: true,
      ok: true,
      request: {
        action: "git_status",
        threadId,
        ...(repoDir !== undefined ? { repoDir } : {}),
        ...(cwd !== undefined ? { cwd } : {})
      }
    }
  }
  if (action === "git_action") {
    const reqObj = rec["request"]
    if (typeof reqObj !== "object" || reqObj === null || Array.isArray(reqObj)) {
      return { matched: true, ok: false, error: "Missing request object for git_action." }
    }
    return {
      matched: true,
      ok: true,
      request: {
        action: "git_action",
        threadId,
        request: reqObj as WorkspaceGitActionRequestCore,
        ...(cwd !== undefined ? { cwd } : {})
      }
    }
  }
  if (action === "git_generate_text") {
    const repoDir = typeof rec["repoDir"] === "string" && rec["repoDir"].trim().length > 0 ? rec["repoDir"].trim() : undefined
    const baseRef = typeof rec["baseRef"] === "string" && rec["baseRef"].trim().length > 0 ? rec["baseRef"].trim() : undefined
    return {
      matched: true,
      ok: true,
      request: {
        action: "git_generate_text",
        threadId,
        ...(repoDir !== undefined ? { repoDir } : {}),
        ...(baseRef !== undefined ? { baseRef } : {}),
        ...(cwd !== undefined ? { cwd } : {})
      }
    }
  }
  if (action === "checkpoint_capture") {
    const turnId = typeof rec["turnId"] === "string" ? rec["turnId"].trim() : ""
    const isBaseline = rec["isBaseline"] === true ? true : undefined
    return {
      matched: true,
      ok: true,
      request: {
        action: "checkpoint_capture",
        threadId,
        turnId,
        ...(isBaseline !== undefined ? { isBaseline } : {}),
        ...(cwd !== undefined ? { cwd } : {})
      }
    }
  }
  if (action === "checkpoint_list") {
    return {
      matched: true,
      ok: true,
      request: {
        action: "checkpoint_list",
        threadId,
        ...(cwd !== undefined ? { cwd } : {})
      }
    }
  }
  if (action === "checkpoint_restore") {
    const turnId = typeof rec["turnId"] === "string" ? rec["turnId"].trim() : ""
    const ref = typeof rec["ref"] === "string" ? rec["ref"].trim() : ""
    const pruneRefs = Array.isArray(rec["pruneRefs"])
      ? rec["pruneRefs"].filter((r): r is string => typeof r === "string")
      : undefined
    const requireIsolatedWorktree =
      typeof rec["requireIsolatedWorktree"] === "boolean"
        ? rec["requireIsolatedWorktree"]
        : undefined
    return {
      matched: true,
      ok: true,
      request: {
        action: "checkpoint_restore",
        threadId,
        turnId,
        ref,
        ...(pruneRefs !== undefined ? { pruneRefs } : {}),
        ...(requireIsolatedWorktree !== undefined ? { requireIsolatedWorktree } : {}),
        ...(cwd !== undefined ? { cwd } : {})
      }
    }
  }
  return {
    matched: true,
    ok: false,
    error: `Unsupported desktop workspace action: ${String(action ?? "")}`
  }
}

// ---- Hidden-Ref Checkpoint Validators, Diff Helpers, CSV/TSV Parser & Stacked Git Logic ----

const CHECKPOINT_SEGMENT_RE = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,95}$/
const GIT_BRANCH_OR_REF_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/
const GIT_COMMIT_SHA_RE = /^[0-9a-f]{7,64}$/i

export const isValidCheckpointSegment = (raw: string): boolean => {
  if (typeof raw !== "string") return false
  if (!CHECKPOINT_SEGMENT_RE.test(raw)) return false
  if (raw.includes("..") || raw.endsWith(".") || raw.endsWith(".lock")) return false
  return true
}

export const buildCheckpointRefSafe = (threadId: string, turnId: string): string | null => {
  if (!isValidWorkspaceSessionId(threadId) || !isValidCheckpointSegment(turnId)) {
    return null
  }
  return `${CHECKPOINT_REF_PREFIX}${threadId}/${turnId}`
}

export const buildCheckpointRef = (threadId: string, turnId: string): string => {
  const ref = buildCheckpointRefSafe(threadId, turnId)
  if (ref === null) {
    throw new Error(`Invalid checkpoint ref components: threadId=${threadId}, turnId=${turnId}`)
  }
  return ref
}

export const buildBaselineCheckpointRef = (threadId: string): string =>
  buildCheckpointRef(threadId, CHECKPOINT_BASELINE_TURN)

export const parseCheckpointRef = (
  ref: string
): { readonly threadId: string; readonly turnId: string } | null => {
  if (typeof ref !== "string" || !ref.startsWith(CHECKPOINT_REF_PREFIX)) return null
  const tail = ref.slice(CHECKPOINT_REF_PREFIX.length)
  const parts = tail.split("/")
  if (parts.length !== 2) return null
  const [threadId, turnId] = parts
  if (!threadId || !turnId) return null
  if (!isValidWorkspaceSessionId(threadId) || !isValidCheckpointSegment(turnId)) return null
  return { threadId, turnId }
}

export const isValidGitBranchOrRef = (raw: string): boolean => {
  if (typeof raw !== "string" || raw !== raw.trim()) return false
  if (raw === "HEAD") return true
  if (raw.startsWith(CHECKPOINT_REF_PREFIX)) {
    return parseCheckpointRef(raw) !== null
  }
  if (!GIT_BRANCH_OR_REF_RE.test(raw)) return false
  if (raw.includes("..") || raw.includes("//") || raw.includes("@{")) return false
  if (raw.endsWith("/") || raw.endsWith(".") || raw.endsWith(".lock")) return false
  for (const part of raw.split("/")) {
    if (!part || part.startsWith(".") || part.startsWith("-") || part.endsWith(".lock")) {
      return false
    }
  }
  return true
}

export const isValidGitCommitSha = (raw: string): boolean =>
  typeof raw === "string" && GIT_COMMIT_SHA_RE.test(raw.trim())

export const isWorkspaceDiffSource = (raw: unknown): raw is WorkspaceDiffSource =>
  raw === "turn" || raw === "uncommitted" || raw === "branch" || raw === "commit"

export const isWorkspaceGitActionKind = (raw: unknown): raw is WorkspaceGitActionKind =>
  typeof raw === "string" && (WORKSPACE_GIT_ALL_ACTIONS as ReadonlyArray<string>).includes(raw)

const TEST_FILE_PATTERNS: ReadonlyArray<RegExp> = [
  /(?:^|\/)(?:__tests__|__mocks__|__fixtures__|tests|test|e2e|specs)\//i,
  /\.(?:test|spec|e2e|stories|story)\.[a-z0-9]+$/i,
  /_test\.(?:go|rs|py|rb|c|cc|cpp|ts|js)$/i,
  /(?:^|\/)test_[^/]+\.py$/i,
  /(?:^|\/)[^/]+Tests?\.(?:swift|kt|java|cs|m|mm)$/
]

export const isTestFilePath = (filePath: string): boolean => {
  const normalized = filePath.replace(/\\/g, "/")
  return TEST_FILE_PATTERNS.some((re) => re.test(normalized))
}

export interface ParsedDelimitedTable {
  readonly headers: ReadonlyArray<string>
  readonly rows: ReadonlyArray<ReadonlyArray<string>>
  readonly totalRows: number
  readonly truncated: boolean
}

/**
 * RFC-4180 aware CSV/TSV parser supporting quoted fields, escaped quotes (`""`),
 * embedded commas/tabs/newlines, and row cap to keep virtualized previews fast.
 */
export const parseDelimitedText = (
  raw: string,
  delimiter: "," | "\t" = ",",
  maxRows = 2000
): ParsedDelimitedTable => {
  const text = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
  if (text.trim().length === 0) {
    return { headers: [], rows: [], totalRows: 0, truncated: false }
  }
  const records: Array<Array<string>> = []
  let row: Array<string> = []
  let field = ""
  let inQuotes = false
  let i = 0
  let truncated = false

  while (i < text.length) {
    const ch = text[i]!
    if (inQuotes) {
      if (ch === "\"") {
        if (text[i + 1] === "\"") {
          field += "\""
          i += 2
          continue
        }
        inQuotes = false
        i += 1
        continue
      }
      field += ch
      i += 1
      continue
    }

    if (ch === "\"" && field.length === 0) {
      inQuotes = true
      i += 1
      continue
    }
    if (ch === delimiter) {
      row.push(field)
      field = ""
      i += 1
      continue
    }
    if (ch === "\n") {
      row.push(field)
      field = ""
      if (row.length > 1 || row[0] !== "") {
        records.push(row)
        if (records.length > maxRows + 1) {
          truncated = true
          break
        }
      }
      row = []
      i += 1
      continue
    }
    field += ch
    i += 1
  }

  if (!truncated && (field.length > 0 || row.length > 0)) {
    row.push(field)
    if (row.length > 1 || row[0] !== "") {
      records.push(row)
    }
  }

  if (records.length === 0) {
    return { headers: [], rows: [], totalRows: 0, truncated: false }
  }

  const headers = records[0]!
  const dataRows = records.slice(1, maxRows + 1)
  return {
    headers,
    rows: dataRows,
    totalRows: Math.max(0, records.length - 1),
    truncated
  }
}

export interface DiffReviewCommentChipCore {
  readonly id: string
  readonly path: string
  readonly startLine: number
  readonly endLine: number
  readonly side: "old" | "new"
  readonly comment: string
  readonly codeSnippet?: string | undefined
}

export const formatDiffReviewCommentChipForPrompt = (
  chip: DiffReviewCommentChipCore
): string => {
  const lineRange =
    chip.startLine === chip.endLine ? `L${chip.startLine}` : `L${chip.startLine}-L${chip.endLine}`
  const header = `[Diff Review ${chip.path}:${lineRange} (${chip.side})]`
  const snippet = chip.codeSnippet?.trim()
  if (snippet && snippet.length > 0) {
    return `${header}\n\`\`\`\n${snippet.slice(0, 600)}\n\`\`\`\nComment: ${chip.comment.trim()}`
  }
  return `${header} ${chip.comment.trim()}`
}

// ---- Stacked Git Action State Machine (adapted cleanly for monochrome @effect/ui) ----

export interface GitQuickActionCore {
  readonly label: string
  readonly disabled: boolean
  readonly kind: "run_action" | "run_pull" | "show_hint"
  readonly action?: WorkspaceGitStackedAction | undefined
  readonly hint?: string | undefined
}

export interface GitActionMenuItemCore {
  readonly id: WorkspaceGitStackedAction
  readonly label: string
  readonly disabled: boolean
  readonly disabledReason?: string | undefined
}

export const resolveGitQuickAction = (
  status: WorkspaceGitStatusCore | null,
  isBusy: boolean
): GitQuickActionCore => {
  if (isBusy) {
    return { label: "Running…", disabled: true, kind: "show_hint", hint: "Git action in progress." }
  }
  if (!status || !status.isGitRepo) {
    return { label: "Commit", disabled: true, kind: "show_hint", hint: "Not a git repository." }
  }
  const hasBranch = status.branch.trim().length > 0 && status.branch !== "HEAD"
  if (!hasBranch) {
    return {
      label: "Commit",
      disabled: true,
      kind: "show_hint",
      hint: "Detached HEAD: switch or create a branch first."
    }
  }
  const hasOpenPr = status.openPrState === "open"
  const isAhead = status.ahead > 0
  const isBehind = status.behind > 0
  const hasDefaultDelta = status.aheadOfDefault > 0

  if (status.hasWorkingTreeChanges) {
    if (isBehind || (!status.upstream && !status.hasPrimaryRemote)) {
      return { label: "Commit", disabled: false, kind: "run_action", action: "commit" }
    }
    if (hasOpenPr || status.isDefaultBranch) {
      return { label: "Commit & push", disabled: false, kind: "run_action", action: "commit_push" }
    }
    return {
      label: "Commit, push & PR",
      disabled: false,
      kind: "run_action",
      action: "commit_push_pr"
    }
  }

  if (isBehind && !isAhead) {
    return { label: "Pull", disabled: false, kind: "run_pull" }
  }
  if (isBehind && isAhead) {
    return {
      label: "Diverged",
      disabled: true,
      kind: "show_hint",
      hint: "Branch has diverged from upstream. Rebase or merge first."
    }
  }
  if (isAhead) {
    if (!status.hasPrimaryRemote && !status.upstream) {
      return {
        label: "Push",
        disabled: true,
        kind: "show_hint",
        hint: "Add an origin remote before pushing."
      }
    }
    if (hasOpenPr || status.isDefaultBranch) {
      return { label: "Push", disabled: false, kind: "run_action", action: "push" }
    }
    return { label: "Push & create PR", disabled: false, kind: "run_action", action: "create_pr" }
  }
  if (hasDefaultDelta && !status.isDefaultBranch && !hasOpenPr && status.hasPrimaryRemote) {
    return { label: "Create PR", disabled: false, kind: "run_action", action: "create_pr" }
  }
  return {
    label: "Commit",
    disabled: true,
    kind: "show_hint",
    hint: "Branch is clean and up to date."
  }
}

export const buildGitActionMenuItems = (
  status: WorkspaceGitStatusCore | null,
  isBusy: boolean
): ReadonlyArray<GitActionMenuItemCore> => {
  if (!status || !status.isGitRepo) return []
  const hasBranch = status.branch.trim().length > 0 && status.branch !== "HEAD"
  const hasChanges = status.hasWorkingTreeChanges
  const isBehind = status.behind > 0
  const canRemote = status.hasPrimaryRemote || Boolean(status.upstream)
  const canCommit = !isBusy && hasChanges
  const canPush = !isBusy && hasBranch && !isBehind && status.ahead > 0 && canRemote
  const canCommitPush = !isBusy && hasChanges && hasBranch && !isBehind && canRemote
  const canCreatePr =
    !isBusy &&
    hasBranch &&
    !isBehind &&
    canRemote &&
    status.openPrState !== "open" &&
    (status.aheadOfDefault > 0 || status.ahead > 0)
  const canCommitPushPr = !isBusy && hasChanges && hasBranch && !isBehind && canRemote && status.openPrState !== "open"

  return [
    {
      id: "commit",
      label: "Commit",
      disabled: !canCommit,
      ...(!canCommit ? { disabledReason: hasChanges ? "Action in progress." : "Working tree is clean." } : {})
    },
    {
      id: "push",
      label: "Push",
      disabled: !canPush,
      ...(!canPush
        ? {
          disabledReason: !hasBranch
            ? "Detached HEAD."
            : !canRemote
              ? "No origin remote configured."
              : isBehind
                ? "Branch is behind upstream."
                : "No local commits to push."
        }
        : {})
    },
    {
      id: "create_pr",
      label: "Create PR",
      disabled: !canCreatePr,
      ...(!canCreatePr
        ? {
          disabledReason: status.openPrState === "open"
            ? "Pull request already open."
            : !canRemote
              ? "No origin remote configured."
              : "No commits ahead of base branch."
        }
        : {})
    },
    {
      id: "commit_push",
      label: "Commit & push",
      disabled: !canCommitPush,
      ...(!canCommitPush ? { disabledReason: !hasChanges ? "Working tree is clean." : "Cannot push from current state." } : {})
    },
    {
      id: "commit_push_pr",
      label: "Commit, push & PR",
      disabled: !canCommitPushPr,
      ...(!canCommitPushPr ? { disabledReason: !hasChanges ? "Working tree is clean." : "PR unavailable on current branch." } : {})
    }
  ]
}

export const requiresDefaultBranchConfirm = (
  action: WorkspaceGitStackedAction,
  status: WorkspaceGitStatusCore | null
): boolean => {
  if (!status || !status.isDefaultBranch) return false
  return (
    action === "push" ||
    action === "create_pr" ||
    action === "commit_push" ||
    action === "commit_push_pr"
  )
}

export const generateDeterministicCommitMessage = (
  files: ReadonlyArray<Pick<WorkspaceDiffFileCore, "path" | "status" | "additions" | "deletions">>,
  branch = ""
): string => {
  if (files.length === 0) return "chore: update workspace"
  const added = files.filter((f) => f.status === "added" || f.status === "untracked").length
  const deleted = files.filter((f) => f.status === "deleted").length
  const testsOnly = files.every((f) => isTestFilePath(f.path))
  const docsOnly = files.every((f) => /\.(?:md|mdx|txt)$/i.test(f.path) || f.path.startsWith("docs/"))
  const prefix = testsOnly
    ? "test"
    : docsOnly
      ? "docs"
      : added === files.length
        ? "feat"
        : deleted === files.length
          ? "chore"
          : branch.toLowerCase().includes("fix")
            ? "fix"
            : "feat"
  if (files.length === 1) {
    const f = files[0]!
    const verb =
      f.status === "added" || f.status === "untracked"
        ? "add"
        : f.status === "deleted"
          ? "remove"
          : "update"
    return `${prefix}: ${verb} ${f.path}`
  }
  const topDir = files[0]!.path.includes("/") ? files[0]!.path.split("/")[0]! : "workspace"
  const allSameDir = files.every((f) => f.path.startsWith(`${topDir}/`))
  const scope = allSameDir ? `(${topDir})` : ""
  const baseNames = files
    .slice(0, 3)
    .map((f) => f.path.split("/").pop() ?? f.path)
    .join(", ")
  const more = files.length > 3 ? ` (+${files.length - 3} more)` : ""
  return `${prefix}${scope}: update ${baseNames}${more}`
}

export const generateDeterministicPrDraft = (
  files: ReadonlyArray<Pick<WorkspaceDiffFileCore, "path" | "status" | "additions" | "deletions">>,
  commits: ReadonlyArray<Pick<WorkspaceCommitSummaryCore, "shortSha" | "subject">>,
  branch = ""
): WorkspaceGenerateGitTextResultCore => {
  const commitMessage = generateDeterministicCommitMessage(files, branch)
  const additions = files.reduce((sum, f) => sum + f.additions, 0)
  const deletions = files.reduce((sum, f) => sum + f.deletions, 0)
  const prTitle =
    commits.length === 1 && commits[0]!.subject.trim().length > 0
      ? commits[0]!.subject.trim()
      : commitMessage
  const bodyLines: Array<string> = ["## Summary"]
  if (commits.length > 0) {
    for (const c of commits.slice(0, 10)) {
      bodyLines.push(`- \`${c.shortSha}\` ${c.subject}`)
    }
  } else {
    bodyLines.push(`- ${commitMessage}`)
  }
  if (files.length > 0) {
    bodyLines.push("")
    bodyLines.push(`## Changed Files (${files.length}, +${additions} / -${deletions})`)
    for (const f of files.slice(0, 20)) {
      bodyLines.push(`- \`${f.path}\` (${f.status}, +${f.additions}/-${f.deletions})`)
    }
    if (files.length > 20) {
      bodyLines.push(`- …and ${files.length - 20} more file(s)`)
    }
  }
  return {
    commitMessage,
    prTitle,
    prBody: bodyLines.join("\n"),
    fileCount: files.length,
    additions,
    deletions
  }
}
