import { Option, Schema } from "effect"

const WireJsonUnknownSchema = Schema.fromJsonString(Schema.Unknown)
const WireJsonRecordSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const decodeWireJsonUnknownOption = Schema.decodeUnknownOption(WireJsonUnknownSchema)
const decodeWireJsonRecordOption = Schema.decodeUnknownOption(WireJsonRecordSchema)
import { AgentRuntimeCapabilities, AgentRuntimeKind } from "./agent-runtimes.ts"
import { ConversationAccessSchema } from "./conversation-access.ts"
import {
  parsePushHooksApprovalDetails,
  PushHooksApprovalDetailsData
} from "./git-push-hooks.ts"
import { GoalVerificationReport } from "./goal-verification.ts"
import {
  McpMessageApp,
  McpMessageElicitation,
  McpMessageElicitationField
} from "./mcp-chat-extract.ts"
import {
  CapabilityProvenanceItemSchema,
  sanitizeCapabilityProvenanceItem,
  type CapabilityProvenanceItem
} from "./plugin-vnext.ts"
import {
  classifyProviderUsageLimit,
  type ProviderUsageLimit
} from "./provider-adapter-core.ts"

export {
  CapabilityProvenanceItemSchema,
  McpMessageApp,
  McpMessageElicitation,
  McpMessageElicitationField,
  type CapabilityProvenanceItem
}

export const WorkerStatus = Schema.Literals([
  "starting",
  "ready",
  "running",
  "waiting_approval",
  "exited",
  "error"
])
export type WorkerStatus = typeof WorkerStatus.Type

export const ToolCallEntry = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["command", "view"]),
  command: Schema.String,
  path: Schema.String,
  found: Schema.Boolean,
  exit: Schema.NullOr(Schema.Number),
  timedOut: Schema.Boolean,
  output: Schema.String
})
export type ToolCallEntry = typeof ToolCallEntry.Type

/**
 * Single chronological row inside an assistant turn's unified activity timeline
 * (matching OpenAgents Desktop's `CpCall` linked list):
 * - `thought`: coalesced reasoning burst (splits into a new row after any tool/reply)
 * - `said`: interim agent prose streamed before a tool call or later reasoning step
 * - `command`: shell/edit/write/search/glob tool invocation (starts `running: true` on `ask`)
 * - `view`: file read (`MWW_VIEW` / `Read`)
 */
export const ActivityItem = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["thought", "said", "command", "view", "subagent"]),
  text: Schema.optional(Schema.String),
  command: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
  found: Schema.optional(Schema.Boolean),
  exit: Schema.optional(Schema.NullOr(Schema.Number)),
  timedOut: Schema.optional(Schema.Boolean),
  output: Schema.optional(Schema.String),
  running: Schema.optional(Schema.Boolean),
  interrupted: Schema.optional(Schema.Boolean),
  startedAtMs: Schema.optional(Schema.Number),
  durationMs: Schema.optional(Schema.Number),
  subagentId: Schema.optional(Schema.String),
  agent: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  directory: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
  toolCount: Schema.optional(Schema.Number),
  currentAction: Schema.optional(Schema.String),
  waitingPermission: Schema.optional(Schema.Boolean),
  addedLines: Schema.optional(Schema.Number),
  removedLines: Schema.optional(Schema.Number),
  patch: Schema.optional(Schema.String)
})
export type ActivityItem = typeof ActivityItem.Type

export const WorkerJobEntry = Schema.Struct({
  jobId: Schema.String,
  jobKind: Schema.Literals(["shell", "image", "video", "codemode"]),
  status: Schema.Literals(["running", "completed", "failed", "stopped"]),
  title: Schema.String,
  command: Schema.String,
  cwd: Schema.optional(Schema.String),
  pid: Schema.optional(Schema.NullOr(Schema.Number)),
  exitCode: Schema.optional(Schema.NullOr(Schema.Number)),
  outputPreview: Schema.optional(Schema.String),
  startedAtMs: Schema.optional(Schema.Number),
  endedAtMs: Schema.optional(Schema.NullOr(Schema.Number))
})
export type WorkerJobEntry = typeof WorkerJobEntry.Type

export const WorkerFileDiff = Schema.Struct({
  filePath: Schema.String,
  toolName: Schema.Literals(["edit", "write"]),
  addedLines: Schema.Number,
  removedLines: Schema.Number,
  summary: Schema.String,
  patch: Schema.optional(Schema.String)
})
export type WorkerFileDiff = typeof WorkerFileDiff.Type

export const WorkerContextUsage = Schema.Struct({
  usedTokens: Schema.Number,
  limitTokens: Schema.Number,
  systemTokens: Schema.optional(Schema.Number),
  toolTokens: Schema.optional(Schema.Number),
  historyTokens: Schema.optional(Schema.Number),
  cachedTokens: Schema.optional(Schema.Number)
})
export type WorkerContextUsage = typeof WorkerContextUsage.Type

export const PendingPermit = Schema.Struct({
  ticket: Schema.Number,
  kind: Schema.Literals(["ask", "permit"]),
  question: Schema.Boolean,
  title: Schema.String,
  command: Schema.String,
  options: Schema.Array(Schema.String),
  pushHooks: Schema.optional(PushHooksApprovalDetailsData)
})
export type PendingPermit = typeof PendingPermit.Type

export const TodoItem = Schema.Struct({
  id: Schema.String,
  content: Schema.String,
  status: Schema.String
})
export type TodoItem = typeof TodoItem.Type

export const FastPathStats = Schema.Struct({
  ruleId: Schema.String,
  tier: Schema.Literals(["reflex_canned", "lookup_template", "micro_classified"]),
  lookupProvider: Schema.optional(Schema.String),
  elapsedMs: Schema.Number,
  prewarmTriggered: Schema.Boolean
})
export type FastPathStats = typeof FastPathStats.Type

export const InferenceStats = Schema.Struct({
  ttftMs: Schema.Number,
  decodeMs: Schema.Number,
  outputTokens: Schema.Number,
  fastPath: Schema.optional(FastPathStats)
})
export type InferenceStats = typeof InferenceStats.Type

export const ImageAttachmentMimeType = Schema.Literals([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif"
])
export type ImageAttachmentMimeType = typeof ImageAttachmentMimeType.Type

export const ImageAttachment = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  mimeType: ImageAttachmentMimeType,
  data: Schema.String,
  previewData: Schema.optional(Schema.String),
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number),
  sizeBytes: Schema.optional(Schema.Number)
})
export type ImageAttachment = typeof ImageAttachment.Type

export const ContextChipKind = Schema.Literals([
  "file",
  "pr",
  "thread",
  "session",
  "model",
  "citation",
  "attachment",
  "image",
  "slash",
  "preview-element",
  "preview-region",
  "preview-annotation"
])
export type ContextChipKind = typeof ContextChipKind.Type

export const ContextChipRecord = Schema.Struct({
  id: Schema.String,
  kind: ContextChipKind,
  label: Schema.String,
  detail: Schema.optional(Schema.String),
  refId: Schema.optional(Schema.String),
  meta: Schema.optional(Schema.Record(Schema.String, Schema.String))
})
export type ContextChipRecord = typeof ContextChipRecord.Type

export const AttachmentCategory = Schema.Literals([
  "image",
  "text",
  "code",
  "pdf",
  "docx",
  "xlsx",
  "pptx",
  "odt",
  "ods",
  "odp",
  "csv",
  "epub",
  "ipynb",
  "rtf",
  "pasted-text",
  "binary"
])
export type AttachmentCategory = typeof AttachmentCategory.Type

export const FileAttachmentStatus = Schema.Literals(["uploading", "ready", "error"])
export type FileAttachmentStatus = typeof FileAttachmentStatus.Type

export const FileAttachmentRef = Schema.Struct({
  id: Schema.String,
  uploadId: Schema.optional(Schema.String),
  name: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Number,
  category: AttachmentCategory,
  extractedText: Schema.optional(Schema.String),
  extractedChars: Schema.optional(Schema.Number),
  truncated: Schema.optional(Schema.Boolean),
  pageCount: Schema.optional(Schema.Number),
  likelyVisualOrScanned: Schema.optional(Schema.Boolean),
  dataBase64: Schema.optional(Schema.String),
  storageId: Schema.optional(Schema.String),
  source: Schema.optional(Schema.Literals(["upload", "pasted-text"])),
  status: FileAttachmentStatus,
  error: Schema.optional(Schema.String)
})
export type FileAttachmentRef = typeof FileAttachmentRef.Type

export const QueuedTurnItem = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(ImageAttachment)),
  fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
  contextChips: Schema.optional(Schema.Array(ContextChipRecord)),
  model: Schema.optional(Schema.String),
  effort: Schema.optional(Schema.String),
  mode: Schema.optional(Schema.String),
  gated: Schema.optional(Schema.Boolean),
  environmentId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type QueuedTurnItem = typeof QueuedTurnItem.Type

export const MessageAuthor = Schema.Struct({
  accountId: Schema.String,
  name: Schema.String,
  email: Schema.optional(Schema.String),
  avatarUrl: Schema.optional(Schema.String)
})
export type MessageAuthor = typeof MessageAuthor.Type

export const ChatMessage = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(["user", "assistant"]),
  turn: Schema.Number,
  thinking: Schema.String,
  text: Schema.String,
  author: Schema.optional(MessageAuthor),
  attachments: Schema.optional(Schema.Array(ImageAttachment)),
  fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
  contextChips: Schema.optional(Schema.Array(ContextChipRecord)),
  tools: Schema.Array(ToolCallEntry),
  activity: Schema.optional(Schema.Array(ActivityItem)),
  mcpElicitations: Schema.optional(Schema.Array(McpMessageElicitation)),
  mcpApps: Schema.optional(Schema.Array(McpMessageApp)),
  capabilityProvenance: Schema.optional(Schema.Array(CapabilityProvenanceItemSchema)),
  startedAtMs: Schema.optional(Schema.Number),
  durationMs: Schema.optional(Schema.Number),
  model: Schema.optional(Schema.String),
  providerAccountId: Schema.optional(Schema.String),
  providerLabel: Schema.optional(Schema.String),
  harness: Schema.optional(Schema.String),
  stats: Schema.optional(InferenceStats),
  verification: Schema.optional(GoalVerificationReport),
  ending: Schema.NullOr(Schema.String),
  streaming: Schema.Boolean
})
export type ChatMessage = typeof ChatMessage.Type

export const SessionHandoffSummary = Schema.Struct({
  kind: Schema.Literals(["provider_handoff", "target_handoff", "runtime_handoff"]),
  fromModel: Schema.optional(Schema.String),
  toModel: Schema.optional(Schema.String),
  fromProviderAccountId: Schema.optional(Schema.String),
  toProviderAccountId: Schema.optional(Schema.String),
  fromRuntimeId: Schema.optional(Schema.String),
  toRuntimeId: Schema.optional(Schema.String),
  fromRuntimeLabel: Schema.optional(Schema.String),
  toRuntimeLabel: Schema.optional(Schema.String),
  fromRuntimeKind: Schema.optional(Schema.String),
  toRuntimeKind: Schema.optional(Schema.String),
  fromHarness: Schema.optional(Schema.String),
  toHarness: Schema.optional(Schema.String),
  fromTarget: Schema.optional(Schema.Literals(["cloud", "desktop"])),
  toTarget: Schema.optional(Schema.Literals(["cloud", "desktop"])),
  toDesktopHostId: Schema.optional(Schema.NullOr(Schema.String)),
  desktopHostLabel: Schema.optional(Schema.NullOr(Schema.String)),
  branchName: Schema.optional(Schema.String),
  headSha: Schema.optional(Schema.String),
  remotePrUrl: Schema.optional(Schema.String),
  remotePrBranch: Schema.optional(Schema.String),
  remotePrCheckedOut: Schema.optional(Schema.Boolean),
  dirtyPatchApplied: Schema.optional(Schema.Boolean),
  estimatedTokens: Schema.Number,
  tokenBudget: Schema.Number,
  omittedTurnsCount: Schema.Number,
  wasCompacted: Schema.Boolean,
  createdAtMs: Schema.Number
})
export type SessionHandoffSummary = typeof SessionHandoffSummary.Type

export const SessionSnapshot = Schema.Struct({
  sessionId: Schema.String,
  seq: Schema.Number,
  status: WorkerStatus,
  activeTurn: Schema.Number,
  title: Schema.String,
  cwd: Schema.String,
  model: Schema.String,
  providerAccountId: Schema.optional(Schema.NullOr(Schema.String)),
  providerLabel: Schema.optional(Schema.NullOr(Schema.String)),
  runtimeId: Schema.optional(Schema.NullOr(Schema.String)),
  runtimeKind: Schema.optional(Schema.NullOr(AgentRuntimeKind)),
  runtimeLabel: Schema.optional(Schema.NullOr(Schema.String)),
  runtimeCapabilities: Schema.optional(Schema.NullOr(AgentRuntimeCapabilities)),
  harness: Schema.optional(Schema.NullOr(Schema.String)),
  executionTarget: Schema.optional(Schema.Literals(["cloud", "desktop"])),
  desktopHostId: Schema.optional(Schema.NullOr(Schema.String)),
  branchName: Schema.optional(Schema.NullOr(Schema.String)),
  lastHandoff: Schema.optional(Schema.NullOr(SessionHandoffSummary)),
  messages: Schema.Array(ChatMessage),
  pendingPermit: Schema.NullOr(PendingPermit),
  todos: Schema.Array(TodoItem),
  jobs: Schema.optional(Schema.Array(WorkerJobEntry)),
  diffs: Schema.optional(Schema.Array(WorkerFileDiff)),
  contextUsage: Schema.optional(Schema.NullOr(WorkerContextUsage)),
  stats: Schema.NullOr(InferenceStats),
  lastError: Schema.NullOr(Schema.String),
  workerPid: Schema.NullOr(Schema.Number),
  phase: Schema.optional(Schema.NullOr(Schema.String)),
  phaseDetail: Schema.optional(Schema.NullOr(Schema.String)),
  environmentId: Schema.optional(Schema.NullOr(Schema.String)),
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  access: Schema.optional(ConversationAccessSchema),
  memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
  isShared: Schema.optional(Schema.Boolean),
  queuedTurns: Schema.optional(Schema.Array(QueuedTurnItem))
})
export type SessionSnapshot = typeof SessionSnapshot.Type

// ---- Owner -> Worker JSON-line encoders (re-exported from zero-dep wire-encode.ts) ----

export {
  appendExtraPinnedContext,
  ATTACHMENTS_TOOL_NAME,
  buildPersistedAttachments,
  decodeAttachmentsToolArgs,
  defaultImagePrompt,
  encodeAnswerLine,
  encodeAttachmentsToolArgs,
  encodeInterruptLine,
  encodePinnedLine,
  encodeSteerLine,
  encodeStopLine,
  encodeTaskLine,
  formatPinnedMemoryContext,
  formatPinnedProjectContext,
  IMAGE_ATTACHMENT_MIME_TYPES,
  isSupportedImageMimeType,
  MAX_IMAGE_ATTACHMENTS,
  MAX_IMAGE_BASE64_BYTES,
  MAX_PERSISTED_ATTACHMENTS_JSON_BYTES,
  MAX_PINNED_CONTEXT_BYTES,
  sanitizeImageAttachments,
  type ImageAttachmentMimeTypeWire,
  type ImageAttachmentWire,
  type PinnedMemoryConflictInput,
  type PinnedMemoryConflictVersionInput,
  type PinnedMemoryContextInput,
  type PinnedMemoryFactInput,
  type PinnedProjectContextInput,
  type TaskWireOptions
} from "./wire-encode.ts"
import { sanitizeImageAttachments } from "./wire-encode.ts"

// ---- Worker -> Owner JSON-line decoder (forward-compatible: unknown kinds return null) ----

export type WorkerEvent =
  | {
    readonly kind: "ready"
    readonly running?: boolean | undefined
    readonly turnId?: string | undefined
    readonly streamSeq?: number | undefined
  }
  | { readonly kind: "journal"; readonly path: string }
  | {
    readonly kind: "turn"
    readonly turn: number
    readonly source: string
    readonly id: string
    readonly text: string
    readonly turnId?: string | undefined
    readonly attachments?: ReadonlyArray<ImageAttachment> | undefined
  }
  | { readonly kind: "thought"; readonly text: string }
  | { readonly kind: "reply"; readonly text: string }
  | {
    readonly kind: "command"
    readonly command: string
    readonly exit: number
    readonly timedOut: boolean
    readonly output: string
  }
  | { readonly kind: "view"; readonly path: string; readonly found: boolean }
  | { readonly kind: "ask"; readonly command: string; readonly ticket: number }
  | {
    readonly kind: "permit"
    readonly ticket: number
    readonly question: boolean
    readonly title: string
    readonly command: string
    readonly options: ReadonlyArray<string>
    readonly pushHooks?: PushHooksApprovalDetailsData | undefined
  }
  | { readonly kind: "todos"; readonly todos: ReadonlyArray<TodoItem> }
  | {
    readonly kind: "stats"
    readonly ttftMs: number
    readonly decodeMs: number
    readonly outputTokens: number
    readonly inputTokens?: number | undefined
    readonly cacheReadTokens?: number | undefined
    readonly cacheWriteTokens?: number | undefined
    readonly reasoningTokens?: number | undefined
    readonly costUsdMicros?: number | undefined
  }
  | { readonly kind: "meta"; readonly title: string }
  | {
    readonly kind: "steer"
    readonly id: string
    readonly status: string
    readonly turn: number
    readonly reason: string
    readonly text?: string | undefined
    readonly turnId?: string | undefined
  }
  | {
    readonly kind: "phase"
    readonly phase: string
    readonly label: string
    readonly detail?: string | undefined
  }
  | {
    readonly kind: "ended"
    readonly ending: string
    readonly text: string
    readonly resetAtMs?: number | undefined
    readonly usageLimit?: ProviderUsageLimit | undefined
    readonly capabilityProvenance?: ReadonlyArray<CapabilityProvenanceItem> | undefined
  }
  | { readonly kind: "stream_rollover"; readonly reason?: string | undefined }
  | {
    readonly kind: "subagent"
    readonly subagentId: string
    readonly agent: string
    readonly description: string
    readonly status: "running" | "completed" | "failed" | "stopped"
    readonly directory?: string | undefined
    readonly toolCount?: number | undefined
    readonly currentAction?: string | undefined
    readonly waitingPermission?: boolean | undefined
    readonly output?: string | undefined
    readonly errorText?: string | undefined
    readonly startedAtMs?: number | undefined
    readonly durationMs?: number | undefined
  }
  | ({ readonly kind: "job" } & WorkerJobEntry)
  | ({ readonly kind: "diff" } & WorkerFileDiff)
  | ({ readonly kind: "context_usage" } & WorkerContextUsage)

const asString = (v: unknown, fallback = ""): string => typeof v === "string" ? v : fallback
const asNumber = (v: unknown, fallback = 0): number => typeof v === "number" && Number.isFinite(v) ? v : fallback
const asBool = (v: unknown, fallback = false): boolean => typeof v === "boolean" ? v : fallback

const parseOptions = (v: unknown): ReadonlyArray<string> => {
  let list: unknown = v
  if (typeof v === "string" && v.trim().startsWith("[")) {
    const decoded = decodeWireJsonUnknownOption(v)
    if (Option.isNone(decoded)) {
      return v.split("\n").map((s) => s.trim()).filter((s) => s.length > 0)
    }
    list = decoded.value
  }
  if (Array.isArray(list)) {
    const out: Array<string> = []
    for (const item of list) {
      if (typeof item === "string" && item.length > 0) {
        out.push(item)
      } else if (typeof item === "object" && item !== null) {
        const rec = item as Record<string, unknown>
        const id = asString(rec["optionId"]) || asString(rec["name"])
        if (id.length > 0) out.push(id)
      }
    }
    return out
  }
  if (typeof v === "string" && v.length > 0) {
    return v.split("\n").map((s) => s.trim()).filter((s) => s.length > 0)
  }
  return []
}

const decodeWireCapabilityProvenance = (
  raw: unknown
): ReadonlyArray<CapabilityProvenanceItem> | undefined => {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const decodeItem = Schema.decodeUnknownOption(CapabilityProvenanceItemSchema)
  const out: Array<CapabilityProvenanceItem> = []
  for (const candidate of raw) {
    const parsed = decodeItem(candidate)
    if (Option.isSome(parsed)) {
      out.push(sanitizeCapabilityProvenanceItem(parsed.value))
    }
  }
  return out.length > 0 ? out : undefined
}

export const parseWorkerLine = (raw: string): WorkerEvent | null => {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed[0] !== "{") return null
  const decoded = decodeWireJsonRecordOption(trimmed)
  if (Option.isNone(decoded)) return null
  const obj = decoded.value
  const kind = obj["kind"]
  if (typeof kind !== "string") return null

  switch (kind) {
    case "ready": {
      const running = typeof obj["running"] === "boolean" ? obj["running"] : undefined
      const turnId = typeof obj["turnId"] === "string" && obj["turnId"].length > 0 ? obj["turnId"] : undefined
      const streamSeq =
        typeof obj["streamSeq"] === "number" && Number.isFinite(obj["streamSeq"])
          ? obj["streamSeq"]
          : undefined
      return {
        kind: "ready",
        ...(running !== undefined ? { running } : {}),
        ...(turnId !== undefined ? { turnId } : {}),
        ...(streamSeq !== undefined ? { streamSeq } : {})
      }
    }
    case "journal":
      return { kind: "journal", path: asString(obj["path"]) }
    case "turn": {
      const turnId = typeof obj["turnId"] === "string" && obj["turnId"].length > 0 ? obj["turnId"] : undefined
      const attachments = sanitizeImageAttachments(obj["attachments"])
      return {
        kind: "turn",
        turn: asNumber(obj["turn"]),
        source: asString(obj["source"]),
        id: asString(obj["id"]),
        text: asString(obj["text"]),
        ...(turnId !== undefined ? { turnId } : {}),
        ...(attachments.length > 0 ? { attachments } : {})
      }
    }
    case "thought":
      return { kind: "thought", text: asString(obj["text"]) }
    case "reply":
      return { kind: "reply", text: asString(obj["text"]) }
    case "command":
      return {
        kind: "command",
        command: asString(obj["command"]),
        exit: asNumber(obj["exit"]),
        timedOut: asBool(obj["timed_out"] ?? obj["timedOut"]),
        output: asString(obj["output"])
      }
    case "view":
      return {
        kind: "view",
        path: asString(obj["path"]),
        found: asBool(obj["found"])
      }
    case "ask":
      return {
        kind: "ask",
        command: asString(obj["command"]),
        ticket: asNumber(obj["ticket"])
      }
    case "permit": {
      const pushHooks = parsePushHooksApprovalDetails(obj["pushHooks"] ?? obj["push_hooks"])
      return {
        kind: "permit",
        ticket: asNumber(obj["ticket"]),
        question: asBool(obj["question"]),
        title: asString(obj["title"]),
        command: asString(obj["command"]),
        options: parseOptions(obj["options"]),
        ...(pushHooks !== undefined ? { pushHooks } : {})
      }
    }
    case "todos": {
      const rawTodos = Array.isArray(obj["todos"]) ? obj["todos"] : []
      const todos: Array<TodoItem> = []
      for (const item of rawTodos) {
        if (typeof item === "object" && item !== null) {
          const rec = item as Record<string, unknown>
          todos.push({
            id: asString(rec["id"]),
            content: asString(rec["content"]),
            status: asString(rec["status"])
          })
        }
      }
      return { kind: "todos", todos }
    }
    case "stats": {
      const inputTokens = asNumber(obj["input_tokens"] ?? obj["inputTokens"])
      const cacheReadTokens = asNumber(
        obj["cache_read_tokens"] ??
          obj["cacheReadTokens"] ??
          obj["cached_tokens"] ??
          obj["cachedTokens"]
      )
      const cacheWriteTokens = asNumber(obj["cache_write_tokens"] ?? obj["cacheWriteTokens"])
      const reasoningTokens = asNumber(obj["reasoning_tokens"] ?? obj["reasoningTokens"])
      const costUsdMicros = asNumber(obj["cost_usd_micros"] ?? obj["costUsdMicros"])
      return {
        kind: "stats",
        ttftMs: asNumber(obj["ttft_ms"] ?? obj["ttftMs"]),
        decodeMs: asNumber(obj["decode_ms"] ?? obj["decodeMs"]),
        outputTokens: asNumber(obj["output_tokens"] ?? obj["outputTokens"]),
        ...(inputTokens > 0 ? { inputTokens } : {}),
        ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
        ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
        ...(reasoningTokens > 0 ? { reasoningTokens } : {}),
        ...(costUsdMicros > 0 ? { costUsdMicros } : {})
      }
    }
    case "meta":
      return { kind: "meta", title: asString(obj["title"]) }
    case "steer": {
      const turnId = typeof obj["turnId"] === "string" && obj["turnId"].length > 0 ? obj["turnId"] : undefined
      return {
        kind: "steer",
        id: asString(obj["id"]),
        status: asString(obj["status"]),
        turn: asNumber(obj["turn"]),
        reason: asString(obj["reason"]),
        text: asString(obj["text"]) || asString(obj["steer"]) || undefined,
        ...(turnId !== undefined ? { turnId } : {})
      }
    }
    case "phase": {
      const label = asString(obj["label"]).trim()
      if (label.length === 0) return null
      const phase = asString(obj["phase"]).trim() || "warmup"
      const detail = typeof obj["detail"] === "string" && obj["detail"].trim().length > 0
        ? obj["detail"].trim()
        : undefined
      return {
        kind: "phase",
        phase,
        label,
        ...(detail !== undefined ? { detail } : {})
      }
    }
    case "ended": {
      const ending = asString(obj["ending"], "finished")
      const text = asString(obj["text"])
      const rawResetAt =
        typeof obj["resetAtMs"] === "number" && Number.isFinite(obj["resetAtMs"])
          ? obj["resetAtMs"]
          : typeof obj["reset_at_ms"] === "number" && Number.isFinite(obj["reset_at_ms"])
            ? obj["reset_at_ms"]
            : undefined
      const classifiedLimit =
        ending === "usage_limit" || obj["usageLimit"] !== undefined
          ? classifyProviderUsageLimit({
              ending,
              text,
              body: obj["usageLimit"] ?? obj,
              cachedResetAtMs: rawResetAt
            }) ?? undefined
          : undefined
      const effectiveResetAtMs = classifiedLimit?.resetAtMs ?? rawResetAt
      const capabilityProvenance = decodeWireCapabilityProvenance(
        obj["capabilityProvenance"] ?? obj["capability_provenance"]
      )
      return {
        kind: "ended",
        ending,
        text,
        ...(effectiveResetAtMs !== undefined ? { resetAtMs: effectiveResetAtMs } : {}),
        ...(classifiedLimit !== undefined ? { usageLimit: classifiedLimit } : {}),
        ...(capabilityProvenance !== undefined ? { capabilityProvenance } : {})
      }
    }
    case "stream_rollover": {
      const reason = typeof obj["reason"] === "string" && obj["reason"].length > 0 ? obj["reason"] : undefined
      return {
        kind: "stream_rollover",
        ...(reason !== undefined ? { reason } : {})
      }
    }
    case "subagent": {
      const subagentId = asString(obj["subagentId"] ?? obj["id"]).trim()
      if (subagentId.length === 0) return null
      const rawStatus = asString(obj["status"], "running")
      const status: "running" | "completed" | "failed" | "stopped" =
        rawStatus === "completed" || rawStatus === "failed" || rawStatus === "stopped"
          ? rawStatus
          : "running"
      const directory = typeof obj["directory"] === "string" && obj["directory"].length > 0 ? obj["directory"] : undefined
      const toolCount = typeof obj["toolCount"] === "number" && Number.isFinite(obj["toolCount"]) ? obj["toolCount"] : undefined
      const currentAction = typeof obj["currentAction"] === "string" && obj["currentAction"].length > 0 ? obj["currentAction"] : undefined
      const waitingPermission = typeof obj["waitingPermission"] === "boolean" ? obj["waitingPermission"] : undefined
      const output = typeof obj["output"] === "string" && obj["output"].length > 0 ? obj["output"] : undefined
      const errorText = typeof obj["errorText"] === "string" && obj["errorText"].length > 0 ? obj["errorText"] : undefined
      const startedAtMs = typeof obj["startedAtMs"] === "number" && Number.isFinite(obj["startedAtMs"]) ? obj["startedAtMs"] : undefined
      const durationMs = typeof obj["durationMs"] === "number" && Number.isFinite(obj["durationMs"]) ? obj["durationMs"] : undefined
      return {
        kind: "subagent",
        subagentId,
        agent: asString(obj["agent"], "general"),
        description: asString(obj["description"]),
        status,
        ...(directory !== undefined ? { directory } : {}),
        ...(toolCount !== undefined ? { toolCount } : {}),
        ...(currentAction !== undefined ? { currentAction } : {}),
        ...(waitingPermission !== undefined ? { waitingPermission } : {}),
        ...(output !== undefined ? { output } : {}),
        ...(errorText !== undefined ? { errorText } : {}),
        ...(startedAtMs !== undefined ? { startedAtMs } : {}),
        ...(durationMs !== undefined ? { durationMs } : {})
      }
    }
    case "job": {
      const jobId = asString(obj["jobId"] ?? obj["id"]).trim()
      if (jobId.length === 0) return null
      const rawJobKind = asString(obj["jobKind"] ?? obj["job_kind"], "shell")
      const jobKind: "shell" | "image" | "video" | "codemode" =
        rawJobKind === "image" || rawJobKind === "video" || rawJobKind === "codemode"
          ? rawJobKind
          : "shell"
      const rawStatus = asString(obj["status"], "running")
      const status: "running" | "completed" | "failed" | "stopped" =
        rawStatus === "completed" || rawStatus === "failed" || rawStatus === "stopped"
          ? rawStatus
          : "running"
      const cwd = typeof obj["cwd"] === "string" && obj["cwd"].length > 0 ? obj["cwd"] : undefined
      const pid = typeof obj["pid"] === "number" && Number.isFinite(obj["pid"]) ? obj["pid"] : obj["pid"] === null ? null : undefined
      const exitCode = typeof obj["exitCode"] === "number" && Number.isFinite(obj["exitCode"]) ? obj["exitCode"] : obj["exitCode"] === null ? null : undefined
      const outputPreview = typeof obj["outputPreview"] === "string" ? obj["outputPreview"] : undefined
      const startedAtMs = typeof obj["startedAtMs"] === "number" && Number.isFinite(obj["startedAtMs"]) ? obj["startedAtMs"] : undefined
      const endedAtMs = typeof obj["endedAtMs"] === "number" && Number.isFinite(obj["endedAtMs"]) ? obj["endedAtMs"] : obj["endedAtMs"] === null ? null : undefined
      return {
        kind: "job",
        jobId,
        jobKind,
        title: asString(obj["title"] ?? obj["command"]),
        command: asString(obj["command"]),
        status,
        ...(cwd !== undefined ? { cwd } : {}),
        ...(pid !== undefined ? { pid } : {}),
        ...(exitCode !== undefined ? { exitCode } : {}),
        ...(outputPreview !== undefined ? { outputPreview } : {}),
        ...(startedAtMs !== undefined ? { startedAtMs } : {}),
        ...(endedAtMs !== undefined ? { endedAtMs } : {})
      }
    }
    case "diff": {
      const filePath = asString(obj["filePath"] ?? obj["path"]).trim()
      if (filePath.length === 0) return null
      const rawTool = asString(obj["toolName"], "edit")
      const toolName: "edit" | "write" = rawTool === "write" ? "write" : "edit"
      const addedLines = Math.max(0, Math.trunc(asNumber(obj["addedLines"] ?? obj["added_lines"])))
      const removedLines = Math.max(0, Math.trunc(asNumber(obj["removedLines"] ?? obj["removed_lines"])))
      const summary = asString(obj["summary"], `${toolName} ${filePath} (+${addedLines}/-${removedLines})`)
      const patch = typeof obj["patch"] === "string" && obj["patch"].length > 0 ? obj["patch"] : undefined
      return {
        kind: "diff",
        filePath,
        toolName,
        addedLines,
        removedLines,
        summary,
        ...(patch !== undefined ? { patch } : {})
      }
    }
    case "context_usage": {
      const usedTokens = Math.max(0, Math.trunc(asNumber(obj["usedTokens"] ?? obj["used_tokens"])))
      const limitTokens = Math.max(0, Math.trunc(asNumber(obj["limitTokens"] ?? obj["limit_tokens"])))
      if (limitTokens <= 0 && usedTokens <= 0) return null
      const systemTokens = typeof obj["systemTokens"] === "number" && Number.isFinite(obj["systemTokens"]) ? Math.max(0, Math.trunc(obj["systemTokens"])) : undefined
      const toolTokens = typeof obj["toolTokens"] === "number" && Number.isFinite(obj["toolTokens"]) ? Math.max(0, Math.trunc(obj["toolTokens"])) : undefined
      const historyTokens = typeof obj["historyTokens"] === "number" && Number.isFinite(obj["historyTokens"]) ? Math.max(0, Math.trunc(obj["historyTokens"])) : undefined
      const cachedTokens = typeof obj["cachedTokens"] === "number" && Number.isFinite(obj["cachedTokens"]) ? Math.max(0, Math.trunc(obj["cachedTokens"])) : undefined
      return {
        kind: "context_usage",
        usedTokens,
        limitTokens,
        ...(systemTokens !== undefined ? { systemTokens } : {}),
        ...(toolTokens !== undefined ? { toolTokens } : {}),
        ...(historyTokens !== undefined ? { historyTokens } : {}),
        ...(cachedTokens !== undefined ? { cachedTokens } : {})
      }
    }
    default:
      return null
  }
}
