import { Schema } from "effect"

export const WorkspaceViewSchema = Schema.Literals([
  "thread",
  "models",
  "knowledge",
  "prompts",
  "skills",
  "tools",
  "notes",
  "canvas",
  "artifacts",
  "automations",
  "channels",
  "connections",
  "session"
])
export type WorkspaceView = typeof WorkspaceViewSchema.Type

export const PermissionModeSchema = Schema.Literals(["allow-all", "ask"])
export type PermissionMode = typeof PermissionModeSchema.Type

export const ModelOptionSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  provider: Schema.Literals(["openagents-cloud", "preset", "local-openai", "offline-sim"]),
  contextLength: Schema.Number,
  pricingHint: Schema.String,
  isPreset: Schema.Boolean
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

export const AttachmentItemSchema = Schema.Struct({
  kind: Schema.Literals(["file", "knowledge", "skill"]),
  name: Schema.String,
  ref: Schema.String
})
export type AttachmentItem = typeof AttachmentItemSchema.Type

export const ChatMessageSchema = Schema.Struct({
  id: Schema.String,
  chatId: Schema.String,
  parentId: Schema.NullOr(Schema.String),
  role: Schema.Literals(["user", "assistant", "system"]),
  content: Schema.String,
  reasoning: Schema.String,
  modelId: Schema.String,
  status: Schema.Literals(["streaming", "done", "cancelled", "error"]),
  steps: Schema.Array(ToolStepSchema),
  attachments: Schema.Array(AttachmentItemSchema),
  isCompaction: Schema.Boolean,
  createdAtIso: Schema.String,
  usage: MessageUsageSchema
})
export type ChatMessage = typeof ChatMessageSchema.Type

export const FolderSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  systemPrompt: Schema.String,
  updatedAtIso: Schema.String
})
export type Folder = typeof FolderSchema.Type

export const ChatSummarySchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  modelId: Schema.String,
  compareModelId: Schema.NullOr(Schema.String),
  folderId: Schema.NullOr(Schema.String),
  pinned: Schema.Boolean,
  archived: Schema.Boolean,
  systemPrompt: Schema.String,
  temperature: Schema.Number,
  maxTokens: Schema.Number,
  activeMessageId: Schema.NullOr(Schema.String),
  messageCount: Schema.Number,
  hasActiveRun: Schema.Boolean,
  updatedAtIso: Schema.String
})
export type ChatSummary = typeof ChatSummarySchema.Type

export const ModelPresetSchema = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  name: Schema.String,
  baseModelId: Schema.String,
  systemPrompt: Schema.String,
  temperature: Schema.Number,
  maxTokens: Schema.Number,
  knowledgePaths: Schema.Array(Schema.String),
  skillSlugs: Schema.Array(Schema.String),
  enabledTools: Schema.Array(Schema.String),
  updatedAtIso: Schema.String
})
export type ModelPreset = typeof ModelPresetSchema.Type

export const PromptTemplateSchema = Schema.Struct({
  id: Schema.String,
  command: Schema.String,
  title: Schema.String,
  content: Schema.String,
  updatedAtIso: Schema.String
})
export type PromptTemplate = typeof PromptTemplateSchema.Type

export const SkillFileSchema = Schema.Struct({
  path: Schema.String,
  content: Schema.String
})
export type SkillFile = typeof SkillFileSchema.Type

export const SkillPackageSchema = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  name: Schema.String,
  summary: Schema.String,
  files: Schema.Array(SkillFileSchema),
  updatedAtIso: Schema.String
})
export type SkillPackage = typeof SkillPackageSchema.Type

export const WorkspaceToolSchema = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  name: Schema.String,
  description: Schema.String,
  script: Schema.String,
  valvesJson: Schema.String,
  version: Schema.Number,
  enabled: Schema.Boolean,
  updatedAtIso: Schema.String
})
export type WorkspaceTool = typeof WorkspaceToolSchema.Type

export const NoteDocSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  markdown: Schema.String,
  version: Schema.Number,
  updatedAtIso: Schema.String
})
export type NoteDoc = typeof NoteDocSchema.Type

export const CanvasNodeSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  body: Schema.String,
  x: Schema.Number,
  y: Schema.Number,
  kind: Schema.Literals(["concept", "agent", "data", "note"])
})
export type CanvasNode = typeof CanvasNodeSchema.Type

export const CanvasEdgeSchema = Schema.Struct({
  id: Schema.String,
  from: Schema.String,
  to: Schema.String,
  label: Schema.String
})
export type CanvasEdge = typeof CanvasEdgeSchema.Type

export const CanvasBoardSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  nodes: Schema.Array(CanvasNodeSchema),
  edges: Schema.Array(CanvasEdgeSchema),
  version: Schema.Number,
  updatedAtIso: Schema.String
})
export type CanvasBoard = typeof CanvasBoardSchema.Type

export const ChannelRoomSchema = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  name: Schema.String,
  description: Schema.String,
  updatedAtIso: Schema.String
})
export type ChannelRoom = typeof ChannelRoomSchema.Type

export const ChannelMessageSchema = Schema.Struct({
  id: Schema.String,
  channelId: Schema.String,
  author: Schema.String,
  role: Schema.Literals(["human", "assistant"]),
  content: Schema.String,
  createdAtIso: Schema.String
})
export type ChannelMessage = typeof ChannelMessageSchema.Type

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
  pinnedHome: Schema.Boolean,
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

export const TimerReminderSchema = Schema.Struct({
  id: Schema.String,
  chatId: Schema.NullOr(Schema.String),
  label: Schema.String,
  prompt: Schema.String,
  dueAtIso: Schema.String,
  status: Schema.Literals(["pending", "fired", "cancelled"])
})
export type TimerReminder = typeof TimerReminderSchema.Type

export const ConnectionConfigSchema = Schema.Struct({
  openagentsApiBase: Schema.String,
  openagentsKeyConfigured: Schema.Boolean,
  openagentsKeyMasked: Schema.String,
  customOpenAiBase: Schema.String,
  customKeyConfigured: Schema.Boolean,
  ollamaBase: Schema.String,
  deferredToolSearch: Schema.Boolean,
  autoCompactionThreshold: Schema.Number,
  defaultTemperature: Schema.Number
})
export type ConnectionConfig = typeof ConnectionConfigSchema.Type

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
  folders: Schema.Array(FolderSchema),
  chats: Schema.Array(ChatSummarySchema),
  messages: Schema.Array(ChatMessageSchema),
  modelPresets: Schema.Array(ModelPresetSchema),
  prompts: Schema.Array(PromptTemplateSchema),
  skills: Schema.Array(SkillPackageSchema),
  workspaceTools: Schema.Array(WorkspaceToolSchema),
  notes: Schema.Array(NoteDocSchema),
  canvases: Schema.Array(CanvasBoardSchema),
  channels: Schema.Array(ChannelRoomSchema),
  channelMessages: Schema.Array(ChannelMessageSchema),
  knowledgeDocs: Schema.Array(KnowledgeDocSchema),
  memories: Schema.Array(MemoryItemSchema),
  artifacts: Schema.Array(ArtifactSchema),
  automations: Schema.Array(AutomationSchema),
  timers: Schema.Array(TimerReminderSchema),
  connections: ConnectionConfigSchema,
  session: SessionBindingInfoSchema,
  models: Schema.Array(ModelOptionSchema),
  defaultModelId: Schema.String,
  permissionMode: PermissionModeSchema,
  creditBalanceFormatted: Schema.String,
  wsPath: Schema.String
})
export type EffuseWebuiPageProps = typeof EffuseWebuiPagePropsSchema.Type

// ---- Precognitive & Validation Inputs ----

export const CreateKnowledgeDocInput = Schema.Struct({
  path: Schema.String.pipe(
    Schema.check(
      Schema.isMinLength(2),
      Schema.isMaxLength(160),
      Schema.isPattern(/^\/?[a-zA-Z0-9._/-]+$/)
    )
  ),
  title: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(120))),
  content: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(250_000)))
})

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

export const CreateAutomationInput = Schema.Struct({
  name: Schema.String.pipe(Schema.check(Schema.isMinLength(2), Schema.isMaxLength(80))),
  schedule: Schema.String.pipe(Schema.check(Schema.isMinLength(2), Schema.isMaxLength(40))),
  script: Schema.String.pipe(Schema.check(Schema.isMinLength(4), Schema.isMaxLength(16_000)))
})

export const CreateChatRunInput = Schema.Struct({
  prompt: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(32_000))),
  modelId: Schema.optional(Schema.String),
  compareModelId: Schema.optional(Schema.NullOr(Schema.String)),
  parentId: Schema.optional(Schema.NullOr(Schema.String)),
  permissionMode: Schema.optional(PermissionModeSchema),
  attachments: Schema.optional(Schema.Array(AttachmentItemSchema)),
  temporary: Schema.optional(Schema.Boolean)
})

export const CreateModelPresetInput = Schema.Struct({
  slug: Schema.String.pipe(
    Schema.check(Schema.isMinLength(2), Schema.isMaxLength(64), Schema.isPattern(/^[a-z0-9-]+$/))
  ),
  name: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(80))),
  baseModelId: Schema.String.pipe(Schema.check(Schema.isMinLength(2), Schema.isMaxLength(120))),
  systemPrompt: Schema.String.pipe(Schema.check(Schema.isMaxLength(16_000))),
  temperature: Schema.optional(Schema.Number),
  maxTokens: Schema.optional(Schema.Number)
})

export const CreatePromptInput = Schema.Struct({
  command: Schema.String.pipe(
    Schema.check(Schema.isMinLength(2), Schema.isMaxLength(48), Schema.isPattern(/^\/?[a-z0-9-]+$/))
  ),
  title: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(80))),
  content: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(16_000)))
})

export const CreateSkillInput = Schema.Struct({
  slug: Schema.String.pipe(
    Schema.check(Schema.isMinLength(2), Schema.isMaxLength(64), Schema.isPattern(/^[a-z0-9-]+$/))
  ),
  name: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(80))),
  summary: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(300))),
  content: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(64_000)))
})

export const CreateWorkspaceToolInput = Schema.Struct({
  slug: Schema.String.pipe(
    Schema.check(Schema.isMinLength(2), Schema.isMaxLength(64), Schema.isPattern(/^[a-z0-9_-]+$/))
  ),
  name: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(80))),
  description: Schema.String.pipe(Schema.check(Schema.isMinLength(2), Schema.isMaxLength(400))),
  script: Schema.String.pipe(Schema.check(Schema.isMinLength(4), Schema.isMaxLength(32_000))),
  valvesJson: Schema.optional(Schema.String)
})

export const WORKSPACE_MODELS: ReadonlyArray<ModelOption> = [
  {
    id: "google/gemini-4-neon",
    label: "Gemini 4 Neon",
    provider: "openagents-cloud",
    contextLength: 1_048_576,
    pricingHint: "$3.00 / $15.00",
    isPreset: false
  },
  {
    id: "google/gemini-4-carbon",
    label: "Gemini 4 Carbon",
    provider: "openagents-cloud",
    contextLength: 1_048_576,
    pricingHint: "$4.00 / $20.00",
    isPreset: false
  },
  {
    id: "google/gemini-helium",
    label: "Gemini Helium",
    provider: "openagents-cloud",
    contextLength: 1_048_576,
    pricingHint: "$1.50 / $7.50",
    isPreset: false
  },
  {
    id: "openagents/pq4a-confidential",
    label: "Confidential PQ4A (TEE)",
    provider: "openagents-cloud",
    contextLength: 1_048_576,
    pricingHint: "TEE",
    isPreset: false
  },
  {
    id: "openagents/inkling-2-mini-1m",
    label: "Inkling 2 Mini 1M",
    provider: "openagents-cloud",
    contextLength: 1_048_576,
    pricingHint: "Psionic",
    isPreset: false
  },
  {
    id: "local/workspace-sim",
    label: "Local Workspace",
    provider: "offline-sim",
    contextLength: 128_000,
    pricingHint: "Offline",
    isPreset: false
  }
]

export function parsePathnameToView(pathname: string): {
  readonly view: WorkspaceView
  readonly chatId: string | null
} {
  const clean = pathname.replace(/\/+$/, "") || "/"
  if (clean === "/" || clean === "/thread") return { view: "thread", chatId: null }
  const chatMatch = /^\/chats\/([^/]+)$/.exec(clean)
  if (chatMatch && chatMatch[1]) {
    return { view: "thread", chatId: decodeURIComponent(chatMatch[1]) }
  }
  const map: Record<string, WorkspaceView> = {
    "/models": "models",
    "/knowledge": "knowledge",
    "/prompts": "prompts",
    "/skills": "skills",
    "/tools": "tools",
    "/notes": "notes",
    "/canvas": "canvas",
    "/artifacts": "artifacts",
    "/automations": "automations",
    "/channels": "channels",
    "/connections": "connections",
    "/session": "session"
  }
  return { view: map[clean] ?? "thread", chatId: null }
}
