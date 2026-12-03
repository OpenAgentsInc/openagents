// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: handoff, #14322).
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { asObj, isObj, type UnknownRecord } from "./bridge-types.ts"
import {
  checkManagedWorktreeContainment,
  execGit,
  findBaseRepoForWorktree,
  handleDesktopWorktreeRequest,
  isValidWorktreeBranchName,
  isValidWorktreeThreadId,
  parseWorktreeRepoSlug,
  resolveManagedWorktreeRoot,
  type DesktopCommandExecutionOutcome,
  type WorktreeOptions
} from "./worktree.ts"
import {
  DESKTOP_HANDOFF_COMMAND_PREFIX,
  WORKTREE_FETCH_TIMEOUT_MS,
  parseGitHubSlugFromGitConfig
} from "./constants-and-env.ts"

const DESKTOP_HANDOFF_MAX_PATCH_BYTES = 1_500_000

const DESKTOP_HANDOFF_MAX_TOTAL_BYTES = 2_000_000

const DESKTOP_HANDOFF_MAX_UNTRACKED_FILES = 64

const DESKTOP_HANDOFF_MAX_UNTRACKED_FILE_BYTES = 256 * 1024

export interface DesktopHandoffHandlerOptions {
  readonly realRoots?: ReadonlyArray<string> | undefined
  readonly admittedWorktreeRoots?: Iterable<string> | undefined
  readonly worktreeOpts?: WorktreeOptions | undefined
  readonly onAdmitWorktree?: ((wtPath: string) => void) | undefined
}

export interface HandoffUntrackedFile {
  readonly path: string
  readonly content: string
}

export interface HandoffSnapshotRepo {
  readonly repoDir: string
  readonly repoSlug?: string | undefined
  readonly branch: string
  readonly headSha: string
  readonly pushed: boolean
  readonly pushError?: string | undefined
  readonly patch: string
  readonly untrackedFiles: ReadonlyArray<HandoffUntrackedFile>
  readonly dirtyFiles: ReadonlyArray<string>
  readonly truncated?: true | undefined
}

export interface HandoffAppliedRepo {
  readonly repoDir: string
  readonly branch: string
  readonly headSha: string
  readonly fetched: boolean
  readonly patchApplied: boolean
  readonly untrackedWritten: number
  readonly worktreePath: string
}

export interface HandoffFailedRepo {
  readonly repoDir: string
  readonly error: string
}

export type DesktopHandoffResponse =
  | {
      readonly ok: false
      readonly status: number
      readonly code: string
      readonly error: string
    }
  | {
      readonly ok: true
      readonly action: "snapshot"
      readonly snapshot: {
        readonly version: 1
        readonly capturedAtMs: number
        readonly sessionId: string
        readonly source: "desktop"
        readonly branchName: string
        readonly headSha: string
        readonly repos: ReadonlyArray<HandoffSnapshotRepo>
      }
    }
  | {
      readonly ok: boolean
      readonly action: "apply"
      readonly result: {
        readonly ok: boolean
        readonly target: "desktop"
        readonly branchName: string
        readonly headSha: string
        readonly appliedRepos: ReadonlyArray<HandoffAppliedRepo>
        readonly failedRepos: ReadonlyArray<HandoffFailedRepo>
      }
    }

type LocatedHandoffRepo =
  | {
      readonly ok: true
      readonly repoPath: string
      readonly repoDir: string
    }
  | {
      readonly ok: false
      readonly status: number
      readonly code: string
      readonly error: string
    }

const isSafeDesktopHandoffRelPath = (relPath: unknown): relPath is string => {
  if (typeof relPath !== "string" || relPath.length === 0 || relPath.length > 512) return false
  if (relPath.startsWith("/") || relPath.startsWith("\\") || relPath.includes("\0")) return false
  for (const part of relPath.split(/[\\/]+/)) {
    if (part === "" || part === "." || part === ".." || part === ".git") return false
  }
  return true
}

const isInsideDesktopRealDir = (realRoot: string, realTarget: string, allowEqual = false): boolean => {
  const rel = path.relative(realRoot, realTarget)
  if (rel === "") return allowEqual
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

const resolveDesktopHandoffRepoDir = (
  req: UnknownRecord,
  {
    realRoots = [],
    admittedWorktreeRoots = [],
    worktreeOpts = undefined
  }: {
    readonly realRoots?: ReadonlyArray<string> | undefined
    readonly admittedWorktreeRoots?: Iterable<string> | undefined
    readonly worktreeOpts?: WorktreeOptions | undefined
  } = {}
): LocatedHandoffRepo => {
  const worktreeRoot = resolveManagedWorktreeRoot(worktreeOpts)
  const threadId = typeof req.threadId === "string" ? req.threadId.trim() : ""
  const explicitCwd = typeof req.cwd === "string" ? req.cwd.trim() : ""
  const rawRepo = typeof req.repo === "string" && req.repo.trim().length > 0 ? req.repo.trim() : undefined
  const allowedRoots = [...realRoots, ...Array.from(admittedWorktreeRoots)]

  // 1. Prefer an existing managed worktree for threadId
  if (isValidWorktreeThreadId(threadId)) {
    const threadDir = path.join(worktreeRoot, threadId)
    if (fs.existsSync(threadDir)) {
      if (rawRepo) {
        const parsedRepo = parseWorktreeRepoSlug(rawRepo)
        if (parsedRepo.ok) {
          const wtPath = path.join(threadDir, parsedRepo.repoDir)
          const check = checkManagedWorktreeContainment(wtPath, worktreeRoot, { requireExisting: true })
          if (check.ok && fs.existsSync(path.join(check.canonicalTarget, ".git"))) {
            return { ok: true, repoPath: check.canonicalTarget, repoDir: parsedRepo.repoDir }
          }
        }
      } else {
        try {
          for (const entry of fs.readdirSync(threadDir, { withFileTypes: true })) {
            if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith(".")) continue
            const wtPath = path.join(threadDir, entry.name)
            const check = checkManagedWorktreeContainment(wtPath, worktreeRoot, { requireExisting: true })
            if (check.ok && fs.existsSync(path.join(check.canonicalTarget, ".git"))) {
              return { ok: true, repoPath: check.canonicalTarget, repoDir: entry.name }
            }
          }
        } catch {
          // fall through
        }
      }
    }
  }

  // 2. Explicit cwd if strictly inside admitted roots or managed worktree root
  if (explicitCwd.length > 0 && fs.existsSync(explicitCwd)) {
    try {
      const realCwd = fs.realpathSync(explicitCwd)
      const inAdmitted = allowedRoots.some((r) => isInsideDesktopRealDir(r, realCwd, true))
      const inWorktree = checkManagedWorktreeContainment(realCwd, worktreeRoot, { requireExisting: true }).ok
      if ((inAdmitted || inWorktree) && fs.existsSync(path.join(realCwd, ".git"))) {
        return { ok: true, repoPath: realCwd, repoDir: path.basename(realCwd) || "." }
      }
    } catch {
      // fall through
    }
  }

  // 3. Match admitted root directly by repo slug or single admitted git repo
  if (rawRepo) {
    const parsedRepo = parseWorktreeRepoSlug(rawRepo)
    if (parsedRepo.ok) {
      const baseRepo = findBaseRepoForWorktree(parsedRepo.slug, parsedRepo.repoDir, realRoots)
      if (baseRepo && fs.existsSync(path.join(baseRepo, ".git"))) {
        return { ok: true, repoPath: baseRepo, repoDir: parsedRepo.repoDir }
      }
    }
  }

  for (const root of realRoots) {
    if (fs.existsSync(path.join(root, ".git"))) {
      return { ok: true, repoPath: root, repoDir: path.basename(root) || "." }
    }
  }

  return {
    ok: false,
    status: 404,
    code: "not_found",
    error: "No admitted git repository or thread worktree found for handoff."
  }
}

export const handleDesktopHandoffRequest = async (
  req: unknown,
  {
    realRoots = [],
    admittedWorktreeRoots = [],
    worktreeOpts = undefined,
    onAdmitWorktree = undefined
  }: DesktopHandoffHandlerOptions = {}
): Promise<DesktopHandoffResponse> => {
  if (!isObj(req)) {
    return { ok: false, status: 400, code: "invalid_request", error: "Desktop handoff request must be a JSON object." }
  }

  if (req.action === "snapshot") {
    const located = resolveDesktopHandoffRepoDir(req, { realRoots, admittedWorktreeRoots, worktreeOpts })
    if (!located.ok) return located

    const repoPath = located.repoPath
    const [branchRes, headRes, remoteRes, diffRes, untrackedRes, namesRes] = await Promise.all([
      execGit(["-C", repoPath, "rev-parse", "--abbrev-ref", "HEAD"]),
      execGit(["-C", repoPath, "rev-parse", "HEAD"]),
      execGit(["-C", repoPath, "remote", "get-url", "origin"]),
      execGit(["-C", repoPath, "-c", "core.quotepath=false", "diff", "--no-color", "--no-ext-diff", "--binary", "HEAD"]),
      execGit(["-C", repoPath, "ls-files", "--others", "--exclude-standard"]),
      execGit(["-C", repoPath, "diff", "--name-only", "HEAD"])
    ])

    const rawBranch = branchRes.ok ? branchRes.stdout.trim() : ""
    const effectiveBranch =
      rawBranch && rawBranch !== "HEAD" && isValidWorktreeBranchName(rawBranch)
        ? rawBranch
        : typeof req.branchName === "string" && isValidWorktreeBranchName(req.branchName.trim())
          ? req.branchName.trim()
          : "main"
    const headSha = headRes.ok ? headRes.stdout.trim() : ""
    const remoteUrl = remoteRes.ok ? remoteRes.stdout.trim() : ""
    const repoSlug = parseGitHubSlugFromGitConfig(path.join(repoPath, ".git", "config")) || undefined

    let pushed = false
    let pushError: string | undefined = undefined
    if (req.pushBranch !== false && remoteUrl.length > 0 && headSha.length > 0 && isValidWorktreeBranchName(effectiveBranch)) {
      const pushRes = await execGit(
        ["-C", repoPath, "push", "-u", "origin", `HEAD:refs/heads/${effectiveBranch}`],
        WORKTREE_FETCH_TIMEOUT_MS
      )
      if (pushRes.ok) {
        pushed = true
      } else {
        pushError = (pushRes.stderr || pushRes.stdout).trim().slice(0, 240) || "git push failed"
      }
    }

    let totalBytes = 0
    let patch = diffRes.ok ? diffRes.stdout : ""
    let truncated = false
    const patchBytes = Buffer.byteLength(patch, "utf8")
    if (patchBytes > DESKTOP_HANDOFF_MAX_PATCH_BYTES || totalBytes + patchBytes > DESKTOP_HANDOFF_MAX_TOTAL_BYTES) {
      patch = ""
      truncated = true
    } else {
      totalBytes += patchBytes
    }

    const dirtyFilesSet = new Set<string>()
    if (namesRes.ok) {
      for (const line of namesRes.stdout.split("\n")) {
        const clean = line.trim()
        if (clean.length > 0) dirtyFilesSet.add(clean)
      }
    }

    const untrackedFiles: HandoffUntrackedFile[] = []
    if (untrackedRes.ok && untrackedRes.stdout.trim().length > 0) {
      const relPaths = untrackedRes.stdout
        .split("\n")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .slice(0, DESKTOP_HANDOFF_MAX_UNTRACKED_FILES)
      for (const relPath of relPaths) {
        if (!isSafeDesktopHandoffRelPath(relPath)) continue
        dirtyFilesSet.add(relPath)
        const absPath = path.join(repoPath, relPath)
        try {
          const st = fs.lstatSync(absPath)
          if (!st.isFile() || st.isSymbolicLink()) continue
          if (st.size > DESKTOP_HANDOFF_MAX_UNTRACKED_FILE_BYTES) {
            truncated = true
            continue
          }
          const raw = fs.readFileSync(absPath)
          if (raw.includes(0)) continue
          const content = raw.toString("utf8")
          const bytes = Buffer.byteLength(content, "utf8")
          if (totalBytes + bytes > DESKTOP_HANDOFF_MAX_TOTAL_BYTES) {
            truncated = true
            break
          }
          totalBytes += bytes
          untrackedFiles.push({ path: relPath, content })
        } catch {
          // ignore transient unreadable file
        }
      }
    }

    return {
      ok: true,
      action: "snapshot",
      snapshot: {
        version: 1,
        capturedAtMs: Date.now(),
        sessionId: typeof req.threadId === "string" ? req.threadId : "",
        source: "desktop",
        branchName: effectiveBranch,
        headSha,
        repos: [
          {
            repoDir: located.repoDir,
            ...(repoSlug ? { repoSlug } : {}),
            branch: effectiveBranch,
            headSha,
            pushed,
            ...(pushError ? { pushError } : {}),
            patch,
            untrackedFiles,
            dirtyFiles: Array.from(dirtyFilesSet),
            ...(truncated ? { truncated: true } : {})
          }
        ]
      }
    }
  }

  if (req.action === "apply") {
    const snapshot = req.snapshot
    if (!isObj(snapshot) || !Array.isArray(snapshot.repos)) {
      return { ok: false, status: 400, code: "invalid_request", error: "Missing git handoff snapshot payload." }
    }
    const threadId = typeof req.threadId === "string" ? req.threadId.trim() : ""
    const requestedBranch =
      typeof req.branchName === "string" && isValidWorktreeBranchName(req.branchName.trim())
        ? req.branchName.trim()
        : isValidWorktreeBranchName(snapshot.branchName)
          ? snapshot.branchName
          : "main"

    let targetRepoPath: string | null = null
    let targetRepoDir = "."
    const firstSnapshotRepo = isObj(snapshot.repos[0]) ? snapshot.repos[0] : undefined
    const rawRepo =
      (typeof req.repo === "string" && req.repo.trim().length > 0 ? req.repo.trim() : undefined) ||
      (firstSnapshotRepo && typeof firstSnapshotRepo.repoSlug === "string" ? firstSnapshotRepo.repoSlug : undefined)

    if (rawRepo && isValidWorktreeThreadId(threadId)) {
      const ensured = await handleDesktopWorktreeRequest(
        {
          action: "ensure",
          threadId,
          repo: rawRepo,
          branch: requestedBranch,
          ...(typeof req.baseRef === "string" && req.baseRef.trim().length > 0 ? { baseRef: req.baseRef.trim() } : {})
        },
        { realRoots, worktreeOpts, onAdmitWorktree }
      )
      if (ensured.ok && ensured.worktreePath) {
        targetRepoPath = ensured.worktreePath
        targetRepoDir = ensured.repoDir || targetRepoDir
      }
    }

    if (!targetRepoPath) {
      const located = resolveDesktopHandoffRepoDir(req, { realRoots, admittedWorktreeRoots, worktreeOpts })
      if (!located.ok) return located
      targetRepoPath = located.repoPath
      targetRepoDir = located.repoDir
    }

    const appliedRepos: HandoffAppliedRepo[] = []
    const failedRepos: HandoffFailedRepo[] = []
    const snapshotHeadSha = typeof snapshot.headSha === "string" ? snapshot.headSha : ""
    const reposToApply: ReadonlyArray<UnknownRecord> =
      snapshot.repos.length > 0
        ? snapshot.repos.map((r) => asObj(r))
        : [{ repoDir: targetRepoDir, branch: requestedBranch, headSha: snapshotHeadSha, patch: "", untrackedFiles: [] }]

    for (const repo of reposToApply) {
      const repoDirName = typeof repo.repoDir === "string" && repo.repoDir.length > 0 ? repo.repoDir : targetRepoDir
      const repoHeadSha = typeof repo.headSha === "string" ? repo.headSha : ""
      const desiredBranch =
        typeof req.branchName === "string" && isValidWorktreeBranchName(req.branchName.trim())
          ? req.branchName.trim()
          : isValidWorktreeBranchName(repo.branch)
            ? repo.branch
            : requestedBranch

      let fetched = false
      const remoteRes = await execGit(["-C", targetRepoPath, "remote", "get-url", "origin"])
      if (remoteRes.ok && remoteRes.stdout.trim().length > 0) {
        const fetchRes = await execGit(["-C", targetRepoPath, "fetch", "origin", desiredBranch], WORKTREE_FETCH_TIMEOUT_MS)
        fetched = fetchRes.ok
      }

      let checkoutRes
      if (fetched) {
        checkoutRes = await execGit(["-C", targetRepoPath, "checkout", "-B", desiredBranch, "FETCH_HEAD"])
      } else if (repoHeadSha.length > 0 && /^[0-9a-f]{7,40}$/i.test(repoHeadSha)) {
        const hasSha = await execGit(["-C", targetRepoPath, "cat-file", "-e", `${repoHeadSha}^{commit}`])
        checkoutRes = hasSha.ok
          ? await execGit(["-C", targetRepoPath, "checkout", "-B", desiredBranch, repoHeadSha])
          : await execGit(["-C", targetRepoPath, "checkout", "-B", desiredBranch])
      } else {
        checkoutRes = await execGit(["-C", targetRepoPath, "checkout", "-B", desiredBranch])
      }
      if (!checkoutRes.ok) {
        failedRepos.push({
          repoDir: repoDirName,
          error: `git checkout -B ${desiredBranch} failed: ${(checkoutRes.stderr || checkoutRes.stdout).trim()}`
        })
        continue
      }

      let patchApplied = false
      let patchError: string | null = null
      const patchText = typeof repo.patch === "string" ? repo.patch : ""
      if (patchText.length > 0) {
        const patchFile = path.join(os.tmpdir(), `oa-desktop-handoff-${randomBytes(8).toString("hex")}.patch`)
        try {
          fs.writeFileSync(patchFile, patchText, "utf8")
          let applyRes = await execGit(["-C", targetRepoPath, "apply", "--whitespace=nowarn", "--3way", patchFile])
          if (!applyRes.ok) {
            applyRes = await execGit(["-C", targetRepoPath, "apply", "--whitespace=nowarn", patchFile])
          }
          if (applyRes.ok) {
            patchApplied = true
          } else {
            patchError = (applyRes.stderr || applyRes.stdout).trim() || "git apply failed"
          }
        } catch (err) {
          patchError = err instanceof Error ? err.message : String(err)
        } finally {
          try {
            fs.rmSync(patchFile, { force: true })
          } catch {
            // ignore
          }
        }
      }

      let untrackedWritten = 0
      const realRepoPath = fs.realpathSync(targetRepoPath)
      const untracked = Array.isArray(repo.untrackedFiles) ? repo.untrackedFiles : []
      for (const uf of untracked) {
        if (!isObj(uf) || !isSafeDesktopHandoffRelPath(uf.path) || typeof uf.content !== "string") {
          continue
        }
        const targetPath = path.resolve(realRepoPath, uf.path)
        if (!isInsideDesktopRealDir(realRepoPath, targetPath, false)) continue
        try {
          const parentDir = path.dirname(targetPath)
          fs.mkdirSync(parentDir, { recursive: true })
          const realParent = fs.realpathSync(parentDir)
          if (!isInsideDesktopRealDir(realRepoPath, realParent, true)) continue
          let existing: fs.Stats | null = null
          try {
            existing = fs.lstatSync(targetPath)
          } catch {
            existing = null
          }
          if (existing && existing.isSymbolicLink()) continue
          fs.writeFileSync(targetPath, uf.content, "utf8")
          untrackedWritten += 1
        } catch {
          // ignore single file write failure
        }
      }

      if (patchError !== null) {
        failedRepos.push({ repoDir: repoDirName, error: patchError })
        continue
      }

      const [finalBranchRes, finalHeadRes] = await Promise.all([
        execGit(["-C", targetRepoPath, "rev-parse", "--abbrev-ref", "HEAD"]),
        execGit(["-C", targetRepoPath, "rev-parse", "HEAD"])
      ])
      appliedRepos.push({
        repoDir: repoDirName,
        branch: finalBranchRes.ok ? finalBranchRes.stdout.trim() : desiredBranch,
        headSha: finalHeadRes.ok ? finalHeadRes.stdout.trim() : repoHeadSha,
        fetched,
        patchApplied,
        untrackedWritten,
        worktreePath: realRepoPath
      })
    }

    const primary = appliedRepos[0]
    return {
      ok: failedRepos.length === 0,
      action: "apply",
      result: {
        ok: failedRepos.length === 0,
        target: "desktop",
        branchName: primary?.branch || requestedBranch,
        headSha: primary?.headSha || snapshotHeadSha,
        appliedRepos,
        failedRepos
      }
    }
  }

  return {
    ok: false,
    status: 400,
    code: "invalid_request",
    error: `Unsupported desktop handoff action: ${String(req.action ?? "")}`
  }
}

export const executeDesktopHandoffCommand = async (
  command: unknown,
  {
    realRoots = [],
    admittedWorktreeRoots = [],
    worktreeOpts = undefined,
    onAdmitWorktree = undefined
  }: DesktopHandoffHandlerOptions = {}
): Promise<DesktopCommandExecutionOutcome | null> => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_HANDOFF_COMMAND_PREFIX)) {
    return null
  }
  const startedAt = Date.now()
  const rest = command.slice(DESKTOP_HANDOFF_COMMAND_PREFIX.length).trim()
  let rawJson = rest
  if (rest.startsWith("b64:")) {
    const encoded = rest.slice(4)
    if (!/^[A-Za-z0-9_-]*$/.test(encoded)) {
      const errRes = {
        ok: false,
        status: 400,
        code: "invalid_request",
        error: "Malformed base64url payload for __oa_handoff__ command."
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
      const errRes = {
        ok: false,
        status: 400,
        code: "invalid_request",
        error: "Malformed base64url payload for __oa_handoff__ command."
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
    const errRes = {
      ok: false,
      status: 400,
      code: "invalid_request",
      error: "Malformed JSON payload for __oa_handoff__ command."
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

  let response: DesktopHandoffResponse
  try {
    response = await handleDesktopHandoffRequest(parsed, {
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
