// Firm reason: 6 (Shared typed Electron main IPC handler context contracts #14325).
import type { BrowserWindow } from "electron"
import type { DesktopAuthSession } from "../auth.ts"
import type { DesktopRuntime } from "../desktopRuntime.ts"
import type { GitReviewSnapshot } from "../ide/git.ts"

export interface IdeInvokeContext {
  readonly ensureRuntime: () => DesktopRuntime
  readonly pushIdeEventToWeb: (event: Record<string, unknown>) => void
  readonly refreshGitStatusAndPush: (opts?: {
    readonly minIntervalMs?: number
  }) => Promise<GitReviewSnapshot>
  readonly applyWorkingDirectory: (rawPath: string) => boolean
  readonly pickWorkingDirectory: () => Promise<void>
  readonly handleExportDiagnostics: () => Promise<Record<string, unknown>>
  readonly attachWindowListeners: (win: BrowserWindow) => void
}

export interface DesktopMessageContext {
  readonly ensureRuntime: () => DesktopRuntime
  readonly primaryWindow: () => BrowserWindow | null
  readonly pushEventToWeb: (event: Record<string, unknown>) => void
  readonly pushIdeEventToWeb: (event: Record<string, unknown>) => void
  readonly pushRpcReplyToWeb: (id: string, result: Record<string, unknown>) => void
  readonly pushSubmitAckToWeb: (id: string, accepted: boolean) => void
  readonly pushAuthLocalOnlyToWeb: () => void
  readonly pushAuthStateToWeb: (session: DesktopAuthSession | null) => void
  readonly pushCwdStateToWeb: () => void
  readonly verifyAuthStateAsync: () => Promise<void>
  readonly pickWorkingDirectory: () => Promise<void>
  readonly performLogout: () => Promise<void>
}
