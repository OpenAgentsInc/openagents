/**
 * Session & server health/shutdown `HttpApiGroup` definitions for `PsionicApi`.
 *
 * Covers:
 * - `GET /api/health`, `POST /api/shutdown`
 * - `GET /api/session`, `POST /api/session`, `GET /api/session/:sessionID`, `DELETE /api/session/:sessionID`
 * - `POST /api/session/:sessionID/prompt`, `POST /api/session/:sessionID/abort`
 * - `POST /api/session/:sessionID/respawn`, `POST /api/session/:sessionID/rewind`, `POST /api/session/:sessionID/config`
 * - `POST /api/session/:sessionID/approval/:approvalID` (strict single-winner `409 ApprovalAlreadySettledError`)
 * - `GET /api/session/:sessionID/log?after=<seq>&follow=true` (Tier 2 sequenced SSE replay + live follow)
 */
import type * as Context from "effect/Context"
import { HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware, HttpApiSchema } from "effect/http-api"
import * as Schema from "effect/Schema"
import {
  ApprovalAlreadySettledError,
  ApprovalNotFoundError,
  DirtyCheckoutConflictError,
  InvalidRequestError,
  ServerShuttingDownError,
  SessionBusyError,
  SessionNotFoundError
} from "./errors.ts"
import {
  ApprovalDecisionSchema,
  ApprovalRequestSnapshot,
  SessionLogEntry,
  type ApprovalDecision
} from "./events.ts"

export const SessionStatusSchema = Schema.Literals([
  "idle",
  "running",
  "waiting_approval",
  "stopped",
  "error"
])
export type SessionStatus = typeof SessionStatusSchema.Type

export interface ServerHealthInfo {
  readonly id: string
  readonly version: string
  readonly pid: number
  readonly startedAt: string
  readonly activeSessions: number
  readonly totalSessions: number
  readonly uptimeMs: number
}

export const ServerHealthInfo = Schema.Struct({
  id: Schema.String,
  version: Schema.String,
  pid: Schema.Int,
  startedAt: Schema.String,
  activeSessions: Schema.Int,
  totalSessions: Schema.Int,
  uptimeMs: Schema.Number
})

export interface ServerShutdownResponse {
  readonly ok: true
  readonly shuttingDown: true
  readonly deadlineMs: number
}

export const ServerShutdownResponse = Schema.Struct({
  ok: Schema.Literal(true),
  shuttingDown: Schema.Literal(true),
  deadlineMs: Schema.Number
})

export interface SessionSummaryInfo {
  readonly id: string
  readonly title: string
  readonly status: SessionStatus
  readonly cwd: string
  readonly agentId?: string | undefined
  readonly model: string
  readonly provider: string
  readonly baseUrl: string
  readonly permissionMode: string
  readonly reasoningEffort?: string | undefined
  readonly createdAt: string
  readonly updatedAt: string
  readonly turns: number
  readonly respawnCount: number
  readonly latestSeq: number
  readonly oldestBufferedSeq: number
  readonly bufferedEventCount: number
  readonly subscriberCount: number
  readonly totalInputTokens: number
  readonly totalOutputTokens: number
  readonly contextWindowTokens?: number | undefined
  readonly availableModels?: ReadonlyArray<string> | undefined
  readonly pendingApprovals: ReadonlyArray<ApprovalRequestSnapshot>
  readonly hasForegroundTask?: boolean | undefined
  readonly runningBackgroundBashCount?: number | undefined
  readonly runningTaskCount?: number | undefined
  readonly lastError?: string | undefined
}

export const SessionSummaryInfo = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: SessionStatusSchema,
  cwd: Schema.String,
  agentId: Schema.optional(Schema.String),
  model: Schema.String,
  provider: Schema.String,
  baseUrl: Schema.String,
  permissionMode: Schema.String,
  reasoningEffort: Schema.optional(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  turns: Schema.Int,
  respawnCount: Schema.Int,
  latestSeq: Schema.Int,
  oldestBufferedSeq: Schema.Int,
  bufferedEventCount: Schema.Int,
  subscriberCount: Schema.Int,
  totalInputTokens: Schema.Int,
  totalOutputTokens: Schema.Int,
  contextWindowTokens: Schema.optional(Schema.Int),
  availableModels: Schema.optional(Schema.Array(Schema.String)),
  pendingApprovals: Schema.Array(ApprovalRequestSnapshot),
  hasForegroundTask: Schema.optional(Schema.Boolean),
  runningBackgroundBashCount: Schema.optional(Schema.Int),
  runningTaskCount: Schema.optional(Schema.Int),
  lastError: Schema.optional(Schema.String)
})

export interface CreateSessionRequest {
  readonly sessionID?: string | undefined
  readonly resumeSessionID?: string | undefined
  readonly title?: string | undefined
  readonly cwd?: string | undefined
  readonly agentId?: string | undefined
  readonly model?: string | undefined
  readonly provider?: string | undefined
  readonly baseUrl?: string | undefined
  readonly protocol?: string | undefined
  readonly executionStrategy?: "kv-append" | "zeratul-crafted" | undefined
  readonly contextLimit?: number | undefined
  readonly systemPrompt?: string | undefined
  readonly permissionMode?: string | undefined
  readonly reasoningEffort?: string | undefined
  readonly headless?: boolean | undefined
  readonly maxEventBufferSize?: number | undefined
  readonly transcriptPath?: string | undefined
  readonly driverKind?: string | undefined
  readonly driverMeta?: Readonly<Record<string, unknown>> | undefined
}

export const CreateSessionRequest = Schema.Struct({
  sessionID: Schema.optional(Schema.String),
  resumeSessionID: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
  agentId: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
  baseUrl: Schema.optional(Schema.String),
  protocol: Schema.optional(Schema.String),
  executionStrategy: Schema.optional(Schema.Literals(["kv-append", "zeratul-crafted"])),
  contextLimit: Schema.optional(Schema.Int),
  systemPrompt: Schema.optional(Schema.String),
  permissionMode: Schema.optional(Schema.String),
  reasoningEffort: Schema.optional(Schema.String),
  headless: Schema.optional(Schema.Boolean),
  maxEventBufferSize: Schema.optional(Schema.Int),
  transcriptPath: Schema.optional(Schema.String),
  driverKind: Schema.optional(Schema.String),
  driverMeta: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
})

export interface PromptSessionRequest {
  readonly prompt: string
  readonly delivery?: "prompt" | "steer" | undefined
  readonly wait?: boolean | undefined
  readonly images?: ReadonlyArray<unknown> | undefined
  readonly agentId?: string | undefined
  readonly model?: string | undefined
  readonly effort?: string | undefined
  readonly clientMessageId?: string | undefined
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}

export const PromptSessionRequest = Schema.Struct({
  prompt: Schema.String,
  delivery: Schema.optional(Schema.Literals(["prompt", "steer"])),
  wait: Schema.optional(Schema.Boolean),
  images: Schema.optional(Schema.Array(Schema.Unknown)),
  agentId: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  effort: Schema.optional(Schema.String),
  clientMessageId: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
})

export interface PromptSessionResponse {
  readonly accepted: true
  readonly sessionID: string
  readonly turnNumber: number
  readonly startSeq: number
  readonly status: SessionStatus
  readonly queued?: boolean | undefined
}

export const PromptSessionResponse = Schema.Struct({
  accepted: Schema.Literal(true),
  sessionID: Schema.String,
  turnNumber: Schema.Int,
  startSeq: Schema.Int,
  status: SessionStatusSchema,
  queued: Schema.optional(Schema.Boolean)
})

export interface AbortSessionRequest {
  readonly reason?: string | undefined
  readonly stopSession?: boolean | undefined
}

export const AbortSessionRequest = Schema.Struct({
  reason: Schema.optional(Schema.String),
  stopSession: Schema.optional(Schema.Boolean)
})

export interface AbortSessionResponse {
  readonly interrupted: boolean
  readonly session: SessionSummaryInfo
}

export const AbortSessionResponse = Schema.Struct({
  interrupted: Schema.Boolean,
  session: SessionSummaryInfo
})

export interface RewindSessionRequest {
  readonly turns?: number | undefined
  readonly targetTurn?: number | undefined
  readonly mode?: "conversation" | "code" | "both" | undefined
  readonly force?: boolean | undefined
}

export const RewindSessionRequest = Schema.Struct({
  turns: Schema.optional(Schema.Int),
  targetTurn: Schema.optional(Schema.Int),
  mode: Schema.optional(Schema.Literals(["conversation", "code", "both"])),
  force: Schema.optional(Schema.Boolean)
})

export interface RewindSessionResponse {
  readonly ok: boolean
  readonly sessionID: string
  readonly rewoundTurns: number
  readonly message: string
  readonly restoredFiles?: ReadonlyArray<string> | undefined
  readonly removedFiles?: ReadonlyArray<string> | undefined
  readonly session: SessionSummaryInfo
}

export const RewindSessionResponse = Schema.Struct({
  ok: Schema.Boolean,
  sessionID: Schema.String,
  rewoundTurns: Schema.Int,
  message: Schema.String,
  restoredFiles: Schema.optional(Schema.Array(Schema.String)),
  removedFiles: Schema.optional(Schema.Array(Schema.String)),
  session: SessionSummaryInfo
})

export interface ConfigureSessionRequest {
  readonly agentId?: string | undefined
  readonly model?: string | undefined
  readonly provider?: string | undefined
  readonly baseUrl?: string | undefined
  readonly protocol?: string | undefined
  readonly executionStrategy?: "kv-append" | "zeratul-crafted" | undefined
  readonly contextLimit?: number | undefined
  readonly permissionMode?: string | undefined
  readonly reasoningEffort?: string | undefined
  readonly title?: string | undefined
}

export const ConfigureSessionRequest = Schema.Struct({
  agentId: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
  baseUrl: Schema.optional(Schema.String),
  protocol: Schema.optional(Schema.String),
  executionStrategy: Schema.optional(Schema.Literals(["kv-append", "zeratul-crafted"])),
  contextLimit: Schema.optional(Schema.Int),
  permissionMode: Schema.optional(Schema.String),
  reasoningEffort: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String)
})

export interface SettleApprovalRequest {
  readonly decision: ApprovalDecision
  readonly source?: string | undefined
  readonly feedback?: string | undefined
  readonly answers?: Readonly<Record<string, unknown>> | undefined
}

export const SettleApprovalRequest = Schema.Struct({
  decision: ApprovalDecisionSchema,
  source: Schema.optional(Schema.String),
  feedback: Schema.optional(Schema.String),
  answers: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
})

export interface SettleApprovalResponse {
  readonly ok: true
  readonly sessionID: string
  readonly approvalID: string
  readonly decision: ApprovalDecision
  readonly settledAt: string
}

export const SettleApprovalResponse = Schema.Struct({
  ok: Schema.Literal(true),
  sessionID: Schema.String,
  approvalID: Schema.String,
  decision: ApprovalDecisionSchema,
  settledAt: Schema.String
})

export interface RemoveSessionResult {
  readonly removed: true
  readonly sessionID: string
}

export const RemoveSessionResult = Schema.Struct({
  removed: Schema.Literal(true),
  sessionID: Schema.String
})

export interface PromotedTaskSummary {
  readonly taskId: string
  readonly kind: "local_bash" | "local_agent"
  readonly label: string
  readonly outputFile: string
  readonly status: "running"
  readonly pid?: number | undefined
}

export const PromotedTaskSummary = Schema.Struct({
  taskId: Schema.String,
  kind: Schema.Literals(["local_bash", "local_agent"]),
  label: Schema.String,
  outputFile: Schema.String,
  status: Schema.Literal("running"),
  pid: Schema.optional(Schema.Int)
})

export interface BackgroundSessionResponse {
  readonly sessionID: string
  readonly promoted: ReadonlyArray<PromotedTaskSummary>
  readonly session: SessionSummaryInfo
}

export const BackgroundSessionResponse = Schema.Struct({
  sessionID: Schema.String,
  promoted: Schema.Array(PromotedTaskSummary),
  session: SessionSummaryInfo
})

export interface SessionTaskSummary {
  readonly id: string
  readonly kind: string
  readonly status: "running" | "completed" | "failed" | "stopped"
  readonly label: string
  readonly outputFile: string
  readonly startedAt: number
  readonly finishedAt?: number | undefined
  readonly exitCode?: number | null | undefined
  readonly error?: string | undefined
  readonly pid?: number | undefined
}

export const SessionTaskSummary = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  status: Schema.Literals(["running", "completed", "failed", "stopped"]),
  label: Schema.String,
  outputFile: Schema.String,
  startedAt: Schema.Number,
  finishedAt: Schema.optional(Schema.Number),
  exitCode: Schema.optional(Schema.NullOr(Schema.Int)),
  error: Schema.optional(Schema.String),
  pid: Schema.optional(Schema.Int)
})

export interface SessionTaskOutputDeltaInfo {
  readonly taskId: string
  readonly content: string
  readonly offset: number
  readonly nextOffset: number
  readonly totalSize: number
  readonly eof: boolean
}

export const SessionTaskOutputDeltaInfo = Schema.Struct({
  taskId: Schema.String,
  content: Schema.String,
  offset: Schema.Int,
  nextOffset: Schema.Int,
  totalSize: Schema.Int,
  eof: Schema.Boolean
})

export interface SessionTasksResponse {
  readonly sessionID: string
  readonly hasForegroundTask: boolean
  readonly runningBackgroundBashCount: number
  readonly tasks: ReadonlyArray<SessionTaskSummary>
  readonly outputDelta?: SessionTaskOutputDeltaInfo | undefined
}

export const SessionTasksResponse = Schema.Struct({
  sessionID: Schema.String,
  hasForegroundTask: Schema.Boolean,
  runningBackgroundBashCount: Schema.Int,
  tasks: Schema.Array(SessionTaskSummary),
  outputDelta: Schema.optional(SessionTaskOutputDeltaInfo)
})

export interface StopSessionTaskResponse {
  readonly ok: boolean
  readonly sessionID: string
  readonly taskID: string
  readonly task?: SessionTaskSummary | undefined
  readonly error?: string | undefined
  readonly session: SessionSummaryInfo
}

export const StopSessionTaskResponse = Schema.Struct({
  ok: Schema.Boolean,
  sessionID: Schema.String,
  taskID: Schema.String,
  task: Schema.optional(SessionTaskSummary),
  error: Schema.optional(Schema.String),
  session: SessionSummaryInfo
})

export interface ExecuteSessionCommandRequest {
  readonly command: string
  readonly args?: Readonly<Record<string, unknown>> | undefined
}

export const ExecuteSessionCommandRequest = Schema.Struct({
  command: Schema.String,
  args: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
})

export interface ExecuteSessionCommandResponse {
  readonly ok: boolean
  readonly kind: string
  readonly output?: string | undefined
  readonly forkedSessionID?: string | undefined
  readonly exitRequested?: boolean | undefined
  readonly data?: Readonly<Record<string, unknown>> | undefined
  readonly session: SessionSummaryInfo
}

export const ExecuteSessionCommandResponse = Schema.Struct({
  ok: Schema.Boolean,
  kind: Schema.String,
  output: Schema.optional(Schema.String),
  forkedSessionID: Schema.optional(Schema.String),
  exitRequested: Schema.optional(Schema.Boolean),
  data: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  session: SessionSummaryInfo
})

export interface SessionStateSnapshot {
  readonly session: SessionSummaryInfo
  readonly history: ReadonlyArray<unknown>
  readonly turnSnapshots: ReadonlyArray<unknown>
  readonly slashCommands: ReadonlyArray<unknown>
  readonly transcriptPath?: string | undefined
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}

export const SessionStateSnapshot = Schema.Struct({
  session: SessionSummaryInfo,
  history: Schema.Array(Schema.Unknown),
  turnSnapshots: Schema.Array(Schema.Unknown),
  slashCommands: Schema.Array(Schema.Unknown),
  transcriptPath: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
})

export const ServerGroup = HttpApiGroup.make("server")
  .add(
    HttpApiEndpoint.get("health", "/api/health", {
      success: ServerHealthInfo
    })
  )
  .add(
    HttpApiEndpoint.post("shutdown", "/api/shutdown", {
      success: ServerShutdownResponse
    })
  )

const OptionalIntQuery = Schema.optional(Schema.NumberFromString)
const OptionalBoolQuery = Schema.optional(
  Schema.Literals(["true", "false", "1", "0"])
)

export const makeSessionGroup = <
  DirectoryId extends HttpApiMiddleware.AnyId,
  DirectoryService
>(
  directoryMiddleware: Context.Key<DirectoryId, DirectoryService>
) =>
  HttpApiGroup.make("session")
    .add(
      HttpApiEndpoint.get("list", "/api/session", {
        query: {
          directory: Schema.optional(Schema.String),
          includeCatalog: OptionalBoolQuery
        },
        success: Schema.Struct({
          sessions: Schema.Array(SessionSummaryInfo)
        })
      }).middleware(directoryMiddleware)
    )
    .add(
      HttpApiEndpoint.post("create", "/api/session", {
        payload: CreateSessionRequest,
        success: SessionSummaryInfo,
        error: [InvalidRequestError, ServerShuttingDownError]
      }).middleware(directoryMiddleware)
    )
    .add(
      HttpApiEndpoint.get("get", "/api/session/:sessionID", {
        params: { sessionID: Schema.String },
        success: SessionSummaryInfo,
        error: SessionNotFoundError
      })
    )
    .add(
      HttpApiEndpoint.delete("remove", "/api/session/:sessionID", {
        params: { sessionID: Schema.String },
        success: RemoveSessionResult,
        error: SessionNotFoundError
      })
    )
    .add(
      HttpApiEndpoint.post("prompt", "/api/session/:sessionID/prompt", {
        params: { sessionID: Schema.String },
        payload: PromptSessionRequest,
        success: PromptSessionResponse,
        error: [
          SessionNotFoundError,
          SessionBusyError,
          InvalidRequestError,
          ServerShuttingDownError
        ]
      }).middleware(directoryMiddleware)
    )
    .add(
      HttpApiEndpoint.post("abort", "/api/session/:sessionID/abort", {
        params: { sessionID: Schema.String },
        payload: AbortSessionRequest,
        success: AbortSessionResponse,
        error: SessionNotFoundError
      })
    )
    .add(
      HttpApiEndpoint.post("respawn", "/api/session/:sessionID/respawn", {
        params: { sessionID: Schema.String },
        success: SessionSummaryInfo,
        error: [SessionNotFoundError, ServerShuttingDownError]
      })
    )
    .add(
      HttpApiEndpoint.post("rewind", "/api/session/:sessionID/rewind", {
        params: { sessionID: Schema.String },
        payload: RewindSessionRequest,
        success: RewindSessionResponse,
        error: [
          SessionNotFoundError,
          SessionBusyError,
          DirtyCheckoutConflictError,
          InvalidRequestError
        ]
      })
    )
    .add(
      HttpApiEndpoint.post("configure", "/api/session/:sessionID/config", {
        params: { sessionID: Schema.String },
        payload: ConfigureSessionRequest,
        success: SessionSummaryInfo,
        error: [SessionNotFoundError, InvalidRequestError]
      })
    )
      .add(
        HttpApiEndpoint.post("settleApproval", "/api/session/:sessionID/approval/:approvalID", {
          params: { sessionID: Schema.String, approvalID: Schema.String },
          payload: SettleApprovalRequest,
          success: SettleApprovalResponse,
          error: [
            SessionNotFoundError,
            ApprovalNotFoundError,
            ApprovalAlreadySettledError,
            InvalidRequestError
          ]
        })
      )
      .add(
        HttpApiEndpoint.post("background", "/api/session/:sessionID/background", {
          params: { sessionID: Schema.String },
          success: BackgroundSessionResponse,
          error: SessionNotFoundError
        })
      )
      .add(
        HttpApiEndpoint.get("listTasks", "/api/session/:sessionID/tasks", {
          params: { sessionID: Schema.String },
          query: {
            taskID: Schema.optional(Schema.String),
            maxBytes: OptionalIntQuery
          },
          success: SessionTasksResponse,
          error: SessionNotFoundError
        })
      )
      .add(
        HttpApiEndpoint.post("stopTask", "/api/session/:sessionID/tasks/:taskID/stop", {
          params: { sessionID: Schema.String, taskID: Schema.String },
          success: StopSessionTaskResponse,
          error: [SessionNotFoundError, InvalidRequestError]
        })
      )
      .add(
        HttpApiEndpoint.post("command", "/api/session/:sessionID/command", {
          params: { sessionID: Schema.String },
          payload: ExecuteSessionCommandRequest,
          success: ExecuteSessionCommandResponse,
          error: [SessionNotFoundError, SessionBusyError, InvalidRequestError]
        })
      )
      .add(
        HttpApiEndpoint.get("snapshot", "/api/session/:sessionID/snapshot", {
          params: { sessionID: Schema.String },
          success: SessionStateSnapshot,
          error: SessionNotFoundError
        })
      )
      .add(
      HttpApiEndpoint.get("log", "/api/session/:sessionID/log", {
        params: { sessionID: Schema.String },
        query: {
          after: OptionalIntQuery,
          follow: OptionalBoolQuery,
          limit: OptionalIntQuery
        },
        success: HttpApiSchema.StreamSse({
          data: SessionLogEntry,
          keepAlive: "15 seconds"
        }),
        error: [SessionNotFoundError, InvalidRequestError]
      })
    )
