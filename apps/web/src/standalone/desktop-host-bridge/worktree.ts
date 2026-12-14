// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: worktree, #14322).
import { execFile } from "node:child_process"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { isObj } from "./bridge-types.ts"
import {
  DESKTOP_WORKTREE_COMMAND_PREFIX,
  WORKTREE_DEFAULT_BASE_REF,
  WORKTREE_FETCH_TIMEOUT_MS,
  WORKTREE_GIT_TIMEOUT_MS,
  buildSanitizedDesktopChildEnv,
  discoverLocalRepos,
  isRealPathAllowed,
  parseGitHubSlugFromGitConfig
} from "./constants-and-env.ts"

const WORKTREE_THREAD_ID_RE = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{3,63}$/

const WORKTREE_BRANCH_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/

const WORKTREE_REPO_SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/

export interface WorktreeOptions {
  readonly worktreeRoot?: unknown
}

export type ParsedWorktreeRepoSlug =
  | {
      readonly ok: false
      readonly error: string
    }
  | {
      readonly ok: true
      readonly owner: string
      readonly repo: string
      readonly slug: string
      readonly repoDir: string
    }

export interface ManagedWorktreeContainmentResult {
  readonly ok: boolean
  readonly canonicalRoot: string
  readonly canonicalTarget: string
  readonly reason?: string | undefined
}

export interface GitExecResult {
  readonly ok: boolean
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

export type ExecGitOptions =
  | number
  | {
      readonly cwd?: string | undefined
      readonly timeoutMs?: number | undefined
    }

export interface ManagedWorktreeSummary {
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

interface ManagedWorktreeInspection extends ManagedWorktreeSummary {
  readonly status: string
}

export interface DesktopWorktreeHandlerOptions {
  readonly realRoots?: ReadonlyArray<string> | undefined
  readonly worktreeOpts?: WorktreeOptions | undefined
  readonly onAdmitWorktree?: ((wtPath: string) => void) | undefined
  readonly onRevokeWorktree?: ((wtPath: string) => void) | undefined
}

export type DesktopWorktreeResponse =
  | {
      readonly ok: false
      readonly code: string
      readonly error: string
      readonly worktreePath?: undefined
      readonly repoDir?: undefined
    }
  | {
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
      readonly code?: undefined
      readonly error?: undefined
    }
  | {
      readonly ok: true
      readonly action: "list"
      readonly worktreeRoot: string
      readonly worktrees: ReadonlyArray<ManagedWorktreeSummary>
      readonly worktreePath?: undefined
      readonly repoDir?: undefined
      readonly code?: undefined
      readonly error?: undefined
    }
  | {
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
      readonly code?: undefined
      readonly error?: undefined
    }
  | {
      readonly ok: true
      readonly action: "remove"
      readonly threadId: string
      readonly removed: ReadonlyArray<{
        readonly repoDir: string
        readonly worktreePath: string
        readonly baseRepo: string
      }>
      readonly removedThreadDir: boolean
      readonly worktreePath?: undefined
      readonly repoDir?: undefined
      readonly code?: undefined
      readonly error?: undefined
    }

export interface DesktopCommandExecutionOutcome {
  readonly refused: false
  readonly status: "completed"
  readonly exitCode: number
  readonly signal: null
  readonly stdout: string
  readonly stderr: string
  readonly truncated: false
  readonly durationMs: number
}

export const isValidWorktreeThreadId = (raw: unknown): raw is string => {
  if (typeof raw !== "string") return false
  if (raw !== raw.trim()) return false
  if (!WORKTREE_THREAD_ID_RE.test(raw)) return false
  if (raw.includes("..") || raw.includes("/") || raw.includes("\\")) return false
  return true
}

export const isValidWorktreeBranchName = (raw: unknown): raw is string => {
  if (typeof raw !== "string") return false
  if (raw !== raw.trim()) return false
  if (!WORKTREE_BRANCH_NAME_RE.test(raw)) return false
  if (raw === "HEAD") return false
  if (raw.includes("..") || raw.includes("//") || raw.includes("@{")) return false
  if (raw.endsWith("/") || raw.endsWith(".") || raw.endsWith(".lock")) return false
  for (const part of raw.split("/")) {
    if (!part) return false
    if (part.startsWith(".") || part.startsWith("-") || part.endsWith(".") || part.endsWith(".lock")) {
      return false
    }
  }
  return true
}

export const parseWorktreeRepoSlug = (raw: unknown): ParsedWorktreeRepoSlug => {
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
  if (!WORKTREE_REPO_SEGMENT_RE.test(owner) || !WORKTREE_REPO_SEGMENT_RE.test(repo)) {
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

const pathExistsAsync = async (targetPath: string): Promise<boolean> => {
  try {
    await fsp.access(targetPath)
    return true
  } catch {
    return false
  }
}

const resolveCanonicalWorktreePath = (targetPath: string): string => {
  const abs = path.resolve(targetPath)
  const suffix: string[] = []
  let current = abs
  while (true) {
    try {
      const real = fs.realpathSync(current)
      return suffix.length === 0 ? real : path.join(real, ...suffix.reverse())
    } catch {
      const parent = path.dirname(current)
      if (parent === current) return abs
      suffix.push(path.basename(current))
      current = parent
    }
  }
}

const resolveCanonicalWorktreePathAsync = async (targetPath: string): Promise<string> => {
  const abs = path.resolve(targetPath)
  const suffix: string[] = []
  let current = abs
  while (true) {
    try {
      const real = await fsp.realpath(current)
      return suffix.length === 0 ? real : path.join(real, ...suffix.reverse())
    } catch {
      const parent = path.dirname(current)
      if (parent === current) return abs
      suffix.push(path.basename(current))
      current = parent
    }
  }
}

export const resolveManagedWorktreeRoot = (worktreeOpts: WorktreeOptions | undefined = undefined): string => {
  const raw =
    typeof worktreeOpts?.worktreeRoot === "string" && worktreeOpts.worktreeRoot.trim().length > 0
      ? worktreeOpts.worktreeRoot.trim()
      : path.join(os.homedir(), ".openagents", "worktrees")
  return resolveCanonicalWorktreePath(raw)
}

const resolveManagedWorktreeRootAsync = (
  worktreeOpts: WorktreeOptions | undefined = undefined
): Promise<string> => {
  const raw =
    typeof worktreeOpts?.worktreeRoot === "string" && worktreeOpts.worktreeRoot.trim().length > 0
      ? worktreeOpts.worktreeRoot.trim()
      : path.join(os.homedir(), ".openagents", "worktrees")
  return resolveCanonicalWorktreePathAsync(raw)
}

export const checkManagedWorktreeContainment = (
  candidatePath: string,
  worktreeRoot: string,
  { requireExisting = false }: { readonly requireExisting?: boolean | undefined } = {}
): ManagedWorktreeContainmentResult => {
  const canonicalRoot = resolveCanonicalWorktreePath(worktreeRoot)
  let canonicalTarget = ""
  if (requireExisting) {
    try {
      canonicalTarget = fs.realpathSync(path.resolve(candidatePath))
    } catch {
      return { ok: false, canonicalRoot, canonicalTarget: "", reason: "Worktree path does not exist." }
    }
  } else {
    canonicalTarget = resolveCanonicalWorktreePath(candidatePath)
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

const checkManagedWorktreeContainmentAsync = async (
  candidatePath: string,
  worktreeRoot: string,
  { requireExisting = false }: { readonly requireExisting?: boolean | undefined } = {}
): Promise<ManagedWorktreeContainmentResult> => {
  const canonicalRoot = await resolveCanonicalWorktreePathAsync(worktreeRoot)
  let canonicalTarget = ""
  if (requireExisting) {
    try {
      canonicalTarget = await fsp.realpath(path.resolve(candidatePath))
    } catch {
      return { ok: false, canonicalRoot, canonicalTarget: "", reason: "Worktree path does not exist." }
    }
  } else {
    canonicalTarget = await resolveCanonicalWorktreePathAsync(candidatePath)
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

const isDisjointFromMainCheckoutsAsync = async (
  candidatePath: string,
  realRoots: ReadonlyArray<string>
): Promise<boolean> => {
  const canonicalWt = await resolveCanonicalWorktreePathAsync(candidatePath)
  for (const root of realRoots) {
    const canonicalMain = await resolveCanonicalWorktreePathAsync(root)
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

export const execGit = (args: ReadonlyArray<string>, opts?: ExecGitOptions): Promise<GitExecResult> => {
  const cwd = typeof opts === "object" && opts !== null ? opts.cwd : undefined
  const timeoutMs =
    typeof opts === "number"
      ? opts
      : typeof opts === "object" && opts !== null && typeof opts.timeoutMs === "number"
        ? opts.timeoutMs
        : WORKTREE_GIT_TIMEOUT_MS
  return new Promise((resolve) => {
    execFile(
      "git",
      [...args],
      {
        ...(cwd ? { cwd } : {}),
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        env: buildSanitizedDesktopChildEnv(undefined, {
          GIT_TERMINAL_PROMPT: "0",
          SSH_CONNECTION: "1"
        })
      },
      (err, stdout, stderr) => {
        if (err) {
          resolve({
            ok: false,
            exitCode: typeof err.code === "number" ? err.code : 1,
            stdout: String(stdout || ""),
            stderr: String(stderr || err.message || "")
          })
          return
        }
        resolve({
          ok: true,
          exitCode: 0,
          stdout: String(stdout || ""),
          stderr: String(stderr || "")
        })
      }
    )
  })
}

export const findBaseRepoForWorktree = (
  normalizedSlug: string,
  repoDir: string,
  realRoots: ReadonlyArray<string>
): string | null => {
  const localRepos = discoverLocalRepos(realRoots, 64)
  for (const r of localRepos) {
    if (r.slug === normalizedSlug) {
      const allowed = isRealPathAllowed(r.path, realRoots)
      if (allowed.ok) return allowed.realTarget
    }
  }

  // Fallback for admitted local git repos without a GitHub origin URL (e.g. local/bare origins):
  // strictly checks depth 0 and immediate child directories of admitted roots, and skips any repo
  // whose GitHub remote belongs to a different owner/repo slug.
  const checkCandidate = (dirPath: string): string | null => {
    const allowed = isRealPathAllowed(dirPath, realRoots)
    if (!allowed.ok) return null
    const gitMarker = path.join(allowed.realTarget, ".git")
    if (!fs.existsSync(gitMarker)) return null
    const remoteSlug = parseGitHubSlugFromGitConfig(path.join(allowed.realTarget, ".git", "config"))
    if (remoteSlug && remoteSlug !== normalizedSlug) return null
    if (path.basename(allowed.realTarget).toLowerCase() === repoDir) {
      return allowed.realTarget
    }
    return null
  }

  for (const root of realRoots) {
    const direct = checkCandidate(root)
    if (direct) return direct
    try {
      const entries = fs.readdirSync(root, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue
        const matched = checkCandidate(path.join(root, entry.name))
        if (matched) return matched
      }
    } catch (err) {
      recordNonFatalError("desktop-host-bridge/worktree", err, "findBaseRepoForWorktree")
    }
  }
  return null
}

const findBaseRepoForWorktreeAsync = async (
  normalizedSlug: string,
  repoDir: string,
  realRoots: ReadonlyArray<string>
): Promise<string | null> => {
  const localRepos = discoverLocalRepos(realRoots, 64)
  for (const r of localRepos) {
    if (r.slug === normalizedSlug) {
      const allowed = isRealPathAllowed(r.path, realRoots)
      if (allowed.ok) return allowed.realTarget
    }
  }

  const checkCandidate = async (dirPath: string): Promise<string | null> => {
    const allowed = isRealPathAllowed(dirPath, realRoots)
    if (!allowed.ok) return null
    const gitMarker = path.join(allowed.realTarget, ".git")
    if (!(await pathExistsAsync(gitMarker))) return null
    const remoteSlug = parseGitHubSlugFromGitConfig(path.join(allowed.realTarget, ".git", "config"))
    if (remoteSlug && remoteSlug !== normalizedSlug) return null
    if (path.basename(allowed.realTarget).toLowerCase() === repoDir) {
      return allowed.realTarget
    }
    return null
  }

  for (const root of realRoots) {
    const direct = await checkCandidate(root)
    if (direct) return direct
    try {
      const entries = await fsp.readdir(root, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue
        const matched = await checkCandidate(path.join(root, entry.name))
        if (matched) return matched
      }
    } catch (err) {
      recordNonFatalError("desktop-host-bridge/worktree", err, "findBaseRepoForWorktreeAsync")
    }
  }
  return null
}

const resolveBaseRepoFromWorktree = async (wtPath: string): Promise<string> => {
  const res = await execGit(["-C", wtPath, "rev-parse", "--git-common-dir"])
  if (!res.ok) return ""
  const raw = res.stdout.trim()
  if (!raw) return ""
  const abs = path.resolve(wtPath, raw)
  let realCommon = abs
  try {
    realCommon = await fsp.realpath(abs)
  } catch (err) {
    recordNonFatalError("desktop-host-bridge/worktree", err, "resolveBaseRepoFromWorktree")
  }
  return path.basename(realCommon) === ".git" ? path.dirname(realCommon) : realCommon
}

const isExistingValidWorktreeForRepo = async (wtPath: string, baseRepo: string): Promise<boolean> => {
  if (!(await pathExistsAsync(path.join(wtPath, ".git")))) return false
  const inside = await execGit(["-C", wtPath, "rev-parse", "--is-inside-work-tree"])
  if (!inside.ok || inside.stdout.trim() !== "true") return false
  const wtCommon = await execGit(["-C", wtPath, "rev-parse", "--git-common-dir"])
  const baseCommon = await execGit(["-C", baseRepo, "rev-parse", "--git-common-dir"])
  if (!wtCommon.ok || !baseCommon.ok) return false
  try {
    const wtReal = await fsp.realpath(path.resolve(wtPath, wtCommon.stdout.trim()))
    const baseReal = await fsp.realpath(path.resolve(baseRepo, baseCommon.stdout.trim()))
    return wtReal === baseReal
  } catch {
    return false
  }
}

const hydrateCoaxBinIntoWorktree = async (baseRepo: string, wtPath: string): Promise<boolean> => {
  const baseCoaxExe = path.join(baseRepo, "coax", "bin", "coax")
  const wtCoaxExe = path.join(wtPath, "coax", "bin", "coax")
  if (!(await pathExistsAsync(baseCoaxExe)) || (await pathExistsAsync(wtCoaxExe))) {
    return false
  }
  try {
    const baseRepoReal = await fsp.realpath(baseRepo)
    const wtReal = await fsp.realpath(wtPath)
    const baseCoaxBinReal = await fsp.realpath(path.join(baseRepoReal, "coax", "bin"))
    if (baseCoaxBinReal !== baseRepoReal && !baseCoaxBinReal.startsWith(`${baseRepoReal}${path.sep}`)) {
      return false
    }
    const wtCoaxDir = path.join(wtReal, "coax")
    const wtCoaxBin = path.join(wtCoaxDir, "bin")
    await fsp.mkdir(wtCoaxDir, { recursive: true })

    let wtCoaxBinExists = false
    let wtCoaxBinIsDir = false
    try {
      const st = await fsp.lstat(wtCoaxBin)
      wtCoaxBinExists = true
      wtCoaxBinIsDir = st.isDirectory()
    } catch {
      wtCoaxBinExists = false
    }

    if (!wtCoaxBinExists) {
      try {
        await fsp.symlink(baseCoaxBinReal, wtCoaxBin, "dir")
      } catch {
        await fsp.cp(baseCoaxBinReal, wtCoaxBin, { recursive: true })
      }
      return await pathExistsAsync(wtCoaxExe)
    }

    if (wtCoaxBinIsDir) {
      const entries = await fsp.readdir(baseCoaxBinReal, { withFileTypes: true })
      for (const entry of entries) {
        const src = path.join(baseCoaxBinReal, entry.name)
        const dst = path.join(wtCoaxBin, entry.name)
        if (await pathExistsAsync(dst)) continue
        try {
          await fsp.symlink(src, dst)
        } catch {
          await fsp.cp(src, dst, { recursive: true })
        }
      }
      return await pathExistsAsync(wtCoaxExe)
    }
  } catch (err) {
    recordNonFatalError("desktop-host-bridge/worktree", err, "hydrateCoaxBinIntoWorktree")
  }
  return false
}

const resolveWorktreeStartPoint = async (baseRepo: string, baseRef: string): Promise<string | null> => {
  const cleanRef = baseRef.startsWith("origin/") ? baseRef.slice("origin/".length) : baseRef
  const candidates = baseRef.startsWith("origin/")
    ? [`refs/remotes/${baseRef}`, baseRef, `refs/heads/${cleanRef}`, "HEAD"]
    : [`refs/remotes/origin/${cleanRef}`, `refs/heads/${cleanRef}`, cleanRef, "HEAD"]

  for (const ref of candidates) {
    const check = await execGit(["-C", baseRepo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`])
    if (check.ok) {
      if (ref.startsWith("refs/remotes/")) return ref.slice("refs/remotes/".length)
      if (ref.startsWith("refs/heads/")) return ref.slice("refs/heads/".length)
      return ref
    }
  }
  return null
}

const inspectManagedWorktree = async (
  threadId: string,
  repoDir: string,
  wtPath: string,
  worktreeRoot: string
): Promise<ManagedWorktreeInspection | null> => {
  const check = await checkManagedWorktreeContainmentAsync(wtPath, worktreeRoot, { requireExisting: true })
  if (!check.ok) return null
  if (!(await pathExistsAsync(path.join(check.canonicalTarget, ".git")))) return null

  const [branchRes, headRes, statusRes, baseRepo] = await Promise.all([
    execGit(["-C", check.canonicalTarget, "rev-parse", "--abbrev-ref", "HEAD"]),
    execGit(["-C", check.canonicalTarget, "rev-parse", "HEAD"]),
    execGit(["-C", check.canonicalTarget, "status", "--short"]),
    resolveBaseRepoFromWorktree(check.canonicalTarget)
  ])
  if (!headRes.ok) return null

  const remoteSlug = baseRepo
    ? parseGitHubSlugFromGitConfig(path.join(baseRepo, ".git", "config"))
    : null
  let updatedAtMs = Date.now()
  try {
    updatedAtMs = Math.floor((await fsp.stat(check.canonicalTarget)).mtimeMs)
  } catch (err) {
    recordNonFatalError("desktop-host-bridge/worktree", err, "inspectManagedWorktree-stat")
  }
  const statusText = statusRes.ok ? statusRes.stdout.trimEnd() : ""
  return {
    threadId,
    repo: remoteSlug || repoDir,
    repoDir,
    baseRepo,
    worktreePath: check.canonicalTarget,
    branch: branchRes.ok ? branchRes.stdout.trim() : "",
    head: headRes.stdout.trim(),
    dirty: statusText.length > 0,
    status: statusText,
    updatedAtMs
  }
}

export const handleDesktopWorktreeRequest = async (
  req: unknown,
  {
    realRoots = [],
    worktreeOpts = undefined,
    onAdmitWorktree = undefined,
    onRevokeWorktree = undefined
  }: DesktopWorktreeHandlerOptions = {}
): Promise<DesktopWorktreeResponse> => {
  if (!isObj(req)) {
    return { ok: false, code: "invalid_request", error: "Desktop worktree request must be a JSON object." }
  }
  const worktreeRoot = await resolveManagedWorktreeRootAsync(worktreeOpts)

  if (req.action === "ensure") {
    const threadId = typeof req.threadId === "string" ? req.threadId.trim() : ""
    if (!isValidWorktreeThreadId(threadId)) {
      return {
        ok: false,
        code: "invalid_thread_id",
        error: `Invalid threadId "${threadId}": expected UUID or [a-zA-Z0-9_-]{4,64} without leading '-' or path traversal.`
      }
    }
    const rawRepo = typeof req.repo === "string" ? req.repo.trim() : ""
    const parsedRepo = parseWorktreeRepoSlug(rawRepo)
    if (!parsedRepo.ok) {
      return { ok: false, code: "invalid_repo", error: parsedRepo.error }
    }
    const branch = typeof req.branch === "string" ? req.branch.trim() : ""
    if (!isValidWorktreeBranchName(branch)) {
      return {
        ok: false,
        code: "invalid_branch",
        error: `Invalid branch name "${branch}": unsafe git ref or illegal characters.`
      }
    }
    const baseRef =
      typeof req.baseRef === "string" && req.baseRef.trim().length > 0
        ? req.baseRef.trim()
        : WORKTREE_DEFAULT_BASE_REF
    if (!isValidWorktreeBranchName(baseRef)) {
      return {
        ok: false,
        code: "invalid_base_ref",
        error: `Invalid baseRef "${baseRef}": unsafe git ref or illegal characters.`
      }
    }

    const baseRepo = await findBaseRepoForWorktreeAsync(parsedRepo.slug, parsedRepo.repoDir, realRoots)
    if (!baseRepo) {
      return {
        ok: false,
        code: "repo_not_found",
        error: `Repository "${parsedRepo.slug}" was not found inside this host's admitted workspace roots.`
      }
    }

    const threadDir = path.join(worktreeRoot, threadId)
    const wtPath = path.join(threadDir, parsedRepo.repoDir)
    const threadCheck = await checkManagedWorktreeContainmentAsync(threadDir, worktreeRoot)
    const wtCheck = await checkManagedWorktreeContainmentAsync(wtPath, worktreeRoot)
    if (!threadCheck.ok || !wtCheck.ok) {
      return {
        ok: false,
        code: "outside_worktree_root",
        error: wtCheck.reason || threadCheck.reason || "Worktree path escapes managed worktree root."
      }
    }
    if (!(await isDisjointFromMainCheckoutsAsync(wtCheck.canonicalTarget, [...realRoots, baseRepo]))) {
      return {
        ok: false,
        code: "outside_worktree_root",
        error: "Worktree path must not overlap admitted main checkout roots."
      }
    }

    // Best-effort non-fatal fetch of origin <baseRef>
    const fetchRef = baseRef.startsWith("origin/") ? baseRef.slice("origin/".length) : baseRef
    const fetchRes = await execGit(
      ["-C", baseRepo, "fetch", "--no-tags", "origin", fetchRef],
      { timeoutMs: WORKTREE_FETCH_TIMEOUT_MS }
    )
    const fetched = fetchRes.ok

    const startPoint = await resolveWorktreeStartPoint(baseRepo, baseRef)
    if (!startPoint) {
      return {
        ok: false,
        code: "git_error",
        error: `Could not resolve a valid git commit for baseRef "${baseRef}" in "${baseRepo}".`
      }
    }

    await fsp.mkdir(worktreeRoot, { recursive: true, mode: 0o700 })
    await fsp.mkdir(threadDir, { recursive: true, mode: 0o700 })

    // Re-check containment after directory creation to defeat symlink races
    const postDirCheck = await checkManagedWorktreeContainmentAsync(wtPath, worktreeRoot)
    if (!postDirCheck.ok) {
      return {
        ok: false,
        code: "outside_worktree_root",
        error: postDirCheck.reason || "Worktree target escaped managed root."
      }
    }

    let created = false
    let reused = false

    let wtPathExists = false
    try {
      const st = await fsp.lstat(wtPath)
      if (st.isSymbolicLink()) {
        return {
          ok: false,
          code: "outside_worktree_root",
          error: "Refused symlink at managed worktree path."
        }
      }
      wtPathExists = true
    } catch {
      wtPathExists = false
    }

    if (wtPathExists) {
      const validExisting = await isExistingValidWorktreeForRepo(wtPath, baseRepo)
      if (validExisting) {
        reused = true
        const curBranchRes = await execGit(["-C", wtPath, "rev-parse", "--abbrev-ref", "HEAD"])
        const curBranch = curBranchRes.ok ? curBranchRes.stdout.trim() : ""
        if (curBranch !== branch) {
          const sw = await execGit(["-C", wtPath, "checkout", "-B", branch])
          if (!sw.ok) {
            return {
              ok: false,
              code: "git_error",
              error: `Failed switching existing worktree to branch "${branch}": ${sw.stderr.trim() || sw.stdout.trim()}`
            }
          }
        }
      } else {
        await execGit(["-C", baseRepo, "worktree", "prune"])
        await fsp.rm(postDirCheck.canonicalTarget, { recursive: true, force: true })
        wtPathExists = false
      }
    }

    if (!wtPathExists) {
      await execGit(["-C", baseRepo, "worktree", "prune"])
      const addRes = await execGit([
        "-C",
        baseRepo,
        "worktree",
        "add",
        "--force",
        "-B",
        branch,
        wtPath,
        startPoint
      ])
      if (!addRes.ok) {
        return {
          ok: false,
          code: "git_error",
          error: `git worktree add failed: ${addRes.stderr.trim() || addRes.stdout.trim()}`
        }
      }
      created = true
    }

    const finalCheck = await checkManagedWorktreeContainmentAsync(wtPath, worktreeRoot, { requireExisting: true })
    if (!finalCheck.ok) {
      return {
        ok: false,
        code: "outside_worktree_root",
        error: finalCheck.reason || "Created worktree failed realpath containment check."
      }
    }

    const coaxBinLinked = await hydrateCoaxBinIntoWorktree(baseRepo, finalCheck.canonicalTarget)
    const [headRes, branchRes] = await Promise.all([
      execGit(["-C", finalCheck.canonicalTarget, "rev-parse", "HEAD"]),
      execGit(["-C", finalCheck.canonicalTarget, "rev-parse", "--abbrev-ref", "HEAD"])
    ])

    onAdmitWorktree?.(finalCheck.canonicalTarget)

    return {
      ok: true,
      action: "ensure",
      threadId,
      repo: parsedRepo.slug,
      repoDir: parsedRepo.repoDir,
      baseRepo,
      worktreePath: finalCheck.canonicalTarget,
      branch: branchRes.ok ? branchRes.stdout.trim() : branch,
      baseRef,
      startPoint,
      head: headRes.ok ? headRes.stdout.trim() : "",
      created,
      reused,
      fetched,
      coaxBinLinked
    }
  }

  if (req.action === "list") {
    const filterThreadId =
      typeof req.threadId === "string" && req.threadId.trim().length > 0
        ? req.threadId.trim()
        : undefined
    if (filterThreadId !== undefined && !isValidWorktreeThreadId(filterThreadId)) {
      return {
        ok: false,
        code: "invalid_thread_id",
        error: `Invalid threadId "${filterThreadId}".`
      }
    }
    if (!(await pathExistsAsync(worktreeRoot))) {
      return { ok: true, action: "list", worktreeRoot, worktrees: [] }
    }
    const threadDirs: Array<{ readonly threadId: string; readonly dir: string }> = []
    if (filterThreadId) {
      const td = path.join(worktreeRoot, filterThreadId)
      if (await pathExistsAsync(td)) threadDirs.push({ threadId: filterThreadId, dir: td })
    } else {
      try {
        for (const entry of await fsp.readdir(worktreeRoot, { withFileTypes: true })) {
          if (!entry.isDirectory() || entry.isSymbolicLink()) continue
          if (!isValidWorktreeThreadId(entry.name)) continue
          threadDirs.push({ threadId: entry.name, dir: path.join(worktreeRoot, entry.name) })
        }
      } catch (err) {
        recordNonFatalError("desktop-host-bridge/worktree", err, "list-worktreeRoot")
      }
    }

    const worktrees: ManagedWorktreeSummary[] = []
    for (const td of threadDirs) {
      let repoEntries: fs.Dirent[] = []
      try {
        repoEntries = await fsp.readdir(td.dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const re of repoEntries) {
        if (!re.isDirectory() || re.isSymbolicLink() || re.name.startsWith(".")) continue
        const info = await inspectManagedWorktree(
          td.threadId,
          re.name,
          path.join(td.dir, re.name),
          worktreeRoot
        )
        if (!info) continue
        worktrees.push({
          threadId: info.threadId,
          repo: info.repo,
          repoDir: info.repoDir,
          baseRepo: info.baseRepo,
          worktreePath: info.worktreePath,
          branch: info.branch,
          head: info.head,
          dirty: info.dirty,
          updatedAtMs: info.updatedAtMs
        })
        if (worktrees.length >= 100) break
      }
      if (worktrees.length >= 100) break
    }
    worktrees.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    return { ok: true, action: "list", worktreeRoot, worktrees }
  }

  if (req.action === "status") {
    const threadId = typeof req.threadId === "string" ? req.threadId.trim() : ""
    if (!isValidWorktreeThreadId(threadId)) {
      return { ok: false, code: "invalid_thread_id", error: `Invalid threadId "${threadId}".` }
    }
    const rawRepo =
      typeof req.repo === "string" && req.repo.trim().length > 0 ? req.repo.trim() : undefined
    let targetRepoDir = ""
    const threadDir = path.join(worktreeRoot, threadId)
    if (rawRepo !== undefined) {
      const parsedRepo = parseWorktreeRepoSlug(rawRepo)
      if (!parsedRepo.ok) return { ok: false, code: "invalid_repo", error: parsedRepo.error }
      targetRepoDir = parsedRepo.repoDir
    } else {
      const tdCheck = await checkManagedWorktreeContainmentAsync(threadDir, worktreeRoot, { requireExisting: true })
      if (!tdCheck.ok) {
        return { ok: false, code: "not_found", error: `No managed worktree found for thread "${threadId}".` }
      }
      let repoNames: string[] = []
      try {
        repoNames = (await fsp.readdir(tdCheck.canonicalTarget, { withFileTypes: true }))
          .filter((e) => !e.name.startsWith(".") && (e.isDirectory() || e.isSymbolicLink()))
          .map((e) => e.name)
      } catch {
        repoNames = []
      }
      if (repoNames.length === 0) {
        return { ok: false, code: "not_found", error: `No managed worktree found for thread "${threadId}".` }
      }
      if (repoNames.length > 1) {
        return {
          ok: false,
          code: "ambiguous_worktree",
          error: `Thread "${threadId}" has multiple worktrees (${repoNames.join(", ")}); specify --repo.`
        }
      }
      targetRepoDir = repoNames[0] ?? ""
    }

    const candidatePath = path.join(threadDir, targetRepoDir)
    let st: fs.Stats
    try {
      st = await fsp.lstat(candidatePath)
    } catch {
      return {
        ok: false,
        code: "not_found",
        error: `Managed worktree not found for thread "${threadId}" (${targetRepoDir}).`
      }
    }
    if (st.isSymbolicLink()) {
      return {
        ok: false,
        code: "outside_worktree_root",
        error: `Refused symlink at managed worktree path for thread "${threadId}".`
      }
    }
    const contain = await checkManagedWorktreeContainmentAsync(candidatePath, worktreeRoot, { requireExisting: true })
    if (!contain.ok) {
      return {
        ok: false,
        code: "outside_worktree_root",
        error: contain.reason || "Worktree path escapes managed worktree root."
      }
    }
    const info = await inspectManagedWorktree(threadId, targetRepoDir, candidatePath, worktreeRoot)
    if (!info) {
      return {
        ok: false,
        code: "not_found",
        error: `Directory "${candidatePath}" is not a valid git worktree.`
      }
    }
    return {
      ok: true,
      action: "status",
      threadId: info.threadId,
      repo: info.repo,
      repoDir: info.repoDir,
      baseRepo: info.baseRepo,
      worktreePath: info.worktreePath,
      branch: info.branch,
      head: info.head,
      dirty: info.dirty,
      status: info.status
    }
  }

  if (req.action === "remove") {
    const threadId = typeof req.threadId === "string" ? req.threadId.trim() : ""
    if (!isValidWorktreeThreadId(threadId)) {
      return { ok: false, code: "invalid_thread_id", error: `Invalid threadId "${threadId}".` }
    }
    const rawRepo =
      typeof req.repo === "string" && req.repo.trim().length > 0 ? req.repo.trim() : undefined
    const threadDir = path.join(worktreeRoot, threadId)
    let tdStat: fs.Stats
    try {
      tdStat = await fsp.lstat(threadDir)
    } catch {
      return { ok: false, code: "not_found", error: `No managed worktree directory found for thread "${threadId}".` }
    }
    if (tdStat.isSymbolicLink() || !tdStat.isDirectory()) {
      return {
        ok: false,
        code: "outside_worktree_root",
        error: `Refused non-directory or symlink thread worktree path for "${threadId}".`
      }
    }
    const tdContain = await checkManagedWorktreeContainmentAsync(threadDir, worktreeRoot, { requireExisting: true })
    if (!tdContain.ok) {
      return { ok: false, code: "outside_worktree_root", error: tdContain.reason || "Thread dir escaped root." }
    }

    const targets: string[] = []
    if (rawRepo !== undefined) {
      const parsedRepo = parseWorktreeRepoSlug(rawRepo)
      if (!parsedRepo.ok) return { ok: false, code: "invalid_repo", error: parsedRepo.error }
      targets.push(parsedRepo.repoDir)
    } else {
      for (const entry of await fsp.readdir(tdContain.canonicalTarget, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue
        targets.push(entry.name)
      }
    }

    if (targets.length === 0) {
      return { ok: false, code: "not_found", error: `No managed worktrees found for thread "${threadId}".` }
    }

    const removed: Array<{ readonly repoDir: string; readonly worktreePath: string; readonly baseRepo: string }> = []
    for (const repoDir of targets) {
      const candidatePath = path.join(tdContain.canonicalTarget, repoDir)
      let st: fs.Stats
      try {
        st = await fsp.lstat(candidatePath)
      } catch {
        return {
          ok: false,
          code: "not_found",
          error: `Managed worktree not found for thread "${threadId}" (${repoDir}).`
        }
      }
      if (st.isSymbolicLink()) {
        return {
          ok: false,
          code: "outside_worktree_root",
          error: `Refused to remove symlink at "${candidatePath}".`
        }
      }
      const wtContain = await checkManagedWorktreeContainmentAsync(candidatePath, worktreeRoot, { requireExisting: true })
      if (!wtContain.ok) {
        return {
          ok: false,
          code: "outside_worktree_root",
          error: wtContain.reason || "Worktree target escaped managed root."
        }
      }
      if (!(await isDisjointFromMainCheckoutsAsync(wtContain.canonicalTarget, realRoots))) {
        return {
          ok: false,
          code: "outside_worktree_root",
          error: "Refused to remove a path overlapping an admitted main checkout."
        }
      }

      const baseRepo = await resolveBaseRepoFromWorktree(wtContain.canonicalTarget)
      let gitRemoved = false
      if (baseRepo && (await pathExistsAsync(baseRepo))) {
        const rmRes = await execGit([
          "-C",
          baseRepo,
          "worktree",
          "remove",
          "--force",
          wtContain.canonicalTarget
        ])
        gitRemoved = rmRes.ok
        if (!gitRemoved) {
          await execGit(["-C", baseRepo, "worktree", "prune"])
        }
      }
      if (!gitRemoved && (await pathExistsAsync(wtContain.canonicalTarget))) {
        await fsp.rm(wtContain.canonicalTarget, { recursive: true, force: true })
        if (baseRepo && (await pathExistsAsync(baseRepo))) {
          await execGit(["-C", baseRepo, "worktree", "prune"])
        }
      }
      onRevokeWorktree?.(wtContain.canonicalTarget)
      removed.push({ repoDir, worktreePath: wtContain.canonicalTarget, baseRepo })
    }

    let removedThreadDir = false
    try {
      const remaining = await fsp.readdir(tdContain.canonicalTarget)
      if (remaining.length === 0) {
        await fsp.rmdir(tdContain.canonicalTarget)
        removedThreadDir = true
      }
    } catch (err) {
      recordNonFatalError("desktop-host-bridge/worktree", err, "rmdir-empty-threadDir")
    }

    return {
      ok: true,
      action: "remove",
      threadId,
      removed,
      removedThreadDir
    }
  }

  return {
    ok: false,
    code: "invalid_request",
    error: `Unsupported desktop worktree action: ${String(req.action ?? "")}`
  }
}

export const executeDesktopWorktreeCommand = async (
  command: unknown,
  {
    realRoots = [],
    worktreeOpts = undefined,
    onAdmitWorktree = undefined,
    onRevokeWorktree = undefined
  }: DesktopWorktreeHandlerOptions = {}
): Promise<DesktopCommandExecutionOutcome | null> => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_WORKTREE_COMMAND_PREFIX)) {
    return null
  }
  const startedAt = Date.now()
  const rawJson = command.slice(DESKTOP_WORKTREE_COMMAND_PREFIX.length).trim()
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    const errRes = {
      ok: false,
      code: "invalid_request",
      error: "Malformed JSON payload for __oa_worktree__ command."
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
  const response = await handleDesktopWorktreeRequest(parsed, {
    realRoots,
    worktreeOpts,
    onAdmitWorktree,
    onRevokeWorktree
  })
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
