// Firm reason: 6 (Electron main Git review, staging, commit, branch, and worktree IPC domain handlers #14325).
import type { DesktopGitIdeMethod } from "@openagentsinc/shared/electron-bridge.ts"
import {
  commitGitChanges,
  createGitWorktree,
  discardGitFile,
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

const GIT_METHODS = new Set<DesktopGitIdeMethod>([
  "ideGitStatus",
  "ideGitDiff",
  "ideGitStage",
  "ideGitUnstage",
  "ideGitStageAll",
  "ideGitUnstageAll",
  "ideGitDiscard",
  "ideGitCommit",
  "ideGitInit",
  "ideGitWorktrees",
  "ideGitSwitchBranch",
  "ideGitCreateWorktree"
])

export function isGitIdeMethod(method: string): method is DesktopGitIdeMethod {
  return GIT_METHODS.has(method as DesktopGitIdeMethod)
}

export async function handleGitIdeInvoke(
  ctx: IdeInvokeContext,
  method: DesktopGitIdeMethod,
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
  }
}
