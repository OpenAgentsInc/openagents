import {
  buildPrecognitionHeaders,
  createEffuseLiveClient
} from "@openagentsinc/effuse"
import { Effect, Queue, Schema, Stream } from "effect"
import { Command, Component, Mount } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  exportDevicePublicKeySpki,
  signChallengeWithDeviceKey
} from "./client/sessionBinding.ts"
import {
  ArtifactSchema,
  AutomationSchema,
  ChatMessageSchema,
  ChatSummarySchema,
  EffuseWebuiPagePropsSchema,
  KnowledgeDocSchema,
  MemoryItemSchema,
  ModelOptionSchema,
  PermissionModeSchema,
  SessionBindingInfoSchema,
  WorkspaceViewSchema,
  type Artifact,
  type Automation,
  type ChatMessage,
  type ChatSummary,
  type EffuseWebuiPageProps,
  type KnowledgeDoc,
  type MemoryItem,
  type SessionBindingInfo,
  type ToolStep,
  type WorkspaceView
} from "./shared/schemas.ts"

const KbExecViewResultSchema = Schema.Struct({
  ok: Schema.Boolean,
  command: Schema.String,
  stdout: Schema.String,
  stderr: Schema.String,
  durationMs: Schema.Number
})

export const WebuiModelSchema = Schema.Struct({
  view: WorkspaceViewSchema,
  sidebarCollapsed: Schema.Boolean,
  wsConnected: Schema.Boolean,
  liveVersion: Schema.Number,
  activeChatId: Schema.NullOr(Schema.String),
  chats: Schema.Array(ChatSummarySchema),
  messages: Schema.Array(ChatMessageSchema),
  composerDraft: Schema.String,
  activeRunId: Schema.NullOr(Schema.String),
  selectedModelId: Schema.String,
  permissionMode: PermissionModeSchema,
  cloudConfigured: Schema.Boolean,
  creditBalanceFormatted: Schema.String,
  wsPath: Schema.String,
  models: Schema.Array(ModelOptionSchema),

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

  artifacts: Schema.Array(ArtifactSchema),
  selectedArtifactId: Schema.NullOr(Schema.String),
  artifactViewUrl: Schema.NullOr(Schema.String),
  artifactNonce: Schema.NullOr(Schema.String),
  artifactSlugDraft: Schema.String,
  artifactTitleDraft: Schema.String,
  artifactHtmlDraft: Schema.String,

  automations: Schema.Array(AutomationSchema),
  autoNameDraft: Schema.String,
  autoScheduleDraft: Schema.String,
  autoScriptDraft: Schema.String,
  autoRunningId: Schema.NullOr(Schema.String),

  session: SessionBindingInfoSchema,
  sessionNotice: Schema.NullOr(Schema.String)
})
export type WebuiModel = typeof WebuiModelSchema.Type

export const WebuiMsgSchema = Schema.Union([
  Schema.TaggedStruct("SetView", { view: WorkspaceViewSchema }),
  Schema.TaggedStruct("ToggleSidebar", {}),
  Schema.TaggedStruct("SelectModel", { modelId: Schema.String }),
  Schema.TaggedStruct("SetPermissionMode", { mode: PermissionModeSchema }),
  Schema.TaggedStruct("SetComposerDraft", { value: Schema.String }),
  Schema.TaggedStruct("CreateNewChat", {}),
  Schema.TaggedStruct("SelectChat", { chatId: Schema.String }),
  Schema.TaggedStruct("SendPrompt", {}),
  Schema.TaggedStruct("CancelRun", {}),
  Schema.TaggedStruct("ChatLoaded", {
    chatId: Schema.String,
    chats: Schema.Array(ChatSummarySchema),
    messages: Schema.Array(ChatMessageSchema)
  }),
  Schema.TaggedStruct("RunDispatched", {
    runId: Schema.String,
    chatId: Schema.String,
    chats: Schema.Array(ChatSummarySchema),
    messages: Schema.Array(ChatMessageSchema)
  }),
  Schema.TaggedStruct("StreamDelta", {
    chatId: Schema.String,
    messageId: Schema.String,
    delta: Schema.String
  }),
  Schema.TaggedStruct("StreamStep", {
    chatId: Schema.String,
    messageId: Schema.String,
    step: Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      argsPreview: Schema.String,
      resultPreview: Schema.String,
      status: Schema.Literals(["working", "ok", "alert", "warn"]),
      durationMs: Schema.Number
    })
  }),
  Schema.TaggedStruct("StreamFinished", {
    chatId: Schema.String,
    messageId: Schema.String,
    status: Schema.Literals(["done", "cancelled", "error"]),
    content: Schema.String
  }),
  Schema.TaggedStruct("WsStatus", { connected: Schema.Boolean }),
  Schema.TaggedStruct("LiveSummaryUpdated", {
    version: Schema.Number,
    chats: Schema.Array(ChatSummarySchema),
    knowledgeCount: Schema.Number,
    artifactCount: Schema.Number,
    automationCount: Schema.Number
  }),

  Schema.TaggedStruct("SetKbCommand", { value: Schema.String }),
  Schema.TaggedStruct("RunKbExec", {}),
  Schema.TaggedStruct("KbExecFinished", { result: KbExecViewResultSchema }),
  Schema.TaggedStruct("SetDocDraft", {
    field: Schema.Literals(["path", "title", "content"]),
    value: Schema.String
  }),
  Schema.TaggedStruct("DocPrecogResult", {
    status: Schema.String,
    error: Schema.NullOr(Schema.String)
  }),
  Schema.TaggedStruct("SaveKnowledgeDoc", {}),
  Schema.TaggedStruct("KnowledgeSynced", {
    docs: Schema.Array(KnowledgeDocSchema),
    memories: Schema.Array(MemoryItemSchema)
  }),
  Schema.TaggedStruct("SetMemDraft", {
    field: Schema.Literals(["path", "content"]),
    value: Schema.String
  }),
  Schema.TaggedStruct("SaveMemory", {}),

  Schema.TaggedStruct("SelectArtifact", { artifactId: Schema.String }),
  Schema.TaggedStruct("ArtifactViewTokenReady", {
    artifactId: Schema.String,
    viewUrl: Schema.String,
    nonce: Schema.String
  }),
  Schema.TaggedStruct("SetArtifactDraft", {
    field: Schema.Literals(["slug", "title", "html"]),
    value: Schema.String
  }),
  Schema.TaggedStruct("SaveArtifact", {}),
  Schema.TaggedStruct("ArtifactsSynced", { artifacts: Schema.Array(ArtifactSchema) }),

  Schema.TaggedStruct("RunAutomation", { id: Schema.String }),
  Schema.TaggedStruct("SetAutomationDraft", {
    field: Schema.Literals(["name", "schedule", "script"]),
    value: Schema.String
  }),
  Schema.TaggedStruct("SaveAutomation", {}),
  Schema.TaggedStruct("AutomationsSynced", { automations: Schema.Array(AutomationSchema) }),

  Schema.TaggedStruct("LoginSession", {}),
  Schema.TaggedStruct("BindDeviceKey", {}),
  Schema.TaggedStruct("RotateSessionToken", {}),
  Schema.TaggedStruct("SimulateReplayAttack", {}),
  Schema.TaggedStruct("LogoutSession", {}),
  Schema.TaggedStruct("SessionSynced", {
    session: SessionBindingInfoSchema,
    notice: Schema.NullOr(Schema.String)
  })
])
export type WebuiMsg = typeof WebuiMsgSchema.Type

export function createInitialWebuiModel(props: EffuseWebuiPageProps): WebuiModel {
  const firstArtifact = props.artifacts[0] ?? null
  return {
    view: props.view,
    sidebarCollapsed: false,
    wsConnected: false,
    liveVersion: 0,
    activeChatId: props.activeChatId ?? props.chats[0]?.id ?? null,
    chats: [...props.chats],
    messages: [...props.messages],
    composerDraft: "",
    activeRunId: null,
    selectedModelId: props.defaultModelId,
    permissionMode: props.permissionMode,
    cloudConfigured: props.cloudConfigured,
    creditBalanceFormatted: props.creditBalanceFormatted,
    wsPath: props.wsPath,
    models: [...props.models],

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

    artifacts: [...props.artifacts],
    selectedArtifactId: firstArtifact?.id ?? null,
    artifactViewUrl: null,
    artifactNonce: null,
    artifactSlugDraft: "status-tile",
    artifactTitleDraft: "Status Tile",
    artifactHtmlDraft: `<div style="padding:16px;border:1px solid rgba(255,255,255,0.12);border-radius:12px;background:#0e0e11;">\n  <div style="font-size:15px;font-weight:500;">Status Tile</div>\n  <div style="color:#4ade80;margin-top:8px;">Ready</div>\n</div>`,

    automations: [...props.automations],
    autoNameDraft: "Doc Drift Check",
    autoScheduleDraft: "*/10 * * * *",
    autoScriptDraft: `const res = callTool("kb_exec", { command: "ls /" });\nlog(res.stdout);\nreturn { state: { checked: (state.checked || 0) + 1 }, prompt: null };`,
    autoRunningId: null,

    session: props.session,
    sessionNotice: null
  }
}

// ---- Commands ----

const PushPathCmd = Command.make(
  "effuse-webui/PushPath",
  { args: { pathname: Schema.String }, mode: "queue" },
  ({ pathname }) =>
    Effect.sync(() => {
      if (typeof window !== "undefined" && window.location.pathname !== pathname) {
        window.history.pushState({}, "", pathname)
      }
      return Component.noop
    })
)

const CreateChatCmd = Command.make(
  "effuse-webui/CreateChat",
  { args: { modelId: Schema.String }, mode: "queue" },
  ({ modelId }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const resp = await fetch("/api/chats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modelId })
      })
      const data = (await resp.json()) as {
        readonly chat: ChatSummary
        readonly chats: Array<ChatSummary>
      }
      return {
        _tag: "ChatLoaded",
        chatId: data.chat.id,
        chats: data.chats,
        messages: []
      }
    })
)

const LoadChatCmd = Command.make(
  "effuse-webui/LoadChat",
  { args: { chatId: Schema.String }, mode: "switch" },
  ({ chatId }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const resp = await fetch(`/api/chats/${encodeURIComponent(chatId)}`)
      const data = (await resp.json()) as {
        readonly chats: Array<ChatSummary>
        readonly messages: Array<ChatMessage>
      }
      return {
        _tag: "ChatLoaded",
        chatId,
        chats: data.chats,
        messages: data.messages
      }
    })
)

const DispatchRunCmd = Command.make(
  "effuse-webui/DispatchRun",
  {
    args: {
      chatId: Schema.NullOr(Schema.String),
      prompt: Schema.String,
      modelId: Schema.String,
      permissionMode: PermissionModeSchema
    },
    mode: "queue"
  },
  ({ chatId, prompt, modelId, permissionMode }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      let targetChatId = chatId
      if (!targetChatId) {
        const created = await fetch("/api/chats", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ modelId })
        })
        const createdJson = (await created.json()) as { readonly chat: ChatSummary }
        targetChatId = createdJson.chat.id
      }
      const resp = await fetch(`/api/chats/${encodeURIComponent(targetChatId)}/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, modelId, permissionMode })
      })
      const data = (await resp.json()) as {
        readonly runId: string
        readonly chatId: string
        readonly chats: Array<ChatSummary>
        readonly messages: Array<ChatMessage>
      }
      return {
        _tag: "RunDispatched",
        runId: data.runId,
        chatId: data.chatId,
        chats: data.chats,
        messages: data.messages
      }
    })
)

const CancelRunCmd = Command.make(
  "effuse-webui/CancelRun",
  { args: { runId: Schema.String, chatId: Schema.String }, mode: "queue" },
  ({ runId, chatId }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      await fetch(`/api/runs/${encodeURIComponent(runId)}/cancellation`, { method: "POST" })
      const resp = await fetch(`/api/chats/${encodeURIComponent(chatId)}`)
      const data = (await resp.json()) as {
        readonly chats: Array<ChatSummary>
        readonly messages: Array<ChatMessage>
      }
      return { _tag: "ChatLoaded", chatId, chats: data.chats, messages: data.messages }
    })
)

const RunKbExecCmd = Command.make(
  "effuse-webui/RunKbExec",
  { args: { command: Schema.String }, mode: "switch" },
  ({ command }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const resp = await fetch("/api/knowledge/exec", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command })
      })
      const result = (await resp.json()) as {
        readonly ok: boolean
        readonly command: string
        readonly stdout: string
        readonly stderr: string
        readonly durationMs: number
      }
      return { _tag: "KbExecFinished", result }
    })
)

const PrecogDocCmd = Command.make(
  "effuse-webui/PrecogDoc",
  {
    args: {
      path: Schema.String,
      title: Schema.String,
      content: Schema.String,
      field: Schema.String
    },
    mode: "switch"
  },
  ({ path, title, content, field }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const headers = buildPrecognitionHeaders({
        validateOnly: [field],
        extraHeaders: { "Content-Type": "application/json" }
      })
      const resp = await fetch("/api/knowledge", {
        method: "POST",
        headers,
        body: JSON.stringify({ path, title, content })
      })
      if (resp.status === 204) {
        return { _tag: "DocPrecogResult", status: "Valid", error: null }
      }
      const errJson = (await resp.json().catch(() => ({}))) as {
        readonly message?: string
        readonly errors?: Record<string, Array<string>>
      }
      const firstErr =
        Object.values(errJson.errors ?? {})[0]?.[0] ?? errJson.message ?? "Invalid input"
      return { _tag: "DocPrecogResult", status: "Invalid", error: firstErr }
    })
)

const SaveDocCmd = Command.make(
  "effuse-webui/SaveDoc",
  { args: { path: Schema.String, title: Schema.String, content: Schema.String }, mode: "queue" },
  ({ path, title, content }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const resp = await fetch("/api/knowledge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path, title, content })
      })
      if (!resp.ok) {
        const err = (await resp.json().catch(() => ({}))) as { readonly message?: string }
        return { _tag: "DocPrecogResult", status: "Invalid", error: err.message ?? "Save failed" }
      }
      const data = (await resp.json()) as {
        readonly docs: Array<KnowledgeDoc>
        readonly memories: Array<MemoryItem>
      }
      return { _tag: "KnowledgeSynced", docs: data.docs, memories: data.memories }
    })
)

const SaveMemoryCmd = Command.make(
  "effuse-webui/SaveMemory",
  { args: { path: Schema.String, content: Schema.String }, mode: "queue" },
  ({ path, content }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const resp = await fetch("/api/memories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path, scope: "folder", kind: "context", content })
      })
      const data = (await resp.json()) as {
        readonly docs: Array<KnowledgeDoc>
        readonly memories: Array<MemoryItem>
      }
      return { _tag: "KnowledgeSynced", docs: data.docs, memories: data.memories }
    })
)

const MintArtifactViewCmd = Command.make(
  "effuse-webui/MintArtifactView",
  { args: { artifactId: Schema.String }, mode: "switch" },
  ({ artifactId }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const resp = await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/view-token`, {
        method: "POST"
      })
      const data = (await resp.json()) as {
        readonly viewUrl: string
        readonly nonce: string
      }
      return {
        _tag: "ArtifactViewTokenReady",
        artifactId,
        viewUrl: data.viewUrl,
        nonce: data.nonce
      }
    })
)

const SaveArtifactCmd = Command.make(
  "effuse-webui/SaveArtifact",
  { args: { slug: Schema.String, title: Schema.String, html: Schema.String }, mode: "queue" },
  ({ slug, title, html }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const resp = await fetch("/api/artifacts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, title, html })
      })
      const data = (await resp.json()) as { readonly artifacts: Array<Artifact> }
      return { _tag: "ArtifactsSynced", artifacts: data.artifacts }
    })
)

const RunAutomationCmd = Command.make(
  "effuse-webui/RunAutomation",
  { args: { id: Schema.String }, mode: "queue" },
  ({ id }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const resp = await fetch(`/api/automations/${encodeURIComponent(id)}/runs`, {
        method: "POST"
      })
      const data = (await resp.json()) as { readonly automations: Array<Automation> }
      return { _tag: "AutomationsSynced", automations: data.automations }
    })
)

const SaveAutomationCmd = Command.make(
  "effuse-webui/SaveAutomation",
  { args: { name: Schema.String, schedule: Schema.String, script: Schema.String }, mode: "queue" },
  ({ name, schedule, script }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const resp = await fetch("/api/automations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, schedule, script })
      })
      const data = (await resp.json()) as { readonly automations: Array<Automation> }
      return { _tag: "AutomationsSynced", automations: data.automations }
    })
)

const SessionActionCmd = Command.make(
  "effuse-webui/SessionAction",
  {
    args: {
      action: Schema.Literals(["login", "bind", "rotate", "replay", "logout"])
    },
    mode: "queue"
  },
  ({ action }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      if (action === "login") {
        const resp = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ userLabel: "workspace-owner" })
        })
        const data = (await resp.json()) as { readonly session: SessionBindingInfo }
        return { _tag: "SessionSynced", session: data.session, notice: "Session created" }
      }
      if (action === "bind") {
        const chalResp = await fetch("/api/auth/challenge", { method: "POST" })
        if (!chalResp.ok) {
          const cur = (await chalResp.json().catch(() => ({}))) as {
            readonly session?: SessionBindingInfo
            readonly message?: string
          }
          return {
            _tag: "SessionSynced",
            session: cur.session ?? {
              sessionId: null,
              authenticated: false,
              bound: false,
              deviceKeyFingerprint: null,
              rotationCount: 0,
              status: "unbound",
              lastRotatedAtIso: null,
              replayBlockedCount: 0,
              secureCookieActive: false
            },
            notice: cur.message ?? "Log in first"
          }
        }
        const { challenge } = (await chalResp.json()) as { readonly challenge: string }
        const publicKeySpki = await exportDevicePublicKeySpki()
        const signature = await signChallengeWithDeviceKey(challenge)
        const bindResp = await fetch("/api/auth/bind", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ publicKeySpki, challenge, signature })
        })
        const data = (await bindResp.json()) as {
          readonly session: SessionBindingInfo
          readonly message?: string
        }
        return {
          _tag: "SessionSynced",
          session: data.session,
          notice: bindResp.ok ? "Device key bound" : (data.message ?? "Bind failed")
        }
      }
      if (action === "rotate") {
        const r1 = await fetch("/api/auth/refresh", { method: "POST" })
        if (r1.status === 428) {
          const { challenge } = (await r1.json()) as { readonly challenge: string }
          const signature = await signChallengeWithDeviceKey(challenge)
          const r2 = await fetch("/api/auth/refresh", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ challenge, signature })
          })
          const d2 = (await r2.json()) as {
            readonly session: SessionBindingInfo
            readonly message?: string
          }
          return {
            _tag: "SessionSynced",
            session: d2.session,
            notice: r2.ok ? "Rotated via HTTP 428" : (d2.message ?? "Rotate failed")
          }
        }
        const d1 = (await r1.json()) as {
          readonly session: SessionBindingInfo
          readonly message?: string
        }
        return {
          _tag: "SessionSynced",
          session: d1.session,
          notice: r1.ok ? "Token rotated" : (d1.message ?? "Rotate failed")
        }
      }
      if (action === "replay") {
        const resp = await fetch("/api/auth/simulate-replay", { method: "POST" })
        const data = (await resp.json()) as {
          readonly session: SessionBindingInfo
          readonly message?: string
        }
        return {
          _tag: "SessionSynced",
          session: data.session,
          notice: data.message ?? "Replay blocked"
        }
      }
      const resp = await fetch("/api/auth/logout", { method: "POST" })
      const data = (await resp.json()) as { readonly session: SessionBindingInfo }
      return { _tag: "SessionSynced", session: data.session, notice: "Logged out" }
    })
)

// ---- Realtime RFC 6455 WebSocket + LiveQuery Mount ----

const AttachRealtimeMount = Mount.makeStream(
  "effuse-webui/AttachRealtime",
  {
    args: {
      wsPath: Schema.String,
      activeChatId: Schema.NullOr(Schema.String)
    }
  },
  (_node, initialArgs, _changes) =>
    Stream.callback<WebuiMsg>((queue) => {
      if (typeof window === "undefined" || typeof globalThis.WebSocket === "undefined") {
        return Effect.void
      }
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:"
      const url = `${proto}//${window.location.host}${initialArgs.wsPath}`
      const client = createEffuseLiveClient({ url })
      let closed = false
      let unsubChat: (() => void) | null = null

      const subscribeChat = (chatId: string | null) => {
        unsubChat?.()
        unsubChat = null
        if (!chatId || closed) return
        unsubChat = client.subscribeChannel<Record<string, unknown>>(`chat.${chatId}`, {
          onEvent: (event, payload) => {
            if (event === "run.delta") {
              Queue.offerUnsafe(queue, {
                _tag: "StreamDelta",
                chatId: String(payload["chatId"] ?? chatId),
                messageId: String(payload["messageId"] ?? ""),
                delta: String(payload["delta"] ?? "")
              })
            } else if (event === "run.step" && payload["step"]) {
              Queue.offerUnsafe(queue, {
                _tag: "StreamStep",
                chatId: String(payload["chatId"] ?? chatId),
                messageId: String(payload["messageId"] ?? ""),
                step: payload["step"] as ToolStep
              })
            } else if (event === "run.finished") {
              Queue.offerUnsafe(queue, {
                _tag: "StreamFinished",
                chatId: String(payload["chatId"] ?? chatId),
                messageId: String(payload["messageId"] ?? ""),
                status: String(payload["status"] ?? "done") as "done" | "cancelled" | "error",
                content: String(payload["content"] ?? "")
              })
            }
          }
        })
      }

      return Effect.acquireRelease(
        Effect.sync(() => {
          void client
            .connect()
            .then(() => {
              if (closed) return
              Queue.offerUnsafe(queue, { _tag: "WsStatus", connected: true })

              client.watchQuery<{
                readonly chats: Array<ChatSummary>
                readonly knowledgeCount: number
                readonly artifactCount: number
                readonly automationCount: number
              }>(
                "workspace.summary",
                {},
                {
                  onSnapshot: (snap) => {
                    Queue.offerUnsafe(queue, {
                      _tag: "LiveSummaryUpdated",
                      version: snap.version,
                      chats: snap.data.chats,
                      knowledgeCount: snap.data.knowledgeCount,
                      artifactCount: snap.data.artifactCount,
                      automationCount: snap.data.automationCount
                    })
                  }
                }
              )

              subscribeChat(initialArgs.activeChatId)
            })
            .catch(() => {
              if (!closed) {
                Queue.offerUnsafe(queue, { _tag: "WsStatus", connected: false })
              }
            })
        }),
        () =>
          Effect.sync(() => {
            closed = true
            unsubChat?.()
            client.close()
          })
      )
    })
)

/**
 * OWUI-A9 One-Shot Nonced `MessageChannel` Host Bridge Mount:
 * Connects once to the active sandboxed artifact iframe using its server-minted nonce and
 * persists `state:set` updates back to `/api/artifacts/{id}/state`.
 */
const AttachArtifactBridgeMount = Mount.makeStream(
  "effuse-webui/AttachArtifactBridge",
  {
    args: {
      artifactId: Schema.NullOr(Schema.String),
      viewUrl: Schema.NullOr(Schema.String),
      nonce: Schema.NullOr(Schema.String)
    }
  },
  (_node, { artifactId, viewUrl, nonce }) =>
    Stream.callback<WebuiMsg>((queue) => {
      if (typeof window === "undefined" || !artifactId || !viewUrl || !nonce) {
        return Effect.void
      }
      let port1: MessagePort | null = null
      let cancelled = false
      let timer = 0

      const bindIframe = () => {
        if (cancelled) return
        const iframe =
          _node instanceof HTMLIFrameElement
            ? _node
            : document.querySelector<HTMLIFrameElement>('iframe[data-artifact-frame="true"]')
        if (!iframe || !iframe.contentWindow) return
        const channel = new MessageChannel()
        port1 = channel.port1
        port1.onmessage = (ev: MessageEvent) => {
          const data = ev.data as {
            readonly type?: string
            readonly key?: string
            readonly value?: unknown
          } | null
          if (data?.type === "state:set" && typeof data.key === "string") {
            void fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/state`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ [data.key]: data.value })
            })
              .then((r) => r.json())
              .then((res: { readonly artifacts?: Array<Artifact> }) => {
                if (!cancelled && res.artifacts) {
                  Queue.offerUnsafe(queue, { _tag: "ArtifactsSynced", artifacts: res.artifacts })
                }
              })
              .catch(() => {})
          }
        }
        iframe.contentWindow.postMessage(
          { type: "effuse-artifact:connect", nonce },
          "*",
          [channel.port2]
        )
      }

      return Effect.acquireRelease(
        Effect.sync(() => {
          timer = window.setTimeout(bindIframe, 250)
        }),
        () =>
          Effect.sync(() => {
            cancelled = true
            window.clearTimeout(timer)
            port1?.close()
          })
      )
    })
)

// ---- Outline SVG Mark & Ring Grammar ----

function renderBrandMark(h: Html.H<WebuiMsg>) {
  return h.svg
    .attrs({
      width: "18",
      height: "18",
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.5",
      "stroke-linecap": "round",
      "aria-hidden": "true"
    })
    .children(
      h.path.attr("d", "M12 3v7"),
      h.path.attr("d", "M18.36 6.64a9 9 0 1 1-12.73 0")
    )
}

function renderRing(
  h: Html.H<WebuiMsg>,
  state: "idle" | "active" | "working" | "ok" | "alert" | "warn" | "info",
  label: string
) {
  return h.span.class("oa-ring").attrs({ "data-state": state, "aria-label": label })
}

function renderInlineMarkdown(h: Html.H<WebuiMsg>, line: string) {
  const tokens = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter((t) => t.length > 0)
  return tokens.map((tok, idx) => {
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      return h.strong.key(`b-${idx}`).class("ew-md-strong").children(tok.slice(2, -2))
    }
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length > 2) {
      return h.code.key(`c-${idx}`).class("ew-md-code").children(tok.slice(1, -1))
    }
    return h.span.key(`t-${idx}`).children(tok)
  })
}

function renderAssistantMarkdown(h: Html.H<WebuiMsg>, text: string) {
  if (!text) return h.div.class("ew-msg-assistant-body").children("…")
  const lines = text.split("\n")
  const blocks = []
  let i = 0
  while (i < lines.length) {
    const raw = lines[i]!
    const trimmed = raw.trim()
    if (trimmed.length === 0) {
      i++
      continue
    }
    if (trimmed.startsWith("- ")) {
      const items = []
      while (i < lines.length && lines[i]!.trim().startsWith("- ")) {
        items.push(
          h.li.key(`li-${i}`).class("ew-md-li").children(...renderInlineMarkdown(h, lines[i]!.trim().slice(2)))
        )
        i++
      }
      blocks.push(h.ul.key(`ul-${i}`).class("ew-md-ul").children(...items))
      continue
    }
    if (trimmed.startsWith("> ")) {
      const quotes = []
      while (i < lines.length && lines[i]!.trim().startsWith("> ")) {
        quotes.push(
          h.div.key(`q-${i}`).children(...renderInlineMarkdown(h, lines[i]!.trim().slice(2)))
        )
        i++
      }
      blocks.push(h.blockquote.key(`bq-${i}`).class("ew-md-quote").children(...quotes))
      continue
    }
    blocks.push(h.p.key(`p-${i}`).class("ew-md-p").children(...renderInlineMarkdown(h, trimmed)))
    i++
  }
  return h.div.class("ew-msg-assistant-body").children(...blocks)
}

// ---- Views ----

function renderThreadView(h: Html.H<WebuiMsg>, model: WebuiModel) {
  const isWorking =
    model.activeRunId !== null || model.messages.some((m) => m.status === "streaming")

  const composer = h.div.class("ew-composer-dock").children(
    h.form
      .class("ew-composer-pill")
      .on("submit", { _tag: "SendPrompt" }, { preventDefault: true })
      .children(
        h.input
          .class("ew-composer-input")
          .attrs({
            type: "text",
            placeholder: "Ask anything",
            "aria-label": "Message input"
          })
          .value(model.composerDraft)
          .on("input", (ev) => ({ _tag: "SetComposerDraft", value: ev.value })),
        h.select
          .class("ew-value-chip")
          .attr("aria-label", "Model")
          .value(model.selectedModelId)
          .on("change", (ev) => ({ _tag: "SelectModel", modelId: ev.value }))
          .children(
            ...model.models.map((m) =>
              h.option
                .key(m.id)
                .attr("value", m.id)
                .children(m.label)
            )
          ),
        isWorking && model.activeRunId
          ? h.button
              .class("ew-btn")
              .attr("type", "button")
              .on("click", { _tag: "CancelRun" })
              .children("Stop")
          : h.button
              .class("ew-send-btn")
              .attrs({
                type: "submit",
                "aria-label": "Send",
                ...(model.composerDraft.trim().length === 0 ? { disabled: "" } : {})
              })
              .children("↑")
      )
  )

  if (model.messages.length === 0) {
    return h.div.class("ew-thread-wrap").children(
      h.div.class("ew-empty-stage").children(
        h.div.class("ew-orb").attr("data-working", isWorking ? "true" : "false"),
        h.h1.class("ew-empty-title").children("Effuse Workspace")
      ),
      composer
    )
  }

  return h.div.class("ew-thread-wrap").children(
    h.div.class("ew-scroll").children(
      h.div.class("ew-measure").children(
        ...model.messages.map((msg) =>
          h.article.key(msg.id).class("ew-msg").children(
            h.div.class("ew-msg-head").children(
              renderRing(
                h,
                msg.status === "streaming"
                  ? "working"
                  : msg.status === "error"
                    ? "alert"
                    : msg.role === "user"
                      ? "active"
                      : "ok",
                msg.role
              ),
              h.span.class("ew-msg-role").children(msg.role === "user" ? "You" : "Assistant"),
              msg.role === "assistant" ? h.span.children(msg.modelId) : h.span.children(""),
              msg.usage.outputTokens > 0
                ? h.span.children(`${msg.usage.outputTokens} tok`)
                : h.span.children("")
            ),
            msg.steps.length > 0
              ? h.div.class("ew-rail").children(
                  ...msg.steps.map((step) =>
                    h.div.key(step.id).class("ew-rail-step").children(
                      renderRing(h, step.status, step.name),
                      h.span.class("ew-step-name").children(step.name),
                      h.span.class("ew-step-arg").children(step.argsPreview),
                      h.span.class("ew-step-ms").children(`${Math.round(step.durationMs)}ms`)
                    )
                  )
                )
              : h.span.class("sr-only").children(""),
            msg.role === "user"
              ? h.div.class("ew-msg-user-body").children(msg.content)
              : renderAssistantMarkdown(h, msg.content)
          )
        )
      )
    ),
    composer
  )
}

function renderKnowledgeView(h: Html.H<WebuiMsg>, model: WebuiModel) {
  return h.div.class("ew-scroll").children(
    h.div.class("ew-measure-wide").children(
      h.div.class("ew-section-head").children(
        h.h1.class("ew-heading").children("Knowledge"),
        h.span.class("ew-inline-pair").children(
          h.span.class("ew-key").children(`${model.knowledgeDocs.length} files`),
          h.span.class("ew-val").children(`${model.memories.length} memories`)
        )
      ),
      h.div.class("ew-split").children(
        h.div.class("ew-card").children(
          h.h2.class("ew-subhead").children("POSIX Shell"),
          h.form
            .class("ew-inline-form")
            .on("submit", { _tag: "RunKbExec" }, { preventDefault: true })
            .children(
              h.input
                .class("ew-input ew-input-mono")
                .attrs({
                  type: "text",
                  placeholder: "grep -i replay /runbooks",
                  "aria-label": "kb_exec command"
                })
                .value(model.kbCommand)
                .on("input", (ev) => ({ _tag: "SetKbCommand", value: ev.value })),
              h.button.class("ew-btn ew-btn-primary").attr("type", "submit").children("Run")
            ),
          h.pre.class("ew-code").children(
            model.kbOutput
              ? model.kbOutput.ok
                ? model.kbOutput.stdout || "(empty)"
                : `error: ${model.kbOutput.stderr}`
              : "Run ls, tree, cat, grep, find, wc, stat, sed, or | pipes."
          ),
          h.div.class("ew-row-list").children(
            ...model.knowledgeDocs.map((doc) =>
              h.div.key(doc.id).class("ew-row").children(
                renderRing(h, "ok", doc.title),
                h.span.class("ew-inline-pair").children(
                  h.span.class("ew-key").children(doc.path),
                  h.span.class("ew-val").children(`${doc.bytes} B`)
                )
              )
            )
          )
        ),

        h.div.class("ew-stack-20").children(
          h.form
            .class("ew-card")
            .on("submit", { _tag: "SaveKnowledgeDoc" }, { preventDefault: true })
            .children(
              h.div.class("ew-section-head").children(
                h.h2.class("ew-subhead").children("Add Document"),
                h.span
                  .class(model.docPrecogError ? "ew-error-text" : "ew-ok-text")
                  .children(model.docPrecogError ?? model.docPrecogStatus)
              ),
              h.div.class("ew-field").children(
                h.label.class("ew-label").children("Path"),
                h.input
                  .class("ew-input ew-input-mono")
                  .attr("type", "text")
                  .value(model.docPathDraft)
                  .on("input", (ev) => ({
                    _tag: "SetDocDraft",
                    field: "path",
                    value: ev.value
                  }))
              ),
              h.div.class("ew-field").children(
                h.label.class("ew-label").children("Title"),
                h.input
                  .class("ew-input")
                  .attr("type", "text")
                  .value(model.docTitleDraft)
                  .on("input", (ev) => ({
                    _tag: "SetDocDraft",
                    field: "title",
                    value: ev.value
                  }))
              ),
              h.div.class("ew-field").children(
                h.label.class("ew-label").children("Content"),
                h.textarea
                  .class("ew-textarea")
                  .value(model.docContentDraft)
                  .on("input", (ev) => ({
                    _tag: "SetDocDraft",
                    field: "content",
                    value: ev.value
                  }))
              ),
              h.button.class("ew-btn").attr("type", "submit").children("Save file")
            ),

          h.div.class("ew-card").children(
            h.h2.class("ew-subhead").children("Memory Paths"),
            h.div.class("ew-row-list").children(
              ...model.memories.map((m) =>
                h.div.key(m.id).class("ew-row").children(
                  renderRing(h, "info", m.path),
                  h.span.class("ew-inline-pair").children(
                    h.span.class("ew-key").children(m.path),
                    h.span.class("ew-val").children(m.content)
                  )
                )
              )
            ),
            h.form
              .class("ew-inline-form")
              .on("submit", { _tag: "SaveMemory" }, { preventDefault: true })
              .children(
                h.input
                  .class("ew-input ew-input-mono ew-input-compact")
                  .attrs({ type: "text", placeholder: "/workspace/topic" })
                  .value(model.memPathDraft)
                  .on("input", (ev) => ({
                    _tag: "SetMemDraft",
                    field: "path",
                    value: ev.value
                  })),
                h.input
                  .class("ew-input")
                  .attrs({ type: "text", placeholder: "Remember a fact" })
                  .value(model.memContentDraft)
                  .on("input", (ev) => ({
                    _tag: "SetMemDraft",
                    field: "content",
                    value: ev.value
                  })),
                h.button.class("ew-btn").attr("type", "submit").children("Add")
              )
          )
        )
      )
    )
  )
}

function renderArtifactsView(h: Html.H<WebuiMsg>, model: WebuiModel) {
  const selected =
    model.artifacts.find((a) => a.id === model.selectedArtifactId) ?? model.artifacts[0] ?? null

  return h.div.class("ew-scroll").children(
    h.div.class("ew-measure-wide").children(
      h.div.class("ew-section-head").children(
        h.h1.class("ew-heading").children("Artifacts"),
        h.span.class("ew-inline-pair").children(
          h.span.class("ew-key").children(`${model.artifacts.length} saved`),
          h.span.class("ew-val").children("Closed CSP")
        )
      ),
      h.div.class("ew-split").children(
        h.div.class("ew-card").children(
          h.div.class("ew-section-head").children(
            h.h2.class("ew-subhead").children(selected ? selected.title : "Preview"),
            selected
              ? h.span.class("ew-inline-pair").children(
                  h.span.class("ew-key").children(`v${selected.version}`),
                  h.span.class("ew-val").children(selected.sha256.slice(0, 10))
                )
              : h.span.children("")
          ),
          model.artifactViewUrl
            ? h.iframe
                .class("ew-artifact-frame")
                .attrs({
                  title: selected?.title ?? "Artifact preview",
                  sandbox: "allow-scripts",
                  src: model.artifactViewUrl,
                  "data-artifact-frame": "true"
                })
                .onMount(
                  AttachArtifactBridgeMount({
                    artifactId: model.selectedArtifactId,
                    viewUrl: model.artifactViewUrl,
                    nonce: model.artifactNonce
                  })
                )
            : h.div.class("ew-card").children(
                h.button
                  .class("ew-btn ew-btn-primary")
                  .attr("type", "button")
                  .on(
                    "click",
                    selected
                      ? ({ _tag: "SelectArtifact", artifactId: selected.id } satisfies WebuiMsg)
                      : ({ _tag: "SetView", view: "artifacts" } satisfies WebuiMsg)
                  )
                  .children("Load preview")
              ),
          selected
            ? h.pre.class("ew-code").children(`state: ${selected.stateJson}`)
            : h.span.children(""),
          h.div.class("ew-row-list").children(
            ...model.artifacts.map((art) =>
              h.button
                .key(art.id)
                .class("ew-row")
                .attr("type", "button")
                .on("click", { _tag: "SelectArtifact", artifactId: art.id })
                .children(
                  renderRing(h, art.id === selected?.id ? "active" : "idle", art.title),
                  h.span.class("ew-inline-pair").children(
                    h.span.class("ew-key").children(art.title),
                    h.span.class("ew-val").children(`v${art.version}`)
                  )
                )
            )
          )
        ),

        h.form
          .class("ew-card")
          .on("submit", { _tag: "SaveArtifact" }, { preventDefault: true })
          .children(
            h.h2.class("ew-subhead").children("New Artifact"),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Slug"),
              h.input
                .class("ew-input ew-input-mono")
                .attr("type", "text")
                .value(model.artifactSlugDraft)
                .on("input", (ev) => ({
                  _tag: "SetArtifactDraft",
                  field: "slug",
                  value: ev.value
                }))
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Title"),
              h.input
                .class("ew-input")
                .attr("type", "text")
                .value(model.artifactTitleDraft)
                .on("input", (ev) => ({
                  _tag: "SetArtifactDraft",
                  field: "title",
                  value: ev.value
                }))
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("HTML"),
              h.textarea
                .class("ew-textarea")
                .value(model.artifactHtmlDraft)
                .on("input", (ev) => ({
                  _tag: "SetArtifactDraft",
                  field: "html",
                  value: ev.value
                }))
            ),
            h.button.class("ew-btn").attr("type", "submit").children("Save artifact")
          )
      )
    )
  )
}

function renderAutomationsView(h: Html.H<WebuiMsg>, model: WebuiModel) {
  return h.div.class("ew-scroll").children(
    h.div.class("ew-measure-wide").children(
      h.div.class("ew-section-head").children(
        h.h1.class("ew-heading").children("Automations"),
        h.span.class("ew-inline-pair").children(
          h.span.class("ew-key").children(`${model.automations.length} jobs`),
          h.span.class("ew-val").children("Code first")
        )
      ),
      h.div.class("ew-split").children(
        h.div.class("ew-stack-16").children(
          ...model.automations.map((auto) =>
            h.div.key(auto.id).class("ew-card").children(
              h.div.class("ew-section-head").children(
                h.span.class("ew-inline-pair").children(
                  renderRing(
                    h,
                    model.autoRunningId === auto.id
                      ? "working"
                      : auto.lastStatus === "silent"
                        ? "ok"
                        : auto.lastStatus === "escalated"
                          ? "info"
                          : auto.lastStatus === "error"
                            ? "alert"
                            : "idle",
                    auto.lastStatus
                  ),
                  h.span.class("ew-key").children(auto.name),
                  h.span.class("ew-val").children(auto.schedule)
                ),
                h.button
                  .class("ew-btn")
                  .attr("type", "button")
                  .on("click", { _tag: "RunAutomation", id: auto.id })
                  .children("Run now")
              ),
              h.div.class("ew-inline-pair").children(
                h.span.class("ew-key").children(auto.lastStatus),
                h.span.class("ew-val").children(`${auto.lastTokens} tokens · ${auto.runCount} runs`)
              ),
              h.pre.class("ew-code").children(auto.lastOutput || auto.stateJson)
            )
          )
        ),

        h.form
          .class("ew-card")
          .on("submit", { _tag: "SaveAutomation" }, { preventDefault: true })
          .children(
            h.h2.class("ew-subhead").children("New Automation"),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Name"),
              h.input
                .class("ew-input")
                .attr("type", "text")
                .value(model.autoNameDraft)
                .on("input", (ev) => ({
                  _tag: "SetAutomationDraft",
                  field: "name",
                  value: ev.value
                }))
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Schedule"),
              h.input
                .class("ew-input ew-input-mono")
                .attr("type", "text")
                .value(model.autoScheduleDraft)
                .on("input", (ev) => ({
                  _tag: "SetAutomationDraft",
                  field: "schedule",
                  value: ev.value
                }))
            ),
            h.div.class("ew-field").children(
              h.label.class("ew-label").children("Script"),
              h.textarea
                .class("ew-textarea")
                .value(model.autoScriptDraft)
                .on("input", (ev) => ({
                  _tag: "SetAutomationDraft",
                  field: "script",
                  value: ev.value
                }))
            ),
            h.button.class("ew-btn ew-btn-primary").attr("type", "submit").children("Create job")
          )
      )
    )
  )
}

function renderSessionView(h: Html.H<WebuiMsg>, model: WebuiModel) {
  const s = model.session
  const ringState =
    s.status === "revoked"
      ? "alert"
      : s.bound
        ? "ok"
        : s.authenticated
          ? "warn"
          : "idle"

  return h.div.class("ew-scroll").children(
    h.div.class("ew-measure").children(
      h.div.class("ew-section-head").children(
        h.h1.class("ew-heading").children("Session"),
        h.span.class("ew-status-line").children(
          renderRing(h, ringState, s.status),
          h.span.children(
            s.bound
              ? "Bound"
              : s.status === "revoked"
                ? "Revoked"
                : s.authenticated
                  ? "Unbound"
                  : "Logged out"
          )
        )
      ),
      h.div.class("ew-card").children(
        h.div.class("ew-row-list").children(
          h.div.class("ew-row").children(
            h.span.class("ew-inline-pair").children(
              h.span.class("ew-key").children("Device key"),
              h.span.class("ew-val").children(s.deviceKeyFingerprint ?? "Not bound")
            )
          ),
          h.div.class("ew-row").children(
            h.span.class("ew-inline-pair").children(
              h.span.class("ew-key").children("Rotations"),
              h.span.class("ew-val").children(String(s.rotationCount))
            )
          ),
          h.div.class("ew-row").children(
            h.span.class("ew-inline-pair").children(
              h.span.class("ew-key").children("Replays blocked"),
              h.span.class("ew-val").children(String(s.replayBlockedCount))
            )
          ),
          h.div.class("ew-row").children(
            h.span.class("ew-inline-pair").children(
              h.span.class("ew-key").children("Permissions"),
              h.span.class("ew-val").children(model.permissionMode === "allow-all" ? "Allow all" : "Ask")
            )
          ),
          h.div.class("ew-row").children(
            h.span.class("ew-inline-pair").children(
              h.span.class("ew-key").children("Credits"),
              h.span.class("ew-val").children(model.creditBalanceFormatted)
            )
          )
        ),
        model.sessionNotice
          ? h.div.class("ew-status-line").children(model.sessionNotice)
          : h.span.class("sr-only").children(""),
        h.div.class("ew-inline-wrap").children(
          !s.authenticated
            ? h.button
                .class("ew-btn ew-btn-primary")
                .attr("type", "button")
                .on("click", { _tag: "LoginSession" })
                .children("Log in")
            : h.button
                .class("ew-btn")
                .attr("type", "button")
                .on("click", { _tag: "LogoutSession" })
                .children("Log out"),
          h.button
            .class(s.authenticated && !s.bound ? "ew-btn ew-btn-primary" : "ew-btn")
            .attr("type", "button")
            .on("click", { _tag: "BindDeviceKey" })
            .children("Bind device"),
          h.button
            .class("ew-btn")
            .attr("type", "button")
            .on("click", { _tag: "RotateSessionToken" })
            .children("Rotate token"),
          h.button
            .class("ew-btn ew-btn-danger")
            .attr("type", "button")
            .on("click", { _tag: "SimulateReplayAttack" })
            .children("Test replay")
        )
      )
    )
  )
}

export function renderEffuseWebuiView(
  h: Html.H<WebuiMsg>,
  model: WebuiModel
) {
  const activeChat = model.chats.find((c) => c.id === model.activeChatId) ?? null
  const topTitle =
    model.view === "thread"
      ? (activeChat?.title ?? "New thread")
      : model.view === "knowledge"
        ? "Knowledge"
        : model.view === "artifacts"
          ? "Artifacts"
          : model.view === "automations"
            ? "Automations"
            : "Session"

  const navItems: ReadonlyArray<{ readonly id: WorkspaceView; readonly label: string }> = [
    { id: "thread", label: "Thread" },
    { id: "knowledge", label: "Knowledge" },
    { id: "artifacts", label: "Artifacts" },
    { id: "automations", label: "Automations" },
    { id: "session", label: "Session" }
  ]

  return h.div
    .class("ew-shell")
    .attr("data-sidebar-collapsed", model.sidebarCollapsed ? "true" : "false")
    .onMount(
      AttachRealtimeMount({
        wsPath: model.wsPath,
        activeChatId: model.activeChatId
      })
    )
    .children(
      h.aside.class("ew-sidebar").attr("aria-label", "Threads").children(
        h.div.class("ew-sidebar-head").children(
          h.div.class("ew-brand").children(renderBrandMark(h), h.span.children("Effuse")),
          h.div.class("ew-sidebar-actions").children(
            h.button
              .class("ew-icon-btn")
              .attrs({ type: "button", "aria-label": "New thread" })
              .on("click", { _tag: "CreateNewChat" })
              .children("+"),
            h.button
              .class("ew-icon-btn")
              .attrs({ type: "button", "aria-label": "Collapse sidebar" })
              .on("click", { _tag: "ToggleSidebar" })
              .children("‹")
          )
        ),
        h.nav.class("ew-thread-list").children(
          ...model.chats.map((chat) =>
            h.button
              .key(chat.id)
              .class("ew-thread-row")
              .attrs({
                type: "button",
                "aria-current":
                  chat.id === model.activeChatId && model.view === "thread" ? "true" : "false"
              })
              .on("click", { _tag: "SelectChat", chatId: chat.id })
              .children(
                renderRing(
                  h,
                  chat.hasActiveRun
                    ? "working"
                    : chat.id === model.activeChatId
                      ? "active"
                      : "idle",
                  chat.title
                ),
                h.span.class("ew-thread-title").children(chat.title)
              )
          )
        ),
        h.div.class("ew-sidebar-foot").children(
          h.button
            .class("ew-foot-row")
            .attr("type", "button")
            .on("click", { _tag: "SetView", view: "session" })
            .children(
              renderRing(
                h,
                model.session.bound ? "ok" : model.session.authenticated ? "warn" : "idle",
                "Session"
              ),
              h.span.children("Session"),
              h.span.class("ew-foot-val").children(model.session.bound ? "Bound" : "Open")
            ),
          h.button
            .class("ew-foot-row")
            .attr("type", "button")
            .on("click", {
              _tag: "SetPermissionMode",
              mode: model.permissionMode === "allow-all" ? "ask" : "allow-all"
            })
            .children(
              renderRing(h, "info", "Permissions"),
              h.span.children("Access"),
              h.span.class("ew-foot-val").children(model.permissionMode === "allow-all" ? "Allow all" : "Ask")
            ),
          h.div.class("ew-foot-row").children(
            renderRing(h, model.cloudConfigured ? "ok" : "idle", "Credits"),
            h.span.children("Credits"),
            h.span.class("ew-foot-val").children(model.creditBalanceFormatted)
          )
        )
      ),

      h.main.class("ew-stage").children(
        h.header.class("ew-topbar").children(
          h.div.class("ew-crumb").children(
            model.sidebarCollapsed
              ? h.button
                  .class("ew-icon-btn")
                  .attrs({ type: "button", "aria-label": "Expand sidebar" })
                  .on("click", { _tag: "ToggleSidebar" })
                  .children("›")
              : h.span.class("sr-only").children(""),
            h.span.class("ew-crumb-title").children(topTitle)
          ),
          h.nav.class("ew-dock").attr("aria-label", "Workspace views").children(
            ...navItems.map((item) =>
              h.button
                .key(item.id)
                .class("ew-dock-btn")
                .attrs({
                  type: "button",
                  "aria-current": model.view === item.id ? "page" : "false"
                })
                .on("click", { _tag: "SetView", view: item.id })
                .children(item.label)
            )
          ),
          h.div.class("ew-live-pill").children(
            renderRing(
              h,
              model.wsConnected ? "ok" : "idle",
              model.wsConnected ? "Live" : "Offline"
            ),
            h.span.children(model.wsConnected ? `Live v${model.liveVersion}` : "Connecting")
          )
        ),
        model.view === "thread"
          ? renderThreadView(h, model)
          : model.view === "knowledge"
            ? renderKnowledgeView(h, model)
            : model.view === "artifacts"
              ? renderArtifactsView(h, model)
              : model.view === "automations"
                ? renderAutomationsView(h, model)
                : renderSessionView(h, model)
      )
    )
}

export const EffuseWebuiApp = Html.component({
  name: "EffuseWebuiApp",
  props: EffuseWebuiPagePropsSchema,
  model: WebuiModelSchema,
  message: WebuiMsgSchema,
  restore: false
}).make({
  init: ($): WebuiModel => createInitialWebuiModel($.props),
  update: {
    SetView: ($, msg) => {
      const path = msg.view === "thread" ? "/" : `/${msg.view}`
      const next = $.evolve({ view: msg.view }).run(PushPathCmd.make({ pathname: path }))
      if (msg.view === "artifacts" && $.model.selectedArtifactId && !$.model.artifactViewUrl) {
        return next.run(MintArtifactViewCmd.make({ artifactId: $.model.selectedArtifactId }))
      }
      return next
    },
    ToggleSidebar: ($) => $.evolve({ sidebarCollapsed: !$.model.sidebarCollapsed }),
    SelectModel: ($, msg) => $.evolve({ selectedModelId: msg.modelId }),
    SetPermissionMode: ($, msg) => $.evolve({ permissionMode: msg.mode }),
    SetComposerDraft: ($, msg) => $.evolve({ composerDraft: msg.value }),
    CreateNewChat: ($) =>
      $.evolve({ view: "thread" as const }).run(
        CreateChatCmd.make({ modelId: $.model.selectedModelId })
      ),
    SelectChat: ($, msg) =>
      $.evolve({ view: "thread" as const, activeChatId: msg.chatId })
        .run(PushPathCmd.make({ pathname: `/chats/${msg.chatId}` }))
        .run(LoadChatCmd.make({ chatId: msg.chatId })),
    SendPrompt: ($) => {
      const prompt = $.model.composerDraft.trim()
      if (prompt.length === 0) return $
      return $.evolve({ composerDraft: "" }).run(
        DispatchRunCmd.make({
          chatId: $.model.activeChatId,
          prompt,
          modelId: $.model.selectedModelId,
          permissionMode: $.model.permissionMode
        })
      )
    },
    CancelRun: ($) => {
      if (!$.model.activeRunId || !$.model.activeChatId) return $
      return $.run(
        CancelRunCmd.make({
          runId: $.model.activeRunId,
          chatId: $.model.activeChatId
        })
      )
    },
    ChatLoaded: ($, msg) =>
      $.evolve({
        activeChatId: msg.chatId,
        chats: [...msg.chats],
        messages: [...msg.messages],
        activeRunId: null
      }),
    RunDispatched: ($, msg) =>
      $.evolve({
        activeRunId: msg.runId,
        activeChatId: msg.chatId,
        chats: [...msg.chats],
        messages: [...msg.messages]
      }),
    StreamDelta: ($, msg) => {
      if (msg.chatId !== $.model.activeChatId) return $
      const nextMsgs = $.model.messages.map((m) =>
        m.id === msg.messageId
          ? { ...m, content: m.content + msg.delta, status: "streaming" as const }
          : m
      )
      return $.evolve({ messages: nextMsgs })
    },
    StreamStep: ($, msg) => {
      if (msg.chatId !== $.model.activeChatId) return $
      const nextMsgs = $.model.messages.map((m) => {
        if (m.id !== msg.messageId) return m
        const exists = m.steps.some((s) => s.id === msg.step.id)
        const steps = exists
          ? m.steps.map((s) => (s.id === msg.step.id ? msg.step : s))
          : [...m.steps, msg.step]
        return { ...m, steps }
      })
      return $.evolve({ messages: nextMsgs })
    },
    StreamFinished: ($, msg) => {
      if (msg.chatId !== $.model.activeChatId) return $
      const nextMsgs = $.model.messages.map((m) =>
        m.id === msg.messageId ? { ...m, content: msg.content, status: msg.status } : m
      )
      return $.evolve({ messages: nextMsgs, activeRunId: null })
    },
    WsStatus: ($, msg) => $.evolve({ wsConnected: msg.connected }),
    LiveSummaryUpdated: ($, msg) =>
      $.evolve({
        liveVersion: msg.version,
        chats: [...msg.chats]
      }),

    SetKbCommand: ($, msg) => $.evolve({ kbCommand: msg.value }),
    RunKbExec: ($) => $.run(RunKbExecCmd.make({ command: $.model.kbCommand })),
    KbExecFinished: ($, msg) => $.evolve({ kbOutput: msg.result }),
    SetDocDraft: ($, msg) => {
      const next =
        msg.field === "path"
          ? { docPathDraft: msg.value }
          : msg.field === "title"
            ? { docTitleDraft: msg.value }
            : { docContentDraft: msg.value }
      const nextPath = msg.field === "path" ? msg.value : $.model.docPathDraft
      const nextTitle = msg.field === "title" ? msg.value : $.model.docTitleDraft
      const nextContent = msg.field === "content" ? msg.value : $.model.docContentDraft
      return $.evolve(next).run(
        PrecogDocCmd.make({
          path: nextPath,
          title: nextTitle,
          content: nextContent,
          field: msg.field
        })
      )
    },
    DocPrecogResult: ($, msg) =>
      $.evolve({ docPrecogStatus: msg.status, docPrecogError: msg.error }),
    SaveKnowledgeDoc: ($) =>
      $.run(
        SaveDocCmd.make({
          path: $.model.docPathDraft,
          title: $.model.docTitleDraft,
          content: $.model.docContentDraft
        })
      ),
    KnowledgeSynced: ($, msg) =>
      $.evolve({
        knowledgeDocs: [...msg.docs],
        memories: [...msg.memories],
        docPrecogStatus: "Saved",
        docPrecogError: null,
        memContentDraft: ""
      }),
    SetMemDraft: ($, msg) =>
      $.evolve(
        msg.field === "path" ? { memPathDraft: msg.value } : { memContentDraft: msg.value }
      ),
    SaveMemory: ($) =>
      $.model.memContentDraft.trim().length > 0
        ? $.run(
            SaveMemoryCmd.make({
              path: $.model.memPathDraft,
              content: $.model.memContentDraft
            })
          )
        : $,

    SelectArtifact: ($, msg) =>
      $.evolve({ selectedArtifactId: msg.artifactId }).run(
        MintArtifactViewCmd.make({ artifactId: msg.artifactId })
      ),
    ArtifactViewTokenReady: ($, msg) =>
      $.evolve({
        selectedArtifactId: msg.artifactId,
        artifactViewUrl: msg.viewUrl,
        artifactNonce: msg.nonce
      }),
    SetArtifactDraft: ($, msg) =>
      $.evolve(
        msg.field === "slug"
          ? { artifactSlugDraft: msg.value }
          : msg.field === "title"
            ? { artifactTitleDraft: msg.value }
            : { artifactHtmlDraft: msg.value }
      ),
    SaveArtifact: ($) =>
      $.run(
        SaveArtifactCmd.make({
          slug: $.model.artifactSlugDraft,
          title: $.model.artifactTitleDraft,
          html: $.model.artifactHtmlDraft
        })
      ),
    ArtifactsSynced: ($, msg) => {
      const first = msg.artifacts[0]
      const next = $.evolve({
        artifacts: [...msg.artifacts],
        selectedArtifactId: first?.id ?? $.model.selectedArtifactId
      })
      return first ? next.run(MintArtifactViewCmd.make({ artifactId: first.id })) : next
    },

    RunAutomation: ($, msg) =>
      $.evolve({ autoRunningId: msg.id }).run(RunAutomationCmd.make({ id: msg.id })),
    SetAutomationDraft: ($, msg) =>
      $.evolve(
        msg.field === "name"
          ? { autoNameDraft: msg.value }
          : msg.field === "schedule"
            ? { autoScheduleDraft: msg.value }
            : { autoScriptDraft: msg.value }
      ),
    SaveAutomation: ($) =>
      $.run(
        SaveAutomationCmd.make({
          name: $.model.autoNameDraft,
          schedule: $.model.autoScheduleDraft,
          script: $.model.autoScriptDraft
        })
      ),
    AutomationsSynced: ($, msg) =>
      $.evolve({ automations: [...msg.automations], autoRunningId: null }),

    LoginSession: ($) => $.run(SessionActionCmd.make({ action: "login" })),
    BindDeviceKey: ($) => $.run(SessionActionCmd.make({ action: "bind" })),
    RotateSessionToken: ($) => $.run(SessionActionCmd.make({ action: "rotate" })),
    SimulateReplayAttack: ($) => $.run(SessionActionCmd.make({ action: "replay" })),
    LogoutSession: ($) => $.run(SessionActionCmd.make({ action: "logout" })),
    SessionSynced: ($, msg) =>
      $.evolve({ session: msg.session, sessionNotice: msg.notice })
  },
  view: (h, model) => renderEffuseWebuiView(h, model)
})
