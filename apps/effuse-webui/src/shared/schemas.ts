import { Schema } from "effect"

export const WorkspaceViewSchema = Schema.Literals([
  "thread",
  "knowledge",
  "artifacts",
  "automations",
  "session"
])
export type WorkspaceView = typeof WorkspaceViewSchema.Type

export const PermissionModeSchema = Schema.Literals(["allow-all", "ask"])
export type PermissionMode = typeof PermissionModeSchema.Type

export const RingStateSchema = Schema.Literals(["idle", "working", "ok", "alert", "warn", "info"])
export type RingState = typeof RingStateSchema.Type

export const ModelOptionSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  provider: Schema.Literals(["openagents-cloud", "local-openai", "offline-sim"]),
  pricingHint: Schema.String
})
export type ModelOption = typeof ModelOptionSchema.Type

export const ToolStepSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  argsPreview: Schema.String,
  resultPreview: Schema.String,
  status: Schema.Literals(["working", "ok", "alert", "warn"]),
  durationMs: Schema.Number
})
export type ToolStep = typeof ToolStepSchema.Type

export const MessageUsageSchema = Schema.Struct({
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cachedInputTokens: Schema.Number
})
export type MessageUsage = typeof MessageUsageSchema.Type

export const ChatMessageSchema = Schema.Struct({
  id: Schema.String,
  chatId: Schema.String,
  parentId: Schema.NullOr(Schema.String),
  role: Schema.Literals(["user", "assistant", "system"]),
  content: Schema.String,
  modelId: Schema.String,
  status: Schema.Literals(["streaming", "done", "cancelled", "error"]),
  steps: Schema.Array(ToolStepSchema),
  createdAtIso: Schema.String,
  usage: MessageUsageSchema
})
export type ChatMessage = typeof ChatMessageSchema.Type

export const ChatSummarySchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  modelId: Schema.String,
  activeMessageId: Schema.NullOr(Schema.String),
  messageCount: Schema.Number,
  hasActiveRun: Schema.Boolean,
  updatedAtIso: Schema.String
})
export type ChatSummary = typeof ChatSummarySchema.Type

export const KnowledgeDocSchema = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  title: Schema.String,
  content: Schema.String,
  bytes: Schema.Number,
  sha256: Schema.String,
  updatedAtIso: Schema.String
})
export type KnowledgeDoc = typeof KnowledgeDocSchema.Type

export const MemoryItemSchema = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  scope: Schema.Literals(["account", "folder"]),
  kind: Schema.Literals(["user", "context"]),
  content: Schema.String,
  updatedAtIso: Schema.String
})
export type MemoryItem = typeof MemoryItemSchema.Type

export const ArtifactSchema = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  title: Schema.String,
  version: Schema.Number,
  sha256: Schema.String,
  html: Schema.String,
  stateJson: Schema.String,
  updatedAtIso: Schema.String
})
export type Artifact = typeof ArtifactSchema.Type

export const AutomationSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  schedule: Schema.String,
  script: Schema.String,
  allowedTools: Schema.Array(Schema.String),
  stateJson: Schema.String,
  lastStatus: Schema.Literals(["idle", "silent", "escalated", "error"]),
  lastRunAtIso: Schema.NullOr(Schema.String),
  lastTokens: Schema.Number,
  lastPrompt: Schema.NullOr(Schema.String),
  lastOutput: Schema.String,
  runCount: Schema.Number
})
export type Automation = typeof AutomationSchema.Type

export const SessionBindingInfoSchema = Schema.Struct({
  sessionId: Schema.NullOr(Schema.String),
  authenticated: Schema.Boolean,
  bound: Schema.Boolean,
  deviceKeyFingerprint: Schema.NullOr(Schema.String),
  rotationCount: Schema.Number,
  status: Schema.Literals(["active", "unbound", "revoked"]),
  lastRotatedAtIso: Schema.NullOr(Schema.String),
  replayBlockedCount: Schema.Number,
  secureCookieActive: Schema.Boolean
})
export type SessionBindingInfo = typeof SessionBindingInfoSchema.Type

export const EffuseWebuiPagePropsSchema = Schema.Struct({
  view: WorkspaceViewSchema,
  activeChatId: Schema.NullOr(Schema.String),
  chats: Schema.Array(ChatSummarySchema),
  messages: Schema.Array(ChatMessageSchema),
  knowledgeDocs: Schema.Array(KnowledgeDocSchema),
  memories: Schema.Array(MemoryItemSchema),
  artifacts: Schema.Array(ArtifactSchema),
  automations: Schema.Array(AutomationSchema),
  session: SessionBindingInfoSchema,
  models: Schema.Array(ModelOptionSchema),
  defaultModelId: Schema.String,
  permissionMode: PermissionModeSchema,
  cloudConfigured: Schema.Boolean,
  creditBalanceFormatted: Schema.String,
  wsPath: Schema.String
})
export type EffuseWebuiPageProps = typeof EffuseWebuiPagePropsSchema.Type

export const CreateKnowledgeDocInput = Schema.Struct({
  path: Schema.String.pipe(
    Schema.check(
      Schema.isMinLength(2),
      Schema.isMaxLength(160),
      Schema.isPattern(/^\/?[a-zA-Z0-9._/-]+$/)
    )
  ),
  title: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(120))),
  content: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(200_000)))
})
export type CreateKnowledgeDocInput = typeof CreateKnowledgeDocInput.Type

export const CreateMemoryInput = Schema.Struct({
  path: Schema.String.pipe(
    Schema.check(
      Schema.isMinLength(2),
      Schema.isMaxLength(120),
      Schema.isPattern(/^\/[a-zA-Z0-9._/-]+$/)
    )
  ),
  scope: Schema.Literals(["account", "folder"]),
  kind: Schema.Literals(["user", "context"]),
  content: Schema.String.pipe(Schema.check(Schema.isMinLength(2), Schema.isMaxLength(2_000)))
})
export type CreateMemoryInput = typeof CreateMemoryInput.Type

export const CreateArtifactInput = Schema.Struct({
  slug: Schema.String.pipe(
    Schema.check(
      Schema.isMinLength(2),
      Schema.isMaxLength(64),
      Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    )
  ),
  title: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(80))),
  html: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(250_000)))
})
export type CreateArtifactInput = typeof CreateArtifactInput.Type

export const CreateAutomationInput = Schema.Struct({
  name: Schema.String.pipe(Schema.check(Schema.isMinLength(2), Schema.isMaxLength(80))),
  schedule: Schema.String.pipe(Schema.check(Schema.isMinLength(2), Schema.isMaxLength(40))),
  script: Schema.String.pipe(Schema.check(Schema.isMinLength(4), Schema.isMaxLength(16_000)))
})
export type CreateAutomationInput = typeof CreateAutomationInput.Type

export const CreateChatRunInput = Schema.Struct({
  prompt: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(32_000))),
  modelId: Schema.optional(Schema.String),
  parentId: Schema.optional(Schema.NullOr(Schema.String)),
  permissionMode: Schema.optional(PermissionModeSchema)
})
export type CreateChatRunInput = typeof CreateChatRunInput.Type

export const WORKSPACE_MODELS: ReadonlyArray<ModelOption> = [
  {
    id: "google/gemini-4-neon",
    label: "Gemini 4 Neon",
    provider: "openagents-cloud",
    pricingHint: "$3.00 / $15.00"
  },
  {
    id: "google/gemini-4-carbon",
    label: "Gemini 4 Carbon",
    provider: "openagents-cloud",
    pricingHint: "$4.00 / $20.00"
  },
  {
    id: "google/gemini-3.8-flash",
    label: "Gemini 3.8 Flash",
    provider: "openagents-cloud",
    pricingHint: "$0.30 / $2.50"
  },
  {
    id: "local/workspace-sim",
    label: "Local Workspace",
    provider: "offline-sim",
    pricingHint: "Offline"
  }
]

export function parsePathnameToView(pathname: string): {
  readonly view: WorkspaceView
  readonly chatId: string | null
} {
  const clean = pathname.replace(/\/+$/, "") || "/"
  if (clean === "/" || clean === "/thread") {
    return { view: "thread", chatId: null }
  }
  const chatMatch = /^\/chats\/([^/]+)$/.exec(clean)
  if (chatMatch && chatMatch[1]) {
    return { view: "thread", chatId: decodeURIComponent(chatMatch[1]) }
  }
  if (clean === "/knowledge") return { view: "knowledge", chatId: null }
  if (clean === "/artifacts") return { view: "artifacts", chatId: null }
  if (clean === "/automations") return { view: "automations", chatId: null }
  if (clean === "/session") return { view: "session", chatId: null }
  return { view: "thread", chatId: null }
}
