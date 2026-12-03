// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: workspace-handler, #14322).
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { asObj, errCode, isObj } from "./bridge-types.ts"
import { DESKTOP_WORKSPACE_COMMAND_PREFIX } from "./constants-and-env.ts"
import {
  resolveDesktopWorkspaceRoot,
  wsClampResponseToInlineBudget,
  wsDiscoverGitRepos,
  wsHasIncompleteOverflowHeader,
  wsInspectMissingPathForSymlinkEscape,
  wsLstatSafe,
  wsReadBoundedTextFile,
  wsResolveSafePath,
  type DesktopWorkspaceResponse,
  type WorkspaceDiffSource,
  type WorkspaceTreeEntry
} from "./workspace-fs.ts"
import {
  WS_CANONICAL_GIT_DIFF_FLAGS,
  WS_CHECKPOINT_BASELINE_TURN,
  WS_COMMIT_SHA_RE,
  WS_GIT_EMPTY_TREE_HASH,
  WS_GIT_MAX_BUFFER_BYTES,
  WS_MAX_COMMITS,
  WS_MAX_DIFF_BYTES,
  WS_MAX_FILE_BYTES,
  WS_MAX_TREE_ENTRIES,
  WS_MAX_UNTRACKED_FILES,
  WS_MAX_UNTRACKED_FILE_BYTES,
  WS_MAX_WRITE_BYTES,
  WS_SKIP_DIRS,
  wsBuildBinaryUntrackedPatch,
  wsBuildCheckpointRef,
  wsBuildSyntheticUntrackedPatch,
  wsCaptureGitCheckpointAtRoot,
  wsDetectBaseRefs,
  wsGetGitStatusAtRoot,
  wsGetHeadAndBranch,
  wsHasGitMetadataSegment,
  wsInferLanguage,
  wsIsGitMetadataName,
  wsIsInsideRealRoot,
  wsIsValidGitBranchOrRef,
  wsIsValidSessionId,
  wsListGitCheckpointsAtRoot,
  wsListRepoCommits,
  wsParseCheckpointRef,
  wsParseGitNameStatusZ,
  wsParseGitNumstatZ,
  wsParseGitUnifiedDiff,
  wsPrefixDiffPatch,
  wsRunGit,
  wsRunGitBounded,
  wsRunGitStreaming,
  wsValidateRelativePath,
  type WorkspaceDiffFile,
  type WorkspaceDiffFileStatus,
  type WorkspaceErrorResponse,
  type WorkspaceGitOutputLine,
  type WorkspaceGitRepoSummary,
  type WorkspaceRepoCommit
} from "./workspace-git.ts"
import {
  checkManagedWorktreeContainment,
  resolveManagedWorktreeRoot,
  type DesktopCommandExecutionOutcome,
  type WorktreeOptions
} from "./worktree.ts"

export type DesktopWorkspaceAction =
  | "tree"
  | "file"
  | "write_file"
  | "diff"
  | "git_status"
  | "git_action"
  | "git_generate_text"
  | "checkpoint_capture"
  | "checkpoint_list"
  | "checkpoint_restore"

export interface DesktopWorkspaceHandlerOptions {
  readonly realRoots?: readonly string[] | undefined
  readonly admittedWorktreeRoots?: Iterable<string> | undefined
  readonly worktreeOpts?: WorktreeOptions | undefined
  readonly onAdmitWorktree?: ((canonicalWorktreePath: string) => void) | undefined
}

const SUPPORTED_WORKSPACE_ACTIONS: ReadonlySet<string> = new Set<DesktopWorkspaceAction>([
  "tree",
  "file",
  "write_file",
  "diff",
  "git_status",
  "git_action",
  "git_generate_text",
  "checkpoint_capture",
  "checkpoint_list",
  "checkpoint_restore"
])

const isSupportedWorkspaceAction = (value: unknown): value is DesktopWorkspaceAction =>
  typeof value === "string" && SUPPORTED_WORKSPACE_ACTIONS.has(value)

export const handleDesktopWorkspaceRequest = async (
  req: unknown,
  {
    realRoots = [],
    admittedWorktreeRoots = [],
    worktreeOpts = undefined,
    onAdmitWorktree = undefined
  }: DesktopWorkspaceHandlerOptions = {}
): Promise<DesktopWorkspaceResponse> => {
  if (!isObj(req)) {
    return { ok: false, status: 400, code: "invalid_path", error: "Invalid workspace request payload." }
  }
  const action = req["action"]
  if (!isSupportedWorkspaceAction(action)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_path",
      error: `Unsupported desktop workspace action: ${String(action ?? "")}`
    }
  }

  // Validate relative paths BEFORE root resolution so path traversal always fails 400/403
  let validatedDir = ""
  let validatedPath = ""
  const rawDir = req["dir"]
  const rawPath = req["path"]
  if (action === "tree") {
    const v = wsValidateRelativePath(typeof rawDir === "string" ? rawDir : "", { allowEmpty: true })
    if (!v.ok) return v
    validatedDir = v.path
  } else if (action === "file" || action === "write_file") {
    const v = wsValidateRelativePath(typeof rawPath === "string" ? rawPath : "", { allowEmpty: false })
    if (!v.ok) return v
    validatedPath = v.path
  }

  const rootRes = await resolveDesktopWorkspaceRoot(req, {
    realRoots,
    admittedWorktreeRoots,
    worktreeOpts
  })
  if (!rootRes.ok) return rootRes
  const realRoot = rootRes.realRoot
  const rawThreadId = req["threadId"]
  const threadId = typeof rawThreadId === "string" ? rawThreadId.trim() : ""

  if (action === "tree") {
    const safe = await wsResolveSafePath(realRoot, validatedDir, { allowEmpty: true })
    if (!safe.ok) return safe
    const st = await fs.promises.stat(safe.abs).catch(() => null)
    if (!st || !st.isDirectory()) {
      return { ok: false, status: 400, code: "not_a_directory", error: "Target path is not a directory" }
    }
    const dirents = await fs.promises.readdir(safe.abs, { withFileTypes: true })
    const entries: WorkspaceTreeEntry[] = []
    for (const entry of dirents) {
      if (
        WS_SKIP_DIRS.has(entry.name) ||
        wsIsGitMetadataName(entry.name) ||
        entry.name.startsWith(".oa-trash-")
      ) {
        continue
      }
      if (!entry.isDirectory() && !entry.isFile()) continue
      const entryRel = safe.rel ? `${safe.rel}/${entry.name}` : entry.name
      let size = 0
      if (entry.isFile()) {
        const lst = await wsLstatSafe(path.join(safe.abs, entry.name))
        if (!lst || lst.isSymbolicLink() || !lst.isFile()) continue
        size = lst.size
      }
      entries.push({
        name: entry.name,
        path: entryRel,
        kind: entry.isDirectory() ? "dir" : "file",
        size
      })
    }
    entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    const truncated = entries.length > WS_MAX_TREE_ENTRIES
    const repos =
      safe.rel === ""
        ? (await wsDiscoverGitRepos(realRoot)).filter((r) => r.length > 0)
        : undefined
    return wsClampResponseToInlineBudget({
      ok: true,
      action: "tree",
      data: {
        cwd: realRoot,
        dir: safe.rel,
        entries: truncated ? entries.slice(0, WS_MAX_TREE_ENTRIES) : entries,
        ...(truncated ? { truncated: true } : {}),
        ...(repos !== undefined ? { repos } : {}),
        source: "desktop_host"
      }
    })
  }

  if (action === "file") {
    const safe = await wsResolveSafePath(realRoot, validatedPath, { allowEmpty: false })
    if (!safe.ok) return safe
    const read = await wsReadBoundedTextFile(safe.abs, WS_MAX_FILE_BYTES)
    if (!read.ok) return read
    return wsClampResponseToInlineBudget({
      ok: true,
      action: "file",
      data: {
        path: safe.rel,
        content: read.content,
        truncated: read.truncated,
        bytes: read.bytes,
        language: wsInferLanguage(safe.rel),
        source: "desktop_host"
      }
    })
  }

  if (action === "write_file") {
    const rawContent = req["content"]
    if (typeof rawContent !== "string") {
      return { ok: false, status: 400, code: "invalid_path", error: "File content must be a string." }
    }
    const byteLength = Buffer.byteLength(rawContent, "utf8")
    if (byteLength > WS_MAX_WRITE_BYTES) {
      return {
        ok: false,
        status: 413,
        code: "file_too_large",
        error: `File exceeds maximum writable size (${WS_MAX_WRITE_BYTES} bytes).`
      }
    }
    const symErr = await wsInspectMissingPathForSymlinkEscape(realRoot, validatedPath)
    if (symErr) return symErr

    const candidate = path.resolve(realRoot, validatedPath)
    if (!wsIsInsideRealRoot(realRoot, candidate, { allowEqual: false })) {
      return { ok: false, status: 403, code: "path_forbidden", error: "Path escapes workspace root" }
    }
    let realParent: string
    try {
      realParent = await fs.promises.realpath(path.dirname(candidate))
    } catch (err) {
      const code = errCode(err)
      if (code === "ELOOP") {
        return { ok: false, status: 403, code: "symlink_escape", error: "Symlink loop detected" }
      }
      return { ok: false, status: 404, code: "not_found", error: "Parent directory not found" }
    }
    if (!wsIsInsideRealRoot(realRoot, realParent, { allowEqual: true })) {
      return { ok: false, status: 403, code: "symlink_escape", error: "Symlink escapes workspace root" }
    }
    const relParent = path.relative(realRoot, realParent).split(path.sep).join("/")
    if (wsHasGitMetadataSegment(relParent)) {
      return { ok: false, status: 403, code: "path_forbidden", error: "Access to .git metadata is forbidden" }
    }
    const baseName = path.basename(validatedPath)
    if (wsIsGitMetadataName(baseName)) {
      return { ok: false, status: 403, code: "path_forbidden", error: "Access to .git metadata is forbidden" }
    }
    const absTarget = path.join(realParent, baseName)
    if (!wsIsInsideRealRoot(realRoot, absTarget, { allowEqual: false })) {
      return { ok: false, status: 403, code: "path_forbidden", error: "Path escapes workspace root" }
    }
    const existing = await wsLstatSafe(absTarget)
    if (existing !== null) {
      if (existing.isSymbolicLink()) {
        return { ok: false, status: 403, code: "symlink_escape", error: "Refusing to write through symbolic link" }
      }
      if (!existing.isFile()) {
        return { ok: false, status: 400, code: "not_a_file", error: "Target path is not a regular file" }
      }
    }
    const tmpPath = path.join(realParent, `.oa-edit-${randomBytes(8).toString("hex")}.tmp`)
    try {
      await fs.promises.writeFile(tmpPath, rawContent, {
        encoding: "utf8",
        mode: existing ? existing.mode & 0o777 : 0o644
      })
      await fs.promises.rename(tmpPath, absTarget)
    } catch (err) {
      await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined)
      const code = errCode(err)
      if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
        return { ok: false, status: 403, code: "read_only", error: "Workspace file is read-only" }
      }
      return { ok: false, status: 500, code: "upstream_error", error: err instanceof Error ? err.message : String(err) }
    }
    const finalRel = path.relative(realRoot, absTarget).split(path.sep).join("/")
    return {
      ok: true,
      action: "write_file",
      data: {
        ok: true,
        path: finalRel,
        bytes: byteLength,
        language: wsInferLanguage(finalRel),
        source: "desktop_host"
      }
    }
  }

  if (action === "checkpoint_capture") {
    const rawTurnId = req["turnId"]
    const turnId = typeof rawTurnId === "string" ? rawTurnId.trim() : ""
    return wsCaptureGitCheckpointAtRoot(realRoot, {
      threadId,
      turnId,
      isBaseline: req["isBaseline"] === true
    })
  }

  if (action === "checkpoint_list") {
    const checkpoints = await wsListGitCheckpointsAtRoot(realRoot, threadId)
    return {
      ok: true,
      action: "checkpoint_list",
      data: { checkpoints }
    }
  }

  if (action === "checkpoint_restore") {
    const rawRef = req["ref"]
    const rawTurnId = req["turnId"]
    const ref = typeof rawRef === "string" ? rawRef.trim() : ""
    const turnId = typeof rawTurnId === "string" ? rawTurnId.trim() : ""
    const parsedRef = wsParseCheckpointRef(ref)
    if (!parsedRef || parsedRef.threadId !== threadId) {
      return { ok: false, status: 403, code: "path_forbidden", error: "Checkpoint ref does not belong to this session." }
    }
    const repoDirs = await wsDiscoverGitRepos(realRoot)
    if (repoDirs.length === 0) {
      return { ok: false, status: 404, code: "checkpoint_not_found", error: "No git repositories found in workspace." }
    }
    const requireIsolated = req["requireIsolatedWorktree"] !== false
    const eligible: Array<{ dir: string; realRepoRoot: string }> = []
    for (const repoDir of repoDirs) {
      const repoPath = repoDir ? path.join(realRoot, repoDir) : realRoot
      let realRepoRoot: string
      try { realRepoRoot = await fs.promises.realpath(repoPath) } catch { continue }
      if (!wsIsInsideRealRoot(realRoot, realRepoRoot, { allowEqual: repoDir === "" })) continue
      if (requireIsolated) {
        const gitEntry = await wsLstatSafe(path.join(realRepoRoot, ".git"))
        const isWt = rootRes.isIsolatedWorktree === true || (gitEntry !== null && gitEntry.isFile())
        if (!isWt) {
          return {
            ok: false,
            status: 409,
            code: "shared_workspace",
            error: "Workspace file rollback requires an isolated worktree so shared local checkouts are never overwritten."
          }
        }
      }
      const verify = await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])
      if (verify.ok) eligible.push({ dir: repoDir || ".", realRepoRoot })
    }
    if (eligible.length === 0) {
      return { ok: false, status: 404, code: "checkpoint_not_found", error: `Checkpoint ref "${ref}" not found.` }
    }
    const rawPruneRefs = req["pruneRefs"]
    const safePrunes = Array.isArray(rawPruneRefs)
      ? rawPruneRefs.filter((r): r is string => {
          if (typeof r !== "string") return false
          const p = wsParseCheckpointRef(r)
          return p !== null && p.threadId === threadId && r !== ref
        })
      : []
    const restoredRepos: string[] = []
    const prunedSet = new Set<string>()
    for (const repo of eligible) {
      const resetRes = await wsRunGit(repo.realRepoRoot, ["read-tree", "--reset", "-u", ref])
      if (!resetRes.ok) {
        return {
          ok: false,
          status: 500,
          code: "git_error",
          error: `Failed to restore checkpoint in ${repo.dir}: ${resetRes.stderr.trim() || "git read-tree failed"}`
        }
      }
      await wsRunGit(repo.realRepoRoot, ["clean", "-fd"])
      restoredRepos.push(repo.dir)
      for (const pr of safePrunes) {
        const del = await wsRunGit(repo.realRepoRoot, ["update-ref", "-d", pr])
        if (del.ok) prunedSet.add(pr)
      }
    }
    return {
      ok: true,
      action: "checkpoint_restore",
      data: {
        ok: true,
        threadId,
        turnId: turnId || parsedRef.turnId,
        ref,
        restoredRepos,
        prunedRefs: Array.from(prunedSet),
        source: "desktop_host"
      }
    }
  }

  if (action === "git_status") {
    const rawRepoDir = req["repoDir"]
    const status = await wsGetGitStatusAtRoot(realRoot, typeof rawRepoDir === "string" ? rawRepoDir : undefined)
    return { ok: true, action: "git_status", data: status }
  }

  if (action === "git_generate_text") {
    const rawRepoDir = req["repoDir"]
    const diffResp = await handleDesktopWorkspaceRequest(
      {
        action: "diff",
        threadId,
        cwd: req["cwd"],
        source: "uncommitted",
        ...(typeof rawRepoDir === "string" ? { repoDir: rawRepoDir } : {})
      },
      { realRoots, admittedWorktreeRoots, worktreeOpts }
    )
    const diffData = diffResp.ok && diffResp.action === "diff" ? diffResp.data : undefined
    const files = diffData && diffData.files.length > 0 ? diffData.files : []
    const commits = diffData && Array.isArray(diffData.commits) ? diffData.commits : []
    const additions = files.reduce((s, f) => s + (f.additions || 0), 0)
    const deletions = files.reduce((s, f) => s + (f.deletions || 0), 0)
    const singleFile = files[0]
    const commitMessage =
      files.length === 0
        ? "chore: update workspace"
        : files.length === 1 && singleFile
          ? `feat: update ${singleFile.path}`
          : `feat: update ${files.slice(0, 3).map((f) => f.path.split("/").pop()).join(", ")}${files.length > 3 ? ` (+${files.length - 3} more)` : ""}`
    const singleCommit = commits[0]
    const prTitle = commits.length === 1 && singleCommit?.subject ? singleCommit.subject : commitMessage
    const prBody = [
      "## Summary",
      ...(commits.length > 0 ? commits.slice(0, 10).map((c) => `- \`${c.shortSha}\` ${c.subject}`) : [`- ${commitMessage}`]),
      ...(files.length > 0
        ? [
            "",
            `## Changed Files (${files.length}, +${additions} / -${deletions})`,
            ...files.slice(0, 20).map((f) => `- \`${f.path}\` (${f.status}, +${f.additions}/-${f.deletions})`)
          ]
        : [])
    ].join("\n")
    return {
      ok: true,
      action: "git_generate_text",
      data: { commitMessage, prTitle, prBody, fileCount: files.length, additions, deletions }
    }
  }

  if (action === "git_action") {
    const gitReq = asObj(req["request"])
    const gitAction = String(gitReq["action"] || "")
    const gitReqRepoDir = typeof gitReq["repoDir"] === "string" ? gitReq["repoDir"] : undefined
    const repoDirs = await wsDiscoverGitRepos(realRoot)
    if (repoDirs.length === 0) {
      return { ok: false, status: 400, code: "git_error", error: "Workspace is not a git repository." }
    }
    let targetDir = repoDirs[0] ?? ""
    if (gitReqRepoDir && gitReqRepoDir.trim() && gitReqRepoDir.trim() !== ".") {
      const v = wsValidateRelativePath(gitReqRepoDir, { allowEmpty: false })
      if (!v.ok) return v
      if (repoDirs.includes(v.path)) targetDir = v.path
    }
    const realRepoRoot = await fs.promises.realpath(targetDir ? path.join(realRoot, targetDir) : realRoot)
    const outputLines: WorkspaceGitOutputLine[] = []
    const pushStatus = (text: string, hookName?: string): void => {
      outputLines.push({ stream: "status", text, ...(hookName ? { hookName } : {}), timestampMs: Date.now() })
    }

    if (gitAction === "switch_branch") {
      const branch = String(gitReq["branch"] || "").trim()
      if (!branch || !wsIsValidGitBranchOrRef(branch)) {
        return { ok: false, status: 400, code: "invalid_path", error: "Invalid branch name." }
      }
      pushStatus(`Switching to ${branch}…`)
      const localExists = (await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).ok
      const args =
        !localExists && branch.startsWith("origin/")
          ? ["checkout", "-b", branch.slice(7), "--track", branch]
          : ["checkout", branch]
      const res = await wsRunGitStreaming(realRepoRoot, args)
      outputLines.push(...res.lines)
      const status = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir)
      return {
        ok: true,
        action: "git_action",
        data: {
          ok: res.ok,
          action: gitAction,
          branch: status.branch,
          outputLines,
          status,
          ...(!res.ok ? { error: res.stderr.trim() || `Failed to switch to ${branch}`, code: "git_error" } : {})
        }
      }
    }

    if (gitAction === "create_branch") {
      const branch = String(gitReq["branch"] || "").trim()
      if (!branch || !wsIsValidGitBranchOrRef(branch)) {
        return { ok: false, status: 400, code: "invalid_path", error: "Invalid branch name." }
      }
      const rawBaseRef = gitReq["baseRef"]
      const baseRef = typeof rawBaseRef === "string" ? rawBaseRef.trim() : ""
      if (baseRef && !wsIsValidGitBranchOrRef(baseRef)) {
        return { ok: false, status: 400, code: "invalid_path", error: "Invalid baseRef." }
      }
      pushStatus(`Creating branch ${branch}…`)
      const res = await wsRunGitStreaming(
        realRepoRoot,
        baseRef ? ["checkout", "-b", branch, baseRef] : ["checkout", "-b", branch]
      )
      outputLines.push(...res.lines)
      const status = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir)
      return {
        ok: true,
        action: "git_action",
        data: {
          ok: res.ok,
          action: gitAction,
          branch: status.branch,
          createdBranch: res.ok,
          outputLines,
          status,
          ...(!res.ok ? { error: res.stderr.trim() || `Failed to create ${branch}`, code: "git_error" } : {})
        }
      }
    }

    if (gitAction === "toggle_worktree") {
      const gitEntry = await wsLstatSafe(path.join(realRepoRoot, ".git"))
      const currentlyWt = gitEntry !== null && gitEntry.isFile()
      const rawUseWorktree = gitReq["useWorktree"]
      const wantWt = typeof rawUseWorktree === "boolean" ? rawUseWorktree : !currentlyWt
      if (!wantWt) {
        const common = await wsRunGit(realRepoRoot, ["rev-parse", "--git-common-dir"])
        const primaryRoot = common.ok
          ? path.dirname(path.resolve(realRepoRoot, common.stdout.trim()))
          : realRepoRoot
        pushStatus("Switched to shared local checkout.")
        const status = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir)
        return {
          ok: true,
          action: "git_action",
          data: { ok: true, action: gitAction, branch: status.branch, isWorktree: false, worktreePath: primaryRoot, outputLines, status }
        }
      }
      const managedWtRoot = resolveManagedWorktreeRoot(worktreeOpts)
      const safeTid = threadId || String(gitReq["threadId"] || "").trim()
      if (!wsIsValidSessionId(safeTid)) {
        return { ok: false, status: 400, code: "invalid_path", error: "Invalid threadId for isolated worktree." }
      }
      const repoName = path.basename(realRepoRoot).replace(/[^a-zA-Z0-9._-]/g, "_") || "repo"
      const wtPath = path.join(managedWtRoot, safeTid, repoName)
      const preCheck = checkManagedWorktreeContainment(wtPath, managedWtRoot)
      if (!preCheck.ok) {
        return { ok: false, status: 403, code: "symlink_escape", error: preCheck.reason || "Worktree path escapes managed worktree root." }
      }
      await fs.promises.mkdir(path.dirname(wtPath), { recursive: true })
      const rawBranch = gitReq["branch"]
      const targetBranch =
        typeof rawBranch === "string" && wsIsValidGitBranchOrRef(rawBranch.trim())
          ? rawBranch.trim()
          : `oa/${safeTid}`
      const existingWt = await wsLstatSafe(wtPath)
      if (!existingWt) {
        pushStatus(`Creating isolated worktree on ${targetBranch}…`)
        const brExists = (await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${targetBranch}`])).ok
        const addArgs = brExists ? ["worktree", "add", wtPath, targetBranch] : ["worktree", "add", "-b", targetBranch, wtPath]
        const addRes = await wsRunGitStreaming(realRepoRoot, addArgs)
        outputLines.push(...addRes.lines)
        if (!addRes.ok) {
          return {
            ok: true,
            action: "git_action",
            data: { ok: false, action: gitAction, isWorktree: currentlyWt, outputLines, error: addRes.stderr.trim() || "Failed to create isolated worktree", code: "git_error" }
          }
        }
      }
      const postCheck = checkManagedWorktreeContainment(wtPath, managedWtRoot, { requireExisting: true })
      if (!postCheck.ok) {
        return { ok: false, status: 403, code: "symlink_escape", error: postCheck.reason || "Created worktree escapes managed root." }
      }
      onAdmitWorktree?.(postCheck.canonicalTarget)
      pushStatus(`Isolated worktree active at ${postCheck.canonicalTarget}.`)
      const status = await wsGetGitStatusAtRoot(postCheck.canonicalTarget)
      return {
        ok: true,
        action: "git_action",
        data: {
          ok: true,
          action: gitAction,
          branch: status.branch,
          isWorktree: true,
          worktreePath: postCheck.canonicalTarget,
          outputLines,
          status
        }
      }
    }

    if (gitAction === "pull") {
      pushStatus("Pulling latest changes (--ff-only)…")
      const res = await wsRunGitStreaming(realRepoRoot, ["pull", "--ff-only"], { defaultHookName: "post-merge" })
      outputLines.push(...res.lines)
      const status = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir)
      return {
        ok: true,
        action: "git_action",
        data: {
          ok: res.ok,
          action: gitAction,
          branch: status.branch,
          outputLines,
          status,
          ...(!res.ok ? { error: res.stderr.trim() || "git pull failed", code: "git_error" } : {})
        }
      }
    }

    // Stacked actions: commit | push | create_pr | commit_push | commit_push_pr
    let createdBranch = false
    if (gitReq["featureBranch"] === true) {
      const rawBranch = gitReq["branch"]
      const desired =
        typeof rawBranch === "string" && wsIsValidGitBranchOrRef(rawBranch.trim())
          ? rawBranch.trim()
          : `oa/changes-${Date.now().toString(36)}`
      pushStatus(`Creating feature branch ${desired}…`)
      const br = await wsRunGitStreaming(realRepoRoot, ["checkout", "-b", desired])
      outputLines.push(...br.lines)
      if (!br.ok) {
        const status = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir)
        return {
          ok: true,
          action: "git_action",
          data: { ok: false, action: gitAction, branch: status.branch, outputLines, status, error: br.stderr.trim() || "Failed to create feature branch", code: "git_error" }
        }
      }
      createdBranch = true
    }

    const wantsCommit = gitAction === "commit" || gitAction === "commit_push" || gitAction === "commit_push_pr"
    const wantsPush = gitAction === "push" || gitAction === "commit_push" || gitAction === "commit_push_pr" || gitAction === "create_pr"
    let commitSha: string | undefined
    let commitMessage: string | undefined
    let pushed = false

    if (wantsCommit) {
      pushStatus("Staging workspace changes…")
      const rawFilePaths = gitReq["filePaths"]
      const addArgs =
        Array.isArray(rawFilePaths) && rawFilePaths.length > 0
          ? [
              "add",
              "--",
              ...rawFilePaths.filter(
                (f): f is string => typeof f === "string" && wsValidateRelativePath(f, { allowEmpty: false }).ok
              )
            ]
          : ["add", "-A"]
      const addRes = await wsRunGitStreaming(realRepoRoot, addArgs)
      outputLines.push(...addRes.lines)
      if (!addRes.ok) {
        const status = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir)
        return {
          ok: true,
          action: "git_action",
          data: { ok: false, action: gitAction, branch: status.branch, createdBranch, outputLines, status, error: addRes.stderr.trim() || "git add failed", code: "git_error" }
        }
      }
      const rawCommitMessage = gitReq["commitMessage"]
      commitMessage =
        typeof rawCommitMessage === "string" && rawCommitMessage.trim()
          ? rawCommitMessage.trim()
          : "chore: update workspace"
      pushStatus("Running git commit (hooks active)…", "pre-commit")
      const commitRes = await wsRunGitStreaming(realRepoRoot, ["commit", "-m", commitMessage], {
        defaultHookName: "pre-commit"
      })
      outputLines.push(...commitRes.lines)
      if (!commitRes.ok) {
        const status = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir)
        return {
          ok: true,
          action: "git_action",
          data: {
            ok: false,
            action: gitAction,
            branch: status.branch,
            createdBranch,
            commitMessage,
            outputLines,
            status,
            error: commitRes.stderr.trim() || commitRes.stdout.trim() || "git commit failed",
            code: "git_error"
          }
        }
      }
      const shaRes = await wsRunGit(realRepoRoot, ["rev-parse", "HEAD"])
      commitSha = shaRes.ok ? shaRes.stdout.trim() : undefined
      pushStatus(`Committed ${commitSha ? commitSha.slice(0, 7) : "changes"}.`)
    }

    if (wantsPush) {
      const pre = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir)
      if (gitAction !== "create_pr" || pre.ahead > 0 || !pre.upstream) {
        const pushArgs = pre.upstream ? ["push"] : ["push", "--set-upstream", "origin", pre.branch]
        pushStatus(`Pushing ${pre.branch} to origin…`, "pre-push")
        const pushRes = await wsRunGitStreaming(realRepoRoot, pushArgs, { defaultHookName: "pre-push" })
        outputLines.push(...pushRes.lines)
        if (!pushRes.ok) {
          const status = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir)
          return {
            ok: true,
            action: "git_action",
            data: {
              ok: false,
              action: gitAction,
              branch: status.branch,
              createdBranch,
              ...(commitSha ? { commitSha } : {}),
              ...(commitMessage ? { commitMessage } : {}),
              pushed: false,
              outputLines,
              status,
              error: pushRes.stderr.trim() || pushRes.stdout.trim() || "git push failed",
              code: "git_error"
            }
          }
        }
        pushed = true
        pushStatus(`Pushed ${pre.branch} successfully.`)
      }
    }

    const finalStatus = await wsGetGitStatusAtRoot(realRoot, gitReqRepoDir)
    return {
      ok: true,
      action: "git_action",
      data: {
        ok: true,
        action: gitAction,
        branch: finalStatus.branch,
        createdBranch,
        ...(commitSha ? { commitSha } : {}),
        ...(commitMessage ? { commitMessage } : {}),
        pushed,
        ...(finalStatus.upstream ? { upstream: finalStatus.upstream } : {}),
        outputLines,
        status: finalStatus
      }
    }
  }

  // action === "diff" (4-source: turn | uncommitted | branch | commit)
  const rawSource = req["source"]
  const diffSource: WorkspaceDiffSource =
    rawSource === "turn" || rawSource === "uncommitted" || rawSource === "branch" || rawSource === "commit"
      ? rawSource
      : "uncommitted"
  const ignoreWhitespace = req["ignoreWhitespace"] === true
  const allRepoDirs = await wsDiscoverGitRepos(realRoot)
  if (allRepoDirs.length === 0) {
    return {
      ok: true,
      action: "diff",
      data: {
        cwd: realRoot,
        isGitRepo: false,
        branch: "",
        clean: true,
        files: [],
        rawDiff: "",
        repos: [],
        diffSource,
        ...(ignoreWhitespace ? { ignoreWhitespace: true } : {}),
        source: "desktop_host"
      }
    }
  }

  let activeRepoDir: string | undefined
  let repoDirs = allRepoDirs
  const rawRepoDir = req["repoDir"]
  if (typeof rawRepoDir === "string" && rawRepoDir.trim() && rawRepoDir.trim() !== ".") {
    const vRepo = wsValidateRelativePath(rawRepoDir, { allowEmpty: false })
    if (!vRepo.ok) return vRepo
    if (allRepoDirs.includes(vRepo.path)) {
      repoDirs = [vRepo.path]
      activeRepoDir = vRepo.path
    }
  } else if (rawRepoDir === "." && allRepoDirs.includes("")) {
    repoDirs = [""]
    activeRepoDir = "."
  }

  const diffFlags = ignoreWhitespace ? [...WS_CANONICAL_GIT_DIFF_FLAGS, "-w"] : [...WS_CANONICAL_GIT_DIFF_FLAGS]
  const threadCheckpoints = diffSource === "turn" && threadId ? await wsListGitCheckpointsAtRoot(realRoot, threadId) : []

  const allFiles: WorkspaceDiffFile[] = []
  const rawDiffParts: string[] = []
  const repoSummaries: WorkspaceGitRepoSummary[] = []
  let aggregateCommits: WorkspaceRepoCommit[] = []
  let aggregateBaseRefs: string[] = []
  let resolvedBaseRef: string | undefined
  let resolvedCommitSha: string | undefined
  const rawTurnId = req["turnId"]
  let resolvedTurnId = typeof rawTurnId === "string" ? rawTurnId : undefined
  let usedBytes = 0
  let truncated = false

  for (const repoDir of repoDirs) {
    const repoPath = repoDir ? path.join(realRoot, repoDir) : realRoot
    let realRepoRoot: string
    try {
      realRepoRoot = await fs.promises.realpath(repoPath)
    } catch {
      continue
    }
    if (!wsIsInsideRealRoot(realRoot, realRepoRoot, { allowEqual: repoDir === "" })) continue

    const { branch, hasHead } = await wsGetHeadAndBranch(realRepoRoot)
    const { availableBaseRefs } = await wsDetectBaseRefs(realRepoRoot)
    if (aggregateBaseRefs.length === 0 && availableBaseRefs.length > 0) aggregateBaseRefs = availableBaseRefs
    if (aggregateCommits.length === 0 && hasHead) {
      aggregateCommits = await wsListRepoCommits(realRepoRoot, WS_MAX_COMMITS)
    }

    let diffRangeArgs: string[] = []
    let includeUntracked = false

    if (diffSource === "uncommitted") {
      diffRangeArgs = [hasHead ? "HEAD" : WS_GIT_EMPTY_TREE_HASH]
      includeUntracked = true
    } else if (diffSource === "branch") {
      let baseRef = availableBaseRefs[0] || "HEAD"
      const rawBaseRef = req["baseRef"]
      if (typeof rawBaseRef === "string" && wsIsValidGitBranchOrRef(rawBaseRef.trim())) {
        const trimmedBaseRef = rawBaseRef.trim()
        const ok = (await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${trimmedBaseRef}^{commit}`])).ok
        if (ok) baseRef = trimmedBaseRef
      }
      resolvedBaseRef = baseRef
      if (hasHead && baseRef !== "HEAD") {
        const mb = await wsRunGit(realRepoRoot, ["merge-base", baseRef, "HEAD"])
        diffRangeArgs = [mb.ok && mb.stdout.trim() ? mb.stdout.trim() : baseRef]
      } else {
        diffRangeArgs = [hasHead ? "HEAD" : WS_GIT_EMPTY_TREE_HASH]
      }
      includeUntracked = true
    } else if (diffSource === "commit") {
      const repoCommits = aggregateCommits.length > 0 ? aggregateCommits : await wsListRepoCommits(realRepoRoot, WS_MAX_COMMITS)
      if (aggregateCommits.length === 0) aggregateCommits = repoCommits
      const rawCommitSha = req["commitSha"]
      let targetSha = typeof rawCommitSha === "string" ? rawCommitSha.trim() : ""
      if (targetSha) {
        if (!WS_COMMIT_SHA_RE.test(targetSha)) {
          return { ok: false, status: 400, code: "invalid_path", error: "Invalid commit SHA." }
        }
      } else if (repoCommits[0]) {
        targetSha = repoCommits[0].sha
      }
      if (targetSha) {
        const ver = await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${targetSha}^{commit}`])
        if (ver.ok) {
          resolvedCommitSha = ver.stdout.trim() || targetSha
          const hasParent = (await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${resolvedCommitSha}^`])).ok
          diffRangeArgs = [hasParent ? `${resolvedCommitSha}^` : WS_GIT_EMPTY_TREE_HASH, resolvedCommitSha]
        }
      }
    } else if (diffSource === "turn") {
      const rawToRef = req["toRef"]
      const rawFromRef = req["fromRef"]
      let toRef = typeof rawToRef === "string" ? rawToRef.trim() : ""
      let fromRef = typeof rawFromRef === "string" ? rawFromRef.trim() : ""
      if (toRef && !wsIsValidGitBranchOrRef(toRef)) {
        return { ok: false, status: 400, code: "invalid_path", error: "Invalid toRef." }
      }
      if (fromRef && !wsIsValidGitBranchOrRef(fromRef)) {
        return { ok: false, status: 400, code: "invalid_path", error: "Invalid fromRef." }
      }
      if (!toRef && threadId) {
        const nonBase = threadCheckpoints.filter((c) => c.turnId !== WS_CHECKPOINT_BASELINE_TURN)
        const idx = resolvedTurnId ? nonBase.findIndex((c) => c.turnId === resolvedTurnId) : nonBase.length - 1
        const chosenCheckpoint = idx >= 0 ? nonBase[idx] : undefined
        if (chosenCheckpoint) {
          toRef = chosenCheckpoint.ref
          resolvedTurnId = chosenCheckpoint.turnId
          if (!fromRef) {
            const prevCheckpoint = idx > 0 ? nonBase[idx - 1] : undefined
            if (prevCheckpoint) fromRef = prevCheckpoint.ref
            else {
              const base = threadCheckpoints.find((c) => c.turnId === WS_CHECKPOINT_BASELINE_TURN)
              fromRef = base ? base.ref : ""
            }
          }
        } else if (resolvedTurnId) {
          toRef = wsBuildCheckpointRef(threadId, resolvedTurnId) || ""
        }
      }
      if (toRef) {
        const hasTo = (await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${toRef}^{commit}`])).ok
        if (hasTo) {
          let resolvedFrom = fromRef
          if (resolvedFrom) {
            const hasFrom = (await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${resolvedFrom}^{commit}`])).ok
            if (!hasFrom) resolvedFrom = ""
          }
          if (!resolvedFrom) {
            const p = await wsRunGit(realRepoRoot, ["rev-parse", "--verify", "--quiet", `${toRef}^`])
            resolvedFrom = p.ok ? `${toRef}^` : WS_GIT_EMPTY_TREE_HASH
          }
          diffRangeArgs = [resolvedFrom, toRef]
        }
      }
    }

    const repoFiles: WorkspaceDiffFile[] = []
    if (diffRangeArgs.length > 0) {
      const diffArgs = [...diffFlags, ...diffRangeArgs, "--"]
      const diffCaptureCap = Math.max(WS_MAX_DIFF_BYTES + 64 * 1024, 512 * 1024)
      const diffRes = await wsRunGitBounded(realRepoRoot, diffArgs, diffCaptureCap)
      if (diffRes.ok) repoFiles.push(...wsParseGitUnifiedDiff(diffRes.stdout))
      if (diffRes.overflowed) {
        truncated = true
        let droppedTrailingChunk = false
        while (repoFiles.length > 0) {
          const tail = repoFiles[repoFiles.length - 1]
          if (!tail || !wsHasIncompleteOverflowHeader(tail)) break
          repoFiles.pop()
          droppedTrailingChunk = true
        }
        const [numstatRes, nameStatusRes] = await Promise.all([
          wsRunGitBounded(
            realRepoRoot,
            ["-c", "core.quotepath=false", "-c", "core.fsmonitor=false", "diff", "--find-renames", ...(ignoreWhitespace ? ["-w"] : []), "--numstat", "-z", ...diffRangeArgs, "--"],
            WS_GIT_MAX_BUFFER_BYTES
          ),
          wsRunGitBounded(
            realRepoRoot,
            ["-c", "core.quotepath=false", "-c", "core.fsmonitor=false", "diff", "--find-renames", ...(ignoreWhitespace ? ["-w"] : []), "--name-status", "-z", ...diffRangeArgs, "--"],
            WS_GIT_MAX_BUFFER_BYTES
          )
        ])
        if (numstatRes.ok) {
          const statusByPath = nameStatusRes.ok
            ? wsParseGitNameStatusZ(nameStatusRes.stdout, nameStatusRes.overflowed)
            : new Map<string, WorkspaceDiffFileStatus>()
          const numstatEntries = wsParseGitNumstatZ(numstatRes.stdout, {
            truncated: numstatRes.overflowed,
            statusByPath
          })
          if (numstatEntries.length > 0) {
            const validNumstatPaths = new Set(numstatEntries.map((e) => e.path))
            while (repoFiles.length > 0) {
              const tail = repoFiles[repoFiles.length - 1]
              if (!tail || validNumstatPaths.has(tail.path)) break
              repoFiles.pop()
              droppedTrailingChunk = true
            }
          }
          if (!droppedTrailingChunk && repoFiles.length > 0) {
            const last = repoFiles[repoFiles.length - 1]
            if (last && !last.patch.includes("diff truncated")) {
              repoFiles[repoFiles.length - 1] = {
                ...last,
                patch: `${last.patch}\n... (diff truncated at ${WS_MAX_DIFF_BYTES} byte budget)`
              }
            }
          }
          const indexByPath = new Map<string, number>()
          for (let idx = 0; idx < repoFiles.length; idx++) {
            const rf = repoFiles[idx]
            if (rf) indexByPath.set(rf.path, idx)
          }
          for (const entry of numstatEntries) {
            const existingIdx = indexByPath.get(entry.path)
            const existingFile = existingIdx !== undefined ? repoFiles[existingIdx] : undefined
            if (existingIdx !== undefined && existingFile !== undefined) {
              repoFiles[existingIdx] = {
                ...existingFile,
                status: entry.status,
                additions: entry.additions,
                deletions: entry.deletions
              }
            } else {
              indexByPath.set(entry.path, repoFiles.length)
              repoFiles.push({
                path: entry.path,
                status: entry.status,
                additions: entry.additions,
                deletions: entry.deletions,
                patch: `diff --git a/${entry.path} b/${entry.path}\n... (diff omitted: byte budget reached)`
              })
            }
          }
        } else if (!droppedTrailingChunk && repoFiles.length > 0) {
          const last = repoFiles[repoFiles.length - 1]
          if (last && !last.patch.includes("diff truncated")) {
            repoFiles[repoFiles.length - 1] = {
              ...last,
              patch: `${last.patch}\n... (diff truncated at ${WS_MAX_DIFF_BYTES} byte budget)`
            }
          }
        }
      }
    }

    if (includeUntracked) {
      const seen = new Set(repoFiles.map((f) => f.path))
      const untrackedRes = await wsRunGitBounded(
        realRepoRoot,
        ["-c", "core.quotepath=false", "-c", "core.fsmonitor=false", "ls-files", "--others", "--exclude-standard", "-z"],
        WS_GIT_MAX_BUFFER_BYTES
      )
      if (untrackedRes.ok && untrackedRes.stdout.length > 0) {
        const rawTokens = untrackedRes.stdout.split("\0")
        if (untrackedRes.overflowed) {
          truncated = true
          rawTokens.pop()
        }
        const untrackedPaths = rawTokens.filter((p) => p.length > 0)
        if (untrackedPaths.length > WS_MAX_UNTRACKED_FILES) truncated = true
        for (const rawRel of untrackedPaths.slice(0, WS_MAX_UNTRACKED_FILES)) {
          const v = wsValidateRelativePath(rawRel, { allowEmpty: false })
          if (!v.ok) continue
          const relUntracked = v.path
          if (seen.has(relUntracked) || wsHasGitMetadataSegment(relUntracked)) continue
          const absUntracked = path.resolve(realRepoRoot, relUntracked)
          if (!wsIsInsideRealRoot(realRepoRoot, absUntracked)) continue
          const lst = await wsLstatSafe(absUntracked)
          if (!lst || lst.isSymbolicLink() || !lst.isFile()) continue
          let realFile: string
          try { realFile = await fs.promises.realpath(absUntracked) } catch { continue }
          if (!wsIsInsideRealRoot(realRepoRoot, realFile)) continue
          const resolvedRel = path.relative(realRepoRoot, realFile).split(path.sep).join("/")
          if (wsHasGitMetadataSegment(resolvedRel)) continue
          seen.add(relUntracked)
          const read = await wsReadBoundedTextFile(realFile, WS_MAX_UNTRACKED_FILE_BYTES)
          if (read.ok) {
            const synth = wsBuildSyntheticUntrackedPatch(relUntracked, read.content, read.truncated)
            if (read.truncated) truncated = true
            repoFiles.push({
              path: relUntracked,
              status: "untracked",
              additions: synth.additions,
              deletions: 0,
              patch: synth.patch
            })
          } else if (read.code === "binary_file") {
            repoFiles.push({
              path: relUntracked,
              status: "untracked",
              additions: 0,
              deletions: 0,
              patch: wsBuildBinaryUntrackedPatch(relUntracked)
            })
          }
        }
      }
    }

    repoSummaries.push({
      dir: repoDir || ".",
      branch,
      clean: repoFiles.length === 0,
      fileCount: repoFiles.length
    })

    for (const file of repoFiles) {
      const prefixedPath = repoDir ? `${repoDir}/${file.path}` : file.path
      const prefixedPatch = repoDir ? wsPrefixDiffPatch(repoDir, file.patch) : file.patch
      const patchBytes = Buffer.byteLength(prefixedPatch, "utf8")
      if (usedBytes + patchBytes <= WS_MAX_DIFF_BYTES) {
        usedBytes += patchBytes + 1
        rawDiffParts.push(prefixedPatch)
        allFiles.push({ ...file, path: prefixedPath, patch: prefixedPatch })
      } else {
        truncated = true
        const remaining = WS_MAX_DIFF_BYTES - usedBytes
        if (remaining > 128) {
          const clipped = new TextDecoder("utf-8").decode(
            Buffer.from(prefixedPatch, "utf8").subarray(0, remaining),
            { stream: true }
          )
          const notice = `${clipped}\n... (diff truncated at ${WS_MAX_DIFF_BYTES} byte budget)`
          usedBytes = WS_MAX_DIFF_BYTES
          rawDiffParts.push(notice)
          allFiles.push({ ...file, path: prefixedPath, patch: notice })
        } else {
          allFiles.push({
            ...file,
            path: prefixedPath,
            patch: `diff --git a/${prefixedPath} b/${prefixedPath}\n... (diff omitted: byte budget reached)`
          })
        }
      }
    }
  }

  let aggregateBranch = ""
  if (repoSummaries.length === 1 && repoSummaries[0]) {
    aggregateBranch = repoSummaries[0].branch
  } else if (repoSummaries.length > 1) {
    const nonEmpty = repoSummaries.map((r) => r.branch).filter((b) => b.length > 0)
    const unique = new Set(nonEmpty)
    aggregateBranch =
      unique.size === 1 && nonEmpty[0] !== undefined
        ? nonEmpty[0]
        : repoSummaries.map((r) => `${r.dir}:${r.branch || "HEAD"}`).join(", ")
  }

  const nonBaselineTurns = threadCheckpoints.filter((c) => c.turnId !== WS_CHECKPOINT_BASELINE_TURN)

  return wsClampResponseToInlineBudget({
    ok: true,
    action: "diff",
    data: {
      cwd: realRoot,
      isGitRepo: true,
      branch: aggregateBranch,
      clean: allFiles.length === 0,
      files: allFiles,
      rawDiff: rawDiffParts.join("\n"),
      ...(truncated ? { truncated: true } : {}),
      repos: repoSummaries,
      diffSource,
      ...(resolvedBaseRef ? { baseRef: resolvedBaseRef } : {}),
      ...(aggregateBaseRefs.length > 0 ? { availableBaseRefs: aggregateBaseRefs } : {}),
      ...(resolvedCommitSha ? { commitSha: resolvedCommitSha } : {}),
      ...(aggregateCommits.length > 0 ? { commits: aggregateCommits } : {}),
      ...(resolvedTurnId ? { turnId: resolvedTurnId } : {}),
      ...(nonBaselineTurns.length > 0 ? { turns: nonBaselineTurns } : {}),
      ...(ignoreWhitespace ? { ignoreWhitespace: true } : {}),
      ...(activeRepoDir ? { activeRepoDir } : {}),
      source: "desktop_host"
    }
  })
}

export const executeDesktopWorkspaceCommand = async (
  command: unknown,
  {
    realRoots = [],
    admittedWorktreeRoots = [],
    worktreeOpts = undefined,
    onAdmitWorktree = undefined
  }: DesktopWorkspaceHandlerOptions = {}
): Promise<DesktopCommandExecutionOutcome | null> => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_WORKSPACE_COMMAND_PREFIX)) {
    return null
  }
  const startedAt = Date.now()
  const rest = command.slice(DESKTOP_WORKSPACE_COMMAND_PREFIX.length).trim()
  let rawJson = rest
  if (rest.startsWith("b64:")) {
    const encoded = rest.slice(4)
    if (!/^[A-Za-z0-9_-]*$/.test(encoded)) {
      const errRes: WorkspaceErrorResponse = {
        ok: false,
        status: 400,
        code: "invalid_path",
        error: "Malformed base64url payload for __oa_workspace__ command."
      }
      return {
        refused: false,
        status: "completed",
        exitCode: 1,
        signal: null,
        stdout: `${JSON.stringify(errRes)}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
    try {
      rawJson = Buffer.from(encoded, "base64url").toString("utf8")
    } catch {
      const errRes: WorkspaceErrorResponse = {
        ok: false,
        status: 400,
        code: "invalid_path",
        error: "Malformed base64url payload for __oa_workspace__ command."
      }
      return {
        refused: false,
        status: "completed",
        exitCode: 1,
        signal: null,
        stdout: `${JSON.stringify(errRes)}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    const errRes: WorkspaceErrorResponse = {
      ok: false,
      status: 400,
      code: "invalid_path",
      error: "Malformed JSON payload for __oa_workspace__ command."
    }
    return {
      refused: false,
      status: "completed",
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify(errRes)}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }

  let response: DesktopWorkspaceResponse
  try {
    response = await handleDesktopWorkspaceRequest(parsed, {
      realRoots,
      admittedWorktreeRoots,
      worktreeOpts,
      onAdmitWorktree
    })
  } catch (err) {
    response = {
      ok: false,
      status: 500,
      code: "upstream_error",
      error: err instanceof Error ? err.message : String(err)
    }
  }

  return {
    refused: false,
    status: "completed",
    exitCode: response.ok ? 0 : 1,
    signal: null,
    stdout: `${JSON.stringify(response)}\n`,
    stderr: "",
    truncated: false,
    durationMs: Date.now() - startedAt
  }
}
