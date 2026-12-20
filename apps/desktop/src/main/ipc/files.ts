// Firm reason: 6 (Electron main workspace filesystem, external editor launch, and folder-switch IPC domain handlers #14325).
import type { DesktopFilesIdeMethod } from "@openagentsinc/shared/electron-bridge.ts"
import { detectInstalledExternalApps, openPathInExternalApp } from "../files/apps.ts"
import {
  listWorkspaceDirectory,
  readWorkspaceFile,
  resolveWorkspaceAbsolutePath,
  searchWorkspaceFiles,
  writeWorkspaceFile
} from "../ide/files.ts"
import { revealInFileManager } from "../native.ts"
import { shouldBypassCloudAuthForSubmit } from "../providers/byokDesktopHelpers.ts"
import type { IdeInvokeContext } from "./ipcTypes.ts"

const FILES_METHODS = new Set<DesktopFilesIdeMethod>([
  "ideListDir",
  "ideSearchFiles",
  "ideReadFile",
  "ideWriteFile",
  "ideRevealPath",
  "ideDetectApps",
  "ideOpenInApp",
  "idePickFolder",
  "ideSwitchFolder"
])

export function isFilesIdeMethod(method: string): method is DesktopFilesIdeMethod {
  return FILES_METHODS.has(method as DesktopFilesIdeMethod)
}

export async function handleFilesIdeInvoke(
  ctx: IdeInvokeContext,
  method: DesktopFilesIdeMethod,
  params: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const rt = ctx.ensureRuntime()

  switch (method) {
    case "ideListDir": {
      const relDir = typeof params["relDir"] === "string" ? params["relDir"] : ""
      return await listWorkspaceDirectory(rt.activeCwd, relDir)
    }

    case "ideSearchFiles": {
      const query = typeof params["query"] === "string" ? params["query"] : ""
      const limit =
        typeof params["limit"] === "number" ? Math.max(1, Math.min(200, params["limit"])) : 60
      return { ok: true, files: await searchWorkspaceFiles(rt.activeCwd, query, limit) }
    }

    case "ideReadFile": {
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      return (await readWorkspaceFile(rt.activeCwd, relPath)) as unknown as Record<string, unknown>
    }

    case "ideWriteFile": {
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      const content = typeof params["content"] === "string" ? params["content"] : ""
      const res = await writeWorkspaceFile(rt.activeCwd, relPath, content)
      if (res.ok) {
        void ctx.refreshGitStatusAndPush().catch(() => undefined)
      }
      return res as unknown as Record<string, unknown>
    }

    case "ideRevealPath": {
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      const abs = relPath ? await resolveWorkspaceAbsolutePath(rt.activeCwd, relPath) : rt.activeCwd
      return { ok: abs ? revealInFileManager(abs) : false }
    }

    case "ideDetectApps": {
      return { ok: true, apps: detectInstalledExternalApps() }
    }

    case "ideOpenInApp": {
      const appId =
        typeof params["appId"] === "string" ? params["appId"] : rt.prefs.preferredEditor
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      const line =
        typeof params["line"] === "number" && Number.isFinite(params["line"])
          ? params["line"]
          : undefined
      const column =
        typeof params["column"] === "number" && Number.isFinite(params["column"])
          ? params["column"]
          : undefined
      const abs = relPath ? await resolveWorkspaceAbsolutePath(rt.activeCwd, relPath) : rt.activeCwd
      if (!abs) return { ok: false, error: "Path not found in workspace." }
      return openPathInExternalApp(appId, abs, {
        ...(line !== undefined ? { line } : {}),
        ...(column !== undefined ? { column } : {}),
        workspaceRoot: rt.activeCwd
      })
    }

    case "idePickFolder": {
      if (
        rt.authVerified ||
        rt.localOnlyMode ||
        shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)
      ) {
        await ctx.pickWorkingDirectory()
      }
      return { ok: true, cwd: rt.activeCwd }
    }

    case "ideSwitchFolder": {
      const target = typeof params["path"] === "string" ? params["path"] : ""
      if (!target) {
        return { ok: false, error: "Folder path is required.", cwd: rt.activeCwd }
      }
      if (
        !(
          rt.authVerified ||
          rt.localOnlyMode ||
          shouldBypassCloudAuthForSubmit(rt.prefs.selectedModel)
        )
      ) {
        return { ok: false, error: "Authentication required.", cwd: rt.activeCwd }
      }
      const res = await rt.cwdSwitcher.requestSwitch(target)
      if (!res.ok) {
        return {
          ok: false,
          canceled: res.reason === "canceled",
          error:
            res.reason === "invalid"
              ? "Folder does not exist."
              : res.reason === "canceled"
                ? "Workspace switch canceled."
                : "Could not switch workspace folder.",
          cwd: rt.activeCwd
        }
      }
      return { ok: true, cwd: rt.activeCwd }
    }
  }
}
