// Firm reason: 6 (Shared Electron main DesktopRuntime state contract for modular IPC routers and smoke checks).
import type { OpenAgentsEngine } from "@openagentsinc/agent"
import type {
  ErgoEndpointStatus,
  FireworksEndpointStatus,
  SubqEndpointStatus
} from "../shared/ipc.ts"
import type { DesktopAuthManager } from "./auth.ts"
import type { GitReviewSnapshot } from "./ide/git.ts"
import type { DesktopTerminalManager } from "./ide/terminal.ts"
import type { getDesktopLogger } from "./logging.ts"
import type { ErgoLocalSupervisor } from "./psionic/ergo-local.ts"
import type { PsionicLocalModelManager } from "./psionic/index.ts"
import type { LocalModelController } from "./psionic/localModelController.ts"
import type { DesktopPrefs, getSharedDesktopStore } from "./storage.ts"
import type { DesktopWindowRegistry } from "./windows/registry.ts"
import type { DesktopWindowBus } from "./windows/windowBus.ts"
import type { AuthModeCoordinator } from "./authModeCoordinator.ts"
import type { WorkingDirectorySwitcher } from "./workspace/workingDirSwitcher.ts"
import type { CoworkVmManager } from "./vm/coworkVmManager.ts"
import type { ClaudeDelegateManager } from "./delegates/claudeDelegateManager.ts"
import type { ClaudeDelegateStatus } from "./delegates/claudeDelegateTypes.ts"

export interface DesktopRuntime {
  readonly logger: ReturnType<typeof getDesktopLogger>
  readonly store: ReturnType<typeof getSharedDesktopStore>
  readonly windows: DesktopWindowRegistry
  readonly windowBus: DesktopWindowBus
  readonly authCoordinator: AuthModeCoordinator
  readonly authManager: DesktopAuthManager
  readonly terminalManager: DesktopTerminalManager
  readonly psionic: PsionicLocalModelManager
  readonly ergoLocal: ErgoLocalSupervisor
  readonly localModels: LocalModelController
  readonly engine: OpenAgentsEngine
  readonly claudeDelegate: ClaudeDelegateManager
  readonly coworkVmManager?: CoworkVmManager | undefined
  prefs: DesktopPrefs
  ergoStatus: ErgoEndpointStatus
  subqStatus: SubqEndpointStatus
  fireworksStatus: FireworksEndpointStatus
  claudeDelegateStatus: ClaudeDelegateStatus | null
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
}
