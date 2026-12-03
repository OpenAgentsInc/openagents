import type { Context, Effect, Option, PubSub, Scope } from "effect"
import type {
  ApproveRequest,
  HealthResponse,
  StartTurnRequest,
  SteerRequest,
  StopRequest
} from "@openagentsinc/shared/api.ts"
import type {
  AgentRuntimeCapabilities,
  AgentRuntimeKind
} from "@openagentsinc/shared/agent-runtimes.ts"
import type {
  ContextHandoffRecord,
  HandoffGitStateContext,
  PortableHandoffResult
} from "@openagentsinc/shared/context-handoff.ts"
import type {
  GitHandoffApplyResult,
  GitHandoffSnapshot
} from "@openagentsinc/shared/git-handoff.ts"
import type { GoalLifecycleState } from "@openagentsinc/shared/goal-verification.ts"
import type { FireLoopVerdict } from "@openagentsinc/shared/hybrid-offload.ts"
import type { ProviderHarness } from "@openagentsinc/shared/provider-adapter-core.ts"
import type { TurnExecutionRoute } from "@openagentsinc/shared/sandbox-boot-decision.ts"
import type { WorkspaceCheckpoint } from "@openagentsinc/shared/turn-recovery.ts"
import type {
  QueuedTurnItem,
  SessionSnapshot
} from "@openagentsinc/shared/wire.ts"
import type { McpCredentialVault } from "../../mcp/CredentialVault.ts"
import type { McpGateway } from "../../mcp/Gateway.ts"
import type { ScopedConnectorService } from "../connectors/ScopedConnectorService.ts"
import type { AgentRuntimeStore } from "../AgentRuntimeStore.ts"
import type { CreditLedgerService } from "../CreditLedgerService.ts"
import type { DesktopHostHub } from "../DesktopHostHub.ts"
import type { EnvironmentStore } from "../EnvironmentStore.ts"
import type { FireLoopMonitor } from "../FireLoopMonitor.ts"
import type { GitHubConnectionStore } from "../GitHubConnectionStore.ts"
import type { GitHubPrService } from "../GitHubPrService.ts"
import type { GoalVerifier } from "../GoalVerifier.ts"
import type { MemoryLedgerStore } from "../MemoryLedgerStore.ts"
import type { MobilePushService } from "../MobilePushService.ts"
import type { ProjectWorkspaceStore } from "../ProjectWorkspaceStore.ts"
import type { ProviderAccountService } from "../ProviderAccountService.ts"
import type {
  AttachedWorkerSession,
  RecallPair,
  WorkerBackend,
  WorkerBackendMode
} from "../SandboxBridge.ts"
import type { SessionEventStoreApi } from "../SessionEventStore.ts"
import type { SessionUploadStore } from "../SessionUploadStore.ts"
import type { TeamProjectStore } from "../TeamProjectStore.ts"
import type { WorkOSService } from "../WorkOSContract.ts"
import type { WorkspaceService } from "../WorkspaceService.ts"

export class SessionHubError {
  readonly _tag = "SessionHubError"
  readonly status: number
  readonly message: string
  constructor(message: string, status = 500) {
    this.message = message
    this.status = status
  }
}

export interface ExtendedHealthResponse extends HealthResponse {
  readonly controlPlaneOk: boolean
  readonly storageMode: "convex" | "memory"
  readonly backendMode: WorkerBackendMode
  readonly cachedRepos: ReadonlyArray<string>
}

export type StartTurnInput = StartTurnRequest & {
  readonly extraPinnedContext?: string | undefined
}

export interface SessionContext {
  readonly accountId?: string | undefined
  readonly accountKind?: "person" | "dev" | undefined
  readonly workosUserId?: string | undefined
  readonly organizationId?: string | undefined
  readonly label?: string | undefined
  readonly email?: string | undefined
  readonly callbackUrl?: string | undefined
}

export interface RecoverTurnsSummary {
  readonly recovered: ReadonlyArray<{
    readonly conversation: string
    readonly turn: string
    readonly attempt: number
  }>
  readonly skipped: ReadonlyArray<{
    readonly conversation: string
    readonly turn: string
    readonly reason: string
  }>
}

export interface SwitchProviderResult {
  readonly ok: true
  readonly sessionId: string
  readonly handoff: PortableHandoffResult
  readonly record: ContextHandoffRecord
  readonly snapshot: SessionSnapshot
}

export interface RemotePrCheckoutOutcome {
  readonly attempted: boolean
  readonly checkedOut: boolean
  readonly prUrl: string | null
  readonly branch: string | null
  readonly error?: string | undefined
}

export type RemotePrCheckoutRunner = (input: {
  readonly sessionId: string
  readonly accountId: string
  readonly prUrl: string | null
  readonly branch: string | null
  readonly repoDir?: string | undefined
  readonly targetRuntimeId: string
}) => Effect.Effect<{ readonly checkedOut: boolean; readonly error?: string | undefined }>

export interface SwitchRuntimeResult {
  readonly ok: true
  readonly sessionId: string
  readonly fromRuntimeId: string | null
  readonly targetRuntimeId: string
  readonly targetRuntimeKind: AgentRuntimeKind
  readonly targetRuntimeLabel: string
  readonly handoff: PortableHandoffResult
  readonly record: ContextHandoffRecord
  readonly remotePrCheckout: RemotePrCheckoutOutcome
  readonly snapshot: SessionSnapshot
}

export interface HandoffTargetResult {
  readonly ok: true
  readonly sessionId: string
  readonly fromTarget: "cloud" | "desktop"
  readonly target: "cloud" | "desktop"
  readonly desktopHostId: string | null
  readonly desktopHostLabel: string | null
  readonly branchName: string
  readonly headSha: string
  readonly gitSnapshot: GitHandoffSnapshot
  readonly gitApply: GitHandoffApplyResult | null
  readonly patchStorageId: string | null
  readonly handoff: PortableHandoffResult
  readonly record: ContextHandoffRecord
  readonly snapshot: SessionSnapshot
}

export interface ManagedSession {
  readonly accountId: string
  readonly sessionId: string
  readonly pubsub: PubSub.PubSub<SessionSnapshot>
  readonly scope: Scope.Closeable
  snapshot: SessionSnapshot
  worker: AttachedWorkerSession | null
  currentTurnId: string
  lastDbEventId: number
  lastEventAtMs: number
  nextMsgSeq: number
  nextToolSeq: number
  subscribers: number
  lastActiveAt: number
  lastCallbackUrl?: string | undefined
  accountKind: "person" | "dev"
  sandboxBooted: boolean
  activeRoute: TurnExecutionRoute | null
  activeTargetHostId: string | null
  activeTargetHostLabel: string | null
  activeTurnStartedAtMs: number
  reconnectTimer: ReturnType<typeof setTimeout> | null
  persistChain: Promise<void>
  goalState: GoalLifecycleState | null
  goalAuditChain: Promise<void>
  activeProviderAccountId: string
  activeProviderLabel: string | null
  activeRuntimeId: string | null
  activeRuntimeKind: AgentRuntimeKind | null
  activeRuntimeLabel: string | null
  activeRuntimeCapabilities: AgentRuntimeCapabilities | null
  activeHarness: ProviderHarness
  activeProviderRateLimited: boolean
  activeExecutionTarget: "cloud" | "desktop" | null
  activeDesktopHostId: string | null
  activeBranchName: string | null
  pendingHandoffRecall: ReadonlyArray<RecallPair> | null
  pendingHandoffGitContext: HandoffGitStateContext | null
  pendingHandoffModelContextWindow: number | null
  pendingHandoffTokenBudget: number | null
  pendingHandoffCheckpoint: WorkspaceCheckpoint | null
  pendingHandoffCheckpointStorageId: string | null
  forceNextRecall: boolean
  queuedTurns: Array<QueuedTurnItem>
  drainingQueue: boolean
  fireLoopHaltedTurnId: string | null
  lastFireLoopVerdict: FireLoopVerdict | null
}

export interface SessionHubCallbacks {
  startTurn:
    | ((
        sessionId: string,
        req: StartTurnInput,
        ctx?: SessionContext | undefined
      ) => Effect.Effect<SessionSnapshot, SessionHubError>)
    | null
  steer:
    | ((
        sessionId: string,
        req: SteerRequest,
        ctx?: SessionContext | undefined
      ) => Effect.Effect<SessionSnapshot, SessionHubError>)
    | null
  stop:
    | ((
        sessionId: string,
        req?: StopRequest | undefined,
        ctx?: SessionContext | undefined
      ) => Effect.Effect<SessionSnapshot, SessionHubError>)
    | null
  approve?:
    | ((
        sessionId: string,
        req: ApproveRequest,
        ctx?: SessionContext | undefined
      ) => Effect.Effect<SessionSnapshot, SessionHubError>)
    | null
}

export interface SessionHubDeps {
  readonly store: SessionEventStoreApi
  readonly backend: Context.Service.Shape<typeof WorkerBackend>
  readonly envStore: Option.Option<Context.Service.Shape<typeof EnvironmentStore>>
  readonly desktopHostHubOpt: Option.Option<Context.Service.Shape<typeof DesktopHostHub>>
  readonly teamProjectStore: Option.Option<Context.Service.Shape<typeof TeamProjectStore>>
  readonly projectWorkspaceStore: Option.Option<Context.Service.Shape<typeof ProjectWorkspaceStore>>
  readonly ghStoreOpt: Option.Option<Context.Service.Shape<typeof GitHubConnectionStore>>
  readonly workosOpt: Option.Option<Context.Service.Shape<typeof WorkOSService>>
  readonly ghPrServiceOpt: Option.Option<Context.Service.Shape<typeof GitHubPrService>>
  readonly mcpVaultOpt: Option.Option<Context.Service.Shape<typeof McpCredentialVault>>
  readonly mcpGatewayOpt: Option.Option<Context.Service.Shape<typeof McpGateway>>
  readonly scopedConnectorsOpt?: Option.Option<Context.Service.Shape<typeof ScopedConnectorService>> | undefined
  readonly memoryLedgerStoreOpt: Option.Option<Context.Service.Shape<typeof MemoryLedgerStore>>
  readonly providerAccountServiceOpt: Option.Option<
    Context.Service.Shape<typeof ProviderAccountService>
  >
  readonly agentRuntimeStoreOpt: Option.Option<Context.Service.Shape<typeof AgentRuntimeStore>>
  readonly workspaceServiceOpt: Option.Option<Context.Service.Shape<typeof WorkspaceService>>
  readonly mobilePushOpt: Option.Option<Context.Service.Shape<typeof MobilePushService>>
  readonly creditLedgerOpt: Option.Option<Context.Service.Shape<typeof CreditLedgerService>>
  readonly fireLoopMonitor: Context.Service.Shape<typeof FireLoopMonitor>
  readonly uploadStoreOpt: Option.Option<Context.Service.Shape<typeof SessionUploadStore>>
  readonly goalVerifier: Context.Service.Shape<typeof GoalVerifier>
  readonly sessions: Map<string, ManagedSession>
  readonly pendingAttach: Map<string, Promise<ManagedSession>>
  readonly callbacks: SessionHubCallbacks
}

export const sessionKey = (accountId: string, sessionId: string): string =>
  `${accountId}\0${sessionId}`

export const resolveAccount = (ctx?: SessionContext | undefined): string =>
  ctx?.accountId || "acct_local_dev"

export const resolveKind = (ctx?: SessionContext | undefined): "person" | "dev" =>
  ctx?.accountKind ?? "dev"
