// Firm reason: 6 (Electron main workspace working-directory switcher, trust boundary checks, and confirmation dialog options).
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  OA_IPC,
  validateIdeInvokePayload,
  type DesktopIdeInvokeRequest,
  type DesktopInitialState
} from "../../shared/ipc.ts"
import { canonicalExistingDirectory } from "../state.ts"
import {
  isTrustedIpcSender,
  type IpcMessageSenderLike,
  type IpcSenderEventLike
} from "../windows/scheme.ts"

export function resolveDevRepoRoot(): string {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url))
    let cur = here
    for (let i = 0; i < 6; i += 1) {
      if (fs.existsSync(path.join(cur, "psionic"))) {
        return cur
      }
      const parent = path.dirname(cur)
      if (parent === cur) break
      cur = parent
    }
  } catch {
    // fall back to cwd
  }
  return process.cwd()
}

export interface TrustedIpcHandlerDeps {
  readonly getInitialState: () => DesktopInitialState
  readonly handleIdeInvoke: (
    payload: DesktopIdeInvokeRequest
  ) => Promise<Record<string, unknown>> | Record<string, unknown>
  readonly handleMessage: (payload: unknown, sender?: IpcMessageSenderLike) => void
  readonly onUntrustedSender?: (channel: string, senderUrl: string | null | undefined) => void
}

export function createTrustedIpcHandlers(deps: TrustedIpcHandlerDeps) {
  return {
    getInitialState: (event: IpcSenderEventLike): DesktopInitialState => {
      if (!isTrustedIpcSender(event)) {
        deps.onUntrustedSender?.(OA_IPC.GET_INITIAL_STATE, event?.senderFrame?.url)
        throw new Error("Untrusted sender.")
      }
      return deps.getInitialState()
    },
    ideInvoke: async (
      event: IpcSenderEventLike,
      payload: unknown
    ): Promise<Record<string, unknown>> => {
      if (!isTrustedIpcSender(event)) {
        deps.onUntrustedSender?.(OA_IPC.IDE_INVOKE, event?.senderFrame?.url)
        return { ok: false, error: "Untrusted sender." }
      }
      const validated = validateIdeInvokePayload(payload)
      if (!validated.ok) {
        return { ok: false, error: validated.error }
      }
      return await deps.handleIdeInvoke(validated.value)
    },
    message: (event: IpcSenderEventLike, payload: unknown): void => {
      if (!isTrustedIpcSender(event)) {
        deps.onUntrustedSender?.(OA_IPC.MESSAGE, event?.senderFrame?.url)
        return
      }
      deps.handleMessage(payload, event.sender ?? undefined)
    }
  }
}

export type WorkingDirectorySwitchResult =
  | { readonly ok: true; readonly prompted: boolean; readonly cwd: string }
  | { readonly ok: false; readonly reason: "invalid" | "canceled" | "busy" | "apply_failed" }

export interface WorkingDirectorySwitcher {
  readonly requestSwitch: (rawPath: string) => Promise<WorkingDirectorySwitchResult>
}

export interface WorkingDirectorySwitchDeps {
  readonly getActiveCwd: () => string
  readonly getRecentCwds: () => ReadonlyArray<string>
  readonly trustedCwds: Set<string>
  readonly confirmNewDirectory: (canonicalPath: string) => Promise<boolean>
  readonly applyDirectory: (canonicalPath: string) => boolean | void
  readonly onRejected?: (
    pathOrRaw: string,
    reason: "invalid" | "canceled" | "busy" | "apply_failed"
  ) => void
}

function isCanonicalDirectoryTrusted(
  canonical: string,
  activeCwd: string,
  recentCwds: ReadonlyArray<string>,
  trustedCwds: ReadonlySet<string>
): boolean {
  if (trustedCwds.has(canonical)) return true
  if (activeCwd === canonical || canonicalExistingDirectory(activeCwd) === canonical) return true
  for (const recent of recentCwds) {
    if (recent === canonical || canonicalExistingDirectory(recent) === canonical) return true
  }
  return false
}

export function createWorkingDirectorySwitcher(
  deps: WorkingDirectorySwitchDeps
): WorkingDirectorySwitcher {
  let confirmInFlight = false

  return {
    requestSwitch: async (rawPath: string): Promise<WorkingDirectorySwitchResult> => {
      const canonical = canonicalExistingDirectory(rawPath)
      if (!canonical) {
        deps.onRejected?.(rawPath, "invalid")
        return { ok: false, reason: "invalid" }
      }

      if (
        isCanonicalDirectoryTrusted(
          canonical,
          deps.getActiveCwd(),
          deps.getRecentCwds(),
          deps.trustedCwds
        )
      ) {
        deps.trustedCwds.add(canonical)
        const applied = deps.applyDirectory(canonical)
        if (applied === false) {
          deps.onRejected?.(canonical, "apply_failed")
          return { ok: false, reason: "apply_failed" }
        }
        return { ok: true, prompted: false, cwd: canonical }
      }

      if (confirmInFlight) {
        deps.onRejected?.(canonical, "busy")
        return { ok: false, reason: "busy" }
      }

      let approved = false
      confirmInFlight = true
      try {
        approved = await deps.confirmNewDirectory(canonical)
      } finally {
        confirmInFlight = false
      }

      if (!approved) {
        deps.onRejected?.(canonical, "canceled")
        return { ok: false, reason: "canceled" }
      }

      const applied = deps.applyDirectory(canonical)
      if (applied === false) {
        deps.onRejected?.(canonical, "apply_failed")
        return { ok: false, reason: "apply_failed" }
      }
      deps.trustedCwds.add(canonical)
      return { ok: true, prompted: true, cwd: canonical }
    }
  }
}


export function buildWorkingDirectoryConfirmDialogOptions(
  canonicalPath: string
): Electron.MessageBoxOptions {
  return {
    type: "warning",
    title: "Change Working Directory",
    message: "Allow OpenAgents to switch to a new workspace folder?",
    detail: `OpenAgents was asked to change the active working directory to:\n\n${canonicalPath}\n\nOnly allow this if you recognize this folder.`,
    buttons: ["Cancel", "Switch Folder"],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  }
}

