/**
 * Wire & state types for the Psionic Code server/daemon CLI (`ServerProcess` + `PsionicClient`).
 */
import { PSIONIC_DAEMON_SCHEMA_VERSION } from "@openagentsinc/shared/psionic-code-wire.ts"
import type {
  SetSkillExtraRootsInput,
  SetSkillExtraRootsResult,
  SkillConfigScope,
  SkillDiagnostic,
  SkillEnableRule,
  SkillSummary,
  SkillsChangedEvent,
  SkillsListInput,
  SkillsListResult,
  WriteSkillConfigRuleResult
} from "@openagentsinc/agent/skills/index.ts"
import type { AgentPermissionMode, ToolApprovalDecision, ToolApprovalRequest } from "../chat/permissions.ts"
import type {
  ChatEndpoint,
  ChatImageAttachment,
  ChatTurnEvent,
  ExecutionMode
} from "../chat/provider.ts"

export const DAEMON_SCHEMA_VERSION = PSIONIC_DAEMON_SCHEMA_VERSION

export type ManagedSessionStatus =
  | "idle"
  | "running"
  | "waiting_approval"
  | "stopped"
  | "error"

export interface DaemonStateFile {
  readonly schemaVersion: typeof DAEMON_SCHEMA_VERSION
  readonly pid: number
  readonly host: "127.0.0.1"
  readonly port: number
  readonly url: string
  readonly token: string
  readonly version: string
  readonly startedAt: string
}

export interface DaemonPendingApproval {
  readonly approvalId: string
  readonly sessionId: string
  readonly request: ToolApprovalRequest
  readonly createdAt: string
}

export interface ManagedSessionInfo {
  readonly id: string
  readonly status: ManagedSessionStatus
  readonly cwd: string
  readonly model: string
  readonly provider: string
  readonly baseUrl: string
  readonly permissionMode: AgentPermissionMode
  readonly createdAt: string
  readonly updatedAt: string
  readonly turns: number
  readonly respawnCount: number
  readonly latestSeq: number
  readonly oldestBufferedSeq: number
  readonly bufferedEventCount: number
  readonly subscriberCount: number
  readonly hasForegroundTask?: boolean | undefined
  readonly runningBackgroundBashCount?: number | undefined
  readonly runningTaskCount?: number | undefined
  readonly pendingApprovals: ReadonlyArray<DaemonPendingApproval>
  readonly lastError?: string | undefined
}

export type DaemonSessionEventType =
  | "session_created"
  | "session_stopped"
  | "session_respawned"
  | "turn_start"
  | "turn_event"
  | "turn_complete"
  | "turn_aborted"
  | "turn_error"
  | "approval_required"
  | "approval_resolved"

export interface DaemonSessionEvent {
  readonly seq: number
  readonly sessionId: string
  readonly timestamp: string
  readonly type: DaemonSessionEventType
  readonly turnNumber?: number | undefined
  readonly prompt?: string | undefined
  readonly event?: ChatTurnEvent | undefined
  readonly approval?: DaemonPendingApproval | undefined
  readonly approvalId?: string | undefined
  readonly decision?: ToolApprovalDecision | undefined
  readonly decisionSource?: string | undefined
  readonly error?: string | undefined
  readonly respawnCount?: number | undefined
}

export interface DaemonHealthResponse {
  readonly ok: true
  readonly schemaVersion: typeof DAEMON_SCHEMA_VERSION
  readonly pid: number
  readonly version: string
  readonly startedAt: string
  readonly uptimeMs: number
  readonly sessionCount: number
  readonly runningSessionCount: number
}

export interface CreateManagedSessionInput {
  readonly sessionId?: string | undefined
  readonly cwd?: string | undefined
  readonly model?: string | undefined
  readonly baseUrl?: string | undefined
  readonly executionMode?: ExecutionMode | undefined
  readonly executionStrategy?: "kv-append" | "zeratul-crafted" | undefined
  readonly endpoint?: ChatEndpoint | undefined
  readonly systemPrompt?: string | undefined
  readonly permissionMode?: AgentPermissionMode | undefined
  readonly maxEventBufferSize?: number | undefined
}

export interface SendDaemonPromptInput {
  readonly prompt: string
  readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
  readonly wait?: boolean | undefined
  readonly clientMessageId?: string | undefined
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}

export interface SendDaemonPromptResponse {
  readonly accepted: true
  readonly sessionId: string
  readonly turnNumber: number
  readonly startSeq: number
  readonly status: ManagedSessionStatus
}

export interface DaemonLogsResponse {
  readonly sessionId: string
  readonly latestSeq: number
  readonly oldestBufferedSeq: number
  readonly events: ReadonlyArray<DaemonSessionEvent>
}

export interface RespondApprovalInput {
  readonly decision: ToolApprovalDecision
  readonly source?: string | undefined
}

export interface RespondApprovalResponse {
  readonly ok: boolean
  readonly sessionId: string
  readonly approvalId: string
  readonly decision?: ToolApprovalDecision | undefined
  readonly alreadyResolved?: boolean | undefined
}

export interface RemoveSessionResponse {
  readonly removed: true
  readonly sessionId: string
}

export type {
  SetSkillExtraRootsInput as DaemonSkillsExtraRootsSetInput,
  SetSkillExtraRootsResult as DaemonSkillsExtraRootsSetResponse,
  SkillConfigScope as DaemonSkillConfigScope,
  SkillDiagnostic as DaemonSkillDiagnostic,
  SkillEnableRule as DaemonSkillEnableRule,
  SkillSummary as DaemonSkillSummary,
  SkillsChangedEvent,
  SkillsListInput as DaemonSkillsListInput,
  SkillsListResult as DaemonSkillsListResponse,
  WriteSkillConfigRuleResult as DaemonSkillsConfigWriteResponse
}

export interface DaemonSkillsConfigWriteInput {
  readonly cwd?: string | undefined
  readonly scope: SkillConfigScope
  readonly rule: SkillEnableRule
}

export interface DaemonSkillsChangedEvent extends SkillsChangedEvent {
  readonly type: "skills_changed"
  readonly method: "skills/changed"
}
