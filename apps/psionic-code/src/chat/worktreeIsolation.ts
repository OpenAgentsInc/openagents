/**
 * Layer 2/3 — Opt-in Git worktree isolation for Psionic Code subagents (`isolation: "worktree"`).
 *
 * Reuses the monorepo's canonical security primitives:
 * - `isSafeWorktreeConfinedApproval` (`@openagentsinc/agent/delegates/worktreeConfinement.ts`)
 * - `evaluateWorktreeScript` & `readRepoWorktreeSetupConfig` (`@openagentsinc/agent/harness/worktreeScriptGate.ts`)
 * - `buildWorkerWorktreeNotice` & `translateParentPathToWorktree` (`@openagentsinc/agent/harness/subagentArchetypes.ts`)
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { isSafeWorktreeConfinedApproval } from "@openagentsinc/agent/delegates/worktreeConfinement.ts"
import {
  buildWorkerWorktreeNotice,
  translateParentPathToWorktree
} from "@openagentsinc/agent/harness/subagentArchetypes.ts"
import {
  evaluateWorktreeScript,
  readRepoWorktreeSetupConfig,
  type EvaluateWorktreeScriptResult
} from "@openagentsinc/agent/harness/worktreeScriptGate.ts"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const GIT_CMD_TIMEOUT_MS = 15_000
const GIT_FETCH_TIMEOUT_MS = 6_000
const JsonObjectSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))

export interface IsolatedWorktreeHandle {
  readonly repoRoot: string
  readonly baseHead: string
  readonly baseRef: string
  readonly baseCommit: string
  readonly branchName: string
  readonly tempBaseDir: string
  readonly worktreePath: string
  readonly childCwd: string
  readonly worktreeNotice: string
  readonly setupScriptCommand: string | null
  readonly setupScriptGate: EvaluateWorktreeScriptResult
}

export interface ResolvedWorktreeBaseRef {
  readonly baseRef: string
  readonly baseCommit: string
  readonly defaultBranch: string
  readonly fetched: boolean
}

export interface IsolatedWorktreeFinalizeResult {
  readonly changed: boolean
  readonly removed: boolean
  readonly worktreePath: string
  readonly headSha: string
  readonly branchLabel: string
  readonly statusLines: ReadonlyArray<string>
  readonly diffSummary: string
}

function canonicalizePath(targetPath: string): string {
  const abs = path.resolve(targetPath)
  try {
    return fs.realpathSync.native(abs)
  } catch {
    return abs
  }
}

function buildNonInteractiveGitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    GIT_SSH_COMMAND:
      process.env["GIT_SSH_COMMAND"] ?? "ssh -o BatchMode=yes -o ConnectTimeout=5"
  }
}

function runGit(
  cwd: string,
  args: ReadonlyArray<string>,
  options?: {
    readonly timeoutMs?: number | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
  }
): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    timeout: options?.timeoutMs ?? GIT_CMD_TIMEOUT_MS,
    ...(options?.env !== undefined ? { env: options.env } : {}),
    stdio: ["ignore", "pipe", "pipe"]
  }).trim()
}

function tryRunGit(
  cwd: string,
  args: ReadonlyArray<string>,
  options?: {
    readonly timeoutMs?: number | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
  }
): string | null {
  try {
    return runGit(cwd, args, options)
  } catch {
    return null
  }
}

export function resolveDefaultBranch(repoRoot: string): string {
  const originHead = tryRunGit(repoRoot, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"])
  if (originHead && originHead.startsWith("refs/remotes/origin/")) {
    const branch = originHead.slice("refs/remotes/origin/".length).trim()
    if (branch.length > 0) return branch
  }
  for (const candidate of ["main", "master"] as const) {
    if (
      tryRunGit(repoRoot, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${candidate}`]) !==
      null
    ) {
      return candidate
    }
  }
  for (const candidate of ["main", "master"] as const) {
    if (
      tryRunGit(repoRoot, ["rev-parse", "--verify", "--quiet", `refs/heads/${candidate}`]) !== null
    ) {
      return candidate
    }
  }
  return "main"
}

export function resolveWorktreeBaseRef(
  repoRoot: string,
  headSha: string,
  options?: {
    readonly fetchTimeoutMs?: number | undefined
    readonly skipFetch?: boolean | undefined
  }
): ResolvedWorktreeBaseRef {
  const defaultBranch = resolveDefaultBranch(repoRoot)
  const originRef = `origin/${defaultBranch}`
  const originFullRef = `refs/remotes/origin/${defaultBranch}`
  const hasOriginRemote = tryRunGit(repoRoot, ["remote", "get-url", "origin"]) !== null

  let fetched = false
  if (hasOriginRemote && !options?.skipFetch) {
    const fetchOutput = tryRunGit(
      repoRoot,
      ["fetch", "--no-tags", "origin", `+refs/heads/${defaultBranch}:${originFullRef}`],
      {
        timeoutMs: options?.fetchTimeoutMs ?? GIT_FETCH_TIMEOUT_MS,
        env: buildNonInteractiveGitEnv()
      }
    )
    fetched = fetchOutput !== null
  }

  const originCommit = tryRunGit(repoRoot, ["rev-parse", "--verify", "--quiet", originFullRef])
  if (originCommit && originCommit.length > 0) {
    return {
      baseRef: originRef,
      baseCommit: originCommit,
      defaultBranch,
      fetched
    }
  }

  return {
    baseRef: "HEAD",
    baseCommit: headSha,
    defaultBranch,
    fetched: false
  }
}

export function resolveGitRepoRoot(
  cwd: string
):
  | { readonly ok: true; readonly repoRoot: string; readonly headSha: string }
  | { readonly ok: false; readonly error: string } {
  try {
    const rawRoot = runGit(cwd, ["rev-parse", "--show-toplevel"])
    if (rawRoot.length === 0) {
      return { ok: false, error: `Directory '${cwd}' is not inside a Git repository.` }
    }
    const repoRoot = canonicalizePath(rawRoot)
    const headSha = runGit(repoRoot, ["rev-parse", "HEAD"])
    if (headSha.length === 0) {
      return {
        ok: false,
        error: `Git repository '${repoRoot}' does not have a valid HEAD commit for worktree isolation.`
      }
    }
    return { ok: true, repoRoot, headSha }
  } catch (err) {
    const detail = err instanceof Error ? err.message.split("\n")[0] : String(err)
    return {
      ok: false,
      error: `Git worktree isolation requires a Git repository with at least one commit (${detail}).`
    }
  }
}

function sanitizeWorktreeDirName(subagentId: string): string {
  const clean = subagentId.trim().replace(/[^a-zA-Z0-9._-]+/g, "-")
  return clean.length > 0 ? clean : "subagent"
}

function sanitizeWorktreeBranchName(subagentId: string, uniqueSuffix: string): string {
  const rawSegment = subagentId
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[-./]+|[-./]+$/g, "")
    .replace(/\.lock$/i, "")
  const segment = rawSegment.length > 0 ? rawSegment.slice(0, 64) : "subagent"
  const suffix = uniqueSuffix
    .replace(/[^a-zA-Z0-9._-]+/g, "")
    .replace(/^[-.]+|[-.]+$/g, "")
  return suffix.length > 0 ? `worktree-${segment}-${suffix}` : `worktree-${segment}`
}

export function createIsolatedWorktree(options: {
  readonly parentCwd: string
  readonly subagentId: string
  readonly approvalStorePath?: string | undefined
  readonly fetchTimeoutMs?: number | undefined
  readonly skipFetch?: boolean | undefined
}):
  | { readonly ok: true; readonly worktree: IsolatedWorktreeHandle }
  | { readonly ok: false; readonly error: string } {
  const resolved = resolveGitRepoRoot(options.parentCwd)
  if (!resolved.ok) {
    return resolved
  }

  const { repoRoot, headSha } = resolved
  const setupConfig = readRepoWorktreeSetupConfig(repoRoot)
  const setupScriptGate = evaluateWorktreeScript({
    repoRoot,
    scriptCommand: setupConfig.scriptCommand,
    scriptKind: "setup",
    storePath: options.approvalStorePath
  })

  const base = resolveWorktreeBaseRef(repoRoot, headSha, {
    fetchTimeoutMs: options.fetchTimeoutMs,
    skipFetch: options.skipFetch
  })

  const tempBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-worktree-"))
  const uniqueSuffix = path.basename(tempBaseDir).replace(/^psionic-worktree-/, "")
  const rawWorktreePath = path.join(tempBaseDir, sanitizeWorktreeDirName(options.subagentId))
  const branchName = sanitizeWorktreeBranchName(options.subagentId, uniqueSuffix)

  try {
    runGit(repoRoot, ["worktree", "add", "-B", branchName, rawWorktreePath, base.baseRef])
  } catch (err) {
    try {
      fs.rmSync(tempBaseDir, { recursive: true, force: true })
    } catch {
      // ignore cleanup failure
    }
    const detail = err instanceof Error ? err.message.split("\n")[0] : String(err)
    return {
      ok: false,
      error: `Failed to create isolated Git worktree at '${rawWorktreePath}': ${detail}`
    }
  }

  const worktreePath = canonicalizePath(rawWorktreePath)
  const canonicalParentCwd = canonicalizePath(options.parentCwd)
  const relSubdir = path.relative(repoRoot, canonicalParentCwd)
  let childCwd = worktreePath
  if (relSubdir.length > 0 && !relSubdir.startsWith("..") && !path.isAbsolute(relSubdir)) {
    const candidate = path.join(worktreePath, relSubdir)
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      childCwd = canonicalizePath(candidate)
    }
  }

  const worktreeNotice = buildWorkerWorktreeNotice({
    parentCwd: canonicalParentCwd,
    worktreeCwd: childCwd,
    baseRef: base.baseRef,
    baseCommit: base.baseCommit,
    branchName
  })

  return {
    ok: true,
    worktree: {
      repoRoot,
      baseHead: base.baseCommit,
      baseRef: base.baseRef,
      baseCommit: base.baseCommit,
      branchName,
      tempBaseDir: canonicalizePath(tempBaseDir),
      worktreePath,
      childCwd,
      worktreeNotice,
      setupScriptCommand: setupConfig.scriptCommand,
      setupScriptGate
    }
  }
}

export function finalizeIsolatedWorktree(
  handle: IsolatedWorktreeHandle
): IsolatedWorktreeFinalizeResult {
  const baseCommit = handle.baseCommit || handle.baseHead
  let statusLines: ReadonlyArray<string> = []
  let currentHead = baseCommit
  let branchLabel = handle.branchName || "detached"
  const diffParts: Array<string> = []
  let gitInspectionFailed = false

  try {
    const insideWorkTree = runGit(handle.worktreePath, ["rev-parse", "--is-inside-work-tree"])
    if (insideWorkTree !== "true") {
      gitInspectionFailed = true
      statusLines = [
        "[git-check-failed] Not inside a Git work tree — preserving directory instead of deleting"
      ]
    } else {
      const porcelain = runGit(handle.worktreePath, ["status", "--porcelain"])
      statusLines = porcelain.length > 0 ? porcelain.split("\n").filter((l) => l.length > 0) : []
    }
  } catch (err) {
    gitInspectionFailed = true
    const detail = err instanceof Error ? err.message.split(/\r?\n/)[0] : String(err)
    statusLines = [
      `[git-check-failed] Unable to verify git status (${detail}) — preserving directory instead of deleting`
    ]
  }

  try {
    currentHead = runGit(handle.worktreePath, ["rev-parse", "HEAD"]) || baseCommit
  } catch {
    currentHead = baseCommit
  }

  try {
    const refName = runGit(handle.worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"])
    branchLabel = refName && refName !== "HEAD" ? refName : `detached@${currentHead.slice(0, 8)}`
  } catch {
    branchLabel = `detached@${currentHead.slice(0, 8)}`
  }

  const hasCommits = currentHead !== baseCommit
  const hasWorkingTreeChanges = gitInspectionFailed || statusLines.length > 0
  const changed = hasCommits || hasWorkingTreeChanges

  if (!changed) {
    let removed = false
    try {
      runGit(handle.repoRoot, ["worktree", "remove", "--force", handle.worktreePath])
      removed = true
    } catch {
      try {
        fs.rmSync(handle.worktreePath, { recursive: true, force: true })
        runGit(handle.repoRoot, ["worktree", "prune"])
        removed = !fs.existsSync(handle.worktreePath)
      } catch {
        removed = !fs.existsSync(handle.worktreePath)
      }
    }
    if (handle.branchName) {
      const branchHead = tryRunGit(handle.repoRoot, [
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/${handle.branchName}`
      ])
      if (branchHead === baseCommit) {
        tryRunGit(handle.repoRoot, ["branch", "-D", handle.branchName])
      }
    }
    try {
      fs.rmSync(handle.tempBaseDir, { recursive: true, force: true })
    } catch {
      // ignore temp dir cleanup failure
    }
    return {
      changed: false,
      removed,
      worktreePath: handle.worktreePath,
      headSha: currentHead,
      branchLabel,
      statusLines: [],
      diffSummary: ""
    }
  }

  if (hasCommits) {
    try {
      const logSummary = runGit(handle.worktreePath, [
        "log",
        "--oneline",
        `${baseCommit}..HEAD`
      ])
      if (logSummary.length > 0) {
        diffParts.push(`Commits:\n${logSummary}`)
      }
    } catch {
      // ignore
    }
  }

  try {
    const unstaged = runGit(handle.worktreePath, ["diff", "--stat"])
    if (unstaged.length > 0) diffParts.push(unstaged)
  } catch {
    // ignore
  }

  try {
    const staged = runGit(handle.worktreePath, ["diff", "--cached", "--stat"])
    if (staged.length > 0) diffParts.push(`Staged:\n${staged}`)
  } catch {
    // ignore
  }

  if (diffParts.length === 0 && statusLines.length > 0) {
    diffParts.push(statusLines.slice(0, 20).join("\n"))
  }

  return {
    changed: true,
    removed: false,
    worktreePath: handle.worktreePath,
    headSha: currentHead,
    branchLabel,
    statusLines,
    diffSummary: diffParts.join("\n").slice(0, 2_000)
  }
}

export function extractWorktreeToolTargets(
  toolName: string,
  rawArgs: string
): { readonly commandText: string; readonly filePaths: ReadonlyArray<string> } {
  const decoded = Schema.decodeOption(JsonObjectSchema)(rawArgs.trim() || "{}")
  if (Option.isNone(decoded)) {
    return { commandText: toolName === "bash" ? rawArgs : "", filePaths: [] }
  }
  const obj = decoded.value
  let commandText = ""
  const filePaths: Array<string> = []

  for (const key of ["command", "cmd", "script"] as const) {
    const val = obj[key]
    if (typeof val === "string" && val.trim().length > 0) {
      commandText = commandText.length > 0 ? `${commandText} ${val}` : val
    }
  }

  for (const key of [
    "filePath",
    "file_path",
    "path",
    "oldPath",
    "newPath",
    "target",
    "file",
    "cwd",
    "workdir",
    "directory"
  ] as const) {
    const val = obj[key]
    if (typeof val === "string" && val.trim().length > 0) {
      filePaths.push(val.trim())
    }
  }

  const filesVal = obj["files"]
  if (Array.isArray(filesVal)) {
    for (const item of filesVal) {
      if (typeof item === "string" && item.trim().length > 0) {
        filePaths.push(item.trim())
      }
    }
  }

  return { commandText, filePaths }
}

/**
 * Checks whether a tool invocation inside an isolated Git worktree is safely confined to
 * `worktreeRoot` using `@openagentsinc/agent/delegates/worktreeConfinement.ts`.
 */
export function checkWorktreeToolConfinement(input: {
  readonly toolName: string
  readonly rawArgs: string
  readonly worktreeRoot: string
  readonly readOnlyMode?: boolean | undefined
}): { readonly safe: boolean; readonly reason?: string | undefined } {
  const targets = extractWorktreeToolTargets(input.toolName, input.rawArgs)
  const safe = isSafeWorktreeConfinedApproval({
    toolOrTitle: input.toolName,
    commandText: targets.commandText,
    filePaths: targets.filePaths,
    worktreeRoot: input.worktreeRoot,
    readOnlyMode: input.readOnlyMode
  })
  if (safe) {
    return { safe: true }
  }
  return {
    safe: false,
    reason: `Tool '${input.toolName}' targets a path or command outside isolated worktree '${input.worktreeRoot}' or contains a restricted external/destructive operation.`
  }
}

export { translateParentPathToWorktree, buildWorkerWorktreeNotice }
