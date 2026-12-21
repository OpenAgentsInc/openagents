import { Schema } from "effect"
import {
  applyCommandResultToMessage,
  applyReplyToMessage,
  applyRunningToolToMessage,
  applyThoughtToMessage,
  applyViewResultToMessage,
  markInFlightToolsInterruptedForResume,
  normalizeCloudToolCommand,
  settleMessageActivity
} from "./activity-fold.ts"
import {
  GOAL_VERIFICATION_RECEIPT_KIND,
  parseGoalVerificationReceipt
} from "./goal-verification.ts"
import { sanitizeCapabilityProvenanceList, type CapabilityProvenanceItem } from "./plugin-vnext.ts"
import { stripInternalCoordinatorPreamble } from "./project-chats.ts"
import {
  CC_EV_APPROVAL,
  CC_EV_CANCELLED,
  CC_EV_COMPLETED,
  CC_EV_FAILED,
  CC_EV_STARTED,
  CC_EV_TEXT_DELTA,
  CC_EV_THINKING_DELTA,
  CC_EV_TOOL_CALL,
  CC_EV_TOOL_PROGRESS,
  CC_EV_TOOL_RESULT,
  CC_EV_UNKNOWN,
  CC_EV_USAGE,
  CC_EV_USER_MESSAGE,
  classifyProviderUsageLimit,
  encodeUsageLimitCloudEvent,
  PROVIDER_USAGE_LIMIT_TOOL_NAME
} from "./provider-adapter-core.ts"
import { isTurnActivityStale } from "./turn-recovery.ts"

export {
  CC_EV_APPROVAL,
  CC_EV_CANCELLED,
  CC_EV_COMPLETED,
  CC_EV_FAILED,
  CC_EV_STARTED,
  CC_EV_TEXT_DELTA,
  CC_EV_THINKING_DELTA,
  CC_EV_TOOL_CALL,
  CC_EV_TOOL_PROGRESS,
  CC_EV_TOOL_RESULT,
  CC_EV_UNKNOWN,
  CC_EV_USAGE,
  CC_EV_USER_MESSAGE,
  PROVIDER_USAGE_LIMIT_TOOL_NAME
}
import {
  decodeComposerContextToolArgs,
  decodeQueuedTurnsToolArgs,
  QUEUED_TURNS_TOOL_NAME
} from "./composer.ts"
import { AGENT_RUNTIME_KINDS, type AgentRuntimeKind } from "./agent-runtimes.ts"
import {
  CONTEXT_HANDOFF_TOOL_NAME,
  decodeHandoffCloudEvent,
  PROVIDER_HANDOFF_STOP_REASON,
  RUNTIME_HANDOFF_STOP_REASON,
  TARGET_HANDOFF_STOP_REASON
} from "./context-handoff.ts"
import { ConversationAccessSchema, type ConversationAccess } from "./conversation-access.ts"

export { ConversationAccessSchema, type ConversationAccess }
import {
  decodeAttachmentsToolArgs,
  type ChatMessage,
  type InferenceStats,
  type MessageAuthor,
  type PendingPermit,
  type QueuedTurnItem,
  type SessionHandoffSummary,
  type SessionSnapshot,
  type ToolCallEntry,
  type WorkerEvent
} from "./wire.ts"

// Canonical schema identifiers matching OpenAgents `coax/web/api/account-chat-cloud-wire.coax`
export const CC_EVENT_SCHEMA = "openagents.chat.event.v2"
export const CC_SYNC_SCHEMA = "openagents.chat.sync.v2"
export const CC_SYNC_REPLY_SCHEMA = "openagents.chat.sync-reply.v2"
export const CC_META_SCHEMA = "openagents.chat.meta.v2"
export const CC_ACCT_EVENT_SCHEMA = "openagents.chat.account-event.v2"
export const CC_CONV_LIST_SCHEMA = "openagents.chat.conversations.v2"
export const CC_CONV_DETAIL_SCHEMA = "openagents.chat.conversation.v2"

export const CC_TIME_MAX = 9007199254740991

/**
 * Prefix placed in `stopReason` on `kind: "started"` cloud events that carry
 * real-time sandbox warmup / resume lifecycle phases (e.g. `phase:cloning_repos`).
 * Keeps full wire & Convex schema compatibility while letting newer clients
 * render truthful pre-inference status labels + details instead of falsely
 * showing "Thinking…".
 */
export const CLOUD_PHASE_STOP_REASON_PREFIX = "phase:"

export const CloudEventKind = Schema.Literals([
  "started",
  "user_message",
  "text_delta",
  "thinking_delta",
  "tool_call",
  "tool_progress",
  "tool_result",
  "approval",
  "usage",
  "completed",
  "failed",
  "cancelled",
  "unknown"
])
export type CloudEventKind = typeof CloudEventKind.Type

export const ComputeKind = Schema.Literals(["cloud", "local", "sandbox"])
export type ComputeKind = typeof ComputeKind.Type

export const ApprovalStatusKind = Schema.Literals([
  "",
  "requested",
  "approved",
  "denied",
  "steered"
])
export type ApprovalStatusKind = typeof ApprovalStatusKind.Type

export const AccountEventType = Schema.Literals([
  "conversation_created",
  "conversation_updated",
  "turn_started",
  "turn_completed",
  "turn_failed",
  "turn_cancelled",
  "library_updated"
])
export type AccountEventType = typeof AccountEventType.Type

export const CloudUsage = Schema.Struct({
  input: Schema.Number,
  output: Schema.Number,
  cacheRead: Schema.Number,
  cacheWrite: Schema.Number,
  reasoning: Schema.Number,
  ttftMs: Schema.optional(Schema.Number),
  decodeMs: Schema.optional(Schema.Number),
  costUsdMicros: Schema.optional(Schema.Number)
})
export type CloudUsage = typeof CloudUsage.Type

export const EncryptionTierWireSchema = Schema.Literals(["e2ee_pq", "pro_cloud_cmek", "pro_tee"])
export type EncryptionTierWire = typeof EncryptionTierWireSchema.Type

export const CloudChatEvent = Schema.Struct({
  schema: Schema.optional(Schema.String),
  eventId: Schema.Number,
  conversation: Schema.String,
  turn: Schema.String,
  sequence: Schema.Number,
  kind: CloudEventKind,
  text: Schema.String,
  toolId: Schema.String,
  toolName: Schema.String,
  toolArgs: Schema.String,
  diff: Schema.String,
  failed: Schema.Boolean,
  approvalStatus: ApprovalStatusKind,
  ticket: Schema.optional(Schema.Number),
  question: Schema.optional(Schema.Boolean),
  options: Schema.optional(Schema.Array(Schema.String)),
  compute: Schema.String,
  model: Schema.String,
  costMsat: Schema.Number,
  sourceDevice: Schema.String,
  workspace: Schema.String,
  usage: Schema.NullOr(CloudUsage),
  stopReason: Schema.String,
  encryptionTier: Schema.optional(EncryptionTierWireSchema),
  keyEpoch: Schema.optional(Schema.Number),
  ciphertextEnvelope: Schema.optional(Schema.String),
  deviceId: Schema.optional(Schema.String),
  deviceOpSeq: Schema.optional(Schema.Number),
  createdAtMs: Schema.Number
})
export type CloudChatEvent = typeof CloudChatEvent.Type

export const ConversationSummary = Schema.Struct({
  id: Schema.String,
  account: Schema.String,
  teamId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  access: Schema.optional(ConversationAccessSchema),
  memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
  isShared: Schema.optional(Schema.Boolean),
  executionTarget: Schema.optional(Schema.Literals(["cloud", "desktop"])),
  desktopHostId: Schema.optional(Schema.String),
  branchName: Schema.optional(Schema.String),
  triageSummary: Schema.optional(Schema.String),
  blockedQuestion: Schema.optional(Schema.String),
  encryptionTier: Schema.optional(EncryptionTierWireSchema),
  keyEpoch: Schema.optional(Schema.Number),
  ciphertextEnvelope: Schema.optional(Schema.String),
  deviceId: Schema.optional(Schema.String),
  revision: Schema.Number,
  title: Schema.String,
  sourceDevice: Schema.String,
  workspace: Schema.String,
  pinned: Schema.Boolean,
  archived: Schema.Boolean,
  archivedAtMs: Schema.optional(Schema.Number),
  settledAtMs: Schema.optional(Schema.Number),
  snoozedUntilMs: Schema.optional(Schema.Number),
  autoSettleOptOut: Schema.optional(Schema.Boolean),
  forkedFromConversationId: Schema.optional(Schema.String),
  forkedAtTurnId: Schema.optional(Schema.String),
  lastReadAtMs: Schema.optional(Schema.Number),
  unread: Schema.optional(Schema.Boolean),
  parentSessionId: Schema.optional(Schema.String),
  isSideChat: Schema.optional(Schema.Boolean),
  lastEventId: Schema.Number,
  activeTurnId: Schema.optional(Schema.String),
  running: Schema.optional(Schema.Boolean),
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type ConversationSummary = typeof ConversationSummary.Type

export const AccountFeedEvent = Schema.Struct({
  schema: Schema.optional(Schema.String),
  id: Schema.Number,
  account: Schema.String,
  conversation: Schema.String,
  turn: Schema.String,
  eventType: AccountEventType,
  title: Schema.String,
  compute: Schema.String,
  model: Schema.String,
  costMsat: Schema.Number,
  pinned: Schema.Boolean,
  archived: Schema.Boolean,
  sourceDevice: Schema.String,
  revision: Schema.Number,
  updatedAtMs: Schema.Number
})
export type AccountFeedEvent = typeof AccountFeedEvent.Type

export const CreateConversationRequest = Schema.Struct({
  id: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  access: Schema.optional(ConversationAccessSchema),
  memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
  isShared: Schema.optional(Schema.Boolean),
  executionTarget: Schema.optional(Schema.Literals(["cloud", "desktop"])),
  desktopHostId: Schema.optional(Schema.String),
  branchName: Schema.optional(Schema.String),
  triageSummary: Schema.optional(Schema.String),
  blockedQuestion: Schema.optional(Schema.String),
  encryptionTier: Schema.optional(EncryptionTierWireSchema),
  keyEpoch: Schema.optional(Schema.Number),
  ciphertextEnvelope: Schema.optional(Schema.String),
  deviceId: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  workspace: Schema.optional(Schema.String),
  sourceDevice: Schema.optional(Schema.String),
  forkedFromConversationId: Schema.optional(Schema.String),
  forkedAtTurnId: Schema.optional(Schema.String),
  parentSessionId: Schema.optional(Schema.String),
  isSideChat: Schema.optional(Schema.Boolean)
})
export type CreateConversationRequest = typeof CreateConversationRequest.Type

export const UpdateConversationMetaRequest = Schema.Struct({
  operation: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  pinned: Schema.optional(Schema.Boolean),
  archived: Schema.optional(Schema.Boolean),
  archivedAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
  settledAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
  snoozedUntilMs: Schema.optional(Schema.NullOr(Schema.Number)),
  autoSettleOptOut: Schema.optional(Schema.Boolean),
  lastReadAtMs: Schema.optional(Schema.Number),
  unread: Schema.optional(Schema.Boolean),
  isSideChat: Schema.optional(Schema.Boolean),
  parentSessionId: Schema.optional(Schema.NullOr(Schema.String)),
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  access: Schema.optional(ConversationAccessSchema),
  memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
  isShared: Schema.optional(Schema.Boolean),
  executionTarget: Schema.optional(Schema.Literals(["cloud", "desktop"])),
  desktopHostId: Schema.optional(Schema.NullOr(Schema.String)),
  branchName: Schema.optional(Schema.NullOr(Schema.String)),
  triageSummary: Schema.optional(Schema.NullOr(Schema.String)),
  blockedQuestion: Schema.optional(Schema.NullOr(Schema.String)),
  encryptionTier: Schema.optional(EncryptionTierWireSchema),
  keyEpoch: Schema.optional(Schema.Number),
  ciphertextEnvelope: Schema.optional(Schema.String),
  deviceId: Schema.optional(Schema.String)
})
export type UpdateConversationMetaRequest = typeof UpdateConversationMetaRequest.Type

export const CloudSyncEventInput = Schema.Struct({
  kind: CloudEventKind,
  text: Schema.optional(Schema.String),
  toolId: Schema.optional(Schema.String),
  toolName: Schema.optional(Schema.String),
  toolArgs: Schema.optional(Schema.String),
  diff: Schema.optional(Schema.String),
  failed: Schema.optional(Schema.Boolean),
  approvalStatus: Schema.optional(ApprovalStatusKind),
  ticket: Schema.optional(Schema.Number),
  question: Schema.optional(Schema.Boolean),
  options: Schema.optional(Schema.Array(Schema.String)),
  usage: Schema.optional(Schema.NullOr(CloudUsage)),
  costMsat: Schema.optional(Schema.Number),
  stopReason: Schema.optional(Schema.String),
  encryptionTier: Schema.optional(EncryptionTierWireSchema),
  keyEpoch: Schema.optional(Schema.Number),
  ciphertextEnvelope: Schema.optional(Schema.String),
  deviceId: Schema.optional(Schema.String),
  deviceOpSeq: Schema.optional(Schema.Number),
  createdAtMs: Schema.optional(Schema.Number)
})
export type CloudSyncEventInput = typeof CloudSyncEventInput.Type

export const CloudSyncRequest = Schema.Struct({
  operation: Schema.String,
  conversation: Schema.String,
  turn: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  pinned: Schema.optional(Schema.Boolean),
  archived: Schema.optional(Schema.Boolean),
  compute: Schema.optional(ComputeKind),
  model: Schema.optional(Schema.String),
  costMsat: Schema.optional(Schema.Number),
  sourceDevice: Schema.optional(Schema.String),
  workspace: Schema.optional(Schema.String),
  userText: Schema.optional(Schema.String),
  output: Schema.optional(Schema.String),
  stopReason: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  access: Schema.optional(ConversationAccessSchema),
  memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
  suppressNotifications: Schema.optional(Schema.Boolean),
  encryptionTier: Schema.optional(EncryptionTierWireSchema),
  keyEpoch: Schema.optional(Schema.Number),
  ciphertextEnvelope: Schema.optional(Schema.String),
  deviceId: Schema.optional(Schema.String),
  deviceOpSeq: Schema.optional(Schema.Number),
  events: Schema.optional(Schema.Array(CloudSyncEventInput))
})
export type CloudSyncRequest = typeof CloudSyncRequest.Type

export const CloudSyncReply = Schema.Struct({
  schema: Schema.String,
  conversation: Schema.String,
  turn: Schema.String,
  revision: Schema.Number,
  lastEventId: Schema.Number,
  replayed: Schema.Boolean
})
export type CloudSyncReply = typeof CloudSyncReply.Type

export const SandboxSize = Schema.Literals(["small", "default", "large"])
export type SandboxSize = typeof SandboxSize.Type

// ---- #authority-parity validators (account-chat-cloud-wire.coax & sandbox-policy.coax) ----

export const SB_MAX_PER_ACCT = 8
export const SB_MAX_GLOBAL = 64
export const SB_TTL_MIN_S = 900
export const SB_TTL_DEF_S = 3600
export const SB_TTL_MAX_S = 43200
export const SB_DAILY_CAP_MC = 500_000 // $5.00 in millicents

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HEX_32 = /^[0-9a-f]{32}$/

export const isConversationId = (id: string): boolean =>
  UUID_RE.test(id) || (id.startsWith("cnv_") && HEX_32.test(id.slice(4)))

export const isTurnId = (id: string): boolean => id.startsWith("trn_") && HEX_32.test(id.slice(4))

const randomHex16 = (): string => {
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  let out = ""
  for (const b of bytes) out += b.toString(16).padStart(2, "0")
  return out
}

export const makeConversationId = (): string => globalThis.crypto.randomUUID()
export const makeTurnId = (): string => `trn_${randomHex16()}`

/**
 * Enforces OpenAgents compute/cost provenance invariant:
 * local compute MUST strictly carry costMsat === 0.
 */
export const isComputeValid = (compute: string, costMsat: number): boolean => {
  if (!Number.isInteger(costMsat)) return false
  if (compute === "local") return costMsat === 0
  if (compute === "cloud" || compute === "sandbox") {
    return costMsat >= 0 && costMsat <= CC_TIME_MAX
  }
  return false
}

export const isRepoSlugValid = (repo: string): boolean => {
  if (repo.length < 3 || repo.length > 128) return false
  const slash = repo.indexOf("/")
  if (slash < 1 || slash >= repo.length - 1 || repo.indexOf("/", slash + 1) !== -1) {
    return false
  }
  const owner = repo.slice(0, slash)
  const name = repo.slice(slash + 1)
  if (owner.startsWith(".") || name.startsWith(".")) return false
  const seg = /^[a-zA-Z0-9._-]+$/
  return seg.test(owner) && seg.test(name)
}

export const isGitRefValid = (ref: string): boolean => {
  if (ref.length === 0) return true
  if (ref.length > 128 || ref.startsWith("-") || ref.startsWith("/") || ref.endsWith("/")) {
    return false
  }
  if (ref.includes("..")) return false
  return /^[a-zA-Z0-9._/-]+$/.test(ref)
}

export const isEphemeralEnvPathValid = (filePath: string): boolean => {
  const prefix = "/tmp/oa-run-"
  if (filePath.length <= prefix.length + 4 || filePath.length > 96) return false
  if (!filePath.startsWith(prefix) || !filePath.endsWith(".env")) return false
  const middle = filePath.slice(prefix.length, -4)
  return /^[a-zA-Z0-9_-]+$/.test(middle)
}

export const validateSandboxTtl = (askedSeconds: number): number => {
  if (!Number.isInteger(askedSeconds)) return -1
  if (askedSeconds === 0) return SB_TTL_DEF_S
  if (askedSeconds < SB_TTL_MIN_S || askedSeconds > SB_TTL_MAX_S) return -1
  return askedSeconds
}

const SANDBOX_RATE_MC_PER_HOUR: Record<SandboxSize, number> = {
  small: 4_000,
  default: 8_000,
  large: 16_000
}

export type SandboxAdmissionCode =
  | "ok"
  | "unauth"
  | "invalid_size"
  | "account_limit"
  | "global_limit"
  | "daily_cap"
  | "unavailable"

export const admitSandboxTurn = (opts: {
  readonly kind: "person" | "dev" | "anon"
  readonly acctUp: number
  readonly globalUp: number
  readonly canStart: boolean
  readonly size: string
  readonly ttlSeconds: number
  readonly spentMc: number
  readonly committedMc: number
}): {
  readonly code: SandboxAdmissionCode
  readonly effectiveTtlSeconds: number
  readonly reason: string
} => {
  if (opts.kind !== "person" && opts.kind !== "dev") {
    return {
      code: "unauth",
      effectiveTtlSeconds: 0,
      reason: "Log in with a verified account to use Cloud Sandboxes."
    }
  }
  if (opts.size !== "small" && opts.size !== "default" && opts.size !== "large") {
    return {
      code: "invalid_size",
      effectiveTtlSeconds: 0,
      reason: "Sandbox size must be small, default, or large."
    }
  }
  if (opts.acctUp < 0 || opts.acctUp >= SB_MAX_PER_ACCT) {
    return {
      code: "account_limit",
      effectiveTtlSeconds: 0,
      reason: `Account sandbox concurrency limit reached (max ${SB_MAX_PER_ACCT} running).`
    }
  }
  if (opts.globalUp < 0 || opts.globalUp >= SB_MAX_GLOBAL) {
    return {
      code: "global_limit",
      effectiveTtlSeconds: 0,
      reason: "Cloud sandbox fleet is at capacity; retry shortly."
    }
  }
  const effTtl = validateSandboxTtl(opts.ttlSeconds)
  if (effTtl < 0) {
    return {
      code: "daily_cap",
      effectiveTtlSeconds: 0,
      reason: `Sandbox TTL must be between ${SB_TTL_MIN_S}s and ${SB_TTL_MAX_S}s.`
    }
  }
  const estCostMc = Math.ceil((SANDBOX_RATE_MC_PER_HOUR[opts.size] * effTtl) / 3600)
  if (opts.spentMc + opts.committedMc + estCostMc > SB_DAILY_CAP_MC) {
    return {
      code: "daily_cap",
      effectiveTtlSeconds: 0,
      reason: "Daily sandbox compute cap reached."
    }
  }
  if (!opts.canStart) {
    return {
      code: "unavailable",
      effectiveTtlSeconds: 0,
      reason: "Cloud sandbox service is currently unavailable."
    }
  }
  return { code: "ok", effectiveTtlSeconds: effTtl, reason: "" }
}

// ---- Mappers between mcworker-wire and openagents.chat.event.v2 ----

export const CAPABILITY_PROVENANCE_TOOL_NAME = "capability_provenance" as const

export const parseCapabilityProvenanceFromCloudEvent = (ev: {
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
}): ReadonlyArray<CapabilityProvenanceItem> | undefined => {
  if (!ev.toolArgs) return undefined
  if (ev.toolName === CAPABILITY_PROVENANCE_TOOL_NAME) {
    try {
      const raw: unknown = JSON.parse(ev.toolArgs)
      return Array.isArray(raw)
        ? sanitizeCapabilityProvenanceList(raw as ReadonlyArray<CapabilityProvenanceItem>)
        : undefined
    } catch {
      return undefined
    }
  }
  if (ev.toolName === PROVIDER_USAGE_LIMIT_TOOL_NAME) {
    try {
      const raw: unknown = JSON.parse(ev.toolArgs)
      if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
        const embedded = (raw as Record<string, unknown>)["capabilityProvenance"]
        if (Array.isArray(embedded)) {
          return sanitizeCapabilityProvenanceList(
            embedded as ReadonlyArray<CapabilityProvenanceItem>
          )
        }
      }
    } catch {
      return undefined
    }
  }
  return undefined
}

export const workerEventToCloudEventInput = (
  ev: WorkerEvent,
  nowMs = Date.now()
): CloudSyncEventInput | null => {
  switch (ev.kind) {
    case "turn":
      return ev.source === "resume"
        ? { kind: "started", text: "", stopReason: "resumed", createdAtMs: nowMs }
        : { kind: "started", text: ev.text, createdAtMs: nowMs }
    case "phase":
      return {
        kind: "started",
        text: ev.label,
        toolArgs: ev.detail ?? "",
        stopReason: `${CLOUD_PHASE_STOP_REASON_PREFIX}${ev.phase}`,
        createdAtMs: nowMs
      }
    case "thought":
      return { kind: "thinking_delta", text: ev.text, createdAtMs: nowMs }
    case "reply":
      return { kind: "text_delta", text: ev.text, createdAtMs: nowMs }
    case "command":
      return {
        kind: "tool_result",
        toolName: "Bash",
        toolArgs: ev.command,
        text: ev.output,
        failed: ev.exit !== 0 || ev.timedOut,
        stopReason: ev.timedOut ? "timeout" : String(ev.exit),
        createdAtMs: nowMs
      }
    case "view":
      return {
        kind: "tool_result",
        toolName: "Read",
        toolArgs: ev.path,
        text: "",
        failed: !ev.found,
        createdAtMs: nowMs
      }
    case "ask":
      return {
        kind: "tool_progress",
        toolName: "Bash",
        toolArgs: ev.command,
        ticket: ev.ticket,
        createdAtMs: nowMs
      }
    case "permit":
      return {
        kind: "approval",
        approvalStatus: "requested",
        text: ev.title,
        toolArgs: ev.command,
        ticket: ev.ticket,
        question: ev.question,
        options: [...ev.options],
        createdAtMs: nowMs
      }
    case "stats":
      return {
        kind: "usage",
        usage: {
          input: ev.inputTokens ?? 0,
          output: ev.outputTokens,
          cacheRead: ev.cacheReadTokens ?? 0,
          cacheWrite: ev.cacheWriteTokens ?? 0,
          reasoning: ev.reasoningTokens ?? 0,
          ttftMs: ev.ttftMs,
          decodeMs: ev.decodeMs,
          ...(ev.costUsdMicros !== undefined ? { costUsdMicros: ev.costUsdMicros } : {})
        },
        ...(ev.costUsdMicros !== undefined
          ? { costMsat: Math.max(0, Math.trunc(ev.costUsdMicros)) }
          : {}),
        createdAtMs: nowMs
      }
    case "ended": {
      const safeProvenance = sanitizeCapabilityProvenanceList(ev.capabilityProvenance)
      const provFields =
        safeProvenance !== undefined
          ? {
              toolName: CAPABILITY_PROVENANCE_TOOL_NAME,
              toolArgs: JSON.stringify(safeProvenance)
            }
          : {}
      if (ev.ending === "cancelled" || ev.ending === "stopped") {
        return {
          kind: "cancelled",
          text: ev.text,
          stopReason: ev.ending,
          ...provFields,
          createdAtMs: nowMs
        }
      }
      if (ev.ending === "usage_limit" || ev.usageLimit !== undefined) {
        const limit = ev.usageLimit ??
          classifyProviderUsageLimit({
            ending: ev.ending,
            text: ev.text,
            cachedResetAtMs: ev.resetAtMs,
            nowMs
          }) ?? {
            code: "usage_limit" as const,
            provider: "unknown" as const,
            scope: "rate_limit" as const,
            message: ev.text || "Provider usage limit exceeded.",
            retryable: true,
            ...(ev.resetAtMs !== undefined ? { resetAtMs: ev.resetAtMs } : {})
          }
        const encodedLimit = encodeUsageLimitCloudEvent(limit, { createdAtMs: nowMs })
        return safeProvenance !== undefined
          ? {
              ...encodedLimit,
              toolArgs: JSON.stringify({ ...limit, capabilityProvenance: safeProvenance })
            }
          : encodedLimit
      }
      if (ev.ending === "failed" || ev.ending === "bad_replies" || ev.ending === "no_capacity") {
        return {
          kind: "failed",
          text: ev.text,
          stopReason: ev.ending,
          failed: true,
          ...provFields,
          createdAtMs: nowMs
        }
      }
      return {
        kind: "completed",
        text: ev.text,
        stopReason: ev.ending,
        ...provFields,
        createdAtMs: nowMs
      }
    }
    case "subagent":
      return ev.status === "running"
        ? {
            kind: "tool_progress",
            toolName: "Task",
            toolArgs: `${ev.agent}: ${ev.description}`.trim(),
            createdAtMs: nowMs
          }
        : {
            kind: "tool_result",
            toolName: "Task",
            toolArgs: `${ev.agent}: ${ev.description}`.trim(),
            text: ev.output ?? ev.errorText ?? "",
            failed: ev.status === "failed",
            stopReason: ev.status,
            createdAtMs: nowMs
          }
    case "job":
      return ev.status === "running"
        ? {
            kind: "tool_progress",
            toolName: "BackgroundJob",
            toolArgs: ev.command,
            createdAtMs: nowMs
          }
        : {
            kind: "tool_result",
            toolName: "BackgroundJob",
            toolArgs: ev.command,
            text: ev.outputPreview ?? "",
            failed: ev.status === "failed",
            stopReason: ev.status,
            createdAtMs: nowMs
          }
    case "diff":
      return {
        kind: "tool_result",
        toolName: ev.toolName === "write" ? "Write" : "Edit",
        toolArgs: ev.filePath,
        text: ev.patch ?? ev.summary,
        failed: false,
        stopReason: `+${ev.addedLines}/-${ev.removedLines}`,
        createdAtMs: nowMs
      }
    case "ready":
    case "journal":
    case "todos":
    case "context_usage":
    case "meta":
    case "steer":
    case "stream_rollover":
      return null
  }
}

/**
 * Pure deterministic fold from canonical `openagents.chat.event.v2` rows
 * into a UI-ready `SessionSnapshot` (used for SSR, page reloads, and `Last-Event-ID` catch-up).
 */
export const foldCloudEventsToSnapshot = (
  sessionId: string,
  conv:
    | (Pick<ConversationSummary, "title" | "workspace" | "lastEventId" | "teamId" | "projectId"> & {
        readonly executionTarget?: "cloud" | "desktop" | undefined
        readonly desktopHostId?: string | undefined
        readonly branchName?: string | undefined
        readonly updatedAtMs?: number | undefined
        readonly isShared?: boolean | undefined
      })
    | null,
  events: ReadonlyArray<CloudChatEvent>,
  opts?: {
    readonly defaultCwd?: string | undefined
    readonly defaultModel?: string | undefined
    readonly workerPid?: number | null | undefined
    readonly nowMs?: number | undefined
    readonly staleIdleMs?: number | undefined
  }
): SessionSnapshot => {
  const messages: Array<ChatMessage> = []
  let activeTurn = 0
  let status: SessionSnapshot["status"] = "ready"
  let pendingPermit: PendingPermit | null = null
  let stats: InferenceStats | null = null
  let lastError: string | null = null
  let phase: string | null = null
  let phaseDetail: string | null = null
  let model = opts?.defaultModel ?? ""
  let providerAccountId: string | null | undefined = undefined
  let runtimeId: string | null | undefined = undefined
  let runtimeKind: AgentRuntimeKind | null | undefined = undefined
  let runtimeLabel: string | null | undefined = undefined
  let harness: string | null | undefined = undefined
  let executionTarget: "cloud" | "desktop" | undefined = conv?.executionTarget
  let desktopHostId: string | null | undefined = conv?.desktopHostId
  let branchName: string | null | undefined = conv?.branchName
  let environmentId: string | null | undefined = undefined
  let lastHandoff: SessionHandoffSummary | null | undefined = undefined
  let seq = conv?.lastEventId ?? 0
  let lastEventAtMs = 0
  let msgSeq = 0
  let toolSeq = 0
  let queuedTurns: ReadonlyArray<QueuedTurnItem> = []
  const turnNumbers = new Map<string, number>()
  const turnStats = new Map<number, InferenceStats>()

  const getTurnNumber = (turnId: string): number => {
    const existing = turnNumbers.get(turnId)
    if (existing !== undefined) return existing
    activeTurn += 1
    turnNumbers.set(turnId, activeTurn)
    return activeTurn
  }

  const ensureAssistant = (
    turnNum: number,
    startedAtMs?: number,
    msgModel?: string
  ): ChatMessage => {
    const last = messages[messages.length - 1]
    if (last && last.role === "assistant" && last.streaming) {
      if ((!last.model || last.model.length === 0) && msgModel && msgModel.length > 0) {
        const updated: ChatMessage = { ...last, model: msgModel }
        messages[messages.length - 1] = updated
        return updated
      }
      return last
    }
    msgSeq += 1
    const next: ChatMessage = {
      id: `msg-${msgSeq}`,
      role: "assistant",
      turn: turnNum,
      thinking: "",
      text: "",
      tools: [],
      activity: [],
      ...(startedAtMs !== undefined && startedAtMs > 0 ? { startedAtMs } : {}),
      ...(msgModel && msgModel.length > 0 ? { model: msgModel } : {}),
      ending: null,
      streaming: true
    }
    messages.push(next)
    return next
  }

  for (const ev of events) {
    if (ev.eventId > seq) seq = ev.eventId
    if (ev.createdAtMs > lastEventAtMs) lastEventAtMs = ev.createdAtMs
    if (ev.model.length > 0) model = ev.model
    const turnNum = getTurnNumber(ev.turn)
    const eventTimeMs = ev.createdAtMs > 0 ? ev.createdAtMs : undefined
    const eventModel = ev.model.length > 0 ? ev.model : model

    switch (ev.kind) {
      case "user_message": {
        msgSeq += 1
        const composerCtx = decodeComposerContextToolArgs(ev.toolName, ev.toolArgs)
        if (composerCtx?.environmentId) {
          environmentId = composerCtx.environmentId
        }
        const attachments =
          composerCtx !== null
            ? composerCtx.attachments
            : decodeAttachmentsToolArgs(ev.toolName, ev.toolArgs)
        const fileAttachments = composerCtx?.fileAttachments ?? []
        const contextChips = composerCtx?.contextChips ?? []
        const author = composerCtx?.author
        messages.push({
          id: `msg-${msgSeq}`,
          role: "user",
          turn: turnNum,
          thinking: "",
          text: stripInternalCoordinatorPreamble(ev.text),
          ...(author !== undefined ? { author } : {}),
          ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
          ...(fileAttachments.length > 0 ? { fileAttachments: [...fileAttachments] } : {}),
          ...(contextChips.length > 0 ? { contextChips: [...contextChips] } : {}),
          tools: [],
          ending: null,
          streaming: false
        })
        status = "running"
        pendingPermit = null
        lastError = null
        if (
          ev.stopReason === "chat_only" ||
          ev.stopReason === "warm_sandbox" ||
          ev.stopReason === "route:simple_chat"
        ) {
          const shortModel = eventModel.includes("/")
            ? eventModel.slice(eventModel.indexOf("/") + 1)
            : eventModel
          phase = "Waiting for model…"
          phaseDetail = shortModel.trim() || null
        } else if (ev.stopReason === "route:prior_conversation") {
          phase = "Recalling recent chats…"
          phaseDetail = null
        } else if (ev.stopReason.startsWith("route:connected_device:")) {
          const targetLabel = ev.stopReason.slice("route:connected_device:".length).trim()
          phase =
            targetLabel.length > 0
              ? `Delegating to ${targetLabel}…`
              : "Delegating to connected computer…"
          phaseDetail = null
        } else if (ev.stopReason.startsWith("route:hybrid:")) {
          const targetLabel = ev.stopReason.slice("route:hybrid:".length).trim()
          phase =
            targetLabel.length > 0 ? `Starting sandbox & ${targetLabel}…` : "Starting sandbox…"
          phaseDetail = null
        } else if (ev.stopReason === "desktop_only") {
          phase = "Checking connected computers…"
          phaseDetail = null
        } else {
          phase = "Starting sandbox…"
          phaseDetail = null
        }
        break
      }
      case "started": {
        const tail = ensureAssistant(turnNum, eventTimeMs, eventModel)
        if (ev.stopReason.startsWith(CLOUD_PHASE_STOP_REASON_PREFIX)) {
          const nextLabel = ev.text.trim()
          const isBackwardWorkerPhase =
            phase === "Waiting for model…" &&
            ev.stopReason === `${CLOUD_PHASE_STOP_REASON_PREFIX}starting_worker`
          if (!isBackwardWorkerPhase) {
            phase = nextLabel.length > 0 ? nextLabel : "Preparing sandbox…"
            const nextDetail = ev.toolArgs.trim()
            phaseDetail = nextDetail.length > 0 ? nextDetail : null
          }
        } else if (ev.stopReason === "resumed") {
          messages[messages.length - 1] = markInFlightToolsInterruptedForResume(tail, eventTimeMs)
          phase = "Resuming interrupted turn…"
          phaseDetail = null
        } else if (phase === null || phase === "Starting sandbox…") {
          // Do not regress an already-advanced warmup phase (e.g. "Waiting for model…")
          // when oa-worker echoes its own `{ kind: "turn" }` after receiving MWW_TASK.
          phase = "Preparing sandbox…"
          phaseDetail = null
        }
        status = "running"
        pendingPermit = null
        lastError = null
        break
      }
      case "thinking_delta": {
        const tail = ensureAssistant(turnNum, eventTimeMs, eventModel)
        messages[messages.length - 1] = applyThoughtToMessage(tail, ev.text, eventTimeMs)
        status = "running"
        phase = null
        phaseDetail = null
        break
      }
      case "text_delta": {
        const tail = ensureAssistant(turnNum, eventTimeMs, eventModel)
        messages[messages.length - 1] = applyReplyToMessage(tail, ev.text, eventTimeMs)
        status = "running"
        phase = null
        phaseDetail = null
        break
      }
      case "tool_call":
      case "tool_progress": {
        const isView = ev.toolName.toLowerCase() === "read" || ev.toolName.toLowerCase() === "view"
        const cmd = isView ? "" : normalizeCloudToolCommand(ev.toolName, ev.toolArgs)
        const viewPath = isView ? ev.toolArgs : ""
        if (cmd.length > 0 || viewPath.length > 0) {
          const tail = ensureAssistant(turnNum, eventTimeMs, eventModel)
          messages[messages.length - 1] = applyRunningToolToMessage(tail, {
            id: ev.toolId || undefined,
            kind: isView ? "view" : "command",
            command: isView ? undefined : cmd,
            path: isView ? viewPath : undefined,
            nowMs: eventTimeMs
          })
          status = "running"
          phase = null
          phaseDetail = null
        }
        break
      }
      case "tool_result": {
        const tail = ensureAssistant(turnNum, eventTimeMs, eventModel)
        toolSeq += 1
        const isView = ev.toolName.toLowerCase() === "read" || ev.toolName.toLowerCase() === "view"
        const exitCode =
          ev.stopReason === "timeout"
            ? -1
            : ev.stopReason.length > 0 && /^-?\d+$/.test(ev.stopReason)
              ? Number(ev.stopReason)
              : ev.failed
                ? 1
                : 0
        const command = isView ? "" : normalizeCloudToolCommand(ev.toolName, ev.toolArgs)
        const output = ev.text.length > 0 ? ev.text : ev.diff
        const entry: ToolCallEntry = {
          id: ev.toolId || `tool-${toolSeq}`,
          kind: isView ? "view" : "command",
          command,
          path: isView ? ev.toolArgs : "",
          found: isView ? !ev.failed : true,
          exit: isView ? null : exitCode,
          timedOut: ev.stopReason === "timeout",
          output
        }
        messages[messages.length - 1] = isView
          ? applyViewResultToMessage(tail, entry, eventTimeMs)
          : applyCommandResultToMessage(tail, entry, eventTimeMs)
        pendingPermit = null
        status = "running"
        phase = null
        phaseDetail = null
        break
      }
      case "approval": {
        if (ev.approvalStatus === "requested") {
          status = "waiting_approval"
          phase = null
          phaseDetail = null
          pendingPermit = {
            ticket: ev.ticket ?? ev.sequence,
            kind: "permit",
            question: ev.question ?? false,
            title: ev.text || "Permission required",
            command: ev.toolArgs,
            options: ev.options ? [...ev.options] : []
          }
        } else if (ev.approvalStatus === "approved" || ev.approvalStatus === "denied") {
          pendingPermit = null
          status = "running"
          phase = null
          phaseDetail = null
        } else if (ev.approvalStatus === "steered" && ev.text.length > 0) {
          const prev = messages[messages.length - 1]
          if (prev && prev.role === "assistant" && prev.streaming) {
            messages[messages.length - 1] = settleMessageActivity(prev, { nowMs: eventTimeMs })
          }
          const cleanSteerText = stripInternalCoordinatorPreamble(ev.text)
          const steerCtx = decodeComposerContextToolArgs(ev.toolName, ev.toolArgs)
          const steerAuthor = steerCtx?.author
          const tail = messages[messages.length - 1]
          if (!(tail && tail.role === "user" && tail.text === cleanSteerText)) {
            msgSeq += 1
            messages.push({
              id: `msg-${msgSeq}`,
              role: "user",
              turn: turnNum,
              thinking: "",
              text: cleanSteerText,
              ...(steerAuthor !== undefined ? { author: steerAuthor } : {}),
              tools: [],
              ending: null,
              streaming: false
            })
          }
          status = "running"
          phase = null
          phaseDetail = null
        }
        break
      }
      case "usage": {
        if (ev.usage) {
          stats = {
            ttftMs: ev.usage.ttftMs ?? 0,
            decodeMs: ev.usage.decodeMs ?? 0,
            outputTokens: ev.usage.output
          }
          turnStats.set(turnNum, stats)
          for (let i = messages.length - 1; i >= 0; i--) {
            const candidate = messages[i]!
            if (candidate.role === "assistant" && candidate.turn === turnNum) {
              messages[i] = { ...candidate, stats }
              break
            }
          }
        }
        break
      }
      case "completed":
      case "failed":
      case "cancelled": {
        const last = messages[messages.length - 1]
        const ending = ev.stopReason || (ev.kind === "completed" ? "finished" : ev.kind)
        const recordedStats = turnStats.get(turnNum)
        const endedProvenance = parseCapabilityProvenanceFromCloudEvent(ev)
        if (last && last.role === "assistant" && last.streaming) {
          const settled = settleMessageActivity(last, {
            ending,
            finalText: ev.text,
            nowMs: eventTimeMs
          })
          const withStats =
            settled.stats === undefined && recordedStats !== undefined
              ? { ...settled, stats: recordedStats }
              : settled
          messages[messages.length - 1] =
            endedProvenance !== undefined
              ? { ...withStats, capabilityProvenance: endedProvenance }
              : withStats
        } else if (ev.text.length > 0) {
          msgSeq += 1
          messages.push({
            id: `msg-${msgSeq}`,
            role: "assistant",
            turn: turnNum,
            thinking: "",
            text: ev.text,
            tools: [],
            activity: [],
            ...(eventModel.length > 0 ? { model: eventModel } : {}),
            ...(recordedStats !== undefined ? { stats: recordedStats } : {}),
            ...(endedProvenance !== undefined ? { capabilityProvenance: endedProvenance } : {}),
            ending,
            streaming: false
          })
        } else if (
          last &&
          last.role === "assistant" &&
          last.turn === turnNum &&
          endedProvenance !== undefined
        ) {
          messages[messages.length - 1] = {
            ...last,
            capabilityProvenance: endedProvenance
          }
        }
        pendingPermit = null
        status = "ready"
        phase = null
        phaseDetail = null
        lastError = ev.kind === "failed" ? ev.text || ending : null
        break
      }
      case "unknown": {
        if (ev.stopReason === GOAL_VERIFICATION_RECEIPT_KIND) {
          const report = parseGoalVerificationReceipt(ev)
          if (report !== null) {
            for (let i = messages.length - 1; i >= 0; i -= 1) {
              const candidate = messages[i]!
              if (candidate.role === "assistant" && candidate.turn === turnNum) {
                messages[i] = { ...candidate, verification: report }
                break
              }
            }
          }
        } else if (
          ev.stopReason === QUEUED_TURNS_TOOL_NAME ||
          ev.toolName === QUEUED_TURNS_TOOL_NAME
        ) {
          const decodedQueue = decodeQueuedTurnsToolArgs(QUEUED_TURNS_TOOL_NAME, ev.toolArgs)
          if (decodedQueue !== null) {
            queuedTurns = decodedQueue
          }
        } else if (
          ev.toolName === CONTEXT_HANDOFF_TOOL_NAME ||
          ev.stopReason === PROVIDER_HANDOFF_STOP_REASON ||
          ev.stopReason === TARGET_HANDOFF_STOP_REASON ||
          ev.stopReason === RUNTIME_HANDOFF_STOP_REASON
        ) {
          const decodedHandoff = decodeHandoffCloudEvent(ev)
          if (decodedHandoff !== null) {
            if (decodedHandoff.toModel) model = decodedHandoff.toModel
            if (decodedHandoff.toProviderAccountId) {
              providerAccountId = decodedHandoff.toProviderAccountId
            }
            if (decodedHandoff.toRuntimeId) runtimeId = decodedHandoff.toRuntimeId
            if (
              decodedHandoff.toRuntimeKind &&
              (AGENT_RUNTIME_KINDS as ReadonlyArray<string>).includes(decodedHandoff.toRuntimeKind)
            ) {
              runtimeKind = decodedHandoff.toRuntimeKind as AgentRuntimeKind
            }
            if (decodedHandoff.toRuntimeLabel) runtimeLabel = decodedHandoff.toRuntimeLabel
            if (decodedHandoff.toHarness) harness = decodedHandoff.toHarness
            if (decodedHandoff.toTarget) executionTarget = decodedHandoff.toTarget
            if (decodedHandoff.toDesktopHostId !== undefined) {
              desktopHostId = decodedHandoff.toDesktopHostId
            }
            if (decodedHandoff.branchName) branchName = decodedHandoff.branchName
            lastHandoff = {
              kind: decodedHandoff.kind,
              ...(decodedHandoff.fromModel ? { fromModel: decodedHandoff.fromModel } : {}),
              ...(decodedHandoff.toModel ? { toModel: decodedHandoff.toModel } : {}),
              ...(decodedHandoff.fromProviderAccountId
                ? { fromProviderAccountId: decodedHandoff.fromProviderAccountId }
                : {}),
              ...(decodedHandoff.toProviderAccountId
                ? { toProviderAccountId: decodedHandoff.toProviderAccountId }
                : {}),
              ...(decodedHandoff.fromRuntimeId
                ? { fromRuntimeId: decodedHandoff.fromRuntimeId }
                : {}),
              ...(decodedHandoff.toRuntimeId ? { toRuntimeId: decodedHandoff.toRuntimeId } : {}),
              ...(decodedHandoff.fromRuntimeLabel
                ? { fromRuntimeLabel: decodedHandoff.fromRuntimeLabel }
                : {}),
              ...(decodedHandoff.toRuntimeLabel
                ? { toRuntimeLabel: decodedHandoff.toRuntimeLabel }
                : {}),
              ...(decodedHandoff.fromRuntimeKind
                ? { fromRuntimeKind: decodedHandoff.fromRuntimeKind }
                : {}),
              ...(decodedHandoff.toRuntimeKind
                ? { toRuntimeKind: decodedHandoff.toRuntimeKind }
                : {}),
              ...(decodedHandoff.fromHarness ? { fromHarness: decodedHandoff.fromHarness } : {}),
              ...(decodedHandoff.toHarness ? { toHarness: decodedHandoff.toHarness } : {}),
              ...(decodedHandoff.fromTarget ? { fromTarget: decodedHandoff.fromTarget } : {}),
              ...(decodedHandoff.toTarget ? { toTarget: decodedHandoff.toTarget } : {}),
              ...(decodedHandoff.toDesktopHostId !== undefined
                ? { toDesktopHostId: decodedHandoff.toDesktopHostId }
                : {}),
              ...(decodedHandoff.desktopHostLabel !== undefined
                ? { desktopHostLabel: decodedHandoff.desktopHostLabel }
                : {}),
              ...(decodedHandoff.branchName ? { branchName: decodedHandoff.branchName } : {}),
              ...(decodedHandoff.headSha ? { headSha: decodedHandoff.headSha } : {}),
              ...(decodedHandoff.dirtyPatchApplied !== undefined
                ? { dirtyPatchApplied: decodedHandoff.dirtyPatchApplied }
                : {}),
              ...(decodedHandoff.remotePrUrl ? { remotePrUrl: decodedHandoff.remotePrUrl } : {}),
              ...(decodedHandoff.remotePrBranch
                ? { remotePrBranch: decodedHandoff.remotePrBranch }
                : {}),
              ...(decodedHandoff.remotePrCheckedOut !== undefined
                ? { remotePrCheckedOut: decodedHandoff.remotePrCheckedOut }
                : {}),
              estimatedTokens: decodedHandoff.estimatedTokens,
              tokenBudget: decodedHandoff.tokenBudget,
              omittedTurnsCount: decodedHandoff.omittedTurnsCount,
              wasCompacted: decodedHandoff.wasCompacted,
              createdAtMs: decodedHandoff.createdAtMs
            }
          }
        }
        break
      }
    }
  }

  const activityAtMs = lastEventAtMs > 0 ? lastEventAtMs : (conv?.updatedAtMs ?? 0)
  if (
    opts?.nowMs !== undefined &&
    (status === "running" || status === "waiting_approval") &&
    isTurnActivityStale(activityAtMs, {
      nowMs: opts.nowMs,
      maxIdleMs: opts.staleIdleMs,
      waitingApproval: status === "waiting_approval"
    })
  ) {
    for (let i = 0; i < messages.length; i += 1) {
      const msg = messages[i]!
      if (msg.streaming) {
        messages[i] = settleMessageActivity(msg, {
          ending: msg.ending ?? "interrupted",
          nowMs: activityAtMs,
          markUnfinishedInterrupted: true
        })
      }
    }
    status = "ready"
    pendingPermit = null
    phase = null
    phaseDetail = null
  }

  return {
    sessionId,
    seq,
    status,
    activeTurn,
    title: conv?.title ?? "",
    cwd: conv?.workspace || opts?.defaultCwd || "",
    model,
    ...(providerAccountId !== undefined ? { providerAccountId } : {}),
    ...(runtimeId !== undefined ? { runtimeId } : {}),
    ...(runtimeKind !== undefined ? { runtimeKind } : {}),
    ...(runtimeLabel !== undefined ? { runtimeLabel } : {}),
    ...(harness !== undefined ? { harness } : {}),
    ...(executionTarget !== undefined ? { executionTarget } : {}),
    ...(desktopHostId !== undefined ? { desktopHostId } : {}),
    ...(branchName !== undefined ? { branchName } : {}),
    ...(lastHandoff !== undefined ? { lastHandoff } : {}),
    messages,
    pendingPermit,
    todos: [],
    stats,
    lastError,
    workerPid: opts?.workerPid ?? null,
    phase,
    phaseDetail,
    ...(environmentId !== undefined ? { environmentId } : {}),
    ...(conv?.teamId !== undefined ? { teamId: conv.teamId } : {}),
    ...(conv?.projectId !== undefined ? { projectId: conv.projectId } : {}),
    ...(conv?.isShared !== undefined ? { isShared: conv.isShared } : {}),
    ...(queuedTurns.length > 0 ? { queuedTurns: [...queuedTurns] } : {})
  }
}

const FALLBACK_RECALL_TASK = "[Prior conversation turn]"
const FALLBACK_ATTACHMENT_TASK = "[User sent an attachment]"

export const hasMultipleMessageAuthors = (
  messages: ReadonlyArray<ChatMessage>,
  extraAccountId?: string | undefined
): boolean => {
  const ids = new Set<string>()
  for (const msg of messages) {
    if (msg.role === "user" && msg.author?.accountId) {
      ids.add(msg.author.accountId)
      if (ids.size > 1) return true
    }
  }
  if (extraAccountId && extraAccountId.trim().length > 0) {
    ids.add(extraAccountId.trim())
  }
  return ids.size > 1
}

export const collectMessageParticipants = (
  messages: ReadonlyArray<ChatMessage>,
  currentSpeaker?: MessageAuthor | undefined
): ReadonlyArray<MessageAuthor> => {
  const byId = new Map<string, MessageAuthor>()
  for (const msg of messages) {
    if (msg.role === "user" && msg.author?.accountId) {
      byId.set(msg.author.accountId, msg.author)
    }
  }
  if (currentSpeaker && currentSpeaker.accountId.trim().length > 0) {
    byId.set(currentSpeaker.accountId, currentSpeaker)
  }
  return Array.from(byId.values())
}

export const formatMultiplayerSpeakerTask = (task: string, speaker: MessageAuthor): string => {
  const name = speaker.name.trim()
  if (name.length === 0) return task
  const tag = speaker.email?.trim()
    ? `[Speaker: ${name} <${speaker.email.trim()}>]`
    : `[Speaker: ${name}]`
  return `${tag}\n${task}`
}

export const buildMultiplayerPinnedContext = (
  participants: ReadonlyArray<MessageAuthor>,
  currentSpeaker: MessageAuthor
): string => {
  const roster = participants
    .map((p) => (p.email?.trim() ? `${p.name} (${p.email.trim()})` : p.name))
    .join(", ")
  const lines = [
    "## Multiplayer Conversation",
    roster.length > 0 ? `Participants: ${roster}` : `Participants: ${currentSpeaker.name}`,
    `Current speaker: ${currentSpeaker.name}`,
    "Multiple people share this conversation. User messages are prefixed with `[Speaker: Name]` or `[Name]:` so you know who said each message. Address the current speaker appropriately and keep track of each participant's questions and decisions."
  ]
  return lines.join("\n")
}

export const buildRecallHistory = (
  messages: ReadonlyArray<ChatMessage>,
  opts?: { readonly includeAuthors?: boolean | undefined }
): ReadonlyArray<{ readonly task: string; readonly reply: string }> => {
  const includeAuthors = opts?.includeAuthors === true
  const recall: Array<{ readonly task: string; readonly reply: string }> = []
  let pendingUser: string | null = null
  for (const msg of messages) {
    if (msg.role === "user") {
      const trimmed = msg.text.trim()
      const baseText =
        trimmed.length > 0
          ? msg.text
          : (msg.attachments?.length ?? 0) > 0
            ? FALLBACK_ATTACHMENT_TASK
            : FALLBACK_RECALL_TASK
      const authorName = includeAuthors ? msg.author?.name?.trim() : ""
      const normalized = authorName ? `[${authorName}]: ${baseText}` : baseText
      if (pendingUser !== null) {
        recall.push({ task: pendingUser, reply: "(interrupted)" })
      }
      pendingUser = normalized
    } else if (msg.role === "assistant") {
      if (msg.streaming) {
        // Active in-flight assistant turn; don't emit it or pair its user prompt with a later turn.
        pendingUser = null
        continue
      }
      const hasReplyText = msg.text.trim().length > 0
      if (pendingUser !== null) {
        recall.push({
          task: pendingUser,
          reply: hasReplyText ? msg.text : "(completed without text reply)"
        })
        pendingUser = null
      } else if (hasReplyText) {
        // Preserve orphan/split-turn completed assistant replies (e.g., if a user_message
        // event is absent or consecutive assistant turns occurred) with a non-empty task
        // because oa-worker's fww_hist_recall drops entries with an empty task string.
        recall.push({
          task: FALLBACK_RECALL_TASK,
          reply: msg.text
        })
      }
    }
  }
  return recall
}
