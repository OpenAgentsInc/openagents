/**
 * Main-session Git worktree tools (`enter_worktree` & `exit_worktree`) for Psionic Code v0.2.
 *
 * Allows a main interactive or headless session to enter an isolated Git worktree,
 * switch the active session working directory cleanly, and exit with dirty-tree
 * safety checks before removing uncommitted files or unmerged commits.
 */
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  allocateUniqueWorktreeBranch,
  gitBranchRefExists,
  listCheckedOutWorktreeBranches,
  resolveGitRepoRoot
} from "../chat/worktreeIsolation.ts"
import type { WorkspaceTool, WorkspaceToolOutput } from "./workspaceTools.ts"

export const ENTER_WORKTREE_TOOL_NAME = "enter_worktree" as const
export const EXIT_WORKTREE_TOOL_NAME = "exit_worktree" as const

const GIT_CMD_TIMEOUT_MS = 15_000

export interface ActiveSessionWorktree {
  readonly name: string
  readonly originalCwd: string
  readonly repoRoot: string
  readonly baseHead: string
  readonly worktreePath: string
  readonly worktreeCwd: string
  readonly branchName?: string | undefined
  readonly createdBranch: boolean
  readonly tempBaseDir?: string | undefined
  readonly enteredAt: string
}

export interface WorktreeDirtyInspection {
  readonly dirty: boolean
  readonly hasUncommittedChanges: boolean
  readonly hasNewCommits: boolean
  readonly commitCount: number
  readonly statusLines: ReadonlyArray<string>
  readonly headSha: string
  readonly branchLabel: string
}

export interface EnterWorktreeInput {
  readonly name?: string | undefined
  readonly branch?: string | undefined
  readonly baseRef?: string | undefined
  readonly detach?: boolean | undefined
}

export type EnterWorktreeResult =
  | {
      readonly ok: true
      readonly worktree: ActiveSessionWorktree
    }
  | {
      readonly ok: false
      readonly error: string
    }

export type ExitWorktreeAction = "keep" | "remove"

export interface ExitWorktreeInput {
  readonly action?: ExitWorktreeAction | undefined
  readonly keep?: boolean | undefined
  readonly discard_changes?: boolean | undefined
  readonly discardChanges?: boolean | undefined
  readonly force?: boolean | undefined
}

export type ExitWorktreeResult =
  | {
      readonly ok: true
      readonly action: ExitWorktreeAction
      readonly worktreePath: string
      readonly restoredCwd: string
      readonly branchName?: string | undefined
      readonly removed: boolean
      readonly keptChanges: boolean
      readonly inspection: WorktreeDirtyInspection
    }
  | {
      readonly ok: false
      readonly refusedDirty?: boolean | undefined
      readonly error: string
      readonly worktreePath?: string | undefined
      readonly inspection?: WorktreeDirtyInspection | undefined
    }

export interface MainSessionWorktreeManagerOptions {
  /** Initial working directory of the session. */
  readonly initialCwd: string
  /** Optional dynamic getter for current session cwd (defaults to internal tracked cwd). */
  readonly getCwd?: (() => string) | undefined
  /** Optional directory where new worktrees should be created (defaults to temp dir). */
  readonly worktreesBaseDir?: string | undefined
  /** Callback invoked when entering or exiting a worktree changes the active session cwd. */
  readonly onCwdChange?: ((nextCwd: string, previousCwd: string) => void) | undefined
  /** Optional lifecycle callback when a worktree is created (for WorktreeCreate hook). */
  readonly onWorktreeCreate?: ((worktree: ActiveSessionWorktree) => void) | undefined
  /** Optional lifecycle callback when a worktree is exited (for WorktreeRemove hook). */
  readonly onWorktreeRemove?: (
    (info: {
      readonly worktree: ActiveSessionWorktree
      readonly removed: boolean
      readonly keptChanges: boolean
    }) => void
  ) | undefined
}

function canonicalizePath(targetPath: string): string {
  const abs = path.resolve(targetPath)
  try {
    return fs.realpathSync.native(abs)
  } catch {
    return abs
  }
}

function runGit(cwd: string, args: ReadonlyArray<string>): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    timeout: GIT_CMD_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "pipe"]
  }).trim()
}

function sanitizeWorktreeSlug(raw: string | undefined): string {
  const cleaned = (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  if (cleaned.length > 0) return cleaned
  const suffix = crypto.randomBytes(3).toString("hex")
  return `wt-${suffix}`
}

function sanitizeBranchName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._/-]+/g, "-")
    .replace(/^[-/]+|[-/]+$/g, "")
    .replace(/\/{2,}/g, "/")
    .replace(/\.\./g, "-")
  return cleaned.length > 0 ? cleaned : `psionic/wt-${crypto.randomBytes(3).toString("hex")}`
}

export function inspectWorktreeState(
  worktreePath: string,
  baseHead: string
): WorktreeDirtyInspection {
  let statusLines: ReadonlyArray<string> = []
  let headSha = baseHead
  let branchLabel = "detached"
  let commitCount = 0
  let gitInspectionFailed = false

  try {
    const insideWorkTree = runGit(worktreePath, ["rev-parse", "--is-inside-work-tree"])
    if (insideWorkTree !== "true") {
      gitInspectionFailed = true
      statusLines = [
        "[git-check-failed] Not inside a Git work tree — refusing to treat directory as clean"
      ]
    } else {
      const porcelain = runGit(worktreePath, ["status", "--porcelain"])
      statusLines = porcelain.length > 0 ? porcelain.split(/\r?\n/).filter((l) => l.length > 0) : []
    }
  } catch (err) {
    gitInspectionFailed = true
    const detail = err instanceof Error ? err.message.split(/\r?\n/)[0] : String(err)
    statusLines = [
      `[git-check-failed] Unable to verify git status (${detail}) — refusing to treat directory as clean`
    ]
  }

  try {
    headSha = runGit(worktreePath, ["rev-parse", "HEAD"]) || baseHead
  } catch {
    headSha = baseHead
  }

  try {
    const refName = runGit(worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"])
    branchLabel = refName && refName !== "HEAD" ? refName : `detached@${headSha.slice(0, 8)}`
  } catch {
    branchLabel = `detached@${headSha.slice(0, 8)}`
  }

  if (headSha !== baseHead) {
    try {
      const countStr = runGit(worktreePath, ["rev-list", "--count", `${baseHead}..HEAD`])
      const parsed = Number.parseInt(countStr, 10)
      commitCount = Number.isFinite(parsed) && parsed > 0 ? parsed : 1
    } catch {
      commitCount = 1
    }
  }

  const hasUncommittedChanges = gitInspectionFailed || statusLines.length > 0
  const hasNewCommits = commitCount > 0
  return {
    dirty: hasUncommittedChanges || hasNewCommits,
    hasUncommittedChanges,
    hasNewCommits,
    commitCount,
    statusLines,
    headSha,
    branchLabel
  }
}

export class MainSessionWorktreeManager {
  private currentCwd: string
  private readonly getCwdExternal: (() => string) | undefined
  private readonly worktreesBaseDir: string | undefined
  private readonly onCwdChange: ((nextCwd: string, previousCwd: string) => void) | undefined
  private readonly onWorktreeCreate: ((worktree: ActiveSessionWorktree) => void) | undefined
  private readonly onWorktreeRemove: MainSessionWorktreeManagerOptions["onWorktreeRemove"]
  private activeWorktree: ActiveSessionWorktree | undefined

  constructor(options: MainSessionWorktreeManagerOptions) {
    this.currentCwd = canonicalizePath(options.initialCwd)
    this.getCwdExternal = options.getCwd
    this.worktreesBaseDir = options.worktreesBaseDir
    this.onCwdChange = options.onCwdChange
    this.onWorktreeCreate = options.onWorktreeCreate
    this.onWorktreeRemove = options.onWorktreeRemove
  }

  getCurrentCwd(): string {
    return this.getCwdExternal ? canonicalizePath(this.getCwdExternal()) : this.currentCwd
  }

  getActiveWorktree(): ActiveSessionWorktree | undefined {
    return this.activeWorktree
  }

  isInWorktree(): boolean {
    return this.activeWorktree !== undefined
  }

  inspectActiveWorktree(): WorktreeDirtyInspection | undefined {
    if (!this.activeWorktree) return undefined
    return inspectWorktreeState(this.activeWorktree.worktreePath, this.activeWorktree.baseHead)
  }

  enter(input: EnterWorktreeInput = {}): EnterWorktreeResult {
    if (this.activeWorktree) {
      return {
        ok: false,
        error: `Session is already inside active worktree '${this.activeWorktree.name}' at '${this.activeWorktree.worktreePath}' (branch: ${this.activeWorktree.branchName ?? "detached"}). Call exit_worktree first.`
      }
    }

    const originalCwd = this.getCurrentCwd()
    const resolved = resolveGitRepoRoot(originalCwd)
    if (!resolved.ok) {
      return resolved
    }

    const { repoRoot, headSha } = resolved
    const name = sanitizeWorktreeSlug(input.name)
    const baseRef = input.baseRef?.trim() || "HEAD"
    let baseHead = headSha
    if (baseRef !== "HEAD") {
      try {
        baseHead = runGit(repoRoot, ["rev-parse", baseRef]) || headSha
      } catch (err) {
        const detail = err instanceof Error ? err.message.split("\n")[0] : String(err)
        return {
          ok: false,
          error: `Invalid baseRef '${baseRef}': ${detail}`
        }
      }
    }

    let tempBaseDir: string | undefined
    let rawWorktreePath: string
    if (this.worktreesBaseDir) {
      const baseDir = path.resolve(this.worktreesBaseDir)
      fs.mkdirSync(baseDir, { recursive: true })
      const candidate = path.join(baseDir, name)
      rawWorktreePath = fs.existsSync(candidate)
        ? path.join(baseDir, `${name}-${crypto.randomBytes(3).toString("hex")}`)
        : candidate
    } else {
      tempBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-session-wt-"))
      rawWorktreePath = path.join(tempBaseDir, name)
    }

    const detach = input.detach === true
    let branchName: string | undefined
    let createdBranch = false

    const allocateWorktreePath = (attempt: number): string => {
      if (this.worktreesBaseDir) {
        const baseDir = path.resolve(this.worktreesBaseDir)
        fs.mkdirSync(baseDir, { recursive: true })
        const candidate = path.join(baseDir, name)
        return attempt === 0 && !fs.existsSync(candidate)
          ? candidate
          : path.join(baseDir, `${name}-${crypto.randomBytes(3).toString("hex")}`)
      }
      if (!tempBaseDir) {
        tempBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-session-wt-"))
      }
      return attempt === 0
        ? path.join(tempBaseDir, name)
        : path.join(tempBaseDir, `${name}-${attempt}`)
    }

    rawWorktreePath = allocateWorktreePath(0)
    const requestedBranch = input.branch?.trim()
      ? sanitizeBranchName(input.branch)
      : sanitizeBranchName(`psionic/${name}`)

    let created = false
    let lastErr: unknown
    for (let attempt = 0; attempt < 6; attempt += 1) {
      rawWorktreePath = attempt === 0 ? rawWorktreePath : allocateWorktreePath(attempt)
      const gitArgs: Array<string> = ["worktree", "add"]
      if (detach) {
        gitArgs.push("--detach", rawWorktreePath, baseRef)
      } else {
        const checkedOut = listCheckedOutWorktreeBranches(repoRoot)
        const refExists = gitBranchRefExists(repoRoot, requestedBranch)
        if (
          attempt === 0 &&
          input.branch?.trim() &&
          refExists &&
          !checkedOut.has(requestedBranch)
        ) {
          gitArgs.push(rawWorktreePath, requestedBranch)
          branchName = requestedBranch
          createdBranch = false
        } else {
          const allocated = allocateUniqueWorktreeBranch(repoRoot, requestedBranch, attempt)
          const effectiveStartPoint =
            input.baseRef?.trim() || (refExists ? requestedBranch : baseRef)
          gitArgs.push("-b", allocated.branchName, rawWorktreePath, effectiveStartPoint)
          branchName = allocated.branchName
          createdBranch = true
        }
      }
      try {
        runGit(repoRoot, gitArgs)
        created = true
        break
      } catch (err) {
        lastErr = err
        try {
          fs.rmSync(rawWorktreePath, { recursive: true, force: true })
        } catch {
          // ignore partial directory cleanup
        }
        const msg = err instanceof Error ? err.message : String(err)
        if (detach || !/already used by worktree|already checked out|already exists/i.test(msg)) {
          break
        }
      }
    }

    if (!created) {
      if (tempBaseDir) {
        try {
          fs.rmSync(tempBaseDir, { recursive: true, force: true })
        } catch {
          // ignore cleanup failure
        }
      }
      const detail = lastErr instanceof Error ? lastErr.message.split("\n")[0] : String(lastErr)
      return {
        ok: false,
        error: `Failed to create git worktree at '${rawWorktreePath}': ${detail}`
      }
    }

    const worktreePath = canonicalizePath(rawWorktreePath)
    const relSubdir = path.relative(repoRoot, originalCwd)
    let worktreeCwd = worktreePath
    if (relSubdir.length > 0 && !relSubdir.startsWith("..") && !path.isAbsolute(relSubdir)) {
      const subCandidate = path.join(worktreePath, relSubdir)
      if (fs.existsSync(subCandidate) && fs.statSync(subCandidate).isDirectory()) {
        worktreeCwd = canonicalizePath(subCandidate)
      }
    }

    const worktree: ActiveSessionWorktree = {
      name,
      originalCwd,
      repoRoot,
      baseHead,
      worktreePath,
      worktreeCwd,
      ...(branchName !== undefined ? { branchName } : {}),
      createdBranch,
      ...(tempBaseDir !== undefined ? { tempBaseDir: canonicalizePath(tempBaseDir) } : {}),
      enteredAt: new Date().toISOString()
    }

    this.activeWorktree = worktree
    this.currentCwd = worktreeCwd
    this.onCwdChange?.(worktreeCwd, originalCwd)
    this.onWorktreeCreate?.(worktree)

    return { ok: true, worktree }
  }

  exit(input: ExitWorktreeInput = {}): ExitWorktreeResult {
    const active = this.activeWorktree
    if (!active) {
      return {
        ok: false,
        error: "Session is not currently inside a managed worktree. Call enter_worktree first."
      }
    }

    const action: ExitWorktreeAction =
      input.action === "keep" || input.keep === true ? "keep" : "remove"
    const discardChanges =
      input.discard_changes === true || input.discardChanges === true || input.force === true
    const inspection = inspectWorktreeState(active.worktreePath, active.baseHead)

    if (action === "remove" && inspection.dirty && !discardChanges) {
      const reasons: Array<string> = []
      if (inspection.hasUncommittedChanges) {
        reasons.push(
          `${inspection.statusLines.length} uncommitted file(s): ${inspection.statusLines.slice(0, 5).join(", ")}`
        )
      }
      if (inspection.hasNewCommits) {
        reasons.push(`${inspection.commitCount} new commit(s) above ${active.baseHead.slice(0, 8)}`)
      }
      return {
        ok: false,
        refusedDirty: true,
        worktreePath: active.worktreePath,
        inspection,
        error: `Refused to remove dirty worktree '${active.worktreePath}' (${reasons.join("; ")}). Re-run exit_worktree with action='keep' to preserve your work, or discard_changes=true to permanently discard changes and remove the worktree.`
      }
    }

    const previousCwd = this.getCurrentCwd()
    const restoredCwd = active.originalCwd

    if (action === "keep") {
      this.activeWorktree = undefined
      this.currentCwd = restoredCwd
      this.onCwdChange?.(restoredCwd, previousCwd)
      this.onWorktreeRemove?.({
        worktree: active,
        removed: false,
        keptChanges: true
      })
      return {
        ok: true,
        action: "keep",
        worktreePath: active.worktreePath,
        restoredCwd,
        ...(active.branchName !== undefined ? { branchName: active.branchName } : {}),
        removed: false,
        keptChanges: true,
        inspection
      }
    }

    // Remove the worktree cleanly
    let removed = false
    try {
      runGit(active.repoRoot, ["worktree", "remove", "--force", active.worktreePath])
      removed = true
    } catch {
      try {
        fs.rmSync(active.worktreePath, { recursive: true, force: true })
        runGit(active.repoRoot, ["worktree", "prune"])
        removed = !fs.existsSync(active.worktreePath)
      } catch {
        removed = !fs.existsSync(active.worktreePath)
      }
    }

    if (removed && active.createdBranch && active.branchName) {
      try {
        runGit(active.repoRoot, ["branch", "-D", active.branchName])
      } catch {
        // Ignore if branch was already deleted or checked out elsewhere
      }
    }

    if (removed && active.tempBaseDir) {
      try {
        fs.rmSync(active.tempBaseDir, { recursive: true, force: true })
      } catch {
        // Ignore temp dir cleanup errors
      }
    }

    this.activeWorktree = undefined
    this.currentCwd = restoredCwd
    this.onCwdChange?.(restoredCwd, previousCwd)
    this.onWorktreeRemove?.({
      worktree: active,
      removed,
      keptChanges: false
    })

    return {
      ok: true,
      action: "remove",
      worktreePath: active.worktreePath,
      restoredCwd,
      ...(active.branchName !== undefined ? { branchName: active.branchName } : {}),
      removed,
      keptChanges: false,
      inspection
    }
  }
}

const EnterWorktreeArgsSchema = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  branch: Schema.optionalKey(Schema.String),
  baseRef: Schema.optionalKey(Schema.String),
  base_ref: Schema.optionalKey(Schema.String),
  detach: Schema.optionalKey(Schema.Boolean)
})
const EnterWorktreeArgsJson = Schema.fromJsonString(EnterWorktreeArgsSchema)

const ExitWorktreeArgsSchema = Schema.Struct({
  action: Schema.optionalKey(Schema.Literals(["keep", "remove"])),
  keep: Schema.optionalKey(Schema.Boolean),
  discard_changes: Schema.optionalKey(Schema.Boolean),
  discardChanges: Schema.optionalKey(Schema.Boolean),
  force: Schema.optionalKey(Schema.Boolean)
})
const ExitWorktreeArgsJson = Schema.fromJsonString(ExitWorktreeArgsSchema)

export function createEnterWorktreeTool(manager: MainSessionWorktreeManager): WorkspaceTool {
  return {
    name: ENTER_WORKTREE_TOOL_NAME,
    description:
      "Create and enter an isolated Git worktree for the current session so edits, builds, and tests happen on a separate branch/checkout without modifying the main working tree.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Optional short slug name for the worktree directory and branch (e.g. 'fix-parser')."
        },
        branch: {
          type: "string",
          description: "Optional Git branch name to create or check out in the new worktree."
        },
        base_ref: {
          type: "string",
          description: "Optional Git commit/branch/tag ref to branch from (defaults to HEAD)."
        },
        detach: {
          type: "boolean",
          description: "Optional: create a detached HEAD worktree instead of creating a branch."
        }
      },
      required: []
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(EnterWorktreeArgsSchema)(input ?? {})
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          error:
            "Invalid arguments for enter_worktree: expected optional { name?, branch?, base_ref?, detach? }."
        }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(EnterWorktreeArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      return decoded.value.name ?? decoded.value.branch ?? ""
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(EnterWorktreeArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content:
              "Invalid arguments for enter_worktree: expected optional { name?, branch?, base_ref?, detach? }."
          }
        }
        const v = decoded.value
        const res = manager.enter({
          name: v.name,
          branch: v.branch,
          baseRef: v.baseRef ?? v.base_ref,
          detach: v.detach
        })
        if (!res.ok) {
          return {
            ok: false,
            preview: "enter_worktree failed",
            content: res.error
          }
        }
        const wt = res.worktree
        return {
          ok: true,
          preview: `${wt.name}${wt.branchName ? ` (${wt.branchName})` : " (detached)"}`,
          content: JSON.stringify({
            ok: true,
            name: wt.name,
            worktreePath: wt.worktreePath,
            cwd: wt.worktreeCwd,
            originalCwd: wt.originalCwd,
            repoRoot: wt.repoRoot,
            baseHead: wt.baseHead,
            branch: wt.branchName ?? null,
            createdBranch: wt.createdBranch
          })
        }
      })
  }
}

export function createExitWorktreeTool(manager: MainSessionWorktreeManager): WorkspaceTool {
  return {
    name: EXIT_WORKTREE_TOOL_NAME,
    description:
      "Exit the active session Git worktree and restore the original working directory. Refuses to remove a worktree with uncommitted changes or new commits unless `action: 'keep'` or `discard_changes: true` is explicitly passed.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["keep", "remove"],
          description: "'keep' preserves the worktree and branch on disk; 'remove' deletes it (default)."
        },
        discard_changes: {
          type: "boolean",
          description:
            "Set to true to force removal of a dirty worktree with uncommitted changes or new commits."
        },
        force: {
          type: "boolean",
          description: "Alias for discard_changes when removing a dirty worktree."
        }
      },
      required: []
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: true,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => true,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(ExitWorktreeArgsSchema)(input ?? {})
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          error:
            "Invalid arguments for exit_worktree: expected optional { action?: 'keep'|'remove', discard_changes?: boolean, force?: boolean }."
        }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(ExitWorktreeArgsJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const action = decoded.value.action ?? (decoded.value.keep ? "keep" : "remove")
      const discard = decoded.value.discard_changes || decoded.value.discardChanges || decoded.value.force
      return discard ? `${action} (discard)` : action
    },
    executeRaw: (rawArgs): Effect.Effect<WorkspaceToolOutput> =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(ExitWorktreeArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content:
              "Invalid arguments for exit_worktree: expected optional { action?: 'keep'|'remove', discard_changes?: boolean }."
          }
        }
        const res = manager.exit(decoded.value)
        if (!res.ok) {
          return {
            ok: false,
            preview: res.refusedDirty ? "dirty worktree refused" : "exit_worktree failed",
            content: JSON.stringify({
              ok: false,
              refusedDirty: res.refusedDirty === true,
              error: res.error,
              ...(res.worktreePath ? { worktreePath: res.worktreePath } : {}),
              ...(res.inspection
                ? {
                    dirtyFiles: res.inspection.statusLines.length,
                    newCommits: res.inspection.commitCount,
                    statusLines: res.inspection.statusLines.slice(0, 20)
                  }
                : {})
            })
          }
        }
        return {
          ok: true,
          preview:
            res.action === "keep"
              ? `kept ${path.basename(res.worktreePath)}`
              : `removed ${path.basename(res.worktreePath)}`,
          content: JSON.stringify({
            ok: true,
            action: res.action,
            removed: res.removed,
            keptChanges: res.keptChanges,
            worktreePath: res.worktreePath,
            restoredCwd: res.restoredCwd,
            branch: res.branchName ?? null,
            dirty: res.inspection.dirty,
            commitCount: res.inspection.commitCount
          })
        }
      })
  }
}

export function createWorktreeTools(
  managerOrOptions: MainSessionWorktreeManager | MainSessionWorktreeManagerOptions
): {
  readonly manager: MainSessionWorktreeManager
  readonly tools: ReadonlyArray<WorkspaceTool>
} {
  const manager =
    managerOrOptions instanceof MainSessionWorktreeManager
      ? managerOrOptions
      : new MainSessionWorktreeManager(managerOrOptions)
  return {
    manager,
    tools: [createEnterWorktreeTool(manager), createExitWorktreeTool(manager)]
  }
}
