// Firm reason: 6 (Shared Electron main DesktopRuntime state contract & 3-way Psionic sidecar mutual exclusion coordinator #14325 #14337 #14342).
import type {
  AgentQControlCoordinator,
  AntigravityDelegateManager,
  AntigravityDelegateStatus,
  DesktopPsionicServerAttachment,
  DetachedAgentRunnerClient,
  OpenAgentsEngine,
  OpenAgentsEngineEvent,
  SessionMcpHost
} from "@openagentsinc/agent"
import type {
  ErgoEndpointStatus,
  FireworksEndpointStatus,
  SubqEndpointStatus
} from "../shared/ipc.ts"
import type { DesktopAuthManager } from "./auth.ts"
import type { AuthModeCoordinator } from "./authModeCoordinator.ts"
import type { ClaudeDelegateManager } from "./delegates/claudeDelegateManager.ts"
import type { ClaudeDelegateStatus } from "./delegates/claudeDelegateTypes.ts"
import type { GitReviewSnapshot } from "./ide/git.ts"
import type { getDesktopLogger } from "./logging.ts"
import type { DesktopLocalKeyManager } from "./localEncryptionKeyManager.ts"
import type { LocalMemoryBridge } from "./localMemoryBridge.ts"
import type { LocalProjectsStore } from "./localProjectsStore.ts"
import type { LocalTranscriptsStore } from "./localTranscriptsStore.ts"
import type { DesktopMcpAndReviewStore } from "./mcp/desktopMcpStore.ts"
import type { ErgoLocalSupervisor } from "./psionic/ergo-local.ts"
import type { DesktopHostSwarmSync } from "./psionic/desktopHostSwarmSync.ts"
import type { HostInferLocalSupervisor } from "./psionic/host-infer-local.ts"
import type { PsionicLocalModelManager } from "./psionic/index.ts"
import type { LocalModelController } from "./psionic/localModelController.ts"
import type { Qwen4LocalSupervisor } from "./psionic/qwen4-local.ts"
import type { TranscribeLocalSupervisor } from "./psionic/transcribe-local.ts"
import type { DesktopDictationController } from "./dictation.ts"
import type { Qwen4TelemetryHub } from "./psionic/qwen4-telemetry-hub.ts"
import type { AgentQSplitRouter } from "./psionic/agentQSplitRouter.ts"
import type { DesktopPrefs, getSharedDesktopStore } from "./storage.ts"
import type { CoworkVmManager } from "./vm/coworkVmManager.ts"
import type { DesktopWalletRpcHandle } from "./wallet/desktopWalletRpcServer.ts"
import type { Qwen4InferencePopoutController } from "./windows/qwen4-inference-window.ts"
import type { SurgeryStudioPopoutController } from "./windows/surgery-studio-window.ts"
import type { DesktopWindowRegistry } from "./windows/registry.ts"
import type { DesktopWindowBus } from "./windows/windowBus.ts"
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
  readonly hostInferLocal?:
    | Pick<
        HostInferLocalSupervisor,
        "resolveBinaryPath" | "ensureRunning" | "getLocalProxyBaseUrl" | "stop"
      >
    | undefined
  /** When true, Agent Q is streaming from a connected remote inference host so local GPU sidecars are not booted (#14391). */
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
      deps.hostInferLocal?.stop() ?? Promise.resolve(),
      deps.qwen4Local.dispose()
    ])
  }
  const stopNonErgoSidecars = async (): Promise<void> => {
    await Promise.allSettled([
      deps.psionic.stopServer(),
      deps.hostInferLocal?.stop() ?? Promise.resolve(),
      deps.qwen4Local.dispose()
    ])
  }
  const stopNonQwen4Sidecars = async (): Promise<void> => {
    await Promise.allSettled([deps.psionic.stopServer(), deps.ergoLocal.dispose()])
  }

  const maybeRouteThroughHostInfer = async (upstreamBaseUrl: string): Promise<string> => {
    if (!deps.hostInferLocal || deps.hostInferLocal.resolveBinaryPath() === null) {
      return upstreamBaseUrl
    }
    try {
      let port = deps.qwen4Local.getServerSnapshot?.().port ?? null
      if (!port) {
        const parsed = Number.parseInt(new URL(upstreamBaseUrl).port, 10)
        if (Number.isInteger(parsed) && parsed > 0) port = parsed
      }
      await deps.hostInferLocal.ensureRunning(port ? { upstreamPort: port } : undefined)
      return deps.hostInferLocal.getLocalProxyBaseUrl() ?? upstreamBaseUrl
    } catch {
      return upstreamBaseUrl
    }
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
      const upstreamBaseUrl = await deps.qwen4Local.ensureServerBaseUrl()
      return await maybeRouteThroughHostInfer(upstreamBaseUrl)
    },
    restartQwen4Server: async () => {
      if (deps.isRemoteQwen4Active?.()) {
        throw new Error("Local Qwen4 restart bypassed while remote Tailscale inference host is active.")
      }
      await stopNonQwen4Sidecars()
      await deps.hostInferLocal?.stop().catch(() => undefined)
      const upstreamBaseUrl = await deps.qwen4Local.restartServerBaseUrl()
      return await maybeRouteThroughHostInfer(upstreamBaseUrl)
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
  readonly hostInferLocal?: HostInferLocalSupervisor | undefined
  readonly transcribeLocal?: TranscribeLocalSupervisor | undefined
  readonly dictation?: DesktopDictationController | undefined
  readonly qwen4TelemetryHub: Qwen4TelemetryHub
  readonly agentQSplitRouter?: AgentQSplitRouter | undefined
  readonly qwen4Popout: Qwen4InferencePopoutController
  readonly surgeryPopout?: SurgeryStudioPopoutController | undefined
  readonly localModels: LocalModelController
  readonly desktopHostSwarmSync?: DesktopHostSwarmSync | undefined
  walletRpcHandle?: DesktopWalletRpcHandle | null | undefined
  walletRpcReady?: Promise<DesktopWalletRpcHandle | null> | undefined
  readonly engine: OpenAgentsEngine
  readonly agentQControl: AgentQControlCoordinator
  desktopControlManifestPaths: ReadonlyArray<string>
  readonly claudeDelegate: ClaudeDelegateManager
  readonly antigravityDelegate: AntigravityDelegateManager
  readonly localKeyManager?: DesktopLocalKeyManager | null | undefined
  readonly localProjectsStore?: LocalProjectsStore | undefined
  readonly localTranscriptsStore?: LocalTranscriptsStore | undefined
  readonly localMemoryBridge?: LocalMemoryBridge | undefined
  readonly mcpStore: DesktopMcpAndReviewStore
  readonly sessionMcpHost: SessionMcpHost
  readonly psionicServerAttachment?: DesktopPsionicServerAttachment | undefined
  readonly detachedRunner: DetachedAgentRunnerClient
  readonly coworkVmManager?: CoworkVmManager | undefined
  prefs: DesktopPrefs
  ergoStatus: ErgoEndpointStatus
  subqStatus: SubqEndpointStatus
  fireworksStatus: FireworksEndpointStatus
  claudeDelegateStatus: ClaudeDelegateStatus | null
  antigravityDelegateStatus: AntigravityDelegateStatus | null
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
