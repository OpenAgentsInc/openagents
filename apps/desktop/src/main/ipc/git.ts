// Firm reason: 6 (Electron main Git review, staging, commit, branch, worktree, and private-ref checkpoint IPC domain handlers #14325/#14342).
import {
  checkGitBusyState,
  deleteGitCheckpoint,
  listGitCheckpoints,
  restoreGitCheckpoint,
  saveGitCheckpoint
} from "@openagentsinc/agent"
import {
  validateIdeGitDiffAllParams,
  type DesktopGitExtendedIdeMethod
} from "../../shared/ipc.ts"
import {
  commitGitChanges,
  createGitWorktree,
  discardGitFile,
  getGitDiffAll,
  getGitFileDiff,
  initGitRepository,
  listGitWorktreesAndBranches,
  stageAllGitFiles,
  stageGitFile,
  switchGitBranch,
  unstageAllGitFiles,
  unstageGitFile
} from "../ide/git.ts"
import type { IdeInvokeContext } from "./ipcTypes.ts"

const GIT_METHODS = new Set<DesktopGitExtendedIdeMethod>([
  "ideGitStatus",
  "ideGitDiff",
  "ideGitDiffAll",
  "ideGitStage",
  "ideGitUnstage",
  "ideGitStageAll",
  "ideGitUnstageAll",
  "ideGitDiscard",
  "ideGitCommit",
  "ideGitInit",
  "ideGitWorktrees",
  "ideGitSwitchBranch",
  "ideGitCreateWorktree",
  "ideGitBusyCheck",
  "ideGitCheckpointSave",
  "ideGitCheckpointRestore",
  "ideGitCheckpointList",
  "ideGitCheckpointDelete"
])

export function isGitIdeMethod(method: string): method is DesktopGitExtendedIdeMethod {
  return GIT_METHODS.has(method as DesktopGitExtendedIdeMethod)
}

export async function handleGitIdeInvoke(
  ctx: IdeInvokeContext,
  method: DesktopGitExtendedIdeMethod,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const rt = ctx.ensureRuntime()

  switch (method) {
    case "ideGitStatus": {
      const git = await ctx.refreshGitStatusAndPush()
      return { ok: true, git }
    }

    case "ideGitDiff": {
      const filePath = typeof params["path"] === "string" ? params["path"] : ""
      const mode = params["mode"] === "staged" ? "staged" : "working"
      return await getGitFileDiff(rt.activeCwd, filePath, mode)
    }

    case "ideGitDiffAll": {
      const { mode } = validateIdeGitDiffAllParams(params)
      return await getGitDiffAll(rt.activeCwd, { mode })
    }

    case "ideGitStage": {
      const filePath = typeof params["path"] === "string" ? params["path"] : ""
      const res = await stageGitFile(rt.activeCwd, filePath)
      const git = await ctx.refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitUnstage": {
      const filePath = typeof params["path"] === "string" ? params["path"] : ""
      const res = await unstageGitFile(rt.activeCwd, filePath)
      const git = await ctx.refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitStageAll": {
      const res = await stageAllGitFiles(rt.activeCwd)
      const git = await ctx.refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitUnstageAll": {
      const res = await unstageAllGitFiles(rt.activeCwd)
      const git = await ctx.refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitDiscard": {
      const filePath = typeof params["path"] === "string" ? params["path"] : ""
      const status = typeof params["status"] === "string" ? params["status"] : "modified"
      const res = await discardGitFile(rt.activeCwd, filePath, status)
      const git = await ctx.refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitCommit": {
      const message = typeof params["message"] === "string" ? params["message"] : ""
      const res = await commitGitChanges(rt.activeCwd, message)
      const git = await ctx.refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitInit": {
      const res = await initGitRepository(rt.activeCwd)
      const git = await ctx.refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitWorktrees": {
      const info = await listGitWorktreesAndBranches(rt.activeCwd)
      return { ok: true, ...info }
    }

    case "ideGitSwitchBranch": {
      const branch = typeof params["branch"] === "string" ? params["branch"] : ""
      const res = await switchGitBranch(rt.activeCwd, branch)
      const git = await ctx.refreshGitStatusAndPush()
      const info = await listGitWorktreesAndBranches(rt.activeCwd)
      return { ...res, git, ...info }
    }

    case "ideGitCreateWorktree": {
      const branch = typeof params["branch"] === "string" ? params["branch"] : ""
      const res = await createGitWorktree(rt.activeCwd, branch)
      if (res.ok && res.path) {
        ctx.applyWorkingDirectory(res.path)
      }
      const info = await listGitWorktreesAndBranches(rt.activeCwd)
      return { ...res, ...info }
    }

    case "ideGitBusyCheck": {
      const res = await checkGitBusyState(rt.activeCwd)
      return { ok: !res.busy, ...res }
    }

    case "ideGitCheckpointSave": {
      const checkpointId =
        typeof params["checkpointId"] === "string" ? params["checkpointId"] : `cp-${Date.now()}`
      const message = typeof params["message"] === "string" ? params["message"] : undefined
      const res = await saveGitCheckpoint({
        cwd: rt.activeCwd,
        checkpointId,
        ...(message ? { message } : {})
      })
      return { ...res }
    }

    case "ideGitCheckpointRestore": {
      const checkpointId = typeof params["checkpointId"] === "string" ? params["checkpointId"] : ""
      const res = await restoreGitCheckpoint({ cwd: rt.activeCwd, checkpointId })
      const git = await ctx.refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitCheckpointList": {
      const checkpoints = await listGitCheckpoints(rt.activeCwd)
      return { ok: true, checkpoints }
    }

    case "ideGitCheckpointDelete": {
      const checkpointId = typeof params["checkpointId"] === "string" ? params["checkpointId"] : ""
      const deleted = await deleteGitCheckpoint(rt.activeCwd, checkpointId)
      return { ok: deleted, checkpointId }
    }
  }
}
