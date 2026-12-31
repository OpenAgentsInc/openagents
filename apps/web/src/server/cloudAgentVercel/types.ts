export type CloudAgentStatus =
  | "creating"
  | "ready"
  | "running"
  | "stopped"
  | "error"

export interface CloudAgentAuthMetadata {
  readonly email: string | null
  readonly projectId: string | null
  readonly region: string | null
  readonly authMethod: string | null
  readonly sourceHost: string | null
  readonly githubConfigured?: boolean | undefined
  readonly githubUser?: string | null | undefined
  readonly updatedAt: string
}

export interface CloudAgentAuthStatus {
  readonly configured: boolean
  readonly email: string | null
  readonly projectId: string | null
  readonly region: string | null
  readonly authMethod: string | null
  readonly sourceHost: string | null
  readonly githubConfigured?: boolean | undefined
  readonly githubUser?: string | null | undefined
  readonly updatedAt: string | null
}

export interface LiftedAgyAuthPayload {
  readonly tokenPayloadJson: string
  readonly configJson?: string | null | undefined
  readonly githubToken?: string | null | undefined
  readonly metadata: CloudAgentAuthMetadata
}

export interface EncryptedVaultBlob {
  readonly version: 1
  readonly alg: "aes-256-gcm"
  readonly iv: string
  readonly tag: string
  readonly ciphertext: string
  readonly metadata: CloudAgentAuthMetadata
}

export interface BaseSnapshotMetadata {
  readonly sandboxName: string
  readonly snapshotId: string | null
  readonly agyVersion: string
  readonly updatedAt: string
}

export type CloudToolCallKind =
  | "read"
  | "edit"
  | "execute"
  | "search"
  | "fetch"
  | "delete"
  | "move"
  | "other"

export type CloudToolCallStatus =
  | "pending"
  | "in_progress"
  | "completed"
  | "failed"
  | "cancelled"

export interface CloudToolCallInfo {
  readonly id: string
  readonly name: string
  readonly kind: CloudToolCallKind
  readonly title: string
  readonly status: CloudToolCallStatus
  readonly target?: string | undefined
  readonly command?: string | undefined
  readonly inputPreview?: string | undefined
  readonly outputPreview?: string | undefined
  readonly exitCode?: number | undefined
}

export type CloudPlanStepStatus =
  | "pending"
  | "in_progress"
  | "completed"
  | "skipped"
  | "failed"

export interface CloudPlanStep {
  readonly title: string
  readonly status: CloudPlanStepStatus
  readonly priority?: string | undefined
}

export interface CloudAgentMessage {
  readonly id: string
  readonly role: "user" | "assistant" | "system"
  readonly content: string
  readonly createdAt: string
  readonly streaming?: boolean | undefined
  readonly model?: string | undefined
  readonly startedAt?: number | undefined
  readonly durationSeconds?: number | undefined
  readonly thought?: string | undefined
  readonly focus?: string | undefined
  readonly activity?: string | undefined
  readonly toolCalls?: ReadonlyArray<CloudToolCallInfo> | undefined
  readonly planSteps?: ReadonlyArray<CloudPlanStep> | undefined
  readonly error?: boolean | undefined
}

export type CloudAgentEventKind =
  | "status"
  | "init"
  | "thought"
  | "delta"
  | "activity"
  | "tool"
  | "result"
  | "git_status"
  | "error"
  | "turn_done"
  | "user_message"

export interface CloudAgentEvent {
  readonly seq: number
  readonly kind: CloudAgentEventKind
  readonly timestamp: string
  readonly text?: string | undefined
  readonly label?: string | undefined
  readonly toolName?: string | undefined
  readonly state?: string | undefined
  readonly conversationId?: string | undefined
  readonly messageId?: string | undefined
  readonly status?: CloudAgentStatus | undefined
}

export interface CloudAgentGitSummary {
  readonly branch: string | null
  readonly statusShort: string
  readonly changedFiles: number
  readonly diffPreview: string
  readonly updatedAt: string
}

export interface CloudAgentRecord {
  readonly id: string
  readonly name: string
  readonly status: CloudAgentStatus
  readonly sandboxName: string
  readonly repoUrl: string | null
  readonly model: string
  readonly agyConversationId: string | null
  readonly activeActivity: string | null
  readonly lastError: string | null
  readonly runnerToken: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly messages: ReadonlyArray<CloudAgentMessage>
  readonly lastEventSeq: number
  readonly gitSummary: CloudAgentGitSummary | null
}

export interface CloudAgentSummary {
  readonly id: string
  readonly name: string
  readonly status: CloudAgentStatus
  readonly sandboxName: string
  readonly repoUrl: string | null
  readonly model: string
  readonly agyConversationId: string | null
  readonly activeActivity: string | null
  readonly lastError: string | null
  readonly createdAt: string
  readonly updatedAt: string
  readonly messageCount: number
  readonly lastMessagePreview: string
  readonly lastEventSeq: number
  readonly changedFiles: number
}

export interface CloudAgentDetail extends Omit<CloudAgentRecord, "runnerToken"> {}

export interface CreateCloudAgentInput {
  readonly name?: string | undefined
  readonly prompt: string
  readonly repoUrl?: string | undefined
  readonly model?: string | undefined
}

export interface SteerCloudAgentInput {
  readonly prompt: string
  readonly interrupt?: boolean | undefined
  readonly model?: string | undefined
}

export interface RunnerSyncPayload {
  readonly action?: "sync" | "idle-sleep" | "keepalive" | undefined
  readonly status?: CloudAgentStatus | undefined
  readonly agyConversationId?: string | null | undefined
  readonly activeActivity?: string | null | undefined
  readonly lastError?: string | null | undefined
  readonly events?: ReadonlyArray<Omit<CloudAgentEvent, "seq">> | undefined
  readonly assistantMessage?: {
    readonly id: string
    readonly content: string
    readonly streaming?: boolean | undefined
    readonly model?: string | undefined
    readonly startedAt?: number | undefined
    readonly durationSeconds?: number | undefined
    readonly thought?: string | undefined
    readonly focus?: string | undefined
    readonly activity?: string | undefined
    readonly toolCalls?: ReadonlyArray<CloudToolCallInfo> | undefined
    readonly planSteps?: ReadonlyArray<CloudPlanStep> | undefined
    readonly error?: boolean | undefined
  } | undefined
  readonly gitSummary?: CloudAgentGitSummary | null | undefined
}

export function toCloudAgentSummary(record: CloudAgentRecord): CloudAgentSummary {
  const lastMsg = record.messages[record.messages.length - 1]
  const preview = lastMsg
    ? lastMsg.content.replace(/\s+/g, " ").trim().slice(0, 140)
    : ""
  return {
    id: record.id,
    name: record.name,
    status: record.status,
    sandboxName: record.sandboxName,
    repoUrl: record.repoUrl,
    model: record.model,
    agyConversationId: record.agyConversationId,
    activeActivity: record.activeActivity,
    lastError: record.lastError,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    messageCount: record.messages.length,
    lastMessagePreview: preview,
    lastEventSeq: record.lastEventSeq,
    changedFiles: record.gitSummary?.changedFiles ?? 0
  }
}

export function toCloudAgentDetail(record: CloudAgentRecord): CloudAgentDetail {
  const { runnerToken: _stripped, ...detail } = record
  return detail
}
