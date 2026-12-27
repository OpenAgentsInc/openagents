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
  AttachmentItemSchema,
  EffuseWebuiPagePropsSchema,
  PermissionModeSchema,
  type Artifact,
  type Automation,
  type CanvasBoard,
  type ChannelMessage,
  type ChatMessage,
  type ChatSummary,
  type ConnectionConfig,
  type Folder,
  type KnowledgeDoc,
  type MemoryItem,
  type ModelOption,
  type ModelPreset,
  type NoteDoc,
  type PromptTemplate,
  type SessionBindingInfo,
  type SkillPackage,
  type TimerReminder,
  type ToolStep,
  type WorkspaceTool,
  type WorkspaceView
} from "./shared/schemas.ts"
import {
  renderArtifactsView,
  renderAutomationsView,
  renderCanvasView,
  renderChannelsView,
  renderConnectionsView,
  renderNotesView,
  renderSessionView
} from "./ui/studioViews.ts"
import { renderRing, renderThreadView } from "./ui/threadView.ts"
import {
  createInitialWebuiModel,
  WebuiModelSchema,
  WebuiMsgSchema,
  type WebuiModel,
  type WebuiMsg
} from "./ui/types.ts"
import {
  renderKnowledgeView,
  renderModelsView,
  renderPromptsView,
  renderSkillsView,
  renderToolsView
} from "./ui/workspaceViews.ts"

export { createInitialWebuiModel, type WebuiModel, type WebuiMsg }

// ---- Effect Commands ----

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

const CopyTextCmd = Command.make(
  "effuse-webui/CopyText",
  { args: { text: Schema.String }, mode: "switch" },
  ({ text }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      try {
        await navigator.clipboard?.writeText(text)
      } catch {}
      return { _tag: "SetToast", message: "Copied" }
    })
)

const SearchChatsCmd = Command.make(
  "effuse-webui/SearchChats",
  { args: { query: Schema.String }, mode: "switch" },
  ({ query }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const q = query.trim()
      const resp = await fetch(q ? `/api/chats?q=${encodeURIComponent(q)}` : "/api/chats")
      const data = (await resp.json()) as { readonly chats: Array<ChatSummary> }
      return { _tag: "ChatsSynced", chats: data.chats }
    })
)

const CreateFolderCmd = Command.make(
  "effuse-webui/CreateFolder",
  { args: { name: Schema.String }, mode: "queue" },
  ({ name }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const resp = await fetch("/api/folders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name })
      })
      const data = (await resp.json()) as { readonly folders: Array<Folder> }
      return { _tag: "FoldersSynced", folders: data.folders }
    })
)

const CreateChatCmd = Command.make(
  "effuse-webui/CreateChat",
  { args: { modelId: Schema.String, folderId: Schema.NullOr(Schema.String) }, mode: "queue" },
  ({ modelId, folderId }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const resp = await fetch("/api/chats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modelId, folderId })
      })
      const data = (await resp.json()) as { readonly chat: ChatSummary; readonly chats: Array<ChatSummary> }
      return { _tag: "ChatLoaded", chatId: data.chat.id, chats: data.chats, messages: [] }
    })
)

const LoadChatCmd = Command.make(
  "effuse-webui/LoadChat",
  { args: { chatId: Schema.String }, mode: "switch" },
  ({ chatId }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const resp = await fetch(`/api/chats/${encodeURIComponent(chatId)}`)
      const data = (await resp.json()) as { readonly chats: Array<ChatSummary>; readonly messages: Array<ChatMessage> }
      return { _tag: "ChatLoaded", chatId, chats: data.chats, messages: data.messages }
    })
)

const UpdateChatSettingsCmd = Command.make(
  "effuse-webui/UpdateChatSettings",
  {
    args: {
      chatId: Schema.String,
      pinned: Schema.optional(Schema.Boolean),
      systemPrompt: Schema.optional(Schema.String),
      temperature: Schema.optional(Schema.Number),
      maxTokens: Schema.optional(Schema.Number),
      compareModelId: Schema.optional(Schema.NullOr(Schema.String))
    },
    mode: "queue"
  },
  (args) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const resp = await fetch(`/api/chats/${encodeURIComponent(args.chatId)}/settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(args)
      })
      const data = (await resp.json()) as { readonly chats: Array<ChatSummary> }
      return { _tag: "ChatsSynced", chats: data.chats }
    })
)

const DeleteChatCmd = Command.make(
  "effuse-webui/DeleteChat",
  { args: { chatId: Schema.String }, mode: "queue" },
  ({ chatId }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const resp = await fetch(`/api/chats/${encodeURIComponent(chatId)}`, { method: "DELETE" })
      const data = (await resp.json()) as { readonly chats: Array<ChatSummary> }
      const next = data.chats[0]
      if (next) {
        const loaded = await (await fetch(`/api/chats/${encodeURIComponent(next.id)}`)).json() as {
          readonly chats: Array<ChatSummary>
          readonly messages: Array<ChatMessage>
        }
        return { _tag: "ChatLoaded", chatId: next.id, chats: loaded.chats, messages: loaded.messages }
      }
      return { _tag: "ChatsSynced", chats: data.chats }
    })
)

const ForkChatCmd = Command.make(
  "effuse-webui/ForkChat",
  { args: { chatId: Schema.String, messageId: Schema.String }, mode: "queue" },
  ({ chatId, messageId }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const resp = await fetch(`/api/chats/${encodeURIComponent(chatId)}/fork`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId })
      })
      const data = (await resp.json()) as {
        readonly chat: ChatSummary
        readonly chats: Array<ChatSummary>
        readonly messages: Array<ChatMessage>
      }
      return { _tag: "ChatLoaded", chatId: data.chat.id, chats: data.chats, messages: data.messages }
    })
)

const CompactChatCmd = Command.make(
  "effuse-webui/CompactChat",
  { args: { chatId: Schema.String }, mode: "queue" },
  ({ chatId }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const resp = await fetch(`/api/chats/${encodeURIComponent(chatId)}/compact`, { method: "POST" })
      const data = (await resp.json()) as { readonly chats: Array<ChatSummary>; readonly messages: Array<ChatMessage> }
      return { _tag: "ChatLoaded", chatId, chats: data.chats, messages: data.messages }
    })
)

const DispatchRunCmd = Command.make(
  "effuse-webui/DispatchRun",
  {
    args: {
      chatId: Schema.NullOr(Schema.String),
      prompt: Schema.String,
      modelId: Schema.String,
      compareModelId: Schema.NullOr(Schema.String),
      parentId: Schema.optional(Schema.NullOr(Schema.String)),
      permissionMode: PermissionModeSchema,
      attachments: Schema.Array(AttachmentItemSchema),
      folderId: Schema.NullOr(Schema.String)
    },
    mode: "queue"
  },
  ({ chatId, prompt, modelId, compareModelId, parentId, permissionMode, attachments, folderId }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      let targetChatId = chatId
      if (!targetChatId) {
        const created = await (
          await fetch("/api/chats", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ modelId, compareModelId, folderId })
          })
        ).json() as { readonly chat: ChatSummary }
        targetChatId = created.chat.id
      }
      const resp = await fetch(`/api/chats/${encodeURIComponent(targetChatId)}/runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt,
          modelId,
          compareModelId,
          ...(parentId !== undefined ? { parentId } : {}),
          permissionMode,
          attachments
        })
      })
      const data = (await resp.json()) as {
        readonly runId: string
        readonly chatId: string
        readonly chats: Array<ChatSummary>
        readonly messages: Array<ChatMessage>
      }
      return { _tag: "RunDispatched", runId: data.runId, chatId: data.chatId, chats: data.chats, messages: data.messages }
    })
)

const CancelRunCmd = Command.make(
  "effuse-webui/CancelRun",
  { args: { runId: Schema.String, chatId: Schema.String }, mode: "queue" },
  ({ runId, chatId }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      await fetch(`/api/runs/${encodeURIComponent(runId)}/cancellation`, { method: "POST" })
      const data = (await (await fetch(`/api/chats/${encodeURIComponent(chatId)}`)).json()) as {
        readonly chats: Array<ChatSummary>
        readonly messages: Array<ChatMessage>
      }
      return { _tag: "ChatLoaded", chatId, chats: data.chats, messages: data.messages }
    })
)

// Workspace & Studio Commands
const SyncLiveModelsCmd = Command.make(
  "effuse-webui/SyncLiveModels",
  { args: {}, mode: "switch" },
  () =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const data = (await (await fetch("/api/models/live?refresh=true")).json()) as { readonly models: Array<ModelOption> }
      return { _tag: "ModelsSynced", modelPresets: [], models: data.models }
    })
)

const SaveModelPresetCmd = Command.make(
  "effuse-webui/SaveModelPreset",
  { args: { slug: Schema.String, name: Schema.String, baseModelId: Schema.String, systemPrompt: Schema.String }, mode: "queue" },
  (args) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const data = (await (
        await fetch("/api/model-presets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(args)
        })
      ).json()) as { readonly modelPresets: Array<ModelPreset>; readonly models: Array<ModelOption> }
      return { _tag: "ModelsSynced", modelPresets: data.modelPresets, models: data.models }
    })
)

const RunKbExecCmd = Command.make(
  "effuse-webui/RunKbExec",
  { args: { command: Schema.String }, mode: "switch" },
  ({ command }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const result = (await (
        await fetch("/api/knowledge/exec", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ command })
        })
      ).json()) as { readonly ok: boolean; readonly command: string; readonly stdout: string; readonly stderr: string; readonly durationMs: number }
      return { _tag: "KbExecFinished", result }
    })
)

const PrecogDocCmd = Command.make(
  "effuse-webui/PrecogDoc",
  { args: { path: Schema.String, title: Schema.String, content: Schema.String, field: Schema.String }, mode: "switch" },
  ({ path, title, content, field }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const headers = buildPrecognitionHeaders({ validateOnly: [field], extraHeaders: { "Content-Type": "application/json" } })
      const resp = await fetch("/api/knowledge", { method: "POST", headers, body: JSON.stringify({ path, title, content }) })
      if (resp.status === 204) return { _tag: "DocPrecogResult", status: "Valid", error: null }
      const errJson = (await resp.json().catch(() => ({}))) as { readonly message?: string; readonly errors?: Record<string, Array<string>> }
      return { _tag: "DocPrecogResult", status: "Invalid", error: Object.values(errJson.errors ?? {})[0]?.[0] ?? errJson.message ?? "Invalid" }
    })
)

const SaveDocCmd = Command.make(
  "effuse-webui/SaveDoc",
  { args: { path: Schema.String, title: Schema.String, content: Schema.String }, mode: "queue" },
  (args) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const resp = await fetch("/api/knowledge", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(args) })
      if (!resp.ok) return { _tag: "DocPrecogResult", status: "Invalid", error: "Save failed" }
      const data = (await resp.json()) as { readonly docs: Array<KnowledgeDoc>; readonly memories: Array<MemoryItem> }
      return { _tag: "KnowledgeSynced", docs: data.docs, memories: data.memories }
    })
)

const SaveMemoryCmd = Command.make(
  "effuse-webui/SaveMemory",
  { args: { path: Schema.String, content: Schema.String }, mode: "queue" },
  ({ path, content }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const data = (await (
        await fetch("/api/memories", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path, scope: "folder", kind: "context", content })
        })
      ).json()) as { readonly docs: Array<KnowledgeDoc>; readonly memories: Array<MemoryItem> }
      return { _tag: "KnowledgeSynced", docs: data.docs, memories: data.memories }
    })
)

const SavePromptCmd = Command.make(
  "effuse-webui/SavePrompt",
  { args: { command: Schema.String, title: Schema.String, content: Schema.String }, mode: "queue" },
  (args) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const data = (await (
        await fetch("/api/prompts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(args) })
      ).json()) as { readonly prompts: Array<PromptTemplate> }
      return { _tag: "PromptsSynced", prompts: data.prompts }
    })
)

const SaveSkillCmd = Command.make(
  "effuse-webui/SaveSkill",
  { args: { slug: Schema.String, name: Schema.String, summary: Schema.String, content: Schema.String }, mode: "queue" },
  (args) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const data = (await (
        await fetch("/api/skills", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(args) })
      ).json()) as { readonly skills: Array<SkillPackage> }
      return { _tag: "SkillsSynced", skills: data.skills }
    })
)

const SaveWorkspaceToolCmd = Command.make(
  "effuse-webui/SaveWorkspaceTool",
  { args: { slug: Schema.String, name: Schema.String, description: Schema.String, script: Schema.String, valvesJson: Schema.String }, mode: "queue" },
  (args) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const data = (await (
        await fetch("/api/tools", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(args) })
      ).json()) as { readonly workspaceTools: Array<WorkspaceTool> }
      return { _tag: "ToolsSynced", workspaceTools: data.workspaceTools }
    })
)

const TestWorkspaceToolCmd = Command.make(
  "effuse-webui/TestWorkspaceTool",
  { args: { slug: Schema.String, argsJson: Schema.String }, mode: "switch" },
  ({ slug, argsJson }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      let body = {}
      try { body = JSON.parse(argsJson) } catch {}
      const data = (await (
        await fetch(`/api/tools/${encodeURIComponent(slug)}/test`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body)
        })
      ).json()) as { readonly result: unknown }
      return { _tag: "ToolTestFinished", output: JSON.stringify(data.result, null, 2) }
    })
)

const SaveNoteCmd = Command.make(
  "effuse-webui/SaveNote",
  { args: { id: Schema.NullOr(Schema.String), title: Schema.String, markdown: Schema.String }, mode: "queue" },
  ({ id, title, markdown }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const data = (await (
        await fetch("/api/notes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...(id ? { id } : {}), title, markdown })
        })
      ).json()) as { readonly notes: Array<NoteDoc> }
      return { _tag: "NotesSynced", notes: data.notes }
    })
)

const MergeCanvasNodeCmd = Command.make(
  "effuse-webui/MergeCanvasNode",
  { args: { canvasId: Schema.String, label: Schema.String, body: Schema.String, fromId: Schema.NullOr(Schema.String), nodeCount: Schema.Number }, mode: "queue" },
  ({ canvasId, label, body, fromId, nodeCount }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const newId = `n_${Date.now().toString(36)}`
      const slots: ReadonlyArray<readonly [number, number]> = [
        [652, 292],
        [24, 292],
        [24, 34],
        [336, 34]
      ]
      const slot = slots[(Math.max(0, nodeCount - 5)) % slots.length]!
      const x = slot[0]
      const y = slot[1]
      const data = (await (
        await fetch(`/api/canvases/${encodeURIComponent(canvasId)}/merge`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            addNodes: [{ id: newId, label, body, x, y, kind: "concept" }],
            addEdges: fromId ? [{ id: `e_${Date.now().toString(36)}`, from: fromId, to: newId, label: "link" }] : []
          })
        })
      ).json()) as { readonly canvases: Array<CanvasBoard> }
      return { _tag: "CanvasesSynced", canvases: data.canvases }
    })
)

const MintArtifactViewCmd = Command.make(
  "effuse-webui/MintArtifactView",
  { args: { artifactId: Schema.String }, mode: "switch" },
  ({ artifactId }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const data = (await (await fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/view-token`, { method: "POST" })).json()) as {
        readonly viewUrl: string
        readonly nonce: string
      }
      return { _tag: "ArtifactViewTokenReady", artifactId, viewUrl: data.viewUrl, nonce: data.nonce }
    })
)

const SaveArtifactCmd = Command.make(
  "effuse-webui/SaveArtifact",
  { args: { slug: Schema.String, title: Schema.String, html: Schema.String }, mode: "queue" },
  (args) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const data = (await (
        await fetch("/api/artifacts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(args) })
      ).json()) as { readonly artifacts: Array<Artifact> }
      return { _tag: "ArtifactsSynced", artifacts: data.artifacts }
    })
)

const RunAutomationCmd = Command.make(
  "effuse-webui/RunAutomation",
  { args: { id: Schema.String }, mode: "queue" },
  ({ id }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const data = (await (await fetch(`/api/automations/${encodeURIComponent(id)}/runs`, { method: "POST" })).json()) as {
        readonly automations: Array<Automation>
      }
      return { _tag: "AutomationsSynced", automations: data.automations }
    })
)

const SaveAutomationCmd = Command.make(
  "effuse-webui/SaveAutomation",
  { args: { name: Schema.String, schedule: Schema.String, script: Schema.String }, mode: "queue" },
  (args) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const data = (await (
        await fetch("/api/automations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(args) })
      ).json()) as { readonly automations: Array<Automation> }
      return { _tag: "AutomationsSynced", automations: data.automations }
    })
)

const CreateTimerCmd = Command.make(
  "effuse-webui/CreateTimer",
  { args: { label: Schema.String, delaySeconds: Schema.Number }, mode: "queue" },
  ({ label, delaySeconds }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const data = (await (
        await fetch("/api/timers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ label, prompt: label, delaySeconds })
        })
      ).json()) as { readonly timers: Array<TimerReminder> }
      return { _tag: "TimersSynced", timers: data.timers }
    })
)

const LoadChannelCmd = Command.make(
  "effuse-webui/LoadChannel",
  { args: { channelId: Schema.String }, mode: "switch" },
  ({ channelId }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const data = (await (await fetch(`/api/channels/${encodeURIComponent(channelId)}/messages`)).json()) as {
        readonly channelMessages: Array<ChannelMessage>
      }
      return { _tag: "ChannelMessagesSynced", channelId, messages: data.channelMessages }
    })
)

const PostChannelMsgCmd = Command.make(
  "effuse-webui/PostChannelMsg",
  { args: { channelId: Schema.String, content: Schema.String }, mode: "queue" },
  ({ channelId, content }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const data = (await (
        await fetch(`/api/channels/${encodeURIComponent(channelId)}/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ author: "You", content })
        })
      ).json()) as { readonly channelMessages: Array<ChannelMessage> }
      return { _tag: "ChannelMessagesSynced", channelId, messages: data.channelMessages }
    })
)

const SaveConnectionsCmd = Command.make(
  "effuse-webui/SaveConnections",
  {
    args: {
      openagentsApiBase: Schema.String,
      openagentsApiKey: Schema.String,
      customOpenAiBase: Schema.String,
      customOpenAiKey: Schema.String,
      ollamaBase: Schema.String,
      deferredToolSearch: Schema.Boolean
    },
    mode: "queue"
  },
  (args) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      const data = (await (
        await fetch("/api/connections", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(args)
        })
      ).json()) as { readonly connections: ConnectionConfig; readonly models: Array<ModelOption> }
      return { _tag: "ConnectionsSynced", connections: data.connections, models: data.models }
    })
)

const SessionActionCmd = Command.make(
  "effuse-webui/SessionAction",
  { args: { action: Schema.Literals(["login", "bind", "rotate", "replay", "logout"]) }, mode: "queue" },
  ({ action }) =>
    Effect.promise(async (): Promise<WebuiMsg> => {
      if (action === "login") {
        const data = (await (await fetch("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userLabel: "workspace-owner" }) })).json()) as { readonly session: SessionBindingInfo }
        return { _tag: "SessionSynced", session: data.session, notice: "Session created" }
      }
      if (action === "bind") {
        const chalResp = await fetch("/api/auth/challenge", { method: "POST" })
        if (!chalResp.ok) {
          const cur = (await chalResp.json().catch(() => ({}))) as { readonly session?: SessionBindingInfo; readonly message?: string }
          return {
            _tag: "SessionSynced",
            session: cur.session ?? { sessionId: null, authenticated: false, bound: false, deviceKeyFingerprint: null, rotationCount: 0, status: "unbound", lastRotatedAtIso: null, replayBlockedCount: 0, secureCookieActive: false },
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
        const data = (await bindResp.json()) as { readonly session: SessionBindingInfo; readonly message?: string }
        return { _tag: "SessionSynced", session: data.session, notice: bindResp.ok ? "Device key bound" : (data.message ?? "Bind failed") }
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
          const d2 = (await r2.json()) as { readonly session: SessionBindingInfo; readonly message?: string }
          return { _tag: "SessionSynced", session: d2.session, notice: r2.ok ? "Rotated via HTTP 428" : (d2.message ?? "Rotate failed") }
        }
        const d1 = (await r1.json()) as { readonly session: SessionBindingInfo; readonly message?: string }
        return { _tag: "SessionSynced", session: d1.session, notice: r1.ok ? "Token rotated" : (d1.message ?? "Rotate failed") }
      }
      if (action === "replay") {
        const data = (await (await fetch("/api/auth/simulate-replay", { method: "POST" })).json()) as { readonly session: SessionBindingInfo; readonly message?: string }
        return { _tag: "SessionSynced", session: data.session, notice: data.message ?? "Replay blocked" }
      }
      const data = (await (await fetch("/api/auth/logout", { method: "POST" })).json()) as { readonly session: SessionBindingInfo }
      return { _tag: "SessionSynced", session: data.session, notice: "Logged out" }
    })
)

// ---- Realtime RFC 6455 WebSocket + LiveQuery Mount ----

const AttachRealtimeMount = Mount.makeStream(
  "effuse-webui/AttachRealtime",
  {
    args: {
      wsPath: Schema.String,
      activeChatId: Schema.NullOr(Schema.String),
      selectedChannelId: Schema.NullOr(Schema.String)
    }
  },
  (_node, initialArgs, changes) =>
    Stream.callback<WebuiMsg>((queue) => {
      if (typeof window === "undefined" || typeof globalThis.WebSocket === "undefined") {
        return Effect.void
      }
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:"
      const url = `${proto}//${window.location.host}${initialArgs.wsPath}`
      const client = createEffuseLiveClient({ url })
      let closed = false
      let connected = false
      let unsubChat: (() => void) | null = null
      let unsubChannel: (() => void) | null = null
      let currentChatId = initialArgs.activeChatId
      let currentChannelId = initialArgs.selectedChannelId

      const subscribeChat = (chatId: string | null) => {
        unsubChat?.()
        unsubChat = null
        if (!chatId || !connected || closed) return
        unsubChat = client.subscribeChannel<Record<string, unknown>>(`chat.${chatId}`, {
          onEvent: (event, payload) => {
            if (event === "run.delta") {
              Queue.offerUnsafe(queue, { _tag: "StreamDelta", chatId: String(payload["chatId"] ?? chatId), messageId: String(payload["messageId"] ?? ""), delta: String(payload["delta"] ?? "") })
            } else if (event === "run.reasoning") {
              Queue.offerUnsafe(queue, { _tag: "StreamReasoning", chatId: String(payload["chatId"] ?? chatId), messageId: String(payload["messageId"] ?? ""), delta: String(payload["delta"] ?? "") })
            } else if (event === "run.step" && payload["step"]) {
              Queue.offerUnsafe(queue, { _tag: "StreamStep", chatId: String(payload["chatId"] ?? chatId), messageId: String(payload["messageId"] ?? ""), step: payload["step"] as ToolStep })
            } else if (event === "run.finished") {
              Queue.offerUnsafe(queue, {
                _tag: "StreamFinished",
                chatId: String(payload["chatId"] ?? chatId),
                messageId: String(payload["messageId"] ?? ""),
                status: String(payload["status"] ?? "done") as "done" | "cancelled" | "error",
                content: String(payload["content"] ?? ""),
                reasoning: String(payload["reasoning"] ?? "")
              })
            }
          }
        })
      }

      const subscribeChan = (channelId: string | null) => {
        unsubChannel?.()
        unsubChannel = null
        if (!channelId || !connected || closed) return
        unsubChannel = client.subscribeChannel<ChannelMessage>(`channel.${channelId}`, {
          onEvent: (event, payload) => {
            if (event === "channel.message" && payload?.id) {
              Queue.offerUnsafe(queue, { _tag: "ChannelMessageReceived", message: payload })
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
              connected = true
              Queue.offerUnsafe(queue, { _tag: "WsStatus", connected: true })
              client.watchQuery<{ readonly chats: Array<ChatSummary> }>(
                "workspace.summary",
                {},
                {
                  onSnapshot: (snap) => {
                    Queue.offerUnsafe(queue, { _tag: "LiveSummaryUpdated", version: snap.version, chats: snap.data.chats })
                  }
                }
              )
              subscribeChat(currentChatId)
              subscribeChan(currentChannelId)
            })
            .catch(() => {
              if (!closed) Queue.offerUnsafe(queue, { _tag: "WsStatus", connected: false })
            })

          void Effect.runFork(
            Stream.runForEach(changes, (next) =>
              Effect.sync(() => {
                if (next.activeChatId !== currentChatId) {
                  currentChatId = next.activeChatId
                  subscribeChat(currentChatId)
                }
                if (next.selectedChannelId !== currentChannelId) {
                  currentChannelId = next.selectedChannelId
                  subscribeChan(currentChannelId)
                }
              })
            )
          )
        }),
        () =>
          Effect.sync(() => {
            closed = true
            unsubChat?.()
            unsubChannel?.()
            client.close()
          })
      )
    })
)

const AttachArtifactBridgeMount = Mount.makeStream(
  "effuse-webui/AttachArtifactBridge",
  { args: { artifactId: Schema.NullOr(Schema.String), viewUrl: Schema.NullOr(Schema.String), nonce: Schema.NullOr(Schema.String) } },
  (_node, { artifactId, viewUrl, nonce }) =>
    Stream.callback<WebuiMsg>((queue) => {
      if (typeof window === "undefined" || !artifactId || !viewUrl || !nonce) return Effect.void
      let port1: MessagePort | null = null
      let cancelled = false
      let timer = 0

      const bindIframe = () => {
        if (cancelled) return
        const iframe = _node instanceof HTMLIFrameElement ? _node : document.querySelector<HTMLIFrameElement>('iframe[data-artifact-frame="true"]')
        if (!iframe || !iframe.contentWindow) return
        const channel = new MessageChannel()
        port1 = channel.port1
        port1.onmessage = (ev: MessageEvent) => {
          const data = ev.data as { readonly type?: string; readonly key?: string; readonly value?: unknown } | null
          if (data?.type === "state:set" && typeof data.key === "string") {
            void fetch(`/api/artifacts/${encodeURIComponent(artifactId)}/state`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ [data.key]: data.value })
            })
              .then((r) => r.json())
              .then((res: { readonly artifacts?: Array<Artifact> }) => {
                if (!cancelled && res.artifacts) Queue.offerUnsafe(queue, { _tag: "ArtifactsSynced", artifacts: res.artifacts })
              })
              .catch(() => {})
          }
        }
        iframe.contentWindow.postMessage({ type: "effuse-artifact:connect", nonce }, "*", [channel.port2])
      }

      return Effect.acquireRelease(
        Effect.sync(() => { timer = window.setTimeout(bindIframe, 250) }),
        () => Effect.sync(() => { cancelled = true; window.clearTimeout(timer); port1?.close() })
      )
    })
)

function renderBrandMark(h: Html.H<WebuiMsg>) {
  return h.svg
    .attrs({ width: "18", height: "18", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "aria-hidden": "true" })
    .children(h.path.attr("d", "M12 3v7"), h.path.attr("d", "M18.36 6.64a9 9 0 1 1-12.73 0"))
}

export function renderEffuseWebuiView(h: Html.H<WebuiMsg>, model: WebuiModel) {
  const activeChat = model.chats.find((c) => c.id === model.activeChatId) ?? null
  const viewTitles: Record<WorkspaceView, string> = {
    thread: activeChat?.title ?? "New thread",
    models: "Models",
    knowledge: "Knowledge",
    prompts: "Prompts",
    skills: "Skills",
    tools: "Tools",
    notes: "Notes",
    canvas: "Canvas",
    artifacts: "Artifacts",
    automations: "Automations",
    channels: "Channels",
    connections: "Connections",
    session: "Session"
  }

  const workspaceNav: ReadonlyArray<{ readonly id: WorkspaceView; readonly label: string }> = [
    { id: "models", label: "Models" },
    { id: "knowledge", label: "Knowledge" },
    { id: "prompts", label: "Prompts" },
    { id: "skills", label: "Skills" },
    { id: "tools", label: "Tools" }
  ]

  const studioNav: ReadonlyArray<{ readonly id: WorkspaceView; readonly label: string }> = [
    { id: "notes", label: "Notes" },
    { id: "canvas", label: "Canvas" },
    { id: "artifacts", label: "Artifacts" },
    { id: "automations", label: "Automations" },
    { id: "channels", label: "Channels" }
  ]

  const visibleChats = model.selectedFolderId
    ? model.chats.filter((c) => c.folderId === model.selectedFolderId)
    : model.chats

  return h.div
    .class("ew-shell")
    .attr("data-sidebar-collapsed", model.sidebarCollapsed ? "true" : "false")
    .onMount(
      AttachRealtimeMount({
        wsPath: model.wsPath,
        activeChatId: model.activeChatId,
        selectedChannelId: model.selectedChannelId
      })
    )
    .children(
      // ---- Full Open WebUI-Class Darklit Sidebar ----
      h.aside.class("ew-sidebar").attr("aria-label", "Workspace navigation").children(
        h.div.class("ew-sidebar-head").children(
          h.button
            .class("ew-brand")
            .attr("type", "button")
            .on("click", { _tag: "SetView", view: "thread" })
            .children(renderBrandMark(h), h.span.children("Effuse")),
          h.div.class("ew-sidebar-actions").children(
            h.button.class("ew-icon-btn").attrs({ type: "button", "aria-label": "New thread" }).on("click", { _tag: "CreateNewChat" }).children("+"),
            h.button.class("ew-icon-btn").attrs({ type: "button", "aria-label": "Collapse sidebar" }).on("click", { _tag: "ToggleSidebar" }).children("‹")
          )
        ),

        // Instant Chat Search
        h.div.class("ew-sidebar-search").children(
          h.input
            .class("ew-search-input")
            .attrs({ type: "search", placeholder: "Search chats", "aria-label": "Search chats" })
            .value(model.searchQuery)
            .on("input", (ev) => ({ _tag: "SetSearchQuery", query: ev.value }))
        ),

        h.div.class("ew-sidebar-scroll").children(
          // Workspace Navigation Section
          h.div.class("ew-nav-section").children(
            h.div.class("ew-nav-label").children("Workspace"),
            ...workspaceNav.map((item) =>
              h.button
                .key(item.id)
                .class("ew-thread-row")
                .attrs({ type: "button", "aria-current": model.view === item.id ? "true" : "false" })
                .on("click", { _tag: "SetView", view: item.id })
                .children(renderRing(h, model.view === item.id ? "active" : "idle", item.label), h.span.class("ew-thread-title").children(item.label))
            )
          ),

          // Studio Navigation Section
          h.div.class("ew-nav-section").children(
            h.div.class("ew-nav-label").children("Studio"),
            ...studioNav.map((item) =>
              h.button
                .key(item.id)
                .class("ew-thread-row")
                .attrs({ type: "button", "aria-current": model.view === item.id ? "true" : "false" })
                .on("click", { _tag: "SetView", view: item.id })
                .children(renderRing(h, model.view === item.id ? "active" : "info", item.label), h.span.class("ew-thread-title").children(item.label))
            )
          ),

          // Folders Filter Row
          h.div.class("ew-nav-section").children(
            h.div.class("ew-nav-label").children("Folders"),
            h.div.class("ew-folder-bar").children(
              h.button
                .class(model.selectedFolderId === null ? "ew-mini-btn ew-mini-active" : "ew-mini-btn")
                .attr("type", "button")
                .on("click", { _tag: "SelectFolderFilter", folderId: null })
                .children("All"),
              ...model.folders.map((f) =>
                h.button
                  .key(f.id)
                  .class(model.selectedFolderId === f.id ? "ew-mini-btn ew-mini-active" : "ew-mini-btn")
                  .attr("type", "button")
                  .on("click", { _tag: "SelectFolderFilter", folderId: f.id })
                  .children(f.name)
              )
            )
          ),

          // Threads List
          h.div.class("ew-nav-section").children(
            h.div.class("ew-nav-label").children("Threads"),
            ...visibleChats.map((chat) =>
              h.button
                .key(chat.id)
                .class("ew-thread-row")
                .attrs({ type: "button", "aria-current": chat.id === model.activeChatId && model.view === "thread" ? "true" : "false" })
                .on("click", { _tag: "SelectChat", chatId: chat.id })
                .children(
                  renderRing(
                    h,
                    chat.hasActiveRun ? "working" : chat.id === model.activeChatId ? "active" : chat.pinned ? "ok" : "idle",
                    chat.title
                  ),
                  h.span.class("ew-thread-title").children(chat.title)
                )
            )
          )
        ),

        // 3-Row Darklit Footer
        h.div.class("ew-sidebar-foot").children(
          h.button
            .class("ew-foot-row")
            .attr("type", "button")
            .on("click", { _tag: "SetView", view: "connections" })
            .children(
              renderRing(h, model.connections.openagentsKeyConfigured ? "ok" : "warn", "Connections"),
              h.span.children("Connections"),
              h.span.class("ew-foot-val").children(model.connections.openagentsKeyConfigured ? "Cloud" : "Local")
            ),
          h.button
            .class("ew-foot-row")
            .attr("type", "button")
            .on("click", { _tag: "SetView", view: "session" })
            .children(
              renderRing(h, model.session.bound ? "ok" : model.session.authenticated ? "warn" : "idle", "Session"),
              h.span.children("Session"),
              h.span.class("ew-foot-val").children(model.session.bound ? "Bound" : "Open")
            ),
          h.div.class("ew-foot-row").children(
            renderRing(h, "info", "Credits"),
            h.span.children("Credits"),
            h.span.class("ew-foot-val").children(model.creditBalanceFormatted)
          )
        )
      ),

      // ---- Main Stage ----
      h.main.class("ew-stage").children(
        h.header.class("ew-topbar").children(
          h.div.class("ew-crumb").children(
            model.sidebarCollapsed
              ? h.button.class("ew-icon-btn").attrs({ type: "button", "aria-label": "Expand sidebar" }).on("click", { _tag: "ToggleSidebar" }).children("›")
              : h.span.class("sr-only").children(""),
            h.span.class("ew-crumb-title").children(viewTitles[model.view])
          ),
          h.div.class("ew-toolbar-group").children(
            model.toast
              ? h.span.class("ew-ok-text").children(model.toast)
              : h.span.class("sr-only").children(""),
            h.div.class("ew-live-pill").children(
              renderRing(h, model.wsConnected ? "ok" : "idle", model.wsConnected ? "Live" : "Offline"),
              h.span.children(model.wsConnected ? `Live v${model.liveVersion}` : "Connecting")
            )
          )
        ),

        model.view === "thread"
          ? renderThreadView(h, model)
          : model.view === "models"
            ? renderModelsView(h, model)
            : model.view === "knowledge"
              ? renderKnowledgeView(h, model)
              : model.view === "prompts"
                ? renderPromptsView(h, model)
                : model.view === "skills"
                  ? renderSkillsView(h, model)
                  : model.view === "tools"
                    ? renderToolsView(h, model)
                    : model.view === "notes"
                      ? renderNotesView(h, model)
                      : model.view === "canvas"
                        ? renderCanvasView(h, model)
                        : model.view === "artifacts"
                          ? renderArtifactsView(h, model, (hh, mm, title) =>
                              hh.iframe
                                .class("ew-artifact-frame")
                                .attrs({
                                  title,
                                  sandbox: "allow-scripts",
                                  src: mm.artifactViewUrl ?? "",
                                  "data-artifact-frame": "true"
                                })
                                .onMount(
                                  AttachArtifactBridgeMount({
                                    artifactId: mm.selectedArtifactId,
                                    viewUrl: mm.artifactViewUrl,
                                    nonce: mm.artifactNonce
                                  })
                                )
                            )
                          : model.view === "automations"
                            ? renderAutomationsView(h, model)
                            : model.view === "channels"
                              ? renderChannelsView(h, model)
                              : model.view === "connections"
                                ? renderConnectionsView(h, model)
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
      const next = $.evolve({ view: msg.view, toast: null }).run(PushPathCmd.make({ pathname: path }))
      if (msg.view === "artifacts" && $.model.selectedArtifactId && !$.model.artifactViewUrl) {
        return next.run(MintArtifactViewCmd.make({ artifactId: $.model.selectedArtifactId }))
      }
      return next
    },
    ToggleSidebar: ($) => $.evolve({ sidebarCollapsed: !$.model.sidebarCollapsed }),
    ToggleControlsDrawer: ($) => $.evolve({ controlsDrawerOpen: !$.model.controlsDrawerOpen }),
    ToggleTemporaryChat: ($) => $.evolve({ temporaryChat: !$.model.temporaryChat, toast: !$.model.temporaryChat ? "Temporary mode" : null }),
    SetSearchQuery: ($, msg) => $.evolve({ searchQuery: msg.query }).run(SearchChatsCmd.make({ query: msg.query })),
    SelectFolderFilter: ($, msg) => $.evolve({ selectedFolderId: msg.folderId }),
    SetNewFolderDraft: ($, msg) => $.evolve({ newFolderDraft: msg.value }),
    CreateFolder: ($) =>
      $.model.newFolderDraft.trim().length > 0
        ? $.evolve({ newFolderDraft: "" }).run(CreateFolderCmd.make({ name: $.model.newFolderDraft.trim() }))
        : $,
    FoldersSynced: ($, msg) => $.evolve({ folders: [...msg.folders] }),

    SelectModel: ($, msg) => $.evolve({ selectedModelId: msg.modelId, view: "thread" as const }),
    SelectCompareModel: ($, msg) => {
      const next = $.evolve({ compareModelId: msg.modelId })
      return $.model.activeChatId
        ? next.run(UpdateChatSettingsCmd.make({ chatId: $.model.activeChatId, compareModelId: msg.modelId }))
        : next
    },
    SetPermissionMode: ($, msg) => $.evolve({ permissionMode: msg.mode }),
    SetComposerDraft: ($, msg) => $.evolve({ composerDraft: msg.value }),
    InsertPromptTemplate: ($, msg) => $.evolve({ view: "thread" as const, composerDraft: msg.content }),
    AddAttachment: ($, msg) => {
      const cleaned = $.model.composerDraft.replace(/(?:^|\s)[#$][^\s]*$/, "").trim()
      return $.evolve({
        composerDraft: cleaned,
        composerAttachments: [...$.model.composerAttachments, msg.item]
      })
    },
    RemoveAttachment: ($, msg) =>
      $.evolve({ composerAttachments: $.model.composerAttachments.filter((_, i) => i !== msg.index) }),
    CreateNewChat: ($) =>
      $.evolve({ view: "thread" as const }).run(
        CreateChatCmd.make({ modelId: $.model.selectedModelId, folderId: $.model.selectedFolderId })
      ),
    SelectChat: ($, msg) =>
      $.evolve({ view: "thread" as const, activeChatId: msg.chatId })
        .run(PushPathCmd.make({ pathname: `/chats/${msg.chatId}` }))
        .run(LoadChatCmd.make({ chatId: msg.chatId })),
    TogglePinChat: ($, msg) =>
      $.run(UpdateChatSettingsCmd.make({ chatId: msg.chatId, pinned: msg.pinned })),
    DeleteChat: ($, msg) => $.run(DeleteChatCmd.make({ chatId: msg.chatId })),

    SendPrompt: ($) => {
      const prompt = $.model.composerDraft.trim()
      if (prompt.length === 0) return $
      if (prompt === "/compact" && $.model.activeChatId) {
        return $.evolve({ composerDraft: "" }).run(CompactChatCmd.make({ chatId: $.model.activeChatId }))
      }
      return $.evolve({ composerDraft: "", composerAttachments: [] }).run(
        DispatchRunCmd.make({
          chatId: $.model.activeChatId,
          prompt,
          modelId: $.model.selectedModelId,
          compareModelId: $.model.compareModelId,
          permissionMode: $.model.permissionMode,
          attachments: [...$.model.composerAttachments],
          folderId: $.model.selectedFolderId
        })
      )
    },
    RegenerateMessage: ($, msg) => {
      const userMsg = $.model.messages.find((m) => m.id === msg.parentUserId)
      if (!userMsg || !$.model.activeChatId) return $
      return $.run(
        DispatchRunCmd.make({
          chatId: $.model.activeChatId,
          prompt: userMsg.content,
          modelId: $.model.selectedModelId,
          compareModelId: $.model.compareModelId,
          parentId: userMsg.parentId,
          permissionMode: $.model.permissionMode,
          attachments: [...userMsg.attachments],
          folderId: $.model.selectedFolderId
        })
      )
    },
    StartEditMessage: ($, msg) => $.evolve({ editingMessageId: msg.messageId, editingDraft: msg.content }),
    SetEditingDraft: ($, msg) => $.evolve({ editingDraft: msg.value }),
    CancelEditMessage: ($) => $.evolve({ editingMessageId: null, editingDraft: "" }),
    SubmitEditBranch: ($, msg) => {
      const prompt = $.model.editingDraft.trim()
      if (!prompt || !$.model.activeChatId) return $
      return $.evolve({ editingMessageId: null, editingDraft: "" }).run(
        DispatchRunCmd.make({
          chatId: $.model.activeChatId,
          prompt,
          modelId: $.model.selectedModelId,
          compareModelId: $.model.compareModelId,
          parentId: msg.parentId,
          permissionMode: $.model.permissionMode,
          attachments: [],
          folderId: $.model.selectedFolderId
        })
      )
    },
    SwitchBranch: ($, msg) =>
      $.evolve({ activeBranchByParent: { ...$.model.activeBranchByParent, [msg.parentKey]: msg.index } }),
    ToggleReasoning: ($, msg) => {
      const has = $.model.expandedReasoningIds.includes(msg.messageId)
      return $.evolve({
        expandedReasoningIds: has
          ? $.model.expandedReasoningIds.filter((id) => id !== msg.messageId)
          : [...$.model.expandedReasoningIds, msg.messageId]
      })
    },
    ForkChat: ($, msg) =>
      $.model.activeChatId
        ? $.run(ForkChatCmd.make({ chatId: $.model.activeChatId, messageId: msg.messageId }))
        : $,
    CompactChat: ($) =>
      $.model.activeChatId
        ? $.evolve({ toast: "Compacted" }).run(CompactChatCmd.make({ chatId: $.model.activeChatId }))
        : $,
    CopyText: ($, msg) => $.run(CopyTextCmd.make({ text: msg.text })),
    SaveCodeAsArtifact: ($, msg) =>
      $.evolve({ view: "artifacts" as const, toast: "Saved artifact" }).run(
        SaveArtifactCmd.make({ slug: `snippet-${Date.now().toString(36)}`, title: `Code (${msg.lang})`, html: msg.code })
      ),
    CancelRun: ($) =>
      $.model.activeRunId && $.model.activeChatId
        ? $.run(CancelRunCmd.make({ runId: $.model.activeRunId, chatId: $.model.activeChatId }))
        : $,
    SetChatControlDraft: ($, msg) =>
      $.evolve(
        msg.field === "systemPrompt"
          ? { chatSystemPromptDraft: msg.value }
          : msg.field === "temperature"
            ? { chatTempDraft: msg.value }
            : { chatMaxTokensDraft: msg.value }
      ),
    SaveChatControls: ($) =>
      $.model.activeChatId
        ? $.evolve({ toast: "Params saved" }).run(
            UpdateChatSettingsCmd.make({
              chatId: $.model.activeChatId,
              systemPrompt: $.model.chatSystemPromptDraft,
              temperature: Number($.model.chatTempDraft) || 0.7,
              maxTokens: Number($.model.chatMaxTokensDraft) || 4096
            })
          )
        : $,
    ChatLoaded: ($, msg) => {
      const active = msg.chats.find((c) => c.id === msg.chatId)
      return $.evolve({
        activeChatId: msg.chatId,
        chats: [...msg.chats],
        messages: [...msg.messages],
        activeRunId: null,
        selectedModelId: active?.modelId ?? $.model.selectedModelId,
        compareModelId: active?.compareModelId ?? null,
        chatSystemPromptDraft: active?.systemPrompt ?? "",
        chatTempDraft: String(active?.temperature ?? 0.7),
        chatMaxTokensDraft: String(active?.maxTokens ?? 4096)
      })
    },
    ChatsSynced: ($, msg) => $.evolve({ chats: [...msg.chats] }),
    RunDispatched: ($, msg) =>
      $.evolve({ activeRunId: msg.runId, activeChatId: msg.chatId, chats: [...msg.chats], messages: [...msg.messages] }),
    StreamDelta: ($, msg) =>
      msg.chatId !== $.model.activeChatId
        ? $
        : $.evolve({
            messages: $.model.messages.map((m) =>
              m.id === msg.messageId ? { ...m, content: m.content + msg.delta, status: "streaming" as const } : m
            )
          }),
    StreamReasoning: ($, msg) =>
      msg.chatId !== $.model.activeChatId
        ? $
        : $.evolve({
            messages: $.model.messages.map((m) =>
              m.id === msg.messageId ? { ...m, reasoning: m.reasoning + msg.delta } : m
            )
          }),
    StreamStep: ($, msg) =>
      msg.chatId !== $.model.activeChatId
        ? $
        : $.evolve({
            messages: $.model.messages.map((m) => {
              if (m.id !== msg.messageId) return m
              const exists = m.steps.some((s) => s.id === msg.step.id)
              return { ...m, steps: exists ? m.steps.map((s) => (s.id === msg.step.id ? msg.step : s)) : [...m.steps, msg.step] }
            })
          }),
    StreamFinished: ($, msg) =>
      msg.chatId !== $.model.activeChatId
        ? $
        : $.evolve({
            messages: $.model.messages.map((m) =>
              m.id === msg.messageId ? { ...m, content: msg.content, reasoning: msg.reasoning || m.reasoning, status: msg.status } : m
            ),
            activeRunId: null
          }),
    WsStatus: ($, msg) => $.evolve({ wsConnected: msg.connected }),
    LiveSummaryUpdated: ($, msg) => $.evolve({ liveVersion: msg.version, chats: [...msg.chats] }),
    SetToast: ($, msg) => $.evolve({ toast: msg.message }),

    // Models
    SetPresetDraft: ($, msg) =>
      $.evolve(
        msg.field === "slug"
          ? { presetSlugDraft: msg.value }
          : msg.field === "name"
            ? { presetNameDraft: msg.value }
            : msg.field === "base"
              ? { presetBaseDraft: msg.value }
              : { presetSystemDraft: msg.value }
      ),
    SaveModelPreset: ($) =>
      $.run(
        SaveModelPresetCmd.make({
          slug: $.model.presetSlugDraft,
          name: $.model.presetNameDraft,
          baseModelId: $.model.presetBaseDraft,
          systemPrompt: $.model.presetSystemDraft
        })
      ),
    ModelsSynced: ($, msg) =>
      $.evolve({
        ...(msg.modelPresets.length > 0 ? { modelPresets: [...msg.modelPresets] } : {}),
        models: [...msg.models],
        toast: `${msg.models.length} models synced`
      }),
    SyncLiveModels: ($) => $.run(SyncLiveModelsCmd.make({})),

    // Knowledge
    SetKbCommand: ($, msg) => $.evolve({ kbCommand: msg.value }),
    RunKbExec: ($) => $.run(RunKbExecCmd.make({ command: $.model.kbCommand })),
    KbExecFinished: ($, msg) => $.evolve({ kbOutput: msg.result }),
    SetDocDraft: ($, msg) => {
      const next = msg.field === "path" ? { docPathDraft: msg.value } : msg.field === "title" ? { docTitleDraft: msg.value } : { docContentDraft: msg.value }
      return $.evolve(next).run(
        PrecogDocCmd.make({
          path: msg.field === "path" ? msg.value : $.model.docPathDraft,
          title: msg.field === "title" ? msg.value : $.model.docTitleDraft,
          content: msg.field === "content" ? msg.value : $.model.docContentDraft,
          field: msg.field
        })
      )
    },
    DocPrecogResult: ($, msg) => $.evolve({ docPrecogStatus: msg.status, docPrecogError: msg.error }),
    SaveKnowledgeDoc: ($) => $.run(SaveDocCmd.make({ path: $.model.docPathDraft, title: $.model.docTitleDraft, content: $.model.docContentDraft })),
    KnowledgeSynced: ($, msg) => $.evolve({ knowledgeDocs: [...msg.docs], memories: [...msg.memories], docPrecogStatus: "Saved", docPrecogError: null, memContentDraft: "" }),
    SetMemDraft: ($, msg) => $.evolve(msg.field === "path" ? { memPathDraft: msg.value } : { memContentDraft: msg.value }),
    SaveMemory: ($) => $.model.memContentDraft.trim().length > 0 ? $.run(SaveMemoryCmd.make({ path: $.model.memPathDraft, content: $.model.memContentDraft })) : $,

    // Prompts
    SetPromptDraft: ($, msg) =>
      $.evolve(msg.field === "command" ? { promptCmdDraft: msg.value } : msg.field === "title" ? { promptTitleDraft: msg.value } : { promptBodyDraft: msg.value }),
    SavePrompt: ($) => $.run(SavePromptCmd.make({ command: $.model.promptCmdDraft, title: $.model.promptTitleDraft, content: $.model.promptBodyDraft })),
    PromptsSynced: ($, msg) => $.evolve({ prompts: [...msg.prompts], toast: "Prompt saved" }),

    // Skills
    SelectSkill: ($, msg) => $.evolve({ selectedSkillId: msg.id }),
    SetSkillDraft: ($, msg) =>
      $.evolve(
        msg.field === "slug" ? { skillSlugDraft: msg.value }
          : msg.field === "name" ? { skillNameDraft: msg.value }
            : msg.field === "summary" ? { skillSummaryDraft: msg.value }
              : { skillContentDraft: msg.value }
      ),
    SaveSkill: ($) => $.run(SaveSkillCmd.make({ slug: $.model.skillSlugDraft, name: $.model.skillNameDraft, summary: $.model.skillSummaryDraft, content: $.model.skillContentDraft })),
    SkillsSynced: ($, msg) => $.evolve({ skills: [...msg.skills], toast: "Skill saved" }),

    // Workspace Tools
    SelectWorkspaceTool: ($, msg) => {
      const found = $.model.workspaceTools.find((t) => t.slug === msg.slug)
      if (!found) return $
      return $.evolve({
        selectedToolSlug: found.slug,
        toolSlugDraft: found.slug,
        toolNameDraft: found.name,
        toolDescDraft: found.description,
        toolScriptDraft: found.script,
        toolValvesDraft: found.valvesJson,
        toolTestOutput: null
      })
    },
    SetToolDraft: ($, msg) =>
      $.evolve(
        msg.field === "slug" ? { toolSlugDraft: msg.value }
          : msg.field === "name" ? { toolNameDraft: msg.value }
            : msg.field === "desc" ? { toolDescDraft: msg.value }
              : msg.field === "script" ? { toolScriptDraft: msg.value }
                : msg.field === "valves" ? { toolValvesDraft: msg.value }
                  : { toolTestArgsDraft: msg.value }
      ),
    SaveWorkspaceTool: ($) =>
      $.run(SaveWorkspaceToolCmd.make({ slug: $.model.toolSlugDraft, name: $.model.toolNameDraft, description: $.model.toolDescDraft, script: $.model.toolScriptDraft, valvesJson: $.model.toolValvesDraft })),
    RunWorkspaceToolTest: ($) =>
      $.run(TestWorkspaceToolCmd.make({ slug: $.model.selectedToolSlug || $.model.toolSlugDraft, argsJson: $.model.toolTestArgsDraft })),
    ToolTestFinished: ($, msg) => $.evolve({ toolTestOutput: msg.output }),
    ToolsSynced: ($, msg) => $.evolve({ workspaceTools: [...msg.workspaceTools], toast: "Tool saved" }),

    // Notes
    SelectNote: ($, msg) => {
      const found = $.model.notes.find((n) => n.id === msg.id)
      return found ? $.evolve({ selectedNoteId: found.id, noteTitleDraft: found.title, noteMarkdownDraft: found.markdown }) : $
    },
    NewNote: ($) => $.evolve({ selectedNoteId: null, noteTitleDraft: "Untitled Note", noteMarkdownDraft: "# Untitled\n\n" }),
    SetNoteDraft: ($, msg) => $.evolve(msg.field === "title" ? { noteTitleDraft: msg.value } : { noteMarkdownDraft: msg.value }),
    SaveNote: ($) => $.run(SaveNoteCmd.make({ id: $.model.selectedNoteId, title: $.model.noteTitleDraft, markdown: $.model.noteMarkdownDraft })),
    NotesSynced: ($, msg) => $.evolve({ notes: [...msg.notes], selectedNoteId: msg.notes[0]?.id ?? $.model.selectedNoteId, toast: "Note saved" }),

    // Canvas
    SelectCanvasNode: ($, msg) => $.evolve({ selectedCanvasNodeId: msg.nodeId }),
    SetCanvasDraft: ($, msg) => $.evolve(msg.field === "label" ? { canvasNodeLabelDraft: msg.value } : { canvasNodeBodyDraft: msg.value }),
    AddCanvasNode: ($) => {
      const board = $.model.canvases.find((c) => c.id === $.model.selectedCanvasId) ?? $.model.canvases[0]
      if (!board || !$.model.canvasNodeLabelDraft.trim()) return $
      return $.run(
        MergeCanvasNodeCmd.make({
          canvasId: board.id,
          label: $.model.canvasNodeLabelDraft.trim(),
          body: $.model.canvasNodeBodyDraft.trim(),
          fromId: $.model.selectedCanvasNodeId,
          nodeCount: board.nodes.length
        })
      )
    },
    CanvasesSynced: ($, msg) => $.evolve({ canvases: [...msg.canvases], toast: "Node merged" }),

    // Artifacts
    SelectArtifact: ($, msg) => {
      const found = $.model.artifacts.find((a) => a.id === msg.artifactId)
      return $.evolve({
        selectedArtifactId: msg.artifactId,
        ...(found ? { artifactSlugDraft: found.slug, artifactTitleDraft: found.title, artifactHtmlDraft: found.html } : {})
      }).run(MintArtifactViewCmd.make({ artifactId: msg.artifactId }))
    },
    SetArtifactSplitMode: ($, msg) => $.evolve({ artifactSplitMode: msg.mode }),
    ArtifactViewTokenReady: ($, msg) => $.evolve({ selectedArtifactId: msg.artifactId, artifactViewUrl: msg.viewUrl, artifactNonce: msg.nonce }),
    SetArtifactDraft: ($, msg) =>
      $.evolve(msg.field === "slug" ? { artifactSlugDraft: msg.value } : msg.field === "title" ? { artifactTitleDraft: msg.value } : { artifactHtmlDraft: msg.value }),
    SaveArtifact: ($) => $.run(SaveArtifactCmd.make({ slug: $.model.artifactSlugDraft, title: $.model.artifactTitleDraft, html: $.model.artifactHtmlDraft })),
    ArtifactsSynced: ($, msg) => {
      const first = msg.artifacts[0]
      const next = $.evolve({ artifacts: [...msg.artifacts], selectedArtifactId: first?.id ?? $.model.selectedArtifactId })
      return first ? next.run(MintArtifactViewCmd.make({ artifactId: first.id })) : next
    },

    // Automations & Timers
    RunAutomation: ($, msg) => $.evolve({ autoRunningId: msg.id }).run(RunAutomationCmd.make({ id: msg.id })),
    SetAutomationDraft: ($, msg) =>
      $.evolve(msg.field === "name" ? { autoNameDraft: msg.value } : msg.field === "schedule" ? { autoScheduleDraft: msg.value } : { autoScriptDraft: msg.value }),
    SaveAutomation: ($) => $.run(SaveAutomationCmd.make({ name: $.model.autoNameDraft, schedule: $.model.autoScheduleDraft, script: $.model.autoScriptDraft })),
    AutomationsSynced: ($, msg) => $.evolve({ automations: [...msg.automations], autoRunningId: null }),
    SetTimerDraft: ($, msg) => $.evolve(msg.field === "label" ? { timerLabelDraft: msg.value } : { timerDelayDraft: msg.value }),
    CreateTimer: ($) => $.run(CreateTimerCmd.make({ label: $.model.timerLabelDraft || "Reminder", delaySeconds: Number($.model.timerDelayDraft) || 60 })),
    TimersSynced: ($, msg) => $.evolve({ timers: [...msg.timers], toast: "Timer scheduled" }),

    // Channels
    SelectChannel: ($, msg) => $.evolve({ selectedChannelId: msg.channelId }).run(LoadChannelCmd.make({ channelId: msg.channelId })),
    SetChannelDraft: ($, msg) => $.evolve({ channelDraft: msg.value }),
    SendChannelMessage: ($) => {
      const chId = $.model.selectedChannelId ?? $.model.channels[0]?.id
      const text = $.model.channelDraft.trim()
      if (!chId || !text) return $
      return $.evolve({ channelDraft: "" }).run(PostChannelMsgCmd.make({ channelId: chId, content: text }))
    },
    ChannelMessagesSynced: ($, msg) => $.evolve({ selectedChannelId: msg.channelId, channelMessages: [...msg.messages] }),
    ChannelMessageReceived: ($, msg) => {
      if (msg.message.channelId !== $.model.selectedChannelId) return $
      if ($.model.channelMessages.some((m) => m.id === msg.message.id)) return $
      return $.evolve({ channelMessages: [...$.model.channelMessages, msg.message] })
    },

    // Connections
    SetConnectionDraft: ($, msg) =>
      $.evolve(
        msg.field === "oaKey" ? { connOaKeyDraft: msg.value }
          : msg.field === "oaBase" ? { connOaBaseDraft: msg.value }
            : msg.field === "customBase" ? { connCustomBaseDraft: msg.value }
              : msg.field === "customKey" ? { connCustomKeyDraft: msg.value }
                : { connOllamaBaseDraft: msg.value }
      ),
    ToggleDeferredToolSearch: ($) =>
      $.evolve({ connections: { ...$.model.connections, deferredToolSearch: !$.model.connections.deferredToolSearch } }),
    SaveConnections: ($) =>
      $.run(
        SaveConnectionsCmd.make({
          openagentsApiBase: $.model.connOaBaseDraft,
          openagentsApiKey: $.model.connOaKeyDraft,
          customOpenAiBase: $.model.connCustomBaseDraft,
          customOpenAiKey: $.model.connCustomKeyDraft,
          ollamaBase: $.model.connOllamaBaseDraft,
          deferredToolSearch: $.model.connections.deferredToolSearch
        })
      ),
    ConnectionsSynced: ($, msg) =>
      $.evolve({
        connections: msg.connections,
        models: [...msg.models],
        connOaKeyDraft: "",
        connCustomKeyDraft: "",
        selectedModelId: msg.connections.openagentsKeyConfigured ? "google/gemini-4-neon" : $.model.selectedModelId,
        toast: "Connections saved"
      }),

    // Session
    LoginSession: ($) => $.run(SessionActionCmd.make({ action: "login" })),
    BindDeviceKey: ($) => $.run(SessionActionCmd.make({ action: "bind" })),
    RotateSessionToken: ($) => $.run(SessionActionCmd.make({ action: "rotate" })),
    SimulateReplayAttack: ($) => $.run(SessionActionCmd.make({ action: "replay" })),
    LogoutSession: ($) => $.run(SessionActionCmd.make({ action: "logout" })),
    SessionSynced: ($, msg) => $.evolve({ session: msg.session, sessionNotice: msg.notice })
  },
  view: (h, model) => renderEffuseWebuiView(h, model)
})
