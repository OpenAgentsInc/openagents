// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)
const GIT_CHECKPOINT_TIMEOUT_MS = 15_000
export const GIT_CHECKPOINT_REF_PREFIX = "refs/openagents-checkpoints/"

export const GIT_BUSY_EXIT_REBASE_OR_MERGE = 101 as const
export const GIT_BUSY_EXIT_UNMERGED_INDEX = 102 as const
export const GIT_BUSY_EXIT_UNRELATED_ROOT = 103 as const

export type GitCheckpointErrorCode =
  | typeof GIT_BUSY_EXIT_REBASE_OR_MERGE
  | typeof GIT_BUSY_EXIT_UNMERGED_INDEX
  | typeof GIT_BUSY_EXIT_UNRELATED_ROOT
  | 1

export interface GitBusyCheckResult {
  readonly busy: boolean
  readonly code: 0 | GitCheckpointErrorCode
  readonly reason?: string | undefined
  readonly gitDir?: string | undefined
  readonly workTreeRoot?: string | undefined
}

export interface SaveGitCheckpointOptions {
  readonly cwd: string
  readonly checkpointId: string
  readonly message?: string | undefined
  readonly timeoutMs?: number | undefined
}

export interface SaveGitCheckpointResult {
  readonly ok: boolean
  readonly code: 0 | GitCheckpointErrorCode
  readonly checkpointId: string
  readonly refName?: string | undefined
  readonly commitSha?: string | undefined
  readonly treeSha?: string | undefined
  readonly parentHeadSha?: string | undefined
  readonly error?: string | undefined
}

export interface RestoreGitCheckpointOptions {
  readonly cwd: string
  readonly checkpointId: string
}

export interface RestoreGitCheckpointResult {
  readonly ok: boolean
  readonly code: 0 | GitCheckpointErrorCode
  readonly checkpointId: string
  readonly commitSha?: string | undefined
  readonly restoredFiles?: number | undefined
  readonly removedExtraFiles?: number | undefined
  readonly error?: string | undefined
}

export interface GitCheckpointEntry {
  readonly checkpointId: string
  readonly refName: string
  readonly commitSha: string
  readonly createdAtIso: string
  readonly subject: string
}

interface GitExecResult {
  readonly ok: boolean
  readonly stdout: string
  readonly stderr: string
}

const NO_HOOKS_GIT_ARGS: ReadonlyArray<string> = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "submodule.recurse=false"
]

async function runGitCommand(
  cwd: string,
  args: ReadonlyArray<string>,
  extraEnv?: Readonly<Record<string, string>>,
  timeoutMs: number = GIT_CHECKPOINT_TIMEOUT_MS
): Promise<GitExecResult> {
  try {
    const { stdout, stderr } = await execFileAsync("git", [...NO_HOOKS_GIT_ARGS, ...args], {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GIT_LFS_SKIP_SMUDGE: "1",
        ...extraEnv
      }
    })
    return { ok: true, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") }
  } catch (err) {
    const stdout =
      err && typeof err === "object" && "stdout" in err ? String(err.stdout ?? "") : ""
    const stderr =
      err && typeof err === "object" && "stderr" in err
        ? String(err.stderr ?? "")
        : err instanceof Error
          ? err.message
          : String(err)
    return { ok: false, stdout, stderr }
  }
}

export function sanitizeCheckpointId(rawId: string): string {
  const cleaned = rawId.trim().replace(/[^a-zA-Z0-9._-]/g, "_")
  if (!cleaned || cleaned === "." || cleaned === ".." || cleaned.endsWith(".lock")) {
    throw new Error(`Invalid checkpoint identifier: ${JSON.stringify(rawId)}`)
  }
  return cleaned
}

/**
 * Inspects a repository or git worktree for in-flight rebase, merge, cherry-pick,
 * revert, bisect (`101`), or unmerged index stages (`102`).
 */
export async function checkGitBusyState(cwd: string): Promise<GitBusyCheckResult> {
  const dirsRes = await runGitCommand(cwd, [
    "--no-optional-locks",
    "rev-parse",
    "--show-toplevel",
    "--absolute-git-dir"
  ])
  if (!dirsRes.ok) {
    return {
      busy: true,
      code: 1,
      reason: dirsRes.stderr.trim() || "Not inside a git working tree."
    }
  }
  const lines = dirsRes.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const workTreeRoot = lines[0]
  const gitDir = lines[1]
  if (!workTreeRoot || !gitDir) {
    return {
      busy: true,
      code: 1,
      reason: "Could not resolve git working tree and git directory."
    }
  }

  const busyMarkers: ReadonlyArray<readonly [string, string]> = [
    ["rebase-merge", "Interactive rebase in progress"],
    ["rebase-apply", "Git rebase/am in progress"],
    ["MERGE_HEAD", "Git merge in progress"],
    ["CHERRY_PICK_HEAD", "Git cherry-pick in progress"],
    ["REVERT_HEAD", "Git revert in progress"],
    ["BISECT_LOG", "Git bisect in progress"]
  ]
  for (const [marker, label] of busyMarkers) {
    if (fs.existsSync(path.join(gitDir, marker))) {
      return {
        busy: true,
        code: GIT_BUSY_EXIT_REBASE_OR_MERGE,
        reason: label,
        gitDir,
        workTreeRoot
      }
    }
  }

  const unmergedRes = await runGitCommand(workTreeRoot, [
    "--no-optional-locks",
    "ls-files",
    "--unmerged"
  ])
  if (!unmergedRes.ok) {
    return {
      busy: true,
      code: 1,
      reason: unmergedRes.stderr.trim() || "Failed to inspect git index state.",
      gitDir,
      workTreeRoot
    }
  }
  const hasUnmergedEntries = unmergedRes.stdout.trim().length > 0

  if (fs.existsSync(path.join(gitDir, "SQUASH_MSG")) && hasUnmergedEntries) {
    return {
      busy: true,
      code: GIT_BUSY_EXIT_REBASE_OR_MERGE,
      reason: "Conflicted squash merge in progress",
      gitDir,
      workTreeRoot
    }
  }

  if (hasUnmergedEntries) {
    return {
      busy: true,
      code: GIT_BUSY_EXIT_UNMERGED_INDEX,
      reason: "Repository has unmerged index conflicts",
      gitDir,
      workTreeRoot
    }
  }

  return {
    busy: false,
    code: 0,
    gitDir,
    workTreeRoot
  }
}

/**
 * Snapshots tracked and untracked working-tree state into `refs/openagents-checkpoints/<id>`
 * using a PID-scoped temporary `GIT_INDEX_FILE` so `HEAD`, branches, stashes, and `.git/index`
 * are never touched.
 */
export async function saveGitCheckpoint(
  opts: SaveGitCheckpointOptions
): Promise<SaveGitCheckpointResult> {
  let cleanId: string
  try {
    cleanId = sanitizeCheckpointId(opts.checkpointId)
  } catch (err) {
    return {
      ok: false,
      code: 1,
      checkpointId: opts.checkpointId,
      error: err instanceof Error ? err.message : String(err)
    }
  }

  const busy = await checkGitBusyState(opts.cwd)
  if (busy.busy || !busy.gitDir || !busy.workTreeRoot) {
    return {
      ok: false,
      code: busy.code === 0 ? 1 : busy.code,
      checkpointId: cleanId,
      error: busy.reason ?? "Repository is busy."
    }
  }

  const headRes = await runGitCommand(busy.workTreeRoot, [
    "--no-optional-locks",
    "rev-parse",
    "--verify",
    "HEAD^{commit}"
  ])
  if (!headRes.ok || !headRes.stdout.trim()) {
    return {
      ok: false,
      code: GIT_BUSY_EXIT_UNRELATED_ROOT,
      checkpointId: cleanId,
      error: "Repository has no root commit (HEAD is unborn)."
    }
  }
  const parentHeadSha = headRes.stdout.trim()

  const tmpBaseDir = path.join(busy.gitDir, "openagents-checkpoint-tmp")
  fs.mkdirSync(tmpBaseDir, { recursive: true, mode: 0o700 })
  const tmpDir = path.join(
    tmpBaseDir,
    `idx-${process.pid}-${randomBytes(6).toString("hex")}`
  )
  fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 })
  const tempIndexPath = path.join(tmpDir, "index")

  try {
    const realIndexPath = path.join(busy.gitDir, "index")
    if (fs.existsSync(realIndexPath)) {
      fs.copyFileSync(realIndexPath, tempIndexPath)
    }

    const indexEnv = { GIT_INDEX_FILE: tempIndexPath }
    const cmdTimeout = opts.timeoutMs ?? GIT_CHECKPOINT_TIMEOUT_MS
    const addRes = await runGitCommand(
      busy.workTreeRoot,
      ["add", "-A", "--", "."],
      indexEnv,
      cmdTimeout
    )
    if (!addRes.ok) {
      return {
        ok: false,
        code: 1,
        checkpointId: cleanId,
        error: addRes.stderr.trim() || "Failed to stage working tree into temporary index."
      }
    }

    const treeRes = await runGitCommand(busy.workTreeRoot, ["write-tree"], indexEnv, cmdTimeout)
    if (!treeRes.ok || !treeRes.stdout.trim()) {
      return {
        ok: false,
        code: 1,
        checkpointId: cleanId,
        error: treeRes.stderr.trim() || "Failed to write checkpoint git tree."
      }
    }
    const treeSha = treeRes.stdout.trim()

    const commitMsg = (opts.message?.trim() || `OpenAgents checkpoint ${cleanId}`).replace(
      /\r?\n/g,
      " "
    )
    const commitRes = await runGitCommand(busy.workTreeRoot, [
      "commit-tree",
      treeSha,
      "-p",
      parentHeadSha,
      "-m",
      commitMsg
    ])
    if (!commitRes.ok || !commitRes.stdout.trim()) {
      return {
        ok: false,
        code: 1,
        checkpointId: cleanId,
        error: commitRes.stderr.trim() || "Failed to create checkpoint commit object."
      }
    }
    const commitSha = commitRes.stdout.trim()
    const refName = `${GIT_CHECKPOINT_REF_PREFIX}${cleanId}`

    const refRes = await runGitCommand(busy.workTreeRoot, ["update-ref", refName, commitSha])
    if (!refRes.ok) {
      return {
        ok: false,
        code: 1,
        checkpointId: cleanId,
        error: refRes.stderr.trim() || "Failed to write checkpoint ref."
      }
    }

    return {
      ok: true,
      code: 0,
      checkpointId: cleanId,
      refName,
      commitSha,
      treeSha,
      parentHeadSha
    }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // best-effort temp index cleanup
    }
  }
}

/**
 * Restores tracked and untracked files from `refs/openagents-checkpoints/<id>` into the
 * working tree without moving `HEAD` or mutating the user's real `.git/index`.
 */
export async function restoreGitCheckpoint(
  opts: RestoreGitCheckpointOptions
): Promise<RestoreGitCheckpointResult> {
  let cleanId: string
  try {
    cleanId = sanitizeCheckpointId(opts.checkpointId)
  } catch (err) {
    return {
      ok: false,
      code: 1,
      checkpointId: opts.checkpointId,
      error: err instanceof Error ? err.message : String(err)
    }
  }

  const busy = await checkGitBusyState(opts.cwd)
  if (busy.busy || !busy.gitDir || !busy.workTreeRoot) {
    return {
      ok: false,
      code: busy.code === 0 ? 1 : busy.code,
      checkpointId: cleanId,
      error: busy.reason ?? "Repository is busy."
    }
  }

  const refName = `${GIT_CHECKPOINT_REF_PREFIX}${cleanId}`
  const commitRes = await runGitCommand(busy.workTreeRoot, [
    "--no-optional-locks",
    "rev-parse",
    "--verify",
    `${refName}^{commit}`
  ])
  if (!commitRes.ok || !commitRes.stdout.trim()) {
    return {
      ok: false,
      code: 1,
      checkpointId: cleanId,
      error: `Checkpoint not found: ${cleanId}`
    }
  }
  const commitSha = commitRes.stdout.trim()

  const headRes = await runGitCommand(busy.workTreeRoot, [
    "--no-optional-locks",
    "rev-parse",
    "--verify",
    "HEAD^{commit}"
  ])
  if (!headRes.ok || !headRes.stdout.trim()) {
    return {
      ok: false,
      code: GIT_BUSY_EXIT_UNRELATED_ROOT,
      checkpointId: cleanId,
      error: "Repository has no root commit."
    }
  }
  const headSha = headRes.stdout.trim()

  const mergeBaseRes = await runGitCommand(busy.workTreeRoot, [
    "--no-optional-locks",
    "merge-base",
    headSha,
    commitSha
  ])
  if (!mergeBaseRes.ok || !mergeBaseRes.stdout.trim()) {
    return {
      ok: false,
      code: GIT_BUSY_EXIT_UNRELATED_ROOT,
      checkpointId: cleanId,
      error: "Checkpoint does not share root history with current HEAD."
    }
  }

  const tmpBaseDir = path.join(busy.gitDir, "openagents-checkpoint-tmp")
  fs.mkdirSync(tmpBaseDir, { recursive: true, mode: 0o700 })
  const tmpDir = path.join(
    tmpBaseDir,
    `restore-${process.pid}-${randomBytes(6).toString("hex")}`
  )
  fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 })
  const tempIndexPath = path.join(tmpDir, "index")

  try {
    const indexEnv = { GIT_INDEX_FILE: tempIndexPath }
    const readTreeRes = await runGitCommand(busy.workTreeRoot, ["read-tree", commitSha], indexEnv)
    if (!readTreeRes.ok) {
      return {
        ok: false,
        code: 1,
        checkpointId: cleanId,
        error: readTreeRes.stderr.trim() || "Failed to read checkpoint tree."
      }
    }

    const expectedRes = await runGitCommand(
      busy.workTreeRoot,
      ["ls-files", "-z"],
      indexEnv
    )
    if (!expectedRes.ok) {
      return {
        ok: false,
        code: 1,
        checkpointId: cleanId,
        error: expectedRes.stderr.trim() || "Failed to enumerate checkpoint files."
      }
    }
    const expectedSet = new Set(
      expectedRes.stdout.split("\0").filter((entry) => entry.length > 0)
    )

    // Enumerate current non-ignored tracked + untracked files so anything created after the
    // checkpoint is removed cleanly while ignored artifacts (node_modules, build) stay intact.
    const currentFilesRes = await runGitCommand(busy.workTreeRoot, [
      "--no-optional-locks",
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z"
    ])
    let removedExtraFiles = 0
    if (currentFilesRes.ok) {
      const rootReal = fs.realpathSync(busy.workTreeRoot)
      for (const relPath of currentFilesRes.stdout.split("\0")) {
        if (!relPath || expectedSet.has(relPath)) continue
        const candidate = path.resolve(busy.workTreeRoot, relPath)
        if (
          candidate !== rootReal &&
          candidate.startsWith(`${rootReal}${path.sep}`) &&
          fs.existsSync(candidate)
        ) {
          fs.rmSync(candidate, { recursive: true, force: true })
          removedExtraFiles += 1
        }
      }
    }

    const checkoutRes = await runGitCommand(
      busy.workTreeRoot,
      ["checkout-index", "-f", "-a"],
      indexEnv
    )
    if (!checkoutRes.ok) {
      return {
        ok: false,
        code: 1,
        checkpointId: cleanId,
        error: checkoutRes.stderr.trim() || "Failed to materialize checkpoint files."
      }
    }

    return {
      ok: true,
      code: 0,
      checkpointId: cleanId,
      commitSha,
      restoredFiles: expectedSet.size,
      removedExtraFiles
    }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // best-effort temp index cleanup
    }
  }
}

export async function listGitCheckpoints(cwd: string): Promise<ReadonlyArray<GitCheckpointEntry>> {
  const res = await runGitCommand(cwd, [
    "--no-optional-locks",
    "for-each-ref",
    "--sort=-creatordate",
    "--format=%(refname)\t%(objectname)\t%(creatordate:iso-strict)\t%(contents:subject)",
    GIT_CHECKPOINT_REF_PREFIX
  ])
  if (!res.ok) return []
  const out: Array<GitCheckpointEntry> = []
  for (const line of res.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue
    const [refName, commitSha, createdAtIso, subject] = line.split("\t")
    if (!refName || !commitSha) continue
    out.push({
      checkpointId: refName.slice(GIT_CHECKPOINT_REF_PREFIX.length),
      refName,
      commitSha,
      createdAtIso: createdAtIso ?? "",
      subject: subject ?? ""
    })
  }
  return out
}

export async function deleteGitCheckpoint(
  cwd: string,
  checkpointId: string
): Promise<boolean> {
  const cleanId = sanitizeCheckpointId(checkpointId)
  const refName = `${GIT_CHECKPOINT_REF_PREFIX}${cleanId}`
  const res = await runGitCommand(cwd, ["update-ref", "-d", refName])
  return res.ok
}
