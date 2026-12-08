import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, FileSystem, Option, Path, Schema } from "effect"

const JsonUnknownSchema = Schema.fromJsonString(Schema.Unknown)
const decodeJsonUnknownOption = Schema.decodeUnknownOption(JsonUnknownSchema)

/**
 * Pure zero-dependency helpers for isolated per-thread Git worktrees on
 * connected desktop hosts (`oa-desktop worktree`, WP-B).
 *
 * Security invariants:
 *   1. Strict allowlist validation for `threadId`, `branch`, `baseRef`, and `repo`
 *      (zero `..`, path separators, leading `-`, whitespace, or shell metacharacters).
 *   2. Deterministic path layout strictly under `~/.openagents/worktrees/<threadId>/<repoDir>`.
 *   3. Canonical `realpath` + `path.relative` containment verification ensuring
 *      worktrees can never escape `worktreeRoot` or mutate the user's main checkout.
 *   4. Structured `__oa_worktree__ <json>` wire encoding/parsing matching `__oa_chats__`.
 */

export const DESKTOP_WORKTREE_COMMAND_PREFIX = "__oa_worktree__ "
export const DESKTOP_WORKTREE_CAPABILITY = "worktree_iso"
export const DEFAULT_WORKTREE_BASE_REF = "main"
export const MAX_WORKTREE_LIST_ITEMS = 100

const THREAD_ID_RE = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{3,63}$/
const BRANCH_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/
const REPO_SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/

export type DesktopWorktreeErrorCode =
  | "invalid_request"
  | "invalid_thread_id"
  | "invalid_branch"
  | "invalid_base_ref"
  | "invalid_repo"
  | "outside_worktree_root"
  | "repo_not_found"
  | "not_found"
  | "ambiguous_worktree"
  | "git_error"

export interface DesktopWorktreeEnsureRequest {
  readonly action: "ensure"
  readonly repo: string
  readonly branch: string
  readonly threadId: string
  readonly baseRef?: string | undefined
}

export interface DesktopWorktreeListRequest {
  readonly action: "list"
  readonly threadId?: string | undefined
}

export interface DesktopWorktreeStatusRequest {
  readonly action: "status"
  readonly threadId: string
  readonly repo?: string | undefined
}

export interface DesktopWorktreeRemoveRequest {
  readonly action: "remove"
  readonly threadId: string
  readonly repo?: string | undefined
}

export type DesktopWorktreeRequest =
  | DesktopWorktreeEnsureRequest
  | DesktopWorktreeListRequest
  | DesktopWorktreeStatusRequest
  | DesktopWorktreeRemoveRequest

export interface DesktopWorktreeEntry {
  readonly threadId: string
  readonly repo: string
  readonly repoDir: string
  readonly baseRepo: string
  readonly worktreePath: string
  readonly branch: string
  readonly head: string
  readonly dirty: boolean
  readonly updatedAtMs: number
}

export interface DesktopWorktreeEnsureResponse {
  readonly ok: true
  readonly action: "ensure"
  readonly threadId: string
  readonly repo: string
  readonly repoDir: string
  readonly baseRepo: string
  readonly worktreePath: string
  readonly branch: string
  readonly baseRef: string
  readonly startPoint: string
  readonly head: string
  readonly created: boolean
  readonly reused: boolean
  readonly fetched: boolean
  readonly coaxBinLinked: boolean
}

export interface DesktopWorktreeListResponse {
  readonly ok: true
  readonly action: "list"
  readonly worktreeRoot: string
  readonly worktrees: ReadonlyArray<DesktopWorktreeEntry>
}

export interface DesktopWorktreeStatusResponse {
  readonly ok: true
  readonly action: "status"
  readonly threadId: string
  readonly repo: string
  readonly repoDir: string
  readonly baseRepo: string
  readonly worktreePath: string
  readonly branch: string
  readonly head: string
  readonly dirty: boolean
  readonly status: string
}

export interface DesktopWorktreeRemovedItem {
  readonly repoDir: string
  readonly worktreePath: string
  readonly baseRepo: string
}

export interface DesktopWorktreeRemoveResponse {
  readonly ok: true
  readonly action: "remove"
  readonly threadId: string
  readonly removed: ReadonlyArray<DesktopWorktreeRemovedItem>
  readonly removedThreadDir: boolean
}

export interface DesktopWorktreeErrorResponse {
  readonly ok: false
  readonly code: DesktopWorktreeErrorCode
  readonly error: string
}

export type DesktopWorktreeResponse =
  | DesktopWorktreeEnsureResponse
  | DesktopWorktreeListResponse
  | DesktopWorktreeStatusResponse
  | DesktopWorktreeRemoveResponse
  | DesktopWorktreeErrorResponse

/**
 * Validates a thread identifier for use as a worktree directory component.
 * Accepts UUIDs and `[a-zA-Z0-9_-]{4,64}` without leading `-`, `..`, or separators.
 */
export const isValidWorktreeThreadId = (raw: unknown): raw is string => {
  if (typeof raw !== "string") return false
  if (raw !== raw.trim()) return false
  if (!THREAD_ID_RE.test(raw)) return false
  if (raw.includes("..") || raw.includes("/") || raw.includes("\\")) return false
  return true
}

/**
 * Validates a git branch / baseRef name strictly (no leading `-`, no `..`,
 * no `//`, no `@{`, no whitespace or shell metacharacters, no `.lock` suffix).
 */
export const isValidWorktreeBranchName = (raw: unknown): raw is string => {
  if (typeof raw !== "string") return false
  if (raw !== raw.trim()) return false
  if (!BRANCH_NAME_RE.test(raw)) return false
  if (raw === "HEAD") return false
  if (raw.includes("..") || raw.includes("//") || raw.includes("@{")) return false
  if (raw.endsWith("/") || raw.endsWith(".") || raw.endsWith(".lock")) return false
  const parts = raw.split("/")
  for (const part of parts) {
    if (!part) return false
    if (part.startsWith(".") || part.startsWith("-") || part.endsWith(".") || part.endsWith(".lock")) {
      return false
    }
  }
  return true
}

/**
 * Validates and normalizes a GitHub `owner/repo` slug (preserving dots inside
 * repo names like `OpenAgentsInc/openagents.com`, rejecting traversal/shell chars).
 */
export const parseWorktreeRepoSlug = (
  raw: unknown
):
  | { readonly ok: true; readonly owner: string; readonly repo: string; readonly slug: string; readonly repoDir: string }
  | { readonly ok: false; readonly error: string } => {
  if (typeof raw !== "string") {
    return { ok: false, error: "Repository slug must be a string in 'owner/repo' format." }
  }
  const trimmed = raw.trim()
  if (!trimmed || trimmed !== raw) {
    return { ok: false, error: "Repository slug must not have leading or trailing whitespace." }
  }
  if (trimmed.includes("\\") || trimmed.includes("..")) {
    return { ok: false, error: `Invalid repository slug "${raw}": illegal path sequence.` }
  }
  const slashIdx = trimmed.indexOf("/")
  if (slashIdx <= 0 || slashIdx !== trimmed.lastIndexOf("/")) {
    return { ok: false, error: `Invalid repository slug "${raw}": expected 'owner/repo'.` }
  }
  const owner = trimmed.slice(0, slashIdx)
  const repo = trimmed.slice(slashIdx + 1)
  if (!REPO_SEGMENT_RE.test(owner) || !REPO_SEGMENT_RE.test(repo)) {
    return { ok: false, error: `Invalid repository slug "${raw}": illegal characters.` }
  }
  if (owner.endsWith(".") || repo.endsWith(".") || repo.endsWith(".git")) {
    return { ok: false, error: `Invalid repository slug "${raw}": must not end with '.' or '.git'.` }
  }
  const normalizedOwner = owner.toLowerCase()
  const normalizedRepo = repo.toLowerCase()
  return {
    ok: true,
    owner: normalizedOwner,
    repo: normalizedRepo,
    slug: `${normalizedOwner}/${normalizedRepo}`,
    repoDir: normalizedRepo
  }
}

export const isValidWorktreeRepoSlug = (raw: unknown): raw is string =>
  parseWorktreeRepoSlug(raw).ok

/**
 * Returns the default root directory for managed desktop git worktrees:
 * `~/.openagents/worktrees`.
 */
export const getDefaultWorktreeRoot = (homeDir: string = os.homedir()): string =>
  path.join(homeDir, ".openagents", "worktrees")

/**
 * Resolves a path to its canonical realpath by resolving the deepest existing
 * ancestor via `fs.realpathSync` and re-joining any not-yet-created suffix segments.
 */
export const resolveCanonicalPath = (targetPath: string): string => {
  const abs = path.resolve(targetPath)
  const suffix: Array<string> = []
  let current = abs
  while (true) {
    try {
      const real = fs.realpathSync(current)
      return suffix.length === 0 ? real : path.join(real, ...suffix.reverse())
    } catch {
      const parent = path.dirname(current)
      if (parent === current) {
        return abs
      }
      suffix.push(path.basename(current))
      current = parent
    }
  }
}

/**
 * Strictly verifies that `candidatePath` is inside (and not equal to) `worktreeRoot`
 * after canonical realpath resolution and `path.relative` verification.
 */
export const checkWorktreeContainment = (
  candidatePath: string,
  worktreeRoot: string,
  opts?: { readonly requireExisting?: boolean | undefined }
): {
  readonly ok: boolean
  readonly canonicalRoot: string
  readonly canonicalTarget: string
  readonly reason?: string | undefined
} => {
  const canonicalRoot = resolveCanonicalPath(worktreeRoot)
  let canonicalTarget: string
  if (opts?.requireExisting) {
    try {
      canonicalTarget = fs.realpathSync(path.resolve(candidatePath))
    } catch {
      return {
        ok: false,
        canonicalRoot,
        canonicalTarget: "",
        reason: "Target path does not exist."
      }
    }
  } else {
    canonicalTarget = resolveCanonicalPath(candidatePath)
  }

  const rel = path.relative(canonicalRoot, canonicalTarget)
  if (!rel || rel === "." || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return {
      ok: false,
      canonicalRoot,
      canonicalTarget,
      reason: `Path "${candidatePath}" escapes managed worktree root "${canonicalRoot}".`
    }
  }
  return { ok: true, canonicalRoot, canonicalTarget }
}

/**
 * Verifies that a worktree path neither equals, contains, nor sits inside any
 * main workspace checkout root.
 */
export const isDisjointFromMainCheckouts = (
  worktreePath: string,
  mainWorkspaceRoots: ReadonlyArray<string>
): boolean => {
  const canonicalWt = resolveCanonicalPath(worktreePath)
  for (const root of mainWorkspaceRoots) {
    const canonicalMain = resolveCanonicalPath(root)
    if (canonicalWt === canonicalMain) return false
    const relWtInMain = path.relative(canonicalMain, canonicalWt)
    if (relWtInMain && !relWtInMain.startsWith("..") && !path.isAbsolute(relWtInMain)) {
      return false
    }
    const relMainInWt = path.relative(canonicalWt, canonicalMain)
    if (relMainInWt && !relMainInWt.startsWith("..") && !path.isAbsolute(relMainInWt)) {
      return false
    }
  }
  return true
}

/**
 * Deterministically builds and validates `<worktreeRoot>/<safeThreadId>/<repoDir>`.
 */
export const buildDesktopWorktreePath = (params: {
  readonly threadId: string
  readonly repoSlug: string
  readonly worktreeRoot?: string | undefined
}):
  | {
      readonly ok: true
      readonly worktreeRoot: string
      readonly threadDir: string
      readonly worktreePath: string
      readonly repoDir: string
      readonly normalizedRepo: string
    }
  | { readonly ok: false; readonly code: DesktopWorktreeErrorCode; readonly error: string } => {
  if (!isValidWorktreeThreadId(params.threadId)) {
    return {
      ok: false,
      code: "invalid_thread_id",
      error: `Invalid threadId "${String(params.threadId ?? "")}": must match UUID or [a-zA-Z0-9_-]{4,64} without leading '-' or path traversal.`
    }
  }
  const parsedRepo = parseWorktreeRepoSlug(params.repoSlug)
  if (!parsedRepo.ok) {
    return { ok: false, code: "invalid_repo", error: parsedRepo.error }
  }

  const worktreeRoot = resolveCanonicalPath(params.worktreeRoot ?? getDefaultWorktreeRoot())
  const threadDir = path.join(worktreeRoot, params.threadId)
  const worktreePath = path.join(threadDir, parsedRepo.repoDir)

  const threadCheck = checkWorktreeContainment(threadDir, worktreeRoot)
  if (!threadCheck.ok) {
    return {
      ok: false,
      code: "outside_worktree_root",
      error: threadCheck.reason ?? "Thread directory escapes managed worktree root."
    }
  }
  const wtCheck = checkWorktreeContainment(worktreePath, worktreeRoot)
  if (!wtCheck.ok) {
    return {
      ok: false,
      code: "outside_worktree_root",
      error: wtCheck.reason ?? "Worktree path escapes managed worktree root."
    }
  }

  return {
    ok: true,
    worktreeRoot,
    threadDir: threadCheck.canonicalTarget,
    worktreePath: wtCheck.canonicalTarget,
    repoDir: parsedRepo.repoDir,
    normalizedRepo: parsedRepo.slug
  }
}

/**
 * Encodes a validated `__oa_worktree__ <json>` command string matching `__oa_chats__`.
 */
export const encodeDesktopWorktreeCommand = (request: DesktopWorktreeRequest): string =>
  `${DESKTOP_WORKTREE_COMMAND_PREFIX}${JSON.stringify(request)}`

/**
 * Parses and strictly validates an `__oa_worktree__ <json>` command string.
 */
export const parseDesktopWorktreeCommand = (
  command: string
):
  | { readonly ok: true; readonly request: DesktopWorktreeRequest }
  | { readonly ok: false; readonly code: DesktopWorktreeErrorCode; readonly error: string } => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_WORKTREE_COMMAND_PREFIX)) {
    return { ok: false, code: "invalid_request", error: "Not a desktop worktree command." }
  }
  const rawJson = command.slice(DESKTOP_WORKTREE_COMMAND_PREFIX.length).trim()
  if (!rawJson) {
    return { ok: false, code: "invalid_request", error: "Missing JSON payload for desktop worktree request." }
  }
  const parsedOpt = decodeJsonUnknownOption(rawJson)
  if (Option.isNone(parsedOpt)) {
    return { ok: false, code: "invalid_request", error: "Malformed JSON payload for desktop worktree request." }
  }
  const parsed = parsedOpt.value
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, code: "invalid_request", error: "Desktop worktree payload must be a JSON object." }
  }
  const rec = parsed as Record<string, unknown>
  const action = rec["action"]

  if (action === "ensure") {
    const rawThreadId = typeof rec["threadId"] === "string" ? rec["threadId"].trim() : ""
    if (!isValidWorktreeThreadId(rawThreadId)) {
      return {
        ok: false,
        code: "invalid_thread_id",
        error: `Invalid threadId "${rawThreadId}": expected UUID or [a-zA-Z0-9_-]{4,64} without leading '-' or path separators.`
      }
    }
    const rawRepo = typeof rec["repo"] === "string" ? rec["repo"].trim() : ""
    const parsedRepo = parseWorktreeRepoSlug(rawRepo)
    if (!parsedRepo.ok) {
      return { ok: false, code: "invalid_repo", error: parsedRepo.error }
    }
    const rawBranch = typeof rec["branch"] === "string" ? rec["branch"].trim() : ""
    if (!isValidWorktreeBranchName(rawBranch)) {
      return {
        ok: false,
        code: "invalid_branch",
        error: `Invalid branch name "${rawBranch}": unsafe git ref or illegal characters.`
      }
    }
    const rawBaseRef =
      typeof rec["baseRef"] === "string" && rec["baseRef"].trim().length > 0
        ? rec["baseRef"].trim()
        : undefined
    if (rawBaseRef !== undefined && !isValidWorktreeBranchName(rawBaseRef)) {
      return {
        ok: false,
        code: "invalid_base_ref",
        error: `Invalid baseRef "${rawBaseRef}": unsafe git ref or illegal characters.`
      }
    }
    return {
      ok: true,
      request: {
        action: "ensure",
        repo: parsedRepo.slug,
        branch: rawBranch,
        threadId: rawThreadId,
        ...(rawBaseRef !== undefined ? { baseRef: rawBaseRef } : {})
      }
    }
  }

  if (action === "list") {
    const rawThreadId =
      typeof rec["threadId"] === "string" && rec["threadId"].trim().length > 0
        ? rec["threadId"].trim()
        : undefined
    if (rawThreadId !== undefined && !isValidWorktreeThreadId(rawThreadId)) {
      return {
        ok: false,
        code: "invalid_thread_id",
        error: `Invalid threadId "${rawThreadId}": expected UUID or [a-zA-Z0-9_-]{4,64}.`
      }
    }
    return {
      ok: true,
      request: {
        action: "list",
        ...(rawThreadId !== undefined ? { threadId: rawThreadId } : {})
      }
    }
  }

  if (action === "status" || action === "remove") {
    const rawThreadId = typeof rec["threadId"] === "string" ? rec["threadId"].trim() : ""
    if (!isValidWorktreeThreadId(rawThreadId)) {
      return {
        ok: false,
        code: "invalid_thread_id",
        error: `Invalid threadId "${rawThreadId}": expected UUID or [a-zA-Z0-9_-]{4,64}.`
      }
    }
    const rawRepo =
      typeof rec["repo"] === "string" && rec["repo"].trim().length > 0
        ? rec["repo"].trim()
        : undefined
    let normalizedRepo: string | undefined = undefined
    if (rawRepo !== undefined) {
      const parsedRepo = parseWorktreeRepoSlug(rawRepo)
      if (!parsedRepo.ok) {
        return { ok: false, code: "invalid_repo", error: parsedRepo.error }
      }
      normalizedRepo = parsedRepo.slug
    }
    return {
      ok: true,
      request: {
        action,
        threadId: rawThreadId,
        ...(normalizedRepo !== undefined ? { repo: normalizedRepo } : {})
      }
    }
  }

  return {
    ok: false,
    code: "invalid_request",
    error: `Unsupported desktop worktree action: ${String(action ?? "")}`
  }
}

/**
 * Effect `FileSystem` + `Path` counterpart of `resolveCanonicalPath` (zero blocking `fs.*Sync`).
 */
export const resolveCanonicalPathEffect = (
  targetPath: string
): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const pathService = yield* Path.Path
    const abs = pathService.resolve(targetPath)
    const suffix: Array<string> = []
    let current = abs
    while (true) {
      const resolved = yield* fileSystem.realPath(current).pipe(Effect.option)
      if (Option.isSome(resolved)) {
        return suffix.length === 0 ? resolved.value : pathService.join(resolved.value, ...suffix.reverse())
      }
      const parent = pathService.dirname(current)
      if (parent === current) {
        return abs
      }
      suffix.push(pathService.basename(current))
      current = parent
    }
  })

/**
 * Effect `FileSystem` + `Path` counterpart of `checkWorktreeContainment` (zero blocking `fs.*Sync`).
 */
export const checkWorktreeContainmentEffect = (
  candidatePath: string,
  worktreeRoot: string,
  opts?: { readonly requireExisting?: boolean | undefined }
): Effect.Effect<
  {
    readonly ok: boolean
    readonly canonicalRoot: string
    readonly canonicalTarget: string
    readonly reason?: string | undefined
  },
  never,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const pathService = yield* Path.Path
    const canonicalRoot = yield* resolveCanonicalPathEffect(worktreeRoot)
    let canonicalTarget: string
    if (opts?.requireExisting) {
      const existing = yield* fileSystem
        .realPath(pathService.resolve(candidatePath))
        .pipe(Effect.option)
      if (Option.isNone(existing)) {
        return {
          ok: false,
          canonicalRoot,
          canonicalTarget: "",
          reason: "Target path does not exist."
        }
      }
      canonicalTarget = existing.value
    } else {
      canonicalTarget = yield* resolveCanonicalPathEffect(candidatePath)
    }

    const rel = pathService.relative(canonicalRoot, canonicalTarget)
    if (
      !rel ||
      rel === "." ||
      rel === ".." ||
      rel.startsWith(`..${pathService.sep}`) ||
      pathService.isAbsolute(rel)
    ) {
      return {
        ok: false,
        canonicalRoot,
        canonicalTarget,
        reason: `Path "${candidatePath}" escapes managed worktree root "${canonicalRoot}".`
      }
    }
    return { ok: true, canonicalRoot, canonicalTarget }
  })

/**
 * Effect `FileSystem` + `Path` counterpart of `isDisjointFromMainCheckouts` (zero blocking `fs.*Sync`).
 */
export const isDisjointFromMainCheckoutsEffect = (
  worktreePath: string,
  mainWorkspaceRoots: ReadonlyArray<string>
): Effect.Effect<boolean, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const pathService = yield* Path.Path
    const canonicalWt = yield* resolveCanonicalPathEffect(worktreePath)
    for (const root of mainWorkspaceRoots) {
      const canonicalMain = yield* resolveCanonicalPathEffect(root)
      if (canonicalWt === canonicalMain) return false
      const relWtInMain = pathService.relative(canonicalMain, canonicalWt)
      if (relWtInMain && !relWtInMain.startsWith("..") && !pathService.isAbsolute(relWtInMain)) {
        return false
      }
      const relMainInWt = pathService.relative(canonicalWt, canonicalMain)
      if (relMainInWt && !relMainInWt.startsWith("..") && !pathService.isAbsolute(relMainInWt)) {
        return false
      }
    }
    return true
  })

/**
 * Effect `FileSystem` + `Path` counterpart of `buildDesktopWorktreePath` (zero blocking `fs.*Sync`).
 */
export const buildDesktopWorktreePathEffect = (params: {
  readonly threadId: string
  readonly repoSlug: string
  readonly worktreeRoot?: string | undefined
}): Effect.Effect<
  | {
      readonly ok: true
      readonly worktreeRoot: string
      readonly threadDir: string
      readonly worktreePath: string
      readonly repoDir: string
      readonly normalizedRepo: string
    }
  | { readonly ok: false; readonly code: DesktopWorktreeErrorCode; readonly error: string },
  never,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const pathService = yield* Path.Path
    if (!isValidWorktreeThreadId(params.threadId)) {
      return {
        ok: false as const,
        code: "invalid_thread_id" as const,
        error: `Invalid threadId "${String(params.threadId ?? "")}": must match UUID or [a-zA-Z0-9_-]{4,64} without leading '-' or path traversal.`
      }
    }
    const parsedRepo = parseWorktreeRepoSlug(params.repoSlug)
    if (!parsedRepo.ok) {
      return { ok: false as const, code: "invalid_repo" as const, error: parsedRepo.error }
    }
    const worktreeRoot = yield* resolveCanonicalPathEffect(
      params.worktreeRoot ?? getDefaultWorktreeRoot()
    )
    const threadDir = pathService.join(worktreeRoot, params.threadId)
    const worktreePath = pathService.join(threadDir, parsedRepo.repoDir)

    const threadCheck = yield* checkWorktreeContainmentEffect(threadDir, worktreeRoot)
    if (!threadCheck.ok) {
      return {
        ok: false as const,
        code: "outside_worktree_root" as const,
        error: threadCheck.reason ?? "Thread directory escapes managed worktree root."
      }
    }
    const wtCheck = yield* checkWorktreeContainmentEffect(worktreePath, worktreeRoot)
    if (!wtCheck.ok) {
      return {
        ok: false as const,
        code: "outside_worktree_root" as const,
        error: wtCheck.reason ?? "Worktree path escapes managed worktree root."
      }
    }
    return {
      ok: true as const,
      worktreeRoot,
      threadDir: threadCheck.canonicalTarget,
      worktreePath: wtCheck.canonicalTarget,
      repoDir: parsedRepo.repoDir,
      normalizedRepo: parsedRepo.slug
    }
  })
