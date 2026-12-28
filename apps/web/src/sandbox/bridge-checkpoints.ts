/**
 * Workspace git diff/untracked checkpoint capture, periodic/shutdown Convex/HTTP
 * checkpoint delivery, async hidden-ref checkpoint lane, and checkpoint restoration
 * for `src/sandbox/bridge-server.ts`.
 *
 * Pure Node + erasable TypeScript (`node --experimental-strip-types` safe).
 */
import { randomBytes } from "node:crypto"
import { Data, Duration, Effect, Fiber, FileSystem, Path, Schedule } from "effect"
import type { HttpClient } from "effect/http"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { buildSanitizedChildEnv } from "@openagentsinc/shared/provider-security.ts"
import {
  CHECKPOINT_MAX_TOTAL_BYTES,
  CHECKPOINT_MAX_UNTRACKED_FILE_BYTES,
  CHECKPOINT_MAX_UNTRACKED_FILES,
  isSafeRelativeFilePath,
  isSafeRepoDir,
  type RepoUntrackedFile,
  type RepoWorkspaceCheckpoint,
  type TurnGitCheckpoint,
  type WorkspaceCheckpoint
} from "@openagentsinc/shared/turn-recovery.ts"
import { CHECKPOINT_BASELINE_TURN } from "@openagentsinc/shared/workspace-core.ts"
import {
  canUseCloudSyncForAccount,
  CHECKPOINT_DEBOUNCE_MS,
  cloudSyncBridge,
  DEFAULT_CALLBACK_URL,
  resolveControlPlaneOrigin,
  runExecEffect,
  sessionIsolation,
  TOKEN,
  workers
} from "./bridge-state.ts"
import type { LiveSandboxWorker } from "./bridge-types.ts"
import { executeSandboxHttpRequestEffect, sandboxRuntime } from "./sandbox-runtime.ts"
import {
  buildSessionIsolationEnv,
  chownSessionPathEffect,
  chownSessionTreeEffect,
  type SessionIsolationContext
} from "./session-isolation.ts"
import { captureGitCheckpointAtRoot, runWithWorkspaceExecContext } from "./workspace.ts"

class BridgeCheckpointError extends Data.TaggedError("BridgeCheckpointError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export const discoverSessionRepoDirsEffect = (
  live: LiveSandboxWorker
): Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fsSvc = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const dirs = new Set<string>()
    const existsSafe = (target: string): Effect.Effect<boolean> =>
      fsSvc.exists(target).pipe(Effect.catch(() => Effect.succeed(false)))

    for (const r of live.activeRepos) {
      if (isSafeRepoDir(r.dir) && (yield* existsSafe(pathSvc.join(live.cwd, r.dir, ".git")))) {
        dirs.add(r.dir)
      }
    }
    for (const d of live.hydratedDirs) {
      if (isSafeRepoDir(d) && (yield* existsSafe(pathSvc.join(live.cwd, d, ".git")))) {
        dirs.add(d)
      }
    }
    const entries = yield* fsSvc.readDirectory(live.cwd).pipe(
      Effect.catch((err) => {
        recordNonFatalError("bridge-checkpoints", err, "discoverSessionRepoDirs.readDirectory")
        return Effect.succeed<ReadonlyArray<string>>([])
      })
    )
    for (const name of entries) {
      if (!isSafeRepoDir(name)) continue
      const entryPath = pathSvc.join(live.cwd, name)
      const info = yield* fsSvc.stat(entryPath).pipe(
        Effect.catch(() => Effect.succeed<FileSystem.File.Info | null>(null))
      )
      if (
        info &&
        info.type === "Directory" &&
        (yield* existsSafe(pathSvc.join(entryPath, ".git")))
      ) {
        dirs.add(name)
      }
    }
    return Array.from(dirs).slice(0, 8)
  })

export const discoverSessionRepoDirs = (live: LiveSandboxWorker): Promise<ReadonlyArray<string>> =>
  sandboxRuntime.runPromise(discoverSessionRepoDirsEffect(live))

export const handledWorkspaceRoutesHint = (sid: string) => {
  const live = workers.get(sid)
  if (!live) return undefined
  const known = new Set<string>()
  for (const r of live.activeRepos) {
    if (isSafeRepoDir(r.dir)) known.add(r.dir)
  }
  for (const d of live.hydratedDirs) {
    if (isSafeRepoDir(d)) known.add(d)
  }
  return {
    cwd: live.cwd,
    knownRepos: Array.from(known).slice(0, 8)
  }
}

export const captureWorkspaceCheckpointEffect = (
  live: LiveSandboxWorker,
  reason: WorkspaceCheckpoint["reason"]
): Effect.Effect<WorkspaceCheckpoint, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fsSvc = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const repoDirs = yield* discoverSessionRepoDirsEffect(live)
    const env = buildSanitizedChildEnv(process.env, { GIT_TERMINAL_PROMPT: "0", SSH_CONNECTION: "1" })
    const repos: Array<RepoWorkspaceCheckpoint> = []
    let totalBytes = 0

    for (const dir of repoDirs) {
      const repoPath = pathSvc.join(live.cwd, dir)
      const [branchRes, headRes, diffRes, untrackedRes] = yield* Effect.all(
        [
          runExecEffect("git", ["-C", repoPath, "rev-parse", "--abbrev-ref", "HEAD"], {
            timeoutMs: 2_500,
            env
          }),
          runExecEffect("git", ["-C", repoPath, "rev-parse", "HEAD"], { timeoutMs: 2_500, env }),
          runExecEffect("git", ["-C", repoPath, "diff", "--no-color", "--no-ext-diff", "HEAD"], {
            timeoutMs: 3_000,
            env
          }),
          runExecEffect("git", ["-C", repoPath, "ls-files", "--others", "--exclude-standard"], {
            timeoutMs: 2_500,
            env
          })
        ],
        { concurrency: "unbounded" }
      )

      let patch = diffRes.ok ? diffRes.stdout : ""
      let truncated = false
      const patchBytes = Buffer.byteLength(patch, "utf8")
      if (totalBytes + patchBytes > CHECKPOINT_MAX_TOTAL_BYTES) {
        patch = ""
        truncated = true
      } else {
        totalBytes += patchBytes
      }

      const untrackedFiles: Array<RepoUntrackedFile> = []
      if (untrackedRes.ok && untrackedRes.stdout.length > 0) {
        const paths = untrackedRes.stdout
          .split("\n")
          .map((s) => s.trim())
          .filter((s) => s.length > 0)
          .slice(0, CHECKPOINT_MAX_UNTRACKED_FILES)
        for (const relPath of paths) {
          if (!isSafeRelativeFilePath(relPath)) continue
          const fullPath = pathSvc.join(repoPath, relPath)
          const st = yield* fsSvc.stat(fullPath).pipe(
            Effect.catch((err) => {
              recordNonFatalError("bridge-checkpoints", err, `capture.stat:${relPath}`)
              return Effect.succeed<FileSystem.File.Info | null>(null)
            })
          )
          if (!st || st.type !== "File") continue
          if (Number(st.size) > CHECKPOINT_MAX_UNTRACKED_FILE_BYTES) {
            truncated = true
            continue
          }
          const rawBytes = yield* fsSvc.readFile(fullPath).pipe(
            Effect.catch((err) => {
              recordNonFatalError("bridge-checkpoints", err, `capture.readFile:${relPath}`)
              return Effect.succeed<Uint8Array | null>(null)
            })
          )
          if (!rawBytes) continue
          const raw = Buffer.from(rawBytes)
          if (raw.includes(0)) continue // skip binary files
          const content = raw.toString("utf8")
          const contentBytes = Buffer.byteLength(content, "utf8")
          if (totalBytes + contentBytes > CHECKPOINT_MAX_TOTAL_BYTES) {
            truncated = true
            break
          }
          totalBytes += contentBytes
          untrackedFiles.push({ path: relPath, content })
        }
      }

      if (patch.length > 0 || untrackedFiles.length > 0 || truncated) {
        repos.push({
          dir,
          branch: branchRes.ok ? branchRes.stdout.trim() : "",
          headSha: headRes.ok ? headRes.stdout.trim() : "",
          patch,
          untrackedFiles,
          ...(truncated ? { truncated: true } : {})
        })
      }
    }

    return {
      version: 1,
      capturedAtMs: Date.now(),
      reason,
      repos
    }
  })

export const captureWorkspaceCheckpoint = (
  live: LiveSandboxWorker,
  reason: WorkspaceCheckpoint["reason"]
): Promise<WorkspaceCheckpoint> =>
  sandboxRuntime.runPromise(captureWorkspaceCheckpointEffect(live, reason))

export const sendWorkspaceCheckpointEffect = (
  live: LiveSandboxWorker,
  reason: WorkspaceCheckpoint["reason"]
): Effect.Effect<
  boolean,
  never,
  FileSystem.FileSystem | Path.Path | HttpClient.HttpClient
> =>
  Effect.gen(function* () {
    if (live.checkpointing) {
      if (reason !== "shutdown") return false
      yield* Effect.sleep(Duration.millis(50)).pipe(
        Effect.repeat({
          while: () => live.checkpointing,
          schedule: Schedule.recurs(30)
        }),
        Effect.timeoutOption(Duration.millis(1_500))
      )
      if (live.checkpointing) return false
    }
    if (live.accountId.length === 0 || live.currentTurnId.length === 0) return false
    const useCloudSync = canUseCloudSyncForAccount(live.accountId) && cloudSyncBridge !== null
    const cpOrigin = resolveControlPlaneOrigin(live.callbackUrl)
    if (
      !useCloudSync &&
      live.callbackUrl.length === 0 &&
      DEFAULT_CALLBACK_URL.length === 0 &&
      !cpOrigin
    ) {
      return false
    }
    live.checkpointing = true
    return yield* Effect.gen(function* () {
      const checkpoint = yield* captureWorkspaceCheckpointEffect(live, reason)
      live.dirtySinceCheckpoint = false
      if (checkpoint.repos.length === 0 && reason === "periodic") return true
      if (useCloudSync && cloudSyncBridge) {
        yield* Effect.tryPromise({
          try: () =>
            cloudSyncBridge!.updateTurnCheckpoint({
              accountId: live.accountId,
              turnId: live.currentTurnId,
              workspace: checkpoint
            }),
          catch: (cause) =>
            new BridgeCheckpointError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause
            })
        })
        return true
      }
      if (!cpOrigin) return false
      const res = yield* executeSandboxHttpRequestEffect(
        `${cpOrigin}/api/internal/sandbox/checkpoint`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(TOKEN.length > 0 ? { "x-oa-sandbox-token": TOKEN } : {})
          },
          body: JSON.stringify({
            accountId: live.accountId,
            conversation: live.sessionId,
            turn: live.currentTurnId,
            checkpoint
          })
        },
        4_000
      )
      return res.ok
    }).pipe(
      Effect.catch((err) => {
        recordNonFatalError("bridge-checkpoints", err, `sendWorkspaceCheckpoint:${reason}`)
        return Effect.succeed(false)
      }),
      Effect.ensuring(
        Effect.sync(() => {
          live.checkpointing = false
        })
      )
    )
  })

export const sendWorkspaceCheckpoint = (
  live: LiveSandboxWorker,
  reason: WorkspaceCheckpoint["reason"]
): Promise<boolean> =>
  sandboxRuntime.runPromise(sendWorkspaceCheckpointEffect(live, reason))

export const cancelWorkspaceCheckpointTimer = (live: LiveSandboxWorker): void => {
  const fiber = live.checkpointTimer
  live.checkpointTimer = null
  if (fiber !== null) {
    sandboxRuntime.runFork(Fiber.interrupt(fiber))
  }
}

export const scheduleWorkspaceCheckpoint = (live: LiveSandboxWorker) => {
  if (live.shuttingDown || !live.running) return
  if (live.accountId.length === 0) return
  if (!canUseCloudSyncForAccount(live.accountId) && live.callbackUrl.length === 0) return
  live.dirtySinceCheckpoint = true
  if (live.checkpointTimer !== null) return
  live.checkpointTimer = sandboxRuntime.runFork(
    Effect.sleep(Duration.millis(CHECKPOINT_DEBOUNCE_MS)).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          live.checkpointTimer = null
          if (!live.dirtySinceCheckpoint || !live.running || live.shuttingDown) {
            return Effect.void
          }
          return sendWorkspaceCheckpointEffect(live, "periodic").pipe(Effect.asVoid)
        })
      )
    )
  )
}

/**
 * Serialized, async per-thread hidden-ref checkpoint capture lane.
 * Writes `refs/openagents/checkpoints/<sessionId>/<turnId>` (or `baseline`)
 * via an isolated temp GIT_INDEX_FILE without blocking turn completion, and
 * indexes the resulting ref on Convex `turns`.
 */
export const enqueueTurnGitCheckpoint = (
  live: LiveSandboxWorker,
  turnId: string,
  isBaseline: boolean
): Promise<void> => {
  if (live.shuttingDown) return Promise.resolve()
  const run = live.gitCheckpointQueue.then(async () => {
    if (live.shuttingDown) return
    try {
      const iso = sessionIsolation.getSession(live.sessionId)
      const knownRepos = await discoverSessionRepoDirs(live)
      const captured = await runWithWorkspaceExecContext(iso, () =>
        captureGitCheckpointAtRoot(live.cwd, {
          threadId: live.sessionId,
          turnId: isBaseline ? CHECKPOINT_BASELINE_TURN : turnId,
          isBaseline,
          source: "cloud_sandbox",
          knownRepos
        })
      )
      if (isBaseline || captured.status !== "ready" || captured.repos.length === 0) {
        return
      }
      const gitCheckpoint: TurnGitCheckpoint = {
        ref: captured.ref,
        ...(captured.baselineRef !== undefined ? { baselineRef: captured.baselineRef } : {}),
        capturedAtMs: captured.capturedAtMs,
        status: "ready",
        source: "cloud_sandbox",
        repos: captured.repos.map((r) => ({
          dir: r.dir,
          ref: r.ref,
          commitSha: r.commitSha,
          headSha: r.headSha,
          branch: r.branch,
          ...(r.fileCount !== undefined ? { fileCount: r.fileCount } : {}),
          ...(r.additions !== undefined ? { additions: r.additions } : {}),
          ...(r.deletions !== undefined ? { deletions: r.deletions } : {})
        }))
      }
      if (canUseCloudSyncForAccount(live.accountId) && cloudSyncBridge) {
        await cloudSyncBridge.saveTurnGitCheckpoint({
          accountId: live.accountId,
          turnId,
          checkpointRef: captured.ref,
          gitCheckpoint
        })
      }
    } catch (err) {
      // Checkpoint indexing is strictly best-effort and never fails the turn
      recordNonFatalError("bridge-checkpoints", err, "enqueueTurnGitCheckpoint")
    }
  })
  live.gitCheckpointQueue = run.catch((err: unknown) => {
    recordNonFatalError("bridge-checkpoints", err, "gitCheckpointQueue")
  })
  return run
}

export const restoreWorkspaceCheckpointEffect = (
  sessionCwd: string,
  checkpoint: WorkspaceCheckpoint,
  iso?: SessionIsolationContext
): Effect.Effect<
  { readonly appliedRepos: ReadonlyArray<string>; readonly failedRepos: ReadonlyArray<string> },
  never,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const fsSvc = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const appliedRepos: Array<string> = []
    const failedRepos: Array<string> = []
    const env = buildSanitizedChildEnv(process.env, {
      ...(iso ? buildSessionIsolationEnv(iso) : {}),
      GIT_TERMINAL_PROMPT: "0",
      SSH_CONNECTION: "1"
    })

    for (const repo of checkpoint.repos) {
      if (!isSafeRepoDir(repo.dir)) continue
      const repoPath = pathSvc.resolve(sessionCwd, repo.dir)
      if (!repoPath.startsWith(`${pathSvc.resolve(sessionCwd)}${pathSvc.sep}`)) continue
      const hasGit = yield* fsSvc
        .exists(pathSvc.join(repoPath, ".git"))
        .pipe(Effect.catch(() => Effect.succeed(false)))
      if (!hasGit) {
        failedRepos.push(repo.dir)
        continue
      }

      let ok = true
      if (repo.patch.length > 0) {
        const patchFile = pathSvc.join(
          iso?.tmpDir ?? "/tmp",
          `oa-ckpt-${randomBytes(8).toString("hex")}.patch`
        )
        const patchOk = yield* Effect.gen(function* () {
          yield* fsSvc.writeFileString(patchFile, repo.patch)
          yield* fsSvc.chmod(patchFile, 0o600).pipe(Effect.catch(() => Effect.void))
          yield* chownSessionPathEffect(iso, patchFile, 0o600)
          const firstApply = yield* runExecEffect(
            "git",
            ["-C", repoPath, "apply", "--whitespace=nowarn", "--3way", patchFile],
            { timeoutMs: 10_000, env, uid: iso?.uid, gid: iso?.gid }
          )
          const applied = firstApply.ok
            ? firstApply
            : yield* runExecEffect(
                "git",
                ["-C", repoPath, "apply", "--whitespace=nowarn", patchFile],
                { timeoutMs: 10_000, env, uid: iso?.uid, gid: iso?.gid }
              )
          return applied.ok
        }).pipe(
          Effect.catch((err) => {
            recordNonFatalError("bridge-checkpoints", err, `restorePatch:${repo.dir}`)
            return Effect.succeed(false)
          }),
          Effect.ensuring(
            fsSvc.remove(patchFile, { force: true }).pipe(
              Effect.catch((err) => {
                recordNonFatalError("bridge-checkpoints", err, `cleanupPatch:${patchFile}`)
                return Effect.void
              })
            )
          )
        )
        if (!patchOk) ok = false
      }

      for (const uf of repo.untrackedFiles) {
        if (!isSafeRelativeFilePath(uf.path)) continue
        const target = pathSvc.resolve(repoPath, uf.path)
        if (!target.startsWith(`${repoPath}${pathSvc.sep}`)) continue
        const wrote = yield* Effect.gen(function* () {
          const parentDir = pathSvc.dirname(target)
          yield* fsSvc.makeDirectory(parentDir, { recursive: true })
          yield* chownSessionTreeEffect(iso, parentDir)
          yield* fsSvc.writeFileString(target, uf.content)
          yield* chownSessionPathEffect(iso, target)
          return true
        }).pipe(
          Effect.catch((err) => {
            recordNonFatalError("bridge-checkpoints", err, `restoreUntracked:${uf.path}`)
            return Effect.succeed(false)
          })
        )
        if (!wrote) ok = false
      }

      if (ok) appliedRepos.push(repo.dir)
      else failedRepos.push(repo.dir)
    }

    return { appliedRepos, failedRepos }
  })

export const restoreWorkspaceCheckpoint = (
  sessionCwd: string,
  checkpoint: WorkspaceCheckpoint,
  iso?: SessionIsolationContext
): Promise<{ readonly appliedRepos: ReadonlyArray<string>; readonly failedRepos: ReadonlyArray<string> }> =>
  sandboxRuntime.runPromise(restoreWorkspaceCheckpointEffect(sessionCwd, checkpoint, iso))
