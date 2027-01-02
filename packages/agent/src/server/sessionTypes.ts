/**
 * Driver & service contracts for `SessionHost` (`#14899`).
 *
 * Bridges `PsionicEngine` (`SessionRunner`, `SessionEventBus`, `TurnLoopService`,
 * `TaskRuntimeService`, `TurnSnapshotsService`, `CompactionService`, `PermissionService`)
 * to HTTP/SSE endpoints (`PsionicApi`).
 */
import type * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import type * as Scope from "effect/Scope"
import type * as Stream from "effect/Stream"
import type {
  CompilePsionicEngineOptions,
  PsionicEngineServices
} from "../psionic-engine/index.ts"
import type {
  ApprovalAlreadySettledError,
  ApprovalNotFoundError,
  DirtyCheckoutConflictError,
  InvalidRequestError,
  ServerShuttingDownError,
  SessionBusyError,
  SessionNotFoundError
} from "../protocol/errors.ts"
import type {
  ApprovalDecision,
  ApprovalRequestSnapshot,
  SessionLogEntry
} from "../protocol/events.ts"
import type {
  AbortSessionRequest,
  AbortSessionResponse,
  BackgroundSessionResponse,
  ConfigureSessionRequest,
  CreateSessionRequest,
  ExecuteSessionCommandRequest,
  ExecuteSessionCommandResponse,
  PromotedTaskSummary,
  PromptSessionRequest,
  PromptSessionResponse,
  RemoveSessionResult,
  RewindSessionRequest,
  RewindSessionResponse,
  ServerHealthInfo,
  SessionStateSnapshot,
  SessionSummaryInfo,
  SessionTaskOutputDeltaInfo,
  SessionTasksResponse,
  SessionTaskSummary,
  SettleApprovalRequest,
  SettleApprovalResponse,
  StopSessionTaskResponse
} from "../protocol/session.ts"

export interface ApprovalPromptInput {
  readonly approvalID?: string | undefined
  readonly toolName: string
  readonly summary: string
  readonly rawArgs: string
  readonly reason?: string | undefined
  readonly kind?: "permission" | "question" | "plan" | undefined
  readonly signal?: AbortSignal | undefined
}

export interface ApprovalSettlementResult {
  readonly approvalID: string
  readonly decision: ApprovalDecision
  readonly source: string
  readonly feedback?: string | undefined
  readonly answers?: Readonly<Record<string, unknown>> | undefined
  readonly settledAt: string
}

export interface SessionDriverTurnContext {
  readonly sessionID: string
  readonly turnNumber: number
  readonly prompt: string
  readonly signal: AbortSignal
  readonly images?: ReadonlyArray<unknown> | undefined
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
  readonly emitTurnEvent: (event: unknown) => Effect.Effect<void>
  readonly requestApproval: (
    input: ApprovalPromptInput
  ) => Effect.Effect<ApprovalSettlementResult>
}

export interface SessionDriverTurnOutcome {
  readonly text?: string | undefined
  readonly usage?: {
    readonly inputTokens: number
    readonly outputTokens: number
  } | undefined
}

export interface SessionEndpointPatch {
  readonly model?: string | undefined
  readonly provider?: string | undefined
  readonly baseUrl?: string | undefined
  readonly protocol?: string | undefined
  readonly executionStrategy?: "kv-append" | "zeratul-crafted" | undefined
  readonly contextLimit?: number | undefined
}

export interface PsionicSessionInstance {
  readonly getTitle?: () => string
  readonly setTitle?: (title: string) => void
  readonly getModel: () => string
  readonly setModel?: (model: string) => void
  readonly setEndpoint?: (patch: SessionEndpointPatch) => void
  readonly getProvider: () => string
  readonly getBaseUrl: () => string
  readonly getPermissionMode: () => string
  readonly setPermissionMode?: (mode: string) => void
  readonly getReasoningEffort?: () => string | undefined
  readonly setReasoningEffort?: (effort: string) => void
  readonly getContextWindowTokens?: () => number | undefined
  readonly getAvailableModels?: () => ReadonlyArray<string> | undefined
  readonly getHasForegroundTask?: () => boolean
  readonly getRunningBackgroundBashCount?: () => number
  readonly getRunningTaskCount?: () => number
  readonly steerActiveSubagents?: (prompt: string) => number
  readonly getTranscriptPath?: () => string | undefined
  readonly getDriverKind?: () => string | undefined
  readonly getDriverMeta?: () => Readonly<Record<string, unknown>> | undefined
  readonly runTurn: (
    ctx: SessionDriverTurnContext
  ) => Effect.Effect<SessionDriverTurnOutcome, unknown>
  readonly rewind?: (
    input: RewindSessionRequest
  ) => Effect.Effect<
    {
      readonly ok: boolean
      readonly rewoundTurns: number
      readonly message: string
      readonly restoredFiles?: ReadonlyArray<string> | undefined
      readonly removedFiles?: ReadonlyArray<string> | undefined
    },
    InvalidRequestError | DirtyCheckoutConflictError
  >
  readonly promoteForegroundTasks?: () => Effect.Effect<ReadonlyArray<PromotedTaskSummary>>
  readonly listTasks?: (options?: {
    readonly taskID?: string | undefined
    readonly maxBytes?: number | undefined
  }) => Effect.Effect<{
    readonly hasForegroundTask: boolean
    readonly runningBackgroundBashCount: number
    readonly tasks: ReadonlyArray<SessionTaskSummary>
    readonly outputDelta?: SessionTaskOutputDeltaInfo | undefined
  }>
  readonly stopTask?: (
    taskID: string
  ) => Effect.Effect<
    {
      readonly ok: boolean
      readonly task?: SessionTaskSummary | undefined
      readonly error?: string | undefined
    },
    InvalidRequestError
  >
  readonly executeCommand?: (
    input: ExecuteSessionCommandRequest
  ) => Effect.Effect<Omit<ExecuteSessionCommandResponse, "session">, InvalidRequestError>
  readonly getStateSnapshot?: () => Effect.Effect<Omit<SessionStateSnapshot, "session">>
  readonly dispose?: () => Effect.Effect<void>
  readonly raw?: unknown
}

export interface CreateSessionDriverContext {
  readonly sessionID: string
  readonly cwd: string
  readonly request: CreateSessionRequest
  readonly respawnCount: number
  readonly engineContext: Context.Context<PsionicEngineServices>
  readonly isRehydration?: boolean | undefined
  readonly transcriptPath?: string | undefined
  readonly driverKind?: string | undefined
  readonly driverMeta?: Readonly<Record<string, unknown>> | undefined
}

export interface GenerateSessionTitleContext {
  readonly sessionID: string
  readonly prompt: string
  readonly cwd: string
  readonly model: string
  readonly provider: string
}

export interface PsionicSessionDriver {
  readonly createSession: (
    ctx: CreateSessionDriverContext
  ) => Effect.Effect<PsionicSessionInstance, InvalidRequestError>
  readonly generateSessionTitle?: (
    ctx: GenerateSessionTitleContext
  ) => Effect.Effect<string | undefined>
  readonly listPersistedSessions?: (
    directory?: string
  ) => Effect.Effect<ReadonlyArray<SessionSummaryInfo>>
}

export interface SessionHostOptions {
  readonly serverId?: string | undefined
  readonly version?: string | undefined
  readonly pid?: number | undefined
  readonly defaultDirectory?: string | undefined
  readonly maxEventBufferSize?: number | undefined
  readonly shutdownDeadlineMs?: number | undefined
  readonly driver?: PsionicSessionDriver | undefined
  readonly drivers?: Readonly<Record<string, PsionicSessionDriver>> | undefined
  readonly driverCommandOverrides?: Readonly<
    Partial<
      Record<
        string,
        {
          readonly command: string
          readonly args?: ReadonlyArray<string> | undefined
        }
      >
    >
  > | undefined
  /** SQLite path for durable `daemon_*` state (`":memory:"` by default; `false` disables SQLite). */
  readonly stateDbPath?: string | false | undefined
  readonly engineCompileOptions?: Omit<CompilePsionicEngineOptions, "sessionId"> | undefined
  /** Automatically trigger `<task-notification>` continuation turns when idle (`true` by default). */
  readonly autoWakeupOnTaskCompletion?: boolean | undefined
  readonly onShutdownRequested?: (() => Effect.Effect<void>) | undefined
  /** Test-only hook for Tear `--plant-bug` verification. Never set in production. */
  readonly plantBug?: "skip-after-seq-filter" | "allow-double-approval" | undefined
  /** Test-only hook simulating abrupt `SIGKILL` teardown without graceful SQLite state updates. */
  readonly simulateSigkillOnShutdown?: (() => boolean) | undefined
}

export interface SessionHostShape {
  readonly serverId: string
  readonly version: string
  readonly health: () => Effect.Effect<ServerHealthInfo>
  readonly isShuttingDown: () => boolean
  readonly beginShutdown: (deadlineMs?: number) => Effect.Effect<void>
  readonly listSessions: (options?: {
    readonly directory?: string | undefined
    readonly includeCatalog?: boolean | undefined
  }) => Effect.Effect<ReadonlyArray<SessionSummaryInfo>>
  readonly createSession: (
    request: CreateSessionRequest,
    fallbackDirectory?: string
  ) => Effect.Effect<SessionSummaryInfo, InvalidRequestError | ServerShuttingDownError>
  readonly getSession: (
    sessionID: string
  ) => Effect.Effect<SessionSummaryInfo, SessionNotFoundError>
  readonly getRawSession: (sessionID: string) => unknown | undefined
  readonly removeSession: (
    sessionID: string
  ) => Effect.Effect<RemoveSessionResult, SessionNotFoundError>
  readonly promptSession: (
    sessionID: string,
    request: PromptSessionRequest
  ) => Effect.Effect<
    PromptSessionResponse,
    SessionNotFoundError | SessionBusyError | InvalidRequestError | ServerShuttingDownError
  >
  readonly abortSession: (
    sessionID: string,
    request?: AbortSessionRequest
  ) => Effect.Effect<AbortSessionResponse, SessionNotFoundError>
  readonly respawnSession: (
    sessionID: string
  ) => Effect.Effect<SessionSummaryInfo, SessionNotFoundError | ServerShuttingDownError>
  readonly rewindSession: (
    sessionID: string,
    request: RewindSessionRequest
  ) => Effect.Effect<
    RewindSessionResponse,
    SessionNotFoundError | SessionBusyError | DirtyCheckoutConflictError | InvalidRequestError
  >
  readonly configureSession: (
    sessionID: string,
    request: ConfigureSessionRequest
  ) => Effect.Effect<SessionSummaryInfo, SessionNotFoundError | InvalidRequestError>
  readonly settleApproval: (
    sessionID: string,
    approvalID: string,
    request: SettleApprovalRequest
  ) => Effect.Effect<
    SettleApprovalResponse,
    SessionNotFoundError | ApprovalNotFoundError | ApprovalAlreadySettledError | InvalidRequestError
  >
  readonly backgroundSession: (
    sessionID: string
  ) => Effect.Effect<BackgroundSessionResponse, SessionNotFoundError>
  readonly listSessionTasks: (
    sessionID: string,
    options?: {
      readonly taskID?: string | undefined
      readonly maxBytes?: number | undefined
    }
  ) => Effect.Effect<SessionTasksResponse, SessionNotFoundError>
  readonly stopSessionTask: (
    sessionID: string,
    taskID: string
  ) => Effect.Effect<StopSessionTaskResponse, SessionNotFoundError | InvalidRequestError>
  readonly executeSessionCommand: (
    sessionID: string,
    request: ExecuteSessionCommandRequest
  ) => Effect.Effect<
    ExecuteSessionCommandResponse,
    SessionNotFoundError | SessionBusyError | InvalidRequestError
  >
  readonly getSessionSnapshot: (
    sessionID: string
  ) => Effect.Effect<SessionStateSnapshot, SessionNotFoundError>
  readonly followSessionLog: (
    sessionID: string,
    options?: {
      readonly after?: number | undefined
      readonly follow?: boolean | undefined
      readonly limit?: number | undefined
    }
  ) => Effect.Effect<
    Stream.Stream<SessionLogEntry>,
    SessionNotFoundError | InvalidRequestError,
    Scope.Scope
  >
  readonly pendingApprovalsSnapshot: (
    sessionID: string
  ) => ReadonlyArray<ApprovalRequestSnapshot>
}
