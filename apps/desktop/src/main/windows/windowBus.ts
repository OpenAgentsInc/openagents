// Firm reason: 6 (Electron main multi-window renderer broadcast bus, sender-scoped RPC/ACK replies, and single-flight Git review status publisher #14325).
import type { BrowserWindow } from "electron"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { OA_IPC } from "../../shared/ipc.ts"
import type { DesktopRuntime } from "../desktopRuntime.ts"
import { getGitReviewSnapshot, type GitReviewSnapshot } from "../ide/git.ts"
import { isSmokeExitEnabled } from "../smoke/smokeEnv.ts"
import { getEarlyWindow } from "./early.ts"
import type { DesktopWindowRegistry } from "./registry.ts"
import type { IpcMessageSenderLike } from "./scheme.ts"

export interface DesktopWindowBusDeps {
  readonly windows: DesktopWindowRegistry
  readonly getRuntime: () => DesktopRuntime | null
}

export interface DesktopWindowBus {
  readonly primaryWindow: () => BrowserWindow | null
  readonly sendToAllRenderers: (channel: string, payload?: unknown) => void
  readonly sendToFocusedRenderer: (channel: string, payload?: unknown) => void
  readonly pushEventToWeb: (event: Record<string, unknown>) => void
  readonly pushIdeEventToWeb: (event: Record<string, unknown>) => void
  readonly pushRpcReplyToWeb: (
    id: string,
    result: Record<string, unknown>,
    target?: IpcMessageSenderLike | null
  ) => void
  readonly pushSubmitAckToWeb: (
    id: string,
    accepted: boolean,
    target?: IpcMessageSenderLike | null
  ) => void
  readonly focusWebInput: () => void
  readonly pushCwdStateToWeb: () => void
  readonly refreshGitStatusAndPush: (opts?: {
    readonly minIntervalMs?: number
  }) => Promise<GitReviewSnapshot>
  readonly attachWindowListeners: (win: BrowserWindow, onDidFinishLoad: () => void) => void
}

export function createDesktopWindowBus(deps: DesktopWindowBusDeps): DesktopWindowBus {
  const attachedWindows = new WeakSet<BrowserWindow>()

  const primaryWindow = (): BrowserWindow | null =>
    deps.windows.getPrimary() ?? getEarlyWindow()

  const sendToAllRenderers = (channel: string, payload?: unknown): void => {
    const all = deps.windows.all()
    if (all.length > 0) {
      deps.windows.broadcast(channel, payload)
      return
    }
    const fallback = getEarlyWindow()
    if (fallback && !fallback.isDestroyed()) {
      fallback.webContents.send(channel, payload)
    }
  }

  const sendToFocusedRenderer = (channel: string, payload?: unknown): void => {
    const win = primaryWindow()
    if (!win || win.isDestroyed()) return
    win.webContents.send(channel, payload)
  }

  const sendToTargetOrFocusedRenderer = (
    target: IpcMessageSenderLike | null | undefined,
    channel: string,
    payload: unknown
  ): void => {
    if (target && typeof target.send === "function") {
      if (typeof target.isDestroyed === "function" && target.isDestroyed()) return
      target.send(channel, payload)
      return
    }
    sendToFocusedRenderer(channel, payload)
  }

  const pushEventToWeb = (event: Record<string, unknown>): void => {
    sendToAllRenderers(OA_IPC.EVENT, event)
  }

  const pushIdeEventToWeb = (event: Record<string, unknown>): void => {
    sendToAllRenderers(OA_IPC.IDE_EVENT, event)
  }

  const pushRpcReplyToWeb = (
    id: string,
    result: Record<string, unknown>,
    target?: IpcMessageSenderLike | null
  ): void => {
    if (!id) return
    sendToTargetOrFocusedRenderer(target, OA_IPC.RPC, { id, result })
  }

  const pushSubmitAckToWeb = (
    id: string,
    accepted: boolean,
    target?: IpcMessageSenderLike | null
  ): void => {
    if (!id) return
    sendToTargetOrFocusedRenderer(target, OA_IPC.ACK, { id, accepted })
  }

  const focusWebInput = (): void => {
    sendToFocusedRenderer(OA_IPC.FOCUS)
    const rt = deps.getRuntime()
    if (
      rt &&
      rt.authVerified &&
      !rt.localOnlyMode &&
      !isSmokeExitEnabled()
    ) {
      void rt.engine.prewarmInferenceConnection().catch((err) => {
        recordNonFatalError("desktop/window-bus", err, "prewarm-inference-connection")
      })
    }
  }

  const pushCwdStateToWeb = (): void => {
    const rt = deps.getRuntime()
    if (!rt) return
    const payload = {
      kind: "cwd",
      cwd: rt.activeCwd,
      recentCwds: rt.recentCwds
    }
    pushEventToWeb(payload)
    pushIdeEventToWeb(payload)
  }

  const refreshGitStatusAndPush = async (opts?: {
    readonly minIntervalMs?: number
  }): Promise<GitReviewSnapshot> => {
    const rt = deps.getRuntime()
    if (!rt) {
      return {
        isGitRepo: false,
        cwd: process.cwd(),
        branch: "",
        totalAdditions: 0,
        totalDeletions: 0,
        files: []
      }
    }
    if (rt.gitRefreshInFlight) return rt.gitRefreshInFlight
    const minIntervalMs = opts?.minIntervalMs ?? 0
    if (
      minIntervalMs > 0 &&
      rt.lastGitSnapshot &&
      Date.now() - rt.lastGitRefreshAt < minIntervalMs
    ) {
      return rt.lastGitSnapshot
    }
    const cwd = rt.activeCwd
    const pending = getGitReviewSnapshot(cwd)
      .then((snapshot) => {
        rt.lastGitSnapshot = snapshot
        rt.lastGitRefreshAt = Date.now()
        pushIdeEventToWeb({ kind: "git", snapshot })
        return snapshot
      })
      .finally(() => {
        if (rt.gitRefreshInFlight === pending) {
          rt.gitRefreshInFlight = null
        }
      })
    rt.gitRefreshInFlight = pending
    return pending
  }

  const attachWindowListeners = (win: BrowserWindow, onDidFinishLoad: () => void): void => {
    deps.windows.register(win)
    if (attachedWindows.has(win)) return
    attachedWindows.add(win)
    win.on("focus", () => {
      focusWebInput()
      void refreshGitStatusAndPush({ minIntervalMs: 3_000 }).catch((err) => {
        recordNonFatalError("desktop/window-bus", err, "focus-git-refresh")
      })
      const rt = deps.getRuntime()
      if (rt) {
        void rt.authCoordinator.verifyAuthStateOnRecovery("focus").catch((err) => {
          recordNonFatalError("desktop/window-bus", err, "focus-auth-recovery")
        })
      }
    })
    win.webContents.on("did-finish-load", () => {
      pushCwdStateToWeb()
      onDidFinishLoad()
      focusWebInput()
    })
  }

  return {
    primaryWindow,
    sendToAllRenderers,
    sendToFocusedRenderer,
    pushEventToWeb,
    pushIdeEventToWeb,
    pushRpcReplyToWeb,
    pushSubmitAckToWeb,
    focusWebInput,
    pushCwdStateToWeb,
    refreshGitStatusAndPush,
    attachWindowListeners
  }
}
