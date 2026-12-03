/**
 * Workspace git diff/untracked checkpoint capture, periodic/shutdown Convex/HTTP
 * checkpoint delivery, async hidden-ref checkpoint lane, and checkpoint restoration
 * for `src/sandbox/bridge-server.ts`.
 *
 * Pure Node + erasable TypeScript (`node --experimental-strip-types` safe).
 */
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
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
  canUseConvexForAccount,
  CHECKPOINT_DEBOUNCE_MS,
  convexBridge,
  DEFAULT_CALLBACK_URL,
  resolveControlPlaneOrigin,
  runExec,
  sessionIsolation,
  TOKEN,
  workers
} from "./bridge-state.ts"
import type { LiveSandboxWorker } from "./bridge-types.ts"
import {
  buildSessionIsolationEnv,
  chownSessionPath,
  chownSessionTree,
  type SessionIsolationContext
} from "./session-isolation.ts"
import { captureGitCheckpointAtRoot, runWithWorkspaceExecContext } from "./workspace.ts"

export const discoverSessionRepoDirs = (live: LiveSandboxWorker): ReadonlyArray<string> => {
  const dirs = new Set<string>()
  for (const r of live.activeRepos) {
    if (isSafeRepoDir(r.dir) && fs.existsSync(path.join(live.cwd, r.dir, ".git"))) {
      dirs.add(r.dir)
    }
  }
  for (const d of live.hydratedDirs) {
    if (isSafeRepoDir(d) && fs.existsSync(path.join(live.cwd, d, ".git"))) {
      dirs.add(d)
    }
  }
  try {
    for (const entry of fs.readdirSync(live.cwd, { withFileTypes: true })) {
      if (entry.isDirectory() && isSafeRepoDir(entry.name)) {
        if (fs.existsSync(path.join(live.cwd, entry.name, ".git"))) {
          dirs.add(entry.name)
        }
      }
    }
  } catch {
    // ignore scan failure
  }
  return Array.from(dirs).slice(0, 8)
}

export const handledWorkspaceRoutesHint = (sid: string) => {
  const live = workers.get(sid)
  if (!live) return undefined
  return {
    cwd: live.cwd,
    knownRepos: discoverSessionRepoDirs(live)
  }
}

export const captureWorkspaceCheckpoint = async (
  live: LiveSandboxWorker,
  reason: WorkspaceCheckpoint["reason"]
): Promise<WorkspaceCheckpoint> => {
  const repoDirs = discoverSessionRepoDirs(live)
  const env = buildSanitizedChildEnv(process.env, { GIT_TERMINAL_PROMPT: "0", SSH_CONNECTION: "1" })
  const repos: Array<RepoWorkspaceCheckpoint> = []
  let totalBytes = 0

  for (const dir of repoDirs) {
    const repoPath = path.join(live.cwd, dir)
    const [branchRes, headRes, diffRes, untrackedRes] = await Promise.all([
      runExec("git", ["-C", repoPath, "rev-parse", "--abbrev-ref", "HEAD"], { timeoutMs: 2_500, env }),
      runExec("git", ["-C", repoPath, "rev-parse", "HEAD"], { timeoutMs: 2_500, env }),
      runExec("git", ["-C", repoPath, "diff", "--no-color", "--no-ext-diff", "HEAD"], { timeoutMs: 3_000, env }),
      runExec("git", ["-C", repoPath, "ls-files", "--others", "--exclude-standard"], { timeoutMs: 2_500, env })
    ])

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
        const fullPath = path.join(repoPath, relPath)
        try {
          const stat = fs.statSync(fullPath)
          if (!stat.isFile()) continue
          if (stat.size > CHECKPOINT_MAX_UNTRACKED_FILE_BYTES) {
            truncated = true
            continue
          }
          const raw = fs.readFileSync(fullPath)
          if (raw.includes(0)) continue // skip binary files
          const content = raw.toString("utf8")
          const contentBytes = Buffer.byteLength(content, "utf8")
          if (totalBytes + contentBytes > CHECKPOINT_MAX_TOTAL_BYTES) {
            truncated = true
            break
          }
          totalBytes += contentBytes
          untrackedFiles.push({ path: relPath, content })
        } catch {
          // ignore unreadable transient files
        }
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
}

export const sendWorkspaceCheckpoint = async (
  live: LiveSandboxWorker,
  reason: WorkspaceCheckpoint["reason"]
): Promise<boolean> => {
  if (live.checkpointing) {
    if (reason !== "shutdown") return false
    const waitUntil = Date.now() + 1_500
    while (live.checkpointing && Date.now() < waitUntil) {
      await new Promise((r) => setTimeout(r, 50))
    }
    if (live.checkpointing) return false
  }
  if (live.accountId.length === 0 || live.currentTurnId.length === 0) return false
  const useConvex = canUseConvexForAccount(live.accountId) && convexBridge !== null
  if (
    !useConvex &&
    live.callbackUrl.length === 0 &&
    DEFAULT_CALLBACK_URL.length === 0 &&
    !(process.env["OA_CONTROL_PLANE_ORIGIN"] ?? "").trim()
  ) {
    return false
  }
  live.checkpointing = true
  try {
    const checkpoint = await captureWorkspaceCheckpoint(live, reason)
    live.dirtySinceCheckpoint = false
    if (checkpoint.repos.length === 0 && reason === "periodic") return true
    if (useConvex && convexBridge) {
      await convexBridge.updateTurnCheckpoint({
        accountId: live.accountId,
        turnId: live.currentTurnId,
        workspace: checkpoint
      })
      return true
    }
    const cpOrigin = resolveControlPlaneOrigin(live.callbackUrl)
    if (!cpOrigin) return false
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 4_000)
    try {
      const res = await fetch(`${cpOrigin}/api/internal/sandbox/checkpoint`, {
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
        }),
        signal: controller.signal
      })
      return res.ok
    } finally {
      clearTimeout(timer)
    }
  } catch {
    return false
  } finally {
    live.checkpointing = false
  }
}

export const scheduleWorkspaceCheckpoint = (live: LiveSandboxWorker) => {
  if (live.shuttingDown || !live.running) return
  if (live.accountId.length === 0) return
  if (!canUseConvexForAccount(live.accountId) && live.callbackUrl.length === 0) return
  live.dirtySinceCheckpoint = true
  if (live.checkpointTimer !== null) return
  live.checkpointTimer = setTimeout(() => {
    live.checkpointTimer = null
    if (!live.dirtySinceCheckpoint || !live.running || live.shuttingDown) return
    void sendWorkspaceCheckpoint(live, "periodic")
  }, CHECKPOINT_DEBOUNCE_MS)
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
      const captured = await runWithWorkspaceExecContext(iso, () =>
        captureGitCheckpointAtRoot(live.cwd, {
          threadId: live.sessionId,
          turnId: isBaseline ? CHECKPOINT_BASELINE_TURN : turnId,
          isBaseline,
          source: "cloud_sandbox",
          knownRepos: discoverSessionRepoDirs(live)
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
      if (canUseConvexForAccount(live.accountId) && convexBridge) {
        await convexBridge.saveTurnGitCheckpoint({
          accountId: live.accountId,
          turnId,
          checkpointRef: captured.ref,
          gitCheckpoint
        })
      }
    } catch {
      // Checkpoint indexing is strictly best-effort and never fails the turn
    }
  })
  live.gitCheckpointQueue = run.catch(() => undefined)
  return run
}

export const restoreWorkspaceCheckpoint = async (
  sessionCwd: string,
  checkpoint: WorkspaceCheckpoint,
  iso?: SessionIsolationContext
): Promise<{ readonly appliedRepos: ReadonlyArray<string>; readonly failedRepos: ReadonlyArray<string> }> => {
  const appliedRepos: Array<string> = []
  const failedRepos: Array<string> = []
  const env = buildSanitizedChildEnv(process.env, {
    ...(iso ? buildSessionIsolationEnv(iso) : {}),
    GIT_TERMINAL_PROMPT: "0",
    SSH_CONNECTION: "1"
  })

  for (const repo of checkpoint.repos) {
    if (!isSafeRepoDir(repo.dir)) continue
    const repoPath = path.resolve(sessionCwd, repo.dir)
    if (!repoPath.startsWith(`${path.resolve(sessionCwd)}${path.sep}`)) continue
    if (!fs.existsSync(path.join(repoPath, ".git"))) {
      failedRepos.push(repo.dir)
      continue
    }

    let ok = true
    if (repo.patch.length > 0) {
      const patchFile = path.join(
        iso?.tmpDir ?? "/tmp",
        `oa-ckpt-${randomBytes(8).toString("hex")}.patch`
      )
      try {
        fs.writeFileSync(patchFile, repo.patch, { encoding: "utf8", mode: 0o600 })
        chownSessionPath(iso, patchFile, 0o600)
        let applied = await runExec(
          "git",
          ["-C", repoPath, "apply", "--whitespace=nowarn", "--3way", patchFile],
          { timeoutMs: 10_000, env, uid: iso?.uid, gid: iso?.gid }
        )
        if (!applied.ok) {
          applied = await runExec(
            "git",
            ["-C", repoPath, "apply", "--whitespace=nowarn", patchFile],
            { timeoutMs: 10_000, env, uid: iso?.uid, gid: iso?.gid }
          )
        }
        if (!applied.ok) {
          ok = false
        }
      } catch {
        ok = false
      } finally {
        try {
          fs.rmSync(patchFile, { force: true })
        } catch {
          // ignore
        }
      }
    }

    for (const uf of repo.untrackedFiles) {
      if (!isSafeRelativeFilePath(uf.path)) continue
      const target = path.resolve(repoPath, uf.path)
      if (!target.startsWith(`${repoPath}${path.sep}`)) continue
      try {
        const parentDir = path.dirname(target)
        fs.mkdirSync(parentDir, { recursive: true })
        chownSessionTree(iso, parentDir)
        fs.writeFileSync(target, uf.content, "utf8")
        chownSessionPath(iso, target)
      } catch {
        ok = false
      }
    }

    if (ok) appliedRepos.push(repo.dir)
    else failedRepos.push(repo.dir)
  }

  return { appliedRepos, failedRepos }
}
