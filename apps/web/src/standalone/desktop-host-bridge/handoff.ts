// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: handoff, #14322).
import { randomBytes } from "node:crypto"
import os from "node:os"
import { Effect, FileSystem, Path } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { desktopBridgeRuntime } from "./bridge-runtime.ts"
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

const isInsideDesktopRealDir = (
  pathSvc: Path.Path,
  realRoot: string,
  realTarget: string,
  allowEqual = false
): boolean => {
  const rel = pathSvc.relative(realRoot, realTarget)
  if (rel === "") return allowEqual
  return rel !== ".." && !rel.startsWith(`..${pathSvc.sep}`) && !pathSvc.isAbsolute(rel)
}

const resolveDesktopHandoffRepoDirEffect = (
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
): Effect.Effect<LocatedHandoffRepo, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fsSvc = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const worktreeRoot = resolveManagedWorktreeRoot(worktreeOpts)
    const threadId = typeof req.threadId === "string" ? req.threadId.trim() : ""
    const explicitCwd = typeof req.cwd === "string" ? req.cwd.trim() : ""
    const rawRepo =
      typeof req.repo === "string" && req.repo.trim().length > 0 ? req.repo.trim() : undefined
    const allowedRoots = [...realRoots, ...Array.from(admittedWorktreeRoots)]

    const existsSafe = (target: string): Effect.Effect<boolean> =>
      fsSvc.exists(target).pipe(
        Effect.catch((err) => {
          recordNonFatalError("desktop-handoff", err, `exists:${target}`)
          return Effect.succeed(false)
        })
      )

    // 1. Prefer an existing managed worktree for threadId
    if (isValidWorktreeThreadId(threadId)) {
      const threadDir = pathSvc.join(worktreeRoot, threadId)
      if (yield* existsSafe(threadDir)) {
        if (rawRepo) {
          const parsedRepo = parseWorktreeRepoSlug(rawRepo)
          if (parsedRepo.ok) {
            const wtPath = pathSvc.join(threadDir, parsedRepo.repoDir)
            const check = checkManagedWorktreeContainment(wtPath, worktreeRoot, {
              requireExisting: true
            })
            if (check.ok && (yield* existsSafe(pathSvc.join(check.canonicalTarget, ".git")))) {
              return { ok: true, repoPath: check.canonicalTarget, repoDir: parsedRepo.repoDir }
            }
          }
        } else {
          const realThreadDir = yield* fsSvc.realPath(threadDir).pipe(
            Effect.catch((err) => {
              recordNonFatalError("desktop-handoff", err, `realPath:${threadDir}`)
              return Effect.succeed<string | null>(null)
            })
          )
          const entries = yield* fsSvc.readDirectory(threadDir).pipe(
            Effect.catch((err) => {
              recordNonFatalError("desktop-handoff", err, `readDirectory:${threadDir}`)
              return Effect.succeed<ReadonlyArray<string>>([])
            })
          )
          for (const entryName of entries) {
            if (entryName.startsWith(".")) continue
            const wtPath = pathSvc.join(threadDir, entryName)
            const info = yield* fsSvc.stat(wtPath).pipe(
              Effect.catch((err) => {
                recordNonFatalError("desktop-handoff", err, `stat:${wtPath}`)
                return Effect.succeed<FileSystem.File.Info | null>(null)
              })
            )
            if (!info || info.type !== "Directory") continue
            const realWt = yield* fsSvc.realPath(wtPath).pipe(
              Effect.catch((err) => {
                recordNonFatalError("desktop-handoff", err, `realPath:${wtPath}`)
                return Effect.succeed<string | null>(null)
              })
            )
            if (!realWt || (realThreadDir && realWt !== pathSvc.join(realThreadDir, entryName))) {
              continue
            }
            const check = checkManagedWorktreeContainment(wtPath, worktreeRoot, {
              requireExisting: true
            })
            if (check.ok && (yield* existsSafe(pathSvc.join(check.canonicalTarget, ".git")))) {
              return { ok: true, repoPath: check.canonicalTarget, repoDir: entryName }
            }
          }
        }
      }
    }

    // 2. Explicit cwd if strictly inside admitted roots or managed worktree root
    if (explicitCwd.length > 0 && (yield* existsSafe(explicitCwd))) {
      const realCwd = yield* fsSvc.realPath(explicitCwd).pipe(
        Effect.catch((err) => {
          recordNonFatalError("desktop-handoff", err, `realPath:${explicitCwd}`)
          return Effect.succeed<string | null>(null)
        })
      )
      if (realCwd) {
        const inAdmitted = allowedRoots.some((r) => isInsideDesktopRealDir(pathSvc, r, realCwd, true))
        const inWorktree = checkManagedWorktreeContainment(realCwd, worktreeRoot, {
          requireExisting: true
        }).ok
        if ((inAdmitted || inWorktree) && (yield* existsSafe(pathSvc.join(realCwd, ".git")))) {
          return { ok: true, repoPath: realCwd, repoDir: pathSvc.basename(realCwd) || "." }
        }
      }
    }

    // 3. Match admitted root directly by repo slug or single admitted git repo
    if (rawRepo) {
      const parsedRepo = parseWorktreeRepoSlug(rawRepo)
      if (parsedRepo.ok) {
        const baseRepo = findBaseRepoForWorktree(parsedRepo.slug, parsedRepo.repoDir, realRoots)
        if (baseRepo && (yield* existsSafe(pathSvc.join(baseRepo, ".git")))) {
          return { ok: true, repoPath: baseRepo, repoDir: parsedRepo.repoDir }
        }
      }
    }

    for (const root of realRoots) {
      if (yield* existsSafe(pathSvc.join(root, ".git"))) {
        return { ok: true, repoPath: root, repoDir: pathSvc.basename(root) || "." }
      }
    }

    return {
      ok: false,
      status: 404,
      code: "not_found",
      error: "No admitted git repository or thread worktree found for handoff."
    }
  })

export const handleDesktopHandoffRequestEffect = (
  req: unknown,
  {
    realRoots = [],
    admittedWorktreeRoots = [],
    worktreeOpts = undefined,
    onAdmitWorktree = undefined
  }: DesktopHandoffHandlerOptions = {}
): Effect.Effect<DesktopHandoffResponse, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fsSvc = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path

    if (!isObj(req)) {
      return {
        ok: false,
        status: 400,
        code: "invalid_request",
        error: "Desktop handoff request must be a JSON object."
      }
    }

    if (req.action === "snapshot") {
      const located = yield* resolveDesktopHandoffRepoDirEffect(req, {
        realRoots,
        admittedWorktreeRoots,
        worktreeOpts
      })
      if (!located.ok) return located

      const repoPath = located.repoPath
      const [branchRes, headRes, remoteRes, diffRes, untrackedRes, namesRes] = yield* Effect.promise(
        () =>
          Promise.all([
            execGit(["-C", repoPath, "rev-parse", "--abbrev-ref", "HEAD"]),
            execGit(["-C", repoPath, "rev-parse", "HEAD"]),
            execGit(["-C", repoPath, "remote", "get-url", "origin"]),
            execGit([
              "-C",
              repoPath,
              "-c",
              "core.quotepath=false",
              "diff",
              "--no-color",
              "--no-ext-diff",
              "--binary",
              "HEAD"
            ]),
            execGit(["-C", repoPath, "ls-files", "--others", "--exclude-standard"]),
            execGit(["-C", repoPath, "diff", "--name-only", "HEAD"])
          ])
      )

      const rawBranch = branchRes.ok ? branchRes.stdout.trim() : ""
      const effectiveBranch =
        rawBranch && rawBranch !== "HEAD" && isValidWorktreeBranchName(rawBranch)
          ? rawBranch
          : typeof req.branchName === "string" && isValidWorktreeBranchName(req.branchName.trim())
            ? req.branchName.trim()
            : "main"
      const headSha = headRes.ok ? headRes.stdout.trim() : ""
      const remoteUrl = remoteRes.ok ? remoteRes.stdout.trim() : ""
      const repoSlug = parseGitHubSlugFromGitConfig(pathSvc.join(repoPath, ".git", "config")) || undefined

      let pushed = false
      let pushError: string | undefined = undefined
      if (
        req.pushBranch !== false &&
        remoteUrl.length > 0 &&
        headSha.length > 0 &&
        isValidWorktreeBranchName(effectiveBranch)
      ) {
        const pushRes = yield* Effect.promise(() =>
          execGit(
            ["-C", repoPath, "push", "-u", "origin", `HEAD:refs/heads/${effectiveBranch}`],
            WORKTREE_FETCH_TIMEOUT_MS
          )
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
      if (
        patchBytes > DESKTOP_HANDOFF_MAX_PATCH_BYTES ||
        totalBytes + patchBytes > DESKTOP_HANDOFF_MAX_TOTAL_BYTES
      ) {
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
        const realRepoRoot = yield* fsSvc.realPath(repoPath).pipe(
          Effect.catch((err) => {
            recordNonFatalError("desktop-handoff", err, `realPath:${repoPath}`)
            return Effect.succeed(repoPath)
          })
        )
        const relPaths = untrackedRes.stdout
          .split("\n")
          .map((s) => s.trim())
          .filter((s) => s.length > 0)
          .slice(0, DESKTOP_HANDOFF_MAX_UNTRACKED_FILES)
        for (const relPath of relPaths) {
          if (!isSafeDesktopHandoffRelPath(relPath)) continue
          dirtyFilesSet.add(relPath)
          const absPath = pathSvc.join(repoPath, relPath)
          const expectedRealPath = pathSvc.resolve(realRepoRoot, relPath)
          const realAbs = yield* fsSvc.realPath(absPath).pipe(
            Effect.catch((err) => {
              recordNonFatalError("desktop-handoff", err, `untracked.realPath:${relPath}`)
              return Effect.succeed<string | null>(null)
            })
          )
          // Skip symlinks (realPath differs from canonical expected path) and dangling symlinks (realPath fails)
          if (!realAbs || realAbs !== expectedRealPath) continue
          const st = yield* fsSvc.stat(absPath).pipe(
            Effect.catch((err) => {
              recordNonFatalError("desktop-handoff", err, `untracked.stat:${relPath}`)
              return Effect.succeed<FileSystem.File.Info | null>(null)
            })
          )
          if (!st || st.type !== "File") continue
          if (Number(st.size) > DESKTOP_HANDOFF_MAX_UNTRACKED_FILE_BYTES) {
            truncated = true
            continue
          }
          const rawBytes = yield* fsSvc.readFile(absPath).pipe(
            Effect.catch((err) => {
              recordNonFatalError("desktop-handoff", err, `untracked.readFile:${relPath}`)
              return Effect.succeed<Uint8Array | null>(null)
            })
          )
          if (!rawBytes) continue
          const raw = Buffer.from(rawBytes)
          if (raw.includes(0)) continue
          const content = raw.toString("utf8")
          const bytes = Buffer.byteLength(content, "utf8")
          if (totalBytes + bytes > DESKTOP_HANDOFF_MAX_TOTAL_BYTES) {
            truncated = true
            break
          }
          totalBytes += bytes
          untrackedFiles.push({ path: relPath, content })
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
        return {
          ok: false,
          status: 400,
          code: "invalid_request",
          error: "Missing git handoff snapshot payload."
        }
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
        (firstSnapshotRepo && typeof firstSnapshotRepo.repoSlug === "string"
          ? firstSnapshotRepo.repoSlug
          : undefined)

      if (rawRepo && isValidWorktreeThreadId(threadId)) {
        const ensured = yield* Effect.promise(() =>
          handleDesktopWorktreeRequest(
            {
              action: "ensure",
              threadId,
              repo: rawRepo,
              branch: requestedBranch,
              ...(typeof req.baseRef === "string" && req.baseRef.trim().length > 0
                ? { baseRef: req.baseRef.trim() }
                : {})
            },
            { realRoots, worktreeOpts, onAdmitWorktree }
          )
        )
        if (ensured.ok && ensured.worktreePath) {
          targetRepoPath = ensured.worktreePath
          targetRepoDir = ensured.repoDir || targetRepoDir
        }
      }

      if (!targetRepoPath) {
        const located = yield* resolveDesktopHandoffRepoDirEffect(req, {
          realRoots,
          admittedWorktreeRoots,
          worktreeOpts
        })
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
          : [
              {
                repoDir: targetRepoDir,
                branch: requestedBranch,
                headSha: snapshotHeadSha,
                patch: "",
                untrackedFiles: []
              }
            ]

      for (const repo of reposToApply) {
        const repoDirName =
          typeof repo.repoDir === "string" && repo.repoDir.length > 0 ? repo.repoDir : targetRepoDir
        const repoHeadSha = typeof repo.headSha === "string" ? repo.headSha : ""
        const desiredBranch =
          typeof req.branchName === "string" && isValidWorktreeBranchName(req.branchName.trim())
            ? req.branchName.trim()
            : isValidWorktreeBranchName(repo.branch)
              ? repo.branch
              : requestedBranch

        let fetched = false
        const remoteRes = yield* Effect.promise(() =>
          execGit(["-C", targetRepoPath, "remote", "get-url", "origin"])
        )
        if (remoteRes.ok && remoteRes.stdout.trim().length > 0) {
          const fetchRes = yield* Effect.promise(() =>
            execGit(["-C", targetRepoPath, "fetch", "origin", desiredBranch], WORKTREE_FETCH_TIMEOUT_MS)
          )
          fetched = fetchRes.ok
        }

        const checkoutRes = yield* Effect.promise(async () => {
          if (fetched) {
            return execGit(["-C", targetRepoPath, "checkout", "-B", desiredBranch, "FETCH_HEAD"])
          }
          if (repoHeadSha.length > 0 && /^[0-9a-f]{7,40}$/i.test(repoHeadSha)) {
            const hasSha = await execGit([
              "-C",
              targetRepoPath,
              "cat-file",
              "-e",
              `${repoHeadSha}^{commit}`
            ])
            return hasSha.ok
              ? execGit(["-C", targetRepoPath, "checkout", "-B", desiredBranch, repoHeadSha])
              : execGit(["-C", targetRepoPath, "checkout", "-B", desiredBranch])
          }
          return execGit(["-C", targetRepoPath, "checkout", "-B", desiredBranch])
        })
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
          const patchFile = pathSvc.join(
            os.tmpdir(),
            `oa-desktop-handoff-${randomBytes(8).toString("hex")}.patch`
          )
          const applyOutcome = yield* Effect.gen(function* () {
            yield* fsSvc.writeFileString(patchFile, patchText)
            const firstApply = yield* Effect.promise(() =>
              execGit(["-C", targetRepoPath, "apply", "--whitespace=nowarn", "--3way", patchFile])
            )
            const applyRes = firstApply.ok
              ? firstApply
              : yield* Effect.promise(() =>
                  execGit(["-C", targetRepoPath, "apply", "--whitespace=nowarn", patchFile])
                )
            if (applyRes.ok) {
              return { applied: true as const, error: null as string | null }
            }
            return {
              applied: false as const,
              error: (applyRes.stderr || applyRes.stdout).trim() || "git apply failed"
            }
          }).pipe(
            Effect.catch((err) =>
              Effect.succeed({
                applied: false as const,
                error: err instanceof Error ? err.message : String(err)
              })
            ),
            Effect.ensuring(
              fsSvc.remove(patchFile, { force: true }).pipe(
                Effect.catch((err) => {
                  recordNonFatalError("desktop-handoff", err, `cleanupPatch:${patchFile}`)
                  return Effect.void
                })
              )
            )
          )
          patchApplied = applyOutcome.applied
          patchError = applyOutcome.error
        }

        let untrackedWritten = 0
        const realRepoPath = yield* fsSvc.realPath(targetRepoPath).pipe(
          Effect.catch((err) => {
            recordNonFatalError("desktop-handoff", err, `realPath:${targetRepoPath}`)
            return Effect.succeed(targetRepoPath)
          })
        )
        const untracked = Array.isArray(repo.untrackedFiles) ? repo.untrackedFiles : []
        for (const uf of untracked) {
          if (
            !isObj(uf) ||
            !isSafeDesktopHandoffRelPath(uf.path) ||
            typeof uf.content !== "string"
          ) {
            continue
          }
          const targetPath = pathSvc.resolve(realRepoPath, uf.path)
          if (!isInsideDesktopRealDir(pathSvc, realRepoPath, targetPath, false)) continue
          const fileContent = uf.content
          const wrote = yield* Effect.gen(function* () {
            const parentDir = pathSvc.dirname(targetPath)
            yield* fsSvc.makeDirectory(parentDir, { recursive: true })
            const realParent = yield* fsSvc.realPath(parentDir)
            if (!isInsideDesktopRealDir(pathSvc, realRepoPath, realParent, true)) return false
            const baseName = pathSvc.basename(targetPath)
            const parentEntries = yield* fsSvc.readDirectory(realParent)
            if (parentEntries.includes(baseName)) {
              const realTarget = yield* fsSvc.realPath(targetPath).pipe(
                Effect.catch(() => Effect.succeed<string | null>(null))
              )
              if (!realTarget || realTarget !== pathSvc.join(realParent, baseName)) {
                return false
              }
              const info = yield* fsSvc.stat(targetPath).pipe(
                Effect.catch(() => Effect.succeed<FileSystem.File.Info | null>(null))
              )
              if (!info || info.type !== "File") return false
            }
            yield* fsSvc.writeFileString(targetPath, fileContent)
            return true
          }).pipe(
            Effect.catch((err) => {
              recordNonFatalError("desktop-handoff", err, `writeUntracked:${uf.path}`)
              return Effect.succeed(false)
            })
          )
          if (wrote) untrackedWritten += 1
        }

        if (patchError !== null) {
          failedRepos.push({ repoDir: repoDirName, error: patchError })
          continue
        }

        const [finalBranchRes, finalHeadRes] = yield* Effect.promise(() =>
          Promise.all([
            execGit(["-C", targetRepoPath, "rev-parse", "--abbrev-ref", "HEAD"]),
            execGit(["-C", targetRepoPath, "rev-parse", "HEAD"])
          ])
        )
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
  })

export const handleDesktopHandoffRequest = (
  req: unknown,
  opts: DesktopHandoffHandlerOptions = {}
): Promise<DesktopHandoffResponse> =>
  desktopBridgeRuntime.runPromise(handleDesktopHandoffRequestEffect(req, opts))

export const executeDesktopHandoffCommandEffect = (
  command: unknown,
  opts: DesktopHandoffHandlerOptions = {}
): Effect.Effect<DesktopCommandExecutionOutcome | null, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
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
      } catch (err) {
        recordNonFatalError("desktop-handoff", err, "decodeBase64Payload")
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
    } catch (err) {
      recordNonFatalError("desktop-handoff", err, "parseJsonPayload")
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

    const response = yield* handleDesktopHandoffRequestEffect(parsed, opts).pipe(
      Effect.catchCause((cause) =>
        Effect.succeed<DesktopHandoffResponse>({
          ok: false,
          status: 500,
          code: "upstream_error",
          error: String(cause)
        })
      )
    )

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
  })

export const executeDesktopHandoffCommand = (
  command: unknown,
  opts: DesktopHandoffHandlerOptions = {}
): Promise<DesktopCommandExecutionOutcome | null> =>
  desktopBridgeRuntime.runPromise(executeDesktopHandoffCommandEffect(command, opts))
