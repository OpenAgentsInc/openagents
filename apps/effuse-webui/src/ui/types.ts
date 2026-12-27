import { Schema } from "effect"
import {
  ArtifactSchema,
  AttachmentItemSchema,
  AutomationSchema,
  CanvasBoardSchema,
  ChannelMessageSchema,
  ChannelRoomSchema,
  ChatMessageSchema,
  ChatSummarySchema,
  ConnectionConfigSchema,
  FolderSchema,
  KnowledgeDocSchema,
  MemoryItemSchema,
  ModelOptionSchema,
  ModelPresetSchema,
  NoteDocSchema,
  PermissionModeSchema,
  PromptTemplateSchema,
  SessionBindingInfoSchema,
  SkillPackageSchema,
  TimerReminderSchema,
  ToolStepSchema,
  WorkspaceToolSchema,
  WorkspaceViewSchema,
  type EffuseWebuiPageProps
} from "../shared/schemas.ts"

export const KbExecViewResultSchema = Schema.Struct({
  ok: Schema.Boolean,
  command: Schema.String,
  stdout: Schema.String,
  stderr: Schema.String,
  durationMs: Schema.Number
})

export const WebuiModelSchema = Schema.Struct({
  view: WorkspaceViewSchema,
  sidebarCollapsed: Schema.Boolean,
  controlsDrawerOpen: Schema.Boolean,
  wsConnected: Schema.Boolean,
  liveVersion: Schema.Number,
  toast: Schema.NullOr(Schema.String),

  // Sidebar organization
  searchQuery: Schema.String,
  selectedFolderId: Schema.NullOr(Schema.String),
  newFolderDraft: Schema.String,
  temporaryChat: Schema.Boolean,

  // Chat & Multi-Model Arena
  folders: Schema.Array(FolderSchema),
  activeChatId: Schema.NullOr(Schema.String),
  chats: Schema.Array(ChatSummarySchema),
  messages: Schema.Array(ChatMessageSchema),
  activeBranchByParent: Schema.Record(Schema.String, Schema.Number),
  expandedReasoningIds: Schema.Array(Schema.String),
  editingMessageId: Schema.NullOr(Schema.String),
  editingDraft: Schema.String,
  composerDraft: Schema.String,
  composerAttachments: Schema.Array(AttachmentItemSchema),
  activeRunId: Schema.NullOr(Schema.String),
  selectedModelId: Schema.String,
  compareModelId: Schema.NullOr(Schema.String),
  permissionMode: PermissionModeSchema,
  creditBalanceFormatted: Schema.String,
  wsPath: Schema.String,
  models: Schema.Array(ModelOptionSchema),

  // Chat Controls Drafts
  chatSystemPromptDraft: Schema.String,
  chatTempDraft: Schema.String,
  chatMaxTokensDraft: Schema.String,

  // Workspace: Models, Knowledge, Prompts, Skills, Tools
  modelPresets: Schema.Array(ModelPresetSchema),
  presetSlugDraft: Schema.String,
  presetNameDraft: Schema.String,
  presetBaseDraft: Schema.String,
  presetSystemDraft: Schema.String,

  knowledgeDocs: Schema.Array(KnowledgeDocSchema),
  memories: Schema.Array(MemoryItemSchema),
  kbCommand: Schema.String,
  kbOutput: Schema.NullOr(KbExecViewResultSchema),
  docPathDraft: Schema.String,
  docTitleDraft: Schema.String,
  docContentDraft: Schema.String,
  docPrecogStatus: Schema.String,
  docPrecogError: Schema.NullOr(Schema.String),
  memPathDraft: Schema.String,
  memContentDraft: Schema.String,

  prompts: Schema.Array(PromptTemplateSchema),
  promptCmdDraft: Schema.String,
  promptTitleDraft: Schema.String,
  promptBodyDraft: Schema.String,

  skills: Schema.Array(SkillPackageSchema),
  selectedSkillId: Schema.NullOr(Schema.String),
  skillSlugDraft: Schema.String,
  skillNameDraft: Schema.String,
  skillSummaryDraft: Schema.String,
  skillContentDraft: Schema.String,

  workspaceTools: Schema.Array(WorkspaceToolSchema),
  selectedToolSlug: Schema.NullOr(Schema.String),
  toolSlugDraft: Schema.String,
  toolNameDraft: Schema.String,
  toolDescDraft: Schema.String,
  toolScriptDraft: Schema.String,
  toolValvesDraft: Schema.String,
  toolTestArgsDraft: Schema.String,
  toolTestOutput: Schema.NullOr(Schema.String),

  // Studio: Notes, Canvas, Artifacts, Automations + Timers, Channels
  notes: Schema.Array(NoteDocSchema),
  selectedNoteId: Schema.NullOr(Schema.String),
  noteTitleDraft: Schema.String,
  noteMarkdownDraft: Schema.String,

  canvases: Schema.Array(CanvasBoardSchema),
  selectedCanvasId: Schema.NullOr(Schema.String),
  selectedCanvasNodeId: Schema.NullOr(Schema.String),
  canvasNodeLabelDraft: Schema.String,
  canvasNodeBodyDraft: Schema.String,

  artifacts: Schema.Array(ArtifactSchema),
  selectedArtifactId: Schema.NullOr(Schema.String),
  artifactViewUrl: Schema.NullOr(Schema.String),
  artifactNonce: Schema.NullOr(Schema.String),
  artifactSplitMode: Schema.Literals(["split", "preview", "code"]),
  artifactSlugDraft: Schema.String,
  artifactTitleDraft: Schema.String,
  artifactHtmlDraft: Schema.String,

  automations: Schema.Array(AutomationSchema),
  autoNameDraft: Schema.String,
  autoScheduleDraft: Schema.String,
  autoScriptDraft: Schema.String,
  autoRunningId: Schema.NullOr(Schema.String),
  timers: Schema.Array(TimerReminderSchema),
  timerLabelDraft: Schema.String,
  timerDelayDraft: Schema.String,

  channels: Schema.Array(ChannelRoomSchema),
  selectedChannelId: Schema.NullOr(Schema.String),
  channelMessages: Schema.Array(ChannelMessageSchema),
  channelDraft: Schema.String,

  // Connections & Session
  connections: ConnectionConfigSchema,
  connOaKeyDraft: Schema.String,
  connOaBaseDraft: Schema.String,
  connCustomBaseDraft: Schema.String,
  connCustomKeyDraft: Schema.String,
  connOllamaBaseDraft: Schema.String,
  session: SessionBindingInfoSchema,
  sessionNotice: Schema.NullOr(Schema.String)
})
export type WebuiModel = typeof WebuiModelSchema.Type

export const WebuiMsgSchema = Schema.Union([
  Schema.TaggedStruct("SetView", { view: WorkspaceViewSchema }),
  Schema.TaggedStruct("ToggleSidebar", {}),
  Schema.TaggedStruct("ToggleControlsDrawer", {}),
  Schema.TaggedStruct("ToggleTemporaryChat", {}),
  Schema.TaggedStruct("SetSearchQuery", { query: Schema.String }),
  Schema.TaggedStruct("SelectFolderFilter", { folderId: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct("SetNewFolderDraft", { value: Schema.String }),
  Schema.TaggedStruct("CreateFolder", {}),
  Schema.TaggedStruct("FoldersSynced", { folders: Schema.Array(FolderSchema) }),

  // Chat & Arena
  Schema.TaggedStruct("SelectModel", { modelId: Schema.String }),
  Schema.TaggedStruct("SelectCompareModel", { modelId: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct("SetPermissionMode", { mode: PermissionModeSchema }),
  Schema.TaggedStruct("SetComposerDraft", { value: Schema.String }),
  Schema.TaggedStruct("InsertPromptTemplate", { content: Schema.String }),
  Schema.TaggedStruct("AddAttachment", { item: AttachmentItemSchema }),
  Schema.TaggedStruct("RemoveAttachment", { index: Schema.Number }),
  Schema.TaggedStruct("CreateNewChat", {}),
  Schema.TaggedStruct("SelectChat", { chatId: Schema.String }),
  Schema.TaggedStruct("TogglePinChat", { chatId: Schema.String, pinned: Schema.Boolean }),
  Schema.TaggedStruct("DeleteChat", { chatId: Schema.String }),
  Schema.TaggedStruct("SendPrompt", {}),
  Schema.TaggedStruct("RegenerateMessage", { parentUserId: Schema.String }),
  Schema.TaggedStruct("StartEditMessage", { messageId: Schema.String, content: Schema.String }),
  Schema.TaggedStruct("SetEditingDraft", { value: Schema.String }),
  Schema.TaggedStruct("CancelEditMessage", {}),
  Schema.TaggedStruct("SubmitEditBranch", { parentId: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct("SwitchBranch", { parentKey: Schema.String, index: Schema.Number }),
  Schema.TaggedStruct("ToggleReasoning", { messageId: Schema.String }),
  Schema.TaggedStruct("ForkChat", { messageId: Schema.String }),
  Schema.TaggedStruct("CompactChat", {}),
  Schema.TaggedStruct("CopyText", { text: Schema.String }),
  Schema.TaggedStruct("SaveCodeAsArtifact", { code: Schema.String, lang: Schema.String }),
  Schema.TaggedStruct("CancelRun", {}),
  Schema.TaggedStruct("SetChatControlDraft", {
    field: Schema.Literals(["systemPrompt", "temperature", "maxTokens"]),
    value: Schema.String
  }),
  Schema.TaggedStruct("SaveChatControls", {}),
  Schema.TaggedStruct("ChatLoaded", {
    chatId: Schema.String,
    chats: Schema.Array(ChatSummarySchema),
    messages: Schema.Array(ChatMessageSchema)
  }),
  Schema.TaggedStruct("ChatsSynced", { chats: Schema.Array(ChatSummarySchema) }),
  Schema.TaggedStruct("RunDispatched", {
    runId: Schema.String,
    chatId: Schema.String,
    chats: Schema.Array(ChatSummarySchema),
    messages: Schema.Array(ChatMessageSchema)
  }),
  Schema.TaggedStruct("StreamDelta", { chatId: Schema.String, messageId: Schema.String, delta: Schema.String }),
  Schema.TaggedStruct("StreamReasoning", { chatId: Schema.String, messageId: Schema.String, delta: Schema.String }),
  Schema.TaggedStruct("StreamStep", { chatId: Schema.String, messageId: Schema.String, step: ToolStepSchema }),
  Schema.TaggedStruct("StreamFinished", {
    chatId: Schema.String,
    messageId: Schema.String,
    status: Schema.Literals(["done", "cancelled", "error"]),
    content: Schema.String,
    reasoning: Schema.String
  }),
  Schema.TaggedStruct("WsStatus", { connected: Schema.Boolean }),
  Schema.TaggedStruct("LiveSummaryUpdated", { version: Schema.Number, chats: Schema.Array(ChatSummarySchema) }),
  Schema.TaggedStruct("SetToast", { message: Schema.NullOr(Schema.String) }),

  // Models
  Schema.TaggedStruct("SetPresetDraft", { field: Schema.Literals(["slug", "name", "base", "system"]), value: Schema.String }),
  Schema.TaggedStruct("SaveModelPreset", {}),
  Schema.TaggedStruct("ModelsSynced", { modelPresets: Schema.Array(ModelPresetSchema), models: Schema.Array(ModelOptionSchema) }),
  Schema.TaggedStruct("SyncLiveModels", {}),

  // Knowledge
  Schema.TaggedStruct("SetKbCommand", { value: Schema.String }),
  Schema.TaggedStruct("RunKbExec", {}),
  Schema.TaggedStruct("KbExecFinished", { result: KbExecViewResultSchema }),
  Schema.TaggedStruct("SetDocDraft", { field: Schema.Literals(["path", "title", "content"]), value: Schema.String }),
  Schema.TaggedStruct("DocPrecogResult", { status: Schema.String, error: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct("SaveKnowledgeDoc", {}),
  Schema.TaggedStruct("KnowledgeSynced", { docs: Schema.Array(KnowledgeDocSchema), memories: Schema.Array(MemoryItemSchema) }),
  Schema.TaggedStruct("SetMemDraft", { field: Schema.Literals(["path", "content"]), value: Schema.String }),
  Schema.TaggedStruct("SaveMemory", {}),

  // Prompts
  Schema.TaggedStruct("SetPromptDraft", { field: Schema.Literals(["command", "title", "content"]), value: Schema.String }),
  Schema.TaggedStruct("SavePrompt", {}),
  Schema.TaggedStruct("PromptsSynced", { prompts: Schema.Array(PromptTemplateSchema) }),

  // Skills
  Schema.TaggedStruct("SelectSkill", { id: Schema.String }),
  Schema.TaggedStruct("SetSkillDraft", { field: Schema.Literals(["slug", "name", "summary", "content"]), value: Schema.String }),
  Schema.TaggedStruct("SaveSkill", {}),
  Schema.TaggedStruct("SkillsSynced", { skills: Schema.Array(SkillPackageSchema) }),

  // Workspace Tools
  Schema.TaggedStruct("SelectWorkspaceTool", { slug: Schema.String }),
  Schema.TaggedStruct("SetToolDraft", { field: Schema.Literals(["slug", "name", "desc", "script", "valves", "testArgs"]), value: Schema.String }),
  Schema.TaggedStruct("SaveWorkspaceTool", {}),
  Schema.TaggedStruct("RunWorkspaceToolTest", {}),
  Schema.TaggedStruct("ToolTestFinished", { output: Schema.String }),
  Schema.TaggedStruct("ToolsSynced", { workspaceTools: Schema.Array(WorkspaceToolSchema) }),

  // Notes
  Schema.TaggedStruct("SelectNote", { id: Schema.String }),
  Schema.TaggedStruct("NewNote", {}),
  Schema.TaggedStruct("SetNoteDraft", { field: Schema.Literals(["title", "markdown"]), value: Schema.String }),
  Schema.TaggedStruct("SaveNote", {}),
  Schema.TaggedStruct("NotesSynced", { notes: Schema.Array(NoteDocSchema) }),

  // Canvas
  Schema.TaggedStruct("SelectCanvasNode", { nodeId: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct("SetCanvasDraft", { field: Schema.Literals(["label", "body"]), value: Schema.String }),
  Schema.TaggedStruct("AddCanvasNode", {}),
  Schema.TaggedStruct("CanvasesSynced", { canvases: Schema.Array(CanvasBoardSchema) }),

  // Artifacts
  Schema.TaggedStruct("SelectArtifact", { artifactId: Schema.String }),
  Schema.TaggedStruct("SetArtifactSplitMode", { mode: Schema.Literals(["split", "preview", "code"]) }),
  Schema.TaggedStruct("ArtifactViewTokenReady", { artifactId: Schema.String, viewUrl: Schema.String, nonce: Schema.String }),
  Schema.TaggedStruct("SetArtifactDraft", { field: Schema.Literals(["slug", "title", "html"]), value: Schema.String }),
  Schema.TaggedStruct("SaveArtifact", {}),
  Schema.TaggedStruct("ArtifactsSynced", { artifacts: Schema.Array(ArtifactSchema) }),

  // Automations & Timers
  Schema.TaggedStruct("RunAutomation", { id: Schema.String }),
  Schema.TaggedStruct("SetAutomationDraft", { field: Schema.Literals(["name", "schedule", "script"]), value: Schema.String }),
  Schema.TaggedStruct("SaveAutomation", {}),
  Schema.TaggedStruct("AutomationsSynced", { automations: Schema.Array(AutomationSchema) }),
  Schema.TaggedStruct("SetTimerDraft", { field: Schema.Literals(["label", "delay"]), value: Schema.String }),
  Schema.TaggedStruct("CreateTimer", {}),
  Schema.TaggedStruct("TimersSynced", { timers: Schema.Array(TimerReminderSchema) }),

  // Channels
  Schema.TaggedStruct("SelectChannel", { channelId: Schema.String }),
  Schema.TaggedStruct("SetChannelDraft", { value: Schema.String }),
  Schema.TaggedStruct("SendChannelMessage", {}),
  Schema.TaggedStruct("ChannelMessagesSynced", { channelId: Schema.String, messages: Schema.Array(ChannelMessageSchema) }),
  Schema.TaggedStruct("ChannelMessageReceived", { message: ChannelMessageSchema }),

  // Connections
  Schema.TaggedStruct("SetConnectionDraft", {
    field: Schema.Literals(["oaKey", "oaBase", "customBase", "customKey", "ollamaBase"]),
    value: Schema.String
  }),
  Schema.TaggedStruct("ToggleDeferredToolSearch", {}),
  Schema.TaggedStruct("SaveConnections", {}),
  Schema.TaggedStruct("ConnectionsSynced", { connections: ConnectionConfigSchema, models: Schema.Array(ModelOptionSchema) }),

  // Session Binding
  Schema.TaggedStruct("LoginSession", {}),
  Schema.TaggedStruct("BindDeviceKey", {}),
  Schema.TaggedStruct("RotateSessionToken", {}),
  Schema.TaggedStruct("SimulateReplayAttack", {}),
  Schema.TaggedStruct("LogoutSession", {}),
  Schema.TaggedStruct("SessionSynced", { session: SessionBindingInfoSchema, notice: Schema.NullOr(Schema.String) })
])
export type WebuiMsg = typeof WebuiMsgSchema.Type

export function createInitialWebuiModel(props: EffuseWebuiPageProps): WebuiModel {
  const activeChat = props.chats.find((c) => c.id === props.activeChatId) ?? props.chats[0] ?? null
  const firstNote = props.notes[0] ?? null
  const firstCanvas = props.canvases[0] ?? null
  const firstArtifact = props.artifacts[0] ?? null
  const firstTool = props.workspaceTools[0] ?? null
  const firstSkill = props.skills[0] ?? null
  const firstChannel = props.channels[0] ?? null

  return {
    view: props.view,
    sidebarCollapsed: false,
    controlsDrawerOpen: false,
    wsConnected: false,
    liveVersion: 0,
    toast: null,

    searchQuery: "",
    selectedFolderId: null,
    newFolderDraft: "",
    temporaryChat: false,

    folders: [...props.folders],
    activeChatId: activeChat?.id ?? null,
    chats: [...props.chats],
    messages: [...props.messages],
    activeBranchByParent: {},
    expandedReasoningIds: [],
    editingMessageId: null,
    editingDraft: "",
    composerDraft: "",
    composerAttachments: [],
    activeRunId: null,
    selectedModelId: activeChat?.modelId ?? props.defaultModelId,
    compareModelId: activeChat?.compareModelId ?? null,
    permissionMode: props.permissionMode,
    creditBalanceFormatted: props.creditBalanceFormatted,
    wsPath: props.wsPath,
    models: [...props.models],

    chatSystemPromptDraft: activeChat?.systemPrompt ?? "",
    chatTempDraft: String(activeChat?.temperature ?? 0.7),
    chatMaxTokensDraft: String(activeChat?.maxTokens ?? 4096),

    modelPresets: [...props.modelPresets],
    presetSlugDraft: "darklit-designer",
    presetNameDraft: "Darklit Designer",
    presetBaseDraft: "google/gemini-4-neon",
    presetSystemDraft: "Design interfaces strictly in Darklit v2 (#000000 void, Psionic Sans, Ring glyphs).",

    knowledgeDocs: [...props.knowledgeDocs],
    memories: [...props.memories],
    kbCommand: "tree /",
    kbOutput: null,
    docPathDraft: "/notes/architecture.md",
    docTitleDraft: "Architecture Notes",
    docContentDraft: "# Notes\n\nAdd workspace reference notes here.",
    docPrecogStatus: "Ready",
    docPrecogError: null,
    memPathDraft: "/workspace/notes",
    memContentDraft: "",

    prompts: [...props.prompts],
    promptCmdDraft: "/diff",
    promptTitleDraft: "Diff Review",
    promptBodyDraft: "Review {{file}} for regressions and missing edge cases.",

    skills: [...props.skills],
    selectedSkillId: firstSkill?.id ?? null,
    skillSlugDraft: "darklit-ui",
    skillNameDraft: "Darklit UI",
    skillSummaryDraft: "Strict Darklit v2 tokens, typography, and Ring glyph rules.",
    skillContentDraft: "# Darklit UI\n\n- Ground is `#000000`.\n- Status is always a Ring glyph.",

    workspaceTools: [...props.workspaceTools],
    selectedToolSlug: firstTool?.slug ?? null,
    toolSlugDraft: firstTool?.slug ?? "ga_cost_calc",
    toolNameDraft: firstTool?.name ?? "GA Cost Calculator",
    toolDescDraft: firstTool?.description ?? "Computes vendor GA token cost in USD.",
    toolScriptDraft: firstTool?.script ?? "return { ok: true, args };",
    toolValvesDraft: firstTool?.valvesJson ?? "{}",
    toolTestArgsDraft: JSON.stringify({ model: "neon", inputTokens: 100000, outputTokens: 20000 }),
    toolTestOutput: null,

    notes: [...props.notes],
    selectedNoteId: firstNote?.id ?? null,
    noteTitleDraft: firstNote?.title ?? "Untitled Note",
    noteMarkdownDraft: firstNote?.markdown ?? "",

    canvases: [...props.canvases],
    selectedCanvasId: firstCanvas?.id ?? null,
    selectedCanvasNodeId: firstCanvas?.nodes[0]?.id ?? null,
    canvasNodeLabelDraft: "New Service",
    canvasNodeBodyDraft: "Connected via LiveQuery",

    artifacts: [...props.artifacts],
    selectedArtifactId: firstArtifact?.id ?? null,
    artifactViewUrl: null,
    artifactNonce: null,
    artifactSplitMode: "split",
    artifactSlugDraft: firstArtifact?.slug ?? "status-tile",
    artifactTitleDraft: firstArtifact?.title ?? "Status Tile",
    artifactHtmlDraft: firstArtifact?.html ?? "<div>Artifact</div>",

    automations: [...props.automations],
    autoNameDraft: "Doc Drift Check",
    autoScheduleDraft: "*/10 * * * *",
    autoScriptDraft: `const res = callTool("kb_exec", { command: "ls /" });\nlog(res.stdout);\nreturn { state: { checked: (state.checked || 0) + 1 }, prompt: null };`,
    autoRunningId: null,
    timers: [...props.timers],
    timerLabelDraft: "Check deploy",
    timerDelayDraft: "60",

    channels: [...props.channels],
    selectedChannelId: firstChannel?.id ?? null,
    channelMessages: [...props.channelMessages],
    channelDraft: "",

    connections: props.connections,
    connOaKeyDraft: "",
    connOaBaseDraft: props.connections.openagentsApiBase,
    connCustomBaseDraft: props.connections.customOpenAiBase,
    connCustomKeyDraft: "",
    connOllamaBaseDraft: props.connections.ollamaBase,
    session: props.session,
    sessionNotice: null
  }
}
