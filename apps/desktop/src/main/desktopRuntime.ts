// Firm reason: 6 (Shared Electron main DesktopRuntime state contract & 3-way Psionic sidecar mutual exclusion coordinator #14325 #14337 #14342).
import type {
  DesktopPsionicServerAttachment,
  DetachedAgentRunnerClient,
  OpenAgentsEngine,
  OpenAgentsEngineEvent,
  SessionMcpHost
} from "@openagentsinc/agent"
import type {
  ErgoEndpointStatus,
  FireworksEndpointStatus
} from "../shared/ipc.ts"
import type { DesktopAuthManager } from "./auth.ts"
import type { AuthModeCoordinator } from "./authModeCoordinator.ts"
import type { GitReviewSnapshot } from "./ide/git.ts"
import type { getDesktopLogger } from "./logging.ts"
import type { DesktopLocalKeyManager } from "./localEncryptionKeyManager.ts"
import type { LocalMemoryBridge } from "./localMemoryBridge.ts"
import type { LocalProjectsStore } from "./localProjectsStore.ts"
import type { LocalTranscriptsStore } from "./localTranscriptsStore.ts"
import type { DesktopMcpAndReviewStore } from "./mcp/desktopMcpStore.ts"
import type { ErgoLocalSupervisor } from "./psionic/ergo-local.ts"
import type { DesktopHostSwarmSync } from "./psionic/desktopHostSwarmSync.ts"
import type { PsionicLocalModelManager } from "./psionic/index.ts"
import type { LocalModelController } from "./psionic/localModelController.ts"
import type { Qwen4LocalSupervisor } from "./psionic/qwen4-local.ts"
import type { TranscribeLocalSupervisor } from "./psionic/transcribe-local.ts"
import type { DesktopDictationController } from "./dictation.ts"
import type { Qwen4TelemetryHub } from "./psionic/qwen4-telemetry-hub.ts"
import type { DesktopPrefs, getSharedDesktopStore } from "./storage.ts"
import type { CoworkVmManager } from "./vm/coworkVmManager.ts"
import type { Qwen4InferencePopoutController } from "./windows/qwen4-inference-window.ts"
import type { SurgeryStudioPopoutController } from "./windows/surgery-studio-window.ts"
import type { DesktopWindowRegistry } from "./windows/registry.ts"
import type { DesktopWindowBus } from "./windows/windowBus.ts"
import type { DesktopSkillsBridge } from "./ipc/skillsIpc.ts"
import type { WorkingDirectorySwitcher } from "./workspace/workingDirSwitcher.ts"

export interface DesktopSidecarMutualExclusionDeps {
  readonly psionic: Pick<PsionicLocalModelManager, "stopServer">
  readonly localModels: Pick<
    LocalModelController,
    "ensureServerBaseUrl" | "restartServerBaseUrl"
  >
  readonly ergoLocal: Pick<
    ErgoLocalSupervisor,
    "ensureServerBaseUrl" | "restartServerBaseUrl" | "dispose"
  >
  readonly qwen4Local: Pick<
    Qwen4LocalSupervisor,
    "ensureServerBaseUrl" | "restartServerBaseUrl" | "dispose"
  > & {
    readonly getServerSnapshot?: (() => { readonly port: number | null }) | undefined
  }
  readonly isRemoteQwen4Active?: (() => boolean) | undefined
}

export interface DesktopSidecarMutualExclusion {
  readonly ensureServerBaseUrl: () => Promise<string>
  readonly restartServer: () => Promise<string>
  readonly ensureErgoLocalServerBaseUrl: () => Promise<string>
  readonly restartErgoLocalServer: () => Promise<string>
  readonly ensureQwen4ServerBaseUrl: () => Promise<string>
  readonly restartQwen4Server: () => Promise<string>
  readonly stopNonInklingSidecars: () => Promise<void>
}

/**
 * Enforces strict 3-way mutual exclusion across the three local GPU sidecars
 * (`psionic-inkling-serve`, `psionic-ergo-metal`, and `psionic-qwen4-serve`)
 * so two heavy Metal/CUDA models never contend for unified memory or VRAM simultaneously.
 */
export function createDesktopSidecarMutualExclusion(
  deps: DesktopSidecarMutualExclusionDeps
): DesktopSidecarMutualExclusion {
  const stopNonInklingSidecars = async (): Promise<void> => {
    await Promise.allSettled([
      deps.ergoLocal.dispose(),
      deps.qwen4Local.dispose()
    ])
  }
  const stopNonErgoSidecars = async (): Promise<void> => {
    await Promise.allSettled([
      deps.psionic.stopServer(),
      deps.qwen4Local.dispose()
    ])
  }
  const stopNonQwen4Sidecars = async (): Promise<void> => {
    await Promise.allSettled([deps.psionic.stopServer(), deps.ergoLocal.dispose()])
  }

  return {
    ensureServerBaseUrl: async () => {
      await stopNonInklingSidecars()
      return await deps.localModels.ensureServerBaseUrl()
    },
    restartServer: async () => {
      await stopNonInklingSidecars()
      return await deps.localModels.restartServerBaseUrl()
    },
    ensureErgoLocalServerBaseUrl: async () => {
      await stopNonErgoSidecars()
      return await deps.ergoLocal.ensureServerBaseUrl()
    },
    restartErgoLocalServer: async () => {
      await stopNonErgoSidecars()
      return await deps.ergoLocal.restartServerBaseUrl()
    },
    ensureQwen4ServerBaseUrl: async () => {
      if (deps.isRemoteQwen4Active?.()) {
        throw new Error("Local Qwen4 sidecar bypassed while remote Tailscale inference host is active.")
      }
      await stopNonQwen4Sidecars()
      return await deps.qwen4Local.ensureServerBaseUrl()
    },
    restartQwen4Server: async () => {
      if (deps.isRemoteQwen4Active?.()) {
        throw new Error("Local Qwen4 restart bypassed while remote Tailscale inference host is active.")
      }
      await stopNonQwen4Sidecars()
      return await deps.qwen4Local.restartServerBaseUrl()
    },
    stopNonInklingSidecars
  }
}

export interface DesktopRuntime {
  readonly logger: ReturnType<typeof getDesktopLogger>
  readonly store: ReturnType<typeof getSharedDesktopStore>
  readonly windows: DesktopWindowRegistry
  readonly windowBus: DesktopWindowBus
  readonly authCoordinator: AuthModeCoordinator
  readonly authManager: DesktopAuthManager
  readonly psionic: PsionicLocalModelManager
  readonly ergoLocal: ErgoLocalSupervisor
  readonly qwen4Local: Qwen4LocalSupervisor
  readonly transcribeLocal?: TranscribeLocalSupervisor | undefined
  readonly dictation?: DesktopDictationController | undefined
  readonly qwen4TelemetryHub: Qwen4TelemetryHub
  readonly qwen4Popout: Qwen4InferencePopoutController
  readonly surgeryPopout?: SurgeryStudioPopoutController | undefined
  readonly localModels: LocalModelController
  readonly desktopHostSwarmSync?: DesktopHostSwarmSync | undefined
  readonly engine: OpenAgentsEngine
  readonly localKeyManager?: DesktopLocalKeyManager | null | undefined
  readonly localProjectsStore?: LocalProjectsStore | undefined
  readonly localTranscriptsStore?: LocalTranscriptsStore | undefined
  readonly localMemoryBridge?: LocalMemoryBridge | undefined
  readonly mcpStore: DesktopMcpAndReviewStore
  readonly sessionMcpHost: SessionMcpHost
  readonly skillsBridge?: DesktopSkillsBridge | undefined
  readonly psionicServerAttachment?: DesktopPsionicServerAttachment | undefined
  readonly detachedRunner: DetachedAgentRunnerClient
  readonly coworkVmManager?: CoworkVmManager | undefined
  prefs: DesktopPrefs
  ergoStatus: ErgoEndpointStatus
  fireworksStatus: FireworksEndpointStatus
  authVerified: boolean
  localOnlyMode: boolean
  authCheckInFlight: boolean
  activeCwd: string
  recentCwds: ReadonlyArray<string>
  readonly trustedCwds: Set<string>
  readonly cwdSwitcher: WorkingDirectorySwitcher
  lastGitSnapshot: GitReviewSnapshot | null
  gitRefreshInFlight: Promise<GitReviewSnapshot> | null
  lastGitRefreshAt: number
  readonly replyPreviewByConv: Map<string, string>
  readonly pendingApprovalIds: Set<string>
  readonly pendingQuestions?:
    | Map<string, Extract<OpenAgentsEngineEvent, { readonly kind: "question_asked" }>>
    | undefined
}
