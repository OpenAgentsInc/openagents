// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: workspace-fs, #14322).
import fs from "node:fs"
import path from "node:path"
import { errCode } from "./bridge-types.ts"
import { isRealPathAllowed } from "./constants-and-env.ts"
import {
  WS_INLINE_JSON_TARGET_BYTES,
  wsDiscoverGitRepos,
  wsHasGitMetadataSegment,
  wsIsGitMetadataName,
  wsIsInsideRealRoot,
  wsIsValidSessionId,
  wsLstatSafe,
  wsValidateRelativePath,
  type WorkspaceCheckpointCaptureResponse,
  type WorkspaceCheckpointSummary,
  type WorkspaceDiffFile,
  type WorkspaceErrorResponse,
  type WorkspaceGitOutputLine,
  type WorkspaceGitRepoSummary,
  type WorkspaceGitStatusData,
  type WorkspaceRepoCommit
} from "./workspace-git.ts"
import { checkManagedWorktreeContainment, resolveManagedWorktreeRoot, type WorktreeOptions } from "./worktree.ts"

export type WorkspaceSafePathResult =
  | { ok: true; abs: string; rel: string }
  | WorkspaceErrorResponse

export type WorkspaceBoundedTextReadResult =
  | { ok: true; content: string; truncated: boolean; bytes: number }
  | WorkspaceErrorResponse

export interface DesktopWorkspaceRootRequest {
  readonly threadId?: unknown
  readonly cwd?: unknown
}

export interface DesktopWorkspaceRootOptions {
  readonly realRoots?: readonly string[] | undefined
  readonly admittedWorktreeRoots?: Iterable<string> | undefined
  readonly worktreeOpts?: WorktreeOptions | undefined
}

export type DesktopWorkspaceRootResult =
  | { ok: true; realRoot: string; isIsolatedWorktree?: boolean }
  | WorkspaceErrorResponse

export interface WorkspaceTreeEntry {
  name: string
  path: string
  kind: "dir" | "file"
  size: number
}

export interface WorkspaceTreeData {
  cwd: string
  dir: string
  entries: WorkspaceTreeEntry[]
  truncated?: boolean
  repos?: string[]
  source: "desktop_host"
}

export interface WorkspaceTreeResponse {
  ok: true
  action: "tree"
  data: WorkspaceTreeData
}

export interface WorkspaceFileData {
  path: string
  content: string
  truncated: boolean
  bytes: number
  language: string
  source: "desktop_host"
}

export interface WorkspaceFileResponse {
  ok: true
  action: "file"
  data: WorkspaceFileData
}

export interface WorkspaceWriteFileData {
  ok: true
  path: string
  bytes: number
  language: string
  source: "desktop_host"
}

export interface WorkspaceWriteFileResponse {
  ok: true
  action: "write_file"
  data: WorkspaceWriteFileData
}

export type WorkspaceDiffSource = "turn" | "uncommitted" | "branch" | "commit"

export interface WorkspaceDiffData {
  cwd: string
  isGitRepo: boolean
  branch: string
  clean: boolean
  files: WorkspaceDiffFile[]
  rawDiff: string
  truncated?: boolean
  repos: WorkspaceGitRepoSummary[]
  diffSource: WorkspaceDiffSource
  baseRef?: string
  availableBaseRefs?: string[]
  commitSha?: string
  commits?: WorkspaceRepoCommit[]
  turnId?: string
  turns?: WorkspaceCheckpointSummary[]
  ignoreWhitespace?: boolean
  activeRepoDir?: string
  source: "desktop_host"
}

export interface WorkspaceDiffResponse {
  ok: true
  action: "diff"
  data: WorkspaceDiffData
}

export interface WorkspaceGitStatusResponse {
  ok: true
  action: "git_status"
  data: WorkspaceGitStatusData
}

export interface WorkspaceGitGenerateTextData {
  commitMessage: string
  prTitle: string
  prBody: string
  fileCount: number
  additions: number
  deletions: number
}

export interface WorkspaceGitGenerateTextResponse {
  ok: true
  action: "git_generate_text"
  data: WorkspaceGitGenerateTextData
}

export interface WorkspaceGitActionData {
  ok: boolean
  action: string
  branch?: string
  createdBranch?: boolean
  isWorktree?: boolean
  worktreePath?: string
  commitSha?: string
  commitMessage?: string
  pushed?: boolean
  upstream?: string
  outputLines: WorkspaceGitOutputLine[]
  status?: WorkspaceGitStatusData
  error?: string
  code?: string
}

export interface WorkspaceGitActionResponse {
  ok: true
  action: "git_action"
  data: WorkspaceGitActionData
}

export interface WorkspaceCheckpointListData {
  checkpoints: WorkspaceCheckpointSummary[]
}

export interface WorkspaceCheckpointListResponse {
  ok: true
  action: "checkpoint_list"
  data: WorkspaceCheckpointListData
}

export interface WorkspaceCheckpointRestoreData {
  ok: true
  threadId: string
  turnId: string
  ref: string
  restoredRepos: string[]
  prunedRefs: string[]
  source: "desktop_host"
}

export interface WorkspaceCheckpointRestoreResponse {
  ok: true
  action: "checkpoint_restore"
  data: WorkspaceCheckpointRestoreData
}

export type DesktopWorkspaceSuccessResponse =
  | WorkspaceTreeResponse
  | WorkspaceFileResponse
  | WorkspaceWriteFileResponse
  | WorkspaceDiffResponse
  | WorkspaceGitStatusResponse
  | WorkspaceGitGenerateTextResponse
  | WorkspaceGitActionResponse
  | WorkspaceCheckpointCaptureResponse
  | WorkspaceCheckpointListResponse
  | WorkspaceCheckpointRestoreResponse

export type DesktopWorkspaceResponse =
  | DesktopWorkspaceSuccessResponse
  | WorkspaceErrorResponse

export { wsDiscoverGitRepos, wsLstatSafe }

const WS_MAX_SYMLINK_EXPANSIONS = 32

const WS_MAX_SYMLINK_WALK_STEPS = 512

const wsSplitSymlinkTargetSegments = (target: string): string[] => {
  const parts = path.sep === "\\" ? target.split(/[\\/]+/) : target.split("/")
  return parts.filter((s) => s.length > 0 && s !== ".")
}

export const wsInspectMissingPathForSymlinkEscape = async (
  realRoot: string,
  relPath: string
): Promise<WorkspaceErrorResponse | null> => {
  if (!relPath) return null
  const rootPrefix = path.parse(realRoot).root
  const queue = relPath.split("/").filter((s) => s.length > 0 && s !== ".")
  let cur = realRoot
  let existsOnDisk = true
  let expansions = 0
  let steps = 0

  while (queue.length > 0) {
    steps += 1
    if (steps > WS_MAX_SYMLINK_WALK_STEPS) {
      return { ok: false, status: 403, code: "symlink_escape", error: "Symlink loop detected" }
    }
    const seg = queue.shift()
    if (!seg || seg === ".") continue
    if (seg === "..") {
      if (!wsIsInsideRealRoot(realRoot, cur, { allowEqual: true })) {
        return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
      }
      cur = path.dirname(cur)
      if (!wsIsInsideRealRoot(realRoot, cur, { allowEqual: true })) {
        return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
      }
      continue
    }

    const next = path.join(cur, seg)
    const inRoot = wsIsInsideRealRoot(realRoot, next, { allowEqual: true })
    const isRootAncestor = !inRoot && wsIsInsideRealRoot(next, realRoot, { allowEqual: false })

    if (inRoot && wsIsInsideRealRoot(realRoot, next, { allowEqual: false }) && wsIsGitMetadataName(seg)) {
      return { ok: false, status: 403, code: "path_forbidden", error: "Access to .git metadata is forbidden" }
    }

    if (!existsOnDisk) {
      if (!inRoot) {
        return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
      }
      cur = next
      continue
    }

    const lst = await wsLstatSafe(next)
    if (lst === null) {
      if (!inRoot) {
        return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
      }
      existsOnDisk = false
      cur = next
      continue
    }

    if (lst.isSymbolicLink()) {
      expansions += 1
      if (expansions > WS_MAX_SYMLINK_EXPANSIONS) {
        return { ok: false, status: 403, code: "symlink_escape", error: "Symlink loop detected" }
      }
      let target: string
      try {
        target = await fs.promises.readlink(next)
      } catch {
        return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
      }
      if (path.isAbsolute(target)) {
        const targetRoot = path.parse(target).root
        if (targetRoot.toLowerCase() !== rootPrefix.toLowerCase()) {
          return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
        }
        cur = targetRoot
        queue.unshift(...wsSplitSymlinkTargetSegments(target.slice(targetRoot.length)))
      } else {
        // Relative symlink resolves against its parent directory (`cur`), NOT `next`.
        queue.unshift(...wsSplitSymlinkTargetSegments(target))
      }
      continue
    }

    if (!inRoot && !isRootAncestor) {
      return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
    }

    if (lst.isDirectory()) {
      cur = next
    } else {
      if (!inRoot) {
        return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
      }
      existsOnDisk = false
      cur = next
    }
  }

  if (!wsIsInsideRealRoot(realRoot, cur, { allowEqual: true })) {
    return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
  }
  return null
}

export const wsHasIncompleteOverflowHeader = (file: {
  readonly path: string
  readonly patch?: string | undefined
}): boolean => {
  if (file.path === "unknown") return true
  const lines = String(file.patch || "").split("\n")
  const hasBody = lines.some(
    (line) =>
      line.startsWith("@@ ") ||
      line.startsWith("Binary files ") ||
      line === "GIT binary patch"
  )
  if (hasBody) return false
  const lastLine = lines[lines.length - 1] ?? ""
  return (
    lastLine.startsWith("diff --git ") ||
    lastLine.startsWith("--- ") ||
    lastLine.startsWith("+++ ") ||
    lastLine.startsWith("rename from ") ||
    lastLine.startsWith("rename to ")
  )
}

export const wsResolveSafePath = async (
  realRoot: string,
  relInput: unknown,
  { allowEmpty = false }: { readonly allowEmpty?: boolean | undefined } = {}
): Promise<WorkspaceSafePathResult> => {
  const validated = wsValidateRelativePath(relInput, { allowEmpty })
  if (!validated.ok) return validated
  const candidate = validated.path.length > 0 ? path.resolve(realRoot, validated.path) : realRoot
  if (!wsIsInsideRealRoot(realRoot, candidate, { allowEqual: allowEmpty })) {
    return { ok: false, status: 403, code: "path_forbidden", error: "Path escapes workspace root" }
  }
  let resolved: string
  try {
    resolved = await fs.promises.realpath(candidate)
  } catch (err) {
    const code = errCode(err)
    if (code === "ELOOP") {
      return { ok: false, status: 403, code: "symlink_escape", error: "Symlink loop detected" }
    }
    const ancestorErr = await wsInspectMissingPathForSymlinkEscape(realRoot, validated.path)
    if (ancestorErr) return ancestorErr
    return { ok: false, status: 404, code: "not_found", error: `Path not found: ${validated.path || "."}` }
  }
  if (!wsIsInsideRealRoot(realRoot, resolved, { allowEqual: allowEmpty })) {
    return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
  }
  const rel = path.relative(realRoot, resolved).split(path.sep).join("/")
  if (wsHasGitMetadataSegment(rel)) {
    return { ok: false, status: 403, code: "path_forbidden", error: "Access to .git metadata is forbidden" }
  }
  return { ok: true, abs: resolved, rel }
}

export const wsReadBoundedTextFile = async (
  absPath: string,
  maxBytes: number
): Promise<WorkspaceBoundedTextReadResult> => {
  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0)
  let handle: fs.promises.FileHandle | null = null
  try {
    try {
      handle = await fs.promises.open(absPath, openFlags)
    } catch (err) {
      const code = errCode(err)
      if (code === "EISDIR" || code === "ENXIO" || code === "EOPNOTSUPP" || code === "ENODEV") {
        return { ok: false, status: 400, code: "not_a_file", error: "Path is not a file" }
      }
      if (code === "ELOOP") {
        return { ok: false, status: 403, code: "symlink_escape", error: "Symlink loop detected" }
      }
      if (code === "ENOENT") {
        return { ok: false, status: 404, code: "not_found", error: "File not found" }
      }
      return { ok: false, status: 403, code: "forbidden", error: "Failed to open file" }
    }
    const st = await handle.stat()
    if (!st.isFile()) {
      return { ok: false, status: 400, code: "not_a_file", error: "Path is not a file" }
    }
    const bytes = st.size
    const toRead = Math.min(bytes, maxBytes)
    const buf = Buffer.allocUnsafe(toRead)
    let offset = 0
    while (offset < toRead) {
      const res = await handle.read(buf, offset, toRead - offset, offset)
      if (res.bytesRead <= 0) break
      offset += res.bytesRead
    }
    const slice = buf.subarray(0, offset)
    const truncated = bytes > maxBytes
    if (slice.includes(0)) {
      return { ok: false, status: 415, code: "binary_file", error: "Binary file preview is not supported" }
    }
    let content: string
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(slice, { stream: truncated })
    } catch {
      return { ok: false, status: 415, code: "binary_file", error: "Binary file preview is not supported" }
    }
    return { ok: true, content, truncated, bytes }
  } finally {
    if (handle !== null) {
      await handle.close().catch(() => undefined)
    }
  }
}

export const resolveDesktopWorkspaceRoot = async (
  req: DesktopWorkspaceRootRequest,
  {
    realRoots = [],
    admittedWorktreeRoots: _admittedWorktreeRoots = [],
    worktreeOpts = undefined
  }: DesktopWorkspaceRootOptions = {}
): Promise<DesktopWorkspaceRootResult> => {
  const threadId = typeof req.threadId === "string" ? req.threadId.trim() : ""
  if (!wsIsValidSessionId(threadId)) {
    return { ok: false, status: 400, code: "invalid_path", error: "Invalid threadId" }
  }

  const managedWorktreeRoot = resolveManagedWorktreeRoot(worktreeOpts)
  const threadDir = path.join(managedWorktreeRoot, threadId)
  const threadLstat = await wsLstatSafe(threadDir)

  // Priority 1: Isolated per-thread managed worktree (~/.openagents/worktrees/<threadId>)
  if (threadLstat !== null) {
    if (threadLstat.isSymbolicLink()) {
      return {
        ok: false,
        status: 403,
        code: "symlink_escape",
        error: "Worktree directory cannot be a symlink."
      }
    }
    if (!threadLstat.isDirectory()) {
      return {
        ok: false,
        status: 400,
        code: "not_a_directory",
        error: "Worktree path is not a directory."
      }
    }
    const containment = checkManagedWorktreeContainment(threadDir, managedWorktreeRoot, {
      requireExisting: true
    })
    if (!containment.ok) {
      return {
        ok: false,
        status: 403,
        code: "symlink_escape",
        error: containment.reason || "Worktree escapes managed worktree root."
      }
    }
    const canonicalThreadDir = containment.canonicalTarget
    const directGit = await wsLstatSafe(path.join(canonicalThreadDir, ".git"))
    if (directGit !== null && !directGit.isSymbolicLink()) {
      return { ok: true, realRoot: canonicalThreadDir, isIsolatedWorktree: true }
    }
    const childRepos = await wsDiscoverGitRepos(canonicalThreadDir)
    const firstChildRepo = childRepos[0]
    if (childRepos.length === 1 && firstChildRepo !== undefined && firstChildRepo !== "") {
      const singleRepoPath = path.join(canonicalThreadDir, firstChildRepo)
      try {
        const realRepo = await fs.promises.realpath(singleRepoPath)
        if (wsIsInsideRealRoot(canonicalThreadDir, realRepo)) {
          return { ok: true, realRoot: realRepo, isIsolatedWorktree: true }
        }
      } catch {
        // fall through to canonicalThreadDir
      }
    }
    return { ok: true, realRoot: canonicalThreadDir, isIsolatedWorktree: true }
  }

  // Priority 2: Explicit admitted req.cwd (only when no managed worktree exists for threadId).
  // Strictly restricted to user-admitted `realRoots` — excludes sibling threads'
  // `admittedWorktreeRoots` so a non-worktree thread cannot read another thread's worktree.
  const requestedCwd = typeof req.cwd === "string" ? req.cwd.trim() : ""
  if (requestedCwd.length > 0) {
    const check = isRealPathAllowed(requestedCwd, realRoots)
    if (!check.ok) {
      return {
        ok: false,
        status: 403,
        code: "path_forbidden",
        error: "Requested workspace directory is outside admitted desktop host roots."
      }
    }
    try {
      const st = await fs.promises.stat(check.realTarget)
      if (!st.isDirectory()) {
        return { ok: false, status: 400, code: "not_a_directory", error: "Workspace cwd is not a directory." }
      }
      return { ok: true, realRoot: check.realTarget, isIsolatedWorktree: false }
    } catch {
      return { ok: false, status: 404, code: "workspace_not_ready", error: "Workspace directory not found." }
    }
  }

  // Priority 3: Single admitted host root
  const singleRoot = realRoots[0]
  if (realRoots.length === 1 && typeof singleRoot === "string" && singleRoot.length > 0) {
    try {
      const realSingle = await fs.promises.realpath(singleRoot)
      return { ok: true, realRoot: realSingle }
    } catch {
      return { ok: false, status: 404, code: "workspace_not_ready", error: "Admitted root is unavailable." }
    }
  }

  return {
    ok: false,
    status: 404,
    code: "workspace_not_ready",
    error: "No active worktree or workspace directory found for this thread on the desktop host."
  }
}

export function wsClampResponseToInlineBudget(response: WorkspaceFileResponse): WorkspaceFileResponse
export function wsClampResponseToInlineBudget(response: WorkspaceTreeResponse): WorkspaceTreeResponse
export function wsClampResponseToInlineBudget(response: WorkspaceDiffResponse): WorkspaceDiffResponse
export function wsClampResponseToInlineBudget(response: DesktopWorkspaceResponse): DesktopWorkspaceResponse
export function wsClampResponseToInlineBudget(response: null | undefined): null | undefined
export function wsClampResponseToInlineBudget(
  response: DesktopWorkspaceResponse | null | undefined
): DesktopWorkspaceResponse | null | undefined {
  if (!response || !response.ok) return response
  const fits = (obj: unknown): boolean =>
    Buffer.byteLength(JSON.stringify(obj), "utf8") <= WS_INLINE_JSON_TARGET_BYTES
  if (fits(response)) return response

  if (response.action === "file" && response.data && typeof response.data.content === "string") {
    const rawContent = response.data.content
    const safeSlice = (len: number): string => {
      let end = len
      if (end > 0) {
        const code = rawContent.charCodeAt(end - 1)
        if (code >= 0xd800 && code <= 0xdbff) {
          end -= 1
        }
      }
      return rawContent.slice(0, end)
    }
    let lo = 0
    let hi = rawContent.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      const candidate: WorkspaceFileResponse = {
        ...response,
        data: { ...response.data, content: safeSlice(mid), truncated: true }
      }
      if (fits(candidate)) {
        lo = mid
      } else {
        hi = mid - 1
      }
    }
    return {
      ...response,
      data: { ...response.data, content: safeSlice(lo), truncated: true }
    }
  }

  if (response.action === "tree" && response.data && Array.isArray(response.data.entries)) {
    const allEntries = response.data.entries
    let lo = 0
    let hi = allEntries.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      const candidate: WorkspaceTreeResponse = {
        ...response,
        data: { ...response.data, entries: allEntries.slice(0, mid), truncated: true }
      }
      if (fits(candidate)) {
        lo = mid
      } else {
        hi = mid - 1
      }
    }
    const out: WorkspaceTreeResponse = {
      ...response,
      data: { ...response.data, entries: allEntries.slice(0, lo), truncated: true }
    }
    if (fits(out)) return out
    return {
      ...response,
      data: {
        ...response.data,
        cwd: "",
        entries: [],
        ...(Array.isArray(response.data.repos) ? { repos: [] } : {}),
        truncated: true
      }
    }
  }

  if (response.action === "diff" && response.data && Array.isArray(response.data.files)) {
    const keptFiles: WorkspaceDiffFile[] = []
    const rawParts: string[] = []
    let budgetUsed = 0
    const patchBudget = Math.floor(WS_INLINE_JSON_TARGET_BYTES * 0.42)
    for (const file of response.data.files) {
      const patchBytes = Buffer.byteLength(String(file.patch || ""), "utf8")
      if (budgetUsed + patchBytes <= patchBudget) {
        budgetUsed += patchBytes
        keptFiles.push(file)
        rawParts.push(file.patch)
      } else {
        keptFiles.push({
          ...file,
          patch: `diff --git a/${file.path} b/${file.path}\n... (diff omitted: inline relay budget reached)`
        })
      }
    }
    const candidate: WorkspaceDiffResponse = {
      ...response,
      data: {
        ...response.data,
        files: keptFiles,
        rawDiff: rawParts.join("\n"),
        truncated: true
      }
    }
    if (fits(candidate)) {
      return candidate
    }
    const omittedFiles: WorkspaceDiffFile[] = keptFiles.map((f) => ({
      ...f,
      patch: `diff --git a/${f.path} b/${f.path}\n... (diff omitted: inline relay budget reached)`
    }))
    const omittedCandidate: WorkspaceDiffResponse = {
      ...response,
      data: {
        ...response.data,
        files: omittedFiles,
        rawDiff: "",
        truncated: true
      }
    }
    if (fits(omittedCandidate)) {
      return omittedCandidate
    }
    // Binary-search file list length so even 1,000+ modified files fit strictly within inline budget
    let lo = 0
    let hi = omittedFiles.length
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      const slicedCandidate: WorkspaceDiffResponse = {
        ...response,
        data: {
          ...response.data,
          files: omittedFiles.slice(0, mid),
          rawDiff: "",
          truncated: true
        }
      }
      if (fits(slicedCandidate)) {
        lo = mid
      } else {
        hi = mid - 1
      }
    }
    const slicedOut: WorkspaceDiffResponse = {
      ...response,
      data: {
        ...response.data,
        files: omittedFiles.slice(0, lo),
        rawDiff: "",
        truncated: true
      }
    }
    if (fits(slicedOut)) {
      return slicedOut
    }
    // Extreme guard if long cwd/repos metadata alone exceeds budget
    return {
      ...response,
      data: {
        ...response.data,
        cwd: "",
        files: [],
        rawDiff: "",
        repos: [],
        truncated: true
      }
    }
  }

  return response
}
